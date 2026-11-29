import React from 'react'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import UserManagement from './UserManagement'

/**
 * Korisnici: inviting and changing a user both go through `manage-user`.
 *
 * What the screen used to do: `supabase.auth.admin.inviteUserByEmail(...)`
 * from the browser, which Supabase refuses to the anon key, followed by
 * "Proverite da li imate administratorski pristup" -- a cause that never
 * existed; and an edit that wrote `role` and `company_access` straight to
 * `profiles` and said "Korisnik je sačuvan." whatever came back. Both are
 * asserted gone: no browser `auth.admin` call, no browser write to
 * `profiles`, and that sentence nowhere.
 */

// Plain functions, not jest.fn().mockResolvedValue(): CRA sets resetMocks.
jest.mock('../supabase', () => {
  const db: any = {
    invocations: [] as any[],
    adminInvites: [] as any[],
    profileWrites: [] as any[],
    answer: null as null | (() => Promise<any>),
    usersFail: false,
  }
  const rows = () => [
    { id: 'me', full_name: 'Ja Administrator', email: 'ja@primer.rs', role: 'administrator', company_access: [], created_at: '2026-11-02' },
    { id: 'u-2', full_name: 'Mila Menadžer', email: 'mila@primer.rs', role: 'manager', company_access: ['c1'], created_at: '2026-11-01' },
  ]
  return {
    supabase: {
      from: (table: string) => {
        const chain: any = {
          select: () => chain,
          order: () => chain,
          eq: () => chain,
          update: (patch: any) => { db.profileWrites.push(['update', table, patch]); return chain },
          insert: (row: any) => { db.profileWrites.push(['insert', table, row]); return chain },
          then: (f: any, r: any) => Promise.resolve(
            db.usersFail ? { data: null, error: { message: 'permission denied for function caller_is_administrator' } }
              : { data: table === 'profiles' ? rows() : [], error: null }).then(f, r),
        }
        return chain
      },
      functions: {
        invoke: (name: string, options: any) => {
          db.invocations.push({ name, body: options?.body })
          return db.answer ? db.answer() : Promise.resolve({ data: { ok: true }, error: null })
        },
      },
      auth: {
        admin: {
          inviteUserByEmail: (...args: any[]) => {
            db.adminInvites.push(args)
            return Promise.resolve({ data: null, error: { message: 'User not allowed' } })
          },
        },
      },
    },
    __db: db,
  }
})

jest.mock('../contexts/AuthContext', () => ({
  useAuth: () => (jest.requireMock('../supabase') as any).__auth,
}))

jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => (jest.requireMock('../supabase') as any).__companies,
}))

const mock = () => jest.requireMock('../supabase') as any
const db = () => mock().__db

const TWO = [{ id: 'c1', name: 'Prva firma' }, { id: 'c2', name: 'Druga firma' }]

beforeEach(() => {
  const d = db()
  d.invocations = []; d.adminInvites = []; d.profileWrites = []; d.answer = null; d.usersFail = false
  mock().__auth = { canManageUsers: true, profile: { id: 'me' } }
  mock().__companies = { companies: TWO, error: null }
})

const refusedWith = (error: string) => () => Promise.resolve({
  data: null,
  error: { message: 'Edge Function returned a non-2xx status code', context: { json: async () => ({ error }) } },
})

async function openInvite() {
  render(<UserManagement />)
  fireEvent.click(await screen.findByRole('button', { name: '+ Pozovi korisnika' }))
  return screen.findByText('Poziv novom korisniku')
}

const send = () => fireEvent.click(screen.getByRole('button', { name: 'Pošalji poziv' }))

/** The role card of the open DIALOG, not the permissions table behind it. */
const pickRole = (label: string) => {
  const cards = screen.getAllByRole('radio')
  fireEvent.click(cards.find(c => within(c).queryByText(label)) as HTMLElement)
}

describe('Pozovi korisnika', () => {
  it('sends address, name, role and companies in ONE call to manage-user, and never calls auth.admin', async () => {
    await openInvite()
    fireEvent.change(screen.getByLabelText('Ime i prezime'), { target: { value: '  Nova Osoba ' } })
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: ' nova@primer.rs ' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /Druga firma/ }))
    send()
    expect(await screen.findByText('Poziv je poslat.')).toBeInTheDocument()
    expect(screen.getByText('Korisnik će dobiti email da postavi lozinku.')).toBeInTheDocument()
    expect(db().invocations).toEqual([{
      name: 'manage-user',
      body: { action: 'invite', email: 'nova@primer.rs', full_name: 'Nova Osoba', role: 'manager', company_access: ['c2'] },
    }])
    expect(db().adminInvites).toEqual([])
  })

  it('offers the four roles, and sends no companies for an owner', async () => {
    await openInvite()
    expect(screen.getAllByRole('radio').map(r => r.textContent?.split('Unos')[0]))
      .toEqual(['Administrator', 'Vlasnik', 'Menadžer', 'Administrativni asistent'])
    fireEvent.click(screen.getByRole('checkbox', { name: /Prva firma/ }))
    pickRole('Vlasnik')
    expect(screen.getByText('✓ Uloga „Vlasnik“ automatski ima pristup svim firmama.')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'vlasnik@primer.rs' } })
    send()
    await screen.findByText('Poziv je poslat.')
    expect(db().invocations[0].body).toEqual({
      action: 'invite', email: 'vlasnik@primer.rs', full_name: '', role: 'owner', company_access: [],
    })
  })

  it('ticks the only company when there is just one', async () => {
    mock().__companies = { companies: [{ id: 'c1', name: 'Jedina firma' }], error: null }
    await openInvite()
    expect(screen.getByRole('checkbox', { name: /Jedina firma/ })).toHaveAttribute('aria-checked', 'true')
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'a@primer.rs' } })
    send()
    await screen.findByText('Poziv je poslat.')
    expect(db().invocations[0].body.company_access).toEqual(['c1'])
  })

  it('checks nothing itself: an empty form goes to the server, which decides', async () => {
    await openInvite()
    send()
    await waitFor(() => expect(db().invocations).toHaveLength(1))
    expect(db().invocations[0].body).toEqual({ action: 'invite', email: '', full_name: '', role: 'manager', company_access: [] })
  })

  it("prints the server's refusal as it came, and blames nobody's access", async () => {
    db().answer = refusedWith('mila@primer.rs već ima nalog ovde. Izmenite tog korisnika umesto da ga ponovo pozivate.')
    await openInvite()
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'mila@primer.rs' } })
    send()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'mila@primer.rs već ima nalog ovde. Izmenite tog korisnika umesto da ga ponovo pozivate.')
    expect(screen.queryByText('Poziv je poslat.')).toBeNull()
    expect(screen.queryByText(/administratorski pristup/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Pošalji poziv' })).toBeEnabled()
  })

  it('a refusal disappears once the form changes, because it was about the form that was sent', async () => {
    db().answer = refusedWith('Unesite email adresu.')
    await openInvite()
    send()
    expect(await screen.findByRole('alert')).toHaveTextContent('Unesite email adresu.')
    fireEvent.change(screen.getByLabelText(/^Email/), { target: { value: 'x@primer.rs' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says what the client knows when the refusal carries no body', async () => {
    db().answer = () => Promise.resolve({ data: null, error: { message: 'Edge Function returned a non-2xx status code' } })
    await openInvite()
    send()
    expect(await screen.findByRole('alert')).toHaveTextContent('Server je odbio zahtev: Edge Function returned a non-2xx status code')
  })

  it('says it does not know when no answer came, and lets the button work again', async () => {
    db().answer = () => Promise.reject(new Error('Failed to fetch'))
    await openInvite()
    send()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Odgovor sa servera nije stigao, pa se ne zna da li je izmena sačuvana. Osvežite listu pre nego što pokušate ponovo. (Failed to fetch)')
    expect(screen.getByRole('button', { name: 'Pošalji poziv' })).toBeEnabled()
  })

  it('tells the person how the invitation works', async () => {
    await openInvite()
    expect(screen.getByText('📧 Biće poslat email sa pozivom, a korisnik sam postavlja lozinku preko linka. Uloga i firme se čuvaju odmah, uz poziv.')).toBeInTheDocument()
  })
})

describe('Izmena korisnika', () => {
  async function openEdit() {
    render(<UserManagement />)
    await screen.findByText('Mila Menadžer')
    // The administrator's own card has no Izmeni; the one button is Mila's.
    fireEvent.click(screen.getByRole('button', { name: 'Izmeni' }))
    return screen.findByText('Izmena korisnika — Mila Menadžer')
  }

  it('goes through manage-user with the role, the companies and the name, and writes nothing from the browser', async () => {
    await openEdit()
    expect(screen.getByLabelText('Ime i prezime')).toHaveValue('Mila Menadžer')
    fireEvent.change(screen.getByLabelText('Ime i prezime'), { target: { value: 'Mila Novo Prezime ' } })
    pickRole('Administrativni asistent')
    fireEvent.click(screen.getByRole('checkbox', { name: /Druga firma/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Sačuvaj izmene' }))
    expect(await screen.findByText('Korisnik je sačuvan.')).toBeInTheDocument()
    expect(db().invocations).toEqual([{
      name: 'manage-user',
      body: { action: 'update', user_id: 'u-2', full_name: 'Mila Novo Prezime', role: 'administrative_assistant', company_access: ['c1', 'c2'] },
    }])
    expect(db().profileWrites).toEqual([])
  })

  it('shows the refusal and does NOT say the user was saved', async () => {
    db().answer = refusedWith('To je poslednji administrator, a ova izmena bi ostavila aplikaciju bez ikoga ko upravlja korisnicima. Prvo nekom drugom dodelite ulogu administratora. Ništa nije promenjeno.')
    await openEdit()
    fireEvent.click(screen.getByRole('button', { name: 'Sačuvaj izmene' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('To je poslednji administrator')
    expect(screen.queryByText('Korisnik je sačuvan.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Sačuvaj izmene' })).toBeEnabled()
  })

  it('does not offer Izmeni on your own card', async () => {
    render(<UserManagement />)
    await screen.findByText('Mila Menadžer')
    expect(screen.getAllByRole('button', { name: 'Izmeni' })).toHaveLength(1)
  })
})

describe('the list', () => {
  it('says the users could not be read, instead of saying there are none', async () => {
    db().usersFail = true
    render(<UserManagement />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Korisnici nisu mogli da se pročitaju.')
    expect(screen.getByRole('alert')).toHaveTextContent('permission denied for function caller_is_administrator')
    expect(screen.queryByText('Nema pronađenih korisnika.')).toBeNull()
  })

  it('says the companies could not be read inside the dialog, and not that none was chosen', async () => {
    mock().__companies = { companies: [], error: 'timeout' }
    await openInvite()
    expect(screen.getByText('Firme nisu mogle da se pročitaju: timeout')).toBeInTheDocument()
    expect(screen.queryByText(/Nije izabrana nijedna firma/)).toBeNull()
  })

  it('is closed to anybody who is not the administrator', async () => {
    mock().__auth = { canManageUsers: false, profile: { id: 'u-2' } }
    render(<UserManagement />)
    expect(screen.getByText('Pristup je ograničen')).toBeInTheDocument()
    expect(screen.getByText('Korisnike mogu da uređuju samo administratori.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ Pozovi korisnika' })).toBeNull()
  })
})
