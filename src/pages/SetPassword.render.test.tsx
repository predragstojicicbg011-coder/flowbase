import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import SetPassword from './SetPassword'

// Plain functions, not jest.fn().mockResolvedValue(): CRA sets resetMocks.
jest.mock('../supabase', () => {
  const db: any = { calls: [], answer: null }
  return {
    supabase: {
      auth: {
        updateUser: (attrs: any) => {
          db.calls.push(attrs)
          return db.answer ? db.answer() : Promise.resolve({ data: { user: {} }, error: null })
        },
      },
    },
    __db: db,
  }
})

const db = () => (jest.requireMock('../supabase') as any).__db

beforeEach(() => { db().calls = []; db().answer = null })

const EMAIL = 'new.person@example.test'

function setup(reason: 'invite' | 'recovery' = 'invite', email: string | null = EMAIL, signOutAnswer: () => Promise<boolean> = () => Promise.resolve(true)) {
  const onDone = jest.fn()
  const onSignOut = jest.fn(signOutAnswer)
  render(<SetPassword reason={reason} email={email} onDone={onDone} onSignOut={onSignOut} />)
  return { onDone, onSignOut }
}

const fill = (a: string, b: string) => {
  fireEvent.change(screen.getByLabelText('Nova lozinka'), { target: { value: a } })
  fireEvent.change(screen.getByLabelText('Ponovite novu lozinku'), { target: { value: b } })
}
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Postavi lozinku' }))

describe('Postavite lozinku', () => {
  it('names the invitation and the address, and takes focus to its heading', () => {
    setup('invite')
    const h = screen.getByRole('heading', { name: 'Postavite lozinku' })
    expect(h).toHaveFocus()
    expect(screen.getByText(`Pozvani ste kao ${EMAIL}. Izaberite lozinku da biste završili: od sada se prijavljujete ovom email adresom i tom lozinkom.`)).toBeInTheDocument()
    expect(screen.queryByText(`Izaberite novu lozinku za ${EMAIL}.`)).toBeNull()
  })

  it('names the address for a password reset', () => {
    setup('recovery')
    expect(screen.getByText(`Izaberite novu lozinku za ${EMAIL}.`)).toBeInTheDocument()
    expect(screen.queryByText(/Pozvani ste kao/)).toBeNull()
  })

  it('has two labelled password fields, the rule under them, and two named controls', () => {
    setup()
    for (const name of ['Nova lozinka', 'Ponovite novu lozinku']) {
      const f = screen.getByLabelText(name)
      expect(f).toHaveAttribute('type', 'password')
      expect(f).toHaveAttribute('autocomplete', 'new-password')
      expect(f).toHaveAccessibleDescription('Najmanje 8 znakova.')
    }
    expect(screen.getByText('Najmanje 8 znakova.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Postavi lozinku' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Odjavi se' })).toBeEnabled()
  })

  it('refuses a short password itself, and asks Supabase nothing', () => {
    setup()
    fill('short', 'short')
    press()
    expect(screen.getByRole('alert')).toHaveTextContent('Lozinka mora imati najmanje 8 znakova.')
    expect(db().calls).toEqual([])
  })

  it('refuses two different passwords itself, and asks Supabase nothing', () => {
    setup()
    fill('long-enough-1', 'long-enough-2')
    press()
    expect(screen.getByRole('alert')).toHaveTextContent('Dve unete lozinke nisu iste.')
    expect(db().calls).toEqual([])
  })

  it('sets the password, says it is working, cannot be pressed twice, and is done', async () => {
    let release: (v: any) => void = () => {}
    db().answer = () => new Promise(r => { release = r })
    const { onDone } = setup()
    fill('a-fine-password', 'a-fine-password')
    press()
    const working = screen.getByRole('button', { name: 'Postavljanje lozinke…' })
    expect(working).toBeDisabled()
    fireEvent.click(working)
    fireEvent.submit(working.closest('form') as HTMLFormElement)
    expect(db().calls).toEqual([{ password: 'a-fine-password' }])
    await act(async () => { release({ data: { user: {} }, error: null }) })
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says what came back when Supabase refuses, and keeps the fields', async () => {
    db().answer = () => Promise.resolve({ data: { user: null }, error: { message: 'Password is known to be weak and easy to guess' } })
    const { onDone } = setup()
    fill('password123', 'password123')
    press()
    await waitFor(() => expect(screen.getByRole('alert'))
      .toHaveTextContent('Lozinka nije postavljena: Password is known to be weak and easy to guess'))
    expect(screen.getByLabelText('Nova lozinka')).toHaveValue('password123')
    expect(screen.getByLabelText('Ponovite novu lozinku')).toHaveValue('password123')
    expect(screen.getByRole('button', { name: 'Postavi lozinku' })).toBeEnabled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('says it does not know when no answer comes back', async () => {
    db().answer = () => Promise.reject(new Error('Failed to fetch'))
    const { onDone } = setup()
    fill('a-fine-password', 'a-fine-password')
    press()
    await waitFor(() => expect(screen.getByRole('alert'))
      .toHaveTextContent('Odgovor nije stigao, pa se ne zna da li je lozinka postavljena. Pokušajte ponovo.'))
    expect(screen.getByRole('button', { name: 'Postavi lozinku' })).toBeEnabled()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('signs out from its quiet control', async () => {
    const { onSignOut } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Odjavi se' }))
    expect(onSignOut).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Odjavi se' })).toBeDisabled())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('stays and says so when signing out did not finish', async () => {
    setup('invite', EMAIL, () => Promise.resolve(false))
    fireEvent.click(screen.getByRole('button', { name: 'Odjavi se' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Odjava nije završena. Pokušajte ponovo.'))
    expect(screen.getByRole('button', { name: 'Odjavi se' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Postavi lozinku' })).toBeEnabled()
  })

  it('stays and says so when signing out threw', async () => {
    setup('invite', EMAIL, () => Promise.reject(new Error('Failed to fetch')))
    fireEvent.click(screen.getByRole('button', { name: 'Odjavi se' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Odjava nije završena. Pokušajte ponovo.'))
  })

  it('names no address when the session has none', () => {
    setup('invite', null)
    expect(screen.getByText('Pozvani ste u ovu aplikaciju. Izaberite lozinku da biste završili: od sada se prijavljujete svojom email adresom i tom lozinkom.')).toBeInTheDocument()
  })

  it('names no address for a reset when the session has none', () => {
    setup('recovery', null)
    expect(screen.getByText('Izaberite novu lozinku.')).toBeInTheDocument()
  })

  it('never logs the password, never stores it, and drops it once the answer came', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => jest.spyOn(console, m))
    const { onDone } = setup()
    fill('secret-pass-42', 'secret-pass-42')
    press()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(document.body.innerHTML).not.toContain('secret-pass-42')
    expect(screen.getByLabelText('Nova lozinka')).toHaveValue('')
    expect(window.location.href).not.toContain('secret-pass-42')
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain('secret-pass-42')
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('secret-pass-42')
    for (const s of spies) {
      expect(JSON.stringify(s.mock.calls)).not.toContain('secret-pass-42')
      s.mockRestore()
    }
  })
})
