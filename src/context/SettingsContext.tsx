/* eslint-disable react-refresh/only-export-components -- hook colocated with provider */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { getCriblApiUrl } from '../api/criblRuntime'
import type { CriblAuth } from '../api/criblClient'
import {
  defaultAppSettings,
  loadSettingsFromKv,
  persistSettingsToKv,
  type AppSettings,
} from '../settingsStorage'

type SettingsContextValue = {
  settings: AppSettings
  /** Hosted in Cribl this is `/api/v1`; in dev it may be an absolute Leader URL. */
  normalizedApiBase: string
  settingsHydrated: boolean
  updateSettings: (partial: Partial<AppSettings>) => void
  resetSettings: () => void
  fetchOptions: CriblAuth
  canFetchCribl: boolean
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<AppSettings>(() => ({ ...defaultAppSettings }))
  const [settingsHydrated, setSettingsHydrated] = useState(false)

  useEffect(() => {
    let cancelled = false
    void loadSettingsFromKv()
      .then((s) => {
        if (!cancelled) {
          setSettings(s)
          setSettingsHydrated(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSettings({ ...defaultAppSettings })
          setSettingsHydrated(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const normalizedApiBase = useMemo(() => getCriblApiUrl(), [])
  const fetchOptions = useMemo(() => ({ apiBaseUrl: normalizedApiBase }), [normalizedApiBase])
  const canFetchCribl = Boolean(normalizedApiBase?.trim())

  const updateSettings = useCallback((partial: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial }
      void persistSettingsToKv(next).catch(() => {
        /* KV may be unavailable during a first local dev run */
      })
      return next
    })
  }, [])

  const resetSettings = useCallback(() => {
    const cleared = { ...defaultAppSettings }
    setSettings(cleared)
    void persistSettingsToKv(cleared).catch(() => {
      /* ignore */
    })
  }, [])

  const value = useMemo(
    () => ({
      settings,
      normalizedApiBase,
      settingsHydrated,
      updateSettings,
      resetSettings,
      fetchOptions,
      canFetchCribl,
    }),
    [
      settings,
      normalizedApiBase,
      settingsHydrated,
      updateSettings,
      resetSettings,
      fetchOptions,
      canFetchCribl,
    ],
  )

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useSettings() {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error('useSettings must be used within SettingsProvider')
  return ctx
}
