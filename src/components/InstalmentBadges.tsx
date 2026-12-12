import React from 'react'
import { countOf } from '../utils/plural'

/**
 * Beside a bill's number in the ledger: `12 mes.` when its cost is spread over
 * twelve months, `3/12 plaćeno` when it is paid in twelve instalments and three
 * are covered. Its months never show in the ledger (v_invoice_status hides
 * them), so this is the sign there that the cost is booked month by month.
 * A bill with neither shows nothing.
 */
export default function InstalmentBadges({ spreadMonths, planCount, planPaidCount }: {
  spreadMonths?: number | null
  planCount?: number | null
  planPaidCount?: number | null
}) {
  if (spreadMonths == null && planCount == null) return null
  const pill = {
    fontSize: '9px', fontWeight: 700, padding: '1px 6px', borderRadius: '20px', whiteSpace: 'nowrap' as const,
    background: 'var(--blue-a15)', color: 'var(--blue)',
  }
  return (
    <span style={{ display: 'inline-flex', gap: '4px', marginLeft: '6px', verticalAlign: 'middle' }}>
      {spreadMonths != null && <span style={pill} title={`Trošak je raspoređen na ${countOf(spreadMonths, 'mesec', 'meseca', 'meseci')}`}>{`${spreadMonths} mes.`}</span>}
      {planCount != null && (
        <span style={pill} title={`Plaćeno ${planPaidCount ?? 0} od ${countOf(planCount, 'rate', 'rate', 'rata')}`}>
          {`${planPaidCount ?? 0}/${planCount} plaćeno`}
        </span>
      )}
    </span>
  )
}
