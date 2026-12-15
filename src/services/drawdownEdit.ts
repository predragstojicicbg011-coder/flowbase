// ─── A drawdown typed or corrected in the transaction dialog ────────────────
//
// A drawdown on a revolving line ("povlačenje") is money arriving in an
// account: a direct revenue row on the loan stream, with a `draw` movement
// recorded BESIDE it and carrying its id (`credit_movements.transaction_id`).
// Bank statement and Bulk import have always recorded one that way; this file
// is what the transaction dialog needs to do the same, and to correct one
// later. Ported from Mintflow (c3245e1, a624fd7).
//
// Pure: no React, no Supabase. The dialog reads, weighs and writes; this says
// what a save has to do to the movement a row carries, and the sentences that
// are said about it.
//
// ── A movement is never updated ──────────────────────────────────────────────
//
// UPDATE on `credit_movements` is granted to nobody: a movement is three facts,
// and changing any of them is a different movement. So a corrected drawdown is
// the old one removed and the new one recorded -- the same two acts, each
// exactly as its own path does it.

import { balanceSeries, type CreditMovement } from './creditMovements'
import { checkCreditCurrency, payableInCreditCurrency, type PaymentBook } from './creditPayment'
import { REVENUE_STREAM } from './revenueStreams'
import { srDate } from './sef/archiveClient'
import { fmtMoney } from '../utils/formatters'

/** A `draw` movement a saved row carries, as read by its `transaction_id`. */
export interface CarriedDraw {
  id: string
  credit_id: string
  /** 'YYYY-MM-DD'. */
  moved_on: string
  kind: 'draw'
  /** `numeric`: a string off the wire. */
  amount: number | string
}

/** The drawdown the form now asks for, in the line's own money. */
export interface WantedDraw {
  credit_id: string
  moved_on: string
  amount: number
}

export type DrawdownPlan =
  | { kind: 'none' }
  | { kind: 'record'; wanted: WantedDraw }
  | { kind: 'keep'; carried: CarriedDraw }
  | { kind: 'remove'; carried: CarriedDraw }
  | { kind: 'replace'; carried: CarriedDraw; wanted: WantedDraw }
  | { kind: 'refuse'; reason: string }

/**
 * A row is a drawdown only as Bulk import books one (its `drawdownOf`): Direct,
 * Revenue, on the loan stream ('Krediti'). The same condition, so a row entered
 * here and a row imported from a statement are the same kind of row.
 */
export function isDrawdownShape(txType: string, subtype: string, stream: string): boolean {
  return txType === 'direct' && subtype === 'revenue' && stream === REVENUE_STREAM.loans
}

/**
 * What the line moves by, in ITS OWN money, to the cent: Bulk import's rule,
 * which is also the principal repayment's (`payableInCreditCurrency`). The
 * row's dinar book figure for a dinar line, its euro book figure for a euro
 * one; the row's own amount is never written as the line's. A line with no
 * currency is a dinar line. A currency the books cannot price throws
 * (`UnsupportedCreditCurrencyError`), naming the line.
 */
export function drawdownAmount(
  line: { currency: string | null | undefined; name?: string | null },
  book: PaymentBook,
): number {
  const ccy = checkCreditCurrency(line.currency || 'RSD', line.name ?? undefined)
  return Math.round(payableInCreditCurrency(ccy, book) * 100) / 100
}

const cents = (n: number | string) => Math.round(Number(n) * 100)

export const MANY_DRAWS = 'Ova transakcija nosi više od jednog povlačenja sa revolving linije, '
  + 'pa se njeno povlačenje ovde ne može menjati. Pogledajte kretanja linije na stranici Krediti.'

/**
 * What saving this row does to the drawdown it carries.
 *
 * `carried` is every `draw` movement whose `transaction_id` is the row, read at
 * the save; `wanted` is the drawdown the form asks for, or null when the row
 * is not one (another type, subtype or stream, or "Nije povlačenje").
 *
 * The same line, day and amount to the cent is KEPT: nothing is written, and a
 * second save of a row whose earlier save stopped after its movement finds it
 * rather than recording it twice. Anything else that differs is REPLACED.
 * More than one carried is not a shape any writer produces, and is refused
 * rather than guessed at.
 */
export function planDrawdown(carried: CarriedDraw[], wanted: WantedDraw | null): DrawdownPlan {
  if (carried.length > 1) return { kind: 'refuse', reason: MANY_DRAWS }
  const held = carried[0]
  if (!held) return wanted ? { kind: 'record', wanted } : { kind: 'none' }
  if (!wanted) return { kind: 'remove', carried: held }
  if (held.credit_id === wanted.credit_id && held.moved_on === wanted.moved_on
    && cents(held.amount) === cents(wanted.amount)) {
    return { kind: 'keep', carried: held }
  }
  return { kind: 'replace', carried: held, wanted }
}

const amt = (n: number | string, currency: string | null | undefined) => fmtMoney(Number(n), currency || 'RSD')
/** A date as the glossary writes one, with its closing period: „08.10.2026.“ */
const day = (iso: string) => `${srDate(iso)}.`

/**
 * Why a drawdown may not be taken off its line, or null when it may.
 *
 * `after` is the line's ledger as it would stand once the save is done: the
 * drawdown taken out (and, where it is replaced on the same line, the new one
 * put in). Taking a draw off lowers the balance from its own date on, so a
 * repayment recorded after it can be left repaying money the line never
 * drew -- a negative debt, which nothing in the database refuses on a delete.
 * The balance is a step function, so the drawdown's own date and every later
 * movement date are enough; the first that goes below zero is named.
 *
 * `before`, the ledger as it stands now, spares a line that already owed less
 * than nothing on some date from older data: a change there is refused only
 * where it leaves the balance lower than it already was. Without it, any
 * balance below zero refuses.
 */
export function refuseTakingOff(
  after: CreditMovement[],
  taken: { moved_on: string; amount: number | string },
  line: { name: string; currency: string | null | undefined },
  how: 'removed' | 'changed',
  before?: CreditMovement[],
): string | null {
  const dates = Array.from(new Set([
    taken.moved_on,
    ...[...after, ...(before || [])].map(m => m.moved_on).filter(d => d > taken.moved_on),
  ])).sort()
  const balances = balanceSeries(after, dates)
  const was = before ? balanceSeries(before, dates) : null
  const broken = balances.findIndex((b, i) => cents(b) < 0 && (!was || cents(b) < cents(was[i])))
  if (broken < 0) return null
  return `${line.name}: stanje duga linije bi na dan ${day(dates[broken])} bilo ${amt(balances[broken], line.currency)} `
    + `kada se ${how === 'removed' ? 'ukloni' : 'izmeni'} povlačenje od ${amt(taken.amount, line.currency)} `
    + `od ${day(taken.moved_on)} Povraćaj upisan posle njega troši novac koji je ono povuklo. Ništa nije sačuvano.`
}

/**
 * The question asked before a drawdown is taken off its line, on the first
 * press. Pressing again is the answer, as it is for an identical movement.
 */
export function removalQuestion(name: string, carried: CarriedDraw, currency: string | null | undefined): string {
  return `${name}: ova transakcija nosi povlačenje od ${amt(carried.amount, currency)} na dan `
    + `${day(carried.moved_on)}, a kako sada glasi više nije povlačenje. Čuvanjem se to povlačenje uklanja `
    + 'sa linije i plan otplate kamate linije se ponovo obračunava. Ništa nije sačuvano — pritisnite '
    + '„Sačuvaj izmene“ ponovo da ga uklonite.'
}

/** What a removal did, for the success screen. */
export function removedNote(name: string, carried: CarriedDraw, currency: string | null | undefined): string {
  return `${name}: povlačenje od ${amt(carried.amount, currency)} na dan ${day(carried.moved_on)} je uklonjeno.`
}

export const NOT_AN_ACTIVE_LINE = 'Linija sa koje ova stavka povlači nije aktivna revolving linija. Ništa nije sačuvano.'

/**
 * A drawdown asked for in a save the drawdown step does not handle: one that
 * moves the row between tables, takes the place of a linked credit payment, or
 * turns a credit payment's bank line into another type. Those saves have undo
 * paths of their own, and a movement recorded in the middle of one would have
 * none.
 */
export const DRAWDOWN_ON_A_MOVE = 'Ovo čuvanje premešta stavku u drugu tabelu, ili otplatu kredita ili njen '
  + 'red izvoda pretvara u drugi tip, pa se povlačenje ne može upisati u istom čuvanju. Prvo je sačuvajte '
  + 'sa „Nije povlačenje“, pa je otvorite ponovo i izaberite liniju. Ništa nije sačuvano.'

/** A line asked for from Krediti that is not an active revolving line, or not there at all. */
export const LINE_NOT_FOUND = 'Ta revolving linija nije pronađena.'

const bare = (said: string) => String(said).trim().replace(/\.+$/, '')

/**
 * A saved row whose drawdown could not be read when it opened. Saved as it
 * stands, the form would read "Nije povlačenje" and the save would offer to
 * take the drawdown off; so it is not saved here until it is opened again.
 */
export function carriedUnread(why: string): string {
  return `Povlačenje ove stavke nije moglo da se pročita (${bare(why)}), pa se ona ovde ne može sačuvati: `
    + 'zatvorite dijalog i ponovo otvorite stavku.'
}

/**
 * On a posted row the movement is written first; this is said when the row
 * after it was not saved. Pressing again is safe: the save reads what the row
 * carries again, finds the movement as the form now asks for it, and saves only
 * the row.
 */
export function savedBeforeTheRow(
  name: string,
  what: 'recorded' | 'removed' | 'changed',
  draw: { moved_on: string; amount: number | string },
  currency: string | null | undefined,
): string {
  const again = 'pre nego što je stavka mogla da se sačuva — pritisnite „Sačuvaj izmene“ ponovo da se sačuva stavka'
  const once = '; povlačenje se neće upisati dvaput'
  if (what === 'changed') {
    return `${name}: povlačenje JE izmenjeno na ${amt(draw.amount, currency)} na dan ${day(draw.moved_on)} `
      + `${again}${once}.`
  }
  return `${name}: povlačenje od ${amt(draw.amount, currency)} na dan ${day(draw.moved_on)} JE `
    + `${what === 'recorded' ? 'upisano' : 'uklonjeno'} ${again}${what === 'recorded' ? once : ''}.`
}

/**
 * A corrected drawdown is the old one removed and the new one recorded. When
 * the second stops, the first stands: said as the re-post of a credit payment
 * says it, and the next press records it, because the row then carries none.
 */
export function notRecordedAfterRemoval(
  oldName: string, carried: CarriedDraw, oldCurrency: string | null | undefined,
  newName: string, why: string,
): string {
  // The insert was in flight when it failed: the movement may be on file. Not
  // said as missing -- the next press reads what the row carries, and finds
  // it if it landed.
  if (/ne zna se da li je kretanje upisano/.test(why)) {
    return `${oldName}: povlačenje od ${amt(carried.amount, oldCurrency)} na dan ${day(carried.moved_on)} je `
      + `uklonjeno, a za novo povlačenje (${newName}): ${bare(why)}. Ništa drugo nije sačuvano — pritisnite `
      + '„Sačuvaj izmene“ ponovo: čuvanje ponovo čita povlačenje ove stavke, pa ga neće upisati dvaput.'
  }
  return `${oldName}: povlačenje od ${amt(carried.amount, oldCurrency)} na dan ${day(carried.moved_on)} je `
    + `uklonjeno, a novo povlačenje (${newName}) nije upisano: ${bare(why)}. Ništa drugo nije sačuvano — `
    + 'pritisnite „Sačuvaj izmene“ ponovo da ga upišete; od starog povlačenja nije ostalo ništa što bi trebalo poništiti.'
}

/**
 * A drawdown that could not be taken off its line, which is the first write of
 * the save: nothing else was written.
 */
export function notRemoved(name: string, carried: CarriedDraw, currency: string | null | undefined, why: string): string {
  return `${name}: povlačenje od ${amt(carried.amount, currency)} na dan ${day(carried.moved_on)} nije moglo `
    + `da se ukloni (${bare(why)}). Ništa nije sačuvano.`
}

/** A rate as the form holds it ('' when empty) or as the row was read (null), as a number or null. */
const rateOf = (r: number | string | null | undefined): number | null => {
  if (r === null || r === undefined || String(r).trim() === '') return null
  const n = Number(r)
  return Number.isFinite(n) ? n : null
}
const sameRate = (a: number | string | null | undefined, b: number | string | null | undefined) => {
  const x = rateOf(a)
  const y = rateOf(b)
  return x === null || y === null ? x === y : Math.abs(x - y) < 1e-9
}

/**
 * The drawdown a saved row carries, as the save should ask for it when nothing
 * that defines it changed since the dialog opened: the same line, and the row's
 * date, amount, currency and book rates as they were read. Then it is the
 * movement on file, to the cent, and the save keeps it -- not a fresh
 * conversion of it, which a rounding in the book figures could read a cent
 * apart and so remove, record again and reprice for a note corrected.
 *
 * The RATES are FlowBase's addition to Mintflow's rule. A drawdown moves its
 * line by the row's BOOK figure in the line's currency, and that figure is the
 * amount at the row's own rates: a rate corrected on a euro row against a dinar
 * line changes what the line drew, so it is weighed again.
 *
 * Null when anything did change, or there is nothing to keep: the save then
 * weighs the drawdown afresh.
 */
export function keptAsOpened(
  carried: CarriedDraw | null,
  opened: {
    transaction_date: string | null | undefined
    amount: number | string | null | undefined
    currency: string | null | undefined
    exchange_rate?: number | string | null
    eur_rate?: number | string | null
  } | null,
  now: { creditId: string; date: string; amount: string; currency: string; exchangeRate?: string; eurRate?: string },
): WantedDraw | null {
  if (!carried || !opened) return null
  const sameAmount = opened.amount != null && now.amount.trim() !== ''
    && cents(Math.abs(Number(now.amount))) === cents(Math.abs(Number(opened.amount)))
  if (now.creditId !== carried.credit_id || now.date !== (opened.transaction_date || '')
    || !sameAmount || now.currency !== (opened.currency || '')
    || !sameRate(now.exchangeRate, opened.exchange_rate) || !sameRate(now.eurRate, opened.eur_rate)) return null
  return { credit_id: carried.credit_id, moved_on: carried.moved_on, amount: Number(carried.amount) }
}
