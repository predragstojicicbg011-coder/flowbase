import { softDeleteRow, type SupabaseLike } from './writeOrder'
import type { MovementClient } from './recordCreditMovement'
import type { TxTable } from './transactionMove'

// ─── Moving a row between `transactions` and `passthrough` ──────────────────
//
// A type change that crosses tables is a MOVE: the row is inserted in the
// other table and soft-deleted in its own. What used to be lost on the way:
//
//   THE STATEMENT IT BELONGS TO. `import_batch_id` is what "Obriši izvod"
//   (`delete_statement_cascade`) takes a row by. A moved row written without
//   it outlived its statement.
//
//   ITS STATEMENT LINE (FlowBase only). `statement_line_id` names the bank
//   statement line the row was booked from; account balances are read from
//   the lines, and the line is the bank's, so a row that changes table stays
//   booked from the same line. Carried like the batch.
//
//   ITS FINGERPRINT. `import_hash` is unique per table and the index still
//   counts soft-deleted rows, while the importer's duplicate check reads both
//   tables and cannot see a soft-deleted one. So the destination carries the
//   hash — the line is still known as imported — and the source has to lose
//   it, or "Obriši izvod" followed by the same file again refuses the line on
//   the unique index of the table it left. `delete_statement_cascade` clears
//   hashes only on LIVE rows, and a soft-deleted row cannot be written from the
//   client at all, so the hash is cleared while the source is still live:
//   before the soft delete, never after it.
//
//   WHAT POINTS AT IT. A row that paid invoices releases them (its links are
//   deleted, and the caller refreshes those invoices' statuses). A paired
//   pass-through releases its partner back to `unpaired`. Both are undone if
//   the move does not complete.
//
// THE ORDER. Everything that can be put back is written first; the soft delete
// is the LAST write, because nothing on the client can undo it. A failure
// before it puts back what was released and takes the new row back out, and
// the message says whether that worked.
//
// Ported from Mintflow (f16c68e, 8277fc9); every sentence is Serbian.

export type DbClient = MovementClient & SupabaseLike

export interface SourceRow {
  table: TxTable
  id: string
  importHash: string | null
  importBatchId: string | null
  /** The statement line it was booked from (`statement_lines`), or null. */
  statementLineId: string | null
  /** Pass-through only; null otherwise. */
  pairId: string | null
}

/** The row being moved or converted, as the facts this file needs about it. */
export function sourceRowOf(table: TxTable, row: any): SourceRow {
  return {
    table,
    id: row?.id,
    importHash: row?.import_hash ?? null,
    importBatchId: row?.import_batch_id ?? null,
    statementLineId: row?.statement_line_id ?? null,
    pairId: table === 'passthrough' ? (row?.pair_id ?? null) : null,
  }
}

/**
 * The batch, fingerprint and statement line a row written in place of the
 * source carries. Spread, never null: a row typed in by hand has none of
 * them, and is written exactly as it always was.
 */
export function carriedImport(src: SourceRow): { import_hash?: string; import_batch_id?: string; statement_line_id?: string } {
  return {
    ...(src.importHash ? { import_hash: src.importHash } : {}),
    ...(src.importBatchId ? { import_batch_id: src.importBatchId } : {}),
    ...(src.statementLineId ? { statement_line_id: src.statementLineId } : {}),
  }
}

export interface Released {
  /** The source's `import_hash` was set to null, and has to be put back on undo. */
  hashCleared: boolean
  /** The deleted `invoice_transaction_links` rows, whole. */
  links: Record<string, unknown>[]
  /** The pass-through partner as it was before it was released. */
  partner: { id: string; pair_id: string | null; status: string } | null
}

/** Refused by `releaseSource`: the payment holds an indexed invoice's currency difference. */
export const HELD_BY_INDEXED = 'Ovo plaćanje zatvara fakturu vezanu za valutu — prvo odvojite fakturu, pa ga premestite.'

type ReleaseResult =
  | { ok: true; released: Released }
  | { ok: false; message: string; released: Released }

const nothingReleased = (): Released => ({ hashCleared: false, links: [], partner: null })

/**
 * Let go of what the source row holds, before it is soft-deleted or turned
 * into something else: its fingerprint, the invoices it paid, its pair.
 *
 * `clearHash` (default true) is false for a row that stays where it is under
 * the same id and keeps its fingerprint — a `transactions` row converted in
 * place. Its undo then has no hash to put back.
 *
 * On a failure the steps already taken are in `released`, and the CALLER
 * restores them with `restoreSource`, together with whatever else it wrote.
 */
export async function releaseSource(
  client: DbClient,
  src: SourceRow,
  opts: { releaseLinks: boolean; clearHash?: boolean },
): Promise<ReleaseResult> {
  const released = nothingReleased()
  const failed = (message: string): ReleaseResult => ({ ok: false, message, released })

  // 0. A payment that settled an indexed invoice holds the currency
  //    difference booked with it (`index_difference_of_tx`, 20261212120000).
  //    Moved, retyped or converted, it would leave that difference behind:
  //    the invoice is detached first, which releases the difference with it.
  if (src.table === 'transactions') {
    const { data: held, error: heldErr } = await client.from('transactions')
      .select('id').eq('index_difference_of_tx', src.id).is('deleted_at', null)
    if (heldErr) return failed(`Nije moglo da se pročita da li ovo plaćanje zatvara fakturu vezanu za valutu (${heldErr.message}).`)
    if (held && held.length > 0) return failed(HELD_BY_INDEXED)
  }

  // 1. The fingerprint, while the row is still live and the client may write it.
  if (src.importHash && opts.clearHash !== false) {
    const { data, error } = await client.from(src.table)
      .update({ import_hash: null }).eq('id', src.id).select('id')
    if (error) return failed(`Oznaka uvoza stavke nije mogla da se ukloni (${error.message}).`)
    if (!data || data.length === 0) {
      return failed(`Oznaka uvoza stavke nije mogla da se ukloni: stavka ${src.id} nije pronađena.`)
    }
    released.hashCleared = true
  }

  // 2. The invoices it paid. Only a `transactions` row carries links, and none
  //    is a legitimate answer: a direct row pays nothing.
  if (opts.releaseLinks && src.table === 'transactions') {
    const { data, error } = await client.from('invoice_transaction_links')
      .delete().eq('transaction_id', src.id).select('*')
    if (error) return failed(`Fakture koje je ovo plaćanje zatvorilo nisu mogle da se odvoje (${error.message}).`)
    released.links = (data || []) as Record<string, unknown>[]
  }

  // 3. Its pair. A partner that is gone, or that has been paired with another
  //    entry since, is not this row's to release.
  if (src.pairId) {
    const { data: partner, error: readErr } = await client.from('passthrough')
      .select('id, pair_id, status').eq('id', src.pairId).maybeSingle()
    if (readErr) return failed(`Par ove prolazne stavke nije mogao da se pročita (${readErr.message}).`)
    if (partner && partner.pair_id === src.id) {
      const { data, error } = await client.from('passthrough')
        .update({ pair_id: null, status: 'unpaired' }).eq('id', partner.id).select('id')
      if (error) return failed(`Par ove prolazne stavke nije mogao da se odvoji (${error.message}).`)
      if (!data || data.length === 0) {
        return failed(`Par ove prolazne stavke nije mogao da se odvoji: stavka ${partner.id} nije pronađena.`)
      }
      released.partner = { id: partner.id, pair_id: partner.pair_id ?? null, status: partner.status }
    }
  }

  return { ok: true, released }
}

/**
 * Put back what `releaseSource` let go of, in reverse order: the pair, the
 * links, the fingerprint. Every step is attempted even when one fails, and
 * the message names each one that did.
 */
export async function restoreSource(
  client: DbClient,
  src: SourceRow,
  released: Released,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const left: string[] = []

  if (released.partner) {
    const { id, pair_id, status } = released.partner
    const { data, error } = await client.from('passthrough')
      .update({ pair_id, status }).eq('id', id).select('id')
    if (error || !data || data.length === 0) {
      left.push(`prolazna stavka ${id} je ostala neuparena (${error?.message ?? 'nijedan red se nije poklopio'})`)
    }
  }

  if (released.links.length > 0) {
    const { data, error } = await client.from('invoice_transaction_links')
      .insert(released.links).select('invoice_id')
    if (error || !data || data.length < released.links.length) {
      const ids = released.links.map(l => String(l.invoice_id)).join(', ')
      left.push(`veze sa fakturama nisu vraćene — fakture ${ids} (${error?.message ?? 'nije upisan svaki red'})`)
    }
  }

  if (released.hashCleared && src.importHash) {
    const { data, error } = await client.from(src.table)
      .update({ import_hash: src.importHash }).eq('id', src.id).select('id')
    if (error || !data || data.length === 0) {
      left.push(`oznaka uvoza stavke nije vraćena (${error?.message ?? 'nijedan red se nije poklopio'})`)
    }
  }

  return left.length === 0 ? { ok: true } : { ok: false, message: left.join('; ') }
}

/** How the two tables are named in a sentence about a move. */
const WORDS: Record<TxTable, { original: string; made: string; madeNew: string; idLabel: string }> = {
  transactions: {
    original: 'originalna transakcija', made: 'transakcija',
    madeNew: 'nova transakcija', idLabel: 'transakciju',
  },
  passthrough: {
    original: 'originalna prolazna stavka', made: 'prolazna stavka',
    madeNew: 'nova stavka', idLabel: 'prolaznu stavku',
  },
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/**
 * Move a row to the other table: insert it there carrying its batch and
 * fingerprint, release what the source holds, soft-delete the source.
 *
 * `releasedInvoiceIds` are the invoices that lost this payment; their stored
 * status is the caller's to refresh. A FAILED move answers them too when the
 * undo could not put everything back — the links may be gone for good — so
 * the caller refreshes them on that path as well. Empty when nothing changed.
 */
export async function moveRow(
  client: DbClient,
  src: SourceRow,
  to: TxTable,
  payload: Record<string, unknown>,
): Promise<
  | { ok: true; newId: string; releasedInvoiceIds: string[] }
  | { ok: false; message: string; releasedInvoiceIds: string[] }
> {
  if (!src.id) {
    return { ok: false, message: 'Ova stavka nema ID, pa ne može da se premesti. Ništa nije promenjeno.', releasedInvoiceIds: [] }
  }

  // 1. The new row. A refusal here (a closed month, most often) is the
  //    database's own sentence, and nothing has been written yet.
  const { data: made, error: insErr } = await client.from(to)
    .insert({ ...payload, ...carriedImport(src) }).select('id').single()
  if (insErr || !made?.id) {
    return {
      ok: false,
      message: `${insErr?.message ?? 'Baza nije vratila red.'} Ništa nije promenjeno.`,
      releasedInvoiceIds: [],
    }
  }
  const newId: string = made.id

  const from = WORDS[src.table]
  const into = WORDS[to]

  const idsOf = (released: Released) =>
    Array.from(new Set(released.links.map(l => String(l.invoice_id))))

  /**
   * Put back what was released, take the new row out, and say how that went.
   * The invoices are answered only when the put-back failed: links written
   * back leave the stored status exactly as it was.
   */
  const undo = async (released: Released, step: 'release' | 'remove', why: string) => {
    const restored = await restoreSource(client, src, released)
    return {
      ok: false as const,
      message: await takeBackAndSay(restored, step, why),
      releasedInvoiceIds: restored.ok ? [] : idsOf(released),
    }
  }

  const takeBackAndSay = async (
    restored: { ok: true } | { ok: false; message: string },
    step: 'release' | 'remove',
    why: string,
  ) => {
    const { data: gone, error: delErr } = await client.from(to).delete().eq('id', newId).select('id')
    const takeBack = delErr?.message ?? (!gone || gone.length === 0 ? 'nijedan red se nije poklopio' : null)
    const reason = step === 'remove' ? `${capital(from.original)} nije mogla da se ukloni (${why}).` : why

    if (restored.ok && !takeBack) {
      return `${reason} ${capital(into.made)} je povučena — ništa nije promenjeno.`
    }

    const twice = `Iznos je sada evidentiran dva puta — ${into.idLabel} ${newId} treba ručno obrisati.`
    if (restored.ok && step === 'remove') {
      // The sentence the dialog has always used for this case.
      return `${capital(into.made)} je napravljena, ali ${from.original} nije mogla da se ukloni (${why}), `
        + `a ni ${into.madeNew} nije mogla da se povuče (${takeBack}). ${twice}`
    }
    const notBack = restored.ok ? '' : ` Nije sve moglo da se vrati: ${restored.message}.`
    const tail = takeBack
      ? ` Ni ${into.made} nije mogla da se povuče (${takeBack}). ${twice}`
      : ` ${capital(into.made)} je povučena. Proverite da je ${from.original} netaknuta pre nego što sačuvate ponovo.`
    return `${reason}${notBack}${tail}`
  }

  // 2. Let go of what the source holds, while it is still live.
  const release = await releaseSource(client, src, { releaseLinks: true })
  if (!release.ok) {
    return undo(release.released, 'release', release.message)
  }

  // 3. The soft delete, last: nothing on the client can take it back.
  const del = await softDeleteRow(client, src.table, src.id)
  if (!del.ok) {
    return undo(release.released, 'remove', del.message)
  }

  const releasedInvoiceIds = idsOf(release.released)
  return { ok: true, newId, releasedInvoiceIds }
}
