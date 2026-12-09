// ─── Changing a transaction's type ──────────────────────────────────────────
//
// Two tables hold what the transaction dialog calls a transaction.
// `transactions` carries everything with a P&L or an invoice side;
// `passthrough` carries money in transit, which is recorded rather than
// classified. The type picker in the dialog spans both tables, so choosing a
// different type can mean choosing a different table.
//
// That is what made the save silently do nothing. A row opened from
// `transactions` and switched to Pass-through was saved with
//
//     supabase.from('passthrough').update(payload).eq('id', transaction.id)
//
// where `transaction.id` is a `transactions` id. No pass-through row has it,
// so nothing matched. PostgREST answers a zero-row update with 200 and an
// empty list — not an error — so the dialog reported success, closed, and left
// the original row exactly as it was. The mirror case is the same defect with
// the tables swapped.
//
// A type change that crosses tables is a MOVE: insert into the destination,
// then soft-delete the source. A type change inside one table stays an update.
// Deciding which of the two it is needs one fact the dialog did not have —
// which table the row it is editing actually came from — and that now arrives
// as a prop rather than being guessed from the row's shape.
//
// A third kind of save is a CONVERSION: a saved row that is not a credit
// payment — a direct transaction, an invoice payment, a pass-through — may
// become one. The row itself becomes the bank line, and the principal and
// interest legs, the settled instalments and any revolving movement are
// written beside it.
//
// The reverse is possible for a LINKED credit payment, one whose principal and
// interest rows carry its id: it may become any other type, or be posted again
// as a credit payment. Both start by removing the whole payment, instalments
// and legs included (`creditPaymentRemoval.removeCreditPayment`). A credit
// payment that is not linked cannot be unwound safely and is refused with
// `NOT_LINKED`.
//
// A row that pays invoices is no longer refused. Its invoice links are
// RELEASED: the dialog names the invoices, says they go back to unpaid, and
// removes the links when the change is confirmed. A paired pass-through that
// becomes another type releases its pair the same way.
//
// What is still refused, up front and before anything is written, is what
// this dialog cannot carry along or unwind: a credit instalment the row
// settled, a revolving movement it recorded, and a cost split that a credit
// payment has no room for. A refusal the owner can act on beats a half-done
// move.
//
// The decisions are here, as plain input-output functions, so they can be
// tested without a database — the dialog only carries them out.

import { countOf, plural } from '../utils/plural'
import { NOT_LINKED } from './creditPaymentRemoval'

export type TxTable = 'transactions' | 'passthrough'

export type TxType = 'direct' | 'invoice_payment' | 'passthrough' | 'credit_payment'

/** What each type is called where a refusal has to name it. */
export const TYPE_LABELS: Record<TxType, string> = {
  direct: 'Direktna transakcija',
  invoice_payment: 'Plaćanje fakture',
  passthrough: 'Prolazna stavka',
  credit_payment: 'Otplata kredita',
}

/**
 * Which table a transaction of this type lives in.
 *
 * Pass-through is the only type stored apart. Everything else — direct,
 * invoice payment, credit payment — is a row in `transactions`.
 */
export function tableForType(type: TxType): TxTable {
  return type === 'passthrough' ? 'passthrough' : 'transactions'
}

export interface SaveContext {
  /** The id of the row being edited, or null/undefined when posting a new one. */
  rowId?: string | null
  /** The table that row was read from. Null for a new row. */
  sourceTable?: TxTable | null
  /** The type the row had when it was opened. Null for a new row. */
  currentType?: TxType | null
  /** The type now chosen in the dialog. */
  nextType: TxType
  /** Rows in `credit_installments` this transaction settled. */
  settledInstallmentCount?: number
  /** Stored split lines this transaction's cost is divided over. */
  splitLineCount?: number
  /** Rows in `credit_movements` that carry this transaction's id. */
  movementCount?: number
  /**
   * This save records a PRINCIPAL REPAYMENT ON A REVOLVING LINE.
   *
   * The one credit payment that settles no instalment: a facility has no
   * scheduled principal row. It writes one movement — which carries the row's
   * id, so a second save finds it rather than recording it again — and one
   * expense leg. See `planSave`.
   */
  paysRevolvingPrincipal?: boolean
  /**
   * This row is itself one of the P&L LEGS a credit payment writes, not the
   * bank line it was written from.
   *
   * `pl_impact` is the discriminator and it is not a convention invented here:
   * every dialog that posts a credit payment writes its bank line with
   * `pl_impact: false` and each principal/interest leg with `pl_impact: true`.
   * A leg is what a repayment PRODUCES, so recording a repayment from one is a
   * loop — and the leg of a principal repayment would write a second movement
   * for money already taken off the balance once.
   *
   * THAT CONVENTION IS HELD, because this refusal is only as true as it is.
   * `creditPayment.callers.test.ts` asserts it from both ends over the three
   * files that write these rows — every classified leg carries
   * `pl_impact: true`, and nothing else written as a `credit_payment` does.
   * A writer that emitted a leg with `pl_impact: false` would turn this
   * refusal off in silence; that test is what goes red instead.
   */
  rowIsCreditLeg?: boolean
  /**
   * The row belongs to a credit payment whose principal and interest rows are
   * linked to it (`readCreditPayment`). Opening any row of such a payment,
   * a leg included, opens the whole payment, so a linked leg is not a leg here.
   * Undefined means unlinked.
   */
  creditPaymentLinked?: boolean
  /** The linked payment has a bank line of its own, which a new posting keeps. */
  creditPaymentHasBankLine?: boolean
  /**
   * The row is an EMPTY credit-payment bank line (`readCreditPayment`'s
   * `empty`, ruling T8a): nothing of a payment is left on it -- a re-post
   * that stopped after its removal leaves one. There is nothing to remove,
   * so it is posted as it stands or saved as any row of its table is.
   */
  creditPaymentEmpty?: boolean
}

/**
 * Whether saving this row means writing to a different table than it came from.
 *
 * A row being posted for the first time is never a move — it has no source
 * table to leave. It is an insert into whichever table its type belongs to.
 */
export function isCrossTableMove(ctx: SaveContext): boolean {
  if (!ctx.rowId || !ctx.sourceTable) return false
  return ctx.sourceTable !== tableForType(ctx.nextType)
}


const LEG_REFUSAL = 'Ova stavka je jedan od P&L redova koje otplata kredita upisuje — glavnica ili '
  + 'kamata — a ne stavka izvoda iz koje su nastali. Otvorite stavku izvoda u Glavnoj knjizi i ispravite je tamo.'

const movementRefusal = (destination: string) =>
  `Ova transakcija je upisala kretanje na revolving liniji, a promena u tip „${destination}“ `
  + 'ostavila bi to kretanje za sobom. Umesto toga je obrišite i unesite ponovo.'

const SPLIT_REFUSAL = 'Ova transakcija je podeljena na više troškova, a otplata kredita nema sopstvenu '
  + 'klasifikaciju. Prvo uklonite podelu, pa je promenite u otplatu kredita.'

/**
 * Why this row may not leave the table it is in, or null if it may.
 *
 * An UNLINKED credit payment may not leave its type: it settled instalments
 * and wrote principal and interest rows that cannot be found safely to
 * unwind, so it is `NOT_LINKED`. A linked one has nothing to refuse here;
 * `planSave` removes it whole. A settled instalment is a reference held
 * elsewhere that names this transaction's id; moving the row means inserting a new one under a new id
 * and soft-deleting this one, and the instalment's `paid_amount` and status
 * would not follow it.
 *
 * Invoice links are not a reason. The dialog releases them, after naming the
 * invoices — see `typeChangeReleaseNotice`.
 */
export function moveRefusal(ctx: SaveContext): string | null {
  const destination = TYPE_LABELS[ctx.nextType]

  if (ctx.currentType === 'credit_payment') return ctx.creditPaymentLinked ? null : NOT_LINKED

  const instalments = ctx.settledInstallmentCount ?? 0
  if (instalments > 0) {
    return `Ova transakcija je zatvorila ${countOf(instalments, 'ratu kredita', 'rate kredita', 'rata kredita')} i ne može se promeniti u tip „${destination}“. `
      + 'Plaćeni iznos i status rata ostali bi vezani za transakciju koja više ne postoji, '
      + 'a ovaj dijalog to ne poništava.'
  }

  return null
}

export type SavePlan =
  | { kind: 'insert'; table: TxTable }
  | { kind: 'update'; table: TxTable }
  | { kind: 'move'; from: TxTable; to: TxTable }
  | { kind: 'convert'; from: TxTable }
  /** A linked credit payment becomes a non-credit type, in table `to`. */
  | { kind: 'fromCredit'; to: TxTable }
  /**
   * A linked credit payment stays one and is posted again. `nothingToRemove`:
   * an EMPTY bank line, posted on as it stands with no removal first (T8a).
   */
  | { kind: 'recredit'; keepBankLine: boolean; nothingToRemove?: true }
  | { kind: 'refuse'; reason: string }

/**
 * What the save has to do: insert, update, move between the two tables,
 * convert a saved row into a credit payment, take a linked credit payment out
 * of that type (`fromCredit`), post it again (`recredit`), or refuse and say
 * why. The first rule that matches decides.
 *
 * A NON-CREDIT ROW MAY BE CONVERTED into a credit payment, from either table.
 * The row itself becomes the bank line — its P&L classification is cleared,
 * so the principal leg is the only expense left standing — and the legs,
 * instalments and any movement are written beside it. It is refused only
 * where something would be left behind: an instalment it already settled, a
 * revolving movement it recorded, or a split over several costs.
 *
 * A LINKED CREDIT PAYMENT changed to any other type is `fromCredit`, and kept
 * as a credit payment it is `recredit` (`keepBankLine` says whether it has a
 * bank line). A linked leg is never refused as a leg.
 *
 * THE REVOLVING DOOR IS FOR AN UNLINKED LINE THAT PAID NOTHING: a bank line
 * kept as a credit payment that records a principal repayment on a revolving
 * line has no legs, so it reads as unlinked and is an `update`; if it already
 * settled an instalment it is refused. A LINKED revolving repayment is never
 * the door: it is `recredit`, because updating it in place would leave the old
 * movement and leg standing (ruling T7a).
 *
 * AN EMPTY BANK LINE (ruling T8a, `creditPaymentEmpty`), after the door, has
 * nothing to unwind: kept a credit payment it is `recredit` with
 * `nothingToRemove`, and changed to another type it is saved as any row of
 * its table is.
 *
 * AN UNLINKED CREDIT PAYMENT OR LEG is otherwise refused with `NOT_LINKED`.
 * The one exception is an unlinked leg that would be recorded as a revolving
 * repayment: that is the loop `LEG_REFUSAL` describes, and the bank line is
 * the row that can be corrected.
 *
 * INVOICE LINKS ARE RELEASED, NOT REFUSED (`typeChangeReleaseNotice`).
 * (Mintflow 3cba289, d521bb0; delivery 2: 2e4e776, 44fa6f8, 9f23e31.)
 */
export function planSave(ctx: SaveContext): SavePlan {
  const to = tableForType(ctx.nextType)
  const destination = TYPE_LABELS[ctx.nextType]

  // A new row has no history to protect and no table to leave.
  if (!ctx.rowId || !ctx.sourceTable) return { kind: 'insert', table: to }

  const linked = ctx.creditPaymentLinked === true
  const wasCredit = ctx.currentType === 'credit_payment'
  const staysCredit = ctx.nextType === 'credit_payment'

  // A leg is what a repayment PRODUCES. Recording a revolving repayment from
  // an unlinked one writes a second movement for money already taken off the
  // balance, and the duplicate check cannot stop it: a principal leg's own
  // amount and date match the movement that wrote it. A linked leg opens its
  // whole payment, so it is not a leg here.
  if (ctx.rowIsCreditLeg && !linked) {
    return { kind: 'refuse', reason: ctx.paysRevolvingPrincipal && staysCredit ? LEG_REFUSAL : NOT_LINKED }
  }

  if (wasCredit) {
    // ── The revolving door ────────────────────────────────────────────────
    //
    // A PRINCIPAL REPAYMENT ON A REVOLVING LINE settles no instalment: it
    // records one movement, which carries this row's id and is therefore
    // FOUND rather than written twice, plus one expense leg beside it. A
    // repayment already posted as a credit payment that paid nothing is
    // corrected here, not by importing the statement again.
    //
    // ONLY FOR AN UNLINKED BANK LINE, kept a credit payment, THAT HAS PAID
    // NOTHING YET. A linked one is `recredit` below: updating it in place
    // would leave its old movement and leg standing. A bank line that
    // already settled an instalment has spent its money: as a principal
    // repayment too, the same dinars would pay the line's interest AND come
    // off its balance, counted twice in P&L analiza, Budžet i prognoza and
    // on the home page, and the schedule repriced off a balance that never
    // fell. `settledInstallmentCount` is therefore read for THIS save and not
    // only for a move.
    if (!linked && staysCredit && ctx.paysRevolvingPrincipal) {
      const settled = ctx.settledInstallmentCount ?? 0
      if (settled > 0) {
        return {
          kind: 'refuse',
          reason: `Ova transakcija već je zatvorila ${countOf(settled, 'ratu kredita', 'rate kredita', 'rata kredita')}, `
            + 'pa ne može da se upiše i kao povraćaj glavnice: isti novac bi platio kamatu linije I '
            + 'skinuo se sa njenog duga. Prvo ispravite ratu na stranici Krediti.',
        }
      }
      return { kind: 'update', table: to }
    }
    // An empty bank line (ruling T8a), AFTER the door: nothing to unwind. It
    // is posted on as it stands, or saved as any row of its table would be.
    if (!linked && ctx.creditPaymentEmpty) {
      if (staysCredit) return { kind: 'recredit', keepBankLine: true, nothingToRemove: true }
      return ctx.sourceTable === to ? { kind: 'update', table: to } : { kind: 'move', from: ctx.sourceTable, to }
    }
    if (!linked) return { kind: 'refuse', reason: NOT_LINKED }
    if (staysCredit) return { kind: 'recredit', keepBankLine: ctx.creditPaymentHasBankLine === true }
    return { kind: 'fromCredit', to }
  }

  // From here the row is not a credit payment. Converting it, or moving it to
  // the other table, leaves its id behind on whatever still points at it.
  const converting = ctx.nextType === 'credit_payment'
  if (converting || isCrossTableMove(ctx)) {
    const refusal = moveRefusal(ctx)
    if (refusal) return { kind: 'refuse', reason: refusal }
    if ((ctx.movementCount ?? 0) > 0) return { kind: 'refuse', reason: movementRefusal(destination) }
  }

  if (converting) {
    if ((ctx.splitLineCount ?? 0) > 0) return { kind: 'refuse', reason: SPLIT_REFUSAL }
    return { kind: 'convert', from: ctx.sourceTable }
  }

  if (ctx.sourceTable === to) return { kind: 'update', table: to }

  return { kind: 'move', from: ctx.sourceTable, to }
}

/**
 * What saving under a new type does to the invoices this payment paid, or
 * null when it does nothing to them.
 *
 * Only an invoice payment carries invoice links, so any other type releases
 * every one. The dialog shows this before the save and removes the links on
 * confirm.
 */
export function typeChangeReleaseNotice(nextType: TxType, invoiceNumbers: string[]): string | null {
  if (nextType === 'invoice_payment' || invoiceNumbers.length === 0) return null
  const n = invoiceNumbers.length
  return `Čuvanjem u tipu „${TYPE_LABELS[nextType]}“ od ovog plaćanja se ${plural(n, 'odvaja', 'odvajaju', 'odvaja')} `
    + `${countOf(n, 'faktura', 'fakture', 'faktura')} — ${invoiceNumbers.join(', ')}. `
    + (n === 1
      ? 'Vraća se u neplaćene, osim ako je pokriva neko drugo plaćanje.'
      : 'Vraćaju se u neplaćene, osim ako ih pokriva neko drugo plaćanje.')
    // A currency-difference row booked with the payment is its own row, and
    // the change does not touch it (taking it back is delivery 2). Said, so
    // a loss is not left on the P&L, or a gain on the invoice, unnoticed.
    // The quoted words are the start of that row's note (`entryNote` in
    // currencyDifference.ts: „Kursna razlika po fakturi …“).
    + ' Kursna razlika proknjižena uz ovo plaćanje se ne uklanja: u Glavnoj knjizi potražite '
    + `${invoiceNumbers.map(no => `„Kursna razlika po fakturi ${no}“`).join(' ili ')}.`
}

/**
 * What saving under a new type does to a paired pass-through's partner, or
 * null when it does nothing to it. Only a pass-through has a pair, so any
 * other type releases it.
 */
export function typeChangePairNotice(nextType: TxType, hasPair: boolean): string | null {
  if (!hasPair || nextType === 'passthrough') return null
  return `Čuvanjem u tipu „${TYPE_LABELS[nextType]}“ ova stavka se odvaja od svog para: druga stavka ponovo postaje neuparena.`
}
