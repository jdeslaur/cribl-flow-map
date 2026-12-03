/**
 * The outcome shape both delivery mechanisms produce, and the pure helpers for reading it — split
 * out from `deliverAlert.ts` so the backend function can import these without triggering that
 * file's top-level `__APP_VERSION__` reference (a Vite `define` value with no meaning in the
 * backend's separate CommonJS build). A *type* import of these would already be erased at compile
 * time, but `deliverySucceeded`/`describeDelivery` are real functions, and importing a value from
 * `deliverAlert.ts` — even just these two — pulls in the whole module at load time, which is
 * exactly the risk this file exists to avoid. `backendDeliverAlert.ts` has its own version of the
 * one thing that still needs duplicating (`BACKEND_APP_VERSION`), for the same reason.
 */

export type SinkResult = { attempted: boolean; ok: boolean; detail: string }
export type DeliveryResult = { webhook: SinkResult; criblSource: SinkResult }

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
