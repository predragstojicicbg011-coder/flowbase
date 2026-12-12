import { budgetLineKey, seedFromEntries, type SourceEntry } from './budgetForecast'

// A 100.000,00 RSD (854,70 EUR) bill spread over twelve months
// (20261212100000): the twelve children the database books, 11 shares of
// 8.333,33 and the last 8.333,37 (in euros 11 of 71,23 and the last 71,17),
// each a recurring monthly P&L row. The budget reads them like any other row: one share a
// month, never the whole bill in one month. Every figure is invented.
const RSD = [...Array(11).fill(8333.33), 8333.37]
const EUR = [...Array(11).fill(71.23), 71.17]
const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

const child = (i: number): SourceEntry => ({
  company_id: 'c1',
  project_id: null,
  pl_category: 'Operativni troškovi',
  pl_subcategory: 'Softver',
  department: 'Uprava',
  amount_rsd: RSD[i],
  amount_eur: EUR[i],
  cf_type: 'recurring',
  cf_frequency: 'monthly',
  pl_date: `2027-${String(i + 1).padStart(2, '0')}-${DAYS[i]}`,
})

const CHILDREN = RSD.map((_, i) => child(i))
const KEY = budgetLineKey(CHILDREN[0])
const AHEAD = ['2027-07', '2027-08', '2027-09', '2027-10', '2027-11', '2027-12', '2028-01', '2028-02', '2028-03']

describe('a spread invoice in the budget seed', () => {
  it('seeds one share from a benchmark inside the spread', () => {
    const { byKey, notCarried } = seedFromEntries(CHILDREN, AHEAD, '2027-06')
    expect(AHEAD.map(m => byKey[KEY][m])).toEqual(Array(9).fill(8333.33))
    expect(notCarried).toBe(0)
  })

  it('seeds the euro share from the euro book', () => {
    const { byKey } = seedFromEntries(CHILDREN, AHEAD, '2027-06', 'EUR')
    expect(AHEAD.map(m => byKey[KEY][m])).toEqual(Array(9).fill(71.23))
  })

  it("carries the share past the spread's last month (known effect)", () => {
    const { byKey } = seedFromEntries(CHILDREN, AHEAD, '2027-06')
    expect(byKey[KEY]['2028-01']).toBe(8333.33)
    expect(byKey[KEY]['2028-02']).toBe(8333.33)
    expect(byKey[KEY]['2028-03']).toBe(8333.33)
  })

  it('a benchmark after the spread seeds nothing from it', () => {
    const { byKey } = seedFromEntries(CHILDREN, ['2028-02', '2028-03'], '2028-01')
    expect(byKey[KEY]).toBeUndefined()
  })
})
