import { criblFetchJson, type CriblFetchOptions } from './criblClient'

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (v !== undefined && v !== null && String(v) !== '') return String(v)
  }
  return ''
}

/**
 * String keys from a Leader input's `conf` that may appear in a route filter instead of the
 * canonical input id — a syslog route is far more likely to test `host` than `__inputId`.
 */
const CONF_ALIAS_KEYS = [
  'host',
  'hostname',
  'address',
  'ip',
  'dnsName',
  'endpoint',
  'bindAddr',
  'splunkURI',
  'hecUrl',
  'uri',
  'url',
  'server',
] as const

/** Every literal that could stand for this input inside a route filter. */
function collectMatchKeys(row: Record<string, unknown>, resolvedId: string): string[] {
  const keys = new Set<string>()
  const add = (v: unknown) => {
    if (v === undefined || v === null) return
    const s = String(v).trim()
    if (s) keys.add(s)
  }
  add(resolvedId)
  add(row.id)
  add(row.name)
  add(row.title)
  const c = row.conf
  if (c && typeof c === 'object') {
    const conf = c as Record<string, unknown>
    for (const k of CONF_ALIAS_KEYS) {
      if (typeof conf[k] === 'string') add(conf[k])
    }
  }
  return [...keys]
}

function resolveInputId(row: Record<string, unknown>, workerGroup: string): string {
  const direct = pickString(row, ['id', 'name'])
  if (direct) return direct
  const conf = row.conf
  if (conf && typeof conf === 'object') {
    const nested = pickString(conf as Record<string, unknown>, ['id', 'inputId', 'name'])
    if (nested) return nested
  }
  const type = pickString(row, ['type'])
  const short =
    conf && typeof conf === 'object'
      ? pickString(conf as Record<string, unknown>, ['name', 'id'])
      : ''
  if (type && short) return `${type}:${short}`
  if (type && workerGroup) return `${workerGroup}:${type}`
  return ''
}

function extractInputItems(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== 'object') return []
  if (Array.isArray(payload)) return payload as Record<string, unknown>[]
  const o = payload as Record<string, unknown>
  if (Array.isArray(o.items)) return o.items as Record<string, unknown>[]
  if (Array.isArray(o.inputs)) return o.inputs as Record<string, unknown>[]
  return []
}

export type FlowSource = {
  id: string
  type: string
  name: string
  workerGroup: string
  disabled: boolean
  /** Literals that may appear in a route filter in place of `id`. */
  matchKeys: string[]
  raw: Record<string, unknown>
}

/**
 * Load this Worker Group's inputs. Disabled inputs are returned with `disabled: true` rather
 * than dropped — the graph's "Show disabled" toggle needs them, and filtering here would make
 * that a second round trip.
 */
export async function fetchSources(
  workerGroup: string,
  opts: CriblFetchOptions,
): Promise<{ sources: FlowSource[]; apiPath: string | null }> {
  const g = encodeURIComponent(workerGroup)
  /** Prefer worker-scoped system paths; fall back to unscoped `/system/inputs` when supported. */
  const paths = [`/m/${g}/system/inputs`, `/system/inputs`, `/m/${g}/inputs`]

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
    throw lastErr ?? new Error('No response from inputs endpoints')
  }

  const sources: FlowSource[] = []
  for (const row of extractInputItems(data)) {
    const id = resolveInputId(row, workerGroup)
    if (!id) continue
    sources.push({
      id,
      type: pickString(row, ['type']) || '—',
      name: pickString(row, ['title', 'description', 'name']) || id,
      workerGroup,
      disabled: row.disabled === true || row.disabled === 'true',
      matchKeys: collectMatchKeys(row, id),
      raw: row,
    })
  }

  return { sources, apiPath: usedPath }
}
