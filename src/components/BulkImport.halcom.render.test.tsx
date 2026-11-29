import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import BulkImport from './BulkImport'
import {
  SAMPLE_LINES, SAMPLE_COVER, SAMPLE_LINE_FILE_NAME, SAMPLE_COVER_FILE_NAME, halcomCover, win1250,
} from '../services/halcomStatement.fixture'

// A Halcom (Hal E-Bank) statement is two files exported together: the lines
// and a one-line cover. Both can be chosen at once; the lines are imported
// and checked against the cover. Every figure here is invented.

const mockTables: Record<string, any[]> = {}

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
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockTables.partners }))
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => [] }))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)

beforeEach(() => {
  Object.assign(mockTables, {
    banks: [{ id: 'b1', name: 'Tekući RSD', company_id: 'co', currency: 'RSD' }],
    partners: [{ id: 'p1', name: 'Šumadija Đurđević doo' }],
    partner_accounts: [{ id: 'a1', partner_id: 'p1', account_number: '160-0000000553857-18', bank_name: 'Banca Intesa', is_primary: true }],
    pl_categories: [], pl_subcategories: [], dept_subcategories: [], expense_descriptions: [], departments: [],
    v_invoice_status: [], transactions: [], invoices: [], pl_splits: [], passthrough: [], import_logs: [],
  })
})

/** A file whose bytes are windows-1250, the way Hal E-Bank exports it. */
const fileOf = (text: string, name: string) => {
  const file = new File([text], name, { type: 'text/plain' })
  const bytes = win1250(text)
  ;(file as any).arrayBuffer = async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  return file
}

const LINES = SAMPLE_LINES.join('\r\n') + '\r\n'
const COVER = SAMPLE_COVER + '\r\n'

const choose = async (...files: File[]) => {
  render(<BulkImport onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Tekući RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  expect(input.multiple).toBe(true)
  fireEvent.change(input, { target: { files } })
}

describe('a Halcom statement', () => {
  it('both files at once: imports the lines and says they agree with the cover', async () => {
    // The cover chosen first: the order the files come in does not matter.
    await choose(fileOf(COVER, SAMPLE_COVER_FILE_NAME), fileOf(LINES, SAMPLE_LINE_FILE_NAME))
    await screen.findByText('Spremno stavki: 3')
    expect(screen.getByText(
      'Izvod 41 od 10.10.2026: 2 isplate 1.500,00 RSD i 1 uplata 9.000,00 RSD — slaže se sa zbirnim fajlom.',
    )).toBeInTheDocument()
    // The counterparty name, with its letters, and the partner found by its account.
    expect(screen.getByText('PUMPA ČAČAK')).toBeInTheDocument()
    expect(screen.getByText('Šumadija Đurđević doo')).toBeInTheDocument()
    expect(screen.getAllByText(/Halcom \(Hal E-Bank\)/).length).toBeGreaterThan(0)
  })

  it('a cover that does not agree: warns which total differs, and still imports', async () => {
    const wrong = halcomCover({
      date: '10102026', opening: 0, debitCount: 2, debitParas: 150000, creditCount: 1, creditParas: 800000, statement: 41,
    })
    await choose(fileOf(LINES, SAMPLE_LINE_FILE_NAME), fileOf(wrong, SAMPLE_COVER_FILE_NAME))
    await screen.findByText('Spremno stavki: 3')
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Izvod 41 od 10.10.2026 se ne slaže sa zbirnim fajlom: zbir uplata je 9.000,00 RSD u fajlu sa stavkama, a 8.000,00 RSD u zbirnom fajlu.')
  })

  it('the lines alone: imports, numbered by the file name, and says the check was not done', async () => {
    await choose(fileOf(LINES, SAMPLE_LINE_FILE_NAME))
    await screen.findByText('Spremno stavki: 3')
    expect(screen.getByText(
      'Izvod 41: 2 isplate 1.500,00 RSD i 1 uplata 9.000,00 RSD. Provera zbirova nije urađena jer zbirni fajl (_cov.txt) nije dodat.',
    )).toBeInTheDocument()
  })

  it('the cover alone: refuses, and asks for the file with the lines', async () => {
    await choose(fileOf(COVER, SAMPLE_COVER_FILE_NAME))
    expect(await screen.findByText(/Ovo je zbirni fajl izvoda \(_cov\.txt\) i u njemu nema stavki/)).toBeInTheDocument()
    expect(screen.getByText('Otpremite fajl da biste počeli')).toBeInTheDocument()
  })

  it('two files that are not one Halcom statement: refuses, and imports neither', async () => {
    const raiffeisen = 'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje\n#10.10.2026#41#RSD##100,00#######Neko#Nesto'
    await choose(fileOf(raiffeisen, 'a.txt'), fileOf(raiffeisen, 'b.txt'))
    expect(await screen.findByText(/Izaberite jedan fajl/)).toBeInTheDocument()
    expect(screen.getByText('Otpremite fajl da biste počeli')).toBeInTheDocument()
  })

  it('a single Raiffeisen file still imports as before, with no Halcom line', async () => {
    const raiffeisen = 'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje\n#10.10.2026#41#RSD##100,00######Neko#Nesto'
    await choose(fileOf(raiffeisen, 'izvod.txt'))
    await screen.findByText('Spremno stavki: 1')
    expect(screen.queryByText(/zbirn/)).not.toBeInTheDocument()
  })
})
