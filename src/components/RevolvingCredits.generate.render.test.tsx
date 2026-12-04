import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import RevolvingCredits, { type RevolvingCredit } from './RevolvingCredits'
import { addMonths } from '../services/revolvingCredit'

// ── The "Napravi plan otplate" button's own call ────────────────────────────
//
// Ported from Mintflow (de8300f, a118ce2), in Serbian. Invented line and bank.
//
// `rewriteSchedule` is pinned thoroughly where it lives. What was not pinned is
// what THIS button hands it: the schedule it priced, and the month it may
// clear from. Two of those arguments could be replaced by a constant — an empty
// schedule, the epoch — and the suite stayed green. They are tested here, by
// what reaches the database, because that is the only place the wiring shows.

const mockRows: Record<string, any[]> = {}
const mockCalls: { table: string; ops: [string, any[]][] }[] = []

jest.mock('../supabase', () => {
  const make = (table: string) => {
    const rec = { table, ops: [] as [string, any[]][] }
    mockCalls.push(rec)
    const chain: any = new Proxy({}, {
      get: (_t, name: string) => {
        if (name === 'then') {
          return (f: any, r: any) =>
            Promise.resolve({ data: mockRows[table] ?? [], error: null }).then(f, r)
        }
        return (...args: any[]) => { rec.ops.push([name, args]); return chain }
      },
    })
    return chain
  }
  return { supabase: { from: make } }
})

const now = new Date()
const year = now.getUTCFullYear()
const ym = now.toISOString().slice(0, 7)
const prev = addMonths(ym, -1)
const prev2 = addMonths(ym, -2)
const next = addMonths(ym, 1)
/** 'YYYY-MM' as the screen names a month. */
const srMonth = (m: string) => `${m.slice(5, 7)}.${m.slice(0, 4)}`

const drawnOn = `${year - 1}-03-15`

const credit = (over: Partial<RevolvingCredit> = {}): RevolvingCredit => ({
  id: 'r1', name: 'Revolving Primer', bank: 'Banka Primer', currency: 'EUR',
  // The mirrored net: 100.000 drawn, 40.000 repaid.
  principal_amount: 60000,
  disbursement_date: drawnOn, maturity_date: `${year + 2}-03-15`,
  rate_margin: 2.95, reference_rate_name: '3M EURIBOR',
  rate_description: '3M EURIBOR + 2,95%', status: 'active', notes: null,
  ...over,
})

/** The repayment falls INSIDE this month's billing period, which is the point. */
const repaidOn = `${ym}-01`

const ledger = () => [
  { id: 'm1', credit_id: 'r1', moved_on: drawnOn, kind: 'draw', amount: '100000.00' },
  { id: 'm2', credit_id: 'r1', moved_on: repaidOn, kind: 'repay', amount: '40000.00' },
]

/**
 * Interest for a period worked out a day at a time, on purpose and apart from
 * the code under test: 100.000 until the repayment, 60.000 from it, at 5,35%.
 */
const dayMs = 86_400_000
const expectedInterest = (fromExcl: string, toIncl: string, divisor: number) => {
  let total = 0
  for (let d = Date.parse(fromExcl) + dayMs; d <= Date.parse(toIncl); d += dayMs) {
    const iso = new Date(d).toISOString().slice(0, 10)
    total += ((iso >= repaidOn ? 60000 : 100000) * 5.35) / (100 * divisor)
  }
  return Math.round(total * 100) / 100
}
const flatInterest = (fromExcl: string, toIncl: string) => {
  const days = (Date.parse(toIncl) - Date.parse(fromExcl)) / dayMs
  return Math.round((60000 * 5.35 * days) / (100 * 365) * 100) / 100
}

beforeEach(() => {
  mockCalls.length = 0
  for (const k of Object.keys(mockRows)) delete mockRows[k]
  mockRows.credit_movements = ledger()
  mockRows.credit_rate_resets = [
    { credit_id: 'r1', effective_from: '2020-01-01', reference_rate: '2.40' },
  ]
  mockRows.credit_extensions = []
  mockRows.credit_installments = [
    // History that must survive: it carries money.
    { due_date: `${prev2}-15`, status: 'paid', paid_amount: '1000.00', installment_no: 7 },
    // Before the cutoff, unpaid: a regeneration from this month leaves it be.
    { due_date: `${prev}-15`, status: 'outstanding', paid_amount: null, installment_no: 8 },
    // From this month on, unpaid: these are the forecast, and are replaced.
    { due_date: `${ym}-15`, status: 'outstanding', paid_amount: null, installment_no: 9 },
    { due_date: `${next}-15`, status: 'outstanding', paid_amount: '0.00', installment_no: 10 },
  ]
})

const generate = async (c: RevolvingCredit = credit()) => {
  const by: Record<string, any[]> = {}
  for (const m of mockRows.credit_movements) (by[m.credit_id] ||= []).push(m)
  render(<RevolvingCredits credits={[c]} movements={by} onRefresh={() => {}} />)
  fireEvent.click(await screen.findByText(c.name))
  fireEvent.click(await screen.findByText('Napravi plan otplate'))
  await waitFor(() => expect(screen.getByText(/^Upisano: /)).toBeTruthy())
}

const ops = (table: string, op: string) =>
  mockCalls.filter(c => c.table === table).flatMap(c => c.ops.filter(([n]) => n === op))

const inserted = () => ops('credit_installments', 'insert')[0][1][0] as any[]

describe('the generate button prices from the ledger, not from the flat balance', () => {
  it('writes the interest the movements produce for a month a repayment falls in', async () => {
    await generate()
    const first = inserted()[0]
    expect(first.due_date).toBe(`${ym}-15`)
    expect(first.interest_amount).toBe(expectedInterest(`${prev}-15`, `${ym}-15`, 365))
  })

  it('does not write what the mirrored balance alone would have priced', async () => {
    // Pressing the button after a repayment would otherwise overwrite the
    // ledger's schedule with this figure: the same month, priced at 60.000
    // all period.
    await generate()
    const first = inserted()[0]
    expect(first.interest_amount).not.toBe(flatInterest(`${prev}-15`, `${ym}-15`))
  })

  it("divides by the line's own day count", async () => {
    await generate(credit({ day_count: 360 }))
    expect(inserted()[0].interest_amount).toBe(expectedInterest(`${prev}-15`, `${ym}-15`, 360))
  })

  it('reads a day count that arrives as text', async () => {
    await generate(credit({ day_count: '360' as unknown as number }))
    expect(inserted()[0].interest_amount).toBe(expectedInterest(`${prev}-15`, `${ym}-15`, 360))
  })

  it('writes the notes the schedule has always carried', async () => {
    await generate()
    const rows = inserted()
    expect(rows[0].notes).toBe('Revolving — mesečna kamata')
    expect(rows[rows.length - 1].notes).toBe('Revolving — otplata glavnice o dospeću')
  })
})

describe('the generate button says what it left alone', () => {
  it('names a month whose part-paid instalment stands in its place', async () => {
    mockRows.credit_installments = [
      { due_date: `${ym}-15`, status: 'outstanding', paid_amount: '500.00', installment_no: 3 },
    ]
    await generate()
    expect(screen.getByText(new RegExp(
      `Za ${srMonth(ym).replace('.', '\\.')} ostaje raniji iznos: tu stoji delimično plaćena rata\\.`))).toBeTruthy()
  })

  it('says nothing of the kind when nothing was held', async () => {
    await generate()
    expect(screen.queryByText(/ostaje raniji iznos/)).toBeNull()
  })
})

describe('the generate button clears from this month and numbers on from what stays', () => {
  it('clears the unpaid rows from this month on, and not the month before', async () => {
    await generate()
    const [del] = ops('credit_installments', 'delete')
    expect(del).toBeTruthy()
    const dates = ops('credit_installments', 'in')[0][1][1]
    expect(dates).toEqual([`${ym}-15`, `${next}-15`])
    expect(ops('credit_installments', 'gte')[0][1]).toEqual(['due_date', `${ym}-01`])
  })

  it('continues the instalment numbers from the highest row that stays', async () => {
    // The paid row holds 7 and the unpaid one before the cutoff holds 8, so
    // the tail starts at 9. Restarting at 1 would put two instalments on one
    // credit under the same number, and payment notes name them by number.
    await generate()
    const numbers = inserted().map(r => r.installment_no)
    expect(numbers[0]).toBe(9)
    expect(numbers).toEqual(numbers.map((_, i) => 9 + i))
  })

  it('writes something, and says how much: an empty schedule would clear nothing and insert nothing', async () => {
    await generate()
    const n = inserted().length
    expect(n).toBeGreaterThan(1)
    // "rata" or "rate", by the Serbian plural of whatever count it is.
    expect(screen.getByText(new RegExp(`^Upisano: ${n} rat[ae]\\.`))).toBeTruthy()
  })
})
