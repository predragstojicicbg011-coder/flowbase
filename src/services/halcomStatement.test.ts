import {
  isHalcomLines, isHalcomCover, parseHalcomLines, parseHalcomCover, halcomRows, checkHalcomCover,
  describeHalcomCheck, describeWithoutCover, statementNumberFromFileName, halcomTotals, halcomStatementNumber,
} from './halcomStatement'
import { decodeStatement } from './decodeUpload'
import {
  SAMPLE_LINES, SAMPLE_COVER, SAMPLE_LINE_FILE_NAME, SAMPLE_COVER_FILE_NAME,
  halcomCover, halcomLine, win1250,
} from './halcomStatement.fixture'

const CRLF = SAMPLE_LINES.join('\r\n') + '\r\n'
const LF = SAMPLE_LINES.join('\n')

describe('the fixture', () => {
  it('is built to the layout: 280 characters a line, 147 digits the cover', () => {
    SAMPLE_LINES.forEach(l => expect(l).toHaveLength(280))
    expect(SAMPLE_COVER).toMatch(/^\d{147}$/)
  })
})

describe('detection', () => {
  it('knows a line file, CRLF or LF, with a trailing empty line', () => {
    expect(isHalcomLines(CRLF)).toBe(true)
    expect(isHalcomLines(LF + '\n\n')).toBe(true)
  })

  it('knows a cover, and does not take either for the other', () => {
    expect(isHalcomCover(SAMPLE_COVER + '\r\n')).toBe(true)
    expect(isHalcomCover(CRLF)).toBe(false)
    expect(isHalcomLines(SAMPLE_COVER)).toBe(false)
  })

  it('takes neither a Raiffeisen export nor an empty file', () => {
    const raiffeisen = 'Br. racuna#Datum#Izvod#Valuta\n265-0000000000000-00#10.10.2026#41#RSD'
    expect(isHalcomLines(raiffeisen)).toBe(false)
    expect(isHalcomCover(raiffeisen)).toBe(false)
    expect(isHalcomLines('')).toBe(false)
    expect(isHalcomCover('')).toBe(false)
  })

  it('takes a line with no bank id whose trailing spaces were trimmed', () => {
    const blank = halcomLine({ direction: '1', date: '10.10.26', paras: 100, name: 'BEZ ID', id: '' }).trimEnd()
    expect(blank.length).toBeLessThanOrEqual(240)
    const text = [...SAMPLE_LINES, blank].join(CRLF.slice(-2))
    expect(isHalcomLines(text)).toBe(true)
    const rows = halcomRows(parseHalcomLines(text), '41')
    expect(rows).toHaveLength(4)
    expect(rows[3]).not.toHaveProperty('natural_key')
    expect(rows[3].partner_name).toBe('BEZ ID')
    expect(rows.slice(0, 3).every(r => r.natural_key)).toBe(true)
  })

  it('refuses a line file with one line that is not a record', () => {
    expect(isHalcomLines(CRLF + 'ZBIR\r\n')).toBe(false)
  })
})

describe('parseHalcomLines', () => {
  const [payment, card, receipt] = parseHalcomLines(CRLF)

  it('reads every line, and CRLF and LF alike', () => {
    expect(parseHalcomLines(CRLF)).toHaveLength(3)
    expect(parseHalcomLines(LF)).toEqual(parseHalcomLines(CRLF))
  })

  it('reads a payment field by field', () => {
    expect(payment).toEqual({
      date: '10.10.2026',
      direction: 'debit',
      paras: 120000,
      counterpartyAccount: '160-0000000553857-18',
      counterpartyName: 'ŠUMADIJA ĐURĐEVIĆ DOO',
      purpose: 'PLAĆANJE PO FAKTURI 555',
      model: '97',
      reference: '12-2026-555',
      ownAccount: '170-0000000123456-11',
      transactionId: '9100000000000001',
    })
  })

  it('keeps a card line its own earlier date, and gives it no account and no model', () => {
    expect(card.date).toBe('09.10.2026')
    expect(card.counterpartyAccount).toBe('')
    expect(card.model).toBe('')
    expect(card.reference).toBe('')
    expect(card.counterpartyName).toBe('PUMPA ČAČAK')
    expect(card.purpose).toBe('4111****1111 // GORIVO')
  })

  it('reads a receipt as a credit, and takes the debit side when only that one is filled', () => {
    expect(receipt.direction).toBe('credit')
    expect(receipt.paras).toBe(900000)
    expect(receipt.model).toBe('00')
    expect(receipt.reference).toBe('UG 7/26')
    expect(receipt.counterpartyAccount).toBe('205-0000000009876-54')
  })

  it('never takes the name field at 30 for the counterparty', () => {
    parseHalcomLines(CRLF).forEach(l => expect(l.counterpartyName).not.toMatch(/NASA FIRMA/))
  })

  it('keeps Ć, Č, Š, Ž and Đ through windows-1250', () => {
    const decoded = decodeStatement(win1250(CRLF))
    expect(decoded.encoding).toBe('windows-1250')
    const lines = parseHalcomLines(decoded.text)
    expect(lines.map(l => l.counterpartyName)).toEqual(['ŠUMADIJA ĐURĐEVIĆ DOO', 'PUMPA ČAČAK', 'KUPAC ŽITO DOO'])
    expect(lines[0].purpose).toBe('PLAĆANJE PO FAKTURI 555')
    expect(decoded.text).not.toContain(String.fromCharCode(0xfffd))
  })

  it('still reads a line an editor trimmed of its trailing spaces', () => {
    expect(parseHalcomLines(SAMPLE_LINES.map(l => l.trimEnd()).join('\n'))).toEqual(parseHalcomLines(CRLF))
  })
})

describe('parseHalcomCover', () => {
  it('reads the header', () => {
    expect(parseHalcomCover(SAMPLE_COVER + '\r\n')).toEqual({
      ownAccount: '170-0000000123456-11',
      date: '10.10.2026',
      statementNumber: '41',
      openingParas: 5000000,
      debitCount: 2,
      debitParas: 150000,
      creditCount: 1,
      creditParas: 900000,
      closingParas: 5750000,
    })
  })

  it('is null for anything else', () => {
    expect(parseHalcomCover(CRLF)).toBeNull()
  })
})

describe('statementNumberFromFileName', () => {
  it('takes the number before the timestamp, without its zeros', () => {
    expect(statementNumberFromFileName(SAMPLE_LINE_FILE_NAME)).toBe('41')
    expect(statementNumberFromFileName(SAMPLE_COVER_FILE_NAME)).toBe('41')
    expect(statementNumberFromFileName('izvod.txt')).toBe('')
  })

  it('survives the browser renaming a second download', () => {
    expect(statementNumberFromFileName('170000000012345611_22_0041_20261010184152 (1).txt')).toBe('41')
    expect(statementNumberFromFileName('170000000012345611_22_0041_20261010184152 (2).txt')).toBe('41')
    expect(statementNumberFromFileName('170000000012345611_22_0041_20261010184152_cov (1).txt')).toBe('41')
  })
})

describe('halcomStatementNumber', () => {
  const cover = parseHalcomCover(halcomCover({
    date: '10102026', opening: 0, debitCount: 0, debitParas: 0, creditCount: 0, creditParas: 0, statement: 41,
  }))!

  it("takes the line file's name over the cover", () => {
    expect(halcomStatementNumber('170000000012345611_22_1041_20261010184152.txt', cover)).toBe('1041')
  })

  it('falls back to the cover when the name does not parse', () => {
    expect(halcomStatementNumber('izvod.txt', cover)).toBe('41')
    expect(halcomStatementNumber('izvod.txt', null)).toBe('')
  })
})

describe('halcomRows', () => {
  const rows = halcomRows(parseHalcomLines(CRLF), '41')

  it('maps a payment to an import row', () => {
    expect(rows[0]).toEqual({
      id: 'row_0', source_format: 'halcom', date: '10.10.2026', statement_number: '41', currency: 'RSD',
      debit: 1200, credit: null, partner_name: 'ŠUMADIJA ĐURĐEVIĆ DOO', description: 'PLAĆANJE PO FAKTURI 555',
      reference_number: '12-2026-555', model: '97', account_number: '160-0000000553857-18',
      natural_key: 'halcom:9100000000000001',
    })
  })

  it('puts a receipt on the credit side', () => {
    expect(rows[2].debit).toBeNull()
    expect(rows[2].credit).toBe(9000)
  })

  it('gives every line its own key', () => {
    expect(new Set(rows.map(r => r.natural_key)).size).toBe(3)
  })

  it('gives no key to a line without an id, rather than one key to all of them', () => {
    const blank = halcomLine({ direction: '1', date: '10.10.26', paras: 100, id: '' })
    expect(halcomRows(parseHalcomLines(blank), '41')[0]).not.toHaveProperty('natural_key')
  })
})

describe('checkHalcomCover', () => {
  const lines = parseHalcomLines(CRLF)
  const cover = parseHalcomCover(SAMPLE_COVER)!

  it('agrees when counts and totals match', () => {
    const check = checkHalcomCover(lines, cover)
    expect(check.agrees).toBe(true)
    expect(check.totals).toEqual({ debitCount: 2, debitParas: 150000, creditCount: 1, creditParas: 900000 })
    expect(describeHalcomCheck(check, cover)).toEqual({
      tone: 'ok',
      text: 'Izvod 41 od 10.10.2026: 2 isplate 1.500,00 RSD i 1 uplata 9.000,00 RSD — slaže se sa zbirnim fajlom.',
    })
  })

  it('sums in paras, so a hundred lines of 0,10 are exactly 10,00', () => {
    const tiny = Array.from({ length: 100 }, (_, i) => halcomLine({ direction: '1', date: '10.10.26', paras: 10, id: `7${i}` }))
    expect(halcomTotals(parseHalcomLines(tiny.join('\n'))).debitParas).toBe(1000)
  })

  it('says which count and which total differ', () => {
    const short = checkHalcomCover(lines.slice(1), cover)
    expect(short.agrees).toBe(false)
    expect(short.differences.map(d => d.kind)).toEqual(['debitCount', 'debitParas'])
    expect(describeHalcomCheck(short, cover)).toEqual({
      tone: 'warn',
      text: 'Izvod 41 od 10.10.2026 se ne slaže sa zbirnim fajlom: broj isplata je 1 u fajlu sa stavkama, a 2 u zbirnom fajlu; '
        + 'zbir isplata je 300,00 RSD u fajlu sa stavkama, a 1.500,00 RSD u zbirnom fajlu. '
        + 'Proverite da li su oba fajla sa istog izvoda pre knjiženja.',
    })
  })

  it('catches a total that differs with the counts right', () => {
    const other = parseHalcomCover(halcomCover({
      date: '10102026', opening: 0, debitCount: 2, debitParas: 150000, creditCount: 1, creditParas: 900001, statement: 41,
    }))!
    expect(checkHalcomCover(lines, other).differences).toEqual([{ kind: 'creditParas', lines: 900000, cover: 900001 }])
  })

  it("numbers the statement by the name, and takes the cover's three digits as the same number", () => {
    const check = checkHalcomCover(lines, cover, '170000000012345611_22_1041_20261010184152.txt')
    expect(check.agrees).toBe(true)
    expect(check.statementNumber).toBe('1041')
    expect(describeHalcomCheck(check, cover).text).toMatch(/^Izvod 1041 od 10\.10\.2026: /)
  })

  it('says when the name and the cover number different statements', () => {
    const check = checkHalcomCover(lines, cover, '170000000012345611_22_0042_20261010184152.txt')
    expect(check.differences).toEqual([{ kind: 'statementNumber', lines: '42', cover: '41' }])
    expect(describeHalcomCheck(check, cover).text).toBe(
      'Izvod 42 od 10.10.2026 se ne slaže sa zbirnim fajlom: broj izvoda je 42 u nazivu fajla sa stavkama, a 41 u zbirnom fajlu. '
      + 'Proverite da li su oba fajla sa istog izvoda pre knjiženja.')
  })

  it('catches a cover of another account', () => {
    const other = parseHalcomCover(halcomCover({
      own: '160000000000000099', date: '10102026', opening: 0, debitCount: 2, debitParas: 150000, creditCount: 1, creditParas: 900000, statement: 41,
    }))!
    const check = checkHalcomCover(lines, other)
    expect(check.differences).toEqual([{ kind: 'account', lines: '170-0000000123456-11', cover: '160-0000000000000-99' }])
    expect(describeHalcomCheck(check, other).text).toContain('račun je 170-0000000123456-11 u fajlu sa stavkama, a 160-0000000000000-99 u zbirnom fajlu')
  })
})

describe('describeWithoutCover', () => {
  it('sums the lines and says the check was not done', () => {
    expect(describeWithoutCover(parseHalcomLines(CRLF), '41')).toEqual({
      tone: 'info',
      text: 'Izvod 41: 2 isplate 1.500,00 RSD i 1 uplata 9.000,00 RSD. Provera zbirova nije urađena jer zbirni fajl (_cov.txt) nije dodat.',
    })
  })
})

// A fee the bank charges itself (NAKNADA) names no counterparty: the export
// leaves [0:18] blank, not zeros as on a card payment.
describe('a bank fee line', () => {
  const fee = halcomLine({
    account: ' '.repeat(18), direction: '1', date: '26.11.26', paras: 12345,
    purpose: 'NAKNADA 12345678 AUTO', id: '20261126000001//',
  })

  it('is a line record, and a file of it alone is a line file', () => {
    expect(fee).toHaveLength(280)
    expect(isHalcomLines(fee + '\r\n')).toBe(true)
  })

  it('is read as a debit with no counterparty account', () => {
    const [l] = parseHalcomLines(fee)
    expect(l.direction).toBe('debit')
    expect(l.paras).toBe(12345)
    expect(l.date).toBe('26.11.2026')
    expect(l.counterpartyAccount).toBe('')
    expect(l.purpose).toBe('NAKNADA 12345678 AUTO')
  })

  it('agrees with a cover of one debit', () => {
    const lines = parseHalcomLines(fee)
    const cover = parseHalcomCover(halcomCover({
      date: '26112026', opening: 100000, debitCount: 1, debitParas: 12345,
      creditCount: 0, creditParas: 0, statement: 38,
    }))!
    expect(checkHalcomCover(lines, cover).agrees).toBe(true)
  })

  it('still refuses an account field that is neither 18 digits nor blank', () => {
    const half = halcomLine({ account: '170000000' + ' '.repeat(9), direction: '1', date: '26.11.26', paras: 1, id: 'x' })
    expect(isHalcomLines(half)).toBe(false)
  })
})

// The bank's id is NOT always unique per line: the month-end fees (e-banking
// commission and account maintenance) came on one statement as two lines
// under the same id. One key for both made the second "already imported"
// the moment the first was booked, and it was never posted.
describe('two lines under one bank id', () => {
  const feeLine = (paras: number, purpose: string) => halcomLine({
    account: ' '.repeat(18), direction: '1', date: '30.11.26', paras, purpose, id: '20261130000001//',
  })
  const text = [feeLine(90000, 'PROVIZIJA'), feeLine(45000, 'ODRZAVANJE RACUNA')].join('\r\n')
  const rows = halcomRows(parseHalcomLines(text), '39')

  it('gives each its own key', () => {
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map(r => r.natural_key)).size).toBe(2)
  })

  it('keeps the plain key on the first, so a line already booked under it is still found', () => {
    expect(rows[0].natural_key).toBe('halcom:20261130000001//')
    expect(rows[1].natural_key).toBe('halcom:20261130000001//#2')
  })

  it('gives the same keys when the same file is read again', () => {
    expect(halcomRows(parseHalcomLines(text), '39').map(r => r.natural_key))
      .toEqual(rows.map(r => r.natural_key))
  })

  it('leaves an id that appears once as it was', () => {
    expect(halcomRows(parseHalcomLines(CRLF), '41').map(r => r.natural_key))
      .toEqual(['halcom:9100000000000001', 'halcom:9100000000000002', 'halcom:9100000000000003'])
  })
})
