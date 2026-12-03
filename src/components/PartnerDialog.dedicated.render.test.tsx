import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import PartnerDialog from './PartnerDialog'

// Namenski račun na kartici partnera: oznaka i objašnjenje, dugme za oznaku,
// „Postavi kao glavni“ koje baza može da odbije, i upis računa iz registra.
// Sva imena i računi su izmišljeni.

const EXPLANATION = 'Namenski račun (ne podleže blokadi) ne nudi se za plaćanje i ne može biti glavni.'
const ORD = '105-0000000000001-11'
const DED = '105-0000000000002-12'
const NEW = '105-0000000000003-13'

type Update = { table: string; payload: any; eq: [string, any][]; neq: [string, any][] }

const mockState = {
  accounts: [] as any[],
  updates: [] as Update[],
  inserted: [] as { table: string; payload: any }[],
  /** Odgovor na prvi update koji ima ovu vrednost u `is_primary`. */
  primaryError: null as string | null,
  answer: null as any,
  /** Update koji menja is_dedicated menja i spisak računa, a čitanje posle njega kasni. */
  applyMarks: false,
  readDelay: 0,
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
  q.update = (payload: any) => {
    const u: Update = { table, payload, eq: [], neq: [] }
    mockState.updates.push(u)
    const chain: any = {}
    chain.eq = (c: string, v: any) => { u.eq.push([c, v]); return chain }
    chain.neq = (c: string, v: any) => { u.neq.push([c, v]); return chain }
    chain.then = (ok: any, bad: any) => {
      if (mockState.applyMarks && payload.is_dedicated === true) {
        const id = u.eq.find(([c]) => c === 'id')?.[1]
        mockState.accounts = mockState.accounts.map(a => a.id === id ? { ...a, is_dedicated: true, is_primary: false } : a)
        mockState.readDelay = 150
      }
      const error = payload.is_primary === true && mockState.primaryError ? { message: mockState.primaryError } : null
      return Promise.resolve({ data: null, error }).then(ok, bad)
    }
    return chain
  }
  q.then = (ok: any, bad: any) => {
    const read = () => ({ data: table === 'partner_accounts' ? mockState.accounts : [], error: null })
    if (table === 'partner_accounts' && mockState.readDelay > 0) {
      return new Promise(r => setTimeout(() => r(read()), mockState.readDelay)).then(ok, bad)
    }
    return Promise.resolve(read()).then(ok, bad)
  }
  return q
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (t: string) => mockQuery(t),
    functions: { invoke: async () => mockState.answer },
  },
}))

const PARTNER = { id: 'p1', name: 'Primer Dobavljač DOO', type: 'vendor', tax_id: '100000001', registration_number: '12345678' }

const acc = (id: string, number: string, extra: any = {}) =>
  ({ id, partner_id: 'p1', account_number: number, currency: 'RSD', is_primary: false, is_dedicated: false, ...extra })

async function openAccounts() {
  render(<PartnerDialog partner={PARTNER} onClose={() => {}} onSaved={() => {}} />)
  fireEvent.click(await screen.findByText(/Tekući računi/, { selector: 'button' }))
}

beforeEach(() => {
  mockState.accounts = []
  mockState.updates = []
  mockState.inserted = []
  mockState.primaryError = null
  mockState.answer = null
  mockState.applyMarks = false
  mockState.readDelay = 0
})

describe('kartica partnera: namenski račun', () => {
  it('namenski račun nosi oznaku sa objašnjenjem, jednom ispod liste', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true }), acc('a2', DED, { is_dedicated: true })]
    await openAccounts()
    const tag = await screen.findByText('Namenski')
    expect(tag).toHaveAttribute('title', EXPLANATION)
    expect(screen.getAllByText(EXPLANATION)).toHaveLength(1)
  })

  it('bez namenskog računa nema objašnjenja', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true })]
    await openAccounts()
    await screen.findByText(ORD)
    expect(screen.queryByText(EXPLANATION)).toBeNull()
    expect(screen.queryByText('Namenski')).toBeNull()
  })

  it('namenski red nema „Postavi kao glavni“, a običan ga ima', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true }), acc('a2', DED, { is_dedicated: true }), acc('a3', NEW)]
    await openAccounts()
    await screen.findByText(DED)
    // glavni nema dugme, namenski nema dugme, običan ga ima: tačno jedno
    expect(screen.getAllByText('★ Postavi kao glavni')).toHaveLength(1)
    expect(screen.getAllByText('Nije namenski')).toHaveLength(1)
    expect(screen.getAllByText('Označi kao namenski')).toHaveLength(2)
  })

  it('klik na „Označi kao namenski“ šalje update is_dedicated true i ponovo čita listu', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true }), acc('a3', NEW)]
    await openAccounts()
    await screen.findByText(NEW)
    fireEvent.click(screen.getAllByText('Označi kao namenski')[1])
    await waitFor(() => expect(mockState.updates).toHaveLength(1))
    expect(mockState.updates[0]).toMatchObject({ table: 'partner_accounts', payload: { is_dedicated: true }, eq: [['id', 'a3']] })
  })

  it('„Nije namenski“ šalje update is_dedicated false', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true }), acc('a2', DED, { is_dedicated: true })]
    await openAccounts()
    fireEvent.click(await screen.findByText('Nije namenski'))
    await waitFor(() => expect(mockState.updates).toHaveLength(1))
    expect(mockState.updates[0]).toMatchObject({ payload: { is_dedicated: false }, eq: [['id', 'a2']] })
  })

  it('postavljanje glavnog: prvo ciljni račun, pa skidanje oznake sa ostalih sa neq', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true }), acc('a3', NEW)]
    await openAccounts()
    fireEvent.click(await screen.findByText('★ Postavi kao glavni'))
    await waitFor(() => expect(mockState.updates).toHaveLength(2))
    expect(mockState.updates[0]).toMatchObject({ payload: { is_primary: true }, eq: [['id', 'a3']] })
    expect(mockState.updates[1]).toMatchObject({ payload: { is_primary: false }, eq: [['partner_id', 'p1']], neq: [['id', 'a3']] })
  })

  it('glavni koji baza odbije prikazuje poruku baze i ne šalje drugi update', async () => {
    mockState.primaryError = 'Namenski račun ne može biti glavni.'
    mockState.accounts = [acc('a1', ORD, { is_primary: true }), acc('a3', NEW)]
    await openAccounts()
    fireEvent.click(await screen.findByText('★ Postavi kao glavni'))
    expect(await screen.findByText(/Namenski račun ne može biti glavni\./)).toBeInTheDocument()
    expect(mockState.updates).toHaveLength(1)
    expect(mockState.updates[0].payload).toEqual({ is_primary: true })
  })

  it('ručno dodat račun nosi is_dedicated false, i glavni je samo ako nema običnog', async () => {
    mockState.accounts = [acc('a2', DED, { is_dedicated: true })]
    await openAccounts()
    await screen.findByText(DED)
    fireEvent.change(screen.getByPlaceholderText('npr. 265-1234567-89'), { target: { value: NEW } })
    fireEvent.click(screen.getByText('+ Dodaj račun'))
    await waitFor(() => expect(mockState.inserted).toHaveLength(1))
    // jedini račun je namenski: običan koji se dodaje postaje glavni
    expect(mockState.inserted[0].payload).toMatchObject({ account_number: NEW, is_dedicated: false, is_primary: true })
  })

  it('ručno dodat račun uz postojeći običan nije glavni', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true }), acc('a2', DED, { is_dedicated: true })]
    await openAccounts()
    await screen.findByText(DED)
    fireEvent.change(screen.getByPlaceholderText('npr. 265-1234567-89'), { target: { value: NEW } })
    fireEvent.click(screen.getByText('+ Dodaj račun'))
    await waitFor(() => expect(mockState.inserted).toHaveLength(1))
    expect(mockState.inserted[0].payload).toMatchObject({ is_dedicated: false, is_primary: false })
  })
})

describe('kartica partnera: registar NBS', () => {
  const REGISTER = (accounts: any[]) => ({
    data: { success: true, name: 'Primer Dobavljač DOO', pib: '100000001', mb: '12345678', accounts },
    error: null,
  })

  async function lookup() {
    await screen.findByPlaceholderText('Matični broj (8 cifara)…')
    fireEvent.change(screen.getByPlaceholderText('Matični broj (8 cifara)…'), { target: { value: '12345678' } })
    fireEvent.click(screen.getByText(/Pretraži NBS/))
  }

  it('račun koji registar vodi kao namenski dobija update is_dedicated true za svoj id', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true }), acc('a2', DED)]
    mockState.answer = REGISTER([
      { account: DED, bankName: 'Primer banka', dedicated: true },
      { account: ORD, bankName: 'Primer banka', dedicated: false },
    ])
    render(<PartnerDialog partner={PARTNER} onClose={() => {}} onSaved={() => {}} />)
    await screen.findByText(/Tekući računi/, { selector: 'button' })
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument())
    await lookup()
    await waitFor(() => expect(mockState.updates).toHaveLength(1))
    expect(mockState.updates[0]).toMatchObject({ table: 'partner_accounts', payload: { is_dedicated: true }, eq: [['id', 'a2']] })
  })

  it('registar koji običan račun vodi kao običan ne menja ništa', async () => {
    mockState.accounts = [acc('a1', ORD, { is_primary: true })]
    mockState.answer = REGISTER([{ account: ORD, bankName: 'Primer banka', dedicated: false }])
    render(<PartnerDialog partner={PARTNER} onClose={() => {}} onSaved={() => {}} />)
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    await lookup()
    await screen.findByText(/pregled izmena/)
    expect(mockState.updates).toEqual([])
  })

  it('merge: novi namenski račun ima oznaku, upisuje se kao namenski i nije glavni', async () => {
    mockState.accounts = []
    mockState.answer = REGISTER([
      { account: DED, bankName: 'Primer banka', dedicated: true },
      { account: NEW, bankName: 'Primer banka', dedicated: false },
    ])
    render(<PartnerDialog partner={PARTNER} onClose={() => {}} onSaved={() => {}} />)
    await lookup()
    expect(await screen.findByText(/Novi računi iz NBS/)).toBeInTheDocument()
    expect(screen.getAllByText('namenski').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByText(/Primeni odabrane izmene/))
    await waitFor(() => expect(mockState.inserted).toHaveLength(2))
    expect(mockState.inserted.map(i => i.payload)).toEqual([
      expect.objectContaining({ account_number: DED, is_dedicated: true, is_primary: false }),
      expect.objectContaining({ account_number: NEW, is_dedicated: false, is_primary: true }),
    ])
  })

  it('„+ Dodaj“ za namenski račun iz registra: namenski, nije glavni', async () => {
    mockState.accounts = []
    mockState.answer = REGISTER([{ account: DED, bankName: 'Primer banka', dedicated: true }])
    render(<PartnerDialog partner={PARTNER} onClose={() => {}} onSaved={() => {}} />)
    await lookup()
    // merge dijalog se otvara sam; zatvori ga (njegovo „Otkaži“ je poslednje) pa koristi listu ispod
    await screen.findByText(/Novi računi iz NBS/)
    const cancels = screen.getAllByText('Otkaži')
    fireEvent.click(cancels[cancels.length - 1])
    fireEvent.click(await screen.findByText('+ Dodaj'))
    await waitFor(() => expect(mockState.inserted).toHaveLength(1))
    expect(mockState.inserted[0].payload).toMatchObject({ account_number: DED, is_dedicated: true, is_primary: false })
  })

  /** Pregled izmena se otvara tek kad su oznaka i ponovno čitanje gotovi, pa
   *  se glavni računa prema svežim podacima: jedini račun je postao namenski,
   *  pa novi običan račun iz registra postaje glavni. */
  it('merge broji obične račune posle oznake i ponovnog čitanja', async () => {
    mockState.applyMarks = true
    mockState.accounts = [acc('a1', ORD, { is_primary: true })]
    mockState.answer = REGISTER([
      { account: ORD, bankName: 'Primer banka', dedicated: true },
      { account: NEW, bankName: 'Primer banka', dedicated: false },
    ])
    render(<PartnerDialog partner={PARTNER} onClose={() => {}} onSaved={() => {}} />)
    await waitFor(() => expect(screen.getByText('1')).toBeInTheDocument())
    await lookup()
    await screen.findByText(/Novi računi iz NBS/)
    fireEvent.click(screen.getByText(/Primeni odabrane izmene/))
    await waitFor(() => expect(mockState.inserted).toHaveLength(1))
    expect(mockState.inserted[0].payload).toMatchObject({ account_number: NEW, is_dedicated: false, is_primary: true })
  })
})
