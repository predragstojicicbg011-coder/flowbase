import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { runWrite } from '../services/writeOrder'
import IconPicker from './IconPicker'
import {
  sortScripts, toRow, whyNotSavable,
  type ScriptDraft,
} from '../services/quickFillStore'

// ── Classification templates ────────────────────────────────────────────────
//
// One place to see and change the shortcuts that fill in a classification.
// They used to live in `localStorage` and be edited from inside whichever
// entry dialog you happened to be in, which meant there was no list of them
// anywhere and no way to fix one without starting to post something.
//
// 20260922140000 moved them into the database, organisation-wide. This is the
// tab that reads and writes that table.
//
// The classification is picked from the chart of accounts: the category, the
// sub-categories of that category only, and the sector. A template still
// stores NAMES (that is how the dialogs apply it), so a template that names
// something since retired keeps it — shown as „nije u kontnom planu“ — and the
// list says which templates no longer match anything.

const BLANK: ScriptDraft = {
  name: '', icon: '⚡', pl_category: '', pl_subcategory: '', department: '',
  cf_type: '',
}

const CF = [
  { value: '', label: '— bez —' },
  { value: 'recurring', label: 'Ponavljajući' },
  { value: 'one_time', label: 'Jednokratni' },
  { value: 'accrual', label: 'Razgraničenje' },
  { value: 'capex', label: 'Kapitalni izdatak' },
  { value: 'reimbursable', label: 'Refundacija' },
]

export default function QuickFillTab({ canEdit }: { canEdit: boolean }) {
  const [scripts, setScripts] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState<ScriptDraft | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')

  /** The chart of accounts: what a template is picked from, and what flags a retired name. */
  const [categories, setCategories] = useState<{ id: string; name: string }[]>([])
  const [subcategories, setSubcategories] = useState<{ id: string; name: string; category_id: string }[]>([])
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([])
  const knownCategories = useMemo(() => new Set(categories.map(c => c.name)), [categories])
  const knownDepartments = useMemo(() => new Set(departments.map(d => d.name)), [departments])

  const load = useCallback(async () => {
    setLoading(true)
    const [{ data, error: err }, { data: cats }, { data: subs }, { data: depts }] = await Promise.all([
      supabase.from('quick_fill_scripts').select('*'),
      supabase.from('pl_categories').select('id,name,sort_order').order('sort_order'),
      supabase.from('pl_subcategories').select('id,name,category_id,sort_order').order('sort_order'),
      supabase.from('departments').select('id,name,sort_order').order('sort_order'),
    ])
    if (err) setError(`Šabloni nisu mogli da se učitaju: ${err.message}`)
    setScripts(sortScripts(data || []))
    setCategories((cats || []) as any)
    setSubcategories((subs || []) as any)
    setDepartments((depts || []) as any)
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return scripts
    return scripts.filter(sc => [sc.name, sc.pl_category, sc.pl_subcategory, sc.department]
      .some((v: string) => (v || '').toLowerCase().includes(q)))
  }, [scripts, search])

  const save = async () => {
    if (!draft) return
    const why = whyNotSavable(draft, scripts)
    if (why) { setError(why); return }
    setError(''); setNotice('')

    const row = toRow(draft)
    const ok = draft.id
      ? await reportWrite('Čuvanje šablona', supabase.from('quick_fill_scripts')
          .update({ ...row, updated_at: new Date().toISOString() }).eq('id', draft.id).select('id'))
      : await reportWrite('Dodavanje šablona', supabase.from('quick_fill_scripts')
          .insert(row).select('id'))
    if (!ok) return
    setDraft(null)
    await load()
  }

  const remove = async (sc: any) => {
    if (!window.confirm(
      `Obrisati šablon „${sc.name}“?\n\n`
      + 'Stavke koje su već razvrstane njime zadržavaju klasifikaciju — šablon se '
      + 'prepisuje na stavku, a ne referencira. Briše se samo prečica.')) return
    setError(''); setNotice('')
    const ok = await reportWrite('Brisanje šablona',
      supabase.from('quick_fill_scripts').delete().eq('id', sc.id).select('id'))
    if (ok) await load()
  }

  const field = (label: string, key: keyof ScriptDraft, placeholder = '') => (
    <div style={s.field}>
      <label style={s.label}>{label}</label>
      <input style={s.input} placeholder={placeholder}
        value={(draft?.[key] as string) || ''}
        onChange={e => setDraft(d => d ? { ...d, [key]: e.target.value } : d)} />
    </div>
  )

  const choice = (label: string, key: keyof ScriptDraft, options: { value: string; label: string }[],
    onPick?: (value: string) => void) => (
    <div style={s.field}>
      <label style={s.label} htmlFor={`qf-${String(key)}`}>{label}</label>
      <select id={`qf-${String(key)}`} style={s.input} value={(draft?.[key] as string) ?? ''}
        onChange={e => onPick ? onPick(e.target.value) : setDraft(d => d ? { ...d, [key]: e.target.value } : d)}>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  )

  /** The chart's names, with the template's own value kept (and marked) when it left the chart. */
  const pickList = (names: string[], current: string | undefined) => {
    const opts = [{ value: '', label: '— prazno —' }, ...names.map(n => ({ value: n, label: n }))]
    if (current && !names.includes(current)) opts.push({ value: current, label: `${current} (nije u kontnom planu)` })
    return opts
  }
  const categoryOf = (name: string | undefined) => categories.find(c => c.name === name)
  const subNames = subcategories.filter(sc => sc.category_id === categoryOf(draft?.pl_category)?.id).map(sc => sc.name)
  // A new category keeps the sub-category only if it is one of its own.
  const pickCategory = (name: string) => setDraft(d => {
    if (!d) return d
    const own = subcategories.filter(sc => sc.category_id === categoryOf(name)?.id).map(sc => sc.name)
    return { ...d, pl_category: name, pl_subcategory: own.includes(d.pl_subcategory || '') ? d.pl_subcategory : '' }
  })

  return (
    <div style={s.wrap}>
      <div style={s.head}>
        <div>
          <div style={s.title}>Šabloni klasifikacije</div>
          <div style={s.sub}>
            Prečice koje odjednom popunjavaju celu klasifikaciju. Zajedničke su za sve —
            to je kontni plan zapisan kao prečica, a ne lično podešavanje.
          </div>
        </div>
        {canEdit && (
          <button style={s.primary} onClick={() => { setDraft({ ...BLANK }); setError('') }}>
            + Novi šablon
          </button>
        )}
      </div>

      {error && <div style={s.error}>{error}</div>}
      {notice && <div style={s.notice}>{notice}</div>}

      {draft && (
        <div style={s.editor}>
          <div style={s.editorTitle}>{draft.id ? 'Izmena šablona' : 'Novi šablon'}</div>
          <div style={s.grid}>
            {field('Naziv', 'name', 'npr. Bankarska provizija — domaća')}
            {choice('P&L kategorija', 'pl_category', pickList(categories.map(c => c.name), draft.pl_category), pickCategory)}
            {choice('Potkategorija', 'pl_subcategory', pickList(subNames, draft.pl_subcategory))}
            {choice('Sektor', 'department', pickList(departments.map(d => d.name), draft.department))}
            {choice('Tip novčanog toka', 'cf_type', CF)}
          </div>
          <div style={{ ...s.field, marginTop: '10px' }}>
            <label style={s.label}>Ikonica</label>
            <IconPicker value={draft.icon || '⚡'} onChange={icon => setDraft(d => d ? { ...d, icon } : d)} />
          </div>
          <div style={s.editorFoot}>
            <span style={s.hint}>
              Nivo ostavljen prazan ostaje prazan i na stavci. Obavezan je samo naziv.
            </span>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button style={s.ghost} onClick={() => { setDraft(null); setError('') }}>Otkaži</button>
              <button style={s.primary} onClick={save}>Sačuvaj</button>
            </div>
          </div>
        </div>
      )}

      <input style={{ ...s.input, marginBottom: '10px' }} placeholder="Pretraga šablona…"
        value={search} onChange={e => setSearch(e.target.value)} />

      {loading ? (
        <div style={s.empty}>Učitavanje…</div>
      ) : visible.length === 0 ? (
        <div style={s.empty}>
          {scripts.length === 0
            ? 'Još nema šablona. Napravite novi ili uvezite one koje ovaj pregledač još čuva.'
            : 'Nijedan šablon ne odgovara pretrazi.'}
        </div>
      ) : (
        <div style={s.list}>
          {visible.map(sc => {
            const staleCat = sc.pl_category && !knownCategories.has(sc.pl_category)
            const staleDept = sc.department && !knownDepartments.has(sc.department)
            return (
              <div key={sc.id} style={s.row}>
                <span style={s.icon}>{sc.icon || '⚡'}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={s.name}>{sc.name}</div>
                  <div style={s.path}>
                    {[sc.pl_category, sc.pl_subcategory].filter(Boolean).join(' / ') || '—'}
                    {' · '}
                    {sc.department || '—'}
                  </div>
                  {(staleCat || staleDept) && (
                    <div style={s.stale}>
                      Navodi {staleCat && !staleDept ? 'P&L kategoriju koja' : staleDept && !staleCat ? 'sektor koji' : 'kategoriju i sektor koji'} više
                      ne postoje — stavke napravljene njime nosiće klasifikaciju koju ništa drugo ne koristi.
                    </div>
                  )}
                </div>
                {canEdit && (
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button style={s.ghost} onClick={() => { setDraft({ ...sc }); setError('') }}>Izmeni</button>
                    <button style={s.danger} onClick={() => remove(sc)}>Obriši</button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Same shape as the other tabs: run the write, and say why if it is refused. */
async function reportWrite(label: string, q: any): Promise<boolean> {
  const { ok, message } = await runWrite(label, q)
  if (!ok) window.alert(message)
  return ok
}

const s: Record<string, React.CSSProperties> = {
  wrap: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '1.25rem' },
  head: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', marginBottom: '14px' },
  title: { fontSize: '15px', fontWeight: '500', color: 'var(--text-1)', marginBottom: '4px' },
  sub: { fontSize: '12px', color: 'var(--text-2)', lineHeight: 1.5, maxWidth: '640px' },
  primary: { fontFamily: 'system-ui,sans-serif', fontSize: '12.5px', padding: '8px 14px', border: 'none', borderRadius: '8px', background: 'var(--green)', color: 'var(--green-deep-bg)', fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap' },
  ghost: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 12px', borderRadius: '7px', border: '1px solid var(--ink-a12)', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer' },
  danger: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 12px', borderRadius: '7px', border: '1px solid var(--red-a30)', background: 'transparent', color: 'var(--red)', cursor: 'pointer' },
  error: { fontSize: '12.5px', color: 'var(--red)', background: 'var(--red-a10)', border: '0.5px solid var(--red-a35)', borderRadius: '8px', padding: '9px 12px', marginBottom: '10px', lineHeight: 1.5 },
  notice: { fontSize: '12.5px', color: 'var(--green)', background: 'var(--green-a08)', border: '0.5px solid var(--green-a30)', borderRadius: '8px', padding: '9px 12px', marginBottom: '10px', lineHeight: 1.5 },
  editor: { border: '1px solid var(--green-a30)', borderRadius: '10px', padding: '14px', marginBottom: '14px', background: 'var(--green-a03)' },
  editorTitle: { fontSize: '13px', fontWeight: '500', color: 'var(--text-1)', marginBottom: '12px' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' },
  editorFoot: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px', marginTop: '14px' },
  hint: { fontSize: '11px', color: 'var(--text-2)', lineHeight: 1.4 },
  field: { display: 'flex', flexDirection: 'column', gap: '4px' },
  label: { fontSize: '10.5px', color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: '0.06em' },
  input: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none', width: '100%', boxSizing: 'border-box' },
  list: { display: 'flex', flexDirection: 'column', gap: '6px' },
  row: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--ink-a06)', background: 'var(--ink-a02)' },
  icon: { fontSize: '16px', width: '22px', textAlign: 'center' },
  name: { fontSize: '13px', fontWeight: '500', color: 'var(--text-1)' },
  path: { fontSize: '11px', color: 'var(--text-2)', marginTop: '2px' },
  stale: { fontSize: '11px', color: 'var(--amber)', marginTop: '3px', lineHeight: 1.4 },
  empty: { padding: '28px', textAlign: 'center', color: 'var(--text-2)', fontSize: '13px' },
}
