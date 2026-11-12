/**
 * How a `FlowEdge` turns into stroke geometry. Pure so the encoding rules are testable rather
 * than buried in JSX — and the rules are the honest-reporting part of this App, so they should be.
 */
import type { Confidence, FlowEdge } from './buildFlowGraph'

export const MIN_STROKE = 1.5
export const MAX_STROKE = 9

/** Dash patterns carry confidence; see `buildFlowGraph` for why confidence exists at all. */
export function confidenceDash(confidence: Confidence): string | undefined {
  switch (confidence) {
    case 'pinned':
      return undefined
    case 'universal':
      return '8 5'
    case 'unknown':
      return '2 4'
  }
}

export function confidenceLabel(confidence: Confidence): string {
  switch (confidence) {
    case 'pinned':
      return 'Pinned — the filter names this input'
    case 'universal':
      return 'Catch-all — every enabled input can reach this'
    case 'unknown':
      return 'Unmatched — the filter tests event fields, not inputs'
  }
}

/**
 * Stroke width from measured bytes, on a square-root scale against the largest measured edge.
 * Square root rather than linear because width reads as area to the eye; linear width makes a
 * 10× difference look like 100×.
 *
 * `undefined` bytes means nothing measures this edge, and it gets the minimum width — the
 * alternative is inventing a number, which this App does not do.
 */
export function strokeWidth(bytes: number | undefined, maxBytes: number): number {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return MIN_STROKE
  if (maxBytes <= 0) return MIN_STROKE
  const ratio = Math.sqrt(Math.min(bytes, maxBytes) / maxBytes)
  return MIN_STROKE + ratio * (MAX_STROKE - MIN_STROKE)
}

/** Largest measured edge, used as the scale's upper bound. 0 when nothing is measured. */
export function maxEdgeBytes(edges: FlowEdge[]): number {
  let max = 0
  for (const e of edges) {
    if (e.bytes !== undefined && Number.isFinite(e.bytes) && e.bytes > max) max = e.bytes
  }
  return max
}
