import { describe, expect, it } from 'vitest'
import {
  MAX_STROKE,
  MIN_STROKE,
  confidenceDash,
  maxEdgeBytes,
  strokeWidth,
} from './edgeStyle'
import type { FlowEdge } from './buildFlowGraph'

function e(bytes?: number): FlowEdge {
  return {
    id: 'x',
    source: 'a',
    target: 'b',
    stage: 'pipeline-to-destination',
    confidence: 'pinned',
    routes: [],
    shadowed: false,
    bytes,
  }
}

describe('confidenceDash', () => {
  it('gives pinned a solid stroke and the two inferred levels distinct dashes', () => {
    expect(confidenceDash('pinned')).toBeUndefined()
    expect(confidenceDash('universal')).toBe('8 5')
    expect(confidenceDash('unknown')).toBe('2 4')
    expect(confidenceDash('universal')).not.toBe(confidenceDash('unknown'))
  })
})

describe('strokeWidth', () => {
  it('gives the largest measured edge the maximum width', () => {
    expect(strokeWidth(1000, 1000)).toBeCloseTo(MAX_STROKE)
  })

  it('uses a square-root scale, so a quarter of the volume is half the width above the floor', () => {
    const w = strokeWidth(250, 1000)
    expect(w - MIN_STROKE).toBeCloseTo((MAX_STROKE - MIN_STROKE) / 2)
  })

  it('falls back to the minimum when nothing measures the edge', () => {
    expect(strokeWidth(undefined, 1000)).toBe(MIN_STROKE)
    expect(strokeWidth(0, 1000)).toBe(MIN_STROKE)
    expect(strokeWidth(500, 0)).toBe(MIN_STROKE)
  })

  it('clamps an edge larger than the stated maximum instead of overflowing the scale', () => {
    expect(strokeWidth(5000, 1000)).toBeCloseTo(MAX_STROKE)
  })
})

describe('maxEdgeBytes', () => {
  it('finds the largest measured edge and ignores unmeasured ones', () => {
    expect(maxEdgeBytes([e(10), e(undefined), e(400), e(7)])).toBe(400)
  })

  it('is 0 when nothing is measured', () => {
    expect(maxEdgeBytes([e(undefined), e(undefined)])).toBe(0)
    expect(maxEdgeBytes([])).toBe(0)
  })
})
