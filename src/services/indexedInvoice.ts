// ─── indexedInvoice ─────────────────────────────────────────────────────────
//
// An invoice indexed to a foreign currency (valutna klauzula).
//
// FlowBase's port of Mintflow's indexedInvoice.ts (plan 2026-12-12). The
// arithmetic is the same; the books are not: FlowBase keeps RSD and EUR, so
// the difference entry carries `amount_rsd` and `amount_eur`, like the
// currency-difference entries the bank paths already write.
//
// The bill is written in one currency, usually RSD, and booked at the rate of
// its own date. What is owed is its amount in another currency, usually EUR,
// at the rate on the day of payment. `invoices.index_currency` and
// `invoices.index_amount` (20261212120000) say which currency and how much,
// and `v_invoice_status.remaining_index` says how much of that is still owed.
//
// This module holds the whole arithmetic, so that no payment path does it
// again: what the bill is worth today, how one payment settles it, and how the
// difference between what was paid and what was booked is posted.
//
// A rate is never guessed. Each function that needs one throws when it is
// zero, negative or missing; the caller shows the booked remainder instead,
// or refuses the payment, and says the rate is not available.

import type { QuickFillScript } from '../data/quickfill'
import { entryNote } from './currencyDifference'
import { linkAmountsFromOwn, type InvoiceMoney } from './invoiceLinks'
import { bookAmountsAtRate, round2 } from './bookAmounts'
import { fmtNum } from '../utils/formatters'

/** A payment within this much of what is needed closes the bill (step 7). */
export const PAID_TOLERANCE = 0.005

/** Refused when there is a difference to post and no template to post it under. The bank paths' own words. */
export const NO_TEMPLATE =
  'Nema šablona za kursne razlike, pa nema klasifikacije pod kojom bi se ovo proknjižilo.'

const cents = (n: number): number => round2(n)

const isRate = (r: unknown): r is number => typeof r === 'number' && Number.isFinite(r) && r > 0

const needRate = (r: unknown, what: string): number => {
  if (!isRate(r)) throw new Error(`Kurs ${what} nije dostupan (${String(r)}); kurs se ne pogađa.`)
  return r
}

const needFigure = (n: unknown, what: string, positive = false): number => {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || (positive && n === 0)) {
    throw new Error(`Faktura vezana za valutu ne može da se zatvori sa ${what} ${String(n)}.`)
  }
  return n
}

/** A row without a currency is a dinar row in FlowBase. */
const ccy = (c: string | null | undefined): string => c || 'RSD'

/**
 * Units of the invoice's currency per unit of the index currency.
 *
 * NBS publishes dinars per unit, so a cross rate goes through RSD: euros into
 * dollars is `rsd(EUR) / rsd(USD)`. For an RSD invoice `rsdPerInvoice` is 1.
 */
export function crossRate(rsdPerIndex: number, rsdPerInvoice: number): number {
  return needRate(rsdPerIndex, 'valute indeksacije') / needRate(rsdPerInvoice, 'valute fakture')
}

/** What is still owed, in the invoice's currency at today's rate. Shown as "≈ danas". */
export function todayValue(
  inv: { remaining_index: number; currency: string; index_currency: string },
  rsdPerIndex: number,
  rsdPerInvoice: number,
): number {
  if (ccy(inv.currency) === inv.index_currency) {
    throw new Error(`Faktura u ${inv.index_currency} ne može biti vezana za ${inv.index_currency}.`)
  }
  return cents(Number(inv.remaining_index || 0) * crossRate(rsdPerIndex, rsdPerInvoice))
}

/**
 * Whether the invoice is indexed for this arithmetic: both columns set.
 *
 * A legacy row with `is_indexed` and no amount is not. It behaves exactly as
 * before until someone enters an amount.
 */
export function isIndexedInvoice(inv: { index_currency?: string | null; index_amount?: number | string | null; [k: string]: unknown } | null | undefined): boolean {
  if (!inv) return false
  const amount = inv.index_amount
  return !!inv.index_currency
    && amount !== null && amount !== undefined && amount !== ''
    && Number.isFinite(Number(amount))
}

export interface IndexedSettlementRequest {
  /** The invoice's booked amount, in its own currency. */
  amount: number
  /** What is still owed of it in its own currency: the view's own-currency remainder. */
  outstanding: number
  /** The invoice's index amount. */
  indexAmount: number
  /** The view's `remaining_index`. */
  remainingIndex: number
  /** The part of the payment available for this invoice, in the invoice's currency. */
  payOwn: number
  /** Units of the invoice's currency per index unit, on the payment date (`crossRate`). */
  rate: number
  /** A supplier bill or a customer invoice: the difference reads the other way round. */
  kind: 'expense' | 'revenue'
}

export interface IndexedDifference {
  /** In the P&L: a gain is revenue, a loss an expense. */
  kind: 'gain' | 'loss'
  /** Always positive, in the invoice's currency. */
  own: number
  /** Linked to the invoice: it closes the rest of it without cash. */
  linksToInvoice: boolean
  /** Carried by the bank line: part of the cash, split off it, not linked. */
  cash: boolean
}

export interface IndexedSettlement {
  /** What this invoice takes of the payment. The rest moves on to the next invoice. */
  usedOwn: number
  /** The link to the invoice, in its own currency. */
  allocatedOwn: number
  /** Paid minus booked for the part covered: positive is more paid than booked. */
  differenceOwn: number
  /** The payment covers the remaining index amount. */
  closes: boolean
  /** What to post, or null when the difference is under half a cent. */
  difference: IndexedDifference | null
}

/**
 * One payment against one indexed invoice, settled at the payment date's rate
 * and measured in the index currency.
 *
 *   needed = round(remaining_index * rate)
 *   closes when the payment is at least needed - 0.005:
 *     used = needed, the link is min(outstanding, used),
 *     the difference is needed - outstanding
 *   otherwise a part payment:
 *     used = the payment, its booked share is
 *     min(outstanding, round(payment / rate / index_amount * amount)),
 *     the link is min(share, payment), the difference is payment - share
 *
 * A positive difference was paid in cash beyond the booked share: it is split
 * off the bank line and not linked. A negative one closes the rest of the
 * share without cash: it is linked to the invoice. On a supplier bill the
 * first is a loss and the second a gain; on a customer invoice the reverse.
 */
export function settleIndexed(req: IndexedSettlementRequest): IndexedSettlement {
  const rate = needRate(req.rate, 'na dan plaćanja')
  const amount = needFigure(req.amount, 'iznosom', true)
  const indexAmount = needFigure(req.indexAmount, 'iznosom u valuti indeksacije', true)
  const outstanding = needFigure(req.outstanding, 'preostalim iznosom')
  const remainingIndex = needFigure(req.remainingIndex, 'preostalim iznosom u valuti indeksacije')
  const payOwn = needFigure(req.payOwn, 'plaćanjem od')

  const needed = cents(remainingIndex * rate)
  // 1e-9 absorbs binary-float noise in the subtraction: a payment exactly
  // half a cent short (1169.995 against 1170) computes as
  // -0.005000000000109 and would otherwise miss the tolerance it meets.
  const closes = payOwn - needed >= -PAID_TOLERANCE - 1e-9

  let usedOwn: number
  let allocatedOwn: number
  let differenceOwn: number
  if (closes) {
    usedOwn = needed
    allocatedOwn = Math.min(outstanding, usedOwn)
    differenceOwn = cents(needed - outstanding)
  } else {
    usedOwn = payOwn
    const coveredIndex = payOwn / rate
    const share = Math.min(outstanding, cents(coveredIndex / indexAmount * amount))
    allocatedOwn = Math.min(share, payOwn)
    differenceOwn = cents(payOwn - share)
  }

  let difference: IndexedDifference | null = null
  if (Math.abs(differenceOwn) >= PAID_TOLERANCE) {
    const paidMore = differenceOwn > 0
    const isExpense = req.kind !== 'revenue'
    difference = {
      kind: paidMore === isExpense ? 'loss' : 'gain',
      own: Math.abs(differenceOwn),
      linksToInvoice: !paidMore,
      cash: paidMore,
    }
  }

  return { usedOwn, allocatedOwn: cents(allocatedOwn), differenceOwn, closes, difference }
}

// ─── Posting the difference ─────────────────────────────────────────────────

/** Just enough of a supabase client to insert. */
export interface InsertClient {
  from: (table: string) => any
}

export interface DifferenceEntry {
  companyId: string | null
  bankId: string | null
  partnerId: string | null
  /** The payment's date, `YYYY-MM-DD`. */
  date: string
  statementNumber: string | null
  /** In the P&L: a gain is revenue, a loss an expense. */
  kind: 'gain' | 'loss'
  /**
   * Carried by the bank line. A manual cash entry takes the template's
   * cash-flow type; one that never touched the bank is an `accrual`
   * (services/cashBasis.ts). An indexed pair's entry (`pair` set) is always
   * an `accrual`: its bank line is the payment row, counted there.
   */
  cash: boolean
  currency: string
  /** Positive, in `currency`. */
  own: number
  /** RSD per unit of `currency` on the payment date. Ignored for RSD. */
  exchangeRate: number | null
  /** RSD per EUR on the payment date. */
  eurRate: number
  /** The bill's project: the difference is part of what that bill cost or earned. */
  projectId?: string | null
  script: QuickFillScript
  note: string
  /**
   * The payment and the invoice an indexed settlement's difference belongs
   * to. Written on the row (`index_difference_of_tx`,
   * `index_difference_of_invoice`), so the database releases the entry with
   * the pair (20261212120000). Absent on a manual difference.
   */
  pair?: { paymentId: string; invoiceId: string }
}

/**
 * The transaction row for a currency difference: the columns, values and
 * order the bank paths write theirs in, with both books from the payment
 * date's rates (`bookAmountsAtRate`, which throws without them).
 */
export function differenceEntryRow(e: DifferenceEntry) {
  const isGain = e.kind === 'gain'
  const currency = ccy(e.currency)
  const book = bookAmountsAtRate(e.own, currency, currency === 'EUR' ? e.eurRate : e.exchangeRate, e.eurRate)
  return {
    company_id: e.companyId, bank_id: e.bankId,
    partner_id: e.partnerId || null,
    transaction_date: e.date,
    statement_number: e.statementNumber || null,
    type: 'direct',
    tx_subtype: isGain ? 'revenue' : 'expense',
    currency,
    amount: e.own,
    exchange_rate: book.exchange_rate,
    eur_rate: book.eur_rate,
    amount_rsd: book.amount_rsd,
    amount_eur: book.amount_eur,
    pl_impact: true,
    pl_category: e.script.pl_category || null,
    pl_subcategory: e.script.pl_subcategory || null,
    department: e.script.department || null,
    project_id: e.projectId ?? null,
    // An indexed pair's difference is never cash flow: the money moved in
    // the payment row itself, which the cash flow already counts. A manual
    // difference is as it always was.
    cf_type: e.cash && !e.pair ? (e.script.cf_type || null) : 'accrual',
    status: 'posted',
    note: e.note,
    ...(e.pair ? { index_difference_of_tx: e.pair.paymentId, index_difference_of_invoice: e.pair.invoiceId } : {}),
  }
}

/**
 * Posts a currency difference, and links it to the invoice when `link` says
 * so, for `link.own` in the invoice's currency. The link's dinars and euros
 * are at the invoice's own rates, as every link to it.
 *
 * Throws with the sentences the bank paths have always shown when either
 * write is refused. The caller updates the invoice's status.
 */
export async function postDifference(
  db: InsertClient,
  entry: DifferenceEntry,
  link: { invoice: InvoiceMoney & { id: string }; own: number } | null,
): Promise<{ id: string; linked: boolean }> {
  const { data: tx, error } = await db.from('transactions').insert(differenceEntryRow(entry)).select('id').single()
  if (error) throw new Error(`Kursna razlika nije proknjižena: ${error.message}`)
  if (link && tx?.id) {
    const { error: linkErr } = await db.from('invoice_transaction_links').insert({
      invoice_id: link.invoice.id, transaction_id: tx.id,
      ...linkAmountsFromOwn(link.own, link.invoice),
    })
    if (linkErr) throw new Error(`Kursna razlika je proknjižena, ali nije mogla da se poveže sa fakturom: ${linkErr.message}`)
    return { id: tx.id, linked: true }
  }
  return { id: tx?.id, linked: false }
}

/** The rates a difference is booked at: those of the payment's date, for the invoice's currency. */
export interface DifferenceBookRates {
  /** RSD per unit of the invoice's currency on the payment date. */
  exchangeRate: number
  /** RSD per EUR on the payment date. */
  eurRate: number
}

export interface IndexedDifferenceRequest {
  /** The payment the difference is booked with; the entry is released with its link to the invoice. */
  paymentId: string
  companyId: string | null
  bankId: string | null
  partnerId: string | null
  date: string
  statementNumber: string | null
  invoice: InvoiceMoney & {
    id: string; invoice_number?: string | null; index_currency?: string | null
    type?: string | null; project_id?: string | null
  }
  /** `settleIndexed(...).difference`. */
  difference: IndexedDifference | null
  /** The currency-difference template (`findCurrencyDifference`), or the one the person chose. */
  script: QuickFillScript | null
  /** From the payment's own conversion at its date (`indexedPayment.settleIndexedPart`). */
  bookRates: DifferenceBookRates
}

/**
 * Posts the difference of one indexed settlement, in the invoice's currency.
 *
 * A difference the bank line carried in cash (a loss on a bill, a gain on a
 * customer invoice) is not linked. One that closes the rest of the invoice
 * without cash (a gain on a bill, a loss on a customer invoice) is linked to
 * it for its own amount. Both are `accrual` for cash flow: the cash is the
 * payment row's.
 *
 * Nothing to post: null, and nothing is written. No template, or no rate for
 * the payment date: refused, and nothing is written.
 */
export async function postIndexedDifference(
  db: InsertClient,
  req: IndexedDifferenceRequest,
): Promise<{ id: string; linked: boolean } | null> {
  const d = req.difference
  if (!d) return null
  if (!req.script) throw new Error(NO_TEMPLATE)
  if (!req.paymentId || !req.invoice.id) throw new Error('Kursna razlika ne imenuje plaćanje ili fakturu, pa nije proknjižena.')
  const currency = ccy(req.invoice.currency)
  const eurRate = needRate(req.bookRates?.eurRate, 'EUR na dan plaćanja')
  const exchangeRate = currency === 'RSD' ? 1 : currency === 'EUR' ? eurRate
    : needRate(req.bookRates?.exchangeRate, `${currency} na dan plaćanja`)
  // The note says what the cash did, in currencyDifference's words: the
  // shape (more or less than invoiced) and who paid (a customer "naplaćeno").
  const said = entryNote(req.invoice.invoice_number || null, {
    direction: d.kind === 'gain' ? 'revenue' : 'expense',
    linksToInvoice: d.linksToInvoice,
  })
  return postDifference(db, {
    companyId: req.companyId,
    bankId: req.bankId,
    partnerId: req.partnerId,
    date: req.date,
    statementNumber: req.statementNumber,
    kind: d.kind,
    cash: d.cash,
    currency,
    own: d.own,
    exchangeRate,
    eurRate,
    projectId: req.invoice.project_id ?? null,
    script: req.script,
    note: req.invoice.index_currency ? `${said} (vezano za ${req.invoice.index_currency})` : said,
    pair: { paymentId: req.paymentId, invoiceId: req.invoice.id },
  }, d.linksToInvoice ? { invoice: req.invoice, own: d.own } : null)
}

// ─── Entry ──────────────────────────────────────────────────────────────────

/** The currencies an invoice can be indexed to, in the order offered. */
export const INDEX_CURRENCIES = ['EUR', 'USD', 'CHF', 'GBP'] as const

/** Said where today's rate cannot be fetched. The booked amount stands. */
export const RATE_UNAVAILABLE = 'Današnji kurs nije dostupan — prikazan je knjiženi iznos.'

/** Said under the toggle when it is on and no usable figure is entered. The save still goes through. */
export const NO_INDEX_AMOUNT =
  'Nema iznosa u valuti indeksacije — faktura se vodi kao neindeksirana dok se iznos ne unese.'

/**
 * The index currencies offered for an invoice in `currency`: never its own.
 * `current`, a currency already chosen outside the four (a SEF bill indexed
 * to AED, an older row), is offered too, so the select shows what is saved.
 */
export function indexCurrencyOptions(currency: string | null | undefined, current?: string | null): string[] {
  const own = ccy(currency)
  const list: string[] = INDEX_CURRENCIES.filter(c => c !== own)
  if (current && current !== own && !list.includes(current)) list.push(current)
  return list
}

/** EUR, or USD on an invoice that is itself in euros. */
export function defaultIndexCurrency(currency: string | null | undefined): string {
  return currency === 'EUR' ? 'USD' : 'EUR'
}

/** The amount in the index currency at `rate` (units of the invoice currency per index unit), to the cent, with its sign. */
export function proposeIndexAmount(amount: number, rate: number): number {
  return cents(amount / needRate(rate, 'na dan fakture'))
}

/**
 * What is saved as `index_amount`: the figure typed, to the cent, with the
 * sign of the invoice's amount (20261212120000 refuses any other). Null where
 * there is nothing to save: no amount, no figure, or a 0.
 */
export function signedIndexAmount(amount: number, indexAmount: number): number | null {
  if (!Number.isFinite(amount) || !Number.isFinite(indexAmount) || amount === 0) return null
  const v = cents(Math.abs(indexAmount))
  return v === 0 ? null : Math.sign(amount) * v
}

/** `1.000,00 EUR ≈ 120.500,00 RSD danas (kurs 120,50)`. A rate under 10 keeps four places. */
export function todayLine(indexAmount: number, indexCurrency: string, value: number, currency: string, rate: number): string {
  const r = fmtNum(rate, Math.abs(rate) < 10 ? 4 : 2)
  return `${fmtNum(indexAmount)} ${indexCurrency} ≈ ${fmtNum(value)} ${currency} danas (kurs ${r})`
}
