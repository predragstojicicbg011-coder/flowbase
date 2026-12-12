import {
  settlesAsIndexed, indexedKind, remainingIndexOf, rateRefusal, templateRefusal,
  paymentDateRates, settleIndexedPart, proposedPart, postIndexedPart,
} from './indexedPayment'
import { NO_TEMPLATE } from './indexedInvoice'
import { RateUnavailable } from './indexRates'
import { isCashMovement } from './cashBasis'
import type { QuickFillScript } from '../data/quickfill'

// ── A payment against an indexed invoice, carried to the arithmetic ────────
//
// FlowBase's port of Mintflow's indexedPayment.test.ts (plan 2026-12-12).
// Every name and figure is invented. The bill: 11,700 RSD, indexed to 100 EUR.

jest.mock('./currencyService', () => ({
  ...jest.requireActual('./currencyService'),
  getRate: jest.fn(),
}))
const getRate = () => (jest.requireMock('./currencyService') as { getRate: jest.Mock }).getRate

const nbs = (rsd: Record<string, number>) =>
  getRate().mockImplementation(async (cur: string) => {
    if (cur === 'RSD') return { rate: 1, rsdRate: 1, source: 'RSD', isFallback: false }
    if (!(cur in rsd)) throw new Error(`Kurs NBS nije dostupan (${cur})`)
    return { rate: rsd[cur], rsdRate: rsd[cur], source: 'NBS', isFallback: false }
  })

beforeEach(() => getRate().mockReset())

const BILL = {
  id: 'b1', invoice_number: 'T-1', type: 'expense', currency: 'RSD',
  amount: 11700, amount_rsd: 11700, amount_eur: 100, exchange_rate: 1, eur_rate: 117,
  index_currency: 'EUR', index_amount: 100, project_id: null,
}

describe('settlesAsIndexed', () => {
  it('needs both columns and a positive amount', () => {
    expect(settlesAsIndexed(BILL)).toBe(true)
    expect(settlesAsIndexed({ ...BILL, index_amount: null })).toBe(false)
    expect(settlesAsIndexed({ ...BILL, index_currency: null })).toBe(false)
    expect(settlesAsIndexed({ ...BILL, is_indexed: true, index_currency: null, index_amount: null })).toBe(false)
    expect(settlesAsIndexed(null)).toBe(false)
  })

  it('a credit note (a negative document) is settled as before', () => {
    expect(settlesAsIndexed({ ...BILL, amount: -11700, index_amount: -100 })).toBe(false)
  })

  it('a proforma or an advance invoice carries no P&L, so it settles as plain; a final invoice as indexed', () => {
    expect(settlesAsIndexed({ ...BILL, document_type: 'proforma' })).toBe(false)
    expect(settlesAsIndexed({ ...BILL, document_type: 'advance_invoice' })).toBe(false)
    expect(settlesAsIndexed({ ...BILL, document_type: 'invoice' })).toBe(true)
    expect(settlesAsIndexed({ ...BILL, document_type: null })).toBe(true)
  })

  it('a row without a currency is a dinar row, so an index of RSD on it is not one', () => {
    expect(settlesAsIndexed({ ...BILL, currency: null, index_currency: 'RSD' })).toBe(false)
    expect(settlesAsIndexed({ ...BILL, currency: null })).toBe(true)
  })

  it('reads numeric strings, as PostgREST sends numeric columns', () => {
    expect(settlesAsIndexed({ ...BILL, amount: '11700' as any, index_amount: '100' })).toBe(true)
  })
})

describe('indexedKind', () => {
  it('a customer invoice is revenue, everything else a bill', () => {
    expect(indexedKind({ type: 'revenue' })).toBe('revenue')
    expect(indexedKind({ type: 'expense' })).toBe('expense')
    expect(indexedKind(null)).toBe('expense')
  })
})

describe('remainingIndexOf', () => {
  it("takes the view's figure where the row carries it", () => {
    expect(remainingIndexOf({ ...BILL, remaining_index: 40 }, 11700)).toBe(40)
    expect(remainingIndexOf({ ...BILL, remaining_index: '0' }, 11700)).toBe(0)
  })

  it("otherwise the view's formula over the outstanding figure", () => {
    expect(remainingIndexOf(BILL, 11700)).toBe(100)
    expect(remainingIndexOf(BILL, 5850)).toBe(50)
    expect(remainingIndexOf(BILL, 0)).toBe(0)
  })
})

describe('the refusals', () => {
  it('a missing rate names the currency and the date, and says nothing is guessed', () => {
    expect(rateRefusal(BILL, '2026-03-04', new RateUnavailable('EUR', '2026-03-04')))
      .toBe('Faktura T-1 je vezana za EUR, a kurs EUR za 04.03.2026. nije dostupan, pa ovo plaćanje ne može da se zatvori sa njom. Kurs se ne pogađa.')
    expect(rateRefusal(BILL, '2026-03-04', new RateUnavailable('USD', '2026-03-04'))).toMatch(/kurs USD za 04\.03\.2026\./)
  })

  it('no template: the existing sentence', () => {
    expect(templateRefusal(BILL)).toBe(`Faktura T-1 je vezana za EUR, a njena kursna razlika se knjiži sa plaćanjem. ${NO_TEMPLATE}`)
  })
})

describe('paymentDateRates', () => {
  it("the index currency into the invoice's, and 1 for a payment in the invoice's currency", async () => {
    nbs({ USD: 100, EUR: 118 })
    expect(await paymentDateRates(BILL, 'RSD', '2026-03-04')).toEqual({ rate: 118, payRate: 1 })
    expect(getRate()).toHaveBeenCalledWith('EUR', '2026-03-04')
  })

  it("a payment in another currency gets its own rate into the invoice's", async () => {
    nbs({ USD: 100, EUR: 118 })
    expect(await paymentDateRates(BILL, 'USD', '2026-03-04')).toEqual({ rate: 118, payRate: 100 })
  })

  it('a row without a currency is in dinars', async () => {
    nbs({ EUR: 118 })
    expect(await paymentDateRates({ ...BILL, currency: null }, null, '2026-03-04')).toEqual({ rate: 118, payRate: 1 })
  })

  it('throws RateUnavailable, never a guess', async () => {
    nbs({ USD: 100 })
    await expect(paymentDateRates(BILL, 'RSD', '2026-03-04')).rejects.toBeInstanceOf(RateUnavailable)
  })
})

describe('settleIndexedPart', () => {
  const base = { invoice: BILL, outstanding: 11700, remainingIndex: 100, paymentBook: { exchangeRate: 1, eurRate: 118 } }

  it('the rate rose: the bill closes, the loss is in cash, nothing moves on', () => {
    const p = settleIndexedPart({ ...base, paymentLeft: 11800, rates: { rate: 118, payRate: 1 } })
    expect(p.settlement).toMatchObject({ usedOwn: 11800, allocatedOwn: 11700, closes: true })
    expect(p.settlement.difference).toEqual({ kind: 'loss', own: 100, linksToInvoice: false, cash: true })
    expect(p.leftOnPayment).toBe(0)
    expect(p.bookRates).toEqual({ exchangeRate: 1, eurRate: 118 })
  })

  it('the rate fell: the bill closes, the gain is linked', () => {
    const p = settleIndexedPart({ ...base, paymentLeft: 11600, rates: { rate: 116, payRate: 1 } })
    expect(p.settlement).toMatchObject({ usedOwn: 11600, allocatedOwn: 11600, closes: true })
    expect(p.settlement.difference).toEqual({ kind: 'gain', own: 100, linksToInvoice: true, cash: false })
  })

  it('a payment bigger than what is needed: the rest moves on', () => {
    const p = settleIndexedPart({ ...base, paymentLeft: 15000, rates: { rate: 118, payRate: 1 } })
    expect(p.leftOnPayment).toBe(3200)
  })

  it('half a cent short still closes, and the leftover is clamped at 0', () => {
    const p = settleIndexedPart({ ...base, paymentLeft: 11799.996, rates: { rate: 118, payRate: 1 } })
    expect(p.settlement.closes).toBe(true)
    expect(p.leftOnPayment).toBe(0)
  })

  it("a payment in another currency is converted at the payment date, and the difference's dinars come from its own rate", () => {
    // 120 USD at 100 RSD per USD is 12,000 RSD; the bill needs 11,800.
    const p = settleIndexedPart({ ...base, paymentLeft: 120, rates: { rate: 118, payRate: 100 }, paymentBook: { exchangeRate: 100, eurRate: 118 } })
    expect(p.payOwn).toBe(12000)
    expect(p.settlement).toMatchObject({ usedOwn: 11800, allocatedOwn: 11700, closes: true })
    expect(p.leftOnPayment).toBe(2)
    // RSD per unit of the dinar invoice: the payment's 100 RSD per USD over 100 RSD per USD.
    expect(p.bookRates).toEqual({ exchangeRate: 1, eurRate: 118 })
  })

  it('an EUR invoice paid in EUR: the payment row\'s own rates', () => {
    const eurBill = { ...BILL, currency: 'EUR', amount: 100, index_currency: 'USD', index_amount: 110 }
    const p = settleIndexedPart({
      invoice: eurBill, outstanding: 100, remainingIndex: 110, paymentLeft: 101,
      rates: { rate: 101 / 110, payRate: 1 }, paymentBook: { exchangeRate: 117.3, eurRate: 117.3 },
    })
    expect(p.bookRates).toEqual({ exchangeRate: 117.3, eurRate: 117.3 })
  })
})

describe('settleIndexedPart with a typed part', () => {
  it("takes the figure in the invoice's currency as it is", () => {
    const p = settleIndexedPart({
      invoice: BILL, outstanding: 11700, remainingIndex: 100, paymentLeft: 118, payOwn: 11800,
      rates: { rate: 118, payRate: 100 }, paymentBook: { exchangeRate: 100, eurRate: 118 },
    })
    expect(p.payOwn).toBe(11800)
    expect(p.settlement).toMatchObject({ usedOwn: 11800, allocatedOwn: 11700, closes: true })
  })
})

describe('proposedPart', () => {
  it('what the bill needs at the payment date, up to what is left of the payment', () => {
    const base = { invoice: BILL, outstanding: 11700, remainingIndex: 100 }
    expect(proposedPart({ ...base, paymentLeft: 20000, rates: { rate: 118, payRate: 1 } })).toBe(11800)
    expect(proposedPart({ ...base, paymentLeft: 5000, rates: { rate: 118, payRate: 1 } })).toBe(5000)
  })
})

describe('postIndexedPart', () => {
  const SCRIPT: QuickFillScript = {
    id: 'fx', name: 'Kursne razlike', icon: '', pl_category: 'Finansije', pl_subcategory: 'Kursne razlike',
    department: 'Administracija', cf_type: 'one_time',
  }
  const fake = () => {
    const rows: { table: string; row: any }[] = []
    const db = {
      from: (table: string) => ({
        insert: (row: any) => {
          rows.push({ table, row })
          return { select: () => ({ single: async () => ({ data: { id: `${table}-${rows.length}` }, error: null }) }), then: (ok: any) => Promise.resolve({ error: null }).then(ok) }
        },
      }),
    }
    return { db, rows }
  }
  const ctx = { paymentId: 'tx9', companyId: 'co', bankId: 'bk', partnerId: 'pa', date: '2026-03-04', statementNumber: '7', script: SCRIPT }
  const book = { exchangeRate: 1, eurRate: 118 }

  it('a gain is linked and its figure returned', async () => {
    const { db, rows } = fake()
    const part = settleIndexedPart({ invoice: BILL, outstanding: 11700, remainingIndex: 100, paymentLeft: 11600, rates: { rate: 116, payRate: 1 }, paymentBook: { exchangeRate: 1, eurRate: 116 } })
    expect(await postIndexedPart(db, ctx, BILL, part)).toBe(100)
    expect(rows.map(r => r.table)).toEqual(['transactions', 'invoice_transaction_links'])
    expect(rows[0].row).toMatchObject({
      tx_subtype: 'revenue', amount: 100, amount_rsd: 100, amount_eur: 0.86, cf_type: 'accrual', currency: 'RSD',
      index_difference_of_tx: 'tx9', index_difference_of_invoice: BILL.id,
    })
  })

  it('a loss is not linked: 0', async () => {
    const { db, rows } = fake()
    const part = settleIndexedPart({ invoice: BILL, outstanding: 11700, remainingIndex: 100, paymentLeft: 11800, rates: { rate: 118, payRate: 1 }, paymentBook: book })
    expect(await postIndexedPart(db, ctx, BILL, part)).toBe(0)
    expect(rows).toHaveLength(1)
    expect(rows[0].row).toMatchObject({
      tx_subtype: 'expense', amount: 100, amount_rsd: 100, amount_eur: 0.85, cf_type: 'accrual',
      note: 'Kursna razlika po fakturi T-1 — plaćeno više nego što je fakturisano (vezano za EUR)',
    })
  })

  // CashFlow reads `transactions` through CASH_ONLY_FILTER, whose in-memory
  // twin is `isCashMovement`. The bank line already carries the money; its
  // difference must not be counted a second time.
  it.each([
    ['the rate rose (a loss)', 11800, 118],
    ['the rate fell (a gain)', 11600, 116],
  ])('cash flow: %s, the payment and its difference count exactly the bank line', async (_c, paid, rate) => {
    const { db, rows } = fake()
    const part = settleIndexedPart({ invoice: BILL, outstanding: 11700, remainingIndex: 100, paymentLeft: paid, rates: { rate, payRate: 1 }, paymentBook: { exchangeRate: 1, eurRate: rate } })
    await postIndexedPart(db, ctx, BILL, part)
    const payment = { id: 'tx9', type: 'invoice_payment', amount: paid, cf_type: null }
    const ledger = [payment, ...rows.filter(r => r.table === 'transactions').map(r => r.row)]
    expect(ledger).toHaveLength(2)
    const cash = ledger.filter(isCashMovement).reduce((sum, t) => sum + t.amount, 0)
    expect(cash).toBe(paid)
  })

  it('no template: refused, nothing written', async () => {
    const { db, rows } = fake()
    const part = settleIndexedPart({ invoice: BILL, outstanding: 11700, remainingIndex: 100, paymentLeft: 11800, rates: { rate: 118, payRate: 1 }, paymentBook: book })
    await expect(postIndexedPart(db, { ...ctx, script: null }, BILL, part)).rejects.toThrow(NO_TEMPLATE)
    expect(rows).toHaveLength(0)
  })
})
