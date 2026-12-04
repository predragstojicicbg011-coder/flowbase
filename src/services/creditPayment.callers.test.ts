import fs from 'fs'
import path from 'path'

/**
 * ─── The dialogs that settle an instalment, and move a line ─────────────────
 *
 * Ported from Mintflow's `creditPaymentCurrency.callers.test.ts` (a486e4a and
 * after). FlowBase's rule is `creditPayment.ts` — a credit is paid in ITS OWN
 * currency, read off the payment's book columns — and `creditPayment.test.ts`
 * proves the rule. This file proves that the places which actually settle an
 * instalment, or move a revolving line, USE it.
 *
 * These are source assertions rather than behaviour assertions, because the
 * behaviour is reachable only through three of the largest components in the
 * codebase. They pin the shape of the regression: a hardcoded currency on a
 * credit-payment leg, a leg booked off the bank line's own figure, or a
 * movement amount in the bank account's money rather than the line's.
 */

/**
 * The three settlers, and how many `creditNote(` calls each is expected to
 * make. The count is the point: a NEW call site has to declare itself here
 * rather than slip in unexamined.
 *
 * THE BANK STATEMENT AND THE TRANSACTION DIALOG MAKE THREE, AND THE THIRD IS
 * DELIBERATE. Two are the principal and interest legs of an instalment. The
 * third is the principal leg of a REPAYMENT ON A REVOLVING LINE, which pays no
 * instalment at all — a facility has no scheduled principal row — so it passes
 * `null` where the others pass an instalment number and the note prints no
 * `#`. The bulk import gains its third with the task that ports the same
 * repayment to it, and moves its count here when it does.
 */
const SETTLERS: [string, number][] = [
  ['src/components/TransactionDialog.tsx', 3],
  ['src/components/BankStatementDialog.tsx', 3],
  ['src/components/BulkImport.tsx', 2],
]

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

/**
 * Every object literal handed to `.insert({` in a file, read by matching
 * braces rather than by a window around a keyword. `${...}` inside a template
 * literal is balanced, so it costs the scan nothing; a brace inside a string
 * would not be, which is what `insert payloads are read, not guessed at` below
 * exists to notice.
 */
function insertPayloads(src: string): string[] {
  const marker = '.insert({'
  const out: string[] = []
  for (let i = src.indexOf(marker); i >= 0; i = src.indexOf(marker, i + 1)) {
    const start = i + marker.length - 1
    let depth = 0
    let j = start
    for (; j < src.length; j++) {
      if (src[j] === '{') depth++
      else if (src[j] === '}') { depth--; if (depth === 0) break }
    }
    out.push(src.slice(start, j + 1))
  }
  return out
}

/** A row classified as a credit instalment's principal or interest. */
const isLeg = (payload: string) => /\.\.\.creditHeads!\.(principal|interest)\b/.test(payload)

describe.each(SETTLERS)('%s', (file, noteCalls) => {
  const src = read(file)

  it('books the legs through the shared rule', () => {
    expect(src).toContain("from '../services/creditPayment'")
    expect(src).toContain('creditLegBooker(')
  })

  it('writes no credit-payment leg in a currency it decided in advance', () => {
    const literal = src.split('\n')
      .map((line, i) => ({ line, i: i + 1 }))
      .filter(({ line }) => /currency:\s*'EUR'/.test(line))
    expect(literal.map(l => `${file}:${l.i} ${l.line.trim()}`)).toEqual([])
  })

  it('writes the credit currency into the note on each leg', () => {
    const calls = src.match(/creditNote\([^)]*\)/g) || []
    expect(calls.length).toBe(noteCalls)
    for (const c of calls) expect(c).toMatch(/,\s*legs\.currency\)$/)
  })

  it('insert payloads are read, not guessed at', () => {
    const payloads = insertPayloads(src)
    expect(payloads.length).toBeGreaterThan(0)
    for (const p of payloads) {
      expect(p.startsWith('{')).toBe(true)
      expect(p.endsWith('}')).toBe(true)
      expect(p.length).toBeLessThan(4000)
    }
  })

  it('writes every credit-payment LEG with pl_impact true, and nothing else', () => {
    // A credit payment's bank line and its legs all carry
    // `type = 'credit_payment'`; `pl_impact` is what tells them apart (the
    // statement reopened leaves the legs out of the grid by it). Held from
    // both ends among the rows written with a LITERAL `type`.
    const payloads = insertPayloads(src)
    const legs = payloads.filter(isLeg)
    expect(legs.length).toBeGreaterThan(0)
    for (const leg of legs) {
      expect(leg).toMatch(/\bpl_impact:\s*true\b/)
      expect(leg).toMatch(/type:\s*'credit_payment'/)
    }
    const claimingTrue = payloads.filter(p =>
      /type:\s*'credit_payment'/.test(p) && /\bpl_impact:\s*true\b/.test(p))
    expect(claimingTrue.length).toBe(legs.length)
    for (const p of claimingTrue) expect(isLeg(p)).toBe(true)
  })
})

describe('a movement on a revolving line', () => {
  it('is priced in the line’s currency by the same rule an instalment is paid by', () => {
    // Review Focus 2: a drawdown or a repayment from an account in another
    // currency is converted, and the bank account's figure is never written
    // as the line's. The statement and the transaction dialog read the line's
    // share off the payment's book columns with `payableInCreditCurrency`,
    // after checking the line's currency. (The bulk import joins this list
    // with the task that ports the movement to it.)
    for (const file of [
      'src/components/BankStatementDialog.tsx',
      'src/components/TransactionDialog.tsx',
    ]) {
      const src = read(file)
      expect(src).toMatch(/payableInCreditCurrency\(\s*checkCreditCurrency\(/)
      // The movement is handed the converted figure, never `amount` as typed.
      expect(src).not.toMatch(/kind:\s*'repay',\s*amount:\s*parseFloat\(/)
    }
  })
})

describe('the rule itself', () => {
  it('fetches the credit currency wherever a credit is listed for payment', () => {
    // A rule asked about a currency that was never selected gets `undefined`
    // and refuses every payment. Every select that feeds a payment picker
    // must carry it.
    const PICKERS = [
      'src/components/useCreditPayment.ts',
      'src/components/BankStatementDialog.tsx',
      'src/components/BulkImport.tsx',
    ]
    for (const file of PICKERS) {
      const src = read(file)
      const selects = src.match(/\.select\('[^']*rate_description[^']*'\)/g) || []
      expect(selects.length).toBeGreaterThan(0)
      for (const s of selects) expect(s).toContain('currency')
    }
  })
})
