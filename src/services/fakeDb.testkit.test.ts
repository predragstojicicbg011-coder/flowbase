import { fakeDb } from './fakeDb.testkit'

// The fake is what the service tests stand on, so what it was extended with
// is held here: a test that passes on a fake that does not do what it says
// proves nothing about the service.

describe('the rpc hook', () => {
  it('answers a registered rpc through its handler, and records the call as soft_delete_row is', async () => {
    const db = fakeDb({ transactions: [{ id: 't-1', deleted_at: null }] })
    db.rpc('remove_credit_payment', (args, rows) => {
      rows.transactions = rows.transactions.map(r => (r.id === args.p_row ? { ...r, deleted_at: 'now' } : r))
      return { data: { payment_id: args.p_row, removed_ids: [args.p_row] } }
    })
    const res = await db.client.rpc('remove_credit_payment', { p_row: 't-1' })
    expect(res).toEqual({ data: { payment_id: 't-1', removed_ids: ['t-1'] }, error: null })
    expect(db.rows.transactions[0].deleted_at).toBe('now')
    expect(db.writes).toEqual([
      { table: 'rpc', op: 'rpc', payload: { name: 'remove_credit_payment', p_row: 't-1' }, filters: [] },
    ])
  })

  it('passes a handler error back as the error, with no data', async () => {
    const db = fakeDb({})
    db.rpc('remove_credit_payment', () => ({ error: { code: 'P0002', message: 'not there' } }))
    expect(await db.client.rpc('remove_credit_payment', { p_row: 'x' }))
      .toEqual({ data: null, error: { code: 'P0002', message: 'not there' } })
  })

  it('still refuses an unregistered rpc by name, and records nothing', async () => {
    const db = fakeDb({})
    db.rpc('remove_credit_payment', () => ({ data: {} }))
    expect(await db.client.rpc('some_other_function', {}))
      .toEqual({ data: null, error: { message: 'fakeDb: no rpc some_other_function' } })
    expect(db.writes).toEqual([])
  })

  it('lets fail() refuse a registered rpc before its handler runs', async () => {
    const db = fakeDb({})
    let ran = false
    db.rpc('remove_credit_payment', () => { ran = true; return { data: {} } })
    db.fail('rpc', 'rpc', 'refused', r => r.name === 'remove_credit_payment')
    expect(await db.client.rpc('remove_credit_payment', { p_row: 'x' }))
      .toEqual({ data: null, error: { message: 'refused' } })
    expect(ran).toBe(false)
    expect(db.writes).toEqual([])
  })

  it('leaves soft_delete_row as it was, and will not have it replaced', async () => {
    const db = fakeDb({ transactions: [{ id: 't-1', deleted_at: null }] })
    expect(() => db.rpc('soft_delete_row', () => ({ data: false }))).toThrow(/soft_delete_row/)
    expect(await db.client.rpc('soft_delete_row', { p_table: 'transactions', p_id: 't-1' }))
      .toEqual({ data: true, error: null })
    expect(await db.client.rpc('soft_delete_row', { p_table: 'transactions', p_id: 't-1' }))
      .toEqual({ data: false, error: null })
    expect(db.writes.map(w => w.payload)).toEqual([
      { name: 'soft_delete_row', p_table: 'transactions', p_id: 't-1' },
      { name: 'soft_delete_row', p_table: 'transactions', p_id: 't-1' },
    ])
  })
})

describe('order, range, gte and or', () => {
  const seed = () => fakeDb({
    rows: [
      { id: 'b', d: '2027-02-01', paid_amount: 0 },
      { id: 'a', d: '2027-02-01', paid_amount: null },
      { id: 'c', d: '2027-01-01', paid_amount: '5.00' },
      { id: 'd', d: '2027-03-01', paid_amount: '0' },
    ],
  })

  it('sorts on each key in turn, and ranges after sorting', async () => {
    const { client } = seed()
    const all = await client.from('rows').select('*').order('d').order('id')
    expect(all.data.map((r: any) => r.id)).toEqual(['c', 'a', 'b', 'd'])
    const page = await client.from('rows').select('*').order('d').order('id').range(1, 2)
    expect(page.data.map((r: any) => r.id)).toEqual(['a', 'b'])
  })

  it('reads gte, and the one or() the schedule rewrite writes', async () => {
    const db = seed()
    const later = await db.client.from('rows').select('*').gte('d', '2027-02-01').order('id')
    expect(later.data.map((r: any) => r.id)).toEqual(['a', 'b', 'd'])
    await db.client.from('rows').delete().or('paid_amount.is.null,paid_amount.eq.0')
    expect(db.rows.rows.map(r => r.id)).toEqual(['c'])
  })

  it('refuses an order() option it does not honour rather than sort ascending anyway', () => {
    const { client } = seed()
    expect(() => client.from('rows').select('*').order('d', { ascending: false })).toThrow(/order\(/)
  })

  it('refuses an or() it cannot read rather than guess', () => {
    const { client } = seed()
    expect(() => client.from('rows').select('*').or('d.gt.2027-01-01')).toThrow(/or\(/)
  })
})
