import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ExpenseAnalysis from './ExpenseAnalysis'

/**
 * ─── A month of a spread bill in the export ─────────────────────────────────
 *
 * Each month is a child row of the bill and carries the bill's own number, so
 * twelve rows would read the same under `Broj dokumenta`; the export names
 * each by its place in the spread, `F-77 (3/12)`. A payroll row's parent is
 * not spread, and keeps its number.
 *
 * The mock setup of `ExpenseAnalysis.refund.render.test.tsx`, with an
 * `invoices` table that answers the filters `spreadPositions` uses. Every
 * firm and figure here is invented.
 */

jest.setTimeout(30000)

jest.mock('xlsx', () => {
  const sheets: { name: string; rows: any[] }[] = []
  return {
    utils: {
      book_new: () => ({}),
      json_to_sheet: (rows: any[]) => ({ __rows: rows }),
      book_append_sheet: (_wb: any, sheet: any, name: string) =>
        sheets.push({ name, rows: sheet.__rows }),
      sheet_to_json: () => [],
    },
    writeFile: () => {},
    read: () => ({ SheetNames: [], Sheets: {} }),
    __sheets: sheets,
  }
})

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

jest.mock('../contexts/CompaniesContext', () => {
  const state = {
    companies: [{ id: 'comp-1', name: 'Gradnja Primer doo', currency: 'RSD', currencies: ['RSD'] }],
    defaultCompany: { id: 'comp-1', name: 'Gradnja Primer doo', currency: 'RSD', currencies: ['RSD'] },
    showPicker: false, loading: false,
  }
  return { useCompanies: () => state }
})

jest.mock('../contexts/ProjectsContext', () => {
  const state = { projects: [], loading: false }
  return { useProjects: () => state }
})

// `.in`, `.is`, `.order`, `.range`, and awaitable as it stands.
jest.mock('../supabase', () => {
  const make = (table: string) => {
    const tests: ((r: any) => boolean)[] = []
    let orderBy: string[] = []
    const rows = () => ((global as any).__db[table] || []).filter((r: any) => tests.every(t => t(r)))
    const sorted = () => [...rows()].sort((a: any, b: any) => {
      for (const c of orderBy) {
        if (a[c] < b[c]) return -1
        if (a[c] > b[c]) return 1
      }
      return 0
    })
    const chain: any = {
      select: () => chain,
      eq: (c: string, v: any) => { tests.push(r => r[c] === v); return chain },
      in: (c: string, v: any[]) => { tests.push(r => v.includes(r[c])); return chain },
      is: (c: string, v: any) => { tests.push(r => (r[c] ?? null) === v); return chain },
      gte: (c: string, v: any) => { tests.push(r => r[c] >= v); return chain },
      lte: (c: string, v: any) => { tests.push(r => r[c] <= v); return chain },
      not: () => chain,
      order: (c: string) => { orderBy = [...orderBy, c]; return chain },
      limit: () => chain,
      range: (lo: number, hi: number) => Promise.resolve({ data: sorted().slice(lo, hi + 1), count: rows().length, error: null }),
      then: (res: any, rej: any) => Promise.resolve({ data: rows(), count: rows().length, error: null }).then(res, rej),
    }
    return chain
  }
  return { supabase: { from: (table: string) => make(table), rpc: () => Promise.resolve({ data: null, error: null }) } }
})

const sheets = () => (jest.requireMock('xlsx') as any).__sheets as { name: string; rows: any[] }[]

const MARCH = '2026-03-10'
const month = (m: number) => `2026-${String(m).padStart(2, '0')}-10`

const entry = (id: string, rsd: number) => ({
  id, company_id: 'comp-1', tx_type: 'invoice_expense', source: 'invoice',
  pl_date: MARCH, pl_category: 'Softver', pl_subcategory: 'Licence', department: 'Uprava',
  project_id: null, project_name: null,
  amount: rsd, amount_rsd: rsd, amount_eur: rsd / 117,
})

const invoice = (id: string, number: string, day: string, over: Record<string, any> = {}) => ({
  id, invoice_number: number, invoice_date: day, parent_invoice_id: null, spread_months: null,
  deleted_at: null, amount: 10000, currency: 'RSD', note: null, cf_type: 'recurring',
  partners: { name: 'Hosting Primer doo' }, companies: { name: 'Gradnja Primer doo' },
  ...over,
})

beforeEach(() => {
  sheets().length = 0
  // Three months of a bill spread over twelve, and one payroll row.
  ;(global as any).__db = {
    v_pl_entries: [
      entry('s-1', 10000),
      entry('s-2', 10000),
      entry('s-3', 10000),
      entry('pay-a', 90000),
    ],
    invoices: [
      invoice('p-77', 'F-77', month(1), { spread_months: 12, amount: 120000 }),
      // Ids that sort the other way from the dates.
      invoice('s-3', 'F-77', month(1), { parent_invoice_id: 'p-77' }),
      invoice('s-2', 'F-77', month(2), { parent_invoice_id: 'p-77' }),
      invoice('s-1', 'F-77', month(3), { parent_invoice_id: 'p-77' }),
      invoice('pay', 'ZAR-01', month(1), { amount: 90000 }),
      invoice('pay-a', 'ZAR-01', month(1), { parent_invoice_id: 'pay', amount: 90000 }),
    ],
    transactions: [],
  }
})

it('names each month of a spread bill by its place in the spread', async () => {
  render(<ExpenseAnalysis />)
  const button = await screen.findByText('⬇ Izvezi')
  await waitFor(() => expect(screen.getByText('Softver', { selector: 'span' })).toBeInTheDocument())
  fireEvent.click(button)
  await waitFor(() => expect(sheets().some(s => s.name === 'Stavke')).toBe(true))
  const rows = sheets().find(s => s.name === 'Stavke')!.rows
  const docs = rows.map((r: any) => r['Broj dokumenta']).sort()
  expect(docs).toEqual(['F-77 (1/12)', 'F-77 (2/12)', 'F-77 (3/12)', 'ZAR-01'])
  const byDate = Object.fromEntries(rows.filter((r: any) => r['Iznos RSD'] === 10000).map((r: any) => [r['Datum'], r['Broj dokumenta']]))
  expect(byDate[month(1)]).toBe('F-77 (1/12)')
  expect(byDate[month(3)]).toBe('F-77 (3/12)')
})
