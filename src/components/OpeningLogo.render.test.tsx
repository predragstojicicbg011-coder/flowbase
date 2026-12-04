import React from 'react'
import { render, screen, act } from '@testing-library/react'
import OpeningLogo from './OpeningLogo'
import { brand } from '../config/brand'
import { trackedFetch, inflightCount } from '../services/inflight'

// `LogoMark` lives in Sidebar.tsx, which reaches the Supabase client through
// AuthContext. Nothing here talks to it.
jest.mock('../supabase', () => ({ supabase: {} }))

/** A request through the real counter, whose end the test decides. */
function request() {
  let resolve!: (r: Response) => void
  let reject!: (e: unknown) => void
  const ac = new AbortController()
  const inner = ((_i: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((res, rej) => {
    resolve = res
    reject = rej
    init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
  })) as typeof fetch
  let p!: Promise<unknown>
  act(() => { p = trackedFetch(inner)('https://x.test/rest/v1/t', { signal: ac.signal }).catch(() => {}) })
  return {
    resolve: async () => { await act(async () => { resolve({} as Response); await p }) },
    fail: async () => { await act(async () => { reject(new TypeError('Failed to fetch')); await p }) },
    abort: async () => { await act(async () => { ac.abort(); await p }) },
  }
}

const overlay = () => screen.queryByTestId('opening-logo')
const leaving = () => {
  const el = overlay()
  return !!el && (el.classList.contains('ol-exit') || el.classList.contains('ol-exit-reduced'))
}
const advance = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })

describe('OpeningLogo', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    expect(inflightCount()).toBe(0)
  })
  afterEach(() => {
    jest.useRealTimers()
    delete (window as any).matchMedia
  })

  it('is off by default in tests: renders nothing, sets no timer', () => {
    const { container } = render(<OpeningLogo authLoading={false} />)
    expect(container.innerHTML).toBe('')
    expect(jest.getTimerCount()).toBe(0)
  })

  it('enabled={false} renders nothing, sets no timer and listens to nothing', () => {
    const subscribe = jest.fn(() => () => {})
    const { container } = render(
      <OpeningLogo enabled={false} authLoading={false} inflight={{ count: () => 0, subscribe }} />,
    )
    expect(container.innerHTML).toBe('')
    expect(jest.getTimerCount()).toBe(0)
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('blurs the page behind the logo rather than covering it, with a solid fallback', () => {
    render(<OpeningLogo enabled authLoading />)
    const el = overlay()!
    expect(el.classList.contains('ol-overlay')).toBe(true)
    // No inline background: the class decides, so the blur is not painted over.
    expect(el.style.background).toBe('')
    expect(el.style.backgroundColor).toBe('')
    const css = el.querySelector('style')!.textContent!
    expect(css).toMatch(/@supports[^{]*backdrop-filter[^{]*\{\s*\.ol-overlay\s*\{[^}]*backdrop-filter:\s*blur\(10px\)/)
    expect(css).toMatch(/\.ol-overlay \{ background-color: var\(--page-bg\) \}/)
    // The tint and the logo's shadow are theme tokens too, not literals.
    expect(css).toMatch(/\.ol-overlay\s*\{[^}]*background-color:\s*var\(--page-bg-a12\)/)
    expect(css).toMatch(/drop-shadow\([^)]*var\(--shade-a35\)\)/)
    expect(css).not.toMatch(/#[0-9A-Fa-f]{3,8}\b|rgba?\(/)
  })

  it('shows the logo and wordmark, hidden from assistive tech, blocking the pointer, with nothing focusable', () => {
    render(<OpeningLogo enabled authLoading />)
    const el = overlay()!
    expect(el).toBeTruthy()
    expect(el.getAttribute('aria-hidden')).toBe('true')
    expect(el.style.pointerEvents).toBe('auto')
    expect(el.querySelector('svg')).toBeTruthy()
    expect(el.querySelector('.ol-logo')!.textContent).toBe(brand.logo[0] + brand.logo[1])
    expect(el.querySelector('button, a, input, [tabindex]')).toBeNull()
  })

  // Review Focus 1
  it('a request that fails lets it leave after the quiet window, not at the cap', async () => {
    render(<OpeningLogo enabled authLoading={false} />)
    const r = request()
    advance(1000)
    expect(leaving()).toBe(false)
    await r.fail()
    expect(inflightCount()).toBe(0)
    advance(299)
    expect(leaving()).toBe(false)
    advance(1)
    expect(leaving()).toBe(true)
  })

  // Review Focus 1
  it('a request that is aborted lets it leave after the quiet window, not at the cap', async () => {
    render(<OpeningLogo enabled authLoading={false} />)
    const r = request()
    advance(1000)
    expect(leaving()).toBe(false)
    await r.abort()
    expect(inflightCount()).toBe(0)
    advance(299)
    expect(leaving()).toBe(false)
    advance(1)
    expect(leaving()).toBe(true)
  })

  // Review Focus 2
  it('a slow page: at 4 s it leaves with requests still in flight, then is removed', async () => {
    render(<OpeningLogo enabled authLoading={false} />)
    const r = request()
    advance(3999)
    expect(leaving()).toBe(false)
    expect(overlay()!.style.pointerEvents).toBe('auto')
    advance(1)
    expect(leaving()).toBe(true)
    expect(overlay()!.classList.contains('ol-exit')).toBe(true)
    expect(overlay()!.style.pointerEvents).toBe('none')
    advance(599)
    expect(overlay()).toBeTruthy()
    advance(1)
    expect(overlay()).toBeNull()
    expect(jest.getTimerCount()).toBe(0)
    await r.resolve()
  })

  it('at 4 s it leaves even while auth is still loading', () => {
    render(<OpeningLogo enabled authLoading />)
    advance(3999)
    expect(leaving()).toBe(false)
    advance(1)
    expect(leaving()).toBe(true)
  })

  // Review Focus 3
  it('signed out: auth resolves with no requests, it leaves at the 500 ms minimum and reveals the sign-in screen', () => {
    const { rerender } = render(
      <>
        <OpeningLogo enabled authLoading />
        <button>Sign in</button>
      </>,
    )
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
    advance(100)
    rerender(
      <>
        <OpeningLogo enabled authLoading={false} />
        <button>Sign in</button>
      </>,
    )
    // The quiet window alone would end at 400 ms; the minimum holds it to 500.
    advance(399)
    expect(leaving()).toBe(false)
    advance(1)
    expect(leaving()).toBe(true)
    advance(600)
    expect(overlay()).toBeNull()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
  })

  it('waits for auth: no requests, but it stays while auth is loading', () => {
    const { rerender } = render(<OpeningLogo enabled authLoading />)
    advance(2000)
    expect(leaving()).toBe(false)
    rerender(<OpeningLogo enabled authLoading={false} />)
    advance(299)
    expect(leaving()).toBe(false)
    advance(1)
    expect(leaving()).toBe(true)
  })

  // Review Focus 4
  it('a request that starts inside the quiet window resets it; a burst does not let it leave midway', async () => {
    render(<OpeningLogo enabled authLoading={false} />)
    const a = request()
    advance(100)
    await a.resolve()           // quiet would end at 500 (the minimum)
    advance(350)                // t = 450
    const b = request()         // a dependent query starts inside the window
    advance(50)                 // t = 500
    expect(leaving()).toBe(false)
    advance(100)                // t = 600
    await b.resolve()           // a fresh window: ends at 900
    advance(150)                // t = 750
    const c = request()         // starts and ends inside the window
    await c.resolve()           // a fresh window again: ends at 1050
    advance(299)                // t = 1049
    expect(leaving()).toBe(false)
    advance(1)                  // t = 1050
    expect(leaving()).toBe(true)
  })

  // Review Focus 5
  it('unmounting while shown clears every timer and the listener; a later request end sets no state', async () => {
    const unsubscribe = jest.fn()
    let told: (() => void) | null = null
    const subscribe = jest.fn((cb: () => void) => { told = cb; return unsubscribe })
    let n = 1
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { unmount } = render(
        <OpeningLogo enabled authLoading={false} inflight={{ count: () => n, subscribe }} />,
      )
      expect(subscribe).toHaveBeenCalledTimes(1)
      advance(200)
      unmount()
      expect(unsubscribe).toHaveBeenCalledTimes(1)
      expect(jest.getTimerCount()).toBe(0)
      // A late notification from a request still on the wire changes nothing.
      n = 0
      act(() => { told!() })
      expect(jest.getTimerCount()).toBe(0)
      advance(5000)
      expect(errors).not.toHaveBeenCalled()
    } finally {
      errors.mockRestore()
    }
  })

  // Review Focus 5
  it('unmounting while it leaves clears the exit timer', () => {
    const { unmount } = render(<OpeningLogo enabled authLoading={false} />)
    advance(500)
    expect(leaving()).toBe(true)
    expect(jest.getTimerCount()).toBe(1)
    unmount()
    expect(jest.getTimerCount()).toBe(0)
  })

  it('once leaving, it stops listening and holds no timer but the exit', () => {
    const unsubscribe = jest.fn()
    render(
      <OpeningLogo enabled authLoading={false} inflight={{ count: () => 0, subscribe: () => unsubscribe }} />,
    )
    advance(500)
    expect(leaving()).toBe(true)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(jest.getTimerCount()).toBe(1)
  })

  it('under prefers-reduced-motion it uses the fade-only exit, removed after 200 ms', () => {
    ;(window as any).matchMedia = jest.fn((q: string) => ({
      matches: q === '(prefers-reduced-motion: reduce)',
      media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    }))
    render(<OpeningLogo enabled authLoading={false} />)
    advance(500)
    const el = overlay()!
    expect(el.classList.contains('ol-exit-reduced')).toBe(true)
    expect(el.classList.contains('ol-exit')).toBe(false)
    expect(el.style.pointerEvents).toBe('none')
    advance(199)
    expect(overlay()).toBeTruthy()
    advance(1)
    expect(overlay()).toBeNull()
  })

  it('without reduced motion it uses the flying exit', () => {
    ;(window as any).matchMedia = jest.fn((q: string) => ({
      matches: false,
      media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    }))
    render(<OpeningLogo enabled authLoading={false} />)
    advance(500)
    expect(overlay()!.classList.contains('ol-exit')).toBe(true)
    expect(overlay()!.classList.contains('ol-exit-reduced')).toBe(false)
  })

  it('timings and the clock can be overridden', () => {
    let t = 0
    render(
      <OpeningLogo enabled authLoading={false} now={() => t} quietMs={50} minMs={100} capMs={1000} exitMs={30} />,
    )
    t = 0
    advance(99)
    expect(leaving()).toBe(false)
    advance(1)
    expect(leaving()).toBe(true)
    advance(30)
    expect(overlay()).toBeNull()
  })
})
