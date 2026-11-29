import React, { useEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'
import AuthFrame, { authStyles as styles } from '../components/AuthFrame'
import type { SetPasswordReason } from '../setPasswordFlag'

const MIN_LENGTH = 8

/**
 * "Postavite lozinku" (set your password), for a person who arrived by an
 * invitation or a password-reset link and holds the session that link gave. It
 * is shown INSTEAD of the application (see `ArrivalGate` in `src/App.tsx`): no
 * navigation, and nothing read but the session it was given.
 *
 * The password lives in this component's state until the answer comes back,
 * and nowhere else: never logged, never in an address, and cleared once it is
 * set. Refused, the fields stay, so the person can change one and try again.
 */
export default function SetPassword({ reason, email, onDone, onSignOut }: {
  reason: SetPasswordReason
  /** The session's address; null when it has none. */
  email: string | null
  /** The password is set: open the application. */
  onDone: () => void
  /** Signs out of this browser; resolves true once the session is gone. */
  onSignOut: () => Promise<boolean>
}) {
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [working, setWorking] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [alert, setAlert] = useState<string | null>(null)
  const busy = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => { heading.current?.focus() }, [])

  const signOut = async () => {
    if (busy.current) return
    busy.current = true
    setLeaving(true)
    setAlert(null)
    let gone = false
    try { gone = await onSignOut() } catch { gone = false }
    if (gone) return            // the sign-in screen has replaced this one
    busy.current = false
    setLeaving(false)
    setAlert('Odjava nije završena. Pokušajte ponovo.')
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy.current) return
    if (password.length < MIN_LENGTH) { setAlert('Lozinka mora imati najmanje 8 znakova.'); return }
    if (password !== repeat) { setAlert('Dve unete lozinke nisu iste.'); return }
    busy.current = true
    setWorking(true)
    setAlert(null)
    let done = false
    try {
      const { error } = await supabase.auth.updateUser({ password })
      if (error) setAlert(`Lozinka nije postavljena: ${error.message}`)
      else done = true
    } catch {
      setAlert('Odgovor nije stigao, pa se ne zna da li je lozinka postavljena. Pokušajte ponovo.')
    }
    busy.current = false
    setWorking(false)
    if (done) {
      setPassword('')
      setRepeat('')
      onDone()
    }
  }

  return (
    <AuthFrame>
      <h1 ref={heading} tabIndex={-1} style={styles.heading}>Postavite lozinku</h1>
      <p style={{ ...styles.text, marginBottom: '1.5rem' }}>
        {reason === 'invite'
          ? (email
            ? `Pozvani ste kao ${email}. Izaberite lozinku da biste završili: od sada se prijavljujete ovom email adresom i tom lozinkom.`
            : 'Pozvani ste u ovu aplikaciju. Izaberite lozinku da biste završili: od sada se prijavljujete svojom email adresom i tom lozinkom.')
          : (email ? `Izaberite novu lozinku za ${email}.` : 'Izaberite novu lozinku.')}
      </p>

      {alert && <div role="alert" style={styles.errorBox}>{alert}</div>}

      <form onSubmit={submit} noValidate>
        <div style={styles.fieldGroup}>
          <label htmlFor="set-password-new" style={styles.label}>Nova lozinka</label>
          <input id="set-password-new" type="password" autoComplete="new-password"
            aria-describedby="set-password-rule"
            value={password} onChange={e => setPassword(e.target.value)} style={styles.input} />
        </div>
        <div style={styles.fieldGroup}>
          <label htmlFor="set-password-repeat" style={styles.label}>Ponovite novu lozinku</label>
          <input id="set-password-repeat" type="password" autoComplete="new-password"
            aria-describedby="set-password-rule"
            value={repeat} onChange={e => setRepeat(e.target.value)} style={styles.input} />
        </div>
        <p id="set-password-rule" style={styles.hint}>Najmanje 8 znakova.</p>
        <button type="submit" style={styles.submitBtn} disabled={working || leaving}>
          {working ? 'Postavljanje lozinke…' : 'Postavi lozinku'}
        </button>
      </form>

      <div style={styles.quietRow}>
        <button type="button" onClick={signOut} disabled={working || leaving} style={styles.quietBtn}>Odjavi se</button>
      </div>
    </AuthFrame>
  )
}
