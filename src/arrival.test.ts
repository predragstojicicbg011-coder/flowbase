import { readArrival, ordinaryAddress } from './arrival'

/**
 * How a person arrives from a mail link. Supabase verifies the link and sends
 * the browser back with the outcome in the fragment (or, for some errors, the
 * query). The fragment is also where the HashRouter keeps its route, so a route
 * such as `#/revenue` must never be read as an arrival.
 */
describe('readArrival', () => {
  const token = 'access_token=AT.x&expires_in=3600&refresh_token=RT.y&token_type=bearer'

  it('is none for an empty address', () => {
    expect(readArrival('', '')).toEqual({ kind: 'none' })
    expect(readArrival('#', '?')).toEqual({ kind: 'none' })
  })

  it.each(['#/revenue', '#/', '#/dashboard?x=1', '#/payroll?error=x&error_description=y'])(
    'is none for the router path %s', hash => {
      expect(readArrival(hash, '')).toEqual({ kind: 'none' })
    })

  it('reads an invitation', () => {
    expect(readArrival(`#${token}&type=invite`, '')).toEqual({ kind: 'link', type: 'invite' })
  })

  it('reads a password reset', () => {
    expect(readArrival(`#${token}&type=recovery`, '')).toEqual({ kind: 'link', type: 'recovery' })
  })

  it.each(['magiclink', 'signup', 'email_change'])('reads type=%s as other', type => {
    expect(readArrival(`#${token}&type=${type}`, '')).toEqual({ kind: 'link', type: 'other' })
  })

  it('reads a token with no type as other', () => {
    expect(readArrival(`#${token}`, '')).toEqual({ kind: 'link', type: 'other' })
  })

  it('reads a token in the query too', () => {
    expect(readArrival('', `?${token}&type=invite`)).toEqual({ kind: 'link', type: 'invite' })
  })

  it('is none for a type with no token', () => {
    expect(readArrival('#type=invite', '')).toEqual({ kind: 'none' })
  })

  it('reads an expired link, decoding + and percent-encoding', () => {
    expect(readArrival('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has%20expired', ''))
      .toEqual({ kind: 'error', code: 'otp_expired', description: 'Email link is invalid or has expired' })
  })

  it('reads an error with no description', () => {
    expect(readArrival('#error=access_denied&error_code=otp_expired', ''))
      .toEqual({ kind: 'error', code: 'otp_expired', description: null })
  })

  it('reads an error with neither code nor description', () => {
    expect(readArrival('#error=access_denied', '')).toEqual({ kind: 'error', code: null, description: null })
  })

  it('reads an error in the query', () => {
    expect(readArrival('', '?error=access_denied&error_code=otp_expired&error_description=Gone%2C+sorry'))
      .toEqual({ kind: 'error', code: 'otp_expired', description: 'Gone, sorry' })
  })

  it('reads an error in the query even when the fragment is a route', () => {
    expect(readArrival('#/', '?error=server_error&error_description=x'))
      .toEqual({ kind: 'error', code: null, description: 'x' })
  })

  it('prefers the error over a token', () => {
    expect(readArrival(`#${token}&type=invite&error=x&error_code=c`, ''))
      .toEqual({ kind: 'error', code: 'c', description: null })
  })

  it('never carries a token in what it returns', () => {
    const all = [
      readArrival(`#${token}&type=invite`, ''),
      readArrival(`#${token}&type=recovery`, ''),
      readArrival(`#${token}`, ''),
    ]
    expect(JSON.stringify(all)).not.toMatch(/AT\.x|RT\.y/)
  })
})

describe('the arrival captured at import', () => {
  const importAt = (address: string) => {
    window.history.replaceState(null, '', address)
    let mod: any
    jest.isolateModules(() => { mod = require('./arrival') })
    return mod.arrival
  }
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('is read from the address as it was when the module loaded', () => {
    expect(importAt('/#access_token=AT&refresh_token=RT&type=recovery')).toEqual({ kind: 'link', type: 'recovery' })
  })

  it('leaves a token fragment for supabase-js to consume', () => {
    importAt('/#access_token=AT&refresh_token=RT&type=invite')
    expect(window.location.hash).toBe('#access_token=AT&refresh_token=RT&type=invite')
  })

  it('removes an error from the address itself, and puts an ordinary route there', () => {
    expect(importAt('/#error=access_denied&error_code=otp_expired&error_description=Gone'))
      .toEqual({ kind: 'error', code: 'otp_expired', description: 'Gone' })
    expect(window.location.href).toBe('http://localhost/#/')
  })

  it('removes an error from the query too', () => {
    importAt('/?error=access_denied&error_description=Gone#/')
    expect(window.location.href).toBe('http://localhost/#/')
  })

  it('leaves a route alone', () => {
    expect(importAt('/#/revenue')).toEqual({ kind: 'none' })
    expect(window.location.href).toBe('http://localhost/#/revenue')
  })
})

describe('ordinaryAddress', () => {
  it('turns a token fragment into the root route', () => {
    expect(ordinaryAddress('/', '', '#access_token=AT&refresh_token=RT&type=invite')).toBe('/#/')
  })

  it('turns an emptied fragment into the root route', () => {
    expect(ordinaryAddress('/', '', '#')).toBe('/#/')
    expect(ordinaryAddress('/app/', '', '')).toBe('/app/#/')
  })

  it('keeps a route as it is', () => {
    expect(ordinaryAddress('/', '', '#/revenue')).toBe('/#/revenue')
  })

  it('drops the arrival parameters from the query and keeps the rest', () => {
    expect(ordinaryAddress('/', '?error=a&error_code=b&error_description=c&state=x', '#/'))
      .toBe('/?state=x#/')
    expect(ordinaryAddress('/', '?access_token=A&refresh_token=R&type=invite', '')).toBe('/#/')
  })
})
