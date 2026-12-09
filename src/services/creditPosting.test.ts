import { fakeDb } from './fakeDb.testkit'
import { postCreditPayment, undoCreditPayment, type CreditPostingInput } from './creditPosting'
import { creditLegsFrom } from './creditClassification'
import { TEST_SYSTEM_CATEGORIES } from './systemCategories.fixture'
import { round2 } from './bookAmounts'

// Ported from Mintflow (3640dfa, 36bada5, e6fd31c). The sentences are
// FlowBase's, the money comes off the bank line's book columns, and the
// headings are the test system categories. Every name and figure is invented.

// ── The movement, stood in for ──────────────────────────────────────────────
//
// Only `recordCreditMovement` is replaced; the two sentences it is read by are
// the real ones. A plain function rather than `jest.fn(impl)`: CRA sets
// `resetMocks`, which would empty an implementation before every test.
//
// It writes the movement through the client it is handed, as the real one
// does, so an undo that deletes it has something to delete.
const mockRecordCalls: any[] = []
let mockRecordAnswer: any = { ok: true, scheduleRewritten: true, monthsHeld: [], written: 0 }
// A request that failed in flight but landed: stored, and answered as not known.
let mockRecordLands = false

jest.mock('./recordCreditMovement', () => {
  const actual = jest.requireActual('./recordCreditMovement')
  return {
    __esModule: true,
    ...actual,
    recordCreditMovement: async (client: any, movement: any) => {
      mockRecordCalls.push(movement)
      if (mockRecordAnswer.ok || mockRecordAnswer.recorded || mockRecordLands) {
        await client.from('credit_movements').insert({ ...movement })
      }
      return mockRecordAnswer
    },
  }
})

const HEADS = creditLegsFrom(TEST_SYSTEM_CATEGORIES)
const EUR_RATE = 117.2

/** A dinar bank line's stored book columns. */
const rsd = (amount: number) => ({ eur_rate: EUR_RATE, amount_rsd: amount, amount_eur: round2(amount / EUR_RATE) })

const inst = (id: string, no: number, over: Record<string, unknown> = {}) => ({
  id, credit_id: 'cr-1', installment_no: no,
  principal_amount: 800, interest_amount: 200, paid_amount: 0,
  status: 'outstanding', paid_date: null, transaction_id: null,
  ...over,
})

const seed = (installments: any[] = [inst('inst-1', 1)]) => fakeDb({
  transactions: [{ id: 'bank-1', type: 'credit_payment', pl_impact: false, amount: 1000 }],
  credit_installments: installments,
  credit_movements: [],
})

const input = (over: Partial<CreditPostingInput> = {}): CreditPostingInput => ({
  bankLineId: 'bank-1',
  importBatchId: 'batch-1',
  companyId: 'co-1', bankId: 'bk-1', partnerId: null,
  date: '2026-11-03', statementNumber: '7',
  payment: rsd(1000),
  credit: { id: 'cr-1', name: 'Linija Primer', currency: 'RSD' },
  creditHeads: HEADS,
  installmentIds: ['inst-1'],
  repayment: null,
  noteText: null,
  label: 'Stavka 1, Linija Primer',
  ...over,
})

const REPAYMENT = { credit_id: 'cr-1', moved_on: '2026-11-03', kind: 'repay' as const, amount: 400000 }
const repaying = (over: Partial<CreditPostingInput> = {}) => input({
  payment: rsd(400000),
  installmentIds: [],
  repayment: REPAYMENT,
  ...over,
})

const legsOf = (db: ReturnType<typeof fakeDb>) => db.rows.transactions.filter(r => r.pl_impact === true)

/**
 * The client, with the read of one instalment refused. `fakeDb` refuses
 * writes only; a read error is what this stands in for. Its builder answers
 * itself from every call, so the methods can be wrapped on it in place.
 */
const readFailsFor = (db: ReturnType<typeof fakeDb>, instId: string) => ({
  ...db.client,
  from: (table: string) => {
    const b = db.client.from(table)
    if (table !== 'credit_installments') return b
    let isRead = true
    let names = false
    for (const op of ['insert', 'update', 'delete']) {
      const orig = b[op]
      b[op] = (...a: any[]) => { isRead = false; return orig(...a) }
    }
    const eq = b.eq
    b.eq = (col: string, v: unknown) => { if (col === 'id' && v === instId) names = true; return eq(col, v) }
    const then = b.then
    b.then = (ok: any, err: any) => (isRead && names
      ? Promise.resolve({ data: null, error: { message: 'connection reset' } }).then(ok, err)
      : then(ok, err))
    return b
  },
})

beforeEach(() => {
  mockRecordCalls.length = 0
  mockRecordLands = false
  mockRecordAnswer = { ok: true, scheduleRewritten: true, monthsHeld: [], written: 0 }
})

describe('postCreditPayment, the instalment path', () => {
  it('pays principal and interest of a named instalment, legs on the batch, instalment on the bank line', async () => {
    const db = seed()
    const res = await postCreditPayment(db.client, input(), 'report')
    expect(res).toMatchObject({ ok: true, settled: 1000 })
    const legs = legsOf(db)
    expect(legs.map(l => [l.amount, l.pl_subcategory])).toEqual([[800, HEADS.principal.pl_subcategory], [200, HEADS.interest.pl_subcategory]])
    expect(legs.every(l => l.import_batch_id === 'batch-1' && l.type === 'credit_payment')).toBe(true)
    expect(legs.every(l => l.cf_type === 'recurring' && l.cf_frequency === 'monthly')).toBe(true)
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'paid', paid_amount: 1000, paid_date: '2026-11-03', transaction_id: 'bank-1' })
  })

  it('every leg names its payment and its instalment', async () => {
    // The payment is the bank line; each leg names the instalment it paid,
    // so removing the payment takes exactly its own amount off each one.
    const db = seed([inst('inst-1', 1), inst('inst-2', 2)])
    const res = await postCreditPayment(db.client, input({
      installmentIds: ['inst-1', 'inst-2'], payment: rsd(2000),
    }), 'report')
    expect(res.ok).toBe(true)
    expect(legsOf(db).map(l => [l.credit_payment_id, l.credit_installment_id, l.pl_subcategory])).toEqual([
      ['bank-1', 'inst-1', HEADS.principal.pl_subcategory],
      ['bank-1', 'inst-1', HEADS.interest.pl_subcategory],
      ['bank-1', 'inst-2', HEADS.principal.pl_subcategory],
      ['bank-1', 'inst-2', HEADS.interest.pl_subcategory],
    ])
    // The bank line itself names no payment: it IS the payment.
    expect(db.rows.transactions.find(r => r.id === 'bank-1').credit_payment_id).toBeUndefined()

    // Ruling T3b: the legs are written with NO instalment link, and the link
    // is the last write of each instalment, after it is marked, on exactly
    // its own legs.
    const inserted = db.writes.filter(w => w.table === 'transactions' && w.op === 'insert').flatMap(w => w.rows!)
    expect(inserted.every(r => !('credit_installment_id' in r))).toBe(true)
    expect(db.writes.map(w => (w.table === 'transactions' && w.op === 'update'
      ? `link:${w.payload.credit_installment_id}:${(w.filters[0][2] as string[]).join(',')}`
      : `${w.table}:${w.op}`))).toEqual([
      'transactions:insert', 'transactions:insert', 'credit_installments:update', 'link:inst-1:transactions-1,transactions-2',
      'transactions:insert', 'transactions:insert', 'credit_installments:update', 'link:inst-2:transactions-3,transactions-4',
    ])
  })

  it('report mode stops at an instalment link that was refused, and says which, never what stands', async () => {
    const db = seed()
    db.fail('transactions', 'update', 'permission denied')
    const res = await postCreditPayment(db.client, input(), 'report')
    // The caller takes the post back by its batch, so the sentence says what
    // failed and nothing about what the instalment holds (final review M1).
    expect(res).toMatchObject({
      ok: false,
      message: 'Stavka 1, Linija Primer: redovi glavnice i kamate za ratu 1 nisu mogli da se povežu sa njom '
        + '(permission denied).',
    })
    // What was written stays for that take-back, unlinked: deleting the
    // statement resets the instalment by its stamp, as before delivery 2.
    expect(legsOf(db).map(l => l.credit_installment_id ?? null)).toEqual([null, null])
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'paid', transaction_id: 'bank-1' })
  })

  it('a link that answers fewer rows than legs is a failure', async () => {
    const db = seed()
    // One leg gone between its insert and the link: the update answers one row of two.
    db.fail('credit_installments', 'update', 'never', () => {
      db.rows.transactions = db.rows.transactions.filter(r => r.id !== 'transactions-2')
      return false
    })
    const res = await postCreditPayment(db.client, input(), 'report')
    expect(res).toMatchObject({
      ok: false,
      message: 'Stavka 1, Linija Primer: redovi glavnice i kamate za ratu 1 nisu mogli da se povežu sa njom '
        + '(odgovorilo redova: 1 od 2).',
    })
  })

  it('report mode: a part-paid instalment whose link was refused is not said to be marked paid', async () => {
    const db = seed()
    db.fail('transactions', 'update', 'permission denied')
    const res = await postCreditPayment(db.client, input({ payment: rsd(600) }), 'report')
    expect(res).toMatchObject({
      ok: false,
      message: 'Stavka 1, Linija Primer: red glavnice za ratu 1 nije mogao da se poveže sa njom (permission denied).',
    })
    expect(res.ok ? '' : res.message).not.toMatch(/označena kao plaćena|je primila/)
    // Left for the caller's take-back: more paid, still outstanding.
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding', paid_amount: 600 })
  })

  it('undo mode: a refused link takes back the legs and the instalment', async () => {
    const db = seed()
    db.fail('transactions', 'update', 'deadlock')
    const res = await postCreditPayment(db.client, input(), 'undo')
    expect(res).toMatchObject({ ok: false, writes: { legIds: [], installments: [] } })
    // Everything was taken back, so the sentence says no state that stands.
    expect(res).toMatchObject({
      message: 'Stavka 1, Linija Primer: redovi glavnice i kamate za ratu 1 nisu mogli da se povežu sa njom (deadlock).',
    })
    expect(legsOf(db)).toHaveLength(0)
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding', paid_amount: 0, transaction_id: null })
  })

  it('undo mode: a refused link on an interest-only payment names the one row', async () => {
    const db = seed([inst('inst-1', 1, { paid_amount: 800 })])
    db.fail('transactions', 'update', 'deadlock')
    const res = await postCreditPayment(db.client, input({ payment: rsd(200) }), 'undo')
    expect(res).toMatchObject({
      ok: false,
      message: 'Stavka 1, Linija Primer: red kamate za ratu 1 nije mogao da se poveže sa njom (deadlock).',
    })
  })

  it('in undo mode too, every leg names its payment and its instalment', async () => {
    const db = seed()
    await postCreditPayment(db.client, input(), 'undo')
    expect(legsOf(db).map(l => [l.credit_payment_id, l.credit_installment_id])).toEqual([
      ['bank-1', 'inst-1'], ['bank-1', 'inst-1'],
    ])
  })

  it('settles only what the line paid, and leaves the instalment outstanding', async () => {
    const db = seed()
    const res = await postCreditPayment(db.client, input({ payment: rsd(600) }), 'report')
    expect(res).toMatchObject({ ok: true, settled: 600 })
    expect(legsOf(db).map(l => l.amount)).toEqual([600])
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding', paid_amount: 600, paid_date: null })
  })

  it("a line in another currency pays the credit in the credit's money, and the legs add up to the line", async () => {
    // A euro bank line whose dinar column is what pays a dinar credit; the
    // last leg takes the rounding of the euro column (creditLegBooker).
    const db = seed([inst('inst-1', 1, { principal_amount: 1500, interest_amount: 500 })])
    const payment = { eur_rate: EUR_RATE, amount_rsd: 2000, amount_eur: 17.06 }
    const res = await postCreditPayment(db.client, input({ payment }), 'report')
    expect(res).toMatchObject({ ok: true, settled: 2000 })
    const legs = legsOf(db)
    expect(legs.map(l => [l.currency, l.amount])).toEqual([['RSD', 1500], ['RSD', 500]])
    expect(round2(legs[0].amount_eur + legs[1].amount_eur)).toBe(17.06)
  })

  it('a credit in a currency the rule does not pay is refused before anything is written', async () => {
    const db = seed()
    const res = await postCreditPayment(db.client, input({ credit: { id: 'cr-1', name: 'Linija Primer', currency: 'USD' } }), 'report')
    expect(res).toMatchObject({
      ok: false,
      message: 'Kredit „Linija Primer“ je u valuti USD; rate se mogu plaćati samo za kredite u RSD ili EUR.',
    })
    expect(db.writes).toEqual([])
  })

  it('a statement with no batch writes no batch onto the legs', async () => {
    const db = seed()
    await postCreditPayment(db.client, input({ importBatchId: null }), 'report')
    expect(legsOf(db)).toHaveLength(2)
    expect(legsOf(db).every(l => !('import_batch_id' in l))).toBe(true)
  })

  it('a named instalment that is no longer there is skipped, and settles nothing', async () => {
    const db = seed()
    const res = await postCreditPayment(db.client, input({ installmentIds: ['inst-gone'] }), 'report')
    expect(res).toMatchObject({ ok: true, settled: 0, writes: { legIds: [], installments: [] } })
    expect(legsOf(db)).toHaveLength(0)
  })

  it('report mode stops at an instalment that could not be read, rather than paying the next one', async () => {
    const db = seed([inst('inst-1', 1), inst('inst-2', 2)])
    const res = await postCreditPayment(readFailsFor(db, 'inst-1'), input({
      installmentIds: ['inst-1', 'inst-2'], payment: rsd(1000),
    }), 'report')
    expect(res).toMatchObject({
      ok: false,
      message: 'Stavka 1, Linija Primer: rata koju stavka navodi nije mogla da se pročita (connection reset). Na nju ništa nije upisano.',
    })
    expect(legsOf(db)).toHaveLength(0)
    expect(db.rows.credit_installments.every(i => i.paid_amount === 0)).toBe(true)
  })

  it('undo mode: an instalment that could not be read takes back the one paid before it', async () => {
    const db = seed([inst('inst-1', 1), inst('inst-2', 2)])
    const res = await postCreditPayment(readFailsFor(db, 'inst-2'), input({
      installmentIds: ['inst-1', 'inst-2'], payment: rsd(2000),
    }), 'undo')
    expect(res).toMatchObject({
      ok: false,
      message: 'Stavka 1, Linija Primer: rata koju stavka navodi nije mogla da se pročita (connection reset). Na nju ništa nije upisano.',
      writes: { legIds: [], installments: [] },
    })
    expect(legsOf(db)).toHaveLength(0)
    expect(db.rows.credit_installments.find(i => i.id === 'inst-1')).toMatchObject({ status: 'outstanding', paid_amount: 0, transaction_id: null })
  })

  it('settles only the instalments it names, in order, and carries nothing past them', async () => {
    const db = seed([inst('inst-1', 1), inst('inst-2', 2)])
    const res = await postCreditPayment(db.client, input({
      installmentIds: ['inst-2'], payment: rsd(2000),
    }), 'report')
    expect(res).toMatchObject({ ok: true, settled: 1000 })
    expect(db.rows.credit_installments.find(i => i.id === 'inst-1')).toMatchObject({ status: 'outstanding', paid_amount: 0 })
    expect(db.rows.credit_installments.find(i => i.id === 'inst-2')).toMatchObject({ status: 'paid', paid_amount: 1000 })
  })

  it('report mode stops at a refused leg rather than carrying on', async () => {
    const db = seed()
    db.fail('transactions', 'insert', 'deadlock')
    const res = await postCreditPayment(db.client, input(), 'report')
    expect(res.ok).toBe(false)
    expect(res).toMatchObject({
      message: 'Stavka 1, Linija Primer: red glavnice za ratu 1 nije mogao da se upiše (deadlock).',
    })
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding', paid_amount: 0 })
  })

  it('report mode stops at an instalment that could not take the amount, and says which', async () => {
    const db = seed()
    db.fail('credit_installments', 'update', 'permission denied')
    const res = await postCreditPayment(db.client, input(), 'report')
    expect(res).toMatchObject({
      ok: false,
      message: 'Stavka 1, Linija Primer: rata 1 nije mogla da primi iznos ovog plaćanja (permission denied).',
    })
    // Report mode is the statement's: it stops, and what was written stays
    // written and is listed, for the run's own stop to take back by its batch.
    expect(res.writes.legIds).toHaveLength(2)
    expect(legsOf(db)).toHaveLength(2)
  })

  it('undo mode: a refused second instalment takes back the first one and its legs', async () => {
    const db = seed([inst('inst-1', 1), inst('inst-2', 2)])
    db.fail('credit_installments', 'update', 'deadlock', row => row.id === 'inst-2')
    const res = await postCreditPayment(db.client, input({
      installmentIds: ['inst-1', 'inst-2'], payment: rsd(2000),
    }), 'undo')
    expect(res.ok).toBe(false)
    expect(res).toMatchObject({ message: 'Stavka 1, Linija Primer: rata 2 nije mogla da primi iznos ovog plaćanja (deadlock).' })
    expect(legsOf(db)).toHaveLength(0)
    expect(db.rows.credit_installments.find(i => i.id === 'inst-1')).toMatchObject({ status: 'outstanding', paid_amount: 0, transaction_id: null })
  })
})

describe('postCreditPayment, a repayment on a revolving line', () => {
  it('report mode: records the repayment on the bank line, then a one-time principal leg with no instalment number', async () => {
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'report')
    expect(res).toMatchObject({ ok: true, writes: { movementRecorded: true } })
    expect(mockRecordCalls[0]).toMatchObject({ transaction_id: 'bank-1', kind: 'repay', amount: 400000 })
    const [leg] = legsOf(db)
    expect(leg).toMatchObject({ cf_type: 'one_time', cf_frequency: null, amount: 400000, currency: 'RSD' })
    expect(leg.pl_subcategory).toBe(HEADS.principal.pl_subcategory)
    expect(leg.note).not.toContain('#')
  })

  it('a revolving principal leg names its payment and no instalment', async () => {
    for (const mode of ['report', 'undo'] as const) {
      const db = seed([])
      const res = await postCreditPayment(db.client, repaying(), mode)
      expect(res.ok).toBe(true)
      const [leg] = legsOf(db)
      expect(leg.credit_payment_id).toBe('bank-1')
      expect(leg.credit_installment_id ?? null).toBeNull()
    }
  })

  it('report mode: the movement is recorded before its leg is written', async () => {
    const db = seed([])
    await postCreditPayment(db.client, repaying(), 'report')
    expect(db.writes.map(w => `${w.table}:${w.op}`)).toEqual(['credit_movements:insert', 'transactions:insert'])
  })

  it('report mode: a refused principal leg after a recorded movement is a note, not a failure', async () => {
    const db = seed([])
    db.fail('transactions', 'insert', 'connection reset')
    const res = await postCreditPayment(db.client, repaying(), 'report')
    expect(res.ok).toBe(true)
    expect(res).toMatchObject({
      notes: ['Stavka 1, Linija Primer: kretanje JE upisano, ali red glavnice od 400.000,00 RSD NIJE upisan (connection reset). Ne upisujte povraćaj ponovo. Unesite red glavnice ručno u Glavnoj knjizi, inače P&L neće prikazati ovu otplatu.'],
    })
  })

  it('report mode: a refused movement writes nothing and passes its own sentence through', async () => {
    mockRecordAnswer = { ok: false, message: 'preko limita' }
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'report')
    expect(res).toMatchObject({ ok: false, message: 'preko limita' })
    expect(db.writes).toEqual([])
  })

  it('report mode: a movement recorded with its schedule not rewritten is a note, and its leg is written', async () => {
    // FlowBase keeps this from its statement (Mintflow 3901898): the money
    // moved, so the leg beside it is booked, and the sentence holds the
    // finished screen open instead of stopping the run.
    mockRecordAnswer = { ok: false, recorded: true, reason: 'timeout', message: 'Kretanje JE upisano — ne unosite ga ponovo.' }
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'report')
    expect(res).toMatchObject({
      ok: true,
      notes: ['Stavka 1, Linija Primer: Kretanje JE upisano — ne unosite ga ponovo.'],
      writes: { movementRecorded: true },
    })
    expect(legsOf(db)).toHaveLength(1)
  })

  it('undo mode: writes the leg first, then the movement', async () => {
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'undo')
    expect(res.ok).toBe(true)
    expect(db.writes.map(w => `${w.table}:${w.op}`)).toEqual(['transactions:insert', 'credit_movements:insert'])
  })

  it('undo mode: a refused movement takes its leg back', async () => {
    mockRecordAnswer = { ok: false, message: 'preko limita' }
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'undo')
    expect(res).toMatchObject({ ok: false, message: 'preko limita' })
    expect(legsOf(db)).toHaveLength(0)
  })

  it('undo mode: a movement whose fate is unknown is taken back by the bank line if it landed', async () => {
    const unknown = 'Failed to fetch — ne zna se da li je kretanje upisano. Pogledajte kretanja na liniji pre nego što ga unesete ponovo.'
    mockRecordAnswer = { ok: false, message: unknown }
    mockRecordLands = true
    const db = seed([])
    db.rows.credit_movements.push({ id: 'mv-other', credit_id: 'cr-1', transaction_id: 'bank-other', kind: 'draw', amount: 5 })
    const res = await postCreditPayment(db.client, repaying(), 'undo')
    expect(res).toMatchObject({
      ok: false,
      message: `${unknown} Kretanje je ipak bilo upisano, i vraćeno je zajedno sa redom glavnice.`,
      writes: { legIds: [], installments: [], movementRecorded: false },
    })
    expect(legsOf(db)).toHaveLength(0)
    // Only this bank line's movement: another line's is not touched.
    expect(db.rows.credit_movements.map(m => m.id)).toEqual(['mv-other'])
  })

  it('undo mode: a movement whose fate is unknown and that never landed leaves nothing, and says nothing more', async () => {
    mockRecordAnswer = { ok: false, message: 'Failed to fetch — ne zna se da li je kretanje upisano.' }
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'undo')
    expect(res).toMatchObject({ ok: false, message: 'Failed to fetch — ne zna se da li je kretanje upisano.' })
    expect(legsOf(db)).toHaveLength(0)
    expect(db.writes.filter(w => w.table === 'credit_movements')).toEqual([
      { table: 'credit_movements', op: 'delete', rows: [], filters: [['transaction_id', 'eq', 'bank-1']] },
    ])
  })

  it('undo mode: a movement that cannot be cleared off the bank line says so', async () => {
    mockRecordAnswer = { ok: false, message: 'Failed to fetch — ne zna se da li je kretanje upisano.' }
    mockRecordLands = true
    const db = seed([])
    db.fail('credit_movements', 'delete', 'permission denied')
    const res = await postCreditPayment(db.client, repaying(), 'undo')
    expect(res.ok).toBe(false)
    expect(res).toMatchObject({
      message: expect.stringContaining('Nije sve moglo da se vrati: Kretanje koje je za ovo plaćanje možda upisano na liniji nije uklonjeno (permission denied)'),
    })
    expect(legsOf(db)).toHaveLength(0)
  })

  it('undo mode: a movement recorded and its schedule not rewritten keeps the leg, and says so', async () => {
    mockRecordAnswer = { ok: false, recorded: true, reason: 'timeout', message: 'Kretanje JE upisano — ne unosite ga ponovo.' }
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'undo')
    expect(res).toMatchObject({
      ok: true,
      notes: ['Kretanje JE upisano — ne unosite ga ponovo.'],
      writes: { movementRecorded: true },
    })
    expect(legsOf(db)).toHaveLength(1)
  })

  it('the schedule the movement rewrote is reported under the credit name, in its two channels', async () => {
    mockRecordAnswer = { ok: true, scheduleRewritten: false, monthsHeld: [], written: 2 }
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'report')
    expect(res.ok).toBe(true)
    expect(res).toMatchObject({
      notes: [expect.stringMatching(/^Linija Primer: kretanje je upisano, ali plan otplate kamate nije mogao da se prepiše/)],
      scheduleWrote: [expect.stringMatching(/^Linija Primer: u plan otplate kamate, od ovog kretanja nadalje, upisano je 2 rate/)],
    })
  })
})

describe('undoing a payment', () => {
  // The contract: a failed `postCreditPayment` in undo mode has ALREADY taken
  // itself back, so `undoCreditPayment` is for a caller whose post returned
  // ok and whose own later step then failed -- and only for that.
  it('a failure in undo mode leaves nothing for the caller to undo', async () => {
    const db = seed([inst('inst-1', 1), inst('inst-2', 2)])
    db.fail('transactions', 'insert', 'deadlock', row => row.pl_subcategory === HEADS.interest.pl_subcategory && String(row.note).includes('#2'))
    const res = await postCreditPayment(db.client, input({
      installmentIds: ['inst-1', 'inst-2'], payment: rsd(2000),
    }), 'undo')
    expect(res).toMatchObject({ ok: false, message: 'Stavka 1, Linija Primer: red kamate za ratu 2 nije mogao da se upiše (deadlock).' })
    // Nothing is handed back to undo: it has been undone.
    expect(res.writes).toEqual({ legIds: [], installments: [], movementRecorded: false })
    expect(legsOf(db)).toHaveLength(0)
    expect(db.rows.credit_installments.map(i => [i.id, i.status, i.paid_amount, i.transaction_id]))
      .toEqual([['inst-1', 'outstanding', 0, null], ['inst-2', 'outstanding', 0, null]])
  })

  it('an undo that itself fails says what could not be taken back', async () => {
    mockRecordAnswer = { ok: false, message: 'preko limita' }
    const db = seed([])
    db.fail('transactions', 'delete', 'network down')
    const res = await postCreditPayment(db.client, repaying(), 'undo')
    expect(res.ok).toBe(false)
    expect(res).toMatchObject({ message: expect.stringMatching(/^preko limita Nije sve moglo da se vrati: .*network down/) })
  })

  it('after an ok post, takes back the legs and the instalments as they were', async () => {
    const db = seed([inst('inst-1', 1, { paid_amount: 100, status: 'outstanding' })])
    const res = await postCreditPayment(db.client, input({ payment: rsd(900) }), 'undo')
    expect(res).toMatchObject({ ok: true, settled: 900 })
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'paid', paid_amount: 1000 })

    const undone = await undoCreditPayment(db.client, 'bank-1', res.writes)
    expect(undone).toEqual({ ok: true })
    expect(legsOf(db)).toHaveLength(0)
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding', paid_amount: 100, paid_date: null, transaction_id: null })
  })

  it('after an ok repayment, takes back the movement and says the schedule must be made again', async () => {
    const db = seed([])
    const res = await postCreditPayment(db.client, repaying(), 'undo')
    expect(res.ok).toBe(true)
    expect(db.rows.credit_movements).toHaveLength(1)

    const undone = await undoCreditPayment(db.client, 'bank-1', res.writes)
    expect(undone).toMatchObject({ ok: true, note: expect.stringContaining('Krediti') })
    expect(db.rows.credit_movements).toHaveLength(0)
    expect(legsOf(db)).toHaveLength(0)
  })

  it('a leg already gone is a failure of the undo, not a success', async () => {
    const db = seed()
    const res = await postCreditPayment(db.client, input(), 'undo')
    expect(res.ok).toBe(true)
    db.rows.transactions = db.rows.transactions.filter(r => r.pl_impact !== true)
    const undone = await undoCreditPayment(db.client, 'bank-1', res.writes)
    expect(undone.ok).toBe(false)
    // The instalment is still put back: one refused step does not stop the rest.
    expect(db.rows.credit_installments[0]).toMatchObject({ status: 'outstanding', paid_amount: 0, transaction_id: null })
  })
})
