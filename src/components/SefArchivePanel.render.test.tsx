import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import SefArchivePanel from './SefArchivePanel'
import SefSettingsTab from './SefSettingsTab'

// Settings → SEF, the archive of SEF invoices before books start. The
// database and the `sef-archive` function are mocked: these are about what
// each role is offered, how the pull loop walks the function's answers, and
// the sentences. Invented PIBs, names and numbers only.

type Answer = { data: any; error: any } | Promise<{ data: any; error: any }>

const mockState = {
  booksStart: null as string | null,
  runs: [] as any[],
  unmatched: [] as any[],
  proposals: [] as any[],
  invoices: [] as any[],
  rpcCalls: [] as { fn: string; args: any }[],
  rpcError: {} as Record<string, any>,
  fromError: {} as Record<string, any>,
  invokes: [] as any[],
  answers: [] as (() => Answer)[],
  fromCalls: [] as { table: string; calls: [string, any[]][] }[],
}

function mockQuery(table: string) {
  const rec = { table, calls: [] as [string, any[]][] }
  mockState.fromCalls.push(rec)
  const result = () => {
    if (mockState.fromError[table]) return { data: null, error: mockState.fromError[table] }
    if (table === 'feature_flags') return { data: { enabled: false }, error: null }
    if (table === 'sef_archive_runs') return { data: mockState.runs, error: null }
    if (table === 'sef_archive') return { data: mockState.proposals, error: null }
    if (table === 'invoices') return { data: mockState.invoices, error: null }
    return { data: [], error: null }
  }
  const q: any = {}
  for (const m of ['select', 'eq', 'neq', 'in', 'order', 'update']) q[m] = (...a: any[]) => { rec.calls.push([m, a]); return q }
  q.maybeSingle = async () => result()
  q.then = (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad)
  return q
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (t: string) => mockQuery(t),
    rpc: async (fn: string, args?: any) => {
      mockState.rpcCalls.push({ fn, args })
      if (mockState.rpcError[fn]) return { data: null, error: mockState.rpcError[fn] }
      if (fn === 'books_start') return { data: mockState.booksStart, error: null }
      if (fn === 'sef_archive_unmatched_partners') return { data: mockState.unmatched, error: null }
      if (fn === 'sef_key_status') return { data: [{ configured: false }], error: null }
      return { data: null, error: null }
    },
    functions: {
      invoke: (name: string, opts: any) => {
        mockState.invokes.push({ name, body: opts.body })
        const next = mockState.answers.shift()
        if (!next) return Promise.resolve({ data: null, error: { message: 'no answer queued' } })
        return Promise.resolve(next())
      },
    },
  },
}))

const PERIOD = { from: '2026-01-01', to: '2026-10-31' }
const BUTTON = 'Povuci fakture od 01.01. do 31.10.2026'

const pass = (over: any = {}) => () => ({
  data: {
    fnVersion: 'v1', done: false, month: '2026-01', inserted: 3, refreshed: 0, skipped_in_inbox: 1,
    linked: 0, proposals: 0, message: 'Ulazne fakture za 01.2026: novih 3.', period: PERIOD,
    totals: { inserted: 3, refreshed: 0, skipped_in_inbox: 1 }, turnover_from_books_start: 0, cursor_kept: true,
    ...over,
  },
  error: null,
})
const pdfs = (over: any = {}) => () => ({
  data: { saved: 0, skipped_new: 0, failed: 0, remaining: 0, done: true, failures: [], message: 'PDF sačuvan: 0.', ...over },
  error: null,
})
const refusal = (status: number, body: any) => () => ({
  data: null,
  error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: { status, json: async () => body } },
})

const bodies = () => mockState.invokes.map(i => i.body)

beforeEach(() => {
  mockState.booksStart = null
  mockState.runs = []
  mockState.unmatched = []
  mockState.proposals = []
  mockState.invoices = []
  mockState.rpcCalls = []
  mockState.rpcError = {}
  mockState.fromError = {}
  mockState.invokes = []
  mockState.answers = []
  mockState.fromCalls = []
})

describe('who sees what', () => {
  it('a member who is not the administrator sees books start, read only, and nothing else', async () => {
    mockState.booksStart = '2026-11-01'
    render(<SefArchivePanel isAdministrator={false} />)
    expect(await screen.findByText('Početak knjiga: 01.11.2026.')).toBeInTheDocument()
    expect(screen.queryByText(BUTTON)).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Početak knjiga')).not.toBeInTheDocument()
    expect(screen.queryByText('Povezivanje sa početnim stanjem')).not.toBeInTheDocument()
    expect(screen.queryByText('Fakture iz arhive bez partnera')).not.toBeInTheDocument()
    expect(mockState.rpcCalls.map(c => c.fn)).toEqual(['books_start'])
    expect(mockState.fromCalls.map(c => c.table)).toEqual([])
    expect(mockState.invokes).toEqual([])
  })

  it('says when books start is not set, to a member', async () => {
    render(<SefArchivePanel isAdministrator={false} />)
    expect(await screen.findByText('Početak knjiga nije podešen.')).toBeInTheDocument()
  })

  it('the administrator with no books start gets the date field and no pull button', async () => {
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByLabelText('Početak knjiga')).toBeInTheDocument()
    expect(screen.getByText('Dok početak knjiga nije podešen, arhiva i oznaka u SEF sandučetu su isključene.')).toBeInTheDocument()
    expect(screen.getByText('Arhiva sa SEF-a pre početka knjiga')).toBeInTheDocument()
    expect(screen.getByText(/^Fakture sa SEF-a, ulazne i izlazne, od 1\. januara godine početka knjiga do dana pre početka čuvaju se u arhivi\. Ne ulaze u saldo, izveštaje ni knjiženje; vide se na kartici partnera\. Faktura koja odgovara fakturi iz početnog stanja povezuje se sa njom i dobija PDF\. Ostavite ovaj ekran otvoren dok povlačenje traje; prekid i ponovno pokretanje su bezbedni\.$/)).toBeInTheDocument()
    expect(screen.queryByText(/Povuci fakture/)).not.toBeInTheDocument()
    expect(screen.queryByText('Osveži statuse sa SEF-a')).not.toBeInTheDocument()
    expect(mockState.invokes).toEqual([])
  })

  it('the administrator with books start gets the button named after the period', async () => {
    mockState.booksStart = '2026-11-01'
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText(BUTTON)).toBeInTheDocument()
    expect(screen.getByTestId('archive-progress-purchase').textContent).toContain('Ulazne fakture: još nisu povučene')
    expect(screen.getByTestId('archive-progress-sales').textContent).toContain('Izlazne fakture: još nisu povučene')
    // Ten months, January to October.
    expect(screen.getByTestId('archive-progress-purchase').querySelectorAll('[data-state]')).toHaveLength(10)
  })

  it('a mid-month books start ends the period the day before', async () => {
    mockState.booksStart = '2026-07-15'
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText('Povuci fakture od 01.01. do 14.07.2026')).toBeInTheDocument()
  })

  it('books start on 1 January: nothing to pull, said why', async () => {
    mockState.booksStart = '2027-01-01'
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText('Početak knjiga je 1. januar, pa u toj godini pre njega nema faktura za arhivu.')).toBeInTheDocument()
    expect(screen.queryByText(/Povuci fakture/)).not.toBeInTheDocument()
  })

  it('Settings → SEF hands the role down: without it, read only', async () => {
    mockState.booksStart = '2026-11-01'
    render(<SefSettingsTab canEdit={false} canSetKey={false} />)
    expect(await screen.findByText('Početak knjiga: 01.11.2026.')).toBeInTheDocument()
    expect(screen.queryByText(BUTTON)).not.toBeInTheDocument()
  })

  it('Settings → SEF shows the administrator the button', async () => {
    mockState.booksStart = '2026-11-01'
    render(<SefSettingsTab canEdit canSetKey isAdministrator />)
    expect(await screen.findByText(BUTTON)).toBeInTheDocument()
  })
})

describe('books start', () => {
  it('saves the date and says so', async () => {
    render(<SefArchivePanel isAdministrator />)
    const input = await screen.findByLabelText('Početak knjiga')
    fireEvent.change(input, { target: { value: '2026-11-01' } })
    mockState.booksStart = '2026-11-01'
    fireEvent.click(screen.getByText('Sačuvaj'))
    expect(await screen.findByText('Početak knjiga je sačuvan.')).toBeInTheDocument()
    expect(mockState.rpcCalls).toContainEqual({ fn: 'set_books_start', args: { p_date: '2026-11-01' } })
    expect(await screen.findByText(BUTTON)).toBeInTheDocument()
  })

  it('asks before changing a date that is set, and does nothing when told no', async () => {
    mockState.booksStart = '2026-11-01'
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false)
    render(<SefArchivePanel isAdministrator />)
    await screen.findByText(BUTTON)
    fireEvent.change(screen.getByLabelText('Početak knjiga'), { target: { value: '2026-12-01' } })
    fireEvent.click(screen.getByText('Sačuvaj'))
    expect(confirm).toHaveBeenCalledWith(
      'Promeniti početak knjiga sa 01.11.2026 na 01.12.2026?\n\n' +
      'Period arhive se menja, pa sledeće povlačenje kreće od početka tog perioda.')
    expect(mockState.rpcCalls.map(c => c.fn)).not.toContain('set_books_start')
    confirm.mockRestore()
  })

  it('clears it after asking, and says what that turns off', async () => {
    mockState.booksStart = '2026-11-01'
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true)
    render(<SefArchivePanel isAdministrator />)
    await screen.findByText(BUTTON)
    fireEvent.change(screen.getByLabelText('Početak knjiga'), { target: { value: '' } })
    mockState.booksStart = null
    fireEvent.click(screen.getByText('Sačuvaj'))
    expect(confirm).toHaveBeenCalledWith(
      'Obrisati početak knjiga?\n\nArhiva i oznaka u SEF sandučetu se isključuju dok ga ponovo ne upišete.')
    expect(await screen.findByText('Početak knjiga je obrisan. Arhiva i oznaka u SEF sandučetu su isključene.')).toBeInTheDocument()
    expect(mockState.rpcCalls).toContainEqual({ fn: 'set_books_start', args: { p_date: null } })
    expect(screen.queryByText(BUTTON)).not.toBeInTheDocument()
    confirm.mockRestore()
  })

  it('shows the database refusal as it is', async () => {
    mockState.rpcError.set_books_start = { code: '42501', message: 'Samo administrator menja početak knjiga.' }
    render(<SefArchivePanel isAdministrator />)
    fireEvent.change(await screen.findByLabelText('Početak knjiga'), { target: { value: '2026-11-01' } })
    fireEvent.click(screen.getByText('Sačuvaj'))
    expect(await screen.findByText('Samo administrator menja početak knjiga.')).toBeInTheDocument()
  })
})

describe('the pull', () => {
  beforeEach(() => { mockState.booksStart = '2026-11-01' })

  it('pulls purchase until done, then sales until done, then opening PDFs while some are saved, then stops', async () => {
    mockState.answers = [
      pass({ month: '2026-01' }),
      pass({ month: '2026-02', linked: 2, proposals: 1 }),
      pass({ month: '2026-10', done: true, message: 'Ulazne fakture za 10.2026: novih 1. Povučeno je sve od 01.01. do 31.10.2026.' }),
      pass({ month: '2026-01', remaining: 3, listed: 43, message: 'Izlazne fakture za 01.2026: novih 40. Za 01.2026 ostalo je još 3; sledeći prolaz nastavlja.' }),
      pass({ month: '2026-10', remaining: 0, done: true, proposals: 2, message: 'Izlazne fakture za 10.2026: novih 3. Povučeno je sve od 01.01. do 31.10.2026.' }),
      pdfs({ saved: 20, remaining: 5, done: false, message: 'PDF sačuvan: 20; nije uspelo: 0. Ostalo je još 5; sledeći prolaz nastavlja.' }),
      pdfs({ saved: 5, remaining: 0, done: true, message: 'PDF sačuvan: 5; nije uspelo: 0.' }),
    ]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))

    expect(await screen.findByText('Gotovo: arhiva od 01.01. do 31.10.2026 je povučena.')).toBeInTheDocument()
    expect(bodies()).toEqual([
      { action: 'pull', direction: 'purchase' },
      { action: 'pull', direction: 'purchase' },
      { action: 'pull', direction: 'purchase' },
      { action: 'pull', direction: 'sales' },
      { action: 'pull', direction: 'sales' },
      { action: 'opening-pdfs' },
      { action: 'opening-pdfs' },
    ])
    expect(mockState.invokes.every(i => i.name === 'sef-archive')).toBe(true)
    expect(screen.getByText('Ulazne fakture za 10.2026: novih 1. Povučeno je sve od 01.01. do 31.10.2026.')).toBeInTheDocument()
    expect(screen.getByText('PDF sačuvan: 5; nije uspelo: 0.')).toBeInTheDocument()
    expect(screen.getByText('PDF-ovi faktura iz početnog stanja')).toBeInTheDocument()
    expect(screen.getByText('U ovom povlačenju: povezano sa početnim stanjem 2; predloga za potvrdu 3.')).toBeInTheDocument()
    expect(screen.getByTestId('archive-progress-purchase').textContent).toContain('Ulazne fakture: povučene')
    expect(screen.getByTestId('archive-progress-sales').textContent).toContain('Izlazne fakture: povučene')
    // Done: the refresh is offered, the pull button is not, and nothing more is asked.
    expect(screen.getByText('Osveži statuse sa SEF-a')).toBeInTheDocument()
    expect(screen.getByText('Arhiva od 01.01. do 31.10.2026 je povučena.')).toBeInTheDocument()
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(mockState.invokes).toHaveLength(7)
  })

  it('stops asking for opening PDFs when a call saves none', async () => {
    mockState.answers = [
      pass({ done: true }),
      pass({ done: true }),
      pdfs({ saved: 0, failed: 3, remaining: 3, done: false, message: 'PDF sačuvan: 0; nije uspelo: 3.' }),
    ]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    expect(await screen.findByText(/^Gotovo: arhiva/)).toBeInTheDocument()
    expect(bodies().filter(b => b.action === 'opening-pdfs')).toHaveLength(1)
    expect(screen.getByText('PDF sačuvan: 0; nije uspelo: 3.')).toBeInTheDocument()
  })

  it('marks the months read and the month being read', async () => {
    let answer: (v: any) => void = () => {}
    mockState.answers = [
      pass({ month: '2026-01' }),
      () => new Promise(r => { answer = r }),
    ]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    await waitFor(() => expect(mockState.invokes).toHaveLength(2))
    const chips = screen.getByTestId('archive-progress-purchase').querySelectorAll('[data-state]')
    expect(Array.from(chips).slice(0, 3).map(c => c.getAttribute('data-state'))).toEqual(['done', 'current', 'waiting'])
    expect(chips[0].textContent).toBe('jan')
    expect(screen.getByTestId('archive-progress-purchase').textContent).toContain('Ulazne fakture: pročitane do 01.2026')
    fireEvent.click(screen.getByText('■ Zaustavi'))
    await act(async () => { answer(pass({ month: '2026-02' })()) })
    expect(await screen.findByText('Zaustavljeno. Sledeći klik nastavlja odatle gde je stalo.')).toBeInTheDocument()
  })

  it('a sales step that leaves part of the month does not mark it read', async () => {
    mockState.runs = [{ direction: 'purchase', period_from: PERIOD.from, period_to: PERIOD.to, month_done: '2026-10-01', finished_at: '2026-11-29T10:00:00Z', updated_at: '2026-11-29T10:00:00Z' }]
    let answer: (v: any) => void = () => {}
    mockState.answers = [
      pass({ month: '2026-01', remaining: 5 }),
      () => new Promise(r => { answer = r }),
    ]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    await waitFor(() => expect(mockState.invokes).toHaveLength(2))
    expect(screen.getByTestId('archive-progress-sales').textContent).toContain('Izlazne fakture: još nisu povučene')
    fireEvent.click(screen.getByText('■ Zaustavi'))
    await act(async () => { answer(pass({ month: '2026-01', remaining: 0 })()) })
    expect(await screen.findByText('Zaustavljeno. Sledeći klik nastavlja odatle gde je stalo.')).toBeInTheDocument()
    expect(screen.getByTestId('archive-progress-sales').textContent).toContain('Izlazne fakture: pročitane do 01.2026')
  })

  it('the stop button stops after the call in flight and asks nothing more', async () => {
    let answer: (v: any) => void = () => {}
    mockState.answers = [() => new Promise(r => { answer = r })]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    fireEvent.click(await screen.findByText('■ Zaustavi'))
    expect(screen.getByText('Zaustavlja se…')).toBeInTheDocument()
    await act(async () => { answer(pass()()) })
    expect(await screen.findByText('Zaustavljeno. Sledeći klik nastavlja odatle gde je stalo.')).toBeInTheDocument()
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(mockState.invokes).toHaveLength(1)
    // The next click continues.
    mockState.answers = [pass({ done: true }), pass({ done: true }), pdfs()]
    fireEvent.click(screen.getByText(BUTTON))
    expect(await screen.findByText(/^Gotovo: arhiva/)).toBeInTheDocument()
    expect(mockState.invokes).toHaveLength(4)
  })

  it('leaving the page stops the loop', async () => {
    let answer: (v: any) => void = () => {}
    mockState.answers = [() => new Promise(r => { answer = r })]
    const { unmount } = render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    await waitFor(() => expect(mockState.invokes).toHaveLength(1))
    unmount()
    await act(async () => { answer(pass()()); await new Promise(r => setTimeout(r, 20)) })
    expect(mockState.invokes).toHaveLength(1)
  })

  it('skips a direction whose run is finished for this period: one more call would restart it', async () => {
    mockState.runs = [
      { direction: 'purchase', period_from: PERIOD.from, period_to: PERIOD.to, month_done: '2026-10-01', finished_at: '2026-11-29T10:00:00Z', updated_at: '2026-11-29T10:00:00Z' },
      { direction: 'sales', period_from: PERIOD.from, period_to: PERIOD.to, month_done: '2026-03-01', finished_at: null, updated_at: '2026-11-29T11:00:00Z' },
    ]
    mockState.answers = [pass({ month: '2026-10', done: true }), pdfs()]
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText(BUTTON)).toBeInTheDocument()
    expect(screen.getByTestId('archive-progress-purchase').textContent).toContain('Ulazne fakture: povučene')
    expect(screen.getByTestId('archive-progress-sales').textContent).toContain('Izlazne fakture: pročitane do 03.2026')
    fireEvent.click(screen.getByText(BUTTON))
    expect(await screen.findByText(/^Gotovo: arhiva/)).toBeInTheDocument()
    expect(bodies()).toEqual([{ action: 'pull', direction: 'sales' }, { action: 'opening-pdfs' }])
  })

  it('a finished run of another period (books start moved) counts as not started', async () => {
    mockState.runs = [
      { direction: 'purchase', period_from: '2026-01-01', period_to: '2026-09-30', month_done: '2026-09-01', finished_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-01T10:00:00Z' },
    ]
    mockState.answers = [pass({ done: true }), pass({ done: true }), pdfs()]
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText(BUTTON)).toBeInTheDocument()
    expect(screen.getByTestId('archive-progress-purchase').textContent).toContain('Ulazne fakture: još nisu povučene')
    fireEvent.click(screen.getByText(BUTTON))
    expect(await screen.findByText(/^Gotovo: arhiva/)).toBeInTheDocument()
    expect(bodies()[0]).toEqual({ action: 'pull', direction: 'purchase' })
  })

  it('when both are finished, only the refresh is offered, and it restarts both on purpose', async () => {
    const fin = (direction: string) => ({ direction, period_from: PERIOD.from, period_to: PERIOD.to, month_done: '2026-10-01', finished_at: '2026-11-29T10:00:00Z', updated_at: '2026-11-29T10:00:00Z' })
    mockState.runs = [fin('purchase'), fin('sales')]
    mockState.answers = [
      pass({ month: '2026-01' }), pass({ month: '2026-10', done: true }),
      pass({ month: '2026-10', done: true }),
      pdfs(),
    ]
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText('Arhiva od 01.01. do 31.10.2026 je povučena.')).toBeInTheDocument()
    expect(screen.queryByText(BUTTON)).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Osveži statuse sa SEF-a'))
    expect(await screen.findByText(/^Gotovo: arhiva/)).toBeInTheDocument()
    expect(bodies()).toEqual([
      { action: 'pull', direction: 'purchase' },
      { action: 'pull', direction: 'purchase' },
      { action: 'pull', direction: 'sales' },
      { action: 'opening-pdfs' },
    ])
  })

  it('a 502 with the progress saved: shows the sentence and the saved progress, stops, and offers the button again', async () => {
    const error = 'SEF nije dostupan: timeout. Faktura 602 nije preuzeta; ono što je preuzeto pre nje je sačuvano, a sledeći klik nastavlja od nje.'
    mockState.answers = [
      pass({ done: true }),
      refusal(502, { fnVersion: 'v1', error, message: 'Izlazne fakture za 01.2026: novih 1.', month: '2026-01', done: false }),
    ]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    expect(await screen.findByText(error)).toBeInTheDocument()
    expect(screen.getByText('Izlazne fakture za 01.2026: novih 1.')).toBeInTheDocument()
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(mockState.invokes).toHaveLength(2)
    expect(bodies().some(b => b.action === 'opening-pdfs')).toBe(false)
    expect(screen.getByText(BUTTON)).toBeInTheDocument()
    expect(screen.queryByText(/^Gotovo/)).not.toBeInTheDocument()
  })

  it('409: another pass holds the run; the sentence, and the loop stops', async () => {
    const busy = 'Arhiva se upravo povlači (u drugom prozoru ili od prethodnog klika). Sačekajte nekoliko minuta pa pokušajte ponovo. Ništa nije urađeno.'
    mockState.answers = [refusal(409, { fnVersion: 'v1', error: busy })]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    expect(await screen.findByText(busy)).toBeInTheDocument()
    expect(mockState.invokes).toHaveLength(1)
  })

  it("SEF's 401 passed through is shown as SEF's refusal, never as 'sign in again'", async () => {
    const rejected = 'SEF je odbio ključ. Proverite ga u Podešavanjima → API Management i ažurirajte integration_credentials. Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.'
    mockState.answers = [refusal(401, { fnVersion: 'v1', error: rejected, month: '2026-01' })]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    expect(await screen.findByText(rejected)).toBeInTheDocument()
    expect(screen.queryByText(/Prijavite se/)).not.toBeInTheDocument()
  })

  it('a refusal of opening PDFs is shown and ends the run', async () => {
    mockState.answers = [pass({ done: true }), pass({ done: true }), refusal(403, { error: 'SEF je odbio zahtev — ključ možda nema dozvolu za ulazne fakture.' })]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    expect(await screen.findByText('SEF je odbio zahtev — ključ možda nema dozvolu za ulazne fakture.')).toBeInTheDocument()
    expect(screen.queryByText(/^Gotovo/)).not.toBeInTheDocument()
  })

  it('a function that does not answer is said so', async () => {
    mockState.answers = [() => ({ data: null, error: { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function' } })]
    render(<SefArchivePanel isAdministrator />)
    fireEvent.click(await screen.findByText(BUTTON))
    expect(await screen.findByText('Failed to send a request to the Edge Function')).toBeInTheDocument()
  })

  it('cannot read where the pull stands: says so and offers no button, so a finished run is never restarted by accident', async () => {
    mockState.fromError.sef_archive_runs = { message: 'veza je prekinuta' }
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText('Stanje povlačenja nije moglo da se pročita: veza je prekinuta')).toBeInTheDocument()
    expect(screen.queryByText(BUTTON)).not.toBeInTheDocument()
    expect(screen.queryByText('Osveži statuse sa SEF-a')).not.toBeInTheDocument()
  })
})

describe('PIBs without a partner', () => {
  beforeEach(() => { mockState.booksStart = '2026-11-01' })

  it('lists PIB, name, direction and count, the rows with no PIB included', async () => {
    mockState.unmatched = [
      { direction: 'purchase', partner_vat_number: '100000001', partner_name: 'Primer Jedan doo', invoices: 3 },
      { direction: 'sales', partner_vat_number: null, partner_name: 'Primer Dva', invoices: 1 },
    ]
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText('Fakture iz arhive bez partnera (2)')).toBeInTheDocument()
    expect(screen.getByText('PIB ovih faktura nema nijedan partner u aplikaciji, pa se ne vide ni na jednoj kartici partnera. Kad dodate partnera sa tim PIB-om, fakture se same pojavljuju na njegovoj kartici.')).toBeInTheDocument()
    const box = screen.getByTestId('archive-unmatched')
    const cells = Array.from(box.querySelectorAll('tbody tr')).map(tr => Array.from(tr.querySelectorAll('td')).map(td => td.textContent))
    expect(cells).toEqual([
      ['100000001', 'Primer Jedan doo', 'Ulazne', '3'],
      ['bez PIB-a', 'Primer Dva', 'Izlazne', '1'],
    ])
    expect(Array.from(box.querySelectorAll('th')).map(t => t.textContent)).toEqual(['PIB', 'Naziv', 'Smer', 'Faktura'])
  })

  it('says when every archive invoice has a partner', async () => {
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText('Sve fakture iz arhive imaju partnera u aplikaciji.')).toBeInTheDocument()
  })

  it('shows a failed read', async () => {
    mockState.rpcError.sef_archive_unmatched_partners = { message: 'veza je prekinuta' }
    render(<SefArchivePanel isAdministrator />)
    expect(await screen.findByText('Spisak nije mogao da se učita: veza je prekinuta')).toBeInTheDocument()
  })
})
