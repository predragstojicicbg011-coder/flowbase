import React from 'react'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CreditDialog } from './CreditDialog'

// ── An opening draw above the limit typed beside it ─────────────────────────
//
// Ported from Mintflow (3901898), in Serbian. Invented names and figures.
//
// The database refuses such a draw (`credit_movements_within_limit`), but only
// after the credit was written — which it then has to delete again. The form
// knows both figures, so it refuses first and writes nothing.
jest.mock('../supabase', () => {
  const calls: any[] = []
  const make = (table: string) => {
    const rec: any = { table, eq: [] as any[] }
    const chain: any = {
      insert: (p: any) => { rec.op = 'insert'; rec.payload = p; calls.push(rec); return chain },
      update: (p: any) => { rec.op = 'update'; rec.payload = p; calls.push(rec); return chain },
      delete: () => { rec.op = 'delete'; calls.push(rec); return chain },
      select: () => chain,
      order: () => chain,
      in: () => chain,
      eq: (c: string, v: any) => { rec.eq.push([c, v]); return chain },
      single: () => Promise.resolve({ data: { id: 'new-credit' }, error: null }),
      // The one company the book is kept for, as the companies hook reads it.
      then: (f: any) => Promise.resolve({
        data: table === 'companies' ? [{ id: 'comp-1', name: 'Primer doo' }] : [],
        error: null,
      }).then(f),
    }
    return chain
  }
  return { supabase: { from: make }, __calls: calls }
})

const written = () => (jest.requireMock('../supabase') as any).__calls as any[]
beforeEach(() => { written().length = 0 })

const fill = (opening: string, limit: string) => {
  fireEvent.click(screen.getByText('Revolving'))
  fireEvent.change(screen.getByPlaceholderText(/Intesa 100k/), { target: { value: 'Linija Primer' } })
  fireEvent.change(screen.getByPlaceholderText(/Intesa Banka/), { target: { value: 'Banka Primer' } })
  fireEvent.change(screen.getByPlaceholderText('100000'), { target: { value: opening } })
  const limitBox = screen.getByText('Limit').parentElement!.querySelector('input') as HTMLInputElement
  fireEvent.change(limitBox, { target: { value: limit } })
  const dates = Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[]
  fireEvent.change(dates[0], { target: { value: '2026-11-03' } })
  fireEvent.change(dates[dates.length - 1], { target: { value: '2027-11-03' } })
}

const open = async () => {
  render(<CreditDialog onClose={() => {}} onSaved={() => {}} />)
  // The company arrives on its own read; saving before it would have no home.
  await act(async () => {})
}

describe('an opening draw and the limit beside it', () => {
  it('is refused before the credit is written when the draw is over the limit', async () => {
    await open()
    fill('2000', '1000')
    fireEvent.click(screen.getByText('Sačuvaj kredit'))

    expect(await screen.findByText(
      'Povlačenje od 2.000,00 EUR dovelo bi liniju Linija Primer na 2.000,00 EUR na dan 03.11.2026, '
      + 'preko limita od 1.000,00 EUR (raspoloživo: 1.000,00 EUR).')).toBeTruthy()
    expect(written()).toEqual([])
  })

  it('writes the credit and its draw when the draw is within the limit', async () => {
    await open()
    fill('1000', '1000')
    fireEvent.click(screen.getByText('Sačuvaj kredit'))

    await waitFor(() => expect(written().some(c => c.table === 'credit_movements')).toBe(true))
    expect(written().filter(c => c.table === 'credits' && c.op === 'insert')).toHaveLength(1)
  })

  it('refuses a limit of nothing, in words', async () => {
    await open()
    fill('1000', '0')
    fireEvent.click(screen.getByText('Sačuvaj kredit'))

    expect(await screen.findByText(
      'Limit mora biti broj veći od nule, ili prazno polje ako limita nema.')).toBeTruthy()
    expect(written()).toEqual([])
  })
})
