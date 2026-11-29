import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import LinkProblem, { LinkUnchecked } from './LinkProblem'

jest.mock('../supabase', () => {
  const db: any = { resets: [] }
  return {
    supabase: {
      auth: {
        resetPasswordForEmail: (email: string, options: any) => {
          db.resets.push([email, options])
          return Promise.resolve({ data: {}, error: null })
        },
      },
    },
    __db: db,
  }
})

const db = () => (jest.requireMock('../supabase') as any).__db
beforeEach(() => { db().resets = [] })

describe('Ovaj link ne može da se koristi', () => {
  it('says what happened, with what Supabase said, and takes focus to its heading', () => {
    render(<LinkProblem description="Email link is invalid or has expired" leave="back" onLeave={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Ovaj link ne može da se koristi', level: 1 })).toHaveFocus()
    expect(screen.getByText('Link iz poziva ili za promenu lozinke može da se iskoristi samo jednom i posle nekog vremena ističe. Ovaj nije mogao da se iskoristi: istekao je, već je iskorišćen ili nije potpun.')).toBeInTheDocument()
    expect(screen.getByText('Supabase je odgovorio: Email link is invalid or has expired')).toBeInTheDocument()
    expect(screen.getByText('Ako već imate lozinku, prijavite se. Ako nemate, zatražite novi link ovde ili zamolite osobu koja vas je pozvala da vas ponovo pozove.')).toBeInTheDocument()
  })

  it('says nothing about what came back when nothing did', () => {
    render(<LinkProblem description={null} leave="back" onLeave={() => {}} />)
    expect(screen.queryByText(/Supabase je odgovorio:/)).toBeNull()
  })

  it('cuts what came back at 200 characters', () => {
    const long = 'x'.repeat(150) + 'y'.repeat(150)
    render(<LinkProblem description={long} leave="back" onLeave={() => {}} />)
    expect(screen.getByText(/^Supabase je odgovorio: /).textContent).toBe(`Supabase je odgovorio: ${'x'.repeat(150)}${'y'.repeat(50)}`)
  })

  it('offers the reset form, which sends a new link', async () => {
    render(<LinkProblem description={null} leave="back" onLeave={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Nova lozinka' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Email adresa'), { target: { value: 'someone@example.test' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pošalji link' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(
      'Ako someone@example.test ima nalog ovde, link za postavljanje nove lozinke stiže na tu adresu. Može da se iskoristi samo jednom; proverite i folder za neželjenu poštu.'))
    expect(db().resets).toEqual([['someone@example.test', { redirectTo: 'http://localhost/' }]])
  })

  it('without a session, leaves by Nazad na prijavu', () => {
    const onLeave = jest.fn()
    render(<LinkProblem description={null} leave="back" onLeave={onLeave} />)
    expect(screen.queryByRole('button', { name: 'Dalje' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Nazad na prijavu' }))
    expect(onLeave).toHaveBeenCalledTimes(1)
  })

  it('with a session, leaves by Continue', () => {
    const onLeave = jest.fn()
    render(<LinkProblem description={null} leave="continue" onLeave={onLeave} />)
    expect(screen.queryByRole('button', { name: 'Nazad na prijavu' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dalje' }))
    expect(onLeave).toHaveBeenCalledTimes(1)
  })
})

describe('Link nije mogao da se proveri', () => {
  it('with a session, leaves by Continue', () => {
    const onLeave = jest.fn()
    render(<LinkUnchecked leave="continue" onRetry={() => {}} onLeave={onLeave} />)
    expect(screen.queryByRole('button', { name: 'Nazad na prijavu' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dalje' }))
    expect(onLeave).toHaveBeenCalledTimes(1)
  })

  it('says so, takes focus to its heading, and offers Try again and Nazad na prijavu', () => {
    const onRetry = jest.fn()
    const onBack = jest.fn()
    render(<LinkUnchecked leave="back" onRetry={onRetry} onLeave={onBack} />)
    expect(screen.queryByRole('button', { name: 'Dalje' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Link nije mogao da se proveri', level: 1 })).toHaveFocus()
    expect(screen.getByText('Odgovor nije stigao dok se link proveravao, pa se ne zna da li može da se koristi.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Pokušaj ponovo' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onBack).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Nazad na prijavu' }))
    expect(onBack).toHaveBeenCalledTimes(1)
  })
})
