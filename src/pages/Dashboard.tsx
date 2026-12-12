import React, { useRef, useState, useEffect, useCallback } from 'react'
import { useProjects } from '../contexts/ProjectsContext'
import { projectProfitability, type ProjectProfit } from '../services/projects'
import { useAuth } from '../contexts/AuthContext'
import { useCompanies } from '../contexts/CompaniesContext'
import { supabase } from '../supabase'
import { useNav } from '../navigation'
import type { Page } from '../navigation'
import { fmtMoney, fmtNum } from '../utils/formatters'
import { withAlpha } from '../services/themeColor'
import { useDisplayCurrency } from '../contexts/DisplayCurrencyContext'
import MetricCard from '../components/MetricCard'
import DebtFlowsChart from '../components/DebtFlowsChart'
import { SkeletonRows, Rise, useDrawLength } from '../components/motion'
import { fetchAllPages, countRows } from '../utils/fetchAllPages'
import { MONTHS_SHORT_SR } from '../utils/months'
import { countOf } from '../utils/plural'
import { isReceivable } from '../services/revenue'
import { receivableTotals } from '../services/receivables'
import { drawn } from '../services/expenseTree'
import { isRefundRow, REFUND_TAG } from '../services/refund'
import { homeLedgerFigures, roleHeadingOf, type PrincipalHeading } from '../services/homeLedgerFigures'
import { rowsToMap, roleDef, SETTINGS_PATH, type SystemCategoryRow } from '../services/systemCategories'
import {
  belgradeToday, HOME_SHORTCUTS, ledgerRange, monthsOf, shortcutOf, windowLabel, withFrom, withTo, type MonthWindow,
} from '../services/dashboardWindow'

import { homeDebt, type HomeCredit, type HomeDebt, type HomeInstalment, type HomeMovement } from '../services/homeDebt'
import { getBookRates, bookAmounts, type BookRates } from '../services/bookAmounts'
import type { RateReset } from '../services/revolvingCredit'
import { dueSummary } from '../services/dueNow'

/** Today as 'YYYY-MM-DD', in Belgrade — never the UTC date. */
const todayISO = () => belgradeToday()

/**
 * The credit book, whole: every credit, every instalment, and the benchmark
 * history and the movements of the revolving lines. No date range — a credit
 * drawn years ago still owes principal in every month of the period. A failed
 * read throws; the page says so instead of drawing a debt of zero.
 */
async function fetchCreditBook(): Promise<{
  credits: HomeCredit[]; instalments: HomeInstalment[]; resets: Record<string, RateReset[]>
  movements: HomeMovement[]
}> {
  const { data, error } = await supabase.from('credits')
    .select('id,company_id,name,kind,currency,principal_amount,disbursement_date,maturity_date,rate_margin,status,day_count')
  if (error) throw error
  const credits = (data || []) as HomeCredit[]
  const instalments = await fetchAllPages<HomeInstalment>((from, to) =>
    supabase.from('credit_installments')
      .select('credit_id,due_date,principal_amount,interest_amount,status,paid_date')
      .order('credit_id').order('installment_no').order('id').range(from, to))
  const revolvingIds = credits.filter(c => c.kind === 'revolving').map(c => c.id)
  const resets: Record<string, RateReset[]> = {}
  if (revolvingIds.length > 0) {
    const { data: rows, error: resetError } = await supabase.from('credit_rate_resets')
      .select('credit_id,effective_from,reference_rate').in('credit_id', revolvingIds).order('effective_from')
    if (resetError) throw resetError
    for (const r of (rows || []) as any[]) {
      ;(resets[r.credit_id] ||= []).push({ effective_from: r.effective_from, reference_rate: Number(r.reference_rate) })
    }
  }
  // A revolving line's balance in each month is the net of its movements on
  // or before it; `principal_amount` is only today's. Paged, on a unique sort:
  // PostgREST stops at 1000 rows without saying so, and the rows it drops are
  // the newest — the balance would go wrong quietly. A failed read THROWS like
  // the two above: an empty list would read every line off its column, as if
  // nothing had ever been drawn or repaid.
  const movements = revolvingIds.length === 0 ? [] : await fetchAllPages<HomeMovement>((from, to) =>
    supabase.from('credit_movements')
      .select('credit_id,moved_on,kind,amount').in('credit_id', revolvingIds)
      .order('moved_on').order('id').range(from, to))
  return { credits, instalments, resets, movements }
}

/**
 * A credit's amount in the display currency at today's NBS rate — the rule the
 * Credits page uses. Null when it needs a rate there is none of.
 */
const toShownWith = (rates: BookRates | null, shown: string) => (amount: number, currency: string): number | null => {
  const c = (currency || 'RSD').toUpperCase()
  if (c === shown) return amount
  if (!rates) return null
  try {
    const b = bookAmounts(amount, c, rates)
    return shown === 'RSD' ? b.amount_rsd : b.amount_eur
  } catch {
    return null
  }
}

/** How a partner's type reads on screen; the stored value stays English. */
const PARTNER_TYPE_LABEL: Record<string, string> = {
  vendor: 'dobavljač', customer: 'kupac', both: 'kupac i dobavljač', company: 'firma', investor: 'investitor', tenant: 'zakupac',
}

/** 'all' for every company together, otherwise one company's id. */
type Entity = 'all' | string

/** Chip colours, handed out to companies in name order. */
const ENTITY_COLORS = ['var(--entity-sfbc)', 'var(--entity-const)', 'var(--entity-social)', 'var(--chart-purple)', 'var(--chart-cyan)']

// ── Area Chart ───────────────────────────────────────────
function AreaChart({ months, revenues, expenses }: { months: string[]; revenues: number[]; expenses: number[] }) {
  const [hovered, setHovered] = React.useState<number | null>(null)
  const W = 560
  const H = 140
  const padL = 42
  const padR = 16
  const padT = 10
  const padB = 28
  const chartW = W - padL - padR
  const chartH = H - padT - padB
  const max = Math.max(...revenues, ...expenses, 0.01)
  const n = months.length

  const xPos = (i: number) => padL + (i / Math.max(n - 1, 1)) * chartW
  // A month at or below zero sits on the baseline: nothing is drawn under it.
  // The tooltip keeps the signed figure.
  const yPos = (v: number) => padT + (1 - drawn(v) / max) * chartH

  const revRef = useRef<SVGPolylineElement | null>(null)
  const expRef = useRef<SVGPolylineElement | null>(null)
  useDrawLength(revRef)
  useDrawLength(expRef)

  const revPts = revenues.map((v, i) => `${xPos(i)},${yPos(v)}`).join(' ')
  const expPts = expenses.map((v, i) => `${xPos(i)},${yPos(v)}`).join(' ')

  const revArea = `M ${xPos(0)},${yPos(0)} L ${revPts} L ${xPos(n - 1)},${padT + chartH} L ${xPos(0)},${padT + chartH} Z`
  const expArea = `M ${xPos(0)},${yPos(0)} L ${expPts} L ${xPos(n - 1)},${padT + chartH} L ${xPos(0)},${padT + chartH} Z`

  // Y-axis ticks
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => ({ v: max * f, y: padT + (1 - f) * chartH }))

  // Whole figures, never "mil." or "hilj.": the axis carries the number
  // only, and the card above names the currency.
  const fmt = (v: number) => fmtNum(v, 0)

  return (
    <div style={{ position: 'relative' }}>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ overflow: 'visible' }}>
        <defs>
          <linearGradient id="revGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: 'var(--green)' }} stopOpacity="0.22" />
            <stop offset="100%" style={{ stopColor: 'var(--green)' }} stopOpacity="0.02" />
          </linearGradient>
          <linearGradient id="expGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: 'var(--red)' }} stopOpacity="0.18" />
            <stop offset="100%" style={{ stopColor: 'var(--red)' }} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Grid lines */}
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={padL} y1={t.y} x2={W - padR} y2={t.y} style={{ stroke: 'var(--ink-a06)' }} strokeWidth="1" />
            <text x={padL - 6} y={t.y + 4} textAnchor="end" fontSize="9" style={{ fill: 'var(--text-3)' }} fontFamily="system-ui">{fmt(t.v)}</text>
          </g>
        ))}

        {/* Area fills — they fade in behind the lines that draw over them. */}
        <path d={expArea} fill="url(#expGrad)" data-testid="expenses-area" className="mf-fade" style={{ animationDelay: '600ms' }} />
        <path d={revArea} fill="url(#revGrad)" className="mf-fade" style={{ animationDelay: '600ms' }} />

        {/* Lines. Each draws itself once, and each measures its own length —
            a dash pattern guessed at leaves a gap that never closes. */}
        <polyline ref={expRef} className="mf-draw" data-testid="expenses-line" points={expPts} fill="none"
          style={{ stroke: 'var(--red)' }} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" opacity="0.8" />
        <polyline ref={revRef} className="mf-draw" points={revPts} fill="none"
          style={{ stroke: 'var(--green)' }} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />

        {/* Month labels */}
        {months.map((m, i) => (
          <text key={m} x={xPos(i)} y={H - 4} textAnchor="middle" fontSize="9" style={{ fill: hovered === i ? 'var(--text-1)' : 'var(--text-3)' }} fontFamily="system-ui" fontWeight={hovered === i ? '600' : '400'}>{m}</text>
        ))}

        {/* Hover zones + dots */}
        {months.map((m, i) => (
          <g key={`h${i}`}>
            {hovered === i && (
              <>
                <line x1={xPos(i)} y1={padT} x2={xPos(i)} y2={padT + chartH} style={{ stroke: 'var(--ink-a10)' }} strokeWidth="1" strokeDasharray="3,2" />
                <circle cx={xPos(i)} cy={yPos(revenues[i])} r="4" style={{ fill: 'var(--green)', stroke: 'var(--surface)' }} strokeWidth="2" />
                <circle cx={xPos(i)} cy={yPos(expenses[i])} r="4" data-testid="expenses-dot" style={{ fill: 'var(--red)', stroke: 'var(--surface)' }} strokeWidth="2" />
                {/* Tooltip */}
                <rect x={Math.max(Math.min(xPos(i) - 70, W - padR - 140), padL)} y={padT + 4} width="140" height="42" rx="6" style={{ fill: 'var(--chart-tip-bg)' }} opacity="0.88" />
                <text x={Math.max(Math.min(xPos(i), W - padR - 70), padL + 70)} y={padT + 17} textAnchor="middle" fontSize="9.5" style={{ fill: 'var(--mint)' }} fontFamily="system-ui" fontWeight="600">{m}</text>
                <text x={Math.max(Math.min(xPos(i), W - padR - 70), padL + 70)} y={padT + 29} textAnchor="middle" fontSize="8.5" style={{ fill: 'var(--chart-tip-in)' }} fontFamily="system-ui">Prihodi: {fmt(revenues[i])}</text>
                <text x={Math.max(Math.min(xPos(i), W - padR - 70), padL + 70)} y={padT + 40} textAnchor="middle" fontSize="8.5" style={{ fill: 'var(--chart-tip-out)' }} fontFamily="system-ui">Troškovi: {fmt(expenses[i])}</text>
              </>
            )}
            <rect
              x={xPos(i) - (i === 0 ? 0 : chartW / (n - 1) / 2)}
              y={padT}
              width={chartW / Math.max(n - 1, 1)}
              height={chartH}
              fill="transparent" data-testid={`month-zone-${m}`}
              style={{ cursor: 'crosshair' }}
              onMouseEnter={() => setHovered(i)}
              onMouseLeave={() => setHovered(null)}
            />
          </g>
        ))}

        {/* Dots at ends */}
        {n > 0 && (
          <>
            <circle cx={xPos(n - 1)} cy={yPos(revenues[n - 1])} r="3" style={{ fill: 'var(--green)', stroke: 'var(--surface)' }} strokeWidth="1.5" />
            <circle cx={xPos(n - 1)} cy={yPos(expenses[n - 1])} r="3" style={{ fill: 'var(--red)', stroke: 'var(--surface)' }} strokeWidth="1.5" />
          </>
        )}
      </svg>
    </div>
  )
}

// ── Donut Chart ───────────────────────────────────────────
function DonutChart({ segments }: { segments: { label: string; value: number; color: string }[] }) {
  // A category netting at or below zero (a refund outweighing its charge) gets
  // no slice; the legend beside the donut still lists it, with its minus. The
  // rest are shares of what is above zero, so together they make the circle.
  const total = segments.reduce((s, seg) => s + drawn(seg.value), 0)
  if (!total) return <div style={{ width: 120, height: 120, borderRadius: '50%', background: 'var(--ink-a06)' }} />
  const r = 45
  const cx = 60
  const cy = 60
  let angle = -90

  const arcs = segments.filter(seg => seg.value > 0).map(seg => {
    const pct = seg.value / total
    const sweep = pct * 360
    const startRad = (angle * Math.PI) / 180
    const endRad = ((angle + sweep) * Math.PI) / 180
    const x1 = cx + r * Math.cos(startRad)
    const y1 = cy + r * Math.sin(startRad)
    const x2 = cx + r * Math.cos(endRad)
    const y2 = cy + r * Math.sin(endRad)
    const largeArc = sweep > 180 ? 1 : 0
    // One slice that is the whole circle has the same start and end point, and an
    // arc from a point to itself draws nothing: two half arcs draw the ring.
    const d = sweep >= 359.999
      ? `M ${cx} ${cy - r} A ${r} ${r} 0 1 1 ${cx} ${cy + r} A ${r} ${r} 0 1 1 ${cx} ${cy - r} Z`
      : `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`
    angle += sweep
    return { ...seg, d, pct, sweep }
  })

  return (
    <svg width={120} height={120} viewBox="0 0 120 120">
      {arcs.map((arc, i) => (
        <path key={i} d={arc.d} style={{ fill: arc.color, stroke: 'var(--surface)' }} fillOpacity="0.9" strokeWidth="1.5"
          role="img" aria-label={`Isečak: ${arc.label}`} data-sweep={arc.sweep.toFixed(2)} />
      ))}
      <circle cx={cx} cy={cy} r={28} style={{ fill: 'var(--surface)' }} />
      <text x={cx} y={cy - 4} textAnchor="middle" fontSize="10" style={{ fill: 'var(--text-2)' }} fontFamily="system-ui">TROŠKOVI</text>
      <text x={cx} y={cy + 10} textAnchor="middle" fontSize="9" style={{ fill: 'var(--text-3)' }} fontFamily="system-ui">struktura</text>
    </svg>
  )
}

// ── Horizontal Bar ────────────────────────────────────────
function HBar({ label, value, max, color, sub }: { label: string; value: number; max: number; color: string; sub?: string }) {
  const { format } = useDisplayCurrency()
  // A partner can net below zero (a refund only): no bar for it, never a
  // negative width; the figure beside it keeps its minus.
  const pct = max > 0 ? Math.min((drawn(value) / max) * 100, 100) : 0
  return (
    <div style={{ marginBottom: '10px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
        <span style={{ fontSize: '12px', color: 'var(--text-1)', fontWeight: '500', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, maxWidth: '60%' }}>{label}</span>
        <span style={{ fontSize: '12px', color: 'var(--text-2)', whiteSpace: 'nowrap' as const }}>{format(value, 0)}{sub ? ` · ${sub}` : ''}</span>
      </div>
      <div style={{ height: '5px', background: 'var(--ink-a06)', borderRadius: '3px', overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: color, borderRadius: '3px', transition: 'width 0.6s ease' }} />
      </div>
    </div>
  )
}

export default function Dashboard() {
  const { user } = useAuth()
  const { setPage } = useNav()
  // Every figure sums each row's own amount in the display currency; a row
  // with none counts as zero. Switching currency refetches.
  const { currency, pick, format } = useDisplayCurrency()
  const money = (n: number) => format(n, 0)
  const amt = (row: any): number => pick(row) ?? 0
  const [entity, setEntity] = useState<Entity>('all')
  // The period is whole months, never past the current month; the ledger is
  // read from the 1st of the first to the last day of the last (or today).
  const today = todayISO()
  const thisMonth = today.slice(0, 7)
  const [win, setWin] = useState<MonthWindow>(() => HOME_SHORTCUTS[2].of(todayISO()))
  const { dateFrom, dateTo } = ledgerRange(win, today)
  const activeShortcut = shortcutOf(win, today)
  const { companies, defaultCompany, showPicker, loading: companiesLoading } = useCompanies()
  const [loading, setLoading] = useState(true)

  const [metrics, setMetrics] = useState({
    totalRevenue: 0, totalExpenses: 0, netProfit: 0,
    unpaidInvoices: 0, openInvoicesCount: 0, payablesTotal: 0, openPayablesCount: 0,
    overdueCount: 0, unmatchedPassthrough: 0,
    prevRevenue: 0, prevExpenses: 0,
    receivablesOverdue: 0, receivablesDueSoon: 0,
  })
  /**
   * What the home page's basis left out of the ledger's figures: loan
   * drawdowns out of revenue, loan principal out of expenses — and the
   * companies whose principal could not be told apart because nobody has
   * mapped it. Printed under the cards; see homeLedgerFigures.
   */
  const [basis, setBasis] = useState<{ loansDrawn: number; principalRepaid: number; unmapped: string[]; ambiguous: string[] }>(
    { loansDrawn: 0, principalRepaid: 0, unmapped: [], ambiguous: [] })
  /**
   * The companies that have credits in the book, or null when the book could
   * not be read. Only these are asked to map their principal: a company that
   * never borrowed has none to tell apart.
   */
  const [creditCompanies, setCreditCompanies] = useState<Set<string> | null>(null)
  /** The credit book over the period, or why it could not be read. */
  const [debt, setDebt] = useState<HomeDebt | null>(null)
  const [debtError, setDebtError] = useState<string | null>(null)
  const [monthlyData, setMonthlyData] = useState<{ month: string; revenue: number; expenses: number }[]>([])
  const [expenseByCategory, setExpenseByCategory] = useState<{ label: string; value: number; color: string }[]>([])
  const [topPartners, setTopPartners] = useState<{ name: string; amount: number; type: string }[]>([])
  const [recentActivity, setRecentActivity] = useState<any[]>([])
  const [alerts, setAlerts] = useState<{ type: 'warn' | 'ok' | 'info'; text: string }[]>([])
  // The period's P&L rows by project, kept so the panel can be priced against
  // the project list whenever that arrives. Overhead is not a project and is
  // not ranked; see projectProfitability.
  const [projectRows, setProjectRows] = useState<any[]>([])
  const { projects } = useProjects()
  const topProjects: ProjectProfit[] = projectProfitability(projectRows, currency, projects).projects
    .filter(p => p.revenue !== 0 || p.directCost !== 0)
    .sort((a, b) => b.margin - a.margin)
    .slice(0, 5)

  // One chip for everything together and one per company. Shown only when
  // there is more than one company; with one, "all" IS that company.
  const entities = [
    { id: 'all' as Entity, name: showPicker ? 'Sve firme' : (defaultCompany?.name || 'Sve firme'), sub: 'Zbirno', badge: 'SVE', color: 'var(--entity-constel)', bg: 'var(--entity-constel-a08)' },
    ...companies.map((c, i) => {
      const color = ENTITY_COLORS[i % ENTITY_COLORS.length]
      return {
        id: c.id as Entity, name: c.name, sub: (c.currencies || []).join('/') || c.currency || '',
        // The chip's tint: the colour at the hex alpha 14 it used to append
        // (`${color}14`), which is no colour once `color` is a var().
        badge: c.currency || '', color, bg: withAlpha(color, '7.84%'),
      }
    }),
  ]


  const CATEGORY_COLORS = ['var(--entity-constel)', 'var(--entity-sfbc)', 'var(--entity-const)', 'var(--entity-social)', 'var(--chart-purple)', 'var(--chart-cyan)', 'var(--chart-red)', 'var(--chart-emerald)']

  const getCompanyId = useCallback(() => (entity === 'all' ? null : entity), [entity])

  const fetchAll = useCallback(async () => {
    setLoading(true)
    const companyId = getCompanyId()
    const today = todayISO()

    try {
      // ── P&L entries for period ──
      const plEntries = await fetchAllPages<any>((from, to) => {
        let q = supabase.from('v_pl_entries')
          .select('company_id,tx_type,amount_rsd,amount_eur,pl_date,pl_category,pl_subcategory,revenue_stream,partner_id,project_id,project_name')
          .gte('pl_date', dateFrom).lte('pl_date', dateTo)
        if (companyId) q = q.eq('company_id', companyId)
        return q.order('pl_date').order('id').range(from, to)
      })

      setProjectRows(plEntries || [])

      // ── Where each company books loan principal ──
      // Read per company: the shared SystemCategories context folds every
      // company into one map, and two companies may book principal under two
      // different headings. A failed read leaves every company unmapped —
      // its expenses whole and named under the card — never guessed.
      const { data: roleRows } = await supabase.from('system_categories')
        .select('company_id,role,pl_category,pl_subcategory,department')
        .in('role', ['credit_principal', 'credit_interest'])
      const inScope = companyId ? [companyId] : companies.map(c => c.id)
      const principalByCompany: Record<string, PrincipalHeading | null> = {}
      const interestByCompany: Record<string, PrincipalHeading | null> = {}
      for (const id of inScope) {
        const map = rowsToMap((roleRows || []) as SystemCategoryRow[], id)
        principalByCompany[id] = roleHeadingOf(map, 'credit_principal')
        interestByCompany[id] = roleHeadingOf(map, 'credit_interest')
      }

      // ── The period on the home page's basis ──
      // Loans are not revenue and principal is not cost; interest is. Every
      // figure below — cards, chart, donut, sparklines — reads this one result.
      const monthKeys = monthsOf(win)
      const ledger = homeLedgerFigures(plEntries || [], { months: monthKeys, currency, principalByCompany, interestByCompany })
      const revenue = ledger.revenue
      const expenses = ledger.expenses
      setBasis({
        loansDrawn: ledger.loansDrawn, principalRepaid: ledger.principalRepaid,
        unmapped: ledger.unmappedCompanies, ambiguous: ledger.ambiguousCompanies,
      })

      // ── Monthly breakdown ──
      setMonthlyData(ledger.months.map(m => ({
        month: MONTHS_SHORT_SR[Number(m.month.slice(5, 7)) - 1] ?? m.month,
        revenue: m.revenue, expenses: m.expenses,
      })))

      // ── Expense by category ──
      const cats = ledger.expenseByCategory.slice(0, 6).map(({ label, value }, i) => ({
        label, value, color: CATEGORY_COLORS[i % CATEGORY_COLORS.length]
      }))
      setExpenseByCategory(cats)

      // ── Open invoices ──
      const openInv = await fetchAllPages<any>((from, to) => {
        let q = supabase.from('v_invoice_status')
          .select('type,document_type,calculated_status,remaining_rsd,remaining_eur,due_date,partner_name,amount_rsd,amount_eur,due_now,due_now_rsd,due_now_eur,next_due_date,plan_instalments')
          .in('calculated_status', ['unpaid', 'partial'])
        if (companyId) q = q.eq('company_id', companyId)
        return q.order('due_date', { nullsFirst: false }).order('id').range(from, to)
      })
      // What investors owe us and what we owe suppliers are kept apart: added
      // together they make a number that is neither. A customer proforma or
      // advance invoice awaiting payment is not yet owed.
      const receivables = openInv.filter(isReceivable)
      const payables = openInv.filter(i => i.type !== 'revenue')
      const unpaidTotal = receivables.reduce((s, i) => s + (pick(i, 'remaining') ?? 0), 0)
      // What we owe counts what is due now (`services/dueNow.ts`): an
      // instalment plan is open and overdue only from the month an
      // instalment falls due. A plan is a supplier's bill only, so the
      // receivables keep their whole remainder and their own due date.
      const payDue = dueSummary(payables, today, currency)
      const payablesTotal = payDue.total
      const openPayables = payDue.count
      const overdueCount = receivables.filter(i => i.due_date && i.due_date < today).length
      const overduePayables = payDue.overdueCount
      // Late, and due within a week — the same buckets the Prihodi page uses.
      const buckets = receivableTotals(openInv, today, currency)

      // ── Pass-through unmatched ──
      // Counted server-side: downloading the rows only to measure the array
      // capped this alert at 1000 while the real figure was near 4000.
      const unmatchedPt = await countRows((() => {
        let q = supabase.from('passthrough')
          .select('id', { count: 'exact', head: true }).eq('status', 'unpaired')
        if (companyId) q = q.eq('company_id', companyId)
        return q
      })())

      // ── Top partners by transaction volume ──
      const txData = await fetchAllPages<any>((from, to) => {
        let q = supabase.from('transactions')
          .select('amount_rsd, amount_eur, partners!transactions_partner_id_fkey(name,type)')
          .gte('transaction_date', dateFrom).lte('transaction_date', dateTo)
          .not('partner_id', 'is', null)
        if (companyId) q = q.eq('company_id', companyId)
        return q.order('transaction_date').order('id').range(from, to)
      })
      const partnerMap: Record<string, { amount: number; type: string }> = {}
      txData.forEach((t: any) => {
        const name = t.partners?.name || 'Nepoznat'
        const type = t.partners?.type || 'vendor'
        if (!partnerMap[name]) partnerMap[name] = { amount: 0, type }
        partnerMap[name].amount += amt(t)
      })
      const topP = Object.entries(partnerMap).sort(([, a], [, b]) => b.amount - a.amount).slice(0, 5).map(([name, v]) => ({ name, ...v }))
      setTopPartners(topP)

      // ── Recent activity ──
      let actQ = supabase.from('transactions')
        .select('transaction_date,type,tx_subtype,amount,currency,amount_rsd,amount_eur,partners!transactions_partner_id_fkey(name),companies!transactions_company_id_fkey(name)')
        .order('transaction_date', { ascending: false }).limit(5)
      if (companyId) actQ = actQ.eq('company_id', companyId)
      const { data: actData } = await actQ
      setRecentActivity(actData || [])

      // ── Alerts ──
      const newAlerts: { type: 'warn' | 'ok' | 'info'; text: string }[] = []
      if (overdueCount > 0) newAlerts.push({ type: 'warn', text: `${countOf(overdueCount, 'izlazna faktura', 'izlazne fakture', 'izlaznih faktura')} u kašnjenju` })
      if (overduePayables > 0) newAlerts.push({ type: 'warn', text: `${countOf(overduePayables, 'ulazna faktura', 'ulazne fakture', 'ulaznih faktura')} u kašnjenju` })
      if (receivables.length > 0) newAlerts.push({ type: 'info', text: `${countOf(receivables.length, 'otvorena izlazna faktura', 'otvorene izlazne fakture', 'otvorenih izlaznih faktura')} · ${money(unpaidTotal)} za naplatu` })
      if (openPayables > 0) newAlerts.push({ type: 'info', text: `${countOf(openPayables, 'otvorena ulazna faktura', 'otvorene ulazne fakture', 'otvorenih ulaznih faktura')} · ${money(payablesTotal)} za plaćanje` })
      if (unmatchedPt > 0) newAlerts.push({ type: 'warn', text: `${countOf(unmatchedPt, 'neuparena prolazna stavka', 'neuparene prolazne stavke', 'neuparenih prolaznih stavki')}` })
      if (newAlerts.length === 0) newAlerts.push({ type: 'ok', text: 'Sve je u redu — nema upozorenja' })

      setMetrics({
        totalRevenue: revenue, totalExpenses: expenses, netProfit: revenue - expenses,
        unpaidInvoices: unpaidTotal, openInvoicesCount: receivables.length,
        payablesTotal, openPayablesCount: openPayables,
        overdueCount, unmatchedPassthrough: unmatchedPt,
        prevRevenue: 0, prevExpenses: 0,
        receivablesOverdue: buckets.overdue, receivablesDueSoon: buckets.dueSoon,
      })
      setAlerts(newAlerts)
    } catch (err) { console.error('Dashboard error:', err) }

    // ── The credit book ──
    // Its own try: a credit book that cannot be read takes the debt figures
    // off the page with a reason, and nothing else with them.
    try {
      const book = await fetchCreditBook()
      setCreditCompanies(new Set(book.credits.map(c => c.company_id || '')))
      const rates = await getBookRates(todayISO()).catch(() => null)
      setDebt(homeDebt({
        ...book, months: monthsOf(win), today: todayISO(), companyId,
        toShown: toShownWith(rates, currency), currency,
      }))
      setDebtError(null)
    } catch (err: any) {
      setCreditCompanies(null)
      setDebt(null)
      setDebtError(err?.message || String(err))
    }
    setLoading(false)
  }, [win.from, win.to, getCompanyId, currency, companies]) // eslint-disable-line

  useEffect(() => {
    if (!companiesLoading) fetchAll()
  }, [fetchAll, companiesLoading])

  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Dobro jutro' : hour < 17 ? 'Dobar dan' : 'Dobro veče'
  const username = user?.email?.split('@')[0] ?? 'admin'
  const margin = metrics.totalRevenue > 0 ? (metrics.netProfit / metrics.totalRevenue * 100) : 0
  const activeEntity = entities.find(e => e.id === entity) || entities[0]

  // What the cards' basis left out, said under the figure it changes.
  const revenueNotes = !loading && basis.loansDrawn !== 0
    ? [`Bez povučenih kredita: ${money(basis.loansDrawn)}`] : []
  const nameOf = (id: string) => companies.find(c => c.id === id)?.name || id
  const unmappedNames = basis.unmapped
    .filter(id => creditCompanies === null || creditCompanies.has(id))
    .map(nameOf)
  const ambiguousNames = basis.ambiguous.map(nameOf)
  const expenseNotes = loading ? [] : [
    ...(basis.principalRepaid !== 0
      ? [`Bez otplate glavnice: ${money(basis.principalRepaid)}; kamata je u troškovima`] : []),
    ...(unmappedNames.length > 0
      ? [`Glavnica nije izdvojena za ${unmappedNames.join(', ')} — podesite „${roleDef('credit_principal').label}“ u ${SETTINGS_PATH}`]
      : []),
    ...(ambiguousNames.length > 0
      ? [`Glavnica i kamata za ${ambiguousNames.join(', ')} su u istoj kategoriji — podesite potkategoriju za „${roleDef('credit_principal').label}“ u ${SETTINGS_PATH}`]
      : []),
  ]

  // Profit after the bank: what the period earned, less the principal that
  // went back to the bank out of it. Not a cost — but money that is gone.
  const netNotes = !loading && basis.principalRepaid !== 0
    ? [`Otplaćena glavnica (po izvodima) ${money(basis.principalRepaid)} · dobit posle otplate ${money(metrics.netProfit - basis.principalRepaid)}`]
    : []

  const sparkRevenue = monthlyData.map(m => m.revenue)
  const sparkExpenses = monthlyData.map(m => m.expenses)
  // The scale is the largest bar drawn; a total at or below zero draws none.
  const maxPartner = Math.max(0, ...topPartners.map(p => drawn(p.amount)))

  return (
    <div style={s.root} className="app-surface">
      <div style={s.body}>

        {/* HEADER */}
        <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', marginBottom: '2rem' }}>
          <div>
            <div style={s.greetingDate}>{new Date().toLocaleDateString('sr-Latn-RS', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).toUpperCase()}</div>
            <h1 style={s.greetingTitle}>{greeting}, <span style={{ color: 'var(--green)', fontStyle: 'italic' }}>{username}</span></h1>
          </div>
          {/* Period bar inline */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' as const }}>
            <div style={s.segmented}>
              {HOME_SHORTCUTS.map(sc => (
                <button key={sc.label}
                  style={activeShortcut === sc.label ? { ...s.shortcutBtn, ...s.shortcutActive } : s.shortcutBtn}
                  onClick={() => setWin(sc.of(todayISO()))}>
                  {sc.label}
                </button>
              ))}
            </div>
            {/* Whole months, both ends inclusive; neither end past this month. */}
            <input type="month" aria-label="Od meseca" value={win.from} max={thisMonth}
              onChange={e => setWin(w => withFrom(w, e.target.value, todayISO()))} style={s.dateInput} />
            <span style={{ color: 'var(--text-3)', fontSize: '12px' }}>→</span>
            <input type="month" aria-label="Do meseca" value={win.to} max={thisMonth}
              onChange={e => setWin(w => withTo(w, e.target.value, todayISO()))} style={s.dateInput} />
          </div>
        </div>

        {/* ENTITY SELECTOR — only when there is a company to choose */}
        {showPicker && <div style={s.entityRow}>
          {entities.map(e => {
            const active = entity === e.id
            return (
              <div key={e.id} style={{ ...s.entityChip, ...(active ? { ...s.entityChipActive, borderColor: e.color, background: e.bg } : {}) }}
                onClick={() => setEntity(e.id)}>
                <div style={{ ...s.entityDot, background: active ? e.color : 'var(--ink-fill-a15)' }} />
                <div>
                  <div style={{ fontSize: '13px', fontWeight: active ? '600' : '400', color: active ? 'var(--text-max)' : 'var(--ink-a44)' }}>{e.name}</div>
                  <div style={{ fontSize: '10px', color: active ? e.color : 'var(--text-2)', fontWeight: '500' }}>{e.sub}</div>
                </div>
                <div style={{ ...s.entityBadgePill, background: active ? e.color : 'var(--ink-a06)', color: active ? 'var(--white)' : 'var(--text-3)' }}>{e.badge}</div>
              </div>
            )
          })}
        </div>}

        {/* TOP METRIC CARDS */}
        {/* Staggered so the row assembles in reading order rather than
            flickering into place all at once. */}
        <div style={s.metricsRow}>
          <Rise delay={0}>
          <MetricCard
            label="Ukupni prihodi"
            value={loading ? '—' : money(metrics.totalRevenue)}
            amount={loading ? undefined : metrics.totalRevenue}
            format={money}
            sub={`${windowLabel(win)} · ${activeEntity.name}`}
            color="var(--green)"
            darkColor="var(--green)"
            sparklineData={sparkRevenue}
            notes={revenueNotes}
          />
          </Rise>
          <Rise delay={55}>
          <MetricCard
            label="Ukupni troškovi"
            value={loading ? '—' : money(metrics.totalExpenses)}
            amount={loading ? undefined : metrics.totalExpenses}
            format={money}
            sub={metrics.totalRevenue > 0 ? `${((metrics.totalExpenses / metrics.totalRevenue) * 100).toFixed(0)}% prihoda` : 'Nema prihoda'}
            color="var(--red)"
            darkColor="var(--red)"
            sparklineData={sparkExpenses}
            notes={expenseNotes}
          />
          </Rise>
          <Rise delay={110}>
          <MetricCard
            label="Neto dobit / gubitak"
            value={loading ? '—' : money(metrics.netProfit)}
            amount={loading ? undefined : metrics.netProfit}
            format={money}
            sub={`Marža ${margin.toFixed(1).replace('.', ',')}%`}
            color={metrics.netProfit >= 0 ? 'var(--green)' : 'var(--red)'}
            darkColor={metrics.netProfit >= 0 ? 'var(--green)' : 'var(--red)'}
            sparklineData={monthlyData.map(m => m.revenue - m.expenses)}
            notes={netNotes}
          />
          </Rise>
          <Rise delay={165}>
          <MetricCard
            label="Potraživanja"
            value={loading ? '—' : metrics.openInvoicesCount > 0 ? money(metrics.unpaidInvoices) : fmtMoney(0, currency, 0)}
            sub={`${metrics.openInvoicesCount} otvoreno${metrics.overdueCount > 0 ? ` · ${metrics.overdueCount} u kašnjenju` : ''} · obaveze ${money(metrics.payablesTotal)}`}
            color={metrics.overdueCount > 0 ? 'var(--amber)' : 'var(--green)'}
            darkColor={metrics.overdueCount > 0 ? 'var(--amber)' : 'var(--green)'}
            sparklineData={[]}
            notes={loading ? [] : [`kasni ${money(metrics.receivablesOverdue)} · dospeva u 7 dana ${money(metrics.receivablesDueSoon)}`]}
          />
          </Rise>
          <Rise delay={220}>
          {/* From the credit book: what the bank lent in the period, the
              principal paid back in it, and what is still owed at its end. */}
          <MetricCard
            label="Krediti u periodu"
            value={loading ? '—' : debtError ? 'nije učitano' : debt?.notConverted ? 'nije preračunato' : debt ? money(debt.owedAtEnd) : money(0)}
            amount={loading || !debt || debt.notConverted ? undefined : debt.owedAtEnd}
            format={money}
            sub={debtError ? `Krediti nisu učitani: ${debtError}`
              : debt?.notConverted ? debt.notConverted
              : debt && !debt.hasBook ? 'nema kredita u evidenciji' : 'duguje se na kraju perioda'}
            color="var(--blue)"
            darkColor="var(--blue)"
            sparklineData={debt && !debt.notConverted ? debt.months.map(m => m.balance) : []}
            notes={loading || !debt || !debt.hasBook || debt.notConverted ? [] : [
              `Povučeno: ${money(debt.drawn)}`,
              `Otplaćena glavnica (iz kreditne evidencije): ${money(debt.principalRepaidInPeriod)}`,
            ]}
          />
          </Rise>
        </div>

        {/* MAIN GRID */}
        <div style={s.mainGrid}>

          {/* LEFT COLUMN */}
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '14px' }}>

            {/* Revenue vs Expenses Bar Chart */}
            <div style={s.card}>
              <div style={s.cardHeader}>
                <div>
                  <div style={s.cardTitle}>Prihodi i troškovi</div>
                  <div style={{ fontSize: '10.5px', color: 'var(--ink-a36)', marginTop: '2px' }}>bez povučenih kredita i otplate glavnice; kamata je u troškovima</div>
                </div>
                <div style={{ display: 'flex', gap: '12px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                    <div style={{ width: '10px', height: '10px', borderRadius: '2px', background: 'var(--entity-constel)', opacity: 0.85 }} />
                    <span style={{ fontSize: '11px', color: 'var(--text-2)' }}>Prihodi</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                    <div style={{ width: '10px', height: '10px', borderRadius: '2px', background: 'var(--red-strong)', opacity: 0.7 }} />
                    <span style={{ fontSize: '11px', color: 'var(--text-2)' }}>Troškovi</span>
                  </div>
                </div>
              </div>
              {loading ? (
                <div style={{ padding: "8px 4px" }}>
                    <SkeletonRows rows={6} height={16} gap={14}
                      widths={[70, 92, 58, 84, 96, 44]} />
                  </div>
              ) : monthlyData.length === 0 ? (
                <div style={s.emptyBox}>Nema podataka za izabrani period</div>
              ) : (
                <div style={{ padding: '0 4px' }}>
                  <AreaChart
                    months={monthlyData.map(m => m.month)}
                    revenues={monthlyData.map(m => m.revenue)}
                    expenses={monthlyData.map(m => m.expenses)}
                  />
                </div>
              )}
            </div>

            {/* Indebtedness, from the credit book: drawn against what fell due,
                and the principal still owed at each month end. Works for a
                company that has entered its credits and booked nothing yet. */}
            <div style={s.card}>
              <div style={s.cardHeader}>
                <div>
                  <div style={s.cardTitle}>Zaduženost</div>
                  <div style={{ fontSize: '10.5px', color: 'var(--ink-a36)', marginTop: '2px' }}>iz kreditne evidencije: povučeno, dospelo i preostala glavnica</div>
                </div>
              </div>
              {loading ? (
                <SkeletonRows rows={5} height={16} gap={14} widths={[64, 88, 52, 76, 90]} />
              ) : debtError ? (
                <div style={s.emptyBox}>Krediti nisu učitani: {debtError}</div>
              ) : debt?.notConverted ? (
                <div style={s.emptyBox}>{debt.notConverted}</div>
              ) : !debt || !debt.hasBook ? (
                <div style={s.emptyBox}>Nema kredita u evidenciji{activeEntity.id !== 'all' ? ` za ${activeEntity.name}` : ''}.</div>
              ) : (
                <DebtFlowsChart months={debt.months} currency={currency} />
              )}
              {!loading && debt && debt.notes.length > 0 && (
                <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column' as const, gap: '4px' }}>
                  {debt.notes.map(n => (
                    <div key={n} style={{ fontSize: '11px', lineHeight: 1.45, color: 'var(--gold-3)' }}>{n}</div>
                  ))}
                </div>
              )}
            </div>

            {/* Expense Breakdown + Top Partners side by side */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>

              {/* Expense by Category */}
              <div style={s.card}>
                <div style={s.cardHeader}>
                  <div style={s.cardTitle}>Struktura troškova</div>
                </div>
                {loading ? <SkeletonRows rows={6} /> : expenseByCategory.length === 0 ? (
                  <div style={s.emptyBox}>Nema troškova</div>
                ) : (
                  <div style={{ display: 'flex', gap: '16px', alignItems: 'flex-start' }}>
                    <DonutChart segments={expenseByCategory} />
                    <div style={{ flex: 1, paddingTop: '8px' }}>
                      {expenseByCategory.map(cat => (
                        <div key={cat.label} style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '7px' }}>
                          <div style={{ width: '8px', height: '8px', borderRadius: '2px', background: cat.color, flexShrink: 0 }} />
                          <span style={{ fontSize: '11px', color: 'var(--text-2)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{cat.label}</span>
                          <span style={{ fontSize: '11px', fontWeight: '500', color: 'var(--text-1)', whiteSpace: 'nowrap' as const }}>{money(cat.value)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Top Partners */}
              <div style={s.card}>
                <div style={s.cardHeader}>
                  <div style={s.cardTitle}>Najveći partneri</div>
                  <span style={{ fontSize: '10px', color: 'var(--text-3)' }}>po prometu</span>
                </div>
                {loading ? <SkeletonRows rows={5} /> : topPartners.length === 0 ? (
                  <div style={s.emptyBox}>Nema podataka o partnerima</div>
                ) : (
                  <div>
                    {topPartners.map((p, i) => (
                      <HBar
                        key={p.name}
                        label={p.name}
                        value={p.amount}
                        max={maxPartner}
                        color={i === 0 ? 'var(--chip-blue-fg)' : i === 1 ? 'var(--entity-sfbc)' : i === 2 ? 'var(--chart-sky)' : 'var(--chart-sky-soft)'}
                        sub={PARTNER_TYPE_LABEL[p.type] || p.type}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Recent activity */}
            <div style={s.card}>
              <div style={s.cardHeader}>
                <div style={s.cardTitle}>Poslednje transakcije</div>
                <button style={s.cardLink} onClick={() => setPage('transactions')}>Prikaži sve →</button>
              </div>
              {loading ? <SkeletonRows rows={5} height={14} /> : recentActivity.length === 0 ? (
                <div style={s.emptyBox}>Još nema transakcija</div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: '12px' }}>
                  <thead>
                    <tr>
                      {['Datum', 'Partner', 'Tip', 'Iznos', currency].map(h => (
                        <th key={h} style={{ textAlign: 'left' as const, padding: '0 0 8px', fontSize: '9.5px', color: 'var(--text-3)', fontWeight: '600', textTransform: 'uppercase' as const, letterSpacing: '0.09em' }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {recentActivity.map((t, i) => (
                      <tr key={i} style={{ borderTop: '1px solid var(--ink-a07)' }}>
                        <td style={{ padding: '8px 0', color: 'var(--text-2)', whiteSpace: 'nowrap' as const }}>{t.transaction_date}</td>
                        <td style={{ padding: '8px 8px 8px 0', fontWeight: '500', color: 'var(--text-1)', maxWidth: '130px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{(t.partners as any)?.name || '—'}</td>
                        <td style={{ padding: '8px 8px 8px 0' }}>
                          <span style={{ fontSize: '10px', fontWeight: '500', padding: '2px 7px', borderRadius: '20px', background: t.type === 'direct' ? 'var(--green-bg)' : 'var(--blue-bg)', color: t.type === 'direct' ? 'var(--green)' : 'var(--blue)' }}>
                            {t.type === 'invoice_payment' ? 'plać. fakture' : t.type === 'direct' ? 'direktna' : t.type}
                          </span>
                        </td>
                        <td style={{ padding: '8px 8px 8px 0', fontWeight: '500', color: 'var(--text-1)', whiteSpace: 'nowrap' as const }}>
                          {fmtMoney(t.amount || 0, t.currency || 'RSD')}
                          {/* Said in words beside its minus, as the ledger says it. */}
                          {isRefundRow(t) && <span style={{ fontSize: '10px', fontWeight: '500', padding: '2px 7px', borderRadius: '20px', marginLeft: '6px', background: 'var(--green-bg)', color: 'var(--green)' }}>{REFUND_TAG}</span>}
                        </td>
                        <td style={{ padding: '8px 0', fontWeight: '500', color: 'var(--green)', whiteSpace: 'nowrap' as const }}>{format(pick(t))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN */}
          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '14px' }}>

            {/* Alerts */}
            <div style={s.card}>
              <div style={s.cardHeader}>
                <div style={s.cardTitle}>Upozorenja</div>
                <span style={{ fontSize: '10px', background: alerts.some(a => a.type === 'warn') ? 'var(--chip-red-bg)' : 'var(--chip-green-bg)', color: alerts.some(a => a.type === 'warn') ? 'var(--chip-red-fg)' : 'var(--chip-green-fg)', padding: '2px 8px', borderRadius: '20px', fontWeight: '500' }}>
                  {alerts.length}
                </span>
              </div>
              {loading ? <SkeletonRows rows={3} height={16} widths={[88, 72, 80]} /> : alerts.map((a, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', padding: '8px 10px', borderRadius: '8px', marginBottom: '5px', background: a.type === 'ok' ? 'var(--chip-green-bg)' : a.type === 'warn' ? 'var(--entity-const-a10)' : 'var(--chip-blue-bg)' }}>
                  <div style={{ width: '6px', height: '6px', borderRadius: '50%', marginTop: '5px', flexShrink: 0, background: a.type === 'ok' ? 'var(--entity-constel)' : a.type === 'warn' ? 'var(--entity-const)' : 'var(--entity-sfbc)' }} />
                  <span style={{ fontSize: '11px', color: 'var(--neutral-900)', lineHeight: '1.5' }}>{a.text}</span>
                </div>
              ))}
            </div>

            {/* Top projects by margin: revenue less the project's own direct
                cost, for the period on screen. Overhead stays off the list —
                it is nobody's margin — and is on the Projects page. */}
            {topProjects.length > 0 && (
              <div style={s.card}>
                <div style={s.cardHeader}>
                  <div style={s.cardTitle}>Projekti sa najvećom maržom</div>
                  <span style={{ fontSize: '11px', color: 'var(--text-2)', cursor: 'pointer' }} onClick={() => setPage('projects')}>Svi →</span>
                </div>
                {topProjects.map(p => (
                  <div key={p.projectId || 'overhead'} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 0', borderBottom: '1px solid var(--ink-a07)' }}>
                    <span style={{ fontSize: '12px', color: 'var(--text-1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, maxWidth: '140px' }} title={p.label}>{p.label}</span>
                    <span style={{ fontSize: '12px', fontWeight: '600', color: p.margin >= 0 ? 'var(--green)' : 'var(--red)', whiteSpace: 'nowrap' as const }}>
                      {money(p.margin)}{p.marginPct !== null ? ` · ${p.marginPct.toFixed(1)}%` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* At a glance */}
            <div style={s.card}>
              <div style={s.cardHeader}>
                <div style={s.cardTitle}>Ukratko</div>
              </div>
              {[
                { label: 'Neto marža', value: `${margin.toFixed(1).replace('.', ',')}%`, color: margin >= 0 ? 'var(--green)' : 'var(--red)' },
                { label: 'Neuparene prolazne stavke', value: String(metrics.unmatchedPassthrough), color: metrics.unmatchedPassthrough > 0 ? 'var(--amber)' : 'var(--green)' },
                { label: 'Fakture u kašnjenju', value: String(metrics.overdueCount), color: metrics.overdueCount > 0 ? 'var(--red)' : 'var(--green)' },
                { label: 'Otvorene fakture', value: String(metrics.openInvoicesCount), color: 'var(--text-2)' },
                { label: 'Kategorije troškova', value: String(expenseByCategory.length), color: 'var(--text-2)' },
                { label: 'Aktivni partneri', value: String(topPartners.length), color: 'var(--text-2)' },
              ].map(item => (
                <div key={item.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 0', borderBottom: '1px solid var(--ink-a07)' }}>
                  <span style={{ fontSize: '12px', color: 'var(--text-2)' }}>{item.label}</span>
                  <span style={{ fontSize: '13px', fontWeight: '600', color: loading ? 'var(--neutral-300)' : item.color }}>{loading ? '...' : item.value}</span>
                </div>
              ))}
            </div>

            {/* Quick actions */}
            <div style={s.card}>
              <div style={s.cardHeader}>
                <div style={s.cardTitle}>Brze akcije</div>
              </div>
              {[
                { label: 'Nova faktura', icon: '📄', page: 'transactions' as Page, color: 'var(--entity-constel)' },
                { label: 'Nova transakcija', icon: '💳', page: 'transactions' as Page, color: 'var(--chip-blue-fg)' },
                { label: 'Grupni uvoz', icon: '📥', page: 'transactions' as Page, color: 'var(--chip-amber-fg)' },
                { label: 'P&L analiza', icon: '📊', page: 'expenses' as Page, color: 'var(--entity-sfbc)' },
                { label: 'Novčani tok', icon: '💧', page: 'cashflow' as Page, color: 'var(--chart-cyan)' },
                { label: 'Partneri', icon: '🤝', page: 'partners' as Page, color: 'var(--entity-const)' },
              ].map(action => (
                <button key={action.label} style={s.quickBtn} onClick={() => setPage(action.page)}>
                  <span style={{ fontSize: '15px' }}>{action.icon}</span>
                  <span style={{ fontSize: '13px', color: 'var(--text-1)' }}>{action.label}</span>
                  <span style={{ marginLeft: 'auto', fontSize: '12px', color: 'var(--text-3)' }}>→</span>
                </button>
              ))}
            </div>

          </div>
        </div>
      </div>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  // The background lives in `.app-surface` rather than here, because an
  // inline colour would paint over it.
  root: { minHeight: '100%', fontFamily: "'Inter', system-ui, sans-serif" },
  // 1400 left about three hundred pixels of dark margin on a wide screen —
  // not a design decision, a leftover. 1680 uses the room the sidebar does
  // not, and still stops a table growing lines nobody can track across.
  body: { padding: '24px 28px', maxWidth: '1680px', margin: '0 auto' },
  greetingDate: { fontSize: '10px', color: 'var(--text-3)', letterSpacing: '0.13em', marginBottom: '4px', fontWeight: '600', textTransform: 'uppercase' as const },
  greetingTitle: { fontFamily: "'DM Serif Display', Georgia, serif", fontSize: '28px', fontWeight: '400', color: 'var(--text-1)', margin: '0', lineHeight: '1.2' },
  segmented: { display: 'flex', gap: '2px', background: 'var(--ink-a08)', borderRadius: '9px', padding: '3px' },
  shortcutBtn: { fontFamily: "'Inter', system-ui, sans-serif", fontSize: '11px', border: 'none', borderRadius: '6px', padding: '5px 11px', background: 'transparent', color: 'var(--ink-a44)', cursor: 'pointer', whiteSpace: 'nowrap' as const, fontWeight: '500' },
  shortcutActive: { background: 'var(--ink-a16)', color: 'var(--text-max)', boxShadow: '0 1px 4px var(--shade-a12)' },
  dateInput: { fontFamily: "'Inter', system-ui, sans-serif", fontSize: '12px', border: '1px solid var(--border)', borderRadius: '7px', padding: '5px 9px', color: 'var(--text-1)', background: 'var(--surface-2)' },
  entityRow: { display: 'flex', gap: '8px', marginBottom: '16px', flexWrap: 'wrap' as const },
  entityChip: { display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 14px', borderRadius: '9px', background: 'transparent', border: '1px solid var(--ink-a10)', cursor: 'pointer', flex: '1', minWidth: '150px', transition: 'border-color 0.15s, background 0.15s' },
  entityChipActive: { border: '1.5px solid', boxShadow: '0 1px 4px var(--shade-a30)' },
  entityDot: { width: '7px', height: '7px', borderRadius: '50%', flexShrink: 0 },
  entityBadgePill: { marginLeft: 'auto', fontSize: '9px', fontWeight: '700', padding: '2px 7px', borderRadius: '20px', letterSpacing: '0.06em', flexShrink: 0 },
  metricsRow: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', marginBottom: '14px' },
  mainGrid: { display: 'grid', gridTemplateColumns: '1fr 280px', gap: '12px' },
  card: { background: 'var(--surface)', borderRadius: '10px', padding: '1rem 1.2rem', boxShadow: '0 4px 20px var(--shade-a40)', border: '1px solid var(--border)' },
  cardHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' },
  cardTitle: { fontSize: '12px', fontWeight: '600', color: 'var(--text-1)', letterSpacing: '-0.01em' },
  cardLink: { fontSize: '12px', color: 'var(--green)', background: 'none', border: 'none', cursor: 'pointer', fontFamily: "'Inter', system-ui, sans-serif", padding: 0 },
  loadingBox: { padding: '24px', textAlign: 'center' as const, color: 'var(--text-3)', fontSize: '12px' },
  emptyBox: { padding: '24px', textAlign: 'center' as const, color: 'var(--text-3)', fontSize: '12px' },
  quickBtn: { display: 'flex', alignItems: 'center', gap: '10px', width: '100%', background: 'var(--ink-a04)', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 11px', fontFamily: "'Inter', system-ui, sans-serif", cursor: 'pointer', marginBottom: '5px', textAlign: 'left' as const, transition: 'background 0.15s' },
}