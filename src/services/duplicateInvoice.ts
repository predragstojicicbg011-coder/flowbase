// Duplicating an invoice: the original becomes a new draft dated today.
//
// Everything that says what the invoice IS -- partner, company, direction,
// classification, project or lease, currency and amount, cash-flow type,
// note and tags -- is carried over. What belonged to the original document
// alone is not: its number, its rates and book columns (today's are fetched
// when the dialog opens), the links it was part of, the advance it deducted,
// the month of rent it billed, its status and its deletion. A spread cost and
// a payment plan are carried over, moved by as many months as the copy is.

import { hasPostingTag } from './payroll/partnerMatch'

const DAY_MS = 86400000

function toUtcDays(ymd: string): number {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number)
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS)
}

function fromUtcDays(days: number): string {
  return new Date(days * DAY_MS).toISOString().slice(0, 10)
}

/** Whole months from the month of `from` to the month of `to` (negative when earlier). */
function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.slice(0, 10).split('-').map(Number)
  const [ty, tm] = to.slice(0, 10).split('-').map(Number)
  return (ty - fy) * 12 + (tm - fm)
}

/** The `day` of the month `shift` months after the month of `base`, clamped to that month's last day. */
function inMonth(base: string, shift: number, day: number): string {
  const [y, m] = base.slice(0, 10).split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 + shift, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(day, last)))
    .toISOString().slice(0, 10)
}

/**
 * Whether the row menu offers Duplicate: an ordinary invoice only, never a
 * note, a proforma or an advance invoice. Nor an invoice a payroll posting
 * wrote: those carry the posting's tag in their note (`[knjiženje …]`, or the
 * legacy `[posting …]`), and the next payroll is posted, never copied.
 */
export function canDuplicate(row: {
  document_type?: string | null
  note?: string | null
}): boolean {
  return row.document_type === 'invoice' && !hasPostingTag(row.note)
}

/** The original as a new draft dated `today` (`YYYY-MM-DD`), without an id. */
export function draftFromInvoice(row: Record<string, any>, today: string): Record<string, any> {
  const draft: Record<string, any> = { ...row }
  delete draft.id

  let due: string | null = null
  if (row.invoice_date && row.due_date) {
    const gap = toUtcDays(row.due_date) - toUtcDays(row.invoice_date)
    due = fromUtcDays(toUtcDays(today) + gap)
  }

  draft.invoice_date = today
  draft.due_date = due
  draft.invoice_number = ''
  // The dialog copies a typed number into the payment reference; a reference
  // that is the original's number is the original's. One of its own (a
  // supplier's fixed account reference) is kept.
  if (row.reference_number && row.reference_number === row.invoice_number) draft.reference_number = ''
  draft.exchange_rate = null
  draft.eur_rate = null
  draft.amount_rsd = null
  draft.amount_eur = null
  draft.adjusts_invoice_id = null
  draft.parent_invoice_id = null
  draft.advance_refs = null
  draft.advance_used = null
  draft.advance_deducted = null
  draft.advance_deducted_rsd = null
  draft.advance_deducted_eur = null
  draft.service_month = null
  draft.deleted_at = null
  draft.status = null
  draft.prior_period = false
  // An indexed invoice stays indexed to the same currency and amount (plan
  // 2026-12-12). Present and null on a plain one, so the dialog reads the key.
  draft.index_currency = row.index_currency ?? null
  draft.index_amount = row.index_amount ?? null

  // The spread and the plan keep their distance from the invoice month, so a
  // copy made in December does not spread from November or fall due in the
  // past. The dialog writes them through set_invoice_spread / set_invoice_plan
  // after the insert, never in the insert itself; a bill with neither gets
  // neither. The lists of muted payments and lifted bills, and the bill's own
  // P&L before its first spread, belonged to the original alone.
  const from = row.invoice_date || today
  draft.spread_months = row.spread_months ?? null
  draft.spread_start = row.spread_start
    ? inMonth(today, monthsBetween(from, row.spread_start), 1)
    : null
  draft.plan_count = row.plan_count ?? null
  draft.plan_day = row.plan_day ?? null
  draft.plan_first_due = row.plan_first_due
    ? inMonth(today, monthsBetween(from, row.plan_first_due),
        row.plan_day || Number(String(row.plan_first_due).slice(8, 10)))
    : null
  draft.spread_muted_tx_ids = null
  draft.spread_later_muted_tx_ids = null
  draft.spread_lifted_bills = null
  draft.spread_prior_pl = null
  return draft
}
