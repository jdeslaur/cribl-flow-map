import { describe, expect, it } from 'vitest'
import { explainNoMetrics, type MetricsAttempt } from './metricsPack'

function attempt(status: number | undefined, mepath = '/m/default/system/metrics'): MetricsAttempt {
  return { mepath, method: 'GET', status, parsed: false }
}

/**
 * "No throughput metrics available" is unactionable on its own: a permissions refusal, a Cribl
 * version serving metrics elsewhere, and a Worker Group with no traffic yet all produce it and
 * each needs a different response. These assertions are about the user being told which.
 */
describe('explainNoMetrics', () => {
  it('names Monitoring-vs-config permissions when everything was denied', () => {
    const msg = explainNoMetrics([attempt(403), attempt(403), attempt(403)])
    expect(msg).toContain('403')
    expect(msg).toContain('Monitoring is a separate permission')
    expect(msg).toContain('Read Only')
  })

  it('reports a 401 denial as such', () => {
    expect(explainNoMetrics([attempt(401)])).toContain('401')
  })

  it('points at an empty Worker Group when the endpoint answered 200', () => {
    const msg = explainNoMetrics([attempt(403), attempt(200)])
    expect(msg).toContain('no data has flowed')
    expect(msg).not.toContain('Read Only')
  })

  it('lists the paths tried when every one is missing', () => {
    const msg = explainNoMetrics([attempt(404, '/m/g/system/metrics'), attempt(404, '/m/g/metrics')])
    expect(msg).toContain('/m/g/system/metrics')
    expect(msg).toContain('/m/g/metrics')
    expect(msg).toContain('may expose metrics elsewhere')
  })

  it('surfaces a transport error when there was no status at all', () => {
    const msg = explainNoMetrics([
      { mepath: '/m/g/system/metrics', method: 'GET', error: 'socket hang up', parsed: false },
    ])
    expect(msg).toContain('socket hang up')
  })

  it('does not claim a cause when nothing was attempted', () => {
    expect(explainNoMetrics([])).toContain('No throughput metrics endpoint was reached')
  })
})
