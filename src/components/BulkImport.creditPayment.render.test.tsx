import React from 'react'
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react'
import BulkImport from './BulkImport'
import { creditNote } from '../services/creditClassification'

// ── A credit payment belongs to its import ──────────────────────────────────
//
// "Obriši" on a posted import calls `delete_statement_cascade`, which
// soft-deletes the rows carrying the import's batch id and reopens every
// instalment whose `transaction_id` is one of them. Until 20261125090000 the
// principal and interest legs carried no batch id and the instalment no
// transaction id, so a deleted import left both legs on the P&L and the
// instalment reading paid. Every firm and figure is invented.
//
// Since the revolving port (Mintflow 75605b0, a21da84, bb08b4d) the same
// file also pins: a credit payment that pays nothing is refused; a revolving
// line's principal is repaid from the import; the instalments a row ticks are
// paid before any movement rewrites their line's schedule; a paid instalment
// never closes a revolving line.

const mockState = {
  tables: {} as Record<string, any[]>,
  /** Every insert, each row given an id as the server would. */
  inserted: [] as { table: string; rows: any[] }[],
  /** Every update, with the filters it was narrowed by. */
  updated: [] as { table: string; payload: any; filters: [string, any][] }[],
  /** `{ table: message }`: every insert on that table is answered with that error. */
  insertError: {} as Record<string, string>,
  /** `{ table: message }`: every update on that table is answered with that error. */
  updateError: {} as Record<string, string>,
  /** `{ rpc: message }`: that function answers with that error. */
  rpcError: {} as Record<string, string>,
  /** Every rpc called, by name: the take-back is `delete_statement_cascade`. */
  rpcCalls: [] as string[],
  /** One insert refused by what it writes: a message, or nothing to let it through. */
  refuseInsert: null as null | ((table: string, row: any) => string | undefined),
  seq: 0,
}
const mockProps: { credit: any } = { credit: null }

// A read is narrowed by its `eq` and `in` filters (a filter on a column a fake
// row does not have narrows nothing); an update changes the rows its filters
// name; a delete removes them, as the schedule rewrite's does in the database.
// Movements written stay on file, so the next one is weighed on them.
jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const b: any = {}
    let made: any[] | null = null
    let failed: string | null = null
    let updating: { table: string; payload: any; filters: [string, any][] } | null = null
    let deleting = false
    const eqs: [string, any][] = []
    const ins: [string, any[]][] = []
    const matches = (r: any) =>
      eqs.every(([c, v]) => !(c in r) || r[c] === v)
      && ins.every(([c, vs]) => !(c in r) || vs.includes(r[c]))
    const rows = () => (mockState.tables[table] || []).filter(matches)
    for (const m of ['select', 'neq', 'is', 'gt', 'gte', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
    b.eq = (col: string, v: any) => { if (updating) updating.filters.push([col, v]); eqs.push([col, v]); return b }
    // `.in()` also narrows an update (the instalment link names its legs by id).
    b.in = (col: string, v: any[]) => { if (updating) updating.filters.push([col, { in: v }]); ins.push([col, v]); return b }
    b.insert = (given: any) => {
      if (mockState.insertError[table]) { failed = mockState.insertError[table]; return b }
      const refused = mockState.refuseInsert && ([] as any[]).concat(given)
        .map(r => mockState.refuseInsert!(table, r)).find(Boolean)
      if (refused) { failed = refused; return b }
      made = ([] as any[]).concat(given).map(r => ({ id: `${table}-${++mockState.seq}`, ...r }))
      mockState.inserted.push({ table, rows: made })
      if (table === 'credit_movements' || table === 'credit_installments') {
        mockState.tables[table] = [...(mockState.tables[table] || []), ...made]
      }
      return b
    }
    b.update = (payload: any) => {
      updating = { table, payload, filters: [] }
      mockState.updated.push(updating)
      return b
    }
    b.delete = () => { deleting = true; return b }
    b.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null })
    // After an insert, `.select().single()` answers the row just written.
    b.single = async () => (failed
      ? { data: null, error: { message: failed } }
      : { data: made ? made[0] : rows()[0] ?? null, error: null })
    b.then = (ok: any, bad: any) => {
      if (failed) return Promise.resolve({ data: null, error: { message: failed } }).then(ok, bad)
      if (updating) {
        if (mockState.updateError[table]) {
          return Promise.resolve({ data: null, error: { message: mockState.updateError[table] } }).then(ok, bad)
        }
        const by = updating
        const match = (r: any) => by.filters.every(([c, v]) =>
          (v && typeof v === 'object' && Array.isArray(v.in) ? v.in.includes(r[c]) : r[c] === v))
        // Rows this run inserted into `transactions` are not kept in the
        // tables; an update by their ids still finds them, and leaves the
        // insert payloads as sent.
        const pool = [...(mockState.tables[table] || []),
          ...(table === 'transactions' ? mockState.inserted.filter(i => i.table === table).flatMap(i => i.rows) : [])]
        const hit = pool.filter(match)
        mockState.tables[table] = (mockState.tables[table] || []).map(r =>
          (match(r) ? { ...r, ...by.payload } : r))
        // The rows it touched, as `.update(...).select('id')` answers them.
        return Promise.resolve({ data: hit.map(r => ({ ...r, ...by.payload })), error: null }).then(ok, bad)
      }
      if (deleting) {
        mockState.tables[table] = (mockState.tables[table] || []).filter(r => !matches(r))
        return Promise.resolve({ data: null, error: null }).then(ok, bad)
      }
      return Promise.resolve({ data: made ?? rows(), error: null }).then(ok, bad)
    }
    return b
  }
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: async (name: string) => {
        mockState.rpcCalls.push(name)
        return mockState.rpcError[name]
          ? { data: null, error: { message: mockState.rpcError[name] } }
          : { data: null, error: null }
      },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = { companies: [{ id: 'co', name: 'Firma doo' }], defaultCompany: { id: 'co', name: 'Firma doo' }, showPicker: false, loading: false }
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
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockState.tables.partners }))
jest.mock('../services/quickFillStore', () => ({
  ...jest.requireActual('../services/quickFillStore'),
  fetchScripts: async () => [],
}))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)
jest.mock('./CreditInstallmentSelector', () => (props: any) => { mockProps.credit = props; return null })

const INSTALMENT = {
  id: 'i-2', credit_id: 'cr-1', installment_no: 2, due_date: '2026-11-30',
  principal_amount: 1000, interest_amount: 784.4, total_amount: 1784.4,
  status: 'outstanding', paid_amount: 0,
}

beforeEach(() => {
  mockState.inserted.length = 0
  mockState.updated.length = 0
  mockState.seq = 0
  for (const k of Object.keys(mockState.insertError)) delete mockState.insertError[k]
  for (const k of Object.keys(mockState.updateError)) delete mockState.updateError[k]
  for (const k of Object.keys(mockState.rpcError)) delete mockState.rpcError[k]
  mockState.rpcCalls = []
  mockState.refuseInsert = null
  mockProps.credit = null
  // `postAccepted` stamps every row with one batch id; jsdom has no webcrypto.
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  for (const k of Object.keys(mockState.tables)) delete mockState.tables[k]
  Object.assign(mockState.tables, {
    banks: [{ id: 'b1', name: 'Raiffeisen RSD', company_id: 'co', currency: 'RSD' }],
    partners: [{ id: 'p1', name: 'Izmišljena Banka ad' }],
    partner_accounts: [],
    pl_categories: [], pl_subcategories: [], dept_subcategories: [], expense_descriptions: [],
    departments: [],
    v_invoice_status: [],
    transactions: [],
    credits: [{ id: 'cr-1', name: 'Izmišljeni kredit', bank: 'Izmišljena Banka', currency: 'RSD', status: 'active' }],
    credit_installments: [INSTALMENT],
    credit_movements: [], credit_rate_resets: [],
    invoices: [], pl_splits: [], passthrough: [], import_logs: [],
  })
})

const HEADER = 'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje'
const line = (cols: Record<number, string>) => Array.from({ length: 18 }, (_, i) => cols[i] ?? '').join('#')
/** The bank takes the instalment: a debit line. */
const instalmentLine = line({
  1: '28.11.2026', 2: '45', 3: 'RSD', 5: '1.784,40',
  11: 'Izmišljena Banka ad', 12: 'Otplata rate kredita',
})

const importLines = async (lines: string[]) => {
  const text = [HEADER, ...lines].join('\n')
  render(<BulkImport onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Raiffeisen RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
  const file = new File([text], 'izvod.txt', { type: 'text/plain' })
  ;(file as any).arrayBuffer = async () => new TextEncoder().encode(text).buffer
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByText(`Spremno stavki: ${lines.length}`)
  fireEvent.click(screen.getByText('🔎 Prepoznaj i pregledaj'))
  await screen.findByText(/Samo za proveru/)
}
const importOneRow = (body: string) => importLines([body])

/** The row's Tip select, once its editor is open. */
const typeSelect = () => Array.from(document.querySelectorAll('select'))
  .find(s => Array.from(s.options).some(o => o.value === 'credit_payment')) as HTMLSelectElement

const payInstalment = async () => {
  await importOneRow(instalmentLine)
  fireEvent.click(screen.getByText(/Otplata rate kredita/))
  await waitFor(() => expect(typeSelect()).toBeTruthy())
  fireEvent.change(typeSelect(), { target: { value: 'credit_payment' } })
  await waitFor(() => expect(mockProps.credit).not.toBeNull())
  await act(async () => { await mockProps.credit.onCreditChange('cr-1') })
  await waitFor(() => expect(mockProps.credit.installments).toHaveLength(1))
  act(() => { mockProps.credit.onToggle('i-2') })
  await waitFor(() => expect(mockProps.credit.selectedInstallmentIds).toEqual(['i-2']))
  fireEvent.click(screen.getByText('✓ Prihvati sve'))
  await screen.findByText('Proknjiži (1)')
  fireEvent.click(screen.getByText('Proknjiži (1)'))
  await screen.findByText('Uvoz je završen.')
}

const txRows = () => mockState.inserted.filter(i => i.table === 'transactions').flatMap(i => i.rows)
const bankLine = () => txRows().find(r => r.import_hash)
const legs = () => txRows().filter(r => r.type === 'credit_payment' && r.pl_impact === true)
const inserted = (table: string) => mockState.inserted.filter(i => i.table === table).flatMap(i => i.rows)
/** What the review step says on its refusal banner. */
const banner = () => (screen.queryByRole('alert')?.textContent || '').replace(/⚠️?/g, '').trim()
const page = () => document.body.textContent || ''

describe('a credit payment belongs to its import', () => {
  it('stamps the principal and the interest leg with the bank line’s batch', async () => {
    await payInstalment()
    expect(bankLine().import_batch_id).toBeTruthy()
    expect(legs()).toHaveLength(2)
    for (const leg of legs()) expect(leg.import_batch_id).toBe(bankLine().import_batch_id)
  })

  it('links the instalment to the bank line that paid it', async () => {
    await payInstalment()
    const settled = mockState.updated.filter(u => u.table === 'credit_installments')
    expect(settled).toHaveLength(1)
    expect(settled[0].filters).toEqual([['id', 'i-2']])
    expect(settled[0].payload).toMatchObject({ status: 'paid', transaction_id: bankLine().id })
  })

  // ── Delivery 2: every leg names its payment and its instalment ──────────
  //
  // The payment is the bank line, which names no payment itself; removing it
  // takes each leg's own amount off the instalment the leg names (Mintflow
  // ce1265f, a88c3c5, a4dc0b2).
  it('legs name their bank line and instalment', async () => {
    await payInstalment()
    expect(legs()).toHaveLength(2)
    // Ruling T3b: each leg names its payment as it is written, and NO leg is
    // written naming its instalment ...
    for (const leg of legs()) {
      expect(leg.credit_payment_id).toBe(bankLine().id)
      expect('credit_installment_id' in leg).toBe(false)
    }
    expect(bankLine().credit_payment_id).toBeUndefined()
    // ... the instalment is named last, after it is marked, on exactly its legs.
    const order = mockState.updated
      .map(u => `${u.table}:${Object.keys(u.payload).includes('credit_installment_id') ? 'link' : 'mark'}`)
    expect(order.filter(o => o.startsWith('credit_installments') || o.endsWith('link'))).toEqual([
      'credit_installments:mark', 'transactions:link',
    ])
    const link = mockState.updated.find(u => u.table === 'transactions')!
    expect(link.payload).toEqual({ credit_installment_id: 'i-2' })
    expect(link.filters).toEqual([['id', { in: legs().map(l => l.id) }]])
  })

  /** The instalment ticked and posted, and the import stopped. */
  const postStopped = async () => {
    await importOneRow(instalmentLine)
    fireEvent.click(screen.getByText(/Otplata rate kredita/))
    await waitFor(() => expect(typeSelect()).toBeTruthy())
    fireEvent.change(typeSelect(), { target: { value: 'credit_payment' } })
    await waitFor(() => expect(mockProps.credit).not.toBeNull())
    await act(async () => { await mockProps.credit.onCreditChange('cr-1') })
    await waitFor(() => expect(mockProps.credit.installments).toHaveLength(1))
    act(() => { mockProps.credit.onToggle('i-2') })
    await waitFor(() => expect(mockProps.credit.selectedInstallmentIds).toEqual(['i-2']))
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    fireEvent.click(await screen.findByText('Proknjiži (1)'))
    await waitFor(() => expect(banner()).toContain('Knjiženje je prekinuto'))
  }

  // Every stop below is taken back by the statement delete before the banner
  // shows (`giveUp`), so the stop says what failed and never what stands
  // (Mintflow final review M1): after the take-back nothing is posted, and
  // the instalment stamped with the bank line is reset. The whole banner is
  // pinned, so a clause saying something stands cannot slip back in.
  it('a refused instalment link stops the row and says what failed, then that nothing is posted', async () => {
    mockState.updateError.transactions = 'permission denied for table transactions'
    await postStopped()

    expect(banner()).toBe('Knjiženje je prekinuto: 28.11.2026. Otplata rate kredita, Izmišljeni kredit: '
      + 'redovi glavnice i kamate za ratu 2 nisu mogli da se povežu sa njom (permission denied for table transactions). '
      + 'Ništa nije proknjiženo.')
    expect(mockState.rpcCalls).toContain('delete_statement_cascade')
    // The legs were written and the instalment marked before the link; the
    // statement delete is what takes them back.
    expect(legs()).toHaveLength(2)
    expect(mockState.updated.filter(u => u.table === 'credit_installments')).toHaveLength(1)
  })

  it('a refused interest leg stops the row, and says only that', async () => {
    mockState.refuseInsert = (table, row) =>
      (table === 'transactions' && row.pl_subcategory === 'Kamata na kredite' ? 'deadlock detected' : undefined)
    await postStopped()

    expect(banner()).toBe('Knjiženje je prekinuto: 28.11.2026. Otplata rate kredita, Izmišljeni kredit: '
      + 'red kamate za ratu 2 nije mogao da se proknjiži (deadlock detected). Ništa nije proknjiženo.')
    expect(mockState.rpcCalls).toContain('delete_statement_cascade')
    // Neither marked nor linked when it stopped.
    expect(mockState.updated).toEqual([])
  })

  it('a refused leg insert stops the row', async () => {
    mockState.refuseInsert = (table, row) =>
      (table === 'transactions' && row.pl_impact === true ? 'permission denied for table transactions' : undefined)
    await postStopped()

    expect(banner()).toBe('Knjiženje je prekinuto: 28.11.2026. Otplata rate kredita, Izmišljeni kredit: '
      + 'red glavnice za ratu 2 nije mogao da se proknjiži (permission denied for table transactions). '
      + 'Ništa nije proknjiženo.')
    // Nothing was put against the instalment.
    expect(legs()).toHaveLength(0)
    expect(mockState.updated.filter(u => u.table === 'credit_installments')).toEqual([])
  })

  it('a refused instalment update stops the row', async () => {
    mockState.updateError.credit_installments = 'deadlock detected'
    await postStopped()

    expect(banner()).toBe('Knjiženje je prekinuto: 28.11.2026. Otplata rate kredita, Izmišljeni kredit: '
      + 'rata 2 nije mogla da primi iznos ovog plaćanja (deadlock detected). Ništa nije proknjiženo.')
    expect(banner()).not.toMatch(/proknjiženi|je proknjižen\b|označena kao plaćena/)
  })

  it('when the take-back is refused, the stop still says only what failed, and then what could not be removed', async () => {
    mockState.updateError.transactions = 'permission denied for table transactions'
    mockState.rpcError.delete_statement_cascade = 'brisanje odbijeno'
    await postStopped()

    expect(banner()).toBe('Knjiženje je prekinuto: 28.11.2026. Otplata rate kredita, Izmišljeni kredit: '
      + 'redovi glavnice i kamate za ratu 2 nisu mogli da se povežu sa njom (permission denied for table transactions). '
      + 'Već upisano nije moglo da se ukloni: brisanje odbijeno. 28.11.2026. Otplata rate kredita: stavka izvoda JE '
      + 'proknjižena, ali ono što upisuje na kreditu nije upisano do kraja — ponovni uvoz istog fajla bi tu stavku '
      + 'prepoznao kao već uvezenu i preskočio je, pa je nikad ne bi završio. Izvod je zato proknjižen samo delimično '
      + 'i zapisan je među prethodnim uvozima: administrator ili vlasnik treba da ga obriše preko „Obriši izvod“, a '
      + 'zatim da se izvod ponovo proknjiži.')
  })

  it('an instalment update that touched no row stops the row too', async () => {
    // Read when Post is pressed, gone by the time it is marked.
    mockState.refuseInsert = (table, row) => {
      if (table === 'transactions' && row.pl_subcategory === 'Kamata na kredite') mockState.tables.credit_installments = []
      return undefined
    }
    await postStopped()
    expect(banner()).toContain('rata 2 nije mogla da primi iznos ovog plaćanja (nijedan red nije izmenjen).')
  })
})

// ── Opening a row, choosing its credit, posting ─────────────────────────────

const handle = (description: string) => screen.getByText(new RegExp(description))
const drawdownSelect = () => Array.from(document.querySelectorAll('select'))
  .find(s => Array.from(s.options).some(o => o.text === 'Nije povlačenje')) as HTMLSelectElement

/** Open a row, make it a credit payment on `creditId`, tick `tick`, close it. */
const payOn = async (description: string, creditId: string, tick: string[] = []) => {
  fireEvent.click(handle(description))
  await waitFor(() => expect(typeSelect()).toBeTruthy())
  fireEvent.change(typeSelect(), { target: { value: 'credit_payment' } })
  await waitFor(() => expect(mockProps.credit).not.toBeNull())
  await act(async () => { await mockProps.credit.onCreditChange(creditId) })
  await waitFor(() => expect(mockProps.credit.selectedCreditId).toBe(creditId))
  for (const id of tick) {
    act(() => { mockProps.credit.onToggle(id) })
    await waitFor(() => expect(mockProps.credit.selectedInstallmentIds).toContain(id))
  }
  fireEvent.click(handle(description))
  mockProps.credit = null
}
/** Open a row and mark it a drawdown on `creditId`, then close it. */
const drawOn = async (description: string, creditId: string) => {
  fireEvent.click(handle(description))
  await waitFor(() => expect(drawdownSelect()).toBeTruthy())
  fireEvent.change(drawdownSelect(), { target: { value: creditId } })
  await waitFor(() => expect(drawdownSelect().value).toBe(creditId))
  fireEvent.click(handle(description))
}
const postAll = async (count: number) => {
  fireEvent.click(screen.getByText('✓ Prihvati sve'))
  fireEvent.click(await screen.findByText(`Proknjiži (${count})`))
  await waitFor(() => expect(
    page().includes('Ništa nije proknjiženo')
    || page().includes('Uvoz je završen.')
    || page().includes('Knjiženje je prekinuto'),
  ).toBe(true))
}

/** `debit` or `credit` in dinars, as the bank writes them. */
const bankRow = (date: string, side: 'debit' | 'credit', amount: string, description: string, ccy = 'RSD') => line({
  1: date, 2: '41', 3: ccy, [side === 'debit' ? 5 : 6]: amount, 11: 'Izmišljena Banka ad', 12: description,
})

// ── The silent no-op, at the third door ─────────────────────────────────────
//
// A credit payment that names a credit and ticks no instalment used to post a
// bare bank line that touched nothing on the credit. On an annuity it still
// pays nothing, and is refused before anything is written.
describe('a credit payment that pays nothing', () => {
  it('is refused on an annuity, by name, and nothing is posted', async () => {
    await importOneRow(bankRow('03.11.2026', 'debit', '1.784,40', 'Otplata bez rate'))
    await payOn('Otplata bez rate', 'cr-1')
    await postAll(1)

    expect(banner()).toContain('03.11.2026. Otplata bez rate navodi kredit Izmišljeni kredit i ništa na njemu ne plaća: nije izabrana nijedna rata.')
    expect(banner()).toContain('Označite rate koje je ova uplata zatvorila. Ništa nije proknjiženo.')
    expect(mockState.inserted).toEqual([])
  })
})

describe('a ticked instalment that is no longer on file', () => {
  it('is refused before anything is posted, naming the row and the instalment', async () => {
    // Ticked when the dialog read it, gone by the time Proknjiži is pressed (a
    // schedule regenerated on Krediti in between). Posted, the bank line would
    // go in and settle nothing.
    await importOneRow(instalmentLine)
    await payOn('Otplata rate kredita', 'cr-1', ['i-2'])
    mockState.tables.credit_installments = []
    await postAll(1)

    expect(banner()).toContain('28.11.2026. Otplata rate kredita: rata #2 označena na ovoj stavci više nije u evidenciji kredita Izmišljeni kredit.')
    expect(banner()).toContain('Ništa nije proknjiženo.')
    expect(mockState.inserted).toEqual([])
  })
})

// ── The credit is closed once nothing of it is outstanding ──────────────────
//
// By `closeCreditIfSettled`, as the bank statement closes it: an annuity whose
// last instalment is paid is finished; a revolving line never is (see the
// revolving describe below).
describe('closing the annuity it pays', () => {
  const ANNUITY = {
    id: 'cr-1', name: 'Anuitet A', bank: 'Izmišljena Banka', currency: 'RSD',
    kind: 'annuity', status: 'active', rate_description: null,
  }
  const closes = () => mockState.updated.filter(u => u.table === 'credits')

  it('closes an annuity whose last instalment the import pays', async () => {
    mockState.tables.credits = [ANNUITY]
    await payInstalment()

    expect(closes()).toHaveLength(1)
    expect(closes()[0].payload).toMatchObject({ status: 'closed' })
    expect(closes()[0].filters).toEqual([['id', 'cr-1']])
  })

  it('leaves an annuity open while another instalment is outstanding', async () => {
    mockState.tables.credits = [ANNUITY]
    mockState.tables.credit_installments = [INSTALMENT, { ...INSTALMENT, id: 'i-3', installment_no: 3, due_date: '2026-12-31' }]
    await importOneRow(instalmentLine)
    await payOn('Otplata rate kredita', 'cr-1', ['i-2'])
    await postAll(1)
    await screen.findByText('Uvoz je završen.')

    expect(closes()).toEqual([])
  })

  it('says so on the done screen when the close fails, and the payment stays posted', async () => {
    mockState.tables.credits = [ANNUITY]
    mockState.updateError.credits = 'dozvola odbijena'
    await payInstalment()

    expect(page()).toContain(
      '28.11.2026. Otplata rate kredita, Anuitet A: plaćanje je proknjiženo, ali kredit nije mogao da se zatvori: dozvola odbijena.')
    expect(bankLine()).toBeTruthy()
    expect(mockState.updated.filter(u => u.table === 'credit_installments')).toHaveLength(1)
  })
})

// ── Two lines paying one instalment ────────────────────────────────────────
//
// A bank that pays each instalment with a principal line and an interest line
// on the same day: the interest line is already posted, and this import's
// principal line must find all of the principal still due and none of the
// interest. Read principal-first from `paid_amount`, it was spread over both
// legs and the interest was booked twice (Mintflow 37aca16, 4818e0f).
describe('the principal line of an instalment whose interest line is already posted', () => {
  const INTEREST = 784.4
  const principalLine = line({
    1: '28.11.2026', 2: '45', 3: 'RSD', 5: '1.000,00',
    11: 'Izmišljena Banka ad', 12: 'Naplata glavnice kredita',
  })
  const interestLeg = (over: Record<string, unknown> = {}) => ({
    id: 'leg-i', type: 'credit_payment', pl_impact: true, deleted_at: null, import_hash: null,
    pl_category: 'Krediti', pl_subcategory: 'Kamata na kredite', amount: INTEREST, currency: 'RSD',
    note: creditNote('interest', 'Izmišljeni kredit', 2, INTEREST, 'Naplata redovne kamate', 'RSD'),
    credit_payment_id: 'line-i', credit_installment_id: 'i-2',
    ...over,
  })
  const payPrincipalLine = async (legsOnFile: any[]) => {
    mockState.tables.credit_installments = [{ ...INSTALMENT, paid_amount: INTEREST }]
    mockState.tables.transactions = legsOnFile
    await importOneRow(principalLine)
    fireEvent.click(screen.getByText(/Naplata glavnice kredita/))
    await waitFor(() => expect(typeSelect()).toBeTruthy())
    fireEvent.change(typeSelect(), { target: { value: 'credit_payment' } })
    await waitFor(() => expect(mockProps.credit).not.toBeNull())
    await act(async () => { await mockProps.credit.onCreditChange('cr-1') })
    await waitFor(() => expect(mockProps.credit.installments).toHaveLength(1))
    act(() => { mockProps.credit.onToggle('i-2') })
    await waitFor(() => expect(mockProps.credit.selectedInstallmentIds).toEqual(['i-2']))
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    fireEvent.click(await screen.findByText('Proknjiži (1)'))
    await screen.findByText('Uvoz je završen.')
  }
  const split = () => legs().map(r => [r.pl_subcategory, r.amount])
  const marked = () => mockState.updated.filter(u => u.table === 'credit_installments').map(u => u.payload)

  const SPLIT_AS_BEFORE = '28.11.2026. Naplata glavnice kredita, Izmišljeni kredit, rata #2: ono što je na njoj već '
    + 'plaćeno nije moglo da se pročita posebno za glavnicu i kamatu, pa je ovo plaćanje podeljeno kao ranije '
    + '(prvo glavnica). Proverite njene redove glavnice i kamate.'

  it('pays principal only, and the instalment is paid', async () => {
    await payPrincipalLine([interestLeg()])
    expect(split()).toEqual([['Otplata glavnice', 1000]])
    expect(marked()).toEqual([expect.objectContaining({ status: 'paid', paid_amount: 1784.4 })])
    expect(page()).not.toContain('podeljeno kao ranije')
  })

  it('counts an interest row with no instalment link whose note names the instalment', async () => {
    await payPrincipalLine([interestLeg({ credit_installment_id: null })])
    expect(split()).toEqual([['Otplata glavnice', 1000]])
    expect(page()).not.toContain('podeljeno kao ranije')
  })

  it('falls back to principal first when no row accounts for what the instalment holds, and says so', async () => {
    // paid_amount was set by hand, or by a row this read cannot place: the
    // reading it always had stands.
    await payPrincipalLine([])
    expect(split()).toEqual([['Otplata glavnice', 215.6], ['Kamata na kredite', 784.4]])
    // Said on the done screen, and nothing stopped: the instalment is marked.
    expect(page()).toContain(SPLIT_AS_BEFORE)
    expect(marked()).toEqual([expect.objectContaining({ status: 'paid', paid_amount: 1784.4 })])
  })
})

// ── A principal repayment on a revolving line ──────────────────────────────
//
// A credit payment on a REVOLVING line that ticks no instalment is no longer
// "pays nothing": a facility has no scheduled principal row to tick, so the
// whole bank line repays the line's principal. It is booked as the bank
// statement books it — a `repay` movement linked to the bank line, plus one
// one-time principal leg — and weighed first with every other movement in the
// import, in date order.
describe('a principal repayment on a revolving line', () => {
  const LINE = {
    id: 'cr-rev', name: 'Linija A', bank: 'Izmišljena Banka', currency: 'RSD', kind: 'revolving',
    credit_limit: null, disbursement_date: '2026-01-01', maturity_date: '2028-01-01',
    rate_description: 'Izmišljena stopa', status: 'active',
  }
  const owes = (amount: string, on = '2026-02-01') => {
    mockState.tables.credit_movements = [{ id: 'm-0', credit_id: 'cr-rev', moved_on: on, kind: 'draw', amount }]
  }
  const HINT = 'Nije označena nijedna rata: ceo iznos stavke je povraćaj glavnice linije, a kamata se od tog meseca obračunava ponovo.'

  beforeEach(() => {
    mockState.tables.credits = [LINE]
    mockState.tables.credit_installments = []
  })

  it('a credit payment on a revolving line with no instalment repays its principal', async () => {
    owes('600000.00')
    await importOneRow(bankRow('03.11.2026', 'debit', '500.000,00', 'Povracaj linije'))
    fireEvent.click(handle('Povracaj linije'))
    await waitFor(() => expect(typeSelect()).toBeTruthy())
    fireEvent.change(typeSelect(), { target: { value: 'credit_payment' } })
    await waitFor(() => expect(mockProps.credit).not.toBeNull())
    await act(async () => { await mockProps.credit.onCreditChange('cr-rev') })
    // Nothing to tick on a line with no interest instalment outstanding, and
    // the row says what it does instead.
    await waitFor(() => expect(mockProps.credit.asksForInstallments).toBe(false))
    expect(await screen.findByText(HINT)).toBeTruthy()

    await postAll(1)
    await screen.findByText('Uvoz je završen.')
    const bank = bankLine()
    expect(bank).toMatchObject({ type: 'credit_payment', amount: 500000, currency: 'RSD' })
    expect(legs()).toHaveLength(1)
    expect(legs()[0]).toMatchObject({
      type: 'credit_payment', tx_subtype: 'expense', pl_impact: true,
      pl_category: 'Krediti', pl_subcategory: 'Otplata glavnice',
      cf_type: 'one_time', cf_frequency: null,
      import_batch_id: bank.import_batch_id,
      currency: 'RSD', amount: 500000, amount_rsd: 500000,
    })
    expect(legs()[0].note).toBe('Glavnica — Linija A (500.000,00 RSD) | stavka izvoda: Povracaj linije')
    expect(inserted('credit_movements')).toEqual([
      expect.objectContaining({
        credit_id: 'cr-rev', kind: 'repay', amount: 500000, moved_on: '2026-11-03', transaction_id: bank.id,
      }),
    ])
    // No instalment is settled and the line is not closed.
    expect(mockState.updated.filter(u => u.table === 'credit_installments' || u.table === 'credits')).toEqual([])
  })

  it('a repayment from a dinar account on a euro line moves the line by euros, and its leg is in euros', async () => {
    // Review Focus 2. 1 EUR = 117,20 RSD: 117.200,00 RSD repays 1.000,00 EUR.
    // The dinar figure is never written as the line's.
    mockState.tables.credits = [{ ...LINE, currency: 'EUR' }]
    owes('5000.00')
    await importOneRow(bankRow('03.11.2026', 'debit', '117.200,00', 'Povracaj linije'))
    await payOn('Povracaj linije', 'cr-rev')
    await postAll(1)
    await screen.findByText('Uvoz je završen.')

    expect(bankLine()).toMatchObject({ currency: 'RSD', amount: 117200 })
    expect(inserted('credit_movements')).toEqual([
      expect.objectContaining({ credit_id: 'cr-rev', kind: 'repay', amount: 1000 }),
    ])
    expect(legs()).toHaveLength(1)
    expect(legs()[0]).toMatchObject({ currency: 'EUR', amount: 1000, amount_eur: 1000, amount_rsd: 117200 })
  })

  it('the repayment leg names its bank line and no instalment', async () => {
    owes('600000.00')
    await importOneRow(bankRow('03.11.2026', 'debit', '500.000,00', 'Povracaj linije'))
    await payOn('Povracaj linije', 'cr-rev')
    await postAll(1)
    await screen.findByText('Uvoz je završen.')
    expect(legs()).toHaveLength(1)
    expect(legs()[0].credit_payment_id).toBe(bankLine().id)
    expect(legs()[0].credit_installment_id ?? null).toBeNull()
  })

  it('a repayment larger than the line owes posts nothing', async () => {
    owes('100000.00')
    await importOneRow(bankRow('03.11.2026', 'debit', '500.000,00', 'Povracaj linije'))
    await payOn('Povracaj linije', 'cr-rev')
    await postAll(1)

    expect(banner()).toContain('03.11.2026. Povracaj linije, Linija A: Povraćaj glavnice od 500.000,00 RSD veći je od 100.000,00 RSD, koliko linija duguje na dan 03.11.2026.')
    expect(banner()).toContain('Ništa nije proknjiženo.')
    expect(mockState.inserted).toEqual([])
  })

  it('an annuity credit payment with no instalment is still refused', async () => {
    mockState.tables.credits = [{ ...LINE, id: 'cr-ann', name: 'Anuitet A', kind: 'annuity' }]
    await importOneRow(bankRow('03.11.2026', 'debit', '500.000,00', 'Povracaj linije'))
    fireEvent.click(handle('Povracaj linije'))
    await waitFor(() => expect(typeSelect()).toBeTruthy())
    fireEvent.change(typeSelect(), { target: { value: 'credit_payment' } })
    await waitFor(() => expect(mockProps.credit).not.toBeNull())
    await act(async () => { await mockProps.credit.onCreditChange('cr-ann') })
    await waitFor(() => expect(mockProps.credit.selectedCreditId).toBe('cr-ann'))
    expect(mockProps.credit.asksForInstallments).toBe(true)
    expect(screen.queryByText(HINT)).toBeNull()
    await postAll(1)

    expect(banner()).toContain('navodi kredit Anuitet A i ništa na njemu ne plaća: nije izabrana nijedna rata. Označite rate koje je ova uplata zatvorila.')
    expect(banner()).toContain('Ništa nije proknjiženo.')
    expect(mockState.inserted).toEqual([])
  })

  it('a draw and a repay on the same line in one import are judged in date order', async () => {
    // The line owes nothing. A repayment listed before the draw on the SAME
    // day is weighed first, in the file's order, and refused.
    await importLines([
      bankRow('03.11.2026', 'debit', '1.000,00', 'Povracaj linije'),
      bankRow('03.11.2026', 'credit', '1.000,00', 'Povlacenje linije'),
    ])
    await payOn('Povracaj linije', 'cr-rev')
    await drawOn('Povlacenje linije', 'cr-rev')
    await postAll(2)
    expect(banner()).toContain('Povraćaj glavnice od 1.000,00 RSD veći je od 0,00 RSD, koliko linija duguje na dan 03.11.2026.')
    expect(mockState.inserted).toEqual([])

    // The same pair with the draw dated a day earlier — still listed second
    // in the file — is weighed draw first, and recorded draw first: the
    // ledger the repayment is recorded against must already hold the draw.
    cleanup()
    mockState.inserted.length = 0
    await importLines([
      bankRow('03.11.2026', 'debit', '1.000,00', 'Povracaj linije'),
      bankRow('02.11.2026', 'credit', '1.000,00', 'Povlacenje linije'),
    ])
    await payOn('Povracaj linije', 'cr-rev')
    await drawOn('Povlacenje linije', 'cr-rev')
    await postAll(2)
    await screen.findByText('Uvoz je završen.')
    expect(inserted('credit_movements').map(m => [m.kind, m.moved_on, m.amount])).toEqual([
      ['draw', '2026-11-02', 1000],
      ['repay', '2026-11-03', 1000],
    ])
  })

  // ── Instalments of a line are paid before the line moves ─────────────────
  //
  // Review Focus 3. Recording a movement rewrites the line's schedule from its
  // month, which deletes the unpaid instalments there. A payment of one of
  // them in the same import, posted after the movement, would find nothing to
  // settle.
  describe('with its instalments paid in the same import', () => {
    const PRICED = { ...LINE, rate_margin: 2 }
    const priced = () => {
      mockState.tables.credits = [PRICED]
      mockState.tables.credit_rate_resets = [{ credit_id: 'cr-rev', effective_from: '2026-01-01', reference_rate: '3' }]
    }
    const NOVEMBER = {
      id: 'i-30', credit_id: 'cr-rev', installment_no: 10, due_date: '2026-11-30',
      principal_amount: 0, interest_amount: 2000, total_amount: 2000, status: 'outstanding', paid_amount: 0,
    }

    it('a draw on the line and a payment of its November interest both post, and the ticked instalment survives the rewrite', async () => {
      priced()
      owes('1000.00')
      mockState.tables.credit_installments = [NOVEMBER]
      // The draw is FIRST in the file and earlier in the month.
      await importLines([
        bankRow('10.11.2026', 'credit', '1.000,00', 'Povlacenje linije'),
        bankRow('30.11.2026', 'debit', '2.000,00', 'Kamata linije'),
      ])
      await drawOn('Povlacenje linije', 'cr-rev')
      await payOn('Kamata linije', 'cr-rev', ['i-30'])
      await postAll(2)

      await screen.findByText('Uvoz je završen.')
      const settled = mockState.updated.filter(u => u.table === 'credit_installments')
      expect(settled).toHaveLength(1)
      expect(settled[0].filters).toEqual([['id', 'i-30']])
      expect(settled[0].payload).toMatchObject({ status: 'paid' })
      const interestLine = txRows().find(r => r.import_hash && r.type === 'credit_payment')
      expect(legs()).toHaveLength(1)
      expect(legs()[0]).toMatchObject({ amount: 2000, import_batch_id: interestLine.import_batch_id })
      expect(inserted('credit_movements')).toEqual([
        expect.objectContaining({ credit_id: 'cr-rev', kind: 'draw', amount: 1000, moved_on: '2026-11-10' }),
      ])
      // The rewrite ran (it wrote the line's new schedule) and kept the paid row.
      expect(inserted('credit_installments').length).toBeGreaterThan(0)
      expect(mockState.tables.credit_installments.find(i => i.id === 'i-30')).toMatchObject({ status: 'paid' })
    })

    it('a line whose only outstanding instalment is paid stays open, and a later draw on it posts', async () => {
      // A revolving line at nothing outstanding is still a line: it is closed
      // by the owner, never by a payment. Closed here, it would be closed
      // under the draw the next row of this import makes on it.
      owes('1000.00')
      mockState.tables.credit_installments = [NOVEMBER]
      await importLines([
        bankRow('30.11.2026', 'debit', '2.000,00', 'Kamata linije'),
        bankRow('01.12.2026', 'credit', '1.000,00', 'Povlacenje linije'),
      ])
      await payOn('Kamata linije', 'cr-rev', ['i-30'])
      await drawOn('Povlacenje linije', 'cr-rev')
      await postAll(2)

      await screen.findByText('Uvoz je završen.')
      expect(mockState.updated.filter(u => u.table === 'credit_installments')[0].payload).toMatchObject({ status: 'paid' })
      expect(mockState.updated.filter(u => u.table === 'credits')).toEqual([])
      expect(mockState.tables.credits[0].status).toBe('active')
      expect(inserted('credit_movements')).toEqual([
        expect.objectContaining({ credit_id: 'cr-rev', kind: 'draw', amount: 1000, moved_on: '2026-12-01' }),
      ])
    })

    it('a schedule that cannot be rewritten after the repayment is stored still writes its leg, and says so', async () => {
      // The movement is in and so is its bank line. Stopping here would take
      // back a repayment that happened; the leg is written and the done screen
      // says not to enter it again.
      priced()
      owes('600000.00')
      mockState.insertError.credit_installments = 'zastoj u bazi'
      await importOneRow(bankRow('03.11.2026', 'debit', '500.000,00', 'Povracaj linije'))
      await payOn('Povracaj linije', 'cr-rev')
      await postAll(1)

      await screen.findByText('Uvoz je završen.')
      expect(inserted('credit_movements')).toEqual([
        expect.objectContaining({ credit_id: 'cr-rev', kind: 'repay', amount: 500000 }),
      ])
      expect(legs()).toHaveLength(1)
      expect(legs()[0].note).toContain('Glavnica — Linija A')
      expect(page()).toContain('03.11.2026. Povracaj linije, Linija A: Kretanje JE upisano — ne unosite ga ponovo.')
      expect(page()).toContain('zastoj u bazi')
      expect(page()).toContain('Napravite ga ponovo na stranici Krediti, dugmetom „Napravi plan otplate“.')
    })
  })

  describe('a movement that could not be stored', () => {
    it('stops the post and takes it back', async () => {
      owes('600000.00')
      mockState.insertError.credit_movements = 'veza je prekinuta'
      await importOneRow(bankRow('03.11.2026', 'debit', '500.000,00', 'Povracaj linije'))
      await payOn('Povracaj linije', 'cr-rev')
      await postAll(1)

      expect(banner()).toContain('Knjiženje je prekinuto: 03.11.2026. Povracaj linije, Linija A: Upis kretanja nije uspeo: veza je prekinuta.')
      expect(banner()).toContain('Ništa nije proknjiženo.')
      expect(banner()).not.toContain('JE proknjižena')
      expect(legs()).toEqual([])
    })

    it('names the half-posted row when the taking back is refused, so the file is not simply imported again', async () => {
      // The bank line is in, and stays in. A re-import would recognise it and
      // skip it, and the repayment would never be recorded.
      owes('600000.00')
      mockState.insertError.credit_movements = 'veza je prekinuta'
      mockState.rpcError.delete_statement_cascade = 'brisanje odbijeno'
      await importOneRow(bankRow('03.11.2026', 'debit', '500.000,00', 'Povracaj linije'))
      await payOn('Povracaj linije', 'cr-rev')
      await postAll(1)

      expect(banner()).toContain('Već upisano nije moglo da se ukloni: brisanje odbijeno.')
      expect(banner()).toContain('03.11.2026. Povracaj linije: stavka izvoda JE proknjižena, ali ono što upisuje na kreditu nije upisano do kraja')
      expect(banner()).toContain('obriše preko „Obriši izvod“, a zatim da se izvod ponovo proknjiži.')
      expect(banner()).not.toContain('Ništa nije proknjiženo')
      expect(legs()).toEqual([])
    })

    it('says the schedule must be made again when the take-back removed a movement already recorded', async () => {
      // P5. The repayment IS recorded and its schedule rewritten; its leg is
      // refused, the post stops, and the statement delete takes the movement
      // back with its bank line. The schedule is priced in the application,
      // so it does not go back with it.
      owes('600000.00')
      mockState.refuseInsert = (table, row) =>
        (table === 'transactions' && row.pl_impact === true ? 'red odbijen' : undefined)
      await importOneRow(bankRow('03.11.2026', 'debit', '500.000,00', 'Povracaj linije'))
      await payOn('Povracaj linije', 'cr-rev')
      await postAll(1)

      expect(inserted('credit_movements')).toHaveLength(1)
      // The whole banner: the stop says what failed, the take-back what went.
      expect(banner()).toBe('Knjiženje je prekinuto: 03.11.2026. Povracaj linije, Linija A: red glavnice povraćaja nije '
        + 'mogao da se proknjiži: red odbijen. Ništa nije proknjiženo. Kretanje na liniji Linija A uklonjeno je sa '
        + 'ostatkom izvoda, ali plan otplate kamate je već bio prepisan sa njim — napravite ga ponovo na stranici '
        + 'Krediti, dugmetom „Napravi plan otplate“.')
    })

    it('names a half-posted row even when a finished row shares its date and description', async () => {
      // P4. Two repayments on one day with one description: the first is
      // finished, the second's movement is refused, and the take-back is
      // refused too. Keyed by label, the first row's finish took the shared
      // label out, and the row still half-posted went unnamed.
      owes('600000.00')
      mockState.refuseInsert = (table, row) =>
        (table === 'credit_movements' && row.amount === 200000 ? 'veza je prekinuta' : undefined)
      mockState.rpcError.delete_statement_cascade = 'brisanje odbijeno'
      await importLines([
        bankRow('03.11.2026', 'debit', '100.000,00', 'Povracaj linije'),
        bankRow('03.11.2026', 'debit', '200.000,00', 'Povracaj linije'),
      ])
      for (const at of [0, 1]) {
        fireEvent.click(screen.getAllByText(/Povracaj linije/)[at])
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => expect(typeSelect()).toBeTruthy())
        fireEvent.change(typeSelect(), { target: { value: 'credit_payment' } })
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => expect(mockProps.credit).not.toBeNull())
        // eslint-disable-next-line no-await-in-loop
        await act(async () => { await mockProps.credit.onCreditChange('cr-rev') })
        // eslint-disable-next-line no-await-in-loop
        await waitFor(() => expect(mockProps.credit.selectedCreditId).toBe('cr-rev'))
        fireEvent.click(screen.getAllByText(/Povracaj linije/)[at])
        mockProps.credit = null
      }
      await postAll(2)

      expect(inserted('credit_movements').map(m => m.amount)).toEqual([100000])
      expect(legs()).toHaveLength(1)
      expect(banner()).toContain('Već upisano nije moglo da se ukloni: brisanje odbijeno.')
      expect(banner()).toContain('03.11.2026. Povracaj linije: stavka izvoda JE proknjižena, ali ono što upisuje na kreditu nije')
    })
  })
})
