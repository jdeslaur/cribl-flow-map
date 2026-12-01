import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_VERSION } from './deliverAlert'

/**
 * `APP_VERSION` is stamped into every outgoing payload, and nothing at runtime would notice if it
 * drifted from the actual release. This is the thing that notices.
 */
describe('APP_VERSION', () => {
  it('matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    expect(APP_VERSION).toBe(pkg.version)
  })

  it('matches manifest.yml', () => {
    const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8')
    expect(manifest).toContain(`version: ${APP_VERSION}`)
  })
})
