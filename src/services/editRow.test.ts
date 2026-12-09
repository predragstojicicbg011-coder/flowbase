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
