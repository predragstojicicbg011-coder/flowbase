import {
  SET_PASSWORD_KEY, readSetPasswordFlag, writeSetPasswordFlag, clearSetPasswordFlag, setPasswordKeyIsSet,
} from './setPasswordFlag'

afterEach(() => { window.sessionStorage.clear(); jest.restoreAllMocks() })

describe('the set-password flag', () => {
  it('is kept under one key named after the app (src/config/brand.ts)', () => {
    expect(SET_PASSWORD_KEY).toBe('flowbase.setPassword')
  })

  it('is stored with the id of the person it was armed for', () => {
    writeSetPasswordFlag({ reason: 'recovery', userId: 'u-1' })
    expect(JSON.parse(window.sessionStorage.getItem(SET_PASSWORD_KEY) as string)).toEqual({ reason: 'recovery', userId: 'u-1' })
    expect(readSetPasswordFlag()).toEqual({ reason: 'recovery', userId: 'u-1' })
  })

  it.each([
    ['an older plain value', 'invite'],
    ['no person', JSON.stringify({ reason: 'invite' })],
    ['an empty person', JSON.stringify({ reason: 'invite', userId: '' })],
    ['an unknown reason', JSON.stringify({ reason: 'magiclink', userId: 'u-1' })],
    ['garbage', '{not json'],
  ])('reads %s as no flag', (_what, raw) => {
    window.sessionStorage.setItem(SET_PASSWORD_KEY, raw)
    expect(readSetPasswordFlag()).toBeNull()
    expect(setPasswordKeyIsSet()).toBe(true)
  })

  it('is cleared', () => {
    writeSetPasswordFlag({ reason: 'invite', userId: 'u-1' })
    clearSetPasswordFlag()
    expect(window.sessionStorage.getItem(SET_PASSWORD_KEY)).toBeNull()
    expect(setPasswordKeyIsSet()).toBe(false)
  })

  it('survives storage that refuses every access', () => {
    const refuse = () => { throw new Error('SecurityError') }
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse)
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse)
    jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse)
    expect(() => writeSetPasswordFlag({ reason: 'invite', userId: 'u-1' })).not.toThrow()
    expect(readSetPasswordFlag()).toBeNull()
    expect(setPasswordKeyIsSet()).toBe(false)
    expect(() => clearSetPasswordFlag()).not.toThrow()
  })
})
