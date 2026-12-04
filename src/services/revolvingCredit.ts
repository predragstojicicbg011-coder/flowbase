// ─── A revolving credit's obligation ────────────────────────────────────────
//
// An annuity credit's schedule is given by the bank and typed in. A revolving
// line has no schedule to type: it is interest every month at a rate that
// moves, and the principal in one payment at a maturity that is usually
// rolled. So the schedule is DERIVED, and this is where.
//
// Pure arithmetic — no React, no Supabase — because every figure it produces
// ends up in the Budgeting credit schedule and the Cash Flow timeline, where
// being wrong is expensive and being wrong quietly is worse.
//
// ── The rate is a series ────────────────────────────────────────────────────
//
// 3M EURIBOR + 2.95%: the margin is fixed for the life of the line, the
// benchmark resets quarterly. The rate in force on a day is the margin plus
// the most recent reset on or before that day — never the latest reset
// applied backwards, which would reprice interest that was already paid.
//
// ── Interest is owed per day, on what was owed that day ─────────────────────
//
// A revolving line is drawn and repaid in tranches, so "principal × rate ÷ 12"
// has no principal to use: a month in which the balance moved cannot be billed
// at a twelfth of anything. Interest is the sum, over the days of a billing
// period, of that day's balance × that day's rate ÷ the day count. Over a
// whole year with no movements that is the same total as twelve twelfths
// (365 days of 365) — only the split between months changes, a 31-day month
// costing more than a 30-day one. A 360 divisor is another matter: it bills a
// year 365/360 times a twelfths year, which is the point of recording it.
//
// ── An unknown rate is not zero ─────────────────────────────────────────────
//
// With no benchmark recorded, the interest is UNKNOWN, and everything here
// returns null or an empty schedule rather than a figure. A 50.000 EUR
// obligation showing 0,00 EUR of interest reads as a cheap line of credit; one
// showing "—" reads as a question, which is what it is. The same holds for a
// single day: a day that carries a balance and has no rate makes the whole
// period unknown, not a period priced on the days that could be.
//
// What IS known is a balance of nothing. It costs nothing at any rate, so a
// zero balance is priced at zero even where the rate is missing, and a line
// repaid in full reads as owing nothing rather than as unpriced.

import { balanceOn, balanceSeries, type CreditMovement } from './creditMovements'

export interface RateReset {
  /** 'YYYY-MM-DD' — the first day this benchmark applies. */
  effective_from: string
  /** The benchmark alone, in percent. 2.1 means 2.1%, not 0.021. */
  reference_rate: number
}

export interface ScheduleRow {
  installment_no: number
  due_date: string
  principal_amount: number
  interest_amount: number
  total_amount: number
}

const r2 = (n: number) => Math.round(n * 100) / 100

/**
 * The all-in annual rate in force on a date, or null if nothing prices it.
 *
 * The margin alone is not a rate. A line quoted as "EURIBOR + 2.95%" with no
 * EURIBOR on file is unpriced, and returning 2.95 would understate every month
 * of it by the whole benchmark.
 */
export function rateOn(
  margin: number | null | undefined,
  resets: RateReset[],
  onDate: string,
): number | null {
  if (margin == null || !Number.isFinite(margin)) return null
  const applicable = resets
    .filter(r => r.effective_from <= onDate && Number.isFinite(r.reference_rate))
    .sort((a, b) => a.effective_from.localeCompare(b.effective_from))
  const latest = applicable[applicable.length - 1]
  if (!latest) return null
  return Math.round((margin + latest.reference_rate) * 10000) / 10000
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Days since the epoch for 'YYYY-MM-DD', or NaN. UTC, so no clock change moves a day. */
function dayNumber(iso: string): number {
  if (!ISO_DATE.test(iso)) return NaN
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d) / 86_400_000
}

/** 'YYYY-MM-DD' plus n days. */
function addDays(iso: string, n: number): string {
  return new Date((dayNumber(iso) + n) * 86_400_000).toISOString().slice(0, 10)
}

/**
 * Interest accrued between two dates, exclusive of `from` and inclusive of
 * `to`, on the balance in force each day at the rate in force each day.
 *
 * ── Which day a movement changes ────────────────────────────────────────────
 *
 * A day is charged on the balance AT THE CLOSE of it, so a movement dated d is
 * already in force for d: a draw is charged from the day it is made, a
 * repayment stops being charged from the day it is made. That is the usual
 * bank count — the day money arrives costs, the day it is returned does not —
 * and it is why the balance is looked up on each day itself, not the day
 * before. It is a convention and the owner should check it against the loan
 * agreement; both ends are pinned by tests so that changing it is a decision.
 *
 * A schedule cuts a line into contiguous periods, `to` of one being `from` of
 * the next, so every day of the line is charged once and only once.
 *
 * ── Only the days a figure can change on are looked at ──────────────────────
 *
 * The balance changes only on movement dates and the rate only on reset dates,
 * so between those the charge is constant. A period is therefore a handful of
 * stretches, found from the dates that fall inside it, and not one step per
 * day. `balanceSeries` answers them all in one pass over the movements, which
 * is what its own comment asks for in place of a `balanceOn` per date.
 *
 * ── Rounded once ────────────────────────────────────────────────────────────
 *
 * The stretches are summed unrounded and the total rounded to the cent. Round
 * each stretch and the error is up to half a cent per movement and per reset
 * inside the period: not bounded, and not something to explain to the owner.
 *
 * ── Null, and what it is not ────────────────────────────────────────────────
 *
 * Null when a day with a balance has no rate, or when the day count is not one
 * the database allows. Never zero for either — see the header. A day with no
 * balance contributes nothing whatever its rate. A balance below zero is not
 * clamped, for the reason `balanceOn` gives: it is a data fault, and a
 * plausible figure over it would hide the signal.
 */
export function accruedInterest(req: {
  /** The line's movements. An empty list means a flat `fallbackPrincipal`. */
  movements: CreditMovement[]
  /** What an EMPTY movement list stands for; ignored once there is a movement. */
  fallbackPrincipal: number
  margin: number | null | undefined
  resets: RateReset[]
  /** 'YYYY-MM-DD', not counted. */
  from: string
  /** 'YYYY-MM-DD', counted. */
  to: string
  /** 360 or 365. */
  dayCount: number
}): number | null {
  const { movements, fallbackPrincipal, margin, resets, from, to, dayCount } = req
  if (dayCount !== 360 && dayCount !== 365) return null

  const fromDay = dayNumber(from)
  const toDay = dayNumber(to)
  if (Number.isNaN(fromDay) || Number.isNaN(toDay)) return null
  if (toDay <= fromDay) return 0
  if (movements.length === 0 && !Number.isFinite(fallbackPrincipal)) return null

  // The first charged day, and every day inside the period something changes.
  const starts = new Set<string>([addDays(from, 1)])
  for (const m of movements) {
    if (ISO_DATE.test(m.moved_on) && m.moved_on > from && m.moved_on <= to) starts.add(m.moved_on)
  }
  for (const r of resets) {
    if (ISO_DATE.test(r.effective_from) && r.effective_from > from && r.effective_from <= to) {
      starts.add(r.effective_from)
    }
  }
  const days = Array.from(starts).sort()
  const balances = movements.length > 0
    ? balanceSeries(movements, days)
    : days.map(() => fallbackPrincipal)

  let total = 0
  for (let i = 0; i < days.length; i++) {
    const stretchEnd = i + 1 < days.length ? dayNumber(days[i + 1]) : toDay + 1
    const length = stretchEnd - dayNumber(days[i])
    const balance = balances[i]
    if (balance === 0) continue
    const rate = rateOn(margin, resets, days[i])
    if (rate === null) return null
    total += (balance * rate * length) / (100 * dayCount)
  }
  return r2(total)
}

/** Days in a month, so a due day of 30 does not fall off the end of February. */
function lastDayOf(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate()
}

/** 'YYYY-MM' plus n months. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number)
  const total = y * 12 + (m - 1) + n
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`
}

/**
 * The due date in a month, keeping the day the line is billed on.
 *
 * Clamped to the month's length rather than rolling into the next one: a line
 * drawn on the 30th is billed on the 28th of February, not the 2nd of March,
 * and a date that silently moved into the following month would put the
 * payment in the wrong period on every page that reads it.
 */
export function dueDateIn(month: string, day: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = Math.min(Math.max(day, 1), lastDayOf(y, m))
  return `${month}-${String(d).padStart(2, '0')}`
}

export interface ScheduleRequest {
  principal: number
  margin: number | null | undefined
  resets: RateReset[]
  /** 'YYYY-MM' — the first month to bill. History is not regenerated. */
  fromMonth: string
  /** 'YYYY-MM-DD' — when the principal falls due. */
  maturity: string
  /** Which day of the month interest is billed on; the draw day by default. */
  billingDay?: number
  /** Where to number from, so a regenerated tail continues rather than restarts. */
  startNo?: number
  /**
   * The line's movements. An empty or absent list means a flat balance of
   * `principal` — which is also what a line that has been given its opening
   * draw as a movement comes to, so the two agree.
   */
  movements?: CreditMovement[]
  /** 360 or 365: `credits.day_count`. Left out it is 365. */
  dayCount?: number
}

/**
 * The schedule, or null when this line cannot be scheduled at all — no
 * maturity, past it, nothing drawn, or unpriced. An EMPTY list is a different
 * answer: priced, and nothing falls due. `revolvingSchedule` flattens the two
 * because its callers read an empty list as "not priced"; `outstandingOf`
 * cannot, because for it a repaid line owes nothing and an unpriced one owes
 * an unknown amount.
 */
function buildSchedule(req: ScheduleRequest): ScheduleRow[] | null {
  const { principal, margin, resets, fromMonth, maturity } = req
  const movements = req.movements ?? []
  const dayCount = req.dayCount ?? 365
  if (!maturity || !fromMonth) return null
  if (movements.length === 0 && !(principal > 0)) return null

  const maturityMonth = maturity.slice(0, 7)
  if (maturityMonth < fromMonth) return null

  const billingDay = req.billingDay && req.billingDay > 0
    ? req.billingDay
    : Number(maturity.slice(8, 10)) || 1

  // Unpriced for the very first month means unpriced, full stop. A schedule
  // half of which is guessed is not a schedule. Asked on the day the first
  // period closes: a benchmark that begins on the draw day, the 30th, is in
  // force by then, where the 28th — which this used to ask about — had not
  // reached it. It is also what keeps a line with no benchmark unpriced when
  // its first periods carry no balance, which the accrual alone would call 0.
  const firstDue = fromMonth === maturityMonth ? maturity : dueDateIn(fromMonth, billingDay)
  if (rateOn(margin, resets, firstDue) === null) return null

  const accrue = (from: string, to: string) => accruedInterest({
    movements, fallbackPrincipal: principal, margin, resets, from, to, dayCount,
  })

  const rows: ScheduleRow[] = []
  let no = req.startNo ?? 1
  let month = fromMonth
  // The period of the first row begins where the month before it was billed,
  // so a regenerated tail prices a month exactly as the schedule it continues.
  let periodStart = dueDateIn(addMonths(fromMonth, -1), billingDay)

  while (month < maturityMonth) {
    const due = dueDateIn(month, billingDay)
    const interest = accrue(periodStart, due)
    // An unknown month is not a free one, and not a month to leave out of an
    // otherwise priced schedule: the whole thing is unpriced.
    if (interest === null) return null
    rows.push({
      installment_no: no++,
      due_date: due,
      principal_amount: 0,
      interest_amount: interest,
      total_amount: interest,
    })
    periodStart = due
    month = addMonths(month, 1)
  }

  const finalInterest = accrue(periodStart, maturity)
  if (finalInterest === null) return null

  // What falls due is what is still owed ON the maturity day: a repayment made
  // that day is made, and one dated after it is not part of the line.
  const balance = r2(movements.length > 0 ? balanceOn(movements, maturity) : principal)

  // Nothing to fall due, and no interest in the last period either: no row. A
  // balance of zero with interest still in the last period is a row that
  // carries only that interest — the bank bills it, and leaving it out would
  // drop money that is owed in the direction that flatters.
  if (balance !== 0 || finalInterest !== 0) {
    rows.push({
      installment_no: no,
      due_date: maturity,
      principal_amount: balance,
      interest_amount: finalInterest,
      total_amount: r2(balance + finalInterest),
    })
  }

  return rows
}

/**
 * Interest every month to maturity, then the balance.
 *
 * Each month's interest is accrued day by day over the billing period it
 * closes — from the previous billing day, not counted, to this one, counted —
 * on the balance in force each day. The balance is the line's movements, or a
 * flat `principal` where there are none.
 *
 * ── Why it starts at a month you choose ─────────────────────────────────────
 *
 * The first three tranches were drawn in 2025 and their interest has been paid
 * ever since — those payments are transactions in the ledger already.
 * Regenerating them here would put the same obligation on the books twice, in
 * Budgeting and in Cash Flow, and the total would be wrong by a year of
 * interest in the direction that looks prudent.
 *
 * ── The final row ───────────────────────────────────────────────────────────
 *
 * The maturity row carries the balance in force at maturity AND that period's
 * interest, because that is one payment to the bank on one day. Split across
 * two rows the payment matching would have to decide which of two same-day
 * instalments a single bank line belongs to, and `allocatePayment` is built to
 * split one. A line repaid before maturity has no balance to fall due, and
 * gets no maturity row unless its last period still carries interest.
 *
 * ── An empty schedule means unpriced ────────────────────────────────────────
 *
 * The pages read `[]` as "not priced". A line repaid in full still generates
 * its monthly rows — of 0.00 — for that reason; a caller that writes them to
 * the ledger is the one to leave the zero ones out.
 */
export function revolvingSchedule(req: ScheduleRequest): ScheduleRow[] {
  return buildSchedule(req) ?? []
}

/**
 * What a revolving line still owes: the balance today, plus the interest to
 * come.
 *
 * `principal` is the balance as of `asOf` (today, from the clock, when left
 * out) and not what fell due at maturity: they differ for a line that will be
 * repaid or drawn on later. `interest` is the schedule's, from `fromMonth` on.
 *
 * `interest` is null when the line is unpriced, and the caller shows that as
 * "—" beside a principal that is known — which is the true state of the thing
 * and not something to average away into one number. A line that is priced and
 * has been repaid in full is not that: it owes nothing, and says 0.
 */
export function outstandingOf(req: ScheduleRequest & { asOf?: string }): {
  principal: number
  interest: number | null
  total: number | null
} {
  const movements = req.movements ?? []
  const asOf = req.asOf ?? new Date().toISOString().slice(0, 10)
  const principal = r2(movements.length > 0 ? balanceOn(movements, asOf) : req.principal || 0)

  const rows = buildSchedule(req)
  if (rows === null) return { principal, interest: null, total: null }

  const interest = r2(rows.reduce((s, r) => s + r.interest_amount, 0))
  return { principal, interest, total: r2(principal + interest) }
}

/** The maturity a new revolving line gets: a year from the draw. */
export function defaultMaturity(drawnOn: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(drawnOn)) return ''
  const [y, m, d] = drawnOn.split('-').map(Number)
  const day = Math.min(d, lastDayOf(y + 1, m))
  return `${y + 1}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
