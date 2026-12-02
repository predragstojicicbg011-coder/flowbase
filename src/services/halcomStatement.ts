// ─── halcomStatement ────────────────────────────────────────────────────────
//
// A statement exported from Hal E-Bank (Halcom). One statement is TWO text
// files, exported together:
//
//   <account>_<..>_<NNNN>_<timestamp>.txt      one fixed-width line per
//                                             transaction, 280 characters
//   <the same name>_cov.txt                   one line, the statement header
//
// Both are windows-1250 with CRLF; decoding is decodeStatement's job, so this
// module only ever sees text.
//
// THE LINE FILE (0-based character offsets, end exclusive):
//
//   [0:18]    counterparty account, 18 digits; all zeros on a card payment,
//             blank on a fee the bank charges itself (NAKNADA)
//   [18]      direction: '1' debit (isplata), '2' credit (uplata)
//   [20:28]   date, dd.mm.yy — the line's own date, which on a card payment
//             can be earlier than the statement's
//   [30:65]   a name field that is NOT reliably the counterparty
//   [66:72]   date, ddmmyy
//   [72:90]   our own account
//   [90:105]  amount in paras, 15 digits
//   [106:109] payment code (blank on card lines)
//   [111:113] debit-side model,  [113:135] debit-side reference
//   [135:137] credit-side model, [137:159] credit-side reference
//   [159:195] purpose
//   [205:240] counterparty name
//   [240:]    the bank's transaction id; nearly always one per line, but the
//             month-end fees came as two lines under one (see halcomRows)
//
// THE COVER FILE (one line of 147 digits):
//
//   [0:2]     record kind
//   [2:20]    our own account
//   [20:28]   statement date, ddmmyyyy
//   [28:36]   a second date (a placeholder in the exports seen)
//   [36:54]   opening balance, paras
//   [54:60]   number of debits      [60:78]   total of debits, paras
//   [78:84]   number of credits     [84:102]  total of credits, paras
//   [102:120] closing balance, paras
//   [144:147] statement number, last three digits — a cross-check of the
//             four-digit number in the line file's name, which is the one
//             booked (halcomStatementNumber)
//
// The cover's offsets were derived from its arithmetic: its counts and totals
// equal the sums of the line file, and opening − debits + credits = closing.
//
// MONEY IS PARAS, integers, end to end. Totals are compared as integers and a
// float appears only where a row hands its amount to the import.

import { formatAccount } from './bankCodes'
import { fmtRSD } from '../utils/formatters'
import { countOf } from '../utils/plural'

/** One transaction line of the line file. */
export interface HalcomLine {
  /** dd.mm.yyyy, the line's own date. */
  date: string
  direction: 'debit' | 'credit'
  /** The amount in paras: an integer. */
  paras: number
  /** Formatted 3-13-2; '' on a card payment (an all-zero account). */
  counterpartyAccount: string
  counterpartyName: string
  purpose: string
  model: string
  reference: string
  ownAccount: string
  /** The bank's own id of the line: what makes a re-import a duplicate. Not always unique (see halcomRows). */
  transactionId: string
}

/** The statement header in the `_cov` file. */
export interface HalcomCover {
  ownAccount: string
  /** dd.mm.yyyy */
  date: string
  statementNumber: string
  openingParas: number
  debitCount: number
  debitParas: number
  creditCount: number
  creditParas: number
  closingParas: number
}

/** The shape BulkImport's rows take, for this source. */
export interface HalcomRow {
  id: string
  source_format: 'halcom'
  date: string
  statement_number: string
  currency: string
  debit: number | null
  credit: number | null
  partner_name: string
  description: string
  reference_number: string
  model: string
  account_number: string
  /** Absent when a line carries no id: the import then keys it by its place in the file. */
  natural_key?: string
}

const LINE = /^(?:\d{18}| {18})[12]\d\d\d\.\d\d\.\d\d/
const COVER = /^\d{147}$/

/** The non-empty lines of a text, CRLF or LF, without their line ends. */
function textLines(text: string): string[] {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text   // a byte order mark
  return body.split(/\r?\n/).map(l => l.replace(/\r$/, '')).filter(l => l.trim() !== '')
}

function isLineRecord(l: string): boolean {
  // Only the fixed digits are required: account, direction, date, the
  // second date, our account and the amount, all before 105. Everything
  // after may be blank, and a line an editor trimmed of its trailing spaces
  // may end anywhere from there on — even with no bank id at 240, in which
  // case the line simply has no natural key.
  return LINE.test(l) && /^\d{39}$/.test(l.slice(66, 105))
}

/** Whether the text is a Halcom line file: every line a transaction record. */
export function isHalcomLines(text: string): boolean {
  const lines = textLines(text)
  return lines.length > 0 && lines.every(isLineRecord)
}

/** Whether the text is a Halcom cover (`_cov`) file: one line of 147 digits. */
export function isHalcomCover(text: string): boolean {
  const lines = textLines(text)
  return lines.length === 1 && COVER.test(lines[0].trimEnd())
}

/**
 * A field of digits as a number; NaN for anything else. Stricter than
 * parseInt, which would read a field cut one place off as the same number.
 */
function digitsOnly(field: string): number {
  return /^\d+$/.test(field) ? parseInt(field, 10) : NaN
}

/** dd.mm.yy → dd.mm.20yy, the form the import's dates take. */
function fullYear(ddmmyy: string): string {
  const [d, m, y] = ddmmyy.split('.')
  return `${d}.${m}.20${y}`
}

/** An account as the partner accounts store it; an all-zero one is none. */
function account(raw: string): string {
  const digits = raw.trim()
  return /^0*$/.test(digits) ? '' : formatAccount(digits)
}

/** A model is two digits; the exports write '0' where there is none. */
function model(raw: string): string {
  const m = raw.trim()
  return /^\d{2}$/.test(m) ? m : ''
}

/** The transaction lines of a Halcom line file; lines that are not records are skipped. */
export function parseHalcomLines(text: string): HalcomLine[] {
  return textLines(text).filter(isLineRecord).map(l => {
    // The credit side is where our payments carry the payee's reference,
    // and it is the side the domestic export prefers too; the debit side
    // is the fallback for a line that filled only that one.
    const creditRef = l.slice(137, 159).trim()
    const debitRef = l.slice(113, 135).trim()
    const useCredit = creditRef !== '' || debitRef === ''
    return {
      date: fullYear(l.slice(20, 28)),
      direction: l[18] === '1' ? 'debit' : 'credit',
      paras: digitsOnly(l.slice(90, 105)),
      counterpartyAccount: account(l.slice(0, 18)),
      counterpartyName: l.slice(205, 240).trim(),
      purpose: l.slice(159, 195).trim(),
      model: useCredit ? (creditRef ? model(l.slice(135, 137)) : '') : model(l.slice(111, 113)),
      reference: useCredit ? creditRef : debitRef,
      ownAccount: account(l.slice(72, 90)),
      transactionId: l.slice(240).trim(),
    }
  })
}

/** The cover's header, or null when the text is not a cover. */
export function parseHalcomCover(text: string): HalcomCover | null {
  if (!isHalcomCover(text)) return null
  const c = textLines(text)[0].trimEnd()
  const n = (a: number, b: number) => digitsOnly(c.slice(a, b))
  return {
    ownAccount: account(c.slice(2, 20)),
    date: `${c.slice(20, 22)}.${c.slice(22, 24)}.${c.slice(24, 28)}`,
    statementNumber: String(n(144, 147)),
    openingParas: n(36, 54),
    debitCount: n(54, 60),
    debitParas: n(60, 78),
    creditCount: n(78, 84),
    creditParas: n(84, 102),
    closingParas: n(102, 120),
  }
}

/**
 * The statement number in a line file's name (`…_0041_20261010184152.txt` →
 * '41'), or ''. A browser that already holds a file of the name saves the
 * next one as `… (1).txt`, `… (2).txt`; that suffix is not part of the name.
 */
export function statementNumberFromFileName(fileName: string): string {
  const m = /_(\d{1,6})_\d{14}(?:_cov)?(?:\s*\(\d+\))?\.txt$/i.exec(fileName.trim())
  return m ? String(parseInt(m[1], 10)) : ''
}

/**
 * The number the statement is booked under. The line file's name wins: it
 * names the very file being booked, in four digits, where the cover keeps
 * only three. The cover's number is the fallback for a renamed file.
 */
export function halcomStatementNumber(lineFileName: string, cover: HalcomCover | null): string {
  return statementNumberFromFileName(lineFileName) || cover?.statementNumber || ''
}

/**
 * The lines as the import's rows.
 *
 * A line's key is the bank's id of it — but the bank does not always give
 * each line its own: the month-end fees came as two lines under one id. The
 * first line with an id keeps the plain key, so a line already booked under
 * it is still recognised; the second gets `#2`, the third `#3`. The file's
 * order is the bank's, so the same file always gets the same keys.
 */
export function halcomRows(lines: HalcomLine[], statementNumber: string): HalcomRow[] {
  const seen = new Map<string, number>()
  const keyOf = (id: string): string => {
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    return n === 1 ? `halcom:${id}` : `halcom:${id}#${n}`
  }
  return lines.map((l, index) => ({
    id: `row_${index}`,
    source_format: 'halcom',
    date: l.date,
    statement_number: statementNumber,
    currency: 'RSD',
    debit: l.direction === 'debit' ? l.paras / 100 : null,
    credit: l.direction === 'credit' ? l.paras / 100 : null,
    partner_name: l.counterpartyName,
    description: l.purpose,
    reference_number: l.reference,
    model: l.model,
    account_number: l.counterpartyAccount,
    ...(l.transactionId ? { natural_key: keyOf(l.transactionId) } : {}),
  }))
}

/** Counts and totals of the line file, in paras. */
export interface HalcomTotals {
  debitCount: number
  debitParas: number
  creditCount: number
  creditParas: number
}

export function halcomTotals(lines: HalcomLine[]): HalcomTotals {
  const t: HalcomTotals = { debitCount: 0, debitParas: 0, creditCount: 0, creditParas: 0 }
  for (const l of lines) {
    if (l.direction === 'debit') { t.debitCount += 1; t.debitParas += l.paras }
    else { t.creditCount += 1; t.creditParas += l.paras }
  }
  return t
}

/** One way the line file and the cover disagree. */
export type HalcomDifference =
  | { kind: 'statementNumber'; lines: string; cover: string }
  | { kind: 'account'; lines: string; cover: string }
  | { kind: 'debitCount' | 'creditCount'; lines: number; cover: number }
  | { kind: 'debitParas' | 'creditParas'; lines: number; cover: number }

export interface HalcomCheck {
  agrees: boolean
  /** The number the statement is booked under (halcomStatementNumber). */
  statementNumber: string
  totals: HalcomTotals
  differences: HalcomDifference[]
}

/**
 * Whether the line file adds up to what its cover says, and whether the
 * number in its name is the cover's. The cover keeps the last three digits
 * only, so the two are compared modulo 1000.
 */
export function checkHalcomCover(lines: HalcomLine[], cover: HalcomCover, lineFileName = ''): HalcomCheck {
  const totals = halcomTotals(lines)
  const differences: HalcomDifference[] = []
  const fromName = statementNumberFromFileName(lineFileName)
  if (fromName && Number(fromName) % 1000 !== Number(cover.statementNumber) % 1000) {
    differences.push({ kind: 'statementNumber', lines: fromName, cover: cover.statementNumber })
  }
  const own = Array.from(new Set(lines.map(l => l.ownAccount).filter(Boolean)))
  const strange = own.find(a => a !== cover.ownAccount)
  if (strange !== undefined) differences.push({ kind: 'account', lines: strange, cover: cover.ownAccount })
  if (totals.debitCount !== cover.debitCount) differences.push({ kind: 'debitCount', lines: totals.debitCount, cover: cover.debitCount })
  if (totals.debitParas !== cover.debitParas) differences.push({ kind: 'debitParas', lines: totals.debitParas, cover: cover.debitParas })
  if (totals.creditCount !== cover.creditCount) differences.push({ kind: 'creditCount', lines: totals.creditCount, cover: cover.creditCount })
  if (totals.creditParas !== cover.creditParas) differences.push({ kind: 'creditParas', lines: totals.creditParas, cover: cover.creditParas })
  return {
    agrees: differences.length === 0,
    statementNumber: fromName || cover.statementNumber,
    totals,
    differences,
  }
}

const rsd = (paras: number) => fmtRSD(paras / 100)
const debits = (n: number) => countOf(n, 'isplata', 'isplate', 'isplata')
const credits = (n: number) => countOf(n, 'uplata', 'uplate', 'uplata')

/** „15 isplata 1.234,56 RSD i 2 uplate 7.890,12 RSD“ */
function summary(t: HalcomTotals): string {
  return `${debits(t.debitCount)} ${rsd(t.debitParas)} i ${credits(t.creditCount)} ${rsd(t.creditParas)}`
}

function differenceText(d: HalcomDifference): string {
  switch (d.kind) {
    case 'statementNumber': return `broj izvoda je ${d.lines} u nazivu fajla sa stavkama, a ${d.cover} u zbirnom fajlu`
    case 'account': return `račun je ${d.lines} u fajlu sa stavkama, a ${d.cover} u zbirnom fajlu`
    case 'debitCount': return `broj isplata je ${d.lines} u fajlu sa stavkama, a ${d.cover} u zbirnom fajlu`
    case 'creditCount': return `broj uplata je ${d.lines} u fajlu sa stavkama, a ${d.cover} u zbirnom fajlu`
    case 'debitParas': return `zbir isplata je ${rsd(d.lines)} u fajlu sa stavkama, a ${rsd(d.cover)} u zbirnom fajlu`
    case 'creditParas': return `zbir uplata je ${rsd(d.lines)} u fajlu sa stavkama, a ${rsd(d.cover)} u zbirnom fajlu`
  }
}

/** What the import says above the rows of a Halcom statement. */
export interface HalcomNote {
  tone: 'ok' | 'warn' | 'info'
  text: string
}

/** The sentence for a line file checked against its cover. */
export function describeHalcomCheck(check: HalcomCheck, cover: HalcomCover): HalcomNote {
  const head = `Izvod ${check.statementNumber} od ${cover.date}`
  if (check.agrees) {
    return { tone: 'ok', text: `${head}: ${summary(check.totals)} — slaže se sa zbirnim fajlom.` }
  }
  return {
    tone: 'warn',
    text: `${head} se ne slaže sa zbirnim fajlom: ${check.differences.map(differenceText).join('; ')}. `
      + 'Proverite da li su oba fajla sa istog izvoda pre knjiženja.',
  }
}

/** The sentence for a line file imported without its cover. */
export function describeWithoutCover(lines: HalcomLine[], statementNumber: string): HalcomNote {
  const head = statementNumber ? `Izvod ${statementNumber}` : 'Izvod'
  return {
    tone: 'info',
    text: `${head}: ${summary(halcomTotals(lines))}. Provera zbirova nije urađena jer zbirni fajl (_cov.txt) nije dodat.`,
  }
}

/** The refusal for a cover added without its line file. */
export const HALCOM_COVER_ALONE =
  'Ovo je zbirni fajl izvoda (_cov.txt) i u njemu nema stavki. Dodajte i fajl sa stavkama (isti naziv, bez _cov) — možete izabrati oba fajla odjednom.'

/** The refusal for files that are not one statement. */
export const ONE_FILE_ONLY =
  'Izaberite jedan fajl. Dva fajla se dodaju zajedno samo za izvod iz Halcom-a: fajl sa stavkama i zbirni fajl (_cov.txt).'
