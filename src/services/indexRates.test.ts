import { rsdPerUnit, indexRateOn, RateUnavailable } from './indexRates'

// The rates an indexed invoice is read at: dinars per unit, from getRate,
// never guessed. FlowBase's getRate answers every currency in dinars per
// unit and throws when NBS has none. Every figure is invented.

jest.mock('./currencyService', () => ({
  ...jest.requireActual('./currencyService'),
  getRate: jest.fn(),
}))

const getRate = () => (jest.requireMock('./currencyService') as { getRate: jest.Mock }).getRate

/** NBS as FlowBase's getRate reports it: RSD per unit, a missing one thrown. */
const nbs = (rsd: Record<string, number>) =>
  getRate().mockImplementation(async (cur: string) => {
    if (cur === 'RSD') return { from: 'RSD', to: 'RSD', rate: 1, rsdRate: 1, date: '2026-11-11', source: 'RSD', isFallback: false }
    if (!(cur in rsd)) throw new Error(`Kurs NBS nije dostupan za 11.11.2026. (${cur})`)
    return { from: cur, to: 'RSD', rate: rsd[cur], rsdRate: rsd[cur], date: '2026-11-11', source: 'NBS', isFallback: false }
  })

beforeEach(() => getRate().mockReset())

describe('rsdPerUnit', () => {
  it('is 1 for the dinar, without asking', async () => {
    nbs({ USD: 101 })
    expect(await rsdPerUnit('RSD', '2026-11-11')).toBe(1)
    expect(getRate()).not.toHaveBeenCalled()
  })

  it("is NBS's middle rate for a foreign currency, the dollar included, on the date asked", async () => {
    nbs({ USD: 101, EUR: 117.2 })
    expect(await rsdPerUnit('EUR', '2026-11-11')).toBe(117.2)
    expect(getRate()).toHaveBeenCalledWith('EUR', '2026-11-11')
    expect(await rsdPerUnit('USD', '2026-11-11')).toBe(101)
    expect(getRate()).toHaveBeenCalledWith('USD', '2026-11-11')
  })

  it('throws, never guesses: no rate, a zero', async () => {
    nbs({ USD: 101 })
    await expect(rsdPerUnit('CHF', '2026-11-11')).rejects.toThrow(/nije dostupan/)
    nbs({ USD: 101, GBP: 0 })
    await expect(rsdPerUnit('GBP', '2026-11-11')).rejects.toThrow(/nije dostupan/)
  })
})

describe('indexRateOn', () => {
  it('is units of the invoice currency per index unit, through the dinar', async () => {
    nbs({ USD: 101, EUR: 117.2 })
    expect(await indexRateOn('EUR', 'RSD', '2026-11-11')).toBe(117.2)
    expect(await indexRateOn('USD', 'RSD', '2026-11-11')).toBe(101)
    expect(await indexRateOn('USD', 'EUR', '2026-11-11')).toBeCloseTo(101 / 117.2, 12)
  })

  it('names the currency whose rate is missing', async () => {
    nbs({ USD: 101 })
    await expect(indexRateOn('EUR', 'RSD', '2026-11-11')).rejects.toMatchObject({ currency: 'EUR' })
    nbs({ USD: 101, CHF: 113 })
    await expect(indexRateOn('CHF', 'GBP', '2026-11-11')).rejects.toMatchObject({ currency: 'GBP' })
    await expect(rsdPerUnit('GBP', '2026-11-11')).rejects.toBeInstanceOf(RateUnavailable)
  })

  it('says the missing rate in Serbian, with the date as a Serbian reader writes it', async () => {
    nbs({ USD: 101 })
    await expect(rsdPerUnit('CHF', '2026-11-11')).rejects.toThrow('Kurs CHF za 11.11.2026. nije dostupan')
  })
})
