import React from 'react'
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react'
import { UnpaidInvoicesPanel } from './Reports'
import { fmtMoney } from '../utils/formatters'

// Paying unpaid bills: part of a bill, from two banks, one Halcom file each.
// The database is mocked table by table; the files are caught at the download.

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
// One object for the whole test, as the real context gives: the panel reloads
// whenever `defaultCompany` changes identity.
const mockCompanies = { defaultCompany: { id: 'co', name: 'Firma doo' }, loading: false, companies: [], showPicker: false }
jest.mock('../contexts/CompaniesContext', () => ({ useCompanies: () => mockCompanies }))
jest.mock('../contexts/DisplayCurrencyContext', () => ({
  useDisplayCurrency: () => ({ currency: 'RSD', pick: (r: any, base = 'amount') => r[`${base}_rsd`] ?? (base === 'amount' ? r.amount : null), format: (n: number | null) => (n === null ? '—' : String(n)) }),
}))
jest.mock('../navigation', () => ({ useNav: () => ({ page: 'reports', setPage: () => {} }) }))
jest.mock('../services/sef/invoiceDocuments', () => ({ invoicesWithDocuments: async () => new Set(['i1']) }))
jest.mock('../components/DocumentViewerDialog', () => ({ invoiceId, title }: any) => <div>Pregled {invoiceId} · {title}</div>)

const inv = (id: string, number: string, amount: number, partner: string) => ({
  id, invoice_number: number, amount, amount_rsd: amount, currency: 'RSD', type: 'expense',
  due_date: '2026-10-30', invoice_date: '2026-10-01', partner_id: `p-${id}`, account_number: '205-0000000654321-11',
  model: '97', reference_number: null, status: 'unpaid', partners: { id: `p-${id}`, name: partner, address: 'Ulica 1', city: 'Beograd' },
})

let downloads: string[] = []
let blobs: Blob[] = []
const textOf = (blob: Blob) => new Promise<string>(ok => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.readAsText(blob) })
beforeEach(() => {
  downloads = []
  Object.assign(mockTables, {
    company_bank_accounts: [
      { id: 'b1', bank_name: 'Banca Intesa', account_number: '160-0000000111111-11', is_primary: true, currency: 'RSD' },
      { id: 'b2', bank_name: 'OTP banka', account_number: '325-0000000222222-22', is_primary: false, currency: 'RSD' },
    ],
    company_profiles: [{ full_legal_name: 'Firma doo', city: 'Beograd', address: 'Adresa' }],
    v_invoice_status: [
      { id: 'i1', calculated_status: 'unpaid', amount: 100000, paid_amount: 0, due_now: 100000, due_now_rsd: 100000, next_due_date: '2026-10-30', has_plan: false },
      { id: 'i2', calculated_status: 'unpaid', amount: 50000, paid_amount: 0, due_now: 50000, due_now_rsd: 50000, next_due_date: '2026-10-30', has_plan: false },
    ],
    invoices: [inv('i1', 'F-1', 100000, 'Beton Plus'), inv('i2', 'F-2', 50000, 'Armatura')],
    partner_accounts: [],
  })
  blobs = []
  ;(global as any).URL.createObjectURL = jest.fn((blob: Blob) => { blobs.push(blob); return 'blob:x' })
  ;(global as any).URL.revokeObjectURL = jest.fn()
  jest.spyOn(window, 'confirm').mockReturnValue(true)
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download) })
})

const open = async () => {
  render(<UnpaidInvoicesPanel onClose={() => {}} />)
  await screen.findByText('Beton Plus')
}

describe('paying unpaid bills', () => {
  it('pays part of a bill, shows what stays, and sums only what is paid', async () => {
    await open()
    fireEvent.click(screen.getByLabelText('Plati F-1'))
    const amount = screen.getByLabelText('Iznos za plaćanje F-1') as HTMLInputElement
    expect(amount.value).toBe('100000,00')
    fireEvent.change(amount, { target: { value: '40.000,00' } })
    expect(screen.getByText(/60\.000,00|60000,00|60,000\.00/)).toBeInTheDocument()
    // The subtotal at the top, and the Intesa file's total.
    expect(screen.getAllByText('40.000,00 RSD')).toHaveLength(2)
  })

  it('refuses more than is owed, and leaves that line out of the files', async () => {
    await open()
    fireEvent.click(screen.getByLabelText('Plati F-1'))
    fireEvent.change(screen.getByLabelText('Iznos za plaćanje F-1'), { target: { value: '150000' } })
    expect(screen.getByRole('alert')).toHaveTextContent('veći od onoga što je ostalo')
    expect(screen.queryByText('↓ Izvezi')).not.toBeInTheDocument()
  })

  it('pays bills from two banks in one window, one file per bank', async () => {
    await open()
    fireEvent.click(screen.getByLabelText('Plati F-1'))
    fireEvent.click(screen.getByLabelText('Plati F-2'))
    fireEvent.change(screen.getByLabelText('Banka F-2'), { target: { value: 'b2' } })
    fireEvent.change(screen.getByLabelText('Šifra plaćanja F-2'), { target: { value: '254' } })
    const buttons = screen.getAllByText('↓ Izvezi')
    expect(buttons).toHaveLength(2)
    expect(screen.getByText(/Banca Intesa/, { selector: 'b' }).parentElement).toHaveTextContent('221 (1)')
    expect(screen.getByText(/OTP banka/, { selector: 'b' }).parentElement).toHaveTextContent('254 (1)')
    // One file at a time: the second button waits until the first is done.
    fireEvent.click(buttons[0])
    await waitFor(() => expect(downloads).toHaveLength(1))
    await waitFor(() => expect(screen.getAllByText('↓ Izvezi')[1]).toBeEnabled())
    fireEvent.click(screen.getAllByText('↓ Izvezi')[1])
    await waitFor(() => expect(downloads).toHaveLength(2))
    expect(downloads[0]).toMatch(/^nalozi_BANCA_INTESA_111111_\d{6}\.txt$/)
    expect(downloads[1]).toMatch(/^nalozi_OTP_BANKA_222222_\d{6}\.txt$/)
  })

  it('moves every ticked bill to one bank at once', async () => {
    await open()
    fireEvent.click(screen.getByLabelText('Plati F-1'))
    fireEvent.click(screen.getByLabelText('Plati F-2'))
    fireEvent.change(screen.getByLabelText('Banka za sve izabrane'), { target: { value: 'b2' } })
    expect((screen.getByLabelText('Banka F-1') as HTMLSelectElement).value).toBe('b2')
    expect((screen.getByLabelText('Banka F-2') as HTMLSelectElement).value).toBe('b2')
    expect(screen.getAllByText('↓ Izvezi')).toHaveLength(1)
    expect(within(screen.getByText(/OTP banka/, { selector: 'b' }).parentElement!).getByText(/2 naloga/)).toBeInTheDocument()
  })

  it('asks to confirm the account the file is for, and downloads nothing without it', async () => {
    ;(window.confirm as jest.Mock).mockReturnValue(false)
    await open()
    fireEvent.click(screen.getByLabelText('Plati F-1'))
    fireEvent.click(screen.getByText('↓ Izvezi'))
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/SAMO.*Banca Intesa.*160-0000000111111-11/s))
    expect(downloads).toHaveLength(0)
  })
})

describe('credit and debit notes in the unpaid list', () => {
  beforeEach(() => {
    mockTables.v_invoice_status = [
      { id: 'i1', calculated_status: 'partial', amount: 120000, paid_amount: 0, document_type: 'invoice', adjustments: -20000, unlinked: false, due_now: 100000, due_now_rsd: 100000, next_due_date: '2026-10-30', has_plan: false },
      { id: 'i2', calculated_status: 'unpaid', amount: 50000, paid_amount: 0, document_type: 'invoice', adjustments: 0, unlinked: false, due_now: 50000, due_now_rsd: 50000, next_due_date: '2026-10-30', has_plan: false },
      { id: 'n1', calculated_status: 'unpaid', amount: -3000, paid_amount: 0, document_type: 'credit_note', adjustments: 0, unlinked: true, invoice_number: 'KO-1/25', partner_name: 'Armatura' },
    ]
    mockTables.invoices = [inv('i1', 'F-1', 120000, 'Beton Plus'), inv('i2', 'F-2', 50000, 'Armatura')]
  })

  it('offers what is left after the credit note and says why', async () => {
    await open()
    expect(screen.getByText('knjižno odobrenje −20.000,00 RSD')).toBeInTheDocument()
    expect(screen.getByText('UMANJENO ODOBRENJEM')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Plati F-1'))
    expect((screen.getByLabelText('Iznos za plaćanje F-1') as HTMLInputElement).value).toBe('100000,00')
  })

  it('never lists a note as a bill to pay, and warns about one not linked', async () => {
    await open()
    expect(screen.queryByText('KO-1/25')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Plati KO-1/25')).not.toBeInTheDocument()
    expect(screen.getByText('1 knjižno odobrenje nije vezano za račun')).toBeInTheDocument()
  })

  it('offers a debit note to pay by itself, at the account on it, and leaves its paid bill out', async () => {
    mockTables.v_invoice_status = [
      { id: 'd1', calculated_status: 'unpaid', amount: 55088.59, paid_amount: 0, document_type: 'debit_note', adjustments: 0, unlinked: false, due_now: 55088.59, due_now_rsd: 55088.59, next_due_date: '2026-10-30', has_plan: false },
    ]
    mockTables.invoices = [{ ...inv('d1', 'KZ-103/26', 55088.59, 'Wiener'), account_number: '340-0000000034018-17' }]
    render(<UnpaidInvoicesPanel onClose={() => {}} />)
    await screen.findByText('Wiener')
    fireEvent.click(await screen.findByLabelText('Plati KZ-103/26'))
    expect((screen.getByLabelText('Iznos za plaćanje KZ-103/26') as HTMLInputElement).value).toBe('55088,59')
    expect(screen.getByText('340-0000000034018-17')).toBeInTheDocument()
  })
})

describe('proformas and final invoices in the unpaid list', () => {
  beforeEach(() => {
    mockTables.v_invoice_status = [
      { id: 'i1', calculated_status: 'partial', amount: 17340, paid_amount: 0, document_type: 'invoice', adjustments: 0, advance_used: 13260, unlinked: false, due_now: 4080, due_now_rsd: 4080, next_due_date: '2026-10-30', has_plan: false },
      { id: 'i2', calculated_status: 'unpaid', amount: 200000, paid_amount: 0, document_type: 'proforma', adjustments: 0, advance_used: 0, unlinked: false, due_now: 200000, due_now_rsd: 200000, next_due_date: '2026-10-30', has_plan: false },
      { id: 'a1', calculated_status: 'paid', amount: 18144, paid_amount: 0, document_type: 'advance_invoice', adjustments: 0, advance_used: 0, unlinked: false },
    ]
    mockTables.invoices = [inv('i1', '427/26', 17340, 'Beton Plus'), { ...inv('i2', 'PR-1', 200000, 'Armatura'), document_type: 'proforma' }]
  })

  it('offers a proforma, marked, and what a final invoice owes after its advance', async () => {
    await open()
    expect(screen.getByText('PREDRAČUN')).toBeInTheDocument()
    expect(screen.getByText('avans −13.260,00 RSD')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Plati 427/26'))
    expect((screen.getByLabelText('Iznos za plaćanje 427/26') as HTMLInputElement).value).toBe('4080,00')
  })
})

describe('the payee account of a bill booked from SEF', () => {
  const twoAccounts = [
    { id: 'pa1', partner_id: 'p-i1', account_number: '265-1110312345678-24', bank_name: 'Raiffeisen banka', is_primary: false, currency: 'RSD' },
    { id: 'pa2', partner_id: 'p-i1', account_number: '160-0000000553857-18', bank_name: 'Banca Intesa', is_primary: true, currency: 'RSD' },
  ]

  it('is chosen although the bill writes the number in another form', async () => {
    mockTables.partner_accounts = twoAccounts
    mockTables.invoices = [{ ...inv('i1', 'F-1', 100000, 'Beton Plus'), account_number: '265111031234567824' }]
    await open()
    expect((screen.getByLabelText('Račun primaoca F-1') as HTMLSelectElement).value).toBe('pa1')
  })

  it('a number on the bill the partner does not have saved is offered and chosen', async () => {
    mockTables.partner_accounts = twoAccounts
    mockTables.invoices = [{ ...inv('i1', 'F-1', 100000, 'Beton Plus'), account_number: '205-0000000654321-11' }]
    await open()
    const select = screen.getByLabelText('Račun primaoca F-1') as HTMLSelectElement
    expect(select.selectedOptions[0].textContent).toBe('205-0000000654321-11 — Sa fakture')
    fireEvent.change(select, { target: { value: 'pa2' } })
    expect(select.value).toBe('pa2')
    fireEvent.change(select, { target: { value: 'bill' } })
    expect(select.selectedOptions[0].textContent).toBe('205-0000000654321-11 — Sa fakture')
  })
})

describe('the PDF of a bill in the unpaid list', () => {
  it('is shown in place for a bill that has one, and not offered for one without', async () => {
    await open()
    expect(await screen.findByLabelText('PDF F-1')).toBeInTheDocument()
    expect(screen.queryByLabelText('PDF F-2')).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('PDF F-1'))
    expect(screen.getByText('Pregled i1 · Beton Plus · F-1')).toBeInTheDocument()
    expect(screen.getByText('Armatura')).toBeInTheDocument()
  })
})

describe('the model on the payment order', () => {
  it('is the one on the bill: a bill with no model is exported with none, never 97', async () => {
    mockTables.invoices = [
      { ...inv('i1', 'F-1', 100000, 'Beton Plus'), model: null, reference_number: '2026-555' },
      { ...inv('i2', 'F-2', 50000, 'Armatura'), model: '97', reference_number: '12-2026-01' },
    ]
    mockTables.partner_accounts = [{ id: 'pa1', partner_id: 'p-i1', account_number: '205-0000000654321-11', bank_name: 'NLB', is_primary: true, currency: 'RSD', model: '97' }]
    await open()
    fireEvent.click(screen.getByLabelText('Plati F-1'))
    fireEvent.click(screen.getByLabelText('Plati F-2'))
    fireEvent.click(screen.getAllByText('↓ Izvezi')[0])
    await waitFor(() => expect(blobs.length).toBe(1))
    const lines = (await textOf(blobs[0])).split(/\r?\n/)
    const f1 = lines.find(l => l.includes('2026-555'))!
    const f2 = lines.find(l => l.includes('12-2026-01'))!
    expect(f1.slice(184, 186)).toBe('  ')
    expect(f2.slice(184, 186)).toBe('97')
  })
})

describe('instalment plans in the unpaid list', () => {
  // A plan is to pay only from the month an instalment falls due: the list
  // reads `due_now` and `next_due_date`, never the whole bill or its due date.
  const plan = (id: string, number: string, partner: string, dueNow: number, next: string) => ({
    view: {
      id, calculated_status: 'unpaid', amount: 1200, paid_amount: 0, document_type: 'invoice', adjustments: 0, unlinked: false,
      due_now: dueNow, due_now_rsd: dueNow, next_due_date: next, has_plan: true,
    },
    row: { ...inv(id, number, 1200, partner), due_date: '2027-01-15' },
  })
  const dueNow = plan('p1', 'PL-1', 'Kamen Primer', 100, '2027-03-15')
  const overdue = plan('p2', 'PL-2', 'Drvo Primer', 200, '2027-02-15')
  const nextMonth = plan('p3', 'PL-3', 'Staklo Primer', 0, '2027-04-15')

  beforeEach(() => {
    mockTables.v_invoice_status = [dueNow.view, overdue.view, nextMonth.view]
    mockTables.invoices = [dueNow.row, overdue.row, nextMonth.row]
  })

  const openPlans = async () => {
    render(<UnpaidInvoicesPanel onClose={() => {}} />)
    await screen.findByText('Kamen Primer')
  }

  it('does not list a plan with nothing due this month', async () => {
    await openPlans()
    expect(screen.queryByText('Staklo Primer')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Plati PL-3')).not.toBeInTheDocument()
  })

  it('shows what is due now, and starts the payment at that, not the whole plan', async () => {
    await openPlans()
    expect(screen.getByText(`Dospelo sada: ${fmtMoney(100, 'RSD')}`)).toBeInTheDocument()
    expect(screen.queryByText(/^Preostalo: /)).not.toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Plati PL-1'))
    expect((screen.getByLabelText('Iznos za plaćanje PL-1') as HTMLInputElement).value).toBe('100,00')
  })

  it('pays ahead up to what remains of the plan, and refuses more', async () => {
    await openPlans()
    fireEvent.click(screen.getByLabelText('Plati PL-1'))
    const amount = screen.getByLabelText('Iznos za plaćanje PL-1') as HTMLInputElement
    fireEvent.change(amount, { target: { value: '700' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('↓ Izvezi')).toBeInTheDocument()
    fireEvent.change(amount, { target: { value: '1200,01' } })
    expect(screen.getByRole('alert')).toHaveTextContent('Iznos je veći od onoga što je ostalo da se plati.')
    expect(screen.queryByText('↓ Izvezi')).not.toBeInTheDocument()
  })

  it('shows the next instalment due as the due date', async () => {
    await openPlans()
    expect(screen.getByText('2027-03-15')).toBeInTheDocument()
    expect(screen.queryByText('2027-01-15')).not.toBeInTheDocument()
  })

  it('says under the as-of date that a plan counts what is due this month', async () => {
    await openPlans()
    expect(screen.getByText('Fakture na rate računaju se po onome što dospeva ovog meseca.')).toBeInTheDocument()
  })

  it('reads overdue by the next instalment due', async () => {
    await openPlans()
    fireEvent.change(screen.getByLabelText('Stanje na dan'), { target: { value: '2027-03-11' } })
    fireEvent.change(screen.getByDisplayValue('Sve neplaćene'), { target: { value: 'overdue' } })
    expect(screen.getByText('Drvo Primer')).toBeInTheDocument()
    expect(screen.queryByText('Kamen Primer')).not.toBeInTheDocument()
    fireEvent.change(screen.getByDisplayValue('Samo u kašnjenju'), { target: { value: 'upcoming' } })
    expect(screen.getByText('Kamen Primer')).toBeInTheDocument()
    expect(screen.queryByText('Drvo Primer')).not.toBeInTheDocument()
  })

  it('counts in the header only what is due now', async () => {
    await openPlans()
    // 100 + 200 due now; the plan due next month is not listed.
    // In the header and in the footer total alike.
    expect(screen.getAllByText('300')).toHaveLength(2)
    expect(screen.getByText('· 2 fakture')).toBeInTheDocument()
  })
})
