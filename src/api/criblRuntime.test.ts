import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getCriblAuthToken } from './criblRuntime'

const SRC = new URL('..', import.meta.url).pathname

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full))
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full)
    }
  }
  return out
}

describe('getCriblAuthToken', () => {
  it('returns empty when the platform injected nothing', () => {
    // jsdom is not configured for this suite, so `window` is genuinely absent here — which is
    // also the guard `injectedGlobal` exists for.
    expect(getCriblAuthToken()).toBe('')
  })
})

/**
 * Vite inlines every `VITE_`-prefixed variable into the built bundle. A token read through
 * `import.meta.env.VITE_CRIBL_AUTH_TOKEN` would therefore be compiled into
 * `static/assets/index-*.js` and shipped inside the .tgz whenever that variable happened to be
 * set during `npm run package`. The local-dev token is injected by the Vite dev proxy instead,
 * from the unprefixed `CRIBL_DEV_TOKEN`, which Vite never exposes to client code.
 *
 * Nothing at runtime would notice the fallback being added back, so this is what notices.
 */
describe('no client-readable auth token', () => {
  it('never reads a VITE_-prefixed token anywhere in src/', () => {
    const offenders: string[] = []
    for (const file of sourceFiles(SRC)) {
      if (file.endsWith('criblRuntime.test.ts') || file.endsWith('criblRuntime.ts')) continue
      const text = readFileSync(file, 'utf8')
      if (/import\.meta\.env\s*[.?[][^\n]*VITE_[A-Z_]*(TOKEN|SECRET|KEY)/.test(text)) {
        offenders.push(file.replace(SRC, 'src/'))
      }
    }
    expect(offenders).toEqual([])
  })

  it('does not declare a VITE_ token on ImportMetaEnv', () => {
    const decl = readFileSync(join(SRC, 'vite-env.d.ts'), 'utf8')
    expect(decl).not.toMatch(/VITE_[A-Z_]*(TOKEN|SECRET|KEY)/)
  })
})
