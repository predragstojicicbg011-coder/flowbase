import { loadCashTimeline } from './loadCashTimeline'
import { loadBudgetTree } from './budgetTree'

// An open indexed bill on the cash timeline: FlowBase's port of Mintflow's
// loadCashTimeline.indexed.test.ts (plan 2026-12-12). It is dated at its
// value today, the remaining index amount at today's rate, and a plan's
// instalments at the same rate, in the page's currency at today's rate. A
// missing rate keeps the booked figure and the loader says so. Every firm and
// figure is invented.

jest.mock('./budgetTree', () => ({ loadBudgetTree: jest.fn() }))
const mockedBudget = loadBudgetTree as jest.MockedFunction<typeof loadBudgetTree>

jest.mock('./currencyService', () => ({
  ...jest.requireActual('./currencyService'),
  getRate: jest.fn(),
}))
const getRate = () => (jest.requireMock('./currencyService') as { getRate: jest.Mock }).getRate

/** NBS today, RSD per unit; a currency left out has no rate. */
const mockRates: Record<string, number> = {}

// The stub of loadCashTimeline.instalments.test.ts.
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

const bill = (over: Record<string, unknown> = {}) => ({
  id: 'x1', partner_name: 'Dobavljac Jedan', due_date: '2027-03-20', type: 'expense', calculated_status: 'unpaid',
  company_id: 'c1', has_plan: false, plan_count: null, plan_instalments: null, document_type: 'invoice',
  currency: 'RSD', amount: 117000, remaining_rsd: 117000, remaining_eur: 1000,
  index_currency: 'EUR', index_amount: 1000, remaining_index: 1000, ...over,
})

const plain = {
  id: 'p1', partner_name: 'Dobavljac Dva', due_date: '2027-03-25', type: 'expense', calculated_status: 'unpaid',
  company_id: 'c1', has_plan: false, document_type: 'invoice', currency: 'RSD', amount: 5000, remaining_rsd: 5000, remaining_eur: 42.74,
  index_currency: null, index_amount: null, remaining_index: null,
}

/** Three instalments of 39.000 RSD, from March. */
const plan = Array.from({ length: 3 }, (_, i) => ({
  seq: i + 1, due_date: `2027-0${i + 3}-15`, amount: 39000, amount_rsd: 39000, amount_eur: 333.33, owed: 39000, covered: 0,
  open: 39000, open_rsd: 39000, open_eur: 333.33, status: 'upcoming',
}))

beforeEach(() => {
  ors.length = 0
  mockedBudget.mockReset()
  mockedBudget.mockResolvedValue({ rows: [], rolled: {}, currency: 'RSD', eurUnavailable: null } as any)
  Object.keys(mockRates).forEach(k => delete mockRates[k])
  getRate().mockReset().mockImplementation(async (cur: string, date: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'test', isFallback: false }
    if (!(cur in mockRates)) throw new Error(`no ${cur}`)
    return { from: cur, to: 'RSD', rate: mockRates[cur], rsdRate: mockRates[cur], date, source: 'test', isFallback: false }
  })
})

const MISSING = 'Današnji kurs nije dostupan — prikazan je knjiženi iznos.'

describe('faktura vezana za valutu na novčanom toku', () => {
  it('datira se po vrednosti danas, a obična kao do sada', async () => {
    Object.assign(mockRates, { EUR: 118.25 })
    const loaded = await run([bill(), plain])
    // 1.000 EUR at 118,25 is 118.250 RSD.
    expect(loaded.dated['2027-03'].items).toEqual([
      { date: '2027-03-20', label: 'Dobavljac Jedan (vezano za EUR)', amount: 118250, kind: 'invoice' },
      { date: '2027-03-25', label: 'Dobavljac Dva', amount: 5000, kind: 'invoice' },
    ])
    expect(loaded.indexedNote).toBeNull()
    // Each currency once.
    expect(getRate().mock.calls.map(c => c[0])).toEqual(['EUR'])
  })

  it('u evrima: vrednost danas po današnjem kursu evra', async () => {
    Object.assign(mockRates, { EUR: 118.25 })
    const loaded = await run([bill()], 'EUR')
    expect(loaded.dated['2027-03'].items).toEqual([
      { date: '2027-03-20', label: 'Dobavljac Jedan (vezano za EUR)', amount: 1000, kind: 'invoice' },
    ])
  })

  it('bez današnjeg kursa zadržava knjiženi iznos i kaže to', async () => {
    const loaded = await run([bill()])
    expect(loaded.dated['2027-03'].items).toEqual([
      { date: '2027-03-20', label: 'Dobavljac Jedan (vezano za EUR)', amount: 117000, kind: 'invoice' },
    ])
    expect(loaded.indexedNote).toBe(MISSING)
  })

  it('svaku otvorenu ratu plana vezanog za valutu datira po vrednosti danas', async () => {
    Object.assign(mockRates, { EUR: 118.25 })
    const loaded = await run([bill({ has_plan: true, plan_count: 3, plan_instalments: plan, due_date: '2027-05-15' })])
    // 39.000 of 117.000 booked is a third of the index: 39.000 × 118.250 / 117.000 = 39.416,67 RSD.
    expect(loaded.dated['2027-03'].items).toEqual([
      { date: '2027-03-15', label: 'Dobavljac Jedan 1/3 (vezano za EUR)', amount: 39416.67, kind: 'invoice' },
    ])
    expect(loaded.dated['2027-05'].items[0].amount).toBe(39416.67)
  })

  it('ne pita kurs kada ništa otvoreno nije vezano za valutu', async () => {
    const loaded = await run([plain])
    expect(loaded.dated['2027-03'].items).toHaveLength(1)
    expect(loaded.indexedNote).toBeNull()
    expect(getRate()).not.toHaveBeenCalled()
  })
})

describe('izlazna faktura vezana za valutu na novčanom toku', () => {
  const receivable = (over: Record<string, unknown> = {}) => bill({
    id: 'r1', partner_name: 'Kupac Jedan', invoice_number: 'IZ-1', type: 'revenue', due_date: '2027-04-10', ...over,
  })

  it('očekuje se po vrednosti danas, sa oznakom', async () => {
    Object.assign(mockRates, { EUR: 118.25 })
    const loaded = await run([receivable(), bill()])
    expect(loaded.datedIn['2027-04'].items).toEqual([
      { date: '2027-04-10', label: 'Kupac Jedan · IZ-1 (vezano za EUR)', amount: 118250, kind: 'invoice' },
    ])
    expect(loaded.indexedNote).toBeNull()
    // Both sides priced with one question per currency.
    expect(getRate().mock.calls.map(c => c[0])).toEqual(['EUR'])
  })

  it('u evrima: vrednost danas po današnjem kursu evra', async () => {
    Object.assign(mockRates, { EUR: 118.25 })
    const loaded = await run([receivable()], 'EUR')
    expect(loaded.datedIn['2027-04'].items).toEqual([
      { date: '2027-04-10', label: 'Kupac Jedan · IZ-1 (vezano za EUR)', amount: 1000, kind: 'invoice' },
    ])
  })

  it('bez današnjeg kursa zadržava knjiženi iznos i kaže to', async () => {
    const loaded = await run([receivable()])
    expect(loaded.datedIn['2027-04'].items).toEqual([
      { date: '2027-04-10', label: 'Kupac Jedan · IZ-1 (vezano za EUR)', amount: 117000, kind: 'invoice' },
    ])
    expect(loaded.indexedNote).toBe(MISSING)
  })
})
