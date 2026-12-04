import {
  summarise, summariseByCurrency, scheduleRequestFor, benchmarkFrom, whyNotPriceable, type RevolvingCredit,
} from './RevolvingCredits'
import type { CreditMovement } from '../services/creditMovements'
import type { RateReset } from '../services/revolvingCredit'

jest.mock('../supabase', () => ({ supabase: {} }))

// ─── What the headline is allowed to claim ──────────────────────────────────
//
// The totals at the top of the Credits page add the annuity instalments to
// these tranches. The one thing that must not happen is an unpriced line being
// added in as if its interest were zero: 50.000 EUR of revolving credit showing a
// cost of nothing reads as a cheap facility, and it is simply not known yet.

const far = () => `${new Date().getFullYear() + 3}-10-26`

const tranche = (over: Partial<RevolvingCredit> & { id: string; principal_amount: number }): RevolvingCredit => ({
  name: 'Unicredit revolving', bank: 'Unicredit Banka', currency: 'EUR',
  disbursement_date: '2025-10-30', maturity_date: far(),
  rate_margin: 2.95, reference_rate_name: '3M EURIBOR',
  rate_description: '3M EURIBOR + 2.95%', status: 'active', notes: null,
  ...over,
})

const priced: RateReset[] = [{ effective_from: '2020-01-01', reference_rate: 2.40 }]

describe('summarise', () => {
  it('adds the principals of every tranche', () => {
    const out = summarise(
      [tranche({ id: 'a', principal_amount: 10000 }), tranche({ id: 'b', principal_amount: 20000 })],
      { a: priced, b: priced }, {})
    expect(out.principal).toBe(30000)
    expect(out.unpriced).toBe(0)
  })

  it('adds the interest still to run when every line is priced', () => {
    const out = summarise([tranche({ id: 'a', principal_amount: 10000 })], { a: priced }, {})
    expect(out.interest).not.toBeNull()
    expect(out.interest!).toBeGreaterThan(0)
  })

  /**
   * The point of the whole file. One unpriced line makes the interest total
   * unknown — adding up the priced ones and calling that the total would
   * understate the obligation by whatever the unpriced line costs, which is
   * the direction that flatters.
   */
  it('reports the interest as unknown when any line has no benchmark', () => {
    const out = summarise(
      [tranche({ id: 'a', principal_amount: 10000 }), tranche({ id: 'b', principal_amount: 20000 })],
      { a: priced }, {})
    expect(out.interest).toBeNull()
    expect(out.unpriced).toBe(1)
  })

  it('still counts the principal of an unpriced line — that part is certain', () => {
    const out = summarise([tranche({ id: 'a', principal_amount: 10000 })], {}, {})
    expect(out.principal).toBe(10000)
    expect(out.interest).toBeNull()
  })

  it('has nothing to add when there are no tranches', () => {
    expect(summarise([], {}, {})).toEqual({ principal: 0, interest: 0, unpriced: 0 })
  })

  /** A line with no maturity cannot be scheduled, but it is still owed. */
  it('counts a tranche whose maturity has not been set', () => {
    const out = summarise([tranche({ id: 'a', principal_amount: 10000, maturity_date: null })], { a: priced }, {})
    expect(out.principal).toBe(10000)
    expect(out.interest).toBeNull()
  })
})

// ─── A line that has been repaid ────────────────────────────────────────────
//
// The database mirrors the net of a line's movements onto its principal, so a
// line repaid in full holds 0. With no movements to price it from, that is a
// line with nothing drawn, and the schedule builder answers null for it — the
// answer for "unpriced". The headline must say "priced, owes nothing".

const draw = (moved_on: string, amount: number | string): CreditMovement => ({ moved_on, kind: 'draw', amount })
const repay = (moved_on: string, amount: number | string): CreditMovement => ({ moved_on, kind: 'repay', amount })

const thisMonth = () => new Date().toISOString().slice(0, 7)
const lastYear = () => `${new Date().getFullYear() - 1}`

describe('summarise, with the movements of each line', () => {
  const repaid = () => [draw(`${lastYear()}-03-15`, 100000), repay(`${lastYear()}-09-10`, 100000)]

  it('reads a line repaid to zero as priced, owing nothing, costing nothing', () => {
    const out = summarise([tranche({ id: 'a', principal_amount: 0 })], { a: priced }, { a: repaid() })
    expect(out).toEqual({ principal: 0, interest: 0, unpriced: 0 })
  })

  /**
   * The fault, by the route the page took: the same line with its movements
   * left out is a principal of 0 and nothing to price, which comes back null.
   */
  it('would read it as unpriced without them', () => {
    const out = summarise([tranche({ id: 'a', principal_amount: 0 })], { a: priced }, {})
    expect(out.interest).toBeNull()
    expect(out.unpriced).toBe(1)
  })

  it('does not let a repaid line hide a line that is unpriced', () => {
    const out = summarise(
      [tranche({ id: 'a', principal_amount: 0 }), tranche({ id: 'b', principal_amount: 20000 })],
      { a: priced }, { a: repaid(), b: [draw(`${lastYear()}-03-15`, 20000)] })
    expect(out.interest).toBeNull()
    expect(out.unpriced).toBe(1)
    expect(out.principal).toBe(20000)
  })

  it('does not let a repaid line null the total for a priced one', () => {
    const out = summarise(
      [tranche({ id: 'a', principal_amount: 0 }), tranche({ id: 'b', principal_amount: 20000 })],
      { a: priced, b: priced }, { a: repaid(), b: [draw(`${lastYear()}-03-15`, 20000)] })
    expect(out.unpriced).toBe(0)
    expect(out.interest!).toBeGreaterThan(0)
    expect(out.principal).toBe(20000)
  })

  /**
   * Unpriced by the road the ACCRUAL takes, not by `resets: []`. A benchmark
   * that starts part-way through the first billing period leaves the days
   * before it with a balance and no rate; the period is then unknown, and an
   * unknown interest must come out of `summarise` as null and not as a zero.
   * (Empty `resets` is refused by an earlier branch and proves nothing here.)
   */
  it('keeps a month the benchmark does not cover unknown, when there are movements', () => {
    const late: RateReset[] = [{ effective_from: `${thisMonth()}-10`, reference_rate: 2.4 }]
    const out = summarise(
      [tranche({ id: 'a', principal_amount: 70000 })], { a: late },
      { a: [draw(`${lastYear()}-03-15`, 100000), repay(`${lastYear()}-09-10`, 30000)] })
    expect(out.interest).toBeNull()
    expect(out.unpriced).toBe(1)
    expect(out.principal).toBe(70000)
  })

  it('takes the principal from the ledger, not from the column', () => {
    const out = summarise(
      [tranche({ id: 'a', principal_amount: 100000 })], { a: priced },
      { a: [draw(`${lastYear()}-03-15`, 100000), repay(`${lastYear()}-09-10`, 30000)] })
    expect(out.principal).toBe(70000)
  })

  it('prices a line from its own movements and no other line\'s', () => {
    const own = [draw(`${lastYear()}-03-15`, 10000)]
    const other = [draw(`${lastYear()}-03-15`, 90000)]
    const a = summarise([tranche({ id: 'a', principal_amount: 10000 })], { a: priced }, { a: own, b: other })
    const alone = summarise([tranche({ id: 'a', principal_amount: 10000 })], { a: priced }, { a: own })
    expect(a).toEqual(alone)
  })

  it('reads the principal and divisor as text, which is how the database may send them', () => {
    const asText = tranche({ id: 'a', principal_amount: '20000.00' as unknown as number, day_count: '360' as unknown as number })
    const asNumber = tranche({ id: 'a', principal_amount: 20000, day_count: 360 })
    expect(summarise([asText], { a: priced }, {})).toEqual(summarise([asNumber], { a: priced }, {}))
  })

  it('divides by the divisor the line holds', () => {
    const at = (day_count: number) =>
      summarise([tranche({ id: 'a', principal_amount: 20000, day_count })], { a: priced }, {}).interest!
    expect(at(360)).toBeGreaterThan(at(365))
  })
})

describe('the request every figure on the page is priced from', () => {
  const c = tranche({ id: 'a', principal_amount: 60000, day_count: 360 })

  it('carries the movements and the divisor, which the Generate button once left out', () => {
    const m = [draw('2026-01-01', 1)]
    const req = scheduleRequestFor(c, priced, m, '2026-11')
    expect(req.movements).toBe(m)
    expect(req.dayCount).toBe(360)
    expect(req.fromMonth).toBe('2026-11')
  })

  it('defaults the divisor to 365 for a row that has none', () => {
    expect(scheduleRequestFor(tranche({ id: 'a', principal_amount: 1 }), priced, []).dayCount).toBe(365)
  })

  it('takes the billing day from the day the line was drawn', () => {
    expect(scheduleRequestFor(c, priced, []).billingDay).toBe(30)
  })

  it('reads a principal that is not a number as nothing drawn, never as NaN', () => {
    expect(scheduleRequestFor(tranche({ id: 'a', principal_amount: 'x' as unknown as number }), priced, []).principal).toBe(0)
  })
})


describe('summariseByCurrency', () => {
  /**
   * A EUR line and an RSD line are not added together here: there is no rate
   * in this section, and a total of 10,000 EUR + 1,200,000 RSD = 1,210,000
   * of nothing is the fault it exists to avoid.
   */
  it('totals each currency on its own', () => {
    const out = summariseByCurrency([
      tranche({ id: 'a', principal_amount: 10000 }),
      tranche({ id: 'b', principal_amount: 1200000, currency: 'RSD' }),
      tranche({ id: 'c', principal_amount: 5000 }),
    ], { a: priced, b: priced, c: priced }, {})
    expect(out.map(t => [t.currency, t.principal])).toEqual([['EUR', 15000], ['RSD', 1200000]])
  })

  it('keeps an unpriced line unknown within its own currency only', () => {
    const out = summariseByCurrency([
      tranche({ id: 'a', principal_amount: 10000 }),
      tranche({ id: 'b', principal_amount: 1200000, currency: 'RSD' }),
    ], { a: priced }, {})
    expect(out.find(t => t.currency === 'EUR')!.interest).not.toBeNull()
    expect(out.find(t => t.currency === 'RSD')!.interest).toBeNull()
  })
})

// ─── Pricing a line from whichever figure the bank quoted ───────────────────
//
// The agreement says "3M EURIBOR + 2.95%". The statement says "5.35%". Both
// describe the same month. Only the first could be entered before, so reading
// a statement meant subtracting the margin by hand — arithmetic done in the
// one place nothing checks it.

describe('the benchmark that gets stored', () => {
  it('is what was typed, when the benchmark was typed', () => {
    expect(benchmarkFrom(2.4, 'benchmark', 2.95)).toBe(2.4)
  })

  /** The whole reason for the second option: the subtraction happens here. */
  it('is the all-in rate less the margin, when the all-in rate was typed', () => {
    expect(benchmarkFrom(5.35, 'allin', 2.95)).toBe(2.4)
  })

  /**
   * Floating point would otherwise store 2.4000000000000004, which is not
   * wrong by any amount that matters but is wrong on the screen for ever.
   */
  it('does not leave a floating-point tail behind', () => {
    expect(benchmarkFrom(5.35, 'allin', 2.95)).toBe(2.4)
    expect(String(benchmarkFrom(5.35, 'allin', 2.95))).toBe('2.4')
  })

  /**
   * EURIBOR was below zero for years. An all-in rate under the margin is how
   * that arrives here, and refusing it would make those months unrecordable.
   */
  it('allows a negative benchmark', () => {
    expect(benchmarkFrom(2.45, 'allin', 2.95)).toBe(-0.5)
  })

  /** Without a margin the split is a guess, and a guess written into the rate
   *  history prices every month after it. */
  it('is unknown when an all-in rate meets a line with no margin', () => {
    expect(benchmarkFrom(5.35, 'allin', null)).toBeNull()
  })

  it('is unknown when nothing was typed', () => {
    expect(benchmarkFrom(NaN, 'benchmark', 2.95)).toBeNull()
  })
})

describe('what stops a reset being recorded', () => {
  it('nothing, when the figures are there', () => {
    expect(whyNotPriceable(2.4, 'benchmark', 2.95, '2026-10-01')).toBeNull()
  })

  it('names the figure it is actually asking for', () => {
    expect(whyNotPriceable(NaN, 'benchmark', 2.95, '2026-10-01')).toMatch(/referentnu stopu/)
    expect(whyNotPriceable(NaN, 'allin', 2.95, '2026-10-01')).toMatch(/ukupnu kamatnu stopu/)
  })

  /** And says what to do about it, rather than only that it cannot. */
  it('sends you to the margin when an all-in rate cannot be split', () => {
    expect(whyNotPriceable(5.35, 'allin', null, '2026-10-01')).toMatch(/Izmeni kredit/)
  })

  /** A reset with no start date prices nothing. */
  it('insists on a date', () => {
    expect(whyNotPriceable(2.4, 'benchmark', 2.95, '')).toMatch(/od kog stopa važi/)
  })
})
