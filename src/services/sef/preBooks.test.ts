import {
  loadPreBooksCandidates, bookPreBooks, matchPreBooks, isCreditNote, nbsBooker, PRE_BOOKS_TEXT,
  PreBooksCandidate, BookAtDate,
} from './preBooks'
import { RateUnavailableError } from '../bookAmounts'
import type { RecognitionRow } from '../statementRecognition'

// Closing a SEF invoice from before books start from a statement line: the
// candidates, the booking call with the statement's book figures, and the
// recognition by number and amount. Invented data only.

jest.mock('../bookAmounts', () => {
  const actual = jest.requireActual('../bookAmounts')
  return { ...actual, getBookRates: jest.fn() }
})
// eslint-disable-next-line import/first
import { getBookRates } from '../bookAmounts'
const mockedRates = getBookRates as jest.MockedFunction<typeof getBookRates>

function client(answer: { data?: any; error?: any } | Error) {
  const calls: Array<{ fn: string; args: any }> = []
  return {
    calls,
    rpc: jest.fn((fn: string, args?: any) => {
      calls.push({ fn, args })
      if (answer instanceof Error) return Promise.reject(answer)
      return Promise.resolve({ data: answer.data ?? null, error: answer.error ?? null })
    }),
  }
}

const cand = (over: Partial<PreBooksCandidate> = {}): PreBooksCandidate => ({
  source: 'archive', companyId: 'co-a', sourceId: 'a-1', documentNumber: 'PB-2026-1', documentType: 'Invoice', isCredit: false,
  issueDate: '2026-10-15', amount: 1200, currency: 'RSD', sefStatus: 'Approved', hasProposal: false, ...over,
})

const line = (over: Partial<RecognitionRow> = {}): RecognitionRow => ({
  partnerId: 'p-1', isExpense: true, amount: 1200, currency: 'RSD', date: '2026-11-05',
  reference: '', description: 'Plaćanje po računu PB-2026-1', ...over,
})

beforeEach(() => mockedRates.mockReset())

describe('isCreditNote', () => {
  it('reads the word and the UBL code, as the matcher does', () => {
    expect(isCreditNote('CreditNote')).toBe(true)
    expect(isCreditNote('credit note')).toBe(true)
    expect(isCreditNote(' 381 ')).toBe(true)
    expect(isCreditNote('Invoice')).toBe(false)
    expect(isCreditNote('380')).toBe(false)
    expect(isCreditNote(null)).toBe(false)
  })
})

describe('loadPreBooksCandidates', () => {
  it('asks for the statement company, the partner and the direction', async () => {
    const c = client({ data: [] })
    await loadPreBooksCandidates(c, 'co-a', 'p-1', true)
    await loadPreBooksCandidates(c, 'co-b', 'p-1', false)
    expect(c.calls).toEqual([
      { fn: 'pre_books_candidates', args: { p_company_id: 'co-a', p_partner_id: 'p-1', p_direction: 'purchase' } },
      { fn: 'pre_books_candidates', args: { p_company_id: 'co-b', p_partner_id: 'p-1', p_direction: 'sales' } },
    ])
  })
  it('asks nothing without a company or a partner', async () => {
    const c = client({ data: [] })
    expect(await loadPreBooksCandidates(c, 'co-a', '', true)).toEqual([])
    expect(await loadPreBooksCandidates(c, '', 'p-1', true)).toEqual([])
    expect(c.rpc).not.toHaveBeenCalled()
  })
  it('reads the rows: the company kept, the proposal flag, no currency is RSD, the amount positive; no amount or a credit note left out', async () => {
    const c = client({ data: [
      { source: 'archive', source_id: 'a-1', document_number: 'PB-2026-1', document_type: 'Invoice', issue_date: '2026-10-15', amount: 1200, currency: 'RSD', sef_status: 'Approved', has_proposal: false },
      { source: 'ignored', source_id: 'q-1', document_number: 'PB-2026-11', document_type: 'Invoice', issue_date: '2026-10-05', amount: '450.00', currency: null, sef_status: 'Seen', has_proposal: false },
      { source: 'archive', source_id: 'a-9', document_number: 'PB 2026 1', document_type: 'Invoice', issue_date: '2026-10-22', amount: 1200, currency: 'RSD', sef_status: 'Approved', has_proposal: true },
      { source: 'archive', source_id: 'a-2', document_number: 'PB-ODB-2', document_type: 'CreditNote', issue_date: '2026-10-16', amount: 300, currency: 'RSD', sef_status: 'Approved', has_proposal: false },
      { source: 'archive', source_id: 'a-8', document_number: 'PB-2026-8', document_type: 'Invoice', issue_date: '2026-10-21', amount: null, currency: 'RSD', sef_status: 'Approved', has_proposal: false },
      { source: 'nešto', source_id: 'x', amount: 5 },
    ] })
    expect(await loadPreBooksCandidates(c, 'co-a', 'p-1', true)).toEqual([
      cand(),
      cand({ source: 'ignored', sourceId: 'q-1', documentNumber: 'PB-2026-11', issueDate: '2026-10-05', amount: 450, sefStatus: 'Seen' }),
      cand({ sourceId: 'a-9', documentNumber: 'PB 2026 1', issueDate: '2026-10-22', hasProposal: true }),
    ])
  })
  it('says the proposal warning', () => {
    expect(PRE_BOOKS_TEXT.proposalWarning).toBe(
      'Za ovu fakturu postoji predlog povezivanja sa fakturom iz početnog stanja — proverite pre zatvaranja.')
  })
  it('throws the database refusal word for word, and a Serbian line when the server is silent', async () => {
    await expect(loadPreBooksCandidates(client({ error: { message: 'Poruka baze.' } }), 'co-a', 'p-1', true)).rejects.toThrow('Poruka baze.')
    await expect(loadPreBooksCandidates(client(new Error('network')), 'co-a', 'p-1', true)).rejects.toThrow(PRE_BOOKS_TEXT.serverSilent)
  })
})

describe('bookPreBooks', () => {
  const booker = (): BookAtDate & jest.Mock => jest.fn(async (amount: number, currency: string, _date: string) => ({
    exchange_rate: currency === 'EUR' ? 117.3 : 1, eur_rate: 117.3,
    amount_rsd: currency === 'EUR' ? Math.round(amount * 117.3 * 100) / 100 : amount,
    amount_eur: currency === 'EUR' ? amount : Math.round((amount / 117.3) * 100) / 100,
  })) as any

  it('books in the company the candidate was loaded for', async () => {
    const c = client({ data: 'inv-b' })
    await bookPreBooks(c, cand({ companyId: 'co-b' }), 'p-1', booker())
    expect(c.calls[0].args.p_company_id).toBe('co-b')
  })
  it('books at the invoice date in its currency and sends the four book columns', async () => {
    const c = client({ data: 'inv-1' })
    const b = booker()
    expect(await bookPreBooks(c, cand(), 'p-1', b)).toBe('inv-1')
    expect(b).toHaveBeenCalledWith(1200, 'RSD', '2026-10-15')
    expect(c.calls).toEqual([{ fn: 'book_pre_books_invoice', args: {
      p_company_id: 'co-a', p_source: 'archive', p_source_id: 'a-1', p_partner_id: 'p-1',
      p_amount_rsd: 1200, p_amount_eur: 10.23, p_exchange_rate: 1, p_eur_rate: 117.3,
    } }])
  })
  it('books a credit note negative, and an ignored row as such', async () => {
    const c = client({ data: 'inv-2' })
    const b = booker()
    await bookPreBooks(c, cand({ source: 'ignored', sourceId: 'q-1', isCredit: true, documentType: 'CreditNote', amount: 300 }), 'p-1', b)
    expect(b).toHaveBeenCalledWith(-300, 'RSD', '2026-10-15')
    expect(c.calls[0].args).toMatchObject({ p_source: 'ignored', p_source_id: 'q-1', p_amount_rsd: -300 })
  })
  it('books euros at the euro rate', async () => {
    const c = client({ data: 'inv-3' })
    await bookPreBooks(c, cand({ currency: 'EUR', amount: 500 }), 'p-2', booker())
    expect(c.calls[0].args).toMatchObject({ p_amount_rsd: 58650, p_amount_eur: 500, p_exchange_rate: 117.3, p_eur_rate: 117.3 })
  })
  it('uses the NBS rates of the invoice date by default, as the statement does', async () => {
    mockedRates.mockResolvedValue({ date: '2026-10-15', eurRate: 117.2, usdRate: 100.5, source: 'NBS' })
    const c = client({ data: 'inv-4' })
    await bookPreBooks(c, cand(), 'p-1')
    expect(mockedRates).toHaveBeenCalledWith('2026-10-15')
    expect(c.calls[0].args).toMatchObject({ p_amount_rsd: 1200, p_amount_eur: 10.24, p_exchange_rate: 1, p_eur_rate: 117.2 })
  })
  it('never guesses a rate: no NBS rate, no call', async () => {
    mockedRates.mockRejectedValue(new RateUnavailableError('Kurs NBS nije dostupan za 15.10.2026.'))
    const c = client({ data: 'inv-5' })
    await expect(bookPreBooks(c, cand(), 'p-1')).rejects.toBeInstanceOf(RateUnavailableError)
    expect(c.rpc).not.toHaveBeenCalled()
  })
  it('fetches one date once per booker', async () => {
    mockedRates.mockResolvedValue({ date: '2026-10-15', eurRate: 117.2, usdRate: 100.5, source: 'NBS' })
    const b = nbsBooker()
    await b(1, 'RSD', '2026-10-15')
    await b(2, 'RSD', '2026-10-15')
    expect(mockedRates).toHaveBeenCalledTimes(1)
  })
  it('refuses without a date or an amount, before any call', async () => {
    const c = client({ data: 'x' })
    await expect(bookPreBooks(c, cand({ issueDate: null }), 'p-1', booker())).rejects.toThrow(PRE_BOOKS_TEXT.noDate)
    await expect(bookPreBooks(c, cand({ amount: 0 }), 'p-1', booker())).rejects.toThrow(PRE_BOOKS_TEXT.noAmount)
    expect(c.rpc).not.toHaveBeenCalled()
  })
  it('throws the database refusal word for word', async () => {
    const msg = 'Period 2026-09 je zaključan za ovu firmu, a faktura je izdata 10.09.2026 — ništa nije promenjeno. Otključajte ga u Podešavanjima i pokušajte ponovo.'
    await expect(bookPreBooks(client({ error: { message: msg } }), cand(), 'p-1', booker())).rejects.toThrow(msg)
    await expect(bookPreBooks(client(new Error('network')), cand(), 'p-1', booker())).rejects.toThrow(PRE_BOOKS_TEXT.serverSilent)
    await expect(bookPreBooks(client({ data: null }), cand(), 'p-1', booker())).rejects.toThrow(PRE_BOOKS_TEXT.notBooked)
  })
})

describe('matchPreBooks', () => {
  it('finds the one candidate the line names by number and owes its amount', () => {
    const a = cand()
    expect(matchPreBooks(line(), [a, cand({ sourceId: 'a-2', documentNumber: 'PB-2026-2', amount: 50 })])).toBe(a)
  })
  it('reads the number by its key: letters and digits, lower case, separators gone', () => {
    const a = cand({ documentNumber: 'pb/2026 1' })
    expect(matchPreBooks(line({ description: 'uplata PB-2026-1' }), [a])).toBe(a)
    expect(matchPreBooks(line({ description: '', reference: '97 PB20261' }), [a])).toBe(a)
  })
  it('keeps Serbian letters in the number key (the TS key; the database key may drop them under a C ctype)', () => {
    const a = cand({ documentNumber: 'RAČ-ŠĐ-15' })
    expect(matchPreBooks(line({ description: 'po računu rač šđ 15' }), [a])).toBe(a)
    // Without the letters it is another number.
    expect(matchPreBooks(line({ description: 'po računu rac sd 15' }), [a])).toBeNull()
  })
  it('wants the amount too, within one cent, in the line currency', () => {
    expect(matchPreBooks(line({ amount: 1200.01 }), [cand()])).not.toBeNull()
    expect(matchPreBooks(line({ amount: 1199.99 }), [cand()])).not.toBeNull()
    // 100.01 - 100 is 0.010000000000005 in floating point: still one cent.
    expect(matchPreBooks(line({ amount: 100.01 }), [cand({ amount: 100 })])).not.toBeNull()
    expect(matchPreBooks(line({ amount: 1200.02 }), [cand()])).toBeNull()
    expect(matchPreBooks(line({ amount: 1000 }), [cand()])).toBeNull()
    expect(matchPreBooks(line({ currency: 'EUR' }), [cand()])).toBeNull()
    expect(matchPreBooks(line({ currency: '' }), [cand()])).not.toBeNull()
  })
  it('never guesses between two: two candidates named and owing the amount give null', () => {
    const one = cand({ sourceId: 'a-1' })
    const two = cand({ sourceId: 'q-1', source: 'ignored', documentNumber: 'PB 2026 1' })
    expect(matchPreBooks(line(), [one, two])).toBeNull()
  })
  it('a number alone or an amount alone is not enough', () => {
    expect(matchPreBooks(line({ description: 'uplata', reference: '' }), [cand()])).toBeNull()
    expect(matchPreBooks(line({ amount: 77 }), [cand()])).toBeNull()
  })
  it('a short number or one without a digit is never found by chance', () => {
    expect(matchPreBooks(line({ description: 'uplata 12 ab' }), [cand({ documentNumber: '12' })])).toBeNull()
    expect(matchPreBooks(line({ description: 'uplata abcd' }), [cand({ documentNumber: 'ABCD' })])).toBeNull()
    expect(matchPreBooks(line({ description: 'uplata' }), [cand({ documentNumber: null })])).toBeNull()
  })
  it('never closes a credit note with a payment, and nothing for a line without an amount', () => {
    expect(matchPreBooks(line({ amount: 300, description: 'PB-ODB-2' }), [cand({ documentNumber: 'PB-ODB-2', isCredit: true, amount: 300 })])).toBeNull()
    expect(matchPreBooks(line({ amount: 0 }), [cand()])).toBeNull()
  })
})
