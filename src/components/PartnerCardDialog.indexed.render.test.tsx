import React from 'react'
import { render, screen } from '@testing-library/react'
import PartnerCardDialog from './PartnerCardDialog'

// Open indexed invoices on the partner card: FlowBase's port of Mintflow's
// PartnerCardDialog.indexed.render.test.tsx (plan 2026-12-12). Listed below
// the balance with the booked remainder, the `vezano za EUR` tag and the
// value today beside it. A missing rate shows the booked remainder and says
// so. Every firm, number and figure is invented.

const mockData: any = {}
jest.mock('../services/loadPartnerCard', () => ({ ...jest.requireActual('../services/loadPartnerCard'), loadPartnerCard: async () => mockData }))
jest.mock('../contexts/CompaniesContext', () => ({
  useCompanies: () => ({ companies: [{ id: 'co', name: 'Firma doo' }], defaultCompany: { id: 'co', name: 'Firma doo' }, showPicker: false }),
}))
jest.mock('./DocumentViewerDialog', () => () => null)
jest.mock('../supabase', () => {
  const q = (): any => {
    const b: any = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: null, error: null }) }
    return b
  }
  return { supabase: { from: () => q(), functions: { invoke: async () => ({ data: null, error: null }) } } }
})

const indexedRow = (over: any = {}) => ({
  invoice_id: 'x1', invoice_number: 'IX-1', currency: 'RSD', booked: 58500,
  index_currency: 'EUR', remaining_index: 500, today: 59125, ...over,
})

beforeEach(() => {
  Object.keys(mockData).forEach(k => delete mockData[k])
  Object.assign(mockData, {
    documents: [{
      id: 'x1', invoice_number: 'IX-1', invoice_date: '2026-10-02', type: 'expense', document_type: 'invoice', currency: 'RSD',
      amount: 117000, amount_rsd: 117000, adjusts_invoice_id: null, prior_period: false, advance_open: null, advance_deducted_rsd: 0,
    }],
    payments: [], usage: [], coverage: [], direct: [], plans: [],
    withDocs: new Set(), booksStart: null, archive: [], archiveError: null,
    indexed: [indexedRow()],
  })
})

const TITLE = 'Otvorene fakture vezane za valutu'
const MISSING = 'Današnji kurs nije dostupan — prikazan je knjiženi iznos.'

const open = async () => {
  render(<PartnerCardDialog partner={{ id: 'p1', name: 'Dobavljac Jedan' }} onClose={() => {}} />)
  await screen.findByText('Račun IX-1')
}

describe('otvorene fakture vezane za valutu na kartici partnera', () => {
  it('svaku navodi sa knjiženim ostatkom, oznakom i vrednošću danas', async () => {
    await open()
    expect(screen.getByText(TITLE)).toBeInTheDocument()
    const line = screen.getByText(/^Račun IX-1 · otvoreno/)
    expect(line).toHaveTextContent('otvoreno 58.500,00 RSD')
    expect(line).toHaveTextContent('vezano za EUR')
    expect(line).toHaveTextContent('≈ danas 59.125,00 RSD')
    expect(screen.queryByText(MISSING)).not.toBeInTheDocument()
  })

  it('bez kursa pokazuje knjiženi ostatak i kaže da kursa nema', async () => {
    mockData.indexed = [indexedRow({ today: null })]
    await open()
    expect(screen.getByText(/^Račun IX-1 · otvoreno/)).toHaveTextContent('otvoreno 58.500,00 RSD')
    expect(screen.queryByText(/≈ danas/)).not.toBeInTheDocument()
    expect(screen.getByText(MISSING)).toBeInTheDocument()
  })

  it('nema okvira kada nijedna nije otvorena, ni kada učitavač o njima ništa ne kaže', async () => {
    mockData.indexed = []
    const { unmount } = render(<PartnerCardDialog partner={{ id: 'p1', name: 'Dobavljac Jedan' }} onClose={() => {}} />)
    await screen.findByText('Račun IX-1')
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
    unmount()
    delete mockData.indexed
    await open()
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument()
  })
})
