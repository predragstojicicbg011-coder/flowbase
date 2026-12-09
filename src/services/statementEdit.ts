// ─── Editing a posted bank statement ────────────────────────────────────────
//
// A manual statement is posted as one batch: every row it creates carries the
// same `import_batch_id`, and an `import_logs` entry records the batch under
// `filing_ref`. That batch id is the only thing tying the rows together, so it
// is also the handle for going back and correcting them.
//
// Reopening a statement means turning stored rows back into the shape the entry
// grid uses. That mapping is the part worth testing — it runs in both
// directions, and a field dropped on the way out is a field silently blanked on
// the way back in.
//
// The work is split in two (Mintflow 97b1450):
//
//   a saved row      (one with a `tx_id`, in either table, credit payments
//                    included) is corrected in the entry dialog,
//                    `TransactionDialog`, which saves it when it is confirmed
//                    there — a type change, a move between the two tables and
//                    a conversion into a credit payment included. The grid
//                    then reads that one row back (`storedRowSeed`), and its
//                    statement line follows a corrected figure or date
//                    (`lineCorrection`); its cells are read-only.
//
//   the statement's  writes only the rows added in the grid and removes the
//   Save             rows marked ×, then rewrites the log entry. It never
//                    rewrites a saved row (`savedStatementNotice`,
//                    `monthsTouchedBySave`).
//
// A credit payment's principal and interest legs carry the statement's batch
// id since 20261125090000 (so deleting the statement takes them) and are left
// out of the grid by `statementLines`.

import { settledStatus } from './settleInvoice'
import { projectIdToInput } from './projects'
import { isRefundRow, type BankLine } from './refund'
import { signedBankAmount } from './statementLines'

export type RowSource = 'transactions' | 'passthrough'

export type TxType = 'direct' | 'invoice_payment' | 'passthrough' | 'credit_payment'

/** The subset of grid-row fields a stored row can populate. */
export interface RowSeed {
  tx_id: string
  source: RowSource
  locked: boolean
  date: string
  partner_name: string
  partner_id: string | null
  description: string
  debit: string
  credit: string
  currency: string
  reference_number: string
  model: string
  account_number: string
  tx_type: TxType
  tx_subtype: 'expense' | 'revenue'
  pt_direction: 'in' | 'out'
  pt_period: string
  linked_invoice_id: string
  pl_category_name: string
  pl_subcategory_name: string
  department_name: string
  revenue_stream: string
  /**
   * The row's project as the grid holds it: a project id, or '' for company
   * overhead. Convert with projectIdFromInput when writing.
   */
  project_id: string
  cf_type: string
  cf_frequency: string
  cf_next_month_est: string
  note: string
  /** An advance received (transactions.is_advance) — only on a direct revenue row. */
  is_advance: boolean
  /**
   * The statement line (`statement_lines`, 20261130150000) the booking was
   * made from, or null: a booking from before lines, or one with no account.
   */
  statement_line_id: string | null
}

/** Empty string rather than null, because every one of these binds to an input. */
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v))

const money = (v: unknown): string => (v === null || v === undefined || v === '' ? '' : String(v))

const numberOrNull = (v: unknown): number | null =>
  (v === null || v === undefined || v === '' ? null : Number(v))

/**
 * A row from `transactions`, as the entry grid would have held it.
 *
 * Revenue was typed into the credit column and expense into the debit column,
 * so `tx_subtype` is what decides which one it goes back into — except for a
 * refund: an expense stored with a minus (services/refund.ts), money that came
 * IN. It goes back into the credit column as the magnitude a person types, and
 * stays an expense; the grid puts the minus back when it is saved. A payroll
 * storno is one of these.
 */
export function txToSeed(tx: any, partnerName = ''): RowSeed {
  const isRevenue = tx.tx_subtype === 'revenue'
  const isRefund = isRefundRow({
    type: tx.type, tx_subtype: tx.tx_subtype,
    amount: numberOrNull(tx.amount), amount_rsd: numberOrNull(tx.amount_rsd),
  })
  const typed = numberOrNull(tx.amount)
  return {
    tx_id: tx.id,
    source: 'transactions',
    locked: tx.type === 'credit_payment',
    date: str(tx.transaction_date),
    partner_name: partnerName,
    partner_id: tx.partner_id ?? null,
    description: str(tx.note),
    debit: isRevenue || isRefund ? '' : money(tx.amount),
    credit: isRevenue
      ? money(tx.amount)
      : isRefund ? (typed === null ? '' : money(Math.abs(typed))) : '',
    currency: str(tx.currency) || 'RSD',
    reference_number: str(tx.reference_number),
    model: str(tx.model),
    account_number: str(tx.account_number),
    tx_type: (tx.type as TxType) || 'direct',
    tx_subtype: isRevenue ? 'revenue' : 'expense',
    pt_direction: 'out',
    pt_period: str(tx.transaction_date).slice(0, 7),
    linked_invoice_id: '',
    pl_category_name: str(tx.pl_category),
    pl_subcategory_name: str(tx.pl_subcategory),
    department_name: str(tx.department),
    revenue_stream: str(tx.revenue_stream),
    project_id: projectIdToInput(tx.project_id),
    cf_type: str(tx.cf_type),
    cf_frequency: str(tx.cf_frequency) || 'monthly',
    cf_next_month_est: money(tx.cf_next_month_est),
    note: '',
    is_advance: !!tx.is_advance,
    statement_line_id: tx.statement_line_id ?? null,
  }
}

/**
 * Is this stored row one of the principal or interest LEGS a credit payment
 * writes, rather than a line of the statement?
 *
 * Every row of that family carries `type = 'credit_payment'`; the bank line is
 * written with `pl_impact: false` and each leg with `pl_impact: true`, because
 * the leg is the row the P&L reads.
 */
export function isCreditLeg(tx: { type?: string | null; pl_impact?: boolean | null }): boolean {
  return tx.type === 'credit_payment' && tx.pl_impact === true
}

/**
 * The rows of a batch that are lines of the statement, in their order.
 *
 * A statement posted from 20261125090000 on stamps the credit legs with its
 * batch id, so that `delete_statement_cascade` takes them with the bank line.
 * They were never lines a person typed, and putting them in the grid would
 * show one payment three times and save the legs back as bank lines.
 */
export function statementLines<T extends { type?: string | null; pl_impact?: boolean | null }>(rows: T[]): T[] {
  return rows.filter(r => !isCreditLeg(r))
}

/**
 * A row from `passthrough`. It has no P&L side at all — money in transit is
 * recorded, not classified — so those fields come back at their defaults.
 */
export function passthroughToSeed(pt: any, partnerName = ''): RowSeed {
  const isIn = pt.direction === 'in'
  return {
    tx_id: pt.id,
    source: 'passthrough',
    locked: false,
    date: str(pt.transaction_date),
    partner_name: partnerName,
    partner_id: pt.partner_id ?? null,
    description: str(pt.note),
    debit: isIn ? '' : money(pt.amount),
    credit: isIn ? money(pt.amount) : '',
    currency: str(pt.currency) || 'RSD',
    reference_number: str(pt.reference_number),
    model: str(pt.model),
    account_number: str(pt.account_number),
    tx_type: 'passthrough',
    tx_subtype: isIn ? 'revenue' : 'expense',
    pt_direction: isIn ? 'in' : 'out',
    pt_period: str(pt.period_month) || str(pt.transaction_date).slice(0, 7),
    linked_invoice_id: '',
    pl_category_name: '', pl_subcategory_name: '',
    department_name: '', revenue_stream: '',
    project_id: '',
    cf_type: '', cf_frequency: 'monthly', cf_next_month_est: '',
    note: '',
    is_advance: false,
    statement_line_id: pt.statement_line_id ?? null,
  }
}

/**
 * A stored row from either table, as the grid holds it: its invoice link, and
 * whether it is stored split over several costs.
 *
 * The one place the editor turns a stored row into a grid row, used when the
 * statement is opened and again when the entry dialog has saved one row and
 * that row alone is read back.
 */
export function storedRowSeed(
  table: RowSource, stored: any,
  opts: { partnerName: string; linkedInvoiceId: string; isSplit: boolean },
): RowSeed & { stored_split: boolean } {
  if (table === 'passthrough') return { ...passthroughToSeed(stored, opts.partnerName), stored_split: false }
  return {
    ...txToSeed(stored, opts.partnerName),
    linked_invoice_id: opts.linkedInvoiceId,
    stored_split: opts.isSplit,
  }
}

/**
 * Which transaction types a row may be switched to in the grid.
 *
 * A saved row is not reclassified here at all: it is corrected in the entry
 * dialog, which saves it on confirm and is the one place a type change is
 * written. A row being added for the first time may be anything except a
 * credit payment, which has to go through the normal posting flow so its
 * installments follow.
 */
export function allowedTypes(row: { tx_id?: string; source?: RowSource; locked?: boolean }): TxType[] {
  if (row.locked) return ['credit_payment']
  if (!row.tx_id) return ['direct', 'invoice_payment', 'passthrough']
  return []
}

/**
 * What the statement's Save says it wrote: the rows it added and removed, and
 * (FlowBase) the saved rows it linked to an invoice from before books start.
 */
export function savedStatementNotice(added: number, removed: number, linked = 0): string {
  const parts: string[] = []
  if (added > 0) parts.push(`dodato stavki: ${added}`)
  if (removed > 0) parts.push(`uklonjeno: ${removed}`)
  if (linked > 0) parts.push(`povezano sa fakturom: ${linked}`)
  return parts.length === 0 ? 'Izvod je sačuvan.' : `Izvod je sačuvan — ${parts.join(', ')}.`
}

/**
 * The months the statement's Save writes into, for the closed-period check:
 * those of the rows it adds and the rows it removes (and of the saved rows
 * when it carries a changed statement number onto them). A saved row is not
 * otherwise written by it, so its month does not count.
 */
export function monthsTouchedBySave(added: { date?: string }[], removed: { date?: string }[]): string[] {
  const months = new Set<string>()
  for (const r of [...added, ...removed]) if (r.date) months.add(r.date.slice(0, 7))
  return Array.from(months).sort()
}

/** Whether any of this row's fields may be changed. */
export function isRowEditable(row: { locked?: boolean }): boolean {
  return !row.locked
}

export interface StatementSpan {
  date_from: string | null
  date_to: string | null
  row_count: number
}

/**
 * The header figures an `import_logs` entry carries, recomputed from whatever
 * the statement holds now. A row without a date cannot narrow the span.
 */
export function statementSpan(rows: { date?: string }[]): StatementSpan {
  const dates = rows.map(r => r.date).filter((d): d is string => !!d).sort()
  return {
    date_from: dates[0] ?? null,
    date_to: dates[dates.length - 1] ?? null,
    row_count: rows.length,
  }
}

/** What an import_logs entry is called, given the statement number typed for it. */
export function statementLabel(statementNumber: string): string {
  const n = (statementNumber || '').trim()
  return n ? `Izvod #${n}` : 'Ručni unos'
}

/**
 * What an edited statement's log entry should be called, and how its default
 * note should read.
 *
 * The editor was built for statements typed in by hand, so on save it renamed
 * the log `Izvod #<broj>` and noted it as entered manually. A statement that
 * came out of a bank file has a name already -- the file's -- and calling it
 * manual would lose the only record of where those rows came from, on the one
 * screen anybody goes looking.
 */
export function editedStatementName(
  origin: { fromFile?: boolean; fileName?: string | null },
  statementNumber: string,
): string {
  if (origin.fromFile && origin.fileName) return origin.fileName
  return statementLabel(statementNumber)
}

export function editedStatementNote(
  origin: { fromFile?: boolean },
  rowCount: number,
): string {
  return origin.fromFile ? `Stavki: ${rowCount}` : `Ručno uneto stavki: ${rowCount}`
}

/**
 * An invoice's status from what has been allocated against it.
 *
 * The tenth of a percent that used to be written here was a fudge for
 * settlement arithmetic that went through the reporting currency and came
 * back rounded. It does not any more — see services/settleInvoice.ts — so the
 * tolerance is a para, and the rule is that module's rather than a fourth
 * copy of it.
 */
export function invoiceStatus(
  allocated: number, invoiceAmount: number, invoiceAmountRsd?: number | null,
  advanceDeducted?: number | string | null,
): 'unpaid' | 'partial' | 'paid' {
  // A revenue billing's advance deducted is settled, as v_invoice_status
  // counts it (20261008180000). `allocated` is money only.
  return settledStatus(invoiceAmount, allocated, invoiceAmountRsd, Number(advanceDeducted) || 0)
}

/** What a grid row is worth: debit is money out, credit is money in. */
export function rowAmount(row: { debit?: string; credit?: string }): { amount: number; isExpense: boolean } {
  const debit = parseFloat(row.debit || '') || 0
  const credit = parseFloat(row.credit || '') || 0
  return debit > 0 ? { amount: debit, isExpense: true } : { amount: credit, isExpense: false }
}

/** A grid row's two boxes as the refund rule reads them (services/refund.ts). */
export function rowLine(row: { debit?: string; credit?: string }): BankLine {
  const figure = (s?: string): number | null => {
    const n = parseFloat(s || '')
    return isNaN(n) ? null : n
  }
  return { debit: figure(row.debit), credit: figure(row.credit) }
}

/**
 * What a saved row's statement line has to be rewritten to, once the entry
 * dialog has saved the row, or null when it already says what the bank
 * wrote. Measured against the LINE as it is stored, never against the grid's
 * memory of the row: a row reclassified earlier (a revenue made an expense,
 * an UPLATA made an ISPLATA) now shows its figure in the other box, and a
 * later correction must not carry that box onto the line.
 *
 * The line's SIGN is what the bank printed and never changes here: a new
 * figure (compared to the cent, so 1500 and 1500.00 are one figure) is
 * written with the line's own sign. On a typed statement a new date moves
 * the line; with the figure unchanged only `statement_date` is written. A
 * FILE statement's line stays on the bank's date (a Halcom line carries its
 * cover's date), so only its amount is ever rewritten. No line, or a row
 * with no figure, has nothing to correct.
 */
export function lineCorrection(
  row: { date: string; debit: string; credit: string },
  line: { amount: number | string; statement_date: string } | null,
  opts: { fromFile?: boolean } = {},
): { statement_date?: string; amount?: number } | null {
  if (!line) return null
  const cents = (n: number): number => Math.round(n * 100)
  const figure = rowLine(row)
  const magnitude = Math.abs(signedBankAmount(figure.debit, figure.credit))
  if (cents(magnitude) === 0) return null
  const was = Number(line.amount)
  const amountChanged = cents(magnitude) !== cents(Math.abs(was))
  const patch: { statement_date?: string; amount?: number } = {}
  if (amountChanged) patch.amount = (was < 0 ? -1 : 1) * magnitude
  if (!opts.fromFile && row.date && row.date !== String(line.statement_date).slice(0, 10)) patch.statement_date = row.date
  return Object.keys(patch).length > 0 ? patch : null
}
