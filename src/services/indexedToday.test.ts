import {
  loadTodayRates, currenciesToPrice, indexedToday, bookedShare, indexedTag, TODAY_MARK, todayFactor,
} from './indexedToday'

// What an open indexed invoice is worth today, for the screens that show or
// prefill an open amount (FlowBase's port of Mintflow's indexedToday.test.ts).
// Rates through getRate only, once per currency, and never guessed. Every
// figure is invented.

jest.mock('./currencyService', () => ({
  ...jest.requireActual('./currencyService'),
  getRate: jest.fn(),
}))

const getRate = () => (jest.requireMock('./currencyService') as { getRate: jest.Mock }).getRate

/** NBS as FlowBase's getRate reports it: RSD per unit, a missing one thrown. */
const nbs = (rsd: Record<string, number>) =>
  getRate().mockImplementation(async (cur: string) => {
    if (cur === 'RSD') return { rate: 1, rsdRate: 1, source: 'RSD', isFallback: false, date: '2027-01-15', from: 'RSD', to: 'RSD' }
    if (!(cur in rsd)) throw new Error(`Kurs NBS nije dostupan (${cur})`)
    return { rate: rsd[cur], rsdRate: rsd[cur], source: 'NBS', isFallback: false, date: '2027-01-15', from: cur, to: 'RSD' }
  })

beforeEach(() => getRate().mockReset())

const bill = (over: Record<string, unknown> = {}) => ({
  id: 'b1', type: 'expense', document_type: 'invoice', currency: 'RSD', amount: 117000,
  index_currency: 'EUR', index_amount: 1000, remaining_index: 1000, ...over,
})

describe('the copy', () => {
  it('tags an indexed invoice by its currency, and marks the estimate', () => {
    expect(indexedTag('EUR')).toBe('vezano za EUR')
    expect(TODAY_MARK).toBe('≈ danas')
  })
})

describe('currenciesToPrice', () => {
  it('lists each currency an indexed row needs once: the index currency and the invoice currency', () => {
    const rows = [
      bill(), bill({ id: 'b2' }), bill({ id: 'b3', currency: 'EUR', index_currency: 'USD' }),
      // Not indexed: plain, legacy (is_indexed without an amount), a credit note, a proforma.
      { id: 'p', currency: 'GBP', amount: 10 },
      { id: 'l', currency: 'CHF', amount: 10, is_indexed: true, index_currency: null, index_amount: null },
      bill({ id: 'cn', amount: -117000, index_amount: -1000, index_currency: 'CHF' }),
      bill({ id: 'pf', document_type: 'proforma', index_currency: 'GBP' }),
    ]
    expect(currenciesToPrice(rows).sort()).toEqual(['EUR', 'RSD', 'USD'])
  })
})

describe('loadTodayRates', () => {
  it('asks getRate once per currency, on the date given', async () => {
    nbs({ USD: 100, EUR: 117.5 })
    const rates = await loadTodayRates(['EUR', 'RSD', 'USD', 'EUR'], '2027-01-15')
    expect(rates.get('EUR')).toBe(117.5)
    expect(rates.get('RSD')).toBe(1)
    expect(rates.get('USD')).toBe(100)
    // RSD is 1 without asking; EUR and USD once each.
    expect(getRate()).toHaveBeenCalledTimes(2)
    expect(getRate()).toHaveBeenCalledWith('EUR', '2027-01-15')
    expect(getRate()).toHaveBeenCalledWith('USD', '2027-01-15')
  })

  it('holds null for a currency with no official rate, and still prices the rest', async () => {
    nbs({ USD: 100 })
    const rates = await loadTodayRates(['CHF', 'RSD'], '2027-01-15')
    expect(rates.get('CHF')).toBeNull()
    expect(rates.get('RSD')).toBe(1)
  })

  it('asks nothing for an empty list', async () => {
    const rates = await loadTodayRates([], '2027-01-15')
    expect(rates.size).toBe(0)
    expect(getRate()).not.toHaveBeenCalled()
  })
})

describe('indexedToday', () => {
  const rates = new Map<string, number | null>([['EUR', 118.25], ['RSD', 1], ['USD', 100], ['CHF', null]])

  it('is the remaining index at today\'s cross rate, to the cent', () => {
    expect(indexedToday(bill(), 117000, rates)).toEqual({
      indexCurrency: 'EUR', remainingIndex: 1000, value: 118250, booked: 117000,
    })
  })

  it('crosses through the dinar for an invoice in another currency', () => {
    // 500 USD owed on a EUR invoice: 500 * 100 / 118.25 = 422.83 EUR.
    const r = indexedToday(bill({ currency: 'EUR', index_currency: 'USD', amount: 400, index_amount: 500, remaining_index: 500 }), 400, rates)
    expect(r?.value).toBe(422.83)
  })

  it('reads the view\'s formula when the row has no remaining_index', () => {
    const r = indexedToday(bill({ remaining_index: undefined }), 58500, rates)
    expect(r?.remainingIndex).toBe(500)
    expect(r?.value).toBe(59125)
  })

  it('has no value, and keeps the booked remainder, when a rate is missing', () => {
    expect(indexedToday(bill({ index_currency: 'CHF' }), 117000, rates)).toEqual({
      indexCurrency: 'CHF', remainingIndex: 1000, value: null, booked: 117000,
    })
    // A currency never asked for is missing too: never guessed.
    expect(indexedToday(bill({ index_currency: 'GBP' }), 117000, rates)?.value).toBeNull()
  })

  it('reads a row without a currency as a dinar row', () => {
    expect(indexedToday(bill({ currency: null }), 117000, rates)?.value).toBe(118250)
  })

  it('is null for an invoice that is not settled as indexed', () => {
    expect(indexedToday({ id: 'p', currency: 'RSD', amount: 100 }, 100, rates)).toBeNull()
    expect(indexedToday(bill({ index_amount: null }), 117000, rates)).toBeNull()
    expect(indexedToday(bill({ document_type: 'proforma' }), 117000, rates)).toBeNull()
    expect(indexedToday(bill({ amount: -117000, index_amount: -1000 }), 117000, rates)).toBeNull()
  })

  it('is 0 today for a bill with nothing left', () => {
    expect(indexedToday(bill({ remaining_index: 0 }), 0, rates)?.value).toBe(0)
  })
})

describe('bookedShare', () => {
  it('reads an amount in today\'s terms back into the booked figure it covers', () => {
    const t = { indexCurrency: 'EUR', remainingIndex: 1000, value: 118250, booked: 117000 }
    expect(bookedShare(t, 59125)).toBe(58500)
    expect(bookedShare(t, 118250)).toBe(117000)
  })

  it('is the amount itself where there is no value today', () => {
    expect(bookedShare(null, 500)).toBe(500)
    expect(bookedShare({ indexCurrency: 'EUR', remainingIndex: 1, value: null, booked: 117 }, 50)).toBe(50)
    expect(bookedShare({ indexCurrency: 'EUR', remainingIndex: 0, value: 0, booked: 0 }, 50)).toBe(50)
  })
})

describe('todayFactor', () => {
  const rates = new Map<string, number | null>([['EUR', 118.25], ['RSD', 1], ['CHF', null]])

  it('is what one booked unit of the invoice is worth today: index amount over amount, at the cross rate', () => {
    // 1,000 EUR booked at 117,000 RSD; EUR at 118.25 today.
    expect(todayFactor(bill(), rates)).toBeCloseTo(118250 / 117000, 12)
  })

  it('is null for a plain invoice, and where a rate is missing', () => {
    expect(todayFactor({ id: 'p', currency: 'RSD', amount: 100 }, rates)).toBeNull()
    expect(todayFactor(bill({ index_currency: 'CHF' }), rates)).toBeNull()
  })
})
