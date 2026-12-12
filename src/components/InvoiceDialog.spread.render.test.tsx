import React from 'react'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import fs from 'fs'
import path from 'path'
import InvoiceDialog from './InvoiceDialog'
import { draftFromInvoice } from '../services/duplicateInvoice'
import { draftFromUbl } from '../services/sef/draftFromUbl'
import { parseUbl } from '../services/sef/ublInvoice'

// „Rasporedi trošak“ i „Plaćanje na rate“: the two toggles on a supplier's
// bill, their previews, and the save. The spread and the plan are written
// ONLY by set_invoice_spread / set_invoice_plan (20261212100000): a plain
// insert or update that names one of their columns is refused with
// SPREAD_WRITER, so the payload never carries them, and the functions are
// called after the links, with the invoice's id. Every firm, number and
// figure is invented.

/** Every write AND every rpc, in one list, in the order they were made. */
const mockState = {
  calls: [] as { op: string; name: string; payload: any }[],
  tables: {} as Record<string, any[]>,
  rpcErrors: {} as Record<string, string>,
  newId: 'new-inv-1',
}

function mockQuery(name: string) {
  const result = () => ({ data: mockState.tables[name] ?? [], error: null })
  const q: any = {}
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'gt', 'gte', 'lte', 'order', 'range', 'limit', 'not', 'or']) q[m] = () => q
  q.insert = (payload: any) => {
    mockState.calls.push({ op: 'insert', name, payload })
    const ins: any = {}
    ins.select = () => ins
    ins.single = async () => ({ data: { id: mockState.newId, ...payload }, error: null })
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
      const message = mockState.rpcErrors[name]
      return Promise.resolve({ data: null, error: message ? { message } : null })
    },
  },
}))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'co1', name: 'Izmišljena Firma doo', currencies: ['RSD', 'EUR'] }], defaultCompany: { id: 'co1', name: 'Izmišljena Firma doo' }, showPicker: false }),
}))
jest.mock('../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [] }) }))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [{ id: 'p1', name: 'Primer Dobavljac doo' }] }))
jest.mock('../services/quickFillStore', () => ({ fetchScripts: async () => [], saveScript: async () => ({}), whyNotSavable: () => null }))
jest.mock('../services/saveSplits', () => ({
  loadSplits: jest.fn(),
  saveSplits: jest.fn(),
}))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'NBS' }),
}))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)

const splits = () => jest.requireMock('../services/saveSplits') as { loadSplits: jest.Mock; saveSplits: jest.Mock }

beforeEach(() => {
  mockState.calls = []
  mockState.rpcErrors = {}
  mockState.newId = 'new-inv-1'
  mockState.tables = {
    pl_categories: [{ id: 'cat1', name: 'Softver', type: 'expense', sort_order: 1 }],
    pl_subcategories: [],
    departments: [{ id: 'd1', name: 'Uprava', sort_order: 1 }],
    partner_accounts: [],
    transactions: [],
  }
  splits().loadSplits.mockResolvedValue([])
  splits().saveSplits.mockImplementation(async (_c: any, _s: string, _id: string, _p: any, lines: any[]) =>
    ({ ok: true, lines: lines.length, message: '' }))
})

/** A supplier's bill as a draft: no id, so the dialog inserts. 1 EUR = 117,20 RSD. */
const draft = (over: Record<string, unknown> = {}): Record<string, any> => ({
  company_id: 'co1', partner_id: 'p1', partners: { name: 'Primer Dobavljac doo' }, invoice_number: 'PD-2027-014',
  invoice_date: '2027-01-10', due_date: null, type: 'expense', document_type: 'invoice',
  currency: 'RSD', exchange_rate: 1, eur_rate: 117.2, amount: 1000, amount_rsd: 1000, amount_eur: 8.53,
  pl_impact: true, pl_category: 'Softver', department: 'Uprava',
  ...over,
})

/** A saved bill whose cost is spread over 2027. */
const spreadBill = (over: Record<string, unknown> = {}): Record<string, any> => draft({
  id: 'inv-1', amount: 12000, amount_rsd: 12000, amount_eur: 102.39, pl_impact: false,
  spread_months: 12, spread_start: '2027-01-01',
  ...over,
})

/** A direct payment in the books that pays the bill. */
const payment = {
  id: 't1', type: 'direct', tx_subtype: 'expense', transaction_date: '2027-01-12', is_advance: false,
  amount: 12000, amount_rsd: 12000, amount_eur: 102.39, currency: 'RSD', exchange_rate: 1, eur_rate: 117.2,
  pl_category: 'Softver', department: 'Uprava',
  banks: { id: 'b1', name: 'Izmišljena Banka' }, partners: { id: 'p1', name: 'Primer Dobavljac doo' },
}

const WRITER_COLUMNS = [
  'spread_months', 'spread_start', 'spread_muted_tx_ids', 'spread_later_muted_tx_ids', 'spread_lifted_bills',
  'spread_prior_pl', 'plan_count', 'plan_first_due', 'plan_day',
]

const next = () => fireEvent.click(screen.getByText('Dalje'))
const post = () => fireEvent.click(screen.getByText(/Proknjiži fakturu|Sačuvaj izmene/))
const postButton = () => screen.getByText(/Proknjiži fakturu|Sačuvaj izmene/) as HTMLButtonElement
const pickPayment = async () => fireEvent.click((await screen.findAllByText(/^2027-01-12/))[0])

async function toStep3() {
  await screen.findAllByText(/Korak 1 od 4/)
  await screen.findByDisplayValue('Primer Dobavljac doo')
  next(); next()
  await screen.findAllByText(/Korak 3 od 4/)
}

async function toStep4() {
  next()
  await screen.findAllByText(/Korak 4 od 4/)
}

const invoiceWrite = (op: 'insert' | 'update') =>
  mockState.calls.find(c => c.name === 'invoices' && c.op === op)?.payload
const rpcCall = (name: string) => mockState.calls.find(c => c.op === 'rpc' && c.name === name)

describe('the „Raspored i rate“ section', () => {
  it('offers both toggles on a supplier\'s bill, not on a revenue invoice nor on a credit note', async () => {
    const { unmount } = render(<InvoiceDialog invoice={draft({ id: 'inv-2' })} onClose={() => {}} />)
    await toStep3()
    expect(screen.getByText('Raspored i rate')).toBeTruthy()
    expect(screen.getByLabelText('Rasporedi trošak')).toBeTruthy()
    expect(screen.getByLabelText('Plaćanje na rate')).toBeTruthy()
    unmount()

    const view = render(<InvoiceDialog invoice={draft({ id: 'inv-3', type: 'revenue', revenue_stream: 'Usluge' })} onClose={() => {}} />)
    await toStep3()
    expect(screen.queryByLabelText('Rasporedi trošak')).toBeNull()
    expect(screen.queryByLabelText('Plaćanje na rate')).toBeNull()
    view.unmount()

    render(<InvoiceDialog invoice={draft({ id: 'inv-4', document_type: 'credit_note', amount: -100, amount_rsd: -100, amount_eur: -0.85 })} onClose={() => {}} />)
    await toStep3()
    expect(screen.queryByLabelText('Rasporedi trošak')).toBeNull()
    expect(screen.queryByLabelText('Plaćanje na rate')).toBeNull()
  })

  it('is not offered on a payroll row nor on a row of another invoice', async () => {
    const { unmount } = render(<InvoiceDialog invoice={draft({ id: 'inv-5', note: 'Zarade 2027-01 [knjiženje p-1]' })} onClose={() => {}} />)
    await toStep3()
    expect(screen.queryByLabelText('Rasporedi trošak')).toBeNull()
    unmount()

    render(<InvoiceDialog invoice={draft({ id: 'inv-6', parent_invoice_id: 'inv-1' })} onClose={() => {}} />)
    await toStep3()
    expect(screen.queryByLabelText('Rasporedi trošak')).toBeNull()
    expect(screen.queryByLabelText('Plaćanje na rate')).toBeNull()
  })

  it('offers both toggles on a draft without an id', async () => {
    const d = draft()
    expect(d.id).toBeUndefined()
    render(<InvoiceDialog invoice={d} onClose={() => {}} />)
    await toStep3()
    expect(screen.getByLabelText('Rasporedi trošak')).toBeTruthy()
    expect(screen.getByLabelText('Plaćanje na rate')).toBeTruthy()
  })

  it('shows the spread line', async () => {
    render(<InvoiceDialog invoice={draft({ amount: 12000, amount_rsd: 12000 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    expect((screen.getByLabelText('Broj meseci') as HTMLInputElement).value).toBe('12')
    expect((screen.getByLabelText('Prvi mesec') as HTMLInputElement).value).toBe('2027-01')
    expect(screen.getByText('12 × 1.000,00 RSD, od jan 2027 do dec 2027')).toBeTruthy()
  })

  it('shows the instalment table', async () => {
    render(<InvoiceDialog invoice={draft({ due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    expect((screen.getByLabelText('Broj rata') as HTMLInputElement).value).toBe('12')
    expect((screen.getByLabelText('Prva rata dospeva') as HTMLInputElement).value).toBe('2027-02-15')
    expect((screen.getByLabelText('Dan u mesecu') as HTMLInputElement).value).toBe('15')
    const table = screen.getByRole('table', { name: 'Pregled rata' })
    const rows = within(table).getAllByRole('row')
    expect(within(rows[0]).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['#', 'Dospeva', 'Iznos'])
    expect(rows).toHaveLength(13)
    expect(rows[1]).toHaveTextContent(/2027-02-15.*83,33 RSD/)
    expect(rows[12]).toHaveTextContent(/^12/)
    expect(rows[12]).toHaveTextContent(/2028-01-15.*83,37 RSD/)
  })

  it('lets the day of month follow the first due date until it is typed', async () => {
    render(<InvoiceDialog invoice={draft({ due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    fireEvent.change(screen.getByLabelText('Prva rata dospeva'), { target: { value: '2027-03-20' } })
    expect((screen.getByLabelText('Dan u mesecu') as HTMLInputElement).value).toBe('20')
    fireEvent.change(screen.getByLabelText('Dan u mesecu'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('Prva rata dospeva'), { target: { value: '2027-03-21' } })
    expect((screen.getByLabelText('Dan u mesecu') as HTMLInputElement).value).toBe('5')
  })

  it('offers to spread the cost the same way, in one click', async () => {
    render(<InvoiceDialog invoice={draft()} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    fireEvent.change(screen.getByLabelText('Broj rata'), { target: { value: '6' } })
    fireEvent.change(screen.getByLabelText('Prva rata dospeva'), { target: { value: '2027-02-15' } })
    expect(screen.queryByText(/od feb 2027 do jul 2027/)).toBeNull()
    fireEvent.click(screen.getByText('Rasporedi trošak isto tako'))
    expect((screen.getByLabelText('Rasporedi trošak') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText(/^6 × .*, od feb 2027 do jul 2027/)).toBeTruthy()
    // Spread on: nothing more to offer.
    expect(screen.queryByText('Rasporedi trošak isto tako')).toBeNull()
  })

  it('refuses 121 months', async () => {
    render(<InvoiceDialog invoice={draft({ amount: 12000, amount_rsd: 12000 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    fireEvent.change(screen.getByLabelText('Broj meseci'), { target: { value: '121' } })
    expect(screen.getByText('Trošak se raspoređuje na 2 do 120 meseci.')).toBeTruthy()
    await toStep4()
    expect(postButton().disabled).toBe(true)
  })

  it('refuses a plan with no first due date, and a day past 31', async () => {
    render(<InvoiceDialog invoice={draft({ due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    fireEvent.change(screen.getByLabelText('Dan u mesecu'), { target: { value: '32' } })
    expect(screen.getByText('Dan u mesecu je od 1 do 31.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Prva rata dospeva'), { target: { value: '' } })
    expect(screen.getByText('Izaberite datum dospeća prve rate.')).toBeTruthy()
    await toStep4()
    expect(postButton().disabled).toBe(true)
  })

  it('says what the database would refuse before the save', async () => {
    render(<InvoiceDialog invoice={draft({ amount: 0.05, amount_rsd: 0.05, amount_eur: 0 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    expect(screen.getByText(/ne može da se podeli na 12 rata/)).toBeTruthy()
    await toStep4()
    expect(postButton().disabled).toBe(true)
  })

  it('says it of a book too: a euro amount too small to cut', async () => {
    // 11,72 RSD at 117,20 is 0,10 EUR: twelve months of it would be under 0,01.
    render(<InvoiceDialog invoice={draft({ amount: 11.72, amount_rsd: 11.72, amount_eur: 0.1 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    expect(screen.getByText('EUR 0,10 ne može da se podeli na 12 mesečnih delova: deo bi bio manji od 0,01 ili bi poslednji mesec okrenuo znak troška.')).toBeTruthy()
    await toStep4()
    expect(postButton().disabled).toBe(true)
  })

  it('lists both in the review', async () => {
    render(<InvoiceDialog invoice={draft({ amount: 12000, amount_rsd: 12000, due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    expect(screen.getByText('Raspored: 12 × 1.000,00 RSD, od jan 2027 do dec 2027')).toBeTruthy()
    expect(screen.getByText('Rate: 12, prva 2027-02-15, zatim svakog 15. u mesecu')).toBeTruthy()
    expect(screen.getByText('Faktura utiče na P&L u mesečnim delovima: 12 × 1.000,00 RSD, od jan 2027 do dec 2027.')).toBeTruthy()
    expect(screen.queryByText(/Faktura utiče na P&L na datum/)).toBeNull()
    expect(screen.getByText('✅ Da, u 12 mesečnih delova')).toBeTruthy()
  })

  it('says the count of months with the word that agrees with it', async () => {
    render(<InvoiceDialog invoice={draft({ amount: 1200, amount_rsd: 1200, amount_eur: 10.24 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    fireEvent.change(screen.getByLabelText('Broj meseci'), { target: { value: '2' } })
    await toStep4()
    expect(screen.getByText('✅ Da, u 2 mesečna dela')).toBeTruthy()
  })

  it('keeps the dated ready line without a spread', async () => {
    render(<InvoiceDialog invoice={draft()} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    expect(screen.getByText('Faktura utiče na P&L na datum 2027-01-10.')).toBeTruthy()
  })

  // The spread mutes the direct payment: the P&L is the months', not the
  // payment's, so the ready line says so even with a payment linked.
  it('names the spread in the ready line of a spread bill with a direct payment linked', async () => {
    mockState.tables.transactions = [payment]
    render(<InvoiceDialog invoice={spreadBill()} onClose={() => {}} />)
    await pickPayment()
    await toStep3()
    await toStep4()
    expect(screen.getByText('Faktura utiče na P&L u mesečnim delovima: 12 × 1.000,00 RSD, od jan 2027 do dec 2027.')).toBeTruthy()
    expect(screen.queryByText(/P&L polja se usklađuju sa direktnom transakcijom/)).toBeNull()
    expect(screen.getByText('✅ Da, u 12 mesečnih delova')).toBeTruthy()
  })

  it('keeps the reconciled ready line for a bill that is not spread', async () => {
    mockState.tables.transactions = [payment]
    render(<InvoiceDialog invoice={draft({ id: 'inv-5', amount: 12000, amount_rsd: 12000 })} onClose={() => {}} />)
    await pickPayment()
    await toStep3()
    await toStep4()
    expect(screen.getByText('Faktura će biti uparena. P&L polja se usklađuju sa direktnom transakcijom.')).toBeTruthy()
  })

  // The SEF inbox hands the dialog what `draftFromUbl` builds from the real
  // document, so the section must be reachable from that shape.
  it('is offered on a bill booked from SEF', async () => {
    const ubl = parseUbl(fs.readFileSync(path.join(__dirname, '../services/sef/fixtures/invoice-sample.xml'), 'utf8'))
    const sefDraft = draftFromUbl(ubl, { id: 'r1', currency: 'RSD' }, 'p1', null, [], 'co1', 1, 117.2) as Record<string, any>
    expect(sefDraft.id).toBeUndefined()
    expect(sefDraft.type).toBe('expense')
    expect(sefDraft.currency).toBe('RSD')
    render(<InvoiceDialog invoice={{ ...sefDraft, partners: { name: 'Primer Dobavljac doo' } }} creditNote={ubl.isCreditNote} onClose={() => {}} />)
    await toStep3()
    expect(screen.getByText('Raspored i rate')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    expect(screen.getByText(/^12 × .* RSD, od /)).toBeTruthy()
    expect(screen.getByLabelText('Plaćanje na rate')).toBeTruthy()
  })
})

describe('the saved plan', () => {
  /** v_invoice_status's plan of a 1.200,00 RSD bill in 12 instalments of
   *  100,00, 150,00 paid: #1 paid, #2 half paid. */
  const savedPlan = () => Array.from({ length: 12 }, (_, i) => {
    const seq = i + 1
    const covered = seq === 1 ? 100 : seq === 2 ? 50 : 0
    return {
      seq, due_date: `2027-${String(seq).padStart(2, '0')}-15`, amount: 100, amount_rsd: 100, amount_eur: 0.85,
      owed: 100, covered, open: 100 - covered, open_rsd: 100 - covered, open_eur: 0.85,
      status: seq === 1 ? 'paid' : 'upcoming',
    }
  })
  const plannedBill = () => draft({
    id: 'inv-9', amount: 1200, amount_rsd: 1200, amount_eur: 10.24, due_date: '2027-01-15',
    plan_count: 12, plan_first_due: '2027-01-15', plan_day: 15,
  })

  beforeEach(() => {
    mockState.tables.v_invoice_status = [{ id: 'inv-9', spread_months: null, plan_instalments: savedPlan() }]
  })

  it('shows the plan with what is paid, in step 3 and in the review', async () => {
    render(<InvoiceDialog invoice={plannedBill()} onClose={() => {}} />)
    await toStep3()
    const table = await screen.findByRole('table', { name: 'Rate fakture' })
    const rows = within(table).getAllByRole('row')
    expect(within(rows[0]).getAllByRole('columnheader').map(h => h.textContent))
      .toEqual(['#', 'Dospeva', 'Iznos', 'Plaćeno', 'Stanje'])
    expect(within(rows[1]).getByText('Plaćena')).toBeTruthy()
    expect(within(rows[2]).getByText('50,00 RSD')).toBeTruthy()
    expect(screen.getByText('Preostalo 1.050,00 RSD')).toBeTruthy()
    // The saved plan replaces the preview of the same plan.
    expect(screen.queryByRole('table', { name: 'Pregled rata' })).toBeNull()

    await toStep4()
    expect(screen.getByRole('table', { name: 'Rate fakture' })).toBeTruthy()
    expect(screen.getByText('Preostalo 1.050,00 RSD')).toBeTruthy()
  })

  it('shows the preview instead once the plan is changed', async () => {
    render(<InvoiceDialog invoice={plannedBill()} onClose={() => {}} />)
    await toStep3()
    await screen.findByRole('table', { name: 'Rate fakture' })
    fireEvent.change(screen.getByLabelText('Broj rata'), { target: { value: '6' } })
    expect(screen.queryByRole('table', { name: 'Rate fakture' })).toBeNull()
    expect(screen.getByRole('table', { name: 'Pregled rata' })).toBeTruthy()
  })

  it('shows no saved plan on a new invoice', async () => {
    const { id, ...fresh } = plannedBill()
    expect(id).toBe('inv-9')
    render(<InvoiceDialog invoice={fresh} onClose={() => {}} />)
    await toStep3()
    expect(screen.getByRole('table', { name: 'Pregled rata' })).toBeTruthy()
    expect(screen.queryByRole('table', { name: 'Rate fakture' })).toBeNull()
  })

  it('does not read the plan of an edited bill that has none', async () => {
    // Other effects read v_invoice_status too: only the plan's own select counts.
    const selects: string[] = []
    const client = (jest.requireMock('../supabase') as any).supabase
    const real = client.from
    const from = jest.spyOn(client, 'from').mockImplementation((name: any) => {
      const t = real(name)
      const select = t.select
      t.select = (cols: string, ...rest: any[]) => { selects.push(String(cols)); return select(cols, ...rest) }
      return t
    })
    try {
      render(<InvoiceDialog invoice={spreadBill()} onClose={() => {}} />)
      await toStep3()
      expect(selects.length).toBeGreaterThan(0)
      expect(selects.filter(s => s.includes('plan_instalments'))).toEqual([])
    } finally {
      from.mockRestore()
    }
  })
})

describe('saving the spread and the plan', () => {
  it('calls set_invoice_spread after the links on every save of a spread bill', async () => {
    mockState.tables.transactions = [payment]
    render(<InvoiceDialog invoice={spreadBill()} onClose={() => {}} />)
    await pickPayment()
    await toStep3()
    expect((screen.getByLabelText('Rasporedi trošak') as HTMLInputElement).checked).toBe(true)
    await toStep4()
    post()

    await waitFor(() => expect(rpcCall('set_invoice_spread')).toBeTruthy())
    const linkAt = mockState.calls.findIndex(c => c.op === 'upsert' && c.name === 'invoice_transaction_links')
    const spreadAt = mockState.calls.findIndex(c => c.op === 'rpc' && c.name === 'set_invoice_spread')
    expect(linkAt).toBeGreaterThanOrEqual(0)
    expect(mockState.calls[linkAt].payload).toMatchObject({ invoice_id: 'inv-1', transaction_id: 't1' })
    expect(spreadAt).toBeGreaterThan(linkAt)
    expect(mockState.calls[spreadAt].payload).toEqual({ p_invoice: 'inv-1', p_months: 12, p_start: '2027-01-01' })
    expect(invoiceWrite('update')).not.toHaveProperty('pl_impact')
    // No plan on the bill, none asked for: the plan is not touched.
    expect(rpcCall('set_invoice_plan')).toBeUndefined()
  })

  it('turns the spread off with nulls', async () => {
    render(<InvoiceDialog invoice={spreadBill()} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    await toStep4()
    post()

    await waitFor(() => expect(rpcCall('set_invoice_spread')).toBeTruthy())
    expect(rpcCall('set_invoice_spread')!.payload).toEqual({ p_invoice: 'inv-1', p_months: null, p_start: null })
    expect(invoiceWrite('update')).not.toHaveProperty('pl_impact')
  })

  // A bill not spread yet has no months: its own P&L is sent as on any save,
  // and set_invoice_spread moves it. Should that call fail, the bill is left
  // as an ordinary save would leave it, never counted beside its payment.
  it('sends the bill\'s own P&L when the spread is turned on for the first time', async () => {
    render(<InvoiceDialog invoice={draft({ id: 'inv-5', amount: 12000, amount_rsd: 12000 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    await toStep4()
    post()

    await waitFor(() => expect(rpcCall('set_invoice_spread')).toBeTruthy())
    expect(rpcCall('set_invoice_spread')!.payload).toEqual({ p_invoice: 'inv-5', p_months: 12, p_start: '2027-01-01' })
    expect(invoiceWrite('update')).toMatchObject({ pl_impact: true })
  })

  it('sends pl_impact false on a first-time spread with a direct payment linked in the same save', async () => {
    mockState.tables.transactions = [payment]
    render(<InvoiceDialog invoice={draft({ id: 'inv-5', amount: 12000, amount_rsd: 12000 })} onClose={() => {}} />)
    await pickPayment()
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    await toStep4()
    post()

    await waitFor(() => expect(rpcCall('set_invoice_spread')).toBeTruthy())
    expect(invoiceWrite('update')).toMatchObject({ pl_impact: false })
    const linkAt = mockState.calls.findIndex(c => c.op === 'upsert' && c.name === 'invoice_transaction_links')
    expect(linkAt).toBeGreaterThanOrEqual(0)
    expect(mockState.calls.findIndex(c => c.op === 'rpc' && c.name === 'set_invoice_spread')).toBeGreaterThan(linkAt)
  })

  it('says the spread and the plan were not set when the split fails first', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={draft({ amount: 12000, amount_rsd: 12000, due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    post()

    expect(await screen.findByText('Podela nije sačuvana: kvar. Raspored troška i plan rata nisu postavljeni.')).toBeTruthy()
    expect(rpcCall('set_invoice_spread')).toBeUndefined()
    expect(rpcCall('set_invoice_plan')).toBeUndefined()
  })

  it('names only the plan when the split fails first and only the plan is on', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={draft({ due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    post()

    expect(await screen.findByText('Podela nije sačuvana: kvar. Plan rata nije postavljen.')).toBeTruthy()
  })

  it('names only the spread when the split fails first and only the spread is on', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={draft({ amount: 12000, amount_rsd: 12000 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    await toStep4()
    post()

    expect(await screen.findByText('Podela nije sačuvana: kvar. Raspored troška nije postavljen.')).toBeTruthy()
  })

  // An edit of a bill that already has a spread or a plan keeps the one it
  // had when the save stops: what was not saved is the change.
  it('says the change to the spread was not saved when the split fails on an edit of a spread bill', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={spreadBill()} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    expect(await screen.findByText('Podela nije sačuvana: kvar. Izmena rasporeda troška nije sačuvana.')).toBeTruthy()
  })

  it('says the change to the spread was not saved when the spread was being turned off', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={spreadBill()} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    await toStep4()
    post()

    expect(await screen.findByText('Podela nije sačuvana: kvar. Izmena rasporeda troška nije sačuvana.')).toBeTruthy()
  })

  it('says the change to the plan was not saved when the split fails on an edit of a planned bill', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={draft({ id: 'inv-7', plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15 })} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    expect(await screen.findByText('Podela nije sačuvana: kvar. Izmena plana rata nije sačuvana.')).toBeTruthy()
  })

  it('says the change to the plan was not saved when the plan was being turned off', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={draft({ id: 'inv-7', plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    post()

    expect(await screen.findByText('Podela nije sačuvana: kvar. Izmena plana rata nije sačuvana.')).toBeTruthy()
  })

  it('names both changes on an edit of a spread, planned bill', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={spreadBill({ plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15 })} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    expect(await screen.findByText(
      'Podela nije sačuvana: kvar. Izmena rasporeda troška nije sačuvana. Izmena plana rata nije sačuvana.',
    )).toBeTruthy()
  })

  it('names a saved spread as a change and a new plan as not set', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={spreadBill({ due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    post()

    expect(await screen.findByText(
      'Podela nije sačuvana: kvar. Izmena rasporeda troška nije sačuvana. Plan rata nije postavljen.',
    )).toBeTruthy()
  })

  it('leaves the split message alone when neither is on', async () => {
    splits().saveSplits.mockResolvedValue({ ok: false, lines: 0, message: 'Podela nije sačuvana: kvar.' })
    render(<InvoiceDialog invoice={draft()} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    expect(await screen.findByText('Podela nije sačuvana: kvar.')).toBeTruthy()
  })

  it('keeps a new bill as an ordinary one and says neither was set when the spread call fails', async () => {
    mockState.rpcErrors = { set_invoice_spread: 'SPREAD_NO_BOOK: y.' }
    render(<InvoiceDialog invoice={draft({ amount: 12000, amount_rsd: 12000, due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Rasporedi trošak'))
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    post()

    expect(await screen.findByText(
      'Faktura je sačuvana kao običan račun, ali raspored troška nije postavljen: SPREAD_NO_BOOK: y. Ni plan rata nije postavljen.',
    )).toBeTruthy()
    expect(rpcCall('set_invoice_plan')).toBeUndefined()
    // The bill itself went in as on any save, carrying its own cost.
    expect(invoiceWrite('insert')).toMatchObject({ pl_impact: true })
  })

  it('says the change to the plan was not saved when the spread call fails on an edit of a planned bill', async () => {
    mockState.rpcErrors = { set_invoice_spread: 'SPREAD_NO_BOOK: y.' }
    render(<InvoiceDialog invoice={spreadBill({ plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15 })} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    expect(await screen.findByText(
      'Faktura je sačuvana, ali izmena rasporeda troška nije sačuvana: SPREAD_NO_BOOK: y. Izmena plana rata nije sačuvana.',
    )).toBeTruthy()
    expect(rpcCall('set_invoice_plan')).toBeUndefined()
  })

  it('says the change to the plan was not saved when a plan is being turned off', async () => {
    mockState.rpcErrors = { set_invoice_spread: 'SPREAD_NO_BOOK: y.' }
    render(<InvoiceDialog invoice={spreadBill({ plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15 })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    post()

    expect(await screen.findByText(
      'Faktura je sačuvana, ali izmena rasporeda troška nije sačuvana: SPREAD_NO_BOOK: y. Izmena plana rata nije sačuvana.',
    )).toBeTruthy()
  })

  it('saves a new plan after the insert', async () => {
    render(<InvoiceDialog invoice={draft({ due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    post()

    await waitFor(() => expect(rpcCall('set_invoice_plan')).toBeTruthy())
    const insertAt = mockState.calls.findIndex(c => c.op === 'insert' && c.name === 'invoices')
    const planAt = mockState.calls.findIndex(c => c.op === 'rpc' && c.name === 'set_invoice_plan')
    expect(insertAt).toBeGreaterThanOrEqual(0)
    expect(planAt).toBeGreaterThan(insertAt)
    expect(mockState.calls[planAt].payload).toEqual({ p_invoice: 'new-inv-1', p_count: 12, p_first_due: '2027-02-15', p_day: 15 })
    // Never asked for, never on this bill: no spread call.
    expect(rpcCall('set_invoice_spread')).toBeUndefined()
  })

  it('says a new plan was not set, in the database\'s own words', async () => {
    mockState.rpcErrors = { set_invoice_plan: 'PLAN_RANGE: x' }
    render(<InvoiceDialog invoice={draft({ due_date: '2027-02-15' })} onClose={() => {}} />)
    await toStep3()
    fireEvent.click(screen.getByLabelText('Plaćanje na rate'))
    await toStep4()
    post()

    expect(await screen.findByText('Faktura je sačuvana, ali plan rata nije postavljen: PLAN_RANGE: x')).toBeTruthy()
  })

  it('says the change to a saved plan was not saved', async () => {
    mockState.rpcErrors = { set_invoice_plan: 'PLAN_AMOUNT: x' }
    render(<InvoiceDialog invoice={draft({ id: 'inv-7', plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15 })} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    expect(await screen.findByText('Faktura je sačuvana, ali izmena plana rata nije sačuvana: PLAN_AMOUNT: x')).toBeTruthy()
  })

  it('says the change to the spread was not saved, in the database\'s own words', async () => {
    mockState.rpcErrors = {
      set_invoice_spread: 'SPREAD_TX_SHARED: P&L ovog plaćanja je isključen zbog raspoređenog troška fakture PD-2026-200.',
    }
    render(<InvoiceDialog invoice={spreadBill()} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    expect(await screen.findByText(
      'Faktura je sačuvana, ali izmena rasporeda troška nije sačuvana: SPREAD_TX_SHARED: P&L ovog plaćanja je isključen zbog raspoređenog troška fakture PD-2026-200.',
    )).toBeTruthy()
  })

  it('never writes a spread or plan column through the update', async () => {
    const saved = spreadBill({
      plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15,
      spread_muted_tx_ids: ['t9'], spread_later_muted_tx_ids: ['t8'], spread_lifted_bills: ['inv-8'], spread_prior_pl: true,
    })
    render(<InvoiceDialog invoice={saved} onClose={() => {}} />)
    await toStep3()
    expect((screen.getByLabelText('Plaćanje na rate') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Broj rata') as HTMLInputElement).value).toBe('6')
    await toStep4()
    post()

    await waitFor(() => expect(rpcCall('set_invoice_plan')).toBeTruthy())
    const update = invoiceWrite('update')
    for (const col of WRITER_COLUMNS) expect(update).not.toHaveProperty(col)
    expect(rpcCall('set_invoice_spread')!.payload).toEqual({ p_invoice: 'inv-1', p_months: 12, p_start: '2027-01-01' })
    expect(rpcCall('set_invoice_plan')!.payload).toEqual({ p_invoice: 'inv-1', p_count: 6, p_first_due: '2027-02-15', p_day: 15 })
    const spreadAt = mockState.calls.findIndex(c => c.op === 'rpc' && c.name === 'set_invoice_spread')
    const planAt = mockState.calls.findIndex(c => c.op === 'rpc' && c.name === 'set_invoice_plan')
    expect(planAt).toBeGreaterThan(spreadAt)
  })

  it('inserts a duplicate of a spread, planned bill without those columns, then calls both with the new id', async () => {
    const original = spreadBill({
      plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15,
      spread_muted_tx_ids: ['t9'], spread_later_muted_tx_ids: ['t8'], spread_lifted_bills: ['inv-8'], spread_prior_pl: true,
    })
    const dup = draftFromInvoice(original, '2027-01-10')
    expect(dup.id).toBeUndefined()
    expect(dup.spread_months).toBe(12)
    render(<InvoiceDialog invoice={dup} fetchRateOnOpen onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    await waitFor(() => expect(rpcCall('set_invoice_plan')).toBeTruthy())
    const insert = invoiceWrite('insert')
    for (const col of WRITER_COLUMNS) expect(insert).not.toHaveProperty(col)
    // The original's P&L was switched off BY its spread; the copy carries
    // its own cost until set_invoice_spread moves it to the months.
    expect(insert.pl_impact).toBe(true)
    expect(rpcCall('set_invoice_spread')!.payload).toEqual({ p_invoice: 'new-inv-1', p_months: 12, p_start: '2027-01-01' })
    expect(rpcCall('set_invoice_plan')!.payload).toEqual({ p_invoice: 'new-inv-1', p_count: 6, p_first_due: '2027-02-15', p_day: 15 })
  })

  it('writes neither for a bill that has neither', async () => {
    render(<InvoiceDialog invoice={draft({ id: 'inv-5' })} onClose={() => {}} />)
    await toStep3()
    await toStep4()
    post()

    await waitFor(() => expect(invoiceWrite('update')).toBeTruthy())
    expect(await screen.findByText('Faktura je izmenjena.')).toBeTruthy()
    expect(mockState.calls.filter(c => c.op === 'rpc' && /^set_invoice_/.test(c.name))).toEqual([])
    expect(invoiceWrite('update')).toMatchObject({ pl_impact: true })
    for (const col of WRITER_COLUMNS) expect(invoiceWrite('update')).not.toHaveProperty(col)
  })
})

describe('the accrual tile', () => {
  it('is not offered on a new invoice: a cost over a period is a spread now', async () => {
    render(<InvoiceDialog invoice={draft()} onClose={() => {}} />)
    await toStep3()
    expect(screen.getByText('🔁 Ponavljajući')).toBeTruthy()
    expect(screen.queryByText('📅 Razgraničenje')).toBeNull()
  })

  it('stays for a saved invoice that has it', async () => {
    render(<InvoiceDialog invoice={draft({ id: 'inv-6', cf_type: 'accrual', cf_accrual_from: '2027-01-01', cf_accrual_to: '2027-12-31' })} onClose={() => {}} />)
    await toStep3()
    expect(screen.getByText('📅 Razgraničenje')).toBeTruthy()
    // Moved off it, the edit can still go back.
    fireEvent.click(screen.getByText('🔁 Ponavljajući'))
    expect(screen.getByText('📅 Razgraničenje')).toBeTruthy()
  })

  it('is never hidden while selected, on a draft that carries it', async () => {
    render(<InvoiceDialog invoice={draft({ cf_type: 'accrual', cf_accrual_from: '2027-01-01', cf_accrual_to: '2027-12-31' })} onClose={() => {}} />)
    await toStep3()
    expect(screen.getByText('📅 Razgraničenje')).toBeTruthy()
    // Once the draft moves off it, a new invoice no longer offers it.
    fireEvent.click(screen.getByText('🔁 Ponavljajući'))
    expect(screen.queryByText('📅 Razgraničenje')).toBeNull()
  })
})

// A bill with a spread or a plan keeps its type and document type
// (SPREAD_TYPE_LOCKED, 20261212100000): its months and instalments are a
// supplier bill's, and the OFF of either call refuses a bill that is not one
// any more. The dialog does not offer the change; the database refuses it.
describe('the type of a spread or planned bill', () => {
  const LOCKED = 'Faktura ima raspoređen trošak ili plaćanje na rate, pa joj se ne menja ni smer ni vrsta dokumenta. '
    + 'Prvo isključite „Rasporedi trošak“ i „Plaćanje na rate“.'

  const typeChip = (label: string) => screen.getByText(label)

  it.each([
    ['spread', () => spreadBill()],
    ['planned', () => draft({ id: 'inv-8', plan_count: 6, plan_first_due: '2027-02-15', plan_day: 15 })],
  ])('is locked on a %s bill, with the reason on hover', async (_kind, bill) => {
    render(<InvoiceDialog invoice={bill()} onClose={() => {}} />)
    await screen.findByDisplayValue('Primer Dobavljac doo')
    const select = screen.getByLabelText('Vrsta dokumenta') as HTMLSelectElement
    expect(select.disabled).toBe(true)
    expect(select.title).toBe(LOCKED)
    const revenue = typeChip('📥 Izlazna')
    expect(revenue.getAttribute('aria-disabled')).toBe('true')
    expect(revenue.title).toBe(LOCKED)
    expect(typeChip('📤 Ulazna').title).toBe(LOCKED)
    fireEvent.click(revenue)
    // Still a supplier's bill: the section that only a supplier's bill has is there.
    next(); next()
    await screen.findAllByText(/Korak 3 od 4/)
    expect(screen.getByLabelText('Rasporedi trošak')).toBeTruthy()
  })

  it('is open on a saved bill with neither', async () => {
    render(<InvoiceDialog invoice={draft({ id: 'inv-9' })} onClose={() => {}} />)
    await screen.findByDisplayValue('Primer Dobavljac doo')
    const select = screen.getByLabelText('Vrsta dokumenta') as HTMLSelectElement
    expect(select.disabled).toBe(false)
    expect(select.title).toBe('')
    expect(typeChip('📥 Izlazna').getAttribute('aria-disabled')).toBeNull()
  })
})
