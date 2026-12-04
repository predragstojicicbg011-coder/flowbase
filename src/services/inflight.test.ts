import { trackedFetch, inflightCount, onInflightChange } from './inflight'

/** An inner fetch whose answer the test decides, and which honours an abort. */
function deferredFetch() {
  let resolve!: (r: Response) => void
  let reject!: (e: unknown) => void
  const inner = jest.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((res, rej) => {
    resolve = res
    reject = rej
    init?.signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))
  }))
  return { inner: inner as unknown as typeof fetch, resolve: (r: Response) => resolve(r), reject: (e: unknown) => reject(e) }
}

describe('inflight', () => {
  beforeEach(() => { expect(inflightCount()).toBe(0) })

  it('counts a request while it is in flight and not after it resolves', async () => {
    const d = deferredFetch()
    const p = trackedFetch(d.inner)('https://x.test/a')
    expect(inflightCount()).toBe(1)
    const answer = { ok: true } as Response
    d.resolve(answer)
    await expect(p).resolves.toBe(answer)
    expect(inflightCount()).toBe(0)
  })

  it('a request that fails is no longer counted', async () => {
    const d = deferredFetch()
    const p = trackedFetch(d.inner)('https://x.test/a')
    expect(inflightCount()).toBe(1)
    d.reject(new TypeError('Failed to fetch'))
    await expect(p).rejects.toThrow('Failed to fetch')
    expect(inflightCount()).toBe(0)
  })

  it('a request that is aborted is no longer counted', async () => {
    const d = deferredFetch()
    const ac = new AbortController()
    const p = trackedFetch(d.inner)('https://x.test/a', { signal: ac.signal })
    expect(inflightCount()).toBe(1)
    ac.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    expect(inflightCount()).toBe(0)
  })

  it('an inner fetch that throws at once is no longer counted', async () => {
    const inner = (() => { throw new TypeError('bad url') }) as unknown as typeof fetch
    await expect(trackedFetch(inner)('nope')).rejects.toThrow('bad url')
    expect(inflightCount()).toBe(0)
  })

  it('counts concurrent requests', async () => {
    const a = deferredFetch()
    const b = deferredFetch()
    const pa = trackedFetch(a.inner)('https://x.test/a')
    const pb = trackedFetch(b.inner)('https://x.test/b')
    expect(inflightCount()).toBe(2)
    a.resolve({} as Response)
    await pa
    expect(inflightCount()).toBe(1)
    b.reject(new Error('x'))
    await pb.catch(() => {})
    expect(inflightCount()).toBe(0)
  })

  it('passes the input and init through to the inner fetch', async () => {
    const d = deferredFetch()
    const init = { method: 'POST' }
    const p = trackedFetch(d.inner)('https://x.test/a', init)
    expect(d.inner).toHaveBeenCalledWith('https://x.test/a', init)
    d.resolve({} as Response)
    await p
  })

  it('listeners hear each start and each end, and stop hearing after unsubscribing', async () => {
    const seen: number[] = []
    const off = onInflightChange(() => seen.push(inflightCount()))
    const d = deferredFetch()
    const p = trackedFetch(d.inner)('https://x.test/a')
    d.resolve({} as Response)
    await p
    expect(seen).toEqual([1, 0])

    off()
    const e = deferredFetch()
    const q = trackedFetch(e.inner)('https://x.test/b')
    e.resolve({} as Response)
    await q
    expect(seen).toEqual([1, 0])
  })

  it('a listener that throws does not break the request or the other listeners', async () => {
    const other = jest.fn()
    const offBad = onInflightChange(() => { throw new Error('listener') })
    const offOther = onInflightChange(other)
    try {
      const d = deferredFetch()
      const p = trackedFetch(d.inner)('https://x.test/a')
      d.resolve({} as Response)
      await expect(p).resolves.toBeTruthy()
      expect(other).toHaveBeenCalledTimes(2)
      expect(inflightCount()).toBe(0)
    } finally {
      offBad()
      offOther()
    }
  })

  it('with no inner fetch, it calls the global fetch at request time, not at creation', async () => {
    const tracked = trackedFetch()
    const answer = { ok: true } as Response
    const replaced = jest.fn().mockResolvedValue(answer)
    ;(global as any).fetch = replaced
    await expect(tracked('https://x.test/late')).resolves.toBe(answer)
    expect(replaced).toHaveBeenCalledWith('https://x.test/late', undefined)
    expect(inflightCount()).toBe(0)
  })
})
