import { useMemo, useState } from 'react'
import type { EntityStats, SuppressedReason } from '../flow/throughputStats'
import { formatBytes } from '../utils/formatBytes'

/**
 * The exact numbers behind the node badges: rolling averages, the P99 threshold and why a given
 * entity is or is not alerting. A badge can only say "breach"; this is where someone checks
 * whether the threshold was reasonable in the first place.
 */

type SortKey = 'entity' | 'latest' | 'avg24h' | 'avg7d' | 'p99' | 'hours'

const SUPPRESSED_TEXT: Record<SuppressedReason, string> = {
  'below-floor': 'below the noise floor — too quiet to alert on',
  'insufficient-history': 'not enough complete hours for a P99',
}

function bytes(v: number | undefined): string {
  return v === undefined ? '—' : formatBytes(v)
}

/** Latest hour against the P99, as a ratio — the "how badly" a boolean breach flag cannot say. */
function ratio(s: EntityStats): string {
  if (s.latestHourBytes === undefined || !s.p99Bytes) return '—'
  return `${(s.latestHourBytes / s.p99Bytes).toFixed(2)}×`
}

function statusCell(s: EntityStats): { text: string; color: string; title: string } {
  if (s.breach) {
    return {
      text: '⚠ breach',
      color: 'var(--fm-warn)',
      title: 'The newest complete hour exceeded the P99 of the preceding hours.',
    }
  }
  if (s.suppressedReason) {
    return {
      text: s.suppressedReason === 'below-floor' ? 'suppressed' : 'no baseline',
      color: 'var(--fm-muted)',
      title: SUPPRESSED_TEXT[s.suppressedReason],
    }
  }
  return { text: 'ok', color: 'var(--fm-muted)', title: 'Within the P99 of the preceding hours.' }
}

function sortValue(s: EntityStats, key: SortKey): number | string {
  switch (key) {
    case 'entity':
      return s.entityId
    case 'latest':
      return s.latestHourBytes ?? -1
    case 'avg24h':
      return s.avg24hBytes ?? -1
    case 'avg7d':
      return s.avg7dBytes ?? -1
    case 'p99':
      return s.p99Bytes ?? -1
    case 'hours':
      return s.hoursWithData
  }
}

export function ThroughputTable({ stats }: { stats: Map<string, EntityStats> }) {
  const [sortKey, setSortKey] = useState<SortKey>('latest')
  const [asc, setAsc] = useState(false)

  const rows = useMemo(() => {
    const list = [...stats.values()]
    list.sort((a, b) => {
      // Breaches first regardless of sort, so the reason anyone opened this view stays on top.
      if (a.breach !== b.breach) return a.breach ? -1 : 1
      const av = sortValue(a, sortKey)
      const bv = sortValue(b, sortKey)
      const cmp =
        typeof av === 'string' || typeof bv === 'string'
          ? String(av).localeCompare(String(bv))
          : av - bv
      return asc ? cmp : -cmp
    })
    return list
  }, [stats, sortKey, asc])

  function header(key: SortKey, label: string, align: 'left' | 'right' = 'right') {
    const active = sortKey === key
    return (
      <th
        className={`px-3 py-2 font-medium ${align === 'right' ? 'text-right' : 'text-left'}`}
        style={{ color: active ? 'var(--fm-text)' : 'var(--fm-muted)' }}
      >
        <button
          type="button"
          onClick={() => {
            if (active) setAsc((v) => !v)
            else {
              setSortKey(key)
              setAsc(key === 'entity')
            }
          }}
          className="font-medium"
          style={{ color: 'inherit' }}
        >
          {label}
          {active ? (asc ? ' ▲' : ' ▼') : ''}
        </button>
      </th>
    )
  }

  if (stats.size === 0) {
    return (
      <div
        className="rounded-lg border px-3 py-4 text-[12px]"
        style={{ borderColor: 'var(--fm-border)', color: 'var(--fm-muted)' }}
      >
        No throughput history. This view needs Cribl Search over the metrics dataset — check the
        History section in Settings, or load the sample topology to see the shape of it.
      </div>
    )
  }

  return (
    <div className="overflow-auto rounded-lg border" style={{ borderColor: 'var(--fm-border)' }}>
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr style={{ background: 'var(--fm-panel-2)' }}>
            {header('entity', 'Entity', 'left')}
            <th className="px-3 py-2 text-left font-medium" style={{ color: 'var(--fm-muted)' }}>
              Scope
            </th>
            {header('latest', 'Latest hour')}
            {header('avg24h', '24h avg/h')}
            {header('avg7d', '7d avg/h')}
            {header('p99', 'P99/h')}
            <th className="px-3 py-2 text-right font-medium" style={{ color: 'var(--fm-muted)' }}>
              vs P99
            </th>
            {header('hours', 'Hours')}
            <th className="px-3 py-2 text-left font-medium" style={{ color: 'var(--fm-muted)' }}>
              Status
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const st = statusCell(s)
            return (
              <tr key={`${s.scope}:${s.entityId}`} style={{ borderTop: '1px solid var(--fm-border)' }}>
                <td className="px-3 py-1.5 font-mono">{s.entityId}</td>
                <td className="px-3 py-1.5" style={{ color: 'var(--fm-muted)' }}>
                  {s.scope}
                </td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                  {bytes(s.latestHourBytes)}
                </td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{bytes(s.avg24hBytes)}</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{bytes(s.avg7dBytes)}</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{bytes(s.p99Bytes)}</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">{ratio(s)}</td>
                <td
                  className="px-3 py-1.5 text-right tabular-nums"
                  style={{ color: 'var(--fm-muted)' }}
                  title="Complete hours of history. The current partial hour is excluded from every figure here."
                >
                  {s.hoursWithData}
                </td>
                <td className="px-3 py-1.5" style={{ color: st.color }} title={st.title}>
                  {st.text}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
