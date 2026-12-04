import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import BulkImport from './BulkImport'
import { REVENUE_STREAM } from '../services/revenueStreams'

// ── Povlačenje sa revolving linije, iz Bulk importa ─────────────────────────
//
// Ported from Mintflow's BulkImport.drawdown.render.test.tsx (7db6c39,
// 3901898, a21da84). The owner books every bank statement here. An inflow can
// be the money a revolving line was drawn for: the row is booked exactly as
// before (Direct, Revenue, the loan stream 'Krediti'), and a `draw` movement is
// recorded beside it, linked to the transaction. Every movement in the import
// is weighed first, in date order, against the line's ledger and its limit,
// and one refusal posts nothing. Every name and figure is invented.

const mockTables: Record<string, any[]> = {}
/** Every insert that reached the fake server, by table. Each row is given an id. */
const mockInserted: { table: string; rows: any[] }[] = []
let mockSeq = 0
/** When set, a read of ONE credit (not the answer to an insert) fails with it. */
let mockCreditReadError: string | null = null

// A read is narrowed by its `eq` / `in` filters. `recordCreditMovement` reads
// ONE line by id, and a server that answered every `.single()` with the first
// credit would judge a draw against the wrong line. A filter on a column a
// fake row does not have narrows nothing. Credits written are kept, so the
// line made from a row can be read back, and so are movements, so the
// write-time check weighs the next one on what the first wrote.
jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const b: any = {}
    let made: any[] | null = null
    const eqs: [string, any][] = []
    const ins: [string, any[]][] = []
    for (const m of ['select', 'neq', 'is', 'gt', 'gte', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
    b.eq = (c: string, v: any) => { eqs.push([c, v]); return b }
    b.in = (c: string, v: any[]) => { ins.push([c, v]); return b }
    const rows = () => (mockTables[table] || []).filter(r =>
      eqs.every(([c, v]) => !(c in r) || r[c] === v)
      && ins.every(([c, vs]) => !(c in r) || vs.includes(r[c])))
    b.insert = (given: any) => {
      made = ([] as any[]).concat(given).map(r => ({ id: `${table}-${++mockSeq}`, ...r }))
      mockInserted.push({ table, rows: made })
      if (table === 'credits' || table === 'credit_movements') {
        mockTables[table] = [...(mockTables[table] || []), ...made]
      }
      return b
    }
    b.update = () => b
    b.delete = () => b
    b.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null })
    // After an insert, `.select().single()` answers the row just written.
    b.single = async () => (!made && table === 'credits' && mockCreditReadError
      ? { data: null, error: { message: mockCreditReadError } }
      : { data: made ? made[0] : rows()[0] ?? null, error: null })
    b.then = (ok: any, bad: any) => Promise.resolve({ data: made ?? rows(), error: null }).then(ok, bad)
    return b
  }
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: async () => ({ data: null, error: null }),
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
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockTables.partners }))
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => [] }))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)

const LINE = {
  id: 'lr-1', name: 'Linija A', bank: 'Izmišljena Banka', currency: 'EUR', kind: 'revolving',
  credit_limit: 50000, disbursement_date: '2026-01-01', maturity_date: '2028-01-01',
  rate_description: null, status: 'active',
}

beforeEach(() => {
  mockInserted.length = 0
  mockSeq = 0
  mockCreditReadError = null
  // `postAccepted` stamps every row with one batch id. jsdom has no webcrypto.
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  Object.assign(mockTables, {
    banks: [{ id: 'b1', name: 'Izmišljeni račun', company_id: 'co', currency: 'EUR' }],
    partners: [{ id: 'p1', name: 'Izmišljena Banka' }],
    partner_accounts: [],
    pl_categories: [], pl_subcategories: [], dept_subcategories: [], expense_descriptions: [],
    departments: [],
    v_invoice_status: [],
    transactions: [],
    credits: [LINE],
    // What the line already owes: 20.000 of its 50.000.
    credit_movements: [{ id: 'm-1', credit_id: 'lr-1', moved_on: '2026-02-01', kind: 'draw', amount: '20000.00' }],
    credit_rate_resets: [],
    credit_installments: [],
    invoices: [], pl_splits: [], passthrough: [], import_logs: [],
  })
})

const HEADER = 'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje'
const line = (cols: Record<number, string>) => Array.from({ length: 18 }, (_, i) => cols[i] ?? '').join('#')
/** Money arriving: `amount` in the Potrazuje column, in `ccy`. */
const inflow = (date: string, ccy: string, amount: string, description: string) => line({
  1: date, 2: '41', 3: ccy, 6: amount, 11: 'Izmišljena Banka', 12: description,
})

const postLabel = (count: number) => `Proknjiži (${count})`

const importRows = async (rows: string[]) => {
  const statement = [HEADER, ...rows].join('\n')
  render(<BulkImport onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Izmišljeni račun')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
  const file = new File([statement], 'izvod.txt', { type: 'text/plain' })
  ;(file as any).arrayBuffer = async () => new TextEncoder().encode(statement).buffer
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByText(`Spremno stavki: ${rows.length}`)
  fireEvent.click(screen.getByText('🔎 Prepoznaj i pregledaj'))
  await screen.findByText(/Samo za proveru/)
  fireEvent.click(screen.getByText('✓ Prihvati sve'))
  await screen.findByText(postLabel(rows.length))
}

/** A row's own handle: the description line, which opens its editor. */
const handle = (description: string) => screen.getByText(new RegExp(description))

/** The drawdown select inside the expanded row editor. */
const drawdownSelect = () => Array.from(document.querySelectorAll('select'))
  .find(s => Array.from(s.options).some(o => o.text === 'Nije povlačenje')) as HTMLSelectElement

/** Open a row's editor by its description, and mark it a drawdown on `lineId`. */
const drawOn = async (description: string, lineId: string) => {
  fireEvent.click(handle(description))
  await waitFor(() => expect(drawdownSelect()).toBeTruthy())
  fireEvent.change(drawdownSelect(), { target: { value: lineId } })
  await waitFor(() => expect(drawdownSelect().value).toBe(lineId))
  // Close it again, so the next row's editor is the only one open.
  fireEvent.click(handle(description))
  await waitFor(() => expect(drawdownSelect()).toBeFalsy())
}

const post = async (count: number) => {
  fireEvent.click(screen.getByText(postLabel(count)))
  await waitFor(() => expect(
    Boolean(document.body.textContent?.includes('Ništa nije proknjiženo'))
    || Boolean(document.body.textContent?.includes('Uvoz je završen.')),
  ).toBe(true))
}

/** What the review step says on its refusal banner. */
const banner = () => (screen.queryByRole('alert')?.textContent || '').replace(/⚠️?/g, '').trim()

const inserted = (table: string) => mockInserted.filter(i => i.table === table).flatMap(i => i.rows)

describe('povlačenje sa revolving linije', () => {
  it('an inflow can be marked as a drawdown on a revolving line, and posting records the draw beside the revenue row', async () => {
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Povlacenje jedan')])
    await drawOn('Povlacenje jedan', 'lr-1')
    await post(1)

    await screen.findByText('Uvoz je završen.')
    const txs = inserted('transactions')
    expect(txs).toHaveLength(1)
    expect(txs[0]).toMatchObject({
      type: 'direct', tx_subtype: 'revenue', revenue_stream: REVENUE_STREAM.loans, amount: 5000, currency: 'EUR',
    })
    const moves = inserted('credit_movements')
    expect(moves).toHaveLength(1)
    expect(moves[0]).toMatchObject({
      credit_id: 'lr-1', kind: 'draw', moved_on: '2026-11-03', amount: 5000, transaction_id: txs[0].id,
    })
  })

  it('the line list shows what is available under the limit, and the words are Serbian', async () => {
    mockTables.credits = [LINE, { ...LINE, id: 'lr-2', name: 'Linija B', credit_limit: null }]
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Povlacenje jedan')])
    fireEvent.click(handle('Povlacenje jedan'))
    await waitFor(() => expect(drawdownSelect()).toBeTruthy())

    const labels = Array.from(drawdownSelect().options).map(o => o.text)
    expect(labels).toEqual([
      'Nije povlačenje',
      'Linija A — Izmišljena Banka · raspoloživo 30.000,00 EUR',
      'Linija B — Izmišljena Banka · bez limita',
    ])
    expect(screen.getByText('Povlačenje sa revolving linije')).toBeTruthy()
    expect(screen.getByText('+ Nova revolving linija')).toBeTruthy()
  })

  it('two draws that each fit but together exceed the limit post nothing and name the second row', async () => {
    // 30.000 is available. 20.000 and 15.000 each fit; together they do not.
    // The LATER row comes first in the file: the import is weighed in date
    // order, so the row named is the 4th's, which is the one that breaks it.
    await importRows([
      inflow('04.11.2026', 'EUR', '15.000,00', 'Povlacenje kasnije'),
      inflow('03.11.2026', 'EUR', '20.000,00', 'Povlacenje ranije'),
    ])
    await drawOn('Povlacenje kasnije', 'lr-1')
    await drawOn('Povlacenje ranije', 'lr-1')
    await post(2)

    expect(banner()).toContain('04.11.2026. Povlacenje kasnije, Linija A: Povlačenje od 15.000,00 EUR dovelo bi liniju Linija A na 55.000,00 EUR na dan 04.11.2026, preko limita od 50.000,00 EUR (raspoloživo: 10.000,00 EUR).')
    expect(banner()).toContain('Ništa nije proknjiženo.')
    expect(banner()).not.toContain('Povlacenje ranije')
    expect(inserted('transactions')).toHaveLength(0)
    expect(inserted('credit_movements')).toHaveLength(0)
  })

  it('a dinar draw on a euro line is judged, and written, in euros', async () => {
    // Review Focus 2. 1 EUR = 117,20 RSD: 117.201,17 RSD is 1.000,01 EUR,
    // 117.198,83 RSD is 999,99 EUR. The dinar figure is never the line's.
    mockTables.credits = [{ ...LINE, credit_limit: 1000 }]
    mockTables.credit_movements = []

    await importRows([inflow('03.11.2026', 'RSD', '117.201,17', 'Povlacenje u dinarima')])
    await drawOn('Povlacenje u dinarima', 'lr-1')
    await post(1)
    expect(banner()).toContain('preko limita od 1.000,00 EUR')
    expect(banner()).toContain('Ništa nije proknjiženo.')
    expect(inserted('transactions')).toHaveLength(0)

    cleanup()
    mockInserted.length = 0
    await importRows([inflow('03.11.2026', 'RSD', '117.198,83', 'Povlacenje u dinarima')])
    await drawOn('Povlacenje u dinarima', 'lr-1')
    await post(1)
    await screen.findByText('Uvoz je završen.')
    expect(inserted('transactions')).toHaveLength(1)
    expect(inserted('transactions')[0]).toMatchObject({ currency: 'RSD', amount: 117198.83 })
    expect(inserted('credit_movements')).toEqual([
      expect.objectContaining({ credit_id: 'lr-1', kind: 'draw', amount: 999.99 }),
    ])
  })

  it('+ Nova revolving linija opens the line form with the row\'s date and records exactly one draw when the import is posted', async () => {
    mockTables.credits = []
    mockTables.credit_movements = []
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Prvi novac nove linije')])
    fireEvent.click(handle('Prvi novac nove linije'))
    fireEvent.click(await screen.findByText('+ Nova revolving linija'))

    await screen.findByText('Dodaj revolving liniju')
    const dates = Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[]
    expect(dates[0].value).toBe('2026-11-03')
    expect((screen.getByPlaceholderText('npr. Intesa Banka') as HTMLInputElement).value).toBe('Izmišljena Banka')
    fireEvent.change(screen.getByPlaceholderText(/npr\. Intesa 100k/), { target: { value: 'Linija A' } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))

    // The line is made at once and chosen on the row; the dialog writes no draw.
    await waitFor(() => expect(drawdownSelect()?.value).toBe(inserted('credits')[0]?.id))
    expect(inserted('credits')).toHaveLength(1)
    expect(inserted('credits')[0]).toMatchObject({ kind: 'revolving', principal_amount: 0 })
    expect(inserted('credit_movements')).toHaveLength(0)

    await post(1)
    await screen.findByText('Uvoz je završen.')
    const tx = inserted('transactions')[0]
    expect(tx).toMatchObject({ revenue_stream: REVENUE_STREAM.loans })
    expect(inserted('credit_movements')).toEqual([
      expect.objectContaining({
        credit_id: inserted('credits')[0].id, kind: 'draw', amount: 5000,
        moved_on: '2026-11-03', transaction_id: tx.id,
      }),
    ])
  })

  it('a new line that could not be read back after it was saved posts nothing', async () => {
    // Its dates are not known here, and a guess is how a draw the pre-flight
    // accepted is refused mid-run with its bank line already in.
    mockTables.credits = []
    mockTables.credit_movements = []
    mockCreditReadError = 'veza je prekinuta'
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Prvi novac nove linije')])
    fireEvent.click(handle('Prvi novac nove linije'))
    fireEvent.click(await screen.findByText('+ Nova revolving linija'))
    await screen.findByText('Dodaj revolving liniju')
    fireEvent.change(screen.getByPlaceholderText(/npr\. Intesa 100k/), { target: { value: 'Linija A' } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    await waitFor(() => expect(drawdownSelect()?.value).toBe(inserted('credits')[0]?.id))

    await post(1)
    expect(banner()).toContain('03.11.2026. Prvi novac nove linije, Linija A: nova linija nije mogla da se pročita posle čuvanja')
    expect(banner()).toContain('Zatvorite Bulk import i otvorite ga ponovo')
    expect(banner()).toContain('Ništa nije proknjiženo.')
    expect(inserted('transactions')).toHaveLength(0)
    expect(inserted('credit_movements')).toHaveLength(0)
  })

  it('a limit lowered after the dialog opened is weighed at Proknjiži, and nothing is posted', async () => {
    // The list on screen still says 50.000. Krediti has since lowered the
    // limit to 24.000; the line owes 20.000, so a draw of 5.000 no longer fits.
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Povlacenje jedan')])
    await drawOn('Povlacenje jedan', 'lr-1')
    mockTables.credits = [{ ...LINE, credit_limit: 24000 }]
    await post(1)

    expect(banner()).toContain('03.11.2026. Povlacenje jedan, Linija A:')
    expect(banner()).toContain('preko limita od 24.000,00 EUR (raspoloživo: 4.000,00 EUR)')
    expect(banner()).toContain('Ništa nije proknjiženo.')
    expect(inserted('transactions')).toHaveLength(0)
    expect(inserted('credit_movements')).toHaveLength(0)
  })

  it('a line that owes a principal with no movement behind it is refused, and nothing is posted', async () => {
    // Final review I2 / Ruling R14. The line was added the old way: its column
    // says 20.000, its ledger says nothing. The first draw would leave the
    // column at that draw alone, and the 20.000 would vanish unsaid.
    mockTables.credits = [{ ...LINE, principal_amount: '20000.00' }]
    mockTables.credit_movements = []
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Povlacenje jedan')])
    await drawOn('Povlacenje jedan', 'lr-1')
    await post(1)

    expect(banner()).toContain('03.11.2026. Povlacenje jedan: Linija Linija A ima glavnicu od 20.000,00 EUR, '
      + 'a nijedno kretanje. Otvorite je u Kreditima i sačuvajte, pa će početno povlačenje biti upisano. '
      + 'Ništa nije proknjiženo.')
    expect(inserted('transactions')).toHaveLength(0)
    expect(inserted('credit_movements')).toHaveLength(0)
  })

  it('an annuity credit is never offered as a drawdown line', async () => {
    mockTables.credits = [LINE, {
      id: 'an-1', name: 'Anuitet A', bank: 'Izmišljena Banka', currency: 'EUR', kind: 'annuity',
      credit_limit: null, disbursement_date: '2026-01-01', maturity_date: null, status: 'active',
    }]
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Povlacenje jedan')])
    fireEvent.click(handle('Povlacenje jedan'))
    await waitFor(() => expect(drawdownSelect()).toBeTruthy())

    const offered = Array.from(drawdownSelect().options).map(o => o.value)
    expect(offered).toEqual(['', 'lr-1'])
  })

  it('a draw identical to one on file is asked about first, and posts when Proknjiži is pressed again', async () => {
    // A line may be drawn twice for the same sum on one day, so this is a
    // question and not a rule: the bank statement's words, and its second press.
    mockTables.credit_movements = [
      ...mockTables.credit_movements,
      { id: 'm-2', credit_id: 'lr-1', moved_on: '2026-11-03', kind: 'draw', amount: '5000.00' },
    ]
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Povlacenje jedan')])
    await drawOn('Povlacenje jedan', 'lr-1')
    await post(1)
    expect(banner()).toContain('03.11.2026. Povlacenje jedan: Linija A već ima kretanje od 5.000,00 EUR (povlačenje) na dan 03.11.2026. '
      + 'Ništa nije proknjiženo — pritisnite „Proknjiži“ ponovo da ga ipak upišete.')
    expect(mockInserted).toEqual([])

    await post(1)
    await screen.findByText('Uvoz je završen.')
    expect(inserted('credit_movements')).toHaveLength(1)
  })

  it('changing the stream away from Krediti clears the drawdown', async () => {
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Povlacenje jedan')])
    fireEvent.click(handle('Povlacenje jedan'))
    await waitFor(() => expect(drawdownSelect()).toBeTruthy())
    fireEvent.change(drawdownSelect(), { target: { value: 'lr-1' } })
    const streamSelect = () => Array.from(document.querySelectorAll('select'))
      .find(s => Array.from(s.options).some(o => o.text === 'Izaberite vrstu prihoda…')) as HTMLSelectElement
    await waitFor(() => expect(streamSelect().value).toBe(REVENUE_STREAM.loans))
    fireEvent.change(streamSelect(), { target: { value: REVENUE_STREAM.other } })
    await waitFor(() => expect(drawdownSelect().value).toBe(''))
    // And back on the loan stream, it is not quietly a drawdown again.
    fireEvent.change(streamSelect(), { target: { value: REVENUE_STREAM.loans } })
    expect(drawdownSelect().value).toBe('')
  })

  it('money that left the account cannot be a drawdown', async () => {
    // The select is only offered on an inflow; a row whose amount was moved
    // to the debit side after a line was chosen is refused by name.
    await importRows([inflow('03.11.2026', 'EUR', '5.000,00', 'Povlacenje jedan')])
    await drawOn('Povlacenje jedan', 'lr-1')
    fireEvent.click(handle('Povlacenje jedan'))
    const amounts = Array.from(document.querySelectorAll('input[type="number"]')) as HTMLInputElement[]
    // Duguje first, Potražuje second in the row editor.
    fireEvent.change(amounts[0], { target: { value: '5000' } })
    fireEvent.change(amounts[1], { target: { value: '' } })
    fireEvent.click(handle('Povlacenje jedan'))
    await post(1)

    expect(banner()).toContain('povlačenje sa revolving linije je uplata na račun, a ova stavka je isplata. Ništa nije proknjiženo.')
    expect(mockInserted).toEqual([])
  })
})
