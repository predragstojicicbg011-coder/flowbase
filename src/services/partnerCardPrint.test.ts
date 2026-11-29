import { partnerCardPrintHtml } from './partnerCardPrint'
import { buildPartnerCard } from './partnerCard'

// The card as a page to print or save as PDF: the header names both sides
// and the period, the table and the verdict are the screen's, the two lists
// below say they are out of the balance, and nothing the partner wrote can
// turn into markup.

const card = buildPartnerCard({
  documents: [
    { id: 'f1', invoice_number: 'F-412/26', invoice_date: '2026-10-03', type: 'expense', document_type: 'invoice', currency: 'RSD',
      amount: 120000, amount_rsd: 120000, adjusts_invoice_id: null, prior_period: false, advance_open: null, advance_deducted_rsd: 0 },
    { id: 'a1', invoice_number: 'AV104/2026', invoice_date: '2026-10-05', type: 'expense', document_type: 'advance_invoice', currency: 'RSD',
      amount: 50000, amount_rsd: 50000, adjusts_invoice_id: null, prior_period: true, advance_open: 50000, advance_deducted_rsd: 0 },
  ],
  payments: [{ invoice_id: 'f1', transaction_id: 't1', date: '2026-10-12', amount_rsd: 60000, bank: 'OTP banka' }],
  usage: [], coverage: [],
  direct: [{ id: 'd1', date: '2026-10-15', amount_rsd: 8400, bank: 'Banca Intesa', note: 'prevoz <robe>', direction: 'out' }],
}, { from: '2026-10-01', to: '2026-10-31' })

const html = partnerCardPrintHtml({
  company: { full_legal_name: 'Firma Alfa doo', address: 'Ulica 1', city: 'Beograd', pib: '100000001' },
  partner: { name: 'Beton & Plus doo', tax_id: '100000004', address: 'Put 2', city: 'Novi Sad' },
  period: { from: '2026-10-01', to: '2026-10-31' },
  card,
  generatedOn: '2026-10-31',
})

describe('the printed partner card', () => {
  it('names both sides, the period and the day it was made', () => {
    expect(html).toContain('<title>Kartica partnera — Beton &amp; Plus doo</title>')
    expect(html).toContain('Firma Alfa doo')
    expect(html).toContain('PIB 100000001')
    expect(html).toContain('Beton &amp; Plus doo')
    expect(html).toContain('PIB 100000004')
    expect(html).toContain('Period: 01.10.2026 – 31.10.2026')
    expect(html).toContain('Izrađeno 31.10.2026')
  })

  it('carries the table, the opening balance and the verdict', () => {
    expect(html).toContain('Početni saldo')
    expect(html).toContain('Račun F-412/26')
    expect(html).toContain('Isplata — OTP banka')
    expect(html).toContain('120.000,00')
    expect(html).toContain('Dugujemo partneru na 31.10.2026')
    expect(html).toContain('60.000,00 RSD')
  })

  it('lists advances and direct payments as out of the balance, escaped', () => {
    expect(html).toContain('Avansi kod dobavljača (ne ulaze u saldo)')
    expect(html).toContain('AV104/2026')
    expect(html).toContain('Direktna plaćanja bez računa (ne menjaju saldo)')
    expect(html).toContain('prevoz &lt;robe&gt;')
    expect(html).not.toContain('<robe>')
  })

  it('prints on A4 and opens the print dialog by itself', () => {
    expect(html).toContain('@page { size: A4')
    expect(html).toContain('window.print()')
  })
})

describe('a proforma a bill used directly, printed (20261125100000)', () => {
  it('is listed below the balance, and the warning says what is still waiting', () => {
    const c = buildPartnerCard({
      documents: [
        { id: 'p7', invoice_number: 'PR-7', invoice_date: '2026-11-02', type: 'expense', document_type: 'proforma', currency: 'RSD',
          amount: 3000, amount_rsd: 3000, adjusts_invoice_id: null, prior_period: false, advance_open: null, advance_deducted_rsd: 0 },
        { id: 'b21', invoice_number: 'F-21', invoice_date: '2026-11-10', type: 'expense', document_type: 'invoice', currency: 'RSD',
          amount: 2400, amount_rsd: 2400, adjusts_invoice_id: null, prior_period: false, advance_open: null, advance_deducted_rsd: 0 },
      ],
      payments: [{ invoice_id: 'p7', transaction_id: 't7', date: '2026-11-03', amount_rsd: 3000, bank: 'OTP banka' }],
      usage: [{ final_invoice_id: 'b21', advance_invoice_id: 'p7', amount_rsd: 2400, amount: 2400 }], coverage: [], direct: [],
    }, { from: null, to: null })
    const page = partnerCardPrintHtml({
      company: { full_legal_name: 'Firma Alfa doo', address: null, city: null, pib: null },
      partner: { name: 'Dobavljač D', tax_id: null, address: null, city: null },
      period: { from: null, to: null }, card: c, generatedOn: '2026-11-25',
    })
    expect(page).toContain('Predračun PR-7 iskorišćen računom F-21')
    expect(page).toContain('Plaćeno po predračunima, a još nije zatvoreno avansnim računom ni računom: 600,00')
  })
})

describe('SEF invoices from before books start, printed', () => {
  const archive = {
    booksStart: '2026-11-01',
    rows: [
      { id: 'a1', source: 'archive' as const, direction: 'purchase' as const, date: '2026-02-01', number: 'F-1/<26>', amount: 1000, currency: 'RSD', status: 'Storno', hasPdf: true, pdfPath: 'co/1.pdf', pdfKind: null, isNew: false },
      { id: 'a3', source: 'archive' as const, direction: 'sales' as const, date: null, number: null, amount: 2500.5, currency: 'EUR', status: null, hasPdf: false, pdfPath: null, pdfKind: null, isNew: false },
      { id: 'q1', source: 'inbox' as const, direction: 'purchase' as const, date: '2026-10-05', number: 'UF-11', amount: 450, currency: 'RSD', status: 'Seen', hasPdf: false, pdfPath: null, pdfKind: null, isNew: false },
    ],
  }
  const page = partnerCardPrintHtml({
    company: { full_legal_name: 'Firma Alfa doo' }, partner: { name: 'Beton & Plus doo', tax_id: '100000004' },
    period: { from: '2026-10-01', to: '2026-10-31' }, card, generatedOn: '2026-10-31', archive,
  })

  it('are a section of their own after the balance, each in its own currency, escaped', () => {
    expect(page).toContain('<h3>Fakture sa SEF-a pre 01.11.2026 (ne ulaze u saldo)</h3>')
    expect(page.indexOf('Fakture sa SEF-a pre')).toBeGreaterThan(page.indexOf('class="total"'))
    expect(page).toContain('<th>Datum</th><th>Broj</th><th>Smer</th><th class="n">Iznos</th><th>Status na SEF-u</th>')
    expect(page).toContain('<td>01.02.2026</td><td>F-1/&lt;26&gt;</td><td>Ulazna</td><td class="n">1.000,00 RSD</td><td>Stornirana</td>')
    expect(page).toContain('<td>—</td><td>bez broja</td><td>Izlazna</td><td class="n">2.500,50 EUR</td><td>—</td>')
  })

  it('print an invoice still in the inbox among them, marked „u sandučetu“ (R13)', () => {
    expect(page).toContain('<td>05.10.2026</td><td>UF-11 <span class="ref">u sandučetu</span></td><td>Ulazna</td><td class="n">450,00 RSD</td>')
    // Only the inbox row carries the mark.
    expect(page.split('u sandučetu').length - 1).toBe(1)
  })

  it('leave the balance as it was', () => {
    const without = partnerCardPrintHtml({
      company: { full_legal_name: 'Firma Alfa doo' }, partner: { name: 'Beton & Plus doo', tax_id: '100000004' },
      period: { from: '2026-10-01', to: '2026-10-31' }, card, generatedOn: '2026-10-31',
    })
    const total = (h: string) => h.slice(h.indexOf('<div class="total">'), h.indexOf('</div>', h.indexOf('<div class="total">')))
    expect(total(page)).toBe(total(without))
    expect(without).not.toContain('Fakture sa SEF-a pre')
  })

  it('print nothing when there are none', () => {
    const empty = partnerCardPrintHtml({
      company: { full_legal_name: 'Firma Alfa doo' }, partner: { name: 'P' },
      period: { from: null, to: null }, card, generatedOn: '2026-10-31', archive: { booksStart: '2026-11-01', rows: [] },
    })
    expect(empty).not.toContain('Fakture sa SEF-a pre')
  })
})
