import { loadBudgetTree, type QueryClient } from './budgetTree'
import { testSystemCategoryRows } from './systemCategories.fixture'

/**
 * ─── The two branches are the same money, so they total the same ───────────
 *
 * The Sektor branch and the P&L branch are the same three classification
 * levels read in two orders. No arrangement of the levels may create or
 * destroy money, so for every month the two branches must total to the cent.
 * And a figure the owner typed reads back exactly as typed on the sector he
 * typed it on, whatever the benchmark month does afterwards.
 *
 * They did not total the same whenever a typed figure carried a recorded base
 * (`seed_rsd`) and landed, in the OTHER branch, on a node whose own seed
 * differs from the one it was typed against. Two shapes:
 *
 * 1. A sector that spans several P&L lines records its entry with the P&L
 *    columns null, because no single P&L line is its line. In the P&L branch
 *    that entry lands on a `Nedodeljeno` node seeded 0, and the whole
 *    recorded base was counted a second time on top of the seeds that
 *    already sit on the sector's real P&L lines.
 * 2. One P&L line under two sectors is two nodes in the Sektor branch and ONE
 *    in the P&L branch, so two entries pinned to two different bases met on
 *    one node and only one base survived.
 *
 * The fix of 2026-12-10 measures every entry once,
 * against the sector it was typed on, and turns it into one amount that both
 * branches add (`homeLedger`). Budget figures are typed in the Sektor view
 * only, the owner's ruling of the same day, so every entry is homed there.
 *
 * Every equality below is paired with an ABSOLUTE check on the node the
 * figure was typed on: two branches that both double-count agree with each
 * other perfectly. Names and amounts are invented.
 */

// No network: the credit schedule's rate is not what is under test, and an
// RSD credit needs none.
jest.mock('./bookAmounts', () => ({
  ...jest.requireActual('./bookAmounts'),
  getBookRates: () => Promise.reject(new Error('offline')),
}))

const CO = 'co-1'
const BENCH = '2026-09'
const OPEN = '2026-10'
const MONTHS = [OPEN]

type Filter = { op: string; col: string; val: any }

/** Enough of PostgREST: the filters these queries send, and every row at once. */
function fakeClient(tables: Record<string, any[]>): QueryClient {
  return {
    from(table: string) {
      const filters: Filter[] = []
      const run = () => Promise.resolve({
        data: (tables[table] || []).filter(r => filters.every(f => {
          const v = r[f.col]
          if (f.op === 'eq') return v === f.val
          if (f.op === 'is') return f.val === null ? v === null || v === undefined : v === f.val
          if (f.op === 'in') return (f.val as any[]).includes(v)
          if (f.op === 'gte') return v != null && String(v) >= String(f.val)
          if (f.op === 'lte') return v != null && String(v) <= String(f.val)
          return true
        })),
        error: null,
      })
      const b: any = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') return (res: any, rej: any) => run().then(res, rej)
          if (['eq', 'is', 'in', 'gte', 'lte'].includes(prop)) {
            return (col: string, val: any) => { filters.push({ op: prop, col, val }); return b }
          }
          return () => b
        },
      })
      return b
    },
  }
}

const actual = (
  id: string, rsd: number, plc: string, pls: string, dept: string,
  over: Record<string, any> = {},
) => ({
  id, company_id: CO, amount_rsd: rsd, amount_eur: null,
  pl_category: plc, pl_subcategory: pls, department: dept,
  pl_date: `${BENCH}-15`, source: 'transaction', tx_type: 'expense',
  cf_type: 'recurring', cf_frequency: 'monthly', project_id: null,
  ...over,
})

/**
 * The benchmark month.
 * - Engineering spends on three P&L lines of its own and on a shared one.
 * - Sales and Design spend on the shared line only.
 * - Admin spends on one line of its own.
 */
const ACTUALS = [
  actual('a1', 1000, 'Staff', 'Net pay', 'Engineering'),
  actual('a2', 150, 'Staff', 'Payroll tax', 'Engineering'),
  actual('a3', 250, 'Staff', 'Contributions', 'Engineering'),
  actual('a4', 80, 'General', 'Fees', 'Admin'),
  actual('a5', 100, 'Services', 'Subscriptions', 'Engineering'),
  actual('a6', 60, 'Services', 'Subscriptions', 'Sales'),
  actual('a7', 40, 'Services', 'Subscriptions', 'Design'),
]

/**
 * A strictly increasing, fixed-width `created_at`, one second apart, after the
 * cut-over (`SUBSECTOR_CUTOVER`) so a base of 0 is a base. The replay order is
 * `created_at`, so a counter that wrapped would replay a later entry first.
 */
let seq = 0
const nextStamp = () => new Date(Date.UTC(2026, 10, 20) + (++seq) * 1000).toISOString()

/** A figure typed on a sector, as `BudgetChangeDialog` stores it. */
const typed = (o: {
  plc?: string | null; pls?: string | null; dept: string | null
  seed: number | null; delta: number
  level?: string; project?: string | null
  seedEur?: number | null; deltaEur?: number | null
  month?: string
}) => {
  const stamp = nextStamp()
  return {
    id: `adj${String(seq).padStart(4, '0')}`, company_id: null,
    budget_month: `${o.month || OPEN}-01`, level: o.level || 'department',
    pl_category: o.plc ?? null, pl_subcategory: o.pls ?? null, department: o.dept,
    project_id: o.project ?? null,
    kind: 'adjust', amount_rsd: o.delta, amount_eur: o.deltaEur ?? null,
    reason: 'typed', created_at: stamp, seed_rsd: o.seed, seed_eur: o.seedEur ?? null,
  }
}

interface LoadOptions {
  actuals?: any[]
  installments?: any[]
  project?: string
}

const load = (
  branch: 'department' | 'pl', adjustments: any[],
  { actuals = ACTUALS, installments = [], project }: LoadOptions = {},
) => loadBudgetTree(fakeClient({
  v_pl_entries: actuals,
  budget_adjustments: adjustments,
  credit_installments: installments,
  system_categories: testSystemCategoryRows(CO),
}), {
  monthKeys: MONTHS, benchmark: BENCH, companyIds: [CO], companyId: '', branch, project,
})

type Tree = Awaited<ReturnType<typeof loadBudgetTree>>
type Rolled = Tree['rolledRsd']

const cents = (n: number) => Math.round(n * 100) / 100

/** What a branch totals in one month: every root, as the table's footer adds them. */
const total = (rolled: Rolled, mk = OPEN) =>
  cents(Object.values(rolled[mk]).filter(n => !n.parent).reduce((t, n) => t + n.budget, 0))

/** What one node reads, to the cent. */
const reads = (rolled: Rolled, key: string, mk = OPEN) => {
  const node = rolled[mk][key]
  if (!node) throw new Error(`no node ${key} in ${mk}`)
  return cents(node.budget)
}

/** Both branches. */
const bothBranches = async (adjustments: any[], opts: LoadOptions = {}) => ({
  dept: await load('department', adjustments, opts),
  pl: await load('pl', adjustments, opts),
})

const sameTotals = (dept: Tree, pl: Tree, mk = OPEN) => {
  expect(total(pl.rolledRsd, mk)).toBe(total(dept.rolledRsd, mk))
  if (dept.rolledEur && pl.rolledEur) expect(total(pl.rolledEur, mk)).toBe(total(dept.rolledEur, mk))
}

// ─── The two shapes ──────────────────────────────────────────────────────────

/** Shape 1: Engineering, seeded 1500 over four P&L lines, typed up by 100. */
const ENGINEERING = (seed = 1500) => typed({ dept: 'Engineering', seed, delta: 100 })
/** Shape 1 again, on a sector whose one P&L line was not recorded. */
const ADMIN = () => typed({ dept: 'Admin', seed: 80, delta: -30 })
/** Shape 2: the shared line, typed on each of two sectors that agree on it. */
const SALES = () => typed({ plc: 'Services', pls: 'Subscriptions', dept: 'Sales', seed: 60, delta: 30 })
const DESIGN = () => typed({ plc: 'Services', pls: 'Subscriptions', dept: 'Design', seed: 40, delta: 20 })

describe('the Sektor and P&L branches total the same, and the Sektor view reads as typed', () => {
  it('a sector spanning several P&L lines is not counted twice in the P&L branch', async () => {
    const { dept, pl } = await bothBranches([ENGINEERING()])
    sameTotals(dept, pl)
    expect(reads(dept.rolledRsd, 'department:Engineering')).toBe(1600)
    // The +100 and nothing else on the P&L line nobody's seed sits on. The
    // replay this replaces put the whole recorded base there too: 1600.
    expect(reads(pl.rolledRsd, 'pl:Nedodeljeno')).toBe(100)
  })

  it('an entry with no P&L columns at all is not counted twice either', async () => {
    const { dept, pl } = await bothBranches([ADMIN()])
    sameTotals(dept, pl)
    expect(reads(dept.rolledRsd, 'department:Admin')).toBe(50)
  })

  it('one P&L line pinned under two sectors keeps both pins in the P&L branch', async () => {
    const { dept, pl } = await bothBranches([SALES(), DESIGN()])
    sameTotals(dept, pl)
    expect(reads(dept.rolledRsd, 'department:Sales')).toBe(90)
    expect(reads(dept.rolledRsd, 'department:Design')).toBe(60)
    // Engineering's 100 untouched, plus both typed figures on the merged line.
    expect(reads(pl.rolledRsd, 'pl:Services|Subscriptions')).toBe(250)
  })

  it('holds with every shape at once', async () => {
    const { dept, pl } = await bothBranches([ENGINEERING(), ADMIN(), SALES(), DESIGN()])
    sameTotals(dept, pl)
    expect(reads(dept.rolledRsd, 'department:Engineering')).toBe(1600)
    expect(reads(dept.rolledRsd, 'department:Admin')).toBe(50)
    expect(reads(dept.rolledRsd, 'department:Sales')).toBe(90)
    expect(reads(dept.rolledRsd, 'department:Design')).toBe(60)
  })

  it('holds after the benchmark moved under a pinned figure, which still reads as typed', async () => {
    // Typed when Engineering was seeded 1500; the benchmark has since risen
    // by 600. The month follows the benchmark; the typed figure must not.
    const risen = ACTUALS.map(a => (a.id === 'a1' ? { ...a, amount_rsd: 1600 } : a))
    const { dept, pl } = await bothBranches([ENGINEERING(1500)], { actuals: risen })
    sameTotals(dept, pl)
    expect(reads(dept.rolledRsd, 'department:Engineering')).toBe(1600)
  })

  it('counts the credit schedule in the base a sector is measured against', async () => {
    // The schedule is merged into the seeds, so the sector the credit legs
    // post to is seeded 1000 by it, and that is the base a figure typed there
    // recorded.
    const instalment = {
      id: 'i1', installment_no: 1, due_date: `${OPEN}-15`, principal_amount: 900,
      interest_amount: 100, status: 'due', credits: { name: 'Loan A', company_id: CO, currency: 'RSD' },
    }
    const entry = typed({ plc: 'Krediti', dept: 'Krediti', seed: 1000, delta: 200 })
    const { dept, pl } = await bothBranches([entry], { installments: [instalment] })
    expect(reads(dept.rolledRsd, 'department:Krediti')).toBe(1200)
    expect(reads(pl.rolledRsd, 'pl:Krediti')).toBe(1200)
    sameTotals(dept, pl)
  })
})

// ─── The reviews' findings, each with its own inputs ─────────────────────────

describe('C1: a figure typed on the Nedodeljeno sector', () => {
  it('reads as typed there, and adds the same to the P&L line it lands on', async () => {
    const acts = [
      actual('a1', 50, 'Services', 'Subs', ''),
      actual('a2', 100, 'Services', 'Subs', 'Engineering'),
    ]
    const entry = typed({ plc: 'Services', pls: 'Subs', dept: null, seed: 50, delta: 20 })
    const { dept, pl } = await bothBranches([entry], { actuals: acts })
    expect(reads(dept.rolledRsd, 'department:Nedodeljeno')).toBe(70)
    expect(reads(pl.rolledRsd, 'pl:Services|Subs')).toBe(170)
    expect(total(dept.rolledRsd)).toBe(170)
    sameTotals(dept, pl)
  })
})

describe('C2: a fully unclassified line', () => {
  it('reads 600, not the seed twice', async () => {
    const acts = [actual('a1', 500, '', '', '')]
    const entry = typed({ dept: null, seed: 500, delta: 100 })
    const { dept, pl } = await bothBranches([entry], { actuals: acts })
    expect(reads(dept.rolledRsd, 'department:Nedodeljeno')).toBe(600)
    expect(reads(pl.rolledRsd, 'pl:Nedodeljeno')).toBe(600)
    sameTotals(dept, pl)
  })
})

describe('I1: a seed key that arrives under a typed sector after it was typed', () => {
  it('does not lift the typed figure', async () => {
    // Typed while the sector held only its Net pay line, seed 1000, to 1100.
    const entry = typed({ plc: 'Staff', pls: 'Net pay', dept: 'Eng', seed: 1000, delta: 100 })
    const before = [actual('a1', 1000, 'Staff', 'Net pay', 'Eng')]
    const after = [...before, actual('a2', 200, 'Staff', 'Bonus', 'Eng')]
    const d0 = await load('department', [entry], { actuals: before })
    expect(reads(d0.rolledRsd, 'department:Eng')).toBe(1100)

    const { dept, pl } = await bothBranches([entry], { actuals: after })
    expect(reads(dept.rolledRsd, 'department:Eng')).toBe(1100)
    sameTotals(dept, pl)
  })
})

describe('I4: a re-type records the base the cell is replayed on', () => {
  const NODE = 'department:Eng'
  const net = (v: number) => actual('a1', v, 'Staff', 'Net pay', 'Eng')

  it('re-typing after the seed moved reads the figure typed, not the figure plus the drift', async () => {
    // Typed 1100 on a seed of 1000. The benchmark moves the seed to 1200.
    const first = typed({ plc: 'Staff', pls: 'Net pay', dept: 'Eng', seed: 1000, delta: 100 })
    const moved = await load('department', [first], { actuals: [net(1200)] })
    const current = reads(moved.rolledRsd, NODE)
    expect(current).toBe(1100)
    // What the page records: the base this cell is replayed on, not the live
    // seed under it.
    const base = moved.replayBase.RSD[NODE]?.[OPEN]?.['']
    expect(base).toBe(1000)
    expect(moved.rolledRsd[OPEN][NODE].seed).toBe(1200)

    // The owner re-types it to 1500.
    const second = typed({ plc: 'Staff', pls: 'Net pay', dept: 'Eng', seed: base!, delta: 1500 - current })
    const after = await load('department', [first, second], { actuals: [net(1200)] })
    expect(reads(after.rolledRsd, NODE)).toBe(1500)
  })

  it('a re-type that stored different columns re-anchors the sector, and it holds when the seed moves again', async () => {
    // The first figure was typed while the sector held only Net pay; a Bonus
    // line arrived; the re-type stores `pl_subcategory` null because the keys
    // now disagree.
    const bonus = actual('a2', 200, 'Staff', 'Bonus', 'Eng')
    const e1 = typed({ plc: 'Staff', pls: 'Net pay', dept: 'Eng', seed: 1000, delta: 100 })
    const mid = await load('department', [e1], { actuals: [net(1000), bonus] })
    const current = reads(mid.rolledRsd, NODE)
    expect(current).toBe(1100)
    const base = mid.replayBase.RSD[NODE]?.[OPEN]?.['']
    expect(base).toBe(1000)

    const e2 = typed({ plc: 'Staff', pls: null, dept: 'Eng', seed: base!, delta: 1500 - current })
    const t0 = await load('department', [e1, e2], { actuals: [net(1000), bonus] })
    expect(reads(t0.rolledRsd, NODE)).toBe(1500)

    const { dept, pl } = await bothBranches([e1, e2], { actuals: [net(1300), bonus] })
    expect(reads(dept.rolledRsd, NODE)).toBe(1500)
    sameTotals(dept, pl)
  })

  it('a sector nothing was typed on offers no recorded base, so its own seed is the base', async () => {
    const tree = await load('department', [], { actuals: [net(1200)] })
    expect(tree.replayBase.RSD[NODE]).toBeUndefined()
  })
})

describe('review-v2 C1: the same money re-typed in the Sektor view', () => {
  // Typed 1100 on the sector, then 1500 on the same money. With figures typed
  // in the Sektor view only, the second figure is a re-type of the same
  // sector, and it holds.
  const NODE = 'department:Eng'
  const PL_LEAF = 'pl:Staff|Net pay'
  const net = (v: number) => actual('a1', v, 'Staff', 'Net pay', 'Eng')
  const cls = { plc: 'Staff', pls: 'Net pay', dept: 'Eng' }

  /** What the page records: `seedOfProject`'s base, and the delta against the cell. */
  const retype = (tree: Tree, target: number) => typed({
    ...cls,
    seed: tree.replayBase.RSD[NODE]?.[OPEN]?.[''] ?? tree.seedByNodeProject.RSD[NODE][OPEN][''],
    delta: cents(target - reads(tree.rolledRsd, NODE)),
  })

  it('typed 1100, re-typed 1500: it reads 1500 after the benchmark rolls over, in both views', async () => {
    const first = typed({ ...cls, seed: 1000, delta: 100 })
    const t1 = await load('department', [first], { actuals: [net(1000)] })
    expect(reads(t1.rolledRsd, NODE)).toBe(1100)

    const second = retype(t1, 1500)
    expect(second.seed_rsd).toBe(1000)
    const t2 = await load('department', [first, second], { actuals: [net(1000)] })
    expect(reads(t2.rolledRsd, NODE)).toBe(1500)

    // The benchmark rolls over and the line's seed becomes 1200.
    const { dept, pl } = await bothBranches([first, second], { actuals: [net(1200)] })
    expect(reads(dept.rolledRsd, NODE)).toBe(1500)
    expect(reads(pl.rolledRsd, PL_LEAF)).toBe(1500)
    sameTotals(dept, pl)
    // One group, pinned: nothing for the drift warning to report.
    expect(dept.homeGroups[OPEN]).toEqual([{ loose: false, typedInPl: false }])
  })

  it('offers a re-type base on Sektor nodes only, whichever view the tree is', async () => {
    const first = typed({ ...cls, seed: 1000, delta: 100 })
    const { dept, pl } = await bothBranches([first], { actuals: [net(1000)] })
    expect(dept.replayBase.RSD[NODE]?.[OPEN]?.['']).toBe(1000)
    expect(pl.replayBase.RSD[PL_LEAF]).toBeUndefined()
    for (const tree of [dept, pl]) {
      expect(Object.keys(tree.replayBase.RSD).every(k => k.startsWith('department:'))).toBe(true)
    }
  })
})

describe('M1: the drift warning counts groups, not nodes', () => {
  it('a merged P&L line holding a pinned group and an unpinned one counts one loose group, in either branch', async () => {
    const legacyDesign = typed({
      plc: 'Services', pls: 'Subscriptions', dept: 'Design', seed: null, delta: 20,
    })
    const { dept, pl } = await bothBranches([legacyDesign, SALES()])
    for (const tree of [dept, pl]) {
      const groups = tree.homeGroups[OPEN] || []
      expect(groups).toHaveLength(2)
      expect(groups.filter(g => g.loose)).toHaveLength(1)
    }
  })
})

// ─── Projects and EUR, which the shapes above do not exercise ─────────────────

describe('projects: each project is measured on its own seed on the sector', () => {
  const NODE = 'department:Admin'
  const acts = (site: number) => [
    actual('o1', 1000, 'Opex', 'Office', 'Admin'),
    actual('s1', site, 'Opex', 'Office', 'Admin', { project_id: 'p1' }),
    actual('s2', 300, 'Opex', 'Rent', 'Admin', { project_id: 'p1' }),
  ]

  it('a pin on one project neither swallows nor moves the other, and the branches agree', async () => {
    // Overhead typed 1500 on 1000; the site typed 900 on its 700 (400 + 300).
    const overhead = typed({ plc: 'Opex', pls: 'Office', dept: 'Admin', seed: 1000, delta: 500 })
    const site = typed({ plc: 'Opex', dept: 'Admin', project: 'p1', seed: 700, delta: 200 })
    const t0 = await load('department', [overhead, site], { actuals: acts(400) })
    expect(reads(t0.rolledRsd, NODE)).toBe(1500 + 900)
    expect(t0.replayBase.RSD[NODE][OPEN]).toEqual({ '': 1000, p1: 700 })

    // The site's spend moves; both figures hold, and the branches agree.
    const { dept, pl } = await bothBranches([overhead, site], { actuals: acts(650) })
    expect(reads(dept.rolledRsd, NODE)).toBe(1500 + 900)
    sameTotals(dept, pl)
    expect((dept.homeGroups[OPEN] || []).map(g => g.loose)).toEqual([false, false])
  })

  it('narrowed to one project, the sector reads that project\'s figure as typed', async () => {
    const site = typed({ plc: 'Opex', dept: 'Admin', project: 'p1', seed: 700, delta: 200 })
    const { dept, pl } = await bothBranches([site], { actuals: acts(650), project: 'p1' })
    expect(reads(dept.rolledRsd, NODE)).toBe(900)
    sameTotals(dept, pl)
  })
})

describe('EUR: each currency is measured on its own recorded base', () => {
  it('reads as typed in EUR after the benchmark moved, and the EUR branches agree', async () => {
    const eur = (rsd: number) => [
      actual('a1', rsd, 'Staff', 'Net pay', 'Eng', { amount_eur: rsd / 100 }),
      actual('a2', 500, 'Staff', 'Payroll tax', 'Eng', { amount_eur: 5 }),
    ]
    // Typed when Eng was 1500 RSD / 15 EUR: +100 RSD, +1 EUR.
    const entry = typed({ dept: 'Eng', seed: 1500, delta: 100, seedEur: 15, deltaEur: 1 })
    const { dept, pl } = await bothBranches([entry], { actuals: eur(1300) })
    expect(dept.rolledEur).not.toBeNull()
    expect(reads(dept.rolledRsd, 'department:Eng')).toBe(1600)
    expect(reads(dept.rolledEur!, 'department:Eng')).toBe(16)
    sameTotals(dept, pl)
  })
})

describe('a figure typed in the P&L view, before that view stopped recording', () => {
  // Its recorded base is the seed of the P&L line it was typed on. Measured
  // against the sector it is homed on now, that base would replace the
  // sector's own seed with the P&L line's: `Nedodeljeno` reading 500 here
  // where its seed is 200, and the P&L line moved by the difference between
  // two unrelated seeds. So the base is set aside, the amount counts, and the
  // warning says the figure moves until it is typed again in the Sektor view.
  const acts = [
    actual('a1', 200, 'Opex', 'Events', ''),
    actual('a2', 300, 'Opex', 'Events', 'Sales'),
    actual('a3', 50, 'Opex', 'Travel', ''),
  ]
  const fromPl = typed({ plc: 'Opex', pls: 'Events', dept: null, level: 'pl_subcategory', seed: 0, delta: 900 })

  it('adds its amount and nothing else, in both branches, and the branches agree', async () => {
    const { dept, pl } = await bothBranches([fromPl], { actuals: acts })
    expect(reads(dept.rolledRsd, 'department:Nedodeljeno')).toBe(250 + 900)
    expect(reads(pl.rolledRsd, 'pl:Opex|Events')).toBe(500 + 900)
    sameTotals(dept, pl)
  })

  it('is counted as moving, as typed in the P&L view, and offers no base to re-type on', async () => {
    const { dept, pl } = await bothBranches([fromPl], { actuals: acts })
    for (const tree of [dept, pl]) {
      expect(tree.homeGroups[OPEN]).toEqual([{ loose: true, typedInPl: true }])
      expect(tree.replayBase.RSD).toEqual({})
    }
  })

  it('typed again in the Sektor view, the sector holds, and the group stops moving', async () => {
    const t0 = await load('department', [fromPl], { actuals: acts })
    const node = 'department:Nedodeljeno'
    const again = typed({
      plc: 'Opex', dept: null, seed: t0.seedByNodeProject.RSD[node][OPEN][''],
      delta: cents(1000 - reads(t0.rolledRsd, node)),
    })
    const moved = acts.map(a => (a.id === 'a3' ? { ...a, amount_rsd: 120 } : a))
    const { dept, pl } = await bothBranches([fromPl, again], { actuals: moved })
    expect(reads(dept.rolledRsd, node)).toBe(1000)
    expect(dept.homeGroups[OPEN]).toEqual([{ loose: false, typedInPl: false }])
    sameTotals(dept, pl)
  })
})
