/**
 * Hourly throughput history for sources and destinations, from Cribl Search, fetched from the
 * browser (via `criblClient.ts`, which holds the window-injected auth token and the local-dev
 * proxy relay).
 *
 * `GET /m/<group>/system/metrics` — what the flow graph draws from — is an *instantaneous
 * snapshot*: one value per entity, right now. A rolling average and a P99 both need a series, so
 * they come from here instead, and the two quantities are deliberately kept apart everywhere
 * downstream (see `EntityStats` vs `FlowNode.metric`).
 *
 * The query-building and response-parsing are pure and live in `throughputHistoryQuery.ts` —
 * split out so a backend function (which bundles to plain CommonJS, with no Vite `import.meta.env`
 * support) can use the same logic without pulling in this file's browser-only HTTP calls. They are
 * re-exported below so nothing elsewhere in the codebase needs to change which module it imports
 * from.
 */
import type { CriblFetchOptions } from './criblClient'
import {
  cancelSearchJob,
  createSearchJob,
  fetchSearchResultsNdjson,
  filterSearchSummaryRows,
  parseNdjsonEvents,
  waitForSearchJob,
} from './searchJobs'
import {
  parseHistoryRows,
  summarizeHistoryFetch,
  type EntitySeries,
  type HistoryConfig,
  type HistoryDiagnostics,
  type HistoryResult,
  type HistoryScope,
} from './throughputHistoryQuery'
import { defaultHistoryConfig, buildHistoryQuery, lookbackEarliest } from './throughputHistoryQuery'
import { formatHttpErrorMessage } from '../utils/formatHttpError'

export type {
  EntitySeries,
  HistoryConfig,
  HistoryDiagnostics,
  HistoryResult,
  HistoryScope,
} from './throughputHistoryQuery'
export {
  bucketMsFrom,
  buildHistoryQuery,
  coalesceExpr,
  defaultHistoryConfig,
  isBareIdentifier,
  lookbackEarliest,
  parseHistoryRows,
  quoteField,
} from './throughputHistoryQuery'
export type { HourPoint } from './throughputHistoryQuery'

async function fetchOneScope(
  scope: HistoryScope,
  opts: CriblFetchOptions & { searchWorkerGroup?: string },
  cfg: HistoryConfig,
  signal?: AbortSignal,
): Promise<{ series: EntitySeries[]; diagnostics: HistoryDiagnostics }> {
  const query = buildHistoryQuery(cfg, scope)
  const empty = { series: [] as EntitySeries[], parsedCount: 0 }

  let apiPrefix: string | undefined
  let jobId: string | undefined
  try {
    const created = await createSearchJob(opts, {
      query,
      earliest: lookbackEarliest(cfg.lookbackDays),
      latest: 'now',
    })
    apiPrefix = created.apiPrefix
    jobId = typeof created.job.id === 'string' ? created.job.id : undefined
    if (!jobId) {
      return {
        series: [],
        diagnostics: summarizeHistoryFetch(
          scope,
          query,
          [],
          empty,
          undefined,
          'Search job was created without an id',
        ),
      }
    }

    const finished = await waitForSearchJob(opts, apiPrefix, jobId, { signal })
    const status = typeof finished?.status === 'string' ? finished.status : ''
    if (status && status !== 'completed') {
      return {
        series: [],
        diagnostics: summarizeHistoryFetch(scope, query, [], empty, jobId, `Search job ${status}`),
      }
    }

    const text = await fetchSearchResultsNdjson(opts, apiPrefix, jobId, { limit: 200_000 })
    const rows = filterSearchSummaryRows(parseNdjsonEvents(text))
    const parsed = parseHistoryRows(rows, scope)
    return {
      series: parsed.series,
      diagnostics: summarizeHistoryFetch(scope, query, rows, parsed, jobId, null),
    }
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      // Stop the job server-side; an abandoned search keeps consuming Search capacity.
      if (apiPrefix && jobId) await cancelSearchJob(opts, apiPrefix, jobId)
      throw e
    }
    return {
      series: [],
      diagnostics: summarizeHistoryFetch(
        scope,
        query,
        [],
        empty,
        jobId,
        formatHttpErrorMessage(e),
      ),
    }
  }
}

/**
 * One Search job per scope. Sources and destinations are separate metrics with separate dimension
 * fields, and keeping them as two jobs means a schema mismatch on one does not blank the other.
 */
export async function fetchThroughputHistory(
  opts: CriblFetchOptions & { searchWorkerGroup?: string },
  cfg: HistoryConfig = defaultHistoryConfig,
  options?: { signal?: AbortSignal },
): Promise<HistoryResult> {
  const scopes: HistoryScope[] = ['source', 'destination']
  const results = await Promise.all(
    scopes.map((scope) => fetchOneScope(scope, opts, cfg, options?.signal)),
  )

  const series = results.flatMap((r) => r.series)
  const diagnostics = results.map((r) => r.diagnostics)
  const allFailed = diagnostics.every((d) => d.error !== null)

  return {
    series,
    diagnostics,
    error: allFailed ? (diagnostics.find((d) => d.error)?.error ?? 'Search returned no data') : null,
  }
}
