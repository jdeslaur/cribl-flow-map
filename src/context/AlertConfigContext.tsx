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
import {
  defaultAlertSettings,
  loadAlertSettings,
  loadHistoryConfig,
  persistAlertSettings,
  persistHistoryConfig,
  type AlertSettings,
} from '../alerts/alertSettings'
import { defaultHistoryConfig, type HistoryConfig } from '../api/throughputHistory'

type AlertConfigValue = {
  alertSettings: AlertSettings
  historyConfig: HistoryConfig
  /** False until both KV reads have resolved, so nothing evaluates against defaults first. */
  configHydrated: boolean
  updateAlertSettings: (partial: Partial<AlertSettings>) => void
  updateHistoryConfig: (partial: Partial<HistoryConfig>) => void
  resetAlertConfig: () => void
}

const AlertConfigContext = createContext<AlertConfigValue | null>(null)

/**
 * Alert and history configuration, kept out of `SettingsContext` because it is read by the
 * evaluation loop on a timer: folding it in would make every graph-layout setting change a reason
 * to re-run a 7-day Search job.
 */
export function AlertConfigProvider({ children }: { children: ReactNode }) {
  const [alertSettings, setAlertSettings] = useState<AlertSettings>(() => ({ ...defaultAlertSettings }))
  const [historyConfig, setHistoryConfig] = useState<HistoryConfig>(() => ({ ...defaultHistoryConfig }))
  const [configHydrated, setConfigHydrated] = useState(false)

  useEffect(() => {
    let cancelled = false
    void Promise.all([loadAlertSettings(), loadHistoryConfig()])
      .then(([a, h]) => {
        if (cancelled) return
        setAlertSettings(a)
        setHistoryConfig(h)
      })
      .catch(() => {
        /* KV unavailable (first local dev run) — defaults are already in state */
      })
      .finally(() => {
        if (!cancelled) setConfigHydrated(true)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const updateAlertSettings = useCallback((partial: Partial<AlertSettings>) => {
    setAlertSettings((prev) => {
      const next = { ...prev, ...partial }
      void persistAlertSettings(next).catch(() => {
        /* ignore: KV may be unavailable in local dev */
      })
      return next
    })
  }, [])

  const updateHistoryConfig = useCallback((partial: Partial<HistoryConfig>) => {
    setHistoryConfig((prev) => {
      const next = { ...prev, ...partial }
      void persistHistoryConfig(next).catch(() => {
        /* ignore */
      })
      return next
    })
  }, [])

  const resetAlertConfig = useCallback(() => {
    const a = { ...defaultAlertSettings }
    const h = { ...defaultHistoryConfig }
    setAlertSettings(a)
    setHistoryConfig(h)
    void persistAlertSettings(a).catch(() => {})
    void persistHistoryConfig(h).catch(() => {})
  }, [])

  const value = useMemo(
    () => ({
      alertSettings,
      historyConfig,
      configHydrated,
      updateAlertSettings,
      updateHistoryConfig,
      resetAlertConfig,
    }),
    [
      alertSettings,
      historyConfig,
      configHydrated,
      updateAlertSettings,
      updateHistoryConfig,
      resetAlertConfig,
    ],
  )

  return <AlertConfigContext.Provider value={value}>{children}</AlertConfigContext.Provider>
}

export function useAlertConfig() {
  const ctx = useContext(AlertConfigContext)
  if (!ctx) throw new Error('useAlertConfig must be used within AlertConfigProvider')
  return ctx
}
