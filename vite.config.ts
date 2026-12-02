import { readFileSync } from 'node:fs'
import dns from 'node:dns'
import type { IncomingMessage } from 'node:http'
/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first')
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

type ConnectLike = {
  use: (
    path: string,
    handler: (
      req: IncomingMessage,
      res: import('http').ServerResponse,
      next: (err?: unknown) => void,
    ) => void,
  ) => void
}

/* ------------------------------------------------------------------------- *
 * Local-dev authentication
 *
 * Cribl.Cloud issues a long-lived Client ID + Secret; the bearer token the API
 * actually wants is derived from them and expires (`expires_in`, typically one
 * hour). Pasting a token into a settings file therefore stops working within the
 * hour, so the dev server mints and refreshes one instead.
 *
 * All of this is Node-side and dev-only. None of these variables is `VITE_`-
 * prefixed, so Vite never exposes them to client code and they cannot be inlined
 * into a build — see the comment on the `/api` proxy below. Installed in Cribl,
 * none of it runs: the platform injects `window.CRIBL_AUTH_TOKEN`.
 * ------------------------------------------------------------------------- */

const DEFAULT_OAUTH_TOKEN_URL = 'https://login.cribl.cloud/oauth/token'
const DEFAULT_OAUTH_AUDIENCE = 'https://api.cribl.cloud'

/** Refresh this far before expiry so an in-flight request never carries a dead token. */
const TOKEN_SAFETY_MARGIN_MS = 60_000

type TokenCache = { token: string; expiresAtMs: number; cacheKey: string }
let tokenCache: TokenCache | null = null
/** One in-flight exchange shared by all callers: a page load fires ~8 parallel /api requests. */
let tokenInFlight: Promise<string> | null = null
let authWarned = ''

async function exchangeClientCredentials(
  clientId: string,
  clientSecret: string,
  tokenUrl: string,
  audience: string,
): Promise<string> {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    audience,
  })
  const r = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  })
  const text = await r.text()
  if (!r.ok) {
    /* The body can echo the request; truncate and never include the secret itself. */
    throw new Error(`OAuth HTTP ${r.status}: ${text.slice(0, 300)}`)
  }
  const parsed = JSON.parse(text) as { access_token?: string; expires_in?: number }
  if (!parsed.access_token) throw new Error('OAuth response did not include access_token')
  const expiresInSec = typeof parsed.expires_in === 'number' ? parsed.expires_in : 3600
  tokenCache = {
    token: parsed.access_token,
    expiresAtMs: Date.now() + expiresInSec * 1000,
    cacheKey: `${tokenUrl}\0${audience}\0${clientId}`,
  }
  return parsed.access_token
}

/**
 * Resolve a bearer token for the dev proxy, or '' when nothing is configured.
 *
 * `CRIBL_DEV_TOKEN` wins when set — that is the escape hatch for an on-prem Leader or any
 * long-lived token, where there is no exchange to perform.
 */
async function resolveDevToken(): Promise<string> {
  const staticToken = process.env.CRIBL_DEV_TOKEN?.trim()
  if (staticToken) return staticToken

  const clientId = process.env.CRIBL_CLIENT_ID?.trim()
  const clientSecret = process.env.CRIBL_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) return ''

  const tokenUrl = process.env.CRIBL_OAUTH_TOKEN_URL?.trim() || DEFAULT_OAUTH_TOKEN_URL
  const audience = process.env.CRIBL_OAUTH_AUDIENCE?.trim() || DEFAULT_OAUTH_AUDIENCE
  const cacheKey = `${tokenUrl}\0${audience}\0${clientId}`

  if (
    tokenCache &&
    tokenCache.cacheKey === cacheKey &&
    tokenCache.expiresAtMs > Date.now() + TOKEN_SAFETY_MARGIN_MS
  ) {
    return tokenCache.token
  }

  if (!tokenInFlight) {
    tokenInFlight = exchangeClientCredentials(clientId, clientSecret, tokenUrl, audience).finally(
      () => {
        tokenInFlight = null
      },
    )
  }
  return tokenInFlight
}

/**
 * Attach the bearer before Vite's proxy forwards the request.
 *
 * This has to be middleware rather than the proxy's own `proxyReq` hook: minting a token is
 * asynchronous and `proxyReq` is synchronous, so there is nowhere to await in the hook. Registered
 * directly in `configureServer`, this runs ahead of Vite's internal proxy middleware, and
 * http-proxy forwards the mutated request headers.
 */
function installDevAuthMiddleware(middlewares: ConnectLike) {
  middlewares.use('/api', (req, _res, next) => {
    if (req.headers.authorization) {
      next()
      return
    }
    void resolveDevToken()
      .then((token) => {
        if (token) req.headers.authorization = `Bearer ${token}`
      })
      .catch((e: unknown) => {
        /*
          Do not fail the request: let it go through unauthenticated so the App surfaces Cribl's
          own 401 rather than the dev server hanging or inventing an error. Warn once per distinct
          message so a broken credential does not flood the terminal on every request.
        */
        const msg = e instanceof Error ? e.message : String(e)
        if (authWarned !== msg) {
          authWarned = msg
          console.warn(`[cribl-dev-auth] could not obtain a bearer token: ${msg}`)
        }
      })
      .finally(() => next())
  })
}

/**
 * Dev-only relay. When `VITE_CRIBL_API_URL` points at an absolute Leader origin, the browser
 * cannot reach it directly (CORS), so `criblClient` posts the request here and the dev server
 * makes it server-side. Not part of the packaged artifact.
 */
function installCriblProxyMiddleware(middlewares: ConnectLike) {
  middlewares.use('/__cribl_proxy', async (req, res) => {
    const incoming = req as IncomingMessage
    if (incoming.method !== 'POST') {
      res.statusCode = 405
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Method not allowed' }))
      return
    }
    let raw: string
    try {
      raw = await readBody(incoming)
    } catch {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Could not read body' }))
      return
    }
    let body: {
      url?: string
      method?: string
      headers?: Record<string, string>
      upstreamBody?: string
    }
    try {
      body = JSON.parse(raw)
    } catch {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Invalid JSON body' }))
      return
    }
    const url = body.url
    if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      res.statusCode = 400
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: 'Request body must include a valid http(s) url' }))
      return
    }
    const method = body.method || 'GET'
    const headers: Record<string, string> = { Accept: 'application/json', ...body.headers }
    const init: RequestInit = { method, headers }
    if (body.upstreamBody != null && body.upstreamBody !== '' && method !== 'GET' && method !== 'HEAD') {
      init.body = body.upstreamBody
    }
    try {
      const r = await fetch(url, init)
      const text = await r.text()
      res.statusCode = r.status
      const ct = r.headers.get('content-type')
      if (ct) res.setHeader('Content-Type', ct)
      res.end(text)
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      res.statusCode = 502
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ error: msg }))
    }
  })
}

function criblDevProxyPlugin() {
  return {
    name: 'cribl-dev-proxy',
    configureServer(server: import('vite').ViteDevServer) {
      installDevAuthMiddleware(server.middlewares as unknown as ConnectLike)
      installCriblProxyMiddleware(server.middlewares as unknown as ConnectLike)
    },
    configurePreviewServer(server: import('vite').PreviewServer) {
      installDevAuthMiddleware(server.middlewares as unknown as ConnectLike)
      installCriblProxyMiddleware(server.middlewares as unknown as ConnectLike)
    },
  }
}

/**
 * Injected so `APP_VERSION` cannot drift from the released version. `scripts/package-app.mjs`
 * bumps package.json and manifest.yml together; this makes the value the App stamps into every
 * webhook payload follow automatically, with nothing to remember.
 */
const pkgVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const criblTarget = env.VITE_CRIBL_BASE_URL || 'http://127.0.0.1:9000'

  return {
    base: './',
    define: { __APP_VERSION__: JSON.stringify(pkgVersion) },
    plugins: [tailwindcss(), react(), criblDevProxyPlugin()],
    server: {
      /* Vite does not read PORT itself; honouring it lets a launcher assign a free port. */
      ...(process.env.PORT ? { port: Number(process.env.PORT) } : {}),
      proxy: {
        '/api': {
          target: criblTarget,
          changeOrigin: true,
          secure: false,
          /*
            Authentication is attached by `installDevAuthMiddleware` above, which runs before this
            proxy. It is deliberately not done here: a `proxyReq` hook is synchronous and minting a
            Cribl.Cloud token is not.

            Why none of the credential variables carry a `VITE_` prefix: Vite inlines every
            `VITE_`-prefixed variable into the built bundle, so a `VITE_CRIBL_AUTH_TOKEN` set in
            the environment during `npm run package` would be compiled into
            `static/assets/index-*.js` and shipped inside the .tgz.
          */
        },
      },
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
      passWithNoTests: false,
    },
  }
})
