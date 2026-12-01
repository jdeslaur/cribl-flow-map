import { Handle, Position, type NodeProps, type Node } from '@xyflow/react'
import type { FlowNode, NodeWarning, Stage } from '../flow/buildFlowGraph'
import { NODE_HEIGHT, NODE_WIDTH } from '../flow/layoutColumns'
import { formatBytes, formatCount } from '../utils/formatBytes'

export type FlowCardData = {
  node: FlowNode
  dimmed: boolean
  pinned: boolean
}

export type FlowCardNode = Node<FlowCardData, 'flowCard'>

const STAGE_COLOR: Record<Stage, string> = {
  source: 'var(--fm-source)',
  pipeline: 'var(--fm-pipe)',
  destination: 'var(--fm-dest)',
}

const STAGE_NAME: Record<Stage, string> = {
  source: 'Source',
  pipeline: 'Pipeline',
  destination: 'Destination',
}

/** Warning text is always spelled out next to the icon — never colour alone. */
const WARNING_TEXT: Record<NodeWarning, string> = {
  'not-configured': 'not in config',
  disabled: 'disabled',
  'dynamic-output': 'resolved per event',
  'unresolved-filter': 'inferred',
  breach: 'P99 breach',
}

function metricText(node: FlowNode): string | null {
  if (!node.metric) return null
  return node.metric.kind === 'bytes'
    ? formatBytes(node.metric.value)
    : `${formatCount(node.metric.value)} events`
}

export function FlowNodeCard({ data }: NodeProps<FlowCardNode>) {
  const { node, dimmed, pinned } = data
  const color = STAGE_COLOR[node.stage]
  const ring = pinned ? color : 'var(--fm-border)'
  const metric = metricText(node)
  const h = node.history

  return (
    <div
      className={dimmed ? 'fm-dimmed' : undefined}
      style={{ width: NODE_WIDTH, minHeight: NODE_HEIGHT }}
    >
      <Handle type="target" position={Position.Left} />
      <div
        className="flex h-full flex-col gap-0.5 rounded-lg px-3 py-2"
        style={{
          background: 'var(--fm-panel)',
          /*
            The stage colour is a left rule, and the stage name is spelled out below — position
            and text carry the same identity, so the card never depends on hue alone.

            All longhand: setting `border` alongside `borderLeftWidth`/`borderLeftColor` makes
            React warn, because the shorthand and the longhand fight over the same value on
            re-render.
          */
          borderStyle: 'solid',
          borderWidth: '1px 1px 1px 3px',
          borderTopColor: ring,
          borderRightColor: ring,
          borderBottomColor: ring,
          borderLeftColor: color,
          boxShadow: pinned ? `0 0 0 1px ${color}` : undefined,
        }}
      >
        <div className="flex items-baseline justify-between gap-2">
          <span
            className="truncate font-mono text-[13px] font-semibold"
            style={{ color: 'var(--fm-text)' }}
            title={node.label}
          >
            {node.label}
          </span>
          {metric && (
            <span
              className="shrink-0 font-mono text-[11px] tabular-nums"
              style={{ color: 'var(--fm-muted)' }}
            >
              {metric}
            </span>
          )}
        </div>

        {node.sublabel && (
          <span className="truncate text-[11px]" style={{ color: 'var(--fm-muted)' }} title={node.sublabel}>
            {node.sublabel}
          </span>
        )}

        {/*
          Rolling figures are labelled and kept on their own line, never merged with the metric
          above: that one is an instantaneous snapshot, these are hourly means over a window.
        */}
        {h && (h.avg24hBytes !== undefined || h.avg7dBytes !== undefined) && (
          <span
            className="truncate font-mono text-[10px] tabular-nums"
            style={{ color: 'var(--fm-muted)' }}
            title={`Mean bytes per hour over complete hours only (${h.hoursWithData}h of history).${
              h.p99Bytes !== undefined ? ` P99 ${formatBytes(h.p99Bytes)}/h.` : ''
            }`}
          >
            24h {h.avg24hBytes === undefined ? '—' : formatBytes(h.avg24hBytes)}/h · 7d{' '}
            {h.avg7dBytes === undefined ? '—' : formatBytes(h.avg7dBytes)}/h
          </span>
        )}

        <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-[10px] uppercase tracking-wide" style={{ color }}>
            {STAGE_NAME[node.stage]}
          </span>
          <span
            className="rounded px-1 font-mono text-[10px]"
            style={{ background: 'var(--fm-panel-2)', color: 'var(--fm-muted)' }}
          >
            {node.typeLabel}
          </span>
          {node.warnings.map((w) => (
            <span
              key={w}
              className="rounded px-1 text-[10px] font-medium"
              style={{ background: 'var(--fm-panel-2)', color: 'var(--fm-warn)' }}
              title={WARNING_TEXT[w]}
            >
              ⚠ {WARNING_TEXT[w]}
            </span>
          ))}
        </div>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  )
}

export const nodeTypes = { flowCard: FlowNodeCard }
