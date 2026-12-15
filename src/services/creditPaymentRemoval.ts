// ─── A credit payment, read and removed as one ──────────────────────────────
//
// A credit payment is a bank line (the money that left, no P&L) and its
// principal and interest rows (the legs). Since 20261209090000 every leg names
// its payment in `credit_payment_id` and the instalment it paid in
// `credit_installment_id`, and `remove_credit_payment` takes the whole payment
// off in one database transaction: its own amount off each instalment, its
// rows soft-deleted, its revolving movements deleted.
//
// What the database cannot do is reprice a revolving line: the pricer is
// TypeScript (`revolvingSchedule`). So the function answers which lines it
// moved, with the month of the earliest movement it deleted on each, and this
// file reprices them through `repriceRevolving` -- the same tail
// `recordCreditMovement` runs after a movement is recorded. That step is not
// atomic with the removal: a reprice that fails leaves the payment removed and
// SAYS so, naming the "Napravi plan otplate" button that repairs it.
//
// Ported from Mintflow delivery 2, Task 5 (through e0fe7bd). The sentences are
// FlowBase's own, in Serbian; the note shapes are FlowBase's (`Glavnica` /
// `Kamata`, cut at " | stavka izvoda: " and " | bank line: ").
//
// ── Which rows are a payment's ──────────────────────────────────────────────
//
// A payment's id is its bank line's id. A payment typed in the dialog has no
// bank line, and its id is its first leg's id; that leg points at itself. The
// rows of payment P are the live rows with `id = P` or `credit_payment_id = P`
// (20261209090000's header). `readCreditPayment` finds P the way
// `credit_payment_of` (20261209100000) does, and asks of the rows what
// `remove_credit_payment` asks before it will remove them (ruling P2), so the
// app never offers a removal the database is going to refuse as not linked.

import type { TxTable } from './transactionMove'
import { repriceRevolving, sayWhatTheScheduleDid } from './recordCreditMovement'
import { srMonth } from './sef/archiveClient'

/** A PostgREST-shaped client, narrowed to what this file uses. */
export interface RemovalClient {
  from(table: string): any
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: any; status?: number }>
}

/**
 * What the owner reads when a payment cannot be removed as one -- both when
 * the app sees it first and when the database refuses it as
 * CREDIT_PAYMENT_NOT_LINKED or CREDIT_PAYMENT_INSTALMENT_UNKNOWN. For him
 * they are one thing: a payment that cannot be removed as one.
 */
export const NOT_LINKED =
  'Ova otplata kredita je proknjižena pre nego što su njeni redovi glavnice i kamate povezani sa njom, a nisu '
  + 'mogli bezbedno da se povežu, pa ovde ne može da se izmeni ili ukloni kao jedna otplata. Obrišite njene redove '
  + 'jedan po jedan u Glavnoj knjizi i proknjižite je ponovo.'

export type CreditPaymentRead =
  | { ok: false; message: string }
  /**
   * `empty`: a credit-payment BANK LINE with nothing of a payment left on it
   * (`isEmptyBankLine`) -- a re-post that stopped after its removal leaves
   * one. Not a dead end: it is posted again as it stands (ruling T8a).
   */
  | { ok: true; linked: false; empty?: true }
  | {
    ok: true
    linked: true
    paymentId: string
    bankLine: Record<string, any> | null
    legs: Record<string, any>[]
    /** The only credit it touches; null when it touches none or several (`creditIds`). */
    creditId: string | null
    /** Every credit it touches, sorted: owners of the instalments its legs paid, and lines its movements moved. */
    creditIds: string[]
    installmentIds: string[]
    /** Its amount, or null when it has no bank line and its legs are in more than one currency. */
    amount: number | null
    currency: string | null
    /** No bank line, and its legs in more than one currency: there is no one figure to show. */
    mixedCurrency: boolean
    date: string
    revolvingRepayment: boolean
  }

/** One instalment the removal took money off: `remove_credit_payment`'s `instalments`. */
export interface InstalmentTakenOff {
  id: string
  creditId: string
  installmentNo: number
  paidBefore: number
  paidAfter: number
}

/** One instalment whose payer stamp moved with nothing taken off: its `restamped`. */
export interface InstalmentRestamped {
  id: string
  creditId: string
  installmentNo: number
  transactionId: string | null
}

export type RemovalResult =
  | {
    ok: true
    paymentId: string
    removedIds: string[]
    /** `kept_bank_line`: the bank line left standing when it was asked to be kept, else null. */
    keptBankLine: string | null
    instalments: InstalmentTakenOff[]
    restamped: InstalmentRestamped[]
    /** `reprice`: each revolving line whose movements went, from the month of its earliest. */
    reprice: { creditId: string; fromMonth: string }[]
    creditsReopened: number
    movementsDeleted: number
    invoiceLinksRemoved: number
    /** One sentence per line that could not be repriced. Empty when every one was. */
    repriceNotes: string[]
  }
  /**
   * `notKnown`: the call threw or its answer was lost, so it may have
   * committed -- a caller showing a list refreshes it.
   */
  | { ok: false; notLinked?: true; notKnown?: true; message: string }

// ── The instalment-row test ─────────────────────────────────────────────────

/** The two typed-wording separators `creditNote` has written, newest first. */
const STATEMENT_WORDING = ' | stavka izvoda: '
const BANK_WORDING = ' | bank line: '
// `^(Glavnica|Kamata|Principal|Interest) — .*#[0-9]+(\s|\||$)`, as the SQL
// writes it. Postgres `.` crosses a newline; `[\s\S]` does here too. Postgres
// `\s` is `[[:space:]]`, the six ASCII spaces; JS `\s` would also take a
// no-break space and the other Unicode spaces, so they are spelled out.
// `Principal`/`Interest` are the labels written before 2026-10-08.
const INSTALMENT_ROW = /^(Glavnica|Kamata|Principal|Interest) — [\s\S]*#[0-9]+([ \t\n\r\f\v]|\||$)/

/** The note before any typed bank wording, as the SQL cuts it. */
const noteHead = (note: string | null | undefined) =>
  (note ?? '').split(STATEMENT_WORDING)[0].split(BANK_WORDING)[0]

/**
 * Ruling P2, the mirror of `public.credit_payment_instalment_unknown(uuid,
 * uuid[])` (20261209100000): true when a row of payment `paymentId`, other
 * than its bank line, reads as a principal or interest row of an instalment
 * and carries no `credit_installment_id`.
 *
 * "Reads as an instalment row": the note before any typed bank wording
 * (`split_part(split_part(note, ' | stavka izvoda: ', 1), ' | bank line: ',
 * 1)`) is `Glavnica — … #n` or `Kamata — … #n` (or the older `Principal` /
 * `Interest`), with `#n` followed by a space, a bar or the end. A revolving
 * line's principal row prints no `#n`; when the line's own name holds one
 * (`Glavnica — Linija #3 (…)`) it is recognised by the name of a revolving
 * line OF THE ROW'S COMPANY and is not read as one.
 *
 * `revolving` is every revolving line the caller can see, with its company.
 * Keep this and the SQL function saying the same thing: the database refuses
 * what this says yes to, and the other way round the app hides a removal the
 * database would have done.
 */
export function creditPaymentInstalmentUnknown(
  paymentId: string,
  rows: { id: string; company_id?: string | null; pl_impact?: boolean | null; credit_installment_id?: string | null; note?: string | null }[],
  revolving: { company_id?: string | null; name: string }[],
): boolean {
  return rows.some(l => {
    if (l.id === paymentId && l.pl_impact !== true) return false
    if (l.credit_installment_id != null) return false
    const head = noteHead(l.note)
    if (!INSTALMENT_ROW.test(head)) return false
    // SQL `=`: a null company equals nothing, not even another null.
    return !revolving.some(c => l.company_id != null && c.company_id === l.company_id
      && head.startsWith(`Glavnica — ${c.name} (`))
  })
}

// ── Reading ─────────────────────────────────────────────────────────────────

const ROW_COLUMNS =
  'id, company_id, bank_id, type, pl_impact, amount, currency, transaction_date, created_at, note, '
  + 'credit_payment_id, credit_installment_id, deleted_at'

const NOT_THERE = 'Taj red ne postoji, već je obrisan ili vam nije vidljiv.'

const byId = (a: Record<string, any>, b: Record<string, any>) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const cents = (n: number) => Math.round(n * 100) / 100

/**
 * Whether `row` is an EMPTY credit-payment bank line (ruling T8a): a
 * credit-payment row off the P&L (`pl_impact` false) that no live leg names,
 * that recorded no movement on a line, and that no instalment names as its
 * payer. All of them, or it is not empty: a line whose instalment still
 * carries its id paid something, and posting it again would pay it twice.
 *
 * AND NO UNLINKED NEIGHBOUR (ruling T8c): no live credit-payment leg naming
 * no payment (`pl_impact` true, `credit_payment_id` null) of the same
 * company, bank and day. A line posted before the links has legs that cannot
 * name it, and an instalment whose stamp a later payer took; any such leg
 * beside it may be its own, so it is read as not empty -- and stays
 * NOT_LINKED. Conservative on purpose: partner and statement number are not
 * asked, being often null on old rows.
 *
 * `row` must hold `id`, `type`, `pl_impact`, `credit_payment_id`,
 * `company_id`, `bank_id` and `transaction_date`. A read that fails is an
 * answer of its own: nothing is known, so nothing is posted.
 */
export async function isEmptyBankLine(
  client: RemovalClient, row: Record<string, any>,
): Promise<{ ok: true; empty: boolean } | { ok: false; message: string }> {
  if (row.type !== 'credit_payment' || row.pl_impact !== false || row.credit_payment_id) return { ok: true, empty: false }
  // The same place, a null matched as null (`.eq` never matches one).
  const at = (q: any, col: string) => (row[col] == null ? q.is(col, null) : q.eq(col, row[col]))
  const neighbours = at(at(at(client.from('transactions').select('id')
    .eq('type', 'credit_payment').eq('pl_impact', true).is('credit_payment_id', null).is('deleted_at', null),
  'company_id'), 'bank_id'), 'transaction_date')
  const [legs, moves, stamped, unlinked] = await Promise.all([
    client.from('transactions').select('id').eq('credit_payment_id', row.id).is('deleted_at', null),
    client.from('credit_movements').select('id').eq('transaction_id', row.id),
    client.from('credit_installments').select('id').eq('transaction_id', row.id),
    neighbours,
  ])
  if (legs.error) return { ok: false, message: `Redovi otplate nisu mogli da se pročitaju: ${legs.error.message}` }
  if (unlinked.error) return { ok: false, message: `Redovi proknjiženi pored nje nisu mogli da se pročitaju: ${unlinked.error.message}` }
  if (moves.error) return { ok: false, message: `Njena kretanja nisu mogla da se pročitaju: ${moves.error.message}` }
  if (stamped.error) return { ok: false, message: `Rate koje je platila nisu mogle da se pročitaju: ${stamped.error.message}` }
  return {
    ok: true,
    empty: (legs.data || []).length === 0 && (moves.data || []).length === 0 && (stamped.data || []).length === 0
      && (unlinked.data || []).length === 0,
  }
}

/**
 * The credit payment a transactions row belongs to, with all its live rows.
 *
 * `{ ok: true, linked: false }` is a row of no linked payment -- a leg written
 * before the links, a bank line no live row names -- AND a linked payment one
 * of whose instalment rows carries no instalment link: the database refuses
 * to remove that one as a payment too (ruling P2), so for the app it is the
 * same answer. Of those, a bank line with nothing of a payment left on it
 * also says `empty: true` (`isEmptyBankLine`, ruling T8a).
 *
 * `amount` and `currency` are the bank line's when it has one: what left the
 * account. A payment typed without a bank line is the sum of its legs, which
 * are all in the credit's currency; if they are not (`mixedCurrency`), both
 * are null rather than added up across currencies.
 *
 * `creditIds` are the credits of the instalments its legs paid and the lines
 * of the movements it recorded; `creditId` is the one of them when there is
 * exactly one. A payment over several credits, or in mixed currencies, is
 * still read as linked (ruling T6a): the database removes it as one, so a
 * delete must be able to; a caller that needs one credit or one figure says
 * so itself.
 */
export async function readCreditPayment(client: RemovalClient, rowId: string): Promise<CreditPaymentRead> {
  const { data: row, error } = await client
    .from('transactions').select(ROW_COLUMNS).eq('id', rowId).is('deleted_at', null).maybeSingle()
  if (error) return { ok: false, message: `Red nije mogao da se pročita: ${error.message}` }
  if (!row) return { ok: false, message: NOT_THERE }

  // The payment, as credit_payment_of finds it: a leg names it; a row a live
  // leg names is one -- whatever its pl_impact, as there.
  let paymentId: string | null = row.credit_payment_id ?? null
  if (!paymentId) {
    const { data: named, error: namedErr } = await client
      .from('transactions').select('id').eq('credit_payment_id', row.id).is('deleted_at', null)
    if (namedErr) return { ok: false, message: `Redovi otplate nisu mogli da se pročitaju: ${namedErr.message}` }
    if ((named || []).length > 0) paymentId = row.id
  }
  if (!paymentId) {
    const empty = await isEmptyBankLine(client, row)
    if (!empty.ok) return empty
    return empty.empty ? { ok: true, linked: false, empty: true } : { ok: true, linked: false }
  }

  // Its live rows: the payment's own row, and every row that names it.
  const [own, named] = await Promise.all([
    client.from('transactions').select(ROW_COLUMNS).eq('id', paymentId).is('deleted_at', null),
    client.from('transactions').select(ROW_COLUMNS).eq('credit_payment_id', paymentId).is('deleted_at', null),
  ])
  if (own.error || named.error) {
    return { ok: false, message: `Redovi otplate nisu mogli da se pročitaju: ${(own.error ?? named.error).message}` }
  }
  const unique = new Map<string, Record<string, any>>()
  for (const r of [...(own.data || []), ...(named.data || [])] as Record<string, any>[]) unique.set(r.id, r)
  const rows = Array.from(unique.values()).sort(byId)
  if (!rows.some(r => r.id === row.id)) return { ok: false, message: NOT_THERE }

  // Ruling P2, asked as the database asks it.
  const companies = Array.from(new Set(rows.map(r => r.company_id).filter(Boolean)))
  const { data: lines, error: linesErr } = companies.length === 0
    ? { data: [], error: null }
    : await client.from('credits').select('name, company_id').eq('kind', 'revolving').in('company_id', companies)
  if (linesErr) return { ok: false, message: `Kreditne linije nisu mogle da se pročitaju: ${linesErr.message}` }
  if (creditPaymentInstalmentUnknown(paymentId, rows as any, (lines || []) as any)) return { ok: true, linked: false }

  const bankLine = rows.find(r => r.id === paymentId && r.pl_impact !== true) ?? null
  const legs = rows.filter(r => r !== bankLine)
  const installmentIds = Array.from(new Set(
    legs.map(l => l.credit_installment_id).filter((x): x is string => typeof x === 'string'),
  )).sort()

  // The credits: of the instalments its legs paid ...
  const owners = new Set<string>()
  if (installmentIds.length > 0) {
    const { data: insts, error: instErr } = await client
      .from('credit_installments').select('id, credit_id').in('id', installmentIds)
    if (instErr) return { ok: false, message: `Rate koje je platila nisu mogle da se pročitaju: ${instErr.message}` }
    for (const i of (insts || []) as any[]) if (i.credit_id) owners.add(String(i.credit_id))
  }
  // ... and of the movements it recorded (a revolving repayment).
  const { data: moves, error: movesErr } = await client
    .from('credit_movements').select('credit_id, kind, transaction_id').in('transaction_id', rows.map(r => r.id))
  if (movesErr) return { ok: false, message: `Njena kretanja nisu mogla da se pročitaju: ${movesErr.message}` }
  const repay = ((moves || []) as any[]).find(m => m.kind === 'repay')
  for (const m of (moves || []) as any[]) if (m.credit_id) owners.add(String(m.credit_id))
  const creditIds = Array.from(owners).sort()

  let amount: number | null
  let currency: string | null
  let mixedCurrency = false
  if (bankLine) {
    amount = Number(bankLine.amount) || 0
    currency = String(bankLine.currency ?? '')
  } else {
    const currencies = Array.from(new Set(legs.map(l => String(l.currency ?? ''))))
    mixedCurrency = currencies.length > 1
    amount = mixedCurrency ? null : cents(legs.reduce((s, l) => s + (Number(l.amount) || 0), 0))
    currency = mixedCurrency ? null : currencies[0] ?? ''
  }

  const anchor = bankLine ?? rows.find(r => r.id === paymentId) ?? legs[0]
  return {
    ok: true,
    linked: true,
    paymentId,
    bankLine,
    legs,
    creditId: creditIds.length === 1 ? creditIds[0] : null,
    creditIds,
    installmentIds,
    amount,
    currency,
    mixedCurrency,
    date: String(anchor?.transaction_date ?? ''),
    revolvingRepayment: !!repay,
  }
}

// ── Removing ────────────────────────────────────────────────────────────────

/** 'YYYY-MM' as "03.2027", the way the owner writes a month. Anything else is said as it came. */
const monthSaid = (ym: string) => (/^\d{4}-\d{2}/.test(ym) ? srMonth(ym) : ym)

/**
 * What a reprice follows: a removed payment, a deleted statement, one deleted
 * row, or a payment changed in the entry dialog -- made another type, or
 * posted again -- where "removed" would not be what the owner did. `drawdown`
 * is a drawdown changed in the entry dialog, `drawdownRemoved` one taken off
 * there: neither is a payment.
 */
export type RepriceAfter = 'removal' | 'statement' | 'row' | 'edit' | 'drawdown' | 'drawdownRemoved'

const DONE: Record<RepriceAfter, string> = {
  removal: 'Otplata je uklonjena',
  statement: 'Izvod je obrisan',
  row: 'Red je obrisan',
  edit: 'Otplata je izmenjena',
  drawdown: 'Povlačenje je izmenjeno',
  drawdownRemoved: 'Povlačenje je uklonjeno',
}

const repriceNote = (credit: string, fromMonth: string, reason: string, by: RepriceAfter) =>
  `${DONE[by]}, ali plan otplate kamate za ${credit} nije mogao ponovo da se obračuna od ${monthSaid(fromMonth)}: `
  + `${reason.trim().replace(/\.+$/, '')}. Otvorite liniju na stranici Krediti i pritisnite „Napravi plan otplate“.`

/**
 * The line's name for the note, or null when it cannot be read: such a line is
 * named as a line, never by its id -- "za revolving liniju" after a
 * preposition, "Revolving linija" where it opens the sentence.
 */
async function lineName(client: RemovalClient, creditId: string): Promise<string | null> {
  try {
    const { data } = await client.from('credits').select('name').eq('id', creditId).maybeSingle()
    return data?.name ? String(data.name) : null
  } catch {
    return null
  }
}

/**
 * Reprices each revolving line a removal moved, in the order given, and
 * returns one sentence per line that needs the owner: a reprice that failed
 * (naming "Napravi plan otplate"), or one that rewrote nothing or held a
 * part-paid month at its old figure (ruling T5a, `sayWhatTheScheduleDid`'s
 * sentences). Empty when every line was repriced cleanly. A line that fails
 * does not stop the next one.
 *
 * Shared by every delete that can take a movement off a revolving line: this
 * file's removal, the one-row cascade in Glavna knjiga and the statement
 * delete (`statementDelete.ts`), so the three say it in the same words. `by`
 * names what happened before it -- the payment removed, the statement
 * deleted, the row deleted -- so the sentence opens with what is true.
 */
export async function repriceAndSay(
  client: RemovalClient,
  reprice: { creditId: string; fromMonth: string }[],
  by: RepriceAfter = 'removal',
): Promise<string[]> {
  const notes: string[] = []
  for (const { creditId, fromMonth } of reprice) {
    let reason: string | null = null
    let silent: { scheduleRewritten: boolean; monthsHeld: string[] } | null = null
    try {
      const done = await repriceRevolving(client, creditId, fromMonth)
      if (!done.ok) reason = done.message
      // Ruling T5a: a reprice that wrote nothing, or held a part-paid month at
      // its old figure, is said -- in `sayWhatTheScheduleDid`'s sentences.
      else if (!done.rewritten || done.monthsHeld.length > 0) {
        silent = { scheduleRewritten: done.rewritten, monthsHeld: done.monthsHeld }
      }
    } catch (e) {
      reason = e instanceof Error ? e.message : String(e)
    }
    if (reason !== null) notes.push(repriceNote((await lineName(client, creditId)) ?? 'revolving liniju', fromMonth, reason, by))
    else if (silent) sayWhatTheScheduleDid(notes, (await lineName(client, creditId)) ?? 'Revolving linija', silent, by)
  }
  return notes
}

/**
 * What the delete question in Glavna knjiga says of a linked payment
 * (`writeOrder.linkedPaymentConfirmText`): whether it has a bank line, how
 * many rows besides it, how many distinct instalments its legs name, and the
 * credits' names. A credit whose name cannot be read is left out, never
 * named by its id; the question then says "njen kredit".
 */
export interface LinkedPaymentSummary {
  bankLine: boolean
  rows: number
  instalments: number
  credits: string[]
  revolvingRepayment: boolean
}

export async function summarizeForDelete(
  client: RemovalClient,
  payment: Extract<CreditPaymentRead, { linked: true }>,
): Promise<LinkedPaymentSummary> {
  // Every credit it touches, by name, in the order of `creditIds`; one whose
  // name cannot be read is left out.
  let credits: string[] = []
  if (payment.creditIds.length > 0) {
    try {
      const { data, error } = await client.from('credits').select('id, name').in('id', payment.creditIds)
      if (!error) {
        const byCredit = new Map(((data || []) as any[]).map(c => [String(c.id), c.name]))
        credits = payment.creditIds.map(id => byCredit.get(id)).filter(Boolean).map(String)
      }
    } catch {
      credits = []
    }
  }
  return {
    bankLine: payment.bankLine !== null,
    rows: payment.legs.length,
    instalments: payment.installmentIds.length,
    credits,
    revolvingRepayment: payment.revolvingRepayment,
  }
}

/** `CODE: sentence` -> the code and the sentence. */
const CODED = /^(CREDIT_PAYMENT_[A-Z_]+): ([\s\S]*)$/
const NOT_LINKED_CODES = new Set(['CREDIT_PAYMENT_NOT_LINKED', 'CREDIT_PAYMENT_INSTALMENT_UNKNOWN'])
/** `no_data_found`: the row is not there or not live. Its sentence is the database's. */
const NOT_THERE_CODE = 'P0002'

const num = (x: unknown) => Number(x) || 0

/** A call whose outcome is not known: thrown, or answered with no SQLSTATE. */
const notKnown = (what: string) =>
  `${what} — ne zna se da li je otplata uklonjena. Pogledajte njene redove pre nego što pokušate ponovo.`

/**
 * Removes the whole credit payment `rowId` belongs to, through
 * `remove_credit_payment`, then reprices each revolving line it names.
 *
 * `keepBankLine` keeps the bank line (a payment re-posted on the same line);
 * `handHashTo` hands the bank line's import fingerprint to the row that
 * replaces it, so the statement line imports exactly once. `by` is what the
 * reprice sentences open with (`repriceAndSay`): the entry dialog passes
 * `'edit'`, because there the payment is changed, not only removed.
 *
 * A refusal is the database's sentence, code stripped: the role gate (42501,
 * never read as "not there"), "not there" (read by its errcode, P0002), a
 * closed month, a bad keep or fingerprint target. Not linked, in either of
 * its two codes, is `notLinked` with NOT_LINKED. A call that throws, or an
 * error with no SQLSTATE (a lost answer, `status: 0`), is said as not known:
 * it may have committed (Task 5 review I-1).
 *
 * Once the database has answered, the removal is done and stays `ok: true`. A
 * line that could not be repriced adds a sentence to `repriceNotes`; the next
 * line is still repriced. So does a reprice that rewrote nothing (an unpriced
 * line, whose old rows still stand) or held a part-paid month at its old
 * figure (ruling T5a), in `sayWhatTheScheduleDid`'s sentences.
 */
export async function removeCreditPayment(
  client: RemovalClient,
  rowId: string,
  opts: { keepBankLine?: boolean; handHashTo?: { table: TxTable; id: string }; by?: RepriceAfter } = {},
): Promise<RemovalResult> {
  let answer: { data: any; error: any; status?: number }
  try {
    answer = await client.rpc('remove_credit_payment', {
      p_row: rowId,
      p_keep_bank_line: opts.keepBankLine === true,
      p_hash_to_table: opts.handHashTo?.table ?? null,
      p_hash_to_id: opts.handHashTo?.id ?? null,
    })
  } catch (e) {
    return { ok: false, notKnown: true, message: notKnown(e instanceof Error ? e.message : String(e)) }
  }

  const { data, error } = answer
  if (error) {
    const message = String(error.message ?? error)
    // A lost answer. postgrest-js does not throw when the response to a POST
    // is lost: it answers `{ error: { message: 'TypeError: Failed to fetch',
    // code: '' }, status: 0 }`. The removal is one transaction that may have
    // committed, so that is neither a refusal nor a success. Every refusal
    // the database gives on this path carries a SQLSTATE.
    if (!error.code || answer.status === 0) return { ok: false, notKnown: true, message: notKnown(message) }
    if (error.code === NOT_THERE_CODE) return { ok: false, message }
    const coded = CODED.exec(message)
    if (coded && NOT_LINKED_CODES.has(coded[1])) return { ok: false, notLinked: true, message: NOT_LINKED }
    return { ok: false, message: coded ? coded[2] : message }
  }

  const reprice = (Array.isArray(data?.reprice) ? data.reprice : [])
    .map((r: any) => ({ creditId: String(r.credit_id), fromMonth: String(r.from_month) }))
  const repriceNotes = await repriceAndSay(client, reprice, opts.by ?? 'removal')

  return {
    ok: true,
    paymentId: String(data?.payment_id ?? ''),
    removedIds: (Array.isArray(data?.removed_ids) ? data.removed_ids : []).map(String),
    keptBankLine: data?.kept_bank_line ?? null,
    instalments: (Array.isArray(data?.instalments) ? data.instalments : []).map((i: any) => ({
      id: String(i.id),
      creditId: String(i.credit_id),
      installmentNo: num(i.installment_no),
      paidBefore: num(i.paid_before),
      paidAfter: num(i.paid_after),
    })),
    restamped: (Array.isArray(data?.restamped) ? data.restamped : []).map((i: any) => ({
      id: String(i.id),
      creditId: String(i.credit_id),
      installmentNo: num(i.installment_no),
      transactionId: i.transaction_id ?? null,
    })),
    reprice,
    creditsReopened: num(data?.credits_reopened),
    movementsDeleted: num(data?.movements_deleted),
    invoiceLinksRemoved: num(data?.invoice_links_removed),
    repriceNotes,
  }
}
