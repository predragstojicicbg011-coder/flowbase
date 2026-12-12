import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import InvoiceDialog from './InvoiceDialog'

// An invoice indexed to a currency is not linked to a direct transaction in
// the dialog's link step (plan 2026-12-12): that step leaves the P&L on the
// transaction, which already holds what was paid, so the currency difference
// would be counted twice. The dialog says why and how to settle it instead
// (reconcile from Transactions), and the save writes nothing. FlowBase's port
// of Mintflow's InvoiceDialog.indexedLink.render.test.tsx; the harness is the
// spread test's. Every name and figure is invented.

const mockState = {
  calls: [] as { op: string; name: string; payload: any }[],
  tables: {} as Record<string, any[]>,
  rpcErrors: {} as Record<string, string>,
  newId: 'new-inv-1',
}

function mockQuery(name: string) {
  const result = () => ({ data: mockState.tables[name] ?? [], error: null })
  const q: any = {}
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'gt', 'gte', 'lte', 'order', 'range', 'limit', 'not', 'or']) q[m] = () => q
  q.insert = (payload: any) => {
    mockState.calls.push({ op: 'insert', name, payload })
    const ins: any = {}
    ins.select = () => ins
    ins.single = async () => ({ data: { id: mockState.newId, ...payload }, error: null })
    return ins
  }
  q.upsert = (payload: any) => {
    mockState.calls.push({ op: 'upsert', name, payload })
    return Promise.resolve({ data: null, error: null })
  }
  q.update = (payload: any) => {
    mockState.calls.push({ op: 'update', name, payload })
    const u: any = {}
    for (const m of ['eq', 'in', 'select']) u[m] = () => u
    u.then = (ok: any, bad: any) => Promise.resolve({ data: [{ id: 'updated' }], error: null }).then(ok, bad)
    return u
  }
  q.delete = () => {
    mockState.calls.push({ op: 'delete', name, payload: null })
    return q
  }
  q.maybeSingle = async () => { const r = result(); return { data: r.data[0] ?? null, error: null } }
  q.single = q.maybeSingle
  q.then = (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad)
  return q
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (t: string) => mockQuery(t),
    rpc: (name: string, args: any) => {
      mockState.calls.push({ op: 'rpc', name, payload: args })
      const message = mockState.rpcErrors[name]
      return Promise.resolve({ data: null, error: message ? { message } : null })
    },
  },
}))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'co1', name: 'Izmišljena Firma doo', currencies: ['RSD', 'EUR'] }], defaultCompany: { id: 'co1', name: 'Izmišljena Firma doo' }, showPicker: false }),
}))
jest.mock('../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [] }) }))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [{ id: 'p1', name: 'Primer Dobavljac doo' }] }))
jest.mock('../services/quickFillStore', () => ({ fetchScripts: async () => [], saveScript: async () => ({}), whyNotSavable: () => null }))
jest.mock('../services/saveSplits', () => ({
  loadSplits: jest.fn(),
  saveSplits: jest.fn(),
}))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'NBS' }),
}))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)


const splits = () => jest.requireMock('../services/saveSplits') as { loadSplits: jest.Mock; saveSplits: jest.Mock }

const payment = {
  id: 't1', type: 'direct', tx_subtype: 'expense', transaction_date: '2026-03-04', is_advance: false,
  amount: 11800, amount_rsd: 11800, amount_eur: 100, currency: 'RSD', exchange_rate: 1, eur_rate: 118,
  pl_category: 'Softver', department: 'Uprava',
  banks: { id: 'b1', name: 'Izmišljena Banka' }, partners: { id: 'p1', name: 'Primer Dobavljac doo' },
}

const draft = (over: Record<string, unknown> = {}): Record<string, any> => ({
  company_id: 'co1', partner_id: 'p1', partners: { name: 'Primer Dobavljac doo' }, invoice_number: 'IX-71',
  invoice_date: '2026-03-01', due_date: null, type: 'expense', document_type: 'invoice',
  currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, amount: 11700, amount_rsd: 11700, amount_eur: 99.83,
  pl_impact: true, pl_category: 'Softver', department: 'Uprava',
  is_indexed: true, index_currency: 'EUR', index_amount: 100,
  ...over,
})

beforeEach(() => {
  mockState.calls = []
  mockState.rpcErrors = {}
  mockState.newId = 'new-inv-1'
  mockState.tables = {
    pl_categories: [{ id: 'cat1', name: 'Softver', type: 'expense', sort_order: 1 }],
    pl_subcategories: [],
    departments: [{ id: 'd1', name: 'Uprava', sort_order: 1 }],
    partner_accounts: [],
    transactions: [payment],
  }
  splits().loadSplits.mockResolvedValue([])
  splits().saveSplits.mockResolvedValue({ ok: true, lines: 0, message: '' })
})

const next = () => fireEvent.click(screen.getByText('Dalje'))
const post = () => fireEvent.click(screen.getByText(/Proknjiži fakturu|Sačuvaj izmene/))
const pickPayment = async () => fireEvent.click((await screen.findAllByText(/^2026-03-04/))[0])
const writes = () => mockState.calls

const REFUSAL = /IX-71 je vezana za EUR: povezana ovde, P&L ostaje na transakciji, koja već sadrži ono što je plaćeno/

describe('an indexed invoice linked to a direct transaction', () => {
  it('says why it cannot be linked here, and how to settle it instead', async () => {
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} />)
    await pickPayment()
    expect(await screen.findByText(REFUSAL)).toBeTruthy()
  })

  it('is refused on save, and nothing is written', async () => {
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} />)
    await pickPayment()
    await screen.findByText(REFUSAL)
    next(); next(); next()
    await screen.findAllByText(/Korak 4 od 4/)
    post()
    await waitFor(() => expect(screen.getAllByText(REFUSAL).length).toBeGreaterThan(0))
    await new Promise(r => setTimeout(r, 50))
    expect(writes()).toHaveLength(0)
  })

  it('an indexed proforma carries no P&L of its own: it links as before', async () => {
    render(<InvoiceDialog onClose={() => {}} invoice={draft({ document_type: 'proforma' })} />)
    await pickPayment()
    expect(await screen.findByText(/Izabrano: 1 transakcija/)).toBeTruthy()
    expect(screen.queryByText(REFUSAL)).toBeNull()
  })

  it('the same invoice, not indexed, links as before', async () => {
    render(<InvoiceDialog onClose={() => {}} invoice={draft({ is_indexed: false, index_currency: null, index_amount: null })} />)
    await pickPayment()
    next(); next(); next()
    await screen.findAllByText(/Korak 4 od 4/)
    post()
    await waitFor(() => expect(mockState.calls.filter(c => c.name === 'invoice_transaction_links' && c.op === 'upsert')).toHaveLength(1))
    expect(screen.queryByText(REFUSAL)).toBeNull()
  })
})
