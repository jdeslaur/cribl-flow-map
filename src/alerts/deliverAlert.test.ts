import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildBreachPayload,
  deliverAlert,
  describeDelivery,
  deliverySucceeded,
} from './deliverAlert'
import { defaultAlertSettings, type AlertSettings } from './alertSettings'
import type { EntityStats } from '../flow/throughputStats'

const NOW = Date.parse('2026-12-01T10:00:00Z')

const stats: EntityStats = {
  entityId: 'syslog_tcp',
  scope: 'source',
  latestHourBytes: 50_000_000,
  partialHourBytes: 1_000,
  avg24hBytes: 2_000_000,
  avg7dBytes: 1_500_000,
  p99Bytes: 4_000_000,
  hoursWithData: 160,
  breach: true,
}

const opts = { apiBaseUrl: '/api/v1' }

function settings(partial: Partial<AlertSettings>): AlertSettings {
  return { ...defaultAlertSettings, ...partial }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('buildBreachPayload', () => {
  it('reports the breaching hour and the threshold it exceeded', () => {
    const p = buildBreachPayload(stats, 'default', 0.99, NOW)
    expect(p).toMatchObject({
      app: 'cribl-flow-map',
      workerGroup: 'default',
      scope: 'source',
      entityId: 'syslog_tcp',
      detectedAt: '2026-12-01T10:00:00.000Z',
      latestHourBytes: 50_000_000,
      p99Bytes: 4_000_000,
      avg24hBytes: 2_000_000,
      avg7dBytes: 1_500_000,
      quantile: 0.99,
      hoursWithData: 160,
      test: false,
    })
  })

  it('sends null, not an absent key, for an unknown average', () => {
    const p = buildBreachPayload({ ...stats, avg24hBytes: undefined }, 'g', 0.99, NOW)
    expect(p.avg24hBytes).toBeNull()
    expect('avg24hBytes' in p).toBe(true)
  })

  it('marks a test payload', () => {
    expect(buildBreachPayload(stats, 'g', 0.99, NOW, true).test).toBe(true)
  })

  it('falls back to the default worker group for a blank name', () => {
    expect(buildBreachPayload(stats, '   ', 0.99, NOW).workerGroup).toBe('default')
  })
})

describe('deliverAlert — direct', () => {
  it('POSTs the payload as JSON to the configured URL', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response('ok', { status: 200 })),
    )
    vi.stubGlobal('fetch', fetchMock)

    const payload = buildBreachPayload(stats, 'default', 0.99, NOW)
    const r = await deliverAlert(payload, settings({ delivery: 'direct', directUrl: 'https://hooks.example.com/x' }), opts)

    expect(r.webhook.ok).toBe(true)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('https://hooks.example.com/x')
    expect(init!.method).toBe('POST')
    expect((init!.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    expect(JSON.parse(init!.body as string)).toEqual(payload)
  })

  it('names CORS first for an opaque TypeError, without claiming certainty', async () => {
    // This is what a browser reports when the endpoint refuses the origin — no status, no body.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

    const r = await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'direct', directUrl: 'https://hooks.slack.com/services/T/B/x' }),
      opts,
    )
    expect(r.webhook.ok).toBe(false)
    expect(r.webhook.detail).toContain('CORS')
    expect(r.webhook.detail).toContain('hooks.slack.com')
    // The browser does not tell us which failure it was, so the message must not pretend it did.
    expect(r.webhook.detail).toContain('cannot tell us why')
    expect(r.webhook.detail).toContain('unreachable')
    expect(r.webhook.detail).not.toContain('Failed to fetch')
  })

  it('reports an HTTP error status verbatim', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string) => Promise.resolve(new Response('no such hook', { status: 404 }))),
    )
    const r = await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'direct', directUrl: 'https://example.com/hook' }),
      opts,
    )
    expect(r.webhook.ok).toBe(false)
    expect(r.webhook.detail).toContain('404')
    expect(r.webhook.detail).toContain('no such hook')
  })

  it('does not attempt anything when the URL is missing', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const r = await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'direct', directUrl: '' }),
      opts,
    )
    expect(r.webhook.attempted).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('deliverAlert — proxy', () => {
  it('POSTs through the App proxy path', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response('{}', { status: 200 })),
    )
    vi.stubGlobal('fetch', fetchMock)

    const r = await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'proxy', proxyName: 'alert-webhook', proxyPath: 'services/T/B/x' }),
      opts,
    )
    expect(r.webhook.ok).toBe(true)
    expect(fetchMock.mock.calls[0]![0]).toBe(
      '/api/v1/p/cribl-flow-map/proxy/alert-webhook/services/T/B/x',
    )
  })

  it('works with an empty path and tolerates a leading slash', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response('{}', { status: 200 })),
    )
    vi.stubGlobal('fetch', fetchMock)

    await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'proxy', proxyPath: '' }),
      opts,
    )
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/p/cribl-flow-map/proxy/alert-webhook')

    fetchMock.mockClear()
    await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'proxy', proxyPath: '/leading' }),
      opts,
    )
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/v1/p/cribl-flow-map/proxy/alert-webhook/leading')
  })

  it('explains a 404 as an unprovisioned proxy, not a dead webhook', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string) => Promise.resolve(new Response('Not Found', { status: 404 }))),
    )
    const r = await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'proxy', proxyName: 'alert-webhook' }),
      opts,
    )
    expect(r.webhook.ok).toBe(false)
    expect(r.webhook.detail).toContain('proxies.yml')
    expect(r.webhook.detail).toContain('reinstall')
  })
})

describe('deliverAlert — two sinks', () => {
  it('sends to the Cribl source as well when enabled', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response('{}', { status: 200 })),
    )
    vi.stubGlobal('fetch', fetchMock)

    const r = await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'proxy', emitToCriblSource: true }),
      opts,
    )
    expect(r.webhook.ok).toBe(true)
    expect(r.criblSource.ok).toBe(true)
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toContain('/api/v1/p/cribl-flow-map/proxy/breach-sink/cribl/_bulk')
  })

  it('still reports the Cribl source when the webhook fails', async () => {
    // One failing sink must not swallow the other's outcome.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('breach-sink')
          ? new Response('{}', { status: 200 })
          : new Response('boom', { status: 500 }),
      ),
    )
    const r = await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'proxy', emitToCriblSource: true }),
      opts,
    )
    expect(r.webhook.ok).toBe(false)
    expect(r.criblSource.ok).toBe(true)
    expect(deliverySucceeded(r)).toBe(true)
  })

  it('does not claim success when nothing was configured', async () => {
    const r = await deliverAlert(
      buildBreachPayload(stats, 'default', 0.99, NOW),
      settings({ delivery: 'direct', directUrl: '', emitToCriblSource: false }),
      opts,
    )
    expect(deliverySucceeded(r)).toBe(false)
    expect(describeDelivery(r)).toContain('No sink configured')
  })
})
