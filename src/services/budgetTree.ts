// ─── budgetTree ─────────────────────────────────────────────────────────────
//
// Assembling the budget: what it is seeded from, what has been recorded
// against it, what is already committed, and the tree all of that hangs on.
//
// This was four hundred lines inside the Budgeting page, which was fine while
// the page was the only thing that wanted it. The Simulation tab wants the
// same tree for one month on the P&L branch while the budget table is showing
// the department branch for twelve — and the choice was between forcing the
// page's own toggle, writing the queries a second time, or moving the
// assembly somewhere both can ask. This is the third.
//
// The body began as the page's own `run()`, moved line for line: the closure
// variables became parameters and `supabase` became a client that is handed
// in. One part has since been rewritten here, on purpose: what a typed figure
// adds is decided per entry by `homeLedger`, against the Sektor node it was
// typed on — every budget figure is typed in the Sektor branch — instead of
// replaying each node's ledger with `applyLedger` on that node's seed. The
// replay made the two branches total differently (2026-12-10).
// `seedFromEntries`, `rollUp` and `creditScheduleByMonth` are still
// `budgetForecast`'s and are called as they were.
//
// Taking the client as an argument is what makes it testable at all. The page
// passes the real one; a test passes something that answers like PostgREST.

import { fetchAllPages } from '../utils/fetchAllPages'
import { countOf, plural } from '../utils/plural'
import { PROJECT_FILTER_OVERHEAD } from './ledgerFilters'
import {
  makeClassKey, valueAt, placeEntry, seedForEntry, projectOfKey, type ClassifiedEntry,
} from './budgetKeys'
import { getBookRates, rateFor, type BookRates } from './bookAmounts'
import {
  seedFromEntries, creditScheduleByMonth, rollUp, figureIn, ledgerReadableIn, pinStillHolds,
  recordedBase, inLedgerOrder,
  type Adjustment, type Installment, type BudgetCurrency,
  type ForecastNode, type RolledNode, type Level,
} from './budgetForecast'
import { fetchSystemCategories } from './systemCategories'
import { creditLegsOrNull } from './creditClassification'

/** Which way the same money is read. */
export type BranchId = 'department' | 'pl'

/**
 * The levels each branch walks, in order.
 *
 * Here rather than in the page because the tree is built from them: a caller
 * asking for the P&L branch is asking for these levels, and the page that
 * draws the answer should not be the thing that defines it.
 *
 * Sub-sector and cost description are no longer levels: the department branch
 * is the department alone, and a line recorded on a sub-sector is summed
 * under its department (`placeEntry` places it at the deepest level shown).
 */
export const LEVELS: Record<BranchId, Level[]> = {
  department: ['department'],
  pl: ['pl_category', 'pl_subcategory'],
}

/**
 * The one branch a budget figure is typed in. The P&L branch shows the same
 * figures and writes none.
 *
 * The owner's ruling of 2026-12-10, after designs that let a figure be typed
 * in either branch failed review: the same money could then be pinned on two
 * overlapping nodes, one per branch, and every correction for that broke
 * another case. With one branch to type in, every ledger row written from now
 * on was typed on a node of this branch, and that node is where `homeLedger`
 * measures it. Rows typed in the P&L view before the ruling stay as they are;
 * see `homeLedger` for what their recorded base still means.
 */
export const TYPED_BRANCH: BranchId = 'department'

export interface BudgetRow {
  key: string
  label: string
  level: Level
  parent?: string
  hasChildren: boolean
  /**
   * The first classification key that landed on this node. It is one arbitrary
   * member of `classKeys` and nothing that has to be right may read it — a
   * node is summed from many keys, so one of them can never stand for it.
   */
  classKey?: string
  /** Every classification key summed into this node. The drill reads these. */
  classKeys: string[]
  /**
   * The labels walked down `LEVELS[branch]` to reach this node — `['Sales',
   * 'Salaries']` and so on.
   *
   * This, not `classKey`, is what a node IS. A change recorded against a node
   * has to name the path, because the node's own figure is summed from every
   * classification key matching that path and no single key identifies it.
   */
  pathLabels: string[]
}

/** Enough of a Supabase client for the queries below. */
export interface QueryClient {
  from: (table: string) => any
}

export interface BudgetTreeRequest {
  /** The horizon, in order, as `YYYY-MM`. */
  monthKeys: string[]
  /** The month the seed is carried forward from. */
  benchmark: string
  /** Every company in scope. Empty means the effect should not have run. */
  companyIds: string[]
  /** One company, or `''` for the consolidated group. Scopes the ledger. */
  companyId: string
  branch: BranchId
  /**
   * Which project's budget: `''` (or absent) for all of them together,
   * PROJECT_FILTER_OVERHEAD for overhead lines only, or a project id. Narrows
   * the actuals, the seed and the ledger alike. The credit schedule is
   * company overhead, so a single project's budget carries none of it.
   */
  project?: string
  /**
   * The currency `rolled` is wanted in. RSD when not said. EUR is honoured
   * where the ledger can be read in EUR; otherwise `rolled` is RSD and
   * `currency` says so.
   */
  currency?: BudgetCurrency
}

export interface BudgetTree {
  /** Depth-first, parents before children, siblings alphabetical. */
  rows: BudgetRow[]
  /**
   * month -> nodeKey -> the rolled-up figures, in `currency`: the one asked
   * for, or RSD when EUR was asked for and cannot be read (`eurUnavailable`).
   */
  rolled: Record<string, Record<string, RolledNode>>
  /** The currency `rolled` is actually in. */
  currency: BudgetCurrency
  /** The same tree in RSD — the currency budgets are planned in — always. */
  rolledRsd: Record<string, Record<string, RolledNode>>
  /**
   * The same tree read in EUR: seeded from the EUR actuals, the ledger
   * replayed with each entry's EUR figure, the credit schedule priced in EUR.
   *
   * Null when the ledger cannot be read in EUR — an entry recorded in dinars
   * only. Reading its missing figure as zero would drop a decision somebody
   * typed, so the page shows the budget in RSD and says why (`eurUnavailable`).
   */
  rolledEur: Record<string, Record<string, RolledNode>> | null
  /** Why `rolledEur` is null; null when it is not. */
  eurUnavailable: string | null
  /** Benchmark spend that carries into no month at all, in RSD. */
  notCarried: number
  /** The same in EUR. */
  notCarriedEur: number
  /**
   * nodeKey -> month -> the change ledger, exactly as the cell reads it. Each
   * entry carries its RSD figure and, where it has one, its EUR figure, a
   * carried-over `set` shown as the `adjust` it was resolved into, and
   * `effective_rsd` / `effective_eur`: what it added to the node. The node's
   * ledger figure is the sum of those.
   */
  ledgerByNode: Record<string, Record<string, Adjustment[]>>
  /**
   * currency -> nodeKey -> month -> project ('' for overhead) -> the base a
   * figure re-typed on this node, for this project, must record as its
   * `seed_rsd` / `seed_eur`: the newest base recorded on a figure TYPED on
   * this node. Keyed by Sektor-branch nodes only, whichever branch the tree
   * is, because that is the only branch a figure is typed in (`TYPED_BRANCH`).
   * Absent where nothing recorded one, and then the node's own seed for that
   * project (`seedByNodeProject`) is the base.
   *
   * Not the node's live seed. A re-type's delta is taken against the cell as
   * it reads, which is the old base plus the old deltas, so the new base has
   * to be the one the cell is replayed on. Recording the live seed instead
   * made a figure typed 1100 on a seed of 1000, re-typed to 1500 after the
   * seed moved to 1200, read 1700. See `homeLedger`.
   */
  replayBase: Record<BudgetCurrency, Record<string, Record<string, Record<string, number>>>>
  /**
   * month -> one entry per group of ledger entries that share a home node and
   * a project. What the page's drift warning counts; see `HomeGroup`.
   */
  homeGroups: Record<string, HomeGroup[]>
  /**
   * currency -> nodeKey -> month -> project ('' for overhead) -> the seed on
   * that node alone, for that project's lines alone.
   *
   * A change is recorded for one project, and the seed it pins (`seed_rsd`,
   * see `pinnedBase`) has to be that project's seed on the node, not the
   * node's whole seed — or the next replay would put the other projects'
   * money under this project's base. With one project or none on a node this
   * is the node's own seed.
   */
  seedByNodeProject: Record<BudgetCurrency, Record<string, Record<string, Record<string, number>>>>
  /** What the credit schedule put into the horizon, in RSD. */
  creditScheduled: number
  /**
   * Instalments in the horizon that could not be priced — a credit in a
   * currency NBS gave no rate for today — per currency the tree is read in.
   * They are left out of the budget, never priced at a guess, and the page
   * says how many.
   */
  creditUnpriced: Record<BudgetCurrency, number>
  /**
   * Instalments in the horizon left out because the system categories for
   * the credit legs are not set — there is no row to put them on. The page
   * says how many and where to set them.
   */
  creditUnclassified: number
}

/**
 * Everything the budget table and the simulation both need, for one branch
 * over one set of months.
 *
 * Throws rather than returning an empty tree: every query goes through
 * `fetchAllPages`, which throws on a PostgREST error instead of handing back
 * an empty page, and a budget that reads as zero because a fetch failed is the
 * exact fault this was rebuilt to remove.
 */
export async function loadBudgetTree(
  client: QueryClient, req: BudgetTreeRequest,
): Promise<BudgetTree> {
  const { monthKeys, benchmark, companyIds, companyId, branch } = req
  const project = (req.project || '').trim()
  /** Narrows a query on a table with `project_id` to the requested project. */
  const scopeProject = (q: any) => !project ? q
    : project === PROJECT_FILTER_OVERHEAD ? q.is('project_id', null)
    : q.eq('project_id', project)
  const firstMonth = monthKeys[0]
  const lastMonth = monthKeys[monthKeys.length - 1]

  // The benchmark sits before the horizon, so one fetch covers both and the
  // benchmark column is built from the same rows as every month column.
  const fetchFrom = benchmark < firstMonth ? benchmark : firstMonth

  // Cells are built for the benchmark as well as the horizon; the month
  // columns are still the horizon alone.
  const cellMonths = [benchmark, ...monthKeys]

  const lastDayOfMonth = (mk: string) => {
    const [y, m] = mk.split('-').map(Number)
    return `${mk}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
  }

  // The credit legs' classifications — the owner's system categories. A
  // credit payment is recognised by them, and the credit schedule is put on
  // their rows; unset, there is neither (see `creditUnclassified`).
  const creditLegs = creditLegsOrNull(await fetchSystemCategories(client))

  // v_pl_entries is transactions and invoices together — the same universe
  // Expense Analysis and the Dashboard report on. Reading `transactions` alone
  // left every invoice-driven expense, payroll included, out of these actuals.
  // Paged, because PostgREST caps a response at 1000 rows without saying so.
  const actuals = await fetchAllPages<any>((from, to) => {
    let q = client.from('v_pl_entries')
      // cf_type and cf_frequency ride along: the seed is built from these
      // same rows, so the forecast and the actuals cannot disagree about
      // which universe they describe.
      // project_id is part of the budget line a row seeds (`makeClassKey`).
      .select('id, amount_rsd, amount_eur, pl_category, pl_subcategory, department, pl_date, company_id, source, cf_type, cf_frequency, project_id')
      // The view carries revenue as well: its tx_type is the transaction's
      // tx_subtype. Without this filter revenue lands in an expense budget.
      .eq('tx_type', 'expense')
      .gte('pl_date', `${fetchFrom}-01`)
      .lte('pl_date', lastDayOfMonth(lastMonth))
    // Skipped rather than passed empty: `.in(col, [])` matches nothing.
    // Skipping it matches everything, which is only safe because the effect
    // returns early while `companyIds` is empty. Do not copy the check
    // without that early return — DrillModal had to grow its own.
    if (companyIds.length > 0) q = q.in('company_id', companyIds)
    q = scopeProject(q)
    return q.order('pl_date').order('id').range(from, to)
  })

  // The page stops estimating. The benchmark month's own rows, carried
  // forward by the cash-flow classification already on them, are the seed;
  // anything that carries into no month at all comes back as `notCarried`
  // rather than being dropped in silence.
  // `seeds` is every selected company merged, which is what the TREE is
  // built from: consolidated, the group's Sales line is both companies'
  // Sales spend. `seedsByCompany` is the same money kept apart, and it is
  // what a carried-over `set` is measured against — a figure recorded on
  // one company's line says nothing about another's. See `seedForEntry`.
  //
  // Seeded twice, once per currency, from the same rows: each actual carries
  // its figure in both, so the EUR seed is read, not converted.
  const seeded = {
    RSD: seedFromEntries(actuals, monthKeys, benchmark, 'RSD', creditLegs),
    EUR: seedFromEntries(actuals, monthKeys, benchmark, 'EUR', creditLegs),
  }

  // The change ledger. Append-only, so this is every change ever recorded
  // against these months, measured in `created_at` order by `homeLedger`.
  const adjustments = await fetchAllPages<any>((from, to) => {
    let q = client.from('budget_adjustments')
      // `company_id` still rides along, and is still not decoration: a
      // `set` is resolved against the seed of the company it was recorded
      // on. Every row this app writes now carries null there, meaning the
      // group; the rows that name a company came from the carry-across of
      // `budget_entries` and are resolved against that company's seed.
      // `seed_rsd` / `seed_eur` are what stop a typed figure moving when the benchmark
      // month rolls over. Left out of this list, every cell on the page goes
      // back to drifting and nothing says so. Each is the seed of the
      // Sektor-branch node the figure was typed on, for its project: that is
      // the only branch a figure is typed in. See `homeLedger`.
      .select('id, company_id, budget_month, level, pl_category, pl_subcategory, department, project_id, kind, amount_rsd, amount_eur, reason, created_at, seed_rsd, seed_eur')
      .gte('budget_month', `${firstMonth}-01`)
      .lte('budget_month', `${lastMonth}-01`)
    // NO company filter on the consolidated view, deliberately. The budget
    // is the group's, so the group's ledger is every row: the null ones
    // this app writes AND the carried-over ones that still name a company.
    // `.in('company_id', everyCompany)` would look equivalent and is not —
    // `in` never matches NULL, so it would drop every line the owner has
    // set since budgeting became group-level. Filtered only where one
    // company is selected, and that view does not draw a budget at all.
    if (companyId) q = q.in('company_id', [companyId])
    q = scopeProject(q)
    return q.order('created_at').order('id').range(from, to)
  })

  /** Every ledger row, a carried-over `set` already resolved, with its month. */
  const resolved: { entry: LedgerRow; mk: string }[] = []
  for (const a of adjustments) {
    // Sliced, not parsed: `budget_month` is a date-only string, so
    // `new Date()` reads it as UTC midnight while `getMonth()` reports
    // local time. West of UTC that files the entry a month early.
    const mk = String(a.budget_month).slice(0, 7)

    // A `set` is resolved into a delta before anything measures it.
    //
    // Nothing this app writes is a `set`: `BudgetChangeDialog` only ever
    // inserts `adjust`. Every `set` row in existence came from
    // 20260917130000_budget_adjustments.sql, which carried each row of the
    // old `budget_entries` table across as one opening `set` so the figures
    // from the previous budget screen were not lost.
    //
    // Read literally, those rows break the page's central invariant. A
    // `set` means "this line reads X", and the line it lands on is seeded
    // differently in the two branches — 1000 on `Sales → Reps → Base pay`,
    // 3000 on `Payroll → Salaries → Base pay`, which holds Engineering's
    // salaries too. Replacing a per-node base therefore moved the two
    // totals by different amounts and the branches disagreed. Rewriting the
    // entry as the amount less the seed of its OWN classification gives a
    // figure that does not depend on branch ordering, so a budget carried
    // over from the old screen can no longer make the two branches
    // disagree. See `seedForEntry`.
    //
    // Scoped to the entry's OWN company, which is the other half of the
    // same rule. Consolidated, the tree merges the companies under one
    // classification key; the base this is measured against may not merge
    // with them, or a +200 on one company's Sales line becomes a -800 the
    // moment a second company is selected and the group total stops being
    // the sum of the companies in it.
    //
    // Resolved in each currency against that currency's own seed. An entry
    // with no EUR figure stays without one; see `ledgerReadableIn`.
    const eur = figureIn(a, 'amount', 'EUR')
    // A pin taken on a node that no longer exists, or on what was a parent,
    // is dropped; the entry's amount still counts. See `pinStillHolds`.
    const pins = {
      seed_rsd: pinStillHolds(a, a.seed_rsd) ? a.seed_rsd : null,
      seed_eur: pinStillHolds(a, a.seed_eur) ? a.seed_eur : null,
    }
    const entry: LedgerRow = a.kind !== 'set' ? { ...a, ...pins } : {
      ...a,
      ...pins,
      kind: 'adjust',
      amount_rsd: Number(a.amount_rsd) - seedForEntry(a, seeded.RSD.byCompany, mk),
      amount_eur: eur === null ? null : eur - seedForEntry(a, seeded.EUR.byCompany, mk),
    }
    resolved.push({ entry, mk })
  }

  // ── What is already owed ──────────────────────────────────────────────
  //
  // Not estimates and not seeded from history: an instalment has a dated
  // schedule and an unpaid invoice has a due date. They are kept apart from
  // the seeded base and listed one by one, so a budget can never quietly
  // absorb one.
  //
  // Both PAGED. PostgREST caps a response at 1000 rows and says nothing,
  // so an unpaged commitments query is short by everything past the cap:
  // with 1,050 open invoices, fifty vanish, the Committed row and the page
  // total are short by their value, and without a deterministic `.order()`
  // it is a DIFFERENT fifty on every reload. This is the exact fault the
  // rebuild exists to remove; it must not be reintroduced in a query the
  // rebuild itself added.
  const [installmentRows] = await Promise.all([
    fetchAllPages<any>((from, to) => client.from('credit_installments')
      .select('id, installment_no, due_date, principal_amount, interest_amount, status, credits(name, company_id, currency)')
      // EVERY instalment in the horizon, paid or not. One paid on the 3rd
      // cost the month exactly what one still due on the 30th will, and a
      // schedule that counts only what is outstanding melts away as the month
      // is paid: the estimate falls to nothing while the actual rises, and the
      // variance reads as an overspend of the whole amount. There are only two
      // statuses, so this is the schedule and nothing else.
      .gte('due_date', `${firstMonth}-01`)
      .lte('due_date', lastDayOfMonth(lastMonth))
      // An instalment's company hangs off `credits`, so the scope is
      // settled in JavaScript below by `inScope`. That is only safe
      // BECAUSE this is paged: an unpaged join filter would have let one
      // company's instalments consume the whole cap.
      .order('due_date').order('id').range(from, to)),
  ])

  // One rate for the horizon is honest here in a way it is not in the
  // ledger: this is a forecast of a future payment, and nobody knows the
  // rate on a date that has not arrived. Today's NBS list.
  //
  // Unavailable is not a reason to fail the whole budget, and not a reason to
  // guess either: an RSD credit still reads in RSD without it, and anything
  // that needs it is left out and counted (`creditUnpriced`).
  let rates: BookRates | null = null
  try {
    rates = await getBookRates(new Date().toISOString().slice(0, 10))
  } catch {
    rates = null
  }
  const planningRate = (currency: string): number | null => {
    if (!rates) return (currency || 'RSD').toUpperCase() === 'RSD' ? 1 : null
    try { return rateFor(currency || 'RSD', rates) } catch { return null }
  }

  const inScope = (cid: any) => companyIds.length === 0 || companyIds.includes(cid)

  // ── The credit schedule, onto the rows it is classified to ────────────
  //
  // Not a commitment and not a seed: the one expense whose future is stated
  // exactly. It used to land in the Committed row, which has no category, so
  // the biggest single outflow of the month was the only one a reader could
  // not look up — while the credit rows above it estimated nothing at all.
  // Overhead: a credit belongs to the company, not to a site. A budget
  // narrowed to one project carries none of it.
  const scheduleInScope = !project || project === PROJECT_FILTER_OVERHEAD
  const installments = installmentRows
    .filter(() => scheduleInScope)
    .filter((i: any) => inScope((i.credits as any)?.company_id))
    .map((i: any): Installment => {
      const currency = (i.credits as any)?.currency || 'RSD'
      return {
        id: i.id, credit_name: (i.credits as any)?.name || 'Kredit',
        installment_no: i.installment_no, due_date: i.due_date,
        principal_amount: i.principal_amount || 0, interest_amount: i.interest_amount || 0,
        status: i.status, currency,
        exchangeRate: planningRate(currency), eurRate: rates ? rates.eurRate : null,
      }
    })

  const CURRENCIES: BudgetCurrency[] = ['RSD', 'EUR']
  const schedule = {
    RSD: creditScheduleByMonth(installments, monthKeys, 'RSD', creditLegs),
    EUR: creditScheduleByMonth(installments, monthKeys, 'EUR', creditLegs),
  }

  // nodeKey -> month -> actual recorded against this node itself, before
  // any roll-up. `rollUp` does the adding; handing it pre-rolled figures
  // would count every child twice. One map per currency, read off the same
  // rows.
  const actualByNode: Record<BudgetCurrency, Record<string, Record<string, number>>> = { RSD: {}, EUR: {} }
  const actualMap: Record<BudgetCurrency, Record<string, Record<string, number>>> = { RSD: {}, EUR: {} }
  for (const tx of actuals) {
    const mk = tx.pl_date.slice(0, 7)
    const ck = makeClassKey(tx)
    for (const c of CURRENCIES) {
      const m = actualMap[c]
      if (!m[ck]) m[ck] = {}
      m[ck][mk] = (m[ck][mk] || 0) + (figureIn(tx, 'amount', c) || 0)
    }
  }

  // The schedule is merged into the seed rather than carried beside it: a
  // budget cell is seed + ledger + children, and a third source would be a
  // third thing `rollUp` has to know about. What it replaces is the estimate
  // those two rows never had.
  const seeds: Record<BudgetCurrency, Record<string, Record<string, number>>> = {
    RSD: seeded.RSD.byKey, EUR: seeded.EUR.byKey,
  }
  for (const c of CURRENCIES) {
    for (const [ck, byMonth] of Object.entries(schedule[c].byKey)) {
      if (!seeds[c][ck]) seeds[c][ck] = {}
      for (const [mk, amount] of Object.entries(byMonth)) {
        seeds[c][ck][mk] = Math.round(((seeds[c][ck][mk] || 0) + amount) * 100) / 100
      }
    }
  }

  // What every ledger entry adds, decided against the seeds every node is
  // seeded from — the credit schedule included. See `homeLedger`.
  const homed = homeLedger(resolved, seeds)

  const ledger: Record<string, Record<string, Adjustment[]>> = {}
  /** currency -> nodeKey -> month -> what the ledger adds to this node itself. */
  const ledgerSum: Record<BudgetCurrency, Record<string, Record<string, number>>> = { RSD: {}, EUR: {} }
  /** nodeKey -> its path labels, for entries whose node the tree may lack. */
  const ledgerPaths = new Map<string, string[]>()
  for (const { entry, mk, effective } of homed.entries) {
    // Every entry is placed. NOTHING is skipped.
    //
    // An adjustment stores the classification it was made on and the level
    // it sits at; `placeEntry` walks this branch's levels down to it, so an
    // entry lands on the node it was recorded against and not on some
    // ancestor. An entry recorded at a level this branch does not show — a
    // P&L sub-category while the department branch is open — is placed at
    // the deepest level this branch does carry a value for, under
    // `Unassigned` when it carries none.
    //
    // Skipping it, which is what this used to do, left the amount out of
    // one branch's total and in the other's: the two then disagreed by
    // exactly the amount skipped, and the spec's core invariant — the same
    // money in two orders — was broken by the page that displays it.
    //
    // What it adds was decided by `homeLedger`, once, whichever branch this
    // is; placement only decides where that amount is drawn.
    const placed = placeEntry(entry, LEVELS[branch])
    const nodeKey = `${branch}:${placed.key}`

    if (!ledger[nodeKey]) ledger[nodeKey] = {}
    if (!ledger[nodeKey][mk]) ledger[nodeKey][mk] = []
    ledger[nodeKey][mk].push({ ...entry, effective_rsd: effective.RSD || 0, effective_eur: effective.EUR })
    for (const c of CURRENCIES) {
      if (!ledgerSum[c][nodeKey]) ledgerSum[c][nodeKey] = {}
      ledgerSum[c][nodeKey][mk] = (ledgerSum[c][nodeKey][mk] || 0) + (effective[c] || 0)
    }
    // The labels as walked, not re-split out of the key: a classification
    // value containing a `|` would come back as more labels than levels.
    ledgerPaths.set(nodeKey, placed.pathLabels)
  }

  // The rows are one tree whichever currency it is read in.
  const allKeys = new Set<string>([
    ...Object.keys(actualMap.RSD), ...Object.keys(actualMap.EUR),
    ...Object.keys(seeds.RSD), ...Object.keys(seeds.EUR),
  ])

  const rowMap: Record<string, BudgetRow> = {}
  // nodeKey -> every classification key that passed through it. A node in a
  // three-level branch is summed from every key matching those three
  // levels, so it holds a set, not one key.
  const keySets: Record<string, Set<string>> = {}

  const ensureRow = (
    key: string, label: string, level: Level, pathLabels: string[],
    parent: string | null, classKey?: string,
  ) => {
    if (!rowMap[key]) {
      rowMap[key] = {
        key, label, level, parent: parent || undefined,
        hasChildren: false, classKey, classKeys: [], pathLabels,
      }
      if (parent && rowMap[parent]) rowMap[parent].hasChildren = true
    }
    if (classKey) {
      if (!keySets[key]) keySets[key] = new Set()
      keySets[key].add(classKey)
    }
  }

  // Every key walks its branch's levels in full. Nothing is skipped for a
  // missing value and nothing is dropped for an unclassified row — a level
  // with no value becomes `Unassigned`, which is what keeps the two
  // branches totalling the same. The old walk returned early on a key with
  // neither a P&L category nor a department, so that money was in neither.
  // nodeKey -> month -> the seed carried onto this node itself.
  //
  // Accumulated across every key that ENDS here, never looked up by one.
  // A branch shows three of the five levels, so one node is the sum of
  // every key matching those three — Sales salaries and Engineering
  // salaries are a single leaf in the P&L branch, and reading one key's
  // seed would show one department's cost as the whole company's.
  //
  // Only a key's final node is credited. `ensureRow` deliberately records
  // the key on every ancestor too, because the drill has to list them all,
  // but seeding an ancestor from that set as well would count every
  // descendant twice once `rollUp` adds the children in.
  const seedByNode: Record<BudgetCurrency, Record<string, Record<string, number>>> = { RSD: {}, EUR: {} }
  // The same seed kept apart by project, for the per-project ledger replay.
  const seedByNodeProject: BudgetTree['seedByNodeProject'] = { RSD: {}, EUR: {} }

  for (const ck of allKeys) {
    const parts = ck.split('|')
    let parentKey: string | null = null
    let nodeKey = ''
    const labels: string[] = []
    for (const level of LEVELS[branch]) {
      const label = valueAt(parts, level)
      labels.push(label)
      nodeKey = `${branch}:${labels.join('|')}`
      ensureRow(nodeKey, label, level, [...labels], parentKey, ck)
      parentKey = nodeKey
    }

    const row = rowMap[nodeKey]
    if (!row) continue

    for (const c of CURRENCIES) {
      for (const mk of cellMonths) {
        const a = actualMap[c][ck]?.[mk] || 0
        if (a) {
          if (!actualByNode[c][nodeKey]) actualByNode[c][nodeKey] = {}
          actualByNode[c][nodeKey][mk] = (actualByNode[c][nodeKey][mk] || 0) + a
        }
        const s = seeds[c][ck]?.[mk] || 0
        if (s) {
          if (!seedByNode[c][nodeKey]) seedByNode[c][nodeKey] = {}
          seedByNode[c][nodeKey][mk] = (seedByNode[c][nodeKey][mk] || 0) + s
          const pk = projectOfKey(ck) || ''
          if (!seedByNodeProject[c][nodeKey]) seedByNodeProject[c][nodeKey] = {}
          const byMonth = seedByNodeProject[c][nodeKey]
          if (!byMonth[mk]) byMonth[mk] = {}
          byMonth[mk][pk] = (byMonth[mk][pk] || 0) + s
        }
      }
    }
  }

  // A figure budgeted against a line that has neither spend nor a seed still
  // needs a row, or its money is in the total with nothing on screen
  // accounting for it. Built from the entry's own path rather than from a
  // synthetic classification key, so it creates exactly the node the entry
  // sits on and no empty `Unassigned` descendants beneath it.
  for (const [nodeKey, labels] of Array.from(ledgerPaths.entries())) {
    if (rowMap[nodeKey]) continue
    let parentKey: string | null = null
    for (let i = 0; i < labels.length; i++) {
      const key = `${branch}:${labels.slice(0, i + 1).join('|')}`
      ensureRow(key, labels[i], LEVELS[branch][i], labels.slice(0, i + 1), parentKey)
      parentKey = key
    }
  }

  for (const key of Object.keys(rowMap)) {
    rowMap[key].classKeys = Array.from(keySets[key] || [])
  }

  // ── The arithmetic, once per month ────────────────────────────────────
  //
  // A node's ledger is the sum of what its entries ADD, each decided by
  // `homeLedger` against the Sektor node it was typed on — never a replay on
  // this node's own seed, because in the P&L branch this node is a different
  // line. Every entry therefore adds the same amount in either branch, so the
  // two total the same, and in the Sektor branch the node reads its recorded
  // base plus every delta: as typed. `rollUp`'s single rule, budget = seed +
  // ledger + every child, then holds for every node alike.
  //
  // Still PER PROJECT, inside `homeLedger`: each entry pins the seed of its
  // own project's lines on its node, so it is measured against that
  // project's seed alone, and pinning a site's figure cannot swallow the
  // overhead seed on the same row.
  const rollIn = (c: BudgetCurrency): Record<string, Record<string, RolledNode>> => {
    const rolledByMonth: Record<string, Record<string, RolledNode>> = {}
    for (const mk of cellMonths) {
      const nodes: ForecastNode[] = Object.values(rowMap).map(r => ({
        key: r.key, label: r.label, level: r.level, parent: r.parent ?? null,
        seed: seedByNode[c][r.key]?.[mk] || 0,
        ledger: ledgerSum[c][r.key]?.[mk] || 0,
        actual: actualByNode[c][r.key]?.[mk] || 0,
      }))
      rolledByMonth[mk] = Object.fromEntries(rollUp(nodes).map(n => [n.key, n]))
    }
    return rolledByMonth
  }

  // In EUR only where every entry can be: one recorded in dinars alone would
  // otherwise vanish from the EUR reading. The count goes to the page.
  const dinarOnly = adjustments.filter((a: any) => !ledgerReadableIn([a], 'EUR')).length
  const eurUnavailable = dinarOnly === 0 ? null
    : `${countOf(dinarOnly, 'budžetski iznos', 'budžetska iznosa', 'budžetskih iznosa')} `
      + `${plural(dinarOnly, 'je unet', 'su uneta', 'je uneto')} samo u RSD, pa ovaj budžet ne može da se `
      + `prikaže u EUR bez ${plural(dinarOnly, 'njega', 'njih', 'njih')}. Prikazan je u RSD.`

  const finalRows = Object.values(rowMap)
  const ordered: BudgetRow[] = []
  const visited = new Set<string>()

  const addRow = (key: string) => {
    if (visited.has(key)) return
    visited.add(key)
    const row = rowMap[key]
    if (!row) return
    ordered.push(row)
    const children = finalRows.filter(r => r.parent === key)
    children.sort((a, b) => a.label.localeCompare(b.label))
    for (const child of children) addRow(child.key)
  }

  const roots = finalRows.filter(r => !r.parent)
  roots.sort((a, b) => a.label.localeCompare(b.label))
  for (const root of roots) addRow(root.key)

  const rolledRsd = rollIn('RSD')
  const rolledEur = eurUnavailable ? null : rollIn('EUR')
  const currency: BudgetCurrency = req.currency === 'EUR' && rolledEur ? 'EUR' : 'RSD'
  return {
    rows: ordered,
    rolled: currency === 'EUR' && rolledEur ? rolledEur : rolledRsd,
    currency,
    rolledRsd,
    rolledEur,
    eurUnavailable,
    notCarried: seeded.RSD.notCarried,
    notCarriedEur: seeded.EUR.notCarried,
    creditScheduled: schedule.RSD.total,
    creditUnpriced: { RSD: schedule.RSD.unpriced.length, EUR: schedule.EUR.unpriced.length },
    creditUnclassified: schedule.RSD.unclassified.length,
    ledgerByNode: ledger,
    seedByNodeProject,
    replayBase: homed.replayBase,
    homeGroups: homed.homeGroups,
  }
}

// ─── What each ledger entry adds ──────────────────────────────────────────────

/** A ledger row as `budget_adjustments` serves it, a `set` already resolved. */
export type LedgerRow = Adjustment & ClassifiedEntry & {
  company_id?: string | null
  budget_month?: string
}

/** One home group, as far as the page's drift warning needs to know it. */
export interface HomeGroup {
  /**
   * The group still moves with the benchmark: no entry in it records a base
   * (`seed_rsd`) that holds on its home node. The newest recorded base
   * anchors the whole group, whichever entry carries it.
   */
  loose: boolean
  /**
   * The group is loose, and at least one entry in it was typed in the P&L
   * view, before the P&L view stopped recording budget figures. Told apart
   * because the warning has to say where to type it again: a P&L cell no
   * longer opens the change dialog.
   */
  typedInPl: boolean
}

/**
 * What every ledger entry ADDS to the node it lands on, in either branch, in
 * both currencies.
 *
 * ── WHY ONE AMOUNT PER ENTRY, AND NOT ONE REPLAY PER NODE ──────────────────
 *
 * A typed figure is stored as a delta and the base it was measured against,
 * `seed_rsd` / `seed_eur`: the seed of the node it was TYPED on, for its
 * project, that afternoon. Replaying a node's ledger on that base is what
 * makes the figure read back as typed (`pinnedBase`). But the two branches are
 * the same three levels read in two orders, and in the P&L branch the entry
 * lands on a different node from the Sektor node it was typed on: a sector's
 * line spans several P&L lines, one P&L line spans several sectors. Replayed
 * on THAT node, the recorded base was counted against the wrong seed — in
 * full on a `Nedodeljeno` node seeded 0, and one of several bases lost on a
 * merged one — and the two branches disagreed.
 *
 * So the base is measured once, against the node it was recorded against,
 * and turned into an amount:
 *
 * 1. HOME. Each entry's home is the Sektor-branch node it lands on there
 *    (`placeEntry`). Every figure is typed in that branch (`TYPED_BRANCH`).
 * 2. HOME SEED. That node's seed today, for the entry's project, exactly as
 *    the tree seeds it (`seedByNodeProject`): the seeds of every key whose
 *    Sektor-branch levels are the home path, `Nedodeljeno` equal to the
 *    empty value, nothing a wildcard, and the project matched exactly.
 * 3. GROUPS. Entries with one home, one month and one project are one
 *    cell's ledger, in `inLedgerOrder`. If any records a base that holds
 *    here, the newest one is what the cell is replayed on, and the difference
 *    between it and the home seed today goes on that entry: `lastPinned −
 *    homeSeed`. Every entry otherwise adds its own delta. Each currency is
 *    measured on its own base, as `applyLedger` always did.
 *
 * In the Sektor branch the node then reads `homeSeed + (lastPinned −
 * homeSeed) + Σ deltas` = `lastPinned + Σ deltas`, which is the figure typed
 * and what it read before any of this. In the P&L branch the same amounts
 * land wherever placement puts them, so the totals agree by construction, and
 * a group with no recorded base adds its deltas, as an `adjust` always has.
 *
 * ── A BASE HOLDS ONLY ON THE NODE IT WAS RECORDED ON ────────────────────────
 *
 * An entry recorded at a level that is not its home's — a figure typed in the
 * P&L view before that view stopped recording, on a P&L sub-category or
 * category — recorded the seed of a P&L line. That is not the seed of the
 * Sektor node it is homed on, and measuring one against the other would add
 * the difference between two unrelated seeds: a `Nedodeljeno` sector would
 * read the P&L line's figure in place of its own seed. Such a base is set
 * aside, as `pinStillHolds` sets aside a base taken on a node that no longer
 * exists; the entry's amount still counts, and the group is counted as moving
 * (`HomeGroup.typedInPl`) until the figure is typed again in the Sektor view.
 * The row itself is not changed.
 *
 * Also returns what the page needs and cannot rebuild without re-deciding
 * homes: the base a re-type on each Sektor node must record (`replayBase`),
 * and each group's drift state (`homeGroups`).
 */
export function homeLedger(
  resolved: { entry: LedgerRow; mk: string }[],
  seeds: Record<BudgetCurrency, Record<string, Record<string, number>>>,
): {
  entries: { entry: LedgerRow; mk: string; effective: Record<BudgetCurrency, number | null> }[]
  replayBase: BudgetTree['replayBase']
  homeGroups: Record<string, HomeGroup[]>
} {
  const levels = LEVELS[TYPED_BRANCH]
  const leafLevel = levels[levels.length - 1]
  const currencies: BudgetCurrency[] = ['RSD', 'EUR']

  // currency -> `department:${leaf path}` -> month -> project -> seed, summed
  // the way the tree sums `seedByNodeProject`.
  const leafSeed: Record<BudgetCurrency, Record<string, Record<string, Record<string, number>>>> = { RSD: {}, EUR: {} }
  for (const c of currencies) {
    for (const [ck, byMonth] of Object.entries(seeds[c])) {
      const parts = ck.split('|')
      const homeKey = `${TYPED_BRANCH}:${levels.map(l => valueAt(parts, l)).join('|')}`
      const pk = projectOfKey(ck) || ''
      if (!leafSeed[c][homeKey]) leafSeed[c][homeKey] = {}
      for (const [mk, amount] of Object.entries(byMonth)) {
        if (!leafSeed[c][homeKey][mk]) leafSeed[c][homeKey][mk] = {}
        leafSeed[c][homeKey][mk][pk] = (leafSeed[c][homeKey][mk][pk] || 0) + (amount || 0)
      }
    }
  }

  type Member = { entry: LedgerRow; mk: string; effective: Record<BudgetCurrency, number | null> }
  interface Group {
    homeKey: string
    leaf: boolean
    mk: string
    pk: string
    members: Member[]
  }
  const groups = new Map<string, Group>()
  const entries: Member[] = []
  for (const { entry, mk } of resolved) {
    const placed = placeEntry(entry, levels)
    const homeKey = `${TYPED_BRANCH}:${placed.key}`
    const pk = (entry.project_id || '').trim()
    const id = `${homeKey}\u0000${mk}\u0000${pk}`
    let g = groups.get(id)
    if (!g) {
      g = { homeKey, mk, pk, members: [], leaf: placed.level === leafLevel }
      groups.set(id, g)
    }
    const member: Member = {
      entry, mk,
      effective: { RSD: Number(entry.amount_rsd) || 0, EUR: figureIn(entry, 'amount', 'EUR') },
    }
    g.members.push(member)
    entries.push(member)
  }

  /** The base an entry recorded, where it holds on its home: see above. */
  const baseHere = (g: Group, e: LedgerRow, c: BudgetCurrency): number | null =>
    (g.leaf && e.level === leafLevel ? recordedBase(e, c) : null)

  const replayBase: BudgetTree['replayBase'] = { RSD: {}, EUR: {} }
  const homeGroups: Record<string, HomeGroup[]> = {}
  const plLevels: string[] = LEVELS.pl
  for (const g of Array.from(groups.values())) {
    g.members.sort((a, b) => inLedgerOrder(a.entry, b.entry))

    const loose = !g.members.some(m => baseHere(g, m.entry, 'RSD') !== null)
    if (!homeGroups[g.mk]) homeGroups[g.mk] = []
    homeGroups[g.mk].push({
      loose,
      typedInPl: loose && g.members.some(m => plLevels.includes(m.entry.level)),
    })

    for (const c of currencies) {
      let pinnedAt = -1
      let pinned = 0
      for (let i = g.members.length - 1; i >= 0; i--) {
        const base = baseHere(g, g.members[i].entry, c)
        if (base === null) continue
        pinnedAt = i
        pinned = base
        break
      }
      if (pinnedAt < 0) continue
      const member = g.members[pinnedAt]
      // An entry with no figure in this currency makes the whole reading
      // unavailable in it (`ledgerReadableIn`); nothing to correct.
      if (member.effective[c] === null) continue

      const homeSeed = leafSeed[c][g.homeKey]?.[g.mk]?.[g.pk] || 0
      member.effective[c] = (member.effective[c] as number) + pinned - homeSeed

      if (!replayBase[c][g.homeKey]) replayBase[c][g.homeKey] = {}
      if (!replayBase[c][g.homeKey][g.mk]) replayBase[c][g.homeKey][g.mk] = {}
      replayBase[c][g.homeKey][g.mk][g.pk] = pinned
    }
  }

  return { entries, replayBase, homeGroups }
}
