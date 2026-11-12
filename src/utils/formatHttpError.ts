/**
 * Turn long HTML error pages (Express default, proxies) into a single readable line for UI / logs.
 */
export function squeezeHtmlErrorToText(raw: string, maxLen = 400): string {
  const t = (raw ?? '').trim()
  if (!t) return 'Request failed'
  if (!/<!DOCTYPE/i.test(t) && !/<html[\s>]/i.test(t)) {
    return t.length > maxLen ? `${t.slice(0, maxLen)}…` : t
  }
  const pre = t.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i)
  if (pre?.[1]) {
    const inner = pre[1].trim().replace(/\s+/g, ' ')
    return inner.length > maxLen ? `${inner.slice(0, maxLen)}…` : inner
  }
  const cannot = t.match(/Cannot\s+(GET|POST)\s+([^\s<]+)/i)
  if (cannot) return `Cannot ${cannot[1]} ${cannot[2]}`
  return 'Server returned an HTML error page (check Leader URL, path, and auth).'
}

export function formatHttpErrorMessage(err: unknown, maxLen = 400): string {
  const raw = err instanceof Error ? err.message : String(err)
  return squeezeHtmlErrorToText(raw, maxLen)
}
