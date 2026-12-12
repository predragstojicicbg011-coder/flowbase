// ─── indexRates ─────────────────────────────────────────────────────────────
//
// The rates an indexed invoice is read at, from `currencyService.getRate` and
// nowhere else (plan 2026-12-12). NBS quotes dinars per unit, so every rate
// here is dinars per unit, and a pair of currencies crosses through the dinar
// (`crossRate`).
//
// FlowBase's getRate answers every currency, the dollar included, in dinars
// per unit, answers RSD with 1 without asking, and throws when NBS has no
// rate: it never falls back to a made-up figure. A rate it cannot give is
// thrown here as `RateUnavailable`, carrying the currency, so the caller can
// name it; an indexed invoice is never read at a guess.

import { getRate, srDate } from './currencyService'
import { crossRate } from './indexedInvoice'

/** No official rate for `currency` on `date`. Carries the currency, so the caller can name it. */
export class RateUnavailable extends Error {
  constructor(public currency: string, public date: string, why?: string) {
    super(`Kurs ${currency} za ${srDate(date)} nije dostupan${why ? `: ${why}` : '.'}`)
    this.name = 'RateUnavailable'
  }
}

/** Dinars per unit of `currency` on `date` (`YYYY-MM-DD`). Throws `RateUnavailable` when there is no official rate. */
export async function rsdPerUnit(currency: string, date: string): Promise<number> {
  if (currency === 'RSD') return 1
  let r
  try {
    r = await getRate(currency, date)
  } catch (e: any) {
    throw new RateUnavailable(currency, date, String(e?.message || e))
  }
  const rsd = r?.rsdRate
  if (r?.isFallback || typeof rsd !== 'number' || !Number.isFinite(rsd) || rsd <= 0) {
    throw new RateUnavailable(currency, date)
  }
  return rsd
}

/** Units of `invoiceCurrency` per unit of `indexCurrency` on `date`. Throws when either rate is missing. */
export async function indexRateOn(indexCurrency: string, invoiceCurrency: string, date: string): Promise<number> {
  const [idx, inv] = await Promise.all([rsdPerUnit(indexCurrency, date), rsdPerUnit(invoiceCurrency || 'RSD', date)])
  return crossRate(idx, inv)
}
