import { loadCashTimeline } from './loadCashTimeline'
import { loadBudgetTree } from './budgetTree'

jest.mock('./budgetTree', () => ({ loadBudgetTree: jest.fn() }))
const mockedBudget = loadBudgetTree as jest.MockedFunction<typeof loadBudgetTree>

// The stub of loadCashTimeline.test.ts, with `.or` made real for the one shape
// this loader sends on the invoice read: `col.eq.v` / `col.lte.v` clauses. Any
// other filter string (the transactions' cash-only one) stays a no-op. Every
// `.or` sent is recorded. Every firm and figure is invented.
const ors: { table: string; expr: string }[] = []
const stub = (tables: Record<string, any[]>) => ({
  from: (table: string) => {
    const tests: ((r: any) => boolean)[] = []
    const where = (col: string, keep: (v: any) => boolean) => {
      tests.push(r => r[col] === undefined || r[col] === null || keep(r[col]))
      return chain
    }
    const rows = () => (tables[table] || []).filter(r => tests.every(t => t(r)))
    const chain: any = {
      select: () => chain, order: () => chain,
      or: (expr: string) => {
        ors.push({ table, expr: String(expr) })
        const clauses = String(expr).split(',').map(c => c.match(/^(\w+)\.(eq|lte)\.(.*)$/))
        if (clauses.some(c => !c)) return chain
        tests.push(r => clauses.some(c => {
          const [, col, op, val] = c as RegExpMatchArray
          const got = r[col]
          if (got === undefined || got === null) return false
          return op === 'eq' ? String(got) === val : String(got) <= val
        }))
        return chain
      },
      eq: (c: string, v: any) => where(c, got => got === v),
      in: (c: string, v: any[]) => where(c, got => v.includes(got)),
      gte: (c: string, v: any) => where(c, got => String(got) >= String(v)),
      lte: (c: string, v: any) => where(c, got => String(got) <= String(v)),
      lt: (c: string, v: any) => where(c, got => String(got) < String(v)),
      is: () => chain, not: () => chain,
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      range: (lo: number, hi: number) =>
        Promise.resolve({ data: rows().slice(lo, hi + 1), error: null }),
      then: (res: any, rej: any) => Promise.resolve({ data: rows(), error: null }).then(res, rej),
    }
    return chain
  },
})

const run = (invoices: any[], currency: 'RSD' | 'EUR' = 'RSD') => loadCashTimeline(stub({
  transactions: [], credit_installments: [], v_invoice_status: invoices,
  projects: [], revenue_plan: [], rental_leases: [],
}) as any, {
  currentMonth: '2027-03', today: '2027-03-02', benchmark: '2027-02',
  companyIds: [], back: 1, forward: 5, currency,
})

// 120.000,00 RSD in twelve instalments of 10.000,00: #1 paid, #2 half paid.
const instalments = Array.from({ length: 12 }, (_, i) => {
  const seq = i + 1
  const open = seq === 1 ? 0 : seq === 2 ? 5000 : 10000
  return {
    seq, due_date: `2027-${String(seq).padStart(2, '0')}-15`,
    amount: 10000, amount_rsd: 10000, amount_eur: 85.47, owed: 10000, covered: 10000 - open,
    open, open_rsd: open, open_eur: Math.round(open / 117 * 100) / 100, status: 'upcoming',
  }
})

const planBill = {
  id: 'p1', partner_name: 'Hosting Primer doo', due_date: '2027-12-15',
  remaining_rsd: 105000, remaining_eur: 897.44, type: 'expense', calculated_status: 'partial',
  company_id: 'c1', has_plan: true, plan_count: 12, plan_instalments: instalments,
}

beforeEach(() => {
  ors.length = 0
  mockedBudget.mockReset()
  mockedBudget.mockResolvedValue({ rows: [], rolled: {}, currency: 'RSD', eurUnavailable: null } as any)
})

describe('an instalment plan on the cash timeline', () => {
  it('dates each unpaid instalment in its own month', async () => {
    const { dated } = await run([planBill])
    expect(dated['2027-03'].items).toEqual([
      { date: '2027-03-01', label: 'Hosting Primer doo 2/12', amount: 5000, kind: 'invoice' },
      { date: '2027-03-15', label: 'Hosting Primer doo 3/12', amount: 10000, kind: 'invoice' },
    ])
    expect(dated['2027-08'].items).toEqual([
      { date: '2027-08-15', label: 'Hosting Primer doo 8/12', amount: 10000, kind: 'invoice' },
    ])
    const all = Object.values(dated).flatMap(d => d.items)
    expect(all.some(i => i.amount === 105000)).toBe(false)
    expect(all).toHaveLength(7) // 2..8; 1 is paid, 9..12 are past the horizon
  })

  it('reads each instalment from the euro book on a euro line', async () => {
    mockedBudget.mockResolvedValue({ rows: [], rolled: {}, currency: 'EUR', eurUnavailable: null } as any)
    const { dated } = await run([planBill], 'EUR')
    expect(dated['2027-03'].items.map(i => i.amount)).toEqual([42.74, 85.47])
  })

  it('reads a plan whatever its bill\'s due date, and other bills only to the horizon', async () => {
    await run([planBill])
    expect(ors.find(o => o.table === 'v_invoice_status')?.expr).toBe('has_plan.eq.true,due_date.lte.2027-08-31')
  })

  it('still dates a bill without a plan on its own due date, and leaves out one past the horizon', async () => {
    const { dated } = await run([
      { id: 'a', partner_name: 'Kasni Primer doo', due_date: '2027-12-01', remaining_rsd: 30000,
        type: 'expense', calculated_status: 'unpaid', company_id: 'c1', has_plan: false },
      { id: 'b', partner_name: 'Uskoro Primer doo', due_date: '2027-05-10', remaining_rsd: 20000,
        type: 'expense', calculated_status: 'unpaid', company_id: 'c1', has_plan: false },
    ])
    const all = Object.values(dated).flatMap(d => d.items)
    expect(all).toEqual([{ date: '2027-05-10', label: 'Uskoro Primer doo', amount: 20000, kind: 'invoice' }])
  })
})
