/**
 * Fetches the hourly history, computes rolling stats and a P99, and sends a webhook for each
 * breach that is not in cooldown.
 *
 * The limitation to keep in mind while reading this: an App Platform App is static assets running
 * in the viewer's browser. There is no server-side scheduler, so this interval only ticks while
 * someone has the App open. `AlertStatusStrip` says so on screen; it is not a substitute for
 * server-side monitoring.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CriblFetchOptions } from '../api/criblClient'
import {
  fetchThroughputHistory,
  type HistoryConfig,
  type HistoryDiagnostics,
  type EntitySeries,
} from '../api/throughputHistory'
import { computeAllStats, type EntityStats } from '../flow/throughputStats'
import { alertConfigError, type AlertSettings } from './alertSettings'
import {
  loadAlertState,
  pruneAlertState,
  recordFired,
  saveAlertState,
  shouldFire,
  type AlertState,
} from './alertState'
import {
  buildBreachPayload,
  deliverAlert,
  describeDelivery,
  deliverySucceeded,
  type DeliveryResult,
} from './deliverAlert'

export type SentAlert = {
  entityId: string
  nodeId: string
  at: number
  summary: string
  ok: boolean
  result: DeliveryResult
}

export type AlertsState = {
  stats: Map<string, EntityStats>
  series: EntitySeries[]
  diagnostics: HistoryDiagnostics[]
  loading: boolean
  error: string | null
  lastEvaluatedMs: number | null
  nextEvaluationMs: number | null
  /** Most recent first, capped — a session log, not an audit trail. */
  sent: SentAlert[]
  suppressedByCooldown: number
  configError: string | null
  refresh: () => Promise<void>
  sendTest: () => Promise<string>
  canFetch: boolean
}

const EMPTY_STATS = new Map<string, EntityStats>()
const SENT_LOG_LIMIT = 50

export function useThroughputAlerts(args: {
  workerGroup: string
  searchWorkerGroup: string
  fetchOptions: CriblFetchOptions
  historyConfig: HistoryConfig
  alertSettings: AlertSettings
  /** False until KV settings have hydrated, so the first run uses real settings. */
  ready: boolean
  canFetch: boolean
}): AlertsState {
  const {
    workerGroup,
    searchWorkerGroup,
    fetchOptions,
    historyConfig,
    alertSettings,
    ready,
    canFetch,
  } = args

  const [stats, setStats] = useState<Map<string, EntityStats>>(EMPTY_STATS)
  const [series, setSeries] = useState<EntitySeries[]>([])
  const [diagnostics, setDiagnostics] = useState<HistoryDiagnostics[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastEvaluatedMs, setLastEvaluatedMs] = useState<number | null>(null)
  const [sent, setSent] = useState<SentAlert[]>([])
  const [suppressedByCooldown, setSuppressedByCooldown] = useState(0)

  const inFlight = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  /** Latest stats, for `sendTest` to read without re-creating the callback on every refresh. */
  const statsRef = useRef<Map<string, EntityStats>>(EMPTY_STATS)
  statsRef.current = stats

  const configError = useMemo(() => alertConfigError(alertSettings), [alertSettings])

  const searchOpts = useMemo(
    () => ({ ...fetchOptions, searchWorkerGroup }),
    [fetchOptions, searchWorkerGroup],
  )

  /** Deliver one breach and fold the outcome into the session log. */
  const send = useCallback(
    async (nodeId: string, s: EntityStats, nowMs: number): Promise<boolean> => {
      const payload = buildBreachPayload(s, workerGroup, alertSettings.quantile, nowMs)
      const result = await deliverAlert(payload, alertSettings, fetchOptions)
      const ok = deliverySucceeded(result)
      setSent((prev) =>
        [
          { entityId: s.entityId, nodeId, at: nowMs, summary: describeDelivery(result), ok, result },
          ...prev,
        ].slice(0, SENT_LOG_LIMIT),
      )
      return ok
    },
    [alertSettings, fetchOptions, workerGroup],
  )

  const evaluate = useCallback(async () => {
    if (inFlight.current || !ready || !canFetch) return

    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    inFlight.current = true
    setLoading(true)
    setError(null)

    try {
      const history = await fetchThroughputHistory(searchOpts, historyConfig, { signal: ac.signal })
      if (ac.signal.aborted) return

      const nowMs = Date.now()
      const computed = computeAllStats(history.series, nowMs, {
        quantile: alertSettings.quantile,
        minHoursForP99: alertSettings.minHoursForP99,
        minBytesPerHour: alertSettings.minBytesPerHour,
      })

      setSeries(history.series)
      setDiagnostics(history.diagnostics)
      setStats(computed)
      setError(history.error)
      setLastEvaluatedMs(nowMs)

      // Stats are still worth showing when sending is off; only delivery is gated.
      if (!alertSettings.enabled || configError) {
        setSuppressedByCooldown(0)
        return
      }

      const breaches = [...computed.entries()].filter(([, s]) => s.breach)
      if (breaches.length === 0) {
        setSuppressedByCooldown(0)
        return
      }

      let state: AlertState = await loadAlertState(workerGroup)
      let suppressed = 0
      let changed = false

      for (const [nodeId, s] of breaches) {
        if (!shouldFire(nodeId, nowMs, state, alertSettings.cooldownMs)) {
          suppressed += 1
          continue
        }
        const ok = await send(nodeId, s, nowMs)
        /*
          Only a delivered alert starts a cooldown. Recording a failed send would silence the
          entity for an hour because of a transient 500 — the breach would go unreported.
        */
        if (ok) {
          state = recordFired(nodeId, nowMs, s.latestHourBytes ?? 0, state)
          changed = true
        }
      }

      setSuppressedByCooldown(suppressed)
      if (changed) {
        await saveAlertState(workerGroup, pruneAlertState(state, nowMs, alertSettings.cooldownMs)).catch(
          () => {
            /* KV may be unavailable in local dev; the in-memory log still shows what was sent */
          },
        )
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (abortRef.current === ac) abortRef.current = null
      inFlight.current = false
      setLoading(false)
    }
  }, [
    ready,
    canFetch,
    searchOpts,
    historyConfig,
    alertSettings,
    configError,
    workerGroup,
    send,
  ])

  useEffect(() => {
    void evaluate()
  }, [evaluate])

  useEffect(() => {
    if (!alertSettings.enabled || !ready || !canFetch) return
    const id = window.setInterval(() => void evaluate(), alertSettings.evaluateIntervalMs)
    return () => window.clearInterval(id)
  }, [alertSettings.enabled, alertSettings.evaluateIntervalMs, ready, canFetch, evaluate])

  useEffect(() => () => abortRef.current?.abort(), [])

  /**
   * Send one payload using whatever is configured, so delivery can be proven before a real breach
   * — which is the only way to find out a direct endpoint rejects browser origins.
   */
  const sendTest = useCallback(async (): Promise<string> => {
    const nowMs = Date.now()
    const real = [...statsRef.current.values()].find((s) => s.p99Bytes !== undefined)
    const sample: EntityStats =
      real ??
      {
        entityId: 'example_source',
        scope: 'source',
        latestHourBytes: 50_000_000,
        partialHourBytes: undefined,
        avg24hBytes: 20_000_000,
        avg7dBytes: 18_000_000,
        p99Bytes: 40_000_000,
        hoursWithData: 168,
        breach: true,
      }
    const payload = buildBreachPayload(sample, workerGroup, alertSettings.quantile, nowMs, true)
    const result = await deliverAlert(payload, alertSettings, fetchOptions)
    const summary = describeDelivery(result)
    setSent((prev) =>
      [
        {
          entityId: `${sample.entityId} (test)`,
          nodeId: 'test',
          at: nowMs,
          summary,
          ok: deliverySucceeded(result),
          result,
        },
        ...prev,
      ].slice(0, SENT_LOG_LIMIT),
    )
    return summary
  }, [alertSettings, fetchOptions, workerGroup])

  const nextEvaluationMs =
    alertSettings.enabled && lastEvaluatedMs !== null
      ? lastEvaluatedMs + alertSettings.evaluateIntervalMs
      : null

  return {
    stats,
    series,
    diagnostics,
    loading,
    error,
    lastEvaluatedMs,
    nextEvaluationMs,
    sent,
    suppressedByCooldown,
    configError,
    refresh: evaluate,
    sendTest,
    canFetch,
  }
}
