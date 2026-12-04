// Deleting a posted statement, and everything it created.
//
// Shared by the two screens that list posted statements — the manual entry
// dialog and the bulk import — because the dangerous part of this is the
// SENTENCE, not the delete. It removes transactions, the invoice allocations
// they carried and the credit instalments they closed, which means invoices
// reading `paid` go back to owing money. Nobody should find that out
// afterwards. Two copies of that warning would drift, and the one that
// drifted would be the one somebody read.

import { fmtMoney } from '../utils/formatters'
import { toLineMovements, type LineMovement } from './writeOrder'

export interface DeletionCounts {
  /**
   * The statement's own lines in `transactions` -- NOT counting the principal
   * and interest legs its credit payments posted, which are `creditLegs`.
   */
  transactions: number
  /**
   * The principal and interest rows the statement's credit payments posted
   * beside their bank lines (`type = 'credit_payment'`, `pl_impact` true).
   * They carry the batch since 20261125090000, so the delete takes them too;
   * counted apart so that one credit payment does not read as three lines.
   * Optional so a count built before it existed still reads.
   */
  creditLegs?: number
  /**
   * The statement's credit BANK LINES (`credit_payment`, `pl_impact` not true)
   * that no instalment points to: credit payments posted before 20261125090000,
   * whose legs carry no batch and whose instalment was never stamped. The
   * delete cannot find their legs or their instalments. null when it could not
   * be read; optional so a count built before it existed still reads.
   */
  unlinkedCreditLines?: number | null
  passthroughs: number
  /**
   * The statement's lines on a company account (`statement_lines` of the
   * batch, 20261130150000): what the delete takes off the account balances.
   * null when they could not be counted; optional so a count built before
   * they existed still reads.
   */
  statementLines?: number | null
  /**
   * The drawdowns and repayments the statement recorded on revolving lines
   * (`credit_movements` whose bank line is in the batch): the cascade deletes
   * them, and each one moves its line's balance back. null when they could
   * not be read; optional so a count built before they existed still reads.
   */
  movements?: LineMovement[] | null
  /** Distinct invoices this statement allocated against. */
  invoiceIds: string[]
  /** Those of them that currently read as paid, by invoice number. */
  closing: string[]
}

/**
 * What the owner is asked, before anything is touched.
 *
 * Every figure is named. The invoices that will stop reading as paid are
 * listed, up to eight of them, because "3 invoice allocations" does not tell
 * anybody which of their suppliers is about to be owed money again.
 */
export function deletionWarning(fileName: string | null | undefined, c: DeletionCounts): string {
  const lines = [
    `Obrisati „${fileName || 'ovaj izvod'}“ i sve što je proknjižio?`,
    '',
    `· transakcija: ${c.transactions}`,
  ]
  const legs = c.creditLegs ?? 0
  if (legs > 0) {
    lines.push(`· redova glavnice i kamate iz otplata kredita: ${legs}`)
  }
  if (c.passthroughs > 0) {
    lines.push(`· prolaznih stavki: ${c.passthroughs}`)
  }
  if ((c.statementLines ?? 0) > 0) {
    lines.push(`· redova izvoda (stanje računa): ${c.statementLines}`)
  }
  if (c.invoiceIds.length > 0) {
    lines.push(`· raspodela na fakture: ${c.invoiceIds.length}`)
    if (c.closing.length > 0) {
      lines.push('')
      lines.push(`Fakture koje se sada vode kao plaćene i ponovo će imati dug (${c.closing.length}):`)
      lines.push(c.closing.slice(0, 8).join(', ')
        + (c.closing.length > 8 ? ` i još ${c.closing.length - 8}` : ''))
    }
  }
  const unlinked = c.unlinkedCreditLines
  if (unlinked === null) {
    lines.push('')
    lines.push(UNLINKED_UNKNOWN)
  } else if ((unlinked ?? 0) > 0) {
    lines.push('')
    lines.push(`Stavki otplate kredita koje nisu vezane za svoju ratu: ${unlinked}.`)
    lines.push(UNLINKED_WARNING)
  }
  if (c.statementLines === null) {
    lines.push('')
    lines.push(LINES_UNKNOWN)
  }
  const moved = movementLines(c.movements)
  if (moved.length > 0) {
    lines.push('')
    lines.push(...moved)
  }
  lines.push('')
  lines.push('Ovo se ne može poništiti odavde.')
  return lines.join('\n')
}

/** The statement's movements on revolving lines could not be read. */
export const MOVEMENTS_UNKNOWN = 'Nije bilo moguće proveriti povlačenja i povraćaje glavnice koje je ovaj '
  + 'izvod upisao na revolving linijama. Ako ih ima, brisanje ih uklanja i dug tih linija se vraća na '
  + 'iznos pre ovog izvoda.'

/**
 * The revolving lines whose balance the delete moves, by name, with what goes
 * back on each (Mintflow 3122e03 + 555e321): a repayment is owed again, a
 * drawdown is no longer owed. The interest schedule is the one thing the
 * delete cannot put back, so the owner is told where to make it again.
 */
function movementLines(movements: LineMovement[] | null | undefined): string[] {
  if (movements === null) return [MOVEMENTS_UNKNOWN]
  if (!movements || movements.length === 0) return []
  const byLine = new Map<string, { name: string; currency: string; repay: number; draw: number }>()
  for (const m of movements) {
    const key = `${m.name}|${m.currency}`
    const line = byLine.get(key) || { name: m.name, currency: m.currency, repay: 0, draw: 0 }
    line[m.kind] += m.amount
    byLine.set(key, line)
  }
  const money = (n: number, currency: string) => fmtMoney(Math.round(n * 100) / 100, currency).trim()
  const out = [`Revolving linije čiji se dug menja ovim brisanjem (${byLine.size}):`]
  byLine.forEach(l => {
    const what: string[] = []
    if (l.repay > 0) what.push(`povraćaj glavnice ${money(l.repay, l.currency)} se poništava — linija ponovo duguje taj iznos`)
    if (l.draw > 0) what.push(`povlačenje ${money(l.draw, l.currency)} se poništava — linija više ne duguje taj iznos`)
    out.push(`· „${l.name}“: ${what.join('; ')}`)
  })
  out.push('Plan otplate kamate tih linija to još ne zna — posle brisanja otvorite svaku na stranici Krediti '
    + 'i pritisnite „Napravi plan otplate“.')
  return out
}

/** The statement's lines could not be counted. *(plan wording)* */
export const LINES_UNKNOWN = 'Nije bilo moguće proveriti redove izvoda; brisanje ih svejedno uklanja.'

/** What an old credit payment leaves behind when its statement is deleted. */
export const UNLINKED_WARNING =
  'Proknjižene su pre nego što je izvod pamtio svoje redove glavnice i kamate, pa ih ovo brisanje '
  + 'NE uklanja i NE vraća njihove rate na neplaćene. Pre nego što isti izvod ponovo uvezete, ručno '
  + 'obrišite te redove glavnice i kamate (strana Transakcije), a njihove rate vratite na neplaćene '
  + 'dugmetom „Vrati na neplaćeno“ na strani Krediti — inače će otplata biti proknjižena dvaput, a kao '
  + 'plaćena biće označena sledeća rata.'

/** The same, when the check itself could not be read. */
export const UNLINKED_UNKNOWN =
  'Nije bilo moguće proveriti otplate kredita ovog izvoda. Ako ih ima i proknjižene su pre nego što '
  + 'je izvod pamtio svoje redove glavnice i kamate, ovo brisanje te redove NE uklanja i NE vraća '
  + 'njihove rate na neplaćene. Rata se vraća dugmetom „Vrati na neplaćeno“ na strani Krediti.'

/**
 * What was actually done, in the same terms the warning used.
 *
 * `transactions_deleted` counts EVERY row of the batch in `transactions`, the
 * credit legs included. Given the counts the warning was built from, the
 * figure is split back into lines and legs so it reads as the warning did.
 */
export function deletionSummary(r: any, counts?: Pick<DeletionCounts, 'creditLegs'>): string {
  const d = (r || {}) as any
  const all = d.transactions_deleted ?? 0
  const legs = Math.min(counts?.creditLegs ?? 0, all)
  return `Obrisano transakcija: ${all - legs}`
    + (legs > 0 ? `, redova glavnice i kamate iz otplata kredita: ${legs}` : '')
    + ((d.passthroughs_deleted ?? 0) > 0 ? `, prolaznih stavki: ${d.passthroughs_deleted}` : '')
    + `, uklonjeno raspodela: ${d.allocations_removed ?? 0}`
    + ((d.installments_reopened ?? 0) > 0 ? `, ponovo otvoreno rata kredita: ${d.installments_reopened}` : '')
    + ((d.credits_reopened ?? 0) > 0 ? `, ponovo otvoreno kredita: ${d.credits_reopened}` : '')
    // A movement is the one thing here that MOVED A BALANCE, and no screen in
    // this application can remove one — so when the cascade has removed some
    // (20261204100000), the owner is told, and told that the interest
    // schedule they rewrote is the one thing the delete could not put back
    // (Mintflow 2a5d69c).
    + ((d.movements_deleted ?? 0) > 0
      ? `, uklonjeno povlačenja i povraćaja glavnice sa revolving linija: ${d.movements_deleted}`
      : '')
    + ((d.invoices_restated ?? 0) > 0 ? `, faktura kojima se promenio status: ${d.invoices_restated}` : '')
    + ((d.statement_lines_removed ?? 0) > 0 ? `, uklonjeno redova izvoda: ${d.statement_lines_removed}` : '')
    + '.'
    + ((d.movements_deleted ?? 0) > 0
      ? ' Te linije duguju koliko su dugovale pre ovog izvoda, ali njihov plan otplate kamate to još ne zna'
        + ' — otvorite svaku na stranici Krediti i pritisnite „Napravi plan otplate“.'
      : '')
}

/** Count what a batch holds, before asking. Soft-deleted rows are excluded. */
export async function gatherDeletion(supabase: any, batchId: string): Promise<DeletionCounts> {
  const [{ count: txCount }, { count: legCount, error: legErr }, { count: ptCount }, { data: links }, lineCount] = await Promise.all([
    supabase.from('transactions').select('id', { count: 'exact', head: true })
      .eq('import_batch_id', batchId).is('deleted_at', null),
    // The credit legs among them (see `creditLegs`). A failed read counts
    // none apart, which is how the warning read before they carried the batch.
    supabase.from('transactions').select('id', { count: 'exact', head: true })
      .eq('import_batch_id', batchId).is('deleted_at', null)
      .eq('type', 'credit_payment').eq('pl_impact', true),
    supabase.from('passthrough').select('id', { count: 'exact', head: true })
      .eq('import_batch_id', batchId).is('deleted_at', null),
    supabase.from('invoice_transaction_links')
      .select('invoice_id, transactions!inner(import_batch_id)')
      .eq('transactions.import_batch_id', batchId),
    // The batch's lines on a company account. A failed read is said, not
    // counted as none: the delete takes them all the same.
    Promise.resolve(supabase.from('statement_lines').select('id', { count: 'exact', head: true })
      .eq('import_batch_id', batchId))
      .then((r: any) => (r?.error ? null : (r?.count ?? 0)), () => null),
  ])

  const invoiceIds = Array.from(new Set((links || []).map((l: any) => l.invoice_id))) as string[]
  const { data: affected } = invoiceIds.length > 0
    ? await supabase.from('v_invoice_status')
        .select('invoice_number, calculated_status').in('id', invoiceIds)
    : { data: [] as any[] }

  const creditLegs = legErr ? 0 : Math.min(legCount ?? 0, txCount ?? 0)
  const movements = await batchMovements(supabase, batchId)
  return {
    transactions: (txCount ?? 0) - creditLegs,
    creditLegs,
    unlinkedCreditLines: await countUnlinkedCreditLines(supabase, batchId),
    passthroughs: ptCount ?? 0,
    statementLines: lineCount,
    movements,
    invoiceIds,
    closing: (affected || [])
      .filter((i: any) => i.calculated_status === 'paid')
      .map((i: any) => i.invoice_number || '(bez broja)'),
  }
}

/**
 * The batch's credit bank lines posted before their legs carried the batch
 * (see `unlinkedCreditLines`). null when any read fails.
 *
 * "No instalment points to it" alone is not enough: an instalment paid by two
 * NEW bank lines remembers only the second, so the first would read as old.
 * A line counts only when, besides, the batch holds NO stamped leg
 * (`credit_payment`, `pl_impact` true) on that line's date, bank and partner
 * -- the legs a new line writes beside itself.
 */
async function countUnlinkedCreditLines(supabase: any, batchId: string): Promise<number | null> {
  try {
    const { data: lines, error } = await supabase.from('transactions')
      .select('id, transaction_date, bank_id, partner_id')
      .eq('import_batch_id', batchId).is('deleted_at', null)
      .eq('type', 'credit_payment').not('pl_impact', 'is', true)
    if (error) return null
    const all = (lines || []) as any[]
    if (all.length === 0) return 0
    const { data: paid, error: paidErr } = await supabase.from('credit_installments')
      .select('transaction_id').in('transaction_id', all.map(l => l.id))
    if (paidErr) return null
    const linked = new Set(((paid || []) as any[]).map(i => i.transaction_id))
    const unlinked = all.filter(l => !linked.has(l.id))
    if (unlinked.length === 0) return 0
    const { data: legs, error: legErr } = await supabase.from('transactions')
      .select('transaction_date, bank_id, partner_id')
      .eq('import_batch_id', batchId).is('deleted_at', null)
      .eq('type', 'credit_payment').eq('pl_impact', true)
    if (legErr) return null
    const key = (r: any) => `${r.transaction_date ?? ''}|${r.bank_id ?? ''}|${r.partner_id ?? ''}`
    const stamped = new Set(((legs || []) as any[]).map(key))
    return unlinked.filter(l => !stamped.has(key(l))).length
  } catch {
    return null
  }
}

/**
 * The movements `delete_statement_cascade` will delete: those whose
 * transaction is in the batch (joined on the transaction, as the cascade
 * joins; a movement carries no batch). null when the read fails -- said, not
 * read as none.
 */
async function batchMovements(supabase: any, batchId: string): Promise<LineMovement[] | null> {
  try {
    const { data, error } = await supabase.from('credit_movements')
      .select('kind, amount, credits(name, currency), transactions!inner(import_batch_id)')
      .eq('transactions.import_batch_id', batchId)
    if (error || !Array.isArray(data)) return null
    return toLineMovements(data)
  } catch {
    return null
  }
}

/**
 * One call, one database transaction: a closed period refuses the whole batch
 * rather than leaving half a statement behind.
 */
export async function deleteStatementBatch(supabase: any, batchId: string): Promise<any> {
  const { data, error } = await supabase.rpc('delete_statement_cascade', {
    p_batch_id: batchId,
    p_deleted_by: null,
  })
  if (error) throw error
  return data
}
