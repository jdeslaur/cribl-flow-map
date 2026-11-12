/**
 * Normalize user-entered Leader URL to the Stream control-plane API root (`…/api/v1`).
 */
export function normalizeApiBase(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  /** Pasted group-context URLs (`…/api/v1/m/<workerGroup>`) — strip so `/m/<wg>/…` is not doubled. */
  const groupContext = trimmed.match(/^(https?:\/\/.+)\/api\/v1\/m\/[^/]+\/?$/i)
  if (groupContext) {
    return `${groupContext[1]}/api/v1`
  }
  /**
   * Pasted URLs like `https://leader:9000/m/<workerGroup>` without `/api/v1` would otherwise become
   * `…/m/<wg>/api/v1` and every `/m/<wg>/…` API call would 404. Normalize to the real API root.
   */
  if (!/\/api\/v1/i.test(trimmed)) {
    try {
      const u = new URL(trimmed)
      if (/^\/m\/[^/]+\/?$/i.test(u.pathname)) {
        return `${u.origin}/api/v1`
      }
    } catch {
      /* not a valid URL; fall through */
    }
  }
  if (/\/api\/v1$/i.test(trimmed)) return trimmed
  return `${trimmed}/api/v1`
}

export function joinApiPath(apiBase: string, path: string): string {
  const base = apiBase.replace(/\/+$/, '')
  const p = path.startsWith('/') ? path : `/${path}`
  return `${base}${p}`
}
