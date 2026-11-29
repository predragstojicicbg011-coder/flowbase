// Invented Halcom (Hal E-Bank) statement files for tests, built to the real
// layout: each field written at its offset, the rest spaces. Every name,
// account, amount and reference here is made up.

export const OWN_ACCOUNT = '170000000012345611'
export const OWN_NAME = 'NASA FIRMA DOO BEOGRAD'

export interface LineFields {
  account?: string          // 18 digits; all zeros on a card payment
  direction: '1' | '2'      // '1' debit, '2' credit
  date: string              // dd.mm.yy
  paras: number
  code?: string
  debitModel?: string
  debitRef?: string
  creditModel?: string
  creditRef?: string
  purpose?: string
  name?: string             // counterparty, [205:240]
  id: string                // the bank's transaction id, [240:]
  own?: string
}

function put(chars: string[], at: number, value: string, width: number) {
  const v = value.slice(0, width)
  for (let i = 0; i < v.length; i++) chars[at + i] = v[i]
}

/** One 280-character line of the line file. */
export function halcomLine(f: LineFields): string {
  const c = Array<string>(280).fill(' ')
  put(c, 0, f.account ?? '0'.repeat(18), 18)
  put(c, 18, f.direction, 1)
  put(c, 19, '0', 1)
  put(c, 20, f.date, 8)
  put(c, 30, `"${OWN_NAME}"`, 35)
  put(c, 66, f.date.replace(/\./g, ''), 6)
  put(c, 72, f.own ?? OWN_ACCOUNT, 18)
  put(c, 90, String(f.paras).padStart(15, '0'), 15)
  put(c, 106, f.code ?? '', 3)
  put(c, 111, f.debitModel ?? '0', 2)
  put(c, 113, f.debitRef ?? '', 22)
  put(c, 135, f.creditModel ?? '0', 2)
  put(c, 137, f.creditRef ?? '', 22)
  put(c, 159, f.purpose ?? '', 36)
  put(c, 205, f.name ?? '', 35)
  put(c, 240, f.id, 40)
  return c.join('')
}

export interface CoverFields {
  own?: string
  date: string              // ddmmyyyy
  opening: number
  debitCount: number
  debitParas: number
  creditCount: number
  creditParas: number
  statement: number
}

const digits = (n: number, width: number) => String(n).padStart(width, '0')

/** The one 147-digit line of the `_cov` file. */
export function halcomCover(f: CoverFields): string {
  const closing = f.opening - f.debitParas + f.creditParas
  return '01' + (f.own ?? OWN_ACCOUNT) + f.date + '01011970'
    + digits(f.opening, 18)
    + digits(f.debitCount, 6) + digits(f.debitParas, 18)
    + digits(f.creditCount, 6) + digits(f.creditParas, 18)
    + digits(closing, 18) + '0'.repeat(24) + digits(f.statement, 3)
}

const WIN1250: Record<string, number> = {
  'Ć': 0xc6, 'Č': 0xc8, 'Š': 0x8a, 'Ž': 0x8e, 'Đ': 0xd0,
  'ć': 0xe6, 'č': 0xe8, 'š': 0x9a, 'ž': 0x9e, 'đ': 0xf0,
}

/** The text in windows-1250 bytes, as Hal E-Bank writes it. */
export function win1250(text: string): Uint8Array {
  return Uint8Array.from(Array.from(text), ch => {
    const code = ch.charCodeAt(0)
    if (code < 0x80) return code
    const b = WIN1250[ch]
    if (b === undefined) throw new Error(`no windows-1250 byte for ${ch}`)
    return b
  })
}

/** A statement of three lines — a payment, a card payment, a receipt — and its cover. */
export const SAMPLE_LINES = [
  halcomLine({
    account: '160000000055385718', direction: '1', date: '10.10.26', paras: 120000, code: '221',
    creditModel: '97', creditRef: '12-2026-555', purpose: 'PLAĆANJE PO FAKTURI 555', name: 'ŠUMADIJA ĐURĐEVIĆ DOO', id: '9100000000000001',
  }),
  halcomLine({
    direction: '1', date: '09.10.26', paras: 30000, purpose: '4111****1111 // GORIVO', name: 'PUMPA ČAČAK', id: '9100000000000002',
  }),
  halcomLine({
    account: '205000000000987654', direction: '2', date: '10.10.26', paras: 900000, code: '289',
    debitModel: '00', debitRef: 'UG 7/26', purpose: 'UPLATA PO UGOVORU', name: 'KUPAC ŽITO DOO', id: '9100000000000003',
  }),
]

export const SAMPLE_COVER = halcomCover({
  date: '10102026', opening: 5000000, debitCount: 2, debitParas: 150000, creditCount: 1, creditParas: 900000, statement: 41,
})

export const SAMPLE_LINE_FILE_NAME = `${OWN_ACCOUNT}_22_0041_20261010184152.txt`
export const SAMPLE_COVER_FILE_NAME = `${OWN_ACCOUNT}_22_0041_20261010184152_cov.txt`
