import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import InvoiceDialog from './InvoiceDialog'

// ── Faktura vezana za stranu valutu, uneta u dijalogu ──────────────────────
//
// FlowBase's port of Mintflow's InvoiceDialog.indexed.render.test.tsx (plan
// 2026-12-12). With „Iznos indeksiran u stranoj valuti?“ on, the dialog asks
// for the index currency (EUR, USD, CHF, GBP, never the invoice's own) and the
// amount in it, proposed from the invoice-date rate and editable, and says
// what it is worth today. Rates come only through getRate, mocked here; a
// missing one is said, never guessed. Every name and figure is invented.

const mockState = {
  calls: [] as { op: string; name: string; payload: any }[],
  tables: {} as Record<string, any[]>,
}

function mockQuery(name: string) {
  const result = () => ({ data: mockState.tables[name] ?? [], error: null })
  const q: any = {}
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'gt', 'gte', 'lte', 'order', 'range', 'limit', 'not', 'or']) q[m] = () => q
  q.insert = (payload: any) => {
    mockState.calls.push({ op: 'insert', name, payload })
    const ins: any = {}
    ins.select = () => ins
    ins.single = async () => ({ data: { id: 'new-inv-1', ...payload }, error: null })
    return ins
  }
  q.upsert = (payload: any) => {
    mockState.calls.push({ op: 'upsert', name, payload })
    return Promise.resolve({ data: null, error: null })
  }
  q.update = (payload: any) => {
    mockState.calls.push({ op: 'update', name, payload })
    const u: any = {}
    for (const m of ['eq', 'in', 'select']) u[m] = () => u
    u.then = (ok: any, bad: any) => Promise.resolve({ data: [{ id: 'updated' }], error: null }).then(ok, bad)
    return u
  }
  q.delete = () => {
    mockState.calls.push({ op: 'delete', name, payload: null })
    return q
  }
  q.maybeSingle = async () => { const r = result(); return { data: r.data[0] ?? null, error: null } }
  q.single = q.maybeSingle
  q.then = (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad)
  return q
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (t: string) => mockQuery(t),
    rpc: (name: string, args: any) => {
      mockState.calls.push({ op: 'rpc', name, payload: args })
      return Promise.resolve({ data: null, error: null })
    },
  },
}))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'co1', name: 'Izmišljena Firma doo', currencies: ['RSD', 'EUR', 'USD'] }], defaultCompany: { id: 'co1', name: 'Izmišljena Firma doo' }, showPicker: false }),
}))
jest.mock('../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [] }) }))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [{ id: 'p1', name: 'Primer Zakupodavac doo' }] }))
jest.mock('../services/quickFillStore', () => ({ fetchScripts: async () => [], saveScript: async () => ({}), whyNotSavable: () => null }))
jest.mock('../services/saveSplits', () => ({ loadSplits: jest.fn(), saveSplits: jest.fn() }))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 101, source: 'NBS' }),
}))
jest.mock('../services/currencyService', () => ({
  ...jest.requireActual('../services/currencyService'),
  getRate: jest.fn(),
}))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)

const splits = () => jest.requireMock('../services/saveSplits') as { loadSplits: jest.Mock; saveSplits: jest.Mock }
const getRate = () => (jest.requireMock('../services/currencyService') as { getRate: jest.Mock }).getRate

const INVOICE_DATE = '2026-11-11'

/**
 * NBS as FlowBase's getRate reports it, dinars per unit: EUR 117,20 on the
 * invoice date and 120,50 on any other day (today); USD 101,00 and 102,00;
 * GBP and AED too. CHF is never available; `missing` takes away whatever it
 * names, on the day it names.
 */
const nbs = (missing: { today?: boolean; invoiceDate?: string[] } = {}) =>
  getRate().mockImplementation(async (cur: string, date: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'RSD', isFallback: false }
    const onInvoiceDate = date === INVOICE_DATE
    if (!onInvoiceDate && missing.today) throw new Error('Kurs NBS nije dostupan')
    if (onInvoiceDate && missing.invoiceDate?.includes(cur)) throw new Error('Kurs NBS nije dostupan')
    const rsd: Record<string, number> = onInvoiceDate
      ? { EUR: 117.2, USD: 101, GBP: 140, AED: 31.9 }
      : { EUR: 120.5, USD: 102, GBP: 141, AED: 32.8 }
    if (!(cur in rsd)) throw new Error(`Kurs NBS nije dostupan (${cur})`)
    return { from: cur, to: 'RSD', rate: rsd[cur], rsdRate: rsd[cur], date, source: 'NBS', isFallback: false }
  })

beforeEach(() => {
  mockState.calls = []
  mockState.tables = {
    pl_categories: [{ id: 'cat1', name: 'Zakup', type: 'expense', sort_order: 1 }],
    pl_subcategories: [],
    departments: [{ id: 'd1', name: 'Uprava', sort_order: 1 }],
    partner_accounts: [],
    transactions: [],
  }
  splits().loadSplits.mockResolvedValue([])
  splits().saveSplits.mockResolvedValue({ ok: true, lines: 0, message: '' })
  getRate().mockReset()
  nbs()
})

/** A bill as a draft (no id) or as the ledger holds it (with one). */
const bill = (over: Record<string, unknown> = {}): Record<string, any> => ({
  company_id: 'co1', partner_id: 'p1', partners: { name: 'Primer Zakupodavac doo' }, invoice_number: 'IX-7/26',
  invoice_date: INVOICE_DATE, due_date: '2026-11-26', type: 'expense', document_type: 'invoice',
  currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, amount: 117200, amount_rsd: 117200, amount_eur: 1000,
  pl_impact: true, pl_category: 'Zakup', department: 'Uprava', is_indexed: false,
  ...over,
})

const next = () => fireEvent.click(screen.getByText('Dalje'))

const toStep2 = async (invoice: Record<string, unknown>) => {
  render(<InvoiceDialog invoice={invoice} onClose={() => {}} />)
  await screen.findAllByText(/Korak 1 od 4/)
  await screen.findByDisplayValue('Primer Zakupodavac doo')
  next()
  await screen.findAllByText(/Korak 2 od 4/)
}

const toggle = () => fireEvent.click(
  screen.getByText('Iznos indeksiran u stranoj valuti?').parentElement!.querySelector('input[type="checkbox"]')!)

const field = (label: string) => screen.getByText(label).parentElement!.querySelector('input, select') as HTMLInputElement & HTMLSelectElement
const options = (sel: HTMLSelectElement) => Array.from(sel.options).map(o => o.value)

const postFromStep2 = async () => {
  next(); next()
  await screen.findAllByText(/Korak 4 od 4/)
  fireEvent.click(screen.getByText(/Proknjiži fakturu|Sačuvaj izmene/))
  await waitFor(() => expect(mockState.calls.filter(c => c.name === 'invoices' && (c.op === 'insert' || c.op === 'update'))).toHaveLength(1))
  return mockState.calls.find(c => c.name === 'invoices' && (c.op === 'insert' || c.op === 'update'))!.payload
}

const TODAY_LINE = '1.000,00 EUR ≈ 120.500,00 RSD danas (kurs 120,50)'
const NO_AMOUNT = 'Nema iznosa u valuti indeksacije — faktura se vodi kao neindeksirana dok se iznos ne unese.'

describe('the index fields', () => {
  it('appear with the toggle: EUR proposed from the invoice-date rate, worth today said, both saved', async () => {
    await toStep2(bill())
    expect(screen.queryByText('Valuta indeksacije')).toBeNull()
    toggle()
    expect(options(field('Valuta indeksacije'))).toEqual(['EUR', 'USD', 'CHF', 'GBP'])
    expect(field('Valuta indeksacije').value).toBe('EUR')
    // 117.200,00 RSD at 117,20 on the invoice date.
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1000.00'))
    expect(getRate()).toHaveBeenCalledWith('EUR', INVOICE_DATE)
    expect(await screen.findByText(TODAY_LINE)).toBeTruthy()
    expect(screen.queryByText(NO_AMOUNT)).toBeNull()

    const payload = await postFromStep2()
    expect(payload).toMatchObject({ is_indexed: true, index_currency: 'EUR', index_amount: 1000 })
  })

  it("never offers the invoice's own currency, and proposes USD on a euro invoice", async () => {
    await toStep2(bill({ currency: 'EUR', amount: 1000, amount_rsd: 117200, amount_eur: 1000, exchange_rate: 117.2 }))
    toggle()
    expect(options(field('Valuta indeksacije'))).toEqual(['USD', 'CHF', 'GBP'])
    expect(field('Valuta indeksacije').value).toBe('USD')
    // 1.000,00 EUR, and a dollar is 101,00 / 117,20 EUR: 1000 * 117.2 / 101 = 1.160,40 USD.
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1160.40'))
  })

  it('turned off, clears both, and saves neither', async () => {
    await toStep2(bill())
    toggle()
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1000.00'))
    toggle()
    expect(screen.queryByText('Valuta indeksacije')).toBeNull()
    expect(screen.queryByText(TODAY_LINE)).toBeNull()
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ is_indexed: false, index_currency: null, index_amount: null })
  })

  it('turned off and on again, proposes afresh', async () => {
    await toStep2(bill())
    toggle()
    fireEvent.change(await screen.findByDisplayValue('1000.00'), { target: { value: '990' } })
    toggle()
    toggle()
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1000.00'))
  })

  it('keeps a figure typed by hand when the amount changes, and saves it', async () => {
    await toStep2(bill())
    toggle()
    fireEvent.change(await screen.findByDisplayValue('1000.00'), { target: { value: '990' } })
    fireEvent.change(screen.getByDisplayValue('117200'), { target: { value: '234400' } })
    expect(field('Iznos u valuti indeksacije').value).toBe('990')
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ amount: 234400, index_currency: 'EUR', index_amount: 990 })
  })

  it('proposes again for another index currency, until a figure is typed', async () => {
    await toStep2(bill())
    toggle()
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1000.00'))
    fireEvent.change(field('Valuta indeksacije'), { target: { value: 'USD' } })
    // 117.200,00 RSD at 101,00 = 1.160,40 USD.
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1160.40'))
  })

  it("moves off the invoice's currency when the invoice is moved into it, and proposes again", async () => {
    await toStep2(bill())
    toggle()
    fireEvent.change(await screen.findByDisplayValue('1000.00'), { target: { value: '990' } })
    fireEvent.click(screen.getByText('Nazad'))
    fireEvent.change(await screen.findByDisplayValue('RSD'), { target: { value: 'EUR' } })
    next()
    await screen.findAllByText(/Korak 2 od 4/)
    expect(field('Valuta indeksacije').value).toBe('USD')
    // 117.200,00 EUR, and a dollar is 101,00 / 117,20 EUR: 117200 * 117.2 / 101 = 135.998,42 USD.
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('135998.42'))
  })

  it('saves the index amount with the sign of the amount', async () => {
    await toStep2(bill())
    toggle()
    fireEvent.change(await screen.findByDisplayValue('1000.00'), { target: { value: '-1000' } })
    const payload = await postFromStep2()
    expect(payload.index_amount).toBe(1000)
  })
})

describe('a missing rate', () => {
  it('today: says so, and guesses nothing', async () => {
    nbs({ today: true })
    await toStep2(bill())
    toggle()
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1000.00'))
    expect(await screen.findByText('Današnji kurs nije dostupan — prikazan je knjiženi iznos.')).toBeTruthy()
    expect(screen.queryByText(/danas \(kurs/)).toBeNull()
  })

  it('on the invoice date: proposes nothing, says what to do, and still saves as the legacy state', async () => {
    await toStep2(bill())
    toggle()
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1000.00'))
    fireEvent.change(field('Valuta indeksacije'), { target: { value: 'CHF' } })
    expect(await screen.findByText('Kurs CHF na datum fakture nije dostupan — unesite iznos u CHF.')).toBeTruthy()
    expect(field('Iznos u valuti indeksacije').value).toBe('')
    expect(screen.getByText(NO_AMOUNT)).toBeTruthy()
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ is_indexed: true, index_currency: null, index_amount: null })
  })

  it('hides the missing-rate sentence once a figure is typed', async () => {
    await toStep2(bill())
    toggle()
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1000.00'))
    fireEvent.change(field('Valuta indeksacije'), { target: { value: 'CHF' } })
    expect(await screen.findByText(/Kurs CHF na datum fakture nije dostupan/)).toBeTruthy()
    fireEvent.change(field('Iznos u valuti indeksacije'), { target: { value: '900' } })
    expect(screen.queryByText(/na datum fakture nije dostupan/)).toBeNull()
    expect(screen.queryByText(NO_AMOUNT)).toBeNull()
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ is_indexed: true, index_currency: 'CHF', index_amount: 900 })
  })

  it("names the invoice's own currency when it is that rate that is missing", async () => {
    nbs({ invoiceDate: ['USD'] })
    await toStep2(bill({ currency: 'USD', amount: 1000, amount_rsd: 101000, amount_eur: 861.77, exchange_rate: 101 }))
    toggle()
    expect(field('Valuta indeksacije').value).toBe('EUR')
    expect(await screen.findByText('Kurs USD na datum fakture nije dostupan — unesite iznos u EUR.')).toBeTruthy()
  })
})

describe('an invoice already saved', () => {
  it('indexed with an amount: shows it, proposes nothing over it, and keeps it', async () => {
    await toStep2(bill({ id: 'inv-9', is_indexed: true, index_currency: 'EUR', index_amount: 950 }))
    expect(field('Valuta indeksacije').value).toBe('EUR')
    expect(field('Iznos u valuti indeksacije').value).toBe('950')
    expect(await screen.findByText('950,00 EUR ≈ 114.475,00 RSD danas (kurs 120,50)')).toBeTruthy()
    expect(getRate()).not.toHaveBeenCalledWith('EUR', INVOICE_DATE)
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ is_indexed: true, index_currency: 'EUR', index_amount: 950 })
  })

  it('a legacy row, indexed with no amount: proposes one, written only on save', async () => {
    await toStep2(bill({ id: 'inv-8', is_indexed: true, index_currency: null, index_amount: null }))
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('1000.00'))
    expect(field('Valuta indeksacije').value).toBe('EUR')
    expect(mockState.calls.filter(c => c.op === 'update')).toHaveLength(0)
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ is_indexed: true, index_currency: 'EUR', index_amount: 1000 })
  })

  it('a plain one: no index fields, both saved null', async () => {
    await toStep2(bill({ id: 'inv-7' }))
    expect(screen.queryByText('Valuta indeksacije')).toBeNull()
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ is_indexed: false, index_currency: null, index_amount: null })
    expect(getRate()).not.toHaveBeenCalled()
  })

  it('a SEF-style draft indexed to AED shows AED, saves AED, and says AED today', async () => {
    await toStep2(bill({ is_indexed: true, index_currency: 'AED', index_amount: 3000 }))
    expect(field('Valuta indeksacije').value).toBe('AED')
    expect(options(field('Valuta indeksacije'))).toEqual(['EUR', 'USD', 'CHF', 'GBP', 'AED'])
    expect(field('Iznos u valuti indeksacije').value).toBe('3000')
    // 3.000,00 AED at 32,80 today.
    expect(await screen.findByText('3.000,00 AED ≈ 98.400,00 RSD danas (kurs 32,80)')).toBeTruthy()
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ is_indexed: true, index_currency: 'AED', index_amount: 3000 })
  })

  it('clears the figure when the invoice is moved into the index currency', async () => {
    await toStep2(bill())
    toggle()
    fireEvent.change(await screen.findByDisplayValue('1000.00'), { target: { value: '990' } })
    fireEvent.click(screen.getByText('Nazad'))
    // No answer from here on: whatever the field holds after the move was not proposed.
    getRate().mockImplementation(() => new Promise(() => {}))
    fireEvent.change(await screen.findByDisplayValue('RSD'), { target: { value: 'EUR' } })
    next()
    await screen.findAllByText(/Korak 2 od 4/)
    expect(field('Valuta indeksacije').value).toBe('USD')
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe(''))
    expect(screen.queryByDisplayValue('990')).toBeNull()
  })

  it('a credit note: the figure proposed and saved negative, as its amount', async () => {
    await toStep2(bill({ document_type: 'credit_note', amount: -11720, amount_rsd: -11720, amount_eur: -100 }))
    toggle()
    // -11.720,00 RSD at 117,20.
    await waitFor(() => expect(field('Iznos u valuti indeksacije').value).toBe('-100.00'))
    const payload = await postFromStep2()
    expect(payload).toMatchObject({ amount: -11720, is_indexed: true, index_currency: 'EUR', index_amount: -100 })
  })
})
