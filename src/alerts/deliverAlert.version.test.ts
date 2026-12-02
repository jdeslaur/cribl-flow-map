import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APP_VERSION } from './deliverAlert'

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8')

/**
 * `manifest.yml` carries the version Cribl shows in the Installed list and compares on Upgrade,
 * while package.json names the .tgz. They are separate files, so nothing but this stops them
 * drifting — and an Upgrade that reuses a version number is the failure it prevents.
 */
describe('version', () => {
  it('is injected from package.json, not hardcoded', () => {
    expect(APP_VERSION).toBe(pkg.version)
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('matches manifest.yml', () => {
    expect(manifest).toContain(`version: ${pkg.version}`)
  })
})
