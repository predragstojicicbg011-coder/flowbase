import {
  PRE_BOOKS_PICK_TEXT, bookPreBooksPicks, filterPreBooks, isPreBooksPickId, preBooksAsInvoice, preBooksKey, preBooksListKey,
  preBooksNumbers, preBooksPickId,
  type PreBooksPick,
} from './preBooksPick'
import type { PreBooksCandidate } from './preBooks'

// Invented numbers and figures only.

const cand = (over: Partial<PreBooksCandidate> = {}): PreBooksCandidate => ({
  source: 'archive', companyId: 'co', sourceId: 'ar-1', documentNumber: 'UF-77/2026', documentType: 'Invoice',
  isCredit: false, issueDate: '2026-10-14', amount: 1200, currency: 'RSD', sefStatus: 'Approved', hasProposal: false,
  ...over,
})
const pick = (rowId: string, c: PreBooksCandidate): PreBooksPick => ({ rowId, rowLabel: `Stavka ${rowId}`, candidate: c, partnerId: 'p1' })
const booker = async (amount: number) => ({ exchange_rate: 1, eur_rate: 117.2, amount_rsd: amount, amount_eur: Math.round(amount / 117.2 * 100) / 100 })

function client(answers: Record<string, { data: any; error: any }> = {}) {
  const calls: any[] = []
  return {
    calls,
    rpc: async (fn: string, args?: any) => {
      calls.push({ fn, args })
      return answers[args?.p_source_id] || { data: `inv-${args?.p_source_id}`, error: null }
    },
  }
}

describe('keys and pick ids', () => {
  it('one key per SEF row, one list per company, partner and direction', () => {
    expect(preBooksKey(cand())).toBe('archive:ar-1')
    expect(preBooksKey(cand({ source: 'ignored', sourceId: 'in-2' }))).toBe('ignored:in-2')
    expect(preBooksListKey('co', 'p1', true)).toBe('co|p1|purchase')
    expect(preBooksListKey('co', 'p1', false)).toBe('co|p1|sales')
  })

  it('a pick id is never an invoice id', () => {
    expect(preBooksPickId(cand())).toBe('prebooks:archive:ar-1')
    expect(isPreBooksPickId(preBooksPickId(cand()))).toBe(true)
    expect(isPreBooksPickId('9b1c2d3e-0000-4000-8000-000000000001')).toBe(false)
    expect(isPreBooksPickId('pending-row_1')).toBe(false)
    expect(isPreBooksPickId('')).toBe(false)
    expect(isPreBooksPickId(null)).toBe(false)
  })
})

describe('the sentences', () => {
  it('are pinned word for word', () => {
    expect(PRE_BOOKS_PICK_TEXT.label('2026-11-01')).toBe('pre 01.11.2026')
    expect(PRE_BOOKS_PICK_TEXT.groupTitle('2026-11-01')).toBe('Fakture sa SEF-a iz perioda pre 01.11.2026 — zatvaranjem se dodaju u početno stanje')
    expect(PRE_BOOKS_PICK_TEXT.source(cand())).toBe('iz arhive')
    expect(PRE_BOOKS_PICK_TEXT.source(cand({ source: 'ignored' }))).toBe('zanemarena u sandučetu')
    expect(PRE_BOOKS_PICK_TEXT.proposal(cand(), '2026-11-01')).toBe('Faktura UF-77/2026 iz perioda pre 01.11.2026 — zatvaranjem se dodaje u početno stanje.')
    expect(PRE_BOOKS_PICK_TEXT.proposal(cand({ documentNumber: null }), '2026-11-01')).toBe('Faktura bez broja iz perioda pre 01.11.2026 — zatvaranjem se dodaje u početno stanje.')
    expect(PRE_BOOKS_PICK_TEXT.loadFailed('veza je prekinuta')).toBe('Fakture sa SEF-a iz perioda pre početka knjiga nisu pročitane: veza je prekinuta')
    expect(PRE_BOOKS_PICK_TEXT.notOffered(cand(), '2026-11-01')).toBe('Faktura UF-77/2026 iz perioda pre 01.11.2026 nije među fakturama partnera i smera ove stavke. Izaberite je ponovo ili izaberite drugu. Ništa nije sačuvano.')
    expect(PRE_BOOKS_PICK_TEXT.bookFailed(cand(), '2026-11-01', 'Odbijeno.')).toBe('Faktura UF-77/2026 iz perioda pre 01.11.2026 nije dodata u početno stanje: Odbijeno. Nijedno plaćanje nije sačuvano.')
    expect(PRE_BOOKS_PICK_TEXT.bookFailed(cand(), '2026-11-01', 'odbijeno')).toBe('Faktura UF-77/2026 iz perioda pre 01.11.2026 nije dodata u početno stanje: odbijeno. Nijedno plaćanje nije sačuvano.')
    expect(PRE_BOOKS_PICK_TEXT.bookFailed(cand(), '2026-11-01', '')).toBe('Faktura UF-77/2026 iz perioda pre 01.11.2026 nije dodata u početno stanje: razlog nije poznat. Nijedno plaćanje nije sačuvano.')
    expect(PRE_BOOKS_PICK_TEXT.alreadyBooked(['UF-1', 'UF-2'])).toBe('Već dodate u početno stanje kao otvorene fakture, ne dodaju se ponovo: UF-1, UF-2.')
    expect(PRE_BOOKS_PICK_TEXT.linkFailed(cand(), '2026-11-01', 'veza nije upisana')).toBe('Faktura UF-77/2026 iz perioda pre 01.11.2026 je dodata u početno stanje kao otvorena faktura, ali plaćanje nije povezano sa njom: veza nije upisana. Faktura se ne dodaje ponovo; povežite plaćanje sa njom kao sa svakom otvorenom fakturom.')
  })
})

describe('bookPreBooksPicks', () => {
  it('books each chosen one once, in order, and gives each row its new invoice', async () => {
    const c = client()
    const booked = new Map<string, string>()
    const a = cand(), b = cand({ source: 'ignored', sourceId: 'in-2', documentNumber: 'UF-80/2026', amount: 300 })
    const ids = await bookPreBooksPicks(c, [pick('r1', a), pick('r2', b)], booked, booker, '2026-11-01')
    expect(ids).toEqual({ r1: 'inv-ar-1', r2: 'inv-in-2' })
    expect(c.calls.map(x => [x.fn, x.args.p_source, x.args.p_source_id, x.args.p_company_id, x.args.p_partner_id]))
      .toEqual([['book_pre_books_invoice', 'archive', 'ar-1', 'co', 'p1'], ['book_pre_books_invoice', 'ignored', 'in-2', 'co', 'p1']])
    expect(Array.from(booked.entries())).toEqual([['archive:ar-1', 'inv-ar-1'], ['ignored:in-2', 'inv-in-2']])
  })

  it('two lines closing the same invoice book it once', async () => {
    const c = client()
    const ids = await bookPreBooksPicks(c, [pick('r1', cand()), pick('r2', cand())], new Map(), booker, '2026-11-01')
    expect(ids).toEqual({ r1: 'inv-ar-1', r2: 'inv-ar-1' })
    expect(c.calls).toHaveLength(1)
  })

  it('one booked in an earlier attempt is reused, never booked again', async () => {
    const c = client()
    const booked = new Map([['archive:ar-1', 'inv-earlier']])
    const ids = await bookPreBooksPicks(c, [pick('r1', cand())], booked, booker, '2026-11-01')
    expect(ids).toEqual({ r1: 'inv-earlier' })
    expect(c.calls).toHaveLength(0)
  })

  it('a refusal stops there, in the database’s words, and names what was booked before it', async () => {
    const c = client({ 'in-2': { data: null, error: { message: 'Period 2026-10 je zaključan za ovu firmu, a faktura je izdata 20.10.2026 — ništa nije promenjeno. Otključajte ga u Podešavanjima i pokušajte ponovo.' } } })
    const booked = new Map<string, string>()
    const third = cand({ sourceId: 'ar-3', documentNumber: 'UF-90/2026' })
    await expect(bookPreBooksPicks(c, [
      pick('r1', cand()), pick('r2', cand({ source: 'ignored', sourceId: 'in-2', documentNumber: 'UF-80/2026' })), pick('r3', third),
    ], booked, booker, '2026-11-01')).rejects.toThrow(
      'Stavka r2: Faktura UF-80/2026 iz perioda pre 01.11.2026 nije dodata u početno stanje: '
      + 'Period 2026-10 je zaključan za ovu firmu, a faktura je izdata 20.10.2026 — ništa nije promenjeno. Otključajte ga u Podešavanjima i pokušajte ponovo. '
      + 'Nijedno plaćanje nije sačuvano. Već dodate u početno stanje kao otvorene fakture, ne dodaju se ponovo: UF-77/2026.')
    // The first stays remembered, the third was never tried.
    expect(Array.from(booked.keys())).toEqual(['archive:ar-1'])
    expect(c.calls.map(x => x.args.p_source_id)).toEqual(['ar-1', 'in-2'])
  })

  it('a first refusal says nothing of earlier bookings', async () => {
    const c = client({ 'ar-1': { data: null, error: { message: 'Izabrani partner nema PIB ove fakture sa SEF-a. Ništa nije promenjeno.' } } })
    await expect(bookPreBooksPicks(c, [pick('r1', cand())], new Map(), booker, '2026-11-01')).rejects.toThrow(
      'Stavka r1: Faktura UF-77/2026 iz perioda pre 01.11.2026 nije dodata u početno stanje: Izabrani partner nema PIB ove fakture sa SEF-a. Ništa nije promenjeno. Nijedno plaćanje nije sačuvano.')
  })
})

describe('filterPreBooks', () => {
  const list = [cand(), cand({ sourceId: 'ar-2', documentNumber: 'UF-80/2026', amount: 13056 })]
  it('keeps the order and narrows by number or amount, never by anything of the regular list', () => {
    expect(filterPreBooks(list, '')).toBe(list)
    expect(filterPreBooks(list, 'uf-80').map(c => c.sourceId)).toEqual(['ar-2'])
    expect(filterPreBooks(list, '13056').map(c => c.sourceId)).toEqual(['ar-2'])
    expect(filterPreBooks(list, 'F-1')).toEqual([])
    expect(filterPreBooks(list, 'primer', 'Primer Dobavljač doo')).toBe(list)
  })
})

describe('fix round 1', () => {
  it('pins the two new sentences', () => {
    expect(PRE_BOOKS_PICK_TEXT.bookedBeforeFailure(['UF-77/2026'])).toBe('Već dodate u početno stanje kao otvorene fakture: UF-77/2026. Ponovnim čuvanjem ne dodaju se ponovo; plaćanje koje je proknjiženo, a nije povezano sa njima, povežite kao sa svakom otvorenom fakturom.')
    expect(PRE_BOOKS_PICK_TEXT.fxUnavailable(cand({ currency: 'EUR' }))).toBe('Faktura je u EUR, a kurs na dan fakture nije učitan, pa kursna razlika nije predložena: faktura posle čuvanja može ostati delimično plaćena.')
  })

  it('names each candidate once', () => {
    expect(preBooksNumbers([cand(), cand(), cand({ sourceId: 'ar-2', documentNumber: null })])).toEqual(['UF-77/2026', 'bez broja'])
  })

  it('previews a candidate as the open invoice it will be: its own date’s rates, nothing paid', () => {
    const inv = preBooksAsInvoice(cand({ amount: 100, currency: 'EUR' }), true,
      { exchange_rate: 117.2, eur_rate: 117.2, amount_rsd: 11720, amount_eur: 100 })
    expect(inv).toEqual({
      id: 'prebooks:archive:ar-1', type: 'expense', invoice_number: 'UF-77/2026', currency: 'EUR',
      amount: 100, amount_rsd: 11720, amount_eur: 100, exchange_rate: 117.2, eur_rate: 117.2,
      paid_amount: 0, adjustments: 0, advance_used: 0, advance_deducted: 0, remaining_rsd: 11720, project_id: null,
    })
    expect(preBooksAsInvoice(cand(), false, { exchange_rate: 1, eur_rate: 117.2, amount_rsd: 1200, amount_eur: 10.24 }).type).toBe('revenue')
  })
})
