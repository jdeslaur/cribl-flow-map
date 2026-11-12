import { describe, expect, it } from 'vitest'
import { relatedToNode } from './relatedNodes'
import { buildFlowGraph } from './buildFlowGraph'
import type { FlowSource } from '../api/inputs'
import type { FlowDestination } from '../api/outputs'

function src(id: string): FlowSource {
  return { id, type: 'tcp', name: id, workerGroup: 'default', disabled: false, matchKeys: [id], raw: {} }
}
function dest(id: string): FlowDestination {
  return { id, type: 's3', name: id, workerGroup: 'default', disabled: false, raw: {} }
}

/**
 * Two routes share pipeline `main` but go to different outputs — the case that makes graph
 * traversal lie:
 *   r_a:  __inputId=='a'  → main → d1
 *   r_b:  __inputId=='b'  → main → d2
 *   r_c:  __inputId=='c'  → other → d1
 */
const graph = buildFlowGraph({
  sources: [src('a'), src('b'), src('c')],
  destinations: [dest('d1'), dest('d2')],
  pipelines: [],
  routeRules: [
    { id: 'r_a', filter: "__inputId=='a'", pipeline: 'main', output: 'd1' },
    { id: 'r_b', filter: "__inputId=='b'", pipeline: 'main', output: 'd2' },
    { id: 'r_c', filter: "__inputId=='c'", pipeline: 'other', output: 'd1' },
  ],
})

describe('relatedToNode', () => {
  it('returns null when nothing is pinned', () => {
    expect(relatedToNode(null, graph.edges)).toBeNull()
  })

  it('does not invent a path through a shared pipeline', () => {
    const r = relatedToNode('source:a', graph.edges)!
    // a's only route goes to d1, so d2 must stay dark even though both share pipeline `main`.
    expect(r.nodeIds.has('dest:d1')).toBe(true)
    expect(r.nodeIds.has('dest:d2')).toBe(false)
    expect(r.nodeIds.has('source:b')).toBe(false)
    expect([...r.nodeIds].sort()).toEqual(['dest:d1', 'pipeline:main', 'source:a'])
  })

  it('lights only the sources that actually reach a pinned destination', () => {
    const r = relatedToNode('dest:d1', graph.edges)!
    // a (via main) and c (via other) reach d1; b does not, despite sharing `main` with a.
    expect([...r.nodeIds].sort()).toEqual([
      'dest:d1',
      'pipeline:main',
      'pipeline:other',
      'source:a',
      'source:c',
    ])
    expect(r.nodeIds.has('source:b')).toBe(false)
  })

  it('lights both ends of every route through a pinned pipeline', () => {
    const r = relatedToNode('pipeline:main', graph.edges)!
    expect([...r.nodeIds].sort()).toEqual([
      'dest:d1',
      'dest:d2',
      'pipeline:main',
      'source:a',
      'source:b',
    ])
    expect(r.nodeIds.has('pipeline:other')).toBe(false)
  })

  it('keeps co-pinned sources of one route together', () => {
    // A single route pinning two inputs really does mean both share that path.
    const g = buildFlowGraph({
      sources: [src('a'), src('b')],
      destinations: [dest('d1')],
      pipelines: [],
      routeRules: [{ id: 'r', filter: "__inputId=='a' || __inputId=='b'", pipeline: 'p', output: 'd1' }],
    })
    const r = relatedToNode('source:a', g.edges)!
    expect([...r.nodeIds].sort()).toEqual(['dest:d1', 'pipeline:p', 'source:a', 'source:b'])
  })

  it('returns just the node for something no route touches', () => {
    const g = buildFlowGraph({
      sources: [src('a')],
      destinations: [dest('d1'), dest('orphan')],
      pipelines: [],
      routeRules: [{ id: 'r', filter: "__inputId=='a'", pipeline: 'p', output: 'd1' }],
    })
    const r = relatedToNode('dest:orphan', g.edges)!
    expect([...r.nodeIds]).toEqual(['dest:orphan'])
    expect(r.edgeIds.size).toBe(0)
  })

  it('lights the stage-A and stage-B edge of each selected route', () => {
    const r = relatedToNode('source:a', graph.edges)!
    expect([...r.edgeIds].sort()).toEqual(['pipeline:main~>dest:d1', 'source:a~>pipeline:main'])
  })
})
