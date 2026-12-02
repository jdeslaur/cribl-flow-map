import { useState } from 'react'
import type { HistoryDiagnostics } from '../api/throughputHistory'

/**
 * What the Search query was and what came back.
 *
 * This is load-bearing, not a debug nicety: the `cribl_metrics` field names vary between
 * deployments, so the defaults in `defaultHistoryConfig` will be wrong somewhere. Seeing the query
 * and five raw rows is what lets someone correct the field names in Settings instead of filing a
 * bug and waiting for a release.
 */
export function HistoryDiagnosticsPanel({ diagnostics }: { diagnostics: HistoryDiagnostics[] }) {
  const [open, setOpen] = useState(false)

  if (diagnostics.length === 0) return null

  const anyParsed = diagnostics.some((d) => d.parsedCount > 0)
  const anyRows = diagnostics.some((d) => d.rowCount > 0)
  /* Rows returned but nothing parsed is the signature of a field-name mismatch — surface it. */
  const schemaMismatch = anyRows && !anyParsed

  return (
    <div
      className="rounded-lg border text-[11px]"
      style={{
        borderColor: schemaMismatch ? 'var(--fm-warn)' : 'var(--fm-border)',
        background: 'var(--fm-panel)',
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
        aria-expanded={open}
        style={{ color: 'var(--fm-text)' }}
      >
        <span>{open ? '▾' : '▸'}</span>
        <span className="font-medium">History diagnostics</span>
        <span style={{ color: 'var(--fm-muted)' }}>
          {diagnostics
            .map((d) => `${d.scope}: ${d.parsedCount}/${d.rowCount} rows, ${d.distinctEntities} entities`)
            .join(' · ')}
        </span>
        {schemaMismatch && (
          <span className="ml-auto" style={{ color: 'var(--fm-warn)' }}>
            ⚠ rows returned but none parsed — check the field names in Settings
          </span>
        )}
      </button>

      {open && (
        <div className="flex flex-col gap-3 border-t px-3 py-3" style={{ borderColor: 'var(--fm-border)' }}>
          {diagnostics.map((d) => (
            <div key={d.scope} className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="font-medium" style={{ color: 'var(--fm-text)' }}>
                  {d.scope}
                </span>
                {d.jobId && (
                  <span className="font-mono" style={{ color: 'var(--fm-muted)' }}>
                    job {d.jobId}
                  </span>
                )}
                <span style={{ color: 'var(--fm-muted)' }}>
                  {d.rowCount} rows · {d.parsedCount} parsed · {d.distinctEntities} entities ·{' '}
                  {d.distinctBuckets} hour buckets
                </span>
                {d.oldestBucketMs !== undefined && (
                  <span style={{ color: 'var(--fm-muted)' }}>
                    {new Date(d.oldestBucketMs).toLocaleString()} →{' '}
                    {d.newestBucketMs !== undefined && new Date(d.newestBucketMs).toLocaleString()}
                  </span>
                )}
              </div>

              {d.error && <div style={{ color: 'var(--fm-danger)' }}>{d.error}</div>}

              <pre
                className="overflow-auto rounded px-2 py-1.5 font-mono"
                style={{ background: 'var(--fm-panel-2)', color: 'var(--fm-text)', margin: 0 }}
              >
                {d.query}
              </pre>

              {d.sampleRows.length > 0 && (
                <details>
                  <summary style={{ color: 'var(--fm-muted)', cursor: 'pointer' }}>
                    {d.sampleRows.length} sample row(s) verbatim
                  </summary>
                  <pre
                    className="mt-1 overflow-auto rounded px-2 py-1.5 font-mono"
                    style={{ background: 'var(--fm-panel-2)', color: 'var(--fm-muted)', margin: 0 }}
                  >
                    {JSON.stringify(d.sampleRows, null, 2)}
                  </pre>
                </details>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
