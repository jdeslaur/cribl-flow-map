import { criblFetchJson, criblFetchText, extractItems, type CriblFetchOptions } from './criblClient'
import { searchPrefixes } from './searchPrefixes'
// Re-exported for backward compatibility — the parsing logic itself moved to
// `searchResultsParsing.ts` so it can be imported without pulling in `criblClient.ts`'s
// Vite-specific `import.meta.env` usage. See that file's header comment for why.
// (`extractConcatenatedJsonObjects` was never public from here and stays that way — it's
// exported from the new file only because its own tests need it directly.)
export { filterSearchSummaryRows, parseNdjsonEvents } from './searchResultsParsing'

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

