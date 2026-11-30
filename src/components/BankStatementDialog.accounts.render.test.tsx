import React from 'react'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import BankStatementDialog from './BankStatementDialog'

// ── The account a typed statement goes on, and its lines ────────────────────
//
// A statement typed in by hand is put on the company account chosen beside
// the bank: every row is written as a line on that account (record_statement)
// before any booking, and each bank-line booking points at its line. A bank
// with no account in Settings posts as before. Reopened, the statement keeps
// its lines in step: a reclassified row leaves its line alone, a new figure,
// box or date rewrites it, a removed row of a typed statement takes its line,
// and a row added to it gets a line on the statement's account.
// Every account, name and figure here is invented.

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
}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false }
    const matches = (r: any) => st.filters.every(([c, v]: [string, any]) => r[c] === v)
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
        return { data: null, error: null }
      }
      if (st.op === 'delete') {
        mockState.writes.push({ table, op: 'delete', payload: null, filters: st.filters })
        const id = st.filters.find(([c]: [string, any]) => c === 'id')?.[1]
        return { data: mockState.deleteRemovesNothing(table) ? [] : [{ id }], error: null }
      }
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
    expect(Boolean(screen.queryByText('Izvod je proknjižen.')) || warning() !== '').toBe(true))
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
      + ' Izvod je zato proknjižen samo delimično i zapisan je među prethodnim uvozima: administrator ili vlasnik treba da ga obriše preko „Obriši izvod“, a zatim izvod proknjižite ponovo.')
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

  it('reclassifying a row does not touch its line', async () => {
    await reopen()
    fireEvent.click(header(0))
    fireEvent.click(within(screen.getByText('Podtip').nextElementSibling as HTMLElement).getByText('📥 Prihod'))
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(writesOf('transactions', 'update').find(w => w.filters.some(([c, v]) => c === 'id' && v === 'tx-1'))!.payload.tx_subtype).toBe('revenue')
    expect(lineWrites()).toEqual([])
  })

  it('a new figure rewrites the line', async () => {
    await reopen()
    fireEvent.change(cell('Isplata', 0), { target: { value: '1600' } })
    await save()
    expect(screen.getByText(/Izvod je sačuvan/)).toBeInTheDocument()
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { statement_date: '2026-11-03', amount: -1600 }, filters: [['id', 'l1']] }])
    // Right after the row's own write.
    const o = order()
    expect(o.indexOf('update:statement_lines')).toBe(o.indexOf('update:transactions') + 1)
  })

  it('a moved date moves the line', async () => {
    await reopen()
    fireEvent.change(header(1).querySelector('input[type="date"]')!, { target: { value: '2026-11-06' } })
    await save()
    expect(lineWrites()).toEqual([{ table: 'statement_lines', op: 'update', payload: { statement_date: '2026-11-06', amount: 9000 }, filters: [['id', 'l2']] }])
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
    fireEvent.change(cell('Isplata', 0), { target: { value: '1600' } })
    await save()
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
