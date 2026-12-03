/**
 * Scheduled backend function: check every source and destination against its P99 and send a
 * breach somewhere, whether or not anyone has this App open.
 *
 * Fired two ways, per `config/schedules.yml` and `config/backend.yml`: on the declared cron
 * schedule (no one watching, which is the entire point of this file existing), and manually via a
 * `POST` to this App's `/endpoints/check-breaches` route — useful for confirming the configuration
 * works without waiting for the next scheduled tick.
 *
 * Deliberately does not import anything from the browser-facing `src/alerts/`,
 * `src/api/criblClient.ts`, or `src/api/searchJobs.ts` modules: those pull in `import.meta.env`
 * syntax that only has meaning in this App's Vite build, not in whatever bundles this file to
 * CommonJS. Every import below has been checked for that. See `backendSearch.ts` and
 * `backendDeliverAlert.ts` for the backend-safe equivalents, and `searchResultsParsing.ts` /
 * `throughputHistoryQuery.ts` for the pure logic both the browser and this file share.
 *
 * Cribl authorizes this function's own Cribl API calls (`/api/v1/search/jobs*`) by the grants in
 * `config/policies.yml`, not by whoever is signed in — there is no member session here at all.
 */
import { fetchThroughputHistoryBackend } from '../src/api/backendSearch'
import { breachingEntities, computeAllStats } from '../src/flow/throughputStats'
import { loadSettingsFromKv } from '../src/settingsStorage'
import { alertConfigError, loadAlertSettings, loadHistoryConfig } from '../src/alerts/alertSettings'
import {
  loadAlertState,
  pruneAlertState,
  recordFired,
  saveAlertState,
  shouldFire,
  type AlertState,
} from '../src/alerts/alertState'
import { buildBreachPayloadBackend, deliverAlertBackend } from '../src/alerts/backendDeliverAlert'
import { deliverySucceeded, describeDelivery } from '../src/alerts/deliveryResult'

type BackendContext = {
  appId: string
  installationId: string
  invocationId: string
  caller?: { userId?: string }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export async function onRequest(_request: Request, context: BackendContext): Promise<Response> {
  const log = (msg: string) => console.log(`[check-breaches] ${msg} (invocation ${context.invocationId})`)

  const appSettings = await loadSettingsFromKv()
  const alertSettings = await loadAlertSettings()
  const historyConfig = await loadHistoryConfig()

  if (!alertSettings.enabled) {
    log('alerts are disabled in Settings — skipping, no Search job run')
    return jsonResponse({ ran: false, reason: 'alerts disabled' })
  }

  const configError = alertConfigError(alertSettings)
  if (configError) {
    log(`skipping — ${configError}`)
    return jsonResponse({ ran: false, reason: configError })
  }

  log(`evaluating group "${appSettings.workerGroup}" via Search group "${appSettings.searchWorkerGroup}"`)

  const history = await fetchThroughputHistoryBackend(appSettings.searchWorkerGroup, historyConfig)
  if (history.error) {
    log(`history fetch failed: ${history.error}`)
    return jsonResponse({ ran: true, error: history.error }, 502)
  }

  const nowMs = Date.now()
  const stats = computeAllStats(history.series, nowMs, {
    quantile: alertSettings.quantile,
    minHoursForP99: alertSettings.minHoursForP99,
    minBytesPerHour: alertSettings.minBytesPerHour,
  })
  const breaches = breachingEntities(stats)

  log(`${stats.size} entities evaluated, ${breaches.length} breaching`)

  if (breaches.length === 0) {
    return jsonResponse({ ran: true, entitiesEvaluated: stats.size, breaches: 0 })
  }

  let state: AlertState = await loadAlertState(appSettings.workerGroup)
  let stateChanged = false
  const sent: { entityId: string; ok: boolean; detail: string }[] = []
  let suppressed = 0

  for (const entity of breaches) {
    const nodeId = entity.scope === 'source' ? `source:${entity.entityId}` : `dest:${entity.entityId}`
    if (!shouldFire(nodeId, nowMs, state, alertSettings.cooldownMs)) {
      suppressed += 1
      continue
    }

    const payload = buildBreachPayloadBackend(entity, appSettings.workerGroup, alertSettings.quantile, nowMs)
    const result = await deliverAlertBackend(payload, alertSettings)
    const ok = deliverySucceeded(result)
    const detail = describeDelivery(result)
    sent.push({ entityId: entity.entityId, ok, detail })
    log(`${entity.scope} ${entity.entityId}: ${detail}`)

    // Only a delivered alert starts a cooldown — a transient failure must not silence the entity.
    if (ok) {
      state = recordFired(nodeId, nowMs, entity.latestHourBytes ?? 0, state)
      stateChanged = true
    }
  }

  if (stateChanged) {
    await saveAlertState(appSettings.workerGroup, pruneAlertState(state, nowMs, alertSettings.cooldownMs))
  }

  return jsonResponse({
    ran: true,
    entitiesEvaluated: stats.size,
    breaches: breaches.length,
    sent,
    suppressedByCooldown: suppressed,
  })
}
