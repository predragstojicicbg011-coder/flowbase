// The Prihodi page's styles: the same tokens as Projects.tsx, named once so
// the sections cannot drift apart.

import type { CSSProperties } from 'react'
import { DIALOG } from '../dialogTheme'

export const rs: Record<string, CSSProperties> = {
  root: { minHeight: '100%', fontFamily: "'Inter', system-ui, sans-serif" },
  body: { padding: '24px 28px' },
  section: { marginTop: '2rem' },
  newBtn: { background: 'var(--green)', color: 'var(--on-accent)', border: 'none', borderRadius: '8px', padding: '9px 18px', fontFamily: 'system-ui,sans-serif', fontSize: '13px', fontWeight: '500', cursor: 'pointer', boxShadow: '0 2px 8px var(--green-a30)' },
  ghostBtn: { background: 'transparent', border: '1px solid var(--ink-a10)', color: 'var(--text-2)', borderRadius: '8px', padding: '7px 14px', fontSize: '12.5px', cursor: 'pointer' },
  linkBtn: { background: 'transparent', border: 'none', color: 'var(--blue)', fontSize: '12.5px', cursor: 'pointer', padding: 0 },
  summaryRow: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px', marginBottom: '1.5rem' },
  summaryCard: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '14px 16px', boxShadow: '0 4px 20px var(--shade-a40)' },
  summaryLabel: { fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '6px' },
  summaryVal: { fontSize: '22px', fontWeight: '600', color: 'var(--text-1)', fontVariantNumeric: 'tabular-nums' },
  summarySub: { fontSize: '11.5px', color: 'var(--text-2)', marginTop: '4px' },
  sectionTitle: { fontSize: '11px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: '10px' },
  filterBar: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1rem', flexWrap: 'wrap' },
  searchInput: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', outline: 'none', background: 'var(--surface)', color: 'var(--text-1)', flex: '1', minWidth: '180px' },
  filterInput: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '8px', padding: '7px 10px', outline: 'none', background: 'var(--surface)', color: 'var(--text-1)', colorScheme: 'var(--color-scheme)' },
  dateLabel: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--text-2)' },
  totalBadge: { fontSize: '13px', color: 'var(--text-2)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', marginLeft: 'auto', whiteSpace: 'nowrap', fontWeight: '500' },
  tableWrap: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', overflowX: 'auto', boxShadow: '0 4px 20px var(--shade-a40)' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' },
  thead: { background: 'var(--page-bg)' },
  th: { padding: '11px 12px', textAlign: 'left', fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.08em', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' },
  thNum: { padding: '11px 12px', textAlign: 'right', fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.08em', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' },
  tr: { borderBottom: '0.5px solid var(--ink-a05)' },
  td: { padding: '10px 12px', verticalAlign: 'middle', color: 'var(--text-1)' },
  num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
  subCell: { fontSize: '11px', color: 'var(--text-2)', marginTop: '1px' },
  smallCell: { fontSize: '12px', color: 'var(--text-2)' },
  emptyState: { padding: '2.5rem', textAlign: 'center', color: 'var(--text-2)', fontSize: '14px' },
  emptyTitle: { fontSize: '15px', fontWeight: '500', color: 'var(--text-1)', marginBottom: '6px' },
  badge: { fontSize: '11px', fontWeight: '500', padding: '3px 9px', borderRadius: '20px', whiteSpace: 'nowrap' },
  badgePaid: { background: 'var(--green-bg)', color: 'var(--green)' },
  badgePartial: { background: 'var(--amber-a12)', color: 'var(--amber)' },
  badgeUnpaid: { background: 'var(--red-a10)', color: 'var(--red)' },
  badgeMuted: { background: 'var(--ink-a06)', color: 'var(--text-2)' },
  badgeRent: { background: 'var(--blue-bg)', color: 'var(--blue)' },
  error: { fontSize: '12.5px', color: 'var(--red)', background: 'var(--red-a10)', border: '1px solid var(--red-a35)', borderRadius: '8px', padding: '8px 12px', marginBottom: '1rem' },
  info: { fontSize: '12.5px', color: 'var(--blue)', background: 'var(--blue-a10)', border: '1px solid var(--blue-a30)', borderRadius: '8px', padding: '8px 12px', marginBottom: '1rem' },
  note: { fontSize: '12px', color: 'var(--ink-a35)', marginTop: '8px' },
  rowStripe0: { background: 'var(--surface)' },
  rowStripe1: { background: 'var(--surface-2)' },
  rowTotal: { background: 'var(--page-bg)', borderTop: '1px solid var(--ink-a12)' },
}

/** Dialog styles, as ProjectDialog's. */
export const ds: Record<string, CSSProperties> = {
  panel: {
    background: DIALOG.panel, borderRadius: '14px', width: '620px', maxWidth: '94vw', maxHeight: '90vh',
    display: 'flex', flexDirection: 'column', border: `1px solid ${DIALOG.border}`, overflow: 'hidden',
    boxShadow: DIALOG.shadow, fontFamily: "'Inter', system-ui, sans-serif",
  },
  body: { padding: '1.25rem 1.5rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px' },
  row: { display: 'flex', gap: '12px', flexWrap: 'wrap' },
  field: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '120px' },
  lbl: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase', letterSpacing: '0.06em' },
  req: { color: DIALOG.red },
  input: {
    fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: `1px solid ${DIALOG.border}`,
    borderRadius: '8px', padding: '8px 12px', outline: 'none', background: DIALOG.raised, color: DIALOG.text,
    width: '100%', boxSizing: 'border-box',
  },
  hint: { fontSize: '11.5px', color: DIALOG.faint },
  check: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: DIALOG.text, cursor: 'pointer' },
  error: {
    fontSize: '12.5px', color: DIALOG.red, background: DIALOG.redFill, border: `1px solid ${DIALOG.redSoft}`,
    borderRadius: '8px', padding: '8px 12px',
  },
  ok: {
    fontSize: '12.5px', color: DIALOG.accent, background: DIALOG.accentFill, border: `1px solid ${DIALOG.accentSoft}`,
    borderRadius: '8px', padding: '8px 12px',
  },
  footer: {
    background: DIALOG.panelDeep, padding: '0.9rem 1.5rem', display: 'flex',
    alignItems: 'center', justifyContent: 'space-between', borderTop: `1px solid ${DIALOG.borderSoft}`, gap: '8px',
  },
  cancelBtn: {
    background: 'transparent', border: `1px solid ${DIALOG.border}`, color: DIALOG.dim,
    borderRadius: '8px', padding: '8px 16px', fontSize: '13px', cursor: 'pointer',
  },
  saveBtn: {
    background: DIALOG.accent, color: DIALOG.onAccent, border: 'none', borderRadius: '8px',
    padding: '8px 18px', fontSize: '13px', fontWeight: '500', cursor: 'pointer',
  },
  dangerBtn: {
    background: 'transparent', border: `1px solid ${DIALOG.redSoft}`, color: DIALOG.red,
    borderRadius: '8px', padding: '8px 14px', fontSize: '13px', cursor: 'pointer',
  },
  endBox: {
    border: `1px solid ${DIALOG.border}`, borderRadius: '10px', padding: '10px 12px', background: DIALOG.raised,
    display: 'flex', alignItems: 'flex-end', gap: '10px', flexWrap: 'wrap',
  },
}
