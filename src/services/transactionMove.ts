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
// Not every row is free to leave `transactions`. An allocated payment and a
// settled credit instalment both hold a reference to the transaction id, and
// this dialog cannot unwind either; moving the row would leave an invoice
// part-paid by something that no longer exists. Those are refused up front,
// before anything is written, with the reason named. A refusal the owner can
// act on beats a half-done move.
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
  /** Rows in `invoice_transaction_links` pointing at this transaction. */
  invoiceLinkCount?: number
  /** Rows in `credit_installments` this transaction settled. */
  settledInstallmentCount?: number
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


/**
 * Why this row may not leave the table it is in, or null if it may.
 *
 * Both reasons are references held elsewhere that name this transaction's id.
 * Moving the row means inserting a new one under a new id and soft-deleting
 * this one, and neither the invoice allocation nor the instalment's
 * `paid_amount` and status would follow it.
 */
export function moveRefusal(ctx: SaveContext): string | null {
  const destination = TYPE_LABELS[ctx.nextType]

  if (ctx.currentType === 'credit_payment') {
    return `Ovo je otplata kredita i ne može se promeniti u tip „${destination}“. `
      + 'Zatvorila je rate u Kreditima i proknjižila posebne stavke glavnice i kamate, '
      + 'a ovaj dijalog to ne može da poništi. Stornirajte je u Kreditima i proknjižite ponovo.'
  }

  const links = ctx.invoiceLinkCount ?? 0
  if (links > 0) {
    return `Ova transakcija plaća ${countOf(links, 'fakturu', 'fakture', 'faktura')} i ne može se promeniti u tip „${destination}“. `
      + `Premeštanjem bi ${plural(links, 'faktura ostala delimično plaćena', 'fakture ostale delimično plaćene', 'fakture ostale delimično plaćene')} transakcijom koja više ne postoji. `
      + 'Prvo uklonite raspodelu na fakturu.'
  }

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
  | { kind: 'refuse'; reason: string }

/**
 * What the save has to do: insert one row, update one row, move a row between
 * the two tables, or refuse and say why.
 *
 * Credit payments are refused in both directions on a saved row. A credit
 * payment does far more than write itself — it settles instalments and posts
 * principal and interest as separate rows that carry no reference back — so
 * re-saving one would post the whole lot a second time, and turning some other
 * row into one would post the credit rows while leaving the original row
 * untouched under its old type. `statementEdit.allowedTypes` states the same
 * rule from the statement grid's side: a saved row may become `direct` or
 * `invoice_payment`, and a credit payment may become nothing at all.
 *
 * ONE EXCEPTION, AND IT IS NARROW IN THREE WAYS: the row is already a credit
 * payment, it is the BANK LINE and not one of the legs, and it has settled no
 * instalment. That path settles nothing and its movement carries the row's id,
 * so saving it twice is caught rather than doubled. See the comment at the
 * branch for what each of the three refusals prevents. (Mintflow 3cba289,
 * d521bb0.)
 */
export function planSave(ctx: SaveContext): SavePlan {
  const to = tableForType(ctx.nextType)

  // A new row has no history to protect and no table to leave.
  if (!ctx.rowId || !ctx.sourceTable) return { kind: 'insert', table: to }

  if (ctx.currentType === 'credit_payment' && ctx.nextType !== 'credit_payment') {
    return { kind: 'refuse', reason: moveRefusal(ctx) as string }
  }

  if (ctx.nextType === 'credit_payment') {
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
    // ONLY FROM A ROW THAT IS ALREADY A CREDIT PAYMENT. Turning a `direct`
    // expense into one would leave its own P&L classification standing beside
    // the principal leg and count the same money twice.
    //
    // AND ONLY FROM A BANK LINE THAT HAS PAID NOTHING YET. `currentType` is
    // the row's `type` column, and EVERY row this family writes carries
    // `credit_payment` there — the bank line, and each principal and interest
    // leg beside it. So the type alone opens the door far too wide, and the
    // two refusals below are what make it the one row it was meant for:
    //
    //   A LEG is what a repayment produces, not a repayment. Recording one
    //   from a leg writes a second movement for money already taken off the
    //   balance, and the duplicate check cannot stop it: a principal leg's own
    //   amount and date match the movement that wrote it, so the owner is
    //   asked a question he answers by pressing again.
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
    if (ctx.paysRevolvingPrincipal && ctx.currentType === 'credit_payment') {
      if (ctx.rowIsCreditLeg) {
        return {
          kind: 'refuse',
          reason: 'Ova stavka je jedan od P&L redova koje otplata kredita upisuje — glavnica ili '
            + 'kamata — a ne stavka izvoda iz koje su nastali, pa sama ne može da se upiše kao '
            + 'povraćaj glavnice: takav red je ono što povraćaj proizvodi. Otvorite stavku izvoda u '
            + 'Glavnoj knjizi i upišite povraćaj na njoj.',
        }
      }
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
    return {
      kind: 'refuse',
      reason: 'Otplata kredita ne može da se proknjiži iz postojeće stavke. Ona zatvara rate i '
        + 'upisuje posebne stavke glavnice i kamate, a ova stavka bi ostala pod starim tipom. '
        + 'Proknjižite otplatu kredita kao novu transakciju.',
    }
  }

  if (ctx.sourceTable === to) return { kind: 'update', table: to }

  const refusal = moveRefusal(ctx)
  if (refusal) return { kind: 'refuse', reason: refusal }

  return { kind: 'move', from: ctx.sourceTable, to }
}
