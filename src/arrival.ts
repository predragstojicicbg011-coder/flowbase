// ─── How a person arrived: from a mail link, or not ─────────────────────────
//
// An invitation or a password-reset mail links to Supabase, which verifies the
// link and sends the browser back here with the outcome in the URL fragment:
//
//   #access_token=…&refresh_token=…&type=invite      (or type=recovery, …)
//   #error=access_denied&error_code=otp_expired&error_description=…
//
// The fragment is ALSO where the HashRouter keeps its route (`#/revenue`), and
// supabase-js consumes and clears a token fragment as soon as the client is
// created. So the arrival is read ONCE, here, at import -- and `src/supabase.ts`
// imports this module before it creates the client. Nothing else re-reads the
// URL for this.
//
// A token is never kept: what is returned says only which kind of link it was.

export type Arrival =
  | { kind: 'none' }
  | { kind: 'link'; type: 'invite' | 'recovery' | 'other' }   // other: magiclink, signup, email_change…
  | { kind: 'error'; code: string | null; description: string | null }

/** Fragment parameters, or none when the fragment is a router path (`#/…`). */
function fragmentParams(fragment: string): URLSearchParams {
  const body = fragment.startsWith('#') ? fragment.slice(1) : fragment
  if (body.startsWith('/')) return new URLSearchParams()
  return new URLSearchParams(body)
}

function queryParams(query: string): URLSearchParams {
  return new URLSearchParams(query.startsWith('?') ? query.slice(1) : query)
}

const present = (v: string | null): string | null => (v === null || v === '' ? null : v)

/**
 * Pure. URLSearchParams decodes percent-encoding and `+` as a space, which is
 * how Supabase writes `error_description`.
 */
export function readArrival(fragment: string, query: string): Arrival {
  const sources = [fragmentParams(fragment), queryParams(query)]
  for (const p of sources) {
    if (p.has('error') || p.has('error_code') || p.has('error_description')) {
      return { kind: 'error', code: present(p.get('error_code')), description: present(p.get('error_description')) }
    }
  }
  for (const p of sources) {
    if (present(p.get('access_token'))) {
      const type = p.get('type')
      return { kind: 'link', type: type === 'invite' || type === 'recovery' ? type : 'other' }
    }
  }
  return { kind: 'none' }
}

/** Every parameter an arrival can carry, in the query or the fragment. */
const ARRIVAL_KEYS = [
  'access_token', 'refresh_token', 'expires_in', 'expires_at', 'token_type', 'type',
  'provider_token', 'provider_refresh_token', 'error', 'error_code', 'error_description',
]

/**
 * The address with the arrival taken out: the query without the arrival's
 * parameters, and the fragment an ordinary route (`#/` when it is not one).
 * Pure.
 */
export function ordinaryAddress(pathname: string, search: string, hash: string): string {
  const q = queryParams(search)
  for (const k of ARRIVAL_KEYS) q.delete(k)
  const s = q.toString()
  const route = hash.startsWith('#/') ? hash : '#/'
  return `${pathname}${s ? `?${s}` : ''}${route}`
}

/**
 * Puts an ordinary route in the address bar, with no token and no error in it.
 * `replaceState`, so Back does not return to the link. Called while the router
 * is not mounted (see `ArrivalGate` in `src/App.tsx`), so the router first
 * reads the address only once it is ordinary.
 */
export function cleanAddress(): void {
  try {
    const { pathname, search, hash } = window.location
    const next = ordinaryAddress(pathname, search, hash)
    if (next !== `${pathname}${search}${hash}`) window.history.replaceState(window.history.state, '', next)
  } catch {
    // An address that cannot be rewritten is left as it is.
  }
}

/**
 * Try again on "Link nije mogao da se proveri": the page is loaded again as it
 * is, link and all, so that supabase-js checks it again. One function, so that
 * a test can watch it (jsdom cannot reload).
 */
export function reloadPage(): void {
  window.location.reload()
}

/** Read once, at import, before the Supabase client exists. */
export const arrival: Arrival = readArrival(window.location.hash, window.location.search)

// After an error arrival the application removes it from the address itself:
// supabase-js leaves an error where it found it. A token arrival is only a
// CLAIM, and nothing is armed from it here: supabase-js clears the fragment
// when the link becomes the session, and `AuthProvider` (src/linkCheck.ts)
// clears it when supabase-js refused it.
if (arrival.kind === 'error') cleanAddress()
