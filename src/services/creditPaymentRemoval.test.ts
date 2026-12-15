import { fakeDb } from './fakeDb.testkit'
import {
  readCreditPayment, removeCreditPayment, creditPaymentInstalmentUnknown, NOT_LINKED,
  repriceAndSay, summarizeForDelete,
} from './creditPaymentRemoval'

// ── The rows ────────────────────────────────────────────────────────────────
//
// Ported from Mintflow delivery 2, Task 5 (through e0fe7bd), in FlowBase's
// note shapes and sentences. Neutral fixtures only: one annuity, `Kredit
// Primer`, in dinars; two revolving lines, `Linija Primer` and `Linija Druga`;
// and a revolving line whose own name holds a `#`, which the instalment-shape
// test must not read as an instalment number.

const CO = 'co-1'

const bankLine = (id: string, over: Record<string, unknown> = {}) => ({
  id, company_id: CO, type: 'credit_payment', pl_impact: false,
  amount: 10, currency: 'EUR', transaction_date: '2027-03-10', created_at: '2027-03-10T09:00:00Z',
  note: 'Opis banke', credit_payment_id: null, credit_installment_id: null, deleted_at: null,
  ...over,
})

const leg = (
  id: string, payment: string | null, inst: string | null, note: string, amount: number,
  over: Record<string, unknown> = {},
) => ({
  id, company_id: CO, type: 'credit_payment', pl_impact: true,
  amount, currency: 'RSD', transaction_date: '2027-03-10', created_at: '2027-03-10T09:00:01Z',
  note, credit_payment_id: payment, credit_installment_id: inst, deleted_at: null,
  ...over,
})

const credits = [
  { id: 'cr-a', company_id: CO, name: 'Kredit Primer', kind: 'annuity', currency: 'RSD' },
  {
    id: 'cr-r', company_id: CO, name: 'Linija Primer', kind: 'revolving', currency: 'RSD',
    disbursement_date: '2027-01-15', maturity_date: '2028-01-15', rate_margin: 3,
    principal_amount: 1000, day_count: 365, credit_limit: null,
  },
  {
    id: 'cr-s', company_id: CO, name: 'Linija Druga', kind: 'revolving', currency: 'RSD',
    disbursement_date: '2027-01-15', maturity_date: '2028-01-15', rate_margin: 3,
    principal_amount: 1000, day_count: 365, credit_limit: null,
  },
  { id: 'cr-h', company_id: CO, name: 'Linija #3', kind: 'revolving', currency: 'RSD' },
]

const instalments = [
  { id: 'inst-1', credit_id: 'cr-a', installment_no: 1, due_date: '2027-03-15', status: 'paid', paid_amount: 1000, total_amount: 1000 },
  { id: 'inst-2', credit_id: 'cr-a', installment_no: 2, due_date: '2027-04-15', status: 'paid', paid_amount: 800, total_amount: 800 },
  // Stale interest rows of the two lines, priced on a balance the line no
  // longer has: a reprice from March replaces them.
  { id: 'old-r', credit_id: 'cr-r', installment_no: 1, due_date: '2027-04-15', status: 'outstanding', paid_amount: 0, principal_amount: 0, interest_amount: 999, total_amount: 999 },
  { id: 'old-s', credit_id: 'cr-s', installment_no: 1, due_date: '2027-06-15', status: 'outstanding', paid_amount: 0, principal_amount: 0, interest_amount: 999, total_amount: 999 },
]

const seed = (more: any[] = []) => fakeDb({
  transactions: [
    // A statement payment: a bank line in euros, its legs in the credit's dinars.
    bankLine('bank-1'),
    leg('leg-p1', 'bank-1', 'inst-1', 'Glavnica — Kredit Primer #1 (800,00 RSD) | stavka izvoda: Opis banke', 800),
    leg('leg-i1', 'bank-1', 'inst-1', 'Kamata — Kredit Primer #1 (200,00 RSD) | stavka izvoda: Opis banke', 200),
    // A dialog payment: no bank line; its first leg is its id and names itself.
    leg('leg-d1', 'leg-d1', 'inst-2', 'Glavnica — Kredit Primer #2 (700,00 RSD)', 700, { transaction_date: '2027-04-12' }),
    leg('leg-d2', 'leg-d1', 'inst-2', 'Kamata — Kredit Primer #2 (100,00 RSD)', 100, { transaction_date: '2027-04-12' }),
    // ... and a deleted row of it, which is no longer one of its rows.
    leg('leg-d3', 'leg-d1', 'inst-2', 'Kamata — Kredit Primer #2 (50,00 RSD)', 50, { deleted_at: '2027-04-13T00:00:00Z' }),
    // A revolving repayment from a statement.
    bankLine('bank-r', { amount: 400, currency: 'RSD' }),
    leg('leg-r', 'bank-r', null, 'Glavnica — Linija Primer (400,00 RSD) | stavka izvoda: Opis banke', 400),
    // Rows of no linked payment.
    leg('leg-old', null, null, 'Glavnica — Kredit Primer #3 (800,00 RSD)', 800),
    bankLine('bank-0'),
    ...more,
  ],
  credits,
  credit_installments: instalments,
  credit_movements: [
    { id: 'm0', credit_id: 'cr-r', moved_on: '2027-01-15', kind: 'draw', amount: 1000, transaction_id: null },
    { id: 'm1', credit_id: 'cr-r', moved_on: '2027-03-10', kind: 'repay', amount: 400, transaction_id: 'bank-r' },
    { id: 'm2', credit_id: 'cr-s', moved_on: '2027-01-15', kind: 'draw', amount: 1000, transaction_id: null },
  ],
  credit_rate_resets: [
    { id: 'rr', credit_id: 'cr-r', effective_from: '2027-01-01', reference_rate: 2 },
    { id: 'rs', credit_id: 'cr-s', effective_from: '2027-01-01', reference_rate: 2 },
  ],
})

const ids = (rows: any[]) => rows.map(r => r.id)

// ── Reading ─────────────────────────────────────────────────────────────────

describe('reading a credit payment', () => {
  it('reads a statement payment from its bank line and from a leg alike', async () => {
    const { client } = seed()
    const fromBankLine = await readCreditPayment(client, 'bank-1')
    const fromLeg = await readCreditPayment(client, 'leg-i1')
    expect(fromLeg).toEqual(fromBankLine)
    expect(fromBankLine).toMatchObject({
      ok: true, linked: true, paymentId: 'bank-1',
      creditId: 'cr-a', creditIds: ['cr-a'], installmentIds: ['inst-1'],
      // The bank line's own figure and currency, not the legs' dinars.
      amount: 10, currency: 'EUR', mixedCurrency: false, date: '2027-03-10', revolvingRepayment: false,
    })
    const read = fromBankLine as any
    expect(read.bankLine.id).toBe('bank-1')
    expect(ids(read.legs)).toEqual(['leg-i1', 'leg-p1'])
  })

  it('reads a dialog payment as the sum of its legs', async () => {
    const { client } = seed()
    const read = await readCreditPayment(client, 'leg-d2') as any
    expect(read).toMatchObject({
      ok: true, linked: true, paymentId: 'leg-d1', bankLine: null,
      creditId: 'cr-a', installmentIds: ['inst-2'],
      amount: 800, currency: 'RSD', date: '2027-04-12', revolvingRepayment: false,
    })
    // The anchor is a leg; the deleted row is not one of its rows.
    expect(ids(read.legs)).toEqual(['leg-d1', 'leg-d2'])
    // Read from the anchor itself: the same payment.
    expect(await readCreditPayment(client, 'leg-d1')).toEqual(read)
  })

  // Ruling T6a: the database removes such a payment as one, so the app must
  // be able to delete it; it only cannot show one figure for it.
  it('reads a dialog payment whose rows disagree on currency, with no amount', async () => {
    const { client } = seed([
      leg('leg-x1', 'leg-x1', 'inst-2', 'Glavnica — Kredit Primer #2 (10,00 RSD)', 10),
      leg('leg-x2', 'leg-x1', 'inst-2', 'Kamata — Kredit Primer #2 (1,00 EUR)', 1, { currency: 'EUR' }),
    ])
    const read = await readCreditPayment(client, 'leg-x2') as any
    expect(read).toMatchObject({
      ok: true, linked: true, paymentId: 'leg-x1', bankLine: null,
      creditId: 'cr-a', creditIds: ['cr-a'], installmentIds: ['inst-2'],
      amount: null, currency: null, mixedCurrency: true,
    })
    expect(ids(read.legs)).toEqual(['leg-x1', 'leg-x2'])
  })

  it('reads a payment over the instalments of two credits as linked, naming both', async () => {
    const db = seed([
      bankLine('bank-2c'),
      leg('leg-2a', 'bank-2c', 'inst-1', 'Glavnica — Kredit Primer #1 (100,00 RSD)', 100),
      leg('leg-2b', 'bank-2c', 'inst-b1', 'Glavnica — Kredit Drugi #1 (100,00 RSD)', 100),
    ])
    db.rows.credits.push({ id: 'cr-b', company_id: CO, name: 'Kredit Drugi', kind: 'annuity', currency: 'RSD' })
    db.rows.credit_installments.push({ id: 'inst-b1', credit_id: 'cr-b', installment_no: 1, due_date: '2027-03-15', status: 'paid', paid_amount: 100, total_amount: 100 })
    const read = await readCreditPayment(db.client, 'leg-2b')
    expect(read).toMatchObject({
      ok: true, linked: true, paymentId: 'bank-2c',
      creditId: null, creditIds: ['cr-a', 'cr-b'], installmentIds: ['inst-1', 'inst-b1'],
      amount: 10, currency: 'EUR', mixedCurrency: false,
    })
    if (!(read.ok && read.linked)) throw new Error('expected a linked payment')
    expect(await summarizeForDelete(db.client, read)).toEqual({
      bankLine: true, rows: 2, instalments: 2, credits: ['Kredit Primer', 'Kredit Drugi'], revolvingRepayment: false,
    })
  })

  it('reads a revolving repayment, its line from the movement', async () => {
    const { client } = seed()
    expect(await readCreditPayment(client, 'leg-r')).toMatchObject({
      ok: true, linked: true, paymentId: 'bank-r',
      creditId: 'cr-r', creditIds: ['cr-r'], installmentIds: [], amount: 400, currency: 'RSD', revolvingRepayment: true,
    })
  })

  it('an unlinked credit row reads as not linked', async () => {
    const { client } = seed([
      // A linked payment one of whose instalment rows carries no instalment
      // link: the database refuses to remove it as one (ruling P2).
      bankLine('bank-u'),
      leg('leg-u1', 'bank-u', 'inst-1', 'Glavnica — Kredit Primer #1 (800,00 RSD)', 800),
      leg('leg-u2', 'bank-u', null, 'Kamata — Kredit Primer #1 (200,00 RSD) | stavka izvoda: x', 200),
    ])
    // A leg written before the links.
    expect(await readCreditPayment(client, 'leg-old')).toEqual({ ok: true, linked: false })
    // A bank line no live row names. Not empty: an unlinked leg of the same
    // company, bank and day (`leg-old`) may be its own (ruling T8c).
    expect(await readCreditPayment(client, 'bank-0')).toEqual({ ok: true, linked: false })
    // A payment one of whose instalment rows is not linked, from either end.
    expect(await readCreditPayment(client, 'bank-u')).toEqual({ ok: true, linked: false })
    expect(await readCreditPayment(client, 'leg-u1')).toEqual({ ok: true, linked: false })
  })

  it('reads a bank line as empty only when no leg, movement or instalment names it (ruling T8a)', async () => {
    // Its own rows only: the seed's unlinked leg would make every line of
    // that day not empty (ruling T8c).
    const { client } = fakeDb({
      transactions: [
        bankLine('bank-e'),
        // Only a deleted leg names it: that is no leg.
        bankLine('bank-d'),
        leg('leg-gone', 'bank-d', 'inst-1', 'Glavnica — Kredit Primer #1 (800,00 RSD)', 800, { deleted_at: '2027-03-11T00:00:00Z' }),
        // A leg is not a bank line, however bare -- and on another day.
        leg('leg-bare', null, null, 'Glavnica — Kredit Primer #4 (800,00 RSD)', 800, { transaction_date: '2027-03-12' }),
        // Nor is a bank line of another type.
        bankLine('bank-x', { type: 'direct' }),
      ],
      credits, credit_installments: instalments, credit_movements: [],
    })
    expect(await readCreditPayment(client, 'bank-e')).toEqual({ ok: true, linked: false, empty: true })
    expect(await readCreditPayment(client, 'bank-d')).toEqual({ ok: true, linked: false, empty: true })
    expect(await readCreditPayment(client, 'leg-bare')).toEqual({ ok: true, linked: false })
    expect(await readCreditPayment(client, 'bank-x')).toEqual({ ok: true, linked: false })
  })

  it('a legacy bank line whose legs do not name it is not read as empty (ruling T8c)', async () => {
    const { client } = fakeDb({
      transactions: [
        bankLine('bank-l', { bank_id: 'b1' }),
        // Its legs, written before the links: they name nothing.
        leg('leg-l1', null, 'inst-1', 'Glavnica — Kredit Primer #1 (800,00 RSD) | stavka izvoda: Opis banke', 800, { bank_id: 'b1' }),
      ],
      credits, credit_installments: instalments, credit_movements: [],
    })
    expect(await readCreditPayment(client, 'bank-l')).toEqual({ ok: true, linked: false })
  })

  it('an unlinked leg on another day, bank or company leaves a line empty; a deleted one too', async () => {
    const { client } = fakeDb({
      transactions: [
        bankLine('bank-e', { bank_id: 'b1' }),
        leg('leg-day', null, null, 'Glavnica — x', 800, { bank_id: 'b1', transaction_date: '2027-03-11' }),
        leg('leg-bank', null, null, 'Glavnica — x', 800, { bank_id: 'b2' }),
        leg('leg-co', null, null, 'Glavnica — x', 800, { bank_id: 'b1', company_id: 'co-2' }),
        leg('leg-del', null, null, 'Glavnica — x', 800, { bank_id: 'b1', deleted_at: '2027-03-11T00:00:00Z' }),
      ],
      credits, credit_installments: instalments, credit_movements: [],
    })
    expect(await readCreditPayment(client, 'bank-e')).toEqual({ ok: true, linked: false, empty: true })
  })

  it('an empty line beside a linked leg of another payment on the same day is still empty', async () => {
    const { client } = fakeDb({
      transactions: [
        bankLine('bank-e', { bank_id: 'b1' }),
        bankLine('bank-1', { bank_id: 'b1' }),
        leg('leg-p1', 'bank-1', 'inst-1', 'Glavnica — Kredit Primer #1 (800,00 RSD) | stavka izvoda: Opis banke', 800, { bank_id: 'b1' }),
      ],
      credits, credit_installments: instalments, credit_movements: [],
    })
    expect(await readCreditPayment(client, 'bank-e')).toEqual({ ok: true, linked: false, empty: true })
  })

  it('a bank line a movement or an instalment still names is not empty', async () => {
    const withTrace = fakeDb({
      transactions: [bankLine('bank-m'), bankLine('bank-s')],
      credits,
      credit_installments: [{ ...instalments[0], transaction_id: 'bank-s' }],
      credit_movements: [{ id: 'mm', credit_id: 'cr-r', moved_on: '2027-03-10', kind: 'repay', amount: 10, transaction_id: 'bank-m' }],
    })
    expect(await readCreditPayment(withTrace.client, 'bank-m')).toEqual({ ok: true, linked: false })
    expect(await readCreditPayment(withTrace.client, 'bank-s')).toEqual({ ok: true, linked: false })
  })

  it('a bank line whose neighbours cannot be read is said, not posted on (ruling T8c)', async () => {
    const db = fakeDb({ transactions: [bankLine('bank-e')], credits, credit_installments: instalments, credit_movements: [] })
    // The fake fails writes only: the read of the unlinked rows beside it
    // (the one that asks for a type) fails, by hand.
    const broken: any = {
      select: () => broken, eq: () => broken, is: () => broken,
      then: (ok: any, err: any) => Promise.resolve({ data: null, error: { message: 'connection reset' } }).then(ok, err),
    }
    const client = {
      rpc: db.client.rpc,
      from: (t: string) => {
        const q = db.client.from(t)
        if (t !== 'transactions') return q
        const eq = q.eq.bind(q)
        q.eq = (col: string, v: unknown) => (col === 'type' ? broken : eq(col, v))
        return q
      },
    }
    expect(await readCreditPayment(client, 'bank-e'))
      .toEqual({ ok: false, message: 'Redovi proknjiženi pored nje nisu mogli da se pročitaju: connection reset' })
  })

  it('a bank line whose traces cannot be read is said, not posted on', async () => {
    const db = fakeDb({ transactions: [bankLine('bank-e')], credits, credit_installments: instalments, credit_movements: [] })
    // The fake fails writes only: a read of the instalments that fails, by hand.
    const broken: any = {
      select: () => broken, eq: () => broken,
      then: (ok: any, err: any) => Promise.resolve({ data: null, error: { message: 'connection reset' } }).then(ok, err),
    }
    const client = { rpc: db.client.rpc, from: (t: string) => (t === 'credit_installments' ? broken : db.client.from(t)) }
    expect(await readCreditPayment(client, 'bank-e'))
      .toEqual({ ok: false, message: 'Rate koje je platila nisu mogle da se pročitaju: connection reset' })
  })

  it('reads a revolving principal row whose line name holds a # as linked', async () => {
    const { client } = seed([
      bankLine('bank-h', { amount: 400, currency: 'RSD' }),
      leg('leg-h', 'bank-h', null, 'Glavnica — Linija #3 (400,00 RSD) | stavka izvoda: x', 400),
    ])
    expect(await readCreditPayment(client, 'leg-h')).toMatchObject({ ok: true, linked: true, paymentId: 'bank-h' })
  })

  it('reads the live legs of a payment whose bank line is soft-deleted, with no bank line', async () => {
    // As the database does: credit_payment_of takes the leg's link without
    // asking whether the row it names is live, and the bank line is only ever
    // one of the live rows.
    const { client } = seed([
      bankLine('bank-g', { deleted_at: '2027-03-11T00:00:00Z' }),
      leg('leg-g1', 'bank-g', 'inst-1', 'Glavnica — Kredit Primer #1 (600,00 RSD)', 600),
      leg('leg-g2', 'bank-g', 'inst-1', 'Kamata — Kredit Primer #1 (150,00 RSD)', 150),
    ])
    const read = await readCreditPayment(client, 'leg-g2') as any
    expect(read).toMatchObject({
      ok: true, linked: true, paymentId: 'bank-g', bankLine: null,
      creditId: 'cr-a', installmentIds: ['inst-1'], amount: 750, currency: 'RSD', date: '2027-03-10',
    })
    expect(ids(read.legs)).toEqual(['leg-g1', 'leg-g2'])
    // The deleted bank line itself is not there.
    expect((await readCreditPayment(client, 'bank-g')).ok).toBe(false)
  })

  it('says a row that is not there', async () => {
    const { client } = seed()
    expect(await readCreditPayment(client, 'leg-d3'))
      .toEqual({ ok: false, message: 'Taj red ne postoji, već je obrisan ili vam nije vidljiv.' })
    expect((await readCreditPayment(client, 'no-such-row')).ok).toBe(false)
  })
})

describe('the instalment-shape test, as credit_payment_instalment_unknown reads it', () => {
  const row = (note: string | null, over: Record<string, unknown> = {}) =>
    ({ id: 'l', company_id: CO, pl_impact: true, credit_installment_id: null, note, ...over })
  const unknown = (r: any, revolving: { company_id?: string | null; name: string }[] = []) =>
    creditPaymentInstalmentUnknown('p', [r], revolving)

  it('reads #n followed by a space, a bar or the end, before the typed wording', () => {
    expect(unknown(row('Glavnica — Kredit Primer #1 (1,00 RSD)'))).toBe(true)
    expect(unknown(row('Kamata — Kredit Primer #12'))).toBe(true)
    expect(unknown(row('Kamata — Kredit Primer #2| x'))).toBe(true)
    // `#2a` is not an instalment number; neither is a `#` only in the typed wording.
    expect(unknown(row('Kamata — Kredit Primer #2a'))).toBe(false)
    expect(unknown(row('Glavnica — Linija Primer (1,00 RSD) | stavka izvoda: faktura #4'))).toBe(false)
    expect(unknown(row('Glavnica — Linija Primer (1,00 RSD) | bank line: faktura #4'))).toBe(false)
    expect(unknown(row('Opis banke #4'))).toBe(false)
    expect(unknown(row(null))).toBe(false)
  })

  it('cuts at both separators, the statement wording first, as the SQL does', () => {
    // An older row typed " | bank line: " after its note; a newer one " | stavka izvoda: ".
    expect(unknown(row('Glavnica — Linija Primer (1,00 RSD) | stavka izvoda: x | bank line: #4'))).toBe(false)
    expect(unknown(row('Glavnica — Linija Primer (1,00 RSD) | bank line: x | stavka izvoda: #4'))).toBe(false)
    expect(unknown(row('Kamata — Kredit Primer #2 (1,00 RSD) | stavka izvoda: y'))).toBe(true)
  })

  it('reads the labels written before 2026-10-08 too', () => {
    expect(unknown(row('Principal — Kredit Primer #1 (RSD 1.00)'))).toBe(true)
    expect(unknown(row('Interest — Kredit Primer #1 (RSD 1.00) | bank line: x'))).toBe(true)
    // Any other opening is not an instalment row.
    expect(unknown(row('Otplata — Kredit Primer #1'))).toBe(false)
  })

  it('is satisfied by an instalment link, and skips the payment\'s own bank line', () => {
    expect(unknown(row('Glavnica — Kredit Primer #1', { credit_installment_id: 'i' }))).toBe(false)
    expect(unknown(row('Glavnica — Kredit Primer #1', { id: 'p', pl_impact: false }))).toBe(false)
    // The anchor of a dialog payment is the payment's id but is a leg.
    expect(unknown(row('Glavnica — Kredit Primer #1', { id: 'p', pl_impact: true }))).toBe(true)
  })

  it('reads only the spaces Postgres [[:space:]] reads after #n', () => {
    // A no-break space is not one of them: to the database `#2<NBSP>` is not
    // an instalment number, so it is not one here either.
    expect(unknown(row('Kamata — Kredit Primer #2 (1,00 RSD)'))).toBe(false)
    expect(unknown(row('Kamata — Kredit Primer #2 (1,00 RSD)'))).toBe(false)
    expect(unknown(row('Kamata — Kredit Primer #2\t(1,00 RSD)'))).toBe(true)
    expect(unknown(row('Kamata — Kredit Primer #2\n'))).toBe(true)
  })

  it('never matches a null company to a null company, as SQL = does not', () => {
    const r = row('Glavnica — Linija #3 (1,00 RSD)', { company_id: null })
    expect(unknown(r, [{ company_id: null, name: 'Linija #3' }])).toBe(true)
    expect(unknown({ ...r, company_id: undefined }, [{ name: 'Linija #3' } as any])).toBe(true)
  })

  it('skips a revolving principal row named by a line of the same company', () => {
    const r = row('Glavnica — Linija #3 (1,00 RSD)')
    expect(unknown(r, [{ company_id: CO, name: 'Linija #3' }])).toBe(false)
    expect(unknown(r, [{ company_id: 'co-2', name: 'Linija #3' }])).toBe(true)
    // Interest on such a line is still an instalment row ...
    expect(unknown(row('Kamata — Linija #3 #2 (1,00 RSD)'), [{ company_id: CO, name: 'Linija #3' }])).toBe(true)
    // ... and only the FlowBase label is the revolving prefix the SQL skips.
    expect(unknown(row('Principal — Linija #3 (RSD 1.00)'), [{ company_id: CO, name: 'Linija #3' }])).toBe(true)
  })
})

// ── Removing ────────────────────────────────────────────────────────────────

/** What remove_credit_payment answers, with every key the database returns. */
const answer = (over: Record<string, unknown> = {}) => ({
  payment_id: 'bank-r',
  removed_ids: ['bank-r', 'leg-r'],
  kept_bank_line: null,
  instalments: [],
  restamped: [],
  reprice: [],
  credits_reopened: 0,
  movements_deleted: 0,
  invoice_links_removed: 0,
  ...over,
})

/** The database's removal, stood in for: the rows go, the movements with them. */
const removing = (db: ReturnType<typeof fakeDb>, reply: Record<string, unknown>) =>
  db.rpc('remove_credit_payment', (args, rows) => {
    const gone = new Set(reply.removed_ids as string[])
    rows.transactions = rows.transactions.map(r => (gone.has(r.id) ? { ...r, deleted_at: 'now' } : r))
    rows.credit_movements = rows.credit_movements.filter(m => !gone.has(m.transaction_id))
    return { data: reply }
  })

const refusing = (db: ReturnType<typeof fakeDb>, error: { code: string; message: string }) =>
  db.rpc('remove_credit_payment', () => ({ error }))

/** The tail every failed reprice of Linija Primer from March ends with. */
const FAILED_FROM_MARCH = ', ali plan otplate kamate za Linija Primer nije mogao ponovo da se obračuna od 03.2027: '
  + 'Upis novog plana otplate nije uspeo: disk full. Stari plan od 03.2027 nadalje je već obrisan. '
  + 'Otvorite liniju na stranici Krediti i pritisnite „Napravi plan otplate“.'

const UNPRICED = ', ali plan otplate kamate nije mogao da se prepiše — linija nema referentnu stopu ili datum '
  + 'dospeća, pa kamata ne može da se obračuna. Rate koje su ranije napravljene i dalje stoje, i Budžet i '
  + 'prognoza i Novčani tok ih i dalje čitaju. Ispravite liniju na stranici Krediti i ponovo napravite plan otplate.'

describe('removing a credit payment', () => {
  it('removes and reprices each line it names', async () => {
    const db = seed()
    removing(db, answer({
      movements_deleted: 1,
      reprice: [{ credit_id: 'cr-r', from_month: '2027-03' }, { credit_id: 'cr-s', from_month: '2027-05' }],
    }))

    const res = await removeCreditPayment(db.client, 'leg-r')
    expect(res).toMatchObject({ ok: true, paymentId: 'bank-r', removedIds: ['bank-r', 'leg-r'], repriceNotes: [] })

    // The call, with every argument named.
    expect(db.writes[0]).toEqual({
      table: 'rpc', op: 'rpc', filters: [],
      payload: { name: 'remove_credit_payment', p_row: 'leg-r', p_keep_bank_line: false, p_hash_to_table: null, p_hash_to_id: null },
    })

    // Each line repriced, in the order the database named them, and only after
    // the removal.
    const schedule = db.writes.filter(w => w.table === 'credit_installments')
    expect(schedule.map(w => `${w.op}:${(w.rows ?? [])[0]?.credit_id}`)).toEqual([
      'delete:cr-r', 'insert:cr-r', 'delete:cr-s', 'insert:cr-s',
    ])
    // The stale rows are gone and the new ones start in each line's month.
    const rows = db.rows.credit_installments
    expect(ids(rows)).not.toContain('old-r')
    expect(ids(rows)).not.toContain('old-s')
    expect(rows.filter(r => r.credit_id === 'cr-r').map(r => r.due_date)[0]).toBe('2027-03-15')
    expect(rows.filter(r => r.credit_id === 'cr-s').map(r => r.due_date)[0]).toBe('2027-05-15')
    // The annuity's instalments are not the pricer's.
    expect(rows.filter(r => r.credit_id === 'cr-a')).toEqual(instalments.slice(0, 2))
  })

  it('passes the asked keep and fingerprint hand-over to the database', async () => {
    const db = seed()
    removing(db, answer({ payment_id: 'bank-1', removed_ids: ['leg-i1', 'leg-p1'], kept_bank_line: 'bank-1' }))
    const res = await removeCreditPayment(db.client, 'bank-1', { keepBankLine: true })
    expect(res).toMatchObject({ ok: true, paymentId: 'bank-1', removedIds: ['leg-i1', 'leg-p1'], keptBankLine: 'bank-1' })
    expect(db.writes[0].payload).toMatchObject({ p_keep_bank_line: true, p_hash_to_table: null, p_hash_to_id: null })

    const other = seed()
    removing(other, answer({ payment_id: 'bank-1', removed_ids: ['bank-1', 'leg-i1', 'leg-p1'] }))
    await removeCreditPayment(other.client, 'bank-1', { handHashTo: { table: 'passthrough', id: 'pt-1' } })
    expect(other.writes[0].payload).toMatchObject({ p_keep_bank_line: false, p_hash_to_table: 'passthrough', p_hash_to_id: 'pt-1' })
  })

  it('says a failed reprice after a change in the change\'s words', async () => {
    const db = seed()
    removing(db, answer({ reprice: [{ credit_id: 'cr-r', from_month: '2027-03' }] }))
    db.fail('credit_installments', 'insert', 'disk full', r => r.credit_id === 'cr-r')
    const res = await removeCreditPayment(db.client, 'bank-r', { by: 'edit' })
    expect(res.ok && res.repriceNotes).toEqual([`Otplata je izmenjena${FAILED_FROM_MARCH}`])
  })

  it('returns what the database says it took off, in the app\'s names', async () => {
    const db = seed()
    removing(db, answer({
      payment_id: 'bank-1', removed_ids: ['bank-1', 'leg-i1', 'leg-p1'],
      instalments: [{ id: 'inst-1', credit_id: 'cr-a', installment_no: 1, paid_before: '1000.00', paid_after: 0 }],
      restamped: [{ id: 'inst-9', credit_id: 'cr-a', installment_no: 9, transaction_id: null }],
      credits_reopened: 1, invoice_links_removed: 2,
    }))
    expect(await removeCreditPayment(db.client, 'bank-1')).toEqual({
      ok: true, paymentId: 'bank-1', removedIds: ['bank-1', 'leg-i1', 'leg-p1'], keptBankLine: null,
      instalments: [{ id: 'inst-1', creditId: 'cr-a', installmentNo: 1, paidBefore: 1000, paidAfter: 0 }],
      restamped: [{ id: 'inst-9', creditId: 'cr-a', installmentNo: 9, transactionId: null }],
      reprice: [], creditsReopened: 1, movementsDeleted: 0, invoiceLinksRemoved: 2,
      repriceNotes: [],
    })
  })

  it('a failed reprice is said and names "Napravi plan otplate"', async () => {
    const db = seed()
    removing(db, answer({
      movements_deleted: 1,
      reprice: [{ credit_id: 'cr-r', from_month: '2027-03' }, { credit_id: 'cr-s', from_month: '2027-05' }],
    }))
    db.fail('credit_installments', 'insert', 'disk full', r => r.credit_id === 'cr-r')

    const res = await removeCreditPayment(db.client, 'bank-r')
    // The removal stands: it is the database's, and it is done.
    expect(res.ok).toBe(true)
    expect((res as any).removedIds).toEqual(['bank-r', 'leg-r'])
    expect((res as any).repriceNotes).toEqual([`Otplata je uklonjena${FAILED_FROM_MARCH}`])
    // The next line is still repriced.
    expect(db.rows.credit_installments.some(r => r.credit_id === 'cr-s' && r.due_date === '2027-05-15')).toBe(true)
  })

  // Ruling T5a: a reprice that wrote nothing, or held months, is said. The
  // removal changed the balance; a schedule still showing the old interest is
  // something the owner has to be told about. The sentences are
  // `sayWhatTheScheduleDid`'s, with the movement wording replaced by the removal's.
  it('says a reprice that held a part-paid month at its old figure', async () => {
    const db = seed()
    db.rows.credit_installments.push({
      id: 'part-r', credit_id: 'cr-r', installment_no: 2, due_date: '2027-05-15',
      status: 'outstanding', paid_amount: '2.50', principal_amount: 0, interest_amount: 5, total_amount: 5,
    })
    removing(db, answer({ movements_deleted: 1, reprice: [{ credit_id: 'cr-r', from_month: '2027-03' }] }))

    const res = await removeCreditPayment(db.client, 'bank-r') as any
    expect(res.ok).toBe(true)
    expect(res.repriceNotes).toEqual([
      'Linija Primer: za 05.2027 ostaje kamata od pre uklanjanja ove otplate, '
      + 'jer tu stoji delimično plaćena rata, koja nije prepisana.',
    ])
    // The schedule was still rewritten around it.
    expect(db.rows.credit_installments.some(r => r.credit_id === 'cr-r' && r.due_date === '2027-03-15')).toBe(true)
  })

  it('opens with "Revolving linija" when the line\'s name cannot be read for a held-month sentence', async () => {
    const db = seed()
    db.rows.credit_installments.push({
      id: 'part-r', credit_id: 'cr-r', installment_no: 2, due_date: '2027-05-15',
      status: 'outstanding', paid_amount: '2.50', principal_amount: 0, interest_amount: 5, total_amount: 5,
    })
    removing(db, answer({ movements_deleted: 1, reprice: [{ credit_id: 'cr-r', from_month: '2027-03' }] }))
    // The reprice reads the line; only the name read for the note fails.
    const real = db.client.from
    db.client.from = (t: string) => {
      const q = real(t)
      if (t !== 'credits') return q
      const select = q.select.bind(q)
      q.select = (cols: string) => {
        if (cols === 'name') throw new Error('Failed to fetch')
        return select(cols)
      }
      return q
    }

    const res = await removeCreditPayment(db.client, 'bank-r') as any
    expect(res.repriceNotes).toEqual([
      'Revolving linija: za 05.2027 ostaje kamata od pre uklanjanja ove otplate, '
      + 'jer tu stoji delimično plaćena rata, koja nije prepisana.',
    ])
  })

  it('says a reprice that rewrote nothing, because the line cannot be priced', async () => {
    const db = seed()
    // Linija Druga has no benchmark: it cannot be priced, and its old rows stand.
    db.rows.credit_rate_resets = db.rows.credit_rate_resets.filter(r => r.credit_id !== 'cr-s')
    removing(db, answer({ reprice: [{ credit_id: 'cr-s', from_month: '2027-05' }] }))

    const res = await removeCreditPayment(db.client, 'bank-r') as any
    expect(res.ok).toBe(true)
    expect(res.repriceNotes).toEqual([`Linija Druga: otplata je uklonjena${UNPRICED}`])
    expect(db.rows.credit_installments.map(r => r.id)).toContain('old-s')
  })

  it('says a reprice that throws, and one of a line it cannot read', async () => {
    const db = seed()
    removing(db, answer({
      reprice: [{ credit_id: 'cr-gone', from_month: '2027-12' }, { credit_id: 'cr-r', from_month: '2027-03' }],
    }))
    const real = db.client.from
    db.client.from = (t: string) => {
      if (t === 'credit_rate_resets') throw new Error('Failed to fetch')
      return real(t)
    }
    const res = await removeCreditPayment(db.client, 'bank-r') as any
    expect(res.ok).toBe(true)
    expect(res.repriceNotes).toHaveLength(2)
    // A line whose name cannot be read is named as a line, never as an id.
    expect(res.repriceNotes[0]).toMatch(/^Otplata je uklonjena, ali plan otplate kamate za revolving liniju nije mogao ponovo da se obračuna od 12\.2027: Kredit nije mogao da se pročita: .*\. Otvorite liniju na stranici Krediti i pritisnite „Napravi plan otplate“\.$/)
    expect(res.repriceNotes[1]).toBe(
      'Otplata je uklonjena, ali plan otplate kamate za Linija Primer nije mogao ponovo da se obračuna od 03.2027: '
      + 'Failed to fetch. Otvorite liniju na stranici Krediti i pritisnite „Napravi plan otplate“.')
  })

  it('a refused removal passes the database sentence through', async () => {
    const cases: [{ code: string; message: string }, string][] = [
      [{ code: '22023', message: 'CREDIT_PAYMENT_HAS_NO_BANK_LINE: Ova otplata kredita je uneta bez stavke izvoda, pa nema stavke izvoda koja bi ostala. Ništa nije uklonjeno.' },
        'Ova otplata kredita je uneta bez stavke izvoda, pa nema stavke izvoda koja bi ostala. Ništa nije uklonjeno.'],
      [{ code: '22023', message: 'CREDIT_PAYMENT_HASH_TARGET: Red koji preuzima otisak uvoza već ima svoj otisak. Ništa nije uklonjeno.' },
        'Red koji preuzima otisak uvoza već ima svoj otisak. Ništa nije uklonjeno.'],
      // Not there: by its errcode, its own sentence, as it is.
      [{ code: 'P0002', message: 'Taj red ne postoji, već je obrisan ili vam nije vidljiv. Ništa nije uklonjeno.' },
        'Taj red ne postoji, već je obrisan ili vam nije vidljiv. Ništa nije uklonjeno.'],
      // The role gate, unchanged, and never "not there".
      [{ code: '42501', message: 'Samo administrator ili vlasnik može da obriše transakciju.' },
        'Samo administrator ili vlasnik može da obriše transakciju.'],
      // A closed month: the period lock's own sentence.
      [{ code: 'P0001', message: 'Period 2027-03 je zaključan.' }, 'Period 2027-03 je zaključan.'],
    ]
    for (const [error, said] of cases) {
      const db = seed()
      refusing(db, error)
      expect(await removeCreditPayment(db.client, 'bank-1')).toEqual({ ok: false, message: said })
      // Nothing was repriced after a refusal.
      expect(db.writes.filter(w => w.table !== 'rpc')).toEqual([])
    }
  })

  it('not linked is refused with the sentence', async () => {
    for (const message of [
      'CREDIT_PAYMENT_NOT_LINKED: Ovaj red ne pripada nijednoj otplati kredita čiji su redovi glavnice i kamate povezani sa njom, pa ne može da se ukloni kao jedna otplata. Ništa nije uklonjeno.',
      'CREDIT_PAYMENT_INSTALMENT_UNKNOWN: Red glavnice ili kamate ove otplate navodi ratu sa kojom nije povezan, pa bi njeno uklanjanje moglo da ostavi tu ratu plaćenom. Ništa nije uklonjeno.',
    ]) {
      const db = seed()
      refusing(db, { code: '22023', message })
      expect(await removeCreditPayment(db.client, 'leg-old')).toEqual({ ok: false, notLinked: true, message: NOT_LINKED })
    }
    expect(NOT_LINKED).toBe(
      'Ova otplata kredita je proknjižena pre nego što su njeni redovi glavnice i kamate povezani sa njom, a nisu '
      + 'mogli bezbedno da se povežu, pa ovde ne može da se izmeni ili ukloni kao jedna otplata. Obrišite njene redove '
      + 'jedan po jedan u Glavnoj knjizi i proknjižite je ponovo.')
  })

  it('reads "not there" by its errcode, never by its text', async () => {
    const db = seed()
    // A "not there" whose text happens to carry a code is still passed through as it is.
    refusing(db, { code: 'P0002', message: 'CREDIT_PAYMENT_NOT_LINKED: čudno' })
    expect(await removeCreditPayment(db.client, 'bank-1')).toEqual({ ok: false, message: 'CREDIT_PAYMENT_NOT_LINKED: čudno' })
  })

  it('a lost answer with no error code is said as not known', async () => {
    // What postgrest-js answers when the response of a POST is lost: it does
    // not throw, it returns an error with no SQLSTATE. The removal may have
    // committed, so it is neither a refusal nor a success.
    const db = seed()
    db.rpc('remove_credit_payment', () => ({ error: { message: 'TypeError: Failed to fetch', code: '' } }))
    expect(await removeCreditPayment(db.client, 'bank-1')).toEqual({
      ok: false,
      notKnown: true,
      message: 'TypeError: Failed to fetch — ne zna se da li je otplata uklonjena. Pogledajte njene redove pre nego što pokušate ponovo.',
    })
    // A missing code, and a status of 0 with a code, are the same: not known.
    for (const lost of [
      { data: null, error: { message: 'TypeError: Failed to fetch' } },
      { data: null, error: { message: 'TypeError: Failed to fetch', code: 'PGRST000' }, status: 0 },
    ]) {
      const client = { ...db.client, rpc: async () => lost }
      const res = await removeCreditPayment(client, 'bank-1')
      expect((res as any).message).toContain('ne zna se da li je otplata uklonjena')
      expect((res as any).notLinked).toBeUndefined()
      expect((res as any).notKnown).toBe(true)
    }
  })

  it('says it cannot tell when the call itself throws', async () => {
    const db = seed()
    db.rpc('remove_credit_payment', () => { throw new Error('Failed to fetch') })
    const res = await removeCreditPayment(db.client, 'bank-1')
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('Failed to fetch')
    expect((res as any).message).toContain('ne zna se da li je otplata uklonjena')
    expect((res as any).notKnown).toBe(true)
  })

  it('a refusal is not "not known"', async () => {
    const db = seed()
    refusing(db, { code: '23514', message: 'Period 2027-03 je zaključan' })
    expect((await removeCreditPayment(db.client, 'bank-1') as any).notKnown).toBeUndefined()
  })
})

// ── For the delete question, and for the other deletes ───────────────────────

describe('what the delete question is told about a linked payment', () => {
  it('counts the rows besides the bank line and the instalments, and names the credit', async () => {
    const db = seed()
    const read = await readCreditPayment(db.client, 'leg-i1')
    if (!(read.ok && read.linked)) throw new Error('expected a linked payment')
    expect(await summarizeForDelete(db.client, read)).toEqual({
      bankLine: true, rows: 2, instalments: 1, credits: ['Kredit Primer'], revolvingRepayment: false,
    })
  })

  it('reads a dialog payment with no bank line, and a revolving repayment by its line', async () => {
    const db = seed()
    const dialog = await readCreditPayment(db.client, 'leg-d2')
    if (!(dialog.ok && dialog.linked)) throw new Error('expected a linked payment')
    expect(await summarizeForDelete(db.client, dialog)).toEqual({
      bankLine: false, rows: 2, instalments: 1, credits: ['Kredit Primer'], revolvingRepayment: false,
    })
    const repay = await readCreditPayment(db.client, 'bank-r')
    if (!(repay.ok && repay.linked)) throw new Error('expected a linked payment')
    expect(await summarizeForDelete(db.client, repay)).toEqual({
      bankLine: true, rows: 1, instalments: 0, credits: ['Linija Primer'], revolvingRepayment: true,
    })
  })

  it('names no credit it cannot read, rather than an id', async () => {
    const db = seed()
    const read = await readCreditPayment(db.client, 'leg-i1')
    if (!(read.ok && read.linked)) throw new Error('expected a linked payment')
    const real = db.client.from
    db.client.from = (t: string) => {
      if (t === 'credits') throw new Error('Failed to fetch')
      return real(t)
    }
    expect((await summarizeForDelete(db.client, read)).credits).toEqual([])
  })
})

describe('repricing what another delete moved, in the removal’s words', () => {
  it('reprices each line in order and says the one that failed', async () => {
    const db = seed()
    db.fail('credit_installments', 'insert', 'disk full', r => r.credit_id === 'cr-r')
    const notes = await repriceAndSay(db.client, [
      { creditId: 'cr-r', fromMonth: '2027-03' }, { creditId: 'cr-s', fromMonth: '2027-05' },
    ])
    expect(notes).toEqual([`Otplata je uklonjena${FAILED_FROM_MARCH}`])
    expect(db.rows.credit_installments.some(r => r.credit_id === 'cr-s' && r.due_date === '2027-05-15')).toBe(true)
  })

  it('opens with what happened: a removed payment, a deleted statement, a deleted row', async () => {
    for (const [by, opening] of [
      [undefined, 'Otplata je uklonjena'],
      ['removal', 'Otplata je uklonjena'],
      ['statement', 'Izvod je obrisan'],
      ['row', 'Red je obrisan'],
      ['edit', 'Otplata je izmenjena'],
      ['drawdown', 'Povlačenje je izmenjeno'],
      ['drawdownRemoved', 'Povlačenje je uklonjeno'],
    ] as const) {
      const db = seed()
      db.fail('credit_installments', 'insert', 'disk full', r => r.credit_id === 'cr-r')
      expect(await repriceAndSay(db.client, [{ creditId: 'cr-r', fromMonth: '2027-03' }], by))
        .toEqual([opening + FAILED_FROM_MARCH])
    }
  })

  it('says a held month and an unpriced line in the same words for each', async () => {
    for (const [by, done, since] of [
      ['statement', 'izvod je obrisan', 'brisanja izvoda'],
      ['row', 'red je obrisan', 'brisanja reda'],
      ['removal', 'otplata je uklonjena', 'uklanjanja ove otplate'],
      ['edit', 'otplata je izmenjena', 'izmene ove otplate'],
      ['drawdown', 'povlačenje je izmenjeno', 'izmene ovog povlačenja'],
      ['drawdownRemoved', 'povlačenje je uklonjeno', 'uklanjanja ovog povlačenja'],
    ] as const) {
      const db = seed()
      db.rows.credit_installments.push({
        id: 'part-r', credit_id: 'cr-r', installment_no: 2, due_date: '2027-05-15',
        status: 'outstanding', paid_amount: '2.50', principal_amount: 0, interest_amount: 5, total_amount: 5,
      })
      db.rows.credit_rate_resets = db.rows.credit_rate_resets.filter(r => r.credit_id !== 'cr-s')
      expect(await repriceAndSay(db.client, [
        { creditId: 'cr-r', fromMonth: '2027-03' }, { creditId: 'cr-s', fromMonth: '2027-05' },
      ], by)).toEqual([
        `Linija Primer: za 05.2027 ostaje kamata od pre ${since}, jer tu stoji delimično plaćena rata, koja nije prepisana.`,
        `Linija Druga: ${done}${UNPRICED}`,
      ])
    }
  })

  it('says nothing and writes nothing when there is nothing to reprice', async () => {
    const db = seed()
    expect(await repriceAndSay(db.client, [])).toEqual([])
    expect(db.writes).toEqual([])
  })
})
