import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabase'
import { useCompanies } from '../contexts/CompaniesContext'
import { useAuth } from '../contexts/AuthContext'
import { SkeletonRows } from '../components/motion'
import { getBookRates, type BookRates } from '../services/bookAmounts'
import { fetchSettings, monthStart, numberFor, type SettingRow } from '../services/payroll/settings'
import {
  fetchEmployees, fetchContracts, fetchDeductions,
  fetchAllocations, fetchAbsences, employeesForMonth, absenceLabel,
  splitDeductions, rateDateFor,
  type EmployeeRow, type ContractRow, type DeductionRow,
  type CostAllocationRow, type AbsenceRow,
  type EmployeeForMonth,
} from '../services/payroll/employees'
import {
  fetchHolidays, fundFor, workingDaysFor, type HolidayRow,
} from '../services/payroll/holidays'
import {
  rateForMonth, rateBadge, rateNotice, RATE_WITHHELD,
} from '../services/payroll/payrollRate'
import { fetchPreliminaryHours } from '../services/payroll/preliminaryHoursStore'
import type { PreliminaryHoursRow } from '../services/payroll/preliminaryHours'
import EmployeeDialog from '../components/EmployeeDialog'
import TimesheetGrid from '../components/TimesheetGrid'
import AdditionsTab from '../components/AdditionsTab'
import { fmtLocal, fmtNum } from '../utils/formatters'
import { countOf } from '../utils/plural'
import { monthLongLabel, srDate } from '../utils/months'
import { belgradeToday } from '../utils/today'

/**
 * HR administration.
 *
 * WHAT IS ON SCREEN IS A MONTH, not a list of people. Everything — the salary,
 * the seniority, the deductions, the exchange rate — is shown as
 * it stood in the month picked at the top, because that is the only form in
 * which any of it can be checked against the accountant's figures. A page
 * showing "the current salary" would answer a question nobody here is asking
 * and would quietly disagree with every past payroll.
 *
 * The complaints panel is deliberately loud. Somebody with no contract for the
 * month, or a euro contract with no rate for it, is simply absent from a run
 * otherwise — and a payroll that is missing a person is exactly the error this
 * module exists to catch, so it must not be the thing the module hides.
 */
/**
 * A line in the employee list.
 *
 * EVERY EMPLOYEE IS A LINE, whatever state they are in. A record that exists
 * and that no screen can reach is worse than one that was never made: it comes
 * back as a duplicate-key error the next time somebody tries to create the
 * same person, and nothing tells them why.
 *
 * Three states, and only the first produces any money:
 *
 *   on payroll   a contract covers the month
 *   off payroll  employed, deliberately excluded — maternity leave and its kin
 *   unpayable    something is missing, and `why` says what
 */
type Row =
  | { employee: EmployeeRow; person: EmployeeForMonth; absence: null; why: null }
  | { employee: EmployeeRow; person: null; absence: AbsenceRow; why: null }
  | { employee: EmployeeRow; person: null; absence: null; why: string }

export default function HR() {
  const { companies, showPicker } = useCompanies()
  const { role } = useAuth()
  const [companyId, setCompanyId] = useState<string>('')
  const [month, setMonth] = useState(() => belgradeToday().slice(0, 7))
  /** The preliminary hours of the running month, as stored; read only for that month. */
  const [template, setTemplate] = useState<PreliminaryHoursRow | null>(null)
  const [templateKey, setTemplateKey] = useState(0)
  const running = month === belgradeToday().slice(0, 7)

  const [employees, setEmployees] = useState<EmployeeRow[]>([])
  const [contracts, setContracts] = useState<ContractRow[]>([])
  const [deductions, setDeductions] = useState<DeductionRow[]>([])
  const [allocations, setAllocations] = useState<CostAllocationRow[]>([])
  const [absences, setAbsences] = useState<AbsenceRow[]>([])
  const [settings, setSettings] = useState<SettingRow[]>([])
  const [holidays, setHolidays] = useState<HolidayRow[]>([])

  /** The rate service's answer for the month's 20th, as it came. */
  const [quote, setQuote] = useState<BookRates | null>(null)
  const [rateError, setRateError] = useState<string | null>(null)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [dialogFor, setDialogFor] = useState<EmployeeRow | null | undefined>(undefined)
  const [tab, setTab] = useState<'people' | 'hours' | 'additions'>('people')

  const date = monthStart(month)

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const [emp, con, ded, set, hol, alloc, abs] = await Promise.all([
        fetchEmployees(supabase, companyId || undefined),
        fetchContracts(supabase),
        fetchDeductions(supabase),
        fetchSettings(supabase),
        fetchHolidays(supabase),
        fetchAllocations(supabase),
        fetchAbsences(supabase),
      ])
      setEmployees(emp); setContracts(con); setDeductions(ded)
      setSettings(set); setHolidays(hol)
      setAllocations(alloc); setAbsences(abs)
    } catch (e: any) {
      setError(e.message)
    }
    setLoading(false)
  }, [companyId])

  useEffect(() => { load() }, [load])

  // Only the running month has preliminary hours; any other is real.
  useEffect(() => {
    let cancelled = false
    setTemplate(null)
    if (!running) return
    fetchPreliminaryHours(supabase, month)
      .then(t => { if (!cancelled) setTemplate(t) })
      .catch(e => { if (!cancelled) setError(e.message || String(e)) })
    return () => { cancelled = true }
  }, [month, running, templateKey])

  // The rate of the 20th, which is the one the payslips use.
  useEffect(() => {
    let cancelled = false
    setQuote(null); setRateError(null)
    getBookRates(rateDateFor(month))
      .then(r => { if (!cancelled) setQuote(r) })
      .catch(e => { if (!cancelled) setRateError(e.message || String(e)) })
    return () => { cancelled = true }
  }, [month])

  /** The rate, the day its list is from, and whether that is the 20th's. */
  const rate = useMemo(
    () => (quote ? rateForMonth(month, holidays, quote, belgradeToday().slice(0, 7)) : null),
    [quote, month, holidays])

  const seniorityCoefficient = numberFor(settings, 'seniority_coefficient', date)
  // A setting for the month wins; otherwise it is the weekdays, with the
  // holidays counted inside the fund rather than taken off it.
  const fund = useMemo(() => fundFor(
    month, holidays,
    numberFor(settings, 'month_hours', date),
    numberFor(settings, 'holiday_hours', date),
  ), [month, holidays, settings, date])

  const roster = useMemo(() => employeesForMonth(
    employees, contracts, deductions,
    {
      date,
      seniorityCoefficient: seniorityCoefficient ?? 0,
      rates: rate ? { EUR: rate.eur } : {},
    },
    allocations, absences,
  ), [employees, contracts, deductions, date, seniorityCoefficient, rate,
      allocations, absences])

  /**
   * The people whose hours and additions are kept, whether or not a rate
   * could be had. Hours do not depend on money: a missing rate must not take
   * anybody off the timesheet grid or Additions.
   */
  const peopleForHours = useMemo(() => employeesForMonth(
    employees, contracts, deductions,
    {
      date,
      seniorityCoefficient: seniorityCoefficient ?? 0,
      rates: rate ? { EUR: rate.eur } : {},
      withoutRates: true,
    },
    allocations, absences,
  ).people, [employees, contracts, deductions, date, seniorityCoefficient, rate,
      allocations, absences])

  /**
   * Everybody employed this month, on the payroll or not.
   *
   * SOMEBODY OFF THE PAYROLL IS STILL AN EMPLOYEE AND STILL HAS A RECORD. When
   * they only appeared as a line in a banner there was no way to open them at
   * all — their file existed and nothing on screen could reach it, which reads
   * as the person having been lost rather than excluded. They are rows here,
   * marked, with dashes where the money would be.
   */
  const everyone: Row[] = useMemo(() => ([
    ...roster.people.map(p => ({ employee: p.employee, person: p, absence: null, why: null })),
    ...roster.offPayroll.map(o => ({ employee: o.employee, person: null, absence: o.absence, why: null })),
    // The ones nothing can be calculated for. They used to appear only as a
    // line in the red panel, so a newly created employee — who has no contract
    // yet by definition — was saved and then vanished.
    ...roster.problems.map(p => ({ employee: p.employee, person: null, absence: null, why: p.why })),
  ] as Row[]).sort((a, b) => a.employee.full_name.localeCompare(b.employee.full_name)),
  [roster])

  /**
   * Employed by the company but outside this month entirely.
   *
   * Somebody hired in October is not in September's roster at all, so creating
   * them while looking at September would leave nothing on screen — the same
   * disappearance, by a different route.
   */
  const outsideMonth = useMemo(() => {
    const inMonth = new Set(everyone.map(r => r.employee.id))
    return employees.filter(e => !inMonth.has(e.id))
  }, [employees, everyone])

  const shown = everyone.filter(r => !search
    || r.employee.full_name.toLowerCase().includes(search.toLowerCase())
    || (r.employee.code || '').toLowerCase().includes(search.toLowerCase())
    || (r.employee.organisational_unit || '').toLowerCase().includes(search.toLowerCase()))

  const money = (n: number) => fmtNum(n)

  const totals = useMemo(() => {
    let net = 0, thirdParty = 0, employerHeld = 0
    for (const p of roster.people) {
      net += p.net.total
      const split = splitDeductions(p.deductions, p.net.total)
      thirdParty += split.thirdParty
      employerHeld += split.employer
    }
    return { net, thirdParty, employerHeld }
  }, [roster])

  return (
    <div style={s.root} className="app-surface">
      <div style={s.body}>
        <div style={s.pageHeader}>
          <div>
            <div style={s.pageTitle}>Kadrovska evidencija</div>
            <div style={s.pageSub}>
              Zaposleni, njihovi ugovori i obustave, onako kako su stajali u izabranom mesecu
            </div>
          </div>
          <button style={s.newBtn} onClick={() => setDialogFor(null)}>+ Novi zaposleni</button>
        </div>

        <div style={s.tabs}>
          {([['people', 'Zaposleni'], ['hours', 'Evidencija radnog vremena'],
             ['additions', 'Dodaci']] as const).map(([k, lbl]) => (
            <button key={k} style={{ ...s.tab, ...(tab === k ? s.tabOn : {}) }}
              onClick={() => setTab(k)}>{lbl}</button>
          ))}
        </div>

        <div style={s.filterBar}>
          <input type="month" style={s.filterSelect} value={month}
            onChange={e => setMonth(e.target.value)} />
          {showPicker && (
            <select style={s.filterSelect} value={companyId} onChange={e => setCompanyId(e.target.value)}>
              <option value="">Sve firme</option>
              {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          {tab === 'people' && (
            <input style={s.searchInput} placeholder="Pretraga po imenu, šifri ili jedinici"
              value={search} onChange={e => setSearch(e.target.value)} />
          )}
          <div style={s.totalBadge}>
            {rate
              ? rateBadge(rate, money)
              : rateError ? 'Nema kursa' : 'Učitavanje kursa…'}
          </div>
        </div>

        {error && <div style={s.error}>{error}</div>}

        {rate && rateNotice(rate) && <div style={s.warn}>{rateNotice(rate)}</div>}

        {rateError && tab !== 'people' && <div style={s.warn}>{RATE_WITHHELD}</div>}

        {rateError && (
          <div style={s.error}>
            Kurs za {srDate(rateDateFor(month))} nije učitan ({rateError}).
            Ugovori u evrima ne mogu da se prikažu u dinarima dok se kurs ne učita — zarada
            preračunata po pretpostavljenom kursu izgledala bi kao proverena. Osvežite stranu.
          </div>
        )}

        {seniorityCoefficient === null && tab === 'people' && (
          <div style={s.warn}>
            U podešavanjima zarada nema koeficijenta minulog rada za {monthLongLabel(date)}, pa
            podela na osnovnu zaradu i minuli rad nije prikazana. Unesite ga na kartici Zarade u
            Podešavanjima; do tada su ugovoreni iznosi ispod tačni, ali iznosi koje bi obračun
            poredio sa MPP nisu dostupni.
          </div>
        )}

        {roster.problems.length > 0 && (
          <div style={s.problems}>
            <div style={s.problemsTitle}>
              {countOf(roster.problems.length, 'zaposleni nedostaje', 'zaposlena nedostaju', 'zaposlenih nedostaje')}{' '}
              u ovom mesecu
            </div>
            <div style={s.problemsHint}>
              Obračun zarade ne sme da se proknjiži dok je bilo ko na ovom spisku — neko ko je
              tiho izostavljen upravo je greška koju provera prema knjigovođi treba da uhvati,
              a provera bi se složila sama sa sobom.
            </div>
            {roster.problems.map(p => (
              <div key={p.employee.id} style={s.problemRow}>
                <button style={s.problemName} onClick={() => setDialogFor(p.employee)}>
                  {p.employee.full_name}
                </button>
                <span style={s.problemWhy}>{p.why}</span>
              </div>
            ))}
          </div>
        )}

        {outsideMonth.length > 0 && tab === 'people' && (
          <div style={s.offNote}>
            {countOf(outsideMonth.length, 'zaposleni je', 'zaposlena su', 'zaposlenih je')}
            {' '}potpuno van meseca {monthLongLabel(month)} — primljeni kasnije ili su već otišli:{' '}
            {outsideMonth.map(e => (
              <button key={e.id} style={s.linkName} onClick={() => setDialogFor(e)}>
                {e.full_name}
              </button>
            ))}
            . Promenite mesec gore da biste ih videli na spisku.
          </div>
        )}

        {roster.offPayroll.length > 0 && tab === 'people' && (
          <div style={s.offNote}>
            {roster.offPayroll.length === 1
              ? `${roster.offPayroll[0].employee.full_name} je`
              : countOf(roster.offPayroll.length, 'zaposleni je', 'zaposlena su', 'zaposlenih je')} u
            radnom odnosu ovog meseca, ali namerno van obračuna zarade — tu naknadu ne
            obračunava ova firma. Nalaze se na spisku ispod, označeni, i otvaraju se kao i svi ostali.
          </div>
        )}

        {tab === 'additions' ? (
          <AdditionsTab month={month} people={peopleForHours} eurRate={rate?.eur ?? null} />
        ) : tab === 'hours' ? (
          <TimesheetGrid people={peopleForHours} month={month} fund={fund}
            workingDays={workingDaysFor(month, holidays)}
            template={template} running={running} holidays={holidays} absences={absences}
            canSaveTemplate={role === 'administrator' || role === 'owner'}
            onTemplateChanged={() => setTemplateKey(k => k + 1)} />
        ) : (
        <>
        <div style={s.summaryRow} className="mf-stagger">
          <Card label="U obračunu" value={String(roster.people.length)}
            note={roster.offPayroll.length > 0
              ? `+ ${roster.offPayroll.length} van obračuna` : undefined} />
          <Card label="Ugovoreni neto, RSD" value={money(totals.net)} />
          <Card label="Prosleđene obustave" value={money(totals.thirdParty)} />
          <Card label="Zadržane obustave" value={money(totals.employerHeld)} />
        </div>

        <div style={s.tableWrap}>
          {loading ? (
            <div style={{ padding: '18px 16px' }}>
              <SkeletonRows rows={8} height={15} gap={14}
                widths={[86, 62, 92, 54, 80, 48, 88, 64]} />
            </div>
          ) : shown.length === 0 ? (
            <div style={s.emptyState}>
              {employees.length === 0
                ? 'Još nema zaposlenih. Dodajte prvog dugmetom iznad.'
                : 'Nijedan zaposleni ne odgovara ovom mesecu i filterima.'}
            </div>
          ) : (
            <table style={s.table}>
              <thead>
                <tr style={s.thead}>
                  <th style={s.th}>Zaposleni</th>
                  <th style={s.th}>Jedinica</th>
                  <th style={s.th}>Ugovor</th>
                  <th style={s.thRight}>Ugovoreni neto, RSD</th>
                  <th style={s.thRight}>Osnovna</th>
                  <th style={s.thRight}>Minuli rad</th>
                  <th style={s.thRight}>Obustave</th>
                  <th style={s.th}></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r, i) => {
                  const p = r.person
                  const ded = p ? splitDeductions(p.deductions, p.net.total) : null
                  return (
                    <tr key={r.employee.id}
                      style={{
                        ...s.tr,
                        background: i % 2 === 0 ? 'var(--surface)' : 'var(--surface-2)',
                        cursor: 'pointer',
                        ...(r.absence || r.why ? { opacity: 'var(--opacity-row-off)' } : {}),
                      }}
                      onClick={() => setDialogFor(r.employee)}>
                      <td style={s.td}>
                        <div style={{ fontWeight: '600', fontSize: '13px',
                          color: r.why ? 'var(--red-soft)' : r.absence ? 'var(--gold)' : 'var(--green)' }}>
                          {r.employee.full_name}
                        </div>
                        <div style={s.smallCell}>
                          {r.employee.code ? `#${r.employee.code}` : 'bez šifre'}
                          {r.absence && (
                            <span style={s.offBadge} title={absenceLabel(r.absence.reason)}>
                              {absenceLabel(r.absence.reason).split(' —')[0]}
                            </span>
                          )}
                          {r.why && <span style={s.needsBadge}>Nema šta da se obračuna</span>}
                        </div>
                      </td>
                      <td style={s.td}>
                        <span style={s.smallCell}>{r.employee.organisational_unit || '—'}</span>
                      </td>
                      <td style={s.td}>
                        {p ? (
                          <>
                            <div style={s.smallCell}>
                              {fmtLocal(p.contract.net_amount, p.contract.currency)}
                            </div>
                            <div style={{ ...s.smallCell, color: 'var(--text-4)' }}>
                              od {srDate(p.contract.valid_from)} · {countOf(p.serviceYears, 'godina', 'godine', 'godina')} staža
                              {!p.serviceYearsDerived && <span title="Uneto ručno na ugovoru"> ✎</span>}
                            </div>
                          </>
                        ) : r.absence ? (
                          <div style={{ ...s.smallCell, color: 'var(--gold-muted)' }}>
                            {srDate(r.absence.valid_from)} → {r.absence.valid_to ? srDate(r.absence.valid_to) : 'bez datuma povratka'}
                          </div>
                        ) : (
                          <div style={{ ...s.smallCell, color: 'var(--red-muted)', maxWidth: '340px' }}>
                            {r.why}
                          </div>
                        )}
                      </td>
                      <td style={s.tdRight}>
                        {p ? <b style={{ color: 'var(--text-1)' }}>{money(p.net.total)}</b> : '—'}
                      </td>
                      <td style={s.tdRight}>
                        {p && seniorityCoefficient !== null ? money(p.net.base) : '—'}
                      </td>
                      <td style={s.tdRight}>
                        {p && seniorityCoefficient !== null ? money(p.net.seniority) : '—'}
                      </td>
                      <td style={s.tdRight}>
                        {!ded || ded.total === 0 ? '—' : (
                          <>
                            <div>{money(ded.total)}</div>
                            {ded.thirdParty > 0 && (
                              <div style={{ ...s.smallCell, color: 'var(--red)' }}>
                                {money(ded.thirdParty)} prosleđeno
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td style={s.td}></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
        </>
        )}
      </div>

      {dialogFor !== undefined && (
        <EmployeeDialog
          employee={dialogFor}
          companies={companies}
          seniorityCoefficient={seniorityCoefficient}
          onClose={() => setDialogFor(undefined)}
          onSaved={() => { setDialogFor(undefined); load() }}
        />
      )}
    </div>
  )
}

function Card({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div style={s.summaryCard}>
      <div style={s.summaryLabel}>{label}</div>
      <div style={s.summaryVal}>{value}</div>
      {note && <div style={s.summaryNote}>{note}</div>}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  // The background lives in `.app-surface` rather than here: an inline
  // colour would paint straight over it.
  root: { minHeight: '100%', fontFamily: "'Inter', system-ui, sans-serif" },
  body: { padding: '24px 28px' },
  pageHeader: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.5rem' },
  pageTitle: { fontFamily: "'DM Serif Display', Georgia, serif", fontSize: '24px', fontWeight: '400', color: 'var(--text-1)', marginBottom: '4px' },
  pageSub: { fontSize: '13px', color: 'var(--text-2)' },
  newBtn: { background: 'var(--green)', color: 'var(--on-accent)', border: 'none', borderRadius: '8px', padding: '9px 18px', fontSize: '13px', fontWeight: '500', cursor: 'pointer', boxShadow: '0 2px 8px var(--green-a30)' },
  tabs: { display: 'flex', gap: '4px', borderBottom: '1px solid var(--border)', marginBottom: '14px' },
  tab: { background: 'none', border: 'none', borderBottom: '2px solid transparent', color: 'var(--text-2)', fontSize: '13px', padding: '8px 14px', cursor: 'pointer' },
  tabOn: { color: 'var(--green)', borderBottom: '2px solid var(--green)' },
  filterBar: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '1rem', flexWrap: 'wrap' as const },
  searchInput: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', outline: 'none', background: 'var(--surface)', color: 'var(--text-1)', flex: '1', minWidth: '200px' },
  filterSelect: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', outline: 'none', background: 'var(--surface)', color: 'var(--text-1)', cursor: 'pointer' },
  totalBadge: { fontSize: '13px', color: 'var(--text-2)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '8px', padding: '8px 12px', whiteSpace: 'nowrap' as const, fontWeight: '500' },
  summaryRow: { display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: '12px', marginBottom: '1.5rem' },
  summaryCard: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '14px 16px', boxShadow: '0 4px 20px var(--shade-a40)' },
  summaryLabel: { fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '6px' },
  summaryVal: { fontSize: '22px', fontWeight: '600', color: 'var(--text-1)' },
  tableWrap: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', overflow: 'hidden', boxShadow: '0 4px 20px var(--shade-a40)' },
  table: { width: '100%', borderCollapse: 'collapse' as const, fontSize: '13px' },
  thead: { background: 'var(--page-bg)' },
  th: { padding: '11px 12px', textAlign: 'left' as const, fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' as const },
  thRight: { padding: '11px 12px', textAlign: 'right' as const, fontSize: '10px', fontWeight: '600', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' as const },
  tr: { borderBottom: '0.5px solid var(--ink-a05)' },
  td: { padding: '10px 12px', verticalAlign: 'middle' as const },
  tdRight: { padding: '10px 12px', verticalAlign: 'middle' as const, textAlign: 'right' as const, color: 'var(--text-2)', fontVariantNumeric: 'tabular-nums' },
  emptyState: { padding: '3rem', textAlign: 'center' as const, color: 'var(--text-2)', fontSize: '14px' },
  smallCell: { fontSize: '11px', color: 'var(--text-2)' },
  error: { background: 'var(--red-a10)', border: '1px solid var(--red-a30)', color: 'var(--red-soft)', borderRadius: '9px', padding: '11px 14px', fontSize: '12px', lineHeight: 1.55, marginBottom: '14px' },
  warn: { background: 'var(--gold-a10)', border: '1px solid var(--gold-a30)', color: 'var(--gold)', borderRadius: '9px', padding: '11px 14px', fontSize: '12px', lineHeight: 1.55, marginBottom: '14px' },
  offNote: { background: 'var(--gold-a07)', border: '1px solid var(--gold-a26)', borderRadius: '9px', padding: '10px 13px', fontSize: '12px', color: 'var(--gold)', lineHeight: 1.55, marginBottom: '14px' },
  needsBadge: { fontSize: '9px', fontWeight: '700', padding: '1px 7px', borderRadius: '20px', background: 'var(--red-bg)', color: 'var(--red-soft)', marginLeft: '6px' },
  linkName: { background: 'none', border: 'none', color: 'var(--gold)', fontWeight: '600', fontSize: '12px', cursor: 'pointer', padding: '0 4px', textDecoration: 'underline' },
  offBadge: { fontSize: '9px', fontWeight: '700', padding: '1px 7px', borderRadius: '20px', background: 'var(--gold-a15)', color: 'var(--gold)', marginLeft: '6px' },
  summaryNote: { fontSize: '10.5px', color: 'var(--gold-muted)', marginTop: '3px' },
  problems: { background: 'var(--red-a07)', border: '1px solid var(--red-a28)', borderRadius: '9px', padding: '12px 14px', marginBottom: '16px' },
  problemsTitle: { fontSize: '13px', fontWeight: '600', color: 'var(--red-soft)', marginBottom: '4px' },
  problemsHint: { fontSize: '11px', color: 'var(--red-muted)', lineHeight: 1.55, marginBottom: '8px' },
  problemRow: { display: 'flex', gap: '8px', alignItems: 'baseline', padding: '3px 0' },
  problemName: { background: 'none', border: 'none', color: 'var(--red-soft)', fontWeight: '600', fontSize: '12px', cursor: 'pointer', padding: 0, textDecoration: 'underline' },
  problemWhy: { fontSize: '11px', color: 'var(--red-muted)' },
}
