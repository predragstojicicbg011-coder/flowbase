import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import BankStatementDialog from './BankStatementDialog'

// „Dodaj novog partnera“ na redu ručnog unosa izvoda: uvek poslednji izbor u
// listi partnera, otvara formu partnera popunjenu nazivom i računom sa reda,
// i sačuvani partner ostaje na tom redu. Ime ukucano bez izbora i dalje se
// pri knjiženju upisuje kao partner samo sa nazivom. Izmišljeni podaci.

const ACCOUNT = '160-0000000123401-25'

const mockState = {
  tables: {} as Record<string, any[]>,
  writes: [] as { table: string; op: string; payload: any }[],
  seq: 0,
}
const mockDialog = { props: null as any }

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false }
    const matches = (r: any) => st.filters.every(([c, v]: [string, any]) => r[c] === v)
    const settle = () => {
      const all = mockState.tables[table] || []
      if (st.op === 'insert') {
        const list = ([] as any[]).concat(st.payload)
        const made = list.map(p => ({ id: `${table}-new-${++mockState.seq}`, ...p }))
        mockState.writes.push({ table, op: 'insert', payload: st.payload })
        mockState.tables[table] = [...all, ...made]
        return { data: st.single ? made[0] : made, error: null }
      }
      if (st.op === 'update' || st.op === 'delete') {
        mockState.writes.push({ table, op: st.op, payload: st.payload })
        return { data: null, error: null }
      }
      const rows = all.filter(matches)
      if (st.single) return { data: rows[0] ?? null, error: null }
      return { data: rows, count: rows.length, error: null }
    }
    const b: any = {}
    for (const m of ['select', 'neq', 'in', 'is', 'gt', 'gte', 'lt', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
    b.eq = (col: string, v: any) => { st.filters.push([col, v]); return b }
    b.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return b }
    b.update = (payload: any) => { st.op = 'update'; st.payload = payload; return b }
    b.delete = () => { st.op = 'delete'; return b }
    b.single = async () => { st.single = true; return settle() }
    b.maybeSingle = b.single
    b.then = (ok: any, bad: any) => Promise.resolve(settle()).then(ok, bad)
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
  const ctx = { companies: [{ id: 'co', name: 'Izmišljena Firma doo' }], defaultCompany: { id: 'co', name: 'Izmišljena Firma doo' }, showPicker: false, loading: false }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => ({ useSystemCategories: () => ({ map: {}, loading: false }) }))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockState.tables.partners }))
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
  mockState.writes.length = 0
  mockState.seq = 0
  mockDialog.props = null
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  mockState.tables = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    partners: [], partner_accounts: [],
    pl_categories: [], pl_subcategories: [], departments: [],
    v_invoice_status: [], transactions: [], passthrough: [], credits: [], credit_installments: [],
    invoices: [], invoice_transaction_links: [], pl_splits: [], import_logs: [],
    feature_flags: [], closed_periods: [],
  }
})

const openDialog = async () => {
  render(<BankStatementDialog onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Izmišljena Banka RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
}
const cell = (placeholder: string, index = 0) => screen.getAllByPlaceholderText(placeholder)[index] as HTMLInputElement
const header = (index = 0) => cell('Opis', index).parentElement as HTMLElement
const partnerField = () => cell('Naziv partnera')
const ADD = '➕ Dodaj novog partnera (uz pretragu NBS)'

const fillRow = () => {
  fireEvent.change(header().querySelector('input[type="date"]')!, { target: { value: '2026-11-12' } })
  fireEvent.change(cell('Opis'), { target: { value: 'Uplata kupca' } })
  fireEvent.change(cell('Uplata'), { target: { value: '300' } })
}
const post = async () => {
  fireEvent.click(screen.getByText(/^Proknjiži \(\d+\)$/))
  await screen.findByText('Izvod je proknjižen.')
}
const wrote = (table: string) => mockState.writes.filter(w => w.table === table && w.op === 'insert').flatMap(w => ([] as any[]).concat(w.payload))

describe('Dodaj novog partnera na redu izvoda', () => {
  it('je poslednji izbor i kad ime liči na postojećeg partnera', async () => {
    mockState.tables.partners = [{ id: 'p1', name: 'Primer Trgovina doo' }]
    await openDialog()
    fireEvent.change(partnerField(), { target: { value: 'Primer' } })
    const option = screen.getByText(ADD)
    expect(screen.getByText('Primer Trgovina doo')).toBeInTheDocument()
    expect(screen.getByText('Primer Trgovina doo').compareDocumentPosition(option) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('postoji i u praznom polju, čim se ono izabere', async () => {
    await openDialog()
    expect(screen.queryByText(ADD)).not.toBeInTheDocument()
    fireEvent.focus(partnerField())
    expect(screen.getByText(ADD)).toBeInTheDocument()
    fireEvent.blur(partnerField())
    expect(screen.queryByText(ADD)).not.toBeInTheDocument()
  })

  it('otvara formu partnera sa nazivom i računom sa reda, i traži registar po računu', async () => {
    await openDialog()
    fireRowAccount()
    fireEvent.change(partnerField(), { target: { value: 'PRIMER TRG' } })
    fireEvent.mouseDown(screen.getByText(ADD))
    expect(screen.getByText('Forma partnera')).toBeInTheDocument()
    expect(mockDialog.props).toMatchObject({ initialName: 'PRIMER TRG', initialAccountNumber: ACCOUNT, lookupByAccount: true })
  })

  it('sačuvani partner ostaje na redu i knjiži se sa njim, bez novog partnera samo sa nazivom', async () => {
    await openDialog()
    fillRow()
    fireEvent.change(partnerField(), { target: { value: 'PRIMER TRG' } })
    fireEvent.mouseDown(screen.getByText(ADD))
    act(() => { mockDialog.props.onSaved({ id: 'p-new', name: 'PRIMER TRGOVINA DOO' }) })
    expect(screen.queryByText('Forma partnera')).not.toBeInTheDocument()
    expect(partnerField().value).toBe('PRIMER TRGOVINA DOO')
    fireEvent.focus(partnerField())
    expect(screen.queryByText(ADD)).not.toBeInTheDocument()

    await post()
    expect(wrote('partners')).toEqual([])
    const tx = wrote('transactions')
    expect(tx).toHaveLength(1)
    expect(tx[0].partner_id).toBe('p-new')
  })

  it('ime ukucano bez izbora i dalje postaje partner samo sa nazivom, kao ranije', async () => {
    await openDialog()
    fillRow()
    fireEvent.change(partnerField(), { target: { value: 'Neki Kupac doo' } })
    expect(screen.getByText('Novi partner: „Neki Kupac doo“')).toBeInTheDocument()
    await post()
    await waitFor(() => expect(wrote('partners')).toEqual([{ name: 'Neki Kupac doo' }]))
    expect(wrote('transactions')[0].partner_id).toBe('partners-new-1')
  })
})

/** The row's account, typed in its Podaci za plaćanje (the row opened and closed). */
function fireRowAccount() {
  fireEvent.click(header())
  fireEvent.change(screen.getByPlaceholderText('265-...'), { target: { value: ACCOUNT } })
  fireEvent.click(header())
}
