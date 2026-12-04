// ─── What a revolving line owes on a day ────────────────────────────────────
//
// A revolving line is a facility, not a loan: money is drawn and repaid in
// tranches, and what it owes on any date is the net of those movements. There
// is no principal column to read — a column nothing reduces cannot show that a
// repayment happened — so the balance is DERIVED, and this is where.
//
// Pure arithmetic — no React, no Supabase — for the same reason as
// `revolvingCredit.ts` beside it: every figure here ends up in Budgeting and
// Cash Flow, where being wrong is expensive and being wrong quietly is worse.
// The database stores the movements; this file is the only thing that is
// allowed to say what they add up to.
//
// ── Every sentence here reaches the owner ───────────────────────────────────
//
// Ported from Mintflow (1be4a69..3901898), in Serbian. Amounts are printed by
// `fmtMoney` — `1.234,56 EUR`, the code after the figure, as every other
// credit amount in FlowBase — and by `fmtNum` when no currency was given.
// Dates are `dd.mm.gggg` (`srDate`), without the trailing dot, because the
// limit refusal must read exactly as the database trigger's
// (20261204110000), which prints `to_char(d, 'DD.MM.YYYY')`.

import { fmtMoney, fmtNum } from '../utils/formatters'
import { srDate } from './sef/archiveClient'

export interface CreditMovement {
  id?: string
  credit_id?: string
  /** 'YYYY-MM-DD'. */
  moved_on: string
  kind: 'draw' | 'repay'
  /** Always positive; `kind` carries the sign. May arrive as a string. */
  amount: number | string
}

// ── A numeric arrives as a string ───────────────────────────────────────────
//
// Postgres `numeric` reaches the client as text, and `Number.isFinite('1050')`
// is false. An amount tested before it is parsed reads every real movement as
// garbage; an amount ADDED before it is parsed turns '100' + '200' into
// '100200'. So everything goes through here first. Blank text parses to 0,
// which the amount rule refuses and the balance counts as nothing.
const parseAmount = (amount: number | string): number => Number(amount)

/** Whole cents. Summing integers is exact; summing 0.1 + 0.2 is not. */
const cents = (n: number) => Math.round(n * 100)

// ── One way of rounding, not two ────────────────────────────────────────────
//
// The balance is summed in `cents`, and a repayment is compared to it as `r2`,
// so the two MUST round the same way. They are one function: `r2` is `cents`
// divided back. Were `r2` to floor, 749.506 would pass against 749.50 owed
// while the balance counted it as 74,951 cents (Postgres `numeric(18,2)`
// rounds it that way too) and the line would read -0.01 — a negative debt,
// reached through the one path that is supposed to prevent it.
const r2 = (n: number) => cents(n) / 100

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * `onDate` -> balance, for every date given, in one pass.
 *
 * Answered in the order the dates were given, whatever order they and the
 * movements arrive in. `balanceOn` is this with one date, so the two cannot
 * disagree: a chart built from the series and a figure beside it built from a
 * single day would otherwise be two implementations that drift apart.
 *
 * ── A movement that cannot be read counts as nothing ────────────────────────
 *
 * The alternative is NaN, which prints as "NaN" across every date after it and
 * hides the movements that were fine. This cannot come from the database: the
 * column is `numeric(18,2) not null check (amount > 0)`, and `refuseMovement`
 * keeps such a row from being recorded at all.
 *
 * Mind the direction before loosening either of those. Reading an unreadable
 * DRAW as zero UNDERSTATES what the line owes, and that is the dangerous way to
 * be wrong here: a figure that flatters is one nobody goes back to check.
 *
 * A negative amount is outside the contract too, and is applied as written —
 * its own sign on top of the kind's — rather than repaired by guessing which
 * sign was meant.
 */
export function balanceSeries(movements: CreditMovement[], dates: string[]): number[] {
  const signed = movements
    .map(m => {
      const amount = parseAmount(m.amount)
      return {
        on: m.moved_on,
        delta: Number.isFinite(amount) ? (m.kind === 'repay' ? -cents(amount) : cents(amount)) : 0,
      }
    })
    .sort((a, b) => a.on.localeCompare(b.on))

  const order = dates
    .map((date, index) => ({ date, index }))
    .sort((a, b) => a.date.localeCompare(b.date))

  const out: number[] = new Array(dates.length)
  let total = 0
  let next = 0
  for (const { date, index } of order) {
    // `<=`: a movement dated on the day is part of what the line owes that day.
    while (next < signed.length && signed[next].on <= date) total += signed[next++].delta
    out[index] = total / 100
  }
  return out
}

/**
 * Drawn minus repaid, counting everything on or before `onDate`.
 *
 * Sorts the whole list on every call. For one date that is nothing; for a
 * date per month, or per day, call `balanceSeries` once with all of them — it
 * sorts once and sweeps, where a loop of these re-sorts and re-walks the
 * movements for every date.
 *
 * Not clamped at zero, and that is deliberate. `refuseMovement` makes a
 * negative balance unreachable through the sanctioned path, so one that
 * appears is a data fault, and `Math.max(0, …)` would show a plausible figure
 * over the bad row instead of the signal that something is wrong.
 */
export function balanceOn(movements: CreditMovement[], onDate: string): number {
  return balanceSeries(movements, [onDate])[0]
}

/**
 * An amount in a refusal: `fmtMoney` (`1.234,56 EUR`) when the line's currency
 * is known, `fmtNum` (`1.234,56`) when it is not. Mintflow printed the
 * repayment refusals as bare figures even when it knew the currency; here the
 * currency goes on every one it is given for, because a dinar line and a euro
 * line are both on the same page.
 *
 * A figure that rounds to nothing prints as 0,00 and never as -0,00.
 */
const amountIn = (currency?: string) => (n: number): string => {
  const v = r2(n) === 0 ? 0 : n
  return currency ? fmtMoney(v, currency) : fmtNum(v, 2)
}

/**
 * What a line with a limit can still be drawn on `onDate`: the limit less the
 * balance on that date. Null when there is no limit. Negative when the line is
 * already over it, which is a fact to show and not one to hide.
 */
export function availableOn(
  movements: CreditMovement[], limit: number | null | undefined, onDate: string,
): number | null {
  if (limit === null || limit === undefined) return null
  return r2(Number(limit) - balanceOn(movements, onDate))
}

/**
 * Why this movement may not be recorded, or null when it may.
 *
 * `existing` is the line's other movements — leave out the one being edited,
 * or it is counted against itself.
 *
 * ── A repayment is judged on its own date ───────────────────────────────────
 *
 * Against the balance on the day it is dated, not today's. A draw next June
 * does not fund a repayment this March, and judging by today would let the
 * line owe less than nothing for the months between, which a balance series
 * prints as a negative debt.
 *
 * ── ...and on every later date it lowers ────────────────────────────────────
 *
 * A repayment reduces the balance from its own date onward, so a backdated one
 * can pass on its own date and still leave a later date below zero: draw 100,
 * repay 80 on Mar 1, then a repayment of 50 dated Feb 1 sees 100 on Feb 1 and
 * leaves Mar 1 at -30. Statements are imported out of order and a posted
 * transaction can be re-opened as a movement, so this is the ordinary case.
 *
 * The balance is a step function that changes only on the dates movements sit
 * on, so its own date plus every later existing movement date is enough; days
 * in between need no walking. A draw can never lower a balance, so it is never
 * judged here.
 *
 * ── Absent bounds constrain nothing ─────────────────────────────────────────
 *
 * That includes `today`. `recordCreditMovement` always supplies it.
 *
 * A credit with no disbursement date is one whose start nobody recorded. That
 * is a reason to accept the movement, not to refuse every one of them.
 */
export function refuseMovement(
  movement: CreditMovement,
  existing: CreditMovement[],
  bounds: {
    drawnOn?: string | null; maturity?: string | null; today?: string | null
    /** The line's limit; null or absent constrains nothing. Repayments ignore it. */
    limit?: number | null
    /** Named in the refusal. */
    name?: string
    /** Printed after each amount in the refusal, when given. */
    currency?: string
  },
): string | null {
  const amount = parseAmount(movement.amount)
  const money = amountIn(bounds.currency || undefined)
  // Rounded to cents before the sign test: 0.004 is a typo that would be
  // stored as a movement of nothing.
  if (!Number.isFinite(amount) || cents(amount) <= 0) {
    return `Iznos ${String(movement.amount)} nije broj veći od nule — znak nosi vrsta kretanja (povlačenje ili povraćaj glavnice).`
  }

  // Dates are compared as text, which is only correct for YYYY-MM-DD. A
  // '1/3/2026' sorts after every real date and would slip past every bound.
  if (!ISO_DATE.test(movement.moved_on)) {
    return `Datum ${JSON.stringify(movement.moved_on)} nije ispravan datum (GGGG-MM-DD).`
  }
  if (bounds.drawnOn && movement.moved_on < bounds.drawnOn) {
    return `Datum ${srDate(movement.moved_on)} je pre dana kad je linija povučena (${srDate(bounds.drawnOn)}).`
  }
  if (bounds.maturity && movement.moved_on > bounds.maturity) {
    return `Datum ${srDate(movement.moved_on)} je posle dospeća linije (${srDate(bounds.maturity)}).`
  }
  // ── Nothing is recorded ahead of the calendar ─────────────────────────────
  //
  // `credits.principal_amount` is mirrored by a trigger as the net of EVERY
  // movement, so one dated tomorrow would make that column disagree with
  // `balanceOn(today)` and with what `outstandingOf` is specified to return.
  // Filtering the trigger by date is the worse repair: the column would go
  // stale as the calendar moves and nothing would re-fire to correct it. A
  // draw that is planned is not yet a draw.
  //
  // Like the other bounds it is the caller's to supply, so that a pure
  // function does not reach for the clock — and an absent one constrains
  // nothing, so a caller that leaves it out is NOT protected by it. A caller
  // that does not go through `recordCreditMovement` is an UNSUPPORTED path:
  // that function is the one place that supplies `today`.
  //
  // UTC, and said so in the message: it is the clock `outstandingOf`'s `asOf`,
  // `balanceOn` and the day arithmetic all use, and a bound on a different
  // clock from the balance it protects would be a quieter fault than a
  // two-hour window after local midnight in which today's own date reads as
  // tomorrow.
  if (bounds.today && movement.moved_on > bounds.today) {
    return `Datum ${srDate(movement.moved_on)} je posle današnjeg dana (${srDate(bounds.today)}, UTC). Kretanje se upisuje kad se dogodi, ne unapred — dug koji linija pokazuje je zbir svih upisanih kretanja.`
  }

  if (movement.kind === 'draw' && bounds.limit !== null && bounds.limit !== undefined) {
    // The balance is a step function, so the draw's own date plus every later
    // movement date is enough. The first date where the balance WITH the draw
    // passes the limit is the one named: a backdated draw can fit on its own
    // date and still break a later one. Same rule, same words, as the
    // database trigger `credit_movements_within_limit` (20261204110000):
    //
    //   Povlačenje od X VAL dovelo bi liniju <naziv> na Y VAL na dan
    //   dd.mm.gggg, preko limita od Z VAL (raspoloživo: W VAL).
    const limit = r2(Number(bounds.limit))
    const dates = Array.from(new Set([
      movement.moved_on,
      ...existing.map(e => e.moved_on).filter(d => d > movement.moved_on),
    ])).sort()
    const without = balanceSeries(existing, dates)
    const broken = without.findIndex(b => r2(b + amount) > limit)
    if (broken >= 0) {
      // Printed as every other credit amount is, by `fmtMoney`, the code after
      // the figure — the same spelling as the "raspoloživo" in the line list
      // and as the trigger's. Without a currency, plain figures; without a
      // name, "liniju" alone.
      const line = bounds.name ? `liniju ${bounds.name}` : 'liniju'
      return `Povlačenje od ${money(amount)} dovelo bi ${line} na ${money(r2(without[broken] + amount))} na dan ${srDate(dates[broken])}, preko limita od ${money(limit)} (raspoloživo: ${money(r2(limit - without[broken]))}).`
    }
  }

  if (movement.kind === 'repay') {
    const owed = balanceOn(existing, movement.moved_on)
    if (r2(amount) > owed) {
      return `Povraćaj glavnice od ${money(amount)} veći je od ${money(owed)}, koliko linija duguje na dan ${srDate(movement.moved_on)}.`
    }

    // Each later date, earliest first, so the one named is the first that
    // breaks and the one the owner has to look at.
    const laterDates = Array.from(new Set(
      existing.map(e => e.moved_on).filter(d => d > movement.moved_on),
    )).sort()
    const after = balanceSeries([...existing, movement], laterDates)
    const broken = after.findIndex(balance => balance < 0)
    if (broken >= 0) {
      // Two different faults, and the owner has to go to different places.
      // If the date was already negative without this repayment, the row to
      // find is one that is already stored, and saying the repayment "would"
      // do it sends him to the wrong one. Refused either way: a line that is
      // already below zero is not one to pile a backdated repayment onto.
      const before = balanceSeries(existing, [laterDates[broken]])[0]
      if (before < 0) {
        return `Linija je već na ${money(before)} na dan ${srDate(laterDates[broken])}, i bez ovog povraćaja glavnice od ${money(amount)} — potražite kretanje upisano oko tog datuma koje se ne slaže.`
      }
      return `Povraćaj glavnice od ${money(amount)} na dan ${srDate(movement.moved_on)} doveo bi liniju na ${money(after[broken])} na dan ${srDate(laterDates[broken])}.`
    }
  }
  return null
}

/**
 * Why no movement may be recorded on this line yet: its principal column says
 * it owes, and its ledger holds nothing. Null when the two agree.
 *
 * ── The principal that would vanish ─────────────────────────────────────────
 *
 * The database keeps `credits.principal_amount` equal to the net of the
 * line's movements (`credit_movements_mirror`, 20261204090000). A line that
 * owes a principal and has no movement — added the old way in the minutes
 * between `db push` and `git push`, or an annuity edited into a revolving
 * line, or a line opened at nothing and given a principal later — would lose
 * that principal on its first movement: a draw of 100 leaves the column at
 * 100, and every repayment before it is refused as more than the 0,00 the
 * ledger says the line owes (final review I2, Ruling R14).
 *
 * The cure is the opening draw, and the credit dialog writes it when such a
 * line is saved; so the sentence sends the owner there. It ends with no word
 * about what was or was not written — each caller knows that and adds it.
 *
 * `movements` is the line's ledger as READ, before anything planned in the
 * same post is added to it.
 */
export function refuseUnopenedLine(
  line: { name?: string | null; currency?: string | null; principal_amount?: number | string | null },
  movements: CreditMovement[],
): string | null {
  if (movements.length > 0) return null
  const principal = Number(line.principal_amount)
  if (!Number.isFinite(principal) || cents(principal) <= 0) return null
  const name = line.name ? `Linija ${line.name}` : 'Linija'
  return `${name} ima glavnicu od ${amountIn(line.currency || undefined)(principal)}, a nijedno kretanje. `
    + 'Otvorite je u Kreditima i sačuvajte, pa će početno povlačenje biti upisano.'
}

/**
 * The movements already on file that say exactly what `candidate` says: the
 * same date, the same kind, the same amount to the cent.
 *
 * ── Why a screen asks ───────────────────────────────────────────────────────
 *
 * An accidental second submit writes a row that is individually legitimate:
 * the amount is positive, the date is in range, a repayment still fits under
 * the balance, and the mirrored column agrees with the ledger. Nothing about it
 * reads as wrong afterwards, and the balance has simply stepped down twice. So
 * the one place that can tell is the moment before it is written.
 *
 * Two real movements can be identical — a line may be drawn twice for the same
 * sum on the same day — which is why this is a question for the owner and not
 * a rule `refuseMovement` enforces.
 */
export function identicalMovements(
  candidate: CreditMovement, existing: CreditMovement[],
): CreditMovement[] {
  const amount = cents(parseAmount(candidate.amount))
  return existing.filter(e =>
    e.moved_on === candidate.moved_on
    && e.kind === candidate.kind
    && cents(parseAmount(e.amount)) === amount)
}

/**
 * A revolving line as a list shows it: `<naziv> — <banka> · raspoloživo X VAL`,
 * or `<naziv> — <banka> · bez limita` when it has none.
 *
 * `raspoloživo` is the limit less what the line owes on `onDate` (the row's own
 * date in a statement), in the line's currency, printed by `fmtMoney` like
 * every other credit amount — the code after the figure, and zero as 0,00, not
 * as a dash. A line already over its limit prints a negative, because hiding
 * that is how it gets drawn on again.
 */
export function revolvingLineLabel(
  c: { name: string; bank: string; currency: string; credit_limit: number | string | null | undefined },
  movements: CreditMovement[], onDate: string,
): string {
  const limit = c.credit_limit === null || c.credit_limit === undefined ? null : Number(c.credit_limit)
  const available = availableOn(movements, limit, onDate)
  return `${c.name} — ${c.bank} · ${available === null
    ? 'bez limita'
    : `raspoloživo ${amountIn(c.currency)(available)}`}`
}
