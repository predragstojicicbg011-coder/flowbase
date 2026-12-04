// ─── closeCreditIfSettled ───────────────────────────────────────────────────
//
// A credit is finished when none of its instalments is outstanding any more.
// That sentence is written out four times in FlowBase — in `useCreditPayment`,
// in the statement dialog, in the bulk import and in the transaction dialog —
// each time at the end of booking a payment, and none of the four knows about
// revolving lines: each closes a line whose last interest instalment it has
// just paid.
//
// Ported from Mintflow (851caef, 92269d0, 9220c79, 75ddd70) with the revolving
// port of 2026-12-04. This is the sentence itself; the four copies move onto it
// in the tasks that change their files. In Mintflow the bulk import's own copy
// closed a revolving line right before the same import drew on it (bb08b4d).

import { supabase } from '../supabase'

/**
 * Close the credit if nothing of it is still owed.
 *
 * Asks the database rather than the page, deliberately: the caller has just
 * written one row, and what is left outstanding is a question about all the
 * others — including any a second tab settled while this one was open.
 *
 * Returns the first error rather than throwing, so a caller can report it or
 * ignore it as its surroundings require.
 */
export async function closeCreditIfSettled(
  creditId: string | null | undefined,
): Promise<{ error: { message: string } | null }> {
  if (!creditId) return { error: null }

  // ── A revolving line repaid to nothing is still a line ──────────────────
  //
  // "Nothing outstanding" is what finished means for an annuity, whose
  // schedule is the bank's and ends. A revolving facility at a zero balance may
  // be drawn on again tomorrow, and closing it would hide it from the page and
  // stop its interest schedule without anyone having decided to. A line is
  // closed by the owner, not by a balance.
  //
  // Asked of the database, as the instalments below are. A read that fails is
  // returned rather than guessed past: carrying on would close what may be a
  // revolving line on the strength of a question that was never answered.
  //
  // AND AN EMPTY RESULT IS NOT AN ERROR, which is how that guard was got round
  // in Mintflow. Row level security FILTERS, it does not raise: a caller the
  // policy on `credits` does not let see the row gets back `[]`, no error at
  // all. `credit[0]?.kind` is then `undefined`, which is not `'revolving'`, and
  // the function went on to close the very line it was changed to protect. In
  // Mintflow it was a page gate that filtered; FlowBase has none today, and
  // the rule does not depend on why the row is missing.
  //
  // So the question has to have been ANSWERED, not merely asked without
  // complaint. Same rule as `remaining` below, which has always returned rather
  // than closed on a read that came back as nothing.
  const { data: credit, error: kindErr } = await supabase
    .from('credits').select('kind').eq('id', creditId)
  if (kindErr) return { error: kindErr }
  if (!Array.isArray(credit) || credit.length === 0) {
    return {
      error: {
        message: `Nije moglo da se pročita da li je kredit ${creditId} revolving linija, pa je ostavljen `
          + 'otvoren. Zatvaranje bez tog odgovora sakrilo bi liniju sa koje može ponovo da se povlači '
          + 'i zaustavilo bi njen plan otplate kamate.',
      },
    }
  }
  if (credit[0]?.kind === 'revolving') return { error: null }

  const { data: remaining, error: readErr } = await supabase
    .from('credit_installments').select('id')
    .eq('credit_id', creditId).eq('status', 'outstanding')
  if (readErr) return { error: readErr }
  if (!remaining || remaining.length > 0) return { error: null }

  const { error: closeErr } = await supabase.from('credits')
    .update({ status: 'closed', updated_at: new Date().toISOString() })
    .eq('id', creditId)
  return { error: closeErr || null }
}
