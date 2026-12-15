// ─── Recording a movement, and the schedule that follows it ─────────────────
//
// A revolving line's schedule is DERIVED from its movements, so a movement
// that is recorded and a schedule that is not rewritten leave the budget and
// the cash flow pricing a balance the line no longer has. This is the one place
// that does both, and the one place that says which scheduled rows a rewrite
// may take away.
//
// ── Two corrections to the rule the generate button used ────────────────────
//
// That rule was "delete every outstanding row from this month on, insert the
// new schedule". Regeneration on a movement meets its two faults far more
// often than a button somebody presses by hand:
//
//  1. THE CUTOFF IS THE MOVEMENT'S MONTH, not the current one. A repayment
//     backdated into last month lowered last month's balance, and the interest
//     billed for it, which may not be paid yet. From this month on would leave
//     it priced on money that had been returned.
//
//  2. A ROW THAT CARRIES MONEY IS NEVER DELETED. A partly paid instalment is
//     `outstanding`, because the remainder is, so "delete the outstanding
//     rows" threw away the recorded payment along with the forecast. That
//     hazard is older than this file; it is what `replaceableFrom` is for.
//
// Both write paths — the movement and the button — go through `rewriteSchedule`
// below, so there is one rule and not two that agree today. (In FlowBase the
// button, "Napravi plan otplate" on Krediti, is moved onto it with the page.)
//
// Ported from Mintflow (92269d0, 2524023, 6b19b1c, 22b50e1, d05fdb0, 3901898).
// Every sentence that leaves this file reaches a dialog, so every one is
// Serbian; the database's own refusal is Serbian already (20261204110000).

import { refuseMovement, refuseUnopenedLine, type CreditMovement } from './creditMovements'
import { fetchAllPages } from '../utils/fetchAllPages'
import { revolvingSchedule, type RateReset, type ScheduleRow } from './revolvingCredit'
import { srMonth } from './sef/archiveClient'
import { countOf } from '../utils/plural'

/**
 * A PostgREST-shaped client, narrowed to what this function uses, so a test
 * can hand in a stub that answers like PostgREST and the page hands in
 * `supabase`.
 */
export interface MovementClient {
  from(table: string): any
}

interface InstallmentRow {
  due_date: string
  status: string
  /** `numeric` — a string off the wire, and null before anything was paid. */
  paid_amount: number | string | null
  installment_no?: number | string | null
}

/**
 * The due dates of the rows a regeneration may delete: outstanding, in or after
 * the cutoff month, AND carrying no money.
 *
 * Returns dates and not ids because the rows it is handed need not have ids; a
 * caller that deletes by them must repeat the money test in its filter, since
 * two rows can share a date and one of them can be the paid one.
 *
 * ── Only nothing at all may go ──────────────────────────────────────────────
 *
 * `paid_amount` is `numeric` and arrives as a string. `'0.00'` is nothing and
 * `'250.00'` is money; text that is neither is not known to be nothing, and
 * deleting on a guess is the direction that loses a payment. Only null — the
 * column before anything was booked against it — and a value that is exactly
 * zero may go. Exactly zero, not "zero or less": the delete in
 * `rewriteSchedule` filters on `is.null` or `eq.0`, and this is the same rule
 * said twice. Were this the wider of the two, a row it called replaceable
 * would survive the delete, be missing from what is kept, and be given a twin.
 *
 * `cutoffMonth` is 'YYYY-MM'. A full date is accepted and read as its month, so
 * the two spellings of "from here" cannot disagree.
 */
export function replaceableFrom(
  installments: { due_date: string; status: string; paid_amount: number | string | null }[],
  cutoffMonth: string,
): string[] {
  const cutoff = cutoffMonth.slice(0, 7)
  return installments
    .filter(i => i.status === 'outstanding')
    .filter(i => i.due_date.slice(0, 7) >= cutoff)
    .filter(i => {
      if (i.paid_amount === null || i.paid_amount === undefined) return true
      return Number(i.paid_amount) === 0
    })
    .map(i => i.due_date)
}

const monthOf = (date: string) => date.slice(0, 7)

/** The `credits` columns both the movement and the reprice read. */
const CREDIT_COLUMNS =
  'id, kind, disbursement_date, maturity_date, rate_margin, principal_amount, day_count, credit_limit, name, currency'

/**
 * What goes into `credit_installments`: the schedule, less what must not be.
 *
 * ── Rows worth nothing are not written ──────────────────────────────────────
 *
 * `revolvingSchedule` has to keep `[]` meaning "unpriced" for the pages, so a
 * line repaid to zero still comes back with a monthly row of 0.00. Those are
 * correct as a schedule and wrong as a ledger: written, they would fill the
 * budget with instalments of nothing.
 *
 * ── A month that already has its row is not given a second ──────────────────
 *
 * A row kept because money is recorded against it stands for its month. The
 * schedule's own row for that month is dropped, not inserted beside it: two
 * rows would put the obligation on the books twice, which is the fault "one
 * schedule behind rather than two" exists to prevent. Its figure is the
 * bank's, partly paid, and is not the forecast's to overwrite.
 *
 * ── Numbering continues ─────────────────────────────────────────────────────
 *
 * From the highest number a kept row carries, so a regenerated tail does not
 * restart at 1 beside paid rows that already hold those numbers. Payment notes
 * refer to instalments by number.
 */
export function ledgerRows(
  creditId: string,
  schedule: ScheduleRow[],
  kept: { due_date: string; installment_no?: number | string | null }[],
) {
  const taken = new Set(kept.map(k => monthOf(k.due_date)))
  const highest = kept.reduce((m, k) => {
    const n = Number(k.installment_no)
    return Number.isFinite(n) && n > m ? n : m
  }, 0)

  let no = highest + 1
  return schedule
    .filter(r => r.principal_amount !== 0 || r.interest_amount !== 0)
    .filter(r => !taken.has(monthOf(r.due_date)))
    .map(r => ({
      credit_id: creditId,
      installment_no: no++,
      due_date: r.due_date,
      principal_amount: r.principal_amount,
      interest_amount: r.interest_amount,
      total_amount: r.total_amount,
      status: 'outstanding',
      // The same notes the generate button on Krediti has always written.
      notes: r.principal_amount > 0
        ? 'Revolving — otplata glavnice o dospeću'
        : 'Revolving — mesečna kamata',
    }))
}

type Result =
  | { ok: true; written: number; rewritten: boolean; monthsHeld: string[] }
  | { ok: false; message: string }

/**
 * Replaces the replaceable part of a credit's schedule with `schedule`.
 *
 * An EMPTY schedule touches nothing. For `revolvingSchedule` that is the answer
 * "unpriced" — no benchmark, no maturity — and an unknown price is no reason to
 * delete a forecast somebody generated while it was known. A line repaid to
 * zero is not that: its schedule is not empty, it is rows of nothing, and the
 * old rows go while none are written.
 *
 * Deleted before the replacement is written, as the generate button has always
 * done: the replacement is computed and in hand by now, and a failed insert
 * says so in its message instead of reading as success.
 *
 * ── Two silences, spoken ────────────────────────────────────────────────────
 *
 * `rewritten` is false when the schedule was empty and nothing was touched. A
 * line that was priced when its rows were generated and is unpriced from here
 * leaves those rows standing, still read as a forecast of a balance the line no
 * longer has; the caller is the one who can tell the owner to regenerate.
 *
 * `monthsHeld` are the months the schedule has a row for and a kept row that
 * STILL OWES SOMETHING stands in its place — a partly paid instalment, which
 * is not this function's to overwrite. Its remainder keeps the price it had
 * before the movement, so a repayment backdated into that month has NOT
 * repriced the unpaid interest the design says it must.
 *
 * A fully paid month is not named. It is history: the bank has the money,
 * there is nothing left to reprice, and telling the owner about it is telling
 * him about something he cannot act on. It still stands for its month, so it
 * gets no twin — it is only left out of what is REPORTED. The filter lives
 * here so that every dialog reports the same months and none writes its own.
 */
export async function rewriteSchedule(
  client: MovementClient,
  creditId: string,
  schedule: ScheduleRow[],
  cutoffMonth: string,
): Promise<Result> {
  if (schedule.length === 0) return { ok: true, written: 0, rewritten: false, monthsHeld: [] }

  const { data, error: readErr } = await client
    .from('credit_installments')
    .select('due_date, status, paid_amount, installment_no')
    .eq('credit_id', creditId)
  if (readErr) return { ok: false, message: `Čitanje plana otplate nije uspelo: ${readErr.message}` }

  const existing = (data || []) as InstallmentRow[]
  const dates = replaceableFrom(existing, cutoffMonth)
  // Kept is whatever the delete below will not take. That is decided row by
  // row, not by date: a kept row can share its date with a replaced one.
  const kept = existing.filter(i => replaceableFrom([i], cutoffMonth).length === 0)

  if (dates.length > 0) {
    // The money test is repeated in the filter, not left to the dates: two rows
    // can share one, and one of them can be the partly paid row.
    const { error: delErr } = await client
      .from('credit_installments')
      .delete()
      .eq('credit_id', creditId)
      .eq('status', 'outstanding')
      .gte('due_date', `${cutoffMonth.slice(0, 7)}-01`)
      .in('due_date', dates)
      .or('paid_amount.is.null,paid_amount.eq.0')
    if (delErr) return { ok: false, message: `Brisanje starog plana otplate nije uspelo: ${delErr.message}` }
  }

  const rows = ledgerRows(creditId, schedule, kept)
  if (rows.length > 0) {
    const { error: insErr } = await client.from('credit_installments').insert(rows)
    if (insErr) {
      return {
        ok: false,
        message: `Upis novog plana otplate nije uspeo: ${insErr.message}. Stari plan od ${srMonth(cutoffMonth.slice(0, 7))} nadalje je već obrisan.`,
      }
    }
  }
  const held = new Set(kept.filter(k => k.status !== 'paid').map(k => monthOf(k.due_date)))
  const monthsHeld = Array.from(new Set(
    schedule.map(r => monthOf(r.due_date)).filter(m => held.has(m)),
  )).sort()
  return { ok: true, written: rows.length, rewritten: true, monthsHeld }
}

/**
 * Writes one movement and rewrites the schedule it invalidated.
 *
 * Returns `{ ok: false, message }` rather than throwing, in the shape
 * `runWrite` already uses on this page. The message is the owner's — it is
 * what the statement dialog and the transaction dialog put on screen.
 *
 * ── Nothing is written if the movement is refused ───────────────────────────
 *
 * `refuseMovement` is asked first, against what the database holds now, and
 * nothing is sent until it has said yes — including the schedule, which is not
 * touched by a movement that did not happen.
 *
 * ── A failure AFTER the movement says so ────────────────────────────────────
 *
 * Once the movement is stored, a failure rewriting the schedule is not "it did
 * not work": the movement is on file and the balance has changed. The message
 * says that and says not to enter it again, because a retry would record the
 * repayment twice. That holds when the failure is THROWN as well as returned:
 * the catch knows whether the movement had been stored by then, and says so.
 *
 * ── What a success says ─────────────────────────────────────────────────────
 *
 * `scheduleRewritten` is false for a line that cannot be priced, whose rows are
 * then left standing; `monthsHeld` names the months a partly paid instalment
 * kept at the price it had (a fully paid month is history and is not named). See `rewriteSchedule`. A caller that shows the
 * owner a result should show both.
 *
 * `written` is how many instalment rows the rewrite put into the schedule. Those
 * rows are READ IMMEDIATELY by Budžet i prognoza and by the cash timeline, so
 * recording one repayment on a line that had no schedule can put a year of
 * interest months and a maturity row carrying the whole remaining principal
 * into a forecast the owner has not looked at. The "Napravi plan otplate"
 * button on Krediti has always said "Upisano: N rata"; a caller of this function that says
 * nothing is the same write with the disclosure removed.
 */
export async function recordCreditMovement(
  client: MovementClient,
  movement: CreditMovement & { credit_id: string; transaction_id?: string | null },
): Promise<
  | { ok: true; scheduleRewritten: boolean; monthsHeld: string[]; written: number }
  | {
    ok: false; message: string
    /**
     * Present, and true, only when the movement IS stored and what failed came
     * after it (the schedule rewrite). A caller that books something beside the
     * movement must then book it: the money moved, and stopping here would
     * leave half of it in. `reason` is the failure alone, for a caller that
     * says it in its own words. Absent on every other failure, where nothing
     * was stored or it is not known whether it was.
     */
    recorded?: true; reason?: string
  }
> {
  // What the catch below has to know. A bare "Failed to fetch" after the
  // movement was stored reads as "it did not work" and the repayment is
  // entered again.
  //
  // `sending` is true from the moment the insert is attempted and is read only
  // after `recorded`, so the pair says: stored, possibly stored, or not yet.
  let sending = false
  let recorded = false
  try {
    const { data: credit, error: creditErr } = await client
      .from('credits')
      .select(CREDIT_COLUMNS)
      .eq('id', movement.credit_id)
      .single()
    if (creditErr || !credit) {
      return { ok: false, message: `Kredit nije mogao da se pročita: ${creditErr?.message ?? 'nije pronađen'}.` }
    }
    if (credit.kind !== 'revolving') {
      return { ok: false, message: 'Kretanja ima samo revolving linija; anuitetni kredit se otplaćuje po planu otplate.' }
    }

    const before = await readMovements(client, movement.credit_id)
    if ('message' in before) return { ok: false, message: before.message }

    // A principal with no movement behind it would be overwritten by the
    // mirror on this first movement (Ruling R14). Asked before anything else:
    // until the opening draw is on file, no other answer about this line is
    // one the ledger can give.
    const unopened = refuseUnopenedLine(credit, before.movements)
    if (unopened) return { ok: false, message: `${unopened} Kretanje nije upisano.` }

    const today = new Date().toISOString().slice(0, 10)
    const refused = refuseMovement(movement, before.movements, {
      drawnOn: credit.disbursement_date,
      maturity: credit.maturity_date,
      today,
      limit: credit.credit_limit == null ? null : Number(credit.credit_limit),
      name: credit.name ?? undefined,
      currency: credit.currency ?? undefined,
    })
    if (refused) return { ok: false, message: refused }

    sending = true
    const { error: writeErr } = await client.from('credit_movements').insert({
      credit_id: movement.credit_id,
      moved_on: movement.moved_on,
      kind: movement.kind,
      amount: movement.amount,
      transaction_id: movement.transaction_id ?? null,
    })
    if (writeErr) {
      // The database's own refusal of a draw over the limit (the trigger raises
      // check_violation): its sentence is the owner's, already in Serbian, and
      // nothing was stored. Known by its code, and by its words when a client
      // does not carry the code through.
      if (writeErr.code === '23514' || String(writeErr.message ?? '').includes('preko limita od')) {
        return { ok: false, message: String(writeErr.message) }
      }
      return { ok: false, message: `Upis kretanja nije uspeo: ${writeErr.message}` }
    }
    recorded = true

    const after = (reason: string) => ({
      ok: false as const,
      message: notRewritten(reason),
      recorded: true as const,
      reason,
    })

    // The schedule, from the movement's own month, priced on the credit as it
    // was read above (not read twice).
    const written = await repriceRevolving(client, movement.credit_id, movement.moved_on.slice(0, 7), credit)
    if (!written.ok) return after(written.message)
    return {
      ok: true,
      scheduleRewritten: written.rewritten,
      monthsHeld: written.monthsHeld,
      written: written.written,
    }
  } catch (e) {
    const what = e instanceof Error ? e.message : String(e)
    if (recorded) return { ok: false, message: notRewritten(what), recorded: true, reason: what }
    // Thrown while the insert was in flight: the request may have landed.
    if (sending) {
      return {
        ok: false,
        message: `${what} — ne zna se da li je kretanje upisano. Pogledajte kretanja na liniji pre nego što ga unesete ponovo.`,
      }
    }
    return { ok: false, message: what }
  }
}

/** What `repriceRevolving` prices a line from: the `credits` columns it reads. */
export interface PricedCredit {
  kind?: string | null
  disbursement_date?: string | null
  maturity_date?: string | null
  rate_margin?: number | string | null
  principal_amount?: number | string | null
  day_count?: number | string | null
}

/**
 * Reprices a revolving line's interest schedule from `fromMonth` ('YYYY-MM'),
 * on the movements and rate resets the database holds now.
 *
 * The tail of `recordCreditMovement`, taken out (Mintflow delivery 2, Task 5)
 * so that a removed credit payment (`creditPaymentRemoval.ts`) can reprice
 * the line whose movement the database deleted with it, by the same rule: the
 * movements and resets read again, `revolvingSchedule` from that month,
 * `rewriteSchedule` from that month. `recordCreditMovement` calls it with
 * the credit it has already read and checked; any other caller leaves
 * `credit` out and it is read here, and refused unless the line is
 * revolving -- an annuity's schedule is the bank's and the app never
 * generates one.
 *
 * `rewritten`, `written` and `monthsHeld` are `rewriteSchedule`'s, and mean
 * what they mean there: `rewritten: false` is a line that cannot be priced,
 * whose old rows were left standing.
 *
 * A PostgREST error comes back as `{ ok: false, message }`. A THROWN error is
 * not converted, as in `readMovements`: `recordCreditMovement`'s catch knows
 * the movement was stored by then and says so, and a caller of its own
 * catches it itself.
 */
export async function repriceRevolving(
  client: MovementClient,
  creditId: string,
  fromMonth: string,
  credit?: PricedCredit,
): Promise<
  | { ok: true; rewritten: boolean; written: number; monthsHeld: string[] }
  | { ok: false; message: string }
> {
  let line = credit
  if (!line) {
    const { data, error } = await client.from('credits').select(CREDIT_COLUMNS).eq('id', creditId).single()
    if (error || !data) {
      return { ok: false, message: `Kredit nije mogao da se pročita: ${error?.message ?? 'nije pronađen'}.` }
    }
    if (data.kind !== 'revolving') {
      return { ok: false, message: 'Aplikacija obračunava plan otplate samo revolving linije; plan anuitetnog kredita je bankin.' }
    }
    line = data as PricedCredit
  }

  // Read again rather than appending anything just written: it is what the
  // database holds, which is what the balance on the line is made of.
  const now = await readMovements(client, creditId)
  if ('message' in now) return { ok: false, message: now.message }

  const resets = await readResets(client, creditId)
  if ('message' in resets) return { ok: false, message: resets.message }

  const month = fromMonth.slice(0, 7)
  const margin = line.rate_margin == null ? null : Number(line.rate_margin)
  const schedule = revolvingSchedule({
    principal: Number(line.principal_amount) || 0,
    margin,
    resets: resets.resets,
    fromMonth: month,
    maturity: line.maturity_date || '',
    billingDay: Number(String(line.disbursement_date || '').slice(8, 10)) || undefined,
    movements: now.movements,
    dayCount: line.day_count == null ? 365 : Number(line.day_count),
  })

  const written = await rewriteSchedule(client, creditId, schedule, month)
  if (!written.ok) return { ok: false, message: written.message }
  return { ok: true, rewritten: written.rewritten, written: written.written, monthsHeld: written.monthsHeld }
}

/**
 * The two silences a recorded movement can leave behind, spoken.
 *
 * `scheduleRewritten: false` means the line cannot be priced — no benchmark,
 * no maturity — and ITS OLD SCHEDULE ROWS WERE LEFT STANDING. Budžet i
 * prognoza and Novčani tok go on reading them as a forecast of a balance the
 * line no longer has, and only the owner can decide what to do about it.
 *
 * `monthsHeld` are months whose scheduled row was kept because a partly paid
 * instalment stands in its place, so their interest keeps the figure it had
 * BEFORE the movement. A repayment backdated into such a month has not
 * repriced it. Named as `mm.gggg`, the way the owner writes a month.
 *
 * THE INSTALMENT COUNT IS NOT ONE OF THESE, and that is the whole reason there
 * are two functions. See `sayWhatTheScheduleWrote` below: a sentence pushed in
 * here holds the dialog open with its button dead, which is right for something
 * the owner must decide about and wrong for something he only needs to see.
 *
 * Neither silence is an error and neither may be swallowed. KREDITI is named
 * -- the word on the sidebar, not the page's slug -- because that is where the
 * owner has to go and the "Napravi plan otplate" button is there.
 *
 * IT LIVES BESIDE THE FUNCTION WHOSE RESULT IT READS, and not in either dialog:
 * the bank statement and the transaction dialog both call it, and a sentence
 * imported from one large component into another drags every import of the
 * first along with it.
 *
 * ── A REMOVED PAYMENT LEAVES THE SAME TWO SILENCES (ruling T5a) ────────────
 *
 * Removing a credit payment deletes its movement and reprices the line
 * (`creditPaymentRemoval.ts`), and the reprice can leave the line unpriced or
 * hold a part-paid month exactly as a recorded movement can. `by: 'removal'`
 * says the same two sentences with the removal in place of the movement;
 * `'statement'` and `'row'` with a deleted statement or a deleted ledger row
 * (`creditPaymentRemoval.repriceAndSay`); `'edit'` with a payment changed in
 * the entry dialog -- made another type, or posted again. The default is the
 * movement, word for word as before. `'drawdown'` with a drawdown changed in
 * the entry dialog, `'drawdownRemoved'` with one taken off there: neither is a
 * payment.
 */
export function sayWhatTheScheduleDid(
  into: string[],
  name: string,
  done: { scheduleRewritten: boolean; monthsHeld: string[] },
  by: 'movement' | 'removal' | 'statement' | 'row' | 'edit' | 'drawdown' | 'drawdownRemoved' = 'movement',
): string[] {
  const happened = by === 'removal' ? 'otplata je uklonjena'
    : by === 'edit' ? 'otplata je izmenjena'
    : by === 'drawdown' ? 'povlačenje je izmenjeno'
    : by === 'drawdownRemoved' ? 'povlačenje je uklonjeno'
      : by === 'statement' ? 'izvod je obrisan'
        : by === 'row' ? 'red je obrisan'
          : 'kretanje je upisano'
  const since = by === 'removal' ? 'uklanjanja ove otplate'
    : by === 'edit' ? 'izmene ove otplate'
    : by === 'drawdown' ? 'izmene ovog povlačenja'
    : by === 'drawdownRemoved' ? 'uklanjanja ovog povlačenja'
      : by === 'statement' ? 'brisanja izvoda'
        : by === 'row' ? 'brisanja reda'
          : 'ovog kretanja'
  if (!done.scheduleRewritten) {
    into.push(
      `${name}: ${happened}, ali plan otplate kamate nije mogao da se prepiše — `
      + 'linija nema referentnu stopu ili datum dospeća, pa kamata ne može da se obračuna. '
      + 'Rate koje su ranije napravljene i dalje stoje, i Budžet i prognoza i Novčani tok '
      + 'ih i dalje čitaju. Ispravite liniju na stranici Krediti i ponovo napravite plan otplate.')
  }
  if (done.monthsHeld.length > 0) {
    into.push(
      `${name}: za ${done.monthsHeld.map(srMonth).join(', ')} ostaje kamata od pre ${since}, `
      + 'jer tu stoji delimično plaćena rata, koja nije prepisana.')
  }
  return into
}

/**
 * What the rewrite WROTE, which the owner needs to see and does not have to
 * decide anything about.
 *
 * A line that had never had a schedule gets one from its first recorded
 * movement: a monthly interest row to maturity AND A MATURITY ROW CARRYING THE
 * WHOLE REMAINING PRINCIPAL, and Budžet i prognoza and the cash timeline read
 * them the moment they are there. In Mintflow the dialog said "Transaction
 * updated!" and shut itself after a second and a half. The generate button on
 * Krediti has always said "Upisano: N rata" for the same write.
 *
 * ── WHY THIS IS NOT `sayWhatTheScheduleDid` ────────────────────────────────
 *
 * Both dialogs answer a non-empty note from that function by HOLDING THEMSELVES
 * OPEN with the post/update button dead. That is right for the two silences it
 * speaks: a stale forecast still standing, or a month that kept its old price,
 * are things the owner has to act on, and a dialog that shuts itself is a
 * dialog that was not read.
 *
 * A COUNT IS NOT A DECISION. Put through the same channel it would hold the
 * dialog open on every revolving repayment and drawdown this application ever
 * records, for a sentence that asks nothing. So it goes on the success screen,
 * which closes by itself.
 *
 * A rewrite that wrote NOTHING is not reported: there is no forecast for him to
 * go and look at. `written > 0` alone, with no `scheduleRewritten &&` in front
 * of it: a rewrite that did not happen reports `written: 0`, so the second
 * condition would be a guard no test could ever turn red.
 */
export function sayWhatTheScheduleWrote(
  into: string[],
  name: string,
  done: { written: number },
): string[] {
  if (done.written > 0) {
    into.push(
      `${name}: u plan otplate kamate, od ovog kretanja nadalje, upisano je `
      + `${countOf(done.written, 'rata', 'rate', 'rata')}. Budžet i prognoza i Novčani tok `
      + `${done.written === 1 ? 'je' : 'ih'} već čitaju.`)
  }
  return into
}

const notRewritten = (reason: string) =>
  // KREDITI, which is what the sidebar says, and the button by its label. The
  // slug is `credits` and the component is `RevolvingCredits`, and neither is
  // a word the owner can look for; a message that sends him somewhere he
  // cannot find is a message that names a control that does not exist.
  `Kretanje JE upisano — ne unosite ga ponovo. Plan otplate nije prepisan: ${reason} `
  + 'Napravite ga ponovo na stranici Krediti, dugmetom „Napravi plan otplate“.'

/**
 * Every movement the line has, paged.
 *
 * This read is what `refuseMovement` weighs a repayment against and what the
 * rewritten schedule is priced from. PostgREST answers at most 1000 rows to any
 * request and does not say it stopped, so past a thousand movements on one line
 * an unpaged read would judge a repayment against an arbitrary thousand of them
 * — refusing or accepting it with no error. Paged on a unique sort: `id` last,
 * since paging against a tie can put a row on two pages or on none.
 *
 * A PostgREST error comes back as a message, as it always did. A THROWN error
 * (the network failing under a client that does not convert it) is not
 * converted: the caller's `catch` knows whether the movement was stored by then
 * and says so, and a message made here would lose that.
 */
async function readMovements(
  client: MovementClient, creditId: string,
): Promise<{ movements: CreditMovement[] } | { message: string }> {
  try {
    const movements = await fetchAllPages<CreditMovement>((from, to) =>
      client
        .from('credit_movements')
        .select('id, moved_on, kind, amount')
        .eq('credit_id', creditId)
        .order('moved_on').order('id')
        .range(from, to))
    return { movements }
  } catch (e) {
    if (e instanceof Error) throw e
    return { message: `Čitanje kretanja nije uspelo: ${(e as { message?: string })?.message ?? String(e)}` }
  }
}

async function readResets(
  client: MovementClient, creditId: string,
): Promise<{ resets: RateReset[] } | { message: string }> {
  const { data, error } = await client
    .from('credit_rate_resets')
    .select('effective_from, reference_rate')
    .eq('credit_id', creditId)
    .order('effective_from')
  if (error) return { message: `Čitanje promena kamatne stope nije uspelo: ${error.message}` }
  // `numeric` is a string off the wire, and `rateOn` drops a reset whose rate is
  // not a finite number — which would read every priced line as unpriced.
  return {
    resets: ((data || []) as any[]).map(r => ({
      effective_from: r.effective_from,
      reference_rate: Number(r.reference_rate),
    })),
  }
}
