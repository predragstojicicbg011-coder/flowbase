import React from 'react'
import type { CreditOption, CreditInstallment } from './useCreditPayment'
import { DIALOG } from './dialogTheme'
import { fmtMoney, fmtNum } from '../utils/formatters'
import { countOf } from '../utils/plural'

// ── Credit installment selector ─────────────────────────────────────────────
//
// Shown inside the transaction, bank statement and bulk import dialogs when a
// payment is being matched to a credit. It used to carry a `theme` prop with a
// light and a dark variant; now that every dialog is dark there is one variant,
// and the styles come from the shared palette like the rest of the chrome.

const lbl: React.CSSProperties = {
  fontSize: '11px', fontWeight: '500', color: DIALOG.dim,
  textTransform: 'uppercase', letterSpacing: '0.08em',
}

const banner = (color: string, fill: string): React.CSSProperties => ({
  padding: '10px 14px', borderRadius: '8px', fontSize: '12px', marginBottom: '12px',
  background: fill, border: `0.5px solid ${color}`, color,
})

interface Props {
  credits: CreditOption[]
  selectedCreditId: string
  onCreditChange: (id: string) => void
  installments: CreditInstallment[]
  selectedInstallmentIds: string[]
  onToggle: (id: string) => void
  onToggleAll: () => void
  selectedTotal: number
  error?: string
  /**
   * False when the payment pays no instalment and none is to be asked for
   * (Mintflow a486e4a).
   *
   * A principal repayment on a REVOLVING line is the case: a facility has no
   * scheduled principal row, so there is nothing to tick. The credit picker
   * stays — the line still has to be named — and the list goes, along with the
   * "all instalments are already paid" message, which would be a lie here:
   * the instalments are the interest, and they are not what is being paid.
   */
  asksForInstallments?: boolean
}

export default function CreditInstallmentSelector({
  credits, selectedCreditId, onCreditChange,
  installments, selectedInstallmentIds, onToggle, onToggleAll,
  selectedTotal, error, asksForInstallments = true,
}: Props) {
  // Every figure in the selected credit's own currency — EUR for an indexed
  // loan, RSD for a dinar one. Never assumed.
  const currency = credits.find(c => c.id === selectedCreditId)?.currency || 'RSD'

  const select: React.CSSProperties = {
    fontFamily: "'Inter',sans-serif", fontSize: '13px', padding: '8px 10px', width: '100%',
    border: `0.5px solid ${DIALOG.border}`, borderRadius: '8px',
    background: DIALOG.raised, color: DIALOG.text, outline: 'none',
  }

  return (
    <div>
      <div style={banner(DIALOG.blue, DIALOG.blueFill)}>
        {asksForInstallments
          ? 'Izaberite kredit i rate koje se plaćaju. Biće označene kao plaćene u Kreditima.'
          : 'Izaberite liniju kojoj se vraća glavnica. Ceo iznos stavke skida se sa njenog duga u Kreditima.'}
      </div>

      {error && <div style={banner(DIALOG.red, DIALOG.redFill)}>⚠️ {error}</div>}

      <div style={{ marginBottom: '12px' }}>
        <label style={{ ...lbl, display: 'block', marginBottom: '6px' }}>Kredit</label>
        <select style={select} value={selectedCreditId} onChange={e => onCreditChange(e.target.value)}>
          <option value="">Izaberite kredit…</option>
          {credits.map(c => (
            <option key={c.id} value={c.id}>{c.name} — {c.bank} ({c.rate_description}) · {c.currency}</option>
          ))}
        </select>
      </div>

      {asksForInstallments && selectedCreditId && installments.length === 0 && (
        <div style={{
          padding: '16px', textAlign: 'center', fontSize: '13px', borderRadius: '8px',
          color: DIALOG.dim, background: DIALOG.raised, border: `0.5px solid ${DIALOG.border}`,
        }}>
          ✓ Sve rate su već plaćene.
        </div>
      )}

      {asksForInstallments && installments.length > 0 && (
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
            <label style={lbl}>Neplaćene rate</label>
            <button onClick={onToggleAll} style={{
              background: 'none', border: 'none', cursor: 'pointer',
              fontFamily: "'Inter',sans-serif", fontSize: '12px', color: DIALOG.accent,
            }}>
              {selectedInstallmentIds.length === installments.length ? 'Poništi izbor' : 'Izaberi sve'}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {installments.map(inst => {
              const picked = selectedInstallmentIds.includes(inst.id)
              const overdue = new Date(inst.due_date) < new Date()
              return (
                <div key={inst.id} onClick={() => onToggle(inst.id)} style={{
                  display: 'flex', alignItems: 'center', gap: '12px',
                  padding: '10px 14px', cursor: 'pointer', borderRadius: '8px', transition: 'all 0.12s',
                  border: picked ? `1.5px solid ${DIALOG.accent}` : `0.5px solid ${DIALOG.border}`,
                  background: picked ? DIALOG.accentFill : DIALOG.raised,
                }}>
                  <input type="checkbox" checked={picked} onChange={() => {}}
                    style={{ cursor: 'pointer', accentColor: DIALOG.accent, flexShrink: 0 }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '3px' }}>
                      <span style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.text }}>
                        Rata #{inst.installment_no}
                      </span>
                      {overdue && (
                        <span style={{
                          fontSize: '10px', padding: '1px 7px', borderRadius: '20px', fontWeight: '600',
                          background: DIALOG.redFill, color: DIALOG.red,
                        }}>U kašnjenju</span>
                      )}
                    </div>
                    <div style={{ fontSize: '11px', color: DIALOG.dim }}>
                      Dospeće: <strong>{inst.due_date}</strong>
                      <span style={{ marginLeft: '10px', color: DIALOG.blue }}>
                        Glavnica: {fmtNum(inst.principal_amount)}
                      </span>
                      <span style={{ marginLeft: '10px', color: DIALOG.amber }}>
                        Kamata: {fmtNum(inst.interest_amount)}
                      </span>
                    </div>
                  </div>
                  <div style={{
                    fontFamily: "'DM Mono',monospace", fontSize: '13px', fontWeight: '600',
                    color: DIALOG.text, flexShrink: 0, textAlign: 'right',
                  }}>
                    {fmtMoney(inst.total_amount, currency)}
                  </div>
                </div>
              )
            })}
          </div>

          {selectedInstallmentIds.length > 0 && (
            <div style={{
              marginTop: '10px', padding: '10px 14px', borderRadius: '8px',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px',
              background: DIALOG.accentFill, border: `0.5px solid ${DIALOG.accentSoft}`, color: DIALOG.accent,
            }}>
              <span>Izabrano: {countOf(selectedInstallmentIds.length, 'rata', 'rate', 'rata')}</span>
              <span style={{ fontFamily: "'DM Mono',monospace", fontWeight: '700' }}>
                {fmtMoney(selectedTotal, currency)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
