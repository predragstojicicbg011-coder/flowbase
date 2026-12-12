// ─── loadCashTimeline ───────────────────────────────────────────────────────
//
// Everything the cash line needs, from the places it lives.
//
// It is a loader and nothing else: every decision about what a figure MEANS is
// in `cashTimeline` and `budgetTree`, which are tested with numbers. This fetches, shapes and hands over.
//
// ── Where each half comes from ──────────────────────────────────────────────
//
//   past      posted transactions, on the cash basis — the same filter the
//             period view below uses, so the two halves of this page cannot
//             disagree about what a month did
//   ahead     the budget's own estimate for the outflow; the inflow is what
//             investors and tenants are expected to pay (below)
//   anchor    the cash position, a reading somebody took
//   dated     credit instalments and unpaid invoices, which carry their own
//             dates and are the only outflows whose timing is known rather
//             than assumed
//
// ── The assumption, stated ──────────────────────────────────────────────────
//
// The outflow of a future month is the BUDGET for that month, which is an
// accrual: what the month costs, not what leaves the bank in it. Where a
// supplier is paid thirty days after invoicing, the cash is a month behind the
// cost. That is a real difference and it is not modelled here — it is said on
// screen instead, because a lag invented in code is a lag nobody can check.
// The dated items are exact, and they are listed separately for that reason.
//
// ── The inflow ahead ────────────────────────────────────────────────────────
//
// Two sources, which cannot overlap (revenuePlan.ts holds the precedence):
//
//   (a) issued revenue invoices still owed — v_invoice_status.remaining_*,
//       already net of advance deducted and of what was paid — on their due
//       date. One already overdue is expected now: the month in progress,
//       flagged.
//   (b) billings not yet issued: plannedRevenueByMonth over the months from
//       the one in progress, from revenue_plan rows and rental leases, with
//       revenue invoices already issued in a month taking that month's plan
//       down (and an issued rent invoice dropping its lease-month), then
//       dated by cashInflowsFromPlan at billing date + payment term.
//
// An issued invoice is in (a) and has already reduced (b), so no billing is
// counted twice.
//
// ── Currency ────────────────────────────────────────────────────────────────
//
// Everything is read in `req.currency`, the viewer's display currency: each
// transaction's, invoice's and cash reading's own amount_rsd / amount_eur.
// A credit instalment is the exception — it is a future payment in the
// credit's own currency with no booked rate yet, so one in the other
// currency is converted at today's NBS rate, and the page is told so. If no
// rate can be had, those instalments are left out and that is said too.
// The budget is asked for in `req.currency` too; when it can only be read in
// RSD and the line is in EUR, the projected outflow is left out and said so.

import { fetchAllPages } from '../utils/fetchAllPages'
import { CASH_ONLY_FILTER } from './cashBasis'
import { loadBudgetTree } from './budgetTree'
import { bookAmounts, getBookRates, type BookRates } from './bookAmounts'
import { pickAmount, type DisplayCurrency } from '../contexts/DisplayCurrencyContext'
import {
  cashMovement, cashTimeline, datedByMonth, inflowsByMonthDated, monthsAround, receivableInflows,
  type CashPosition, type CashTimeline, type DatedInflow, type DatedOutflow, type MonthKey,
} from './cashTimeline'
import {
  cashInflowsFromPlan, plannedRevenueByMonth,
  type PlanInvoice, type RentalLease, type RevenuePlanRow,
} from './revenuePlan'
import { normalisePaymentDays } from './projects'
import { monthLongLabel, srDate } from '../utils/months'
import { countOf, plural } from '../utils/plural'
import type { PlanInstalment } from './spreadPlan'
import {
  currenciesToPrice, indexedTag, indexedToday, loadTodayRates, todayFactor, RATE_UNAVAILABLE,
  type TodayRates,
} from './indexedToday'

export interface QueryClient { from: (table: string) => any }

export interface CashRequest {
  /** `YYYY-MM` of the month in progress. */
  currentMonth: MonthKey
  /** ISO date of today: the NBS rate for converting rent and instalments is today's. */
  today: string
  /** The benchmark month the budget is seeded from. */
  benchmark: string
  companyIds: string[]
  /** How many settled months to show behind today, and how many ahead. */
  back?: number
  forward?: number
  /** The viewer's display currency; every figure returned is in it. */
  currency: DisplayCurrency
}

export interface LoadedCashTimeline {
  timeline: CashTimeline
  dated: Record<MonthKey, { total: number; items: DatedOutflow[] }>
  /** month -> the inflows expected in it: open revenue invoices, then planned billings. */
  datedIn: Record<MonthKey, { total: number; items: DatedInflow[] }>
  months: MonthKey[]
  /**
   * Said when an open indexed bill is dated at its booked figure because
   * today's rate is missing (RATE_UNAVAILABLE); null otherwise.
   */
  indexedNote: string | null
}

const cents = (n: number): number => Math.round(n * 100) / 100
const lastDayOf = (month: MonthKey): string => {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}

const withNotes = (t: CashTimeline, notes: string[]): CashTimeline =>
  notes.length > 0 ? { ...t, problems: [...t.problems, ...notes] } : t

export async function loadCashTimeline(
  client: QueryClient, req: CashRequest,
): Promise<LoadedCashTimeline> {
  const cur = req.currency
  const back = req.back ?? 5
  const forward = req.forward ?? 6
  const months = monthsAround(req.currentMonth, back, forward)
  const first = months[0]
  const last = months[months.length - 1]
  const future = months.filter(m => m >= req.currentMonth)

  const scoped = (q: any, col = 'company_id') =>
    req.companyIds.length > 0 ? q.in(col, req.companyIds) : q

  const [txRows, instRows, invRows, { data: cashRow }, budget, billedRes, projRes, planRes, leaseRes] =
    await Promise.all([
      // The same cash-basis filter the period view uses. A currency gain is in
      // the P&L and never touched the bank.
      fetchAllPages<any>((lo, hi) => scoped(
        client.from('transactions')
          .select('transaction_date, amount_rsd, amount_eur, type, tx_subtype')
          .gte('transaction_date', `${first}-01`)
          .lte('transaction_date', lastDayOf(last))
          .eq('status', 'posted')
          .or(CASH_ONLY_FILTER))
        .order('transaction_date').order('id').range(lo, hi)),

      fetchAllPages<any>((lo, hi) => client.from('credit_installments')
        .select('id, installment_no, due_date, principal_amount, interest_amount, status, credits(name, company_id, currency)')
        .gte('due_date', `${req.currentMonth}-01`)
        .lte('due_date', lastDayOf(last))
        .order('due_date').order('id').range(lo, hi)),

      fetchAllPages<any>((lo, hi) => scoped(
        client.from('v_invoice_status')
          .select('id, partner_name, invoice_number, invoice_date, due_date, remaining_rsd, remaining_eur, type, document_type, calculated_status, company_id, has_plan, plan_count, plan_instalments, currency, amount, index_currency, index_amount, remaining_index')
          .in('calculated_status', ['unpaid', 'partial'])
          // A plan is read whatever its bill's due date is: its instalments
          // carry their own, and are cut to the horizon below.
          .or(`has_plan.eq.true,due_date.lte.${lastDayOf(last)}`))
        .order('due_date').order('id').range(lo, hi)),

      client.from('v_cash_position_latest').select('as_of, amount_rsd, amount_eur').maybeSingle(),

      loadBudgetTree(client as any, {
        monthKeys: future, benchmark: req.benchmark,
        companyIds: req.companyIds, companyId: '', branch: 'pl',
        currency: cur,
      }),

      // Revenue invoices issued over the window: they take their month's plan
      // down, and a rent invoice drops its lease-month.
      scoped(client.from('v_invoice_status')
        .select('project_id, type, document_type, invoice_date, amount_rsd, amount_eur, lease_id, service_month')
        .eq('type', 'revenue')
        .gte('invoice_date', `${first}-01`)),
      scoped(client.from('projects').select('id, name, payment_days, company_id')),
      scoped(client.from('revenue_plan')
        .select('project_id, month, amount, currency, amount_rsd, amount_eur')
        .gte('month', `${req.currentMonth}-01`)
        .lte('month', `${last}-01`)),
      scoped(client.from('rental_leases')
        .select('id, project_id, tenant_partner_id, monthly_rent, currency, start_date, end_date, invoice_day, payment_days, active')
        .eq('active', true)),
    ])

  // ── What actually moved ────────────────────────────────────────────────
  const actual: Record<MonthKey, { inflow: number; outflow: number }> = {}
  for (const t of txRows) {
    const m = (t.transaction_date || '').slice(0, 7)
    if (!m) continue
    if (!actual[m]) actual[m] = { inflow: 0, outflow: 0 }
    // The allowlist, once. A transfer between our own accounts is the same
    // money twice and is not cash flow — see `cashMovement`.
    const moved = cashMovement(t, cur)
    actual[m].inflow += moved.inflow
    actual[m].outflow += moved.outflow
  }
  for (const m of Object.keys(actual)) {
    actual[m].inflow = cents(actual[m].inflow)
    actual[m].outflow = cents(actual[m].outflow)
  }

  // ── What is expected to move ───────────────────────────────────────────
  const projected: Record<MonthKey, { inflow: number; outflow: number }> = {}
  for (const m of future) projected[m] = { inflow: 0, outflow: 0 }

  // Out: the budget's own total for the month, summed from the roots the way
  // the Budgeting page sums it, so the two pages state the same figure.
  //
  // Only in the timeline's own currency. A budget that could not be read in
  // EUR comes back in RSD (`eurUnavailable`); adding dinars to a euro line
  // would be wrong by a factor of 117, so the projected outflow is left out
  // and the page is told why.
  const notes: string[] = []
  const budgetInCurrency = budget.currency === cur
  if (!budgetInCurrency) {
    notes.push(
      `Budžet ne može da se prikaže u ${cur}, pa budući meseci nemaju očekivani odliv`
      // The budget's own reason, less its "It is shown in RSD." — here it is not shown.
      + (budget.eurUnavailable
        ? `: ${budget.eurUnavailable.replace(/\s*(It is shown in RSD|[^.]*prikazan[^.]*u RSD)\.\s*$/i, '')}`
        : '.'))
  }
  for (const m of future) {
    if (!budgetInCurrency) continue
    const rolled = budget.rolled[m] || {}
    projected[m].outflow = cents(
      budget.rows.filter(r => !r.parent)
        .reduce((s, r) => s + (rolled[r.key]?.budget || 0), 0))
  }

  // ── The outflows that carry a date of their own ────────────────────────
  const inScope = (cid: any) => req.companyIds.length === 0 || req.companyIds.includes(cid)
  const instalments = instRows.filter((i: any) => inScope((i.credits as any)?.company_id))

  // An instalment, or a lease's rent, in the other currency needs a rate;
  // today's NBS list is the only honest one for money that has not moved.
  // Fetched only when something needs it.
  const creditCurrency = (i: any): string => String((i.credits as any)?.currency || 'RSD').toUpperCase()
  const leases: RentalLease[] = (leaseRes?.data || []) as RentalLease[]
  const instalmentsNeedRate = instalments.some((i: any) => creditCurrency(i) !== cur)
  const rentNeedsRate = leases.some(l => String(l.currency || 'RSD').toUpperCase() !== cur)
  let rates: BookRates | null = null
  let rateError = false
  if (instalmentsNeedRate || rentNeedsRate) {
    try {
      rates = await getBookRates(req.today)
    } catch {
      rateError = true
    }
  }
  if (instalmentsNeedRate) {
    notes.push(rates
      ? `Rate kredita koje nisu u ${cur} preračunate su po kursu NBS od ${srDate(rates.date)}; `
        + 'to su buduća plaćanja i još nemaju knjiženi kurs.'
      : `Kurs NBS nije dostupan za ${srDate(req.today)}, pa rate kredita koje nisu u ${cur} `
        + 'nisu uključene u odlive po datumima.')
  }

  // ── An open indexed invoice is owed at today's rate ───────────────────
  //
  // Its remaining index amount at today's rate, and in the page's currency
  // at today's rate too (services/indexedToday.ts): each currency asked
  // once, through getRate, for both sides (bills going out, invoices coming
  // in), and only when an indexed invoice is open. Where a rate is missing
  // the invoice is dated at its booked figure, as before, and `indexedNote`
  // says so. Never guessed.
  const toPrice = currenciesToPrice(invRows)
  const todayRates: TodayRates = toPrice.length > 0
    ? await loadTodayRates([...toPrice, cur], req.today)
    : new Map()
  let indexedRateMissing = false
  /** Units of the page's currency per unit of `currency` today, or null. */
  const inCurToday = (currency: string | null | undefined): number | null => {
    const own = todayRates.get(currency || 'RSD')
    const page = todayRates.get(cur)
    return typeof own === 'number' && typeof page === 'number' && page > 0 ? own / page : null
  }
  const tagged = (v: any, label: string) => (v.index_currency ? `${label} (${indexedTag(v.index_currency)})` : label)

  // ── In: what investors and tenants are expected to pay ─────────────────
  const receivables = receivableInflows(invRows, req.currentMonth, cur, (r: any) => {
    const indexed = indexedToday(r, 0, todayRates)
    if (!indexed) return null
    const per = inCurToday(r.currency)
    const today = indexed.value !== null && per !== null
    if (!today) indexedRateMissing = true
    return { amount: today ? cents(indexed.value! * per!) : null, tag: indexedTag(indexed.indexCurrency) }
  })
  if (receivables.overdue > 0) {
    notes.push(
      `${countOf(receivables.overdue, 'izlazna faktura je', 'izlazne fakture su', 'izlaznih faktura je')} u kašnjenju; `
      + `preostali iznos se očekuje u mesecu ${monthLongLabel(req.currentMonth)}, a ne na prvobitni datum dospeća.`)
  }
  if (receivables.unconverted > 0) {
    notes.push(`${countOf(receivables.unconverted, 'otvorena izlazna faktura nema', 'otvorene izlazne fakture nemaju', 'otvorenih izlaznih faktura nema')} iznos u ${cur}, pa `
      + `${plural(receivables.unconverted, 'nije uključena', 'nisu uključene', 'nije uključeno')} u priliv.`)
  }

  const projectRows: any[] = (projRes?.data || []).filter((p: any) => inScope(p.company_id))
  const plan = plannedRevenueByMonth(
    projectRows.map(p => ({ id: p.id, payment_days: normalisePaymentDays(p.payment_days) })),
    (planRes?.data || []) as RevenuePlanRow[],
    leases,
    future,
    { currency: cur, eurRate: rates?.eurRate ?? null, invoices: (billedRes?.data || []) as PlanInvoice[] },
  )
  notes.push(...plan.notes)
  if (rentNeedsRate && rates && plan.lines.some(l => l.source === 'rent')) {
    notes.push(
      `Zakupnina u valuti koja nije ${cur} preračunata je po kursu NBS od ${srDate(rates.date)}; `
      + 'još nije fakturisana i nema knjiženi kurs.')
  } else if (rentNeedsRate && rateError) {
    notes.push(`Kurs NBS nije dostupan za ${srDate(req.today)}, pa zakupnina koja nije u ${cur} nije uključena u očekivani priliv.`)
  }
  const projectName = new Map(projectRows.map(p => [p.id, p.name || '—']))
  const startOfCurrent = `${req.currentMonth}-01`
  const planned: DatedInflow[] = cashInflowsFromPlan(plan.lines).map(i => ({
    // A billing whose payment day has already gone by without an invoice is
    // still expected — in the month in progress, not behind the line.
    date: i.date < startOfCurrent ? startOfCurrent : i.date,
    label: `${projectName.get(i.project_id) || '—'} · ${i.source === 'rent' ? 'zakup' : 'plan'}`,
    amount: i.amount,
    kind: i.source,
  }))
  const datedIn = inflowsByMonthDated([...receivables.items, ...planned], months)
  for (const m of future) projected[m].inflow = cents(datedIn[m]?.total || 0)
  const instalmentAmount = (i: any): number | null => {
    const own = cents((Number(i.principal_amount) || 0) + (Number(i.interest_amount) || 0))
    const c = creditCurrency(i)
    if (c === cur) return own
    if (!rates) return null
    try {
      const b = bookAmounts(own, c, rates)
      return cur === 'RSD' ? b.amount_rsd : b.amount_eur
    } catch {
      return null
    }
  }

  // An open indexed bill is dated at its value today, at the rates read
  // above for both sides.
  const bills = invRows.filter((v: any) => v.type === 'expense')

  const dated = datedByMonth([
    ...instalments.flatMap((i: any): DatedOutflow[] => {
      const amount = instalmentAmount(i)
      return amount === null ? [] : [{
        date: i.due_date,
        label: `${(i.credits as any)?.name || 'Kredit'} #${i.installment_no}`,
        amount,
        kind: 'instalment',
      }]
    }),
    ...bills
      .filter((v: any) => v.has_plan || v.due_date)
      .flatMap((v: any): DatedOutflow[] => {
        const firstDay = `${req.currentMonth}-01`
        // Null on a plain bill. On an indexed one, its value today; null
        // inside where a rate is missing, and then the booked figure stands.
        const indexed = indexedToday(v, 0, todayRates)
        const per = indexed ? inCurToday(v.currency) : null
        // A bill with a plan is dated instalment by instalment, each in its own
        // month, and only for what is still open, in the line's own book.
        if (v.has_plan) {
          // An indexed plan: each open instalment is that share of the index,
          // at today's rate.
          const factor = indexed ? todayFactor(v, todayRates) : null
          const today = factor !== null && per !== null
          if (indexed && !today) indexedRateMissing = true
          return ((v.plan_instalments || []) as PlanInstalment[])
            .filter(i => (pickAmount(i, cur, 'open') ?? 0) > 0.005 && i.due_date <= lastDayOf(last))
            .map((i): DatedOutflow => ({
              date: i.due_date < firstDay ? firstDay : i.due_date,
              label: tagged(indexed ? v : {}, `${v.partner_name || '—'} ${i.seq}/${v.plan_count}`),
              amount: today
                ? cents(cents(Math.abs(Number(i.open) || 0) * factor!) * per!)
                : Math.abs(pickAmount(i, cur, 'open') ?? 0),
              kind: 'invoice',
            }))
        }
        const today = indexed && indexed.value !== null && per !== null
        if (indexed && !today) indexedRateMissing = true
        return [{
          // An invoice already overdue is money owed NOW, so it is dated to the
          // first day of the month in progress rather than to a month this line
          // does not draw.
          date: v.due_date < firstDay ? firstDay : v.due_date,
          label: tagged(indexed ? v : {}, v.partner_name || '—'),
          amount: today
            ? cents(indexed!.value! * per!)
            : Math.abs(pickAmount(v, cur, 'remaining') ?? 0),
          kind: 'invoice',
        }]
      }),
  ], months)

  const position: CashPosition | null = cashRow
    ? { amount: pickAmount(cashRow, cur) ?? 0, asOf: cashRow.as_of }
    : null
  if (cashRow && pickAmount(cashRow, cur) === null) {
    notes.push(`Stanje novca od ${srDate(cashRow.as_of)} nema iznos u ${cur}, pa se računa kao nula.`)
  }

  // Posted after the reading, inside its own month: the reading is a point and
  // the balance column is month-end.
  let postedAfterReading = { inflow: 0, outflow: 0 }
  if (position) {
    for (const t of txRows) {
      const d = t.transaction_date || ''
      if (d <= position.asOf || d.slice(0, 7) !== position.asOf.slice(0, 7)) continue
      const moved = cashMovement(t, cur)
      postedAfterReading.inflow += moved.inflow
      postedAfterReading.outflow += moved.outflow
    }
    postedAfterReading = {
      inflow: cents(postedAfterReading.inflow),
      outflow: cents(postedAfterReading.outflow),
    }
  }

  return {
    months,
    dated,
    datedIn,
    indexedNote: indexedRateMissing ? RATE_UNAVAILABLE : null,
    timeline: withNotes(cashTimeline({
      months, currentMonth: req.currentMonth, actual, projected, position,
      postedAfterReading, currency: cur,
    }), notes),
  }
}
