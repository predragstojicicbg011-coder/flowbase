// ─── Indebtedness, month by month, from the credit book ─────────────────────
//
// What the home page draws under "Zaduženost": per month of the period, what
// the bank lent, what fell due (principal and interest, and how much of it was
// paid), and how much principal was still owed at the end of the month.
//
// FROM THE CREDIT BOOK, NOT THE LEDGER. `credits` and `credit_installments`
// say what was borrowed and what the bank scheduled, so the chart is there
// for a company that has entered its credits and booked no statement yet. The
// ledger's view of the same loans — drawdowns booked as revenue, principal
// booked as cost — is on the cards above, from homeLedgerFigures.
//
// THE TWO KINDS ARE READ THE WAY THE CREDITS PAGE READS THEM, by the same
// functions, so the two pages cannot tell two stories:
//
//   an annuity   the bank's schedule, from `credit_installments`
//   a revolving  DERIVED from the tranche by `revolvingSchedule` — interest
//                accrued day by day on the balance its movements give, at
//                margin + benchmark, billed monthly; the balance at maturity.
//                Never read back from generated instalments for what is due,
//                because counting both would double the line (see Credits.tsx).
//                Generated instalments that were PAID do say what was paid.
//
// WHAT IS OWED AT A POINT is the principal not yet paid by then. For a month
// that has ended the point is its last day; for the current month it is today
// — an instalment due on the 20th has not reduced the debt on the 5th. An
// instalment that fell due and was not paid is still owed.
//
// A REVOLVING LINE'S BALANCE COMES FROM ITS MOVEMENTS, PER MONTH (Mintflow
// aed394f, f1d6cb6). The column beside them — `credits.principal_amount`,
// which a trigger keeps equal to their net (20261204090000) — is right today
// and wrong for every month behind a draw or a repayment, and this chart draws
// history. So a line with movements on file is read from them alone, through
// `balanceSeries` — `balanceOn` for many dates at once, the function the
// Credits page and the daily interest accrual answer with; its draws are the drawn bars and its repayments are
// principal repaid in the period. A line with NO movement at all is one whose
// records escaped both the seed and the dialog that writes an opening draw,
// and the honest answer for it is the column, exactly as this chart drew every
// line before the movements existed.
//
// IN THE DISPLAY CURRENCY, converted the way the Credits page converts: at
// today's NBS rate, through a function the page hands over. A credit that
// cannot be converted is left out of every figure and named, never guessed.
// Because the rate is today's, a converted line can move with the rate; the
// page says so whenever a credit was converted.
//
// Every limit of the figures is said in a note, in Serbian, ready to print.
//
// Pure: no React, no Supabase.

import { revolvingSchedule, rateOn, dueDateIn, type RateReset } from './revolvingCredit'
// ONE DEFINITION OF WHAT THE MOVEMENTS ADD UP TO, and it is not in this file:
// a figure here and a figure on the Credits page cannot be two
// implementations that drift apart.
import { balanceSeries, type CreditMovement } from './creditMovements'
import { addMonths } from './debtSchedule'
import { round2 } from './bookAmounts'

export interface HomeCredit {
  id: string
  company_id: string | null
  name: string
  kind?: 'annuity' | 'revolving' | null
  currency: string | null
  /** `numeric` may arrive as text. */
  principal_amount: number | string
  disbursement_date: string | null
  maturity_date?: string | null
  rate_margin?: number | string | null
  status?: string | null
  /** 360 or 365, for a revolving line's daily interest; 365 when absent. */
  day_count?: number | string | null
}

/**
 * A `credit_movements` row, as the home page reads it for every revolving
 * line at once.
 *
 * `credit_id` is REQUIRED here where `CreditMovement` leaves it optional: the
 * movements of every line arrive in one list, and a row that did not say which
 * line it belongs to would be a repayment applied to whichever line came first.
 */
export interface HomeMovement extends CreditMovement {
  credit_id: string
}

export interface HomeInstalment {
  credit_id: string
  due_date: string
  principal_amount: number | string | null
  interest_amount: number | string | null
  status: string | null
  paid_date?: string | null
}

/** An amount in a credit's currency, in the display currency; null when it cannot be. */
export type ToShown = (amount: number, currency: string) => number | null

export interface DebtMonth {
  month: string
  /** What the bank lent this month: credits disbursed in it. */
  drawn: number
  /** What fell due this month, by the schedule. */
  principalDue: number
  interestDue: number
  /** Of instalments due this month, what is marked paid. */
  principalPaid: number
  interestPaid: number
  /** Principal still owed at the end of the month — for the current month, today. */
  balance: number
}

export interface HomeDebt {
  /** One per month of the period that has begun, in order. */
  months: DebtMonth[]
  drawn: number
  principalDue: number
  interestDue: number
  principalPaid: number
  interestPaid: number
  /**
   * Principal repaid in the period, by the day the money left (paid_date, or
   * the due date when none was recorded). Unlike `principalPaid`, which splits
   * what fell due in a month, this is the figure that agrees with the balance:
   * drawn − repaid = the change in what is owed.
   */
  principalRepaidInPeriod: number
  /** The balance of the last month: owed at the end of the period. */
  owedAtEnd: number
  /** False when there is no credit in scope at all: no book, not a debt of zero. */
  hasBook: boolean
  /**
   * Why no figure can be given although there is a book: nothing in it could
   * be converted to the display currency. Null otherwise. When set, the
   * figures above are not a debt of zero and must not be shown as one.
   */
  notConverted: string | null
  notes: string[]
}

const num = (v: number | string | null | undefined): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

const lastDayOf = (month: string): string => {
  const [y, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}

/** The day a month is measured on: its last day, or today for the current month. */
const pointOf = (month: string, today: string): string =>
  month >= today.slice(0, 7) ? today : lastDayOf(month)

const isPaid = (i: HomeInstalment) => i.status === 'paid'
/** When a paid instalment's money left: its paid date, or its due date when none was recorded. */
const paidOn = (i: HomeInstalment) => i.paid_date || i.due_date

const names = (xs: string[]) => Array.from(new Set(xs)).sort((a, b) => a.localeCompare(b, 'sr')).join(', ')

export function homeDebt(input: {
  credits: readonly HomeCredit[]
  instalments: readonly HomeInstalment[]
  /** Benchmark history per revolving credit id. */
  resets: Readonly<Record<string, RateReset[]>>
  /**
   * Every revolving line's draws and repayments. Absent or empty means no line
   * has any, and each is then read off its column — which is what this chart
   * drew before the movements existed, not a book of lines that owe nothing.
   * A failed read must therefore never arrive here as an empty list: the
   * page throws instead and says the book could not be read.
   */
  movements?: readonly HomeMovement[]
  months: readonly string[]
  today: string
  /** null: every company. */
  companyId: string | null
  toShown: ToShown
  /** The display currency's code, to tell which credits were converted. */
  currency: string
}): HomeDebt {
  const { today, toShown } = input
  const months = input.months.filter(m => m <= today.slice(0, 7))
  const inScope = input.credits.filter(c => !input.companyId || c.company_id === input.companyId)

  const curOf = (c: HomeCredit) => (c.currency || 'RSD').toUpperCase()
  const convertible = inScope.filter(c => toShown(1, curOf(c)) !== null)
  const unconverted = inScope.filter(c => toShown(1, curOf(c)) === null)
  const shown = (c: HomeCredit, amount: number) => toShown(amount, curOf(c)) ?? 0

  const byCredit = new Map<string, HomeInstalment[]>()
  for (const i of input.instalments) {
    const list = byCredit.get(i.credit_id)
    if (list) list.push(i)
    else byCredit.set(i.credit_id, [i])
  }

  // The movements, by the line they belong to. Only a revolving line's are
  // ever looked up, so a stray row on an annuity moves nothing.
  const ledgers = new Map<string, CreditMovement[]>()
  for (const m of input.movements || []) {
    const list = ledgers.get(m.credit_id)
    if (list) list.push(m)
    else ledgers.set(m.credit_id, [m])
  }

  const out: DebtMonth[] = months.map(month => ({
    month, drawn: 0, principalDue: 0, interestDue: 0, principalPaid: 0, interestPaid: 0, balance: 0,
  }))
  const at = new Map(out.map(m => [m.month, m]))

  const noSchedule: string[] = []
  const unpriced: string[] = []
  const noMaturity: string[] = []
  const pastMaturity: string[] = []
  /** Revolving lines whose opening balance is carried back for want of a draw date. */
  const noStart: string[] = []
  /** Revolving lines with a principal paid by instalment that their movements do not show. */
  const unrecordedRepay: string[] = []
  /** Credits no longer active that were treated as settled, with the word for why. */
  const settledNames: { name: string; word: string }[] = []
  let converted = false
  let repaidInPeriod = 0
  const periodFrom = months.length > 0 ? `${months[0]}-01` : ''
  const periodTo = months.length > 0 ? pointOf(months[months.length - 1], today) : ''

  for (const c of convertible) {
    const principal = num(c.principal_amount)
    const own = byCredit.get(c.id) || []
    const revolving = c.kind === 'revolving'
    if (curOf(c) !== input.currency.toUpperCase()) converted = true
    const disbursed = c.disbursement_date || ''

    // ── A revolving line's movements, when it has any ──
    //
    // A LINE WITH A LEDGER IS ITS LEDGER: `principal_amount`,
    // `disbursement_date` and `maturity_date` decide nothing for its balance.
    // The column is today's net, so read for a past month it erases the months
    // a line repaid in full really owed in; a maturity passed with no
    // repayment recorded is a figure moving with no record behind it; and a
    // disbursement date later than a draw would zero a month the money was
    // out in. Where the two disagree the dated record is what happened.
    //
    // THE ONE THING THE COLUMN STILL DECIDES IS WHERE THE LEDGER STARTS, by
    // being ABSENT. The seed dated the opening draw of a line with no
    // disbursement date by a guess — the earliest date the row knew — so read
    // literally such a line owes nothing before the day it was typed in and
    // then appears from nowhere. Its opening movements are carried back to
    // before the window instead, which is the answer this file has always
    // given for an unknown start (owed from the start of the window), and a
    // note says the left of that line is an assumption. Carried back, they are
    // not a draw inside the window either, and the interest runs on them from
    // its start, so the bars, the line and the interest tell one story.
    const ownLedger = revolving ? ledgers.get(c.id) || [] : []
    const ledger = ownLedger.length > 0
    let moves: CreditMovement[] = ownLedger
    if (ledger && !disbursed) {
      const opened = ownLedger.reduce((d, m) => (m.moved_on < d ? m.moved_on : d), ownLedger[0].moved_on)
      const carry = `${addMonths(months[0] || today.slice(0, 7), -1)}-01`
      if (carry < opened) moves = ownLedger.map(m => (m.moved_on === opened ? { ...m, moved_on: carry } : m))
    }
    if (revolving && !disbursed && (!c.status || c.status === 'active')) noStart.push(c.name)

    // ── A credit no longer active ──
    // Closed or restructured: it owes nothing from its last recorded payment
    // on — a restructured loan's remaining instalments are the new loan's
    // business, and counting both doubles the debt. With no payment recorded
    // at all it owes nothing at any point. Either way it was still drawn.
    // A revolving line's movements are recorded payments too: it owes what
    // they say up to its last event, instalment or movement, and nothing
    // after. A closed line whose only movement is the seeded opening draw
    // therefore owes nothing at any point, as it did before the seed.
    const active = !c.status || c.status === 'active'
    const lastPaid = [...own.filter(isPaid).map(paidOn), ...moves.map(m => m.moved_on)].sort().pop() || ''
    const settledFrom: string | null = active ? null : lastPaid
    const isSettledAt = (point: string) => settledFrom !== null && point >= settledFrom
    const afterSettled = (date: string) => settledFrom !== null && date > settledFrom
    let settledMattered = false

    for (const i of own) {
      if (!isPaid(i)) continue
      const when = paidOn(i)
      if (when >= periodFrom && when <= periodTo) repaidInPeriod += shown(c, num(i.principal_amount))
    }

    // ── Drawn, and repaid by movement ──
    // A line's draws are drawn in the month they were made, and its
    // repayments are principal repaid in the period, so that drawn less
    // repaid is the change in what the line owes. A repayment is never also a
    // paid instalment: the statement and the transaction write a `repay`
    // movement only for money that closed no instalment.
    if (ledger) {
      for (const mv of moves) {
        const amount = num(mv.amount)
        if (mv.moved_on > today) continue
        if (mv.kind === 'draw') {
          const m = at.get(mv.moved_on.slice(0, 7))
          if (m) m.drawn += shown(c, amount)
        } else if (mv.moved_on >= periodFrom && mv.moved_on <= periodTo) {
          repaidInPeriod += shown(c, amount)
        }
      }
    } else if (disbursed && disbursed <= today) {
      const m = at.get(disbursed.slice(0, 7))
      if (m) m.drawn += shown(c, principal)
    }

    // ── Paid, from the instalments marked paid, in the month they were due ──
    for (const i of own) {
      if (!isPaid(i)) continue
      const m = at.get(i.due_date.slice(0, 7))
      if (!m) continue
      m.principalPaid += shown(c, num(i.principal_amount))
      m.interestPaid += shown(c, num(i.interest_amount))
    }

    // ── Due ──
    if (!revolving) {
      if (own.length === 0 && principal > 0 && active) noSchedule.push(c.name)
      for (const i of own) {
        if (!isPaid(i) && afterSettled(i.due_date)) continue
        const m = at.get(i.due_date.slice(0, 7))
        if (!m) continue
        m.principalDue += shown(c, num(i.principal_amount))
        m.interestDue += shown(c, num(i.interest_amount))
      }
    } else if (!c.maturity_date) {
      if (active) noMaturity.push(c.name)
    } else {
      const fromMonth = disbursed ? addMonths(disbursed.slice(0, 7), 1) : (months[0] || today.slice(0, 7))
      const margin = c.rate_margin === null || c.rate_margin === undefined ? null : num(c.rate_margin)
      const resets = input.resets[c.id] || []
      // The interest follows the balance: accrued day by day on what the
      // movements say was owed that day (revolvingCredit.accruedInterest),
      // and what falls due at maturity is what they say is owed then. With no
      // movement the schedule prices the column flat, as it always did.
      const rows = revolvingSchedule({
        principal, margin, resets, fromMonth, maturity: c.maturity_date,
        billingDay: Number(disbursed.slice(8, 10)) || undefined,
        movements: moves,
        dayCount: c.day_count === null || c.day_count === undefined ? 365 : Number(c.day_count),
      })
      const atMaturity = ledger ? Math.max(0, balanceSeries(moves, [c.maturity_date])[0]) : principal
      const due = rows.length > 0
        ? rows
        : [{ due_date: c.maturity_date, principal_amount: atMaturity, interest_amount: 0 }]
      if (active && rows.length === 0 && fromMonth <= c.maturity_date.slice(0, 7)
        && rateOn(margin, resets, dueDateIn(fromMonth, 28)) === null) unpriced.push(c.name)
      for (const r of due) {
        if (afterSettled(r.due_date)) continue
        const m = at.get(r.due_date.slice(0, 7))
        if (!m) continue
        m.principalDue += shown(c, r.principal_amount)
        m.interestDue += shown(c, r.interest_amount)
      }
    }

    // ── Owed at each month's measuring point ──
    const points = out.map(m => pointOf(m.month, today))
    // One sweep for every month, by the function the Credits page uses.
    const fromLedger = ledger ? balanceSeries(moves, points) : []
    out.forEach((m, k) => {
      const point = points[k]
      let owed: number
      if (ledger) {
        // CLAMPED HERE AND NOT IN `balanceOn`, which refuses to clamp on
        // purpose: on the Credits page a negative balance is the signal that
        // a row does not add up. Here it is SUMMED with every other credit's,
        // where a negative would silently cancel another line's real debt.
        owed = Math.max(0, fromLedger[k])
      } else if (disbursed && disbursed > point) {
        return
      } else if (!revolving) {
        owed = own.length === 0
          ? principal
          : own.reduce((s, i) => (isPaid(i) && paidOn(i) <= point ? s : s + num(i.principal_amount)), 0)
      } else {
        // ── Without a ledger, the old derivation, unchanged ──
        const repaid = own.some(i => isPaid(i) && num(i.principal_amount) > 0 && paidOn(i) <= point)
        const matured = !!c.maturity_date && c.maturity_date <= point
        if (repaid) owed = 0
        else if (matured && c.status !== 'active') owed = 0
        else owed = principal
      }
      if (owed > 0 && isSettledAt(point)) {
        owed = 0
        settledMattered = true
      } else if (revolving && owed > 0 && active && !!c.maturity_date && c.maturity_date <= point) {
        pastMaturity.push(c.name)
      }
      m.balance += shown(c, Math.max(owed, 0))
    })

    // ── A principal paid by instalment that the movements do not show ──
    // Its money did leave the account, so it is in `principalPaid` — the bar
    // — but the balance comes from the movements, and counting the
    // instalment as well would take the same money off twice the moment its
    // repayment is recorded. Where the movements still show the line owing
    // on the day it was paid, the bar and the line disagree, and the note
    // says which record is missing instead of leaving it to be guessed.
    if (ledger && active && own.some(i => {
      if (!isPaid(i) || !(num(i.principal_amount) > 0)) return false
      const when = paidOn(i)
      return when >= periodFrom && when <= periodTo && balanceSeries(moves, [when])[0] > 0
    })) unrecordedRepay.push(c.name)

    if (settledMattered) {
      settledNames.push({ name: c.name, word: c.status === 'restructured' ? 'restrukturisan' : 'zatvoren' })
    }
  }

  for (const m of out) {
    m.drawn = round2(m.drawn)
    m.principalDue = round2(m.principalDue)
    m.interestDue = round2(m.interestDue)
    m.principalPaid = round2(m.principalPaid)
    m.interestPaid = round2(m.interestPaid)
    m.balance = round2(m.balance)
  }
  const sum = (k: keyof Omit<DebtMonth, 'month' | 'balance'>) => round2(out.reduce((s, m) => s + m[k], 0))

  const one = (xs: string[]) => new Set(xs).size === 1
  const notes = [
    unconverted.length > 0
      ? `${names(unconverted.map(c => c.name))} ${one(unconverted.map(c => c.name)) ? 'nije uračunat' : 'nisu uračunati'} — danas nema kursa NBS za ${names(unconverted.map(curOf))}.`
      : null,
    noSchedule.length > 0
      ? `${names(noSchedule)} ${one(noSchedule) ? 'nema' : 'nemaju'} unet plan otplate, pa se glavnica vodi kao dug bez otplate.`
      : null,
    // It used to say the principal is carried in every month. Under a line
    // that now steps down on a repayment that is false; what is true with
    // movements and without them is that nothing makes it fall BY ITSELF.
    noMaturity.length > 0
      ? `${names(noMaturity)} ${one(noMaturity) ? 'nema' : 'nemaju'} datum dospeća, pa dug ne pada sam od sebe, nego samo kad se zabeleži povraćaj glavnice; kamata nije u grafikonu.`
      : null,
    unpriced.length > 0
      ? `Kamata za ${names(unpriced)} nije u grafikonu: nema referentne kamatne stope — unesite je na tranši.`
      : null,
    // The disclosure that comes with letting the movements win: the line was
    // supposed to end and did not, and the reason is a record not on screen.
    pastMaturity.length > 0
      ? `${names(pastMaturity)} ${one(pastMaturity) ? 'je prošao' : 'su prošli'} rok dospeća, a i dalje ${one(pastMaturity) ? 'je aktivan' : 'su aktivni'}; glavnica se vodi kao dug. Linija se vraća zabeleženim povraćajem glavnice, a ne datumom: ako je novac vraćen, povraćaj nedostaje u kretanjima.`
      : null,
    noStart.length > 0
      ? `${names(noStart)} ${one(noStart) ? 'nema' : 'nemaju'} datum povlačenja, pa se početno stanje vodi od početka perioda. Nepoznat početak je razlog da se dug pre preceni nego potceni, ali levi deo ${one(noStart) ? 'te linije' : 'tih linija'} je pretpostavka — datum povlačenja bi je zamenio.`
      : null,
    unrecordedRepay.length > 0
      ? `${names(unrecordedRepay)}: glavnica plaćena po planu otplate nije zabeležena kao povraćaj u kretanjima linije, pa dug ne pada za nju. Ako je novac vraćen banci, zabeležite povraćaj glavnice.`
      : null,
    ...settledNames
      .sort((a, b) => a.name.localeCompare(b.name, 'sr'))
      .map(x => `${x.name} je ${x.word}; ne računa se u dug.`),
    converted
      ? `Krediti u drugoj valuti preračunati su u ${input.currency} po današnjem kursu NBS, pa se iznos menja i sa kursom.`
      : null,
  ].filter((n): n is string => n !== null)

  return {
    months: out,
    drawn: sum('drawn'),
    principalDue: sum('principalDue'),
    interestDue: sum('interestDue'),
    principalPaid: sum('principalPaid'),
    interestPaid: sum('interestPaid'),
    principalRepaidInPeriod: round2(repaidInPeriod),
    owedAtEnd: out.length > 0 ? out[out.length - 1].balance : 0,
    hasBook: inScope.length > 0,
    notConverted: inScope.length > 0 && convertible.length === 0
      ? `Krediti nisu preračunati: nema kursa NBS za danas (${names(unconverted.map(curOf))}).`
      : null,
    notes,
  }
}
