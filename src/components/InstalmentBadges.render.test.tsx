import React from 'react'
import { render, screen } from '@testing-library/react'
import InstalmentBadges from './InstalmentBadges'

// The ledger row of a parent says it is spread and/or paid in instalments.
// Its months never show in the ledger (v_invoice_status hides them), so this
// is the only sign there that the cost is booked month by month.

describe('the instalment badges', () => {
  it('shows the spread months and the instalments paid', () => {
    render(<InstalmentBadges spreadMonths={12} planCount={12} planPaidCount={3} />)
    expect(screen.getByText('12 mes.')).toBeTruthy()
    expect(screen.getByText('3/12 plaćeno')).toBeTruthy()
  })

  it('says in full what each badge means, on hover', () => {
    render(<InstalmentBadges spreadMonths={12} planCount={12} planPaidCount={3} />)
    expect(screen.getByTitle('Trošak je raspoređen na 12 meseci')).toBeTruthy()
    expect(screen.getByTitle('Plaćeno 3 od 12 rata')).toBeTruthy()
  })

  it('says the count with the word that agrees with it', () => {
    const { unmount } = render(<InstalmentBadges spreadMonths={2} planCount={2} planPaidCount={1} />)
    expect(screen.getByTitle('Trošak je raspoređen na 2 meseca')).toBeTruthy()
    expect(screen.getByTitle('Plaćeno 1 od 2 rate')).toBeTruthy()
    unmount()
    render(<InstalmentBadges spreadMonths={21} planCount={21} planPaidCount={0} />)
    expect(screen.getByTitle('Trošak je raspoređen na 21 mesec')).toBeTruthy()
    expect(screen.getByTitle('Plaćeno 0 od 21 rate')).toBeTruthy()
  })

  it('renders nothing without a spread or a plan', () => {
    const { container } = render(<InstalmentBadges spreadMonths={null} planCount={null} planPaidCount={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows only the spread when there is no plan', () => {
    render(<InstalmentBadges spreadMonths={24} planCount={null} planPaidCount={null} />)
    expect(screen.getByText('24 mes.')).toBeTruthy()
    expect(screen.queryByText(/plaćeno$/)).toBeNull()
  })

  it('reads a plan with nothing paid yet as 0 paid', () => {
    render(<InstalmentBadges spreadMonths={null} planCount={6} planPaidCount={0} />)
    expect(screen.getByText('0/6 plaćeno')).toBeTruthy()
    expect(screen.queryByText(/ mes\.$/)).toBeNull()
  })
})
