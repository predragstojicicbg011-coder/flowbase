import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import BulkImport from './BulkImport'
import {
  SAMPLE_LINES, SAMPLE_COVER, SAMPLE_LINE_FILE_NAME, SAMPLE_COVER_FILE_NAME, win1250,
} from '../services/halcomStatement.fixture'
import { parseHalcomCover } from '../services/halcomStatement'
import { coverFromHalcom } from '../services/statementLines'

// ── The account a statement goes on ─────────────────────────────────────────
//
// Every row of a posted statement -- accepted, rejected or left waiting -- is
// written as a line on the company account it belongs to (record_statement),
// before any booking, and each bank-line booking points at its line. A
// Halcom file names its account; any other file is put on the account chosen
// among the bank's. A bank with no account in Settings posts as before.
// Every account, name and figure here is invented.

type Write = { table: string; op: string; payload: any }
const mockState = {
  tables: {} as Record<string, any[]>,
  writes: [] as Write[],
  /** An rpc's answer by name; record_statement answers one line per row by default. */
  rpc: {} as Record<string, (args: any) => { data: any; error: any }>,
  /** An insert refused: the error, or null to let it through. */
  insertError: (_table: string, _payload: any): any => null,
  /** While set, every rate (recognition) or every import key waits for it. */
  ratesGate: null as Promise<void> | null,
  hashGate: null as Promise<void> | null,
}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const b: any = {}
    for (const m of ['select', 'neq', 'in', 'is', 'gt', 'gte', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
    // Equality filters are honoured, so a query on the wrong column or value
    // finds nothing (the ownership checks of a post read by batch).
    const filters: [string, any][] = []
    b.eq = (column: string, value: any) => { filters.push([column, value]); return b }
    const found = () => (mockState.tables[table] || []).filter(r => filters.every(([c, v]) => r[c] === v))
    b.insert = (payload: any) => {
      mockState.writes.push({ table, op: 'insert', payload })
      const error = mockState.insertError(table, payload)
      // The row as written, with its new id, as the server hands it back.
      const rows = error ? null : ([] as any[]).concat(payload).map((p, i) => ({ ...p, id: `${table}-new-${mockState.writes.length}-${i}` }))
      const ins: any = {}
      ins.select = () => ins
      ins.single = async () => ({ data: rows ? rows[0] : null, error })
      ins.then = (ok: any, bad: any) => Promise.resolve({ data: rows, error }).then(ok, bad)
      return ins
    }
    b.update = () => b
    b.delete = () => b
    b.maybeSingle = async () => ({ data: found()[0] ?? null, error: null })
    b.single = b.maybeSingle
    b.then = (ok: any, bad: any) => Promise.resolve({ data: found(), error: null }).then(ok, bad)
    return b
  }
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: async (fn: string, args: any) => {
        mockState.writes.push({ table: fn, op: 'rpc', payload: args })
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
jest.mock('../contexts/SystemCategoriesContext', () => ({ useSystemCategories: () => ({}) }))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => {
    if (mockState.ratesGate) await mockState.ratesGate
    return { date, eurRate: 117.2, usdRate: 100, source: 'test' }
  },
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockState.tables.partners }))
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => [] }))
jest.mock('../utils/importHash', () => ({
  importRowHash: async (parts: unknown[]) => {
    if (mockState.hashGate) await mockState.hashGate
    return JSON.stringify(parts)
  },
}))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)

const account = (o: Record<string, any> = {}) => ({
  id: 'a1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer', account_number: '105-0000000000001-11',
  currency: 'RSD', is_primary: true, opening_balance: 0, opening_balance_set: false, ...o,
})
const HALCOM_ACCOUNT = account({ id: 'h1', account_number: '170-123456-11' })

beforeEach(() => {
  mockState.writes.length = 0
  mockState.rpc = {}
  mockState.insertError = () => null
  mockState.ratesGate = null
  mockState.hashGate = null
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  Object.assign(mockState.tables, {
    banks: [{ id: 'b1', name: 'Banka Primer', company_id: 'co', currency: 'RSD' }],
    company_bank_accounts: [],
    partners: [{ id: 'p1', name: 'Dobavljac Primer doo' }],
    partner_accounts: [],
    pl_categories: [], pl_subcategories: [], dept_subcategories: [], expense_descriptions: [], departments: [],
    v_invoice_status: [], transactions: [], credits: [], credit_installments: [],
    invoices: [], pl_splits: [], passthrough: [], import_logs: [],
    statement_lines: [], statement_bank_balances: [],
  })
})

const inserts = (table: string) => mockState.writes.filter(w => w.table === table && w.op === 'insert').map(w => w.payload)
const rpcs = (fn: string) => mockState.writes.filter(w => w.table === fn && w.op === 'rpc').map(w => w.payload)

const HEADER = 'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje'
const line = (cols: Record<number, string>) => Array.from({ length: 18 }, (_, i) => cols[i] ?? '').join('#')
const RAIFFEISEN = [
  HEADER,
  line({ 1: '03.11.2026', 2: '12', 3: 'RSD', 5: '1.500,00', 11: 'Dobavljac Primer doo', 12: 'Placanje robe' }),
  line({ 1: '04.11.2026', 2: '12', 3: 'RSD', 6: '9.000,00', 11: 'Kupac Primer doo', 12: 'Uplata kupca' }),
  line({ 1: '05.11.2026', 2: '12', 3: 'RSD', 5: '200,00', 11: 'Banka Primer', 12: 'Provizija' }),
].join('\n')

/** A file whose bytes are windows-1250, the way the domestic banks export it. */
const fileOf = (text: string, name: string) => {
  const file = new File([text], name, { type: 'text/plain' })
  const bytes = win1250(text)
  ;(file as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  return file
}
const HALCOM_FILES = () => [
  fileOf(SAMPLE_LINES.join('\r\n') + '\r\n', SAMPLE_LINE_FILE_NAME),
  fileOf(SAMPLE_COVER + '\r\n', SAMPLE_COVER_FILE_NAME),
]

const choose = async (files: File[], rows: number) => {
  render(<BulkImport onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Banka Primer')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files } })
  await screen.findByText(`Spremno stavki: ${rows}`)
}
const review = async () => {
  fireEvent.click(screen.getByText('📋 Pregledaj ručno'))
  await screen.findByText(/Samo za proveru/)
}
/** The row's own ✓ and ✕, in file order. */
const rowButton = (mark: '✓' | '✕', i: number) =>
  screen.getAllByText(mark).filter(el => el.tagName === 'BUTTON')[i]
const postButton = (n: number) => screen.getByText(`Proknjiži (${n})`).closest('button') as HTMLButtonElement
const post = async (n: number) => {
  await waitFor(() => expect(postButton(n)).not.toBeDisabled())
  fireEvent.click(postButton(n))
}
const accountSelect = () => screen.getByLabelText(/Račun firme/) as HTMLSelectElement

describe('a bank with no account in Settings', () => {
  it('a bank with no account posts as before: no lines, no account picker', async () => {
    // An account linked to a bank the import does not offer (another
    // company's) is not this bank's account either.
    mockState.tables.company_bank_accounts = [account({ bank_id: 'b-druge-firme' })]
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    expect(screen.getByText('Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.')).toBeInTheDocument()
    expect(screen.queryByLabelText(/Račun firme/)).toBeNull()
    await review()
    fireEvent.click(rowButton('✓', 0))
    expect(screen.getByText('Biće proknjiženo stavki: 1')).toBeInTheDocument()
    await post(1)
    await screen.findByText('Uvoz je završen.')

    expect(rpcs('record_statement')).toHaveLength(0)
    const tx = inserts('transactions')
    expect(tx).toHaveLength(1)
    expect(tx[0]).not.toHaveProperty('statement_line_id')
    const log = inserts('import_logs')
    expect(log).toHaveLength(1)
    expect(log[0]).not.toHaveProperty('company_account_id')
    expect(log[0].note).toBe('Proknjiženo stavki: 1')
  })
})

describe('a Halcom statement', () => {
  it('Halcom with its account: a line for every row, the cover, bookings linked', async () => {
    mockState.tables.company_bank_accounts = [HALCOM_ACCOUNT]
    await choose(HALCOM_FILES(), 3)
    expect(screen.getByText('Račun iz izvoda: 170-0000000123456-11 (RSD)')).toBeInTheDocument()
    expect(screen.queryByLabelText(/Račun firme/)).toBeNull()
    await review()
    fireEvent.click(rowButton('✓', 0))
    fireEvent.click(rowButton('✕', 1))
    expect(screen.getByText('Biće proknjiženo stavki: 1 · na stanje računa 170-0000000123456-11 ide redova izvoda: 3')).toBeInTheDocument()
    await post(1)
    await screen.findByText('Uvoz je završen.')

    const calls = rpcs('record_statement')
    expect(calls).toHaveLength(1)
    const args = calls[0]
    expect(args.p_company_account_id).toBe('h1')
    expect(args.p_import_batch_id).toBe('batch-1')
    expect(args.p_lines).toHaveLength(3)
    expect(args.p_lines.every((l: any) => l.date === '2026-10-10')).toBe(true)
    expect(args.p_lines.reduce((s: number, l: any) => s + l.amount, 0)).toBe(7500)
    // Halcom's own id of each line is its key (controller's ruling 1).
    expect(args.p_lines.map((l: any) => l.key)).toEqual(['halcom:9100000000000001', 'halcom:9100000000000002', 'halcom:9100000000000003'])
    expect(args.p_cover).toEqual({
      statement_number: '41', date: '2026-10-10', opening: 50000, closing: 57500,
      debit_total: 1500, credit_total: 9000, debit_count: 2, credit_count: 1,
    })
    const cover = coverFromHalcom(parseHalcomCover(SAMPLE_COVER)!, '41')
    expect(args.p_cover.closing).toBe(cover.closing)

    const tx = inserts('transactions')
    expect(tx).toHaveLength(1)
    expect(tx[0].statement_line_id).toBe('line-0')
    expect(tx[0].import_batch_id).toBe('batch-1')
    const log = inserts('import_logs')
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ company_account_id: 'h1', filing_ref: 'batch-1', date_from: '2026-10-10', date_to: '2026-10-10',
      note: 'Proknjiženo stavki: 1 · redova izvoda na računu: 3' })
    const order = mockState.writes.map(w => `${w.op}:${w.table}`)
    expect(order.indexOf('rpc:record_statement')).toBeLessThan(order.indexOf('insert:transactions'))
    expect(order.indexOf('insert:transactions')).toBeLessThan(order.indexOf('insert:import_logs'))
  })

  it('Halcom without its account refuses and names the number (Review Focus 2)', async () => {
    await choose(HALCOM_FILES(), 3)
    await review()
    expect(screen.getByText('Račun 170-0000000123456-11 iz izvoda nije među računima firme. Dodajte ga u Podešavanja → Profili firmi → Tekući računi i povežite sa bankom, pa ponovo učitajte izvod. Ništa nije proknjiženo.'))
      .toHaveAttribute('aria-live', 'polite')
    fireEvent.click(rowButton('✓', 0))
    expect(postButton(1)).toBeDisabled()
  })

  it('Halcom on an account of another bank refuses, naming that bank', async () => {
    mockState.tables.banks = [...mockState.tables.banks, { id: 'b2', name: 'Druga banka Primer', company_id: 'co', currency: 'RSD' }]
    mockState.tables.company_bank_accounts = [{ ...HALCOM_ACCOUNT, bank_id: 'b2' }]
    await choose(HALCOM_FILES(), 3)
    await review()
    expect(screen.getByText('Račun 170-0000000123456-11 je u Podešavanjima vezan za banku Druga banka Primer. Izaberite tu banku pa ponovo učitajte izvod. Ništa nije proknjiženo.')).toBeInTheDocument()
  })

  it('importing the file again: already imported rows get no line; a row only recorded before is booked on its line (Review Focus 1)', async () => {
    mockState.tables.company_bank_accounts = [HALCOM_ACCOUNT]
    mockState.tables.transactions = ['9100000000000001', '9100000000000002'].map(id => ({
      import_hash: JSON.stringify(['co', 'b1', `halcom:${id}`]),
    }))
    mockState.rpc.record_statement = () => ({ data: { ids: ['line-existing'], inserted: 0 }, error: null })
    await choose(HALCOM_FILES(), 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    expect(screen.getByText('Biće proknjiženo stavki: 1 · na stanje računa 170-0000000123456-11 ide redova izvoda: 1')).toBeInTheDocument()
    await post(1)
    await screen.findByText('Uvoz je završen.')

    const args = rpcs('record_statement')[0]
    expect(args.p_lines.map((l: any) => l.key)).toEqual(['halcom:9100000000000003'])
    const tx = inserts('transactions')
    expect(tx).toHaveLength(1)
    expect(tx[0].statement_line_id).toBe('line-existing')
    expect(inserts('import_logs')[0].note).toBe('Proknjiženo stavki: 1 · redova izvoda na računu: 0')
  })
})

describe('two accounts at one bank', () => {
  it('two RSD accounts at the bank: nothing preselected, posting refused until one is chosen (Review Focus 5)', async () => {
    mockState.tables.company_bank_accounts = [account(), account({ id: 'a2', account_number: '105-0000000000002-22' })]
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    expect(accountSelect().value).toBe('')
    expect(screen.getByDisplayValue('Izaberite račun…')).toBe(accountSelect())
    expect(Array.from(accountSelect().options).map(o => o.textContent))
      .toEqual(['Izaberite račun…', '105-0000000000001-11 · RSD', '105-0000000000002-22 · RSD'])
    await review()
    expect(screen.getByText('Izaberite račun firme na koji ide ovaj izvod. Ništa nije proknjiženo.')).toBeInTheDocument()
    fireEvent.click(rowButton('✓', 0))
    expect(postButton(1)).toBeDisabled()

    fireEvent.change(accountSelect(), { target: { value: 'a2' } })
    expect(screen.queryByText('Izaberite račun firme na koji ide ovaj izvod. Ništa nije proknjiženo.')).toBeNull()
    expect(postButton(1)).not.toBeDisabled()
    await post(1)
    await screen.findByText('Uvoz je završen.')
    expect(rpcs('record_statement')[0].p_company_account_id).toBe('a2')
    // Not Halcom: each line keeps its own date and is keyed by the row's import key.
    expect(rpcs('record_statement')[0].p_lines.map((l: any) => [l.date, l.amount, l.statement_number]))
      .toEqual([['2026-11-03', -1500, '12'], ['2026-11-04', 9000, '12'], ['2026-11-05', -200, '12']])
    expect(rpcs('record_statement')[0].p_lines[0].key).toBe(inserts('transactions')[0].import_hash)
    expect(rpcs('record_statement')[0].p_cover).toBeNull()
    expect(inserts('import_logs')[0]).toMatchObject({ company_account_id: 'a2', date_from: '2026-11-03', date_to: '2026-11-05' })
  })

  it('an EUR statement is never put on the RSD account', async () => {
    mockState.tables.company_bank_accounts = [account()]
    await choose([fileOf(RAIFFEISEN.replace(/#RSD#/g, '#EUR#'), 'izvod.txt')], 3)
    expect(accountSelect().value).toBe('')
    fireEvent.change(accountSelect(), { target: { value: 'a1' } })
    await review()
    expect(screen.getByText('Račun 105-0000000000001-11 vodi se u valuti RSD, a izvod je u EUR. Ništa nije proknjiženo.')).toBeInTheDocument()
  })
})

describe('a statement of only rejected rows', () => {
  it('a statement of only rejected rows writes its lines and its record (Review Focus 4)', async () => {
    mockState.tables.company_bank_accounts = [account()]
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await waitFor(() => expect(accountSelect().value).toBe('a1'))
    await review()
    fireEvent.click(screen.getByText('✕ Odbij sve'))
    expect(screen.getByText('Biće proknjiženo stavki: 0 · na stanje računa 105-0000000000001-11 ide redova izvoda: 3')).toBeInTheDocument()
    await post(0)
    await screen.findByText('Uvoz je završen.')

    expect(rpcs('record_statement')).toHaveLength(1)
    expect(rpcs('record_statement')[0].p_lines).toHaveLength(3)
    expect(inserts('transactions')).toHaveLength(0)
    expect(inserts('passthrough')).toHaveLength(0)
    const log = inserts('import_logs')
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({ company_account_id: 'a1', row_count: 0, note: 'Proknjiženo stavki: 0 · redova izvoda na računu: 3' })
  })

  it('a bank with no account cannot post a statement of only rejected rows', async () => {
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✕ Odbij sve'))
    expect(postButton(0)).toBeDisabled()
  })
})

describe('posting again what is already on the account (controller ruling 4)', () => {
  it('writes no statement record when the post wrote nothing at all, and says so', async () => {
    mockState.tables.company_bank_accounts = [account()]
    mockState.rpc.record_statement = (args: any) => ({ data: { ids: args.p_lines.map((_: any, i: number) => 'old-' + i), inserted: 0 }, error: null })
    // Nothing of this batch: every line belongs to the statement posted before.
    mockState.tables.statement_lines = [{ id: 'old-0', import_batch_id: 'batch-earlier' }]
    mockState.tables.statement_bank_balances = [{ id: 'c-0', import_batch_id: 'batch-earlier' }]
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✕ Odbij sve'))
    await post(0)
    await screen.findByText('Uvoz je završen.')
    expect(rpcs('record_statement')).toHaveLength(1)
    expect(inserts('import_logs')).toHaveLength(0)
    expect(screen.getByText('Svi redovi ovog izvoda već su na računu 105-0000000000001-11, a nijedna stavka nije proknjižena, pa uvoz nije zapisan.')).toBeInTheDocument()
  })

  it('records it when the post took over the lines of an unfinished one, so "Obriši izvod" can delete them', async () => {
    mockState.tables.company_bank_accounts = [account()]
    mockState.rpc.record_statement = (args: any) => ({ data: { ids: args.p_lines.map((_: any, i: number) => 'old-' + i), inserted: 0 }, error: null })
    // record_statement moved them to this batch (adopt_orphan_statement_row).
    mockState.tables.statement_lines = [{ id: 'old-0', import_batch_id: 'batch-1' }]
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✕ Odbij sve'))
    await post(0)
    await screen.findByText('Uvoz je završen.')
    expect(inserts('import_logs')).toHaveLength(1)
    expect(inserts('import_logs')[0]).toMatchObject({ filing_ref: 'batch-1', company_account_id: 'a1' })
  })
})

describe('when something fails', () => {
  it('a failed line write books nothing', async () => {
    mockState.tables.company_bank_accounts = [account()]
    mockState.rpc.record_statement = () => ({ data: null, error: { message: 'neki razlog' } })
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    expect((await screen.findByRole('alert')).textContent).toBe('⚠️ Redovi izvoda nisu zapisani: neki razlog. Ništa nije proknjiženo.')
    expect(inserts('transactions')).toHaveLength(0)
    expect(inserts('import_logs')).toHaveLength(0)
  })

  it('a booking refused partway takes back the bookings and the lines, and records no statement (controller ruling 2)', async () => {
    mockState.tables.company_bank_accounts = [account()]
    let n = 0
    mockState.insertError = (table) => table === 'transactions' && ++n === 2 ? { message: 'veza je prekinuta' } : null
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    expect((await screen.findByRole('alert')).textContent).toBe('⚠️ Knjiženje je prekinuto: veza je prekinuta. Ništa nije proknjiženo.')
    expect(rpcs('delete_statement_cascade')).toEqual([{ p_batch_id: 'batch-1', p_deleted_by: null }])
    expect(rpcs('abandon_statement_batch')).toEqual([{ p_batch: 'batch-1' }])
    const order = mockState.writes.map(w => `${w.op}:${w.table}`)
    expect(order.indexOf('rpc:delete_statement_cascade')).toBeLessThan(order.indexOf('rpc:abandon_statement_batch'))
    expect(inserts('import_logs')).toHaveLength(0)
    // Back on the review, to post again.
    expect(postButton(3)).not.toBeDisabled()
  })

  it('a refusal before the first booking gives up only the lines', async () => {
    mockState.tables.company_bank_accounts = [account()]
    mockState.insertError = (table) => table === 'transactions' ? { message: 'odbijeno' } : null
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    expect((await screen.findByRole('alert')).textContent).toBe('⚠️ Knjiženje je prekinuto: odbijeno. Ništa nije proknjiženo.')
    expect(rpcs('delete_statement_cascade')).toHaveLength(0)
    expect(rpcs('abandon_statement_batch')).toEqual([{ p_batch: 'batch-1' }])
  })

  // An administrative assistant may post but not delete a statement: the
  // statement delete refuses, abandon then refuses the batch it left booked.
  // The client cannot see the role; it sees these two refusals.
  const assistantRefusals = () => {
    mockState.rpc.delete_statement_cascade = () => ({ data: null, error: { message: 'Samo administrator ili vlasnik može da obriše izvod.' } })
    mockState.rpc.abandon_statement_batch = () => ({ data: null, error: { message: 'Izvod je već proknjižen; briše se preko „Obriši izvod“. Ništa nije obrisano.' } })
  }
  const failSecondBooking = () => {
    let n = 0
    mockState.insertError = (table) => table === 'transactions' && ++n === 2 ? { message: 'veza je prekinuta' } : null
  }

  it('an assistant\'s post that fails partway is recorded anyway, so an administrator or owner can delete it (ruling on concern 1)', async () => {
    mockState.tables.company_bank_accounts = [account()]
    failSecondBooking()
    assistantRefusals()
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    expect((await screen.findByRole('alert')).textContent).toBe('⚠️ Knjiženje je prekinuto: veza je prekinuta. Već upisano nije moglo da se ukloni: '
      + 'Samo administrator ili vlasnik može da obriše izvod. Izvod je već proknjižen; briše se preko „Obriši izvod“. Ništa nije obrisano. '
      + 'Izvod je zato proknjižen samo delimično i zapisan je među prethodnim uvozima: administrator ili vlasnik treba da ga obriše preko „Obriši izvod“, a zatim da se izvod ponovo proknjiži.')
    const log = inserts('import_logs')
    expect(log).toHaveLength(1)
    expect(log[0]).toMatchObject({
      filing_ref: 'batch-1', company_account_id: 'a1', row_count: 1, date_from: '2026-11-03', date_to: '2026-11-05',
      note: 'Knjiženje prekinuto, izvod je proknjižen samo delimično (stavki: 1) · redova izvoda na računu: 3',
    })
    // The record comes after the attempts to take the post back.
    const order = mockState.writes.map(w => `${w.op}:${w.table}`)
    expect(order.indexOf('rpc:abandon_statement_batch')).toBeLessThan(order.indexOf('insert:import_logs'))
  })

  it('a record that cannot be written either is said too', async () => {
    mockState.tables.company_bank_accounts = [account()]
    failSecondBooking()
    assistantRefusals()
    const refuseBooking = mockState.insertError
    mockState.insertError = (table, payload) => table === 'import_logs' ? { message: 'zapis odbijen' } : refuseBooking(table, payload)
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    expect((await screen.findByRole('alert')).textContent).toBe('⚠️ Knjiženje je prekinuto: veza je prekinuta. Već upisano nije moglo da se ukloni: '
      + 'Samo administrator ili vlasnik može da obriše izvod. Izvod je već proknjižen; briše se preko „Obriši izvod“. Ništa nije obrisano. '
      + 'Izvod je zato proknjižen samo delimično, a ni zapis o uvozu nije upisan: zapis odbijen. '
      + 'Administrator ili vlasnik treba da ukloni već proknjižene stavke, a zatim da se izvod ponovo proknjiži.')
    expect(inserts('import_logs')).toHaveLength(1)
  })

  it('a post taken back in full writes no record', async () => {
    mockState.tables.company_bank_accounts = [account()]
    failSecondBooking()
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    await screen.findByRole('alert')
    expect(inserts('import_logs')).toHaveLength(0)
  })

  it('a bank with no account: a refused booking is still taken back, and nothing is abandoned', async () => {
    let n = 0
    mockState.insertError = (table) => table === 'transactions' && ++n === 2 ? { message: 'veza je prekinuta' } : null
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    expect((await screen.findByRole('alert')).textContent).toBe('⚠️ Knjiženje je prekinuto: veza je prekinuta. Ništa nije proknjiženo.')
    expect(rpcs('delete_statement_cascade')).toHaveLength(1)
    expect(rpcs('abandon_statement_batch')).toHaveLength(0)
  })
})

describe('fix round 1', () => {
  /** A record_statement that remembers its lines by key, per account, as the database does. */
  const linesOnTheAccount = () => {
    const byKey = new Map<string, string>()
    mockState.rpc.record_statement = (args: any) => {
      let inserted = 0
      const ids = args.p_lines.map((l: any) => {
        const k = args.p_company_account_id + '|' + l.key
        if (!byKey.has(k)) { byKey.set(k, 'L' + (byKey.size + 1)); inserted++ }
        return byKey.get(k)
      })
      return { data: { ids, inserted }, error: null }
    }
  }
  const loadBeforeTheBank = async (text: string) => {
    render(<BulkImport onClose={() => {}} onImported={() => {}} />)
    const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
    await screen.findByText('Banka Primer')
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [fileOf(text, 'izvod.txt')] } })
    await screen.findByText('Spremno stavki: 3')
    fireEvent.change(bankSelect, { target: { value: 'b1' } })
    // The review opens once the rows are keyed for the bank.
    await waitFor(() => expect(screen.getByText('📋 Pregledaj ručno').closest('button')).not.toBeDisabled())
  }

  it('a file read before the bank is chosen: each row its own key and line, and posting it again writes no line twice (Important 1)', async () => {
    mockState.tables.company_bank_accounts = [account()]
    linesOnTheAccount()
    await loadBeforeTheBank(RAIFFEISEN)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    await screen.findByText('Uvoz je završen.')

    const first = rpcs('record_statement')[0].p_lines.map((l: any) => l.key)
    expect(first).toHaveLength(3)
    expect(new Set(first).size).toBe(3)
    const tx = inserts('transactions')
    expect(tx.map(t => t.import_hash)).toEqual(first)
    expect(first.every((k: string) => k.includes('"b1"'))).toBe(true)
    expect(tx.map(t => t.statement_line_id)).toEqual(['L1', 'L2', 'L3'])

    // The same file again, its first row now booked: the other two answer
    // their own lines, nothing new is written.
    cleanup()
    mockState.writes.length = 0
    mockState.tables.transactions = [{ import_hash: first[0] }]
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(2)
    await screen.findByText('Uvoz je završen.')
    expect(rpcs('record_statement')[0].p_lines.map((l: any) => l.key)).toEqual(first.slice(1))
    expect(inserts('transactions').map(t => t.statement_line_id)).toEqual(['L2', 'L3'])
    expect(inserts('import_logs')[0].note).toBe('Proknjiženo stavki: 2 · redova izvoda na računu: 0')
  })

  it('a new file that cannot be read takes the Halcom rows with it (Important 2)', async () => {
    mockState.tables.company_bank_accounts = [HALCOM_ACCOUNT, account({ id: 'a1' })]
    await choose(HALCOM_FILES(), 3)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [fileOf('ovo nije izvod', 'beleska.txt')] } })
    expect(await screen.findByText(/Nepoznat format fajla/)).toBeInTheDocument()
    expect(screen.getByText('Otpremite fajl da biste počeli')).toBeInTheDocument()
    expect(screen.getByText('📋 Pregledaj ručno').closest('button')).toBeDisabled()
  })

  it('a Halcom file whose own account cannot be read is refused, not put on a chosen account (Minor 4)', async () => {
    mockState.tables.company_bank_accounts = [account()]
    const noOwn = SAMPLE_LINES.map(l => l.slice(0, 72) + '0'.repeat(18) + l.slice(90))
    await choose([fileOf(noOwn.join('\r\n') + '\r\n', SAMPLE_LINE_FILE_NAME)], 3)
    const why = 'Iz Halcom izvoda ne može da se pročita račun firme. Izvezite izvod ponovo iz Hal E-Bank-a i učitajte oba fajla.'
    expect(screen.getByText(why)).toBeInTheDocument()
    expect(screen.queryByLabelText(/Račun firme/)).toBeNull()
    await review()
    expect(screen.getByText(why + ' Ništa nije proknjiženo.')).toBeInTheDocument()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    expect(postButton(3)).toBeDisabled()
  })

  it('a Halcom account shows its own currency (Minor 6)', async () => {
    mockState.tables.company_bank_accounts = [{ ...HALCOM_ACCOUNT, currency: 'EUR' }]
    await choose(HALCOM_FILES(), 3)
    expect(screen.getByText('Račun iz izvoda: 170-0000000123456-11 (EUR)')).toBeInTheDocument()
  })

  it('an account chosen before the file is kept (Minor 1)', async () => {
    mockState.tables.company_bank_accounts = [account(), account({ id: 'a2', account_number: '105-0000000000002-22' })]
    render(<BulkImport onClose={() => {}} onImported={() => {}} />)
    const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
    await screen.findByText('Banka Primer')
    fireEvent.change(bankSelect, { target: { value: 'b1' } })
    await waitFor(() => expect(screen.getByLabelText(/Račun firme/)).toBeInTheDocument())
    fireEvent.change(accountSelect(), { target: { value: 'a2' } })
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [fileOf(RAIFFEISEN, 'izvod.txt')] } })
    await screen.findByText('Spremno stavki: 3')
    await review()
    expect(accountSelect().value).toBe('a2')
    expect(screen.queryByText(/Izaberite račun firme/)).toBeNull()
  })

  it('a refused statement record is said, not called a finished import (Important 3)', async () => {
    mockState.tables.company_bank_accounts = [account()]
    mockState.insertError = (table) => table === 'import_logs' ? { message: 'zapis odbijen' } : null
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(rowButton('✓', 0))
    await post(1)
    expect(await screen.findByText('Uvoz nije zapisan.')).toBeInTheDocument()
    expect(screen.queryByText('Uvoz je završen.')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe('Proknjiženo stavki: 1 i zapisano redova izvoda na računu 105-0000000000001-11: 3, '
      + 'ali zapis o uvozu nije upisan: zapis odbijen. Izvod se zato ne vidi među prethodnim uvozima i ne može da se obriše preko „Obriši izvod“. '
      + 'Administrator ili vlasnik treba da ukloni već proknjižene stavke, a zatim da se izvod ponovo proknjiži.')
  })

  it('a post whose every booking was already there says it booked none (Minor 2)', async () => {
    mockState.tables.company_bank_accounts = [account()]
    mockState.rpc.record_statement = (args: any) => ({ data: { ids: args.p_lines.map((_: any, i: number) => 'old-' + i), inserted: 0 }, error: null })
    mockState.insertError = (table) => table === 'transactions' ? { message: 'duplicate key', code: '23505' } : null
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    await review()
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    await screen.findByText('Uvoz je završen.')
    expect(screen.getByText(/Proknjiženo stavki: 0\./)).toBeInTheDocument()
    expect(screen.getByText(/Preskočeno: 3\./)).toBeInTheDocument()
    expect(screen.getByText('Svi redovi ovog izvoda već su na računu 105-0000000000001-11, a nijedna stavka nije proknjižena, pa uvoz nije zapisan.')).toBeInTheDocument()
  })
})

describe('fix round 2: the keys and recognition', () => {
  /** A gate the test opens by hand. */
  const gate = () => { let open = () => {}; const p = new Promise<void>(r => { open = r }); return { p, open } }
  const upload = (text: string) => {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [fileOf(text, 'izvod.txt')] } })
  }
  const button = (label: string) => screen.getByText(label).closest('button') as HTMLButtonElement

  it('review and recognition wait for the keys of the chosen bank (Minor 2)', async () => {
    mockState.tables.company_bank_accounts = [account()]
    render(<BulkImport onClose={() => {}} onImported={() => {}} />)
    const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
    await screen.findByText('Banka Primer')
    upload(RAIFFEISEN)
    await screen.findByText('Spremno stavki: 3')
    const keys = gate()
    mockState.hashGate = keys.p
    fireEvent.change(bankSelect, { target: { value: 'b1' } })
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    // Chosen, not yet keyed: neither way to the review is open.
    expect(button('📋 Pregledaj ručno')).toBeDisabled()
    expect(button('🔎 Prepoznaj i pregledaj')).toBeDisabled()
    await act(async () => { keys.open() })
    await waitFor(() => expect(button('📋 Pregledaj ručno')).not.toBeDisabled())
    expect(button('🔎 Prepoznaj i pregledaj')).not.toBeDisabled()
  })

  it('a bank changed while recognition runs: the rows keep the new keys and can be posted (Important)', async () => {
    mockState.tables.banks = [...mockState.tables.banks, { id: 'b2', name: 'Druga banka Primer', company_id: 'co', currency: 'RSD' }]
    mockState.tables.company_bank_accounts = [account(), account({ id: 'a2', bank_id: 'b2', account_number: '105-0000000000002-22' })]
    await choose([fileOf(RAIFFEISEN, 'izvod.txt')], 3)
    const rates = gate()
    mockState.ratesGate = rates.p
    fireEvent.click(button('🔎 Prepoznaj i pregledaj'))
    // Recognition waits for its rates; meanwhile the bank changes and the
    // rows are keyed again for it.
    fireEvent.change(screen.getByDisplayValue('Banka Primer'), { target: { value: 'b2' } })
    await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    await act(async () => { rates.open() })
    await screen.findByText(/Samo za proveru/)
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await post(3)
    await screen.findByText('Uvoz je završen.')

    const tx = inserts('transactions')
    expect(tx).toHaveLength(3)
    expect(tx.every(t => t.import_hash.includes('"b2"') && t.bank_id === 'b2')).toBe(true)
    const lines = rpcs('record_statement')[0]
    expect(lines.p_company_account_id).toBe('a2')
    expect(lines.p_lines.map((l: any) => l.key)).toEqual(tx.map(t => t.import_hash))
  })
})
