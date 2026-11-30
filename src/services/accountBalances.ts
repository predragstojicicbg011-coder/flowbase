// ─── accountBalances ────────────────────────────────────────────────────────
//
// "Stanje po računima" on the cash flow page. Every figure comes from the
// database functions of 20261130150000, which read `statement_lines` only:
//   * `account_balances(company_ids, on)` — one row per company account;
//   * `account_daily(account, to)` — the days with lines of one account;
//   * `statement_banks_without_accounts(company_ids)` — per bank, the posted
//     statements that are in no balance: posted on no company account, so
//     they carry no statement line (whether or not the bank has an account
//     now).
// Nothing here reads `transactions`: the balance is what the statement says,
// never what the bookkeeping classification says. The browser never loads the
// statement history; the database sums it.

import { fmtNum } from '../utils/formatters'
import { srDate } from './sef/archiveClient'

export interface AccountBalanceRow {
  company_account_id: string
  company_id: string | null
  bank_id: string | null
  bank_name: string
  account_number: string
  currency: string
  opening_set: boolean
  opening_balance: number
  inflow: number
  outflow: number
  balance: number
  last_statement_number: string | null
  last_statement_date: string | null
  last_cover_number: string | null
  last_cover_date: string | null
  last_cover_closing: number | null
  ours_at_last_cover: number | null
  first_cover_number: string | null
  first_cover_date: string | null
  first_cover_opening: number | null
  ours_before_first_cover: number | null
}

export interface AccountDay { day: string; statements: string | null; inflow: number; outflow: number; balance: number | null }

/** A bank and how many of its posted statements are in no balance (posted on no account). */
export interface BankWithoutAccount { bank_id: string; bank_name: string; statements: number }

export interface CurrencyTotal { currency: string; opening: number; inflow: number; outflow: number; balance: number; excluded: number }

type RpcClient = { rpc: (fn: string, args?: Record<string, any>) => PromiseLike<{ data: any; error: any }> }

// `numeric` arrives as a string.
const num = (v: any): number => Number(v ?? 0) || 0
const numOrNull = (v: any): number | null => (v === null || v === undefined ? null : Number(v))
const strOrNull = (v: any): string | null => (v === null || v === undefined ? null : String(v))
const date = (v: any): string | null => (v === null || v === undefined ? null : String(v).slice(0, 10))

function toRow(r: any): AccountBalanceRow {
  return {
    company_account_id: r.company_account_id,
    company_id: r.company_id ?? null,
    bank_id: r.bank_id ?? null,
    bank_name: r.bank_name ?? '',
    account_number: r.account_number ?? '',
    // The column's default; companyAccounts.ts reads a missing one the same way.
    currency: r.currency ?? 'RSD',
    opening_set: !!r.opening_set,
    opening_balance: num(r.opening_balance),
    inflow: num(r.inflow),
    outflow: num(r.outflow),
    balance: num(r.balance),
    last_statement_number: strOrNull(r.last_statement_number),
    last_statement_date: date(r.last_statement_date),
    last_cover_number: strOrNull(r.last_cover_number),
    last_cover_date: date(r.last_cover_date),
    last_cover_closing: numOrNull(r.last_cover_closing),
    ours_at_last_cover: numOrNull(r.ours_at_last_cover),
    first_cover_number: strOrNull(r.first_cover_number),
    first_cover_date: date(r.first_cover_date),
    first_cover_opening: numOrNull(r.first_cover_opening),
    ours_before_first_cover: numOrNull(r.ours_before_first_cover),
  }
}

export async function loadAccountBalances(
  client: RpcClient, companyIds: string[], on: string,
): Promise<{ rows: AccountBalanceRow[]; banksWithoutAccounts: BankWithoutAccount[] }> {
  const [balances, banks] = await Promise.all([
    client.rpc('account_balances', { p_company_ids: companyIds, p_on: on }),
    client.rpc('statement_banks_without_accounts', { p_company_ids: companyIds }),
  ])
  if (balances.error) throw new Error(balances.error.message || String(balances.error))
  if (banks.error) throw new Error(banks.error.message || String(banks.error))
  return {
    rows: (balances.data || []).map(toRow),
    banksWithoutAccounts: (banks.data || []).map((b: any) => ({
      bank_id: b.bank_id, bank_name: b.bank_name ?? '', statements: num(b.statements),
    })),
  }
}

export async function loadAccountDaily(client: RpcClient, accountId: string, to: string): Promise<AccountDay[]> {
  const { data, error } = await client.rpc('account_daily', { p_company_account_id: accountId, p_to: to })
  if (error) throw new Error(error.message || String(error))
  return (data || []).map((d: any) => ({
    day: String(d.day).slice(0, 10),
    statements: strOrNull(d.statements),
    inflow: num(d.inflow),
    outflow: num(d.outflow),
    balance: numOrNull(d.balance),
  }))
}

/** `2026-11-01` → `2026-10-31`. */
export function dayBefore(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
}

const HALF_PARA = 0.005

/** The last bank cover against our balance at its date: ours less the bank's. */
export function bankSays(r: AccountBalanceRow): string {
  if (!r.opening_set || r.last_cover_closing === null || r.ours_at_last_cover === null) return '—'
  const diff = r.ours_at_last_cover - r.last_cover_closing
  return Math.abs(diff) < HALF_PARA ? '✓ slaže se' : `razlika ${fmtNum(diff)}`
}

/** The first cover's opening against our balance the day before it; null when they agree or cannot be compared. */
export function openingCheck(r: AccountBalanceRow): string | null {
  if (!r.opening_set || r.first_cover_opening === null || r.ours_before_first_cover === null) return null
  const diff = r.ours_before_first_cover - r.first_cover_opening
  return Math.abs(diff) < HALF_PARA ? null : `početno: razlika ${fmtNum(diff)}`
}

/** One total per currency, in first-seen order; an account without an opening balance is counted, not summed. */
export function currencyTotals(rows: AccountBalanceRow[]): CurrencyTotal[] {
  const out: CurrencyTotal[] = []
  for (const r of rows) {
    let t = out.find(x => x.currency === r.currency)
    if (!t) { t = { currency: r.currency, opening: 0, inflow: 0, outflow: 0, balance: 0, excluded: 0 }; out.push(t) }
    if (!r.opening_set) { t.excluded += 1; continue }
    t.opening += r.opening_balance
    t.inflow += r.inflow
    t.outflow += r.outflow
    t.balance += r.balance
  }
  // Floating sums of two-decimal figures: keep them in paras (and never -0).
  const paras = (x: number) => Math.round(x * 100) / 100 || 0
  for (const t of out) {
    t.opening = paras(t.opening)
    t.inflow = paras(t.inflow)
    t.outflow = paras(t.outflow)
    t.balance = paras(t.balance)
  }
  return out
}

/** `12 · 03.11.2026`, the date alone without a number, `—` without a line. */
export function lastStatementText(r: AccountBalanceRow): string {
  if (!r.last_statement_date) return '—'
  const d = srDate(r.last_statement_date)
  return r.last_statement_number ? `${r.last_statement_number} · ${d}` : d
}

/**
 * The note under the table: the statements posted on no account, per bank,
 * are in no balance, and what to do about them -- also once the bank has an
 * account, since posting the file again finds every row already booked and
 * writes no line (final review I1). *(plan wording)*
 */
export function statementsWithoutAccountText(banks: BankWithoutAccount[]): string {
  const list = banks.map(b => `${b.bank_name} (izvoda: ${b.statements})`).join(', ')
  return `Izvodi proknjiženi bez računa firme ne ulaze ni u jedno stanje: ${list}. `
    + 'Administrator ili vlasnik ih briše preko „Obriši izvod“, pa se proknjižavaju ponovo kada račun bude u Podešavanjima → Profili firmi → Tekući računi.'
}
