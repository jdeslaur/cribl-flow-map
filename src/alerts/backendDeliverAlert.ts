/**
 * Backend-function equivalent of `deliverAlert.ts`.
 *
 * Not the same file, for one concrete reason: `deliverAlert.ts`'s `APP_VERSION` is injected by
 * Vite's `define` (`__APP_VERSION__`), which only exists because this app's frontend build is a
 * Vite build. A backend function bundles to plain CommonJS through a separate build step
 * ("apps build"), where that identifier has no meaning at all — referencing it there would throw
 * `ReferenceError: __APP_VERSION__ is not defined` the first time the code path ran. So this file
 * carries its own literal version constant instead, with `backendDeliverAlert.test.ts` asserting
 * it matches `package.json` the same way `deliverAlert.version.test.ts` does for the frontend one.
 *
 * The send logic itself (`fetch(fullUrl)`, two independent destinations) is otherwise identical to
 * `deliverAlert.ts` — duplicated rather than shared because sharing would mean this file importing
 * that one, which would pull `__APP_VERSION__` straight back in.
 */
import { PACK_ID, type AlertSettings } from './alertSettings'
import type { BreachPayload } from './deliverAlert'
import type { DeliveryResult, SinkResult } from './deliveryResult'
import type { EntityStats } from '../flow/throughputStats'

/**
 * Bump this alongside `package.json`'s version on every release that changes backend behavior.
 * `backendDeliverAlert.test.ts` fails if this drifts from `package.json`, so a forgotten bump is
 * caught rather than silently shipped.
 */
export const BACKEND_APP_VERSION = '0.2.2'

export function buildBreachPayloadBackend(
  stats: EntityStats,
  workerGroup: string,
  quantile: number,
  nowMs: number,
  test = false,
): BreachPayload {
  return {
    app: PACK_ID,
    version: BACKEND_APP_VERSION,
    workerGroup: workerGroup.trim() || 'default',
    scope: stats.scope,
    entityId: stats.entityId,
    detectedAt: new Date(nowMs).toISOString(),
    trigger: 'scheduled',
    latestHourBytes: stats.latestHourBytes ?? 0,
    p99Bytes: stats.p99Bytes ?? 0,
    avg24hBytes: stats.avg24hBytes ?? null,
    avg7dBytes: stats.avg7dBytes ?? null,
    quantile,
    hoursWithData: stats.hoursWithData,
    test,
  }
}

const NOT_ATTEMPTED: SinkResult = { attempted: false, ok: false, detail: 'not configured' }

/**
 * No CORS-guessing here, unlike `deliverAlert.ts`'s browser-side `describeSendFailure`: CORS is a
 * browser security concept that does not exist for a server-side `fetch`. A failure here is a
 * genuine network or auth problem, and the plain error message says so.
 */
async function send(payload: BreachPayload, url: string): Promise<SinkResult> {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!r.ok) {
      const text = await r.text().catch(() => '')
      return { attempted: true, ok: false, detail: `HTTP ${r.status}${text ? ` · ${text.slice(0, 200)}` : ''}` }
    }
    return { attempted: true, ok: true, detail: `sent (HTTP ${r.status})` }
  } catch (e) {
    return { attempted: true, ok: false, detail: e instanceof Error ? e.message : String(e) }
  }
}

export async function deliverAlertBackend(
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

  const [webhook, criblSource] = await Promise.all([webhookTask, sourceTask])
  return { webhook, criblSource }
}
