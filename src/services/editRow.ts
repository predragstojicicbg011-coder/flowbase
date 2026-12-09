// ─── A saved row, read fresh for the entry dialog ───────────────────────────
//
// Edit on the Transactions page opens `TransactionDialog` on a row read again
// from the table it lives in, a pass-through as much as a transaction. The read
// lives here so every caller reads the same columns (Mintflow 114b8b5).
//
// Mintflow also masks an employee partner's name here for a reader who may not
// open Payroll. FlowBase has no such mask anywhere — partners carry no
// employee flag — so the row is handed over as read.

import type { MovementClient } from './recordCreditMovement'
import type { TxTable } from './transactionMove'

/** The columns and embeds `TransactionDialog` reads off a saved row. */
export const EDIT_SELECT = '*, companies(name,currencies), banks(name), partners(name)'

/**
 * The row by id from its table. A row that is gone — deleted in another tab
 * since the list was read — is said, not opened empty.
 */
export async function readRowForEdit(
  client: MovementClient, table: TxTable, id: string,
): Promise<{ ok: true; row: any } | { ok: false; message: string }> {
  const { data, error } = await client.from(table).select(EDIT_SELECT).eq('id', id).maybeSingle()
  if (error || !data) {
    return { ok: false, message: `Stavka nije mogla da se otvori: ${error?.message ?? 'više ne postoji'}.` }
  }
  return { ok: true, row: data }
}
