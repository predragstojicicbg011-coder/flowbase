import {
  crossRate, todayValue, settleIndexed, isIndexedInvoice, PAID_TOLERANCE,
  differenceEntryRow, postDifference, postIndexedDifference, NO_TEMPLATE,
  INDEX_CURRENCIES, indexCurrencyOptions, defaultIndexCurrency, proposeIndexAmount, signedIndexAmount,
  todayLine, RATE_UNAVAILABLE, NO_INDEX_AMOUNT,
} from './indexedInvoice'
import type { QuickFillScript } from '../data/quickfill'

// ── Invoices indexed to a foreign currency: the arithmetic ─────────────────
//
// FlowBase's port of Mintflow's indexedInvoice.test.ts (plan 2026-12-12).
// Spec "Rules -> Settlement", steps 1-7. Every figure is invented. The bill
// throughout: 117,000.00 RSD booked at 117.00, indexed to 1,000.00 EUR.

const cents = (n: number) => Math.round(n * 100) / 100
/** What v_invoice_status reads as remaining_index (20261212120000). */
const viewRemainingIndex = (indexAmount: number, outstanding: number, amount: number) =>
  outstanding <= 0 ? 0 : cents(indexAmount * outstanding / amount)

const BILL = { amount: 117000, indexAmount: 1000 }

describe('crossRate', () => {
  it('goes through dinars: RSD per index unit over RSD per invoice unit', () => {
    expect(crossRate(117.25, 1)).toBe(117.25)
    expect(crossRate(100.5, 117.2)).toBeCloseTo(0.857508532, 9)
  })

  it('throws on a zero, negative or missing rate, and never guesses one', () => {
    for (const bad of [0, -1, NaN, Infinity, undefined as unknown as number, null as unknown as number]) {
      expect(() => crossRate(bad, 1)).toThrow(/kurs/i)
      expect(() => crossRate(117, bad)).toThrow(/kurs/i)
    }
  })
})

describe('todayValue', () => {
  it("is the remaining index at today's rate, to the cent", () => {
    expect(todayValue({ remaining_index: 1000, currency: 'RSD', index_currency: 'EUR' }, 117.25, 1)).toBe(117250)
    // 1,100.00 USD on a EUR bill: 1100 * 100.5 / 117.2 = 943.259...
    expect(todayValue({ remaining_index: 1100, currency: 'EUR', index_currency: 'USD' }, 100.5, 117.2)).toBe(943.26)
    expect(todayValue({ remaining_index: 0, currency: 'RSD', index_currency: 'EUR' }, 117.25, 1)).toBe(0)
  })

  it('throws when the rate is missing', () => {
    expect(() => todayValue({ remaining_index: 1000, currency: 'RSD', index_currency: 'EUR' }, 0, 1)).toThrow(/kurs/i)
    expect(() => todayValue({ remaining_index: 1000, currency: 'RSD', index_currency: 'EUR' }, NaN, 1)).toThrow(/kurs/i)
  })

  it("throws on an index in the invoice's own currency, an RSD invoice included", () => {
    expect(() => todayValue({ remaining_index: 1000, currency: 'EUR', index_currency: 'EUR' }, 117, 117)).toThrow()
    // A row without a currency is a dinar row in FlowBase.
    expect(() => todayValue({ remaining_index: 1000, currency: '', index_currency: 'RSD' }, 1, 1)).toThrow()
  })
})

describe('isIndexedInvoice', () => {
  it('is true only when both the currency and the amount are set', () => {
    expect(isIndexedInvoice({ index_currency: 'EUR', index_amount: 1000 })).toBe(true)
    expect(isIndexedInvoice({ index_currency: 'EUR', index_amount: null })).toBe(false)
    expect(isIndexedInvoice({ index_currency: null, index_amount: 1000 })).toBe(false)
    // A legacy row: the flag without an amount behaves as before.
    expect(isIndexedInvoice({ is_indexed: true, index_currency: null, index_amount: null })).toBe(false)
    expect(isIndexedInvoice({})).toBe(false)
    expect(isIndexedInvoice(null)).toBe(false)
  })
})

describe('settleIndexed: one payment against one indexed bill', () => {
  it('the rate rose, paid in full: a loss on a bill, carried in cash, closes', () => {
    const s = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 117500, rate: 117.5, kind: 'expense' })
    expect(s).toEqual({
      usedOwn: 117500, allocatedOwn: 117000, differenceOwn: 500, closes: true,
      difference: { kind: 'loss', own: 500, linksToInvoice: false, cash: true },
    })
    // The bank line is its link plus its unlinked difference.
    expect(cents(s.allocatedOwn + s.difference!.own)).toBe(117500)
  })

  it('the rate fell, paid in full: a gain, linked to the bill, closes', () => {
    const s = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 116800, rate: 116.8, kind: 'expense' })
    expect(s).toEqual({
      usedOwn: 116800, allocatedOwn: 116800, differenceOwn: -200, closes: true,
      difference: { kind: 'gain', own: 200, linksToInvoice: true, cash: false },
    })
    // The bill's links plus its linked difference are what was booked.
    expect(cents(s.allocatedOwn + s.difference!.own)).toBe(117000)
  })

  it('a partial payment, then a closing one: nothing is left, and cash is cost plus differences to the para', () => {
    let outstanding = 117000
    let remainingIndex = 1000
    let cash = 0
    let losses = 0
    let gains = 0
    const pay = (payOwn: number, rate: number) => {
      const s = settleIndexed({ ...BILL, outstanding, remainingIndex, payOwn, rate, kind: 'expense' })
      cash = cents(cash + s.usedOwn)
      const linked = s.difference?.linksToInvoice ? s.difference.own : 0
      if (s.difference?.kind === 'loss') losses = cents(losses + s.difference.own)
      if (s.difference?.kind === 'gain') gains = cents(gains + s.difference.own)
      // The bank line equals its link plus its unlinked difference.
      expect(cents(s.allocatedOwn + (s.difference?.cash ? s.difference.own : 0))).toBe(s.usedOwn)
      outstanding = cents(outstanding - s.allocatedOwn - linked)
      remainingIndex = viewRemainingIndex(BILL.indexAmount, outstanding, BILL.amount)
      return s
    }

    // 40,000 at 117.20 covers 341.2969 EUR, a booked share of 39,931.74: a loss of 68.26.
    const first = pay(40000, 117.2)
    expect(first).toEqual({
      usedOwn: 40000, allocatedOwn: 39931.74, differenceOwn: 68.26, closes: false,
      difference: { kind: 'loss', own: 68.26, linksToInvoice: false, cash: true },
    })
    expect(outstanding).toBe(77068.26)
    expect(remainingIndex).toBe(658.7)

    // The rest at 117.60: 658.70 * 117.60 = 77,463.12, the bill closes with a loss of 394.86.
    const second = pay(77463.12, 117.6)
    expect(second).toEqual({
      usedOwn: 77463.12, allocatedOwn: 77068.26, differenceOwn: 394.86, closes: true,
      difference: { kind: 'loss', own: 394.86, linksToInvoice: false, cash: true },
    })
    expect(outstanding).toBe(0)
    expect(remainingIndex).toBe(0)
    expect(cash).toBe(cents(BILL.amount + losses - gains))
    expect(cash).toBe(117463.12)
  })

  it('a partial payment at a fallen rate, then a closing one at a risen rate', () => {
    let outstanding = 117000
    let remainingIndex = 1000
    let cash = 0
    let net = 0
    const pay = (payOwn: number, rate: number) => {
      const s = settleIndexed({ ...BILL, outstanding, remainingIndex, payOwn, rate, kind: 'expense' })
      cash = cents(cash + s.usedOwn)
      net = cents(net + s.differenceOwn)
      const linked = s.difference?.linksToInvoice ? s.difference.own : 0
      outstanding = cents(outstanding - s.allocatedOwn - linked)
      remainingIndex = viewRemainingIndex(BILL.indexAmount, outstanding, BILL.amount)
      return s
    }
    // 50,000 at 116.50 covers 429.1845 EUR, a share of 50,214.59: a gain of 214.59, linked.
    const first = pay(50000, 116.5)
    expect(first).toEqual({
      usedOwn: 50000, allocatedOwn: 50000, differenceOwn: -214.59, closes: false,
      difference: { kind: 'gain', own: 214.59, linksToInvoice: true, cash: false },
    })
    expect(outstanding).toBe(66785.41)
    expect(remainingIndex).toBe(570.82)
    // 570.82 * 117.90 = 67,299.68.
    const second = pay(67299.68, 117.9)
    expect(second.closes).toBe(true)
    expect(second.allocatedOwn).toBe(66785.41)
    expect(outstanding).toBe(0)
    expect(remainingIndex).toBe(0)
    expect(cash).toBe(cents(BILL.amount + net))
  })

  it('the revenue mirror: received more is a gain in cash, received less a loss linked', () => {
    const more = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 117500, rate: 117.5, kind: 'revenue' })
    expect(more.difference).toEqual({ kind: 'gain', own: 500, linksToInvoice: false, cash: true })
    expect(more.allocatedOwn).toBe(117000)
    const less = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 116800, rate: 116.8, kind: 'revenue' })
    expect(less.difference).toEqual({ kind: 'loss', own: 200, linksToInvoice: true, cash: false })
    expect(less.allocatedOwn).toBe(116800)
    const part = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 40000, rate: 117.2, kind: 'revenue' })
    expect(part.difference).toEqual({ kind: 'gain', own: 68.26, linksToInvoice: false, cash: true })
  })

  it('overpayment: the bill takes only what it needs, and the rest moves on', () => {
    const s = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 120000, rate: 117.5, kind: 'expense' })
    expect(s.closes).toBe(true)
    expect(s.usedOwn).toBe(117500)
    expect(s.allocatedOwn).toBe(117000)
    expect(cents(120000 - s.usedOwn)).toBe(2500)
  })

  it('a zero or missing rate throws', () => {
    for (const rate of [0, -117, NaN, Infinity, undefined as unknown as number]) {
      expect(() => settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 117000, rate, kind: 'expense' }))
        .toThrow(/kurs/i)
    }
  })

  it('throws on figures it cannot settle', () => {
    expect(() => settleIndexed({ amount: 0, indexAmount: 1000, outstanding: 0, remainingIndex: 0, payOwn: 1, rate: 117, kind: 'expense' })).toThrow()
    expect(() => settleIndexed({ amount: 117000, indexAmount: 0, outstanding: 0, remainingIndex: 0, payOwn: 1, rate: 117, kind: 'expense' })).toThrow()
    expect(() => settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: -1, rate: 117, kind: 'expense' })).toThrow()
    expect(() => settleIndexed({ ...BILL, outstanding: NaN, remainingIndex: 1000, payOwn: 1, rate: 117, kind: 'expense' })).toThrow()
  })

  it('cents: what is needed is rounded to the cent, and a remainder below 0.005 still closes', () => {
    expect(PAID_TOLERANCE).toBe(0.005)
    // 333.33 EUR at 117.1234 = 39,040.7429 -> 39,040.74.
    const exact = settleIndexed({ ...BILL, outstanding: 38999.61, remainingIndex: 333.33, payOwn: 39040.74, rate: 117.1234, kind: 'expense' })
    expect(exact.closes).toBe(true)
    expect(exact.usedOwn).toBe(39040.74)
    expect(exact.differenceOwn).toBe(41.13)
    // 0.004 short (a payment converted from another currency) closes, at what is needed.
    const near = settleIndexed({ ...BILL, outstanding: 38999.61, remainingIndex: 333.33, payOwn: 39040.736, rate: 117.1234, kind: 'expense' })
    expect(near.closes).toBe(true)
    expect(near.usedOwn).toBe(39040.74)
    // Exactly half a cent short closes too.
    const half = settleIndexed({ ...BILL, outstanding: 1170, remainingIndex: 10, payOwn: 1169.995, rate: 117, kind: 'expense' })
    expect(half.closes).toBe(true)
    // 0.006 short does not.
    const short = settleIndexed({ ...BILL, outstanding: 38999.61, remainingIndex: 333.33, payOwn: 39040.734, rate: 117.1234, kind: 'expense' })
    expect(short.closes).toBe(false)
    // A difference under half a cent books nothing.
    const flat = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 117000, rate: 117, kind: 'expense' })
    expect(flat).toEqual({ usedOwn: 117000, allocatedOwn: 117000, differenceOwn: 0, closes: true, difference: null })
  })
})

// ── Posting the difference ──────────────────────────────────────────────────

const SCRIPT: QuickFillScript = {
  id: 'fx1', name: 'Kursne razlike', icon: '💱', pl_category: 'Finansije', pl_subcategory: 'Kursne razlike',
  department: 'Administracija', cf_type: 'one_time',
}

/** A fake client: records each insert, answers with an id or the error it is told to. */
const fakeDb = (fail: Record<string, string> = {}) => {
  const inserted: { table: string; row: any }[] = []
  let seq = 0
  const db = {
    from: (table: string) => ({
      insert: (row: any) => {
        const error = fail[table] ? { message: fail[table] } : null
        if (!error) inserted.push({ table, row })
        const id = `${table}-${++seq}`
        const result = { data: error ? null : { id }, error }
        const chain: any = {
          select: () => chain,
          single: async () => result,
          then: (ok: any, bad: any) => Promise.resolve({ data: null, error }).then(ok, bad),
        }
        return chain
      },
    }),
  }
  return { db, inserted }
}

const BASE = {
  companyId: 'co', bankId: 'b1', partnerId: 'p1', date: '2026-11-03', statementNumber: '41', projectId: 'prj1',
}

describe('differenceEntryRow', () => {
  it('writes a cash loss with both books at the payment date, in the column order the bank paths write', () => {
    const row = differenceEntryRow({
      ...BASE, kind: 'loss', cash: true, currency: 'RSD', own: 500, exchangeRate: 1, eurRate: 117.5, script: SCRIPT,
      note: 'Kursna razlika po fakturi F-1 — plaćeno više nego što je fakturisano',
    })
    expect(JSON.stringify(row)).toBe(JSON.stringify({
      company_id: 'co', bank_id: 'b1', partner_id: 'p1',
      transaction_date: '2026-11-03', statement_number: '41',
      type: 'direct', tx_subtype: 'expense', currency: 'RSD', amount: 500,
      exchange_rate: 1, eur_rate: 117.5, amount_rsd: 500, amount_eur: 4.26,
      pl_impact: true, pl_category: 'Finansije', pl_subcategory: 'Kursne razlike', department: 'Administracija',
      project_id: 'prj1', cf_type: 'one_time', status: 'posted',
      note: 'Kursna razlika po fakturi F-1 — plaćeno više nego što je fakturisano',
    }))
  })

  it('writes a linked gain as an accrual', () => {
    const row = differenceEntryRow({
      ...BASE, kind: 'gain', cash: false, currency: 'RSD', own: 200, exchangeRate: 1, eurRate: 116.8,
      script: { ...SCRIPT, cf_type: '' }, note: 'n',
    })
    expect(row).toMatchObject({ tx_subtype: 'revenue', cf_type: 'accrual', amount_rsd: 200, amount_eur: 1.71 })
  })

  it('an EUR entry books its euros as they stand, and its dinars at the payment date', () => {
    const row = differenceEntryRow({
      ...BASE, kind: 'loss', cash: true, currency: 'EUR', own: 10, exchangeRate: 117.3, eurRate: 117.3, script: SCRIPT, note: 'n',
    })
    expect(row).toMatchObject({ currency: 'EUR', amount: 10, exchange_rate: 117.3, eur_rate: 117.3, amount_rsd: 1173, amount_eur: 10 })
  })

  it("an indexed pair's entry is an accrual even when it is cash, and names its pair; a manual one does not", () => {
    const paired = differenceEntryRow({
      ...BASE, kind: 'loss', cash: true, currency: 'RSD', own: 1, exchangeRate: 1, eurRate: 117, script: SCRIPT, note: 'n',
      pair: { paymentId: 'pay1', invoiceId: 'inv1' },
    })
    expect(paired).toMatchObject({ cf_type: 'accrual', index_difference_of_tx: 'pay1', index_difference_of_invoice: 'inv1' })
    const manual = differenceEntryRow({
      ...BASE, kind: 'loss', cash: true, currency: 'RSD', own: 1, exchangeRate: 1, eurRate: 117, script: SCRIPT, note: 'n',
    })
    expect(manual).not.toHaveProperty('index_difference_of_tx')
    expect(manual.cf_type).toBe('one_time')
  })

  it('refuses an entry without a EUR rate, rather than guess one', () => {
    expect(() => differenceEntryRow({
      ...BASE, kind: 'loss', cash: true, currency: 'RSD', own: 1, exchangeRate: 1, eurRate: 0, script: SCRIPT, note: 'n',
    })).toThrow()
  })
})

const INVOICE = {
  id: 'inv1', invoice_number: 'F-1', currency: 'RSD', amount: 117000, amount_rsd: 117000, amount_eur: 1000,
  exchange_rate: 1, eur_rate: 117, project_id: 'prj1',
}

describe('postDifference', () => {
  it('posts the entry and, when asked, links it for its own amount at the invoice rates', async () => {
    const { db, inserted } = fakeDb()
    const r = await postDifference(db, {
      ...BASE, kind: 'gain', cash: false, currency: 'RSD', own: 200, exchangeRate: 1, eurRate: 116.8, script: SCRIPT, note: 'n',
    }, { invoice: INVOICE, own: 200 })
    expect(r).toEqual({ id: 'transactions-1', linked: true })
    expect(inserted.map(i => i.table)).toEqual(['transactions', 'invoice_transaction_links'])
    expect(JSON.stringify(inserted[1].row)).toBe(JSON.stringify({
      invoice_id: 'inv1', transaction_id: 'transactions-1', allocated_amount: 200, allocated_amount_rsd: 200, allocated_amount_eur: 1.71,
    }))
  })

  it('says which write failed, in the bank paths\' words', async () => {
    await expect(postDifference(fakeDb({ transactions: 'ne' }).db, {
      ...BASE, kind: 'loss', cash: true, currency: 'RSD', own: 1, exchangeRate: 1, eurRate: 117, script: SCRIPT, note: 'n',
    }, null)).rejects.toThrow('Kursna razlika nije proknjižena: ne')
    await expect(postDifference(fakeDb({ invoice_transaction_links: 'odbijeno' }).db, {
      ...BASE, kind: 'gain', cash: false, currency: 'RSD', own: 1, exchangeRate: 1, eurRate: 117, script: SCRIPT, note: 'n',
    }, { invoice: INVOICE, own: 1 })).rejects.toThrow('Kursna razlika je proknjižena, ali nije mogla da se poveže sa fakturom: odbijeno')
  })
})

/** A payment's difference names the payment it is booked with. */
const PAIRED = { companyId: 'co', bankId: 'b1', partnerId: 'p1', date: '2026-11-03', statementNumber: '41', paymentId: 'pay1' }

describe('postIndexedDifference', () => {
  it("a loss on a bill: not linked, in the bill's currency, both books at the payment date's rates", async () => {
    const { db, inserted } = fakeDb()
    const s = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 117500, rate: 117.5, kind: 'expense' })
    const r = await postIndexedDifference(db, {
      ...PAIRED, invoice: { ...INVOICE, index_currency: 'EUR' }, difference: s.difference, script: SCRIPT,
      bookRates: { exchangeRate: 1, eurRate: 117.5 },
    })
    expect(r).toEqual({ id: 'transactions-1', linked: false })
    expect(inserted).toHaveLength(1)
    expect(inserted[0].row).toMatchObject({
      type: 'direct', tx_subtype: 'expense', currency: 'RSD', amount: 500, amount_rsd: 500, amount_eur: 4.26,
      cf_type: 'accrual', pl_impact: true, status: 'posted', project_id: 'prj1',
      note: 'Kursna razlika po fakturi F-1 — plaćeno više nego što je fakturisano (vezano za EUR)',
      // The pair it belongs to: the database releases it with the link (20261212120000).
      index_difference_of_tx: 'pay1', index_difference_of_invoice: 'inv1',
    })
  })

  it('a gain on a bill: an accrual linked for its own amount', async () => {
    const { db, inserted } = fakeDb()
    const s = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 116800, rate: 116.8, kind: 'expense' })
    const r = await postIndexedDifference(db, {
      ...PAIRED, invoice: { ...INVOICE, index_currency: 'EUR' }, difference: s.difference, script: SCRIPT,
      bookRates: { exchangeRate: 1, eurRate: 116.8 },
    })
    expect(r).toEqual({ id: 'transactions-1', linked: true })
    expect(inserted[0].row).toMatchObject({
      tx_subtype: 'revenue', amount: 200, amount_rsd: 200, amount_eur: 1.71, cf_type: 'accrual',
      note: 'Kursna razlika po fakturi F-1 — plaćeno manje nego što je fakturisano (vezano za EUR)',
    })
    // The link at the bill's own rates, as every link to it.
    expect(inserted[1].row).toEqual({
      invoice_id: 'inv1', transaction_id: 'transactions-1', allocated_amount: 200, allocated_amount_rsd: 200, allocated_amount_eur: 1.71,
    })
  })

  it('the revenue mirror: a customer that paid less is a loss, linked, and its note says "naplaćeno"', async () => {
    const { db, inserted } = fakeDb()
    const s = settleIndexed({ ...BILL, outstanding: 117000, remainingIndex: 1000, payOwn: 116800, rate: 116.8, kind: 'revenue' })
    await postIndexedDifference(db, {
      ...PAIRED, invoice: { ...INVOICE, type: 'revenue', index_currency: 'EUR' }, difference: s.difference, script: SCRIPT,
      bookRates: { exchangeRate: 1, eurRate: 116.8 },
    })
    expect(inserted[0].row).toMatchObject({
      tx_subtype: 'expense', cf_type: 'accrual',
      note: 'Kursna razlika po fakturi F-1 — naplaćeno manje nego što je fakturisano (vezano za EUR)',
    })
    expect(inserted[1].table).toBe('invoice_transaction_links')
  })

  it('no difference: nothing is written', async () => {
    const { db, inserted } = fakeDb()
    expect(await postIndexedDifference(db, {
      ...PAIRED, invoice: { ...INVOICE, index_currency: 'EUR' }, difference: null, script: null,
      bookRates: { exchangeRate: 1, eurRate: 117 },
    })).toBeNull()
    expect(inserted).toHaveLength(0)
  })

  it('no template: refuses, writes nothing', async () => {
    const { db, inserted } = fakeDb()
    await expect(postIndexedDifference(db, {
      ...PAIRED, invoice: { ...INVOICE, index_currency: 'EUR' },
      difference: { kind: 'loss', own: 500, linksToInvoice: false, cash: true }, script: null,
      bookRates: { exchangeRate: 1, eurRate: 117 },
    })).rejects.toThrow(NO_TEMPLATE)
    expect(inserted).toHaveLength(0)
  })

  it('names no payment: refuses, writes nothing', async () => {
    const { db, inserted } = fakeDb()
    await expect(postIndexedDifference(db, {
      ...PAIRED, paymentId: '', invoice: { ...INVOICE, index_currency: 'EUR' },
      difference: { kind: 'loss', own: 500, linksToInvoice: false, cash: true }, script: SCRIPT,
      bookRates: { exchangeRate: 1, eurRate: 117 },
    })).rejects.toThrow('ne imenuje plaćanje')
    expect(inserted).toHaveLength(0)
  })

  it('no rate for the payment date: refuses, writes nothing', async () => {
    const { db, inserted } = fakeDb()
    for (const eurRate of [0, NaN, -1]) {
      await expect(postIndexedDifference(db, {
        ...PAIRED, invoice: { ...INVOICE, index_currency: 'EUR' },
        difference: { kind: 'loss', own: 500, linksToInvoice: false, cash: true }, script: SCRIPT,
        bookRates: { exchangeRate: 1, eurRate },
      })).rejects.toThrow(/kurs/i)
    }
    expect(inserted).toHaveLength(0)
  })
})

// ── Entry ───────────────────────────────────────────────────────────────────

describe('the index currency offered', () => {
  it("is EUR, USD, CHF or GBP, never the invoice's own", () => {
    expect(INDEX_CURRENCIES).toEqual(['EUR', 'USD', 'CHF', 'GBP'])
    expect(indexCurrencyOptions('RSD')).toEqual(['EUR', 'USD', 'CHF', 'GBP'])
    expect(indexCurrencyOptions('EUR')).toEqual(['USD', 'CHF', 'GBP'])
    expect(indexCurrencyOptions('USD')).toEqual(['EUR', 'CHF', 'GBP'])
  })

  it('keeps a currency already chosen outside the four, so it shows as what is saved', () => {
    expect(indexCurrencyOptions('RSD', 'AED')).toEqual(['EUR', 'USD', 'CHF', 'GBP', 'AED'])
    expect(indexCurrencyOptions('RSD', 'USD')).toEqual(['EUR', 'USD', 'CHF', 'GBP'])
    expect(indexCurrencyOptions('RSD', '')).toEqual(['EUR', 'USD', 'CHF', 'GBP'])
  })

  it('defaults to EUR, or to USD on a euro invoice', () => {
    expect(defaultIndexCurrency('RSD')).toBe('EUR')
    expect(defaultIndexCurrency('USD')).toBe('EUR')
    expect(defaultIndexCurrency('EUR')).toBe('USD')
  })
})

describe('the index amount', () => {
  it('is proposed as the amount at the invoice-date rate, to the cent, with its sign', () => {
    expect(proposeIndexAmount(117200, 117.2)).toBe(1000)
    expect(proposeIndexAmount(120000, 117.2)).toBe(1023.89)
    expect(proposeIndexAmount(-11720, 117.2)).toBe(-100)
    expect(() => proposeIndexAmount(117200, 0)).toThrow(/kurs/i)
  })

  it('is saved with the sign of the amount, never 0', () => {
    expect(signedIndexAmount(117200, 1000)).toBe(1000)
    expect(signedIndexAmount(117200, -1000)).toBe(1000)
    expect(signedIndexAmount(-11720, 100)).toBe(-100)
    expect(signedIndexAmount(-11720, -100)).toBe(-100)
    expect(signedIndexAmount(117200, 1000.004)).toBe(1000)
    expect(signedIndexAmount(0, 100)).toBeNull()
    expect(signedIndexAmount(117200, 0)).toBeNull()
    expect(signedIndexAmount(117200, NaN)).toBeNull()
    expect(signedIndexAmount(NaN, 100)).toBeNull()
  })
})

describe('the sentences', () => {
  it('say the invoice is treated as not indexed without an amount', () => {
    expect(NO_INDEX_AMOUNT).toBe('Nema iznosa u valuti indeksacije — faktura se vodi kao neindeksirana dok se iznos ne unese.')
  })

  it('say there is no template, in the words the bank paths already use', () => {
    expect(NO_TEMPLATE).toBe('Nema šablona za kursne razlike, pa nema klasifikacije pod kojom bi se ovo proknjižilo.')
  })
})

describe('the "≈ danas" line', () => {
  it('reads as the copy says, in Serbian notation', () => {
    expect(todayLine(1000, 'EUR', 120500, 'RSD', 120.5)).toBe('1.000,00 EUR ≈ 120.500,00 RSD danas (kurs 120,50)')
    // A rate under 10 keeps four places, so a cross rate is not shown as 0,86.
    expect(todayLine(1100, 'USD', 943.26, 'EUR', 0.857508532)).toBe('1.100,00 USD ≈ 943,26 EUR danas (kurs 0,8575)')
    expect(todayLine(-100, 'EUR', -12050, 'RSD', 120.5)).toBe('-100,00 EUR ≈ -12.050,00 RSD danas (kurs 120,50)')
  })

  it('has its sentence for a missing rate', () => {
    expect(RATE_UNAVAILABLE).toBe('Današnji kurs nije dostupan — prikazan je knjiženi iznos.')
  })
})
