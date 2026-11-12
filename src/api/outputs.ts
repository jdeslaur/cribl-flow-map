import { criblFetchJson, type CriblFetchOptions } from './criblClient'

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (v !== undefined && v !== null && String(v) !== '') return String(v)
  }
  return ''
}

function resolveOutputId(row: Record<string, unknown>): string {
  const direct = pickString(row, ['id', 'name'])
  if (direct) return direct
  const conf = row.conf
  if (conf && typeof conf === 'object') {
    const nested = pickString(conf as Record<string, unknown>, ['id', 'outputId', 'name'])
    if (nested) return nested
  }
  const type = pickString(row, ['type'])
  const short =
    conf && typeof conf === 'object'
      ? pickString(conf as Record<string, unknown>, ['name', 'id'])
      : ''
  if (type && short) return `${type}:${short}`
  return ''
}

function extractOutputItems(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== 'object') return []
  if (Array.isArray(payload)) return payload as Record<string, unknown>[]
  const o = payload as Record<string, unknown>
  if (Array.isArray(o.items)) return o.items as Record<string, unknown>[]
  if (Array.isArray(o.outputs)) return o.outputs as Record<string, unknown>[]
  return []
}

export type FlowDestination = {
  id: string
  type: string
  name: string
  workerGroup: string
  disabled: boolean
  raw: Record<string, unknown>
}

/** Load this Worker Group's outputs. Disabled outputs are flagged, not dropped. */
export async function fetchDestinations(
  workerGroup: string,
  opts: CriblFetchOptions,
): Promise<{ destinations: FlowDestination[]; apiPath: string | null }> {
  const g = encodeURIComponent(workerGroup)
  const paths = [`/m/${g}/system/outputs`, `/system/outputs`, `/m/${g}/outputs`]

  let data: unknown
  let usedPath: string | null = null
  let lastErr: Error | null = null
  for (const path of paths) {
    try {
      data = await criblFetchJson<unknown>(path, opts)
      usedPath = path
      lastErr = null
      break
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e))
    }
  }
  if (usedPath === null) {
    throw lastErr ?? new Error('No response from outputs endpoints')
  }

  const destinations: FlowDestination[] = []
  const seen = new Set<string>()
  for (const row of extractOutputItems(data)) {
    const id = resolveOutputId(row)
    if (!id || seen.has(id)) continue
    seen.add(id)
    destinations.push({
      id,
      type: pickString(row, ['type']) || '—',
      name: pickString(row, ['title', 'description', 'name']) || id,
      workerGroup,
      disabled: row.disabled === true || row.disabled === 'true',
      raw: row,
    })
  }

  return { destinations, apiPath: usedPath }
}
