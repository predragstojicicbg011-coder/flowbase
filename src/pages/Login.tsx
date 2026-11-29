import React, { useEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { brand } from '../config/brand'
import AuthFrame, { authStyles as styles } from '../components/AuthFrame'
import ResetPasswordForm from '../components/ResetPasswordForm'
import { takeSignInFocusRequest } from '../signInFocus'

export default function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showPw, setShowPw] = useState(false)
  // "Zaboravili ste lozinku?" shows the reset form in place of the sign-in form.
  const [mode, setMode] = useState<'signin' | 'reset'>('signin')
  // Set when the sign-in form comes back from the reset form, so that focus
  // returns to its heading then -- and only then, not on an ordinary visit.
  const [returned, setReturned] = useState(false)
  const title = useRef<HTMLDivElement>(null)

  useEffect(() => { if (mode === 'signin' && returned) title.current?.focus() }, [mode, returned])
  // Replacing "Postavite lozinku" or a link-problem screen: focus to the heading.
  useEffect(() => { if (takeSignInFocusRequest()) title.current?.focus() }, [])

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setError('')
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) setError(
      /invalid login credentials/i.test(error.message)
        ? 'Pogrešan email ili lozinka. Proverite podatke i pokušajte ponovo.'
        : `Prijava nije uspela: ${error.message}`,
    )
    setLoading(false)
  }

  if (mode === 'reset') return (
    <AuthFrame>
      <ResetPasswordForm level={1} focusHeading initialEmail={email}
        onBack={() => { setReturned(true); setMode('signin') }} />
    </AuthFrame>
  )

  return (
    <AuthFrame>
        <div ref={title} tabIndex={-1} style={{ ...styles.formTitle, outline: 'none' }}>Dobro došli</div>
        <div style={styles.formSub}>Prijavite se na svoj {brand.appName} nalog</div>

        {error && <div style={styles.errorBox}>{error}</div>}

        <form onSubmit={handleLogin}>
          <div style={styles.fieldGroup}>
            <label style={styles.label}>Email adresa</label>
            <input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="vas@email.com"
              style={styles.input}
              required
            />
          </div>
          <div style={styles.fieldGroup}>
            <label style={styles.label}>Lozinka</label>
            <div style={styles.pwWrap}>
              <input
                type={showPw ? 'text' : 'password'}
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="••••••••"
                style={{...styles.input, paddingRight: '60px'}}
                required
              />
              <button type="button" onClick={() => setShowPw(!showPw)} style={styles.pwBtn}>
                {showPw ? 'sakrij' : 'prikaži'}
              </button>
            </div>
          </div>
          <button type="submit" style={styles.submitBtn} disabled={loading}>
            {loading ? 'Prijavljivanje…' : 'Prijavi se'}
          </button>
        </form>

        <div style={styles.quietRow}>
          <button type="button" onClick={() => setMode('reset')} style={styles.quietBtn}>Zaboravili ste lozinku?</button>
        </div>
    </AuthFrame>
  )
}
