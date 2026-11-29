// A SEF invoice from before books start, closed from a bank statement.
//
// The spec (docs/superpowers/specs/2026-11-29-sef-arhiva-design.md, „Dopuna
// 2026-11-29“): a payment early in the books may close an invoice that is not
// in the opening balance, one still in the archive or one ignored in the
// inbox. Closing it books that invoice as an opening-balance invoice added
// afterwards: no P&L, the opening mark, the tag „Početno stanje — dodato iz
// izvoda“; the statement then links the payment to it as to any other invoice,
// so on the partner card the two net to zero.
//
// The database does the deciding (migration 20261130110000):
//   * `pre_books_candidates(company, partner, direction)` lists what may be
//     closed: archive rows of the statement's company and the partner's PIB,
//     and ignored inbox rows of that company, PIB and direction; never a voided
//     one, never a credit note (a payment never closes one); invoker, so RLS
//     applies, and only for someone with access to the company;
//   * `book_pre_books_invoice(company, source, id, partner, rsd, eur, rate,
//     eur rate)` books it, for the bookkeepers with access to the company, and
//     refuses in Serbian whatever does not fit (another company's invoice,
//     already booked, voided, another PIB, a closed month, figures that are
//     not the amount at the rate).
// This file computes the book figures the way the statement does (`makeBooker`:
// NBS rates of the invoice's own date, never a guessed rate), and recognises a
// statement line that names one of these invoices.

import { bookAmounts, getBookRates, BookAmounts, BookRates } from '../bookAmounts'
import { invoiceNumberKey } from '../documentType'
import type { RecognitionRow } from '../statementRecognition'

export type PreBooksSource = 'archive' | 'ignored'

/** One SEF invoice from before books start that a statement line may close. */
export interface PreBooksCandidate {
  source: PreBooksSource
  /** The statement's company the candidate was loaded for; the booking is in it. */
  companyId: string
  /** `sef_archive.id` or `sef_inbox.id`. */
  sourceId: string
  documentNumber: string | null
  /** As SEF writes it ('Invoice', 'CreditNote', '381', ...). */
  documentType: string | null
  /** A credit note: booked negative, as `credit_note`. */
  isCredit: boolean
  /** ISO date the invoice will carry (the issue date, else the sent date in Belgrade). */
  issueDate: string | null
  /** SEF's own figure: positive, a credit note too. */
  amount: number
  /** 'RSD' when SEF says none. */
  currency: string
  sefStatus: string | null
  /** An archive row with a proposal to link it to an opening invoice: warn before closing (PRE_BOOKS_TEXT.proposalWarning). */
  hasProposal: boolean
}

/** The minimum of a Supabase client this uses; loosely typed, as tests mock it. */
export interface PreBooksClient {
  rpc: (fn: string, args?: Record<string, any>) => PromiseLike<{ data: any; error: any }>
}

/** The statement's booker (`makeBooker()` in BankStatementDialog / BulkImport): the four columns for an amount on a date. */
export type BookAtDate = (amount: number, currency: string, isoDate: string) => Promise<BookAmounts>

export const PRE_BOOKS_TEXT = {
  serverSilent: 'Server nije odgovorio. Pokušajte ponovo.',
  noDate: 'Faktura sa SEF-a nema datum izdavanja, pa ne može da se proknjiži. Ništa nije promenjeno.',
  noAmount: 'Faktura sa SEF-a nema iznos, pa ne može da se proknjiži. Ništa nije promenjeno.',
  notBooked: 'Faktura nije proknjižena: server nije vratio novu fakturu. Pokušajte ponovo.',
  proposalWarning: 'Za ovu fakturu postoji predlog povezivanja sa fakturom iz početnog stanja — proverite pre zatvaranja.',
} as const

/** SEF names a credit note as a word ('CreditNote') or as the UBL code: the matcher's rule. */
export function isCreditNote(documentType: string | null | undefined): boolean {
  const t = (documentType || '').trim()
  return /credit/i.test(t) || t === '381'
}

const ISO = /^\d{4}-\d{2}-\d{2}/

function toCandidate(r: any, companyId: string): PreBooksCandidate | null {
  const source = r?.source === 'archive' || r?.source === 'ignored' ? r.source as PreBooksSource : null
  const amount = Number(r?.amount)
  if (!source || !r?.source_id || r?.amount === null || r?.amount === undefined || !Number.isFinite(amount)) return null
  const issue = typeof r.issue_date === 'string' && ISO.test(r.issue_date) ? r.issue_date.slice(0, 10) : null
  return {
    source,
    companyId,
    sourceId: String(r.source_id),
    documentNumber: r.document_number ?? null,
    documentType: r.document_type ?? null,
    isCredit: isCreditNote(r.document_type),
    issueDate: issue,
    amount: Math.abs(amount),
    currency: (String(r.currency || '').trim().toUpperCase()) || 'RSD',
    sefStatus: r.sef_status ?? null,
    hasProposal: r.has_proposal === true,
  }
}

/**
 * The SEF invoices from before books start that a line of this company,
 * partner and direction may close, newest first. A row without an amount is
 * left out (it could not be booked), and so is a credit note, should one ever
 * come back (a payment never closes one). Throws the database's message on a
 * refusal.
 */
export async function loadPreBooksCandidates(
  client: PreBooksClient, companyId: string, partnerId: string, isExpense: boolean,
): Promise<PreBooksCandidate[]> {
  if (!companyId || !partnerId) return []
  let res: { data: any; error: any }
  try {
    res = await client.rpc('pre_books_candidates', {
      p_company_id: companyId, p_partner_id: partnerId, p_direction: isExpense ? 'purchase' : 'sales',
    })
  } catch {
    throw new Error(PRE_BOOKS_TEXT.serverSilent)
  }
  if (res.error) throw new Error(res.error.message || PRE_BOOKS_TEXT.serverSilent)
  return (Array.isArray(res.data) ? res.data : [])
    .map((r: any) => toCandidate(r, companyId))
    .filter((c: PreBooksCandidate | null): c is PreBooksCandidate => c !== null && !c.isCredit)
}

/** The same as the statement's `makeBooker`: NBS rates per date, fetched once, never guessed. */
export function nbsBooker(): BookAtDate {
  const cache: Record<string, Promise<BookRates>> = {}
  return async (amount, currency, isoDate) => {
    if (!cache[isoDate]) cache[isoDate] = getBookRates(isoDate)
    try {
      return bookAmounts(amount, currency, await cache[isoDate])
    } catch (err) {
      delete cache[isoDate]
      throw err
    }
  }
}

/**
 * Books the candidate as a late opening-balance invoice of the partner, in
 * the company it was loaded for (`candidate.companyId`), and
 * returns the new invoice's id; the caller then links the payment to it as to
 * any invoice. The book figures are the amount (negative for a credit note) at
 * the NBS rates of the invoice's own date, through `bookDate` (pass the
 * statement's `makeBooker()` to share its rates; NBS by default).
 *
 * Throws RateUnavailableError when NBS has no rate for that date, and an
 * Error with the database's sentence when it refuses.
 */
export async function bookPreBooks(
  client: PreBooksClient, candidate: PreBooksCandidate, partnerId: string, bookDate: BookAtDate = nbsBooker(),
): Promise<string> {
  if (!candidate.issueDate) throw new Error(PRE_BOOKS_TEXT.noDate)
  if (!(Math.abs(candidate.amount) > 0)) throw new Error(PRE_BOOKS_TEXT.noAmount)
  const signed = candidate.isCredit ? -Math.abs(candidate.amount) : Math.abs(candidate.amount)
  const book = await bookDate(signed, candidate.currency || 'RSD', candidate.issueDate)
  let res: { data: any; error: any }
  try {
    res = await client.rpc('book_pre_books_invoice', {
      p_company_id: candidate.companyId,
      p_source: candidate.source,
      p_source_id: candidate.sourceId,
      p_partner_id: partnerId,
      p_amount_rsd: book.amount_rsd,
      p_amount_eur: book.amount_eur,
      p_exchange_rate: book.exchange_rate,
      p_eur_rate: book.eur_rate,
    })
  } catch {
    throw new Error(PRE_BOOKS_TEXT.serverSilent)
  }
  if (res.error) throw new Error(res.error.message || PRE_BOOKS_TEXT.serverSilent)
  const id = Array.isArray(res.data) ? res.data[0] : res.data
  if (typeof id !== 'string' || !id) throw new Error(PRE_BOOKS_TEXT.notBooked)
  return id
}

const EPS = 0.01
/** Binary noise: 100.01 - 100 is 0.010000000000005 in floating point. */
const NOISE = 1e-9

/**
 * The one candidate a statement line names, or null.
 *
 * Named: the candidate's number key (`invoiceNumberKey`: letters and digits,
 * Serbian letters kept, lower case; at least three characters and one digit,
 * so a short number is never found by chance) is in the key of the line's description and
 * reference, AND it owes the line's amount (|amount| within 0.01) in the
 * line's currency. A credit note is never closed by a payment. Two or more
 * such candidates: null, as nothing is guessed.
 */
export function matchPreBooks(row: RecognitionRow, candidates: PreBooksCandidate[]): PreBooksCandidate | null {
  if (!(row.amount > 0)) return null
  const text = invoiceNumberKey(`${row.description || ''} ${row.reference || ''}`)
  if (!text) return null
  const currency = (row.currency || 'RSD').toUpperCase()
  const hits = candidates.filter(c => {
    if (c.isCredit) return false
    const key = invoiceNumberKey(c.documentNumber)
    if (key.length < 3 || !/\p{N}/u.test(key) || !text.includes(key)) return false
    return (c.currency || 'RSD').toUpperCase() === currency && Math.abs(Math.abs(c.amount) - row.amount) <= EPS + NOISE
  })
  return hits.length === 1 ? hits[0] : null
}
