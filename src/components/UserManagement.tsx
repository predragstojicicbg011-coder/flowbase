import React, { useState, useEffect } from 'react'
import { supabase } from '../supabase'
import { useCompanies } from '../contexts/CompaniesContext'
import { useAuth, UserRole } from '../contexts/AuthContext'
import { DIALOG } from './dialogTheme'
import { countOf } from '../utils/plural'

// ─── Inviting and changing a user both happen on the server ─────────────────
//
// Neither dialog below writes to `profiles` and neither calls `auth.admin.*`.
// They post to the `manage-user` edge function, which checks the CALLER's own
// role with `public.caller_is_administrator()` before it holds a service-role
// key at all (supabase/functions/manage-user/manageUser.ts).
//
// The invite used to be `supabase.auth.admin.inviteUserByEmail(...)` from this
// file: the service-role API, called with the anon key, refused for everybody
// -- and the dialog then said "Proverite da li imate administratorski
// pristup", a cause that never existed. The edit used to write `role` and
// `company_access` straight to `profiles` and say "Korisnik je sačuvan." over
// whatever came back; 20261129090000 revokes those columns from
// `authenticated`, which is what stops a user making himself administrator.
//
// THE FUNCTION'S REFUSALS ARE PRINTED AS THEY ARRIVE. They are written in
// Serbian for the administrator -- which address is taken, which company is
// unknown, why he cannot demote himself -- and this screen does not re-word
// them or check anything of its own: two sets of rules drift, and only one
// of them decides.

const ALL_ACCESS_ROLES: UserRole[] = ['administrator', 'owner']

/** The roles in the order the dialogs show them; the server knows the same four. */
const ROLE_ORDER: UserRole[] = ['administrator', 'owner', 'manager', 'administrative_assistant']

/** A failed call's real reason is in the response body, not in `message`. */
async function reasonFrom(err: any): Promise<string> {
  try {
    const body = await err?.context?.json?.()
    if (body?.error) return String(body.error)
    if (body?.message) return String(body.message)
  } catch { /* the body was not JSON; fall through to the client's own words */ }
  return err?.message ? `Server je odbio zahtev: ${err.message}` : 'Server je odbio zahtev, bez objašnjenja.'
}

/**
 * One call to `manage-user`, one answer: '' when it worked, otherwise the
 * server's own words. Shared by both dialogs so neither grows its own idea of
 * what a refusal looks like.
 */
async function callManageUser(body: Record<string, unknown>): Promise<string> {
  try {
    const { data, error } = await supabase.functions.invoke('manage-user', { body })
    if (error) return await reasonFrom(error)
    if (!data || data.error) return String(data?.error || 'Server nije potvrdio izmenu, pa se ne zna da li je sačuvana. Osvežite listu.')
    return ''
  } catch (err: any) {
    // A dropped connection throws; it is not a refusal.
    return `Odgovor sa servera nije stigao, pa se ne zna da li je izmena sačuvana. Osvežite listu pre nego što pokušate ponovo.${err?.message ? ` (${err.message})` : ''}`
  }
}

interface UserProfile {
  id: string
  full_name: string | null
  email: string | null
  role: UserRole
  company_access: string[]
  created_at: string
}

const roleColors: Record<UserRole, { bg: string; color: string }> = {
  administrator: { bg: DIALOG.redFill, color: DIALOG.red },
  owner: { bg: DIALOG.amberFill, color: DIALOG.amber },
  manager: { bg: DIALOG.blueFill, color: DIALOG.blue },
  administrative_assistant: { bg: DIALOG.accentFill, color: DIALOG.accent },
}

const roleLabels: Record<UserRole, string> = {
  administrator: 'Administrator',
  owner: 'Vlasnik',
  manager: 'Menadžer',
  administrative_assistant: 'Administrativni asistent',
}

const rolePermissions: Record<UserRole, { dataEntry: string; reports: string; settings: string; admin: string }> = {
  administrator: { dataEntry: 'Pun', reports: 'Pun', settings: 'Pun', admin: 'Pun' },
  owner: { dataEntry: 'Pun', reports: 'Pun', settings: 'Ograničen', admin: '—' },
  manager: { dataEntry: '—', reports: 'Samo dodeljeni', settings: '—', admin: '—' },
  administrative_assistant: { dataEntry: 'Pun', reports: 'Ograničen', settings: '—', admin: '—' },
}

export default function UserManagement() {
  const { canManageUsers, profile: currentProfile } = useAuth()
  const [users, setUsers] = useState<UserProfile[]>([])
  const { companies, error: companiesError } = useCompanies()
  const [loading, setLoading] = useState(true)
  const [usersError, setUsersError] = useState('')
  const [editUser, setEditUser] = useState<UserProfile | null>(null)
  const [showEditDialog, setShowEditDialog] = useState(false)
  const [showInviteDialog, setShowInviteDialog] = useState(false)
  const [search, setSearch] = useState('')

  // A read that failed is not an empty list: the screen said "Nema
  // pronađenih korisnika." over a question that was never answered.
  const fetchUsers = async () => {
    setLoading(true)
    setUsersError('')
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .order('created_at', { ascending: false })
    if (error) {
      setUsers([])
      setUsersError(error.message || 'Supabase nije rekao zašto.')
    } else {
      setUsers(data || [])
    }
    setLoading(false)
  }

  useEffect(() => {
    fetchUsers()
  }, [])

  const filtered = users.filter(u =>
    !search ||
    (u.full_name || '').toLowerCase().includes(search.toLowerCase()) ||
    (u.email || '').toLowerCase().includes(search.toLowerCase())
  )

  if (!canManageUsers) {
    return (
      <div style={s.noAccess}>
        <div style={{ fontSize: '32px', marginBottom: '12px' }}>🔒</div>
        <div style={{ fontSize: '15px', fontWeight: '500', color: DIALOG.text, marginBottom: '6px' }}>Pristup je ograničen</div>
        <div style={{ fontSize: '13px', color: DIALOG.dim }}>Korisnike mogu da uređuju samo administratori.</div>
      </div>
    )
  }

  return (
    <div>
      {/* Header */}
      <div style={s.tabHeader}>
        <div>
          <div style={s.tabTitle}>Upravljanje korisnicima</div>
          <div style={s.tabSub}>{countOf(users.length, 'korisnik', 'korisnika', 'korisnika')} · Pristup prema ulogama</div>
        </div>
        <button style={s.inviteBtn} onClick={() => setShowInviteDialog(true)}>
          + Pozovi korisnika
        </button>
      </div>

      {/* Role permissions reference */}
      <div style={s.permCard}>
        <div style={s.permTitle}>Pregled ovlašćenja po ulogama</div>
        <table style={s.permTable}>
          <thead>
            <tr>
              <th style={s.permTh}>Uloga</th>
              <th style={s.permTh}>Unos podataka</th>
              <th style={s.permTh}>Izveštaji</th>
              <th style={s.permTh}>Podešavanja</th>
              <th style={s.permTh}>Administracija</th>
            </tr>
          </thead>
          <tbody>
            {(Object.entries(rolePermissions) as [UserRole, any][]).map(([role, perms]) => (
              <tr key={role} style={s.permRow}>
                <td style={s.permTd}>
                  <span style={{ ...s.roleBadge, background: roleColors[role].bg, color: roleColors[role].color }}>
                    {roleLabels[role]}
                  </span>
                </td>
                {[perms.dataEntry, perms.reports, perms.settings, perms.admin].map((p, i) => (
                  <td key={i} style={{ ...s.permTd, textAlign: 'center' }}>
                    {p === '—'
                      ? <span style={{ color: DIALOG.red, fontSize: '13px' }}>✕</span>
                      : <span style={{ fontSize: '12px', color: DIALOG.accent, background: DIALOG.accentFill, padding: '2px 8px', borderRadius: '20px' }}>{p}</span>
                    }
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Search */}
      <div style={{ marginBottom: '12px' }}>
        <input style={s.searchInput} value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Pretraga po imenu ili emailu…" />
      </div>

      {/* Users list */}
      {loading ? (
        <div style={s.emptyState}>Učitavanje korisnika…</div>
      ) : usersError ? (
        <div role="alert" style={{ ...s.emptyState, color: DIALOG.red }}>
          <div>Korisnici nisu mogli da se pročitaju.</div>
          <div style={{ fontSize: '12px', marginTop: '4px' }}>{usersError}</div>
        </div>
      ) : filtered.length === 0 ? (
        <div style={s.emptyState}>Nema pronađenih korisnika.</div>
      ) : (
        <div style={s.userList}>
          {filtered.map(u => (
            <div key={u.id} style={{ ...s.userCard, ...(u.id === currentProfile?.id ? s.userCardSelf : {}) }}>
              <div style={s.userAvatar}>
                {(u.full_name || u.email || '?').substring(0, 2).toUpperCase()}
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '3px' }}>
                  <span style={s.userName}>{u.full_name || '—'}</span>
                  {u.id === currentProfile?.id && (
                    <span style={s.youBadge}>Vi</span>
                  )}
                  <span style={{ ...s.roleBadge, background: roleColors[u.role]?.bg, color: roleColors[u.role]?.color }}>
                    {roleLabels[u.role]}
                  </span>
                </div>
                <div style={s.userEmail}>{u.email || '—'}</div>
                <div style={s.userCompanies}>
                  {u.role === 'administrator' || u.role === 'owner'
                    ? <span style={{ color: DIALOG.accent, fontSize: '11px' }}>✓ Sve firme</span>
                    : u.company_access.length === 0
                      ? <span style={{ color: DIALOG.faint, fontSize: '11px' }}>Nije dodeljena nijedna firma</span>
                      : u.company_access.map(cId => {
                          const c = companies.find(c => c.id === cId)
                          return c ? (
                            <span key={cId} style={s.companyTag}>{c.name}</span>
                          ) : null
                        })
                  }
                </div>
              </div>
              {u.id !== currentProfile?.id && (
                <button style={s.editBtn} onClick={() => { setEditUser(u); setShowEditDialog(true) }}>
                  Izmeni
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Edit dialog */}
      {showEditDialog && editUser && (
        <EditUserDialog
          user={editUser}
          companies={companies}
          companiesError={companiesError}
          onClose={() => { setShowEditDialog(false); setEditUser(null) }}
          onSaved={() => { setShowEditDialog(false); setEditUser(null); fetchUsers() }}
        />
      )}

      {/* Invite dialog */}
      {showInviteDialog && (
        <InviteUserDialog
          companies={companies}
          companiesError={companiesError}
          onClose={() => setShowInviteDialog(false)}
          onSaved={() => { setShowInviteDialog(false); fetchUsers() }}
        />
      )}
    </div>
  )
}

// ── Role and companies, asked the same way in both dialogs ───────────────
//
// One component, so the invite asks exactly what the edit asks: two copies
// would be two chances for one to offer a role the other does not, or to stop
// warning about an empty selection.
function RoleAndCompanies({ role, onRole, companyAccess, onToggleCompany, companies, companiesError }: {
  role: UserRole
  onRole: (role: UserRole) => void
  companyAccess: string[]
  onToggleCompany: (companyId: string) => void
  companies: any[]
  companiesError: string | null
}) {
  const needsCompanySelection = !ALL_ACCESS_ROLES.includes(role)
  return (
    <>
      <div style={ds.section}>
        <div style={ds.sectionTitle}>Uloga</div>
        <div style={ds.roleGrid} role="radiogroup" aria-label="Uloga">
          {ROLE_ORDER.map(r => (
            <div key={r} role="radio" aria-checked={role === r} tabIndex={0}
              style={{ ...ds.roleCard, ...(role === r ? { border: `2px solid ${roleColors[r].color}`, background: roleColors[r].bg } : {}) }}
              onClick={() => onRole(r)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRole(r) } }}>
              <div style={{ ...ds.roleBadgeInner, background: roleColors[r].bg, color: roleColors[r].color }}>
                {roleLabels[r]}
              </div>
              <div style={ds.rolePerms}>
                <span>Unos: {rolePermissions[r].dataEntry}</span>
                <span>Izveštaji: {rolePermissions[r].reports}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {needsCompanySelection && (
        <div style={ds.section}>
          <div style={ds.sectionTitle}>Pristup firmama</div>
          <div style={{ fontSize: '12px', color: DIALOG.dim, marginBottom: '10px' }}>
            Izaberite firme kojima ovaj korisnik ima pristup.
          </div>
          {companiesError && (
            <div role="alert" style={{ fontSize: '11px', color: DIALOG.red, marginBottom: '6px' }}>
              Firme nisu mogle da se pročitaju: {companiesError}
            </div>
          )}
          <div style={ds.companyList}>
            {companies.map(c => (
              <div key={c.id} role="checkbox" aria-checked={companyAccess.includes(c.id)} tabIndex={0}
                style={{ ...ds.companyRow, ...(companyAccess.includes(c.id) ? ds.companyRowActive : {}) }}
                onClick={() => onToggleCompany(c.id)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggleCompany(c.id) } }}>
                <div style={ds.checkbox}>
                  {companyAccess.includes(c.id) && <span style={{ color: DIALOG.accent, fontSize: '12px' }}>✓</span>}
                </div>
                <span style={{ fontSize: '13px', color: DIALOG.text }}>{c.name}</span>
              </div>
            ))}
          </div>
          {/* Not said when the companies could not be read: with no list to
              choose from, "nothing chosen" is about the failed read. */}
          {companyAccess.length === 0 && !companiesError && (
            <div style={{ fontSize: '11px', color: DIALOG.red, marginTop: '6px' }}>
              ⚠️ Nije izabrana nijedna firma — korisnik neće videti nikakve podatke.
            </div>
          )}
        </div>
      )}

      {!needsCompanySelection && (
        <div style={{ ...ds.infoBox, marginBottom: '1.5rem' }}>
          ✓ Uloga „{roleLabels[role]}“ automatski ima pristup svim firmama.
        </div>
      )}
    </>
  )
}

// ── Edit User Dialog ─────────────────────────────────────
function EditUserDialog({ user, companies, companiesError, onClose, onSaved }: {
  user: UserProfile
  companies: any[]
  companiesError: string | null
  onClose: () => void
  onSaved: () => void
}) {
  const [fullName, setFullName] = useState(user.full_name || '')
  const [role, setRole] = useState<UserRole>(user.role)
  const [companyAccess, setCompanyAccess] = useState<string[]>(user.company_access || [])
  const [saving, setSaving] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')

  // A refusal is about the form that was sent; once the form changes, the
  // form on screen is not the one that was refused.
  const toggleCompany = (cId: string) => {
    setError('')
    setCompanyAccess(prev =>
      prev.includes(cId) ? prev.filter(x => x !== cId) : [...prev, cId]
    )
  }

  const needsCompanySelection = !ALL_ACCESS_ROLES.includes(role)

  const handleSave = async () => {
    setSaving(true)
    setError('')
    // `finally`, so a dropped connection does not leave the button disabled.
    try {
      const refusal = await callManageUser({
        action: 'update',
        user_id: user.id,
        full_name: fullName.trim(),
        role,
        company_access: needsCompanySelection ? companyAccess : [],
      })
      if (refusal) {
        setError(refusal)
        return
      }
      setSuccess(true)
      setTimeout(() => { setSuccess(false); onSaved() }, 1200)
    } finally {
      setSaving(false)
    }
  }

  if (success) return (
    <div style={ds.overlay}>
      <div role="status" style={{ ...ds.dialog, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', minHeight: '180px' }}>
        <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: DIALOG.accentFill, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ stroke: DIALOG.accent }} strokeWidth="2"><path d="M5 13l4 4L19 7" /></svg>
        </div>
        <div style={{ fontFamily: 'Georgia,serif', fontSize: '18px', color: DIALOG.text }}>Korisnik je sačuvan.</div>
      </div>
    </div>
  )

  return (
    <div style={ds.overlay}>
      <div style={ds.dialog}>
        <div style={ds.header}>
          <div style={ds.headerTitle}>Izmena korisnika — {user.full_name || user.email}</div>
          <button style={ds.closeBtn} onClick={onClose} aria-label="Zatvori">×</button>
        </div>

        <div style={ds.body}>
          <div style={ds.userInfoRow}>
            <div style={ds.bigAvatar}>{(user.full_name || user.email || '?').substring(0, 2).toUpperCase()}</div>
            <div>
              <div style={{ fontSize: '15px', fontWeight: '500', color: DIALOG.text }}>{user.full_name || '—'}</div>
              <div style={{ fontSize: '13px', color: DIALOG.dim }}>{user.email}</div>
            </div>
          </div>

          <div style={ds.section}>
            <div style={ds.field}>
              <label htmlFor="edit-user-name" style={ds.lbl}>Ime i prezime</label>
              <input id="edit-user-name" style={ds.input} value={fullName}
                onChange={e => { setFullName(e.target.value); setError('') }} />
            </div>
          </div>

          <RoleAndCompanies
            role={role}
            onRole={r => { setRole(r); setError('') }}
            companyAccess={companyAccess}
            onToggleCompany={toggleCompany}
            companies={companies}
            companiesError={companiesError}
          />
        </div>

        <div style={ds.footer}>
          {error && <span role="alert" style={ds.footerError}>{error}</span>}
          <button style={ds.btnGhost} onClick={onClose}>Otkaži</button>
          <button style={ds.btnPrimary} onClick={handleSave} disabled={saving}>
            {saving ? 'Čuvanje…' : 'Sačuvaj izmene'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Invite User Dialog ───────────────────────────────────
//
// ONE STEP: the address, the name, the role and -- for a role that is scoped
// to companies -- the companies go in one call, so there is no moment in
// which an invited person exists with no role. No password is typed here and
// none is shown: Supabase sends the mail and the person sets their own.
function InviteUserDialog({ companies, companiesError, onClose, onSaved }: {
  companies: any[]
  companiesError: string | null
  onClose: () => void
  onSaved: () => void
}) {
  const [email, setEmail] = useState('')
  const [fullName, setFullName] = useState('')
  const [role, setRole] = useState<UserRole>('manager')
  // With exactly one company (the usual case here) it is ticked to begin
  // with; the administrator can still untick it, and the server decides.
  const [companyAccess, setCompanyAccess] = useState<string[]>(
    () => (companies.length === 1 ? [companies[0].id] : []))
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')

  const needsCompanySelection = !ALL_ACCESS_ROLES.includes(role)

  const toggleCompany = (cId: string) => {
    setError('')
    setCompanyAccess(prev =>
      prev.includes(cId) ? prev.filter(x => x !== cId) : [...prev, cId]
    )
  }

  const handleInvite = async () => {
    setSending(true)
    setError('')
    try {
      const refusal = await callManageUser({
        action: 'invite',
        email: email.trim(),
        full_name: fullName.trim(),
        role,
        company_access: needsCompanySelection ? companyAccess : [],
      })
      if (refusal) {
        setError(refusal)
        return
      }
      setSent(true)
      setTimeout(() => { setSent(false); onSaved() }, 2000)
    } finally {
      setSending(false)
    }
  }

  if (sent) return (
    <div style={ds.overlay}>
      <div role="status" style={{ ...ds.dialog, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', minHeight: '180px' }}>
        <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: DIALOG.accentFill, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ stroke: DIALOG.accent }} strokeWidth="2"><path d="M5 13l4 4L19 7" /></svg>
        </div>
        <div style={{ fontFamily: 'Georgia,serif', fontSize: '18px', color: DIALOG.text }}>Poziv je poslat.</div>
        <div style={{ fontSize: '13px', color: DIALOG.dim }}>Korisnik će dobiti email da postavi lozinku.</div>
      </div>
    </div>
  )

  return (
    <div style={ds.overlay}>
      <div style={ds.dialog}>
        <div style={ds.header}>
          <div style={ds.headerTitle}>Poziv novom korisniku</div>
          <button style={ds.closeBtn} onClick={onClose} aria-label="Zatvori">×</button>
        </div>
        <div style={ds.body}>
          <div style={ds.section}>
            <div style={ds.sectionTitle}>Podaci o korisniku</div>
            <div style={ds.field}>
              <label htmlFor="invite-user-name" style={ds.lbl}>Ime i prezime</label>
              <input id="invite-user-name" style={ds.input} value={fullName}
                onChange={e => { setFullName(e.target.value); setError('') }} placeholder="npr. Ime Prezime" />
            </div>
            <div style={{ ...ds.field, marginTop: '10px' }}>
              <label htmlFor="invite-user-email" style={ds.lbl}>Email <span style={{ color: DIALOG.red }}>*</span></label>
              <input id="invite-user-email" style={ds.input}
                type="email" value={email} onChange={e => { setEmail(e.target.value); setError('') }}
                placeholder="email@primer.rs" />
            </div>
          </div>

          <RoleAndCompanies
            role={role}
            onRole={r => { setRole(r); setError('') }}
            companyAccess={companyAccess}
            onToggleCompany={toggleCompany}
            companies={companies}
            companiesError={companiesError}
          />

          <div style={ds.infoBox}>
            📧 Biće poslat email sa pozivom, a korisnik sam postavlja lozinku preko linka. Uloga i firme se čuvaju odmah, uz poziv.
          </div>
        </div>
        <div style={ds.footer}>
          {error && <span role="alert" style={ds.footerError}>{error}</span>}
          <button style={ds.btnGhost} onClick={onClose}>Otkaži</button>
          <button style={ds.btnPrimary} onClick={handleInvite} disabled={sending}>
            {sending ? 'Slanje…' : 'Pošalji poziv'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ── Styles ───────────────────────────────────────────────
const s: Record<string, React.CSSProperties> = {
  tabHeader: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.5rem' },
  tabTitle: { fontSize: '16px', fontWeight: '500', color: DIALOG.text, marginBottom: '4px' },
  tabSub: { fontSize: '13px', color: DIALOG.dim },
  inviteBtn: { background: DIALOG.accent, color: DIALOG.onAccent, border: 'none', borderRadius: '8px', padding: '9px 16px', fontFamily: 'system-ui,sans-serif', fontSize: '13px', fontWeight: '500', cursor: 'pointer' },
  permCard: { background: DIALOG.panel, border: '0.5px solid ' + DIALOG.border, borderRadius: '12px', padding: '14px 16px', marginBottom: '1.5rem' },
  permTitle: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '12px' },
  permTable: { width: '100%', borderCollapse: 'collapse' as const, fontSize: '12px' },
  permTh: { padding: '6px 12px', textAlign: 'left' as const, fontSize: '10px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.08em', borderBottom: '0.5px solid ' + DIALOG.border },
  permRow: { borderBottom: '0.5px solid ' + DIALOG.borderSoft },
  permTd: { padding: '8px 12px' },
  roleBadge: { fontSize: '10px', fontWeight: '500', padding: '2px 8px', borderRadius: '20px', whiteSpace: 'nowrap' as const },
  searchInput: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', padding: '8px 12px', outline: 'none', background: DIALOG.panel, color: DIALOG.text, width: '100%', boxSizing: 'border-box' as const },
  userList: { display: 'flex', flexDirection: 'column' as const, gap: '8px' },
  userCard: { display: 'flex', alignItems: 'center', gap: '14px', background: DIALOG.panel, border: '0.5px solid ' + DIALOG.border, borderRadius: '12px', padding: '14px 16px' },
  userCardSelf: { border: '0.5px solid ' + DIALOG.accent, background: DIALOG.accentFill },
  userAvatar: { width: '38px', height: '38px', borderRadius: '50%', background: DIALOG.panelDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', fontWeight: '600', color: DIALOG.text, flexShrink: 0 },
  userName: { fontSize: '14px', fontWeight: '500', color: DIALOG.text },
  youBadge: { fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: DIALOG.accentFill, color: DIALOG.accent },
  userEmail: { fontSize: '12px', color: DIALOG.dim, marginBottom: '6px' },
  userCompanies: { display: 'flex', flexWrap: 'wrap' as const, gap: '4px' },
  companyTag: { fontSize: '10px', fontWeight: '500', padding: '2px 8px', borderRadius: '20px', background: DIALOG.raised, color: DIALOG.dim },
  editBtn: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '6px 14px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: 'transparent', color: DIALOG.dim, cursor: 'pointer' },
  emptyState: { padding: '2rem', textAlign: 'center' as const, color: DIALOG.dim, fontSize: '13px' },
  noAccess: { padding: '3rem', textAlign: 'center' as const },
}

const ds: Record<string, React.CSSProperties> = {
  overlay: { position: 'fixed', inset: 0, colorScheme: 'var(--color-scheme)', background: DIALOG.overlay, backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: DIALOG.z },
  dialog: { background: DIALOG.panel, borderRadius: '16px', width: '640px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  header: { background: DIALOG.panelDeep, padding: '1rem 1.5rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  headerTitle: { color: DIALOG.text, fontSize: '15px', fontWeight: '500' },
  closeBtn: { background: 'none', border: 'none', color: 'var(--ink-a50)', fontSize: '22px', cursor: 'pointer', padding: '0 4px', lineHeight: 1 },
  body: { padding: '1.5rem', overflowY: 'auto', flex: 1 },
  footer: { padding: '1rem 1.5rem', borderTop: '0.5px solid ' + DIALOG.border, display: 'flex', justifyContent: 'flex-end', gap: '8px', background: DIALOG.raised },
  section: { marginBottom: '1.5rem' },
  sectionTitle: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '10px', paddingBottom: '6px', borderBottom: '0.5px solid ' + DIALOG.border },
  userInfoRow: { display: 'flex', alignItems: 'center', gap: '14px', padding: '12px 14px', background: DIALOG.raised, borderRadius: '10px', marginBottom: '1.5rem' },
  bigAvatar: { width: '44px', height: '44px', borderRadius: '50%', background: DIALOG.panelDeep, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px', fontWeight: '600', color: DIALOG.text, flexShrink: 0 },
  roleGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' },
  roleCard: { border: '0.5px solid ' + DIALOG.border, borderRadius: '10px', padding: '12px', background: DIALOG.raised, cursor: 'pointer' },
  roleBadgeInner: { fontSize: '11px', fontWeight: '500', padding: '3px 10px', borderRadius: '20px', display: 'inline-block', marginBottom: '6px' },
  rolePerms: { display: 'flex', gap: '8px', fontSize: '10px', color: DIALOG.dim },
  companyList: { display: 'flex', flexDirection: 'column' as const, gap: '6px' },
  companyRow: { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel, cursor: 'pointer' },
  companyRowActive: { border: '1.5px solid ' + DIALOG.accent, background: DIALOG.accentFill },
  checkbox: { width: '18px', height: '18px', borderRadius: '4px', border: '1.5px solid ' + DIALOG.border, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  infoBox: { background: DIALOG.accentFill, border: '0.5px solid ' + DIALOG.accent, borderRadius: '8px', padding: '10px 12px', fontSize: '12px', color: DIALOG.accent },
  footerError: { fontSize: '12px', color: DIALOG.red, marginRight: 'auto', alignSelf: 'center', maxWidth: '60%' },
  field: { display: 'flex', flexDirection: 'column' as const, gap: '4px' },
  lbl: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.07em' },
  input: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel, color: DIALOG.text, outline: 'none' },
  btnGhost: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 16px', borderRadius: '8px', border: '0.5px solid ' + DIALOG.border, background: 'transparent', color: DIALOG.dim, cursor: 'pointer' },
  btnPrimary: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 18px', borderRadius: '8px', border: 'none', background: DIALOG.accent, color: DIALOG.onAccent, cursor: 'pointer', fontWeight: '500' },
}