import React from 'react'
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import TransactionDialog from './TransactionDialog'

// ── A payment typed in the transaction dialog against an indexed bill ──────
//
// FlowBase's port of Mintflow's TransactionDialog.indexed.render.test.tsx
// (plan 2026-12-12). Ticked, the bill proposes what it needs at the euro's
// rate on the payment's date. Saved, it is settled at that rate, measured in
// euros, and its currency difference is booked automatically. No rate, or no
// currency-difference template: refused before anything is written. A saved
// payment that settled one is held as it was settled. The harness is the
// refund test's. Every firm, number and figure is invented.


jest.mock('../supabase', () => {
  const db: any = { rows: {} as Record<string, any[]>, writes: [] as any[], seq: 0 }

  const make = (table: string) => {
    const st: any = {
      op: 'select', payload: null, filters: [] as [string, any][],
      single: false, head: false, cols: '', order: [] as [string, boolean][],
    }
    const matches = (r: any) => st.filters.every((f: [string, any]) => r[f[0]] === f[1])
    const sorted = (rows: any[]) => {
      if (st.order.length === 0) return rows
      return [...rows].sort((a, b) => {
        for (const [col, asc] of st.order as [string, boolean][]) {
          const x = a[col]
          const y = b[col]
          if (x === y) continue
          if (x === null || x === undefined) return 1
          if (y === null || y === undefined) return -1
          const d = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
          if (d !== 0) return asc ? d : -d
        }
        return 0
      })
    }
    function project(row: any) {
      const cols = String(st.cols || '').trim()
      if (!cols || cols.includes('*') || cols.includes('(')) return row
      const names = cols.split(',').map(s2 => s2.trim()).filter(Boolean)
      if (names.some(n => !/^[a-z_][a-z0-9_]*$/i.test(n))) return row
      const out: any = {}
      for (const n of names) out[n] = row[n]
      return out
    }
    const settle = () => {
      if (st.op === 'insert' || st.op === 'upsert') {
        const list = Array.isArray(st.payload) ? st.payload : [st.payload]
        const made = list.map((p: any) => ({ id: `${table}-${++db.seq}`, ...p }))
        db.writes.push({ table, op: st.op, rows: made, payload: st.payload, filters: st.filters })
        db.rows[table] = [...(db.rows[table] || []), ...made]
        const back = made.map(project)
        return { data: st.single ? back[0] : back, error: null }
      }
      if (st.op === 'update') {
        db.writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        const hit = (db.rows[table] || []).filter(matches)
        db.rows[table] = (db.rows[table] || []).map((r: any) => (matches(r) ? { ...r, ...st.payload } : r))
        return { data: hit.map((r: any) => project({ ...r, ...st.payload })), error: null }
      }
      if (st.op === 'delete') {
        db.writes.push({ table, op: 'delete', filters: st.filters })
        db.rows[table] = (db.rows[table] || []).filter((r: any) => !matches(r))
        return { data: [], error: null }
      }
      const rows = sorted((db.rows[table] || []).filter(matches)).map(project)
      if (st.single) return { data: rows[0] ?? null, error: null }
      if (st.head) return { data: null, count: rows.length, error: null }
      return { data: rows, count: rows.length, error: null }
    }
    const c: any = {}
    c.select = (cols: string, opts?: any) => {
      st.cols = cols || ''
      if (opts && opts.head) st.head = true
      return c
    }
    c.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return c }
    c.update = (payload: any) => { st.op = 'update'; st.payload = payload; return c }
    c.upsert = (payload: any) => { st.op = 'upsert'; st.payload = payload; return c }
    c.delete = () => { st.op = 'delete'; return c }
    c.eq = (col: string, v: any) => { st.filters.push([col, v]); return c }
    c.single = () => { st.single = true; return Promise.resolve(settle()) }
    c.maybeSingle = () => { st.single = true; return Promise.resolve(settle()) }
    c.order = (col: string, opts?: { ascending?: boolean }) => {
      st.order.push([col, opts?.ascending !== false])
      return c
    }
    ;['neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'or', 'filter', 'limit', 'ilike', 'range']
      .forEach(m => { c[m] = () => c })
    c.then = (ok: any, err: any) => Promise.resolve(settle()).then(ok, err)
    return c
  }

  return { supabase: { from: make, rpc: () => Promise.resolve({ data: null, error: null }) }, __db: db }
})
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = {
    companies: [{ id: 'co', name: 'Izmišljena Firma doo', currencies: ['RSD', 'EUR'] }],
    defaultCompany: { id: 'co', name: 'Izmišljena Firma doo' }, showPicker: false, loading: false,
  }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/ProjectsContext', () => {
  const ctx = { projects: [] }
  return { useProjects: () => ctx }
})
jest.mock('../contexts/SystemCategoriesContext', () => {
  const ctx = { map: {}, loading: false }
  return { useSystemCategories: () => ctx }
})
/** RSD per EUR on the payment date; null when NBS has none. */
let mockEur: number | null = 118
jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: mockEur ?? 118, usdRate: 100, source: 'test' }),
}))
jest.mock('../services/currencyService', () => ({
  ...jest.requireActual('../services/currencyService'),
  getRate: async (cur: string, date: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'test', isFallback: false }
    if (cur === 'EUR') {
      if (mockEur === null) throw new Error('Kurs NBS nije dostupan')
      return { from: 'EUR', to: 'RSD', rate: mockEur, rsdRate: mockEur, date, source: 'test', isFallback: false }
    }
    throw new Error(`no ${cur}`)
  },
}))
jest.mock('../services/allPartners', () => ({
  fetchAllPartners: async () => [{ id: 'p1', name: 'Dobavljač Primer doo' }],
}))
jest.mock('./SplitEditor', () => () => null)
jest.mock('./ProjectSelect', () => () => null)
jest.mock('./CreditInstallmentSelector', () => () => null)

const db = () => (jest.requireMock('../supabase') as any).__db

const FX_SCRIPT = {
  id: 'fx1', name: 'Kursne razlike', icon: '💱', sort_order: 1, pl_category: 'Finansije', pl_subcategory: 'Kursne razlike',
  department: 'Uprava', cf_type: 'one_time',
}

/** IX-71 as the view reads it: 11.700,00 RSD booked at 117, indexed to 100,00 EUR. */
const BILL = {
  id: 'inv-ix', company_id: 'co', document_type: 'invoice', type: 'expense', calculated_status: 'unpaid',
  invoice_number: 'IX-71', partner_name: 'Dobavljač Primer doo', invoice_date: '2026-03-01', due_date: '2026-03-30',
  currency: 'RSD', amount: 11700, amount_rsd: 11700, exchange_rate: 1, eur_rate: 117,
  paid_amount: 0, advance_deducted: 0, index_currency: 'EUR', index_amount: 100, remaining_index: 100,
}

beforeEach(() => {
  const d = db()
  d.seq = 0
  d.writes.length = 0
  mockEur = 118
  d.rows = {
    banks: [{ id: 'b1', name: 'Izmišljena Banka RSD', company_id: 'co', currency: 'RSD' }],
    pl_categories: [], pl_subcategories: [], departments: [], partner_accounts: [],
    quick_fill_scripts: [FX_SCRIPT], pl_splits: [],
    v_invoice_status: [{ ...BILL }], invoices: [{ id: 'inv-ix', status: 'unpaid' }],
    invoice_transaction_links: [], transactions: [], passthrough: [], credits: [], credit_installments: [],
  }
})

afterEach(cleanup)

const goTo = (title: string) => fireEvent.click(screen.getAllByText(title)[0])
const underLabel = (label: string) => {
  const lbl = screen.getAllByText((_t, el) =>
    el?.tagName === 'LABEL' && (el.textContent || '').startsWith(label))[0]
  return lbl.parentElement!.querySelector('select') as HTMLSelectElement
}
const dateField = () => screen.getAllByText((_t, el) =>
  el?.tagName === 'LABEL' && (el.textContent || '').startsWith('Datum transakcije'))[0]
  .parentElement!.querySelector('input') as HTMLInputElement
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => { await new Promise(r => setTimeout(r, 0)) })
  }
}
const SAVE = /^(Proknjiži transakciju|Sačuvaj izmene)$/
const DONE = /^Transakcija je (proknjižena|izmenjena)\.$/

/** A new RSD payment of `paid` dated 04.03.2026., IX-71 ticked. */
const payIX = async (paid: string) => {
  render(<TransactionDialog onClose={jest.fn()} />)
  await screen.findByText('Nova transakcija')
  await waitFor(() => expect(underLabel('Banka / račun').querySelectorAll('option').length).toBe(2))
  fireEvent.change(underLabel('Banka / račun'), { target: { value: 'b1' } })
  fireEvent.change(underLabel('Valuta'), { target: { value: 'RSD' } })
  fireEvent.change(dateField(), { target: { value: '2026-03-04' } })
  goTo('Iznos i valuta')
  fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: paid } })
  fireEvent.click(screen.getByText('Preuzmi'))
  await screen.findByText('Izvor: test')
  goTo('Tip i klasifikacija')
  fireEvent.click(screen.getAllByText('Plaćanje fakture')[0])
  fireEvent.click((await screen.findAllByText('+ Dodaj'))[0])
  await settle()
}

const press = async () => {
  if (!screen.queryByText(SAVE)) goTo('Pregled')
  fireEvent.click(await screen.findByText(SAVE))
  await settle()
}

const written = (table: string) => db().writes
  .filter((w: any) => w.table === table && (w.op === 'insert' || w.op === 'upsert')).flatMap((w: any) => w.rows)
const diffRows = () => written('transactions').filter((t: any) => /Kursna razlika/.test(t.note || ''))
const allocationField = () => Array.from(document.querySelectorAll('input[type="number"]'))
  .find(el => (el as HTMLInputElement).style.width === '130px') as HTMLInputElement

describe('plaćanje uneto na fakturu vezanu za valutu', () => {
  it('kurs je porastao: predlaže ono što treba, zatvara, a gubitak se knjiži sam', async () => {
    await payIX('11800')
    // What 100 EUR costs on the payment date, not the booked 11.700.
    await waitFor(() => expect(Number(allocationField().value)).toBe(11800))
    expect(screen.getByText(/negativna kursna razlika od 100,00/)).toBeInTheDocument()
    await press()
    expect(await screen.findByText(DONE)).toBeInTheDocument()

    const payment = written('transactions').find((t: any) => t.type === 'invoice_payment')
    const links = written('invoice_transaction_links')
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ invoice_id: 'inv-ix', transaction_id: payment.id, allocated_amount: 11700, allocated_amount_rsd: 11700 })
    expect(diffRows()).toHaveLength(1)
    expect(diffRows()[0]).toMatchObject({
      tx_subtype: 'expense', currency: 'RSD', amount: 100, amount_rsd: 100, cf_type: 'accrual', bank_id: 'b1',
      index_difference_of_tx: payment.id, index_difference_of_invoice: 'inv-ix',
      note: 'Kursna razlika po fakturi IX-71 — plaćeno više nego što je fakturisano (vezano za EUR)',
    })
    expect(links[0].allocated_amount + diffRows()[0].amount).toBe(payment.amount)
  })

  it('kurs je pao: zatvara, a dobitak je obračunska stavka povezana sa njom', async () => {
    mockEur = 116
    await payIX('11600')
    await waitFor(() => expect(Number(allocationField().value)).toBe(11600))
    await press()
    expect(await screen.findByText(DONE)).toBeInTheDocument()

    const [gain] = diffRows()
    const links = written('invoice_transaction_links')
    expect(gain).toMatchObject({ tx_subtype: 'revenue', amount: 100, cf_type: 'accrual' })
    expect(links.map((l: any) => l.allocated_amount)).toEqual([11600, 100])
    expect(links[1].transaction_id).toBe(gain.id)
  })

  it('nema kursa evra na dan plaćanja: odbija se, ništa nije upisano', async () => {
    mockEur = null
    await payIX('11800')
    expect(await screen.findAllByText(/Faktura IX-71 je vezana za EUR, a kurs EUR za 04\.03\.2026\. nije dostupan/)).not.toHaveLength(0)
    await press()
    expect(written('transactions')).toHaveLength(0)
    expect(written('invoice_transaction_links')).toHaveLength(0)
  })

  it('uklonjena i ponovo označena: opet predlaže ono što treba, ne knjiženi iznos', async () => {
    await payIX('11800')
    await waitFor(() => expect(Number(allocationField().value)).toBe(11800))
    fireEvent.change(allocationField(), { target: { value: '5000' } })
    fireEvent.click(screen.getByText('✕ Ukloni'))
    fireEvent.click(await screen.findByText('+ Dodaj'))
    await settle()
    await waitFor(() => expect(Number(allocationField().value)).toBe(11800))
  })

  it('promenjen datum: iznos prati kurs novog datuma', async () => {
    await payIX('11800')
    await waitFor(() => expect(Number(allocationField().value)).toBe(11800))
    mockEur = 117.5
    goTo('Osnovni podaci')
    fireEvent.change(dateField(), { target: { value: '2026-03-05' } })
    goTo('Tip i klasifikacija')
    await waitFor(() => expect(Number(allocationField().value)).toBe(11750))
  })

  it('nema šablona za kursne razlike: to se kaže, ništa nije upisano', async () => {
    db().rows.quick_fill_scripts = []
    await payIX('11800')
    expect(await screen.findAllByText(/Nema šablona za kursne razlike/)).not.toHaveLength(0)
    await press()
    expect(written('transactions')).toHaveLength(0)
    expect(written('invoice_transaction_links')).toHaveLength(0)
  })
})

describe('dve fakture vezane za valutu na jednom plaćanju', () => {
  it('kaže da se svaka zatvara po kursu na dan plaćanja', async () => {
    db().rows.v_invoice_status.push({ ...BILL, id: 'inv-ix2', invoice_number: 'IX-72' })
    await payIX('23600')
    fireEvent.click((await screen.findAllByText('+ Dodaj'))[0])
    await settle()
    const note = await screen.findByText(/su vezane za stranu valutu/)
    expect(note.textContent).toBe('IX-71, IX-72 su vezane za stranu valutu: zatvaraju se po kursu na dan 04.03.2026., a kursne razlike se knjiže automatski.')
  })
})

describe('sačuvano plaćanje koje zatvara fakturu vezanu za valutu', () => {
  const TX = {
    id: 'tx-9', company_id: 'co', bank_id: 'b1', partner_id: null,
    transaction_date: '2026-03-04', statement_number: '7',
    type: 'invoice_payment', tx_subtype: 'expense', is_advance: false,
    currency: 'RSD', amount: 11800, exchange_rate: 1, eur_rate: 118, amount_rsd: 11800, amount_eur: 100,
    is_indexed: false, pl_impact: false, pl_category: null, pl_subcategory: null, department: null,
    dept_subcategory: null, expense_description: null, revenue_stream: null, project_id: null, dept_split_type: 'none',
    cf_type: null, cf_frequency: null, cf_next_month_est: null, cf_accrual_from: null, cf_accrual_to: null,
    cf_capex_months: null, cf_reimbursable_date: null, account_number: null, model: null, reference_number: null,
    note: 'Plaćeno', tags: null, status: 'posted',
  }
  const open = async () => {
    db().rows.transactions = [{ ...TX }]
    db().rows.v_invoice_status = [{ ...BILL, paid_amount: 11700, calculated_status: 'paid' }]
    db().rows.invoice_transaction_links = [{
      invoice_id: 'inv-ix', transaction_id: 'tx-9', allocated_amount: 11700, allocated_amount_rsd: 11700,
      invoices: { ...BILL, project_id: null, parent_invoice_id: null, partners: { name: 'Dobavljač Primer doo' } },
    }]
    render(<TransactionDialog onClose={jest.fn()} transaction={{ ...TX }} />)
    await screen.findByText('Izmena transakcije')
    await settle()
  }
  const HELD = /je vezana za EUR, a ovo plaćanje ju je zatvorilo zajedno sa kursnom razlikom, pa se ovde ne može promeniti: iznos\. Odvojite fakturu i sačuvajte, pa je ponovo povežite — kursna razlika se uklanja zajedno sa vezom\./
  const transactionUpdates = () => db().writes.filter((w: any) => w.table === 'transactions' && w.op === 'update')

  it('iznos se drži: čuvanje se odbija sa izlazom, ništa nije upisano', async () => {
    await open()
    goTo('Iznos i valuta')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '12000' } })
    await press()
    expect((await screen.findAllByText(HELD)).length).toBeGreaterThan(0)
    expect(transactionUpdates()).toHaveLength(0)
  })

  it('i datum se drži, i imenuje se', async () => {
    await open()
    fireEvent.change(dateField(), { target: { value: '2026-03-05' } })
    await press()
    expect((await screen.findAllByText(/pa se ovde ne može promeniti: datum\./)).length).toBeGreaterThan(0)
    expect(transactionUpdates()).toHaveLength(0)
  })

  it('premešteno u prolaznu stavku: odbija se dok je faktura povezana, ništa se ne premešta', async () => {
    await open()
    db().rows.transactions.push({ id: 'diff-9', type: 'direct', amount: 100, index_difference_of_tx: 'tx-9', index_difference_of_invoice: 'inv-ix', deleted_at: null })
    goTo('Tip i klasifikacija')
    fireEvent.click(screen.getAllByText('Prolazna stavka')[0])
    await settle()
    await press()
    expect((await screen.findAllByText(/Ovo plaćanje zatvara fakturu vezanu za valutu — prvo odvojite fakturu, pa ga premestite\./)).length).toBeGreaterThan(0)
    expect(db().rows.passthrough || []).toHaveLength(0)
    expect(db().rows.invoice_transaction_links).toHaveLength(1)
  })

  it('napomena se ne drži', async () => {
    await open()
    goTo('Pregled')
    expect(screen.queryByText(/ne može promeniti/)).toBeNull()
  })
})

describe('faktura vezana za valutu sa knjižnim odobrenjem ili iskorišćenim avansom', () => {
  // IX-71 with a tenth taken off (a credit note of -1.170, or an advance that
  // already paid 1.170): owed 10.530 booked, 90 EUR. Paid at 118: 10.620,
  // settling the 10.530 with a cash loss of 90 -- the view's own remainder.
  it.each([
    ['knjižno odobrenje', { adjustments: -1170, remaining_index: 90 }],
    ['iskorišćen avans', { advance_used: 1170, remaining_index: 90 }],
  ])('%s: zatvara 10.530 i knjiži gubitak od 90', async (_name, over) => {
    db().rows.v_invoice_status = [{ ...BILL, ...over }]
    await payIX('10620')
    await waitFor(() => expect(Number(allocationField().value)).toBe(10620))
    await press()
    expect(await screen.findByText(DONE)).toBeInTheDocument()
    expect(written('invoice_transaction_links')).toEqual([expect.objectContaining({ invoice_id: 'inv-ix', allocated_amount: 10530 })])
    expect(diffRows()).toEqual([expect.objectContaining({ tx_subtype: 'expense', amount: 90 })])
  })
})
