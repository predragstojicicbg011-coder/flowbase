import React from 'react'
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react'
import SefSalesInboxDialog from './SefSalesInboxDialog'

// The sales inbox and invoices whose turnover predates books start: the mark,
// "Zanemari", "Zanemari sve sa prometom pre …", the tab "Zanemarene" with
// "Vrati", the counts, and the proposals from the opening balance. The database
// is mocked. Invented data only.

const mockState = {
  rows: [] as any[],
  booksStart: null as any,
  canEdit: true,
  rpcs: [] as Array<[string, any]>,
  matches: {} as Record<string, any[]>,
  opening: [] as any[],
  rpcError: {} as Record<string, string>,
}

function mockQuery(table: string) {
  let inIds: string[] | null = null
  const result = () => {
    if (table === 'sef_inbox') return { data: mockState.rows, error: null }
    if (table === 'invoices' && inIds) return { data: mockState.opening.filter(i => inIds!.includes(i.id)), error: null }
    return { data: [], error: null }
  }
  const q: any = {}
  for (const m of ['select', 'eq', 'is', 'order', 'range', 'limit', 'update']) q[m] = () => q
  q.in = (_c: string, ids: string[]) => { inIds = ids; return q }
  q.maybeSingle = async () => ({ data: null, error: null })
  q.then = (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad)
  return q
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (t: string) => mockQuery(t),
    rpc: (fn: string, args: any) => {
      mockState.rpcs.push([fn, args])
      if (mockState.rpcError[fn]) return Promise.resolve({ data: null, error: { message: mockState.rpcError[fn] } })
      if (fn === 'books_start') return Promise.resolve({ data: mockState.booksStart, error: null })
      if (fn === 'sef_inbox_ignore') {
        let n = 0
        mockState.rows = mockState.rows.map(r => {
          if (!args.p_ids.includes(r.id) || r.state !== 'pending' || !(r.turnover_date < mockState.booksStart)) return r
          n += 1
          return { ...r, state: 'ignored', ignored_at: '2026-11-29T09:00:00Z', ignored_reason: 'Promet pre početka knjiga' }
        })
        return Promise.resolve({ data: n, error: null })
      }
      if (fn === 'sef_inbox_unignore') {
        let n = 0
        mockState.rows = mockState.rows.map(r => {
          if (!args.p_ids.includes(r.id) || r.state !== 'ignored') return r
          n += 1
          return { ...r, state: 'pending', ignored_at: null, ignored_reason: null }
        })
        return Promise.resolve({ data: n, error: null })
      }
      if (fn === 'opening_match') return Promise.resolve({ data: mockState.matches[args.p_number] ?? [], error: null })
      if (fn === 'sef_inbox_link_opening_row') {
        mockState.rows = mockState.rows.map(r => (r.id === args.p_id ? { ...r, state: 'imported', imported_at: '2026-11-29T09:00:00Z' } : r))
        return Promise.resolve({ data: null, error: null })
      }
      return Promise.resolve({ data: null, error: null })
    },
    functions: { invoke: jest.fn() },
    storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://x/signed' }, error: null }) }) },
  },
}))
jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ canEdit: mockState.canEdit }) }))
jest.mock('./InvoiceDialog', () => () => null)
jest.mock('./PartnerDialog', () => () => null)

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, company_id: 'co1', sef_invoice_id: 500, document_number: `IF-${id}`, document_type: 'Invoice',
  customer_name: `Kupac ${id}`, customer_vat_number: '100000002', customer_registration_number: null,
  amount: 120000, currency: 'RSD', issue_date: '2026-10-20', due_date: '2026-11-15',
  sent_date: '2026-10-20T10:00:00Z', sef_status: 'Sent', sef_comment: null, state: 'pending',
  dismiss_reason: null, dismissed_at: null, imported_at: null, pdf_path: null,
  turnover_date: '2026-10-20', ignored_at: null, ignored_reason: null,
  ...over,
})

const rowEl = (c: HTMLElement, id: string) => c.querySelector(`[data-row="${id}"]`) as HTMLElement | null
const chip = (label: string) => screen.getByText(label, { selector: 'button span' }).closest('button') as HTMLElement
const chipCount = (label: string) => chip(label).querySelectorAll('span')[1].textContent

const show = async () => {
  const r = render(<SefSalesInboxDialog onClose={() => {}} onImported={() => {}} />)
  await screen.findByText('Kupac s1', { selector: 'span' })
  await act(async () => { await new Promise(res => setTimeout(res, 0)) })
  return r.container
}

beforeEach(() => {
  mockState.rows = [
    row('s1'),
    row('s2', { turnover_date: '2026-11-01' }),
    row('s3', { turnover_date: '2026-10-31', sef_status: 'Storno' }),
  ]
  mockState.booksStart = '2026-11-01'
  mockState.canEdit = true
  mockState.rpcs = []
  mockState.matches = {}
  mockState.opening = []
  mockState.rpcError = {}
  jest.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => { (window.confirm as jest.Mock).mockRestore?.() })

describe('the sales inbox without books start', () => {
  it('marks nothing and offers nothing', async () => {
    mockState.booksStart = null
    const c = await show()
    expect(c.querySelector('[data-before-books]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Zanemari' })).toBeNull()
    expect(c.querySelector('[data-before-books-bar]')).toBeNull()
    expect(mockState.rpcs.some(([fn]) => fn === 'opening_match')).toBe(false)
    expect(chipCount('Zanemarene')).toBe('0')
  })
})

describe('the sales inbox with books start 01.11.2026', () => {
  it('marks the waiting rows before it, voided ones too, and not the first day', async () => {
    const c = await show()
    expect(within(rowEl(c, 's1')!).getByText('Promet pre 01.11.2026')).toBeInTheDocument()
    expect(within(rowEl(c, 's3')!).getByText('Promet pre 01.11.2026')).toBeInTheDocument()
    expect(rowEl(c, 's2')!.querySelector('[data-before-books]')).toBeNull()
    expect(within(rowEl(c, 's1')!).getByRole('button', { name: 'Zanemari' })).toBeInTheDocument()
    expect(within(rowEl(c, 's2')!).queryByRole('button', { name: 'Zanemari' })).toBeNull()
  })

  it('ignores all marked rows after the confirmation, and they leave the waiting count', async () => {
    const c = await show()
    expect(chipCount('Na čekanju')).toBe('3')
    fireEvent.click(screen.getByRole('button', { name: 'Zanemari sve sa prometom pre 01.11.2026' }))
    await screen.findByText('Zanemareno: 2 fakture. Nalaze se u kartici „Zanemarene“.')
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/^Zanemariti 2 fakture sa prometom pre 01\.11\.2026\?/))
    expect(mockState.rpcs.filter(([fn]) => fn === 'sef_inbox_ignore')).toEqual([['sef_inbox_ignore', { p_ids: ['s1', 's3'] }]])
    expect(chipCount('Na čekanju')).toBe('1')
    expect(chipCount('Zanemarene')).toBe('2')
    expect(rowEl(c, 's2')).not.toBeNull()
  })

  it('ignores one row', async () => {
    const c = await show()
    fireEvent.click(within(rowEl(c, 's1')!).getByRole('button', { name: 'Zanemari' }))
    await screen.findByText('Zanemareno: 1 faktura. Nalaze se u kartici „Zanemarene“.')
    expect(mockState.rpcs.filter(([fn]) => fn === 'sef_inbox_ignore')).toEqual([['sef_inbox_ignore', { p_ids: ['s1'] }]])
    expect(rowEl(c, 's1')).toBeNull()
  })

  it('lists an ignored row under Zanemarene with Vrati and nothing to book, and puts it back', async () => {
    mockState.rows = [row('s1'), row('i1', { state: 'ignored', ignored_at: '2026-11-28T09:00:00Z', ignored_reason: 'Promet pre početka knjiga' })]
    const c = await show()
    expect(chipCount('Na čekanju')).toBe('1')
    expect(chipCount('Sve')).toBe('2')
    fireEvent.click(chip('Zanemarene'))
    const r = rowEl(c, 'i1')!
    expect(within(r).getByText('Zanemarena 28.11.2026: Promet pre početka knjiga')).toBeInTheDocument()
    for (const name of ['Proknjiži', 'Odbij', 'Vrati u red', 'Zanemari', 'Poveži sa postojećom']) {
      expect(within(r).queryByRole('button', { name })).toBeNull()
    }
    fireEvent.click(within(r).getByRole('button', { name: 'Vrati' }))
    await screen.findByText('Faktura je vraćena među one koje čekaju.')
    expect(mockState.rpcs.filter(([fn]) => fn === 'sef_inbox_unignore')).toEqual([['sef_inbox_unignore', { p_ids: ['i1'] }]])
    expect(chipCount('Zanemarene')).toBe('0')
    expect(chipCount('Na čekanju')).toBe('2')
  })

  it('clears the green notice when another action starts', async () => {
    mockState.rows = [row('s1'), row('d1', { state: 'dismissed', dismiss_reason: 'Greška', dismissed_at: '2026-10-25T10:00:00Z' })]
    const c = await show()
    fireEvent.click(within(rowEl(c, 's1')!).getByRole('button', { name: 'Zanemari' }))
    await screen.findByText('Zanemareno: 1 faktura. Nalaze se u kartici „Zanemarene“.')
    fireEvent.click(chip('Odbijene'))
    fireEvent.click(within(rowEl(c, 'd1')!).getByRole('button', { name: 'Vrati u red' }))
    await waitFor(() => expect(screen.queryByText('Zanemareno: 1 faktura. Nalaze se u kartici „Zanemarene“.')).toBeNull())
  })

  it('shows a refused link after a Serbian lead', async () => {
    mockState.matches = { 'IF-s1': [{ invoice_id: 'o9', sure: true }] }
    mockState.opening = [{ id: 'o9', invoice_number: 'IF-9/2026', invoice_date: '2026-10-20', amount: 120000, currency: 'RSD' }]
    mockState.rpcError.sef_inbox_link_opening_row = 'Ta faktura iz početnog stanja već ima svoju fakturu sa SEF-a. Ništa nije promenjeno.'
    const c = await show()
    const p = await within(rowEl(c, 's1')!).findByText('Predlog: faktura IF-9/2026 iz početnog stanja')
    fireEvent.click(within(p.closest('[data-proposal]') as HTMLElement).getByRole('button', { name: 'Poveži sa početnim stanjem' }))
    expect(await within(rowEl(c, 's1')!).findByRole('alert')).toHaveTextContent('Povezivanje nije uspelo: Ta faktura iz početnog stanja već ima svoju fakturu sa SEF-a. Ništa nije promenjeno.')
    expect(rowEl(c, 's1')).not.toBeNull()
  })

  it('proposes an opening-balance invoice and links it through the function that checks it again', async () => {
    mockState.matches = { 'IF-s1': [{ invoice_id: 'o9', sure: false }], 'IF-s3': [{ invoice_id: 'o8', sure: true }] }
    mockState.opening = [
      { id: 'o9', invoice_number: 'IF-9/2026', invoice_date: '2026-10-20', amount: 100000, currency: 'RSD' },
      { id: 'o8', invoice_number: 'IF-8/2026', invoice_date: '2026-10-21', amount: 120000, currency: 'RSD' },
    ]
    const c = await show()
    const asked = mockState.rpcs.filter(([fn]) => fn === 'opening_match').map(([, a]) => a)
    expect(asked.find(a => a.p_number === 'IF-s1')).toEqual({
      p_company: 'co1', p_direction: 'sales', p_vat: '100000002', p_number: 'IF-s1',
      p_doc_type: 'Invoice', p_amount: 120000, p_currency: 'RSD',
    })
    const p = await within(rowEl(c, 's1')!).findByText('Predlog: faktura IF-9/2026 iz početnog stanja')
    // A voided invoice is never asked about, and never offered a link.
    expect(asked.map(a => a.p_number)).toEqual(['IF-s1'])
    expect(rowEl(c, 's3')!.querySelector('[data-proposal]')).toBeNull()
    fireEvent.click(within(p.closest('[data-proposal]') as HTMLElement).getByRole('button', { name: 'Poveži sa početnim stanjem' }))
    await screen.findByText('Povezano: faktura sa SEF-a je sada dokument fakture IF-9/2026 iz početnog stanja.')
    expect(mockState.rpcs.filter(([fn]) => fn === 'sef_inbox_link_opening_row')).toEqual([['sef_inbox_link_opening_row', { p_id: 's1', p_invoice_id: 'o9' }]])
    expect(mockState.rpcs.some(([fn]) => fn === 'sef_inbox_mark_imported')).toBe(false)
    await waitFor(() => expect(rowEl(c, 's1')).toBeNull())
    expect(chipCount('Proknjižene')).toBe('1')
  })
})

describe('a manager in the sales inbox', () => {
  it('sees the mark but no Zanemari, no header action, no Vrati, no proposals', async () => {
    mockState.canEdit = false
    mockState.matches = { 'IF-s1': [{ invoice_id: 'o9', sure: true }] }
    mockState.opening = [{ id: 'o9', invoice_number: 'IF-9/2026', invoice_date: '2026-10-20', amount: 120000, currency: 'RSD' }]
    mockState.rows = [row('s1'), row('i1', { state: 'ignored', ignored_at: '2026-11-28T09:00:00Z', ignored_reason: 'Promet pre početka knjiga' })]
    const c = await show()
    expect(within(rowEl(c, 's1')!).getByText('Promet pre 01.11.2026')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Zanemari' })).toBeNull()
    expect(c.querySelector('[data-before-books-bar]')).toBeNull()
    expect(mockState.rpcs.some(([fn]) => fn === 'opening_match')).toBe(false)
    fireEvent.click(chip('Zanemarene'))
    expect(within(rowEl(c, 'i1')!).queryByRole('button', { name: 'Vrati' })).toBeNull()
  })
})
