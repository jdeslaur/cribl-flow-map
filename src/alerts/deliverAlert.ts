/**
 * Sending a breach somewhere. One payload, two independent destinations.
 *
 * Both are attempted and both outcomes are returned, because a failing webhook must not swallow a
 * successful Cribl-source send (or the reverse) — the caller shows each separately so a
 * half-working configuration is visible rather than looking like total failure.
 *
 * There is exactly one delivery mechanism: `fetch(fullUrl)`. An earlier version routed through a
 * constructed `/p/<app-id>/proxy/<name>/<path>` URL, modeled on the older Cribl Pack convention —
 * that path does not exist for an App Platform App. Cribl's own docs for external calls say
 * plainly: "use standard fetch() with the full URL" — the platform matches the request by
 * hostname against `proxies.yml` and injects any declared secret headers transparently. There is
 * nothing for this file to construct beyond the URL the user configured.
 */
import { PACK_ID, type AlertSettings } from './alertSettings'
import type { EntityStats } from '../flow/throughputStats'
// Re-exported for backward compatibility — moved to `deliveryResult.ts` so a backend function can
// use the same types/helpers without loading this file's `__APP_VERSION__` reference. See that
// file's header for why.
export { deliverySucceeded, describeDelivery, type DeliveryResult, type SinkResult } from './deliveryResult'
import type { DeliveryResult, SinkResult } from './deliveryResult'

/** Which code path produced a breach — the browser evaluation loop, or the scheduled backend function. */
export type BreachTrigger = 'browser' | 'scheduled'

export type BreachPayload = {
  app: typeof PACK_ID
  version: string
  workerGroup: string
  scope: 'source' | 'destination'
  entityId: string
  detectedAt: string
  trigger: BreachTrigger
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
 *
 * This is the browser-only half of that story — the backend function has its own equivalent
 * constant in `backendDeliverAlert.ts`, kept in sync by its own test, because Vite's `define`
 * mechanism only runs for this file's bundle, not the backend's separate CommonJS build.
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
    trigger: 'browser',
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

const NOT_ATTEMPTED: SinkResult = { attempted: false, ok: false, detail: 'not configured' }

/**
 * A browser `fetch` that fails before it gets a response rejects with an opaque `TypeError` and no
 * status. The browser deliberately does not say why: a CORS rejection, a refused connection and a
 * DNS failure are indistinguishable here. Reporting the bare "Failed to fetch" would leave the
 * user with nothing to act on, so this names the candidates in the order they actually occur —
 * CORS first, because most webhook endpoints (Slack, PagerDuty, nearly all SaaS hooks) reject
 * browser origins outright. There is no alternate delivery path to suggest instead: a host
 * declared in `proxies.yml` is intercepted by hostname automatically — the fix for a CORS
 * rejection is to declare the host there (or get it authorized via **App Settings > External API
 * Access**), not to construct a different URL to call.
 */
function describeSendFailure(e: unknown, url: string): string {
  if (e instanceof TypeError) {
    let host = url
    try {
      host = new URL(url).host
    } catch {
      /* keep the raw string */
    }
    return `The browser could not reach ${host}. It cannot tell us why — most likely CORS (most webhook endpoints reject browser origins), otherwise the host is unreachable or refused the connection. If this host is not yet authorized, see proxies.yml, or ask an administrator to add it under App Settings > External API Access.`
  }
  return e instanceof Error ? e.message : String(e)
}

async function send(payload: BreachPayload, url: string): Promise<SinkResult> {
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
    return { attempted: true, ok: true, detail: `sent (HTTP ${r.status})` }
  } catch (e) {
    return { attempted: true, ok: false, detail: describeSendFailure(e, url) }
  }
}

export async function deliverAlert(
  payload: BreachPayload,
  settings: AlertSettings,
): Promise<DeliveryResult> {
  const webhookUrl = settings.webhookUrl.trim()
  const criblSourceUrl = settings.criblSourceUrl.trim()

  const webhookTask = webhookUrl
    ? send(payload, webhookUrl)
    : Promise.resolve({ ...NOT_ATTEMPTED, detail: 'no webhook URL set' })

  const sourceTask = criblSourceUrl
    ? send(payload, criblSourceUrl)
    : Promise.resolve({ ...NOT_ATTEMPTED, detail: 'no Cribl Source URL set' })

  // Settled, not all: one destination rejecting must not cancel reporting for the other.
  const [webhook, criblSource] = await Promise.all([webhookTask, sourceTask])
  return { webhook, criblSource }
}
