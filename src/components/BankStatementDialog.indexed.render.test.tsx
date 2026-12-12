import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import BankStatementDialog from './BankStatementDialog'

// ── A typed statement line that pays an invoice indexed to the euro ────────
//
// FlowBase's port of Mintflow's BankStatementDialog.indexed.render.test.tsx
// (plan 2026-12-12). The bill is settled at the euro's rate on the line's
// date, measured in euros, and its currency difference is booked
// automatically, without the toggle, both books at the line's date. A line
// that cannot be settled (no rate, no template) is refused before anything is
// written. A row added to a reopened statement is settled the same way (the
// statement number carried onto its differences is pinned in the editRow
// test). The harness is the pre-books test's. Every firm, number and figure is invented.
//
// IX-71: 11.700,00 RSD, booked at 117, indexed to 100,00 EUR.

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
    const matches = (r: any) => st.filters.every(([c, v, many]: [string, any, boolean?]) => (many ? v.includes(r[c]) : r[c] === v))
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
    for (const m of ['select', 'neq', 'is', 'gt', 'gte', 'lt', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
    b.in = (col: string, v: any[]) => { st.filters.push([col, v, true]); return b }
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
/** RSD per EUR on every date, for the books and the index alike; null: NBS has none for the index. */
let mockEur: number | null = 118
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: mockEur ?? 118, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/currencyService', () => ({
  ...jest.requireActual('../services/currencyService'),
  getRate: async (cur: string, date: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'RSD', isFallback: false }
    if (cur === 'EUR') {
      if (mockEur === null) throw new Error('Kurs NBS nije dostupan')
      return { from: 'EUR', to: 'RSD', rate: mockEur, rsdRate: mockEur, date, source: 'test', isFallback: false }
    }
    return { from: cur, to: 'RSD', rate: 100, rsdRate: 100, date, source: 'test', isFallback: false }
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

const FX_SCRIPT = {
  id: 'fx1', name: 'Kursne razlike', icon: '💱', pl_category: 'Finansije', pl_subcategory: 'Kursne razlike',
  department: 'Administracija', cf_type: 'one_time',
}
const DATE = '2026-03-04'
const BILL = {
  id: 'inv-ix', company_id: 'co', partner_id: 'p1', partner_name: 'Primer Dobavljač doo', type: 'expense',
  document_type: 'invoice', calculated_status: 'unpaid', invoice_number: 'IX-71', invoice_date: '2026-03-01',
  due_date: '2026-03-15', currency: 'RSD', amount: 11700, amount_rsd: 11700, amount_eur: 100, paid_amount: 0,
  remaining_rsd: 11700, exchange_rate: 1, eur_rate: 117, adjustments: 0, advance_used: 0, advance_deducted: 0,
  is_indexed: true, index_currency: 'EUR', index_amount: 100, project_id: null,
}

beforeEach(() => {
  mockState.log.length = 0
  mockState.seq = 0
  mockState.booksStart = null
  mockState.candidates = []
  mockState.bookError = null
  mockState.bookErrorFor = {}
  mockState.linkError = null
  mockState.scripts = [FX_SCRIPT]
  mockState.rateFails = []
  mockState.txFailAt = 0
  mockState.logError = null
  mockState.statusAfterRecord = {}
  mockState.txUpdateFailAt = 0
  mockState.readError = {}
  mockEur = 118
  ;(globalThis as any).__dialogSaves = null
  ;(globalThis as any).__nextSave = null
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  mockState.tables = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    partners: [{ id: 'p1', name: 'Primer Dobavljač doo' }], partner_accounts: [],
    pl_categories: [], pl_subcategories: [], departments: [],
    // The view is the invoices, settled by their links (the harness's `view`).
    v_invoice_status: [],
    transactions: [], passthrough: [], credits: [], credit_installments: [],
    invoices: [{ ...BILL }], invoice_transaction_links: [], pl_splits: [], import_logs: [],
    feature_flags: [], closed_periods: [],
  }
})

const cell = (placeholder: string, index = 0) => screen.getAllByPlaceholderText(placeholder)[index] as HTMLInputElement
const header = (index = 0) => cell('Opis', index).parentElement as HTMLElement

const openDialog = async () => {
  render(<BankStatementDialog onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Izmišljena Banka RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
}

/** Row `index` pays IX-71 `paid`, its panel open. */
const typeLine = async (paid: string, index = 0) => {
  fireEvent.change(header(index).querySelector('input[type="date"]')!, { target: { value: DATE } })
  fireEvent.change(cell('Opis', index), { target: { value: 'Placanje IX-71' } })
  fireEvent.change(cell('Isplata', index), { target: { value: paid } })
  fireEvent.change(cell('Naziv partnera', index), { target: { value: 'Primer' } })
  fireEvent.mouseDown(screen.getByText('Primer Dobavljač doo'))
  fireEvent.click(header(index))
  fireEvent.click(screen.getByText('Plaćanje fakture'))
  fireEvent.click(await screen.findByText('IX-71'))
}

const warning = () => {
  const box = Array.from(document.querySelectorAll('div'))
    .find(d => (d.textContent || '').startsWith('⚠️ '))
  return box ? (box.textContent || '').replace('⚠️ ', '') : ''
}
const inserts = (table: string) => mockState.log.filter(l => l.kind === 'insert' && l.table === table).flatMap(l => l.payload)
const diffRows = () => inserts('transactions').filter((t: any) => /Kursna razlika/.test(t.note || ''))
const postAndWait = async () => {
  fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
  await waitFor(() => expect(Boolean(screen.queryByText('Izvod je proknjižen.')) || warning() !== '').toBe(true))
}

describe('a typed statement line paying an indexed bill', () => {
  it('the rate rose: the bill closes, and the loss is booked automatically, in cash, not linked', async () => {
    await openDialog()
    await typeLine('11800')
    expect(screen.queryByText(/Proknjiži (pozitivnu|negativnu) kursnu razliku/)).toBeNull()
    expect(screen.getByText(/je vezana za EUR: zatvara se/)).toBeTruthy()
    await postAndWait()
    expect(warning()).toBe('')

    const payment = inserts('transactions').find((t: any) => t.type === 'invoice_payment')
    const links = inserts('invoice_transaction_links')
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: payment.id, allocated_amount: 11700, allocated_amount_rsd: 11700, allocated_amount_eur: 100 })
    expect(diffRows()).toHaveLength(1)
    expect(diffRows()[0]).toMatchObject({
      tx_subtype: 'expense', currency: 'RSD', amount: 100, exchange_rate: 1, eur_rate: 118, amount_rsd: 100, amount_eur: 0.85,
      cf_type: 'accrual', transaction_date: DATE, pl_category: 'Finansije',
      note: 'Kursna razlika po fakturi IX-71 — plaćeno više nego što je fakturisano (vezano za EUR)',
      index_difference_of_tx: payment.id, index_difference_of_invoice: 'inv-ix',
    })
    expect(links[0].allocated_amount + diffRows()[0].amount).toBe(payment.amount)
  })

  it('the rate fell: the bill closes, the gain is an accrual linked to it', async () => {
    mockEur = 116
    await openDialog()
    await typeLine('11600')
    await postAndWait()
    expect(warning()).toBe('')

    const [gain] = diffRows()
    const links = inserts('invoice_transaction_links')
    expect(gain).toMatchObject({ tx_subtype: 'revenue', amount: 100, amount_eur: 0.86, cf_type: 'accrual' })
    expect(links.map((l: any) => l.allocated_amount)).toEqual([11600, 100])
    expect(links[1].transaction_id).toBe(gain.id)
  })

  it('no euro rate on the date: refused, nothing written', async () => {
    mockEur = null
    await openDialog()
    await typeLine('11800')
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await waitFor(() => expect(warning()).toMatch(/Faktura IX-71 je vezana za EUR, a kurs EUR za 04\.03\.2026\. nije dostupan.* Ništa nije sačuvano\./))
    expect(inserts('transactions')).toHaveLength(0)
    expect(inserts('invoice_transaction_links')).toHaveLength(0)
  })

  it('no currency-difference template: the no-template state, nothing written', async () => {
    mockState.scripts = []
    await openDialog()
    await typeLine('11800')
    expect(screen.getByText(/Nema šablona za kursne razlike, pa nema klasifikacije/)).toBeTruthy()
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await waitFor(() => expect(warning()).toMatch(/Faktura IX-71 je vezana za EUR, a njena kursna razlika se knjiži sa plaćanjem\. Nema šablona/))
    expect(inserts('transactions')).toHaveLength(0)
    expect(inserts('invoice_transaction_links')).toHaveLength(0)
  })
})

describe('a reopened statement', () => {
  const BATCH = 'batch-reopened'
  const LOG = {
    id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1',
    file_name: 'Izvod #7', import_type: 'manual_statement', note: '', default_currency: 'RSD',
  }
  const SAVED = {
    id: 'tx-1', import_batch_id: BATCH, transaction_date: DATE, partner_id: 'p1', statement_number: '7',
    type: 'direct', tx_subtype: 'expense', pl_impact: true, is_advance: false, note: 'KANCELARIJA',
    currency: 'RSD', amount: 300, amount_rsd: 300, amount_eur: 2.54, exchange_rate: 1, eur_rate: 118,
    status: 'posted', reference_number: null, model: null, account_number: null,
  }
  const reopen = async (transactions: any[] = [{ ...SAVED }]) => {
    mockState.tables.transactions = transactions
    mockState.tables.import_logs = [{ ...LOG }]
    render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={LOG} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe('KANCELARIJA'))
  }
  const save = async () => {
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning() || screen.queryByText(/Izvod je sačuvan/)?.textContent || '').not.toBe(''))
  }

  it('a row added, paying the indexed bill, is settled at the rate of its date and books its difference', async () => {
    await reopen()
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    await typeLine('11800', 1)
    await save()
    expect(warning()).toBe('')

    const links = inserts('invoice_transaction_links')
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ invoice_id: 'inv-ix', allocated_amount: 11700 })
    const payment = inserts('transactions').find((t: any) => t.type === 'invoice_payment')
    expect(diffRows()).toHaveLength(1)
    expect(diffRows()[0]).toMatchObject({
      tx_subtype: 'expense', amount: 100, amount_rsd: 100, amount_eur: 0.85, cf_type: 'accrual',
      index_difference_of_tx: payment.id, index_difference_of_invoice: 'inv-ix',
    })
  })

  it('a link it still owes, with no rate on the next try: refused before anything is written', async () => {
    await reopen()
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    await typeLine('11800', 1)
    // The first try books the payment, and its link is refused: the row owes it.
    mockState.linkError = { message: 'veza odbijena' }
    await save()
    expect(warning()).toMatch(/veza odbijena/)
    mockState.linkError = null
    const before = mockState.log.filter(l => l.kind !== 'rpc').length

    mockEur = null
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning()).toMatch(/Faktura IX-71 je vezana za EUR, a kurs EUR za 04\.03\.2026\. nije dostupan.* Ništa nije promenjeno\./))
    expect(mockState.log.filter(l => l.kind !== 'rpc').length).toBe(before)
  })
})
