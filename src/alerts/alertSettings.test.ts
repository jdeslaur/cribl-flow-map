import { describe, expect, it } from 'vitest'
import {
  alertConfigError,
  coerceAlertSettings,
  defaultAlertSettings,
  isValidDestinationUrl,
  MIN_EVALUATE_INTERVAL_MS,
  suggestCriblSourceUrl,
  type AlertSettings,
} from './alertSettings'

describe('coerceAlertSettings', () => {
  it('fills in every field from defaults when given an empty object', () => {
    expect(coerceAlertSettings({})).toEqual(defaultAlertSettings)
  })

  it('clamps the quantile to a band where "breach" still means something', () => {
    // 0.5 would alert on half of all readings; 1 is the max of the reference set and can never
    // be exceeded. Neither is a usable threshold.
    expect(coerceAlertSettings({ quantile: 0.1 }).quantile).toBe(0.5)
    expect(coerceAlertSettings({ quantile: 1 }).quantile).toBe(0.9999)
    expect(coerceAlertSettings({ quantile: 0.95 }).quantile).toBe(0.95)
  })

  it('clamps the evaluate interval to at least the minimum', () => {
    expect(coerceAlertSettings({ evaluateIntervalMs: 1000 }).evaluateIntervalMs).toBe(
      MIN_EVALUATE_INTERVAL_MS,
    )
    expect(coerceAlertSettings({ evaluateIntervalMs: 120_000 }).evaluateIntervalMs).toBe(120_000)
  })

  it('falls back to defaults for non-finite or wrong-typed numeric fields', () => {
    const bad = coerceAlertSettings({
      quantile: Number.NaN,
      minHoursForP99: 'not a number' as unknown as number,
    })
    expect(bad.quantile).toBe(defaultAlertSettings.quantile)
    expect(bad.minHoursForP99).toBe(defaultAlertSettings.minHoursForP99)
  })

  it('trims whitespace on the URL fields and leaves them blank by default', () => {
    expect(coerceAlertSettings({ webhookUrl: '  https://example.com  ' }).webhookUrl).toBe(
      'https://example.com',
    )
    expect(coerceAlertSettings({}).webhookUrl).toBe('')
    expect(coerceAlertSettings({}).criblSourceUrl).toBe('')
  })

  it('rejects a non-string value for a URL field rather than coercing it', () => {
    expect(coerceAlertSettings({ webhookUrl: 123 as unknown as string }).webhookUrl).toBe('')
  })

  it('round-trips through JSON the way KV storage actually uses it', () => {
    const s: AlertSettings = {
      ...defaultAlertSettings,
      enabled: true,
      webhookUrl: 'https://hooks.example.com/x',
      criblSourceUrl: 'https://leader.example.com:10080/cribl/_bulk',
    }
    expect(coerceAlertSettings(JSON.parse(JSON.stringify(s)))).toEqual(s)
  })
})

describe('isValidDestinationUrl', () => {
  it('accepts http and https URLs', () => {
    expect(isValidDestinationUrl('https://example.com/x')).toBe(true)
    expect(isValidDestinationUrl('http://127.0.0.1:10080/cribl/_bulk')).toBe(true)
  })

  it('rejects anything else, including a scheme-less host or whitespace', () => {
    expect(isValidDestinationUrl('example.com')).toBe(false)
    expect(isValidDestinationUrl('')).toBe(false)
    expect(isValidDestinationUrl('   ')).toBe(false)
    expect(isValidDestinationUrl('ftp://example.com')).toBe(false)
  })
})

describe('alertConfigError', () => {
  it('has nothing to say when alerts are disabled, regardless of the other fields', () => {
    expect(alertConfigError({ ...defaultAlertSettings, enabled: false })).toBeNull()
  })

  it('objects when enabled with neither destination set', () => {
    const err = alertConfigError({ ...defaultAlertSettings, enabled: true })
    expect(err).toContain('no destination is set')
  })

  it('accepts webhook-only or Cribl-source-only configurations — either is legitimate alone', () => {
    expect(
      alertConfigError({ ...defaultAlertSettings, enabled: true, webhookUrl: 'https://example.com/x' }),
    ).toBeNull()
    expect(
      alertConfigError({
        ...defaultAlertSettings,
        enabled: true,
        criblSourceUrl: 'https://leader.example.com:10080/cribl/_bulk',
      }),
    ).toBeNull()
  })

  it('flags whichever configured URL is malformed, naming that field specifically', () => {
    const webhookBad = alertConfigError({
      ...defaultAlertSettings,
      enabled: true,
      webhookUrl: 'not-a-url',
    })
    expect(webhookBad).toContain('Webhook URL')

    const sourceBad = alertConfigError({
      ...defaultAlertSettings,
      enabled: true,
      criblSourceUrl: 'not-a-url',
    })
    expect(sourceBad).toContain('Cribl Source URL')
  })
})

describe('suggestCriblSourceUrl', () => {
  it('derives :10080/cribl/_bulk on the same hostname when the API base is absolute', () => {
    // The local-dev case: VITE_CRIBL_BASE_URL is a real absolute URL.
    expect(suggestCriblSourceUrl('https://main-acme.cribl.cloud/api/v1')).toBe(
      'https://main-acme.cribl.cloud:10080/cribl/_bulk',
    )
  })

  it('falls back to the window origin when the API base is the relative App-Platform path', () => {
    // '/api/v1' is the literal base when hosted in Cribl — it carries no host at all, so this is
    // the case the fallback exists for, and it is the common case, not an edge case.
    expect(suggestCriblSourceUrl('/api/v1', 'https://main-acme.cribl.cloud')).toBe(
      'https://main-acme.cribl.cloud:10080/cribl/_bulk',
    )
  })

  it('prefers the API base over the window origin when both are usable', () => {
    expect(suggestCriblSourceUrl('https://leader.internal/api/v1', 'https://unrelated.example.com')).toBe(
      'https://leader.internal:10080/cribl/_bulk',
    )
  })

  it('returns empty when neither candidate is a usable URL, rather than throwing', () => {
    expect(suggestCriblSourceUrl('/api/v1')).toBe('')
    expect(suggestCriblSourceUrl('', '')).toBe('')
    expect(suggestCriblSourceUrl('not a url', 'also not a url')).toBe('')
  })
})
