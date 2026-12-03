import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import InvoiceDialog from './InvoiceDialog'

// The bill's account and the partner's saved accounts: recognised in any
// written form, and saved to the partner from the form when it is new.

const mockState = {
  tables: {} as Record<string, any[]>,
  inserted: [] as { table: string; payload: any }[],
  partnerExtra: {} as Record<string, unknown>,
}

function mockQuery(table: string) {
  const result = () => {
    if (table === 'pl_categories') return { data: [{ id: 'c1', name: 'Materijal', type: 'expense', sort_order: 1 }], error: null }
    if (table === 'departments') return { data: [{ id: 'd1', name: 'Gradilište', sort_order: 1 }], error: null }
    return { data: mockState.tables[table] || [], error: null }
  }
  const q: any = {}
  for (const m of ['select', 'eq', 'neq', 'is', 'in', 'gt', 'order', 'range', 'limit']) q[m] = () => q
  q.insert = (payload: any) => {
    mockState.inserted.push({ table, payload })
    const ins: any = {}
    ins.select = () => ins
    ins.single = async () => ({ data: { id: `${table}-new`, ...(Array.isArray(payload) ? payload[0] : payload) }, error: null })
    return ins
  }
  q.maybeSingle = async () => result()
  q.single = async () => result()
  q.then = (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad)
  return q
}

jest.mock('../supabase', () => ({
  supabase: { from: (t: string) => mockQuery(t), rpc: () => Promise.resolve({ data: null, error: null }) },
}))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'co1', name: 'Firma', currencies: ['RSD'] }], defaultCompany: { id: 'co1', name: 'Firma' }, showPicker: false }),
}))
jest.mock('../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [] }) }))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => [{ id: 'p1', name: 'Lukoil Srbija a.d.', ...mockState.partnerExtra }] }))
jest.mock('../services/quickFillStore', () => ({ fetchScripts: async () => [], saveScript: async () => ({}), whyNotSavable: () => null }))
jest.mock('../services/saveSplits', () => ({ loadSplits: async () => [], saveSplits: async () => ({ ok: true, lines: 0, message: '' }) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)

const draft = (over: Record<string, unknown> = {}) => ({
  company_id: 'co1', partner_id: 'p1', partners: { name: 'Lukoil Srbija a.d.' },
  invoice_number: 'F-1', invoice_date: '2026-10-08', type: 'expense', currency: 'RSD', amount: 1000,
  exchange_rate: 1, eur_rate: 117.2, account_number: '160-553857-18', ...over,
})

beforeEach(() => {
  mockState.tables = {}
  mockState.inserted = []
  mockState.partnerExtra = {}
})

describe('the partner\'s account on the bill', () => {
  it('is recognised although the bill writes it short', async () => {
    mockState.tables.partner_accounts = [
      { id: 'a1', partner_id: 'p1', account_number: '160-0000000553857-18', bank_name: 'Banca Intesa', is_primary: true, currency: 'RSD' },
    ]
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} />)
    await screen.findByText('Pronađeno računa: 1')
    expect(screen.queryByText('+ Sačuvaj račun kod partnera')).not.toBeInTheDocument()
  })

  it('a new one is saved to the partner from the form, in full form and with its bank', async () => {
    mockState.tables.partner_accounts = [
      { id: 'a1', partner_id: 'p1', account_number: '265-1100310002899-82', bank_name: 'Raiffeisen banka', is_primary: true, currency: 'RSD' },
    ]
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} />)
    fireEvent.click(await screen.findByText('+ Sačuvaj račun kod partnera'))
    await waitFor(() => expect(mockState.inserted.filter(i => i.table === 'partner_accounts')).toHaveLength(1))
    expect(mockState.inserted[0].payload).toEqual({
      partner_id: 'p1', account_number: '160-0000000553857-18', bank_name: 'Banca Intesa', currency: 'RSD', is_primary: false,
    })
    expect(await screen.findByText('Račun je sačuvan kod partnera.')).toBeInTheDocument()
  })

  it('the first account of a partner becomes the main one', async () => {
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} />)
    fireEvent.click(await screen.findByText('+ Sačuvaj račun kod partnera'))
    await waitFor(() => expect(mockState.inserted).toHaveLength(1))
    expect(mockState.inserted[0].payload.is_primary).toBe(true)
  })
})

/** A new bill, the partner picked from the list afterwards. */
const pickPartner = async () => {
  fireEvent.change(screen.getByPlaceholderText('Pretraga partnera…'), { target: { value: 'Lukoil' } })
  fireEvent.click(await screen.findByText('Lukoil Srbija a.d.'))
}

describe('a dedicated account of the partner', () => {
  it('is marked in the list of accounts', async () => {
    mockState.tables.partner_accounts = [
      { id: 'a1', partner_id: 'p1', account_number: '105-0000000000001-11', bank_name: 'Izmišljena Banka', is_primary: false, is_dedicated: true, currency: 'RSD' },
      { id: 'a2', partner_id: 'p1', account_number: '105-0000000000002-22', bank_name: 'Izmišljena Banka', is_primary: true, is_dedicated: false, currency: 'RSD' },
    ]
    render(<InvoiceDialog onClose={() => {}} invoice={draft({ account_number: '105-0000000000002-22' })} />)
    await screen.findByText('Pronađeno računa: 2')
    expect(screen.getByText('105-0000000000001-11 — Izmišljena Banka · namenski')).toBeInTheDocument()
    expect(screen.getByText('105-0000000000002-22 — Izmišljena Banka ★')).toBeInTheDocument()
  })

  it('is not offered on a new bill of a partner who has only dedicated accounts', async () => {
    mockState.tables.partner_accounts = [
      { id: 'a1', partner_id: 'p1', account_number: '105-0000000000001-11', bank_name: 'Izmišljena Banka', is_primary: false, is_dedicated: true, currency: 'RSD' },
    ]
    render(<InvoiceDialog onClose={() => {}} invoice={draft({ account_number: '' })} />)
    await screen.findByText('Pronađeno računa: 1')
    expect((screen.getByPlaceholderText('Tekući račun partnera') as HTMLInputElement).value).toBe('')
  })

  /** The old single-account column may hold the very number marked dedicated,
   *  so it is a fallback only for a partner with no saved accounts at all. */
  it('is not brought back from the legacy account column when it is the only saved one', async () => {
    mockState.partnerExtra = { account_number: '105-0000000000001-11' }
    mockState.tables.partner_accounts = [
      { id: 'a1', partner_id: 'p1', account_number: '105-0000000000001-11', bank_name: 'Izmišljena Banka', is_primary: false, is_dedicated: true, currency: 'RSD' },
    ]
    render(<InvoiceDialog onClose={() => {}} invoice={draft({ partner_id: null, partners: null, account_number: '' })} />)
    await pickPartner()
    await screen.findByText('Pronađeno računa: 1')
    expect((screen.getByPlaceholderText('Tekući račun partnera') as HTMLInputElement).value).toBe('')
  })

  it('still falls back to the legacy account column for a partner with no saved accounts', async () => {
    mockState.partnerExtra = { account_number: '105-0000000000003-33' }
    render(<InvoiceDialog onClose={() => {}} invoice={draft({ partner_id: null, partners: null, account_number: '' })} />)
    await pickPartner()
    await waitFor(() => expect((screen.getByPlaceholderText('Tekući račun partnera') as HTMLInputElement).value).toBe('105-0000000000003-33'))
  })

  it('does not stop the first ordinary account from becoming the main one', async () => {
    mockState.tables.partner_accounts = [
      { id: 'a1', partner_id: 'p1', account_number: '105-0000000000001-11', bank_name: 'Izmišljena Banka', is_primary: false, is_dedicated: true, currency: 'RSD' },
    ]
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} />)
    fireEvent.click(await screen.findByText('+ Sačuvaj račun kod partnera'))
    await waitFor(() => expect(mockState.inserted).toHaveLength(1))
    expect(mockState.inserted[0].payload.is_primary).toBe(true)
  })
})

describe('the source documents in the header', () => {
  it('opens the invoice PDF and an attachment from the header while booking', async () => {
    const pdf = jest.fn()
    const att = jest.fn()
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} sourceDocuments={[{ label: 'Račun (SEF)', open: pdf }, { label: 'OTP-1', open: att }]} />)
    fireEvent.click(screen.getByText('📎 Račun i prilozi (2)'))
    fireEvent.click(screen.getByText('OTP-1'))
    expect(att).toHaveBeenCalled()
    fireEvent.click(screen.getByText('📎 Račun i prilozi (2)'))
    fireEvent.click(screen.getByText('Račun (SEF)'))
    expect(pdf).toHaveBeenCalled()
  })

  it('is not there for a bill typed by hand', async () => {
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} />)
    expect(screen.queryByText(/Račun i prilozi/)).not.toBeInTheDocument()
  })
})

describe('saving the account', () => {
  it('a double click saves it once', async () => {
    render(<InvoiceDialog onClose={() => {}} invoice={draft()} />)
    const btn = await screen.findByText('+ Sačuvaj račun kod partnera')
    fireEvent.click(btn)
    fireEvent.click(btn)
    await screen.findByText('Račun je sačuvan kod partnera.')
    expect(mockState.inserted.filter(i => i.table === 'partner_accounts')).toHaveLength(1)
  })
})
