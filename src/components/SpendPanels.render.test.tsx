import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { ChartDeck } from './ExpenseVisuals'
import { buildTree, withComparison, monthsIn, BRANCHES, type PlEntry, type Branch } from '../services/expenseTree'
import { OVERHEAD_LABEL } from '../services/projects'
import { DisplayCurrencyProvider } from '../contexts/DisplayCurrencyContext'

// ── Rendering the deck, on every branch ─────────────────────────────────────
//
// The arithmetic behind these panels is tested in services/expenseCharts.
// What is tested here is the thing that arithmetic cannot catch: a panel that
// throws on an empty period, a tab that exists on one branch and not another,
// and a deck left blank because the open tab went away when the branch
// changed. All three are invisible to a service test and obvious to a user.

beforeAll(() => {
  // jsdom has no layout, so it has no ResizeObserver. The deck measures its
  // own width through one; without a stub every panel throws on mount.
  ;(global as any).ResizeObserver = class {
    observe() { /* nothing to observe without layout */ }
    unobserve() {}
    disconnect() {}
  }
})

const e = (o: Partial<PlEntry> & { amount_rsd: number }): PlEntry => ({
  tx_type: 'expense',
  pl_category: 'Marketing', pl_subcategory: 'Ads',
  department: 'Growth',
  pl_date: '2026-07-10',
  ...o,
})

const A = { project_id: 'p1', project_name: 'Zgrada A' }
const B = { project_id: 'p2', project_name: 'Hala B' }

const ROWS: PlEntry[] = [
  e({ amount_rsd: 12000, amount: 12000, pl_date: '2026-07-10', ...A }),
  e({ amount_rsd: 18000, amount: 18000, pl_date: '2026-08-10', ...B }),
  e({ amount_rsd: 7400, pl_category: 'Employee and Labour', pl_subcategory: 'Salaries', department: 'Admin', pl_date: '2026-07-28', ...A }),
  e({ amount_rsd: 7400, pl_category: 'Employee and Labour', pl_subcategory: 'Salaries', department: 'Admin', pl_date: '2026-08-28', ...A }),
  e({ amount_rsd: 980, pl_category: 'General Business', pl_subcategory: 'Software', department: 'Admin', pl_date: '2026-08-03', project_id: null }),
]

const PRIOR: PlEntry[] = [
  e({ amount_rsd: 4000, amount: 4000, pl_date: '2026-06-10', ...B }),
  e({ amount_rsd: 7400, pl_category: 'Employee and Labour', pl_subcategory: 'Salaries', department: 'Admin', pl_date: '2026-06-28', ...A }),
]

function deckFor(branch: Branch, rows = ROWS, prior = PRIOR) {
  const tree = buildTree(rows, branch, 'RSD')
  return (
    <ChartDeck
      branch={branch}
      tree={tree}
      compared={withComparison(tree, buildTree(prior, branch, 'RSD'))}
      months={monthsIn(rows)}
      hidden={new Set()}
      selected={null}
      onSelect={() => {}}
      periodLabel="2026 YTD"
      priorLabel="2025 YTD"
    />
  )
}

const ALL: Branch[] = [...BRANCHES]

describe('the deck on every branch', () => {
  it.each(ALL)('renders every panel on the %s branch without throwing', branch => {
    render(deckFor(branch))
    for (const tab of screen.getAllByRole('button').filter(b => /Trend|moved|Every line|Bridge|Composition|Concentration/.test(b.textContent || ''))) {
      fireEvent.click(tab)
    }
  })

  it.each(ALL)('survives a period with nothing in it on the %s branch', branch => {
    render(deckFor(branch, [], []))
    expect(screen.getByText(/Trend i struktura/)).toBeInTheDocument()
  })
})

describe('which panels a branch offers', () => {
  it('offers the same six panels on every branch, and no two-sided split', () => {
    for (const b of ALL) {
      const { unmount } = render(deckFor(b))
      for (const t of ['Trend i struktura', 'Šta se promenilo', 'Sve stavke', 'Most', 'Sastav', 'Koncentracija']) {
        expect(screen.getByText(t)).toBeInTheDocument()
      }
      expect(screen.queryByText('The split')).not.toBeInTheDocument()
      unmount()
    }
  })

  it('says what the trend means on the project branch', () => {
    render(deckFor('project'))
    expect(screen.getByText(/koji projekti nose trošak/)).toBeInTheDocument()
  })

  it('bands the trend by project, overhead included, in the legend', () => {
    render(deckFor('project'))
    expect(screen.getByTitle(/Otvori transakcije za: Zgrada A/)).toBeInTheDocument()
    expect(screen.getByTitle(new RegExp(`Otvori transakcije za: ${OVERHEAD_LABEL}`))).toBeInTheDocument()
  })

  it('keeps a panel open across a branch change', () => {
    const { rerender } = render(deckFor('project'))
    fireEvent.click(screen.getByText('Most'))
    rerender(deckFor('department'))
    expect(screen.getByText(/Šta je prethodni ukupan iznos/)).toBeInTheDocument()
  })
})

describe('the panels that read a level', () => {
  it('names the depth buttons after the branch rather than "level 2"', () => {
    render(deckFor('department'))
    fireEvent.click(screen.getByText('Šta se promenilo'))
    // The sector alone: sub-sector and cost description are no longer levels.
    expect(screen.getByText('Sektor')).toBeInTheDocument()
    for (const level of ['Podsektor', 'Opis']) {
      expect(screen.queryByText(level)).not.toBeInTheDocument()
    }
  })

  it('names the project branch its own levels, not a generic "Detail"', () => {
    render(deckFor('project'))
    fireEvent.click(screen.getByText('Šta se promenilo'))
    for (const level of ['Projekat', 'Kategorija', 'Potkategorija']) {
      expect(screen.getByText(level)).toBeInTheDocument()
    }
    expect(screen.queryByText('Detail')).not.toBeInTheDocument()
  })

  /** A two-level branch must not keep a third-level choice made on another. */
  it('clamps the open level when the new branch is shallower', () => {
    const { rerender } = render(deckFor('project'))
    fireEvent.click(screen.getByText('Šta se promenilo'))
    fireEvent.click(screen.getByText('Potkategorija'))
    rerender(deckFor('department'))
    expect(screen.queryByText('Potkategorija')).not.toBeInTheDocument()
    expect(screen.getByText('Sektor')).toBeInTheDocument()
  })

  it('offers the heatmap a per-line scale', () => {
    render(deckFor('pl'))
    fireEvent.click(screen.getByText('Sve stavke'))
    expect(screen.getByText(/Svaka stavka u sopstvenoj razmeri/)).toBeInTheDocument()
  })

  it('prices the heatmap shades instead of leaving them as decoration', () => {
    render(deckFor('pl'))
    fireEvent.click(screen.getByText('Sve stavke'))
    expect(screen.getByText(/MESEČNI TROŠAK PO STAVCI/)).toBeInTheDocument()
    expect(screen.getByText('ništa')).toBeInTheDocument()
  })

  it('switches the heatmap legend to shares when scaled per line', () => {
    render(deckFor('pl'))
    fireEvent.click(screen.getByText('Sve stavke'))
    fireEvent.click(screen.getByLabelText(/Svaka stavka u sopstvenoj razmeri/, { selector: 'input' }))
    expect(screen.getByText(/NAJVEĆEM MESECU/)).toBeInTheDocument()
  })
})

describe('composition is the branch tree, folded', () => {
  /**
   * The treemap it replaced opened everything at once, because a treemap has
   * no other state. A tree does, and on a page with a full table under it the
   * useful arrival is closed: eleven headings, and the reader opens the one
   * they came for.
   */
  it('arrives with nothing opened', () => {
    render(deckFor('pl'))
    fireEvent.click(screen.getByText('Sastav'))
    expect(screen.getByText(/Marketing/)).toBeInTheDocument()
    expect(screen.queryByText(/^▾/)).not.toBeInTheDocument()
  })

  it('offers both bulk controls where the tree is', () => {
    render(deckFor('pl'))
    fireEvent.click(screen.getByText('Sastav'))
    expect(screen.getByText('Sklopi sve')).toBeInTheDocument()
    expect(screen.getByText('Dva nivoa')).toBeInTheDocument()
  })

  it('opens a branch when its node is clicked', () => {
    render(deckFor('pl'))
    fireEvent.click(screen.getByText('Sastav'))
    fireEvent.click(screen.getByText(/Marketing/))
    expect(screen.getByText(/Ads/)).toBeInTheDocument()
  })

  it('names the period rather than calling a year to date "this month"', () => {
    render(deckFor('pl'))
    fireEvent.click(screen.getByText('Sastav'))
    expect(screen.getByText(/2026 YTD/)).toBeInTheDocument()
  })

  it('draws the tree of whichever branch is open', () => {
    render(deckFor('project'))
    fireEvent.click(screen.getByText('Sastav'))
    expect(screen.getByText(/Hala B/)).toBeInTheDocument()
  })
})

describe('the legend is a control', () => {
  it('opens a line from the legend rather than only naming it', () => {
    const picked: (string | null)[] = []
    const tree = buildTree(ROWS, 'pl', 'RSD')
    render(
      <ChartDeck
        branch="pl" tree={tree}
        compared={withComparison(tree, buildTree(PRIOR, 'pl', 'RSD'))}
        months={monthsIn(ROWS)} hidden={new Set()} selected={null}
        onSelect={k => picked.push(k)}
        periodLabel="2026 YTD" priorLabel="2025 YTD" />)

    fireEvent.click(screen.getByTitle(/Otvori transakcije za: Marketing/))
    expect(picked).toEqual(['Marketing'])
  })
})

// ── A figure at or below zero is in the table and not in the picture ─────────
//
// A refund is an expense with a minus, so a category, a month or a cell can net
// to zero or below. Every panel below is drawn from such a period.

/** Every measure on every shape is a finite number that is not below zero. */
function expectSaneGeometry(container: HTMLElement) {
  for (const el of Array.from(container.querySelectorAll('svg rect, svg circle, svg path'))) {
    for (const a of ['width', 'height', 'r']) {
      const v = el.getAttribute(a)
      if (v === null || v.endsWith('%')) continue
      expect(Number.isFinite(Number(v))).toBe(true)
      expect(Number(v)).toBeGreaterThanOrEqual(0)
    }
    for (const a of ['x', 'y', 'cx', 'cy']) {
      const v = el.getAttribute(a)
      if (v !== null) expect(Number.isFinite(Number(v))).toBe(true)
    }
    expect(el.getAttribute('d') || '').not.toMatch(/NaN|Infinity/)
  }
}

describe('a period that holds a refund', () => {
  // Ads: 900 in July, a refund of 150 in August. The refund category nets -200.
  const REFUNDED: PlEntry[] = [
    e({ amount_rsd: 900, pl_category: 'Marketing', pl_subcategory: 'Ads', pl_date: '2026-07-10' }),
    e({ amount_rsd: -150, pl_category: 'Marketing', pl_subcategory: 'Ads', pl_date: '2026-08-10' }),
    e({ amount_rsd: 300, pl_category: 'General Business', pl_subcategory: 'Software', pl_date: '2026-08-12' }),
    e({ amount_rsd: -200, pl_category: 'Povracaj', pl_subcategory: 'Vracena oprema', pl_date: '2026-08-14' }),
  ]

  it('stacks no column for a category at or below zero, and measures nothing below the axis', () => {
    const { container } = render(deckFor('pl', REFUNDED, []))
    expect(screen.queryAllByTestId(/^band-Povracaj-/)).toHaveLength(0)
    // Marketing is drawn in July only: its August is a refund.
    expect(screen.getAllByTestId(/^band-Marketing-/)).toHaveLength(1)
    expect(screen.getAllByTestId(/^band-General Business-/)).toHaveLength(1)
    expectSaneGeometry(container)
  })

  it('draws nothing and says so when every figure is at or below zero', () => {
    const { container } = render(deckFor('pl', [
      e({ amount_rsd: -150, pl_category: 'Povracaj', pl_subcategory: 'Vracena oprema', pl_date: '2026-08-14' }),
      e({ amount_rsd: 0, pl_category: 'Nula', pl_subcategory: 'Nista', pl_date: '2026-08-15' }),
    ], []))
    expect(screen.getByText('Nema troškova u ovom periodu.')).toBeInTheDocument()
    expect(screen.queryAllByTestId(/^band-Povracaj-/)).toHaveLength(0)
    expectSaneGeometry(container)
  })

  it('shows the same period as percent of the month without a share above 100', () => {
    const { container } = render(deckFor('pl', REFUNDED, []))
    fireEvent.click(screen.getByLabelText('Prikaži kao % meseca'))
    expect(screen.queryAllByTestId(/^band-Povracaj-/)).toHaveLength(0)
    expectSaneGeometry(container)
  })

  it('paints a negative heatmap cell as nothing, the same as an empty one', () => {
    const { container } = render(deckFor('pl', REFUNDED, []))
    fireEvent.click(screen.getByText('Sve stavke'))
    // The cell's colour is a theme token in `style` (var() does not paint in
    // a fill attribute). Each read must find one: '' against '' proves nothing.
    const fill = (name: string) => (screen.getByTestId(name) as unknown as SVGElement).style.fill
    const refundMonth = fill('heat-cell-Ads-2026-08')
    const emptyMonth = fill('heat-cell-Software-2026-07')
    const boughtMonth = fill('heat-cell-Ads-2026-07')
    for (const f of [refundMonth, emptyMonth, boughtMonth]) expect(f).toMatch(/^var\(--/)
    expect(emptyMonth).toBe('var(--ink-a035)')
    expect(refundMonth).toBe(emptyMonth)
    expect(boughtMonth).not.toBe(emptyMonth)
    expectSaneGeometry(container)
  })

  it('gives a heatmap line that nets below zero no share of the total', () => {
    render(deckFor('pl', REFUNDED, []))
    fireEvent.click(screen.getByText('Sve stavke'))
    // The refund line is in the table with its minus; it has no share.
    const line = screen.getByTestId('heat-share-Vracena oprema')
    expect(line.textContent).toBe('')
    expect(screen.getByTestId('heat-share-Ads').textContent).toBe('71,4%')
  })

  it('draws the concentration curve to 100 over the lines above zero', () => {
    const { container } = render(deckFor('pl', REFUNDED, []))
    fireEvent.click(screen.getByText('Koncentracija'))
    expect(screen.queryByText('Vracena oprema')).not.toBeInTheDocument()
    expect(screen.getByText('Ads')).toBeInTheDocument()
    expectSaneGeometry(container)
  })

  it('draws no branch for a category at or below zero', () => {
    render(deckFor('pl', REFUNDED, []))
    fireEvent.click(screen.getByText('Sastav'))
    expect(screen.getByLabelText(/^Marketing,/)).toBeInTheDocument()
    expect(screen.queryByLabelText(/^Povracaj,/)).not.toBeInTheDocument()
  })
})

describe('the bridge when the period nets below zero', () => {
  const NET_REFUND: PlEntry[] = [
    e({ amount_rsd: -150, pl_category: 'Povracaj', pl_subcategory: 'Vracena oprema', pl_date: '2026-08-14' }),
  ]

  it('draws no bar for an end anchor at or below zero, and still prints its minus', () => {
    const { container } = render(deckFor('pl', NET_REFUND, PRIOR))
    fireEvent.click(screen.getByText('Most'))
    expect(screen.getByTestId('bridge-start')).toBeInTheDocument()
    expect(screen.queryByTestId('bridge-end')).not.toBeInTheDocument()
    expect(container.textContent).toContain('-150')
    expectSaneGeometry(container)
  })

  it('marks a truncated axis on an anchor that is drawn', () => {
    const big = (n: number, d: string) => e({ amount_rsd: n, pl_date: d })
    render(deckFor('pl', [big(101000, '2026-08-10')], [big(100000, '2026-06-10')]))
    fireEvent.click(screen.getByText('Most'))
    expect(screen.getByTestId('bridge-break-start')).toBeInTheDocument()
  })

  it('draws the end anchor when the period is above zero', () => {
    render(deckFor('pl', ROWS, PRIOR))
    fireEvent.click(screen.getByText('Most'))
    expect(screen.getByTestId('bridge-end')).toBeInTheDocument()
  })
})

describe('the folded Ostalo row of the heatmap', () => {
  it('adds only what its lines draw', () => {
    // Fourteen rows are kept; a fifteenth line nets below zero and a sixteenth is positive.
    const many: PlEntry[] = Array.from({ length: 14 }, (_, i) =>
      e({ amount_rsd: 1000 - i, pl_category: 'K', pl_subcategory: `Linija ${i}`, pl_date: '2026-08-02' }))
    many.push(e({ amount_rsd: 20, pl_category: 'K', pl_subcategory: 'Rep plus', pl_date: '2026-08-03' }))
    many.push(e({ amount_rsd: -500, pl_category: 'K', pl_subcategory: 'Rep minus', pl_date: '2026-08-04' }))
    const { container } = render(deckFor('pl', many, []))
    fireEvent.click(screen.getByText('Sve stavke'))
    // The folded cell is the 20 of the positive line, not 20 - 500; it is the
    // only cell of its row that is not empty, so the row carries 20 of the 13.929 drawn.
    expect(screen.getByTestId('heat-share-Ostalo').textContent).toBe('0,1%')
    // The printed total of the folded row is the signed net: 20 - 500.
    expect(container.textContent).toContain('-480')
    expect(screen.getByTestId('heat-cell-Ostalo-2026-08')).toBeInTheDocument()
  })
})
