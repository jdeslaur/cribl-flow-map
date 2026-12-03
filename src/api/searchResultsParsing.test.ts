import { describe, expect, it } from 'vitest'
import {
  extractConcatenatedJsonObjects,
  filterSearchSummaryRows,
  parseNdjsonEvents,
} from './searchResultsParsing'

describe('extractConcatenatedJsonObjects', () => {
  it('splits objects that run together with no separator', () => {
    const raw = '{"a":1}{"b":2}{"c":3}'
    expect(extractConcatenatedJsonObjects(raw)).toEqual(['{"a":1}', '{"b":2}', '{"c":3}'])
  })

  it('does not get confused by braces inside string values', () => {
    const raw = '{"a":"}{"}{"b":2}'
    expect(extractConcatenatedJsonObjects(raw)).toEqual(['{"a":"}{"}', '{"b":2}'])
  })

  it('handles an escaped quote immediately before a closing brace', () => {
    const raw = String.raw`{"a":"x\""}`
    expect(extractConcatenatedJsonObjects(raw)).toEqual([raw])
  })

  it('tolerates whitespace between objects', () => {
    const raw = '{"a":1}\n  {"b":2}'
    expect(extractConcatenatedJsonObjects(raw)).toEqual(['{"a":1}', '{"b":2}'])
  })

  it('returns nothing for a string with no object in it', () => {
    expect(extractConcatenatedJsonObjects('')).toEqual([])
    expect(extractConcatenatedJsonObjects('   ')).toEqual([])
    expect(extractConcatenatedJsonObjects('not json at all')).toEqual([])
  })

  it('ignores an unbalanced trailing fragment rather than emitting a partial chunk', () => {
    const raw = '{"a":1}{"b":2'
    expect(extractConcatenatedJsonObjects(raw)).toEqual(['{"a":1}'])
  })
})

describe('filterSearchSummaryRows', () => {
  it('drops the leading summary row Search often sends first', () => {
    const rows = [
      { isFinished: true, job: { id: 'abc' }, resultCount: 3 },
      { entity: 'a', bytes: 1 },
      { entity: 'b', bytes: 2 },
    ]
    expect(filterSearchSummaryRows(rows)).toEqual([
      { entity: 'a', bytes: 1 },
      { entity: 'b', bytes: 2 },
    ])
  })

  it('matches by shape, not by the value of isFinished', () => {
    // false is still a boolean — the filter goes by type, not by whether the job actually
    // finished, so this is dropped exactly like isFinished: true would be.
    expect(filterSearchSummaryRows([{ isFinished: false, job: {} }])).toEqual([])
  })

  it('keeps a row whose job field is not the shape a real summary row has', () => {
    // A coincidental isFinished field on a real data row should not be enough to drop it unless
    // job also looks like the summary's — a string or an array job is not that shape.
    const rows = [
      { isFinished: true, job: 'not-an-object' },
      { isFinished: true, job: ['not', 'an', 'object'] },
      { isFinished: true },
    ]
    expect(filterSearchSummaryRows(rows)).toEqual(rows)
  })

  it('passes rows through unchanged when there is no summary row at all', () => {
    const rows = [{ entity: 'a' }, { entity: 'b' }]
    expect(filterSearchSummaryRows(rows)).toEqual(rows)
  })

  it('handles an empty array', () => {
    expect(filterSearchSummaryRows([])).toEqual([])
  })
})

describe('parseNdjsonEvents', () => {
  it('parses a plain JSON array', () => {
    expect(parseNdjsonEvents('[{"a":1},{"b":2}]')).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('unwraps a single object envelope carrying an items/events/results/data/records array', () => {
    expect(parseNdjsonEvents('{"items":[{"a":1}]}')).toEqual([{ a: 1 }])
    expect(parseNdjsonEvents('{"events":[{"a":1}]}')).toEqual([{ a: 1 }])
    expect(parseNdjsonEvents('{"results":[{"a":1}]}')).toEqual([{ a: 1 }])
  })

  it('falls through to concatenated-object scanning when the text is not one parseable value', () => {
    // This is the actual, documented Cribl Search /results shape: back-to-back objects with no
    // separating newline, which a naive JSON.parse on the whole string cannot handle.
    expect(parseNdjsonEvents('{"a":1}{"b":2}')).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('falls through to newline-delimited parsing as a last resort', () => {
    expect(parseNdjsonEvents('{"a":1}\n{"b":2}\n\n')).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('skips individual bad lines rather than failing the whole parse', () => {
    expect(parseNdjsonEvents('{"a":1}\nnot json\n{"b":2}')).toEqual([{ a: 1 }, { b: 2 }])
  })

  it('returns an empty array for empty or whitespace-only input', () => {
    expect(parseNdjsonEvents('')).toEqual([])
    expect(parseNdjsonEvents('   \n  ')).toEqual([])
  })

  it('end to end: the full summary-row-plus-concatenated-data shape Search actually returns', () => {
    const raw = '{"isFinished":true,"job":{"id":"x"}}{"entity":"a","bytes":1}{"entity":"b","bytes":2}'
    const rows = filterSearchSummaryRows(parseNdjsonEvents(raw))
    expect(rows).toEqual([
      { entity: 'a', bytes: 1 },
      { entity: 'b', bytes: 2 },
    ])
  })
})
