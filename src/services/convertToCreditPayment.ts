// ─── A saved row that becomes a credit payment ──────────────────────────────
//
// A direct transaction, an invoice payment or a pass-through entry may be
// changed into a credit payment after it is saved. The ROW ITSELF BECOMES THE
// BANK LINE, in the statement's shape: `type 'credit_payment'`,
// `pl_impact: false`, its P&L classification cleared, so the principal leg is
// the only expense left standing and the same money is not counted twice.
// Beside it go the principal and interest legs, the instalments it settles and,
// on a revolving line, the repayment movement — all written by
// `postCreditPayment`, the statement's own code, so the two cannot drift.
//
// ── Where the bank line comes from ──────────────────────────────────────────
//
//   A `transactions` row is UPDATED IN PLACE. It keeps its id, so the
//   statement keeps its line, and it keeps its fingerprint (`import_hash`), so
//   a re-import of the same file still sees it. Its snapshot — the columns the
//   bank line overwrites, as they were — is read first, so a conversion that
//   does not complete can put it back exactly.
//
//   A `passthrough` row is MOVED into `transactions` as the bank line, carrying
//   its statement batch and fingerprint, as `moveRow` does: the source loses its
//   hash while still live, and its soft delete is the LAST write, because
//   nothing on the client can take it back.
//
// ── All of it, or none of it ────────────────────────────────────────────────
//
// One row is changed, so either everything lands or nothing does. A refusal
// at any step takes back what came before it, in reverse:
//
//   1. what the posting wrote (`undoCreditPayment`) — but only after a post
//      that SUCCEEDED and a later step of this file's own that did not. A
//      failed post has already taken itself back, and is never undone twice;
//   2. what the source let go of (`restoreSource`): its invoice links, its
//      pass-through pair, its fingerprint;
//   3. the bank line: a `transactions` row updated back to its snapshot, a
//      pass-through's new row deleted.
//
// The sentence says "Ništa nije promenjeno." only when all three held. A
// movement taken back leaves its rewritten interest schedule behind; that is
// said instead, because nothing-changed would not be true.
//
// ── When the posting itself cannot be taken back ────────────────────────────
//
// If legs, a marked instalment or a movement still stand after the undo was
// tried, steps 2 and 3 are NOT run. Put back, the row would read as a direct
// P&L row again beside legs that are also on the P&L — the same money counted
// twice — and a pass-through's new bank line would be deleted from under the
// instalments that point at it. The row stays the credit payment's bank line,
// which is what the rows still standing belong to, and the sentence says so
// and names what is left.
//
// The service never closes the credit and never refreshes an invoice's stored
// status. The caller does both afterwards: by then the payment is posted, and
// a failure there is something to say, not something to undo.
//
// Ported from Mintflow (721dfae, a6acbbe, 4cc380e); every sentence is Serbian.

import {
  postCreditPayment, undoCreditPayment, type CreditPostingInput, type CreditPostingWrites,
} from './creditPosting'
import {
  releaseSource, restoreSource, carriedImport, type DbClient, type Released, type SourceRow,
} from './rowMove'
import { softDeleteRow } from './writeOrder'

export interface ConvertInput {
  source: SourceRow
  /** The dialog's transactions payload: type 'credit_payment', pl_impact false, classification null. */
  bankLine: Record<string, unknown>
  posting: Omit<CreditPostingInput, 'bankLineId' | 'importBatchId'>
}

/**
 * `releasedInvoiceIds` on a failure names the invoices whose links were
 * released and could NOT be written back: their stored status has to follow
 * what is now true, and the caller refreshes them. Empty when nothing was
 * left released — the usual answer.
 *
 * `bankLineStands` on a failure says the posting could not all be taken back,
 * so the row was LEFT the credit payment's bank line (see the header):
 * `bankLineId` is where it lives now. The row was changed, so the caller
 * reports it saved and does not offer the save again — a second press would
 * write a second set of legs beside the ones still standing.
 */
export type ConvertResult =
  | { ok: true; bankLineId: string; releasedInvoiceIds: string[]; settled: number; notes: string[]; scheduleWrote: string[] }
  | {
      ok: false; message: string; releasedInvoiceIds: string[]; settledNothing?: true
      bankLineStands?: true; bankLineId?: string
    }

/** A database message inside a sentence: without the full stop it often ends on. */
const bare = (s: string) => s.trim().replace(/\.+$/, '')

/** A sentence, made a clause: no capital at the start, no full stop at the end. */
const clause = (s: string) => {
  const t = bare(s)
  return t.charAt(0).toLowerCase() + t.slice(1)
}

/**
 * How a take-back went: `clean` when everything was put back and nothing is
 * left to say; `lineStands` when the row was left the bank line.
 */
interface TakenBack { message: string; clean: boolean; releasedInvoiceIds: string[]; lineStands?: true }

const invoiceIdsOf = (released: Released | null) =>
  released ? Array.from(new Set(released.links.map(l => String(l.invoice_id)))) : []

export async function convertToCreditPayment(client: DbClient, input: ConvertInput): Promise<ConvertResult> {
  const { source, bankLine, posting } = input
  const inPlace = source.table === 'transactions'

  if (!source.id) {
    return {
      ok: false,
      message: 'Ova stavka nema ID, pa ne može da se pretvori u otplatu kredita. Ništa nije promenjeno.',
      releasedInvoiceIds: [],
    }
  }

  // ── 1. The bank line ──────────────────────────────────────────────────────
  //
  // A refusal here (a closed month, most often) is the database's own
  // sentence, and nothing has been written yet.
  let bankLineId: string
  let snapshot: Record<string, unknown> | null = null
  if (inPlace) {
    const keys = Object.keys(bankLine)
    const { data: before, error: readErr } = await client.from('transactions')
      .select(keys.join(', ')).eq('id', source.id).maybeSingle()
    if (readErr) return { ok: false, message: `${readErr.message} Ništa nije promenjeno.`, releasedInvoiceIds: [] }
    if (!before) {
      return {
        ok: false,
        message: `Transakcija ${source.id} nije pronađena, pa nije pretvorena u otplatu kredita. Ništa nije promenjeno.`,
        releasedInvoiceIds: [],
      }
    }
    // Only the columns the bank line overwrites, so putting them back writes
    // nothing else.
    snapshot = {}
    for (const k of keys) if (k in before) snapshot[k] = before[k]

    const { data: updated, error: updErr } = await client.from('transactions')
      .update(bankLine).eq('id', source.id).select('id')
    if (updErr) return { ok: false, message: `${updErr.message} Ništa nije promenjeno.`, releasedInvoiceIds: [] }
    if (!updated || updated.length === 0) {
      return {
        ok: false,
        message: `Transakcija ${source.id} nije izmenjena. Ništa nije promenjeno.`,
        releasedInvoiceIds: [],
      }
    }
    bankLineId = source.id
  } else {
    const { data: made, error: insErr } = await client.from('transactions')
      .insert({ ...bankLine, ...carriedImport(source) }).select('id').single()
    if (insErr || !made?.id) {
      return {
        ok: false,
        message: `${insErr?.message ?? 'Baza nije vratila red.'} Ništa nije promenjeno.`,
        releasedInvoiceIds: [],
      }
    }
    bankLineId = made.id
  }

  /**
   * Take back everything written so far, in reverse, and say how that went.
   * `posted` is what a SUCCESSFUL post wrote, or null when there is none to
   * undo. `postLeft` is true when a failed post could not take all of itself
   * back: its message already says what is left. Either way, rows of the
   * posting that still stand keep the row as their bank line — nothing
   * further is put back (see the header).
   */
  const takeBack = async (
    reason: string,
    released: Released | null,
    posted: CreditPostingWrites | null,
    postLeft = false,
  ): Promise<TakenBack> => {
    const left: string[] = []
    let note = ''

    let postStands = postLeft
    let postSaid = ''
    if (posted) {
      const undone = await undoCreditPayment(client, bankLineId, posted)
      if (!undone.ok) { postStands = true; postSaid = ` Nije sve moglo da se vrati: ${clause(undone.message)}.` }
      else if (undone.note) note = undone.note
    }

    // Rows of the posting still stand: the row stays their bank line, and
    // what the source let go of stays let go. See the header.
    if (postStands) {
      const ids = invoiceIdsOf(released)
      const kept = [
        ids.length > 0 ? ` Fakture koje je ova stavka plaćala ostaju odvojene (${ids.join(', ')}).` : '',
        released?.partner ? ` Njen par (${released.partner.id}) ostaje neuparen.` : '',
        inPlace ? '' : ` Originalna prolazna stavka ${source.id} nije uklonjena: kada se plaćanje sredi `
          + 'na stranici Krediti, obrišite je ručno, inače je iznos evidentiran dva puta.',
      ].join('')
      return {
        message: `${reason}${postSaid} Zato transakcija ${bankLineId} ostaje stavka izvoda ove otplate kredita, `
          + 'uz redove koji su ostali upisani, da se isti iznos ne bi još jednom računao u P&L-u. '
          + 'Završite ili poništite plaćanje na stranici Krediti i proverite stavku u Glavnoj knjizi.'
          + kept,
        clean: false,
        releasedInvoiceIds: ids,
        lineStands: true,
      }
    }

    let restored = true
    if (released) {
      const back = await restoreSource(client, source, released)
      if (!back.ok) { left.push(back.message); restored = false }
    }

    // The bank line itself, last: it is what the rest pointed at.
    let lineBack = true
    if (inPlace) {
      const { data, error } = await client.from('transactions')
        .update(snapshot as Record<string, unknown>).eq('id', bankLineId).select('id')
      if (error || !data || data.length === 0) {
        lineBack = false
        left.push(`transakcija ${bankLineId} je i dalje stavka izvoda ove otplate kredita `
          + `(${bare(error?.message ?? 'nijedan red se nije poklopio')}); otvorite je u Glavnoj knjizi i vratite joj tip i klasifikaciju`)
      }
    } else {
      const { data, error } = await client.from('transactions').delete().eq('id', bankLineId).select('id')
      if (error || !data || data.length === 0) {
        lineBack = false
        left.push(`nova stavka izvoda nije mogla da se povuče (${bare(error?.message ?? 'nijedan red se nije poklopio')}). `
          + `Iznos je sada evidentiran dva puta — transakciju ${bankLineId} treba ručno obrisati`)
      }
    }

    const releasedInvoiceIds = restored ? [] : invoiceIdsOf(released)

    if (left.length === 0) {
      return note
        ? { message: `${reason} Ostalo što je ovo čuvanje upisalo je vraćeno. ${note}`, clean: false, releasedInvoiceIds }
        : { message: `${reason} Ništa nije promenjeno.`, clean: true, releasedInvoiceIds }
    }

    // What is left and where to look, the shape `moveRow` uses.
    const tail = !lineBack ? ''
      : inPlace ? ' Sama stavka je vraćena kakva je bila; proverite je u Glavnoj knjizi pre nego što sačuvate ponovo.'
        : ' Stavka izvoda je povučena; proverite originalnu prolaznu stavku pre nego što sačuvate ponovo.'
    const more = ` Nije sve moglo da se vrati: ${left.join('; ')}.`
    return { message: `${reason}${more}${tail}${note ? ` ${note}` : ''}`, clean: false, releasedInvoiceIds }
  }

  /** A failure, carrying where the bank line is when it was left standing. */
  const failure = (back: TakenBack): ConvertResult => ({
    ok: false, message: back.message, releasedInvoiceIds: back.releasedInvoiceIds,
    ...(back.lineStands ? { bankLineStands: true as const, bankLineId } : {}),
  })

  const refused = async (...args: Parameters<typeof takeBack>): Promise<ConvertResult> =>
    failure(await takeBack(...args))

  // ── 2. Let go of what the source holds ────────────────────────────────────
  //
  // In place, the row keeps its fingerprint and lets go of the invoices it
  // paid. A pass-through holds no links; it lets go of its fingerprint, which
  // the bank line now carries, and of its pair.
  const release = inPlace
    ? await releaseSource(client, source, { releaseLinks: true, clearHash: false })
    : await releaseSource(client, source, { releaseLinks: false })
  if (!release.ok) return refused(release.message, release.released, null)
  const released = release.released

  // ── 3. The legs, the instalments, the movement ────────────────────────────
  const post = await postCreditPayment(client, {
    ...posting, bankLineId, importBatchId: source.importBatchId,
  }, 'undo')
  if (!post.ok) {
    const postLeft = post.writes.legIds.length > 0 || post.writes.installments.length > 0
      || post.writes.movementRecorded
    return refused(post.message, released, null, postLeft)
  }

  // A payment that settled nothing is not a payment. Only on the instalment
  // path: a repayment settles no instalment by design.
  if (!posting.repayment && post.settled <= 0) {
    const back = await takeBack(
      `${posting.credit.name}: svaka rata koju ovo plaćanje navodi već je bila plaćena, `
        + 'ili je iznos premali da bi se stavio na neku od njih.',
      released, post.writes)
    // Put back whole, it is said as the one sentence; otherwise as what is left.
    if (!back.clean) return failure(back)
    return {
      ok: false,
      message: `${posting.credit.name}: ništa nije promenjeno — svaka rata koju ovo plaćanje navodi `
        + 'već je bila plaćena, ili je iznos premali da bi se stavio na neku od njih. '
        + 'Otvorite kredit na stranici Krediti da vidite šta je još neplaćeno.',
      releasedInvoiceIds: back.releasedInvoiceIds,
      settledNothing: true,
    }
  }

  // ── 4. The soft delete, last ──────────────────────────────────────────────
  if (!inPlace) {
    const del = await softDeleteRow(client, 'passthrough', source.id)
    if (!del.ok) {
      return refused(
        `Originalna prolazna stavka nije mogla da se ukloni (${bare(del.message)}).`,
        released, post.writes)
    }
  }

  return {
    ok: true,
    bankLineId,
    releasedInvoiceIds: invoiceIdsOf(released),
    settled: post.settled,
    notes: post.notes,
    scheduleWrote: post.scheduleWrote,
  }
}
