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
