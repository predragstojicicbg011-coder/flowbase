import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import BulkImport from './BulkImport'

// ── A payment on a spread bill does not reach its monthly rows ─────────────
//
// A payroll payable's rows are closed with it and each takes a share of the
// payment. A spread bill's rows are the P&L months of one cost: they are never
// paid on their own, so a payment is never linked to them and their status is
// never touched. Every firm, number and figure is invented.

const mockState = {
  tables: {} as Record<string, any[]>,
  log: [] as { kind: string; table: string; payload: any; filters: [string, any][] }[],
  seq: 0,
}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false }
    const matches = (r: any) => st.filters.every(([c, v]: [string, any]) => r[c] === v)
    const settle = () => {
      const all = mockState.tables[table] || []
      if (st.op === 'insert') {
        const made = ([] as any[]).concat(st.payload).map(p => ({ id: `${table}-new-${++mockState.seq}`, ...p }))
        mockState.log.push({ kind: 'insert', table, payload: made, filters: [] })
        mockState.tables[table] = [...all, ...made]
        return { data: st.single ? made[0] : made, error: null }
      }
      if (st.op === 'update') {
        mockState.log.push({ kind: 'update', table, payload: st.payload, filters: st.filters })
        return { data: null, error: null }
      }
      if (st.op === 'delete') return { data: null, error: null }
      const rows = all.filter(matches)
      if (st.single) return { data: rows[0] ?? null, error: null }
      return { data: rows, count: rows.length, error: null }
    }
    const b: any = {}
    for (const m of ['select', 'neq', 'in', 'is', 'gt', 'gte', 'lt', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
    b.eq = (col: string, v: any) => { st.filters.push([col, v]); return b }
    b.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return b }
    b.update = (payload: any) => { st.op = 'update'; st.payload = payload; return b }
    b.delete = () => { st.op = 'delete'; return b }
    b.single = async () => { st.single = true; return settle() }
    b.maybeSingle = b.single
    b.then = (ok: any, bad: any) => Promise.resolve(settle()).then(ok, bad)
    return b
  }
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: async () => ({ data: null, error: null }),
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = { companies: [{ id: 'co', name: 'Izmišljena Firma doo' }], defaultCompany: { id: 'co', name: 'Izmišljena Firma doo' }, showPicker: false, loading: false }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => ({ useSystemCategories: () => ({}) }))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockState.tables.partners }))
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => [] }))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)

const BILL = {
  id: 'inv1', company_id: 'co', partner_id: 'p1', partner_name: 'Primer Dobavljac doo',
  invoice_number: 'F-1', reference_number: '2026-555', invoice_date: '2026-11-01', due_date: '2026-11-15',
  type: 'expense', document_type: 'invoice', calculated_status: 'unpaid', currency: 'RSD',
  amount: 1200, amount_rsd: 1200, amount_eur: 10.24, exchange_rate: 1, eur_rate: 117.2,
  paid_amount: 0, adjustments: 0, advance_used: 0, advance_deducted: 0, remaining_rsd: 1200,
  is_indexed: false, project_id: null, spread_months: 12 as number | null,
}
const ROW = (n: number) => ({
  id: `child-${n}`, parent_invoice_id: 'inv1', amount: 100, amount_rsd: 100, amount_eur: 0.85,
  currency: 'RSD', advance_deducted: 0,
})

beforeEach(() => {
  mockState.log.length = 0
  mockState.seq = 0
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  mockState.tables = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    partners: [{ id: 'p1', name: 'Primer Dobavljac doo' }],
    partner_accounts: [],
    pl_categories: [], pl_subcategories: [], dept_subcategories: [], expense_descriptions: [], departments: [],
    v_invoice_status: [BILL],
    invoices: [BILL, ROW(1), ROW(2)],
    transactions: [], invoice_transaction_links: [], pl_splits: [], passthrough: [], import_logs: [],
    credits: [], credit_installments: [],
  }
})

const line = (cols: Record<number, string>) => Array.from({ length: 18 }, (_, i) => cols[i] ?? '').join('#')
const statementOf = (amount: string) => [
  'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje',
  line({ 1: '03.11.2026', 2: '41', 3: 'RSD', 5: amount, 11: 'Primer Dobavljac doo', 12: 'Placanje', 15: '2026-555' }),
].join('\n')

const importAndPost = async (statement = statementOf('1.200,00')) => {
  render(<BulkImport onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Izmišljena Banka RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
  const file = new File([statement], 'izvod.txt', { type: 'text/plain' })
  ;(file as any).arrayBuffer = async () => new TextEncoder().encode(statement).buffer
  // eslint-disable-next-line testing-library/no-node-access
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByText(/Spremno stavki: \d/)
  fireEvent.click(screen.getByText('🔎 Prepoznaj i pregledaj'))
  await screen.findByText('✓ Faktura F-1 · poziv na broj')
  fireEvent.click(screen.getByText('✓ Prihvati sve'))
  // eslint-disable-next-line testing-library/no-node-access
  await waitFor(() => expect(screen.getByText('Prihvaćeno').previousSibling?.textContent).toBe('1'))
  fireEvent.click(screen.getByText('Proknjiži (1)'))
  await screen.findByText('Uvoz je završen.')
}

const linkRows = () => mockState.log.filter(l => l.kind === 'insert' && l.table === 'invoice_transaction_links').flatMap(l => l.payload)
const invoiceUpdates = (id: string) => mockState.log.filter(l => l.kind === 'update' && l.table === 'invoices'
  && l.filters.some(([c, v]) => c === 'id' && v === id))

describe('a payment on a spread bill', () => {
  it('links the bill only, never its monthly rows, and touches no row\'s status', async () => {
    await importAndPost()
    expect(linkRows().map(r => r.invoice_id)).toEqual(['inv1'])
    expect(invoiceUpdates('child-1')).toEqual([])
    expect(invoiceUpdates('child-2')).toEqual([])
    expect(invoiceUpdates('inv1')).toHaveLength(1)
  })

  it('still closes a payroll payable\'s rows when the payable is paid', async () => {
    const payable = { ...BILL, spread_months: null, note: 'Obaveza za zarade [knjiženje p-1]' }
    mockState.tables.invoices = [payable, ROW(1), ROW(2)]
    mockState.tables.v_invoice_status = [payable]
    await importAndPost()
    for (const id of ['child-1', 'child-2']) {
      const u = invoiceUpdates(id)
      expect(u).toHaveLength(1)
      expect(u[0].payload.status).toBe('paid')
    }
  })

  it('links no monthly row a share of a partial payment either', async () => {
    mockState.tables.v_invoice_status = [{ ...BILL }]
    await importAndPost(statementOf('600,00'))
    expect(linkRows().map(r => r.invoice_id)).toEqual(['inv1'])
    expect(invoiceUpdates('child-1')).toEqual([])
  })
})
