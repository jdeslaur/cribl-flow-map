/**
 * One load of everything the graph needs. Topology comes from four independent endpoints that can
 * go in parallel; the metrics call goes second because it takes id hints from the first four to
 * scope the metric series it keeps.
 */
import type { CriblFetchOptions } from '../api/criblClient'
import { fetchSources, type FlowSource } from '../api/inputs'
import { fetchDestinations, type FlowDestination } from '../api/outputs'
import { fetchDefaultRoutesTable, fetchPipelinesList } from '../api/routesTopology'
import {
  explainNoMetrics,
  fetchMonitoringMetricsPack,
  type MonitoringMetricsPack,
} from '../api/metricsPack'
import {
  collectInputIdsReferencedByRoutes,
  collectOutputIdsReferencedByRoutes,
  collectPipelineIdsReferencedByRoutes,
} from '../api/routeSourceMatch'
import { formatHttpErrorMessage } from '../utils/formatHttpError'

export type Topology = {
  sources: FlowSource[]
  destinations: FlowDestination[]
  routeRules: Record<string, unknown>[]
  pipelines: Record<string, unknown>[]
  metrics: MonitoringMetricsPack | null
  /** Non-fatal problems worth telling the user about without blanking the graph. */
  warnings: string[]
  routesApiPath: string | null
}

function routeIds(routeRules: Record<string, unknown>[]): string[] {
  const ids: string[] = []
  for (const r of routeRules) {
    for (const k of ['id', 'rid', 'route']) {
      const v = r[k]
      if (v !== undefined && v !== null && String(v) !== '') {
        ids.push(String(v))
        break
      }
    }
  }
  return ids
}

export async function loadTopology(
  workerGroup: string,
  opts: CriblFetchOptions,
): Promise<Topology> {
  const warnings: string[] = []

  const [sourcesRes, destsRes, routesRes, pipelines] = await Promise.all([
    fetchSources(workerGroup, opts),
    fetchDestinations(workerGroup, opts),
    fetchDefaultRoutesTable(workerGroup, opts),
    fetchPipelinesList(workerGroup, opts),
  ])

  if (routesRes.error) {
    // Without routes there are no edges, but the two outer columns are still worth drawing —
    // "here is what is configured, and we could not read how it connects" beats a blank screen.
    warnings.push(`Routing table could not be loaded: ${formatHttpErrorMessage(routesRes.error)}`)
  }
  if (pipelines.length === 0 && routesRes.routes.length > 0) {
    warnings.push('Pipeline titles unavailable — pipeline nodes show bare ids.')
  }

  let metrics: MonitoringMetricsPack | null = null
  try {
    metrics = await fetchMonitoringMetricsPack(
      workerGroup,
      opts,
      routeIds(routesRes.routes),
      collectInputIdsReferencedByRoutes(
        routesRes.routes,
        sourcesRes.sources.map((s) => s.raw),
      ),
      collectOutputIdsReferencedByRoutes(routesRes.routes),
      collectPipelineIdsReferencedByRoutes(routesRes.routes),
    )
    if (metrics.source === 'none') {
      /*
        Say which of the three it was. "No metrics available" on its own is unactionable: a
        permissions refusal, a Cribl version that serves metrics elsewhere, and a Worker Group
        that simply has no traffic yet all land here and need completely different responses.
      */
      warnings.push(
        `No throughput metrics for this group — ${explainNoMetrics(metrics.attempts ?? [])} Nodes and edges show topology only.`,
      )
      metrics = null
    }
  } catch (e) {
    warnings.push(`Throughput metrics could not be loaded: ${formatHttpErrorMessage(e)}`)
  }

  return {
    sources: sourcesRes.sources,
    destinations: destsRes.destinations,
    routeRules: routesRes.routes,
    pipelines,
    metrics,
    warnings,
    routesApiPath: routesRes.apiPath,
  }
}
