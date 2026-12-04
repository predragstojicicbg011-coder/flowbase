import React from 'react'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { CreditDialog } from './Credits'
import { refuseMovement } from '../services/creditMovements'

// Ported from Mintflow (de8300f, 7f0eebd, a118ce2, 22b50e1), in Serbian.
// Invented lines, banks and figures.
//
// Records what the dialog asks the database to write. What matters about the
// day count is that the choice reaches the row; what matters about the
// principal is what does NOT reach it.
jest.mock('../supabase', () => {
  const calls: any[] = []
  /** Tables whose write is refused, with the database's words; `credits_delete` for the undo. */
  const failures: Record<string, string> = {}
  /** What a READ of a table answers; absent answers nothing. */
  const reads: Record<string, any[]> = {}
  const make = (table: string) => {
    const rec: any = { table, eq: [] as any[] }
    const chain: any = {
      insert: (p: any) => { rec.op = 'insert'; rec.payload = p; calls.push(rec); return chain },
      update: (p: any) => { rec.op = 'update'; rec.payload = p; calls.push(rec); return chain },
      delete: () => { rec.op = 'delete'; calls.push(rec); return chain },
      select: () => chain,
      order: () => chain,
      eq: (c: string, v: any) => { rec.eq.push([c, v]); return chain },
      single: () => Promise.resolve(failures[table] && table === 'credits' && rec.op === 'insert'
        ? { data: null, error: { message: failures[table] } }
        : { data: { id: 'new-credit' }, error: null }),
      then: (f: any) => {
        // The one company the book is kept for, as the companies hook reads it.
        if (table === 'companies') {
          return Promise.resolve({ data: [{ id: 'comp-1', name: 'Primer doo' }], error: null }).then(f)
        }
        // A read fails only when told to by `<table>_read`; a write by `<table>`.
        const why = !rec.op ? failures[`${table}_read`]
          : table === 'credits' && rec.op === 'delete' ? failures.credits_delete : failures[table]
        if (!why && !rec.op && reads[table]) return Promise.resolve({ data: reads[table], error: null }).then(f)
        return Promise.resolve(why ? { data: null, error: { message: why } } : { data: null, error: null }).then(f)
      },
    }
    return chain
  }
  return { supabase: { from: make }, __calls: calls, __failures: failures, __reads: reads }
})

const written = () => (jest.requireMock('../supabase') as any).__calls as any[]
const failures = () => (jest.requireMock('../supabase') as any).__failures as Record<string, string>
const reads = () => (jest.requireMock('../supabase') as any).__reads as Record<string, any[]>
beforeEach(() => {
  written().length = 0
  for (const k of Object.keys(failures())) delete failures()[k]
  for (const k of Object.keys(reads())) delete reads()[k]
})

/** 'YYYY-MM-DD' as the screen prints it: `fmtDate`, with the trailing dot. */
const sr = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}.`

const credit = (over: Record<string, any> = {}) => ({
  id: 'c1', company_id: 'comp-1', name: 'Revolving Primer', bank: 'Banka Primer',
  principal_amount: 70000, currency: 'EUR', interest_rate: null, rate_type: 'variable',
  rate_description: '3M EURIBOR + 2,95%', disbursement_date: '2025-09-01',
  first_payment_date: null, last_payment_date: '2027-09-01',
  monthly_annuity: null, total_installments: null, status: 'active', notes: null,
  kind: 'revolving', maturity_date: '2027-09-01', rate_margin: 2.95,
  reference_rate_name: '3M EURIBOR', day_count: 365, ...over,
}) as any

const annuity = (over: Record<string, any> = {}) => credit({
  kind: 'annuity', interest_rate: 5.5, rate_type: 'fixed', rate_description: '5,5% fiksno',
  monthly_annuity: 4500, total_installments: 24, maturity_date: null, rate_margin: null,
  reference_rate_name: null, day_count: 365, principal_amount: 100000, ...over,
})

const edit = (c: any, hasMovements = false) => render(
  <CreditDialog credit={c} hasMovements={hasMovements} onClose={() => {}} onSaved={() => {}} />)
/** A new credit, once the company it is filed under has been read. */
const fresh = async () => {
  render(<CreditDialog onClose={() => {}} onSaved={() => {}} />)
  await act(async () => {})
}
const pickRevolving = () => fireEvent.click(screen.getByText('Revolving'))

/** The only select whose options are day counts. */
const divisor = () => screen.getAllByRole('combobox')
  .find(s => Array.from(s.querySelectorAll('option')).some(o => o.getAttribute('value') === '360')) as HTMLSelectElement

const principalBox = () => screen.getByPlaceholderText('100000') as HTMLInputElement

const save = async () => {
  fireEvent.click(screen.getByText(/^(Sačuvaj kredit|Sačuvaj izmene)$/))
  await waitFor(() => expect(written().length).toBeGreaterThan(0))
  return written().find(c => c.table === 'credits')!.payload
}

const fillNew = () => {
  fireEvent.change(screen.getByPlaceholderText(/Intesa 100k/), { target: { value: 'Linija Dva' } })
  fireEvent.change(screen.getByPlaceholderText(/Intesa Banka/), { target: { value: 'Banka Dva' } })
  fireEvent.change(principalBox(), { target: { value: '24000000' } })
  fireEvent.change(screen.getByPlaceholderText('2.95'), { target: { value: '3.4' } })
  const dates = Array.from(document.querySelectorAll('input[type="date"]'))
  fireEvent.change(dates[dates.length - 1], { target: { value: '2027-09-30' } })
}

describe('the bank\'s divisor on a revolving credit', () => {
  it('offers 365 and 360, and opens on what the credit holds', () => {
    edit(credit({ day_count: 360 }))
    expect(Array.from(divisor().querySelectorAll('option')).map(o => o.getAttribute('value')))
      .toEqual(['365', '360'])
    expect(divisor().value).toBe('360')
  })

  it('opens on 365 for a credit that holds 365', () => {
    edit(credit({ day_count: 365 }))
    expect(divisor().value).toBe('365')
  })

  it('opens on 365 for a row read before the column existed', () => {
    edit(credit({ day_count: undefined }))
    expect(divisor().value).toBe('365')
  })

  it('opens on 360 for a divisor that arrives as text', () => {
    edit(credit({ day_count: '360' }))
    expect(divisor().value).toBe('360')
  })

  it('writes the chosen divisor when the credit is saved', async () => {
    edit(credit({ day_count: 365 }))
    fireEvent.change(divisor(), { target: { value: '360' } })
    expect((await save()).day_count).toBe(360)
  })

  it('defaults a new credit to 365', async () => {
    await fresh()
    pickRevolving()
    expect(divisor().value).toBe('365')
    fillNew()
    expect((await save()).day_count).toBe(365)
  })

  it('writes 360 on a new credit when 360 is chosen', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.change(divisor(), { target: { value: '360' } })
    expect((await save()).day_count).toBe(360)
  })

  it('says it is the bank\'s divisor and where to find it, not a preference', async () => {
    await fresh()
    pickRevolving()
    expect(screen.getByText('Broj dana u godini (delilac banke)')).toBeTruthy()
    expect(screen.getByText(/Uzmite ga iz ugovora o kreditu/)).toBeTruthy()
  })

  it('is not offered on an annuity, and an annuity save does not write it', async () => {
    edit(annuity())
    expect(screen.queryByText('Broj dana u godini (delilac banke)')).toBeNull()
    expect('day_count' in (await save())).toBe(false)
  })
})

describe('the principal of a revolving credit that has movements', () => {
  it('locks the principal field', () => {
    edit(credit(), true)
    expect(principalBox().readOnly).toBe(true)
    expect(principalBox().value).toBe('70000')
  })

  it('says why it is locked, and where the figure comes from', () => {
    edit(credit(), true)
    expect(screen.getByText('Preostala glavnica (neto kretanja)')).toBeTruthy()
    expect(screen.getByText(/neto iznos kretanja na liniji/)).toBeTruthy()
    expect(screen.getByText(/proknjiži iz izvoda/)).toBeTruthy()
  })

  it('leaves the principal out of what is saved, so a stale figure cannot overwrite the ledger', async () => {
    // The box holds what the page read. A movement recorded since would be
    // overwritten by it if it were written back; and a repaid line mirrors 0,
    // which would read as "no principal entered".
    edit(credit({ name: 'Revolving Primer — ispravka' }), true)
    const payload = await save()
    expect('principal_amount' in payload).toBe(false)
    expect(payload.name).toBe('Revolving Primer — ispravka')
  })

  it('saves a line repaid to zero without asking for a principal', async () => {
    edit(credit({ principal_amount: 0 }), true)
    expect(screen.queryByText(/Unesite naziv/)).toBeNull()
    expect('principal_amount' in (await save())).toBe(false)
  })

  it('leaves the principal editable on a NEW revolving credit', async () => {
    await fresh()
    pickRevolving()
    expect(principalBox().readOnly).toBe(false)
    fillNew()
    expect((await save()).principal_amount).toBe(24000000)
  })

  it('leaves a NEW revolving credit editable even if told there are movements', () => {
    // A credit that does not exist yet has none; the box is the opening draw.
    render(<CreditDialog hasMovements onClose={() => {}} onSaved={() => {}} />)
    pickRevolving()
    expect(principalBox().readOnly).toBe(false)
  })

  it('calls the figure the opening draw on a new revolving credit', async () => {
    await fresh()
    pickRevolving()
    expect(screen.getByText('Početno povlačenje *')).toBeTruthy()
  })

  it('leaves the principal editable on a revolving credit that has no movements', async () => {
    edit(credit(), false)
    expect(principalBox().readOnly).toBe(false)
    fireEvent.change(principalBox(), { target: { value: '65000' } })
    expect((await save()).principal_amount).toBe(65000)
  })

  it('leaves the principal editable on an annuity credit, whatever it holds', async () => {
    // `hasMovements` is the page's word for "the ledger owns this figure",
    // and an annuity has no ledger. Even told yes, the box stays open.
    edit(annuity(), true)
    expect(principalBox().readOnly).toBe(false)
    fireEvent.change(principalBox(), { target: { value: '90000' } })
    expect((await save()).principal_amount).toBe(90000)
  })

  it('does not explain a lock that is not there', () => {
    edit(annuity(), true)
    expect(screen.queryByText(/neto iznos kretanja na liniji/)).toBeNull()
  })
})

describe('a new revolving credit is born with its opening draw', () => {
  const movementWritten = () => written().find(c => c.table === 'credit_movements')
  /** Whatever the dialog has written once it has had time to finish. */
  const settle = () => new Promise(r => setTimeout(r, 40))

  const saveNew = async () => {
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    await waitFor(() => expect(movementWritten()).toBeTruthy())
  }

  it('writes a draw for the principal, dated the day it was drawn', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: '2026-09-30' } })
    await saveNew()
    expect(movementWritten()!.op).toBe('insert')
    expect(movementWritten()!.payload).toEqual({
      credit_id: 'new-credit', moved_on: '2026-09-30', kind: 'draw', amount: 24000000,
    })
  })

  it('files the credit under the company, active', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    await saveNew()
    const made = written().find(c => c.table === 'credits' && c.op === 'insert')!.payload
    expect(made.company_id).toBe('comp-1')
    expect(made.status).toBe('active')
    expect(movementWritten()!.payload.credit_id).toBe('new-credit')
  })

  it('dates the draw today when no day was entered', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    const dates = Array.from(document.querySelectorAll('input[type="date"]'))
    fireEvent.change(dates[0], { target: { value: '' } })
    fireEvent.change(dates[dates.length - 1], { target: { value: '2027-09-30' } })
    await saveNew()
    expect(movementWritten()!.payload.moved_on).toBe(new Date().toISOString().slice(0, 10))
  })

  it('writes no draw for an annuity credit', async () => {
    await fresh()
    fireEvent.change(screen.getByPlaceholderText(/Intesa 100k/), { target: { value: 'Anuitet Primer' } })
    fireEvent.change(screen.getByPlaceholderText(/Intesa Banka/), { target: { value: 'Banka Primer' } })
    fireEvent.change(principalBox(), { target: { value: '100000' } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    await waitFor(() => expect(written().some(c => c.table === 'credits')).toBe(true))
    await settle()
    expect(movementWritten()).toBeUndefined()
  })

  it('writes none when correcting a line that already has movements', async () => {
    edit(credit(), true)
    fireEvent.change(screen.getByPlaceholderText(/Intesa 100k/), { target: { value: 'Revolving Novo Ime' } })
    await save()
    await settle()
    expect(movementWritten()).toBeUndefined()
  })

  it('writes none for a principal of nothing, which has no draw to record', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.change(principalBox(), { target: { value: '0' } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    await waitFor(() => expect(written().some(c => c.table === 'credits')).toBe(true))
    await settle()
    expect(movementWritten()).toBeUndefined()
  })

  it('lets the first repayment against it through, where an unseeded line refused it', async () => {
    // The fault this exists for: with no opening movement the ledger says the
    // line owes nothing, and the first repayment is refused as larger than 0,00.
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.change(document.querySelector('input[type="date"]')!, { target: { value: '2026-09-30' } })
    await saveNew()
    const draw = movementWritten()!.payload
    const bounds = { drawnOn: draw.moved_on, maturity: '2027-09-30', today: '2026-11-05' }
    const repay = { moved_on: '2026-11-03', kind: 'repay' as const, amount: 5000000 }
    expect(refuseMovement(repay, [draw], bounds)).toBeNull()
    expect(refuseMovement(repay, [], bounds)).toMatch(/veći je od 0,00, koliko linija duguje/)
  })

  it('takes the credit back out when its draw cannot be written, and says nothing was drawn', async () => {
    failures().credit_movements = 'permission denied for table credit_movements'
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    expect(await screen.findByText(/Upisivanje početnog povlačenja nije uspelo: permission denied/)).toBeTruthy()
    expect(screen.getByText(/Kredit nije dodat; ništa nije povučeno\./)).toBeTruthy()
    // The rollback is a DELETE on the credit book. It must be narrowed to the
    // one credit it made, or it is `DELETE FROM credits` — and it runs on every
    // save until the migration is applied, because that is when the draw fails.
    const removal = written().filter(c => c.table === 'credits' && c.op === 'delete')
    expect(removal).toHaveLength(1)
    expect(removal[0].eq).toEqual([['id', 'new-credit']])
  })

  it('says so when the credit could not be taken back out either', async () => {
    failures().credit_movements = 'boom'
    failures().credits_delete = 'nope'
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    // Two sentences, each ended; and it points at a person, because there is no
    // control anywhere in the application that deletes a credit.
    expect(await screen.findByText(
      'Upisivanje početnog povlačenja nije uspelo: boom. Kredit JE dodat bez početnog povlačenja, '
      + 'a ni njegovo uklanjanje nije uspelo (Uklanjanje kredita nije uspelo: nope). '
      + 'Zamolite onoga ko održava sistem da ukloni „Linija Dva“, pa ga dodajte ponovo.')).toBeTruthy()
  })

  it('writes no draw, and says so, when the credit itself was refused', async () => {
    failures().credits = 'duplicate key value violates unique constraint'
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    expect(await screen.findByText(/Dodavanje kredita nije uspelo: duplicate key/)).toBeTruthy()
    await settle()
    expect(movementWritten()).toBeUndefined()
  })

  it('does not close the dialog or report success when the draw failed', async () => {
    failures().credit_movements = 'boom'
    const onSaved = jest.fn()
    render(<CreditDialog onClose={() => {}} onSaved={onSaved} />)
    await act(async () => {})
    pickRevolving()
    fillNew()
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    await screen.findByText(/Upisivanje početnog povlačenja nije uspelo/)
    expect(onSaved).not.toHaveBeenCalled()
  })
})

// ── A line that owes a principal and has no movement (final review I2) ─────
//
// Ruling R14: every door refuses a movement on such a line and sends the
// owner to Krediti to save it, and saving it writes the opening draw.
describe('a line saved with a principal and no movement gets its opening draw', () => {
  const movementWritten = () => written().find(c => c.table === 'credit_movements' && c.op === 'insert')
  const settle = () => new Promise(r => setTimeout(r, 40))
  const saveEdit = async () => {
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    await waitFor(() => expect(written().some(c => c.table === 'credits')).toBe(true))
    await settle()
  }

  it('writes the draw for the principal, dated the day the line was drawn, after the credit', async () => {
    edit(credit(), false)
    await saveEdit()
    expect(movementWritten()!.payload).toEqual({
      credit_id: 'c1', moved_on: '2025-09-01', kind: 'draw', amount: 70000,
    })
    const order = written().map(c => `${c.table}.${c.op}`)
    expect(order.indexOf('credits.update')).toBeLessThan(order.indexOf('credit_movements.insert'))
  })

  it('writes the figure typed, when the principal was corrected in the same save', async () => {
    edit(credit(), false)
    fireEvent.change(principalBox(), { target: { value: '65000' } })
    await saveEdit()
    expect(movementWritten()!.payload.amount).toBe(65000)
  })

  it('dates it the day the row was written when the line has no drawing date', async () => {
    edit(credit({ disbursement_date: null, created_at: '2025-10-02T08:15:00+00:00' }), false)
    await saveEdit()
    expect(movementWritten()!.payload.moved_on).toBe('2025-10-02')
  })

  it('puts an annuity switched to a revolving line through the same rule', async () => {
    edit(annuity({ principal_amount: 100000 }), false)
    pickRevolving()
    const dates = Array.from(document.querySelectorAll('input[type="date"]'))
    fireEvent.change(dates[dates.length - 1], { target: { value: '2027-09-30' } })
    await saveEdit()
    expect(written().find(c => c.table === 'credits')!.payload.kind).toBe('revolving')
    expect(movementWritten()!.payload).toEqual({
      credit_id: 'c1', moved_on: '2025-09-01', kind: 'draw', amount: 100000,
    })
  })

  it('writes none at a principal of nothing', async () => {
    edit(credit({ principal_amount: 0 }), false)
    await saveEdit()
    expect(movementWritten()).toBeUndefined()
  })

  it('saves nothing when the ledger cannot be read', async () => {
    failures().credit_movements_read = 'veza je prekinuta'
    edit(credit(), false)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(
      'Kretanja linije nisu mogla da se pročitaju: veza je prekinuta. Ništa nije sačuvano.')).toBeTruthy()
    await settle()
    expect(written()).toEqual([])
  })

  it('writes none, and saves nothing, when the ledger has gained a movement since the page read it', async () => {
    reads().credit_movements = [{ id: 'mv-1' }]
    edit(credit(), false)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(/Linija u međuvremenu ima upisana kretanja/)).toBeTruthy()
    await settle()
    expect(written()).toEqual([])
  })

  it('says the credit is saved and the draw is not, and does not report success', async () => {
    failures().credit_movements = 'permission denied for table credit_movements'
    const onSaved = jest.fn()
    render(<CreditDialog credit={credit()} hasMovements={false} onClose={() => {}} onSaved={onSaved} />)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(
      'Upisivanje početnog povlačenja nije uspelo: permission denied for table credit_movements. '
      + 'Kredit je sačuvan, ali bez početnog povlačenja od 70.000,00 EUR, pa linija i dalje ne prima '
      + 'ni povlačenje ni povraćaj. Pritisnite „Sačuvaj izmene“ ponovo.')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('refuses a draw over the line’s limit before anything is written', async () => {
    edit(credit({ credit_limit: 50000 }), false)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(/Povlačenje od 70\.000,00 EUR dovelo bi liniju Revolving Primer na 70\.000,00 EUR/)).toBeTruthy()
    await settle()
    expect(written()).toEqual([])
  })

  it('tells the owner, under the box, that saving writes the draw', () => {
    edit(credit(), false)
    expect(screen.getByText('Početno povlačenje *')).toBeTruthy()
    expect(screen.getByText(/Čuvanjem se ovaj iznos upisuje kao početno/)).toBeTruthy()
  })
})

// ── The kind of a line with movements (final review m3) ──────────────────
describe('the kind of a revolving line that has movements', () => {
  const kindButton = (label: string) => screen.getByText(label).closest('button') as HTMLButtonElement

  it('is locked, and says why', () => {
    edit(credit(), true)
    expect(kindButton('Anuitetni').disabled).toBe(true)
    expect(screen.getByText(/Vrsta je zaključana jer linija ima upisana kretanja/)).toBeTruthy()
  })

  it('stays open on a line with no movement and no schedule', () => {
    edit(credit(), false)
    expect(kindButton('Anuitetni').disabled).toBe(false)
  })
})

describe('saving before the migration is applied', () => {
  it('says what to do when the database does not know the day-count column', async () => {
    failures().credits = "Could not find the 'day_count' column of 'credits' in the schema cache"
    edit(credit(), false)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(/u bazi još nije primenjena poslednja migracija\. Primenite je i sačuvajte ponovo\./)).toBeTruthy()
  })

  it('says the same when it does not know the limit column', async () => {
    failures().credits = "Could not find the 'credit_limit' column of 'credits' in the schema cache"
    edit(credit(), false)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(/poslednja migracija/)).toBeTruthy()
  })

  it('adds nothing to an unrelated refusal', async () => {
    failures().credits = 'permission denied for table credits'
    edit(credit(), false)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(/permission denied for table credits/)).toBeTruthy()
    expect(screen.queryByText(/migracij/)).toBeNull()
  })

  it('adds nothing to a refused limit, which is a value and not a missing column', async () => {
    failures().credits = 'new row for relation "credits" violates check constraint "credits_credit_limit_check"'
    edit(credit(), false)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(/credits_credit_limit_check/)).toBeTruthy()
    expect(screen.queryByText(/migracij/)).toBeNull()
  })
})

describe('a revolving line is entered once it has been drawn', () => {
  const today = new Date().toISOString().slice(0, 10)
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  const dateBoxes = () => Array.from(document.querySelectorAll('input[type="date"]'))
  const settle = () => new Promise(r => setTimeout(r, 40))

  it('refuses a future disbursement date on a new line, and writes nothing', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.change(dateBoxes()[0], { target: { value: tomorrow } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    expect(await screen.findByText(new RegExp(`${sr(tomorrow).replace(/\./g, '\\.')} je posle današnjeg dana`))).toBeTruthy()
    await settle()
    expect(written()).toEqual([])
  })

  it('says why: the money has not moved yet', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.change(dateBoxes()[0], { target: { value: tomorrow } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    expect(await screen.findByText(/novac još nije prešao/)).toBeTruthy()
  })

  it('refuses it when an existing line is corrected too', async () => {
    edit(credit({ disbursement_date: tomorrow }), false)
    fireEvent.click(screen.getByText('Sačuvaj izmene'))
    expect(await screen.findByText(/je posle današnjeg dana/)).toBeTruthy()
    await settle()
    expect(written()).toEqual([])
  })

  it('accepts a disbursement dated today', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    fireEvent.change(dateBoxes()[0], { target: { value: today } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    await waitFor(() => expect(written().some(c => c.table === 'credit_movements')).toBe(true))
    expect(written().find(c => c.table === 'credit_movements')!.payload.moved_on).toBe(today)
  })

  it('leaves an annuity alone, whose schedule comes from the bank', async () => {
    await fresh()
    fireEvent.change(screen.getByPlaceholderText(/Intesa 100k/), { target: { value: 'Anuitet Primer' } })
    fireEvent.change(screen.getByPlaceholderText(/Intesa Banka/), { target: { value: 'Banka Primer' } })
    fireEvent.change(principalBox(), { target: { value: '100000' } })
    fireEvent.change(dateBoxes()[0], { target: { value: tomorrow } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    await waitFor(() => expect(written().some(c => c.table === 'credits')).toBe(true))
  })

  it('refuses an opening draw dated after the maturity, before the credit is made', async () => {
    await fresh()
    pickRevolving()
    fillNew()
    const boxes = dateBoxes()
    fireEvent.change(boxes[0], { target: { value: today } })
    fireEvent.change(boxes[boxes.length - 1], { target: { value: '2020-01-01' } })
    fireEvent.click(screen.getByText('Sačuvaj kredit'))
    expect(await screen.findByText(/je posle dospeća linije \(01\.01\.2020\)/)).toBeTruthy()
    await settle()
    expect(written()).toEqual([])
  })
})
