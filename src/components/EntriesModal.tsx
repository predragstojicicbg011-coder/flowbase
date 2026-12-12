import React, { useState } from 'react'
import { supabase } from '../supabase'
import TransactionDialog from './TransactionDialog'
import InvoiceDialog from './InvoiceDialog'
import { byDateDesc } from '../services/expenseTree'
import { useDisplayCurrency } from '../contexts/DisplayCurrencyContext'
import { fmtMoney } from '../utils/formatters'
import { isRefundRow, REFUND_TAG } from '../services/refund'
import { spreadPositions, withSpreadPosition } from '../services/spreadPosition'

// ── Entries modal ───────────────────────────────────────────────────────────
//
// The drill-down every report shares: click a line, see the entries behind it,
// then choose one to edit. Overview first, editing second — jumping straight
// into an edit form is disorienting, because you have not yet seen which of the
// forty-four rows you are about to change.
//
// Lifted out of Budgeting so the Budgeting and Expense Analysis drill-downs are
// literally the same component rather than two that merely started out alike.
// Each page still owns its own query; only the chrome, the row and the edit
// flow live here.

export interface EntryBadge {
  label: string
  color: string
  bg: string
}

export const CF_BADGES: Record<string, EntryBadge> = {
  recurring: { label: 'Ponavljajući', color: 'var(--green)', bg: 'var(--green-bg)' },
  one_time: { label: 'Jednokratni', color: 'var(--amber)', bg: 'var(--amber-a12)' },
  accrual: { label: 'Razgraničenje', color: 'var(--blue)', bg: 'var(--blue-a12)' },
  capex: { label: 'Investicija', color: 'var(--text-2)', bg: 'var(--ink-a05)' },
  reimbursable: { label: 'Refund.', color: 'var(--pill-purple-fg)', bg: 'var(--pill-purple-bg)' },
}

export const INVOICE_BADGE = (label: string): EntryBadge =>
  ({ label, color: 'var(--blue)', bg: 'var(--blue-a12)' })

/** Which row in which table the Edit button has to fetch back. */
export interface EditTarget {
  table: 'transactions' | 'invoices'
  id: string
}

export interface EntryItem {
  id: string
  title: string
  date: string
  path?: string
  note?: string | null
  amount: number
  currency: string
  /** The book figures. The row prints the one for the display currency. */
  amount_rsd?: number | null
  amount_eur?: number | null
  /** `type` and `tx_subtype` of a transaction row, passed through as read, so a refund can be told from a credit note. */
  txType?: string | null
  txSubtype?: string | null
  badges?: EntryBadge[]
  edit: EditTarget
}

/**
 * How many entries a drill-down will fetch and show.
 *
 * Nobody reviews six hundred rows in a modal, and the export is there for the
 * full list. The cap also keeps the read-back below two limits that bite
 * silently: PostgREST truncates a response at 1000 rows without saying so, and
 * a GET URL carrying thousands of UUIDs is refused with a 414 long before that.
 *
 * It bounds only the `.in('id', …)` lookup this module performs — not the
 * caller's own query, which routinely returns far more than 1000 rows and has
 * to page through `fetchAllPages` to do so. The cap lives in `buildEntryItems`
 * rather than in each caller so a caller cannot forget it.
 */
export const DRILL_CAP = 300

/**
 * Turns a list of `v_pl_entries` ids into the full rows a drill-down shows.
 *
 * The view carries only what a tree or a budget cell needs to total correctly;
 * the partner, currency and note shown here are read back from the two tables
 * the view is built from. `source` tells the two apart — an invoice-sourced
 * row's id points at `invoices`, not `transactions`.
 *
 * `supabase` is a parameter rather than a module import so the function can be
 * driven by a stub — `EntriesModal.test.tsx` does exactly that, which is how
 * the cap below is tested without a database. (The module itself still imports
 * the real client, which `useEntryEditor` needs.)
 *
 * The cap keeps the MOST RECENT rows, so the input is sorted here rather than
 * trusted to arrive sorted. Slicing first and sorting the survivors is only
 * "most recent" for a caller that already hands over a descending list, and
 * Budgeting does not: its rows come back ordered by `pl_date` ascending,
 * because that ordering is chosen to make `.range()` paging deterministic, not
 * for display. That combination silently showed the first week of a month
 * under a heading claiming the newest 300.
 *
 * Returns the capped `items`, the `total` the caller asked for and whether the
 * cap bit, so the caller can say "showing 300 of 1,284" rather than implying
 * it is showing everything.
 */
export async function buildEntryItems(
  rows: { id: string; source?: string | null; pl_date?: string | null; date?: string | null }[],
  supabase: any,
): Promise<{ items: EntryItem[]; total: number; capped: boolean }> {
  const total = rows.length
  const capped = total > DRILL_CAP
  const page = [...rows].sort(byDateDesc).slice(0, DRILL_CAP)

  const isInvoice = (r: { source?: string | null }) => String(r.source || '').toLowerCase().startsWith('inv')
  const txIds = page.filter(r => r.id && !isInvoice(r)).map(r => r.id)
  const invIds = page.filter(r => r.id && isInvoice(r)).map(r => r.id)

  const [tx, inv] = await Promise.all([
    txIds.length === 0 ? Promise.resolve({ data: [], error: null }) : supabase
      .from('transactions')
      .select('id, type, tx_subtype, transaction_date, amount, amount_rsd, amount_eur, currency, pl_category, department, cf_type, note, partners(name)')
      .in('id', txIds),
    invIds.length === 0 ? Promise.resolve({ data: [], error: null }) : supabase
      .from('invoices')
      .select('id, invoice_date, invoice_number, parent_invoice_id, amount, amount_rsd, amount_eur, currency, pl_category, department, note, partners(name)')
      .in('id', invIds),
  ])
  if (tx.error) throw tx.error
  if (inv.error) throw inv.error

  // A month of a spread bill (20261212100000) says which month it is, and
  // its Edit opens the bill: the months are rewritten on every save of the
  // bill, so an edit made to one would not last. Only rows with a parent are
  // asked about; a payroll row's parent is not spread and stays as it was.
  const positions = await spreadPositions(supabase,
    ((inv.data || []) as any[]).filter(r => r.parent_invoice_id).map(r => r.id))

  const path = (r: any) => [r.pl_category, r.department && `/ ${r.department}`]
    .filter(Boolean).join(' ')

  const items = [
    ...((tx.data || []) as any[]).map(r => ({
      id: r.id,
      title: (r.partners as any)?.name || r.note || '—',
      date: r.transaction_date,
      path: path(r),
      note: r.note,
      amount: r.amount,
      currency: r.currency,
      amount_rsd: r.amount_rsd,
      amount_eur: r.amount_eur,
      txType: r.type,
      txSubtype: r.tx_subtype,
      badges: r.cf_type && CF_BADGES[r.cf_type] ? [CF_BADGES[r.cf_type]] : [],
      edit: { table: 'transactions' as const, id: r.id },
    })),
    ...((inv.data || []) as any[]).map(r => {
      const pos = positions.get(r.id)
      return {
        id: r.id,
        title: (r.partners as any)?.name || r.note || '—',
        date: r.invoice_date,
        path: path(r),
        note: r.note,
        amount: r.amount,
        currency: r.currency,
        amount_rsd: r.amount_rsd,
        amount_eur: r.amount_eur,
        badges: [INVOICE_BADGE(pos
          ? `Faktura ${withSpreadPosition(r.invoice_number, pos)}`
          : r.invoice_number || 'Faktura')],
        edit: { table: 'invoices' as const, id: pos ? pos.parentId : r.id },
      }
    }),
    // Still sorted after mapping, and not redundant with the sort above: the
    // two tables are read separately, so this is what interleaves them.
  ].sort(byDateDesc)

  return { items, total, capped }
}

/**
 * Opens the dialog an entry was created in.
 *
 * Deliberately the existing TransactionDialog / InvoiceDialog: a correction
 * made from a report then goes through the same validation, period lock and
 * audit trail as one made on the Transactions page.
 */
export function useEntryEditor(onDone: () => void) {
  const [editingTx, setEditingTx] = useState<any>(null)
  const [editingInvoice, setEditingInvoice] = useState<any>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState('')

  const openEntry = async (target: EditTarget) => {
    setBusyId(target.id)
    setError('')
    try {
      const select = target.table === 'invoices'
        ? '*, companies(name,currencies), partners(name)'
        : '*, companies(name,currencies), banks(name), partners(name)'
      const { data, error: err } = await supabase
        .from(target.table).select(select).eq('id', target.id).maybeSingle()
      if (err) throw err
      if (!data) throw new Error('Stavka nije pronađena — možda je obrisana.')
      if (target.table === 'invoices') setEditingInvoice(data); else setEditingTx(data)
    } catch (e: any) {
      setError(e.message || String(e))
    }
    setBusyId(null)
  }

  const finish = () => {
    setEditingTx(null)
    setEditingInvoice(null)
    onDone()
  }

  const editorNode = editingTx
    ? <TransactionDialog transaction={editingTx} onClose={finish} sourceTable="transactions" />
    : editingInvoice
      ? <InvoiceDialog invoice={editingInvoice} onClose={finish} />
      : null

  return { openEntry, editorNode, busyId, error }
}

export function EntriesModal({
  kicker, title, subtitle, footerLeft, onClose, children,
}: {
  kicker: string
  title: string
  subtitle: React.ReactNode
  footerLeft?: React.ReactNode
  onClose: () => void
  children: React.ReactNode
}) {
  return (
    <div style={em.overlay} onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={em.modal}>
        <div style={em.header}>
          <div>
            <div style={em.headerKicker}>{kicker}</div>
            <div style={em.headerTitle}>{title}</div>
            <div style={em.headerSub}>{subtitle}</div>
          </div>
          <button style={em.closeBtn} onClick={onClose} aria-label="Zatvori">×</button>
        </div>

        <div style={em.body}>{children}</div>

        <div style={em.footer}>
          {footerLeft && <div style={{ fontSize: '12px', color: 'var(--text-2)' }}>{footerLeft}</div>}
          <div style={{ marginLeft: 'auto' }}>
            <button style={em.closeFooterBtn} onClick={onClose}>Zatvori</button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function EntryRow({ item, onEdit, busy }: {
  item: EntryItem
  onEdit: (target: EditTarget) => void
  busy?: boolean
}) {
  const { currency, pick, format } = useDisplayCurrency()
  const book = pick(item)
  // A refund is a transaction with a minus. An invoice with a minus is a credit
  // note: it keeps its minus and is not tagged. The kind is read only by
  // `isRefundRow`, from what the row says: a missing subtype is not an expense.
  const refund = item.edit.table === 'transactions' && isRefundRow({
    type: item.txType, tx_subtype: item.txSubtype, amount: item.amount, amount_rsd: item.amount_rsd,
  })
  return (
    <div style={em.txRow}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-1)' }}>{item.title}</span>
          {(item.badges || []).map((b, i) => (
            <span key={i} style={{
              fontSize: '10px', padding: '2px 8px', borderRadius: '20px',
              background: b.bg, color: b.color, fontWeight: '500', letterSpacing: '0.02em',
            }}>{b.label}</span>
          ))}
          {refund && (
            <span style={{
              fontSize: '10px', padding: '2px 8px', borderRadius: '20px',
              background: 'var(--green-bg)', color: 'var(--green)', fontWeight: '500', letterSpacing: '0.02em',
            }}>{REFUND_TAG}</span>
          )}
        </div>
        <div style={{ fontSize: '11px', color: 'var(--text-2)' }}>
          {item.date}{item.path && <span> · {item.path}</span>}
        </div>
        {item.note && (
          <div style={{ fontSize: '11px', color: 'var(--text-3)', marginTop: '3px', fontStyle: 'italic' }}>
            {item.note.slice(0, 80)}{item.note.length > 80 ? '…' : ''}
          </div>
        )}
      </div>
      {/* The display-currency figure leads, because the total in the header
          is in it and this column has to be the thing that adds up to it.
          With the original currency bold instead, the eye sums 1.886 EUR +
          12.436 RSD and reads the header as wrong. The original amount stays,
          one line down, when it is in another currency. */}
      <div style={{ textAlign: 'right', flexShrink: 0, marginRight: '12px' }}>
        <div style={{ fontSize: '13px', fontWeight: '600', color: refund ? 'var(--green)' : 'var(--red)', fontFamily: "'DM Mono', monospace" }}>
          {book != null ? format(book) : fmtMoney(item.amount, item.currency)}
        </div>
        {item.currency !== currency && book != null && (
          <div style={{ fontSize: '11px', color: 'var(--text-2)', fontFamily: "'DM Mono', monospace" }}>
            {fmtMoney(item.amount, item.currency)}
          </div>
        )}
      </div>
      <button style={em.editBtn} onClick={() => onEdit(item.edit)} disabled={busy}
        title={item.edit.table === 'invoices' ? 'Izmeni fakturu' : 'Izmeni transakciju'}>
        {busy ? '…' : 'Izmeni'}
      </button>
    </div>
  )
}

export const em: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed', inset: 0,
    background: 'var(--shade-a65)',
    backdropFilter: 'blur(4px)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 1001,
  },
  modal: {
    background: 'var(--surface)',
    border: '1px solid var(--ink-a10)',
    borderRadius: '16px',
    width: '760px', maxWidth: '95vw', maxHeight: '85vh',
    display: 'flex', flexDirection: 'column',
    overflow: 'hidden',
    boxShadow: '0 24px 60px var(--shade-a60)',
  },
  header: {
    background: 'var(--surface-deep)',
    padding: '1.1rem 1.5rem',
    display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
    borderBottom: '1px solid var(--ink-a06)',
  },
  headerKicker: { color: 'var(--green)', fontSize: '10px', fontWeight: '600', letterSpacing: '0.1em', marginBottom: '4px' },
  headerTitle: {
    color: 'var(--text-1)', fontFamily: "'DM Serif Display', Georgia, serif",
    fontSize: '18px', fontWeight: '400', marginBottom: '3px', letterSpacing: '-0.01em',
  },
  headerSub: { color: 'var(--text-2)', fontSize: '12px' },
  closeBtn: {
    background: 'var(--ink-a05)', border: '1px solid var(--ink-a08)',
    color: 'var(--text-2)', fontSize: '20px', cursor: 'pointer', padding: '0',
    width: '28px', height: '28px', borderRadius: '8px', lineHeight: 1, flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  body: { padding: '1.25rem 1.5rem', overflowY: 'auto', flex: 1 },
  empty: { padding: '40px', textAlign: 'center', color: 'var(--text-2)', fontSize: '13px' },
  footer: {
    padding: '0.75rem 1.5rem', borderTop: '1px solid var(--ink-a06)',
    display: 'flex', alignItems: 'center', background: 'var(--surface-deep)',
  },
  txRow: {
    display: 'flex', alignItems: 'center', gap: '12px', padding: '11px 14px',
    border: '1px solid var(--ink-a06)', borderRadius: '10px',
    background: 'var(--surface-2)', marginBottom: '4px',
    transition: 'border-color 0.15s, background 0.15s',
  },
  editBtn: {
    fontFamily: "'Inter', sans-serif", fontSize: '11px', fontWeight: '500',
    padding: '5px 12px', border: '1px solid var(--green-a40)', borderRadius: '6px',
    background: 'var(--green-a08)', color: 'var(--green)', cursor: 'pointer',
    whiteSpace: 'nowrap', flexShrink: 0,
  },
  closeFooterBtn: {
    fontFamily: "'Inter', sans-serif", fontSize: '13px', padding: '7px 16px',
    borderRadius: '8px', border: '1px solid var(--ink-a08)',
    background: 'transparent', color: 'var(--text-2)', cursor: 'pointer',
  },
  /** The rule between two lists that answer different questions. */
  sectionTitle: {
    fontSize: '10px', fontWeight: '500', color: 'var(--text-2)',
    textTransform: 'uppercase', letterSpacing: '0.08em',
    margin: '16px 0 6px', paddingBottom: '5px',
    borderBottom: '0.5px solid var(--ink-a10)',
  },
  infoBox: {
    background: 'var(--green-a06)', border: '1px solid var(--green-a25)',
    borderRadius: '10px', padding: '14px 16px', marginBottom: '14px',
  },
  errorBox: {
    marginBottom: '10px', padding: '9px 12px', borderRadius: '8px',
    background: 'var(--red-a09)', border: '1px solid var(--red-a30)',
    color: 'var(--red)', fontSize: '12px',
  },
}
