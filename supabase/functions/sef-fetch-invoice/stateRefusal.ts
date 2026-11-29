// ─── Rows whose document is never fetched ───────────────────────────────────
//
// A declined invoice and an ignored one (turnover before books start) stay as
// they are on SEF: fetching the document of a New purchase invoice marks it
// Seen, the accounting firm reads the same mailbox, and a row somebody has
// already set aside has no reason to spend that status. Ignoring means "no
// effect on anything" (ruling R3), so an ignored row is refused exactly where a
// declined one is. Imports nothing, so the jest suite reads it as it is.

export const DECLINED_REFUSAL = 'That invoice was declined. Put it back in the queue first if you mean to book it.'

export const IGNORED_REFUSAL =
  'Ova faktura je zanemarena jer joj je promet pre početka knjiga. Ako želite da je proknjižite, prvo kliknite „Vrati“ u kartici „Zanemarene“. Ništa nije preuzeto sa SEF-a.'

/** The refusal for a row in this state, or null when its document may be fetched. */
export function stateRefusal(state: string | null | undefined): { error: string; status: number } | null {
  if (state === 'dismissed') return { error: DECLINED_REFUSAL, status: 409 }
  if (state === 'ignored') return { error: IGNORED_REFUSAL, status: 409 }
  return null
}
