import {
  bankSays, currencyTotals, dayBefore, lastStatementText, loadAccountBalances, loadAccountDaily, openingCheck,
  statementsWithoutAccountText,
  type AccountBalanceRow,
} from './accountBalances'

// Every bank, account and amount here is invented.
const row = (o: Partial<AccountBalanceRow> = {}): AccountBalanceRow => ({ company_account_id: 'r1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer',
  account_number: '105-0000000000001-11', currency: 'RSD', opening_set: true, opening_balance: 100000, inflow: 9000, outflow: 1750, balance: 107250,
  last_statement_number: '12', last_statement_date: '2026-11-03', last_cover_number: '12', last_cover_date: '2026-11-03', last_cover_closing: 107250,
  ours_at_last_cover: 107250, first_cover_number: '12', first_cover_date: '2026-11-03', first_cover_opening: 100000, ours_before_first_cover: 100000, ...o })

describe('the bank\'s word', () => {
  it('agrees with the bank', () => expect(bankSays(row())).toBe('✓ slaže se'))
  it('says the difference, ours less the bank\'s', () => expect(bankSays(row({ last_cover_closing: 107000 }))).toBe('razlika 250,00'))
  it('says a negative difference with its sign', () => expect(bankSays(row({ last_cover_closing: 107500 }))).toBe('razlika -250,00'))
  it('agrees within half a para', () => expect(bankSays(row({ last_cover_closing: 107250.004 }))).toBe('✓ slaže se'))
  it('says nothing without a cover or an opening balance', () => {
    expect(bankSays(row({ last_cover_closing: null, ours_at_last_cover: null }))).toBe('—')
    expect(bankSays(row({ opening_set: false }))).toBe('—')
  })
  it('catches an opening balance typed wrong against the first statement', () => {
    expect(openingCheck(row({ first_cover_opening: 99000 }))).toBe('početno: razlika 1.000,00')
    expect(openingCheck(row())).toBeNull()
  })
  it('checks no opening balance that was not entered, nor one without a first cover', () => {
    expect(openingCheck(row({ opening_set: false, first_cover_opening: 99000 }))).toBeNull()
    expect(openingCheck(row({ first_cover_opening: null, ours_before_first_cover: null }))).toBeNull()
  })
})

describe('totals', () => {
  it('totals each currency apart and leaves out an account without an opening balance (Review Focus 5)', () =>
    expect(currencyTotals([row(), row({ company_account_id: 'r2', opening_set: false, opening_balance: 0, inflow: 5, outflow: 0, balance: 5 }),
      row({ company_account_id: 'e1', currency: 'EUR', opening_balance: 1000, inflow: 0, outflow: 0, balance: 1000 })])).toEqual([
      { currency: 'RSD', opening: 100000, inflow: 9000, outflow: 1750, balance: 107250, excluded: 1 },
      { currency: 'EUR', opening: 1000, inflow: 0, outflow: 0, balance: 1000, excluded: 0 }]))
  it('keeps a currency whose every account lacks an opening balance, with zeros and the count', () =>
    expect(currencyTotals([row({ currency: 'EUR', opening_set: false, opening_balance: 0 })])).toEqual([
      { currency: 'EUR', opening: 0, inflow: 0, outflow: 0, balance: 0, excluded: 1 }]))
})

describe('dates and the last statement', () => {
  it('the day before', () => { expect(dayBefore('2026-11-01')).toBe('2026-10-31'); expect(dayBefore('2027-01-01')).toBe('2026-12-31') })
  it('the last statement', () => {
    expect(lastStatementText(row())).toBe('12 · 03.11.2026')
    expect(lastStatementText(row({ last_statement_number: null }))).toBe('03.11.2026')
    expect(lastStatementText(row({ last_statement_number: null, last_statement_date: null }))).toBe('—')
  })
})

describe('reading the functions', () => {
  const client = (answers: Record<string, { data: any; error: any }>) => {
    const rpc = jest.fn((fn: string, _args?: any) => Promise.resolve(answers[fn]))
    return { rpc }
  }

  it('asks the two functions and turns their figures into numbers', async () => {
    const c = client({
      account_balances: { data: [{
        company_account_id: 'r1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer', account_number: '105-0000000000001-11',
        currency: 'RSD', opening_set: true, opening_balance: '100000.00', inflow: '9000.00', outflow: '1750.00', balance: '107250.00',
        last_statement_number: '12', last_statement_date: '2026-11-03', last_cover_number: '12', last_cover_date: '2026-11-03',
        last_cover_closing: '107250.00', ours_at_last_cover: '107250.00', first_cover_number: '12', first_cover_date: '2026-11-03',
        first_cover_opening: '100000.00', ours_before_first_cover: '100000.00',
      }, {
        company_account_id: 'r2', company_id: 'co', bank_id: null, bank_name: 'Druga Banka Primer', account_number: '105-0000000000002-22',
        currency: null, opening_set: false, opening_balance: '0', inflow: '0', outflow: '0', balance: '0',
        last_statement_number: null, last_statement_date: null, last_cover_number: null, last_cover_date: null,
        last_cover_closing: null, ours_at_last_cover: null, first_cover_number: null, first_cover_date: null,
        first_cover_opening: null, ours_before_first_cover: null,
      }], error: null },
      statement_banks_without_accounts: { data: [{ bank_id: 'b2', bank_name: 'Strana banka Primer', statements: '3' }], error: null },
    })
    const out = await loadAccountBalances(c, ['co'], '2026-11-30')
    expect(c.rpc).toHaveBeenCalledWith('account_balances', { p_company_ids: ['co'], p_on: '2026-11-30' })
    expect(c.rpc).toHaveBeenCalledWith('statement_banks_without_accounts', { p_company_ids: ['co'] })
    expect(out.rows[0]).toEqual(row())
    expect(out.rows[1]).toMatchObject({ bank_id: null, currency: 'RSD', opening_set: false, opening_balance: 0, last_cover_closing: null, ours_at_last_cover: null, first_cover_opening: null, ours_before_first_cover: null })
    expect(out.banksWithoutAccounts).toEqual([{ bank_id: 'b2', bank_name: 'Strana banka Primer', statements: 3 }])
  })

  it('throws the server\'s message', async () => {
    const c = client({
      account_balances: { data: null, error: { message: 'canceling statement due to statement timeout' } },
      statement_banks_without_accounts: { data: [], error: null },
    })
    await expect(loadAccountBalances(c, ['co'], '2026-11-30')).rejects.toThrow('canceling statement due to statement timeout')
    const d = client({
      account_balances: { data: [], error: null },
      statement_banks_without_accounts: { data: null, error: { message: 'permission denied' } },
    })
    await expect(loadAccountBalances(d, ['co'], '2026-11-30')).rejects.toThrow('permission denied')
  })

  it('reads one account\'s days as numbers', async () => {
    const c = client({
      account_daily: { data: [
        { day: '2026-11-03', statements: '12', inflow: '9000.00', outflow: '1750.00', balance: '107250.00' },
        { day: '2026-11-04', statements: null, inflow: '0', outflow: '10.50', balance: null },
      ], error: null },
    })
    expect(await loadAccountDaily(c, 'r1', '2026-11-30')).toEqual([
      { day: '2026-11-03', statements: '12', inflow: 9000, outflow: 1750, balance: 107250 },
      { day: '2026-11-04', statements: null, inflow: 0, outflow: 10.5, balance: null },
    ])
    expect(c.rpc).toHaveBeenCalledWith('account_daily', { p_company_account_id: 'r1', p_to: '2026-11-30' })
    const e = client({ account_daily: { data: null, error: { message: 'permission denied' } } })
    await expect(loadAccountDaily(e, 'r1', '2026-11-30')).rejects.toThrow('permission denied')
  })
})

describe('the final review', () => {
  it('two statements on one date, the earlier without a cover, books right: agrees, no opening difference (M1)', () => {
    // As account_balances answers it: ours before the first cover counts
    // statement 1 (−100) and not the cover's own statement 2.
    const r = row({
      opening_balance: 100000, balance: 99850,
      first_cover_opening: 99900, ours_before_first_cover: 99900,
      last_cover_closing: 99800, ours_at_last_cover: 99800,
    })
    expect(bankSays(r)).toBe('✓ slaže se')
    expect(openingCheck(r)).toBeNull()
  })

  it('names each bank\'s statements posted on no account (I1)', () => {
    expect(statementsWithoutAccountText([{ bank_id: 'b2', bank_name: 'Strana banka Primer', statements: 3 }]))
      .toBe('Izvodi proknjiženi bez računa firme ne ulaze ni u jedno stanje: Strana banka Primer (izvoda: 3). '
        + 'Administrator ili vlasnik ih briše preko „Obriši izvod“, pa se proknjižavaju ponovo kada račun bude u Podešavanjima → Profili firmi → Tekući računi.')
  })
})
