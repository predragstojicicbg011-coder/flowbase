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
//     the primary (★). A partner with no account at all gets its first added
//     account as the primary, as every other insert path in the app does
//     (PartnerDialog, InvoiceDialog: `is_primary: accounts.length === 0`);
//   - it asks the register no faster than once a second;
//   - stopping and running again is the resume: a second run reads every
//     partner afresh and finds nothing missing where the first one added it.
//
// The pure parts are here, with the loop's IO passed in, so all of it is
// tested without a database or the register.

import { canonicalAccount } from './partnerAccountChoice'

/** The register is not asked more often than this. */
export const REGISTER_DELAY_MS = 1000

export interface RegisterAccount {
  account: string
  bankName?: string | null
}

/** What a partner is looked up by: its matični broj, or else its PIB. */
export type RegisterKey = { mb: string } | { pib: string }

export interface PartnerForRegister {
  id: string
  name: string
  registration_number?: string | null
  tax_id?: string | null
}

export interface PartnerRef {
  id: string
  name: string
}

/** The partner's matični broj (8 digits), or else its PIB (9 digits, an „RS“ before it allowed); null when it has neither. */
export function registerKeyFor(p: Pick<PartnerForRegister, 'registration_number' | 'tax_id'>): RegisterKey | null {
  const mb = String(p.registration_number ?? '').replace(/\D/g, '')
  if (mb.length === 8) return { mb }
  const pib = String(p.tax_id ?? '').replace(/\D/g, '')
  if (pib.length === 9) return { pib }
  return null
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
}

/** The rows to insert: dinar accounts, the first one primary only when the partner had no account at all. */
export function accountRows(partnerId: string, existingCount: number, toAdd: RegisterAccount[]): AccountInsert[] {
  return toAdd.map((a, i) => ({
    partner_id: partnerId,
    account_number: a.account,
    bank_name: a.bankName || null,
    currency: 'RSD',
    is_primary: existingCount === 0 && i === 0,
  }))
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
  /** Partners that got at least one account, with how many. */
  partnersChanged: (PartnerRef & { added: number })[]
  withoutKey: PartnerRef[]
  notFound: PartnerRef[]
  errors: (PartnerRef & { message: string })[]
  stopped: boolean
  finished: boolean
}

export type PartnerOutcome =
  | { kind: 'added'; count: number }
  | { kind: 'notFound' }
  | { kind: 'error'; message: string }

export interface QueuedPartner extends PartnerRef {
  key: RegisterKey
}

/** Who will be asked, in order, and the summary before anyone is. */
export function startRun(partners: PartnerForRegister[]): { queue: QueuedPartner[]; summary: RegisterRunSummary } {
  const queue: QueuedPartner[] = []
  const withoutKey: PartnerRef[] = []
  for (const p of partners) {
    const key = registerKeyFor(p)
    if (key) queue.push({ id: p.id, name: p.name, key })
    else withoutKey.push({ id: p.id, name: p.name })
  }
  return {
    queue,
    summary: {
      total: queue.length, done: 0, current: null, accountsAdded: 0,
      partnersChanged: [], withoutKey, notFound: [], errors: [], stopped: false, finished: false,
    },
  }
}

/** The summary after one partner was asked. */
export function recordOutcome(s: RegisterRunSummary, p: PartnerRef, outcome: PartnerOutcome): RegisterRunSummary {
  const ref = { id: p.id, name: p.name }
  const next: RegisterRunSummary = { ...s, done: s.done + 1, current: null }
  if (outcome.kind === 'added' && outcome.count > 0) {
    next.accountsAdded = s.accountsAdded + outcome.count
    next.partnersChanged = [...s.partnersChanged, { ...ref, added: outcome.count }]
  } else if (outcome.kind === 'notFound') {
    next.notFound = [...s.notFound, ref]
  } else if (outcome.kind === 'error') {
    next.errors = [...s.errors, { ...ref, message: outcome.message }]
  }
  return next
}

export type LookupResult = { found: true; accounts: RegisterAccount[] } | { found: false }

export interface RunDeps {
  /** The register's open dinar accounts of a partner; throws when the register could not be read. */
  lookup: (key: RegisterKey) => Promise<LookupResult>
  /** The partner's saved account numbers, read just before adding; throws on a failed read. */
  loadAccounts: (partnerId: string) => Promise<(string | null)[]>
  /** Inserts the rows; throws when refused. */
  insertAccounts: (rows: AccountInsert[]) => Promise<void>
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
      if (!found.found) {
        outcome = { kind: 'notFound' }
      } else {
        const existing = await deps.loadAccounts(p.id)
        const add = missingAccounts(existing, found.accounts)
        if (add.length > 0) await deps.insertAccounts(accountRows(p.id, existing.length, add))
        outcome = { kind: 'added', count: add.length }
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
