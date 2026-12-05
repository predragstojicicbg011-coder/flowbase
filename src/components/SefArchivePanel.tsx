import React, { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { MONTHS_SHORT_SR } from '../utils/months'
import { countOf } from '../utils/plural'
import {
  loadBooksStart, saveBooksStart, archivePeriod, periodIsEmpty, periodLabel, periodMonths, pullButtonLabel,
  runArchivePass, runOpeningPdfs, loadRunStates, loadKeyCompany, loadUnmatched, srDate, srMonth, PERIOD_EMPTY_TEXT,
  type ArchiveDirection, type ArchiveRunState, type UnmatchedPartner,
} from '../services/sef/archiveClient'
import OpeningProposals from './OpeningProposals'

// ── Arhiva sa SEF-a pre početka knjiga (Settings → SEF) ────────────────────
//
// Every member sees books start, read only. The administrator also:
//   * sets it (set_books_start; the database checks caller_is_administrator());
//   * pulls the archive: the page calls `sef-archive` `pull` one step at a
//     time, purchase until `done`, then its opening PDFs (`opening-pdfs`
//     while `!done && saved > 0`), then sales until `done`, then the PDFs
//     again. Leaving the page or
//     "Zaustavi" stops it after the call in flight; the next click continues.
//     A direction whose run is already finished for this period is SKIPPED by
//     the pull button: one more call on a finished run restarts it from
//     January. The skips are decided from a fresh read of sef_archive_runs at
//     the start of every run, so a stale tab cannot restart one. "Osveži
//     statuse sa SEF-a" is the restart, on purpose;
//   * fetches the opening-balance PDFs on their own (whatever the runs say),
//     and after a proposal is linked;
//   * confirms or rejects the proposals (OpeningProposals);
//   * sees the archive's PIBs that no partner has.

const DIRECTIONS: ArchiveDirection[] = ['purchase', 'sales']
const DIRECTION_TITLE: Record<ArchiveDirection, string> = { purchase: 'Ulazne fakture', sales: 'Izlazne fakture' }

/** A loop that never ends is stopped here; one pass reads at least one month or up to 40 invoices. */
export const MAX_PASSES_PER_DIRECTION = 400

export const TEXT = {
  title: 'Arhiva sa SEF-a pre početka knjiga',
  hint:
    'Fakture sa SEF-a, ulazne i izlazne, od 1. januara godine početka knjiga do dana pre početka čuvaju se u arhivi. ' +
    'Ne ulaze u saldo, izveštaje ni knjiženje; vide se na kartici partnera. Faktura koja odgovara fakturi iz početnog ' +
    'stanja povezuje se sa njom i dobija PDF. Ostavite ovaj ekran otvoren dok povlačenje traje; prekid i ponovno ' +
    'pokretanje su bezbedni.',
  booksStartLabel: 'Početak knjiga',
  booksStartNotSet: 'Početak knjiga nije podešen.',
  booksStartOffHint: 'Dok početak knjiga nije podešen, arhiva i oznaka u SEF sandučetu su isključene.',
  save: 'Sačuvaj',
  saved: 'Početak knjiga je sačuvan.',
  cleared: 'Početak knjiga je obrisan. Arhiva i oznaka u SEF sandučetu su isključene.',
  refresh: 'Osveži statuse sa SEF-a',
  stop: '■ Zaustavi',
  stopping: 'Zaustavlja se…',
  stopped: 'Zaustavljeno. Sledeći klik nastavlja odatle gde je stalo.',
  notStarted: 'još nisu povučene',
  finished: 'povučene',
  openingPdfs: 'PDF-ovi faktura iz početnog stanja',
  openingPdfsRunning: 'Preuzimaju se PDF-ovi faktura iz početnog stanja…',
  unmatchedTitle: 'Fakture iz arhive bez partnera',
  unmatchedHint:
    'PIB ovih faktura nema nijedan partner u aplikaciji, pa se ne vide ni na jednoj kartici partnera. ' +
    'Kad dodate partnera sa tim PIB-om, fakture se same pojavljuju na njegovoj kartici.',
  unmatchedEmpty: 'Sve fakture iz arhive imaju partnera u aplikaciji.',
  noVat: 'bez PIB-a',
  purchaseWord: 'Ulazne',
  salesWord: 'Izlazne',
  colVat: 'PIB',
  colName: 'Naziv',
  colDirection: 'Smer',
  colCount: 'Broj faktura',
  fetchPdfs: 'Preuzmi PDF-ove faktura iz početnog stanja',
}

export const booksStartLine = (iso: string) => `Početak knjiga: ${srDate(iso)}.`
export const confirmChange = (from: string, to: string) =>
  `Promeniti početak knjiga sa ${srDate(from)} na ${srDate(to)}?\n\n` +
  'Period arhive se menja, pa sledeće povlačenje kreće od početka tog perioda.'
export const CONFIRM_CLEAR =
  'Obrisati početak knjiga?\n\nArhiva i oznaka u SEF sandučetu se isključuju dok ga ponovo ne upišete.'
export const archiveDoneLine = (label: string) => `Arhiva ${label} je povučena.`
export const doneLine = (label: string) => `Gotovo: arhiva ${label} je povučena.`
export const readUpTo = (monthIso: string) => `pročitane do ${srMonth(monthIso)}`
export const passCapLine = (n: number) =>
  `Zaustavljeno posle ${n} prolaza; povlačenje nije završeno. Kliknite ponovo da biste nastavili.`
export const sessionLinkedLine = (linked: number, proposals: number) =>
  `U ovom povlačenju: povezano sa početnim stanjem ${linked}; predloga za potvrdu ${proposals}.`
export const unmatchedCount = (n: number) => `${TEXT.unmatchedTitle} (${n})`

type Phase = 'idle' | 'pulling' | 'pdfs' | 'stopping'
type Outcome = 'done' | 'stopped' | 'error' | null

interface DirProgress { monthDone: string | null; finished: boolean; message: string }

const freshProgress = (): Record<ArchiveDirection, DirProgress> => ({
  purchase: { monthDone: null, finished: false, message: '' },
  sales: { monthDone: null, finished: false, message: '' },
})

export default function SefArchivePanel({ isAdministrator }: { isAdministrator: boolean }) {
  const [booksStart, setBooksStart] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const [runsError, setRunsError] = useState('')
  const [runsLoaded, setRunsLoaded] = useState(false)
  const [progress, setProgress] = useState<Record<ArchiveDirection, DirProgress>>(freshProgress)
  const progressRef = useRef(progress)
  const [phase, setPhaseState] = useState<Phase>('idle')
  const phaseRef = useRef<Phase>('idle')
  const [outcome, setOutcome] = useState<Outcome>(null)
  const [currentDir, setCurrentDir] = useState<ArchiveDirection | null>(null)
  const [runError, setRunError] = useState('')
  const [pdfMessage, setPdfMessage] = useState('')
  const [sessionCounts, setSessionCounts] = useState<{ linked: number; proposals: number } | null>(null)
  const [listsKey, setListsKey] = useState(0)

  const stopRef = useRef(false)
  const aliveRef = useRef(true)
  /** A proposal was linked while something was running: fetch its PDF before stopping. */
  const pendingPdfRef = useRef(false)
  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false; stopRef.current = true }
  }, [])

  const setPhase = (p: Phase | ((old: Phase) => Phase)) => {
    const next = typeof p === 'function' ? p(phaseRef.current) : p
    phaseRef.current = next
    setPhaseState(next)
  }

  const setDir = (dir: ArchiveDirection, patch: Partial<DirProgress>) => {
    const next = { ...progressRef.current, [dir]: { ...progressRef.current[dir], ...patch } }
    progressRef.current = next
    setProgress(next)
  }

  /**
   * Where each direction stands, read from the server (sef_archive_runs) for
   * the company of the SEF key. True when it could be read. The last progress
   * line of each direction is kept; the server decides the rest.
   */
  const loadRuns = useCallback(async (start: string | null): Promise<boolean> => {
    const period = archivePeriod(start)
    setRunsError('')
    if (!period || periodIsEmpty(period)) {
      progressRef.current = freshProgress(); setProgress(progressRef.current); setRunsLoaded(false)
      return false
    }
    try {
      const company = await loadKeyCompany(supabase)
      const states = await loadRunStates(supabase, period, company)
      if (!aliveRef.current) return false
      const next = freshProgress()
      for (const d of DIRECTIONS) {
        const st: ArchiveRunState = states[d]
        next[d] = { monthDone: st.monthDone, finished: st.finished, message: progressRef.current[d].message }
      }
      progressRef.current = next
      setProgress(next)
      setRunsLoaded(true)
      return true
    } catch (e: any) {
      if (aliveRef.current) { setRunsError(e?.message || String(e)); setRunsLoaded(false) }
      return false
    }
  }, [])

  const load = useCallback(async () => {
    try {
      const v = await loadBooksStart(supabase)
      if (!aliveRef.current) return
      setBooksStart(v)
      setDraft(v || '')
      setLoadError('')
      if (isAdministrator) await loadRuns(v)
    } catch (e: any) {
      if (aliveRef.current) setLoadError(e?.message || String(e))
    }
    if (aliveRef.current) setLoading(false)
  }, [isAdministrator, loadRuns])

  useEffect(() => { load() }, [load])

  const save = async () => {
    setNotice(null)
    const next = draft ? draft : null
    if (next === booksStart) return
    if (booksStart && next && !window.confirm(confirmChange(booksStart, next))) return
    if (booksStart && !next && !window.confirm(CONFIRM_CLEAR)) return
    setSaving(true)
    const r = await saveBooksStart(supabase, next)
    if (!aliveRef.current) return
    setSaving(false)
    if (!r.ok) { setNotice({ ok: false, text: r.message || 'Početak knjiga nije sačuvan.' }); return }
    setNotice({ ok: true, text: next ? TEXT.saved : TEXT.cleared })
    setOutcome(null); setRunError(''); setPdfMessage(''); setSessionCounts(null)
    progressRef.current = freshProgress(); setProgress(progressRef.current)
    await load()
  }

  /** `opening-pdfs` again only while `!done && saved > 0`. */
  const pdfLoop = async (): Promise<'ok' | 'stopped' | 'error'> => {
    setPhase(p => (p === 'stopping' ? p : 'pdfs'))
    setCurrentDir(null)
    for (;;) {
      pendingPdfRef.current = false
      if (stopRef.current || !aliveRef.current) return 'stopped'
      const r = await runOpeningPdfs(supabase)
      if (!aliveRef.current) return 'stopped'
      if (!r.ok) { setRunError(r.error); return 'error' }
      setPdfMessage(r.message)
      if (r.done || r.saved === 0) return 'ok'
    }
  }

  /** The proposals linked while the run went on get their PDF before it ends. */
  const pendingPdfs = async (): Promise<'ok' | 'stopped' | 'error'> => {
    while (pendingPdfRef.current) {
      const p = await pdfLoop()
      if (p !== 'ok') return p
    }
    return 'ok'
  }

  const finish = async (o: Outcome) => {
    if (!aliveRef.current) return
    // After an error the server may have moved on (a refresh resets a
    // finished run before it fails): show what it says, not what we thought.
    if (o === 'error') await loadRuns(booksStart)
    if (!aliveRef.current) return
    setPhase('idle'); setCurrentDir(null); setOutcome(o)
    setListsKey(k => k + 1)
  }

  const run = async (mode: 'continue' | 'refresh') => {
    stopRef.current = false
    setRunError(''); setOutcome(null); setPdfMessage('')
    setPhase('pulling')
    // Decide the skips from a fresh read, never from what this tab saw last:
    // one more call on a finished run restarts it from January.
    const fresh = await loadRuns(booksStart)
    if (!aliveRef.current) return
    if (!fresh) { setPhase('idle'); return }
    if (mode === 'continue' && DIRECTIONS.every(d => progressRef.current[d].finished)) { setPhase('idle'); return }
    let linked = 0
    let proposals = 0
    setSessionCounts({ linked, proposals })

    for (const dir of DIRECTIONS) {
      if (mode === 'continue' && progressRef.current[dir].finished) continue
      setPhase(p => (p === 'stopping' ? p : 'pulling'))
      setCurrentDir(dir)
      for (let passes = 0; ; passes++) {
        if (stopRef.current) { await finish('stopped'); return }
        if (passes >= MAX_PASSES_PER_DIRECTION) { setRunError(passCapLine(passes)); await finish('stopped'); return }
        const r = await runArchivePass(supabase, dir)
        if (!aliveRef.current) return
        if (!r.ok) {
          // 409 busy, a refusal, SEF's 401/403/429, or a 502/503 with the
          // progress saved: the function's sentence, and the loop stops.
          if (r.message) setDir(dir, { message: r.message })
          setRunError(r.error)
          await finish('error')
          return
        }
        linked += r.counts.linked
        proposals += r.counts.proposals
        setSessionCounts({ linked, proposals })
        const monthComplete = r.cursorKept && r.month && (dir === 'purchase' || r.remaining === 0)
        const restarted = progressRef.current[dir].finished && !r.done
        setDir(dir, {
          message: r.message,
          finished: r.done,
          monthDone: monthComplete ? `${r.month}-01` : (restarted ? null : progressRef.current[dir].monthDone),
        })
        if (r.done) break
      }
      // The PDFs of what this direction linked, without waiting for the next one.
      const p = await pdfLoop()
      if (p !== 'ok') { await finish(p); return }
    }
    const p = await pendingPdfs()
    if (p !== 'ok') { await finish(p); return }
    await finish('done')
  }

  /** "Preuzmi PDF-ove faktura iz početnog stanja": opening-pdfs alone, whatever the runs say. */
  const fetchPdfs = async () => {
    stopRef.current = false
    setRunError(''); setOutcome(null); setPdfMessage('')
    pendingPdfRef.current = true
    const p = await pendingPdfs()
    await finish(p === 'ok' ? null : p)
  }

  /** A proposal was linked: its PDF is fetched now, or at the end of what is running. */
  const onLinked = () => {
    if (phaseRef.current === 'idle') { fetchPdfs() } else { pendingPdfRef.current = true }
  }

  const stop = () => {
    stopRef.current = true
    setPhase('stopping')
  }

  const period = archivePeriod(booksStart)
  const label = pullButtonLabel(booksStart)
  const busy = phase !== 'idle'
  const allFinished = DIRECTIONS.every(d => progress[d].finished)
  const showRuns = !!(label && period && runsLoaded)

  return (
    <div style={card} data-testid="sef-archive-panel">
      <div style={{ fontWeight: 500, marginBottom: '6px' }}>{TEXT.title}</div>

      {loading ? (
        <div style={muted}>Učitavanje…</div>
      ) : loadError ? (
        <div role="alert" style={danger}>{loadError}</div>
      ) : !isAdministrator ? (
        <div data-testid="books-start-readonly">{booksStart ? booksStartLine(booksStart) : TEXT.booksStartNotSet}</div>
      ) : (
        <>
          <div style={{ ...muted, marginBottom: '12px' }}>{TEXT.hint}</div>

          <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <label style={field}>
              <span style={fieldLabel}>{TEXT.booksStartLabel}</span>
              <input type="date" value={draft} aria-label={TEXT.booksStartLabel} disabled={busy}
                onChange={e => setDraft(e.target.value)} style={input} />
            </label>
            <button onClick={save} disabled={saving || busy || (draft || null) === booksStart}
              style={{ ...primaryBtn, opacity: saving || busy || (draft || null) === booksStart ? 0.5 : 1 }}>
              {saving ? 'Čuvanje…' : TEXT.save}
            </button>
          </div>
          {!booksStart && <div style={{ ...muted, marginTop: '8px' }}>{TEXT.booksStartOffHint}</div>}
          {notice && (
            <div role="status" style={{ marginTop: '8px', fontSize: '12px', color: notice.ok ? 'var(--green)' : 'var(--red)' }}>
              {notice.text}
            </div>
          )}

          {period && periodIsEmpty(period) && <div style={{ ...muted, marginTop: '12px' }}>{PERIOD_EMPTY_TEXT}</div>}

          {booksStart && (
            <div style={{ marginTop: '16px' }}>
              {runsError && <div role="alert" style={{ ...danger, marginBottom: '8px' }}>{runsError}</div>}

              <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                {busy ? (
                  <button onClick={stop} disabled={phase === 'stopping'} style={stopBtn}>
                    {phase === 'stopping' ? TEXT.stopping : TEXT.stop}
                  </button>
                ) : (
                  <>
                    {showRuns && period && (allFinished ? (
                      <>
                        <span style={{ fontSize: '12px', color: 'var(--green)' }}>{archiveDoneLine(periodLabel(period))}</span>
                        <button onClick={() => run('refresh')} style={ghostBtn}>{TEXT.refresh}</button>
                      </>
                    ) : (
                      <button onClick={() => run('continue')} style={primaryBtn}>{label}</button>
                    ))}
                    <button onClick={fetchPdfs} style={ghostBtn}>{TEXT.fetchPdfs}</button>
                  </>
                )}
              </div>

              {showRuns && period && DIRECTIONS.map(d => (
                <DirectionProgress key={d} direction={d} months={periodMonths(period)} state={progress[d]}
                  active={busy && currentDir === d} />
              ))}

              {(phase === 'pdfs' || pdfMessage) && (
                <div style={{ marginTop: '10px' }}>
                  <div style={{ fontSize: '12px', color: 'var(--text-1)', fontWeight: 500 }}>{TEXT.openingPdfs}</div>
                  <div style={muted} role="status">{pdfMessage || TEXT.openingPdfsRunning}</div>
                </div>
              )}

              {sessionCounts && (sessionCounts.linked > 0 || sessionCounts.proposals > 0) && (
                <div style={{ ...muted, marginTop: '8px' }}>{sessionLinkedLine(sessionCounts.linked, sessionCounts.proposals)}</div>
              )}
              {runError && <div role="alert" style={{ ...danger, marginTop: '10px' }}>{runError}</div>}
              {outcome === 'stopped' && !runError && <div role="status" style={{ ...muted, marginTop: '10px' }}>{TEXT.stopped}</div>}
              {outcome === 'done' && period && !periodIsEmpty(period) && (
                <div role="status" style={{ marginTop: '10px', fontSize: '12px', color: 'var(--green)' }}>{doneLine(periodLabel(period))}</div>
              )}
            </div>
          )}

          <OpeningProposals refreshKey={listsKey} onLinked={onLinked} />
          <UnmatchedList refreshKey={listsKey} />
        </>
      )}
    </div>
  )
}

function DirectionProgress({ direction, months, state, active }: {
  direction: ArchiveDirection; months: string[]; state: DirProgress; active: boolean
}) {
  const status = state.finished ? TEXT.finished : state.monthDone ? readUpTo(state.monthDone) : TEXT.notStarted
  const next = state.finished ? null : months.find(m => !state.monthDone || m > state.monthDone) ?? null
  return (
    <div style={{ marginTop: '12px' }} data-testid={`archive-progress-${direction}`}>
      <div style={{ fontSize: '12px', color: 'var(--text-1)' }}>
        <strong style={{ fontWeight: 500 }}>{DIRECTION_TITLE[direction]}</strong>: {status}
      </div>
      <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '6px' }}>
        {months.map(m => {
          const done = state.finished || (!!state.monthDone && m <= state.monthDone)
          const current = active && m === next
          return (
            <span key={m} title={srMonth(m)} data-state={done ? 'done' : current ? 'current' : 'waiting'}
              style={{
                fontSize: '11px', padding: '2px 7px', borderRadius: '5px',
                background: done ? 'var(--green-a14)' : current ? 'var(--amber-a14)' : 'var(--ink-a04)',
                color: done ? 'var(--green)' : current ? 'var(--amber)' : 'var(--text-2)',
                border: `1px solid ${done ? 'var(--green-a30)' : current ? 'var(--amber-a35)' : 'var(--ink-a08)'}`,
              }}>
              {MONTHS_SHORT_SR[+m.slice(5, 7) - 1]}
            </span>
          )
        })}
      </div>
      {state.message && <div style={{ ...muted, marginTop: '6px' }} role="status">{state.message}</div>}
    </div>
  )
}

function UnmatchedList({ refreshKey }: { refreshKey: number }) {
  const [rows, setRows] = useState<UnmatchedPartner[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const r = await loadUnmatched(supabase)
        if (live) { setRows(r); setError('') }
      } catch (e: any) {
        if (live) setError(e?.message || String(e))
      }
    })()
    return () => { live = false }
  }, [refreshKey])

  return (
    <div style={{ marginTop: '18px' }} data-testid="archive-unmatched">
      <div style={{ fontSize: '12px', color: 'var(--text-1)', fontWeight: 500 }}>
        {rows && rows.length > 0 ? unmatchedCount(rows.length) : TEXT.unmatchedTitle}
      </div>
      {error ? <div role="alert" style={danger}>{error}</div>
        : rows === null ? <div style={muted}>Učitavanje…</div>
        : rows.length === 0 ? <div style={muted}>{TEXT.unmatchedEmpty}</div>
        : (
          <>
            <div style={{ ...muted, marginBottom: '6px' }}>{TEXT.unmatchedHint}</div>
            <table style={table}>
              <thead>
                <tr>
                  <th style={th}>{TEXT.colVat}</th>
                  <th style={th}>{TEXT.colName}</th>
                  <th style={th}>{TEXT.colDirection}</th>
                  <th style={{ ...th, textAlign: 'right' }}>{TEXT.colCount}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={`${r.direction}-${r.vatNumber ?? ''}-${i}`}>
                    <td style={td}>{r.vatNumber ?? <span style={{ color: 'var(--text-2)' }}>{TEXT.noVat}</span>}</td>
                    <td style={td}>{r.name ?? '—'}</td>
                    <td style={td}>{r.direction === 'sales' ? TEXT.salesWord : TEXT.purchaseWord}</td>
                    <td style={{ ...td, textAlign: 'right' }} title={countOf(r.invoices, 'faktura', 'fakture', 'faktura')}>{r.invoices}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
    </div>
  )
}

const card: React.CSSProperties = {
  background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px',
  padding: '14px 16px', marginBottom: '16px', fontSize: '13px', color: 'var(--text-1)',
}
const muted: React.CSSProperties = { color: 'var(--text-2)', fontSize: '12px', lineHeight: 1.5 }
const danger: React.CSSProperties = { color: 'var(--red)', fontSize: '12px', lineHeight: 1.5 }
const field: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: '4px' }
const fieldLabel: React.CSSProperties = {
  fontSize: '10px', fontWeight: 500, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.07em',
}
const input: React.CSSProperties = {
  fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '7px 10px', border: '1px solid var(--ink-a10)',
  borderRadius: '8px', outline: 'none', color: 'var(--text-1)', background: 'var(--surface-2)', colorScheme: 'var(--color-scheme)',
}
const primaryBtn: React.CSSProperties = {
  fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 14px', border: 'none', borderRadius: '8px',
  background: 'var(--green)', color: 'var(--on-accent)', cursor: 'pointer', whiteSpace: 'nowrap',
}
const ghostBtn: React.CSSProperties = {
  ...primaryBtn, background: 'transparent', color: 'var(--green)', border: '1px solid var(--green-a40)',
}
const stopBtn: React.CSSProperties = {
  ...primaryBtn, background: 'var(--red-a10)', color: 'var(--red)', border: '1px solid var(--red-a45)',
}
const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: '12px' }
const th: React.CSSProperties = {
  textAlign: 'left', fontWeight: 500, color: 'var(--text-2)', padding: '4px 8px', borderBottom: '1px solid var(--ink-a08)',
}
const td: React.CSSProperties = { padding: '4px 8px', borderBottom: '1px solid var(--ink-a04)', color: 'var(--text-1)' }
