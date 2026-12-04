import React, { useEffect, useRef, useState } from 'react'
import { LogoMark } from './Sidebar'
import { authStyles } from './AuthFrame'
import { brand } from '../config/brand'
import { inflightCount, onInflightChange } from '../services/inflight'

/**
 * The app opens behind its logo (docs/superpowers/specs/2026-12-04-opening-logo-design.md).
 *
 * Once per page load the app's logo sits centred in front of the page,
 * which renders and loads underneath it, blurred (the owner, 2026-12-04: "logo
 * treba da bude ispred, a sve ostalo blurovano, dakle ne crno"). It leaves when all of these
 * hold:
 *
 *   - auth has resolved (`authLoading` is false);
 *   - no Supabase request has been in flight for `quietMs` (src/services/inflight.ts);
 *   - `minMs` have passed since it appeared.
 *
 * At `capMs` it leaves regardless. Leaving, the logo slowly lets go and then
 * rushes toward the viewer while the blur clears a beat behind it; then
 * the overlay is removed. Under reduced motion it only fades.
 *
 * No page signals readiness: the request counter is the signal. A request that
 * starts inside the quiet window restarts it, so a chain of dependent queries
 * does not lose the logo halfway.
 */

interface Inflight {
  count: () => number
  subscribe: (cb: () => void) => () => void
}

interface Props {
  authLoading: boolean
  enabled?: boolean
  now?: () => number
  quietMs?: number
  minMs?: number
  capMs?: number
  exitMs?: number
  reducedExitMs?: number
  /** The request counter; a seam for tests. */
  inflight?: Inflight
}

const REAL_INFLIGHT: Inflight = { count: inflightCount, subscribe: onInflightChange }

// Off in tests and in development unless asked for, and never in preview mode:
// the headless screenshot tool for the manuals must not capture it.
const ON_BY_DEFAULT =
  (process.env.NODE_ENV === 'production' || process.env.REACT_APP_OPENING_LOGO === '1')
  && process.env.REACT_APP_PREVIEW !== '1'

// Above the dialog overlays (z 1000-1200) and the new-version card (z 900).
const Z = 2000

const CSS = `
@keyframes ol-in { from { opacity: 0 } to { opacity: 1 } }
@keyframes ol-grow { from { transform: scale(1) } to { transform: scale(3.5) } }
@keyframes ol-vanish { to { opacity: 0 } }
@keyframes ol-clear {
  to { background-color: transparent; backdrop-filter: blur(0); -webkit-backdrop-filter: blur(0) }
}
/* The page shows through, blurred and lightly tinted. A browser without
   backdrop-filter would show it sharp, so it gets the solid page colour. */
.ol-overlay { background-color: var(--page-bg) }
@supports ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .ol-overlay {
    background-color: var(--page-bg-a12);
    backdrop-filter: blur(10px);
    -webkit-backdrop-filter: blur(10px);
  }
}
.ol-logo {
  animation: ol-in 300ms ease-out both; will-change: transform, opacity;
  filter: drop-shadow(0 2px 14px var(--shade-a35));
}
.ol-exit { animation: ol-clear 420ms cubic-bezier(0.4, 0, 0.2, 1) 180ms forwards }
.ol-exit .ol-logo {
  animation:
    ol-grow 600ms cubic-bezier(0.55, 0, 1, 0.45) forwards,
    ol-vanish 520ms cubic-bezier(0.4, 0, 0.9, 0.6) forwards;
}
.ol-exit-reduced { animation: ol-vanish 200ms ease-out forwards }
`

const S: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed', inset: 0, zIndex: Z,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  logo: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px' },
  // The sign-in word's look, but its colour follows the page: white on Dark,
  // near-black on Light (the sign-in hero keeps it white as a dark island).
  word: { ...authStyles.logoText, fontSize: '34px', color: 'var(--text-max)' },
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

type Phase = 'shown' | 'leaving' | 'gone'

export default function OpeningLogo({
  authLoading,
  enabled = ON_BY_DEFAULT,
  now = Date.now,
  quietMs = 300,
  minMs = 500,
  capMs = 4000,
  exitMs = 600,
  reducedExitMs = 200,
  inflight = REAL_INFLIGHT,
}: Props) {
  const [phase, setPhase] = useState<Phase>('shown')
  const [reduced, setReduced] = useState(false)

  // Read by the timers at the moment they fire, so the one mount effect never
  // has to re-run (and restart the clock) when a prop changes.
  const authRef = useRef(authLoading)
  authRef.current = authLoading
  const cfg = useRef({ now, quietMs, minMs, capMs, exitMs, reducedExitMs, inflight })
  cfg.current = { now, quietMs, minMs, capMs, exitMs, reducedExitMs, inflight }
  const evaluateRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!enabled) return
    const c = cfg.current
    const start = c.now()
    let alive = true
    let leaving = false
    let quiet: number | undefined
    let exit: number | undefined

    const unsubscribe = c.inflight.subscribe(() => evaluate())
    const cap = window.setTimeout(() => leave(), c.capMs)

    function leave() {
      if (!alive || leaving) return
      leaving = true
      window.clearTimeout(cap)
      window.clearTimeout(quiet)
      unsubscribe()
      const r = prefersReducedMotion()
      setReduced(r)
      setPhase('leaving')
      exit = window.setTimeout(() => { if (alive) setPhase('gone') }, r ? c.reducedExitMs : c.exitMs)
    }

    const ready = () => !authRef.current && c.inflight.count() === 0

    // Every change restarts the quiet window from now; the minimum on screen
    // is counted from when the overlay appeared.
    function evaluate() {
      if (!alive || leaving) return
      window.clearTimeout(quiet)
      quiet = undefined
      if (!ready()) return
      const delay = Math.max(c.quietMs, start + c.minMs - c.now())
      quiet = window.setTimeout(() => { if (ready()) leave() }, delay)
    }

    evaluateRef.current = evaluate
    evaluate()

    return () => {
      alive = false
      evaluateRef.current = () => {}
      window.clearTimeout(cap)
      window.clearTimeout(quiet)
      window.clearTimeout(exit)
      if (!leaving) unsubscribe()
    }
  }, [enabled])

  useEffect(() => { evaluateRef.current() }, [authLoading])

  if (!enabled || phase === 'gone') return null

  const exitClass = phase === 'leaving' ? (reduced ? ' ol-exit-reduced' : ' ol-exit') : ''
  const className = 'ol-overlay' + exitClass
  return (
    <div
      data-testid="opening-logo"
      aria-hidden="true"
      className={className}
      style={{ ...S.overlay, pointerEvents: phase === 'leaving' ? 'none' : 'auto' }}
    >
      <style>{CSS}</style>
      <div className="ol-logo" style={S.logo}>
        <LogoMark size={72} />
        <div style={S.word}>{brand.logo[0]}<span style={authStyles.logoAccent}>{brand.logo[1]}</span></div>
      </div>
    </div>
  )
}
