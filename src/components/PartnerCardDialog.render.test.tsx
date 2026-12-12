import React from 'react'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import PartnerCardDialog from './PartnerCardDialog'

// The partner's card on screen: the running balance, the verdict, the two
// lists below it that do not move the balance, the PDF shown in place, and
// the card in dinars or in euros.

const mockData: any = {}
const mockLoads: string[] = []
jest.mock('../services/loadPartnerCard', () => ({ ...jest.requireActual('../services/loadPartnerCard'), loadPartnerCard: async (_c: any, _p: string, _co: string, currency: string) => { mockLoads.push(currency); return mockData } }))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'co', name: 'Firma doo' }], defaultCompany: { id: 'co', name: 'Firma doo' }, showPicker: false }),
}))
jest.mock('./DocumentViewerDialog', () => ({ invoiceId, documents, title }: any) =>
  <div>Pregled {invoiceId ?? documents.map((d: any) => d.path).join(',')} · {title}</div>)
const mockInvoke: { answers: any[]; sent: any[] } = { answers: [], sent: [] }
jest.mock('../supabase', () => {
  const rows: Record<string, any> = {
    company_profiles: { full_legal_name: 'Firma doo', address: 'Ulica 1', city: 'Beograd', pib: '100000001' },
    partners: { id: 'p1', name: 'Beton Plus doo', tax_id: '100000004', address: 'Put 2', city: 'Novi Sad' },
  }
  const q = (t: string): any => {
    const b: any = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: rows[t] ?? null, error: null }) }
    return b
  }
  return {
    supabase: {
      from: (t: string) => q(t),
      functions: {
        invoke: async (name: string, o: any) => {
          mockInvoke.sent.push({ name, body: o.body })
          return mockInvoke.answers.shift() ?? { data: null, error: null }
        },
      },
    },
  }
})

const doc = (over: any) => ({
  id: 'x', invoice_number: null, invoice_date: '2026-10-01', type: 'expense', document_type: 'invoice', currency: 'RSD',
  amount: 0, amount_rsd: 0, adjusts_invoice_id: null, prior_period: false, advance_open: null, advance_deducted_rsd: 0, ...over,
})

beforeEach(() => {
  mockLoads.length = 0
  Object.assign(mockData, {
    documents: [
      doc({ id: 'f412', invoice_number: 'F-412/26', invoice_date: '2026-10-03', amount: 120000, amount_rsd: 120000 }),
      doc({ id: 'av1', invoice_number: 'AV104/2026', document_type: 'advance_invoice', amount: 329725.45, amount_rsd: 329725.45, advance_open: 6599.88, prior_period: true }),
      doc({ id: 'f745', invoice_number: '745/2026', invoice_date: '2026-10-14', amount: 323125.57, amount_rsd: 323125.57 }),
    ],
    payments: [{ invoice_id: 'f412', transaction_id: 't1', date: '2026-10-12', amount_rsd: 60000, bank: 'OTP banka' }],
    usage: [{ final_invoice_id: 'f745', advance_invoice_id: 'av1', amount_rsd: 323125.57 }], coverage: [],
    direct: [{ id: 'd1', date: '2026-10-15', amount_rsd: 8400, bank: 'Banca Intesa', note: 'prevoz robe', direction: 'out' }],
    withDocs: new Set(['f412']),
    plans: [],
    booksStart: null, archive: [], archiveError: null,
  })
  mockInvoke.answers.length = 0
  mockInvoke.sent.length = 0
})

const open = async () => {
  render(<PartnerCardDialog partner={{ id: 'p1', name: 'Beton Plus doo' }} onClose={() => {}} />)
  await screen.findByText('Račun F-412/26')
}

describe('the partner card', () => {
  it('shows each instalment plan with its next payment and what remains', async () => {
    mockData.plans = [
      { invoice_id: 'f412', invoice_number: 'F-412/26', count: 12, paid_count: 1, next_due_date: '2027-02-15', next_amount: 5000, remaining: 105000 },
      { invoice_id: 'f745', invoice_number: '745/2026', count: 3, paid_count: 3, next_due_date: null, next_amount: 0, remaining: 0 },
    ]
    await open()
    expect(screen.getByText('Računi na rate')).toBeInTheDocument()
    expect(screen.getByText('Račun F-412/26 · sledeća rata 15.02.2027 5.000,00 RSD · 1/12 plaćeno · preostalo 105.000,00 RSD')).toBeInTheDocument()
    expect(screen.getByText('Račun 745/2026 · plaćen u celosti · 3/3 plaćeno')).toBeInTheDocument()
  })

  it('shows no plans box when there are none', async () => {
    await open()
    expect(screen.queryByText('Računi na rate')).not.toBeInTheDocument()
  })

  it('shows each change with the running balance and who owes whom', async () => {
    await open()
    expect(screen.getByText(/^Isplata — OTP banka/)).toBeInTheDocument()
    expect(screen.getByText(/^Dugujemo partneru/)).toBeInTheDocument()
    expect(screen.getAllByText('60.000,00 RSD').length).toBeGreaterThan(0)
  })

  it('lists advances and direct payments below, out of the balance', async () => {
    await open()
    expect(screen.getByText('Avansi kod dobavljača (ne ulaze u saldo)')).toBeInTheDocument()
    expect(screen.getByText(/Avansni račun AV104\/2026/)).toBeInTheDocument()
    expect(screen.getByText(/^Zatvoreno avansom AV104\/2026/)).toBeInTheDocument()
    expect(screen.getByText(/otvoreno 6\.599,88/)).toBeInTheDocument()
    expect(screen.getByText('Direktna plaćanja bez računa (ne menjaju saldo)')).toBeInTheDocument()
    expect(screen.getByText(/prevoz robe/)).toBeInTheDocument()
  })

  it('shows a bill and its attachments in place from its PDF button', async () => {
    await open()
    // On the bill's row and on its payment's; the advance has no PDF.
    expect(screen.getAllByLabelText('PDF F-412/26')).toHaveLength(2)
    expect(screen.queryByLabelText('PDF AV104/2026')).not.toBeInTheDocument()
    fireEvent.click(screen.getAllByLabelText('PDF F-412/26')[0])
    expect(screen.getByText('Pregled f412 · Beton Plus doo · F-412/26')).toBeInTheDocument()
  })

  it('is shown in euros when asked, read again from the euro amounts', async () => {
    await open()
    expect(mockLoads).toEqual(['RSD'])
    fireEvent.change(screen.getByLabelText('Valuta'), { target: { value: 'EUR' } })
    await screen.findAllByText('60.000,00 EUR')
    expect(mockLoads).toEqual(['RSD', 'EUR'])
  })

  it('closes from the top corner, apart from the filters', async () => {
    const onClose = jest.fn()
    render(<PartnerCardDialog partner={{ id: 'p1', name: 'Beton Plus doo' }} onClose={onClose} />)
    await screen.findByText('Račun F-412/26')
    const close = screen.getByLabelText('Zatvori')
    expect(close.parentElement).toContainElement(screen.getByText('Kartica — Beton Plus doo'))
    expect(close.parentElement).not.toContainElement(screen.getByLabelText('Do'))
    fireEvent.click(close)
    expect(onClose).toHaveBeenCalled()
  })

  it('counts what came before the period as the opening balance', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('Od'), { target: { value: '2026-10-10' } })
    expect(screen.getByText('Početni saldo')).toBeInTheDocument()
    expect(screen.queryByText('Račun F-412/26')).not.toBeInTheDocument()
  })
})

describe('exporting the card', () => {
  it('prints the card with both parties into a frame', async () => {
    await open()
    fireEvent.click(screen.getByText('Izvezi PDF'))
    await screen.findByText('Izvezi PDF')
    await new Promise(r => setTimeout(r, 20))
    const frame = document.querySelector('iframe[title="Kartica za štampu"]') as HTMLIFrameElement
    expect(frame).not.toBeNull()
    expect(frame.srcdoc).toContain('Beton Plus doo')
    expect(frame.srcdoc).toContain('PIB 100000001')
    expect(frame.srcdoc).toContain('Račun F-412/26')
  })
})

describe('the IOS', () => {
  it('prints the open items on the end date of the card into a frame', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('Do'), { target: { value: '2026-10-31' } })
    fireEvent.click(screen.getByText('IOS'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    const frame = document.querySelector('iframe[title="IOS za štampu"]') as HTMLIFrameElement
    expect(frame).not.toBeNull()
    expect(frame.srcdoc).toContain('IZVOD OTVORENIH STAVKI')
    expect(frame.srcdoc).toContain('na dan 31.10.2026')
    expect(frame.srcdoc).toContain('IOS-100000004-20261031')
    expect(frame.srcdoc).toContain('F-412/26')
    expect(frame.srcdoc).toContain('60.000,00 RSD')
  })
})

describe('an invoice stornoed on SEF', () => {
  beforeEach(() => {
    mockData.documents = [
      ...mockData.documents,
      doc({ id: 'r9', invoice_number: 'IF-9/26', invoice_date: '2026-10-20', type: 'revenue', amount: 50000, amount_rsd: 50000, voided: 'Stornirana na SEF-u' }),
    ]
  })
  afterEach(() => jest.restoreAllMocks())

  it('is marked on the card', async () => {
    await open()
    expect(screen.getByText('Stornirana na SEF-u')).toBeInTheDocument()
  })

  it('asks before printing the IOS, and prints nothing when declined', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false)
    document.querySelectorAll('iframe').forEach(f => f.remove())
    await open()
    fireEvent.change(screen.getByLabelText('Do'), { target: { value: '2026-10-31' } })
    fireEvent.click(screen.getByText('IOS'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('stornirana na SEF-u (IF-9/26)'))
    expect(document.querySelector('iframe[title="IOS za štampu"]')).toBeNull()
  })

  it('prints the IOS with the note when confirmed', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true)
    await open()
    fireEvent.change(screen.getByLabelText('Do'), { target: { value: '2026-10-31' } })
    fireEvent.click(screen.getByText('IOS'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    const frame = document.querySelector('iframe[title="IOS za štampu"]') as HTMLIFrameElement
    expect(frame.srcdoc).toContain('<div class="void">Stornirana na SEF-u</div>')
  })
})

// ── SEF invoices from before books start ───────────────────────────────────

const TITLE = 'Fakture sa SEF-a pre 01.11.2026 (ne ulaze u saldo)'
const archiveRow = (over: any) => ({
  id: 'a', source: 'archive', direction: 'purchase', date: '2026-03-10', number: null, amount: 1000, currency: 'RSD', status: 'Approved',
  hasPdf: false, pdfPath: null, pdfKind: null, isNew: false, ...over,
})
// The archive rows and two inbox rows nobody booked (R13): one with a kept PDF, one without.
const withInbox = () => Object.assign(mockData, {
  booksStart: '2026-11-01',
  archive: [
    archiveRow({ id: 'a1', number: 'UF-7/26', date: '2026-02-01', amount: 12000, status: 'Approved', hasPdf: true }),
    archiveRow({ id: 'q1', source: 'inbox', number: 'UF-11/26', date: '2026-10-05', amount: 450, status: 'Seen', hasPdf: true, pdfPath: 'co/q1.pdf' }),
    archiveRow({ id: 'q2', source: 'inbox', number: 'IF-13/26', direction: 'sales', date: '2026-10-06', amount: 700, status: 'Sent' }),
  ],
})
const withArchive = () => Object.assign(mockData, {
  booksStart: '2026-11-01',
  archive: [
    archiveRow({ id: 'a1', number: 'UF-7/26', date: '2026-02-01', amount: 12000, status: 'Approved', hasPdf: true }),
    archiveRow({ id: 'a2', number: 'UF-9/26', date: '2026-05-02', amount: 2500.5, currency: 'EUR', status: 'New', isNew: true }),
    archiveRow({ id: 'a3', number: null, direction: 'sales', date: '2026-06-06', amount: 4800, status: 'Sent' }),
  ],
})
const verdictText = () => screen.getByText(/^Dugujemo partneru/).parentElement!.textContent

describe('SEF invoices from before books start on the card', () => {
  afterEach(() => jest.restoreAllMocks())

  it('are listed below the balance, each in its own currency, with the SEF status in words', async () => {
    withArchive()
    await open()
    expect(screen.getByText(TITLE)).toBeInTheDocument()
    const section = screen.getByText(TITLE).parentElement!
    const rows = Array.from(section.querySelectorAll('tbody tr')).map(r => Array.from(r.querySelectorAll('td')).map(td => td.textContent))
    expect(rows).toEqual([
      ['01.02.2026', 'UF-7/26', 'Ulazna', '12.000,00 RSD', 'Odobrena', 'PDF'],
      ['02.05.2026', 'UF-9/26', 'Ulazna', '2.500,50 EUR', 'Nova', 'PDF'],
      ['06.06.2026', 'bez broja', 'Izlazna', '4.800,00 RSD', 'Poslata', 'PDF'],
    ])
    expect(Array.from(section.querySelectorAll('th')).map(th => th.textContent)).toEqual(['Datum', 'Broj', 'Smer', 'Iznos', 'Status na SEF-u', ''])
  })

  it('leave the balance exactly as it was without them', async () => {
    await open()
    const without = verdictText()
    const rowsWithout = document.querySelectorAll('table')[0].querySelectorAll('tbody tr').length
    cleanup()
    withArchive()
    await open()
    expect(verdictText()).toBe(without)
    expect(document.querySelectorAll('table')[0].querySelectorAll('tbody tr').length).toBe(rowsWithout)
  })

  it('stay whatever the period Od/Do', async () => {
    withArchive()
    await open()
    fireEvent.change(screen.getByLabelText('Od'), { target: { value: '2026-10-10' } })
    fireEvent.change(screen.getByLabelText('Do'), { target: { value: '2026-10-11' } })
    expect(screen.queryByText('Račun F-412/26')).not.toBeInTheDocument()
    expect(screen.getByText(TITLE)).toBeInTheDocument()
    expect(screen.getByText('UF-7/26')).toBeInTheDocument()
    expect(screen.getByText('UF-9/26')).toBeInTheDocument()
  })

  it('are not shown without books start, nor when there are none', async () => {
    Object.assign(mockData, { booksStart: null, archive: [] })
    await open()
    expect(screen.queryByText(/Fakture sa SEF-a pre/)).not.toBeInTheDocument()
    cleanup()
    Object.assign(mockData, { booksStart: '2026-11-01', archive: [] })
    await open()
    expect(screen.queryByText(/Fakture sa SEF-a pre/)).not.toBeInTheDocument()
  })

  it('say why when they could not be read, and the card stands', async () => {
    Object.assign(mockData, { booksStart: '2026-11-01', archive: [], archiveError: 'Fakture sa SEF-a pre početka knjiga nisu mogle da se učitaju: permission denied' })
    await open()
    expect(screen.getByText('Fakture sa SEF-a pre početka knjiga nisu mogle da se učitaju: permission denied')).toBeInTheDocument()
    expect(screen.getByText(/^Dugujemo partneru/)).toBeInTheDocument()
  })

  it('open a kept PDF in place with one call, asking nothing', async () => {
    withArchive()
    const confirm = jest.spyOn(window, 'confirm')
    mockInvoke.answers.push({ data: { path: 'co/701.pdf', already_had_it: true }, error: null })
    await open()
    fireEvent.click(screen.getByLabelText('PDF sa SEF-a UF-7/26'))
    expect(await screen.findByText('Pregled co/701.pdf · Beton Plus doo · UF-7/26')).toBeInTheDocument()
    expect(mockInvoke.sent).toEqual([{ name: 'sef-archive', body: { action: 'pdf', archiveId: 'a1' } }])
    expect(confirm).not.toHaveBeenCalled()
  })

  it('a received invoice still New: asks first, and fetches only after yes', async () => {
    withArchive()
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true)
    mockInvoke.answers.push(
      { data: { needsConfirm: true, canConfirm: true, message: 'SEF će ovu fakturu označiti kao viđenu. Nastaviti?', sef_status: 'New' }, error: null },
      { data: { path: 'co/902.pdf', already_had_it: false }, error: null },
    )
    await open()
    fireEvent.click(screen.getByLabelText('PDF sa SEF-a UF-9/26'))
    expect(await screen.findByText('Pregled co/902.pdf · Beton Plus doo · UF-9/26')).toBeInTheDocument()
    expect(confirm).toHaveBeenCalledWith('SEF će ovu fakturu označiti kao viđenu. Nastaviti?')
    expect(mockInvoke.sent.map(s => s.body)).toEqual([
      { action: 'pdf', archiveId: 'a2' },
      { action: 'pdf', archiveId: 'a2', confirmSeen: true },
    ])
  })

  it('a received invoice still New: the sentence is asked even when the answer carries none', async () => {
    withArchive()
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false)
    mockInvoke.answers.push({ data: { needsConfirm: true, canConfirm: true }, error: null })
    await open()
    fireEvent.click(screen.getByLabelText('PDF sa SEF-a UF-9/26'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(confirm).toHaveBeenCalledWith('SEF će ovu fakturu označiti kao viđenu. Nastaviti?')
  })

  it('a received invoice still New: a no fetches nothing', async () => {
    withArchive()
    jest.spyOn(window, 'confirm').mockReturnValue(false)
    mockInvoke.answers.push({ data: { needsConfirm: true, canConfirm: true, message: 'SEF će ovu fakturu označiti kao viđenu. Nastaviti?' }, error: null })
    await open()
    fireEvent.click(screen.getByLabelText('PDF sa SEF-a UF-9/26'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(mockInvoke.sent).toHaveLength(1)
    expect(screen.queryByText(/^Pregled/)).not.toBeInTheDocument()
  })

  it('without the right to confirm: says why and offers no confirm', async () => {
    withArchive()
    const confirm = jest.spyOn(window, 'confirm')
    const why = 'Fakturu koja je na SEF-u još nova može da otvori samo ko knjiži, jer je SEF tada označava kao viđenu.'
    mockInvoke.answers.push({ data: { needsConfirm: true, canConfirm: false, message: why }, error: null })
    await open()
    fireEvent.click(screen.getByLabelText('PDF sa SEF-a UF-9/26'))
    expect(await screen.findByText(why)).toBeInTheDocument()
    expect(confirm).not.toHaveBeenCalled()
    expect(mockInvoke.sent).toHaveLength(1)
  })

  it('a refusal from SEF (401 passed through) is shown word for word, never as signing in', async () => {
    withArchive()
    const refusal = 'SEF je odbio ključ. Proverite ga u Podešavanjima → API Management i ažurirajte integration_credentials.'
    mockInvoke.answers.push({ data: null, error: { context: { status: 401, json: async () => ({ error: refusal }) } } })
    await open()
    fireEvent.click(screen.getByLabelText('PDF sa SEF-a bez broja'))
    expect(await screen.findByText(refusal)).toBeInTheDocument()
    expect(screen.queryByText(/Prijavite se/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^Pregled/)).not.toBeInTheDocument()
  })
})

describe('SEF invoices from before books start still in the inbox (R13)', () => {
  it('are listed among the archive rows, marked „u sandučetu“, with a PDF only when one is kept', async () => {
    withInbox()
    await open()
    const section = screen.getByText(TITLE).parentElement!
    const rows = Array.from(section.querySelectorAll('tbody tr')).map(r => Array.from(r.querySelectorAll('td')).map(td => td.textContent))
    expect(rows).toEqual([
      ['01.02.2026', 'UF-7/26', 'Ulazna', '12.000,00 RSD', 'Odobrena', 'PDF'],
      ['05.10.2026', 'UF-11/26u sandučetu', 'Ulazna', '450,00 RSD', 'Pregledana', 'PDF'],
      ['06.10.2026', 'IF-13/26u sandučetu', 'Izlazna', '700,00 RSD', 'Poslata', ''],
    ])
    expect(section.querySelectorAll('[data-inbox-row]')).toHaveLength(2)
    expect(screen.queryByLabelText('PDF sa SEF-a IF-13/26')).not.toBeInTheDocument()
  })

  it('open a kept PDF from storage, and never ask SEF', async () => {
    withInbox()
    await open()
    fireEvent.click(screen.getByLabelText('PDF sa SEF-a UF-11/26'))
    expect(await screen.findByText('Pregled co/q1.pdf · Beton Plus doo · UF-11/26')).toBeInTheDocument()
    expect(mockInvoke.sent).toEqual([])
  })

  it('leave the balance exactly as it was without them', async () => {
    await open()
    const without = verdictText()
    cleanup()
    withInbox()
    await open()
    expect(verdictText()).toBe(without)
  })

  it('are on the printed card, marked, and not on the IOS', async () => {
    withInbox()
    document.querySelectorAll('iframe').forEach(f => f.remove())
    await open()
    fireEvent.click(screen.getByText('Izvezi PDF'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    const card = document.querySelector('iframe[title="Kartica za štampu"]') as HTMLIFrameElement
    expect(card.srcdoc).toContain('UF-11/26 <span class="ref">u sandučetu</span>')
    expect(card.srcdoc).toContain('IF-13/26 <span class="ref">u sandučetu</span>')

    fireEvent.change(screen.getByLabelText('Do'), { target: { value: '2026-10-31' } })
    fireEvent.click(screen.getByText('IOS'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    const ios = document.querySelector('iframe[title="IOS za štampu"]') as HTMLIFrameElement
    expect(ios.srcdoc).toContain('IZVOD OTVORENIH STAVKI')
    expect(ios.srcdoc).not.toContain('UF-11/26')
    expect(ios.srcdoc).not.toContain('IF-13/26')
    expect(ios.srcdoc).not.toContain('u sandučetu')
  })
})

describe('SEF invoices from before books start, printed', () => {
  it('are on the printed card, and not on the IOS', async () => {
    withArchive()
    document.querySelectorAll('iframe').forEach(f => f.remove())
    await open()
    fireEvent.click(screen.getByText('Izvezi PDF'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    const card = document.querySelector('iframe[title="Kartica za štampu"]') as HTMLIFrameElement
    expect(card.srcdoc).toContain(TITLE)
    expect(card.srcdoc).toContain('UF-9/26')
    expect(card.srcdoc).toContain('2.500,50 EUR')

    fireEvent.change(screen.getByLabelText('Do'), { target: { value: '2026-10-31' } })
    fireEvent.click(screen.getByText('IOS'))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    const ios = document.querySelector('iframe[title="IOS za štampu"]') as HTMLIFrameElement
    expect(ios.srcdoc).toContain('IZVOD OTVORENIH STAVKI')
    expect(ios.srcdoc).not.toContain('Fakture sa SEF-a')
    expect(ios.srcdoc).not.toContain('UF-7/26')
    expect(ios.srcdoc).not.toContain('UF-9/26')
  })
})
