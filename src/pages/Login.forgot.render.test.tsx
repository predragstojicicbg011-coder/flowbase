import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import Login from './Login'
import { requestSignInFocus } from '../signInFocus'
import { brand } from '../config/brand'

// Plain functions, not jest.fn().mockResolvedValue(): CRA sets resetMocks.
jest.mock('../supabase', () => {
  const db: any = { resets: [], signIns: [], answer: null }
  return {
    supabase: {
      auth: {
        signInWithPassword: (creds: any) => { db.signIns.push(creds); return Promise.resolve({ data: {}, error: null }) },
        resetPasswordForEmail: (email: string, options: any) => {
          db.resets.push([email, options])
          return db.answer ? db.answer() : Promise.resolve({ data: {}, error: null })
        },
      },
    },
    __db: db,
  }
})

const db = () => (jest.requireMock('../supabase') as any).__db

beforeEach(() => { db().resets = []; db().signIns = []; db().answer = null })

const NEW_SENTENCES = [
  'Nova lozinka', 'Pošalji link', 'Nazad na prijavu',
  'Unesite email adresu kojom se prijavljujete.',
  /link za postavljanje nove lozinke stiže/,
]

const openForgot = () => fireEvent.click(screen.getByRole('button', { name: 'Zaboravili ste lozinku?' }))
const typeEmail = (v: string) => fireEvent.change(screen.getByLabelText('Email adresa'), { target: { value: v } })
const send = () => fireEvent.click(screen.getByRole('button', { name: 'Pošalji link' }))
const onItsWay = (email: string) =>
  `Ako ${email} ima nalog ovde, link za postavljanje nove lozinke stiže na tu adresu. Može da se iskoristi samo jednom; proverite i folder za neželjenu poštu.`

describe('the sign-in screen, as it was', () => {
  it('is the same screen, with only "Zaboravili ste lozinku?" under the form', () => {
    render(<Login />)
    expect(screen.getByText('Dobro došli')).toBeInTheDocument()
    expect(screen.getByText(`Prijavite se na svoj ${brand.appName} nalog`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Prijavi se' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Zaboravili ste lozinku?' })).toBeInTheDocument()
    for (const s of NEW_SENTENCES) expect(screen.queryByText(s)).toBeNull()
  })

  it('still signs in with the email and password', async () => {
    const { container } = render(<Login />)
    fireEvent.change(container.querySelector('input[type="email"]') as Element, { target: { value: 'me@example.test' } })
    fireEvent.change(container.querySelector('input[type="password"]') as Element, { target: { value: 'pw' } })
    fireEvent.click(screen.getByRole('button', { name: 'Prijavi se' }))
    await waitFor(() => expect(db().signIns).toEqual([{ email: 'me@example.test', password: 'pw' }]))
    expect(db().resets).toEqual([])
  })
})

describe('focus on the sign-in screen', () => {
  it('moves no focus on an ordinary first load', () => {
    render(<Login />)
    expect(screen.getByText('Dobro došli')).not.toHaveFocus()
    expect(document.body).toHaveFocus()
  })

  it('goes to its heading when it replaces another screen, once', () => {
    requestSignInFocus()
    const first = render(<Login />)
    expect(screen.getByText('Dobro došli')).toHaveFocus()
    first.unmount()
    render(<Login />)
    expect(screen.getByText('Dobro došli')).not.toHaveFocus()
  })
})

describe('Zaboravili ste lozinku?', () => {
  it('opens the reset form in place of the sign-in form, focused on its heading', () => {
    render(<Login />)
    openForgot()
    expect(screen.getByRole('heading', { name: 'Nova lozinka' })).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Prijavi se' })).toBeNull()
    expect(screen.queryByText('Dobro došli')).toBeNull()
    expect(screen.getByLabelText('Email adresa')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pošalji link' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Nazad na prijavu' })).toBeEnabled()
  })

  it('goes back to the sign-in form, focused on its heading', () => {
    render(<Login />)
    openForgot()
    fireEvent.click(screen.getByRole('button', { name: 'Nazad na prijavu' }))
    expect(screen.getByText('Dobro došli')).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Prijavi se' })).toBeInTheDocument()
    expect(screen.queryByText('Nova lozinka')).toBeNull()
  })

  it.each(['', '   ', 'not-an-address', 'a@b', '@example.test'])('refuses %p itself and asks nothing', v => {
    render(<Login />)
    openForgot()
    typeEmail(v)
    send()
    expect(screen.getByRole('alert')).toHaveTextContent('Unesite email adresu kojom se prijavljujete.')
    expect(db().resets).toEqual([])
  })

  it('sends the link back to this application, and says so in a status', async () => {
    let release: (v: any) => void = () => {}
    db().answer = () => new Promise(r => { release = r })
    render(<Login />)
    openForgot()
    typeEmail('someone@example.test')
    send()
    const working = screen.getByRole('button', { name: 'Slanje…' })
    expect(working).toBeDisabled()
    fireEvent.submit(working.closest('form') as HTMLFormElement)
    expect(db().resets).toEqual([['someone@example.test', { redirectTo: 'http://localhost/' }]])
    await act(async () => { release({ data: {}, error: null }) })
    expect(screen.getByRole('status')).toHaveTextContent(onItsWay('someone@example.test'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says the same sentence whatever Supabase knows about the account', async () => {
    render(<Login />)
    openForgot()
    db().answer = () => Promise.resolve({ data: {}, error: null })
    typeEmail('has.account@example.test')
    send()
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(onItsWay('has.account@example.test')))
    db().answer = () => Promise.resolve({ data: null, error: null })
    typeEmail('no.account@example.test')
    send()
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(onItsWay('no.account@example.test')))
  })

  it('says what came back when the link is refused', async () => {
    db().answer = () => Promise.resolve({ data: null, error: { message: 'For security purposes, you can only request this after 42 seconds.' } })
    render(<Login />)
    openForgot()
    typeEmail('someone@example.test')
    send()
    await waitFor(() => expect(screen.getByRole('alert'))
      .toHaveTextContent('Link nije poslat: For security purposes, you can only request this after 42 seconds.'))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByRole('button', { name: 'Pošalji link' })).toBeEnabled()
  })

  it('says it does not know when no answer comes back', async () => {
    db().answer = () => Promise.reject(new Error('Failed to fetch'))
    render(<Login />)
    openForgot()
    typeEmail('someone@example.test')
    send()
    await waitFor(() => expect(screen.getByRole('alert'))
      .toHaveTextContent('Odgovor nije stigao, pa se ne zna da li je link poslat. Pokušajte ponovo za minut.'))
    expect(screen.queryByRole('status')).toBeNull()
  })
})
