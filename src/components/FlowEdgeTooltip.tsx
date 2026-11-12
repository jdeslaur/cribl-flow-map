import type { FlowEdge } from '../flow/buildFlowGraph'
import { confidenceLabel } from '../flow/edgeStyle'
import { formatBytes } from '../utils/formatBytes'

export type HoveredEdge = { edge: FlowEdge; x: number; y: number }

/**
 * The route detail behind an edge. This is where the routing table — the thing the chain depth
 * decision folded out of the graph — actually gets read, so it shows the whole row: order,
 * filter, pipeline, output, `final`, and measured bytes.
 */
export function FlowEdgeTooltip({ hovered }: { hovered: HoveredEdge }) {
  const { edge, x, y } = hovered

  return (
    <div
      className="pointer-events-none absolute z-20 max-w-[30rem] rounded-lg border p-3 text-[12px] shadow-xl"
      style={{
        left: x + 14,
        top: y + 14,
        background: 'var(--fm-panel)',
        borderColor: 'var(--fm-border)',
        color: 'var(--fm-text)',
      }}
    >
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="font-medium">{confidenceLabel(edge.confidence)}</span>
        {edge.bytes !== undefined && (
          <span className="font-mono tabular-nums" style={{ color: 'var(--fm-muted)' }}>
            {formatBytes(edge.bytes)}
          </span>
        )}
        {edge.shadowed && (
          <span className="font-medium" style={{ color: 'var(--fm-warn)' }}>
            ⚠ shadowed
          </span>
        )}
      </div>

      {edge.bytes === undefined && (
        <p className="mb-2 text-[11px]" style={{ color: 'var(--fm-muted)' }}>
          Nothing measures this edge, so its width means nothing — see the node totals instead.
        </p>
      )}

      <div className="flex flex-col gap-2">
        {edge.routes.map((r, i) => (
          <div
            key={`${r.routeId}-${r.order}-${i}`}
            className="rounded px-2 py-1.5"
            style={{ background: 'var(--fm-panel-2)' }}
          >
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="tabular-nums" style={{ color: 'var(--fm-muted)' }}>
                #{r.order}
              </span>
              <span className="font-mono font-medium">{r.routeId}</span>
              {r.final && (
                <span className="rounded px-1 text-[10px]" style={{ color: 'var(--fm-warn)' }}>
                  final
                </span>
              )}
              {r.bytes !== undefined && (
                <span
                  className="ml-auto font-mono text-[11px] tabular-nums"
                  style={{ color: 'var(--fm-muted)' }}
                >
                  {formatBytes(r.bytes)}
                </span>
              )}
            </div>
            <pre
              className="mt-1 overflow-hidden whitespace-pre-wrap break-all font-mono text-[11px]"
              style={{ color: 'var(--fm-text)', margin: 0 }}
            >
              {r.filter}
            </pre>
            <div className="mt-1 flex flex-wrap gap-3 text-[11px]" style={{ color: 'var(--fm-muted)' }}>
              <span>
                pipeline <span className="font-mono">{r.pipelineId || '—'}</span>
              </span>
              <span>
                output <span className="font-mono">{r.outputId || '—'}</span>
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
