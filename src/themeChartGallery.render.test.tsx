import React from 'react'
import fs from 'fs'
import path from 'path'
import { render, fireEvent, screen } from '@testing-library/react'
import CashFlowTimeline from './components/CashFlowTimeline'
import DebtFlowsChart from './components/DebtFlowsChart'
import DebtPanels from './components/DebtPanels'
import ExpenseBranches, { type ExpenseBranchNode } from './components/ExpenseBranches'
import { KeyFigures, ChartDeck } from './components/ExpenseVisuals'
import MetricCard from './components/MetricCard'
import { DisplayCurrencyProvider } from './contexts/DisplayCurrencyContext'
import { cashTimeline, datedByMonth, monthsAround } from './services/cashTimeline'
import { buildTree, withComparison, monthsIn, BRANCHES, type PlEntry, type Branch } from './services/expenseTree'

/**
 * ─── The charts in Light: every mark keeps a colour ─────────────────────────
 *
 * FlowBase has no preview mode, so its charts cannot be looked at in Light
 * without the live database (docs/superpowers/plans/2026-12-05-teme.md,
 * Task 6). They are drawn here instead, with invented rows, under
 * <html data-theme="light">, and every mark is read.
 *
 *   - A mark that paints (rect, path, line, circle, polyline, polygon,
 *     ellipse, text, stop) has a fill, a stroke or a stop colour. An SVG
 *     mark with none paints BLACK, which no theme meant.
 *   - Each colour given in `style` names a token src/theme.css declares in
 *     both blocks. jsdom cannot compute var(), so the NAME is what is checked.
 *   - A presentation attribute holds no colour at all, only `none`,
 *     `transparent`, `currentColor` or a `url(#…)` pattern: a colour in an
 *     attribute would not follow the theme (and `var()` there does not paint).
 *
 * Every company, credit and figure here is invented.
 */

const CSS = fs.readFileSync(path.join(__dirname, 'theme.css'), 'utf8').replace(/\r\n/g, '\n')
const declaredIn = (selector: string) => {
  const start = CSS.indexOf(selector)
  return new Set(Array.from(CSS.slice(start, CSS.indexOf('\n}', start)).matchAll(/(--[\w-]+):/g)).map(m => m[1]))
}
const DARK = declaredIn(':root,\n[data-theme="dark"] {')
const LIGHT = declaredIn('[data-theme="light"] {')

const MARKS = 'rect, path, line, circle, ellipse, polyline, polygon, text, stop'
const NOT_A_COLOUR = /^(none|transparent|currentColor|url\(#[\w-]+\))$/

interface Read { marks: number; coloured: number; problems: string[] }

function readMarks(root: HTMLElement): Read {
  const problems: string[] = []
  let coloured = 0
  const marks = Array.from(root.querySelectorAll<SVGElement>(MARKS))
  for (const el of marks) {
    const where = `<${el.tagName.toLowerCase()}${el.textContent ? ` "${el.textContent.slice(0, 24)}"` : ''}>`
    const styled = [el.style.fill, el.style.stroke, el.style.getPropertyValue('stop-color')].filter(Boolean)
    const attrs = ['fill', 'stroke', 'stop-color'].map(a => el.getAttribute(a)).filter((v): v is string => !!v)
    for (const v of attrs) if (!NOT_A_COLOUR.test(v)) problems.push(`${where} has a colour in an attribute: ${v}`)
    for (const v of styled) {
      const names = Array.from(v.matchAll(/var\((--[\w-]+)\)/g)).map(m => m[1])
      if (names.length === 0 && !NOT_A_COLOUR.test(v)) problems.push(`${where} has a colour that is not a token: ${v}`)
      for (const n of names) if (!LIGHT.has(n) || !DARK.has(n)) problems.push(`${where} names ${n}, which theme.css does not declare in both blocks`)
    }
    // A paint: a token in style, or a fill/stroke attribute that is a pattern or currentColor.
    const paints = styled.some(v => /var\(--/.test(v) || v === 'currentColor')
      || attrs.some(v => /^url\(#|^currentColor$/.test(v))
    const hitArea = el.getAttribute('fill') === 'transparent' || (el.getAttribute('fill') === 'none' && !el.style.stroke && !el.getAttribute('stroke'))
    // A <text> inherits its fill from an ancestor <g> or <svg>; that counts too.
    const inherited = el.tagName.toLowerCase() === 'text' && !!el.closest('[style*="fill"]')
    if (paints || inherited) coloured++
    else if (!hitArea) problems.push(`${where} has no colour: it would paint black`)
  }
  return { marks: marks.length, coloured, problems }
}

beforeAll(() => {
  ;(global as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  document.documentElement.setAttribute('data-theme', 'light')
})
afterAll(() => document.documentElement.removeAttribute('data-theme'))

const expectColoured = (root: HTMLElement, atLeast: number) => {
  const r = readMarks(root)
  expect(r.problems).toEqual([])
  expect(r.marks).toBeGreaterThanOrEqual(atLeast)
  expect(r.coloured).toBeGreaterThanOrEqual(atLeast)
}

// ── Cash flow: twelve months, five measured, one in progress, six projected ──
const MONTHS = monthsAround('2026-09', 5, 6)
const actual: any = {}
const projected: any = {}
MONTHS.forEach((m, i) => {
  if (i <= 5) actual[m] = { inflow: (300 + i * 9) * 1000, outflow: (290 + i * 11) * 1000 }
  if (i >= 5) projected[m] = { inflow: (330 + i * 3) * 1000, outflow: (300 - i * 2) * 1000 }
})

describe('the charts in Light keep a colour on every mark', () => {
  it('CashFlowTimeline: measured, in progress and projected months', () => {
    const timeline = cashTimeline({
      months: MONTHS, currentMonth: '2026-09', actual, projected,
      position: { amount: 612400, asOf: '2026-09-25' },
      postedAfterReading: { inflow: 0, outflow: 18400 }, currency: 'RSD',
    })
    const dated = datedByMonth([{ date: '2026-10-05', label: 'Kredit Primer #18', amount: 6654.25, kind: 'instalment' }], MONTHS)
    const { container } = render(<DisplayCurrencyProvider><CashFlowTimeline timeline={timeline} dated={dated} /></DisplayCurrencyProvider>)
    expectColoured(container, 24)
    // The projected bars are dimmed by a token, so Light can dim them less.
    const dimmed = Array.from(container.querySelectorAll<SVGRectElement>('rect')).filter(r => r.style.opacity === 'var(--opacity-projected)')
    expect(dimmed.length).toBeGreaterThan(0)
  })

  it('DebtFlowsChart: drawn, principal, interest and the balance line', () => {
    const months = ['2026-07', '2026-08', '2026-09', '2026-10'].map((month, i) => ({
      month, drawn: i === 1 ? 500000 : 0, principalDue: 40000 + i * 1000, interestDue: 6000 - i * 200,
      principalPaid: i < 3 ? 40000 + i * 1000 : 0, interestPaid: i < 3 ? 6000 - i * 200 : 0, balance: 900000 - i * 40000,
    }))
    const { container } = render(<DebtFlowsChart months={months} currency="RSD" />)
    expectColoured(container, 10)
  })

  it.each(['due', 'balance', 'credits'] as const)('DebtPanels, the %s tab', tab => {
    const due = (m: string, p: number, i: number) => ({ due_date: `${m}-15`, principal_amount: p, interest_amount: i })
    const months = ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05']
    const { container } = render(
      <DebtPanels
        annuity={months.map(m => due(m, 40000, 5000))}
        revolving={months.slice(0, 3).map(m => due(m, 20000, 2500))}
        opening={{ annuity: 240000, revolving: 60000 }}
        credits={[
          { creditId: 'c1', name: 'Kredit Primer', kind: 'annuity', principal: 240000, interest: 30000 },
          { creditId: 'c2', name: 'Revolving Primer', kind: 'revolving', principal: 60000, interest: null },
        ] as any}
        unpriced={0} currency="RSD" initialTab={tab} />)
    expectColoured(container, 4)
  })

  it('KeyFigures: the month sparkline', () => {
    const { container } = render(
      <KeyFigures total={500} priorTotal={400} adjusted={500} excluded={0} unassigned={0} unassignedBase={800}
        reconciled months={['2026-07', '2026-08', '2026-09']} monthlyTotals={[900, -150, 700]}
        paretoCutoff={1} paretoShare={80} leafCount={3} periodLabel="2026" priorLabel="2025" />)
    expectColoured(container, 1)
  })

  const e = (o: Partial<PlEntry> & { amount_rsd: number }): PlEntry => ({
    tx_type: 'expense', pl_category: 'Marketing', pl_subcategory: 'Ads', department: 'Growth', pl_date: '2026-07-10', ...o,
  })
  const ROWS: PlEntry[] = [
    e({ amount_rsd: 12000, amount: 12000, pl_date: '2026-07-10', project_id: 'p1', project_name: 'Zgrada A' }),
    e({ amount_rsd: 18000, amount: 18000, pl_date: '2026-08-10', project_id: 'p2', project_name: 'Hala B' }),
    e({ amount_rsd: 7400, pl_category: 'Employee and Labour', pl_subcategory: 'Salaries', department: 'Admin', pl_date: '2026-07-28' }),
    e({ amount_rsd: 9100, pl_category: 'Employee and Labour', pl_subcategory: 'Salaries', department: 'Admin', pl_date: '2026-08-28' }),
    e({ amount_rsd: 980, pl_category: 'General Business', pl_subcategory: 'Software', department: 'Admin', pl_date: '2026-08-03' }),
    e({ amount_rsd: -300, pl_category: 'General Business', pl_subcategory: 'Software', department: 'Admin', pl_date: '2026-09-03' }),
  ]
  const PRIOR: PlEntry[] = [
    e({ amount_rsd: 4000, amount: 4000, pl_date: '2026-06-10' }),
    e({ amount_rsd: 7400, pl_category: 'Employee and Labour', pl_subcategory: 'Salaries', department: 'Admin', pl_date: '2026-06-28' }),
  ]

  it.each([...BRANCHES] as Branch[])('ChartDeck (ExpenseVisuals and SpendPanels), every tab on the %s branch', branch => {
    const tree = buildTree(ROWS, branch, 'RSD')
    const { container } = render(
      <DisplayCurrencyProvider>
        <ChartDeck branch={branch} tree={tree} compared={withComparison(tree, buildTree(PRIOR, branch, 'RSD'))}
          months={monthsIn(ROWS)} hidden={new Set()} selected={null} onSelect={() => {}}
          periodLabel="2026 YTD" priorLabel="2025 YTD" />
      </DisplayCurrencyProvider>)
    const tabs = screen.getAllByRole('button').filter(b => /^(Trend i struktura|Šta se promenilo|Sve stavke|Most|Sastav|Koncentracija)$/.test((b.textContent || '').trim()))
    expect(tabs.length).toBeGreaterThanOrEqual(5)
    expectColoured(container, 1)
    for (const tab of tabs) {
      fireEvent.click(tab)
      const r = readMarks(container)
      expect([tab.textContent, r.problems]).toEqual([tab.textContent, []])
      expect([tab.textContent, r.coloured > 0]).toEqual([tab.textContent, true])
    }
  })

  it('ExpenseBranches: the tree and its links', () => {
    const leaf = (label: string, amount: number): ExpenseBranchNode => ({ key: label, label, amount, behaviour: 'fixed' } as any)
    const roots: ExpenseBranchNode[] = [
      { key: 'emp', label: 'Employee and Labour', amount: 1000, behaviour: 'fixed', children: [leaf('Net salaries', 700), leaf('Other', 300)] } as any,
      { key: 'prof', label: 'Professional Services', amount: 500, behaviour: 'variable', children: [leaf('Contractors', 500)] } as any,
    ]
    const { container } = render(<DisplayCurrencyProvider><ExpenseBranches monthLabel="Oktobar 2026" roots={roots} /></DisplayCurrencyProvider>)
    expectColoured(container, 1)
  })

  it('MetricCard: its sparkline', () => {
    const { container } = render(
      <MetricCard label="Prihodi" value="1.000" sub="2026" color="var(--green)" darkColor="var(--green-dk)"
        sparklineData={[3, 5, 4, 7, 6]} trendPct={12} trendUp amount={1000} format={(n: number) => String(n)} />)
    expectColoured(container, 1)
  })
})
