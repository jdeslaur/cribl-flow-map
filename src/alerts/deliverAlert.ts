/**
 * Sending a breach somewhere. One payload, two independent sinks.
 *
 * Both sinks are attempted and both outcomes are returned, because a failing webhook must not
 * swallow a successful Cribl-source emission (or the reverse) — the caller shows each separately
 * so a half-working configuration is visible rather than looking like total failure.
 */
import { criblFetchJson, type CriblFetchOptions } from '../api/criblClient'
import { formatHttpErrorMessage } from '../utils/formatHttpError'
import { PACK_ID, type AlertSettings } from './alertSettings'
import type { EntityStats } from '../flow/throughputStats'

export type BreachPayload = {
  app: typeof PACK_ID
  version: string
  workerGroup: string
  scope: 'source' | 'destination'
  entityId: string
  detectedAt: string
  /** The newest complete hour — the value that exceeded the threshold. */
  latestHourBytes: number
  p99Bytes: number
  avg24hBytes: number | null
  avg7dBytes: number | null
  quantile: number
  hoursWithData: number
  /** True for a payload produced by "Send test alert" rather than a real breach. */
  test: boolean
}

/**
 * Stamped into every payload so a consumer can tell which build produced it.
 *
 * Injected from package.json by Vite's `define`, rather than written here: `npm run package`
 * bumps the version on every build, and a payload claiming the wrong version is worse than one
 * carrying no version at all.
 */
export const APP_VERSION: string = __APP_VERSION__

export function buildBreachPayload(
  stats: EntityStats,
  workerGroup: string,
  quantile: number,
  nowMs: number,
  test = false,
): BreachPayload {
  return {
    app: PACK_ID,
    version: APP_VERSION,
    workerGroup: workerGroup.trim() || 'default',
    scope: stats.scope,
    entityId: stats.entityId,
    detectedAt: new Date(nowMs).toISOString(),
    latestHourBytes: stats.latestHourBytes ?? 0,
    p99Bytes: stats.p99Bytes ?? 0,
    // null rather than absent: a consumer parsing JSON should see the key and know it was unknown.
    avg24hBytes: stats.avg24hBytes ?? null,
    avg7dBytes: stats.avg7dBytes ?? null,
    quantile,
    hoursWithData: stats.hoursWithData,
    test,
  }
}

export type SinkResult = { attempted: boolean; ok: boolean; detail: string }
export type DeliveryResult = { webhook: SinkResult; criblSource: SinkResult }

const NOT_ATTEMPTED: SinkResult = { attempted: false, ok: false, detail: 'not configured' }

function proxyPath(proxyName: string, path: string): string {
  const suffix = path.trim()
  const rel = suffix === '' ? '' : suffix.startsWith('/') ? suffix : `/${suffix}`
  return `/p/${PACK_ID}/proxy/${encodeURIComponent(proxyName.trim())}${rel}`
}

/**
 * A browser `fetch` that fails before it gets a response rejects with an opaque `TypeError` and no
 * status. The browser deliberately does not say why: a CORS rejection, a refused connection and a
 * DNS failure are indistinguishable here. Reporting the bare "Failed to fetch" would leave the
 * user with nothing to act on, so this names the candidates in the order they actually occur —
 * CORS first, because most webhook endpoints (Slack, PagerDuty, nearly all SaaS hooks) reject
 * browser origins outright and proxy delivery is the fix for all of them.
 */
function describeDirectFailure(e: unknown, url: string): string {
  if (e instanceof TypeError) {
    let host = url
    try {
      host = new URL(url).host
    } catch {
      /* keep the raw string */
    }
    return `The browser could not reach ${host}. It cannot tell us why — most likely CORS (most webhook endpoints reject browser origins), otherwise the host is unreachable or refused the connection. If the endpoint does not send CORS headers, use proxy delivery: see proxies.yml.`
  }
  return formatHttpErrorMessage(e)
}

async function sendViaProxy(
  payload: BreachPayload,
  opts: CriblFetchOptions,
  proxyName: string,
  path: string,
): Promise<SinkResult> {
  const target = proxyPath(proxyName, path)
  try {
    await criblFetchJson(target, { ...opts, method: 'POST', body: payload })
    return { attempted: true, ok: true, detail: `sent via proxy ${proxyName}` }
  } catch (e) {
    const msg = formatHttpErrorMessage(e)
    /*
      A proxy name absent from proxies.yml answers 404 from the platform, which reads as "the
      webhook is down" unless we say otherwise. proxies.yml is only read at install time, so the
      fix is editing that file and reinstalling — worth saying here rather than in the docs alone.
    */
    if (/\b404\b|not found/i.test(msg)) {
      return {
        attempted: true,
        ok: false,
        detail: `No proxy named "${proxyName}" is provisioned for this App. Add it to proxies.yml and reinstall — that file is only read at install time. (${msg})`,
      }
    }
    return { attempted: true, ok: false, detail: msg }
  }
}

async function sendDirect(payload: BreachPayload, url: string): Promise<SinkResult> {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!r.ok) {
      const text = await r.text().catch(() => '')
      return {
        attempted: true,
        ok: false,
        detail: `HTTP ${r.status}${text ? ` · ${text.slice(0, 200)}` : ''}`,
      }
    }
    return { attempted: true, ok: true, detail: `sent directly (HTTP ${r.status})` }
  } catch (e) {
    return { attempted: true, ok: false, detail: describeDirectFailure(e, url) }
  }
}

export async function deliverAlert(
  payload: BreachPayload,
  settings: AlertSettings,
  opts: CriblFetchOptions,
): Promise<DeliveryResult> {
  const webhookTask: Promise<SinkResult> =
    settings.delivery === 'direct'
      ? settings.directUrl.trim()
        ? sendDirect(payload, settings.directUrl.trim())
        : Promise.resolve({ ...NOT_ATTEMPTED, detail: 'no webhook URL set' })
      : settings.proxyName.trim()
        ? sendViaProxy(payload, opts, settings.proxyName, settings.proxyPath)
        : Promise.resolve({ ...NOT_ATTEMPTED, detail: 'no proxy name set' })

  const sourceTask: Promise<SinkResult> = settings.emitToCriblSource
    ? sendViaProxy(payload, opts, settings.criblSourceProxyName, settings.criblSourcePath)
    : Promise.resolve({ ...NOT_ATTEMPTED, detail: 'disabled' })

  // Settled, not all: one sink rejecting must not cancel reporting for the other.
  const [webhook, criblSource] = await Promise.all([webhookTask, sourceTask])
  return { webhook, criblSource }
}

/** True when at least one configured sink accepted the payload. */
export function deliverySucceeded(r: DeliveryResult): boolean {
  return r.webhook.ok || r.criblSource.ok
}

export function describeDelivery(r: DeliveryResult): string {
  const parts: string[] = []
  if (r.webhook.attempted) parts.push(`webhook: ${r.webhook.ok ? 'ok' : r.webhook.detail}`)
  if (r.criblSource.attempted) parts.push(`Cribl source: ${r.criblSource.ok ? 'ok' : r.criblSource.detail}`)
  if (parts.length === 0) return 'No sink configured — nothing was sent.'
  return parts.join(' · ')
}
