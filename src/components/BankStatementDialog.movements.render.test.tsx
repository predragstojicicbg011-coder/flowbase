import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import BankStatementDialog from './BankStatementDialog'

/**
 * ─── A statement line that moves a revolving line's balance ─────────────────
 *
 * Ported from Mintflow's twin (a486e4a, ac263ba, 9220c79, 02794ee, d89a6d2,
 * 3901898), every expected sentence in Serbian.
 *
 * A repayment of a revolving line's principal, posted from a statement, used
 * to be written as a bank line that touched nothing: the whole credit block sat
 * behind "an instalment is selected", and a facility has no scheduled principal
 * row to tick. Held here:
 *
 *   1. A revolving line can be paid its PRINCIPAL from a statement, which
 *      writes one `repay` movement and one expense leg on the principal
 *      heading, in the LINE's currency.
 *   2. An inflow on the loan stream can be marked a DRAWDOWN ("Povlačenje sa
 *      revolving linije"), which writes a `draw` movement BESIDE the revenue
 *      row and never instead of it.
 *   3. The silent no-op is REFUSED BY NAME, before anything is written.
 *   4. Every movement of the statement is weighed before the first write —
 *      balance, dates and the line's limit — and a refusal writes nothing.
 *
 * Driven through the real dialog over a mocked database: what matters is what
 * reaches it. Every name and figure is invented.
 */

jest.mock('../supabase', () => {
  const db: any = {
    rows: {} as Record<string, any[]>,
    /** Every write the dialog sent, in order, with the filters it narrowed by. */
    writes: [] as any[],
    /** `{ table: (row) => error | undefined }` — an insert the database refuses. */
    failInsert: {} as Record<string, ((row: any) => { message: string; code?: string } | undefined) | undefined>,
    rpcs: [] as { fn: string; args: any }[],
    /** `{ table: error }` — every read of that table fails. */
    failSelect: {} as Record<string, { message: string } | undefined>,
    seq: 0,
  }

  const make = (table: string) => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false, range: null }
    const matches = (r: any) => st.filters.every((f: [string, any]) =>
      (f[1] && typeof f[1] === 'object' && Array.isArray(f[1].in) ? f[1].in.includes(r[f[0]]) : r[f[0]] === f[1]))

    const settle = () => {
      if (st.op === 'insert') {
        const list = Array.isArray(st.payload) ? st.payload : [st.payload]
        const made = list.map((p: any) => ({ id: `${table}-${++db.seq}`, ...p }))
        const fail = db.failInsert[table] && made.map((m: any) => db.failInsert[table](m)).find(Boolean)
        db.writes.push({ table, op: 'insert', rows: made, filters: st.filters, failed: !!fail })
        if (fail) return { data: null, error: fail }
        db.rows[table] = [...(db.rows[table] || []), ...made]
        return { data: st.single ? made[0] : made, error: null }
      }
      if (st.op === 'update') {
        db.writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        db.rows[table] = (db.rows[table] || []).map((r: any) => (matches(r) ? { ...r, ...st.payload } : r))
        // The rows it matched, as they now are: a write that matched none is
        // an error to `creditPosting`, so a mock answering `null` would read
        // every instalment update as refused.
        return { data: db.rows[table].filter(matches), error: null }
      }
      if (st.op === 'delete') {
        db.writes.push({ table, op: 'delete', filters: st.filters })
        db.rows[table] = (db.rows[table] || []).filter((r: any) => !matches(r))
        return { data: null, error: null }
      }
      if (db.failSelect[table]) return { data: null, error: db.failSelect[table] }
      let rows = (db.rows[table] || []).filter(matches)
      if (st.single) return { data: rows[0] ?? null, error: rows[0] ? null : { message: 'nema reda' } }
      // `range` has to shorten the page or `fetchAllPages` never stops asking.
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1)
      return { data: rows, count: rows.length, error: null }
    }

    const c: any = {}
    c.select = () => c
    c.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return c }
    c.update = (payload: any) => { st.op = 'update'; st.payload = payload; return c }
    c.delete = () => { st.op = 'delete'; return c }
    c.eq = (col: string, v: any) => { st.filters.push([col, v]); return c }
    // `.in()` narrows an update (the instalment link names its legs by id);
    // on a read it narrows nothing, as before.
    c.in = (col: string, v: any[]) => { if (st.op === 'update') st.filters.push([col, { in: v }]); return c }
    c.single = () => { st.single = true; return Promise.resolve(settle()) }
    c.maybeSingle = () => { st.single = true; return Promise.resolve(settle()) }
    c.range = (from: number, to: number) => { st.range = [from, to]; return c }
    ;['order', 'neq', 'gt', 'gte', 'lt', 'lte', 'is', 'not', 'or', 'filter', 'limit', 'ilike']
      .forEach(m => { c[m] = () => c })
    c.then = (ok: any, bad: any) => Promise.resolve(settle()).then(ok, bad)
    return c
  }

  return {
    supabase: {
      from: make,
      rpc: async (fn: string, args: any) => { db.rpcs.push({ fn, args }); return { data: null, error: null } },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
    __db: db,
  }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = { companies: [{ id: 'co', name: 'Izmišljena Firma doo' }], defaultCompany: { id: 'co', name: 'Izmišljena Firma doo' }, showPicker: false, loading: false }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => {
  const { TEST_SYSTEM_CATEGORIES } = jest.requireActual('../services/systemCategories.fixture')
  return { useSystemCategories: () => ({ map: TEST_SYSTEM_CATEGORIES, loading: false }) }
})
// 1 EUR = 117,20 RSD on every date.
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [] }))
jest.mock('../services/quickFillStore', () => ({
  ...jest.requireActual('../services/quickFillStore'),
  fetchScripts: async () => [],
}))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)

const db = () => (jest.requireMock('../supabase') as any).__db

// ── The fixtures ──────────────────────────────────────────────────────────

/**
 * Dates relative to the clock, because the rules under test are bounded by
 * it: a movement after today, after maturity or before the line was drawn is
 * refused, and fixed dates would start failing on a day nobody is watching.
 */
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
const sr = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`

const TODAY = day(0)
const DRAWN_ON = day(-370)
const BEFORE_DRAWN = day(-371)
const MATURES = day(540)
const LINE = 'cr-linija'
const ANNUITY = 'cr-anuitet'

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

const openingDraw = { id: 'mv-open', credit_id: LINE, moved_on: DRAWN_ON, kind: 'draw', amount: '6400000.00' }

const interestInstalment = (over: Record<string, unknown> = {}) => ({
  id: 'inst-1', credit_id: LINE, installment_no: 1, due_date: `${TODAY.slice(0, 7)}-28`,
  principal_amount: 0, interest_amount: 41250.5, total_amount: 41250.5,
  status: 'outstanding', paid_amount: null, ...over,
})

beforeAll(() => {
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
})

beforeEach(() => {
  const d = db()
  d.seq = 0
  d.writes.length = 0
  d.rpcs.length = 0
  d.failInsert = {}
  d.failSelect = {}
  d.rows = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    partners: [], partner_accounts: [], pl_categories: [], pl_subcategories: [], departments: [],
    v_invoice_status: [], transactions: [], passthrough: [], invoices: [], invoice_transaction_links: [],
    pl_splits: [], import_logs: [], feature_flags: [], closed_periods: [], company_bank_accounts: [],
    credits: [revolving(), annuity()],
    credit_movements: [openingDraw],
    credit_rate_resets: [{ credit_id: LINE, effective_from: DRAWN_ON, reference_rate: '4.10' }],
    credit_installments: [],
  }
})

afterEach(cleanup)

// ── Driving the dialog ────────────────────────────────────────────────────

const cell = (placeholder: string, index = 0) =>
  screen.getAllByPlaceholderText(placeholder)[index] as HTMLInputElement
const header = (index = 0) => cell('Opis', index).parentElement as HTMLElement

const openDialog = async () => {
  render(<BankStatementDialog onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Izmišljena Banka RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
}

/** Fill row `index` and open its classification panel. */
const fillRow = ({ out = '', inn = '', currency = 'RSD', date = TODAY, index = 0 } = {}) => {
  fireEvent.change(header(index).querySelector('input[type="date"]')!, { target: { value: date } })
  fireEvent.change(cell('Opis', index), { target: { value: 'Naplata glavnice kredita' } })
  if (out) fireEvent.change(cell('Isplata', index), { target: { value: out } })
  if (inn) fireEvent.change(cell('Uplata', index), { target: { value: inn } })
  if (currency !== 'RSD') {
    const ccy = Array.from(header(index).querySelectorAll('select'))
      .find(s => Array.from(s.options).some(o => o.value === 'EUR')) as HTMLSelectElement
    fireEvent.change(ccy, { target: { value: currency } })
  }
  fireEvent.click(header(index))
}

const chooseType = (label: string) => fireEvent.click(screen.getByText(label))

/** The credit picker of the instalment selector. */
const creditSelect = () => Array.from(document.querySelectorAll('select'))
  .find(s => Array.from(s.options).some(o => o.textContent === 'Izaberite kredit…')) as HTMLSelectElement

const chooseCredit = async (id: string) => {
  await waitFor(() => expect(Array.from(creditSelect().options).some(o => o.value === id)).toBe(true))
  fireEvent.change(creditSelect(), { target: { value: id } })
  await waitFor(() => expect(creditSelect().value).toBe(id))
}

/** The `<select>` under a classification section's heading. */
const sectionSelect = (title: string) =>
  (screen.getByText(title).nextElementSibling as HTMLElement).querySelector('select') as HTMLSelectElement

const warning = () => {
  const box = Array.from(document.querySelectorAll('div'))
    .find(d => (d.textContent || '').startsWith('⚠️ '))
  return box ? (box.textContent || '').replace('⚠️ ', '') : ''
}
/** What the finished screen says and keeps open. */
const heldText = () => Array.from(document.querySelectorAll('[role="alert"]')).map(e => e.textContent || '').join(' ')

/** Press Proknjiži and wait for the dialog to say what happened, either way. */
const post = async () => {
  fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
  await waitFor(() =>
    expect(Boolean(screen.queryByText('Izvod je proknjižen.')) || warning() !== '').toBe(true))
}

const wrote = (table: string, op = 'insert') =>
  db().writes.filter((w: any) => w.table === table && w.op === op && !w.failed)
const movements = () => wrote('credit_movements').flatMap((w: any) => w.rows)
const txRows = () => wrote('transactions').flatMap((w: any) => w.rows)
const creditLegs = () => txRows().filter((r: any) => r.type === 'credit_payment' && r.pl_impact === true)
const bankLineOf = () => txRows().find((r: any) => r.type === 'credit_payment' && r.pl_impact !== true)

// ── The question the dialog asks ──────────────────────────────────────────

describe('what a revolving line may be paid', () => {
  it('offers principal or an interest instalment on a revolving line', async () => {
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    expect(screen.getByText('Povraćaj glavnice')).toBeTruthy()
    expect(screen.getByText('Rata kamate')).toBeTruthy()
  })

  it('offers neither on an annuity, which has no principal outside its schedule', async () => {
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(ANNUITY)
    expect(screen.queryByText('Povraćaj glavnice')).toBeNull()
    expect(screen.queryByText('Rata kamate')).toBeNull()
  })

  it('forgets the answer on the way back to the same revolving line', async () => {
    // Arm a principal repayment, go to another credit to look at it, come
    // back, post. Without the reset a `repay` for the whole bank line would
    // land on a line nobody said was repaid.
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    expect(screen.getByText(/Izaberite liniju kojoj se vraća glavnica/)).toBeTruthy()

    await chooseCredit(ANNUITY)
    await chooseCredit(LINE)
    expect(screen.getByText(/Izaberite kredit i rate koje se plaćaju/)).toBeTruthy()
    expect(screen.queryByText(/Izaberite liniju kojoj se vraća glavnica/)).toBeNull()

    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await waitFor(() => expect(warning()).toContain('ništa na njemu ne plaća'))
    expect(movements()).toHaveLength(0)
    expect(wrote('transactions')).toHaveLength(0)
  })

  it('stops saying every instalment is paid once principal is chosen', async () => {
    // A line whose schedule was never generated: before the choice the
    // sentence is true; on the principal path it would be about instalments
    // that are the interest, on the screen that is paying the principal.
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    expect(await screen.findByText(/Sve rate su već plaćene/)).toBeTruthy()

    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    expect(screen.queryByText(/Sve rate su već plaćene/)).toBeNull()
    expect(screen.getByText(/Izaberite liniju kojoj se vraća glavnica/)).toBeTruthy()
  })

  it('selects no instalment for a principal repayment, and asks for none', async () => {
    db().rows.credit_installments = [interestInstalment()]
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    await screen.findByText(/Rata #1/)

    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    expect(screen.queryByText(/Rata #1/)).toBeNull()
    expect(screen.getByText(/Ceo iznos stavke skida se sa duga linije Linija Primer/)).toBeTruthy()
  })
})

// ── The principal repayment ───────────────────────────────────────────────

/** Fill, classify as a principal repayment on the revolving line, and post. */
const postPrincipal = async (opts: { out?: string; currency?: string; date?: string } = {}) => {
  await openDialog()
  fillRow({ out: opts.out ?? '4000000', currency: opts.currency, date: opts.date })
  chooseType('Otplata kredita')
  await chooseCredit(LINE)
  fireEvent.click(screen.getByText('Povraćaj glavnice'))
  await post()
}

describe('a principal repayment from a statement', () => {
  it('writes a repay movement for the whole bank line', async () => {
    await postPrincipal()
    expect(warning()).toBe('')
    expect(movements()).toHaveLength(1)
    expect(movements()[0]).toMatchObject({ credit_id: LINE, kind: 'repay', amount: 4000000, moved_on: TODAY })
  })

  it('links the movement to the bank line it came from', async () => {
    await postPrincipal()
    expect(movements()[0].transaction_id).toBe(bankLineOf().id)
  })

  it('writes the principal leg beside it, on the principal heading, one-time', async () => {
    await postPrincipal()
    expect(creditLegs()).toHaveLength(1)
    expect(creditLegs()[0]).toMatchObject({
      pl_category: 'Krediti', pl_subcategory: 'Otplata glavnice', department: 'Krediti',
      tx_subtype: 'expense', currency: 'RSD', amount: 4000000, amount_rsd: 4000000,
      // A revolving line is repaid when the owner decides to; `recurring`
      // would put the figure into every following month of the cash forecast.
      cf_type: 'one_time', cf_frequency: null,
    })
    expect(creditLegs()[0].import_batch_id).toBe(bankLineOf().import_batch_id)
  })

  it('names no instalment in the note, because a facility has none', async () => {
    await postPrincipal()
    expect(creditLegs()[0].note).toContain('Glavnica — Linija Primer (4.000.000,00 RSD)')
    expect(creditLegs()[0].note).not.toMatch(/#/)
  })

  it('moves a dinar line by dinars when the bank line is in euros', async () => {
    // 10.000 EUR at 117,20 is 1.172.000 RSD. The line is held in dinars, so
    // that — and never 10.000 — is what comes off its balance and what the
    // leg books (Review Focus 2).
    await postPrincipal({ out: '10000', currency: 'EUR' })
    expect(warning()).toBe('')
    expect(movements()[0].amount).toBe(1172000)
    expect(creditLegs()[0]).toMatchObject({ currency: 'RSD', amount: 1172000, amount_rsd: 1172000, amount_eur: 10000 })
    // The bank line itself stays in euros.
    expect(bankLineOf()).toMatchObject({ currency: 'EUR', amount: 10000 })
  })

  it('moves a euro line by euros when the bank line is in dinars', async () => {
    db().rows.credits = [revolving({ currency: 'EUR', principal_amount: 50000 }), annuity()]
    db().rows.credit_movements = [{ ...openingDraw, amount: '50000.00' }]
    await postPrincipal({ out: '1172000' })
    expect(warning()).toBe('')
    expect(movements()[0].amount).toBe(10000)
    expect(creditLegs()[0]).toMatchObject({ currency: 'EUR', amount: 10000 })
  })

  it('refuses a line in a currency the books cannot price, and writes nothing', async () => {
    db().rows.credits = [revolving({ currency: 'GBP' }), annuity()]
    await postPrincipal()
    expect(warning()).toContain('Stavka 1')
    expect(warning()).toContain('GBP')
    expect(warning()).toContain('Ništa nije sačuvano')
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('refuses a repayment typed as money coming in', async () => {
    await openDialog()
    fillRow({ inn: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await post()
    expect(warning()).toContain('povraćaj glavnice je isplata')
    expect(wrote('transactions')).toHaveLength(0)
  })

  it('leaves a revolving line open when it is repaid to nothing', async () => {
    // No benchmark, so no schedule is written and the line really does end
    // with nothing outstanding — the only state in which the old "no
    // outstanding instalment, so close it" would have fired.
    db().rows.credit_rate_resets = []
    await postPrincipal({ out: '6400000' })
    expect(movements()).toHaveLength(1)
    expect(wrote('credits', 'update')).toEqual([])
  })
})

// ── The silent no-op ──────────────────────────────────────────────────────

describe('a credit payment that pays nothing', () => {
  const postNothing = async (creditId: string) => {
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(creditId)
    await post()
  }

  it('is refused by name on a revolving line, before anything is written', async () => {
    await postNothing(LINE)
    expect(warning()).toBe(
      'Stavka 1 navodi kredit Linija Primer i ništa na njemu ne plaća: nije izabrana nijedna rata '
      + 'i nije označena kao povraćaj glavnice. Ništa nije sačuvano.')
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('is refused on an annuity too, where there is no principal option at all', async () => {
    await postNothing(ANNUITY)
    expect(warning()).toContain('Kredit Primer')
    expect(warning()).not.toContain('povraćaj glavnice')
    expect(wrote('transactions')).toHaveLength(0)
  })

  it('posts a credit payment that names no credit at all, as it always did', async () => {
    await openDialog()
    fillRow({ out: '1000' })
    chooseType('Otplata kredita')
    await post()
    expect(warning()).toBe('')
    expect(wrote('transactions')).toHaveLength(1)
  })
})

// ── A movement the ledger will not take ───────────────────────────────────

describe('a movement the ledger will not take', () => {
  it('puts the refusal on screen when the repayment is larger than the balance', async () => {
    await postPrincipal({ out: '9000000' })
    expect(warning()).toBe(
      `Stavka 1, Linija Primer: Povraćaj glavnice od 9.000.000,00 RSD veći je od 6.400.000,00 RSD, `
      + `koliko linija duguje na dan ${sr(TODAY)}. Ništa nije sačuvano.`)
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
    expect(wrote('import_logs')).toHaveLength(0)
  })

  it('refuses a line that owes a principal with no movement behind it, before anything is written', async () => {
    // Final review I2 / Ruling R14: the mirror would set the column to this
    // repayment's net and the principal would vanish without a word.
    db().rows.credits = [revolving({ name: 'Okvirna Sever' }), annuity()]
    db().rows.credit_movements = []
    await postPrincipal({ out: '100000' })
    expect(warning()).toBe(
      'Stavka 1: Linija Okvirna Sever ima glavnicu od 6.400.000,00 RSD, a nijedno kretanje. '
      + 'Otvorite je u Kreditima i sačuvajte, pa će početno povlačenje biti upisano. Ništa nije sačuvano.')
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
    expect(wrote('import_logs')).toHaveLength(0)
  })

  it('refuses a drawdown on such a line too', async () => {
    db().rows.credits = [revolving({ name: 'Okvirna Sever' }), annuity()]
    db().rows.credit_movements = []
    await openDialog()
    fillRow({ inn: '200' })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await screen.findByText('Povlačenje sa revolving linije')
    fireEvent.change(sectionSelect('Povlačenje sa revolving linije'), { target: { value: LINE } })
    await post()
    expect(warning()).toContain('Linija Okvirna Sever ima glavnicu od 6.400.000,00 RSD, a nijedno kretanje.')
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('names the line whose movements could not be read, and the reason', async () => {
    await openDialog()
    fillRow({ out: '100000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    db().failSelect.credit_movements = { message: 'veza je prekinuta' }
    await post()
    expect(warning()).toBe(
      'Kretanja linije Linija Primer nisu mogla da se pročitaju, pa ništa nije sačuvano: veza je prekinuta.')
    expect(wrote('transactions')).toHaveLength(0)
  })

  it('refuses a repayment dated before the line was drawn, by name', async () => {
    await postPrincipal({ out: '100000', date: BEFORE_DRAWN })
    expect(warning()).toContain(`je pre dana kad je linija povučena (${sr(DRAWN_ON)})`)
    expect(wrote('transactions')).toHaveLength(0)
  })

  it('weighs a second repayment against the first one in the same statement', async () => {
    // Each fits under 6.400.000 alone; together they do not.
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    fireEvent.click(screen.getByText('✓ Gotovo'))

    fillRow({ out: '4000000', index: 1 })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    await post()

    expect(warning()).toContain('Stavka 2, Linija Primer:')
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('weighs the rows in date order, not in the order they were typed', async () => {
    // Typed: a repayment dated today, then the drawdown that funds it dated
    // yesterday. In the grid's order the repayment does not fit; as the money
    // moved, it does.
    db().rows.credit_movements = [{ ...openingDraw, amount: '1000000.00' }]
    db().rows.credit_rate_resets = []
    await openDialog()
    fillRow({ out: '2500000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    fireEvent.click(screen.getByText('✓ Gotovo'))

    fillRow({ inn: '2000000', index: 1, date: day(-1) })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await screen.findByText('Povlačenje sa revolving linije')
    fireEvent.change(sectionSelect('Povlačenje sa revolving linije'), { target: { value: LINE } })
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await waitFor(() => expect(screen.queryByText('Izvod je proknjižen.')).toBeTruthy())

    expect(movements().map((m: any) => m.kind).sort()).toEqual(['draw', 'repay'])
  })
})

// ── A drawdown, recorded beside the revenue row ───────────────────────────

const markDrawdown = async (inn = '2000000') => {
  await openDialog()
  fillRow({ inn })
  fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
  fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
  await screen.findByText('Povlačenje sa revolving linije')
  fireEvent.change(sectionSelect('Povlačenje sa revolving linije'), { target: { value: LINE } })
}

describe('a drawdown marked on an inflow', () => {
  it('writes a draw movement beside the revenue row', async () => {
    await markDrawdown()
    await post()
    expect(warning()).toBe('')
    expect(movements()).toHaveLength(1)
    expect(movements()[0]).toMatchObject({ credit_id: LINE, kind: 'draw', amount: 2000000, moved_on: TODAY })
    expect(movements()[0].transaction_id).toBe(txRows()[0].id)
  })

  it('says how many instalments it wrote, on the screen that closes by itself', async () => {
    await markDrawdown()
    await post()
    expect(document.body.textContent).toMatch(/Linija Primer: u plan otplate kamate, od ovog kretanja nadalje, upisano je \d+ rat/)
    expect(document.body.textContent).toContain('Budžet i prognoza i Novčani tok')
    // A count asks nothing: no held sentence, no Zatvori button.
    expect(heldText()).toBe('')
    expect(screen.queryByText('Zatvori')).toBeNull()
  })

  it('leaves the revenue row exactly as it is without the drawdown', async () => {
    await markDrawdown()
    await post()
    const withDraw = txRows()
    cleanup()
    db().writes.length = 0
    db().rows.credit_movements = [openingDraw]

    await openDialog()
    fillRow({ inn: '2000000' })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await post()
    const without = txRows()

    expect(withDraw).toHaveLength(1)
    expect(without).toHaveLength(1)
    const strip = (r: any) => ({ ...r, id: undefined, import_hash: undefined, import_batch_id: undefined })
    expect(strip(withDraw[0])).toEqual(strip(without[0]))
    expect(withDraw[0]).toMatchObject({ revenue_stream: 'Krediti', tx_subtype: 'revenue' })
    expect(movements()).toHaveLength(0)
  })

  it('asks only on the loan stream, and forgets the answer off it', async () => {
    await markDrawdown()
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Zakup' } })
    expect(screen.queryByText('Povlačenje sa revolving linije')).toBeNull()
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    expect(sectionSelect('Povlačenje sa revolving linije').value).toBe('')
  })

  it('offers no annuity, because only a facility is drawn', async () => {
    await markDrawdown()
    const options = Array.from(sectionSelect('Povlačenje sa revolving linije').options).map(o => o.textContent || '')
    expect(options.join('|')).not.toContain('Kredit Primer')
    expect(options.join('|')).toContain('Linija Primer — Banka Primer')
  })

  it('converts a euro inflow into the dinar line’s money', async () => {
    await openDialog()
    fillRow({ inn: '5000', currency: 'EUR' })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await screen.findByText('Povlačenje sa revolving linije')
    fireEvent.change(sectionSelect('Povlačenje sa revolving linije'), { target: { value: LINE } })
    await post()
    expect(warning()).toBe('')
    expect(movements()[0]).toMatchObject({ kind: 'draw', amount: 586000 })
    expect(txRows()[0]).toMatchObject({ currency: 'EUR', amount: 5000 })
  })
})

describe('the line list says what is available', () => {
  it('names what is left of a limit on the row’s date, and bez limita for a line without one', async () => {
    db().rows.credits = [
      revolving({ credit_limit: '8000000.00' }),
      revolving({ id: 'cr-druga', name: 'Linija Druga', bank: 'Banka Druga', credit_limit: null }),
      annuity(),
    ]
    await openDialog()
    fillRow({ inn: '2000000' })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await screen.findByText('Povlačenje sa revolving linije')
    await waitFor(() => {
      const options = Array.from(sectionSelect('Povlačenje sa revolving linije').options).map(o => o.textContent || '')
      expect(options).toContain('Linija Primer — Banka Primer · raspoloživo 1.600.000,00 RSD')
      expect(options).toContain('Linija Druga — Banka Druga · bez limita')
    })
  })
})

describe('a drawdown over the line’s limit', () => {
  it('posts nothing when a later line of the statement would draw past the limit', async () => {
    // The line may owe 1.000 and owes 900. Line 1 is an ordinary payment;
    // line 2 draws 200. Weighed only at write time, line 1 and line 2's
    // revenue row would be in before the draw was refused.
    db().rows.credits = [revolving({ credit_limit: '1000.00' })]
    db().rows.credit_movements = [{ ...openingDraw, amount: '900.00' }]
    await openDialog()
    fillRow({ out: '100' })
    fireEvent.click(screen.getByText('✓ Gotovo'))

    fillRow({ inn: '200', index: 1 })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await screen.findByText('Povlačenje sa revolving linije')
    fireEvent.change(sectionSelect('Povlačenje sa revolving linije'), { target: { value: LINE } })
    await post()

    expect(warning()).toBe(
      `Stavka 2, Linija Primer: Povlačenje od 200,00 RSD dovelo bi liniju Linija Primer na 1.100,00 RSD `
      + `na dan ${sr(TODAY)}, preko limita od 1.000,00 RSD (raspoloživo: 100,00 RSD). Ništa nije sačuvano.`)
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })

  it('prints a euro line’s limit refusal in euros, whatever the bank line’s currency', async () => {
    // 23.440 dinars at 117,20 is 200 euros: the line is weighed, and the
    // refusal printed, in its own money.
    db().rows.credits = [revolving({ currency: 'EUR', credit_limit: '1000.00' })]
    db().rows.credit_movements = [{ ...openingDraw, amount: '900.00' }]
    await openDialog()
    fillRow({ inn: '23440' })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await screen.findByText('Povlačenje sa revolving linije')
    fireEvent.change(sectionSelect('Povlačenje sa revolving linije'), { target: { value: LINE } })
    await post()

    expect(warning()).toBe(
      `Stavka 1, Linija Primer: Povlačenje od 200,00 EUR dovelo bi liniju Linija Primer na 1.100,00 EUR `
      + `na dan ${sr(TODAY)}, preko limita od 1.000,00 EUR (raspoloživo: 100,00 EUR). Ništa nije sačuvano.`)
    expect(wrote('transactions')).toHaveLength(0)
    expect(movements()).toHaveLength(0)
  })
})

// ── The instalment path, unchanged, through the one close rule ────────────

describe('an ordinary interest instalment', () => {
  const payIt = async (creditId: string, out: string) => {
    await openDialog()
    fillRow({ out })
    chooseType('Otplata kredita')
    await chooseCredit(creditId)
    await screen.findByText(/Rata #1/)
    fireEvent.click(screen.getByText(/Rata #1/))
    await post()
  }

  it('posts exactly as before, and is a plain success', async () => {
    db().rows.credit_installments = [interestInstalment()]
    await payIt(LINE, '41250.5')
    expect(creditLegs()).toHaveLength(1)
    expect(creditLegs()[0]).toMatchObject({
      pl_subcategory: 'Kamata na kredite', currency: 'RSD', amount: 41250.5, cf_type: 'recurring',
    })
    expect(creditLegs()[0].note).toContain('#1')
    expect(movements()).toHaveLength(0)
    expect(heldText()).toBe('')
    expect(screen.getByText('Izvod je proknjižen.')).toBeTruthy()
  })

  it('pays a revolving line’s last instalment and leaves the line open', async () => {
    db().rows.credit_installments = [interestInstalment()]
    await payIt(LINE, '41250.5')
    expect(db().rows.credit_installments.every((i: any) => i.status === 'paid')).toBe(true)
    expect(wrote('credits', 'update')).toEqual([])
  })

  it('still closes an annuity whose last instalment this paid', async () => {
    db().rows.credit_installments = [{
      ...interestInstalment(), id: 'inst-a', credit_id: ANNUITY, principal_amount: 1000, interest_amount: 0, total_amount: 1000,
    }]
    await payIt(ANNUITY, '1000')
    const closed = wrote('credits', 'update')
    expect(closed).toHaveLength(1)
    expect(closed[0].payload.status).toBe('closed')
    expect(closed[0].filters).toEqual([['id', ANNUITY]])
  })
})

describe('a credit payment whose instalments were already settled', () => {
  it('posts the bank line, writes no leg, and says so instead of a green tick', async () => {
    // The outstanding list is read once, when the credit is picked; one paid
    // in another tab since is still tickable and pays nothing.
    db().rows.credit_installments = [interestInstalment({ paid_amount: 41250.5 })]
    await openDialog()
    fillRow({ out: '41250.5' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    await screen.findByText(/Rata #1/)
    fireEvent.click(screen.getByText(/Rata #1/))
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await screen.findByText('Zatvori')

    expect(wrote('transactions')).toHaveLength(1)
    expect(creditLegs()).toHaveLength(0)
    expect(wrote('credit_installments', 'update')).toHaveLength(0)
    expect(heldText()).toContain('Stavka 1 (Linija Primer): stavka izvoda je proknjižena, a na kreditu se NIŠTA nije promenilo')
    expect(heldText()).toContain('Krediti')
    expect(heldText()).toContain('Glavne knjige')
  })
})

// ── What a recorded movement left behind ──────────────────────────────────

describe('what the schedule did, said out loud', () => {
  it('keeps the finished screen open when the line cannot be priced', async () => {
    db().rows.credit_rate_resets = []
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await screen.findByText('Zatvori')

    expect(movements()).toHaveLength(1)
    expect(screen.getByText('Izvod je proknjižen.')).toBeTruthy()
    expect(heldText()).toContain('Linija Primer: kretanje je upisano, ali plan otplate kamate nije mogao da se prepiše')
    expect(heldText()).toContain('stranici Krediti')
    // The grid and its Proknjiži button are gone: nothing can be posted twice.
    expect(screen.queryByText(/^Proknjiži/)).toBeNull()
  })

  it('names a month whose interest kept its figure, and still says the count', async () => {
    db().rows.credit_installments = [interestInstalment({ id: 'inst-part', paid_amount: 100 })]
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await screen.findByText('Zatvori')

    expect(heldText()).toContain(`za ${TODAY.slice(5, 7)}.${TODAY.slice(0, 4)} ostaje kamata od pre ovog kretanja`)
    expect(heldText()).toContain('delimično plaćena rata')
    expect(document.body.textContent).toMatch(/upisano je \d+ rat/)
    // The row carrying money was not deleted along with the forecast.
    expect(db().rows.credit_installments.some((i: any) => i.id === 'inst-part')).toBe(true)
  })

  it('books the leg and keeps the statement when the movement landed and the schedule did not', async () => {
    // The movement IS stored: the money moved, and the leg beside it is
    // booked too. Stopping would take the bank line back and leave "do not
    // enter it again" false.
    db().failInsert.credit_installments = () => ({ message: 'deadlock detected' })
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await screen.findByText('Zatvori')

    expect(movements()).toHaveLength(1)
    expect(creditLegs()).toHaveLength(1)
    expect(heldText()).toContain('Kretanje JE upisano — ne unosite ga ponovo')
    expect(heldText()).toContain('deadlock detected')
    expect(db().rpcs.filter((r: any) => r.fn === 'delete_statement_cascade')).toHaveLength(0)
  })

  it('says the principal row was NOT written when its insert fails, and holds the screen', async () => {
    // Final review m1: the leg insert went unchecked here, and the finished
    // screen said nothing while the P&L had no principal row.
    db().failInsert.transactions = (r: any) => (r.pl_impact === true ? { message: 'veza je prekinuta' } : undefined)
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await screen.findByText('Zatvori')

    expect(movements()).toHaveLength(1)
    expect(creditLegs()).toHaveLength(0)
    expect(heldText()).toContain(
      'Stavka 1, Linija Primer: kretanje JE upisano, ali red glavnice od 4.000.000,00 RSD NIJE upisan '
      + '(veza je prekinuta). Ne upisujte povraćaj ponovo. '
      + 'Unesite red glavnice ručno u Glavnoj knjizi, inače P&L neće prikazati ovu otplatu.')
    expect(db().rpcs.filter((r: any) => r.fn === 'delete_statement_cascade')).toHaveLength(0)
  })

  it('says the schedule must be made again when a later movement stops the post', async () => {
    // Yesterday's repayment is recorded and rewrites the schedule; today's
    // drawdown is refused by the database. The post is taken back, the
    // recorded movement with it — but the schedule is priced in the
    // application and is not.
    db().failInsert.credit_movements = (m: any) => (m.kind === 'draw' ? { message: 'odbijeno u bazi' } : undefined)
    await openDialog()
    fillRow({ out: '4000000', date: day(-1) })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    fireEvent.click(screen.getByText('✓ Gotovo'))
    fillRow({ inn: '200', index: 1 })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await screen.findByText('Povlačenje sa revolving linije')
    fireEvent.change(sectionSelect('Povlačenje sa revolving linije'), { target: { value: LINE } })
    await post()

    expect(movements()).toHaveLength(1)
    expect(movements()[0].kind).toBe('repay')
    expect(db().rpcs.filter((r: any) => r.fn === 'delete_statement_cascade')).toHaveLength(1)
    expect(warning()).toContain('Knjiženje je prekinuto: Stavka 2, Linija Primer: Upis kretanja nije uspeo: odbijeno u bazi')
    expect(warning()).toContain('Kretanje na liniji Linija Primer uklonjeno je sa ostatkom izvoda, ali plan otplate kamate je već bio prepisan sa njim')
  })

  it('records the movements in the order the money moved, after every bank line', async () => {
    db().rows.credit_movements = [{ ...openingDraw, amount: '1000000.00' }]
    db().rows.credit_rate_resets = []
    await openDialog()
    fillRow({ out: '2500000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    fireEvent.click(screen.getByText('✓ Gotovo'))
    fillRow({ inn: '2000000', index: 1, date: day(-1) })
    fireEvent.click(screen.getByText('📥  Prihod', { normalizer: s => s }))
    fireEvent.change(sectionSelect('Vrsta prihoda'), { target: { value: 'Krediti' } })
    await screen.findByText('Povlačenje sa revolving linije')
    fireEvent.change(sectionSelect('Povlačenje sa revolving linije'), { target: { value: LINE } })
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await screen.findByText('Izvod je proknjižen.')

    const order = db().writes
      .filter((w: any) => w.table === 'credit_movements' || (w.table === 'transactions' && w.op === 'insert'))
      .map((w: any) => (w.table === 'credit_movements' ? w.rows[0].kind : w.rows[0].type === 'credit_payment' && w.rows[0].pl_impact === true ? 'leg' : 'line'))
    expect(order).toEqual(['line', 'line', 'draw', 'repay', 'leg'])
  })
})

// ── The second click, and the second identical movement ───────────────────

describe('writing it once', () => {
  const withTwin = () => {
    db().rows.credit_movements = [
      openingDraw,
      { id: 'mv-dup', credit_id: LINE, moved_on: TODAY, kind: 'repay', amount: '1500000.00' },
    ]
  }

  it('asks about a movement the line already has, rather than refusing it', async () => {
    withTwin()
    await postPrincipal({ out: '1500000' })
    expect(warning()).toBe(
      `Stavka 1: Linija Primer već ima kretanje od 1.500.000,00 RSD (povraćaj glavnice) na dan ${sr(TODAY)}. `
      + 'Ništa nije sačuvano — pritisnite „Proknjiži“ ponovo da ga ipak upišete.')
    expect(movements()).toHaveLength(0)
    expect(wrote('transactions')).toHaveLength(0)
  })

  it('records it on the second press, because two real movements can be identical', async () => {
    withTwin()
    await postPrincipal({ out: '1500000' })
    expect(movements()).toHaveLength(0)
    fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
    await waitFor(() => expect(screen.queryByText('Izvod je proknjižen.')).toBeTruthy())
    expect(movements()).toHaveLength(1)
    expect(movements()[0].amount).toBe(1500000)
  })

  it('records one movement when the button is clicked twice in one tick', async () => {
    await openDialog()
    fillRow({ out: '4000000' })
    chooseType('Otplata kredita')
    await chooseCredit(LINE)
    fireEvent.click(screen.getByText('Povraćaj glavnice'))
    const button = screen.getByText(/^Proknjiži \(\d+\)$/)
    await act(async () => { button.click(); button.click() })
    await waitFor(() => expect(screen.queryByText('Izvod je proknjižen.')).toBeTruthy())
    expect(movements()).toHaveLength(1)
  })
})
