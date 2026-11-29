import { archivePeriod, periodLabel, periodIsEmpty, pullButtonLabel, periodMonths, PERIOD_EMPTY_TEXT } from './archiveClient'
import * as fn from '../../../supabase/functions/sef-archive/archive'

// The browser cannot import the edge function (CRA builds only src/), so the
// period helpers are a copy. These pin the copy to the function's own.

describe('the period, as the function computes it', () => {
  it.each(['2026-11-01', '2026-07-15', '2024-03-01', '2027-01-01', '2026-12-31'])('books start %s', start => {
    const mine = archivePeriod(start)!
    expect(mine).toEqual(fn.archivePeriod(start))
    expect(periodIsEmpty(mine)).toBe(fn.periodIsEmpty(fn.archivePeriod(start)))
    if (!periodIsEmpty(mine)) expect(periodLabel(mine)).toBe(fn.periodLabel(fn.archivePeriod(start)))
  })

  it('the button label', () => {
    expect(pullButtonLabel('2026-11-01')).toBe('Povuci fakture od 01.01. do 31.10.2026')
    expect(pullButtonLabel('2024-03-01')).toBe('Povuci fakture od 01.01. do 29.02.2024')
    expect(pullButtonLabel('2027-01-01')).toBeNull()
    expect(pullButtonLabel(null)).toBeNull()
    expect(pullButtonLabel('2026-02-30')).toBeNull()
  })

  it('the months of the period follow the function’s month walk', () => {
    const p = archivePeriod('2026-07-15')!
    const walked: string[] = []
    let cursor: string | null = null
    for (let m = fn.nextMonth(cursor, p); m; m = fn.nextMonth(cursor, p)) { walked.push(`${m.from.slice(0, 7)}-01`); cursor = `${m.from.slice(0, 7)}-01` }
    expect(periodMonths(p)).toEqual(walked)
    expect(periodMonths(p)).toHaveLength(7)
    expect(periodMonths(archivePeriod('2027-01-01')!)).toEqual([])
  })

  it('the empty-period sentence is the function’s', () => {
    expect(PERIOD_EMPTY_TEXT).toBe(fn.PERIOD_EMPTY)
  })
})
