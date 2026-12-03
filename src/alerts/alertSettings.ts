import { kvGet, kvPut } from '../api/kvStore'
// From the pure module directly, not from `throughputHistory.ts` — this file is imported by the
// backend function too, and `throughputHistory.ts` pulls in `criblClient.ts`'s Vite-specific
// `import.meta.env` usage through `searchJobs.ts`, which risks the backend's CommonJS bundler.
import { defaultHistoryConfig, type HistoryConfig } from '../api/throughputHistoryQuery'
import { defaultStatsOptions } from '../flow/throughputStats'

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
  /**
   * Clamped to >= 60s on load. Matters for the browser evaluation loop (a tighter interval re-runs
   * a 7d Search job faster than it finishes) and is also the default suggested when generating
   * `config/schedules.yml` for the backend function — that file's own cron cadence is fixed at
   * package time, not read from this setting at runtime.
   */
  evaluateIntervalMs: number
  /** Per entity. Without it, an evaluation left running re-sends the same breach every interval. */
  cooldownMs: number

  /**
   * Full destination URL for a generic webhook (Slack, PagerDuty, …), or '' to send nothing there.
   *
   * There is no "proxy vs direct" mode here: Cribl Apps call external hosts with a plain
   * `fetch(fullUrl)`, matched by hostname against `config/proxies.yml` — not through a
   * Cribl-relative proxy path. A host not declared in `config/proxies.yml` at package time is
   * authorized afterward by an administrator in Cribl's own **App Settings > External API
   * Access**, not by anything in this App's own Settings page.
   */
  webhookUrl: string

  /**
   * Full URL of the `cribl_http` Source to POST a breach into, or '' to send nothing there. Same
   * mechanism and same one-time admin authorization step as `webhookUrl` — kept as a separate
   * field because it is a distinct, specific destination (your own Stream instance, not a
   * third-party webhook), with its own suggested default in Settings.
   *
   * Deliberately never silently defaulted: the admin must see and confirm this value before it is
   * saved, since port and path depend on how the Source itself is configured.
   */
  criblSourceUrl: string
}

export const defaultAlertSettings: AlertSettings = {
  enabled: false,
  quantile: defaultStatsOptions.quantile,
  minHoursForP99: defaultStatsOptions.minHoursForP99,
  minBytesPerHour: defaultStatsOptions.minBytesPerHour,
  evaluateIntervalMs: 300_000,
  cooldownMs: 3_600_000,
  webhookUrl: '',
  criblSourceUrl: '',
}

/** `:10080/cribl/_bulk` is the default listening address Cribl documents for an HTTP Source. */
export const DEFAULT_CRIBL_SOURCE_PORT = 10080
export const DEFAULT_CRIBL_SOURCE_PATH = '/cribl/_bulk'

/**
 * A same-origin guess at the `cribl_http` Source URL, for Settings to show as a suggestion — never
 * saved on its own. The Source is assumed to listen on the same host "this App is running under",
 * just a different port.
 *
 * `apiBaseOrigin` (from `getCriblApiUrl()`) is tried first because it is a real absolute URL in
 * local dev. It is *not* one in the case that matters most — installed in Cribl, the App Platform
 * base is the literal relative string `/api/v1`, which carries no host at all. `windowOrigin`
 * (the browser's own `window.location.origin`) is the fallback for exactly that case: once this
 * App's page has loaded, its own origin already *is* the Cribl host, with no API call needed to
 * learn it.
 */
export function suggestCriblSourceUrl(apiBaseOrigin: string, windowOrigin?: string): string {
  for (const candidate of [apiBaseOrigin, windowOrigin]) {
    if (!candidate) continue
    try {
      const u = new URL(candidate)
      return `${u.protocol}//${u.hostname}:${DEFAULT_CRIBL_SOURCE_PORT}${DEFAULT_CRIBL_SOURCE_PATH}`
    } catch {
      /* try the next candidate */
    }
  }
  return ''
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
    webhookUrl: str(parsed.webhookUrl, d.webhookUrl),
    criblSourceUrl: str(parsed.criblSourceUrl, d.criblSourceUrl),
  }
}

/** `true` for a non-empty `http(s)://` URL; the one shape either destination field must have. */
export function isValidDestinationUrl(url: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(url.trim())
}

/**
 * `null` when the settings are ready to send with; otherwise why they are not.
 *
 * Both destinations are optional independently — this only objects when `enabled` is on and
 * *neither* is usable, since sending to just one of the two is a legitimate configuration.
 */
export function alertConfigError(s: AlertSettings): string | null {
  if (!s.enabled) return null

  const webhookSet = s.webhookUrl.trim().length > 0
  const sourceSet = s.criblSourceUrl.trim().length > 0

  if (!webhookSet && !sourceSet) {
    return 'Alerts are enabled but no destination is set — add a webhook URL or a Cribl Source URL.'
  }
  if (webhookSet && !isValidDestinationUrl(s.webhookUrl)) {
    return 'Webhook URL must start with http:// or https://'
  }
  if (sourceSet && !isValidDestinationUrl(s.criblSourceUrl)) {
    return 'Cribl Source URL must start with http:// or https://'
  }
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
