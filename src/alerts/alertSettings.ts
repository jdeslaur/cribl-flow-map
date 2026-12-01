import { kvGet, kvPut } from '../api/kvStore'
import { defaultHistoryConfig, type HistoryConfig } from '../api/throughputHistory'
import { defaultStatsOptions } from '../flow/throughputStats'

export type DeliveryMode = 'proxy' | 'direct'

export const PACK_ID = 'cribl-flow-map'

export type AlertSettings = {
  /**
   * Off by default. Turning this on starts sending data to an external endpoint, which is the
   * user's decision to make explicitly rather than something that happens because they installed
   * the App.
   */
  enabled: boolean
  quantile: number
  minHoursForP99: number
  minBytesPerHour: number
  /** Clamped to >= 60s on load: a tighter loop re-runs 7d Search jobs faster than they finish. */
  evaluateIntervalMs: number
  /** Per entity. Without it, a tab left open overnight re-sends the same breach every interval. */
  cooldownMs: number

  delivery: DeliveryMode
  /** Proxy name declared in `proxies.yml`. */
  proxyName: string
  /** Appended to the proxy's `baseUrl` — the part of a webhook URL that is not the host. */
  proxyPath: string
  /** Only used when `delivery === 'direct'`. See the CORS note on `deliverAlert`. */
  directUrl: string

  emitToCriblSource: boolean
  criblSourceProxyName: string
  criblSourcePath: string
}

export const defaultAlertSettings: AlertSettings = {
  enabled: false,
  quantile: defaultStatsOptions.quantile,
  minHoursForP99: defaultStatsOptions.minHoursForP99,
  minBytesPerHour: defaultStatsOptions.minBytesPerHour,
  evaluateIntervalMs: 300_000,
  cooldownMs: 3_600_000,
  delivery: 'proxy',
  proxyName: 'alert-webhook',
  proxyPath: '',
  directUrl: '',
  emitToCriblSource: false,
  criblSourceProxyName: 'breach-sink',
  criblSourcePath: '/cribl/_bulk',
}

export const MIN_EVALUATE_INTERVAL_MS = 60_000

const ALERTS_KV_KEY = 'settings/alerts'
const HISTORY_KV_KEY = 'settings/history'

function num(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function str(v: unknown, fallback: string): string {
  return typeof v === 'string' ? v.trim() : fallback
}

export function coerceAlertSettings(parsed: Partial<AlertSettings>): AlertSettings {
  const d = defaultAlertSettings
  return {
    enabled: parsed.enabled === true,
    // A quantile of 1 is the max of the reference set, which can never be exceeded; 0.5 is a
    // median and would alert half the time. Clamp to a band where "breach" still means something.
    quantile: num(parsed.quantile, d.quantile, 0.5, 0.9999),
    minHoursForP99: Math.round(num(parsed.minHoursForP99, d.minHoursForP99, 2, 168)),
    minBytesPerHour: Math.round(num(parsed.minBytesPerHour, d.minBytesPerHour, 0, Number.MAX_SAFE_INTEGER)),
    evaluateIntervalMs: Math.round(
      num(parsed.evaluateIntervalMs, d.evaluateIntervalMs, MIN_EVALUATE_INTERVAL_MS, 24 * 3_600_000),
    ),
    cooldownMs: Math.round(num(parsed.cooldownMs, d.cooldownMs, 0, 7 * 24 * 3_600_000)),
    delivery: parsed.delivery === 'direct' ? 'direct' : 'proxy',
    proxyName: str(parsed.proxyName, d.proxyName) || d.proxyName,
    proxyPath: str(parsed.proxyPath, d.proxyPath),
    directUrl: str(parsed.directUrl, d.directUrl),
    emitToCriblSource: parsed.emitToCriblSource === true,
    criblSourceProxyName: str(parsed.criblSourceProxyName, d.criblSourceProxyName) || d.criblSourceProxyName,
    criblSourcePath: str(parsed.criblSourcePath, d.criblSourcePath) || d.criblSourcePath,
  }
}

/** `null` when the settings are ready to send with; otherwise why they are not. */
export function alertConfigError(s: AlertSettings): string | null {
  if (!s.enabled) return null
  if (s.delivery === 'direct') {
    if (!s.directUrl) return 'Direct delivery is selected but no webhook URL is set.'
    if (!/^https?:\/\//i.test(s.directUrl)) return 'Webhook URL must start with http:// or https://'
    return null
  }
  if (!s.proxyName) return 'Proxy delivery is selected but no proxy name is set.'
  return null
}

export async function loadAlertSettings(): Promise<AlertSettings> {
  try {
    const raw = await kvGet(ALERTS_KV_KEY)
    if (!raw?.trim()) return { ...defaultAlertSettings }
    return coerceAlertSettings(JSON.parse(raw) as Partial<AlertSettings>)
  } catch {
    return { ...defaultAlertSettings }
  }
}

export async function persistAlertSettings(s: AlertSettings): Promise<void> {
  await kvPut(ALERTS_KV_KEY, JSON.stringify(coerceAlertSettings(s)))
}

function csv(v: unknown, fallback: string[]): string[] {
  if (Array.isArray(v)) {
    const out = v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean)
    return out.length > 0 ? out : fallback
  }
  if (typeof v === 'string') {
    const out = v.split(',').map((x) => x.trim()).filter(Boolean)
    return out.length > 0 ? out : fallback
  }
  return fallback
}

export function coerceHistoryConfig(parsed: Partial<HistoryConfig>): HistoryConfig {
  const d = defaultHistoryConfig
  return {
    dataset: str(parsed.dataset, d.dataset) || d.dataset,
    metricField: str(parsed.metricField, d.metricField) || d.metricField,
    valueField: str(parsed.valueField, d.valueField) || d.valueField,
    timeField: str(parsed.timeField, d.timeField) || d.timeField,
    workerGroupField: str(parsed.workerGroupField, d.workerGroupField) || d.workerGroupField,
    sourceFields: csv(parsed.sourceFields, d.sourceFields),
    destFields: csv(parsed.destFields, d.destFields),
    sourceMetricNames: csv(parsed.sourceMetricNames, d.sourceMetricNames),
    destMetricNames: csv(parsed.destMetricNames, d.destMetricNames),
    lookbackDays: Math.round(num(parsed.lookbackDays, d.lookbackDays, 1, 90)),
  }
}

export async function loadHistoryConfig(): Promise<HistoryConfig> {
  try {
    const raw = await kvGet(HISTORY_KV_KEY)
    if (!raw?.trim()) return { ...defaultHistoryConfig }
    return coerceHistoryConfig(JSON.parse(raw) as Partial<HistoryConfig>)
  } catch {
    return { ...defaultHistoryConfig }
  }
}

export async function persistHistoryConfig(c: HistoryConfig): Promise<void> {
  await kvPut(HISTORY_KV_KEY, JSON.stringify(coerceHistoryConfig(c)))
}
