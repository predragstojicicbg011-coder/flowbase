import React from 'react'
import { render, screen } from '@testing-library/react'
import { buildEntryItems, CF_BADGES, DRILL_CAP, EntryRow, type EntryItem } from './EntriesModal'
import { DisplayCurrencyProvider } from '../contexts/DisplayCurrencyContext'

// The module imports the real Supabase client for `useEntryEditor`, and the
// two dialogs it opens drag in half the app. None of that is needed to test
// `buildEntryItems`, which takes its client as an argument precisely so it can
// be driven by the stub below.
jest.mock('../supabase', () => ({ supabase: {} }))
jest.mock('./TransactionDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('./InvoiceDialog', () => ({ __esModule: true, default: () => null }))

/**
 * A client that answers `.from(t).select(…).in('id', ids)` out of a lookup,
 * returning the rows in the order the ids were asked for — which is how a real
 * `.in()` behaves least helpfully: it promises no ordering at all.
 */
const stubClient = (byId: Record<string, any>) => ({
  from: (_table: string) => ({
    select: (_cols: string) => ({
      in: (_col: string, ids: string[]) =>
        Promise.resolve({ data: ids.map(id => byId[id]).filter(Boolean), error: null }),
    }),
  }),
})

const day = (n: number) => `2026-03-${String(n).padStart(2, '0')}`

/** 1,100 expense rows across March, ascending by date — as a paged read returns them. */
const ascendingMonth = () => {
  const rows: { id: string; source: string; pl_date: string }[] = []
  const tx: Record<string, any> = {}
  for (let i = 0; i < 1100; i++) {
    const id = `t${String(i).padStart(4, '0')}`
    const d = day(1 + Math.floor(i / 40))   // 40 rows a day, days 1–28
    rows.push({ id, source: 'transaction', pl_date: d })
    tx[id] = {
      id, transaction_date: d, amount: 100, amount_rsd: 100, currency: 'RSD',
      pl_category: 'Opex', department: 'Sales', expense_description: 'Ads',
      cf_type: null, note: null, partners: { name: `Vendor ${i}` },
    }
  }
  return { rows, tx }
}

describe('building the entries behind a drill-down', () => {
  it('keeps the newest rows when the input arrives oldest-first', async () => {
    const { rows, tx } = ascendingMonth()

    const { items, total, capped } = await buildEntryItems(rows, stubClient(tx))

    expect(total).toBe(1100)
    expect(capped).toBe(true)
    expect(items).toHaveLength(DRILL_CAP)

    // The regression: slicing before sorting kept rows 0–299, which are the
    // 1st to the 8th of the month, and then sorted those newest-first so the
    // list looked right while missing the last three weeks entirely.
    expect(items[0].date).toBe(day(28))
    expect(items[items.length - 1].date).toBe(day(21))
    expect(items.map(i => i.date)).not.toContain(day(1))
    expect(items.map(i => i.id)).toContain('t1099')
    expect(items.map(i => i.id)).not.toContain('t0000')
  })

  it('titles a row with no partner by its note rather than a dash', async () => {
    const tx = { n1: { id: 'n1', transaction_date: day(3), amount: 5, amount_rsd: 5, currency: 'RSD',
      pl_category: 'Opex', department: 'Sales', cf_type: null, note: 'Kafa za sastanak', partners: null } }
    const { items } = await buildEntryItems([{ id: 'n1', source: 'transaction', pl_date: day(3) }], stubClient(tx))
    expect(items[0].title).toBe('Kafa za sastanak')
  })

  it('returns the list newest-first', async () => {
    const { rows, tx } = ascendingMonth()
    const { items } = await buildEntryItems(rows, stubClient(tx))
    const dates = items.map(i => i.date)
    expect([...dates].sort().reverse()).toEqual(dates)
  })

  it('does not reorder the caller array', async () => {
    const { rows, tx } = ascendingMonth()
    const before = rows.map(r => r.id)
    await buildEntryItems(rows, stubClient(tx))
    expect(rows.map(r => r.id)).toEqual(before)
  })

  it('interleaves invoices and transactions by date', async () => {
    const rows = [
      { id: 'a', source: 'transaction', pl_date: day(1) },
      { id: 'b', source: 'invoice', pl_date: day(2) },
      { id: 'c', source: 'transaction', pl_date: day(3) },
    ]
    const client = stubClient({
      a: { id: 'a', transaction_date: day(1), amount: 1, amount_rsd: 1, currency: 'RSD', partners: null },
      b: { id: 'b', invoice_date: day(2), invoice_number: 'INV-1', amount: 2, amount_rsd: 2, currency: 'RSD', partners: null },
      c: { id: 'c', transaction_date: day(3), amount: 3, amount_rsd: 3, currency: 'RSD', partners: null },
    })

    const { items, capped } = await buildEntryItems(rows, client)

    expect(capped).toBe(false)
    expect(items.map(i => i.id)).toEqual(['c', 'b', 'a'])
    expect(items[1].edit).toEqual({ table: 'invoices', id: 'b' })
  })

  it('reports an uncapped list as the whole list', async () => {
    const rows = [{ id: 'a', source: 'transaction', pl_date: day(1) }]
    const client = stubClient({
      a: { id: 'a', transaction_date: day(1), amount: 1, amount_rsd: 1, currency: 'RSD', partners: null },
    })
    const { items, total, capped } = await buildEntryItems(rows, client)
    expect(total).toBe(1)
    expect(capped).toBe(false)
    expect(items).toHaveLength(1)
  })
})

describe('an entry row', () => {
  const item: EntryItem = {
    id: 'x', title: 'Telekom Srbija', date: '2026-03-04',
    amount: 100, currency: 'EUR', amount_rsd: 11720, amount_eur: 100,
    edit: { table: 'transactions', id: 'x' },
  }

  it('leads with the display-currency figure and keeps the original beneath it', () => {
    render(<EntryRow item={item} onEdit={() => {}} />)
    expect(screen.getByText('11.720,00 RSD')).toBeInTheDocument()
    expect(screen.getByText('100,00 EUR')).toBeInTheDocument()
  })

  it('prints the EUR figure once, not twice, when the viewer reads EUR', () => {
    render(<DisplayCurrencyProvider initial="EUR"><EntryRow item={item} onEdit={() => {}} /></DisplayCurrencyProvider>)
    expect(screen.getAllByText('100,00 EUR')).toHaveLength(1)
    expect(screen.queryByText(/RSD/)).not.toBeInTheDocument()
  })

  it('falls back to the original amount where the row has no figure in the display currency', () => {
    render(<DisplayCurrencyProvider initial="EUR">
      <EntryRow item={{ ...item, currency: 'RSD', amount: 5000, amount_rsd: 5000, amount_eur: null }} onEdit={() => {}} />
    </DisplayCurrencyProvider>)
    expect(screen.getByText('5.000,00 RSD')).toBeInTheDocument()
  })
})

describe('a refund row in the drill-down', () => {
  const base: EntryItem = {
    id: 'r1', title: 'Hosting Primer doo', date: '2026-03-04', path: 'Operating Expenses / Administration', note: null,
    amount: -1199.22, currency: 'RSD', amount_rsd: -1199.22, amount_eur: -10.23,
    txType: 'direct', txSubtype: 'expense',
    edit: { table: 'transactions', id: 'r1' },
  }
  const show = (item: EntryItem) => render(<EntryRow item={item} onEdit={() => {}} />)

  it('prints its minus in the in colour and carries the Povraćaj tag', () => {
    show(base)
    const figure = screen.getByText('-1.199,22 RSD')
    expect(figure.style.color).toBe('var(--green)')
    expect(screen.getByText('Povraćaj')).toBeInTheDocument()
  })

  it('leaves a positive transaction in the cost red with no tag', () => {
    show({ ...base, amount: 80, amount_rsd: 80, amount_eur: 0.68 })
    expect(screen.getByText('80,00 RSD').style.color).toBe('var(--red)')
    expect(screen.queryByText('Povraćaj')).not.toBeInTheDocument()
  })

  it('prints the minus of a credit note and gives it no tag', () => {
    show({ ...base, txType: undefined, txSubtype: undefined, edit: { table: 'invoices', id: 'r1' } })
    const figure = screen.getByText('-1.199,22 RSD')
    expect(figure.style.color).toBe('var(--red)')
    expect(screen.queryByText('Povraćaj')).not.toBeInTheDocument()
  })

  it('does not tag a negative row whose subtype is missing', () => {
    show({ ...base, txSubtype: null })
    expect(screen.queryByText('Povraćaj')).not.toBeInTheDocument()
  })

  it('does not tag a negative revenue or a negative invoice payment', () => {
    const { unmount } = show({ ...base, txSubtype: 'revenue' })
    expect(screen.queryByText('Povraćaj')).not.toBeInTheDocument()
    unmount()
    show({ ...base, txType: 'invoice_payment' })
    expect(screen.queryByText('Povraćaj')).not.toBeInTheDocument()
  })

  it('keeps the Refund. badge of a reimbursable row next to the new tag', () => {
    show({ ...base, badges: [CF_BADGES.reimbursable] })
    expect(screen.getByText('Refund.')).toBeInTheDocument()
    expect(screen.getByText('Povraćaj')).toBeInTheDocument()
  })

  it('keeps the Refund. badge of a positive reimbursable row without the tag', () => {
    show({ ...base, amount: 80, amount_rsd: 80, badges: [CF_BADGES.reimbursable] })
    expect(screen.getByText('Refund.')).toBeInTheDocument()
    expect(screen.queryByText('Povraćaj')).not.toBeInTheDocument()
  })

  it('reads the kind of a transaction from the select and carries it on the item', async () => {
    const seen: string[] = []
    const row = {
      id: 'a', type: 'direct', tx_subtype: null, transaction_date: day(1), amount: -5, amount_rsd: -5,
      currency: 'RSD', partners: null,
    }
    const client = {
      from: () => ({
        select: (cols: string) => {
          seen.push(cols)
          return { in: () => Promise.resolve({ data: [row], error: null }) }
        },
      }),
    }
    const { items } = await buildEntryItems([{ id: 'a', source: 'transaction', pl_date: day(1) }], client)
    expect(seen[0]).toMatch(/\btype\b/)
    expect(seen[0]).toMatch(/tx_subtype/)
    // Passed straight through: a missing subtype is not turned into an expense.
    expect(items[0].txType).toBe('direct')
    expect(items[0].txSubtype).toBeNull()
  })
})

/**
 * A client over several tables that answers `.in`, `.is`, `.order` and
 * `.range`, and is awaitable as it stands: what `buildEntryItems` and
 * `spreadPositions` ask of it.
 */
const tablesClient = (tables: Record<string, Record<string, any>[]>) => ({
  from: (table: string) => {
    let out = [...(tables[table] || [])]
    let orderBy: string[] = []
    const q: any = {
      select: () => q,
      in: (col: string, vals: any[]) => { out = out.filter(r => vals.includes(r[col])); return q },
      is: (col: string, val: any) => { out = out.filter(r => (r[col] ?? null) === val); return q },
      order: (col: string) => { orderBy = [...orderBy, col]; return q },
      range: (from: number, to: number) => {
        const sorted = [...out].sort((a, b) => {
          for (const c of orderBy) {
            if (a[c] < b[c]) return -1
            if (a[c] > b[c]) return 1
          }
          return 0
        })
        return Promise.resolve({ data: sorted.slice(from, to + 1), error: null })
      },
      then: (f: any, r: any) => Promise.resolve({ data: out, error: null }).then(f, r),
    }
    return q
  },
})

describe('a month of a spread cost in the drill-down', () => {
  const share = (id: string, date: string) => ({
    id, parent_invoice_id: 'p-77', invoice_number: 'F-77', invoice_date: date,
    amount: 10000, amount_rsd: 10000, amount_eur: 85.47, currency: 'RSD', spread_months: null, deleted_at: null,
    pl_category: 'Softver', department: 'Uprava', partners: { name: 'Hosting Primer doo' },
  })
  const invoices = [
    {
      id: 'p-77', parent_invoice_id: null, invoice_number: 'F-77', invoice_date: '2027-01-31',
      amount: 120000, amount_rsd: 120000, amount_eur: 1025.64, currency: 'RSD', spread_months: 12, deleted_at: null,
      partners: { name: 'Hosting Primer doo' },
    },
    share('c-1', '2027-01-31'),
    share('c-3', '2027-03-31'),
    share('c-2', '2027-02-28'),
  ]

  it('names the month it is, and edits the invoice it came from', async () => {
    const { items } = await buildEntryItems(
      [{ id: 'c-3', source: 'invoice', pl_date: '2027-03-31' }], tablesClient({ invoices }))

    expect(items).toHaveLength(1)
    expect(items[0].id).toBe('c-3')
    expect(items[0].date).toBe('2027-03-31')
    expect(items[0].badges!.map(b => b.label)).toEqual(['Faktura F-77 (3/12)'])
    // A month is regenerated on every save of its invoice, so an edit made to
    // it would be overwritten: the edit opens the invoice.
    expect(items[0].edit).toEqual({ table: 'invoices', id: 'p-77' })
  })

  it('leaves a payroll row as it was: its parent is not spread', async () => {
    const payroll = [
      { id: 'pay-1', parent_invoice_id: null, invoice_number: 'ZAR-2027-01', invoice_date: '2027-01-31',
        amount: 90000, amount_rsd: 90000, currency: 'RSD', spread_months: null, deleted_at: null, partners: null },
      { id: 'pay-1-a', parent_invoice_id: 'pay-1', invoice_number: 'ZAR-2027-01', invoice_date: '2027-01-31',
        amount: 30000, amount_rsd: 30000, currency: 'RSD', spread_months: null, deleted_at: null, partners: null },
    ]
    const { items } = await buildEntryItems(
      [{ id: 'pay-1-a', source: 'invoice', pl_date: '2027-01-31' }], tablesClient({ invoices: payroll }))

    expect(items[0].badges!.map(b => b.label)).toEqual(['ZAR-2027-01'])
    expect(items[0].edit).toEqual({ table: 'invoices', id: 'pay-1-a' })
  })

  it('asks for the parent with the invoice', async () => {
    const seen: string[] = []
    const client = {
      from: () => ({
        select: (c: string) => { seen.push(c); return { in: () => Promise.resolve({ data: [], error: null }) } },
      }),
    }
    await buildEntryItems([{ id: 'b', source: 'invoice', pl_date: day(1) }], client)
    expect(seen[0]).toMatch(/parent_invoice_id/)
  })
})
