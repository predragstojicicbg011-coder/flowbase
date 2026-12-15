import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import Credits from '../pages/Credits'
import RevolvingCredits, { type RevolvingCredit } from './RevolvingCredits'

/**
 * „Evidentiraj povlačenje“ on a revolving line, on Krediti.
 *
 * Ported from Mintflow (77b6464), in Serbian. A drawdown is money arriving in
 * an account, so it is entered as a real transaction: the button goes to
 * Transakcije with the new-transaction dialog open as a drawdown on this line
 * (`/transactions?drawdown=<line>`). Only inside a router, and only on an
 * active line. FlowBase has no per-page access (`canSeePage`), so Mintflow's
 * "not offered to a person without Transactions" has no counterpart here.
 * Invented bank, line and figures throughout.
 */

const mockDb: { tables: Record<string, any[]> } = { tables: {} }

jest.mock('../supabase', () => {
  const make = (table: string) => {
    const chain: any = new Proxy({}, {
      get: (_t, name: string) => {
        if (name === 'then') {
          return (f: any, r: any) => Promise.resolve({ data: mockDb.tables[table] ?? [], error: null }).then(f, r)
        }
        if (name === 'single' || name === 'maybeSingle') return () => Promise.resolve({ data: null, error: null })
        return () => chain
      },
    })
    return chain
  }
  return { supabase: { from: make, rpc: () => Promise.resolve({ data: [], error: null }) } }
})

jest.mock('../services/bookAmounts', () => ({
  ...jest.requireActual('../services/bookAmounts'),
  getBookRates: async (date: string) => ({ date, eurRate: 117.2, usdRate: 100, source: 'test' }),
}))
jest.mock('./DebtPanels', () => () => <div data-testid="panels" />)
jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ canEdit: true, canDelete: true }) }))
jest.mock('../contexts/CompaniesContext', () => {
  const ctx = { companies: [{ id: 'co-1', name: 'Primer doo' }], defaultCompany: { id: 'co-1', name: 'Primer doo' } }
  return { useCompanies: () => ctx }
})
jest.mock('../contexts/DataRefreshContext', () => {
  const ctx = { versions: { credits: 0 }, invalidate: () => {} }
  return { useDataRefresh: () => ctx }
})
jest.mock('../contexts/DisplayCurrencyContext', () => {
  const ctx = { currency: 'RSD' }
  return { useDisplayCurrency: () => ctx }
})

const line: RevolvingCredit = {
  id: 'rv-1', name: 'Linija Primer', bank: 'Banka Primer', principal_amount: 20000,
  currency: 'EUR', disbursement_date: '2026-01-01', maturity_date: '2027-12-31', rate_margin: 2,
  reference_rate_name: '3M EURIBOR', rate_description: '3M EURIBOR + 2%', status: 'active', notes: null,
}

beforeEach(() => { mockDb.tables = {} })

describe('the line’s actions', () => {
  it('offer „Evidentiraj povlačenje“ beside the others, for the line it is on', async () => {
    const onRecordDrawdown = jest.fn()
    render(<RevolvingCredits credits={[line]} movements={{}} onRefresh={() => {}} onRecordDrawdown={onRecordDrawdown} />)
    fireEvent.click(screen.getByText('Linija Primer'))
    await screen.findByText('Produži dospeće')
    const button = screen.getByText('Evidentiraj povlačenje')
    expect(button.getAttribute('title')).toBe('Otvara novu transakciju u Glavnoj knjizi kao povlačenje sa ove linije')
    fireEvent.click(button)
    expect(onRecordDrawdown).toHaveBeenCalledWith(line)
  })

  it('do not offer it when nobody said where it goes', async () => {
    render(<RevolvingCredits credits={[line]} movements={{}} onRefresh={() => {}} />)
    fireEvent.click(screen.getByText('Linija Primer'))
    await screen.findByText('Produži dospeće')
    expect(screen.queryByText('Evidentiraj povlačenje')).toBeNull()
  })

  it('do not offer it on a closed line, which can no longer be drawn on', async () => {
    render(<RevolvingCredits credits={[{ ...line, status: 'closed' }]} movements={{}} onRefresh={() => {}}
      onRecordDrawdown={jest.fn()} />)
    fireEvent.click(screen.getByText('Linija Primer'))
    await screen.findByText('Produži dospeće')
    expect(screen.queryByText('Evidentiraj povlačenje')).toBeNull()
  })
})

describe('on the Krediti page', () => {
  beforeAll(() => {
    ;(global as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  })

  const Where = () => {
    const { pathname, search } = useLocation()
    return <div>{`na ${pathname}${search}`}</div>
  }

  const openRevolvingLine = async () => {
    fireEvent.click(await screen.findByText('Revolving'))
    fireEvent.click(await screen.findByText('Linija Primer'))
    await screen.findByText('Produži dospeće')
  }

  it('goes to Transakcije with a new drawdown on this line', async () => {
    mockDb.tables = { credits: [{ ...line, kind: 'revolving', company_id: 'co-1' }] }
    render(
      <MemoryRouter initialEntries={['/credits']}>
        <Routes>
          <Route path="/credits" element={<Credits />} />
          <Route path="/transactions" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    )
    await openRevolvingLine()
    fireEvent.click(screen.getByText('Evidentiraj povlačenje'))
    expect(screen.getByText('na /transactions?drawdown=rv-1')).toBeTruthy()
  })

  it('is not offered outside a router', async () => {
    mockDb.tables = { credits: [{ ...line, kind: 'revolving', company_id: 'co-1' }] }
    render(<Credits />)
    await openRevolvingLine()
    expect(screen.queryByText('Evidentiraj povlačenje')).toBeNull()
  })
})
