import React from 'react'
import { render, screen } from '@testing-library/react'
import CashFlow from './CashFlow'

/**
 * The cash-flow page says when an open bill indexed to a currency is dated at
 * its booked figure because today's rate is missing (loadCashTimeline's
 * `indexedNote`, plan 2026-12-12), and says nothing when it is not. Built on
 * the harness of `CashFlow.transactionList`. Every firm here is invented.
 */

jest.setTimeout(30000)

jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'c1', name: 'Gradnja Primer doo', currency: 'RSD', currencies: ['RSD'] }], showPicker: false }),
}))
jest.mock('../contexts/SystemCategoriesContext', () => ({
  useSystemCategories: () => ({ map: {}, loading: false, error: null, refresh: () => Promise.resolve() }),
}))
// The twelve-month line, loaded with what `mockNote` says of indexed bills.
let mockNote: string | null = null
jest.mock('../services/loadCashTimeline', () => ({
  loadCashTimeline: () => Promise.resolve({
    timeline: { position: { amount: 0, asOf: '2026-11-01' }, problems: [] },
    dated: {}, datedIn: {}, months: [], indexedNote: mockNote,
  }),
}))
jest.mock('../components/CashFlowTimeline', () => () => <div>linija</div>)
// The account balances have their own tests (AccountBalancesPanel.render.test.tsx).
jest.mock('../components/AccountBalancesPanel', () => () => null)

jest.mock('../supabase', () => {
  const chain = (table: string) => {
    const c: any = {}
    c.select = () => c
    ;['order', 'eq', 'gte', 'lte', 'or', 'neq', 'in'].forEach(m => { c[m] = () => c })
    c.then = (ok: any, err: any) => Promise.resolve({ data: (global as any).__cashDb[table] || [], error: null }).then(ok, err)
    return c
  }
  return { supabase: { from: (table: string) => chain(table) } }
})

// The page opens on the current month, so the clock is pinned: the test does not
// depend on the day it runs.
const FIXED_NOW = Date.UTC(2026, 10, 18, 12, 0, 0)
const RealDate = Date
class FixedDate extends RealDate {
  constructor(...args: any[]) {
    if (args.length === 0) super(FIXED_NOW)
    else super(...(args as [any]))
  }
  static now() { return FIXED_NOW }
}
beforeAll(() => { ;(global as any).Date = FixedDate })
afterAll(() => { ;(global as any).Date = RealDate })

const MISSING = 'Današnji kurs nije dostupan — prikazan je knjiženi iznos.'

const openPage = async () => {
  ;(global as any).__cashDb = { banks: [], transactions: [] }
  render(<CashFlow />)
  await screen.findByText('linija')
}

describe('novčani tok i faktura vezana za valutu', () => {
  it('kaže kada je faktura vezana za valutu datirana po knjiženom iznosu', async () => {
    mockNote = MISSING
    await openPage()
    expect(screen.getByText(MISSING)).toBeInTheDocument()
  })

  it('ne kaže ništa kada kurs postoji', async () => {
    mockNote = null
    await openPage()
    expect(screen.queryByText(MISSING)).not.toBeInTheDocument()
  })
})
