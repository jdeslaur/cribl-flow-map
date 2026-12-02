import { afterEach, describe, expect, it, vi } from 'vitest'
import { explainNoMetrics, fetchMonitoringMetricsPack } from './metricsPack'

afterEach(() => vi.unstubAllGlobals())

/**
 * End-to-end on the shape Cribl actually returns. A real under-permissioned Cribl API answers
 * `403` with the bare body `Forbidden` and no status anywhere in the text, so the status has to
 * survive the trip through criblClient's error message and back out via `statusFromError`. If that
 * inference breaks, the banner confidently reports the wrong cause — worse than being vague.
 */
describe('metrics probe against realistic Cribl responses', () => {
  it('infers 403 from a bare "Forbidden" body and explains it as permissions', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_u: string) => Promise.resolve(new Response('Forbidden', { status: 403 }))),
    )
    const pack = await fetchMonitoringMetricsPack('default', { apiBaseUrl: '/api/v1' })
    expect(pack.source).toBe('none')
    expect(pack.attempts?.length).toBeGreaterThan(0)
    expect(pack.attempts?.every((a) => a.status === 403)).toBe(true)

    const msg = explainNoMetrics(pack.attempts ?? [])
    expect(msg).toContain('403')
    expect(msg).toContain('Monitoring is a separate permission')
  })

  it('infers 404 from Express-style "Cannot GET" and blames the paths, not permissions', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((u: string) =>
        Promise.resolve(new Response(`Cannot GET ${u}`, { status: 404 })),
      ),
    )
    const pack = await fetchMonitoringMetricsPack('default', { apiBaseUrl: '/api/v1' })
    const msg = explainNoMetrics(pack.attempts ?? [])
    expect(msg).toContain('may expose metrics elsewhere')
    expect(msg).not.toContain('Read Only')
  })

  it('blames an empty group when the endpoint answers 200 with no usable series', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items: [] }), { status: 200 }))),
    )
    const pack = await fetchMonitoringMetricsPack('default', { apiBaseUrl: '/api/v1' })
    const msg = explainNoMetrics(pack.attempts ?? [])
    expect(msg).toContain('no data has flowed')
  })

  it('does not mistake a 3-digit number in the URL for a status', async () => {
    /*
      The error text embeds the request URL, so a Worker Group whose name is a bare number is the
      case that breaks a naive "find three digits" rule: the group below would be read as HTTP 500
      and the banner would blame a server error instead of permissions.
    */
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('Forbidden', { status: 403 }))),
    )
    for (const group of ['grp 500', '500', '404', 'g-503-x']) {
      const pack = await fetchMonitoringMetricsPack(group, { apiBaseUrl: '/api/v1' })
      expect(
        pack.attempts?.every((a) => a.status === 403),
        `group "${group}" produced ${JSON.stringify(pack.attempts?.map((a) => a.status))}`,
      ).toBe(true)
      expect(explainNoMetrics(pack.attempts ?? [])).toContain('Monitoring is a separate permission')
    }
  })
})
