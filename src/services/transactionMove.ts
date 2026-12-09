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
// now become one. The row itself becomes the bank line, and the principal and
// interest legs, the settled instalments and any revolving movement are
// written beside it. The reverse is not offered yet: a credit payment cannot
// be changed into anything else, nor posted again against other instalments,
// because nothing here can unwind what it already wrote.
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


const creditSourceRefusal = (destination: string) =>
  `Ovo je otplata kredita i za sada ne može da se promeni u tip „${destination}“. `
  + 'Zatvorila je rate u Kreditima i proknjižila posebne stavke glavnice i kamate, '
  + 'a ovaj dijalog to za sada ne može da poništi. Stornirajte je u Kreditima i proknjižite ponovo.'

const LEG_REFUSAL = 'Ova stavka je jedan od P&L redova koje otplata kredita upisuje — glavnica ili '
  + 'kamata — a ne stavka izvoda iz koje su nastali. Otvorite stavku izvoda u Glavnoj knjizi i ispravite je tamo.'

const CREDIT_AGAIN_REFUSAL = 'Ova otplata kredita za sada ne može ponovo da se proknjiži niti da se prebaci na drugu ratu. '
  + 'Njene rate su zatvorene, a stavke glavnice i kamate su upisane. '
  + 'Stornirajte je u Kreditima i proknjižite ponovo.'

const movementRefusal = (destination: string) =>
  `Ova transakcija je upisala kretanje na revolving liniji, a promena u tip „${destination}“ `
  + 'ostavila bi to kretanje za sobom. Umesto toga je obrišite i unesite ponovo.'

const SPLIT_REFUSAL = 'Ova transakcija je podeljena na više troškova, a otplata kredita nema sopstvenu '
  + 'klasifikaciju. Prvo uklonite podelu, pa je promenite u otplatu kredita.'

/**
 * Why this row may not leave the table it is in, or null if it may.
 *
 * A credit payment may not leave its type at all: it settled instalments and
 * wrote separate principal and interest rows that this dialog cannot unwind
 * yet. A settled instalment is a reference held elsewhere that names this
 * transaction's id; moving the row means inserting a new one under a new id
 * and soft-deleting this one, and the instalment's `paid_amount` and status
 * would not follow it.
 *
 * Invoice links are not a reason. The dialog releases them, after naming the
 * invoices — see `typeChangeReleaseNotice`.
 */
export function moveRefusal(ctx: SaveContext): string | null {
  const destination = TYPE_LABELS[ctx.nextType]

  if (ctx.currentType === 'credit_payment') return creditSourceRefusal(destination)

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
  | { kind: 'refuse'; reason: string }

/**
 * What the save has to do: insert one row, update one row, move a row between
 * the two tables, convert a saved row into a credit payment, or refuse and say
 * why. The first rule that matches decides.
 *
 * A NON-CREDIT ROW MAY NOW BE CONVERTED into a credit payment, from either
 * table. The row itself becomes the bank line — its P&L classification is
 * cleared, so the principal leg is the only expense left standing — and the
 * legs, instalments and any movement are written beside it. It is refused only
 * where something would be left behind: an instalment it already settled, a
 * revolving movement it already recorded, or a split over several costs.
 *
 * A credit payment, once saved, is still refused in every direction but one:
 * it settled instalments and posted principal and interest as separate rows,
 * and this dialog cannot unwind them yet — so it may become nothing else, and
 * may not be posted again against other instalments. A LEG of a credit
 * payment is refused whatever it is changed to; the bank line is the row to
 * correct.
 *
 * INVOICE LINKS ARE RELEASED, NOT REFUSED. A row that pays invoices may change
 * type and table like any other; the dialog names the invoices it releases
 * (`typeChangeReleaseNotice`) and removes the links on confirm.
 *
 * ONE EXCEPTION ON A CREDIT PAYMENT, AND IT IS NARROW: the row is already a
 * credit payment, it is the BANK LINE and not one of the legs, and it has
 * settled no instalment. That path settles nothing and its movement carries
 * the row's id, so saving it twice is caught rather than doubled. See the
 * comment at the branch for what each refusal prevents. (Mintflow 3cba289,
 * d521bb0.)
 */
export function planSave(ctx: SaveContext): SavePlan {
  const to = tableForType(ctx.nextType)
  const destination = TYPE_LABELS[ctx.nextType]

  // A new row has no history to protect and no table to leave.
  if (!ctx.rowId || !ctx.sourceTable) return { kind: 'insert', table: to }

  if (ctx.rowIsCreditLeg) return { kind: 'refuse', reason: LEG_REFUSAL }

  if (ctx.currentType === 'credit_payment' && ctx.nextType !== 'credit_payment') {
    return { kind: 'refuse', reason: creditSourceRefusal(destination) }
  }

  if (ctx.currentType === 'credit_payment') {
    // ── The one door a saved row may go through ───────────────────────────
    //
    // A credit payment is refused on a saved row because saving it again
    // settles its instalments a second time and posts a second pair of legs.
    // A PRINCIPAL REPAYMENT ON A REVOLVING LINE settles no instalment at all:
    // it records one movement, which carries this row's id and is therefore
    // FOUND rather than written twice, plus one expense leg beside it.
    //
    // It is the case of a repayment already posted as a credit payment that
    // paid nothing: a posted row is corrected in the transaction dialog, not
    // by importing the statement again.
    //
    // THIS DOOR IS CREDIT PAYMENT TO CREDIT PAYMENT ONLY. A row that is not a
    // credit payment never reaches it: turning one into a credit payment is a
    // separate path further down, `convert`, which clears the row's own P&L
    // classification and makes the row itself the bank line, so the principal
    // leg is the only expense left and the same money is not counted twice.
    //
    // AND ONLY FROM A BANK LINE THAT HAS PAID NOTHING YET. `currentType` is
    // the row's `type` column, and EVERY row this family writes carries
    // `credit_payment` there — the bank line, and each principal and interest
    // leg beside it. So the type alone opens the door far too wide, and two
    // refusals make it the one row it was meant for — the first one earlier in
    // `planSave`, before any credit-payment branch, the second one below:
    //
    //   A LEG is what a repayment produces, not a repayment. Recording one
    //   from a leg writes a second movement for money already taken off the
    //   balance, and the duplicate check cannot stop it: a principal leg's own
    //   amount and date match the movement that wrote it, so the owner is
    //   asked a question he answers by pressing again. That is why `planSave`
    //   refuses a leg first, whatever it is being changed to.
    //
    //   A BANK LINE THAT ALREADY SETTLED AN INSTALMENT has spent its money. If
    //   it also became a principal repayment, the same dinars would pay the
    //   line's interest AND come off its balance: the expense is counted twice
    //   in P&L analiza, Budžet i prognoza and on the home page, and the whole
    //   interest schedule is repriced from that month off a balance that never
    //   fell. Nothing on screen would say so.
    //
    // `settledInstallmentCount` is therefore read for THIS save and not only
    // for a move. A credit payment staying a credit payment is not a move, so
    // a caller that only counts on a move hands this branch a hard zero.
    if (ctx.paysRevolvingPrincipal) {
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
    return { kind: 'refuse', reason: CREDIT_AGAIN_REFUSAL }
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
