import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import BankStatementDialog from './BankStatementDialog'
import { fmtMoney } from '../utils/formatters'

// ── The opened statement closes a SEF invoice from before books start ──────
//
// After the regular open invoices, in amber and labelled „pre 01.11.2026“,
// the partner's SEF invoices from before books start (the archive and the
// ignored inbox rows, pre_books_candidates). Choosing one: on save it is
// booked first (book_pre_books_invoice), then the payment is linked to the
// new invoice by the existing code. Driven through the real dialog over a
// mocked database. Every firm, number and figure is invented.

const mockState = {
  tables: {} as Record<string, any[]>,
  /** Every write and rpc, in order. */
  log: [] as { kind: string; table?: string; fn?: string; payload?: any; args?: any }[],
  seq: 0,
  booksStart: null as string | null,
  candidates: [] as any[],
  bookError: null as null | { message: string },
  /** A refusal of booking one SEF row only, by its id. */
  bookErrorFor: {} as Record<string, { message: string }>,
  linkError: null as null | { message: string },
  /** Quick-fill templates (a „Kursne razlike“ one books a currency difference). */
  scripts: [] as any[],
  /** Dates NBS has no rate for. */
  rateFails: [] as string[],
  /** Refuse the n-th insert into transactions (1-based), 0 for none. */
  txFailAt: 0,
  /** Refuse the statement record (import_logs). */
  logError: null as null | { message: string },
  /** An invoice's status as the view reads it once the statement record was tried. */
  statusAfterRecord: {} as Record<string, string>,
  /** Refuse the n-th update of transactions (1-based), 0 for none. */
  txUpdateFailAt: 0,
  /** Refuse a read of this table. */
  readError: {} as Record<string, { message: string }>,
}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false }
    const matches = (r: any) => st.filters.every(([c, v]: [string, any]) => r[c] === v)
    /** The view: the stored open invoices and the booked ones, settled by their links. */
    const view = () => {
      const links = mockState.tables.invoice_transaction_links || []
      return [...(mockState.tables.v_invoice_status || []), ...(mockState.tables.invoices || [])].map(r => {
        const paid = links.filter(l => l.invoice_id === r.id).reduce((s, l) => s + (l.allocated_amount || 0), 0)
        const settled = paid <= 0 ? (r.calculated_status || 'unpaid') : paid >= r.amount - 0.01 ? 'paid' : 'partial'
        const recordTried = mockState.log.some(l => l.table === 'import_logs')
        const calculated_status = (recordTried && mockState.statusAfterRecord[r.id]) || settled
        return { ...r, calculated_status, paid_amount: paid > 0 ? paid : (r.paid_amount ?? 0) }
      })
    }
    const settle = () => {
      const all = table === 'v_invoice_status' ? view() : (mockState.tables[table] || [])
      if (st.op === 'insert') {
        if (table === 'transactions' && mockState.txFailAt > 0
          && mockState.log.filter(l => l.table === 'transactions' && l.kind.startsWith('insert')).length + 1 === mockState.txFailAt) {
          mockState.log.push({ kind: 'insert-refused', table, payload: st.payload })
          return { data: null, error: { message: 'Baza je odbila red.' } }
        }
        if (table === 'import_logs' && mockState.logError) {
          mockState.log.push({ kind: 'insert-refused', table, payload: st.payload })
          return { data: null, error: mockState.logError }
        }
        if (table === 'invoice_transaction_links' && mockState.linkError) {
          mockState.log.push({ kind: 'insert-refused', table, payload: st.payload })
          return { data: null, error: mockState.linkError }
        }
        const list = ([] as any[]).concat(st.payload)
        const made = list.map(p => ({ id: `${table}-new-${++mockState.seq}`, ...p }))
        mockState.log.push({ kind: 'insert', table, payload: made })
        mockState.tables[table] = [...all, ...made]
        return { data: st.single ? made[0] : made, error: null }
      }
      if (st.op === 'update') {
        if (table === 'transactions' && mockState.txUpdateFailAt > 0
          && mockState.log.filter(l => l.table === 'transactions' && l.kind.startsWith('update')).length + 1 === mockState.txUpdateFailAt) {
          mockState.log.push({ kind: 'update-refused', table, payload: st.payload })
          return { data: null, error: { message: 'Baza je odbila izmenu.' } }
        }
        mockState.log.push({ kind: 'update', table, payload: st.payload, filters: [...st.filters] } as any)
        // The rows it matched, as `.select` returns them.
        return { data: all.filter(matches).map(r => ({ id: r.id })), error: null }
      }
      if (st.op === 'delete') return { data: null, error: null }
      if (mockState.readError[table]) return { data: null, error: mockState.readError[table] }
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
      rpc: async (fn: string, args?: any) => {
        mockState.log.push({ kind: 'rpc', fn, args })
        if (fn === 'books_start') return { data: mockState.booksStart, error: null }
        if (fn === 'pre_books_candidates') return { data: args.p_partner_id === 'p1' ? mockState.candidates : [], error: null }
        if (fn === 'book_pre_books_invoice') {
          if (mockState.bookError) return { data: null, error: mockState.bookError }
          if (mockState.bookErrorFor[args.p_source_id]) return { data: null, error: mockState.bookErrorFor[args.p_source_id] }
          const c = mockState.candidates.find(x => x.source_id === args.p_source_id)
          const id = `pre-inv-${++mockState.seq}`
          mockState.tables.invoices = [...(mockState.tables.invoices || []), {
            id, invoice_number: c?.document_number ?? null, type: 'expense', amount: Number(c?.amount),
            amount_rsd: args.p_amount_rsd, amount_eur: args.p_amount_eur, currency: c?.currency || 'RSD',
            exchange_rate: args.p_exchange_rate, eur_rate: args.p_eur_rate, is_indexed: false, project_id: null, advance_deducted: 0,
          }]
          return { data: id, error: null }
        }
        return { data: null, error: null }
      },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = { companies: [{ id: 'co', name: 'Izmišljena Firma doo' }], defaultCompany: { id: 'co', name: 'Izmišljena Firma doo' }, showPicker: false, loading: false }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => ({ useSystemCategories: () => ({ map: {}, loading: false }) }))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => {
    if (mockState.rateFails.includes(date)) throw new Error('NBS nema kurs za taj dan')
    return { date, eurRate: 117.2, usdRate: 100, source: 'test' }
  },
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockState.tables.partners }))
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => mockState.scripts }))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)
jest.mock('./PartnerDialog', () => () => null)
/**
 * The entry dialog, reduced to what it reports: `stub-save` runs
 * `__dialogSaves` (its own writes), reports `__nextSave` and closes.
 */
jest.mock('./TransactionDialog', () => {
  const R = require('react')
  return {
    __esModule: true,
    default: (p: any) => R.createElement('div', { 'data-testid': 'transaction-dialog' },
      R.createElement('button', {
        onClick: () => {
          const g = globalThis as any
          if (g.__dialogSaves) g.__dialogSaves()
          if (g.__nextSave) p.onSaved?.(g.__nextSave)
          p.onClose()
        },
      }, 'stub-save')),
  }
})

const LABEL = 'pre 01.11.2026'
const TITLE = 'Fakture sa SEF-a iz perioda pre 01.11.2026 — zatvaranjem se dodaju u početno stanje'
const WARNING = 'Za ovu fakturu postoji predlog povezivanja sa fakturom iz početnog stanja — proverite pre zatvaranja.'

const candidate = (over: Record<string, unknown> = {}) => ({
  source: 'archive', source_id: 'ar-1', document_number: 'UF-77/2026', document_type: 'Invoice',
  issue_date: '2026-10-14', amount: 1200, currency: 'RSD', sef_status: 'Approved', has_proposal: false,
  ...over,
})

beforeEach(() => {
  mockState.log.length = 0
  mockState.seq = 0
  mockState.booksStart = '2026-11-01'
  mockState.candidates = [candidate(), candidate({ source: 'ignored', source_id: 'in-2', document_number: 'UF-80/2026', amount: 300, issue_date: '2026-10-20', has_proposal: true })]
  mockState.bookError = null
  mockState.bookErrorFor = {}
  mockState.linkError = null
  mockState.scripts = []
  mockState.rateFails = []
  mockState.txFailAt = 0
  mockState.logError = null
  mockState.statusAfterRecord = {}
  mockState.txUpdateFailAt = 0
  mockState.readError = {}
  ;(globalThis as any).__dialogSaves = null
  ;(globalThis as any).__nextSave = null
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  mockState.tables = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    partners: [{ id: 'p1', name: 'Primer Dobavljač doo' }], partner_accounts: [],
    pl_categories: [], pl_subcategories: [], departments: [],
    v_invoice_status: [{
      id: 'f1', company_id: 'co', partner_id: 'p1', partner_name: 'Primer Dobavljač doo', type: 'expense', document_type: 'invoice',
      calculated_status: 'unpaid', invoice_number: 'F-1', invoice_date: '2026-11-03', due_date: '2026-11-20',
      currency: 'RSD', amount: 5000, amount_rsd: 5000, paid_amount: 0, remaining_rsd: 5000,
      exchange_rate: 1, eur_rate: 117.2, adjustments: 0, advance_used: 0, advance_deducted: 0,
    }],
    transactions: [], passthrough: [], credits: [], credit_installments: [],
    invoices: [], invoice_transaction_links: [], pl_splits: [], import_logs: [],
    feature_flags: [], closed_periods: [],
  }
})

const openDialog = async () => {
  render(<BankStatementDialog onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Izmišljena Banka RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
}
const cell = (placeholder: string, index = 0) => screen.getAllByPlaceholderText(placeholder)[index] as HTMLInputElement
const header = (index = 0) => cell('Opis', index).parentElement as HTMLElement

/** A payment of 1200 to the supplier, filed as an invoice payment, its panel open. */
const payingRow = async () => {
  await openDialog()
  fireEvent.change(header().querySelector('input[type="date"]')!, { target: { value: '2026-11-12' } })
  fireEvent.change(cell('Opis'), { target: { value: 'Placanje UF-77/2026' } })
  fireEvent.change(cell('Isplata'), { target: { value: '1200' } })
  fireEvent.change(cell('Naziv partnera'), { target: { value: 'Primer' } })
  fireEvent.mouseDown(screen.getByText('Primer Dobavljač doo'))
  fireEvent.click(header())
  fireEvent.click(screen.getByText('Plaćanje fakture'))
}

const warning = () => {
  const box = Array.from(document.querySelectorAll('div'))
    .find(d => (d.textContent || '').startsWith('⚠️ '))
  return box ? (box.textContent || '').replace('⚠️ ', '') : ''
}
const postIt = () => fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
const rpcs = (fn: string) => mockState.log.filter(l => l.kind === 'rpc' && l.fn === fn)
const inserts = (table: string) => mockState.log.filter(l => l.kind === 'insert' && l.table === table).flatMap(l => l.payload)

describe('SEF invoices from before books start, offered on the opened statement', () => {
  it('are shown after the regular open invoices, apart, each labelled with books start', async () => {
    await payingRow()
    const title = await screen.findByText(TITLE)
    const regular = screen.getByText('F-1')
    expect(regular.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const options = screen.getAllByTestId('pre-books-option')
    expect(options.map(o => o.textContent)).toEqual([
      expect.stringContaining('UF-77/2026'), expect.stringContaining('UF-80/2026'),
    ])
    for (const o of options) expect(o.textContent).toContain(LABEL)
    expect(options[0].textContent).toContain('14.10.2026 · iz arhive')
    expect(options[1].textContent).toContain('20.10.2026 · zanemarena u sandučetu')
    // Asked for the statement's company, the row's partner, its direction.
    expect(rpcs('pre_books_candidates')[0].args).toEqual({ p_company_id: 'co', p_partner_id: 'p1', p_direction: 'purchase' })
  })

  it('warns beside a candidate with a proposal to link it to an opening invoice', async () => {
    await payingRow()
    await screen.findByText(TITLE)
    const [plain, proposed] = screen.getAllByTestId('pre-books-option')
    expect(proposed.textContent).toContain(WARNING)
    expect(plain.textContent).not.toContain(WARNING)
  })

  it('a receipt asks for the sales direction', async () => {
    await openDialog()
    fireEvent.change(cell('Opis'), { target: { value: 'Uplata' } })
    fireEvent.change(cell('Uplata'), { target: { value: '1200' } })
    fireEvent.change(cell('Naziv partnera'), { target: { value: 'Primer' } })
    fireEvent.mouseDown(screen.getByText('Primer Dobavljač doo'))
    fireEvent.click(header())
    fireEvent.click(screen.getByText('Plaćanje fakture'))
    await screen.findByText(TITLE)
    expect(rpcs('pre_books_candidates')[0].args.p_direction).toBe('sales')
  })

  it('nothing appears and nothing is asked without books start', async () => {
    mockState.booksStart = null
    await payingRow()
    await screen.findByText('F-1')
    await waitFor(() => expect(rpcs('books_start')).toHaveLength(1))
    expect(screen.queryByText(TITLE)).toBeNull()
    expect(screen.queryByText(LABEL)).toBeNull()
    expect(rpcs('pre_books_candidates')).toHaveLength(0)
  })

  it('the search never mixes them into the regular list', async () => {
    await payingRow()
    await screen.findByText(TITLE)
    fireEvent.change(screen.getByPlaceholderText('Pretraga po partneru, broju fakture ili iznosu…'), { target: { value: 'F-1' } })
    expect(screen.getByText('F-1')).toBeInTheDocument()
    expect(screen.queryByText(TITLE)).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('Pretraga po partneru, broju fakture ili iznosu…'), { target: { value: 'UF-80' } })
    expect(screen.queryByText('F-1')).toBeNull()
    expect(screen.getAllByTestId('pre-books-option').map(o => o.textContent)).toEqual([expect.stringContaining('UF-80/2026')])
  })
})

describe('closing one from the statement', () => {
  it('books it first, then links the payment to the new invoice', async () => {
    await payingRow()
    await screen.findByText(TITLE)
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    expect(screen.getByText(/Faktura UF-77\/2026 iz perioda pre 01\.11\.2026 — zatvaranjem se dodaje u početno stanje\./)).toBeInTheDocument()
    postIt()
    await screen.findByText('Izvod je proknjižen.')

    const book = rpcs('book_pre_books_invoice')
    expect(book).toHaveLength(1)
    expect(book[0].args).toEqual({
      p_company_id: 'co', p_source: 'archive', p_source_id: 'ar-1', p_partner_id: 'p1',
      p_amount_rsd: 1200, p_amount_eur: 10.24, p_exchange_rate: 1, p_eur_rate: 117.2,
    })
    const order = mockState.log.map(l => l.kind === 'rpc' ? l.fn : `${l.kind}:${l.table}`)
    expect(order.indexOf('book_pre_books_invoice')).toBeLessThan(order.indexOf('insert:transactions'))
    const tx = inserts('transactions')
    expect(tx).toHaveLength(1)
    expect(tx[0]).toMatchObject({ type: 'invoice_payment', partner_id: 'p1', amount: 1200 })
    const links = inserts('invoice_transaction_links')
    expect(links).toEqual([expect.objectContaining({ invoice_id: 'pre-inv-1', transaction_id: tx[0].id, allocated_amount: 1200 })])
  })

  it('a refusal books nothing else and writes no payment, in the database’s words', async () => {
    mockState.bookError = { message: 'Izabrani partner nema PIB ove fakture sa SEF-a. Ništa nije promenjeno.' }
    await payingRow()
    await screen.findByText(TITLE)
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    postIt()
    await waitFor(() => expect(warning()).not.toBe(''))
    expect(warning()).toBe('Stavka 2026-11-12 Placanje UF-77/2026: Faktura UF-77/2026 iz perioda pre 01.11.2026 nije dodata u početno stanje: '
      + 'Izabrani partner nema PIB ove fakture sa SEF-a. Ništa nije promenjeno. Nijedno plaćanje nije sačuvano.')
    expect(inserts('transactions')).toEqual([])
    expect(inserts('invoice_transaction_links')).toEqual([])
  })

  it('booked but not linked: says so, and a second save does not book it again', async () => {
    mockState.linkError = { message: 'veza nije upisana' }
    await payingRow()
    await screen.findByText(TITLE)
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    postIt()
    await waitFor(() => expect(warning()).not.toBe(''))
    // The post is taken back as on an account (final review M4): its payment by
    // the statement delete; the booked invoice stays, and is not booked again.
    expect(warning()).toBe('Knjiženje je prekinuto: Stavka 2026-11-12: Faktura UF-77/2026 iz perioda pre 01.11.2026 je dodata u početno stanje kao otvorena faktura, '
      + 'ali plaćanje nije povezano sa njom: veza nije upisana. Faktura ostaje u početnom stanju i ne dodaje se ponovo; kada se izvod ponovo proknjiži, plaćanje povežite sa njom kao sa svakom otvorenom fakturom. Ništa nije sačuvano.')
    expect(rpcs('delete_statement_cascade')).toHaveLength(1)
    expect(rpcs('book_pre_books_invoice')).toHaveLength(1)

    mockState.linkError = null
    postIt()
    await waitFor(() => expect(mockState.log.filter(l => l.kind === 'insert' && l.table === 'import_logs')).toHaveLength(1))
    expect(rpcs('book_pre_books_invoice')).toHaveLength(1)
  })

  it('the regular invoice still closes as before, with nothing booked', async () => {
    mockState.tables.invoices = [{
      id: 'f1', invoice_number: 'F-1', type: 'expense', amount: 5000, amount_rsd: 5000, amount_eur: 42.66,
      currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, is_indexed: false, project_id: null, advance_deducted: 0,
    }]
    await payingRow()
    await screen.findByText(TITLE)
    fireEvent.click(screen.getByText('F-1'))
    postIt()
    await screen.findByText('Izvod je proknjižen.')
    expect(rpcs('book_pre_books_invoice')).toHaveLength(0)
    expect(inserts('invoice_transaction_links')).toEqual([expect.objectContaining({ invoice_id: 'f1' })])
  })

  it('a choice made for another partner is refused before anything is written', async () => {
    mockState.tables.partners = [...mockState.tables.partners, { id: 'p2', name: 'Drugi Primer doo' }]
    await payingRow()
    await screen.findByText(TITLE)
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    // The partner changes after the choice.
    fireEvent.change(cell('Naziv partnera'), { target: { value: 'Drugi' } })
    fireEvent.mouseDown(screen.getByText('Drugi Primer doo'))
    await waitFor(() => expect(rpcs('pre_books_candidates')).toHaveLength(2))
    postIt()
    await waitFor(() => expect(warning()).not.toBe(''))
    expect(warning()).toBe('Stavka 2026-11-12 Placanje UF-77/2026: Faktura UF-77/2026 iz perioda pre 01.11.2026 nije među fakturama partnera i smera ove stavke. '
      + 'Izaberite je ponovo ili izaberite drugu. Ništa nije sačuvano.')
    expect(rpcs('book_pre_books_invoice')).toHaveLength(0)
    expect(inserts('transactions')).toEqual([])
  })
})

describe('a posted statement, reopened', () => {
  // A saved row is corrected in the entry dialog now (Mintflow 97b1450), so
  // the statement's Save writes only the rows added to it: a row added to a
  // reopened statement can still close an invoice from before books start.
  it('a payment added to it can close one: booked first, then linked to the new line', async () => {
    const BATCH = 'batch-reopened'
    mockState.tables.transactions = [{
      id: 'tx-1', import_batch_id: BATCH, transaction_date: '2026-11-12', partner_id: 'p1', statement_number: '7',
      type: 'direct', tx_subtype: 'expense', pl_impact: true, is_advance: false, note: 'KANCELARIJA',
      currency: 'RSD', amount: 300, amount_rsd: 300, amount_eur: 2.56, exchange_rate: 1, eur_rate: 117.2,
      status: 'posted', reference_number: null, model: null, account_number: null,
    }]
    const log = {
      id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1',
      file_name: 'Izvod #7', import_type: 'manual_statement', note: '', default_currency: 'RSD',
    }
    mockState.tables.import_logs = [log]
    render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={log} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe('KANCELARIJA'))
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    fireEvent.change(header(1).querySelector('input[type="date"]')!, { target: { value: '2026-11-12' } })
    fireEvent.change(cell('Opis', 1), { target: { value: 'PLACANJE UF-77' } })
    fireEvent.change(cell('Isplata', 1), { target: { value: '1200' } })
    fireEvent.change(cell('Naziv partnera', 1), { target: { value: 'Primer' } })
    fireEvent.mouseDown(screen.getByText('Primer Dobavljač doo'))
    fireEvent.click(header(1))
    fireEvent.click(screen.getByText('Plaćanje fakture'))
    await screen.findByText(TITLE)
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning() || screen.queryByText(/Izvod je sačuvan/)?.textContent || '').not.toBe(''))
    expect(warning()).toBe('')
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()

    expect(rpcs('book_pre_books_invoice').map(b => b.args.p_source_id)).toEqual(['ar-1'])
    const order = mockState.log.map(l => l.kind === 'rpc' ? l.fn : `${l.kind}:${l.table}`)
    expect(order.indexOf('book_pre_books_invoice')).toBeLessThan(order.indexOf('insert:transactions'))
    const added = inserts('transactions')
    expect(added).toHaveLength(1)
    expect(added[0]).toMatchObject({ import_batch_id: BATCH, type: 'invoice_payment' })
    expect(inserts('invoice_transaction_links')).toEqual([expect.objectContaining({ invoice_id: 'pre-inv-1', allocated_amount: 1200 })])
    // The saved row is not written by this Save.
    expect(mockState.log.filter(l => l.kind === 'update' && l.table === 'transactions')).toEqual([])
  })

  // ── An added row booked, its link refused (final review, Important 1) ──
  const reopenAndAddPayment = async (onClose: () => void = () => {}) => {
    const BATCH = 'batch-reopened'
    mockState.tables.invoices = [{
      id: 'f1', invoice_number: 'F-1', type: 'expense', amount: 5000, amount_rsd: 5000, amount_eur: 42.66,
      currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, is_indexed: false, project_id: null, advance_deducted: 0,
    }]
    mockState.tables.transactions = [{
      id: 'tx-1', import_batch_id: BATCH, transaction_date: '2026-11-12', partner_id: 'p1', statement_number: '7',
      type: 'direct', tx_subtype: 'expense', pl_impact: true, is_advance: false, note: 'KANCELARIJA',
      currency: 'RSD', amount: 300, amount_rsd: 300, amount_eur: 2.56, exchange_rate: 1, eur_rate: 117.2,
      status: 'posted', reference_number: null, model: null, account_number: null,
    }]
    const log = {
      id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1',
      file_name: 'Izvod #7', import_type: 'manual_statement', note: '', default_currency: 'RSD',
    }
    mockState.tables.import_logs = [log]
    render(<BankStatementDialog onClose={onClose} onImported={() => {}} editLog={log} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe('KANCELARIJA'))
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    fireEvent.change(header(1).querySelector('input[type="date"]')!, { target: { value: '2026-11-12' } })
    fireEvent.change(cell('Opis', 1), { target: { value: 'PLACANJE' } })
    fireEvent.change(cell('Isplata', 1), { target: { value: '1200' } })
    fireEvent.change(cell('Naziv partnera', 1), { target: { value: 'Primer' } })
    fireEvent.mouseDown(screen.getByText('Primer Dobavljač doo'))
    fireEvent.click(header(1))
    fireEvent.click(screen.getByText('Plaćanje fakture'))
    await screen.findByText(TITLE)
  }
  const saveEdit = async () => {
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning() || screen.queryByText(/Izvod je sačuvan/)?.textContent || '').not.toBe(''))
  }
  const linkInserts = () => mockState.log.filter(l => l.table === 'invoice_transaction_links' && l.kind.startsWith('insert'))

  it('a link refused after the row is booked is owed: Save again writes only the link, and the invoice’s status', async () => {
    await reopenAndAddPayment()
    fireEvent.click(screen.getByText('F-1'))
    mockState.linkError = { message: 'veza nije upisana' }
    await saveEdit()
    expect(warning()).toBe('Greška: Stavka 2026-11-12 je proknjižena, ali nije povezana sa fakturom: veza nije upisana. '
      + 'Ponovo sačuvajte izvod i stavka će biti povezana; neće biti proknjižena dva puta.')
    expect(inserts('transactions')).toHaveLength(1)
    expect(inserts('invoice_transaction_links')).toEqual([])

    mockState.linkError = null
    await saveEdit()
    expect(warning()).toBe('')
    expect(screen.getByText('Izvod je sačuvan — povezano sa fakturom: 1.')).toBeInTheDocument()
    const tx = inserts('transactions')
    expect(tx).toHaveLength(1)
    expect(inserts('invoice_transaction_links')).toEqual([
      expect.objectContaining({ invoice_id: 'f1', transaction_id: tx[0].id, allocated_amount: 1200 }),
    ])
    expect(linkInserts()).toHaveLength(2)
    expect(mockState.log.filter(l => l.kind === 'update' && l.table === 'invoices' && (l as any).filters?.some((f: any) => f[1] === 'f1')).length)
      .toBeGreaterThan(0)
  })

  // ── Follow-up round: an owed link is shown, and leaving asks first ──
  const refusedOnce = async (onClose: () => void = () => {}) => {
    await reopenAndAddPayment(onClose)
    fireEvent.click(screen.getByText('F-1'))
    mockState.linkError = { message: 'veza nije upisana' }
    await saveEdit()
    expect(warning()).toMatch(/je proknjižena, ali nije povezana sa fakturom/)
  }

  it('a row that owes its link carries a badge saying so', async () => {
    await refusedOnce()
    expect(screen.getByTestId('link-owed').textContent).toBe('Proknjiženo — faktura još nije vezana; Sačuvaj ponovo je vezuje')
  })

  it('Odbaci izmene with an owed link asks first, names the payment, and stays open on cancel', async () => {
    await refusedOnce()
    const ask = jest.spyOn(window, 'confirm').mockReturnValue(false)
    fireEvent.click(screen.getByText('Odbaci izmene'))
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[0][0]).toBe('Ova plaćanja su proknjižena, a nisu vezana za fakturu:\n'
      + `• 12.11.2026 · ${fmtMoney(1200, 'RSD')} · faktura F-1\n\n`
      + 'Ako sada izađete, plaćanje ostaje proknjiženo bez fakture i mora se vezati u Transakcijama. Izaći ipak?')
    expect(screen.getByText('Sačuvaj izmene')).toBeInTheDocument()
    expect(screen.getByTestId('link-owed')).toBeInTheDocument()

    ask.mockReturnValue(true)
    fireEvent.click(screen.getByText('Odbaci izmene'))
    await waitFor(() => expect(screen.queryByText('Sačuvaj izmene')).toBeNull())
    ask.mockRestore()
  })

  it('× with an owed link asks first, stays open on cancel, and closes on confirm', async () => {
    const onClose = jest.fn()
    await refusedOnce(onClose)
    const ask = jest.spyOn(window, 'confirm').mockReturnValue(false)
    fireEvent.click(screen.getAllByText('×', { selector: 'button' })[0])
    expect(ask).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    fireEvent.click(screen.getAllByText('×', { selector: 'button' })[0])
    expect(onClose).toHaveBeenCalledTimes(1)
    ask.mockRestore()
  })

  it('leaving with nothing owed asks nothing', async () => {
    const onClose = jest.fn()
    await reopenAndAddPayment(onClose)
    const ask = jest.spyOn(window, 'confirm')
    fireEvent.click(screen.getAllByText('×', { selector: 'button' })[0])
    expect(ask).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    ask.mockRestore()
  })

  it('a row the entry dialog saves no longer owes its link: the dialog writes it', async () => {
    await refusedOnce()
    const txId = inserts('transactions')[0].id
    fireEvent.click(header(1))
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'transactions', id: txId }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(screen.queryByTestId('link-owed')).toBeNull())
    mockState.linkError = null
    const before = linkInserts().length
    await saveEdit()
    expect(linkInserts()).toHaveLength(before)
  })

  it('a pre-books link refused after the row is booked is owed too: neither the invoice nor the payment is added again', async () => {
    await reopenAndAddPayment()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    mockState.linkError = { message: 'veza nije upisana' }
    await saveEdit()
    expect(warning()).toBe('Greška: Stavka 2026-11-12: Faktura UF-77/2026 iz perioda pre 01.11.2026 je dodata u početno stanje kao otvorena faktura, '
      + 'a plaćanje je proknjiženo, ali nije povezano sa njom: veza nije upisana. Ponovo sačuvajte izvod i plaćanje će biti povezano; ni faktura ni plaćanje se ne dodaju ponovo.')

    mockState.linkError = null
    await saveEdit()
    expect(screen.getByText('Izvod je sačuvan — povezano sa fakturom: 1.')).toBeInTheDocument()
    expect(rpcs('book_pre_books_invoice')).toHaveLength(1)
    const tx = inserts('transactions')
    expect(tx).toHaveLength(1)
    expect(inserts('invoice_transaction_links')).toEqual([
      expect.objectContaining({ invoice_id: 'pre-inv-1', transaction_id: tx[0].id, allocated_amount: 1200 }),
    ])
  })
})

describe('a posted statement, reopened: a saved row (I4, restored)', () => {
  const BATCH = 'batch-reopened'
  const reopenWith = async (over: Record<string, unknown>) => {
    mockState.tables.transactions = [{
      id: 'tx-1', import_batch_id: BATCH, transaction_date: '2026-11-12', partner_id: 'p1', statement_number: '7',
      type: 'invoice_payment', tx_subtype: 'expense', pl_impact: false, is_advance: false, note: 'PLACANJE UF-77',
      currency: 'RSD', amount: 1200, amount_rsd: 1200, amount_eur: 10.24, exchange_rate: 1, eur_rate: 117.2,
      status: 'posted', reference_number: null, model: null, account_number: null, ...over,
    }]
    const log = {
      id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1',
      file_name: 'Izvod #7', import_type: 'manual_statement', note: '', default_currency: 'RSD',
    }
    mockState.tables.import_logs = [log]
    render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={log} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe(String(over.note ?? 'PLACANJE UF-77')))
  }
  const savedPicker = async () => {
    fireEvent.click(await screen.findByText(`💳 Zatvori fakturu sa SEF-a ${LABEL}`))
    await screen.findByText(TITLE)
  }
  const saveIt = async () => {
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning() || screen.queryByText(/Izvod je sačuvan/)?.textContent || '').not.toBe(''))
  }
  const txUpdates = () => mockState.log.filter(l => l.kind === 'update' && l.table === 'transactions')

  it('a payment saved with no invoice can close one: booked first, then linked to the stored line', async () => {
    await reopenWith({})
    // Only the picker: the row's whole panel is not opened.
    expect(screen.queryByText('Plaćanje fakture')).toBeNull()
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    await saveIt()
    expect(warning()).toBe('')
    expect(screen.getByText('Izvod je sačuvan — povezano sa fakturom: 1.')).toBeInTheDocument()

    expect(rpcs('book_pre_books_invoice').map(b => b.args.p_source_id)).toEqual(['ar-1'])
    const order = mockState.log.map(l => l.kind === 'rpc' ? l.fn : `${l.kind}:${l.table}`)
    expect(order.indexOf('book_pre_books_invoice')).toBeLessThan(order.indexOf('update:transactions'))
    expect(txUpdates()).toHaveLength(1)
    expect(txUpdates()[0]).toMatchObject({ payload: { type: 'invoice_payment', pl_impact: false, pl_category: null }, filters: [['id', 'tx-1']] })
    expect(inserts('invoice_transaction_links')).toEqual([expect.objectContaining({ invoice_id: 'pre-inv-1', transaction_id: 'tx-1', allocated_amount: 1200 })])
    expect(inserts('transactions')).toEqual([])
  })

  it('a direct cost becomes the invoice\u2019s payment, its P&L cleared', async () => {
    await reopenWith({ type: 'direct', pl_impact: true, pl_category: 'Kancelarija', department: 'Uprava', note: 'ROBA' })
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    await saveIt()
    expect(warning()).toBe('')
    expect(txUpdates()[0]).toMatchObject({
      payload: { type: 'invoice_payment', pl_impact: false, pl_category: null, department: null, is_advance: false },
    })
    expect(inserts('invoice_transaction_links')).toEqual([expect.objectContaining({ transaction_id: 'tx-1' })])
  })

  it('a choice taken back writes nothing', async () => {
    await reopenWith({})
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    fireEvent.click(screen.getByText('Poništi izbor'))
    await saveIt()
    expect(rpcs('book_pre_books_invoice')).toEqual([])
    expect(txUpdates()).toEqual([])
    expect(inserts('invoice_transaction_links')).toEqual([])
  })

  it('a row already linked, or a refund, is not offered one', async () => {
    mockState.tables.invoice_transaction_links = [{ invoice_id: 'f1', transaction_id: 'tx-1', allocated_amount: 1200 }]
    await reopenWith({})
    expect(screen.queryByText(`💳 Zatvori fakturu sa SEF-a ${LABEL}`)).toBeNull()
  })

  it('a refund (money in on an expense) is not offered one', async () => {
    await reopenWith({ type: 'direct', pl_impact: true, amount: -1200, amount_rsd: -1200, amount_eur: -10.24, note: 'POVRACAJ' })
    expect(screen.queryByText(`💳 Zatvori fakturu sa SEF-a ${LABEL}`)).toBeNull()
  })

  it('a link refused after the row changed puts the row back as it was (round 2, I1)', async () => {
    await reopenWith({ type: 'direct', pl_impact: true, pl_category: 'Kancelarija', department: 'Uprava', note: 'ROBA' })
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    mockState.linkError = { message: 'Veza nije upisana.' }
    await saveIt()
    expect(warning()).toContain('Veza nije upisana.')
    expect(warning()).toContain('Stavka 2026-11-12 je vraćena kako je bila.')
    expect(txUpdates()).toHaveLength(2)
    expect(txUpdates()[1]).toMatchObject({
      payload: { type: 'direct', pl_impact: true, pl_category: 'Kancelarija', department: 'Uprava' }, filters: [['id', 'tx-1']],
    })
    expect(mockState.tables.transactions[0]).toMatchObject({ type: 'direct', pl_impact: true, pl_category: 'Kancelarija' })
  })

  it('a row that cannot be put back is said plainly to have lost its P&L (round 2, I1)', async () => {
    await reopenWith({ type: 'direct', pl_impact: true, pl_category: 'Kancelarija', department: 'Uprava', note: 'ROBA' })
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    mockState.linkError = { message: 'Veza nije upisana.' }
    mockState.txUpdateFailAt = 2
    await saveIt()
    expect(warning()).toContain('Stavka 2026-11-12 je ostala bez P&L razvrstavanja i bez veze sa fakturom (Baza je odbila izmenu.) — ispravite je u Transakcijama.')
  })

  it('an invoice that cannot be read leaves the row untouched (round 2, I1)', async () => {
    await reopenWith({ type: 'direct', pl_impact: true, pl_category: 'Kancelarija', department: 'Uprava', note: 'ROBA' })
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    mockState.readError = { invoices: { message: 'Čitanje nije uspelo.' } }
    await saveIt()
    expect(warning()).toContain('Čitanje nije uspelo.')
    expect(txUpdates()).toEqual([])
    expect(inserts('invoice_transaction_links')).toEqual([])
  })

  it('a pick is dropped when the entry dialog saves the row, and said (round 2, I2)', async () => {
    await reopenWith({})
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    fireEvent.click(header(0))
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-1' }
    fireEvent.click(screen.getByText('stub-save'))
    await screen.findByText('Izbor fakture sa SEF-a iz perioda pre početka knjiga za ovu stavku je poništen — izaberite je ponovo ako je i dalje potrebna.')
    await saveIt()
    expect(rpcs('book_pre_books_invoice')).toEqual([])
    expect(txUpdates()).toEqual([])
    expect(inserts('invoice_transaction_links')).toEqual([])
  })

  it('a row the dialog saved but this editor could not read back offers no pick (round 2, I2)', async () => {
    await reopenWith({})
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    fireEvent.click(header(0))
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-1' }
    mockState.readError = { transactions: { message: 'Čitanje nije uspelo.' } }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toContain('nije mogla ponovo da se prikaže'))
    expect(screen.getByText(/za ovu stavku je poništen/)).toBeInTheDocument()
    expect(screen.queryByText(`💳 Zatvori fakturu sa SEF-a ${LABEL}`)).toBeNull()
    mockState.readError = {}
    await saveIt()
    expect(rpcs('book_pre_books_invoice')).toEqual([])
    expect(txUpdates()).toEqual([])
  })

  it('a row gone since it was opened is said, and nothing is linked', async () => {
    await reopenWith({})
    await savedPicker()
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    mockState.tables.transactions = []
    await saveIt()
    expect(warning()).toContain('Stavka 2026-11-12: nije mogla da se izmeni — možda je u međuvremenu obrisana.')
    expect(inserts('invoice_transaction_links')).toEqual([])
  })
})

const FX_SCRIPT = { id: 'sc-fx', name: 'Kursne razlike', icon: '💱', pl_category: 'Finansijski rezultat', pl_subcategory: '', department: '', cf_type: '' }

/** A payment of `amount` to the supplier, filed as an invoice payment, its panel open. */
const payingRowOf = async (amount: string) => {
  await openDialog()
  fireEvent.change(header().querySelector('input[type="date"]')!, { target: { value: '2026-11-12' } })
  fireEvent.change(cell('Opis'), { target: { value: 'Placanje dobavljacu' } })
  fireEvent.change(cell('Isplata'), { target: { value: amount } })
  fireEvent.change(cell('Naziv partnera'), { target: { value: 'Primer' } })
  fireEvent.mouseDown(screen.getByText('Primer Dobavljač doo'))
  fireEvent.click(header())
  fireEvent.click(screen.getByText('Plaćanje fakture'))
  await screen.findByText(TITLE)
}

describe('fix round 1', () => {
  it('a foreign-currency invoice offers its currency difference, booked after the invoice (I1)', async () => {
    mockState.candidates = [candidate({ source_id: 'ar-9', document_number: 'UF-90/2026', amount: 100, currency: 'EUR' })]
    mockState.scripts = [FX_SCRIPT]
    // 98 EUR at the invoice's 117.2 exactly, so no dinar of the line is left over.
    await payingRowOf('11485.60')
    fireEvent.click(screen.getByTestId('pre-books-option'))
    const box = await screen.findByText(/Proknjiži pozitivnu kursnu razliku od/)
    expect(box.textContent).toContain('2,00')
    fireEvent.click(screen.getByRole('checkbox', { name: /Proknjiži pozitivnu kursnu razliku/ }))
    postIt()
    await screen.findByText('Izvod je proknjižen.')

    expect(rpcs('book_pre_books_invoice')[0].args).toMatchObject({ p_source_id: 'ar-9', p_amount_rsd: 11720, p_amount_eur: 100, p_exchange_rate: 117.2, p_eur_rate: 117.2 })
    const tx = inserts('transactions')
    expect(tx.map(t => [t.type, t.pl_category ?? null])).toEqual([['invoice_payment', null], ['direct', 'Finansijski rezultat']])
    expect(inserts('invoice_transaction_links').map(l => [l.invoice_id, l.transaction_id, l.allocated_amount]))
      .toEqual([['pre-inv-1', tx[0].id, 98], ['pre-inv-1', tx[1].id, 2]])
  })

  it('without its own date’s rate, says the currency difference is not offered (I1)', async () => {
    mockState.candidates = [candidate({ source_id: 'ar-9', document_number: 'UF-90/2026', amount: 100, currency: 'EUR' })]
    mockState.rateFails = ['2026-10-14']
    await payingRowOf('11500')
    fireEvent.click(screen.getByTestId('pre-books-option'))
    expect(await screen.findByText('Faktura je u EUR, a kurs na dan fakture nije učitan, pa kursna razlika nije predložena: faktura posle čuvanja može ostati delimično plaćena.')).toBeInTheDocument()
    expect(screen.queryByText(/kursnu razliku od/)).toBeNull()
  })

  it('a later line failing after the booking says the invoice is booked and is reused (M3)', async () => {
    mockState.txFailAt = 2
    await payingRowOf('1200')
    fireEvent.click(screen.getAllByTestId('pre-books-option')[0])
    fireEvent.change(cell('Opis', 1), { target: { value: 'Kancelarijski materijal' } })
    fireEvent.change(cell('Isplata', 1), { target: { value: '500' } })
    postIt()
    await waitFor(() => expect(warning()).not.toBe(''))
    expect(warning()).toBe('Knjiženje je prekinuto: Baza je odbila red. Ništa nije sačuvano. Već dodate u početno stanje kao otvorene fakture: UF-77/2026. '
      + 'One ostaju i ne dodaju se ponovo; kada se izvod ponovo proknjiži, plaćanja povežite sa njima kao sa svakom otvorenom fakturom.')
    expect(rpcs('book_pre_books_invoice')).toHaveLength(1)

    mockState.txFailAt = 0
    postIt()
    await screen.findByText('Izvod je proknjižen.')
    expect(rpcs('book_pre_books_invoice')).toHaveLength(1)
  })
})

describe('final fix wave', () => {
  it('a refused record does not hide an invoice that did not end up where the row said (Task 5 c)', async () => {
    mockState.tables.invoices = [{
      id: 'f1', invoice_number: 'F-1', type: 'expense', amount: 5000, amount_rsd: 5000, amount_eur: 42.66,
      currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, is_indexed: false, project_id: null, advance_deducted: 0,
    }]
    mockState.logError = { message: 'zapis odbijen' }
    mockState.statusAfterRecord = { f1: 'unpaid' }
    await payingRow()
    await screen.findByText(TITLE)
    fireEvent.click(screen.getByText('F-1'))
    postIt()
    await screen.findByText('Izvod nije zapisan.')
    const said = screen.getByRole('alert').textContent || ''
    expect(said).toMatch(/ali zapis o uvozu nije upisan: zapis odbijen\./)
    expect(said).toMatch(/Sve je upisano, ali rezultat nije ono što je ovaj dijalog najavio: F-1: očekivan status/)
  })
})
