import { AuthApiError, AuthImplicitGrantRedirectError, AuthRetryableFetchError, AuthUnknownError } from '@supabase/supabase-js'
import { judgeLink } from './linkCheck'

// The errors are the installed auth-js's own classes, so a change in how it
// marks a failed fetch shows here.
describe('judgeLink', () => {
  const ok = { resolved: { error: null } }

  it('confirms only an answer with no error, a session, and the token gone from the fragment', () => {
    expect(judgeLink(ok, true, '')).toBe('confirmed')
    expect(judgeLink(ok, true, '#')).toBe('confirmed')
  })

  it('refuses an answer with no error but no session', () => {
    expect(judgeLink(ok, false, '')).toBe('refused')
  })

  it('refuses an answer with no error while the token is still in the fragment', () => {
    expect(judgeLink(ok, true, '#access_token=x&type=invite')).toBe('refused')
  })

  it('refuses a malformed link, whatever session is kept', () => {
    const resolved = { error: new AuthImplicitGrantRedirectError('No session defined in URL') }
    expect(judgeLink({ resolved }, true, '#access_token=1&type=recovery')).toBe('refused')
  })

  it('refuses a link the server turned away', () => {
    const resolved = { error: new AuthApiError('invalid JWT', 403, 'bad_jwt') }
    expect(judgeLink({ resolved }, true, '#access_token=x')).toBe('refused')
  })

  it('leaves unchecked a link nothing answered for', () => {
    expect(judgeLink({ resolved: { error: new AuthRetryableFetchError('Failed to fetch', 0) } }, true, '#access_token=x')).toBe('unchecked')
    expect(judgeLink({ resolved: { error: new AuthRetryableFetchError('Bad gateway', 502) } }, false, '#access_token=x')).toBe('unchecked')
    expect(judgeLink({ resolved: { error: new AuthUnknownError('Unexpected error during initialization', new TypeError('x')) } }, false, '#access_token=x')).toBe('unchecked')
    expect(judgeLink({ threw: new Error('lock timed out') }, false, '#access_token=x')).toBe('unchecked')
  })
})
