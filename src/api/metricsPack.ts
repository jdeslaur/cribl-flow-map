/**
 * Throughput for every node the flow graph draws, from Worker Group
 * `GET /m/<group>/system/metrics` (with rollup endpoints as fallbacks).
 *
 * Ported from cribl-stream-overview's `routeMetrics24h.ts`. Most of the bulk here is tolerance
 * for how much the internal-metrics payload shape varies across Cribl versions — flat rows,
 * nested `dimensions`/`tags`/`labels`, bare `[model, value]` pairs — and that tolerance is the
 * reason to port it rather than write a fresh parser against one deployment's response.
 *
 * Spec: https://docs.cribl.io/cribl-as-code/api-reference/control-plane/cribl-stream/
 */
import { criblFetchJson, type CriblFetchOptions } from './criblClient'
import {
  collectInputIdsReferencedByRoutes,
  collectOutputIdsReferencedByRoutes,
  collectPipelineIdsReferencedByRoutes,
} from './routeSourceMatch'

/**
 * Worker Group internal metrics: routes, sources (`total.in_bytes` / `source.in_bytes`),
 * destinations (`total.out_bytes`), pipelines (`pipe.in_events` / `pipe.out_events`).
 */
export type MonitoringMetricsPack = {
  bytesByRouteId: Record<string, number>
  bytesByInputId: Record<string, number>
  eventsByInputId: Record<string, number>
  bytesByOutputId: Record<string, number>
  eventsByOutputId: Record<string, number>
  /** Pipeline throughput is exposed as events in Cribl’s basic metric sets (not bytes). */
  pipelineInEventsById: Record<string, number>
  pipelineOutEventsById: Record<string, number>
  source: 'systemMetrics' | 'rollup24h' | 'none'
  detail?: string
  /** Every path tried, with status — the basis for {@link explainNoMetrics}. */
  attempts?: MetricsAttempt[]
}

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (v !== undefined && v !== null && String(v) !== '') return String(v)
  }
  return ''
}

function mergeBytes(...parts: Record<string, number>[]): Record<string, number> {
  const m: Record<string, number> = {}
  for (const o of parts) {
    for (const [k, v] of Object.entries(o)) {
      if (!Number.isFinite(v)) continue
      m[k] = (m[k] ?? 0) + v
    }
  }
  return m
}

/**
 * Pull route / router id from internal metric `model` shapes (flat, nested tags, or string model).
 */
export function routeIdFromMetricModel(model: unknown): string {
  if (model === null || model === undefined) return ''
  if (typeof model === 'string') return model.trim()
  if (typeof model !== 'object') return ''
  const m = model as Record<string, unknown>
  let id = pickString(m, ['route', 'id', 'router', 'name', 'routeId', 'rid', 'r'])
  if (id) return id
  if (typeof m.router === 'string') return m.router
  if (typeof m.route === 'string') return m.route
  if (m.route && typeof m.route === 'object') {
    id = pickString(m.route as Record<string, unknown>, ['id', 'name', 'route'])
    if (id) return id
  }
  for (const nestKey of ['dimensions', 'labels', 'tags', 'metricTags', 'attrs']) {
    const nest = m[nestKey]
    if (nest && typeof nest === 'object') {
      id = pickString(nest as Record<string, unknown>, ['route', 'router', 'id', 'rid', 'name'])
      if (id) return id
    }
  }
  return ''
}

/** Add one numeric row keyed by route id from `model` + val. */
function addMetricRow(
  out: Record<string, number>,
  model: unknown,
  val: unknown,
): void {
  const routeId = routeIdFromMetricModel(model)
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
  if (routeId && Number.isFinite(n) && n >= 0) {
    out[routeId] = (out[routeId] ?? 0) + n
  }
}

/**
 * Collect `route.out_bytes` series from a `/system/metrics` JSON payload (internal metrics shape).
 */
export function parseRouteOutBytesOnly(payload: unknown): Record<string, number> {
  const out: Record<string, number> = {}

  function consumeArray(arr: unknown) {
    if (!Array.isArray(arr)) return
    for (const row of arr) {
      if (!row) continue
      if (Array.isArray(row) && row.length >= 2) {
        addMetricRow(out, row[0], row[1])
        continue
      }
      if (typeof row === 'object') {
        const r = row as Record<string, unknown>
        const model = r.model ?? r.tags ?? r.dimensions ?? r.labels
        const val = r.val ?? r.value ?? r.bytes ?? r.sum ?? r.last
        if (model !== undefined && model !== null) {
          addMetricRow(out, model, val)
        }
      }
    }
  }

  function walk(x: unknown, depth: number) {
    if (depth > 30 || x === null || typeof x !== 'object') return
    if (Array.isArray(x)) {
      consumeArray(x)
      for (const e of x) walk(e, depth + 1)
      return
    }
    const o = x as Record<string, unknown>
    for (const [key, val] of Object.entries(o)) {
      if (
        key === 'route.out_bytes' ||
        /(^|\.)route\.out_bytes$/i.test(key) ||
        /(^|\.)router\.out_bytes$/i.test(key) ||
        /route[_.]bytes[_.]?out$/i.test(key)
      ) {
        consumeArray(val)
      }
    }
    for (const v of Object.values(o)) walk(v, depth + 1)
  }

  walk(payload, 0)
  return out
}

/** Broader scan (product API / nested shapes). */
export function deepCollectRouteBytes(payload: unknown): Record<string, number> {
  const acc: Record<string, number> = {}

  function walk(x: unknown, depth: number) {
    if (depth > 30 || x === null || x === undefined) return
    if (Array.isArray(x)) {
      x.forEach((e) => walk(e, depth + 1))
      return
    }
    if (typeof x !== 'object') return
    const o = x as Record<string, unknown>
    const model = o.model ?? o.tags ?? o.dimensions
    if (model !== undefined && model !== null) {
      const routeId = routeIdFromMetricModel(model)
      const val = o.val ?? o.value ?? o.sum ?? o.bytes ?? o.total ?? o.count
      const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
      if (routeId && Number.isFinite(n) && n >= 0) {
        acc[routeId] = (acc[routeId] ?? 0) + n
      }
    }
    for (const v of Object.values(o)) walk(v, depth + 1)
  }

  walk(payload, 0)
  return acc
}

/**
 * Last-resort walk: any object with a numeric measure plus tags/model/dimensions may encode route bytes.
 * Leaders vary a lot; this catches shapes `parseRouteOutBytesOnly` misses.
 */
function scanGlobalMetricTuples(payload: unknown): Record<string, number> {
  const out: Record<string, number> = {}

  function walk(x: unknown, depth: number) {
    if (depth > 48 || x === null || typeof x !== 'object') return

    if (Array.isArray(x)) {
      for (const row of x) {
        if (Array.isArray(row) && row.length >= 2) {
          addMetricRow(out, row[0], row[1])
        }
        walk(row, depth + 1)
      }
      return
    }

    const o = x as Record<string, unknown>
    const val =
      o.val ??
      o.value ??
      o.sum ??
      o.bytes ??
      o.total ??
      o.count ??
      o.datum ??
      o.last
    const n =
      typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN

    const modelCandidate =
      o.model ?? o.tags ?? o.dimensions ?? o.labels ?? o.metric ?? o.meta

    if (Number.isFinite(n) && n >= 0 && modelCandidate !== undefined) {
      addMetricRow(out, modelCandidate, n)
    }

    for (const v of Object.values(o)) {
      walk(v, depth + 1)
    }
  }

  walk(payload, 0)
  return out
}

/**
 * When metric keys don’t exactly match route ids from config (prefixes, casing), map keys onto hints.
 */
export function attachMetricKeysToRouteIds(
  merged: Record<string, number>,
  routeIds: string[],
): Record<string, number> {
  if (routeIds.length === 0 || Object.keys(merged).length === 0) return merged
  const out: Record<string, number> = { ...merged }
  const consumedKeys = new Set<string>()

  for (const rid of routeIds) {
    const r = rid.trim()
    if (!r) continue
    if (resolveVolumeForRoute(r, out) !== undefined) continue

    const suffix = r.includes(':') ? r.split(':').pop()!.trim() : r
    const rLower = r.toLowerCase()
    const sufLower = suffix.toLowerCase()

    let hit: string | undefined
    for (const k of Object.keys(merged)) {
      if (consumedKeys.has(k)) continue
      const kl = k.toLowerCase()
      if (kl === rLower || k === r) {
        hit = k
        break
      }
      if (kl.endsWith(`:${sufLower}`) || kl.endsWith(sufLower)) {
        hit = k
        break
      }
      if (sufLower.length >= 4 && kl.includes(sufLower)) {
        hit = k
        break
      }
    }

    if (hit !== undefined) {
      const v = merged[hit]
      if (Number.isFinite(v)) {
        out[r] = v
        consumedKeys.add(hit)
      }
    }
  }

  return out
}

/**
 * One probe of one candidate metrics path.
 *
 * This records *why* a path did not work. The previous version caught everything and returned
 * `null`, which made a 403, a 404 and a genuinely empty response indistinguishable — so the UI
 * could only say "no metrics available" and leave the user to guess which of the three it was.
 */
export type MetricsAttempt = {
  mepath: string
  method: 'GET' | 'POST'
  /** HTTP status, when one came back. Absent for a transport-level failure. */
  status?: number
  error?: string
  /** True when the response parsed into at least one usable metric series. */
  parsed: boolean
}

/**
 * Recover the HTTP status from criblClient's error text, which prefers the server's body over the
 * numeric status — a Cribl 403 arrives as the bare word `Forbidden`.
 *
 * Deliberately no "any three digits" fallback: the message embeds the request URL, so a Worker
 * Group named `500` would be read as HTTP 500 and the UI would confidently blame the wrong thing.
 * A bare number is only trusted in positions a status actually occupies.
 */
function statusFromError(message: string): number | undefined {
  const patterns = [
    /\bHTTP\s+(\d{3})\b/i,
    /\b(?:status|code)\s*[:=]?\s*(\d{3})\b/i,
    /^\s*(\d{3})\b/,
  ]
  for (const re of patterns) {
    const m = re.exec(message)
    if (m) {
      const n = Number(m[1])
      if (n >= 100 && n <= 599) return n
    }
  }
  if (/forbidden/i.test(message)) return 403
  if (/unauthor/i.test(message)) return 401
  if (/not found|cannot (get|post)/i.test(message)) return 404
  return undefined
}

async function tryJson(
  path: string,
  opts: CriblFetchOptions,
  method: 'GET' | 'POST',
  body?: unknown,
  attempts?: MetricsAttempt[],
): Promise<unknown | null> {
  try {
    const data = await criblFetchJson<unknown>(path, {
      ...opts,
      method,
      ...(body !== undefined ? { body } : {}),
    })
    attempts?.push({ mepath: path, method, status: 200, parsed: false })
    return data
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    attempts?.push({ mepath: path, method, status: statusFromError(msg), error: msg, parsed: false })
    return null
  }
}

/** Mark the most recent attempt as having yielded usable series. */
function markParsed(attempts: MetricsAttempt[] | undefined): void {
  const last = attempts?.[attempts.length - 1]
  if (last) last.parsed = true
}

/**
 * Turn the attempt log into one sentence a user can act on. The distinction that matters: Cribl
 * treats Monitoring as a separate permission from configuration, so a credential or session that
 * can read Sources and Destinations may still be refused the metrics endpoint.
 */
export function explainNoMetrics(attempts: MetricsAttempt[]): string {
  if (attempts.length === 0) return 'No throughput metrics endpoint was reached.'

  const statuses = attempts.map((a) => a.status)
  const denied = statuses.filter((s) => s === 401 || s === 403).length
  const missing = statuses.filter((s) => s === 404).length
  const ok = statuses.filter((s) => s === 200).length

  if (denied > 0 && denied === attempts.length) {
    return `every metrics endpoint returned ${statuses.includes(403) ? '403' : '401'}. In Cribl, Monitoring is a separate permission from configuration — a session that can read Sources and Destinations can still be refused metrics. Read Only on the Stream product is the minimum that includes Monitoring pages.`
  }
  if (ok > 0) {
    return 'the metrics endpoint responded, but no series matched this group\'s inputs, outputs or routes. Most often that means no data has flowed through this Worker Group yet.'
  }
  if (missing > 0 && missing === attempts.length) {
    return `none of the candidate metrics paths exist on this Leader (${attempts.map((a) => a.mepath).join(', ')}). This Cribl version may expose metrics elsewhere.`
  }
  const firstErr = attempts.find((a) => a.error)?.error
  return firstErr ? `the metrics request failed: ${firstErr}` : 'the metrics endpoint returned nothing usable.'
}

/**
 * Match metrics keys to route config ids (`default:r_id` vs `r_id`).
 */
export function resolveVolumeForRoute(
  routeId: string,
  volumes: Record<string, number>,
): number | undefined {
  if (!routeId.trim()) return undefined
  const rid = routeId.trim()
  const norm = (s: string) => s.trim().toLowerCase()
  const ridLower = norm(rid)
  if (volumes[rid] !== undefined) return volumes[rid]
  for (const [k, v] of Object.entries(volumes)) {
    if (norm(k) === ridLower) return v
  }
  const suffix = rid.includes(':') ? rid.split(':').pop()?.trim() || rid : rid
  const suffixLower = norm(suffix)
  for (const [k, v] of Object.entries(volumes)) {
    const kl = norm(k)
    if (kl === ridLower || kl.endsWith(`:${suffixLower}`) || kl.endsWith(suffixLower)) {
      return v
    }
  }
  return undefined
}

/**
 * Match metrics keys to configured Source / input ids (`splunk:S1` vs `S1`).
 */
export function resolveVolumeForInput(
  inputId: string,
  volumes: Record<string, number>,
): number | undefined {
  return resolveVolumeForRoute(inputId, volumes)
}

/**
 * Keep only route throughput keyed by ids from the Leader routing table (`routes/default`).
 * Drops stray metric series whose route labels are not configured rows.
 */
export function mapRouteMetricsOntoRouterTable(
  rawBytesByRouteId: Record<string, number>,
  routerRouteIds: string[],
): Record<string, number> {
  const out: Record<string, number> = {}
  for (const rid of routerRouteIds) {
    const v = resolveVolumeForRoute(rid, rawBytesByRouteId)
    if (v !== undefined) out[rid] = v
  }
  return out
}

export function filterInputMetricsByAllowedIds(
  bytesByInputId: Record<string, number>,
  eventsByInputId: Record<string, number>,
  allowedInputIds: string[],
): { bytesByInputId: Record<string, number>; eventsByInputId: Record<string, number> } {
  const b: Record<string, number> = {}
  const e: Record<string, number> = {}
  for (const id of allowedInputIds) {
    const bv = resolveVolumeForInput(id, bytesByInputId)
    const ev = resolveVolumeForInput(id, eventsByInputId)
    if (bv !== undefined) b[id] = bv
    if (ev !== undefined) e[id] = ev
  }
  return { bytesByInputId: b, eventsByInputId: e }
}

export function filterOutputMetricsByAllowedIds(
  bytesByOutputId: Record<string, number>,
  eventsByOutputId: Record<string, number>,
  allowedOutputIds: string[],
): { bytesByOutputId: Record<string, number>; eventsByOutputId: Record<string, number> } {
  const b: Record<string, number> = {}
  const e: Record<string, number> = {}
  for (const id of allowedOutputIds) {
    const bv = resolveVolumeForInput(id, bytesByOutputId)
    const ev = resolveVolumeForInput(id, eventsByOutputId)
    if (bv !== undefined) b[id] = bv
    if (ev !== undefined) e[id] = ev
  }
  return { bytesByOutputId: b, eventsByOutputId: e }
}

export function filterPipelineMetricsByAllowedIds(
  pipelineInEventsById: Record<string, number>,
  pipelineOutEventsById: Record<string, number>,
  allowedPipelineIds: string[],
): {
  pipelineInEventsById: Record<string, number>
  pipelineOutEventsById: Record<string, number>
} {
  const i: Record<string, number> = {}
  const o: Record<string, number> = {}
  for (const id of allowedPipelineIds) {
    const iv = resolveVolumeForInput(id, pipelineInEventsById)
    const ov = resolveVolumeForInput(id, pipelineOutEventsById)
    if (iv !== undefined) i[id] = iv
    if (ov !== undefined) o[id] = ov
  }
  return { pipelineInEventsById: i, pipelineOutEventsById: o }
}

/** Narrow fetched metrics to match the configured default routing table and its implied inputs/outputs/pipelines. */
export function scopeMonitoringPackToRouterTable(
  pack: MonitoringMetricsPack,
  routerRouteIds: string[],
  opts?: {
    routeRules?: Record<string, unknown>[]
    sources?: Record<string, unknown>[]
  },
): MonitoringMetricsPack {
  const bytesByRouteId = mapRouteMetricsOntoRouterTable(pack.bytesByRouteId, routerRouteIds)

  let bytesByInputId = pack.bytesByInputId
  let eventsByInputId = pack.eventsByInputId
  let bytesByOutputId = pack.bytesByOutputId
  let eventsByOutputId = pack.eventsByOutputId
  let pipelineInEventsById = pack.pipelineInEventsById
  let pipelineOutEventsById = pack.pipelineOutEventsById

  if (opts?.routeRules && opts.sources && opts.routeRules.length > 0) {
    const inputIds = collectInputIdsReferencedByRoutes(opts.routeRules, opts.sources)
    if (inputIds.length > 0) {
      const filtered = filterInputMetricsByAllowedIds(bytesByInputId, eventsByInputId, inputIds)
      bytesByInputId = filtered.bytesByInputId
      eventsByInputId = filtered.eventsByInputId
    }
  }

  if (opts?.routeRules && opts.routeRules.length > 0) {
    const outputIds = collectOutputIdsReferencedByRoutes(opts.routeRules)
    if (outputIds.length > 0) {
      const fo = filterOutputMetricsByAllowedIds(bytesByOutputId, eventsByOutputId, outputIds)
      bytesByOutputId = fo.bytesByOutputId
      eventsByOutputId = fo.eventsByOutputId
    }
    const plIds = collectPipelineIdsReferencedByRoutes(opts.routeRules)
    if (plIds.length > 0) {
      const fp = filterPipelineMetricsByAllowedIds(
        pipelineInEventsById,
        pipelineOutEventsById,
        plIds,
      )
      pipelineInEventsById = fp.pipelineInEventsById
      pipelineOutEventsById = fp.pipelineOutEventsById
    }
  }

  return {
    ...pack,
    bytesByRouteId,
    bytesByInputId,
    eventsByInputId,
    bytesByOutputId,
    eventsByOutputId,
    pipelineInEventsById,
    pipelineOutEventsById,
  }
}

/** Source id from internal metric model (`model.input`, `#input`, dimensions). */
export function inputIdFromMetricModel(model: unknown): string {
  if (typeof model === 'string') return model.trim()
  if (!model || typeof model !== 'object') return ''
  const m = model as Record<string, unknown>
  if (typeof m.input === 'string') return m.input
  const hashIn = m['#input']
  if (typeof hashIn === 'string') return hashIn
  let id = pickString(m, ['input', 'inputId', 'id', 'name'])
  if (id) return id
  for (const nestKey of ['dimensions', 'labels', 'tags']) {
    const nest = m[nestKey]
    if (nest && typeof nest === 'object') {
      id = pickString(nest as Record<string, unknown>, ['input', '#input', 'inputId', 'id'])
      if (id) return id
    }
  }
  return ''
}

/** Destination id from internal metric model (`model.output`, `#output`, dimensions). */
export function outputIdFromMetricModel(model: unknown): string {
  if (typeof model === 'string') return model.trim()
  if (!model || typeof model !== 'object') return ''
  const m = model as Record<string, unknown>
  if (typeof m.output === 'string') return m.output
  const ho = m['#output']
  if (typeof ho === 'string') return ho
  let id = pickString(m, ['output', 'outputId', 'destination', 'dest', 'id', 'name'])
  if (id) return id
  for (const nestKey of ['dimensions', 'labels', 'tags']) {
    const nest = m[nestKey]
    if (nest && typeof nest === 'object') {
      id = pickString(nest as Record<string, unknown>, ['output', '#output', 'outputId', 'id'])
      if (id) return id
    }
  }
  return ''
}

/** Pipeline id from metric model (`pipeline`, `#pipeline`, …). */
export function pipelineIdFromMetricModel(model: unknown): string {
  if (typeof model === 'string') return model.trim()
  if (!model || typeof model !== 'object') return ''
  const m = model as Record<string, unknown>
  if (typeof m.pipeline === 'string') return m.pipeline
  const hp = m['#pipeline']
  if (typeof hp === 'string') return hp
  let id = pickString(m, ['pipeline', 'pipelineId', 'pipe', 'id', 'name'])
  if (id) return id
  for (const nestKey of ['dimensions', 'labels', 'tags']) {
    const nest = m[nestKey]
    if (nest && typeof nest === 'object') {
      id = pickString(nest as Record<string, unknown>, ['pipeline', '#pipeline', 'pipelineId', 'id'])
      if (id) return id
    }
  }
  return ''
}

function addSourceMetricRow(
  bytesOut: Record<string, number>,
  eventsOut: Record<string, number>,
  model: unknown,
  val: unknown,
  kind: 'bytes' | 'events',
): void {
  const inputId = inputIdFromMetricModel(model)
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
  if (!inputId || !Number.isFinite(n) || n < 0) return
  if (kind === 'bytes') bytesOut[inputId] = (bytesOut[inputId] ?? 0) + n
  else eventsOut[inputId] = (eventsOut[inputId] ?? 0) + n
}

function addDestinationMetricRow(
  bytesOut: Record<string, number>,
  eventsOut: Record<string, number>,
  model: unknown,
  val: unknown,
  kind: 'bytes' | 'events',
): void {
  const outputId = outputIdFromMetricModel(model)
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
  if (!outputId || !Number.isFinite(n) || n < 0) return
  if (kind === 'bytes') bytesOut[outputId] = (bytesOut[outputId] ?? 0) + n
  else eventsOut[outputId] = (eventsOut[outputId] ?? 0) + n
}

function addPipelineEventRow(
  inOut: Record<string, number>,
  model: unknown,
  val: unknown,
): void {
  const pipelineId = pipelineIdFromMetricModel(model)
  const n = typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
  if (!pipelineId || !Number.isFinite(n) || n < 0) return
  inOut[pipelineId] = (inOut[pipelineId] ?? 0) + n
}

/** `total.in_bytes`, `source.in_bytes`, `total.in_events`, `source.in_events` (Monitoring → Data → Sources). */
export function parseSourceThroughputPayload(payload: unknown): {
  bytesByInputId: Record<string, number>
  eventsByInputId: Record<string, number>
} {
  const bytesByInputId: Record<string, number> = {}
  const eventsByInputId: Record<string, number> = {}

  function consumeArray(arr: unknown, kind: 'bytes' | 'events') {
    if (!Array.isArray(arr)) return
    for (const row of arr) {
      if (Array.isArray(row) && row.length >= 2) {
        addSourceMetricRow(bytesByInputId, eventsByInputId, row[0], row[1], kind)
        continue
      }
      if (typeof row === 'object' && row !== null) {
        const r = row as Record<string, unknown>
        const model = r.model ?? r.tags ?? r.dimensions ?? r.labels
        const val = r.val ?? r.value ?? r.bytes ?? r.sum ?? r.last
        addSourceMetricRow(bytesByInputId, eventsByInputId, model, val, kind)
      }
    }
  }

  function walk(x: unknown, depth: number) {
    if (depth > 30 || x === null || typeof x !== 'object') return
    if (Array.isArray(x)) {
      for (const e of x) walk(e, depth + 1)
      return
    }
    const o = x as Record<string, unknown>
    for (const [key, val] of Object.entries(o)) {
      const lk = key.toLowerCase()
      if (
        lk === 'total.in_bytes' ||
        lk.endsWith('.total.in_bytes') ||
        lk === 'source.in_bytes' ||
        lk.endsWith('.source.in_bytes')
      ) {
        consumeArray(val, 'bytes')
      } else if (
        lk === 'total.in_events' ||
        lk.endsWith('.total.in_events') ||
        lk === 'source.in_events' ||
        lk.endsWith('.source.in_events')
      ) {
        consumeArray(val, 'events')
      }
    }
    for (const v of Object.values(o)) walk(v, depth + 1)
  }

  walk(payload, 0)
  return { bytesByInputId, eventsByInputId }
}

/** `total.out_bytes` / `total.out_events` per destination (`#output=` — Monitoring → Data → Destinations family). */
export function parseDestinationThroughputPayload(payload: unknown): {
  bytesByOutputId: Record<string, number>
  eventsByOutputId: Record<string, number>
} {
  const bytesByOutputId: Record<string, number> = {}
  const eventsByOutputId: Record<string, number> = {}

  function consumeArray(arr: unknown, kind: 'bytes' | 'events') {
    if (!Array.isArray(arr)) return
    for (const row of arr) {
      if (Array.isArray(row) && row.length >= 2) {
        addDestinationMetricRow(bytesByOutputId, eventsByOutputId, row[0], row[1], kind)
        continue
      }
      if (typeof row === 'object' && row !== null) {
        const r = row as Record<string, unknown>
        const model = r.model ?? r.tags ?? r.dimensions ?? r.labels
        const val = r.val ?? r.value ?? r.bytes ?? r.sum ?? r.last
        addDestinationMetricRow(bytesByOutputId, eventsByOutputId, model, val, kind)
      }
    }
  }

  function walk(x: unknown, depth: number) {
    if (depth > 30 || x === null || typeof x !== 'object') return
    if (Array.isArray(x)) {
      for (const e of x) walk(e, depth + 1)
      return
    }
    const o = x as Record<string, unknown>
    for (const [key, val] of Object.entries(o)) {
      const lk = key.toLowerCase()
      if (lk === 'total.out_bytes' || lk.endsWith('.total.out_bytes')) {
        consumeArray(val, 'bytes')
      } else if (lk === 'total.out_events' || lk.endsWith('.total.out_events')) {
        consumeArray(val, 'events')
      }
    }
    for (const v of Object.values(o)) walk(v, depth + 1)
  }

  walk(payload, 0)
  return { bytesByOutputId, eventsByOutputId }
}

/** `pipe.in_events` / `pipe.out_events` per pipeline (Cribl internal metrics). */
export function parsePipelineThroughputPayload(payload: unknown): {
  pipelineInEventsById: Record<string, number>
  pipelineOutEventsById: Record<string, number>
} {
  const pipelineInEventsById: Record<string, number> = {}
  const pipelineOutEventsById: Record<string, number> = {}

  function consumeArray(arr: unknown, dir: 'in' | 'out') {
    if (!Array.isArray(arr)) return
    const target = dir === 'in' ? pipelineInEventsById : pipelineOutEventsById
    for (const row of arr) {
      if (Array.isArray(row) && row.length >= 2) {
        addPipelineEventRow(target, row[0], row[1])
        continue
      }
      if (typeof row === 'object' && row !== null) {
        const r = row as Record<string, unknown>
        const model = r.model ?? r.tags ?? r.dimensions ?? r.labels
        const val = r.val ?? r.value ?? r.sum ?? r.last
        addPipelineEventRow(target, model, val)
      }
    }
  }

  function walk(x: unknown, depth: number) {
    if (depth > 30 || x === null || typeof x !== 'object') return
    if (Array.isArray(x)) {
      for (const e of x) walk(e, depth + 1)
      return
    }
    const o = x as Record<string, unknown>
    for (const [key, val] of Object.entries(o)) {
      const lk = key.toLowerCase()
      if (lk === 'pipe.in_events' || lk.endsWith('.pipe.in_events')) {
        consumeArray(val, 'in')
      } else if (lk === 'pipe.out_events' || lk.endsWith('.pipe.out_events')) {
        consumeArray(val, 'out')
      }
    }
    for (const v of Object.values(o)) walk(v, depth + 1)
  }

  walk(payload, 0)
  return { pipelineInEventsById, pipelineOutEventsById }
}

function scanGlobalSourceTuples(payload: unknown): {
  bytes: Record<string, number>
  events: Record<string, number>
} {
  const bytes: Record<string, number> = {}
  const events: Record<string, number> = {}

  function walk(x: unknown, depth: number, pathSegs: string[]) {
    if (depth > 52 || x === null || typeof x !== 'object') return
    const path = pathSegs.join('.').toLowerCase()

    if (Array.isArray(x)) {
      for (const row of x) {
        if (Array.isArray(row) && row.length >= 2) {
          const n =
            typeof row[1] === 'number'
              ? row[1]
              : typeof row[1] === 'string'
                ? Number(row[1])
                : NaN
          const inputId = inputIdFromMetricModel(row[0])
          if (inputId && Number.isFinite(n) && n >= 0) {
            if (path.includes('in_events')) events[inputId] = (events[inputId] ?? 0) + n
            else if (path.includes('in_bytes')) bytes[inputId] = (bytes[inputId] ?? 0) + n
          }
        }
        walk(row, depth + 1, pathSegs)
      }
      return
    }

    const o = x as Record<string, unknown>
    const val =
      o.val ??
      o.value ??
      o.sum ??
      o.bytes ??
      o.total ??
      o.count ??
      o.datum ??
      o.last
    const n =
      typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
    const modelCandidate =
      o.model ?? o.tags ?? o.dimensions ?? o.labels ?? o.metric ?? o.meta

    if (Number.isFinite(n) && n >= 0 && modelCandidate !== undefined) {
      const inputId = inputIdFromMetricModel(modelCandidate)
      if (inputId) {
        if (path.includes('in_events')) events[inputId] = (events[inputId] ?? 0) + n
        else if (path.includes('in_bytes')) bytes[inputId] = (bytes[inputId] ?? 0) + n
      }
    }

    for (const [k, v] of Object.entries(o)) {
      walk(v, depth + 1, [...pathSegs, k])
    }
  }

  walk(payload, 0, [])
  return { bytes, events }
}

function scanGlobalDestinationTuples(payload: unknown): {
  bytes: Record<string, number>
  events: Record<string, number>
} {
  const bytes: Record<string, number> = {}
  const events: Record<string, number> = {}

  function walk(x: unknown, depth: number, pathSegs: string[]) {
    if (depth > 52 || x === null || typeof x !== 'object') return
    const path = pathSegs.join('.').toLowerCase()

    if (Array.isArray(x)) {
      for (const row of x) {
        if (Array.isArray(row) && row.length >= 2) {
          const n =
            typeof row[1] === 'number'
              ? row[1]
              : typeof row[1] === 'string'
                ? Number(row[1])
                : NaN
          const outputId = outputIdFromMetricModel(row[0])
          if (outputId && Number.isFinite(n) && n >= 0) {
            if (path.includes('total.out_events')) events[outputId] = (events[outputId] ?? 0) + n
            else if (path.includes('total.out_bytes')) bytes[outputId] = (bytes[outputId] ?? 0) + n
          }
        }
        walk(row, depth + 1, pathSegs)
      }
      return
    }

    const o = x as Record<string, unknown>
    const val =
      o.val ??
      o.value ??
      o.sum ??
      o.bytes ??
      o.total ??
      o.count ??
      o.datum ??
      o.last
    const n =
      typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
    const modelCandidate =
      o.model ?? o.tags ?? o.dimensions ?? o.labels ?? o.metric ?? o.meta

    if (Number.isFinite(n) && n >= 0 && modelCandidate !== undefined) {
      const outputId = outputIdFromMetricModel(modelCandidate)
      if (outputId) {
        if (path.includes('total.out_events')) events[outputId] = (events[outputId] ?? 0) + n
        else if (path.includes('total.out_bytes')) bytes[outputId] = (bytes[outputId] ?? 0) + n
      }
    }

    for (const [k, v] of Object.entries(o)) {
      walk(v, depth + 1, [...pathSegs, k])
    }
  }

  walk(payload, 0, [])
  return { bytes, events }
}

function scanGlobalPipelineTuples(payload: unknown): {
  inEvents: Record<string, number>
  outEvents: Record<string, number>
} {
  const inEvents: Record<string, number> = {}
  const outEvents: Record<string, number> = {}

  function walk(x: unknown, depth: number, pathSegs: string[]) {
    if (depth > 52 || x === null || typeof x !== 'object') return
    const path = pathSegs.join('.').toLowerCase()

    if (Array.isArray(x)) {
      for (const row of x) {
        if (Array.isArray(row) && row.length >= 2) {
          const n =
            typeof row[1] === 'number'
              ? row[1]
              : typeof row[1] === 'string'
                ? Number(row[1])
                : NaN
          const pipelineId = pipelineIdFromMetricModel(row[0])
          if (pipelineId && Number.isFinite(n) && n >= 0) {
            if (path.includes('pipe.in_events')) inEvents[pipelineId] = (inEvents[pipelineId] ?? 0) + n
            else if (path.includes('pipe.out_events'))
              outEvents[pipelineId] = (outEvents[pipelineId] ?? 0) + n
          }
        }
        walk(row, depth + 1, pathSegs)
      }
      return
    }

    const o = x as Record<string, unknown>
    const val =
      o.val ??
      o.value ??
      o.sum ??
      o.bytes ??
      o.total ??
      o.count ??
      o.datum ??
      o.last
    const n =
      typeof val === 'number' ? val : typeof val === 'string' ? Number(val) : NaN
    const modelCandidate =
      o.model ?? o.tags ?? o.dimensions ?? o.labels ?? o.metric ?? o.meta

    if (Number.isFinite(n) && n >= 0 && modelCandidate !== undefined) {
      const pipelineId = pipelineIdFromMetricModel(modelCandidate)
      if (pipelineId) {
        if (path.includes('pipe.in_events')) inEvents[pipelineId] = (inEvents[pipelineId] ?? 0) + n
        else if (path.includes('pipe.out_events'))
          outEvents[pipelineId] = (outEvents[pipelineId] ?? 0) + n
      }
    }

    for (const [k, v] of Object.entries(o)) {
      walk(v, depth + 1, [...pathSegs, k])
    }
  }

  walk(payload, 0, [])
  return { inEvents, outEvents }
}

export function attachMetricKeysToInputIds(
  merged: Record<string, number>,
  inputIds: string[],
): Record<string, number> {
  return attachMetricKeysToRouteIds(merged, inputIds)
}

function mergeMonitoringFromPayload(
  data: unknown,
  routeHints: string[],
  inputHints: string[],
  outputHints: string[],
  pipelineHints: string[],
): MonitoringMetricsPack | null {
  const rh = routeHints.filter(Boolean)
  const ih = inputHints.filter(Boolean)
  const oh = outputHints.filter(Boolean)
  const ph = pipelineHints.filter(Boolean)

  function finalizeRoutes(merged: Record<string, number>): Record<string, number> {
    return rh.length > 0 ? attachMetricKeysToRouteIds(merged, rh) : merged
  }

  function finalizeInputs(merged: Record<string, number>): Record<string, number> {
    return ih.length > 0 ? attachMetricKeysToInputIds(merged, ih) : merged
  }

  function finalizeOutputs(merged: Record<string, number>): Record<string, number> {
    return oh.length > 0 ? attachMetricKeysToRouteIds(merged, oh) : merged
  }

  function finalizePipelines(merged: Record<string, number>): Record<string, number> {
    return ph.length > 0 ? attachMetricKeysToRouteIds(merged, ph) : merged
  }

  const routes = finalizeRoutes(
    mergeBytes(
      parseRouteOutBytesOnly(data),
      deepCollectRouteBytes(data),
      scanGlobalMetricTuples(data),
    ),
  )

  const srcP = parseSourceThroughputPayload(data)
  const srcS = scanGlobalSourceTuples(data)
  const bytesByInputId = finalizeInputs(mergeBytes(srcP.bytesByInputId, srcS.bytes))
  const eventsByInputId = finalizeInputs(mergeBytes(srcP.eventsByInputId, srcS.events))

  const destP = parseDestinationThroughputPayload(data)
  const destS = scanGlobalDestinationTuples(data)
  const bytesByOutputId = finalizeOutputs(mergeBytes(destP.bytesByOutputId, destS.bytes))
  const eventsByOutputId = finalizeOutputs(mergeBytes(destP.eventsByOutputId, destS.events))

  const pipeP = parsePipelineThroughputPayload(data)
  const pipeS = scanGlobalPipelineTuples(data)
  const pipelineInEventsById = finalizePipelines(
    mergeBytes(pipeP.pipelineInEventsById, pipeS.inEvents),
  )
  const pipelineOutEventsById = finalizePipelines(
    mergeBytes(pipeP.pipelineOutEventsById, pipeS.outEvents),
  )

  if (
    Object.keys(routes).length === 0 &&
    Object.keys(bytesByInputId).length === 0 &&
    Object.keys(bytesByOutputId).length === 0 &&
    Object.keys(pipelineInEventsById).length === 0 &&
    Object.keys(pipelineOutEventsById).length === 0
  ) {
    return null
  }

  return {
    bytesByRouteId: routes,
    bytesByInputId,
    eventsByInputId,
    bytesByOutputId,
    eventsByOutputId,
    pipelineInEventsById,
    pipelineOutEventsById,
    source: 'systemMetrics',
    detail:
      'Worker Group internal metrics: routes, sources (total.in_bytes / source.in_bytes), destinations (total.out_bytes), pipelines (pipe.in_events / pipe.out_events).',
  }
}

function mergeRollupFromPayload(
  data: unknown,
  routeHints: string[],
  inputHints: string[],
  outputHints: string[],
  pipelineHints: string[],
): MonitoringMetricsPack | null {
  const rh = routeHints.filter(Boolean)
  const ih = inputHints.filter(Boolean)
  const oh = outputHints.filter(Boolean)
  const ph = pipelineHints.filter(Boolean)

  function finalizeRoutes(merged: Record<string, number>): Record<string, number> {
    return rh.length > 0 ? attachMetricKeysToRouteIds(merged, rh) : merged
  }

  function finalizeInputs(merged: Record<string, number>): Record<string, number> {
    return ih.length > 0 ? attachMetricKeysToInputIds(merged, ih) : merged
  }

  function finalizeOutputs(merged: Record<string, number>): Record<string, number> {
    return oh.length > 0 ? attachMetricKeysToRouteIds(merged, oh) : merged
  }

  function finalizePipelines(merged: Record<string, number>): Record<string, number> {
    return ph.length > 0 ? attachMetricKeysToRouteIds(merged, ph) : merged
  }

  const routes = finalizeRoutes(
    mergeBytes(
      parseRouteOutBytesOnly(data),
      deepCollectRouteBytes(data),
      scanGlobalMetricTuples(data),
    ),
  )
  const srcP = parseSourceThroughputPayload(data)
  const srcS = scanGlobalSourceTuples(data)
  const bytesByInputId = finalizeInputs(mergeBytes(srcP.bytesByInputId, srcS.bytes))
  const eventsByInputId = finalizeInputs(mergeBytes(srcP.eventsByInputId, srcS.events))

  const destP = parseDestinationThroughputPayload(data)
  const destS = scanGlobalDestinationTuples(data)
  const bytesByOutputId = finalizeOutputs(mergeBytes(destP.bytesByOutputId, destS.bytes))
  const eventsByOutputId = finalizeOutputs(mergeBytes(destP.eventsByOutputId, destS.events))

  const pipeP = parsePipelineThroughputPayload(data)
  const pipeS = scanGlobalPipelineTuples(data)
  const pipelineInEventsById = finalizePipelines(
    mergeBytes(pipeP.pipelineInEventsById, pipeS.inEvents),
  )
  const pipelineOutEventsById = finalizePipelines(
    mergeBytes(pipeP.pipelineOutEventsById, pipeS.outEvents),
  )

  if (
    Object.keys(routes).length === 0 &&
    Object.keys(bytesByInputId).length === 0 &&
    Object.keys(bytesByOutputId).length === 0 &&
    Object.keys(pipelineInEventsById).length === 0 &&
    Object.keys(pipelineOutEventsById).length === 0
  ) {
    return null
  }

  return {
    bytesByRouteId: routes,
    bytesByInputId,
    eventsByInputId,
    bytesByOutputId,
    eventsByOutputId,
    pipelineInEventsById,
    pipelineOutEventsById,
    source: 'rollup24h',
    detail: 'Rollup / product metrics response',
  }
}

/**
 * Worker Group throughput: internal metrics for routes, sources (bytes in), destinations (bytes out),
 * pipelines (events in/out — byte-level pipe metrics are not in Cribl’s basic metric set).
 */
export async function fetchMonitoringMetricsPack(
  group: string,
  opts: CriblFetchOptions,
  routeIdHints?: string[],
  inputIdHints?: string[],
  outputIdHints?: string[],
  pipelineIdHints?: string[],
): Promise<MonitoringMetricsPack> {
  const g = encodeURIComponent(group)
  const routeHints = routeIdHints?.filter(Boolean) ?? []
  const inputHints = inputIdHints?.filter(Boolean) ?? []
  const outputHints = outputIdHints?.filter(Boolean) ?? []
  const pipelineHints = pipelineIdHints?.filter(Boolean) ?? []

  const systemPaths = [
    `/m/${g}/system/metrics`,
    `/m/${g}/system/metrics/stream`,
    `/m/${g}/metrics`,
  ]

  const attempts: MetricsAttempt[] = []

  for (const path of systemPaths) {
    const data = await tryJson(path, opts, 'GET', undefined, attempts)
    if (!data) continue
    const pack = mergeMonitoringFromPayload(data, routeHints, inputHints, outputHints, pipelineHints)
    if (pack) {
      markParsed(attempts)
      return { ...pack, detail: `${pack.detail} (${path})`, attempts }
    }
  }

  const { earliest, latest } = {
    earliest: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    latest: new Date().toISOString(),
  }

  const postBodies: unknown[] = [
    {
      earliest: '-24h',
      latest: 'now',
      metrics: [
        'route.out_bytes',
        'total.in_bytes',
        'source.in_bytes',
        'total.out_bytes',
        'pipe.in_events',
        'pipe.out_events',
      ],
      dimensions: ['route', 'input', 'output', 'pipeline'],
      aggregation: 'sum',
    },
    {
      spec: {
        product: 'stream',
        metric: 'route.out_bytes',
        time: { earliest: '-24h', latest: 'now' },
        groupBy: ['route'],
      },
    },
    {
      query: {
        metric: 'route.out_bytes',
        earliest,
        latest,
        rollup: 'sum',
        by: 'route',
      },
    },
  ]

  const getPaths = [
    `/m/${g}/product/metrics?earliest=-24h&latest=now&metric=route.out_bytes`,
    `/m/${g}/product/stream/metrics?earliest=-24h&latest=now&metric=route.out_bytes`,
    `/m/${g}/metrics/routes?window=24h`,
    `/m/${g}/monitoring/routes/metrics?earliest=-24h&latest=now`,
  ]

  const postPaths = [
    `/m/${g}/product/metrics/query`,
    `/m/${g}/product/stream/metrics/query`,
    `/m/${g}/product/metrics/search`,
    `/m/${g}/sp4/metrics/query`,
  ]

  for (const path of postPaths) {
    for (const body of postBodies) {
      const data = await tryJson(path, opts, 'POST', body, attempts)
      if (!data) continue
      const pack = mergeRollupFromPayload(data, routeHints, inputHints, outputHints, pipelineHints)
      if (pack) {
        markParsed(attempts)
        return { ...pack, detail: `${pack.detail} (${path})`, attempts }
      }
    }
  }

  for (const path of getPaths) {
    const data = await tryJson(path, opts, 'GET', undefined, attempts)
    if (!data) continue
    const pack = mergeRollupFromPayload(data, routeHints, inputHints, outputHints, pipelineHints)
    if (pack) {
      markParsed(attempts)
      return { ...pack, detail: `${pack.detail} (${path})`, attempts }
    }
  }

  return {
    bytesByRouteId: {},
    bytesByInputId: {},
    eventsByInputId: {},
    bytesByOutputId: {},
    eventsByOutputId: {},
    pipelineInEventsById: {},
    pipelineOutEventsById: {},
    source: 'none',
    detail: undefined,
    attempts,
  }
}

export function formatGiB(bytes: number): string {
  if (!Number.isFinite(bytes)) return '—'
  if (bytes === 0) return '0 B'
  if (bytes < 0) return '—'
  const gib = bytes / 1024 ** 3
  if (gib >= 0.01) return `${gib.toFixed(2)} GiB`
  const mb = bytes / 1024 ** 2
  return `${mb.toFixed(1)} MiB`
}
