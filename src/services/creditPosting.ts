// ─── What a bank line that pays a credit writes beside itself ───────────────
//
// A credit payment is one bank line and, beside it, the rows that say what it
// paid: a principal leg and an interest leg per instalment it settled, each
// instalment marked with what is now paid against it, and -- on a revolving
// line, which has no scheduled principal to tick -- one repayment movement and
// one principal leg.
//
// The bank statement wrote all of that inline. The transaction dialog has to
// write the same thing when a saved row is CONVERTED into a credit payment,
// and two copies of "which instalment, how much of each leg, what the
// instalment reads afterwards" would drift. So there is one, here.
//
// Ported from Mintflow (3640dfa, 36bada5, e6fd31c). FlowBase differs in three
// ways, and each is kept: a leg's money columns come from `creditLegBooker`
// off the bank line's stored book columns (services/creditPayment.ts), the
// legs' headings are the owner's system categories (`CreditLegs`), and a
// movement that IS recorded while only its schedule rewrite failed is a note
// in 'report' mode, not a stop (Mintflow 3901898, as the statement had it).
//
// ── Two modes, because the two callers stand in different places ───────────
//
// 'report' is the statement's. A statement posts many lines in a loop and
// takes back what it posted, by its batch, when it stops; this mode leaves
// that to it: a refusal returns `ok: false` with the writes listed, and the
// run's own stop reports it. So a refusal says what failed and never what
// stands: by the time it is read, the take-back has run and says for itself
// whether it worked (Mintflow final review M1; in FlowBase every 'report'
// stop is taken back). On a revolving line it records the movement FIRST
// and treats a refused leg after it as a note, because by then the repayment
// is on file and a stop would hide it.
//
// 'undo' is the conversion's. One row is changed and either all of it lands
// or none of it does, so this mode TAKES BACK ITS OWN WRITES before it returns
// `ok: false`. A caller never undoes a failed post: it calls
// `undoCreditPayment` only after a post that returned `ok: true`, when a step
// of its OWN after it failed. On a revolving line it writes the leg first,
// because a leg can be deleted and a movement takes its schedule with it.
//
// The service never closes the credit. That is the caller's, as it always was.
//
// ── The legs are literal ────────────────────────────────────────────────────
//
// Each leg payload is written out where it is sent, never through a variable:
// `creditPayment.callers.test.ts` reads the payloads in this file's source and
// holds the convention that a classified leg, and only a leg, is written with
// `pl_impact: true`. A payload built elsewhere would escape it.

import type { CreditMovement } from './creditMovements'
import { creditLegBooker, type PaymentBook } from './creditPayment'
import { allocatePayment, creditNote, type CreditLegs } from './creditClassification'
import {
  bookedLegsReader, instalmentDues, splitAsBefore, splitAsBeforeNote,
} from './creditInstalmentDues'
import {
  recordCreditMovement, sayWhatTheScheduleDid, sayWhatTheScheduleWrote, type MovementClient,
} from './recordCreditMovement'
import { round2 } from './bookAmounts'
import { fmtMoney } from '../utils/formatters'

export interface CreditPostingInput {
  /**
   * The bank line. Stamped on every instalment settled and on the movement,
   * and named as `credit_payment_id` on every leg: it is the payment's id
   * (20261209090000).
   */
  bankLineId: string
  /** Spread onto every leg, so deleting the statement takes them; null writes none. */
  importBatchId: string | null
  companyId: string | null
  bankId: string | null
  partnerId: string | null
  date: string
  statementNumber: string | null
  /**
   * The bank line's stored book columns, as magnitudes. The legs are parts of
   * it: each is read off these columns in the credit's own currency, and the
   * last one takes the rounding (`creditLegBooker`).
   */
  payment: PaymentBook
  /**
   * `currency` is the credit's own (RSD or EUR), checked before the first
   * write. `known` false: the credit is not loaded and `name` is the
   * placeholder the notes print ('Kredit'). Its rows are then counted by
   * instalment link only, never by a note that happens to hold the placeholder.
   */
  credit: { id: string; name: string; currency: unknown; known?: boolean }
  /** The principal and interest headings: the owner's system categories. */
  creditHeads: CreditLegs
  /** Settled in this order. Only these: what is left after them goes nowhere. */
  installmentIds: string[]
  /** Non-null for a principal repayment on a revolving line, which settles no instalment. */
  repayment: (CreditMovement & { credit_id: string }) | null
  /** The bank's own wording, quoted at the end of each leg's note. */
  noteText: string | null
  /** What every sentence starts with, e.g. `Stavka 1, Linija Primer`. */
  label: string
}

export interface CreditPostingWrites {
  legIds: string[]
  installments: {
    id: string
    before: { status: string; paid_date: string | null; paid_amount: number | null; transaction_id: string | null }
  }[]
  movementRecorded: boolean
}

/**
 * `writes` on `ok: false` says what this call wrote. In 'undo' mode it is
 * EMPTY when everything was taken back, and lists what may still stand when
 * the taking back failed too (the message says so). Either way it is an
 * account, not an invitation: a failed post is never undone again.
 */
export type CreditPostingResult =
  | { ok: true; settled: number; notes: string[]; scheduleWrote: string[]; writes: CreditPostingWrites }
  | { ok: false; message: string; writes: CreditPostingWrites }

/** A database message, without the full stop it often ends on, for use inside a sentence. */
const said = (error: { message?: string } | null | undefined, otherwise: string) =>
  (error ? String(error.message ?? error) : otherwise).replace(/\.+$/, '')

const nothingCameBack = 'baza nije vratila red'

const none = (): CreditPostingWrites => ({ legIds: [], installments: [], movementRecorded: false })

export async function postCreditPayment(
  client: MovementClient,
  input: CreditPostingInput,
  onFailure: 'report' | 'undo',
): Promise<CreditPostingResult> {
  const { credit, creditHeads, label, noteText, bankLineId } = input
  const writes = none()
  const notes: string[] = []
  const scheduleWrote: string[] = []

  /**
   * `alsoTakeBack` is one more step of the undo, for something this call may
   * have written without knowing it: it answers a sentence to append, and
   * whether that sentence says something could not be taken back.
   */
  const failed = async (
    message: string,
    alsoTakeBack?: () => Promise<{ said: string; failed: boolean } | null>,
  ): Promise<CreditPostingResult> => {
    if (onFailure === 'report') return { ok: false, message, writes }
    const undo = await undoCreditPayment(client, bankLineId, writes)
    const more = alsoTakeBack ? await alsoTakeBack() : null
    const left = [undo.ok ? null : undo.message, more?.failed ? more.said : null].filter(Boolean)
    if (left.length > 0) return { ok: false, message: `${message} Nije sve moglo da se vrati: ${left.join(' ')}`, writes }
    return { ok: false, message: more ? `${message} ${more.said}` : message, writes: none() }
  }

  // The legs' money, in the credit's own currency off the bank line's book
  // columns. A credit in any other currency is refused before a write.
  let legs: ReturnType<typeof creditLegBooker>
  try {
    legs = creditLegBooker(credit.currency, input.payment, credit.name)
  } catch (e: any) {
    return { ok: false, message: `${said(e, '')}.`, writes }
  }

  // Every leg carries these, and the batch only when there is one.
  const common = {
    ...(input.importBatchId ? { import_batch_id: input.importBatchId } : {}),
    company_id: input.companyId,
    bank_id: input.bankId,
    partner_id: input.partnerId,
    transaction_date: input.date,
    statement_number: input.statementNumber,
  }

  // What the line paid, in the credit's money. A dinar credit met by a euro
  // line is settled in dinars, never by the line's own figure.
  const paid = legs.payable

  // ── A principal repayment on a revolving line ─────────────────────────────
  if (input.repayment) {
    const movement = { ...input.repayment, transaction_id: bankLineId }

    // NOT recurring. A revolving line is repaid when the owner decides to, and
    // a repayment marked monthly would put this figure into every following
    // month of the cash forecast.
    const writeLeg = () => client.from('transactions').insert({
      type: 'credit_payment', tx_subtype: 'expense',
      ...common,
      // The payment is the bank line. A revolving principal pays no
      // instalment, so it names none.
      credit_payment_id: bankLineId,
      ...legs.book(paid),
      pl_impact: true, ...creditHeads.principal,
      cf_type: 'one_time', cf_frequency: null,
      note: creditNote('principal', credit.name, null, paid, noteText, legs.currency),
      status: 'posted',
    }).select('id').single()
    const figure = fmtMoney(paid, legs.currency)

    if (onFailure === 'report') {
      const done = await recordCreditMovement(client, movement)
      // RECORDED, with only the schedule rewrite failed, is not a stop: the
      // money moved, the movement says so, and the leg beside it must be
      // booked too. Its sentence -- "do not enter it again", and where to make
      // the schedule -- holds the finished screen open instead.
      if (!done.ok && !done.recorded) return failed(done.message)
      writes.movementRecorded = true
      if (done.ok) {
        // Two channels on purpose: a note holds the dialog open, and a count
        // of rows written asks nothing of anybody. See `sayWhatTheScheduleWrote`.
        sayWhatTheScheduleDid(notes, credit.name, done)
        sayWhatTheScheduleWrote(scheduleWrote, credit.name, done)
      } else {
        notes.push(`${label}: ${done.message}`)
      }

      // NOT a failure. The movement IS recorded, and stopping here would end
      // the run over a repayment already on file while saying nothing of the
      // principal row that was never booked.
      const { data: leg, error } = await writeLeg()
      if (error || !leg) {
        notes.push(
          `${label}: kretanje JE upisano, ali red glavnice od ${figure} NIJE upisan `
          + `(${said(error, nothingCameBack)}). Ne upisujte povraćaj ponovo. `
          + 'Unesite red glavnice ručno u Glavnoj knjizi, inače P&L neće prikazati ovu otplatu.')
      } else {
        writes.legIds.push(leg.id)
      }
      return { ok: true, settled: paid, notes, scheduleWrote, writes }
    }

    const { data: leg, error } = await writeLeg()
    if (error || !leg) {
      return failed(`${label}: red glavnice od ${figure} nije mogao da se upiše (${said(error, nothingCameBack)}).`)
    }
    writes.legIds.push(leg.id)

    const done = await recordCreditMovement(client, movement)
    if (!done.ok) {
      // Nothing stored, or not known to be: the leg goes, and so does any
      // movement on this bank line. A request that threw in flight may have
      // landed, and taking it back by the bank line restores the same state
      // whichever way it went. Its schedule was never rewritten: that comes
      // only after a movement is known to be stored. Zero rows is the usual
      // answer and is not a failure.
      if (!done.recorded) {
        return failed(done.message, async () => {
          const { data, error } = await client.from('credit_movements')
            .delete().eq('transaction_id', bankLineId).select('id')
          if (error) {
            return {
              said: `Kretanje koje je za ovo plaćanje možda upisano na liniji nije uklonjeno (${said(error, '')}); pogledajte kretanja na liniji na stranici Krediti.`,
              failed: true,
            }
          }
          return data && data.length > 0
            ? { said: 'Kretanje je ipak bilo upisano, i vraćeno je zajedno sa redom glavnice.', failed: false }
            : null
        })
      }
      // Stored, and its schedule not rewritten: the money moved and the leg
      // matches it, so it stays, and the owner is told what is left to do.
      writes.movementRecorded = true
      notes.push(done.message)
      return { ok: true, settled: paid, notes, scheduleWrote, writes }
    }
    writes.movementRecorded = true
    sayWhatTheScheduleDid(notes, credit.name, done)
    sayWhatTheScheduleWrote(scheduleWrote, credit.name, done)
    return { ok: true, settled: paid, notes, scheduleWrote, writes }
  }

  // ── Instalments, the statement's rule ─────────────────────────────────────
  //
  // Only the instalments named, in the order named. What the line paid is
  // split leg by leg against what each still owes, and the instalment records
  // what is now paid rather than being declared settled: the second line of a
  // split instalment has to find the remainder still outstanding.
  //
  // What each instalment still owes on each part is what its own live rows
  // booked to that part (`instalmentDues`), read at most once, and only when
  // an instalment already holds money. A read that fails, or rows that do not
  // add up to `paid_amount`, leave the principal-first reading of it, and a
  // note says so (Mintflow 37aca16, 4818e0f).
  const bookedName = credit.known === false ? null : credit.name
  const legsFor = bookedLegsReader(client, bookedName)
  let remaining = paid
  let settled = 0
  for (const instId of input.installmentIds) {
    if (remaining <= 0.005) break

    // `maybeSingle`, so a read that FAILED and an instalment that is GONE
    // answer differently. Gone is skipped, as the statement always did: it
    // settles nothing. A failed read stops the payment: skipped, the money
    // meant for it would be put against the next instalment named.
    const { data: inst, error: readErr } = await client
      .from('credit_installments')
      .select('id, installment_no, principal_amount, interest_amount, paid_amount, status, paid_date, transaction_id')
      .eq('id', instId).maybeSingle()
    if (readErr) {
      return failed(`${label}: rata koju stavka navodi nije mogla da se pročita (${said(readErr, '')}). Na nju ništa nije upisano.`)
    }
    if (!inst) continue

    // `numeric` may arrive as a string; added to a number it would concatenate.
    const already = Number(inst.paid_amount) || 0
    const principal = Number(inst.principal_amount) || 0
    const interest = Number(inst.interest_amount) || 0
    const due = instalmentDues(
      inst,
      await legsFor(inst.paid_amount, input.installmentIds.slice(input.installmentIds.indexOf(instId))),
      bookedName)
    const split = allocatePayment(remaining, due.principal, due.interest)
    const paidHere = split.principal + split.interest
    if (paidHere <= 0) continue
    remaining -= paidHere
    settled += paidHere

    // ── The legs belong to the statement, and the instalment to the line ──
    //
    // Both legs carry the statement's batch, and the instalment is stamped
    // with the BANK LINE that paid it. Without either,
    // `delete_statement_cascade` -- which soft-deletes the batch's rows and
    // reopens every instalment whose `transaction_id` is one of them -- would
    // leave both legs on the P&L and the instalment reading paid. The bank
    // line rather than a leg, because it always exists (an interest-only
    // instalment has no principal leg), and because deleting it alone from
    // the ledger then reopens the instalment too (20261125090000).
    //
    // Each leg also names its payment (the bank line) as it is written. The
    // INSTALMENT IS NAMED LAST (Mintflow ruling T3b): once the instalment is
    // marked, one checked update names it on exactly this instalment's legs.
    // A stop before that leaves the legs with no instalment link, which
    // removing the payment refuses and the delete cascades treat as they
    // always did (reset by stamp), so a half-written payment is never made
    // worse (20261209090000, 20261209100000).
    const instLegIds: string[] = []
    if (split.principal > 0) {
      const { data: leg, error } = await client.from('transactions').insert({
        type: 'credit_payment', tx_subtype: 'expense',
        ...common,
        credit_payment_id: bankLineId,
        ...legs.book(split.principal),
        pl_impact: true, ...creditHeads.principal,
        cf_type: 'recurring', cf_frequency: 'monthly',
        note: creditNote('principal', credit.name, inst.installment_no, split.principal, noteText, legs.currency),
        status: 'posted',
      }).select('id').single()
      if (error || !leg) {
        return failed(`${label}: red glavnice za ratu ${inst.installment_no} nije mogao da se upiše (${said(error, nothingCameBack)}).`)
      }
      writes.legIds.push(leg.id)
      instLegIds.push(leg.id)
    }
    if (split.interest > 0) {
      const { data: leg, error } = await client.from('transactions').insert({
        type: 'credit_payment', tx_subtype: 'expense',
        ...common,
        credit_payment_id: bankLineId,
        ...legs.book(split.interest),
        pl_impact: true, ...creditHeads.interest,
        cf_type: 'recurring', cf_frequency: 'monthly',
        note: creditNote('interest', credit.name, inst.installment_no, split.interest, noteText, legs.currency),
        status: 'posted',
      }).select('id').single()
      if (error || !leg) {
        return failed(`${label}: red kamate za ratu ${inst.installment_no} nije mogao da se upiše (${said(error, nothingCameBack)}).`)
      }
      writes.legIds.push(leg.id)
      instLegIds.push(leg.id)
    }

    // A para short of the whole instalment still settles it, as the
    // statement always had it.
    const totalPaid = round2(already + paidHere)
    const covered = totalPaid >= (principal + interest) - 0.01
    const { data: marked, error: markErr } = await client.from('credit_installments').update({
      status: covered ? 'paid' : 'outstanding',
      paid_date: covered ? input.date : null,
      paid_amount: totalPaid,
      transaction_id: bankLineId,
      updated_at: new Date().toISOString(),
    }).eq('id', instId).select('id')
    // "Označena kao plaćena" would be false for an instalment this payment
    // only part pays: it stays outstanding with more paid against it.
    if (markErr || !marked || marked.length === 0) {
      return failed(`${label}: rata ${inst.installment_no} nije mogla da primi iznos ovog plaćanja `
        + `(${said(markErr, 'nijedan red nije izmenjen')}).`)
    }
    writes.installments.push({
      id: instId,
      before: {
        status: inst.status,
        paid_date: inst.paid_date ?? null,
        paid_amount: inst.paid_amount == null ? null : Number(inst.paid_amount),
        transaction_id: inst.transaction_id ?? null,
      },
    })

    // Last: the instalment, named on exactly its own legs of this payment.
    // Every leg must answer, or it is a failure.
    const { data: linked, error: linkErr } = await client.from('transactions')
      .update({ credit_installment_id: instId }).in('id', instLegIds).select('id')
    if (linkErr || (linked?.length ?? 0) !== instLegIds.length) {
      const both = split.principal > 0 && split.interest > 0
      const rows = both ? 'redovi glavnice i kamate' : split.principal > 0 ? 'red glavnice' : 'red kamate'
      const why = said(linkErr, `odgovorilo redova: ${linked?.length ?? 0} od ${instLegIds.length}`)
      // Said by what failed, never by what stands, in both modes: 'undo'
      // takes it all back here, and in FlowBase the one caller of 'report'
      // (the statement dialog) stops and takes the post back by its batch.
      // Each take-back says for itself whether it worked.
      return failed(`${label}: ${rows} za ratu ${inst.installment_no} ${both ? 'nisu mogli da se povežu' : 'nije mogao da se poveže'} sa njom (${why}).`)
    }

    // Everything stands; the split was the old one on an instalment that
    // already held money, so the owner is told to look. Not a stop.
    if (splitAsBefore(due, inst.paid_amount, paidHere)) notes.push(splitAsBeforeNote(label, inst.installment_no))
  }

  return { ok: true, settled: round2(settled), notes, scheduleWrote, writes }
}

/**
 * Takes back what one `postCreditPayment` wrote: the legs, the instalments as
 * they were before it, and the movement it recorded on the bank line.
 *
 * Every step is tried even when one before it is refused, so as much as can
 * be put back is, and the message names what was not.
 *
 * A MOVEMENT TAKEN BACK LEAVES ITS SCHEDULE BEHIND. Recording it rewrote the
 * line's interest schedule, and deleting it does not rewrite it again; `note`
 * says so, and says where to make it.
 */
export async function undoCreditPayment(
  client: MovementClient,
  bankLineId: string,
  writes: CreditPostingWrites,
): Promise<{ ok: true; note?: string } | { ok: false; message: string }> {
  const problems: string[] = []

  if (writes.legIds.length > 0) {
    const n = writes.legIds.length
    const { data, error } = await client.from('transactions').delete().in('id', writes.legIds).select('id')
    if (error) {
      problems.push(n === 1
        ? `upisani red glavnice ili kamate nije obrisan (${said(error, '')}); i dalje je u Glavnoj knjizi`
        : `upisani redovi glavnice i kamate (${n}) nisu obrisani (${said(error, '')}); i dalje su u Glavnoj knjizi`)
    } else if ((data?.length ?? 0) < n) {
      problems.push(`od upisanih redova glavnice i kamate za brisanje nije pronađeno: ${n - (data?.length ?? 0)}`)
    }
  }

  let notPutBack = 0
  let why = ''
  for (const { id, before } of [...writes.installments].reverse()) {
    const { data, error } = await client.from('credit_installments')
      .update({ ...before, updated_at: new Date().toISOString() })
      .eq('id', id).select('id')
    if (error || !data || data.length === 0) {
      notPutBack++
      why = why || said(error, 'nijedan red nije izmenjen')
    }
  }
  if (notPutBack > 0) {
    problems.push(notPutBack === 1
      ? `označena rata nije vraćena na stanje od pre (${why}); proverite je na stranici Krediti`
      : `označene rate (${notPutBack}) nisu vraćene na stanje od pre (${why}); proverite ih na stranici Krediti`)
  }

  let note: string | undefined
  if (writes.movementRecorded) {
    const { data, error } = await client.from('credit_movements').delete().eq('transaction_id', bankLineId).select('id')
    if (error || !data || data.length === 0) {
      problems.push(`povraćaj upisan na liniji nije obrisan (${said(error, 'nije pronađen')}); uklonite ga na stranici Krediti`)
    } else {
      note = 'Povraćaj upisan na liniji je vraćen, ali plan otplate kamate koji je on prepisao nije. '
        + 'Napravite ga ponovo na stranici Krediti, dugmetom „Napravi plan otplate“.'
    }
  }

  if (problems.length > 0) {
    const first = problems.join('; ')
    return { ok: false, message: `${first.charAt(0).toUpperCase()}${first.slice(1)}.${note ? ` ${note}` : ''}` }
  }
  return note ? { ok: true, note } : { ok: true }
}
