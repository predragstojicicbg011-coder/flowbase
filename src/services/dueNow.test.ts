import { dueSummary, isOverdue, isToPay, type DueRow } from './dueNow'
import type { PlanInstalment } from './spreadPlan'

// What a to-pay list counts, from `v_invoice_status`'s due_now columns
// (20261212110000). An instalment is to pay only from the month it falls due.
// Every figure is invented.

const TODAY = '2027-03-11'

const dueNowPlan: DueRow = { due_now: 100, due_now_rsd: 11700, due_now_eur: 100, next_due_date: '2027-03-15' }
const overduePlan: DueRow = { due_now: 200, due_now_rsd: 23400, due_now_eur: 200, next_due_date: '2027-02-15' }
const nextMonthPlan: DueRow = { due_now: 0, due_now_rsd: 0, due_now_eur: 0, next_due_date: '2027-04-15' }
const plainBill: DueRow = { due_now: 5000, due_now_rsd: 5000, due_now_eur: 42.74, next_due_date: '2027-03-01' }

const instalment = (seq: number, due_date: string, open: number, open_rsd: number, open_eur: number): PlanInstalment => ({
  seq, due_date, amount: open, amount_rsd: open_rsd, amount_eur: open_eur,
  owed: open, covered: 0, open, open_rsd, open_eur, status: 'due',
})

describe('isToPay', () => {
  it('is something due now, above half a para', () => {
    expect(isToPay(dueNowPlan)).toBe(true)
    expect(isToPay(nextMonthPlan)).toBe(false)
    expect(isToPay({ due_now: 0.005 })).toBe(false)
    expect(isToPay({ due_now: 0.006 })).toBe(true)
    expect(isToPay({ due_now: null })).toBe(false)
    expect(isToPay({})).toBe(false)
  })

  it('reads a figure PostgREST sends as text', () => {
    expect(isToPay({ due_now: '12.50' as any })).toBe(true)
  })
})

describe('isOverdue', () => {
  it('is to pay and the next due date is before today', () => {
    expect(isOverdue(overduePlan, TODAY)).toBe(true)
    expect(isOverdue(plainBill, TODAY)).toBe(true)
    expect(isOverdue(dueNowPlan, TODAY)).toBe(false)
    expect(isOverdue({ due_now: 10, next_due_date: TODAY }, TODAY)).toBe(false)
  })

  it('is never overdue with nothing due now, or with no due date', () => {
    expect(isOverdue({ due_now: 0, next_due_date: '2027-01-01' }, TODAY)).toBe(false)
    expect(isOverdue({ due_now: 10, next_due_date: null }, TODAY)).toBe(false)
  })
})

describe('dueSummary', () => {
  it('counts what is due now and what of it is past due, in dinars', () => {
    expect(dueSummary([dueNowPlan, overduePlan, nextMonthPlan, plainBill], TODAY, 'RSD'))
      .toEqual({ count: 3, total: 40100, overdueCount: 2, overdueTotal: 28400 })
  })

  it('counts the same rows in euros from the euro book', () => {
    expect(dueSummary([dueNowPlan, overduePlan, nextMonthPlan, plainBill], TODAY, 'EUR'))
      .toEqual({ count: 3, total: 342.74, overdueCount: 2, overdueTotal: 242.74 })
  })

  it('reads dinars when no book is named', () => {
    expect(dueSummary([plainBill], TODAY).total).toBe(5000)
  })

  it('counts of an overdue plan only the instalments past due', () => {
    const plan: DueRow = {
      due_now: 200, due_now_rsd: 23400, due_now_eur: 200, next_due_date: '2027-02-15',
      plan_instalments: [
        instalment(1, '2027-02-15', 100, 11700, 100),
        instalment(2, '2027-03-25', 100, 11700, 100),
      ],
    }
    expect(dueSummary([plan], TODAY, 'RSD')).toEqual({ count: 1, total: 23400, overdueCount: 1, overdueTotal: 11700 })
    expect(dueSummary([plan], TODAY, 'EUR')).toEqual({ count: 1, total: 200, overdueCount: 1, overdueTotal: 100 })
  })

  it('leaves out of the overdue sum an instalment covered to within a para', () => {
    const plan: DueRow = {
      due_now: 100, due_now_rsd: 11700, due_now_eur: 100, next_due_date: '2027-02-15',
      plan_instalments: [
        instalment(1, '2027-01-15', 0.01, 1.17, 0.01),
        instalment(2, '2027-02-15', 100, 11700, 100),
      ],
    }
    expect(dueSummary([plan], TODAY, 'RSD').overdueTotal).toBe(11700)
  })

  it('counts a row with no figure in the asked book as zero, not as missing', () => {
    expect(dueSummary([{ due_now: 10, due_now_rsd: 1170, due_now_eur: null, next_due_date: '2027-03-20' }], TODAY, 'EUR'))
      .toEqual({ count: 1, total: 0, overdueCount: 0, overdueTotal: 0 })
  })

  it('is all zeros for nothing', () => {
    expect(dueSummary([], TODAY)).toEqual({ count: 0, total: 0, overdueCount: 0, overdueTotal: 0 })
  })
})
