import { loadPartnerCard } from './loadPartnerCard'

// An open indexed invoice on the partner card: FlowBase's port of Mintflow's
// loadPartnerCard.indexed.test.ts (plan 2026-12-12). The card keeps its
// booked figures, and lists beside them what each open indexed invoice is
// worth today. Rates through getRate, once per currency, never guessed.
// Every firm, number and figure is invented.

jest.mock('./currencyService', () => ({
  ...jest.requireActual('./currencyService'),
  getRate: jest.fn(),
}))

const getRate = () => (jest.requireMock('./currencyService') as { getRate: jest.Mock }).getRate

/** NBS, RSD per unit; a currency left out has no rate. */
const nbs = (rsd: Record<string, number>) =>
  getRate().mockImplementation(async (cur: string, date: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date, source: 'test', isFallback: false }
    if (!(cur in rsd)) throw new Error(`no ${cur}`)
    return { from: cur, to: 'RSD', rate: rsd[cur], rsdRate: rsd[cur], date, source: 'test', isFallback: false }
  })

function fakeClient(tables: Record<string, any[]>, selects: Record<string, string>) {
  return {
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => {
      const q: any = {}
      for (const m of ['eq', 'is', 'order', 'range', 'in', 'ilike', 'lt', 'maybeSingle']) q[m] = () => q
      q.select = (s: string) => { selects[table] = s; return q }
      q.then = (ok: any, bad: any) => Promise.resolve({ data: tables[table] || [], error: null }).then(ok, bad)
      return q
    },
  }
}

const doc = (over: Record<string, unknown>): Record<string, any> => ({
  invoice_date: '2027-01-02', type: 'expense', document_type: 'invoice', currency: 'RSD',
  adjusts_invoice_id: null, prior_period: false, advance_open: null, advance_deducted_rsd: 0, calculated_status: 'unpaid',
  paid_amount: 0, adjustments: 0, advance_used: 0, advance_deducted: 0, index_currency: null, index_amount: null, remaining_index: null,
  ...over,
})

const documents = [
  // Half paid: 500 EUR of 1.000 still owed, booked at 58.500.
  doc({ id: 'x1', invoice_number: 'IX-1', amount: 117000, amount_rsd: 117000, calculated_status: 'partial', paid_amount: 58500,
    index_currency: 'EUR', index_amount: 1000, remaining_index: 500 }),
  // Paid: nothing open.
  doc({ id: 'x2', invoice_number: 'IX-2', amount: 11700, amount_rsd: 11700, calculated_status: 'paid', paid_amount: 11700,
    index_currency: 'EUR', index_amount: 100, remaining_index: 0 }),
  // Plain.
  doc({ id: 'p1', invoice_number: 'F-1', amount: 5000, amount_rsd: 5000 }),
]

beforeEach(() => getRate().mockReset())

describe('otvorene fakture vezane za valutu na kartici partnera', () => {
  it('svaku otvorenu navodi sa knjiženim ostatkom i vrednošću danas', async () => {
    nbs({ EUR: 118.25 })
    const selects: Record<string, string> = {}
    const d = await loadPartnerCard(fakeClient({ v_invoice_status: documents }, selects), 'p', 'co', 'RSD', '2027-01-15')
    expect(selects.v_invoice_status).toContain('remaining_index')
    expect(d.indexed).toEqual([{
      invoice_id: 'x1', invoice_number: 'IX-1', currency: 'RSD', booked: 58500,
      index_currency: 'EUR', remaining_index: 500, today: 59125,
    }])
    expect(getRate()).toHaveBeenCalledTimes(1)
    expect(getRate()).toHaveBeenCalledWith('EUR', '2027-01-15')
    // The card's own figures are the booked ones.
    expect(d.documents.find(x => x.id === 'x1')?.amount_rsd).toBe(117000)
  })

  it('i na kartici u evrima', async () => {
    nbs({ EUR: 118.25 })
    const d = await loadPartnerCard(fakeClient({ v_invoice_status: documents.map(x => ({ ...x, amount_eur: 1, advance_deducted_eur: 0 })) }, {}), 'p', 'co', 'EUR', '2027-01-15')
    expect(d.indexed.map(i => [i.invoice_number, i.today])).toEqual([['IX-1', 59125]])
  })

  it('bez kursa zadržava knjiženi ostatak i nema vrednost danas', async () => {
    nbs({})
    const d = await loadPartnerCard(fakeClient({ v_invoice_status: documents }, {}), 'p', 'co', 'RSD', '2027-01-15')
    expect(d.indexed).toEqual([expect.objectContaining({ invoice_id: 'x1', booked: 58500, today: null })])
  })

  it('ne pita kurs za partnera bez otvorene fakture vezane za valutu', async () => {
    const d = await loadPartnerCard(fakeClient({ v_invoice_status: documents.filter(x => x.id !== 'x1') }, {}), 'p', 'co', 'RSD', '2027-01-15')
    expect(d.indexed).toEqual([])
    expect(getRate()).not.toHaveBeenCalled()
  })
})

describe('otvorena faktura vezana za valutu sa knjižnim odobrenjem ili iskorišćenim avansom', () => {
  // 117.000 indexed to 1.000 EUR, a tenth of it taken off (a credit note of
  // -11.700, or an advance that already paid 11.700): owed 105.300, 900 EUR.
  it.each([
    ['knjižno odobrenje', { adjustments: -11700 }],
    ['iskorišćen avans', { advance_used: 11700 }],
  ])('%s: knjiženi ostatak je ono što view kaže da je otvoreno', async (_name, over) => {
    nbs({ EUR: 118.25 })
    const d = await loadPartnerCard(fakeClient({
      v_invoice_status: [doc({ id: 'x1', invoice_number: 'IX-1', amount: 117000, amount_rsd: 117000,
        index_currency: 'EUR', index_amount: 1000, remaining_index: 900, ...over })],
    }, {}), 'p', 'co', 'RSD', '2027-01-15')
    expect(d.indexed).toEqual([expect.objectContaining({ invoice_id: 'x1', booked: 105300, remaining_index: 900, today: 106425 })])
  })
})
