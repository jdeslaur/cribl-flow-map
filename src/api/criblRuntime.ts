import { normalizeApiBase } from './normalizeBase'

/** Relative API root used when the App runs inside Cribl (platform injects auth). */
export const APP_PLATFORM_API_BASE = '/api/v1'

/**
 * `window` is absent when this module is loaded outside a browser — a static render in a test, or
 * any future prerender. Read through a guard so an environment check never throws instead of
 * returning the fallback it is there to produce.
 */
function injectedGlobal(name: 'CRIBL_API_URL' | 'CRIBL_AUTH_TOKEN'): string | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as unknown as Record<string, string | undefined>)[name]
}

export function getCriblApiUrl(): string {
  const injected = injectedGlobal('CRIBL_API_URL')
  if (injected?.trim()) return normalizeApiBase(injected)
  const env =
    typeof import.meta !== 'undefined' && typeof import.meta.env?.VITE_CRIBL_API_URL === 'string'
      ? import.meta.env.VITE_CRIBL_API_URL.trim()
      : ''
  if (env) return normalizeApiBase(env)
  return APP_PLATFORM_API_BASE
}

export function getCriblAuthToken(): string {
  const injected = injectedGlobal('CRIBL_AUTH_TOKEN')
  if (injected?.trim()) return injected.trim()
  const env =
    typeof import.meta !== 'undefined' && typeof import.meta.env?.VITE_CRIBL_AUTH_TOKEN === 'string'
      ? import.meta.env.VITE_CRIBL_AUTH_TOKEN.trim()
      : ''
  return env
}

export function isAppPlatformHosted(): boolean {
  if (getCriblAuthToken()) return true
  if (injectedGlobal('CRIBL_API_URL')) return true
  return getCriblApiUrl() === APP_PLATFORM_API_BASE
}
