import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import Transactions from './Transactions'

/**
 * Deleting a credit payment's BANK LINE alone.
 *
 * Since 20261125090000 a statement stamps the instalment it paid with the bank
 * line, so deleting that line from the General Ledger reopens the instalment --
 * and the principal and interest legs it posted stay in the P&L. The question
 * before the delete has to say so, in plain words, or paying the instalment
 * again books it twice. Every firm is invented.
 */

jest.setTimeout(30000)

jest.mock('../contexts/AuthContext', () => ({
  ...jest.requireActual('../contexts/AuthContext'),
  useAuth: () => ({ user: { id: 'u1' }, canSeePage: () => true }),
}))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'c1', name: 'Gradnja Primer doo', currency: 'RSD', currencies: ['RSD'] }], showPicker: false }),
}))
jest.mock('../contexts/ProjectsContext', () => ({ useProjects: () => ({ projects: [], loading: false }) }))
jest.mock('../contexts/DataRefreshContext', () => ({ useDataRefresh: () => ({ invalidate: () => {} }) }))

jest.mock('../components/TransactionDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/InvoiceDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BulkImport', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/SefInboxDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/BankStatementDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/PayrollImportDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/ReconcilePanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/AutoMatchPanel', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/InvoiceDocumentsDialog', () => ({ __esModule: true, default: () => null }))

// The credit-payment service is under test in its own file; here the page's
// use of it is: what it asks, which call it makes, what it shows.
jest.mock('../services/creditPaymentRemoval', () => ({
  ...jest.requireActual('../services/creditPaymentRemoval'),
  readCreditPayment: jest.fn(),
  summarizeForDelete: jest.fn(),
  removeCreditPayment: jest.fn(),
  repriceAndSay: jest.fn(),
}))

jest.mock('../supabase', () => {
  const rowsOf = (table: string): any[] => (global as any).__ledgerDb[table] || []
  const chain = (table: string) => {
    const st = { head: false, from: 0 }
    const result = () => {
      const failed = ((global as any).__ledgerFail || {})[table]
      if (failed) return { data: null, count: null, error: { message: failed } }
      const rows = rowsOf(table)
      if (st.head) return { count: rows.length, data: null, error: null }
      return { data: st.from > 0 ? [] : rows, error: null }
    }
    const c: any = {}
    c.select = (_cols: string, opts?: any) => { if (opts && opts.head) st.head = true; return c }
    c.range = (from: number) => { st.from = from; return c }
    ;['order', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'not', 'filter', 'limit', 'ilike', 'or']
      .forEach(m => { c[m] = () => c })
    c.single = () => Promise.resolve({ data: rowsOf(table)[0] ?? null, error: null })
    c.then = (ok: any, err: any) => Promise.resolve(result()).then(ok, err)
    return c
  }
  return { supabase: {
    from: (table: string) => { ((global as any).__ledgerReads ||= []).push(table); return chain(table) },
    rpc: (fn: string, args: any) => {
      ((global as any).__ledgerRpcCalls ||= []).push({ fn, args })
      return Promise.resolve((global as any).__ledgerRpc ?? { data: {}, error: null })
    },
  } }
})

const tx = (id: string, note: string, over: Record<string, any>) => ({
  id, note, partners: { name: 'Banka Primer' }, partner_id: 'p1', bank_id: 'b1', import_batch_id: 'batch-1',
  transaction_date: '2026-10-13', tx_subtype: 'expense',
  companies: { name: 'Gradnja Primer doo' }, banks: { name: 'Banka Primer' },
  amount: 1200, currency: 'RSD', amount_rsd: 1200, amount_eur: null,
  ...over,
})

const openTransactions = async (rows: any[], instalments: any[], more: Record<string, any[]> = {}) => {
  ;(global as any).__ledgerDb = { transactions: rows, v_invoice_status: [], credit_installments: instalments, ...more }
  render(<Transactions />)
  fireEvent.click(await screen.findByText(/Transakcije/, { selector: 'button, button *' }))
  await screen.findByText(rows[0].note)
}

/** The table row that shows this text. */
// eslint-disable-next-line testing-library/no-node-access
const rowOf = (text: string): HTMLElement => screen.getByText(text).closest('tr') as HTMLElement

/** Press Obriši on a row and return what the confirm asked; nothing is deleted. */
const askedOnDelete = async (note: string): Promise<string> => {
  const confirm = jest.spyOn(window, 'confirm').mockImplementation(() => false)
  const tr = rowOf(note)
  fireEvent.click(within(tr).getByText('···'))
  fireEvent.click(within(tr).getByText('🗑 Obriši'))
  await waitFor(() => expect(confirm).toHaveBeenCalled())
  const text = String(confirm.mock.calls[0][0])
  confirm.mockRestore()
  return text
}

const removal = () => jest.requireMock('../services/creditPaymentRemoval') as Record<string, jest.Mock>
const rpcCalls = (): { fn: string; args: any }[] => (global as any).__ledgerRpcCalls || []
/** How many times the page has read the ledger list so far: a refresh reads `transactions` again. */
const listReads = () => ((global as any).__ledgerReads || []).filter((t: string) => t === 'transactions').length

beforeEach(() => {
  ;(global as any).__ledgerRpcCalls = []
  ;(global as any).__ledgerReads = []
  // A row of no linked payment, unless a test says otherwise: the path as before.
  removal().readCreditPayment.mockReset().mockResolvedValue({ ok: true, linked: false })
  removal().summarizeForDelete.mockReset()
  removal().removeCreditPayment.mockReset()
  removal().repriceAndSay.mockReset().mockResolvedValue([])
})

/** Press Obriši on a row, answer the confirm, and return what it asked. */
const answerDelete = async (note: string, answer: boolean): Promise<string> => {
  const confirm = jest.spyOn(window, 'confirm').mockImplementation(() => answer)
  const tr = rowOf(note)
  fireEvent.click(within(tr).getByText('···'))
  fireEvent.click(within(tr).getByText('🗑 Obriši'))
  await waitFor(() => expect(confirm).toHaveBeenCalled())
  const text = String(confirm.mock.calls[0][0])
  confirm.mockRestore()
  return text
}

const LEGS_STAY = 'Brisanje ponovo otvara ratu, ali redovi glavnice i kamate koje je proknjižila (2 reda) '
  + 'ostaju u P&L-u. Obrišite i te redove, ili umesto toga obrišite ceo izvod — inače će rata '
  + 'biti proknjižena dvaput kada se ponovo plati.'

describe('deleting a credit payment’s bank line alone', () => {
  it('says the principal and interest rows stay in the P&L when the line settled an instalment', async () => {
    await openTransactions([
      tx('t-line', 'KREDIT RATA 4', { type: 'credit_payment', pl_impact: false }),
      tx('t-p', 'GLAVNICA RATA 4', { type: 'credit_payment', pl_impact: true, amount: 1000 }),
      tx('t-i', 'KAMATA RATA 4', { type: 'credit_payment', pl_impact: true, amount: 200 }),
    ], [{ id: 'i1' }])
    const text = await askedOnDelete('KREDIT RATA 4')
    expect(text).toContain('To je stavka izvoda kojom je plaćen kredit; platila je 1 ratu kredita.')
    expect(text).toContain(LEGS_STAY)
  })

  it('says one row for an interest-only instalment', async () => {
    await openTransactions([
      tx('t-line', 'KREDIT RATA 1', { type: 'credit_payment', pl_impact: false }),
      tx('t-i', 'KAMATA RATA 1', { type: 'credit_payment', pl_impact: true, amount: 350 }),
    ], [{ id: 'i1' }])
    expect(await askedOnDelete('KREDIT RATA 1')).toContain(
      'ali red glavnice ili kamate koji je proknjižila ostaje u P&L-u. Obrišite i taj red,')
  })

  it('asks the plain question for a leg, which reopens nothing', async () => {
    await openTransactions([tx('t-leg', 'KAMATA RATA 4', { type: 'credit_payment', pl_impact: true })], [{ id: 'i1' }])
    expect(await askedOnDelete('KAMATA RATA 4')).toBe('Obrisati ovu transakciju?')
  })

  it('asks the plain question for an ordinary row', async () => {
    await openTransactions([tx('t-x', 'KANCELARIJSKI MATERIJAL', { type: 'direct', pl_impact: true, pl_category: 'Kancelarija' })], [])
    expect(await askedOnDelete('KANCELARIJSKI MATERIJAL')).toBe('Obrisati ovu transakciju?')
  })

  it('asks the plain question for a credit bank line that settled nothing', async () => {
    await openTransactions([tx('t-line', 'KREDIT RATA 5', { type: 'credit_payment', pl_impact: false })], [])
    expect(await askedOnDelete('KREDIT RATA 5')).toBe('Obrisati ovu transakciju?')
  })
})

// ── A movement on a revolving line (Mintflow 3122e03 + 555e321) ────────────

describe('deleting a row that carries a movement on a revolving line', () => {
  afterEach(() => { delete (global as any).__ledgerFail; delete (global as any).__ledgerRpc })

  const repayment = { kind: 'repay', amount: 1000, credits: { name: 'Linija Primer', currency: 'RSD' } }

  it('names the line and says it owes the repayment again, before confirm', async () => {
    await openTransactions([tx('t-line', 'POVRACAJ LINIJA', { type: 'credit_payment', pl_impact: false })], [],
      { credit_movements: [repayment] })
    const text = await askedOnDelete('POVRACAJ LINIJA')
    expect(text).toContain('Ova stavka je upisala povraćaj glavnice od 1.000,00 RSD na liniji „Linija Primer“.')
    expect(text).toContain('linija ponovo duguje taj iznos')
    expect(text).toContain('Red glavnice koji je proknjižen uz povraćaj ostaje u P&L-u')
  })

  it('says the movements could not be checked when the read fails', async () => {
    ;(global as any).__ledgerFail = { credit_movements: 'Failed to fetch' }
    await openTransactions([tx('t-x', 'UPLATA SA LINIJE', { type: 'direct', pl_impact: true })], [])
    const text = await askedOnDelete('UPLATA SA LINIJE')
    expect(text).not.toBe('Obrisati ovu transakciju?')
    expect(text).toContain('Nije bilo moguće proveriti da li je ova stavka upisala povlačenje ili povraćaj glavnice')
  })

  it('says how many movements the delete removed, afterwards', async () => {
    ;(global as any).__ledgerRpc = { data: { movements_deleted: 1 }, error: null }
    await openTransactions([tx('t-line', 'POVRACAJ LINIJA', { type: 'credit_payment', pl_impact: false })], [],
      { credit_movements: [repayment] })
    const confirm = jest.spyOn(window, 'confirm').mockImplementation(() => true)
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    const tr = rowOf('POVRACAJ LINIJA')
    fireEvent.click(within(tr).getByText('···'))
    fireEvent.click(within(tr).getByText('🗑 Obriši'))
    await waitFor(() => expect(alert).toHaveBeenCalled())
    expect(String(alert.mock.calls[0][0]))
      .toContain('Uklonjeno povlačenja i povraćaja glavnice sa revolving linija: 1.')
    confirm.mockRestore(); alert.mockRestore()
  })
})

describe('the line a delete moved is repriced afterwards (delivery 2)', () => {
  afterEach(() => { delete (global as any).__ledgerRpc })

  const repayment = { kind: 'repay', amount: 1000, credits: { name: 'Linija Primer', currency: 'RSD' } }

  it('the question says the schedule is repriced, not that the owner must make it', async () => {
    await openTransactions([tx('t-line', 'POVRACAJ LINIJA', { type: 'credit_payment', pl_impact: false })], [],
      { credit_movements: [repayment] })
    const text = await askedOnDelete('POVRACAJ LINIJA')
    expect(text).toContain('Plan otplate kamate linije ponovo se obračunava od meseca tog kretanja. '
      + 'Ako to ne uspe, biće vam rečeno posle brisanja.')
    expect(text).not.toContain('Napravi plan otplate')
  })

  it('reprices a line the one-row cascade names, and says it was repriced', async () => {
    ;(global as any).__ledgerRpc = {
      data: { movements_deleted: 1, reprice: [{ credit_id: 'cr-r', from_month: '2027-03' }] }, error: null,
    }
    await openTransactions([tx('t-line', 'POVRACAJ LINIJA', { type: 'credit_payment', pl_impact: false })], [],
      { credit_movements: [repayment] })
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    await answerDelete('POVRACAJ LINIJA', true)
    await waitFor(() => expect(alert).toHaveBeenCalled())
    expect(removal().repriceAndSay).toHaveBeenCalledWith(expect.anything(), [{ creditId: 'cr-r', fromMonth: '2027-03' }], 'row')
    expect(String(alert.mock.calls[0][0])).toBe('Transakcija je obrisana. Uklonjeno povlačenja i povraćaja glavnice '
      + 'sa revolving linija: 1. Dug tih linija vraćen je na iznos pre te stavke, a plan otplate kamate ponovo je '
      + 'obračunat od meseca tog kretanja.')
    alert.mockRestore()
  })

  it('says what the reprice could not do, in its own words', async () => {
    ;(global as any).__ledgerRpc = {
      data: { movements_deleted: 1, reprice: [{ credit_id: 'cr-r', from_month: '2027-03' }] }, error: null,
    }
    removal().repriceAndSay.mockResolvedValue(['Linija Primer: zadržano.'])
    await openTransactions([tx('t-line', 'POVRACAJ LINIJA', { type: 'credit_payment', pl_impact: false })], [],
      { credit_movements: [repayment] })
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    await answerDelete('POVRACAJ LINIJA', true)
    await waitFor(() => expect(alert).toHaveBeenCalled())
    expect(String(alert.mock.calls[0][0])).toBe('Transakcija je obrisana. Uklonjeno povlačenja i povraćaja glavnice '
      + 'sa revolving linija: 1. Dug tih linija vraćen je na iznos pre te stavke.\n\nLinija Primer: zadržano.')
    alert.mockRestore()
  })

  it('a cascade that names no line to reprice sends the owner to do it', async () => {
    ;(global as any).__ledgerRpc = { data: { movements_deleted: 1 }, error: null }
    await openTransactions([tx('t-line', 'POVRACAJ LINIJA', { type: 'credit_payment', pl_impact: false })], [],
      { credit_movements: [repayment] })
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    await answerDelete('POVRACAJ LINIJA', true)
    await waitFor(() => expect(alert).toHaveBeenCalled())
    expect(removal().repriceAndSay).not.toHaveBeenCalled()
    expect(String(alert.mock.calls[0][0])).toContain('ali njihov plan otplate kamate to još ne zna')
    alert.mockRestore()
  })
})

// ── A row of a linked credit payment (delivery 2) ────────────────────────────
//
// Any row of a linked payment -- its bank line or one of its principal and
// interest rows -- removes the whole payment through `removeCreditPayment`,
// never through the one-row cascade, so a lost answer is said as not known
// and a moved revolving line is repriced. The question says so first.

const LINKED = {
  ok: true, linked: true, paymentId: 't-line', bankLine: { id: 't-line' },
  legs: [{ id: 't-leg' }, { id: 't-int' }], creditId: 'cr-a', creditIds: ['cr-a'], installmentIds: ['inst-1'],
  amount: 1000, currency: 'RSD', mixedCurrency: false, date: '2026-10-13', revolvingRepayment: false,
}
const FACTS = { bankLine: true, rows: 2, instalments: 1, credits: ['Kredit Primer'], revolvingRepayment: false }
const ASKED = 'Obrisati ovu otplatu kredita? Time se zajedno uklanjaju njena stavka izvoda i njeni redovi glavnice '
  + 'i kamate (2), a iznos ove otplate skida se sa 1 rate kredita Kredit Primer. Ručne ispravke na tim ratama ostaju.'

describe('deleting a row of a linked credit payment', () => {
  beforeEach(() => {
    removal().readCreditPayment.mockResolvedValue(LINKED)
    removal().summarizeForDelete.mockResolvedValue(FACTS)
  })

  it('the confirm names the rows and the instalments before anything is written', async () => {
    await openTransactions([tx('t-leg', 'GLAVNICA RATA 1', { type: 'credit_payment', pl_impact: true })], [])
    expect(await answerDelete('GLAVNICA RATA 1', false)).toBe(ASKED)
    expect(removal().readCreditPayment).toHaveBeenCalledWith(expect.anything(), 't-leg')
    expect(removal().summarizeForDelete).toHaveBeenCalledWith(expect.anything(), LINKED)
    // Declined: nothing was written.
    expect(removal().removeCreditPayment).not.toHaveBeenCalled()
    expect(rpcCalls()).toEqual([])
  })

  it('deleting a leg of a linked payment removes the whole payment', async () => {
    await openTransactions([tx('t-leg', 'GLAVNICA RATA 1', { type: 'credit_payment', pl_impact: true })], [])
    removal().removeCreditPayment.mockResolvedValue({ ok: true, repriceNotes: [] })
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    const before = listReads()
    await answerDelete('GLAVNICA RATA 1', true)
    await waitFor(() => expect(removal().removeCreditPayment).toHaveBeenCalledWith(expect.anything(), 't-leg'))
    // The payment goes as one: never the one-row cascade.
    expect(rpcCalls()).toEqual([])
    // The list is read again and the menu is closed.
    await waitFor(() => expect(listReads()).toBeGreaterThan(before))
    expect(screen.queryByText('🗑 Obriši')).toBeNull()
    expect(alert).not.toHaveBeenCalled()
    alert.mockRestore()
  })

  it('a removal whose outcome is not known is said, and the list is read again', async () => {
    await openTransactions([tx('t-leg', 'GLAVNICA RATA 1', { type: 'credit_payment', pl_impact: true })], [])
    const unknown = 'TypeError: Failed to fetch — ne zna se da li je otplata uklonjena. '
      + 'Pogledajte njene redove pre nego što pokušate ponovo.'
    removal().removeCreditPayment.mockResolvedValue({ ok: false, notKnown: true, message: unknown })
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    const before = listReads()
    await answerDelete('GLAVNICA RATA 1', true)
    await waitFor(() => expect(alert).toHaveBeenCalledWith(unknown))
    // It may have committed: what is on screen is read again.
    await waitFor(() => expect(listReads()).toBeGreaterThan(before))
    expect(screen.queryByText('🗑 Obriši')).toBeNull()
    expect(rpcCalls()).toEqual([])
    alert.mockRestore()
  })

  it('a payment over two credits is asked about with both names, and removed', async () => {
    // Ruling T6a: such a payment reads as linked; the database removes it as one.
    await openTransactions([tx('t-line', 'KREDIT RATA 1', { type: 'credit_payment', pl_impact: false })], [])
    removal().readCreditPayment.mockResolvedValue({
      ...LINKED, creditId: null, creditIds: ['cr-a', 'cr-b'], installmentIds: ['inst-1', 'inst-b1'],
    })
    removal().summarizeForDelete.mockResolvedValue({ ...FACTS, instalments: 2, credits: ['Kredit Primer', 'Kredit Drugi'] })
    removal().removeCreditPayment.mockResolvedValue({ ok: true, repriceNotes: [] })
    expect(await answerDelete('KREDIT RATA 1', true)).toBe('Obrisati ovu otplatu kredita? Time se zajedno uklanjaju '
      + 'njena stavka izvoda i njeni redovi glavnice i kamate (2), a iznos ove otplate skida se sa 2 rate kredita '
      + 'Kredit Primer, Kredit Drugi. Ručne ispravke na tim ratama ostaju.')
    await waitFor(() => expect(removal().removeCreditPayment).toHaveBeenCalledWith(expect.anything(), 't-line'))
  })

  it('says what a reprice after the removal left to do', async () => {
    await openTransactions([tx('t-line', 'KREDIT RATA 1', { type: 'credit_payment', pl_impact: false })], [])
    const note = 'Otplata je uklonjena, ali plan otplate kamate za Linija Primer nije mogao ponovo da se obračuna '
      + 'od 03.2027: disk full. Otvorite liniju na stranici Krediti i pritisnite „Napravi plan otplate“.'
    removal().removeCreditPayment.mockResolvedValue({ ok: true, repriceNotes: [note, 'Linija Druga: zadržano.'] })
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    await answerDelete('KREDIT RATA 1', true)
    await waitFor(() => expect(alert).toHaveBeenCalledWith(`${note}\n\nLinija Druga: zadržano.`))
    alert.mockRestore()
  })

  it('a refusal, or a payment that is not linked after all, is said and nothing else happens', async () => {
    await openTransactions([tx('t-line', 'KREDIT RATA 1', { type: 'credit_payment', pl_impact: false })], [])
    const { NOT_LINKED } = jest.requireActual('../services/creditPaymentRemoval')
    removal().removeCreditPayment.mockResolvedValue({ ok: false, notLinked: true, message: NOT_LINKED })
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    const before = listReads()
    await answerDelete('KREDIT RATA 1', true)
    await waitFor(() => expect(alert).toHaveBeenCalledWith(NOT_LINKED))
    expect(alert).toHaveBeenCalledTimes(1)
    expect(rpcCalls()).toEqual([])
    // Nothing changed, so nothing is read again and the menu stays open.
    expect(listReads()).toBe(before)
    expect(screen.getByText('🗑 Obriši')).toBeTruthy()
    alert.mockRestore()
  })

  it('a credit row whose payment cannot be read is said, and nothing is asked or written', async () => {
    await openTransactions([tx('t-leg', 'GLAVNICA RATA 1', { type: 'credit_payment', pl_impact: true })], [])
    removal().readCreditPayment.mockResolvedValue({ ok: false, message: 'Red nije mogao da se pročita: Failed to fetch' })
    const alert = jest.spyOn(window, 'alert').mockImplementation(() => {})
    const confirm = jest.spyOn(window, 'confirm').mockImplementation(() => true)
    const tr = rowOf('GLAVNICA RATA 1')
    fireEvent.click(within(tr).getByText('···'))
    fireEvent.click(within(tr).getByText('🗑 Obriši'))
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Red nije mogao da se pročita: Failed to fetch'))
    expect(confirm).not.toHaveBeenCalled()
    expect(rpcCalls()).toEqual([])
    expect(removal().removeCreditPayment).not.toHaveBeenCalled()
    alert.mockRestore()
    confirm.mockRestore()
  })
})

describe('deleting a row of no linked payment', () => {
  it('an unlinked credit row deletes as before', async () => {
    await openTransactions([
      tx('t-line', 'KREDIT RATA 4', { type: 'credit_payment', pl_impact: false }),
      tx('t-p', 'GLAVNICA RATA 4', { type: 'credit_payment', pl_impact: true, amount: 1000 }),
      tx('t-i', 'KAMATA RATA 4', { type: 'credit_payment', pl_impact: true, amount: 200 }),
    ], [{ id: 'i1' }])
    const text = await answerDelete('KREDIT RATA 4', true)
    expect(text).toBe(['Obrisati ovu transakciju?', '',
      'To je stavka izvoda kojom je plaćen kredit; platila je 1 ratu kredita.', LEGS_STAY].join('\n'))
    await waitFor(() => expect(rpcCalls()).toEqual([
      { fn: 'delete_transaction_cascade', args: { p_transaction_id: 't-line', p_deleted_by: 'u1' } },
    ]))
    expect(removal().removeCreditPayment).not.toHaveBeenCalled()
    expect(removal().summarizeForDelete).not.toHaveBeenCalled()
  })

  it('an ordinary row whose read fails still deletes as before', async () => {
    await openTransactions([tx('t-x', 'KANCELARIJSKI MATERIJAL', { type: 'direct', pl_impact: true, pl_category: 'Kancelarija' })], [])
    removal().readCreditPayment.mockResolvedValue({ ok: false, message: 'Red nije mogao da se pročita: Failed to fetch' })
    expect(await answerDelete('KANCELARIJSKI MATERIJAL', true)).toBe('Obrisati ovu transakciju?')
    await waitFor(() => expect(rpcCalls().map(c => c.fn)).toEqual(['delete_transaction_cascade']))
    expect(removal().repriceAndSay).not.toHaveBeenCalled()
  })
})
