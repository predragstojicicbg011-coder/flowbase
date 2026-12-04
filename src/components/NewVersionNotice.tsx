import React, { useCallback, useEffect, useRef, useState } from 'react'
import { checkForNewBuild } from '../services/newVersion'

const FIVE_MINUTES = 300_000

interface Props {
  checkIntervalMs?: number
  enabled?: boolean
  check?: () => Promise<string[] | null>
}

// Sits below the app's dialog overlays (z 1100-1200) so it never covers a
// dialog's buttons; on an ordinary page it is above everything.
const Z = 900

const CSS = `
@keyframes nv-fade { from { opacity: 0 } to { opacity: 1 } }
.nv-card { animation: nv-fade 0.25s ease-out }
@media (prefers-reduced-motion: reduce) { .nv-card { animation: none } }
.nv-card button:focus-visible { outline: 2px solid var(--green); outline-offset: 2px }
`

const S: Record<string, React.CSSProperties> = {
  card: {
    position: 'fixed', right: '16px', bottom: '16px', zIndex: Z, maxWidth: '320px',
    background: 'var(--surface)', border: '1px solid var(--green-a35)', borderRadius: '10px',
    boxShadow: '0 8px 24px var(--shade-a50)', padding: '14px 40px 14px 16px',
    fontFamily: "'Inter', system-ui, sans-serif", color: 'var(--text-1)', fontSize: '13px', lineHeight: 1.45,
  },
  text: { margin: '0 0 10px' },
  refresh: {
    background: 'var(--green)', color: 'var(--on-accent-2)', border: 'none', borderRadius: '6px',
    padding: '6px 14px', fontSize: '13px', fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer',
  },
  close: {
    position: 'absolute', top: '8px', right: '8px', width: '24px', height: '24px',
    background: 'transparent', border: 'none', borderRadius: '4px', color: 'var(--text-2)',
    fontSize: '14px', lineHeight: 1, cursor: 'pointer', fontFamily: 'inherit',
  },
}

export default function NewVersionNotice({
  checkIntervalMs = FIVE_MINUTES,
  enabled = process.env.NODE_ENV === 'production',
  check = () => checkForNewBuild(),
}: Props) {
  const [found, setFound] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const checkRef = useRef(check)
  checkRef.current = check
  const alive = useRef(true)

  const run = useCallback(async () => {
    const set = await checkRef.current()
    if (alive.current && set && set.length > 0) setFound(set.join('\n'))
  }, [])

  useEffect(() => {
    alive.current = true
    if (!enabled) return () => { alive.current = false }
    const timer = window.setInterval(run, checkIntervalMs)
    const onVisible = () => { if (document.visibilityState === 'visible') run() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive.current = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, checkIntervalMs, run])

  if (!enabled || found === null || found === dismissed) return null

  return (
    <div className="nv-card" role="status" aria-live="polite" style={S.card}>
      <style>{CSS}</style>
      <p style={S.text}>Dostupna je nova verzija aplikacije.</p>
      <button type="button" style={S.refresh} onClick={() => window.location.reload()}>Osveži</button>
      <button type="button" aria-label="Zatvori" style={S.close} onClick={() => setDismissed(found)}>{'✕'}</button>
    </div>
  )
}
