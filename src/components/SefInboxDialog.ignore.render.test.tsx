import React from 'react'
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import SefInboxDialog from './SefInboxDialog'

// The purchase inbox and invoices whose turnover predates books start: the
// mark, "Zanemari", "Zanemari sve sa prometom pre …", the tab "Zanemarene"
// with "Vrati", the counts, and the proposals from the opening balance. The
// database is mocked; nothing here calls SEF. Invented data only.

const mockState = {
  rows: [] as any[],
  booksStart: null as any,
  booksStartError: null as any,
  canEdit: true,
  rpcs: [] as Array<[string, any]>,
  matches: {} as Record<string, any[]>,
  opening: [] as any[],
  rpcError: {} as Record<string, string>,
  invoked: [] as any[],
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
  q.maybeSingle = async () => result()
  q.single = async () => result()
  q.then = (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad)
  return q
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (t: string) => mockQuery(t),
    rpc: (fn: string, args: any) => {
      mockState.rpcs.push([fn, args])
      if (mockState.rpcError[fn] === '__throw__') return Promise.reject(new Error('Failed to fetch'))
      if (mockState.rpcError[fn]) return Promise.resolve({ data: null, error: { message: mockState.rpcError[fn] } })
      if (fn === 'books_start') {
        return Promise.resolve(mockState.booksStartError
          ? { data: null, error: { message: mockState.booksStartError } }
          : { data: mockState.booksStart, error: null })
      }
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
      return Promise.resolve({ data: [{ date_from: '1900-01-01' }], error: null })
    },
    functions: { invoke: (...a: any[]) => { mockState.invoked.push(a); return Promise.resolve({ data: null, error: null }) } },
  },
}))
jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ canEdit: mockState.canEdit }) }))
jest.mock('./InvoiceDialog', () => () => null)
jest.mock('./PartnerDialog', () => () => null)

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, company_id: 'co1', sef_invoice_id: Number(id.replace(/\D/g, '')) || 1, document_number: `F-${id}`, document_type: 'Invoice',
  supplier_name: `Dobavljač ${id}`, supplier_vat_number: '100000001', supplier_registration_number: null,
  amount: 1200, currency: 'RSD', delivery_date: '2026-10-01', due_date: '2026-10-15',
  sent_date: '2026-10-02T10:00:00Z', sef_status: 'New', state: 'pending',
  dismiss_reason: null, dismissed_at: null, imported_at: null,
  ubl_fetched_at: null, pdf_path: null,
  sef_decision: null, sef_decision_comment: null, sef_decided_at: null, sef_decided_by_name: null,
  turnover_date: '2026-10-01', ignored_at: null, ignored_reason: null,
  ...over,
})

const rowEl = (c: HTMLElement, id: string) => c.querySelector(`[data-row="${id}"]`) as HTMLElement | null
const chip = (label: string) => screen.getByText(label, { selector: 'button span' }).closest('button') as HTMLElement
const chipCount = (label: string) => chip(label).querySelectorAll('span')[1].textContent

const show = async (first = 'Dobavljač a1') => {
  const r = render(<SefInboxDialog onClose={() => {}} onImported={() => {}} />)
  await screen.findByText(first)
  // The proposals answer after the list; let it land.
  await act(async () => { await new Promise(res => setTimeout(res, 0)) })
  return r.container
}

beforeEach(() => {
  mockState.rows = [
    row('a1'),                                        // before books start
    row('a2', { turnover_date: '2026-11-05' }),       // after
    row('a3', { turnover_date: '2026-10-31' }),       // the day before
    row('a4', { turnover_date: null }),               // no turnover known
    row('d1', { state: 'dismissed', dismiss_reason: 'Duplikat', dismissed_at: '2026-10-20T10:00:00Z', turnover_date: '2026-09-01' }),
  ]
  mockState.booksStart = '2026-11-01'
  mockState.booksStartError = null
  mockState.canEdit = true
  mockState.rpcs = []
  mockState.matches = {}
  mockState.opening = []
  mockState.rpcError = {}
  mockState.invoked = []
  jest.spyOn(window, 'confirm').mockReturnValue(true)
})
afterEach(() => { (window.confirm as jest.Mock).mockRestore?.() })

describe('without books start', () => {
  it('marks nothing, offers nothing, and asks no proposals', async () => {
    mockState.booksStart = null
    const c = await show()
    expect(c.querySelector('[data-before-books]')).toBeNull()
    expect(screen.queryByText('Zanemari')).not.toBeInTheDocument()
    expect(screen.queryByText(/Zanemari sve/)).not.toBeInTheDocument()
    expect(mockState.rpcs.some(([fn]) => fn === 'opening_match')).toBe(false)
    // The tab is there, empty.
    expect(chipCount('Zanemarene')).toBe('0')
  })

  it('treats an unreadable books start as unset and says so', async () => {
    mockState.booksStart = '2026-11-01'
    mockState.booksStartError = 'permission denied'
    const c = await show()
    expect(c.querySelector('[data-before-books]')).toBeNull()
    expect(screen.getByText(/Početak knjiga nije mogao da se pročita: permission denied Fakture sa prometom pre početka knjiga zato nisu označene\./)).toBeInTheDocument()
  })
})

describe('with books start 01.11.2026', () => {
  it('marks exactly the waiting rows whose turnover is before it', async () => {
    const c = await show()
    expect(within(rowEl(c, 'a1')!).getByText('Promet pre 01.11.2026')).toBeInTheDocument()
    expect(within(rowEl(c, 'a3')!).getByText('Promet pre 01.11.2026')).toBeInTheDocument()
    expect(rowEl(c, 'a2')!.querySelector('[data-before-books]')).toBeNull()
    expect(rowEl(c, 'a4')!.querySelector('[data-before-books]')).toBeNull()
    expect(within(rowEl(c, 'a1')!).getByRole('button', { name: 'Zanemari' })).toBeInTheDocument()
    expect(within(rowEl(c, 'a2')!).queryByRole('button', { name: 'Zanemari' })).toBeNull()
    expect(within(rowEl(c, 'a4')!).queryByRole('button', { name: 'Zanemari' })).toBeNull()
  })

  it('offers the header action with the count of marked rows', async () => {
    const c = await show()
    const bar = c.querySelector('[data-before-books-bar]') as HTMLElement
    expect(bar).toHaveTextContent('Na čekanju: 2 fakture sa prometom pre početka knjiga.')
    expect(within(bar).getByRole('button', { name: 'Zanemari sve sa prometom pre 01.11.2026' })).toBeInTheDocument()
  })

  it('ignores one row, which leaves the waiting count and appears under Zanemarene', async () => {
    const c = await show()
    expect(chipCount('Na čekanju')).toBe('4')
    fireEvent.click(within(rowEl(c, 'a1')!).getByRole('button', { name: 'Zanemari' }))
    await screen.findByText('Zanemareno: 1 faktura. Nalaze se u kartici „Zanemarene“.')
    expect(mockState.rpcs.filter(([fn]) => fn === 'sef_inbox_ignore')).toEqual([['sef_inbox_ignore', { p_ids: ['a1'] }]])
    expect(rowEl(c, 'a1')).toBeNull()
    expect(chipCount('Na čekanju')).toBe('3')
    expect(chipCount('Zanemarene')).toBe('1')
    expect(c.querySelector('[data-before-books-bar]')).toHaveTextContent('Na čekanju: 1 faktura sa prometom pre početka knjiga.')
  })

  it('ignores all marked rows after a confirmation that names the count, and only those', async () => {
    const c = await show()
    fireEvent.click(screen.getByRole('button', { name: 'Zanemari sve sa prometom pre 01.11.2026' }))
    await screen.findByText('Zanemareno: 2 fakture. Nalaze se u kartici „Zanemarene“.')
    expect(window.confirm).toHaveBeenCalledWith(
      'Zanemariti 2 fakture sa prometom pre 01.11.2026?\n\nZanemarene fakture prelaze u karticu „Zanemarene“, ne utiču ni na šta i mogu da se vrate.')
    expect(mockState.rpcs.filter(([fn]) => fn === 'sef_inbox_ignore')).toEqual([['sef_inbox_ignore', { p_ids: ['a1', 'a3'] }]])
    expect(rowEl(c, 'a2')).not.toBeNull()
    expect(rowEl(c, 'a4')).not.toBeNull()
    expect(c.querySelector('[data-before-books-bar]')).toBeNull()
    expect(chipCount('Na čekanju')).toBe('2')
    expect(chipCount('Zanemarene')).toBe('2')
  })

  it('ignores nothing when the confirmation is declined', async () => {
    (window.confirm as jest.Mock).mockReturnValue(false)
    await show()
    fireEvent.click(screen.getByRole('button', { name: 'Zanemari sve sa prometom pre 01.11.2026' }))
    await act(async () => { await new Promise(res => setTimeout(res, 0)) })
    expect(mockState.rpcs.some(([fn]) => fn === 'sef_inbox_ignore')).toBe(false)
  })

  it('shows a refusal of the database on the row, as it came', async () => {
    mockState.rpcError.sef_inbox_ignore = 'Samo finansijski tim može da zanemari fakturu iz SEF sandučeta. Ništa nije promenjeno.'
    const c = await show()
    fireEvent.click(within(rowEl(c, 'a1')!).getByRole('button', { name: 'Zanemari' }))
    expect(await within(rowEl(c, 'a1')!).findByRole('alert')).toHaveTextContent('Samo finansijski tim može da zanemari fakturu iz SEF sandučeta. Ništa nije promenjeno.')
  })

  it('lists an ignored row under Zanemarene with its reason and Vrati, and nothing that opens it on SEF', async () => {
    mockState.rows = [
      row('a1'),
      row('i1', { state: 'ignored', ignored_at: '2026-11-28T09:00:00Z', ignored_reason: 'Promet pre početka knjiga', sef_status: 'Seen', ubl_fetched_at: '2026-10-03T08:00:00Z', pdf_path: null, pdf_kind: 'supplier_attachment' }),
    ]
    const c = await show()
    expect(rowEl(c, 'i1')).toBeNull()
    fireEvent.click(chip('Zanemarene'))
    const r = rowEl(c, 'i1')!
    expect(within(r).getByText('Zanemarena 28.11.2026: Promet pre početka knjiga')).toBeInTheDocument()
    expect(within(r).getByRole('button', { name: 'Vrati' })).toBeInTheDocument()
    for (const name of ['Otvori i proknjiži', 'Preuzmi PDF i priloge', 'Preuzmi račun sa SEF-a', 'Prihvati na SEF-u', 'Odbij na SEF-u', 'Vrati u red', 'Zanemari', 'Odbij']) {
      expect(within(r).queryByRole('button', { name })).toBeNull()
    }
    expect(r.querySelector('[data-before-books]')).toBeNull()
    expect(mockState.invoked).toEqual([])
  })

  it('puts an ignored row back with Vrati', async () => {
    mockState.rows = [row('a1'), row('i1', { state: 'ignored', ignored_at: '2026-11-28T09:00:00Z', ignored_reason: 'Promet pre početka knjiga' })]
    const c = await show()
    fireEvent.click(chip('Zanemarene'))
    fireEvent.click(within(rowEl(c, 'i1')!).getByRole('button', { name: 'Vrati' }))
    await screen.findByText('Faktura je vraćena među one koje čekaju.')
    expect(mockState.rpcs.filter(([fn]) => fn === 'sef_inbox_unignore')).toEqual([['sef_inbox_unignore', { p_ids: ['i1'] }]])
    expect(chipCount('Zanemarene')).toBe('0')
    expect(chipCount('Na čekanju')).toBe('2')
    expect(screen.getByText('Nijedna faktura nije zanemarena.')).toBeInTheDocument()
  })

  it('keeps an ignored row whose turnover moved after books start under Zanemarene, as is', async () => {
    mockState.rows = [row('a1'), row('i2', { state: 'ignored', turnover_date: '2026-11-10', ignored_at: '2026-11-28T09:00:00Z', ignored_reason: 'Promet pre početka knjiga' })]
    const c = await show()
    expect(chipCount('Zanemarene')).toBe('1')
    fireEvent.click(chip('Zanemarene'))
    expect(within(rowEl(c, 'i2')!).getByText('Zanemarena 28.11.2026: Promet pre početka knjiga')).toBeInTheDocument()
    expect(within(rowEl(c, 'i2')!).getByRole('button', { name: 'Vrati' })).toBeInTheDocument()
  })

  it('shows ignored rows under Sve, but never counts them as waiting', async () => {
    mockState.rows = [row('a1'), row('i1', { state: 'ignored', ignored_at: '2026-11-28T09:00:00Z', ignored_reason: 'Promet pre početka knjiga' })]
    const c = await show()
    expect(chipCount('Na čekanju')).toBe('1')
    expect(chipCount('Zanemarene')).toBe('1')
    expect(chipCount('Sve')).toBe('2')
    expect(c.querySelector('[data-before-books-bar]')).toHaveTextContent('Na čekanju: 1 faktura')
  })

  it('never fetches the documents of an ignored row on its own', async () => {
    mockState.rows = [row('a1'), row('i1', { state: 'ignored', sef_status: 'Seen', ubl_fetched_at: null, ignored_at: '2026-11-28T09:00:00Z' })]
    await show()
    await act(async () => { await new Promise(res => setTimeout(res, 0)) })
    expect(mockState.invoked).toEqual([])
  })
})

describe('a manager', () => {
  it('sees the mark but no action, no header action, no proposals', async () => {
    mockState.canEdit = false
    mockState.matches = { 'F-a1': [{ invoice_id: 'o1', sure: true }] }
    mockState.opening = [{ id: 'o1', invoice_number: 'P-7', invoice_date: '2026-10-01', amount: 1200, currency: 'RSD' }]
    mockState.rows = [row('a1'), row('i1', { state: 'ignored', ignored_at: '2026-11-28T09:00:00Z', ignored_reason: 'Promet pre početka knjiga' })]
    const c = await show()
    expect(within(rowEl(c, 'a1')!).getByText('Promet pre 01.11.2026')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Zanemari' })).toBeNull()
    expect(c.querySelector('[data-before-books-bar]')).toBeNull()
    expect(screen.queryByText(/Predlog: faktura/)).toBeNull()
    expect(mockState.rpcs.some(([fn]) => fn === 'opening_match')).toBe(false)
    fireEvent.click(chip('Zanemarene'))
    expect(within(rowEl(c, 'i1')!).queryByRole('button', { name: 'Vrati' })).toBeNull()
  })
})

describe('proposals from the opening balance', () => {
  it('asks opening_match for each marked row only and shows the proposal with its number', async () => {
    mockState.matches = { 'F-a1': [{ invoice_id: 'o1', sure: false }] }
    mockState.opening = [{ id: 'o1', invoice_number: 'P-7', invoice_date: '2026-10-01', amount: 1200, currency: 'RSD' }]
    const c = await show()
    const asked = mockState.rpcs.filter(([fn]) => fn === 'opening_match').map(([, a]) => a)
    expect(asked.map(a => a.p_number).sort()).toEqual(['F-a1', 'F-a3'])
    expect(asked.find(a => a.p_number === 'F-a1')).toEqual({
      p_company: 'co1', p_direction: 'purchase', p_vat: '100000001', p_number: 'F-a1',
      p_doc_type: 'Invoice', p_amount: 1200, p_currency: 'RSD',
    })
    const p = await within(rowEl(c, 'a1')!).findByText('Predlog: faktura P-7 iz početnog stanja')
    expect(p.closest('[data-proposal]')).toHaveTextContent('1. okt 2026.')
    expect(rowEl(c, 'a3')!.querySelector('[data-proposal]')).toBeNull()
  })

  it('links a proposal through the function that checks it again, and the row leaves the queue', async () => {
    mockState.matches = { 'F-a1': [{ invoice_id: 'o1', sure: true }] }
    mockState.opening = [{ id: 'o1', invoice_number: 'P-7', invoice_date: '2026-10-01', amount: 1200, currency: 'RSD' }]
    const c = await show()
    const p = await within(rowEl(c, 'a1')!).findByText('Predlog: faktura P-7 iz početnog stanja')
    fireEvent.click(within(p.closest('[data-proposal]') as HTMLElement).getByRole('button', { name: 'Poveži sa početnim stanjem' }))
    await screen.findByText('Povezano: faktura sa SEF-a je sada dokument fakture P-7 iz početnog stanja.')
    expect(mockState.rpcs.filter(([fn]) => fn === 'sef_inbox_link_opening_row')).toEqual([['sef_inbox_link_opening_row', { p_id: 'a1', p_invoice_id: 'o1' }]])
    // Never the unchecked manual link (R15).
    expect(mockState.rpcs.some(([fn]) => fn === 'sef_inbox_mark_imported')).toBe(false)
    expect(rowEl(c, 'a1')).toBeNull()
    expect(chipCount('Proknjižene')).toBe('1')
    expect(mockState.invoked).toEqual([])
  })

  it('shows a refused (stale) proposal on the row, after a Serbian lead, and the row keeps waiting', async () => {
    mockState.matches = { 'F-a1': [{ invoice_id: 'o1', sure: true }] }
    mockState.opening = [{ id: 'o1', invoice_number: 'P-7', invoice_date: '2026-10-01', amount: 1200, currency: 'RSD' }]
    mockState.rpcError.sef_inbox_link_opening_row = 'Ta faktura iz početnog stanja već ima svoju fakturu sa SEF-a. Ništa nije promenjeno.'
    const c = await show()
    const p = await within(rowEl(c, 'a1')!).findByText('Predlog: faktura P-7 iz početnog stanja')
    fireEvent.click(within(p.closest('[data-proposal]') as HTMLElement).getByRole('button', { name: 'Poveži sa početnim stanjem' }))
    await waitFor(() => expect(within(rowEl(c, 'a1')!).getByRole('alert')).toHaveTextContent(
      'Povezivanje nije uspelo: Ta faktura iz početnog stanja već ima svoju fakturu sa SEF-a. Ništa nije promenjeno.'))
    expect(rowEl(c, 'a1')).not.toBeNull()
    expect(screen.queryByText(/^Povezano:/)).toBeNull()
  })

  it('says the server did not answer when the link call throws', async () => {
    mockState.matches = { 'F-a1': [{ invoice_id: 'o1', sure: true }] }
    mockState.opening = [{ id: 'o1', invoice_number: 'P-7', invoice_date: '2026-10-01', amount: 1200, currency: 'RSD' }]
    mockState.rpcError.sef_inbox_link_opening_row = '__throw__'
    const c = await show()
    const p = await within(rowEl(c, 'a1')!).findByText('Predlog: faktura P-7 iz početnog stanja')
    fireEvent.click(within(p.closest('[data-proposal]') as HTMLElement).getByRole('button', { name: 'Poveži sa početnim stanjem' }))
    await waitFor(() => expect(within(rowEl(c, 'a1')!).getByRole('alert')).toHaveTextContent(
      'Povezivanje nije uspelo: Server nije odgovorio. Pokušajte ponovo.'))
  })

  it('asks no proposal for a row voided on SEF: the database never links it', async () => {
    mockState.rows = mockState.rows.map(r => (r.id === 'a3' ? { ...r, sef_status: 'Cancelled' } : r))
    mockState.matches = { 'F-a1': [{ invoice_id: 'o1', sure: false }], 'F-a3': [{ invoice_id: 'o3', sure: true }] }
    mockState.opening = [
      { id: 'o1', invoice_number: 'P-7', invoice_date: '2026-10-01', amount: 1200, currency: 'RSD' },
      { id: 'o3', invoice_number: 'P-3', invoice_date: '2026-10-01', amount: 1200, currency: 'RSD' },
    ]
    const c = await show()
    await within(rowEl(c, 'a1')!).findByText('Predlog: faktura P-7 iz početnog stanja')
    expect(mockState.rpcs.filter(([fn]) => fn === 'opening_match').map(([, a]) => a.p_number)).toEqual(['F-a1'])
    expect(rowEl(c, 'a3')!.querySelector('[data-proposal]')).toBeNull()
  })

  it('asks each row once: a reload asks only rows not asked yet', async () => {
    mockState.matches = { 'F-a3': [{ invoice_id: 'o3', sure: false }] }
    mockState.opening = [{ id: 'o3', invoice_number: 'P-3', invoice_date: '2026-10-01', amount: 1200, currency: 'RSD' }]
    const c = await show()
    const asked = () => mockState.rpcs.filter(([fn]) => fn === 'opening_match').map(([, a]) => a.p_number).sort()
    expect(asked()).toEqual(['F-a1', 'F-a3'])
    // A row that becomes marked between loads (books start unchanged, turnover moved back).
    mockState.rows = mockState.rows.map(r => (r.id === 'a2' ? { ...r, turnover_date: '2026-10-05' } : r))
    fireEvent.click(within(rowEl(c, 'a1')!).getByRole('button', { name: 'Zanemari' }))
    await screen.findByText('Zanemareno: 1 faktura. Nalaze se u kartici „Zanemarene“.')
    await act(async () => { await new Promise(res => setTimeout(res, 0)) })
    expect(asked()).toEqual(['F-a1', 'F-a2', 'F-a3'])
    // The cached answer still shows after the reload.
    expect(within(rowEl(c, 'a3')!).getByText('Predlog: faktura P-3 iz početnog stanja')).toBeInTheDocument()
  })
})
