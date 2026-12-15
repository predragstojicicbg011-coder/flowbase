import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import TransactionDialog from './TransactionDialog'

/**
 * ─── A drawdown on a revolving line, typed or corrected in the dialog ───────
 *
 * Ported from Mintflow (b037eea, e189467, a624fd7), in Serbian, on the harness
 * of `TransactionDialog.movements`. Until now a drawdown („povlačenje“) could
 * only be recorded from a bank statement or Bulk import. Held here:
 *
 *   1. The select is offered on Direktna → Prihod → Krediti (Bulk import's
 *      `drawdownOf` shape), lists the revolving lines with what each has
 *      available on the row's date, and nothing else.
 *   2. A new row records one `draw` movement carrying its id, by the row's
 *      book figure in the line's currency (Bulk import's rule), weighed first
 *      against the limit, and asked about when an identical movement is on
 *      file.
 *   3. A saved row that carries one opens on its line; a changed amount, date,
 *      rate or line removes and records it again; a row that is no longer a
 *      drawdown removes it, after a question naming the line and the amount.
 *   4. Opened from Krediti, the dialog starts as a drawdown on that line.
 *
 * Every name and amount here is invented.
 */

jest.mock('../supabase', () => {
  const db: any = {
    rows: {} as Record<string, any[]>,
    writes: [] as any[],
    failInsert: {} as Record<string, { message: string } | undefined>,
    failUpdate: {} as Record<string, { message: string } | undefined>,
    failDelete: {} as Record<string, { message: string } | undefined>,
    failSelect: {} as Record<string, { message: string } | undefined>,
    failRpc: {} as Record<string, { message: string } | undefined>,
    rpcs: [] as { fn: string; args: any }[],
    seq: 0,
  }

  const make = (table: string) => {
    const st: any = {
      op: 'select', payload: null, filters: [] as [string, any][],
      single: false, head: false, cols: '', order: [] as string[], range: null,
      ins: [] as [string, any[]][],
    }
    const matches = (r: any) => st.filters.every((f: [string, any]) => r[f[0]] === f[1])
      && st.ins.every((f: [string, any[]]) => f[1].includes(r[f[0]]))
    const project = (row: any) => {
      const cols = String(st.cols || '').trim()
      if (!cols || cols.includes('*') || cols.includes('(')) return row
      const out: any = {}
      for (const n of cols.split(',').map((x: string) => x.trim()).filter(Boolean)) out[n] = row[n]
      return out
    }
    const sorted = (rows: any[]) => (st.order.length === 0 ? rows : [...rows].sort((a, b) => {
      for (const col of st.order) {
        const d = String(a[col] ?? '').localeCompare(String(b[col] ?? ''))
        if (d !== 0) return d
      }
      return 0
    }))
    const settle = () => {
      if (st.op === 'insert') {
        const list = Array.isArray(st.payload) ? st.payload : [st.payload]
        const made = list.map((p: any) => ({ id: `${table}-${++db.seq}`, ...p }))
        db.writes.push({ table, op: 'insert', rows: made })
        const fail = db.failInsert[table]
        if (fail) return { data: null, error: fail }
        db.rows[table] = [...(db.rows[table] || []), ...made]
        const back = made.map(project)
        return { data: st.single ? back[0] : back, error: null }
      }
      if (st.op === 'update') {
        db.writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        if (db.failUpdate[table]) return { data: null, error: db.failUpdate[table] }
        const hit = (db.rows[table] || []).filter(matches)
        db.rows[table] = (db.rows[table] || []).map((r: any) => (matches(r) ? { ...r, ...st.payload } : r))
        return { data: hit.map((r: any) => project({ ...r, ...st.payload })), error: null }
      }
      if (st.op === 'delete') {
        db.writes.push({ table, op: 'delete', filters: st.filters })
        if (db.failDelete[table]) return { data: null, error: db.failDelete[table] }
        const hit = (db.rows[table] || []).filter(matches)
        db.rows[table] = (db.rows[table] || []).filter((r: any) => !matches(r))
        return { data: hit.map(project), error: null }
      }
      if (db.failSelect[table]) return { data: null, error: db.failSelect[table] }
      const rows = sorted((db.rows[table] || []).filter(matches)).map(project)
      if (st.single) return { data: rows[0] ?? null, error: rows[0] ? null : { message: 'nema reda' } }
      if (st.head) return { data: null, count: rows.length, error: null }
      return { data: rows, count: rows.length, error: null }
    }
    const c: any = {}
    c.select = (cols: string, opts?: any) => { st.cols = cols || ''; if (opts?.head) st.head = true; return c }
    c.insert = (p: any) => { st.op = 'insert'; st.payload = p; return c }
    c.update = (p: any) => { st.op = 'update'; st.payload = p; return c }
    c.delete = () => { st.op = 'delete'; return c }
    c.eq = (col: string, v: any) => { st.filters.push([col, v]); return c }
    c.single = () => { st.single = true; return Promise.resolve(settle()) }
    // As PostgREST answers it: no row is no error.
    c.maybeSingle = () => {
      st.single = true
      const out = settle()
      return Promise.resolve(out.error && out.error.message === 'nema reda' ? { data: null, error: null } : out)
    }
    c.range = (from: number, to: number) => { st.range = [from, to]; return c }
    c.order = (col: string) => { st.order.push(col); return c }
    c.in = (col: string, vals: any[]) => { st.ins.push([col, vals]); return c }
    ;['neq', 'gt', 'gte', 'lt', 'lte', 'is', 'not', 'or', 'filter', 'limit', 'ilike']
      .forEach(m => { c[m] = () => c })
    c.then = (ok: any, err: any) => {
      const out: any = settle()
      if (st.range && Array.isArray(out.data)) out.data = out.data.slice(st.range[0], st.range[1] + 1)
      return Promise.resolve(out).then(ok, err)
    }
    return c
  }

  const rpc = (fn: string, args: any) => {
    db.rpcs.push({ fn, args })
    if (db.failRpc[fn]) return Promise.resolve({ data: null, error: db.failRpc[fn] })
    if (fn === 'delete_transaction_cascade') {
      const id = args?.p_transaction_id
      db.rows.transactions = (db.rows.transactions || []).filter((r: any) => r.id !== id)
      db.rows.credit_movements = (db.rows.credit_movements || []).filter((m: any) => m.transaction_id !== id)
      return Promise.resolve({ data: { movements_deleted: 0 }, error: null })
    }
    return Promise.resolve({ data: null, error: null })
  }

  return { supabase: { from: make, rpc }, __db: db }
})
jest.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1' }, canEdit: true, canDelete: true }),
}))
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

// ── Fixtures, all invented ────────────────────────────────────────────────

const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
/** The sentences' date, `dd.mm.gggg`. */
const sr = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
const TODAY = day(0)
const EARLIER = day(-10)
const DRAWN_ON = day(-370)
const ROW_ID = 'tx-draw'

const lineA = (over: Record<string, unknown> = {}) => ({
  id: 'line-a', name: 'Linija Sever', bank: 'Banka Sever', rate_description: '3M BELIBOR + 2,50%',
  currency: 'RSD', kind: 'revolving', status: 'active', disbursement_date: DRAWN_ON,
  maturity_date: day(540), rate_margin: 2.5, principal_amount: '600000.00', day_count: 365,
  credit_limit: '1000000.00', ...over,
})
const lineB = (over: Record<string, unknown> = {}) => ({
  id: 'line-b', name: 'Linija Jug', bank: 'Banka Jug', rate_description: '3M EURIBOR + 2,00%',
  currency: 'EUR', kind: 'revolving', status: 'active', disbursement_date: DRAWN_ON,
  maturity_date: day(540), rate_margin: 2, principal_amount: '0', day_count: 360,
  credit_limit: '50000.00', ...over,
})
const annuity = {
  id: 'cr-anuitet', name: 'Kredit Primer', bank: 'Banka Sever', rate_description: '5,00% fiksno',
  currency: 'RSD', kind: 'annuity', status: 'active', disbursement_date: day(-700), maturity_date: day(900),
  rate_margin: null, principal_amount: '2000000', day_count: 365, credit_limit: null,
}
const opening = { id: 'mv-open', credit_id: 'line-a', moved_on: DRAWN_ON, kind: 'draw', amount: '600000.00', transaction_id: null }

/** A posted drawdown row, booked by hand on the loan stream, and the movement it carries. */
const drawRow = (over: Record<string, unknown> = {}) => ({
  id: ROW_ID, company_id: 'co', bank_id: 'b1', partner_id: null, transaction_date: EARLIER,
  currency: 'RSD', amount: 150000, exchange_rate: 1, eur_rate: 117.2,
  amount_rsd: 150000, amount_eur: 1279.86, type: 'direct', tx_subtype: 'revenue', is_advance: false,
  pl_impact: true, revenue_stream: 'Krediti', note: 'Tranša primer', status: 'posted', ...over,
})
/** The same row in euros: 1.000 EUR at 117,20. */
const EUR_ROW = { currency: 'EUR', amount: 1000, exchange_rate: 117.2, eur_rate: 117.2, amount_rsd: 117200, amount_eur: 1000 }
const carried = { id: 'mv-row', credit_id: 'line-a', moved_on: EARLIER, kind: 'draw', amount: '150000.00', transaction_id: ROW_ID }

beforeEach(() => {
  const d = db()
  d.seq = 0
  d.writes.length = 0
  d.failInsert = {}
  d.failUpdate = {}
  d.failDelete = {}
  d.failSelect = {}
  d.failRpc = {}
  d.rpcs = []
  d.rows = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    // For a row made a direct expense: a category and a department to be classified under.
    pl_categories: [{ id: 'pc1', name: 'Troškovi Primer', type: 'expense', sort_order: 1 }],
    departments: [{ id: 'd1', name: 'Sektor Primer', sort_order: 1 }],
    pl_subcategories: [],
    partner_accounts: [], partners: [], quick_fill_scripts: [], pl_splits: [],
    v_invoice_status: [], invoice_transaction_links: [], invoices: [], passthrough: [],
    transactions: [drawRow()],
    credits: [lineA(), lineB(), annuity],
    credit_movements: [opening],
    credit_rate_resets: [
      { credit_id: 'line-a', effective_from: DRAWN_ON, reference_rate: '4.00' },
      { credit_id: 'line-b', effective_from: DRAWN_ON, reference_rate: '3.00' },
    ],
    credit_installments: [],
    // The period lock is on, as it ships; no month is closed unless a test closes one.
    feature_flags: [{ name: 'period_lock', enabled: true }],
    closed_periods: [],
  }
})

afterEach(cleanup)

// ── Driving the dialog ────────────────────────────────────────────────────

const goTo = (title: string) => fireEvent.click(screen.getAllByText(title)[0])

const underLabel = (label: string, tag: 'select' | 'input' = 'select') => {
  const lbl = screen.getAllByText((_t, el) =>
    el?.tagName === 'LABEL' && (el.textContent || '').startsWith(label))[0]
  return lbl.parentElement!.querySelector(tag) as HTMLSelectElement
}

const drawdownSelect = () => underLabel('Povlačenje sa revolving linije')
const optionTexts = (sel: HTMLSelectElement) => Array.from(sel.querySelectorAll('option')).map(o => o.textContent)

/** Lets the dialog read what it reads on open. */
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }
}

/** A new row in `ccy`, filled to the classification step, at the test rates. */
const openNew = async (amount: string, ccy = 'RSD') => {
  render(<TransactionDialog onClose={jest.fn()} />)
  await screen.findByText('Nova transakcija')
  await waitFor(() => expect(underLabel('Banka / račun').querySelectorAll('option').length).toBe(2))
  fireEvent.change(underLabel('Banka / račun'), { target: { value: 'b1' } })
  fireEvent.change(underLabel('Valuta'), { target: { value: ccy } })
  goTo('Iznos i valuta')
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: amount } })
  fireEvent.click(screen.getByText('Preuzmi'))
  await screen.findByText('Izvor: test')
  goTo('Tip i klasifikacija')
}

const asLoanRevenue = (stream = 'Krediti') => {
  fireEvent.click(screen.getByText('Direktna transakcija'))
  fireEvent.click(screen.getByText('📥 Prihod'))
  fireEvent.change(underLabel('Vrsta prihoda'), { target: { value: stream } })
}

const chooseLine = async (id: string) => {
  await waitFor(() => expect(optionTexts(drawdownSelect()).length).toBeGreaterThan(1))
  fireEvent.change(drawdownSelect(), { target: { value: id } })
  await waitFor(() => expect(drawdownSelect().value).toBe(id))
}

/** Everything the dialog is currently warning about, in one string (the movements test's reader). */
const warning = () => {
  const holds = (el: Element) => /⚠/.test(el.textContent || '')
  return Array.from(document.querySelectorAll('div'))
    .filter(d => holds(d) && !Array.from(d.querySelectorAll('div')).some(holds))
    .map(d => (d.textContent || '').replace(/⚠️?/g, '').replace(/×\s*$/, '').trim())
    .join(' | ')
}

const SAVE = /^(Proknjiži transakciju|Sačuvaj izmene)$/
const DONE = /^Transakcija je (proknjižena|izmenjena|premeštena)\.$/

const save = async () => {
  if (!screen.queryByText(SAVE)) goTo('Pregled')
  const before = warning()
  fireEvent.click(await screen.findByText(SAVE))
  await waitFor(() => expect(
    Boolean(screen.queryByText(DONE)) || (warning() !== '' && warning() !== before),
  ).toBe(true))
  await settle()
}

const wrote = (table: string, op = 'insert') => db().writes.filter((w: any) => w.table === table && w.op === op)
const movementsWritten = () => wrote('credit_movements').flatMap((w: any) => w.rows)

/** Open the posted drawdown row on the classification step. */
const openPosted = async (over: Record<string, unknown> = {}) => {
  render(<TransactionDialog onClose={jest.fn()} transaction={drawRow(over)} />)
  await screen.findByText('Izmena transakcije')
  await settle()
  goTo('Tip i klasifikacija')
}

// ── 1. The select ─────────────────────────────────────────────────────────

describe('the drawdown select', () => {
  it('is offered on Direktna → Prihod on the loan stream, and lists the revolving lines with what is available', async () => {
    await openNew('150000')
    fireEvent.click(screen.getByText('Direktna transakcija'))
    fireEvent.click(screen.getByText('📥 Prihod'))
    expect(screen.queryByText('Povlačenje sa revolving linije')).toBeNull()
    fireEvent.change(underLabel('Vrsta prihoda'), { target: { value: 'Ostalo' } })
    expect(screen.queryByText('Povlačenje sa revolving linije')).toBeNull()
    fireEvent.change(underLabel('Vrsta prihoda'), { target: { value: 'Krediti' } })

    // By name, as the credit picker lists them.
    await waitFor(() => expect(optionTexts(drawdownSelect())).toEqual([
      'Nije povlačenje',
      'Linija Jug — Banka Jug · raspoloživo 50.000,00 EUR',
      'Linija Sever — Banka Sever · raspoloživo 400.000,00 RSD',
    ]))
    expect(screen.getByText('Izaberite liniju samo ako je novac povučen sa revolving linije.')).toBeTruthy()

    fireEvent.change(drawdownSelect(), { target: { value: 'line-a' } })
    expect(screen.getByText('Prihod se knjiži tačno kao i do sada; povlačenje se upisuje pored njega i povećava dug linije.')).toBeTruthy()

    goTo('Pregled')
    expect(screen.getByText('Povlačenje sa linije: Linija Sever')).toBeTruthy()
    expect(screen.getByText('Upisuje jedno povlačenje na liniji, pored ovog prihoda.')).toBeTruthy()
  })
})

// ── 2. A new drawdown ─────────────────────────────────────────────────────

describe('a new drawdown', () => {
  it('records one draw movement carrying the new row’s id, and says what the schedule wrote', async () => {
    await openNew('150000')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()

    expect(screen.getByText('Transakcija je proknjižena.')).toBeTruthy()
    const row = wrote('transactions').flatMap((w: any) => w.rows)[0]
    expect(row).toMatchObject({ type: 'direct', tx_subtype: 'revenue', revenue_stream: 'Krediti', amount: 150000 })
    expect(movementsWritten()).toEqual([
      expect.objectContaining({ credit_id: 'line-a', moved_on: TODAY, kind: 'draw', amount: 150000, transaction_id: row.id }),
    ])
    expect(screen.getByText(/^Linija Sever: u plan otplate kamate, od ovog kretanja nadalje, upisano je \d+ rat/)).toBeTruthy()
  })

  it('moves the line by the row’s book figure in the line’s currency, as Bulk import does', async () => {
    // 1.000 EUR at 117,20 is booked as 117.200,00 dinars, which the dinar line draws.
    await openNew('1000', 'EUR')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(movementsWritten()).toEqual([expect.objectContaining({ credit_id: 'line-a', amount: 117200 })])
  })

  it('is refused over the line’s limit, and nothing is written', async () => {
    await openNew('500000')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(warning()).toContain(
      `Linija Sever: Povlačenje od 500.000,00 RSD dovelo bi liniju Linija Sever na 1.100.000,00 RSD na dan ${sr(TODAY)}, `
      + 'preko limita od 1.000.000,00 RSD (raspoloživo: 400.000,00 RSD). Ništa nije sačuvano.')
    expect(wrote('transactions')).toEqual([])
    expect(movementsWritten()).toEqual([])
  })

  it('refuses a line that is no longer active', async () => {
    await openNew('1000')
    asLoanRevenue()
    await chooseLine('line-a')
    db().rows.credits = [lineA({ status: 'closed' }), lineB(), annuity]
    await save()
    expect(warning()).toContain('Linija sa koje ova stavka povlači nije aktivna revolving linija. Ništa nije sačuvano.')
    expect(wrote('transactions')).toEqual([])
  })

  it('asks before recording a movement identical to one on file, and records it on the second press', async () => {
    db().rows.credit_movements.push({ id: 'mv-same', credit_id: 'line-a', moved_on: TODAY, kind: 'draw', amount: '150000.00', transaction_id: null })
    await openNew('150000')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(warning()).toContain(`Linija Sever već ima kretanje od 150.000,00 RSD (povlačenje) na dan ${sr(TODAY)}. `
      + 'Ništa nije sačuvano — pritisnite „Proknjiži transakciju“ ponovo da ga ipak upišete.')
    expect(wrote('transactions')).toEqual([])
    await save()
    expect(screen.getByText('Transakcija je proknjižena.')).toBeTruthy()
    expect(movementsWritten()).toHaveLength(1)
  })

  it('holds the dialog as saved when the movement is recorded and the schedule is not, so it is not posted twice', async () => {
    db().failInsert.credit_installments = { message: 'deadlock detected' }
    await openNew('150000')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(warning()).toMatch(/^Transakcija je proknjižena\. Linija Sever: Kretanje JE upisano — ne unosite ga ponovo\./)
    expect(warning()).toContain('deadlock detected')
    expect(wrote('transactions')).toHaveLength(1)
    expect(movementsWritten()).toHaveLength(1)
    const button = screen.getByText('Transakcija je sačuvana') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    const before = db().writes.length
    await act(async () => { button.click() })
    expect(db().writes.length).toBe(before)
  })

  it('holds the dialog as saved when the movement is refused and the row cannot be taken back', async () => {
    db().failInsert.credit_movements = { message: 'linija je zaključana' }
    db().failRpc.delete_transaction_cascade = { message: 'Samo administrator ili vlasnik može da obriše transakciju.' }
    await openNew('1000')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(warning()).toContain('Linija Sever: Upis kretanja nije uspeo: linija je zaključana. Red prihoda od '
      + '1.000,00 RSD JE upisan, a nije mogao da se povuče: ')
    expect(warning()).toContain('Samo administrator ili vlasnik može da obriše transakciju.')
    expect(warning()).toMatch(/Obrišite ga u Glavnoj knjizi\.$/)
    expect(warning()).not.toContain('Transakcija nije proknjižena')
    // The row stands: a second press would be a second row.
    const button = screen.getByText('Transakcija je sačuvana') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    const before = db().writes.length
    await act(async () => { button.click() })
    expect(db().writes.length).toBe(before)
  })

  it('holds the dialog, and keeps the schedule’s sentence, when the split fails after a recorded drawdown', async () => {
    db().failDelete.pl_splits = { message: 'podela je zaključana' }
    db().failInsert.credit_installments = { message: 'deadlock detected' }
    await openNew('150000')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(warning()).toContain('podela je zaključana')
    expect(warning()).toContain('Linija Sever: Kretanje JE upisano — ne unosite ga ponovo.')
    expect(movementsWritten()).toHaveLength(1)
    const button = screen.getByText('Transakcija je sačuvana') as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  it('takes the row back when the movement is not recorded', async () => {
    db().failInsert.credit_movements = { message: 'linija je zaključana' }
    await openNew('1000')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(warning()).toContain('Transakcija nije proknjižena: Linija Sever: Upis kretanja nije uspeo: linija je zaključana')
    expect(db().rpcs.map((r: any) => r.fn)).toEqual(['delete_transaction_cascade'])
    expect(db().rows.transactions.map((r: any) => r.id)).toEqual([ROW_ID])
  })
})

// ── 3. A saved drawdown, corrected ────────────────────────────────────────

describe('a saved row that carries a drawdown', () => {
  beforeEach(() => { db().rows.credit_movements.push({ ...carried }) })

  it('opens on its line, and saved unchanged touches no movement', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    // What this row could draw is shown without its own drawdown counted against it.
    expect(optionTexts(drawdownSelect())).toContain('Linija Sever — Banka Sever · raspoloživo 400.000,00 RSD')
    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(wrote('credit_movements', 'delete')).toEqual([])
    expect(movementsWritten()).toEqual([])
    expect(wrote('transactions', 'update')).toHaveLength(1)
  })

  it('keeps a drawdown in another currency untouched when only the note changed, whatever it reads at today’s figures', async () => {
    // Recorded at 117.000,00 dinars for 1.000 euros by an import; the row's
    // own book figure would make it 117.200,00. Nothing about the money changed.
    db().rows.transactions = [drawRow(EUR_ROW)]
    db().rows.credit_movements = [opening, { ...carried, amount: '117000.00' }]
    await openPosted(EUR_ROW)
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    fireEvent.change(screen.getByPlaceholderText('Dodatne napomene…'), { target: { value: 'Ispravljena napomena' } })
    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(wrote('credit_movements', 'delete')).toEqual([])
    expect(movementsWritten()).toEqual([])
    expect(wrote('transactions', 'update')[0].payload).toMatchObject({ note: 'Ispravljena napomena' })
  })

  it('weighs it again by the book figure once the amount of such a row changed', async () => {
    db().rows.transactions = [drawRow(EUR_ROW)]
    db().rows.credit_movements = [opening, { ...carried, amount: '117000.00' }]
    await openPosted(EUR_ROW)
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '1100' } })
    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(movementsWritten()).toEqual([expect.objectContaining({ credit_id: 'line-a', amount: 128920, transaction_id: ROW_ID })])
  })

  it('weighs it again once the rate of such a row changed, because the line drew the booked figure', async () => {
    db().rows.transactions = [drawRow(EUR_ROW)]
    db().rows.credit_movements = [opening, { ...carried, amount: '117200.00' }]
    await openPosted(EUR_ROW)
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('Kliknite Preuzmi'), { target: { value: '117.5' } })
    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(movementsWritten()).toEqual([expect.objectContaining({ credit_id: 'line-a', amount: 117500, transaction_id: ROW_ID })])
  })

  it('saves the row and holds it as saved when a changed drawdown is recorded and its schedule is not', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
    db().failInsert.credit_installments = { message: 'deadlock detected' }
    await save()
    // The old drawdown's reprice stopped on the same fault, and is said too.
    expect(warning()).toMatch(/^Transakcija je izmenjena\. /)
    expect(warning()).toContain('Povlačenje je izmenjeno, ali plan otplate kamate za Linija Sever nije mogao ponovo da se obračuna')
    expect(warning()).toContain('Linija Sever: Kretanje JE upisano — ne unosite ga ponovo.')
    expect(warning()).toContain('deadlock detected')
    expect(wrote('transactions', 'update')).toHaveLength(1)
    expect(db().rows.credit_movements.filter((m: any) => m.transaction_id === ROW_ID))
      .toEqual([expect.objectContaining({ amount: 175000 })])
    const button = screen.getByText('Transakcija je sačuvana') as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  it('cannot be saved when its drawdown could not be read on opening', async () => {
    db().failSelect.credit_movements = { message: 'mreža ne odgovara' }
    await openPosted()
    const said = 'Povlačenje ove stavke nije moglo da se pročita (mreža ne odgovara), pa se ona ovde ne može '
      + 'sačuvati: zatvorite dijalog i ponovo otvorite stavku.'
    await waitFor(() => expect(warning()).toContain(said))
    db().failSelect.credit_movements = undefined
    // Dismissed, the sentence comes back on the press: the save itself refuses.
    const close = screen.getAllByText('×').find(b => b.closest('div')?.textContent?.includes(said)) as HTMLElement
    fireEvent.click(close)
    expect(warning()).not.toContain(said)
    await save()
    expect(warning()).toContain(said)
    expect(db().writes).toEqual([])
  })

  it('is saved unchanged on a line closed since, which is still listed for it', async () => {
    db().rows.credits = [lineA({ status: 'closed' }), lineB(), annuity]
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    expect(optionTexts(drawdownSelect())).toContain('Linija Sever — Banka Sever · raspoloživo 400.000,00 RSD')
    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(movementsWritten()).toEqual([])
  })

  it('tells its caller the line moved, so Krediti is read again, and only then', async () => {
    const onSaved = jest.fn()
    render(<TransactionDialog onClose={jest.fn()} transaction={drawRow()} onSaved={onSaved} />)
    await screen.findByText('Izmena transakcije')
    await settle()
    goTo('Tip i klasifikacija')
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
    await save()
    expect(onSaved.mock.calls).toEqual([[{ table: 'transactions', id: ROW_ID, movedLine: true }]])
    cleanup()

    const unchanged = jest.fn()
    render(<TransactionDialog onClose={jest.fn()} transaction={drawRow({ amount: 175000, amount_rsd: 175000 })} onSaved={unchanged} />)
    await screen.findByText('Izmena transakcije')
    await settle()
    await save()
    expect(unchanged.mock.calls).toEqual([[{ table: 'transactions', id: ROW_ID }]])
  })

  it('says a removal whose reprice failed as a removal', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    fireEvent.change(drawdownSelect(), { target: { value: '' } })
    await save()
    db().failInsert.credit_installments = { message: 'deadlock detected' }
    await save()
    expect(warning()).toMatch(/^Transakcija je izmenjena\. /)
    expect(warning()).toContain('Povlačenje je uklonjeno, ali plan otplate kamate za Linija Sever nije mogao ponovo da se obračuna')
    expect(warning()).not.toContain('Povlačenje je izmenjeno')
  })

  describe('on a row in a closed month', () => {
    /** The first of the month `iso` is in, as `closed_periods` keeps it. */
    const firstOf = (iso: string) => `${iso.slice(0, 7)}-01`
    const locked = (iso: string) => `Period ${iso.slice(5, 7)}.${iso.slice(0, 4)}. je zaključan za ovu firmu — ništa `
      + 'nije promenjeno. Otključajte ga u Podešavanjima i pokušajte ponovo.'
    const MOVED = day(-200)

    it('refuses a changed drawdown before anything is written', async () => {
      db().rows.closed_periods = [{ company_id: 'co', period: firstOf(EARLIER) }]
      await openPosted()
      await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
      goTo('Iznos i valuta')
      fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
      await save()
      expect(warning()).toContain(locked(EARLIER))
      expect(db().writes).toEqual([])
    })

    it('refuses taking it off, before the question is asked', async () => {
      db().rows.closed_periods = [{ company_id: 'co', period: firstOf(EARLIER) }]
      await openPosted()
      await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
      fireEvent.change(drawdownSelect(), { target: { value: '' } })
      await save()
      expect(warning()).toContain(locked(EARLIER))
      expect(warning()).not.toContain('ova transakcija nosi povlačenje')
      expect(db().writes).toEqual([])
    })

    it('refuses a drawdown moved into a closed month', async () => {
      db().rows.closed_periods = [{ company_id: 'co', period: firstOf(MOVED) }]
      await openPosted()
      await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
      goTo('Osnovni podaci')
      fireEvent.change(underLabel('Datum transakcije', 'input'), { target: { value: MOVED } })
      await save()
      expect(warning()).toContain(locked(MOVED))
      expect(db().writes).toEqual([])
    })

    it('refuses a row made a drawdown there', async () => {
      // A row that carried none.
      db().rows.credit_movements = [opening]
      db().rows.closed_periods = [{ company_id: 'co', period: firstOf(EARLIER) }]
      await openPosted({ revenue_stream: 'Ostalo' })
      fireEvent.change(underLabel('Vrsta prihoda'), { target: { value: 'Krediti' } })
      await chooseLine('line-a')
      await save()
      expect(warning()).toContain(locked(EARLIER))
      expect(db().writes).toEqual([])
    })

    it('leaves a save that keeps the drawdown to the database', async () => {
      // Nothing of the line is written, so nothing can be left behind.
      db().rows.closed_periods = [{ company_id: 'co', period: firstOf(EARLIER) }]
      await openPosted()
      await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
      fireEvent.change(screen.getByPlaceholderText('Dodatne napomene…'), { target: { value: 'Ispravljena napomena' } })
      await save()
      expect(warning()).not.toContain('je zaključan')
      expect(wrote('credit_movements', 'delete')).toEqual([])
      expect(movementsWritten()).toEqual([])
    })

    it('is not asked when the period lock is off', async () => {
      db().rows.feature_flags = [{ name: 'period_lock', enabled: false }]
      db().rows.closed_periods = [{ company_id: 'co', period: firstOf(EARLIER) }]
      await openPosted()
      await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
      goTo('Iznos i valuta')
      fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
      await save()
      expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
      expect(movementsWritten()).toEqual([expect.objectContaining({ amount: 175000 })])
    })

    // Fails closed, as Mintflow does: the line changes before the row's own
    // trigger could refuse it, so a lock nobody could read is no lock passed.
    it.each([
      ['closed_periods', 'mreža ne odgovara'],
      ['feature_flags', 'veza je prekinuta'],
    ])('refuses with nothing written when %s cannot be read', async (table, why) => {
      db().failSelect[table] = { message: why }
      await openPosted()
      await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
      goTo('Iznos i valuta')
      fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
      await save()
      expect(warning()).toContain(`Zaključani periodi nisu mogli da se pročitaju (${why}), pa povlačenje nije `
        + 'promenjeno i ništa nije sačuvano.')
      expect(db().writes).toEqual([])
    })
  })

  it('a changed amount removes the movement and records it again, before the row', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(wrote('credit_movements', 'delete')[0].filters).toEqual([['id', 'mv-row'], ['transaction_id', ROW_ID]])
    expect(movementsWritten()).toEqual([
      expect.objectContaining({ credit_id: 'line-a', moved_on: EARLIER, kind: 'draw', amount: 175000, transaction_id: ROW_ID }),
    ])
    const order = db().writes.map((w: any) => `${w.table}:${w.op}`)
    expect(order.indexOf('credit_movements:delete')).toBeLessThan(order.indexOf('credit_movements:insert'))
    expect(order.indexOf('credit_movements:insert')).toBeLessThan(order.lastIndexOf('transactions:update'))
    expect(db().rows.credit_movements.filter((m: any) => m.transaction_id === ROW_ID)).toHaveLength(1)
  })

  it('a changed line moves it, in that line’s money', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    fireEvent.change(drawdownSelect(), { target: { value: 'line-b' } })
    await save()

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    // 150.000 dinars at 117,20 are booked as 1.279,86 euros.
    expect(movementsWritten()).toEqual([
      expect.objectContaining({ credit_id: 'line-b', moved_on: EARLIER, kind: 'draw', amount: 1279.86, transaction_id: ROW_ID }),
    ])
    expect(db().rows.credit_movements.some((m: any) => m.id === 'mv-row')).toBe(false)
  })

  it('a row made another stream asks first, naming the line and the amount, then removes it', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    fireEvent.change(underLabel('Vrsta prihoda'), { target: { value: 'Ostalo' } })
    await save()

    expect(warning()).toContain(`Linija Sever: ova transakcija nosi povlačenje od 150.000,00 RSD na dan ${sr(EARLIER)}., `
      + 'a kako sada glasi više nije povlačenje. Čuvanjem se to povlačenje uklanja sa linije i plan otplate kamate '
      + 'linije se ponovo obračunava. Ništa nije sačuvano — pritisnite „Sačuvaj izmene“ ponovo da ga uklonite.')
    expect(db().writes).toEqual([])

    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(screen.getByText(`Linija Sever: povlačenje od 150.000,00 RSD na dan ${sr(EARLIER)}. je uklonjeno.`, { exact: false })).toBeTruthy()
    expect(db().rows.credit_movements.some((m: any) => m.id === 'mv-row')).toBe(false)
    expect(wrote('transactions', 'update')[0].payload).toMatchObject({ revenue_stream: 'Ostalo' })
  })

  it('„Nije povlačenje“ and another type ask the same question', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    fireEvent.change(drawdownSelect(), { target: { value: '' } })
    await save()
    expect(warning()).toContain('ova transakcija nosi povlačenje od 150.000,00 RSD')
    cleanup()

    await openPosted({ pl_category: 'Troškovi Primer', department: 'Sektor Primer' })
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    fireEvent.click(screen.getByText('📤 Trošak'))
    await save()
    expect(warning()).toContain('ova transakcija nosi povlačenje od 150.000,00 RSD')
    expect(db().writes).toEqual([])
  })

  it('refuses to take it off when a later repayment needs the money it drew', async () => {
    db().rows.credit_movements.push({ id: 'mv-repay', credit_id: 'line-a', moved_on: day(-5), kind: 'repay', amount: '700000.00', transaction_id: null })
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    fireEvent.change(drawdownSelect(), { target: { value: '' } })
    await save()
    expect(warning()).toContain(`Linija Sever: stanje duga linije bi na dan ${sr(day(-5))}. bilo -100.000,00 RSD kada se ukloni `
      + `povlačenje od 150.000,00 RSD od ${sr(EARLIER)}. Povraćaj upisan posle njega troši novac koji je ono povuklo. `
      + 'Ništa nije sačuvano.')
    expect(db().writes).toEqual([])
  })

  it('says the old one is gone when the new one is refused after it, and the next press records it', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
    db().failInsert.credit_movements = { message: 'greška' }
    await save()
    expect(warning()).toContain(`Linija Sever: povlačenje od 150.000,00 RSD na dan ${sr(EARLIER)}. je uklonjeno, a novo `
      + 'povlačenje (Linija Sever) nije upisano: Upis kretanja nije uspeo: greška. Ništa drugo nije sačuvano — '
      + 'pritisnite „Sačuvaj izmene“ ponovo da ga upišete; od starog povlačenja nije ostalo ništa što bi trebalo poništiti.')
    expect(wrote('transactions', 'update')).toEqual([])

    db().failInsert.credit_movements = undefined
    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(db().rows.credit_movements.filter((m: any) => m.transaction_id === ROW_ID))
      .toEqual([expect.objectContaining({ amount: 175000 })])
  })

  it('says the movement was changed when the row after it is not saved, and the next press saves only the row', async () => {
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
    db().failUpdate.transactions = { message: 'red je zaključan' }
    await save()
    expect(warning()).toContain('Transakcija nije proknjižena: red je zaključan Linija Sever: povlačenje JE izmenjeno na '
      + `175.000,00 RSD na dan ${sr(EARLIER)}. pre nego što je stavka mogla da se sačuva — pritisnite „Sačuvaj izmene“ `
      + 'ponovo da se sačuva stavka; povlačenje se neće upisati dvaput.')

    db().failUpdate.transactions = undefined
    const inserts = movementsWritten().length
    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(movementsWritten()).toHaveLength(inserts)
  })

  it('stops with nothing saved when the movement cannot be removed', async () => {
    db().failDelete.credit_movements = { message: 'nije dozvoljeno' }
    await openPosted()
    await waitFor(() => expect(drawdownSelect().value).toBe('line-a'))
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '175000' } })
    await save()
    expect(warning()).toContain(`Linija Sever: povlačenje od 150.000,00 RSD na dan ${sr(EARLIER)}. nije moglo da se ukloni `
      + '(nije dozvoljeno). Ništa nije sačuvano.')
    expect(movementsWritten()).toEqual([])
    expect(wrote('transactions', 'update')).toEqual([])
  })
})

describe('a row that becomes a drawdown when it is corrected', () => {
  it('records one on a saved row that carried none', async () => {
    await openPosted({ revenue_stream: 'Ostalo' })
    fireEvent.change(underLabel('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await chooseLine('line-a')
    await save()
    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(movementsWritten()).toEqual([
      expect.objectContaining({ credit_id: 'line-a', moved_on: EARLIER, kind: 'draw', amount: 150000, transaction_id: ROW_ID }),
    ])
  })
})

const ON_A_MOVE = 'Ovo čuvanje premešta stavku u drugu tabelu, ili otplatu kredita ili njen red izvoda pretvara '
  + 'u drugi tip, pa se povlačenje ne može upisati u istom čuvanju. Prvo je sačuvajte sa „Nije povlačenje“, pa je '
  + 'otvorite ponovo i izaberite liniju. Ništa nije sačuvano.'

describe('a save that moves the row', () => {
  it('is refused a drawdown, and nothing is written', async () => {
    const pt = {
      id: 'pt-1', company_id: 'co', bank_id: 'b1', partner_id: null, transaction_date: EARLIER,
      period_month: EARLIER.slice(0, 7), direction: 'in', currency: 'RSD', amount: 1000,
      exchange_rate: 1, eur_rate: 117.2, amount_rsd: 1000, amount_eur: 8.53,
      status: 'unpaired', pair_id: null, note: null,
    }
    db().rows.passthrough = [pt]
    render(<TransactionDialog onClose={jest.fn()} transaction={pt} sourceTable="passthrough" />)
    await screen.findByText('Izmena transakcije')
    await settle()
    goTo('Tip i klasifikacija')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(warning()).toContain(ON_A_MOVE)
    expect(db().writes).toEqual([])
  })
})

describe('an empty credit-payment bank line made a drawdown', () => {
  it('is refused, and nothing is written', async () => {
    const line = drawRow({ type: 'credit_payment', tx_subtype: null, revenue_stream: null, pl_impact: false })
    db().rows.transactions = [line]
    render(<TransactionDialog onClose={jest.fn()} transaction={line} creditPayment={{ ok: true, linked: false, empty: true } as any} />)
    await screen.findByText('Izmena transakcije')
    await settle()
    goTo('Tip i klasifikacija')
    asLoanRevenue()
    await chooseLine('line-a')
    await save()
    expect(warning()).toContain(ON_A_MOVE)
    expect(db().writes).toEqual([])
  })
})

// ── 4. Opened from Krediti ────────────────────────────────────────────────

describe('opened from Krediti for a line', () => {
  it('starts as a drawdown on that line, dated as any new transaction is', async () => {
    render(<TransactionDialog onClose={jest.fn()} drawdownOn="line-b" />)
    await screen.findByText('Nova transakcija')
    expect(underLabel('Datum transakcije', 'input').value).toBe(TODAY)
    await settle()
    goTo('Tip i klasifikacija')
    await waitFor(() => expect(underLabel('Vrsta prihoda').value).toBe('Krediti'))
    await waitFor(() => expect(drawdownSelect().value).toBe('line-b'))
    expect(warning()).toBe('')
  })

  it.each([
    ['an id that is not there', 'line-forged'],
    ['a line that is not revolving', 'cr-anuitet'],
  ])('prefills nothing for %s, and says the line was not found', async (_what, id) => {
    render(<TransactionDialog onClose={jest.fn()} drawdownOn={id} />)
    await screen.findByText('Nova transakcija')
    await waitFor(() => expect(warning()).toContain('Ta revolving linija nije pronađena.'))
    goTo('Tip i klasifikacija')
    expect(screen.queryByText('Podaci o prihodu')).toBeNull()
    expect(screen.queryByText('Povlačenje sa revolving linije')).toBeNull()
  })

  it('prefills nothing for a line that is closed', async () => {
    db().rows.credits = [lineA(), lineB({ status: 'closed' }), annuity]
    render(<TransactionDialog onClose={jest.fn()} drawdownOn="line-b" />)
    await screen.findByText('Nova transakcija')
    await waitFor(() => expect(warning()).toContain('Ta revolving linija nije pronađena.'))
  })
})
