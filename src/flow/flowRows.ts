/**
 * Exact source → pipeline → destination rows.
 *
 * Built from each stage-A edge's own `routes`, never from pairing stage-A edges with stage-B
 * edges: several routes share one pipeline node, so that pairing produces triples no route
 * creates. Each `EdgeRoute` already carries its own pipeline and destination, so a row here is
 * one route's actual binding and nothing is inferred beyond the source resolution that
 * `confidence` already labels.
 */
import type { Confidence, FlowGraph } from './buildFlowGraph'

export type FlowRow = {
  key: string
  sourceId: string
  source: string
  pipeline: string
  destination: string
  confidence: Confidence
  shadowed: boolean
  routeId: string
  order: number
  filter: string
  final: boolean
  bytes?: number
}

export function buildFlowRows(graph: FlowGraph): FlowRow[] {
  const label = new Map(graph.nodes.map((n) => [n.id, n.label]))

  const rows: FlowRow[] = []
  for (const edge of graph.edges) {
    if (edge.stage !== 'source-to-pipeline') continue
    for (const r of edge.routes) {
      rows.push({
        key: `${edge.source}|${r.key}`,
        sourceId: edge.source,
        source: label.get(edge.source) ?? edge.source,
        pipeline: label.get(r.pipelineNodeId) ?? r.pipelineId ?? '—',
        destination: label.get(r.destNodeId) ?? r.outputId ?? '—',
        confidence: r.confidence,
        shadowed: r.shadowed,
        routeId: r.routeId,
        order: r.order,
        filter: r.filter,
        final: r.final,
        bytes: r.bytes,
      })
    }
  }

  return rows.sort(
    (a, b) =>
      (b.bytes ?? -1) - (a.bytes ?? -1) ||
      a.source.localeCompare(b.source) ||
      a.order - b.order,
  )
}
