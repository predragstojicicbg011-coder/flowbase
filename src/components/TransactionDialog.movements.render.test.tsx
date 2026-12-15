import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import TransactionDialog from './TransactionDialog'

/**
 * ─── A POSTED row that turns out to have repaid a revolving line ────────────
 *
 * Ported from Mintflow's twin (3cba289, d521bb0, ec3d6f3, 9220c79, 02794ee),
 * with Serbian sentences and invented names and figures.
 *
 * A repayment already posted as a credit payment that paid nothing on its
 * line is corrected in this dialog, not by importing the statement again.
 * Four things are held here:
 *
 *   1. A revolving line can be paid its PRINCIPAL from this dialog, which
 *      writes one `repay` movement and one expense leg on the principal
 *      heading, exactly where an annuity's principal lands.
 *   2. The movement CARRIES THE POSTED ROW'S ID, so the two can be read
 *      together — and so saving the same row again finds the movement rather
 *      than stepping the balance down a second time.
 *   3. A credit payment that pays NEITHER an instalment NOR a principal is
 *      refused, and so is one whose instalments were all settled already.
 *   4. A revolving line whose last INTEREST instalment is paid STAYS OPEN,
 *      which is the rule this dialog used to break with a copy of its own.
 *
 * Driven through the real dialog over a mocked database, because every fault
 * it is about is a fault of what reaches the database.
 */

jest.mock('../supabase', () => {
  const db: any = {
    rows: {} as Record<string, any[]>,
    /** Every write the dialog sent, in order, with the filters it narrowed by. */
    writes: [] as any[],
    /** `{ table: {message} }` — the next insert on that table fails. */
    failInsert: {} as Record<string, { message: string } | undefined>,
    /** `{ table: {message} }` — every update on that table fails. */
    failUpdate: {} as Record<string, { message: string } | undefined>,
    /** `{ table: true }` — every update on that table matches no row. */
    missUpdate: {} as Record<string, boolean | undefined>,
    /**
     * `{ table: {message} }` — the next update on that table LANDS and then
     * answers this error, as a connection lost after the commit would.
     */
    landThenFailUpdate: {} as Record<string, { message: string } | undefined>,
    /** An error for the update that names an instalment on its legs; null lets it through. */
    failLinkUpdate: null as { message: string } | null,
    /** Every rpc the dialog called, in order, and `{ fn: error }` for one that fails. */
    rpcs: [] as { fn: string; args: any }[],
    failRpc: {} as Record<string, { message: string } | undefined>,
    seq: 0,
  }

  const make = (table: string) => {
    const st: any = {
      op: 'select', payload: null, filters: [] as [string, any][],
      single: false, head: false, cols: '', order: [] as [string, boolean][], range: null,
    }
    // An `.in()` filter is held as `{ in: [...] }`; every other one is an `.eq()`.
    const matches = (r: any) => st.filters.every((f: [string, any]) => (f[1] && typeof f[1] === 'object' && Array.isArray(f[1].in)
      ? f[1].in.includes(r[f[0]])
      : r[f[0]] === f[1]))

    /**
     * `.order(col)` SORTS, because the thing it exists to make safe is paging:
     * `movementsOf` orders by `moved_on` and then by `id` so that `.range()`
     * cannot put a row on two pages or on none.
     */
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

    /**
     * A read answers THE COLUMNS IT ASKED FOR, and no others — so a credit
     * list that stopped carrying `kind` reads as an annuity here, as it would
     * in the app. Only a plain comma list is projected.
     */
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
      if (st.op === 'update') {
        db.writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        if (db.failUpdate[table]) return { data: null, error: db.failUpdate[table] }
        if (db.missUpdate[table]) return { data: [], error: null }
        if (db.failLinkUpdate && table === 'transactions' && 'credit_installment_id' in (st.payload || {})) {
          return { data: null, error: db.failLinkUpdate }
        }
        const hit = (db.rows[table] || []).filter(matches)
        db.rows[table] = (db.rows[table] || []).map((r: any) => (matches(r) ? { ...r, ...st.payload } : r))
        const landed = db.landThenFailUpdate[table]
        if (landed) {
          db.landThenFailUpdate[table] = undefined
          return { data: null, error: landed }
        }
        return { data: hit.map((r: any) => project({ ...r, ...st.payload })), error: null }
      }
      if (st.op === 'delete') {
        db.writes.push({ table, op: 'delete', filters: st.filters })
        db.rows[table] = (db.rows[table] || []).filter((r: any) => !matches(r))
        return { data: null, error: null }
      }
      const rows = sorted((db.rows[table] || []).filter(matches)).map(project)
      if (st.single) return { data: rows[0] ?? null, error: rows[0] ? null : { message: 'nema reda' } }
      if (st.head) return { data: null, count: rows.length, error: null }
      return { data: rows, count: rows.length, error: null }
    }

    const c: any = {}
    c.select = (cols: string, opts?: any) => {
      st.cols = cols || ''
      if (opts && opts.head) st.head = true
      return c
    }
    c.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return c }
    c.update = (payload: any) => { st.op = 'update'; st.payload = payload; return c }
    c.delete = () => { st.op = 'delete'; return c }
    c.eq = (col: string, v: any) => { st.filters.push([col, v]); return c }
    c.single = () => { st.single = true; return Promise.resolve(settle()) }
    c.maybeSingle = () => { st.single = true; return Promise.resolve(settle()) }
    // `range` has to shorten the page or `fetchAllPages` never stops asking.
    c.range = (from: number, to: number) => { st.range = [from, to]; return c }
    c.order = (col: string, opts?: { ascending?: boolean }) => {
      st.order.push([col, opts?.ascending !== false])
      return c
    }
    // `.in()` narrows an UPDATE, which is what the instalment link is; on a
    // read it stays the no-op it always was here.
    c.in = (col: string, v: any[]) => { if (st.op === 'update') st.filters.push([col, { in: v }]); return c }
    ;['neq', 'gt', 'gte', 'lt', 'lte', 'is', 'not', 'or', 'filter', 'limit', 'ilike']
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

  return {
    supabase: {
      from: make,
      rpc: (fn: string, args: any) => {
        db.rpcs.push({ fn, args })
        const fail = db.failRpc[fn]
        return Promise.resolve(fail ? { data: null, error: fail } : { data: null, error: null })
      },
    },
    __db: db,
  }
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

// ── The fixtures (invented names and figures) ─────────────────────────────

/**
 * Dates relative to the clock, because the rules under test are bounded by
 * it: a movement after today, after maturity or before the line was drawn is
 * refused, and fixed dates would start failing on a day nobody is watching.
 */
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
/** The refusal sentences' date, `dd.mm.gggg`. */
const sr = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`

const TODAY = day(0)
const DRAWN_ON = day(-370)
const BEFORE_DRAWN = day(-371)
const MATURES = day(540)
const LINE = 'cr-linija'
const ANNUITY = 'cr-anuitet'
const POSTED_ID = 'tx-posted'

const revolving = (over: Record<string, unknown> = {}) => ({
  id: LINE, name: 'Linija Primer', bank: 'Banka Primer',
  rate_description: '3M BELIBOR + 2,50%', currency: 'RSD', kind: 'revolving',
  status: 'active', disbursement_date: DRAWN_ON, maturity_date: MATURES,
  rate_margin: 2.5, principal_amount: 6400000, day_count: 365, credit_limit: null, ...over,
})

const annuity = (over: Record<string, unknown> = {}) => ({
  id: ANNUITY, name: 'Kredit Primer', bank: 'Druga Banka',
  rate_description: '6,10% fiksno', currency: 'RSD', kind: 'annuity',
  status: 'active', disbursement_date: day(-700), maturity_date: day(900),
  rate_margin: null, principal_amount: 1500000, day_count: 365, credit_limit: null, ...over,
})

const openingDraw = {
  id: 'mv-open', credit_id: LINE, moved_on: DRAWN_ON,
  kind: 'draw', amount: '6400000.00', transaction_id: null,
}

/** The bank line as it sits in the ledger: a credit payment that paid nothing. */
const postedRow = (over: Record<string, unknown> = {}) => ({
  id: POSTED_ID, company_id: 'co', bank_id: 'b1', partner_id: null,
  transaction_date: TODAY, statement_number: '12',
  type: 'credit_payment', tx_subtype: null, is_advance: false,
  currency: 'RSD', amount: 1500000, exchange_rate: 1, eur_rate: 117.2,
  amount_rsd: 1500000, amount_eur: 12798.63,
  is_indexed: false, pl_impact: false, note: 'Naplata glavnice kredita',
  status: 'posted', ...over,
})

/** The same bank line paid from a euro account: 10.000 EUR at 117,20. */
const EUR_ROW = {
  currency: 'EUR', amount: 10000, exchange_rate: 117.2, eur_rate: 117.2,
  amount_rsd: 1172000, amount_eur: 10000,
}

const interestInstalment = (over: Record<string, unknown> = {}) => ({
  id: 'inst-1', credit_id: LINE, installment_no: 1, due_date: `${TODAY.slice(0, 7)}-28`,
  principal_amount: 0, interest_amount: 41250.5, total_amount: 41250.5,
  status: 'outstanding', paid_amount: null, ...over,
})

beforeEach(() => {
  const d = db()
  d.seq = 0
  d.writes.length = 0
  d.rpcs.length = 0
  d.failInsert = {}
  d.failUpdate = {}
  d.missUpdate = {}
  d.landThenFailUpdate = {}
  d.failLinkUpdate = null
  d.failRpc = {}
  d.rows = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    pl_categories: [], pl_subcategories: [], departments: [],
    partner_accounts: [], partners: [], quick_fill_scripts: [], pl_splits: [],
    v_invoice_status: [], invoice_transaction_links: [], invoices: [], passthrough: [],
    transactions: [postedRow()],
    credits: [revolving(), annuity()],
    credit_movements: [openingDraw],
    credit_rate_resets: [{ credit_id: LINE, effective_from: DRAWN_ON, reference_rate: '4.10' }],
    credit_installments: [],
  }
})

afterEach(cleanup)

// ── Driving the dialog ────────────────────────────────────────────────────

/** A step in the bar at the top, by its title. */
const goTo = (title: string) => fireEvent.click(screen.getAllByText(title)[0])

/** The select under a label, found by how the label starts. */
const underLabel = (label: string) => {
  const lbl = screen.getAllByText((_t, el) =>
    el?.tagName === 'LABEL' && (el.textContent || '').startsWith(label))[0]
  return lbl.parentElement!.querySelector('select') as HTMLSelectElement
}

/** Lets the dialog read what it reads on open. */
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }
}

/** The credit picker, which is the only `<select>` the selector renders. */
const creditSelect = () =>
  (screen.getByText(/Izaberite (kredit i rate|liniju kojoj se vraća glavnica)/)
    .parentElement as HTMLElement).querySelector('select') as HTMLSelectElement

const chooseCredit = async (id: string) => {
  await waitFor(() => expect(creditSelect().querySelectorAll('option').length).toBe(3))
  fireEvent.change(creditSelect(), { target: { value: id } })
  await waitFor(() => expect(creditSelect().value).toBe(id))
  await settle()
}

/**
 * Open the dialog on the already-posted row and land on the classification
 * step, which is where the credit is named.
 */
const openOnPostedRow = async (over: Record<string, unknown> = {}) => {
  const onClose = jest.fn()
  render(<TransactionDialog onClose={onClose} transaction={postedRow(over)} />)
  await screen.findByText('Izmena transakcije')
  await settle()
  goTo('Tip i klasifikacija')
  await screen.findByText(/Izaberite kredit i rate/)
  return onClose
}

/**
 * A NEW credit payment, which is the only way the instalment path can be
 * driven: `planSave` refuses one on a row that already exists, because saving
 * it again would settle its instalments a second time and post a second pair
 * of legs. A principal repayment is the single exception.
 */
const openNewCreditPayment = async (amount: string) => {
  const onClose = jest.fn()
  render(<TransactionDialog onClose={onClose} />)
  await screen.findByText('Nova transakcija')
  await waitFor(() => expect(underLabel('Banka / račun').querySelectorAll('option').length).toBe(2))
  fireEvent.change(underLabel('Banka / račun'), { target: { value: 'b1' } })
  fireEvent.change(underLabel('Valuta'), { target: { value: 'RSD' } })

  goTo('Iznos i valuta')
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: amount } })
  fireEvent.click(screen.getByText('Preuzmi'))
  await screen.findByText('Izvor: test')

  goTo('Tip i klasifikacija')
  fireEvent.click(screen.getAllByText('Otplata kredita')[0])
  await screen.findByText(/Izaberite kredit i rate/)
  return onClose
}

const SAVE = /^(Proknjiži transakciju|Sačuvaj izmene)$/
const DONE = /^Transakcija je (proknjižena|izmenjena|premeštena)\.$/

/**
 * Everything the dialog is currently warning about, in one string.
 *
 * Several banners carry a `⚠️`: the post-error banner, the validation summary
 * beside it, the review step's own and the credit selector's inline error.
 * The innermost `div` that still holds the mark is the banner itself in each
 * case, so this reads them all and never two copies of one.
 */
const warning = () => {
  const holds = (el: Element) => /⚠/.test(el.textContent || '')
  return Array.from(document.querySelectorAll('div'))
    .filter(d => holds(d) && !Array.from(d.querySelectorAll('div')).some(holds))
    .map(d => (d.textContent || '').replace(/⚠️?/g, '').replace(/×\s*$/, '').trim())
    .join(' | ')
}

/** Press the save button and wait for the dialog to say what happened. */
const save = async () => {
  if (!screen.queryByText(SAVE)) goTo('Pregled')
  const button = await screen.findByText(SAVE)
  fireEvent.click(button)
  await waitFor(() => expect(Boolean(screen.queryByText(DONE)) || warning() !== '').toBe(true))
  await settle()
}

const wrote = (table: string, op = 'insert') =>
  db().writes.filter((w: any) => w.table === table && w.op === op)

const movements = () => wrote('credit_movements').flatMap((w: any) => w.rows)

const creditLegs = () => wrote('transactions')
  .flatMap((w: any) => w.rows)
  .filter((r: any) => r.type === 'credit_payment' && r.pl_impact === true)

/** Open the posted row, arm a principal repayment on the revolving line, save. */
const correctIntoARepayment = async (over: Record<string, unknown> = {}) => {
  const onClose = await openOnPostedRow(over)
  await chooseCredit(LINE)
  fireEvent.click(screen.getByText('Povraćaj glavnice'))
  await save()
  return onClose
}

// ── The question the dialog asks ──────────────────────────────────────────

describe('what a revolving line may be paid', () => {
  it('offers principal or interest on a revolving credit', async () => {
    await openOnPostedRow()
    await chooseCredit(LINE)

    expect(screen.getByText('Povraćaj glavnice')).toBeTruthy()
    expect(screen.getByText('Rata kamate')).toBeTruthy()
  })

  it('offers neither on an annuity credit, which has no principal outside its schedule', async () => {
    await openOnPostedRow()
    await chooseCredit(ANNUITY)

    expect(screen.queryByText('Povraćaj glavnice')).toBeNull()
    expect(screen.queryByText('Rata kamate')).toBeNull()
  })

  it('stops saying every instalment is paid on a line that has no schedule', async () => {
    // A revolving line whose schedule was never made has no instalments at
    // all, and "Sve rate su već plaćene" on the screen repaying its principal
    // would be about instalments that are its interest.
    await openOnPostedRow()
    await chooseCredit(LINE)
    expect(screen.getByText(/Sve rate su već plaćene/)).toBeTruthy()

    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    expect(screen.queryByText(/Sve rate su već plaćene/)).toBeNull()
    expect(screen.getByText(/Izaberite liniju kojoj se vraća glavnica/)).toBeTruthy()
    // And the date is the dialog's own, with its trailing dot (Ruling R9).
    expect(screen.getByText(new RegExp(`na dan ${sr(TODAY).replace(/\./g, '\\.')}\\.`))).toBeTruthy()
  })

  it('selects no instalment for a principal repayment, and asks for none', async () => {
    // The hook ticks the first outstanding instalment the moment a credit is
    // picked. Left ticked, the review step would count a row this payment is
    // not paying and the walk below would settle it.
    db().rows.credit_installments = [interestInstalment()]
    await openOnPostedRow()
    await chooseCredit(LINE)
    await screen.findByText(/Rata #1/)
    expect(screen.getByText(/Izabrano: 1 rata/)).toBeTruthy()

    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await settle()
    expect(screen.queryByText(/Rata #1/)).toBeNull()
    expect(screen.queryByText(/Izabrano:/)).toBeNull()
    expect(screen.getByText(/Izaberite liniju kojoj se vraća glavnica/)).toBeTruthy()
  })

  it('leaves no instalment ticked when the choice goes back to the schedule', async () => {
    // Changing your mind back must leave NOTHING ticked: what this payment
    // settles is what somebody chose, not what was offered before.
    db().rows.credit_installments = [interestInstalment()]
    await openNewCreditPayment('41250.50')
    await chooseCredit(LINE)
    await screen.findByText(/Izabrano: 1 rata/)

    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await settle()
    fireEvent.click(screen.getByText('Rata kamate'))
    await settle()

    expect(screen.getByText(/Rata #1/)).toBeTruthy()
    expect(screen.queryByText(/Izabrano: 1 rata/)).toBeNull()
    await save()
    expect(warning()).toContain('ovako se na kreditu ništa ne plaća')
    expect(creditLegs()).toHaveLength(0)
    expect(wrote('credit_installments', 'update')).toHaveLength(0)
  })

  it('forgets a principal repayment when the credit is changed to an annuity', async () => {
    await openOnPostedRow()
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await chooseCredit(ANNUITY)

    expect(screen.queryByText('Povraćaj glavnice')).toBeNull()
    await save()
    expect(warning()).toContain('ovako se na kreditu ništa ne plaća')
    expect(movements()).toHaveLength(0)
  })

  it('forgets it on the way back to the same revolving line, too', async () => {
    // Arm a principal repayment, go to another line to look at it, come back,
    // save. Without the reset the choice is still armed and nothing on screen
    // says the answer was carried across two credit changes.
    await openOnPostedRow()
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    expect(screen.getByText(/Izaberite liniju kojoj se vraća glavnica/)).toBeTruthy()

    await chooseCredit(ANNUITY)
    await chooseCredit(LINE)

    expect(screen.getByText(/Izaberite kredit i rate/)).toBeTruthy()
    expect(screen.queryByText(/Izaberite liniju kojoj se vraća glavnica/)).toBeNull()

    await save()
    expect(warning()).toContain('ovako se na kreditu ništa ne plaća')
    expect(movements()).toHaveLength(0)
    expect(creditLegs()).toHaveLength(0)
  })

  it('does not say "Zatvara se 0 rata" on the review step', async () => {
    // A message may not describe the payment as something it is not.
    await openOnPostedRow()
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    goTo('Pregled')

    expect(screen.queryByText(/Zatvara se 0/)).toBeNull()
    expect(screen.getByText(/Povraćaj glavnice na liniji: Linija Primer/)).toBeTruthy()
    expect(screen.getByText(/Upisuje jedno kretanje \(povraćaj glavnice\) na liniji/)).toBeTruthy()
  })
})

// ── The principal repayment ───────────────────────────────────────────────

describe('a posted row corrected into a principal repayment', () => {
  it('writes a repay movement when principal is chosen', async () => {
    await correctIntoARepayment()
    expect(movements()).toHaveLength(1)
    expect(movements()[0]).toMatchObject({
      credit_id: LINE, kind: 'repay', amount: 1500000, moved_on: TODAY,
    })
  })

  it('carries the transaction id onto the movement, so the two can be read together', async () => {
    await correctIntoARepayment()
    expect(movements()[0].transaction_id).toBe(POSTED_ID)
  })

  it('does not write a second movement when a transaction already carrying one is saved again', async () => {
    // A movement carries no fingerprint of its own. The row it came from is
    // the only thing that can say "this one is already on file".
    db().rows.credit_movements = [
      openingDraw,
      { id: 'mv-already', credit_id: LINE, moved_on: TODAY, kind: 'repay', amount: '1500000.00', transaction_id: POSTED_ID },
    ]
    await correctIntoARepayment()

    expect(movements()).toHaveLength(0)
    expect(creditLegs()).toHaveLength(0)
    expect(warning()).toContain('ova transakcija već nosi povraćaj glavnice')
    expect(warning()).toContain('Linija Primer')
    expect(warning()).toContain('nije upisano ni drugo kretanje ni drugi red glavnice')
    expect(screen.queryByText(DONE)).toBeNull()
  })

  it('still saves the row, so a corrected repayment is not frozen for ever', async () => {
    db().rows.credit_movements = [
      openingDraw,
      { id: 'mv-already', credit_id: LINE, moved_on: TODAY, kind: 'repay', amount: '1500000.00', transaction_id: POSTED_ID },
    ]
    await correctIntoARepayment()

    const updated = wrote('transactions', 'update')
    expect(updated).toHaveLength(1)
    expect(updated[0].filters).toEqual([['id', POSTED_ID]])
    expect(warning()).toContain('Transakcija je izmenjena.')
  })

  it('names the difference when the row has moved away from the movement', async () => {
    // The balance and the interest schedule follow the MOVEMENT, and a
    // recorded movement cannot be changed from any screen in this app.
    db().rows.credit_movements = [
      openingDraw,
      { id: 'mv-already', credit_id: LINE, moved_on: TODAY, kind: 'repay', amount: '1500000.00', transaction_id: POSTED_ID },
    ]
    await correctIntoARepayment({ amount: 1200000, amount_rsd: 1200000, amount_eur: 10238.91 })

    expect(movements()).toHaveLength(0)
    expect(warning()).toContain('1.500.000,00 RSD')
    expect(warning()).toContain('1.200.000,00 RSD')
    expect(warning()).toContain('prate kretanje, ne stavku')
    // Named where the two can be compared, and nothing is said about deleting
    // a movement: there is no control anywhere in the app that does that.
    expect(warning()).toContain('Krediti')
    expect(warning()).not.toMatch(/obri[sš]/i)
  })

  it('says nothing about a difference when there is none', async () => {
    db().rows.credit_movements = [
      openingDraw,
      { id: 'mv-already', credit_id: LINE, moved_on: TODAY, kind: 'repay', amount: '1500000.00', transaction_id: POSTED_ID },
    ]
    await correctIntoARepayment()
    expect(warning()).not.toContain('prate kretanje, ne stavku')
  })

  it('updates the posted row it was opened on, and only that row', async () => {
    await correctIntoARepayment()
    const updated = wrote('transactions', 'update')
    expect(updated).toHaveLength(1)
    // THE FILTER, not only the effect. An update that lost its `.eq('id', …)`
    // would rewrite every transaction in the book as this credit payment.
    expect(updated[0].filters).toEqual([['id', POSTED_ID]])
    expect(updated[0].payload).toMatchObject({ type: 'credit_payment', amount: 1500000, pl_impact: false })
  })

  it('writes the principal expense leg beside it, classified like any other', async () => {
    await correctIntoARepayment()
    expect(creditLegs()).toHaveLength(1)
    expect(creditLegs()[0]).toMatchObject({
      pl_category: 'Krediti',
      pl_subcategory: 'Otplata glavnice',
      department: 'Krediti',
      tx_subtype: 'expense',
      currency: 'RSD',
      amount: 1500000,
      amount_rsd: 1500000,
    })
  })

  it('stamps the leg with the bank line’s import batch, so deleting the statement takes it too', async () => {
    // Final review I1: without the batch, "Obriši izvod" removed the bank line
    // and its movement and left this principal expense in the P&L.
    await correctIntoARepayment({ import_batch_id: 'batch-izvod-7' })
    expect(creditLegs()).toHaveLength(1)
    expect(creditLegs()[0].import_batch_id).toBe('batch-izvod-7')
  })

  it('writes no batch on the leg of a posted row that came from no import', async () => {
    await correctIntoARepayment()
    expect(creditLegs()[0]).not.toHaveProperty('import_batch_id')
  })

  it('does not mark an ad-hoc repayment a recurring monthly cost', async () => {
    // A revolving line is repaid when the owner decides to. `recurring` would
    // put the repayment into every following month of the cash forecast.
    await correctIntoARepayment()
    expect(creditLegs()[0].cf_type).toBe('one_time')
    expect(creditLegs()[0].cf_frequency).toBeNull()
  })

  it('names no instalment in the note, because a facility has none', async () => {
    await correctIntoARepayment()
    expect(creditLegs()[0].note).toContain('Glavnica — Linija Primer (1.500.000,00 RSD)')
    expect(creditLegs()[0].note).not.toMatch(/#/)
    expect(creditLegs()[0].note).not.toContain('EUR')
  })

  it('converts a euro payment into dinars before it becomes a movement amount', async () => {
    // 10.000 EUR at 117,20 RSD/EUR is 1.172.000 RSD. The line is held in
    // dinars, so that — and not 10.000 — is what comes off its balance.
    await correctIntoARepayment(EUR_ROW)
    expect(movements()).toHaveLength(1)
    expect(movements()[0].amount).toBe(1172000)
    expect(creditLegs()[0]).toMatchObject({ currency: 'RSD', amount: 1172000, amount_rsd: 1172000, amount_eur: 10000 })
    // The bank line itself stays in euros.
    expect(wrote('transactions', 'update')[0].payload).toMatchObject({ currency: 'EUR', amount: 10000 })
  })

  it('converts a dinar payment into euros on a euro line', async () => {
    db().rows.credits = [revolving({ currency: 'EUR', principal_amount: 60000 }), annuity()]
    db().rows.credit_movements = [{ ...openingDraw, amount: '60000.00' }]
    await correctIntoARepayment({ amount: 1172000, amount_rsd: 1172000, amount_eur: 10000 })
    expect(movements()).toHaveLength(1)
    expect(movements()[0].amount).toBe(10000)
    expect(creditLegs()[0]).toMatchObject({ currency: 'EUR', amount: 10000 })
  })

  it('refuses a credit whose currency the books cannot price, and writes nothing', async () => {
    db().rows.credits = [revolving({ currency: 'GBP' }), annuity()]
    await correctIntoARepayment()
    expect(warning()).toContain('GBP')
    expect(warning()).toContain('Ništa nije proknjiženo')
    expect(wrote('transactions')).toHaveLength(0)
    expect(wrote('transactions', 'update')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('leaves a revolving line open when it is repaid to nothing', async () => {
    // A facility at a zero balance may be drawn again tomorrow. Closing it
    // would hide it and stop its interest schedule, with nobody deciding to.
    db().rows.credit_rate_resets = []
    await correctIntoARepayment({ amount: 6400000, amount_rsd: 6400000, amount_eur: 54607.51 })

    expect(movements()).toHaveLength(1)
    expect(db().rows.credit_installments).toEqual([])
    expect(wrote('credits', 'update')).toEqual([])
  })
})

// ── The row has to be the bank line, and has to have paid nothing ─────────

describe('which posted rows may become a repayment', () => {
  it('refuses a bank line that has already settled an instalment', async () => {
    // THE SAME MONEY, TWICE. The row paid instalment #1 and the instalment
    // points back at it. Recording it as a principal repayment as well would
    // take that money off the line's balance too.
    db().rows.credit_installments = [interestInstalment({
      status: 'paid', paid_amount: 41250.5, transaction_id: POSTED_ID,
    })]
    await correctIntoARepayment()

    expect(movements()).toHaveLength(0)
    expect(creditLegs()).toHaveLength(0)
    expect(wrote('transactions', 'update')).toHaveLength(0)
    expect(warning()).toContain('već je zatvorila 1 ratu kredita')
    expect(warning()).toContain('platio kamatu linije I skinuo se sa njenog duga')
    expect(warning()).toContain('Krediti')
    expect(screen.queryByText(DONE)).toBeNull()
  })

  it('refuses a row that is itself one of the legs a credit payment writes', async () => {
    // `pl_impact` is the discriminator: a leg is what a repayment PRODUCES,
    // and re-marking a principal leg would write a second movement for money
    // already off the balance.
    await correctIntoARepayment({ pl_impact: true })

    expect(movements()).toHaveLength(0)
    expect(creditLegs()).toHaveLength(0)
    expect(wrote('transactions', 'update')).toHaveLength(0)
    expect(warning()).toContain('jedan od P&L redova koje otplata kredita upisuje')
    expect(warning()).toContain('Glavnoj knjizi')
    expect(screen.queryByText(DONE)).toBeNull()
  })

  it('still allows the bank line beside those legs', async () => {
    await correctIntoARepayment({ pl_impact: false })
    expect(movements()).toHaveLength(1)
  })
})

// ── The silent no-op ──────────────────────────────────────────────────────

describe('a credit payment that pays nothing', () => {
  it('refuses a credit payment that pays neither an instalment nor a principal', async () => {
    await openOnPostedRow()
    await chooseCredit(LINE)
    await save()

    expect(warning()).toContain('ovako se na kreditu ništa ne plaća')
    expect(warning()).toContain('povraćaj glavnice')
    expect(wrote('transactions')).toHaveLength(0)
    expect(wrote('transactions', 'update')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
    expect(screen.queryByText(DONE)).toBeNull()
  })

  it('refuses it on an annuity too, and names no choice that is not on screen', async () => {
    await openOnPostedRow()
    await chooseCredit(ANNUITY)
    await save()

    expect(warning()).toContain('ovako se na kreditu ništa ne plaća')
    expect(warning()).not.toContain('povraćaj glavnice')
    expect(wrote('transactions')).toHaveLength(0)
  })

  it('says so instead of a green tick when every instalment it named was already settled', async () => {
    // `useCreditPayment` reads the outstanding list when the credit is picked
    // and never refreshes it, so an instalment settled in another tab is still
    // tickable and every allocation comes back as nothing.
    db().rows.credit_installments = [interestInstalment({ id: 'inst-stale', paid_amount: 41250.5 })]
    await openNewCreditPayment('41250.50')
    await chooseCredit(LINE)
    await screen.findByText(/Rata #1/)
    await save()

    expect(creditLegs()).toHaveLength(0)
    expect(wrote('credit_installments', 'update')).toHaveLength(0)
    expect(screen.queryByText(DONE)).toBeNull()
    expect(warning()).toContain('Linija Primer')
    expect(warning()).toContain('na kreditu se ništa nije promenilo')
    expect(warning()).toContain('Krediti')
  })

  it('closes no credit under the sentence that says nothing on it changed', async () => {
    // An ANNUITY is the only line `closeCreditIfSettled` will act on, and
    // this is the state where it would: the instalment the dialog holds was
    // paid in full in another tab, and nothing on the line is outstanding.
    const settled = {
      id: 'inst-a', credit_id: ANNUITY, installment_no: 1, due_date: `${TODAY.slice(0, 7)}-28`,
      principal_amount: 1000, interest_amount: 0, total_amount: 1000,
      status: 'outstanding', paid_amount: 1000,
    }
    db().rows.credit_installments = [settled]
    await openNewCreditPayment('1000')
    await chooseCredit(ANNUITY)
    await screen.findByText(/Rata #1/)
    db().rows.credit_installments = [{ ...settled, status: 'paid' }]
    await save()

    expect(warning()).toContain('na kreditu se ništa nije promenilo')
    expect(creditLegs()).toHaveLength(0)
    expect(wrote('credits', 'update')).toEqual([])
  })
})

// ── What `refuseMovement` says, said on screen ────────────────────────────

describe('a movement the ledger will not take', () => {
  it('puts the refusal on screen when the repayment is larger than the balance', async () => {
    await correctIntoARepayment({ amount: 9000000, amount_rsd: 9000000, amount_eur: 76791.81 })
    expect(warning()).toContain(
      `Linija Primer: Povraćaj glavnice od 9.000.000,00 RSD veći je od 6.400.000,00 RSD, koliko linija duguje na dan ${sr(TODAY)}. Ništa nije sačuvano.`)
  })

  it('writes no transaction at all when the movement was refused', async () => {
    await correctIntoARepayment({ amount: 9000000, amount_rsd: 9000000, amount_eur: 76791.81 })
    expect(wrote('transactions')).toHaveLength(0)
    expect(wrote('transactions', 'update')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('weighs the repayment against EVERY movement, past the thousand-row cap', async () => {
    // PostgREST answers at most 1000 rows and does not say it stopped. Here
    // the opening draw is the 1001st row in `moved_on, id` order, so a read
    // that took one page would see a line owing 1.000 and refuse a repayment
    // the ledger plainly covers.
    const many = Array.from({ length: 1000 }, (_, i) => ({
      id: `mv-${String(i).padStart(4, '0')}`, credit_id: LINE,
      moved_on: DRAWN_ON, kind: 'draw', amount: '1.00', transaction_id: null,
    }))
    db().rows.credit_movements = [{ ...openingDraw, moved_on: day(-369) }, ...many]

    await correctIntoARepayment()
    expect(warning()).toBe('')
    expect(movements()).toHaveLength(1)
    expect(movements()[0].amount).toBe(1500000)
  })

  it('refuses a line that owes a principal with no movement behind it, before any write', async () => {
    // Final review I2 / Ruling R14: the mirror would set the column to the
    // net of this repayment alone, and the principal would vanish unsaid.
    db().rows.credits = [revolving({ name: 'Okvirna Sever' }), annuity()]
    db().rows.credit_movements = []
    await correctIntoARepayment({ amount: 100000, amount_rsd: 100000, amount_eur: 853.24 })
    expect(warning()).toContain(
      'Linija Okvirna Sever ima glavnicu od 6.400.000,00 RSD, a nijedno kretanje. '
      + 'Otvorite je u Kreditima i sačuvajte, pa će početno povlačenje biti upisano. Ništa nije sačuvano.')
    expect(wrote('transactions')).toHaveLength(0)
    expect(wrote('transactions', 'update')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('refuses it on a repayment typed in fresh as well', async () => {
    db().rows.credits = [revolving({ name: 'Okvirna Sever' }), annuity()]
    db().rows.credit_movements = []
    await openNewCreditPayment('100000')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await save()
    expect(warning()).toContain('Linija Okvirna Sever ima glavnicu od 6.400.000,00 RSD, a nijedno kretanje.')
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('refuses a repayment dated before the line was drawn, by name', async () => {
    await correctIntoARepayment({ transaction_date: BEFORE_DRAWN, amount: 100000, amount_rsd: 100000, amount_eur: 853.24 })
    expect(warning()).toContain(`je pre dana kad je linija povučena (${sr(DRAWN_ON)})`)
    expect(wrote('transactions')).toHaveLength(0)
    expect(wrote('transactions', 'update')).toHaveLength(0)
  })
})

// ── The existing path, unchanged ──────────────────────────────────────────

describe('an ordinary interest instalment', () => {
  beforeEach(() => {
    db().rows.credit_installments = [interestInstalment()]
  })

  it('still posts an ordinary interest instalment exactly as it did before', async () => {
    await openNewCreditPayment('41250.50')
    await chooseCredit(LINE)
    await screen.findByText(/Rata #1/)
    await save()

    expect(creditLegs()).toHaveLength(1)
    expect(creditLegs()[0]).toMatchObject({
      pl_subcategory: 'Kamata na kredite',
      currency: 'RSD',
      amount: 41250.5,
      cf_type: 'recurring',
    })
    expect(creditLegs()[0].note).toContain('#1')
    // An interest instalment is not a principal movement.
    expect(movements()).toHaveLength(0)
    expect(wrote('credit_installments', 'update')).toHaveLength(1)
    // AND IT IS A PLAIN SUCCESS.
    expect(warning()).toBe('')
    expect(screen.getByText('Transakcija je proknjižena.')).toBeTruthy()
  })

  it('pays a revolving line’s last instalment and leaves the line open', async () => {
    // `closeCreditIfSettled` is what knows a facility repaid to nothing is
    // still a line. This dialog used to carry its own copy of "no outstanding
    // instalment, so close it", which did not know that (carry-forward C1).
    await openNewCreditPayment('41250.50')
    await chooseCredit(LINE)
    await screen.findByText(/Rata #1/)
    await save()

    expect(db().rows.credit_installments.every((i: any) => i.status === 'paid')).toBe(true)
    expect(wrote('credits', 'update')).toEqual([])
  })

  it('still closes an ANNUITY whose last instalment this paid', async () => {
    db().rows.credit_installments = [{
      id: 'inst-a', credit_id: ANNUITY, installment_no: 1, due_date: `${TODAY.slice(0, 7)}-28`,
      principal_amount: 1000, interest_amount: 0, total_amount: 1000,
      status: 'outstanding', paid_amount: null,
    }]
    await openNewCreditPayment('1000')
    await chooseCredit(ANNUITY)
    await screen.findByText(/Rata #1/)
    await save()

    const closed = wrote('credits', 'update')
    expect(closed).toHaveLength(1)
    expect(closed[0].payload.status).toBe('closed')
    // THE FILTER, not only the effect.
    expect(closed[0].filters).toEqual([['id', ANNUITY]])
  })
})

// ── What a recorded movement left behind ──────────────────────────────────

describe('what the schedule did, said out loud', () => {
  it('says the old rows are still standing when the line cannot be priced', async () => {
    // No benchmark on file: `rewriteSchedule` touches nothing, and the rows
    // made earlier go on being read as a forecast of a balance the line no
    // longer has.
    db().rows.credit_rate_resets = []
    await correctIntoARepayment()

    expect(movements()).toHaveLength(1)
    expect(warning()).toContain('Transakcija je izmenjena.')
    expect(warning()).toContain('plan otplate kamate nije mogao da se prepiše')
    expect(warning()).toContain('i dalje stoje')
    expect(warning()).toContain('Krediti')
    // Not swallowed into a success screen that closes a second later.
    expect(screen.queryByText(DONE)).toBeNull()
  })

  it('says how many instalments the rewrite wrote, ON THE SUCCESS SCREEN', async () => {
    // A line that never had a schedule gets one from this repayment, and
    // Budžet i prognoza reads it at once.
    await correctIntoARepayment()
    expect(movements()).toHaveLength(1)

    expect(screen.getByText('Transakcija je izmenjena.')).toBeTruthy()
    expect(document.body.textContent).toMatch(/u plan otplate kamate, od ovog kretanja nadalje, upisano je \d+ rat/)
    expect(document.body.textContent).toContain('Budžet i prognoza i Novčani tok')
  })

  it('does NOT hold the dialog open for the count, because a count asks nothing', async () => {
    await correctIntoARepayment()

    expect(warning()).toBe('')
    expect(screen.queryByText('Transakcija je sačuvana')).toBeNull()
  })

  it('says nothing about a rewrite that wrote no row at all', async () => {
    db().rows.credit_rate_resets = []
    await correctIntoARepayment()

    expect(movements()).toHaveLength(1)
    expect(warning()).toContain('nije mogao da se prepiše')
    expect(document.body.textContent).not.toMatch(/upisano je \d+ rat/)
  })

  it('names a month whose interest kept the figure it had before the movement', async () => {
    // A PART-PAID instalment stands in that month's place and is not the
    // rewrite's to overwrite, so the repayment has NOT repriced it.
    db().rows.credit_installments = [interestInstalment({ id: 'inst-part', paid_amount: 100 })]
    await correctIntoARepayment()

    expect(movements()).toHaveLength(1)
    expect(warning()).toContain(`${TODAY.slice(5, 7)}.${TODAY.slice(0, 4)}`)
    expect(warning()).toContain('delimično plaćena rata')
    expect(db().rows.credit_installments.some((i: any) => i.id === 'inst-part')).toBe(true)
    // AND THE COUNT IS NOT LOST ON THIS PATH: it rides the message instead.
    expect(warning()).toMatch(/upisano je \d+ rat/)
  })

  it('books the row and the leg when the movement landed and the schedule did not', async () => {
    // RECORDED, with only the rewrite failed (Mintflow 3901898): the money
    // moved, so the row and its leg are saved too, and the owner is told it
    // IS recorded and not to enter it again. (Mintflow's dialog stopped here
    // and left the leg unwritten; FlowBase's statement does not — Ruling R11 —
    // and neither does this dialog.)
    db().failInsert.credit_installments = { message: 'deadlock detected' }
    await correctIntoARepayment()
    expect(movements()).toHaveLength(1)
    expect(warning()).toContain('Kretanje JE upisano')
    expect(warning()).toContain('ne unosite ga ponovo')
    expect(warning()).toContain('deadlock detected')
    expect(warning()).toContain('„Napravi plan otplate“')
    expect(creditLegs()).toHaveLength(1)
    expect(wrote('transactions', 'update')).toHaveLength(1)
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })

  it('turns the save button off once it has saved and is holding a sentence', async () => {
    db().rows.credit_rate_resets = []
    await correctIntoARepayment()
    expect(movements()).toHaveLength(1)

    const button = screen.getByText('Transakcija je sačuvana') as HTMLButtonElement
    expect(button.disabled).toBe(true)

    const before = db().writes.length
    await act(async () => { button.click(); button.click() })
    expect(db().writes.length).toBe(before)
    expect(movements()).toHaveLength(1)
  })
})

// ── Half a save, said as half ─────────────────────────────────────────────
//
// Once the movement is recorded, a later write that fails cannot be reported
// as "nothing was posted": the line's balance HAS moved. Each of these holds
// the dialog with a sentence that says what is written, what is not, and what
// to do — and, where a retry would find the movement and write nothing more,
// says so (Task 5 review, fix round 1).

describe('a save that stopped after the movement was recorded', () => {
  it('says the movement IS recorded when the row update matched no row', async () => {
    db().missUpdate.transactions = true
    await correctIntoARepayment()
    expect(movements()).toHaveLength(1)
    expect(warning()).toContain(`Linija Primer: kretanje JE upisano, ali transakcija ${POSTED_ID} nije izmenjena.`)
    expect(warning()).toContain('Ne upisujte povraćaj ponovo')
    // The leg is not written over a row that was not saved.
    expect(creditLegs()).toHaveLength(0)
  })

  it('says the principal row was NOT written when its insert fails, and holds the dialog', async () => {
    db().failInsert.transactions = { message: 'insert refused' }
    await correctIntoARepayment()
    expect(movements()).toHaveLength(1)
    expect(wrote('transactions', 'update')).toHaveLength(1)
    const w = warning()
    expect(w).toContain('Linija Primer: kretanje JE upisano i stavka je sačuvana, ali red glavnice od '
      + '1.500.000,00 RSD NIJE upisan (insert refused).')
    expect(w).toContain('Ne upisujte povraćaj ponovo')
    expect(w).toContain('Unesite red glavnice ručno u Glavnoj knjizi')
    expect(w).not.toContain('nije proknjižena')
    expect(db().rows.transactions.some((r: any) => r.pl_impact === true)).toBe(false)
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })

  it('says the payment is posted but the credit could not be closed', async () => {
    db().rows.credit_installments = [{
      id: 'inst-a', credit_id: ANNUITY, installment_no: 1, due_date: `${TODAY.slice(0, 7)}-28`,
      principal_amount: 1000, interest_amount: 0, total_amount: 1000,
      status: 'outstanding', paid_amount: null,
    }]
    db().failUpdate.credits = { message: 'permission denied' }
    await openNewCreditPayment('1000')
    await chooseCredit(ANNUITY)
    await screen.findByText(/Rata #1/)
    await save()

    expect(warning()).toContain('Kredit Primer: plaćanje je proknjiženo, ali kredit nije mogao da se zatvori: permission denied')
    expect(warning()).not.toContain('nije proknjižena')
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })
})

// ── The second click, and the questions ───────────────────────────────────

describe('writing it once', () => {
  const dup = { id: 'mv-dup', credit_id: LINE, moved_on: TODAY, kind: 'repay', amount: '2000000.00', transaction_id: null }
  const TWO_MILLION = { amount: 2000000, amount_rsd: 2000000, amount_eur: 17064.85 }

  it('warns about a movement the line already has, rather than refusing it', async () => {
    // 2.000.000 against a line already down to 4.400.000 — the repayment
    // FITS. What is in question is only that an identical one is on file.
    db().rows.credit_movements = [openingDraw, dup]
    await correctIntoARepayment(TWO_MILLION)

    expect(warning()).toContain(
      `Linija Primer već ima kretanje od 2.000.000,00 RSD (povraćaj glavnice) na dan ${sr(TODAY)}.`)
    expect(warning()).toContain('pritisnite „Sačuvaj izmene“ ponovo da ga ipak upišete')
    expect(movements()).toHaveLength(0)
    expect(creditLegs()).toHaveLength(0)
  })

  it('records it on the second press, because two real repayments can be identical', async () => {
    db().rows.credit_movements = [openingDraw, dup]
    await correctIntoARepayment(TWO_MILLION)
    expect(movements()).toHaveLength(0)

    await save()
    expect(movements()).toHaveLength(1)
    expect(movements()[0].amount).toBe(2000000)
  })

  it('asks when something on the line was settled on this row’s own date', async () => {
    // A warning does not need the certainty a refusal does: the owner may
    // legitimately repay principal on the day another bank line paid an
    // instalment, and refusing that would empty a screen over a guess.
    db().rows.credit_installments = [interestInstalment({
      id: 'inst-paid', status: 'paid', paid_amount: 41250.5, paid_date: TODAY,
    })]
    await correctIntoARepayment()

    expect(movements()).toHaveLength(0)
    expect(creditLegs()).toHaveLength(0)
    expect(warning()).toContain(`Linija Primer: na dan ${sr(TODAY)}. zatvorena je jedna rata.`)
    expect(warning()).toContain('računa isti novac dvaput')
    expect(warning()).toContain('pritisnite „Sačuvaj izmene“ ponovo da ga ipak upišete')
    expect(screen.queryByText(DONE)).toBeNull()
  })

  it('records it on the second press, because another line may have paid that instalment', async () => {
    db().rows.credit_installments = [interestInstalment({
      id: 'inst-paid', status: 'paid', paid_amount: 41250.5, paid_date: TODAY,
    })]
    await correctIntoARepayment()
    expect(movements()).toHaveLength(0)

    await save()
    expect(movements()).toHaveLength(1)
    expect(creditLegs()).toHaveLength(1)
  })

  it('asks nothing when the settlements are on another day or another line', async () => {
    db().rows.credit_installments = [
      interestInstalment({
        id: 'inst-old', due_date: `${TODAY.slice(0, 7)}-01`, interest_amount: 10, total_amount: 10,
        status: 'paid', paid_amount: 10, paid_date: day(-5),
      }),
      {
        id: 'inst-other', credit_id: ANNUITY, installment_no: 1, due_date: `${TODAY.slice(0, 7)}-28`,
        principal_amount: 1000, interest_amount: 0, total_amount: 1000,
        status: 'paid', paid_amount: 1000, paid_date: TODAY,
      },
    ]
    await correctIntoARepayment()

    expect(warning()).toBe('')
    expect(movements()).toHaveLength(1)
  })

  it('asks nothing on a repayment typed in fresh, which has paid nothing yet', async () => {
    db().rows.credit_installments = [interestInstalment({
      id: 'inst-paid', status: 'paid', paid_amount: 41250.5, paid_date: TODAY,
    })]
    await openNewCreditPayment('1500000')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await save()

    expect(warning()).toBe('')
    expect(movements()).toHaveLength(1)
  })

  it('records one movement when the button is clicked twice in one tick', async () => {
    // BOTH CLICKS INSIDE ONE `act`, so the second handler reads the same
    // `saving === false` the first did.
    await openOnPostedRow()
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    goTo('Pregled')

    const button = await screen.findByText('Sačuvaj izmene')
    await act(async () => { button.click(); button.click() })
    await waitFor(() => expect(screen.queryByText('Transakcija je izmenjena.')).toBeTruthy())

    expect(movements()).toHaveLength(1)
    expect(creditLegs()).toHaveLength(1)
  })
})

// ── A new credit payment, not a correction ────────────────────────────────

describe('a principal repayment typed in fresh', () => {
  const typeAFreshRepayment = async () => {
    await openNewCreditPayment('1500000')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await save()
  }

  it('records the movement on the leg it wrote, so deleting the leg deletes the movement', async () => {
    // The dialog writes no bank line of its own on this path: the leg IS the
    // row. Ruling R15 (final review I3): the movement points at it, because a
    // movement that points at nothing can never be deleted, and the line
    // would owe less for good once the leg was.
    await typeAFreshRepayment()

    expect(movements()).toHaveLength(1)
    expect(creditLegs()).toHaveLength(1)
    expect(movements()[0]).toMatchObject({ credit_id: LINE, kind: 'repay', amount: 1500000 })
    expect(movements()[0].transaction_id).toBe(creditLegs()[0].id)
    expect(creditLegs()[0].cf_type).toBe('one_time')
    // The one update is the leg made its own payment (delivery 2).
    expect(wrote('transactions', 'update').map((w: any) => w.payload)).toEqual([{ credit_payment_id: creditLegs()[0].id }])
  })

  it('writes the leg first, and the movement after it', async () => {
    await typeAFreshRepayment()
    const order = db().writes
      .filter((w: any) => w.op === 'insert' && (w.table === 'transactions' || w.table === 'credit_movements'))
      .map((w: any) => w.table)
    expect(order).toEqual(['transactions', 'credit_movements'])
  })

  it('takes the leg back when the movement is not written, and says why', async () => {
    db().failInsert.credit_movements = { message: 'odbijeno u bazi' }
    await typeAFreshRepayment()

    expect(warning()).toContain('Linija Primer: Upis kretanja nije uspeo: odbijeno u bazi')
    expect(movements()).toHaveLength(1)
    const legId = creditLegs()[0].id
    expect(db().rpcs).toEqual([
      { fn: 'delete_transaction_cascade', args: { p_transaction_id: legId, p_deleted_by: null } },
    ])
  })

  it('holds the dialog as saved when the movement is recorded and the schedule is not, so it is not posted twice', async () => {
    // Mintflow a624fd7 (I3): "nije proknjižena" over a live button invited a
    // second press -- a second leg and, past the duplicate question, a second
    // repayment. Here the leg and the movement stand, and are said to.
    db().failInsert.credit_installments = { message: 'deadlock detected' }
    await typeAFreshRepayment()

    expect(movements()).toHaveLength(1)
    expect(creditLegs()).toHaveLength(1)
    expect(warning()).toMatch(/^Transakcija je proknjižena\. Linija Primer: Kretanje JE upisano — ne unosite ga ponovo\./)
    expect(warning()).toContain('deadlock detected')
    const button = screen.getByText('Transakcija je sačuvana') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    const before = db().writes.length
    await act(async () => { button.click() })
    expect(db().writes.length).toBe(before)
  })

  it('holds the dialog when the movement is refused and the leg cannot be taken back', async () => {
    db().failInsert.credit_movements = { message: 'odbijeno u bazi' }
    db().failRpc.delete_transaction_cascade = { message: 'Samo administrator ili vlasnik može da obriše transakciju.' }
    await typeAFreshRepayment()

    expect(warning()).toMatch(/Red glavnice od .* JE upisan, a nije mogao da se povuče: /)
    expect(warning()).toContain('Obrišite ga u Glavnoj knjizi.')
    expect(warning()).not.toContain('Transakcija nije proknjižena')
    const button = screen.getByText('Transakcija je sačuvana') as HTMLButtonElement
    expect(button.disabled).toBe(true)
    const before = db().writes.length
    await act(async () => { button.click() })
    expect(db().writes.length).toBe(before)
  })

  it('writes no movement when the leg cannot be written', async () => {
    db().failInsert.transactions = { message: 'veza je prekinuta' }
    await typeAFreshRepayment()

    expect(warning()).toContain('red glavnice nije mogao da se upiše (veza je prekinuta), pa ni povraćaj nije upisan.')
    expect(movements()).toHaveLength(0)
    expect(db().rpcs).toEqual([])
  })
})

// ── Every row names its payment (delivery 2) ──────────────────────────────
//
// A payment typed here has no bank line, so its id is its FIRST leg's id and
// that leg names itself; every later leg names it too, and every instalment
// leg names the instalment it paid (20261209090000). The anchor is made by
// one checked update right after its insert, before any other leg is written.
// Ported from Mintflow (ce1265f, a88c3c5, a4dc0b2). Every name and figure here
// is invented.
describe('every row names its payment', () => {
  const instalment = (id: string, no: number, over: Record<string, unknown> = {}) => ({
    id, credit_id: ANNUITY, installment_no: no, due_date: `${TODAY.slice(0, 7)}-${String(10 + no).padStart(2, '0')}`,
    principal_amount: 800, interest_amount: 200, total_amount: 1000,
    status: 'outstanding', paid_amount: 0, ...over,
  })
  const payInstalment = async (amount: string) => {
    await openNewCreditPayment(amount)
    await chooseCredit(ANNUITY)
    // The first outstanding instalment is ticked when the credit is chosen,
    // and only that one: what is left over flows into the next.
    await screen.findByText(/Rata #1/)
    await save()
  }
  /** Where a write sits in the order the dialog sent them. */
  const at = (pred: (w: any) => boolean) => db().writes.findIndex(pred)

  it('the first leg is the anchor and names itself; the interest leg names the anchor', async () => {
    db().rows.credit_installments = [instalment('inst-a', 1)]
    await payInstalment('1000')

    const legs = creditLegs()
    expect(legs).toHaveLength(2)
    const anchor = legs[0].id
    expect(legs.map((l: any) => l.pl_subcategory)).toEqual(['Otplata glavnice', 'Kamata na kredite'])

    // One checked update makes the anchor its own payment ...
    const linked = wrote('transactions', 'update').filter((w: any) => 'credit_payment_id' in w.payload)
    expect(linked).toHaveLength(1)
    expect(linked[0].payload).toEqual({ credit_payment_id: anchor })
    expect(linked[0].filters).toEqual([['id', anchor]])
    // ... right after its insert, before the interest leg is written.
    const anchorInsert = at((w: any) => w.op === 'insert' && w.rows?.[0]?.id === anchor)
    const anchorUpdate = at((w: any) => w.op === 'update' && w.table === 'transactions')
    const interestInsert = at((w: any) => w.op === 'insert' && w.rows?.[0]?.id === legs[1].id)
    expect(anchorInsert).toBeLessThan(anchorUpdate)
    expect(anchorUpdate).toBeLessThan(interestInsert)

    expect(legs[1].credit_payment_id).toBe(anchor)
    // Ruling T3b: no leg is written naming its instalment ...
    expect(legs.every((l: any) => !('credit_installment_id' in l))).toBe(true)
    // ... it is named last, after the instalment is marked, on exactly its legs.
    const link = at((w: any) => w.op === 'update' && w.table === 'transactions' && 'credit_installment_id' in w.payload)
    const marked = at((w: any) => w.op === 'update' && w.table === 'credit_installments')
    expect(marked).toBeGreaterThan(interestInsert)
    expect(link).toBeGreaterThan(marked)
    expect(db().writes[link]).toMatchObject({
      payload: { credit_installment_id: 'inst-a' }, filters: [['id', { in: [anchor, legs[1].id] }]],
    })
    // As the database now holds them.
    const stored = db().rows.transactions.filter((r: any) => r.pl_impact === true)
    expect(stored.map((r: any) => [r.credit_payment_id, r.credit_installment_id])).toEqual([[anchor, 'inst-a'], [anchor, 'inst-a']])
    expect(screen.getByText('Transakcija je proknjižena.')).toBeTruthy()
  })

  it('a leg that overflows into an instalment not ticked names that instalment and the anchor', async () => {
    db().rows.credit_installments = [instalment('inst-a', 1), instalment('inst-b', 2)]
    await payInstalment('2000')

    const legs = creditLegs()
    const anchor = legs[0].id
    expect(legs.slice(1).every((l: any) => l.credit_payment_id === anchor)).toBe(true)
    // Each instalment named on exactly its own legs, the overflow one too.
    const stored = (id: string) => db().rows.transactions.find((r: any) => r.id === id)
    expect(legs.map((l: any) => [stored(l.id).credit_installment_id, l.pl_subcategory])).toEqual([
      ['inst-a', 'Otplata glavnice'], ['inst-a', 'Kamata na kredite'],
      ['inst-b', 'Otplata glavnice'], ['inst-b', 'Kamata na kredite'],
    ])
    const links = wrote('transactions', 'update').filter((w: any) => 'credit_installment_id' in w.payload)
    expect(links.map((w: any) => [w.payload.credit_installment_id, w.filters[0][1].in])).toEqual([
      ['inst-a', [legs[0].id, legs[1].id]], ['inst-b', [legs[2].id, legs[3].id]],
    ])
    // One anchor for the whole payment, not one per instalment.
    expect(wrote('transactions', 'update').filter((w: any) => 'credit_payment_id' in w.payload)).toHaveLength(1)
  })

  it('an interest-only payment anchors on its interest leg', async () => {
    db().rows.credit_installments = [instalment('inst-a', 1, { paid_amount: 800 })]
    await payInstalment('200')

    const legs = creditLegs()
    expect(legs).toHaveLength(1)
    expect(legs[0].pl_subcategory).toBe('Kamata na kredite')
    expect(wrote('transactions', 'update')[0].payload).toEqual({ credit_payment_id: legs[0].id })
    expect(db().rows.transactions.find((r: any) => r.id === legs[0].id)).toMatchObject({
      credit_payment_id: legs[0].id, credit_installment_id: 'inst-a',
    })
  })

  it('an anchor update that lands but answers an error takes back only the leg', async () => {
    // A connection lost after the commit: the leg DOES name itself, but no
    // instalment link exists yet (ruling T3b) and no instalment was marked,
    // so taking it back touches nothing else. The fake cannot run the SQL
    // cascade; what is held here is what the dialog asks of the database.
    db().rows.credit_installments = [instalment('inst-a', 1, { paid_amount: 300 })]
    db().landThenFailUpdate.transactions = { message: 'connection reset' }
    await payInstalment('500')

    const legs = creditLegs()
    expect(legs).toHaveLength(1)
    expect(db().rpcs).toEqual([
      { fn: 'delete_transaction_cascade', args: { p_transaction_id: legs[0].id, p_deleted_by: null } },
    ])
    // No instalment write, no instalment link, and the earlier partial payment stands.
    expect(wrote('credit_installments', 'update')).toHaveLength(0)
    expect(wrote('transactions', 'update').filter((w: any) => 'credit_installment_id' in w.payload)).toHaveLength(0)
    expect(db().rows.credit_installments[0]).toMatchObject({ paid_amount: 300, status: 'outstanding' })
    expect(warning()).toContain('Kredit Primer: red glavnice nije mogao da se poveže sa svojim plaćanjem (connection reset), '
      + 'pa je povučen. Ništa nije proknjiženo.')
    expect(screen.queryByText('Transakcija je proknjižena.')).toBeNull()
  })

  it('a refused instalment link stops the payment, says so, and leaves the legs unlinked', async () => {
    db().rows.credit_installments = [instalment('inst-a', 1)]
    await openNewCreditPayment('1000')
    await chooseCredit(ANNUITY)
    await screen.findByText(/Rata #1/)
    // The anchor update goes through; the link is refused.
    db().failLinkUpdate = { message: 'veza odbijena' }
    await save()

    expect(warning()).toContain('Rata 1 je primila iznos ovog plaćanja, ali njene stavke plaćanja nisu mogle da se povežu '
      + 'sa njom (veza odbijena) — stavke plaćanja za nju su već proknjižene, pa kredit treba ručno proveriti.')
    const stored = db().rows.transactions.filter((r: any) => r.pl_impact === true)
    expect(stored).toHaveLength(2)
    expect(stored.every((r: any) => r.credit_installment_id === undefined)).toBe(true)
    expect(screen.queryByText('Transakcija je proknjižena.')).toBeNull()
  })

  it('a refused instalment link on a part payment does not say the instalment was marked paid', async () => {
    db().rows.credit_installments = [instalment('inst-a', 1)]
    await openNewCreditPayment('500')
    await chooseCredit(ANNUITY)
    await screen.findByText(/Rata #1/)
    db().failLinkUpdate = { message: 'veza odbijena' }
    await save()

    expect(warning()).toContain('Rata 1 je primila iznos ovog plaćanja, ali njene stavke plaćanja nisu mogle da se povežu sa njom (veza odbijena)')
    expect(warning()).not.toMatch(/označena kao plaćena/)
    // What the sentence says stands: the amount taken, the instalment still outstanding.
    expect(db().rows.credit_installments[0]).toMatchObject({ paid_amount: 500, status: 'outstanding' })
  })

  it('an instalment that cannot take the amount is said so, not as marked paid', async () => {
    db().rows.credit_installments = [instalment('inst-a', 1)]
    db().missUpdate.credit_installments = true
    await payInstalment('1000')

    expect(warning()).toContain('Rata 1 nije mogla da primi iznos ovog plaćanja — stavke plaćanja za nju su već '
      + 'proknjižene, pa kredit treba ručno proveriti.')
  })

  it('a refused anchor update stops the payment and says so', async () => {
    db().rows.credit_installments = [instalment('inst-a', 1)]
    db().failUpdate.transactions = { message: 'permission denied for table transactions' }
    await payInstalment('1000')

    // Nothing after the anchor: no interest leg, no instalment marked.
    expect(creditLegs()).toHaveLength(1)
    expect(wrote('credit_installments', 'update')).toHaveLength(0)
    // The anchor is taken back the way the fresh repayment takes its leg back.
    expect(db().rpcs).toEqual([
      { fn: 'delete_transaction_cascade', args: { p_transaction_id: creditLegs()[0].id, p_deleted_by: null } },
    ])
    expect(warning()).toContain('Kredit Primer: red glavnice nije mogao da se poveže sa svojim plaćanjem '
      + '(permission denied for table transactions), pa je povučen. Ništa nije proknjiženo.')
    expect(screen.queryByText('Transakcija je proknjižena.')).toBeNull()
  })

  it('a refused anchor that cannot be taken back says the row is still written', async () => {
    db().rows.credit_installments = [instalment('inst-a', 1)]
    db().failUpdate.transactions = { message: 'permission denied for table transactions' }
    db().failRpc.delete_transaction_cascade = { message: 'Samo administrator ili vlasnik može da obriše transakciju.' }
    await payInstalment('1000')

    expect(warning()).toMatch(/Red glavnice od .*800.* JE upisan, a nije mogao da se povuče: /)
    expect(warning()).toContain('Samo administrator ili vlasnik može da obriše transakciju.')
    expect(warning()).toContain('Obrišite ga u Glavnoj knjizi ili zamolite administratora da to uradi.')
    expect(wrote('credit_installments', 'update')).toHaveLength(0)
    // The leg stands: a second press would be a second leg.
    expect((screen.getByText('Transakcija je sačuvana') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a principal repayment typed in fresh: its leg names itself before the movement is written', async () => {
    await openNewCreditPayment('1500000')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await save()

    const [leg] = creditLegs()
    expect(leg.credit_installment_id ?? null).toBeNull()
    const order = db().writes
      .filter((w: any) => w.table === 'transactions' || w.table === 'credit_movements')
      .map((w: any) => `${w.table}:${w.op}`)
    expect(order).toEqual(['transactions:insert', 'transactions:update', 'credit_movements:insert'])
    expect(wrote('transactions', 'update')[0]).toMatchObject({
      payload: { credit_payment_id: leg.id }, filters: [['id', leg.id]],
    })
    expect(screen.getByText('Transakcija je proknjižena.')).toBeTruthy()
  })

  it('a refused anchor on a fresh repayment records no movement and takes the leg back', async () => {
    db().failUpdate.transactions = { message: 'connection reset' }
    await openNewCreditPayment('1500000')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await save()

    expect(movements()).toHaveLength(0)
    expect(db().rpcs.filter((r: any) => r.fn === 'delete_transaction_cascade')).toHaveLength(1)
    expect(warning()).toContain('Linija Primer: red glavnice nije mogao da se poveže sa svojim plaćanjem (connection reset)')
    expect(screen.queryByText('Transakcija je proknjižena.')).toBeNull()
  })

  it('the leg of a posted row corrected into a repayment names that row', async () => {
    await correctIntoARepayment()
    const [leg] = creditLegs()
    expect(leg.credit_payment_id).toBe(POSTED_ID)
    expect(leg.credit_installment_id ?? null).toBeNull()
  })
})
