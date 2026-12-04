import React from 'react'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react'
import Credits from './Credits'

// ── A line repaid to zero, on the page that totals the book ─────────────────
//
// Ported from Mintflow (de8300f, 7f0eebd, a118ce2, 22b50e1), in Serbian.
// Invented lines, bank and figures. The lines are in dinars, the display
// currency the page starts in, so no NBS rate is needed to total them.
//
// `credits.principal_amount` of a revolving line is mirrored to the net of its
// movements, so a line repaid in full holds 0. Priced from that column alone it
// has no balance and no movements, and the schedule builder answers null —
// "not priced" — about a line that is fully priced and owes nothing. One such
// line then puts a `≥` on Ukupna obaveza of the whole book and "još bez
// kamatne stope" under it. These tests drive the page, because the fault was
// in what the page handed the arithmetic and not in the arithmetic.

const rows: Record<string, any[]> = {
  credits: [], credit_installments: [], credit_rate_resets: [], credit_movements: [],
  /** Tables whose read fails. */
  errorOn: [],
  /** Every read of the ledger, with the range it asked for and how it sorted. */
  movementReads: [],
  /** A promise in slot 0 holds the ledger read until it resolves. */
  gate: [],
}

jest.mock('../supabase', () => {
  const make = (table: string) => {
    let range: [number, number] | null = null
    const orders: string[] = []
    const chain: any = {
      select: () => chain, eq: () => chain, in: () => chain,
      order: (col: string) => { orders.push(col); return chain },
      range: (from: number, to: number) => { range = [from, to]; return chain },
      insert: () => chain, update: () => chain,
      single: () => Promise.resolve({ data: { id: 'comp-1' }, error: null }),
      then: (f: any, r: any) => {
        const all = (jest.requireMock('./__zeroRows') as any).rows
        if (table === 'credit_movements') all.movementReads.push({ range, orders })
        const hold = table === 'credit_movements' && all.gate[0] ? all.gate[0] : Promise.resolve()
        return hold.then(() => {
          if (table === 'companies') return { data: [{ id: 'comp-1', name: 'Primer doo' }], error: null }
          if ((all.errorOn || []).includes(table)) {
            return { data: null, error: { message: 'permission denied' } }
          }
          const rowsOf = all[table] || []
          // PostgREST answers at most 1000 rows to any request and says nothing
          // about the rest, so a read that does not page is cut off here too.
          const [from, to] = range || [0, 999]
          return { data: rowsOf.slice(from, Math.min(to + 1, from + 1000)), error: null }
        }).then(f, r)
      },
    }
    return chain
  }
  return { supabase: { from: make, rpc: () => Promise.resolve({ data: [], error: null }) } }
})
jest.mock('./__zeroRows', () => ({ rows }), { virtual: true })

// No NBS rate in a test; the lines are in the currency the page shows.
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: () => Promise.reject(new Error('nema kursa u testu')),
}))
jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ canEdit: true }) }))

const handed: any[] = []
jest.mock('../components/DebtPanels', () => (p: any) => {
  handed.push(p)
  return <div data-testid="panels" />
})

const year = new Date().getUTCFullYear()
const thisMonth = new Date().toISOString().slice(0, 7)

const line = (over: Record<string, any> = {}) => ({
  id: 'rev', company_id: 'comp-1', name: 'Revolving Primer', bank: 'Banka Primer',
  principal_amount: 0, currency: 'RSD', interest_rate: null, rate_type: 'variable',
  rate_description: '3M BELIBOR + 2,95%', disbursement_date: `${year - 1}-03-15`,
  first_payment_date: null, last_payment_date: `${year + 2}-03-15`,
  monthly_annuity: null, total_installments: null, status: 'active', notes: null,
  kind: 'revolving', maturity_date: `${year + 2}-03-15`, rate_margin: 2.95,
  reference_rate_name: '3M BELIBOR', day_count: 365, ...over,
})

const draw = (credit_id: string, amount: string) =>
  ({ id: `d-${credit_id}`, credit_id, moved_on: `${year - 1}-03-15`, kind: 'draw', amount })
const repay = (credit_id: string, amount: string) =>
  ({ id: `p-${credit_id}`, credit_id, moved_on: `${year - 1}-09-10`, kind: 'repay', amount })
const bench = (credit_id: string, from = '2020-01-01') =>
  ({ credit_id, effective_from: from, reference_rate: '2.40' })

const show = async () => {
  handed.length = 0
  render(<Credits />)
  await waitFor(() => expect(screen.getByTestId('panels')).toBeTruthy())
  return handed[handed.length - 1]
}

const card = (label: string) =>
  screen.getByText(label).parentElement as HTMLElement

beforeEach(() => {
  rows.credits = []
  rows.credit_installments = []
  rows.credit_rate_resets = []
  rows.credit_movements = []
  rows.errorOn = []
  rows.movementReads = []
  rows.gate = []
})

describe('a revolving line repaid to zero', () => {
  beforeEach(() => {
    rows.credits = [line({ id: 'paid', name: 'Vraćena linija', principal_amount: 0 })]
    rows.credit_movements = [draw('paid', '100000.00'), repay('paid', '100000.00')]
    rows.credit_rate_resets = [bench('paid')]
  })

  it('does not put a ≥ on the total obligation', async () => {
    await show()
    expect(card('Ukupna obaveza').textContent).not.toContain('≥')
  })

  it('shows no could-not-be-read banner when the ledger was read', async () => {
    await show()
    expect(screen.queryByText(/nisu mogla da se pročitaju/)).toBeNull()
  })

  it('does not say a line is not priced', async () => {
    await show()
    expect(card('Ukupna obaveza').textContent).not.toContain('još bez kamatne stope')
    expect(card('Ukupna obaveza').textContent).toContain('glavnica + kamata, obe vrste')
  })

  it('tells the charts nothing is unpriced', async () => {
    const p = await show()
    expect(p.unpriced).toBe(0)
  })

  it('gives the line a known interest of nothing, not an unknown one', async () => {
    // `null` is "not priced" and 0 is "free". Both mean the line owes no
    // principal, so the figure that tells them apart is the interest.
    const p = await show()
    const entry = p.credits.find((c: any) => c.name === 'Vraćena linija')
    expect(entry.interest).toBe(0)
    expect(entry.principal).toBe(0)
  })

  it('draws no bullet repayment for a line that has none', async () => {
    const p = await show()
    expect(p.revolving.every((r: any) => r.principal_amount === 0)).toBe(true)
  })

  it('does not let it null the total for the rest of the book', async () => {
    rows.credits.push(line({ id: 'live', name: 'Živa linija', principal_amount: 50000 }))
    rows.credit_movements.push(draw('live', '50000.00'))
    rows.credit_rate_resets.push(bench('live'))
    await show()
    expect(card('Ukupna obaveza').textContent).not.toContain('≥')
  })
})

describe('a line that really is unpriced beside it', () => {
  beforeEach(() => {
    rows.credits = [
      line({ id: 'paid', name: 'Vraćena linija', principal_amount: 0 }),
      line({ id: 'bare', name: 'Linija bez stope', principal_amount: 50000 }),
    ]
    rows.credit_movements = [
      draw('paid', '100000.00'), repay('paid', '100000.00'), draw('bare', '50000.00'),
    ]
    // Priced, but only from the middle of this month's first billing period:
    // the days before it carry a balance and no rate, so the accrual itself
    // answers null. Not `resets: []`, which is refused by an earlier branch.
    rows.credit_rate_resets = [bench('paid'), bench('bare', `${thisMonth}-10`)]
  })

  it('still puts the ≥ on the total, for that line', async () => {
    await show()
    expect(card('Ukupna obaveza').textContent).toContain('≥')
  })

  it('counts exactly the one unpriced line, not the repaid one too', async () => {
    const p = await show()
    expect(card('Ukupna obaveza').textContent).toContain('1 revolving kredit još bez kamatne stope')
    expect(p.unpriced).toBe(1)
  })

  it('keeps the unpriced line\'s principal in the cliff the chart draws at maturity', async () => {
    // Unpriced is `[]` to the page, which draws the principal at maturity.
    // That row carries the column, which is what the line owes.
    const p = await show()
    const cliff = p.revolving.filter((r: any) => r.principal_amount === 50000)
    expect(cliff).toHaveLength(1)
    expect(cliff[0].due_date).toBe(`${year + 2}-03-15`)
  })
})

describe('the charts are priced from the movements, as recording one prices them', () => {
  it('hands them the interest the ledger produces for a month a repayment falls in', async () => {
    // 100.000 drawn, 40.000 repaid on the 1st of this month; the mirrored
    // column says 60.000. Billing day 15, so this month's period is the 16th
    // of last month to the 15th of this, and the repayment is inside it.
    rows.credits = [line({ id: 'part', name: 'Delimična linija', principal_amount: 60000 })]
    rows.credit_movements = [
      draw('part', '100000.00'),
      { id: 'p2', credit_id: 'part', moved_on: `${thisMonth}-01`, kind: 'repay', amount: '40000.00' },
    ]
    rows.credit_rate_resets = [bench('part')]
    const p = await show()

    const prev = new Date(Date.UTC(year, Number(thisMonth.slice(5)) - 2, 15)).toISOString().slice(0, 10)
    const due = `${thisMonth}-15`
    let expected = 0
    for (let d = Date.parse(prev) + 86_400_000; d <= Date.parse(due); d += 86_400_000) {
      const iso = new Date(d).toISOString().slice(0, 10)
      expected += ((iso >= `${thisMonth}-01` ? 60000 : 100000) * 5.35) / (100 * 365)
    }
    expected = Math.round(expected * 100) / 100

    const first = p.revolving.find((r: any) => r.due_date === due)
    expect(first.interest_amount).toBe(expected)
    // And not the flat figure the column alone would have given.
    const days = (Date.parse(due) - Date.parse(prev)) / 86_400_000
    expect(first.interest_amount).not.toBe(Math.round((60000 * 5.35 * days) / (100 * 365) * 100) / 100)
  })

  it('divides by the divisor the credit holds', async () => {
    rows.credits = [line({ id: 'a', name: 'A', principal_amount: 60000, day_count: 365 })]
    rows.credit_movements = [draw('a', '60000.00')]
    rows.credit_rate_resets = [bench('a')]
    const at365 = (await show()).revolving[0].interest_amount

    cleanup()
    rows.credits = [line({ id: 'a', name: 'A', principal_amount: 60000, day_count: 360 })]
    const at360 = (await show()).revolving[0].interest_amount
    expect(at360).toBeGreaterThan(at365)
  })
})

describe('reading the ledger', () => {
  it('pages past the 1000 rows PostgREST answers with, so no balance is cut short', async () => {
    // A draw and 1.499 draws of one dinar each: 1.500 rows. A read that stops
    // at the first thousand drops the newest and prices the line on the rest.
    rows.credits = [line({ id: 'big', name: 'Velika linija', principal_amount: 10001499 })]
    rows.credit_rate_resets = [bench('big')]
    rows.credit_movements = [
      { id: 'm0000', credit_id: 'big', moved_on: `${year - 1}-03-15`, kind: 'draw', amount: '10000000.00' },
      ...Array.from({ length: 1499 }, (_, i) => ({
        id: `m${String(i + 1).padStart(4, '0')}`, credit_id: 'big',
        moved_on: `${year - 1}-04-01`, kind: 'draw', amount: '1.00',
      })),
    ]
    const p = await show()
    expect(p.credits.find((c: any) => c.name === 'Velika linija').principal).toBe(10001499)
    expect(rows.movementReads.length).toBeGreaterThan(1)
  })

  it('sorts on a unique key, because paging against a tie can drop a row', async () => {
    rows.credits = [line({ id: 'a', principal_amount: 5 })]
    rows.credit_movements = [draw('a', '5.00')]
    await show()
    expect(rows.movementReads[0].orders).toEqual(['moved_on', 'id'])
  })

  it('reads it once for the whole page, not once for the page and once for the section', async () => {
    rows.credits = [line({ id: 'a', principal_amount: 5 })]
    rows.credit_rate_resets = [bench('a')]
    rows.credit_movements = [draw('a', '5.00')]
    await show()
    fireEvent.click(screen.getByText('Revolving'))
    await screen.findByText('Revolving Primer')
    expect(rows.movementReads).toHaveLength(1)
  })

  it('hands the section the same ledger the headline is priced from', async () => {
    // The column says 100.000 and the ledger 70.000. The card in the section
    // must say what the headline says, because they are one read.
    rows.credits = [line({ id: 'a', principal_amount: 100000 })]
    rows.credit_rate_resets = [bench('a')]
    rows.credit_movements = [draw('a', '100000.00'), repay('a', '30000.00')]
    await show()
    fireEvent.click(screen.getByText('Revolving'))
    await screen.findByText('Revolving Primer')
    // The headline's card prints whole dinars, the tranche's cents.
    const figures = screen.getAllByText('Preostala glavnica')
      .map(el => (el.nextElementSibling as HTMLElement).textContent)
    expect(figures).toContain('70.000 RSD')
    expect(figures).toContain('70.000,00 RSD')
    expect(figures.join(' ')).not.toContain('100.000')
  })

  it('prices nothing until it has been read', async () => {
    // Before the ledger arrives a line repaid to zero is a principal of 0 and
    // nothing to price, which reads "not priced" for as long as the read takes.
    rows.credits = [line({ id: 'paid', principal_amount: 0 })]
    rows.credit_rate_resets = [bench('paid')]
    rows.credit_movements = [draw('paid', '100000.00'), repay('paid', '100000.00')]
    let release: () => void = () => {}
    rows.gate = [new Promise<void>(r => { release = r })]
    render(<Credits />)
    await screen.findByText('Ukupna obaveza')
    await waitFor(() => expect(rows.movementReads.length).toBeGreaterThan(0))
    expect(card('Ukupna obaveza').textContent).not.toContain('još bez kamatne stope')
    expect(card('Ukupna obaveza').textContent).not.toContain('≥')
    expect(screen.queryByTestId('panels')).toBeNull()
    release()
    await waitFor(() => expect(screen.getByTestId('panels')).toBeTruthy())
    expect(card('Ukupna obaveza').textContent).not.toContain('≥')
  })

  it('keeps the principal of an unpriced line at its maturity when the ledger could not be read', async () => {
    // The cliff carries the column. With nothing read the ledger says 0, and a
    // cliff taken from it would vanish from the balance chart for every line
    // on the one path where the page is already warning its figures may be off.
    rows.credits = [line({ id: 'bare', name: 'Linija bez stope', principal_amount: 50000 })]
    rows.credit_movements = [draw('bare', '50000.00')]
    rows.errorOn = ['credit_movements']
    const p = await show()
    const cliff = p.revolving.filter((r: any) => r.principal_amount === 50000)
    expect(cliff).toHaveLength(1)
    expect(cliff[0].due_date).toBe(`${year + 2}-03-15`)
  })
})

describe('movements the page could not read', () => {
  it('says so, rather than totalling a book it priced from nothing in silence', async () => {
    rows.credits = [line({ id: 'paid', principal_amount: 70000 })]
    rows.credit_rate_resets = [bench('paid')]
    rows.errorOn = ['credit_movements']
    await show()
    expect(screen.getByText(/Kretanja revolving linija nisu mogla da se pročitaju \(permission denied\)/)).toBeTruthy()
    expect(screen.getByText(/primenite poslednju migraciju baze i ponovo učitajte stranicu/)).toBeTruthy()
  })
})

// ── Whether the page tells the dialog the ledger owns the principal ─────────
//
// `CreditDialog` is tested with the prop given. What was not tested is that
// the PAGE gives it: that a line with movements opens its editor locked, one
// without opens it free, and one whose movements could not be read opens it
// locked too — an unknown is not a "no", because a box left open over a ledger
// nobody could see is how a stale figure is written back.

describe('editing a revolving line from the page', () => {
  const openEditor = async (name: string) => {
    await show()
    fireEvent.click(screen.getByText('Revolving'))
    fireEvent.click(await screen.findByText(name))
    fireEvent.click(await screen.findByText('Izmeni kredit'))
    return screen.getByPlaceholderText('100000') as HTMLInputElement
  }

  beforeEach(() => {
    rows.credits = [line({ id: 'part', name: 'Delimična linija', principal_amount: 70000 })]
    rows.credit_rate_resets = [bench('part')]
  })

  it('locks the principal of a line that has movements', async () => {
    rows.credit_movements = [draw('part', '100000.00'), repay('part', '30000.00')]
    expect((await openEditor('Delimična linija')).readOnly).toBe(true)
  })

  it('leaves the principal of a line with no movements open', async () => {
    rows.credit_movements = []
    expect((await openEditor('Delimična linija')).readOnly).toBe(false)
  })

  it('locks it when the movements could not be read, rather than guessing there are none', async () => {
    rows.credit_movements = []
    rows.errorOn = ['credit_movements']
    expect((await openEditor('Delimična linija')).readOnly).toBe(true)
  })

  it('does not lock it for the sake of another line\'s movements', async () => {
    rows.credits.push(line({ id: 'other', name: 'Druga linija', principal_amount: 5 }))
    rows.credit_movements = [draw('other', '5.00')]
    expect((await openEditor('Delimična linija')).readOnly).toBe(false)
  })
})
