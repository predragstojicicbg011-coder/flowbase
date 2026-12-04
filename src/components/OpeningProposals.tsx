import React, { useCallback, useEffect, useState } from 'react'
import { supabase } from '../supabase'
import { fmtMoney } from '../utils/formatters'
import { sefStatusWord } from '../services/sef/sefStatusWords'
import { loadProposals, decideProposal, srDate, type OpeningProposal, type OpeningCandidate } from '../services/sef/archiveClient'

// ── Povezivanje sa početnim stanjem ────────────────────────────────────────
//
// Archive rows whose match with an opening-balance invoice is not certain
// enough to link by itself (sef_archive.proposal_invoice_ids, written by the
// link pass). The administrator links one ("Poveži": the SEF invoice moves
// into the inbox as that invoice's document) or rejects it ("Nije ista": it
// is never proposed again). The database checks the administrator and
// re-checks the match before it links (sef_archive_decide). After a link,
// `onLinked` lets the panel fetch the opening-balance PDFs (`opening-pdfs`),
// which skip a received invoice that is still New on SEF.

export const PROPOSALS_TEXT = {
  title: 'Povezivanje sa početnim stanjem',
  hint:
    'Za ove fakture sa SEF-a postoji faktura iz početnog stanja koja liči, ali ne dovoljno da bi se povezale same. ' +
    '„Poveži“: faktura sa SEF-a postaje dokument te fakture, a njen PDF se zatim preuzima sa SEF-a; ulazna faktura koja je ' +
    'na SEF-u još nova preskače se, da je SEF ne označi kao viđenu. „Nije ista“: predlog se uklanja i više se ne nudi.',
  empty: 'Nema predloga za potvrdu.',
  sefInvoice: 'Faktura sa SEF-a',
  openingInvoice: 'Faktura iz početnog stanja',
  link: 'Poveži',
  notSame: 'Nije ista',
  rejected: 'Predlog je uklonjen.',
  noNumber: 'bez broja',
  missing: 'Faktura iz početnog stanja nije dostupna: obrisana je ili nemate pristup.',
  purchase: 'ulazna',
  sales: 'izlazna',
  decideFailed: 'Odluka nije upisana.',
}

export const linkedNotice = (number: string | null) =>
  number
    ? `Povezano: faktura ${number} sa SEF-a je sada dokument fakture iz početnog stanja.`
    : 'Povezano: faktura sa SEF-a je sada dokument fakture iz početnog stanja.'
export const proposalsCount = (n: number) => `${PROPOSALS_TEXT.title} (${n})`

const amount = (n: number | null, currency: string | null) => (n === null ? '—' : fmtMoney(n, currency || 'RSD'))
const date = (iso: string | null) => (iso ? srDate(iso.slice(0, 10)) : '—')

export default function OpeningProposals({ refreshKey = 0, onLinked }: { refreshKey?: number; onLinked?: () => void }) {
  const [rows, setRows] = useState<OpeningProposal[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await loadProposals(supabase)
      setRows(r)
      setError('')
    } catch (e: any) {
      setError(e?.message || String(e))
    }
  }, [])

  useEffect(() => { load() }, [load, refreshKey])

  const decide = async (p: OpeningProposal, c: OpeningCandidate, accept: boolean) => {
    setNotice(null)
    setBusyKey(`${p.archiveId}:${c.id}`)
    const r = await decideProposal(supabase, p.archiveId, c.id, accept)
    setBusyKey(null)
    if (!r.ok) { setNotice({ ok: false, text: r.message || PROPOSALS_TEXT.decideFailed }); return }
    setNotice({ ok: true, text: accept ? linkedNotice(p.documentNumber) : PROPOSALS_TEXT.rejected })
    if (accept) onLinked?.()
    await load()
  }

  return (
    <div style={{ marginTop: '18px' }} data-testid="opening-proposals">
      <div style={{ fontSize: '12px', color: 'var(--text-1)', fontWeight: 500 }}>
        {rows && rows.length > 0 ? proposalsCount(rows.length) : PROPOSALS_TEXT.title}
      </div>
      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} style={{ fontSize: '12px', marginTop: '4px', color: notice.ok ? 'var(--green)' : 'var(--red)' }}>
          {notice.text}
        </div>
      )}
      {error ? <div role="alert" style={danger}>{error}</div>
        : rows === null ? <div style={muted}>Učitavanje…</div>
        : rows.length === 0 ? <div style={muted}>{PROPOSALS_TEXT.empty}</div>
        : (
          <>
            <div style={{ ...muted, marginBottom: '8px' }}>{PROPOSALS_TEXT.hint}</div>
            {rows.map(p => (
              <div key={p.archiveId} style={row} data-testid={`proposal-${p.archiveId}`}>
                <div style={side}>
                  <div style={sideLabel}>{PROPOSALS_TEXT.sefInvoice} · {p.direction === 'sales' ? PROPOSALS_TEXT.sales : PROPOSALS_TEXT.purchase}</div>
                  <div><strong style={{ fontWeight: 500 }}>{p.documentNumber || PROPOSALS_TEXT.noNumber}</strong> · {date(p.issueDate)}</div>
                  <div style={muted}>
                    {p.partnerName || '—'}{p.partnerVatNumber ? ` · PIB ${p.partnerVatNumber}` : ''}
                  </div>
                  <div>
                    {amount(p.amount, p.currency)}
                    {sefStatusWord(p.sefStatus) && <span style={muted}> · {sefStatusWord(p.sefStatus)}</span>}
                  </div>
                </div>
                <div style={{ flex: 1, minWidth: '260px' }}>
                  {p.candidates.map(c => {
                    const busy = busyKey === `${p.archiveId}:${c.id}`
                    return (
                      <div key={c.id} style={candidate} data-testid={`candidate-${c.id}`}>
                        <div style={{ flex: 1 }}>
                          <div style={sideLabel}>{PROPOSALS_TEXT.openingInvoice}</div>
                          {c.found ? (
                            <>
                              <div><strong style={{ fontWeight: 500 }}>{c.invoiceNumber || PROPOSALS_TEXT.noNumber}</strong> · {date(c.invoiceDate)}</div>
                              <div style={muted}>{c.partnerName || '—'}</div>
                              <div>{amount(c.amount, c.currency)}</div>
                            </>
                          ) : (
                            <div style={muted}>{PROPOSALS_TEXT.missing}</div>
                          )}
                        </div>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                          {c.found && (
                            <button onClick={() => decide(p, c, true)} disabled={busyKey !== null}
                              style={{ ...linkBtn, opacity: busyKey !== null ? 0.5 : 1 }}>
                              {busy ? '…' : PROPOSALS_TEXT.link}
                            </button>
                          )}
                          <button onClick={() => decide(p, c, false)} disabled={busyKey !== null}
                            style={{ ...rejectBtn, opacity: busyKey !== null ? 0.5 : 1 }}>
                            {PROPOSALS_TEXT.notSame}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </>
        )}
    </div>
  )
}

const muted: React.CSSProperties = { color: 'var(--text-2)', fontSize: '12px', lineHeight: 1.5 }
const danger: React.CSSProperties = { color: 'var(--red)', fontSize: '12px', lineHeight: 1.5 }
const row: React.CSSProperties = {
  display: 'flex', gap: '14px', flexWrap: 'wrap', padding: '10px 0', borderTop: '1px solid var(--ink-a06)', fontSize: '12px',
}
const side: React.CSSProperties = { flex: '0 0 260px', minWidth: '220px' }
const sideLabel: React.CSSProperties = {
  fontSize: '10px', fontWeight: 500, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: '2px',
}
const candidate: React.CSSProperties = {
  display: 'flex', gap: '10px', alignItems: 'center', padding: '6px 10px', marginBottom: '6px',
  background: 'var(--ink-a03)', border: '1px solid var(--ink-a06)', borderRadius: '8px',
}
const linkBtn: React.CSSProperties = {
  fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '5px 12px', border: 'none', borderRadius: '7px',
  background: 'var(--green)', color: 'var(--on-accent)', cursor: 'pointer', whiteSpace: 'nowrap',
}
const rejectBtn: React.CSSProperties = {
  ...linkBtn, background: 'transparent', color: 'var(--red)', border: '1px solid var(--red-a40)',
}
