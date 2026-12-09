// A statement line that closes a SEF invoice from before books start: what
// the two statement screens (the opened statement, BankStatementDialog, and
// Uvoz izvoda, BulkImport) share about offering one and closing it.
//
// The spec (docs/superpowers/specs/2026-11-29-sef-arhiva-design.md, „Dopuna
// 2026-11-29“): after the regular open invoices, in another colour and with
// the label „pre 01.11.2026“, the archive and ignored SEF invoices of the
// line's partner and direction; never mixed into the regular list. Closing one
// books it first (`bookPreBooks`, migration 20261130110000) and then links the
// payment with the screen's existing code, to the new invoice's id.
//
// Booking happens for every chosen one BEFORE the first payment is written,
// so a refusal leaves no payment behind. A booking that succeeded is
// remembered (`booked`, keyed by the SEF row) and never repeated: a retry
// after a failure links to the invoice already booked.

import { matchesAmount } from '../amountSearch'
import type { BookAmounts } from '../bookAmounts'
import { srDate } from './archiveClient'
import { bookPreBooks, type BookAtDate, type PreBooksCandidate, type PreBooksClient } from './preBooks'

/** The SEF row a candidate stands for: one booking per key, ever. */
export const preBooksKey = (c: Pick<PreBooksCandidate, 'source' | 'sourceId'>) => `${c.source}:${c.sourceId}`

/** The candidates of one partner and direction in one company. */
export const preBooksListKey = (companyId: string, partnerId: string, isExpense: boolean) =>
  `${companyId}|${partnerId}|${isExpense ? 'purchase' : 'sales'}`

/**
 * What a statement row's `linked_invoice_id` holds while a pre-books invoice
 * is chosen and not yet booked. Never an invoice id, so nothing that looks an
 * invoice up by it finds one.
 */
export const PRE_BOOKS_PICK_PREFIX = 'prebooks:'
export const preBooksPickId = (c: Pick<PreBooksCandidate, 'source' | 'sourceId'>) => `${PRE_BOOKS_PICK_PREFIX}${preBooksKey(c)}`
export const isPreBooksPickId = (id: string | null | undefined) => !!id && id.startsWith(PRE_BOOKS_PICK_PREFIX)

const numberOf = (c: Pick<PreBooksCandidate, 'documentNumber'>) => (c.documentNumber || '').trim() || 'bez broja'
/** A reason from elsewhere, closed with a full stop so the next sentence reads as one. */
const closed = (reason: string) => {
  const r = reason.trim()
  return !r ? 'razlog nije poznat.' : /[.!?]$/.test(r) ? r : `${r}.`
}

export const PRE_BOOKS_PICK_TEXT = {
  /** The badge on each candidate. */
  label: (booksStart: string) => `pre ${srDate(booksStart)}`,
  /** Above the group, after the regular open invoices. */
  groupTitle: (booksStart: string) =>
    `Fakture sa SEF-a iz perioda pre ${srDate(booksStart)} — zatvaranjem se dodaju u početno stanje`,
  /** Where the candidate is now. */
  source: (c: Pick<PreBooksCandidate, 'source'>) => c.source === 'archive' ? 'iz arhive' : 'zanemarena u sandučetu',
  /** Recognition's proposal, and the line under a chosen one. */
  proposal: (c: Pick<PreBooksCandidate, 'documentNumber'>, booksStart: string) =>
    `Faktura ${numberOf(c)} iz perioda pre ${srDate(booksStart)} — zatvaranjem se dodaje u početno stanje.`,
  /** The candidates could not be read. */
  loadFailed: (reason: string) => `Fakture sa SEF-a iz perioda pre početka knjiga nisu pročitane: ${reason}`,
  /** The chosen one is no longer among the row's partner's and direction's. */
  notOffered: (c: Pick<PreBooksCandidate, 'documentNumber'>, booksStart: string) =>
    `Faktura ${numberOf(c)} iz perioda pre ${srDate(booksStart)} nije među fakturama partnera i smera ove stavke. Izaberite je ponovo ili izaberite drugu. Ništa nije sačuvano.`,
  /** The booking was refused: no payment was written. */
  bookFailed: (c: Pick<PreBooksCandidate, 'documentNumber'>, booksStart: string, reason: string) =>
    `Faktura ${numberOf(c)} iz perioda pre ${srDate(booksStart)} nije dodata u početno stanje: ${closed(reason)} Nijedno plaćanje nije sačuvano.`,
  /** Bookings of this attempt that did succeed before the refusal. */
  alreadyBooked: (numbers: string[]) =>
    `Već dodate u početno stanje kao otvorene fakture, ne dodaju se ponovo: ${numbers.join(', ')}.`,
  /** Bookings of this attempt, when a later step of the save failed. */
  bookedBeforeFailure: (numbers: string[]) =>
    `Već dodate u početno stanje kao otvorene fakture: ${numbers.join(', ')}. Ponovnim čuvanjem ne dodaju se ponovo; plaćanje koje je proknjiženo, a nije povezano sa njima, povežite kao sa svakom otvorenom fakturom.`,
  /**
   * The statement dialog's post, when its payments were taken back after a
   * later failure: the invoices stay, the payments come with the statement
   * posted again. *(plan wording, final fix wave)*
   */
  bookedBeforeTakenBack: (numbers: string[]) =>
    `Već dodate u početno stanje kao otvorene fakture: ${numbers.join(', ')}. One ostaju i ne dodaju se ponovo; kada se izvod ponovo proknjiži, plaćanja povežite sa njima kao sa svakom otvorenom fakturom.`,
  /** A foreign-currency invoice whose own date's rate could not be read: no currency difference is offered. */
  fxUnavailable: (c: Pick<PreBooksCandidate, 'currency'>) =>
    `Faktura je u ${c.currency}, a kurs na dan fakture nije učitan, pa kursna razlika nije predložena: faktura posle čuvanja može ostati delimično plaćena.`,
  /** Booked, but the payment could not be linked to it. */
  linkFailed: (c: Pick<PreBooksCandidate, 'documentNumber'>, booksStart: string, reason: string) =>
    `Faktura ${numberOf(c)} iz perioda pre ${srDate(booksStart)} je dodata u početno stanje kao otvorena faktura, ali plaćanje nije povezano sa njom: ${closed(reason)} Faktura se ne dodaje ponovo; povežite plaćanje sa njom kao sa svakom otvorenom fakturom.`,
  /**
   * The statement dialog's post, when the payment was taken back with the
   * rest of the post after the link failed. *(plan wording, final fix wave)*
   */
  linkFailedTakenBack: (c: Pick<PreBooksCandidate, 'documentNumber'>, booksStart: string, reason: string) =>
    `Faktura ${numberOf(c)} iz perioda pre ${srDate(booksStart)} je dodata u početno stanje kao otvorena faktura, ali plaćanje nije povezano sa njom: ${closed(reason)} Faktura ostaje u početnom stanju i ne dodaje se ponovo; kada se izvod ponovo proknjiži, plaćanje povežite sa njom kao sa svakom otvorenom fakturom.`,
  /**
   * The opened statement's Save, when a payment added to it is booked and
   * its link refused: the payment stays booked, and the next Save links it.
   */
  linkOwed: (c: Pick<PreBooksCandidate, 'documentNumber'>, booksStart: string, reason: string) =>
    `Faktura ${numberOf(c)} iz perioda pre ${srDate(booksStart)} je dodata u početno stanje kao otvorena faktura, a plaćanje je proknjiženo, ali nije povezano sa njom: ${closed(reason)} Ponovo sačuvajte izvod i plaćanje će biti povezano; ni faktura ni plaćanje se ne dodaju ponovo.`,
} as const

/** The numbers of the candidates, each once, for a sentence. */
export const preBooksNumbers = (list: Pick<PreBooksCandidate, 'source' | 'sourceId' | 'documentNumber'>[]) => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const c of list) {
    const key = preBooksKey(c)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(numberOf(c))
  }
  return out
}

/**
 * The candidate as the open invoice it will be once booked: its amount at
 * the NBS rates of its own date (`book`, what `bookPreBooks` will store),
 * nothing paid. What the currency-difference preview of a statement row
 * reads, so a foreign-currency invoice is not left partial unseen.
 */
export function preBooksAsInvoice(c: PreBooksCandidate, isExpense: boolean, book: BookAmounts) {
  return {
    id: preBooksPickId(c),
    type: isExpense ? 'expense' : 'revenue',
    invoice_number: c.documentNumber,
    currency: c.currency,
    amount: Math.abs(c.amount),
    amount_rsd: Math.abs(book.amount_rsd),
    amount_eur: Math.abs(book.amount_eur),
    exchange_rate: book.exchange_rate,
    eur_rate: book.eur_rate,
    paid_amount: 0, adjustments: 0, advance_used: 0, advance_deducted: 0,
    remaining_rsd: Math.abs(book.amount_rsd),
    project_id: null,
  }
}

/** One line's choice, as the screen hands it over. */
export interface PreBooksPick {
  /** The screen's row id. */
  rowId: string
  /** How the screen names the line in a sentence ("Stavka 2", "12.11.2026 Opis"). */
  rowLabel: string
  candidate: PreBooksCandidate
  partnerId: string
}

/**
 * Books every chosen pre-books invoice once, in order, and returns the new
 * invoice id per row. A candidate already booked (now or in an earlier
 * attempt, `booked`) is not booked again: its id is reused, also for a second
 * line closing the same invoice. Throws an Error whose message is the whole
 * sentence to show: the refusal, that no payment was written, and which were
 * booked before it.
 */
export async function bookPreBooksPicks(
  client: PreBooksClient,
  picks: PreBooksPick[],
  booked: Map<string, string>,
  booker: BookAtDate,
  booksStart: string,
): Promise<Record<string, string>> {
  const ids: Record<string, string> = {}
  const madeNow: PreBooksCandidate[] = []
  for (const pick of picks) {
    const key = preBooksKey(pick.candidate)
    let id = booked.get(key)
    if (!id) {
      try {
        id = await bookPreBooks(client, pick.candidate, pick.partnerId, booker)
      } catch (err: any) {
        const reason = String(err?.message || err || '').trim()
        const before = madeNow.length > 0 ? ` ${PRE_BOOKS_PICK_TEXT.alreadyBooked(madeNow.map(numberOf))}` : ''
        throw new Error(`${pick.rowLabel}: ${PRE_BOOKS_PICK_TEXT.bookFailed(pick.candidate, booksStart, reason)}${before}`)
      }
      booked.set(key, id)
      madeNow.push(pick.candidate)
    }
    ids[pick.rowId] = id
  }
  return ids
}

/** The candidates matching what is typed in the picker's search: number or amount. Their own order stays. */
export function filterPreBooks(candidates: PreBooksCandidate[], query: string, partnerName = ''): PreBooksCandidate[] {
  const q = query.trim().toLowerCase()
  if (!q) return candidates
  if (partnerName && partnerName.toLowerCase().includes(q)) return candidates
  return candidates.filter(c => (c.documentNumber || '').toLowerCase().includes(q) || matchesAmount(q, c.amount))
}
