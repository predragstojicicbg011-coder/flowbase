/**
 * How many Supabase requests are on the wire right now.
 *
 * `src/supabase.ts` hands the real client `trackedFetch()` as its `fetch`, so
 * every query, RPC, auth call and function call passes through here. The
 * opening logo (src/components/OpeningLogo.tsx) waits for this count to rest at
 * zero before it leaves; no page has to say when it is ready.
 *
 * A realtime channel is a WebSocket, not a fetch, and is never counted.
 *
 * The count falls in `finally`: a request that fails or is aborted is over just
 * as much as one that answered. Without that, every error would hold the logo
 * on screen until its cap.
 */

let count = 0
const listeners = new Set<() => void>()

function emit() {
  // A copy, so a listener that unsubscribes while being told does not skip
  // the next one. A listener that throws must not break the request.
  Array.from(listeners).forEach(cb => {
    try { cb() } catch { /* a listener's failure is its own */ }
  })
}

/**
 * A `fetch` that is counted while in flight.
 *
 * With no `inner`, the global `fetch` is looked up when each request is made,
 * not when this is called: `supabase.ts` calls it at import, and the test
 * setup replaces `global.fetch` per test, after imports.
 */
export function trackedFetch(inner?: typeof fetch): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    count += 1
    emit()
    try {
      return await (inner ?? fetch)(input, init)
    } finally {
      count -= 1
      emit()
    }
  }
}

export function inflightCount(): number {
  return count
}

/** Called after every start and every end. Returns the unsubscribe. */
export function onInflightChange(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}
