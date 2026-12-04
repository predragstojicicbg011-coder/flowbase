import fs from 'fs'
import path from 'path'
import { THEME_KEY, applyTheme, cssVar, readStoredTheme, showTheme, themeFromStored, withAlpha } from './themeColor'

/**
 * The theme's small pieces (Mintflow's
 * docs/superpowers/specs/2026-12-04-themes-design.md, ported by
 * docs/superpowers/plans/2026-12-05-teme.md):
 * what a stored choice means, how a theme is applied, and the pre-paint
 * script in public/index.html, which cannot import this module and so
 * repeats `themeFromStored` -- run here against the same cases.
 */

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('style')
})

describe('themeFromStored', () => {
  it('is light only for exactly "light"', () => {
    expect(themeFromStored('light')).toBe('light')
    expect(themeFromStored('dark')).toBe('dark')
  })

  it('defaults to dark for nothing and for junk', () => {
    for (const v of [null, '', 'LIGHT', ' light', 'blue', '"light"', 'true']) expect(themeFromStored(v)).toBe('dark')
  })
})

describe('readStoredTheme', () => {
  it('reads app.theme', () => {
    expect(THEME_KEY).toBe('app.theme')
    localStorage.setItem('app.theme', 'light')
    expect(readStoredTheme()).toBe('light')
  })

  it('defaults to dark when nothing is stored, or junk is', () => {
    expect(readStoredTheme()).toBe('dark')
    localStorage.setItem('app.theme', 'sepia')
    expect(readStoredTheme()).toBe('dark')
  })

  it('defaults to dark when storage cannot be read', () => {
    const broken = { getItem: () => { throw new Error('denied') } }
    expect(readStoredTheme(broken)).toBe('dark')
  })
})

describe('showTheme', () => {
  it('sets data-theme on <html> and stores nothing', () => {
    showTheme('light')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(localStorage.getItem('app.theme')).toBeNull()
  })
})

describe('applyTheme', () => {
  it('sets data-theme on <html> and stores the choice', () => {
    applyTheme('light')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(localStorage.getItem('app.theme')).toBe('light')
    applyTheme('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(localStorage.getItem('app.theme')).toBe('dark')
  })

  it('still sets the attribute when storage refuses the write', () => {
    const broken = { setItem: () => { throw new Error('quota') } }
    applyTheme('light', broken)
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
  })
})

describe('cssVar', () => {
  it('reads a custom property of the root, trimmed', () => {
    document.documentElement.style.setProperty('--probe', '  #123456 ')
    expect(cssVar('--probe')).toBe('#123456')
    expect(cssVar('--absent')).toBe('')
  })
})

describe('withAlpha', () => {
  it('mixes the colour with transparent, so a var() keeps working', () => {
    expect(withAlpha('var(--blue)', '12.16%')).toBe('color-mix(in srgb, var(--blue) 12.16%, transparent)')
  })

  it('takes the percentages the batches use, each rounding back to its hex alpha', () => {
    // The token map's table: hex alpha -> P. P x 255 must round to the same byte.
    const table: Array<[string, number]> = [['08', 3.14], ['18', 9.41], ['1A', 10.2], ['1F', 12.16], ['22', 13.33],
      ['30', 18.82], ['40', 25.1], ['44', 26.67], ['55', 33.33]]
    for (const [hex, pct] of table) expect(Math.round(pct * 255 / 100)).toBe(parseInt(hex, 16))
  })
})

describe('the pre-paint script in public/index.html', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', '..', 'public', 'index.html'), 'utf8')
  const head = html.slice(0, html.indexOf('</head>'))
  const scripts = [...head.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
  const prePaint = scripts.find(s => s.includes('app.theme'))

  it('is an inline script in <head>, so it runs before the first paint', () => {
    expect(prePaint).toBeDefined()
  })

  it('decides exactly as themeFromStored does', () => {
    for (const stored of [null, 'light', 'dark', 'LIGHT', 'junk']) {
      localStorage.clear()
      if (stored !== null) localStorage.setItem('app.theme', stored)
      document.documentElement.removeAttribute('data-theme')
      // eslint-disable-next-line no-new-func
      new Function(prePaint!)()
      expect(document.documentElement.getAttribute('data-theme')).toBe(themeFromStored(stored))
    }
  })

  it('falls back to dark when storage throws', () => {
    const spy = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    try {
      // eslint-disable-next-line no-new-func
      new Function(prePaint!)()
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    } finally {
      spy.mockRestore()
    }
  })
})
