import React from 'react'
import { DIALOG } from './dialogTheme'
import { fmtMoney } from '../utils/formatters'
import type { PlanInstalment } from '../services/spreadPlan'

const STATUS_LABEL: Record<PlanInstalment['status'], string> = {
  paid: 'Plaćena',
  partly_paid: 'Delimično plaćena',
  due: 'Dospela',
  overdue: 'Kasni',
  upcoming: 'Predstoji',
  credited: 'Umanjena odobrenjem',
}

const STATUS_COLOUR: Record<PlanInstalment['status'], string> = {
  paid: DIALOG.accent,
  partly_paid: DIALOG.amber,
  due: DIALOG.amber,
  overdue: DIALOG.red,
  upcoming: DIALOG.dim,
  credited: DIALOG.blue,
}

/**
 * An instalment's status on `today`, by the rule `v_invoice_status` uses on
 * the database's day (20261212110000, `plan_instalments`). Everything it
 * reads -- owed, covered, open -- is the same on any day; only the dates
 * move, so the table says what is late on the day it is looked at.
 */
export function instalmentStatus(row: PlanInstalment, today: string): PlanInstalment['status'] {
  const y = Number(today.slice(0, 4))
  const m = Number(today.slice(5, 7))
  const eom = `${today.slice(0, 7)}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
  if (Number(row.owed) === 0 && Number(row.amount) !== 0) return 'credited'
  if (Number(row.open) <= 0.01) return 'paid'
  if (row.due_date < today) return 'overdue'
  if (Number(row.covered) > 0) return 'partly_paid'
  if (row.due_date <= eom) return 'due'
  return 'upcoming'
}

/**
 * A saved bill's instalments: what each one is, what of it is paid, and
 * where it stands, with what is still open at the foot. Payments cover the
 * instalments in order, and a credit note takes the last ones first. In the
 * bill's own currency.
 */
export default function InstalmentTable({ rows, currency, today }: {
  rows: PlanInstalment[]
  currency: string
  today: string
}) {
  const remaining = Math.round(rows.reduce((sum, r) => sum + (Number(r.open) || 0), 0) * 100) / 100
  const th = (align: 'left' | 'right') => ({
    textAlign: align, color: DIALOG.dim, fontWeight: 500, padding: '4px 0',
    borderBottom: '0.5px solid ' + DIALOG.border,
  })
  const td = { padding: '3px 0', color: DIALOG.text }
  return (
    <table aria-label="Rate fakture" style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: '12px', marginTop: '8px' }}>
      <thead>
        <tr>
          <th style={th('left')}>#</th>
          <th style={th('left')}>Dospeva</th>
          <th style={th('right')}>Iznos</th>
          <th style={th('right')}>Plaćeno</th>
          <th style={{ ...th('left'), paddingLeft: '12px' }}>Stanje</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => {
          const status = instalmentStatus(r, today)
          return (
            <tr key={r.seq}>
              <td style={{ ...td, color: DIALOG.dim }}>{r.seq}</td>
              <td style={td}>{r.due_date}</td>
              <td style={{ ...td, textAlign: 'right' as const }}>{fmtMoney(Number(r.amount), currency)}</td>
              <td style={{ ...td, textAlign: 'right' as const }}>{fmtMoney(Number(r.covered), currency)}</td>
              <td style={{ ...td, paddingLeft: '12px', color: STATUS_COLOUR[status] }}>{STATUS_LABEL[status]}</td>
            </tr>
          )
        })}
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={5} style={{ padding: '6px 0 0', textAlign: 'right' as const, color: DIALOG.text, fontWeight: 500, borderTop: '0.5px solid ' + DIALOG.border }}>
            {`Preostalo ${fmtMoney(remaining, currency)}`}
          </td>
        </tr>
      </tfoot>
    </table>
  )
}
