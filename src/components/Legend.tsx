/**
 * Always present, never optional. Two things need decoding here: the three stage colours, and —
 * more importantly — the three edge styles, which are the only thing telling the viewer that two
 * thirds of the stage-A edges in this graph are inferred rather than read from config.
 */
export function Legend() {
  return (
    <div
      className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border px-3 py-2 text-[11px]"
      style={{ borderColor: 'var(--fm-border)', background: 'var(--fm-panel)' }}
    >
      <div className="flex items-center gap-3">
        {(
          [
            ['Source', 'var(--fm-source)'],
            ['Pipeline', 'var(--fm-pipe)'],
            ['Destination', 'var(--fm-dest)'],
          ] as const
        ).map(([label, color]) => (
          <span key={label} className="flex items-center gap-1.5" style={{ color: 'var(--fm-muted)' }}>
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
            {label}
          </span>
        ))}
      </div>

      <span className="h-4 w-px" style={{ background: 'var(--fm-border)' }} />

      <div className="flex flex-wrap items-center gap-4">
        {(
          [
            ['Pinned', undefined, 'The route filter names the input id outright.'],
            ['Catch-all', '8 5', 'Filter is true or empty: every enabled input can reach it.'],
            ['Unmatched', '2 4', 'Filter tests event fields — the source is inferred, not known.'],
          ] as const
        ).map(([label, dash, title]) => (
          <span
            key={label}
            className="flex items-center gap-1.5"
            style={{ color: 'var(--fm-muted)' }}
            title={title}
          >
            <svg width="26" height="8" aria-hidden="true">
              <line
                x1="0"
                y1="4"
                x2="26"
                y2="4"
                stroke="var(--fm-source)"
                strokeWidth="2"
                strokeDasharray={dash}
              />
            </svg>
            {label}
          </span>
        ))}

        <span className="flex items-center gap-1.5" style={{ color: 'var(--fm-warn)' }} title="A catch-all route that an earlier final catch-all already consumed.">
          ⚠ shadowed
        </span>

        <span
          className="flex items-center gap-1.5"
          style={{ color: 'var(--fm-warn)' }}
          title="The newest complete hour exceeded this entity's P99 over the preceding hours. Sources and destinations only — the two things with directly measured bytes."
        >
          ⚠ P99 breach
        </span>
      </div>

      <span className="h-4 w-px" style={{ background: 'var(--fm-border)' }} />

      <span style={{ color: 'var(--fm-muted)' }} title="Stroke width scales with measured route.out_bytes. Edges with no measurement stay at the minimum width.">
        Edge width = measured bytes
      </span>
    </div>
  )
}
