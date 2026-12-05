import React, { useState, useEffect } from 'react'
import { supabase } from '../supabase'
import PartnerCardDialog from '../components/PartnerCardDialog'
import { SkeletonRows } from '../components/motion'
import { runWrite } from '../services/writeOrder'
import PartnerDialog from '../components/PartnerDialog'
import RegisterAccountsPanel from '../components/RegisterAccountsPanel'
import { fetchAllPartners } from '../services/allPartners'
import { countOf } from '../utils/plural'

export default function Partners() {
  const [partners, setPartners] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [filterType, setFilterType] = useState('all')
  const [filterIndividual, setFilterIndividual] = useState('all')
  const [showDialog, setShowDialog] = useState(false)
  const [editPartner, setEditPartner] = useState<any>(null)
  /** The partner whose card is open (kartica partnera). */
  const [cardPartner, setCardPartner] = useState<{ id: string; name: string } | null>(null)

  const fetchPartners = async () => {
    setLoading(true)
    // Paged: the totals above this list read 1000 for both Total and
    // Active, which is not a coincidence — it is the row cap, and the
    // count of a truncated list is a count of the truncation.
    const data = await fetchAllPartners(supabase)
    setPartners(data)
    setLoading(false)
  }

  useEffect(() => { fetchPartners() }, [])

  const deletePartner = async (id: string, name: string) => {
    const [{ count: txCount }, { count: invCount }, { count: ptCount }] = await Promise.all([
      supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('partner_id', id),
      supabase.from('invoices').select('id', { count: 'exact', head: true }).eq('partner_id', id),
      supabase.from('passthrough').select('id', { count: 'exact', head: true }).eq('partner_id', id),
    ])
    const total = (txCount || 0) + (invCount || 0) + (ptCount || 0)
    if (total > 0) {
      const details = [
        txCount ? countOf(txCount, 'transakciju', 'transakcije', 'transakcija') : '',
        invCount ? countOf(invCount, 'fakturu', 'fakture', 'faktura') : '',
        ptCount ? countOf(ptCount, 'prolaznu stavku', 'prolazne stavke', 'prolaznih stavki') : '',
      ].filter(Boolean).join(', ')
      window.alert(`„${name}“ ne može da se obriše — još je povezan sa: ${details}. Prvo uklonite te veze.`)
      return
    }
    if (!window.confirm(`Obrisati partnera „${name}“? Biće obrisani i svi tekući računi partnera.`)) return
    // The partner goes first. The other order removes the accounts and then
    // discovers it may not remove the partner, leaving them stripped of their
    // bank details for nothing.
    const gone = await runWrite('Brisanje partnera', supabase.from('partners').delete().eq('id', id))
    if (!gone.ok) { window.alert(gone.message); return }
    const accounts = await runWrite('Brisanje tekućih računa',
      supabase.from('partner_accounts').delete().eq('partner_id', id))
    if (!accounts.ok) {
      window.alert(`${accounts.message}

Partner je obrisan, ali su njegovi tekući računi ostali.`)
    }
    fetchPartners()
  }

  const filtered = partners.filter(p => {
    const matchType = filterType === 'all' || p.type === filterType
    const matchSearch = !search ||
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.tax_id || '').toLowerCase().includes(search.toLowerCase()) ||
      (p.contact_email || '').toLowerCase().includes(search.toLowerCase())
    const matchIndividual = filterIndividual === 'all' ||
      (filterIndividual === 'individual' && p.is_individual === true) ||
      (filterIndividual === 'company' && p.is_individual !== true)
    return matchType && matchSearch && matchIndividual
  })

  const typeColors: Record<string, { bg: string; color: string }> = {
    vendor: { bg: 'var(--red-bg)', color: 'var(--red)' },
    customer: { bg: 'var(--green-bg)', color: 'var(--green)' },
    both: { bg: 'var(--blue-bg)', color: 'var(--blue)' },
    company: { bg: 'var(--ink-a06)', color: 'var(--text-2)' },
  }
  const typeLabels: Record<string, string> = {
    vendor: 'Dobavljač', customer: 'Kupac', both: 'Kupac i dobavljač', company: 'Firma',
  }

  return (
    <div style={s.root} className="app-surface">
      <div style={s.body}>
        <div style={s.pageHeader}>
          <div>
            <div style={s.pageTitle}>Partneri</div>
            <div style={s.pageSub}>Dobavljači, kupci i svi poslovni kontakti</div>
          </div>
          <button style={s.newBtn} onClick={() => { setEditPartner(null); setShowDialog(true) }}>
            + Novi partner
          </button>
        </div>

        <div style={s.summaryRow}>
          <div style={s.summaryCard}>
            <div style={s.summaryLabel}>Ukupno partnera</div>
            <div style={s.summaryVal}>{partners.length}</div>
          </div>
          <div style={s.summaryCard}>
            <div style={s.summaryLabel}>Dobavljači</div>
            <div style={{ ...s.summaryVal, color: 'var(--red)' }}>
              {partners.filter(p => p.type === 'vendor' || p.type === 'both').length}
            </div>
          </div>
          <div style={s.summaryCard}>
            <div style={s.summaryLabel}>Kupci</div>
            <div style={{ ...s.summaryVal, color: 'var(--green)' }}>
              {partners.filter(p => p.type === 'customer' || p.type === 'both').length}
            </div>
          </div>
          <div style={s.summaryCard}>
            <div style={s.summaryLabel}>Aktivni</div>
            <div style={s.summaryVal}>{partners.filter(p => p.is_active !== false).length}</div>
          </div>
          <div style={s.summaryCard}>
            <div style={s.summaryLabel}>Fizička lica</div>
            <div style={{ ...s.summaryVal, color: 'var(--violet)' }}>{partners.filter(p => p.is_individual === true).length}</div>
          </div>
        </div>

        <RegisterAccountsPanel />

        <div style={s.filterBar}>
          <input type="text" placeholder="Pretraga po nazivu, PIB-u ili emailu…"
            value={search} onChange={e => setSearch(e.target.value)} style={s.searchInput} />
          <select value={filterType} onChange={e => setFilterType(e.target.value)} style={s.filterSelect}>
            <option value="all">Svi tipovi</option>
            <option value="vendor">Dobavljači</option>
            <option value="customer">Kupci</option>
            <option value="both">Kupci i dobavljači</option>
            <option value="company">Firme</option>
          </select>
          <select value={filterIndividual} onChange={e => setFilterIndividual(e.target.value)} style={s.filterSelect}>
            <option value="all">Sva lica</option>
            <option value="individual">👤 Samo fizička lica</option>
            <option value="company">🏢 Samo pravna lica</option>
          </select>
          <div style={s.totalBadge}>{countOf(filtered.length, 'partner', 'partnera', 'partnera')}</div>
        </div>

        <div style={s.tableWrap}>
          {loading ? (
            <div style={{ padding: '18px 16px' }}>
              <SkeletonRows rows={7} height={15} gap={14}
                widths={[78, 90, 56, 84, 62, 88, 50]} />
            </div>
          ) : filtered.length === 0 ? (
            <div style={s.emptyState}>
              <div style={{ fontSize: '32px', marginBottom: '12px' }}>🤝</div>
              <div style={{ fontSize: '15px', fontWeight: '500', color: 'var(--text-1)', marginBottom: '6px' }}>Još nema partnera</div>
              <div style={{ fontSize: '13px', color: 'var(--text-2)', marginBottom: '20px' }}>Dodajte prvog dobavljača ili kupca.</div>
              <button style={s.newBtn} onClick={() => setShowDialog(true)}>+ Novi partner</button>
            </div>
          ) : (
            <table style={s.table}>
              <thead>
                <tr style={s.thead}>
                  <th style={s.th}>Naziv</th>
                  <th style={s.th}>Tip</th>
                  <th style={s.th}>PIB</th>
                  <th style={s.th}>Grad</th>
                  <th style={s.th}>Kontakt</th>
                  <th style={s.th}>Email</th>
                  <th style={s.th}>Telefon</th>
                  <th style={s.th}>Status</th>
                  <th style={s.th}></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((p, i) => (
                  <tr key={p.id} style={{ ...s.tr, background: i % 2 === 0 ? 'var(--surface)' : 'var(--surface-2)', cursor: 'pointer' }}
                    onClick={() => { setEditPartner(p); setShowDialog(true) }}>
                    <td style={s.td}>
                      <div style={{ fontWeight: '600', fontSize: '13px', color: 'var(--green)' }}>{p.name}</div>
                      {p.address && <div style={{ fontSize: '11px', color: 'var(--text-2)', marginTop: '1px' }}>{p.address}</div>}
                    </td>
                    <td style={s.td}>
                      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' as const }}>
                        <span style={{ ...s.badge, background: typeColors[p.type || 'vendor']?.bg || 'var(--ink-a06)', color: typeColors[p.type || 'vendor']?.color || 'var(--chip-gray-fg)' }}>
                          {typeLabels[p.type || 'vendor'] || p.type}
                        </span>
                        {p.is_individual && <span style={{ ...s.badge, background: 'var(--violet-a12)', color: 'var(--violet)' }}>👤 Fizičko lice</span>}
                      </div>
                    </td>
                    <td style={s.td}><span style={s.monoCell}>{p.tax_id || '—'}</span></td>
                    <td style={s.td}><span style={s.smallCell}>{p.city || '—'}</span></td>
                    <td style={s.td}><span style={s.smallCell}>{p.contact_name || '—'}</span></td>
                    <td style={s.td}><span style={s.smallCell}>{p.contact_email || '—'}</span></td>
                    <td style={s.td}><span style={s.smallCell}>{p.contact_phone || '—'}</span></td>
                    <td style={s.td}>
                      <span style={{ ...s.badge, background: p.is_active !== false ? 'var(--green-bg)' : 'var(--ink-a06)', color: p.is_active !== false ? 'var(--chip-green-fg)' : 'var(--neutral-500)' }}>
                        {p.is_active !== false ? 'Aktivan' : 'Neaktivan'}
                      </span>
                    </td>
                    <td style={s.td} onClick={e => e.stopPropagation()}>
                      <button style={s.cardBtn} title="Kartica partnera — promene i saldo" onClick={() => setCardPartner({ id: p.id, name: p.name })}>📒 Kartica</button>
                      <button style={s.deleteBtn} onClick={() => deletePartner(p.id, p.name)}>🗑</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {showDialog && (
        <PartnerDialog
          partner={editPartner}
          onClose={() => { setShowDialog(false); setEditPartner(null) }}
          onSaved={() => { setShowDialog(false); setEditPartner(null); fetchPartners() }}
          onDelete={async (id, name) => { setShowDialog(false); setEditPartner(null); await deletePartner(id, name) }}
        />
      )}
      {cardPartner && <PartnerCardDialog partner={cardPartner} onClose={() => setCardPartner(null)} />}
    </div>
  )
}


const s: Record<string, React.CSSProperties> = {
  // The background lives in `.app-surface` rather than here: an inline
  // colour would paint straight over it.
  root: { minHeight: '100%', fontFamily: "'Inter', system-ui, sans-serif" },
  body: { padding: '24px 28px' },
  pageHeader: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.5rem' },
  pageTitle: { fontFamily: "'DM Serif Display', Georgia, serif", fontSize: '24px', fontWeight: '400', color: 'var(--text-1)', marginBottom: '4px' },
  pageSub: { fontSize: '13px', color: 'var(--text-2)' },
  newBtn: { background: 'var(--green)', color: 'var(--on-accent)', border: 'none', borderRadius: '8px', padding: '9px 18px', fontFamily: 'system-ui,sans-serif', fontSize: '13px', fontWeight: '500', cursor: 'pointer', boxShadow: '0 2px 8px var(--green-a30)' },
  summaryRow: { display: 'grid', gridTemplateColumns: 'repeat(5,1fr)', gap: '12px', marginBottom: '1.5rem' },
  summaryCard: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '14px 16px', boxShadow: '0 4px 20px var(--shade-a40)' },
  summaryLabel: { fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '6px' },
  summaryVal: { fontSize: '26px', fontWeight: '600', color: 'var(--text-1)' },
  filterBar: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1rem', flexWrap: 'wrap' as const },
  searchInput: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', outline: 'none', background: 'var(--surface)', color: 'var(--text-1)', flex: '1', minWidth: '200px' },
  filterSelect: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', outline: 'none', background: 'var(--surface)', color: 'var(--text-1)', cursor: 'pointer' },
  totalBadge: { fontSize: '13px', color: 'var(--text-2)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', marginLeft: 'auto', whiteSpace: 'nowrap' as const, fontWeight: '500' },
  tableWrap: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', overflow: 'visible', boxShadow: '0 4px 20px var(--shade-a40)' },
  table: { width: '100%', borderCollapse: 'collapse' as const, fontSize: '13px' },
  thead: { background: 'var(--page-bg)' },
  th: { padding: '11px 12px', textAlign: 'left' as const, fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' as const },
  tr: { borderBottom: '0.5px solid var(--ink-a05)' },
  td: { padding: '10px 12px', verticalAlign: 'middle' as const },
  emptyState: { padding: '3rem', textAlign: 'center' as const, color: 'var(--text-2)', fontSize: '14px' },
  badge: { fontSize: '11px', fontWeight: '500', padding: '3px 9px', borderRadius: '20px', whiteSpace: 'nowrap' as const },
  monoCell: { fontSize: '12px', fontFamily: 'monospace', color: 'var(--text-2)', background: 'var(--ink-a05)', padding: '2px 6px', borderRadius: '4px', border: '0.5px solid var(--ink-a10)' },
  smallCell: { fontSize: '12px', color: 'var(--text-2)' },
  deleteBtn: { background: 'none', border: 'none', cursor: 'pointer', fontSize: '14px', padding: '4px', opacity: 0.3 },
  // The card is what the row is opened for most: plain to see, not faded like delete.
  cardBtn: { background: 'var(--green-bg)', border: '0.5px solid var(--green-a45)', color: 'var(--green)', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: 600, padding: '4px 10px', marginRight: '8px', whiteSpace: 'nowrap' },
}
