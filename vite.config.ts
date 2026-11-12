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
    handler: (req: IncomingMessage, res: import('http').ServerResponse) => void,
  ) => void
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
      installCriblProxyMiddleware(server.middlewares as unknown as ConnectLike)
    },
    configurePreviewServer(server: import('vite').PreviewServer) {
      installCriblProxyMiddleware(server.middlewares as unknown as ConnectLike)
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const criblTarget = env.VITE_CRIBL_BASE_URL || 'http://127.0.0.1:9000'

  return {
    base: './',
    plugins: [tailwindcss(), react(), criblDevProxyPlugin()],
    server: {
      /* Vite does not read PORT itself; honouring it lets a launcher assign a free port. */
      ...(process.env.PORT ? { port: Number(process.env.PORT) } : {}),
      proxy: {
        '/api': {
          target: criblTarget,
          changeOrigin: true,
          secure: false,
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
