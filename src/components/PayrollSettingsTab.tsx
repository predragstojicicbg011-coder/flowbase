import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { runWrite } from '../services/writeOrder'
import {
  fetchSettings, missingFor, monthStart, whyNotSavable,
  type SettingRow,
} from '../services/payroll/settings'
import { toLatin } from '../services/payroll/holidays'
import { srDate } from '../utils/months'
import { belgradeToday } from '../utils/today'
import { countOf } from '../utils/plural'

// ── Payroll settings ────────────────────────────────────────────────────────
//
// Fifty-two figures, each shown with the dates it was in force rather than as
// a single current value. That is the whole point of the screen: a payroll run
// for last August has to use last August's tax-free amount, so the history is
// not an audit trail bolted on, it is the data.
//
// Which is why a change here does not edit a row. Entering a new value ENDS
// the current one on the day the new one starts and inserts a successor —
// editing in place would rewrite what last year cost and nothing would say so.
// Correcting a typo is a separate, explicit action, and it says what it is.
//
// EVERY SETTING IS SHOWN IN SERBIAN LATIN, with MPP's own Cyrillic wording
// under it. The title is MPP's wording transliterated, so it reads in the
// interface's script and still says exactly what MPP calls it; the Cyrillic is
// what somebody types into the accountant's search box while holding the two
// screens side by side. `label_en` stays in the table and in the search, but
// is no longer what the page calls a setting.
//
// TEN OF THEM ARE CHOICES, NOT AMOUNTS, and those get a dropdown. Typed into a
// text box they are a spelling test — "сати редовног рада" and "сати редовног
// рада без службеног пута" differ by three words, both look right, and the
// wrong one changes what a month costs with nothing on screen to show for it.
// The value STORED stays the Serbian one, because that is what MPP means by it.

type Row = SettingRow & { id: string }

/** One of the named alternatives a choice-valued setting allows. */
interface Option { value: string; label: string }

function optionsOf(row: Row): Option[] | null {
  const raw = row.options
  if (!raw) return null
  const list = typeof raw === 'string' ? safeParse(raw) : raw
  return Array.isArray(list) && list.length > 0 ? list as Option[] : null
}

function safeParse(text: string): unknown {
  // A malformed list must not take the whole tab down with it; the setting
  // falls back to a plain text box, which still works.
  try { return JSON.parse(text) } catch { return null }
}

/** What to call a setting: MPP's wording, in Latin script, capitalised. */
function titleOf(row: Row): string {
  const latin = toLatin(row.label || '')
  return latin.charAt(0).toUpperCase() + latin.slice(1)
}

/** What to show for one of a choice's alternatives: its stored MPP value, in Latin. */
function optionLabel(o: Option): string {
  const latin = toLatin(o.value)
  return latin.charAt(0).toUpperCase() + latin.slice(1)
}

/**
 * The value as it is STORED, which is what the editor must start from.
 *
 * Not `displayValue`: for a choice that returns the Latin wording, and a
 * dropdown handed "Da" where its options are "да" and "не" matches nothing,
 * quietly falls back to the first option, and saves that instead. The setting
 * would change because somebody opened the editor.
 */
function storedValue(row: Row): string {
  if (row.value_numeric !== null) return String(row.value_numeric)
  return row.value_text || ''
}

/** The Latin wording for a stored value, where the setting is a choice. */
function displayValue(row: Row): string {
  if (row.value_numeric !== null) return String(row.value_numeric)
  const text = row.value_text || ''
  const found = optionsOf(row)?.find(o => o.value === text)
  return found ? optionLabel(found) : (text ? toLatin(text) : '—')
}

const GROUP_TITLES: Record<string, string> = {
  hours: 'Fond sati',
  configuration: 'Kako se sastavlja zarada',
  coefficients: 'Koeficijenti',
  rates: 'Stope poreza i doprinosa',
  bases: 'Osnovice i pragovi',
}

const GROUP_ORDER = ['rates', 'bases', 'hours', 'coefficients', 'configuration']

/** The month whose figures the page is showing. */
const thisMonth = () => belgradeToday().slice(0, 7)

export default function PayrollSettingsTab({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [month, setMonth] = useState(thisMonth)
  const [search, setSearch] = useState('')
  const [showHistory, setShowHistory] = useState<string | null>(null)

  /** The setting being given a new value, and from when. */
  const [changing, setChanging] = useState<{ row: Row; value: string; from: string } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setRows(await fetchSettings(supabase))
      setError('')
    } catch (e: any) {
      setError(e.message)
    }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const asOf = monthStart(month)

  /** One row per setting: the value in force for the chosen month. */
  const current = useMemo(() => {
    const byKey = new Map<string, Row>()
    for (const r of rows) {
      if (r.valid_from > asOf) continue
      if (r.valid_to && r.valid_to <= asOf) continue
      if (!byKey.has(r.setting_key)) byKey.set(r.setting_key, r)
    }
    const q = search.trim().toLowerCase()
    return Array.from(byKey.values())
      .filter(r => !q
        || titleOf(r).toLowerCase().includes(q)
        || (r.label_en || '').toLowerCase().includes(q)
        || r.label.toLowerCase().includes(q)
        || r.setting_key.includes(q))
      .sort((a, b) =>
        GROUP_ORDER.indexOf(a.group_key) - GROUP_ORDER.indexOf(b.group_key)
        || titleOf(a).localeCompare(titleOf(b)))
  }, [rows, asOf, search])

  /** What the engine is missing for this month, said before a run is attempted. */
  const missing = useMemo(() => missingFor(rows, asOf), [rows, asOf])

  const historyFor = (key: string) =>
    rows.filter(r => r.setting_key === key)
      .sort((a, b) => b.valid_from.localeCompare(a.valid_from))

  const saveChange = async () => {
    if (!changing) return
    const { row, value, from } = changing
    const isNumeric = row.value_numeric !== null

    if (isNumeric && !Number.isFinite(parseFloat(value))) {
      setError('Unesite broj.'); return
    }
    const why = whyNotSavable(
      { setting_key: row.setting_key, valid_from: from, valid_to: null }, rows)
    if (why) { setError(why); return }

    setError(''); setNotice('')

    // The old value is ENDED, not edited. Rewriting it in place would change
    // what an already-calculated month cost, silently.
    const closed = await runWrite('Zaključivanje važeće vrednosti',
      supabase.from('payroll_settings')
        .update({ valid_to: from, updated_at: new Date().toISOString() })
        .eq('id', row.id).select('id'))
    if (!closed.ok) { window.alert(closed.message); return }

    const added = await runWrite('Dodavanje nove vrednosti',
      supabase.from('payroll_settings').insert({
        group_key: row.group_key,
        setting_key: row.setting_key,
        label: row.label,
        value_numeric: isNumeric ? parseFloat(value) : null,
        value_text: isNumeric ? null : value,
        valid_from: from,
        valid_to: null,
        note: `Zamenjuje vrednost koja važi od ${srDate(row.valid_from)}.`,
      }).select('id'))
    if (!added.ok) {
      // The close landed and the insert did not, which leaves the setting with
      // no value from that date. Say exactly that rather than "failed".
      window.alert(
        `${added.message}\n\nPrethodna vrednost je zaključena ${srDate(from)}, ali nova nije `
        + 'sačuvana, pa ovo podešavanje od tog datuma nema vrednost. Dodajte je ponovo ili '
        + 'obrišite datum završetka stare vrednosti.')
      await load()
      return
    }

    setNotice(`${titleOf(row)} — nova vrednost važi od ${srDate(from)}. Prethodna zadržava svoje datume.`)
    setChanging(null)
    await load()
  }

  const show = (r: Row) => displayValue(r)

  return (
    <div style={s.wrap}>
      <div style={s.head}>
        <div>
          <div style={s.title}>Podešavanja zarada</div>
          <div style={s.sub}>
            Svaki iznos potreban za obračun zarade, sa datumima važenja. Obračun za raniji
            mesec koristi iznose tog meseca, a ne današnje — zato nova vrednost ne menja
            staru, već je nasleđuje.
          </div>
        </div>
        <div style={s.field}>
          <label style={s.label}>Prikaz za mesec</label>
          <input type="month" style={s.input} value={month}
            onChange={e => setMonth(e.target.value)} />
        </div>
      </div>

      {error && <div style={s.error}>{error}</div>}
      {notice && <div style={s.notice}>{notice}</div>}

      {!loading && missing.length > 0 && (
        <div style={s.error}>
          Nema vrednosti za {srDate(asOf)} za: {missing.join(', ')}. Obračun zarade za ovaj
          mesec neće biti napravljen dok se ne unesu. Dodajte nedostajuće vrednosti.
        </div>
      )}

      {changing && (
        <div style={s.editor}>
          <div style={s.editorTitle}>{titleOf(changing.row)}</div>
          {changing.row.label && (
            <div style={s.original}>{changing.row.label}</div>
          )}
          <div style={s.editorNote}>
            Važi od {srDate(changing.row.valid_from)}: <strong>{show(changing.row)}</strong>.
            Čuvanjem se ta vrednost zaključuje na datum ispod i od njega počinje nova.
            Već obračunati meseci zadržavaju staru vrednost.
          </div>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', marginTop: '10px', flexWrap: 'wrap' }}>
            <div style={s.field}>
              <label style={s.label}>Nova vrednost</label>
              {optionsOf(changing.row) ? (
                <select style={s.input} autoFocus value={changing.value}
                  onChange={e => setChanging({ ...changing, value: e.target.value })}>
                  {optionsOf(changing.row)!.map(o => (
                    <option key={o.value} value={o.value}>{optionLabel(o)}</option>
                  ))}
                </select>
              ) : (
              <input style={s.input} autoFocus value={changing.value}
                onChange={e => setChanging(c => c ? { ...c, value: e.target.value } : c)} />
              )}
            </div>
            <div style={s.field}>
              <label style={s.label}>Važi od</label>
              <input type="date" style={s.input} value={changing.from}
                onChange={e => setChanging(c => c ? { ...c, from: e.target.value } : c)} />
            </div>
            <button style={s.primary} onClick={saveChange}>Sačuvaj</button>
            <button style={s.ghost} onClick={() => { setChanging(null); setError('') }}>Otkaži</button>
          </div>
        </div>
      )}

      <input style={{ ...s.input, marginBottom: '10px' }} placeholder="Pretraga podešavanja…"
        value={search} onChange={e => setSearch(e.target.value)} />

      {loading ? (
        <div style={s.empty}>Učitavanje…</div>
      ) : current.length === 0 ? (
        <div style={s.empty}>
          {rows.length === 0 ? 'Još nema podešavanja zarada.' : `Ništa ne odgovara pretrazi ili ništa nije važilo u mesecu ${month}.`}
        </div>
      ) : (
        GROUP_ORDER.filter(g => current.some(r => r.group_key === g)).map(group => (
          <div key={group} style={{ marginBottom: '16px' }}>
            <div style={s.groupTitle}>{GROUP_TITLES[group] || group}</div>
            {current.filter(r => r.group_key === group).map(r => {
              const history = historyFor(r.setting_key)
              const open = showHistory === r.setting_key
              return (
                <div key={r.id} style={s.row}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={s.name}>{titleOf(r)}</div>
                    {r.label && (
                      <div style={s.original} title="Naziv u MPP-u, za pretragu u njihovom programu">
                        {r.label}
                      </div>
                    )}
                    <div style={s.meta}>
                      <code style={s.key}>{r.setting_key}</code>
                      {' · važi od '}{srDate(r.valid_from)}
                      {r.valid_to ? ` do ${srDate(r.valid_to)}` : ''}
                      {history.length > 1 && (
                        <button style={s.linkBtn}
                          onClick={() => setShowHistory(open ? null : r.setting_key)}>
                          {open ? 'Sakrij' : `Istorija: ${countOf(history.length, 'vrednost', 'vrednosti', 'vrednosti')}`}
                        </button>
                      )}
                    </div>
                    {open && (
                      <div style={s.history}>
                        {history.map(h => (
                          <div key={h.id} style={{ ...s.historyRow, opacity: h.id === r.id ? 1 : 0.65 }}>
                            <span style={s.historyValue}>{show(h)}</span>
                            <span>{srDate(h.valid_from)} → {h.valid_to ? srDate(h.valid_to) : 'i dalje važi'}</span>
                            {h.id === r.id && <span style={s.inForce}>prikazano iznad</span>}
                          </div>
                        ))}
                      </div>
                    )}
                    {r.note && !open && <div style={s.noteText}>{r.note}</div>}
                  </div>
                  <div style={s.value}>{show(r)}</div>
                  {canEdit && (
                    <button style={s.ghost}
                      title="Unesite novu vrednost od određenog datuma. Važeća vrednost zadržava svoje datume."
                      onClick={() => {
                        setError('')
                        setChanging({ row: r, value: storedValue(r), from: asOf })
                      }}>
                      Nova vrednost
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        ))
      )}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  wrap: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '1.25rem' },
  head: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', marginBottom: '14px', flexWrap: 'wrap' },
  title: { fontSize: '15px', fontWeight: '500', color: 'var(--text-1)', marginBottom: '4px' },
  sub: { fontSize: '12px', color: 'var(--text-2)', lineHeight: 1.5, maxWidth: '640px' },
  groupTitle: { fontSize: '10px', color: 'var(--ink-a35)', textTransform: 'uppercase', letterSpacing: '0.09em', margin: '0 0 6px 2px' },
  row: { display: 'flex', alignItems: 'center', gap: '12px', padding: '9px 12px', borderRadius: '8px', border: '1px solid var(--ink-a06)', background: 'var(--ink-a02)', marginBottom: '5px' },
  name: { fontSize: '12.5px', color: 'var(--text-1)', lineHeight: 1.4 },
  original: { fontSize: '10.5px', color: 'var(--ink-a32)', marginTop: '1px', lineHeight: 1.35 },
  meta: { fontSize: '10.5px', color: 'var(--text-2)', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  key: { fontFamily: "'DM Mono', monospace", fontSize: '10px', color: 'var(--ink-a35)' },
  value: { fontFamily: "'DM Mono', monospace", fontSize: '13px', color: 'var(--green)', whiteSpace: 'nowrap', textAlign: 'right', minWidth: '110px' },
  noteText: { fontSize: '10.5px', color: 'var(--text-3)', marginTop: '3px', lineHeight: 1.4 },
  history: { marginTop: '6px', paddingLeft: '10px', borderLeft: '2px solid var(--ink-a08)' },
  historyRow: { display: 'flex', alignItems: 'center', gap: '10px', fontSize: '11px', color: 'var(--text-2)', padding: '2px 0' },
  historyValue: { fontFamily: "'DM Mono', monospace", color: 'var(--text-1)', minWidth: '90px' },
  inForce: { fontSize: '10px', color: 'var(--green)' },
  linkBtn: { fontFamily: 'system-ui,sans-serif', fontSize: '10.5px', padding: 0, border: 'none', background: 'transparent', color: 'var(--blue)', cursor: 'pointer' },
  editor: { border: '1px solid var(--green-a30)', borderRadius: '10px', padding: '14px', marginBottom: '14px', background: 'var(--green-a03)' },
  editorTitle: { fontSize: '13px', fontWeight: '500', color: 'var(--text-1)' },
  editorNote: { fontSize: '11.5px', color: 'var(--text-2)', lineHeight: 1.5, marginTop: '5px' },
  field: { display: 'flex', flexDirection: 'column', gap: '4px' },
  label: { fontSize: '10.5px', color: 'var(--text-2)', textTransform: 'uppercase', letterSpacing: '0.06em' },
  input: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none', boxSizing: 'border-box' },
  primary: { fontFamily: 'system-ui,sans-serif', fontSize: '12.5px', padding: '8px 14px', border: 'none', borderRadius: '8px', background: 'var(--green)', color: 'var(--green-deep-bg)', fontWeight: '600', cursor: 'pointer' },
  ghost: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 12px', borderRadius: '7px', border: '1px solid var(--ink-a12)', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer', whiteSpace: 'nowrap' },
  error: { fontSize: '12.5px', color: 'var(--red)', background: 'var(--red-a10)', border: '0.5px solid var(--red-a35)', borderRadius: '8px', padding: '9px 12px', marginBottom: '10px', lineHeight: 1.5 },
  notice: { fontSize: '12.5px', color: 'var(--green)', background: 'var(--green-a08)', border: '0.5px solid var(--green-a30)', borderRadius: '8px', padding: '9px 12px', marginBottom: '10px', lineHeight: 1.5 },
  empty: { padding: '28px', textAlign: 'center', color: 'var(--text-2)', fontSize: '13px' },
}
