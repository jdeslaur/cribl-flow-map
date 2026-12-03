/**
 * Rolling averages and a P99 threshold over the hourly series from `api/throughputHistory.ts`.
 *
 * `quantileSorted` and `sortedFiniteValues` are ported from cribl-throughput-alerts'
 * `throughputScoring.ts` — the same linear-interpolation quantile that app's P99 scoring already
 * uses, so both apps describe "P99" identically.
 *
 * The one rule everything here turns on: **the current, partial hour is excluded from every
 * statistic.** A bucket that is ten minutes old holds ten minutes of bytes. Averaging it in drags
 * every mean down, and comparing it against a P99 built from complete hours makes a quiet system
 * look like a collapse and then — as the hour fills — like a breach. So the newest complete hour
 * is the comparison basis, and the partial one is reported separately or not at all.
 *
 * Types imported from `throughputHistoryQuery.ts`, not `throughputHistory.ts` — this module is
 * also part of the backend function's import graph (`check-breaches.ts`), and `throughputHistory.ts`
 * pulls in `searchJobs.ts`/`criblClient.ts`, which reference Vite-only globals that don't type-check
 * under `tsconfig.backend.json`. A type-only import doesn't avoid this: tsc still type-checks the
 * whole source file to resolve the type, even though the import itself is erased at emit.
 */
import type { EntitySeries, HistoryScope, HourPoint } from '../api/throughputHistoryQuery'

export const HOUR_MS = 3_600_000

export function quantileSorted(sortedAsc: number[], q: number): number {
  if (sortedAsc.length === 0 || !Number.isFinite(q)) return Number.NaN
  if (sortedAsc.length === 1) return sortedAsc[0]!
  const clamped = Math.min(1, Math.max(0, q))
  const pos = clamped * (sortedAsc.length - 1)
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sortedAsc[lo]!
  const w = pos - lo
  return sortedAsc[lo]! * (1 - w) + sortedAsc[hi]! * w
}

export function sortedFiniteValues(values: number[]): number[] {
  const vals = values.filter((v) => typeof v === 'number' && Number.isFinite(v))
  vals.sort((a, b) => a - b)
  return vals
}

export type SuppressedReason = 'below-floor' | 'insufficient-history'

export type EntityStats = {
  entityId: string
  scope: HistoryScope
  /** Newest *complete* hour. The comparison basis — same unit and window length as `p99Bytes`. */
  latestHourBytes: number | undefined
  /** Bytes in the hour currently in progress. Shown for context, never used in a statistic. */
  partialHourBytes: number | undefined
  avg24hBytes: number | undefined
  avg7dBytes: number | undefined
  p99Bytes: number | undefined
  /** Complete hours with data, after the partial hour is dropped. */
  hoursWithData: number
  breach: boolean
  suppressedReason?: SuppressedReason
}

export type StatsOptions = {
  quantile: number
  /** Below this many complete hours, no P99 is published. A P99 of six points is noise. */
  minHoursForP99: number
  /** Entities quieter than this never breach — stops near-idle sources alerting on a blip. */
  minBytesPerHour: number
}

export const defaultStatsOptions: StatsOptions = {
  quantile: 0.99,
  minHoursForP99: 48,
  minBytesPerHour: 1024 * 1024,
}

/** Start of the hour containing `nowMs` — the boundary a complete hour must sit before. */
export function currentHourStart(nowMs: number): number {
  return Math.floor(nowMs / HOUR_MS) * HOUR_MS
}

function mean(values: number[]): number | undefined {
  const finite = values.filter((v) => Number.isFinite(v))
  if (finite.length === 0) return undefined
  return finite.reduce((a, b) => a + b, 0) / finite.length
}

/**
 * Split a series at the current hour boundary. Points at or after it are still accumulating;
 * points before it are final.
 */
export function splitCompleteHours(
  points: HourPoint[],
  nowMs: number,
): { complete: HourPoint[]; partial: HourPoint | undefined } {
  const boundary = currentHourStart(nowMs)
  const complete: HourPoint[] = []
  let partial: HourPoint | undefined
  for (const p of points) {
    if (p.bucketMs >= boundary) {
      // Keep the latest in-progress bucket if Search returned more than one past the boundary.
      if (!partial || p.bucketMs > partial.bucketMs) partial = p
    } else {
      complete.push(p)
    }
  }
  complete.sort((a, b) => a.bucketMs - b.bucketMs)
  return { complete, partial }
}

/**
 * Hours within `hours` of the newest complete hour, by timestamp rather than by array index.
 * A gap in the series must shorten the window, not reach further back — taking "the last 24
 * entries" of a sparse series silently averages over several days and calls it 24 hours.
 */
export function windowByTime(complete: HourPoint[], hours: number): HourPoint[] {
  if (complete.length === 0) return []
  const newest = complete[complete.length - 1]!.bucketMs
  const cutoff = newest - (hours - 1) * HOUR_MS
  return complete.filter((p) => p.bucketMs >= cutoff)
}

export function computeEntityStats(
  series: EntitySeries,
  nowMs: number,
  options: Partial<StatsOptions> = {},
): EntityStats {
  const o = { ...defaultStatsOptions, ...options }
  const { complete, partial } = splitCompleteHours(series.points, nowMs)

  const base: EntityStats = {
    entityId: series.entityId,
    scope: series.scope,
    latestHourBytes: undefined,
    partialHourBytes: partial?.bytes,
    avg24hBytes: undefined,
    avg7dBytes: undefined,
    p99Bytes: undefined,
    hoursWithData: complete.length,
    breach: false,
  }

  if (complete.length === 0) {
    return { ...base, suppressedReason: 'insufficient-history' }
  }

  const latest = complete[complete.length - 1]!
  const avg24h = mean(windowByTime(complete, 24).map((p) => p.bytes))
  const avg7d = mean(windowByTime(complete, 24 * 7).map((p) => p.bytes))

  const stats: EntityStats = {
    ...base,
    latestHourBytes: latest.bytes,
    avg24hBytes: avg24h,
    avg7dBytes: avg7d,
  }

  if (complete.length < o.minHoursForP99) {
    return { ...stats, suppressedReason: 'insufficient-history' }
  }

  /*
    The P99 is built from the *reference* hours only — everything except the hour being judged.
    Including the candidate in its own threshold pulls the threshold toward it, which is how a
    single large spike ends up declaring itself normal.
  */
  const reference = sortedFiniteValues(complete.slice(0, -1).map((p) => p.bytes))
  const p99 = quantileSorted(reference, o.quantile)
  if (!Number.isFinite(p99)) {
    return { ...stats, suppressedReason: 'insufficient-history' }
  }

  const withP99 = { ...stats, p99Bytes: p99 }

  if (latest.bytes < o.minBytesPerHour) {
    return { ...withP99, suppressedReason: 'below-floor' }
  }

  return { ...withP99, breach: latest.bytes > p99 }
}

/** Keyed by graph node id (`source:<id>` / `dest:<id>`) so the graph can attach stats directly. */
export function nodeIdForEntity(scope: HistoryScope, entityId: string): string {
  return scope === 'source' ? `source:${entityId}` : `dest:${entityId}`
}

export function computeAllStats(
  series: EntitySeries[],
  nowMs: number,
  options: Partial<StatsOptions> = {},
): Map<string, EntityStats> {
  const out = new Map<string, EntityStats>()
  for (const s of series) {
    out.set(nodeIdForEntity(s.scope, s.entityId), computeEntityStats(s, nowMs, options))
  }
  return out
}

export function breachingEntities(stats: Map<string, EntityStats>): EntityStats[] {
  return [...stats.values()]
    .filter((s) => s.breach)
    .sort((a, b) => (b.latestHourBytes ?? 0) - (a.latestHourBytes ?? 0))
}
