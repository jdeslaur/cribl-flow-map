/**
 * Hourly throughput history for sources and destinations, from Cribl Search.
 *
 * `GET /m/<group>/system/metrics` — what the flow graph draws from — is an *instantaneous
 * snapshot*: one value per entity, right now. A rolling average and a P99 both need a series, so
 * they come from here instead, and the two quantities are deliberately kept apart everywhere
 * downstream (see `EntityStats` vs `FlowNode.metric`).
 *
 * The query shape follows `buildBulkHourlyLakeQuery` in cribl-throughput-alerts. Every field and
 * metric name is configurable because the `cribl_metrics` schema varies between deployments —
 * that app ended up making all of them settings for exactly this reason, and hardcoding them here
 * would mean a code change whenever a deployment names things differently.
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
import { formatHttpErrorMessage } from '../utils/formatHttpError'

export type HistoryScope = 'source' | 'destination'

export type HourPoint = { bucketMs: number; bytes: number }

export type EntitySeries = {
  entityId: string
  scope: HistoryScope
  /** Ascending by `bucketMs`, one entry per hour that had data. */
  points: HourPoint[]
}

export type HistoryDiagnostics = {
  scope: HistoryScope
  query: string
  jobId?: string
  /** Rows returned by Search, after the summary row is stripped. */
  rowCount: number
  /** Rows that yielded an entity id, a bucket and a numeric value. */
  parsedCount: number
  distinctEntities: number
  distinctBuckets: number
  oldestBucketMs?: number
  newestBucketMs?: number
  /** First few raw rows verbatim — the only way to diagnose a schema mismatch from the UI. */
  sampleRows: Record<string, unknown>[]
  error: string | null
}

export type HistoryResult = {
  series: EntitySeries[]
  diagnostics: HistoryDiagnostics[]
  /** Set only when every scope failed; a single-scope failure is reported in diagnostics. */
  error: string | null
}

export type HistoryConfig = {
  dataset: string
  /** Field holding the metric name (`metric` on cribl_metrics). */
  metricField: string
  /** Field holding the numeric sample (`value` on cribl_metrics). */
  valueField: string
  timeField: string
  workerGroupField: string
  /** Candidate fields carrying the input id, tried in order via `coalesce()`. */
  sourceFields: string[]
  destFields: string[]
  sourceMetricNames: string[]
  destMetricNames: string[]
  /** Look-back window. 7d of hourly buckets is 168 points per entity. */
  lookbackDays: number
}

export const defaultHistoryConfig: HistoryConfig = {
  dataset: 'cribl_metrics',
  metricField: 'metric',
  valueField: 'value',
  timeField: '_time',
  workerGroupField: '__worker_group',
  /*
    `#input` / `#output` are how the internal metrics *snapshot* API names these dimensions (see
    `inputIdFromMetricModel` in metricsPack.ts) — but they are not bare identifiers, and we do not
    have a confirmed syntax for referencing a non-identifier field in a Cribl Search query. A
    backtick-quoting attempt here was live-tested and rejected by Cribl Search's parser
    ("KustoError: token recognition error at: '`'"), so it is not used. Only the bare-identifier
    form is listed; `coalesceExpr` drops anything else rather than guess at escaping syntax again.
  */
  sourceFields: ['input'],
  destFields: ['output'],
  sourceMetricNames: ['source.in_bytes', 'total.in_bytes'],
  destMetricNames: ['total.out_bytes'],
  lookbackDays: 7,
}

/** Escape a value for embedding in a double-quoted Cribl Search literal. */
function q(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** A field name safe to reference bare, with no quoting, in a Cribl Search query. */
export function isBareIdentifier(field: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(field)
}

/**
 * Pass a bare identifier through unchanged.
 *
 * This used to backtick-quote anything else (`` `#input` ``), on the assumption that Cribl
 * Search's Kusto-derived grammar supported backtick-quoted identifiers the way MySQL does. A live
 * query proved that assumption wrong — Cribl Search's parser rejected it outright
 * ("KustoError: token recognition error at: '`'") — and Cribl's own docs document no bracket or
 * other quoting syntax for this either. Rather than guess at a second unverified escape mechanism
 * and risk failing the same way, this only ever emits what it is given, and callers with a list
 * of candidates (`coalesceExpr`) drop anything that is not already safe instead of routing it
 * through here.
 */
export function quoteField(field: string): string {
  return field
}

/**
 * Build `coalesce(a, b, …)` from whichever candidates are bare identifiers, silently dropping any
 * that are not — see `quoteField` for why nothing here attempts to escape one instead.
 */
export function coalesceExpr(fields: string[]): string {
  const usable = fields.map((f) => f.trim()).filter((f) => f && isBareIdentifier(f))
  if (usable.length === 0) return 'entity'
  if (usable.length === 1) return usable[0]
  return `coalesce(${usable.join(', ')})`
}

export function buildHistoryQuery(cfg: HistoryConfig, scope: HistoryScope): string {
  const fields = scope === 'source' ? cfg.sourceFields : cfg.destFields
  const metrics = (scope === 'source' ? cfg.sourceMetricNames : cfg.destMetricNames)
    .map((m) => m.trim())
    .filter(Boolean)

  const metricList = metrics.map((m) => `"${q(m)}"`).join(', ')
  const lines = [
    `dataset="${q(cfg.dataset)}"`,
    `| where ${quoteField(cfg.metricField)} in (${metricList})`,
    `| extend entity=${coalesceExpr(fields)}`,
    `| where isnotnull(entity)`,
    /*
      Several metric names can map to one entity (`source.in_bytes` and `total.in_bytes` are the
      same quantity under different versions). Summing across them would double-count on a
      deployment that emits both, so collapse to one sample per entity per hour with max().
    */
    `| summarize bytes=max(${quoteField(cfg.valueField)}) by entity, bucket=bin(${quoteField(cfg.timeField)}, 1h)`,
    `| sort by bucket asc`,
  ]
  return lines.join('\n')
}

/** `-7d`, and `-1h` for anything under a day, matching Cribl's relative time syntax. */
export function lookbackEarliest(lookbackDays: number): string {
  if (!Number.isFinite(lookbackDays) || lookbackDays <= 0) return '-1h'
  if (lookbackDays < 1) return `-${Math.max(1, Math.ceil(lookbackDays * 24))}h`
  return `-${Math.ceil(lookbackDays)}d`
}

function numberFrom(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

/**
 * Bucket timestamps come back as epoch ms, epoch seconds, or an ISO string depending on the
 * Search version. Seconds are detected by magnitude — anything below ~1e11 is not plausibly a
 * millisecond timestamp in this century.
 */
export function bucketMsFrom(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v < 1e11 ? Math.round(v * 1000) : Math.round(v)
  }
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v)
    if (Number.isFinite(n)) return n < 1e11 ? Math.round(n * 1000) : Math.round(n)
    const t = Date.parse(v)
    if (Number.isFinite(t)) return t
  }
  return undefined
}

function pickFirst(row: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    const v = row[k]
    if (v !== undefined && v !== null && v !== '') return v
  }
  return undefined
}

/** Turn Search rows into per-entity ascending series. Pure, so schema handling is testable. */
export function parseHistoryRows(
  rows: Record<string, unknown>[],
  scope: HistoryScope,
): { series: EntitySeries[]; parsedCount: number } {
  const byEntity = new Map<string, Map<number, number>>()
  let parsedCount = 0

  for (const row of rows) {
    const entity = pickFirst(row, ['entity', 'input', 'output', '#input', '#output'])
    const bucket = bucketMsFrom(pickFirst(row, ['bucket', '_time', 'time']))
    const bytes = numberFrom(pickFirst(row, ['bytes', 'value', 'val', 'total']))
    if (typeof entity !== 'string' || !entity.trim()) continue
    if (bucket === undefined || bytes === undefined) continue

    parsedCount += 1
    const id = entity.trim()
    let buckets = byEntity.get(id)
    if (!buckets) {
      buckets = new Map()
      byEntity.set(id, buckets)
    }
    // Same entity + hour appearing twice means two metric names collapsed to one sample; keep the
    // larger rather than adding, for the double-count reason in buildHistoryQuery.
    const prev = buckets.get(bucket)
    buckets.set(bucket, prev === undefined ? bytes : Math.max(prev, bytes))
  }

  const series: EntitySeries[] = []
  for (const [entityId, buckets] of byEntity) {
    const points = [...buckets.entries()]
      .map(([bucketMs, bytes]) => ({ bucketMs, bytes }))
      .sort((a, b) => a.bucketMs - b.bucketMs)
    series.push({ entityId, scope, points })
  }
  series.sort((a, b) => a.entityId.localeCompare(b.entityId))
  return { series, parsedCount }
}

function summarize(
  scope: HistoryScope,
  query: string,
  rows: Record<string, unknown>[],
  parsed: { series: EntitySeries[]; parsedCount: number },
  jobId: string | undefined,
  error: string | null,
): HistoryDiagnostics {
  const buckets = new Set<number>()
  for (const s of parsed.series) for (const p of s.points) buckets.add(p.bucketMs)
  const sorted = [...buckets].sort((a, b) => a - b)
  return {
    scope,
    query,
    jobId,
    rowCount: rows.length,
    parsedCount: parsed.parsedCount,
    distinctEntities: parsed.series.length,
    distinctBuckets: sorted.length,
    oldestBucketMs: sorted[0],
    newestBucketMs: sorted[sorted.length - 1],
    sampleRows: rows.slice(0, 5),
    error,
  }
}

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
        diagnostics: summarize(scope, query, [], empty, undefined, 'Search job was created without an id'),
      }
    }

    const finished = await waitForSearchJob(opts, apiPrefix, jobId, { signal })
    const status = typeof finished?.status === 'string' ? finished.status : ''
    if (status && status !== 'completed') {
      return {
        series: [],
        diagnostics: summarize(scope, query, [], empty, jobId, `Search job ${status}`),
      }
    }

    const text = await fetchSearchResultsNdjson(opts, apiPrefix, jobId, { limit: 200_000 })
    const rows = filterSearchSummaryRows(parseNdjsonEvents(text))
    const parsed = parseHistoryRows(rows, scope)
    return { series: parsed.series, diagnostics: summarize(scope, query, rows, parsed, jobId, null) }
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') {
      // Stop the job server-side; an abandoned search keeps consuming Search capacity.
      if (apiPrefix && jobId) await cancelSearchJob(opts, apiPrefix, jobId)
      throw e
    }
    return {
      series: [],
      diagnostics: summarize(scope, query, [], empty, jobId, formatHttpErrorMessage(e)),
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
