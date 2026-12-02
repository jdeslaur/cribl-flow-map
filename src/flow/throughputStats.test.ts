import { describe, expect, it } from 'vitest'
import {
  HOUR_MS,
  computeAllStats,
  computeEntityStats,
  currentHourStart,
  quantileSorted,
  splitCompleteHours,
  windowByTime,
} from './throughputStats'
import type { EntitySeries, HourPoint } from '../api/throughputHistory'

/** `hours` complete hourly buckets ending at the hour before `nowMs`. */
function seriesEndingBefore(nowMs: number, values: number[]): HourPoint[] {
  const lastComplete = currentHourStart(nowMs) - HOUR_MS
  return values.map((bytes, i) => ({
    bucketMs: lastComplete - (values.length - 1 - i) * HOUR_MS,
    bytes,
  }))
}

function entity(points: HourPoint[], scope: 'source' | 'destination' = 'source'): EntitySeries {
  return { entityId: 'syslog_tcp', scope, points }
}

const NOW = Date.parse('2026-12-01T10:30:00Z')

describe('quantileSorted', () => {
  it('interpolates between neighbours', () => {
    expect(quantileSorted([0, 10], 0.5)).toBe(5)
    expect(quantileSorted([0, 100], 0.99)).toBeCloseTo(99)
  })

  it('handles degenerate inputs without throwing', () => {
    expect(quantileSorted([], 0.99)).toBeNaN()
    expect(quantileSorted([42], 0.99)).toBe(42)
    expect(quantileSorted([1, 2, 3], Number.NaN)).toBeNaN()
  })

  it('clamps a quantile outside [0,1]', () => {
    expect(quantileSorted([1, 2, 3], 5)).toBe(3)
    expect(quantileSorted([1, 2, 3], -1)).toBe(1)
  })
})

describe('splitCompleteHours', () => {
  it('separates the in-progress hour from the complete ones', () => {
    const boundary = currentHourStart(NOW)
    const points: HourPoint[] = [
      { bucketMs: boundary - 2 * HOUR_MS, bytes: 100 },
      { bucketMs: boundary - HOUR_MS, bytes: 200 },
      { bucketMs: boundary, bytes: 7 },
    ]
    const { complete, partial } = splitCompleteHours(points, NOW)
    expect(complete.map((p) => p.bytes)).toEqual([100, 200])
    expect(partial?.bytes).toBe(7)
  })

  it('keeps only the newest bucket at or past the boundary', () => {
    const boundary = currentHourStart(NOW)
    const { partial } = splitCompleteHours(
      [
        { bucketMs: boundary, bytes: 5 },
        { bucketMs: boundary + HOUR_MS, bytes: 9 },
      ],
      NOW,
    )
    expect(partial?.bytes).toBe(9)
  })

  it('sorts complete hours ascending regardless of input order', () => {
    const boundary = currentHourStart(NOW)
    const { complete } = splitCompleteHours(
      [
        { bucketMs: boundary - HOUR_MS, bytes: 2 },
        { bucketMs: boundary - 3 * HOUR_MS, bytes: 1 },
      ],
      NOW,
    )
    expect(complete.map((p) => p.bytes)).toEqual([1, 2])
  })
})

describe('windowByTime', () => {
  it('takes hours by timestamp, not by array position', () => {
    // A sparse series: 3 points spread over 100 hours. A 24h window must return only the newest.
    const newest = currentHourStart(NOW) - HOUR_MS
    const points: HourPoint[] = [
      { bucketMs: newest - 100 * HOUR_MS, bytes: 1 },
      { bucketMs: newest - 50 * HOUR_MS, bytes: 2 },
      { bucketMs: newest, bytes: 3 },
    ]
    expect(windowByTime(points, 24).map((p) => p.bytes)).toEqual([3])
    expect(windowByTime(points, 24 * 7).map((p) => p.bytes)).toEqual([1, 2, 3])
  })

  it('is empty for an empty series', () => {
    expect(windowByTime([], 24)).toEqual([])
  })
})

describe('computeEntityStats — the partial hour never enters a statistic', () => {
  it('excludes the in-progress hour from averages and the comparison basis', () => {
    const boundary = currentHourStart(NOW)
    const points: HourPoint[] = [
      ...seriesEndingBefore(NOW, Array.from({ length: 50 }, () => 1000)),
      // Ten minutes into the current hour: a small number that is not a drop in traffic.
      { bucketMs: boundary, bytes: 120 },
    ]
    const s = computeEntityStats(entity(points), NOW, { minBytesPerHour: 0 })
    expect(s.latestHourBytes).toBe(1000)
    expect(s.partialHourBytes).toBe(120)
    expect(s.avg24hBytes).toBe(1000)
    expect(s.avg7dBytes).toBe(1000)
    expect(s.hoursWithData).toBe(50)
    // 120 would be far under any threshold; the flat 1000s must not look like a breach either.
    expect(s.breach).toBe(false)
  })
})

describe('computeEntityStats — averages', () => {
  it('computes 24h over the last 24 hours and 7d over everything present', () => {
    // 48 hours: first 24 at 100, last 24 at 300.
    const values = [...Array.from({ length: 24 }, () => 100), ...Array.from({ length: 24 }, () => 300)]
    const s = computeEntityStats(entity(seriesEndingBefore(NOW, values)), NOW, { minBytesPerHour: 0 })
    expect(s.avg24hBytes).toBe(300)
    expect(s.avg7dBytes).toBe(200)
  })

  it('reports averages on a short window, with the hour count alongside', () => {
    const s = computeEntityStats(entity(seriesEndingBefore(NOW, [10, 20, 30])), NOW)
    expect(s.avg24hBytes).toBe(20)
    expect(s.avg7dBytes).toBe(20)
    expect(s.hoursWithData).toBe(3)
    // Averages are useful at 3 hours; a P99 is not.
    expect(s.p99Bytes).toBeUndefined()
    expect(s.suppressedReason).toBe('insufficient-history')
  })
})

describe('computeEntityStats — suppression', () => {
  it('publishes no P99 below minHoursForP99', () => {
    const s = computeEntityStats(entity(seriesEndingBefore(NOW, Array(10).fill(500))), NOW, {
      minHoursForP99: 48,
    })
    expect(s.p99Bytes).toBeUndefined()
    expect(s.breach).toBe(false)
    expect(s.suppressedReason).toBe('insufficient-history')
  })

  it('suppresses a near-idle entity even when it exceeds its own tiny P99', () => {
    // 49 hours of near-silence, then a "spike" of 2KB. Relatively huge, absolutely irrelevant.
    const values = [...Array.from({ length: 48 }, () => 10), 2048]
    const s = computeEntityStats(entity(seriesEndingBefore(NOW, values)), NOW, {
      minHoursForP99: 48,
      minBytesPerHour: 1024 * 1024,
    })
    expect(s.p99Bytes).toBeDefined()
    expect(s.suppressedReason).toBe('below-floor')
    expect(s.breach).toBe(false)
  })

  it('reports insufficient-history for a series with no complete hours', () => {
    const s = computeEntityStats(entity([{ bucketMs: currentHourStart(NOW), bytes: 999 }]), NOW)
    expect(s.hoursWithData).toBe(0)
    expect(s.latestHourBytes).toBeUndefined()
    expect(s.partialHourBytes).toBe(999)
    expect(s.suppressedReason).toBe('insufficient-history')
  })
})

describe('computeEntityStats — breach detection', () => {
  const flat = () => Array.from({ length: 60 }, () => 1_000_000)

  it('flags the newest complete hour when it exceeds the reference P99', () => {
    const values = [...flat(), 50_000_000]
    const s = computeEntityStats(entity(seriesEndingBefore(NOW, values)), NOW, { minHoursForP99: 48 })
    expect(s.breach).toBe(true)
    expect(s.latestHourBytes).toBe(50_000_000)
    expect(s.p99Bytes).toBe(1_000_000)
  })

  it('does not flag a value equal to the P99', () => {
    const s = computeEntityStats(entity(seriesEndingBefore(NOW, flat())), NOW, { minHoursForP99: 48 })
    expect(s.p99Bytes).toBe(1_000_000)
    expect(s.latestHourBytes).toBe(1_000_000)
    expect(s.breach).toBe(false)
  })

  it('excludes the judged hour from its own threshold', () => {
    // One enormous hour at the end. If it were included in the reference set, the 0.99 quantile
    // would be dragged up toward it and the spike would declare itself normal.
    const values = [...Array.from({ length: 99 }, () => 1_000_000), 900_000_000]
    const s = computeEntityStats(entity(seriesEndingBefore(NOW, values)), NOW, { minHoursForP99: 48 })
    expect(s.p99Bytes).toBe(1_000_000)
    expect(s.breach).toBe(true)
  })

  it('respects a lower quantile setting', () => {
    const values = [...Array.from({ length: 50 }, (_, i) => i * 1_000_000), 30_000_000]
    const high = computeEntityStats(entity(seriesEndingBefore(NOW, values)), NOW, {
      minHoursForP99: 48,
      quantile: 0.99,
    })
    const low = computeEntityStats(entity(seriesEndingBefore(NOW, values)), NOW, {
      minHoursForP99: 48,
      quantile: 0.5,
    })
    expect(high.breach).toBe(false)
    expect(low.breach).toBe(true)
  })
})

describe('computeAllStats', () => {
  it('keys stats by graph node id so the graph can attach them directly', () => {
    const src: EntitySeries = { entityId: 'syslog_tcp', scope: 'source', points: seriesEndingBefore(NOW, [1]) }
    const dst: EntitySeries = { entityId: 's3_archive', scope: 'destination', points: seriesEndingBefore(NOW, [2]) }
    const stats = computeAllStats([src, dst], NOW)
    expect([...stats.keys()].sort()).toEqual(['dest:s3_archive', 'source:syslog_tcp'])
    expect(stats.get('dest:s3_archive')?.scope).toBe('destination')
  })
})
