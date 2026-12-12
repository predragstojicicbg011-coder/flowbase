// The client's preview of a spread (monthly cost shares) and of a plan
// (instalments). It must agree with the database to the cent
// (spread_split, 20261212100000): round(total / n, 2) each, half away from
// zero, and the last one takes what is left. The database cuts the invoice's
// own amount and both books (amount_rsd, amount_eur) the same way. Pure UTC
// string arithmetic, in whole cents.
import { fmtMoney, fmtNum } from '../utils/formatters'
import { monthShortLabel } from '../utils/months'
import { countOf } from '../utils/plural'

/** One instalment of a plan as `v_invoice_status.plan_instalments` gives it (20261212110000). */
export type PlanInstalment = {
  seq: number
  due_date: string
  amount: number
  amount_rsd: number | null
  amount_eur: number | null
  owed: number
  covered: number
  open: number
  open_rsd: number | null
  open_eur: number | null
  status: 'paid' | 'credited' | 'overdue' | 'partly_paid' | 'due' | 'upcoming'
}

/** The books of a bill, where the caller knows them. */
export type BookAmounts = { rsd: number | null | undefined; eur: number | null | undefined }

const pad = (n: number): string => String(n).padStart(2, '0')

export function splitEvenly(total: number, n: number): number[] {
  const c = Math.round(total * 100)
  const share = Math.sign(c) * Math.round(Math.abs(c) / n)
  const out: number[] = []
  for (let i = 0; i < n - 1; i++) out.push(share / 100)
  out.push((c - (n - 1) * share) / 100)
  return out.map((x) => x + 0)
}

// month is 1-based
export function clampDay(year: number, month: number, day: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return `${year}-${pad(month)}-${pad(Math.min(day, last))}`
}

// The month `k` after year/month (1-based), as [year, month].
function addMonths(year: number, month: number, k: number): [number, number] {
  const idx = year * 12 + (month - 1) + k
  return [Math.floor(idx / 12), (idx % 12) + 1]
}

/** The dates of a spread's months: the invoice's day in each, clamped. `startMonth` is `YYYY-MM` or `YYYY-MM-01`. */
export function spreadDates(invoiceDate: string, startMonth: string, months: number): string[] {
  const day = Number(invoiceDate.slice(8, 10))
  const y = Number(startMonth.slice(0, 4))
  const m = Number(startMonth.slice(5, 7))
  const out: string[] = []
  for (let k = 0; k < months; k++) {
    const [yy, mm] = addMonths(y, m, k)
    out.push(clampDay(yy, mm, day))
  }
  return out
}

/** The due dates of a plan: the first as given, then `day` of each later month, clamped. */
export function instalmentDates(firstDue: string, count: number, day: number): string[] {
  const y = Number(firstDue.slice(0, 4))
  const m = Number(firstDue.slice(5, 7))
  const out: string[] = [firstDue]
  for (let k = 1; k < count; k++) {
    const [yy, mm] = addMonths(y, m, k)
    out.push(clampDay(yy, mm, day))
  }
  return out
}

/** `12 × 1.000,00 RSD, od jan 2027 do dec 2027` (and `, poslednji mesec …` when the last share differs). */
export function spreadSummary(amount: number, currency: string, startMonth: string, months: number): string {
  const shares = splitEvenly(amount, months)
  const y = Number(startMonth.slice(0, 4))
  const m = Number(startMonth.slice(5, 7))
  const [ey, em] = addMonths(y, m, months - 1)
  const first = shares[0]
  const last = shares[months - 1]
  let s = `${months} × ${fmtMoney(first, currency)}, od ${monthShortLabel(`${y}-${pad(m)}`)} do ${monthShortLabel(`${ey}-${pad(em)}`)}`
  if (Math.round(first * 100) !== Math.round(last * 100)) s += `, poslednji mesec ${fmtMoney(last, currency)}`
  return s
}

export function instalmentPreview(
  amount: number,
  firstDue: string,
  count: number,
  day: number,
): { seq: number; dueDate: string; amount: number }[] {
  const amounts = splitEvenly(amount, count)
  const dates = instalmentDates(firstDue, count, day)
  return amounts.map((a, i) => ({ seq: i + 1, dueDate: dates[i], amount: a }))
}

/** Whether `total` cuts into `n` shares of at least 0.01 with a last share of the same sign. */
function cuts(total: number, n: number): boolean {
  const c = Math.round(total * 100)
  if (Math.abs(c) < n) return false
  return splitEvenly(total, n)[n - 1] * c >= 0
}

// What the database refuses (set_invoice_spread, set_invoice_plan), in its
// own words without the code prefix and without the invoice number, so the
// dialog can say it before the save fails. The books are checked only when
// the caller passes them (SPREAD_NO_BOOK / PLAN_NO_BOOK and each book's
// size); without them null means only that the invoice-currency checks pass,
// and the database still checks the books at save.
export function spreadRefusal(
  amount: number,
  n: number,
  kind: 'spread' | 'plan',
  books?: BookAmounts,
): string | null {
  if (!Number.isInteger(n) || n < 2 || n > 120) {
    return kind === 'spread'
      ? `Trošak se raspoređuje na 2 do 120 meseci; ${Number.isFinite(n) ? countOf(n, 'mesec', 'meseca', 'meseci') : '?'} to nije.`
      : `Plan ima 2 do 120 rata; ${Number.isFinite(n) ? countOf(n, 'rata', 'rate', 'rata') : '?'} to nije.`
  }
  if (books && (books.rsd == null || books.eur == null)) {
    return kind === 'spread'
      ? 'Faktura nema iznos u dinarima ili u evrima, pa se mesečni delovi ne bi sabrali u knjigama. Prvo joj upišite kurs.'
      : 'Faktura nema iznos u dinarima ili u evrima, pa se rate ne bi sabrale u knjigama. Prvo joj upišite kurs.'
  }
  const c = Math.round(amount * 100)
  if (kind === 'plan' && c <= 0) {
    return `Na rate se plaća samo iznos veći od 0; ${fmtNum(amount)} to nije.`
  }
  if (kind === 'spread' && c === 0) {
    return 'Faktura glasi na 0, pa nema troška za raspoređivanje.'
  }
  const tooSmall = (what: string): string =>
    kind === 'spread'
      ? `${what} ne može da se podeli na ${countOf(n, 'mesečni deo', 'mesečna dela', 'mesečnih delova')}: deo bi bio manji od 0,01 ili bi poslednji mesec okrenuo znak troška.`
      : `${what} ne može da se podeli na ${countOf(n, 'ratu', 'rate', 'rata')}: rata bi bila manja od 0,01 ili bi poslednja okrenula znak iznosa.`
  if (!cuts(amount, n)) return tooSmall(fmtNum(amount))
  if (books) {
    if (!cuts(books.rsd as number, n)) return tooSmall(`RSD ${fmtNum(books.rsd as number)}`)
    if (!cuts(books.eur as number, n)) return tooSmall(`EUR ${fmtNum(books.eur as number)}`)
  }
  return null
}
