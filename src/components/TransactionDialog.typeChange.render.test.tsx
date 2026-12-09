import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import TransactionDialog from './TransactionDialog'

/**
 * ─── A saved row whose type is changed ──────────────────────────────────────
 *
 * Changing the type of a saved row may move it to the other table, release the
 * invoices it paid, or release its pass-through pair. Ported from Mintflow's
 * twin (f16c68e, 8277fc9, 4cc380e), with Serbian sentences and invented names
 * and figures.
 *
 * Driven through the real dialog over a mocked database — the mock
 * `TransactionDialog.movements.render.test.tsx` uses, with these differences:
 * `.delete()...select(...)` answers the rows it removed, `soft_delete_row`
 * marks the row it names, and a write can be refused per table.
 */

jest.mock('../supabase', () => {
  const db: any = {
    rows: {} as Record<string, any[]>,
    /** Every write the dialog sent, in order, with the filters it narrowed by. */
    writes: [] as any[],
    /** `{ table: {message} }` — every insert on that table fails. */
    failInsert: {} as Record<string, { message: string } | undefined>,
    /** `{ table: {message} }` — every update / delete on that table is refused, and not recorded. */
    failUpdate: {} as Record<string, { message: string } | undefined>,
    failDelete: {} as Record<string, { message: string } | undefined>,
    /** One update refused by what it narrows on, when a whole table is too wide. */
    failUpdateIf: null as any,
    /** Called before every update settles: another tab writing in between. */
    beforeUpdate: null as any,
    /** A table whose every read is refused. */
    failSelect: null as string | null,
    /** Every rpc the dialog called, and `{ fn: error }` for one that fails. */
    rpcs: [] as { fn: string; args: any }[],
    failRpc: {} as Record<string, { message: string } | undefined>,
    seq: 0,
  }

  const make = (table: string) => {
    const st: any = {
      op: 'select', payload: null, filters: [] as [string, any][],
      single: false, head: false, cols: '', order: [] as [string, boolean][], range: null,
      ors: [] as string[],
    }
    /**
     * `.or('a.is.null,a.eq.x')` narrows too: a write guarded by it has to be
     * able to match nothing here, as it can in PostgREST. Only `is` and `eq`.
     */
    const orHolds = (r: any, expr: string) => expr.split(',').some(clause => {
      const [col, op, ...rest] = clause.split('.')
      const v = rest.join('.')
      if (op === 'is') return v === 'null' ? r[col] === null || r[col] === undefined : String(r[col]) === v
      if (op === 'eq') return r[col] !== null && r[col] !== undefined && String(r[col]) === v
      return true
    })
    const matches = (r: any) =>
      st.filters.every((f: [string, any]) =>
        (f[1] && typeof f[1] === 'object' && Array.isArray(f[1].in) ? f[1].in.includes(r[f[0]]) : r[f[0]] === f[1]))
      && st.ors.every((expr: string) => orHolds(r, expr))

    const sorted = (rows: any[]) => {
      if (st.order.length === 0) return rows
      return [...rows].sort((a, b) => {
        for (const [col, asc] of st.order as [string, boolean][]) {
          const x = a[col]
          const y = b[col]
          if (x === y) continue
          if (x === null || x === undefined) return 1
          if (y === null || y === undefined) return -1
          const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
          if (d !== 0) return asc ? d : -d
        }
        return 0
      })
    }

    /** A read answers THE COLUMNS IT ASKED FOR, and no others. */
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
        db.writes.push({ table, op: 'insert', rows: made, filters: st.filters })
        if (fail) return { data: null, error: fail }
        db.rows[table] = [...(db.rows[table] || []), ...made]
        const back = made.map(project)
        return { data: st.single ? back[0] : back, error: null }
      }
      if (st.op === 'upsert') {
        // One row, replacing the row its conflict columns name, or added.
        const same = (r: any) => st.conflict.every((k: string) => r[k] === st.payload[k])
        const list = db.rows[table] || []
        const was = list.find(same)
        const row = { ...(was || { id: `${table}-${++db.seq}` }), ...st.payload }
        db.writes.push({ table, op: 'upsert', rows: [row], filters: st.filters })
        db.rows[table] = was ? list.map((r: any) => (r === was ? row : r)) : [...list, row]
        return { data: null, error: null }
      }
      if (st.op === 'update') {
        if (db.beforeUpdate) db.beforeUpdate(table, st.filters)
        if (db.failUpdate[table]) return { data: null, error: db.failUpdate[table] }
        const refused = db.failUpdateIf && db.failUpdateIf(table, st.filters)
        if (refused) return { data: null, error: refused }
        db.writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        const hit = (db.rows[table] || []).filter(matches)
        db.rows[table] = (db.rows[table] || []).map((r: any) => (matches(r) ? { ...r, ...st.payload } : r))
        return { data: hit.map((r: any) => project({ ...r, ...st.payload })), error: null }
      }
      if (st.op === 'delete') {
        // `.delete()...select(...)` answers the rows it removed, so a released
        // invoice is something a test can see.
        if (db.failDelete[table]) return { data: null, error: db.failDelete[table] }
        const hit = (db.rows[table] || []).filter(matches)
        db.writes.push({ table, op: 'delete', rows: hit, filters: st.filters })
        db.rows[table] = (db.rows[table] || []).filter((r: any) => !matches(r))
        return { data: st.returning ? hit.map(project) : null, error: null }
      }
      if (db.failSelect === table) return { data: null, error: { message: 'čitanje odbijeno' } }
      const rows = sorted((db.rows[table] || []).filter(matches)).map(project)
      if (st.single) return { data: rows[0] ?? null, error: null }
      if (st.head) return { data: null, count: rows.length, error: null }
      return { data: rows, count: rows.length, error: null }
    }

    const c: any = {}
    c.select = (cols: string, opts?: any) => {
      st.cols = cols || ''
      if (opts && opts.head) st.head = true
      // After a write, `.select()` asks for the rows it touched.
      if (st.op !== 'select') st.returning = true
      return c
    }
    c.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return c }
    c.upsert = (payload: any, opts?: { onConflict?: string }) => {
      st.op = 'upsert'; st.payload = payload; st.conflict = String(opts?.onConflict || 'id').split(','); return c
    }
    c.update = (payload: any) => { st.op = 'update'; st.payload = payload; return c }
    c.delete = () => { st.op = 'delete'; return c }
    c.eq = (col: string, v: any) => { st.filters.push([col, v]); return c }
    // `.in()` narrows an update (the instalment link names its legs by id);
    // on a read it narrows nothing, as before.
    c.in = (col: string, v: any[]) => { if (st.op === 'update') st.filters.push([col, { in: v }]); return c }
    c.single = () => { st.single = true; return Promise.resolve(settle()) }
    c.maybeSingle = () => { st.single = true; return Promise.resolve(settle()) }
    // `range` has to shorten the page or `fetchAllPages` never stops asking.
    c.range = (from: number, to: number) => { st.range = [from, to]; return c }
    c.order = (col: string, opts?: { ascending?: boolean }) => {
      st.order.push([col, opts?.ascending !== false])
      return c
    }
    c.or = (expr: string) => { st.ors.push(expr); return c }
    ;['neq', 'gt', 'gte', 'lt', 'lte', 'is', 'not', 'filter', 'limit', 'ilike']
      .forEach(m => { c[m] = () => c })
    c.then = (ok: any, err: any) => {
      const out: any = settle()
      if (st.range && out.data && Array.isArray(out.data)) {
        out.data = out.data.slice(st.range[0], st.range[1] + 1)
      }
      return Promise.resolve(out).then(ok, err)
    }
    return c
  }

  const rpc = (fn: string, args: any) => {
    db.rpcs.push({ fn, args })
    const fail = db.failRpc[fn]
    if (fail) return Promise.resolve({ data: null, error: fail })
    // `soft_delete_row` marks the row, and answers false for one already gone.
    if (fn === 'soft_delete_row') {
      const list = db.rows[args.p_table] || []
      const row = list.find((r: any) => r.id === args.p_id)
      if (!row || row.deleted_at) return Promise.resolve({ data: false, error: null })
      db.rows[args.p_table] = list.map((r: any) =>
        (r.id === args.p_id ? { ...r, deleted_at: '2026-12-09T00:00:00Z' } : r))
      return Promise.resolve({ data: true, error: null })
    }
    return Promise.resolve({ data: null, error: null })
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

const INVOICE_LINK = {
  invoice_id: 'inv-1', transaction_id: 'tx-ip', allocated_amount: 1000, allocated_amount_rsd: 1000,
  invoices: {
    id: 'inv-1', invoice_number: 'UF-1/2026', invoice_date: '2026-11-01', due_date: '2026-11-30',
    currency: 'RSD', amount: 1000, amount_rsd: 1000, exchange_rate: 1, eur_rate: 117.2,
    project_id: null, type: 'expense', advance_deducted: 0, parent_invoice_id: null,
    partners: { name: 'Dobavljač Primer doo' },
  },
}

/** A saved row, classified so it is a valid direct expense whatever it is now. */
const savedRow = (over: Record<string, unknown> = {}) => ({
  id: 'tx-ip', company_id: 'co', bank_id: 'b1', partner_id: null,
  transaction_date: '2026-11-12', statement_number: '7',
  type: 'invoice_payment', tx_subtype: 'expense', is_advance: false,
  currency: 'RSD', amount: 1000, exchange_rate: 1, eur_rate: 117.2,
  amount_rsd: 1000, amount_eur: 8.53,
  is_indexed: false, pl_impact: false,
  pl_category: 'Kancelarija', pl_subcategory: null, department: 'Uprava',
  revenue_stream: null, project_id: null, dept_split_type: 'none',
  cf_type: 'one_time', cf_frequency: null, cf_next_month_est: null,
  cf_accrual_from: null, cf_accrual_to: null, cf_capex_months: null, cf_reimbursable_date: null,
  account_number: null, model: null, reference_number: null,
  note: null, tags: null, status: 'posted',
  ...over,
})

/** A pass-through entry as it sits in its table. */
const savedEntry = (over: Record<string, unknown> = {}) => ({
  id: 'pt-1', company_id: 'co', bank_id: 'b1', partner_id: null, transaction_date: '2026-11-12',
  direction: 'out', period_month: '2026-11', currency: 'RSD', amount: 1000, exchange_rate: 1,
  eur_rate: 117.2, amount_rsd: 1000, amount_eur: 8.53, status: 'unpaired', pair_id: null,
  // Read by the dialog as it would read a classification it is given.
  pl_category: 'Kancelarija', department: 'Uprava', cf_type: 'one_time',
  ...over,
})

beforeEach(() => {
  const d = db()
  d.seq = 0
  d.writes.length = 0
  d.failInsert = {}
  d.failUpdate = {}
  d.failDelete = {}
  d.failUpdateIf = null
  d.beforeUpdate = null
  d.failSelect = null
  d.rpcs = []
  d.failRpc = {}
  d.rows = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    pl_categories: [{ id: 'c1', name: 'Kancelarija', type: 'expense', sort_order: 1 }],
    pl_subcategories: [],
    departments: [{ id: 'd1', name: 'Uprava', sort_order: 1 }],
    partner_accounts: [], partners: [], quick_fill_scripts: [], pl_splits: [],
    v_invoice_status: [], invoice_transaction_links: [], invoices: [],
    transactions: [], passthrough: [],
    credits: [], credit_movements: [], credit_rate_resets: [], credit_installments: [],
  }
})

afterEach(cleanup)

// ── Driving the dialog ────────────────────────────────────────────────────

const goTo = (title: string) => fireEvent.click(screen.getAllByText(title)[0])

/** A type card on the classification step, by its title. */
const chooseType = (label: string) => fireEvent.click(screen.getAllByText(label)[0])

const wrote = (table: string, op = 'insert') =>
  db().writes.filter((w: any) => w.table === table && w.op === op)

/** Lets the dialog read what it reads on open. */
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }
}

/** Open a saved row and land on the classification step. */
const openSaved = async (
  row: Record<string, unknown>, sourceTable?: 'transactions' | 'passthrough', onSaved?: jest.Mock,
) => {
  render(<TransactionDialog onClose={jest.fn()} transaction={row} sourceTable={sourceTable} onSaved={onSaved} />)
  await screen.findByText('Izmena transakcije')
  await settle()
  goTo('Tip i klasifikacija')
  await settle()
}

const SAVE = /^(Proknjiži transakciju|Sačuvaj izmene)$/
const DONE = /^Transakcija je (proknjižena|izmenjena|premeštena|pretvorena u otplatu kredita)\.$/

/**
 * Everything the dialog is currently warning about, in one string: the
 * innermost `div` that still holds a `⚠` is the banner itself.
 */
const warning = () => {
  const holds = (el: Element) => /⚠/.test(el.textContent || '')
  return Array.from(document.querySelectorAll('div'))
    .filter(d => holds(d) && !Array.from(d.querySelectorAll('div')).some(holds))
    .map(d => (d.textContent || '').replace(/⚠️?/g, '').replace(/×\s*$/, '').trim())
    .join(' | ')
}

/** Press save and wait for the dialog to say what happened. */
const save = async () => {
  if (!screen.queryByText(SAVE)) goTo('Pregled')
  fireEvent.click(await screen.findByText(SAVE))
  await waitFor(() => expect(Boolean(screen.queryByText(DONE)) || warning() !== '').toBe(true))
  await settle()
}

/** An invoice payment that closed UF-1/2026, opened for editing. */
const openPaymentOfInv1 = async (status = 'unpaid') => {
  const row = savedRow()
  const d = db()
  d.rows.transactions = [row]
  d.rows.invoice_transaction_links = [INVOICE_LINK]
  d.rows.invoices = [{ id: 'inv-1', invoice_number: 'UF-1/2026', status: 'paid' }]
  d.rows.v_invoice_status = [{
    id: 'inv-1', company_id: 'co', document_type: 'invoice', amount: 1000, paid_amount: 1000,
    calculated_status: status,
  }]
  await openSaved(row)
  await screen.findByText('Fakture koje ovo plaćanje zatvara')
}

// ── The tests ─────────────────────────────────────────────────────────────

describe('a type change on a saved row', () => {
  it('names the invoices a type change releases, on the review step', async () => {
    await openPaymentOfInv1()
    chooseType('Direktna transakcija')
    goTo('Pregled')

    expect(screen.getByText(
      /Čuvanjem u tipu „Direktna transakcija“ od ovog plaćanja se odvaja 1 faktura — UF-1\/2026\./)).toBeTruthy()
  })

  it('releases them on confirm and refreshes their status', async () => {
    await openPaymentOfInv1()
    chooseType('Direktna transakcija')
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(wrote('invoice_transaction_links', 'delete')).toHaveLength(1)
    expect(wrote('invoices', 'update')[0].payload).toEqual({ status: 'unpaid' })
    // the links first — the write that can be taken back — then the row,
    // then the invoices' status once both stand
    const order = db().writes.map((w: any) => `${w.table}.${w.op}`)
    expect(order.indexOf('invoice_transaction_links.delete')).toBeLessThan(order.indexOf('transactions.update'))
    expect(order.indexOf('transactions.update')).toBeLessThan(order.indexOf('invoices.update'))
  })

  it('a refused release leaves the row as it was and says nothing changed', async () => {
    await openPaymentOfInv1()
    db().failDelete.invoice_transaction_links = { message: 'Ova veza nosi plaćanje predračuna.' }
    chooseType('Direktna transakcija')
    await save()

    expect(warning()).toMatch(/Ova veza nosi plaćanje predračuna\.\)\. Ništa nije promenjeno\./)
    expect(wrote('transactions', 'update')).toHaveLength(0)
    expect(db().rows.transactions[0]).toMatchObject({ type: 'invoice_payment' })
    expect(db().rows.invoice_transaction_links).toHaveLength(1)
  })

  it('a row the database refuses gets its released links written back', async () => {
    await openPaymentOfInv1()
    db().failUpdate.transactions = { message: 'Period 2026-11 je zaključan za ovu firmu.' }
    chooseType('Direktna transakcija')
    await save()

    expect(warning()).toContain(
      'Period 2026-11 je zaključan za ovu firmu. Fakture koje je ova transakcija zatvarala ponovo su vezane za nju — ništa nije promenjeno.')
    // released first, then written back
    expect(wrote('invoice_transaction_links', 'delete')).toHaveLength(1)
    expect(db().rows.invoice_transaction_links).toEqual([
      expect.objectContaining({ invoice_id: 'inv-1', transaction_id: 'tx-ip' }),
    ])
    expect(wrote('invoices', 'update')).toHaveLength(0)
  })

  it('a type change is refused while the links could not be read', async () => {
    const row = savedRow()
    db().rows.transactions = [row]
    db().failSelect = 'invoice_transaction_links'
    await openSaved(row)
    await waitFor(() => expect(warning()).toContain('Fakture koje ovo plaćanje zatvara nisu mogle da se učitaju'))
    chooseType('Direktna transakcija')
    await save()

    expect(warning()).toContain('pa mu se tip ne može promeniti')
    expect(db().writes).toHaveLength(0)
  })

  it('a direct row linked to a bill keeps its link on an edit that does not change its type', async () => {
    const row = savedRow({ type: 'direct', pl_impact: true })
    const d = db()
    d.rows.transactions = [row]
    d.rows.invoice_transaction_links = [INVOICE_LINK]
    d.rows.v_invoice_status = [{
      id: 'inv-1', company_id: 'co', amount: 1000, paid_amount: 1000, calculated_status: 'paid',
    }]
    await openSaved(row)
    goTo('Pregled')
    expect(screen.queryByText(/se odvaja 1 faktura/)).toBeNull()
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(wrote('invoice_transaction_links', 'delete')).toHaveLength(0)
  })

  it('a move carries the statement batch and fingerprint', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true, import_batch_id: 'b-1', import_hash: 'h-1' })
    db().rows.transactions = [row]
    await openSaved(row)
    chooseType('Prolazna stavka')
    await save()

    expect(wrote('passthrough')[0].rows[0]).toMatchObject({
      import_batch_id: 'b-1', import_hash: 'h-1', pair_id: null, status: 'unpaired',
    })
    expect(db().rpcs.map((r: any) => r.fn)).toContain('soft_delete_row')
    expect(screen.getByText('Transakcija je premeštena.')).toBeTruthy()
  })

  it('a moved row leaves its fingerprint behind before it is soft-deleted', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true, import_batch_id: 'b-1', import_hash: 'h-1' })
    db().rows.transactions = [row]
    await openSaved(row)
    chooseType('Prolazna stavka')
    await save()

    const cleared = wrote('transactions', 'update')
    expect(cleared).toHaveLength(1)
    expect(cleared[0].payload).toEqual({ import_hash: null })
    expect(db().rows.transactions[0].deleted_at).toBeTruthy()
  })

  it('a pass-through moved out keeps its statement batch on the new row', async () => {
    const pt = savedEntry({ import_batch_id: 'b-2', import_hash: 'h-2' })
    db().rows.passthrough = [pt]
    await openSaved(pt, 'passthrough')
    chooseType('Direktna transakcija')
    await save()

    expect(screen.getByText('Transakcija je premeštena.')).toBeTruthy()
    expect(wrote('transactions')).toHaveLength(1)
    expect(wrote('transactions')[0].rows[0]).toMatchObject({ import_batch_id: 'b-2', import_hash: 'h-2' })
    expect(db().rows.passthrough[0]).toMatchObject({ import_hash: null })
    expect(db().rows.passthrough[0].deleted_at).toBeTruthy()
  })

  it('a paired pass-through says it releases its pair, and does on confirm', async () => {
    const pt = savedEntry({ status: 'paired', pair_id: 'pt-9' })
    db().rows.passthrough = [pt, { id: 'pt-9', pair_id: 'pt-1', status: 'paired' }]
    await openSaved(pt, 'passthrough')
    chooseType('Direktna transakcija')
    goTo('Pregled')

    expect(screen.getByText(/Čuvanjem u tipu „Direktna transakcija“ ova stavka se odvaja od svog para/)).toBeTruthy()
    await save()
    expect(screen.getByText('Transakcija je premeštena.')).toBeTruthy()
    expect(db().rows.passthrough.find((p: any) => p.id === 'pt-9')).toMatchObject({ pair_id: null, status: 'unpaired' })
  })

  it('a move refused by the database says so and leaves the source in place', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true, import_hash: 'h-1' })
    db().rows.transactions = [row]
    db().failRpc.soft_delete_row = { message: 'Period 2026-11 je zaključan za ovu firmu.' }
    await openSaved(row)
    chooseType('Prolazna stavka')
    await save()

    expect(warning()).toContain('Originalna transakcija nije mogla da se ukloni (Period 2026-11 je zaključan za ovu firmu.). '
      + 'Prolazna stavka je povučena — ništa nije promenjeno.')
    expect(db().rows.passthrough).toEqual([])
    expect(db().rows.transactions[0]).toMatchObject({ import_hash: 'h-1' })
  })
})

describe('a write that fails after the row was saved', () => {
  it('says it was saved and holds the dialog, with the button off', async () => {
    await openPaymentOfInv1('paid')
    // The row is written; the invoice status refresh after it is refused.
    db().failUpdate.invoices = { message: 'permission denied' }
    await save()

    expect(wrote('transactions', 'update')).toHaveLength(1)
    expect(warning()).toContain('Stavka je sačuvana, ali čuvanje nije završeno: permission denied')
    expect(warning()).not.toContain('Transakcija nije proknjižena')
    // The button is off: a second press would act on a row already saved.
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })
})

// ── A saved row converted into a credit payment ───────────────────────────

const ANNUITY = 'cr-anuitet'

const annuity = {
  id: ANNUITY, name: 'Kredit Primer', bank: 'Banka Primer',
  rate_description: '5% fiksno', currency: 'RSD', kind: 'annuity',
  status: 'active', disbursement_date: '2025-01-01', maturity_date: '2030-01-01',
  rate_margin: null, principal_amount: 1000, day_count: 365, credit_limit: null,
}

const firstInstalment = {
  id: 'inst-1', credit_id: ANNUITY, installment_no: 1, due_date: '2026-11-30',
  principal_amount: 100, interest_amount: 20, total_amount: 120,
  status: 'outstanding', paid_amount: 0, paid_date: null, transaction_id: null,
}

/** A direct expense of 120 RSD, the size of the first instalment. */
const directOf120 = (over: Record<string, unknown> = {}) => savedRow({
  id: 'tx-d', type: 'direct', pl_impact: true, amount: 120, amount_rsd: 120, amount_eur: 1.02, ...over,
})

/** The credit picker, which is the only `<select>` the selector renders. */
const creditSelect = () =>
  (screen.getByText(/Izaberite (kredit i rate|liniju kojoj se vraća glavnica)/)
    .parentElement as HTMLElement).querySelector('select') as HTMLSelectElement

const creditLegs = () => wrote('transactions')
  .flatMap((w: any) => w.rows)
  .filter((r: any) => r.type === 'credit_payment' && r.pl_impact === true)

/** Open the row, make it a credit payment on the annuity, its first instalment ticked. */
const openAsCreditPayment = async (row: Record<string, unknown>, onSaved?: jest.Mock) => {
  const d = db()
  d.rows.transactions = [row]
  d.rows.credits = [annuity]
  d.rows.credit_installments = [firstInstalment]
  await openSaved(row, undefined, onSaved)
  chooseType('Otplata kredita')
  await screen.findByText(/Izaberite kredit i rate/)
  await waitFor(() => expect(creditSelect().querySelectorAll('option').length).toBe(2))
  fireEvent.change(creditSelect(), { target: { value: ANNUITY } })
  await screen.findByText(/Rata #1/)
  await settle()
}

describe('a saved row converted into a credit payment', () => {
  it('the row becomes the bank line, and its legs and instalment are written beside it', async () => {
    await openAsCreditPayment(directOf120({ import_batch_id: 'b-1', import_hash: 'h-1' }))
    await save()

    expect(wrote('transactions', 'update')[0]).toMatchObject({
      payload: expect.objectContaining({ type: 'credit_payment', pl_impact: false }),
    })
    expect(creditLegs()).toHaveLength(2)
    expect(wrote('credit_installments', 'update')[0].payload).toMatchObject({ transaction_id: 'tx-d' })
    expect(screen.getByText('Transakcija je pretvorena u otplatu kredita.')).toBeTruthy()
    // in place: the same row, its fingerprint kept, its classification gone
    expect(db().rows.transactions.find((r: any) => r.id === 'tx-d')).toMatchObject({
      type: 'credit_payment', pl_impact: false, pl_category: null, import_hash: 'h-1', import_batch_id: 'b-1',
    })
    // the legs stay in the statement
    expect(creditLegs().map((l: any) => l.import_batch_id)).toEqual(['b-1', 'b-1'])
  })

  it('a credit payment row refuses a change of type as not linked, and says the way round it', async () => {
    const row = savedRow({ id: 'tx-c', type: 'credit_payment', pl_impact: false, pl_category: null })
    db().rows.transactions = [row]
    await openSaved(row)
    chooseType('Direktna transakcija')
    goTo('Pregled')
    fireEvent.click(await screen.findByText(SAVE))
    await waitFor(() => expect(warning()).toContain('Obrišite njene redove jedan po jedan u Glavnoj knjizi i proknjižite je ponovo'))

    expect(db().writes).toHaveLength(0)
  })

  it('a conversion that settles nothing says so bare, and leaves the row as it was', async () => {
    await openAsCreditPayment(directOf120())
    // Paid in full in another tab while this dialog held its list.
    db().rows.credit_installments = [{ ...firstInstalment, status: 'paid', paid_amount: 120 }]
    await save()

    expect(warning()).toContain('ništa nije promenjeno — svaka rata koju ovo plaćanje navodi već je bila plaćena')
    expect(warning()).not.toContain('Transakcija nije proknjižena')
    expect(screen.queryByText('Transakcija je pretvorena u otplatu kredita.')).toBeNull()
    expect(db().rows.transactions[0]).toMatchObject({ type: 'direct', pl_impact: true, pl_category: 'Kancelarija' })
    expect(creditLegs()).toHaveLength(0)
  })

  it('a conversion whose posting cannot be taken back says the row was saved, and holds the dialog', async () => {
    await openAsCreditPayment(directOf120())
    // The instalment refuses its mark, and the legs then cannot be deleted.
    db().failUpdate.credit_installments = { message: 'deadlock' }
    db().failDelete.transactions = { message: 'permission denied' }
    await save()

    expect(warning()).toContain('Stavka je sačuvana, ali čuvanje nije završeno:')
    expect(warning()).toContain('transakcija tx-d ostaje stavka izvoda ove otplate kredita')
    expect(warning()).not.toContain('Transakcija nije proknjižena')
    expect(db().rows.transactions.find((r: any) => r.id === 'tx-d')).toMatchObject({ type: 'credit_payment', pl_impact: false })
    // Pressed again it would post a second set of legs beside these.
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })
})

// ── Pairing a pass-through in the entry dialog (Mintflow fb441f5, f0eb68f) ──

/** A pass-through ISPLATA in dinars, so its book amount is its amount. */
const ptRow = (over: Record<string, unknown> = {}) => savedEntry({ note: null, ...over })

/** The other side: an UPLATA of the same company, on a date of its own. */
const ptIn = (over: Record<string, unknown> = {}) => ptRow({
  id: 'pt-2', direction: 'in', transaction_date: '2026-11-10', ...over,
})

/** Open a pass-through entry and land on the classification step. */
const openPassthrough = async (row: Record<string, unknown>) => {
  await openSaved(row, 'passthrough')
  await screen.findByText('Upari sa postojećom stavkom')
}

const ptById = (id: string) => db().rows.passthrough.find((p: any) => p.id === id)

describe('pairing a pass-through', () => {
  it('offers an unpaired entry of the other direction and marks a balanced pair', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn()]
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    expect(screen.getByText('Iznosi se slažu — par će biti usklađen.')).toBeTruthy()
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(wrote('passthrough', 'update')[0].payload).toMatchObject({ pair_id: 'pt-2', status: 'balanced' })
    expect(wrote('passthrough', 'update')[1]).toMatchObject({ payload: { pair_id: 'pt-1', status: 'balanced' } })
  })

  it('does not offer the entry itself, nor one of its own direction', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptRow({ id: 'pt-3', transaction_date: '2026-11-05' })]
    await openPassthrough(pt1)
    await screen.findByText('Za ovu firmu nema neuparenih stavki (UPLATA).')

    expect(screen.queryByText(/2026-11-05/)).toBeNull()
    expect(screen.queryByText(/2026-11-12 ·/)).toBeNull()
  })

  it('a difference is said before the save, and the pair is paired but not balanced', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn({ amount: 900, amount_rsd: 900 })]
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    expect(screen.getByText(/^Razlika od 100,00 RSD — par će biti uparen, ali neusklađen\.$/)).toBeTruthy()
    await save()

    expect(wrote('passthrough', 'update')[0].payload).toMatchObject({ pair_id: 'pt-2', status: 'paired' })
    expect(wrote('passthrough', 'update')[1].payload).toEqual({ pair_id: 'pt-1', status: 'paired' })
  })

  it('a plain edit of a paired entry keeps its pair', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [pt1, ptIn({ pair_id: 'pt-1', status: 'balanced' })]
    await openPassthrough(pt1)
    fireEvent.change(screen.getByPlaceholderText('Opis prolazne stavke…'), { target: { value: 'Ispravljeno' } })
    goTo('Pregled')
    await screen.findByText('— · 2026-11-10')
    await save()

    expect(wrote('passthrough', 'update')[0].payload).toMatchObject({ pair_id: 'pt-2', status: 'balanced', note: 'Ispravljeno' })
    expect(wrote('passthrough', 'update')[0].payload.status).not.toBe('unpaired')
    expect(ptById('pt-2')).toMatchObject({ pair_id: 'pt-1', status: 'balanced' })
  })

  it('a pair whose partner no longer exists is dropped, not kept dangling', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [pt1]
    await openPassthrough(pt1)
    goTo('Pregled')
    await screen.findByText('Nema — biće neuparena')
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(screen.getByText('Stavka sa kojom je bila uparena više ne postoji, pa je sačuvana kao neuparena.')).toBeTruthy()
    expect(wrote('passthrough', 'update')[0].payload).toMatchObject({ pair_id: null, status: 'unpaired' })
  })

  it('a partner since paired with another entry is not taken back, and is not released', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [pt1, ptIn({ pair_id: 'pt-3', status: 'paired' })]
    await openPassthrough(pt1)
    await save()

    expect(screen.getByText('Stavka sa kojom je bila uparena više ne postoji, pa je sačuvana kao neuparena.')).toBeTruthy()
    expect(ptById('pt-1')).toMatchObject({ pair_id: null, status: 'unpaired' })
    expect(ptById('pt-2')).toMatchObject({ pair_id: 'pt-3', status: 'paired' })
  })

  it('changing the direction clears the pair, and the old partner is released', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [pt1, ptIn({ pair_id: 'pt-1', status: 'balanced' })]
    await openPassthrough(pt1)
    await screen.findByText(/2026-11-10/)
    fireEvent.click(screen.getByText('📥 UPLATA'))
    goTo('Pregled')
    expect(screen.getByText('Nema — biće neuparena')).toBeTruthy()
    await save()

    expect(ptById('pt-1')).toMatchObject({ direction: 'in', pair_id: null, status: 'unpaired' })
    expect(ptById('pt-2')).toMatchObject({ pair_id: null, status: 'unpaired' })
  })

  it('choosing another entry releases the old partner', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [
      pt1, ptIn({ pair_id: 'pt-1', status: 'balanced' }),
      ptIn({ id: 'pt-3', transaction_date: '2026-11-08' }),
    ]
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-08/))
    await save()

    expect(ptById('pt-1')).toMatchObject({ pair_id: 'pt-3', status: 'balanced' })
    expect(ptById('pt-3')).toMatchObject({ pair_id: 'pt-1', status: 'balanced' })
    expect(ptById('pt-2')).toMatchObject({ pair_id: null, status: 'unpaired' })
  })

  it('a pair write that fails after the entry was saved says the entry was saved', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn()]
    db().failUpdateIf = (table: string, filters: [string, any][]) =>
      (table === 'passthrough' && filters.some(f => f[0] === 'id' && f[1] === 'pt-2')
        ? { message: 'Period 2026-11 je zaključan za ovu firmu.' } : undefined)
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    await save()

    expect(warning()).toContain('Stavka je sačuvana, ali njen par nije mogao da se upiše (Period 2026-11 je zaključan za ovu firmu.). Otvorite drugu stavku i ponovo je uparite.')
    expect(warning()).not.toContain('Transakcija nije proknjižena')
    expect(ptById('pt-1')).toMatchObject({ pair_id: 'pt-2', status: 'balanced' })
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a row moved into pass-through is written unpaired, with no pair', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true })
    db().rows.transactions = [row]
    db().rows.passthrough = [ptIn()]
    await openSaved(row)
    chooseType('Prolazna stavka')
    expect(screen.queryByText('Upari sa postojećom stavkom')).toBeNull()
    await save()

    expect(wrote('passthrough')[0].rows[0]).toMatchObject({ pair_id: null, status: 'unpaired' })
    expect(wrote('passthrough', 'update')).toHaveLength(0)
  })

  it('a newly chosen entry that is gone by the save is refused, and nothing is written', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn()]
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    // Paired with another entry in another tab while this list was open.
    db().rows.passthrough = [pt1, ptIn({ pair_id: 'pt-7', status: 'paired' })]
    await save()

    expect(warning()).toContain('Stavka izabrana za par više ne postoji ili je u međuvremenu uparena sa drugom stavkom. Ništa nije sačuvano')
    expect(db().writes).toHaveLength(0)
  })

  it('a new pass-through is inserted with its pair, and the partner points at the new id', async () => {
    db().rows.passthrough = [ptIn()]
    const underLabel = (label: string) => {
      const lbl = screen.getAllByText((_t, el) =>
        el?.tagName === 'LABEL' && (el.textContent || '').startsWith(label))[0]
      return lbl.parentElement!.querySelector('select') as HTMLSelectElement
    }
    render(<TransactionDialog onClose={jest.fn()} />)
    await screen.findByText('Nova transakcija')
    await waitFor(() => expect(underLabel('Banka / račun').querySelectorAll('option').length).toBe(2))
    fireEvent.change(underLabel('Banka / račun'), { target: { value: 'b1' } })
    fireEvent.change(underLabel('Valuta'), { target: { value: 'RSD' } })
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '1000' } })
    fireEvent.click(screen.getByText('Preuzmi'))
    await screen.findByText('Izvor: test')
    goTo('Tip i klasifikacija')
    chooseType('Prolazna stavka')
    fireEvent.click(await screen.findByText(/2026-11-10/))
    await save()

    const made = wrote('passthrough')[0].rows[0]
    expect(made).toMatchObject({ direction: 'out', pair_id: 'pt-2', status: 'balanced' })
    expect(ptById('pt-2')).toMatchObject({ pair_id: made.id, status: 'balanced' })
  })

  // ── What the old pass-through dialog said, and the guards around the pair ──

  it('the review says a pass-through touches no P&L, not that it closes invoices', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1]
    await openPassthrough(pt1)
    goTo('Pregled')

    expect(await screen.findByText('Nema — samo novčani tok')).toBeTruthy()
    expect(screen.getByText('Bez uticaja na P&L. Samo novčani tok.')).toBeTruthy()
    expect(screen.queryByText(/zatvara 0 faktura/)).toBeNull()
  })

  it('an edited statement number is saved on the pass-through', async () => {
    const pt1 = ptRow({ statement_number: '7' })
    db().rows.passthrough = [pt1]
    await openPassthrough(pt1)
    goTo('Osnovni podaci')
    fireEvent.change(screen.getByPlaceholderText('npr. 2026-001'), { target: { value: '8' } })
    await save()

    expect(wrote('passthrough', 'update')[0].payload).toMatchObject({ statement_number: '8' })
  })

  it('says it can be paired later, and a save ends on the pair, not on the P&L', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn()]
    await openPassthrough(pt1)
    expect(screen.getByText('Po želji povežite sa postojećom neuparenom stavkom (UPLATA). Može i kasnije.')).toBeTruthy()
    fireEvent.click(await screen.findByText(/2026-11-10/))
    await save()

    expect(screen.getByText('Uparena i usklađena ✓')).toBeTruthy()
    expect(screen.queryByText('Proknjiženo u P&L i novčani tok.')).toBeNull()
  })

  it('an unpaired save says it waits for its match, and a difference says to check it', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn({ amount: 900, amount_rsd: 900 })]
    await openPassthrough(pt1)
    await screen.findByText(/2026-11-10/)
    await save()
    expect(screen.getByText('Neuparena — čeka odgovarajuću stavku.')).toBeTruthy()
    cleanup()

    db().writes.length = 0
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    await save()
    expect(screen.getByText('Uparena — iznosi se razlikuju, proverite stanje.')).toBeTruthy()
  })

  it('a partner paired elsewhere between the read and the write is not overwritten', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn()]
    // Another tab pairs pt-2 while this save is writing its own row.
    db().beforeUpdate = (table: string, filters: [string, any][]) => {
      if (table !== 'passthrough' || !filters.some(f => f[0] === 'id' && f[1] === 'pt-1')) return
      db().rows.passthrough = db().rows.passthrough.map((p: any) =>
        (p.id === 'pt-2' ? { ...p, pair_id: 'pt-7', status: 'paired' } : p))
    }
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    await save()

    expect(warning()).toContain('Stavka je sačuvana, ali njen par nije mogao da se upiše (stavka pt-2 više ne postoji ili je uparena sa drugom stavkom). Otvorite drugu stavku i ponovo je uparite.')
    expect(ptById('pt-2')).toMatchObject({ pair_id: 'pt-7', status: 'paired' })
  })

  it('a failed partner write still releases the old partner, and says both', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [
      pt1, ptIn({ pair_id: 'pt-1', status: 'balanced' }),
      ptIn({ id: 'pt-3', transaction_date: '2026-11-08' }),
    ]
    db().failUpdateIf = (table: string, filters: [string, any][]) =>
      (table === 'passthrough' && filters.some(f => f[0] === 'id' && f[1] === 'pt-3')
        ? { message: 'Odbijeno za test.' } : undefined)
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-08/))
    await save()

    expect(warning()).toContain('njen par nije mogao da se upiše (Odbijeno za test.)')
    expect(warning()).toContain('Prethodni par je odvojen i sada je neuparen.')
    expect(ptById('pt-2')).toMatchObject({ pair_id: null, status: 'unpaired' })
  })

  it('a refused release after a good pair write says which entry is left', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [
      pt1, ptIn({ pair_id: 'pt-1', status: 'balanced' }),
      ptIn({ id: 'pt-3', transaction_date: '2026-11-08' }),
    ]
    db().failUpdateIf = (table: string, filters: [string, any][]) =>
      (table === 'passthrough' && filters.some(f => f[0] === 'id' && f[1] === 'pt-2')
        ? { message: 'Odbijeno za test.' } : undefined)
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-08/))
    await save()

    expect(warning()).toContain('Stavka je sačuvana, ali prethodni par nije mogao da se odvoji (Odbijeno za test.).')
    expect(ptById('pt-3')).toMatchObject({ pair_id: 'pt-1', status: 'balanced' })
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a newly chosen entry moved to another company by the save is refused, and nothing is written', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn()]
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    db().rows.passthrough = [pt1, ptIn({ company_id: 'co-2' })]
    await save()

    expect(warning()).toContain('Stavka izabrana za par više nije neuparena stavka ove firme (UPLATA). Ništa nije sačuvano')
    expect(db().writes).toHaveLength(0)
  })

  it('a newly chosen entry turned to the same direction by the save is refused, and nothing is written', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn()]
    await openPassthrough(pt1)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    db().rows.passthrough = [pt1, ptIn({ direction: 'out' })]
    await save()

    expect(warning()).toContain('više nije neuparena stavka ove firme')
    expect(db().writes).toHaveLength(0)
  })

  it('a saved partner of another company is dropped like a gone one', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [pt1, ptIn({ pair_id: 'pt-1', status: 'balanced', company_id: 'co-2' })]
    await openPassthrough(pt1)
    goTo('Pregled')
    await screen.findByText('Nema — biće neuparena')
    await save()

    expect(screen.getByText('Stavka sa kojom je bila uparena više ne postoji, pa je sačuvana kao neuparena.')).toBeTruthy()
    expect(ptById('pt-1')).toMatchObject({ pair_id: null, status: 'unpaired' })
  })

  it('a saved pair that could not be read is shown as kept, and is kept', async () => {
    const pt1 = ptRow({ pair_id: 'pt-2', status: 'balanced' })
    db().rows.passthrough = [pt1, ptIn({ pair_id: 'pt-1', status: 'balanced' })]
    db().failSelect = 'passthrough'
    await openPassthrough(pt1)
    goTo('Pregled')
    expect(await screen.findByText('Zadržava sačuvani par')).toBeTruthy()
    expect(screen.queryByText('Nema — biće neuparena')).toBeNull()

    db().failSelect = null
    await save()
    expect(wrote('passthrough', 'update')[0].payload).toMatchObject({ pair_id: 'pt-2', status: 'balanced' })
  })
})

// ── What a save reports to the statement editor (Mintflow 97b1450, 4cc380e) ──
//
// The statement editor opens a saved row here and replaces that one grid row
// with what `onSaved` names: the table and id the row lives at NOW. A move
// changes both; reporting the old id would reopen a soft-deleted row.

describe('what a save reports through onSaved', () => {
  it('an update reports the same table and id', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true })
    db().rows.transactions = [row]
    const onSaved = jest.fn()
    await openSaved(row, undefined, onSaved)
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'tx-d' }]])
  })

  it('a move reports the new table and the new id', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true })
    db().rows.transactions = [row]
    const onSaved = jest.fn()
    await openSaved(row, undefined, onSaved)
    chooseType('Prolazna stavka')
    await save()

    expect(screen.getByText('Transakcija je premeštena.')).toBeTruthy()
    const newId = wrote('passthrough')[0].rows[0].id
    expect(newId).not.toBe('tx-d')
    expect(onSaved.mock.calls).toEqual([[{ table: 'passthrough', id: newId }]])
  })

  it('a conversion reports the bank line, marked a credit payment', async () => {
    const onSaved = jest.fn()
    await openAsCreditPayment(directOf120(), onSaved)
    await save()

    expect(screen.getByText('Transakcija je pretvorena u otplatu kredita.')).toBeTruthy()
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'tx-d', creditPayment: true }]])
  })

  it('a save held open by a failed pair write still reports the row, once', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1, ptIn()]
    db().failUpdateIf = (table: string, filters: [string, any][]) =>
      (table === 'passthrough' && filters.some(f => f[0] === 'id' && f[1] === 'pt-2')
        ? { message: 'Period 2026-11 je zaključan za ovu firmu.' } : undefined)
    const onSaved = jest.fn()
    await openSaved(pt1, 'passthrough', onSaved)
    fireEvent.click(await screen.findByText(/2026-11-10/))
    await save()

    expect(warning()).toContain('Stavka je sačuvana, ali njen par nije mogao da se upiše')
    expect(onSaved.mock.calls).toEqual([[{ table: 'passthrough', id: 'pt-1' }]])
  })

  it('a write that fails after the row was saved holds the dialog and reports the row', async () => {
    const row = savedRow()
    const d = db()
    d.rows.transactions = [row]
    d.rows.invoice_transaction_links = [INVOICE_LINK]
    d.rows.invoices = [{ id: 'inv-1', invoice_number: 'UF-1/2026', status: 'paid' }]
    d.rows.v_invoice_status = [{
      id: 'inv-1', company_id: 'co', document_type: 'invoice', amount: 1000, paid_amount: 1000,
      calculated_status: 'paid',
    }]
    const onSaved = jest.fn()
    await openSaved(row, undefined, onSaved)
    await screen.findByText('Fakture koje ovo plaćanje zatvara')
    d.failUpdate.invoices = { message: 'permission denied' }
    await save()

    expect(warning()).toContain('Stavka je sačuvana, ali čuvanje nije završeno: permission denied')
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'tx-ip' }]])
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a conversion whose posting cannot be taken back reports the bank line', async () => {
    const onSaved = jest.fn()
    await openAsCreditPayment(directOf120(), onSaved)
    db().failUpdate.credit_installments = { message: 'deadlock' }
    db().failDelete.transactions = { message: 'permission denied' }
    await save()

    expect(warning()).toContain('Stavka je sačuvana, ali čuvanje nije završeno:')
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: 'tx-d', creditPayment: true }]])
  })

  it('a refused change reports nothing', async () => {
    const row = savedRow({ id: 'tx-c', type: 'credit_payment', pl_impact: false, pl_category: null })
    db().rows.transactions = [row]
    const onSaved = jest.fn()
    await openSaved(row, undefined, onSaved)
    chooseType('Direktna transakcija')
    goTo('Pregled')
    fireEvent.click(await screen.findByText(SAVE))
    await waitFor(() => expect(warning()).toContain('Obrišite njene redove jedan po jedan u Glavnoj knjizi i proknjižite je ponovo'))

    expect(onSaved).not.toHaveBeenCalled()
  })

  it('a move the database refuses reports nothing', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true, import_hash: 'h-1' })
    db().rows.transactions = [row]
    db().failRpc.soft_delete_row = { message: 'Period 2026-11 je zaključan za ovu firmu.' }
    const onSaved = jest.fn()
    await openSaved(row, undefined, onSaved)
    chooseType('Prolazna stavka')
    await save()

    expect(warning()).toContain('ništa nije promenjeno')
    expect(onSaved).not.toHaveBeenCalled()
  })
})

// ── Fix round of the statement editor port ─────────────────────────────────

describe('a pass-through period, and a row opened from a statement', () => {
  it('an emptied period is refused by name, and nothing is written (Mintflow c3f9d50)', async () => {
    const pt1 = ptRow()
    db().rows.passthrough = [pt1]
    await openPassthrough(pt1)
    const period = document.querySelector('input[type="month"]') as HTMLInputElement
    fireEvent.change(period, { target: { value: '' } })
    goTo('Pregled')
    fireEvent.click(await screen.findByText(SAVE))
    expect((await screen.findAllByText(/Period je obavezan/)).length).toBeGreaterThan(0)
    expect(wrote('passthrough', 'update')).toEqual([])
  })

  it('opened from the statement editor, the company, bank, statement number and account currency are locked', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true })
    db().rows.transactions = [row]
    render(<TransactionDialog onClose={jest.fn()} transaction={row} lockAccount={{ currency: 'RSD' }} />)
    await screen.findByTestId('account-locked')
    expect(screen.getByTestId('account-locked').textContent)
      .toBe('Stavka pripada izvodu: firma, banka i broj izvoda, kao i valuta računa, ovde se ne menjaju.')
    expect((screen.getByPlaceholderText('npr. 2026-001') as HTMLInputElement).disabled).toBe(true)
    const selects = Array.from(document.querySelectorAll('select')) as HTMLSelectElement[]
    const bank = selects.find(sel => Array.from(sel.options).some(o => o.text === 'Izaberite banku…'))!
    const currency = selects.find(sel => sel.value === 'RSD')!
    expect(bank.disabled).toBe(true)
    expect(currency.disabled).toBe(true)
    expect(Array.from(currency.options).map(o => o.value)).toEqual(['', 'RSD'])
  })

  it('a row already in another currency than the account can only be brought to the account\'s (m3)', async () => {
    const row = savedRow({ id: 'tx-e', type: 'direct', pl_impact: true, currency: 'EUR', exchange_rate: 117.2 })
    db().rows.transactions = [row]
    render(<TransactionDialog onClose={jest.fn()} transaction={row} lockAccount={{ currency: 'RSD' }} />)
    await screen.findByTestId('account-locked')
    const currency = await waitFor(() => {
      const sel = (Array.from(document.querySelectorAll('select')) as HTMLSelectElement[]).find(x => x.value === 'EUR')
      expect(sel).toBeDefined()
      return sel as HTMLSelectElement
    })
    expect(currency.disabled).toBe(false)
    expect(Array.from(currency.options).map(o => [o.value, o.disabled])).toEqual([['', false], ['EUR', true], ['RSD', false]])
    expect(screen.getByText('Valuta stavke (EUR) nije valuta računa (RSD) — red izvoda se ne ispravlja.')).toBeInTheDocument()
    fireEvent.change(currency, { target: { value: 'RSD' } })
    await waitFor(() => expect(currency.disabled).toBe(true))
    expect(screen.queryByText(/nije valuta računa/)).toBeNull()
    // The figure was typed in euros: it is asked for in dinars now.
    goTo('Iznos i valuta')
    expect((await screen.findByTestId('restate-amount')).textContent).toBe('Upišite iznos u RSD.')
  })

  it('opened from Transactions, nothing is locked', async () => {
    const row = savedRow({ id: 'tx-d', type: 'direct', pl_impact: true })
    db().rows.transactions = [row]
    await openSaved(row)
    expect(screen.queryByTestId('account-locked')).toBeNull()
    goTo('Osnovni podaci')
    expect((screen.getByPlaceholderText('npr. 2026-001') as HTMLInputElement).disabled).toBe(false)
  })
})
