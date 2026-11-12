import { useEffect, useState } from 'react'
import { useSettings } from '../context/SettingsContext'
import { isAppPlatformHosted } from '../api/criblRuntime'

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section
      className="rounded-lg border p-4"
      style={{ borderColor: 'var(--fm-border)', background: 'var(--fm-panel)' }}
    >
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  )
}

export default function SettingsPage() {
  const { settings, normalizedApiBase, updateSettings, resetSettings } = useSettings()
  const [groupDraft, setGroupDraft] = useState(settings.workerGroup)

  useEffect(() => {
    setGroupDraft(settings.workerGroup)
  }, [settings.workerGroup])

  return (
    <div className="flex max-w-3xl flex-col gap-4 p-4">
      <Card title="Worker Group">
        <label className="flex flex-col gap-1.5 text-[12px]" style={{ color: 'var(--fm-muted)' }}>
          Every endpoint this App reads is scoped to one Worker Group.
          <input
            value={groupDraft}
            onChange={(e) => setGroupDraft(e.target.value)}
            onBlur={() => updateSettings({ workerGroup: groupDraft.trim() || 'default' })}
            className="w-56 rounded-md border px-2 py-1 font-mono text-[13px]"
            style={{
              borderColor: 'var(--fm-border)',
              background: 'var(--fm-panel-2)',
              color: 'var(--fm-text)',
            }}
          />
        </label>
      </Card>

      <Card title="Graph defaults">
        <div className="flex flex-col gap-3 text-[12px]">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={settings.expandUniversal}
              onChange={(e) => updateSettings({ expandUniversal: e.target.checked })}
              className="mt-0.5"
            />
            <span>
              <strong>Expand catch-all sources.</strong>{' '}
              <span style={{ color: 'var(--fm-muted)' }}>
                A catch-all route reaches every enabled input, so by default they fold into one
                aggregate node — 20 sources against 10 catch-all routes is otherwise 200 edges.
                Turn this on to draw them individually.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={settings.showDisabled}
              onChange={(e) => updateSettings({ showDisabled: e.target.checked })}
              className="mt-0.5"
            />
            <span>
              <strong>Show disabled sources and destinations.</strong>{' '}
              <span style={{ color: 'var(--fm-muted)' }}>
                They are drawn with a warning badge and no edges, since a disabled input emits
                nothing.
              </span>
            </span>
          </label>
        </div>
      </Card>

      <Card title="How the source column is derived">
        <div className="flex flex-col gap-2 text-[12px]" style={{ color: 'var(--fm-muted)' }}>
          <p className="m-0">
            Cribl does not record which inputs feed which route — a route row carries a{' '}
            <span className="font-mono">filter</span> expression, not an input list. So the
            source-to-pipeline edges in this graph are <strong>inferred</strong>, and the edge
            style says how confident that inference is:
          </p>
          <ul className="m-0 flex flex-col gap-1 pl-5">
            <li>
              <strong>Pinned</strong> (solid) — the filter names input ids outright, e.g.{' '}
              <span className="font-mono">__inputId=='syslog_tcp'</span>.
            </li>
            <li>
              <strong>Catch-all</strong> (dashed) — the filter is{' '}
              <span className="font-mono">true</span> or empty, so every enabled input can reach
              it.
            </li>
            <li>
              <strong>Unmatched</strong> (dotted) — the filter tests event fields, which cannot be
              mapped back to inputs. These collect under one node rather than being guessed at.
            </li>
          </ul>
          <p className="m-0">
            One thing the three-column view cannot show on its own: several routes share a
            pipeline node, so tracing a line in and a line out by eye can suggest a path no route
            creates. <strong>Click a node</strong> to focus — that selects the routes touching it
            and lights only what those routes actually touch. The Table view is exact for the same
            reason: one row per route, not per visual path.
          </p>
          <p className="m-0">
            For the same reason, edge width is only ever drawn from a measured number. Source and
            destination totals and <span className="font-mono">route.out_bytes</span> are measured;
            a split of one source's bytes across several inferred edges is not, so those edges
            carry no width at all.
          </p>
        </div>
      </Card>

      <Card title="Connection">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[12px]">
          <dt style={{ color: 'var(--fm-muted)' }}>API base</dt>
          <dd className="m-0 font-mono break-all">{normalizedApiBase || '—'}</dd>
          <dt style={{ color: 'var(--fm-muted)' }}>Mode</dt>
          <dd className="m-0">
            {isAppPlatformHosted()
              ? 'Hosted in Cribl — the platform injects the API URL and bearer token.'
              : 'Local development — requests go through the Vite dev proxy.'}
          </dd>
        </dl>
        <p className="mt-3 text-[11px]" style={{ color: 'var(--fm-muted)' }}>
          This App holds no credentials of its own. It reads the token the platform injects and
          sends nothing anywhere else — <span className="font-mono">proxies.yml</span> is empty
          because there is no upstream API to reach.
        </p>
      </Card>

      <Card title="Reset">
        <button
          type="button"
          onClick={resetSettings}
          className="rounded-md border px-2.5 py-1 text-[12px]"
          style={{
            borderColor: 'var(--fm-border)',
            background: 'var(--fm-panel-2)',
            color: 'var(--fm-text)',
          }}
        >
          Restore defaults
        </button>
        <p className="mt-2 text-[11px]" style={{ color: 'var(--fm-muted)' }}>
          Resets these settings. Dragged node positions are cleared from the flow map's
          “Reset layout” button.
        </p>
      </Card>
    </div>
  )
}
