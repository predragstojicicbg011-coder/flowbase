import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import RegisterAccountsPanel from './RegisterAccountsPanel'

// The Partneri page's bulk download of accounts from the NBS register, over a
// mocked database and a mocked lookup-pib. Made-up partners and accounts (the
// accounts carry a valid control number and belong to nobody).

const A1 = '160-0000000123401-25'
const A2 = '265-0000000456702-26'

const mockState = {
  role: 'administrator' as string | null,
  partners: [] as any[],
  accounts: [] as any[],
  inserts: [] as any[],
  updates: [] as any[],
  invokes: [] as any[],
  invoke: (async () => ({ data: null, error: null })) as (body: any) => Promise<any>,
}

jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ role: mockState.role }) }))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockState.partners }))
jest.mock('../supabase', () => ({
  supabase: {
    from: (table: string) => {
      const filters: Record<string, any> = {}
      const b: any = {}
      b.select = () => b
      b.eq = (c: string, v: any) => { filters[c] = v; return b }
      b.update = (patch: any) => ({ in: async (c: string, ids: any) => { mockState.updates.push({ table, patch, column: c, ids }); return { data: null, error: null } } })
      b.insert = async (rows: any) => { mockState.inserts.push({ table, rows }); return { data: null, error: null } }
      b.then = (ok: any, bad: any) => Promise.resolve({
        data: mockState.accounts.filter(a => a.partner_id === filters.partner_id), error: null,
      }).then(ok, bad)
      return b
    },
    functions: {
      invoke: (name: string, opts: any) => { mockState.invokes.push({ name, body: opts.body }); return mockState.invoke(opts.body) },
    },
  },
}))

beforeEach(() => {
  mockState.role = 'administrator'
  mockState.partners = []
  mockState.accounts = []
  mockState.inserts = []
  mockState.updates = []
  mockState.invokes = []
  mockState.invoke = async () => ({ data: null, error: null })
})

const START = 'Preuzmi račune iz registra NBS'

describe('who sees it', () => {
  it.each(['owner', 'manager', 'administrative_assistant', null])('%s sees nothing', role => {
    mockState.role = role
    const { container } = render(<RegisterAccountsPanel delayMs={0} />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByText(START)).not.toBeInTheDocument()
  })

  it('the administrator sees the button', () => {
    render(<RegisterAccountsPanel delayMs={0} />)
    expect(screen.getByText(START)).toBeInTheDocument()
  })
})

describe('the run', () => {
  it('shows the progress, stops when asked, and asks nobody after', async () => {
    mockState.partners = [
      { id: 'p1', name: 'Prvi Primer doo', registration_number: '12345678' },
      { id: 'p2', name: 'Drugi Primer doo', registration_number: '87654321' },
    ]
    let answer: (v: any) => void = () => {}
    mockState.invoke = () => new Promise(resolve => { answer = resolve })
    render(<RegisterAccountsPanel delayMs={0} />)
    fireEvent.click(screen.getByText(START))

    expect(await screen.findByText(/Obrađeno 0 od 2 partnera/)).toBeInTheDocument()
    expect(screen.getByText('Prvi Primer doo')).toBeInTheDocument()

    fireEvent.click(screen.getByText('■ Zaustavi'))
    expect(screen.getByText('Zaustavlja se…')).toBeInTheDocument()
    answer({ data: { success: true, accounts: [{ account: A1, bankName: 'Banka A' }] }, error: null })

    expect(await screen.findByText(/Zaustavljeno: obrađeno 1 od 2 partnera/)).toBeInTheDocument()
    expect(mockState.invokes).toEqual([{ name: 'lookup-pib', body: { mb: '12345678' } }])
    expect(mockState.inserts).toHaveLength(1)
    expect(screen.getByText(START)).toBeInTheDocument()
  })

  it('adds only what is missing and sums up who had nothing to look up, who is unknown and what failed', async () => {
    mockState.partners = [
      { id: 'p1', name: 'Prvi Primer doo', registration_number: '12345678' },
      { id: 'p2', name: 'Bez Brojeva doo' },
      { id: 'p3', name: 'Nepoznat Primer doo', tax_id: '100000001' },
      { id: 'p4', name: 'Greška Primer doo', registration_number: '87654321' },
    ]
    mockState.accounts = [{ partner_id: 'p1', account_number: '160-123401-25' }]
    mockState.invoke = async (body: any) => {
      if (body.mb === '12345678') return { data: { success: true, accounts: [{ account: A1, bankName: 'Banka A' }, { account: A2, bankName: 'Banka B' }] }, error: null }
      if (body.pib === '100000001') return { data: { success: false, notFound: true, error: 'U registru NBS nema firme sa tim PIB-om.' }, error: null }
      return { data: null, error: { message: 'Edge Function returned a non-2xx status code', context: { json: async () => ({ error: 'Registar NBS je odgovorio 503.' }) } } }
    }
    render(<RegisterAccountsPanel delayMs={0} />)
    fireEvent.click(screen.getByText(START))

    expect(await screen.findByText('Gotovo: obrađeno 3 od 3 partnera.')).toBeInTheDocument()
    expect(screen.getByText('Dodato računa: 1. Partnera sa novim računima: 1.')).toBeInTheDocument()
    expect(screen.getByText('Bez matičnog broja i PIB-a (1)')).toBeInTheDocument()
    expect(screen.getByText('Bez Brojeva doo')).toBeInTheDocument()
    expect(screen.getByText('Nisu pronađeni u registru NBS (1)')).toBeInTheDocument()
    expect(screen.getByText('Nepoznat Primer doo')).toBeInTheDocument()
    expect(screen.getByText('Greške (1)')).toBeInTheDocument()
    expect(screen.getByText('Greška Primer doo: Registar NBS je odgovorio 503.')).toBeInTheDocument()

    expect(mockState.invokes.map(i => i.body)).toEqual([{ mb: '12345678' }, { pib: '100000001' }, { mb: '87654321' }])
    expect(mockState.inserts).toEqual([{
      table: 'partner_accounts',
      rows: [{ partner_id: 'p1', account_number: A2, bank_name: 'Banka B', currency: 'RSD', is_primary: false, is_dedicated: false }],
    }])
  })

  it('skips foreign partners, and lists a partner the register contradicts without adding to it', async () => {
    mockState.partners = [
      { id: 'p1', name: 'Prvi Primer doo', registration_number: '12345678', tax_id: '100000001', country: 'Srbija' },
      { id: 'f1', name: 'Primer GmbH', tax_id: 'DE123456789' },
      { id: 'f2', name: 'Primer Kft', registration_number: '11223344', country: 'Mađarska' },
    ]
    mockState.invoke = async () => ({ data: { success: true, mb: '12345678', pib: '100000002', accounts: [{ account: A1, bankName: 'Banka A' }] }, error: null })
    render(<RegisterAccountsPanel delayMs={0} />)
    fireEvent.click(screen.getByText(START))

    expect(await screen.findByText('Gotovo: obrađeno 1 od 1 partnera.')).toBeInTheDocument()
    expect(screen.getByText('Podaci se ne slažu sa registrom NBS (1)')).toBeInTheDocument()
    expect(screen.getByText('Prvi Primer doo: PIB kod partnera 100000001, u registru 100000002')).toBeInTheDocument()
    expect(screen.getByText('Strani partneri — preskočeni (2)')).toBeInTheDocument()
    expect(screen.getByText('Primer GmbH')).toBeInTheDocument()
    expect(screen.getByText('Primer Kft')).toBeInTheDocument()
    expect(mockState.invokes.map(i => i.body)).toEqual([{ mb: '12345678' }])
    expect(mockState.inserts).toEqual([])
  })

  it('running again asks every partner afresh and adds nothing already there', async () => {
    mockState.partners = [{ id: 'p1', name: 'Prvi Primer doo', registration_number: '12345678' }]
    mockState.accounts = [{ partner_id: 'p1', account_number: A1 }]
    mockState.invoke = async () => ({ data: { success: true, accounts: [{ account: A1, bankName: 'Banka A' }] }, error: null })
    render(<RegisterAccountsPanel delayMs={0} />)
    fireEvent.click(screen.getByText(START))
    await screen.findByText('Gotovo: obrađeno 1 od 1 partnera.')
    fireEvent.click(screen.getByText(START))
    await waitFor(() => expect(mockState.invokes).toHaveLength(2))
    await screen.findByText('Gotovo: obrađeno 1 od 1 partnera.')
    expect(screen.getByText('Dodato računa: 0. Partnera sa novim računima: 0.')).toBeInTheDocument()
    expect(mockState.inserts).toEqual([])
  })

  it('marks a saved account the register keeps as dedicated, and says so', async () => {
    mockState.partners = [{ id: 'p1', name: 'Prvi Primer doo', registration_number: '12345678' }]
    mockState.accounts = [{ id: 'acc-1', partner_id: 'p1', account_number: '105-0000000000001-11', is_dedicated: false }]
    mockState.invoke = async () => ({ data: { success: true, accounts: [{ account: '105-0000000000001-11', dedicated: true }] }, error: null })
    render(<RegisterAccountsPanel delayMs={0} />)
    fireEvent.click(screen.getByText(START))
    await screen.findByText('Gotovo: obrađeno 1 od 1 partnera.')
    expect(screen.getByText('Označeno kao namenski: 1')).toBeInTheDocument()
    expect(mockState.updates).toEqual([{ table: 'partner_accounts', patch: { is_dedicated: true }, column: 'id', ids: ['acc-1'] }])
    expect(mockState.inserts).toEqual([])
  })
})
