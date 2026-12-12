import React from 'react'
import { render, screen, within } from '@testing-library/react'
import InstalmentTable from './InstalmentTable'
import type { PlanInstalment } from '../services/spreadPlan'

// The plan of a saved bill, as `v_invoice_status.plan_instalments` hands it
// over (20261212110000): twelve instalments of 100,00 RSD due on the 15th,
// 150,00 paid, so #1 is paid and #2 half paid. Every figure is invented.

const partPaid = (): PlanInstalment[] =>
  Array.from({ length: 12 }, (_, i) => {
    const seq = i + 1
    const covered = seq === 1 ? 100 : seq === 2 ? 50 : 0
    return {
      seq, due_date: `2027-${String(seq).padStart(2, '0')}-15`, amount: 100, amount_rsd: 100, amount_eur: 0.85,
      owed: 100, covered, open: 100 - covered, open_rsd: 100 - covered, open_eur: 0.85,
      status: seq === 1 ? 'paid' : seq === 2 ? 'overdue' : 'upcoming',
    } as PlanInstalment
  })

const rowsOf = () => within(screen.getByRole('table', { name: 'Rate fakture' })).getAllByRole('row')

describe('the instalment table', () => {
  it('has the columns #, Dospeva, Iznos, Plaćeno and Stanje', () => {
    render(<InstalmentTable rows={partPaid()} currency="RSD" today="2027-02-20" />)
    expect(within(rowsOf()[0]).getAllByRole('columnheader').map(h => h.textContent))
      .toEqual(['#', 'Dospeva', 'Iznos', 'Plaćeno', 'Stanje'])
  })

  it('reads a half-paid instalment past its due date as late, and a later one as to come', () => {
    render(<InstalmentTable rows={partPaid()} currency="RSD" today="2027-02-20" />)
    const rows = rowsOf()
    expect(within(rows[1]).getByText('Plaćena')).toBeTruthy()
    expect(within(rows[2]).getByText('Kasni')).toBeTruthy()
    expect(rows[2]).toHaveTextContent('2027-02-15')
    expect(within(rows[2]).getByText('50,00 RSD')).toBeTruthy()
    expect(within(rows[4]).getByText('Predstoji')).toBeTruthy()
  })

  it('sums what is still open in the footer', () => {
    render(<InstalmentTable rows={partPaid()} currency="RSD" today="2027-02-20" />)
    expect(screen.getByText('Preostalo 1.050,00 RSD')).toBeTruthy()
  })

  it('reads the status on the day it is given, by the database\'s rule', () => {
    const { unmount } = render(<InstalmentTable rows={partPaid()} currency="RSD" today="2027-02-10" />)
    expect(within(rowsOf()[2]).getByText('Delimično plaćena')).toBeTruthy()
    unmount()

    render(<InstalmentTable rows={partPaid()} currency="RSD" today="2027-03-01" />)
    const rows = rowsOf()
    expect(within(rows[2]).getByText('Kasni')).toBeTruthy()
    expect(within(rows[3]).getByText('Dospela')).toBeTruthy()
    expect(within(rows[4]).getByText('Predstoji')).toBeTruthy()
  })

  it('reads an instalment a credit note took as reduced by it', () => {
    const rows = partPaid().map(r => r.seq === 12
      ? { ...r, owed: 0, open: 0, open_rsd: 0, open_eur: 0, status: 'credited' as const }
      : r)
    render(<InstalmentTable rows={rows} currency="RSD" today="2027-02-20" />)
    expect(within(rowsOf()[12]).getByText('Umanjena odobrenjem')).toBeTruthy()
    expect(screen.getByText('Preostalo 950,00 RSD')).toBeTruthy()
  })

  it('prints a foreign currency in the bill\'s own', () => {
    render(<InstalmentTable rows={partPaid()} currency="EUR" today="2027-02-20" />)
    expect(screen.getByText('Preostalo 1.050,00 EUR')).toBeTruthy()
  })
})
