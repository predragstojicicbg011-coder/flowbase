import React from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import Transactions from './Transactions'
import { fmtMoney } from '../utils/formatters'

/**
 * The ledger's summary counts an invoice overdue by the next instalment due,
 * not by the bill's own due date (`v_invoice_status.next_due_date`,
 * 20261212110000), and a planned bill's row shows that next date and its
 * badges. The dates are far from any real today, so the test does not depend
 * on the clock. Every firm and figure is invented.
 *
 * Built on the harness of `Transactions.refund`.
 */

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
  calculated_status: 'unpaid', document_type: 'invoice', adjustments: 0, paid_amount: 0,
  plan_instalments: null, spread_months: null, plan_count: null, plan_paid_count: null,
  ...o,
})

const open = async () => {
  ;(global as any).__ledgerDb = {
    v_invoice_status: [
      // Two plans with an instalment past due, though the bill's own due date
      // is far ahead.
      invoice({
        id: 'p1', invoice_number: 'PL-1', partner_name: 'Kamen Primer doo', amount: 120000, amount_rsd: 120000, remaining_rsd: 120000,
        due_date: '2999-12-15', due_now: 10000, due_now_rsd: 10000, due_now_eur: 85.47, next_due_date: '2001-02-15',
        has_plan: true, plan_count: 12, plan_paid_count: 0,
      }),
      invoice({
        id: 'p2', invoice_number: 'PL-2', partner_name: 'Drvo Primer doo', amount: 60000, amount_rsd: 60000, remaining_rsd: 60000,
        due_date: '2999-12-15', due_now: 5000, due_now_rsd: 5000, due_now_eur: 42.74, next_due_date: '2001-03-15',
        has_plan: true, plan_count: 12, plan_paid_count: 0, spread_months: 12,
      }),
      // A plan with nothing due now, though the bill's own due date is past.
      invoice({
        id: 'p3', invoice_number: 'PL-3', partner_name: 'Staklo Primer doo', amount: 90000, amount_rsd: 90000, remaining_rsd: 90000,
        due_date: '2001-01-15', due_now: 0, due_now_rsd: 0, due_now_eur: 0, next_due_date: '2999-04-15',
        has_plan: true, plan_count: 12, plan_paid_count: 3,
      }),
      // A plain bill, past due.
      invoice({
        id: 'i1', invoice_number: 'F-1', partner_name: 'Beton Primer doo', amount: 5500, amount_rsd: 5500, remaining_rsd: 5500,
        due_date: '2001-03-01', due_now: 5500, due_now_rsd: 5500, due_now_eur: 47.01, next_due_date: '2001-03-01', has_plan: false,
      }),
    ],
    transactions: [],
  }
  render(<Transactions />)
  await screen.findByText('PL-1')
}

const summaryCard = (label: string) => screen.getByText(label).parentElement as HTMLElement

describe('what is due on the ledger', () => {
  it('counts the overdue card by the next instalment due', async () => {
    await open()
    const card = summaryCard('U kašnjenju')
    await waitFor(() => expect(within(card).getByText('3')).toBeInTheDocument())
    expect(within(card).getByText('Fakture posle datuma dospeća')).toBeInTheDocument()
  })

  it('counts open invoices by what is due now', async () => {
    await open()
    const card = summaryCard('Otvorene fakture')
    await waitFor(() => expect(within(card).getByText('3 neplaćene fakture')).toBeInTheDocument())
    expect(within(card).getByText(fmtMoney(20500, 'RSD', 0))).toBeInTheDocument()
  })

  it('shows a planned bill its next instalment as its due date, marked overdue when past', async () => {
    await open()
    expect(screen.getByText('2001-02-15 ⚠️')).toBeInTheDocument()
    expect(screen.getByText('2001-03-01 ⚠️')).toBeInTheDocument()
    // Nothing due now: not marked, and its next date shown.
    expect(screen.getByText('2999-04-15')).toBeInTheDocument()
    expect(screen.queryByText('2001-01-15 ⚠️')).not.toBeInTheDocument()
  })

  it('marks a spread or planned bill beside its number', async () => {
    await open()
    const row = (n: string) => screen.getByText(n).closest('tr') as HTMLElement
    expect(within(row('PL-1')).getByText('0/12 plaćeno')).toBeInTheDocument()
    expect(within(row('PL-2')).getByText('12 mes.')).toBeInTheDocument()
    expect(within(row('PL-3')).getByText('3/12 plaćeno')).toBeInTheDocument()
    expect(within(row('F-1')).queryByText(/^\d+\/\d+ plaćeno$|^\d+ mes\.$/)).not.toBeInTheDocument()
  })
})
