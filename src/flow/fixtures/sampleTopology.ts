/**
 * A hand-written Worker Group that exercises every case the graph has to draw: pinned, catch-all
 * and unmatched filters, an output expression, a stale pinned id, an orphaned destination, a
 * disabled input, and a catch-all shadowed by an earlier `final` catch-all.
 *
 * It backs the "Load sample topology" button — with no Leader reachable there is otherwise
 * nothing to look at — and it is the fixture the graph tests build against, so the two can never
 * drift apart.
 */
import type { FlowSource } from '../../api/inputs'
import type { FlowDestination } from '../../api/outputs'
import type { MonitoringMetricsPack } from '../../api/metricsPack'

export const sampleSources: FlowSource[] = [
  { id: 'syslog_tcp', type: 'syslog', name: 'Edge syslog', workerGroup: 'default', disabled: false, matchKeys: ['syslog_tcp'], raw: {} },
  { id: 'win_events', type: 'windows_metrics', name: 'Windows event logs', workerGroup: 'default', disabled: false, matchKeys: ['win_events'], raw: {} },
  { id: 'k8s_logs', type: 'kube_logs', name: 'Kubernetes pod logs', workerGroup: 'default', disabled: false, matchKeys: ['k8s_logs'], raw: {} },
  { id: 'http_in', type: 'http', name: 'HTTP bulk endpoint', workerGroup: 'default', disabled: false, matchKeys: ['http_in'], raw: {} },
  { id: 'legacy_tap', type: 'tcp', name: 'Decommissioned tap', workerGroup: 'default', disabled: true, matchKeys: ['legacy_tap'], raw: {} },
]

export const sampleDestinations: FlowDestination[] = [
  { id: 's3_archive', type: 's3', name: 'Compliance archive', workerGroup: 'default', disabled: false, raw: {} },
  { id: 'splunk_hec', type: 'splunk_hec', name: 'Splunk Cloud HEC', workerGroup: 'default', disabled: false, raw: {} },
  { id: 'devnull', type: 'devnull', name: 'Drop', workerGroup: 'default', disabled: false, raw: {} },
  // Configured but no route targets it — exactly the case the stock Destinations tile grid
  // cannot show you.
  { id: 'kafka_bus', type: 'kafka', name: 'Event bus (unrouted)', workerGroup: 'default', disabled: false, raw: {} },
]

export const samplePipelines: Record<string, unknown>[] = [
  { id: 'main', conf: { title: 'Normalize and enrich' } },
  { id: 'k8s_shape', conf: { title: 'Kubernetes reshaping' } },
  { id: 'audit', conf: { title: 'Audit trail' } },
  { id: 'passthru', conf: {} },
]

export const sampleRouteRules: Record<string, unknown>[] = [
  // pinned, two inputs into one pipeline
  {
    id: 'r_security',
    filter: "__inputId=='syslog_tcp' || __inputId=='win_events'",
    pipeline: 'main',
    output: 'splunk_hec',
    final: false,
  },
  // pinned, single input and single pipeline → unambiguous volume attribution
  { id: 'r_k8s', filter: "__inputId=='k8s_logs'", pipeline: 'k8s_shape', output: 's3_archive', final: false },
  // pinned at an id that /system/inputs no longer has → `not-configured` badge
  { id: 'r_stale', filter: "__inputId=='old_forwarder'", pipeline: 'audit', output: 's3_archive', final: false },
  // unmatched: tests event fields, not input ids
  { id: 'r_by_sourcetype', filter: "sourcetype=='access_combined'", pipeline: 'main', output: 's3_archive', final: false },
  // dynamic output expression → cannot be resolved statically
  {
    id: 'r_tenanted',
    filter: "__inputId=='http_in'",
    pipeline: 'main',
    enableOutputExpression: true,
    outputExpression: "'tenant_' + __e.tenant",
    final: false,
  },
  // catch-all AND final → everything after it that is also catch-all is shadowed
  { id: 'r_catchall', filter: 'true', pipeline: 'passthru', output: 's3_archive', final: true },
  // shadowed by r_catchall above
  { id: 'r_after_final', filter: 'true', pipeline: 'audit', output: 'devnull', final: false },
  // disabled in the routing table → contributes no edge at all
  { id: 'r_disabled', filter: "__inputId=='syslog_tcp'", pipeline: 'main', output: 'devnull', disabled: true },
]

export const sampleMetrics: MonitoringMetricsPack = {
  bytesByInputId: {
    syslog_tcp: 4_612_000_000_000,
    win_events: 1_870_000_000_000,
    k8s_logs: 920_000_000_000,
    http_in: 33_500_000_000,
  },
  eventsByInputId: {},
  bytesByOutputId: {
    s3_archive: 4_210_000_000_000,
    splunk_hec: 1_140_000_000_000,
    devnull: 31_000_000_000,
  },
  eventsByOutputId: {},
  bytesByRouteId: {
    r_security: 1_140_000_000_000,
    r_k8s: 920_000_000_000,
    r_stale: 0,
    r_by_sourcetype: 240_000_000_000,
    r_tenanted: 33_500_000_000,
    r_catchall: 3_050_000_000_000,
    r_after_final: 0,
  },
  pipelineInEventsById: {
    main: 8_400_000_000,
    k8s_shape: 2_100_000_000,
    audit: 44_000_000,
    passthru: 6_900_000_000,
  },
  pipelineOutEventsById: {},
  source: 'systemMetrics',
  detail: 'sample topology (not live data)',
}

export const sampleTopology = {
  sources: sampleSources,
  destinations: sampleDestinations,
  routeRules: sampleRouteRules,
  pipelines: samplePipelines,
  metrics: sampleMetrics,
}

// ---------------------------------------------------------------------------
// Synthetic hourly history, so the rolling averages, the P99 and a breach can
// be seen without Cribl Search or a Leader. Generated rather than hand-written:
// 168 points × 7 entities is not something to type out, and the shape matters
// more than the exact figures.
// ---------------------------------------------------------------------------

import { HOUR_MS, currentHourStart } from '../throughputStats'
import type { EntitySeries, HistoryScope } from '../../api/throughputHistory'

/**
 * Deterministic pseudo-random in [0,1). A fixed seed keeps the sample stable across reloads —
 * a fixture that jitters makes "did my change do that?" unanswerable.
 */
function seeded(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x1_0000_0000
  }
}

type SeriesSpec = {
  entityId: string
  scope: HistoryScope
  /** Mean bytes per hour. */
  base: number
  /** Multiplier applied to the newest complete hour. > ~1.5 reads as a breach against a P99. */
  spike?: number
}

const SAMPLE_SERIES_SPECS: SeriesSpec[] = [
  // The one deliberate breach: ~9× its usual hour, well past any P99 of the preceding week.
  { entityId: 'syslog_tcp', scope: 'source', base: 4_600_000_000, spike: 9 },
  { entityId: 'win_events', scope: 'source', base: 1_870_000_000 },
  { entityId: 'k8s_logs', scope: 'source', base: 920_000_000 },
  { entityId: 'http_in', scope: 'source', base: 33_500_000 },
  { entityId: 's3_archive', scope: 'destination', base: 4_210_000_000 },
  { entityId: 'splunk_hec', scope: 'destination', base: 1_140_000_000 },
  { entityId: 'devnull', scope: 'destination', base: 31_000_000 },
]

const SAMPLE_HOURS = 168

function buildSeries(spec: SeriesSpec, nowMs: number, index: number): EntitySeries {
  const rand = seeded(index * 7919 + 13)
  const lastComplete = currentHourStart(nowMs) - HOUR_MS
  const points = Array.from({ length: SAMPLE_HOURS }, (_, i) => {
    const fromEnd = SAMPLE_HOURS - 1 - i
    // ±18% jitter plus a mild daily cycle, so the P99 sits a little above the mean rather than
    // exactly on it — a flat series makes every threshold test degenerate.
    const daily = 1 + 0.12 * Math.sin((fromEnd / 24) * Math.PI * 2)
    const jitter = 0.82 + rand() * 0.36
    const isNewest = fromEnd === 0
    const mult = isNewest && spec.spike ? spec.spike : 1
    return {
      bucketMs: lastComplete - fromEnd * HOUR_MS,
      bytes: Math.round(spec.base * daily * jitter * mult),
    }
  })
  return { entityId: spec.entityId, scope: spec.scope, points }
}

/** Fresh each call so the series always ends at the hour before *now*. */
export function sampleHistorySeries(nowMs: number = Date.now()): EntitySeries[] {
  return SAMPLE_SERIES_SPECS.map((spec, i) => buildSeries(spec, nowMs, i))
}
