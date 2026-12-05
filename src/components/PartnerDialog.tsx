import React, { useState, useEffect, useRef } from 'react'
import { supabase } from '../supabase'
import { DIALOG } from './dialogTheme'
import { fetchAllPages } from '../utils/fetchAllPages'
import { DOCUMENT_CURRENCIES } from '../services/bookAmounts'
import { formatAccount } from '../services/bankCodes'
import { sameAccountNumber, isDedicated, becomesPrimary } from '../services/partnerAccountChoice'
import { functionErrorMessage, accountsToMarkDedicated } from '../services/registerAccounts'

const DEDICATED_LABEL = 'Namenski'
const DEDICATED_EXPLANATION = 'Namenski račun (ne podleže blokadi) ne nudi se za plaćanje i ne može biti glavni.'

interface Props {
  partner?: any
  initialName?: string
  initialAccountNumber?: string
  /** Opened from a statement line: a new partner is looked up in the NBS
   *  register by `initialAccountNumber` at once, and the form filled. */
  lookupByAccount?: boolean
  /** From a bill that named the supplier by its PIB and registration number,
   *  so a supplier created from the SEF inbox arrives identified rather than
   *  as a name somebody has to look up. */
  initialTaxId?: string
  initialRegistrationNumber?: string
  /** Sa SEF fakture, koja navodi ulicu i grad druge strane. */
  initialAddress?: string
  initialCity?: string
  onClose: () => void
  onSaved: (partner: any) => void
  onDelete?: (id: string, name: string) => void
}

// NBS Merge Dialog — shown when NBS lookup returns data for existing partner
interface NbsMergeProps {
  existingPartner: any
  existingAccounts: any[]
  nbsResult: any
  onConfirm: (fieldsToUpdate: Record<string, boolean>, accountsToAdd: string[]) => void
  onCancel: () => void
}

function NbsMergeDialog({ existingPartner, existingAccounts, nbsResult, onConfirm, onCancel }: NbsMergeProps) {
  const fields: { key: string; label: string; existing: string; nbs: string }[] = [
    { key: 'name', label: 'Naziv', existing: existingPartner.name || '—', nbs: nbsResult.name || '—' },
    { key: 'tax_id', label: 'PIB', existing: existingPartner.tax_id || '—', nbs: nbsResult.pib || '—' },
    { key: 'registration_number', label: 'Matični broj', existing: existingPartner.registration_number || '—', nbs: nbsResult.mb || '—' },
    { key: 'address', label: 'Adresa', existing: existingPartner.address || '—', nbs: nbsResult.address || '—' },
    { key: 'city', label: 'Grad', existing: existingPartner.city || '—', nbs: nbsResult.city || '—' },
  ].filter(f => f.nbs !== '—' && f.nbs !== f.existing)

  const newAccounts = (nbsResult.accounts || []).filter((a: any) =>
    !existingAccounts.some(ea => ea.account_number === a.account)
  )

  const [selectedFields, setSelectedFields] = useState<Record<string, boolean>>(
    Object.fromEntries(fields.map(f => [f.key, true]))
  )
  const [selectedAccounts, setSelectedAccounts] = useState<Record<string, boolean>>(
    Object.fromEntries(newAccounts.map((a: any) => [a.account, true]))
  )

  const toggleField = (key: string) => setSelectedFields(p => ({ ...p, [key]: !p[key] }))
  const toggleAccount = (acc: string) => setSelectedAccounts(p => ({ ...p, [acc]: !p[acc] }))

  const handleConfirm = () => {
    const accountsToAdd = newAccounts.filter((a: any) => selectedAccounts[a.account]).map((a: any) => a.account)
    onConfirm(selectedFields, accountsToAdd)
  }

  const hasChanges = fields.length > 0 || newAccounts.length > 0

  return (
    <div style={{ position: 'fixed', inset: 0, background: DIALOG.overlay, backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}>
      <div style={{ background: 'var(--surface)', borderRadius: '14px', width: '600px', maxWidth: '94vw', maxHeight: '80vh', display: 'flex', flexDirection: 'column', border: '1px solid var(--ink-a12)', overflow: 'hidden' }}>
        <div style={{ background: 'var(--page-bg)', padding: '1rem 1.5rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div style={{ color: 'var(--text-1)', fontSize: '15px', fontWeight: '500' }}>🔄 NBS podaci — pregled izmena</div>
            <div style={{ color: 'var(--ink-a40)', fontSize: '12px', marginTop: '2px' }}>Izaberite šta ažurirate</div>
          </div>
          <button style={{ background: 'none', border: 'none', color: 'var(--ink-a40)', fontSize: '22px', cursor: 'pointer' }} onClick={onCancel}>×</button>
        </div>

        <div style={{ padding: '1.25rem 1.5rem', overflowY: 'auto', flex: 1 }}>
          {!hasChanges ? (
            <div style={{ padding: '20px', textAlign: 'center', color: 'var(--mint)', fontSize: '13px', background: 'var(--green-a07)', borderRadius: '8px' }}>
              ✓ Podaci iz NBS se slažu sa postojećim — nema šta da se ažurira
            </div>
          ) : (
            <>
              {fields.length > 0 && (
                <div style={{ marginBottom: '20px' }}>
                  <div style={{ fontSize: '11px', fontWeight: '500', color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '10px', paddingBottom: '6px', borderBottom: '1px solid var(--border)' }}>
                    Podaci i adresa
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {fields.map(f => (
                      <div key={f.key} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', borderRadius: '8px', background: selectedFields[f.key] ? 'var(--green-a07)' : 'var(--ink-a03)', border: `1px solid ${selectedFields[f.key] ? 'var(--green-a25)' : 'var(--ink-a07)'}`, cursor: 'pointer' }}
                        onClick={() => toggleField(f.key)}>
                        <div style={{ width: '18px', height: '18px', borderRadius: '4px', border: `2px solid ${selectedFields[f.key] ? 'var(--green)' : 'var(--ink-line-a20)'}`, background: selectedFields[f.key] ? 'var(--green)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          {selectedFields[f.key] && <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M2 5l2.5 2.5L8 3" style={{ stroke: 'var(--on-accent)' }} strokeWidth="1.5" strokeLinecap="round"/></svg>}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-3)', width: '110px', flexShrink: 0 }}>{f.label}</div>
                        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: '8px', alignItems: 'center' }}>
                          <div style={{ fontSize: '12px', color: 'var(--text-2)', textDecoration: 'line-through', opacity: 0.7 }}>{f.existing}</div>
                          <div style={{ fontSize: '14px', color: 'var(--text-3)' }}>→</div>
                          <div style={{ fontSize: '12px', color: 'var(--green)', fontWeight: '500' }}>{f.nbs}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                  {fields.length > 1 && (
                    <button style={{ marginTop: '8px', background: 'none', border: 'none', color: 'var(--text-2)', fontSize: '11px', cursor: 'pointer', padding: '4px 0' }}
                      onClick={() => setSelectedFields(Object.fromEntries(fields.map(f => [f.key, !Object.values(selectedFields).every(Boolean)])))}>
                      {Object.values(selectedFields).every(Boolean) ? 'Poništi izbor' : 'Izaberi sve'}
                    </button>
                  )}
                </div>
              )}

              {newAccounts.length > 0 && (
                <div>
                  <div style={{ fontSize: '11px', fontWeight: '500', color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '10px', paddingBottom: '6px', borderBottom: '1px solid var(--border)' }}>
                    Novi računi iz NBS ({newAccounts.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {newAccounts.map((acc: any) => (
                      <div key={acc.account} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', borderRadius: '8px', background: selectedAccounts[acc.account] ? 'var(--green-a07)' : 'var(--ink-a03)', border: `1px solid ${selectedAccounts[acc.account] ? 'var(--green-a25)' : 'var(--ink-a07)'}`, cursor: 'pointer' }}
                        onClick={() => toggleAccount(acc.account)}>
                        <div style={{ width: '18px', height: '18px', borderRadius: '4px', border: `2px solid ${selectedAccounts[acc.account] ? 'var(--green)' : 'var(--ink-line-a20)'}`, background: selectedAccounts[acc.account] ? 'var(--green)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                          {selectedAccounts[acc.account] && <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M2 5l2.5 2.5L8 3" style={{ stroke: 'var(--on-accent)' }} strokeWidth="1.5" strokeLinecap="round"/></svg>}
                        </div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-1)', fontFamily: 'monospace' }}>
                            {acc.account}
                            {acc.dedicated === true && <span title={DEDICATED_EXPLANATION} style={{ marginLeft: '8px', fontSize: '10px', fontFamily: 'inherit', padding: '1px 7px', borderRadius: '20px', background: 'var(--ink-a08)', color: 'var(--text-2)' }}>namenski</span>}
                          </div>
                          {acc.bankName && <div style={{ fontSize: '11px', color: 'var(--text-2)', marginTop: '2px' }}>{acc.bankName}</div>}
                        </div>
                        <div style={{ fontSize: '10px', padding: '2px 8px', borderRadius: '20px', background: 'var(--green-bg)', color: 'var(--green)' }}>Novi</div>
                      </div>
                    ))}
                  </div>
                  {existingAccounts.length > 0 && (
                    <div style={{ marginTop: '8px', fontSize: '11px', color: 'var(--text-3)' }}>
                      Već uneti računi se ne prikazuju: {existingAccounts.length}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div style={{ padding: '1rem 1.5rem', borderTop: '1px solid var(--border)', display: 'flex', gap: '8px', justifyContent: 'flex-end', background: 'var(--surface-2)' }}>
          <button style={ds.btnGhost} onClick={onCancel}>Otkaži</button>
          {hasChanges && (
            <button style={ds.btnPrimary} onClick={handleConfirm}>
              ✓ Primeni odabrane izmene
            </button>
          )}
          {!hasChanges && (
            <button style={ds.btnPrimary} onClick={onCancel}>Zatvori</button>
          )}
        </div>
      </div>
    </div>
  )
}

export default function PartnerDialog({ partner, initialName = '', initialAccountNumber = '', lookupByAccount = false, initialTaxId = '', initialRegistrationNumber = '', initialAddress = '', initialCity = '', onClose, onSaved, onDelete }: Props) {
  const [saving, setSaving] = useState(false)
  const [success, setSuccess] = useState(false)
  const [activeTab, setActiveTab] = useState<'info' | 'accounts'>('info')
  const [saveError, setSaveError] = useState('')
  const [accountError, setAccountError] = useState('')

  const [name, setName] = useState(partner?.name || initialName)
  const [type, setType] = useState(partner?.type || 'vendor')
  const [taxId, setTaxId] = useState(partner?.tax_id || initialTaxId)
  const [registrationNumber, setRegistrationNumber] = useState(partner?.registration_number || initialRegistrationNumber)
  const [address, setAddress] = useState(partner?.address || initialAddress)
  const [city, setCity] = useState(partner?.city || initialCity)
  const [country, setCountry] = useState(partner?.country || '')
  const [contactName, setContactName] = useState(partner?.contact_name || '')
  const [contactEmail, setContactEmail] = useState(partner?.contact_email || '')
  const [contactPhone, setContactPhone] = useState(partner?.contact_phone || '')
  const [note, setNote] = useState(partner?.note || '')
  const [isActive, setIsActive] = useState(partner?.is_active !== false)
  const [isIndividual, setIsIndividual] = useState(partner?.is_individual === true)

  // NBS lookup
  const [nbsPib, setNbsPib] = useState('')
  const [nbsLoading, setNbsLoading] = useState(false)
  const [nbsResult, setNbsResult] = useState<any>(null)
  const [nbsError, setNbsError] = useState('')
  /** Račun sa reda izvoda koga registar nema: obaveštenje, ne greška. */
  const [nbsInfo, setNbsInfo] = useState('')
  /** Račun po kome je registar pretražen kad je dijalog otvoren sa reda izvoda. */
  const [accountLookup, setAccountLookup] = useState('')
  const [showNbsMerge, setShowNbsMerge] = useState(false)

  // Duplicate detection
  const [duplicateWarning, setDuplicateWarning] = useState<{ partner: any; field: string } | null>(null)
  /** Čitanje radi duplikata nije uspelo, pa je sačuvano bez provere. */
  const [duplicateCheckFailed, setDuplicateCheckFailed] = useState(false)

  // Bank accounts
  const [accounts, setAccounts] = useState<any[]>([])
  const [loadingAccounts, setLoadingAccounts] = useState(false)
  const [newAccNum, setNewAccNum] = useState(initialAccountNumber)
  const [newBankName, setNewBankName] = useState('')
  const [newCurrency, setNewCurrency] = useState('RSD')
  const [newModel, setNewModel] = useState('')
  const [addingAccount, setAddingAccount] = useState(false)

  const [savedPartnerId, setSavedPartnerId] = useState(partner?.id || '')

  const fetchAccounts = async (pid?: string) => {
    const id = pid || savedPartnerId || partner?.id
    if (!id) return
    setLoadingAccounts(true)
    const { data } = await supabase.from('partner_accounts').select('*').eq('partner_id', id).order('is_primary', { ascending: false })
    if (data) setAccounts(data)
    setLoadingAccounts(false)
  }

  useEffect(() => {
    if (partner?.id || savedPartnerId) fetchAccounts()
  }, [partner?.id, savedPartnerId]) // eslint-disable-line

  // ── Jedan PIB, jedan partner ─────────────────────────────────────────────
  //
  // Dva partnera na jednom PIB-u dele dokumente dobavljača: predračun kod
  // jednog, račun kod drugog, i račun ne može da iskoristi predračun koji
  // plaća. Zato se nov partner, ili PIB (ili matični broj) promenjen ovde,
  // odbija kad ga drugi partner već ima.
  //
  // Poredi se po CIFRAMA, kao što SEF prepoznavanje poredi: `RS100000001`,
  // `100 000 001` i `100000001` su jedan PIB. Čita se obrascem sa `%` između
  // cifara (`%1%0%0…%1%`), koji pogađa svaki zapis istog broja šta god stoji
  // oko ili između cifara, a ovde se presuđuje po tačnim ciframa. Obrazac je
  // uzak (vrednost mora da sadrži sve cifre redom), i čita se svaka strana,
  // po id-u, pa pravi duplikat ne može da ispadne iz prozora. Podatak ostavljen
  // kakav je bio se ne proverava: knjige već imaju parove, a odbijanje svake
  // izmene bilo koje polovine ne bi rasturilo nijedan.
  //
  // Čitanje koje ne uspe ne zaustavlja čuvanje (kao i ranije), ali se kaže na
  // potvrdi, da se „sačuvano“ ne čita kao „provereno“.
  const checkDuplicate = async (pib: string, mb: string): Promise<{ partner: any; field: string } | null> => {
    const digits = (v: unknown) => String(v ?? '').replace(/\D/g, '')
    const checks: { field: string; column: 'tax_id' | 'registration_number'; value: string }[] = []
    if (digits(pib) && digits(pib) !== digits(partner?.tax_id)) checks.push({ field: 'PIB', column: 'tax_id', value: digits(pib) })
    if (digits(mb) && digits(mb) !== digits(partner?.registration_number)) checks.push({ field: 'matični broj', column: 'registration_number', value: digits(mb) })

    for (const c of checks) {
      let rows: any[]
      try {
        rows = await fetchAllPages<any>((from, to) => supabase.from('partners').select('id,name,tax_id,registration_number')
          .like(c.column, `%${c.value.split('').join('%')}%`)
          .neq('id', partner?.id || '00000000-0000-0000-0000-000000000000')
          .order('id').range(from, to))
      } catch {
        setDuplicateCheckFailed(true)
        continue
      }
      const hit = rows.find((p: any) => digits(p[c.column]) === c.value)
      if (hit) return { partner: hit, field: c.field }
    }
    return null
  }

  // The register calls an account dedicated: the card follows. Only ever adds
  // the mark (accountsToMarkDedicated), and says so when the database refuses.
  const markDedicatedFromRegister = async (fromRegister: any) => {
    const pid = savedPartnerId || partner?.id
    if (!pid || !Array.isArray(fromRegister)) return
    const ids = accountsToMarkDedicated(accounts, fromRegister)
    if (ids.length === 0) return
    for (const id of ids) {
      const { error } = await supabase.from('partner_accounts').update({ is_dedicated: true }).eq('id', id)
      if (error) { setAccountError(error.message); return }
    }
    await fetchAccounts(pid)
  }

  const runLookup = async (body: { mb: string } | { account: string }) => {
    setNbsLoading(true); setNbsError(''); setNbsInfo(''); setNbsResult(null)
    try {
      const { data, error } = await supabase.functions.invoke('lookup-pib', { body })
      if (error) {
        setNbsError(`Greška NBS: ${await functionErrorMessage(error)}`)
      } else if ('account' in body && data?.success === false && data?.notFound) {
        setNbsInfo(`Račun ${body.account} nije u registru NBS (na primer, račun fizičkog lica). Podatke unesite ručno ili pretražite registar po matičnom broju.`)
      } else if (data?.success && data?.name) {
        setNbsResult(data)
        // If editing existing partner — show merge dialog instead of auto-applying
        if (partner?.id || savedPartnerId) {
          await markDedicatedFromRegister(data.accounts)
          setShowNbsMerge(true)
        } else {
          // New partner — auto-apply all fields
          if (data.name) setName(data.name)
          if (data.pib) setTaxId(data.pib)
          if (data.mb) setRegistrationNumber(data.mb)
          if (data.address) setAddress(data.address)
          if (data.city) setCity(data.city)
          if (!country) setCountry('Srbija')
        }
      } else {
        setNbsError(data?.error || 'U registru NBS nema firme sa tim brojem.')
      }
    } catch (e: any) { setNbsError(`Greška: ${e.message}`) }
    setNbsLoading(false)
  }

  const lookupNBS = async () => {
    const mb = nbsPib.trim().replace(/\D/g, '')
    if (!mb || mb.length < 8) return
    await runLookup({ mb })
  }

  // ── Pretraga po računu sa reda izvoda ─────────────────────────────────────
  //
  // Otvoren sa reda izvoda (lookupByAccount), nov partner se odmah traži u
  // registru po broju računa sa tog reda: registar po računu nađe firmu, pa
  // po njenom matičnom broju sve njene račune (lookup-pib). Ništa se ne čuva
  // dok korisnik ne sačuva. Račun koga nema u registru (npr. račun fizičkog
  // lica) nije greška: forma ostaje kako je popunjena.
  const autoLookupStarted = useRef(false)
  useEffect(() => {
    if (!lookupByAccount || partner?.id || autoLookupStarted.current) return
    const account = formatAccount(initialAccountNumber)
    if (!/^\d{3}-\d{13}-\d{2}$/.test(account)) return
    autoLookupStarted.current = true
    setAccountLookup(account)
    runLookup({ account })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const handleNbsMergeConfirm = async (fieldsToUpdate: Record<string, boolean>, accountsToAdd: string[]) => {
    setShowNbsMerge(false)
    const pid = savedPartnerId || partner?.id

    // Apply selected field updates to form state
    const fieldMap: Record<string, () => void> = {
      name: () => setName(nbsResult.name || ''),
      tax_id: () => setTaxId(nbsResult.pib || ''),
      registration_number: () => setRegistrationNumber(nbsResult.mb || ''),
      address: () => setAddress(nbsResult.address || ''),
      city: () => setCity(nbsResult.city || ''),
    }
    Object.entries(fieldsToUpdate).forEach(([key, selected]) => {
      if (selected && fieldMap[key]) fieldMap[key]()
    })

    // Add selected new accounts immediately if we have a partner ID
    if (pid && accountsToAdd.length > 0) {
      let ordinary = accounts.filter(a => !isDedicated(a)).length
      for (const accNum of accountsToAdd) {
        const nbsAcc = nbsResult.accounts?.find((a: any) => a.account === accNum)
        const dedicated = nbsAcc?.dedicated === true
        const isPrimary = becomesPrimary(ordinary, dedicated)
        if (!dedicated) ordinary++
        await supabase.from('partner_accounts').insert({
          partner_id: pid, account_number: accNum,
          bank_name: nbsAcc?.bankName || null, currency: 'RSD',
          is_dedicated: dedicated, is_primary: isPrimary,
        })
      }
      fetchAccounts(pid)
    }
  }

  const applyNbsAccount = async (accNumber: string, bankName?: string, dedicated: boolean = false) => {
    const pid = savedPartnerId || partner?.id
    if (!pid || !accNumber) return
    const exists = accounts.find(a => a.account_number === accNumber)
    if (exists) return
    const isPrimary = becomesPrimary(accounts.filter(a => !isDedicated(a)).length, dedicated)
    await supabase.from('partner_accounts').insert({
      partner_id: pid, account_number: accNumber, currency: 'RSD',
      is_dedicated: dedicated, is_primary: isPrimary, bank_name: bankName || null,
    })
    fetchAccounts(pid)
  }

  const setPrimary = async (accountId: string) => {
    const pid = savedPartnerId || partner?.id
    if (!pid) return
    setAccountError('')
    // The target first: the database refuses a dedicated account, and then the
    // partner's present primary must still be the primary.
    const { error } = await supabase.from('partner_accounts').update({ is_primary: true }).eq('id', accountId)
    if (error) { setAccountError(error.message); return }
    const { error: clearError } = await supabase.from('partner_accounts').update({ is_primary: false }).eq('partner_id', pid).neq('id', accountId)
    if (clearError) setAccountError(clearError.message)
    fetchAccounts(pid)
  }

  const toggleDedicated = async (acc: any) => {
    const pid = savedPartnerId || partner?.id
    if (!pid) return
    setAccountError('')
    const { error } = await supabase.from('partner_accounts').update({ is_dedicated: !isDedicated(acc) }).eq('id', acc.id)
    if (error) setAccountError(error.message)
    fetchAccounts(pid)
  }

  const deleteAccount = async (accountId: string) => {
    if (!window.confirm('Obrisati ovaj tekući račun?')) return
    await supabase.from('partner_accounts').delete().eq('id', accountId)
    fetchAccounts()
  }

  const addAccount = async () => {
    const pid = savedPartnerId || partner?.id
    if (!newAccNum.trim() || !pid) return
    setAddingAccount(true)
    const isPrimary = becomesPrimary(accounts.filter(a => !isDedicated(a)).length, false)
    const { data: newAcc, error } = await supabase.from('partner_accounts').insert({
      partner_id: pid, account_number: newAccNum.trim(),
      bank_name: newBankName.trim() || null, currency: newCurrency,
      model: newModel.trim() || null, is_dedicated: false, is_primary: isPrimary,
    }).select().single()
    if (newAcc) {
      setNewAccNum(''); setNewBankName(''); setNewModel(''); setNewCurrency('RSD')
      fetchAccounts(pid)
    }
    if (error) console.error('addAccount error:', error)
    setAddingAccount(false)
  }

  const handleSave = async () => {
    if (!name.trim()) return
    setSaving(true)
    setSaveError('')

    // Duplicate check
    setDuplicateCheckFailed(false)
    const dup = await checkDuplicate(taxId, registrationNumber)
    if (dup) {
      setDuplicateWarning(dup)
      setSaving(false)
      return
    }

    const payload = {
      name: name.trim(), type,
      tax_id: taxId || null, registration_number: registrationNumber || null,
      address: address || null, city: city || null, country: country || null,
      contact_name: contactName || null, contact_email: contactEmail || null,
      contact_phone: contactPhone || null, note: note || null, is_active: isActive,
      is_individual: isIndividual,
    }
    if (partner?.id) {
      const { error } = await supabase.from('partners').update(payload).eq('id', partner.id)
      if (error) { setSaveError(`Greška: ${error.message}`); setSaving(false); return }
      setSuccess(true)
      setTimeout(() => { setSuccess(false); onSaved({ ...partner, ...payload }) }, 1200)
    } else {
      const { data: newP, error } = await supabase.from('partners').insert(payload).select().single()
      if (error) { setSaveError(`Greška: ${error.message}`); setSaving(false); return }
      setSavedPartnerId(newP.id)

      // Save all accounts: initialAccountNumber + NBS accounts
      const accountsToSave: { account_number: string; bank_name: string | null; is_dedicated: boolean; is_primary: boolean }[] = []
      const ordinarySaved = () => accountsToSave.filter(a => !a.is_dedicated).length

      if (initialAccountNumber.trim()) {
        // The same account in the register is written 3-13-2 and names its
        // bank: saved in that form, still the primary, and not twice.
        const inRegister = (nbsResult?.accounts || []).find((acc: { account: string }) => sameAccountNumber(acc.account, initialAccountNumber))
        const initialDedicated = inRegister?.dedicated === true
        accountsToSave.push(inRegister
          ? { account_number: inRegister.account, bank_name: inRegister.bankName || null, is_dedicated: initialDedicated, is_primary: becomesPrimary(0, initialDedicated) }
          : { account_number: initialAccountNumber.trim(), bank_name: null, is_dedicated: false, is_primary: true })
      }

      if (nbsResult?.accounts?.length > 0) {
        nbsResult.accounts.forEach((acc: { account: string; bankName?: string; dedicated?: boolean }) => {
          const alreadyAdded = accountsToSave.some(a => sameAccountNumber(a.account_number, acc.account))
          if (!alreadyAdded) {
            const dedicated = acc.dedicated === true
            accountsToSave.push({
              account_number: acc.account,
              bank_name: acc.bankName || null,
              is_dedicated: dedicated,
              is_primary: becomesPrimary(ordinarySaved(), dedicated), // the first ordinary one only
            })
          }
        })
      }

      if (accountsToSave.length > 0) {
        for (const acc of accountsToSave) {
          await supabase.from('partner_accounts').insert({
            partner_id: newP.id,
            account_number: acc.account_number,
            bank_name: acc.bank_name,
            currency: 'RSD',
            is_dedicated: acc.is_dedicated,
            is_primary: acc.is_primary,
          })
        }
        fetchAccounts(newP.id)
        setNewAccNum('')
      }

      setSuccess(true)
      setTimeout(() => { setSuccess(false); onSaved(newP) }, 1200)
    }
    setSaving(false)
  }

  if (success) return (
    <div style={ds.overlay}>
      <div style={{ ...ds.dialog, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '12px', minHeight: '180px' }}>
        <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'var(--green-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ stroke: 'var(--entity-constel)' }} strokeWidth="2"><path d="M5 13l4 4L19 7" /></svg>
        </div>
        <div style={{ fontFamily: 'Georgia,serif', fontSize: '18px', color: 'var(--text-1)' }}>
          {partner ? 'Partner je izmenjen.' : 'Partner je dodat.'}
        </div>
        {initialAccountNumber && !partner && (
          <div style={{ fontSize: '12px', color: 'var(--mint)' }}>✓ Račun {initialAccountNumber} je automatski dodat</div>
        )}
        {duplicateCheckFailed && (
          <div role="alert" style={{ fontSize: '12px', color: 'var(--amber)' }}>Sačuvano bez provere da li drugi partner ima isti PIB ili matični broj: provera nije mogla da se pročita.</div>
        )}
      </div>
    </div>
  )

  const currentPartnerId = savedPartnerId || partner?.id

  return (
    <div style={ds.overlay}>
      <div style={ds.dialog}>
        <div style={ds.header}>
          <div style={ds.headerTitle}>{partner ? 'Izmena partnera' : 'Novi partner'}</div>
          <button style={ds.closeBtn} onClick={onClose}>×</button>
        </div>

        {currentPartnerId && (
          <div style={ds.tabBar}>
            <button style={{ ...ds.tab, ...(activeTab === 'info' ? ds.tabActive : {}) }} onClick={() => setActiveTab('info')}>📋 Osnovni podaci</button>
            <button style={{ ...ds.tab, ...(activeTab === 'accounts' ? ds.tabActive : {}) }} onClick={() => setActiveTab('accounts')}>
              🏦 Tekući računi
              {accounts.length > 0 && <span style={ds.tabBadge}>{accounts.length}</span>}
            </button>
          </div>
        )}

        <div style={ds.body}>
          {activeTab === 'info' && (
            <>
              {/* Duplicate warning */}
              {duplicateWarning && (
                <div style={{ marginBottom: '16px', padding: '12px 16px', background: 'var(--red-a10)', border: '1px solid var(--red-a30)', borderRadius: '10px' }}>
                  <div style={{ fontSize: '13px', fontWeight: '500', color: 'var(--red)', marginBottom: '6px' }}>
                    ⚠️ Već postoji partner sa istim podatkom: {duplicateWarning.field}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-1)' }}>
                    <strong>{duplicateWarning.partner.name}</strong>
                    {duplicateWarning.partner.tax_id && <span style={{ color: 'var(--text-2)', marginLeft: '8px' }}>PIB: {duplicateWarning.partner.tax_id}</span>}
                    {duplicateWarning.partner.registration_number && <span style={{ color: 'var(--text-2)', marginLeft: '8px' }}>MB: {duplicateWarning.partner.registration_number}</span>}
                  </div>
                  <div role="alert" style={{ fontSize: '12px', color: 'var(--text-1)', marginTop: '6px' }}>
                    Ništa nije sačuvano: ovaj {duplicateWarning.field} već ima partner {duplicateWarning.partner.name}. Koristite tog partnera ili ispravite broj.
                  </div>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                    {/* Bilo je „Zanemari i nastavi“, što je samo sakrivalo ovo:
                        sledeće čuvanje je pitalo ponovo i ponovo bilo odbijeno. */}
                    <button style={{ ...ds.btnGhost, fontSize: '12px', padding: '5px 12px' }} onClick={() => setDuplicateWarning(null)}>
                      Nazad na formu
                    </button>
                    <button style={{ ...ds.btnPrimary, fontSize: '12px', padding: '5px 12px' }} onClick={() => { setDuplicateWarning(null); onClose() }}>
                      Otvori postojećeg
                    </button>
                  </div>
                </div>
              )}

              <div style={ds.section}>
                <div style={ds.sectionTitle}>🏛 Pretraga NBS — pretražite registar po matičnom broju</div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    style={{ ...ds.input, flex: 1, fontFamily: 'monospace', letterSpacing: '0.1em', fontSize: '15px' }}
                    value={nbsPib}
                    onChange={e => { setNbsPib(e.target.value.replace(/\D/g, '').slice(0, 8)); setNbsResult(null); setNbsError(''); setNbsInfo('') }}
                    onKeyDown={e => { if (e.key === 'Enter') lookupNBS() }}
                    placeholder="Matični broj (8 cifara)…"
                    maxLength={8}
                  />
                  <button
                    style={{
                      fontFamily: 'system-ui,sans-serif', fontSize: '13px', fontWeight: '600',
                      padding: '8px 20px', borderRadius: '8px', border: 'none', minWidth: '130px',
                      cursor: nbsPib.length >= 8 && !nbsLoading ? 'pointer' : 'not-allowed',
                      background: nbsPib.length >= 8 && !nbsLoading ? 'var(--green)' : 'var(--ink-a06)',
                      color: nbsPib.length >= 8 && !nbsLoading ? 'var(--on-accent)' : 'var(--text-2)',
                    }}
                    onClick={lookupNBS} disabled={nbsPib.length < 8 || nbsLoading}>
                    {nbsLoading ? '⏳ Pretraga…' : '🔍 Pretraži NBS'}
                  </button>
                </div>
                <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-2)' }}>
                  Unesite matični broj i pritisnite Enter — podaci o firmi se popunjavaju automatski
                </div>

                {accountLookup && nbsLoading && (
                  <div role="status" style={{ marginTop: '10px', fontSize: '12px', color: 'var(--text-2)' }}>
                    ⏳ Registar NBS se pretražuje po računu {accountLookup}…
                  </div>
                )}

                {nbsInfo && (
                  <div role="status" style={{ marginTop: '10px', padding: '10px 14px', background: 'var(--ink-a04)', border: '1px solid var(--ink-a10)', borderRadius: '8px', fontSize: '12px', color: 'var(--text-2)' }}>
                    {nbsInfo}
                  </div>
                )}

                {nbsError && (
                  <div style={{ marginTop: '10px', padding: '10px 14px', background: 'var(--red-a10)', border: '1px solid var(--red-a25)', borderRadius: '8px', fontSize: '12px', color: 'var(--red)' }}>
                    ⚠️ {nbsError}
                  </div>
                )}

                {nbsResult && !showNbsMerge && (
                  <div style={{ marginTop: '10px', padding: '14px', background: 'var(--green-a07)', border: '1px solid var(--green-a20)', borderRadius: '10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                      <span style={{ fontSize: '18px' }}>✅</span>
                      <div style={{ fontSize: '14px', fontWeight: '600', color: 'var(--green)' }}>{nbsResult.name}</div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', fontSize: '12px', color: 'var(--text-2)', marginBottom: '8px' }}>
                      {nbsResult.pib && <span>PIB: <strong style={{ color: 'var(--text-1)', fontFamily: 'monospace' }}>{nbsResult.pib}</strong></span>}
                      {nbsResult.mb && <span>MB: <strong style={{ color: 'var(--text-1)', fontFamily: 'monospace' }}>{nbsResult.mb}</strong></span>}
                      {nbsResult.address && <span>Adresa: <strong style={{ color: 'var(--text-1)' }}>{nbsResult.address}</strong></span>}
                      {nbsResult.city && <span>Grad: <strong style={{ color: 'var(--text-1)' }}>{nbsResult.city}</strong></span>}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--mint)' }}>✓ Polja u formi su automatski popunjena</div>

                    {currentPartnerId && (
                      <button style={{ ...ds.accountBtn, marginTop: '10px', color: 'var(--green)', borderColor: 'var(--green-a30)' }}
                        onClick={() => setShowNbsMerge(true)}>
                        🔄 Otvori pregled izmena
                      </button>
                    )}

                    {nbsResult.accounts?.length > 0 && !currentPartnerId && (
                      <div style={{ marginTop: '12px', borderTop: '1px solid var(--green-a15)', paddingTop: '10px' }}>
                        <div style={{ fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px', fontWeight: '500' }}>
                          Računi iz NBS ({nbsResult.accounts.length}) — dodaju se pri čuvanju
                        </div>
                        {nbsResult.accounts.map((acc: { account: string; bankName: string; dedicated?: boolean }) => (
                          <div key={acc.account} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0' }}>
                            <span style={{ fontFamily: 'monospace', fontSize: '12px', color: 'var(--text-1)' }}>{acc.account}</span>
                            {acc.bankName && <span style={{ fontSize: '11px', color: 'var(--text-2)' }}>{acc.bankName}</span>}
                            {acc.dedicated === true && <span title={DEDICATED_EXPLANATION} style={{ fontSize: '10px', color: 'var(--text-2)' }}>namenski</span>}
                          </div>
                        ))}
                      </div>
                    )}

                    {nbsResult.accounts?.length > 0 && currentPartnerId && (
                      <div style={{ marginTop: '12px', borderTop: '1px solid var(--green-a15)', paddingTop: '10px' }}>
                        <div style={{ fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px', fontWeight: '500' }}>
                          Računi iz NBS ({nbsResult.accounts.length})
                        </div>
                        {nbsResult.accounts.map((acc: { account: string; bankName: string; dedicated?: boolean }) => {
                          const exists = accounts.find(a => a.account_number === acc.account)
                          return (
                            <div key={acc.account} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 0' }}>
                              <div>
                                <span style={{ fontFamily: 'monospace', fontSize: '12px', color: 'var(--text-1)' }}>{acc.account}</span>
                                {acc.bankName && <span style={{ fontSize: '11px', color: 'var(--text-2)', marginLeft: '8px' }}>{acc.bankName}</span>}
                              </div>
                              {exists
                                ? <span style={{ fontSize: '10px', color: 'var(--mint)' }}>✓ već dodat</span>
                                : <button style={{ ...ds.accountBtn, color: 'var(--green)', borderColor: 'var(--green-a30)' }} onClick={() => applyNbsAccount(acc.account, acc.bankName, acc.dedicated === true)}>+ Dodaj</button>
                              }
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div style={ds.section}>
                <div style={ds.sectionTitle}>Osnovni podaci</div>
                <div style={ds.row2}>
                  <div style={ds.field}>
                    <label style={ds.lbl}>Naziv <span style={{ color: 'var(--red-strong)' }}>*</span></label>
                    <input style={ds.input} value={name} onChange={e => setName(e.target.value)} placeholder="Naziv partnera…" />
                  </div>
                  <div style={ds.field}>
                    <label style={ds.lbl}>Tip <span style={{ color: 'var(--red-strong)' }}>*</span></label>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      {[{ id: 'vendor', label: '📤 Dobavljač' }, { id: 'customer', label: '📥 Kupac' }, { id: 'both', label: '🔄 Oba' }, { id: 'company', label: '🏢 Firma' }].map(t => (
                        <div key={t.id} style={{ ...ds.typeChip, ...(type === t.id ? ds.typeChipActive : {}) }} onClick={() => setType(t.id)}>{t.label}</div>
                      ))}
                    </div>
                  </div>
                </div>
                <div style={ds.row2}>
                  <div style={ds.field}>
                    <label style={ds.lbl}>PIB</label>
                    <input style={{ ...ds.input, fontFamily: 'monospace' }} value={taxId} onChange={e => setTaxId(e.target.value)} placeholder="npr. 102937492" />
                  </div>
                  <div style={ds.field}>
                    <label style={ds.lbl}>Matični broj</label>
                    <input style={{ ...ds.input, fontFamily: 'monospace' }} value={registrationNumber} onChange={e => setRegistrationNumber(e.target.value)} placeholder="npr. 12345678" />
                  </div>
                </div>
                <div style={ds.row2}>
                  <div style={ds.field}>
                    <label style={ds.lbl}>Adresa</label>
                    <input style={ds.input} value={address} onChange={e => setAddress(e.target.value)} placeholder="Ulica i broj…" />
                  </div>
                  <div style={ds.field}>
                    <label style={ds.lbl}>Grad</label>
                    <input style={ds.input} value={city} onChange={e => setCity(e.target.value)} placeholder="Grad…" />
                  </div>
                </div>
                <div style={ds.field}>
                  <label style={ds.lbl}>Država</label>
                  <input style={ds.input} value={country} onChange={e => setCountry(e.target.value)} placeholder="npr. Srbija" />
                </div>
              </div>

              <div style={ds.section}>
                <div style={ds.sectionTitle}>Kontakt</div>
                <div style={ds.row3}>
                  <div style={ds.field}><label style={ds.lbl}>Kontakt osoba</label><input style={ds.input} value={contactName} onChange={e => setContactName(e.target.value)} placeholder="Ime i prezime…" /></div>
                  <div style={ds.field}><label style={ds.lbl}>Email</label><input style={ds.input} type="email" value={contactEmail} onChange={e => setContactEmail(e.target.value)} placeholder="email@example.com" /></div>
                  <div style={ds.field}><label style={ds.lbl}>Telefon</label><input style={ds.input} value={contactPhone} onChange={e => setContactPhone(e.target.value)} placeholder="+381..." /></div>
                </div>
              </div>

              <div style={ds.section}>
                <div style={ds.sectionTitle}>Napomena i status</div>
                <div style={ds.field}>
                  <label style={ds.lbl}>Napomena</label>
                  <textarea style={ds.textarea} value={note} onChange={e => setNote(e.target.value)} placeholder="Dodatne napomene…" />
                </div>
                <div style={{ ...ds.toggleRow, marginTop: '10px' }}>
                  <span style={{ fontSize: '13px', color: 'var(--text-1)' }}>Aktivan partner</span>
                  <label style={ds.toggle}>
                    <input type="checkbox" checked={isActive} onChange={e => setIsActive(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                    <span style={{ ...ds.toggleSlider, background: isActive ? 'var(--entity-constel)' : 'var(--neutral-200)' }} />
                  </label>
                </div>
                <div style={{ ...ds.toggleRow, marginTop: '8px' }}>
                  <div>
                    <span style={{ fontSize: '13px', color: 'var(--text-1)' }}>👤 Fizičko lice</span>
                    <div style={{ fontSize: '11px', color: 'var(--text-2)', marginTop: '2px' }}>Označava zaposlene i fizička lica — prikazuju se u uvozu zarada</div>
                  </div>
                  <label style={ds.toggle}>
                    <input type="checkbox" checked={isIndividual} onChange={e => setIsIndividual(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                    <span style={{ ...ds.toggleSlider, background: isIndividual ? 'var(--violet)' : 'var(--neutral-200)' }} />
                  </label>
                </div>
              </div>

              {initialAccountNumber && !currentPartnerId && (
                <div style={{ padding: '10px 14px', background: 'var(--green-a07)', border: '1px solid var(--green-a20)', borderRadius: '8px', fontSize: '12px', color: 'var(--mint)' }}>
                  ✓ Račun <strong style={{ fontFamily: 'monospace' }}>{initialAccountNumber}</strong> biće dodat pri čuvanju
                </div>
              )}

              {saveError && (
                <div style={{ padding: '10px 14px', background: 'var(--red-a10)', border: '1px solid var(--red-a30)', borderRadius: '8px', fontSize: '12px', color: 'var(--red)', marginTop: '10px' }}>
                  ⚠️ {saveError}
                </div>
              )}

              {accountError && (
                <div style={{ padding: '10px 14px', background: 'var(--red-a10)', border: '1px solid var(--red-a30)', borderRadius: '8px', fontSize: '12px', color: 'var(--red)', marginTop: '10px' }}>
                  ⚠️ {accountError}
                </div>
              )}
            </>
          )}

          {activeTab === 'accounts' && (
            <div style={ds.section}>
              <div style={ds.sectionTitle}>Tekući računi</div>
              {accountError && (
                <div style={{ padding: '10px 14px', background: 'var(--red-a10)', border: '1px solid var(--red-a30)', borderRadius: '8px', fontSize: '12px', color: 'var(--red)', marginBottom: '10px' }}>
                  ⚠️ {accountError}
                </div>
              )}
              {loadingAccounts ? (
                <div style={{ padding: '20px', textAlign: 'center' as const, color: 'var(--text-2)', fontSize: '13px' }}>Učitavanje…</div>
              ) : accounts.length === 0 ? (
                <div style={{ padding: '20px', textAlign: 'center' as const, color: 'var(--text-3)', fontSize: '13px', background: 'var(--ink-a04)', borderRadius: '8px', marginBottom: '16px' }}>Još nema tekućih računa.</div>
              ) : (
                <div style={{ marginBottom: '16px', display: 'flex', flexDirection: 'column' as const, gap: '8px' }}>
                  {accounts.map(acc => (
                    <div key={acc.id} style={{ ...ds.accountRow, ...(acc.is_primary ? ds.accountRowPrimary : {}) }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-1)', fontFamily: 'monospace' }}>{acc.account_number}</span>
                          {isDedicated(acc) && <span title={DEDICATED_EXPLANATION} style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: 'var(--ink-a08)', color: 'var(--text-1)' }}>{DEDICATED_LABEL}</span>}
                          {acc.is_primary && <span style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: 'var(--green-bg)', color: 'var(--green)' }}>★ Glavni</span>}
                          <span style={{ fontSize: '10px', padding: '1px 7px', borderRadius: '20px', background: 'var(--ink-a06)', color: 'var(--text-2)' }}>{acc.currency || 'RSD'}</span>
                        </div>
                        {acc.bank_name && <div style={{ fontSize: '11px', color: 'var(--text-2)', marginTop: '2px' }}>{acc.bank_name}</div>}
                      </div>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        {!acc.is_primary && !isDedicated(acc) && <button style={ds.accountBtn} onClick={() => setPrimary(acc.id)}>★ Postavi kao glavni</button>}
                        <button style={ds.accountBtn} onClick={() => toggleDedicated(acc)}>{isDedicated(acc) ? 'Nije namenski' : 'Označi kao namenski'}</button>
                        <button style={{ ...ds.accountBtn, color: 'var(--red)', borderColor: 'var(--red-pale)' }} onClick={() => deleteAccount(acc.id)}>Obriši</button>
                      </div>
                    </div>
                  ))}
                  {accounts.some(a => isDedicated(a)) && <div style={{ fontSize: '11px', color: 'var(--text-2)' }}>{DEDICATED_EXPLANATION}</div>}
                </div>
              )}
              <div style={{ background: 'var(--ink-a04)', borderRadius: '10px', padding: '14px', border: '0.5px solid var(--ink-a10)' }}>
                <div style={{ fontSize: '11px', fontWeight: '500', color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.07em', marginBottom: '10px' }}>Novi račun</div>
                <div style={ds.row2}>
                  <div style={ds.field}><label style={ds.lbl}>Broj računa *</label><input style={ds.input} value={newAccNum} onChange={e => setNewAccNum(e.target.value)} placeholder="npr. 265-1234567-89" /></div>
                  <div style={ds.field}><label style={ds.lbl}>Banka</label><input style={ds.input} value={newBankName} onChange={e => setNewBankName(e.target.value)} placeholder="npr. Raiffeisen" /></div>
                </div>
                <div style={ds.row2}>
                  <div style={ds.field}><label style={ds.lbl}>Valuta</label>
                    <select style={ds.select} value={newCurrency} onChange={e => setNewCurrency(e.target.value)}>
                      {DOCUMENT_CURRENCIES.map(c => <option key={c}>{c}</option>)}
                    </select>
                  </div>
                  <div style={ds.field}><label style={ds.lbl}>Model</label><input style={ds.input} value={newModel} onChange={e => setNewModel(e.target.value)} placeholder="npr. 97" /></div>
                </div>
                <button style={{ ...ds.btnPrimary, opacity: !newAccNum.trim() || addingAccount || !currentPartnerId ? 0.6 : 1 }}
                  onClick={addAccount} disabled={!newAccNum.trim() || addingAccount || !currentPartnerId}>
                  {addingAccount ? 'Dodavanje…' : '+ Dodaj račun'}
                </button>
              </div>
            </div>
          )}
        </div>

        <div style={ds.footer}>
          <div style={{ display: 'flex', gap: '8px', flex: 1 }}>
            <button style={ds.btnGhost} onClick={onClose}>Otkaži</button>
            {partner?.id && onDelete && (
              <button style={ds.btnDelete} onClick={() => onDelete(partner.id, partner.name)}>🗑 Obriši</button>
            )}
          </div>
          {activeTab === 'info' && (
            // Not while the register is being read: a save then would keep the
            // partner without the accounts the answer is about to bring.
            <button style={{ ...ds.btnPrimary, ...(nbsLoading ? { opacity: 0.5, cursor: 'not-allowed' } : {}) }} onClick={handleSave} disabled={saving || nbsLoading || !name.trim()}>
              {saving ? 'Čuvanje…' : partner ? 'Sačuvaj izmene' : 'Sačuvaj partnera'}
            </button>
          )}
        </div>
      </div>

      {/* NBS Merge Dialog */}
      {showNbsMerge && nbsResult && (
        <NbsMergeDialog
          existingPartner={{ name, tax_id: taxId, registration_number: registrationNumber, address, city }}
          existingAccounts={accounts}
          nbsResult={nbsResult}
          onConfirm={handleNbsMergeConfirm}
          onCancel={() => setShowNbsMerge(false)}
        />
      )}
    </div>
  )
}

const ds: Record<string, React.CSSProperties> = {
  overlay: { position: 'fixed', inset: 0, colorScheme: 'var(--color-scheme)', background: DIALOG.overlay, backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 },
  dialog: { background: 'var(--surface)', borderRadius: '16px', width: '720px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', border: '1px solid var(--ink-a10)' },
  header: { background: 'var(--page-bg)', padding: '1rem 1.5rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  headerTitle: { color: 'var(--text-1)', fontSize: '15px', fontWeight: '500' },
  closeBtn: { background: 'none', border: 'none', color: 'var(--ink-a50)', fontSize: '22px', cursor: 'pointer', padding: '0 4px', lineHeight: 1 },
  tabBar: { display: 'flex', borderBottom: '1px solid var(--border)', background: 'var(--surface-2)' },
  tab: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '10px 20px', border: 'none', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer', borderBottom: '2px solid transparent', display: 'flex', alignItems: 'center', gap: '6px' },
  tabActive: { color: 'var(--green)', borderBottom: '2px solid var(--green)', fontWeight: '500' },
  tabBadge: { fontSize: '10px', background: 'var(--green)', color: 'var(--on-accent)', borderRadius: '20px', padding: '1px 6px', fontWeight: '500' },
  body: { padding: '1.5rem', overflowY: 'auto', flex: 1 },
  footer: { padding: '1rem 1.5rem', borderTop: '1px solid var(--border)', display: 'flex', justifyContent: 'flex-end', gap: '8px', background: 'var(--surface-2)' },
  section: { marginBottom: '1.5rem' },
  sectionTitle: { fontSize: '11px', fontWeight: '500', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '10px', paddingBottom: '6px', borderBottom: '1px solid var(--border)' },
  row2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' },
  row3: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', marginBottom: '12px' },
  field: { display: 'flex', flexDirection: 'column' as const, gap: '4px' },
  lbl: { fontSize: '11px', fontWeight: '500', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.07em' },
  input: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none' },
  select: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none' },
  textarea: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none', resize: 'vertical' as const, minHeight: '60px' },
  typeChip: { flex: 1, padding: '8px 6px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--ink-a04)', fontSize: '12px', cursor: 'pointer', textAlign: 'center' as const, color: 'var(--text-2)' },
  typeChipActive: { border: '2px solid var(--green)', background: 'var(--green-bg)', color: 'var(--green)', fontWeight: '500' },
  toggleRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', background: 'var(--ink-a04)', borderRadius: '8px', border: '1px solid var(--border)' },
  toggle: { position: 'relative' as const, width: '36px', height: '20px', cursor: 'pointer', flexShrink: 0 },
  toggleSlider: { position: 'absolute' as const, inset: 0, borderRadius: '10px', transition: 'background 0.2s', display: 'block' },
  accountRow: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', border: '1px solid var(--border)', borderRadius: '8px', background: 'var(--surface-2)' },
  accountRowPrimary: { border: '1.5px solid var(--green)', background: 'var(--green-a06)' },
  accountBtn: { fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 10px', border: '1px solid var(--ink-a10)', borderRadius: '6px', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer', whiteSpace: 'nowrap' as const },
  btnGhost: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 16px', borderRadius: '8px', border: '1px solid var(--ink-a10)', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer' },
  btnDelete: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 16px', borderRadius: '8px', border: '1px solid var(--red-a30)', background: 'var(--red-a08)', color: 'var(--red)', cursor: 'pointer' },
  btnPrimary: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 18px', borderRadius: '8px', border: 'none', background: 'var(--green)', color: 'var(--on-accent)', cursor: 'pointer', fontWeight: '500' },
}