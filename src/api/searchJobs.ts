import { criblFetchJson, criblFetchText, extractItems, type CriblFetchOptions } from './criblClient'
import { searchPrefixes } from './searchPrefixes'

export type SearchJobRow = {
  id?: string
  status?: string
  query?: string
  [key: string]: unknown
}

export type CreateJobResult = {
  apiPrefix: string
  job: SearchJobRow
}

export async function createSearchJob(
  opts: CriblFetchOptions & {
    searchWorkerGroup?: string
  },
  body: {
    query: string
    /** Use Cribl time syntax (`-1h`, `now`) — see Search API docs; epoch ms often yields empty results. */
    earliest?: number | string
    latest?: number | string
    timezone?: string
    isPrivate?: boolean
    sampleRate?: number
  },
): Promise<CreateJobResult> {
  const prefixes = searchPrefixes(opts.searchWorkerGroup)
  let lastErr: Error | null = null
  for (const prefix of prefixes) {
    try {
      const path = `${prefix}/jobs`
      const payload = await criblFetchJson<unknown>(path, {
        ...opts,
        method: 'POST',
        body,
      })
      const items = extractItems<SearchJobRow>(payload)
      const job = items[0]
      if (job && typeof job === 'object') {
        return { apiPrefix: prefix, job }
      }
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
    }
  }
  throw lastErr || new Error('Could not create search job on any known path')
}

export async function getSearchJob(
  opts: CriblFetchOptions,
  apiPrefix: string,
  id: string,
): Promise<SearchJobRow | null> {
  const paths = [
    `${apiPrefix}/jobs/${encodeURIComponent(id)}/status`,
    `${apiPrefix}/jobs/${encodeURIComponent(id)}`,
  ]
  for (const path of paths) {
    try {
      const payload = await criblFetchJson<unknown>(path, opts)
      const items = extractItems<SearchJobRow>(payload)
      if (items[0]) return items[0]
      if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
        const o = payload as SearchJobRow
        if (typeof o.status === 'string' || typeof o.id === 'string') return o
      }
    } catch {
      /* try alternate path */
    }
  }
  return null
}

const TERMINAL = new Set(['completed', 'failed', 'canceled'])

export async function waitForSearchJob(
  opts: CriblFetchOptions,
  apiPrefix: string,
  id: string,
  options?: { maxWaitMs?: number; pollMs?: number; signal?: AbortSignal },
): Promise<SearchJobRow | null> {
  const maxWait = options?.maxWaitMs ?? 120_000
  const pollMs = options?.pollMs ?? 1500
  const deadline = Date.now() + maxWait
  let last: SearchJobRow | null = null
  while (Date.now() < deadline) {
    if (options?.signal?.aborted) {
      throw new DOMException('Search aborted', 'AbortError')
    }
    last = await getSearchJob(opts, apiPrefix, id)
    const st = typeof last?.status === 'string' ? last.status : ''
    if (st && TERMINAL.has(st)) return last
    await new Promise((r) => setTimeout(r, pollMs))
  }
  return last
}

/** Best-effort `POST .../jobs/:id/cancel` so an abandoned job stops consuming Search capacity. */
export async function cancelSearchJob(
  opts: CriblFetchOptions,
  apiPrefix: string,
  id: string,
): Promise<void> {
  try {
    await criblFetchJson(`${apiPrefix}/jobs/${encodeURIComponent(id)}/cancel`, {
      ...opts,
      method: 'POST',
    })
  } catch {
    /* already finished, or the Leader does not expose cancel — nothing to recover */
  }
}

/** NDJSON stream from `GET .../search/jobs/:id/results`. */
export async function fetchSearchResultsNdjson(
  opts: CriblFetchOptions,
  apiPrefix: string,
  jobId: string,
  query?: { limit?: number; offset?: number },
): Promise<string> {
  let path = `${apiPrefix}/jobs/${encodeURIComponent(jobId)}/results`
  const q = new URLSearchParams()
  if (query?.limit != null) q.set('limit', String(query.limit))
  if (query?.offset != null) q.set('offset', String(query.offset))
  const qs = q.toString()
  if (qs) path = `${path}?${qs}`
  return criblFetchText(path, { ...opts, method: 'GET' })
}

/**
 * Cribl Search `GET .../jobs/:id/results` often returns **multiple JSON objects concatenated**
 * with **no newlines** between them (see Cribl docs/blog). Line-splitting + JSON.parse per line
 * then yields zero rows. This scans for balanced `{ ... }` objects while respecting strings.
 */
function extractConcatenatedJsonObjects(raw: string): string[] {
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
