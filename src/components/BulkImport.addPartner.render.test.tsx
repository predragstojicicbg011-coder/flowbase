import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import BulkImport from './BulkImport'

// „Dodaj novog partnera“ u Uvozu izvoda: uvek poslednji izbor u listi
// partnera reda, i kad naziv liči na postojećeg partnera; otvara formu
// partnera sa nazivom i računom sa reda, koja odmah traži registar NBS po
// računu, a sačuvani partner ostaje na redu. Izmišljeni podaci.

const ACCOUNT = '205-0000000789003-73'
const mockTables: Record<string, any[]> = {}
const mockDialog = { props: null as any }

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const b: any = {}
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'gt', 'gte', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
    b.maybeSingle = async () => ({ data: (mockTables[table] || [])[0] ?? null, error: null })
    b.single = b.maybeSingle
    b.then = (ok: any, bad: any) => Promise.resolve({ data: mockTables[table] || [], error: null }).then(ok, bad)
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
jest.mock('../contexts/SystemCategoriesContext', () => ({ useSystemCategories: () => ({}) }))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockTables.partners }))
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => [] }))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)
jest.mock('./PartnerDialog', () => (props: any) => {
  mockDialog.props = props
  return require('react').createElement('div', null, 'Forma partnera')
})

beforeEach(() => {
  mockDialog.props = null
  Object.assign(mockTables, {
    banks: [{ id: 'b1', name: 'Primer Banka RSD', company_id: 'co', currency: 'RSD' }],
    partners: [{ id: 'p1', name: 'Primer Gradnja doo' }],
    partner_accounts: [],
    pl_categories: [], pl_subcategories: [], dept_subcategories: [], expense_descriptions: [], departments: [],
    v_invoice_status: [], transactions: [], invoices: [], pl_splits: [], passthrough: [], import_logs: [],
  })
})

const line = (cols: Record<number, string>) => Array.from({ length: 18 }, (_, i) => cols[i] ?? '').join('#')
const statement = [
  'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje',
  line({ 1: '10.10.2026', 2: '41', 3: 'RSD', 6: '90.000,00', 10: ACCOUNT, 11: 'PRIMER KUPAC', 12: 'Uplata' }),
].join('\n')

const importAndOpen = async () => {
  render(<BulkImport onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Primer Banka RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
  const file = new File([statement], 'izvod.txt', { type: 'text/plain' })
  ;(file as any).arrayBuffer = async () => new TextEncoder().encode(statement).buffer
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } })
  await screen.findByText(/Spremno stavki: \d/)
  fireEvent.click(screen.getByText('🔎 Prepoznaj i pregledaj'))
  await screen.findByText(/Samo za proveru/)
  fireEvent.click(screen.getByText('PRIMER KUPAC'))
  return screen.findByPlaceholderText('Pretražite ili unesite partnera…') as Promise<HTMLInputElement>
}

describe('Dodaj novog partnera u Uvozu izvoda', () => {
  it('naziv koga nema: dugme kao ranije, sa nazivom', async () => {
    await importAndOpen()
    expect(screen.getByText('„PRIMER KUPAC“ nije u bazi partnera')).toBeInTheDocument()
    expect(screen.getByText('➕ Dodaj „PRIMER KUPAC“ kao novog partnera (uz pretragu NBS)')).toBeInTheDocument()
  })

  it('i kad naziv liči na postojećeg partnera, dodavanje je poslednji izbor', async () => {
    const field = await importAndOpen()
    fireEvent.change(field, { target: { value: 'Primer' } })
    const option = screen.getByText('➕ Dodaj „Primer“ kao novog partnera (uz pretragu NBS)')
    const existing = screen.getByText('Primer Gradnja doo')
    expect(existing.compareDocumentPosition(option) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByText(/nije u bazi partnera/)).not.toBeInTheDocument()
  })

  it('u praznom polju, čim se ono izabere', async () => {
    const field = await importAndOpen()
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.focus(field)
    expect(screen.getByText('➕ Dodaj novog partnera (uz pretragu NBS)')).toBeInTheDocument()
  })

  it('otvara formu sa nazivom i računom sa reda, traži registar po računu, i partner ostaje na redu', async () => {
    const field = await importAndOpen()
    fireEvent.mouseDown(screen.getByText('➕ Dodaj „PRIMER KUPAC“ kao novog partnera (uz pretragu NBS)'))
    expect(screen.getByText('Forma partnera')).toBeInTheDocument()
    expect(mockDialog.props).toMatchObject({ initialName: 'PRIMER KUPAC', initialAccountNumber: ACCOUNT, lookupByAccount: true })

    act(() => { mockDialog.props.onSaved({ id: 'p-new', name: 'PRIMER KUPAC DOO BEOGRAD' }) })
    expect(screen.queryByText('Forma partnera')).not.toBeInTheDocument()
    expect(field.value).toBe('PRIMER KUPAC DOO BEOGRAD')
    fireEvent.focus(field)
    expect(screen.queryByText(/Dodaj .*novog partnera/)).not.toBeInTheDocument()
  })
})
