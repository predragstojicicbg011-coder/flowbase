// ─── statementLines ─────────────────────────────────────────────────────────
//
// Writing a statement's lines (and, for Halcom, its cover) on a company
// account: `record_statement` (20261130150000). Every row of the statement
// gets a line -- accepted, rejected or waiting -- because the bank moved the
// money whatever the books make of it (the owner's decision). The function
// answers one line id per row, in order: a row whose key is already on the
// account answers its existing line and writes nothing.

import { round2 } from './bookAmounts'
import { isoDate } from './statementLineEdit'
import type { HalcomCover } from './halcomStatement'

export interface StatementLineInput {
  /** The row's import key, unique per account; null for a row without one. */
  key: string | null
  statementNumber: string | null
  /** YYYY-MM-DD */
  date: string
  /** Signed as the bank writes it: + uplata, − isplata. Never zero. */
  amount: number
}

export interface BankCover {
  statementNumber: string
  /** YYYY-MM-DD */
  date: string
  opening: number
  closing: number
  debitTotal: number
  creditTotal: number
  debitCount: number
  creditCount: number
}

/** The bank's signed amount from the two boxes of a row: credit − debit. */
export function signedBankAmount(debit: number | null | undefined, credit: number | null | undefined): number {
  return round2((credit || 0) - (debit || 0))
}

/** A Halcom cover in dinars, under the number the statement is booked at. */
export function coverFromHalcom(cover: HalcomCover, statementNumber: string): BankCover {
  return {
    statementNumber,
    date: isoDate(cover.date),
    opening: cover.openingParas / 100,
    closing: cover.closingParas / 100,
    debitTotal: cover.debitParas / 100,
    creditTotal: cover.creditParas / 100,
    debitCount: cover.debitCount,
    creditCount: cover.creditCount,
  }
}

export async function recordStatement(
  client: { rpc: (fn: string, args: object) => any },
  accountId: string,
  batchId: string,
  lines: StatementLineInput[],
  cover?: BankCover | null,
): Promise<{ ids: string[]; inserted: number }> {
  const { data, error } = await client.rpc('record_statement', {
    p_company_account_id: accountId,
    p_import_batch_id: batchId,
    p_lines: lines.map(l => ({ key: l.key, statement_number: l.statementNumber, date: l.date, amount: l.amount })),
    p_cover: cover ? {
      statement_number: cover.statementNumber,
      date: cover.date,
      opening: cover.opening,
      closing: cover.closing,
      debit_total: cover.debitTotal,
      credit_total: cover.creditTotal,
      debit_count: cover.debitCount,
      credit_count: cover.creditCount,
    } : null,
  })
  if (error) throw new Error(error.message || String(error))
  const ids = data?.ids
  if (!Array.isArray(ids) || ids.length !== lines.length) throw new Error('baza nije vratila redove izvoda')
  return { ids: ids.map(String), inserted: Number(data?.inserted) || 0 }
}

/**
 * Which of these import hashes a booking already carries, in `transactions`
 * or `passthrough`: the row was booked before, so it has its line (or was
 * booked before lines existed) and gets no new one. Read in chunks of a
 * hundred -- a thousand hashes in one `in.()` filter make a URL of over
 * 100 kB. A failed read throws: taking a booked row for a new one would put
 * it on the account a second time.
 */
export async function existingImportHashes(
  client: { from: (t: string) => any },
  hashes: string[],
): Promise<Set<string>> {
  const found = new Set<string>()
  const CHUNK = 100
  for (let i = 0; i < hashes.length; i += CHUNK) {
    const chunk = hashes.slice(i, i + CHUNK)
    const asked = new Set(chunk)
    const answers = await Promise.all(['transactions', 'passthrough'].map(t =>
      client.from(t).select('import_hash').in('import_hash', chunk)))
    for (const { data, error } of answers) {
      if (error) throw new Error(error.message || String(error))
      for (const r of (data || []) as { import_hash: string | null }[]) {
        if (r.import_hash && asked.has(r.import_hash)) found.add(r.import_hash)
      }
    }
  }
  return found
}
