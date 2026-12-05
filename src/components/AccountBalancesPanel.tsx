import React, { useEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { fmtNum } from '../utils/formatters'
import { formatAccount } from '../services/bankCodes'
import { isIsoDate, loadBooksStart, srDate } from '../services/sef/archiveClient'
import { belgradeToday } from '../utils/today'
import {
  bankSays, currencyTotals, dayBefore, lastStatementText, loadAccountBalances, loadAccountDaily, openingCheck,
  statementsWithoutAccountText,
  type AccountBalanceRow, type AccountDay, type BankWithoutAccount,
} from '../services/accountBalances'

// "Stanje po računima" at the top of the cash flow page (spec 2026-11-30 §4).
//
// Every figure comes from the balance functions (services/accountBalances.ts),
// which sum `statement_lines` in the database: opening the panel asks
// `books_start` once and the balances once (two functions in parallel), a new
// day asks the balances again, and the daily view asks `account_daily` for one
// account. Nothing here reads `transactions` or the statement history.

type Loaded = { rows: AccountBalanceRow[]; banksWithoutAccounts: BankWithoutAccount[] }

const GREEN = 'var(--green)'
const RED = 'var(--red)'

export default function AccountBalancesPanel({ companyIds }: { companyIds: string[] }) {
  const key = companyIds.join(',')
  // `on` is the day the figures are for; `typed` is what the date field holds.
  // A typed value that is not a whole date, or lies before the opening day,
  // never reaches the server: `on` keeps the last valid day and a note says so.
  const [on, setOn] = useState(() => belgradeToday())
  const [typed, setTyped] = useState(on)
  // undefined while it is read; null when it is not set.
  const [booksStart, setBooksStart] = useState<string | null | undefined>(undefined)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [days, setDays] = useState<AccountDay[] | null>(null)
  const [daysError, setDaysError] = useState('')
  const balancesAsk = useRef(0)
  const daysAsk = useRef(0)

  // Books start belongs to the whole database, not to a company: read once.
  useEffect(() => {
    let live = true
    loadBooksStart(supabase as any)
      .then(bs => { if (live) setBooksStart(bs) })
      // The loader's message is already a whole sentence.
      .catch(e => { if (live) { setBooksStart(null); setError(e instanceof Error ? e.message : String(e)) } })
    return () => { live = false }
  }, [])

  // Another set of companies: no rows of the previous ones while the new ones
  // are read, and no daily view of an account that may not be among them.
  useEffect(() => { setLoaded(null); setOpenId(null) }, [key])

  useEffect(() => {
    if (!booksStart || !isIsoDate(on) || key === '') return
    const ask = ++balancesAsk.current
    // No figures of the previous day under the new one while it is read.
    setLoaded(null)
    loadAccountBalances(supabase, key.split(','), on)
      .then(r => { if (ask === balancesAsk.current) { setLoaded(r); setError('') } })
      .catch(e => {
        if (ask === balancesAsk.current) setError(`Stanje po računima nije učitano: ${e instanceof Error ? e.message : String(e)}`)
      })
  }, [booksStart, on, key])

  useEffect(() => {
    if (!openId || !booksStart || !isIsoDate(on)) return
    const ask = ++daysAsk.current
    setDays(null)
    setDaysError('')
    loadAccountDaily(supabase, openId, on)
      .then(d => { if (ask === daysAsk.current) setDays(d) })
      .catch(e => { if (ask === daysAsk.current) setDaysError(e instanceof Error ? e.message : String(e)) })
  }, [openId, booksStart, on])

  if (key === '') return null

  const firstDay = booksStart ? dayBefore(booksStart) : null
  const pickDay = (value: string) => {
    setTyped(value)
    if (isIsoDate(value) && firstDay && value >= firstDay) setOn(value)
  }
  const typedNote = !firstDay || typed === on ? null
    : !isIsoDate(typed) ? `Datum nije potpun. Prikazano je stanje na dan ${srDate(on)}.`
    : typed < firstDay ? `Stanje po računima počinje ${srDate(firstDay)} (početno stanje). Prikazano je stanje na dan ${srDate(on)}.`
    : null

  const header = (withDate: boolean) => (
    <>
      <div style={s.head}>
        <div style={{ ...s.sectionLabel, marginBottom: 0 }}>Stanje po računima</div>
        {withDate && firstDay && (
          <label style={s.dateLabel}>
            Stanje na dan:
            <input type="date" style={s.dateInput} value={typed} min={firstDay}
              onChange={e => pickDay(e.target.value)} />
          </label>
        )}
      </div>
      {withDate && typedNote && <div style={{ ...s.note, color: 'var(--amber)', marginBottom: '10px' }}>{typedNote}</div>}
    </>
  )

  if (booksStart === null && !error) {
    return (
      <div style={s.panel}>
        {header(false)}
        <div style={s.note}>Početak knjiga nije podešen, pa se stanja po računima ne računaju. Podesite ga u Podešavanjima → SEF.</div>
      </div>
    )
  }

  if (error) {
    return (
      <div style={s.panel}>
        {header(true)}
        <div style={{ ...s.note, color: RED }}>{error}</div>
      </div>
    )
  }

  if (!booksStart || !loaded) {
    return (
      <div style={s.panel}>
        {header(true)}
        <div style={s.note}>Učitavanje…</div>
      </div>
    )
  }

  const { rows, banksWithoutAccounts } = loaded
  const openingDay = dayBefore(booksStart)
  const totals = currencyTotals(rows)
  const openRow = openId ? rows.find(r => r.company_account_id === openId) ?? null : null
  const right = { textAlign: 'right' as const }

  return (
    <div style={s.panel}>
      {header(true)}

      {rows.length === 0 ? (
        <div style={s.note}>Firma nema račune u Podešavanjima → Profili firmi → Tekući računi.</div>
      ) : (
        <div style={{ ...s.tableWrap, overflowX: 'auto' as const }}>
          <table style={s.table}>
            <thead>
              <tr style={s.theadRow}>
                <th style={s.th}>Banka</th>
                <th style={s.th}>Račun</th>
                <th style={s.th}>Val.</th>
                <th style={{ ...s.th, ...right }}>{`Početno ${srDate(openingDay).slice(0, 5)}`}</th>
                <th style={{ ...s.th, ...right }}>Prilivi</th>
                <th style={{ ...s.th, ...right }}>Odlivi</th>
                <th style={{ ...s.th, ...right }}>Stanje</th>
                <th style={s.th}>Poslednji izvod</th>
                <th style={s.th}>Banka kaže</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const says = bankSays(r)
                const check = openingCheck(r)
                const isOpen = r.company_account_id === openId
                return (
                  <tr key={r.company_account_id} style={{ ...s.dataRow, cursor: 'pointer', background: isOpen ? 'var(--surface-2)' : undefined }}
                    onClick={() => setOpenId(isOpen ? null : r.company_account_id)}>
                    <td style={s.td}>{r.bank_id ? r.bank_name : `${r.bank_name} · nije povezan sa bankom iz uvoza`}</td>
                    <td style={{ ...s.td, whiteSpace: 'nowrap' as const }}>
                      {/* The keyboard's way in: a button opens and closes the
                          daily view (Enter, Space); its click reaches the row's
                          handler, so the mouse may click anywhere on the row. */}
                      <button type="button" style={s.account} aria-expanded={isOpen}>{formatAccount(r.account_number)}</button>
                    </td>
                    <td style={s.td}>{r.currency}</td>
                    {r.opening_set ? (
                      <td style={{ ...s.td, ...right }}>{fmtNum(r.opening_balance)}</td>
                    ) : (
                      <td style={{ ...s.td, ...right, color: RED }}>početno stanje nije uneto</td>
                    )}
                    <td style={{ ...s.td, ...right, color: GREEN }}>{fmtNum(r.inflow)}</td>
                    <td style={{ ...s.td, ...right, color: RED }}>{fmtNum(r.outflow)}</td>
                    <td style={{ ...s.td, ...right, fontWeight: 500 }}>{r.opening_set ? fmtNum(r.balance) : '—'}</td>
                    <td style={{ ...s.td, whiteSpace: 'nowrap' as const }}>{lastStatementText(r)}</td>
                    <td style={s.td}>
                      <div style={{ color: says.startsWith('✓') ? GREEN : says.startsWith('razlika') ? RED : undefined }}>{says}</div>
                      {check && <div style={{ color: RED, fontSize: '11px', marginTop: '2px' }}>{check}</div>}
                    </td>
                  </tr>
                )
              })}
              {totals.map(t => (
                <tr key={t.currency} style={s.subTotalRow}>
                  <td style={s.subTotalCell} colSpan={3}>
                    {`Ukupno ${t.currency}${t.excluded > 0 ? ` — nije uključeno računa bez početnog stanja: ${t.excluded}` : ''}`}
                  </td>
                  <td style={{ ...s.subTotalCell, ...right }}>{fmtNum(t.opening)}</td>
                  <td style={{ ...s.subTotalCell, ...right }}>{fmtNum(t.inflow)}</td>
                  <td style={{ ...s.subTotalCell, ...right }}>{fmtNum(t.outflow)}</td>
                  <td style={{ ...s.subTotalCell, ...right }}>{fmtNum(t.balance)}</td>
                  <td style={s.subTotalCell} colSpan={2} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {openRow && (
        <div style={{ marginTop: '14px' }}>
          <div style={s.head}>
            <div style={{ ...s.sectionLabel, marginBottom: 0 }}>{`Dnevni pregled — ${openRow.bank_name} ${formatAccount(openRow.account_number)}`}</div>
            <button type="button" style={s.close} onClick={() => setOpenId(null)}>Zatvori</button>
          </div>
          <div style={{ ...s.tableWrap, overflowX: 'auto' as const }}>
            <table style={s.table}>
              <thead>
                <tr style={s.theadRow}>
                  <th style={s.th}>Dan</th>
                  <th style={s.th}>Izvod</th>
                  <th style={{ ...s.th, ...right }}>Prilivi</th>
                  <th style={{ ...s.th, ...right }}>Odlivi</th>
                  <th style={{ ...s.th, ...right }}>Stanje</th>
                </tr>
              </thead>
              <tbody>
                <tr style={s.dataRow}>
                  <td style={s.td}>{srDate(openingDay)}</td>
                  <td style={s.td}>Početno stanje</td>
                  <td style={{ ...s.td, ...right }}>—</td>
                  <td style={{ ...s.td, ...right }}>—</td>
                  <td style={{ ...s.td, ...right }}>{openRow.opening_set ? fmtNum(openRow.opening_balance) : 'nije uneto'}</td>
                </tr>
                {daysError ? (
                  <tr style={s.dataRow}><td style={{ ...s.td, color: RED }} colSpan={5}>Dnevni pregled nije učitan: {daysError}</td></tr>
                ) : days === null ? (
                  <tr style={s.dataRow}><td style={{ ...s.td, color: 'var(--text-2)' }} colSpan={5}>Učitavanje…</td></tr>
                ) : days.length === 0 ? (
                  <tr style={s.dataRow}>
                    <td style={{ ...s.td, color: 'var(--text-2)' }} colSpan={5}>{`Nema prometa od ${srDate(booksStart)} do ${srDate(on)}.`}</td>
                  </tr>
                ) : days.map(d => (
                  <tr key={d.day} style={s.dataRow}>
                    <td style={s.td}>{srDate(d.day)}</td>
                    <td style={s.td}>{d.statements ?? '—'}</td>
                    <td style={{ ...s.td, ...right, color: GREEN }}>{fmtNum(d.inflow)}</td>
                    <td style={{ ...s.td, ...right, color: RED }}>{fmtNum(d.outflow)}</td>
                    <td style={{ ...s.td, ...right }}>{d.balance === null ? '—' : fmtNum(d.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {banksWithoutAccounts.length > 0 && (
        <div style={{ ...s.note, marginTop: '10px', color: 'var(--amber)' }}>
          {statementsWithoutAccountText(banksWithoutAccounts)}
        </div>
      )}
    </div>
  )
}

// The cash flow page's own look (CashFlow.tsx `s`), so the panel reads as part of it.
const s: Record<string, React.CSSProperties> = {
  panel: { marginBottom: '1.5rem' },
  head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' as const, marginBottom: '10px' },
  sectionLabel: { fontSize: '11px', fontWeight: '500', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.1em', marginBottom: '10px' },
  dateLabel: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--text-2)' },
  dateInput: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', border: '1px solid var(--border)', borderRadius: '8px', padding: '6px 10px', outline: 'none', background: 'var(--surface)', color: 'var(--text-1)', colorScheme: 'var(--color-scheme)' },
  account: { font: 'inherit', color: 'inherit', background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' as const, textDecoration: 'underline dotted var(--ink-line-a30)' },
  close: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', border: '1px solid var(--border)', borderRadius: '8px', padding: '5px 12px', background: 'var(--surface)', color: 'var(--text-1)', cursor: 'pointer' },
  note: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', padding: '12px 16px', fontSize: '13px', color: 'var(--text-2)' },
  tableWrap: { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '10px', overflow: 'hidden' },
  table: { width: '100%', borderCollapse: 'collapse' as const, fontSize: '13px' },
  theadRow: { background: 'var(--page-bg)' },
  th: { padding: '10px 16px', textAlign: 'left' as const, fontSize: '10px', fontWeight: '500', color: 'var(--text-3)', textTransform: 'uppercase' as const, letterSpacing: '0.1em' },
  dataRow: { borderBottom: '0.5px solid var(--ink-a05)' },
  td: { padding: '9px 16px', color: 'var(--text-1)', fontSize: '13px' },
  subTotalRow: { background: 'var(--surface-2)', borderTop: '0.5px solid var(--border)' },
  subTotalCell: { padding: '8px 16px', fontSize: '12px', fontWeight: '500', color: 'var(--text-2)' },
}
