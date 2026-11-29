import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
import OpeningProposals from './OpeningProposals'

// "Povezivanje sa početnim stanjem": archive rows with proposals beside the
// opening-balance invoices they might be. The database is mocked; invented
// numbers, PIBs and names only.

const A1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const A2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const O1 = 'bbbbbbbb-0000-4000-8000-000000000001'
const O2 = 'bbbbbbbb-0000-4000-8000-000000000002'
const O3 = 'bbbbbbbb-0000-4000-8000-000000000003'

const mockState = {
  proposals: [] as any[],
  invoices: [] as any[],
  rpcCalls: [] as { fn: string; args: any }[],
  rpcError: null as any,
  fromCalls: [] as { table: string; calls: [string, any[]][] }[],
  onDecide: null as null | ((args: any) => void),
}

jest.mock('../supabase', () => ({
  supabase: {
    from: (table: string) => {
      const rec = { table, calls: [] as [string, any[]][] }
      mockState.fromCalls.push(rec)
      const q: any = {}
      for (const m of ['select', 'eq', 'neq', 'in', 'order']) q[m] = (...a: any[]) => { rec.calls.push([m, a]); return q }
      q.then = (ok: any, bad: any) => Promise.resolve({
        data: table === 'sef_archive' ? mockState.proposals : mockState.invoices, error: null,
      }).then(ok, bad)
      return q
    },
    rpc: async (fn: string, args?: any) => {
      mockState.rpcCalls.push({ fn, args })
      if (mockState.rpcError) return { data: null, error: mockState.rpcError }
      mockState.onDecide?.(args)
      return { data: null, error: null }
    },
  },
}))

const proposalA1 = {
  id: A1, direction: 'purchase', sef_invoice_id: 91001, document_number: 'PR-15/2026', document_type: 'Invoice',
  partner_name: 'Primer Dobavljač doo', partner_vat_number: '100000002', issue_date: '2026-09-14',
  amount: 12000, currency: 'RSD', sef_status: 'Approved', proposal_invoice_ids: [O1, O2],
}
const proposalA2 = {
  id: A2, direction: 'sales', sef_invoice_id: 92002, document_number: null, document_type: 'CreditNote',
  partner_name: 'Primer Kupac doo', partner_vat_number: null, issue_date: '2026-10-02',
  amount: 500, currency: 'EUR', sef_status: 'Storno', proposal_invoice_ids: [O3],
}

beforeEach(() => {
  mockState.proposals = [proposalA1, proposalA2]
  mockState.invoices = [
    { id: O1, invoice_number: 'PR 15/2026', invoice_date: '2026-09-14', amount: 8000, currency: 'RSD', partners: { name: 'Primer Dobavljač doo' } },
    { id: O2, invoice_number: null, invoice_date: '2026-09-10', amount: 12000, currency: 'RSD', partners: { name: 'Primer Dobavljač (2) doo' } },
  ]
  mockState.rpcCalls = []
  mockState.rpcError = null
  mockState.fromCalls = []
  mockState.onDecide = null
})

describe('the list', () => {
  it('shows each SEF invoice beside its candidate opening invoices', async () => {
    render(<OpeningProposals />)
    expect(await screen.findByText('Povezivanje sa početnim stanjem (2)')).toBeInTheDocument()
    expect(screen.getByText('Za ove fakture sa SEF-a postoji faktura iz početnog stanja koja liči, ali ne dovoljno da bi se povezale same. „Poveži“: faktura sa SEF-a postaje dokument te fakture, a njen PDF se zatim preuzima sa SEF-a; ulazna faktura koja je na SEF-u još nova preskače se, da je SEF ne označi kao viđenu. „Nije ista“: predlog se uklanja i više se ne nudi.')).toBeInTheDocument()

    const a1 = screen.getByTestId(`proposal-${A1}`)
    expect(a1.textContent).toContain('Faktura sa SEF-a · ulazna')
    expect(a1.textContent).toContain('PR-15/2026 · 14.09.2026')
    expect(a1.textContent).toContain('Primer Dobavljač doo · PIB 100000002')
    expect(a1.textContent).toMatch(/12\.000,00 RSD/)
    expect(a1.textContent).toContain('Odobrena')

    const o1 = within(a1).getByTestId(`candidate-${O1}`)
    expect(o1.textContent).toContain('Faktura iz početnog stanja')
    expect(o1.textContent).toContain('PR 15/2026 · 14.09.2026')
    expect(o1.textContent).toMatch(/8\.000,00 RSD/)
    const o2 = within(a1).getByTestId(`candidate-${O2}`)
    expect(o2.textContent).toContain('bez broja · 10.09.2026')
    expect(o2.textContent).toContain('Primer Dobavljač (2) doo')
    expect(within(o2).getByText('Poveži')).toBeInTheDocument()
    expect(within(o2).getByText('Nije ista')).toBeInTheDocument()

    const a2 = screen.getByTestId(`proposal-${A2}`)
    expect(a2.textContent).toContain('Faktura sa SEF-a · izlazna')
    expect(a2.textContent).toContain('bez broja · 02.10.2026')
    expect(a2.textContent).toContain('Stornirana')
  })

  it('reads only archive rows with proposals, and their invoices by id', async () => {
    render(<OpeningProposals />)
    await screen.findByTestId(`proposal-${A1}`)
    const archive = mockState.fromCalls.find(c => c.table === 'sef_archive')!
    expect(archive.calls).toContainEqual(['neq', ['proposal_invoice_ids', '{}']])
    const inv = mockState.fromCalls.find(c => c.table === 'invoices')!
    expect(inv.calls).toContainEqual(['in', ['id', [O1, O2, O3]]])
  })

  it('a candidate the caller cannot see offers no link, only the rejection', async () => {
    render(<OpeningProposals />)
    const o3 = await screen.findByTestId(`candidate-${O3}`)
    expect(o3.textContent).toContain('Faktura iz početnog stanja nije dostupna: obrisana je ili nemate pristup.')
    expect(within(o3).queryByText('Poveži')).not.toBeInTheDocument()
    expect(within(o3).getByText('Nije ista')).toBeInTheDocument()
  })

  it('says when there is nothing to confirm', async () => {
    mockState.proposals = []
    render(<OpeningProposals />)
    expect(await screen.findByText('Nema predloga za potvrdu.')).toBeInTheDocument()
    expect(mockState.fromCalls.map(c => c.table)).toEqual(['sef_archive'])
  })
})

describe('deciding', () => {
  it('"Poveži" calls decide with accept = true, says so, and reloads', async () => {
    mockState.onDecide = () => { mockState.proposals = [proposalA2] }
    render(<OpeningProposals />)
    const o2 = await screen.findByTestId(`candidate-${O2}`)
    fireEvent.click(within(o2).getByText('Poveži'))
    expect(await screen.findByText('Povezano: faktura PR-15/2026 sa SEF-a je sada dokument fakture iz početnog stanja.')).toBeInTheDocument()
    expect(mockState.rpcCalls).toEqual([{ fn: 'sef_archive_decide', args: { p_archive_id: A1, p_invoice_id: O2, p_accept: true } }])
    expect(await screen.findByText('Povezivanje sa početnim stanjem (1)')).toBeInTheDocument()
    expect(screen.queryByTestId(`proposal-${A1}`)).not.toBeInTheDocument()
  })

  it('a link tells the panel (onLinked); a rejection and a refusal do not', async () => {
    const onLinked = jest.fn()
    render(<OpeningProposals onLinked={onLinked} />)
    const o1 = await screen.findByTestId(`candidate-${O1}`)
    fireEvent.click(within(o1).getByText('Nije ista'))
    await screen.findByText('Predlog je uklonjen.')
    expect(onLinked).not.toHaveBeenCalled()
    mockState.rpcError = { code: 'SEFAR', message: 'Ništa nije promenjeno.' }
    fireEvent.click(within(screen.getByTestId(`candidate-${O2}`)).getByText('Poveži'))
    await screen.findByText('Ništa nije promenjeno.')
    expect(onLinked).not.toHaveBeenCalled()
    mockState.rpcError = null
    fireEvent.click(within(screen.getByTestId(`candidate-${O2}`)).getByText('Poveži'))
    await screen.findByText(/^Povezano: faktura PR-15\/2026/)
    expect(onLinked).toHaveBeenCalledTimes(1)
  })

  it('"Nije ista" calls decide with accept = false and says the proposal is gone', async () => {
    mockState.onDecide = () => { mockState.proposals = [{ ...proposalA1, proposal_invoice_ids: [O2] }, proposalA2] }
    render(<OpeningProposals />)
    const o1 = await screen.findByTestId(`candidate-${O1}`)
    fireEvent.click(within(o1).getByText('Nije ista'))
    expect(await screen.findByText('Predlog je uklonjen.')).toBeInTheDocument()
    expect(mockState.rpcCalls).toEqual([{ fn: 'sef_archive_decide', args: { p_archive_id: A1, p_invoice_id: O1, p_accept: false } }])
    expect(screen.queryByTestId(`candidate-${O1}`)).not.toBeInTheDocument()
    expect(screen.getByTestId(`candidate-${O2}`)).toBeInTheDocument()
  })

  it('a link with no SEF number says it without one', async () => {
    mockState.invoices.push({ id: O3, invoice_number: 'KO-1', invoice_date: '2026-10-02', amount: -500, currency: 'EUR', partners: { name: 'Primer Kupac doo' } })
    render(<OpeningProposals />)
    const o3 = await screen.findByTestId(`candidate-${O3}`)
    expect(o3.textContent).toMatch(/-500,00 EUR/)
    fireEvent.click(within(o3).getByText('Poveži'))
    expect(await screen.findByText('Povezano: faktura sa SEF-a je sada dokument fakture iz početnog stanja.')).toBeInTheDocument()
  })

  it("shows the database's refusal as it is and keeps the proposal", async () => {
    mockState.rpcError = { code: 'SEFAR', message: 'Ta faktura više ne odgovara ovoj fakturi sa SEF-a: izmenjena je, obrisana ili je već povezana. Ništa nije promenjeno.' }
    render(<OpeningProposals />)
    const o1 = await screen.findByTestId(`candidate-${O1}`)
    fireEvent.click(within(o1).getByText('Poveži'))
    expect(await screen.findByText('Ta faktura više ne odgovara ovoj fakturi sa SEF-a: izmenjena je, obrisana ili je već povezana. Ništa nije promenjeno.')).toBeInTheDocument()
    expect(screen.getByTestId(`candidate-${O1}`)).toBeInTheDocument()
  })
})

describe('reading fails', () => {
  it('says so', async () => {
    mockState.proposals = null as any
    // A read error from the archive.
    const { supabase } = jest.requireMock('../supabase')
    const from = supabase.from
    supabase.from = (table: string) => {
      const q: any = {}
      for (const m of ['select', 'eq', 'neq', 'in', 'order']) q[m] = () => q
      q.then = (ok: any, bad: any) => Promise.resolve({ data: null, error: { message: 'veza je prekinuta' } }).then(ok, bad)
      return q
    }
    render(<OpeningProposals />)
    expect(await screen.findByText('Predlozi nisu mogli da se učitaju: veza je prekinuta')).toBeInTheDocument()
    supabase.from = from
  })
})
