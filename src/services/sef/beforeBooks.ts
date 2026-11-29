// ─── Invoices in the SEF inboxes whose turnover predates the books ─────────
//
// Once books start is set (Podešavanja → SEF), a waiting row of either inbox
// whose turnover date is before it gets a mark, can be ignored one by one or
// all at once, and goes to the tab "Zanemarene", from where it can be put back.
// Ignoring changes nothing anywhere else: the row stops waiting, and that is all.
//
// ONE TURNOVER DATE (ruling R1). The database keeps `sef_inbox.turnover_date`
// itself (UBL ActualDeliveryDate, else the delivery date, else the sent date in
// Belgrade), and `sef_inbox_ignore` compares that same column with
// `books_start()`. The screen reads the column and never computes its own, so
// the mark on screen and the database's refusal can never disagree.
//
// PROPOSALS (ledger M4). A waiting row that looks like an opening-balance
// invoice is linked by the pull when the match is sure. What is left is asked
// here, in the browser, through `opening_match` (invoker: it sees what the
// caller's RLS shows), and is linked by `sef_inbox_link_opening_row` (ruling
// R15), which asks everything again: the proposal may be stale by the click
// (another row took the invoice, the invoice was edited, unmarked or deleted),
// and then it refuses in Serbian. Nothing is stored.

import { isIsoDate, srDate } from './archiveClient'
import { plural } from '../../utils/plural'

/** What this reads of an inbox row. */
export interface TurnoverRow {
  turnover_date?: string | null
}

/** The row's turnover date as the database keeps it (YYYY-MM-DD), or null. */
export function turnoverOf(row: TurnoverRow | null | undefined): string | null {
  const v = row?.turnover_date
  if (typeof v !== 'string') return null
  const day = v.slice(0, 10)
  return isIsoDate(day) ? day : null
}

/** Whether the row's turnover is strictly before books start. False without books start or without a turnover. */
export function isBeforeBooks(row: TurnoverRow | null | undefined, booksStart: string | null): boolean {
  if (!booksStart || !isIsoDate(booksStart)) return false
  const t = turnoverOf(row)
  return t !== null && t < booksStart
}

// ── The words ───────────────────────────────────────────────────────────────

export const BEFORE_BOOKS_TEXT = {
  ignore: 'Zanemari',
  ignoreTitle: 'Faktura prelazi u karticu „Zanemarene“ i ne utiče ni na šta. Može da se vrati.',
  ignoredTab: 'Zanemarene',
  ignoredEmpty: 'Nijedna faktura nije zanemarena.',
  restore: 'Vrati',
  restoreTitle: 'Vraća fakturu među one koje čekaju.',
  restored: 'Faktura je vraćena među one koje čekaju.',
  noneIgnored: 'Nijedna faktura nije zanemarena. Spisak je osvežen.',
  noneRestored: 'Faktura nije vraćena. Spisak je osvežen.',
  link: 'Poveži sa početnim stanjem',
  linkTitle: 'Faktura sa SEF-a postaje dokument te fakture iz početnog stanja. Ništa se ne knjiži.',
  serverSilent: 'Server nije odgovorio. Pokušajte ponovo.',
} as const

/** The mark on a waiting row: „Promet pre 01.11.2026“. */
export const markLabel = (booksStart: string): string => `Promet pre ${srDate(booksStart)}`

/** The header action: „Zanemari sve sa prometom pre 01.11.2026“. */
export const ignoreAllLabel = (booksStart: string): string => `Zanemari sve sa prometom pre ${srDate(booksStart)}`

/** The confirmation of the header action, with the count. */
export const confirmIgnoreAll = (n: number, booksStart: string): string =>
  `Zanemariti ${n} ${plural(n, 'fakturu', 'fakture', 'faktura')} sa prometom pre ${srDate(booksStart)}?\n\n`
  + 'Zanemarene fakture prelaze u karticu „Zanemarene“, ne utiču ni na šta i mogu da se vrate.'

/** After ignoring: „Zanemareno: 3 fakture. Nalaze se u kartici „Zanemarene“.“ */
export const ignoredLine = (n: number): string =>
  n === 0 ? BEFORE_BOOKS_TEXT.noneIgnored
    : `Zanemareno: ${n} ${plural(n, 'faktura', 'fakture', 'faktura')}. Nalaze se u kartici „Zanemarene“.`

/** The flag on an ignored row: „Zanemarena 29.11.2026: Promet pre početka knjiga“. `day` is YYYY-MM-DD in Belgrade, or ''. */
export function ignoredFlag(day: string, reason: string | null | undefined): string {
  return `Zanemarena${isIsoDate(day) ? ` ${srDate(day)}` : ''}${reason ? `: ${reason}` : ''}`
}

/** A proposal: „Predlog: faktura F-1 iz početnog stanja“ (without a number: „bez broja“). */
export const proposalLine = (number: string | null): string =>
  `Predlog: faktura ${number && number.trim() ? number.trim() : 'bez broja'} iz početnog stanja`

/** After linking a proposal. */
export const linkedLine = (number: string | null): string =>
  `Povezano: faktura sa SEF-a je sada dokument fakture ${number && number.trim() ? number.trim() : 'bez broja'} iz početnog stanja.`

/** A refused link: a Serbian lead before the database's own words. */
export const linkFailedLine = (message: string): string => `Povezivanje nije uspelo: ${message}`

/** How many invoice ids one `.in()` read carries. */
export const INVOICE_CHUNK = 200

// ── The writes ──────────────────────────────────────────────────────────────

/** The minimum of a Supabase client this uses; loosely typed, as tests mock it. */
export interface BeforeBooksClient {
  rpc: (fn: string, args?: Record<string, any>) => PromiseLike<{ data: any; error: any }>
  from: (table: string) => any
}

export type CountResult = { ok: true; n: number } | { ok: false; message: string }

async function countCall(client: BeforeBooksClient, fn: string, ids: string[]): Promise<CountResult> {
  try {
    const { data, error } = await client.rpc(fn, { p_ids: ids })
    if (error) return { ok: false, message: error.message || BEFORE_BOOKS_TEXT.serverSilent }
    const n = Number(Array.isArray(data) ? data[0] : data)
    return { ok: true, n: Number.isFinite(n) ? n : 0 }
  } catch {
    return { ok: false, message: BEFORE_BOOKS_TEXT.serverSilent }
  }
}

/** Ignores the given waiting rows; the database takes only those whose turnover is before books start. */
export const ignoreRows = (client: BeforeBooksClient, ids: string[]) => countCall(client, 'sef_inbox_ignore', ids)

/** Puts ignored rows back among the waiting ones. */
export const unignoreRows = (client: BeforeBooksClient, ids: string[]) => countCall(client, 'sef_inbox_unignore', ids)

/**
 * Links a waiting row with the opening-balance invoice it was proposed;
 * nothing is booked. The database checks the proposal again and refuses a
 * stale one with its own Serbian sentence, which is thrown as it came.
 */
export async function linkOpeningRow(client: BeforeBooksClient, rowId: string, invoiceId: string): Promise<void> {
  let error: any
  try {
    ({ error } = await client.rpc('sef_inbox_link_opening_row', { p_id: rowId, p_invoice_id: invoiceId }))
  } catch {
    throw new Error(BEFORE_BOOKS_TEXT.serverSilent)
  }
  if (error) throw new Error(error.message || BEFORE_BOOKS_TEXT.serverSilent)
}

// ── Proposals from the opening balance ──────────────────────────────────────

/** What `opening_match` is asked about one waiting row. */
export interface ProposalQuestion {
  rowId: string
  companyId: string | null | undefined
  direction: 'purchase' | 'sales'
  vatNumber: string | null
  number: string | null
  documentType: string | null
  amount: number | null
  currency: string | null
}

/** An opening-balance invoice proposed for a waiting row. */
export interface OpeningCandidate {
  invoiceId: string
  sure: boolean
  number: string | null
  date: string | null
  amount: number | null
  currency: string | null
}

export interface ProposalAnswer {
  byRow: Map<string, OpeningCandidate[]>
  problem: string | null
}

/** Every item through `fn`, at most `limit` at once. */
async function limited<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++]
      await fn(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

/**
 * The opening-balance invoices each row may be, asked of `opening_match` one
 * row at a time (four at once), then read from `invoices` for their numbers.
 * A row without a company or a PIB is not asked: the matcher would answer
 * nothing. A failed question leaves that row without proposals and is reported
 * once; it never stops the rest.
 */
export async function loadOpeningProposals(client: BeforeBooksClient, questions: ProposalQuestion[]): Promise<ProposalAnswer> {
  const found = new Map<string, { invoiceId: string; sure: boolean }[]>()
  let problem: string | null = null
  const asked = questions.filter(q => q.companyId && (q.vatNumber || '').replace(/\D/g, '') !== '')

  await limited(asked, 4, async q => {
    try {
      const { data, error } = await client.rpc('opening_match', {
        p_company: q.companyId,
        p_direction: q.direction,
        p_vat: q.vatNumber,
        p_number: q.number,
        p_doc_type: q.documentType,
        p_amount: q.amount === null || q.amount === undefined ? null : Number(q.amount),
        p_currency: q.currency,
      })
      if (error) { problem = problem || error.message || BEFORE_BOOKS_TEXT.serverSilent; return }
      const list = (Array.isArray(data) ? data : [])
        .filter((r: any) => r && typeof r.invoice_id === 'string')
        .map((r: any) => ({ invoiceId: r.invoice_id as string, sure: r.sure === true }))
      if (list.length) found.set(q.rowId, list)
    } catch {
      problem = problem || BEFORE_BOOKS_TEXT.serverSilent
    }
  })

  const byRow = new Map<string, OpeningCandidate[]>()
  const ids = Array.from(new Set(Array.from(found.values()).flat().map(c => c.invoiceId)))
  if (ids.length === 0) return { byRow, problem: problem ? `Predlozi iz početnog stanja nisu mogli da se pročitaju: ${problem}` : null }

  const invoices = new Map<string, any>()
  try {
    // In chunks of 200, as invoiceDocuments does: a few hundred ids in one
    // `.in()` is a URL too long for PostgREST.
    for (let i = 0; i < ids.length; i += INVOICE_CHUNK) {
      const { data, error } = await client.from('invoices')
        .select('id, invoice_number, invoice_date, amount, currency').in('id', ids.slice(i, i + INVOICE_CHUNK))
      if (error) problem = problem || error.message || BEFORE_BOOKS_TEXT.serverSilent
      ;(data || []).forEach((r: any) => invoices.set(r.id, r))
    }
  } catch {
    problem = problem || BEFORE_BOOKS_TEXT.serverSilent
  }

  found.forEach((list, rowId) => {
    // An invoice the caller cannot read is not offered: there is nothing to say about it.
    const out = list.filter(c => invoices.has(c.invoiceId)).map(c => {
      const inv = invoices.get(c.invoiceId)
      return {
        invoiceId: c.invoiceId,
        sure: c.sure,
        number: inv.invoice_number ?? null,
        date: inv.invoice_date ?? null,
        amount: inv.amount === null || inv.amount === undefined ? null : Number(inv.amount),
        currency: inv.currency ?? null,
      }
    })
    if (out.length) byRow.set(rowId, out)
  })
  return { byRow, problem: problem ? `Predlozi iz početnog stanja nisu mogli da se pročitaju: ${problem}` : null }
}
