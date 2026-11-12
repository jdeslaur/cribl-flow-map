import { criblFetchJson, extractItems, type CriblFetchOptions } from './criblClient'

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (v !== undefined && v !== null && String(v) !== '') return String(v)
  }
  return ''
}

/** Extract route rule objects from various Leader response shapes. */
export function extractRoutesArray(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== 'object') return []
  const o = payload as Record<string, unknown>

  if (Array.isArray(o.routes)) {
    return o.routes as Record<string, unknown>[]
  }

  const items = o.items
  if (Array.isArray(items)) {
    for (const it of items) {
      if (it && typeof it === 'object') {
        const inner = it as Record<string, unknown>
        if (Array.isArray(inner.routes)) {
          return inner.routes as Record<string, unknown>[]
        }
      }
    }
  }

  return []
}

/** `<id> — <title>` when the row carries a human title, else the bare id. */
export function lookupLabel(
  id: string,
  rows: Record<string, unknown>[],
  titlePaths: string[][],
): string {
  if (!id.trim()) return '—'
  const row = rows.find((r) => pickString(r, ['id', 'name']) === id)
  if (!row) return id
  const conf = row.conf
  if (conf && typeof conf === 'object') {
    for (const keys of titlePaths) {
      const t = pickString(conf as Record<string, unknown>, keys)
      if (t) return `${id} — ${t}`
    }
  }
  const top = pickString(row, ['description'])
  if (top) return `${id} — ${top}`
  return id
}

export type RouteFetchResult = {
  routes: Record<string, unknown>[]
  apiPath: string | null
  error: string | null
}

/**
 * Load the default routing table for a Worker Group. The path moved between Cribl versions, so
 * each candidate is tried in turn and the first one that parses wins.
 */
export async function fetchDefaultRoutesTable(
  group: string,
  opts: CriblFetchOptions,
): Promise<RouteFetchResult> {
  const g = encodeURIComponent(group)
  const candidates = [
    `/m/${g}/routes/default`,
    `/m/${g}/p/default/routes/default`,
    `/products/stream/groups/${g}/routes/default`,
  ]

  let lastErr = ''
  for (const path of candidates) {
    try {
      const data = await criblFetchJson<unknown>(path, opts)
      const routes = extractRoutesArray(data)
      return { routes, apiPath: path, error: null }
    } catch (e: unknown) {
      lastErr = e instanceof Error ? e.message : String(e)
    }
  }

  return { routes: [], apiPath: null, error: lastErr || 'Unknown error loading routes' }
}

/**
 * Pipeline definitions, used only for their human titles — the graph's pipeline nodes come from
 * the route table, so an empty list here degrades to bare ids rather than a missing column.
 */
export async function fetchPipelinesList(
  group: string,
  opts: CriblFetchOptions,
): Promise<Record<string, unknown>[]> {
  try {
    const data = await criblFetchJson<unknown>(
      `/m/${encodeURIComponent(group)}/system/pipelines`,
      opts,
    )
    return extractItems<Record<string, unknown>>(data)
  } catch {
    return []
  }
}
