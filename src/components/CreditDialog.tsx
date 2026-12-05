import React, { useState } from 'react'
import { supabase } from '../supabase'
import { runWrite } from '../services/writeOrder'
import { defaultMaturity } from '../services/revolvingCredit'
import { refuseMovement } from '../services/creditMovements'
import { fmtDate } from './RevolvingCredits'
import { fmtMoney } from '../utils/formatters'
import { useCompanies } from '../contexts/CompaniesContext'

// ─── Why this is its own module ──────────────────────────────────────────────
//
// It lived in `src/pages/Credits.tsx` and is still exported from there. It was
// lifted out because a bank statement row and Bulk import open it to make the
// revolving line a row's money belongs to (`fromStatement`), and importing the
// PAGE from a component would drag every import of the page along with it.
// This module reaches only what the form itself writes.

export interface Credit {
  id: string
  company_id: string
  name: string
  bank: string
  principal_amount: number
  currency: string
  interest_rate: number
  rate_type: 'fixed' | 'variable'
  rate_description: string
  disbursement_date: string | null
  first_payment_date: string | null
  last_payment_date: string | null
  monthly_annuity: number
  total_installments: number
  status: 'active' | 'closed' | 'restructured'
  notes: string | null
  /**
   * Which kind of obligation this is.
   *
   *   annuity    amortising: every instalment is part principal, part interest
   *   revolving  interest only, and the principal in one payment at maturity
   *
   * Defaulted to `annuity` in the database, so every credit that existed
   * before the distinction did is one — which is what they all are.
   */
  kind?: 'annuity' | 'revolving'
  maturity_date?: string | null
  rate_margin?: number | null
  reference_rate_name?: string | null
  /** The bank's divisor for daily interest, 360 or 365. */
  day_count?: number | null
  /** The most the line may owe, in its own currency. Null or absent: no limit. */
  credit_limit?: number | null
  /** When the row was written: the date an opening draw falls back on. */
  created_at?: string | null
}

/** The line a dialog opened from a statement row hands back through `onSaved`. */
export interface CreatedLine {
  id: string; name: string; bank: string; currency: string
  kind: 'revolving'; credit_limit: number | null
}

// ─── The credit dialog, for adding one and for correcting one ────────────────
//
// One form, not two. A credit was write-once until now: everything the bank
// quotes — the rate above all — had to be right at the moment it was typed or
// it was wrong for good, and the only way to fix a figure was to delete the
// credit and lose its schedule with it.
//
// Adding and correcting ask for exactly the same facts, so they are the same
// form. What differs is where it ends up: an insert, or an update of the row
// handed in.
//
// ─── New Credit Dialog ────────────────────────────────────────────────────────
//
// `Field` and `inp` live OUT HERE, and must stay out here.
//
// Declared inside the dialog, `Field` was a new function on every render, and
// a new function is a new component TYPE. React compares types by reference,
// so a new type is not the old component re-rendered — it is the old one
// unmounted and a replacement mounted in its place. Every keystroke therefore
// threw away the input the caret was sitting in and built another one, and the
// caret went with it: one letter per click, for as long as you had patience.
//
// Out here the function is made once, so the same input stays on screen and
// typing works the way typing works.
const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div style={{ marginBottom: '16px' }}>
    <div style={{ fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', letterSpacing: '0.1em', textTransform: 'uppercase' as const, marginBottom: '6px' }}>{label}</div>
    {children}
  </div>
)
const inp: React.CSSProperties = { width: '100%', boxSizing: 'border-box' as const, fontFamily: "'Inter', sans-serif", fontSize: '13px', padding: '9px 12px', border: '1px solid var(--ink-a08)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none' }

const note: React.CSSProperties = { fontSize: '10.5px', color: 'var(--text-2)', lineHeight: 1.5, marginTop: '5px' }

export function CreditDialog({ credit, hasSchedule = false, hasMovements = false, fromStatement, onClose, onSaved }: {
  /** The credit being corrected. Absent means a new one is being added. */
  credit?: Credit | null
  /**
   * Whether instalments have already been written against it.
   *
   * Only used to decide whether the kind may still be changed — see the
   * buttons below. The page knows this already, so it is handed down rather
   * than counted a second time here.
   */
  hasSchedule?: boolean
  /**
   * Whether the credit has movements on file.
   *
   * On a revolving line that makes `principal_amount` the net of those
   * movements, kept by the database, and a figure typed over it would be a
   * second source of truth for the same balance. The page holds the movements,
   * so it says so, and a page that cannot say (they failed to load) says yes.
   */
  hasMovements?: boolean
  /**
   * Set when a bank statement row opens this dialog to make the line its money
   * belongs to. The kind is then revolving and fixed; the disbursement date,
   * bank and currency start from the row; the principal is not asked for; and
   * NO opening draw is written — the row's own posting records the draw, so it
   * is never written twice. `onSaved` is handed the line that was made.
   */
  fromStatement?: { date: string; bank?: string; currency?: string }
  onClose: () => void
  onSaved: (created?: CreatedLine) => void
}) {
  const editing = !!credit
  const str = (v: unknown) => (v === null || v === undefined ? '' : String(v))

  const [form, setForm] = useState({
    kind: (fromStatement ? 'revolving' : (credit?.kind || 'annuity')) as 'annuity' | 'revolving',
    name: str(credit?.name), bank: credit ? str(credit.bank) : (fromStatement?.bank || ''),
    principal_amount: str(credit?.principal_amount),
    currency: credit?.currency || fromStatement?.currency || 'EUR',
    credit_limit: str(credit?.credit_limit),
    interest_rate: str(credit?.interest_rate),
    rate_type: (credit?.rate_type || 'fixed') as 'fixed' | 'variable',
    rate_description: str(credit?.rate_description),
    disbursement_date: credit ? str(credit.disbursement_date) : (fromStatement?.date || ''),
    first_payment_date: str(credit?.first_payment_date),
    last_payment_date: str(credit?.last_payment_date),
    monthly_annuity: str(credit?.monthly_annuity),
    total_installments: str(credit?.total_installments),
    maturity_date: credit ? str(credit.maturity_date) : (fromStatement?.date ? defaultMaturity(fromStatement.date) : ''),
    rate_margin: str(credit?.rate_margin),
    // Only 360 and 365 exist; anything else is a row this form cannot hold.
    day_count: Number(credit?.day_count) === 360 ? '360' : '365',
    reference_rate_name: credit?.reference_rate_name || '3M EURIBOR',
    notes: str(credit?.notes),
  })

  /**
   * A credit with a schedule cannot change its kind.
   *
   * The two kinds are repaid differently, and the instalments already written
   * say which. Turning an amortising loan with twenty-four instalments into a
   * revolving line nulls the annuity, the rate and the count that explain
   * those rows, and leaves the rows themselves behind — a schedule with
   * nothing left to account for it. Delete the schedule first, deliberately,
   * or make a second credit.
   *
   * NOR ONE WITH MOVEMENTS (final review m3). A revolving line that has none
   * of its interest instalments yet — no margin, so no schedule — would
   * otherwise become an annuity with its movements still under it: the mirror
   * stops following them, nothing that guards a movement sees the change, and
   * the principal freezes at the last net.
   */
  const kindLocked = editing && (hasSchedule || hasMovements)
  const revolving = form.kind === 'revolving'
  /**
   * The principal of a revolving line that has movements is READ-ONLY.
   *
   * It is the net of them, mirrored by the database whenever one is recorded.
   * Left editable, saving this form would write whatever the box held over a
   * figure the ledger had moved since the page loaded. On a NEW line the box
   * stays open: that figure is the opening draw. An annuity's is what was
   * borrowed, and nothing mirrors it.
   */
  const principalLocked = editing && revolving && hasMovements
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))

  const { defaultCompany } = useCompanies()

  /**
   * A credit that did not exist before, under the one company this book has.
   *
   * ── A revolving line is born with its opening draw ──────────────────────
   *
   * What a revolving line owes is the net of its movements, and a line with no
   * movement owes nothing as far as the ledger can tell: the first repayment
   * against it is refused as more than the 0,00 the line owes while its card
   * prints the full principal. The box is labelled the opening draw, so the
   * draw is written — dated the day it was drawn — in the same operation.
   * The database's mirror writes the same figure back onto the column.
   *
   * If the draw cannot be written the credit is taken back out. A line left
   * behind without its draw looks right and cannot be repaid, and the dialog
   * would not offer to make it again. Nothing is drawn, so nothing is lost.
   * A principal of nothing has no draw to write, and a draw is never refused
   * for want of one: the first one comes from a bank statement.
   */
  const addNew = async (fields: Record<string, unknown>): Promise<{
    ok: boolean; message: string; created?: CreatedLine
  }> => {
    if (!defaultCompany) return { ok: false, message: 'Firma još nije podešena. Dodajte je u Podešavanjima.' }
    const row = { ...fields, company_id: defaultCompany.id, status: 'active' }

    // From a statement row: the line only. Its draw is the row's, written when
    // the row is posted; one written here as well would count the money twice.
    if (fromStatement) {
      const { data: made, error } = await supabase.from('credits').insert(row)
        .select('id,name,bank,currency,kind,credit_limit').single()
      if (error || !made) return { ok: false, message: `Dodavanje kredita nije uspelo: ${error?.message || 'baza nije vratila red'}` }
      return {
        ok: true, message: '',
        created: {
          id: made.id, name: made.name, bank: made.bank, currency: made.currency,
          kind: 'revolving',
          credit_limit: made.credit_limit == null ? null : Number(made.credit_limit),
        },
      }
    }

    if (fields.kind !== 'revolving') return runWrite('Dodavanje kredita', supabase.from('credits').insert(row))

    const { data: made, error } = await supabase.from('credits').insert(row).select('id').single()
    if (error) return { ok: false, message: `Dodavanje kredita nije uspelo: ${error.message}` }
    const amount = Number(fields.principal_amount)
    if (!(amount > 0)) return { ok: true, message: '' }

    const stop = (m: string) => m.replace(/\.+$/, '')
    const opened = await runWrite('Upisivanje početnog povlačenja',
      supabase.from('credit_movements').insert({
        credit_id: made?.id,
        moved_on: (fields.disbursement_date as string | null) || new Date().toISOString().slice(0, 10),
        kind: 'draw',
        amount,
      }))
    if (opened.ok) return opened

    const undone = await runWrite('Uklanjanje kredita', supabase.from('credits').delete().eq('id', made?.id))
    return {
      ok: false,
      message: undone.ok
        ? `${stop(opened.message)}. Kredit nije dodat; ništa nije povučeno.`
        : `${stop(opened.message)}. Kredit JE dodat bez početnog povlačenja, a ni njegovo uklanjanje nije uspelo (${stop(undone.message)}). `
          + `Zamolite onoga ko održava sistem da ukloni „${String(fields.name)}“, pa ga dodajte ponovo.`,
    }
  }

  /**
   * ── A line saved with a principal and no movement gets its opening draw ──
   *
   * The same rule `addNew` keeps for a new line, kept on a correction too
   * (final review I2, Ruling R14). A revolving line that owes a principal and
   * has no movement — added the old way between the two pushes, an annuity
   * switched to revolving, a line opened at nothing from a statement and given
   * a principal here — is a line whose principal the mirror would overwrite
   * with its first movement, and every door refuses to record one on it and
   * sends the owner here. Saving it writes the draw the line was missing.
   *
   * Asked of what the form will SAVE, not of what the row was: an annuity
   * turned into a revolving line goes through the same rule.
   */
  const opensOnEdit = editing && revolving && !fromStatement && !hasMovements
    && parseFloat(form.principal_amount) > 0

  /**
   * The day an opening draw is dated: the day the line was drawn, or — on a
   * correction that has none — the earliest day the row knows, the day it
   * was written, as the migration's seed dated every line (20261204090000).
   */
  const openingDrawOn = () => {
    const today = new Date().toISOString().slice(0, 10)
    if (form.disbursement_date) return form.disbursement_date
    const written = editing ? str(credit?.created_at).slice(0, 10) : ''
    return /^\d{4}-\d{2}-\d{2}$/.test(written) && written <= today ? written : today
  }

  const handleSave = async () => {
    if (!form.name || !form.bank || (!fromStatement && !form.principal_amount)) {
      setError(fromStatement ? 'Unesite naziv i banku.' : 'Unesite naziv, banku i iznos glavnice.')
      return
    }
    // Optional, and above zero when given: the database refuses a limit of
    // nothing, and a typo is better named here than as a constraint.
    const limitText = String(form.credit_limit).trim().replace(',', '.')
    const limitValue = revolving && limitText !== '' ? Number(limitText) : null
    if (limitValue !== null && !(limitValue > 0)) {
      setError('Limit mora biti broj veći od nule, ili prazno polje ako limita nema.')
      return
    }
    if (revolving && !form.maturity_date) {
      setError('Unesite dospeće revolving kredita — to je datum kada dospeva glavnica.')
      return
    }
    if (revolving) {
      // Nothing is drawn that has not been. The opening draw is a movement
      // like any other, and the balance the line shows is the net of the
      // movements counted up to today — a draw dated tomorrow would leave the
      // card reading 0,00 on a line that will owe the whole principal, and the
      // mirrored column disagreeing with it. A bank statement cannot record
      // one either (`refuseMovement`), so this box cannot.
      const today = new Date().toISOString().slice(0, 10)
      if (form.disbursement_date && form.disbursement_date > today) {
        setError(`${fmtDate(form.disbursement_date)} je posle današnjeg dana (${fmtDate(today)}, UTC). Revolving linija se unosi kad je povučena — novac još nije prešao, pa nema stanja koje bi se upisalo. Dodajte je na dan povlačenja.`)
        return
      }
      // The rest of what a movement must satisfy, asked of the opening draw
      // before anything is written, so a credit is never made that its own
      // first movement would have been refused for.
      const amount = parseFloat(form.principal_amount)
      if ((!editing || opensOnEdit) && !fromStatement && amount > 0) {
        const refused = refuseMovement(
          { moved_on: openingDrawOn(), kind: 'draw', amount },
          [], {
            maturity: form.maturity_date, today,
            // An opening draw above the limit typed beside it is refused here,
            // before the credit is written, rather than by the database after.
            limit: limitValue, name: form.name, currency: form.currency,
          })
        if (refused) { setError(refused); return }
      }
    }
    setSaving(true)

    // What the credit IS. The same fields whether it is being written for the
    // first time or corrected — but NOT `company_id` and NOT `status`: those
    // are settled when a credit is created, and writing `active` back over a
    // closed loan would reopen it.
    const fields = {
      name: form.name,
      bank: form.bank,
      // Left out, not written back, when it is the ledger's: the box holds what
      // the page read, and a movement recorded since would be overwritten.
      // From a statement row there is no box at all: the line starts at
      // nothing, and the row's own posting draws on it.
      ...(principalLocked ? {} : { principal_amount: fromStatement ? 0 : (parseFloat(form.principal_amount) || 0) }),
      currency: form.currency,
      // A revolving line's rate is the margin plus a benchmark that resets;
      // the all-in figure belongs to a month, not to the credit, so nothing
      // is stored here. `credit_rate_resets` carries the benchmark.
      interest_rate: revolving ? null : (parseFloat(form.interest_rate) || null),
      rate_type: revolving ? 'variable' : form.rate_type,
      rate_description: revolving
        ? `${form.reference_rate_name || 'Referentna stopa'} + ${form.rate_margin || '?'}%`
        : (form.rate_description || null),
      disbursement_date: form.disbursement_date || null,
      first_payment_date: revolving ? null : (form.first_payment_date || null),
      last_payment_date: revolving ? form.maturity_date : (form.last_payment_date || null),
      // An annuity's monthly payment and instalment count say nothing about a
      // line whose monthly cost is interest and moves with the benchmark.
      monthly_annuity: revolving ? null : (parseFloat(form.monthly_annuity) || null),
      total_installments: revolving ? null : (parseInt(form.total_installments) || null),
      kind: form.kind,
      // Empty writes null: no limit. Only a revolving line has one.
      credit_limit: limitValue,
      maturity_date: revolving ? form.maturity_date : null,
      rate_margin: revolving ? (parseFloat(String(form.rate_margin).replace(',', '.')) || null) : null,
      // The divisor prices a revolving line's daily interest and nothing else;
      // an annuity's row is not touched by it.
      ...(revolving ? { day_count: Number(form.day_count) } : {}),
      reference_rate_name: revolving ? (form.reference_rate_name || null) : null,
      notes: form.notes || null,
    }

    // ── Asked of the database, not of the page that opened this form ──────
    //
    // `hasMovements` is what the page read when it loaded. A draw written
    // since — or one an earlier save wrote before it reported a failure —
    // would be written a second time, and the line would owe its principal
    // twice. So before an opening draw on a correction, the ledger is read.
    if (credit && opensOnEdit) {
      const { data: onFile, error: readErr } = await supabase.from('credit_movements')
        .select('id').eq('credit_id', credit.id)
      if (readErr) {
        setSaving(false)
        setError(`Kretanja linije nisu mogla da se pročitaju: ${readErr.message}. Ništa nije sačuvano.`)
        return
      }
      if ((onFile || []).length > 0) {
        setSaving(false)
        setError('Linija u međuvremenu ima upisana kretanja, pa je njena glavnica njihov zbir, a ne broj '
          + 'koji se ovde kuca. Zatvorite prozor i otvorite liniju ponovo. Ništa nije sačuvano.')
        return
      }
    }

    let result = credit
      ? await runWrite('Čuvanje kredita',
        supabase.from('credits').update(fields).eq('id', credit.id))
      : await addNew(fields)

    if (credit && opensOnEdit && result.ok) {
      const amount = parseFloat(form.principal_amount)
      const opened = await runWrite('Upisivanje početnog povlačenja',
        supabase.from('credit_movements').insert({
          credit_id: credit.id, moved_on: openingDrawOn(), kind: 'draw', amount,
        }))
      // The credit IS saved, and the draw is not: said so, and the form stays
      // open with what was typed, so pressing save again writes the draw.
      if (!opened.ok) {
        result = {
          ok: false,
          message: `${opened.message.replace(/\.+$/, '')}. Kredit je sačuvan, ali bez početnog povlačenja od `
            + `${fmtMoney(amount, form.currency)}, pa linija i dalje ne prima ni povlačenje ni povraćaj. `
            + 'Pritisnite „Sačuvaj izmene“ ponovo.',
        }
      }
    }

    setSaving(false)
    if (!result.ok) {
      // Before the migration that adds the column is applied the database
      // answers with its own wording, which reads like a fault in the form.
      // `credit_limit` came in a later migration than `day_count`, so either
      // can be the missing one — but only as a missing COLUMN: a refused
      // value names its check constraint, and that is not a migration.
      setError(/day_count|'credit_limit' column/i.test(result.message)
        ? `${result.message} — u bazi još nije primenjena poslednja migracija. Primenite je i sačuvajte ponovo.`
        : result.message)
      return
    }
    onSaved((result as { created?: CreatedLine }).created)
    onClose()
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'var(--shade-a70)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div style={{ background: 'var(--surface)', border: '1px solid var(--ink-a10)', borderRadius: '16px', width: '560px', maxWidth: '95vw', maxHeight: '90vh', overflow: 'hidden', display: 'flex', flexDirection: 'column', boxShadow: '0 24px 60px var(--shade-a70)' }}>
        {/* Header */}
        <div style={{ background: 'var(--surface-deep)', padding: '18px 22px', borderBottom: '1px solid var(--ink-a06)', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: '10px', fontWeight: '600', color: 'var(--blue)', letterSpacing: '0.1em', textTransform: 'uppercase' as const, marginBottom: '4px' }}>{editing ? 'Izmena kredita' : 'Novi kredit'}</div>
            <div style={{ fontFamily: "'DM Serif Display', Georgia, serif", fontSize: '20px', color: 'var(--text-strong)', fontWeight: '400' }}>{editing ? credit!.name : fromStatement ? 'Dodaj revolving liniju' : 'Dodaj kredit'}</div>
          </div>
          <button onClick={onClose} style={{ background: 'var(--ink-a05)', border: '1px solid var(--ink-a08)', color: 'var(--text-2)', width: '30px', height: '30px', borderRadius: '8px', cursor: 'pointer', fontSize: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>×</button>
        </div>

        {/* Body */}
        <div style={{ padding: '22px', overflowY: 'auto', flex: 1 }}>
          {error && <div style={{ background: 'var(--red-a10)', border: '1px solid var(--red-a30)', borderRadius: '8px', padding: '10px 14px', fontSize: '12px', color: 'var(--red)', marginBottom: '16px' }}>{error}</div>}

          {/* WHICH KIND, FIRST. The two need different facts — an annuity has a
              schedule of instalments, a revolving line has a maturity and a
              margin — and a form that shows both sets at once is a form where
              half the fields are always wrong. From a statement row only the
              revolving kind is offered: that is what the row's money is. */}
          <div style={{ display: 'flex', gap: '8px', marginBottom: '18px' }}>
            {([
              ['annuity', 'Anuitetni', 'Otplata u ratama'],
              ['revolving', 'Revolving', 'Samo kamata, glavnica o dospeću'],
            ] as const).filter(([k]) => !fromStatement || k === 'revolving').map(([k, label, hint]) => (
              <button key={k} type="button" disabled={kindLocked}
                onClick={() => set('kind', k)}
                title={kindLocked
                  ? (hasSchedule
                    ? 'Ovaj kredit već ima plan otplate. Dve vrste se otplaćuju različito, pa bi promena ostavila postojeće rate bez objašnjenja.'
                    : 'Ova linija već ima povlačenja i povraćaje glavnice. Anuitetni kredit ih ne bi pratio.')
                  : undefined}
                style={{
                  flex: 1, textAlign: 'left', cursor: kindLocked ? 'not-allowed' : 'pointer',
                  opacity: kindLocked && form.kind !== k ? 0.4 : 1, borderRadius: '10px',
                  padding: '10px 14px', fontFamily: "'Inter', sans-serif",
                  border: `1px solid ${form.kind === k ? (k === 'revolving' ? 'var(--periwinkle)' : 'var(--blue)') : 'var(--ink-a08)'}`,
                  background: form.kind === k
                    ? (k === 'revolving' ? 'var(--periwinkle-a12)' : 'var(--blue-a12)')
                    : 'transparent',
                  color: form.kind === k ? (k === 'revolving' ? 'var(--periwinkle)' : 'var(--blue)') : 'var(--text-2)',
                }}>
                <div style={{ fontSize: '13px', fontWeight: 600 }}>{label}</div>
                <div style={{ fontSize: '10.5px', opacity: 0.8, marginTop: '2px' }}>{hint}</div>
              </button>
            ))}
          </div>

          {kindLocked && (
            <div style={{ fontSize: '11.5px', color: 'var(--text-2)', lineHeight: 1.6, margin: '-8px 0 18px' }}>
              {hasSchedule
                ? 'Vrsta je zaključana dok postoji plan otplate — upisane rate se otplaćuju '
                  + 'na jedan način, a druga vrsta ih ne bi objasnila. Sve ostalo možete da ispravite.'
                : 'Vrsta je zaključana jer linija ima upisana kretanja — dug linije je njihov zbir, '
                  + 'a anuitetni kredit ih ne bi pratio. Sve ostalo možete da ispravite.'}
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Naziv kredita *">
                <input style={inp} placeholder="npr. Intesa 100k — sep 2025" value={form.name} onChange={e => set('name', e.target.value)} />
              </Field>
            </div>
            <Field label="Banka *">
              <input style={inp} placeholder="npr. Intesa Banka" value={form.bank} onChange={e => set('bank', e.target.value)} />
            </Field>
            <Field label="Valuta">
              <select style={inp} value={form.currency} onChange={e => set('currency', e.target.value)}>
                <option value="EUR">EUR</option>
                <option value="RSD">RSD</option>
                {/* A loan in dollars is possible but not expected; kept for one written before. */}
                {form.currency === 'USD' && <option value="USD">USD</option>}
              </select>
            </Field>
            {/* From a statement row there is no principal to type: the row's own
                posting records the draw. */}
            {!fromStatement && (
              <Field label={principalLocked ? 'Preostala glavnica (neto kretanja)' : revolving ? 'Početno povlačenje *' : 'Iznos glavnice *'}>
                <input style={principalLocked ? { ...inp, background: 'transparent', color: 'var(--text-2)', cursor: 'not-allowed' } : inp}
                  type="number" placeholder="100000" value={form.principal_amount}
                  readOnly={principalLocked}
                  onChange={e => set('principal_amount', e.target.value)} />
                {principalLocked && (
                  <div style={note}>
                    Ovo je neto iznos kretanja na liniji. Menja se kad se povraćaj ili povlačenje
                    glavnice proknjiži iz izvoda — ne kucanjem ovde.
                  </div>
                )}
                {editing && revolving && !principalLocked && (
                  <div style={note}>
                    Linija još nema nijedno kretanje. Čuvanjem se ovaj iznos upisuje kao početno
                    povlačenje, na datum povlačenja.
                  </div>
                )}
              </Field>
            )}
            {revolving && (
              <Field label="Limit">
                <input style={inp} type="number" min="0" placeholder="Nije obavezno" value={form.credit_limit}
                  onChange={e => set('credit_limit', e.target.value)} />
                <div style={note}>
                  Najviše što linija sme da duguje, u svojoj valuti. Povlačenje preko limita
                  se odbija. Prazno polje znači bez limita.
                </div>
              </Field>
            )}
            {!revolving && (
              <Field label="Mesečni anuitet">
                <input style={inp} type="number" placeholder="5009.18" value={form.monthly_annuity} onChange={e => set('monthly_annuity', e.target.value)} />
              </Field>
            )}
            {!revolving && (
              <Field label="Kamatna stopa (%)">
                <input style={inp} type="number" step="0.01" placeholder="5.5" value={form.interest_rate} onChange={e => set('interest_rate', e.target.value)} />
              </Field>
            )}
            {!revolving && (
              <Field label="Vrsta kamatne stope">
                <select style={inp} value={form.rate_type} onChange={e => set('rate_type', e.target.value as any)}>
                  <option value="fixed">Fiksna</option>
                  <option value="variable">Promenljiva</option>
                </select>
              </Field>
            )}
            {!revolving && (
              <div style={{ gridColumn: '1 / -1' }}>
                <Field label="Opis kamatne stope">
                  <input style={inp} placeholder="npr. 3,85% + 3M EURIBOR" value={form.rate_description} onChange={e => set('rate_description', e.target.value)} />
                </Field>
              </div>
            )}

            {/* A revolving line is quoted as a benchmark plus a margin, and
                the benchmark is not a property of the credit — it resets. So
                only the margin is asked for here; the benchmark is entered
                against a date, on the line itself, and can be entered again
                every time it moves. */}
            {revolving && (
              <Field label="Referentna stopa">
                <input style={inp} placeholder="3M EURIBOR" value={form.reference_rate_name} onChange={e => set('reference_rate_name', e.target.value)} />
              </Field>
            )}
            {revolving && (
              <Field label="Marža iznad nje (%)">
                <input style={inp} placeholder="2.95" value={form.rate_margin} onChange={e => set('rate_margin', e.target.value)} />
              </Field>
            )}
            {/* The bank's divisor, not a preference: it is written in the loan
                agreement, and the difference is about 1.4% of every interest
                figure for the life of the line. */}
            {revolving && (
              <Field label="Broj dana u godini (delilac banke)">
                <select style={inp} value={form.day_count} onChange={e => set('day_count', e.target.value)}>
                  <option value="365">365 dana</option>
                  <option value="360">360 dana</option>
                </select>
                <div style={note}>
                  Čime se deli dnevna kamata. Uzmite ga iz ugovora o kreditu — dinarske
                  linije su obično 365, evro linije često 360.
                </div>
              </Field>
            )}

            <Field label={revolving ? 'Datum povlačenja' : 'Datum isplate kredita'}>
              <input style={inp} type="date" value={form.disbursement_date}
                onChange={e => {
                  set('disbursement_date', e.target.value)
                  // A revolving line runs a year unless told otherwise, which
                  // is what the bank writes and what the owner will almost
                  // always want — offered, not imposed: the field stays open.
                  if (revolving && e.target.value && !form.maturity_date) {
                    set('maturity_date', defaultMaturity(e.target.value))
                  }
                }} />
            </Field>

            {revolving && (
              <Field label="Dospeće *">
                <input style={inp} type="date" value={form.maturity_date} onChange={e => set('maturity_date', e.target.value)} />
              </Field>
            )}

            {!revolving && (
              <Field label="Broj rata">
                <input style={inp} type="number" placeholder="24" value={form.total_installments} onChange={e => set('total_installments', e.target.value)} />
              </Field>
            )}
            {!revolving && (
              <Field label="Prva rata">
                <input style={inp} type="date" value={form.first_payment_date} onChange={e => set('first_payment_date', e.target.value)} />
              </Field>
            )}
            {!revolving && (
              <Field label="Poslednja rata">
                <input style={inp} type="date" value={form.last_payment_date} onChange={e => set('last_payment_date', e.target.value)} />
              </Field>
            )}
            <div style={{ gridColumn: '1 / -1' }}>
              <Field label="Napomena">
                <textarea style={{ ...inp, height: '72px', resize: 'vertical' as const }} placeholder="Napomena (nije obavezna)…" value={form.notes} onChange={e => set('notes', e.target.value)} />
              </Field>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div style={{ padding: '14px 22px', borderTop: '1px solid var(--ink-a06)', background: 'var(--surface-deep)', display: 'flex', justifyContent: 'flex-end', gap: '10px', flexShrink: 0 }}>
          <button onClick={onClose} style={{ fontFamily: "'Inter',sans-serif", fontSize: '13px', padding: '8px 18px', borderRadius: '8px', border: '1px solid var(--ink-a08)', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer' }}>Otkaži</button>
          <button onClick={handleSave} disabled={saving} style={{ fontFamily: "'Inter',sans-serif", fontSize: '13px', fontWeight: '600', padding: '8px 20px', borderRadius: '8px', border: 'none', background: 'var(--blue)', color: 'var(--on-accent)', cursor: 'pointer', opacity: saving ? 0.6 : 1 }}>
            {saving ? 'Čuvanje…' : editing ? 'Sačuvaj izmene' : 'Sačuvaj kredit'}
          </button>
        </div>
      </div>
    </div>
  )
}
