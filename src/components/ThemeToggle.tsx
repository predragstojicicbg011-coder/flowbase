import React from 'react'
import { useTheme } from './ThemeProvider'

/**
 * The theme switch in the top-right corner of the app shell (Mintflow's
 * docs/superpowers/specs/2026-12-04-themes-design.md, ported by
 * docs/superpowers/plans/2026-12-05-teme.md). Small and quiet: a round
 * button whose icon, label and tooltip all name the theme it switches TO --
 * a sun and "Svetla tema" in Dark, a moon and "Tamna tema" in Light.
 *
 * Fixed in the corner, because the shell has no header of its own: each page
 * draws its own. It sits above the page and the new-version card (z 900) and
 * below every dialog overlay (z 1000-1200), so it never covers a dialog.
 * Its focus ring and hover are `.mf-theme-toggle` in src/index.css.
 *
 * Every page puts buttons in the top-right of its header (+ Novi partner,
 * + Novi projekat, ⬇ Izvezi, a period picker...), exactly where this sits. So
 * the shell reserves a strip above the pages, TOGGLE_STRIP tall, and the
 * toggle lives in it:
 * App.tsx pads <main> by it, and every page header starts below the toggle's
 * bottom edge (12 + 30 = 42px; a header starts at 24 + 24 = 48px or lower,
 * since every page pads its top by at least 24px). One rule for every page,
 * rather than a gap each page has to remember. The strip and the toggle come
 * and go together: App.tsx shows both behind SHOW_THEME_TOGGLE.
 */

const Z = 950

/** The strip above the pages that the toggle sits in (see above). */
export const TOGGLE_STRIP = '24px'

const S: React.CSSProperties = {
  position: 'fixed', top: '12px', right: '16px', zIndex: Z,
  width: '30px', height: '30px', padding: 0, borderRadius: '50%',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  background: 'var(--surface)', border: '1px solid var(--border-strong)',
  color: 'var(--text-2)', fontSize: '15px', lineHeight: 1, cursor: 'pointer',
  boxShadow: 'var(--card-shadow)',
}

export default function ThemeToggle() {
  const { theme, toggle } = useTheme()
  const target = theme === 'dark' ? 'light' : 'dark'
  const label = target === 'light' ? 'Svetla tema' : 'Tamna tema'
  return (
    <button type="button" className="mf-theme-toggle" style={S} onClick={toggle} aria-label={label} title={label}>
      <span aria-hidden="true">{target === 'light' ? '☀' : '☾'}</span>
    </button>
  )
}
