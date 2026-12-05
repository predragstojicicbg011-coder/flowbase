import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import {
  planFor, checkPlan, planTotal, stornoTotal, unmappedUnits,
  hoursBasisFromRuns, planProjectTotals,
  type PostingPlan, type UnitMapping,
} from '../services/payroll/posting'
import {
  fetchProjectHours, projectHoursByEmployee, type ProjectHoursRow,
} from '../services/payroll/projectHours'
import { useProjects } from '../contexts/ProjectsContext'
import { useSystemCategories } from '../contexts/SystemCategoriesContext'
import { OVERHEAD_LABEL, projectLabelById } from '../services/projects'
import { postPlan, undoPosting, fetchPostings, type PostContext } from '../services/payroll/post'
import { fetchHolidays, lastWorkingDayOf, type HolidayRow } from '../services/payroll/holidays'
import {
  matchEmployeesToPartners, unmatchedEmployees, matchEmployeeToPartner,
  matchPayeeToPartner, matchDeductionPartners, findTaxAuthority,
  classifyPostedNote, payrollMonthFromNote, personKey, TAX_AUTHORITY_NAME,
  POSTED_NOTE_FILTER,
  type PartnerLike,
} from '../services/payroll/partnerMatch'
import type { PayrollRun } from '../services/payroll/runs'
import type { EmployeeForMonth } from '../services/payroll/employees'
import type { LedgerNames } from '../services/payroll/booking'
import { keptWhy, type SavedRun } from '../services/payroll/savedRuns'
import {
  POSTING_NOT_OFFERED, PRELIMINARY, type RunKind,
} from '../services/payroll/preliminaryText'
import { fmtNum } from '../utils/formatters'
import { countOf, plural } from '../utils/plural'
import { srDate } from '../utils/months'
import { belgradeToday } from '../utils/today'
import { getBookRates } from '../services/bookAmounts'
import { fetchAllPartners } from '../services/allPartners'
/** Two names for one person, compared the way the matcher compares them. */
const personKeyEq = (a: string | null | undefined, b: string | null | undefined) =>
  !!personKey(a) && personKey(a) === personKey(b)

/**
 * Posting a month to the general ledger.
 *
 * NOTHING IS WRITTEN UNTIL IT HAS BEEN SHOWN. Each run gets a preview built by
 * the same function that does the writing, so what is on screen is what will
 * land — not a summary of it. A payroll posted wrong is not a wrong figure; it
 * is a second complete set of invoices that reconciles against nothing and has
 * to be unpicked by hand from a bank statement months later.
 *
 * The unit mapping is edited here rather than tucked into Settings, because
 * here is where somebody finds out it is missing. Being sent to another page
 * to fix a blocker is how a blocker becomes a habit of ignoring it.
 */
export default function PayrollPostingPanel({
  runs, people, month, companyId, exchangeRate, savedRuns, onPosted, waitsForRate = null,
  kind = 'regular',
}: {
  runs: PayrollRun[]
  people: Record<string, EmployeeForMonth>
  month: string
  companyId: string
  /** RSD per EUR for the month, for euro-denominated deductions in the plan. */
  exchangeRate: number | null
  /** The kept calculations. Only a run that IS one can be posted. */
  savedRuns: SavedRun[]
  onPosted: () => void
  /**
   * Why nothing may be posted yet: the month converts an amount that is not
   * in dinars, and its rate is not yet the 20th's. Null when nothing waits.
   * A run already posted keeps its Undo and is not told this.
   */
  waitsForRate?: string | null
  /**
   * The month's kind. A preliminary month offers no Post at all: the button
   * is replaced by one sentence, while Undo and the panel's tools stay.
   */
  kind?: RunKind
}) {
  const [mapping, setMapping] = useState<UnitMapping[]>([])
  const [postings, setPostings] = useState<any[]>([])
  const [paymentDate, setPaymentDate] = useState(() => belgradeToday())
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [showMapping, setShowMapping] = useState(false)
  const [ledger, setLedger] = useState<LedgerNames | null>(null)
  /**
   * The people in the partner book.
   *
   * Individuals only, because that flag is what stops `Nikola` the employee
   * being booked against `Nikola d.o.o.` the supplier — a salary on a
   * company's account, which looks perfectly ordinary in every report.
   */
  const [partners, setPartners] = useState<PartnerLike[]>([])
  /** The company calendar, for the month's last working day. */
  const [holidays, setHolidays] = useState<HolidayRow[]>([])
  /** Payroll rows already in the ledger with an empty Partner column. */
  type Posted = {
    id: string; note: string; parent_invoice_id: string | null
    partner_id: string | null; due_date: string | null; invoice_number: string | null
  }
  /** Payroll rows already in the ledger missing any of the three. */
  const [orphaned, setOrphaned] = useState<Posted[]>([])
  const [filling, setFilling] = useState(false)
  /** Sati po projektima for the month, by employee — how the cost is shared. */
  const [projectHours, setProjectHours] = useState<Record<string, ProjectHoursRow[]>>({})
  const { projects } = useProjects()
  /** Where each component posts — the owner's headings, see systemCategories. */
  const { map: system } = useSystemCategories()

  const reload = useCallback(async () => {
    setError(null)
    try {
      const [{ data: maps, error: mapErr }, posted, sub, dep, people_, days] = await Promise.all([
        supabase.from('payroll_unit_mapping').select('*').eq('company_id', companyId),
        fetchPostings(supabase, companyId, month),
        supabase.from('pl_subcategories').select('name'),
        supabase.from('departments').select('name'),
        // THE WHOLE BOOK, and all of it. A payroll pays three kinds of
        // party — the employee, the tax authority and whoever a deduction is
        // forwarded to — and only the first of them is an individual.
        //
        // Paged, because this query had no order and no range: PostgREST
        // capped it at a thousand and the thousand were arbitrary, so an
        // employee past the cap was reported as not being in Partners at all.
        fetchAllPartners(supabase, 'id, name, is_individual'),
        fetchHolidays(supabase),
      ])
      if (mapErr) throw new Error(mapErr.message)
      // Read on every reload, so hours changed on the timesheet since are
      // what the preview below shows and what would be posted.
      setProjectHours(projectHoursByEmployee(await fetchProjectHours(supabase, month)))
      setMapping(maps || [])
      setPostings(posted)
      setPartners(people_ as PartnerLike[])
      setHolidays(days as HolidayRow[])

      // ── What was posted before any of this existed ──────────────────
      //
      // Salary rows already in the ledger with no partner on them. Found by
      // the posting tag their note carries, so nothing else is touched: an
      // invoice typed by hand that happens to have no partner is somebody's
      // decision, not a gap to fill.
      //
      // Both spellings of the tag: `[posting …]` on rows written before the
      // interface was Serbian, `[knjiženje …]` since. The two `or` filters are
      // separate query parameters, which PostgREST ANDs together.
      const { data: gaps } = await supabase.from('invoices')
        .select('id, note, parent_invoice_id, partner_id, due_date, invoice_number')
        .eq('company_id', companyId)
        .or(POSTED_NOTE_FILTER)
        .or('partner_id.is.null,due_date.is.null,invoice_number.is.null')
      setOrphaned((gaps || []) as Posted[])
      setLedger({
        plSubcategories: (sub.data || []).map((r: any) => r.name),
        departments: (dep.data || []).map((r: any) => r.name),
      })
    } catch (e: any) {
      setError(e.message)
    }
  }, [companyId, month])

  useEffect(() => { if (companyId) reload() }, [companyId, reload])

  /** Everybody this month's runs pay, by employee id. */
  const staff = useMemo(() => {
    const seen = new Map<string, string>()
    for (const run of runs) {
      for (const l of run.salaries) seen.set(l.employeeId, l.name)
      for (const l of run.otherIncome) seen.set(l.employeeId, l.name)
    }
    return [...seen].map(([id, name]) => ({ id, name }))
  }, [runs])

  const individuals = useMemo(
    () => partners.filter(p => p.is_individual === true), [partners])

  const employeePartners = useMemo(
    () => matchEmployeesToPartners(staff, individuals), [staff, individuals])

  /** Every deduction this month could forward, from the people being paid. */
  const allDeductions = useMemo(() => {
    const out: { id: string; goes_to?: string; payee?: string | null; label: string }[] = []
    for (const id of staff.map(e => e.id)) {
      for (const d of people[id]?.deductions ?? []) {
        out.push({ id: d.id, goes_to: d.goes_to, payee: d.payee, label: d.label })
      }
    }
    return out
  }, [staff, people])

  const deductionPartners = useMemo(
    () => matchDeductionPartners(allDeductions, partners), [allDeductions, partners])

  /**
   * The tax authority, found by NAME rather than held as a stored id.
   *
   * A stored id survives nothing — not a partner rebuilt, not a database
   * restored — and it is invisible when it goes stale: the obligation rows
   * simply post without a partner again. A name is matched fresh every time
   * and says so when it cannot be found.
   */
  const taxPartner = useMemo(() => findTaxAuthority(partners), [partners])

  /**
   * Who could not be matched, and why — said BEFORE the posting, because
   * afterwards the fix is editing ledger rows one at a time.
   *
   * It does not block: a salary with no partner is a correct salary with a
   * blank to fill in, and refusing to post the month over a missing partner
   * record would be worse than the gap it is complaining about.
   */
  const unmatched = useMemo(
    () => unmatchedEmployees(staff, individuals), [staff, individuals])

  /** The deduction payees that could not be placed, named once each. */
  const unmatchedPayees = useMemo(() => {
    const seen = new Map<string, string>()
    for (const d of allDeductions) {
      if (d.goes_to !== 'third_party') continue
      const payee = (d.payee || '').trim()
      if (!payee) { seen.set(d.label, `${d.label} — obustava nema navedenog primaoca`); continue }
      const m = matchPayeeToPartner(payee, partners)
      if (m.partnerId) continue
      seen.set(payee, m.reason === 'ambiguous'
        ? `${payee} — tom nazivu odgovara više partnera, pa izbor ne bi bio pouzdan`
        : `${payee} — u Partnerima nema nikoga sa tim nazivom`)
    }
    return [...seen.values()]
  }, [allDeductions, partners])

  const hoursBasis = useMemo(() => hoursBasisFromRuns(runs), [runs])

  const plans = useMemo(() => {
    const out: Record<string,
      { plan: PostingPlan; why: string | null; missing: string[]; runId: string | null }> = {}
    for (const run of runs) {
      if (run.salaries.length === 0 && run.otherIncome.length === 0) continue
      const plan = planFor({
        run, month, people, mapping,
        employeePartners,
        deductionPartners,
        taxPartnerId: taxPartner.partnerId,
        currencyRates: exchangeRate ? { EUR: exchangeRate } : {},
        projectHours,
        hoursBasis,
        system,
      })
      // WHAT LANDS IN THE LEDGER HAS TO BE THE THING THAT WAS KEPT. The only
      // way to be sure is to insist the two agree at the moment of posting:
      // if an input has moved since the last calculation they will not, and
      // Recalculate is the answer rather than a silent choice between two
      // versions of the month — or, for a run already posted, Undo first.
      // In step means the same total AND the same kind: a run kept as
      // preliminary is not what this month would post now.
      const kept = savedRuns.find(r => r.run_key === run.key)
      const notKept = keptWhy(kept, run, kind, fmtNum)
      const posted = postings.some(p => p.run_key === run.key)

      out[run.key] = {
        plan,
        why: notKept ?? (posted ? null : waitsForRate) ?? checkPlan(plan, ledger ?? undefined),
        missing: unmappedUnits(run, people, mapping),
        runId: kept?.id ?? null,
      }
    }
    return out
  }, [runs, month, people, mapping, exchangeRate, ledger, savedRuns, postings, waitsForRate, kind,
      employeePartners, deductionPartners, taxPartner, projectHours, hoursBasis, system])

  /**
   * The already-posted rows this can put a partner on, by the SAME matcher
   * that a new posting uses.
   *
   * Reusing it is the point. The alternative was a second rule written in
   * SQL, and two spellings of "is this the same person" is one of them being
   * wrong about somebody eventually.
   */
  const fillable = useMemo(() => {
    // The obligation legs carry the sub-category in their note rather than
    // anything nameable, so they are recognised by their PARENT: the row that
    // says "Porez i doprinosi" (or "Tax and contributions") is the parent, and its children are the
    // tax and the two contribution lines.
    const taxParents = new Set(
      orphaned.filter(r => classifyPostedNote(r.note).kind === 'tax').map(r => r.id))

    const out: { id: string; patch: Record<string, string> }[] = []
    for (const row of orphaned) {
      const what = classifyPostedNote(row.note)
      const patch: Record<string, string> = {}

      if (!row.partner_id) {
        let partnerId: string | null = null
        if (what.kind === 'employee') {
          partnerId = matchEmployeeToPartner(what.name, individuals).partnerId
        } else if (what.kind === 'tax' || (row.parent_invoice_id && taxParents.has(row.parent_invoice_id))) {
          partnerId = taxPartner.partnerId
        } else if (what.kind === 'deduction') {
          // The note names the deduction and the person, which is enough to
          // find the arrangement in HR and read its payee off it — rather
          // than guessing a company out of a label somebody chose for their
          // own use.
          const owner = staff.find(e => personKeyEq(e.name, what.employee))
          const d = (owner ? people[owner.id]?.deductions ?? [] : [])
            .find(x => x.label === what.label)
          partnerId = d
            ? (d.payee_partner_id && partners.some(p => p.id === d.payee_partner_id)
              ? d.payee_partner_id
              : matchPayeeToPartner(d.payee, partners).partnerId)
            : null
        }
        if (partnerId) patch.partner_id = partnerId
      }

      // The month comes off the ROW, not off the screen. A September run
      // written up in October falls due in September, and using the open
      // month would date an August row in October unquestionably.
      const rowMonth = payrollMonthFromNote(row.note)
      if (rowMonth) {
        if (!row.due_date) patch.due_date = lastWorkingDayOf(rowMonth, holidays)
        if (!row.invoice_number) patch.invoice_number = rowMonth
      }

      if (Object.keys(patch).length > 0) out.push({ id: row.id, patch })
    }
    return out
  }, [orphaned, individuals, partners, taxPartner, staff, people, holidays])

  const fillPartners = async () => {
    setFilling(true); setError(null); setDone(null)
    let filled = 0
    for (const row of fillable) {
      const { error: err } = await supabase.from('invoices')
        .update(row.patch).eq('id', row.id).select('id')
      if (err) {
        setFilling(false)
        setError(`Dopunjeno ${filled} pre prekida: ${err.message}`)
        reload()
        return
      }
      filled += 1
    }
    setFilling(false)
    setDone(`Dopunjeno: ${countOf(filled, 'proknjižena stavka', 'proknjižene stavke', 'proknjiženih stavki')} — `
      + 'partner, datum dospeća i broj fakture, samo tamo gde su bili prazni. Nijedan iznos '
      + 'ni klasifikacija nisu menjani.')
    reload()
  }

  const postedFor = (key: string) => postings.find(p => p.run_key === key) || null

  const post = async (run: PayrollRun) => {
    const entry = plans[run.key]
    if (!entry || entry.why || kind === 'preliminary') return
    setBusy(run.key); setError(null); setDone(null)
    // Payroll is booked in dinars; every row carries its euro figure beside
    // them at the NBS rate of the payment date. Entries written with no EUR
    // rate would be correct in dinars and missing from every report read in
    // euros, which reads as a month that simply cost less — so without the
    // rate nothing is posted.
    let eurRate: number
    try {
      eurRate = (await getBookRates(paymentDate)).eurRate
    } catch (e: any) {
      setError(`Kurs NBS za EUR na dan ${srDate(paymentDate)} nije dostupan, pa ništa nije `
        + `proknjiženo. (${e?.message || String(e)}) Pokušajte ponovo ili izaberite drugi `
        + 'datum isplate.')
      setBusy(null)
      return
    }
    const context: PostContext = {
      companyId, paymentDate,
      // The month being posted, not the month it is being posted in. A run
      // for September written up in October falls due in September, which is
      // the period the obligation belongs to.
      dueDate: lastWorkingDayOf(month, holidays),
      invoiceNumber: month,
      currency: 'RSD',
      eurRate,
      // Posting freezes this run, so a recalculation cannot move underneath
      // the invoices it just wrote.
      runId: entry.runId,
      note: `Zarade ${month} — ${run.label}`,
    }
    try {
      await postPlan(supabase, entry.plan, context, run.label)
      setDone(`Proknjiženo: ${run.label} — ${countOf(entry.plan.invoices.length, 'faktura', 'fakture', 'faktura')}`
        + (entry.plan.transactions.length
          ? ` i ${countOf(entry.plan.transactions.length, 'storno stavka', 'storno stavke', 'storno stavki')}`
          : ''))
      await reload()
      onPosted()
    } catch (e: any) {
      setError(e.message)
    }
    setBusy(null)
  }

  const undo = async (run: { key: string; label: string }) => {
    const posting = postedFor(run.key)
    if (!posting) return
    const n = (posting.created_invoice_ids?.length || 0) + (posting.created_transaction_ids?.length || 0)
    if (!window.confirm(
      `Obrisati ${countOf(n, 'stavku', 'stavke', 'stavki')} koje je obračun „${run.label}“ `
      + `upisao za ${month}? Stavke već uparene sa plaćanjem iz izvoda izgubiće to uparivanje.`)) return
    setBusy(run.key); setError(null); setDone(null)
    try {
      await undoPosting(supabase, posting)
      setDone(`Knjiženje „${run.label}“ je poništeno — ${plural(n, 'obrisana je', 'obrisane su', 'obrisano je')} ${countOf(n, 'stavka', 'stavke', 'stavki')}`)
      await reload()
      onPosted()
    } catch (e: any) {
      setError(e.message)
    }
    setBusy(null)
  }

  const money = (n: number) => fmtNum(n)

  /** Postings of this month whose run has no plan on screen now. */
  const orphans = postings.filter(p => !plans[p.run_key])

  const allMissing = useMemo(() => {
    const set = new Set<string>()
    for (const e of Object.values(plans)) e.missing.forEach(u => set.add(u))
    return [...set].sort()
  }, [plans])

  if (!companyId) {
    return (
      <div style={s.panel}>
        <div style={s.title}>Knjiženje u glavnu knjigu</div>
        <div style={s.hint}>
          Izaberite jednu firmu iznad. Knjiženje pripada jednoj knjizi, a „Sve firme“ ne
          kaže kojoj.
        </div>
      </div>
    )
  }

  return (
    <div style={s.panel}>
      <div style={s.head}>
        <div>
          <div style={s.title}>Knjiženje u glavnu knjigu</div>
          <div style={s.hint}>
            Svaki obračun se knjiži jednom. Ispod je tačno ono što će biti upisano —
            napravila ga je ista funkcija koja ga upisuje.
          </div>
        </div>
        <label style={s.dateLabel}>
          <span style={s.dateCaption}>Datum isplate</span>
          <input type="date" style={s.input} value={paymentDate}
            onChange={e => setPaymentDate(e.target.value)} />
        </label>
      </div>

      {kind === 'preliminary' && <div style={s.warn}>{POSTING_NOT_OFFERED}</div>}

      {error && <div style={s.error}>{error}</div>}
      {done && <div style={s.ok}>{done}</div>}

      {allMissing.length > 0 && (
        <div style={s.warn}>
          <b>Organizacione jedinice bez sektora: {allMissing.length}.</b> Ništa ne može da se
          proknjiži dok ne dobiju sektor — sve stavke bi završile u „Nedodeljeno“, gde zarada
          izgleda kao običan trošak bez nosioca.
          <button style={{ ...s.ghostSmall, marginLeft: '8px' }}
            onClick={() => setShowMapping(v => !v)}>
            {showMapping ? 'Sakrij' : 'Poveži ih sada'}
          </button>
        </div>
      )}

      {showMapping && (
        <UnitMappingEditor companyId={companyId} units={allMissing}
          existing={mapping} onChanged={reload} />
      )}

      {/* SAID BEFORE THE POSTING, because afterwards the fix is editing ledger
          rows one at a time. It does not block: a salary with no partner is a
          correct salary with a blank to fill in, and refusing to post a month
          over a missing partner record would be worse than the gap. */}
      {/* The tax authority is one partner for every obligation row on every
          run, so it gets its own line: one missing record leaves the biggest
          figures on the posting with an empty Partner column. */}
      {!taxPartner.partnerId && (
        <div style={s.warn}>
          <b>Poreska uprava nije u Partnerima.</b> Stavke poreza i doprinosa biće
          proknjižene bez partnera. Dodajte partnera <i>{TAX_AUTHORITY_NAME}</i>
          {taxPartner.reason === 'ambiguous'
            ? ' — tom nazivu odgovara više partnera, pa izbor ne bi bio pouzdan. Spojite ili preimenujte duplikate.'
            : ' i od tada će se pronalaziti po nazivu.'}
        </div>
      )}

      {unmatchedPayees.length > 0 && (
        <div style={s.warn}>
          <b>Primaoci obustava koji nisu pronađeni: {unmatchedPayees.length}.</b>
          {' '}Ti prosleđeni iznosi biće proknjiženi bez partnera. Primalac se čita iz
          administrativne obustave u Kadrovskoj evidenciji.
          <div style={{ marginTop: '6px', fontWeight: 400 }}>
            {unmatchedPayees.map(line => <div key={line}>{line}</div>)}
          </div>
        </div>
      )}

      {unmatched.length > 0 && (
        <div style={s.warn}>
          <b>Zaposleni bez partnera: {unmatched.length}.</b> Njihove stavke biće upisane bez
          partnera. Sve ostalo se knjiži normalno.
          <div style={{ marginTop: '6px', fontWeight: 400 }}>
            {unmatched.map(u => (
              <div key={u.id}>
                {u.name} — {
                  u.reason === 'not_individual'
                    ? 'partner sa tim imenom postoji, ali je upisan kao firma. '
                      + 'Označite „Fizičko lice“ u Partnerima i biće uparen.'
                  : u.reason === 'ambiguous'
                    ? 'dva fizička lica imaju to ime, pa izbor ne bi bio pouzdan. '
                      + 'Spojite ili preimenujte jedno od njih.'
                    : 'u Partnerima nema nikoga sa tim imenom. Dodajte ga kao fizičko lice.'
                }
              </div>
            ))}
          </div>
        </div>
      )}

      {/* The rows that went in before payroll knew about partners. Offered
          rather than done on load: it writes to the ledger, and a page that
          edits posted rows on arrival is a page nobody can trust. */}
      {fillable.length > 0 && (
        <div style={s.warn}>
          <b>Proknjižene stavke koje mogu da se dopune: {fillable.length}</b> — partner (zarade
          zaposlenom, porez Poreskoj upravi, prosleđene obustave primaocu), datum dospeća i broj
          fakture. Upisuje se samo tamo gde je prazno; nijedan iznos ni klasifikacija se ne menjaju.
          <button style={{ ...s.ghostSmall, marginLeft: '8px' }}
            onClick={fillPartners} disabled={filling}>
            {filling ? 'Dopunjavanje…' : 'Dopuni'}
          </button>
        </div>
      )}

      {Object.keys(plans).length === 0 && orphans.length === 0 && (
        <div style={s.hint}>Za ovaj mesec nema ničega za knjiženje.</div>
      )}

      {runs.map(run => {
        const entry = plans[run.key]
        if (!entry) return null
        const posting = postedFor(run.key)
        const storno = stornoTotal(entry.plan)
        return (
          <div key={run.key} style={s.row}>
            <div style={{ flex: 1 }}>
              <div style={s.runName}>
                {run.label}
                {posting && <span style={s.postedBadge}>Proknjiženo {srDate(posting.posted_on)}</span>}
              </div>
              <div style={s.runDetail}>
                Neto zarade: {entry.plan.invoices.filter(i => i.kind === 'net').length},{' '}
                prosleđene obustave: {entry.plan.invoices.filter(i => i.kind === 'third_party').length},{' '}
                ostala primanja: {entry.plan.invoices.filter(i => i.kind === 'other_income').length},{' '}
                stavke poreza: {entry.plan.invoices.filter(i => i.kind === 'obligation_child').length}
                {entry.plan.transactions.length > 0 && `, storno: ${entry.plan.transactions.length}`}
                {' · '}<b style={{ color: 'var(--text-1)' }}>{money(planTotal(entry.plan))}</b>
                {kind === 'preliminary' && <span style={s.preliminaryMark}> · {PRELIMINARY}</span>}
                {storno !== 0 && (
                  <span style={{ color: 'var(--text-2)' }}>
                    {' '}i {money(storno)} storniranih na drugim troškovima
                  </span>
                )}
              </div>
              <ProjectPreview
                totals={planProjectTotals(entry.plan)}
                nameOf={id => (id ? projectLabelById(projects, id) : OVERHEAD_LABEL)} />
              {entry.why && <div style={s.blocked}>{entry.why}</div>}
            </div>
            <div>
              {posting ? (
                <button style={s.ghost} disabled={busy === run.key} onClick={() => undo(run)}>
                  {busy === run.key ? 'Brisanje…' : 'Poništi'}
                </button>
              ) : kind === 'preliminary' ? null : (
                <button style={entry.why ? s.disabled : s.primary}
                  disabled={!!entry.why || busy === run.key}
                  title={entry.why || undefined}
                  onClick={() => post(run)}>
                  {busy === run.key ? 'Knjiženje…' : 'Proknjiži'}
                </button>
              )}
            </div>
          </div>
        )
      })}

      {/* A posting whose run has nothing to post now -- nobody in it any more,
          or nothing calculated -- can still be undone. Undo needs no rate and
          no calculation, only the posting row. */}
      {orphans.map(p => {
        const run = {
          key: p.run_key as string,
          label: savedRuns.find(r => r.run_key === p.run_key)?.label ?? p.run_key,
        }
        return (
          <div key={`posted-${p.id}`} style={s.row}>
            <div style={{ flex: 1 }}>
              <div style={s.runName}>
                {run.label}
                <span style={s.postedBadge}>Proknjiženo {srDate(p.posted_on)}</span>
              </div>
            </div>
            <div>
              <button style={s.ghost} disabled={busy === run.key} onClick={() => undo(run)}>
                {busy === run.key ? 'Brisanje…' : 'Poništi'}
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/**
 * How a run's P&L cost falls over projects, before anything is posted: the
 * same lines the posting writes, added up per project, overhead last.
 */
function ProjectPreview({ totals, nameOf }: {
  totals: { project_id: string | null; amount: number }[]
  nameOf: (id: string | null) => string
}) {
  if (totals.length === 0) return null
  const all = totals.reduce((s2, t) => s2 + t.amount, 0)
  return (
    <div style={{ marginTop: '6px', fontSize: '11px', color: 'var(--text-2)', lineHeight: 1.6 }}>
      <span style={{ color: 'var(--blue-soft)' }}>Po projektima (po satima): </span>
      {totals.map((t, i) => (
        <span key={t.project_id ?? 'overhead'}>
          {i > 0 && ' · '}
          {nameOf(t.project_id)} <b style={{ color: 'var(--text-1)' }}>{fmtNum(t.amount)}</b>
          {all > 0 && ` (${Math.round((t.amount / all) * 1000) / 10}%)`}
        </span>
      ))}
    </div>
  )
}

/**
 * Mapping an organisational unit to a department.
 *
 * Free text rather than a dropdown of existing departments, because the
 * department list lives in the ledger's own data and a wrong dropdown is
 * harder to notice than a wrong word. What is typed here is matched exactly,
 * so it is shown back on every row.
 */
function UnitMappingEditor({ companyId, units, existing, onChanged }: {
  companyId: string
  units: string[]
  existing: UnitMapping[]
  onChanged: () => void
}) {
  const [draft, setDraft] = useState<Record<string, { department: string }>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const all = useMemo(() => {
    const set = new Set<string>(units)
    existing.forEach(m => set.add(m.organisational_unit))
    return [...set].sort()
  }, [units, existing])

  const valueFor = (unit: string) => {
    if (draft[unit]) return draft[unit]
    const found = existing.find(m => m.organisational_unit === unit)
    return { department: found?.department || '' }
  }

  const save = async () => {
    setBusy(true); setError(null)
    const rows = all
      .map(unit => ({ unit, ...valueFor(unit) }))
      .filter(r => r.department.trim())
      .map(r => ({
        company_id: companyId,
        organisational_unit: r.unit,
        department: r.department.trim(),
        // No longer chosen: null, so a saved mapping never keeps an old one.
        dept_subcategory: null,
        updated_at: new Date().toISOString(),
      }))
    if (rows.length === 0) { setBusy(false); setError('Unesite sektor za bar jednu jedinicu.'); return }

    const { data, error: err } = await supabase
      .from('payroll_unit_mapping')
      .upsert(rows, { onConflict: 'company_id,organisational_unit' })
      .select('id')
    if (err) { setBusy(false); setError(`Povezivanje nije sačuvano: ${err.message}`); return }
    if (!data || data.length === 0) {
      setBusy(false)
      setError('Ništa nije sačuvano, a baza nije prijavila grešku — upis je verovatno '
        + 'odbijen. Proverite prava pristupa i pokušajte ponovo.')
      return
    }

    // GIVE EVERYBODY IN THOSE UNITS AN ALLOCATION OF THEIR OWN.
    //
    // Without this the mapping would not do what it looks like it does: a
    // posting would find the department through the mapping and work, while
    // every employee screen went on saying "not allocated". Two mechanisms
    // that disagree about the same question, one of them invisible.
    //
    // Only for people who have none — an allocation somebody set by hand is
    // a decision about that person and the team's answer must not overrule it.
    const { data: people } = await supabase
      .from('employees')
      .select('id, hired_on, organisational_unit')
      .eq('company_id', companyId)
      .is('deleted_at', null)
      .in('organisational_unit', rows.map(r => r.organisational_unit))

    const { data: existing } = await supabase
      .from('employee_cost_allocation')
      .select('employee_id')
      .in('employee_id', (people || []).map((p: any) => p.id))

    const already = new Set((existing || []).map((a: any) => a.employee_id))
    const toCreate = (people || [])
      .filter((p: any) => !already.has(p.id))
      .map((p: any) => {
        const m = rows.find(r => r.organisational_unit === p.organisational_unit)!
        return {
          employee_id: p.id,
          department: m.department,
          valid_from: p.hired_on || '2026-01-01',
          note: 'Iz povezivanja organizacione jedinice sa sektorom. Izmenite je na zaposlenom '
            + 'ako njegov trošak pripada drugom sektoru od jedinice.',
        }
      })

    if (toCreate.length > 0) {
      const { error: allocErr } = await supabase
        .from('employee_cost_allocation').insert(toCreate).select('id')
      if (allocErr) {
        setBusy(false)
        setError(`Povezivanje je sačuvano, ali zaposleni (${toCreate.length}) nisu dobili `
          + `raspodelu (${allocErr.message}). Unesite je na zaposlenom ili sačuvajte ponovo.`)
        onChanged()
        return
      }
    }

    setBusy(false)
    setDraft({})
    onChanged()
  }

  return (
    <div style={s.mapBox}>
      <div style={s.mapHead}>Organizaciona jedinica → sektor</div>
      {all.map(unit => {
        const v = valueFor(unit)
        return (
          <div key={unit} style={s.mapRow}>
            <div style={s.mapUnit}>{unit}</div>
            <input style={s.input} placeholder="Sektor" value={v.department}
              onChange={e => setDraft(d => ({ ...d, [unit]: { ...v, department: e.target.value } }))} />
          </div>
        )
      })}
      {error && <div style={s.error}>{error}</div>}
      <button style={s.primary} onClick={save} disabled={busy}>
        {busy ? 'Čuvanje…' : 'Sačuvaj povezivanje'}
      </button>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  panel: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '16px 18px', marginBottom: '16px', boxShadow: '0 4px 20px var(--shade-a40)' },
  head: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '20px', marginBottom: '12px' },
  title: { fontSize: '15px', fontWeight: '600', color: 'var(--text-1)' },
  hint: { fontSize: '11px', color: 'var(--text-2)', marginTop: '4px', maxWidth: '560px', lineHeight: 1.5 },
  dateLabel: { display: 'flex', flexDirection: 'column' as const, gap: '4px' },
  dateCaption: { fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.08em' },
  row: { display: 'flex', alignItems: 'flex-start', gap: '16px', padding: '11px 0', borderTop: '0.5px solid var(--ink-a06)' },
  runName: { fontSize: '13px', fontWeight: '600', color: 'var(--text-1)', display: 'flex', alignItems: 'center', gap: '8px' },
  runDetail: { fontSize: '11px', color: 'var(--text-2)', marginTop: '3px', lineHeight: 1.5 },
  blocked: { fontSize: '11px', color: 'var(--red-soft)', marginTop: '5px', lineHeight: 1.45, maxWidth: '640px' },
  preliminaryMark: { color: 'var(--gold)', fontWeight: 600 },
  postedBadge: { fontSize: '9px', fontWeight: '700', padding: '2px 7px', borderRadius: '20px', background: 'var(--green-a13)', color: 'var(--green)' },
  input: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', border: '1px solid var(--border)', borderRadius: '7px', padding: '7px 9px', background: 'var(--page-bg)', color: 'var(--text-1)', outline: 'none', minWidth: '140px' },
  primary: { background: 'var(--green)', color: 'var(--on-accent)', border: 'none', borderRadius: '8px', padding: '8px 18px', fontSize: '12px', fontWeight: '500', cursor: 'pointer' },
  disabled: { background: 'var(--ink-a06)', color: 'var(--text-4)', border: 'none', borderRadius: '8px', padding: '8px 18px', fontSize: '12px', cursor: 'not-allowed' },
  ghost: { background: 'none', color: 'var(--text-2)', border: '1px solid var(--ink-a10)', borderRadius: '8px', padding: '8px 16px', fontSize: '12px', cursor: 'pointer' },
  ghostSmall: { background: 'none', color: 'inherit', border: '1px solid currentColor', borderRadius: '6px', padding: '3px 10px', fontSize: '11px', cursor: 'pointer' },
  error: { background: 'var(--red-a10)', border: '1px solid var(--red-a30)', color: 'var(--red-soft)', borderRadius: '8px', padding: '10px 12px', fontSize: '12px', lineHeight: 1.55, marginBottom: '10px' },
  warn: { background: 'var(--gold-a10)', border: '1px solid var(--gold-a30)', color: 'var(--gold)', borderRadius: '8px', padding: '10px 12px', fontSize: '12px', lineHeight: 1.55, marginBottom: '10px' },
  ok: { background: 'var(--green-a08)', border: '1px solid var(--green-a28)', color: 'var(--green)', borderRadius: '8px', padding: '10px 12px', fontSize: '12px', marginBottom: '10px' },
  mapBox: { background: 'var(--page-bg)', border: '1px solid var(--border)', borderRadius: '9px', padding: '12px 14px', marginBottom: '12px' },
  mapHead: { fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '10px' },
  mapRow: { display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '7px' },
  mapUnit: { fontSize: '12px', color: 'var(--text-2)', flex: 1, minWidth: '200px' },
}
