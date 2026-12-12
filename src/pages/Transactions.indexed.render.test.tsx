import React from 'react'
import { render, screen, cleanup } from '@testing-library/react'
import Transactions from './Transactions'

/**
 * An indexed invoice on the ledger: FlowBase's port of Mintflow's
 * Transactions.indexed.render.test.tsx (plan 2026-12-12). The Remaining
 * column keeps the booked figure, and beside it the `vezano za EUR` tag and
 * the value today, marked `≈ danas`. A missing rate shows the booked figure
 * and the sentence that says so. Every firm and figure is invented.
 *
 * Built on the harness of `Transactions.dueNow`.
 */

jest.mock('../services/currencyService', () => ({
  ...jest.requireActual('../services/currencyService'),
  getRate: jest.fn(),
}))

const getRate = () => (jest.requireMock('../services/currencyService') as { getRate: jest.Mock }).getRate

/** NBS today, RSD per unit; a currency left out has no rate. */
const nbs = (rsd: Record<string, number>) =>
  getRate().mockImplementation(async (cur: string, date: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'test', isFallback: false }
    if (!(cur in rsd)) throw new Error(`no ${cur}`)
    return { from: cur, to: 'RSD', rate: rsd[cur], rsdRate: rsd[cur], date, source: 'test', isFallback: false }
  })

jest.setTimeout(30000)

jest.mock('../contexts/AuthContext', () => ({
  ...jest.requireActual('../contexts/AuthContext'),
  useAuth: () => ({ user: { id: 'u1' }, canSeePage: () => true }),
}))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'c1', name: 'Gradnja Primer doo', currency: 'RSD', currencies: ['RSD'] }], showPicker: false }),
}))
jest.mock('../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [], loading: false }) }))
jest.mock('../contexts/DataRefreshContext', () => ({ useDataRefresh: () => ({ invalidate: () => {} }) }))

jest.mock('../components/TransactionDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/InvoiceDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BulkImport', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/SefInboxDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BankStatementDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/PayrollImportDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/ReconcilePanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/AutoMatchPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/InvoiceDocumentsDialog', () => ({ __esModule: true, default: () => null }))

jest.mock('../supabase', () => {
  const rowsOf = (table: string): any[] => (global as any).__ledgerDb[table] || []
  const chain = (table: string) => {
    const st = { head: false, from: 0 }
    const result = () => {
      const rows = rowsOf(table)
      if (st.head) return { count: rows.length, data: null, error: null }
      return { data: st.from > 0 ? [] : rows, error: null }
    }
    const c: any = {}
    c.select = (_cols: string, opts?: any) => { if (opts && opts.head) st.head = true; return c }
    c.range = (from: number) => { st.from = from; return c }
    ;['order', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'filter', 'limit', 'ilike', 'or']
      .forEach(m => { c[m] = () => c })
    c.single = () => Promise.resolve({ data: null, error: null })
    c.then = (ok: any, err: any) => Promise.resolve(result()).then(ok, err)
    return c
  }
  return { supabase: { from: (table: string) => chain(table) } }
})

const invoice = (o: Record<string, any>) => ({
  invoice_date: '2001-01-05', type: 'expense', currency: 'RSD', company_name: 'Gradnja Primer doo',
  calculated_status: 'unpaid', document_type: 'invoice', adjustments: 0, paid_amount: 0, advance_deducted: 0,
  plan_instalments: null, spread_months: null, plan_count: null, plan_paid_count: null,
  index_currency: null, index_amount: null, remaining_index: null,
  ...o,
})

let ledger: any[] = []

beforeEach(() => {
  getRate().mockReset()
  ledger = [
    // RSD 117.000 indexed at EUR 1.000, half paid: 500 EUR still owed.
    invoice({
      id: 'x1', invoice_number: 'IX-1', partner_name: 'Dobavljac Jedan',
      amount: 117000, amount_rsd: 117000, remaining_rsd: 58500, calculated_status: 'partial', paid_amount: 58500,
      index_currency: 'EUR', index_amount: 1000, remaining_index: 500,
      due_date: '2001-03-01', due_now: 58500, due_now_rsd: 58500, next_due_date: '2001-03-01', has_plan: false,
    }),
    // Paid: no value today to show.
    invoice({
      id: 'x2', invoice_number: 'IX-2', partner_name: 'Dobavljac Dva',
      amount: 11700, amount_rsd: 11700, remaining_rsd: 0, calculated_status: 'paid', paid_amount: 11700,
      index_currency: 'EUR', index_amount: 100, remaining_index: 0,
      due_date: '2001-03-01', due_now: 0, due_now_rsd: 0, next_due_date: '2001-03-01', has_plan: false,
    }),
    // Plain.
    invoice({
      id: 'i1', invoice_number: 'F-1', partner_name: 'Dobavljac Tri', amount: 5500, amount_rsd: 5500, remaining_rsd: 5500,
      due_date: '2001-03-01', due_now: 5500, due_now_rsd: 5500, next_due_date: '2001-03-01', has_plan: false,
    }),
  ]
})

afterEach(cleanup)

const open = async () => {
  ;(global as any).__ledgerDb = { v_invoice_status: ledger, transactions: [] }
  render(<Transactions />)
  await screen.findByText('F-1')
}

const MISSING = 'Današnji kurs nije dostupan — prikazan je knjiženi iznos.'

describe('faktura vezana za valutu u glavnoj knjizi', () => {
  it('zadržava knjiženi ostatak i pored njega pokazuje oznaku i vrednost danas', async () => {
    nbs({ EUR: 118.25 })
    await open()
    expect(await screen.findByText('≈ danas 59.125,00 RSD')).toBeInTheDocument()
    // Only the open indexed invoice carries the tag.
    expect(screen.getAllByText('vezano za EUR')).toHaveLength(1)
    expect(screen.queryByText(MISSING)).not.toBeInTheDocument()
    // Each currency asked once.
    expect(getRate().mock.calls.map(c => c[0])).toEqual(['EUR'])
  })

  it('bez današnjeg kursa pokazuje knjiženi ostatak i rečenicu o kursu', async () => {
    nbs({})
    await open()
    expect(await screen.findByText(MISSING)).toBeInTheDocument()
    expect(screen.getByText('vezano za EUR')).toBeInTheDocument()
    expect(screen.queryByText(/≈ danas/)).not.toBeInTheDocument()
  })

  it('ne pita kurs kada na strani nema fakture vezane za valutu', async () => {
    ledger = ledger.filter((i: any) => i.id === 'i1')
    nbs({ EUR: 118.25 })
    await open()
    expect(screen.queryByText(/vezano za/)).not.toBeInTheDocument()
    expect(getRate()).not.toHaveBeenCalled()
  })
})
