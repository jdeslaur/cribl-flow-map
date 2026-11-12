import { describe, expect, it } from 'vitest'
import { buildFlowGraph, type FlowEdge, type FlowNode, type Stage } from './buildFlowGraph'
import { COLUMN_GAP, NODE_HEIGHT, NODE_WIDTH, ROW_GAP, columnX, layoutColumns } from './layoutColumns'
import { sampleTopology } from './fixtures/sampleTopology'

function node(id: string, stage: Stage, metric?: number): FlowNode {
  return {
    id,
    stage,
    entityId: id,
    label: id,
    typeLabel: 't',
    disabled: false,
    metric: metric === undefined ? undefined : { kind: 'bytes', value: metric },
    warnings: [],
  }
}

function edge(source: string, target: string): FlowEdge {
  return {
    id: `${source}~>${target}`,
    source,
    target,
    stage: source.startsWith('source:') ? 'source-to-pipeline' : 'pipeline-to-destination',
    confidence: 'pinned',
    routes: [],
    shadowed: false,
  }
}

/** Count pairs of stage-A edges whose endpoints cross in the given layout. */
function crossings(edges: FlowEdge[], layout: Record<string, { y: number }>): number {
  const stageA = edges.filter((e) => e.stage === 'source-to-pipeline')
  let n = 0
  for (let i = 0; i < stageA.length; i++) {
    for (let j = i + 1; j < stageA.length; j++) {
      const a = stageA[i]
      const b = stageA[j]
      const dxA = layout[a.source].y - layout[b.source].y
      const dxB = layout[a.target].y - layout[b.target].y
      if (dxA * dxB < 0) n += 1
    }
  }
  return n
}

describe('columnX', () => {
  it('spaces the three stages by node width plus gap', () => {
    expect(columnX('source')).toBe(0)
    expect(columnX('pipeline')).toBe(NODE_WIDTH + COLUMN_GAP)
    expect(columnX('destination')).toBe(2 * (NODE_WIDTH + COLUMN_GAP))
  })
})

describe('layoutColumns', () => {
  it('assigns one position per node, on its stage column', () => {
    const nodes = [
      node('source:a', 'source'),
      node('pipeline:p', 'pipeline'),
      node('dest:d', 'destination'),
    ]
    const layout = layoutColumns(nodes, [edge('source:a', 'pipeline:p'), edge('pipeline:p', 'dest:d')])
    expect(Object.keys(layout).sort()).toEqual(['dest:d', 'pipeline:p', 'source:a'])
    expect(layout['source:a'].x).toBe(columnX('source'))
    expect(layout['pipeline:p'].x).toBe(columnX('pipeline'))
    expect(layout['dest:d'].x).toBe(columnX('destination'))
  })

  it('orders a column by descending measured volume', () => {
    const nodes = [
      node('source:small', 'source', 10),
      node('source:big', 'source', 1000),
      node('source:mid', 'source', 500),
    ]
    const layout = layoutColumns(nodes, [])
    expect(layout['source:big'].y).toBeLessThan(layout['source:mid'].y)
    expect(layout['source:mid'].y).toBeLessThan(layout['source:small'].y)
  })

  it('sorts nodes with no metric after nodes with one, then by id', () => {
    const nodes = [
      node('source:z', 'source'),
      node('source:a', 'source'),
      node('source:has_metric', 'source', 1),
    ]
    const layout = layoutColumns(nodes, [])
    expect(layout['source:has_metric'].y).toBeLessThan(layout['source:a'].y)
    expect(layout['source:a'].y).toBeLessThan(layout['source:z'].y)
  })

  it('stacks a column by node height plus row gap', () => {
    const nodes = [node('source:a', 'source', 2), node('source:b', 'source', 1)]
    const layout = layoutColumns(nodes, [])
    expect(layout['source:b'].y - layout['source:a'].y).toBe(NODE_HEIGHT + ROW_GAP)
  })

  it('centres a shorter column against the tallest one', () => {
    const nodes = [
      node('source:a', 'source', 3),
      node('source:b', 'source', 2),
      node('source:c', 'source', 1),
      node('pipeline:p', 'pipeline'),
    ]
    const layout = layoutColumns(nodes, [])
    // Three sources against one pipeline: the pipeline sits one full row down, level with the
    // middle source rather than the top one.
    expect(layout['pipeline:p'].y).toBe(layout['source:b'].y)
  })

  it('is deterministic — the same graph lays out identically every time', () => {
    const g = buildFlowGraph(sampleTopology)
    const first = layoutColumns(g.nodes, g.edges)
    const second = layoutColumns([...g.nodes].reverse(), [...g.edges].reverse())
    expect(second).toEqual(first)
  })

  it('reduces crossings versus the volume-only seed order', () => {
    // Sources deliberately seeded in the opposite order to their pipelines, so a layout that
    // only sorted by volume would cross every edge.
    const nodes = [
      node('source:a', 'source', 300),
      node('source:b', 'source', 200),
      node('source:c', 'source', 100),
      node('pipeline:p1', 'pipeline', 1),
      node('pipeline:p2', 'pipeline', 2),
      node('pipeline:p3', 'pipeline', 3),
    ]
    const edges = [
      edge('source:a', 'pipeline:p1'),
      edge('source:b', 'pipeline:p2'),
      edge('source:c', 'pipeline:p3'),
    ]
    const seeded: Record<string, { y: number }> = {
      'source:a': { y: 0 },
      'source:b': { y: 100 },
      'source:c': { y: 200 },
      'pipeline:p3': { y: 0 },
      'pipeline:p2': { y: 100 },
      'pipeline:p1': { y: 200 },
    }
    expect(crossings(edges, seeded)).toBeGreaterThan(0)
    expect(crossings(edges, layoutColumns(nodes, edges))).toBe(0)
  })

  it('positions every node of a real graph', () => {
    const g = buildFlowGraph(sampleTopology)
    const layout = layoutColumns(g.nodes, g.edges)
    for (const n of g.nodes) {
      expect(layout[n.id], `missing position for ${n.id}`).toBeDefined()
      expect(Number.isFinite(layout[n.id].y)).toBe(true)
    }
  })
})
