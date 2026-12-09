import { fakeDb } from './fakeDb.testkit'
import { EDIT_SELECT, readRowForEdit } from './editRow'

/**
 * A saved row is read fresh before the entry dialog opens on it, from the
 * table it lives in. Invented names and figures only.
 */

const entry = {
  id: 'pt-1', partner_id: 'p-1', amount: 1000, currency: 'RSD',
  partners: { name: 'Partner Primer doo' },
}

describe('readRowForEdit', () => {
  it('reads a pass-through from its own table, partner_id intact', async () => {
    const db = fakeDb({ passthrough: [entry], transactions: [] })
    const res = await readRowForEdit(db.client, 'passthrough', 'pt-1')

    expect(res).toEqual({ ok: true, row: entry })
  })

  it('reads from the table it is given', async () => {
    const db = fakeDb({ transactions: [{ id: 'tx-1', partners: null }], passthrough: [] })
    const res = await readRowForEdit(db.client, 'transactions', 'tx-1')

    expect(res).toEqual({ ok: true, row: { id: 'tx-1', partners: null } })
  })

  it('says so when the row is gone', async () => {
    const db = fakeDb({ passthrough: [] })
    const res = await readRowForEdit(db.client, 'passthrough', 'pt-404')

    expect(res).toEqual({ ok: false, message: 'Stavka nije mogla da se otvori: više ne postoji.' })
  })

  it('says what the database said when the read is refused', async () => {
    // fakeDb cannot refuse a read, so this one client answers every call so.
    const refused: any = {
      select: () => refused, eq: () => refused, is: () => refused,
      maybeSingle: () => Promise.resolve({ data: null, error: { message: 'pristup odbijen' } }),
    }
    const res = await readRowForEdit({ from: () => refused }, 'passthrough', 'pt-1')

    expect(res).toEqual({ ok: false, message: 'Stavka nije mogla da se otvori: pristup odbijen.' })
  })

  it('selects the embeds the entry dialog reads', () => {
    expect(EDIT_SELECT).toBe('*, companies(name,currencies), banks(name), partners(name)')
  })
})

describe('readRowForEdit, a credit payment', () => {
  // A statement payment: a bank line in euros, its legs in the credit's
  // dinars. A dialog payment: no bank line, its first leg is its id.
  const rows = () => [
    {
      id: 'bank-1', company_id: 'c1', bank_id: 'b1', type: 'credit_payment', pl_impact: false,
      amount: 10, currency: 'EUR', exchange_rate: 117, eur_rate: 117, transaction_date: '2027-03-10',
      note: 'Opis banke', import_hash: 'h-1', import_batch_id: 'batch-1',
      credit_payment_id: null, credit_installment_id: null, deleted_at: null, partners: null,
    },
    {
      id: 'leg-p1', company_id: 'c1', bank_id: 'b1', type: 'credit_payment', pl_impact: true,
      amount: 800, currency: 'RSD', exchange_rate: 1, eur_rate: 117, transaction_date: '2027-03-10',
      note: 'Glavnica — Kredit Primer #1 (800,00 RSD) | stavka izvoda: Opis banke',
      credit_payment_id: 'bank-1', credit_installment_id: 'inst-1', deleted_at: null, partners: null,
    },
    {
      id: 'leg-d1', company_id: 'c1', bank_id: 'b1', type: 'credit_payment', pl_impact: true,
      amount: 700, currency: 'RSD', exchange_rate: 1, eur_rate: 100, amount_rsd: 700, amount_eur: 7,
      transaction_date: '2027-04-12',
      note: 'Glavnica — Kredit Primer #2 (700,00 RSD) | stavka izvoda: Uneta beleška',
      pl_category: 'Krediti', pl_subcategory: 'Glavnica', department: 'Finansije',
      credit_payment_id: 'leg-d1', credit_installment_id: 'inst-2', deleted_at: null, partners: null,
    },
    {
      id: 'leg-d2', company_id: 'c1', bank_id: 'b1', type: 'credit_payment', pl_impact: true,
      amount: 100, currency: 'RSD', exchange_rate: 1, eur_rate: 100, amount_rsd: 100, amount_eur: 1,
      transaction_date: '2027-04-12',
      note: 'Kamata — Kredit Primer #2 (100,00 RSD) | stavka izvoda: Uneta beleška',
      credit_payment_id: 'leg-d1', credit_installment_id: 'inst-2', deleted_at: null, partners: null,
    },
    {
      id: 'tx-old', company_id: 'c1', type: 'credit_payment', pl_impact: false, amount: 5, currency: 'RSD',
      note: 'Nepovezana stavka', credit_payment_id: null, credit_installment_id: null, deleted_at: null, partners: null,
    },
  ]
  const seed = () => fakeDb({
    transactions: rows(),
    credits: [{ id: 'cr-a', company_id: 'c1', name: 'Kredit Primer', kind: 'annuity', currency: 'RSD' }],
    credit_installments: [
      { id: 'inst-1', credit_id: 'cr-a', installment_no: 1 },
      { id: 'inst-2', credit_id: 'cr-a', installment_no: 2 },
    ],
    credit_movements: [],
  })

  it('opens a leg of a linked payment as its bank line, with the payment read', async () => {
    const res = await readRowForEdit(seed().client, 'transactions', 'leg-p1')

    expect(res.ok && res.row).toMatchObject({ id: 'bank-1', amount: 10, currency: 'EUR', import_hash: 'h-1' })
    expect(res.ok && res.creditPayment).toMatchObject({
      ok: true, linked: true, paymentId: 'bank-1', creditIds: ['cr-a'], installmentIds: ['inst-1'],
    })
  })

  it('opens a dialog payment as its first leg, with the payment\'s amount, the leg\'s rates and the typed note', async () => {
    const res = await readRowForEdit(seed().client, 'transactions', 'leg-d2')

    expect(res.ok && res.row).toMatchObject({
      id: 'leg-d1', amount: 800, currency: 'RSD', exchange_rate: 1, eur_rate: 100, amount_rsd: 800, amount_eur: 8,
      transaction_date: '2027-04-12', company_id: 'c1', bank_id: 'b1', note: 'Uneta beleška',
      pl_category: null, pl_subcategory: null, department: null,
    })
    expect(res.ok && res.creditPayment).toMatchObject({ ok: true, linked: true, paymentId: 'leg-d1', bankLine: null })
  })

  it('reads the typed note after the older " | bank line: " wording too, and none when there is none', async () => {
    const db = seed()
    db.rows.transactions.find(r => r.id === 'leg-d1').note = 'Glavnica — Kredit Primer #2 (700,00 RSD) | bank line: Stara beleška'
    const res = await readRowForEdit(db.client, 'transactions', 'leg-d1')
    expect(res.ok && res.row.note).toBe('Stara beleška')

    db.rows.transactions.find(r => r.id === 'leg-d1').note = 'Glavnica — Kredit Primer #2 (700,00 RSD)'
    const bare = await readRowForEdit(db.client, 'transactions', 'leg-d1')
    expect(bare.ok && bare.row.note).toBeNull()
  })

  it('opens an unlinked credit row as it is, saying it is not linked', async () => {
    const res = await readRowForEdit(seed().client, 'transactions', 'tx-old')

    expect(res.ok && res.row.id).toBe('tx-old')
    // Nothing names it -- no leg, movement or instalment -- so it is also
    // read as an empty bank line, which may be posted again (ruling T8a).
    expect(res.ok && res.creditPayment).toEqual({ ok: true, linked: false, empty: true })
  })

  it('reads no payment for a row that is not a credit payment', async () => {
    const db = fakeDb({ transactions: [{ id: 'tx-1', type: 'direct', partners: null }] })
    const res = await readRowForEdit(db.client, 'transactions', 'tx-1')

    expect(res).toEqual({ ok: true, row: { id: 'tx-1', type: 'direct', partners: null } })
  })

  it('does not open a credit row whose payment cannot be read', async () => {
    const db = seed()
    // fakeDb refuses writes only; a read that fails is this one client's.
    const client = {
      from: (t: string) => (t === 'credit_installments'
        ? { select: () => ({ in: () => Promise.resolve({ data: null, error: { message: 'veza prekinuta' } }) }) }
        : db.client.from(t)),
    }
    const res = await readRowForEdit(client, 'transactions', 'leg-p1')

    expect(res).toEqual({
      ok: false, message: 'Stavka nije mogla da se otvori: Rate koje je platila nisu mogle da se pročitaju: veza prekinuta.',
    })
  })
})
