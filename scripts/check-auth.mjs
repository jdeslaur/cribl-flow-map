#!/usr/bin/env node
/**
 * Preflight: can this machine's credentials actually read what the App needs?
 *
 * Exists because the failure it diagnoses is otherwise opaque. An under-permissioned Cribl.Cloud
 * credential authenticates perfectly and then answers every config endpoint with a bare
 * `403 Forbidden` — which looks like a wrong URL or a missing Worker Group, not a roles problem.
 * This decodes the token's own scopes, probes each endpoint the App uses, and names the role to
 * add. One command instead of a round trip through the whole UI.
 *
 * Usage:  npm run check:auth  [-- --group <name>]
 *
 * Reads the same unprefixed variables as the dev proxy. Never prints the secret or the token.
 */
import process from 'node:process'

const OAUTH_TOKEN_URL = process.env.CRIBL_OAUTH_TOKEN_URL?.trim() || 'https://login.cribl.cloud/oauth/token'
const OAUTH_AUDIENCE = process.env.CRIBL_OAUTH_AUDIENCE?.trim() || 'https://api.cribl.cloud'

const argv = process.argv.slice(2)
const groupArg = argv.indexOf('--group')
const GROUP = groupArg !== -1 ? argv[groupArg + 1] : 'default'

const base = process.env.VITE_CRIBL_BASE_URL?.trim().replace(/\/+$/, '')
const clientId = process.env.CRIBL_CLIENT_ID?.trim()
const clientSecret = process.env.CRIBL_CLIENT_SECRET?.trim()
const staticToken = process.env.CRIBL_DEV_TOKEN?.trim()

const ok = (s) => `\x1b[32m${s}\x1b[0m`
const bad = (s) => `\x1b[31m${s}\x1b[0m`
const warn = (s) => `\x1b[33m${s}\x1b[0m`
const dim = (s) => `\x1b[2m${s}\x1b[0m`

function fail(msg) {
  console.error(`\n${bad('✗')} ${msg}\n`)
  process.exit(1)
}

if (!base) {
  fail(
    'VITE_CRIBL_BASE_URL is not set.\n  Put it in .claude/settings.local.json or .env.local — see .env.example.',
  )
}
if (/\/api(\/|$)/.test(base)) {
  fail(
    `VITE_CRIBL_BASE_URL should be the origin only, not include /api/v1.\n  Got: ${base}\n  The App already requests /api/v1/... and the dev proxy does not rewrite the path,\n  so this would produce /api/v1/api/v1/... and 404.`,
  )
}

console.log(`\nLeader   ${base}`)
console.log(`Group    ${GROUP}`)

/** Decode a JWT payload without verifying it — this is for showing scopes, not for trust. */
function decodeClaims(token) {
  try {
    let p = token.split('.')[1]
    p += '='.repeat((4 - (p.length % 4)) % 4)
    return JSON.parse(Buffer.from(p, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

async function getToken() {
  if (staticToken) {
    console.log(`Auth     CRIBL_DEV_TOKEN (static, ${staticToken.length} chars)`)
    return staticToken
  }
  if (!clientId || !clientSecret) {
    fail(
      'No credentials found.\n  Set CRIBL_CLIENT_ID + CRIBL_CLIENT_SECRET (Cribl.Cloud), or CRIBL_DEV_TOKEN\n  (on-prem / a token you already hold). See .env.example.',
    )
  }
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    audience: OAUTH_AUDIENCE,
  })
  const r = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  const text = await r.text()
  if (!r.ok) {
    /* Truncate: the body can echo the request, and must never carry the secret into a log. */
    fail(`OAuth exchange failed — HTTP ${r.status}\n  ${text.slice(0, 200)}`)
  }
  const parsed = JSON.parse(text)
  if (!parsed.access_token) fail('OAuth response contained no access_token.')
  console.log(
    `Auth     ${ok('OAuth ok')} ${dim(`(token ${parsed.access_token.length} chars, expires in ${Math.round((parsed.expires_in ?? 3600) / 3600)}h)`)}`,
  )
  return parsed.access_token
}

const token = await getToken()

const claims = decodeClaims(token)
if (claims?.scope) {
  console.log(`\nScopes on the token:`)
  for (const s of String(claims.scope).split(/\s+/).filter(Boolean)) console.log(`  ${s}`)
}

/** Endpoint, label, and which feature breaks without it. */
const PROBES = [
  { path: `/api/v1/health`, label: 'health', feature: 'reachability', noAuth: true },
  { path: `/api/v1/m/${GROUP}/system/inputs`, label: 'inputs', feature: 'Sources column' },
  { path: `/api/v1/m/${GROUP}/system/outputs`, label: 'outputs', feature: 'Destinations column' },
  { path: `/api/v1/m/${GROUP}/routes/default`, label: 'routes', feature: 'all edges' },
  { path: `/api/v1/m/${GROUP}/system/pipelines`, label: 'pipelines', feature: 'pipeline titles' },
  { path: `/api/v1/m/${GROUP}/system/metrics`, label: 'metrics', feature: 'volume on nodes/edges' },
]

function countItems(text) {
  try {
    const d = JSON.parse(text)
    if (Array.isArray(d)) return `${d.length} items`
    if (Array.isArray(d?.items)) return `${d.items.length} items`
    if (Array.isArray(d?.routes)) return `${d.routes.length} routes`
    return 'ok'
  } catch {
    return 'ok'
  }
}

console.log(`\nConfig endpoints:`)
const results = []
for (const probe of PROBES) {
  const headers = probe.noAuth ? {} : { Authorization: `Bearer ${token}` }
  let line
  let status = 0
  try {
    const r = await fetch(`${base}${probe.path}`, { headers })
    status = r.status
    const text = await r.text()
    line = r.ok
      ? `${ok('200')} ${dim(countItems(text))}`
      : `${bad(String(r.status))} ${dim(text.slice(0, 40).replace(/\s+/g, ' '))}`
  } catch (e) {
    line = `${bad('ERR')} ${dim(e.message)}`
  }
  results.push({ ...probe, status })
  console.log(`  ${probe.label.padEnd(10)} ${line.padEnd(30)} ${dim(probe.feature)}`)
}

// Search powers the 24h/7d averages and the P99 threshold, and is a separate product role.
console.log(`\nSearch (throughput history and P99):`)
let searchStatus = 0
for (const prefix of ['search', `m/default_search/search`]) {
  try {
    const r = await fetch(`${base}/api/v1/${prefix}/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'dataset="cribl_metrics" | limit 1', earliest: '-1h', latest: 'now' }),
    })
    const text = await r.text()
    searchStatus = r.status
    console.log(
      `  ${prefix.padEnd(24)} ${r.ok ? ok(String(r.status)) : bad(String(r.status))} ${dim(text.slice(0, 60).replace(/\s+/g, ' '))}`,
    )
    if (r.ok) break
  } catch (e) {
    console.log(`  ${prefix.padEnd(24)} ${bad('ERR')} ${dim(e.message)}`)
  }
}

const configDenied = results.filter((r) => !r.noAuth && (r.status === 401 || r.status === 403))
const configOk = results.filter((r) => !r.noAuth && r.status === 200)

console.log(`\n${'─'.repeat(72)}`)
if (configDenied.length === 0 && searchStatus >= 200 && searchStatus < 300) {
  console.log(`${ok('✓')} Everything the App needs is permitted.`)
} else {
  if (configDenied.some((r) => r.status === 403)) {
    console.log(`${bad('✗')} Config endpoints returned 403 — authenticated, but not permitted.`)
    console.log(`  Add a role to this API Credential in the Cribl UI:`)
    console.log(`    Product ${ok('stream')}  → ${ok('Read Only')}  (minimum; this App never writes)`)
    console.log(`                      ${dim('product-level "User" alone grants no Worker Group access')}`)
  }
  if (configDenied.some((r) => r.status === 401)) {
    console.log(`${bad('✗')} Config endpoints returned 401 — the credential itself was rejected.`)
  }
  if (!(searchStatus >= 200 && searchStatus < 300)) {
    console.log(`${warn('!')} Search is unavailable (HTTP ${searchStatus || 'error'}).`)
    console.log(`    Product ${ok('search')}  → ${ok('User')} minimum, ${ok('Editor')} if cribl_metrics is not shared`)
    console.log(`    ${dim('Without it the graph still works; the 24h/7d averages and P99 alerts do not.')}`)
  }
  if (configOk.length > 0 && configDenied.length > 0) {
    console.log(`  ${dim(`Partial access: ${configOk.length} of ${configOk.length + configDenied.length} config endpoints readable.`)}`)
  }
}
console.log(`${'─'.repeat(72)}\n`)

process.exit(configDenied.length === 0 ? 0 : 1)
