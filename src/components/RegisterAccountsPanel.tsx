import React, { useEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { useAuth } from '../contexts/AuthContext'
import { fetchAllPartners } from '../services/allPartners'
import {
  runRegisterAccounts, functionErrorMessage, REGISTER_DELAY_MS,
  type PartnerForRegister, type RegisterRunSummary, type LookupResult, type RegisterKey, type AccountInsert, type SavedAccount,
} from '../services/registerAccounts'

// ─── Preuzmi račune iz registra NBS (all partners) ─────────────────────────
//
// Administrator only: it writes accounts for the whole partner book. The
// gate is the role the app already exposes; the database check
// `caller_is_administrator()` is not in this branch, and the inserts go
// through the signed-in user's own rights, as the statement import's do.
//
// The loop runs here, in the page, one partner a second
// (services/registerAccounts.ts). Leaving the page stops it; running again
// is the resume.

async function lookup(key: RegisterKey): Promise<LookupResult> {
  const { data, error } = await supabase.functions.invoke('lookup-pib', { body: key })
  if (error) throw new Error(await functionErrorMessage(error))
  if (data?.success) return { found: true, accounts: data.accounts || [], mb: data.mb ?? null, pib: data.pib ?? null }
  if (data && data.success === false) return { found: false }
  throw new Error('Funkcija lookup-pib nije vratila odgovor.')
}

async function loadAccounts(partnerId: string): Promise<SavedAccount[]> {
  const { data, error } = await supabase.from('partner_accounts').select('id, account_number, is_dedicated').eq('partner_id', partnerId)
  if (error) throw new Error(`Računi partnera nisu mogli da se pročitaju: ${error.message}`)
  return (data || []).map((a: any) => ({ id: a.id, account_number: a.account_number, is_dedicated: a.is_dedicated }))
}

async function insertAccounts(rows: AccountInsert[]): Promise<void> {
  const { error } = await supabase.from('partner_accounts').insert(rows)
  if (error) throw new Error(`Računi nisu upisani: ${error.message}`)
}

async function markDedicated(ids: string[]): Promise<void> {
  const { error } = await supabase.from('partner_accounts').update({ is_dedicated: true }).in('id', ids)
  if (error) throw new Error(`Računi nisu označeni kao namenski: ${error.message}`)
}

export default function RegisterAccountsPanel({ delayMs = REGISTER_DELAY_MS }: { delayMs?: number }) {
  const { role } = useAuth()
  const [phase, setPhase] = useState<'idle' | 'loading' | 'running' | 'stopping' | 'over'>('idle')
  const [summary, setSummary] = useState<RegisterRunSummary | null>(null)
  const [loadError, setLoadError] = useState('')
  const stopRef = useRef(false)
  const wakeRef = useRef<(() => void) | null>(null)

  // Leaving the page stops the run.
  useEffect(() => () => { stopRef.current = true; wakeRef.current?.() }, [])

  if (role !== 'administrator') return null

  const sleep = (ms: number) => new Promise<void>(resolve => {
    const t = setTimeout(() => { wakeRef.current = null; resolve() }, ms)
    wakeRef.current = () => { clearTimeout(t); wakeRef.current = null; resolve() }
  })

  const start = async () => {
    stopRef.current = false
    setLoadError('')
    setSummary(null)
    setPhase('loading')
    let partners: PartnerForRegister[]
    try {
      partners = await fetchAllPartners<PartnerForRegister>(supabase, 'id,name,registration_number,tax_id,country')
    } catch (e: any) {
      setLoadError(`Partneri nisu mogli da se učitaju: ${e?.message || e}`)
      setPhase('idle')
      return
    }
    if (stopRef.current) { setPhase('idle'); return }
    setPhase('running')
    await runRegisterAccounts(partners, {
      lookup, loadAccounts, insertAccounts, markDedicated, sleep,
      shouldStop: () => stopRef.current,
      onProgress: s => setSummary(s),
    }, delayMs)
    setPhase('over')
  }

  const stop = () => {
    stopRef.current = true
    wakeRef.current?.()
    setPhase('stopping')
  }

  const busy = phase === 'loading' || phase === 'running' || phase === 'stopping'
  const pct = summary && summary.total > 0 ? Math.round((summary.done / summary.total) * 100) : 0

  return (
    <section style={s.card} aria-label="Računi iz registra NBS">
      <div style={s.head}>
        <div>
          <div style={s.title}>🏛 Računi iz registra NBS</div>
          <div style={s.hint}>
            Za svakog domaćeg partnera sa matičnim brojem ili PIB-om čita se Jedinstveni registar računa NBS i dodaju
            se dinarski računi koji nedostaju. Postojeći računi i glavni račun se ne menjaju. Strani partneri se
            preskaču, a partneru čiji se PIB ili matični broj ne slaže sa registrom ništa se ne dodaje. Ostavite ovaj
            ekran otvoren dok traje; prekid i ponovno pokretanje su bezbedni.
          </div>
        </div>
        {busy ? (
          <button style={s.stopBtn} onClick={stop} disabled={phase === 'stopping'}>
            {phase === 'stopping' ? 'Zaustavlja se…' : '■ Zaustavi'}
          </button>
        ) : (
          <button style={s.startBtn} onClick={start}>Preuzmi račune iz registra NBS</button>
        )}
      </div>

      {loadError && <div role="alert" style={s.error}>{loadError}</div>}
      {phase === 'loading' && <div style={s.line}>Učitavaju se partneri…</div>}

      {summary && busy && (
        <div style={{ marginTop: '12px' }}>
          <div style={s.line} role="status">
            Obrađeno {summary.done} od {summary.total} partnera
            {summary.current ? <> · sada: <strong style={{ color: 'var(--text-1)' }}>{summary.current.name}</strong></> : null}
          </div>
          <div style={s.barTrack}><div style={{ ...s.barFill, width: `${pct}%` }} /></div>
          <div style={s.line}>Dodato računa do sada: {summary.accountsAdded}</div>
        </div>
      )}

      {summary && phase === 'over' && (
        <div style={{ marginTop: '12px' }} role="status">
          <div style={{ ...s.line, color: 'var(--text-1)', fontWeight: 500 }}>
            {summary.stopped
              ? `Zaustavljeno: obrađeno ${summary.done} od ${summary.total} partnera. Pokrenite ponovo da biste nastavili; već dodati računi se ne dodaju ponovo.`
              : `Gotovo: obrađeno ${summary.done} od ${summary.total} partnera.`}
          </div>
          <div style={s.line}>Dodato računa: {summary.accountsAdded}. Partnera sa novim računima: {summary.partnersChanged.length}.</div>
          {summary.markedDedicated > 0 && <div style={s.line}>Označeno kao namenski: {summary.markedDedicated}</div>}
          <NameList title={`Podaci se ne slažu sa registrom NBS (${summary.mismatched.length})`} items={summary.mismatched.map(p => `${p.name}: ${p.detail}`)} danger />
          <NameList title={`Bez matičnog broja i PIB-a (${summary.withoutKey.length})`} items={summary.withoutKey.map(p => p.name)} />
          <NameList title={`Strani partneri — preskočeni (${summary.foreign.length})`} items={summary.foreign.map(p => p.name)} />
          <NameList title={`Nisu pronađeni u registru NBS (${summary.notFound.length})`} items={summary.notFound.map(p => p.name)} />
          <NameList title={`Greške (${summary.errors.length})`} items={summary.errors.map(p => `${p.name}: ${p.message}`)} danger />
        </div>
      )}
    </section>
  )
}

function NameList({ title, items, danger }: { title: string; items: string[]; danger?: boolean }) {
  if (items.length === 0) return null
  return (
    <details style={{ marginTop: '8px' }} open={danger}>
      <summary style={{ ...s.line, cursor: 'pointer', color: danger ? 'var(--red)' : 'var(--text-2)' }}>{title}</summary>
      <ul style={s.list}>
        {items.map((t, i) => <li key={i}>{t}</li>)}
      </ul>
    </details>
  )
}

const s: Record<string, React.CSSProperties> = {
  card: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '14px 16px', marginBottom: '1.5rem', boxShadow: '0 4px 20px var(--shade-a40)' },
  head: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' },
  title: { fontSize: '13px', fontWeight: 600, color: 'var(--text-1)', marginBottom: '4px' },
  hint: { fontSize: '12px', color: 'var(--text-2)', maxWidth: '720px', lineHeight: 1.5 },
  line: { fontSize: '12px', color: 'var(--text-2)', marginTop: '4px' },
  startBtn: { background: 'var(--green-bg)', border: '0.5px solid var(--green-a45)', color: 'var(--green)', borderRadius: '8px', padding: '8px 14px', fontFamily: 'system-ui,sans-serif', fontSize: '13px', fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' },
  stopBtn: { background: 'var(--red-a10)', border: '0.5px solid var(--red-a45)', color: 'var(--red)', borderRadius: '8px', padding: '8px 14px', fontFamily: 'system-ui,sans-serif', fontSize: '13px', fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap' },
  barTrack: { height: '6px', background: 'var(--ink-a06)', borderRadius: '3px', marginTop: '8px', overflow: 'hidden' },
  barFill: { height: '100%', background: 'var(--green)', borderRadius: '3px', transition: 'width 0.3s' },
  error: { marginTop: '10px', fontSize: '12px', color: 'var(--red)' },
  list: { margin: '6px 0 0', paddingLeft: '18px', maxHeight: '180px', overflowY: 'auto', fontSize: '12px', color: 'var(--text-1)', lineHeight: 1.6 },
}
