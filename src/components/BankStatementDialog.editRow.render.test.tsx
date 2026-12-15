import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import BankStatementDialog from './BankStatementDialog'
import { DataRefreshProvider, useDataRefresh } from '../contexts/DataRefreshContext'

/**
 * ─── A saved statement row is corrected in the entry dialog ────────────────
 *
 * Reopening a posted statement used to put every saved row back into an
 * editable grid, and the statement's Save rewrote all of them. Now a saved
 * row — either table, credit payments included — opens `TransactionDialog`,
 * which saves it when it is confirmed there. The grid replaces that one row,
 * read back from wherever it now lives, and keeps every other unsaved change.
 * The statement's Save writes only what was added and removed here.
 * (Mintflow 97b1450, 66eee29, 0c49837.)
 *
 * The dialog itself is a stub: what it saves is its own tests' business. What
 * is held here is what the editor does with what the dialog reports. Every
 * firm, name and figure is invented.
 */

/**
 * The entry dialog, reduced to what it reports. `stub-save` reports the save
 * the test has put in `__nextSave`, then closes, as the real dialog's success
 * screen does; `stub-cancel` only closes.
 */
jest.mock('./TransactionDialog', () => {
  const R = require('react')
  return {
    __esModule: true,
    default: function TransactionDialogStub(p: any) {
      return R.createElement('div', {
        'data-testid': 'transaction-dialog', 'data-source': p.sourceTable, 'data-id': p.transaction?.id,
        // The credit payment it was handed: 'none', or whether it is linked.
        'data-linked': p.creditPayment ? String(p.creditPayment.ok && p.creditPayment.linked) : 'none',
      },
      R.createElement('button', {
        onClick: () => { p.onSaved((globalThis as any).__nextSave); p.onClose() },
      }, 'stub-save'),
      R.createElement('button', { onClick: () => p.onClose() }, 'stub-cancel'))
    },
  }
})

jest.mock('../supabase', () => {
  const db: any = {
    rows: {} as Record<string, any[]>,
    /** Every write sent, in order, with the filters it narrowed by. */
    writes: [] as any[],
    /** A table whose reads answer an error. */
    failSelect: null as string | null,
    /** A table whose deletes answer this error and remove nothing. */
    failDelete: {} as Record<string, { message: string } | undefined>,
    /** Every rpc called, with its arguments. */
    rpcs: [] as any[],
    /** Reads of this table wait until `release` is called. */
    hold: null as { table: string; gate: Promise<void>; release: () => void } | null,
    seq: 0,
  }

  const make = (table: string) => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false, head: false }
    // An `.in` filter is stored with a third element, and matches any of its values.
    const matches = (r: any) =>
      st.filters.every((f: [string, any, string?]) => (f[2] === 'in' ? f[1].includes(r[f[0]]) : r[f[0]] === f[1]))

    const settle = () => {
      if (st.op === 'insert') {
        const list = Array.isArray(st.payload) ? st.payload : [st.payload]
        const made = list.map((p: any) => ({ id: `${table}-${++db.seq}`, ...p }))
        db.writes.push({ table, op: 'insert', rows: made, filters: st.filters })
        db.rows[table] = [...(db.rows[table] || []), ...made]
        return { data: st.single ? made[0] : made, error: null }
      }
      if (st.op === 'update') {
        db.writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        db.rows[table] = (db.rows[table] || []).map((r: any) => (matches(r) ? { ...r, ...st.payload } : r))
        return { data: db.rows[table].filter(matches), error: null }
      }
      if (st.op === 'delete') {
        if (db.failDelete[table]) return { data: null, error: db.failDelete[table] }
        db.writes.push({ table, op: 'delete', filters: st.filters })
        const gone = (db.rows[table] || []).filter(matches)
        db.rows[table] = (db.rows[table] || []).filter((r: any) => !matches(r))
        return { data: gone, error: null }
      }
      if (db.failSelect === table) return { data: null, error: { message: 'veza je prekinuta' } }
      const rows = (db.rows[table] || []).filter(matches)
      if (st.single) return { data: rows[0] ?? null, error: null }
      if (st.head) return { data: null, count: rows.length, error: null }
      return { data: rows, count: rows.length, error: null }
    }

    const c: any = {}
    c.select = (_cols: string, opts?: any) => { if (opts && opts.head) st.head = true; return c }
    c.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return c }
    c.update = (payload: any) => { st.op = 'update'; st.payload = payload; return c }
    c.delete = () => { st.op = 'delete'; return c }
    c.eq = (col: string, v: any) => { st.filters.push([col, v]); return c }
    c.in = (col: string, vals: any[]) => { st.filters.push([col, vals, 'in']); return c }
    c.range = (from: number, to: number) => { st.range = [from, to]; return c }
    /** A read of a held table answers only once the test releases it. */
    const gate = () => (st.op === 'select' && db.hold && db.hold.table === table ? db.hold.gate : Promise.resolve())
    c.single = () => { st.single = true; return gate().then(settle) }
    c.maybeSingle = c.single
    ;['order', 'neq', 'gt', 'gte', 'lt', 'lte', 'is', 'not', 'or', 'filter', 'limit', 'ilike']
      .forEach(m => { c[m] = () => c })
    c.then = (ok: any, err: any) => gate().then(() => {
      const out = settle()
      if (st.range && out.data && Array.isArray(out.data)) out.data = out.data.slice(st.range[0], st.range[1] + 1)
      return out
    }).then(ok, err)
    return c
  }

  const rpc = async (fn: string, args: any) => { db.rpcs.push({ fn, args }); return { data: true, error: null } }
  return { supabase: { from: make, rpc, functions: { invoke: async () => ({ data: null, error: null }) } }, __db: db }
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

const db = () => (jest.requireMock('../supabase') as any).__db

// ── The statement ─────────────────────────────────────────────────────────

const BATCH = 'b-1'
const LOG = {
  id: 'log-1', company_id: 'co', bank_id: 'b1', filing_ref: BATCH, import_type: 'manual_statement',
  file_name: 'Izvod #7', note: '', default_currency: 'RSD', company_account_id: null,
  date_from: '2026-11-03', date_to: '2026-11-03',
}

const stored = (over: Record<string, unknown>): any => ({
  company_id: 'co', bank_id: 'b1', partner_id: null, currency: 'RSD', exchange_rate: 1, eur_rate: 117.2,
  status: 'posted', reference_number: null, model: null, account_number: null, is_advance: false,
  statement_number: '7',
  ...over,
})

beforeEach(() => {
  const d = db()
  d.seq = 0
  d.writes.length = 0
  d.failSelect = null
  d.failDelete = {}
  d.rpcs = []
  d.hold = null
  ;(globalThis as any).__nextSave = undefined
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  d.rows = {
    banks: [{ id: 'b1', name: 'Banka Primer', company_id: 'co', currency: 'RSD' }],
    company_bank_accounts: [], partners: [], partner_accounts: [],
    pl_categories: [], pl_subcategories: [], departments: [],
    v_invoice_status: [], credits: [], credit_installments: [], pl_splits: [],
    invoice_transaction_links: [], invoices: [], feature_flags: [], closed_periods: [],
    statement_lines: [], statement_bank_balances: [],
    import_logs: [{ ...LOG }],
    transactions: [
      stored({
        id: 'tx-1', import_batch_id: BATCH, type: 'direct', tx_subtype: 'expense', pl_impact: true,
        transaction_date: '2026-11-03', amount: 500, amount_rsd: 500, amount_eur: 4.27, note: 'Sacuvana stavka',
      }),
      stored({
        id: 'tx-c', import_batch_id: BATCH, type: 'credit_payment', tx_subtype: 'expense', pl_impact: false,
        transaction_date: '2026-11-03', amount: 1000, amount_rsd: 1000, amount_eur: 8.53, note: 'Rata kredita',
      }),
    ],
    // On another batch, so it is not a line of this statement until the
    // dialog says tx-1 moved into it.
    passthrough: [
      stored({
        id: 'pt-new', import_batch_id: 'b-other', direction: 'in', status: 'unpaired',
        transaction_date: '2026-11-05', amount: 500, amount_rsd: 500, amount_eur: 4.27, note: 'Sacuvana stavka',
      }),
    ],
  }
})

afterEach(cleanup)

// ── Driving it ────────────────────────────────────────────────────────────

const cell = (placeholder: string, index = 0) =>
  screen.getAllByPlaceholderText(placeholder)[index] as HTMLInputElement

/** The header of the index-th full grid row: date, partner, description, figures. */
const rowHeader = (index: number) => cell('Opis', index).parentElement as HTMLElement

const clickRowSummary = (index: number) => fireEvent.click(rowHeader(index))

const rowCount = () => screen.getAllByTestId('statement-row').length

const wrote = (table: string, op = 'insert') =>
  db().writes.filter((w: any) => w.table === table && w.op === op)

/** The text of the editor's warning banner, or '' when there is none. */
const warning = () => {
  const box = Array.from(document.querySelectorAll('div'))
    .find(d => (d.textContent || '').startsWith('⚠️ '))
  return box ? (box.textContent || '').replace('⚠️ ', '') : ''
}

/** The × of the index-th full grid row. */
const removeButton = (index: number) =>
  Array.from(rowHeader(index).querySelectorAll('button')).find(b => b.textContent === '×') as HTMLButtonElement

const softDeleted = () => db().rpcs.filter((r: any) => r.fn === 'soft_delete_row').map((r: any) => r.args)

const CREDIT_BADGE = /Otplata kredita — otvara se u dijalogu transakcije/
const SAVED_BUT_NOT_SHOWN = 'Stavka je sačuvana, ali ovde nije mogla ponovo da se prikaže: veza je prekinuta. Zatvorite izvod i otvorite ga ponovo.'

const saveStatement = async () => {
  fireEvent.click(screen.getByText('Sačuvaj izmene'))
  await waitFor(() =>
    expect(Boolean(screen.queryByText(/^Izvod je sačuvan/)) || warning() !== '').toBe(true))
}

const openEditor = async () => {
  render(<BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={LOG} />)
  await waitFor(() => expect(cell('Opis', 0).value).toBe('Sacuvana stavka'))
  await screen.findByText(CREDIT_BADGE)
}

const addRow = (description: string, debit = '') => {
  fireEvent.click(screen.getAllByText('+ Dodaj red')[0])
  const last = screen.getAllByPlaceholderText('Opis').length - 1
  fireEvent.change(cell('Opis', last), { target: { value: description } })
  if (debit) fireEvent.change(cell('Isplata', last), { target: { value: debit } })
}

/** Add a row, open tx-1, and let the dialog report a move into pass-through. */
const moveTx1ToPassthrough = async () => {
  await openEditor()
  addRow('Dodata stavka')
  clickRowSummary(0)
  await screen.findByTestId('transaction-dialog')
  ;(globalThis as any).__nextSave = { table: 'passthrough', id: 'pt-new' }
  fireEvent.click(screen.getByText('stub-save'))
  await waitFor(() => expect(screen.queryByTestId('transaction-dialog')).toBeNull())
  await waitFor(() => expect(document.body.textContent).toContain('Prolazna stavka — UPLATA'))
  await waitFor(() => expect(wrote('import_logs', 'update')).toHaveLength(1))
}

// ── The tests ─────────────────────────────────────────────────────────────

describe('a saved statement row opens in the entry dialog', () => {
  it('opens a saved row in the entry dialog, read fresh from its table', async () => {
    await openEditor()
    clickRowSummary(0)
    const d = await screen.findByTestId('transaction-dialog')
    expect(d.getAttribute('data-source')).toBe('transactions')
    expect(d.getAttribute('data-id')).toBe('tx-1')
  })

  it('a row gone since the grid was read is said, not opened empty', async () => {
    await openEditor()
    db().rows.transactions = db().rows.transactions.filter((r: any) => r.id !== 'tx-1')
    clickRowSummary(0)
    await waitFor(() => expect(warning()).toBe('Stavka nije mogla da se otvori: više ne postoji.'))
    expect(screen.queryByTestId('transaction-dialog')).toBeNull()
  })

  it('never unfolds the classification panel for a saved row, and its cells are read-only', async () => {
    await openEditor()
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    expect(screen.queryByText('Tip transakcije')).toBeNull()
    expect(cell('Opis', 0).readOnly).toBe(true)
    expect(cell('Isplata', 0).readOnly).toBe(true)
    expect(cell('Naziv partnera', 0).readOnly).toBe(true)
    expect((rowHeader(0).querySelector('select') as HTMLSelectElement).disabled).toBe(true)
    expect(screen.getByTestId('opens-dialog').textContent).toBe(' · ✎ otvara se u dijalogu transakcije')
    expect(rowHeader(0).style.cursor).toBe('pointer')
  })

  it('a credit payment row opens the dialog too', async () => {
    await openEditor()
    fireEvent.click(screen.getByText(CREDIT_BADGE))
    expect((await screen.findByTestId('transaction-dialog')).getAttribute('data-id')).toBe('tx-c')
  })

  it('a row added here keeps its inline panel', async () => {
    await openEditor()
    addRow('Dodata stavka', '200')
    clickRowSummary(1)
    expect(screen.getByText('Tip transakcije')).toBeTruthy()
    expect(screen.queryByTestId('transaction-dialog')).toBeNull()
  })

  it('replaces only that row after the dialog saves, keeping a row added here', async () => {
    await moveTx1ToPassthrough()
    expect(screen.getByDisplayValue('Dodata stavka')).toBeTruthy()
    expect(rowCount()).toBe(3)
  })

  it('opens the row by its new id after a move', async () => {
    await moveTx1ToPassthrough()
    clickRowSummary(0)
    const d = await screen.findByTestId('transaction-dialog')
    expect(d.getAttribute('data-source')).toBe('passthrough')
    expect(d.getAttribute('data-id')).toBe('pt-new')
  })

  it("recomputes the statement's date span after a dialog save", async () => {
    await moveTx1ToPassthrough()
    expect(wrote('import_logs', 'update')[0].payload).toEqual({ date_from: '2026-11-03', date_to: '2026-11-05' })
    expect(wrote('import_logs', 'update')[0].filters).toEqual([['id', 'log-1']])
  })

  it('a cancelled dialog changes nothing', async () => {
    await openEditor()
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    fireEvent.click(screen.getByText('stub-cancel'))
    await waitFor(() => expect(screen.queryByTestId('transaction-dialog')).toBeNull())
    expect(db().writes).toEqual([])
    expect(cell('Opis', 0).value).toBe('Sacuvana stavka')
  })

  it('Save changes writes the added row and the removals, and never rewrites a saved row', async () => {
    await openEditor()
    addRow('Dodata stavka', '200')
    fireEvent.click(removeButton(0))
    expect(screen.getByText(/Stavki za dodavanje: 1 · za uklanjanje: 1/)).toBeTruthy()
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText('Izvod je sačuvan — dodato stavki: 1, uklonjeno: 1.')
    expect(wrote('transactions', 'update')).toEqual([])
    expect(wrote('transactions')[0].rows[0]).toMatchObject({ import_batch_id: BATCH, note: 'Dodata stavka' })
    expect(softDeleted()).toEqual([{ p_table: 'transactions', p_id: 'tx-1', p_deleted_by: null }])
  })

  it('a row moved in the dialog and then marked × is removed by its new table and id', async () => {
    await moveTx1ToPassthrough()
    fireEvent.change(cell('Isplata', 1), { target: { value: '200' } })
    fireEvent.click(removeButton(0))
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText('Izvod je sačuvan — dodato stavki: 1, uklonjeno: 1.')
    expect(softDeleted()).toEqual([{ p_table: 'passthrough', p_id: 'pt-new', p_deleted_by: null }])
  })

  it('a row whose read-back fails after a move still points at its new table and id', async () => {
    await openEditor()
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    db().failSelect = 'passthrough'
    ;(globalThis as any).__nextSave = { table: 'passthrough', id: 'pt-new' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toBe(SAVED_BUT_NOT_SHOWN))

    // Opened again, it is the new row in the new table.
    db().failSelect = null
    clickRowSummary(0)
    const d = await screen.findByTestId('transaction-dialog')
    expect(d.getAttribute('data-source')).toBe('passthrough')
    expect(d.getAttribute('data-id')).toBe('pt-new')
    fireEvent.click(screen.getByText('stub-cancel'))
    await waitFor(() => expect(screen.queryByTestId('transaction-dialog')).toBeNull())

    // And ×, saved, removes the new row, not the soft-deleted old one.
    fireEvent.click(removeButton(0))
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText('Izvod je sačuvan — uklonjeno: 1.')
    expect(softDeleted()).toEqual([{ p_table: 'passthrough', p_id: 'pt-new', p_deleted_by: null }])
  })

  it('a row converted to a credit payment is locked at once, even when its read-back fails', async () => {
    await openEditor()
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    db().failSelect = 'transactions'
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-1', creditPayment: true }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toBe(SAVED_BUT_NOT_SHOWN))

    // Locked like the credit line beside it: no editable cells and no ×,
    // because a credit payment is removed by the Krediti cascade, never by a
    // plain soft delete that would leave its legs and instalments behind.
    expect(screen.getAllByText(CREDIT_BADGE)).toHaveLength(2)
    expect(screen.queryAllByPlaceholderText('Opis')).toHaveLength(0)
    db().failSelect = null
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText(/^Izvod je sačuvan/)
    expect(softDeleted()).toEqual([])
  })

  // ── A linked credit payment changed in the dialog (Mintflow delivery 2, Task 8) ──

  it('hands the dialog the credit payment the row belongs to, read as one', async () => {
    // A leg of the credit line's payment: it carries the batch, and is not a
    // line of the statement.
    db().rows.transactions.push(stored({
      id: 'tx-c-leg', import_batch_id: BATCH, type: 'credit_payment', tx_subtype: 'expense', pl_impact: true,
      transaction_date: '2026-11-03', amount: 1000, amount_rsd: 1000, amount_eur: 8.53, credit_payment_id: 'tx-c',
      credit_installment_id: 'inst-x', note: 'Glavnica — Kredit Primer #1 (1.000,00 RSD)',
    }))
    await openEditor()
    fireEvent.click(screen.getByText(CREDIT_BADGE))
    const d = await screen.findByTestId('transaction-dialog')
    expect(d.getAttribute('data-id')).toBe('tx-c')
    expect(d.getAttribute('data-linked')).toBe('true')

    // A row that is no credit payment is handed none.
    fireEvent.click(screen.getByText('stub-cancel'))
    await waitFor(() => expect(screen.queryByTestId('transaction-dialog')).toBeNull())
    clickRowSummary(0)
    expect((await screen.findByTestId('transaction-dialog')).getAttribute('data-linked')).toBe('none')
  })

  it('a credit row changed to an expense unlocks in the grid', async () => {
    await openEditor()
    fireEvent.click(screen.getByText(CREDIT_BADGE))
    await screen.findByTestId('transaction-dialog')
    // Even when the row cannot be read back: what the dialog reported is
    // enough to know it is no longer a credit payment.
    db().failSelect = 'transactions'
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-new' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toBe(SAVED_BUT_NOT_SHOWN))

    expect(screen.queryAllByText(CREDIT_BADGE)).toHaveLength(0)
    expect(screen.getAllByPlaceholderText('Opis')).toHaveLength(2)
    // A row of the grid like any other: × is offered, and removes it by its new id.
    db().failSelect = null
    fireEvent.click(removeButton(1))
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText(/^Izvod je sačuvan/)
    expect(softDeleted()).toEqual([{ p_table: 'transactions', p_id: 'tx-new', p_deleted_by: null }])
  })

  it('a credit payment re-posted on its stavka izvoda stays locked, and × still cannot remove it', async () => {
    await openEditor()
    fireEvent.click(screen.getByText(CREDIT_BADGE))
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-c', creditPayment: true }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(wrote('import_logs', 'update')).toHaveLength(1))

    expect(screen.getAllByText(CREDIT_BADGE)).toHaveLength(1)
    expect(screen.getAllByPlaceholderText('Opis')).toHaveLength(1)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText(/^Izvod je sačuvan/)
    expect(softDeleted()).toEqual([])
  })

  it('a new row saved beside a credit payment that may still stand is added, not put in its place', async () => {
    // The dialog made the credit line a direct expense, and its removal was
    // refused and not taken back (or its answer lost): both rows stand.
    db().rows.transactions.push(stored({
      // On another batch, so it is not a line of this statement until the
      // dialog says it is.
      id: 'tx-new', import_batch_id: 'b-other', type: 'direct', tx_subtype: 'expense', pl_impact: true,
      transaction_date: '2026-11-03', amount: 1000, amount_rsd: 1000, amount_eur: 8.53, note: 'Nov opis',
    }))
    await openEditor()
    const before = screen.getAllByPlaceholderText('Opis').length
    fireEvent.click(screen.getByText(CREDIT_BADGE))
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-new', alongside: true }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(screen.getAllByPlaceholderText('Opis')).toHaveLength(before + 1))

    // The credit line keeps its place, locked, and still opens as itself.
    expect(screen.getAllByText(CREDIT_BADGE)).toHaveLength(1)
    expect(cell('Opis', before).value).toBe('Nov opis')
    fireEvent.click(screen.getByText(CREDIT_BADGE))
    expect((await screen.findByTestId('transaction-dialog')).getAttribute('data-id')).toBe('tx-c')
  })

  it('a row the dialog reports as removed leaves the grid, and the dates follow (Mintflow ruling T8b)', async () => {
    await openEditor()
    fireEvent.click(screen.getByText(CREDIT_BADGE))
    await screen.findByTestId('transaction-dialog')
    // Not read back: it is gone. A read here would fail and be said.
    db().failSelect = 'transactions'
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-c', removed: true }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(screen.queryAllByText(CREDIT_BADGE)).toHaveLength(0))

    // The statement's dates are those of what is left.
    expect(screen.getAllByPlaceholderText('Opis')).toHaveLength(1)
    await waitFor(() => expect(wrote('import_logs', 'update')).toHaveLength(1))
    expect(warning()).toBe('')
  })

  it('a pass-through added here carries the statement number, as a transactions row does (follow-up, Minor 2)', async () => {
    await openEditor()
    addRow('Prolaz dodat', '200')
    clickRowSummary(1)
    fireEvent.click(screen.getByText('Prolazna stavka'))
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText(/^Izvod je sačuvan/)
    expect(wrote('passthrough')).toHaveLength(1)
    expect(wrote('passthrough')[0].rows[0]).toMatchObject({ statement_number: '7', note: 'Prolaz dodat' })
  })

  it('a row converted to a credit payment has Krediti read again, as the Transactions page does (final review, Minor 2)', async () => {
    const Probe = () => <span data-testid="credits-version">{String(useDataRefresh().versions.credits)}</span>
    render(
      <DataRefreshProvider>
        <BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={LOG} />
        <Probe />
      </DataRefreshProvider>,
    )
    await waitFor(() => expect(cell('Opis', 0).value).toBe('Sacuvana stavka'))
    await screen.findByText(CREDIT_BADGE)

    // A plain correction leaves Krediti alone.
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-1' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(screen.queryByTestId('transaction-dialog')).toBeNull())
    await waitFor(() => expect(wrote('import_logs', 'update')).toHaveLength(1))
    expect(screen.getByTestId('credits-version').textContent).toBe('0')

    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-1', creditPayment: true }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(screen.getByTestId('credits-version').textContent).toBe('1'))
  })

  it('a drawdown changed in the entry dialog has Krediti read again (drawdown port, review m8)', async () => {
    const Probe = () => <span data-testid="credits-version">{String(useDataRefresh().versions.credits)}</span>
    render(
      <DataRefreshProvider>
        <BankStatementDialog onClose={() => {}} onImported={() => {}} editLog={LOG} />
        <Probe />
      </DataRefreshProvider>,
    )
    await waitFor(() => expect(cell('Opis', 0).value).toBe('Sacuvana stavka'))
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-1', movedLine: true }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(screen.getByTestId('credits-version').textContent).toBe('1'))
  })

  it('a partner that cannot be read back is said, not shown as a blank partner', async () => {
    db().rows.passthrough[0].partner_id = 'p-new'
    await openEditor()
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    db().failSelect = 'partners'
    ;(globalThis as any).__nextSave = { table: 'passthrough', id: 'pt-new' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toBe(SAVED_BUT_NOT_SHOWN))
  })

  it('an invoice the row settled that cannot be read back is said, not shown blank', async () => {
    db().rows.invoice_transaction_links = [{ invoice_id: 'inv-9', transaction_id: 'tx-1' }]
    await openEditor()
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    db().failSelect = 'v_invoice_status'
    ;(globalThis as any).__nextSave = { table: 'transactions', id: 'tx-1' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toBe(SAVED_BUT_NOT_SHOWN))
  })

  it('leaves a row marked × while the row was read back out of the date span', async () => {
    // A second saved line, later in the month, so the span shows whether it was counted.
    db().rows.transactions.push(stored({
      id: 'tx-2', import_batch_id: BATCH, type: 'direct', tx_subtype: 'expense', pl_impact: true,
      transaction_date: '2026-11-09', amount: 300, amount_rsd: 300, amount_eur: 2.56, note: 'Druga sacuvana stavka',
    }))
    await openEditor()
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    let release = () => {}
    const gate = new Promise<void>(r => { release = r })
    db().hold = { table: 'passthrough', gate, release }
    ;(globalThis as any).__nextSave = { table: 'passthrough', id: 'pt-new' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(screen.queryByTestId('transaction-dialog')).toBeNull())

    // tx-2 is marked × while tx-1 is still being read back.
    expect(cell('Opis', 1).value).toBe('Druga sacuvana stavka')
    fireEvent.click(removeButton(1))
    db().hold = null
    release()

    await waitFor(() => expect(wrote('import_logs', 'update')).toHaveLength(1))
    expect(wrote('import_logs', 'update')[0].payload).toEqual({ date_from: '2026-11-03', date_to: '2026-11-05' })
  })

  it("says so when the statement's dates match no entry", async () => {
    await openEditor()
    // The log is gone by the time the dates are written: the update matches nothing.
    db().rows.import_logs = []
    clickRowSummary(0)
    await screen.findByTestId('transaction-dialog')
    ;(globalThis as any).__nextSave = { table: 'passthrough', id: 'pt-new' }
    fireEvent.click(screen.getByText('stub-save'))
    await waitFor(() => expect(warning()).toBe(
      'Stavka je sačuvana, ali datumi izvoda nisu ažurirani (nijedan unos izvoda nije izmenjen).'))
  })

  it('names a partner the dialog has just created, which the editor had not loaded', async () => {
    db().rows.partners = [{ id: 'p-new', name: 'Partner Primer doo' }]
    db().rows.passthrough[0].partner_id = 'p-new'
    await moveTx1ToPassthrough()
    await waitFor(() => expect(cell('Naziv partnera', 0).value).toBe('Partner Primer doo'))
  })

  it('a changed statement number is written onto the saved transactions rows, and only those', async () => {
    await openEditor()
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    await saveStatement()
    const numbered = wrote('transactions', 'update').filter((w: any) => w.filters.some((f: any) => f[0] === 'id'))
    expect(numbered).toHaveLength(1)
    expect(numbered[0].payload).toEqual({ statement_number: '8' })
    // tx-1 only: the credit bank line is left as it is.
    expect(numbered[0].filters).toEqual([['id', ['tx-1'], 'in']])
    expect(db().rows.transactions.find((r: any) => r.id === 'tx-1').statement_number).toBe('8')
    expect(screen.getByText('Izvod je sačuvan.')).toBeTruthy()
  })

  it('a changed statement number reaches the currency differences its payments booked', async () => {
    // A difference entry is not a line of the statement (no batch); it is
    // filed under its payment's statement number, and follows it.
    db().rows.transactions.push(stored({
      id: 'diff-1', type: 'direct', tx_subtype: 'expense', pl_impact: true, transaction_date: '2026-11-03',
      amount: 100, amount_rsd: 100, amount_eur: 0.85, note: 'Kursna razlika', statement_number: '7',
      index_difference_of_tx: 'tx-1', index_difference_of_invoice: 'inv-ix', deleted_at: null,
    }))
    db().rows.transactions.push(stored({
      id: 'diff-other', type: 'direct', tx_subtype: 'expense', pl_impact: true, transaction_date: '2026-11-03',
      amount: 100, amount_rsd: 100, amount_eur: 0.85, note: 'Kursna razlika', statement_number: '3',
      index_difference_of_tx: 'tx-elsewhere', index_difference_of_invoice: 'inv-ix', deleted_at: null,
    }))
    await openEditor()
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    await saveStatement()
    expect(screen.getByText('Izvod je sačuvan.')).toBeTruthy()
    const carried = wrote('transactions', 'update').filter((w: any) => w.filters.some((f: any) => f[0] === 'index_difference_of_tx'))
    expect(carried).toHaveLength(1)
    expect(carried[0].payload).toEqual({ statement_number: '8' })
    expect(carried[0].filters).toEqual([['index_difference_of_tx', ['tx-1'], 'in']])
    expect(db().rows.transactions.find((r: any) => r.id === 'diff-1').statement_number).toBe('8')
    expect(db().rows.transactions.find((r: any) => r.id === 'diff-other').statement_number).toBe('3')
  })

  it('a removed row whose invoice links cannot be deleted is said, and the row is not removed', async () => {
    db().rows.invoice_transaction_links = [{ invoice_id: 'inv-1', transaction_id: 'tx-1', allocated_amount: 500 }]
    db().failDelete.invoice_transaction_links = { message: 'Period 2026-11 je zaključan za ovu firmu.' }
    await openEditor()
    fireEvent.click(removeButton(0))
    await saveStatement()
    expect(warning()).toContain('Period 2026-11 je zaključan za ovu firmu.')
    expect(softDeleted()).toEqual([])
    expect(screen.queryByText(/^Izvod je sačuvan/)).toBeNull()
  })

  it('an unchanged statement number is not written at all', async () => {
    await openEditor()
    await saveStatement()
    expect(wrote('transactions', 'update')).toEqual([])
  })

  it('a statement number that reaches fewer saved rows than it should is an error', async () => {
    await openEditor()
    // tx-1 deleted in another tab since the statement was opened.
    db().rows.transactions = db().rows.transactions.filter((r: any) => r.id !== 'tx-1')
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-05'), { target: { value: '8' } })
    await saveStatement()
    expect(warning()).toBe('Greška: Broj izvoda je upisan na 0 od 1 sačuvanih stavki.')
    expect(screen.queryByText(/^Izvod je sačuvan/)).toBeNull()
  })

  it('a closed month of a removed row stops the Save before anything is written', async () => {
    db().rows.closed_periods = [{ company_id: 'co', period: '2026-11-01' }]
    await openEditor()
    fireEvent.click(removeButton(0))
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(warning()).toBe(
      'Period 2026-11 je zaključan za ovu firmu — ništa nije promenjeno. Otključajte ga u Podešavanjima i pokušajte ponovo.'))
    expect(softDeleted()).toEqual([])
  })

  it('says how saving works', async () => {
    await openEditor()
    expect(screen.getByText('Sačuvana stavka se ispravlja u dijalogu transakcije i čuva se kada je tamo potvrdite. '
      + '„Sačuvaj izmene“ upisuje stavke koje ovde dodate i uklanja one označene sa ×.')).toBeTruthy()
  })
})
