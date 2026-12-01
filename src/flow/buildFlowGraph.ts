/**
 * Join inputs, the default routing table, pipelines, outputs and the metrics snapshot into the
 * three-column node-link graph the App draws.
 *
 * The thing to understand before changing anything here: **Cribl does not expose a source→route
 * edge.** A route row carries a `filter` expression, not an input list. So every stage-A edge in
 * this graph is an inference, and `Confidence` records how good that inference is. Drawing all
 * three confidence levels identically would make the picture a confident-looking lie, which is
 * the opposite of the point.
 */
import type { FlowSource } from '../api/inputs'
import type { FlowDestination } from '../api/outputs'
import { extractReferencedInputIds } from '../api/routeSourceMatch'
import { lookupLabel } from '../api/routesTopology'
import {
  resolveVolumeForInput,
  resolveVolumeForRoute,
  type MonitoringMetricsPack,
} from '../api/metricsPack'
import type { EntityStats } from './throughputStats'

export type Stage = 'source' | 'pipeline' | 'destination'

/**
 * How well we know a source feeds a route.
 * - `pinned`   — the filter names input ids outright (`__inputId=='syslog_tcp'`).
 * - `universal`— the filter is `true` or empty, so every enabled input can reach it.
 * - `unknown`  — the filter tests event fields we cannot map back to inputs.
 */
export type Confidence = 'pinned' | 'universal' | 'unknown'

/** Node ids for the things that are not a single configured entity. */
export const AGGREGATE_SOURCE_ID = 'source:__ALL__'
export const UNRESOLVED_SOURCE_ID = 'source:__UNRESOLVED__'
export const DYNAMIC_DEST_ID = 'dest:__DYNAMIC__'
export const NO_DEST_ID = 'dest:__NONE__'
export const NO_PIPELINE_ID = 'pipeline:__NONE__'

export type NodeWarning =
  | 'not-configured'
  | 'disabled'
  | 'dynamic-output'
  | 'unresolved-filter'
  | 'breach'

export type FlowNode = {
  id: string
  stage: Stage
  /** Bare entity id (`syslog_tcp`), or '' for the synthetic nodes. */
  entityId: string
  label: string
  /** Longer human title from the Leader config, when it differs from the label. */
  sublabel?: string
  /** Input/output/pipeline type. A text badge only — never a colour dimension. */
  typeLabel: string
  disabled: boolean
  /**
   * Measured throughput *right now*, from the `/system/metrics` snapshot.
   * `events` for pipelines, `bytes` for sources and destinations.
   */
  metric?: { kind: 'bytes' | 'events'; value: number }
  /**
   * Rolling statistics from the Search-backed hourly series — a different quantity from `metric`
   * over a different window, which is why it is a separate field rather than folded into it.
   * Only ever set on sources and destinations: pipelines report events, not bytes.
   */
  history?: EntityStats
  /** Number of enabled inputs folded into the aggregate node. */
  aggregateCount?: number
  warnings: NodeWarning[]
}

/**
 * One route's contribution to an edge — the edge-hover payload, and the only exact record of a
 * source→pipeline→destination path.
 *
 * `pipelineNodeId` and `destNodeId` matter more than they look: because several routes share one
 * pipeline node, you cannot recover a real path by pairing a source→pipeline edge with any
 * pipeline→destination edge. That cross-product invents paths — `syslog_tcp → main → dynamic
 * output` when only `http_in` ever reaches that output. A route row *is* the path, so anything
 * that needs a true triple reads it from here.
 */
export type EdgeRoute = {
  /** Unique within a graph: the same route id appears on several edges, and ids can repeat. */
  key: string
  routeId: string
  /** 1-based position in the routing table. Order is what makes `final` meaningful. */
  order: number
  filter: string
  final: boolean
  disabled: boolean
  pipelineId: string
  outputId: string
  /** Resolved graph node ids for this route's own pipeline and destination. */
  pipelineNodeId: string
  destNodeId: string
  confidence: Confidence
  /** Measured `route.out_bytes`, when the metrics snapshot had this route. */
  bytes?: number
  /** This route is a catch-all that a preceding `final` catch-all already consumed. */
  shadowed: boolean
}

export type FlowEdge = {
  id: string
  source: string
  target: string
  stage: 'source-to-pipeline' | 'pipeline-to-destination'
  /** Best evidence across `routes` — how sure we are this path exists at all. */
  confidence: Confidence
  routes: EdgeRoute[]
  /**
   * Measured bytes. `undefined` means nothing measures this edge, and the renderer must not
   * encode a width for it rather than inventing one.
   */
  bytes?: number
  /** Every contributing route is shadowed, so no events actually traverse this edge. */
  shadowed: boolean
}

export type FlowGraph = {
  nodes: FlowNode[]
  edges: FlowEdge[]
  stats: {
    routeCount: number
    /** Routes skipped because they are disabled in the routing table. */
    disabledRouteCount: number
    pinnedRouteCount: number
    universalRouteCount: number
    unknownRouteCount: number
    enabledSourceCount: number
    /** True when any node carries a measured metric — drives the "no volume data" banner. */
    hasMetrics: boolean
  }
}

export type BuildFlowGraphOptions = {
  /** Draw one edge per enabled source for catch-all routes instead of the aggregate node. */
  expandUniversal?: boolean
  /** Include disabled inputs and outputs as nodes. They still carry no edges. */
  showDisabled?: boolean
}

export type BuildFlowGraphInput = {
  sources: FlowSource[]
  destinations: FlowDestination[]
  routeRules: Record<string, unknown>[]
  pipelines: Record<string, unknown>[]
  metrics?: MonitoringMetricsPack | null
  /** Keyed by graph node id — see `computeAllStats` / `nodeIdForEntity`. */
  history?: Map<string, EntityStats> | null
  options?: BuildFlowGraphOptions
}

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (v !== undefined && v !== null && String(v) !== '') return String(v)
  }
  return ''
}

function isTruthyFlag(v: unknown): boolean {
  return v === true || v === 'true'
}

function nodeWarnings(disabled: boolean, stats: EntityStats | undefined): NodeWarning[] {
  const out: NodeWarning[] = []
  if (disabled) out.push('disabled')
  if (stats?.breach) out.push('breach')
  return out
}

/** A filter that lets everything through: empty, or literally `true`. */
export function isCatchAllFilter(filter: string): boolean {
  const t = (filter ?? '').trim()
  return t === '' || /^true$/i.test(t)
}

export function classifyFilter(filter: string): { confidence: Confidence; pinnedIds: string[] } {
  const pinnedIds = extractReferencedInputIds(filter ?? '')
  if (pinnedIds.length > 0) return { confidence: 'pinned', pinnedIds }
  if (isCatchAllFilter(filter)) return { confidence: 'universal', pinnedIds: [] }
  return { confidence: 'unknown', pinnedIds: [] }
}

const CONFIDENCE_RANK: Record<Confidence, number> = { pinned: 3, universal: 2, unknown: 1 }

/** Best evidence wins: one pinned route is enough to know the path exists. */
function strongest(a: Confidence, b: Confidence): Confidence {
  return CONFIDENCE_RANK[a] >= CONFIDENCE_RANK[b] ? a : b
}

export function buildFlowGraph(input: BuildFlowGraphInput): FlowGraph {
  const { sources, destinations, routeRules, pipelines, metrics, history } = input
  const expandUniversal = input.options?.expandUniversal ?? false
  const showDisabled = input.options?.showDisabled ?? false

  const bytesByInputId = metrics?.bytesByInputId ?? {}
  const bytesByOutputId = metrics?.bytesByOutputId ?? {}
  const bytesByRouteId = metrics?.bytesByRouteId ?? {}
  const pipelineEvents = metrics?.pipelineInEventsById ?? {}

  const nodes = new Map<string, FlowNode>()
  const edgeAcc = new Map<string, FlowEdge>()

  function putNode(node: FlowNode): FlowNode {
    const existing = nodes.get(node.id)
    if (existing) return existing
    nodes.set(node.id, node)
    return node
  }

  function addEdge(
    source: string,
    target: string,
    stage: FlowEdge['stage'],
    route: EdgeRoute,
  ): void {
    const id = `${source}~>${target}`
    const existing = edgeAcc.get(id)
    if (existing) {
      existing.routes.push(route)
      existing.confidence = strongest(existing.confidence, route.confidence)
      existing.shadowed = existing.shadowed && route.shadowed
      return
    }
    edgeAcc.set(id, {
      id,
      source,
      target,
      stage,
      confidence: route.confidence,
      routes: [route],
      shadowed: route.shadowed,
    })
  }

  // ---- Columns 1 and 3: everything configured, whether or not a route reaches it ----
  // Showing an orphaned source or destination is the point; the stock UI shows tiles with no
  // indication that nothing routes to them.

  const enabledSources = sources.filter((s) => !s.disabled)
  const sourceById = new Map(sources.map((s) => [s.id, s]))

  for (const s of sources) {
    if (s.disabled && !showDisabled) continue
    const bytes = resolveVolumeForInput(s.id, bytesByInputId)
    const stats = history?.get(`source:${s.id}`)
    putNode({
      id: `source:${s.id}`,
      stage: 'source',
      entityId: s.id,
      label: s.id,
      sublabel: s.name !== s.id ? s.name : undefined,
      typeLabel: s.type,
      disabled: s.disabled,
      metric: bytes !== undefined ? { kind: 'bytes', value: bytes } : undefined,
      history: stats,
      warnings: nodeWarnings(s.disabled, stats),
    })
  }

  for (const d of destinations) {
    if (d.disabled && !showDisabled) continue
    const bytes = resolveVolumeForInput(d.id, bytesByOutputId)
    const stats = history?.get(`dest:${d.id}`)
    putNode({
      id: `dest:${d.id}`,
      stage: 'destination',
      entityId: d.id,
      label: d.id,
      sublabel: d.name !== d.id ? d.name : undefined,
      typeLabel: d.type,
      disabled: d.disabled,
      metric: bytes !== undefined ? { kind: 'bytes', value: bytes } : undefined,
      history: stats,
      warnings: nodeWarnings(d.disabled, stats),
    })
  }

  // ---- Column 2 and the edges: walk the routing table in order ----

  let sawFinalCatchAll = false
  const stats = {
    routeCount: 0,
    disabledRouteCount: 0,
    pinnedRouteCount: 0,
    universalRouteCount: 0,
    unknownRouteCount: 0,
    enabledSourceCount: enabledSources.length,
    hasMetrics: false,
  }

  routeRules.forEach((route, i) => {
    const order = i + 1
    const routeId = pickString(route, ['id', 'rid', 'route']) || `#${order}`
    const routeDisabled = isTruthyFlag(route.disabled)
    stats.routeCount += 1
    if (routeDisabled) {
      stats.disabledRouteCount += 1
      // A disabled route moves no events, so it contributes no edge. It is counted so the
      // toolbar can say so rather than leaving the node count silently short.
      return
    }

    const filter = pickString(route, ['filter'])
    const filterStr = filter || 'true'
    const final = isTruthyFlag(route.final)
    const { confidence, pinnedIds } = classifyFilter(filterStr)

    if (confidence === 'pinned') stats.pinnedRouteCount += 1
    else if (confidence === 'universal') stats.universalRouteCount += 1
    else stats.unknownRouteCount += 1

    const shadowed = confidence === 'universal' && sawFinalCatchAll
    if (final && confidence === 'universal') sawFinalCatchAll = true

    // --- pipeline node (column 2) ---
    const pipelineId = pickString(route, ['pipeline'])
    const pipelineNodeId = pipelineId ? `pipeline:${pipelineId}` : NO_PIPELINE_ID
    if (pipelineId) {
      const label = lookupLabel(pipelineId, pipelines, [['title'], ['description']])
      const events = resolveVolumeForRoute(pipelineId, pipelineEvents)
      putNode({
        id: pipelineNodeId,
        stage: 'pipeline',
        entityId: pipelineId,
        label: pipelineId,
        sublabel: label !== pipelineId ? label.replace(`${pipelineId} — `, '') : undefined,
        typeLabel: 'pipeline',
        disabled: false,
        metric: events !== undefined ? { kind: 'events', value: events } : undefined,
        warnings: [],
      })
    } else {
      putNode({
        id: NO_PIPELINE_ID,
        stage: 'pipeline',
        entityId: '',
        label: '(no pipeline)',
        sublabel: 'route rows with no pipeline configured',
        typeLabel: 'pipeline',
        disabled: false,
        warnings: [],
      })
    }

    // --- destination node (column 3) ---
    const outputId = pickString(route, ['output'])
    const dynamicOutput = isTruthyFlag(route.enableOutputExpression)
    let destNodeId: string
    if (dynamicOutput) {
      // An output expression is evaluated per event against event data we do not have. Resolving
      // it to a concrete output here would be a guess, so it gets its own node instead.
      destNodeId = DYNAMIC_DEST_ID
      putNode({
        id: DYNAMIC_DEST_ID,
        stage: 'destination',
        entityId: '',
        label: 'Dynamic output',
        sublabel: pickString(route, ['outputExpression']) || 'resolved per event at runtime',
        typeLabel: 'expression',
        disabled: false,
        warnings: ['dynamic-output'],
      })
    } else if (outputId) {
      destNodeId = `dest:${outputId}`
      if (!nodes.has(destNodeId)) {
        // Referenced by a route but absent from /system/outputs — a stale route, worth seeing.
        putNode({
          id: destNodeId,
          stage: 'destination',
          entityId: outputId,
          label: outputId,
          typeLabel: '—',
          disabled: false,
          warnings: ['not-configured'],
        })
      }
    } else {
      destNodeId = NO_DEST_ID
      putNode({
        id: NO_DEST_ID,
        stage: 'destination',
        entityId: '',
        label: '(no output)',
        sublabel: 'route rows with no output configured',
        typeLabel: '—',
        disabled: false,
        warnings: ['not-configured'],
      })
    }

    const routeBytes = resolveVolumeForRoute(routeId, bytesByRouteId)
    if (routeBytes !== undefined) stats.hasMetrics = true

    const contribution = (c: Confidence): EdgeRoute => ({
      key: `${routeId}@${order}`,
      routeId,
      order,
      filter: filterStr,
      final,
      disabled: routeDisabled,
      pipelineId,
      outputId: dynamicOutput ? '(expression)' : outputId,
      pipelineNodeId,
      destNodeId,
      confidence: c,
      bytes: routeBytes,
      shadowed,
    })

    // --- stage A: source(s) → pipeline ---
    if (confidence === 'pinned') {
      for (const pinned of pinnedIds) {
        const src = sourceById.get(pinned)
        if (src?.disabled && !showDisabled) continue
        const nodeId = `source:${pinned}`
        if (!nodes.has(nodeId)) {
          // The filter pins an id that /system/inputs does not have: a renamed or deleted input
          // left behind in a filter. Drawing it with a badge beats dropping the route's source.
          putNode({
            id: nodeId,
            stage: 'source',
            entityId: pinned,
            label: pinned,
            typeLabel: '—',
            disabled: false,
            warnings: ['not-configured'],
          })
        }
        addEdge(nodeId, pipelineNodeId, 'source-to-pipeline', contribution('pinned'))
      }
    } else if (confidence === 'universal') {
      if (expandUniversal) {
        for (const s of enabledSources) {
          addEdge(`source:${s.id}`, pipelineNodeId, 'source-to-pipeline', contribution('universal'))
        }
      } else {
        // Without this fold, 20 sources × 10 catch-all routes is 200 edges and the picture is
        // unreadable. The count is on the node, and `expandUniversal` is one toggle away.
        putNode({
          id: AGGREGATE_SOURCE_ID,
          stage: 'source',
          entityId: '',
          label: `All enabled sources (${enabledSources.length})`,
          sublabel: 'catch-all routes reach every enabled input',
          typeLabel: 'aggregate',
          disabled: false,
          aggregateCount: enabledSources.length,
          warnings: [],
        })
        addEdge(AGGREGATE_SOURCE_ID, pipelineNodeId, 'source-to-pipeline', contribution('universal'))
      }
    } else {
      putNode({
        id: UNRESOLVED_SOURCE_ID,
        stage: 'source',
        entityId: '',
        label: 'Unmatched filter',
        sublabel: 'filters that test event fields, not input ids',
        typeLabel: 'unresolved',
        disabled: false,
        warnings: ['unresolved-filter'],
      })
      addEdge(UNRESOLVED_SOURCE_ID, pipelineNodeId, 'source-to-pipeline', contribution('unknown'))
    }

    // --- stage B: pipeline → destination ---
    addEdge(pipelineNodeId, destNodeId, 'pipeline-to-destination', contribution(confidence))
  })

  const edges = [...edgeAcc.values()]

  // ---- Volume on edges, measured only ----

  for (const e of edges) {
    if (e.stage !== 'pipeline-to-destination') continue
    // route.out_bytes is measured per route, and a pipeline→destination edge is exactly the set
    // of routes that carry events along it, so summing them is a real quantity, not an estimate.
    let sum = 0
    let any = false
    for (const r of e.routes) {
      if (r.bytes === undefined || r.shadowed) continue
      sum += r.bytes
      any = true
    }
    if (any) e.bytes = sum
  }

  // Stage-A edges get a width only where the attribution is unambiguous: a pinned source whose
  // events can only be going to one pipeline. Anything else would be splitting a measured number
  // across inferred edges, which is how a chart starts lying.
  const pipelinesPerSource = new Map<string, Set<string>>()
  for (const e of edges) {
    if (e.stage !== 'source-to-pipeline') continue
    let set = pipelinesPerSource.get(e.source)
    if (!set) {
      set = new Set()
      pipelinesPerSource.set(e.source, set)
    }
    set.add(e.target)
  }
  for (const e of edges) {
    if (e.stage !== 'source-to-pipeline') continue
    if (e.confidence !== 'pinned') continue
    if (pipelinesPerSource.get(e.source)?.size !== 1) continue
    const node = nodes.get(e.source)
    if (node?.metric?.kind === 'bytes') e.bytes = node.metric.value
  }

  if (!stats.hasMetrics) {
    stats.hasMetrics = [...nodes.values()].some((n) => n.metric !== undefined)
  }

  return { nodes: [...nodes.values()], edges, stats }
}
