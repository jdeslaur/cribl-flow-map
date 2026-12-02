/**
 * Which breaches have already been sent, and when. Kept in the App's KV store so cooldowns
 * survive a reload — the alternative is that refreshing the page re-sends every standing breach.
 */
import { kvDelete, kvGet, kvPut } from '../api/kvStore'

export type AlertStateEntry = { lastFiredMs: number; lastValue: number }
export type AlertState = Record<string, AlertStateEntry>

function kvKey(workerGroup: string): string {
  return `alerts/state/${workerGroup.trim() || 'default'}`
}

export function coerceAlertState(parsed: unknown): AlertState {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: AlertState = {}
  for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const { lastFiredMs, lastValue } = v as Record<string, unknown>
    if (typeof lastFiredMs === 'number' && Number.isFinite(lastFiredMs)) {
      out[id] = {
        lastFiredMs,
        lastValue: typeof lastValue === 'number' && Number.isFinite(lastValue) ? lastValue : 0,
      }
    }
  }
  return out
}

/**
 * Pure cooldown decision. A zero cooldown means "every evaluation", which is a legitimate choice
 * for a short-lived investigation but is not the default.
 */
export function shouldFire(
  entityId: string,
  nowMs: number,
  state: AlertState,
  cooldownMs: number,
): boolean {
  const prev = state[entityId]
  if (!prev) return true
  if (cooldownMs <= 0) return true
  /*
    A clock that moved backwards (sleep/resume, NTP correction) would otherwise park an entity in
    cooldown until the clock caught up. Treat a future `lastFiredMs` as stale and allow the send.
  */
  if (prev.lastFiredMs > nowMs) return true
  return nowMs - prev.lastFiredMs >= cooldownMs
}

export function recordFired(
  entityId: string,
  nowMs: number,
  value: number,
  state: AlertState,
): AlertState {
  return { ...state, [entityId]: { lastFiredMs: nowMs, lastValue: value } }
}

/** Drop entries older than twice the cooldown so the KV blob does not grow without bound. */
export function pruneAlertState(state: AlertState, nowMs: number, cooldownMs: number): AlertState {
  const horizon = Math.max(cooldownMs * 2, 24 * 3_600_000)
  const out: AlertState = {}
  for (const [id, entry] of Object.entries(state)) {
    if (nowMs - entry.lastFiredMs <= horizon) out[id] = entry
  }
  return out
}

export async function loadAlertState(workerGroup: string): Promise<AlertState> {
  try {
    const raw = await kvGet(kvKey(workerGroup))
    if (!raw?.trim()) return {}
    return coerceAlertState(JSON.parse(raw))
  } catch {
    return {}
  }
}

export async function saveAlertState(workerGroup: string, state: AlertState): Promise<void> {
  await kvPut(kvKey(workerGroup), JSON.stringify(state))
}

export async function clearAlertState(workerGroup: string): Promise<void> {
  await kvDelete(kvKey(workerGroup))
}
