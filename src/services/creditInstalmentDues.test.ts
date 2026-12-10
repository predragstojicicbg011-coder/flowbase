import { PostgrestClient } from '@supabase/postgrest-js'
import { fakeDb } from './fakeDb.testkit'
import { allocatePayment, creditNote } from './creditClassification'
import {
  bookedLegsReader, bookedOn, holdsMoney, instalmentDues, legKind, noteNamesInstalment, readBookedLegs,
  splitAsBefore, splitAsBeforeNote, type BookedLeg,
} from './creditInstalmentDues'

// Ported from Mintflow (37aca16, 4818e0f). FlowBase tells a principal row from
// an interest row by its note's label (`Glavnica` / `Kamata`, or the older
// `Principal` / `Interest`), not by its heading: the headings are the owner's
// system categories, may be the same for both, and may have changed since.
// Every name and figure is invented.

// An instalment of 3.620,45 principal and 187,30 interest.
const P = 3620.45
const I = 187.3
const INST = { id: 'inst-1', installment_no: 1, principal_amount: P, interest_amount: I, paid_amount: 0 }

const leg = (kind: 'principal' | 'interest', amount: number, over: Partial<BookedLeg> = {}): BookedLeg => ({
  amount,
  note: creditNote(kind, 'Linija Primer', 1, amount, null, 'RSD'),
  credit_installment_id: 'inst-1',
  ...over,
})

describe('legKind, the label the note starts with', () => {
  it('reads Glavnica and Principal as principal, Kamata and Interest as interest', () => {
    expect(legKind('Glavnica — Linija Primer #1 (1,00 RSD)')).toBe('principal')
    expect(legKind('Principal — Linija Primer #1 (€1.00) | bank line: tekst')).toBe('principal')
    expect(legKind('Kamata — Linija Primer #1 (1,00 RSD) | stavka izvoda: tekst')).toBe('interest')
    expect(legKind('Interest — Linija Primer #1 (€1.00)')).toBe('interest')
  })

  it('reads nothing else, nor a label quoted in the bank wording', () => {
    expect(legKind('Tekst banke — Glavnica — Linija Primer #1')).toBeNull()
    expect(legKind('Glavnica Linija Primer #1')).toBeNull()
    expect(legKind(null)).toBeNull()
  })
})

describe('noteNamesInstalment, the note of an instalment row', () => {
  it('needs the label, the credit name and #n followed by a space, a bar or the end', () => {
    expect(noteNamesInstalment('Kamata — Linija Primer #1 (1,00 RSD)', 'Linija Primer', 1)).toBe(true)
    expect(noteNamesInstalment('Kamata — Linija Primer #1|x', 'Linija Primer', 1)).toBe(true)
    expect(noteNamesInstalment('Kamata — Linija Primer #1', 'Linija Primer', 1)).toBe(true)
    expect(noteNamesInstalment('Kamata — Linija Primer #10 (1,00 RSD)', 'Linija Primer', 1)).toBe(false)
    expect(noteNamesInstalment('Kamata — Druga Linija #1 (1,00 RSD)', 'Linija Primer', 1)).toBe(false)
  })

  it('accepts every shape FlowBase wrote: both labels and both separators', () => {
    expect(noteNamesInstalment('Glavnica — Linija Primer #1 (1,00 RSD) | stavka izvoda: tekst', 'Linija Primer', 1)).toBe(true)
    expect(noteNamesInstalment('Principal — Linija Primer #1 (€1.00) | bank line: tekst', 'Linija Primer', 1)).toBe(true)
    expect(noteNamesInstalment('Interest — Linija Primer #1 (€1.00)', 'Linija Primer', 1)).toBe(true)
  })

  it('reads only the note before the bank wording', () => {
    expect(noteNamesInstalment('Kamata — Linija Primer #10 (1,00 RSD) | stavka izvoda: Linija Primer #1 ', 'Linija Primer', 1)).toBe(false)
    expect(noteNamesInstalment('Kamata — Linija Primer #10 (1,00 RSD) | bank line: Linija Primer #1 ', 'Linija Primer', 1)).toBe(false)
  })

  it('reads a no-break space after #n as Postgres does: not a space', () => {
    expect(noteNamesInstalment('Kamata — Linija Primer #1 (1,00 RSD)', 'Linija Primer', 1)).toBe(false)
  })

  it('takes the name as it is written, not as a pattern', () => {
    expect(noteNamesInstalment('Kamata — Linija (A) #1 (1,00 RSD)', 'Linija (A)', 1)).toBe(true)
    expect(noteNamesInstalment('Kamata — Linija xAx #1 (1,00 RSD)', 'Linija .A.', 1)).toBe(false)
  })

  it('names nothing without a number, a name or a note', () => {
    expect(noteNamesInstalment('Glavnica — Linija Primer (1,00 RSD)', 'Linija Primer', null)).toBe(false)
    expect(noteNamesInstalment('Glavnica — Linija Primer #1', '', 1)).toBe(false)
    expect(noteNamesInstalment(null, 'Linija Primer', 1)).toBe(false)
  })
})

describe('bookedOn', () => {
  it('counts linked legs and unlinked legs whose note names it, and never a leg linked elsewhere', () => {
    const legs = [
      leg('interest', I),
      leg('principal', 100, { credit_installment_id: null }),
      leg('principal', 50, { credit_installment_id: 'inst-10', note: creditNote('principal', 'Linija Primer', 1, 50, null, 'RSD') }),
      leg('principal', 25, { credit_installment_id: null, note: creditNote('principal', 'Linija Primer', 10, 25, null, 'RSD') }),
      // Linked here, but with no label: neither part.
      leg('principal', 999, { note: 'Tekst banke' }),
    ]
    expect(bookedOn(INST, legs, 'Linija Primer')).toEqual({ principal: 100, interest: I })
  })

  it('adds a numeric that arrives as a string as a number', () => {
    expect(bookedOn(INST, [leg('interest', 0, { amount: '187.30' })], 'Linija Primer')).toEqual({ principal: 0, interest: I })
  })

  it('with no name, counts linked legs only', () => {
    expect(bookedOn(INST, [leg('interest', I), leg('principal', 100, { credit_installment_id: null })], null))
      .toEqual({ principal: 0, interest: I })
  })
})

describe('instalmentDues', () => {
  it('after the interest line, all of the principal is due and no interest', () => {
    const dues = instalmentDues({ ...INST, paid_amount: I }, [leg('interest', I)], 'Linija Primer')
    expect(dues).toEqual({ principal: P, interest: 0, from: 'legs' })
    // ... so the principal line matches principal exactly.
    expect(allocatePayment(P, dues.principal, dues.interest)).toEqual({ principal: P, interest: 0 })
  })

  it('after the principal line, all of the interest is due and no principal', () => {
    expect(instalmentDues({ ...INST, paid_amount: P }, [leg('principal', P)], 'Linija Primer'))
      .toEqual({ principal: 0, interest: I, from: 'legs' })
  })

  it('nothing paid and no legs: everything is due, read from the legs', () => {
    expect(instalmentDues(INST, [], 'Linija Primer')).toEqual({ principal: P, interest: I, from: 'legs' })
  })

  it('a para of rounding between the legs and paid_amount is agreement', () => {
    expect(instalmentDues({ ...INST, paid_amount: 187.31 }, [leg('interest', I)], 'Linija Primer').from).toBe('legs')
  })

  it('legs that disagree with paid_amount leave the principal-first reading', () => {
    const dues = instalmentDues({ ...INST, paid_amount: I }, [], 'Linija Primer')
    // The arithmetic as it always was, unrounded: allocatePayment rounds.
    expect(dues).toMatchObject({ interest: I, from: 'paid_amount' })
    expect(dues.principal).toBeCloseTo(3433.15, 9)
  })

  it('legs that could not be read leave the principal-first reading', () => {
    const dues = instalmentDues({ ...INST, paid_amount: I }, null, 'Linija Primer')
    expect(dues).toMatchObject({ interest: I, from: 'paid_amount' })
    expect(dues.principal).toBeCloseTo(3433.15, 9)
  })

  it('an instalment read as paid with no paid_amount and full legs is read as paid_amount says', () => {
    expect(instalmentDues(INST, [leg('principal', P), leg('interest', I)], 'Linija Primer').from).toBe('paid_amount')
  })

  it('a leg over its part is floored at nothing due', () => {
    expect(instalmentDues({ ...INST, paid_amount: 200 }, [leg('interest', 200)], 'Linija Primer'))
      .toEqual({ principal: P, interest: 0, from: 'legs' })
  })
})

describe('readBookedLegs', () => {
  const row = (id: string, l: BookedLeg, over: Record<string, unknown> = {}) =>
    ({ id, type: 'credit_payment', pl_impact: true, deleted_at: null, ...l, ...over })
  const db = () => fakeDb({
    transactions: [
      row('a', leg('interest', I)),
      row('b', leg('principal', 10, { credit_installment_id: null })),
      row('c', leg('principal', 20, { credit_installment_id: null, note: 'Glavnica — Druga #1' })),
      row('d', leg('interest', 30), { deleted_at: '2026-11-01' }),
      row('e', leg('interest', 40), { pl_impact: false }),
      row('f', leg('interest', 50), { type: 'expense' }),
    ],
  })

  it('reads the live legs linked to the instalments or naming the credit, in one read', async () => {
    const d = db()
    let reads = 0
    const client = { from: (t: string) => { reads += 1; return d.client.from(t) } }
    const legs = await readBookedLegs(client, 'Linija Primer', ['inst-1', 'inst-2'])
    expect(reads).toBe(1)
    expect(legs!.map(l => l.amount).sort()).toEqual([10, I])
  })

  it('a name with a comma, brackets or a quote does not end the filter early', async () => {
    const name = 'Linija "A", (2026)'
    const d = fakeDb({
      transactions: [row('a', leg('interest', I, { credit_installment_id: null, note: creditNote('interest', name, 1, I, null, 'RSD') }))],
    })
    const legs = await readBookedLegs(d.client, name, ['inst-1'])
    expect(legs!.map(l => l.amount)).toEqual([I])
  })

  it('reads nothing for no instalment', async () => {
    let reads = 0
    const client = { from: () => { reads += 1; return null } }
    expect(await readBookedLegs(client, 'Linija Primer', [])).toEqual([])
    expect(reads).toBe(0)
  })

  it('answers null when the read fails or throws', async () => {
    const refused = {
      from: () => {
        const b: any = {}
        for (const m of ['select', 'eq', 'is', 'in', 'or', 'range']) b[m] = () => b
        b.then = (ok: any) => Promise.resolve({ data: null, error: { message: 'veza je prekinuta' } }).then(ok)
        return b
      },
    }
    expect(await readBookedLegs(refused, 'Linija Primer', ['inst-1'])).toBeNull()
    const throws = { from: () => { throw new Error('nema mreže') } }
    expect(await readBookedLegs(throws, 'Linija Primer', ['inst-1'])).toBeNull()
  })

  it('answers null when a full page comes back, as it may not be all of them', async () => {
    const many = Array.from({ length: 1000 }, (_, n) => row(`l-${n}`, leg('interest', 1)))
    expect(await readBookedLegs(fakeDb({ transactions: many }).client, 'Linija Primer', ['inst-1'])).toBeNull()
  })
})

describe('saying the old split was used', () => {
  it('says it only for the fallback, on an instalment that held money, when this payment paid on it', () => {
    const legs = { principal: P, interest: 0, from: 'legs' as const }
    const before = { principal: 3433.15, interest: I, from: 'paid_amount' as const }
    expect(splitAsBefore(before, I, P)).toBe(true)
    expect(splitAsBefore(before, '187.30', P)).toBe(true)
    expect(splitAsBefore(legs, I, P)).toBe(false)
    expect(splitAsBefore(before, 0, P)).toBe(false)
    expect(splitAsBefore(before, 0.01, P)).toBe(false)
    expect(splitAsBefore(before, I, 0)).toBe(false)
  })

  it('names where, the instalment, and what to check', () => {
    expect(splitAsBeforeNote('Stavka 1, Linija Primer', 4)).toBe(
      'Stavka 1, Linija Primer, rata #4: ono što je na njoj već plaćeno nije moglo da se pročita posebno '
      + 'za glavnicu i kamatu, pa je ovo plaćanje podeljeno kao ranije (prvo glavnica). '
      + 'Proverite njene redove glavnice i kamate.')
  })

  it('holds money above a para only', () => {
    expect([holdsMoney(0), holdsMoney(null), holdsMoney(0.01), holdsMoney(0.02), holdsMoney('5')]).toEqual([false, false, false, true, true])
  })
})

describe('bookedLegsReader', () => {
  const counting = () => {
    const d = fakeDb({ transactions: [{ id: 'a', type: 'credit_payment', pl_impact: true, deleted_at: null, ...leg('interest', I) }] })
    const calls = { reads: 0 }
    const client = { from: (t: string) => { calls.reads += 1; return d.client.from(t) } }
    return { client, calls }
  }

  it('reads nothing for an instalment that holds nothing', async () => {
    const { client, calls } = counting()
    const legsFor = bookedLegsReader(client, 'Linija Primer')
    expect(await legsFor(0, ['inst-1'])).toEqual([])
    expect(await legsFor(0.01, ['inst-1'])).toEqual([])
    expect(calls.reads).toBe(0)
  })

  it('reads once, however many instalments hold money', async () => {
    const { client, calls } = counting()
    const legsFor = bookedLegsReader(client, 'Linija Primer')
    const first = await legsFor(I, ['inst-1', 'inst-2'])
    const second = await legsFor(I, ['inst-2'])
    expect(calls.reads).toBe(1)
    expect(second).toBe(first)
    expect(first!.map(l => l.amount)).toEqual([I])
  })
})

// ── The request as it is really sent ────────────────────────────────────────
//
// The fakes model PostgREST's grammar but never see the URL. This builds the
// read through the real PostgrestClient with a fetch that only records, so
// the quoting, the `*` wildcards and the encoding of `#` are pinned as sent.
describe('readBookedLegs, through the real PostgrestClient', () => {
  const recordingClient = () => {
    const urls: string[] = []
    const recording = async (url: any) => {
      urls.push(String(url))
      return {
        ok: true, status: 200, statusText: 'OK',
        headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) },
        text: async () => '[]',
        json: async () => [],
      } as any
    }
    return { urls, client: new PostgrestClient('http://example.test/rest/v1', { fetch: recording as any }) }
  }
  const ids = ['0b9c6a1e-0000-4000-8000-000000000001', '0b9c6a1e-0000-4000-8000-000000000002']

  it('sends one quoted like beside the instalment ids, with # encoded', async () => {
    const { urls, client } = recordingClient()
    const legs = await readBookedLegs(client, 'Kredit 100k — Sep 2025 (A, B) #3', ids)

    expect(legs).toEqual([])
    expect(urls).toHaveLength(1)
    const sent = new URL(urls[0])
    expect(sent.pathname).toBe('/rest/v1/transactions')
    expect(sent.searchParams.get('or'))
      .toBe(`(credit_installment_id.in.(${ids.join(',')}),note.like."*Kredit 100k — Sep 2025 (A, B) #3*")`)
    expect(sent.searchParams.get('select')).toBe('amount,note,credit_installment_id')
    expect(sent.searchParams.get('type')).toBe('eq.credit_payment')
    expect(sent.searchParams.get('pl_impact')).toBe('eq.true')
    expect(sent.searchParams.get('deleted_at')).toBe('is.null')
    expect([sent.searchParams.get('offset'), sent.searchParams.get('limit')]).toEqual(['0', '1000'])
    // `#` is sent encoded: unencoded it would start the URL's fragment and cut the filter off.
    expect(urls[0]).toContain('%23')
    expect(urls[0]).not.toContain('#')
  })

  it('makes every character special in a quoted value or a pattern a wildcard', async () => {
    const { urls, client } = recordingClient()
    await readBookedLegs(client, 'Kredit 5% _x_ "q" \\ *', ids)
    expect(new URL(urls[0]).searchParams.get('or'))
      .toBe(`(credit_installment_id.in.(${ids.join(',')}),note.like."*Kredit 5* *x* *q* * **")`)
  })

  it('sends the ids alone when the credit has no name to match', async () => {
    const { urls, client } = recordingClient()
    await readBookedLegs(client, null, ids)
    expect(new URL(urls[0]).searchParams.get('or')).toBe(`(credit_installment_id.in.(${ids.join(',')}))`)
  })
})
