// Which month of its spread a share is: "Faktura F-77 (3/12)".
//
// A spread bill's cost is booked as one row per month (20261212100000), each
// a child of the bill. A report that drills into the P&L meets those rows by
// id and would otherwise show twelve rows with the same number and no way to
// tell them apart. The position is the share's place among its parent's live
// shares by date (then id), out of the parent's `spread_months`.
//
// A payroll posting's rows are children too, of a parent with no
// `spread_months`: they get no position and stay as they were.
import { chunkIds, fetchAllPages, fetchByIds } from '../utils/fetchAllPages'

export type SpreadPosition = { parentId: string; seq: number; of: number }

type Row = { id: string; parent_invoice_id: string | null; invoice_date: string | null }

const byDateThenId = (a: Row, b: Row): number => {
  const da = a.invoice_date || ''
  const db = b.invoice_date || ''
  if (da !== db) return da < db ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * The position of each of `invoiceIds` that is a month of a spread bill.
 * Ids that are not (a bill, a payroll row, a deleted share) are left out.
 * `client` is a parameter so the function can be driven by a stub.
 */
export async function spreadPositions(client: any, invoiceIds: string[]): Promise<Map<string, SpreadPosition>> {
  const out = new Map<string, SpreadPosition>()
  const ids = Array.from(new Set(invoiceIds.filter(Boolean)))
  if (ids.length === 0) return out

  const rows = await fetchByIds<Row>(ids, chunk =>
    client.from('invoices').select('id, parent_invoice_id, invoice_date').in('id', chunk))
  const children = rows.filter(r => r.parent_invoice_id)
  if (children.length === 0) return out

  const parentIds = Array.from(new Set(children.map(r => r.parent_invoice_id as string)))
  const parents = await fetchByIds<{ id: string; spread_months: number | null }>(parentIds, chunk =>
    client.from('invoices').select('id, spread_months').in('id', chunk))
  const months = new Map<string, number>()
  for (const p of parents) if (p.spread_months != null) months.set(p.id, Number(p.spread_months))
  const spreadParents = parentIds.filter(id => months.has(id))
  if (spreadParents.length === 0) return out

  // Every live share of those parents: up to 120 each, so paged.
  const siblings: Row[] = []
  for (const chunk of chunkIds(spreadParents)) {
    siblings.push(...await fetchAllPages<Row>((from, to) =>
      client.from('invoices').select('id, parent_invoice_id, invoice_date')
        .in('parent_invoice_id', chunk).is('deleted_at', null)
        .order('invoice_date', { ascending: true }).order('id', { ascending: true })
        .range(from, to)))
  }
  const byParent = new Map<string, Row[]>()
  for (const s of siblings) {
    const list = byParent.get(s.parent_invoice_id as string) || []
    list.push(s)
    byParent.set(s.parent_invoice_id as string, list)
  }
  byParent.forEach(list => list.sort(byDateThenId))

  for (const c of children) {
    const parentId = c.parent_invoice_id as string
    const of = months.get(parentId)
    if (of == null) continue
    const seq = (byParent.get(parentId) || []).findIndex(s => s.id === c.id) + 1
    if (seq > 0) out.set(c.id, { parentId, seq, of })
  }
  return out
}

/** `F-77 (3/12)`: a document number with its place in the spread. */
export function withSpreadPosition(documentNo: string | null | undefined, pos: SpreadPosition): string {
  return [documentNo || '', `(${pos.seq}/${pos.of})`].filter(Boolean).join(' ')
}
