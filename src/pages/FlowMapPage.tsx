import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSettings } from '../context/SettingsContext'
import { buildFlowGraph } from '../flow/buildFlowGraph'
import { layoutColumns } from '../flow/layoutColumns'
import { loadTopology, type Topology } from '../flow/loadTopology'
import { clearSavedLayout, loadSavedLayout, mergeLayout, saveLayout, type SavedLayout } from '../flow/layoutStorage'
import { sampleTopology } from '../flow/fixtures/sampleTopology'
import { FlowCanvas } from '../components/FlowCanvas'
import { FlowTable } from '../components/FlowTable'
import { Legend } from '../components/Legend'
import { formatHttpErrorMessage } from '../utils/formatHttpError'

type LoadState = 'idle' | 'loading' | 'ok' | 'error'
type View = 'graph' | 'table'

const EMPTY_TOPOLOGY: Topology = {
  sources: [],
  destinations: [],
  routeRules: [],
  pipelines: [],
  metrics: null,
  warnings: [],
  routesApiPath: null,
}

function Toolbar({
  children,
}: {
  children: React.ReactNode
}) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>
}

function Button({
  onClick,
  disabled,
  active,
  title,
  children,
}: {
  onClick: () => void
  disabled?: boolean
  active?: boolean
  title?: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-pressed={active}
      className="rounded-md border px-2.5 py-1 text-[12px] transition-colors disabled:opacity-50"
      style={{
        borderColor: 'var(--fm-border)',
        background: active ? 'var(--fm-panel-2)' : 'var(--fm-panel)',
        color: 'var(--fm-text)',
      }}
    >
      {children}
    </button>
  )
}

export default function FlowMapPage() {
  const { settings, settingsHydrated, updateSettings, fetchOptions, canFetchCribl } = useSettings()
  const group = settings.workerGroup.trim() || 'default'

  const [status, setStatus] = useState<LoadState>('idle')
  const [error, setError] = useState<string | null>(null)
  const [topology, setTopology] = useState<Topology>(EMPTY_TOPOLOGY)
  const [isSample, setIsSample] = useState(false)
  const [view, setView] = useState<View>('graph')
  const [saved, setSaved] = useState<SavedLayout>({})
  const [groupDraft, setGroupDraft] = useState(group)

  // Saved positions are also held in a ref so a drag can merge into the latest value without
  // the save callback having to change identity on every move.
  const savedRef = useRef<SavedLayout>({})
  savedRef.current = saved

  useEffect(() => {
    setGroupDraft(group)
  }, [group])

  const load = useCallback(async () => {
    setStatus('loading')
    setError(null)
    setIsSample(false)
    try {
      const [t, layout] = await Promise.all([
        loadTopology(group, fetchOptions),
        loadSavedLayout(group),
      ])
      setTopology(t)
      setSaved(layout)
      setStatus('ok')
    } catch (e) {
      setError(formatHttpErrorMessage(e))
      setStatus('error')
    }
  }, [group, fetchOptions])

  useEffect(() => {
    if (!settingsHydrated || !canFetchCribl) return
    void load()
  }, [settingsHydrated, canFetchCribl, load])

  const loadSample = useCallback(() => {
    setTopology({ ...sampleTopology, warnings: [], routesApiPath: null })
    setSaved({})
    setIsSample(true)
    setError(null)
    setStatus('ok')
  }, [])

  const graph = useMemo(
    () =>
      buildFlowGraph({
        ...topology,
        options: {
          expandUniversal: settings.expandUniversal,
          showDisabled: settings.showDisabled,
        },
      }),
    [topology, settings.expandUniversal, settings.showDisabled],
  )

  const layout = useMemo(
    () => mergeLayout(layoutColumns(graph.nodes, graph.edges), saved),
    [graph.nodes, graph.edges, saved],
  )

  const onNodeMoved = useCallback(
    (id: string, x: number, y: number) => {
      const next = { ...savedRef.current, [id]: { x, y } }
      setSaved(next)
      // Sample topology is not a real group; persisting its positions would pollute the KV key
      // that a real load reads back.
      if (!isSample) {
        void saveLayout(group, next).catch(() => {
          /* KV may be unavailable in local dev */
        })
      }
    },
    [group, isSample],
  )

  const resetLayout = useCallback(() => {
    setSaved({})
    if (!isSample) {
      void clearSavedLayout(group).catch(() => {
        /* ignore */
      })
    }
  }, [group, isSample])

  const applyGroup = useCallback(() => {
    const next = groupDraft.trim()
    if (next && next !== group) updateSettings({ workerGroup: next })
  }, [groupDraft, group, updateSettings])

  const { stats } = graph
  const hasGraph = graph.nodes.length > 0

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-4">
      <Toolbar>
        <label className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--fm-muted)' }}>
          Worker Group
          <input
            value={groupDraft}
            onChange={(e) => setGroupDraft(e.target.value)}
            onBlur={applyGroup}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyGroup()
            }}
            className="w-36 rounded-md border px-2 py-1 font-mono text-[12px]"
            style={{
              borderColor: 'var(--fm-border)',
              background: 'var(--fm-panel)',
              color: 'var(--fm-text)',
            }}
          />
        </label>

        <Button onClick={() => void load()} disabled={status === 'loading' || !canFetchCribl}>
          {status === 'loading' ? 'Loading…' : 'Refresh'}
        </Button>

        <Button
          onClick={() => updateSettings({ expandUniversal: !settings.expandUniversal })}
          active={settings.expandUniversal}
          title="Draw one edge per enabled source for catch-all routes instead of folding them into one aggregate node."
        >
          Expand catch-all sources
        </Button>

        <Button
          onClick={() => updateSettings({ showDisabled: !settings.showDisabled })}
          active={settings.showDisabled}
          title="Show inputs and outputs that are configured but disabled. They carry no edges."
        >
          Show disabled
        </Button>

        <span className="mx-1 h-5 w-px" style={{ background: 'var(--fm-border)' }} />

        <Button onClick={() => setView('graph')} active={view === 'graph'}>
          Graph
        </Button>
        <Button onClick={() => setView('table')} active={view === 'table'}>
          Table
        </Button>

        <Button onClick={resetLayout} title="Discard dragged positions and recompute the layout.">
          Reset layout
        </Button>

        <div className="ml-auto flex items-center gap-2">
          <Button onClick={loadSample} active={isSample} title="Render a built-in example topology. Useful with no Leader reachable.">
            Load sample topology
          </Button>
        </div>
      </Toolbar>

      {isSample && (
        <div
          className="rounded-lg border px-3 py-2 text-[12px]"
          style={{ borderColor: 'var(--fm-warn)', background: 'var(--fm-panel)', color: 'var(--fm-text)' }}
        >
          ⚠ <strong>Sample data.</strong> This is a built-in example topology, not your deployment.
          Press Refresh to load Worker Group <span className="font-mono">{group}</span>.
        </div>
      )}

      {error && (
        <div
          className="rounded-lg border px-3 py-2 text-[12px]"
          style={{ borderColor: 'var(--fm-danger)', background: 'var(--fm-panel)' }}
        >
          <strong style={{ color: 'var(--fm-danger)' }}>Could not load this group.</strong>{' '}
          <span style={{ color: 'var(--fm-text)' }}>{error}</span>
        </div>
      )}

      {topology.warnings.map((w) => (
        <div
          key={w}
          className="rounded-lg border px-3 py-2 text-[12px]"
          style={{ borderColor: 'var(--fm-border)', background: 'var(--fm-panel)', color: 'var(--fm-muted)' }}
        >
          ⚠ {w}
        </div>
      ))}

      {!canFetchCribl && (
        <div
          className="rounded-lg border px-3 py-2 text-[12px]"
          style={{ borderColor: 'var(--fm-border)', background: 'var(--fm-panel)', color: 'var(--fm-muted)' }}
        >
          No Cribl API base is configured. Installed in Cribl this is injected automatically; for
          local development set <span className="font-mono">VITE_CRIBL_BASE_URL</span>. The sample
          topology works either way.
        </div>
      )}

      {/*
        The graph comes first and takes every spare pixel; the legend and the stats line sit
        below it. Stacking them above pushed the canvas into a ~120px strip at common window
        sizes, which made the whole visualization useless.
      */}
      {/*
        `min-h` floor, not just `flex-1`: in a short window the toolbar, banners and legend
        together left the canvas about 150px tall, which is not a visualization. Below that
        height the page scrolls instead of crushing the graph.
      */}
      <div className="min-h-[26rem] flex-1">
        {!hasGraph ? (
          <div
            className="flex h-full items-center justify-center rounded-lg border text-[13px]"
            style={{ borderColor: 'var(--fm-border)', color: 'var(--fm-muted)' }}
          >
            {status === 'loading'
              ? 'Loading topology…'
              : 'Nothing to draw yet. Press Refresh, or Load sample topology.'}
          </div>
        ) : view === 'graph' ? (
          <div
            className="h-full overflow-hidden rounded-lg border"
            style={{ borderColor: 'var(--fm-border)' }}
          >
            <FlowCanvas graph={graph} layout={layout} onNodeMoved={onNodeMoved} />
          </div>
        ) : (
          <div className="h-full overflow-auto">
            <FlowTable graph={graph} />
          </div>
        )}
      </div>

      <div className="shrink-0 flex flex-col gap-2">
        <Legend />
        <p className="text-[11px]" style={{ color: 'var(--fm-muted)' }}>
          {stats.routeCount} routes ({stats.pinnedRouteCount} pinned, {stats.universalRouteCount}{' '}
          catch-all, {stats.unknownRouteCount} unmatched
          {stats.disabledRouteCount > 0 ? `, ${stats.disabledRouteCount} disabled` : ''}) ·{' '}
          {stats.enabledSourceCount} enabled sources ·{' '}
          {stats.hasMetrics ? 'volume from the metrics snapshot' : 'no volume data'} · click a node
          to focus the paths through it, hover an edge for its routes
        </p>
      </div>
    </div>
  )
}
