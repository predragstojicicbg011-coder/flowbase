import { isAuthRetryableFetchError } from '@supabase/supabase-js'

// ─── Did the link become the session? supabase-js is the witness ────────────
//
// The address only CLAIMS that a person arrived by an invitation or a reset
// link: anybody can type `#access_token=1&type=recovery` into a signed-in
// browser. The installed auth-js keeps an earlier session when a URL login
// fails ("Don't remove existing session on URL login failure") and clears the
// fragment only when the URL login succeeds. So a link counts only when
// `supabase.auth.initialize()` answered with no error, a session exists, and the
// fragment no longer holds the token.

export type LinkVerdict =
  /** This link became this session: Set your password. */
  | 'confirmed'
  /** No answer came back: the link may still be good. Nothing is armed. */
  | 'unchecked'
  /** Malformed or refused. Nothing is armed. */
  | 'refused'

/** Pure. `outcome` is what `initialize()` resolved with, or the error it threw. */
export function judgeLink(
  outcome: { resolved: { error: unknown } } | { threw: unknown },
  hasSession: boolean,
  hash: string,
): LinkVerdict {
  if ('threw' in outcome) return 'unchecked'
  const error = outcome.resolved?.error ?? null
  if (!error) return hasSession && !hash.includes('access_token') ? 'confirmed' : 'refused'
  if (isAuthRetryableFetchError(error)) return 'unchecked'
  // No HTTP status: nothing answered (an AuthUnknownError wraps a failed fetch).
  const status = (error as { status?: unknown }).status
  if (typeof status !== 'number' || status === 0) return 'unchecked'
  return 'refused'
}
