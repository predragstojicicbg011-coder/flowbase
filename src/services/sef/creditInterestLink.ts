// ─── A bank's interest invoice, linked to its credit instalment ─────────────
//
// Banks send SEF invoices for the interest on credit instalments, and that
// interest is already an expense the day the instalment is paid (the
// CREDIT_INTEREST leg of a credit payment). So such an invoice is not booked:
// it is LINKED to its instalment, which creates no invoice and changes nothing
// in P&L. See supabase/migrations/20261125110000_an_interest_invoice_is_linked_to_its_instalment.sql.
//
// This file ranks the instalments an invoice may be for, proposes one when the
// bank's PIB is remembered on a credit, says the difference between the two
// amounts, and calls the one function that links.
//
// ACROSS CURRENCIES (owner, 2026-11-25). A bank's interest invoice on a
// EUR-indexed loan is issued in dinars. The invoice amount is then converted
// into the credit's currency at the NBS middle rate of the invoice's date --
// FlowBase's own rate source, `getBookRates` -- for the ranking and for the
// stated difference. Without a rate the instalment is still listed, ranked on
// its date alone, and never called a match.
//
// THE WHOLE INSTALMENT (owner, 2026-12-08; docs/superpowers/specs/
// 2026-12-08-faktura-pokriva-celu-ratu-design.md). Some banks bill the
// principal together with the interest on one SEF invoice. Repaying principal
// is not a supply, so that invoice is linked, not booked, exactly like an
// interest invoice. Each instalment is therefore compared with two figures,
// its interest and its whole amount (principal + interest), and the link
// records which one the invoice covers (`sef_inbox.linked_as`, see
// 20261208090000_faktura_banke_pokriva_celu_ratu.sql).

import { fetchAllPages } from '../../utils/fetchAllPages'
import { fmtMoney, fmtNum } from '../../utils/formatters'
import { srDate } from '../currencyService'
import { getBookRates } from '../bookAmounts'

/** Where an instalment stands, as the Krediti page reads it. */
export type PaidState = 'paid' | 'partial' | 'unpaid'

/** One instalment, with the credit it belongs to. */
export interface InstalmentCandidate {
  installmentId: string
  creditId: string
  companyId: string | null
  creditName: string
  bank: string | null
  creditStatus: string
  kind: string
  currency: string
  /** The bank's PIB, remembered on the credit by the first link. */
  lenderPib: string | null
  installmentNo: number
  dueDate: string
  interestAmount: number
  /** The whole instalment, principal plus interest; null when the row does not say. */
  totalAmount: number | null
  paidState: PaidState
}

/** What a linked invoice covers: the instalment's interest, or the whole instalment. */
export type LinkBasis = 'interest' | 'instalment'

/** The figure each basis compares the invoice with. */
export const figureOf = (r: Pick<InstalmentCandidate, 'interestAmount' | 'totalAmount'>, basis: LinkBasis): number | null =>
  basis === 'instalment' ? r.totalAmount : r.interestAmount

/**
 * Whether the instalment's whole amount is known (positive). Without it the
 * whole instalment is never compared, never offered as a basis, and no
 * difference is ever computed against it (fix round 1).
 */
export const hasWholeAmount = (r: Pick<InstalmentCandidate, 'totalAmount'>): r is { totalAmount: number } =>
  typeof r.totalAmount === 'number' && Number.isFinite(r.totalAmount) && r.totalAmount > 0

/** Said where the whole amount would be, when it is not known. */
export const WHOLE_UNKNOWN = 'iznos cele rate (glavnica + kamata) nije poznat'

/** "kamata rate" or "glavnica + kamata rate", as the sentences name the figure. */
export const FIGURE_NAME: Record<LinkBasis, string> = {
  interest: 'kamata rate',
  instalment: 'glavnica + kamata rate',
}

/** What a chooser row says it matches. */
export const MATCH_LABEL: Record<LinkBasis, string> = {
  interest: 'poklapa se sa kamatom',
  instalment: 'poklapa se sa glavnicom + kamatom',
}

/** Said, quietly, wherever the basis is the whole instalment. */
export const PRINCIPAL_NOTE = 'Glavnica nije promet u smislu člana 3 Zakona o PDV-u: faktura je povezana, ne proknjižena.'

/** Reads a stored `linked_as`; anything but 'instalment' is the interest, as the backfill made it. */
export const basisOf = (v: string | null | undefined): LinkBasis => (v === 'instalment' ? 'instalment' : 'interest')

/** What the inbox row says about the invoice. */
export interface InvoiceFacts {
  amount: number | null
  currency: string | null
  companyId: string | null
  /** Delivery, due and sent dates; the nearest one to an instalment counts. */
  dates: (string | null)[]
  supplierPib?: string | null
  /** The day whose NBS rate converts the amount into a credit's currency. */
  rateDate?: string | null
}

/** RSD per 1 unit of each currency on one day, as NBS publishes it. RSD is 1. */
export interface DayRates {
  date: string
  rsdPer: Record<string, number>
}

/** The invoice amount in the credit's currency. */
export interface Conversion {
  /** The invoice amount, converted, to the cent. */
  amount: number
  /** 1 unit of the credit's currency in the invoice's currency (1 EUR = 117,1953 RSD). */
  rate: number
  date: string
}

export interface RankedInstalment extends InstalmentCandidate {
  /** The invoice amount (in the credit's currency) minus the interest, to the cent; NaN when unknown. */
  difference: number
  /** The invoice amount (in the credit's currency) minus the whole instalment, to the cent; NaN when unknown. */
  wholeDifference: number
  /** Set when the currencies differ and the rate is known. */
  converted: Conversion | null
  /** The currencies differ and there is no rate to convert with. */
  rateMissing: boolean
  /** Days from the instalment's due date to the nearest invoice date; null when the invoice has none. */
  days: number | null
  /** The interest or the whole instalment is the invoice amount, within `matchTolerance`. */
  matches: boolean
  /** Which figure matched; the interest when both do (that needs zero principal). Null when neither. */
  matchedBasis: LinkBasis | null
}

/** The difference against the figure of this basis. */
export const differenceOn = (r: Pick<RankedInstalment, 'difference' | 'wholeDifference'>, basis: LinkBasis): number =>
  basis === 'instalment' ? r.wholeDifference : r.difference

/**
 * How far an instalment's interest may be from the invoice amount and still be
 * called the same, in one currency: one cent. Only a match is ever proposed or
 * chosen for him; anything further is linked by his own choice.
 */
export const MATCH_TOLERANCE = 0.01

/**
 * Across currencies the bank converts at its own rate and moment, so a cent is
 * too tight: the converted amount may miss the interest by up to 0,5 % of the
 * interest (never less than a cent). Without this nothing across currencies
 * was ever proposed, and the expense-category proposal took its place, which
 * invites booking the interest a second time.
 */
export const CROSS_CURRENCY_SHARE = 0.005

/**
 * The match tolerance for one figure of this instalment (its interest, or the
 * whole instalment), in the credit's currency: 0,5 % of THAT figure across
 * currencies.
 */
export const matchTolerance = (cross: boolean, figure: number): number =>
  cross ? Math.max(MATCH_TOLERANCE, cents(Math.abs(figure) * CROSS_CURRENCY_SHARE)) : MATCH_TOLERANCE

const DAY_MS = 24 * 60 * 60 * 1000
const cents = (n: number) => Math.round(n * 100) / 100
export const ccyKey = (c: string | null | undefined) => (c || '').trim().toUpperCase()
const digits = (s: string | null | undefined) => (s || '').replace(/\D/g, '')
const dayOf = (d: string | null | undefined): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '')
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN
}

const rsdPerOf = (ccy: string, rates: DayRates | null | undefined): number | null => {
  if (ccy === 'RSD') return 1
  const r = rates?.rsdPer[ccy]
  return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : null
}

/** The invoice amount in another currency at the day's rates, or null without them. */
export function convert(amount: number, from: string | null, to: string | null, rates: DayRates | null | undefined): Conversion | null {
  const f = ccyKey(from)
  const t = ccyKey(to)
  const rf = rsdPerOf(f, rates)
  const rt = rsdPerOf(t, rates)
  if (!rates || rf === null || rt === null) return null
  return { amount: cents(amount * rf / rt), rate: rt / rf, date: rates.date }
}

/** Whether an instalment of this credit needs a rate to compare with the invoice. */
export const needsRate = (invoiceCcy: string | null, creditCcy: string | null): boolean =>
  ccyKey(invoiceCcy) !== ccyKey(creditCcy)

/**
 * The instalments this invoice may be for, best first: the invoice's own
 * company only, active credits unless closed ones are asked for, in any
 * currency.
 *
 * An instalment whose interest OR whole amount matches the invoice comes
 * first. The rest are ordered by the amount missed (the nearer of the two
 * figures), as a share of the invoice, plus the days missed over ninety -- so
 * a 1% miss weighs about as much as nine days. Then the later due date, then
 * the id. A whole amount is compared only when the instalment has one.
 */
export function rankInstalments(
  invoice: InvoiceFacts,
  candidates: InstalmentCandidate[],
  opts: { includeClosed?: boolean; rates?: DayRates | null } = {},
): RankedInstalment[] {
  const amount = invoice.amount === null || invoice.amount === undefined ? null : Number(invoice.amount)
  const dates = invoice.dates.map(dayOf).filter(t => !Number.isNaN(t))
  const ranked: (RankedInstalment & { score: number })[] = []
  for (const c of candidates) {
    if (invoice.companyId && c.companyId !== invoice.companyId) continue
    if (!opts.includeClosed && c.creditStatus !== 'active') continue
    const cross = needsRate(invoice.currency, c.currency)
    const converted = cross && amount !== null ? convert(amount, invoice.currency, c.currency, opts.rates) : null
    const rateMissing = cross && amount !== null && converted === null
    const inCredit = amount === null ? null : cross ? converted?.amount ?? null : amount
    const difference = inCredit === null ? NaN : cents(inCredit - c.interestAmount)
    const hasWhole = hasWholeAmount(c)
    const total = hasWhole ? (c.totalAmount as number) : NaN
    const wholeDifference = inCredit === null || !hasWhole ? NaN : cents(inCredit - total)
    const due = dayOf(c.dueDate)
    const days = dates.length === 0 || Number.isNaN(due)
      ? null
      : Math.min(...dates.map(t => Math.round(Math.abs(t - due) / DAY_MS)))
    const matchesInterest = inCredit !== null && Math.abs(difference) <= matchTolerance(cross, c.interestAmount) + 1e-9
    const matchesWhole = inCredit !== null && hasWhole
      && Math.abs(wholeDifference) <= matchTolerance(cross, total) + 1e-9
    const matchedBasis: LinkBasis | null = matchesInterest ? 'interest' : matchesWhole ? 'instalment' : null
    const nearer = hasWhole ? Math.min(Math.abs(difference), Math.abs(wholeDifference)) : Math.abs(difference)
    const miss = inCredit === null ? 1 : nearer / Math.max(Math.abs(inCredit), 0.01)
    ranked.push({
      ...c, difference, wholeDifference, converted, rateMissing, days,
      matches: matchedBasis !== null, matchedBasis, score: miss + (days ?? 365) / 90,
    })
  }
  ranked.sort((a, b) =>
    Number(b.matches) - Number(a.matches)
    || a.score - b.score
    || b.dueDate.localeCompare(a.dueDate)
    || a.installmentId.localeCompare(b.installmentId))
  return ranked.map(({ score, ...r }) => r)
}

/**
 * The instalment to propose when the invoice's PIB is remembered on an active
 * credit: the best of that credit's (or those credits') instalments, and ONLY
 * when its interest or its whole amount matches the invoice. The same bank
 * sends fee invoices, and a fee proposed as a link would leave P&L; without a
 * match the classification proposal stands. The proposal carries the figure
 * that matched (`matchedBasis`).
 */
export function proposeInstalment(
  invoice: InvoiceFacts, candidates: InstalmentCandidate[], rates?: DayRates | null,
): RankedInstalment | null {
  const theirs = rememberedCredits(invoice, candidates)
  if (theirs.length === 0) return null
  const best = rankInstalments(invoice, theirs, { rates })[0]
  return best && best.matches ? best : null
}

/** The instalments of active credits that remember this invoice's PIB. */
export function rememberedCredits(invoice: InvoiceFacts, candidates: InstalmentCandidate[]): InstalmentCandidate[] {
  const pib = digits(invoice.supplierPib)
  if (!pib) return []
  return candidates.filter(c => c.creditStatus === 'active' && digits(c.lenderPib) === pib)
}

/**
 * "faktura 262,01 EUR, kamata rate 258,00 EUR, razlika 4,01 EUR", and across
 * currencies "faktura 30.705,92 RSD ≈ 262,01 EUR po srednjem kursu NBS za
 * 28.11.2026. (1 EUR = 117,1953 RSD), kamata rate 262,01 EUR, bez razlike".
 * With the whole instalment as the basis the figure is "glavnica + kamata
 * rate 1.262,01 EUR".
 */
export function differenceSentence(
  invoice: { amount: number; currency: string | null },
  r: Pick<RankedInstalment, 'interestAmount' | 'totalAmount' | 'currency' | 'converted'>,
  rateDate?: string | null,
  basis: LinkBasis = 'interest',
): string {
  const ic = ccyKey(invoice.currency) || ccyKey(r.currency)
  const cc = ccyKey(r.currency)
  // No whole amount to measure against: say so, and compute nothing.
  if (basis === 'instalment' && !hasWholeAmount(r)) {
    return `faktura ${fmtMoney(invoice.amount, ic)}; ${WHOLE_UNKNOWN}, pa razlika nije izračunata`
  }
  const figure = figureOf(r, basis) as number  // known: the unknown whole amount returned above
  const named = `${FIGURE_NAME[basis]} ${fmtMoney(figure, cc)}`
  if (ic === cc) {
    const diff = cents(invoice.amount - figure)
    const head = `faktura ${fmtMoney(invoice.amount, ic)}, ${named}`
    return Math.abs(diff) < 0.005 ? `${head}, bez razlike` : `${head}, razlika ${fmtMoney(diff, cc)}`
  }
  if (!r.converted) {
    return `faktura ${fmtMoney(invoice.amount, ic)}, ${named}; kurs NBS`
      + `${rateDate ? ` za ${srDate(rateDate)}` : ''} nije dostupan, pa razlika nije izračunata`
  }
  const diff = cents(r.converted.amount - figure)
  const head = `faktura ${fmtMoney(invoice.amount, ic)} ≈ ${fmtMoney(r.converted.amount, cc)} po srednjem kursu NBS`
    + ` za ${srDate(r.converted.date)} (1 ${cc} = ${fmtNum(r.converted.rate, 4)} ${ic}), ${named}`
  if (Math.abs(diff) < 0.005) return `${head}, bez razlike`
  const within = Math.abs(diff) <= matchTolerance(true, figure) + 1e-9
  return `${head}, razlika ${fmtMoney(diff, cc)}`
    + (within ? ` (u okviru tolerancije preračuna od ${fmtMoney(matchTolerance(true, figure), cc)})` : '')
}

/** The names of the active credits that remember this invoice's PIB, once each. */
export function rememberedCreditNames(invoice: InvoiceFacts, candidates: InstalmentCandidate[]): string[] {
  return Array.from(new Set(rememberedCredits(invoice, candidates).map(c => c.creditName)))
}

/**
 * Said instead of the expense-category proposal when the supplier's PIB is
 * remembered on a credit but no instalment's interest, nor any whole
 * instalment, matches the amount: a
 * category proposal there invites "Otvori i proknjiži" on what may be interest
 * already booked with the instalment.
 */
export function rememberedSentence(names: string[], rate?: { missing: boolean; date?: string | null }): string {
  const list = names.map(n => `„${n}“`).join(', ')
  const why = rate?.missing
    ? `ali kurs NBS${rate.date ? ` za ${srDate(rate.date)}` : ''} još nije dostupan, pa iznosi nisu upoređeni`
    : 'ali se iznos ne poklapa ni sa kamatom ni sa glavnicom + kamatom nijedne rate'
  return `PIB ovog dobavljača je zapamćen na ${names.length > 1 ? 'kreditima' : 'kreditu'} ${list}, ${why}. `
    + 'Ako je ovo kamata, povežite je sa ratom; ako je provizija ili druga usluga banke, proknjižite je.'
}

/** Whether a remembered credit is in another currency and its rate is not in hand (loading or missing). */
export function rememberedRateMissing(invoice: InvoiceFacts, candidates: InstalmentCandidate[], rates: DayRates | null | undefined): boolean {
  return invoice.amount !== null && invoice.amount !== undefined
    && rememberedCredits(invoice, candidates).some(c => needsRate(invoice.currency, c.currency) && !convert(1, invoice.currency, c.currency, rates))
}

/** Whether the chosen instalment's figure on this basis is not the amount to the cent (or cannot be compared). */
export function differs(
  invoiceAmount: number | null, r: Pick<RankedInstalment, 'difference' | 'wholeDifference'>, basis: LinkBasis = 'interest',
): boolean {
  const d = differenceOn(r, basis)
  return invoiceAmount === null || !Number.isFinite(d) || Math.abs(d) >= 0.005
}

// ─── Reading and writing ────────────────────────────────────────────────────

interface ReadClient {
  from(table: string): any
}

const paidStateOf = (status: string, paidAmount: number): PaidState =>
  status === 'paid' ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid'

/** Every instalment of every credit, joined to its credit. */
export async function loadInstalmentCandidates(client: ReadClient): Promise<InstalmentCandidate[]> {
  const [credits, installments] = await Promise.all([
    fetchAllPages<any>((from, to) => client.from('credits')
      .select('id, company_id, name, bank, currency, status, kind, lender_pib')
      .order('id').range(from, to)),
    fetchAllPages<any>((from, to) => client.from('credit_installments')
      .select('id, credit_id, installment_no, due_date, interest_amount, total_amount, status, paid_amount')
      .order('credit_id').order('installment_no').order('id').range(from, to)),
  ])
  const byId = new Map<string, any>(credits.map(c => [c.id, c]))
  const out: InstalmentCandidate[] = []
  for (const i of installments) {
    const c = byId.get(i.credit_id)
    if (!c) continue
    out.push({
      installmentId: i.id,
      creditId: c.id,
      companyId: c.company_id ?? null,
      creditName: c.name,
      bank: c.bank ?? null,
      creditStatus: c.status,
      kind: c.kind || 'annuity',
      currency: c.currency || 'RSD',
      lenderPib: c.lender_pib ?? null,
      installmentNo: Number(i.installment_no),
      dueDate: i.due_date,
      interestAmount: Number(i.interest_amount) || 0,
      // Null stays null: an unknown whole amount is never read as zero.
      totalAmount: i.total_amount === null || i.total_amount === undefined || i.total_amount === ''
        || !Number.isFinite(Number(i.total_amount)) ? null : Number(i.total_amount),
      paidState: paidStateOf(i.status, Number(i.paid_amount) || 0),
    })
  }
  return out
}

/** The NBS rates of one day, as `rankInstalments` takes them. Throws "Kurs NBS nije dostupan za …". */
export async function loadDayRates(date: string): Promise<DayRates> {
  const r = await getBookRates(date)
  return { date, rsdPer: { RSD: 1, EUR: r.eurRate, USD: r.usdRate } }
}

/** Links the inbox row to the instalment, saying what it covers. Throws the function's own sentence. */
export async function linkToInstalment(
  client: { rpc(fn: string, args: Record<string, unknown>): any },
  rowId: string,
  installmentId: string,
  linkedAs: LinkBasis = 'interest',
): Promise<void> {
  const { error } = await client.rpc('sef_inbox_link_installment',
    { p_id: rowId, p_installment_id: installmentId, p_linked_as: linkedAs })
  if (error) throw new Error(error.message)
}
