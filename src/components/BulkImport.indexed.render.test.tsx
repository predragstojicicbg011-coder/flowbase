import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import BulkImport from './BulkImport'

// ── A bulk import line that pays an invoice indexed to the euro ────────────
//
// FlowBase's port of Mintflow's BulkImport.indexed.render.test.tsx (plan
// 2026-12-12). The bill is settled at the euro's rate on the statement date,
// measured in euros, and its currency difference is booked automatically: no
// toggle, also when one line pays several invoices. Both books of the
// difference come from the statement date. A line that cannot be settled (no
// rate, no template) is refused before anything is written. Every firm,
// number and figure is invented.
//
// IX-71: 11.700,00 RSD, booked at 117, indexed to 100,00 EUR.
// PL-82: 5.000,00 RSD, a plain bill.

const mockState = {
  tables: {} as Record<string, any[]>,
  log: [] as { kind: string; table: string; payload: any; filters: [string, any][] }[],
  seq: 0,
}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    const st: any = { op: 'select', payload: null, filters: [] as [string, any][], single: false }
    const matches = (r: any) => st.filters.every(([c, v]: [string, any]) => r[c] === v)
    const settle = () => {
      const all = mockState.tables[table] || []
      if (st.op === 'insert') {
        const made = ([] as any[]).concat(st.payload).map(p => ({ id: `${table}-new-${++mockState.seq}`, ...p }))
        mockState.log.push({ kind: 'insert', table, payload: made, filters: [] })
        mockState.tables[table] = [...all, ...made]
        return { data: st.single ? made[0] : made, error: null }
      }
      if (st.op === 'update') {
        mockState.log.push({ kind: 'update', table, payload: st.payload, filters: st.filters })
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
      rpc: async () => ({ data: null, error: null }),
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = { companies: [{ id: 'co', name: 'Izmišljena Firma doo' }], defaultCompany: { id: 'co', name: 'Izmišljena Firma doo' }, showPicker: false, loading: false }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => ({ useSystemCategories: () => ({}) }))
// The statement date's NBS rates, the same for the line's books and for the
// index: RSD per EUR by date (a date missing here has no rate), USD at 100.
const mockEur: Record<string, number> = {}
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: mockEur[date] ?? 117, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/currencyService', () => ({
  ...jest.requireActual('../services/currencyService'),
  getRate: async (cur: string, date: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'RSD', isFallback: false }
    if (cur === 'EUR') {
      if (!(date in mockEur)) throw new Error('Kurs NBS nije dostupan')
      return { from: 'EUR', to: 'RSD', rate: mockEur[date], rsdRate: mockEur[date], date, source: 'test', isFallback: false }
    }
    return { from: cur, to: 'RSD', rate: 100, rsdRate: 100, date, source: 'test', isFallback: false }
  },
}))
jest.mock('../services/allPartners', () => ({ fetchAllPartners: async () => mockState.tables.partners }))
let mockScripts: any[] = []
jest.mock('../services/quickFillStore', () => ({ ...jest.requireActual('../services/quickFillStore'), fetchScripts: async () => mockScripts }))
jest.mock('../utils/importHash', () => ({ importRowHash: async (parts: unknown[]) => JSON.stringify(parts) }))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./PartnerDialog', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)

const FX_SCRIPT = {
  id: 'fx1', name: 'Kursne razlike', icon: '💱', pl_category: 'Finansije', pl_subcategory: 'Kursne razlike',
  department: 'Administracija', cf_type: 'one_time',
}

const bill = (over: Record<string, unknown>) => ({
  company_id: 'co', partner_id: 'p1', partner_name: 'Primer Dobavljac doo',
  invoice_date: '2026-03-01', due_date: '2026-03-15', type: 'expense', document_type: 'invoice',
  calculated_status: 'unpaid', currency: 'RSD', exchange_rate: 1, eur_rate: 117,
  paid_amount: 0, adjustments: 0, advance_used: 0, advance_deducted: 0,
  project_id: null, spread_months: null, ...over,
})
const INDEXED = bill({
  id: 'inv-ix', invoice_number: 'IX-71', reference_number: '2026-771',
  amount: 11700, amount_rsd: 11700, amount_eur: 100, remaining_rsd: 11700,
  is_indexed: true, index_currency: 'EUR', index_amount: 100, remaining_index: 100,
})
const PLAIN = bill({
  id: 'inv-pl', invoice_number: 'PL-82', reference_number: '2026-882',
  amount: 5000, amount_rsd: 5000, amount_eur: 42.74, remaining_rsd: 5000,
  is_indexed: false, index_currency: null, index_amount: null, remaining_index: null,
})

beforeEach(() => {
  mockState.log.length = 0
  mockState.seq = 0
  for (const k of Object.keys(mockEur)) delete mockEur[k]
  mockScripts = [FX_SCRIPT]
  let n = 0
  ;(global as any).crypto = { randomUUID: () => `batch-${++n}` }
  mockState.tables = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    partners: [{ id: 'p1', name: 'Primer Dobavljac doo' }],
    partner_accounts: [],
    pl_categories: [], pl_subcategories: [], dept_subcategories: [], expense_descriptions: [], departments: [],
    v_invoice_status: [INDEXED, PLAIN],
    invoices: [INDEXED, PLAIN],
    transactions: [], invoice_transaction_links: [], pl_splits: [], passthrough: [], import_logs: [],
    credits: [], credit_installments: [],
  }
})

const line = (cols: Record<number, string>) => Array.from({ length: 18 }, (_, i) => cols[i] ?? '').join('#')
const statementOf = (amount: string, date: string, currency: string) => [
  'Br. racuna#Datum#Izvod#Valuta#x#Duguje#Potrazuje',
  line({ 1: date, 2: '41', 3: currency, 5: amount, 11: 'Primer Dobavljac doo', 12: 'Placanje IX-71', 15: '2026-771' }),
].join('\n')

/** Loads one line of `paid` on `date` (dd.mm.yyyy) paying IX-71, recognised, accepted and opened. */
const load = async (paid: string, date = '04.03.2026', currency = 'RSD') => {
  const statement = statementOf(paid, date, currency)
  render(<BulkImport onClose={() => {}} onImported={() => {}} />)
  const bankSelect = await screen.findByDisplayValue('Izaberite banku…')
  await screen.findByText('Izmišljena Banka RSD')
  fireEvent.change(bankSelect, { target: { value: 'b1' } })
  const file = new File([statement], 'izvod.txt', { type: 'text/plain' })
  ;(file as any).arrayBuffer = async () => new TextEncoder().encode(statement).buffer
  // eslint-disable-next-line testing-library/no-node-access
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByText(/Spremno stavki: \d/)
  fireEvent.click(screen.getByText('🔎 Prepoznaj i pregledaj'))
  await screen.findByText('✓ Faktura IX-71 · poziv na broj')
  fireEvent.click(screen.getByText('✓ Prihvati sve'))
  // eslint-disable-next-line testing-library/no-node-access
  await waitFor(() => expect(screen.getByText('Prihvaćeno').previousSibling?.textContent).toBe('1'))
  fireEvent.click(screen.getAllByText(/Placanje IX-71/)[0])
}

const post = () => fireEvent.click(screen.getByText('Proknjiži (1)'))
const done = () => screen.findByText('Uvoz je završen.')

const rowsOf = (table: string) => mockState.log.filter(l => l.kind === 'insert' && l.table === table).flatMap(l => l.payload)
const diffRows = () => rowsOf('transactions').filter(t => /Kursna razlika/.test(t.note || ''))
const paymentRow = () => rowsOf('transactions').find(t => t.type === 'invoice_payment')

describe('a bulk import line paying an indexed bill', () => {
  it('the rate rose: the bill closes, the loss is booked automatically, in cash, not linked', async () => {
    mockEur['2026-03-04'] = 118
    await load('11.800,00')
    // The manual toggle is not offered for an indexed bill: the difference is booked anyway.
    expect(screen.queryByText(/Proknjiži (pozitivnu|negativnu) kursnu razliku/)).toBeNull()
    expect(screen.getByText(/je vezana za EUR: zatvara se/)).toBeTruthy()
    post()
    await done()

    const payment = paymentRow()
    const links = rowsOf('invoice_transaction_links')
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: payment.id, allocated_amount: 11700, allocated_amount_rsd: 11700, allocated_amount_eur: 100 })
    expect(diffRows()).toHaveLength(1)
    expect(diffRows()[0]).toMatchObject({
      tx_subtype: 'expense', currency: 'RSD', amount: 100, exchange_rate: 1, eur_rate: 118, amount_rsd: 100, amount_eur: 0.85,
      cf_type: 'accrual', transaction_date: '2026-03-04', statement_number: '41', pl_category: 'Finansije',
      note: 'Kursna razlika po fakturi IX-71 — plaćeno više nego što je fakturisano (vezano za EUR)',
    })
    // The bank line is its link plus its unlinked difference.
    expect(links[0].allocated_amount + diffRows()[0].amount).toBe(payment.amount)
    // The pair it belongs to, so the database releases it with the link.
    expect(diffRows()[0]).toMatchObject({ index_difference_of_tx: payment.id, index_difference_of_invoice: 'inv-ix' })
  })

  it("a line in euros: converted at the payment date, the difference in the bill's dinars, its euros from the line", async () => {
    mockEur['2026-03-04'] = 118
    await load('100,00', '04.03.2026', 'EUR')
    post()
    await done()

    const payment = paymentRow()
    expect(payment).toMatchObject({ currency: 'EUR', amount: 100, amount_rsd: 11800, eur_rate: 118 })
    const links = rowsOf('invoice_transaction_links')
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: payment.id, allocated_amount: 11700 })
    // 100 EUR at 118 is 11.800 RSD: 100 RSD more than booked, a loss, in cash.
    expect(diffRows()).toEqual([expect.objectContaining({
      tx_subtype: 'expense', currency: 'RSD', amount: 100, amount_rsd: 100, amount_eur: 0.85, cf_type: 'accrual',
      index_difference_of_tx: payment.id, index_difference_of_invoice: 'inv-ix',
    })])
  })

  it('the rate fell: the bill closes, the gain is booked as an accrual and linked', async () => {
    mockEur['2026-03-04'] = 116
    await load('11.600,00')
    post()
    await done()

    const links = rowsOf('invoice_transaction_links')
    const [gain] = diffRows()
    expect(gain).toMatchObject({ tx_subtype: 'revenue', amount: 100, amount_rsd: 100, amount_eur: 0.86, cf_type: 'accrual' })
    expect(links).toHaveLength(2)
    expect(links[0]).toMatchObject({ invoice_id: 'inv-ix', allocated_amount: 11600 })
    expect(links[1]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: gain.id, allocated_amount: 100 })
    expect(links[0].allocated_amount + links[1].allocated_amount).toBe(11700)
    // Closed: the status written is paid.
    const statuses = mockState.log.filter(l => l.kind === 'update' && l.table === 'invoices'
      && l.filters.some(([c, v]) => c === 'id' && v === 'inv-ix')).map(l => l.payload.status)
    expect(statuses[statuses.length - 1]).toBe('paid')
  })

  it('a part payment, then the closing one in a later import: nothing is left, cash is cost plus differences', async () => {
    mockEur['2026-03-04'] = 118
    await load('5.900,00')
    post()
    await done()
    // 5.900 at 118 covers 50 EUR, a booked share of 5.850: a loss of 50 in cash.
    expect(rowsOf('invoice_transaction_links')[0]).toMatchObject({ allocated_amount: 5850 })
    expect(diffRows()[0]).toMatchObject({ tx_subtype: 'expense', amount: 50 })
    cleanup()

    // The other 50 EUR at 116: 5.800 closes it, with a gain of 50 linked.
    mockState.tables.v_invoice_status = [{ ...INDEXED, paid_amount: 5850, remaining_rsd: 5850, remaining_index: 50, calculated_status: 'partial' }, PLAIN]
    mockEur['2026-03-09'] = 116
    await load('5.800,00', '09.03.2026')
    post()
    await done()
    const links = rowsOf('invoice_transaction_links')
    expect(links.map(l => l.allocated_amount)).toEqual([5850, 5800, 50])
    expect(links.reduce((s, l) => s + l.allocated_amount, 0)).toBe(11700)
    const [loss, gain] = diffRows()
    expect(gain).toMatchObject({ tx_subtype: 'revenue', amount: 50, transaction_date: '2026-03-09' })
    // Paid 11.700 in cash: the cost 11.700 plus a loss of 50 less a gain of 50.
    expect(5900 + 5800).toBe(11700 + loss.amount - gain.amount)
  })

  it('one line paying the indexed bill and a plain bill: the indexed one gets its difference, the plain one is unchanged', async () => {
    mockEur['2026-03-04'] = 118
    await load('16.800,00')
    fireEvent.click(screen.getByText('✎ Izmeni izbor'))
    fireEvent.click(await screen.findByText('PL-82'))
    fireEvent.click(screen.getByText(/Potvrdi izbor/))
    post()
    await done()

    const payment = paymentRow()
    const links = rowsOf('invoice_transaction_links')
    expect(links).toHaveLength(2)
    expect(links[0]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: payment.id, allocated_amount: 11700 })
    // The plain bill takes what is left, exactly as before: 16.800 - 11.800.
    expect(links[1]).toMatchObject({ invoice_id: 'inv-pl', transaction_id: payment.id, allocated_amount: 5000, allocated_amount_rsd: 5000 })
    expect(diffRows()).toHaveLength(1)
    expect(diffRows()[0]).toMatchObject({ amount: 100, note: expect.stringContaining('IX-71') })
    expect(links[0].allocated_amount + links[1].allocated_amount + diffRows()[0].amount).toBe(payment.amount)
  })

  it('no euro rate on the statement date: refused before anything is written', async () => {
    await load('11.800,00')
    post()
    expect(await screen.findByText(/Faktura IX-71 je vezana za EUR, a kurs EUR za 04\.03\.2026\. nije dostupan/)).toBeTruthy()
    expect(rowsOf('transactions')).toHaveLength(0)
    expect(rowsOf('invoice_transaction_links')).toHaveLength(0)
  })

  it('no currency-difference template: the no-template state, and nothing is written', async () => {
    mockScripts = []
    mockEur['2026-03-04'] = 118
    await load('11.800,00')
    expect(screen.getByText(/Nema šablona za kursne razlike, pa nema klasifikacije/)).toBeTruthy()
    post()
    expect(await screen.findByText(/Faktura IX-71 je vezana za EUR, a njena kursna razlika se knjiži sa plaćanjem\. Nema šablona/)).toBeTruthy()
    expect(rowsOf('transactions')).toHaveLength(0)
    expect(rowsOf('invoice_transaction_links')).toHaveLength(0)
  })
})
