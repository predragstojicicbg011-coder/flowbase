import React from 'react'
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AccountBalancesPanel from './AccountBalancesPanel'

/**
 * "Stanje po računima" at the top of the cash flow: every company account with
 * its opening balance, flows and balance on the chosen day, totals per
 * currency, the bank's word, and one account's days on a click. Every bank,
 * account and amount here is invented.
 */

jest.setTimeout(30000)

const mockRpc = jest.fn()
const mockFrom = jest.fn()
jest.mock('../supabase', () => ({
  supabase: {
    rpc: (fn: string, args?: any) => mockRpc(fn, args),
    from: (table: string) => mockFrom(table),
  },
}))

// The panel opens on today, so the clock is pinned: the test does not depend on
// the day it runs. Noon UTC unless a test moves it.
const FIXED_NOW = Date.UTC(2026, 10, 30, 12, 0, 0)
let now = FIXED_NOW
const RealDate = Date
class FixedDate extends RealDate {
  constructor(...args: any[]) {
    if (args.length === 0) super(now)
    else super(...(args as [any]))
  }
  static now() { return now }
}
beforeAll(() => { ;(global as any).Date = FixedDate })
afterAll(() => { ;(global as any).Date = RealDate })
afterEach(() => { now = FIXED_NOW })

const line = (o: Record<string, any>) => ({
  company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer', currency: 'RSD',
  opening_set: true, opening_balance: '0', inflow: '0', outflow: '0', balance: '0',
  last_statement_number: null, last_statement_date: null, last_cover_number: null, last_cover_date: null,
  last_cover_closing: null, ours_at_last_cover: null, first_cover_number: null, first_cover_date: null,
  first_cover_opening: null, ours_before_first_cover: null, ...o,
})

const R1 = line({
  company_account_id: 'r1', account_number: '105-0000000000001-11',
  opening_balance: '100000.00', inflow: '9000.00', outflow: '1750.00', balance: '107250.00',
  last_statement_number: '12', last_statement_date: '2026-11-03', last_cover_number: '12', last_cover_date: '2026-11-03',
  last_cover_closing: '107250.00', ours_at_last_cover: '107250.00', first_cover_number: '12', first_cover_date: '2026-11-03',
  first_cover_opening: '100000.00', ours_before_first_cover: '100000.00',
})
const R2 = line({
  company_account_id: 'r2', account_number: '105-0000000000002-22',
  opening_set: false, inflow: '500.00', balance: '500.00',
  last_statement_number: '3', last_statement_date: '2026-11-05',
})
const E1 = line({
  company_account_id: 'e1', bank_id: 'b3', bank_name: 'Evro Banka Primer', account_number: '105-0000000000003-33', currency: 'EUR',
  opening_balance: '1000.00', balance: '1000.00',
})

let answers: Record<string, any>
beforeEach(() => {
  answers = {
    books_start: '2026-11-01',
    account_balances: [R1, R2, E1],
    statement_banks_without_accounts: [{ bank_id: 'b2', bank_name: 'Strana banka Primer', statements: 1 }],
    account_daily: [{ day: '2026-11-03', statements: '12', inflow: '9000.00', outflow: '1750.00', balance: '107250.00' }],
  }
  mockRpc.mockReset()
  mockRpc.mockImplementation((fn: string) => Promise.resolve({ data: answers[fn], error: null }))
  mockFrom.mockReset()
})

const calls = (fn: string) => mockRpc.mock.calls.filter(c => c[0] === fn)
const rowOf = (account: string) => screen.getByText(account).closest('tr') as HTMLElement
const cellsOf = (tr: Element) => Array.from(tr.querySelectorAll('td')).map(td => td.textContent)

const open = async () => {
  render(<AccountBalancesPanel companyIds={['co']} />)
  await screen.findByText('105-0000000000001-11')
}

describe('Stanje po računima', () => {
  it('shows every account with its opening, flows, balance, last statement and the bank\'s word', async () => {
    await open()
    expect(screen.getByText('Stanje po računima')).toBeInTheDocument()
    expect(screen.getByText('Početno 31.10')).toBeInTheDocument()
    expect(screen.getByLabelText('Stanje na dan:')).toHaveValue('2026-11-30')
    expect(screen.getByLabelText('Stanje na dan:')).toHaveAttribute('min', '2026-10-31')

    const r1 = rowOf('105-0000000000001-11')
    for (const t of ['Banka Primer', 'RSD', '100.000,00', '9.000,00', '1.750,00', '107.250,00', '12 · 03.11.2026', '✓ slaže se']) {
      expect(within(r1).getByText(t)).toBeInTheDocument()
    }

    const r2 = rowOf('105-0000000000002-22')
    expect(within(r2).getByText('početno stanje nije uneto')).toBeInTheDocument()
    expect(cellsOf(r2)).toEqual(['Banka Primer', '105-0000000000002-22', 'RSD', 'početno stanje nije uneto', '500,00', '0,00', '—', '3 · 05.11.2026', '—'])

    const e1 = rowOf('105-0000000000003-33')
    expect(cellsOf(e1)[8]).toBe('—')
    expect(cellsOf(e1)[7]).toBe('—')
  })

  it('totals RSD and EUR apart and says what it left out', async () => {
    await open()
    const rsd = screen.getByText('Ukupno RSD — nije uključeno računa bez početnog stanja: 1').closest('tr') as HTMLElement
    expect(cellsOf(rsd).slice(1, 5)).toEqual(['100.000,00', '9.000,00', '1.750,00', '107.250,00'])
    const eur = screen.getByText('Ukupno EUR').closest('tr') as HTMLElement
    expect(cellsOf(eur).slice(1, 5)).toEqual(['1.000,00', '0,00', '0,00', '1.000,00'])
  })

  it('names a link to no bank from the import, and a wrong opening balance under the bank\'s word', async () => {
    answers.account_balances = [
      { ...R1, first_cover_opening: '99000.00' },
      { ...R2, bank_id: null, bank_name: 'Tekst Banka Primer' },
    ]
    await open()
    const r1 = rowOf('105-0000000000001-11')
    expect(within(r1).getByText('✓ slaže se')).toBeInTheDocument()
    expect(within(r1).getByText('početno: razlika 1.000,00')).toBeInTheDocument()
    expect(within(rowOf('105-0000000000002-22')).getByText('Tekst Banka Primer · nije povezan sa bankom iz uvoza')).toBeInTheDocument()
  })

  it('lists the statements posted on no account, per bank, and what to do about them (final review I1)', async () => {
    answers.statement_banks_without_accounts = [
      // Banka Primer has accounts now; its statement was posted before them.
      { bank_id: 'b1', bank_name: 'Banka Primer', statements: 2 },
      { bank_id: 'b2', bank_name: 'Strana banka Primer', statements: 1 },
    ]
    await open()
    expect(screen.getByText('Izvodi proknjiženi bez računa firme ne ulaze ni u jedno stanje: Banka Primer (izvoda: 2), Strana banka Primer (izvoda: 1). '
      + 'Administrator ili vlasnik ih briše preko „Obriši izvod“, pa se proknjižavaju ponovo kada račun bude u Podešavanjima → Profili firmi → Tekući računi.')).toBeInTheDocument()
  })

  it('says nothing of them when every statement is on an account', async () => {
    answers.statement_banks_without_accounts = []
    await open()
    expect(screen.queryByText(/Izvodi proknjiženi bez računa firme/)).not.toBeInTheDocument()
  })

  it('asks again for another day', async () => {
    await open()
    expect(calls('account_balances')).toEqual([['account_balances', { p_company_ids: ['co'], p_on: '2026-11-30' }]])
    expect(calls('books_start')).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('Stanje na dan:'), { target: { value: '2026-11-15' } })
    await waitFor(() => expect(calls('account_balances')).toHaveLength(2))
    expect(calls('account_balances')[1]).toEqual(['account_balances', { p_company_ids: ['co'], p_on: '2026-11-15' }])
    expect(calls('books_start')).toHaveLength(1)
  })

  it('opens on today in Belgrade, not the UTC date, half an hour before midnight UTC', async () => {
    now = Date.UTC(2026, 10, 29, 23, 30, 0) // 30.11.2026 00:30 in Belgrade
    await open()
    expect(screen.getByLabelText('Stanje na dan:')).toHaveValue('2026-11-30')
    expect(calls('account_balances')).toEqual([['account_balances', { p_company_ids: ['co'], p_on: '2026-11-30' }]])
  })

  it('refuses a day before the opening day without asking, and says which day it shows', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('Stanje na dan:'), { target: { value: '2026-10-15' } })
    expect(screen.getByText('Stanje po računima počinje 31.10.2026 (početno stanje). Prikazano je stanje na dan 30.11.2026.')).toBeInTheDocument()
    expect(screen.getByText('105-0000000000001-11')).toBeInTheDocument()
    expect(calls('account_balances')).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('Stanje na dan:'), { target: { value: '2026-10-31' } })
    await waitFor(() => expect(calls('account_balances')).toHaveLength(2))
    expect(calls('account_balances')[1][1]).toEqual({ p_company_ids: ['co'], p_on: '2026-10-31' })
    expect(screen.queryByText(/Stanje po računima počinje/)).not.toBeInTheDocument()
  })

  it('keeps the last whole day when the date field is emptied, and says so', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('Stanje na dan:'), { target: { value: '' } })
    expect(screen.getByText('Datum nije potpun. Prikazano je stanje na dan 30.11.2026.')).toBeInTheDocument()
    expect(screen.getByText('105-0000000000001-11')).toBeInTheDocument()
    expect(calls('account_balances')).toHaveLength(1)
  })

  describe('a new day while the previous answer is out', () => {
    let pending: Record<string, (rows: any[]) => void>
    beforeEach(() => {
      pending = {}
      mockRpc.mockImplementation((fn: string, args: any) => {
        if (fn === 'account_balances' && args.p_on !== '2026-11-30') {
          return new Promise(ok => { pending[args.p_on] = rows => ok({ data: rows, error: null }) })
        }
        return Promise.resolve({ data: answers[fn], error: null })
      })
    })

    it('shows no figures of the previous day under the new one', async () => {
      await open()
      fireEvent.change(screen.getByLabelText('Stanje na dan:'), { target: { value: '2026-11-15' } })
      expect(await screen.findByText('Učitavanje…')).toBeInTheDocument()
      expect(screen.queryByText('105-0000000000001-11')).not.toBeInTheDocument()
      await act(async () => { pending['2026-11-15']([R1]) })
      expect(await screen.findByText('105-0000000000001-11')).toBeInTheDocument()
    })

    it('ignores the older answer when it arrives last', async () => {
      await open()
      fireEvent.change(screen.getByLabelText('Stanje na dan:'), { target: { value: '2026-11-15' } })
      fireEvent.change(screen.getByLabelText('Stanje na dan:'), { target: { value: '2026-11-20' } })
      await waitFor(() => expect(Object.keys(pending).sort()).toEqual(['2026-11-15', '2026-11-20']))
      await act(async () => { pending['2026-11-20']([E1]) })
      expect(await screen.findByText('105-0000000000003-33')).toBeInTheDocument()
      await act(async () => { pending['2026-11-15']([R1]) })
      expect(screen.queryByText('105-0000000000001-11')).not.toBeInTheDocument()
      expect(screen.getByText('105-0000000000003-33')).toBeInTheDocument()
    })
  })

  it('opens and closes the days of an account from the keyboard', async () => {
    await open()
    const button = screen.getByRole('button', { name: '105-0000000000001-11' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    button.focus()
    userEvent.keyboard('{Enter}')
    expect(await screen.findByText('Dnevni pregled — Banka Primer 105-0000000000001-11')).toBeInTheDocument()
    const again = screen.getByRole('button', { name: '105-0000000000001-11' })
    expect(again).toHaveAttribute('aria-expanded', 'true')
    again.focus()
    userEvent.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByText(/Dnevni pregled/)).not.toBeInTheDocument())
  })

  it('opens one account\'s days, opening first', async () => {
    await open()
    fireEvent.click(screen.getByText('105-0000000000001-11'))
    expect(await screen.findByText('Dnevni pregled — Banka Primer 105-0000000000001-11')).toBeInTheDocument()
    await screen.findByText('03.11.2026')
    const table = screen.getByText('Dnevni pregled — Banka Primer 105-0000000000001-11').parentElement!.parentElement!.querySelector('table')!
    const head = Array.from(table.querySelectorAll('th')).map(th => th.textContent)
    expect(head).toEqual(['Dan', 'Izvod', 'Prilivi', 'Odlivi', 'Stanje'])
    const body = Array.from(table.querySelectorAll('tbody tr'))
    expect(cellsOf(body[0]).join(' · ')).toBe('31.10.2026 · Početno stanje · — · — · 100.000,00')
    expect(cellsOf(body[1]).join(' · ')).toBe('03.11.2026 · 12 · 9.000,00 · 1.750,00 · 107.250,00')
    expect(calls('account_daily')).toEqual([['account_daily', { p_company_account_id: 'r1', p_to: '2026-11-30' }]])

    fireEvent.click(screen.getByText('Zatvori'))
    expect(screen.queryByText(/Dnevni pregled/)).not.toBeInTheDocument()
  })

  it('reads the days again for another day while they are open', async () => {
    await open()
    fireEvent.click(screen.getByText('105-0000000000001-11'))
    await screen.findByText('03.11.2026')
    fireEvent.change(screen.getByLabelText('Stanje na dan:'), { target: { value: '2026-11-15' } })
    await waitFor(() => expect(calls('account_daily')).toHaveLength(2))
    expect(calls('account_daily')[1]).toEqual(['account_daily', { p_company_account_id: 'r1', p_to: '2026-11-15' }])
  })

  it('says the days had no movement, and an opening balance not entered', async () => {
    answers.account_daily = []
    await open()
    fireEvent.click(screen.getByText('105-0000000000002-22'))
    expect(await screen.findByText('Nema prometa od 01.11.2026 do 30.11.2026.')).toBeInTheDocument()
    const first = screen.getByText('Početno stanje').closest('tr') as HTMLElement
    expect(cellsOf(first).join(' · ')).toBe('31.10.2026 · Početno stanje · — · — · nije uneto')
  })

  it('asks for the other firm\'s accounts when the firm changes, and closes the days', async () => {
    const { rerender } = render(<AccountBalancesPanel companyIds={['co']} />)
    await screen.findByText('105-0000000000001-11')
    fireEvent.click(screen.getByText('105-0000000000001-11'))
    await screen.findByText('03.11.2026')
    answers.account_balances = [E1]
    rerender(<AccountBalancesPanel companyIds={['co2']} />)
    await waitFor(() => expect(screen.queryByText('105-0000000000001-11')).not.toBeInTheDocument())
    expect(await screen.findByText('105-0000000000003-33')).toBeInTheDocument()
    expect(calls('account_balances')[1]).toEqual(['account_balances', { p_company_ids: ['co2'], p_on: '2026-11-30' }])
    expect(screen.queryByText(/Dnevni pregled/)).not.toBeInTheDocument()
    expect(calls('books_start')).toHaveLength(1)
  })

  it('says so when books start is not set, and asks nothing else', async () => {
    answers.books_start = null
    render(<AccountBalancesPanel companyIds={['co']} />)
    expect(await screen.findByText('Početak knjiga nije podešen, pa se stanja po računima ne računaju. Podesite ga u Podešavanjima → SEF.')).toBeInTheDocument()
    expect(calls('account_balances')).toHaveLength(0)
    expect(calls('statement_banks_without_accounts')).toHaveLength(0)
  })

  it('says when a firm has no accounts', async () => {
    answers.account_balances = []
    render(<AccountBalancesPanel companyIds={['co']} />)
    expect(await screen.findByText('Firma nema račune u Podešavanjima → Profili firmi → Tekući računi.')).toBeInTheDocument()
  })

  it('says why the balances did not load', async () => {
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'account_balances'
      ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
      : { data: answers[fn], error: null }))
    render(<AccountBalancesPanel companyIds={['co']} />)
    expect(await screen.findByText('Stanje po računima nije učitano: canceling statement due to statement timeout')).toBeInTheDocument()
  })

  it('says why books start could not be read, in its own words once', async () => {
    mockRpc.mockImplementation((fn: string) => Promise.resolve(fn === 'books_start'
      ? { data: null, error: { message: 'permission denied' } }
      : { data: answers[fn], error: null }))
    render(<AccountBalancesPanel companyIds={['co']} />)
    expect(await screen.findByText('Početak knjiga nije mogao da se pročita: permission denied')).toBeInTheDocument()
    expect(screen.queryByText(/nije učitano/)).not.toBeInTheDocument()
    expect(calls('account_balances')).toHaveLength(0)
  })

  it('reads nothing from the ledger', async () => {
    await open()
    fireEvent.click(screen.getByText('105-0000000000001-11'))
    await screen.findByText('03.11.2026')
    expect(mockFrom).not.toHaveBeenCalledWith('transactions')
    expect(mockFrom).not.toHaveBeenCalled()
  })
})
