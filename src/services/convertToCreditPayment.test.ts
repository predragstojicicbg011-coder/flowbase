import { fakeDb } from './fakeDb.testkit'
import { convertToCreditPayment, type ConvertInput } from './convertToCreditPayment'
import { sourceRowOf } from './rowMove'
import { creditLegsFrom } from './creditClassification'
import { TEST_SYSTEM_CATEGORIES } from './systemCategories.fixture'
import { round2 } from './bookAmounts'

/**
 * A saved row that is not a credit payment becomes one: the row itself is the
 * bank line, and the legs, instalments and any movement are written beside it.
 * These hold that the row keeps its id and fingerprint (or, from pass-through,
 * carries them into `transactions`), that what it paid or was paired with is
 * released, and that a conversion that does not complete leaves nothing half
 * posted behind it.
 *
 * Ported from Mintflow (721dfae, a6acbbe, 4cc380e). The sentences are
 * FlowBase's, the money comes off the bank line's book columns, and the
 * headings are the test system categories. Every name and figure is invented.
 */

// ── The movement, stood in for ──────────────────────────────────────────────
//
// Only `recordCreditMovement` is replaced, as in `creditPosting.test.ts`. A
// plain function rather than `jest.fn(impl)`: CRA sets `resetMocks`. It writes
// the movement through the client it is handed, so an undo has something to
// delete.
const mockRecordCalls: any[] = []
let mockRecordAnswer: any = { ok: true, scheduleRewritten: true, monthsHeld: [], written: 0 }

jest.mock('./recordCreditMovement', () => {
  const actual = jest.requireActual('./recordCreditMovement')
  return {
    __esModule: true,
    ...actual,
    recordCreditMovement: async (client: any, movement: any) => {
      mockRecordCalls.push(movement)
      if (mockRecordAnswer.ok || mockRecordAnswer.recorded) {
        await client.from('credit_movements').insert({ ...movement })
      }
      return mockRecordAnswer
    },
  }
})

beforeEach(() => {
  mockRecordCalls.length = 0
  mockRecordAnswer = { ok: true, scheduleRewritten: true, monthsHeld: [], written: 0 }
})

const HEADS = creditLegsFrom(TEST_SYSTEM_CATEGORIES)
const EUR_RATE = 117.2

/** A dinar bank line's stored book columns. */
const rsd = (amount: number) => ({ eur_rate: EUR_RATE, amount_rsd: amount, amount_eur: round2(amount / EUR_RATE) })

const directRow = (over: Record<string, unknown> = {}) => ({
  id: 'tx-1', type: 'direct', pl_impact: true, pl_category: 'Kancelarija',
  import_hash: 'h-1', import_batch_id: 'b-1', currency: 'RSD', amount: 1000, amount_rsd: 1000,
  ...over,
})

const inst = (over: Record<string, unknown> = {}) => ({
  id: 'inst-1', credit_id: 'cr-1', installment_no: 1,
  principal_amount: 800, interest_amount: 200, paid_amount: 0,
  status: 'outstanding', paid_date: null, transaction_id: null,
  ...over,
})

const LINK = { id: 'link-1', invoice_id: 'inv-1', transaction_id: 'tx-1', allocated_amount: 1000 }

const ptRow = { id: 'pt-1', import_hash: 'h-2', import_batch_id: 'b-1', pair_id: 'pt-9', status: 'paired' }
const ptPartner = { id: 'pt-9', pair_id: 'pt-1', status: 'paired' }

/** What the dialog sends as the bank line: its whole payload, typed a credit payment. */
const bankLine = {
  type: 'credit_payment', pl_impact: false, pl_category: null,
  currency: 'RSD', amount: 1000, amount_rsd: 1000, status: 'posted',
}

const posting = (over: Partial<ConvertInput['posting']> = {}): ConvertInput['posting'] => ({
  companyId: 'co-1', bankId: 'bk-1', partnerId: null,
  date: '2026-11-03', statementNumber: '7',
  payment: rsd(1000),
  credit: { id: 'cr-1', name: 'Kredit Primer', currency: 'RSD' },
  creditHeads: HEADS,
  installmentIds: ['inst-1'],
  repayment: null,
  noteText: null,
  label: 'Kredit Primer',
  ...over,
})

const seedDirect = (over: { installments?: any[]; links?: any[] } = {}) => fakeDb({
  transactions: [directRow()],
  passthrough: [],
  invoice_transaction_links: over.links ?? [],
  credit_installments: over.installments ?? [inst()],
  credit_movements: [],
})

const seedPassthrough = (over: { installments?: any[] } = {}) => fakeDb({
  transactions: [],
  passthrough: [{ ...ptRow }, { ...ptPartner }],
  invoice_transaction_links: [],
  credit_installments: over.installments ?? [inst()],
  credit_movements: [],
})

const convertDirect = (db: ReturnType<typeof fakeDb>, over: Partial<ConvertInput['posting']> = {}) =>
  convertToCreditPayment(db.client, {
    source: sourceRowOf('transactions', directRow()), bankLine, posting: posting(over),
  })

const convertPassthrough = (db: ReturnType<typeof fakeDb>, over: Partial<ConvertInput['posting']> = {}) =>
  convertToCreditPayment(db.client, {
    source: sourceRowOf('passthrough', ptRow), bankLine, posting: posting(over),
  })

/** The refusal's sentence, or '' when the conversion went through. */
const messageOf = (res: { ok: boolean; message?: string }) => (res.ok ? '' : res.message ?? '')

const REPAYMENT = { credit_id: 'cr-1', moved_on: '2026-11-03', kind: 'repay' as const, amount: 1000 }

describe('convertToCreditPayment, the brief', () => {
  it('turns a direct row into the bank line in place, keeping its id and fingerprint', async () => {
    const db = seedDirect()
    const res = await convertDirect(db)

    expect(res).toMatchObject({ ok: true, bankLineId: 'tx-1', settled: 1000 })
    expect(db.rows.transactions.find(r => r.id === 'tx-1')).toMatchObject({ type: 'credit_payment', pl_impact: false, pl_category: null, import_hash: 'h-1' })
    expect(db.rows.transactions.filter(r => r.pl_impact === true).map(l => l.import_batch_id)).toEqual(['b-1', 'b-1'])
    expect(db.rows.credit_installments[0]).toMatchObject({ transaction_id: 'tx-1', status: 'paid' })
  })

  it('moves a pass-through into transactions as the bank line, carrying batch and fingerprint', async () => {
    const db = seedPassthrough()
    const res = await convertPassthrough(db)

    expect(res.ok && res.bankLineId).toBe('transactions-1')
    expect(db.rows.transactions.find(r => r.id === 'transactions-1')).toMatchObject({ import_hash: 'h-2', import_batch_id: 'b-1', type: 'credit_payment' })
    expect(db.rows.passthrough.find(p => p.id === 'pt-1')).toMatchObject({ import_hash: null })
    expect(db.rows.passthrough.find(p => p.id === 'pt-1').deleted_at).toBeTruthy()
    expect(db.rows.passthrough.find(p => p.id === 'pt-9')).toMatchObject({ pair_id: null, status: 'unpaired' })
    expect(db.rows.credit_installments[0].transaction_id).toBe('transactions-1')
  })

  it('a payment holding an indexed difference is not converted: the invoice is detached first', async () => {
    const db = seedDirect({ links: [LINK] })
    db.rows.transactions.push({ id: 'diff-1', type: 'direct', amount: 100, index_difference_of_tx: 'tx-1', index_difference_of_invoice: 'inv-1', deleted_at: null })
    const res = await convertDirect(db)

    expect(messageOf(res)).toContain('Ovo plaćanje zatvara fakturu vezanu za valutu — prvo odvojite fakturu, pa ga premestite.')
    expect(db.rows.transactions.find(r => r.id === 'tx-1')).toMatchObject({ type: 'direct', pl_impact: true })
    expect(db.rows.invoice_transaction_links).toHaveLength(1)
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding', transaction_id: null })
  })

  it('releases the invoices a converted row paid', async () => {
    const db = seedDirect({ links: [LINK] })
    const res = await convertDirect(db)

    expect(res).toMatchObject({ ok: true, releasedInvoiceIds: ['inv-1'] })
    expect(db.rows.invoice_transaction_links).toEqual([])
  })

  it('undoes everything when an instalment cannot be marked', async () => {
    const db = seedDirect({ links: [LINK] })
    db.fail('credit_installments', 'update', 'deadlock')
    const res = await convertDirect(db)

    expect(res.ok).toBe(false)
    expect(messageOf(res)).toMatch(/Ništa nije promenjeno\.$/)
    expect(db.rows.transactions).toHaveLength(1)
    expect(db.rows.transactions[0]).toMatchObject({ type: 'direct', pl_impact: true, pl_category: 'Kancelarija' })
    expect(db.rows.invoice_transaction_links).toHaveLength(1)
  })

  it('undoes the move of a pass-through when its soft delete is refused', async () => {
    const db = seedPassthrough()
    db.fail('rpc', 'rpc', 'refused')
    const res = await convertPassthrough(db)

    expect(res.ok).toBe(false)
    expect(db.rows.transactions ?? []).toEqual([])
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding', paid_amount: 0, transaction_id: null })
    expect(db.rows.passthrough.find(p => p.id === 'pt-1')).toMatchObject({ import_hash: 'h-2' })
    expect(db.rows.passthrough.find(p => p.id === 'pt-9')).toMatchObject({ pair_id: 'pt-1', status: 'paired' })
  })

  it('a conversion that settles nothing changes nothing', async () => {
    const db = seedDirect({ installments: [inst({ status: 'paid', paid_amount: 1000 })] })
    const res = await convertDirect(db)

    expect(res.ok).toBe(false)
    expect(messageOf(res)).toContain('ništa nije promenjeno — svaka rata koju ovo plaćanje navodi već je bila plaćena')
    expect(db.rows.transactions[0]).toMatchObject({ type: 'direct' })
  })
})

describe('convertToCreditPayment, the order and the sentences', () => {
  it('the settled-nothing sentence is the exact one', async () => {
    const db = seedDirect({ installments: [inst({ status: 'paid', paid_amount: 1000 })] })
    const res = await convertDirect(db)

    expect(res).toEqual({
      ok: false,
      message: 'Kredit Primer: ništa nije promenjeno — svaka rata koju ovo plaćanje navodi već je bila plaćena, '
        + 'ili je iznos premali da bi se stavio na neku od njih. Otvorite kredit na stranici Krediti da vidite šta je još neplaćeno.',
      releasedInvoiceIds: [],
      settledNothing: true,
    })
  })

  it('a refused first write passes the database sentence through and writes nothing', async () => {
    const db = seedDirect({ links: [LINK] })
    db.fail('transactions', 'update', 'Period 2026-11 je zaključan za ovu firmu.')
    const res = await convertDirect(db)

    expect(res).toMatchObject({ ok: false, message: 'Period 2026-11 je zaključan za ovu firmu. Ništa nije promenjeno.' })
    expect(db.writes).toEqual([])
  })

  it('a refused insert of the pass-through bank line writes nothing', async () => {
    const db = seedPassthrough()
    db.fail('transactions', 'insert', 'Period 2026-11 je zaključan za ovu firmu.')
    const res = await convertPassthrough(db)

    expect(res).toMatchObject({ ok: false, message: 'Period 2026-11 je zaključan za ovu firmu. Ništa nije promenjeno.' })
    expect(db.writes).toEqual([])
  })

  it('a row that is no longer there is not converted', async () => {
    const db = fakeDb({ transactions: [], credit_installments: [inst()] })
    const res = await convertDirect(db)

    expect(res.ok).toBe(false)
    expect(messageOf(res)).toMatch(/Ništa nije promenjeno\.$/)
    expect(db.writes).toEqual([])
  })

  it('the in-place row keeps its fingerprint: nothing writes its hash', async () => {
    const db = seedDirect()
    await convertDirect(db)

    const hashWrites = db.writes.filter(w => w.table === 'transactions' && w.op === 'update'
      && w.payload && 'import_hash' in w.payload)
    expect(hashWrites).toEqual([])
  })

  it('a pass-through loses its fingerprint before its soft delete, and the soft delete is the last write', async () => {
    const db = seedPassthrough()
    await convertPassthrough(db)

    const ops = db.writes.map(w => `${w.table}.${w.op}`)
    expect(ops.indexOf('passthrough.update')).toBeLessThan(ops.indexOf('rpc.rpc'))
    expect(ops[ops.length - 1]).toBe('rpc.rpc')
    expect(db.writes[db.writes.length - 1].payload).toMatchObject({ p_table: 'passthrough', p_id: 'pt-1' })
  })

  it('the bank line is written first, the posting after the release', async () => {
    const db = seedDirect({ links: [LINK] })
    await convertDirect(db)

    const ops = db.writes.map(w => `${w.table}.${w.op}`)
    expect(ops[0]).toBe('transactions.update')
    expect(ops[1]).toBe('invoice_transaction_links.delete')
    // The instalment link is the last write of each instalment (ruling T3b).
    expect(ops.slice(2)).toEqual(['transactions.insert', 'transactions.insert', 'credit_installments.update', 'transactions.update'])
    expect(db.writes[5].payload).toEqual({ credit_installment_id: expect.any(String) })
  })

  it('the restore of a refused conversion puts the row back to exactly what it was', async () => {
    // Every column the bank line writes is on the row, as PostgREST answers
    // them all; the fake answers only the keys a fixture has.
    const row = directRow({ status: 'posted' })
    const db = fakeDb({ transactions: [row], invoice_transaction_links: [], credit_installments: [inst()] })
    db.fail('credit_installments', 'update', 'deadlock')
    await convertDirect(db)

    expect(db.rows.transactions[0]).toEqual(row)
  })

  it('settles only the instalments named, never a later one', async () => {
    const db = seedDirect({
      installments: [inst({ principal_amount: 400, interest_amount: 100 }), inst({ id: 'inst-2', installment_no: 2 })],
    })
    const res = await convertDirect(db)

    expect(res).toMatchObject({ ok: true, settled: 500 })
    expect(db.rows.credit_installments.find(i => i.id === 'inst-2')).toMatchObject({ status: 'outstanding', transaction_id: null })
  })
})

describe('convertToCreditPayment, a revolving repayment', () => {
  it('records the movement on the bank line and settles no instalment', async () => {
    const db = seedDirect()
    const res = await convertDirect(db, { installmentIds: [], repayment: REPAYMENT })

    expect(res).toMatchObject({ ok: true, bankLineId: 'tx-1', settled: 1000 })
    expect(mockRecordCalls).toEqual([expect.objectContaining({ transaction_id: 'tx-1', kind: 'repay' })])
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding' })
  })

  it('a refused soft delete after a movement says the schedule has to be generated again, and never that nothing changed', async () => {
    const db = seedPassthrough()
    db.fail('rpc', 'rpc', 'refused')
    const res = await convertPassthrough(db, { installmentIds: [], repayment: REPAYMENT })

    expect(res.ok).toBe(false)
    expect(messageOf(res)).toContain('Napravite ga ponovo na stranici Krediti')
    expect(messageOf(res)).not.toContain('Ništa nije promenjeno')
    expect(db.rows.credit_movements).toEqual([])
    expect(db.rows.transactions).toEqual([])
  })
})

describe('convertToCreditPayment, an undo that does not finish', () => {
  it('a pass-through bank line that cannot be taken back is named, to be deleted by hand', async () => {
    const db = seedPassthrough()
    db.fail('rpc', 'rpc', 'refused')
    db.fail('transactions', 'delete', 'permission denied', r => r.id === 'transactions-1')
    const res = await convertPassthrough(db)

    expect(res.ok).toBe(false)
    expect(messageOf(res)).toContain('Nije sve moglo da se vrati:')
    expect(messageOf(res)).toContain('transakciju transactions-1 treba ručno obrisati')
    expect(messageOf(res)).not.toContain('Ništa nije promenjeno')
  })

  it('a row that cannot be put back is named, with where to look', async () => {
    const db = seedDirect()
    db.fail('credit_installments', 'update', 'deadlock')
    // the first update (to the bank line) lands; the one putting it back is refused
    let updates = 0
    const from = db.client.from
    db.client.from = (table: string) => {
      const b = from(table)
      if (table !== 'transactions') return b
      const update = b.update
      b.update = (payload: any) => {
        updates++
        if (updates === 2) db.fail('transactions', 'update', 'Period 2026-11 je zaključan za ovu firmu.')
        return update(payload)
      }
      return b
    }
    const res = await convertDirect(db)

    expect(res.ok).toBe(false)
    expect(messageOf(res)).toContain('Nije sve moglo da se vrati:')
    expect(messageOf(res)).toContain('transakcija tx-1')
    expect(messageOf(res)).toContain('Glavnoj knjizi')
    expect(messageOf(res)).not.toContain('Ništa nije promenjeno')
  })

  it('a conversion taken back whole says no bank line stands', async () => {
    const db = seedDirect()
    db.fail('credit_installments', 'update', 'deadlock')
    const res = await convertDirect(db)
    expect(res.ok).toBe(false)
    expect(res).not.toHaveProperty('bankLineStands')
  })

  it('names the invoices whose links could not be written back, so their status can follow', async () => {
    const db = seedDirect({ links: [LINK] })
    db.fail('credit_installments', 'update', 'deadlock')
    db.fail('invoice_transaction_links', 'insert', 'refused')
    const res = await convertDirect(db)

    expect(res).toMatchObject({ ok: false, releasedInvoiceIds: ['inv-1'] })
    expect(messageOf(res)).toContain('fakture inv-1')
  })

  it('legs the undo could not delete keep the row as their bank line: it is not put back to a P&L row', async () => {
    const db = seedDirect({ links: [LINK] })
    // the instalment refuses its mark; the post then cannot delete its legs
    db.fail('credit_installments', 'update', 'deadlock')
    db.fail('transactions', 'delete', 'permission denied')
    const res = await convertDirect(db)

    // The row IS changed, and says where it now lives, so the dialog can
    // report it saved and hold its button off: a second press would post a
    // second set of legs beside the ones still standing.
    expect(res).toMatchObject({ ok: false, releasedInvoiceIds: ['inv-1'], bankLineStands: true, bankLineId: 'tx-1' })
    expect(messageOf(res)).toContain('transakcija tx-1 ostaje stavka izvoda ove otplate kredita')
    expect(messageOf(res)).toContain('stranici Krediti')
    expect(messageOf(res)).toContain('Fakture koje je ova stavka plaćala ostaju odvojene (inv-1).')
    expect(messageOf(res)).not.toContain('Ništa nije promenjeno')
    // never two P&L rows for one payment: the row stays off the P&L beside its legs
    expect(db.rows.transactions.find(r => r.id === 'tx-1')).toMatchObject({ type: 'credit_payment', pl_impact: false })
    expect(db.rows.transactions.filter(r => r.pl_impact === true)).toHaveLength(2)
    // and nothing further was written back
    expect(db.rows.invoice_transaction_links).toEqual([])
  })

  it('a pass-through whose posting cannot be undone keeps its new bank line, and names the entry to delete by hand', async () => {
    const db = seedPassthrough()
    db.fail('rpc', 'rpc', 'refused')
    // the legs cannot be deleted; the bank line itself is never asked to be
    db.fail('transactions', 'delete', 'permission denied', r => r.id !== 'transactions-1')
    const res = await convertPassthrough(db)

    expect(res).toMatchObject({ ok: false, bankLineStands: true, bankLineId: 'transactions-1' })
    expect(messageOf(res)).toContain('Nije sve moglo da se vrati:')
    expect(messageOf(res)).toContain('transakcija transactions-1 ostaje stavka izvoda ove otplate kredita')
    expect(messageOf(res)).toContain('Originalna prolazna stavka pt-1 nije uklonjena')
    expect(messageOf(res)).toContain('Njen par (pt-9) ostaje neuparen.')
    expect(messageOf(res)).not.toContain('Ništa nije promenjeno')
    expect(db.rows.transactions.find(r => r.id === 'transactions-1')).toMatchObject({ type: 'credit_payment' })
    // the legs still stand, beside a live bank line rather than an orphan
    expect(db.rows.transactions.filter(r => r.pl_impact === true)).toHaveLength(2)
    expect(db.writes.filter(w => w.table === 'passthrough' && w.op === 'update' && w.payload?.import_hash)).toEqual([])
  })
})
