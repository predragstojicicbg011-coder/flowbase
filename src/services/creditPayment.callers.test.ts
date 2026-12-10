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
 * THE TRANSACTION DIALOG MAKES THREE, AND THE THIRD IS DELIBERATE. Two are
 * the principal and interest legs of an instalment. The third is the principal
 * leg of a REPAYMENT ON A REVOLVING LINE, which pays no instalment at all — a
 * facility has no scheduled principal row — so it passes `null` where the
 * others pass an instalment number and the note prints no `#`. The bulk import
 * makes the same three since the revolving port reached it: the repayment is
 * booked there as the statement books it.
 *
 * THE BANK STATEMENT'S THREE ARE MADE BY `creditPosting` SINCE 2026-12-09
 * (Mintflow 3640dfa), so a row converted into a credit payment is posted by
 * the same code. The statement itself writes none any more — see the test
 * below the lists.
 */
const SETTLERS: [string, number][] = [
  ['src/components/TransactionDialog.tsx', 3],
  ['src/components/BulkImport.tsx', 3],
  ['src/services/creditPosting.ts', 3],
]

/**
 * The dialogs that ask the shared rule for the credit's currency. A list of
 * its own since the statement's legs moved into `creditPosting`: the
 * statement still checks the currency and reads what the line can pay in its
 * pre-flight, and hands the bank line's book columns over; the service is
 * handed them and asks nothing.
 */
const RATE_ASKERS: string[] = [
  'src/components/TransactionDialog.tsx',
  'src/components/BankStatementDialog.tsx',
  'src/components/BulkImport.tsx',
]

/**
 * Every file that touches a credit's currency: the ones that ask the rule and
 * the ones that write the legs, once each. The bank statement converts a
 * repayment into the line's money in its pre-flight even though its legs are
 * written elsewhere, so the guards on a currency decided in advance still
 * read it.
 */
const CURRENCY_TOUCHERS: string[] = Array.from(new Set([...RATE_ASKERS, ...SETTLERS.map(([file]) => file)]))

/** The rule's module, as a dialog imports it and as a service beside it does. */
const RULE_IMPORT = /from '(\.\.\/services\/|\.\/)creditPayment'/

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

/**
 * A row classified as a credit instalment's principal or interest. The
 * dialogs spread `creditHeads!`; `creditPosting` is handed the headings and
 * spreads `creditHeads` without the assertion.
 */
const isLeg = (payload: string) => /\.\.\.creditHeads!?\.(principal|interest)\b/.test(payload)

/**
 * Every object literal that spreads a credit heading, wherever it is written:
 * an `.insert({` payload, or a leg built in a variable first (the transaction
 * dialog's revolving leg is `const legRow = {`). Found from the spread
 * outwards -- back to the brace that opens it, forward to the brace that
 * closes it -- so no leg escapes by not being written inline.
 */
function classifiedLegs(src: string): string[] {
  const out: string[] = []
  const spread = /\.\.\.creditHeads!?\.(principal|interest)\b/g
  for (let m = spread.exec(src); m; m = spread.exec(src)) {
    let depth = 0
    let start = m.index
    for (; start >= 0; start--) {
      if (src[start] === '}') depth++
      else if (src[start] === '{') { if (depth === 0) break; depth-- }
    }
    depth = 0
    let end = start
    for (; end < src.length; end++) {
      if (src[end] === '{') depth++
      else if (src[end] === '}') { depth--; if (depth === 0) break }
    }
    out.push(src.slice(start, end + 1))
  }
  return out
}

describe.each(RATE_ASKERS)('%s', (file) => {
  const src = read(file)

  it('asks the shared rule which currency the credit is in', () => {
    expect(src).toMatch(RULE_IMPORT)
    expect(src).toContain('checkCreditCurrency(')
  })
})

describe.each(CURRENCY_TOUCHERS)('%s', (file) => {
  const src = read(file)

  it('writes no credit-payment leg in a currency it decided in advance', () => {
    const literal = src.split('\n')
      .map((line, i) => ({ line, i: i + 1 }))
      .filter(({ line }) => /currency:\s*'EUR'/.test(line))
    expect(literal.map(l => `${file}:${l.i} ${l.line.trim()}`)).toEqual([])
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
})

describe.each(SETTLERS)('%s', (file, noteCalls) => {
  const src = read(file)

  it('books the legs through the shared rule', () => {
    expect(src).toMatch(RULE_IMPORT)
    expect(src).toContain('creditLegBooker(')
  })

  it('writes the credit currency into the note on each leg', () => {
    const calls = src.match(/creditNote\([^)]*\)/g) || []
    expect(calls.length).toBe(noteCalls)
    for (const c of calls) expect(c).toMatch(/,\s*legs\.currency\)$/)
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

  it('every classified leg names its payment, and the instalment is named last by one checked update', () => {
    // ── WHAT REMOVING A PAYMENT DEPENDS ON (delivery 2) ─────────────────
    //
    // `remove_credit_payment` finds a payment's rows by `credit_payment_id`
    // and takes each instalment leg's own amount off the instalment named in
    // `credit_installment_id` (20261209090000). It REFUSES a payment with a
    // leg whose note is instalment-shaped but whose instalment column is
    // null (20261209100000, ruling P2).
    //
    // RULING T3b: THE INSTALMENT IS NAMED LAST. Every leg names its payment
    // as it is written, and NO leg payload names an instalment: once the
    // instalment is marked, one checked update names it on exactly that
    // instalment's legs. A stop before it leaves the legs unlinked, so the
    // removal refuses and the cascades reset by stamp, as before delivery 2.
    // A leg payload carrying the instalment would undo that.
    const legs = classifiedLegs(src)
    expect(legs.length).toBe(noteCalls)
    let instalmentLegs = 0
    for (const leg of legs) {
      expect(leg.length).toBeLessThan(4000)
      expect(leg).toMatch(/\bcredit_payment_id:/)
      expect(leg).not.toMatch(/\bcredit_installment_id\b/)
      const note = leg.match(/creditNote\([^,]+,[^,]+,\s*([^,]+),/)
      expect(note).not.toBeNull()
      if (note![1].trim() !== 'null') instalmentLegs++
    }
    // The link: one checked update by leg ids, in every file that writes an
    // instalment leg -- which is all three.
    expect(instalmentLegs).toBeGreaterThan(0)
    const links = src.match(
      /\.update\(\{\s*credit_installment_id:\s*instId\s*\}\)\s*\.in\('id',\s*instLegIds\)\s*\.select\('id'\)/g) || []
    expect(links).toHaveLength(1)
    // And nowhere else is the column written.
    expect((src.match(/\bcredit_installment_id:/g) || [])).toHaveLength(1)
  })
})

describe('the bank statement', () => {
  it('posts its credit legs through creditPosting and writes none itself', () => {
    const src = read('src/components/BankStatementDialog.tsx')
    expect(src).toContain("from '../services/creditPosting'")
    expect(src).toContain('postCreditPayment(')
    const payloads = insertPayloads(src)
    expect(payloads.filter(isLeg)).toEqual([])
    // Nor anything else written as a credit payment that claims the P&L.
    expect(payloads.filter(p =>
      /type:\s*'credit_payment'/.test(p) && /\bpl_impact:\s*true\b/.test(p))).toEqual([])
    expect((src.match(/creditNote\(/g) || []).length).toBe(0)
  })
})

describe('the conversion of a saved row', () => {
  it('writes no credit leg itself: the statement service posts them', () => {
    const src = read('src/services/convertToCreditPayment.ts')
    expect(insertPayloads(src).filter(isLeg)).toEqual([])
    expect(src).toContain('postCreditPayment(')
  })
})

describe('a movement on a revolving line', () => {
  it('is priced in the line’s currency by the same rule an instalment is paid by', () => {
    // Review Focus 2: a drawdown or a repayment from an account in another
    // currency is converted, and the bank account's figure is never written
    // as the line's. The statement and the transaction dialog read the line's
    // share off the payment's book columns with `payableInCreditCurrency`,
    // after checking the line's currency, and so does the bulk import.
    for (const file of [
      'src/components/BankStatementDialog.tsx',
      'src/components/TransactionDialog.tsx',
      'src/components/BulkImport.tsx',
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
    //
    // The hook names its columns once (`CREDIT_COLUMNS`, Mintflow delivery 2
    // Task 8: the credit a saved payment paid is read again by id when it is
    // closed), so a select is read as its literal OR as the string constant
    // of this file it names. A select naming anything else cannot be read
    // here and fails, rather than passing unexamined.
    const PICKERS = [
      'src/components/useCreditPayment.ts',
      'src/components/BankStatementDialog.tsx',
      'src/components/BulkImport.tsx',
    ]
    const columnsOf = (src: string, file: string): string[] => {
      const consts = new Map<string, string>()
      for (const m of Array.from(src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*'([^']*)'/g))) consts.set(m[1], m[2])
      const out: string[] = []
      for (const m of Array.from(src.matchAll(/\.select\(\s*(?:'([^']*)'|([A-Za-z_$][\w$]*)\s*\))/g))) {
        if (m[1] !== undefined) { out.push(m[1]); continue }
        const named = consts.get(m[2])
        if (named === undefined) throw new Error(`${file}: .select(${m[2]}) names no string constant of this file`)
        out.push(named)
      }
      return out
    }
    for (const file of PICKERS) {
      const selects = columnsOf(read(file), file).filter(s => s.includes('rate_description'))
      expect(selects.length).toBeGreaterThan(0)
      for (const s of selects) expect(s).toContain('currency')
    }
    // The hook's credit list and its read of a closed credit both go through
    // the constant, so the constant is what carries the currency.
    const hook = read('src/components/useCreditPayment.ts')
    expect(hook.match(/\.from\('credits'\)\.select\(CREDIT_COLUMNS\)/g)).toHaveLength(2)
    expect(hook).not.toMatch(/\.from\('credits'\)\.select\((?!CREDIT_COLUMNS\))/)
  })
})
