import { getCriblAuthToken } from './criblRuntime'
import { joinApiPath } from './normalizeBase'
import { squeezeHtmlErrorToText } from '../utils/formatHttpError'

function parseProxyErrorBody(text: string): string {
  try {
    const j = JSON.parse(text) as { error?: string }
    if (j.error) return j.error
  } catch {
    /* keep raw */
  }
  return text?.slice(0, 800) || ''
}

export type CriblAuth = {
  apiBaseUrl: string
}

export type CriblFetchOptions = CriblAuth & {
  method?: string
  body?: unknown
}

/**
 * The only credential this App ever holds is the token the platform injects onto `window`.
 *
 * There is deliberately no OAuth client-credentials path: an App Platform App runs in the viewer's
 * browser, so a client secret entered here would be a secret in a browser. In local `npm run dev`
 * the Vite proxy forwards to a Leader that is already authenticated, and the request simply goes
 * out without an Authorization header.
 */
async function resolveBearer(_opts: CriblAuth): Promise<string | undefined> {
  return getCriblAuthToken() || undefined
}

function authHeaders(token: string | undefined, base: Record<string, string>): Record<string, string> {
  if (token) return { ...base, Authorization: `Bearer ${token}` }
  return base
}

/** Relative `/api/v1` uses Vite proxy (dev) or Cribl platform fetch (hosted). */
function usesRelativeApi(apiBaseUrl: string): boolean {
  return apiBaseUrl.startsWith('/')
}

async function criblFetchRaw(
  url: string,
  opts: CriblFetchOptions,
  headers: Record<string, string>,
  body?: string,
): Promise<Response> {
  const token = await resolveBearer(opts)
  const withAuth = authHeaders(token, headers)

  if (import.meta.env.DEV && !usesRelativeApi(opts.apiBaseUrl)) {
    let r: Response
    try {
      r = await fetch('/__cribl_proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          method: opts.method || 'GET',
          headers: withAuth,
          ...(body !== undefined ? { upstreamBody: body } : {}),
        }),
      })
    } catch (e) {
      const hint = e instanceof Error ? e.message : String(e)
      throw new Error(
        `Dev proxy request failed (is \`npm run dev\` running?). ${hint} · Target: ${url}`,
      )
    }
    return r
  }

  const init: RequestInit = {
    method: opts.method || 'GET',
    headers: withAuth,
  }
  if (body !== undefined) init.body = body
  return fetch(url, init)
}

/**
 * The Cribl API answers an under-permissioned request with `403` and a bare `Forbidden` body, and
 * a bad credential with `401`. On its own "Forbidden · /api/v1/m/default/system/inputs" reads like
 * the endpoint is wrong or the group does not exist, when the actual cause is the credential's
 * roles — so name it. Cribl's own API reference draws the same distinction: 403 is
 * "permissions are insufficient to access the requested resource", 401 is "credentials are
 * missing or invalid".
 */
export function authHintForStatus(status: number): string {
  if (status === 403) {
    return 'The credential authenticated but is not permitted to read this. In Cribl.Cloud, an API Credential needs a role on the Stream product — Read Only is enough for this App — plus a role on Search for the throughput history. Product-level "User" alone grants no Worker Group access.'
  }
  if (status === 401) {
    return 'The credential was rejected. Check the client id and secret, or whether the token expired.'
  }
  return ''
}

async function readOkText(r: Response, url: string): Promise<string> {
  const text = await r.text()
  if (!r.ok) {
    const raw = parseProxyErrorBody(text) || text || ''
    const msg = squeezeHtmlErrorToText(raw)
    const base = msg || `HTTP ${r.status}`
    const located = base.includes(url) ? base : `${base} · ${url}`
    const hint = authHintForStatus(r.status)
    throw new Error(hint ? `${located} — ${hint}` : located)
  }
  return text
}

export async function criblFetchJson<T = unknown>(
  path: string,
  opts: CriblFetchOptions,
): Promise<T> {
  const url = joinApiPath(opts.apiBaseUrl, path)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  const upstreamBody = opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  const r = await criblFetchRaw(url, opts, headers, upstreamBody)
  const text = await readOkText(r, url)
  if (!text) return {} as T
  return JSON.parse(text) as T
}

export async function criblFetchText(path: string, opts: CriblFetchOptions): Promise<string> {
  const url = joinApiPath(opts.apiBaseUrl, path)
  const headers: Record<string, string> = {
    Accept: 'application/x-ndjson, application/json;q=0.9, */*;q=0.8',
  }
  const r = await criblFetchRaw(url, opts, headers)
  return readOkText(r, url)
}

export function extractItems<T>(payload: unknown): T[] {
  if (payload === null || payload === undefined) return []
  if (Array.isArray(payload)) return payload as T[]
  if (typeof payload !== 'object') return []
  const o = payload as Record<string, unknown>
  const items = o.items
  if (Array.isArray(items)) return items as T[]
  for (const key of ['data', 'results', 'events', 'records']) {
    const v = o[key]
    if (Array.isArray(v)) return v as T[]
  }
  return []
}
