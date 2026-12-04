import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import RevolvingCredits, { type RevolvingCredit } from './RevolvingCredits'

// ── What the tranche says it owes, and the list it says it from ─────────────
//
// Ported from Mintflow (de8300f, 7f0eebd, a118ce2), in Serbian. Invented line,
// bank and figures.
//
// The movements list and the figures above it never disagree. Both come from
// the ledger's own arithmetic, so the tests set the mirrored `principal_amount`
// column to a figure the ledger does NOT add up to — a stale draw — and check
// that nothing on screen reads from it.

const mockRows: Record<string, any[]> = {}

jest.mock('../supabase', () => {
  const make = (table: string) => {
    const chain: any = new Proxy({}, {
      get: (_t, name: string) => {
        if (name === 'then') {
          return (f: any, r: any) =>
            Promise.resolve({ data: mockRows[table] ?? [], error: null }).then(f, r)
        }
        return () => chain
      },
    })
    return chain
  }
  return { supabase: { from: make } }
})

const year = new Date().getUTCFullYear()
const drawnOn = `${year - 1}-03-15`
const repaidOn = `${year - 1}-09-10`
/** 'YYYY-MM-DD' as the screen prints it: the card's own `fmtDate`, with the trailing dot. */
const sr = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}.`

const credit = (over: Partial<RevolvingCredit> = {}): RevolvingCredit => ({
  id: 'r1', name: 'Revolving Primer', bank: 'Banka Primer', currency: 'EUR',
  principal_amount: 100000,
  disbursement_date: drawnOn, maturity_date: `${year + 2}-03-15`,
  rate_margin: 2.95, reference_rate_name: '3M EURIBOR',
  rate_description: '3M EURIBOR + 2,95%', status: 'active', notes: null,
  ...over,
})

const draw = (moved_on: string, amount: string, id = `d-${moved_on}`) =>
  ({ id, credit_id: 'r1', moved_on, kind: 'draw', amount })
const repay = (moved_on: string, amount: string, id = `p-${moved_on}`) =>
  ({ id, credit_id: 'r1', moved_on, kind: 'repay', amount })

const priced = [{ credit_id: 'r1', effective_from: '2020-01-01', reference_rate: '2.40' }]

beforeEach(() => {
  for (const k of Object.keys(mockRows)) delete mockRows[k]
  mockRows.credit_rate_resets = priced
  mockRows.credit_extensions = []
  mockRows.credit_installments = []
  mockRows.credit_movements = [draw(drawnOn, '100000.00'), repay(repaidOn, '30000.00')]
})

/**
 * The page reads the ledger and hands it down; here the fixture rows stand in
 * for that read.
 */
const handed = () => {
  const by: Record<string, any[]> = {}
  for (const m of mockRows.credit_movements) (by[m.credit_id] ||= []).push(m)
  return by
}

const show = async (c: RevolvingCredit = credit(), open = true) => {
  render(<RevolvingCredits credits={[c]} movements={handed()} onRefresh={() => {}} />)
  const name = await screen.findByText(c.name)
  if (open) fireEvent.click(name)
}

/** What the card prints under a label. */
const under = (label: string) =>
  (screen.getByText(label).nextElementSibling as HTMLElement).textContent

const bodyText = () => document.body.textContent || ''

/** The Iznos column of the list, as printed. */
const amounts = () =>
  Array.from(document.querySelectorAll('tbody tr td:nth-child(3)')).map(td => td.textContent)

const dates = () =>
  Array.from(document.querySelectorAll('tbody tr td:first-child')).map(td => td.textContent)

describe('the movements of a tranche', () => {
  it('lists a drawdown and a repayment with their dates', async () => {
    await show()
    expect(screen.getByText(sr(drawnOn))).toBeTruthy()
    expect(screen.getByText(sr(repaidOn))).toBeTruthy()
    expect(screen.getByText('Povlačenje')).toBeTruthy()
    expect(screen.getByText('Povraćaj glavnice')).toBeTruthy()
    expect(amounts()).toEqual(['100.000,00 EUR', '30.000,00 EUR'])
  })

  it('lists them oldest first, whatever order they arrived in', async () => {
    mockRows.credit_movements = [repay(repaidOn, '30000.00'), draw(drawnOn, '100000.00')]
    await show()
    expect(dates()).toEqual([sr(drawnOn), sr(repaidOn)])
  })

  it('lists them by date even when a draw comes after a repayment', async () => {
    mockRows.credit_movements = [
      draw(`${year - 1}-12-01`, '20000.00'), repay(repaidOn, '30000.00'), draw(drawnOn, '100000.00'),
    ]
    await show()
    expect(dates()).toEqual([sr(drawnOn), sr(repaidOn), sr(`${year - 1}-12-01`)])
  })

  it('puts a draw before a repayment dated the same day', async () => {
    // So that day's rows never show the line below what it was drawn for.
    mockRows.credit_movements = [repay(drawnOn, '30000.00', 'p'), draw(drawnOn, '100000.00', 'd')]
    await show(credit({ principal_amount: 70000 }))
    expect(Array.from(document.querySelectorAll('tbody tr td:nth-child(2)')).map(td => td.textContent))
      .toEqual(['Povlačenje', 'Povraćaj glavnice'])
  })

  it('prints each movement in the credit currency, never euros on dinars', async () => {
    mockRows.credit_movements = [draw(drawnOn, '12000000.00'), repay(repaidOn, '3000000.00')]
    await show(credit({
      currency: 'RSD', principal_amount: 9000000,
      reference_rate_name: '3M BELIBOR', rate_description: '3M BELIBOR + 2,95%',
    }))
    expect(amounts()).toEqual(['12.000.000,00 RSD', '3.000.000,00 RSD'])
    expect(bodyText()).not.toContain('EUR')
  })

  it('names the currency in the Iznos heading, by its code', async () => {
    mockRows.credit_movements = [draw(drawnOn, '12000000.00')]
    await show(credit({ currency: 'RSD', principal_amount: 12000000 }))
    expect(screen.getByText('Iznos (RSD)')).toBeTruthy()
    expect(screen.queryByText('Iznos (EUR)')).toBeNull()
  })

  it('names the euro in the heading of a euro line', async () => {
    await show()
    expect(screen.getByText('Iznos (EUR)')).toBeTruthy()
  })

  it('reads an amount that arrives as text, which is what numeric columns do', async () => {
    mockRows.credit_movements = [draw(drawnOn, '1050.00')]
    await show(credit({ principal_amount: 1050 }))
    expect(amounts()).toEqual(['1.050,00 EUR'])
  })

  it('shows the balance at the close of each movement', async () => {
    await show()
    const balances = Array.from(document.querySelectorAll('tbody tr td:last-child')).map(td => td.textContent)
    expect(balances).toEqual(['100.000,00 EUR', '70.000,00 EUR'])
  })

  it('says a line with no movements recorded has none, rather than showing nothing', async () => {
    mockRows.credit_movements = []
    await show()
    expect(screen.getByText('Na ovoj liniji nema upisanih kretanja.')).toBeTruthy()
  })
})

describe('what the tranche owes', () => {
  it('shows the outstanding balance, not the original draw', async () => {
    await show(credit(), false)
    expect(under('Preostala glavnica')).toBe('70.000,00 EUR')
    expect(under('Preostala glavnica')).not.toBe('100.000,00 EUR')
  })

  it('labels the figure Preostala glavnica on a revolving tranche', async () => {
    await show(credit(), false)
    expect(screen.getByText('Preostala glavnica')).toBeTruthy()
    expect(screen.queryByText('Glavnica')).toBeNull()
  })

  it('falls back to the recorded principal for a line with no movements', async () => {
    mockRows.credit_movements = []
    await show(credit({ principal_amount: 50000 }), false)
    expect(under('Preostala glavnica')).toBe('50.000,00 EUR')
  })

  it('never shows a balance the movements list does not add up to', async () => {
    // The column says 100.000 — the draw, never reduced. The ledger says
    // 70.000. The card, the sentence under it and the foot of the list all
    // read the ledger, so none of them can say 100.000.
    await show()
    const foot = document.querySelector('tfoot td:last-child')!.textContent
    const lastRow = Array.from(document.querySelectorAll('tbody tr td:last-child')).pop()!.textContent
    expect(under('Preostala glavnica')).toBe('70.000,00 EUR')
    expect(foot).toBe(under('Preostala glavnica'))
    expect(lastRow).toBe(foot)
    expect(bodyText()).toContain('70.000,00 EUR glavnice')
  })

  it('prints a repaid-in-full line as a figure of nothing, not as a dash', async () => {
    mockRows.credit_movements = [draw(drawnOn, '100000.00'), repay(repaidOn, '100000.00')]
    await show(credit({ principal_amount: 0 }), false)
    // A dash on this page means "not priced". Nothing owed is a different claim.
    expect(under('Preostala glavnica')).toBe('0,00 EUR')
  })

  it('does not mark a movement dated TODAY as not yet counted, because it is', async () => {
    // The ordinary case: a statement line clears on the day it is imported.
    const today = new Date().toISOString().slice(0, 10)
    mockRows.credit_movements = [draw(drawnOn, '100000.00'), repay(today, '30000.00')]
    await show()
    expect(screen.queryByText(/posle današnjeg dana/)).toBeNull()
    expect(under('Preostala glavnica')).toBe('70.000,00 EUR')
  })

  it('does not count a movement dated after today, and says it is not counted', async () => {
    // The one way the list and the figure can part. It is marked, so it is
    // not a number the reader has to reconcile alone.
    mockRows.credit_movements = [
      draw(drawnOn, '100000.00'), repay(repaidOn, '30000.00'),
      draw(`${year + 1}-01-05`, '50000.00'),
    ]
    await show()
    expect(under('Preostala glavnica')).toBe('70.000,00 EUR')
    expect(screen.getAllByText(/posle današnjeg dana — još se ne računa/)).toHaveLength(1)
    expect(document.querySelector('tfoot td:last-child')!.textContent).toBe('70.000,00 EUR')
  })

  it('says what falls due at maturity from the ledger, not from the column', async () => {
    await show()
    expect(bodyText()).toMatch(/a zatim se 70\.000,00 EUR vraća jednokratno/)
  })

  it('says what falls due on the maturity day, not what is owed today', async () => {
    // A draw dated between now and maturity is not in today's balance and is
    // in what falls due.
    mockRows.credit_movements = [
      draw(drawnOn, '100000.00'), repay(repaidOn, '30000.00'), draw(`${year + 1}-01-05`, '50000.00'),
    ]
    await show()
    expect(under('Preostala glavnica')).toBe('70.000,00 EUR')
    expect(bodyText()).toMatch(/a zatim se 120\.000,00 EUR vraća jednokratno/)
  })

  it('does not call a repaid line a repayment at maturity', async () => {
    mockRows.credit_movements = [draw(drawnOn, '100000.00'), repay(repaidOn, '100000.00')]
    await show(credit({ principal_amount: 0 }))
    expect(bodyText()).toContain('kada ništa ne dospeva')
    expect(bodyText()).not.toContain('vraća jednokratno')
  })

  it('does not read a line with no maturity as owing nothing at it', async () => {
    // Asking for the balance on '' would find every movement later than it
    // and answer zero: a line that owes 70.000, "owing nothing", because a
    // date was never typed.
    await show(credit({ maturity_date: null }))
    expect(bodyText()).not.toContain('kada ništa ne dospeva')
    expect(bodyText()).toContain('70.000,00 EUR vraća jednokratno')
  })
})

describe('the header over the tranches', () => {
  it('says a line repaid to zero is priced and costs nothing, not that it is not priced', async () => {
    mockRows.credit_movements = [draw(drawnOn, '100000.00'), repay(repaidOn, '100000.00')]
    await show(credit({ principal_amount: 0 }), false)
    expect(bodyText()).not.toContain('kamata nije obračunata')
    expect(bodyText()).toContain('0,00 EUR preostala glavnica')
    expect(bodyText()).toContain('0,00 EUR kamate do dospeća')
  })

  it('still says not priced when a day with a balance has no benchmark behind it', async () => {
    // Unpriced by the road the CODE takes. A benchmark that begins part-way
    // through the first billing period leaves the days before it carrying a
    // balance and no rate: the accrual says null, and nothing may make it a
    // zero on the way to the screen.
    const thisMonth = new Date().toISOString().slice(0, 7)
    mockRows.credit_rate_resets = [
      { credit_id: 'r1', effective_from: `${thisMonth}-10`, reference_rate: '2.40' },
    ]
    await show(credit(), false)
    expect(bodyText()).toContain('kamata nije obračunata')
    expect(bodyText()).not.toContain('kamate do dospeća')
  })

  it('counts the ledger balance, not the column, in the total', async () => {
    await show(credit(), false)
    expect(bodyText()).toContain('70.000,00 EUR preostala glavnica')
  })
})

describe('the limit on the card', () => {
  it('shows Limit, Povučeno and Raspoloživo from the ledger', async () => {
    await show(credit({ credit_limit: '150000.00' }), false)
    expect(under('Limit')).toBe('150.000,00 EUR')
    expect(under('Povučeno')).toBe('70.000,00 EUR')
    expect(under('Raspoloživo')).toBe('80.000,00 EUR')
  })

  it('prints a line already over its limit as a negative, not as nothing', async () => {
    await show(credit({ credit_limit: 60000 }), false)
    expect(under('Raspoloživo')).toBe('-10.000,00 EUR')
  })

  it('shows none of the three on a line without a limit', async () => {
    await show(credit({ credit_limit: null }), false)
    expect(screen.queryByText('Limit')).toBeNull()
    expect(screen.queryByText('Povučeno')).toBeNull()
    expect(screen.queryByText('Raspoloživo')).toBeNull()
  })
})
