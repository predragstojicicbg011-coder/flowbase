import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import Dashboard from './Dashboard'
import { fmtMoney } from '../utils/formatters'

/**
 * ─── The home page's debt, from a revolving line's movements ────────────────
 *
 * Ported from Mintflow's Dashboard.debt.render.test.tsx (aed394f, f1d6cb6) to
 * FlowBase's home page, which reads its tables directly rather than through a
 * `credits_for_home` function. What is tested here is the WIRING: that the
 * page asks for the movements of the revolving lines, pages past PostgREST's
 * 1000 rows, hands them to `homeDebt`, prints a balance that steps with them,
 * and says the book could not be read when they cannot be — never a line read
 * off its column as if nothing had moved. The arithmetic is in
 * homeDebt.test.ts. Every company, line and figure here is invented.
 */

jest.setTimeout(30000)

// 5 November 2026, noon UTC. The page reads "today" off the clock.
const FIXED_NOW = Date.UTC(2026, 10, 5, 12, 0, 0)
const RealDate = Date
class FixedDate extends RealDate {
  constructor(...args: any[]) {
    if (args.length === 0) super(FIXED_NOW)
    else super(...(args as [any]))
  }
  static now() { return FIXED_NOW }
}

beforeAll(() => {
  ;(global as any).Date = FixedDate
  ;(global as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  ;(window as any).matchMedia = (q: string) => ({
    matches: q.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {},
  })
})
afterAll(() => { ;(global as any).Date = RealDate })

jest.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'vlasnik@primer.rs' } }),
}))

jest.mock('../navigation', () => ({
  ...jest.requireActual('../navigation'),
  useNav: () => ({ page: 'dashboard', setPage: () => {} }),
}))

jest.mock('../contexts/CompaniesContext', () => {
  const company = { id: 'comp-1', name: 'Gradnja Primer doo', currency: 'RSD', currencies: ['RSD'] }
  const state = { companies: [company], defaultCompany: company, showPicker: false, loading: false }
  return { useCompanies: () => state }
})

jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: () => Promise.resolve({ date: '2026-11-05', eurRate: 117, usdRate: 110, source: 'test' }),
}))

jest.mock('../contexts/ProjectsContext', () => {
  const state = { projects: [], loading: false }
  return { useProjects: () => state }
})

// As PostgREST answers: the select's column list is honoured, `.range()` is
// honoured, and a read without one stops at 1000 rows and says nothing — so a
// page that reads the movements unpaged loses the newest of them here exactly
// as it would live. Every read is recorded, so the test can see what was asked.
jest.mock('../supabase', () => {
  const CAP = 1000
  const columnsOf = (cols: string): string[] | null =>
    cols.includes('(') ? null : cols.split(',').map(c => c.trim()).filter(Boolean)
  const make = (table: string) => {
    const tests: ((r: any) => boolean)[] = []
    const asked: any = { table, columns: null as string[] | null, in: {} as Record<string, any[]>, ranged: false }
    ;(global as any).__reads.push(asked)
    const rows = () => {
      const kept = ((global as any).__db[table] || []).filter((r: any) => tests.every(t => t(r)))
      const cols = asked.columns as string[] | null
      if (!cols) return kept
      return kept.map((r: any) => Object.fromEntries(cols.map(c => [c, r[c]])))
    }
    const answer = (lo = 0, hi = CAP - 1) => {
      const failure = (global as any).__fail[table]
      if (failure) return { data: null, count: null, error: { message: failure } }
      const all = rows()
      return { data: all.slice(lo, Math.min(hi + 1, lo + CAP)), count: all.length, error: null }
    }
    const chain: any = {
      select: (cols?: string) => { asked.columns = cols ? columnsOf(cols) : null; return chain },
      eq: (c: string, v: any) => { tests.push(r => r[c] === v); return chain },
      in: (c: string, v: any[]) => { asked.in[c] = v; tests.push(r => v.includes(r[c])); return chain },
      gte: (c: string, v: any) => { tests.push(r => r[c] >= v); return chain },
      lte: (c: string, v: any) => { tests.push(r => r[c] <= v); return chain },
      not: () => chain,
      order: () => chain,
      limit: () => chain,
      range: (lo: number, hi: number) => { asked.ranged = true; return Promise.resolve(answer(lo, hi)) },
      then: (res: any, rej: any) => Promise.resolve(answer()).then(res, rej),
    }
    return chain
  }
  return { supabase: { from: (table: string) => make(table), rpc: () => Promise.resolve({ data: null, error: null }) } }
})

const rsd = (n: number) => fmtMoney(n, 'RSD', 0)

/** A revolving line. Its `principal_amount` is the trigger's mirror: TODAY's net of its movements. */
const line = (o: Record<string, any> = {}) => ({
  id: 'r1', company_id: 'comp-1', name: 'Revolving Primer', kind: 'revolving', currency: 'RSD',
  principal_amount: 400000, disbursement_date: '2026-03-10', maturity_date: '2027-03-10',
  rate_margin: 3, status: 'active', day_count: 365, ...o,
})

const annuity = {
  id: 'k1', company_id: 'comp-1', name: 'Kredit Primer', kind: 'annuity', currency: 'RSD',
  principal_amount: 1000000, disbursement_date: '2026-02-01', maturity_date: null,
  rate_margin: null, status: 'active', day_count: 365,
}

/** Drawn in March, drawn again in May, part repaid in July: 400.000 owed today. */
const MOVED = [
  { id: 'm1', credit_id: 'r1', moved_on: '2026-03-10', kind: 'draw', amount: '600000.00' },
  { id: 'm2', credit_id: 'r1', moved_on: '2026-05-20', kind: 'draw', amount: '200000.00' },
  { id: 'm3', credit_id: 'r1', moved_on: '2026-07-15', kind: 'repay', amount: '400000.00' },
  // Another line's movement, which must move nothing on this one.
  { id: 'm4', credit_id: 'r9', moved_on: '2026-04-01', kind: 'draw', amount: '999999.00' },
]

beforeEach(() => {
  ;(global as any).__fail = {}
  ;(global as any).__reads = []
  ;(global as any).__db = {
    v_pl_entries: [],
    system_categories: [],
    v_invoice_status: [],
    passthrough: [],
    transactions: [],
    credits: [line()],
    credit_installments: [],
    credit_rate_resets: [{ credit_id: 'r1', effective_from: '2025-12-01', reference_rate: '3' }],
    credit_movements: MOVED,
  }
})

const show = async () => {
  render(<Dashboard />)
  await waitFor(() => expect(screen.getByText('Ukupni prihodi')).toBeInTheDocument())
  await waitFor(() => expect(screen.queryAllByText('—').length).toBe(0))
}

const card = () => screen.getByText('Krediti u periodu').parentElement as HTMLElement
const cardSays = (text: string) => waitFor(() => expect(card()).toHaveTextContent(text))
const section = () => screen.getByText('Zaduženost').parentElement!.parentElement!.parentElement as HTMLElement
const balanceOf = (month: string) => screen.getByLabelText(`${month}: dug na kraju meseca`, { exact: false })

describe('a revolving line that moved, on the home page', () => {
  it('draws its balance from the movements, stepping up on a draw and down on a repayment', async () => {
    await show()
    await waitFor(() => expect(balanceOf('mar ’26')).toBeInTheDocument())
    expect(screen.getByLabelText(`feb ’26: dug na kraju meseca ${rsd(0)}`)).toBeInTheDocument()
    expect(screen.getByLabelText(`mar ’26: dug na kraju meseca ${rsd(600000)}`)).toBeInTheDocument()
    expect(screen.getByLabelText(`apr ’26: dug na kraju meseca ${rsd(600000)}`)).toBeInTheDocument()
    expect(screen.getByLabelText(`maj ’26: dug na kraju meseca ${rsd(800000)}`)).toBeInTheDocument()
    expect(screen.getByLabelText(`jun ’26: dug na kraju meseca ${rsd(800000)}`)).toBeInTheDocument()
    expect(screen.getByLabelText(`jul ’26: dug na kraju meseca ${rsd(400000)}`)).toBeInTheDocument()
    expect(screen.getByLabelText(`nov ’26: dug na kraju meseca ${rsd(400000)}`)).toBeInTheDocument()
  })

  it('draws each draw in the month it was made', async () => {
    await show()
    await waitFor(() => expect(screen.getByLabelText(/^mar ’26: povučeno/)).toBeInTheDocument())
    expect(screen.getByLabelText(/^mar ’26: povučeno/).getAttribute('aria-label'))
      .toContain(`povučeno ${rsd(600000)}`)
    expect(screen.getByLabelText(/^maj ’26: povučeno/).getAttribute('aria-label'))
      .toContain(`povučeno ${rsd(200000)}`)
    expect(screen.getByLabelText(/^jul ’26: povučeno/).getAttribute('aria-label'))
      .toContain(`povučeno ${rsd(0)}`)
  })

  it('puts what was drawn, what was repaid and what is owed on the card, and they agree', async () => {
    await show()
    await cardSays(rsd(400000))
    await cardSays(`Povučeno: ${rsd(800000)}`)
    await cardSays(`Otplaćena glavnica (iz kreditne evidencije): ${rsd(400000)}`)
  })

  it('asks for the movements of the revolving lines only, with the columns the balance needs, paged', async () => {
    ;(global as any).__db.credits = [line(), annuity]
    await show()
    await waitFor(() => expect(balanceOf('jul ’26')).toBeInTheDocument())
    const reads = ((global as any).__reads as any[]).filter(r => r.table === 'credit_movements')
    expect(reads.length).toBeGreaterThan(0)
    for (const r of reads) {
      expect(r.in.credit_id).toEqual(['r1'])
      expect(r.columns).toEqual(expect.arrayContaining(['credit_id', 'moved_on', 'kind', 'amount']))
      expect(r.ranged).toBe(true)
    }
  })

  it('does not ask for movements when there is no revolving line', async () => {
    ;(global as any).__db.credits = [annuity]
    await show()
    await cardSays(`Povučeno: ${rsd(1000000)}`)
    expect(((global as any).__reads as any[]).some(r => r.table === 'credit_movements')).toBe(false)
  })

  it('reads past the first thousand movements', async () => {
    // 1.199 draws of 1.000 in March, then one repayment of all of it in June:
    // the line owes nothing today, and its column says 0. An unpaged read
    // stops at 1.000 rows — the oldest, ascending by date — so it would draw
    // 1.000.000 in March and never see the repayment, with nothing to say so.
    ;(global as any).__db.credits = [line({ principal_amount: 0 })]
    ;(global as any).__db.credit_movements = [
      ...Array.from({ length: 1199 }, (_, i) => ({
        id: `m${String(i).padStart(4, '0')}`, credit_id: 'r1', moved_on: '2026-03-10', kind: 'draw', amount: '1000.00',
      })),
      { id: 'm9999', credit_id: 'r1', moved_on: '2026-06-01', kind: 'repay', amount: '1199000.00' },
    ]
    await show()
    await waitFor(() => expect(screen.getByLabelText(`mar ’26: dug na kraju meseca ${rsd(1199000)}`)).toBeInTheDocument())
    expect(screen.getByLabelText(`jun ’26: dug na kraju meseca ${rsd(0)}`)).toBeInTheDocument()
    await cardSays(`Povučeno: ${rsd(1199000)}`)
    await cardSays(`Otplaćena glavnica (iz kreditne evidencije): ${rsd(1199000)}`)
  })

  it('says the book could not be read when the movements cannot be, instead of drawing the column', async () => {
    ;(global as any).__fail.credit_movements = 'istek vremena'
    await show()
    await waitFor(() => expect(section()).toHaveTextContent('Krediti nisu učitani: istek vremena'))
    expect(screen.queryByLabelText(/dug na kraju meseca/)).toBeNull()
    await cardSays('Krediti nisu učitani: istek vremena')
    expect(card()).not.toHaveTextContent(rsd(400000))
  })

  it('no longer says a line with no maturity is carried in every month', async () => {
    ;(global as any).__db.credits = [line({ maturity_date: null })]
    await show()
    await waitFor(() => expect(section()).toHaveTextContent(
      'Revolving Primer nema datum dospeća, pa dug ne pada sam od sebe, nego samo kad se zabeleži povraćaj glavnice; kamata nije u grafikonu.'))
    expect(section()).not.toHaveTextContent('vodi kao dug u svakom mesecu')
    expect(screen.getByLabelText(`jul ’26: dug na kraju meseca ${rsd(400000)}`)).toBeInTheDocument()
  })

  it('carries a line with no draw date back to the start of the period, and says the start is assumed', async () => {
    ;(global as any).__db.credits = [line({ disbursement_date: null })]
    await show()
    await waitFor(() => expect(section()).toHaveTextContent(
      'Revolving Primer nema datum povlačenja, pa se početno stanje vodi od početka perioda'))
    expect(screen.getByLabelText(`jan ’26: dug na kraju meseca ${rsd(600000)}`)).toBeInTheDocument()
    expect(screen.getByLabelText(`maj ’26: dug na kraju meseca ${rsd(800000)}`)).toBeInTheDocument()
    await cardSays(`Povučeno: ${rsd(200000)}`)
  })

  it('a line given only its opening draw draws what it drew before the movements existed', async () => {
    // The seed: one draw of the principal on the disbursement date.
    ;(global as any).__db.credits = [line({ principal_amount: 600000 })]
    ;(global as any).__db.credit_movements = [MOVED[0]]
    await show()
    await waitFor(() => expect(screen.getByLabelText(`feb ’26: dug na kraju meseca ${rsd(0)}`)).toBeInTheDocument())
    for (const m of ['mar', 'apr', 'maj', 'jun', 'jul', 'avg', 'sep', 'okt', 'nov']) {
      expect(screen.getByLabelText(`${m} ’26: dug na kraju meseca ${rsd(600000)}`)).toBeInTheDocument()
    }
    await cardSays(`Povučeno: ${rsd(600000)}`)
    await cardSays(`Otplaćena glavnica (iz kreditne evidencije): ${rsd(0)}`)
  })
})
