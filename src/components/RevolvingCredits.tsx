import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { supabase } from '../supabase'
import { fmtMoney } from '../utils/formatters'
import { runWrite } from '../services/writeOrder'
import { countOf, plural } from '../utils/plural'
import { rewriteSchedule } from '../services/recordCreditMovement'
import { availableOn, balanceOn, balanceSeries, type CreditMovement } from '../services/creditMovements'
import { srMonth } from '../services/sef/archiveClient'
import {
  rateOn, revolvingSchedule, outstandingOf, defaultMaturity,
  type RateReset, type ScheduleRequest,
} from '../services/revolvingCredit'
import SefLinkChips from './SefLinkChips'
import { withAlpha } from '../services/themeColor'
import type { CreditSefLink } from '../services/sef/creditSefLinks'

/** A SEF interest invoice linked to one of a tranche's instalments. */
export interface TrancheSefLink {
  link: CreditSefLink
  creditId: string
  installmentNo: number
  dueDate: string
}

// ── Revolving credits ───────────────────────────────────────────────────────
//
// A line the bank keeps open: interest every month, the principal in one
// payment at maturity, and a maturity that is usually rolled rather than met.
//
// It shares `credits` and `credit_installments` with the annuity loans above
// it, which is what makes the total at the top of the page one number rather
// than two added up by the reader — and what makes the Budgeting schedule and
// the Cash Flow timeline know about these the day they are added.
//
// ── Three things the screen must not round away ─────────────────────────────
//
// The rate is EURIBOR plus a margin, and the EURIBOR half is not something
// this application knows until somebody enters it. Unpriced, the monthly
// interest is "—" and the total obligation shows the principal with the
// interest missing rather than a tidy number that is wrong.
//
// The maturity is a fact with a history. Every roll is a row, so "this tranche
// has been extended three times" is answerable — which is the question a bank
// asks before it agrees to a fourth.
//
// And the schedule is generated FROM A MONTH YOU CHOOSE. Interest already paid
// is already in the ledger; regenerating it would put the same obligation on
// the books twice.

export interface RevolvingCredit {
  id: string
  name: string
  bank: string
  principal_amount: number
  currency: string
  disbursement_date: string | null
  maturity_date: string | null
  rate_margin: number | null
  /** The bank's divisor, 360 or 365. Absent on a row read before it existed. */
  day_count?: number | null
  reference_rate_name: string | null
  rate_description: string | null
  status: string
  notes: string | null
  /** The most the line may owe, in its own currency. Null or absent: no limit. */
  credit_limit?: number | string | null
}

/** A tranche's figure in the tranche's own currency — a line may be in EUR or RSD. */
const fmtIn = (n: number | null, currency: string) =>
  n === null ? '—' : fmtMoney(n, currency || 'RSD')

const fmtInCompact = (n: number | null, currency: string) =>
  n === null ? '—' : fmtMoney(n, currency || 'RSD')

/**
 * 'YYYY-MM-DD' → '08.10.2026.', read from the string so no time zone can move the day.
 *
 * Every date this section and the credit dialog print themselves goes through
 * this one. The refusals that come from `creditMovements` keep `srDate` (no
 * trailing dot), because the limit refusal must read exactly as the database
 * trigger's sentence.
 */
export const fmtDate = (iso: string | null | undefined) =>
  iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}.` : '—'

/**
 * The section's totals, one per currency the tranches are in.
 *
 * A EUR line and an RSD line cannot be added without a rate, and this section
 * has no business choosing one: the page's overview converts at the day's NBS
 * rate. Here each currency is totalled on its own and the totals are listed.
 */
export function summariseByCurrency(
  credits: RevolvingCredit[], resets: Record<string, RateReset[]>,
  movements: MovementsByCredit,
): { currency: string; principal: number; interest: number | null; unpriced: number }[] {
  const groups = new Map<string, RevolvingCredit[]>()
  for (const c of credits) {
    const cur = (c.currency || 'RSD').toUpperCase()
    if (!groups.has(cur)) groups.set(cur, [])
    groups.get(cur)!.push(c)
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, cs]) => ({ currency, ...summarise(cs, resets, movements) }))
}

const thisMonth = () => new Date().toISOString().slice(0, 7)
const today = () => new Date().toISOString().slice(0, 10)

const daysUntil = (d: string) =>
  Math.ceil((new Date(d).getTime() - new Date().getTime()) / 86400000)

const inp: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', fontFamily: "'Inter', sans-serif",
  fontSize: '13px', padding: '9px 12px', border: '1px solid var(--ink-a08)',
  borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none',
}

/** Every credit's movements, by credit id. A credit with none has no key. */
export type MovementsByCredit = Record<string, CreditMovement[]>

/**
 * The one way a tranche is priced, so that the section, the page's headline,
 * its charts and the generate button cannot each have their own answer.
 *
 * A tranche was priced from `principal_amount` as a flat balance here while
 * `recordCreditMovement` priced it from the ledger, and pressing the generate
 * button after a repayment would have overwritten the ledger's schedule with
 * the flat one. Everything that asks "what does this line cost" now builds its
 * question here.
 *
 * `movements` is what makes a line repaid to zero read as priced and owing
 * nothing: without it `buildSchedule` sees a principal of 0 and no movements and
 * answers null — "unpriced" — about a line that is fully priced and free.
 *
 * Both the principal and the divisor can arrive as text, being `numeric` and
 * `integer` columns read by a client that does not always convert them.
 */
export function scheduleRequestFor(
  c: RevolvingCredit,
  resets: RateReset[],
  movements: CreditMovement[],
  fromMonth: string = thisMonth(),
): ScheduleRequest {
  return {
    principal: Number(c.principal_amount) || 0,
    margin: c.rate_margin,
    resets,
    fromMonth,
    maturity: c.maturity_date || '',
    billingDay: Number((c.disbursement_date || '').slice(8, 10)) || undefined,
    movements,
    dayCount: c.day_count == null ? 365 : Number(c.day_count),
  }
}

/**
 * What one tranche is worth to the totals at the top of the page.
 *
 * `movements` is required rather than defaulted: a caller that leaves it out
 * does not get an error, it gets every repaid line priced as "not known" and a
 * `≥` on a headline that has no doubt in it.
 */
export function summarise(
  credits: RevolvingCredit[], resets: Record<string, RateReset[]>,
  movements: MovementsByCredit,
): { principal: number; interest: number | null; unpriced: number } {
  let principal = 0
  let interest: number | null = 0
  let unpriced = 0

  for (const c of credits) {
    const owed = outstandingOf(
      scheduleRequestFor(c, resets[c.id] || [], movements[c.id] || []))
    principal += owed.principal
    if (owed.interest === null) {
      // One unpriced line makes the interest total unknown. Adding the priced
      // ones and calling it the total would understate the obligation by
      // whatever this line costs, which is the direction that flatters.
      unpriced += 1
      interest = null
    } else if (interest !== null) {
      interest += owed.interest
    }
  }

  return {
    principal: Math.round(principal * 100) / 100,
    interest: interest === null ? null : Math.round(interest * 100) / 100,
    unpriced,
  }
}

// ═══ The section ═════════════════════════════════════════════════════════════

export default function RevolvingCredits({ credits, movements, sefLinks, onRefresh, onEdit, onRecordDrawdown }: {
  credits: RevolvingCredit[]
  /**
   * What each line has drawn and repaid, read ONCE by the page.
   *
   * The page's headline, its charts and this section price from the same rows
   * because they are the same rows. A read of its own here would be a second
   * cache and a second failure flag, and one of two reads failing prices one
   * half of the screen from the ledger and the other from the mirrored column.
   * It is also the one place the read has to be paged.
   */
  movements: MovementsByCredit
  /** The SEF interest invoices linked to the tranches' instalments, read by the page. */
  sefLinks?: TrancheSefLink[]
  onRefresh: () => void
  /**
   * Open the tranche itself for correction.
   *
   * The page owns that dialog, because it edits every column of `credits` and
   * only half of them are on `RevolvingCredit` — the principal, the margin
   * and the maturity are here, the annuity fields are not.
   */
  onEdit?: (credit: RevolvingCredit) => void
  /**
   * Record a drawdown on this line. A drawdown is money arriving in an
   * account, so it is entered as a real transaction: the page sends it to
   * Transakcije, and this section imports no dialog of its own (Mintflow
   * 77b6464). Absent, the button is not offered -- outside a router there is
   * nowhere to send it.
   */
  onRecordDrawdown?: (credit: RevolvingCredit) => void
}) {
  const [resets, setResets] = useState<Record<string, RateReset[]>>({})
  const [openId, setOpenId] = useState<string | null>(null)
  const [extending, setExtending] = useState<RevolvingCredit | null>(null)
  const [pricing, setPricing] = useState<RevolvingCredit | null>(null)

  const loadResets = useCallback(async () => {
    const ids = credits.map(c => c.id)
    if (ids.length === 0) { setResets({}); return }
    const { data } = await supabase
      .from('credit_rate_resets')
      .select('credit_id, effective_from, reference_rate')
      .in('credit_id', ids)
      .order('effective_from')
    const by: Record<string, RateReset[]> = {}
    for (const r of (data || []) as any[]) {
      ;(by[r.credit_id] ||= []).push({
        effective_from: r.effective_from,
        reference_rate: Number(r.reference_rate),
      })
    }
    setResets(by)
  }, [credits])

  useEffect(() => { loadResets() }, [loadResets])

  // The principal is what each line owes ON THE LEDGER, the same figure its
  // own card prints, and not the mirrored column: a header and a card that
  // read two sources are two answers to one question.
  const totals = useMemo(
    () => summariseByCurrency(credits, resets, movements), [credits, resets, movements])

  if (credits.length === 0) return null

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '14px' }}>
        <div style={{ flex: 1 }} />
        <div style={{ fontSize: '11px', color: 'var(--text-2)' }}>
          {countOf(credits.length, 'tranša', 'tranše', 'tranši')} ·{' '}
          {totals.map((t, i) => (
            <React.Fragment key={t.currency}>
              {i > 0 && ' · '}
              <strong style={{ color: 'var(--text-1)' }}>{fmtInCompact(t.principal, t.currency)}</strong> preostala glavnica
              {t.interest === null
                ? <span style={{ color: 'var(--amber)' }}> · kamata nije obračunata</span>
                : <> · {fmtInCompact(t.interest, t.currency)} kamate do dospeća</>}
            </React.Fragment>
          ))}
        </div>
      </div>

      {credits.map(c => (
        <Tranche
          key={c.id}
          credit={c}
          resets={resets[c.id] || []}
          movements={movements[c.id] || []}
          sefLinks={(sefLinks || []).filter(l => l.creditId === c.id)}
          open={openId === c.id}
          onToggle={() => setOpenId(openId === c.id ? null : c.id)}
          onExtend={() => setExtending(c)}
          onPrice={() => setPricing(c)}
          onEdit={onEdit ? () => onEdit(c) : undefined}
          onRecordDrawdown={onRecordDrawdown ? () => onRecordDrawdown(c) : undefined}
          onRefresh={() => { onRefresh(); loadResets() }}
        />
      ))}

      {extending && (
        <ExtendDialog credit={extending}
          onClose={() => setExtending(null)}
          onSaved={() => { setExtending(null); onRefresh() }} />
      )}
      {pricing && (
        <RateDialog credit={pricing}
          onClose={() => setPricing(null)}
          onSaved={() => { setPricing(null); loadResets() }} />
      )}
    </div>
  )
}

// ── One tranche ─────────────────────────────────────────────────────────────

function Tranche({ credit, resets, movements, sefLinks, open, onToggle, onExtend, onPrice, onEdit, onRecordDrawdown, onRefresh }: {
  credit: RevolvingCredit
  resets: RateReset[]
  movements: CreditMovement[]
  sefLinks: TrancheSefLink[]
  open: boolean
  onToggle: () => void
  onExtend: () => void
  onPrice: () => void
  onEdit?: () => void
  onRecordDrawdown?: () => void
  onRefresh: () => void
}) {
  const [history, setHistory] = useState<any[]>([])
  const [existing, setExisting] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  // The same request the movement path prices from — see `scheduleRequestFor`.
  const request = scheduleRequestFor(credit, resets, movements)
  const rate = rateOn(credit.rate_margin, resets, today())
  const schedule = revolvingSchedule(request)
  const owed = outstandingOf(request)
  const monthly = schedule.find(r => r.principal_amount === 0)?.interest_amount ?? null

  /**
   * What falls due on the maturity day: the ledger's balance then, which is not
   * what is owed today for a line that will be repaid or drawn on before it.
   * Without a maturity there is no day to ask about — and asking about '' would
   * read every movement as later than it and answer zero, a line "owing
   * nothing" because its date was never entered.
   */
  const atMaturity = credit.maturity_date && movements.length > 0
    ? balanceOn(movements, credit.maturity_date)
    : owed.principal

  // The limit, what is drawn, and what is left — all from the same balance the
  // card's own "Preostala glavnica" is. Nothing is shown for a line without a
  // limit.
  const limit = credit.credit_limit === null || credit.credit_limit === undefined
    ? null : Number(credit.credit_limit)
  const drawn = movements.length > 0 ? balanceOn(movements, today()) : owed.principal
  const available = limit === null ? null
    : movements.length > 0
      ? availableOn(movements, limit, today())
      : Math.round((limit - drawn) * 100) / 100

  const days = credit.maturity_date ? daysUntil(credit.maturity_date) : null
  const soon = days !== null && days <= 60

  useEffect(() => {
    if (!open) return
    supabase.from('credit_extensions')
      .select('extended_on, previous_maturity, new_maturity, reason')
      .eq('credit_id', credit.id).order('extended_on', { ascending: false })
      .then(({ data }) => setHistory(data || []))
    supabase.from('credit_installments')
      .select('id', { count: 'exact', head: true })
      .eq('credit_id', credit.id).eq('status', 'outstanding')
      .then(({ count }) => setExisting(count ?? 0))
  }, [open, credit.id])

  /**
   * Writes the interest months and the repayment into `credit_installments`.
   *
   * Outstanding rows from this month on are REPLACED, never added to: pressing
   * the button twice, or pressing it again after a rate reset, has to leave
   * one schedule behind rather than two. Rows that carry money — paid, or
   * partly paid — are left exactly where they are: they are what actually
   * happened, and this is a forecast. Which rows those are is
   * `replaceableFrom`'s to say, the same rule recording a movement uses, and
   * the schedule is the ledger's (`scheduleRequestFor`), so pressing this
   * after a repayment cannot put a flat-balance schedule back.
   */
  const generate = async () => {
    if (schedule.length === 0) return
    setBusy(true); setMsg('')

    const written = await rewriteSchedule(supabase, credit.id, schedule, thisMonth())
    setBusy(false)
    if (!written.ok) { setMsg(written.message); return }
    setMsg(
      `Upisano: ${countOf(written.written, 'rata', 'rate', 'rata')}.`
      + (written.monthsHeld.length > 0
        ? ` Za ${written.monthsHeld.map(srMonth).join(', ')} ostaje raniji iznos: tu stoji delimično plaćena rata.`
        : ''))
    onRefresh()
  }

  return (
    <div style={{
      background: 'var(--surface)', border: '1px solid var(--ink-a06)',
      borderLeft: `2.5px solid ${soon ? 'var(--amber)' : 'var(--periwinkle)'}`,
      borderRadius: '12px', marginBottom: '10px', overflow: 'hidden',
    }}>
      <div onClick={onToggle}
        style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr 1fr 1fr 1fr auto', gap: '14px', alignItems: 'center', padding: '16px 20px', cursor: 'pointer' }}>
        <div>
          <div style={{ fontSize: '14px', color: 'var(--text-strong)', fontWeight: 500 }}>{credit.name}</div>
          <div style={{ fontSize: '11px', color: 'var(--text-2)', marginTop: '3px' }}>
            {credit.bank}
            {credit.disbursement_date && ` · povučeno ${fmtDate(credit.disbursement_date)}`}
          </div>
        </div>

        {/* The net of the movements, not the draw: a line that has been repaid
            in part owes less than it was drawn for, and this is what it owes. */}
        <Cell label="Preostala glavnica" value={fmtIn(owed.principal, credit.currency)} />

        <Cell label="Kamatna stopa"
          value={rate === null ? '—' : `${rate.toFixed(2)}%`}
          sub={credit.rate_description || credit.reference_rate_name || ''}
          warn={rate === null} />

        <Cell label="Kamata mesečno"
          value={monthly === null ? '—' : fmtIn(monthly, credit.currency)}
          sub={monthly === null ? 'unesite referentnu stopu' : ''}
          warn={monthly === null} />

        <Cell label="Dospeće"
          value={fmtDate(credit.maturity_date)}
          sub={days === null ? '' : days < 0 ? `kasni ${countOf(-days, 'dan', 'dana', 'dana')}` : `za ${countOf(days, 'dan', 'dana', 'dana')}`}
          warn={soon} />

        <div style={{ fontSize: '11px', color: 'var(--text-2)' }}>{open ? '▼' : '▶'}</div>

        {limit !== null && available !== null && (
          <div style={{ gridColumn: '1 / -1', display: 'flex', gap: '28px', paddingTop: '12px', borderTop: '1px solid var(--ink-a05)' }}>
            <Cell label="Limit" value={fmtIn(limit, credit.currency)} />
            <Cell label="Povučeno" value={fmtIn(drawn, credit.currency)} />
            <Cell label="Raspoloživo" value={fmtIn(available, credit.currency)} warn={available < 0} />
          </div>
        )}
      </div>

      {open && (
        <div style={{ borderTop: '1px solid var(--ink-a06)', padding: '16px 20px', background: 'var(--surface-deep)' }}>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '14px' }}>
            <button onClick={onPrice} style={btn('var(--blue)')}>
              {rate === null ? 'Unesi referentnu stopu' : 'Unesi promenu kamatne stope'}
            </button>
            <button onClick={onExtend} style={btn('var(--periwinkle)')}>Produži dospeće</button>
            {/* A closed line can no longer be drawn on: the dialog would refuse it. */}
            {onRecordDrawdown && credit.status === 'active' && (
              <button onClick={onRecordDrawdown} style={btn('var(--blue)')}
                title="Otvara novu transakciju u Glavnoj knjizi kao povlačenje sa ove linije">
                Evidentiraj povlačenje
              </button>
            )}
            {/* The tranche itself: principal, margin, benchmark name, dates.
                A reset prices a period; this corrects what the line IS. */}
            {onEdit && (
              <button onClick={onEdit} style={btn('var(--text-2)')}
                title="Ispravi sam kredit — glavnicu, maržu, referentnu stopu, datume">
                Izmeni kredit
              </button>
            )}
            <button onClick={generate} disabled={busy || schedule.length === 0}
              title={schedule.length === 0
                ? 'Kredit još nema kamatnu stopu, pa nema kamate za plan otplate'
                : 'Upiši mesečne kamate i otplatu glavnice u plan otplate'}
              style={{ ...btn('var(--green)'), opacity: busy || schedule.length === 0 ? 0.45 : 1 }}>
              {busy ? 'Upisivanje…' : 'Napravi plan otplate'}
            </button>
            {msg && <span style={{ fontSize: '11.5px', color: 'var(--text-2)', alignSelf: 'center' }}>{msg}</span>}
          </div>

          <div style={{ fontSize: '11.5px', color: 'var(--text-2)', lineHeight: 1.7, marginBottom: '14px' }}>
            Samo kamata do <strong style={{ color: 'var(--text-1)' }}>{credit.maturity_date ? fmtDate(credit.maturity_date) : 'dospeća'}</strong>
            {atMaturity === 0
              ? <>, kada ništa ne dospeva.</>
              : <>, a zatim se <strong style={{ color: 'var(--text-1)' }}>{fmtIn(atMaturity, credit.currency)}</strong> vraća jednokratno.</>}
            {' '}Duguje se od ovog meseca:{' '}
            <strong style={{ color: 'var(--text-1)' }}>{fmtIn(owed.principal, credit.currency)}</strong> glavnice
            {owed.interest === null
              ? <span style={{ color: 'var(--amber)' }}> i kamata koja još nije obračunata — unesite referentnu stopu da biste je videli</span>
              : <> i <strong style={{ color: 'var(--text-1)' }}>{fmtIn(owed.interest, credit.currency)}</strong> kamate za {countOf(schedule.length, 'mesec', 'meseca', 'meseci')}</>}
            {existing !== null && existing > 0 && (
              <> · <span style={{ color: 'var(--amber)' }}>{countOf(existing, 'neplaćena rata', 'neplaćene rate', 'neplaćenih rata')} već {plural(existing, 'postoji', 'postoje', 'postoji')} u planu otplate — novi plan zamenjuje rate od ovog meseca nadalje</span></>
            )}
          </div>

          <MovementList movements={movements} currency={credit.currency}
            outstanding={owed.principal} onDate={today()} />

          {/* The bank's SEF interest invoices, linked to this line's
              instalments from the SEF inbox. Nothing here is in P&L. */}
          {sefLinks.length > 0 && (
            <div style={{ marginBottom: '14px' }}>
              <div style={{ fontSize: '10px', color: 'var(--ink-a28)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: '6px' }}>
                SEF fakture kamate
              </div>
              {sefLinks.map(l => (
                <div key={l.link.inboxId} style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '11.5px', color: 'var(--text-2)', lineHeight: 1.8 }}>
                  <span>{`#${l.installmentNo} · dospeva ${fmtDate(l.dueDate)}`}</span>
                  <SefLinkChips links={[l.link]} />
                </div>
              ))}
            </div>
          )}

          {history.length > 0 && (
            <div style={{ marginBottom: '6px' }}>
              <div style={{ fontSize: '10px', color: 'var(--ink-a28)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: '6px' }}>
                Produžen {countOf(history.length, 'put', 'puta', 'puta')}
              </div>
              {history.map((h, i) => (
                <div key={i} style={{ fontSize: '11.5px', color: 'var(--text-2)', lineHeight: 1.8 }}>
                  {fmtDate(h.extended_on)}: {fmtDate(h.previous_maturity)} → <strong style={{ color: 'var(--text-1)' }}>{fmtDate(h.new_maturity)}</strong>
                  {h.reason ? ` · ${h.reason}` : ''}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── What moved ──────────────────────────────────────────────────────────────

/**
 * The line's movements, oldest first, each with the balance at the close of its
 * day.
 *
 * The balance beside each row comes from `balanceSeries` and the figure under
 * the list is the same `outstanding` the card prints — both are the ledger's
 * own arithmetic, so the list cannot add up to something the card does not say.
 * A movement dated after today is in the list and not in that figure, and is
 * marked, because the one case where the two could differ should not have to be
 * worked out by the reader.
 *
 * An empty list says so: nothing on screen reads as "not loaded".
 */
function MovementList({ movements, currency, outstanding, onDate }: {
  movements: CreditMovement[]; currency: string; outstanding: number; onDate: string
}) {
  const rows = useMemo(() => {
    const sorted = [...movements].sort((a, b) =>
      a.moved_on.localeCompare(b.moved_on)
      // A draw before a repayment on the same day, so a day's rows never show
      // the line going below what it was drawn for.
      || (a.kind === b.kind ? 0 : a.kind === 'draw' ? -1 : 1))
    const balances = balanceSeries(sorted, sorted.map(m => m.moved_on))
    return sorted.map((m, i) => ({ m, balance: balances[i] }))
  }, [movements])

  const head: React.CSSProperties = {
    padding: '7px 12px', fontSize: '10px', fontWeight: 600, color: 'var(--ink-a25)',
    textTransform: 'uppercase', letterSpacing: '0.08em', borderBottom: '1px solid var(--ink-a06)',
    whiteSpace: 'nowrap',
  }
  const cell: React.CSSProperties = { padding: '7px 12px', fontSize: '12px', color: 'var(--text-1)' }
  const money: React.CSSProperties = { ...cell, textAlign: 'right', fontFamily: "'Inter',sans-serif", fontVariantNumeric: 'tabular-nums' }

  return (
    <div style={{ marginBottom: '14px' }}>
      <div style={{ fontSize: '10px', color: 'var(--ink-a28)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: '6px' }}>
        Povučeno i vraćeno
      </div>
      {rows.length === 0 ? (
        <div style={{ fontSize: '11.5px', color: 'var(--text-2)' }}>
          Na ovoj liniji nema upisanih kretanja.
        </div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: 'var(--surface-deep)' }}>
              <th style={{ ...head, textAlign: 'left' }}>Datum</th>
              <th style={{ ...head, textAlign: 'left' }}>Kretanje</th>
              <th style={{ ...head, textAlign: 'right' }}>{`Iznos (${(currency || 'RSD').toUpperCase()})`}</th>
              <th style={{ ...head, textAlign: 'right' }} title="Koliko je linija dugovala na kraju tog dana">Stanje</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ m, balance }, i) => (
              <tr key={m.id ?? i} style={{ borderBottom: '0.5px solid var(--ink-a03)' }}>
                <td style={cell}>
                  {fmtDate(m.moved_on)}
                  {m.moved_on > onDate && (
                    <span style={{ marginLeft: '6px', fontSize: '10px', color: 'var(--amber)' }}>posle današnjeg dana — još se ne računa</span>
                  )}
                </td>
                <td style={{ ...cell, color: m.kind === 'draw' ? 'var(--blue)' : 'var(--green)' }}>
                  {m.kind === 'draw' ? 'Povlačenje' : 'Povraćaj glavnice'}
                </td>
                <td style={money}>{fmtIn(Number(m.amount), currency)}</td>
                <td style={money}>{fmtIn(balance, currency)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr style={{ background: 'var(--surface-deep)' }}>
              <td style={{ ...cell, fontWeight: 600 }} colSpan={3}>Preostala glavnica danas</td>
              <td style={{ ...money, fontWeight: 600 }}>{fmtIn(outstanding, currency)}</td>
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  )
}

const Cell = ({ label, value, sub, warn }: {
  label: string; value: string; sub?: string; warn?: boolean
}) => (
  <div>
    <div style={{ fontSize: '9.5px', color: 'var(--ink-a28)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: '4px' }}>{label}</div>
    <div style={{ fontFamily: "'Inter',sans-serif", fontVariantNumeric: 'tabular-nums', fontSize: '13.5px', color: warn ? 'var(--amber)' : 'var(--text-1)' }}>{value}</div>
    {sub && <div style={{ fontSize: '10px', color: 'var(--ink-a25)', marginTop: '2px' }}>{sub}</div>}
  </div>
)

const btn = (colour: string): React.CSSProperties => ({
  fontFamily: "'Inter', sans-serif", fontSize: '12px', fontWeight: 600,
  padding: '7px 14px', borderRadius: '8px', border: `1px solid ${withAlpha(colour, '26.67%')}`,
  background: withAlpha(colour, '10.2%'), color: colour, cursor: 'pointer',
})

// ── Rolling the maturity ────────────────────────────────────────────────────

function ExtendDialog({ credit, onClose, onSaved }: {
  credit: RevolvingCredit; onClose: () => void; onSaved: () => void
}) {
  const [to, setTo] = useState(
    credit.maturity_date ? defaultMaturity(credit.maturity_date) : '')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const save = async () => {
    if (!to) { setError('Izaberite novi datum dospeća.'); return }
    if (credit.maturity_date && to <= credit.maturity_date) {
      setError('Novo dospeće mora biti posle trenutnog. Da biste skratili kredit, zatvorite ga i unesite otplatu.')
      return
    }
    setSaving(true); setError('')

    // The history row first. If the update fails afterwards the ledger shows a
    // roll that did not take, which is visible and fixable; the other order
    // leaves a maturity nobody can account for.
    const { error: logErr } = await supabase.from('credit_extensions').insert({
      credit_id: credit.id,
      extended_on: today(),
      previous_maturity: credit.maturity_date,
      new_maturity: to,
      reason: reason.trim() || null,
    })
    if (logErr) { setError(logErr.message); setSaving(false); return }

    const { ok, message } = await runWrite('Produženje dospeća',
      supabase.from('credits').update({ maturity_date: to, last_payment_date: to }).eq('id', credit.id))
    setSaving(false)
    if (!ok) { setError(message); return }
    onSaved()
  }

  return (
    <Dialog kicker="Revolving" title="Produženje dospeća" onClose={onClose}>
      {error && <Problem>{error}</Problem>}
      <Field label="Trenutno dospeće">
        <div style={{ ...inp, background: 'transparent', color: 'var(--text-2)' }}>
          {fmtDate(credit.maturity_date)}
        </div>
      </Field>
      <Field label="Novo dospeće *">
        <input type="date" style={inp} value={to} onChange={e => setTo(e.target.value)} />
      </Field>
      <Field label="Razlog">
        <input style={inp} placeholder="npr. produžen za još godinu dana" value={reason} onChange={e => setReason(e.target.value)} />
      </Field>
      <div style={{ fontSize: '11.5px', color: 'var(--text-2)', lineHeight: 1.6, marginBottom: '16px' }}>
        Produženje se beleži, a ne samo primenjuje, pa se uvek vidi koliko je puta
        ovaj kredit produžen. Posle toga ponovo napravite plan otplate da bi kamata
        bila obračunata do novog datuma.
      </div>
      <Actions onClose={onClose} onSave={save} saving={saving} label="Produži" />
    </Dialog>
  )
}

// ── Recording a benchmark ───────────────────────────────────────────────────

function RateDialog({ credit, onClose, onSaved }: {
  credit: RevolvingCredit; onClose: () => void; onSaved: () => void
}) {
  /**
   * WHICH FIGURE IS BEING TYPED.
   *
   * The bank quotes a line two ways. The loan agreement says "3M EURIBOR plus
   * 2.95%", and the statement says "5.35%". Both describe the same month, and
   * until now only the first could be entered — so reading the all-in rate off
   * a statement meant subtracting the margin by hand before typing it, which
   * is arithmetic done in the one place nothing checks it.
   *
   * Either may be typed now. What is STORED is the benchmark either way: that
   * is the half that moves, the margin belongs to the credit, and a reset that
   * recorded the total would be wrong the moment the margin was corrected.
   */
  const [mode, setMode] = useState<'benchmark' | 'allin'>('benchmark')
  const [rate, setRate] = useState('')
  const [from, setFrom] = useState(`${thisMonth()}-01`)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const margin = credit.rate_margin
  const typed = parseFloat(rate.replace(',', '.'))
  const benchmark = benchmarkFrom(typed, mode, margin)
  const allIn = benchmark === null || margin == null ? null : round6(benchmark + margin)

  const save = async () => {
    const why = whyNotPriceable(typed, mode, margin, from)
    if (why) { setError(why); return }
    setSaving(true); setError('')
    const { ok, message } = await runWrite('Unos promene kamatne stope',
      supabase.from('credit_rate_resets').insert({
        credit_id: credit.id,
        effective_from: from,
        reference_rate: benchmark,
        note: note.trim() || null,
      }))
    setSaving(false)
    if (!ok) { setError(message); return }
    onSaved()
  }

  return (
    <Dialog kicker="Revolving" title="Promena kamatne stope" onClose={onClose}>
      {error && <Problem>{error}</Problem>}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
        {([
          ['benchmark', `Samo ${credit.reference_rate_name || 'referentna stopa'}`],
          ['allin', 'Ukupna kamatna stopa'],
        ] as const).map(([m, label]) => (
          <button key={m} type="button" onClick={() => setMode(m)}
            style={{
              flex: 1, cursor: 'pointer', borderRadius: '9px', padding: '8px 12px',
              fontFamily: "'Inter', sans-serif", fontSize: '12px', fontWeight: 600,
              border: `1px solid ${mode === m ? 'var(--blue)' : 'var(--ink-a08)'}`,
              background: mode === m ? 'var(--blue-a12)' : 'transparent',
              color: mode === m ? 'var(--blue)' : 'var(--text-2)',
            }}>
            {label}
          </button>
        ))}
      </div>
      <Field label={mode === 'benchmark'
        ? `${credit.reference_rate_name || 'Referentna stopa'} (%) *`
        : 'Ukupna stopa, sa maržom (%) *'}>
        <input style={inp} placeholder={mode === 'benchmark' ? 'npr. 2,4' : 'npr. 5,35'}
          value={rate} onChange={e => setRate(e.target.value)} />
      </Field>
      <Field label="Važi od *">
        <input type="date" style={inp} value={from} onChange={e => setFrom(e.target.value)} />
      </Field>
      <Field label="Napomena">
        <input style={inp} placeholder="npr. promena za 4. kvartal" value={note} onChange={e => setNote(e.target.value)} />
      </Field>
      <div style={{ fontSize: '11.5px', color: 'var(--text-2)', lineHeight: 1.6, marginBottom: '16px' }}>
        Marža <strong style={{ color: 'var(--text-1)' }}>{margin ?? '—'}%</strong>
        {benchmark !== null && (
          <> · referentna stopa <strong style={{ color: 'var(--text-1)' }}>{benchmark.toFixed(2)}%</strong></>
        )}
        {allIn !== null && <> · ukupno <strong style={{ color: 'var(--text-1)' }}>{allIn.toFixed(2)}%</strong></>}.
        {mode === 'allin' && (
          <> {' '}Čuva se referentna stopa — to je deo koji se menja, a promena koja bi
          čuvala ukupnu stopu bila bi pogrešna čim se marža ispravi.</>
        )}
        {margin == null && (
          <span style={{ color: 'var(--amber)' }}> {' '}Za ovaj kredit još nije uneta marža —
          unesite je preko „Izmeni kredit“, inače ukupna stopa ne može da se razdvoji.</span>
        )}
        {' '}Promene se samo dodaju, nikad ne menjaju: mesec koji je već obračunat zadržava
        svoju stopu, a ova važi za mesece od gornjeg datuma nadalje.
      </div>
      <Actions onClose={onClose} onSave={save} saving={saving} label="Sačuvaj" />
    </Dialog>
  )
}

/** Rates are quoted to two or three places; this keeps a subtraction honest. */
const round6 = (n: number) => Math.round(n * 1e6) / 1e6

/**
 * The benchmark to store, from whichever figure was typed.
 *
 * Null when it cannot be known: nothing typed, or an all-in rate on a line
 * whose margin has never been recorded — in which case the split is a guess,
 * and a guess written into the rate history prices every month after it.
 */
export function benchmarkFrom(
  typed: number, mode: 'benchmark' | 'allin', margin: number | null | undefined,
): number | null {
  if (!Number.isFinite(typed)) return null
  if (mode === 'benchmark') return round6(typed)
  if (margin === null || margin === undefined) return null
  // Negative is allowed and is not a mistake: EURIBOR was below zero for
  // years, and an all-in rate under the margin is how that shows up here.
  return round6(typed - margin)
}

/** Why this reset cannot be recorded, or null. */
export function whyNotPriceable(
  typed: number, mode: 'benchmark' | 'allin',
  margin: number | null | undefined, from: string,
): string | null {
  if (!Number.isFinite(typed)) {
    return mode === 'benchmark'
      ? 'Unesite referentnu stopu, npr. 2,4 za 2,4%.'
      : 'Unesite ukupnu kamatnu stopu, npr. 5,35 za 5,35%.'
  }
  if (mode === 'allin' && (margin === null || margin === undefined)) {
    return 'Za ovaj kredit nije uneta marža, pa ukupna stopa ne može da se razdvoji. '
      + 'Unesite maržu preko „Izmeni kredit“ ili unesite samo referentnu stopu.'
  }
  if (!from) return 'Unesite datum od kog stopa važi.'
  return null
}

// ── Dialog furniture ────────────────────────────────────────────────────────

const Dialog = ({ kicker, title, onClose, children }: {
  kicker: string; title: string; onClose: () => void; children: React.ReactNode
}) => (
  <div style={{ position: 'fixed', inset: 0, background: 'var(--shade-a70)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }}
    onClick={e => { if (e.target === e.currentTarget) onClose() }}>
    <div style={{ background: 'var(--surface)', border: '1px solid var(--ink-a10)', borderRadius: '16px', width: '460px', maxWidth: '95vw', boxShadow: '0 24px 60px var(--shade-a70)' }}>
      <div style={{ background: 'var(--surface-deep)', padding: '18px 22px', borderBottom: '1px solid var(--ink-a06)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <div style={{ fontSize: '10px', fontWeight: 600, color: 'var(--periwinkle)', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: '4px' }}>{kicker}</div>
          <div style={{ fontFamily: "'DM Serif Display', Georgia, serif", fontSize: '20px', color: 'var(--text-strong)' }}>{title}</div>
        </div>
        <button onClick={onClose} aria-label="Zatvori"
          style={{ background: 'var(--ink-a05)', border: '1px solid var(--ink-a08)', color: 'var(--text-2)', width: '30px', height: '30px', borderRadius: '8px', cursor: 'pointer', fontSize: '18px' }}>×</button>
      </div>
      <div style={{ padding: '22px' }}>{children}</div>
    </div>
  </div>
)

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div style={{ marginBottom: '16px' }}>
    <div style={{ fontSize: '10px', fontWeight: 600, color: 'var(--text-3)', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: '6px' }}>{label}</div>
    {children}
  </div>
)

const Problem = ({ children }: { children: React.ReactNode }) => (
  <div style={{ background: 'var(--red-a10)', border: '1px solid var(--red-a30)', borderRadius: '8px', padding: '10px 14px', fontSize: '12px', color: 'var(--red)', marginBottom: '16px' }}>
    {children}
  </div>
)

const Actions = ({ onClose, onSave, saving, label }: {
  onClose: () => void; onSave: () => void; saving: boolean; label: string
}) => (
  <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
    <button onClick={onClose} style={{ fontFamily: "'Inter',sans-serif", fontSize: '13px', padding: '8px 16px', borderRadius: '8px', border: '1px solid var(--ink-a08)', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer' }}>Otkaži</button>
    <button onClick={onSave} disabled={saving}
      style={{ fontFamily: "'Inter',sans-serif", fontSize: '13px', fontWeight: 600, padding: '8px 18px', borderRadius: '8px', border: 'none', background: 'var(--periwinkle)', color: 'var(--on-accent)', cursor: 'pointer', opacity: saving ? 0.6 : 1 }}>
      {saving ? 'Čuvanje…' : label}
    </button>
  </div>
)
