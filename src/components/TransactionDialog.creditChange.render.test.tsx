import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import TransactionDialog, { ROLE_REFUSED, POSTED_ELSEWHERE } from './TransactionDialog'
import { readRowForEdit } from '../services/editRow'
import { NOT_LINKED, type CreditPaymentRead } from '../services/creditPaymentRemoval'
import { supabase } from '../supabase'

/**
 * ─── A saved credit payment, changed in the entry dialog ────────────────────
 *
 * Ported from Mintflow's twin (delivery 2, Task 8, through e0fe7bd), with
 * Serbian sentences and invented names and figures.
 *
 * A credit payment whose principal and interest rows are linked to it opens
 * as one payment, and may become any other type (`fromCredit`) or be posted
 * again against other instalments (`recredit`). Both remove the whole payment
 * through `remove_credit_payment`, which this mock answers the way the
 * database does: the payment's rows soft-deleted (all but a kept stavka
 * izvoda), its own amount taken off its instalments, and the stavka izvoda's
 * import fingerprint handed to the row that replaces it.
 *
 * FlowBase adds one thing Mintflow has no column for: the row that replaces a
 * stavka izvoda carries its `statement_line_id`, because the removal hands
 * over only the fingerprint.
 *
 * The mock is the typeChange test's with these differences: `.in()` and
 * `.is()` narrow a read too, `maybeSingle()` answers no row without an
 * error, a test may register a stand-in for any rpc, and every rpc is
 * recorded in `writes` too, so its place among the writes can be asserted.
 */

jest.mock('../contexts/AuthContext', () => ({
  __esModule: true,
  // An administrator, unless a test makes the user an assistant.
  useAuth: () => ({
    canEdit: true, user: { id: 'user-1' },
    canDelete: !(global as any).__assistant,
  }),
}))

jest.mock('../supabase', () => {
  const db: any = {
    rows: {} as Record<string, any[]>,
    /** Every write, and every rpc, in the order it was sent. */
    writes: [] as any[],
    /** `{ table: {message, when?} }` — every insert on that table fails, or those `when` picks. */
    failInsert: {} as Record<string, { message: string; when?: (row: any) => boolean } | undefined>,
    /** `{ table: {message} }` — every delete on that table fails. */
    failDelete: {} as Record<string, { message: string } | undefined>,
    /** `{ table: {message} }` — every update on that table fails. */
    failUpdate: {} as Record<string, { message: string } | undefined>,
    /** `{ fn: {message} }` — that rpc fails. */
    failRpc: {} as Record<string, { message: string } | undefined>,
    /** `{ table: {message} }` — every upsert on that table fails. */
    failUpsert: {} as Record<string, { message: string } | undefined>,
    /** A stand-in for a database function, given the args and the live rows. */
    rpcHandlers: {} as Record<string, (args: any) => { data: any; error: any }>,
    seq: 0,
  }

  const make = (table: string) => {
    const st: any = {
      op: 'select', payload: null, filters: [] as [string, any][],
      single: false, maybe: false, head: false, cols: '', order: [] as [string, boolean][],
    }
    const holds = (r: any, [col, v]: [string, any]) => {
      if (v && typeof v === 'object' && Array.isArray(v.in)) return v.in.includes(r[col])
      if (v && typeof v === 'object' && 'is' in v) return v.is === null ? r[col] === null || r[col] === undefined : r[col] === v.is
      return r[col] === v
    }
    const matches = (r: any) => st.filters.every((f: [string, any]) => holds(r, f))
    const sorted = (rows: any[]) => (st.order.length === 0 ? rows : [...rows].sort((a, b) => {
      for (const [col, asc] of st.order as [string, boolean][]) {
        const x = a[col]
        const y = b[col]
        if (x === y) continue
        if (x === null || x === undefined) return 1
        if (y === null || y === undefined) return -1
        const d = String(x).localeCompare(String(y))
        if (d !== 0) return asc ? d : -d
      }
      return 0
    }))
    function project(row: any) {
      const cols = String(st.cols || '').trim()
      if (!cols || cols.includes('*') || cols.includes('(')) return row
      const names = cols.split(',').map(s2 => s2.trim()).filter(Boolean)
      if (names.some(n => !/^[a-z_][a-z0-9_]*$/i.test(n))) return row
      const out: any = {}
      for (const n of names) out[n] = row[n]
      return out
    }

    const settle = () => {
      if (st.op === 'insert') {
        const list = Array.isArray(st.payload) ? st.payload : [st.payload]
        const made = list.map((p: any) => ({ id: `${table}-${++db.seq}`, ...p }))
        const fail = db.failInsert[table]
        if (fail && (!fail.when || list.some(fail.when))) return { data: null, error: { message: fail.message } }
        db.writes.push({ table, op: 'insert', rows: made, filters: st.filters })
        db.rows[table] = [...(db.rows[table] || []), ...made]
        const back = made.map(project)
        return { data: st.single ? back[0] : back, error: null }
      }
      if (st.op === 'upsert') {
        if (db.failUpsert[table]) return { data: null, error: db.failUpsert[table] }
        db.writes.push({ table, op: 'upsert', rows: [st.payload], filters: st.filters })
        db.rows[table] = [...(db.rows[table] || []), { id: `${table}-${++db.seq}`, ...st.payload }]
        return { data: null, error: null }
      }
      if (st.op === 'update') {
        const failUpd = db.failUpdate[table]
        if (failUpd) return { data: null, error: failUpd }
        db.writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        const hit = (db.rows[table] || []).filter(matches)
        db.rows[table] = (db.rows[table] || []).map((r: any) => (matches(r) ? { ...r, ...st.payload } : r))
        return { data: hit.map((r: any) => project({ ...r, ...st.payload })), error: null }
      }
      if (st.op === 'delete') {
        if (db.failDelete[table]) return { data: null, error: db.failDelete[table] }
        const hit = (db.rows[table] || []).filter(matches)
        db.writes.push({ table, op: 'delete', rows: hit, filters: st.filters })
        db.rows[table] = (db.rows[table] || []).filter((r: any) => !matches(r))
        return { data: st.returning ? hit.map(project) : null, error: null }
      }
      const rows = sorted((db.rows[table] || []).filter(matches)).map(project)
      if (st.single) {
        if (st.maybe) return { data: rows[0] ?? null, error: null }
        return { data: rows[0] ?? null, error: rows[0] ? null : { message: 'nema redova' } }
      }
      if (st.head) return { data: null, count: rows.length, error: null }
      return { data: rows, count: rows.length, error: null }
    }

    const c: any = {}
    c.select = (cols: string, opts?: any) => {
      st.cols = cols || ''
      if (opts && opts.head) st.head = true
      if (st.op !== 'select') st.returning = true
      return c
    }
    c.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return c }
    c.upsert = (payload: any) => { st.op = 'upsert'; st.payload = payload; return c }
    c.update = (payload: any) => { st.op = 'update'; st.payload = payload; return c }
    c.delete = () => { st.op = 'delete'; return c }
    c.eq = (col: string, v: any) => { st.filters.push([col, v]); return c }
    c.in = (col: string, v: any[]) => { st.filters.push([col, { in: v }]); return c }
    c.is = (col: string, v: any) => { st.filters.push([col, { is: v }]); return c }
    c.single = () => { st.single = true; return Promise.resolve(settle()) }
    c.maybeSingle = () => { st.single = true; st.maybe = true; return Promise.resolve(settle()) }
    c.range = (from: number, to: number) => { st.range = [from, to]; return c }
    c.order = (col: string, opts?: { ascending?: boolean }) => { st.order.push([col, opts?.ascending !== false]); return c }
    ;['neq', 'gt', 'gte', 'lt', 'lte', 'not', 'or', 'filter', 'limit', 'ilike']
      .forEach(m => { c[m] = () => c })
    c.then = (ok: any, err: any) => {
      const out = settle()
      if (st.range && out.data && Array.isArray(out.data)) out.data = out.data.slice(st.range[0], st.range[1] + 1)
      return Promise.resolve(out).then(ok, err)
    }
    return c
  }

  const rpc = (fn: string, args: any) => {
    const fail = db.failRpc[fn]
    if (fail) return Promise.resolve({ data: null, error: fail })
    db.writes.push({ table: 'rpc', op: fn, args })
    if (db.rpcHandlers[fn]) return Promise.resolve(db.rpcHandlers[fn](args))
    if (fn === 'soft_delete_row') {
      const list = db.rows[args.p_table] || []
      const row = list.find((r: any) => r.id === args.p_id)
      if (!row || row.deleted_at) return Promise.resolve({ data: false, error: null })
      db.rows[args.p_table] = list.map((r: any) => (r.id === args.p_id ? { ...r, deleted_at: '2026-12-09T00:00:00Z' } : r))
      return Promise.resolve({ data: true, error: null })
    }
    return Promise.resolve({ data: null, error: { code: 'P0001', message: `nema funkcije ${fn} u ovoj zameni baze` } })
  }

  return { supabase: { from: make, rpc }, __db: db }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = {
    companies: [{ id: 'co', name: 'Izmišljena Firma doo', currencies: ['RSD', 'EUR'] }],
    defaultCompany: { id: 'co', name: 'Izmišljena Firma doo' }, showPicker: false, loading: false,
  }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/ProjectsContext', () => {
  const ctx = { projects: [] }
  return { useProjects: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => {
  const { TEST_SYSTEM_CATEGORIES } = jest.requireActual('../services/systemCategories.fixture')
  const ctx = { map: TEST_SYSTEM_CATEGORIES, loading: false }
  return { useSystemCategories: () => ctx }
})
// 1 EUR = 117,20 RSD on every date.
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [] }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)

const db = () => (jest.requireMock('../supabase') as any).__db

// ── The fixtures (invented names and round figures only) ──────────────────

const BANK_LINE = {
  id: 'bank-1', company_id: 'co', bank_id: 'b1', partner_id: null,
  transaction_date: '2026-11-12', statement_number: '7', currency: 'RSD',
  amount: 1000, exchange_rate: 1, eur_rate: 117.2, amount_rsd: 1000, amount_eur: 8.53,
  type: 'credit_payment', tx_subtype: null, is_advance: false, is_indexed: false, pl_impact: false,
  // Classified, so the same row is a valid direct expense once its type changes.
  pl_category: 'Kancelarija', department: 'Uprava', dept_split_type: 'none', cf_type: 'one_time',
  note: 'Tekst banke', status: 'posted', import_hash: 'h-1', import_batch_id: 'batch-1',
  statement_line_id: 'sl-1',
  credit_payment_id: null, credit_installment_id: null, deleted_at: null,
  created_at: '2026-11-12T09:00:00Z',
}

const leg = (id: string, payment: string | null, inst: string | null, kind: 'Glavnica' | 'Kamata', amount: number, over: Record<string, unknown> = {}) => ({
  id, company_id: 'co', bank_id: 'b1', partner_id: null,
  transaction_date: '2026-11-12', statement_number: '7', currency: 'RSD',
  amount, exchange_rate: 1, eur_rate: 117.2, amount_rsd: amount, amount_eur: Math.round(amount / 117.2 * 100) / 100,
  type: 'credit_payment', tx_subtype: 'expense', pl_impact: true,
  pl_category: 'Krediti', pl_subcategory: kind === 'Glavnica' ? 'Otplata glavnice' : 'Kamate', department: 'Krediti',
  note: `${kind} — Kredit Primer #1 (${amount},00 RSD) | stavka izvoda: Tekst banke`,
  status: 'posted', credit_payment_id: payment, credit_installment_id: inst, deleted_at: null,
  import_batch_id: 'batch-1', created_at: '2026-11-12T09:00:01Z',
  ...over,
})

const instalment = (id: string, no: number, due: string, paid: number) => ({
  id, credit_id: 'cr-a', installment_no: no, due_date: due,
  principal_amount: 800, interest_amount: 200, total_amount: 1000,
  status: paid >= 1000 ? 'paid' : 'outstanding', paid_amount: paid,
  paid_date: paid >= 1000 ? '2026-11-12' : null, transaction_id: paid > 0 ? 'bank-1' : null,
})

const LINE = {
  id: 'cr-r', company_id: 'co', name: 'Linija Primer', bank: 'Banka Primer', rate_description: '3M BELIBOR + 3%',
  currency: 'RSD', kind: 'revolving', status: 'active', disbursement_date: '2026-01-15', maturity_date: '2027-12-15',
  principal_amount: 400, rate_margin: 3, day_count: 365, credit_limit: null,
}

beforeEach(() => {
  const d = db()
  d.seq = 0
  d.writes.length = 0
  d.failInsert = {}
  d.failDelete = {}
  d.failUpdate = {}
  d.failUpsert = {}
  ;(global as any).__assistant = false
  d.failRpc = {}
  d.rpcHandlers = { remove_credit_payment: removesLikeTheDatabase }
  d.rows = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    pl_categories: [{ id: 'c1', name: 'Kancelarija', type: 'expense', sort_order: 1 }],
    pl_subcategories: [],
    departments: [{ id: 'd1', name: 'Uprava', sort_order: 1 }],
    partner_accounts: [], partners: [], quick_fill_scripts: [], pl_splits: [],
    v_invoice_status: [], invoice_transaction_links: [], invoices: [],
    transactions: [
      BANK_LINE,
      leg('leg-p1', 'bank-1', 'inst-1', 'Glavnica', 800),
      leg('leg-i1', 'bank-1', 'inst-1', 'Kamata', 200),
    ],
    passthrough: [],
    credits: [{
      id: 'cr-a', company_id: 'co', name: 'Kredit Primer', bank: 'Banka Primer', rate_description: 'fiksno',
      currency: 'RSD', kind: 'annuity', status: 'active', disbursement_date: '2025-01-01', maturity_date: '2030-01-01',
      principal_amount: 20000, credit_limit: null,
    }],
    credit_installments: [
      instalment('inst-1', 1, '2026-11-15', 1000),
      instalment('inst-2', 2, '2026-12-15', 0),
    ],
    credit_movements: [], credit_rate_resets: [],
  }
})

afterEach(cleanup)

/**
 * `remove_credit_payment`, as 20261209090000 does it: the payment found from
 * any of its rows, its own legs' amounts taken off their instalments, its
 * rows soft-deleted -- all but the stavka izvoda when it is kept -- and the
 * fingerprint cleared on the stavka izvoda, then set on the row named. The
 * stavka izvoda keeps its statement line.
 */
function removesLikeTheDatabase(args: any) {
  const rows = db().rows
  const live = (r: any) => !r.deleted_at
  const start = rows.transactions.find((r: any) => r.id === args.p_row && live(r))
  if (!start) return { data: null, error: { code: 'P0002', message: 'Taj red ne postoji.' } }
  const payment = start.credit_payment_id ?? start.id
  const mine = rows.transactions.filter((r: any) => live(r) && (r.id === payment || r.credit_payment_id === payment))
  const bank = mine.find((r: any) => r.id === payment && r.pl_impact !== true) ?? null
  for (const l of mine) {
    if (!l.credit_installment_id) continue
    rows.credit_installments = rows.credit_installments.map((i: any) => {
      if (i.id !== l.credit_installment_id) return i
      const paid = Math.max(0, Number(i.paid_amount) - Number(l.amount))
      return { ...i, paid_amount: paid, status: paid >= i.total_amount ? 'paid' : 'outstanding', paid_date: paid >= i.total_amount ? i.paid_date : null }
    })
  }
  // No instalment names a row of it as its payer any more (the database
  // moves the stamp to the latest other payer; here there is none), and the
  // movements its rows recorded are deleted.
  const ids = mine.map((r: any) => r.id)
  rows.credit_installments = rows.credit_installments.map((i: any) =>
    (ids.includes(i.transaction_id) ? { ...i, transaction_id: null } : i))
  rows.credit_movements = (rows.credit_movements || []).filter((m: any) => !ids.includes(m.transaction_id))
  const gone = mine.filter((r: any) => !(args.p_keep_bank_line && r === bank)).map((r: any) => r.id)
  rows.transactions = rows.transactions.map((r: any) => (gone.includes(r.id) ? { ...r, deleted_at: '2026-12-09T00:00:00Z' } : r))
  if (args.p_hash_to_id && bank?.import_hash) {
    const hash = bank.import_hash
    rows.transactions = rows.transactions.map((r: any) => (r.id === bank.id ? { ...r, import_hash: null } : r))
    rows[args.p_hash_to_table] = rows[args.p_hash_to_table].map((r: any) => (r.id === args.p_hash_to_id ? { ...r, import_hash: hash } : r))
  }
  return {
    data: {
      payment_id: payment, removed_ids: gone, kept_bank_line: args.p_keep_bank_line ? bank?.id ?? null : null,
      instalments: [], restamped: [], reprice: [], credits_reopened: 0, movements_deleted: 0, invoice_links_removed: 0,
    },
    error: null,
  }
}

/** What the removal says when the line it names cannot be repriced (there is no such credit here). */
const REPRICE_FAILED = 'Otplata je izmenjena, ali plan otplate kamate za revolving liniju nije mogao ponovo da se '
  + 'obračuna od 11.2026: Kredit nije mogao da se pročita: nema redova. Otvorite liniju na stranici Krediti i '
  + 'pritisnite „Napravi plan otplate“.'

/** The same, saying a revolving line it took a movement off is to be repriced from November 2026. */
const removesAndReprices = (args: any) => {
  const done = removesLikeTheDatabase(args)
  return { ...done, data: { ...done.data, reprice: [{ credit_id: 'cr-nema', from_month: '2026-11' }] } }
}

// ── Driving the dialog ────────────────────────────────────────────────────

const goTo = (title: string) => fireEvent.click(screen.getAllByText(title)[0])

const wrote = (table: string, op = 'insert') =>
  db().writes.filter((w: any) => w.table === table && w.op === op)

const rpcCalls = (fn: string) => db().writes.filter((w: any) => w.table === 'rpc' && w.op === fn)

/** Where in the write order a write first happened. */
const at = (pred: (w: any) => boolean) => db().writes.findIndex(pred)

/** Lets the dialog read what it reads on open. */
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }
}

const SAVE = /^(Proknjiži transakciju|Sačuvaj izmene)$/
const DONE = /^Transakcija je (proknjižena|izmenjena|premeštena|pretvorena u otplatu kredita)\.$/
/** The button of a dialog held open after a save. */
const HELD = 'Transakcija je sačuvana'

const warning = () => {
  const holds = (el: Element) => /⚠/.test(el.textContent || '')
  return Array.from(document.querySelectorAll('div'))
    .filter(d => holds(d) && !Array.from(d.querySelectorAll('div')).some(holds))
    .map(d => (d.textContent || '').replace(/⚠️?/g, '').replace(/×\s*$/, '').trim())
    .join(' | ')
}

/** The tick box of an instalment in the credit list. */
const tick = (no: number) => (screen.getByText(`Rata #${no}`)
  .parentElement!.parentElement!.parentElement!.querySelector('input') as HTMLInputElement)

/** The credit picker, which is the only `<select>` the selector renders. */
const creditSelect = () =>
  (screen.getByText(/Izaberite (kredit i rate|liniju kojoj se vraća glavnica)/)
    .parentElement as HTMLElement).querySelector('select') as HTMLSelectElement

const landOnClassification = async () => {
  await screen.findByText('Izmena transakcije')
  await settle()
  goTo('Tip i klasifikacija')
  await screen.findByText('Tip transakcije')
  await settle()
}

/**
 * Open a row as the Transactions page and the statement editor open one:
 * read through `readRowForEdit`, then handed to the dialog with its payment.
 */
const open = async (id: string, onSaved = jest.fn()) => {
  const res = await readRowForEdit(supabase as any, 'transactions', id)
  if (!res.ok) throw new Error(res.message)
  render(<TransactionDialog onClose={jest.fn()} transaction={res.row} creditPayment={res.creditPayment} onSaved={onSaved} />)
  await landOnClassification()
  return onSaved
}

/** Open with a payment read the test builds itself. */
const openWith = async (row: any, creditPayment: CreditPaymentRead, onSaved = jest.fn()) => {
  render(<TransactionDialog onClose={jest.fn()} transaction={row} creditPayment={creditPayment} onSaved={onSaved} />)
  await landOnClassification()
  return onSaved
}

/** The credit and its paid instalment, preselected. */
const preselected = async () => {
  await waitFor(() => expect(tick(1).checked).toBe(true))
}

const save = async () => {
  if (!screen.queryByText(SAVE)) goTo('Pregled')
  fireEvent.click(await screen.findByText(SAVE))
  await waitFor(() => expect(Boolean(screen.queryByText(DONE)) || warning() !== '').toBe(true))
  await settle()
}

const toDirect = async () => {
  fireEvent.click(screen.getAllByText('Direktna transakcija')[0])
  await settle()
}

const live = (table = 'transactions') => db().rows[table].filter((r: any) => !r.deleted_at)

const linkedRead = (over: Record<string, unknown> = {}): CreditPaymentRead => ({
  ok: true, linked: true, paymentId: 'bank-1', bankLine: { id: 'bank-1' },
  legs: [{ id: 'leg-p1' }, { id: 'leg-i1' }], creditId: 'cr-a', creditIds: ['cr-a'],
  installmentIds: ['inst-1'], amount: 1000, currency: 'RSD', mixedCurrency: false,
  date: '2026-11-12', revolvingRepayment: false,
  ...over,
} as CreditPaymentRead)

/** A payment typed in this dialog, with no stavka izvoda: its first leg is its anchor. */
const dialogPayment = (over: { inst2?: boolean } = {}) => [
  leg('leg-d1', 'leg-d1', 'inst-1', 'Glavnica', 800, { import_batch_id: null, note: 'Glavnica — Kredit Primer #1 (800,00 RSD) | stavka izvoda: Uneta napomena' }),
  leg('leg-d2', 'leg-d1', 'inst-1', 'Kamata', 200, { import_batch_id: null, note: 'Kamata — Kredit Primer #1 (200,00 RSD) | stavka izvoda: Uneta napomena' }),
  ...(over.inst2 ? [
    leg('leg-d3', 'leg-d1', 'inst-2', 'Glavnica', 800, { import_batch_id: null, note: 'Glavnica — Kredit Primer #2 (800,00 RSD) | stavka izvoda: Uneta napomena' }),
    leg('leg-d4', 'leg-d1', 'inst-2', 'Kamata', 200, { import_batch_id: null, note: 'Kamata — Kredit Primer #2 (200,00 RSD) | stavka izvoda: Uneta napomena' }),
  ] : []),
]

// ── The tests ─────────────────────────────────────────────────────────────

describe('opening a linked credit payment', () => {
  it('opening a leg of a linked payment opens the whole payment', async () => {
    await open('leg-i1')

    // The stavka izvoda's own fields: its amount, not the interest leg's 200.
    goTo('Iznos i valuta')
    expect(screen.getByDisplayValue('1000')).toBeTruthy()
    goTo('Tip i klasifikacija')
    // The credit and the instalment it paid, preselected -- paid as it is.
    await waitFor(() => expect(creditSelect().value).toBe('cr-a'))
    await preselected()
    expect(tick(2).checked).toBe(false)
  })

  it('an instalment the owner marked unpaid by hand is listed but not ticked again (Mintflow final review M2)', async () => {
    // "Označi kao neplaćenu" on Krediti: nothing paid, outstanding, no payer
    // -- while the payment's rows still name it.
    db().rows.credit_installments = [
      { ...instalment('inst-1', 1, '2026-11-15', 0), paid_date: null, transaction_id: null },
      instalment('inst-2', 2, '2026-12-15', 0),
    ]
    await open('bank-1')

    await waitFor(() => expect(creditSelect().value).toBe('cr-a'))
    await screen.findByText('Rata #1')
    // The list has loaded (the credit's first outstanding one is not ticked
    // in its place either), and #1 waits for the owner's own tick.
    await waitFor(() => expect(tick(2)).toBeTruthy())
    expect(tick(1).checked).toBe(false)
    expect(tick(2).checked).toBe(false)
    fireEvent.click(screen.getByText('Rata #1'))
    expect(tick(1).checked).toBe(true)
  })

  it('the review names what is removed and what is written', async () => {
    await open('bank-1')
    await preselected()
    await toDirect()
    goTo('Pregled')

    expect(screen.getByText('Uklanja se ova otplata: njeni redovi glavnice i kamate (2), a njen iznos skida se sa jedne rate.')).toBeTruthy()
    expect(screen.getByText('Upisuje se: Direktna transakcija od 1.000,00 RSD.')).toBeTruthy()
  })

  it('a payment over two credits cannot be changed here as one entry', async () => {
    const onSaved = await openWith(BANK_LINE, linkedRead({ creditId: null, creditIds: ['cr-a', 'cr-b'] }))
    await toDirect()
    await save()

    expect(warning()).toBe('Ova otplata kredita plaća više od jednog kredita, pa ovde ne može da se izmeni kao jedna stavka. '
      + 'Obrišite je u Glavnoj knjizi i proknjižite je ponovo.')
    expect(db().writes).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('a payment whose rows are in different currencies cannot be changed here as one entry', async () => {
    await openWith({ ...BANK_LINE, id: 'leg-p1' }, linkedRead({
      paymentId: 'leg-p1', bankLine: null, amount: null, currency: null, mixedCurrency: true,
    }))
    await toDirect()
    await save()

    expect(warning()).toBe('Redovi ove otplate kredita su u različitim valutama, pa ovde ne može da se izmeni kao jedna stavka. '
      + 'Obrišite je u Glavnoj knjizi i proknjižite je ponovo.')
    expect(db().writes).toEqual([])
  })

  it('an unlinked payment is refused as not linked', async () => {
    db().rows.transactions = [{ ...BANK_LINE, id: 'tx-old', import_hash: null }]
    // Posted before the links: no leg names it, but its instalment still does.
    db().rows.credit_installments[0].transaction_id = 'tx-old'
    const onSaved = await open('tx-old')
    await toDirect()
    await save()

    expect(warning()).toBe(NOT_LINKED)
    expect(db().writes).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('a legacy stavka izvoda whose legs do not name it is not read as empty, and cannot be posted again (ruling T8c)', async () => {
    db().rows.transactions = [
      { ...BANK_LINE, id: 'tx-legacy' },
      // Its legs, written before the links, and its instalment stamp lost.
      leg('leg-l1', null, 'inst-1', 'Glavnica', 800),
      leg('leg-l2', null, 'inst-1', 'Kamata', 200),
    ]
    db().rows.credit_installments[0].transaction_id = null
    const onSaved = await open('tx-legacy')
    goTo('Pregled')
    fireEvent.click(await screen.findByText('Sačuvaj izmene'))

    await waitFor(() => expect(warning()).toContain(NOT_LINKED))
    expect(db().writes).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('an assistant cannot change a linked credit payment, and nothing at all is written (ruling C1)', async () => {
    ;(global as any).__assistant = true
    const onSaved = await open('bank-1')
    await preselected()
    await toDirect()
    await save()

    expect(ROLE_REFUSED).toBe('Samo administrator ili vlasnik može da izmeni otplatu kredita, '
      + 'jer se time uklanjaju redovi stare otplate.')
    expect(warning()).toBe(ROLE_REFUSED)
    expect(db().writes).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('an assistant cannot post a linked credit payment again either, and nothing is written', async () => {
    ;(global as any).__assistant = true
    await open('bank-1')
    await preselected()
    fireEvent.click(screen.getByText('Rata #1'))
    fireEvent.click(screen.getByText('Rata #2'))
    await save()

    expect(warning()).toBe(ROLE_REFUSED)
    expect(db().writes).toEqual([])
  })

  it('an empty stavka izvoda posted elsewhere since it was opened is not posted again', async () => {
    db().rows.transactions = [{ ...BANK_LINE, id: 'tx-empty' }]
    db().rows.credit_installments[0].transaction_id = null
    const onSaved = await open('tx-empty')
    // Nothing to preselect on an empty line: the credit and its instalment are picked.
    await waitFor(() => expect(creditSelect().querySelectorAll('option').length).toBeGreaterThan(1))
    fireEvent.change(creditSelect(), { target: { value: 'cr-a' } })
    await waitFor(() => expect(tick(2).checked).toBe(true))
    // Posted in another tab: a leg now names the line.
    db().rows.transactions.push(leg('leg-other', 'tx-empty', 'inst-1', 'Glavnica', 800))
    goTo('Pregled')
    fireEvent.click(await screen.findByText('Sačuvaj izmene'))

    await waitFor(() => expect(warning()).toContain(POSTED_ELSEWHERE))
    expect(POSTED_ELSEWHERE).toBe('Ova stavka izvoda je u međuvremenu proknjižena kao otplata kredita na drugom mestu, '
      + 'pa ništa nije upisano. Zatvorite dijalog i otvorite stavku ponovo.')
    expect(db().writes).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('an empty stavka izvoda made an expense after it was posted elsewhere is not written', async () => {
    db().rows.transactions = [{ ...BANK_LINE, id: 'tx-empty' }]
    db().rows.credit_installments[0].transaction_id = null
    const onSaved = await open('tx-empty')
    await toDirect()
    // Posted in another tab: a leg now names the line.
    db().rows.transactions.push(leg('leg-other', 'tx-empty', 'inst-1', 'Glavnica', 800))
    await save()

    expect(warning()).toBe(POSTED_ELSEWHERE)
    expect(db().writes).toEqual([])
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('an empty stavka izvoda made an expense is updated as any row of its table (ruling T8a)', async () => {
    db().rows.transactions = [{ ...BANK_LINE, id: 'tx-empty' }]
    db().rows.credit_installments[0].transaction_id = null
    const onSaved = await open('tx-empty')
    await toDirect()
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(rpcCalls('remove_credit_payment')).toEqual([])
    expect(wrote('transactions', 'update')[0]).toMatchObject({ payload: { type: 'direct' }, filters: [['id', 'tx-empty']] })
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'tx-empty' }]])
  })
})

describe('a linked credit payment made another type (fromCredit)', () => {
  it('a credit payment changed to an expense keeps the statement importable once, and its statement line', async () => {
    const onSaved = await open('bank-1')
    await preselected()
    await toDirect()
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    const made = wrote('transactions')[0].rows[0]
    // The new row: every field the dialog holds, the statement's batch,
    // number and statement line (FlowBase), and no fingerprint of its own.
    expect(made).toMatchObject({
      type: 'direct', amount: 1000, currency: 'RSD', amount_rsd: 1000,
      import_batch_id: 'batch-1', statement_line_id: 'sl-1', statement_number: '7',
      pl_category: 'Kancelarija', department: 'Uprava',
    })
    expect(made).not.toHaveProperty('import_hash')
    // Inserted first, then the payment removed with the fingerprint handed to it.
    expect(rpcCalls('remove_credit_payment')).toEqual([{
      table: 'rpc', op: 'remove_credit_payment',
      args: { p_row: 'bank-1', p_keep_bank_line: false, p_hash_to_table: 'transactions', p_hash_to_id: made.id },
    }])
    expect(at(w => w.op === 'insert')).toBeLessThan(at(w => w.op === 'remove_credit_payment'))
    // The statement line is held by exactly one live row: the new one.
    expect(live().filter((r: any) => r.import_hash === 'h-1').map((r: any) => r.id)).toEqual([made.id])
    expect(live().filter((r: any) => r.statement_line_id === 'sl-1').map((r: any) => r.id)).toEqual([made.id])
    expect(live().map((r: any) => r.id)).toEqual([made.id])
    expect(db().rows.credit_installments.find((i: any) => i.id === 'inst-1')).toMatchObject({ paid_amount: 0, status: 'outstanding' })
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: made.id }]])
  })

  it('a refused removal takes the new row back and says nothing changed', async () => {
    db().rpcHandlers.remove_credit_payment = () =>
      ({ data: null, error: { code: 'P0001', message: 'Period 2026-11 je zaključan za ovu firmu.' } })
    const onSaved = await open('bank-1')
    await preselected()
    await toDirect()
    await save()

    const made = wrote('transactions')[0].rows[0]
    expect(warning()).toBe('Otplata kredita nije mogla da se ukloni (Period 2026-11 je zaključan za ovu firmu), '
      + 'pa je nova stavka povučena. Ništa nije promenjeno.')
    expect(rpcCalls('soft_delete_row')).toEqual([{
      table: 'rpc', op: 'soft_delete_row', args: { p_table: 'transactions', p_id: made.id, p_deleted_by: 'user-1' },
    }])
    expect(live().map((r: any) => r.id)).toEqual(['bank-1', 'leg-p1', 'leg-i1'])
    expect(screen.getByText('Sačuvaj izmene')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('a double failure says both stand and holds the dialog open', async () => {
    db().rpcHandlers.remove_credit_payment = () =>
      ({ data: null, error: { code: 'P0001', message: 'Period 2026-11 je zaključan za ovu firmu.' } })
    db().failRpc.soft_delete_row = { message: 'dozvola je odbijena' }
    const onSaved = await open('bank-1')
    await preselected()
    await toDirect()
    await save()

    const made = wrote('transactions')[0].rows[0]
    expect(warning()).toBe('Otplata kredita nije mogla da se ukloni (Period 2026-11 je zaključan za ovu firmu), '
      + 'a nova stavka nije mogla da se povuče (dozvola je odbijena). Sada postoje obe: obrišite novu stavku u Glavnoj knjizi.')
    expect(screen.getByText(HELD)).toBeTruthy()
    // Beside the old payment, which stands: a list adds it, replaces nothing.
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: made.id, alongside: true }]])
  })

  it('a removal whose answer was lost is said, reported, and nothing is taken back', async () => {
    db().rpcHandlers.remove_credit_payment = () =>
      ({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } })
    const onSaved = await open('bank-1')
    await preselected()
    await toDirect()
    await save()

    const made = wrote('transactions')[0].rows[0]
    expect(warning()).toBe('TypeError: Failed to fetch — ne zna se da li je otplata uklonjena. '
      + 'Pogledajte njene redove pre nego što pokušate ponovo. Nova stavka je upisana i nije povučena.')
    expect(rpcCalls('soft_delete_row')).toEqual([])
    expect(screen.getByText(HELD)).toBeTruthy()
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: made.id, alongside: true }]])
  })

  it('a not-linked answer takes the new row back and says it is not linked', async () => {
    db().rpcHandlers.remove_credit_payment = () =>
      ({ data: null, error: { code: '22023', message: 'CREDIT_PAYMENT_NOT_LINKED: Ovaj red ne pripada nijednoj povezanoj otplati.' } })
    const onSaved = await open('bank-1')
    await preselected()
    await toDirect()
    await save()

    expect(warning()).toBe(NOT_LINKED)
    expect(rpcCalls('soft_delete_row')).toHaveLength(1)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('the reprice notes are said after the change, as a change', async () => {
    db().rpcHandlers.remove_credit_payment = removesAndReprices
    const onSaved = await open('bank-1')
    await preselected()
    await toDirect()
    await save()

    const made = wrote('transactions')[0].rows[0]
    expect(warning()).toBe(`Transakcija je izmenjena. ${REPRICE_FAILED}`)
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: made.id }]])
  })

  it('a step after the removal that fails says the row was saved, and still says what the removal repriced', async () => {
    db().rpcHandlers.remove_credit_payment = removesAndReprices
    db().rows.v_invoice_status = [{
      id: 'inv-9', company_id: 'co', document_type: 'invoice', type: 'expense', invoice_number: 'UF-9/2026',
      partner_name: 'Dobavljač Primer doo', invoice_date: '2026-11-01', due_date: '2026-11-30',
      currency: 'RSD', amount: 1000, amount_rsd: 1000, exchange_rate: 1, eur_rate: 117.2,
      paid_amount: 0, advance_deducted: 0, calculated_status: 'unpaid',
    }]
    db().failUpsert.invoice_transaction_links = { message: 'veza je prekinuta' }
    const onSaved = await open('bank-1')
    await preselected()
    fireEvent.click(screen.getAllByText('Plaćanje fakture')[0])
    fireEvent.click(await screen.findByText('+ Dodaj'))
    await settle()
    await save()

    const made = wrote('transactions')[0].rows[0]
    expect(made).toMatchObject({ type: 'invoice_payment', statement_line_id: 'sl-1' })
    expect(rpcCalls('remove_credit_payment')).toHaveLength(1)
    // The row stands and the old payment is gone: "nije proknjižena" would be
    // false, and the line the removal said is said with it.
    expect(warning()).toBe(`Stavka je sačuvana, ali čuvanje nije završeno: veza je prekinuta. ${REPRICE_FAILED}`)
    expect(screen.getByText(HELD)).toBeTruthy()
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: made.id }]])
  })

  it('a stavka izvoda moved to pass-through carries its batch and statement line, and takes the fingerprint', async () => {
    const onSaved = await open('bank-1')
    await preselected()
    fireEvent.click(screen.getAllByText('Prolazna stavka')[0])
    await settle()
    await save()

    const made = wrote('passthrough')[0].rows[0]
    expect(made).toMatchObject({
      import_batch_id: 'batch-1', statement_line_id: 'sl-1', statement_number: '7', status: 'unpaired', pair_id: null,
    })
    expect(rpcCalls('remove_credit_payment')[0].args).toMatchObject({ p_hash_to_table: 'passthrough', p_hash_to_id: made.id })
    expect(live('passthrough')[0].import_hash).toBe('h-1')
    expect(onSaved.mock.calls).toEqual([[{ table: 'passthrough', id: made.id }]])
  })
})

describe('a linked credit payment posted again (recredit)', () => {
  /** Untick the paid instalment and tick the next. */
  const moveToInstalment2 = async () => {
    await preselected()
    fireEvent.click(screen.getByText('Rata #1'))
    fireEvent.click(screen.getByText('Rata #2'))
    expect(tick(2).checked).toBe(true)
  }

  it('a credit payment re-posted to another instalment removes then posts, keeping the stavka izvoda', async () => {
    const onSaved = await open('bank-1')
    await moveToInstalment2()
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(rpcCalls('remove_credit_payment')[0].args).toEqual({
      p_row: 'bank-1', p_keep_bank_line: true, p_hash_to_table: null, p_hash_to_id: null,
    })
    // The stavka izvoda's own fields in one checked update, after the removal.
    const bankUpdate = (w: any) => w.table === 'transactions' && w.op === 'update' && w.filters.some((f: any) => f[1] === 'bank-1')
    expect(db().writes.filter(bankUpdate)).toHaveLength(1)
    expect(db().writes.find(bankUpdate).payload).toMatchObject({ type: 'credit_payment', amount: 1000, note: 'Tekst banke' })
    // Then posted on the same stavka izvoda, against instalment 2.
    const legs = wrote('transactions').flatMap((w: any) => w.rows)
    expect(legs.map((l: any) => [l.credit_payment_id, l.amount, l.import_batch_id])).toEqual([
      ['bank-1', 800, 'batch-1'], ['bank-1', 200, 'batch-1'],
    ])
    expect(at(w => w.op === 'remove_credit_payment')).toBeLessThan(at(bankUpdate))
    expect(at(bankUpdate)).toBeLessThan(at(w => w.op === 'insert'))
    // The stavka izvoda stands, with its fingerprint and statement line; the old legs are gone.
    expect(live().find((r: any) => r.id === 'bank-1')).toMatchObject({ import_hash: 'h-1', statement_line_id: 'sl-1' })
    expect(live().filter((r: any) => r.pl_impact).map((r: any) => r.credit_installment_id)).toEqual(['inst-2', 'inst-2'])
    expect(db().rows.credit_installments.map((i: any) => [i.id, i.paid_amount, i.status])).toEqual([
      ['inst-1', 0, 'outstanding'], ['inst-2', 1000, 'paid'],
    ])
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'bank-1', creditPayment: true }]])
  })

  it('a failed re-post says the old payment was removed, and its button stays on', async () => {
    const onSaved = await open('bank-1')
    await moveToInstalment2()
    db().failInsert.transactions = { message: 'disk je pun' }
    await save()

    expect(warning()).toBe('Stara otplata je uklonjena, a nova nije proknjižena: Kredit Primer: red glavnice za ratu 2 '
      + 'nije mogao da se upiše (disk je pun). Proknjižite je ponovo: od stare otplate nije ostalo ništa što bi trebalo poništiti.')
    // Read again: an empty stavka izvoda, which the next press posts (ruling T8a).
    expect(await screen.findByText('Sačuvaj izmene')).toBeTruthy()
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'bank-1', creditPayment: true }]])
  })

  it('a re-post that failed leaves a stavka izvoda that can be posted again', async () => {
    const onSaved = await open('bank-1')
    await moveToInstalment2()
    db().failInsert.transactions = { message: 'disk je pun' }
    await save()
    expect(await screen.findByText('Sačuvaj izmene')).toBeTruthy()
    // Nothing of a payment is left on the line.
    expect(live().filter((r: any) => r.pl_impact)).toEqual([])
    expect(db().rows.credit_installments.map((i: any) => [i.id, i.paid_amount, i.transaction_id])).toEqual([
      ['inst-1', 0, null], ['inst-2', 0, null],
    ])

    // Pressed again, once the disk has room: posted, with no second removal.
    db().failInsert = {}
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await screen.findByText('Transakcija je izmenjena.')

    expect(rpcCalls('remove_credit_payment')).toHaveLength(1)
    expect(live().map((r: any) => [r.id, r.credit_payment_id, r.credit_installment_id])).toEqual([
      ['bank-1', null, null],
      [expect.any(String), 'bank-1', 'inst-2'],
      [expect.any(String), 'bank-1', 'inst-2'],
    ])
    expect(db().rows.credit_installments.map((i: any) => [i.id, i.paid_amount, i.status])).toEqual([
      ['inst-1', 0, 'outstanding'], ['inst-2', 1000, 'paid'],
    ])
    expect(onSaved.mock.calls).toEqual([
      [{ table: 'transactions', id: 'bank-1', creditPayment: true }],
      [{ table: 'transactions', id: 'bank-1', creditPayment: true }],
    ])
  })

  it('a stavka izvoda whose undo left rows standing is not posted again here', async () => {
    await open('bank-1')
    await moveToInstalment2()
    // The interest row is refused, and the principal row cannot be taken back.
    db().failInsert.transactions = { message: 'disk je pun', when: (r: any) => /^Kamata/.test(r.note) }
    db().failDelete.transactions = { message: 'dozvola je odbijena' }
    db().rpcHandlers.delete_transaction_cascade = () => ({ data: null, error: { code: '42501', message: 'dozvola je odbijena' } })
    await save()

    expect(warning()).toBe('Stara otplata je uklonjena, a nova je stala na pola puta: Kredit Primer: red kamate za ratu 2 '
      + 'nije mogao da se upiše (disk je pun). Nije sve moglo da se vrati: Upisani red glavnice ili kamate nije obrisan '
      + '(dozvola je odbijena); i dalje je u Glavnoj knjizi. Deo nje i dalje stoji, pa je ovde ne knjižite ponovo. '
      + 'Obrišite je u Glavnoj knjizi i proknjižite je ponovo.')
    expect(warning()).not.toMatch(/Proknjižite je ponovo:/)
    expect(screen.getByText(HELD)).toBeTruthy()
  })

  it('a failed re-post beside an unlinked credit row says to delete it in Glavna knjiga (ruling T8c)', async () => {
    // An unlinked principal row of the same company, bank and day.
    db().rows.transactions.push(leg('leg-legacy', null, null, 'Glavnica', 50))
    await open('bank-1')
    await moveToInstalment2()
    db().failInsert.transactions = { message: 'disk je pun' }
    await save()

    expect(warning()).toBe('Stara otplata je uklonjena, a nova nije proknjižena: Kredit Primer: red glavnice za ratu 2 '
      + 'nije mogao da se upiše (disk je pun). Njena stavka izvoda ovde ne može ponovo da se proknjiži, jer drugi redovi '
      + 'kredita tog dana mogu biti njeni: obrišite je u Glavnoj knjizi i proknjižite je ponovo.')
    expect(screen.getByText(HELD)).toBeTruthy()
  })

  it('a stavka izvoda that could not be updated says so, after the removal', async () => {
    await open('bank-1')
    await moveToInstalment2()
    db().failUpdate.transactions = { message: 'disk je pun' }
    await save()

    expect(warning()).toBe('Stara otplata je uklonjena, a nova nije proknjižena: stavka izvoda nije mogla da se '
      + 'izmeni (disk je pun). Proknjižite je ponovo: od stare otplate nije ostalo ništa što bi trebalo poništiti.')
    expect(rpcCalls('remove_credit_payment')).toHaveLength(1)
    expect(wrote('transactions')).toEqual([])
  })

  it('a re-post that settles nothing says the old payment was removed', async () => {
    const onSaved = await open('bank-1')
    await moveToInstalment2()
    // Paid in another tab since the list was read.
    db().rows.credit_installments = db().rows.credit_installments.map((i: any) =>
      (i.id === 'inst-2' ? { ...i, paid_amount: 1000, status: 'paid' } : i))
    await save()

    expect(warning()).toBe('Stara otplata je uklonjena, a nova nije proknjižena: ništa nije platila — svaka rata '
      + 'koju navodi već je bila plaćena, ili je iznos premali da bi se stavio na neku od njih. '
      + 'Proknjižite je ponovo: od stare otplate nije ostalo ništa što bi trebalo poništiti.')
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'bank-1', creditPayment: true }]])
  })

  it('a refused removal before a re-post passes the database sentence and writes nothing', async () => {
    db().rpcHandlers.remove_credit_payment = () =>
      ({ data: null, error: { code: '42501', message: 'Samo administrator ili vlasnik može da obriše transakciju.' } })
    const onSaved = await open('bank-1')
    await moveToInstalment2()
    await save()

    expect(warning()).toBe('Samo administrator ili vlasnik može da obriše transakciju.')
    expect(db().writes.filter((w: any) => w.table !== 'rpc')).toEqual([])
    expect(screen.getByText('Sačuvaj izmene')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('a dialog payment whose re-post stopped before a new anchor is reported as removed (ruling T8b)', async () => {
    db().rows.transactions = dialogPayment()
    const onSaved = await open('leg-d2')
    await moveToInstalment2()
    db().failInsert.transactions = { message: 'disk je pun' }
    await save()

    expect(warning()).toBe('Stara otplata je uklonjena, a nova nije proknjižena: disk je pun. '
      + 'Proknjižite je ponovo: od stare otplate nije ostalo ništa što bi trebalo poništiti.')
    expect(live()).toEqual([])
    // Nothing of it stands, and the list behind is told so.
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'leg-d1', removed: true }]])
    expect(screen.getByText(HELD)).toBeTruthy()
  })

  it('a dialog payment re-posted over two instalments that stops at the second says what stands', async () => {
    db().rows.transactions = dialogPayment({ inst2: true })
    db().rows.credit_installments = [
      { ...instalment('inst-1', 1, '2026-11-15', 1000), transaction_id: 'leg-d1' },
      { ...instalment('inst-2', 2, '2026-12-15', 1000), transaction_id: 'leg-d1' },
    ]
    const onSaved = await open('leg-d2')
    await waitFor(() => expect(tick(1).checked && tick(2).checked).toBe(true))
    // The second instalment's principal row is refused.
    db().failInsert.transactions = { message: 'disk je pun', when: (r: any) => /^Glavnica — Kredit Primer #2/.test(r.note) }
    await save()

    const anchor = wrote('transactions')[0].rows[0].id
    expect(warning()).toBe('Stara otplata je uklonjena, a nova je proknjižena samo delimično: disk je pun. '
      + 'Od nove stoji: redovi glavnice i kamate (2) i njen iznos na rati #1. '
      + 'Obrišite je u Glavnoj knjizi i proknjižite je ponovo.')
    expect(live().map((r: any) => [r.credit_payment_id, r.credit_installment_id])).toEqual([
      [anchor, 'inst-1'], [anchor, 'inst-1'],
    ])
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: anchor, creditPayment: true }]])
    expect(screen.getByText(HELD)).toBeTruthy()
  })

  it('a dialog payment whose first row stands with no anchor says it once, and reports the old one gone', async () => {
    db().rows.transactions = dialogPayment()
    const onSaved = await open('leg-d2')
    await preselected()
    // The new first row cannot be made its own payment, nor taken back.
    db().failUpdate.transactions = { message: 'disk je pun' }
    db().rpcHandlers.delete_transaction_cascade = () => ({ data: null, error: { code: '42501', message: 'dozvola je odbijena' } })
    await save()

    const said = warning()
    expect(said).toMatch(/^Stara otplata je uklonjena, a nova je proknjižena samo delimično: Kredit Primer: red glavnice nije mogao da se poveže sa svojim plaćanjem \(disk je pun\)\. Red glavnice od .* JE upisan, a nije mogao da se povuče: .*dozvola je odbijena.*\. Obrišite ga u Glavnoj knjizi ili zamolite administratora da to uradi\. Od nove stoji: jedan red glavnice ili kamate\. Zatim je proknjižite ponovo\.$/)
    expect(said.match(/u Glavnoj knjizi/gi)).toHaveLength(1)
    // No new payment stands to report; the old one is gone.
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'leg-d1', removed: true }]])
  })

  it('a revolving dialog payment re-posted whose schedule was not rewritten is said as posted, not as partly posted', async () => {
    db().rows.credits.push(LINE)
    db().rows.credit_rate_resets = [{ id: 'rr', credit_id: 'cr-r', effective_from: '2026-01-01', reference_rate: 2 }]
    db().rows.credit_movements = [
      { id: 'm0', credit_id: 'cr-r', moved_on: '2026-01-15', kind: 'draw', amount: 400, transaction_id: null },
      { id: 'm1', credit_id: 'cr-r', moved_on: '2026-11-12', kind: 'repay', amount: 400, transaction_id: 'leg-rd' },
    ]
    db().rows.transactions = [
      leg('leg-rd', 'leg-rd', null, 'Glavnica', 400, { import_batch_id: null, note: 'Glavnica — Linija Primer (400,00 RSD)' }),
    ]
    const onSaved = await open('leg-rd')
    await waitFor(() => expect(creditSelect().value).toBe('cr-r'))
    // The schedule's rows cannot be written: the movement is, the rewrite is not.
    db().failInsert.credit_installments = { message: 'disk je pun' }
    await save()

    const said = warning()
    // Recorded with only the rewrite failed is a payment posted, said with
    // the movement's own sentence: never as a re-post that stopped.
    expect(said).toMatch(/^Transakcija je izmenjena\. Linija Primer: Kretanje JE upisano — ne unosite ga ponovo\. Plan otplate nije prepisan: /)
    expect(said).not.toMatch(/delimično|na pola puta|Proknjižite je ponovo/)
    const anchor = wrote('transactions')[0].rows[0].id
    expect(db().rows.credit_movements.map((m: any) => [m.kind, m.transaction_id])).toEqual([['draw', null], ['repay', anchor]])
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: anchor, creditPayment: true }]])
  })

  it('what the removal repriced is said first, before a step after the re-post that failed', async () => {
    db().rows.transactions = dialogPayment()
    // The other instalment is paid by another payment, so this one closes the credit ...
    db().rows.credit_installments[1] = { ...instalment('inst-2', 2, '2026-12-15', 1000), transaction_id: 'other' }
    // ... which cannot be written.
    db().failUpdate.credits = { message: 'disk je pun' }
    db().rpcHandlers.remove_credit_payment = removesAndReprices
    await open('leg-d2')
    await preselected()
    await save()

    expect(warning()).toBe(`Transakcija je izmenjena. ${REPRICE_FAILED} `
      + 'Kredit Primer: plaćanje je proknjiženo, ali kredit nije mogao da se zatvori: disk je pun')
  })

  it('a linked revolving repayment re-posted is weighed without its own old movement', async () => {
    // A line drawn 400 and repaid 400 by this stavka izvoda: weighed WITH its
    // own repayment it owes nothing, and repaying 400 again would be refused.
    db().rows.credits.push(LINE)
    db().rows.credit_rate_resets = [{ id: 'rr', credit_id: 'cr-r', effective_from: '2026-01-01', reference_rate: 2 }]
    db().rows.credit_movements = [
      { id: 'm0', credit_id: 'cr-r', moved_on: '2026-01-15', kind: 'draw', amount: 400, transaction_id: null },
      { id: 'm1', credit_id: 'cr-r', moved_on: '2026-11-12', kind: 'repay', amount: 400, transaction_id: 'bank-r' },
    ]
    db().rows.transactions = [
      { ...BANK_LINE, id: 'bank-r', amount: 400, amount_rsd: 400, amount_eur: 3.41, import_hash: 'h-r' },
      leg('leg-r', 'bank-r', null, 'Glavnica', 400, { note: 'Glavnica — Linija Primer (400,00 RSD) | stavka izvoda: Tekst banke' }),
    ]
    const onSaved = await open('bank-r')
    // Preselected: the line, and its principal.
    await waitFor(() => expect(creditSelect().value).toBe('cr-r'))
    // The review counts as a person reads: one principal row, no instalments.
    goTo('Pregled')
    expect(screen.getByText('Uklanja se ova otplata: njen red glavnice, i povraćaj koji je upisala na liniji.')).toBeTruthy()
    expect(screen.queryByText(/\(1\)|\b0 rat/)).toBeNull()
    await save()

    expect(warning()).not.toMatch(/Ništa nije/)
    expect(rpcCalls('remove_credit_payment')[0].args).toMatchObject({ p_row: 'bank-r', p_keep_bank_line: true })
    // The old movement went with the removal; the new one is on the kept line.
    expect(db().rows.credit_movements.map((m: any) => [m.id, m.kind, Number(m.amount), m.transaction_id])).toEqual([
      ['m0', 'draw', 400, null], [expect.any(String), 'repay', 400, 'bank-r'],
    ])
    expect(live().filter((r: any) => r.pl_impact).map((r: any) => [r.credit_payment_id, Number(r.amount)])).toEqual([['bank-r', 400]])
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'bank-r', creditPayment: true }]])
  })

  it('a dialog payment re-posted writes a new anchor', async () => {
    db().rows.transactions = dialogPayment()
    const onSaved = await open('leg-d2')
    await moveToInstalment2()
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(rpcCalls('remove_credit_payment')[0].args).toEqual({
      p_row: 'leg-d1', p_keep_bank_line: false, p_hash_to_table: null, p_hash_to_id: null,
    })
    // Two new legs, the first its own payment: the new anchor.
    const legs = wrote('transactions').flatMap((w: any) => w.rows)
    expect(legs).toHaveLength(2)
    const anchor = legs[0].id
    expect(wrote('transactions', 'update').some((w: any) =>
      w.payload.credit_payment_id === anchor && w.filters.some((f: any) => f[1] === anchor))).toBe(true)
    expect(live().map((r: any) => [r.id, r.credit_payment_id, r.credit_installment_id, r.note])).toEqual([
      [anchor, anchor, 'inst-2', 'Glavnica — Kredit Primer #2 (800,00 RSD) | stavka izvoda: Uneta napomena'],
      [legs[1].id, anchor, 'inst-2', 'Kamata — Kredit Primer #2 (200,00 RSD) | stavka izvoda: Uneta napomena'],
    ])
    // The old payment's row was never written as a stavka izvoda.
    expect(wrote('transactions', 'update').some((w: any) => w.filters.some((f: any) => f[1] === 'leg-d1'))).toBe(false)
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: anchor, creditPayment: true }]])
  })

  // ── A principal payment on an instalment whose interest is already paid ──
  //
  // One bank pays an instalment with a principal line and an interest line.
  // With the interest line already posted, a principal payment must find all
  // of the principal still due and none of the interest: read principal-first
  // from `paid_amount` it was spread over both legs, and the interest was
  // booked twice (Mintflow 37aca16, 4818e0f).
  describe('onto an instalment whose interest is already paid', () => {
    const principalOnly = () => leg('leg-d1', 'leg-d1', 'inst-1', 'Glavnica', 800, {
      import_batch_id: null, note: 'Glavnica — Kredit Primer #1 (800,00 RSD) | stavka izvoda: Uneta napomena',
    })
    const interestOf2 = (over: Record<string, unknown> = {}) => leg('leg-x', 'leg-x', 'inst-2', 'Kamata', 200, {
      import_batch_id: null, note: 'Kamata — Kredit Primer #2 (200,00 RSD)', ...over,
    })
    const setUp = (rows: any[]) => {
      db().rows.transactions = rows
      db().rows.credit_installments = [
        { ...instalment('inst-1', 1, '2026-11-15', 800), transaction_id: 'leg-d1' },
        { ...instalment('inst-2', 2, '2026-12-15', 200), transaction_id: 'leg-x' },
      ]
    }
    /** The headings are the test system categories. */
    const newLegs = () => wrote('transactions').flatMap((w: any) => w.rows)
      .map((l: any) => [l.pl_subcategory, l.amount, l.note.replace(/ \(.*$/, '')])
    const SPLIT_AS_BEFORE = 'Kredit Primer, rata #2: ono što je na njoj već plaćeno nije moglo da se pročita posebno '
      + 'za glavnicu i kamatu, pa je ovo plaćanje podeljeno kao ranije (prvo glavnica). '
      + 'Proverite njene redove glavnice i kamate.'

    it('the principal payment pays principal only', async () => {
      setUp([principalOnly(), interestOf2()])
      await open('leg-d1')
      await moveToInstalment2()
      await save()

      expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
      expect(newLegs()).toEqual([['Otplata glavnice', 800, 'Glavnica — Kredit Primer #2']])
      expect(warning()).not.toContain('podeljeno kao ranije')
      expect(db().rows.credit_installments.find((i: any) => i.id === 'inst-2'))
        .toMatchObject({ paid_amount: 1000, status: 'paid' })
    })

    it('an interest row of #2 with no instalment link counts by its note', async () => {
      setUp([principalOnly(), interestOf2({ credit_installment_id: null })])
      await open('leg-d1')
      await moveToInstalment2()
      await save()

      expect(newLegs()).toEqual([['Otplata glavnice', 800, 'Glavnica — Kredit Primer #2']])
      expect(warning()).not.toContain('podeljeno kao ranije')
    })

    it('falls back to principal first when no row accounts for what the instalment holds, and says so', async () => {
      setUp([principalOnly()])
      await open('leg-d1')
      await moveToInstalment2()
      await save()

      expect(newLegs()).toEqual([
        ['Otplata glavnice', 600, 'Glavnica — Kredit Primer #2'],
        ['Kamata na kredite', 200, 'Kamata — Kredit Primer #2'],
      ])
      // Said, and nothing stopped: everything was written and the instalment took it.
      expect(warning()).toContain(SPLIT_AS_BEFORE)
      expect(db().rows.credit_installments.find((i: any) => i.id === 'inst-2'))
        .toMatchObject({ paid_amount: 1000, status: 'paid' })
    })
  })
})
