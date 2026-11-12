import { describe, expect, it } from 'vitest'
import { buildFlowRows } from './flowRows'
import { buildFlowGraph } from './buildFlowGraph'
import type { FlowSource } from '../api/inputs'
import type { FlowDestination } from '../api/outputs'
import { sampleTopology } from './fixtures/sampleTopology'

function src(id: string): FlowSource {
  return { id, type: 'tcp', name: id, workerGroup: 'default', disabled: false, matchKeys: [id], raw: {} }
}
function dest(id: string): FlowDestination {
  return { id, type: 's3', name: id, workerGroup: 'default', disabled: false, raw: {} }
}

describe('buildFlowRows', () => {
  it('does not emit a path that no route creates', () => {
    // Both routes use pipeline `main` but send to different outputs. Pairing the stage-A and
    // stage-B edges would claim a→d2 and b→d1; neither route says that.
    const g = buildFlowGraph({
      sources: [src('a'), src('b')],
      destinations: [dest('d1'), dest('d2')],
      pipelines: [],
      routeRules: [
        { id: 'r_a', filter: "__inputId=='a'", pipeline: 'main', output: 'd1' },
        { id: 'r_b', filter: "__inputId=='b'", pipeline: 'main', output: 'd2' },
      ],
    })
    const rows = buildFlowRows(g).map((r) => `${r.source}>${r.pipeline}>${r.destination}`)
    expect(rows.sort()).toEqual(['a>main>d1', 'b>main>d2'])
  })

  it('emits one row per pinned source of a multi-source route', () => {
    const g = buildFlowGraph({
      sources: [src('a'), src('b')],
      destinations: [dest('d1')],
      pipelines: [],
      routeRules: [
        { id: 'r', filter: "__inputId=='a' || __inputId=='b'", pipeline: 'p', output: 'd1' },
      ],
    })
    const rows = buildFlowRows(g)
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.routeId === 'r')).toBe(true)
    expect(rows.map((r) => r.source).sort()).toEqual(['a', 'b'])
  })

  it('carries the route detail onto the row', () => {
    const g = buildFlowGraph({
      sources: [src('a')],
      destinations: [dest('d1')],
      pipelines: [],
      routeRules: [
        { id: 'r1', filter: 'true', pipeline: 'p0', output: 'd1', final: true },
        { id: 'r2', filter: "__inputId=='a'", pipeline: 'p', output: 'd1' },
      ],
      metrics: {
        bytesByInputId: {},
        eventsByInputId: {},
        bytesByOutputId: {},
        eventsByOutputId: {},
        bytesByRouteId: { r2: 4096 },
        pipelineInEventsById: {},
        pipelineOutEventsById: {},
        source: 'systemMetrics',
      },
    })
    const row = buildFlowRows(g).find((r) => r.routeId === 'r2')!
    expect(row).toMatchObject({
      source: 'a',
      pipeline: 'p',
      destination: 'd1',
      confidence: 'pinned',
      order: 2,
      filter: "__inputId=='a'",
      final: false,
      bytes: 4096,
      shadowed: false,
    })
  })

  it('labels the dynamic-output destination rather than the row’s static output field', () => {
    const g = buildFlowGraph({
      sources: [src('a')],
      destinations: [dest('d1')],
      pipelines: [],
      routeRules: [
        {
          id: 'r',
          filter: "__inputId=='a'",
          pipeline: 'p',
          output: 'd1',
          enableOutputExpression: true,
          outputExpression: "'t_' + x",
        },
      ],
    })
    expect(buildFlowRows(g)[0].destination).toBe('Dynamic output')
  })

  it('marks shadowed rows and sorts measured volume first', () => {
    const rows = buildFlowRows(buildFlowGraph(sampleTopology))
    expect(rows.some((r) => r.shadowed)).toBe(true)

    const measured = rows.filter((r) => r.bytes !== undefined).map((r) => r.bytes!)
    expect([...measured].sort((a, b) => b - a)).toEqual(measured)

    // Every row must name a route that exists in the table it came from.
    const ids = new Set(sampleTopology.routeRules.map((r) => String(r.id)))
    for (const r of rows) expect(ids.has(r.routeId)).toBe(true)
  })

  it('omits disabled routes, since they move nothing', () => {
    const rows = buildFlowRows(buildFlowGraph(sampleTopology))
    expect(rows.some((r) => r.routeId === 'r_disabled')).toBe(false)
  })
})
