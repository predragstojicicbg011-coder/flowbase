// Duplicating an invoice: the original becomes a new draft dated today.
//
// Everything that says what the invoice IS -- partner, company, direction,
// classification, project or lease, currency and amount, cash-flow type,
// note and tags -- is carried over. What belonged to the original document
// alone is not: its number, its rates and book columns (today's are fetched
// when the dialog opens), the links it was part of, the advance it deducted,
// the month of rent it billed, its status and its deletion.

import { hasPostingTag } from './payroll/partnerMatch'

const DAY_MS = 86400000

function toUtcDays(ymd: string): number {
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number)
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS)
}

function fromUtcDays(days: number): string {
  return new Date(days * DAY_MS).toISOString().slice(0, 10)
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
  return draft
}
