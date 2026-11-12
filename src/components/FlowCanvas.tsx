import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Edge,
  type NodeChange,
  type NodeMouseHandler,
  type EdgeMouseHandler,
} from '@xyflow/react'
import type { FlowGraph, Stage } from '../flow/buildFlowGraph'
import { columnX, type Layout } from '../flow/layoutColumns'
import { confidenceDash, maxEdgeBytes, strokeWidth } from '../flow/edgeStyle'
import { relatedToNode } from '../flow/relatedNodes'
import { nodeTypes, type FlowCardNode } from './FlowNodeCard'
import { FlowEdgeTooltip, type HoveredEdge } from './FlowEdgeTooltip'

const STAGE_STROKE: Record<Stage, string> = {
  source: 'var(--fm-source)',
  pipeline: 'var(--fm-pipe)',
  destination: 'var(--fm-dest)',
}

export type FlowCanvasProps = {
  graph: FlowGraph
  layout: Layout
  onNodeMoved: (id: string, x: number, y: number) => void
}

const FIT_VIEW_OPTIONS = { padding: 0.15, duration: 0 } as const

function Canvas({ graph, layout, onNodeMoved }: FlowCanvasProps) {
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const [hovered, setHovered] = useState<HoveredEdge | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const { fitView } = useReactFlow()

  /** Once the user has panned, zoomed or dragged, the viewport is theirs — stop re-fitting it. */
  const interactedRef = useRef(false)

  const related = useMemo(() => relatedToNode(pinnedId, graph.edges), [pinnedId, graph.edges])
  const maxBytes = useMemo(() => maxEdgeBytes(graph.edges), [graph.edges])

  const nodeKey = useMemo(() => graph.nodes.map((n) => n.id).join('|'), [graph.nodes])

  // A new graph is a new picture, so re-fit and hand the viewport back to the auto-fit.
  useEffect(() => {
    interactedRef.current = false
    const raf = requestAnimationFrame(() => fitView(FIT_VIEW_OPTIONS))
    return () => cancelAnimationFrame(raf)
  }, [nodeKey, fitView])

  // React Flow keeps the viewport when its container resizes, which left the graph fitted to a
  // stale (much smaller) box — a tiny picture in the corner of a large canvas.
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      if (interactedRef.current) return
      fitView(FIT_VIEW_OPTIONS)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [fitView])

  /*
    Nodes live in React Flow's own state rather than being recomputed into the `nodes` prop on
    every render. The `nodes` prop is only half of the controlled contract: React Flow also emits
    `dimensions` changes through `onNodesChange`, and a handler that drops them leaves every node
    with no `measured` size — which is why the MiniMap rendered empty and dragging had nothing to
    move. `useNodesState` applies all of them.
  */
  const [rfNodes, setRfNodes, applyNodeChanges] = useNodesState<FlowCardNode>([])

  // Read through refs so rebuilding the node list keeps the current focus without making focus
  // changes a reason to rebuild — a rebuild discards measured sizes.
  const relatedRef = useRef(related)
  relatedRef.current = related
  const pinnedRef = useRef(pinnedId)
  pinnedRef.current = pinnedId

  useEffect(() => {
    const rel = relatedRef.current
    const pin = pinnedRef.current
    setRfNodes(
      graph.nodes.map((n) => ({
        id: n.id,
        type: 'flowCard' as const,
        position: layout[n.id] ?? { x: columnX(n.stage), y: 0 },
        data: {
          node: n,
          dimmed: rel !== null && !rel.nodeIds.has(n.id),
          pinned: pin === n.id,
        },
      })),
    )
  }, [graph.nodes, layout, setRfNodes])

  // Focus changes touch `data` only, so positions and measured sizes survive.
  useEffect(() => {
    setRfNodes((prev) =>
      prev.map((n) => {
        const dimmed = related !== null && !related.nodeIds.has(n.id)
        const pinned = pinnedId === n.id
        if (n.data.dimmed === dimmed && n.data.pinned === pinned) return n
        return { ...n, data: { ...n.data, dimmed, pinned } }
      }),
    )
  }, [related, pinnedId, setRfNodes])

  const edges: Edge[] = useMemo(
    () =>
      graph.edges.map((e) => {
        const dimmed = related !== null && !related.edgeIds.has(e.id)
        const stage: Stage = e.stage === 'source-to-pipeline' ? 'source' : 'pipeline'
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          type: 'default',
          className: dimmed ? 'fm-edge-dimmed' : undefined,
          // A shadowed edge is a real warning state, so it wears the reserved warning colour —
          // and says "shadowed" in the tooltip, the table and the legend, never colour alone.
          style: {
            stroke: e.shadowed ? 'var(--fm-warn)' : STAGE_STROKE[stage],
            strokeWidth: strokeWidth(e.bytes, maxBytes),
            strokeDasharray: confidenceDash(e.confidence),
          },
          interactionWidth: 24,
        }
      }),
    [graph.edges, related, maxBytes],
  )

  const onNodesChange = useCallback(
    (changes: NodeChange<FlowCardNode>[]) => {
      applyNodeChanges(changes)
      for (const c of changes) {
        // Persist only when the drag ends; every intermediate frame would be a KV write.
        if (c.type === 'position' && c.dragging === false && c.position) {
          onNodeMoved(c.id, c.position.x, c.position.y)
        }
      }
    },
    [applyNodeChanges, onNodeMoved],
  )

  const onNodeClick: NodeMouseHandler<FlowCardNode> = useCallback((_, node) => {
    setPinnedId((cur) => (cur === node.id ? null : node.id))
  }, [])

  /** `event` is null for a programmatic move, so this only latches on real user input. */
  const markInteracted = useCallback((event: unknown) => {
    if (event) interactedRef.current = true
  }, [])

  const onEdgeEnter: EdgeMouseHandler = useCallback(
    (event, edge) => {
      const found = graph.edges.find((e) => e.id === edge.id)
      if (!found) return
      const box = wrapRef.current?.getBoundingClientRect()
      setHovered({
        edge: found,
        x: event.clientX - (box?.left ?? 0),
        y: event.clientY - (box?.top ?? 0),
      })
    },
    [graph.edges],
  )

  return (
    <div ref={wrapRef} className="relative h-full w-full">
      {/*
        No column header overlay. A fixed strip cannot stay aligned with content the user pans
        and zooms, and anchoring it to the viewport put it on top of the top row of nodes. The
        three columns are named by the legend's colour key and again on every node card, so the
        labelling does not depend on a strip that would lie as soon as anyone dragged the canvas.
      */}
      <ReactFlow
        nodes={rfNodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={onNodeClick}
        onPaneClick={() => setPinnedId(null)}
        onEdgeMouseEnter={onEdgeEnter}
        onEdgeMouseLeave={() => setHovered(null)}
        onMoveStart={(event) => markInteracted(event)}
        onNodeDragStart={() => {
          interactedRef.current = true
        }}
        nodesConnectable={false}
        edgesFocusable={false}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        minZoom={0.15}
        proOptions={{ hideAttribution: false }}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#1f2937" />
        <Controls showInteractive={false} />
        <MiniMap
          pannable
          zoomable
          style={{ width: 150, height: 96 }}
          nodeColor={(n) => {
            const stage = graph.nodes.find((g) => g.id === n.id)?.stage
            return stage ? STAGE_STROKE[stage] : 'var(--fm-border)'
          }}
          maskColor="rgba(11, 15, 22, 0.75)"
        />
      </ReactFlow>

      {hovered && <FlowEdgeTooltip hovered={hovered} />}

      {pinnedId && (
        <button
          type="button"
          onClick={() => setPinnedId(null)}
          className="absolute right-3 top-3 z-10 rounded-md border px-2 py-1 text-[11px]"
          style={{
            borderColor: 'var(--fm-border)',
            background: 'var(--fm-panel)',
            color: 'var(--fm-text)',
          }}
        >
          Clear focus
        </button>
      )}
    </div>
  )
}

export function FlowCanvas(props: FlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  )
}
