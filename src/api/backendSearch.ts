/**
 * Search-job HTTP calls for a backend function.
 *
 * Deliberately not the same functions `searchJobs.ts` uses from the browser: those go through
 * `criblClient.ts`, which reads `import.meta.env.DEV` — a Vite-invented convention, not a web
 * standard — to decide whether to relay through the local dev proxy. Backend functions bundle to
 * plain CommonJS through a separate build step ("apps build"), not Vite, so that syntax has no
 * guaranteed meaning there and risks a build-time failure rather than a runtime one. The documented
 * backend pattern is simpler anyway: "Use relative URLs with fetch() for Cribl APIs" — no dev-proxy
 * branch, no Authorization header, since Cribl authorizes the call by the App's own grants in
 * `config/policies.yml`, not a bearer token the function would otherwise have to carry.
 *
 * Only Search's job endpoints are implemented here, because that is the backend function's entire
 * Cribl-API dependency — breach detection is self-contained once the history series exists.
 */
import {
  filterSearchSummaryRows,
  parseNdjsonEvents,
} from './searchResultsParsing'
import { searchPrefixes } from './searchPrefixes'
import {
  buildHistoryQuery,
  lookbackEarliest,
  parseHistoryRows,
  summarizeHistoryFetch,
  type EntitySeries,
  type HistoryConfig,
  type HistoryDiagnostics,
  type HistoryResult,
  type HistoryScope,
} from './throughputHistoryQuery'

type JobRow = { id?: string; status?: string; [key: string]: unknown }

function extractRows(payload: unknown): JobRow[] {
  if (Array.isArray(payload)) return payload as JobRow[]
  if (payload && typeof payload === 'object') {
    const o = payload as Record<string, unknown>
    if (Array.isArray(o.items)) return o.items as JobRow[]
  }
  return []
}

async function fetchJson(path: string, init?: RequestInit): Promise<unknown> {
  const r = await fetch(path, init)
  const text = await r.text()
  if (!r.ok) throw new Error(text || `HTTP ${r.status} · ${path}`)
  return text ? JSON.parse(text) : {}
}

async function fetchText(path: string): Promise<string> {
  const r = await fetch(path)
  const text = await r.text()
  if (!r.ok) throw new Error(text || `HTTP ${r.status} · ${path}`)
  return text
}

async function createJob(
  searchWorkerGroup: string | undefined,
  body: { query: string; earliest: string; latest: string },
): Promise<{ prefix: string; jobId: string }> {
  let lastErr: Error | null = null
  for (const prefix of searchPrefixes(searchWorkerGroup)) {
    try {
      const payload = await fetchJson(`/api/v1/${prefix}/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const job = extractRows(payload)[0]
      if (job && typeof job.id === 'string') return { prefix, jobId: job.id }
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
    }
  }
  throw lastErr || new Error('Could not create a Search job on any known path')
}

const TERMINAL = new Set(['completed', 'failed', 'canceled'])

async function waitForJob(
  prefix: string,
  jobId: string,
  maxWaitMs: number,
  pollMs: number,
): Promise<string> {
  const deadline = Date.now() + maxWaitMs
  let lastStatus = ''
  while (Date.now() < deadline) {
    const payload = await fetchJson(`/api/v1/${prefix}/jobs/${encodeURIComponent(jobId)}/status`)
    const job = extractRows(payload)[0] as JobRow | undefined
    lastStatus = typeof job?.status === 'string' ? job.status : lastStatus
    if (lastStatus && TERMINAL.has(lastStatus)) return lastStatus
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
  return lastStatus
}

async function cancelJob(prefix: string, jobId: string): Promise<void> {
  try {
    await fetchJson(`/api/v1/${prefix}/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' })
  } catch {
    /* already finished, or cancel is unsupported — nothing to recover */
  }
}

/**
 * `timeout` in `config/backend.yml` bounds the whole invocation (max 900s); this bounds the
 * Search-job wait inside it, leaving headroom for the HTTP calls around it.
 */
const MAX_JOB_WAIT_MS = 45_000
const JOB_POLL_MS = 1_500

async function fetchOneScope(
  scope: HistoryScope,
  searchWorkerGroup: string | undefined,
  cfg: HistoryConfig,
): Promise<{ series: EntitySeries[]; diagnostics: HistoryDiagnostics }> {
  const query = buildHistoryQuery(cfg, scope)
  const empty = { series: [] as EntitySeries[], parsedCount: 0 }
  let prefix: string | undefined
  let jobId: string | undefined

  try {
    const created = await createJob(searchWorkerGroup, {
      query,
      earliest: lookbackEarliest(cfg.lookbackDays),
      latest: 'now',
    })
    prefix = created.prefix
    jobId = created.jobId

    const status = await waitForJob(prefix, jobId, MAX_JOB_WAIT_MS, JOB_POLL_MS)
    if (status && status !== 'completed') {
      return { series: [], diagnostics: summarizeHistoryFetch(scope, query, [], empty, jobId, `Search job ${status}`) }
    }

    const text = await fetchText(`/api/v1/${prefix}/jobs/${encodeURIComponent(jobId)}/results?limit=200000`)
    const rows = filterSearchSummaryRows(parseNdjsonEvents(text))
    const parsed = parseHistoryRows(rows, scope)
    return { series: parsed.series, diagnostics: summarizeHistoryFetch(scope, query, rows, parsed, jobId, null) }
  } catch (e) {
    if (prefix && jobId) await cancelJob(prefix, jobId)
    const msg = e instanceof Error ? e.message : String(e)
    return { series: [], diagnostics: summarizeHistoryFetch(scope, query, [], empty, jobId, msg) }
  }
}

/** Backend-safe equivalent of `fetchThroughputHistory` in `throughputHistory.ts`. */
export async function fetchThroughputHistoryBackend(
  searchWorkerGroup: string | undefined,
  cfg: HistoryConfig,
): Promise<HistoryResult> {
  const scopes: HistoryScope[] = ['source', 'destination']
  const results = await Promise.all(scopes.map((scope) => fetchOneScope(scope, searchWorkerGroup, cfg)))

  const series = results.flatMap((r) => r.series)
  const diagnostics = results.map((r) => r.diagnostics)
  const allFailed = diagnostics.every((d) => d.error !== null)

  return {
    series,
    diagnostics,
    error: allFailed ? (diagnostics.find((d) => d.error)?.error ?? 'Search returned no data') : null,
  }
}
