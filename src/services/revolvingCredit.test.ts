import {
  rateOn, accruedInterest, addMonths, dueDateIn,
  revolvingSchedule, outstandingOf, defaultMaturity,
  type RateReset,
} from './revolvingCredit'
import type { CreditMovement } from './creditMovements'

// The four tranches this was written for: 3M EURIBOR + 2.95%, all maturing
// 2027-10-26.
const MARGIN = 2.95
const RESETS: RateReset[] = [
  { effective_from: '2026-07-01', reference_rate: 2.10 },
  { effective_from: '2026-10-01', reference_rate: 2.40 },
]

describe('the rate in force', () => {
  it('is the margin plus the benchmark, not the margin', () => {
    expect(rateOn(MARGIN, RESETS, '2026-08-15')).toBe(5.05)
  })

  it('takes the latest reset on or before the date, not the latest of all', () => {
    expect(rateOn(MARGIN, RESETS, '2026-09-30')).toBe(5.05)
    expect(rateOn(MARGIN, RESETS, '2026-10-01')).toBe(5.35)
  })

  /**
   * The whole reason the benchmark is a series. Applied backwards, a reset
   * reprices interest that was already paid at a rate nobody charged.
   */
  it('does not price a month that predates every reset', () => {
    expect(rateOn(MARGIN, RESETS, '2026-01-15')).toBeNull()
  })

  /**
   * `EURIBOR + 2.95%` with no EURIBOR on file is unpriced. Returning the
   * margin would understate every month by the whole benchmark and look
   * exactly like a real rate.
   */
  it('refuses to treat the margin on its own as a rate', () => {
    expect(rateOn(MARGIN, [], '2026-10-01')).toBeNull()
  })

  it('has nothing to say about a line with no margin', () => {
    expect(rateOn(null, RESETS, '2026-10-01')).toBeNull()
    expect(rateOn(undefined, RESETS, '2026-10-01')).toBeNull()
  })

  it('ignores a reset with no usable number in it', () => {
    expect(rateOn(MARGIN, [{ effective_from: '2026-08-01', reference_rate: NaN }], '2026-09-01'))
      .toBeNull()
  })
})

describe('month arithmetic', () => {
  it('crosses a year boundary', () => {
    expect(addMonths('2026-11', 3)).toBe('2027-02')
    expect(addMonths('2027-01', -2)).toBe('2026-11')
  })

  /**
   * A line billed on the 30th must be billed on the 28th of February, not on
   * the 2nd of March — a date that rolled into the next month would put the
   * payment in the wrong period on every page that reads it.
   */
  it('keeps a billing day inside its own month', () => {
    expect(dueDateIn('2027-02', 30)).toBe('2027-02-28')
    expect(dueDateIn('2028-02', 30)).toBe('2028-02-29')
    expect(dueDateIn('2026-11', 26)).toBe('2026-11-26')
  })
})

describe('the schedule', () => {
  const base = {
    principal: 10000,
    margin: MARGIN,
    resets: RESETS,
    fromMonth: '2026-09',
    maturity: '2027-10-26',
    billingDay: 26,
  }

  it('bills interest every month and the principal once', () => {
    const rows = revolvingSchedule(base)
    expect(rows.filter(r => r.principal_amount > 0)).toHaveLength(1)
    expect(rows[rows.length - 1].due_date).toBe('2027-10-26')
    expect(rows[rows.length - 1].principal_amount).toBe(10000)
  })

  it('runs from the month asked for to the month of maturity, inclusive', () => {
    const rows = revolvingSchedule(base)
    expect(rows[0].due_date).toBe('2026-09-26')
    // Sep 2026 to Oct 2027 is fourteen months.
    expect(rows).toHaveLength(14)
  })

  /**
   * The first three tranches were drawn in 2025 and their interest is already
   * in the ledger as transactions. Regenerating those months would put the
   * same obligation on the books twice.
   */
  it('does not reach back before the month it was asked for', () => {
    expect(revolvingSchedule(base).some(r => r.due_date < '2026-09-01')).toBe(false)
  })

  /**
   * Figures re-derived for daily accrual; they moved from the twelfths the
   * file used to pin (42.08 / 44.58 / 10,044.58), which is the day-count
   * change and not a regression.
   */
  it('prices each day at the rate in force on it', () => {
    const rows = revolvingSchedule(base)
    // Aug 27 – Sep 26 is 31 days, all on the 2.10 reset: 2.95 + 2.10 = 5.05.
    //   10,000 × 5.05% × 31 / 365 = 42.89
    expect(rows[0].interest_amount).toBe(42.89)
    // Sep 27 – Oct 26: 4 days at 5.05 and 26 days at 5.35 (2.95 + 2.40),
    // because the reset took effect on Oct 1, inside this period.
    //   10,000 × (4 × 5.05% + 26 × 5.35%) / 365 = 43.64
    expect(rows[1].interest_amount).toBe(43.64)
  })

  it('puts the final interest on the same payment as the principal', () => {
    const last = revolvingSchedule(base).slice(-1)[0]
    // Sep 27 – Oct 26 2027: 30 days at 5.35% = 43.97.
    expect(last.interest_amount).toBe(43.97)
    expect(last.total_amount).toBe(10043.97)
  })

  it('numbers the rows in order, from where it was told to start', () => {
    const rows = revolvingSchedule({ ...base, startNo: 7 })
    expect(rows[0].installment_no).toBe(7)
    expect(rows[1].installment_no).toBe(8)
  })

  /** Unpriced means unpriced. A schedule half of which is guessed is not one. */
  it('produces nothing at all when the line has no benchmark', () => {
    expect(revolvingSchedule({ ...base, resets: [] })).toEqual([])
    expect(revolvingSchedule({ ...base, margin: null })).toEqual([])
  })

  it('produces nothing for a line already past its maturity', () => {
    expect(revolvingSchedule({ ...base, fromMonth: '2027-11' })).toEqual([])
  })

  it('bills a line maturing this month once, with everything on it', () => {
    const rows = revolvingSchedule({ ...base, fromMonth: '2027-10' })
    expect(rows).toHaveLength(1)
    expect(rows[0].total_amount).toBe(10043.97)
  })

  it('falls back to the maturity day when no billing day is given', () => {
    const rows = revolvingSchedule({ ...base, billingDay: undefined })
    expect(rows[0].due_date).toBe('2026-09-26')
  })
})

describe('what is still owed', () => {
  const base = {
    principal: 20000,
    margin: MARGIN,
    resets: RESETS,
    fromMonth: '2026-10',
    maturity: '2027-10-26',
    billingDay: 17,
  }

  it('adds the principal to the interest still to come', () => {
    const owed = outstandingOf(base)
    expect(owed.principal).toBe(20000)
    // Twelve monthly rows (Oct 2026 – Sep 2027) and a thirteenth that runs
    // from Sep 17 to the maturity on Oct 26 — 39 days, not a month, because
    // this line's billing day (17) is not its maturity day (26). Twelfths
    // billed that stub as a whole month (1,159.21); days bill what it is.
    expect(owed.interest).toBe(1182.23)
    expect(owed.total).toBe(21182.23)
  })

  /**
   * The principal is certain and the interest is not. Averaging the unknown
   * away into one number would make a 50.000 EUR obligation read as if its cost
   * were known.
   */
  it('still states the principal when the line is unpriced', () => {
    const owed = outstandingOf({ ...base, resets: [] })
    expect(owed.principal).toBe(20000)
    expect(owed.interest).toBeNull()
    expect(owed.total).toBeNull()
  })
})

// ─── Interest on the balance that was actually outstanding ──────────────────
//
// A period is (from, to]: `from` is the last day of the PREVIOUS period and
// belongs to it, `to` is the last day of this one. Each day in it is charged
// on the balance at the close of that day and at the rate in force that day,
// so a draw dated d is charged from d itself and a repayment dated d stops
// being charged from d itself.

const r2 = (n: number) => Math.round(n * 100) / 100

const draw = (on: string, amount: number | string): CreditMovement =>
  ({ moved_on: on, kind: 'draw', amount })
const repay = (on: string, amount: number | string): CreditMovement =>
  ({ moved_on: on, kind: 'repay', amount })

// 2.95 + 2.60 = 5.55% on a round 20.000: an example, not a real line.
const FLAT_RESETS: RateReset[] = [{ effective_from: '2020-01-01', reference_rate: 2.60 }]

const accrue = (over: Partial<Parameters<typeof accruedInterest>[0]> = {}) =>
  accruedInterest({
    movements: [], fallbackPrincipal: 20000, margin: MARGIN, resets: FLAT_RESETS,
    from: '2026-03-31', to: '2026-04-30', dayCount: 365, ...over,
  })

// 10% flat, so a balance of 36,500 costs exactly 10.00 a day.
const TEN_PERCENT = { margin: 5, resets: [{ effective_from: '2020-01-01', reference_rate: 5 }] as RateReset[] }

describe('interest accrued day by day', () => {
  it('charges a 31-day month more than a 30-day month at the same rate', () => {
    // 20,000 × 5.55% × 31 / 365 and × 30 / 365. A twelfth of the year is
    // 92.50 either way, and that is exactly what this replaces.
    expect(accrue({ from: '2026-12-31', to: '2027-01-31' })).toBe(94.27)
    expect(accrue({ from: '2026-03-31', to: '2026-04-30' })).toBe(91.23)
    expect(accrue({ from: '2026-01-31', to: '2026-02-28' })).toBe(85.15)
  })

  /**
   * The claim the owner was given when he chose this: only the split between
   * months changes, never the year. Held to the cent on the accrual itself.
   * It holds for a 365-day divisor over a 365-day span; a 360 divisor bills a
   * year 365/360 times a twelfths year, and a leap year has a day more — see
   * the day-count test and the report.
   */
  it('comes to the same year as twelve twelfths did, month boundaries aside', () => {
    expect(accrue({ from: '2025-12-31', to: '2026-12-31' })).toBe(r2(20000 * 0.0555))
    expect(accrue({ from: '2025-12-31', to: '2026-12-31' })).toBe(1110)
    // ...while no single month is a twelfth.
    expect(accrue({ from: '2026-01-31', to: '2026-02-28' })).not.toBe(92.5)
  })

  it('charges 360 and 365 differently, by the ratio of the divisors', () => {
    const on365 = accrue({ dayCount: 365 })!
    const on360 = accrue({ dayCount: 360 })!
    // 20,000 × 5.55% × 30 / 360 is exactly 92.50; over 365 it is 91.23.
    expect(on360).toBe(92.5)
    expect(on365).toBe(91.23)
    expect(on360 / on365).toBeCloseTo(365 / 360, 3)
  })

  /**
   * A divisor that is not one of the two the database allows is not a quiet
   * 365: it is a line whose cost cannot be stated, and says so.
   */
  it('has no answer for a day count that is not 360 or 365', () => {
    expect(accrue({ dayCount: 366 })).toBeNull()
    expect(accrue({ dayCount: 0 })).toBeNull()
    expect(accrue({ dayCount: NaN })).toBeNull()
  })

  /**
   * An invented line: 6.000.000 at 7.60% (4.70 + 2.90), 4.000.000 repaid.
   *   6.000.000 × 7.60% × 3 / 365  =  3.747,9452
   *   2.000.000 × 7.60% × 27 / 365 = 11.243,8356
   * The two halves are 14.991,7808 together, which is 14.991,78: rounded ONCE,
   * for the whole period. Rounding each half first gives 3.747,95 + 11.243,84
   * = 14.991,79, and the difference would grow with every reset and movement
   * a period contains.
   */
  it('splits a month across a repayment, pro rata by days', () => {
    const moved = [draw('2026-10-01', 6_000_000), repay('2026-11-04', 4_000_000)]
    expect(accruedInterest({
      movements: moved, fallbackPrincipal: 6_000_000, margin: 2.9,
      resets: [{ effective_from: '2026-01-01', reference_rate: 4.7 }],
      from: '2026-10-31', to: '2026-11-30', dayCount: 365,
    })).toBe(14991.78)
  })

  /**
   * A line billed on the 30th, drawn on the 30th, and
   * repaid on the 3rd. The period is Oct 30 – Nov 30, 31 days. Oct 31, Nov 1
   * and Nov 2 are on 6M — the three days a bank counts — and Nov 3 to
   * Nov 30, twenty-eight days, are on 2M.
   */
  it('puts a November period billed on the 30th at three days on 6M and the rest on 2M', () => {
    const real = accruedInterest({
      movements: [draw('2026-10-30', 6_000_000), repay('2026-11-03', 4_000_000)],
      fallbackPrincipal: 6_000_000, margin: 2.9,
      resets: [{ effective_from: '2026-10-30', reference_rate: 4.7 }],
      from: '2026-10-30', to: '2026-11-30', dayCount: 365,
    })
    // 3.747,9452 + 2.000.000 × 7.60% × 28 / 365 (11.660,2740) = 15.408,22
    expect(real).toBe(15408.22)
  })

  it('uses the rate in force on each day, not the rate on the last day', () => {
    // Margin 2.95. 5.05% to Jul 31, 5.35% from Aug 1: Jul 17 – Jul 31 is 15
    // days at the first and Aug 1 – Aug 15 is 15 days at the second.
    //   10,000 × (15 × 5.05% + 15 × 5.35%) / 365 = 42.74
    // Repriced at the end rate it would be 43.97; at the start rate, 41.51.
    const resets: RateReset[] = [
      { effective_from: '2026-07-01', reference_rate: 2.10 },
      { effective_from: '2026-08-01', reference_rate: 2.40 },
    ]
    expect(accrue({ fallbackPrincipal: 10000, resets, from: '2026-07-16', to: '2026-08-15' }))
      .toBe(42.74)
  })

  /** The rate series says "from this day", and that day is charged at it. */
  it('applies a reset from its own effective day', () => {
    const resets: RateReset[] = [
      { effective_from: '2026-01-01', reference_rate: 0 },
      { effective_from: '2026-08-03', reference_rate: 7.05 },
    ]
    // Margin 2.95 → 2.95% on Aug 1 and 2, 10% on Aug 3.
    expect(accrue({ fallbackPrincipal: 36500, resets, from: '2026-07-31', to: '2026-08-03' }))
      .toBe(r2(36500 * (0.0295 * 2 + 0.10) / 365))
  })

  /**
   * The line a page prints "not priced" for. A zero here would turn
   * "we do not know what this costs" into "this costs nothing".
   */
  it('returns null when the line has no benchmark at all', () => {
    expect(accrue({ resets: [] })).toBeNull()
    expect(accrue({ margin: null })).toBeNull()
    expect(accrue({ margin: undefined })).toBeNull()
  })

  it('does not call a day unpriced and free when only part of a period lacks a rate', () => {
    // The benchmark begins on Apr 15; Mar 31 – Apr 14 carry a balance and no
    // rate. Pricing the rest and calling that the period would understate it
    // by the days nobody can price.
    const late: RateReset[] = [{ effective_from: '2026-04-15', reference_rate: 2.60 }]
    expect(accrue({ resets: late })).toBeNull()
  })

  it('returns zero for a period in which the balance was zero', () => {
    expect(accrue({ fallbackPrincipal: 0 })).toBe(0)
    expect(accrue({ movements: [draw('2026-05-01', 20000)] })).toBe(0)
    // Nothing owed costs nothing at any rate, known or not — so a rate that
    // is missing for a day with no balance does not poison the period.
    expect(accrue({ fallbackPrincipal: 0, resets: [] })).toBe(0)
  })

  it('has no answer for a period or a balance it cannot read', () => {
    expect(accrue({ from: 'not a date' })).toBeNull()
    expect(accrue({ to: '30/4/2026' })).toBeNull()
    // Unpadded: it would read as a date and sort as a different one.
    expect(accrue({ from: '2026-3-31' })).toBeNull()
    expect(accrue({ fallbackPrincipal: NaN })).toBeNull()
  })

  /**
   * No days is no interest, whatever is or is not known about the rate: there
   * is nothing for an unknown to attach to.
   */
  it('has nothing to charge, and nothing unknown, in a period of no days', () => {
    expect(accrue({ resets: [], from: '2026-04-30', to: '2026-04-30' })).toBe(0)
    expect(accrue({ resets: [], from: '2026-04-30', to: '2026-04-29' })).toBe(0)
  })

  /**
   * Not clamped at zero, for the reason `balanceOn` gives: a line that owes
   * less than nothing is a data fault, and a plausible figure over it would
   * hide that. The movement path refuses to create one; this is what shows
   * if one arrives anyway.
   */
  it('shows a negative balance as negative interest rather than hiding it', () => {
    expect(accrue({
      ...TEN_PERCENT, movements: [draw('2026-01-01', 36500), repay('2026-01-02', 73000)],
      from: '2026-11-01', to: '2026-11-03',
    })).toBe(-20)
  })

  /**
   * A movement or a reset whose date cannot be read is out of the period, as
   * it is out of every balance and every rate, and the rest still prices.
   */
  it('ignores a movement and a reset whose date cannot be read', () => {
    const clean = accrue({ ...TEN_PERCENT, movements: [draw('2026-01-01', 36500)], from: '2026-11-01', to: '2026-11-03' })
    expect(clean).toBe(20)
    expect(accrue({
      ...TEN_PERCENT, movements: [draw('2026-01-01', 36500), draw('3/11/2026', 99999)],
      from: '2026-11-01', to: '2026-11-03',
    })).toBe(20)
    expect(accrue({
      margin: 5,
      resets: [...TEN_PERCENT.resets, { effective_from: '3/11/2026', reference_rate: 50 }],
      movements: [draw('2026-01-01', 36500)], from: '2026-11-01', to: '2026-11-03',
    })).toBe(20)
  })

  /**
   * A date that is not YYYY-MM-DD but sorts inside the period — a timestamp —
   * must not turn the whole accrual into NaN, which prints as "NaN" on a page
   * that was showing a figure.
   */
  it('does not let a timestamp-shaped date make the period unreadable', () => {
    const stamped = accrue({
      ...TEN_PERCENT, movements: [draw('2026-01-01', 36500), repay('2026-11-02T00:00:00', 1000)],
      from: '2026-11-01', to: '2026-11-03',
    })
    expect(Number.isFinite(stamped)).toBe(true)
    const reset = accrue({
      margin: 5, movements: [draw('2026-01-01', 36500)],
      resets: [...TEN_PERCENT.resets, { effective_from: '2026-11-02T00:00:00', reference_rate: 50 }],
      from: '2026-11-01', to: '2026-11-03',
    })
    expect(Number.isFinite(reset)).toBe(true)
  })

  /**
   * A movement and a reset in the same period, the reset EARLIER than the
   * movement, so the two kinds are not met in date order by accident:
   * Nov 1-2 at 10% on 36,500, Nov 3-4 at 20% on 36,500 (the reset), and
   * Nov 5-6 at 20% on 26,500 (the repayment).
   */
  it('charges a reset and a movement in the same period in date order', () => {
    const resets: RateReset[] = [
      { effective_from: '2020-01-01', reference_rate: 5 },
      { effective_from: '2026-11-03', reference_rate: 15 },
    ]
    expect(accrue({
      margin: 5, resets, movements: [draw('2026-01-01', 36500), repay('2026-11-05', 10000)],
      from: '2026-10-31', to: '2026-11-06',
    })).toBe(r2(
      (36500 * 0.10 * 2 + 36500 * 0.20 * 2 + 26500 * 0.20 * 2) / 365,
    ))
  })

  /** A reset taking effect on `to` is the rate for that last day. */
  it('applies a reset that takes effect on the last day of the period', () => {
    const resets: RateReset[] = [
      { effective_from: '2020-01-01', reference_rate: 5 },
      { effective_from: '2026-11-03', reference_rate: 15 },
    ]
    // Nov 2 at 10%, Nov 3 at 20%.
    expect(accrue({ margin: 5, resets, fallbackPrincipal: 36500, from: '2026-11-01', to: '2026-11-03' }))
      .toBe(30)
  })

  /** ...and one that took effect on `from` was already the rate before it. */
  it('does not count a reset on `from` twice', () => {
    const resets: RateReset[] = [
      { effective_from: '2020-01-01', reference_rate: 5 },
      { effective_from: '2026-11-01', reference_rate: 15 },
    ]
    expect(accrue({ margin: 5, resets, fallbackPrincipal: 36500, from: '2026-11-01', to: '2026-11-03' }))
      .toBe(40)
  })

  it('returns zero for an empty period rather than reaching back', () => {
    expect(accrue({ from: '2026-04-30', to: '2026-04-30' })).toBe(0)
    expect(accrue({ from: '2026-04-30', to: '2026-04-01' })).toBe(0)
  })

  /**
   * Both ends of the period, one day each, 36,500 at 10% = 10.00 a day.
   * (from, to] = Nov 2 and Nov 3.
   *
   * A movement dated d is part of the balance on d, so it changes the charge
   * for d itself: a draw is charged from the day it is made, a repayment
   * stops being charged from the day it is made.
   */
  describe('at each end of the period', () => {
    const two = (movements: CreditMovement[], fallbackPrincipal = 36500) => accrue({
      ...TEN_PERCENT, movements, fallbackPrincipal, from: '2026-11-01', to: '2026-11-03',
    })

    it('charges exactly the days after `from` up to and including `to`', () => {
      expect(two([])).toBe(20)
    })

    it.each([
      ['a repayment on `to` stops that last day being charged', [repay('2026-11-03', 36500)], 10],
      ['a repayment the day before `to` stops both days', [repay('2026-11-02', 36500)], 0],
      ['a repayment on `from` belongs to the period before and stops both days', [repay('2026-11-01', 36500)], 0],
      ['a repayment after `to` is not in this period', [repay('2026-11-04', 36500)], 20],
    ])('%s', (_name, repayments, expected) => {
      expect(two([draw('2026-01-01', 36500), ...repayments])).toBe(expected)
    })

    it.each([
      ['a draw on `to` is charged for that day', [draw('2026-11-03', 36500)], 10],
      ['a draw the day before `to` is charged for both days', [draw('2026-11-02', 36500)], 20],
      ['a draw on `from` is charged for the whole period', [draw('2026-11-01', 36500)], 20],
      ['a draw after `to` is not in this period', [draw('2026-11-04', 36500)], 0],
    ])('%s', (_name, draws, expected) => {
      expect(two(draws, 0)).toBe(expected)
    })
  })

  it('reads an amount that arrives as text, as the database sends it', () => {
    expect(accrue({
      ...TEN_PERCENT, movements: [draw('2026-01-01', '36500.00')],
      from: '2026-11-01', to: '2026-11-03',
    })).toBe(20)
  })

  it('takes the movements in whatever order they arrive', () => {
    const forward = [draw('2026-01-01', 36500), repay('2026-11-02', 10000)]
    const backward = [...forward].reverse()
    const args = { ...TEN_PERCENT, from: '2026-10-31', to: '2026-11-05' }
    expect(accrue({ ...args, movements: backward })).toBe(accrue({ ...args, movements: forward }))
    // Nov 1 on 36,500, Nov 2 – 5 on 26,500: 10 + 4 × 7.26 = 39.04.
    expect(accrue({ ...args, movements: backward })).toBe(39.04)
  })

  /**
   * `fallbackPrincipal` is what an empty list means, not an extra draw.
   * Counted on top of a list that already holds the opening draw it would
   * charge the line twice.
   */
  it('uses the fallback principal only when there are no movements', () => {
    expect(accrue({
      ...TEN_PERCENT, movements: [draw('2026-01-01', 36500)], fallbackPrincipal: 999999,
      from: '2026-11-01', to: '2026-11-03',
    })).toBe(20)
  })
})

describe('the schedule a moved line generates', () => {
  // An invented line: 6M RSD drawn Oct 30, 4M repaid Nov 3, 4.70 + 2.90 =
  // 7.60%, billed on the 30th, matures Apr 30 2027.
  const movedLine = {
    principal: 6_000_000,
    margin: 2.9,
    resets: [{ effective_from: '2026-10-30', reference_rate: 4.7 }] as RateReset[],
    fromMonth: '2026-11',
    maturity: '2027-04-30',
    billingDay: 30,
    movements: [draw('2026-10-30', 6_000_000), repay('2026-11-03', 4_000_000)],
  }

  it('bills every month to maturity and then the balance', () => {
    const rows = revolvingSchedule(movedLine)
    expect(rows.map(r => r.due_date)).toEqual([
      '2026-11-30', '2026-12-30', '2027-01-30', '2027-02-28', '2027-03-30', '2027-04-30',
    ])
    // Nov: 3 days on 6M + 28 on 2M. Dec onward: 2M × 7.60% × days / 365.
    expect(rows.map(r => r.interest_amount)).toEqual([
      15408.22, 12493.15, 12909.59, 12076.71, 12493.15, 12909.59,
    ])
    expect(rows.slice(0, -1).every(r => r.principal_amount === 0)).toBe(true)
    expect(rows.map(r => r.installment_no)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('carries the balance at maturity, not the original draw', () => {
    const last = revolvingSchedule(movedLine).slice(-1)[0]
    expect(last.principal_amount).toBe(2_000_000)
    expect(last.total_amount).toBe(2_012_909.59)
  })

  it('carries a balance that was drawn on again, net of what was repaid', () => {
    const rows = revolvingSchedule({
      ...movedLine,
      movements: [
        draw('2026-10-30', 100_000), draw('2027-01-10', 50_000), repay('2027-02-01', 30_000),
        // After maturity: outside the line, and not part of what falls due.
        draw('2027-05-10', 999_000),
      ],
    })
    expect(rows[rows.length - 1].principal_amount).toBe(120_000)
  })

  /**
   * There is nothing to fall due. A bullet row of zero would put a line in
   * Budgeting and Cash Flow for a payment that is not owed.
   */
  it('generates NO maturity row when the balance reaches zero before it', () => {
    const rows = revolvingSchedule({
      ...movedLine,
      movements: [draw('2026-10-30', 100_000), repay('2026-12-15', 100_000)],
    })
    expect(rows.some(r => r.due_date === '2027-04-30')).toBe(false)
    expect(rows.some(r => r.principal_amount !== 0)).toBe(false)
    // Nov: 31 days on 100,000. Dec: Dec 1 – 14 only, repaid on the 15th.
    expect(rows.map(r => r.interest_amount)).toEqual([645.48, 291.51, 0, 0, 0])
  })

  /**
   * Zero balance at maturity is not zero owed: a repayment on Apr 10 leaves
   * ten days of interest in the last period that the bank will still bill.
   * Dropping the row because the principal is nil would lose it, in the
   * direction that flatters.
   */
  it("still bills the final period's interest when the balance was repaid inside it", () => {
    const rows = revolvingSchedule({
      ...movedLine,
      movements: [draw('2026-10-30', 100_000), repay('2027-04-10', 100_000)],
    })
    const last = rows[rows.length - 1]
    expect(last.due_date).toBe('2027-04-30')
    expect(last.principal_amount).toBe(0)
    expect(last.interest_amount).toBe(208.22)
    expect(last.total_amount).toBe(208.22)
  })

  it('leaves a line with no movements billing what it billed before, to the year', () => {
    const year = {
      principal: 20000, margin: MARGIN, resets: FLAT_RESETS,
      fromMonth: '2026-01', maturity: '2026-12-31', billingDay: 31,
    }
    const rows = revolvingSchedule(year)
    expect(rows).toHaveLength(12)
    // Twelve twelfths: 12 × 92.50 = 1,110.00. Each row is rounded to the cent
    // on its own, so the twelve can land up to 12 × half a cent away — here
    // they land 4 cents under, which is the rounding, not the method.
    const total = rows.reduce((s, r) => s + r.interest_amount, 0)
    expect(Math.abs(total - 1110)).toBeLessThanOrEqual(0.06)
    // The split is what changed: 31-day months are dearer than 30-day ones.
    expect(rows.map(r => r.interest_amount)).toEqual([
      94.27, 85.15, 94.27, 91.23, 94.27, 91.23, 94.27, 94.27, 91.23, 94.27, 91.23, 94.27,
    ])
  })

  it('treats an opening draw as the same thing as no movements', () => {
    const base = {
      principal: 20000, margin: MARGIN, resets: FLAT_RESETS,
      fromMonth: '2026-03', maturity: '2026-09-30', billingDay: 30,
    }
    expect(revolvingSchedule({ ...base, movements: [draw('2025-10-30', 20000)] }))
      .toEqual(revolvingSchedule(base))
    expect(revolvingSchedule({ ...base, movements: [] })).toEqual(revolvingSchedule(base))
  })

  it('still returns an empty schedule when the first month is unpriced', () => {
    expect(revolvingSchedule({ ...movedLine, resets: [] })).toEqual([])
    expect(revolvingSchedule({ ...movedLine, margin: null })).toEqual([])
  })

  /**
   * Empty means unpriced and the pages key on it. A schedule that quietly
   * priced the days it could and billed nothing for the ones it could not is
   * a schedule half of which is guessed.
   */
  it('returns nothing when the benchmark begins part-way through the first period', () => {
    // Billed on the 30th, so the first period is Oct 30 – Nov 30, and the
    // line is drawn on Oct 30; the benchmark starts on Nov 1.
    const late: RateReset[] = [{ effective_from: '2026-11-01', reference_rate: 4.7 }]
    expect(revolvingSchedule({ ...movedLine, resets: late })).toEqual([])
  })

  it('starts at fromMonth, so interest already paid is never regenerated', () => {
    const all = revolvingSchedule(movedLine)
    const tail = revolvingSchedule({ ...movedLine, fromMonth: '2027-01', startNo: 3 })
    expect(tail[0].due_date).toBe('2027-01-30')
    expect(tail.some(r => r.due_date < '2027-01-01')).toBe(false)
    expect(tail[0].installment_no).toBe(3)
    // The same month is the same figure however far back the schedule starts:
    // a regenerated tail must agree with the rows it continues.
    const shape = (rs: typeof all) =>
      rs.map(r => ({ d: r.due_date, i: r.interest_amount, p: r.principal_amount }))
    expect(shape(tail)).toEqual(shape(all.slice(2)))
  })

  it('bills on the day count it was given', () => {
    const on365 = revolvingSchedule(movedLine)
    const on360 = revolvingSchedule({ ...movedLine, dayCount: 360 })
    // Dec: 30 days on 2M at 7.60%. 30 / 360 is 12.666,67 and 30 / 365 is 12.493,15.
    expect(on360[1].interest_amount).toBe(12666.67)
    expect(on365[1].interest_amount).toBe(12493.15)
    // Left out, it is 365.
    expect(on365).toEqual(revolvingSchedule({ ...movedLine, dayCount: 365 }))
  })

  it('looks the balance up on the maturity day itself', () => {
    const rows = (movements: CreditMovement[]) =>
      revolvingSchedule({ ...movedLine, movements }).slice(-1)[0].principal_amount
    const opening = draw('2026-10-30', 100_000)
    // A repayment the day before, and on the day, has been made by then...
    expect(rows([opening, repay('2027-04-29', 40_000)])).toBe(60_000)
    expect(rows([opening, repay('2027-04-30', 40_000)])).toBe(60_000)
    // ...one the day after has not, and is outside the line.
    expect(rows([opening, repay('2027-05-01', 40_000)])).toBe(100_000)
    // Draws the same: on the day counts, the day after does not.
    expect(rows([opening, draw('2027-04-30', 5_000)])).toBe(105_000)
    expect(rows([opening, draw('2027-05-01', 5_000)])).toBe(100_000)
  })

  /**
   * A line below zero is a data fault, and is shown as one: the maturity row
   * carries the negative balance instead of dropping out because nothing
   * positive falls due. Five units owed to nobody, on the maturity day alone,
   * is interest of -0.001 — rounded to nothing — so only the balance itself
   * can keep the row.
   */
  it('does not hide a negative balance at maturity', () => {
    const rows = revolvingSchedule({ ...movedLine, principal: 0, movements: [repay('2027-04-30', 5)] })
    const last = rows[rows.length - 1]
    expect(last.due_date).toBe('2027-04-30')
    expect(last.principal_amount).toBe(-5)
  })

  /**
   * Once a line has movements they are the balance. `principal` is the credit
   * row's own column and says nothing a movement list does not say better.
   */
  it('schedules a line by its movements even when the principal column is empty', () => {
    const rows = revolvingSchedule({ ...movedLine, principal: 0 })
    expect(rows).toHaveLength(6)
    expect(rows[rows.length - 1].principal_amount).toBe(2_000_000)
  })

  it('returns nothing when the benchmark begins part-way through a one-row schedule', () => {
    // fromMonth is the maturity month: the only row is the maturity row, and
    // its period (Oct 30 – Nov 30) carries 6M on a day with no rate.
    const late: RateReset[] = [{ effective_from: '2026-11-01', reference_rate: 4.7 }]
    expect(revolvingSchedule({ ...movedLine, resets: late, maturity: '2026-11-30' })).toEqual([])
  })

  /**
   * The line drawn on the 30th whose benchmark is effective the 30th. Its
   * first month is priced — one day of it — and it used to be called unpriced
   * because the check asked about the 28th.
   */
  it('prices a first month whose benchmark begins on the draw day', () => {
    const rows = revolvingSchedule({ ...movedLine, fromMonth: '2026-10' })
    expect(rows[0].due_date).toBe('2026-10-30')
    // Oct 30 only: 6.000.000 × 7.60% / 365.
    expect(rows[0].interest_amount).toBe(1249.32)
    expect(rows).toHaveLength(7)
  })

  /**
   * The maturity row is due on the maturity date. The monthly rows are due on
   * the billing day, and a line whose billing day is not its maturity day has
   * the two apart; the bank is paid on the maturity day.
   */
  it('dates the maturity row on the maturity, not on the billing day', () => {
    const rows = revolvingSchedule({
      principal: 10000, margin: MARGIN, resets: RESETS,
      fromMonth: '2026-10', maturity: '2027-10-26', billingDay: 17,
    })
    expect(rows[rows.length - 1].due_date).toBe('2027-10-26')
    expect(rows[rows.length - 2].due_date).toBe('2027-09-17')
    expect(rows).toHaveLength(13)
  })

  /**
   * A line drawn in the month it matures has one row, and its benchmark may
   * begin after the billing day of that month. The row is due on the maturity
   * day and priced by then.
   */
  it('prices a one-row schedule for a line drawn in its maturity month', () => {
    const rows = revolvingSchedule({
      principal: 36500, margin: 5, resets: [{ effective_from: '2026-11-20', reference_rate: 5 }],
      fromMonth: '2026-11', maturity: '2026-11-30', billingDay: 5,
      movements: [draw('2026-11-20', 36500)],
    })
    // Nov 20 – Nov 30 is 11 days at 10%: 36,500 × 10% × 11 / 365.
    expect(rows).toHaveLength(1)
    expect(rows[0].interest_amount).toBe(110)
    expect(rows[0].principal_amount).toBe(36500)
  })

  it('rounds a principal that has a fraction of a cent to the cent', () => {
    const base = {
      principal: 12345.678, margin: MARGIN, resets: FLAT_RESETS,
      fromMonth: '2026-10', maturity: '2026-12-15', billingDay: 15,
    }
    const rows = revolvingSchedule(base)
    expect(rows[rows.length - 1].principal_amount).toBe(12345.68)
    expect(outstandingOf({ ...base, asOf: '2026-10-20' }).principal).toBe(12345.68)
  })

  it('has no schedule for a line with neither a draw nor movements', () => {
    expect(revolvingSchedule({ ...movedLine, principal: 0, movements: [] })).toEqual([])
  })
})

describe('what a moved line still owes', () => {
  const movedLine = {
    principal: 6_000_000,
    margin: 2.9,
    resets: [{ effective_from: '2026-10-30', reference_rate: 4.7 }] as RateReset[],
    fromMonth: '2026-11',
    maturity: '2027-04-30',
    billingDay: 30,
    movements: [draw('2026-10-30', 6_000_000), repay('2026-11-03', 4_000_000)],
    asOf: '2026-11-10',
  }

  it('reports the balance as of today, not the original draw', () => {
    const owed = outstandingOf(movedLine)
    expect(owed.principal).toBe(2_000_000)
    // The six rows above: 78,290.41 of interest.
    expect(owed.interest).toBe(78_290.41)
    expect(owed.total).toBe(2_078_290.41)
  })

  it('looks the balance up on the day it is asked about', () => {
    // Before the repayment it was still 6M; on the day it is made, 2M.
    expect(outstandingOf({ ...movedLine, asOf: '2026-11-02' }).principal).toBe(6_000_000)
    expect(outstandingOf({ ...movedLine, asOf: '2026-11-03' }).principal).toBe(2_000_000)
  })

  it('reads today from the clock when no day is given', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-02T09:00:00.000Z'))
    try {
      const { asOf: _asOf, ...noDay } = movedLine
      expect(outstandingOf(noDay).principal).toBe(6_000_000)
      jest.setSystemTime(new Date('2026-11-20T09:00:00.000Z'))
      expect(outstandingOf(noDay).principal).toBe(2_000_000)
    } finally {
      jest.useRealTimers()
    }
  })

  /**
   * A known balance beside an unknown interest is the true state of a line
   * with no benchmark, before a movement and after one. A null that became
   * zero here would make the headline read "this line is free".
   */
  it('reports a known balance beside a null interest for an unpriced line', () => {
    const owed = outstandingOf({ ...movedLine, resets: [] })
    expect(owed.principal).toBe(2_000_000)
    expect(owed.interest).toBeNull()
    expect(owed.total).toBeNull()
  })

  /**
   * A line repaid to nothing is priced and owes nothing. It is NOT unpriced:
   * a null here would put "not priced" on a repaid line and a `≥` in front of
   * every headline the page adds it to, for ever.
   */
  it('reports zero principal and a zero total for a line repaid in full', () => {
    const repaid = {
      ...movedLine,
      movements: [draw('2026-10-30', 100_000), repay('2026-11-03', 100_000)],
      fromMonth: '2027-04', // the month it matures: no row at all is generated
    }
    const owed = outstandingOf(repaid)
    expect(owed.principal).toBe(0)
    expect(owed.interest).toBe(0)
    expect(owed.total).toBe(0)
    // And an unpriced line repaid in full is still unpriced.
    expect(outstandingOf({ ...repaid, resets: [] }).interest).toBeNull()
  })

  it("reports a repaid line the same way when the schedule's own months are zero", () => {
    const owed = outstandingOf({
      ...movedLine,
      movements: [draw('2026-10-30', 100_000), repay('2026-11-03', 100_000)],
      fromMonth: '2026-12',
    })
    expect(owed.principal).toBe(0)
    expect(owed.interest).toBe(0)
    expect(owed.total).toBe(0)
  })

  it('has no interest to state for a line already past its maturity', () => {
    const owed = outstandingOf({ ...movedLine, fromMonth: '2027-05' })
    expect(owed.principal).toBe(2_000_000)
    expect(owed.interest).toBeNull()
  })

  /**
   * Unpricedness found by the accrual, not by the first-month check. Every
   * test above reaches "unpriced" through `resets: []` or `margin: null`,
   * which the earlier guard catches; these reach it through a day that carries
   * a balance and no rate, and through a day count that is not allowed. Only
   * `outstandingOf` can tell them from "priced, nothing due" — the schedule
   * flattens both to `[]`. A null that became a zero here would read "this
   * line is free" on both headline cards.
   */
  it('states no interest when the benchmark begins part-way through the first period', () => {
    const late: RateReset[] = [{ effective_from: '2026-11-01', reference_rate: 4.7 }]
    const owed = outstandingOf({ ...movedLine, resets: late })
    expect(owed.principal).toBe(2_000_000)
    expect(owed.interest).toBeNull()
    expect(owed.total).toBeNull()
  })

  it('states no interest for a day count the database does not allow', () => {
    expect(outstandingOf({ ...movedLine, dayCount: 366 }).interest).toBeNull()
  })

  it('states no interest for a one-row schedule the benchmark begins inside', () => {
    const late: RateReset[] = [{ effective_from: '2026-11-01', reference_rate: 4.7 }]
    expect(outstandingOf({ ...movedLine, resets: late, maturity: '2026-11-30' }).interest).toBeNull()
  })
})

describe('the maturity a new line gets', () => {
  it('is a year from the draw', () => {
    expect(defaultMaturity('2026-09-17')).toBe('2027-09-17')
  })

  it('does not fall off the end of February', () => {
    expect(defaultMaturity('2028-02-29')).toBe('2029-02-28')
  })

  it('says nothing when there is no draw date yet', () => {
    expect(defaultMaturity('')).toBe('')
  })
})
