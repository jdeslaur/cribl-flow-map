/**
 * Three-column layout for the flow graph. Pure, React-free and deterministic: the same graph
 * always lays out identically, so a refresh does not reshuffle the picture under the user's
 * cursor and tests can assert exact coordinates.
 */
import type { FlowEdge, FlowNode, Stage } from './buildFlowGraph'

export const NODE_WIDTH = 230
export const NODE_HEIGHT = 76
export const COLUMN_GAP = 170
export const ROW_GAP = 26

const STAGE_ORDER: Stage[] = ['source', 'pipeline', 'destination']

export type Position = { x: number; y: number }
export type Layout = Record<string, Position>

/** Column x for a stage. Exported so the canvas can draw column headers at the same offsets. */
export function columnX(stage: Stage): number {
  return STAGE_ORDER.indexOf(stage) * (NODE_WIDTH + COLUMN_GAP)
}

function metricValue(n: FlowNode): number {
  return n.metric?.value ?? -1
}

/**
 * Seed order within a column: biggest measured throughput first, ties broken by label so the
 * result does not depend on object insertion order. Nodes with no metric sort last — they are
 * usually the orphans and the synthetic nodes, and the eye should land on traffic first.
 */
function seedOrder(nodes: FlowNode[]): FlowNode[] {
  return [...nodes].sort((a, b) => {
    const d = metricValue(b) - metricValue(a)
    if (d !== 0) return d
    return a.id.localeCompare(b.id)
  })
}

/**
 * One barycenter pass: reorder `column` by the mean index of each node's neighbours in
 * `fixedIndex`. Nodes with no neighbour in that direction keep their current relative position
 * so a sweep never scatters the orphans.
 */
function barycenterPass(
  column: string[],
  fixedIndex: Map<string, number>,
  neighbours: Map<string, string[]>,
): string[] {
  const keyed = column.map((id, i) => {
    const ns = neighbours.get(id) ?? []
    const idxs = ns.map((n) => fixedIndex.get(n)).filter((v): v is number => v !== undefined)
    const bary = idxs.length > 0 ? idxs.reduce((a, b) => a + b, 0) / idxs.length : i
    return { id, bary, i }
  })
  keyed.sort((a, b) => (a.bary !== b.bary ? a.bary - b.bary : a.i - b.i))
  return keyed.map((k) => k.id)
}

function indexMap(ids: string[]): Map<string, number> {
  return new Map(ids.map((id, i) => [id, i]))
}

export function layoutColumns(nodes: FlowNode[], edges: FlowEdge[]): Layout {
  const columns: Record<Stage, string[]> = {
    source: seedOrder(nodes.filter((n) => n.stage === 'source')).map((n) => n.id),
    pipeline: seedOrder(nodes.filter((n) => n.stage === 'pipeline')).map((n) => n.id),
    destination: seedOrder(nodes.filter((n) => n.stage === 'destination')).map((n) => n.id),
  }

  const incoming = new Map<string, string[]>()
  const outgoing = new Map<string, string[]>()
  for (const e of edges) {
    const inc = incoming.get(e.target) ?? []
    inc.push(e.source)
    incoming.set(e.target, inc)
    const out = outgoing.get(e.source) ?? []
    out.push(e.target)
    outgoing.set(e.source, out)
  }

  // Forward sweep (left column fixed, pull the right columns into line), then back. Two sweeps
  // get most of the crossing reduction available; more passes churn the order for little gain.
  let srcIdx = indexMap(columns.source)
  columns.pipeline = barycenterPass(columns.pipeline, srcIdx, incoming)
  let pipeIdx = indexMap(columns.pipeline)
  columns.destination = barycenterPass(columns.destination, pipeIdx, incoming)

  const destIdx = indexMap(columns.destination)
  columns.pipeline = barycenterPass(columns.pipeline, destIdx, outgoing)
  pipeIdx = indexMap(columns.pipeline)
  columns.source = barycenterPass(columns.source, pipeIdx, outgoing)
  srcIdx = indexMap(columns.source)

  // Centre the shorter columns against the tallest one so the graph reads as a band rather than
  // three lists all starting at the top.
  const tallest = Math.max(columns.source.length, columns.pipeline.length, columns.destination.length)
  const layout: Layout = {}
  for (const stage of STAGE_ORDER) {
    const ids = columns[stage]
    const offset = ((tallest - ids.length) * (NODE_HEIGHT + ROW_GAP)) / 2
    ids.forEach((id, i) => {
      layout[id] = { x: columnX(stage), y: Math.round(offset + i * (NODE_HEIGHT + ROW_GAP)) }
    })
  }
  return layout
}
