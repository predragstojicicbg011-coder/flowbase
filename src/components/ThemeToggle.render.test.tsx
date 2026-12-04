import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { ThemeProvider, useTheme } from './ThemeProvider'
import ThemeToggle, { TOGGLE_STRIP } from './ThemeToggle'

/**
 * The theme toggle (Mintflow's
 * docs/superpowers/specs/2026-12-04-themes-design.md, ported by
 * docs/superpowers/plans/2026-12-05-teme.md): a top-right button that
 * names, and shows, the theme it switches to (Svetla tema / Tamna tema); the switch
 * runs inside a view transition (the page turn) when the browser has one and
 * the person has not asked for less motion, and directly otherwise.
 */

type Doc = Document & { startViewTransition?: (cb: () => void) => unknown }

function setReducedMotion(reduce: boolean | null) {
  if (reduce === null) {
    delete (window as { matchMedia?: unknown }).matchMedia
    return
  }
  Object.defineProperty(window, 'matchMedia', {
    configurable: true, writable: true,
    value: (q: string) => ({
      matches: reduce && q.includes('prefers-reduced-motion'), media: q,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
    }),
  })
}

function setViewTransition(fn: ((cb: () => void) => unknown) | null) {
  if (fn) (document as Doc).startViewTransition = fn
  else delete (document as Doc).startViewTransition
}

function Shown() {
  const { theme } = useTheme()
  return <div data-testid="theme">{theme}</div>
}

const mount = () => render(<ThemeProvider><ThemeToggle /><Shown /></ThemeProvider>)
const theme = () => screen.getByTestId('theme').textContent
const attr = () => document.documentElement.getAttribute('data-theme')

beforeEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-theme')
  setReducedMotion(null)
  setViewTransition(null)
})
afterAll(() => {
  setReducedMotion(null)
  setViewTransition(null)
})

describe('ThemeProvider', () => {
  it('starts dark when nothing is stored, and puts it on <html>', () => {
    mount()
    expect(theme()).toBe('dark')
    expect(attr()).toBe('dark')
  })

  it('writes nothing to storage until the person toggles', () => {
    mount()
    expect(localStorage.getItem('app.theme')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Svetla tema' }))
    expect(localStorage.getItem('app.theme')).toBe('light')
  })

  it('starts from the stored choice', () => {
    localStorage.setItem('app.theme', 'light')
    mount()
    expect(theme()).toBe('light')
    expect(attr()).toBe('light')
  })
})

describe('ThemeToggle', () => {
  it('names and shows the theme it switches to, and flips when pressed', () => {
    mount()
    const button = screen.getByRole('button', { name: 'Svetla tema' })
    expect(button.getAttribute('title')).toBe('Svetla tema')
    expect(button.textContent).toBe('☀')

    fireEvent.click(button)
    expect(theme()).toBe('light')
    expect(attr()).toBe('light')
    expect(localStorage.getItem('app.theme')).toBe('light')
    const back = screen.getByRole('button', { name: 'Tamna tema' })
    expect(back.textContent).toBe('☾')

    fireEvent.click(back)
    expect(theme()).toBe('dark')
    expect(attr()).toBe('dark')
    expect(screen.getByRole('button', { name: 'Svetla tema' })).toBeTruthy()
  })

  it('turns the page inside a view transition when the browser has one', () => {
    setReducedMotion(false)
    const vt = jest.fn((cb: () => void) => { cb(); return { finished: Promise.resolve() } })
    setViewTransition(vt)
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Svetla tema' }))
    expect(vt).toHaveBeenCalledTimes(1)
    expect(theme()).toBe('light')
    expect(attr()).toBe('light')
  })

  it('keeps the second of two clicks made during one transition', () => {
    setReducedMotion(false)
    // The browser runs the update later, after it has captured the old page.
    const pending: Array<() => void> = []
    const vt = jest.fn((cb: () => void) => { pending.push(cb); return {} })
    setViewTransition(vt)
    mount()
    const button = screen.getByRole('button', { name: 'Svetla tema' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(vt).toHaveBeenCalledTimes(2)
    act(() => { pending.forEach(cb => cb()) })
    // Light, then back: the second click is not swallowed by the first.
    expect(theme()).toBe('dark')
    expect(attr()).toBe('dark')
    expect(localStorage.getItem('app.theme')).toBe('dark')
  })

  it('switches directly when there is no view transition', () => {
    setReducedMotion(false)
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Svetla tema' }))
    expect(theme()).toBe('light')
    expect(attr()).toBe('light')
  })

  it('switches directly under reduced motion, even with a view transition', () => {
    setReducedMotion(true)
    const vt = jest.fn((cb: () => void) => { cb(); return {} })
    setViewTransition(vt)
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Svetla tema' }))
    expect(vt).not.toHaveBeenCalled()
    expect(theme()).toBe('light')
    expect(attr()).toBe('light')
  })

  it('sits top-right, above the page and below the dialogs', () => {
    mount()
    const s = screen.getByRole('button', { name: 'Svetla tema' }).style
    expect(s.position).toBe('fixed')
    expect(s.top).toBe('12px')
    expect(s.right).toBe('16px')
    const z = Number(s.zIndex)
    expect(z).toBeGreaterThan(0)
    expect(z).toBeLessThan(1000)
    expect(z).toBe(950)
  })

  it('paints from tokens, which the style shim keeps', () => {
    mount()
    const s = screen.getByRole('button', { name: 'Svetla tema' }).style
    expect(s.background).toBe('var(--surface)')
    expect(s.border).toBe('1px solid var(--border-strong)')
    expect(s.color).toBe('var(--text-2)')
  })

  it('fits in the strip: its bottom edge is above a page header padded 24px below the strip', () => {
    mount()
    const s = screen.getByRole('button', { name: 'Svetla tema' }).style
    expect(TOGGLE_STRIP).toBe('24px')
    const bottom = parseFloat(s.top) + parseFloat(s.height)
    expect(bottom).toBe(42)
    expect(bottom).toBeLessThan(parseFloat(TOGGLE_STRIP) + 24)
  })
})
