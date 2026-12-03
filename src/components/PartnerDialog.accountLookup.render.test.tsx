import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import PartnerDialog from './PartnerDialog'

// Nov partner sa reda izvoda: dijalog odmah traži registar NBS po računu sa
// reda i popunjava formu; čuva se tek kad korisnik sačuva. Sva imena, brojevi
// i računi su izmišljeni (računi imaju ispravan kontrolni broj i nisu ničiji).

const A1 = '160-0000000123401-25'
const A2 = '265-0000000456702-26'

const mockState = {
  invokes: [] as any[],
  answer: null as any,
  inserted: [] as { table: string; payload: any }[],
}

function mockQuery(table: string) {
  const q: any = {}
  for (const m of ['select', 'eq', 'like', 'neq', 'order']) q[m] = () => q
  q.range = async () => ({ data: [], error: null })
  q.insert = (payload: any) => {
    mockState.inserted.push({ table, payload })
    const ins: any = {}
    ins.select = () => ins
    ins.single = async () => ({ data: { id: 'p-new', ...payload }, error: null })
    ins.then = (ok: any, bad: any) => Promise.resolve({ data: null, error: null }).then(ok, bad)
    return ins
  }
  q.then = (ok: any, bad: any) => Promise.resolve({ data: [], error: null }).then(ok, bad)
  return q
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (t: string) => mockQuery(t),
    functions: { invoke: async (name: string, opts: any) => { mockState.invokes.push({ name, body: opts.body }); return mockState.answer } },
  },
}))

const FOUND = {
  data: {
    success: true, name: 'PRIMER TRGOVINA DOO NOVI SAD', pib: '100000001', mb: '12345678',
    address: 'BULEVAR PRIMERA 1', city: 'NOVI SAD', municipality: 'Novi Sad-grad', activity: 'Trgovina',
    accounts: [
      { account: A2, bankName: 'Primer banka B', opened: '2026-02-03' },
      { account: A1, bankName: 'Primer banka A', opened: '2003-07-29' },
    ],
  },
  error: null,
}

beforeEach(() => {
  mockState.invokes = []
  mockState.inserted = []
  mockState.answer = FOUND
})

describe('nov partner sa reda izvoda', () => {
  it('traži registar po računu sa reda i popunjava formu', async () => {
    render(<PartnerDialog initialName="PRIMER TRG" initialAccountNumber="160000000012340125" lookupByAccount onClose={() => {}} onSaved={() => {}} />)
    expect(await screen.findByDisplayValue('PRIMER TRGOVINA DOO NOVI SAD')).toBeInTheDocument()
    expect(mockState.invokes).toEqual([{ name: 'lookup-pib', body: { account: A1 } }])
    expect(screen.getByDisplayValue('100000001')).toBeInTheDocument()
    expect(screen.getByDisplayValue('12345678')).toBeInTheDocument()
    expect(screen.getByDisplayValue('BULEVAR PRIMERA 1')).toBeInTheDocument()
    expect(screen.getByText('Računi iz NBS (2) — dodaju se pri čuvanju')).toBeInTheDocument()
    expect(mockState.inserted).toEqual([])
  })

  it('pri čuvanju upisuje račun sa reda kao glavni, u obliku iz registra, i ostale jednom', async () => {
    const onSaved = jest.fn()
    render(<PartnerDialog initialName="PRIMER TRG" initialAccountNumber="160-123401-25" lookupByAccount onClose={() => {}} onSaved={onSaved} />)
    await screen.findByDisplayValue('PRIMER TRGOVINA DOO NOVI SAD')
    fireEvent.click(screen.getByText(/Sačuvaj partnera/))
    await waitFor(() => expect(mockState.inserted.filter(i => i.table === 'partner_accounts')).toHaveLength(2))
    expect(mockState.inserted[0]).toMatchObject({ table: 'partners', payload: { name: 'PRIMER TRGOVINA DOO NOVI SAD', tax_id: '100000001', registration_number: '12345678' } })
    expect(mockState.inserted.filter(i => i.table === 'partner_accounts').map(i => i.payload)).toEqual([
      { partner_id: 'p-new', account_number: A1, bank_name: 'Primer banka A', currency: 'RSD', is_dedicated: false, is_primary: true },
      { partner_id: 'p-new', account_number: A2, bank_name: 'Primer banka B', currency: 'RSD', is_dedicated: false, is_primary: false },
    ])
    await waitFor(() => expect(onSaved).toHaveBeenCalled(), { timeout: 2500 })
  })

  it('pri čuvanju novog partnera namenski račun iz registra, ma gde bio, nije glavni; glavni je prvi običan', async () => {
    mockState.answer = { data: { ...FOUND.data, accounts: [
      { account: A2, bankName: 'Primer banka B', opened: '2026-02-03', dedicated: true },
      { account: A1, bankName: 'Primer banka A', opened: '2003-07-29', dedicated: false },
    ] }, error: null }
    render(<PartnerDialog initialName="PRIMER TRG" initialAccountNumber="" lookupByAccount={false} onClose={() => {}} onSaved={() => {}} />)
    // bez računa sa reda registar se traži po matičnom broju
    fireEvent.change(screen.getByPlaceholderText('Matični broj (8 cifara)…'), { target: { value: '12345678' } })
    fireEvent.click(screen.getByText(/Pretraži NBS/))
    await screen.findByText('Računi iz NBS (2) — dodaju se pri čuvanju')
    fireEvent.click(screen.getByText(/Sačuvaj partnera/))
    await waitFor(() => expect(mockState.inserted.filter(i => i.table === 'partner_accounts')).toHaveLength(2))
    expect(mockState.inserted.filter(i => i.table === 'partner_accounts').map(i => [i.payload.account_number, i.payload.is_dedicated, i.payload.is_primary])).toEqual([
      [A2, true, false],
      [A1, false, true],
    ])
  })

  it('račun sa reda koji registar vodi kao namenski nije glavni; glavni je prvi običan iz registra', async () => {
    mockState.answer = { data: { ...FOUND.data, accounts: [
      { account: A1, bankName: 'Primer banka A', opened: '2003-07-29', dedicated: true },
      { account: A2, bankName: 'Primer banka B', opened: '2026-02-03', dedicated: false },
    ] }, error: null }
    render(<PartnerDialog initialName="PRIMER TRG" initialAccountNumber="160-123401-25" lookupByAccount onClose={() => {}} onSaved={() => {}} />)
    await screen.findByDisplayValue('PRIMER TRGOVINA DOO NOVI SAD')
    fireEvent.click(screen.getByText(/Sačuvaj partnera/))
    await waitFor(() => expect(mockState.inserted.filter(i => i.table === 'partner_accounts')).toHaveLength(2))
    expect(mockState.inserted.filter(i => i.table === 'partner_accounts').map(i => [i.payload.account_number, i.payload.is_dedicated, i.payload.is_primary])).toEqual([
      [A1, true, false],
      [A2, false, true],
    ])
  })

  it('račun koga registar nema ostavlja formu kakva je, sa obaveštenjem', async () => {
    mockState.answer = { data: { success: false, notFound: true, error: 'U registru NBS nema dinarskog računa sa tim brojem.' }, error: null }
    render(<PartnerDialog initialName="Petar Primerović" initialAccountNumber={A1} lookupByAccount onClose={() => {}} onSaved={() => {}} />)
    expect(await screen.findByText(`Račun ${A1} nije u registru NBS (na primer, račun fizičkog lica). Podatke unesite ručno ili pretražite registar po matičnom broju.`)).toBeInTheDocument()
    expect(screen.getByDisplayValue('Petar Primerović')).toBeInTheDocument()
  })

  it('dok se registar čita, čuvanje nije moguće', async () => {
    let answer: (v: any) => void = () => {}
    mockState.answer = new Promise(resolve => { answer = resolve })
    render(<PartnerDialog initialName="PRIMER TRG" initialAccountNumber={A1} lookupByAccount onClose={() => {}} onSaved={() => {}} />)
    expect(await screen.findByText(`⏳ Registar NBS se pretražuje po računu ${A1}…`)).toBeInTheDocument()
    const save = screen.getByText('Sačuvaj partnera').closest('button') as HTMLButtonElement
    expect(save).toBeDisabled()
    fireEvent.click(save)
    expect(mockState.inserted).toEqual([])
    answer(FOUND)
    await screen.findByDisplayValue('PRIMER TRGOVINA DOO NOVI SAD')
    expect(screen.getByText('Sačuvaj partnera').closest('button')).not.toBeDisabled()
  })

  it('bez računa na redu, ili bez lookupByAccount, registar se ne pita', async () => {
    const { unmount } = render(<PartnerDialog initialName="Primer" initialAccountNumber="" lookupByAccount onClose={() => {}} onSaved={() => {}} />)
    unmount()
    render(<PartnerDialog initialName="Primer" initialAccountNumber={A1} onClose={() => {}} onSaved={() => {}} />)
    await screen.findByDisplayValue('Primer')
    expect(mockState.invokes).toEqual([])
  })
})
