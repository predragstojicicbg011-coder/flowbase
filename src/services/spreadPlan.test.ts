import {
  splitEvenly,
  clampDay,
  spreadDates,
  instalmentDates,
  spreadSummary,
  instalmentPreview,
  spreadRefusal,
} from './spreadPlan'

const cents = (n: number) => Math.round(n * 100)
const sum = (a: number[]) => a.reduce((s, x) => s + x, 0)

describe('splitEvenly', () => {
  const cases: [number, number, number[]][] = [
    [1000, 12, [...Array(11).fill(83.33), 83.37]],
    [100, 3, [33.33, 33.33, 33.34]],
    [-1000, 12, [...Array(11).fill(-83.33), -83.37]],
    [0.05, 2, [0.03, 0.02]],
    [1404.71, 12, [...Array(11).fill(117.06), 117.05]],
    [118765.43, 7, [...Array(6).fill(16966.49), 16966.49]],
    [8.54, 12, [...Array(11).fill(0.71), 0.73]],
  ]
  test.each(cases)('(%p, %p)', (total, n, expected) => {
    const r = splitEvenly(total, n)
    expect(r).toEqual(expected)
    expect(cents(sum(r))).toBe(cents(total))
  })

  test('every split sums to the cent, for both books of a bill', () => {
    for (const total of [12000, 1406880.27, 10.24, -1199.22, 0.35, 99999.99]) {
      for (const n of [2, 3, 7, 12, 35, 120]) {
        if (Math.abs(cents(total)) < n) continue
        expect(cents(sum(splitEvenly(total, n)))).toBe(cents(total))
      }
    }
  })

  test('never returns negative zero', () => {
    expect(splitEvenly(0, 3).every((x) => !Object.is(x, -0))).toBe(true)
    expect(splitEvenly(-0.01, 3).some((x) => Object.is(x, -0))).toBe(false)
  })
})

describe('clampDay', () => {
  test('clamps to the month end', () => {
    expect(clampDay(2027, 2, 31)).toBe('2027-02-28')
    expect(clampDay(2028, 2, 30)).toBe('2028-02-29')
    expect(clampDay(2027, 3, 31)).toBe('2027-03-31')
  })
})

describe('spreadDates', () => {
  test('uses the invoice day, clamped', () => {
    expect(spreadDates('2027-01-31', '2027-01', 3)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
    expect(spreadDates('2027-12-30', '2028-01', 2)).toEqual(['2028-01-30', '2028-02-29'])
  })
  test('accepts the start as the first of the month', () => {
    expect(spreadDates('2027-01-15', '2027-11-01', 3)).toEqual(['2027-11-15', '2027-12-15', '2028-01-15'])
  })
})

describe('instalmentDates', () => {
  test('first due, then the day of each month', () => {
    expect(instalmentDates('2027-01-31', 3, 31)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
    expect(instalmentDates('2027-01-10', 3, 15)).toEqual(['2027-01-10', '2027-02-15', '2027-03-15'])
  })
})

describe('spreadSummary', () => {
  test('equal shares', () => {
    expect(spreadSummary(12000, 'RSD', '2027-01', 12)).toBe('12 × 1.000,00 RSD, od jan 2027 do dec 2027')
  })
  test('last share differs', () => {
    expect(spreadSummary(100, 'EUR', '2027-01', 3)).toBe('3 × 33,33 EUR, od jan 2027 do mar 2027, poslednji mesec 33,34 EUR')
  })
  test('a refund keeps its minus', () => {
    expect(spreadSummary(-1200, 'RSD', '2027-11-01', 2)).toBe('2 × -600,00 RSD, od nov 2027 do dec 2027')
  })
})

describe('instalmentPreview', () => {
  test('twelve rows, the last takes the remainder', () => {
    const r = instalmentPreview(1000, '2027-01-15', 12, 15)
    expect(r).toHaveLength(12)
    expect(r[11]).toEqual({ seq: 12, dueDate: '2027-12-15', amount: 83.37 })
    expect(r[0]).toEqual({ seq: 1, dueDate: '2027-01-15', amount: 83.33 })
  })
})

describe('spreadRefusal', () => {
  test('a last share of the opposite sign is refused', () => {
    expect(spreadRefusal(0.3, 12, 'spread')).toMatch(/poslednji mesec okrenuo znak troška/)
    expect(spreadRefusal(1.8, 120, 'spread')).not.toBeNull()
  })
  test('the count agrees with its word', () => {
    expect(spreadRefusal(0.01, 2, 'spread')).toBe(
      '0,01 ne može da se podeli na 2 mesečna dela: deo bi bio manji od 0,01 ili bi poslednji mesec okrenuo znak troška.')
    expect(spreadRefusal(0.01, 2, 'plan')).toBe(
      '0,01 ne može da se podeli na 2 rate: rata bi bila manja od 0,01 ili bi poslednja okrenula znak iznosa.')
    expect(spreadRefusal(0.2, 21, 'spread')).toMatch(/^0,20 ne može da se podeli na 21 mesečni deo: /)
    expect(spreadRefusal(0.2, 21, 'plan')).toMatch(/^0,20 ne može da se podeli na 21 ratu: /)
  })
  test('under 0,01 a month is refused', () => {
    expect(spreadRefusal(0.05, 12, 'spread')).toBe(
      '0,05 ne može da se podeli na 12 mesečnih delova: deo bi bio manji od 0,01 ili bi poslednji mesec okrenuo znak troška.')
  })
  test('a plan', () => {
    expect(spreadRefusal(1000, 12, 'plan')).toBeNull()
    expect(spreadRefusal(-5, 12, 'plan')).toBe('Na rate se plaća samo iznos veći od 0; -5,00 to nije.')
    expect(spreadRefusal(0, 12, 'plan')).not.toBeNull()
    expect(spreadRefusal(0.3, 12, 'plan')).toBe(
      '0,30 ne može da se podeli na 12 rata: rata bi bila manja od 0,01 ili bi poslednja okrenula znak iznosa.')
  })
  test('a refund spread is fine', () => {
    expect(spreadRefusal(-1000, 12, 'spread')).toBeNull()
    expect(spreadRefusal(12000, 12, 'spread')).toBeNull()
  })
  test('a spread of 0 is refused', () => {
    expect(spreadRefusal(0, 12, 'spread')).toBe('Faktura glasi na 0, pa nema troška za raspoređivanje.')
  })
  test('the size boundary is in whole cents', () => {
    expect(spreadRefusal(0.35, 35, 'spread')).toBeNull()
    expect(spreadRefusal(0.35, 35, 'plan')).toBeNull()
    expect(spreadRefusal(0.34, 35, 'spread')).not.toBeNull()
    expect(spreadRefusal(0.34, 35, 'plan')).not.toBeNull()
    for (let n = 2; n <= 120; n++) {
      expect(spreadRefusal(n / 100, n, 'spread')).toBeNull()
      expect(spreadRefusal(n / 100, n, 'plan')).toBeNull()
    }
  })
  test('a count outside 2..120 or not whole is refused', () => {
    expect(spreadRefusal(1000, 1, 'spread')).toBe('Trošak se raspoređuje na 2 do 120 meseci; 1 mesec to nije.')
    expect(spreadRefusal(1000, 121, 'plan')).toBe('Plan ima 2 do 120 rata; 121 rata to nije.')
    expect(spreadRefusal(1000, 122, 'spread')).toBe('Trošak se raspoređuje na 2 do 120 meseci; 122 meseca to nije.')
    expect(spreadRefusal(1000, 122, 'plan')).toBe('Plan ima 2 do 120 rata; 122 rate to nije.')
    expect(spreadRefusal(1000, 1, 'plan')).toBe('Plan ima 2 do 120 rata; 1 rata to nije.')
    expect(spreadRefusal(1000, 2.5, 'plan')).not.toBeNull()
    expect(spreadRefusal(1000, NaN, 'spread')).not.toBeNull()
  })

  describe('the books, where the client knows them', () => {
    test('a bill without a dinar or a euro amount is refused, as the database does', () => {
      expect(spreadRefusal(1000, 12, 'spread', { rsd: null, eur: 8.53 })).toBe(
        'Faktura nema iznos u dinarima ili u evrima, pa se mesečni delovi ne bi sabrali u knjigama. Prvo joj upišite kurs.')
      expect(spreadRefusal(1000, 12, 'plan', { rsd: 1000, eur: null })).toBe(
        'Faktura nema iznos u dinarima ili u evrima, pa se rate ne bi sabrale u knjigama. Prvo joj upišite kurs.')
    })
    test('a book that cannot be cut is refused, naming that book', () => {
      expect(spreadRefusal(1, 12, 'spread', { rsd: 117.2, eur: 1 })).toBeNull()
      expect(spreadRefusal(117.2, 12, 'spread', { rsd: 117.2, eur: 1 })).toBeNull()
      expect(spreadRefusal(11.72, 12, 'spread', { rsd: 11.72, eur: 0.1 })).toBe(
        'EUR 0,10 ne može da se podeli na 12 mesečnih delova: deo bi bio manji od 0,01 ili bi poslednji mesec okrenuo znak troška.')
      expect(spreadRefusal(11.72, 12, 'plan', { rsd: 11.72, eur: 0.1 })).toBe(
        'EUR 0,10 ne može da se podeli na 12 rata: rata bi bila manja od 0,01 ili bi poslednja okrenula znak iznosa.')
      expect(spreadRefusal(0.1, 12, 'spread', { rsd: 0.1, eur: 0 })).toMatch(/^0,10 /)
    })
    test('a refund bill splits both books with their minus', () => {
      expect(spreadRefusal(-1200, 12, 'spread', { rsd: -1200, eur: -10.24 })).toBeNull()
    })
    test('the invoice-currency checks come first', () => {
      expect(spreadRefusal(1000, 1, 'spread', { rsd: null, eur: null })).toMatch(/^Trošak se raspoređuje na 2 do 120/)
    })
  })
})
