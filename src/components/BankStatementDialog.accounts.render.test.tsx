import React from 'react'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import BankStatementDialog from './BankStatementDialog'

// ── The account a typed statement goes on, and its lines ────────────────────
//
// A statement typed in by hand is put on the company account chosen beside
// the bank: every row is written as a line on that account (record_statement)
// before any booking, and each bank-line booking points at its line. A bank
// with no account in Settings posts as before. Reopened, the statement keeps
// its lines in step: a saved row is corrected in the entry dialog (stubbed
// here), and when it is saved there a reclassified row leaves its line alone
// while a new figure, box or date rewrites it; a removed row of a typed
// statement takes its line, and a row added to it gets a line on the
// statement's account. Every account, name and figure here is invented.

type Write = { table: string; op: string; payload: any; filters: [string, any][] }
const mockState = {
  tables: {} as Record<string, any[]>,
  writes: [] as Write[],
  seq: 0,
  /** An rpc's answer by name; record_statement answers one line per row by default. */
  rpc: {} as Record<string, (args: any) => { data: any; error: any }>,
  /** An insert refused: the error, or null to let it through. */
  insertError: (_table: string, _payload: any): any => null,
  /** A delete that removes nothing (refused by RLS): true for those. */
  deleteRemovesNothing: (_table: string): boolean => false,
  /** An update of this table matches no row (as RLS or a vanished row would). */
  updateMatchesNothing: (_table: string): boolean => false,
  /** A read of this table is refused. */
  readError: {} as Record<string, { message: string }>,
}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false }
    // An `.in` filter is stored with a third element, and matches any of its values.
    const matches = (r: any) => st.filters.every(([c, v, k]: [string, any, string?]) => (k === 'in' ? v.includes(r[c]) : r[c] === v))
    const settle = () => {
      const all = mockState.tables[table] || []
      if (st.op === 'insert') {
        mockState.writes.push({ table, op: 'insert', payload: st.payload, filters: st.filters })
        const error = mockState.insertError(table, st.payload)
        if (error) return { data: null, error }
        const made = ([] as any[]).concat(st.payload).map(p => ({ id: `${table}-new-${++mockState.seq}`, ...p }))
        mockState.tables[table] = [...all, ...made]
        return { data: st.single ? made[0] : made, error: null }
      }
      if (st.op === 'update') {
        mockState.writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        if (mockState.updateMatchesNothing(table)) return { data: [], error: null }
        mockState.tables[table] = all.map((r: any) => (matches(r) ? { ...r, ...st.payload } : r))
        return { data: mockState.tables[table].filter(matches), error: null }
      }
      if (st.op === 'delete') {
        mockState.writes.push({ table, op: 'delete', payload: null, filters: st.filters })
        const id = st.filters.find(([c]: [string, any]) => c === 'id')?.[1]
        return { data: mockState.deleteRemovesNothing(table) ? [] : [{ id }], error: null }
      }
      if (mockState.readError[table]) return { data: null, error: mockState.readError[table] }
      const rows = all.filter(matches)
      if (st.single) return { data: rows[0] ?? null, error: null }
      return { data: rows, count: rows.length, error: null }
    }
    const b: any = {}
    b.in = (col: string, vals: any[]) => { st.filters.push([col, vals, 'in']); return b }
    for (const m of ['select', 'neq', 'is', 'gt', 'gte', 'lt', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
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
      rpc: async (fn: string, args: any) => {
        mockState.writes.push({ table: fn, op: 'rpc', payload: args, filters: [] })
        const answer = mockState.rpc[fn]
        if (answer) return answer(args)
        if (fn === 'record_statement') {
          return { data: { ids: args.p_lines.map((_: any, i: number) => 'line-' + i), inserted: args.p_lines.length }, error: null }
        }
        return { data: null, error: null }
      },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = { companies: [{ id: 'co', name: 'Firma Primer doo' }], defaultCompany: { id: 'co', name: 'Firma Primer doo' }, showPicker: false, loading: false }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => ({ useSystemCategories: () => ({ map: {}, loading: false }) }))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [] }))
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => [] }))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)

/**
 * The entry dialog, reduced to what it reports. `stub-save` runs what the
 * test put in `__dialogSaves` (the dialog's own writes, done to the mocked
 * tables), reports `__nextSave`, and closes, as the real dialog does.
 */
jest.mock('./TransactionDialog', () => {
  const R = require('react')
  return {
    __esModule: true,
    default: function TransactionDialogStub(p: any) {
      return R.createElement('div', { 'data-testid': 'transaction-dialog', 'data-lock': JSON.stringify(p.lockAccount ?? null) },
        R.createElement('button', {
          onClick: () => {
            const g = globalThis as any
            if (g.__dialogSaves) g.__dialogSaves()
            p.onSaved(g.__nextSave)
            p.onClose()
          },
        }, 'stub-save'))
    },
  }
})

const account = (o: Record<string, any> = {}) => ({
  id: 'a1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer', account_number: '105-0000000000001-11',
  currency: 'RSD', is_primary: true, opening_balance: 0, opening_balance_set: false, ...o,
})

beforeEach(() => {
  mockState.writes.length = 0
  mockState.seq = 0
  mockState.rpc = {}
  mockState.insertError = () => null
  mockState.deleteRemovesNothing = () => false
  mockState.updateMatchesNothing = () => false
  mockState.readError = {}
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  mockState.tables = {
    banks: [{ id: 'b1', name: 'Banka Primer', company_id: 'co', currency: 'RSD' }],
    company_bank_accounts: [account()],
    partners: [], partner_accounts: [],
    pl_categories: [{ id: 'c1', name: 'Kancelarija', sort_order: 1 }],
    pl_subcategories: [],
    departments: [{ id: 'd1', name: 'Uprava', sort_order: 1 }],
    v_invoice_status: [], transactions: [], passthrough: [], credits: [], credit_installments: [],
    invoices: [], invoice_transaction_links: [], pl_splits: [], import_logs: [],
    feature_flags: [], closed_periods: [], statement_lines: [], statement_bank_balances: [],
  }
})

const inserts = (table: string) => mockState.writes.filter(w => w.table === table && w.op === 'insert').map(w => w.payload)
const writesOf = (table: string, op: string) => mockState.writes.filter(w => w.table === table && w.op === op)
const rpcs = (fn: string) => mockState.writes.filter(w => w.table === fn && w.op === 'rpc').map(w => w.payload)
const order = () => mockState.writes.map(w => w.op === 'rpc' ? w.table : `${w.op}:${w.table}`)

const cell = (placeholder: string, index = 0) =>
  screen.getAllByPlaceholderText(placeholder)[index] as HTMLInputElement
const header = (index = 0) => cell('Opis', index).parentElement as HTMLElement
const accountSelect = () => screen.getByLabelText(/Račun firme/) as HTMLSelectElement

/**
 * Open the index-th saved row in the entry dialog (stubbed), let the dialog
 * save `patch` onto the stored row, and report it saved where it was.
 */
const dialogSaves = async (id: string, patch: Record<string, unknown>, index = 0) => {
  fireEvent.click(header(index))
  await screen.findByTestId('transaction-dialog')
  const g = globalThis as any
  g.__dialogSaves = () => {
    mockState.tables.transactions = mockState.tables.transactions.map((t: any) => (t.id === id ? { ...t, ...patch } : t))
  }
  g.__nextSave = { table: 'transactions', id }
  fireEvent.click(screen.getByText('stub-save'))
  await waitFor(() => expect(screen.queryByTestId('transaction-dialog')).toBeNull())
}

const warning = () => {
  const box = Array.from(document.querySelectorAll('div'))
    .find(d => (d.textContent || '').startsWith('⚠️ '))
  return box ? (box.textContent || '').replace('⚠️ ', '') : ''
}

const openDialog = async () => {
  render(<BankStatementDialog onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Banka Primer')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
}

const typeRow = (index: number, o: { date: string; opis: string; isplata?: string; uplata?: string; currency?: string }) => {
  fireEvent.change(header(index).querySelector('input[type="date"]')!, { target: { value: o.date } })
  fireEvent.change(cell('Opis', index), { target: { value: o.opis } })
  if (o.isplata) fireEvent.change(cell('Isplata', index), { target: { value: o.isplata } })
  if (o.uplata) fireEvent.change(cell('Uplata', index), { target: { value: o.uplata } })
  if (o.currency) fireEvent.change(header(index).querySelector('select')!, { target: { value: o.currency } })
}

/** Two rows: an isplata of 1500 and an uplata of 9000, on statement 12. */
const twoRows = () => {
  fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '12' } })
  typeRow(0, { date: '2026-11-03', opis: 'Placanje robe', isplata: '1500' })
  typeRow(1, { date: '2026-11-04', opis: 'Uplata kupca', uplata: '9000' })
}

const post = async () => {
  fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
  await waitFor(() =>
    expect(Boolean(screen.queryByText(/^(Izvod je proknjižen|Izvod nije zapisan|Ništa nije proknjiženo)\.$/)) || warning() !== '').toBe(true))
}

/** Every write, and every rpc but the books-start read the dialog makes when it opens. */
const NOTHING_WRITTEN = () => mockState.writes.filter(w => !(w.op === 'rpc' && w.table === 'books_start'))

// ── Posting a typed statement ───────────────────────────────────────────────

describe('a typed statement goes on the account chosen beside the bank', () => {
  it('preselects the only RSD account and writes the lines before the bookings', async () => {
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(screen.getByText('Izvod je proknjižen.')).toBeInTheDocument()

    const rs = rpcs('record_statement')
    expect(rs).toHaveLength(1)
    expect(rs[0]).toMatchObject({ p_company_account_id: 'a1', p_import_batch_id: 'batch-1', p_cover: null })
    expect(rs[0].p_lines.map((l: any) => l.amount)).toEqual([-1500, 9000])
    expect(rs[0].p_lines.map((l: any) => [l.statement_number, l.date])).toEqual([['12', '2026-11-03'], ['12', '2026-11-04']])
    const tx = inserts('transactions')
    expect(tx).toHaveLength(2)
    expect(rs[0].p_lines.map((l: any) => l.key)).toEqual(tx.map(t => t.import_hash))
    expect(tx.map(t => t.statement_line_id)).toEqual(['line-0', 'line-1'])
    expect(inserts('import_logs')).toEqual([expect.objectContaining({ company_account_id: 'a1', filing_ref: 'batch-1' })])

    const o = order()
    expect(o.indexOf('record_statement')).toBeLessThan(o.indexOf('insert:transactions'))
    expect(o.indexOf('insert:import_logs')).toBe(o.length - 1 - [...o].reverse().findIndex(x => x.startsWith('insert:')))
  })

  it('refuses a row in EUR on the RSD account', async () => {
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    typeRow(1, { date: '2026-11-04', opis: 'Uplata kupca', currency: 'EUR' })
    await post()
    expect(warning()).toBe('Stavka 2 je u valuti EUR, a račun 105-0000000000001-11 vodi se u RSD. Ništa nije sačuvano.')
    expect(NOTHING_WRITTEN()).toEqual([])
  })

  it('two RSD accounts: nothing preselected, posting refused (Review Focus 5)', async () => {
    mockState.tables.company_bank_accounts = [account(), account({ id: 'a2', account_number: '105-0000000000002-22', is_primary: false })]
    await openDialog()
    await screen.findByText('105-0000000000002-22 · RSD')
    expect(accountSelect().value).toBe('')
    twoRows()
    await post()
    expect(warning()).toBe('Izaberite račun firme na koji ide ovaj izvod. Ništa nije sačuvano.')
    expect(NOTHING_WRITTEN()).toEqual([])

    fireEvent.change(accountSelect(), { target: { value: 'a2' } })
    await post()
    expect(rpcs('record_statement')[0].p_company_account_id).toBe('a2')
    expect(inserts('import_logs')[0].company_account_id).toBe('a2')
  })

  it('a bank with no account posts as before', async () => {
    mockState.tables.company_bank_accounts = []
    await openDialog()
    expect(await screen.findByText('Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.')).toBeInTheDocument()
    twoRows()
    await post()
    expect(screen.getByText('Izvod je proknjižen.')).toBeInTheDocument()
    expect(rpcs('record_statement')).toEqual([])
    for (const w of mockState.writes.filter(x => x.op === 'insert')) {
      for (const p of ([] as any[]).concat(w.payload)) {
        expect(p).not.toHaveProperty('statement_line_id')
        expect(p).not.toHaveProperty('company_account_id')
      }
    }
  })

  it('an account of another company is not offered', async () => {
    mockState.tables.company_bank_accounts = [account({ company_id: 'other' })]
    await openDialog()
    expect(await screen.findByText('Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.')).toBeInTheDocument()
    expect(screen.queryByLabelText(/Račun firme/)).toBeNull()
  })

  it('a row already booked gets no second line, and the other row its own', async () => {
    const hashOf0 = JSON.stringify(['co', 'b1', '12', 0, '2026-11-03', '1500', '', 'RSD', 'Placanje robe', '', ''])
    mockState.tables.transactions = [{ id: 'old', import_hash: hashOf0 }]
    mockState.insertError = (table, p) => table === 'transactions' && p.import_hash === hashOf0 ? { code: '23505', message: 'duplicate' } : null
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    const rs = rpcs('record_statement')
    expect(rs[0].p_lines.map((l: any) => l.amount)).toEqual([9000])
    const booked = inserts('transactions').filter(t => t.import_hash !== hashOf0)
    expect(booked).toEqual([expect.objectContaining({ statement_line_id: 'line-0', note: 'Uplata kupca' })])
  })

  it('the lines refused: nothing is booked', async () => {
    mockState.rpc.record_statement = () => ({ data: null, error: { message: 'neki razlog' } })
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(warning()).toBe('Redovi izvoda nisu zapisani: neki razlog. Ništa nije sačuvano.')
    expect(inserts('transactions')).toEqual([])
    expect(inserts('import_logs')).toEqual([])
  })

  it('a booking refused partway takes the post back: bookings, then lines, and no record', async () => {
    mockState.insertError = (table, p) => table === 'transactions' && p.note === 'Uplata kupca' ? { message: 'Baza je odbila red.' } : null
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(warning()).toBe('Knjiženje je prekinuto: Baza je odbila red. Ništa nije sačuvano.')
    expect(rpcs('delete_statement_cascade')).toEqual([{ p_batch_id: 'batch-1', p_deleted_by: null }])
    expect(rpcs('abandon_statement_batch')).toEqual([{ p_batch: 'batch-1' }])
    const o = order()
    expect(o.indexOf('delete_statement_cascade')).toBeLessThan(o.indexOf('abandon_statement_batch'))
    expect(inserts('import_logs')).toEqual([])
  })

  it('a refusal before the first booking only gives the lines up', async () => {
    mockState.insertError = (table) => table === 'transactions' ? { message: 'Baza je odbila red.' } : null
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(rpcs('delete_statement_cascade')).toEqual([])
    expect(rpcs('abandon_statement_batch')).toEqual([{ p_batch: 'batch-1' }])
    expect(inserts('import_logs')).toEqual([])
  })

  it('a failed post that cannot be taken back is recorded, for an administrator or owner to delete', async () => {
    mockState.insertError = (table, p) => table === 'transactions' && p.note === 'Uplata kupca' ? { message: 'Baza je odbila red.' } : null
    mockState.rpc.delete_statement_cascade = () => ({ data: null, error: { message: 'Samo administrator ili vlasnik briše izvod.' } })
    mockState.rpc.abandon_statement_batch = () => ({ data: null, error: { message: 'Izvod ima proknjižene stavke' } })
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(warning()).toBe('Knjiženje je prekinuto: Baza je odbila red. Već upisano nije moglo da se ukloni: '
      + 'Samo administrator ili vlasnik briše izvod. Izvod ima proknjižene stavke.'
      + ' Izvod je zato proknjižen samo delimično i zapisan je među prethodnim uvozima: administrator ili vlasnik treba da ga obriše preko „Obriši izvod“, a zatim da se izvod ponovo proknjiži.')
    expect(inserts('import_logs')).toEqual([expect.objectContaining({
      company_account_id: 'a1', filing_ref: 'batch-1', row_count: 1, import_type: 'manual_statement',
      note: 'Knjiženje prekinuto, izvod je proknjižen samo delimično (stavki: 1)',
    })])
    const o = order()
    expect(o.indexOf('abandon_statement_batch')).toBeLessThan(o.indexOf('insert:import_logs'))
  })

  it('a second click while posting writes nothing twice', async () => {
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    const button = screen.getByText(/^Proknjiži \(\d+\)$/)
    fireEvent.click(button)
    fireEvent.click(button)
    await screen.findByText('Izvod je proknjižen.')
    expect(rpcs('record_statement')).toHaveLength(1)
    expect(inserts('transactions')).toHaveLength(2)
  })
})

// ── A posted statement, reopened (Review Focus 3) ───────────────────────────

describe('a reopened statement keeps its lines', () => {
  const BATCH = 'batch-old'
  const stored = (over: Record<string, unknown>): any => ({
    import_batch_id: BATCH, partner_id: null, statement_number: '7',
    currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, type: 'direct', status: 'posted',
    is_advance: false, pl_impact: true,
    reference_number: null, model: null, account_number: null, revenue_stream: null,
    pl_subcategory: null, dept_subcategory: null, expense_description: null, project_id: null,
    cf_type: null, cf_frequency: null, cf_next_month_est: null,
    ...over,
  })
  const COST = stored({
    id: 'tx-1', note: 'Placanje robe', transaction_date: '2026-11-03', tx_subtype: 'expense',
    amount: 1500, amount_rsd: 1500, amount_eur: 12.8, pl_category: 'Kancelarija', department: 'Uprava',
    statement_line_id: 'l1',
  })
  const INCOME = stored({
    id: 'tx-2', note: 'Uplata kupca', transaction_date: '2026-11-04', tx_subtype: 'revenue',
    amount: 9000, amount_rsd: 9000, amount_eur: 76.79, statement_line_id: 'l2',
  })

  const reopen = async (log: Record<string, unknown> = {}) => {
    mockState.tables.transactions = [COST, INCOME]
    mockState.tables.statement_lines = [{ id: 'l1', import_batch_id: BATCH, amount: -1500, statement_date: '2026-11-03' }, { id: 'l2', import_batch_id: BATCH, amount: 9000, statement_date: '2026-11-04' }]
    const editLog = {
      id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1',
      file_name: 'Izvod #7', import_type: 'manual_statement', note: '', default_currency: 'RSD',
      company_account_id: 'a1', ...log,
    }
    mockState.tables.import_logs = [editLog]
    render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={editLog} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe('Placanje robe'))
  }
  const save = async () => {
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() =>
      expect(Boolean(screen.queryByText(/Izvod je sačuvan/)) || warning() !== '').toBe(true))
  }
  const addedRow = (o: { uplata?: string; currency?: string } = {}) => {
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    typeRow(2, { date: '2026-11-05', opis: 'Kamata', uplata: o.uplata ?? '250', currency: o.currency })
  }
  const lineWrites = () => mockState.writes.filter(w => w.table === 'statement_lines')

  it('shows the statement\'s account, and does not let it be changed', async () => {
    await reopen()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    expect(accountSelect()).toBeDisabled()
  })

  it('a row reclassified in the entry dialog does not touch its line', async () => {
    await reopen()
    await dialogSaves('tx-1', { pl_category: 'Reprezentacija' })
    await waitFor(() => expect(writesOf('import_logs', 'update')).toHaveLength(1))
    expect(lineWrites()).toEqual([])
    expect(warning()).toBe('')
  })

  it('a figure corrected in the entry dialog rewrites the line', async () => {
    await reopen()
    await dialogSaves('tx-1', { amount: 1600, amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { amount: -1600 }, filters: [['id', 'l1']] }])
    expect(cell('Isplata', 0).value).toBe('1600')
    expect(warning()).toBe('')
  })

  it('a date corrected in the entry dialog moves the line', async () => {
    await reopen()
    await dialogSaves('tx-2', { transaction_date: '2026-11-06' }, 1)
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { statement_date: '2026-11-06' }, filters: [['id', 'l2']] }])
  })

  it('a line the correction matches nothing on is said, with how to put it right (m2)', async () => {
    await reopen()
    mockState.updateMatchesNothing = (table) => table === 'statement_lines'
    await dialogSaves('tx-1', { amount: 1600, amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(warning()).toBe('Stavka je sačuvana, ali red izvoda nije ispravljen (nijedan red izvoda nije izmenjen). '
      + 'Otvorite stavku ponovo i potvrdite je pre zatvaranja izvoda.'))
  })

  it('a line that is gone is said', async () => {
    await reopen()
    mockState.tables.statement_lines = []
    await dialogSaves('tx-1', { amount: 1600, amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(warning()).toBe('Stavka je sačuvana, ali red izvoda nije pronađen, pa nije ispravljen.'))
  })

  it('a row added to the statement gets its line on the statement\'s account', async () => {
    await reopen()
    addedRow()
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    const rs = rpcs('record_statement')
    expect(rs).toHaveLength(1)
    expect(rs[0]).toMatchObject({ p_company_account_id: 'a1', p_import_batch_id: BATCH, p_cover: null })
    // A typed row has no natural key: the dialog gives it one, kept across retries.
    expect(rs[0].p_lines).toEqual([{ key: expect.stringMatching(/^rucno:.+/), statement_number: '7', date: '2026-11-05', amount: 250 }])
    expect(inserts('transactions')).toEqual([expect.objectContaining({ statement_line_id: 'line-0', import_batch_id: BATCH, note: 'Kamata' })])
  })

  it('a save tried again sends the added row\'s line under the same key, and does not leave a line behind', async () => {
    let refuse = true
    mockState.insertError = (table) => table === 'transactions' && refuse ? { message: 'Baza je odbila red.' } : null
    await reopen()
    addedRow()
    await save()
    expect(warning()).toBe('Greška: Baza je odbila red.')
    // The line this attempt wrote has no booking: it is taken back.
    expect(writesOf('statement_lines', 'delete').map(w => w.filters)).toEqual([[['id', 'line-0']]])

    refuse = false
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    const rs = rpcs('record_statement')
    expect(rs).toHaveLength(2)
    expect(rs[1].p_lines[0].key).toBe(rs[0].p_lines[0].key)
  })

  it('a line that could not be taken back is taken over by the next save, at what the row says then', async () => {
    let refuse = true
    mockState.insertError = (table) => table === 'transactions' && refuse ? { message: 'Baza je odbila red.' } : null
    mockState.deleteRemovesNothing = (table) => table === 'statement_lines'
    await reopen()
    addedRow()
    await save()
    expect(warning()).toBe('Greška: Baza je odbila red. Red izvoda dodate stavke ostao je zapisan na računu; sačuvajte izmenu ponovo i stavka će ga preuzeti.')

    refuse = false
    // The same key is already on the account: the line written before answers.
    mockState.rpc.record_statement = () => ({ data: { ids: ['line-kept'], inserted: 0 }, error: null })
    fireEvent.change(cell('Uplata', 2), { target: { value: '260' } })
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(writesOf('statement_lines', 'update')).toEqual([expect.objectContaining({
      payload: { statement_date: '2026-11-05', amount: 260, statement_number: '7' }, filters: [['id', 'line-kept']],
    })])
    expect(inserts('transactions').slice(-1)).toEqual([expect.objectContaining({ statement_line_id: 'line-kept' })])
  })

  it('refuses an added row in EUR on the RSD account', async () => {
    await reopen()
    addedRow({ currency: 'EUR' })
    await save()
    expect(warning()).toBe('Stavka 3 je u valuti EUR, a račun 105-0000000000001-11 vodi se u RSD. Ništa nije promenjeno.')
    expect(NOTHING_WRITTEN()).toEqual([])
  })

  it('removing a row of a manual statement deletes its line', async () => {
    await reopen()
    fireEvent.click(within(header(0)).getByText('×'))
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(writesOf('statement_lines', 'delete').map(w => w.filters)).toEqual([[['id', 'l1']]])
    const o = order()
    expect(o.indexOf('soft_delete_row')).toBeLessThan(o.indexOf('delete:statement_lines'))
  })

  it('removing a row of a file statement keeps its line', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    fireEvent.click(within(header(0)).getByText('×'))
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(rpcs('soft_delete_row')).toHaveLength(1)
    expect(writesOf('statement_lines', 'delete')).toEqual([])
  })

  it('a file statement\'s line keeps its own date when only the figure changed', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    await dialogSaves('tx-1', { amount: 1600, amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { amount: -1600 }, filters: [['id', 'l1']] }])
  })

  it('a statement with no account says its edits do not move the balance', async () => {
    await reopen({ company_account_id: null })
    expect(screen.getByText('Ovaj izvod nije vezan za račun firme, pa izmene i dodate stavke ne pomeraju stanje po računima.')).toBeInTheDocument()
    addedRow()
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(rpcs('record_statement')).toEqual([])
    expect(inserts('transactions')).toHaveLength(1)
    expect(inserts('transactions')[0]).not.toHaveProperty('statement_line_id')
  })
})

// ── Fix round 1 ─────────────────────────────────────────────────────────────

// ── Fix round of the statement editor port (controller's rulings) ──────────

describe('a saved row corrected in the entry dialog, and its line', () => {
  const BATCH = 'batch-old'
  const stored = (over: Record<string, unknown>): any => ({
    import_batch_id: BATCH, partner_id: null, statement_number: '7',
    currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, type: 'direct', status: 'posted',
    is_advance: false, pl_impact: true, reference_number: null, model: null, account_number: null,
    revenue_stream: null, pl_subcategory: null, dept_subcategory: null, expense_description: null, project_id: null,
    cf_type: null, cf_frequency: null, cf_next_month_est: null, ...over,
  })
  const COST = stored({
    id: 'tx-1', note: 'Placanje robe', transaction_date: '2026-11-03', tx_subtype: 'expense',
    amount: 1500, amount_rsd: 1500, amount_eur: 12.8, pl_category: 'Kancelarija', department: 'Uprava', statement_line_id: 'l1',
  })
  const INCOME = stored({
    id: 'tx-2', note: 'Uplata kupca', transaction_date: '2026-11-04', tx_subtype: 'revenue',
    amount: 9000, amount_rsd: 9000, amount_eur: 76.79, statement_line_id: 'l2',
  })
  const PT_IN = {
    id: 'pt-1', import_batch_id: BATCH, company_id: 'co', bank_id: 'b1', partner_id: null, direction: 'in',
    status: 'unpaired', transaction_date: '2026-11-05', period_month: '2026-11', currency: 'RSD',
    amount: 700, amount_rsd: 700, amount_eur: 5.97, note: 'Prolaz', statement_line_id: 'l3',
  }
  const reopen = async (log: Record<string, unknown> = {}, passthrough: any[] = [PT_IN]) => {
    mockState.tables.transactions = [COST, INCOME]
    mockState.tables.passthrough = passthrough
    mockState.tables.statement_lines = [
      { id: 'l1', import_batch_id: BATCH, amount: -1500, statement_date: '2026-11-03' }, { id: 'l2', import_batch_id: BATCH, amount: 9000, statement_date: '2026-11-04' }, { id: 'l3', import_batch_id: BATCH, amount: 700, statement_date: '2026-11-05' },
    ]
    const editLog = {
      id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1', file_name: 'Izvod #7',
      import_type: 'manual_statement', note: '', default_currency: 'RSD', company_account_id: 'a1', ...log,
    }
    mockState.tables.import_logs = [editLog]
    render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={editLog} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe('Placanje robe'))
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
  }
  const lineWrites = () => mockState.writes.filter(w => w.table === 'statement_lines')
  /** As `reopen`, keeping the transactions the test has put in place. */
  const reopenKeeping = async (log: Record<string, unknown> = {}) => {
    const kept = mockState.tables.transactions
    mockState.tables.passthrough = [PT_IN]
    mockState.tables.statement_lines = [{ id: 'l1', import_batch_id: BATCH, amount: -1500, statement_date: '2026-11-03' }, { id: 'l2', import_batch_id: BATCH, amount: 9000, statement_date: '2026-11-04' }, { id: 'l3', import_batch_id: BATCH, amount: 700, statement_date: '2026-11-05' }]
    const editLog = {
      id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1', file_name: 'Izvod #7',
      import_type: 'manual_statement', note: '', default_currency: 'RSD', company_account_id: 'a1', ...log,
    }
    mockState.tables.import_logs = [editLog]
    mockState.tables.transactions = kept
    render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={editLog} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe('Placanje robe'))
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
  }
  /** Let the dialog save onto a table of its choosing and report it. */
  const dialogSavesIn = async (index: number, table: 'transactions' | 'passthrough', id: string, write: () => void) => {
    fireEvent.click(header(index))
    await screen.findByTestId('transaction-dialog')
    const g = globalThis as any
    g.__dialogSaves = write
    g.__nextSave = { table, id }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(screen.queryByTestId('transaction-dialog')).toBeNull())
  }

  it('opens the dialog with the company, bank and the account\'s currency locked', async () => {
    await reopen()
    fireEvent.click(header(0))
    const d = await screen.findByTestId('transaction-dialog')
    expect(JSON.parse(d.getAttribute('data-lock') as string)).toEqual({ currency: 'RSD' })
  })

  it('a row in another currency than the account does not rewrite the line, and says so (I1)', async () => {
    await reopen()
    await dialogSaves('tx-1', { currency: 'EUR', amount: 20, amount_rsd: 2344, amount_eur: 20 })
    await waitFor(() => expect(warning()).toBe('Stavka je sačuvana, ali valuta stavke (EUR) nije valuta računa (RSD), pa red izvoda nije ispravljen.'))
    expect(lineWrites()).toEqual([])
  })

  it('an uplata reclassified as an expense keeps its line on a typed statement (I2)', async () => {
    await reopen()
    await dialogSaves('tx-2', { tx_subtype: 'expense' }, 1)
    await waitFor(() => expect(writesOf('import_logs', 'update')).toHaveLength(1))
    expect(lineWrites()).toEqual([])
  })

  it('an uplata reclassified with a new figure keeps the bank\'s plus on a file statement (I2)', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    await dialogSaves('tx-2', { tx_subtype: 'expense', amount: 9500, amount_rsd: 9500, amount_eur: 81.06 }, 1)
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { amount: 9500 }, filters: [['id', 'l2']] }])
  })

  it('a pass-through turned from UPLATA to ISPLATA keeps its line (I2)', async () => {
    await reopen()
    await dialogSavesIn(2, 'passthrough', 'pt-1', () => {
      mockState.tables.passthrough = mockState.tables.passthrough.map((r: any) => ({ ...r, direction: 'out' }))
    })
    await waitFor(() => expect(writesOf('import_logs', 'update')).toHaveLength(1))
    expect(lineWrites()).toEqual([])
    expect(cell('Isplata', 2).value).toBe('700')
  })

  it('a row moved to pass-through keeps its line, the line is corrected, and × then takes it (7)', async () => {
    await reopen()
    await dialogSavesIn(0, 'passthrough', 'pt-m', () => {
      mockState.tables.passthrough = [...mockState.tables.passthrough, {
        ...PT_IN, id: 'pt-m', direction: 'out', transaction_date: '2026-11-03', amount: 1600, amount_rsd: 1600,
        amount_eur: 13.65, note: 'Placanje robe', statement_line_id: 'l1',
      }]
    })
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { amount: -1600 }, filters: [['id', 'l1']] }])
    fireEvent.click(within(header(0)).getByText('×'))
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText(/Izvod je sačuvan/)
    expect(rpcs('soft_delete_row')).toEqual([{ p_table: 'passthrough', p_id: 'pt-m', p_deleted_by: null }])
    expect(writesOf('statement_lines', 'delete').map(w => w.filters)).toEqual([[['id', 'l1']]])
  })

  it('a read-back that fails says the line and dates may be uncorrected and how to fix it (I3)', async () => {
    await reopen()
    const g = globalThis as any
    fireEvent.click(header(0))
    await screen.findByTestId('transaction-dialog')
    g.__dialogSaves = () => { mockState.tables.transactions = mockState.tables.transactions.filter((t: any) => t.id !== 'tx-1') }
    g.__nextSave = { table: 'transactions', id: 'tx-1' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toBe('Stavka je sačuvana, ali ovde nije mogla ponovo da se prikaže: stavka tx-1 nije mogla ponovo da se pročita. '
      + 'Red izvoda i datumi izvoda možda nisu ispravljeni — otvorite stavku ponovo i potvrdite je pre zatvaranja izvoda.'))
    expect(lineWrites()).toEqual([])
  })

  it('a line write that fails is tried again on the next confirm (I3)', async () => {
    await reopen()
    mockState.updateMatchesNothing = (table) => table === 'statement_lines'
    await dialogSaves('tx-1', { amount: 1600, amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(warning()).toBe('Stavka je sačuvana, ali red izvoda nije ispravljen (nijedan red izvoda nije izmenjen). '
      + 'Otvorite stavku ponovo i potvrdite je pre zatvaranja izvoda.'))
    expect(cell('Isplata', 0).value).toBe('1600')

    // The line still says -1500, so the next confirm writes it.
    mockState.updateMatchesNothing = () => false
    await dialogSaves('tx-1', {})
    await waitFor(() => expect(lineWrites()).toHaveLength(2))
    expect(lineWrites()[1]).toEqual({ table: 'statement_lines', op: 'update', payload: { amount: -1600 }, filters: [['id', 'l1']] })
  })

  // ── Round 2: the line, not the grid, says what the bank printed ──
  const lineOf = (id: string) => mockState.tables.statement_lines.find((l: any) => l.id === id)

  it('reclassified, then given a new date, the uplata line keeps its plus and only moves (typed)', async () => {
    await reopen()
    await dialogSaves('tx-2', { tx_subtype: 'expense' }, 1)
    await waitFor(() => expect(writesOf('import_logs', 'update')).toHaveLength(1))
    expect(lineWrites()).toEqual([])
    await dialogSaves('tx-2', { transaction_date: '2026-11-06' }, 1)
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ statement_date: '2026-11-06' })
    expect(lineOf('l2')).toMatchObject({ amount: 9000, statement_date: '2026-11-06' })
  })

  it('reclassified, then given a new figure, the uplata line keeps its plus (typed)', async () => {
    await reopen()
    await dialogSaves('tx-2', { tx_subtype: 'expense' }, 1)
    await waitFor(() => expect(writesOf('import_logs', 'update')).toHaveLength(1))
    await dialogSaves('tx-2', { amount: 9500, amount_rsd: 9500, amount_eur: 81.06 }, 1)
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ amount: 9500 })
  })

  it('reopened after a reclassification, a correction keeps the line\'s plus (typed)', async () => {
    mockState.tables.transactions = [COST, { ...INCOME, tx_subtype: 'expense' }]
    await reopenKeeping()
    await dialogSaves('tx-2', { amount: 9500, amount_rsd: 9500, amount_eur: 81.06, transaction_date: '2026-11-06' }, 1)
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ statement_date: '2026-11-06', amount: 9500 })
  })

  it('on a file statement: reclassified, a later date writes nothing and a later figure keeps the plus', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    await dialogSaves('tx-2', { tx_subtype: 'expense' }, 1)
    await waitFor(() => expect(writesOf('import_logs', 'update')).toHaveLength(1))
    await dialogSaves('tx-2', { transaction_date: '2026-11-06' }, 1)
    await waitFor(() => expect(writesOf('import_logs', 'update')).toHaveLength(2))
    expect(lineWrites()).toEqual([])
    await dialogSaves('tx-2', { amount: 9500, amount_rsd: 9500, amount_eur: 81.06 }, 1)
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ amount: 9500 })
  })

  it('on a file statement, reopened after a reclassification, a correction keeps the plus', async () => {
    mockState.tables.transactions = [COST, { ...INCOME, tx_subtype: 'expense' }]
    await reopenKeeping({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    await dialogSaves('tx-2', { amount: 9500, amount_rsd: 9500, amount_eur: 81.06, transaction_date: '2026-11-06' }, 1)
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ amount: 9500 })
  })

  // ── Round 3: only what this dialog changed reaches the line ──
  const SAID_AMOUNT = 'Iznos reda izvoda (-1.400,00 RSD) se razlikuje od iznosa stavke (-1.500,00 RSD) i nije menjan.'
  const SAID_TYPED = `Stavka je sačuvana. ${SAID_AMOUNT}`
  const SAID_FILE = `Stavka je sačuvana. ${SAID_AMOUNT}`
  const differingLine = () => {
    // The booking was corrected to 1500 from Transakcije; the line still says 1400.
    mockState.tables.statement_lines = mockState.tables.statement_lines.map((l: any) => (l.id === 'l1' ? { ...l, amount: -1400 } : l))
  }

  it('a classification-only confirm leaves a differing line as it is, and says so (typed)', async () => {
    await reopen()
    differingLine()
    await dialogSaves('tx-1', { pl_category: 'Reprezentacija' })
    await waitFor(() => expect(warning()).not.toBe(''))
    expect(lineWrites()).toEqual([])
    expect(warning()).toBe(SAID_TYPED)
  })

  it('a classification-only confirm leaves a file statement\'s printed figure as it is', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    differingLine()
    await dialogSaves('tx-1', { pl_category: 'Reprezentacija' })
    await waitFor(() => expect(warning()).not.toBe(''))
    expect(lineWrites()).toEqual([])
    expect(warning()).toBe(SAID_FILE)
  })

  it('a figure changed in this dialog is written, whatever the line said', async () => {
    await reopen()
    differingLine()
    await dialogSaves('tx-1', { amount: 1600, amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ amount: -1600 })
    expect(warning()).toBe('')
  })

  it('a correction owed since a read-back failed is written by a classification-only confirm', async () => {
    await reopen()
    const g = globalThis as any
    fireEvent.click(header(0))
    await screen.findByTestId('transaction-dialog')
    g.__dialogSaves = () => {
      mockState.tables.transactions = mockState.tables.transactions.map((t: any) => (t.id === 'tx-1' ? { ...t, amount: 1600, amount_rsd: 1600 } : t))
      mockState.readError = { transactions: { message: 'Čitanje nije uspelo.' } }
    }
    g.__nextSave = { table: 'transactions', id: 'tx-1' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toContain('otvorite stavku ponovo i potvrdite je'))
    expect(lineWrites()).toEqual([])
    mockState.readError = {}
    await dialogSaves('tx-1', {})
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ amount: -1600 })
  })

  it('a currency skipped and then put right writes the owed correction', async () => {
    await reopen()
    // A new figure, typed in the wrong currency: the line is skipped, and owed.
    await dialogSaves('tx-1', { currency: 'EUR', amount: 1600, amount_rsd: 187520, amount_eur: 1600 })
    await waitFor(() => expect(warning()).toContain('nije valuta računa'))
    expect(lineWrites()).toEqual([])
    // Only the currency is put right: the figure is as the last save left it,
    // so only the owed correction makes the line follow.
    await dialogSaves('tx-1', { currency: 'RSD', amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ amount: -1600 })
  })

  // ── Round 4: only the fields this dialog changed ──
  it('a date-only change over a figure that already differs writes the date only, and says the figure', async () => {
    await reopen()
    differingLine()
    await dialogSaves('tx-1', { transaction_date: '2026-11-05' })
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ statement_date: '2026-11-05' })
    expect(lineOf('l1')).toMatchObject({ amount: -1400, statement_date: '2026-11-05' })
    await waitFor(() => expect(warning()).toBe(SAID_TYPED))
  })

  it('a figure change over a stale date writes the figure only, and says the date', async () => {
    await reopen()
    mockState.tables.statement_lines = mockState.tables.statement_lines.map((l: any) => (l.id === 'l1' ? { ...l, statement_date: '2026-11-02' } : l))
    await dialogSaves('tx-1', { amount: 1600, amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ amount: -1600 })
    await waitFor(() => expect(warning()).toBe('Stavka je sačuvana. Datum reda izvoda (02.11.2026) se razlikuje od datuma stavke (03.11.2026) i nije menjan.'))
  })

  it('a date change owed after a failed write is written, and only the date', async () => {
    await reopen()
    differingLine()
    mockState.updateMatchesNothing = (table) => table === 'statement_lines'
    await dialogSaves('tx-1', { transaction_date: '2026-11-05' })
    await waitFor(() => expect(warning()).toContain('potvrdite je pre zatvaranja izvoda'))
    mockState.updateMatchesNothing = () => false
    await dialogSaves('tx-1', { pl_category: 'Reprezentacija' })
    await waitFor(() => expect(lineWrites()).toHaveLength(2))
    expect(lineWrites()[1].payload).toEqual({ statement_date: '2026-11-05' })
  })

  it('a date change after a failed read-back is written by the next confirm, and only the date', async () => {
    await reopen()
    differingLine()
    const g = globalThis as any
    fireEvent.click(header(0))
    await screen.findByTestId('transaction-dialog')
    g.__dialogSaves = () => {
      mockState.tables.transactions = mockState.tables.transactions.map((t: any) => (t.id === 'tx-1' ? { ...t, transaction_date: '2026-11-05' } : t))
      mockState.readError = { transactions: { message: 'Čitanje nije uspelo.' } }
    }
    g.__nextSave = { table: 'transactions', id: 'tx-1' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toContain('potvrdite je pre zatvaranja izvoda'))
    mockState.readError = {}
    await dialogSaves('tx-1', {})
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()[0].payload).toEqual({ statement_date: '2026-11-05' })
  })

  it('a row changed elsewhere after the statement was opened: a note-only confirm writes no line (final review, Minor 1)', async () => {
    await reopen()
    // Transakcije changes the figure after the grid was read; the dialog
    // opens on the row as it is now.
    mockState.tables.transactions = mockState.tables.transactions.map((t: any) => (t.id === 'tx-1' ? { ...t, amount: 1600, amount_rsd: 1600 } : t))
    await dialogSaves('tx-1', { note: 'Placanje robe, ispravljeno' })
    await waitFor(() => expect(warning()).not.toBe(''))
    expect(lineWrites()).toEqual([])
    expect(warning()).toBe('Stavka je sačuvana. Iznos reda izvoda (-1.500,00 RSD) se razlikuje od iznosa stavke (-1.600,00 RSD) i nije menjan.')
  })

  it('a classification-only confirm with the line unreadable does not ask for another confirm (round 4)', async () => {
    await reopen()
    const g = globalThis as any
    fireEvent.click(header(0))
    await screen.findByTestId('transaction-dialog')
    g.__dialogSaves = () => {
      mockState.tables.transactions = mockState.tables.transactions.map((t: any) => (t.id === 'tx-1' ? { ...t, pl_category: 'Reprezentacija' } : t))
    }
    g.__nextSave = { table: 'transactions', id: 'tx-1' }
    mockState.readError = { statement_lines: { message: 'Čitanje nije uspelo.' } }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toBe('Stavka je sačuvana, ali red izvoda nije pročitan (Čitanje nije uspelo.), pa nije proveren.'))
  })

  it('a new number with the lines unreadable still weighs the rows\' months (round 3)', async () => {
    mockState.tables.feature_flags = [{ name: 'period_lock', enabled: true }]
    await reopen({}, [{ ...PT_IN, transaction_date: '2026-10-30', period_month: '2026-10' }])
    mockState.tables.closed_periods = [{ company_id: 'co', period: '2026-10-01' }]
    mockState.readError = { statement_lines: { message: 'Čitanje nije uspelo.' } }
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning()).toContain('Period 2026-10 je zaključan za ovu firmu'))
    expect(writesOf('transactions', 'update')).toEqual([])
  })

  it('a new number weighs the lines\' own dates too (m1)', async () => {
    mockState.tables.feature_flags = [{ name: 'period_lock', enabled: true }]
    await reopen()
    // The line sits in October though its booking is in November.
    mockState.tables.statement_lines = mockState.tables.statement_lines.map((l: any) => (l.id === 'l1' ? { ...l, statement_date: '2026-10-31' } : l))
    mockState.tables.closed_periods = [{ company_id: 'co', period: '2026-10-01' }]
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning()).toContain('Period 2026-10 je zaključan za ovu firmu'))
    expect(lineWrites()).toEqual([])
  })

  it('a new number on a typed statement weighs the month of every row its lines reach (5)', async () => {
    mockState.tables.feature_flags = [{ name: 'period_lock', enabled: true }]
    // Only the pass-through sits in the closed month: no transactions row does.
    await reopen({}, [{ ...PT_IN, transaction_date: '2026-10-30', period_month: '2026-10' }])
    mockState.tables.closed_periods = [{ company_id: 'co', period: '2026-10-01' }]
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning()).toContain('Period 2026-10 je zaključan za ovu firmu'))
    expect(lineWrites()).toEqual([])
    expect(writesOf('transactions', 'update')).toEqual([])
  })

  it('a file statement: a new number does not weigh the pass-through month, its lines keep their number (5)', async () => {
    mockState.tables.feature_flags = [{ name: 'period_lock', enabled: true }]
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' }, [{ ...PT_IN, transaction_date: '2026-10-30', period_month: '2026-10' }])
    mockState.tables.closed_periods = [{ company_id: 'co', period: '2026-10-01' }]
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText(/Izvod je sačuvan/)
    expect(lineWrites()).toEqual([])
  })
})

describe('fix round 1: the post', () => {
  it('a refused statement record is said, and the post is not called finished', async () => {
    mockState.insertError = (table) => table === 'import_logs' ? { message: 'zapis odbijen' } : null
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(screen.getByText('Izvod nije zapisan.')).toBeInTheDocument()
    expect(screen.queryByText('Izvod je proknjižen.')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('Ručno proknjiženo stavki: 2 i zapisano redova izvoda na računu 105-0000000000001-11: 2, '
      + 'ali zapis o uvozu nije upisan: zapis odbijen. Izvod se zato ne vidi među prethodnim uvozima i ne može da se obriše preko „Obriši izvod“. '
      + 'Administrator ili vlasnik treba da ukloni već proknjižene stavke, a zatim da se izvod ponovo proknjiži.')
    expect(screen.getByText('Zatvori')).toBeInTheDocument()
  })

  it('a booking refused as already booked is skipped and counted, keeps its line, and the post finishes', async () => {
    // Not found by the read (a soft-deleted booking is hidden), refused by the unique index.
    mockState.insertError = (table, p) => table === 'transactions' && p.note === 'Placanje robe' ? { code: '23505', message: 'duplicate key' } : null
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(screen.getByText('Izvod je proknjižen.')).toBeInTheDocument()
    expect(screen.getByText(/Preskočeno kao već uvezeno: 1\./)).toBeInTheDocument()
    expect(rpcs('record_statement')[0].p_lines).toHaveLength(2)
    expect(rpcs('delete_statement_cascade')).toEqual([])
    expect(rpcs('abandon_statement_batch')).toEqual([])
    expect(mockState.writes.filter(w => w.table === 'statement_lines' && w.op === 'delete')).toEqual([])
    expect(inserts('import_logs')).toEqual([expect.objectContaining({
      row_count: 1, note: 'Proknjiženo stavki: 1, preskočeno kao već uvezeno: 1', company_account_id: 'a1',
    })])
  })

  it('a post that wrote no line and no booking records nothing, and says so', async () => {
    const hash = (i: number, date: string, d: string, c: string, opis: string) =>
      JSON.stringify(['co', 'b1', '12', i, date, d, c, 'RSD', opis, '', ''])
    const both = [hash(0, '2026-11-03', '1500', '', 'Placanje robe'), hash(1, '2026-11-04', '', '9000', 'Uplata kupca')]
    mockState.tables.transactions = both.map((h, i) => ({ id: `old-${i}`, import_hash: h }))
    mockState.insertError = (table, p) => table === 'transactions' && both.includes(p.import_hash) ? { code: '23505', message: 'duplicate' } : null
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(screen.getByText('Ništa nije proknjiženo.')).toBeInTheDocument()
    expect(screen.getByText('Svi redovi ovog izvoda već su na računu 105-0000000000001-11, a nijedna stavka nije proknjižena, pa izvod nije zapisan.')).toBeInTheDocument()
    expect(rpcs('record_statement')).toEqual([])
    expect(inserts('import_logs')).toEqual([])
  })

  it('a post that only took over lines of an unfinished post is still recorded', async () => {
    const both = [
      JSON.stringify(['co', 'b1', '12', 0, '2026-11-03', '1500', '', 'RSD', 'Placanje robe', '', '']),
      JSON.stringify(['co', 'b1', '12', 1, '2026-11-04', '', '9000', 'RSD', 'Uplata kupca', '', '']),
    ]
    mockState.insertError = (table, p) => table === 'transactions' && both.includes(p.import_hash) ? { code: '23505', message: 'duplicate' } : null
    mockState.rpc.record_statement = (args) => {
      mockState.tables.statement_lines = [{ id: 'adopted', import_batch_id: args.p_import_batch_id }]
      return { data: { ids: ['adopted', 'adopted-2'], inserted: 0 }, error: null }
    }
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(inserts('import_logs')).toHaveLength(1)
  })
})

describe('fix round 1: the editor', () => {
  const BATCH = 'batch-old'
  const stored = (over: Record<string, unknown>): any => ({
    import_batch_id: BATCH, partner_id: null, statement_number: '7',
    currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, type: 'direct', status: 'posted',
    is_advance: false, pl_impact: true, reference_number: null, model: null, account_number: null,
    revenue_stream: null, pl_subcategory: null, dept_subcategory: null, expense_description: null, project_id: null,
    cf_type: null, cf_frequency: null, cf_next_month_est: null, ...over,
  })
  const COST = stored({
    id: 'tx-1', note: 'Placanje robe', transaction_date: '2026-11-03', tx_subtype: 'expense',
    amount: 1500, amount_rsd: 1500, amount_eur: 12.8, pl_category: 'Kancelarija', department: 'Uprava', statement_line_id: 'l1',
  })
  const reopen = async (log: Record<string, unknown> = {}) => {
    mockState.tables.transactions = [COST]
    mockState.tables.statement_lines = [{ id: 'l1', import_batch_id: BATCH, amount: -1500, statement_date: '2026-11-03' }]
    const editLog = {
      id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1', file_name: 'Izvod #7',
      import_type: 'manual_statement', note: '', default_currency: 'RSD', company_account_id: 'a1', ...log,
    }
    mockState.tables.import_logs = [editLog]
    render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={editLog} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe('Placanje robe'))
  }
  const save = async () => {
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() =>
      expect(Boolean(screen.queryByText(/Izvod je sačuvan/)) || warning() !== '').toBe(true))
  }
  const lineWrites = () => mockState.writes.filter(w => w.table === 'statement_lines')

  it('a removed row whose line the delete did not reach says the line stays', async () => {
    mockState.deleteRemovesNothing = (table) => table === 'statement_lines'
    await reopen()
    fireEvent.click(within(header(0)).getByText('×'))
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(warning()).toBe('Redova izvoda uklonjenih stavki koji nisu obrisani: 1. Oni i dalje ulaze u stanje računa; '
      + 'administrator ili vlasnik može da ih ukloni brisanjem celog izvoda preko „Obriši izvod“.')
  })

  it('a save tried again after a later row failed books each added row once', async () => {
    let refuse = true
    mockState.insertError = (table, p) => table === 'transactions' && p.note === 'Druga' && refuse ? { message: 'Baza je odbila red.' } : null
    await reopen()
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    typeRow(1, { date: '2026-11-05', opis: 'Kamata', uplata: '250' })
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    typeRow(2, { date: '2026-11-06', opis: 'Druga', uplata: '40' })
    await save()
    expect(warning()).toBe('Greška: Baza je odbila red.')
    const kamata = inserts('transactions').filter(t => t.note === 'Kamata')
    expect(kamata).toHaveLength(1)

    refuse = false
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    // One booking per row: the first added row is saved now, so the Save
    // neither inserts it again nor rewrites it.
    expect(inserts('transactions').filter(t => t.note === 'Kamata')).toHaveLength(1)
    expect(inserts('transactions').filter(t => t.note === 'Druga')).toHaveLength(2) // the refused try and the one that went in
    const kamataId = mockState.tables.transactions.find((t: any) => t.note === 'Kamata').id
    expect(writesOf('transactions', 'update').some(w => w.filters.some(([c, v]) => c === 'id' && v === kamataId))).toBe(false)
    // Its line was written once, by the first try.
    expect(rpcs('record_statement').filter(r => r.p_lines[0].amount === 250)).toHaveLength(1)
  })

  it('a file statement\'s line never moves with the booking\'s date', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    await dialogSaves('tx-1', { transaction_date: '2026-11-07' })
    await waitFor(() => expect(writesOf('import_logs', 'update')).toHaveLength(1))
    expect(lineWrites()).toEqual([])
  })

  it('a file statement\'s line takes a new figure and keeps its date when both changed', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    await dialogSaves('tx-1', { transaction_date: '2026-11-07', amount: 1600, amount_rsd: 1600, amount_eur: 13.65 })
    await waitFor(() => expect(lineWrites()).toHaveLength(1))
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { amount: -1600 }, filters: [['id', 'l1']] }])
  })

  it('a new statement number reaches the statement\'s lines', async () => {
    await reopen()
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { statement_number: '8' }, filters: [['import_batch_id', BATCH]] }])
  })
})

// ── Final fix wave ──────────────────────────────────────────────────────────

describe('final fix wave: the post', () => {
  it('a bank with no account: a booking refused partway is taken back as on an account, and no lines are given up (M4)', async () => {
    mockState.tables.company_bank_accounts = []
    mockState.insertError = (table, p) => table === 'transactions' && p.note === 'Uplata kupca' ? { message: 'Baza je odbila red.' } : null
    await openDialog()
    await screen.findByText('Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.')
    twoRows()
    await post()
    expect(warning()).toBe('Knjiženje je prekinuto: Baza je odbila red. Ništa nije sačuvano.')
    expect(rpcs('delete_statement_cascade')).toEqual([{ p_batch_id: 'batch-1', p_deleted_by: null }])
    expect(rpcs('abandon_statement_batch')).toEqual([])
    expect(inserts('import_logs')).toEqual([])
  })

  it('a bank with no account: what cannot be taken back is recorded, for "Obriši izvod" to reach (M4)', async () => {
    mockState.tables.company_bank_accounts = []
    mockState.insertError = (table, p) => table === 'transactions' && p.note === 'Uplata kupca' ? { message: 'Baza je odbila red.' } : null
    mockState.rpc.delete_statement_cascade = () => ({ data: null, error: { message: 'Samo administrator ili vlasnik briše izvod.' } })
    await openDialog()
    await screen.findByText('Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.')
    twoRows()
    await post()
    expect(warning()).toBe('Knjiženje je prekinuto: Baza je odbila red. Već upisano nije moglo da se ukloni: Samo administrator ili vlasnik briše izvod.'
      + ' Izvod je zato proknjižen samo delimično i zapisan je među prethodnim uvozima: administrator ili vlasnik treba da ga obriše preko „Obriši izvod“, a zatim da se izvod ponovo proknjiži.')
    const logs = inserts('import_logs')
    expect(logs).toEqual([expect.objectContaining({
      filing_ref: 'batch-1', row_count: 1, note: 'Knjiženje prekinuto, izvod je proknjižen samo delimično (stavki: 1)',
    })])
    expect(logs[0]).not.toHaveProperty('company_account_id')
  })

  it('a partial post whose record is refused too says it in BulkImport\'s words (M3)', async () => {
    mockState.insertError = (table, p) =>
      table === 'transactions' && p.note === 'Uplata kupca' ? { message: 'Baza je odbila red.' }
        : table === 'import_logs' ? { message: 'zapis odbijen' } : null
    mockState.rpc.delete_statement_cascade = () => ({ data: null, error: { message: 'Samo administrator ili vlasnik briše izvod.' } })
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(warning()).toBe('Knjiženje je prekinuto: Baza je odbila red. Već upisano nije moglo da se ukloni: Samo administrator ili vlasnik briše izvod.'
      + ' Izvod je zato proknjižen samo delimično, a ni zapis o uvozu nije upisan: zapis odbijen. '
      + 'Administrator ili vlasnik treba da ukloni već proknjižene stavke, a zatim da se izvod ponovo proknjiži.')
  })

  it('a refused record counts the lines already on the account, not "0" (Task 5 d)', async () => {
    mockState.insertError = (table) => table === 'import_logs' ? { message: 'zapis odbijen' } : null
    // Both rows' lines were on the account already (taken over from an unfinished post).
    mockState.rpc.record_statement = () => ({ data: { ids: ['old-0', 'old-1'], inserted: 0 }, error: null })
    await openDialog()
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    twoRows()
    await post()
    expect(screen.getByText('Izvod nije zapisan.')).toBeInTheDocument()
    expect(screen.getByRole('alert').textContent).toBe('Ručno proknjiženo stavki: 2 i zapisano redova izvoda na računu 105-0000000000001-11: 0, '
      + 'već zapisanih ranije: 2, ali zapis o uvozu nije upisan: zapis odbijen. Izvod se zato ne vidi među prethodnim uvozima i ne može da se obriše preko „Obriši izvod“. '
      + 'Administrator ili vlasnik treba da ukloni već proknjižene stavke, a zatim da se izvod ponovo proknjiži.')
  })
})

describe('final fix wave: the editor', () => {
  const BATCH = 'batch-old'
  const stored = (over: Record<string, unknown>): any => ({
    import_batch_id: BATCH, partner_id: null, statement_number: '7',
    currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, type: 'direct', status: 'posted',
    is_advance: false, pl_impact: true, reference_number: null, model: null, account_number: null,
    revenue_stream: null, pl_subcategory: null, dept_subcategory: null, expense_description: null, project_id: null,
    cf_type: null, cf_frequency: null, cf_next_month_est: null, ...over,
  })
  const COST = stored({
    id: 'tx-1', note: 'Placanje robe', transaction_date: '2026-11-03', tx_subtype: 'expense',
    amount: 1500, amount_rsd: 1500, amount_eur: 12.8, pl_category: 'Kancelarija', department: 'Uprava', statement_line_id: 'l1',
  })
  const INCOME = stored({
    id: 'tx-2', note: 'Uplata kupca', transaction_date: '2026-11-04', tx_subtype: 'revenue',
    amount: 9000, amount_rsd: 9000, amount_eur: 76.79, statement_line_id: 'l2',
  })
  const reopen = async (log: Record<string, unknown> = {}) => {
    mockState.tables.transactions = [COST, INCOME]
    const editLog = {
      id: 'log-1', filing_ref: BATCH, company_id: 'co', bank_id: 'b1', file_name: 'Izvod #7',
      import_type: 'manual_statement', note: '', default_currency: 'RSD', company_account_id: 'a1', ...log,
    }
    mockState.tables.import_logs = [editLog]
    render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={editLog} />)
    await waitFor(() => expect(cell('Opis', 0).value).toBe('Placanje robe'))
  }
  const save = async () => {
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() =>
      expect(Boolean(screen.queryByText(/Izvod je sačuvan/)) || warning() !== '').toBe(true))
  }
  const lineWrites = () => mockState.writes.filter(w => w.table === 'statement_lines')
  const KEPT = 'Redova izvoda uklonjenih stavki koji nisu obrisani: 1. Oni i dalje ulaze u stanje računa; '
    + 'administrator ili vlasnik može da ih ukloni brisanjem celog izvoda preko „Obriši izvod“.'

  it('a file statement\'s new number leaves its lines\' numbers alone (Task 5 a)', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(lineWrites()).toEqual([])
  })

  it('a row added to a file statement takes the bank\'s number for its line (Task 5 a)', async () => {
    await reopen({ import_type: 'bank_statement', file_name: 'izvod-primer.txt' })
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    typeRow(2, { date: '2026-11-05', opis: 'Kamata', uplata: '250' })
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(rpcs('record_statement')[0].p_lines[0].statement_number).toBe('7')
  })

  it('a line the delete did not reach is still said when a later step fails, and after the save tried again (Task 5 b)', async () => {
    let refuse = true
    mockState.insertError = (table) => table === 'transactions' && refuse ? { message: 'Baza je odbila red.' } : null
    mockState.deleteRemovesNothing = (table) => table === 'statement_lines'
    await reopen()
    fireEvent.click(within(header(0)).getByText('×'))
    fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
    typeRow(1, { date: '2026-11-05', opis: 'Kamata', uplata: '250' })
    await save()
    expect(warning()).toBe('Greška: Baza je odbila red. Red izvoda dodate stavke ostao je zapisan na računu; sačuvajte izmenu ponovo i stavka će ga preuzeti. ' + KEPT)

    refuse = false
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(warning()).toBe(KEPT)
    // The removed row's line was asked to go once, not again on the retry.
    expect(writesOf('statement_lines', 'delete').filter(w => w.filters.some(([c, v]) => c === 'id' && v === 'l1'))).toHaveLength(1)
  })
})
