import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { UnpaidInvoicesPanel } from './Reports'

// The selection's subtotal in euros, for a line of a bill paid in instalments.
// A plan's line may pay ahead of what is due now, so its euro figure is the
// line's own amount at the bill's rates -- not what is due now scaled by the
// share of the bill the line pays. Every firm and figure is invented.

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
jest.mock('../contexts/DisplayCurrencyContext', () => ({
  useDisplayCurrency: () => ({
    currency: 'EUR',
    pick: (r: any, base = 'amount') => r[`${base}_eur`] ?? null,
    format: (n: number | null) => (n === null ? '—' : `€${n.toFixed(2)}`),
  }),
}))
jest.mock('../navigation', () => ({ useNav: () => ({ page: 'reports', setPage: () => {} }) }))
jest.mock('../services/sef/invoiceDocuments', () => ({ invoicesWithDocuments: async () => new Set() }))

beforeEach(() => {
  Object.assign(mockTables, {
    company_bank_accounts: [
      { id: 'b1', bank_name: 'Primer banka', account_number: '160-0000000111111-11', is_primary: true, currency: 'RSD' },
    ],
    company_profiles: [{ full_legal_name: 'Firma doo', city: 'Beograd', address: 'Adresa' }],
    // 1.200 RSD at 120 RSD a euro, in twelve instalments of 100; one is due now.
    v_invoice_status: [
      { id: 'p1', calculated_status: 'unpaid', amount: 1200, paid_amount: 0, document_type: 'invoice', adjustments: 0, unlinked: false,
        due_now: 100, due_now_rsd: 100, due_now_eur: 0.83, next_due_date: '2027-03-15', has_plan: true },
    ],
    invoices: [{
      id: 'p1', invoice_number: 'PL-1', amount: 1200, amount_rsd: 1200, amount_eur: 10, currency: 'RSD',
      exchange_rate: 1, eur_rate: 120, type: 'expense', due_date: '2027-01-15', invoice_date: '2027-01-10',
      partner_id: 'pp1', account_number: '205-0000000654321-11', model: '97', reference_number: null, status: 'unpaid',
      partners: { id: 'pp1', name: 'Kamen Primer', address: 'Ulica 1', city: 'Beograd' },
    }],
    partner_accounts: [],
  })
})

const subtotal = () => {
  // eslint-disable-next-line testing-library/no-node-access
  const box = screen.getByText('Ukupno EUR').parentElement as HTMLElement
  return within(box)
}

describe('the euro subtotal of a selected plan line', () => {
  it('is the line\'s own amount at the bill\'s rates', async () => {
    render(<UnpaidInvoicesPanel onClose={() => {}} />)
    await screen.findByText('Kamen Primer')
    fireEvent.click(screen.getByLabelText('Plati PL-1'))
    // The line starts at what is due now: 100 RSD is 0,83 EUR.
    expect((screen.getByLabelText('Iznos za plaćanje PL-1') as HTMLInputElement).value).toBe('100,00')
    expect(subtotal().getByText('€0.83')).toBeInTheDocument()
    // Paying ahead: 600 RSD is 5 EUR, not 0,83 x 600/1.200.
    fireEvent.change(screen.getByLabelText('Iznos za plaćanje PL-1'), { target: { value: '600' } })
    expect(subtotal().getByText('€5.00')).toBeInTheDocument()
    // The whole of what is left: 1.200 RSD is 10 EUR.
    fireEvent.change(screen.getByLabelText('Iznos za plaćanje PL-1'), { target: { value: '1200' } })
    expect(subtotal().getByText('€10.00')).toBeInTheDocument()
  })
})
