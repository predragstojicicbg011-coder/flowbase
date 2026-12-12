// What a to-pay list counts, read off `v_invoice_status` (20261212110000).
//
// `due_now` is what is due by the end of this month: for an instalment plan,
// the open instalments due by then; for a bill without a plan, what remains.
// `next_due_date` is the first uncovered instalment's due date, or the bill's
// own due date. So an instalment is to pay only from the month it falls due.
//
// The money is read from the book the caller shows: `due_now_rsd` or
// `due_now_eur`, and an instalment's `open_rsd` or `open_eur`. `due_now`
// itself is in the bill's own currency and only decides whether anything is
// due at all.
import type { PlanInstalment } from './spreadPlan'

export type DueBook = 'RSD' | 'EUR'

export type DueRow = {
  due_now?: number | string | null
  due_now_rsd?: number | string | null
  due_now_eur?: number | string | null
  next_due_date?: string | null
  plan_instalments?: PlanInstalment[] | null
}

export type DueSummary = { count: number; total: number; overdueCount: number; overdueTotal: number }

/** `row[base_rsd]` or `row[base_eur]` as a number; missing is zero. */
const inBook = (row: object, base: string, book: DueBook): number =>
  Number((row as Record<string, unknown>)[`${base}_${book.toLowerCase()}`]) || 0

export function isToPay(r: DueRow): boolean {
  return (Number(r.due_now) || 0) > 0.005
}

export function isOverdue(r: DueRow, today: string): boolean {
  return isToPay(r) && !!r.next_due_date && r.next_due_date < today
}

// What of a row is PAST due, in the book. A plan counts only its instalments
// due before today that are still open (more than a para); a later instalment
// this month is due, not overdue. A row without a plan is overdue as a whole.
function overdueOf(r: DueRow, today: string, book: DueBook): number {
  if (!r.plan_instalments) return inBook(r, 'due_now', book)
  return r.plan_instalments
    .filter(k => k.due_date < today && (Number(k.open) || 0) > 0.01)
    .reduce((s, k) => s + inBook(k, 'open', book), 0)
}

export function dueSummary(rows: DueRow[], today: string, book: DueBook = 'RSD'): DueSummary {
  const out: DueSummary = { count: 0, total: 0, overdueCount: 0, overdueTotal: 0 }
  for (const r of rows) {
    if (!isToPay(r)) continue
    out.count += 1
    out.total += inBook(r, 'due_now', book)
    if (isOverdue(r, today)) {
      out.overdueCount += 1
      out.overdueTotal += overdueOf(r, today, book)
    }
  }
  const cents = (x: number) => Math.round(x * 100) / 100
  return { ...out, total: cents(out.total), overdueTotal: cents(out.overdueTotal) }
}
