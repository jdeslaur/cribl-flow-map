/**
 * Pure parsing of Cribl Search `/results` output. Split out from `searchJobs.ts` so this can be
 * imported — by the browser or by a backend function — without pulling in `criblClient.ts`'s
 * `import.meta.env` usage, which is Vite's own convention and not something every bundler that
 * might process this file (Cribl's backend-function bundler produces plain CommonJS, not a Vite
 * build) is guaranteed to handle. No HTTP calls happen here; this only turns response text into
 * rows.
 */

/**
 * Cribl Search `GET .../jobs/:id/results` often returns **multiple JSON objects concatenated**
 * with **no newlines** between them (see Cribl docs/blog). Line-splitting + JSON.parse per line
 * then yields zero rows. This scans for balanced `{ ... }` objects while respecting strings.
 */
export function extractConcatenatedJsonObjects(raw: string): string[] {
  const chunks: string[] = []
  const s = raw
  let i = 0
  const n = s.length
  while (i < n) {
    while (i < n && /\s/.test(s[i])) i++
    if (i >= n) break
    if (s[i] !== '{') {
      i++
      continue
    }
    const start = i
    let depth = 0
    let inStr = false
    let escape = false
    for (; i < n; i++) {
      const ch = s[i]
      if (inStr) {
        if (escape) {
          escape = false
          continue
        }
        if (ch === '\\') {
          escape = true
          continue
        }
        if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') {
        inStr = true
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          chunks.push(s.slice(start, i + 1))
          i++
          break
        }
      }
    }
  }
  return chunks
}

function flattenJsonEnvelope(parsed: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(parsed)) {
    const out: Record<string, unknown>[] = []
    for (const x of parsed) {
      if (x !== null && typeof x === 'object' && !Array.isArray(x))
        out.push(x as Record<string, unknown>)
    }
    return out
  }
  if (parsed && typeof parsed === 'object') {
    const o = parsed as Record<string, unknown>
    for (const key of ['items', 'events', 'results', 'data', 'records'] as const) {
      if (key in o && Array.isArray(o[key])) {
        const arr = o[key] as unknown[]
        const out: Record<string, unknown>[] = []
        for (const x of arr) {
          if (x !== null && typeof x === 'object' && !Array.isArray(x))
            out.push(x as Record<string, unknown>)
        }
        return out
      }
    }
  }
  return null
}

/**
 * First NDJSON record from `/results` is often a **summary** object (`isFinished`, `job`, counts),
 * not a log row (see Cribl Search API examples). Strip it for the events table.
 */
export function filterSearchSummaryRows(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.filter((r) => {
    const job = r.job
    return !(
      typeof r.isFinished === 'boolean' &&
      job !== undefined &&
      typeof job === 'object' &&
      job !== null &&
      !Array.isArray(job)
    )
  })
}

export function parseNdjsonEvents(text: string): Record<string, unknown>[] {
  const t = text.trim()
  if (!t) return []

  const first = t[0]
  if (first === '{' || first === '[') {
    try {
      const parsed = JSON.parse(t)
      const flat = flattenJsonEnvelope(parsed)
      if (flat !== null) return flat
    } catch {
      /* concatenated {...}{...} or truncated — fall through */
    }
  }

  const balanced = extractConcatenatedJsonObjects(t)
  const fromBalanced: Record<string, unknown>[] = []
  for (const chunk of balanced) {
    try {
      fromBalanced.push(JSON.parse(chunk) as Record<string, unknown>)
    } catch {
      /* skip */
    }
  }
  if (fromBalanced.length > 0) return fromBalanced

  const lines = t.split(/\r?\n/).filter((l) => l.trim())
  const out: Record<string, unknown>[] = []
  for (const line of lines) {
    try {
      out.push(JSON.parse(line) as Record<string, unknown>)
    } catch {
      /* skip bad lines */
    }
  }
  return out
}
