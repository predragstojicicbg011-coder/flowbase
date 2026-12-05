import React, { useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '../supabase'
import { settingsStyles as s } from '../pages/Settings'
import { SkeletonRows } from './motion'
import { runWrite } from '../services/writeOrder'
import { loadBooksStart } from '../services/sef/archiveClient'
import { formatAccount } from '../services/bankCodes'
import { DOCUMENT_CURRENCIES } from '../services/bookAmounts'
import { countOf } from '../utils/plural'
import { fmtNum } from '../utils/formatters'
import { CompanyAccount, loadCompanyAccounts } from '../services/companyAccounts'
import {
  parseOpeningInput, openingText, openingLine, saveOpeningBalance, loadOpeningChanges,
  openingChangeText, accountInUseText, accountCheckFailedText, OpeningChange, OPENING_INVALID_TEXT,
} from '../services/accountOpening'

// ── 🏦 Tekući računi (Settings → Profili firmi) ─────────────────────────────
//
// The company's own accounts: the bank, the number, the currency, the primary
// one, and — for the balances on the Cash Flow page — the bank of the
// statement import each account belongs to and its opening balance at the end
// of the day before the books start. Everybody who sees the company sees all
// of it; the administrator (`canEdit`) changes it. The opening balance is
// written by `set_account_opening_balance` alone, asked first, since it moves
// every balance of the account; who changed it last is shown beside it.

interface Props { companyId: string; canEdit: boolean }

/** The two Postgres codes a foreign key answers a delete with (restrict / no action). */
const FK_REFUSAL = new Set(['23001', '23503'])

const currencyColor = (cur: string) => {
  if (cur === 'RSD') return { bg: 'var(--chip-amber-bg)', color: 'var(--chip-amber-fg)' }
  if (cur === 'USD') return { bg: 'var(--chip-blue-bg)', color: 'var(--chip-blue-fg)' }
  if (cur === 'EUR') return { bg: 'var(--green-bg)', color: 'var(--green)' }
  return { bg: 'var(--chip-pink-bg)', color: 'var(--chip-pink-fg)' }
}

async function reportWrite(label: string, q: any): Promise<boolean> {
  const { ok, message } = await runWrite(label, q)
  if (!ok) window.alert(message)
  return ok
}

// Settings imports this panel and this panel imports Settings' styles, so
// nothing of `s` may be read at module scope: under some import orders it is
// not defined yet. `smallBtn` is built at render.
const smallBtn = (): React.CSSProperties => ({ ...s.iconBtn, fontSize: '11px', padding: '3px 8px', border: '0.5px solid var(--ink-a10)', borderRadius: '6px', color: 'var(--text-1)', opacity: 1 })
const noteText: React.CSSProperties = { fontSize: '11px', color: 'var(--ink-a40)', marginTop: '4px' }
const warnText: React.CSSProperties = { fontSize: '11px', color: 'var(--amber)', marginTop: '4px' }
const errorText: React.CSSProperties = { fontSize: '11px', color: 'var(--red)', marginTop: '4px' }

export default function CompanyAccountsPanel({ companyId, canEdit }: Props) {
  const [accounts, setAccounts] = useState<CompanyAccount[]>([])
  const [banks, setBanks] = useState<{ id: string; name: string }[]>([])
  const [booksStart, setBooksStart] = useState<string | null>(null)
  const [changes, setChanges] = useState<Record<string, OpeningChange>>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  /** The last reading of the accounts (or their opening changes) that failed; '' once one succeeds. */
  const [accountsError, setAccountsError] = useState('')
  /** Each reading of the accounts takes a number; only the latest one is shown. */
  const readSeq = useRef(0)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [editError, setEditError] = useState('')
  const [savingOpening, setSavingOpening] = useState(false)

  const [newBankName, setNewBankName] = useState('')
  const [newAccountNum, setNewAccountNum] = useState('')
  const [newCurrency, setNewCurrency] = useState('RSD')
  const [newSwift, setNewSwift] = useState('')
  const [newIban, setNewIban] = useState('')
  const [newIsPrimary, setNewIsPrimary] = useState(false)
  const [newBankId, setNewBankId] = useState('')

  /**
   * The accounts, and — for the administrator — the last change of each
   * opening balance. A reading that fails keeps the rows already on screen and
   * says why; a reading overtaken by a later one (another company chosen, a
   * second write) is dropped, so a slow answer never shows the wrong rows.
   */
  const reloadAccounts = useCallback(async () => {
    const mine = ++readSeq.current
    const stale = () => readSeq.current !== mine
    let rows: CompanyAccount[]
    try { rows = await loadCompanyAccounts(supabase, companyId) } catch (e: any) {
      if (!stale()) setAccountsError(e.message)
      return
    }
    let latest: Record<string, OpeningChange> | null = {}
    let error = ''
    if (canEdit) {
      try { latest = await loadOpeningChanges(supabase, rows.map(a => a.id)) } catch (e: any) { latest = null; error = e.message }
    }
    if (stale()) return
    setAccounts(rows)
    if (latest) setChanges(latest)
    setAccountsError(error)
  }, [companyId, canEdit])

  useEffect(() => {
    let live = true
    const load = async () => {
      setLoading(true); setLoadError(''); setAccountsError(''); setEditingId(null)
      setAccounts([]); setChanges({})
      const [, bankRes, startRes] = await Promise.all([
        reloadAccounts(),
        supabase.from('banks').select('id,name').eq('company_id', companyId).order('name'),
        loadBooksStart(supabase as any).then(v => ({ v, e: '' }), (e: any) => ({ v: null, e: e.message as string })),
      ])
      if (!live) return
      const errors: string[] = []
      if (bankRes.error) errors.push(`Banke nisu učitane: ${bankRes.error.message}`)
      setBanks(bankRes.data || [])
      if (startRes.e) errors.push(startRes.e)
      setBooksStart(startRes.v)
      setLoadError(errors.join(' '))
      setLoading(false)
    }
    load()
    // A reading still under way belongs to the company being left.
    const seq = readSeq
    return () => { live = false; seq.current++ }
  }, [companyId, reloadAccounts])

  const linkBank = async (a: CompanyAccount, bankId: string) => {
    if (!canEdit) return
    if (!(await reportWrite('Povezivanje računa sa bankom', supabase.from('company_bank_accounts').update({ bank_id: bankId || null }).eq('id', a.id)))) return
    await reloadAccounts()
  }

  const addBankAccount = async () => {
    if (!newBankName.trim() || !newAccountNum.trim() || !canEdit) return
    const payload = { company_id: companyId, bank_name: newBankName.trim(), account_number: newAccountNum.trim(), currency: newCurrency, is_primary: newIsPrimary, swift: newSwift || null, iban: newIban || null, bank_id: newBankId || null }
    if (newIsPrimary && !(await reportWrite('Dodavanje tekućeg računa', supabase.from('company_bank_accounts').update({ is_primary: false }).eq('company_id', companyId).eq('currency', newCurrency)))) return
    if (!(await reportWrite('Dodavanje tekućeg računa', supabase.from('company_bank_accounts').insert(payload)))) return
    await reloadAccounts()
    setNewBankName(''); setNewAccountNum(''); setNewCurrency('RSD'); setNewSwift(''); setNewIban(''); setNewIsPrimary(false); setNewBankId('')
  }

  const deleteBankAccount = async (a: CompanyAccount) => {
    if (!canEdit) return
    // The foreign key of statement_lines is the guard; this asks first so the
    // refusal comes as a sentence before the question, not after it. An
    // account whose lines could not be counted is not deleted at all.
    const { count, error: countError } = await supabase.from('statement_lines').select('id', { count: 'exact', head: true }).eq('company_account_id', a.id)
    if (countError) { window.alert(accountCheckFailedText(a.account_number)); return }
    if (count && count > 0) { window.alert(accountInUseText(a.account_number)); return }
    if (!window.confirm('Obrisati ovaj tekući račun?')) return
    // runWrite says the failure; the code is kept on the way to tell the
    // foreign key's refusal from any other.
    let code = ''
    const del = supabase.from('company_bank_accounts').delete().eq('id', a.id)
      .then((r: any) => { code = String(r?.error?.code ?? ''); return r })
    const { ok, message } = await runWrite('Brisanje tekućeg računa', del)
    if (!ok) { window.alert(FK_REFUSAL.has(code) ? accountInUseText(a.account_number) : message); return }
    setAccounts(prev => prev.filter(x => x.id !== a.id))
  }

  const setPrimaryAccount = async (id: string, currency: string) => {
    if (!canEdit) return
    if (!(await reportWrite('Postavljanje glavnog računa', supabase.from('company_bank_accounts').update({ is_primary: false }).eq('company_id', companyId).eq('currency', currency)))) return
    if (!(await reportWrite('Postavljanje glavnog računa', supabase.from('company_bank_accounts').update({ is_primary: true }).eq('id', id)))) return
    await reloadAccounts()
  }

  const startEditing = (a: CompanyAccount) => {
    setEditingId(a.id); setEditError('')
    setDraft(a.opening_balance_set ? fmtNum(a.opening_balance) : '')
  }

  const writeOpening = async (a: CompanyAccount, amount: number | null) => {
    setSavingOpening(true)
    const res = await saveOpeningBalance(supabase, a.id, amount)
    setSavingOpening(false)
    if (!res.ok) { setEditError(res.message || ''); return }
    setEditingId(null); setEditError('')
    await reloadAccounts()
  }

  const clearOpening = async (a: CompanyAccount) => {
    if (!window.confirm(`Obrisati početno stanje računa ${formatAccount(a.account_number)}? Stanje tog računa se ne računa dok se ponovo ne unese.`)) return
    await writeOpening(a, null)
  }

  const saveOpening = async (a: CompanyAccount) => {
    const v = parseOpeningInput(draft)
    if (v === 'invalid') { setEditError(OPENING_INVALID_TEXT); return }
    if (v === null) {
      if (a.opening_balance_set) await clearOpening(a)
      else { setEditingId(null); setEditError('') }
      return
    }
    const after = { opening_balance: v, opening_balance_set: true }
    // The setter keeps cents; the same figure again is not a change.
    if (a.opening_balance_set && Math.round(v * 100) === Math.round(a.opening_balance * 100)) { setEditingId(null); setEditError(''); return }
    if (!window.confirm(`Početno stanje pomera sva stanja računa ${formatAccount(a.account_number)}. Promeniti sa ${openingText(a)} na ${openingText(after)}?`)) return
    await writeOpening(a, v)
  }

  const bankOptions = (
    <>
      <option value="">— nije povezan —</option>
      {banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
    </>
  )

  return (
    <div style={s.colPanel}>
      <div style={s.colHeader}>
        <div style={s.colTitle}>🏦 Tekući računi</div>
        <span style={s.colCount}>{countOf(accounts.length, 'račun', 'računa', 'računa')}</span>
      </div>
      {(loadError || accountsError) && <div style={{ ...errorText, padding: '10px 16px 0' }}>{[loadError, accountsError].filter(Boolean).join(' ')}</div>}
      {loading
        ? <div style={{ padding: '16px' }}><SkeletonRows rows={3} height={14} gap={12} widths={[80, 60, 70]} /></div>
        : accounts.length === 0
          ? <div style={{ padding: '20px', textAlign: 'center' as const, color: 'var(--text-3)', fontSize: '13px' }}>Još nema tekućih računa. Dodajte prvi ispod.</div>
          : (
            <div style={{ padding: '8px 16px' }}>
              {accounts.map(bank => {
                const cc = currencyColor(bank.currency)
                const editing = editingId === bank.id
                const change = changes[bank.id]
                return (
                  <div key={bank.id} role="group" aria-label={bank.account_number}
                    style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', padding: '10px 0', borderBottom: '0.5px solid var(--ink-a05)' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '3px' }}>
                        <span style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-1)' }}>{bank.bank_name}</span>
                        <span style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: cc.bg, color: cc.color }}>{bank.currency}</span>
                        {bank.is_primary && <span style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: 'var(--green-bg)', color: 'var(--green)' }}>★ Glavni</span>}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--text-2)', fontFamily: 'monospace' }}>{bank.account_number}</div>
                      {(bank.swift || bank.iban) && <div style={{ fontSize: '11px', color: 'var(--text-3)', marginTop: '2px' }}>{bank.swift && `SWIFT: ${bank.swift}`}{bank.swift && bank.iban && ' · '}{bank.iban && `IBAN: ${bank.iban}`}</div>}

                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
                        <span style={s.formLabel}>Banka iz uvoza</span>
                        <select style={{ ...s.formInput, padding: '4px 8px', fontSize: '12px' }} value={bank.bank_id ?? ''} disabled={!canEdit}
                          onChange={e => linkBank(bank, e.target.value)}>
                          {bankOptions}
                        </select>
                      </label>
                      {!bank.bank_id && <div style={warnText}>Nije povezan sa bankom iz uvoza — izvodi ne mogu da se vežu za ovaj račun.</div>}

                      <div style={{ fontSize: '12px', color: 'var(--text-1)', marginTop: '8px' }}>{openingLine(booksStart, bank)}</div>
                      {canEdit && change && <div style={noteText}>{openingChangeText(change)}</div>}
                      {canEdit && !editing && (
                        <button style={{ ...smallBtn(), marginTop: '6px' }} onClick={() => startEditing(bank)}>
                          {bank.opening_balance_set ? 'Izmeni početno stanje' : 'Unesi početno stanje'}
                        </button>
                      )}
                      {canEdit && editing && (
                        <div style={{ marginTop: '6px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' as const }}>
                            <input aria-label="Početno stanje" style={{ ...s.formInput, padding: '4px 8px', fontSize: '12px', width: '160px' }}
                              value={draft} onChange={e => { setDraft(e.target.value); setEditError('') }} placeholder="npr. 125000,50"
                              onKeyDown={e => { if (e.key === 'Enter') saveOpening(bank) }} autoFocus />
                            <span style={{ fontSize: '12px', color: 'var(--text-2)' }}>{bank.currency}</span>
                            <button style={{ ...s.saveBtn, padding: '4px 10px' }} disabled={savingOpening} onClick={() => saveOpening(bank)}>Sačuvaj</button>
                            <button style={smallBtn()} disabled={savingOpening} onClick={() => { setEditingId(null); setEditError('') }}>Otkaži</button>
                            {bank.opening_balance_set && <button style={s.deleteBtn} disabled={savingOpening} onClick={() => clearOpening(bank)}>Obriši početno stanje</button>}
                          </div>
                          {editError && <div style={errorText}>{editError}</div>}
                        </div>
                      )}
                    </div>
                    {canEdit && (
                      <div style={{ display: 'flex', gap: '6px' }}>
                        {!bank.is_primary && <button style={{ ...s.iconBtn, fontSize: '11px', padding: '3px 8px', border: '0.5px solid var(--ink-a10)', borderRadius: '6px' }} onClick={() => setPrimaryAccount(bank.id, bank.currency)}>Postavi kao glavni</button>}
                        <button style={s.iconBtn} onClick={() => deleteBankAccount(bank)}>Obriši</button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )
      }
      {canEdit && (
        <div role="group" aria-label="Dodaj tekući račun" style={{ padding: '14px 16px', borderTop: '0.5px solid var(--border)', background: 'var(--surface-2)' }}>
          <div style={{ fontSize: '11px', fontWeight: '500', color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '10px' }}>Dodaj tekući račun</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 80px', gap: '8px', marginBottom: '8px' }}>
            <label style={s.formField}><span style={s.formLabel}>Naziv banke</span><input style={s.formInput} value={newBankName} onChange={e => setNewBankName(e.target.value)} placeholder="npr. Raiffeisen Bank" /></label>
            <label style={s.formField}><span style={s.formLabel}>Broj računa</span><input style={s.formInput} value={newAccountNum} onChange={e => setNewAccountNum(e.target.value)} placeholder="npr. 265-1234567890-12" /></label>
            <label style={s.formField}><span style={s.formLabel}>Valuta</span><select style={s.formInput} value={newCurrency} onChange={e => setNewCurrency(e.target.value)}>{DOCUMENT_CURRENCIES.map(c => <option key={c}>{c}</option>)}</select></label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: '8px', alignItems: 'flex-end' }}>
            <label style={s.formField}><span style={s.formLabel}>Banka iz uvoza</span><select style={s.formInput} value={newBankId} onChange={e => setNewBankId(e.target.value)}>{bankOptions}</select></label>
            <label style={s.formField}><span style={s.formLabel}>SWIFT (opciono)</span><input style={s.formInput} value={newSwift} onChange={e => setNewSwift(e.target.value)} placeholder="npr. RZBSRSBG" /></label>
            <label style={s.formField}><span style={s.formLabel}>IBAN (opciono)</span><input style={s.formInput} value={newIban} onChange={e => setNewIban(e.target.value)} placeholder="npr. RS35265…" /></label>
            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '6px' }}>
              <label style={{ ...s.formLabel, display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}><input type="checkbox" checked={newIsPrimary} onChange={e => setNewIsPrimary(e.target.checked)} />Glavni</label>
              <button style={s.addBtn} onClick={addBankAccount}>+ Dodaj račun</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
