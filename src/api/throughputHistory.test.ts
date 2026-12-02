import { describe, expect, it } from 'vitest'
import {
  bucketMsFrom,
  buildHistoryQuery,
  coalesceExpr,
  defaultHistoryConfig,
  isBareIdentifier,
  lookbackEarliest,
  parseHistoryRows,
  quoteField,
} from './throughputHistory'

/**
 * A backtick-quoting attempt here was live-tested against a real Cribl.Cloud deployment and
 * rejected by the parser outright: `{"message":"token recognition error at: '\`'; ...
 * \"name\":\"KustoError\"}`. These tests exist so that failure can never happen again.
 */
describe('isBareIdentifier', () => {
  it('accepts a plain identifier and rejects anything that would need escaping', () => {
    expect(isBareIdentifier('value')).toBe(true)
    expect(isBareIdentifier('_time')).toBe(true)
    expect(isBareIdentifier('#input')).toBe(false)
    expect(isBareIdentifier('my field')).toBe(false)
  })
})

describe('quoteField', () => {
  it('passes a field name through unchanged', () => {
    // There is no confirmed Cribl Search syntax for escaping a non-identifier field name, so this
    // never attempts one — callers with a list of candidates (coalesceExpr) drop the unsafe ones
    // instead of routing them through here.
    expect(quoteField('value')).toBe('value')
    expect(quoteField('#input')).toBe('#input')
  })
})

describe('coalesceExpr', () => {
  it('emits a bare field for one candidate and coalesce for several', () => {
    expect(coalesceExpr(['input'])).toBe('input')
    expect(coalesceExpr(['input', 'alt_input'])).toBe('coalesce(input, alt_input)')
  })

  it('drops a candidate that is not a bare identifier rather than try to escape it', () => {
    expect(coalesceExpr(['#input', 'input'])).toBe('input')
    expect(coalesceExpr(['#input', '#also_bad'])).toBe('entity')
  })

  it('ignores blanks and survives an empty list', () => {
    expect(coalesceExpr(['', '  ', 'input'])).toBe('input')
    expect(coalesceExpr([])).toBe('entity')
  })
})

describe('buildHistoryQuery', () => {
  it('builds an hourly source rollup with the bare dimension field', () => {
    const q = buildHistoryQuery(defaultHistoryConfig, 'source')
    expect(q).toContain('dataset="cribl_metrics"')
    expect(q).toContain('metric in ("source.in_bytes", "total.in_bytes")')
    expect(q).toContain('extend entity=input')
    expect(q).toContain('bucket=bin(_time, 1h)')
    expect(q).toContain('sort by bucket asc')
  })

  it('uses the output dimension and metric for the destination scope', () => {
    const q = buildHistoryQuery(defaultHistoryConfig, 'destination')
    expect(q).toContain('metric in ("total.out_bytes")')
    expect(q).toContain('extend entity=output')
    expect(q).not.toContain('#input')
    expect(q).not.toContain('#output')
  })

  it('never emits a backtick, for any scope, with the config as shipped', () => {
    // The regression test for the live failure: whatever the query construction does, it must
    // never again produce a token Cribl Search's parser rejects.
    expect(buildHistoryQuery(defaultHistoryConfig, 'source')).not.toContain('`')
    expect(buildHistoryQuery(defaultHistoryConfig, 'destination')).not.toContain('`')
  })

  it('never emits a backtick even if Settings is configured with a non-identifier field name', () => {
    const q = buildHistoryQuery(
      { ...defaultHistoryConfig, sourceFields: ['#input', 'weird field', 'input'] },
      'source',
    )
    expect(q).not.toContain('`')
    expect(q).toContain('entity=input')
  })

  it('aggregates with max, not sum, across equivalent metric names', () => {
    // A deployment emitting both source.in_bytes and total.in_bytes would double-count on sum().
    expect(buildHistoryQuery(defaultHistoryConfig, 'source')).toContain('bytes=max(value)')
  })

  it('honours overridden field names', () => {
    const q = buildHistoryQuery(
      {
        ...defaultHistoryConfig,
        dataset: 'my_metrics',
        metricField: 'm',
        valueField: 'v',
        timeField: 'ts',
        sourceFields: ['in_id'],
        sourceMetricNames: ['custom.bytes'],
      },
      'source',
    )
    expect(q).toContain('dataset="my_metrics"')
    expect(q).toContain('m in ("custom.bytes")')
    expect(q).toContain('entity=in_id')
    expect(q).toContain('bytes=max(v)')
    expect(q).toContain('bin(ts, 1h)')
  })

  it('escapes quotes in a dataset name rather than breaking out of the literal', () => {
    const q = buildHistoryQuery({ ...defaultHistoryConfig, dataset: 'we"ird' }, 'source')
    expect(q).toContain('dataset="we\\"ird"')
  })
})

describe('lookbackEarliest', () => {
  it('uses days at or above one and hours below', () => {
    expect(lookbackEarliest(7)).toBe('-7d')
    expect(lookbackEarliest(1)).toBe('-1d')
    expect(lookbackEarliest(0.5)).toBe('-12h')
  })

  it('falls back to an hour for nonsense input', () => {
    expect(lookbackEarliest(0)).toBe('-1h')
    expect(lookbackEarliest(Number.NaN)).toBe('-1h')
  })
})

describe('bucketMsFrom', () => {
  it('passes through epoch milliseconds', () => {
    expect(bucketMsFrom(1_764_588_000_000)).toBe(1_764_588_000_000)
  })

  it('promotes epoch seconds to milliseconds', () => {
    expect(bucketMsFrom(1_764_588_000)).toBe(1_764_588_000_000)
  })

  it('parses an ISO string', () => {
    expect(bucketMsFrom('2026-12-01T10:00:00Z')).toBe(Date.parse('2026-12-01T10:00:00Z'))
  })

  it('returns undefined for junk', () => {
    expect(bucketMsFrom(null)).toBeUndefined()
    expect(bucketMsFrom('')).toBeUndefined()
    expect(bucketMsFrom('not a time')).toBeUndefined()
  })
})

describe('parseHistoryRows', () => {
  it('groups rows into ascending per-entity series', () => {
    const { series, parsedCount } = parseHistoryRows(
      [
        { entity: 'b', bucket: 2000, bytes: 20 },
        { entity: 'a', bucket: 2000, bytes: 10 },
        { entity: 'a', bucket: 1000, bytes: 5 },
      ],
      'source',
    )
    expect(parsedCount).toBe(3)
    expect(series.map((s) => s.entityId)).toEqual(['a', 'b'])
    expect(series[0].points.map((p) => p.bucketMs)).toEqual([1_000_000, 2_000_000])
    expect(series[0].scope).toBe('source')
  })

  it('falls back through alternate field names', () => {
    const { series } = parseHistoryRows([{ '#input': 'syslog', _time: 1000, value: 42 }], 'source')
    expect(series[0].entityId).toBe('syslog')
    expect(series[0].points[0].bytes).toBe(42)
  })

  it('keeps the larger value when one entity-hour appears twice', () => {
    const { series } = parseHistoryRows(
      [
        { entity: 'a', bucket: 1000, bytes: 10 },
        { entity: 'a', bucket: 1000, bytes: 30 },
      ],
      'source',
    )
    // Summing here would double-count two metric names for the same quantity.
    expect(series[0].points).toEqual([{ bucketMs: 1_000_000, bytes: 30 }])
  })

  it('skips rows missing an entity, a bucket or a value, and counts only what parsed', () => {
    const { series, parsedCount } = parseHistoryRows(
      [
        { entity: 'a', bucket: 1000, bytes: 1 },
        { entity: '', bucket: 1000, bytes: 1 },
        { entity: 'b', bytes: 1 },
        { entity: 'c', bucket: 1000 },
        { entity: 'd', bucket: 1000, bytes: 'not a number' },
      ],
      'source',
    )
    expect(parsedCount).toBe(1)
    expect(series.map((s) => s.entityId)).toEqual(['a'])
  })

  it('accepts a numeric string value', () => {
    const { series } = parseHistoryRows([{ entity: 'a', bucket: 1000, bytes: '123' }], 'source')
    expect(series[0].points[0].bytes).toBe(123)
  })

  it('returns nothing for no rows', () => {
    expect(parseHistoryRows([], 'destination')).toEqual({ series: [], parsedCount: 0 })
  })
})
