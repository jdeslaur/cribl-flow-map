import { Link } from 'react-router-dom'
import type { AlertsState } from '../alerts/useThroughputAlerts'
import type { AlertSettings } from '../alerts/alertSettings'
import type { EntityStats } from '../flow/throughputStats'

function clock(ms: number | null): string {
  if (ms === null) return '—'
  return new Date(ms).toLocaleTimeString()
}

/**
 * The standing caveat is the point of this strip, not decoration. An App Platform App has no
 * server-side scheduler, so the evaluation loop only ticks while this page is open. Someone who
 * enables alerting and closes the tab must not believe they are being monitored.
 */
export function AlertStatusStrip({
  alerts,
  settings,
  stats,
  isSample = false,
}: {
  alerts: AlertsState
  settings: AlertSettings
  /**
   * The stats actually on screen. Passed in rather than read off `alerts`, because in sample mode
   * the page displays synthetic stats while `alerts.stats` holds the (empty) live ones — reading
   * the wrong one made the strip report "0 breaching" next to a visible breach.
   */
  stats: Map<string, EntityStats>
  isSample?: boolean
}) {
  const breaches = [...stats.values()].filter((s) => s.breach).length
  const sentOk = alerts.sent.filter((s) => s.ok).length
  const sentFailed = alerts.sent.filter((s) => !s.ok).length

  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-2 text-[11px]"
      style={{
        borderColor: alerts.configError ? 'var(--fm-warn)' : 'var(--fm-border)',
        background: 'var(--fm-panel)',
      }}
    >
      <span className="font-medium" style={{ color: 'var(--fm-text)' }}>
        Alerts {settings.enabled ? 'on' : 'off'}
      </span>

      <span style={{ color: 'var(--fm-muted)' }}>
        P{(settings.quantile * 100).toFixed(settings.quantile * 100 % 1 === 0 ? 0 : 1)} ·
        every {Math.round(settings.evaluateIntervalMs / 60_000)} min ·
        {' '}cooldown {Math.round(settings.cooldownMs / 60_000)} min
      </span>

      {/*
        A "last evaluated" clock in sample mode would be describing a live evaluation that has
        nothing to do with the synthetic numbers on screen.
      */}
      {isSample ? (
        <span style={{ color: 'var(--fm-warn)' }}>sample data — not evaluated, nothing sent</span>
      ) : (
        <span style={{ color: 'var(--fm-muted)' }}>
          last {clock(alerts.lastEvaluatedMs)}
          {alerts.nextEvaluationMs !== null && ` · next ~${clock(alerts.nextEvaluationMs)}`}
          {alerts.loading && ' · evaluating…'}
        </span>
      )}

      <span style={{ color: breaches > 0 ? 'var(--fm-warn)' : 'var(--fm-muted)' }}>
        {breaches} breaching
      </span>

      {settings.enabled && !isSample && (
        <span style={{ color: 'var(--fm-muted)' }}>
          {sentOk} sent
          {sentFailed > 0 && (
            <span style={{ color: 'var(--fm-danger)' }}> · {sentFailed} failed</span>
          )}
          {alerts.suppressedByCooldown > 0 && ` · ${alerts.suppressedByCooldown} in cooldown`}
        </span>
      )}

      {alerts.configError && !isSample && (
        <span style={{ color: 'var(--fm-warn)' }}>
          ⚠ {alerts.configError} <Link to="/settings">Settings</Link>
        </span>
      )}

      <span className="ml-auto" style={{ color: 'var(--fm-muted)' }}>
        ⚠ Only evaluates while this App is open — not a replacement for server-side monitoring.
      </span>
    </div>
  )
}
