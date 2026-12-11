import React from 'react'
import { render, screen, within, waitFor, fireEvent, cleanup } from '@testing-library/react'
import Transactions from './Transactions'

/**
 * Dupliraj, in the invoice row menu: the original read in full, its split
 * lines beside it, opened in the REAL invoice dialog as a new invoice dated
 * today, with today's NBS rates. Saving inserts; the original is never
 * written. Every firm is invented.
 *
 * The mock setup is `Transactions.refund.render.test.tsx`'s, with the invoice
 * dialog left real and the writes it makes recorded.
 */

jest.setTimeout(30000)

jest.mock('../contexts/AuthContext', () => ({
  ...jest.requireActual('../contexts/AuthContext'),
  useAuth: () => ({ user: { id: 'u1' }, canSeePage: () => true, canEdit: true }),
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

jest.mock('../components/TransactionDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BulkImport', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/SefInboxDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BankStatementDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/PayrollImportDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/ReconcilePanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/AutoMatchPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/InvoiceDocumentsDialog', () => ({ __esModule: true, default: () => null }))
// Inside the real invoice dialog: the split editor shows the lines it is given.
jest.mock('../components/SplitEditor', () => (props: any) => <div>{`Podela: ${props.lines.length}`}</div>)
jest.mock('../components/ProjectSelect', () => () => null)
jest.mock('../components/PartnerDialog', () => () => null)
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [{ id: 'p1', name: 'Lipa Primer doo' }] }))
jest.mock('../services/quickFillStore', () => ({ fetchScripts: async () => [], saveScript: async () => ({}), whyNotSavable: () => null }))

jest.mock('../supabase', () => {
  const db: any = { invoices: [], full: {}, lists: {}, inserts: [], updates: [], newId: 'new-inv-1' }
  const rowsOf = (table: string) => {
    if (table === 'v_invoice_status') return db.invoices
    return db.lists[table] ?? []
  }
  const chain = (table: string) => {
    const st: any = { head: false, one: false, from: 0, eqs: [] as [string, unknown][] }
    const result = () => {
      if (st.one) {
        if (table === 'invoices') {
          const id = st.eqs.find(([col]: [string]) => col === 'id')?.[1]
          return { data: db.full[id as string] ?? null, error: null }
        }
        return { data: null, error: null }
      }
      const rows = rowsOf(table)
      if (st.head) return { count: rows.length, data: null, error: null }
      return { data: st.from > 0 ? [] : rows, error: null }
    }
    const c: any = {}
    c.select = (_cols: string, opts?: any) => { if (opts && opts.head) st.head = true; return c }
    c.range = (from: number) => { st.from = from; return c }
    c.eq = (col: string, val: unknown) => { st.eqs.push([col, val]); return c }
    c.single = () => { st.one = true; return Promise.resolve(result()) }
    c.maybeSingle = () => Promise.resolve({ data: null, error: null })
    ;['order', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'filter', 'limit', 'ilike', 'or']
      .forEach(m => { c[m] = () => c })
    c.insert = (payload: any) => {
      db.inserts.push({ table, payload })
      const ins: any = {
        select: () => ({ single: () => Promise.resolve({ data: { id: db.newId, ...payload }, error: null }) }),
        then: (ok: any, err: any) => Promise.resolve({ data: null, error: null }).then(ok, err),
      }
      return ins
    }
    // An update answers with the row it changed, as `.select('id')` does; the
    // filters it was narrowed by are recorded with it.
    c.update = (payload: any) => {
      const rec = { table, payload, eqs: [] as [string, unknown][] }
      db.updates.push(rec)
      const u: any = {
        eq: (col: string, val: unknown) => { rec.eqs.push([col, val]); return u },
        in: () => u,
        select: () => u,
        then: (ok: any, err: any) => Promise.resolve({ data: [{ id: 'updated' }], error: null }).then(ok, err),
      }
      return u
    }
    c.upsert = () => c
    c.delete = () => {
      const d: any = { eq: () => d, in: () => d, then: (ok: any, err: any) => Promise.resolve({ data: null, error: null }).then(ok, err) }
      return d
    }
    c.then = (ok: any, err: any) => Promise.resolve(result()).then(ok, err)
    return c
  }
  return {
    supabase: {
      from: (table: string) => chain(table),
      rpc: () => Promise.resolve({ data: null, error: null }),
    },
    __db: db,
  }
})

jest.mock('../services/saveSplits', () => ({
  loadSplits: jest.fn(),
  saveSplits: jest.fn(),
}))

jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: jest.fn(),
}))

const db = () => (jest.requireMock('../supabase') as any).__db
const splits = () => jest.requireMock('../services/saveSplits') as { loadSplits: jest.Mock; saveSplits: jest.Mock }
const getBookRates = () => (jest.requireMock('../services/bookAmounts') as { getBookRates: jest.Mock }).getBookRates

/**
 * The clock: today is 15 March 2027, at noon, so local and UTC agree. Only the
 * date is fixed, as `Dashboard.render.test.tsx` fixes it; fake timers would
 * also hold back the page's own timers.
 */
const FIXED_NOW = Date.UTC(2027, 2, 15, 12, 0, 0)
const TODAY = '2027-03-15'
const RealDate = Date
class FixedDate extends RealDate {
  constructor(...args: any[]) {
    if (args.length === 0) super(FIXED_NOW)
    else super(...(args as [any]))
  }
  static now() { return FIXED_NOW }
}

/** A row of the ledger, as `v_invoice_status` gives it. */
function listed(id: string, number: string, over: Record<string, unknown> = {}) {
  return {
    id, partner_id: 'p1', partner_name: 'Lipa Primer doo', company_id: 'c1',
    invoice_date: '2026-11-11', due_date: '2026-11-26', invoice_number: number, type: 'expense',
    pl_category: 'Materijal', company_name: 'Gradnja Primer doo', amount: 1000, currency: 'RSD',
    amount_rsd: 1000, amount_eur: 8.54, remaining_rsd: 1000, remaining_eur: 8.54,
    paid_amount: 0, calculated_status: 'unpaid', document_type: 'invoice', adjustments: 0, note: null,
    ...over,
  }
}

/** The same invoice read in full from `invoices`, as Izmeni and Dupliraj read it. */
function full(id: string, number: string, over: Record<string, unknown> = {}) {
  return {
    id, company_id: 'c1', partner_id: 'p1', invoice_number: number, reference_number: number,
    invoice_date: '2026-11-11', due_date: '2026-11-26', type: 'expense', document_type: 'invoice',
    currency: 'RSD', exchange_rate: 1, eur_rate: 117.1, amount: 1000, amount_rsd: 1000, amount_eur: 8.54,
    pl_impact: true, pl_category: 'Materijal', department: 'Uprava', note: null,
    status: 'unpaid', deleted_at: null,
    companies: { name: 'Gradnja Primer doo', currencies: ['RSD', 'EUR'] },
    partners: { name: 'Lipa Primer doo' },
    ...over,
  }
}

const splitRow = (amount: number, sort_order: number) => ({
  id: `split-${sort_order}`, source: 'invoice', source_id: 'i1',
  amount, amount_rsd: amount, amount_eur: 0, pl_category: 'Materijal', pl_subcategory: null,
  department: 'Uprava', project_id: null, cf_type: null, note: null, sort_order,
})

beforeEach(() => {
  ;(global as any).Date = FixedDate
  const d = db()
  d.invoices = []
  d.full = {}
  d.inserts.length = 0
  d.updates.length = 0
  d.lists = {
    pl_categories: [{ id: 'cat1', name: 'Materijal', type: 'expense', sort_order: 1 }],
    departments: [{ id: 'd1', name: 'Uprava', sort_order: 1 }],
  }
  // CRA resets every mock before each test, implementations included.
  splits().loadSplits.mockResolvedValue([])
  splits().saveSplits.mockImplementation(async (_c: any, _s: string, _id: string, _p: any, lines: any[]) =>
    ({ ok: true, lines: lines.length, message: '' }))
  getBookRates().mockResolvedValue({ date: TODAY, eurRate: 117.2, usdRate: 100.5, source: 'NBS' })
})

afterEach(() => {
  cleanup()
  ;(global as any).Date = RealDate
})

const open = async () => {
  render(<Transactions />)
  await screen.findByText('Glavna knjiga')
}

/** Opens the row menu of the invoice with this number; returns its row. */
const menuOf = async (number: string) => {
  const name = new RegExp(number.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))
  const tr = await screen.findByRole('row', { name })
  fireEvent.click(within(tr).getByText('···'))
  return tr
}

const next = () => fireEvent.click(screen.getByText('Dalje'))

describe('Dupliraj in the invoice row menu', () => {
  it('offers Dupliraj on a plain invoice and opens a new invoice dated today', async () => {
    db().invoices = [listed('i1', 'LP-118/26')]
    db().full = { i1: full('i1', 'LP-118/26') }
    await open()
    const row = await menuOf('LP-118/26')
    fireEvent.click(within(row).getByText('📋 Dupliraj'))

    // The title the "Nova faktura" button opens, never "Izmena fakture".
    expect(await screen.findByText('Nova faktura', { selector: 'div' })).toBeInTheDocument()
    expect(screen.queryByText('Izmena fakture')).toBeNull()
    await screen.findAllByText(/Korak 1 od 4/)

    expect((screen.getByPlaceholderText('npr. F-001/2026') as HTMLInputElement).value).toBe('')
    // The invoice date is today's; the due date keeps the original's 15 days.
    expect(screen.getByDisplayValue(TODAY)).toBeInTheDocument()
    expect(screen.getByDisplayValue('2027-03-30')).toBeInTheDocument()
    // The original's split lines are read by its id, for the draft that has
    // none, and a failed read is told rather than read as "no split".
    expect(splits().loadSplits).toHaveBeenCalledWith(expect.anything(), 'invoice', 'i1', { strict: true })
    // Today's NBS rates, for today's date.
    await waitFor(() => expect(getBookRates()).toHaveBeenCalledWith(TODAY))
  })

  it('does not offer Dupliraj on a credit note or a payroll invoice', async () => {
    db().invoices = [
      listed('i2', 'KO-7/26', { document_type: 'credit_note', amount: -40, amount_rsd: -40 }),
      listed('i3', 'ZR-2026-11', { note: 'Zarade 2026-11 — Neto zarada — Ana Primer [knjiženje pp1]' }),
    ]
    await open()

    const credit = await menuOf('KO-7/26')
    expect(within(credit).getByText('✏️ Izmeni')).toBeInTheDocument()
    expect(within(credit).queryByText('📋 Dupliraj')).toBeNull()

    const payroll = await menuOf('ZR-2026-11')
    expect(within(payroll).getByText('✏️ Izmeni')).toBeInTheDocument()
    expect(within(payroll).queryByText('📋 Dupliraj')).toBeNull()
  })

  // The list may be older than the row: the full read is checked again.
  it('refuses a payroll invoice the list could not tell, on the full row, and opens nothing', async () => {
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    db().invoices = [listed('i3', 'ZR-2026-11')]
    db().full = { i3: full('i3', 'ZR-2026-11', { note: 'Zarade 2026-11 — Neto zarada — Ana Primer [knjiženje pp1]' }) }
    await open()
    const row = await menuOf('ZR-2026-11')
    fireEvent.click(within(row).getByText('📋 Dupliraj'))

    await waitFor(() => expect(alert).toHaveBeenCalledWith(
      'Fakture za plate se ne dupliraju. Proknjiži sledeći obračun plata.'))
    expect(screen.queryByText(/Korak 1 od 4/)).toBeNull()
    expect(splits().loadSplits).not.toHaveBeenCalled()
    alert.mockRestore()
  })

  // Opened without its lines, the copy would book the whole bill in its
  // biggest line's category, and nothing would say the split was lost.
  it('opens nothing when the split lines cannot be read, and says so', async () => {
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    db().invoices = [listed('i1', 'LP-118/26')]
    db().full = { i1: full('i1', 'LP-118/26') }
    splits().loadSplits.mockRejectedValue(new Error('network down'))
    await open()
    const row = await menuOf('LP-118/26')
    fireEvent.click(within(row).getByText('📋 Dupliraj'))

    await waitFor(() => expect(alert).toHaveBeenCalledWith('Nije uspelo čitanje stavki podele ove fakture. Pokušaj ponovo.'))
    expect(screen.queryByText('Nova faktura', { selector: 'div' })).toBeNull()
    expect(screen.queryByText(/Korak 1 od 4/)).toBeNull()
    alert.mockRestore()
  })

  it('saving the duplicate inserts and leaves the original alone', async () => {
    db().invoices = [listed('i1', 'LP-118/26')]
    db().full = { i1: full('i1', 'LP-118/26') }
    splits().loadSplits.mockResolvedValue([splitRow(600, 0), splitRow(400, 1)])
    await open()
    const row = await menuOf('LP-118/26')
    fireEvent.click(within(row).getByText('📋 Dupliraj'))
    await screen.findAllByText(/Korak 1 od 4/)
    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByPlaceholderText('npr. F-001/2026'), { target: { value: 'LP-131/27' } })

    next(); next()
    await screen.findAllByText(/Korak 3 od 4/)
    expect(await screen.findByText('Podela: 2')).toBeInTheDocument()
    next()
    await screen.findAllByText(/Korak 4 od 4/)
    fireEvent.click(screen.getByText('Proknjiži fakturu'))

    await waitFor(() => expect(db().inserts.filter((i: any) => i.table === 'invoices')).toHaveLength(1))
    const inserted = db().inserts.find((i: any) => i.table === 'invoices').payload
    expect(inserted).toMatchObject({
      invoice_number: 'LP-131/27', invoice_date: TODAY, due_date: '2027-03-30', amount: 1000, eur_rate: 117.2,
    })
    expect(db().updates.filter((u: any) => u.eqs.some(([col, val]: [string, unknown]) => col === 'id' && val === 'i1')))
      .toHaveLength(0)

    await waitFor(() => expect(splits().saveSplits).toHaveBeenCalledTimes(1))
    const [, source, id, , lines] = splits().saveSplits.mock.calls[0]
    expect(source).toBe('invoice')
    expect(id).toBe('new-inv-1')
    expect(lines).toHaveLength(2)
  })
})
