// ─── indexedToday ───────────────────────────────────────────────────────────
//
// What an open indexed invoice is worth today (FlowBase's port of Mintflow's
// indexedToday.ts, plan 2026-12-12), for
// every screen that shows or prefills an open amount: the unpaid panel and
// its payment lines, the Transactions ledger, the partner card and the cash
// timeline.
//
// The arithmetic is `todayValue`'s (indexedInvoice.ts): the remaining index
// amount at today's rate, crossed through the dinar. This module only reads
// the rates once per currency per load, through `indexRates.rsdPerUnit` and
// so through `getRate` (which caches), and hands each row its figure.
//
// A rate is never guessed. A currency with no official rate today is held as
// null, the row has no value today, and the screen shows the booked
// remainder with RATE_UNAVAILABLE.
//
// Which invoice is indexed here is the payment paths' answer
// (`settlesAsIndexed`): both columns set, a positive amount, and a document
// with a P&L of its own. A credit note, a proforma and a legacy row marked
// `is_indexed` with no amount are shown as they always were, so no screen
// shows a value today that no payment would be settled at.

import { todayValue } from './indexedInvoice'
import { rsdPerUnit } from './indexRates'
import { remainingIndexOf, settlesAsIndexed, type IndexedInvoiceRow } from './indexedPayment'
import { round2 } from './bookAmounts'

export { RATE_UNAVAILABLE } from './indexedInvoice'

/** The tag beside an indexed invoice's figure: `vezano za EUR`. */
export const indexedTag = (indexCurrency: string): string => `vezano za ${indexCurrency}`

/** Marks the value today as an estimate. */
export const TODAY_MARK = '≈ danas'

/** Dinars per unit of each currency today; null where there is no official rate. */
export type TodayRates = ReadonlyMap<string, number | null>

const cents = (n: number): number => round2(n)

/** A row without a currency is a dinar row in FlowBase. */
const ccy = (c: string | null | undefined): string => c || 'RSD'

/** The currencies the indexed rows among `rows` need priced: each index currency and invoice currency, once. */
export function currenciesToPrice(rows: Iterable<Partial<IndexedInvoiceRow> | null | undefined>): string[] {
  const out = new Set<string>()
  for (const r of Array.from(rows)) {
    if (!settlesAsIndexed(r)) continue
    out.add(String(r!.index_currency))
    out.add(ccy(r!.currency))
  }
  return Array.from(out)
}

/**
 * Today's rate of each currency, asked once each. A currency NBS has no
 * official rate for is held as null, never as a guess.
 */
export async function loadTodayRates(currencies: Iterable<string>, date: string): Promise<TodayRates> {
  const list = Array.from(new Set(Array.from(currencies)))
  const got = await Promise.all(list.map(c => rsdPerUnit(c, date).then(r => r, () => null)))
  return new Map(list.map((c, i) => [c, got[i]]))
}

/** One indexed invoice, today. */
export interface IndexedToday {
  indexCurrency: string
  /** Still owed in the index currency. */
  remainingIndex: number
  /** What that is worth today in the invoice's own currency; null when a rate is missing. */
  value: number | null
  /** The booked remainder in the invoice's own currency, the figure the value replaces. */
  booked: number
}

/**
 * The value today of an open indexed invoice, or null when the invoice is not
 * settled as indexed. `outstanding` is the booked remainder in its own
 * currency; it is read back into the index currency only where the row
 * carries no `remaining_index` of its own.
 */
export function indexedToday(
  inv: Partial<IndexedInvoiceRow> | null | undefined,
  outstanding: number,
  rates: TodayRates,
): IndexedToday | null {
  if (!inv || !settlesAsIndexed(inv)) return null
  const indexCurrency = String(inv.index_currency)
  const remainingIndex = remainingIndexOf(inv, outstanding)
  const booked = cents(Math.max(0, Number(outstanding) || 0))
  const idx = rates.get(indexCurrency)
  const own = rates.get(ccy(inv.currency))
  if (typeof idx !== 'number' || typeof own !== 'number') {
    return { indexCurrency, remainingIndex, value: null, booked }
  }
  const value = todayValue(
    { remaining_index: remainingIndex, currency: ccy(inv.currency), index_currency: indexCurrency },
    idx, own,
  )
  return { indexCurrency, remainingIndex, value, booked }
}

/**
 * What one booked unit of an indexed invoice is worth today, in its own
 * currency: `index_amount / amount` at today's cross rate. Booked shares are
 * proportional to the index by construction (the view's `remaining_index`),
 * so any open part of the bill, an instalment of a plan included, is worth
 * that part times this today. Null for an invoice not settled as indexed and
 * where a rate is missing.
 */
export function todayFactor(inv: Partial<IndexedInvoiceRow> | null | undefined, rates: TodayRates): number | null {
  if (!inv || !settlesAsIndexed(inv)) return null
  const idx = rates.get(String(inv.index_currency))
  const own = rates.get(ccy(inv.currency))
  if (typeof idx !== 'number' || typeof own !== 'number' || !(idx > 0) || !(own > 0)) return null
  return Number(inv.index_amount) / Number(inv.amount) * (idx / own)
}

/**
 * An amount in today's terms read back into the booked figure it covers, in
 * proportion: paying the whole value today covers the whole booked remainder.
 * The amount itself where there is no value today to read it against.
 */
export function bookedShare(t: IndexedToday | null | undefined, amount: number): number {
  if (!t || t.value === null || !(t.value > 0)) return amount
  return cents(amount * t.booked / t.value)
}
