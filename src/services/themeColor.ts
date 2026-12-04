/**
 * The theme, in small pieces (Mintflow's
 * docs/superpowers/specs/2026-12-04-themes-design.md, ported by
 * docs/superpowers/plans/2026-12-05-teme.md).
 *
 * The theme is an attribute on <html>: `data-theme="dark"` or `"light"`, which
 * selects a block of tokens in src/theme.css. The choice is kept per browser
 * in localStorage under `app.theme`; the default is dark.
 *
 * `themeFromStored` is the whole decision. The pre-paint script in
 * public/index.html repeats it -- an inline script cannot import -- so the
 * theme is on <html> before the first paint and a light user never sees a
 * dark frame. Change one, change the other: themeColor.test.ts runs that
 * script against the same cases.
 */

export type Theme = 'dark' | 'light'

export const THEME_KEY = 'app.theme'

/** What a stored value means: light only for exactly `'light'`; anything else is dark. */
export function themeFromStored(stored: string | null): Theme {
  return stored === 'light' ? 'light' : 'dark'
}

/** The stored theme. Dark when nothing, junk, or storage that cannot be read. */
export function readStoredTheme(storage: Pick<Storage, 'getItem'> | null = safeLocalStorage()): Theme {
  try {
    return themeFromStored(storage ? storage.getItem(THEME_KEY) : null)
  } catch {
    return 'dark'
  }
}

/** Puts the theme on <html>, and nothing else: no choice is recorded. */
export function showTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme)
}

/** Puts the theme on <html> and remembers it: the person chose it. A refused write still applies it. */
export function applyTheme(theme: Theme, storage: Pick<Storage, 'setItem'> | null = safeLocalStorage()): void {
  showTheme(theme)
  try {
    storage?.setItem(THEME_KEY, theme)
  } catch {
    // Private mode or a full quota: the theme holds for this page load.
  }
}

/**
 * The current theme's value of a token, for the rare colour that must be read
 * in JavaScript (a canvas, a computed blend). Everything else uses
 * `'var(--token)'` directly. `''` when the token is not defined.
 */
export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/**
 * A colour held in a variable, at an alpha. It replaces a hex alpha appended
 * to the variable (`${colour}1F`), which breaks silently once the colour is a
 * `'var(--token)'`. `pct` is the old hex alpha / 255, in percent, to two
 * decimals ('12.16%' for `1F`): it rounds back to the same 8-bit alpha, so
 * the pixel is the same. The recipe is in the token map, "Colours built in
 * code".
 */
export function withAlpha(colour: string, pct: string): string {
  return `color-mix(in srgb, ${colour} ${pct}, transparent)`
}

function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}
