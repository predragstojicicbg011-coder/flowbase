/**
 * ─── Pairing a pass-through IN with an OUT ──────────────────────────────────
 *
 * Money in transit is entered twice: once as it arrives (UPLATA) and once as
 * it leaves (ISPLATA). The two are linked through `pair_id`, each pointing at
 * the other, and both carry the pair's status:
 *
 *   - `unpaired`: no partner;
 *   - `paired`:   a partner, but the book amounts differ;
 *   - `balanced`: a partner whose book amount agrees to within a cent.
 *
 * These are the rules the pass-through dialog wrote, kept exactly: balanced is
 * decided in the book currency (both sides' `amount_rsd`), the cent is strict
 * (`< 0.01`), and a partner with no book amount is weighed as zero.
 *
 * Pure: the entry dialog reads the partner fresh at save time and hands it
 * here, and writes what comes back. Ported from Mintflow fb441f5, which weighs
 * the dollar amount; FlowBase books in RSD.
 */

export type PairStatus = 'unpaired' | 'paired' | 'balanced'

/** No partner: unpaired. |ownRsd − partnerRsd| < 0.01: balanced (strict). Else paired. */
export function pairStatus(partnerRsd: number | null, ownRsd: number): PairStatus {
  if (partnerRsd === null) return 'unpaired'
  return Math.abs(ownRsd - partnerRsd) < 0.01 ? 'balanced' : 'paired'
}

export interface PairWrites {
  own: { pair_id: string | null; status: PairStatus }
  partner: { id: string; pair_id: string; status: PairStatus } | null
  release: string | null                // the previous partner's id, set back to unpaired
}

/**
 * What a save writes for the pair, beside the row itself.
 *
 * - The row carries its partner's id and the pair's status (`own`).
 * - The partner is pointed back at the row with the same status (`partner`).
 * - A previous partner that is no longer the one chosen goes back to
 *   unpaired (`release`).
 *
 * A PLAIN EDIT KEEPS ITS PAIR: the same partner chosen again is written
 * again, re-weighed against the amount the row now has.
 *
 * A PAIR WHOSE PARTNER NO LONGER EXISTS IS DROPPED. `next` is null both when
 * nothing is chosen and when the chosen partner could not be found, and either
 * way the row is written unpaired rather than pointing at nothing. The release
 * of a partner that is gone matches no row; the caller skips that, and must
 * release only a partner that still points at this row.
 */
export function planPairWrites(ctx: {
  rowId: string                         // for a new row: the id the insert returned
  previousPairId: string | null
  next: { id: string; amount_rsd: number | null } | null     // null = no pair chosen, or the partner was not found
  ownRsd: number
}): PairWrites {
  const { rowId, previousPairId, next, ownRsd } = ctx
  if (!next) {
    return { own: { pair_id: null, status: 'unpaired' }, partner: null, release: previousPairId || null }
  }
  const status = pairStatus(next.amount_rsd ?? 0, ownRsd)
  return {
    own: { pair_id: next.id, status },
    partner: { id: next.id, pair_id: rowId, status },
    release: previousPairId && previousPairId !== next.id ? previousPairId : null,
  }
}
