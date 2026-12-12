import { spreadPositions, withSpreadPosition } from './spreadPosition'

/**
 * A client over one `invoices` table that answers the filters the function
 * uses: `.in`, `.is`, `.order` and `.range`, and is awaitable without a
 * range. Every query is recorded, so a test can see what was asked.
 */
const stubInvoices = (rows: Record<string, any>[]) => {
  const asked: { cols: string; filters: string[] }[] = []
  const client = {
    from: (_table: string) => {
      let out = [...rows]
      const filters: string[] = []
      let orderBy: string[] = []
      const q: any = {
        select: (cols: string) => { asked.push({ cols, filters }); return q },
        in: (col: string, vals: any[]) => { filters.push(`in:${col}`); out = out.filter(r => vals.includes(r[col])); return q },
        is: (col: string, val: any) => { filters.push(`is:${col}`); out = out.filter(r => (r[col] ?? null) === val); return q },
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
  }
  return { client, asked }
}

const PARENT = { id: 'p-1', parent_invoice_id: null, invoice_date: '2027-01-31', spread_months: 12, deleted_at: null }
const child = (id: string, date: string, over: Record<string, any> = {}) =>
  ({ id, parent_invoice_id: 'p-1', invoice_date: date, spread_months: null, deleted_at: null, ...over })

describe('a month\'s share and its place in the spread', () => {
  it('numbers the shares by date, whatever their ids, out of the parent\'s months', async () => {
    const { client } = stubInvoices([
      PARENT,
      // Ids that sort the other way from the dates.
      child('c-z', '2027-01-31'),
      child('c-a', '2027-03-31'),
      child('c-m', '2027-02-28'),
    ])
    const pos = await spreadPositions(client, ['c-a', 'c-z', 'c-m'])
    expect(pos.get('c-z')).toEqual({ parentId: 'p-1', seq: 1, of: 12 })
    expect(pos.get('c-m')).toEqual({ parentId: 'p-1', seq: 2, of: 12 })
    expect(pos.get('c-a')).toEqual({ parentId: 'p-1', seq: 3, of: 12 })
  })

  it('gives a payroll row no place: its parent is not spread', async () => {
    const { client } = stubInvoices([
      { id: 'pay-1', parent_invoice_id: null, invoice_date: '2027-01-31', spread_months: null, deleted_at: null },
      { id: 'pay-1-a', parent_invoice_id: 'pay-1', invoice_date: '2027-01-31', spread_months: null, deleted_at: null },
    ])
    const pos = await spreadPositions(client, ['pay-1-a'])
    expect(pos.has('pay-1-a')).toBe(false)
    expect(pos.size).toBe(0)
  })

  it('gives an invoice with no parent no place', async () => {
    const { client, asked } = stubInvoices([PARENT])
    const pos = await spreadPositions(client, ['p-1'])
    expect(pos.size).toBe(0)
    // Nothing to number: neither the parents nor the siblings are read.
    expect(asked).toHaveLength(1)
  })

  it('counts only live siblings', async () => {
    const { client, asked } = stubInvoices([
      PARENT,
      child('c-1', '2027-01-31', { deleted_at: '2027-02-01T00:00:00Z' }),
      child('c-2', '2027-02-28'),
      child('c-3', '2027-03-31'),
    ])
    const pos = await spreadPositions(client, ['c-3'])
    expect(pos.get('c-3')).toEqual({ parentId: 'p-1', seq: 2, of: 12 })
    expect(asked.some(a => a.filters.includes('in:parent_invoice_id') && a.filters.includes('is:deleted_at'))).toBe(true)
  })

  it('reads nothing for no ids', async () => {
    const { client, asked } = stubInvoices([PARENT])
    const pos = await spreadPositions(client, [])
    expect(pos.size).toBe(0)
    expect(asked).toHaveLength(0)
  })
})

describe('a document number with its place', () => {
  it('appends the place to the number', () => {
    expect(withSpreadPosition('F-77', { parentId: 'p', seq: 3, of: 12 })).toBe('F-77 (3/12)')
  })

  it('gives the place alone when there is no number', () => {
    expect(withSpreadPosition(null, { parentId: 'p', seq: 3, of: 12 })).toBe('(3/12)')
  })
})
