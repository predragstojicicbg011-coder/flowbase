// ─── accountOpening ─────────────────────────────────────────────────────────
//
// The opening balance of a company account: what the administrator types,
// how the screen says it, and the one way it is written
// (`set_account_opening_balance`, 20261130140000). Its date is never stored:
// it is the end of the day before `books_start()`.

import { fmtNum } from '../utils/formatters'
import { srDate } from './sef/archiveClient'
import { formatAccount } from './bankCodes'
import type { CompanyAccount } from './companyAccounts'

/**
 * Below what `numeric(18,2)` holds (less than 10^16). The setter would answer
 * a larger figure with a raw overflow; the screen refuses it first.
 */
const MAX_ABS = 1e16

/**
 * A typed amount: `null` for an empty field (clear), `'invalid'` for anything
 * not read as an amount of at most two decimals. Serbian writing first
 * (`125.000,50`, `125000,50`); a lone dot is a decimal point unless exactly
 * three digits follow it (`1.234` is a thousand and more, `12.50` is not).
 */
export function parseOpeningInput(text: string): number | null | 'invalid' {
  const t = text.replace(/ /g, ' ').trim()
  if (!t) return null
  const m = /^([-−]?)(.+)$/.exec(t)
  if (!m) return 'invalid'
  const body = m[2]
  let plain: string
  if (/^\d+(,\d{1,2})?$/.test(body)) plain = body.replace(',', '.')
  else if (/^[1-9]\d{0,2}(\.\d{3})+(,\d{1,2})?$/.test(body)) plain = body.replace(/\./g, '').replace(',', '.')
  else if (/^\d+\.\d{1,2}$/.test(body)) plain = body
  else return 'invalid'
  const n = Number(plain)
  if (!Number.isFinite(n) || n >= MAX_ABS) return 'invalid'
  if (n === 0) return 0
  return m[1] ? -n : n
}

export const OPENING_INVALID_TEXT = 'Upišite iznos, npr. 125000,50 ili -300.'

/** The figure alone, or that it was never entered. */
export function openingText(a: Pick<CompanyAccount, 'opening_balance' | 'opening_balance_set'>): string {
  return a.opening_balance_set ? fmtNum(a.opening_balance) : 'nije uneto'
}

function dayBefore(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10)
}

/** The line under an account: its opening balance and the day it is at. */
export function openingLine(booksStart: string | null, a: CompanyAccount): string {
  if (!booksStart) return 'Početno stanje: početak knjiga nije podešen (Podešavanja → SEF).'
  const figure = a.opening_balance_set ? `${fmtNum(a.opening_balance)} ${a.currency}` : 'nije uneto'
  return `Početno stanje na kraju ${srDate(dayBefore(booksStart))}: ${figure}`
}

/** Sets (amount) or clears (null) the opening balance; the server's sentence when it refuses. */
export async function saveOpeningBalance(
  client: { rpc: (fn: string, args?: Record<string, any>) => PromiseLike<{ data: any; error: any }> },
  accountId: string,
  amount: number | null,
): Promise<{ ok: boolean; message: string | null }> {
  const { error } = await client.rpc('set_account_opening_balance', { p_account_id: accountId, p_amount: amount })
  if (error) return { ok: false, message: error.message || 'Početno stanje nije sačuvano. Pokušajte ponovo.' }
  return { ok: true, message: null }
}

export interface OpeningChange {
  company_account_id: string
  changed_by_email: string | null
  changed_at: string
  old_set: boolean
  old_amount: number
  new_set: boolean
  new_amount: number
}

/** The latest change of each account's opening balance (the administrator reads them). */
export async function loadOpeningChanges(
  client: { from: (t: string) => any },
  accountIds: string[],
): Promise<Record<string, OpeningChange>> {
  if (accountIds.length === 0) return {}
  const { data, error } = await client.from('company_account_opening_changes')
    .select('company_account_id, changed_by_email, changed_at, old_set, old_amount, new_set, new_amount')
    .in('company_account_id', accountIds)
    .order('changed_at', { ascending: false })
  if (error) throw new Error(`Promene početnog stanja nisu učitane: ${error.message}`)
  const out: Record<string, OpeningChange> = {}
  for (const r of data || []) {
    if (out[r.company_account_id]) continue
    out[r.company_account_id] = {
      company_account_id: r.company_account_id,
      changed_by_email: r.changed_by_email ?? null,
      changed_at: r.changed_at,
      old_set: !!r.old_set,
      old_amount: Number(r.old_amount) || 0,
      new_set: !!r.new_set,
      new_amount: Number(r.new_amount) || 0,
    }
  }
  return out
}

const BELGRADE = new Intl.DateTimeFormat('sr-Latn-RS', {
  timeZone: 'Europe/Belgrade', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

/** `30.11.2026 10:15`, in Belgrade time. */
function belgradeStamp(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  const parts = BELGRADE.formatToParts(d)
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? ''
  return `${get('day')}.${get('month')}.${get('year')} ${get('hour')}:${get('minute')}`
}

export function openingChangeText(c: OpeningChange): string {
  const before = openingText({ opening_balance: c.old_amount, opening_balance_set: c.old_set })
  const after = openingText({ opening_balance: c.new_amount, opening_balance_set: c.new_set })
  return `Poslednja promena: ${c.changed_by_email || 'nepoznat korisnik'}, ${belgradeStamp(c.changed_at)} — ${before} → ${after}`
}

/** An account with statement lines is not deleted (the foreign key refuses it; this says why). */
export function accountInUseText(accountNumber: string): string {
  return `Račun ${formatAccount(accountNumber)} ima zapisane redove izvoda i ne može da se obriše.`
}

/** The statement lines of an account could not be counted, so it is not deleted (plan wording). */
export function accountCheckFailedText(accountNumber: string): string {
  return `Nije moguće proveriti da li račun ${formatAccount(accountNumber)} ima zapisane redove izvoda, pa nije obrisan. Pokušajte ponovo.`
}
