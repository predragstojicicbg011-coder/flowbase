import { brand } from './config/brand'

// "This person still has to set a password." Armed when supabase-js confirms
// that an invitation or password-reset link became the session, and remembered
// in this tab until the password is set or that person's session ends, so that
// a reload in between shows the "Postavite lozinku" screen again.
//
// The flag belongs to ONE person: it is stored with the id of the user it was
// armed for, and a flag whose id is not the present session's is treated as
// absent (see `AuthProvider`). Sessions are shared between tabs, so another tab
// can sign this person out and somebody else in; the flag must not then speak
// to the somebody else.
//
// One key, named after the app (`src/config/brand.ts`); the value is
// `{"reason":"invite"|"recovery","userId":"…"}`. Anything else under the key
// -- garbage, or a value without a person -- reads as no flag. Every access is
// in try/catch: storage can be missing or refused, and then the flag simply is
// not remembered.

export type SetPasswordReason = 'invite' | 'recovery'

export interface SetPasswordFlag { reason: SetPasswordReason; userId: string }

export const SET_PASSWORD_KEY = `${brand.storagePrefix}.setPassword`

export function readSetPasswordFlag(): SetPasswordFlag | null {
  try {
    const raw = window.sessionStorage.getItem(SET_PASSWORD_KEY)
    if (raw === null) return null
    const v = JSON.parse(raw)
    if (v && (v.reason === 'invite' || v.reason === 'recovery') && typeof v.userId === 'string' && v.userId) {
      return { reason: v.reason, userId: v.userId }
    }
    return null
  } catch {
    return null
  }
}

export function writeSetPasswordFlag(flag: SetPasswordFlag): void {
  try { window.sessionStorage.setItem(SET_PASSWORD_KEY, JSON.stringify(flag)) } catch { /* not remembered */ }
}

export function clearSetPasswordFlag(): void {
  try { window.sessionStorage.removeItem(SET_PASSWORD_KEY) } catch { /* nothing to clear */ }
}

/** Something is stored under the key, readable as a flag or not. */
export function setPasswordKeyIsSet(): boolean {
  try { return window.sessionStorage.getItem(SET_PASSWORD_KEY) !== null } catch { return false }
}
