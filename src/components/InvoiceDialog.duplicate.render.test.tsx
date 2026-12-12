import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import InvoiceDialog from './InvoiceDialog'
import { draftFromInvoice } from '../services/duplicateInvoice'

// A duplicate opens the dialog as a NEW invoice: a draft without an id, the
// original's split lines handed in beside it (they load only by id), and
// today's NBS rates fetched for the new date. Names and numbers are invented.

const mockState = {
  inserted: [] as { table: string; payload: any }[],
  updated: [] as { table: string; payload: any }[],
  rpcs: [] as { name: string; args: any }[],
}

function mockQuery(table: string) {
  const result = () => {
    if (table === 'pl_categories') return { data: [{ id: 'c1', name: 'Materijal', type: 'expense', sort_order: 1 }], error: null }
    if (table === 'departments') return { data: [{ id: 'd1', name: 'Uprava', sort_order: 1 }], error: null }
    return { data: [], error: null }
  }
  const q: any = {}
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'gt', 'order', 'range', 'limit']) q[m] = () => q
  q.insert = (payload: any) => {
    mockState.inserted.push({ table, payload })
    const ins: any = {}
    ins.select = () => ins
    ins.single = async () => ({ data: { id: `${table}-new`, ...payload }, error: null })
    return ins
  }
  q.update = (payload: any) => {
    mockState.updated.push({ table, payload })
    const u: any = {}
    for (const m of ['eq', 'in', 'select']) u[m] = () => u
    u.then = (ok: any, bad: any) => Promise.resolve({ data: [{ id: 'updated' }], error: null }).then(ok, bad)
    return u
  }
  q.maybeSingle = async () => result()
  q.single = async () => result()
  q.then = (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad)
  return q
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (t: string) => mockQuery(t),
    rpc: (name: string, args: any) => {
      mockState.rpcs.push({ name, args })
      return Promise.resolve({ data: null, error: null })
    },
  },
}))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'co1', name: 'Firma', currencies: ['RSD', 'EUR', 'USD'] }], defaultCompany: { id: 'co1', name: 'Firma' }, showPicker: false }),
}))
jest.mock('../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [] }) }))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [{ id: 'p1', name: 'Lipa Primer doo' }] }))
jest.mock('../services/quickFillStore', () => ({ fetchScripts: async () => [], saveScript: async () => ({}), whyNotSavable: () => null }))
jest.mock('../services/saveSplits', () => ({
  loadSplits: jest.fn(),
  saveSplits: jest.fn(),
}))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: jest.fn(),
}))
// The split editor shows the lines it is given, so the test can read them.
jest.mock('./SplitEditor', () => (props: any) => (
  <div>
    <div>{`Podela: ${props.lines.length}`}</div>
    {props.lines.map((l: any) => <div key={l.key}>{`stavka ${l.amount} ${l.pl_category}`}</div>)}
  </div>
))
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)

const splits = () => jest.requireMock('../services/saveSplits') as { loadSplits: jest.Mock; saveSplits: jest.Mock }
const getBookRates = () => (jest.requireMock('../services/bookAmounts') as { getBookRates: jest.Mock }).getBookRates

beforeEach(() => {
  mockState.inserted = []
  mockState.updated = []
  mockState.rpcs = []
  // CRA resets every mock before each test, implementations included.
  splits().loadSplits.mockResolvedValue([])
  splits().saveSplits.mockImplementation(async (_c: any, _s: string, _id: string, _p: any, lines: any[]) =>
    ({ ok: true, lines: lines.length, message: '' }))
  getBookRates().mockResolvedValue({ date: '2026-12-11', eurRate: 117.2, usdRate: 100.5, source: 'NBS' })
})

/** A saved bill of last month, as the ledger holds it. */
const original = (over: Record<string, unknown> = {}) => ({
  id: 'inv-old', company_id: 'co1', partner_id: 'p1', partners: { name: 'Lipa Primer doo' },
  invoice_number: 'LP-118/26', reference_number: 'LP-118/26',
  invoice_date: '2026-11-11', due_date: '2026-11-26', type: 'expense', document_type: 'invoice',
  currency: 'RSD', amount: 1000, exchange_rate: 1, eur_rate: 117.1, amount_rsd: 1000, amount_eur: 8.54,
  pl_impact: true, pl_category: 'Materijal', department: 'Uprava',
  ...over,
})

/** What Duplicate hands the dialog: the original, without its id, dated today. */
const duplicate = (over: Record<string, unknown> = {}) =>
  draftFromInvoice(original(over), '2026-12-11')

const splitRow = (amount: number, sort_order: number) => ({
  amount, amount_rsd: amount, amount_eur: 0, pl_category: 'Materijal', pl_subcategory: null,
  department: 'Uprava', project_id: null, cf_type: null, note: null, sort_order,
})

const next = () => fireEvent.click(screen.getByText('Dalje'))

describe('the invoice dialog, opened on a duplicate', () => {
  it('is a new invoice: titled and posted as one', async () => {
    render(<InvoiceDialog invoice={duplicate()} onClose={() => {}} />)
    expect(await screen.findByText('Nova faktura')).toBeInTheDocument()
    expect(screen.queryByText('Izmena fakture')).toBeNull()
    await screen.findByDisplayValue('Lipa Primer doo')
    next(); next(); next()
    await screen.findAllByText(/Korak 4 od 4/)
    expect(screen.getByText('Proknjiži fakturu')).toBeInTheDocument()
    expect(screen.queryByText('Sačuvaj izmene')).toBeNull()
  })

  it('starts from the given split lines when the draft has no id', async () => {
    const draft = duplicate()
    expect(draft.id).toBeUndefined()
    render(<InvoiceDialog invoice={draft} initialSplits={[splitRow(600, 0), splitRow(400, 1)]} fetchRateOnOpen onClose={() => {}} />)
    await screen.findByDisplayValue('Lipa Primer doo')
    // The rate the post needs is fetched for the new date.
    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(1))
    next(); next()
    await screen.findAllByText(/Korak 3 od 4/)

    expect(await screen.findByText('Podela: 2')).toBeInTheDocument()
    expect(screen.getByText('stavka 600 Materijal')).toBeInTheDocument()
    expect(screen.getByText('stavka 400 Materijal')).toBeInTheDocument()
    // A draft has no id to load a split by.
    expect(splits().loadSplits).not.toHaveBeenCalled()

    next()
    await screen.findAllByText(/Korak 4 od 4/)
    fireEvent.click(screen.getByText('Proknjiži fakturu'))

    await waitFor(() => expect(splits().saveSplits).toHaveBeenCalledTimes(1))
    const [, source, id, parent, lines] = splits().saveSplits.mock.calls[0]
    expect(source).toBe('invoice')
    expect(id).toBe('invoices-new')
    expect(parent).toMatchObject({ amount: 1000, currency: 'RSD' })
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ amount: 600, pl_category: 'Materijal', department: 'Uprava' })
    expect(lines[1]).toMatchObject({ amount: 400, pl_category: 'Materijal', department: 'Uprava' })
    expect(mockState.inserted.filter(i => i.table === 'invoices')).toHaveLength(1)
    expect(mockState.updated.filter(u => u.table === 'invoices')).toHaveLength(0)
  })

  it("fetches today's NBS rates on open when asked", async () => {
    const draft = duplicate({ currency: 'EUR', amount: 250, exchange_rate: 117.1, eur_rate: 117.1 })
    expect(draft.exchange_rate).toBeNull()
    expect(draft.eur_rate).toBeNull()
    render(<InvoiceDialog invoice={draft} fetchRateOnOpen onClose={() => {}} />)

    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(1))
    expect(getBookRates()).toHaveBeenCalledWith('2026-12-11')

    await screen.findByDisplayValue('Lipa Primer doo')
    next()
    expect(await screen.findByDisplayValue('117.2')).toBeInTheDocument()
  })

  it('does not fetch on open without the prop', async () => {
    render(<InvoiceDialog invoice={duplicate({ currency: 'EUR' })} onClose={() => {}} />)
    // The partner's name arrives with the loaded lists, after every effect of
    // the draft's own values has run.
    await screen.findByDisplayValue('Lipa Primer doo')
    // Nor when the date changes: a plain new invoice is fetched by hand.
    fireEvent.change(screen.getByDisplayValue('2026-12-11'), { target: { value: '2026-12-01' } })
    next()
    await screen.findAllByText(/Korak 2 od 4/)
    expect(getBookRates()).not.toHaveBeenCalled()
    expect(screen.queryByDisplayValue('117.2')).toBeNull()
  })

  /** NBS rates by date: the day asked for is the one shown. */
  const ratesByDate = () => getBookRates().mockImplementation(async (date: string) => ({
    date, eurRate: date === '2026-12-01' ? 117.5 : 117.2, usdRate: date === '2026-12-01' ? 101.5 : 100.5, source: 'NBS',
  }))

  /** A USD invoice shows two rate boxes: its own, and the EUR one. */
  const usdBox = () => screen.getByPlaceholderText('Kliknite Preuzmi') as HTMLInputElement
  const eurBox = () => screen.getByLabelText('RSD za 1 EUR') as HTMLInputElement

  it('empties both rate boxes when a re-fetch for a changed date fails', async () => {
    ratesByDate()
    getBookRates().mockImplementationOnce(async (date: string) => ({ date, eurRate: 117.2, usdRate: 100.5, source: 'NBS' }))
    getBookRates().mockRejectedValueOnce(new Error('Nema kursa NBS za 2026-12-01'))
    render(<InvoiceDialog invoice={duplicate({ currency: 'USD' })} fetchRateOnOpen onClose={() => {}} />)
    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(1))
    fireEvent.change(await screen.findByDisplayValue('2026-12-11'), { target: { value: '2026-12-01' } })

    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(2))
    next()
    await screen.findAllByText(/Korak 2 od 4/)
    // The earlier date's rates are not kept: validation asks for the rate.
    await waitFor(() => expect(usdBox().value).toBe(''))
    expect(eurBox().value).toBe('')
  })

  it('stops only the re-fetch of the box typed by hand', async () => {
    ratesByDate()
    render(<InvoiceDialog invoice={duplicate({ currency: 'USD' })} fetchRateOnOpen onClose={() => {}} />)
    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(1))
    await screen.findByDisplayValue('Lipa Primer doo')
    next()
    await waitFor(() => expect(usdBox().value).toBe('100.5'))
    fireEvent.change(eurBox(), { target: { value: '118.4' } })
    fireEvent.click(screen.getByText('Nazad'))
    fireEvent.change(await screen.findByDisplayValue('2026-12-11'), { target: { value: '2026-12-01' } })

    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(2))
    expect(getBookRates()).toHaveBeenLastCalledWith('2026-12-01')
    next()
    // The USD rate follows the new date; the EUR rate stays as typed.
    await waitFor(() => expect(usdBox().value).toBe('101.5'))
    expect(eurBox().value).toBe('118.4')
  })

  it('fetches again for a date changed after the open', async () => {
    ratesByDate()
    render(<InvoiceDialog invoice={duplicate()} fetchRateOnOpen onClose={() => {}} />)
    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(1))
    fireEvent.change(await screen.findByDisplayValue('2026-12-11'), { target: { value: '2026-12-01' } })

    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(2))
    expect(getBookRates()).toHaveBeenLastCalledWith('2026-12-01')
    next()
    expect(await screen.findByDisplayValue('117.5')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('117.2')).toBeNull()
  })

  it('fetches again for a currency changed after the open', async () => {
    ratesByDate()
    render(<InvoiceDialog invoice={duplicate()} fetchRateOnOpen onClose={() => {}} />)
    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(1))
    await screen.findByDisplayValue('Lipa Primer doo')
    fireEvent.change(screen.getByDisplayValue('RSD'), { target: { value: 'EUR' } })

    await waitFor(() => expect(getBookRates()).toHaveBeenCalledTimes(2))
    expect(getBookRates()).toHaveBeenLastCalledWith('2026-12-11')
    next()
    // The RSD draft's own rate was 1: the EUR box holds the EUR rate instead.
    expect((screen.getByPlaceholderText('Kliknite Preuzmi') as HTMLInputElement).value).toBe('117.2')
  })

  it('leaves a rate typed by hand alone when the date changes', async () => {
    ratesByDate()
    render(<InvoiceDialog invoice={duplicate()} fetchRateOnOpen onClose={() => {}} />)
    await screen.findByDisplayValue('Lipa Primer doo')
    next()
    fireEvent.change(await screen.findByDisplayValue('117.2'), { target: { value: '118.4' } })
    fireEvent.click(screen.getByText('Nazad'))
    fireEvent.change(await screen.findByDisplayValue('2026-12-11'), { target: { value: '2026-12-01' } })
    next()

    expect(await screen.findByDisplayValue('118.4')).toBeInTheDocument()
    expect(getBookRates()).toHaveBeenCalledTimes(1)
  })

  it('does not fetch on open for an edit, even when asked', async () => {
    render(<InvoiceDialog invoice={original({ currency: 'EUR', exchange_rate: 117.1, eur_rate: 117.1 })} fetchRateOnOpen onClose={() => {}} />)
    expect(await screen.findByText('Izmena fakture')).toBeInTheDocument()
    await screen.findByDisplayValue('Lipa Primer doo')
    fireEvent.change(screen.getByDisplayValue('2026-11-11'), { target: { value: '2026-11-12' } })
    next()
    expect(await screen.findByDisplayValue('117.1')).toBeInTheDocument()
    expect(getBookRates()).not.toHaveBeenCalled()
  })
})

describe('the invoice dialog, saving a duplicate of a spread or planned bill', () => {
  const settings = ['spread_months', 'spread_start', 'spread_muted_tx_ids', 'spread_later_muted_tx_ids',
    'spread_lifted_bills', 'spread_prior_pl', 'plan_count', 'plan_first_due', 'plan_day']

  const postDraft = async (draft: Record<string, any>) => {
    render(<InvoiceDialog invoice={draft} fetchRateOnOpen onClose={() => {}} />)
    await screen.findByDisplayValue('Lipa Primer doo')
    await waitFor(() => expect(getBookRates()).toHaveBeenCalled())
    next(); next(); next()
    await screen.findAllByText(/Korak 4 od 4/)
    fireEvent.click(screen.getByText('Proknjiži fakturu'))
    await waitFor(() => expect(mockState.inserted.filter(i => i.table === 'invoices')).toHaveLength(1))
    return mockState.inserted.find(i => i.table === 'invoices')!.payload
  }

  it('saves a duplicated spread after the insert, moved to its own month', async () => {
    const payload = await postDraft(duplicate({
      amount: 12000, amount_rsd: 12000, amount_eur: 102.48,
      spread_months: 12, spread_start: '2026-11-01',
      spread_muted_tx_ids: ['t-1'], spread_later_muted_tx_ids: ['t-2'], spread_lifted_bills: ['b-1'], spread_prior_pl: true,
    }))
    for (const k of settings) expect(Object.keys(payload)).not.toContain(k)

    await waitFor(() => expect(mockState.rpcs.some(r => r.name === 'set_invoice_spread')).toBe(true))
    expect(mockState.rpcs).toContainEqual({
      name: 'set_invoice_spread',
      args: { p_invoice: 'invoices-new', p_months: 12, p_start: '2026-12-01' },
    })
    expect(mockState.rpcs.some(r => r.name === 'set_invoice_plan')).toBe(false)
  })

  it('saves a duplicated plan after the insert, on the moved date', async () => {
    const payload = await postDraft(duplicate({
      plan_first_due: '2026-11-30', plan_day: 30, plan_count: 6,
    }))
    for (const k of settings) expect(Object.keys(payload)).not.toContain(k)

    await waitFor(() => expect(mockState.rpcs.some(r => r.name === 'set_invoice_plan')).toBe(true))
    expect(mockState.rpcs).toContainEqual({
      name: 'set_invoice_plan',
      args: { p_invoice: 'invoices-new', p_count: 6, p_first_due: '2026-12-30', p_day: 30 },
    })
    expect(mockState.rpcs.some(r => r.name === 'set_invoice_spread')).toBe(false)
  })

  it('calls neither for a duplicate of a plain bill', async () => {
    const payload = await postDraft(duplicate())
    for (const k of settings) expect(Object.keys(payload)).not.toContain(k)
    await screen.findByText('Faktura je proknjižena.')
    expect(mockState.rpcs.filter(r => /^set_invoice_/.test(r.name))).toEqual([])
  })
})
