// ─── A saved row, read fresh for the entry dialog ───────────────────────────
//
// Edit on the Transactions page opens `TransactionDialog` on a row read again
// from the table it lives in, a pass-through as much as a transaction. The read
// lives here so every caller reads the same columns (Mintflow 114b8b5).
//
// Mintflow also masks an employee partner's name here for a reader who may not
// open Payroll. FlowBase has no such mask anywhere — partners carry no
// employee flag — so the row is handed over as read.
//
// ── A credit payment opens as a whole ───────────────────────────────────────
//
// A credit payment is a bank line and its principal and interest rows, and
// since delivery 2 every one of those rows names its payment. Opening ANY row
// of a linked payment -- the bank line or one of its legs -- opens the whole
// payment: the dialog is given the payment's own row, and the payment as
// `readCreditPayment` read it, so it can preselect the credit and the
// instalments and say what a change removes.
//
// The payment's own row is its bank line when it has one. A payment typed in
// the dialog has none: its first leg is its id, and it opens with that leg's
// date, company, bank and partner but with the PAYMENT's amount and currency
// (its legs' sum, in the credit's currency), the note the owner typed rather
// than the leg's, and no classification -- a leg's is the credit's, which a
// change to another type must not inherit unasked. Its rates are the leg's
// own: in FlowBase a leg carries `exchange_rate` (dinars per unit of its
// currency) and `eur_rate` as the dialog types them, so nothing is inverted
// (Mintflow turns a dollars-per-unit rate back; FlowBase has no such rate).

import type { MovementClient } from './recordCreditMovement'
import type { TxTable } from './transactionMove'
import { bookAmountsAtRate } from './bookAmounts'
import { readCreditPayment, type CreditPaymentRead, type RemovalClient } from './creditPaymentRemoval'

/** The columns and embeds `TransactionDialog` reads off a saved row. */
export const EDIT_SELECT = '*, companies(name,currencies), banks(name), partners(name)'

/**
 * What a credit row's note says after the credit's wording: what the owner
 * typed. FlowBase writes " | stavka izvoda: " (creditClassification.creditNote);
 * " | bank line: " is the wording of rows ported from before it.
 */
const TYPED_AFTER = [' | stavka izvoda: ', ' | bank line: ']

function typedNote(note: string): string {
  let at = -1
  let sep = ''
  for (const s of TYPED_AFTER) {
    const i = note.indexOf(s)
    if (i >= 0 && (at < 0 || i < at)) { at = i; sep = s }
  }
  return at < 0 ? '' : note.slice(at + sep.length)
}

/**
 * A payment typed in the dialog, as the dialog shows a payment: the anchor
 * leg's date, company, bank and partner, with the payment's amount and
 * currency. Never called for a payment with a bank line.
 */
function paymentWithoutBankLine(anchor: any, payment: Extract<CreditPaymentRead, { linked: true }>): any {
  const amount = payment.amount ?? anchor.amount
  const currency = payment.currency ?? anchor.currency
  // The payment's book columns at the leg's own rates; a rate that cannot
  // book it leaves them unknown rather than the anchor leg's alone.
  let book: { amount_rsd: number | null; amount_eur: number | null } = { amount_rsd: null, amount_eur: null }
  try {
    const b = bookAmountsAtRate(Number(amount), String(currency), Number(anchor.exchange_rate), Number(anchor.eur_rate))
    book = { amount_rsd: b.amount_rsd, amount_eur: b.amount_eur }
  } catch {
    // Left unknown: the dialog books the payment again from amount and rates.
  }
  return {
    ...anchor,
    amount,
    currency,
    ...book,
    note: typedNote(String(anchor.note ?? '')) || null,
    pl_category: null,
    pl_subcategory: null,
    department: null,
    dept_subcategory: null,
    expense_description: null,
  }
}

/**
 * The row by id from its table. A row that is gone — deleted in another tab
 * since the list was read — is said, not opened empty.
 *
 * A credit-payment row of `transactions` also answers `creditPayment`, the
 * payment as `readCreditPayment` reads it, and a row of a LINKED payment is
 * answered as the payment's own row (see the header). A credit row whose
 * payment cannot be read is not opened: what a change would remove would not
 * be known.
 */
export async function readRowForEdit(
  client: MovementClient, table: TxTable, id: string,
): Promise<{ ok: true; row: any; creditPayment?: CreditPaymentRead } | { ok: false; message: string }> {
  const read = async (rowId: string) => client.from(table).select(EDIT_SELECT).eq('id', rowId).maybeSingle()
  const { data, error } = await read(id)
  if (error || !data) {
    return { ok: false, message: `Stavka nije mogla da se otvori: ${error?.message ?? 'više ne postoji'}.` }
  }
  if (table !== 'transactions' || data.type !== 'credit_payment') return { ok: true, row: data }

  const creditPayment = await readCreditPayment(client as unknown as RemovalClient, id)
  const cannot = (why: string) =>
    ({ ok: false as const, message: `Stavka nije mogla da se otvori: ${why.trim().replace(/\.+$/, '')}.` })
  if (!creditPayment.ok) return cannot(creditPayment.message)
  if (!creditPayment.linked) return { ok: true, row: data, creditPayment }

  // The payment's own row: its bank line, or its anchor leg.
  const ownId = creditPayment.bankLine?.id
    ?? (creditPayment.legs.find(l => l.id === creditPayment.paymentId) ?? creditPayment.legs[0])?.id
    ?? id
  let own: any = data
  if (ownId !== id) {
    const again = await read(ownId)
    if (again.error || !again.data) return cannot(again.error?.message ?? 'njena otplata više ne postoji')
    own = again.data
  }
  const row = creditPayment.bankLine ? own : paymentWithoutBankLine(own, creditPayment)
  return { ok: true, row, creditPayment }
}
