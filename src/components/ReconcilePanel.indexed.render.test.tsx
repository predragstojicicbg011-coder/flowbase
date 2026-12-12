import React from 'react'
import { fireEvent, render, screen, waitFor, act } from '@testing-library/react'
import ReconcilePanel from './ReconcilePanel'

// ─── Reconciling a payment with an invoice indexed to the euro ─────────────
//
// FlowBase's port of Mintflow's ReconcilePanel.indexed.render.test.tsx (plan
// 2026-12-12). The invoice becomes the P&L source at its booked cost; the
// payment is settled against it at the euro's rate on the payment's date, and
// the difference is booked automatically, as a loss in cash or a gain linked
// to the bill, both books at the payment's rates. No rate, or no template:
// refused, and nothing is written. Every firm, number and figure is invented.
//
// IX-71: 11.700,00 RSD, booked at 117, indexed to 100,00 EUR.

/** RSD per EUR; null when NBS has none. */
let mockEur: number | null = 118

jest.mock('../services/currencyService', () => ({
  ...jest.requireActual('../services/currencyService'),
  getRate: async (cur: string, date: string) => {
    if (cur === 'EUR') {
      if (mockEur === null) throw new Error('Kurs NBS nije dostupan')
      return { from: 'EUR', to: 'RSD', rate: mockEur, rsdRate: mockEur, date, source: 'test', isFallback: false }
    }
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'test', isFallback: false }
    throw new Error(`no ${cur}`)
  },
}))

interface Call { table: string; op: string; payload?: any; filters: [string, any][] }
let calls: Call[] = []
let rows: Record<string, any[]> = {}
/** `table:op` -> the message the database refuses it with. */
let refusals: Record<string, string> = {}
let seq = 0

function stubSupabase() {
  const from = (table: string) => {
    const call: Call = { table, op: 'select', filters: [] }
    let cols = ''
    // Only the columns asked for, as PostgREST returns them: a read that
    // leaves a column out gets none.
    const project = (r: any) => {
      const names = cols.split(',').map(s => s.trim()).filter(Boolean)
      if (!cols || cols.includes('*') || cols.includes('(') || names.some(n => !/^[a-z_][a-z0-9_]*$/i.test(n))) return r
      const out: any = {}
      for (const n of names) if (n in r) out[n] = r[n]
      return out
    }
    const settle = (one: boolean) => {
      calls.push(call)
      const refused = refusals[`${table}:${call.op}`]
      if (refused) return Promise.resolve({ data: null, error: { message: refused } })
      if (call.op === 'insert') {
        const made = { id: `${table}-${++seq}`, ...call.payload }
        return Promise.resolve({ data: one ? made : [made], error: null })
      }
      const all = (rows[table] || []).filter(r =>
        call.filters.every(([col, val]) => (Array.isArray(val) ? val.includes(r[col]) : r[col] === val)))
      const got = all.map(project)
      return Promise.resolve({ data: one ? (got[0] ?? null) : got, error: null })
    }
    const q: any = {
      select: (c?: string) => { if (call.op === 'select') cols = c || ''; return q },
      insert: (payload: any) => { call.op = 'insert'; call.payload = payload; return q },
      update: (payload: any) => { call.op = 'update'; call.payload = payload; return q },
      upsert: (payload: any) => {
        call.op = 'upsert'; call.payload = payload; calls.push(call)
        return Promise.resolve({ data: null, error: null })
      },
      eq: (col: string, val: any) => { call.filters.push([col, val]); return q },
      in: (col: string, val: any) => { call.filters.push([col, val]); return q },
      is: () => q,
      order: () => q,
      limit: () => q,
      single: () => settle(true),
      maybeSingle: () => settle(true),
      then: (onOk: any, onErr?: any) => settle(false).then(onOk, onErr),
    }
    return q
  }
  return { from }
}

jest.mock('../supabase', () => ({
  get supabase() { return (global as any).__reconcileIndexedClient },
}))

const FX_SCRIPT = {
  id: 'fx1', name: 'Kursne razlike', icon: '💱', sort_order: 1, pl_category: 'Finansije', pl_subcategory: 'Kursne razlike',
  department: 'Uprava', cf_type: 'one_time',
}

const BILL = {
  id: 'inv-ix', company_id: 'c1', document_type: 'invoice', invoice_number: 'IX-71', invoice_date: '2026-03-01', currency: 'RSD',
  amount: 11700, amount_rsd: 11700, amount_eur: 100, exchange_rate: 1, eur_rate: 117, paid_amount: 0, advance_deducted: 0,
  calculated_status: 'unpaid', partner_name: 'Dobavljač Primer doo', type: 'expense',
  index_currency: 'EUR', index_amount: 100, remaining_index: 100,
}

const payment = (amount: number) => ({
  id: 'tx1', company_id: 'c1', bank_id: 'b1', partner_id: 'p1', type: 'direct', tx_subtype: 'expense', currency: 'RSD',
  amount, exchange_rate: 1, eur_rate: 118, amount_rsd: amount, amount_eur: Math.round((amount / 118) * 100) / 100,
  transaction_date: '2026-03-04', statement_number: '12',
  partners: { name: 'Dobavljač Primer doo' }, companies: { name: 'Izmišljena Firma doo' }, banks: { name: 'Izmišljena Banka' },
})

const setUp = (paid: number, scripts: any[] = [FX_SCRIPT], bill: Record<string, any> = {}) => {
  calls = []
  seq = 0
  refusals = {}
  rows = {
    transactions: [payment(paid)],
    v_invoice_status: [{ ...BILL, ...bill }],
    invoice_transaction_links: [],
    invoices: [{ ...BILL, ...bill }],
    quick_fill_scripts: scripts,
  }
  ;(global as any).__reconcileIndexedClient = stubSupabase()
}

const panel = () => render(<ReconcilePanel sourceType="transaction" sourceId="tx1" onClose={() => {}} onReconciled={() => {}} />)
const invoicePanel = () => render(<ReconcilePanel sourceType="invoice" sourceId="inv-ix" onClose={() => {}} onReconciled={() => {}} />)
const link = async () => {
  fireEvent.click(await screen.findByText('+ Poveži'))
  await act(async () => { await new Promise(r => setTimeout(r, 10)) })
}
const save = async () => {
  fireEvent.click(screen.getByText(/Sačuvaj i upari/))
  await act(async () => { await new Promise(r => setTimeout(r, 50)) })
}
const upserts = () => calls.filter(c => c.table === 'invoice_transaction_links' && c.op === 'upsert').map(c => c.payload)
const inserts = (table: string) => calls.filter(c => c.table === table && c.op === 'insert').map(c => c.payload)

describe('uparivanje plaćanja sa fakturom vezanom za valutu', () => {
  it('kurs je porastao: predlaže ono što faktura traži, zatvara je i knjiži gubitak nepovezan', async () => {
    mockEur = 118
    setUp(11800)
    panel()
    await link()
    expect(Number((screen.getByRole('spinbutton') as HTMLInputElement).value)).toBe(11800)
    expect(screen.getByText(/negativna kursna razlika od 100,00 RSD/)).toBeInTheDocument()
    await save()
    await waitFor(() => expect(upserts()).toHaveLength(1))
    expect(upserts()[0]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: 'tx1', allocated_amount: 11700, allocated_amount_rsd: 11700 })
    const [loss] = inserts('transactions')
    expect(loss).toMatchObject({
      company_id: 'c1', bank_id: 'b1', partner_id: 'p1', transaction_date: '2026-03-04', statement_number: '12',
      tx_subtype: 'expense', currency: 'RSD', amount: 100, amount_rsd: 100, cf_type: 'accrual',
      note: 'Kursna razlika po fakturi IX-71 — plaćeno više nego što je fakturisano (vezano za EUR)',
      index_difference_of_tx: 'tx1', index_difference_of_invoice: 'inv-ix',
    })
    expect(inserts('invoice_transaction_links')).toHaveLength(0)
  })

  it('otvoreno sa fakture: gubitak se knjiži pod firmom, bankom, partnerom, datumom i izvodom plaćanja', async () => {
    mockEur = 118
    setUp(11800)
    invoicePanel()
    await link()
    expect(Number((screen.getByRole('spinbutton') as HTMLInputElement).value)).toBe(11800)
    expect(screen.getByText(/po kursu na dan 04\.03\.2026\. — sa njom se knjiži negativna kursna razlika od 100,00 RSD/)).toBeInTheDocument()
    await save()
    await waitFor(() => expect(upserts()).toHaveLength(1))
    expect(upserts()[0]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: 'tx1', allocated_amount: 11700 })
    expect(inserts('transactions')).toEqual([expect.objectContaining({
      company_id: 'c1', bank_id: 'b1', partner_id: 'p1', transaction_date: '2026-03-04', statement_number: '12',
      tx_subtype: 'expense', amount: 100, amount_rsd: 100,
      index_difference_of_tx: 'tx1', index_difference_of_invoice: 'inv-ix',
    })])
  })

  it('izlazna faktura: naplaćeno više po višem kursu, dobitak je novac i nije povezan', async () => {
    mockEur = 118
    setUp(11800, [FX_SCRIPT], { type: 'revenue' })
    rows.transactions = [{ ...payment(11800), tx_subtype: 'revenue' }]
    panel()
    await link()
    expect(screen.getByText(/pozitivna kursna razlika od 100,00 RSD/)).toBeInTheDocument()
    await save()
    await waitFor(() => expect(upserts()).toHaveLength(1))
    expect(upserts()[0]).toMatchObject({ allocated_amount: 11700 })
    expect(inserts('transactions')).toEqual([expect.objectContaining({
      tx_subtype: 'revenue', amount: 100, cf_type: 'accrual',
      note: 'Kursna razlika po fakturi IX-71 — naplaćeno više nego što je fakturisano (vezano za EUR)',
    })])
    expect(inserts('invoice_transaction_links')).toHaveLength(0)
  })

  it('predračun vezan za valutu nema P&L: zatvara se kao običan, po knjiženom iznosu, bez razlike', async () => {
    mockEur = 118
    setUp(11800, [FX_SCRIPT], { document_type: 'proforma' })
    panel()
    await link()
    expect(Number((screen.getByRole('spinbutton') as HTMLInputElement).value)).toBe(11700)
    expect(screen.queryByText(/vezanu za EUR/)).toBeNull()
    await save()
    await waitFor(() => expect(upserts()).toHaveLength(1))
    expect(upserts()[0]).toMatchObject({ allocated_amount: 11700 })
    expect(inserts('transactions')).toHaveLength(0)
  })

  it('P&L oznaka fakture odbijena: razlika se ne knjiži', async () => {
    mockEur = 118
    setUp(11800)
    refusals['invoices:update'] = 'oznaka odbijena'
    panel()
    await link()
    await save()
    expect(await screen.findByText(/oznaka odbijena/)).toBeInTheDocument()
    expect(inserts('transactions')).toHaveLength(0)
  })

  it('šabloni ne mogu da se pročitaju: to se kaže, ne da šablona nema, i ništa se ne upisuje', async () => {
    mockEur = 118
    setUp(11800)
    refusals['quick_fill_scripts:select'] = 'permission denied for quick_fill_scripts'
    panel()
    await link()
    await save()
    expect(await screen.findByText(/Šabloni brze popune nisu mogli da se pročitaju.*permission denied for quick_fill_scripts/)).toBeInTheDocument()
    expect(screen.queryByText(/Nema šablona/)).toBeNull()
    expect(upserts()).toHaveLength(0)
  })

  it('kurs je pao: zatvara je, a dobitak je obračunska stavka povezana sa fakturom', async () => {
    mockEur = 116
    setUp(11600)
    rows.transactions = [{ ...payment(11600), eur_rate: 116, amount_eur: 100 }]
    panel()
    await link()
    expect(Number((screen.getByRole('spinbutton') as HTMLInputElement).value)).toBe(11600)
    await save()
    await waitFor(() => expect(upserts()).toHaveLength(1))
    expect(upserts()[0]).toMatchObject({ allocated_amount: 11600 })
    const [gain] = inserts('transactions')
    expect(gain).toMatchObject({ tx_subtype: 'revenue', amount: 100, cf_type: 'accrual' })
    expect(inserts('invoice_transaction_links')).toEqual([
      expect.objectContaining({ invoice_id: 'inv-ix', transaction_id: 'transactions-1', allocated_amount: 100, allocated_amount_rsd: 100 }),
    ])
  })

  it('nema kursa evra na dan plaćanja: faktura se ne povezuje, i kaže se zašto', async () => {
    mockEur = null
    setUp(11800)
    panel()
    await link()
    expect(screen.getByText(/Faktura IX-71 je vezana za EUR, a kurs EUR za 04\.03\.2026\. nije dostupan/)).toBeInTheDocument()
    expect(screen.queryByRole('spinbutton')).toBeNull()
    expect(upserts()).toHaveLength(0)
  })

  it('nema šablona za kursne razlike: odbija se pre ičeg upisanog', async () => {
    mockEur = 118
    setUp(11800, [])
    panel()
    await link()
    await save()
    expect(await screen.findByText(/Faktura IX-71 je vezana za EUR, a njena kursna razlika se knjiži sa plaćanjem\./)).toBeInTheDocument()
    expect(upserts()).toHaveLength(0)
    expect(calls.some(c => c.op === 'insert' || c.op === 'update')).toBe(false)
  })
})

describe('faktura vezana za valutu sa knjižnim odobrenjem ili iskorišćenim avansom', () => {
  // IX-71 (11.700 indexed to 100 EUR) with a tenth of it taken off (a credit
  // note of -1.170, or an advance that already paid 1.170): owed 10.530
  // booked, 90 EUR. Paid at 118: 10.620, settling the 10.530 with a cash loss
  // of 90 -- not, read as owed in full, a false gain of 1.080.
  const cases: [string, Record<string, any>][] = [
    ['knjižno odobrenje', { adjustments: -1170, remaining_index: 90 }],
    ['iskorišćen avans', { advance_used: 1170, remaining_index: 90 }],
  ]

  it.each(cases)('%s, otvoreno sa plaćanja: zatvara 10.530 i knjiži gubitak od 90, ne lažni dobitak', async (_name, over) => {
    mockEur = 118
    setUp(10620, [FX_SCRIPT], over)
    panel()
    await link()
    expect(Number((screen.getByRole('spinbutton') as HTMLInputElement).value)).toBe(10620)
    await save()
    await waitFor(() => expect(upserts()).toHaveLength(1))
    expect(upserts()[0]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: 'tx1', allocated_amount: 10530 })
    expect(inserts('transactions')).toEqual([expect.objectContaining({ tx_subtype: 'expense', amount: 90, cf_type: 'accrual' })])
    expect(inserts('invoice_transaction_links')).toHaveLength(0)
  })

  it.each(cases)('%s, otvoreno sa fakture: predlaže 10.620, zatvara 10.530 i knjiži gubitak od 90', async (_name, over) => {
    mockEur = 118
    setUp(10620, [FX_SCRIPT], over)
    // `invoices` carries neither the notes nor the advances used, nor
    // remaining_index: only the view does.
    const { remaining_index: _ri, ...table } = BILL
    rows.invoices = [table]
    invoicePanel()
    await link()
    expect(Number((screen.getByRole('spinbutton') as HTMLInputElement).value)).toBe(10620)
    await save()
    await waitFor(() => expect(upserts()).toHaveLength(1))
    expect(upserts()[0]).toMatchObject({ allocated_amount: 10530 })
    expect(inserts('transactions')).toEqual([expect.objectContaining({ tx_subtype: 'expense', amount: 90 })])
    expect(inserts('invoice_transaction_links')).toHaveLength(0)
  })
})
