import {
  accountsOfBank, preselectAccount, statementCurrencyOf, chooseStatementAccount, rowCurrencyProblem,
  STATEMENT_ACCOUNT_TEXT,
} from './statementAccount'
import type { CompanyAccount } from './companyAccounts'

const acc = (o: Partial<CompanyAccount> = {}): CompanyAccount => ({ id: 'a1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer',
  account_number: '105-0000000000001-11', currency: 'RSD', is_primary: false, swift: null, iban: null, opening_balance: 0, opening_balance_set: false, ...o })
const banks = [{ id: 'b1', name: 'Banka Primer' }, { id: 'b2', name: 'Druga banka Primer' }]
const base = { banks, bankId: 'b1', chosenId: '', currencies: ['RSD'], halcomOwnAccounts: null }

describe('accountsOfBank', () => {
  it('keeps only the accounts linked to that bank', () =>
    expect(accountsOfBank([acc(), acc({ id: 'a2', bank_id: 'b2' }), acc({ id: 'a3', bank_id: null })], 'b1').map(a => a.id)).toEqual(['a1']))
})

describe('preselectAccount', () => {
  it('preselects the only account of the bank in the statement currency', () =>
    expect(preselectAccount([acc(), acc({ id: 'a2', currency: 'EUR' })], 'b1', 'RSD')).toBe('a1'))
  it('preselects nothing with two accounts of the bank in that currency (Review Focus 5)', () =>
    expect(preselectAccount([acc(), acc({ id: 'a2', account_number: '105-0000000000002-22' })], 'b1', 'RSD')).toBe(''))
  it('preselects nothing when the statement currency is not known', () =>
    expect(preselectAccount([acc()], 'b1', null)).toBe(''))
  it('preselects nothing of another bank', () =>
    expect(preselectAccount([acc({ bank_id: 'b2' })], 'b1', 'RSD')).toBe(''))
})

describe('statementCurrencyOf', () => {
  it('one currency', () => expect(statementCurrencyOf(['RSD', 'RSD'])).toEqual({ currency: 'RSD', mixed: [] }))
  it('none', () => expect(statementCurrencyOf([])).toEqual({ currency: null, mixed: [] }))
  it('two, distinct and sorted', () => expect(statementCurrencyOf(['RSD', 'EUR', 'RSD'])).toEqual({ currency: null, mixed: ['EUR', 'RSD'] }))
  it('reads a currency however it is written', () => expect(statementCurrencyOf([' rsd', 'RSD'])).toEqual({ currency: 'RSD', mixed: [] }))
})

describe('chooseStatementAccount', () => {
  it('posts as today when the bank has no account', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ bank_id: 'b2' })] })).toEqual({ account: null, why: null }))
  it('refuses a bank that is not one of the company\'s (controller ruling 3)', () =>
    expect(chooseStatementAccount({ ...base, bankId: 'b-druge-firme', accounts: [acc({ bank_id: 'b-druge-firme' })], chosenId: 'a1' }).why)
      .toBe('Banka iz uvoza nije banka ove firme. Izaberite banku ove firme.'))
  it('requires a choice when the bank has accounts', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc(), acc({ id: 'a2' })] }).why).toBe('Izaberite račun firme na koji ide ovaj izvod.'))
  it('takes the chosen account', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc(), acc({ id: 'a2' })], chosenId: 'a2' })).toEqual({ account: acc({ id: 'a2' }), why: null }))
  it('does not take a chosen account of another bank (an account of another company\'s bank is never offered)', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc(), acc({ id: 'x', bank_id: 'b-other' })], chosenId: 'x' }).why)
      .toBe('Izaberite račun firme na koji ide ovaj izvod.'))
  it('refuses an EUR statement on an RSD account', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc()], chosenId: 'a1', currencies: ['EUR'] }).why)
      .toBe('Račun 105-0000000000001-11 vodi se u valuti RSD, a izvod je u EUR.'))
  it('refuses a file in two currencies', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc()], chosenId: 'a1', currencies: ['RSD', 'EUR'] }).why)
      .toBe('Izvod ima stavke u više valuta (EUR, RSD), a stanje računa se vodi u jednoj.'))
  it('names the account in its full form', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ account_number: '105-1-11' })], chosenId: 'a1', currencies: ['EUR'] }).why)
      .toBe('Račun 105-0000000000001-11 vodi se u valuti RSD, a izvod je u EUR.'))
})

describe('chooseStatementAccount, Halcom', () => {
  it('Halcom finds the account however Settings wrote it (Review Focus 2)', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ id: 'h1', account_number: '170-123456-11' })],
      halcomOwnAccounts: ['170-0000000123456-11'] }).account?.id).toBe('h1'))
  it('Halcom finds it written as 18 bare digits too', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ id: 'h1', account_number: '170-123456-11' })],
      halcomOwnAccounts: ['170000000012345611'] })).toEqual({ account: acc({ id: 'h1', account_number: '170-123456-11' }), why: null }))
  it('Halcom ignores the account chosen in the select', () =>
    expect(chooseStatementAccount({ ...base, chosenId: 'a1', accounts: [acc(), acc({ id: 'h1', account_number: '170-123456-11' })],
      halcomOwnAccounts: ['170-0000000123456-11'] }).account?.id).toBe('h1'))
  it('Halcom refuses an account not in Settings, naming it', () =>
    expect(chooseStatementAccount({ ...base, accounts: [], halcomOwnAccounts: ['170-0000000123456-11'] }).why)
      .toBe('Račun 170-0000000123456-11 iz izvoda nije među računima firme. Dodajte ga u Podešavanja → Profili firmi → Tekući računi i povežite sa bankom, pa ponovo učitajte izvod.'))
  it('Halcom refuses an EUR account', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ account_number: '170-0000000123456-11', currency: 'EUR' })], halcomOwnAccounts: ['170-0000000123456-11'] }).why)
      .toBe('Račun 170-0000000123456-11 je u Podešavanjima vođen u valuti EUR, a Halcom izvod se čita u dinarima.'))
  it('Halcom refuses an account of another bank, and one with no bank', () => {
    const own = ['170-0000000123456-11']
    expect(chooseStatementAccount({ ...base, accounts: [acc({ account_number: own[0], bank_id: 'b2' })], halcomOwnAccounts: own }).why)
      .toBe('Račun 170-0000000123456-11 je u Podešavanjima vezan za banku Druga banka Primer. Izaberite tu banku pa ponovo učitajte izvod.')
    expect(chooseStatementAccount({ ...base, accounts: [acc({ account_number: own[0], bank_id: null })], halcomOwnAccounts: own }).why)
      .toBe('Račun 170-0000000123456-11 nije povezan sa bankom iz uvoza. Povežite ga u Podešavanjima → Profili firmi → Tekući računi.')
  })
  it('Halcom refuses an account linked to a bank of another company (controller ruling 3)', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ account_number: '170-0000000123456-11', bank_id: 'b-other' })], halcomOwnAccounts: ['170-0000000123456-11'] }).why)
      .toBe('Račun 170-0000000123456-11 je u Podešavanjima vezan za banku druge firme. Povežite ga sa bankom ove firme u Podešavanjima → Profili firmi → Tekući računi.'))
  it('Halcom refuses a file whose own account cannot be read, never taking the chosen one', () =>
    expect(chooseStatementAccount({ ...base, chosenId: 'a1', accounts: [acc()], halcomOwnAccounts: [] }))
      .toEqual({ account: null, why: 'Iz Halcom izvoda ne može da se pročita račun firme. Izvezite izvod ponovo iz Hal E-Bank-a i učitajte oba fajla.' }))
  it('Halcom refuses a file of two own accounts', () =>
    expect(chooseStatementAccount({ ...base, accounts: [], halcomOwnAccounts: ['170-0000000123456-11', '160-0000000000000-99'] }).why)
      .toBe('Izvod ima stavke sa više računa firme (170-0000000123456-11, 160-0000000000000-99). Uvezite svaki račun posebno.'))
  it('Halcom counts one account written two ways as one', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ id: 'h1', account_number: '170-123456-11' })],
      halcomOwnAccounts: ['170-0000000123456-11', '170000000012345611'] }).account?.id).toBe('h1'))
})

describe('rowCurrencyProblem', () => {
  it('names the first row in another currency by its position', () =>
    expect(rowCurrencyProblem([{ currency: 'RSD' }, { currency: 'EUR' }, { currency: 'USD' }], [4, 7, 9], acc()))
      .toBe('Stavka 7 je u valuti EUR, a račun 105-0000000000001-11 vodi se u RSD.'))
  it('nothing when every row is in the account\'s currency', () =>
    expect(rowCurrencyProblem([{ currency: 'RSD' }, { currency: 'rsd' }], [1, 2], acc())).toBeNull())
})

describe('STATEMENT_ACCOUNT_TEXT', () => {
  it('the remaining sentences', () => {
    expect(STATEMENT_ACCOUNT_TEXT.noAccounts).toBe('Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.')
    expect(STATEMENT_ACCOUNT_TEXT.fromFile('170-0000000123456-11', 'RSD')).toBe('Račun iz izvoda: 170-0000000123456-11 (RSD)')
    expect(STATEMENT_ACCOUNT_TEXT.footer('105-0000000000001-11', 3)).toBe(' · na stanje računa 105-0000000000001-11 ide redova izvoda: 3')
    expect(STATEMENT_ACCOUNT_TEXT.linesFailed('neki razlog')).toBe('Redovi izvoda nisu zapisani: neki razlog.')
  })
})
