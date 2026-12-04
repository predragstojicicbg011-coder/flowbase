import React from 'react'
import { render, screen, act, fireEvent } from '@testing-library/react'
import NewVersionNotice from './NewVersionNotice'

const COPY = 'Dostupna je nova verzija aplikacije.'
const A = ['/static/js/main.a.js']
const B = ['/static/js/main.b.js']

describe('NewVersionNotice', () => {
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => { jest.useRealTimers() })

  it('shows no card initially', () => {
    render(<NewVersionNotice enabled check={jest.fn().mockResolvedValue(null)} />)
    expect(screen.queryByText(COPY)).toBeNull()
  })

  it('shows the copy and Refresh after a check finds a new build', async () => {
    const check = jest.fn().mockResolvedValue(A)
    render(<NewVersionNotice enabled checkIntervalMs={1000} check={check} />)
    await act(async () => { jest.advanceTimersByTime(1000) })
    expect(screen.getByText(COPY)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Osveži' })).toBeTruthy()
    expect(screen.getByRole('status').getAttribute('aria-live')).toBe('polite')
    expect(screen.getByRole('button', { name: 'Zatvori' })).toBeTruthy()
  })

  it('Refresh reloads the page', async () => {
    const original = window.location
    const reload = jest.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, reload } })
    try {
      render(<NewVersionNotice enabled checkIntervalMs={1000} check={jest.fn().mockResolvedValue(A)} />)
      await act(async () => { jest.advanceTimersByTime(1000) })
      fireEvent.click(screen.getByRole('button', { name: 'Osveži' }))
      expect(reload).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('Dismiss hides it, the same build stays hidden, a different build shows it again', async () => {
    const check = jest.fn().mockResolvedValue(A)
    render(<NewVersionNotice enabled checkIntervalMs={1000} check={check} />)
    await act(async () => { jest.advanceTimersByTime(1000) })
    fireEvent.click(screen.getByRole('button', { name: 'Zatvori' }))
    expect(screen.queryByText(COPY)).toBeNull()

    await act(async () => { jest.advanceTimersByTime(1000) })
    expect(check).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(COPY)).toBeNull()

    check.mockResolvedValue(B)
    await act(async () => { jest.advanceTimersByTime(1000) })
    expect(screen.getByText(COPY)).toBeTruthy()
  })

  it('a visibilitychange to visible triggers a check', async () => {
    const check = jest.fn().mockResolvedValue(A)
    render(<NewVersionNotice enabled check={check} />)
    expect(check).not.toHaveBeenCalled()
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(check).toHaveBeenCalledTimes(1)
    expect(screen.getByText(COPY)).toBeTruthy()
  })

  it('a check returning null shows nothing', async () => {
    const check = jest.fn().mockResolvedValue(null)
    render(<NewVersionNotice enabled checkIntervalMs={1000} check={check} />)
    await act(async () => { jest.advanceTimersByTime(1000) })
    expect(check).toHaveBeenCalled()
    expect(screen.queryByText(COPY)).toBeNull()
  })

  it('unmount clears the interval and the listener', async () => {
    const check = jest.fn().mockResolvedValue(null)
    const removeSpy = jest.spyOn(document, 'removeEventListener')
    const { unmount } = render(<NewVersionNotice enabled checkIntervalMs={1000} check={check} />)
    unmount()
    expect(jest.getTimerCount()).toBe(0)
    expect(removeSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    await act(async () => {
      jest.advanceTimersByTime(5000)
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(check).not.toHaveBeenCalled()
    removeSpy.mockRestore()
  })

  it('enabled={false} never checks', async () => {
    const check = jest.fn().mockResolvedValue(A)
    render(<NewVersionNotice enabled={false} checkIntervalMs={1000} check={check} />)
    await act(async () => {
      jest.advanceTimersByTime(5000)
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(check).not.toHaveBeenCalled()
    expect(screen.queryByText(COPY)).toBeNull()
  })
})
