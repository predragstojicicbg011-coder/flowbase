import React, { useMemo, useState } from 'react'
import { DIALOG } from './dialogTheme'
import { fmtDate, fmtAmount } from './sefFormat'
import { srDate } from '../services/currencyService'
import {
  rankInstalments, differenceSentence, differs as differsFrom, MATCH_LABEL, PRINCIPAL_NOTE,
  hasWholeAmount, WHOLE_UNKNOWN,
  type InstalmentCandidate, type InvoiceFacts, type DayRates, type PaidState, type LinkBasis,
} from '../services/sef/creditInterestLink'

// Which credit instalment a bank's interest invoice is for. Opened from a
// waiting row of the SEF inbox; linking creates no invoice and changes nothing
// in P&L, because the interest is booked when the instalment is paid. An
// invoice that bills the whole instalment (principal + interest) is linked the
// same way; the basis under the list says which of the two it covers.

/** Shown at first; the rest one click away. */
const FIRST = 8

const PAID_LABEL: Record<PaidState, string> = { paid: 'Plaćena', partial: 'Delimično', unpaid: 'Neplaćena' }

const BASIS_LABEL: Record<LinkBasis, string> = { interest: 'samo kamatu', instalment: 'glavnicu + kamatu' }

interface Props {
  rowId: string
  invoice: InvoiceFacts
  candidates: InstalmentCandidate[]
  /** The instalment the remembered PIB proposes, if any. */
  proposed: string | null
  /** The NBS rates of the invoice's day, when some instalment is in another currency. */
  rates: DayRates | null
  /** Why those rates are not there, when they could not be read. */
  rateProblem: string | null
  busy: boolean
  onCancel: () => void
  onLink: (installmentId: string, basis: LinkBasis) => void
}

export default function SefCreditLinkChooser({
  rowId, invoice, candidates, proposed, rates, rateProblem, busy, onCancel, onLink,
}: Props) {
  const [includeClosed, setIncludeClosed] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const ranked = useMemo(
    () => rankInstalments(invoice, candidates, { includeClosed, rates }),
    [invoice, candidates, includeClosed, rates])
  // The proposal from the PIB, else an instalment that matches the amount;
  // otherwise nothing is chosen for him, because a nearest guess is still a
  // guess. Only this one row is marked Predlog. Recomputed while he has not
  // chosen, because a rate that arrives later can make a match.
  const auto = useMemo(() => {
    const first = rankInstalments(invoice, candidates, { rates })
    return proposed ?? (first[0]?.matches ? first[0].installmentId : null)
  }, [invoice, candidates, rates, proposed])
  const [picked, setPicked] = useState<string | null>(null)
  const chosen = picked ?? auto
  // Linking an instalment whose interest is not the amount is asked twice,
  // the second time with the difference said.
  // Kept with the row AND the basis it was asked for (`row|basis`), like the
  // basis below: a change of either, by any path, withdraws the question.
  const [confirmingRow, setConfirmingRow] = useState<string | null>(null)
  // What the invoice covers. Preselected from the chosen row's match (the
  // interest when it matches neither). His own pick is kept WITH the row it
  // was made for, so it lapses whenever the chosen row changes, by any path:
  // his click, or a rate that arrives and moves the proposal to another row.
  const [basisPick, setBasisPick] = useState<{ row: string; basis: LinkBasis } | null>(null)
  const choose = (id: string) => { setPicked(id); setConfirmingRow(null) }

  const shown = showAll ? ranked : ranked.slice(0, FIRST)
  const chosenRow = ranked.find(r => r.installmentId === chosen) ?? null
  if (chosenRow && !shown.includes(chosenRow)) shown.push(chosenRow)
  // The whole instalment is a basis only when its amount is known.
  const wholeKnown = !!chosenRow && hasWholeAmount(chosenRow)
  const own = basisPick && basisPick.row === chosen ? basisPick.basis : null
  const wanted: LinkBasis = own ?? chosenRow?.matchedBasis ?? 'interest'
  const basis: LinkBasis = wanted === 'instalment' && !wholeKnown ? 'interest' : wanted
  const confirming = !!chosen && confirmingRow === `${chosen}|${basis}`
  const chooseBasis = (b: LinkBasis) => {
    if (!chosen || (b === 'instalment' && !wholeKnown)) return
    setBasisPick({ row: chosen, basis: b }); setConfirmingRow(null)
  }
  const amount = invoice.amount === null || invoice.amount === undefined ? null : Number(invoice.amount)
  const sentence = chosenRow && amount !== null
    ? differenceSentence({ amount, currency: invoice.currency }, chosenRow, invoice.rateDate, basis) : ''
  const differs = !!chosenRow && differsFrom(amount, chosenRow, basis)
  const question = !chosenRow ? '' : amount === null
    ? `Faktura ne navodi iznos koji bi se uporedio sa ${basis === 'instalment' ? 'glavnicom + kamatom' : 'kamatom'} rate. Ipak povezati?`
    : chosenRow.rateMissing
      ? `Iznosi ne mogu da se uporede: ${sentence}. Ipak povezati?`
      : `Iznosi se razlikuju: ${sentence}. Ipak povezati?`
  const press = () => {
    if (!chosenRow) return
    if (differs && !confirming) { setConfirmingRow(`${chosenRow.installmentId}|${basis}`); return }
    onLink(chosenRow.installmentId, basis)
  }
  const missingRate = ranked.some(r => r.rateMissing)

  return (
    <div style={s.panel}>
      <div style={s.title}>Za koju ratu kredita je ova kamata?</div>
      <div style={s.hint}>
        Povezivanje ne pravi fakturu i ne menja P&amp;L: kamata se knjiži kada se rata plati. SEF se ne dira.
      </div>
      {missingRate && (
        <div role="status" style={s.rate}>
          {`Kurs NBS${invoice.rateDate ? ` za ${srDate(invoice.rateDate)}` : ''} nije dostupan, pa su rate u drugoj valuti poređane samo po datumu.`}
          {rateProblem ? ` ${rateProblem}` : ''}
        </div>
      )}

      {ranked.length === 0 && <div style={s.none}>Nema rate kredita ove firme za povezivanje.</div>}
      {shown.length > 0 && (
        <div role="radiogroup" aria-label="Rate kredita" style={s.list}>
          {shown.map(r => (
            <label key={r.installmentId} data-option={r.installmentId}
              style={{ ...s.option, borderColor: chosen === r.installmentId ? DIALOG.accent : DIALOG.border }}>
              <input type="radio" name={`instalment-${rowId}`} checked={chosen === r.installmentId}
                onChange={() => choose(r.installmentId)} />
              <span style={s.credit}>{r.creditName}</span>
              <span style={s.dim}>{r.bank || '—'}</span>
              <span style={s.dim}>#{r.installmentNo}</span>
              <span style={s.dim}>{fmtDate(r.dueDate)}</span>
              <span style={s.money}>{fmtAmount(r.interestAmount, r.currency)}</span>
              <span style={{ ...s.dim, color: r.paidState === 'paid' ? DIALOG.accent : DIALOG.dim }}>{PAID_LABEL[r.paidState]}</span>
              <span style={s.marks}>
                {r.installmentId === auto && <span style={s.badge}>Predlog</span>}
                {r.matchedBasis && <span data-match={r.matchedBasis} style={s.mark}>{MATCH_LABEL[r.matchedBasis]}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
      {!showAll && ranked.length > FIRST && (
        <button style={s.linkBtn} onClick={() => setShowAll(true)}>Prikaži sve ({ranked.length})</button>
      )}

      {chosenRow && (
        <div role="radiogroup" aria-label="Faktura pokriva" style={s.basis}>
          <span style={s.basisLabel}>Faktura pokriva:</span>
          {(['interest', 'instalment'] as LinkBasis[]).map(b => {
            const off = b === 'instalment' && !wholeKnown
            return (
              <label key={b} data-basis={b} style={{ ...s.basisOption, ...(off ? s.basisOff : null) }}>
                <input type="radio" name={`basis-${rowId}`} checked={basis === b} disabled={off}
                  onChange={() => chooseBasis(b)} />
                {BASIS_LABEL[b]}
              </label>
            )
          })}
          {!wholeKnown && <span data-whole-unknown style={s.note}>{`Za ovu ratu ${WHOLE_UNKNOWN}.`}</span>}
        </div>
      )}
      {chosenRow && basis === 'instalment' && <div data-principal-note style={s.note}>{PRINCIPAL_NOTE}</div>}

      {chosenRow && amount !== null && !confirming && <div style={s.diff}>{sentence}</div>}
      {confirming && <div role="status" style={s.confirm}>{question}</div>}

      <div style={s.actions}>
        <label style={s.toggle}>
          <input type="checkbox" checked={includeClosed} onChange={e => setIncludeClosed(e.target.checked)} />
          Prikaži i zatvorene kredite
        </label>
        <button style={s.btnGhost} disabled={busy} onClick={onCancel}>Otkaži</button>
        <button style={{ ...(confirming ? s.btnWarn : s.btnPrimary), opacity: !chosenRow || busy ? 0.5 : 1 }}
          disabled={!chosenRow || busy}
          onClick={press}>{confirming ? 'Poveži uz razliku' : 'Poveži sa ovom ratom'}</button>
      </div>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  panel: { marginTop: '10px', paddingTop: '10px', borderTop: '0.5px solid ' + DIALOG.border },
  title: { fontSize: '13px', fontWeight: 500, color: DIALOG.text },
  hint: { fontSize: '11px', color: DIALOG.faint, marginTop: '4px' },
  rate: { fontSize: '12px', color: DIALOG.amber, background: DIALOG.amberFill, borderRadius: '6px', padding: '6px 10px', marginTop: '8px' },
  none: { fontSize: '12px', color: DIALOG.amber, marginTop: '10px' },
  list: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '10px' },
  option: { display: 'grid', gridTemplateColumns: '16px minmax(0, 1.3fr) minmax(0, 1.3fr) 36px 96px 120px 80px 150px', alignItems: 'center', gap: '10px', fontSize: '12px', padding: '7px 10px', border: '1px solid', borderRadius: '8px', background: DIALOG.panel, cursor: 'pointer' },
  credit: { color: DIALOG.text, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dim: { color: DIALOG.dim, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  money: { color: DIALOG.text, whiteSpace: 'nowrap', textAlign: 'right' },
  badge: { fontSize: '10px', fontWeight: 500, padding: '2px 8px', borderRadius: '20px', background: DIALOG.accentFill, color: DIALOG.accent },
  diff: { fontSize: '12px', color: DIALOG.dim, marginTop: '8px' },
  confirm: { fontSize: '12px', color: DIALOG.amber, background: DIALOG.amberFill, borderRadius: '6px', padding: '6px 10px', marginTop: '8px' },
  mark: { fontSize: '10px', color: DIALOG.faint },
  marks: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' },
  basis: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '14px', fontSize: '12px', color: DIALOG.dim, marginTop: '10px' },
  basisLabel: { color: DIALOG.text, fontWeight: 500 },
  basisOption: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' },
  basisOff: { opacity: 0.5, cursor: 'default' },
  note: { fontSize: '11px', color: DIALOG.faint, marginTop: '6px' },
  btnWarn: { background: DIALOG.amberFill, color: DIALOG.amber, border: '1px solid ' + DIALOG.amber, borderRadius: '8px', padding: '7px 14px', fontFamily: 'system-ui,sans-serif', fontSize: '12px', fontWeight: 600, cursor: 'pointer' },
  actions: { display: 'flex', gap: '8px', justifyContent: 'flex-end', alignItems: 'center', marginTop: '10px' },
  toggle: { fontSize: '12px', color: DIALOG.dim, display: 'flex', alignItems: 'center', gap: '6px', marginRight: 'auto' },
  linkBtn: { background: 'none', border: 'none', color: DIALOG.accent, fontFamily: 'system-ui,sans-serif', fontSize: '12px', cursor: 'pointer', padding: 0, textDecoration: 'underline', marginTop: '6px' },
  btnPrimary: { background: DIALOG.accent, color: DIALOG.onAccent, border: 'none', borderRadius: '8px', padding: '7px 14px', fontFamily: 'system-ui,sans-serif', fontSize: '12px', fontWeight: 600, cursor: 'pointer' },
  btnGhost: { background: 'transparent', color: DIALOG.dim, border: '1px solid ' + DIALOG.border, borderRadius: '8px', padding: '7px 14px', fontFamily: 'system-ui,sans-serif', fontSize: '12px', fontWeight: 500, cursor: 'pointer' },
}
