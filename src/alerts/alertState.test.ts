import { describe, expect, it } from 'vitest'
import { coerceAlertState, pruneAlertState, recordFired, shouldFire, type AlertState } from './alertState'

const HOUR = 3_600_000
const NOW = Date.parse('2026-12-01T10:00:00Z')

describe('shouldFire', () => {
  it('fires for an entity never seen before', () => {
    expect(shouldFire('source:a', NOW, {}, HOUR)).toBe(true)
  })

  it('suppresses inside the cooldown and fires once it elapses', () => {
    const state: AlertState = { 'source:a': { lastFiredMs: NOW - 30 * 60_000, lastValue: 1 } }
    expect(shouldFire('source:a', NOW, state, HOUR)).toBe(false)
    expect(shouldFire('source:a', NOW + 31 * 60_000, state, HOUR)).toBe(true)
  })

  it('fires exactly at the cooldown boundary', () => {
    const state: AlertState = { 'source:a': { lastFiredMs: NOW - HOUR, lastValue: 1 } }
    expect(shouldFire('source:a', NOW, state, HOUR)).toBe(true)
  })

  it('fires every evaluation when the cooldown is zero', () => {
    const state: AlertState = { 'source:a': { lastFiredMs: NOW, lastValue: 1 } }
    expect(shouldFire('source:a', NOW, state, 0)).toBe(true)
  })

  it('does not strand an entity when the clock moved backwards', () => {
    // Sleep/resume or an NTP correction can leave lastFiredMs in the future; without this the
    // entity stays in cooldown until the clock catches up.
    const state: AlertState = { 'source:a': { lastFiredMs: NOW + 5 * HOUR, lastValue: 1 } }
    expect(shouldFire('source:a', NOW, state, HOUR)).toBe(true)
  })

  it('tracks entities independently', () => {
    const state: AlertState = { 'source:a': { lastFiredMs: NOW, lastValue: 1 } }
    expect(shouldFire('source:a', NOW, state, HOUR)).toBe(false)
    expect(shouldFire('dest:b', NOW, state, HOUR)).toBe(true)
  })
})

describe('recordFired', () => {
  it('returns a new state without mutating the old one', () => {
    const before: AlertState = {}
    const after = recordFired('source:a', NOW, 500, before)
    expect(before).toEqual({})
    expect(after['source:a']).toEqual({ lastFiredMs: NOW, lastValue: 500 })
  })

  it('overwrites a previous entry for the same entity', () => {
    const state = recordFired('source:a', NOW, 1, { 'source:a': { lastFiredMs: 1, lastValue: 9 } })
    expect(state['source:a']).toEqual({ lastFiredMs: NOW, lastValue: 1 })
  })
})

describe('pruneAlertState', () => {
  it('drops entries older than the retention horizon', () => {
    const state: AlertState = {
      fresh: { lastFiredMs: NOW - HOUR, lastValue: 1 },
      stale: { lastFiredMs: NOW - 10 * 24 * HOUR, lastValue: 1 },
    }
    expect(Object.keys(pruneAlertState(state, NOW, HOUR))).toEqual(['fresh'])
  })

  it('keeps at least a day even with a tiny cooldown', () => {
    const state: AlertState = { recent: { lastFiredMs: NOW - 12 * HOUR, lastValue: 1 } }
    expect(Object.keys(pruneAlertState(state, NOW, 1000))).toEqual(['recent'])
  })
})

describe('coerceAlertState', () => {
  it('keeps well-formed entries and drops malformed ones', () => {
    const out = coerceAlertState({
      good: { lastFiredMs: 123, lastValue: 4 },
      noTimestamp: { lastValue: 4 },
      notAnObject: 5,
      nullEntry: null,
    })
    expect(Object.keys(out)).toEqual(['good'])
  })

  it('defaults a missing lastValue to zero', () => {
    expect(coerceAlertState({ a: { lastFiredMs: 1 } }).a).toEqual({ lastFiredMs: 1, lastValue: 0 })
  })

  it('returns an empty state for junk', () => {
    expect(coerceAlertState(null)).toEqual({})
    expect(coerceAlertState([])).toEqual({})
    expect(coerceAlertState('nope')).toEqual({})
  })
})
