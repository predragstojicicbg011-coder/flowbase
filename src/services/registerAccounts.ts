// ─── Partners' accounts from the NBS register, for every partner ───────────
//
// Most partners are saved with one account, or none, so a payment from a
// partner's other account is not recognised by its number. The public
// Jedinstveni registar računa of the NBS lists every dinar account a company
// has; the `lookup-pib` function reads it for one matični broj or PIB.
//
// The Partneri page runs this for every partner, in the browser, one partner
// at a time, while the page is open (design 2026-11-29, Partneri iz registra
// NBS). What it may do is narrow on purpose:
//
//   - it ADDS accounts the partner does not have, compared in the 3-13-2 form
//     (`canonicalAccount`), so „160-553857-18“ and „160000000055385718“ are
//     one account and never added twice;
//   - it never updates or deletes an account and never changes which one is
//     the primary (★). A partner with no ordinary account gets its first added
//     ordinary account as the primary (`becomesPrimary`); a dedicated account
//     (namenski račun, which the register lists as „Не подлеже блокади“) is
//     never primary. The only change to an existing account is the mark
//     „namenski“, added where the register says so and never taken away;
//   - it skips foreign partners, and adds nothing where the register's PIB
//     or MB differs from the partner's (listed for a person to look at);
//   - it asks the register no faster than once a second;
//   - stopping and running again is the resume: a second run reads every
//     partner afresh and finds nothing missing where the first one added it.
//
// The pure parts are here, with the loop's IO passed in, so all of it is
// tested without a database or the register.

import { canonicalAccount, becomesPrimary } from './partnerAccountChoice'

/** The register is not asked more often than this. */
export const REGISTER_DELAY_MS = 1000

export interface RegisterAccount {
  account: string
  bankName?: string | null
  /** The register lists it as not subject to blocking. */
  dedicated?: boolean
}

/** What a partner is looked up by: its matični broj, or else its PIB. */
export type RegisterKey = { mb: string } | { pib: string }

export interface PartnerForRegister {
  id: string
  name: string
  registration_number?: string | null
  tax_id?: string | null
  country?: string | null
}

export interface PartnerRef {
  id: string
  name: string
}

// ── Who the register can be asked about ─────────────────────────────────────
//
// The register knows Serbian companies only. A foreign partner's tax number
// can be nine digits too, and asking the register by it could bring back the
// accounts of a Serbian company that happens to have the same number: added
// to the foreign partner, they would make the next payment from that Serbian
// company read as the foreign one's. So a partner whose country is not Serbia
// is skipped, and a tax number is a PIB only as 9 digits with at most „RS“
// before them; „DE123456789“ is a foreign VAT number, not a PIB.

/** How the country column writes Serbia (free text in the partner form, filled „Srbija“ from the register); empty counts as Serbia. */
const SERBIA = new Set(['', 'srbija', 'serbia', 'rs', 'srb', 'republika srbija', 'republic of serbia', 'србија', 'република србија'])

export function isSerbia(country: string | null | undefined): boolean {
  return SERBIA.has(String(country ?? '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, ''))
}

const compact = (v: unknown) => String(v ?? '').replace(/[\s.\-/]/g, '')

/** A matični broj: exactly 8 digits (spaces, dots or dashes between them allowed); null otherwise. */
export function serbianMb(v: string | null | undefined): string | null {
  const s = compact(v)
  return /^\d{8}$/.test(s) ? s : null
}

/** A PIB: exactly 9 digits, „RS“ before them allowed; null otherwise. */
export function serbianPib(v: string | null | undefined): string | null {
  const m = /^(?:RS)?(\d{9})$/i.exec(compact(v))
  return m ? m[1] : null
}

export type PartnerClass =
  | { kind: 'key'; key: RegisterKey; mb: string | null; pib: string | null }
  | { kind: 'foreign' }
  | { kind: 'noKey' }

/**
 * Whether and how a partner is looked up: by its matični broj, or else its
 * PIB; a foreign partner (another country, or a tax number with another
 * country's prefix) not at all.
 */
export function classifyPartner(p: Pick<PartnerForRegister, 'registration_number' | 'tax_id' | 'country'>): PartnerClass {
  if (!isSerbia(p.country)) return { kind: 'foreign' }
  const mb = serbianMb(p.registration_number)
  const pib = serbianPib(p.tax_id)
  if (mb) return { kind: 'key', key: { mb }, mb, pib }
  if (pib) return { kind: 'key', key: { pib }, mb, pib }
  const tax = compact(p.tax_id)
  if (/^[A-Z]{2}/i.test(tax) && !/^RS/i.test(tax)) return { kind: 'foreign' }
  return { kind: 'noKey' }
}

/** The partner's matični broj, or else its PIB; null when it has neither or is foreign. */
export function registerKeyFor(p: Pick<PartnerForRegister, 'registration_number' | 'tax_id' | 'country'>): RegisterKey | null {
  const c = classifyPartner(p)
  return c.kind === 'key' ? c.key : null
}

/**
 * Where the partner's own MB or PIB differs from the register's answer, in
 * words; null when they agree (or one side does not say). A partner whose
 * matični broj names a company with another PIB is a typo in one of the two,
 * and adding that company's accounts would file its payments under this one.
 */
export function registerMismatch(
  partner: { mb: string | null; pib: string | null },
  register: { mb?: string | null; pib?: string | null },
): string | null {
  const parts: string[] = []
  const regPib = serbianPib(register.pib) ?? (compact(register.pib) || null)
  const regMb = serbianMb(register.mb) ?? (compact(register.mb) || null)
  if (partner.pib && regPib && regPib !== partner.pib) parts.push(`PIB kod partnera ${partner.pib}, u registru ${regPib}`)
  if (partner.mb && regMb && regMb !== partner.mb) parts.push(`MB kod partnera ${partner.mb}, u registru ${regMb}`)
  return parts.length > 0 ? parts.join('; ') : null
}

/** The register's accounts the partner does not have yet, each once, in the register's order. */
export function missingAccounts(existing: (string | null | undefined)[], fromRegister: RegisterAccount[]): RegisterAccount[] {
  const known = new Set(existing.map(a => canonicalAccount(a)).filter(Boolean))
  const out: RegisterAccount[] = []
  for (const r of fromRegister) {
    const c = canonicalAccount(r.account)
    if (!c || known.has(c)) continue
    known.add(c)
    out.push(r)
  }
  return out
}

export interface AccountInsert {
  partner_id: string
  account_number: string
  bank_name: string | null
  currency: 'RSD'
  is_primary: boolean
  is_dedicated: boolean
}

/**
 * The rows to insert: dinar accounts. `ordinaryCount` is how many ordinary
 * (not dedicated) accounts the partner already has; the first ordinary account
 * added becomes the primary only when there were none, a dedicated one never.
 */
export function accountRows(partnerId: string, ordinaryCount: number, toAdd: RegisterAccount[]): AccountInsert[] {
  let ordinary = ordinaryCount
  return toAdd.map(a => {
    const dedicated = a.dedicated === true
    const is_primary = becomesPrimary(ordinary, dedicated)
    if (!dedicated) ordinary++
    return {
      partner_id: partnerId,
      account_number: a.account,
      bank_name: a.bankName || null,
      currency: 'RSD' as const,
      is_primary,
      is_dedicated: dedicated,
    }
  })
}

/**
 * The saved accounts the register keeps as dedicated and that are not marked
 * yet. A mark is only ever added: an account the register calls ordinary, or
 * does not know, is never returned.
 */
export function accountsToMarkDedicated(
  existing: { id: string; account_number: string | null; is_dedicated?: boolean | null }[],
  fromRegister: RegisterAccount[],
): string[] {
  const dedicated = new Set(fromRegister.filter(r => r.dedicated === true).map(r => canonicalAccount(r.account)).filter(Boolean))
  return existing
    .filter(e => e.is_dedicated !== true && dedicated.has(canonicalAccount(e.account_number)))
    .map(e => e.id)
}

// ── The run ─────────────────────────────────────────────────────────────────

export interface RegisterRunSummary {
  /** Partners with a matični broj or PIB: the ones the register is asked about. */
  total: number
  /** Of those, how many have been asked. */
  done: number
  /** The partner being asked now. */
  current: PartnerRef | null
  accountsAdded: number
  /** Saved accounts the register keeps as dedicated and that were marked so. */
  markedDedicated: number
  /** Partners that got at least one account, with how many. */
  partnersChanged: (PartnerRef & { added: number })[]
  withoutKey: PartnerRef[]
  /** Another country, or another country's tax number: not asked. */
  foreign: PartnerRef[]
  notFound: PartnerRef[]
  /** The register's PIB or MB differs from the partner's: nothing added. */
  mismatched: (PartnerRef & { detail: string })[]
  errors: (PartnerRef & { message: string })[]
  stopped: boolean
  finished: boolean
}

export type PartnerOutcome =
  | { kind: 'added'; count: number; marked?: number }
  | { kind: 'notFound' }
  | { kind: 'mismatch'; detail: string }
  | { kind: 'error'; message: string }

export interface QueuedPartner extends PartnerRef {
  key: RegisterKey
  /** The partner's own MB and PIB, to check the register's answer against. */
  mb: string | null
  pib: string | null
}

/** Who will be asked, in order, and the summary before anyone is. */
export function startRun(partners: PartnerForRegister[]): { queue: QueuedPartner[]; summary: RegisterRunSummary } {
  const queue: QueuedPartner[] = []
  const withoutKey: PartnerRef[] = []
  const foreign: PartnerRef[] = []
  for (const p of partners) {
    const c = classifyPartner(p)
    if (c.kind === 'key') queue.push({ id: p.id, name: p.name, key: c.key, mb: c.mb, pib: c.pib })
    else if (c.kind === 'foreign') foreign.push({ id: p.id, name: p.name })
    else withoutKey.push({ id: p.id, name: p.name })
  }
  return {
    queue,
    summary: {
      total: queue.length, done: 0, current: null, accountsAdded: 0, markedDedicated: 0,
      partnersChanged: [], withoutKey, foreign, notFound: [], mismatched: [], errors: [], stopped: false, finished: false,
    },
  }
}

/** The summary after one partner was asked. */
export function recordOutcome(s: RegisterRunSummary, p: PartnerRef, outcome: PartnerOutcome): RegisterRunSummary {
  const ref = { id: p.id, name: p.name }
  const next: RegisterRunSummary = { ...s, done: s.done + 1, current: null }
  if (outcome.kind === 'added') {
    if (outcome.count > 0) {
      next.accountsAdded = s.accountsAdded + outcome.count
      next.partnersChanged = [...s.partnersChanged, { ...ref, added: outcome.count }]
    }
    if ((outcome.marked ?? 0) > 0) next.markedDedicated = s.markedDedicated + (outcome.marked ?? 0)
  } else if (outcome.kind === 'notFound') {
    next.notFound = [...s.notFound, ref]
  } else if (outcome.kind === 'mismatch') {
    next.mismatched = [...s.mismatched, { ...ref, detail: outcome.detail }]
  } else if (outcome.kind === 'error') {
    next.errors = [...s.errors, { ...ref, message: outcome.message }]
  }
  return next
}

export type LookupResult =
  | { found: true; accounts: RegisterAccount[]; mb?: string | null; pib?: string | null }
  | { found: false }

export interface SavedAccount {
  id: string
  account_number: string | null
  is_dedicated: boolean | null
}

export interface RunDeps {
  /** The register's open dinar accounts of a partner; throws when the register could not be read. */
  lookup: (key: RegisterKey) => Promise<LookupResult>
  /** The partner's saved accounts, read just before adding; throws on a failed read. */
  loadAccounts: (partnerId: string) => Promise<SavedAccount[]>
  /** Inserts the rows; throws when refused. */
  insertAccounts: (rows: AccountInsert[]) => Promise<void>
  /** Marks these saved accounts as dedicated; throws when refused. */
  markDedicated: (ids: string[]) => Promise<void>
  sleep: (ms: number) => Promise<void>
  shouldStop: () => boolean
  onProgress: (s: RegisterRunSummary) => void
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e)) || 'Nepoznata greška.'

/** Asks the register about every partner in turn, adding what is missing, until done or stopped. */
export async function runRegisterAccounts(
  partners: PartnerForRegister[], deps: RunDeps, delayMs = REGISTER_DELAY_MS,
): Promise<RegisterRunSummary> {
  const { queue, summary: first } = startRun(partners)
  let s = first
  deps.onProgress(s)
  const stop = () => { s = { ...s, current: null, stopped: true }; deps.onProgress(s); return s }

  for (let i = 0; i < queue.length; i++) {
    if (deps.shouldStop()) return stop()
    if (i > 0) {
      await deps.sleep(delayMs)
      if (deps.shouldStop()) return stop()
    }
    const p = queue[i]
    s = { ...s, current: { id: p.id, name: p.name } }
    deps.onProgress(s)

    let outcome: PartnerOutcome
    try {
      const found = await deps.lookup(p.key)
      const mismatch = found.found ? registerMismatch(p, found) : null
      if (!found.found) {
        outcome = { kind: 'notFound' }
      } else if (mismatch) {
        outcome = { kind: 'mismatch', detail: mismatch }
      } else {
        const existing = await deps.loadAccounts(p.id)
        const add = missingAccounts(existing.map(e => e.account_number), found.accounts)
        const ordinary = existing.filter(e => e.is_dedicated !== true).length
        if (add.length > 0) await deps.insertAccounts(accountRows(p.id, ordinary, add))
        const mark = accountsToMarkDedicated(existing, found.accounts)
        if (mark.length > 0) await deps.markDedicated(mark)
        outcome = { kind: 'added', count: add.length, marked: mark.length }
      }
    } catch (e) {
      outcome = { kind: 'error', message: messageOf(e) }
    }
    s = recordOutcome(s, p, outcome)
    deps.onProgress(s)
  }

  s = { ...s, current: null, finished: true }
  deps.onProgress(s)
  return s
}

/**
 * The message a failed `functions.invoke` carries: the function's own
 * `error` from the response body, or the client's message.
 */
export async function functionErrorMessage(err: any): Promise<string> {
  let body: any = null
  try { body = await err?.context?.json?.() } catch { body = null }
  return (typeof body?.error === 'string' && body.error) || err?.message || 'Funkcija nije odgovorila.'
}
