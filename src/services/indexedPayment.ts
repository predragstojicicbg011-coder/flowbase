// ─── indexedPayment ─────────────────────────────────────────────────────────
//
// What every payment path does with an invoice indexed to a foreign currency
// (FlowBase's port of Mintflow's indexedPayment.ts, plan 2026-12-12). The
// arithmetic is `settleIndexed`'s and the posting `postIndexedDifference`'s,
// both in `indexedInvoice.ts`; this module only carries a payment to them and
// back:
//
//   - which invoice is settled as indexed (both columns set, a positive
//     amount, a document with a P&L of its own: a credit note, a proforma and
//     an advance invoice are settled as before);
//   - the two rates on the payment's own date, from `indexRates` and so from
//     `getRate` only: the index currency's, and the payment's where it is in
//     another currency than the invoice;
//   - the payment's part in the invoice's currency, the settlement, and what
//     is left of the payment to move on, never below 0;
//   - the rates the difference is booked at: the payment row's own, carried
//     into the invoice's currency, so both books of the entry come from the
//     payment's date as the bank line's do;
//   - the sentences that refuse a payment when a rate or the template is
//     missing.
//
// Bulk import, the bank statement, the transaction dialog and the reconcile
// panel all come through here.

import type { QuickFillScript } from '../data/quickfill'
import type { InvoiceMoney } from './invoiceLinks'
import {
  isIndexedInvoice, settleIndexed, postIndexedDifference, NO_TEMPLATE,
  type IndexedSettlement, type InsertClient, type DifferenceBookRates,
} from './indexedInvoice'
import { indexRateOn, RateUnavailable } from './indexRates'
import { srDate } from './currencyService'
import { round2 } from './bookAmounts'

const cents = (n: number): number => round2(n)

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : NaN
}

/** A row without a currency is a dinar row in FlowBase. */
const ccy = (c: string | null | undefined): string => c || 'RSD'

/** An invoice as the payment paths read it: `invoices` or `v_invoice_status`. */
export interface IndexedInvoiceRow extends InvoiceMoney {
  id: string
  invoice_number?: string | null
  /** `expense` (a supplier bill) or `revenue` (a customer invoice). */
  type?: string | null
  index_currency?: string | null
  index_amount?: number | string | null
  /** The view's `remaining_index`, when the row came from it. */
  remaining_index?: number | string | null
  /** The legacy flag; not read here (`isIndexedInvoice` needs both columns). */
  is_indexed?: boolean | null
  /** `invoice` (or null, the same), `proforma`, `advance_invoice`, a note. */
  document_type?: string | null
  /** The bill's project, which its difference is booked on. */
  project_id?: string | null
}

/**
 * Documents that carry no P&L of their own: a proforma asks for a payment the
 * final invoice books, and an advance invoice records one already paid. Their
 * indexation is the final invoice's business, so they settle as plain
 * documents and book no currency difference.
 */
export const NO_PL_DOCUMENTS: readonly string[] = ['proforma', 'advance_invoice']

/**
 * Whether a payment settles this invoice as indexed.
 *
 * Both columns set, and a positive amount and index amount: a credit note
 * (a negative document) is settled as it always was, and a legacy row marked
 * `is_indexed` with no amount behaves exactly as before.
 */
export function settlesAsIndexed(inv: Partial<IndexedInvoiceRow> | null | undefined): boolean {
  if (!inv || !isIndexedInvoice(inv as any)) return false
  if (inv.document_type && NO_PL_DOCUMENTS.includes(inv.document_type)) return false
  return num(inv.amount) > 0 && num(inv.index_amount) > 0
    && inv.index_currency !== ccy(inv.currency)
}

/** A customer invoice reads the difference the other way round. */
export const indexedKind = (inv: { type?: string | null } | null | undefined): 'expense' | 'revenue' =>
  inv?.type === 'revenue' ? 'revenue' : 'expense'

/**
 * What is still owed in the index currency.
 *
 * The view's `remaining_index` where the row carries it; otherwise the view's
 * own formula, `round(index_amount * outstanding / amount, 2)`, over the
 * outstanding figure the caller already settles against.
 */
export function remainingIndexOf(inv: Partial<IndexedInvoiceRow>, outstanding: number): number {
  const fromView = inv.remaining_index
  if (fromView !== null && fromView !== undefined && fromView !== '' && num(fromView) >= 0) return num(fromView)
  if (!(outstanding > 0)) return 0
  // Mirrors v_invoice_status.remaining_index (20261212120000): round(index_amount * outstanding / amount, 2).
  return cents(num(inv.index_amount) * outstanding / num(inv.amount))
}

const label = (inv: Partial<IndexedInvoiceRow>) =>
  `Faktura ${inv.invoice_number || 'bez broja'}`

/** Refused when a rate the settlement needs has no official figure. Never guessed. */
export function rateRefusal(inv: Partial<IndexedInvoiceRow>, date: string, err?: unknown): string {
  const missing = err instanceof RateUnavailable ? err.currency : inv.index_currency
  return `${label(inv)} je vezana za ${inv.index_currency}, a kurs ${missing} za ${srDate(date)} nije dostupan, `
    + 'pa ovo plaćanje ne može da se zatvori sa njom. Kurs se ne pogađa.'
}

/** Refused when there is no currency-difference template to book under. */
export function templateRefusal(inv: Partial<IndexedInvoiceRow>): string {
  return `${label(inv)} je vezana za ${inv.index_currency}, a njena kursna razlika se knjiži sa plaćanjem. ${NO_TEMPLATE}`
}

/**
 * The rates one payment is settled at, on its own date.
 *
 * `rate`: units of the invoice's currency per unit of the index currency.
 * `payRate`: units of the invoice's currency per unit of the payment's; 1
 * when they share a currency. Throws `RateUnavailable` when either is missing.
 */
export interface PaymentRates { rate: number; payRate: number }

export async function paymentDateRates(
  inv: Partial<IndexedInvoiceRow>,
  paymentCurrency: string | null | undefined,
  date: string,
): Promise<PaymentRates> {
  const invoiceCurrency = ccy(inv.currency)
  const payCurrency = ccy(paymentCurrency)
  const rate = await indexRateOn(String(inv.index_currency), invoiceCurrency, date)
  const payRate = payCurrency === invoiceCurrency ? 1 : await indexRateOn(payCurrency, invoiceCurrency, date)
  return { rate, payRate }
}

/** The payment row's own book rates: RSD per unit of its currency, and RSD per EUR, at its date. */
export interface PaymentBook {
  exchangeRate: number
  eurRate: number
}

export interface IndexedPart {
  settlement: IndexedSettlement
  /** The payment's part for this invoice, in the invoice's currency. */
  payOwn: number
  /** What is left of the payment afterwards, in the PAYMENT's currency. Never below 0. */
  leftOnPayment: number
  /** The rates the difference is booked at: the invoice's currency and the euro, at the payment date. */
  bookRates: DifferenceBookRates
}

export interface IndexedPartRequest {
  invoice: Partial<IndexedInvoiceRow>
  /** What the invoice is still owed, in its own currency. */
  outstanding: number
  /** In the index currency; `remainingIndexOf`. */
  remainingIndex: number
  /** What is left of the payment for this invoice, in the payment's currency. */
  paymentLeft: number
  /**
   * The part already in the invoice's currency, where a person typed it (the
   * transaction dialog, the reconcile panel). Used as it is, not converted.
   */
  payOwn?: number
  rates: PaymentRates
  /** The payment row's `exchange_rate` and `eur_rate`. */
  paymentBook: PaymentBook
}

/**
 * One payment's part against one indexed invoice.
 *
 * The part is converted into the invoice's currency at the payment date and
 * handed to `settleIndexed`; what the invoice did not use goes back into the
 * payment's currency, clamped at 0, because a payment within half a cent of
 * closing closes at what is needed.
 */
export function settleIndexedPart(req: IndexedPartRequest): IndexedPart {
  const { invoice, rates } = req
  const payOwn = req.payOwn !== undefined
    ? cents(Math.max(0, req.payOwn))
    : cents(Math.max(0, req.paymentLeft) * rates.payRate)
  const settlement = settleIndexed({
    amount: num(invoice.amount),
    outstanding: Math.max(0, req.outstanding),
    indexAmount: num(invoice.index_amount),
    remainingIndex: Math.max(0, req.remainingIndex),
    payOwn,
    rate: rates.rate,
    kind: indexedKind(invoice),
  })
  const left = rates.payRate === 1
    ? req.paymentLeft - settlement.usedOwn
    : req.paymentLeft - settlement.usedOwn / rates.payRate
  const currency = ccy(invoice.currency)
  const eurRate = num(req.paymentBook?.eurRate)
  // RSD per unit of the invoice's currency at the payment date: the
  // payment's own rate, carried across by the payment date's cross rate.
  const exchangeRate = currency === 'RSD' ? 1
    : currency === 'EUR' ? eurRate
      : rates.payRate === 1 ? num(req.paymentBook?.exchangeRate)
        : num(req.paymentBook?.exchangeRate) / rates.payRate
  return {
    settlement,
    payOwn,
    leftOnPayment: Math.max(0, cents(left)),
    bookRates: { exchangeRate, eurRate },
  }
}

/**
 * What a typed part may be at most: the whole payment left, up to what the
 * invoice needs at the payment date. The figure a dialog proposes.
 */
export function proposedPart(req: Omit<IndexedPartRequest, 'paymentBook'>): number {
  return Math.min(cents(Math.max(0, req.paymentLeft) * req.rates.payRate),
    settleIndexedPart({ ...req, paymentBook: { exchangeRate: 1, eurRate: 1 } }).settlement.usedOwn)
}

export interface DifferenceContext {
  /** The payment (transactions.id): the entry is booked with it, and released with its link. */
  paymentId: string
  companyId: string | null
  bankId: string | null
  partnerId: string | null
  /** The payment's date, `YYYY-MM-DD`. */
  date: string
  statementNumber: string | null
  script: QuickFillScript | null
}

/**
 * Posts the part's difference. Returns how much of it was linked to the
 * invoice (a gain on a bill, a loss on a customer invoice), 0 when none.
 */
export async function postIndexedPart(
  db: InsertClient,
  ctx: DifferenceContext,
  invoice: IndexedInvoiceRow,
  part: IndexedPart,
): Promise<number> {
  const posted = await postIndexedDifference(db, {
    ...ctx,
    invoice: invoice as any,
    difference: part.settlement.difference,
    bookRates: part.bookRates,
  })
  return posted?.linked ? (part.settlement.difference?.own ?? 0) : 0
}
