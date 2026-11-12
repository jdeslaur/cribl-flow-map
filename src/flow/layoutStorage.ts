import { kvDelete, kvGet, kvPut } from '../api/kvStore'
import type { Layout, Position } from './layoutColumns'

/**
 * Dragged node positions, per Worker Group. KV rather than `localStorage` because Cribl Apps may
 * not use web storage, and because the position of a node is exactly the kind of thing that is
 * infuriating to lose on a reload.
 */
export type SavedLayout = Record<string, Position>

function kvKey(workerGroup: string): string {
  return `layout/${workerGroup.trim() || 'default'}`
}

function coerce(parsed: unknown): SavedLayout {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: SavedLayout = {}
  for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const { x, y } = v as Record<string, unknown>
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
      out[id] = { x, y }
    }
  }
  return out
}

export async function loadSavedLayout(workerGroup: string): Promise<SavedLayout> {
  try {
    const raw = await kvGet(kvKey(workerGroup))
    if (!raw?.trim()) return {}
    return coerce(JSON.parse(raw))
  } catch {
    return {}
  }
}

export async function saveLayout(workerGroup: string, layout: SavedLayout): Promise<void> {
  await kvPut(kvKey(workerGroup), JSON.stringify(layout))
}

export async function clearSavedLayout(workerGroup: string): Promise<void> {
  await kvDelete(kvKey(workerGroup))
}

/** Saved positions win over the computed layout, per node, so a new node still lands sensibly. */
export function mergeLayout(computed: Layout, saved: SavedLayout): Layout {
  const out: Layout = { ...computed }
  for (const [id, pos] of Object.entries(saved)) {
    if (id in out) out[id] = pos
  }
  return out
}
