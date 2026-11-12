import { describe, expect, it } from 'vitest'
import {
  AGGREGATE_SOURCE_ID,
  DYNAMIC_DEST_ID,
  NO_DEST_ID,
  NO_PIPELINE_ID,
  UNRESOLVED_SOURCE_ID,
  buildFlowGraph,
  classifyFilter,
  isCatchAllFilter,
  type BuildFlowGraphInput,
  type FlowEdge,
} from './buildFlowGraph'
import type { FlowSource } from '../api/inputs'
import type { FlowDestination } from '../api/outputs'
import { sampleTopology } from './fixtures/sampleTopology'

function src(id: string, disabled = false): FlowSource {
  return { id, type: 'tcp', name: id, workerGroup: 'default', disabled, matchKeys: [id], raw: {} }
}

function dest(id: string, disabled = false): FlowDestination {
  return { id, type: 's3', name: id, workerGroup: 'default', disabled, raw: {} }
}

function build(partial: Partial<BuildFlowGraphInput>) {
  return buildFlowGraph({
    sources: [],
    destinations: [],
    routeRules: [],
    pipelines: [],
    ...partial,
  })
}

function edgeBetween(edges: FlowEdge[], source: string, target: string): FlowEdge | undefined {
  return edges.find((e) => e.source === source && e.target === target)
}

describe('isCatchAllFilter', () => {
  it('treats empty and literal true as catch-all', () => {
    expect(isCatchAllFilter('')).toBe(true)
    expect(isCatchAllFilter('   ')).toBe(true)
    expect(isCatchAllFilter('true')).toBe(true)
    expect(isCatchAllFilter('TRUE')).toBe(true)
  })

  it('does not treat a real predicate as catch-all', () => {
    expect(isCatchAllFilter("host=='a'")).toBe(false)
    // `true` as a substring must not be enough — `truest` is a field name, not a catch-all.
    expect(isCatchAllFilter('truest > 1')).toBe(false)
  })
})

describe('classifyFilter', () => {
  it('reads pinned input ids out of the filter', () => {
    expect(classifyFilter("__inputId=='syslog_tcp'")).toEqual({
      confidence: 'pinned',
      pinnedIds: ['syslog_tcp'],
    })
  })

  it('classifies a field predicate as unknown', () => {
    expect(classifyFilter("sourcetype=='x'")).toEqual({ confidence: 'unknown', pinnedIds: [] })
  })

  it('prefers pinned over catch-all when both could apply', () => {
    expect(classifyFilter("true && __inputId=='a'").confidence).toBe('pinned')
  })
})

describe('buildFlowGraph — stage A confidence', () => {
  it('draws a pinned filter as one solid source→pipeline edge', () => {
    const g = build({
      sources: [src('a'), src('b')],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' }],
    })
    const e = edgeBetween(g.edges, 'source:a', 'pipeline:p1')
    expect(e?.confidence).toBe('pinned')
    expect(edgeBetween(g.edges, 'source:b', 'pipeline:p1')).toBeUndefined()
    expect(g.stats.pinnedRouteCount).toBe(1)
  })

  it('folds a catch-all into the aggregate node carrying the enabled-source count', () => {
    const g = build({
      sources: [src('a'), src('b'), src('off', true)],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: 'true', pipeline: 'p1', output: 'd1' }],
    })
    const agg = g.nodes.find((n) => n.id === AGGREGATE_SOURCE_ID)
    expect(agg?.aggregateCount).toBe(2)
    expect(agg?.label).toContain('(2)')
    const e = edgeBetween(g.edges, AGGREGATE_SOURCE_ID, 'pipeline:p1')
    expect(e?.confidence).toBe('universal')
  })

  it('expands a catch-all to one edge per enabled source when asked', () => {
    const g = build({
      sources: [src('a'), src('b'), src('off', true)],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: 'true', pipeline: 'p1', output: 'd1' }],
      options: { expandUniversal: true },
    })
    expect(g.nodes.find((n) => n.id === AGGREGATE_SOURCE_ID)).toBeUndefined()
    expect(edgeBetween(g.edges, 'source:a', 'pipeline:p1')?.confidence).toBe('universal')
    expect(edgeBetween(g.edges, 'source:b', 'pipeline:p1')?.confidence).toBe('universal')
    // A disabled input emits nothing, so expansion must not reach it.
    expect(edgeBetween(g.edges, 'source:off', 'pipeline:p1')).toBeUndefined()
  })

  it('routes an unmatched filter through the unresolved node, keeping the filter text', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: "sourcetype=='access'", pipeline: 'p1', output: 'd1' }],
    })
    const e = edgeBetween(g.edges, UNRESOLVED_SOURCE_ID, 'pipeline:p1')
    expect(e?.confidence).toBe('unknown')
    expect(e?.routes[0].filter).toBe("sourcetype=='access'")
    expect(g.nodes.find((n) => n.id === UNRESOLVED_SOURCE_ID)?.warnings).toContain(
      'unresolved-filter',
    )
  })

  it('flags a pinned id that /system/inputs does not have', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: "__inputId=='ghost'", pipeline: 'p1', output: 'd1' }],
    })
    const ghost = g.nodes.find((n) => n.id === 'source:ghost')
    expect(ghost?.warnings).toContain('not-configured')
    expect(edgeBetween(g.edges, 'source:ghost', 'pipeline:p1')).toBeDefined()
  })
})

describe('buildFlowGraph — stage B', () => {
  it('sends an output expression to the dynamic node rather than guessing an output', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [
        {
          id: 'r1',
          filter: "__inputId=='a'",
          pipeline: 'p1',
          output: 'd1',
          enableOutputExpression: true,
          outputExpression: "'t_' + __e.tenant",
        },
      ],
    })
    expect(edgeBetween(g.edges, 'pipeline:p1', DYNAMIC_DEST_ID)).toBeDefined()
    // `output: 'd1'` is still on the row, but it is not what runs — so no edge claims it does.
    expect(edgeBetween(g.edges, 'pipeline:p1', 'dest:d1')).toBeUndefined()
    expect(g.nodes.find((n) => n.id === DYNAMIC_DEST_ID)?.sublabel).toBe("'t_' + __e.tenant")
  })

  it('synthesizes placeholder nodes for a route with neither pipeline nor output', () => {
    const g = build({ sources: [src('a')], routeRules: [{ id: 'r1', filter: 'true' }] })
    expect(edgeBetween(g.edges, NO_PIPELINE_ID, NO_DEST_ID)).toBeDefined()
  })

  it('keeps a configured destination no route targets', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1'), dest('orphan')],
      routeRules: [{ id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' }],
    })
    const orphan = g.nodes.find((n) => n.id === 'dest:orphan')
    expect(orphan).toBeDefined()
    expect(g.edges.some((e) => e.target === 'dest:orphan')).toBe(false)
  })
})

describe('buildFlowGraph — merging and ordering', () => {
  it('merges two routes on the same path into one edge listing both', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [
        { id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' },
        { id: 'r2', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' },
      ],
    })
    const e = edgeBetween(g.edges, 'source:a', 'pipeline:p1')
    expect(e?.routes.map((r) => r.routeId)).toEqual(['r1', 'r2'])
    expect(e?.routes.map((r) => r.order)).toEqual([1, 2])
  })

  it('takes the strongest evidence when a path is both pinned and catch-all', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [
        { id: 'r_all', filter: 'true', pipeline: 'p1', output: 'd1' },
        { id: 'r_pin', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' },
      ],
      options: { expandUniversal: true },
    })
    const e = edgeBetween(g.edges, 'source:a', 'pipeline:p1')
    // One route pins it outright, so the path certainly exists — but both routes stay in the
    // hover payload with their own confidence.
    expect(e?.confidence).toBe('pinned')
    expect(e?.routes.map((r) => r.confidence)).toEqual(['universal', 'pinned'])
  })

  it('marks a catch-all that follows a final catch-all as shadowed', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1'), dest('d2')],
      routeRules: [
        { id: 'r_final', filter: 'true', pipeline: 'p1', output: 'd1', final: true },
        { id: 'r_after', filter: 'true', pipeline: 'p2', output: 'd2' },
      ],
    })
    expect(edgeBetween(g.edges, AGGREGATE_SOURCE_ID, 'pipeline:p1')?.shadowed).toBe(false)
    expect(edgeBetween(g.edges, AGGREGATE_SOURCE_ID, 'pipeline:p2')?.shadowed).toBe(true)
  })

  it('does not shadow a pinned route that follows a final catch-all', () => {
    // A `final` catch-all stops evaluation for events it matches, but a pinned route placed
    // after it is still reachable for anything the earlier row did not consume — and we cannot
    // prove it is dead, so we must not claim it is.
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1'), dest('d2')],
      routeRules: [
        { id: 'r_final', filter: 'true', pipeline: 'p1', output: 'd1', final: true },
        { id: 'r_pin', filter: "__inputId=='a'", pipeline: 'p2', output: 'd2' },
      ],
    })
    expect(edgeBetween(g.edges, 'source:a', 'pipeline:p2')?.shadowed).toBe(false)
  })

  it('skips disabled routes but counts them', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1', disabled: true }],
    })
    expect(g.edges).toHaveLength(0)
    expect(g.stats.disabledRouteCount).toBe(1)
    expect(g.stats.routeCount).toBe(1)
  })
})

describe('buildFlowGraph — disabled sources', () => {
  it('hides disabled inputs by default and shows them with no edges when asked', () => {
    const base = {
      sources: [src('a'), src('off', true)],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: 'true', pipeline: 'p1', output: 'd1' }],
    }
    expect(build(base).nodes.find((n) => n.id === 'source:off')).toBeUndefined()

    const shown = build({ ...base, options: { showDisabled: true } })
    const node = shown.nodes.find((n) => n.id === 'source:off')
    expect(node?.warnings).toContain('disabled')
    expect(shown.edges.some((e) => e.source === 'source:off')).toBe(false)
    // Still folded out of the aggregate count: a disabled input emits nothing.
    expect(shown.nodes.find((n) => n.id === AGGREGATE_SOURCE_ID)?.aggregateCount).toBe(1)
  })
})

describe('buildFlowGraph — volume is only drawn where it is measured', () => {
  const metrics = {
    bytesByInputId: { a: 1000, b: 2000 },
    eventsByInputId: {},
    bytesByOutputId: { d1: 3000 },
    eventsByOutputId: {},
    bytesByRouteId: { r1: 900, r2: 100 },
    pipelineInEventsById: { p1: 50 },
    pipelineOutEventsById: {},
    source: 'systemMetrics' as const,
  }

  it('puts measured bytes on source and destination nodes and events on pipelines', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' }],
      metrics,
    })
    expect(g.nodes.find((n) => n.id === 'source:a')?.metric).toEqual({ kind: 'bytes', value: 1000 })
    expect(g.nodes.find((n) => n.id === 'dest:d1')?.metric).toEqual({ kind: 'bytes', value: 3000 })
    expect(g.nodes.find((n) => n.id === 'pipeline:p1')?.metric).toEqual({ kind: 'events', value: 50 })
  })

  it('sums route bytes onto the pipeline→destination edge', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [
        { id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' },
        { id: 'r2', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' },
      ],
      metrics,
    })
    expect(edgeBetween(g.edges, 'pipeline:p1', 'dest:d1')?.bytes).toBe(1000)
  })

  it('gives a stage-A edge bytes only when the source feeds exactly one pipeline', () => {
    const single = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' }],
      metrics,
    })
    expect(edgeBetween(single.edges, 'source:a', 'pipeline:p1')?.bytes).toBe(1000)

    const fanned = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [
        { id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' },
        { id: 'r2', filter: "__inputId=='a'", pipeline: 'p2', output: 'd1' },
      ],
      metrics,
    })
    // 1000 bytes across two inferred edges would mean inventing a split, so neither gets a width.
    expect(edgeBetween(fanned.edges, 'source:a', 'pipeline:p1')?.bytes).toBeUndefined()
    expect(edgeBetween(fanned.edges, 'source:a', 'pipeline:p2')?.bytes).toBeUndefined()
  })

  it('never puts a width on a universal or unknown stage-A edge', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: 'true', pipeline: 'p1', output: 'd1' }],
      metrics,
      options: { expandUniversal: true },
    })
    expect(edgeBetween(g.edges, 'source:a', 'pipeline:p1')?.bytes).toBeUndefined()
  })

  it('excludes shadowed routes from an edge total', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [
        { id: 'r1', filter: 'true', pipeline: 'p1', output: 'd1', final: true },
        { id: 'r2', filter: 'true', pipeline: 'p1', output: 'd1' },
      ],
      metrics,
    })
    // r2 is shadowed, so its 100 bytes must not be added to r1's 900.
    expect(edgeBetween(g.edges, 'pipeline:p1', 'dest:d1')?.bytes).toBe(900)
  })

  it('reports no metrics when the snapshot was empty', () => {
    const g = build({
      sources: [src('a')],
      destinations: [dest('d1')],
      routeRules: [{ id: 'r1', filter: "__inputId=='a'", pipeline: 'p1', output: 'd1' }],
    })
    expect(g.stats.hasMetrics).toBe(false)
    expect(g.nodes.every((n) => n.metric === undefined)).toBe(true)
  })
})

describe('buildFlowGraph — sample topology', () => {
  it('covers every confidence case and warning the UI has to render', () => {
    const g = buildFlowGraph(sampleTopology)

    expect(g.stats.pinnedRouteCount).toBeGreaterThan(0)
    expect(g.stats.universalRouteCount).toBeGreaterThan(0)
    expect(g.stats.unknownRouteCount).toBeGreaterThan(0)
    expect(g.stats.disabledRouteCount).toBe(1)
    expect(g.stats.hasMetrics).toBe(true)

    const confidences = new Set(g.edges.map((e) => e.confidence))
    expect(confidences).toEqual(new Set(['pinned', 'universal', 'unknown']))

    expect(g.nodes.some((n) => n.id === DYNAMIC_DEST_ID)).toBe(true)
    expect(g.nodes.some((n) => n.id === UNRESOLVED_SOURCE_ID)).toBe(true)
    expect(g.nodes.some((n) => n.warnings.includes('not-configured'))).toBe(true)
    expect(g.edges.some((e) => e.shadowed)).toBe(true)

    // kafka_bus is configured and unrouted — it must still be on screen.
    expect(g.nodes.some((n) => n.id === 'dest:kafka_bus')).toBe(true)
    expect(g.edges.some((e) => e.target === 'dest:kafka_bus')).toBe(false)

    // Every edge endpoint must exist as a node, or React Flow silently drops the edge.
    const ids = new Set(g.nodes.map((n) => n.id))
    for (const e of g.edges) {
      expect(ids.has(e.source), `missing node ${e.source}`).toBe(true)
      expect(ids.has(e.target), `missing node ${e.target}`).toBe(true)
    }
  })
})
