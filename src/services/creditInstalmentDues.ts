// ─── What is still due on each part of an instalment ────────────────────────
//
// One bank pays each instalment with two lines on the same day: one carries
// the principal, the other the interest, and each is posted as its own credit
// payment against the same instalment. What a second line found still due was
// read from `paid_amount` alone, as if everything paid before had gone to
// principal first:
//
//     due principal = principal - paid            due interest = interest - max(0, paid - principal)
//
// So an interest line posted first left the principal line looking like a mix
// of both, and `allocatePayment` -- matching neither figure -- spread it over
// both legs: the interest was booked twice, and principal short by as much.
//
// What is due on each part is now what was ACTUALLY BOOKED to that part: the
// instalment's live principal and interest rows. `allocatePayment` is called
// on those figures unchanged, and its exact-match rule then reads either line
// right whichever order they come in.
//
// Ported from Mintflow (37aca16, 4818e0f). FlowBase differs in three ways:
//
//   * WHICH PART A ROW IS comes from its note's label, never its heading. A
//     leg's heading is the owner's system category (`CreditLegs`), which he
//     may give principal and interest alike (the home page reads that as
//     ambiguous, homeLedgerFigures.ts) and may have changed since the row was
//     posted. The label is written by `creditNote` on every leg: `Glavnica` /
//     `Kamata`, `Principal` / `Interest` before 2026-10-08.
//   * WHAT A ROW BOOKED is its own `amount`, in the credit's currency
//     (`creditLegBooker`), never a book column -- the figure
//     `credit_payment_unsettle` takes off `paid_amount` (20261209090000).
//   * THE NOTE IS READ BEFORE THE BANK'S WORDING, cut at " | stavka izvoda: "
//     and " | bank line: " as `credit_payment_instalment_unknown` cuts it
//     (20261209100000, creditPaymentRemoval.ts), so a `#1` the bank happened
//     to print never places a row.
//
// ── Which rows are an instalment's ──────────────────────────────────────────
//
// A live row (`type` credit_payment, `pl_impact` true, not deleted) whose
// label is principal or interest, that
//   - names the instalment in `credit_installment_id`, or
//   - names none, and whose note names it: the label, the credit's name, and
//     ` #n` followed by a space, a bar or the end -- the shape every FlowBase
//     writer printed, and the one the backfill (20261209110000, R4) links by.
// A row linked to ANOTHER instalment never counts, whatever its note says.
//
// ── When the rows are not believed ──────────────────────────────────────────
//
// If the rows cannot be read, or what they add up to disagrees with
// `paid_amount` by more than a para, the principal-first reading above stands
// and nothing else changes. An instalment can read paid with no
// `paid_amount`, rows from before the note carried the credit's name are not
// found, and a hand correction to `paid_amount` stands: in all of those the
// rows do not account for the instalment, and `paid_amount` is the figure the
// owner sees and has corrected. When that happens on an instalment that held
// money, the caller says so (`splitAsBefore`), and stops nothing.

/** A booked row, as `readBookedLegs` reads it. */
export interface BookedLeg {
  amount: number | string | null
  note: string | null
  credit_installment_id: string | null
}

/** The instalment figures the dues are worked out from. */
export interface InstalmentFigures {
  id: string
  installment_no?: number | string | null
  principal_amount?: number | string | null
  interest_amount?: number | string | null
  paid_amount?: number | string | null
}

export interface InstalmentDues {
  principal: number
  interest: number
  /** 'legs' when the booked rows decided it; 'paid_amount' for the principal-first fallback. */
  from: 'legs' | 'paid_amount'
}

const r2 = (n: number) => Math.round(n * 100) / 100

// `numeric` may arrive as a string; added to a number it would concatenate.
const num = (v: unknown) => Number(v) || 0

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The two typed-wording separators `creditNote` has written, newest first. */
const STATEMENT_WORDING = ' | stavka izvoda: '
const BANK_WORDING = ' | bank line: '

/** The note before any typed bank wording, as `credit_payment_instalment_unknown` cuts it. */
const noteHead = (note: string | null | undefined) =>
  (note ?? '').split(STATEMENT_WORDING)[0].split(BANK_WORDING)[0]

const LABEL = /^(Glavnica|Kamata|Principal|Interest) — /

/** Which part a row is, by the label its note starts with; null for none. */
export function legKind(note: string | null | undefined): 'principal' | 'interest' | null {
  const m = LABEL.exec(noteHead(note))
  if (!m) return null
  return m[1] === 'Glavnica' || m[1] === 'Principal' ? 'principal' : 'interest'
}

/**
 * Whether a row's note names this instalment: before any bank wording, the
 * label, the credit's name, and ` #n` followed by a space, a bar or the end
 * -- so `#1` is not `#10`. Postgres `\s` is the six ASCII spaces; JS `\s`
 * would take a no-break space too, so they are spelled out, as
 * `creditPaymentRemoval.ts` does.
 */
export function noteNamesInstalment(
  note: string | null | undefined,
  creditName: string | null | undefined,
  installmentNo: number | string | null | undefined,
): boolean {
  if (!note || !creditName) return false
  if (installmentNo === null || installmentNo === undefined || String(installmentNo) === '') return false
  return new RegExp(
    `^(Glavnica|Kamata|Principal|Interest) — ${escapeRe(creditName)} #${escapeRe(String(installmentNo))}([ \\t\\n\\r\\f\\v]|\\||$)`,
  ).test(noteHead(note))
}

/** What the rows booked to each part of this instalment. */
export function bookedOn(
  inst: Pick<InstalmentFigures, 'id' | 'installment_no'>,
  legs: BookedLeg[],
  creditName: string | null | undefined,
): { principal: number; interest: number } {
  let principal = 0
  let interest = 0
  for (const l of legs) {
    const mine = l.credit_installment_id != null
      ? l.credit_installment_id === inst.id
      : noteNamesInstalment(l.note, creditName, inst.installment_no)
    if (!mine) continue
    const kind = legKind(l.note)
    if (kind === 'principal') principal += num(l.amount)
    else if (kind === 'interest') interest += num(l.amount)
  }
  return { principal: r2(principal), interest: r2(interest) }
}

/**
 * What is still due on each part. `legs` null is a read that failed: the
 * principal-first reading of `paid_amount` stands, as it does when the rows
 * found disagree with `paid_amount` by more than a para.
 */
export function instalmentDues(
  inst: InstalmentFigures,
  legs: BookedLeg[] | null,
  creditName: string | null | undefined,
): InstalmentDues {
  const principal = num(inst.principal_amount)
  const interest = num(inst.interest_amount)
  const already = num(inst.paid_amount)
  const fallback: InstalmentDues = {
    principal: Math.max(0, principal - already),
    interest: Math.max(0, interest - Math.max(0, already - principal)),
    from: 'paid_amount',
  }
  if (!legs) return fallback
  const booked = bookedOn(inst, legs, creditName)
  if (Math.abs(r2(booked.principal + booked.interest - already)) > 0.01) return fallback
  return {
    principal: Math.max(0, r2(principal - booked.principal)),
    interest: Math.max(0, r2(interest - booked.interest)),
    from: 'legs',
  }
}

/**
 * More than a para already paid on the instalment. Only then can its rows
 * read differently from `paid_amount`: with nothing paid, both readings owe
 * the whole of each part. So only then are the rows read at all.
 */
export const holdsMoney = (paid: unknown) => num(paid) > 0.01

/**
 * True when this payment was split by the principal-first fallback on an
 * instalment that already held money -- the one case in which the fallback
 * can differ from a split by the booked rows, and so the one that is said.
 * An instalment with nothing paid on it is quiet.
 */
export const splitAsBefore = (due: InstalmentDues, paid: unknown, paidHere: number) =>
  due.from === 'paid_amount' && holdsMoney(paid) && paidHere > 0

/**
 * The note for `splitAsBefore`. NOT A STOP: everything was written, as it
 * always was; the owner is told to look. `where` is what the caller's own
 * sentences start with (the line and the credit, or the credit).
 */
export const splitAsBeforeNote = (where: string, installmentNo: number | string | null | undefined) =>
  `${where}, rata #${installmentNo ?? '?'}: ono što je na njoj već plaćeno nije moglo da se pročita posebno `
  + 'za glavnicu i kamatu, pa je ovo plaćanje podeljeno kao ranije (prvo glavnica). '
  + 'Proverite njene redove glavnice i kamate.'

/**
 * The rows of one payment, read at most once and only when an instalment
 * that holds money asks for them. `ids` names that instalment and those after
 * it, so instalments already passed are never read. An instalment that holds
 * no money gets no rows, and with nothing paid reads every part as due.
 */
export function bookedLegsReader(client: { from(table: string): any }, creditName: string | null | undefined) {
  let read: Promise<BookedLeg[] | null> | null = null
  return (paid: unknown, ids: string[]): Promise<BookedLeg[] | null> => {
    if (!holdsMoney(paid)) return Promise.resolve([])
    if (!read) read = readBookedLegs(client, creditName, ids)
    return read
  }
}

/**
 * One read is a page. A credit with more matching rows than this cannot be
 * read whole in one request, and a part read would undercount: it is answered
 * as unread, so the fallback stands.
 */
const LEG_PAGE = 1000

/**
 * PostgREST's `like` in an `or()`: the value is double-quoted, so a comma or
 * a bracket in the name cannot end it early, and every character that is
 * special in a pattern or a quoted value is made a wildcard. The read is a
 * superset of what counts; `bookedOn` applies the exact rule.
 */
const likeValue = (name: string) => `"*${name.replace(/[\\"%_*]/g, '*')}*"`

/**
 * The live credit-payment rows on the P&L that may belong to these
 * instalments, in ONE read: those linked to any of them, and those whose note
 * holds the credit's name. Not narrowed by heading: which part a row is, is
 * read from its label (`legKind`). null when the read failed or could not be
 * read whole.
 */
export async function readBookedLegs(
  client: { from(table: string): any },
  creditName: string | null | undefined,
  instalmentIds: string[],
): Promise<BookedLeg[] | null> {
  const ids = Array.from(new Set(instalmentIds.filter(Boolean)))
  if (ids.length === 0) return []
  const branches = [`credit_installment_id.in.(${ids.join(',')})`]
  if (creditName) branches.push(`note.like.${likeValue(creditName)}`)
  try {
    const { data, error } = await client.from('transactions')
      .select('amount, note, credit_installment_id')
      .eq('type', 'credit_payment')
      .eq('pl_impact', true)
      .is('deleted_at', null)
      .or(branches.join(','))
      .range(0, LEG_PAGE - 1)
    if (error || !Array.isArray(data) || data.length >= LEG_PAGE) return null
    return data as BookedLeg[]
  } catch {
    return null
  }
}
