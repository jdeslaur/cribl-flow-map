import { describe, expect, it } from 'vitest'
import { authHintForStatus } from './criblClient'

/**
 * The 403 case is the whole reason this exists: an under-permissioned Cribl.Cloud credential
 * authenticates fine and then returns a bare `Forbidden` for every config endpoint, which reads
 * like a wrong URL rather than a roles problem.
 */
describe('authHintForStatus', () => {
  it('explains a 403 as a permissions problem and names the role to add', () => {
    const hint = authHintForStatus(403)
    expect(hint).toContain('authenticated but is not permitted')
    expect(hint).toContain('Read Only')
    expect(hint).toContain('Search')
  })

  it('explains a 401 as a rejected credential, not a permissions one', () => {
    const hint = authHintForStatus(401)
    expect(hint).toContain('rejected')
    expect(hint).not.toContain('Read Only')
  })

  it('adds nothing for statuses that are not about auth', () => {
    for (const status of [200, 404, 429, 500, 502]) {
      expect(authHintForStatus(status)).toBe('')
    }
  })
})
