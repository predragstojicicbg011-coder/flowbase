import { fakeDb } from './fakeDb.testkit'
import {
  carriedImport, moveRow, releaseSource, restoreSource, sourceRowOf,
} from './rowMove'

/**
 * A row that changes table is inserted in the other one and soft-deleted where
 * it was. These hold what travels with it — the statement it belongs to and
 * its import fingerprint — what it lets go of on the way out, and that a move
 * refused at the last write leaves everything as it found it.
 *
 * Ported from Mintflow (f16c68e, 8277fc9); the sentences are FlowBase's own.
 */

const directRow = (over: Record<string, unknown> = {}) => ({
  id: 'tx-1', type: 'direct', amount: 1000, currency: 'RSD',
  import_hash: 'h-1', import_batch_id: 'b-1', ...over,
})

const ptPayload = { direction: 'out', amount: 1000, currency: 'RSD', status: 'unpaired' }
const txPayload = { type: 'direct', amount: 1000, currency: 'RSD', status: 'posted' }

describe('sourceRowOf and carriedImport', () => {
  it('reads the batch, the fingerprint and, for a pass-through only, the pair', () => {
    expect(sourceRowOf('transactions', directRow({ pair_id: 'x' }))).toEqual({
      table: 'transactions', id: 'tx-1', importHash: 'h-1', importBatchId: 'b-1', statementLineId: null, pairId: null,
    })
    expect(sourceRowOf('passthrough', { id: 'pt-1', pair_id: 'pt-9' })).toEqual({
      table: 'passthrough', id: 'pt-1', importHash: null, importBatchId: null, statementLineId: null, pairId: 'pt-9',
    })
  })

  it('spreads what the row has and never writes a null', () => {
    expect(carriedImport(sourceRowOf('transactions', directRow()))).toEqual({ import_hash: 'h-1', import_batch_id: 'b-1' })
    expect(carriedImport(sourceRowOf('transactions', { id: 'tx-2' }))).toEqual({})
  })

  it('carries the statement line the row was booked from (FlowBase)', () => {
    expect(carriedImport(sourceRowOf('passthrough', { id: 'pt-1', statement_line_id: 'line-1' })))
      .toEqual({ statement_line_id: 'line-1' })
  })
})

describe('moveRow', () => {
  it('the fingerprint moves with the row and leaves the source', async () => {
    const db = fakeDb({ transactions: [directRow()], passthrough: [], invoice_transaction_links: [] })
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    expect(res.ok).toBe(true)
    const pt = db.rows.passthrough[0]
    expect(pt).toMatchObject({ import_hash: 'h-1', import_batch_id: 'b-1' })
    expect(db.rows.transactions[0]).toMatchObject({ import_hash: null })
    expect(db.rows.transactions[0].deleted_at).toBeTruthy()
    // the hash is cleared before the soft delete
    const ops = db.writes.map(w => `${w.table}.${w.op}`)
    expect(ops.indexOf('transactions.update')).toBeLessThan(ops.indexOf('rpc.rpc'))
    // and the soft delete is the last write of all
    expect(ops[ops.length - 1]).toBe('rpc.rpc')
  })

  it('releases the invoices a moved row paid, and names them', async () => {
    const db = fakeDb({
      transactions: [directRow({ type: 'invoice_payment' })],
      passthrough: [],
      invoice_transaction_links: [{ invoice_id: 'inv-1', transaction_id: 'tx-1', allocated_amount: 1000 }],
    })
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    expect(res).toMatchObject({ ok: true, releasedInvoiceIds: ['inv-1'] })
    expect(db.rows.invoice_transaction_links).toEqual([])
  })

  it('releases the pair of a moved pass-through', async () => {
    const db = fakeDb({
      transactions: [],
      passthrough: [
        { id: 'pt-1', pair_id: 'pt-9', status: 'balanced' },
        { id: 'pt-9', pair_id: 'pt-1', status: 'balanced' },
      ],
    })
    const res = await moveRow(db.client, sourceRowOf('passthrough', db.rows.passthrough[0]), 'transactions', txPayload)

    expect(res.ok).toBe(true)
    expect(db.rows.passthrough.find(p => p.id === 'pt-9')).toMatchObject({ pair_id: null, status: 'unpaired' })
    expect(db.rows.passthrough.find(p => p.id === 'pt-1').deleted_at).toBeTruthy()
  })

  it('puts everything back when the soft delete is refused', async () => {
    const db = fakeDb({
      transactions: [],
      passthrough: [
        { id: 'pt-1', import_hash: 'h-2', pair_id: 'pt-9', status: 'balanced' },
        { id: 'pt-9', pair_id: 'pt-1', status: 'balanced' },
      ],
    })
    db.fail('rpc', 'rpc', 'period 2026-10 is closed')
    const res = await moveRow(db.client, sourceRowOf('passthrough', db.rows.passthrough[0]), 'transactions', txPayload)

    expect(res).toMatchObject({ ok: false, message: expect.stringContaining('ništa nije promenjeno') })
    expect(db.rows.passthrough.filter(p => p.id !== 'pt-1' && p.id !== 'pt-9')).toEqual([])
    // the insert taken back
    expect(db.rows.transactions).toEqual([])
    const source = db.rows.passthrough.find(p => p.id === 'pt-1')
    expect(source).toMatchObject({ import_hash: 'h-2' })
    expect(source.deleted_at).toBeFalsy()
    expect(db.rows.passthrough.find(p => p.id === 'pt-9')).toMatchObject({ pair_id: 'pt-1', status: 'balanced' })
  })

  it('keeps the wording the dialog used when the soft delete is refused', async () => {
    const db = fakeDb({ transactions: [directRow()], passthrough: [], invoice_transaction_links: [] })
    db.fail('rpc', 'rpc', 'period 2026-10 is closed')
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    expect(res).toEqual({
      ok: false,
      message: 'Originalna transakcija nije mogla da se ukloni (period 2026-10 is closed). '
        + 'Prolazna stavka je povučena — ništa nije promenjeno.',
      releasedInvoiceIds: [],
    })
    expect(db.rows.transactions[0]).toMatchObject({ import_hash: 'h-1' })
  })

  it('puts the released invoices back when the soft delete is refused', async () => {
    const link = { id: 'l-1', invoice_id: 'inv-1', transaction_id: 'tx-1', allocated_amount: 1000 }
    const db = fakeDb({ transactions: [directRow()], passthrough: [], invoice_transaction_links: [link] })
    db.fail('rpc', 'rpc', 'refused')
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    expect(res).toMatchObject({ ok: false, releasedInvoiceIds: [] })
    expect(db.rows.invoice_transaction_links).toEqual([link])
    expect(db.rows.passthrough).toEqual([])
  })

  it('names the released invoices on a failure when their links could not be written back', async () => {
    const link = { id: 'l-1', invoice_id: 'inv-1', transaction_id: 'tx-1', allocated_amount: 1000 }
    const db = fakeDb({ transactions: [directRow()], passthrough: [], invoice_transaction_links: [link] })
    db.fail('rpc', 'rpc', 'refused')
    db.fail('invoice_transaction_links', 'insert', 'no insert')
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    // The new row is taken back, but the invoices lost their link: the caller
    // has to refresh their stored status.
    expect(res).toMatchObject({
      ok: false, releasedInvoiceIds: ['inv-1'],
      message: expect.stringContaining('Nije sve moglo da se vrati'),
    })
    expect(db.rows.invoice_transaction_links).toEqual([])
    expect(db.rows.passthrough).toEqual([])
  })

  it('says the new row has to be deleted by hand when it cannot be taken back', async () => {
    const db = fakeDb({ transactions: [directRow()], passthrough: [], invoice_transaction_links: [] })
    db.fail('rpc', 'rpc', 'refused')
    db.fail('passthrough', 'delete', 'no delete')
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    expect(res).toEqual({
      ok: false,
      message: 'Prolazna stavka je napravljena, ali originalna transakcija nije mogla da se ukloni (refused), '
        + 'a ni nova stavka nije mogla da se povuče (no delete). '
        + 'Iznos je sada evidentiran dva puta — prolaznu stavku passthrough-1 treba ručno obrisati.',
      releasedInvoiceIds: [],
    })
  })

  it('takes the new row back when the source cannot be released', async () => {
    const db = fakeDb({
      transactions: [directRow()], passthrough: [],
      invoice_transaction_links: [{ invoice_id: 'inv-1', transaction_id: 'tx-1' }],
    })
    db.fail('invoice_transaction_links', 'delete', 'an advance holds this link')
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    expect(res).toMatchObject({ ok: false, message: expect.stringContaining('an advance holds this link') })
    expect(res).toMatchObject({ message: expect.stringContaining('ništa nije promenjeno') })
    expect(db.rows.passthrough).toEqual([])
    expect(db.rows.transactions[0]).toMatchObject({ import_hash: 'h-1' })
    expect(db.rows.transactions[0].deleted_at).toBeFalsy()
    expect(db.writes.some(w => w.op === 'rpc')).toBe(false)
  })

  it('a refused first write passes the database sentence through and changes nothing', async () => {
    const db = fakeDb({ transactions: [directRow()], passthrough: [], invoice_transaction_links: [] })
    db.fail('passthrough', 'insert', 'Period 2026-10 is locked for this company.')
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    expect(res).toEqual({
      ok: false, message: 'Period 2026-10 is locked for this company. Ništa nije promenjeno.', releasedInvoiceIds: [],
    })
    expect(db.writes.filter(w => w.op !== 'insert')).toEqual([])
  })
})

// A payment that settled an indexed invoice holds a currency difference booked
// with it (index_difference_of_tx). Moving or retyping it would leave that
// difference behind; the invoice is detached first.
const HELD_BY_INDEXED = 'Ovo plaćanje zatvara fakturu vezanu za valutu — prvo odvojite fakturu, pa ga premestite.'
const differenceOf = (txId: string, over: Record<string, unknown> = {}) => ({
  id: `diff-of-${txId}`, type: 'direct', amount: 100, currency: 'RSD',
  index_difference_of_tx: txId, index_difference_of_invoice: 'inv-ix', deleted_at: null, ...over,
})

describe('a payment holding an indexed difference', () => {
  it('releaseSource refuses it before anything is let go of', async () => {
    const db = fakeDb({
      transactions: [directRow({ type: 'invoice_payment' }), differenceOf('tx-1')],
      invoice_transaction_links: [{ invoice_id: 'inv-ix', transaction_id: 'tx-1', allocated_amount: 1000 }],
    })
    const res = await releaseSource(db.client, sourceRowOf('transactions', directRow()), { releaseLinks: true })

    expect(res).toEqual({ ok: false, message: HELD_BY_INDEXED, released: { hashCleared: false, links: [], partner: null } })
    expect(db.writes).toEqual([])
    expect(db.rows.invoice_transaction_links).toHaveLength(1)
  })

  it('a difference already deleted holds nothing', async () => {
    const db = fakeDb({
      transactions: [directRow({ type: 'invoice_payment' }), differenceOf('tx-1', { deleted_at: '2026-12-01T00:00:00Z' })],
      invoice_transaction_links: [],
    })
    const res = await releaseSource(db.client, sourceRowOf('transactions', directRow()), { releaseLinks: true })
    expect(res.ok).toBe(true)
  })

  it('moveRow says so, and takes back the row it wrote', async () => {
    const db = fakeDb({
      transactions: [directRow({ type: 'invoice_payment' }), differenceOf('tx-1')],
      passthrough: [],
      invoice_transaction_links: [{ invoice_id: 'inv-ix', transaction_id: 'tx-1', allocated_amount: 1000 }],
    })
    const res = await moveRow(db.client, sourceRowOf('transactions', directRow()), 'passthrough', ptPayload)

    expect(res).toMatchObject({ ok: false, message: expect.stringContaining(HELD_BY_INDEXED) })
    expect(db.rows.passthrough).toEqual([])
    expect(db.rows.transactions[0].deleted_at).toBeFalsy()
    expect(db.rows.invoice_transaction_links).toHaveLength(1)
  })
})

describe('releaseSource and restoreSource', () => {
  it('a source with no fingerprint, no links and no pair writes nothing', async () => {
    const db = fakeDb({ transactions: [{ id: 'tx-1' }], invoice_transaction_links: [] })
    const src = sourceRowOf('transactions', { id: 'tx-1' })
    const res = await releaseSource(db.client, src, { releaseLinks: true })

    expect(res).toEqual({ ok: true, released: { hashCleared: false, links: [], partner: null } })
    expect(db.writes.filter(w => w.op !== 'delete')).toEqual([])
  })

  it('leaves the fingerprint alone when asked to keep it', async () => {
    const db = fakeDb({ transactions: [directRow()], invoice_transaction_links: [] })
    const src = sourceRowOf('transactions', directRow())
    const res = await releaseSource(db.client, src, { releaseLinks: true, clearHash: false })

    expect(res).toMatchObject({ ok: true, released: { hashCleared: false } })
    expect(db.rows.transactions[0]).toMatchObject({ import_hash: 'h-1' })

    const back = await restoreSource(db.client, src, res.released)
    expect(back).toEqual({ ok: true })
    expect(db.writes.filter(w => w.table === 'transactions')).toEqual([])
  })

  it('a fingerprint that matched no row is an error, not a success', async () => {
    const db = fakeDb({ transactions: [] })
    const res = await releaseSource(db.client, sourceRowOf('transactions', directRow()), { releaseLinks: true })

    expect(res.ok).toBe(false)
    expect(res.released).toEqual({ hashCleared: false, links: [], partner: null })
  })

  it('a pass-through never releases invoice links', async () => {
    const db = fakeDb({ passthrough: [{ id: 'pt-1' }], invoice_transaction_links: [{ invoice_id: 'inv-1', transaction_id: 'pt-1' }] })
    const res = await releaseSource(db.client, sourceRowOf('passthrough', { id: 'pt-1' }), { releaseLinks: true })

    expect(res.ok).toBe(true)
    expect(db.rows.invoice_transaction_links).toHaveLength(1)
  })

  it('a partner that no longer exists is skipped', async () => {
    const db = fakeDb({ passthrough: [{ id: 'pt-1', pair_id: 'pt-9' }] })
    const res = await releaseSource(db.client, sourceRowOf('passthrough', db.rows.passthrough[0]), { releaseLinks: false })

    expect(res).toEqual({ ok: true, released: { hashCleared: false, links: [], partner: null } })
    expect(db.writes).toEqual([])
  })

  it('a partner already paired with another entry is left as it is', async () => {
    const db = fakeDb({
      passthrough: [
        { id: 'pt-1', pair_id: 'pt-9' },
        { id: 'pt-9', pair_id: 'pt-5', status: 'balanced' },
      ],
    })
    const res = await releaseSource(db.client, sourceRowOf('passthrough', db.rows.passthrough[0]), { releaseLinks: false })

    expect(res).toMatchObject({ ok: true, released: { partner: null } })
    expect(db.rows.passthrough.find(p => p.id === 'pt-9')).toMatchObject({ pair_id: 'pt-5', status: 'balanced' })
  })

  it('a refused partner write hands back what was already released, for the caller to restore', async () => {
    const db = fakeDb({
      passthrough: [
        { id: 'pt-1', import_hash: 'h-2', pair_id: 'pt-9' },
        { id: 'pt-9', pair_id: 'pt-1', status: 'balanced' },
      ],
    })
    db.fail('passthrough', 'update', 'refused', r => r.id === 'pt-9')
    const src = sourceRowOf('passthrough', db.rows.passthrough[0])
    const res = await releaseSource(db.client, src, { releaseLinks: false })

    expect(res).toMatchObject({
      ok: false, message: expect.stringContaining('refused'), released: { hashCleared: true, partner: null },
    })

    expect(await restoreSource(db.client, src, res.released)).toEqual({ ok: true })
    expect(db.rows.passthrough.find(p => p.id === 'pt-1')).toMatchObject({ import_hash: 'h-2' })
  })

  it('restores in reverse order: the pair, then the links, then the fingerprint', async () => {
    const db = fakeDb({
      passthrough: [
        { id: 'pt-1', import_hash: 'h-2', pair_id: 'pt-9' },
        { id: 'pt-9', pair_id: 'pt-1', status: 'balanced' },
      ],
    })
    const src = sourceRowOf('passthrough', db.rows.passthrough[0])
    const res = await releaseSource(db.client, src, { releaseLinks: false })
    expect(res.ok).toBe(true)
    db.writes.length = 0

    expect(await restoreSource(db.client, src, res.released)).toEqual({ ok: true })
    expect(db.writes.map(w => w.filters)).toEqual([[['id', 'eq', 'pt-9']], [['id', 'eq', 'pt-1']]])
  })

  it('says what it could not put back', async () => {
    const db = fakeDb({ transactions: [directRow()], invoice_transaction_links: [] })
    const src = sourceRowOf('transactions', directRow())
    const res = await releaseSource(db.client, src, { releaseLinks: true })
    db.fail('transactions', 'update', 'no write')

    const back = await restoreSource(db.client, src, res.released)
    expect(back).toEqual({ ok: false, message: expect.stringContaining('no write') })
  })
})
