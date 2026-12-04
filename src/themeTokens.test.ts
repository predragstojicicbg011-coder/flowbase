import fs from 'fs'
import path from 'path'

/**
 * The two theme blocks of src/theme.css, read as data (Mintflow's
 * docs/superpowers/specs/2026-12-04-themes-token-map.md, and FlowBase's own
 * docs/superpowers/specs/2026-12-05-teme-tokeni.md).
 *
 *   - Both blocks declare the same tokens, so no token falls back to Dark
 *     inside a Light page.
 *   - Every token FlowBase's theme.css held before the themes work keeps its
 *     value: Dark is the look the app always had.
 *   - src/index.css declares no colour token, which would override the Light
 *     block (same specificity, later in the cascade).
 *   - The Light pairs the token map's contrast table records reach WCAG AA,
 *     so a later edit to a Light value cannot quietly undo one.
 */

const CSS = fs.readFileSync(path.join(__dirname, 'theme.css'), 'utf8').replace(/\r\n/g, '\n')

function block(selector: string): Record<string, string> {
  const start = CSS.indexOf(selector)
  if (start < 0) throw new Error(`no ${selector} block in theme.css`)
  const end = CSS.indexOf('\n}', start)
  const out: Record<string, string> = {}
  for (const m of Array.from(CSS.slice(start, end).matchAll(/(--[\w-]+):\s*([^;]+);/g))) out[m[1]] = m[2].trim()
  return out
}

const DARK = block(':root,\n[data-theme="dark"] {')
const LIGHT = block('[data-theme="light"] {')
const ROOT = block(':root {')

type RGBA = [number, number, number, number]

function parse(value: string): RGBA {
  const v = value.trim()
  let m = v.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i)
  if (m) {
    const n = parseInt(m[1], 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, m[2] ? parseInt(m[2], 16) / 255 : 1]
  }
  m = v.match(/^rgba?\(([^)]+)\)$/)
  if (m) {
    const p = m[1].split(',').map(Number)
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]
  }
  throw new Error(`not a colour: ${value}`)
}

const light = (token: string): RGBA => {
  const v = LIGHT[token]
  if (!v) throw new Error(`${token} has no Light value`)
  return parse(v)
}

/** `top` at its own alpha (times `opacity`) over an opaque `under`. */
function over(top: RGBA, under: RGBA, opacity = 1): RGBA {
  const a = top[3] * opacity
  return [0, 1, 2].map(i => top[i] * a + under[i] * (1 - a)).concat(1) as RGBA
}

function luminance([r, g, b]: RGBA): number {
  const f = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function ratio(fg: RGBA, bg: RGBA, opacity = 1): number {
  const solid = over(fg, bg, opacity)
  const [a, b] = [luminance(solid), luminance(bg)]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

const SURFACES = ['--surface', '--page-bg', '--surface-2']

describe('the theme blocks', () => {
  it('declare the same tokens in Dark and in Light', () => {
    expect(Object.keys(LIGHT).sort()).toEqual(Object.keys(DARK).sort())
  })

  it('keep the Dark values FlowBase had before the themes work (theme.css at 065fb66)', () => {
    // All 54 names theme.css declared then: 40 colours, read from the Dark block...
    const colours: [string, string][] = [
      ['--amber', '#F5A623'], ['--amber-bg', 'rgba(245,166,35,0.13)'], ['--blue', '#4EA8FF'],
      ['--blue-bg', 'rgba(78,168,255,0.13)'], ['--border', 'rgba(255,255,255,0.075)'],
      ['--border-strong', 'rgba(255,255,255,0.14)'], ['--card-shadow', '0 4px 20px rgba(0,0,0,0.4)'],
      ['--green', '#00D47E'], ['--green-bg', 'rgba(0,212,126,0.12)'], ['--green-dk', '#009A5C'],
      ['--nav-active-bg', 'rgba(0,212,126,0.10)'], ['--nav-icon', 'rgba(255,255,255,0.30)'],
      ['--nav-icon-active', '#00D47E'], ['--nav-text', 'rgba(255,255,255,0.44)'],
      ['--nav-text-active', '#FFFFFF'], ['--page-bg', '#060E1A'],
      ['--pill-amber-bg', 'rgba(245,166,35,0.12)'], ['--pill-amber-fg', '#F5A623'],
      ['--pill-blue-bg', 'rgba(78,168,255,0.12)'], ['--pill-blue-fg', '#4EA8FF'],
      ['--pill-green-bg', 'rgba(0,212,126,0.12)'], ['--pill-green-fg', '#00D47E'],
      ['--pill-neutral-bg', 'rgba(255,255,255,0.06)'], ['--pill-neutral-fg', 'rgba(255,255,255,0.45)'],
      ['--pill-pink-bg', 'rgba(244,114,182,0.12)'], ['--pill-pink-fg', '#F472B6'],
      ['--pill-purple-bg', 'rgba(167,139,250,0.12)'], ['--pill-purple-fg', '#A78BFA'],
      ['--pill-red-bg', 'rgba(255,91,90,0.12)'], ['--pill-red-fg', '#FF5B5A'], ['--red', '#FF5B5A'],
      ['--red-bg', 'rgba(255,91,90,0.13)'], ['--red-dk', '#CC2929'], ['--sidebar-bg', '#0A1525'],
      ['--sidebar-border', 'rgba(255,255,255,0.055)'], ['--surface', '#0D1B2C'], ['--surface-2', '#111F30'],
      ['--text-1', '#DCE9F6'], ['--text-2', '#7A9BB8'], ['--text-3', 'rgba(255,255,255,0.30)'],
    ]
    // ...and 14 that are not colours, read from the :root block both themes share.
    const others: [string, string][] = [
      ['--card-pad', '1.1rem 1.2rem'], ['--display-font', "'DM Serif Display', Georgia, serif"],
      ['--duration', '0.15s'], ['--ease-out', 'cubic-bezier(0.25, 0.46, 0.45, 0.94)'],
      ['--font-body', "'Inter', system-ui, sans-serif"],
      ['--font-display', "'DM Serif Display', Georgia, serif"],
      ['--font-mono', "'DM Mono', 'Fira Mono', monospace"],
      ['--num-font', "'DM Mono', 'Fira Mono', monospace"], ['--num-size', '27px'],
      ['--page-pad', '24px 28px'], ['--radius-full', '9999px'], ['--radius-md', '10px'],
      ['--radius-sm', '8px'], ['--sidebar-width', '208px'],
    ]
    expect(colours.length + others.length).toBe(54)
    for (const [token, value] of colours) expect([token, DARK[token]]).toEqual([token, value])
    for (const [token, value] of others) expect([token, ROOT[token]]).toEqual([token, value])
  })

  it('leave src/index.css no colour token to declare, so none overrides the Light block', () => {
    const index = fs.readFileSync(path.join(__dirname, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const declared = Array.from(index.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g))
    expect(declared.length).toBeGreaterThan(0)
    expect(declared.filter(m => /#|rgba?\(/.test(m[2])).map(m => m[1])).toEqual([])
    // Each name it does declare is one theme.css declares with the same value.
    for (const m of declared) expect([m[1], ROOT[m[1]]]).toEqual([m[1], m[2].trim()])
  })
})

describe('Light reaches AA (WCAG 2.x)', () => {
  // Text tokens, on every Light surface: 4.5:1.
  const TEXT = [
    '--text-1', '--text-2', '--text-3', '--text-4', '--text-soft', '--text-soft-2', '--text-strong', '--text-max',
    '--green', '--red', '--amber', '--blue', '--blue-soft', '--violet', '--violet-soft', '--violet-strong',
    '--periwinkle', '--periwinkle-soft', '--mint', '--lavender', '--salmon', '--yellow', '--gold', '--gold-2',
    '--red-soft', '--red-muted', '--red-strong', '--pill-green-fg', '--pill-red-fg', '--pill-amber-fg',
    '--pill-blue-fg', '--pill-purple-fg', '--pill-pink-fg', '--chart-text', '--chart-amber',
    '--spend-left', '--spend-right', '--green-a80', '--violet-a80', '--blue-a80',
    '--entity-constel', '--entity-const', '--entity-sfbc', '--entity-social',
  ]
  it.each(TEXT)('%s on surface, page and surface-2', token => {
    for (const s of SURFACES) expect(ratio(light(token), light(s))).toBeGreaterThanOrEqual(4.5)
  })

  // Accents on their own strongest background tint (0.15) over every surface.
  it.each([['--green', '--green-a15'], ['--red', '--red-a15'], ['--amber', '--amber-a15'],
    ['--blue', '--blue-a15'], ['--violet', '--violet-a15'], ['--text-2', '--text-2-a15']])(
    '%s on %s', (fg, tint) => {
      for (const s of SURFACES) expect(ratio(light(fg), over(light(tint), light(s)))).toBeGreaterThanOrEqual(4.5)
    })

  // Text drawn at an opacity of its own, on the surface it sits on.
  it.each([['--amber-faded', 0.8], ['--chart-text-faded', 0.8]] as [string, number][])(
    '%s at opacity %s', (token, opacity) => {
      for (const s of SURFACES) expect(ratio(light(token), light(s), opacity)).toBeGreaterThanOrEqual(4.5)
    })

  it('--blue-soft at 0.85 on its note tint (the timesheet and payroll notes)', () => {
    for (const s of SURFACES) {
      const note = over(light('--blue-a07'), light(s))
      expect(ratio(light('--blue-soft'), note, 0.85)).toBeGreaterThanOrEqual(4.5)
    }
  })

  // White, or near-black, ON a fill.
  it.each([
    ['--on-accent', '--green'], ['--on-accent', '--red'], ['--on-accent', '--amber'],
    ['--on-accent', '--blue'], ['--on-accent', '--violet'], ['--on-accent', '--periwinkle'],
    ['--on-bar-muted', '--chart-muted'],
  ])('%s on a %s fill', (fg, fill) => {
    expect(ratio(light(fg), light(fill))).toBeGreaterThanOrEqual(4.5)
  })

  it('the SpendPanels bar labels on their bars, drawn at 0.92 over every surface', () => {
    for (const [fg, bar] of [['--on-bar-dark', '--spend-left'], ['--on-bar-amber', '--spend-right']]) {
      for (const s of SURFACES) expect(ratio(light(fg), over(light(bar), light(s), 0.92))).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('the active sub-tab count on Revenue: violet on its count chip', () => {
    expect(ratio(light('--violet'), light('--violet-count-bg'))).toBeGreaterThanOrEqual(4.5)
  })

  // Lines and marks: 3:1 (WCAG 1.4.11).
  it.each(['--ink-line-a20', '--ink-line-a30', '--chart-muted', '--chart-teal', '--chart-green',
    '--chart-blue', '--chart-red', '--chart-annuity', '--logo-dot'])('%s on every surface', token => {
    for (const s of SURFACES) expect(ratio(light(token), light(s))).toBeGreaterThanOrEqual(3)
  })
})
