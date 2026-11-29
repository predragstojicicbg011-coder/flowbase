import React, { useEffect, useRef } from 'react'
import AuthFrame, { authStyles as styles } from '../components/AuthFrame'
import ResetPasswordForm from '../components/ResetPasswordForm'

/** Supabase's own words are shown, but never more than this many characters of them. */
const DESCRIPTION_MAX = 200

/**
 * "Ovaj link ne može da se koristi" (this link cannot be used): an invitation
 * or password-reset link that supabase-js did not turn into a session (expired,
 * already used, refused or incomplete), or one whose session is gone. Offers
 * what can be done next: ask for a new link here, and leave.
 *
 * Leaving depends on whether a session exists: without one the control is
 * `Nazad na prijavu`; with one it is `Dalje`, into whatever that session may
 * do ("Postavite lozinku" when the flag is armed, the application otherwise).
 */
export default function LinkProblem({ description, leave, onLeave }: {
  /** Supabase's own `error_description`, when an `error_code` came with it. */
  description: string | null
  leave: 'continue' | 'back'
  onLeave: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])

  return (
    <AuthFrame>
      <h1 ref={heading} tabIndex={-1} style={{ ...styles.heading, marginBottom: '1rem' }}>Ovaj link ne može da se koristi</h1>
      <p style={styles.text}>
        Link iz poziva ili za promenu lozinke može da se iskoristi samo jednom i posle nekog vremena ističe. Ovaj nije mogao da se iskoristi: istekao je, već je iskorišćen ili nije potpun.
      </p>
      {description && <p style={styles.text}>Supabase je odgovorio: {description.slice(0, DESCRIPTION_MAX)}</p>}
      <p style={styles.text}>
        Ako već imate lozinku, prijavite se. Ako nemate, zatražite novi link ovde ili zamolite osobu koja vas je pozvala da vas ponovo pozove.
      </p>

      <ResetPasswordForm level={2} focusHeading={false} />

      <div style={styles.quietRow}>
        <button type="button" onClick={onLeave} style={styles.quietBtn}>
          {leave === 'continue' ? 'Dalje' : 'Nazad na prijavu'}
        </button>
      </div>
    </AuthFrame>
  )
}

/**
 * "Link nije mogao da se proveri" (the link could not be checked): nothing
 * answered while supabase-js was checking the link, so it may still be good --
 * and it may be the person's only way in. The link is left in the address for
 * `Pokušaj ponovo` (which reloads the page as it is). Leaving removes it first,
 * and is named as on "Ovaj link ne može da se koristi": `Dalje` into a session
 * kept from before, `Nazad na prijavu` when there is none.
 */
export function LinkUnchecked({ leave, onRetry, onLeave }: {
  leave: 'continue' | 'back'
  onRetry: () => void
  onLeave: () => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [])

  return (
    <AuthFrame>
      <h1 ref={heading} tabIndex={-1} style={{ ...styles.heading, marginBottom: '1rem' }}>Link nije mogao da se proveri</h1>
      <p style={styles.text}>
        Odgovor nije stigao dok se link proveravao, pa se ne zna da li može da se koristi.
      </p>
      <button type="button" onClick={onRetry} style={styles.submitBtn}>Pokušaj ponovo</button>
      <div style={styles.quietRow}>
        <button type="button" onClick={onLeave} style={styles.quietBtn}>
          {leave === 'continue' ? 'Dalje' : 'Nazad na prijavu'}
        </button>
      </div>
    </AuthFrame>
  )
}
