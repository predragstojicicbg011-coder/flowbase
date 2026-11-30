import {
  parseOpeningInput, openingText, openingLine, saveOpeningBalance, loadOpeningChanges,
  openingChangeText, accountInUseText, accountCheckFailedText,
} from './accountOpening'
import { loadCompanyAccounts, CompanyAccount } from './companyAccounts'

// The opening balance of a company account, as Settings asks for it and says
// it. Every figure and account here is invented.

const a: CompanyAccount = {
  id: 'a1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer', account_number: '105-0000000000001-11',
  currency: 'RSD', is_primary: true, swift: null, iban: null, opening_balance: 125000.5, opening_balance_set: true,
}

describe('reading a typed opening balance', () => {
  it.each([
    ['', null], ['125000,50', 125000.5], ['125.000,50', 125000.5], ['125000.50', 125000.5],
    ['1.234', 1234], ['12.50', 12.5], ['-300', -300], [' 0 ', 0], ['abc', 'invalid'], ['1,2,3', 'invalid'],
  ])('parseOpeningInput(%p) is %p', (text, v) => expect(parseOpeningInput(text)).toBe(v))

  it.each([
    ['   ', null], ['1.234.567,89', 1234567.89], ['−300', -300], ['-0', 0],
    ['NaN', 'invalid'], ['Infinity', 'invalid'], ['1e5', 'invalid'], ['12,345', 'invalid'], ['0.125', 'invalid'],
    ['125,000.50', 'invalid'], ['-', 'invalid'], ['1.2.3', 'invalid'],
    // numeric(18,2) holds less than 10^16; the setter would answer a raw overflow.
    ['10000000000000000', 'invalid'], ['-10.000.000.000.000.000', 'invalid'], ['999999999999999', 999999999999999],
  ])('also parseOpeningInput(%p) is %p', (text, v) => expect(parseOpeningInput(text)).toBe(v))
})

describe('saying an opening balance', () => {
  it('says the opening of a set account, and of one never entered', () => {
    expect(openingLine('2026-11-01', a)).toBe('Početno stanje na kraju 31.10.2026: 125.000,50 RSD')
    expect(openingLine('2026-11-01', { ...a, opening_balance: 0, opening_balance_set: false })).toBe('Početno stanje na kraju 31.10.2026: nije uneto')
    expect(openingLine('2026-11-01', { ...a, opening_balance: 0 })).toBe('Početno stanje na kraju 31.10.2026: 0,00 RSD')
    expect(openingLine(null, a)).toBe('Početno stanje: početak knjiga nije podešen (Podešavanja → SEF).')
  })

  it('takes the day before the books start across a year', () => {
    expect(openingLine('2027-01-01', { ...a, currency: 'EUR', opening_balance: -300 })).toBe('Početno stanje na kraju 31.12.2026: -300,00 EUR')
  })

  it('says the bare figure, or that it was never entered', () => {
    expect(openingText(a)).toBe('125.000,50')
    expect(openingText({ opening_balance: 0, opening_balance_set: false })).toBe('nije uneto')
    expect(openingText({ opening_balance: 0, opening_balance_set: true })).toBe('0,00')
  })

  it('names who changed it, when, and from what to what', () => {
    expect(openingChangeText({ company_account_id: 'a1', changed_by_email: 'admin@primer.rs', changed_at: '2026-11-30T09:15:00Z',
      old_set: false, old_amount: 0, new_set: true, new_amount: 125000.5 }))
      .toBe('Poslednja promena: admin@primer.rs, 30.11.2026 10:15 — nije uneto → 125.000,50')
  })

  it('says an unknown user, and Belgrade summer time', () => {
    expect(openingChangeText({ company_account_id: 'a1', changed_by_email: null, changed_at: '2026-07-01T22:05:00Z',
      old_set: true, old_amount: 10, new_set: false, new_amount: 0 }))
      .toBe('Poslednja promena: nepoznat korisnik, 02.07.2026 00:05 — 10,00 → nije uneto')
  })

  it('refuses the delete of an account with statement lines in its own words', () => {
    expect(accountInUseText('105000000000000111')).toBe('Račun 105-0000000000001-11 ima zapisane redove izvoda i ne može da se obriše.')
  })
})

describe('saving an opening balance', () => {
  it('saves through the function and hands back its sentence', async () => {
    const rpc = jest.fn(async () => ({ data: null, error: { message: 'Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.' } }))
    expect(await saveOpeningBalance({ rpc } as any, 'a1', 10)).toEqual({ ok: false, message: 'Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.' })
    expect(rpc).toHaveBeenCalledWith('set_account_opening_balance', { p_account_id: 'a1', p_amount: 10 })
  })

  it('clears with null, and says nothing on success', async () => {
    const rpc = jest.fn(async () => ({ data: null, error: null }))
    expect(await saveOpeningBalance({ rpc } as any, 'a1', null)).toEqual({ ok: true, message: null })
    expect(rpc).toHaveBeenCalledWith('set_account_opening_balance', { p_account_id: 'a1', p_amount: null })
  })
})

/** A query that records what it was asked and answers `result`. */
function recordingClient(result: { data: any; error: any }) {
  const calls: any[] = []
  const q: any = {}
  for (const m of ['select', 'eq', 'in', 'order']) q[m] = (...args: any[]) => { calls.push([m, ...args]); return q }
  q.then = (ok: any, bad: any) => Promise.resolve(result).then(ok, bad)
  return { calls, client: { from: (t: string) => { calls.push(['from', t]); return q } } }
}

describe('loading', () => {
  it('reads the last change of each account', async () => {
    const { calls, client } = recordingClient({ data: [
      { company_account_id: 'a1', changed_by_email: 'admin@primer.rs', changed_at: '2026-11-30T09:15:00Z', old_set: false, old_amount: '0', new_set: true, new_amount: '125000.50' },
      { company_account_id: 'a1', changed_by_email: 'admin@primer.rs', changed_at: '2026-11-29T09:15:00Z', old_set: false, old_amount: '0', new_set: false, new_amount: '0' },
      { company_account_id: 'a2', changed_by_email: null, changed_at: '2026-11-28T09:15:00Z', old_set: false, old_amount: '0', new_set: true, new_amount: '-300' },
    ], error: null })
    const byAccount = await loadOpeningChanges(client, ['a1', 'a2'])
    expect(byAccount.a1.changed_at).toBe('2026-11-30T09:15:00Z')
    expect(byAccount.a1.new_amount).toBe(125000.5)
    expect(byAccount.a2.new_amount).toBe(-300)
    expect(calls).toContainEqual(['from', 'company_account_opening_changes'])
    expect(calls).toContainEqual(['in', 'company_account_id', ['a1', 'a2']])
    expect(calls).toContainEqual(['order', 'changed_at', { ascending: false }])
  })

  it('asks nothing for no accounts', async () => {
    const { calls, client } = recordingClient({ data: [], error: null })
    expect(await loadOpeningChanges(client, [])).toEqual({})
    expect(calls).toEqual([])
  })

  it('reads a company\'s accounts with numbers as numbers and the new columns defaulted', async () => {
    const { calls, client } = recordingClient({ data: [
      { id: 'a1', company_id: 'co', bank_name: 'Banka Primer', account_number: '105-0000000000001-11', currency: 'RSD', is_primary: true,
        swift: null, iban: null, bank_id: 'b1', opening_balance: '125000.50', opening_balance_set: true },
      { id: 'a2', company_id: 'co', bank_name: 'Banka Primer', account_number: '105-0000000000002-22', currency: 'EUR', is_primary: false },
    ], error: null })
    const rows = await loadCompanyAccounts(client, 'co')
    expect(rows[0]).toEqual(a)
    expect(rows[1]).toEqual({ id: 'a2', company_id: 'co', bank_id: null, bank_name: 'Banka Primer', account_number: '105-0000000000002-22',
      currency: 'EUR', is_primary: false, swift: null, iban: null, opening_balance: 0, opening_balance_set: false })
    expect(calls).toEqual([
      ['from', 'company_bank_accounts'], ['select', '*'], ['eq', 'company_id', 'co'], ['order', 'is_primary', { ascending: false }],
    ])
  })

  it('says when the accounts could not be read', async () => {
    const { client } = recordingClient({ data: null, error: { message: 'permission denied' } })
    await expect(loadCompanyAccounts(client, 'co')).rejects.toThrow('Računi firme nisu učitani: permission denied')
  })
})

describe('the account that could not be checked', () => {
  it('says it was not deleted and what to do', () => {
    expect(accountCheckFailedText('105-0000000000001-11'))
      .toBe('Nije moguće proveriti da li račun 105-0000000000001-11 ima zapisane redove izvoda, pa nije obrisan. Pokušajte ponovo.')
  })
})
