import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BACKEND_APP_VERSION, buildBreachPayloadBackend, deliverAlertBackend } from './backendDeliverAlert'
import { defaultAlertSettings, type AlertSettings } from './alertSettings'
import type { EntityStats } from '../flow/throughputStats'

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

/**
 * `BACKEND_APP_VERSION` is a hand-written literal, not injected the way the frontend's
 * `APP_VERSION` is — Vite's `define` mechanism does not run for the backend function's separate
 * CommonJS build. Nothing else would notice this drifting from a real release.
 */
describe('BACKEND_APP_VERSION', () => {
  it('matches package.json', () => {
    expect(BACKEND_APP_VERSION).toBe(pkg.version)
  })
})

const stats: EntityStats = {
  entityId: 'syslog_tcp',
  scope: 'source',
  latestHourBytes: 50_000_000,
  partialHourBytes: undefined,
  avg24hBytes: 2_000_000,
  avg7dBytes: 1_500_000,
  p99Bytes: 4_000_000,
  hoursWithData: 160,
  breach: true,
}

const NOW = Date.parse('2026-12-01T10:00:00Z')

describe('buildBreachPayloadBackend', () => {
  it('tags the payload as scheduled, unlike the browser builder', () => {
    const p = buildBreachPayloadBackend(stats, 'default', 0.99, NOW)
    expect(p.trigger).toBe('scheduled')
    expect(p.version).toBe(BACKEND_APP_VERSION)
  })
})

function settings(partial: Partial<AlertSettings>): AlertSettings {
  return { ...defaultAlertSettings, ...partial }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('deliverAlertBackend', () => {
  it('sends to both configured destinations independently', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response('{}', { status: 200 })),
    )
    vi.stubGlobal('fetch', fetchMock)

    const payload = buildBreachPayloadBackend(stats, 'default', 0.99, NOW)
    const r = await deliverAlertBackend(
      payload,
      settings({
        webhookUrl: 'https://hooks.example.com/x',
        criblSourceUrl: 'https://leader.example.com:10080/cribl/_bulk',
      }),
    )
    expect(r.webhook.ok).toBe(true)
    expect(r.criblSource.ok).toBe(true)
    const urls = fetchMock.mock.calls.map((c) => c[0])
    expect(urls).toContain('https://hooks.example.com/x')
    expect(urls).toContain('https://leader.example.com:10080/cribl/_bulk')
  })

  it('does not attempt CORS-style failure guessing — a plain error message is enough server-side', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))
    const r = await deliverAlertBackend(
      buildBreachPayloadBackend(stats, 'default', 0.99, NOW),
      settings({ webhookUrl: 'https://example.com/x' }),
    )
    expect(r.webhook.ok).toBe(false)
    expect(r.webhook.detail).toBe('fetch failed')
    expect(r.webhook.detail).not.toContain('CORS')
  })

  it('does not attempt anything when neither destination is set', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const r = await deliverAlertBackend(
      buildBreachPayloadBackend(stats, 'default', 0.99, NOW),
      settings({ webhookUrl: '', criblSourceUrl: '' }),
    )
    expect(r.webhook.attempted).toBe(false)
    expect(r.criblSource.attempted).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
