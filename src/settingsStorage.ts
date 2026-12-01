import { kvGet, kvPut } from './api/kvStore'
import { DEFAULT_SEARCH_WORKER_GROUP } from './api/searchPrefixes'

/**
 * Settings live in the App's own KV store. Per the Cribl Apps rules this App must not use
 * `localStorage`/`sessionStorage`, and KV is also what makes a setting survive a reload inside
 * the platform iframe — where `MemoryRouter` means there is no URL to restore from either.
 */
export type AppSettings = {
  workerGroup: string
  /** Search worker group for the throughput-history jobs — a different group from `workerGroup`. */
  searchWorkerGroup: string
  /** Draw one edge per enabled source for catch-all routes instead of the aggregate node. */
  expandUniversal: boolean
  /** Include disabled inputs and outputs as nodes. */
  showDisabled: boolean
}

export const DEFAULT_WORKER_GROUP = 'default'

export const defaultAppSettings: AppSettings = {
  workerGroup: DEFAULT_WORKER_GROUP,
  searchWorkerGroup: DEFAULT_SEARCH_WORKER_GROUP,
  expandUniversal: false,
  showDisabled: false,
}

const KV_KEY = 'settings/app'

function coerce(parsed: Partial<AppSettings>): AppSettings {
  return {
    workerGroup: parsed.workerGroup?.trim() || defaultAppSettings.workerGroup,
    searchWorkerGroup:
      parsed.searchWorkerGroup?.trim() || defaultAppSettings.searchWorkerGroup,
    expandUniversal: parsed.expandUniversal === true,
    showDisabled: parsed.showDisabled === true,
  }
}

export async function loadSettingsFromKv(): Promise<AppSettings> {
  try {
    const raw = await kvGet(KV_KEY)
    if (!raw?.trim()) return { ...defaultAppSettings }
    return coerce(JSON.parse(raw) as Partial<AppSettings>)
  } catch {
    return { ...defaultAppSettings }
  }
}

export async function persistSettingsToKv(settings: AppSettings): Promise<void> {
  await kvPut(KV_KEY, JSON.stringify(coerce(settings)))
}
