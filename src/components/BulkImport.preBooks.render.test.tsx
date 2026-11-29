import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import BulkImport from './BulkImport'

// ── Uvoz izvoda recognises a SEF invoice from before books start ───────────
//
// A line no regular open bill matches, naming by number and amount a SEF
// invoice of the partner from before books start (archive or ignored inbox
// row), is PROPOSED with the sentence „Faktura … iz perioda pre 01.11.2026 —
// zatvaranjem se dodaje u početno stanje.“ and never accepted by itself, not
// even by „Prihvati sve sigurne“ or „Prihvati sve“. A regular match always
// wins. Posting books it first, then links the payment to the new invoice.
// Every firm, number and figure is invented.

const mockState = {
  tables: {} as Record<string, any[]>,
  log: [] as { kind: string; table?: string; fn?: string; payload?: any; args?: any }[],
  seq: 0,
  booksStart: null as string | null,
  candidates: [] as any[],
  bookError: null as null | { message: string },
  /** A refusal of booking one SEF row only, by its id. */
  bookErrorFor: {} as Record<string, { message: string }>,
  linkError: null as null | { message: string },
  /** Quick-fill templates (a „Kursne razlike“ one books a currency difference). */
  scripts: [] as any[],
  /** Dates NBS has no rate for. */
  rateFails: [] as string[],
  /** The partners' earlier lines cannot be read. */
  failHistory: false,
  candidatesError: null as null | { message: string },
}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false }
    const matches = (r: any) => st.filters.every(([c, v]: [string, any]) => r[c] === v)
    const view = () => {
      const links = mockState.tables.invoice_transaction_links || []
      return [...(mockState.tables.v_invoice_status || []), ...(mockState.tables.invoices || [])].map(r => {
        const paid = links.filter(l => l.invoice_id === r.id).reduce((s, l) => s + (l.allocated_amount || 0), 0)
        const calculated_status = paid <= 0 ? (r.calculated_status || 'unpaid') : paid >= r.amount - 0.01 ? 'paid' : 'partial'
        return { ...r, calculated_status, paid_amount: paid > 0 ? paid : (r.paid_amount ?? 0) }
      })
    }
    const settle = () => {
      if (table === 'transactions' && st.op === 'select' && mockState.failHistory) return { data: null, error: { message: 'veza je prekinuta' } }
      const all = table === 'v_invoice_status' ? view() : (mockState.tables[table] || [])
      if (st.op === 'insert') {
        if (table === 'invoice_transaction_links' && mockState.linkError) {
          mockState.log.push({ kind: 'insert-refused', table, payload: st.payload })
          return { data: null, error: mockState.linkError }
        }
        const list = ([] as any[]).concat(st.payload)
        const made = list.map(p => ({ id: `${table}-new-${++mockState.seq}`, ...p }))
        mockState.log.push({ kind: 'insert', table, payload: made })
        mockState.tables[table] = [...all, ...made]
        return { data: st.single ? made[0] : made, error: null }
      }
      if (st.op === 'update') {
        mockState.log.push({ kind: 'update', table, payload: st.payload })
        return { data: null, error: null }
      }
      if (st.op === 'delete') return { data: null, error: null }
      const rows = all.filter(matches)
      if (st.single) return { data: rows[0] ?? null, error: null }
      return { data: rows, count: rows.length, error: null }
    }
    const b: any = {}
    for (const m of ['select', 'neq', 'in', 'is', 'gt', 'gte', 'lt', 'lte', 'order', 'range', 'limit', 'not', 'or', 'ilike']) b[m] = () => b
    b.eq = (col: string, v: any) => { st.filters.push([col, v]); return b }
    b.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return b }
    b.update = (payload: any) => { st.op = 'update'; st.payload = payload; return b }
    b.delete = () => { st.op = 'delete'; return b }
    b.single = async () => { st.single = true; return settle() }
    b.maybeSingle = b.single
    b.then = (ok: any, bad: any) => Promise.resolve(settle()).then(ok, bad)
    return b
  }
  return {
    supabase: {
      from: (t: string) => builder(t),
      rpc: async (fn: string, args?: any) => {
        mockState.log.push({ kind: 'rpc', fn, args })
        if (fn === 'books_start') return { data: mockState.booksStart, error: null }
        if (fn === 'pre_books_candidates') {
          if (mockState.candidatesError) return { data: null, error: mockState.candidatesError }
          return { data: args.p_partner_id === 'p1' ? mockState.candidates : [], error: null }
        }
        if (fn === 'book_pre_books_invoice') {
          if (mockState.bookError) return { data: null, error: mockState.bookError }
          if (mockState.bookErrorFor[args.p_source_id]) return { data: null, error: mockState.bookErrorFor[args.p_source_id] }
          const c = mockState.candidates.find(x => x.source_id === args.p_source_id)
          const id = `pre-inv-${++mockState.seq}`
          mockState.tables.invoices = [...(mockState.tables.invoices || []), {
            id, invoice_number: c?.document_number ?? null, type: 'expense', amount: Number(c?.amount),
            amount_rsd: args.p_amount_rsd, amount_eur: args.p_amount_eur, currency: c?.currency || 'RSD',
            exchange_rate: args.p_exchange_rate, eur_rate: args.p_eur_rate, is_indexed: false, project_id: null, advance_deducted: 0,
          }]
          return { data: id, error: null }
        }
        return { data: null, error: null }
      },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = { companies: [{ id: 'co', name: 'Izmišljena Firma doo' }], defaultCompany: { id: 'co', name: 'Izmišljena Firma doo' }, showPicker: false, loading: false }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => ({ useSystemCategories: () => ({}) }))
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => {
    if (mockState.rateFails.includes(date)) throw new Error('NBS nema kurs za taj dan')
    return { date, eurRate: 117.2, usdRate: 100, source: 'test' }
  },
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockState.tables.partners }))
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => mockState.scripts }))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)

const PROPOSAL = 'Faktura UF-77/2026 iz perioda pre 01.11.2026 — zatvaranjem se dodaje u početno stanje.'
const TITLE = 'Fakture sa SEF-a iz perioda pre 01.11.2026 — zatvaranjem se dodaju u početno stanje'
const WARNING = 'Za ovu fakturu postoji predlog povezivanja sa fakturom iz početnog stanja — proverite pre zatvaranja.'

const candidate = (over: Record<string, unknown> = {}) => ({
  source: 'archive', source_id: 'ar-1', document_number: 'UF-77/2026', document_type: 'Invoice',
  issue_date: '2026-10-14', amount: 1200, currency: 'RSD', sef_status: 'Approved', has_proposal: false,
  ...over,
})
const bill = (over: Record<string, unknown>) => ({
  company_id: 'co', type: 'expense', document_type: 'invoice', calculated_status: 'unpaid',
  reference_number: null, invoice_date: '2026-10-01', currency: 'RSD', paid_amount: 0, adjustments: 0, advance_used: 0,
  advance_deducted: 0, exchange_rate: 1, eur_rate: 117.2,
  ...over,
})

beforeEach(() => {
  mockState.log.length = 0
  mockState.seq = 0
  mockState.booksStart = '2026-11-01'
  mockState.candidates = [candidate(), candidate({ source: 'ignored', source_id: 'in-2', document_number: 'UF-80/2026', amount: 300, issue_date: '2026-10-20', has_proposal: true })]
  mockState.bookError = null
  mockState.bookErrorFor = {}
  mockState.linkError = null
  mockState.scripts = []
  mockState.rateFails = []
  mockState.failHistory = false
  mockState.candidatesError = null
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  mockState.tables = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    partners: [{ id: 'p1', name: 'Primer Dobavljac doo' }, { id: 'p2', name: 'Drugi Primer doo' }],
    partner_accounts: [],
    pl_categories: [], pl_subcategories: [], dept_subcategories: [], expense_descriptions: [], departments: [],
    // p2 owes F-1, paid by its reference on the second line: a sure regular match.
    v_invoice_status: [bill({ id: 'f1', partner_id: 'p2', partner_name: 'Drugi Primer doo', invoice_number: 'F-1', reference_number: '2026-555', amount: 900, amount_rsd: 900, remaining_rsd: 900 })],
    invoices: [], transactions: [], invoice_transaction_links: [], pl_splits: [], passthrough: [], import_logs: [],
    credits: [], credit_installments: [],
  }
})

const line = (cols: Record<number, string>) => Array.from({ length: 18 }, (_, i) => cols[i] ?? '').join('#')
const statement = [
  'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje',
  line({ 1: '12.11.2026', 2: '41', 3: 'RSD', 5: '1.200,00', 11: 'Primer Dobavljac doo', 12: 'Placanje fakture UF-77/2026' }),
  line({ 1: '12.11.2026', 2: '41', 3: 'RSD', 5: '900,00', 11: 'Drugi Primer doo', 12: 'Placanje', 15: '2026-555' }),
].join('\n')

const importIt = async (text = statement) => {
  render(<BulkImport onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Izmišljena Banka RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
  const file = new File([text], 'izvod.txt', { type: 'text/plain' })
  ;(file as any).arrayBuffer = async () => new TextEncoder().encode(text).buffer
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByText(/Spremno stavki: \d/)
  // Books start is read on opening; recognition needs it.
  await waitFor(() => expect(mockState.log.some(l => l.fn === 'books_start')).toBe(true))
  fireEvent.click(screen.getByText('🔎 Prepoznaj i pregledaj'))
  await screen.findByText(/Samo za proveru/)
}

const stat = (label: string) => screen.getByText(label).previousSibling?.textContent
const rpcs = (fn: string) => mockState.log.filter(l => l.kind === 'rpc' && l.fn === fn)
const inserts = (table: string) => mockState.log.filter(l => l.kind === 'insert' && l.table === table).flatMap(l => l.payload)
/** The ✓ of the review row of this partner. */
const acceptButton = (partner: string) => {
  const name = screen.getAllByText(partner).find(el => el.tagName === 'SPAN')!
  let el: HTMLElement | null = name
  while (el && !Array.from(el.querySelectorAll('button')).some(b => b.textContent === '✓')) el = el.parentElement
  return Array.from(el!.querySelectorAll('button')).find(b => b.textContent === '✓')!
}

describe('recognition of a SEF invoice from before books start', () => {
  it('proposes it with the sentence, to be checked, and accepts nothing by itself', async () => {
    await importIt()
    expect(screen.getByText(`proveri · ${PROPOSAL}`)).toBeInTheDocument()
    expect(screen.getByText('✓ Faktura F-1 · poziv na broj')).toBeInTheDocument()
    expect(stat('Prihvaćeno')).toBe('0')
    expect(rpcs('pre_books_candidates').map(r => r.args)).toEqual([{ p_company_id: 'co', p_partner_id: 'p1', p_direction: 'purchase' }])
  })

  it('is left out of „Prihvati sve sigurne“ and of „Prihvati sve“', async () => {
    await importIt()
    fireEvent.click(screen.getByText('✓ Prihvati sve sigurne'))
    await waitFor(() => expect(stat('Prihvaćeno')).toBe('1'))
    fireEvent.click(screen.getByText('✓ Prihvati sve'))
    await waitFor(() => expect(stat('Prihvaćeno')).toBe('1'))
    expect(stat('Na čekanju')).toBe('1')
  })

  it('a regular open bill still wins over it', async () => {
    mockState.tables.v_invoice_status = [...mockState.tables.v_invoice_status,
      bill({ id: 'f9', partner_id: 'p1', partner_name: 'Primer Dobavljac doo', invoice_number: 'F-9', amount: 1200, amount_rsd: 1200, remaining_rsd: 1200 })]
    await importIt()
    expect(screen.getByText('✓ Faktura F-9 · isti iznos')).toBeInTheDocument()
    expect(screen.queryByText(`proveri · ${PROPOSAL}`)).toBeNull()
    expect(rpcs('pre_books_candidates')).toHaveLength(0)
  })

  it('without books start nothing is recognised or asked', async () => {
    mockState.booksStart = null
    await importIt()
    expect(screen.queryByText(/iz perioda pre/)).toBeNull()
    expect(rpcs('pre_books_candidates')).toHaveLength(0)
  })
})

describe('posting a line that closes one', () => {
  it('accepted one by one: books it first, then links the payment to the new invoice', async () => {
    await importIt()
    fireEvent.click(acceptButton('Primer Dobavljac doo'))
    await waitFor(() => expect(stat('Prihvaćeno')).toBe('1'))
    fireEvent.click(screen.getByText('Proknjiži (1)'))
    await screen.findByText('Uvoz je završen.')

    const book = rpcs('book_pre_books_invoice')
    expect(book.map(b => b.args)).toEqual([{
      p_company_id: 'co', p_source: 'archive', p_source_id: 'ar-1', p_partner_id: 'p1',
      p_amount_rsd: 1200, p_amount_eur: 10.24, p_exchange_rate: 1, p_eur_rate: 117.2,
    }])
    const order = mockState.log.map(l => l.kind === 'rpc' ? l.fn : `${l.kind}:${l.table}`)
    expect(order.indexOf('book_pre_books_invoice')).toBeLessThan(order.indexOf('insert:transactions'))
    const tx = inserts('transactions')
    expect(tx).toHaveLength(1)
    expect(tx[0]).toMatchObject({ type: 'invoice_payment', partner_id: 'p1', amount: 1200 })
    expect(inserts('invoice_transaction_links')).toEqual([expect.objectContaining({ invoice_id: 'pre-inv-1', transaction_id: tx[0].id, allocated_amount: 1200 })])
  })

  it('a refusal goes back to review in the database’s words, with no payment written', async () => {
    mockState.bookError = { message: 'Ova faktura više nije u arhivi: već je proknjižena ili povezana sa početnim stanjem. Ništa nije promenjeno.' }
    await importIt()
    fireEvent.click(acceptButton('Primer Dobavljac doo'))
    fireEvent.click(screen.getByText('Proknjiži (1)'))
    expect(await screen.findByText('⚠️ 2026-11-12 Placanje fakture UF-77/2026: Faktura UF-77/2026 iz perioda pre 01.11.2026 nije dodata u početno stanje: '
      + 'Ova faktura više nije u arhivi: već je proknjižena ili povezana sa početnim stanjem. Ništa nije promenjeno. Nijedno plaćanje nije sačuvano.')).toBeInTheDocument()
    expect(inserts('transactions')).toEqual([])
  })

  it('booked but not linked: the import finishes, says so, and it is booked once', async () => {
    mockState.linkError = { message: 'veza nije upisana' }
    await importIt()
    fireEvent.click(acceptButton('Primer Dobavljac doo'))
    fireEvent.click(screen.getByText('Proknjiži (1)'))
    await screen.findByText('Uvoz je završen.')
    expect(screen.getByText('⚠ 2026-11-12 Placanje fakture UF-77/2026: Faktura UF-77/2026 iz perioda pre 01.11.2026 je dodata u početno stanje kao otvorena faktura, '
      + 'ali plaćanje nije povezano sa njom: veza nije upisana. Faktura se ne dodaje ponovo; povežite plaćanje sa njom kao sa svakom otvorenom fakturom.')).toBeInTheDocument()
    expect(rpcs('book_pre_books_invoice')).toHaveLength(1)
    expect(inserts('import_logs')).toHaveLength(1)
  })
})

describe('the picker of a line', () => {
  it('shows them after the regular open invoices, labelled, with the proposal warning, and choosing one closes it', async () => {
    mockState.tables.v_invoice_status = [...mockState.tables.v_invoice_status,
      bill({ id: 'f5', partner_id: 'p1', partner_name: 'Primer Dobavljac doo', invoice_number: 'F-5', amount: 5000, amount_rsd: 5000, remaining_rsd: 5000 })]
    await importIt()
    fireEvent.click(screen.getByText('Primer Dobavljac doo'))
    fireEvent.click(screen.getByText('✎ Izmeni izbor'))
    const title = await screen.findByText(TITLE)
    const regular = screen.getByText('F-5')
    expect(regular.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const options = screen.getAllByTestId('pre-books-option')
    expect(options.map(o => o.textContent)).toEqual([expect.stringContaining('UF-77/2026'), expect.stringContaining('UF-80/2026')])
    for (const o of options) expect(o.textContent).toContain('pre 01.11.2026')
    expect(options[0].textContent).toContain('14.10.2026 · iz arhive')
    expect(options[1].textContent).toContain(WARNING)
    expect(options[0].textContent).not.toContain(WARNING)

    fireEvent.click(options[1])
    await waitFor(() => expect(stat('Prihvaćeno')).toBe('1'))
    fireEvent.click(screen.getByText('Proknjiži (1)'))
    await screen.findByText('Uvoz je završen.')
    expect(rpcs('book_pre_books_invoice').map(b => b.args.p_source_id)).toEqual(['in-2'])
  })
})

const FX_SCRIPT = { id: 'sc-fx', name: 'Kursne razlike', icon: '💱', pl_category: 'Finansijski rezultat', pl_subcategory: '', department: '', cf_type: '' }
const EUR_CANDIDATE = candidate({ source_id: 'ar-9', document_number: 'UF-90/2026', amount: 100, currency: 'EUR', issue_date: '2026-10-14' })
const eurLine = [
  'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje',
  line({ 1: '12.11.2026', 2: '41', 3: 'RSD', 5: '11.500,00', 11: 'Primer Dobavljac doo', 12: 'Placanje dobavljacu' }),
].join('\n')

/** The line of the supplier as an invoice payment, its picker open. */
const openAsPayment = async () => {
  fireEvent.click(screen.getByText('Primer Dobavljac doo'))
  fireEvent.change(screen.getByDisplayValue('⚡ Direktna (utiče na P&L)'), { target: { value: 'invoice_payment' } })
  return screen.findByText(TITLE)
}

describe('fix round 1', () => {
  it('posting again after a refusal books the earlier one only once (I/M4)', async () => {
    mockState.bookErrorFor = { 'in-2': { message: 'Ova faktura više nije među zanemarenim: već je proknjižena, povezana ili vraćena u red. Ništa nije promenjeno.' } }
    await importIt([
      'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje',
      line({ 1: '12.11.2026', 2: '41', 3: 'RSD', 5: '1.200,00', 11: 'Primer Dobavljac doo', 12: 'Placanje fakture UF-77/2026' }),
      line({ 1: '12.11.2026', 2: '41', 3: 'RSD', 5: '300,00', 11: 'Primer Dobavljac doo', 12: 'Placanje UF-80/2026' }),
    ].join('\n'))
    expect(screen.getAllByText(/^proveri · Faktura UF-(77|80)\/2026 iz perioda pre 01\.11\.2026/)).toHaveLength(2)
    for (const b of screen.getAllByText('✓').filter(el => el.tagName === 'BUTTON')) fireEvent.click(b)
    await waitFor(() => expect(stat('Prihvaćeno')).toBe('2'))

    fireEvent.click(screen.getByText('Proknjiži (2)'))
    expect((await screen.findByRole('alert')).textContent).toBe('⚠️ 2026-11-12 Placanje UF-80/2026: Faktura UF-80/2026 iz perioda pre 01.11.2026 nije dodata u početno stanje: '
      + 'Ova faktura više nije među zanemarenim: već je proknjižena, povezana ili vraćena u red. Ništa nije promenjeno. Nijedno plaćanje nije sačuvano. '
      + 'Već dodate u početno stanje kao otvorene fakture, ne dodaju se ponovo: UF-77/2026.')
    expect(inserts('transactions')).toEqual([])

    mockState.bookErrorFor = {}
    fireEvent.click(screen.getByText('Proknjiži (2)'))
    await screen.findByText('Uvoz je završen.')
    expect(rpcs('book_pre_books_invoice').map(b => b.args.p_source_id)).toEqual(['ar-1', 'in-2', 'in-2'])
    const tx = inserts('transactions')
    expect(tx).toHaveLength(2)
    expect(inserts('invoice_transaction_links').map(l => [l.invoice_id, l.transaction_id]))
      .toEqual([[mockState.tables.invoices[0].id, tx[0].id], [mockState.tables.invoices[1].id, tx[1].id]])
    expect(mockState.tables.invoices.map(i => i.invoice_number)).toEqual(['UF-77/2026', 'UF-80/2026'])
  })

  it('removing the proposal puts back the classification from the partner’s history (M1)', async () => {
    mockState.tables.pl_categories = [{ id: 'c1', name: 'Gorivo', sort_order: 1 }]
    mockState.tables.departments = [{ id: 'd1', name: 'Gradilište', sort_order: 1 }]
    mockState.tables.transactions = ['2026-09-20', '2026-08-20', '2026-07-20'].map((date, i) => ({
      id: `t${i}`, company_id: 'co', type: 'direct', partner_id: 'p1', transaction_date: date, created_at: `${date}T10:00:00Z`,
      tx_subtype: 'expense', pl_category: 'Gorivo', pl_subcategory: null, department: 'Gradilište', revenue_stream: null, project_id: null,
    }))
    await importIt()
    expect(screen.getByText(`proveri · ${PROPOSAL}`)).toBeInTheDocument()
    expect(screen.queryByText('✓ Kao prethodnih 3 plaćanja')).toBeNull()
    fireEvent.click(screen.getByText('Primer Dobavljac doo'))
    fireEvent.click(screen.getByLabelText('Ukloni izbor'))
    expect(await screen.findByText('✓ Kao prethodnih 3 plaćanja')).toBeInTheDocument()
    expect(screen.queryByText(`proveri · ${PROPOSAL}`)).toBeNull()
    expect(screen.getByText(/📊 Gorivo · Gradilište/)).toBeInTheDocument()
    expect(stat('Prihvaćeno')).toBe('0')
  })

  it('a history that cannot be read and candidates that cannot be read are both said (M2)', async () => {
    mockState.failHistory = true
    mockState.candidatesError = { message: 'funkcija nije dostupna' }
    await importIt()
    expect(screen.getByRole('alert').textContent).toBe('⚠️ Ranija knjiženja partnera nisu pročitana, pa raspodela po istoriji nije predložena: veza je prekinuta '
      + 'Fakture sa SEF-a iz perioda pre početka knjiga nisu pročitane: funkcija nije dostupna')
  })

  it('a foreign-currency invoice offers its currency difference, booked after the invoice (I1)', async () => {
    mockState.candidates = [EUR_CANDIDATE]
    mockState.scripts = [FX_SCRIPT]
    await importIt(eurLine)
    await openAsPayment()
    fireEvent.click(screen.getByTestId('pre-books-option'))
    const box = await screen.findByText(/Proknjiži pozitivnu kursnu razliku od/)
    expect(box.textContent).toContain('1,88')
    fireEvent.click(screen.getByRole('checkbox', { name: /Proknjiži pozitivnu kursnu razliku/ }))
    await waitFor(() => expect(stat('Prihvaćeno')).toBe('1'))
    fireEvent.click(screen.getByText('Proknjiži (1)'))
    await screen.findByText('Uvoz je završen.')

    expect(rpcs('book_pre_books_invoice')[0].args).toMatchObject({ p_source_id: 'ar-9', p_amount_rsd: 11720, p_amount_eur: 100, p_exchange_rate: 117.2, p_eur_rate: 117.2 })
    const tx = inserts('transactions')
    expect(tx.map(t => [t.type, t.pl_category ?? null])).toEqual([['invoice_payment', null], ['direct', 'Finansijski rezultat']])
    expect(inserts('invoice_transaction_links').map(l => [l.invoice_id, l.transaction_id, l.allocated_amount]))
      .toEqual([['pre-inv-1', tx[0].id, 98.12], ['pre-inv-1', tx[1].id, 1.88]])
    expect(screen.queryByText(/^⚠/)).toBeNull()
  })

  it('without its own date’s rate, says the currency difference is not offered (I1)', async () => {
    mockState.candidates = [EUR_CANDIDATE]
    mockState.rateFails = ['2026-10-14']
    await importIt(eurLine)
    await openAsPayment()
    fireEvent.click(screen.getByTestId('pre-books-option'))
    expect(await screen.findByText('Faktura je u EUR, a kurs na dan fakture nije učitan, pa kursna razlika nije predložena: faktura posle čuvanja može ostati delimično plaćena.')).toBeInTheDocument()
    expect(screen.queryByText(/kursnu razliku od/)).toBeNull()
  })
})
