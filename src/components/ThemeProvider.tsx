import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { applyTheme, readStoredTheme, showTheme } from '../services/themeColor'
import type { Theme } from '../services/themeColor'

/**
 * The app's theme (Mintflow's
 * docs/superpowers/specs/2026-12-04-themes-design.md, ported by
 * docs/superpowers/plans/2026-12-05-teme.md).
 *
 * It starts from the stored choice -- the same one the pre-paint script in
 * public/index.html already put on <html> -- and keeps <html data-theme> in
 * step with it. Only a toggle writes localStorage: a person who never chose
 * has nothing stored, which stays distinguishable from having chosen Dark.
 * Because the attribute is on <html>, dialogs and portals rendered outside
 * #root follow it too.
 *
 * `toggle` turns the page: inside `document.startViewTransition`, the new
 * theme sweeps in from the top-right corner (the animation is in
 * src/theme.css). With no View Transitions API, or when the person has asked
 * for reduced motion, it simply switches.
 */

interface ThemeContextValue {
  theme: Theme
  toggle: () => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

type ViewTransitionDocument = Document & { startViewTransition?: (update: () => void) => unknown }

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme())
  // The theme the latest toggle asked for. A view transition runs its update
  // later, so two quick clicks would both read the same `theme` and the
  // second would be lost; this is read and moved forward at the click itself.
  const latest = useRef<Theme>(theme)

  useEffect(() => { showTheme(theme) }, [theme])

  const toggle = useCallback(() => {
    const next: Theme = latest.current === 'dark' ? 'light' : 'dark'
    latest.current = next
    const doc = document as ViewTransitionDocument
    if (typeof doc.startViewTransition === 'function' && !prefersReducedMotion()) {
      // The browser snapshots the old page, runs this, then snapshots the new
      // one: the attribute and the toggle's own icon must both have changed
      // before it returns, hence flushSync.
      doc.startViewTransition(() => {
        applyTheme(next)
        flushSync(() => setTheme(next))
      })
    } else {
      applyTheme(next)
      setTheme(next)
    }
  }, [])

  const value = useMemo(() => ({ theme, toggle }), [theme, toggle])
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext)
  if (!value) throw new Error('useTheme must be used inside <ThemeProvider>')
  return value
}
