import React, { useEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { authStyles as styles } from './AuthFrame'

// The same check for "looks like an address" the browser's own type="email"
// makes in spirit: something, an @, something, a dot, something.
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type Said =
  | { kind: 'none' }
  | { kind: 'sent'; email: string }
  | { kind: 'alert'; text: string }

/**
 * "Nova lozinka" (reset your password): asks Supabase to mail a link that
 * brings the person back here to set a new password. Used on the sign-in screen
 * (in place of the sign-in form) and on "Ovaj link ne može da se koristi".
 *
 * The answer says the same sentence whether or not the account exists: Supabase
 * answers the same either way, and this reads nothing else from it.
 */
export default function ResetPasswordForm({ level, focusHeading, initialEmail = '', onBack }: {
  /** 1 when it is the screen's heading, 2 when it is a part of another screen. */
  level: 1 | 2
  /** Focus goes to the heading when this form replaces another. */
  focusHeading: boolean
  initialEmail?: string
  /** Shown as `Nazad na prijavu` under the form when given. */
  onBack?: () => void
}) {
  const [email, setEmail] = useState(initialEmail)
  const [sending, setSending] = useState(false)
  const [said, setSaid] = useState<Said>({ kind: 'none' })
  const busy = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => { if (focusHeading) heading.current?.focus() }, [focusHeading])

  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy.current) return
    const address = email.trim()
    if (!LOOKS_LIKE_EMAIL.test(address)) {
      setSaid({ kind: 'alert', text: 'Unesite email adresu kojom se prijavljujete.' })
      return
    }
    busy.current = true
    setSending(true)
    setSaid({ kind: 'none' })
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(address, {
        redirectTo: window.location.origin + window.location.pathname,
      })
      if (error) setSaid({ kind: 'alert', text: `Link nije poslat: ${error.message}` })
      else setSaid({ kind: 'sent', email: address })
    } catch {
      setSaid({ kind: 'alert', text: 'Odgovor nije stigao, pa se ne zna da li je link poslat. Pokušajte ponovo za minut.' })
    } finally {
      busy.current = false
      setSending(false)
    }
  }

  const Heading = level === 1 ? 'h1' : 'h2'
  return (
    <section aria-labelledby="reset-password-heading">
      <Heading id="reset-password-heading" ref={heading} tabIndex={-1}
        style={level === 1 ? { ...styles.heading, marginBottom: '2rem' } : styles.subheading}>
        Nova lozinka
      </Heading>

      {said.kind === 'alert' && <div role="alert" style={styles.errorBox}>{said.text}</div>}
      {said.kind === 'sent' && (
        <div role="status" style={styles.statusBox}>
          Ako {said.email} ima nalog ovde, link za postavljanje nove lozinke stiže na tu adresu. Može da se iskoristi samo jednom; proverite i folder za neželjenu poštu.
        </div>
      )}

      <form onSubmit={send} noValidate>
        <div style={styles.fieldGroup}>
          <label htmlFor="reset-password-email" style={styles.label}>Email adresa</label>
          <input
            id="reset-password-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            placeholder="vas@email.com"
            style={styles.input}
          />
        </div>
        <button type="submit" style={styles.submitBtn} disabled={sending}>
          {sending ? 'Slanje…' : 'Pošalji link'}
        </button>
      </form>

      {onBack && (
        <div style={styles.quietRow}>
          <button type="button" onClick={onBack} style={styles.quietBtn}>Nazad na prijavu</button>
        </div>
      )}
    </section>
  )
}
