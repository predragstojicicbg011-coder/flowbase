import fs from 'fs'
import path from 'path'
import {
  stateRefusal, DECLINED_REFUSAL, IGNORED_REFUSAL,
} from '../../supabase/functions/sef-fetch-invoice/stateRefusal'

// `sef-fetch-invoice` never fetches the document of a declined or an ignored
// row (ruling R3): fetching a New purchase invoice marks it Seen on SEF, and an
// ignored invoice must affect nothing. The helper is imported as it is; its
// place in index.ts (after the stored copy is served, before the one SEF call)
// is pinned on the source text, since index.ts starts a server on import.

const SRC = fs.readFileSync(path.join(__dirname, '../../supabase/functions/sef-fetch-invoice/index.ts'), 'utf8')

describe('stateRefusal', () => {
  it('refuses a declined row with the sentence it always had', () => {
    expect(stateRefusal('dismissed')).toEqual({ error: DECLINED_REFUSAL, status: 409 })
    expect(DECLINED_REFUSAL).toBe('That invoice was declined. Put it back in the queue first if you mean to book it.')
  })

  it('refuses an ignored row the same way, in Serbian', () => {
    expect(stateRefusal('ignored')).toEqual({ error: IGNORED_REFUSAL, status: 409 })
    expect(IGNORED_REFUSAL).toBe(
      'Ova faktura je zanemarena jer joj je promet pre početka knjiga. Ako želite da je proknjižite, prvo kliknite „Vrati“ u kartici „Zanemarene“. Ništa nije preuzeto sa SEF-a.')
  })

  it('lets every other state through', () => {
    for (const s of ['pending', 'imported', 'linked', null, undefined, '']) expect(stateRefusal(s as any)).toBeNull()
  })
})

describe('sef-fetch-invoice index.ts', () => {
  it('imports the helper with its Deno extension', () => {
    expect(SRC).toContain("import { stateRefusal } from './stateRefusal.ts'")
  })

  it('asks it before the first SEF call of a first open, after the stored copy is served', () => {
    const served = SRC.indexOf('already_had_it: true')
    const refused = SRC.indexOf('const refused = stateRefusal(row.state)')
    const answered = SRC.indexOf('if (refused) return json({ error: refused.error }, refused.status)')
    const firstOpen = SRC.indexOf('const doc = await fetchDocument(supabase, row.sef_invoice_id)', served)
    expect(served).toBeGreaterThan(0)
    expect(refused).toBeGreaterThan(served)
    expect(answered).toBeGreaterThan(refused)
    expect(firstOpen).toBeGreaterThan(answered)
  })

  it('keeps no second, inline copy of the declined check', () => {
    expect(SRC).not.toMatch(/row\.state === 'dismissed'/)
    expect(SRC.split('stateRefusal(').length - 1).toBe(1)
  })
})
