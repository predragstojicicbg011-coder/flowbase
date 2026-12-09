import React from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import Transactions from './Transactions'

/**
 * Edit on the General Ledger opens the entry dialog on the table the row lives
 * in, a pass-through as much as a transaction: the separate pass-through dialog
 * is gone (Mintflow 114b8b5). The row is read fresh by id; one gone since the
 * list was read is said, not opened empty. Every firm is invented.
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

// The dialog says which table it was opened on and which row it was handed.
jest.mock('../components/TransactionDialog', () => ({
  __esModule: true,
  default: (p: any) => require('react').createElement(
    'div', { 'data-testid': 'transaction-dialog', 'data-source': p.sourceTable }, p.transaction?.note ?? '(nova)'),
}))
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
  /** What a fresh read by id answers; the list read answers `__ledgerDb`. */
  const freshOf = (table: string): any[] => ((global as any).__freshDb || (global as any).__ledgerDb)[table] || []
  const chain = (table: string) => {
    const st: { head: boolean; from: number; id: string | null } = { head: false, from: 0, id: null }
    const result = () => {
      const rows = rowsOf(table)
      if (st.head) return { count: rows.length, data: null, error: null }
      return { data: st.from > 0 ? [] : rows, error: null }
    }
    const c: any = {}
    c.select = (_cols: string, opts?: any) => { if (opts && opts.head) st.head = true; return c }
    c.range = (from: number) => { st.from = from; return c }
    c.eq = (col: string, v: any) => { if (col === 'id') st.id = v; return c }
    ;['order', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'filter', 'limit', 'ilike', 'or']
      .forEach(m => { c[m] = () => c })
    const one = () => Promise.resolve({ data: freshOf(table).find(r => r.id === st.id) ?? null, error: null })
    c.single = one
    c.maybeSingle = one
    c.then = (ok: any, err: any) => Promise.resolve(result()).then(ok, err)
    return c
  }
  return { supabase: { from: (table: string) => chain(table) } }
})

const entry = {
  id: 'pt-1', note: 'PROLAZ ZA PARTNERA', partners: { name: 'Partner Primer doo' }, partner_id: 'p1',
  transaction_date: '2026-11-12', period_month: '2026-11', direction: 'out', status: 'unpaired',
  companies: { name: 'Gradnja Primer doo' }, banks: { name: 'Banka Primer' },
  amount: 1000, currency: 'RSD', amount_rsd: 1000, amount_eur: 8.53,
}

const tx = {
  id: 't-1', note: 'KANCELARIJSKI MATERIJAL', partners: { name: 'Dobavljač Primer doo' }, partner_id: 'p2',
  transaction_date: '2026-11-12', type: 'direct', tx_subtype: 'expense', pl_impact: true, pl_category: 'Kancelarija',
  companies: { name: 'Gradnja Primer doo' }, banks: { name: 'Banka Primer' },
  amount: 500, currency: 'RSD', amount_rsd: 500, amount_eur: 4.27,
}

const openTab = async (tab: RegExp, note: string) => {
  ;(global as any).__ledgerDb = { transactions: [tx], passthrough: [entry], v_invoice_status: [] }
  render(<Transactions />)
  fireEvent.click(await screen.findByText(tab, { selector: 'button, button *' }))
  await screen.findByText(note)
}

const editOn = (note: string) => {
  const tr = screen.getByText(note).closest('tr') as HTMLElement
  fireEvent.click(within(tr).getByText('···'))
  fireEvent.click(within(tr).getByText('✏️ Izmeni'))
}

afterEach(() => { delete (global as any).__freshDb })

describe('Edit in the General Ledger', () => {
  it('opens a pass-through in the entry dialog, on the pass-through table', async () => {
    await openTab(/Prolazne stavke/, entry.note)
    editOn(entry.note)

    const dialog = await screen.findByTestId('transaction-dialog')
    expect(dialog).toHaveAttribute('data-source', 'passthrough')
    expect(dialog).toHaveTextContent(entry.note)
  })

  it('opens a transaction in the entry dialog, on the transactions table', async () => {
    await openTab(/Transakcije/, tx.note)
    editOn(tx.note)

    expect(await screen.findByTestId('transaction-dialog')).toHaveAttribute('data-source', 'transactions')
  })

  it('says so when the row is gone since the list was read, and opens nothing', async () => {
    ;(global as any).__freshDb = { transactions: [tx], passthrough: [] }
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    await openTab(/Prolazne stavke/, entry.note)
    editOn(entry.note)

    await screen.findByText(entry.note)
    await new Promise(r => setTimeout(r, 0))
    expect(alert).toHaveBeenCalledWith('Stavka nije mogla da se otvori: više ne postoji.')
    expect(screen.queryByTestId('transaction-dialog')).toBeNull()
    alert.mockRestore()
  })
})
