import { useEffect, useState } from 'react'
import { useSettings } from '../context/SettingsContext'
import { isAppPlatformHosted } from '../api/criblRuntime'
import { useAlertConfig } from '../context/AlertConfigContext'
import { formatBytes } from '../utils/formatBytes'
import { MIN_EVALUATE_INTERVAL_MS, PACK_ID } from '../alerts/alertSettings'
import { deliverAlert, buildBreachPayload, describeDelivery } from '../alerts/deliverAlert'
import type { EntityStats } from '../flow/throughputStats'

const INPUT_CLASS = 'rounded-md border px-2 py-1 font-mono text-[12px]'
const INPUT_STYLE = {
  borderColor: 'var(--fm-border)',
  background: 'var(--fm-panel-2)',
  color: 'var(--fm-text)',
} as const

function TextField({
  label,
  value,
  onCommit,
  hint,
  width = '14rem',
}: {
  label: string
  value: string
  onCommit: (v: string) => void
  hint?: string
  width?: string
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  return (
    <label className="flex flex-col gap-1 text-[12px]" style={{ color: 'var(--fm-muted)' }}>
      {label}
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => onCommit(draft)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onCommit(draft)
        }}
        className={INPUT_CLASS}
        style={{ ...INPUT_STYLE, width }}
      />
      {hint && <span className="text-[11px]">{hint}</span>}
    </label>
  )
}

function NumberField({
  label,
  value,
  onCommit,
  hint,
  step,
}: {
  label: string
  value: number
  onCommit: (v: number) => void
  hint?: string
  step?: string
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  return (
    <label className="flex flex-col gap-1 text-[12px]" style={{ color: 'var(--fm-muted)' }}>
      {label}
      <input
        type="number"
        step={step}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          const n = Number(draft)
          if (Number.isFinite(n)) onCommit(n)
        }}
        className={INPUT_CLASS}
        style={{ ...INPUT_STYLE, width: '9rem' }}
      />
      {hint && <span className="text-[11px]">{hint}</span>}
    </label>
  )
}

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
  const { settings, normalizedApiBase, updateSettings, resetSettings, fetchOptions } = useSettings()
  const {
    alertSettings: a,
    historyConfig: h,
    updateAlertSettings,
    updateHistoryConfig,
    resetAlertConfig,
  } = useAlertConfig()
  const [groupDraft, setGroupDraft] = useState(settings.workerGroup)
  const [testResult, setTestResult] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)

  useEffect(() => {
    setGroupDraft(settings.workerGroup)
  }, [settings.workerGroup])

  async function sendTest() {
    setTesting(true)
    setTestResult(null)
    const sample: EntityStats = {
      entityId: 'example_source',
      scope: 'source',
      latestHourBytes: 50_000_000,
      partialHourBytes: undefined,
      avg24hBytes: 20_000_000,
      avg7dBytes: 18_000_000,
      p99Bytes: 40_000_000,
      hoursWithData: 168,
      breach: true,
    }
    const payload = buildBreachPayload(sample, settings.workerGroup, a.quantile, Date.now(), true)
    try {
      setTestResult(describeDelivery(await deliverAlert(payload, a, fetchOptions)))
    } finally {
      setTesting(false)
    }
  }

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

      <Card title="Throughput history (Cribl Search)">
        <div className="flex flex-col gap-3 text-[12px]">
          <p className="m-0" style={{ color: 'var(--fm-muted)' }}>
            Rolling averages and the P99 come from Cribl Search over the metrics dataset, not from{' '}
            <span className="font-mono">/system/metrics</span> — that endpoint is an instantaneous
            snapshot with no history in it. This needs a Search entitlement; a 7-day hourly query
            takes seconds, not milliseconds.
          </p>
          <div className="flex flex-wrap gap-4">
            <TextField
              label="Search worker group"
              value={settings.searchWorkerGroup}
              onCommit={(v) => updateSettings({ searchWorkerGroup: v })}
            />
            <TextField label="Dataset" value={h.dataset} onCommit={(v) => updateHistoryConfig({ dataset: v })} />
            <NumberField
              label="Look-back (days)"
              value={h.lookbackDays}
              onCommit={(v) => updateHistoryConfig({ lookbackDays: v })}
              hint="7 gives 168 hourly points"
            />
          </div>

          <details>
            <summary style={{ color: 'var(--fm-muted)', cursor: 'pointer' }}>
              Field and metric names
            </summary>
            <p className="mb-2 mt-2 text-[11px]" style={{ color: 'var(--fm-muted)' }}>
              The <span className="font-mono">cribl_metrics</span> schema differs between
              deployments, so these are settings rather than assumptions. If the Throughput view
              reports rows returned but none parsed, the names below are what to correct — the
              History diagnostics panel there shows the raw rows to compare against.
            </p>
            <div className="flex flex-wrap gap-4">
              <TextField label="Metric name field" value={h.metricField} onCommit={(v) => updateHistoryConfig({ metricField: v })} width="9rem" />
              <TextField label="Value field" value={h.valueField} onCommit={(v) => updateHistoryConfig({ valueField: v })} width="9rem" />
              <TextField label="Time field" value={h.timeField} onCommit={(v) => updateHistoryConfig({ timeField: v })} width="9rem" />
              <TextField
                label="Source id fields"
                value={h.sourceFields.join(', ')}
                onCommit={(v) => updateHistoryConfig({ sourceFields: v.split(',').map((x) => x.trim()).filter(Boolean) })}
                hint="comma-separated, tried in order"
              />
              <TextField
                label="Destination id fields"
                value={h.destFields.join(', ')}
                onCommit={(v) => updateHistoryConfig({ destFields: v.split(',').map((x) => x.trim()).filter(Boolean) })}
                hint="comma-separated, tried in order"
              />
              <TextField
                label="Source byte metrics"
                value={h.sourceMetricNames.join(', ')}
                onCommit={(v) => updateHistoryConfig({ sourceMetricNames: v.split(',').map((x) => x.trim()).filter(Boolean) })}
              />
              <TextField
                label="Destination byte metrics"
                value={h.destMetricNames.join(', ')}
                onCommit={(v) => updateHistoryConfig({ destMetricNames: v.split(',').map((x) => x.trim()).filter(Boolean) })}
              />
            </div>
          </details>
        </div>
      </Card>

      <Card title="P99 breach alerts">
        <div className="flex flex-col gap-3 text-[12px]">
          <div
            className="rounded-md border px-3 py-2"
            style={{ borderColor: 'var(--fm-warn)', color: 'var(--fm-text)' }}
          >
            ⚠ <strong>Alerts only evaluate while this App is open in a browser.</strong> A Cribl App
            is static assets running in the viewer's browser — there is no server-side scheduler, so
            closing the tab stops detection. Treat this as an investigation aid, not as monitoring.
          </div>

          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={a.enabled}
              onChange={(e) => updateAlertSettings({ enabled: e.target.checked })}
              className="mt-0.5"
            />
            <span>
              <strong>Send alerts on breach.</strong>{' '}
              <span style={{ color: 'var(--fm-muted)' }}>
                Off by default: turning it on starts sending your throughput data to an external
                endpoint. The Throughput view shows averages and the P99 either way.
              </span>
            </span>
          </label>

          <div className="flex flex-wrap gap-4">
            <NumberField
              label="Quantile"
              value={a.quantile}
              step="0.001"
              onCommit={(v) => updateAlertSettings({ quantile: v })}
              hint={`P${(a.quantile * 100).toFixed(2).replace(/\.?0+$/, '')} of the trailing window`}
            />
            <NumberField
              label="Min hours for a P99"
              value={a.minHoursForP99}
              onCommit={(v) => updateAlertSettings({ minHoursForP99: v })}
              hint="below this, no threshold is published"
            />
            <NumberField
              label="Noise floor (bytes/hour)"
              value={a.minBytesPerHour}
              onCommit={(v) => updateAlertSettings({ minBytesPerHour: v })}
              hint={formatBytes(a.minBytesPerHour)}
            />
            <NumberField
              label="Evaluate every (min)"
              value={Math.round(a.evaluateIntervalMs / 60_000)}
              onCommit={(v) => updateAlertSettings({ evaluateIntervalMs: v * 60_000 })}
              hint={`minimum ${MIN_EVALUATE_INTERVAL_MS / 60_000} min`}
            />
            <NumberField
              label="Cooldown (min)"
              value={Math.round(a.cooldownMs / 60_000)}
              onCommit={(v) => updateAlertSettings({ cooldownMs: v * 60_000 })}
              hint="per entity, so a standing breach is not re-sent"
            />
          </div>

          <div className="flex flex-col gap-2">
            <span style={{ color: 'var(--fm-muted)' }}>Delivery</span>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="delivery"
                checked={a.delivery === 'proxy'}
                onChange={() => updateAlertSettings({ delivery: 'proxy' })}
              />
              <span>
                <strong>Cribl proxy</strong>{' '}
                <span style={{ color: 'var(--fm-muted)' }}>
                  — the browser only calls Cribl; the webhook host and any auth header stay
                  server-side in <span className="font-mono">proxies.yml</span>. That file is read at
                  install time, so changing the host means editing it and reinstalling the App.
                </span>
              </span>
            </label>
            {a.delivery === 'proxy' && (
              <div className="ml-6 flex flex-wrap gap-4">
                <TextField label="Proxy name" value={a.proxyName} onCommit={(v) => updateAlertSettings({ proxyName: v })} />
                <TextField
                  label="Path"
                  value={a.proxyPath}
                  onCommit={(v) => updateAlertSettings({ proxyPath: v })}
                  width="20rem"
                  hint={`appended to the proxy baseUrl · /p/${PACK_ID}/proxy/${a.proxyName || '<name>'}${a.proxyPath || ''}`}
                />
              </div>
            )}

            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="delivery"
                checked={a.delivery === 'direct'}
                onChange={() => updateAlertSettings({ delivery: 'direct' })}
              />
              <span>
                <strong>Direct URL</strong>{' '}
                <span style={{ color: 'var(--fm-muted)' }}>
                  — changeable without a reinstall, but the request comes from the browser. Slack,
                  PagerDuty and most SaaS hooks reject browser origins (CORS) and will fail. The URL
                  is stored in the App's KV store, so treat a secret-bearing URL accordingly.
                </span>
              </span>
            </label>
            {a.delivery === 'direct' && (
              <div className="ml-6">
                <TextField
                  label="Webhook URL"
                  value={a.directUrl}
                  onCommit={(v) => updateAlertSettings({ directUrl: v })}
                  width="30rem"
                  hint="Use Send test alert below to find out whether your endpoint accepts browser requests."
                />
              </div>
            )}
          </div>

          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={a.emitToCriblSource}
              onChange={(e) => updateAlertSettings({ emitToCriblSource: e.target.checked })}
              className="mt-0.5"
            />
            <span>
              <strong>Also emit into a Cribl HTTP Source.</strong>{' '}
              <span style={{ color: 'var(--fm-muted)' }}>
                Sends the same payload through a second proxy so a real Cribl pipeline handles
                delivery and fan-out. This makes delivery durable; detection still needs this App
                open.
              </span>
            </span>
          </label>
          {a.emitToCriblSource && (
            <div className="ml-6 flex flex-wrap gap-4">
              <TextField label="Proxy name" value={a.criblSourceProxyName} onCommit={(v) => updateAlertSettings({ criblSourceProxyName: v })} />
              <TextField label="Path" value={a.criblSourcePath} onCommit={(v) => updateAlertSettings({ criblSourcePath: v })} width="16rem" />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void sendTest()}
              disabled={testing}
              className="rounded-md border px-2.5 py-1 text-[12px] disabled:opacity-50"
              style={{ borderColor: 'var(--fm-border)', background: 'var(--fm-panel-2)', color: 'var(--fm-text)' }}
            >
              {testing ? 'Sending…' : 'Send test alert'}
            </button>
            <span style={{ color: 'var(--fm-muted)' }}>
              Sends one payload marked <span className="font-mono">test: true</span> using the
              settings above.
            </span>
          </div>
          {testResult && (
            <div
              className="rounded-md border px-3 py-2 font-mono text-[11px]"
              style={{ borderColor: 'var(--fm-border)', color: 'var(--fm-text)' }}
            >
              {testResult}
            </div>
          )}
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
          onClick={() => {
            resetSettings()
            resetAlertConfig()
          }}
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
          Resets every setting on this page, including the alert configuration. Dragged node
          positions are cleared from the flow map's “Reset layout” button.
        </p>
      </Card>
    </div>
  )
}
