/**
 * The outcome and payload shapes both delivery mechanisms share, and the pure helpers for reading
 * them — split out from `deliverAlert.ts` so the backend function can import these without
 * triggering that file's top-level `__APP_VERSION__` reference (a Vite `define` value with no
 * meaning in the backend's separate CommonJS build).
 *
 * `BreachPayload`/`BreachTrigger` live here, not in `deliverAlert.ts`, for a subtler reason than
 * the functions below: a *type-only* import is erased at emit, but tsc still has to type-check
 * the whole source file to resolve the type — so `backendDeliverAlert.ts` doing
 * `import type { BreachPayload } from './deliverAlert'` would still fail `tsc -b` on that file's
 * `__APP_VERSION__` line, even though no code from it ever runs. `deliverySucceeded`/
 * `describeDelivery` are real functions, so importing them as values from `deliverAlert.ts` would
 * be even worse — it pulls in the whole module at load time. `backendDeliverAlert.ts` has its own
 * version of the one thing that still needs duplicating (`BACKEND_APP_VERSION`), for the same
 * reason.
 */
import { PACK_ID } from './alertSettings'

export type SinkResult = { attempted: boolean; ok: boolean; detail: string }
export type DeliveryResult = { webhook: SinkResult; criblSource: SinkResult }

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

/** True when at least one configured destination accepted the payload. */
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
