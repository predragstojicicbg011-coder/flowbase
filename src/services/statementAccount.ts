// ─── statementAccount ───────────────────────────────────────────────────────
//
// Which company account a bank statement being imported goes on: its lines
// (`statement_lines`, 20261130150000) move that account's balance. Pure: the
// import screen asks it what to offer, what to preselect and why posting is
// refused; nothing here reads or writes the database.
//
// A Halcom file names its own account in every line and in its cover, so it is
// never chosen by hand: the account is found by its number among the
// company's accounts, written however Settings wrote it. Every other format is
// put on the account chosen among those linked to the import's bank.
//
// An account is offered only when it is linked to the bank chosen in the
// import, and the import offers only the company's own banks, so an account
// linked to a bank of another company is never taken (controller's ruling 3).

import { canonicalAccount, sameAccountNumber } from './partnerAccountChoice'
import { formatAccount } from './bankCodes'
import type { CompanyAccount } from './companyAccounts'

export const STATEMENT_ACCOUNT_TEXT = {
  halcomMissing: (n: string) => `Račun ${n} iz izvoda nije među računima firme. Dodajte ga u Podešavanja → Profili firmi → Tekući računi i povežite sa bankom, pa ponovo učitajte izvod.`,
  halcomNotRsd: (n: string, cur: string) => `Račun ${n} je u Podešavanjima vođen u valuti ${cur}, a Halcom izvod se čita u dinarima.`,
  halcomNoBank: (n: string) => `Račun ${n} nije povezan sa bankom iz uvoza. Povežite ga u Podešavanjima → Profili firmi → Tekući računi.`,
  halcomOtherBank: (n: string, bank: string) => `Račun ${n} je u Podešavanjima vezan za banku ${bank}. Izaberite tu banku pa ponovo učitajte izvod.`,
  /** The account is linked to a bank the import does not offer: one of another company. *(plan wording, Task 4)* */
  halcomForeignBank: (n: string) => `Račun ${n} je u Podešavanjima vezan za banku druge firme. Povežite ga sa bankom ove firme u Podešavanjima → Profili firmi → Tekući računi.`,
  /** The bank chosen in the import is not one of the company's. *(plan wording, Task 4)* */
  otherCompanyBank: 'Banka iz uvoza nije banka ove firme. Izaberite banku ove firme.',
  /** A Halcom file whose own account could not be read. *(plan wording, Task 4)* */
  halcomUnreadable: 'Iz Halcom izvoda ne može da se pročita račun firme. Izvezite izvod ponovo iz Hal E-Bank-a i učitajte oba fajla.',
  halcomMany: (list: string) => `Izvod ima stavke sa više računa firme (${list}). Uvezite svaki račun posebno.`,
  mixed: (list: string) => `Izvod ima stavke u više valuta (${list}), a stanje računa se vodi u jednoj.`,
  required: 'Izaberite račun firme na koji ide ovaj izvod.',
  mismatch: (n: string, acc: string, stmt: string) => `Račun ${n} vodi se u valuti ${acc}, a izvod je u ${stmt}.`,
  rowMismatch: (i: number, cur: string, n: string, acc: string) => `Stavka ${i} je u valuti ${cur}, a račun ${n} vodi se u ${acc}.`,
  noAccounts: 'Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.',
  fromFile: (n: string, cur: string) => `Račun iz izvoda: ${n} (${cur})`,
  footer: (n: string, k: number) => ` · na stanje računa ${n} ide redova izvoda: ${k}`,
  linesFailed: (msg: string) => `Redovi izvoda nisu zapisani: ${msg}.`,
}

const T = STATEMENT_ACCOUNT_TEXT

const cur = (c: string | null | undefined): string => (c || '').trim().toUpperCase()

/** The accounts linked to the bank. */
export function accountsOfBank(accounts: CompanyAccount[], bankId: string): CompanyAccount[] {
  return bankId ? accounts.filter(a => a.bank_id === bankId) : []
}

/** The id of the only account of that bank in that currency, else ''. */
export function preselectAccount(accounts: CompanyAccount[], bankId: string, currency: string | null): string {
  if (!currency) return ''
  const fit = accountsOfBank(accounts, bankId).filter(a => cur(a.currency) === cur(currency))
  return fit.length === 1 ? fit[0].id : ''
}

/** The statement's currency when it has exactly one; the distinct, sorted list when more. */
export function statementCurrencyOf(currencies: string[]): { currency: string | null; mixed: string[] } {
  const list = Array.from(new Set(currencies.map(cur).filter(Boolean))).sort()
  return { currency: list.length === 1 ? list[0] : null, mixed: list.length > 1 ? list : [] }
}

export interface StatementTarget { account: CompanyAccount | null; why: string | null }

export function chooseStatementAccount(i: {
  accounts: CompanyAccount[]
  /** The banks the import offers: the company's own. */
  banks: { id: string; name: string }[]
  bankId: string
  chosenId: string
  currencies: string[]
  /** The own accounts a Halcom file names; null for every other format. */
  halcomOwnAccounts: string[] | null
}): StatementTarget {
  const refuse = (why: string): StatementTarget => ({ account: null, why })
  // Only the company's own bank: an account is never taken through a bank of
  // another company (controller's ruling 3).
  if (!i.banks.some(b => b.id === i.bankId)) return refuse(T.otherCompanyBank)

  if (i.halcomOwnAccounts !== null) {
    // A Halcom statement is bound by the account it names, never by a choice.
    if (i.halcomOwnAccounts.filter(Boolean).length === 0) return refuse(T.halcomUnreadable)
    // One account written two ways is one account.
    const own: string[] = []
    for (const n of i.halcomOwnAccounts) {
      if (!own.some(o => canonicalAccount(o) === canonicalAccount(n))) own.push(n)
    }
    if (own.length > 1) return refuse(T.halcomMany(own.map(formatAccount).join(', ')))
    const n = formatAccount(own[0])
    const account = i.accounts.find(a => sameAccountNumber(a.account_number, own[0]))
    if (!account) return refuse(T.halcomMissing(n))
    if (cur(account.currency) !== 'RSD') return refuse(T.halcomNotRsd(n, account.currency))
    if (account.bank_id === null) return refuse(T.halcomNoBank(n))
    if (account.bank_id !== i.bankId) {
      const bank = i.banks.find(b => b.id === account.bank_id)
      return refuse(bank ? T.halcomOtherBank(n, bank.name) : T.halcomForeignBank(n))
    }
    return { account, why: null }
  }

  const ofBank = accountsOfBank(i.accounts, i.bankId)
  if (ofBank.length === 0) return { account: null, why: null }
  const { currency, mixed } = statementCurrencyOf(i.currencies)
  if (mixed.length > 0) return refuse(T.mixed(mixed.join(', ')))
  const account = ofBank.find(a => a.id === i.chosenId)
  if (!account) return refuse(T.required)
  if (currency && cur(account.currency) !== currency) {
    return refuse(T.mismatch(formatAccount(account.account_number), account.currency, currency))
  }
  return { account, why: null }
}

/** The first row whose currency is not the account's, by its position; null when none. */
export function rowCurrencyProblem(rows: { currency: string }[], positions: number[], account: CompanyAccount): string | null {
  const at = rows.findIndex(r => cur(r.currency) !== cur(account.currency))
  if (at < 0) return null
  return T.rowMismatch(positions[at] ?? at + 1, rows[at].currency, formatAccount(account.account_number), account.currency)
}
