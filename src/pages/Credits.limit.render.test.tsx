import React from 'react'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CreditDialog } from './Credits'
import RevolvingCredits from '../components/RevolvingCredits'

// Ported from Mintflow (d89a6d2), in Serbian. Invented names and figures.
//
// What the dialog asks the database to write. The limit must reach the row,
// and from a statement NO movement may be written: the row's own posting
// records the draw.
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
      single: () => Promise.resolve({
        data: { id: 'new-credit', name: rec.payload?.name, bank: rec.payload?.bank,
          currency: rec.payload?.currency, kind: rec.payload?.kind,
          credit_limit: rec.payload?.credit_limit ?? null },
        error: null,
      }),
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

const saveBtn = () => screen.getByText(/^(Sačuvaj kredit|Sačuvaj izmene)$/)
const fillName = () => {
  fireEvent.change(screen.getByPlaceholderText(/Intesa 100k/), { target: { value: 'Linija Primer' } })
  fireEvent.change(screen.getByPlaceholderText(/Intesa Banka/), { target: { value: 'Banka Primer' } })
}
const limitBox = () => screen.getByText('Limit').parentElement!.querySelector('input') as HTMLInputElement

/** The dialog, once the company it files a new credit under has been read. */
const open = async (el: React.ReactElement) => {
  render(el)
  await act(async () => {})
}

describe('the limit on a credit', () => {
  it('is asked for on a revolving line and written as credit_limit', async () => {
    await open(<CreditDialog onClose={() => {}} onSaved={() => {}} />)
    fireEvent.click(screen.getByText('Revolving'))
    fillName()
    fireEvent.change(screen.getByPlaceholderText('100000'), { target: { value: '20000' } })
    fireEvent.change(limitBox(), { target: { value: '50000' } })
    const dates = Array.from(document.querySelectorAll('input[type="date"]'))
    fireEvent.change(dates[dates.length - 1], { target: { value: '2027-09-30' } })
    fireEvent.click(saveBtn())
    await waitFor(() => expect(written().some(c => c.table === 'credits')).toBe(true))
    expect(written().find(c => c.table === 'credits')!.payload.credit_limit).toBe(50000)
  })

  it('keeps the cents of a limit', async () => {
    await open(<CreditDialog onClose={() => {}} onSaved={() => {}} />)
    fireEvent.click(screen.getByText('Revolving'))
    fillName()
    fireEvent.change(screen.getByPlaceholderText('100000'), { target: { value: '20000' } })
    fireEvent.change(limitBox(), { target: { value: '50000.5' } })
    const dates = Array.from(document.querySelectorAll('input[type="date"]'))
    fireEvent.change(dates[dates.length - 1], { target: { value: '2027-09-30' } })
    fireEvent.click(saveBtn())
    await waitFor(() => expect(written().some(c => c.table === 'credits')).toBe(true))
    expect(written().find(c => c.table === 'credits')!.payload.credit_limit).toBe(50000.5)
  })

  it('writes null when the box is left empty', async () => {
    await open(<CreditDialog onClose={() => {}} onSaved={() => {}} />)
    fireEvent.click(screen.getByText('Revolving'))
    fillName()
    fireEvent.change(screen.getByPlaceholderText('100000'), { target: { value: '20000' } })
    const dates = Array.from(document.querySelectorAll('input[type="date"]'))
    fireEvent.change(dates[dates.length - 1], { target: { value: '2027-09-30' } })
    fireEvent.click(saveBtn())
    await waitFor(() => expect(written().some(c => c.table === 'credits')).toBe(true))
    expect(written().find(c => c.table === 'credits')!.payload.credit_limit).toBeNull()
  })

  it('is not offered on an annuity', async () => {
    await open(<CreditDialog onClose={() => {}} onSaved={() => {}} />)
    expect(screen.queryByText('Limit')).toBeNull()
    fireEvent.click(screen.getByText('Revolving'))
    expect(screen.getByText('Limit')).toBeTruthy()
    expect(screen.getByText(/Prazno polje znači bez limita/)).toBeTruthy()
  })

  it('opens on the limit a line already has', async () => {
    await open(<CreditDialog credit={{
      id: 'r1', company_id: 'comp-1', name: 'Linija Primer', bank: 'Banka Primer',
      principal_amount: 20000, currency: 'EUR', kind: 'revolving', credit_limit: 75000,
      maturity_date: '2027-09-30', disbursement_date: '2026-09-30', status: 'active',
    } as any} onClose={() => {}} onSaved={() => {}} />)
    expect(limitBox().value).toBe('75000')
  })
})

describe('a line opened from a statement row', () => {
  it('is revolving only, with no principal to type', async () => {
    await open(<CreditDialog fromStatement={{ date: '2026-11-03', bank: 'Banka Primer', currency: 'RSD' }}
      onClose={() => {}} onSaved={() => {}} />)
    expect(screen.queryByText('Anuitetni')).toBeNull()
    expect(screen.queryByPlaceholderText('100000')).toBeNull()
    expect(screen.getByText('Limit')).toBeTruthy()
    expect(screen.getByText('Dodaj revolving liniju')).toBeTruthy()
    expect((screen.getByPlaceholderText(/Intesa Banka/) as HTMLInputElement).value).toBe('Banka Primer')
    const dates = Array.from(document.querySelectorAll('input[type="date"]')) as HTMLInputElement[]
    expect(dates[0].value).toBe('2026-11-03')
    // A year from the row's date, as a new line is offered everywhere else.
    expect(dates[dates.length - 1].value).toBe('2027-11-03')
  })

  it('writes one credit and no movement, and hands the new line to onSaved', async () => {
    const onSaved = jest.fn()
    await open(<CreditDialog fromStatement={{ date: '2026-11-03', bank: 'Banka Primer', currency: 'RSD' }}
      onClose={() => {}} onSaved={onSaved} />)
    fireEvent.change(screen.getByPlaceholderText(/Intesa 100k/), { target: { value: 'Linija Primer' } })
    fireEvent.change(limitBox(), { target: { value: '9000000' } })
    fireEvent.click(saveBtn())
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(written().filter(c => c.table === 'credits' && c.op === 'insert')).toHaveLength(1)
    expect(written().filter(c => c.table === 'credit_movements')).toHaveLength(0)
    expect(onSaved).toHaveBeenCalledWith({
      id: 'new-credit', name: 'Linija Primer', bank: 'Banka Primer', currency: 'RSD',
      kind: 'revolving', credit_limit: 9000000,
    })
  })

  it('asks only for the name and the bank', async () => {
    await open(<CreditDialog fromStatement={{ date: '2026-11-03', currency: 'RSD' }}
      onClose={() => {}} onSaved={() => {}} />)
    fireEvent.click(saveBtn())
    expect(await screen.findByText('Unesite naziv i banku.')).toBeTruthy()
    expect(written()).toEqual([])
  })
})

describe('the card of a line with a limit', () => {
  const line = (over: Record<string, any> = {}) => ({
    id: 'r1', name: 'Linija Primer', bank: 'Banka Primer', principal_amount: 20000,
    currency: 'EUR', disbursement_date: '2025-09-01', maturity_date: '2099-09-01',
    rate_margin: 2.95, day_count: 365, reference_rate_name: '3M EURIBOR',
    rate_description: null, status: 'active', notes: null, ...over,
  })
  const moves = { r1: [{ id: 'm1', credit_id: 'r1', moved_on: '2025-09-01', kind: 'draw' as const, amount: '20000.00' }] }

  it('shows the limit, what is drawn and what is available', () => {
    render(<RevolvingCredits credits={[line({ credit_limit: 50000 })]} movements={moves} onRefresh={() => {}} />)
    expect(screen.getByText('Limit')).toBeTruthy()
    expect(screen.getByText('Povučeno')).toBeTruthy()
    expect(screen.getByText('Raspoloživo')).toBeTruthy()
    expect(screen.getByText('30.000,00 EUR')).toBeTruthy()
    expect(screen.getByText('50.000,00 EUR')).toBeTruthy()
  })

  it('shows neither Limit nor Raspoloživo without a limit', () => {
    render(<RevolvingCredits credits={[line()]} movements={moves} onRefresh={() => {}} />)
    expect(screen.queryByText('Limit')).toBeNull()
    expect(screen.queryByText('Raspoloživo')).toBeNull()
  })
})
