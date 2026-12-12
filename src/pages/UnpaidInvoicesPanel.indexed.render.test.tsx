import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { UnpaidInvoicesPanel } from './Reports'

// An indexed bill in the unpaid panel: FlowBase's port of Mintflow's
// UnpaidInvoicesPanel.indexed.render.test.tsx (plan 2026-12-12). It shows its
// value today with the `vezano za EUR` tag, a line starts at the value today
// and may pay up to 1% more, and a missing rate shows the booked remainder
// with the sentence that says so. Every firm, number and figure is invented.

const mockTables: Record<string, any[]> = {}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    let single = false
    const b: any = {
      select: () => b, eq: () => b, in: () => b, order: () => b, range: () => b,
      single: () => { single = true; return b },
      then: (ok: any, bad: any) => Promise.resolve(
        single ? { data: (mockTables[table] || [])[0] ?? null, error: null } : { data: mockTables[table] || [], error: null },
      ).then(ok, bad),
    }
    return b
  }
  return { supabase: { from: (t: string) => builder(t) } }
})
jest.mock('../utils/fetchAllPages', () => ({
  fetchAllPages: async (page: any) => (await page(0, 999)).data,
  fetchByIds: async (ids: string[], q: any) => ((await q(ids)).data || []).filter((r: any) => !r.id || ids.includes(r.id)),
  countRows: async () => 0,
}))
const mockCompanies = { defaultCompany: { id: 'co', name: 'Firma doo' }, loading: false, companies: [], showPicker: false }
jest.mock('../contexts/CompaniesContext', () => ({ useCompanies: () => mockCompanies }))
jest.mock('../navigation', () => ({ useNav: () => ({ page: 'reports', setPage: () => {} }) }))
jest.mock('../services/sef/invoiceDocuments', () => ({ invoicesWithDocuments: async () => new Set() }))
jest.mock('../components/DocumentViewerDialog', () => () => null)
jest.mock('../services/currencyService', () => ({
  ...jest.requireActual('../services/currencyService'),
  getRate: jest.fn(),
}))

const getRate = () => (jest.requireMock('../services/currencyService') as { getRate: jest.Mock }).getRate

/** NBS today, RSD per unit; a currency left out has no official rate. */
const nbs = (rsd: Record<string, number>) =>
  getRate().mockImplementation(async (cur: string, date: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'test', isFallback: false }
    if (!(cur in rsd)) throw new Error(`no ${cur}`)
    return { from: cur, to: 'RSD', rate: rsd[cur], rsdRate: rsd[cur], date, source: 'test', isFallback: false }
  })

const row = (id: string, number: string, amount: number, partner: string, over: Record<string, unknown> = {}) => ({
  id, invoice_number: number, amount, amount_rsd: amount, amount_eur: amount / 117, exchange_rate: 1, eur_rate: 117, currency: 'RSD', type: 'expense',
  document_type: 'invoice', due_date: '2026-10-30', invoice_date: '2026-10-01', partner_id: `p-${id}`, account_number: '205-0000000654321-11',
  model: '97', reference_number: null, status: 'unpaid', index_currency: null, index_amount: null,
  partners: { id: `p-${id}`, name: partner, address: 'Ulica 1', city: 'Grad' }, ...over,
})
const view = (id: string, amount: number, over: Record<string, unknown> = {}) => ({
  id, calculated_status: 'unpaid', amount, paid_amount: 0, document_type: 'invoice', adjustments: 0, unlinked: false,
  due_now: amount, due_now_rsd: amount, due_now_eur: amount / 117, next_due_date: '2026-10-30', has_plan: false, remaining_index: null, ...over,
})

const indexed = { index_currency: 'EUR', index_amount: 1000 }

beforeEach(() => {
  getRate().mockReset()
  for (const k of Object.keys(mockTables)) delete mockTables[k]
  Object.assign(mockTables, {
    company_bank_accounts: [{ id: 'b1', bank_name: 'Banka Jedan', account_number: '160-0000000111111-11', is_primary: true, currency: 'RSD' }],
    company_profiles: [{ full_legal_name: 'Firma doo', city: 'Grad', address: 'Adresa' }],
    v_invoice_status: [
      view('i1', 117000, { remaining_index: 1000 }),
      view('i2', 50000),
    ],
    invoices: [row('i1', 'IX-1', 117000, 'Dobavljac Jedan', indexed), row('i2', 'F-2', 50000, 'Dobavljac Dva')],
    partner_accounts: [],
  })
})

const open = async () => {
  render(<UnpaidInvoicesPanel onClose={() => {}} />)
  await screen.findByText('Dobavljac Jedan')
}

const amountOf = (n: string) => (screen.getByLabelText(`Iznos za plaćanje ${n}`) as HTMLInputElement)
const TOO_MUCH = 'Iznos je veći od onoga što je ostalo da se plati.'

describe('faktura vezana za valutu u panelu neplaćenih', () => {
  it('pokazuje vrednost danas sa oznakom, pored knjiženog iznosa', async () => {
    nbs({ EUR: 118.25 })
    await open()
    expect(await screen.findByText('vezano za EUR')).toBeInTheDocument()
    expect(screen.getByText('≈ danas 118.250,00 RSD')).toBeInTheDocument()
    // Only the indexed bill's row has the tag.
    expect(screen.getAllByText('vezano za EUR')).toHaveLength(1)
  })

  it('stavka počinje od vrednosti danas i sme da plati do 1% više', async () => {
    nbs({ EUR: 118.25 })
    await open()
    await screen.findByText('vezano za EUR')
    fireEvent.click(screen.getByLabelText('Plati IX-1'))
    expect(amountOf('IX-1').value).toBe('118250,00')
    fireEvent.change(amountOf('IX-1'), { target: { value: '119432,50' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.change(amountOf('IX-1'), { target: { value: '119432,51' } })
    expect(screen.getByRole('alert')).toHaveTextContent(TOO_MUCH)
  })

  it('obična faktura ostaje kakva je, i za nju se kurs ne pita', async () => {
    mockTables.v_invoice_status = [view('i2', 50000)]
    mockTables.invoices = [row('i2', 'F-2', 50000, 'Dobavljac Dva')]
    nbs({ EUR: 118.25 })
    render(<UnpaidInvoicesPanel onClose={() => {}} />)
    await screen.findByText('Dobavljac Dva')
    fireEvent.click(screen.getByLabelText('Plati F-2'))
    expect(amountOf('F-2').value).toBe('50000,00')
    fireEvent.change(amountOf('F-2'), { target: { value: '50000,01' } })
    expect(screen.getByRole('alert')).toHaveTextContent(TOO_MUCH)
    expect(getRate()).not.toHaveBeenCalled()
    expect(screen.queryByText(/vezano za/)).not.toBeInTheDocument()
  })

  it('bez današnjeg kursa pokazuje knjiženi ostatak i kaže to', async () => {
    nbs({})
    await open()
    expect(await screen.findByText('Današnji kurs nije dostupan — prikazan je knjiženi iznos.')).toBeInTheDocument()
    expect(screen.getByText('vezano za EUR')).toBeInTheDocument()
    expect(screen.queryByText(/≈ danas/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Plati IX-1'))
    expect(amountOf('IX-1').value).toBe('117000,00')
    fireEvent.change(amountOf('IX-1'), { target: { value: '117000,01' } })
    expect(screen.getByRole('alert')).toHaveTextContent(TOO_MUCH)
  })

  it('dve otvorene fakture u EUR pitaju današnji kurs EUR jednom, i svaka pokazuje svoju vrednost', async () => {
    mockTables.v_invoice_status = [view('i1', 117000, { remaining_index: 1000 }), view('i4', 58500, { remaining_index: 500 })]
    mockTables.invoices = [
      row('i1', 'IX-1', 117000, 'Dobavljac Jedan', indexed),
      row('i4', 'IX-4', 58500, 'Dobavljac Cetiri', { ...indexed, index_amount: 500 }),
    ]
    nbs({ EUR: 118.25 })
    await open()
    expect(await screen.findAllByText('vezano za EUR')).toHaveLength(2)
    expect(screen.getByText('≈ danas 118.250,00 RSD')).toBeInTheDocument()
    expect(screen.getByText('≈ danas 59.125,00 RSD')).toBeInTheDocument()
    expect(getRate().mock.calls.filter(c => c[0] === 'EUR')).toHaveLength(1)
  })

  it('delimično plaćenu fakturu čita po onome što je ostalo od iznosa u valuti', async () => {
    mockTables.v_invoice_status = [view('i1', 117000, { calculated_status: 'partial', paid_amount: 58500, due_now: 58500, remaining_index: 500 })]
    mockTables.invoices = [row('i1', 'IX-1', 117000, 'Dobavljac Jedan', indexed)]
    nbs({ EUR: 118.25 })
    await open()
    await screen.findByText('≈ danas 59.125,00 RSD')
    fireEvent.click(screen.getByLabelText('Plati IX-1'))
    expect(amountOf('IX-1').value).toBe('59125,00')
  })
})

describe('faktura vezana za valutu sa planom rata', () => {
  // Three instalments of 39.000; the first is due now. What is due is still
  // the plan's: due_now, read at today's value of the whole remainder.
  beforeEach(() => {
    mockTables.v_invoice_status = [view('i1', 117000, {
      due_now: 39000, due_now_rsd: 39000, next_due_date: '2026-10-30', has_plan: true, remaining_index: 1000,
    })]
    mockTables.invoices = [row('i1', 'IX-1', 117000, 'Dobavljac Jedan', indexed)]
  })

  it('počinje od dospelog danas u današnjoj vrednosti, a ograničena je celom vrednošću danas plus 1%', async () => {
    nbs({ EUR: 118.25 })
    await open()
    await screen.findByText('vezano za EUR')
    fireEvent.click(screen.getByLabelText('Plati IX-1'))
    // 39.000 of 117.000 booked is a third of the index: 39.000 × 118.250 / 117.000.
    expect(amountOf('IX-1').value).toBe('39416,67')
    fireEvent.change(amountOf('IX-1'), { target: { value: '119432,50' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    fireEvent.change(amountOf('IX-1'), { target: { value: '119432,51' } })
    expect(screen.getByRole('alert')).toHaveTextContent(TOO_MUCH)
  })

  it('bez kursa počinje od knjiženog dospelog iznosa', async () => {
    nbs({})
    await open()
    await screen.findByText('Današnji kurs nije dostupan — prikazan je knjiženi iznos.')
    fireEvent.click(screen.getByLabelText('Plati IX-1'))
    expect(amountOf('IX-1').value).toBe('39000,00')
  })
})

describe('faktura vezana za valutu sa knjižnim odobrenjem ili iskorišćenim avansom', () => {
  // 117.000 indexed to 1.000 EUR with a tenth taken off: 900 EUR left, worth
  // 106.425 today at 118,25.
  it.each([
    ['knjižno odobrenje', { adjustments: -11700 }],
    ['iskorišćen avans', { advance_used: 11700 }],
  ])('%s: stavka počinje od vrednosti onoga što je ostalo', async (_name, over) => {
    mockTables.v_invoice_status = [view('i1', 117000, { remaining_index: 900, due_now: 105300, ...over })]
    mockTables.invoices = [row('i1', 'IX-1', 117000, 'Dobavljac Jedan', indexed)]
    nbs({ EUR: 118.25 })
    await open()
    await screen.findByText('≈ danas 106.425,00 RSD')
    fireEvent.click(screen.getByLabelText('Plati IX-1'))
    expect(amountOf('IX-1').value).toBe('106425,00')
  })
})
