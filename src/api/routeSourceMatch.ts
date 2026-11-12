/**
 * Best-effort mapping from a route row’s filter text to which inputs (“sources”)
 * plausibly feed that row. Cribl routes do not expose a dedicated source↔route edge;
 * we infer pins from common filter idioms and fall back to honest ambiguity.
 */

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (v !== undefined && v !== null && String(v) !== '') return String(v)
  }
  return ''
}

/** Regex patterns that often indicate an input id literal in route filters. */
const INPUT_ID_PATTERNS: RegExp[] = [
  /__inputId\s*===?\s*['"]([^'"]+)['"]/gi,
  /\b__inputId\s*==\s*['"]([^'"]+)['"]/gi,
  /\b__input\s*===?\s*['"]([^'"]+)['"]/gi,
  /cribl\.input\s*===?\s*['"]([^'"]+)['"]/gi,
  /\binputId\s*===?\s*['"]([^'"]+)['"]/gi,
  /includes\s*\(\s*__inputId\s*,\s*['"]([^'"]+)['"]\s*\)/gi,
  /indexOf\s*\(\s*__inputId\s*,\s*['"]([^'"]+)['"]\s*\)/gi,
]

export function extractReferencedInputIds(filter: string): string[] {
  const f = filter ?? ''
  if (!f.trim()) return []
  const ids = new Set<string>()
  for (const re of INPUT_ID_PATTERNS) {
    const r = new RegExp(re.source, re.flags)
    let m: RegExpExecArray | null
    while ((m = r.exec(f)) !== null) {
      const id = m[1]?.trim()
      if (id) ids.add(id)
    }
  }
  return [...ids]
}

/**
 * Input ids that the routing table plausibly feeds into routes: pinned ids from filters,
 * plus all enabled inputs for each catch-all (`true`) row. Unknown filters contribute nothing.
 * Used to scope Monitoring-style source metrics to match the configured router table.
 */
export function collectInputIdsReferencedByRoutes(
  routeRules: Record<string, unknown>[],
  sources: Record<string, unknown>[],
): string[] {
  const enabledIds = sources
    .filter((s) => !isInputDisabled(s))
    .map((s) => resolveInputRowId(s))
    .filter(Boolean)
  const ids = new Set<string>()

  for (const route of routeRules) {
    const filt = pickString(route, ['filter'])
    const filterStr = filt || 'true'
    const refs = extractReferencedInputIds(filterStr)
    if (refs.length > 0) {
      for (const id of refs) ids.add(id)
      continue
    }
    const t = filterStr.trim()
    if (t === '' || /^true$/i.test(t)) {
      for (const id of enabledIds) ids.add(id)
    }
  }

  return [...ids]
}

/** Input id from API row (top-level or nested under `conf`). */
export function isInputDisabled(row: Record<string, unknown>): boolean {
  const d = row.disabled
  return d === true || d === 'true'
}

export function resolveInputRowId(row: Record<string, unknown>): string {
  const direct = pickString(row, ['id', 'name'])
  if (direct) return direct
  const conf = row.conf
  if (conf && typeof conf === 'object') {
    const nested = pickString(conf as Record<string, unknown>, ['id', 'inputId', 'name'])
    if (nested) return nested
  }
  return ''
}

/** Destination / output id from API row (mirrors {@link resolveInputRowId}). */
export function resolveOutputRowId(row: Record<string, unknown>): string {
  const direct = pickString(row, ['id', 'name'])
  if (direct) return direct
  const conf = row.conf
  if (conf && typeof conf === 'object') {
    const nested = pickString(conf as Record<string, unknown>, ['id', 'outputId', 'name'])
    if (nested) return nested
  }
  return ''
}

/** Output ids referenced by at least one route row (static `output` field only). */
export function collectOutputIdsReferencedByRoutes(
  routeRules: Record<string, unknown>[],
): string[] {
  const ids = new Set<string>()
  for (const route of routeRules) {
    const oid = pickString(route, ['output'])
    if (oid) ids.add(oid)
  }
  return [...ids]
}

/** Pipeline ids referenced by at least one route row. */
export function collectPipelineIdsReferencedByRoutes(
  routeRules: Record<string, unknown>[],
): string[] {
  const ids = new Set<string>()
  for (const route of routeRules) {
    const pid = pickString(route, ['pipeline'])
    if (pid) ids.add(pid)
  }
  return [...ids]
}

function knownInputIds(sources: Record<string, unknown>[]): Set<string> {
  const s = new Set<string>()
  for (const row of sources) {
    const id = resolveInputRowId(row)
    if (id) s.add(id)
  }
  return s
}

export type RouteSourceResolution = {
  /** Short label for the Source table cell */
  display: string
  /** Explains how display was chosen (for title/tooltip) */
  detail: string
}

/**
 * Resolve what to show in the Source column for one route row.
 */
export function resolveSourceForRoute(
  filter: string,
  sources: Record<string, unknown>[],
): RouteSourceResolution {
  const filt = (filter ?? '').trim()
  const enabled = sources.filter((s) => !isInputDisabled(s))
  const enabledIds = enabled.map((s) => resolveInputRowId(s)).filter(Boolean)
  const known = knownInputIds(sources)

  const pinned = extractReferencedInputIds(filt)
  const matched = pinned.filter((id) => known.has(id))
  const showIds = matched.length > 0 ? matched : pinned

  if (showIds.length > 0) {
    return {
      display: showIds.join(', '),
      detail:
        matched.length > 0
          ? `Input id(s) referenced in this row’s filter: ${showIds.join(', ')}.`
          : `Filter references id(s) ${showIds.join(', ')} (not all matched loaded inputs).`,
    }
  }

  const universal = filt === '' || /^true$/i.test(filt)
  if (universal) {
    if (enabledIds.length === 0) {
      return {
        display: '—',
        detail: 'Filter passes all events, but no enabled inputs were returned for this group.',
      }
    }
    return {
      display: enabledIds.length <= 4 ? enabledIds.join(', ') : `All enabled inputs (${enabledIds.length})`,
      detail:
        'Filter is true (or empty): any enabled input may contribute events that reach this route row.',
    }
  }

  if (enabledIds.length > 0) {
    return {
      display:
        enabledIds.length <= 6
          ? `${enabledIds.join(', ')} · ?`
          : `${enabledIds.length} inputs in group · ?`,
      detail:
        'No __inputId pin in this filter — cannot auto-map to sources. Inputs in this worker group: ' +
        enabledIds.join(', ') +
        '. Inspect the Filter expression to see what events match.',
    }
  }

  return {
    display: '—',
    detail:
      'No inputs loaded (or all disabled) and no __inputId pin in the filter. Confirm GET …/system/inputs returns data.',
  }
}
