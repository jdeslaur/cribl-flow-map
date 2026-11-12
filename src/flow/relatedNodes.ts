/**
 * What stays lit when a node is pinned.
 *
 * This walks **routes, not edges**. Walking the graph looks right and is wrong: several routes
 * share one pipeline node, so following any source→pipeline edge into any pipeline→destination
 * edge produces paths no route creates. Pinning `syslog_tcp` that way would light up a dynamic
 * output only `http_in` reaches.
 *
 * A route row is the real unit of a path, so pinning a node selects the routes that touch it and
 * lights exactly what those routes touch. Pinning a destination therefore answers "what feeds
 * this" precisely, which is the question the App exists for.
 */
import type { FlowEdge } from './buildFlowGraph'

export type Related = { nodeIds: Set<string>; edgeIds: Set<string> }

/** Route keys that involve the pinned node, by the role the node plays in the route. */
function routeKeysTouching(pinnedId: string, edges: FlowEdge[]): Set<string> {
  const keys = new Set<string>()
  for (const e of edges) {
    for (const r of e.routes) {
      const touches =
        // as this route's source
        (e.stage === 'source-to-pipeline' && e.source === pinnedId) ||
        // as this route's pipeline
        r.pipelineNodeId === pinnedId ||
        // as this route's destination
        r.destNodeId === pinnedId
      if (touches) keys.add(r.key)
    }
  }
  return keys
}

export function relatedToNode(pinnedId: string | null, edges: FlowEdge[]): Related | null {
  if (!pinnedId) return null

  const keys = routeKeysTouching(pinnedId, edges)
  const nodeIds = new Set<string>([pinnedId])
  const edgeIds = new Set<string>()

  for (const e of edges) {
    if (!e.routes.some((r) => keys.has(r.key))) continue
    edgeIds.add(e.id)
    nodeIds.add(e.source)
    nodeIds.add(e.target)
  }

  return { nodeIds, edgeIds }
}
