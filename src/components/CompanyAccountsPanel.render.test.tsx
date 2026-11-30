import React from 'react'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import CompanyAccountsPanel from './CompanyAccountsPanel'

// ── The company's accounts in Settings: the bank link and the opening balance ──
//
// Each account is linked to a bank of the statement import and carries its
// opening balance at the end of the day before the books start. The
// administrator enters it (through set_account_opening_balance, asked first,
// since it moves every balance of the account); everybody else sees it.
// Every bank, account, figure and address here is invented.

const mockState = {
  tables: {} as Record<string, any[]>,
  counts: {} as Record<string, number>,
  reads: [] as string[],
  writes: [] as { table: string; op: string; payload?: any }[],
  deleteError: null as any,
  rpc: jest.fn(),
}

jest.mock('../supabase', () => {
  const builder = (table: string): any => {
    let op = 'select'
    let payload: any
    const b: any = {}
    for (const m of ['select', 'eq', 'neq', 'in', 'is', 'order', 'limit']) b[m] = () => b
    b.insert = (p: any) => { op = 'insert'; payload = p; mockState.writes.push({ table, op, payload: p }); return b }
    b.update = (p: any) => { op = 'update'; payload = p; mockState.writes.push({ table, op, payload: p }); return b }
    b.delete = () => { op = 'delete'; mockState.writes.push({ table, op }); return b }
    b.then = (ok: any, bad: any) => {
      const result = op === 'delete'
        ? { data: null, error: mockState.deleteError }
        : op === 'select'
          ? { data: mockState.tables[table] || [], error: null, count: mockState.counts[table] ?? 0 }
          : { data: null, error: null }
      return Promise.resolve(result).then(ok, bad)
    }
    void payload
    return b
  }
  return {
    supabase: {
      from: (t: string) => { mockState.reads.push(t); return builder(t) },
      rpc: (...args: any[]) => mockState.rpc(...args),
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  }
})

const A1 = {
  id: 'a1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer', account_number: '105-0000000000001-11',
  currency: 'RSD', is_primary: true, swift: null, iban: null, opening_balance: 125000.5, opening_balance_set: true,
}
const A2 = {
  id: 'a2', company_id: 'co', bank_id: null, bank_name: 'Druga Banka Primer', account_number: '105-0000000000002-22',
  currency: 'RSD', is_primary: false, swift: null, iban: null, opening_balance: 0, opening_balance_set: false,
}

let confirmSpy: jest.SpyInstance
let alertSpy: jest.SpyInstance

beforeEach(() => {
  mockState.reads.length = 0
  mockState.writes.length = 0
  mockState.deleteError = null
  mockState.counts = {}
  mockState.tables = {
    company_bank_accounts: [A1, A2],
    banks: [{ id: 'b1', name: 'Banka Primer RSD' }, { id: 'b2', name: 'Druga Banka Primer' }],
    company_account_opening_changes: [{
      company_account_id: 'a1', changed_by_email: 'admin@primer.rs', changed_at: '2026-11-30T09:15:00Z',
      old_set: false, old_amount: 0, new_set: true, new_amount: 125000.5,
    }],
    statement_lines: [],
  }
  mockState.rpc = jest.fn(async (fn: string) => {
    if (fn === 'books_start') return { data: '2026-11-01', error: null }
    return { data: null, error: null }
  })
  confirmSpy = jest.spyOn(window, 'confirm').mockImplementation(() => true)
  alertSpy = jest.spyOn(window, 'alert').mockImplementation(() => {})
})

afterEach(() => {
  confirmSpy.mockRestore()
  alertSpy.mockRestore()
})

const row = (accountNumber: string) => within(screen.getByRole('group', { name: accountNumber }))

const showPanel = async (canEdit = true) => {
  render(<CompanyAccountsPanel companyId="co" canEdit={canEdit} />)
  await screen.findByText('Početno stanje na kraju 31.10.2026: 125.000,50 RSD')
}

describe('the company accounts panel', () => {
  it('shows each account with its bank link and its opening balance', async () => {
    await showPanel()
    expect(screen.getByText('Početno stanje na kraju 31.10.2026: nije uneto')).toBeInTheDocument()
    expect(row('105-0000000000002-22').getByText('Nije povezan sa bankom iz uvoza — izvodi ne mogu da se vežu za ovaj račun.')).toBeInTheDocument()
    expect(row('105-0000000000001-11').queryByText(/Nije povezan sa bankom iz uvoza/)).not.toBeInTheDocument()
    expect((row('105-0000000000001-11').getByLabelText('Banka iz uvoza') as HTMLSelectElement).value).toBe('b1')
    expect((row('105-0000000000002-22').getByLabelText('Banka iz uvoza') as HTMLSelectElement).value).toBe('')
    expect(row('105-0000000000002-22').getByRole('option', { name: '— nije povezan —' })).toBeInTheDocument()
  })

  it('says the books start is missing instead of a date', async () => {
    mockState.rpc = jest.fn(async () => ({ data: null, error: null }))
    render(<CompanyAccountsPanel companyId="co" canEdit />)
    expect(await screen.findAllByText('Početno stanje: početak knjiga nije podešen (Podešavanja → SEF).')).toHaveLength(2)
  })

  it('lets the administrator enter an opening balance, asking first', async () => {
    await showPanel()
    fireEvent.click(row('105-0000000000002-22').getByText('Unesi početno stanje'))
    fireEvent.change(row('105-0000000000002-22').getByLabelText('Početno stanje'), { target: { value: '250.000,00' } })
    fireEvent.click(row('105-0000000000002-22').getByText('Sačuvaj'))
    await waitFor(() => expect(mockState.rpc).toHaveBeenCalledWith('set_account_opening_balance', { p_account_id: 'a2', p_amount: 250000 }))
    expect(confirmSpy).toHaveBeenCalledWith('Početno stanje pomera sva stanja računa 105-0000000000002-22. Promeniti sa nije uneto na 250.000,00?')
  })

  it('changes a set balance from the figure it has, and saves nothing when told no', async () => {
    confirmSpy.mockImplementation(() => false)
    await showPanel()
    fireEvent.click(row('105-0000000000001-11').getByText('Izmeni početno stanje'))
    const input = row('105-0000000000001-11').getByLabelText('Početno stanje') as HTMLInputElement
    expect(input.value).toBe('125.000,50')
    fireEvent.change(input, { target: { value: '-300' } })
    fireEvent.click(row('105-0000000000001-11').getByText('Sačuvaj'))
    expect(confirmSpy).toHaveBeenCalledWith('Početno stanje pomera sva stanja računa 105-0000000000001-11. Promeniti sa 125.000,50 na -300,00?')
    expect(mockState.rpc).not.toHaveBeenCalledWith('set_account_opening_balance', expect.anything())
  })

  it('clears a set balance, asking first', async () => {
    await showPanel()
    fireEvent.click(row('105-0000000000001-11').getByText('Izmeni početno stanje'))
    fireEvent.click(row('105-0000000000001-11').getByText('Obriši početno stanje'))
    await waitFor(() => expect(mockState.rpc).toHaveBeenCalledWith('set_account_opening_balance', { p_account_id: 'a1', p_amount: null }))
    expect(confirmSpy).toHaveBeenCalledWith('Obrisati početno stanje računa 105-0000000000001-11? Stanje tog računa se ne računa dok se ponovo ne unese.')
  })

  it('shows the refusal of the function', async () => {
    mockState.rpc = jest.fn(async (fn: string) => fn === 'books_start'
      ? { data: '2026-11-01', error: null }
      : { data: null, error: { message: 'Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.' } })
    await showPanel()
    fireEvent.click(row('105-0000000000002-22').getByText('Unesi početno stanje'))
    fireEvent.change(row('105-0000000000002-22').getByLabelText('Početno stanje'), { target: { value: '10' } })
    fireEvent.click(row('105-0000000000002-22').getByText('Sačuvaj'))
    expect(await row('105-0000000000002-22').findByText('Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.')).toBeInTheDocument()
  })

  it('refuses a figure it cannot read', async () => {
    await showPanel()
    fireEvent.click(row('105-0000000000002-22').getByText('Unesi početno stanje'))
    fireEvent.change(row('105-0000000000002-22').getByLabelText('Početno stanje'), { target: { value: 'abc' } })
    fireEvent.click(row('105-0000000000002-22').getByText('Sačuvaj'))
    expect(screen.getByText('Upišite iznos, npr. 125000,50 ili -300.')).toBeInTheDocument()
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(mockState.rpc).not.toHaveBeenCalledWith('set_account_opening_balance', expect.anything())
  })

  it('shows the last change to the administrator', async () => {
    await showPanel()
    expect(screen.getByText('Poslednja promena: admin@primer.rs, 30.11.2026 10:15 — nije uneto → 125.000,50')).toBeInTheDocument()
  })

  it('shows the owner the balances and no buttons', async () => {
    await showPanel(false)
    expect(screen.getByText('Početno stanje na kraju 31.10.2026: nije uneto')).toBeInTheDocument()
    expect(screen.getByText('Nije povezan sa bankom iz uvoza — izvodi ne mogu da se vežu za ovaj račun.')).toBeInTheDocument()
    expect(screen.queryByText('Unesi početno stanje')).not.toBeInTheDocument()
    expect(screen.queryByText('Izmeni početno stanje')).not.toBeInTheDocument()
    expect(row('105-0000000000001-11').getByLabelText('Banka iz uvoza')).toBeDisabled()
    expect(screen.queryByText(/Poslednja promena/)).not.toBeInTheDocument()
    expect(mockState.reads).not.toContain('company_account_opening_changes')
  })

  it('changes the bank link with an update of bank_id only', async () => {
    await showPanel()
    fireEvent.change(row('105-0000000000002-22').getByLabelText('Banka iz uvoza'), { target: { value: 'b1' } })
    await waitFor(() => expect(mockState.writes).toContainEqual({ table: 'company_bank_accounts', op: 'update', payload: { bank_id: 'b1' } }))
  })

  it('unlinks with a null bank_id', async () => {
    await showPanel()
    fireEvent.change(row('105-0000000000001-11').getByLabelText('Banka iz uvoza'), { target: { value: '' } })
    await waitFor(() => expect(mockState.writes).toContainEqual({ table: 'company_bank_accounts', op: 'update', payload: { bank_id: null } }))
  })

  it('refuses to delete an account with statement lines', async () => {
    mockState.counts.statement_lines = 3
    await showPanel()
    fireEvent.click(row('105-0000000000001-11').getByText('Obriši'))
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Račun 105-0000000000001-11 ima zapisane redove izvoda i ne može da se obriše.'))
    expect(mockState.writes.filter(w => w.op === 'delete')).toEqual([])
  })

  it('says the same when the foreign key refuses the delete', async () => {
    mockState.deleteError = { code: '23001', message: 'update or delete on table "company_bank_accounts" violates foreign key constraint' }
    await showPanel()
    fireEvent.click(row('105-0000000000001-11').getByText('Obriši'))
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Račun 105-0000000000001-11 ima zapisane redove izvoda i ne može da se obriše.'))
    expect(mockState.writes).toContainEqual({ table: 'company_bank_accounts', op: 'delete' })
  })

  it('deletes an account without lines, asking first', async () => {
    await showPanel()
    fireEvent.click(row('105-0000000000002-22').getByText('Obriši'))
    await waitFor(() => expect(mockState.writes).toContainEqual({ table: 'company_bank_accounts', op: 'delete' }))
    expect(confirmSpy).toHaveBeenCalledWith('Obrisati ovaj tekući račun?')
    expect(alertSpy).not.toHaveBeenCalled()
  })

  it('offers the bank link when adding an account', async () => {
    await showPanel()
    const form = within(screen.getByRole('group', { name: 'Dodaj tekući račun' }))
    fireEvent.change(form.getByLabelText('Naziv banke'), { target: { value: 'Druga Banka Primer' } })
    fireEvent.change(form.getByLabelText('Broj računa'), { target: { value: '105-0000000000003-33' } })
    fireEvent.change(form.getByLabelText('Banka iz uvoza'), { target: { value: 'b2' } })
    fireEvent.click(form.getByText('+ Dodaj račun'))
    await waitFor(() => expect(mockState.writes).toContainEqual({ table: 'company_bank_accounts', op: 'insert', payload: {
      company_id: 'co', bank_name: 'Druga Banka Primer', account_number: '105-0000000000003-33', currency: 'RSD',
      is_primary: false, swift: null, iban: null, bank_id: 'b2',
    } }))
  })
})
