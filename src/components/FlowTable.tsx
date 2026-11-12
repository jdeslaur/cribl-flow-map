import { useMemo } from 'react'
import type { FlowGraph } from '../flow/buildFlowGraph'
import { buildFlowRows } from '../flow/flowRows'
import { confidenceLabel } from '../flow/edgeStyle'
import { formatBytes } from '../utils/formatBytes'

/**
 * The same paths as the graph, as rows — one per route per resolved source, so every row is an
 * exact routing-table binding rather than a visual guess. Not a nicety: identity in a chart must
 * never rest on colour alone, and this is the view that stays usable when a deployment has more
 * nodes than fit on a canvas.
 */
export function FlowTable({ graph }: { graph: FlowGraph }) {
  const rows = useMemo(() => buildFlowRows(graph), [graph])

  return (
    <div className="overflow-auto rounded-lg border" style={{ borderColor: 'var(--fm-border)' }}>
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr style={{ background: 'var(--fm-panel-2)', color: 'var(--fm-muted)' }}>
            <th className="px-3 py-2 text-right font-medium">#</th>
            <th className="px-3 py-2 text-left font-medium">Source</th>
            <th className="px-3 py-2 text-left font-medium">Pipeline</th>
            <th className="px-3 py-2 text-left font-medium">Destination</th>
            <th className="px-3 py-2 text-left font-medium">Route</th>
            <th className="px-3 py-2 text-left font-medium">Confidence</th>
            <th className="px-3 py-2 text-right font-medium">Route bytes</th>
            <th className="px-3 py-2 text-left font-medium">Filter</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td className="px-3 py-4" colSpan={8} style={{ color: 'var(--fm-muted)' }}>
                No routed paths. Load a topology, or check that the routing table loaded.
              </td>
            </tr>
          ) : (
            rows.map((r) => (
              <tr key={r.key} style={{ borderTop: '1px solid var(--fm-border)' }}>
                <td
                  className="px-3 py-1.5 text-right tabular-nums"
                  style={{ color: 'var(--fm-muted)' }}
                >
                  {r.order}
                </td>
                <td className="px-3 py-1.5 font-mono">{r.source}</td>
                <td className="px-3 py-1.5 font-mono">{r.pipeline}</td>
                <td className="px-3 py-1.5 font-mono">{r.destination}</td>
                <td className="px-3 py-1.5 font-mono">
                  {r.routeId}
                  {r.final && (
                    <span className="ml-1.5 text-[10px]" style={{ color: 'var(--fm-warn)' }}>
                      final
                    </span>
                  )}
                </td>
                <td className="px-3 py-1.5" title={confidenceLabel(r.confidence)}>
                  {r.confidence}
                  {r.shadowed && (
                    <span className="ml-1.5" style={{ color: 'var(--fm-warn)' }}>
                      ⚠ shadowed
                    </span>
                  )}
                </td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                  {r.bytes === undefined ? (
                    <span
                      style={{ color: 'var(--fm-muted)' }}
                      title="The metrics snapshot had no series for this route."
                    >
                      —
                    </span>
                  ) : (
                    formatBytes(r.bytes)
                  )}
                </td>
                <td
                  className="max-w-[22rem] truncate px-3 py-1.5 font-mono"
                  style={{ color: 'var(--fm-muted)' }}
                  title={r.filter}
                >
                  {r.filter}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}
