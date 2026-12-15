import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import Transactions from './Transactions'
import { drawdownHref } from '../services/drawdownAddress'

/**
 * Krediti's „Evidentiraj povlačenje“ lands here, on `/transactions?drawdown=<line>`,
 * and the page opens the new-transaction dialog as a drawdown on that line.
 * Read once, at mount; once used, the line comes off the address (replaced,
 * not pushed), and „Nova transakcija“ opens a plain one. Ported from Mintflow
 * (e189467, bd3da68), with invented names.
 *
 * The dialog is a stub that says what it was opened with: what it does with
 * it is `TransactionDialog.drawdown`'s to pin.
 */

jest.setTimeout(30000)

jest.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' }, canEdit: true, canDelete: true }),
}))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({
    companies: [{ id: 'c1', name: 'Gradnja Primer doo', currency: 'RSD', currencies: ['RSD', 'EUR'] }],
    defaultCompany: { id: 'c1', name: 'Gradnja Primer doo' },
    showPicker: false,
  }),
}))
jest.mock('../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [], loading: false }) }))
jest.mock('../contexts/DataRefreshContext', () => ({ useDataRefresh: () => ({ invalidate: () => {} }) }))

jest.mock('../components/TransactionDialog', () => ({
  __esModule: true,
  default: (p: any) => require('react').createElement('div', { 'data-testid': 'tx-dialog' },
    p.transaction ? 'izmena' : `nova · povlačenje sa ${p.drawdownOn ?? 'ničega'}`,
    require('react').createElement('button', { onClick: p.onClose }, 'zatvori dijalog')),
}))
jest.mock('../components/InvoiceDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BulkImport', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/SefInboxDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BankStatementDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/PayrollImportDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/ReconcilePanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/AutoMatchPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/InvoiceDocumentsDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [] }))

jest.mock('../supabase', () => {
  const chain = () => {
    const st: any = { head: false, from: 0 }
    const result = () => (st.head ? { count: 0, data: null, error: null } : { data: st.from > 0 ? [] : [], error: null })
    const c: any = {}
    c.select = (_cols: string, opts?: any) => { if (opts && opts.head) st.head = true; return c }
    c.range = (from: number) => { st.from = from; return c }
    c.single = () => Promise.resolve({ data: null, error: null })
    c.maybeSingle = () => Promise.resolve({ data: null, error: null })
    ;['eq', 'order', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'filter', 'limit', 'ilike', 'or']
      .forEach(m => { c[m] = () => c })
    c.then = (ok: any, err: any) => Promise.resolve(result()).then(ok, err)
    return c
  }
  return { supabase: { from: () => chain(), rpc: () => Promise.resolve({ data: null, error: null }) } }
})

/** The address as the router now holds it. */
function Where() {
  const { pathname, search } = useLocation()
  return <span data-testid="where">{`${pathname}${search}`}</span>
}

const openAt = async (href: string) => {
  render(
    <MemoryRouter initialEntries={[href]}>
      <Where />
      <Transactions />
    </MemoryRouter>,
  )
  await screen.findByText('Glavna knjiga')
}

afterEach(cleanup)

describe('a drawdown asked for on Krediti', () => {
  it('opens the new-transaction dialog as a drawdown on that line', async () => {
    await openAt(drawdownHref('line-a'))
    expect(screen.getByTestId('tx-dialog').textContent).toContain('nova · povlačenje sa line-a')
  })

  it('takes the line off the address once it is used, so a reload does not open it again', async () => {
    await openAt(`${drawdownHref('line-a')}&tab=passthrough`)
    expect(screen.getByTestId('tx-dialog').textContent).toContain('nova · povlačenje sa line-a')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/transactions?tab=passthrough'))
    expect(screen.getByTestId('tx-dialog').textContent).toContain('nova · povlačenje sa line-a')
  })

  it('opens a plain one from „Nova transakcija“ once that dialog is closed', async () => {
    await openAt(drawdownHref('line-a'))
    fireEvent.click(screen.getByText('zatvori dijalog'))
    await waitFor(() => expect(screen.queryByTestId('tx-dialog')).toBeNull())
    fireEvent.click(screen.getAllByText('💳 Nova transakcija')[0])
    expect(screen.getByTestId('tx-dialog').textContent).toContain('nova · povlačenje sa ničega')
  })

  it('opens no dialog when the address names no line', async () => {
    await openAt('/transactions')
    expect(screen.queryByTestId('tx-dialog')).toBeNull()
  })

  it('opens no dialog when the page is mounted without a router', async () => {
    render(<Transactions />)
    await screen.findByText('Glavna knjiga')
    expect(screen.queryByTestId('tx-dialog')).toBeNull()
  })
})
