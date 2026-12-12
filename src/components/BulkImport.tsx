import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { supabase } from '../supabase'
import { PAYABLE_TYPES } from '../services/documentType'
import {
  editedAmounts, amountText, correctLine, isoDate,
} from '../services/statementLineEdit'
import {
  gatherDeletion, deletionWarning, deletionSummary, deleteStatementBatch, movedLinesAfterTakeBack,
} from '../services/statementDelete'
import { matchesAmount } from '../services/amountSearch'
import { useCompanies } from '../contexts/CompaniesContext'
import InlineCategoryAdd from './InlineCategoryAdd'
import * as XLSX from 'xlsx'
import {
  bookAmounts, getBookRates, partBookAmounts, partFromRsd, round2,
  type BookAmounts, type BookRates,
} from '../services/bookAmounts'
import { fmtMoney, fmtNum, fmtRSD } from '../utils/formatters'
import { importRowHash } from '../utils/importHash'
import PartnerDialog from './PartnerDialog'
import CreditInstallmentSelector from './CreditInstallmentSelector'
import { DIALOG } from './dialogTheme'
import IconPicker from './IconPicker'
import SearchableSelect from './SearchableSelect'
import { REVENUE_STREAM, REVENUE_STREAMS } from '../services/revenueStreams'
import { decodeStatement, hasLostCharacters } from '../services/decodeUpload'
import {
  isHalcomLines, isHalcomCover, parseHalcomLines, parseHalcomCover, halcomRows, checkHalcomCover,
  describeHalcomCheck, describeWithoutCover, halcomStatementNumber,
  HALCOM_COVER_ALONE, ONE_FILE_ONLY, type HalcomNote,
} from '../services/halcomStatement'
import { differenceFor, entryNote, isBookable } from '../services/currencyDifference'
import {
  settlesAsIndexed, paymentDateRates, settleIndexedPart, remainingIndexOf, postIndexedPart,
  rateRefusal, templateRefusal, type PaymentRates, type IndexedPart,
} from '../services/indexedPayment'
import {
  ADVANCE_BADGE_STYLE, ADVANCE_LABEL, doubleCountHint, effectiveAdvance, receiptShape, whyAdvanceNotSavable,
} from '../services/advanceReceipt'
import {
  describeMismatches, mismatches, type Expectation, type Settlement,
} from '../services/settlementCheck'
import {
  fetchScripts, saveScript, removeScript, orderedForDifference, findCurrencyDifference,
} from '../services/quickFillStore'
import { formatMoney, toOwn, toRsd } from '../services/allocationDisplay'
import SplitEditor from './SplitEditor'
import ProjectSelect from './ProjectSelect'
import { projectIdFromInput, projectIdToInput } from '../services/projects'
import {
  whySplitNotSavable, classificationFromSplit, splitProjectChange, type SplitLine,
} from '../services/expenseSplit'
import { saveSplits } from '../services/saveSplits'
import {
  isRefundLine, bookedSign, booked, bookedAmounts, refundSplitLines,
  REFUND_TAG, REFUND_LINE_NOTE, REFUND_ONE_TIME_NOTE, REFUND_CASH_FLOW,
} from '../services/refund'
import { linkAmountsFromOwn } from '../services/invoiceLinks'
import { outstandingOwn, settledStatus, settlementFor, owedAmount } from '../services/settleInvoice'
import {
  claimNotice, freeForRow, isHiddenForRow, type ClaimRow, type OpenInvoice,
} from '../services/invoiceClaims'
import { creditLegsFrom, creditNote, allocatePayment, type CreditLegs } from '../services/creditClassification'
import {
  bookedLegsReader, instalmentDues, splitAsBefore, splitAsBeforeNote,
} from '../services/creditInstalmentDues'
import { CREDIT_ROLES } from '../services/systemCategories'
import { useSystemCategories } from '../contexts/SystemCategoriesContext'
import SystemCategoryNotice from './SystemCategoryNotice'
import {
  creditLegBooker, checkCreditCurrency, payableInCreditCurrency, UnsupportedCreditCurrencyError,
} from '../services/creditPayment'
import { recordCreditMovement, sayWhatTheScheduleDid, sayWhatTheScheduleWrote } from '../services/recordCreditMovement'
import {
  refuseMovement, refuseUnopenedLine, identicalMovements, revolvingLineLabel, type CreditMovement,
} from '../services/creditMovements'
import { closeCreditIfSettled } from '../services/closeCreditIfSettled'
import { CreditDialog, type CreatedLine } from './CreditDialog'
import { fmtDate } from './RevolvingCredits'
import { fetchAllPartners } from '../services/allPartners'
import { countOf } from '../utils/plural'
import { fetchAllPages, fetchByIds } from '../utils/fetchAllPages'
import { matchOpenInvoice, classifyFromHistory, hasOpenBill, type PastBooking } from '../services/statementRecognition'
import { loadBooksStart, srDate } from '../services/sef/archiveClient'
import { loadPreBooksCandidates, matchPreBooks, PRE_BOOKS_TEXT, type PreBooksCandidate } from '../services/sef/preBooks'
import {
  PRE_BOOKS_PICK_TEXT, bookPreBooksPicks, filterPreBooks, preBooksAsInvoice, preBooksKey, preBooksListKey,
  type PreBooksPick,
} from '../services/sef/preBooksPick'
import { loadCompanyAccounts, type CompanyAccount } from '../services/companyAccounts'
import {
  accountsOfBank, chooseStatementAccount, preselectAccount, statementCurrencyOf, STATEMENT_ACCOUNT_TEXT,
  type StatementTarget,
} from '../services/statementAccount'
import { coverFromHalcom, recordStatement, signedBankAmount, type BankCover } from '../services/statementLines'
import {
  notRecorded, PARTIAL_RECORDED, partialNote, partialNotRecorded, withoutStop, withStop, writtenOnAccount,
} from '../services/statementPostText'
import { formatAccount } from '../services/bankCodes'
import { canonicalAccount, sameAccountNumber, defaultAccount, accountSuffix } from '../services/partnerAccountChoice'

// credit payment P&L logic is inline

interface Props {
  onClose: () => void
  onImported: () => void
  /**
   * Hand a past import to the statement editor, which is where a posted
   * statement is changed. Absent, the Edit buttons are not offered at all
   * rather than offered and dead.
   */
  onEditStatement?: (log: any) => void
}

interface ParsedRow {
  id: string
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
  source_format: 'raiffeisen' | 'truist' | 'boa' | 'amex' | 'wio' | 'paypal' | 'halcom'
  /**
   * Stabilan prirodni kljuc iz sadrzaja reda, kad izvor ima nesto sto
   * jednoznacno identifikuje stavku i ne mijenja se izmedju exporta.
   *
   * Bez ovoga se otisak racuna i iz REDNOG BROJA reda u fajlu, sto je tacno
   * za bankovni izvod (dvije iste provizije istog dana moraju obje proci),
   * ali pogresno za izvore gdje je svaki export nova lista sa novim redovima
   * na vrhu: ista stavka bi dobila drugi redni broj i bila uvezena ponovo.
   */
  natural_key?: string
}

/**
 * What the import recognised on a row by itself (statementRecognition), and
 * why. Sure or not, the row waits for the person importing to accept it.
 */
interface Recognition {
  /** Rules that were right every time on the history; otherwise "to be checked". */
  sure: boolean
  /** "Faktura F-12 · poziv na broj", "Kao prethodnih 4 plaćanja", … */
  label: string
}

type RowStatus = 'pending' | 'accepted' | 'rejected'

interface ImportRow {
  parsed: ParsedRow
  recognition: Recognition | null
  status: RowStatus
  override_tx_type: 'direct' | 'invoice_payment' | 'passthrough' | 'credit_payment'
  override_tx_subtype: 'expense' | 'revenue'
  override_pt_direction: 'in' | 'out'
  override_pt_period: string
  override_payment_method: string
  override_linked_invoice_id: string
  override_linked_invoice_ids: string[]
  /**
   * A SEF invoice from before books start this row closes, instead of the
   * regular ones above (never both). Booked as a late opening-balance invoice
   * when the import is posted; the payment is then linked to it like to any
   * invoice. Recognition only proposes one: it is never accepted by itself.
   */
  override_pre_books: PreBooksCandidate | null
  /**
   * How recognition classified the row before it proposed the pre-books
   * invoice (the partner's history, or nothing): put back when the proposal
   * is removed, so the row is not left a bare payment of no invoice.
   */
  override_before_pre_books: Partial<ImportRow> | null
  /** Book the leftover as a currency difference when this row is posted. */
  override_fx_book: boolean
  override_fx_script_id: string
  /**
   * The costs this one line is made of, where it is more than one.
   *
   * On the row, beside every other override, because that is what a row of
   * this table is: everything the import knows about one bank line. Empty
   * means a single expense, classified by the overrides below.
   */
  override_pl_splits: SplitLine[]
  override_pl_category_id: string
  override_pl_category_name: string
  override_pl_subcategory_id: string
  override_pl_subcategory_name: string
  override_department_id: string
  override_department_name: string
  override_revenue_stream: string
  /** The line's project: an id, or '' for company overhead. '' while split. */
  override_project_id: string
  override_cf_type: string
  override_cf_frequency: string
  override_cf_next_month_est: string
  override_partner_id: string
  override_partner_name: string
  override_note: string
  override_credit_id: string
  override_installment_ids: string[]
  /**
   * The revolving line this inflow was drawn on, or '' when it is not a
   * drawdown. Only counts on a Direct revenue row on the loan stream
   * ('Krediti') — see `drawdownOf`.
   */
  override_drawdown_credit_id: string
  /** An advance received (avans): kept only while the row is a direct revenue receipt. */
  override_is_advance: boolean
  /** Otisak reda, racunat pri parsiranju nad PUNOM listom. */
  import_hash: string
  /** Isti otisak vec postoji u bazi — red je uvezen ranije. */
  already_imported: boolean
}

const PAYMENT_METHODS = ['Wire transfer', 'ACH transfer', 'Cash', 'Check', 'Credit card', 'Direct debit', 'Other']
/** Display labels for the stored payment-method keys. */
const PAYMENT_METHOD_LABEL: Record<string, string> = {
  'Wire transfer': 'Bankovni transfer', 'ACH transfer': 'ACH transfer', Cash: 'Gotovina', Check: 'Ček',
  'Credit card': 'Kreditna kartica', 'Direct debit': 'Direktno zaduženje', Other: 'Ostalo',
}

function detectFormat(content: string, fileName: string): 'raiffeisen' | 'truist' | 'boa' | 'amex' | 'wio' | 'paypal' | 'halcom' | 'halcom_cover' | 'unknown' {
  if (fileName.toLowerCase().endsWith('.xlsx') || fileName.toLowerCase().endsWith('.xls')) return 'amex'
  // Fixed-width digits first: no other format's first line is all digits
  // where these are, and the checks below look only at the first line.
  if (isHalcomCover(content)) return 'halcom_cover'
  if (isHalcomLines(content)) return 'halcom'
  const firstLine = content.replace(/^\uFEFF/, '').split('\n')[0] || ''
  if (firstLine.includes('Account name') && firstLine.includes('Account IBAN') && firstLine.includes('Transaction type')) return 'wio'
  if (firstLine.includes('Br. ra') || firstLine.includes('Datum obrade') || firstLine.startsWith('265-') || firstLine.startsWith('160-') || firstLine.startsWith('170-')) return 'raiffeisen'
  if (firstLine.includes('Posted Date') && firstLine.includes('Transaction Date') && firstLine.includes('Merchant name')) return 'truist'
  if (firstLine.includes('Description') && firstLine.includes('Summary Amt')) return 'boa'
  if (firstLine.includes('Transaction ID') && firstLine.includes('Balance Impact') && firstLine.includes('From Email Address')) return 'paypal'
  return 'unknown'
}

function parseRaiffeisen(content: string): ParsedRow[] {
  const lines = content.split('\n').filter(l => l.trim())
  if (lines.length < 2) return []
  const rows: ParsedRow[] = []
  lines.slice(1).forEach((line, index) => {
    if (!line.trim()) return
    const cols = line.split('#')
    if (cols.length < 13) return
    const parseAmt = (s: string): number | null => {
      if (!s || !s.trim()) return null
      const v = parseFloat(s.trim().replace(/\./g, '').replace(',', '.'))
      return isNaN(v) ? null : v
    }
    const debit = parseAmt(cols[5])
    const credit = parseAmt(cols[6])
    if (debit === null && credit === null) return
    rows.push({
      id: `row_${index}`, source_format: 'raiffeisen',
      date: cols[1]?.trim() || '',
      statement_number: cols[2]?.trim() || '',
      currency: cols[3]?.trim() || 'RSD',
      debit, credit,
      partner_name: (cols[11] || '').replace(/[\r\n]/g, '').trim() || '',
      description: (cols[12] || cols[8] || '').replace(/[\r\n]/g, '').trim() || '',
      reference_number: cols[15]?.trim() || cols[14]?.trim() || '',
      model: cols[17]?.trim() || cols[16]?.trim() || '',
      account_number: (cols[10] || '').replace(/[\r\n\t]/g, '').trim() || '',
    })
  })
  return rows
}

function parseTruist(content: string): ParsedRow[] {
  const lines = content.split('\n').filter(l => l.trim())
  if (lines.length < 2) return []
  const rows: ParsedRow[] = []
  const parseCSVLine = (line: string): string[] => {
    const result: string[] = []; let current = ''; let inQuotes = false
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') { inQuotes = !inQuotes }
      else if (line[i] === ',' && !inQuotes) { result.push(current.trim()); current = '' }
      else { current += line[i] }
    }
    result.push(current.trim()); return result
  }
  lines.slice(1).forEach((line, index) => {
    if (!line.trim()) return
    const cols = parseCSVLine(line)
    if (cols.length < 9) return
    let amountStr = cols[8]?.replace(/[,$]/g, '').trim() || '0'
    if (amountStr.startsWith('(') && amountStr.endsWith(')')) amountStr = '-' + amountStr.slice(1, -1)
    const rawAmount = parseFloat(amountStr) || 0
    if (rawAmount === 0) return
    const isExpense = rawAmount < 0
    const absAmount = Math.abs(rawAmount)
    const debit = isExpense ? absAmount : null
    const credit = isExpense ? null : absAmount
    const rawDate = cols[1]?.trim() || cols[0]?.trim() || ''
    const dateParts = rawDate.split('/')
    const date = dateParts.length === 3 ? `${dateParts[1]}.${dateParts[0]}.${dateParts[2]}` : rawDate
    rows.push({ id: `row_${index}`, source_format: 'truist', date, statement_number: '', currency: 'USD', debit, credit, partner_name: cols[5]?.trim() || '', description: cols[4]?.trim() || '', reference_number: cols[3]?.trim() || '', model: '', account_number: '' })
  })
  return rows
}

function parseBOA(content: string): ParsedRow[] {
  const lines = content.split('\n').filter(l => l.trim())
  const rows: ParsedRow[] = []
  let dataStart = 0
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('Date,') && lines[i].includes('Description') && lines[i].includes('Amount')) { dataStart = i + 1; break }
  }
  if (dataStart === 0) return []
  const parseCSVLine = (line: string): string[] => {
    const result: string[] = []; let current = ''; let inQuotes = false
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') { inQuotes = !inQuotes }
      else if (line[i] === ',' && !inQuotes) { result.push(current.trim()); current = '' }
      else { current += line[i] }
    }
    result.push(current.trim()); return result
  }
  lines.slice(dataStart).forEach((line, index) => {
    if (!line.trim()) return
    const cols = parseCSVLine(line)
    if (cols.length < 3) return
    const rawDate = cols[0]?.trim() || ''
    const description = cols[1]?.trim() || ''
    const rawAmount = parseFloat(cols[2]?.replace(/[,$]/g, '') || '0') || 0
    if (rawAmount === 0) return
    if (description.toLowerCase().includes('beginning balance') || description.toLowerCase().includes('ending balance')) return
    const debit = rawAmount < 0 ? Math.abs(rawAmount) : null
    const credit = rawAmount > 0 ? rawAmount : null
    const dateParts = rawDate.split('/')
    const date = dateParts.length === 3 ? `${dateParts[1]}.${dateParts[0]}.${dateParts[2]}` : rawDate
    let partnerName = description
    if (description.includes('WIRE TYPE:')) { const bnfMatch = description.match(/BNF:([^I]+?)(?:\s+ID:|$)/); if (bnfMatch) partnerName = bnfMatch[1].trim() }
    else if (description.includes(' DES:')) { partnerName = description.split(' DES:')[0].trim() }
    rows.push({ id: `row_${index}`, source_format: 'boa', date, statement_number: '', currency: 'USD', debit, credit, partner_name: partnerName.slice(0, 60), description: description.slice(0, 200), reference_number: '', model: '', account_number: '' })
  })
  return rows
}

function parseAmex(workbook: XLSX.WorkBook): ParsedRow[] {
  const ws = workbook.Sheets[workbook.SheetNames[0]]
  const data: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' })
  const rows: ParsedRow[] = []
  let headerRow = -1
  for (let i = 0; i < data.length; i++) {
    const row = data[i]
    if (row[0] === 'Date' && row[2] === 'Description' && row[3] === 'Amount') { headerRow = i; break }
  }
  if (headerRow === -1) return []
  data.slice(headerRow + 1).forEach((row, index) => {
    if (!row[0] || !row[3]) return
    const rawAmount = typeof row[3] === 'number' ? row[3] : parseFloat(String(row[3]).replace(/[,$]/g, '') || '0')
    if (isNaN(rawAmount) || rawAmount === 0) return
    const isPayment = String(row[2] || '').toLowerCase().includes('payment') && rawAmount < 0
    if (isPayment) return
    const debit = rawAmount > 0 ? rawAmount : null
    const credit = rawAmount < 0 ? Math.abs(rawAmount) : null
    const rawDate = String(row[0] || '')
    const dateParts = rawDate.split('/')
    const date = dateParts.length === 3 ? `${dateParts[1]}.${dateParts[0]}.${dateParts[2]}` : rawDate
    const description = String(row[2] || '').trim()
    const category = String(row[11] || '').trim()
    const city = String(row[7] || '').trim()
    let partnerName = description.split(/\s{2,}/)[0].trim()
    if (city) partnerName = partnerName.replace(city, '').trim()
    rows.push({ id: `row_${index}`, source_format: 'amex', date, statement_number: String(row[10] || ''), currency: 'USD', debit, credit, partner_name: partnerName.slice(0, 60), description: `${description}${category ? ` [${category}]` : ''}`, reference_number: String(row[10] || ''), model: '', account_number: '' })
  })
  return rows
}

function parsePayPal(content: string): ParsedRow[] {
  const lines = content.split('\n')
  if (lines.length < 2) return []
  const parseCSVLinePP = (line: string): string[] => {
    const result: string[] = []; let current = ''; let inQuotes = false
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') { inQuotes = !inQuotes }
      else if (line[i] === ',' && !inQuotes) { result.push(current.trim()); current = '' }
      else { current += line[i] }
    }
    result.push(current.trim()); return result
  }
  const headerLine = lines[0].replace(/^\uFEFF/, '')
  const headerCols = parseCSVLinePP(headerLine)
  const col = (name: string) => headerCols.findIndex(h => h.trim() === name)
  const iDate = col('Date'), iName = col('Name'), iType = col('Type')
  const iStatus = col('Status'), iCurrency = col('Currency')
  const iGross = col('Gross'), iFee = col('Fee'), iNet = col('Net')
  const iTxId = col('Transaction ID'), iRefTxId = col('Reference Txn ID')
  const iInvoiceNum = col('Invoice Number'), iSubject = col('Subject')
  const iNote = col('Note'), iBalanceImpact = col('Balance Impact')
  const INCLUDE_TYPES = new Set(['User Initiated Withdrawal', 'Mass Pay Payment', 'Mass Pay Reversal', 'General Payment', 'Subscription Payment', 'Bank Deposit to PP Account'])
  const parseAmt = (s: string): number => { if (!s) return 0; return parseFloat(s.replace(/[",]/g, '').trim()) || 0 }
  const rows: ParsedRow[] = []
  let rowIndex = 0
  lines.slice(1).forEach(line => {
    if (!line.trim()) return
    const cols = parseCSVLinePP(line.replace(/\r/g, ''))
    if (cols.length < 10) return
    const txType = cols[iType]?.trim() || ''
    if (!INCLUDE_TYPES.has(txType)) return
    const status = cols[iStatus]?.trim() || ''
    const allowedStatuses = new Set(['Completed', 'Removed', 'Pending'])
    if (!allowedStatuses.has(status)) return
    const rawDate = cols[iDate]?.trim() || ''
    const dateParts = rawDate.split('/')
    const date = dateParts.length === 3 ? `${dateParts[2]}-${dateParts[0].padStart(2, '0')}-${dateParts[1].padStart(2, '0')}` : rawDate
    const currency = cols[iCurrency]?.trim() || 'USD'
    const gross = parseAmt(cols[iGross]); const fee = parseAmt(cols[iFee]); const net = parseAmt(cols[iNet])
    const name = cols[iName]?.trim() || ''
    const txId = cols[iTxId]?.trim() || ''; const refTxId = cols[iRefTxId]?.trim() || ''
    const invoiceNum = cols[iInvoiceNum]?.trim() || ''; const subject = cols[iSubject]?.trim() || ''
    const note = cols[iNote]?.trim() || ''; const balanceImpact = cols[iBalanceImpact]?.trim() || ''
    const isCredit = balanceImpact === 'Credit'
    const descParts = [subject, note, invoiceNum ? `Invoice: ${invoiceNum}` : '', refTxId ? `Ref: ${refTxId}` : ''].filter(Boolean)
    const description = descParts.join(' | ')
    const makeRow = (debit: number | null, credit: number | null, partner: string, desc: string, ref: string, txHint?: string): ParsedRow => ({
      id: `paypal_${rowIndex++}`, source_format: 'paypal' as any, date, statement_number: txHint || '', currency, debit, credit, partner_name: partner, description: desc, reference_number: ref, model: txHint || '', account_number: '',
    })
    if (txType === 'User Initiated Withdrawal') {
      const absGross = Math.abs(gross); const absFee = Math.abs(fee)
      if (absFee > 0) { rows.push(makeRow(absGross, null, 'PayPal', `Instant withdrawal${description ? ' | ' + description : ''} | TX: ${txId}`, txId, 'passthrough')); rows.push(makeRow(absFee, null, 'PayPal', `Instant withdrawal fee | TX: ${txId}`, txId, 'expense')) }
      else { rows.push(makeRow(Math.abs(net), null, 'PayPal', `Withdrawal${description ? ' | ' + description : ''} | TX: ${txId}`, txId, 'passthrough')) }
      return
    }
    if (txType === 'General Payment' && isCredit) { rows.push(makeRow(null, Math.abs(net), name || 'PayPal customer', `PayPal payment received${description ? ' | ' + description : ''} | TX: ${txId}`, invoiceNum || txId)); return }
    if (txType === 'Mass Pay Payment') { const absGross = Math.abs(gross); const absFee = Math.abs(fee); rows.push(makeRow(absGross, null, name || 'PayPal', `Mass Pay Payment${description ? ' | ' + description : ''} | TX: ${txId}`, refTxId || txId)); if (absFee > 0) { rows.push(makeRow(absFee, null, 'PayPal', `Mass Pay Fee${description ? ' | ' + description : ''} | TX: ${txId}`, refTxId || txId)) } return }
    if (txType === 'Mass Pay Reversal') { rows.push(makeRow(null, Math.abs(net), name || 'PayPal', `⚠️ Mass Pay Reversal${description ? ' | ' + description : ''} | TX: ${txId}`, refTxId || txId)); return }
    if (txType === 'Bank Deposit to PP Account') { rows.push(makeRow(null, Math.abs(net), 'PayPal', `Bank deposit to PayPal${description ? ' | ' + description : ''} | TX: ${txId}`, txId, 'passthrough')); return }
    rows.push(makeRow(Math.abs(net), null, name || 'PayPal', `${txType}${description ? ' | ' + description : ''} | TX: ${txId}`, refTxId || txId))
  })
  return rows
}

function parseWio(content: string): ParsedRow[] {
  const lines = content.split('\n').filter(l => l.trim())
  if (lines.length < 2) return []
  const parseCSVLine = (line: string): string[] => {
    const result: string[] = []; let current = ''; let inQuotes = false
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') { inQuotes = !inQuotes }
      else if (line[i] === ',' && !inQuotes) { result.push(current.trim()); current = '' }
      else { current += line[i] }
    }
    result.push(current.trim()); return result
  }
  const rows: ParsedRow[] = []
  lines.slice(1).forEach((line, index) => {
    if (!line.trim()) return
    const cols = parseCSVLine(line.replace(/\r/g, ''))
    if (cols.length < 11) return
    const currency = cols[5]?.trim() || 'RSD'; const txType = cols[6]?.trim() || ''
    const rawDate = cols[7]?.trim() || ''; const refNum = cols[8]?.trim() || ''
    const description = cols[9]?.trim() || ''
    const rawAmount = parseFloat(cols[10]?.replace(/,/g, '') || '0') || 0
    const notes = cols[13]?.trim() || ''
    if (rawAmount === 0) return; if (txType === 'Currency exchange') return
    const dateParts = rawDate.split('/')
    const date = dateParts.length === 3 ? `${dateParts[0]}.${dateParts[1]}.${dateParts[2]}` : rawDate
    const debit = rawAmount < 0 ? Math.abs(rawAmount) : null
    const credit = rawAmount > 0 ? rawAmount : null
    let partnerName = description
    if (description.toLowerCase().startsWith('to ')) partnerName = description.slice(3)
    else if (description.toLowerCase().startsWith('from ')) partnerName = description.slice(5)
    const fullDesc = notes && notes !== 'N/A' && notes !== description ? `${description} — ${notes}` : description
    rows.push({ id: `row_${index}`, source_format: 'wio' as any, date, statement_number: refNum, currency, debit, credit, partner_name: partnerName.slice(0, 80), description: fullDesc.slice(0, 200), reference_number: refNum, model: '', account_number: cols[3]?.trim() || '' })
  })
  return rows
}

// One rule for both the booking and the box the owner types in, so a date
// cannot be shown one way and stored another.
const formatDate = (d: string): string => isoDate(d)

/**
 * A row's four stored columns, as the analysis step attached them, or null.
 * Read from `parsed` because that is where `recognize` puts them.
 */
function attachedBook(p: any): BookAmounts | null {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  const ex = n(p?.exchange_rate), eur = n(p?.eur_rate), rsd = n(p?.amount_rsd), e = n(p?.amount_eur)
  return ex !== null && eur !== null && rsd !== null && e !== null
    ? { exchange_rate: ex, eur_rate: eur, amount_rsd: rsd, amount_eur: e }
    : null
}

/**
 * Books amounts at the NBS rates for a date, fetching each date once.
 * Throws RateUnavailableError — never a guessed rate.
 */
function makeBooker() {
  const cache: Record<string, Promise<BookRates>> = {}
  return async (amount: number, currency: string, isoDate: string): Promise<BookAmounts> => {
    if (!cache[isoDate]) cache[isoDate] = getBookRates(isoDate)
    let rates: BookRates
    try {
      rates = await cache[isoDate]
    } catch (err) {
      delete cache[isoDate]
      throw err
    }
    return bookAmounts(amount, currency, rates)
  }
}

function makeImportRow(parsed: ParsedRow): ImportRow {
  const isExpense = (parsed.debit || 0) > 0
  const isPassthrough = parsed.statement_number === 'passthrough'
  const txType = isPassthrough ? 'passthrough' : 'direct'
  const ptDirection = isExpense ? 'out' : 'in'
  return {
    parsed, recognition: null, status: 'pending',
    override_tx_type: txType,
    override_tx_subtype: isExpense ? 'expense' : 'revenue',
    override_pt_direction: ptDirection,
    override_pt_period: new Date().toISOString().slice(0, 7),
    override_payment_method: 'Wire transfer',
    override_linked_invoice_id: '',
    override_linked_invoice_ids: [], override_pre_books: null, override_before_pre_books: null, override_fx_book: false, override_fx_script_id: '',
    override_pl_splits: [],
    override_pl_category_id: '', override_pl_category_name: '',
    override_pl_subcategory_id: '', override_pl_subcategory_name: '',
    override_department_id: '', override_department_name: '',
    override_revenue_stream: '',
    override_project_id: '',
    override_cf_type: '',
    override_cf_frequency: 'monthly',
    override_cf_next_month_est: '',
    override_partner_id: '', override_partner_name: parsed.partner_name,
    override_note: '',
    override_credit_id: '',
    override_installment_ids: [],
    override_drawdown_credit_id: '',
    override_is_advance: false,
    import_hash: '',
    already_imported: false,
  }
}

/**
 * The revolving line this row draws on, or '' when it draws on none.
 *
 * A drawdown is booked as the bank statement books it: Direct, Revenue, on
 * the loan stream ('Krediti'). The id alone does not make one — a row whose
 * type or stream was changed after a line was chosen is no longer a drawdown,
 * and the select says so rather than keeping a choice the posting would act
 * on unseen (Mintflow 7db6c39).
 */
const drawdownOf = (r: ImportRow): string =>
  r.override_tx_type === 'direct'
  && r.override_tx_subtype === 'revenue'
  && r.override_revenue_stream === REVENUE_STREAM.loans
    ? r.override_drawdown_credit_id
    : ''

/** What recognition decides about a row: its type and classification, and why. */
function classificationOf(row: ImportRow): Partial<ImportRow> {
  return {
    override_tx_type: row.override_tx_type, override_tx_subtype: row.override_tx_subtype,
    override_pl_category_id: row.override_pl_category_id, override_pl_category_name: row.override_pl_category_name,
    override_pl_subcategory_id: row.override_pl_subcategory_id, override_pl_subcategory_name: row.override_pl_subcategory_name,
    override_department_id: row.override_department_id, override_department_name: row.override_department_name,
    override_revenue_stream: row.override_revenue_stream, override_project_id: row.override_project_id,
    recognition: row.recognition,
  }
}

const FORMAT_LABELS: Record<string, string> = {
  raiffeisen: '🇷🇸 Raiffeisen/Intesa/Halkbank', truist: '🇺🇸 Truist', boa: '🇺🇸 Bank of America',
  amex: '💳 American Express', wio: '🇦🇪 Wio Bank', paypal: '🅿️ PayPal',
  halcom: '🇷🇸 Halcom (Hal E-Bank)',
}

/** The one line above the rows of a Halcom statement: checked, not checked, or not adding up. */
function StatementNoteLine({ note }: { note: HalcomNote | null }) {
  if (!note) return null
  return (
    <div role={note.tone === 'warn' ? 'alert' : 'status'} style={{
      fontSize: '12px', marginBottom: '8px', padding: '8px 12px', borderRadius: '8px',
      color: note.tone === 'ok' ? DIALOG.accent : note.tone === 'warn' ? DIALOG.amber : DIALOG.dim,
      background: note.tone === 'ok' ? DIALOG.accentFill : DIALOG.raised,
    }}>{note.tone === 'warn' ? '⚠️ ' : ''}{note.text}</div>
  )
}

export default function BulkImport({ onClose, onImported, onEditStatement }: Props) {
  const [step, setStep] = useState<'upload' | 'review' | 'posting' | 'done'>('upload')
  const [rows, setRows] = useState<ImportRow[]>([])
  const [detectedFormat, setDetectedFormat] = useState<string>('')
  /** Set when the file was not UTF-8, so the import can say what it read. */
  const [encodingNote, setEncodingNote] = useState<string>('')
  /** A Halcom statement: whether its lines add up to the cover, or why that was not checked. */
  const [statementNote, setStatementNote] = useState<HalcomNote | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [progress, setProgress] = useState(0)
  const [analyzeError, setAnalyzeError] = useState('')
  const [onlyToCheck, setOnlyToCheck] = useState(false)
  const { companies, defaultCompany, showPicker } = useCompanies()
  /** Where a credit instalment's two legs post — see services/systemCategories. */
  const systemCategories = useSystemCategories()
  const [company, setCompany] = useState('')

  // One company: it is the company, and nobody is asked to choose it.
  useEffect(() => {
    if (!showPicker && defaultCompany) setCompany(prev => prev || defaultCompany.id)
  }, [showPicker, defaultCompany])
  const [bank, setBank] = useState('')
  const [banks, setBanks] = useState<any[]>([])
  const [allBanks, setAllBanks] = useState<any[]>([])
  /**
   * The company's own accounts (Settings → Profili firmi → Tekući računi), and
   * the company they were read for: until they are, nothing is posted, so a
   * statement never misses its account by being posted too early.
   */
  const [companyAccounts, setCompanyAccounts] = useState<CompanyAccount[]>([])
  const [accountsFor, setAccountsFor] = useState('')
  const [accountsError, setAccountsError] = useState('')
  /** The account chosen for a statement that is not Halcom. */
  const [chosenAccountId, setChosenAccountId] = useState('')
  /** A Halcom file: the own accounts it names, and its cover in dinars. Null for every other format. */
  const [halcomOwnAccounts, setHalcomOwnAccounts] = useState<string[] | null>(null)
  const [halcomCover, setHalcomCover] = useState<BankCover | null>(null)
  /** Said on the finished screen when this post recorded no statement. */
  const [doneNote, setDoneNote] = useState('')
  /** The finished screen's own words when the statement record was refused: the import is not "završen". */
  const [recordRefusal, setRecordRefusal] = useState('')
  /** What the finished screen counts: bookings written, rows not booked. */
  const [doneCounts, setDoneCounts] = useState({ booked: 0, skipped: 0 })
  /**
   * The company and bank the rows' import keys were computed for
   * (`company|bank`), '' while they have none. A key carries both, so a file
   * read before the bank was chosen, or a bank changed afterwards, is keyed
   * again before anything is posted.
   */
  const [hashedFor, setHashedFor] = useState('')
  const [partners, setPartners] = useState<any[]>([])
  const [openInvoices, setOpenInvoices] = useState<any[]>([])
  const [invoiceSearch, setInvoiceSearch] = useState<Record<string, string>>({})
  const [invoicePickerOpen, setInvoicePickerOpen] = useState<Record<string, boolean>>({})
  /**
   * Per row: whether the picker still lists invoices another line has taken.
   *
   * OUT OF THE LIST, not greyed in it. Greying one of two identical invoices
   * is a distinction nobody makes at a glance, and this list is most often
   * long precisely when the invoices repeat — six identical open bills and
   * six identical payments, which is exactly the case where closing the same
   * one twice leaves another outstanding and reconciles to the penny.
   *
   * A toggle rather than a hard filter: what is hidden is still said, and
   * still reachable, because a claim made on another line may itself be the
   * mistake being looked for.
   */
  const [showTaken, setShowTaken] = useState<Record<string, boolean>>({})
  /**
   * Books start, or null: with none, no SEF invoice from before it is offered
   * or recognised. The candidates per company, partner and direction
   * (preBooksListKey), read once each; `preBooksBooked` remembers every one
   * booked, so posting again after a failure links to it instead of booking
   * it twice.
   */
  const [booksStart, setBooksStart] = useState<string | null>(null)
  const [preBooksLists, setPreBooksLists] = useState<Record<string, { items: PreBooksCandidate[]; error: string }>>({})
  const preBooksLoading = useRef<Set<string>>(new Set())
  const preBooksBooked = useRef<Map<string, string>>(new Map())
  /**
   * A chosen pre-books invoice at the NBS rates of its own date, per
   * candidate (preBooksKey): what it will be booked at, so the row can preview
   * and offer its currency difference. null: the rate could not be read.
   */
  const [preBooksBooks, setPreBooksBooks] = useState<Record<string, BookAmounts | null>>({})
  const preBooksBooksLoading = useRef<Set<string>>(new Set())
  const [fileName, setFileName] = useState('')
  const [parseError, setParseError] = useState('')
  /** Set when the database does not agree with what the import promised. */
  const [settlementWarning, setSettlementWarning] = useState('')
  const [importHistory, setImportHistory] = useState<any[]>([])
  const [historyExpanded, setHistoryExpanded] = useState(false)
  /** The batch currently being deleted, so its button alone shows it. */
  const [deletingBatch, setDeletingBatch] = useState<string | null>(null)
  const [historyNotice, setHistoryNotice] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [historyRefresh, setHistoryRefresh] = useState(0)
  const [expandedRow, setExpandedRow] = useState<string | null>(null)
  const [reviewPartnerSearch, setReviewPartnerSearch] = useState<Record<string, string>>({})
  /** The row whose partner field has the focus: its list (and „Dodaj novog partnera“) shows even while empty. */
  const [partnerFieldFocus, setPartnerFieldFocus] = useState<string | null>(null)
  const [savingAccount, setSavingAccount] = useState<Record<string, boolean>>({})
  const [partnerDialogRow, setPartnerDialogRow] = useState<{ rowId: string; initialName: string; initialAccount: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const [plCategories, setPlCategories] = useState<any[]>([])
  const [plSubcategories, setPlSubcategories] = useState<any[]>([])
  const [departments, setDepartments] = useState<any[]>([])
  const [partnerAccounts, setPartnerAccounts] = useState<any[]>([])
  const [credits, setCredits] = useState<any[]>([])
  const [bulkInstallments, setBulkInstallments] = useState<Record<string, any[]>>({})
  /** Each revolving line's movements, for the "raspoloživo" in the drawdown list. A label only: posting reads the ledger afresh. */
  const [lineMovements, setLineMovements] = useState<Record<string, CreditMovement[]>>({})
  /** The row a new revolving line is being opened from, while its form is up. */
  const [newLineFor, setNewLineFor] = useState<{ rowId: string; date: string; bank: string; currency: string } | null>(null)
  /** What a recorded movement or a credit payment left to act on: on the done screen. */
  const [movementNotes, setMovementNotes] = useState<string[]>([])
  /** What a recorded movement wrote into the schedule: to see, on the done screen. */
  const [scheduleWrote, setScheduleWrote] = useState<string[]>([])
  /**
   * The movements whose duplicate question was asked last. Posting the same
   * set again is the answer "yes, record it anyway" — the bank statement rule.
   */
  const acknowledgedDuplicates = useRef<string | null>(null)

  // ── Quick Fill Scripts ────────────────────────────────────────────────────
  interface QuickFillScript {
    id: string
    name: string
    icon: string
    pl_category: string
    pl_subcategory: string
    department: string
    cf_type: string
  }
  // The starter set that used to live here is gone with the localStorage
  // fallback. An empty list now means nobody has made a template, and filling
  // one in from a hardcoded guess would classify real money under categories
  // nobody chose. `src/data/quickfill.ts` still holds the same set if it is
  // ever worth offering from the Settings tab as a starting point.
  // Shared, in the table — see 20260922140000. `DEFAULT_SCRIPTS` is no longer
  // a fallback: an empty list means nobody has made any, and inventing some
  // would classify real money under categories nobody chose.
  const [quickFillScripts, setQuickFillScripts] = useState<QuickFillScript[]>([])
  const refreshScripts = useCallback(async () => {
    setQuickFillScripts(await fetchScripts(supabase) as QuickFillScript[])
  }, [])
  useEffect(() => { refreshScripts() }, [refreshScripts])

  const persistScript = async (draft: QuickFillScript) => {
    const { ok, message } = await saveScript(supabase, draft as any)
    if (!ok) { window.alert(message); return false }
    await refreshScripts()
    return true
  }

  const removeScriptById = async (id: string) => {
    const { ok, message } = await removeScript(supabase, id)
    if (!ok) { window.alert(message); return }
    await refreshScripts()
  }
  const [qfDialogOpen, setQfDialogOpen] = useState(false)
  const [qfEditing, setQfEditing] = useState<QuickFillScript | null>(null)
  const [qfSearch, setQfSearch] = useState('')
  const [qfOpen, setQfOpen] = useState<string | null>(null)
  const EMPTY_SCRIPT: QuickFillScript = { id: '', name: '', icon: '⚡', pl_category: '', pl_subcategory: '', department: '', cf_type: 'recurring' }

  useEffect(() => {
    const load = async () => {
      const [
        { data: bnk }, part,
        { data: plCat }, { data: plSub }, { data: dept },
        { data: pacc },
      ] = await Promise.all([
        supabase.from('banks').select('*').order('name'),
        fetchAllPartners(supabase),
        supabase.from('pl_categories').select('id,name,sort_order').order('sort_order'),
        supabase.from('pl_subcategories').select('id,name,category_id,sort_order').order('sort_order'),
        supabase.from('departments').select('id,name,sort_order').order('sort_order'),
        supabase.from('partner_accounts').select('id,partner_id,account_number,bank_name,is_primary,is_dedicated').order('is_primary', { ascending: false }).range(0, 999),
      ])
      if (bnk) setAllBanks(bnk)
      if (part) setPartners(part)
      if (plCat) setPlCategories(plCat)
      if (plSub) setPlSubcategories(plSub)
      if (dept) setDepartments(dept)
      if (pacc) setPartnerAccounts(pacc)
      const { data: creds } = await supabase
        // `kind` tells a revolving line from an annuity; the limit and the two
        // dates are what a movement is weighed against before anything is
        // written, and the limit is what the drawdown list prints as
        // "raspoloživo".
        .from('credits').select('id,name,bank,rate_description,currency,kind,credit_limit,disbursement_date,maturity_date')
        .eq('status', 'active').order('name')
      // A credit's figures are in its own currency; a missing one reads as
      // RSD, as in useCreditPayment.
      if (creds) setCredits(creds.map((c: any) => ({ ...c, currency: c.currency || 'RSD' })))
      // One read for every revolving line's movements, so each line in the
      // drawdown list can say what is left of its limit on the row's date.
      const lineIds = (creds || []).filter((c: any) => c.kind === 'revolving').map((c: any) => c.id)
      if (lineIds.length > 0) {
        try {
          const all = await fetchAllPages<CreditMovement>((from, to) =>
            supabase.from('credit_movements')
              .select('id, credit_id, moved_on, kind, amount')
              .in('credit_id', lineIds)
              .order('moved_on').order('id')
              .range(from, to))
          const by: Record<string, CreditMovement[]> = {}
          for (const m of all) if (m.credit_id) (by[m.credit_id] ||= []).push(m)
          setLineMovements(by)
        } catch { /* the label then reads as if nothing was drawn; posting still checks */ }
      }
    }
    load()
  }, [])

  useEffect(() => {
    if (company) setBanks(allBanks.filter(b => b.company_id === company))
  }, [company, allBanks])

  useEffect(() => {
    setCompanyAccounts([]); setAccountsFor(''); setAccountsError('')
    if (!company) return
    let cancelled = false
    loadCompanyAccounts(supabase, company)
      .then(list => { if (!cancelled) { setCompanyAccounts(list); setAccountsFor(company) } })
      .catch((err: any) => { if (!cancelled) { setAccountsError(err?.message || String(err)); setAccountsFor(company) } })
    return () => { cancelled = true }
  }, [company])

  // The statement's currency, once per file: the rows change on every click.
  const statementCurrency = statementCurrencyOf(rows.map(r => r.parsed.currency)).currency
  useEffect(() => {
    // An account already chosen stays while it still fits the bank and the
    // statement's currency; otherwise the only fitting account, or none.
    setChosenAccountId(prev => {
      const kept = accountsOfBank(companyAccounts, bank).find(a => a.id === prev)
      if (kept && (!statementCurrency || kept.currency.trim().toUpperCase() === statementCurrency)) return prev
      return preselectAccount(companyAccounts, bank, statementCurrency)
    })
  }, [companyAccounts, bank, statementCurrency])

  useEffect(() => {
    if (!company || !bank) { setImportHistory([]); return }
    const fetchHistory = async () => {
      const { data, error } = await supabase
        .from('import_logs')
        .select('*')
        .eq('company_id', company)
        .eq('bank_id', bank)
        .eq('import_type', 'bank_statement')
        .order('date_from', { ascending: false })
        .limit(50)
      if (error) console.error('import_logs error:', error)
      setImportHistory(data || [])
      if (data && data.length > 0) setHistoryExpanded(true)
    }
    fetchHistory()
  }, [company, bank, historyRefresh])

  useEffect(() => {
    if (!company) return
    const fetchInvoices = async () => {
      // Paged: recognition reads "the only open bill of this amount" off this
      // list, and a bill past the server's 1000-row cap would make another
      // look like the only one.
      try {
        setOpenInvoices(await fetchAllPages<any>((from, to) => supabase.from('v_invoice_status').select('*').eq('company_id', company)
          .in('document_type', PAYABLE_TYPES)
          .in('calculated_status', ['unpaid', 'partial']).order('due_date', { ascending: true }).order('id').range(from, to)))
      } catch (error: any) {
        console.warn('v_invoice_status error (non-critical):', error?.message || error)
      }
    }
    fetchInvoices()
  }, [company])

  useEffect(() => {
    let cancelled = false
    loadBooksStart(supabase as any)
      .then(v => { if (!cancelled) setBooksStart(v) })
      // Unread is as good as unset here: nothing from before it is offered.
      .catch(() => { if (!cancelled) setBooksStart(null) })
    return () => { cancelled = true }
  }, [])

  /** The list of SEF invoices from before books start a row may close, or null where none is offered. */
  const preBooksListFor = useCallback((row: ImportRow): string | null => {
    if (!booksStart || !company || row.already_imported || row.override_tx_type !== 'invoice_payment' || !row.override_partner_id) return null
    const isExpense = (row.parsed.debit || 0) > 0 ? true : (row.parsed.credit || 0) > 0 ? false : null
    if (isExpense === null) return null
    return preBooksListKey(company, row.override_partner_id, isExpense)
  }, [booksStart, company])

  useEffect(() => {
    if (!booksStart || !company || !expandedRow) return
    // Only the open row shows a picker; recognition reads its own lists.
    for (const row of rows.filter(r => r.parsed.id === expandedRow)) {
      const key = preBooksListFor(row)
      if (!key || key in preBooksLists || preBooksLoading.current.has(key)) continue
      preBooksLoading.current.add(key)
      loadPreBooksCandidates(supabase as any, company, row.override_partner_id, (row.parsed.debit || 0) > 0)
        .then(items => setPreBooksLists(prev => ({ ...prev, [key]: { items, error: '' } })))
        .catch(err => setPreBooksLists(prev => ({ ...prev, [key]: { items: [], error: PRE_BOOKS_PICK_TEXT.loadFailed(err?.message || String(err)) } })))
        .finally(() => { preBooksLoading.current.delete(key) })
    }
  }, [rows, expandedRow, booksStart, company, preBooksLists, preBooksListFor])

  /**
   * The leftover on a row that closes exactly one invoice.
   *
   * Only one: with several, which of them the difference belongs to is a
   * judgement rather than arithmetic, and the allocation loop below spreads a
   * payment across them in order — so there is no single invoice to attribute
   * a shortfall to. See services/currencyDifference.ts.
   */
  const fxForRow = useCallback((row: ImportRow) => {
    if (row.override_tx_type !== 'invoice_payment') return null
    let inv: any
    if (row.override_pre_books) {
      // Previewed as what it will be once booked: its amount at its own
      // date's rates, nothing paid (preBooksAsInvoice).
      const book = preBooksBooks[preBooksKey(row.override_pre_books)]
      if (!book) return null
      inv = preBooksAsInvoice(row.override_pre_books, (row.parsed.debit || 0) > 0, book)
    } else {
      const ids = row.override_linked_invoice_ids?.length > 0
        ? row.override_linked_invoice_ids
        : row.override_linked_invoice_id ? [row.override_linked_invoice_id] : []
      if (ids.length !== 1) return null
      inv = openInvoices.find(i => i.id === ids[0])
      // An indexed bill books its difference by itself (indexedPayment.ts):
      // there is nothing to tick.
      if (settlesAsIndexed(inv)) return null
    }
    if (!inv) return null

    const p = row.parsed
    const own = (p.debit || 0) > 0 ? (p.debit || 0) : (p.credit || 0)
    if (own <= 0) return null
    // In RSD, the book currency both sides share: the row at its own rate
    // (attached by the analysis step; a dinar row needs none), the invoice's
    // remainder at the invoice's.
    const booked = attachedBook(p)
    const rowRsd = booked ? booked.amount_rsd : p.currency === 'RSD' ? own : 0
    if (rowRsd <= 0) return null

    const remainingRsd = toRsd(outstandingOwn(inv), inv)
    const allocRsd = Math.min(rowRsd, remainingRsd)
    const difference = differenceFor({
      invoiceShortfall: remainingRsd - allocRsd,
      paymentUnallocated: rowRsd - allocRsd,
      currency: 'RSD',
      invoiceType: inv.type ?? null,
    })
    return {
      inv,
      difference,
      // The linked side (the rest of the bill) is in the invoice's currency.
      amountOwn: difference.linksToInvoice
        ? toOwn(difference.amount, inv)
        // A loss is part of this bank line, in the line's currency at its rate.
        : booked
          ? partFromRsd(difference.amount, { currency: p.currency, exchange_rate: booked.exchange_rate, eur_rate: booked.eur_rate }).amount
          : difference.amount,
      currency: difference.linksToInvoice ? (inv.currency || p.currency) : p.currency,
    }
  }, [openInvoices, preBooksBooks])

  useEffect(() => {
    for (const row of rows) {
      const pick = row.override_tx_type === 'invoice_payment' ? row.override_pre_books : null
      if (!pick || !pick.issueDate) continue
      const key = preBooksKey(pick)
      if (key in preBooksBooks || preBooksBooksLoading.current.has(key)) continue
      preBooksBooksLoading.current.add(key)
      getBookRates(pick.issueDate)
        .then(rates => bookAmounts(pick.amount, pick.currency, rates))
        .then(book => setPreBooksBooks(prev => ({ ...prev, [key]: book })))
        .catch(() => setPreBooksBooks(prev => ({ ...prev, [key]: null })))
        .finally(() => { preBooksBooksLoading.current.delete(key) })
    }
  }, [rows, preBooksBooks])

  const fxScripts = useMemo(() => orderedForDifference(quickFillScripts), [quickFillScripts])

  const getPlSubs = (catId: string) => plSubcategories.filter(s => s.category_id === catId)

  // Normalize Serbian bank account numbers for comparison.
  // Handles NBS format (160-123456-78) and izvod format (160-000000012345678).
  const normalizeAccountNumber = (acc: string): string => {
    if (!acc) return ''
    const a = acc.replace(/[\r\n\t]/g, '').trim().replace(/\s/g, '')
    const parts = a.split('-')
    if (parts.length === 3) {
      const bank = parts[0].replace(/^0+/, '') || '0'
      const core = parts[1].replace(/^0+/, '') || '0'
      const ctrl = parts[2].replace(/^0+/, '') || '0'
      return `${bank}|${core}|${ctrl}`
    } else if (parts.length === 2) {
      const bank = parts[0].replace(/^0+/, '') || '0'
      const full = parts[1]
      if (full.length >= 3) {
        const core = full.slice(0, -2).replace(/^0+/, '') || '0'
        const ctrl = full.slice(-2).replace(/^0+/, '') || '0'
        return `${bank}|${core}|${ctrl}`
      }
      return `${bank}|${full.replace(/^0+/, '') || '0'}`
    }
    return a.replace(/\D/g, '').replace(/^0+/, '') || '0'
  }

  const matchPartnerByAccount = (accountNum: string, pacc: any[], partList: any[]): { name: string; id: string } | null => {
    if (!accountNum) return null
    const cleanNum = accountNum.replace(/[\r\n\t]/g, '').trim()
    if (!cleanNum) return null
    const normalizedInput = normalizeAccountNumber(cleanNum)
    if (!normalizedInput) return null
    const match = pacc.find((pa: any) => {
      const normalizedDB = normalizeAccountNumber(pa.account_number || '')
      return normalizedDB && normalizedDB === normalizedInput
    })
    if (!match) return null
    const partner = partList.find((p: any) => p.id === match.partner_id)
    if (!partner) return null
    return { name: partner.name, id: partner.id }
  }

  const openPartnerDialog = (rowId: string, name: string, accountNumber: string) => {
    setPartnerDialogRow({ rowId, initialName: name, initialAccount: accountNumber })
  }

  const saveAccountToPartner = async (rowId: string, partnerId: string, accountNumber: string) => {
    if (!partnerId || !accountNumber.trim()) return
    setSavingAccount(prev => ({ ...prev, [rowId]: true }))
    const { data: newAcc, error } = await supabase.from('partner_accounts').insert({
      partner_id: partnerId,
      account_number: accountNumber.trim(),
      currency: 'RSD',
      is_primary: false,
    }).select('id,partner_id,account_number,bank_name,is_primary,is_dedicated').single()
    if (error) {
      console.error('saveAccount error:', error)
      alert(`Račun nije sačuvan: ${error.message}`)
    } else if (newAcc) {
      setPartnerAccounts(prev => [...prev, newAcc])
    }
    setSavingAccount(prev => ({ ...prev, [rowId]: false }))
  }

  /**
   * Racuna otisak svakog reda i provjerava koji vec postoje u bazi.
   *
   * Radi se PRIJE ekrana za pregled. Ranije je provjera postojala samo pri
   * knjizenju, pa je ponovni uvoz istog fajla nudio sve redove kao nove i tek
   * poslije "Post" javljao da je sve preskoceno.
   *
   * Otisak se racuna nad PUNOM listom redova, ne nad prihvacenima — inace bi
   * odbacivanje jednog reda pomjerilo indekse ostalima i promijenilo im otiske,
   * pa bi ponovni uvoz istog fajla prosao kao nov.
   */
  const markAlreadyImported = async (importRows: ImportRow[]): Promise<ImportRow[]> => {
    if (!company || !bank || importRows.length === 0) return importRows

    const withHash = await Promise.all(importRows.map(async (r, index) => {
      const p = r.parsed
      const hash = p.natural_key
        ? await importRowHash([company, bank, p.natural_key])
        : await importRowHash([
            company, bank, p.statement_number, index,
            formatDate(p.date), p.debit, p.credit, p.currency,
            p.description, p.reference_number, p.account_number,
          ])
      return { ...r, import_hash: hash }
    }))

    // Provjera ide u komadima: 1.655 otisaka u jednom `in.()` filteru bi
    // napravilo URL od preko 100 kB.
    const existing = new Set<string>()
    const CHUNK = 100
    const hashes = withHash.map(r => r.import_hash)
    for (let i = 0; i < hashes.length; i += CHUNK) {
      const slice = hashes.slice(i, i + CHUNK)
      const [tx, pt] = await Promise.all([
        supabase.from('transactions').select('import_hash').in('import_hash', slice),
        supabase.from('passthrough').select('import_hash').in('import_hash', slice),
      ])
      for (const res of [tx, pt]) {
        (res.data || []).forEach((r: any) => { if (r.import_hash) existing.add(r.import_hash) })
      }
    }

    return withHash.map(r => existing.has(r.import_hash)
      ? { ...r, already_imported: true, status: 'rejected' as RowStatus }
      : r)
  }

  // Rows read before the bank was chosen (or under another bank) are keyed
  // again for this one: a row's key decides what is already imported and
  // which statement line is its own. What the person did to a row stays,
  // except that a row no longer found imported waits again.
  useEffect(() => {
    if (!company || !bank || rows.length === 0 || hashedFor === `${company}|${bank}`) return
    const keyedFor = `${company}|${bank}`
    let cancelled = false
    const fresh = rows.map(r => r.already_imported ? { ...r, already_imported: false, status: 'pending' as RowStatus } : r)
    markAlreadyImported(fresh).then(next => {
      if (cancelled) return
      const byId = new Map(next.map(r => [r.parsed.id, r]))
      setRows(prev => prev.map(p => {
        const n = byId.get(p.parsed.id)
        if (!n) return p
        const status: RowStatus = n.already_imported ? 'rejected' : p.already_imported ? 'pending' : p.status
        return { ...p, import_hash: n.import_hash, already_imported: n.already_imported, status }
      }))
      setHashedFor(keyedFor)
    }).catch((err: any) => {
      // Nothing is reviewed or posted until the keys are there. *(plan wording, Task 4)*
      if (!cancelled) setParseError(`Stavke nisu pripremljene za izabranu banku: ${withoutStop(err?.message || String(err))}. Izaberite banku ponovo.`)
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [company, bank, rows.length, hashedFor])

  /**
   * One file, read by its format. `coverText` is the Halcom `_cov` file
   * that came with a Halcom line file, already decoded (handleFiles).
   */
  const handleFile = async (file: File, coverText?: string) => {
    setParseError('')
    setFileName(file.name)
    setDetectedFormat('')
    setStatementNote(null)
    // The earlier file's rows go with its Halcom binding: a file that then
    // fails to read leaves nothing that could be posted without it.
    setRows([])
    setHashedFor('')
    setHalcomOwnAccounts(null)
    setHalcomCover(null)
    /** The company and bank the rows below are keyed for: none while no bank is chosen. */
    const keyedFor = company && bank ? `${company}|${bank}` : ''

    // Always fetch fresh data from DB before matching
    const fetchFreshData = async () => {
      // Paginate partner_accounts (Supabase max 1000/page)
      let allAccounts: any[] = []
      let from = 0
      const pageSize = 1000
      while (true) {
        const { data: page, error } = await supabase
          .from('partner_accounts')
          .select('id,partner_id,account_number,bank_name,is_primary,is_dedicated')
          .range(from, from + pageSize - 1)
        if (error || !page || page.length === 0) break
        allAccounts = [...allAccounts, ...page]
        if (page.length < pageSize) break
        from += pageSize
      }

      // `.range(0, 9999)` looked like it asked for ten thousand and did not:
      // the server caps a response at a thousand rows whatever the range
      // says, so this read the first thousand and reported no truncation.
      const freshPartners = await fetchAllPartners<{ id: string; name: string }>(
        supabase, 'id,name')

      if (allAccounts.length > 0) setPartnerAccounts(allAccounts)
      if (freshPartners.length > 0) setPartners(freshPartners as any)

      return { accList: allAccounts.length > 0 ? allAccounts : partnerAccounts, partList: freshPartners.length > 0 ? freshPartners : partners }
    }

    try {
      if (file.name.toLowerCase().endsWith('.xlsx') || file.name.toLowerCase().endsWith('.xls')) {
        const buffer = await file.arrayBuffer()
        const workbook = XLSX.read(buffer, { type: 'array' })
        const parsed = parseAmex(workbook)
        setEncodingNote('')   // a workbook carries its own encoding
        if (parsed.length === 0) { setParseError('Fajl Amex nije mogao da se pročita.'); return }
        setDetectedFormat('amex')
        const { accList, partList } = await fetchFreshData()
        const importRows = await markAlreadyImported(parsed.map(makeImportRow))
        setRows(importRows.map(r => {
          const matched = matchPartnerByAccount(r.parsed.account_number, accList, partList)
          if (matched) console.log(`✓ Match: ${r.parsed.account_number} → ${matched.name}`)
          return matched ? { ...r, override_partner_name: matched.name, override_partner_id: matched.id } : r
        }))
        setHashedFor(keyedFor)
      } else {
        // `file.text()` always decodes as UTF-8, and the domestic statements
        // are windows-1250 — where `Ć` is a single byte that UTF-8 rejects and
        // replaces, turning POVRAĆAJ POZAJMICE into POVRA<?>AJ with the letter
        // gone for good. So the encoding is decided before the decode.
        const decoded = decodeStatement(await file.arrayBuffer())
        const text = decoded.text
        setEncodingNote(
          hasLostCharacters(text)
            ? 'Neki znakovi u ovom fajlu nisu mogli da se pročitaju i zamenjeni su. Proverite opise pre knjiženja.'
            : decoded.fellBack ? 'Pročitano kao windows-1250' : '')
        const format = detectFormat(text, file.name)
        if (format === 'unknown') { setParseError('Nepoznat format fajla.'); return }
        if (format === 'halcom_cover') { setRows([]); setEncodingNote(''); setParseError(HALCOM_COVER_ALONE); return }
        setDetectedFormat(format)
        let parsed: ParsedRow[] = []
        let note: HalcomNote | null = null
        let halcomAccounts: string[] | null = null
        let halcomBankCover: BankCover | null = null
        if (format === 'raiffeisen') parsed = parseRaiffeisen(text)
        else if (format === 'truist') parsed = parseTruist(text)
        else if (format === 'boa') parsed = parseBOA(text)
        else if (format === 'wio') parsed = parseWio(text)
        else if (format === 'paypal') parsed = parsePayPal(text)
        else if (format === 'halcom') {
          const lines = parseHalcomLines(text)
          const cover = coverText ? parseHalcomCover(coverText) : null
          // The line file's name numbers the statement; the cover only when the name does not.
          const statementNumber = halcomStatementNumber(file.name, cover)
          parsed = halcomRows(lines, statementNumber)
          note = cover
            ? describeHalcomCheck(checkHalcomCover(lines, cover, file.name), cover)
            : describeWithoutCover(lines, statementNumber)
          // The account the statement is on is the one it names (one account
          // written two ways is one), never one chosen by hand.
          const own: string[] = []
          for (const n of [cover?.ownAccount || '', ...lines.map(l => l.ownAccount)]) {
            if (n && !own.some(o => canonicalAccount(o) === canonicalAccount(n))) own.push(n)
          }
          halcomAccounts = own
          halcomBankCover = cover ? coverFromHalcom(cover, statementNumber) : null
        }
        if (parsed.length === 0) { setParseError('U fajlu nema transakcija.'); return }
        setStatementNote(note)
        setHalcomOwnAccounts(halcomAccounts)
        setHalcomCover(halcomBankCover)
        const { accList, partList } = await fetchFreshData()
        const importRows = await markAlreadyImported(parsed.map(makeImportRow))
        setRows(importRows.map(r => {
          const matched = matchPartnerByAccount(r.parsed.account_number, accList, partList)
          return matched ? { ...r, override_partner_name: matched.name, override_partner_id: matched.id } : r
        }))
        setHashedFor(keyedFor)
      }
    } catch (err: any) {
      setParseError(`Fajl nije pročitan: ${err.message}`)
    }
  }

  /**
   * What the file input and the drop zone hand over. One file goes to
   * handleFile exactly as before; two are accepted only as a Halcom
   * statement — its line file and its `_cov` cover, in either order.
   */
  const handleFiles = async (files: File[]) => {
    if (files.length === 0) return
    if (files.length === 1) { await handleFile(files[0]); return }
    // A refusal reads nothing, so nothing of the file before it may stay
    // under the new name: not its rows, not its encoding note.
    const refuse = (message: string) => {
      setFileName(files.map(f => f.name).join(' + '))
      setDetectedFormat('')
      setStatementNote(null)
      setHalcomOwnAccounts(null)
      setHalcomCover(null)
      setEncodingNote('')
      setRows([])
      setParseError(message)
    }
    if (files.length > 2) { refuse(ONE_FILE_ONLY); return }
    try {
      const texts = await Promise.all(files.map(async f =>
        /\.xlsx?$/i.test(f.name) ? '' : decodeStatement(await f.arrayBuffer()).text))
      const linesAt = texts.findIndex(isHalcomLines)
      const coverAt = texts.findIndex(isHalcomCover)
      if (linesAt < 0) { refuse(coverAt >= 0 ? HALCOM_COVER_ALONE : ONE_FILE_ONLY); return }
      if (coverAt < 0) { refuse(ONE_FILE_ONLY); return }
      await handleFile(files[linesAt], texts[coverAt])
    } catch (err: any) {
      setParseError(`Fajl nije pročitan: ${err.message}`)
    }
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    handleFiles(Array.from(e.dataTransfer.files || []))
  }

  /**
   * Rates first, then recognition by rules: the open bill a line pays, or
   * the way the partner's earlier lines were booked. No AI and no cost.
   * Nothing is accepted here — every row waits for the person importing.
   */
  const recognize = async () => {
    if (!company || !bank) return
    setAnalyzing(true); setAnalyzeError(''); setProgress(0)
    // Every row's book columns at the NBS rates for its date — an RSD row too,
    // which still needs the EUR rate for amount_eur.
    const bookRow = makeBooker()
    let rowsWithRates: typeof rows
    try {
      rowsWithRates = await Promise.all(rows.map(async (row) => {
        const { currency, date, debit, credit } = row.parsed
        const amount = (debit || 0) > 0 ? (debit || 0) : (credit || 0)
        if (!amount) return row
        const booked = await bookRow(amount, currency, formatDate(date))
        return { ...row, parsed: { ...row.parsed, ...booked } }
      }))
    } catch (err: any) {
      setAnalyzeError(`Kurs nije dostupan: ${err.message}. Prepoznavanje je zaustavljeno.`)
      setAnalyzing(false)
      return
    }
    setProgress(30)

    // A partner the account did not find, by its exact name.
    const byName = new Map<string, any>()
    partners.forEach(pt => { if (pt.name) byName.set(String(pt.name).trim().toLowerCase(), pt) })
    // Every row starts afresh: a second run must not keep an earlier run's
    // links or classification, nor anything accepted before it.
    const fresh = rowsWithRates.map(r => r.already_imported ? r : {
      ...makeImportRow(r.parsed),
      override_partner_id: r.override_partner_id, override_partner_name: r.override_partner_name,
      import_hash: r.import_hash, already_imported: r.already_imported,
    })
    const withPartners = fresh.map(r => {
      if (r.override_partner_id || r.already_imported) return r
      const pt = byName.get((r.parsed.partner_name || '').trim().toLowerCase())
      return pt ? { ...r, override_partner_id: pt.id, override_partner_name: pt.name } : r
    })

    // The partners' earlier lines and bills, newest first.
    const partnerIds = [...new Set(withPartners.map(r => r.override_partner_id).filter(Boolean))]
    const HISTORY = 'id, partner_id, pl_category, pl_subcategory, department, revenue_stream, project_id'
    let pastLines: any[] = []
    let pastBills: any[] = []
    let splitIds = new Set<string>()
    /** What recognition could not read, every sentence of it: one never replaces another. */
    const recognitionNotes: string[] = []
    try {
      pastLines = await fetchByIds<any>(partnerIds, async chunk => ({
        data: await fetchAllPages<any>((from, to) => supabase.from('transactions')
          .select(`${HISTORY}, transaction_date, created_at, tx_subtype`)
          .eq('company_id', company).eq('type', 'direct').is('deleted_at', null).in('partner_id', chunk)
          .order('transaction_date', { ascending: false }).order('created_at', { ascending: false }).order('id').range(from, to)),
        error: null,
      }), 50)
      pastBills = await fetchByIds<any>(partnerIds, async chunk => ({
        data: await fetchAllPages<any>((from, to) => supabase.from('invoices')
          .select(`${HISTORY}, invoice_date, created_at, type`)
          .eq('company_id', company).eq('document_type', 'invoice').eq('pl_impact', true).is('deleted_at', null).in('partner_id', chunk)
          .order('invoice_date', { ascending: false }).order('created_at', { ascending: false }).order('id').range(from, to)),
        error: null,
      }), 50)
      const splitRows = await fetchByIds<any>(pastLines.map(t => t.id), chunk =>
        supabase.from('pl_splits').select('source_id').eq('source', 'transaction').in('source_id', chunk))
      splitIds = new Set(splitRows.map(r => r.source_id))
    } catch (err: any) {
      recognitionNotes.push(`Ranija knjiženja partnera nisu pročitana, pa raspodela po istoriji nije predložena: ${err.message || err}`)
      setAnalyzeError(recognitionNotes.join(' '))
    }
    setProgress(70)

    const asBooking = (r: any, date: string): PastBooking => ({
      date, pl_category: r.pl_category ?? null, pl_subcategory: r.pl_subcategory ?? null,
      department: r.department ?? null, revenue_stream: r.revenue_stream ?? null,
      project_id: r.project_id ?? null, split: splitIds.has(r.id),
    })
    const linesOf = (partnerId: string, subtype: string) => pastLines
      .filter(t => t.partner_id === partnerId && (t.tx_subtype || 'expense') === subtype)
      .map(t => asBooking(t, t.transaction_date))
    const billsOf = (partnerId: string, type: string) => pastBills
      .filter(b => b.partner_id === partnerId && b.type === type)
      .map(b => ({ ...asBooking(b, b.invoice_date), split: false }))

    const REASON: Record<string, string> = { reference: 'poziv na broj', number: 'broj fakture u opisu', amount: 'isti iznos' }
    const taken = new Set<string>()
    /** Rows no regular open bill matched: they may name a SEF invoice from before books start. */
    const noBill: { index: number; row: ImportRow; isExpense: boolean; amount: number }[] = []
    const result = withPartners.map((r, index) => {
      if (r.already_imported || r.override_tx_type === 'passthrough') return r
      const p = r.parsed
      const isExpense = (p.debit || 0) > 0
      const amount = isExpense ? (p.debit || 0) : (p.credit || 0)
      const subtype = isExpense ? 'expense' : 'revenue'
      const match = matchOpenInvoice({
        partnerId: r.override_partner_id || null, isExpense, amount, currency: p.currency || 'RSD',
        date: formatDate(p.date), reference: p.reference_number || '', description: p.description || '',
      }, openInvoices, taken)

      if (match?.kind === 'invoice') {
        taken.add(match.invoiceId)
        const inv = openInvoices.find(i => i.id === match.invoiceId)
        return {
          ...r, override_tx_type: 'invoice_payment' as const, override_tx_subtype: subtype as 'expense' | 'revenue',
          override_linked_invoice_id: match.invoiceId, override_linked_invoice_ids: [match.invoiceId],
          recognition: { sure: true, label: `Faktura ${inv?.invoice_number || ''} · ${REASON[match.reason]}`.replace('  ', ' ') },
        }
      }
      if (match?.kind === 'ambiguous') {
        return {
          ...r, override_tx_type: 'invoice_payment' as const, override_tx_subtype: subtype as 'expense' | 'revenue',
          recognition: { sure: false, label: `${match.candidates.length} otvorene fakture odgovaraju (${REASON[match.reason]}) — izaberite koju plaća` },
        }
      }

      const partnerId = r.override_partner_id
      if (!partnerId) return r
      noBill.push({ index, row: r, isExpense, amount })
      const fromLines = classifyFromHistory(linesOf(partnerId, subtype))
      const fromBills = fromLines ? null : classifyFromHistory(billsOf(partnerId, subtype))
      const c = fromLines || fromBills
      if (!c) return r
      const f = c.fields
      const cat = plCategories.find(x => x.name === f.pl_category)
      const sub = plSubcategories.find(x => x.name === f.pl_subcategory && x.category_id === cat?.id)
      const dept = departments.find(x => x.name === f.department)
      const what = fromLines
        ? (c.count === 1 ? 'Kao prethodno plaćanje' : `Kao prethodnih ${c.count} plaćanja`)
        : (c.count === 1 ? 'Kao prethodna faktura partnera' : `Kao prethodnih ${c.count} faktura partnera`)
      // A partner still owed a bill may be being paid for it: booked as a cost
      // as well, the bill's cost would count twice. So is one whose only
      // history is bills. Neither is ever "sure".
      const billOpen = hasOpenBill(partnerId, isExpense, openInvoices)
      const sure = c.sure && !!fromLines && !billOpen
      const label = billOpen ? `${what} — partner ima otvorenu fakturu, proverite da li je plaća`
        : c.split ? `${what} — poslednje je bilo podeljeno, proverite podelu`
        : sure ? what : `${what} — ${fromLines ? 'ranije različito' : 'po fakturama, ne po plaćanjima'}, proverite`
      return {
        ...r, override_tx_type: 'direct' as const, override_tx_subtype: subtype as 'expense' | 'revenue',
        override_pl_category_id: cat?.id || '', override_pl_category_name: f.pl_category || '',
        override_pl_subcategory_id: sub?.id || '', override_pl_subcategory_name: f.pl_subcategory || '',
        override_department_id: dept?.id || '', override_department_name: f.department || '',
        override_revenue_stream: f.revenue_stream || '',
        override_project_id: f.project_id || '',
        recognition: { sure, label },
      }
    })

    // ── A SEF invoice from before books start, named by the line ────────────
    //
    // Only where no regular open bill matched: a regular match always wins.
    // Named by its number and owed amount (matchPreBooks), proposed and never
    // accepted by itself — closing it adds it to the opening balance.
    if (booksStart && noBill.length > 0) {
      const lists: Record<string, { items: PreBooksCandidate[]; error: string }> = { ...preBooksLists }
      const wanted = new Map<string, { partnerId: string; isExpense: boolean }>()
      for (const n of noBill) {
        const key = preBooksListKey(company, n.row.override_partner_id, n.isExpense)
        if (!(key in lists)) wanted.set(key, { partnerId: n.row.override_partner_id, isExpense: n.isExpense })
      }
      const failed: string[] = []
      await Promise.all(Array.from(wanted.entries()).map(async ([key, w]) => {
        try {
          lists[key] = { items: await loadPreBooksCandidates(supabase as any, company, w.partnerId, w.isExpense), error: '' }
        } catch (err: any) {
          const why = PRE_BOOKS_PICK_TEXT.loadFailed(err?.message || String(err))
          lists[key] = { items: [], error: why }
          failed.push(why)
        }
      }))
      setPreBooksLists(lists)
      if (failed.length > 0) {
        recognitionNotes.push(failed[0])
        setAnalyzeError(recognitionNotes.join(' '))
      }
      const proposed = new Set<string>()
      for (const n of noBill) {
        const p = n.row.parsed
        const items = (lists[preBooksListKey(company, n.row.override_partner_id, n.isExpense)]?.items || [])
          .filter(c => !proposed.has(preBooksKey(c)))
        const hit = matchPreBooks({
          partnerId: n.row.override_partner_id, isExpense: n.isExpense, amount: n.amount, currency: p.currency || 'RSD',
          date: formatDate(p.date), reference: p.reference_number || '', description: p.description || '',
        }, items)
        if (!hit) continue
        proposed.add(preBooksKey(hit))
        const before = result[n.index]
        result[n.index] = {
          ...n.row, override_tx_type: 'invoice_payment' as const, override_tx_subtype: n.isExpense ? 'expense' : 'revenue',
          override_pre_books: hit,
          override_before_pre_books: classificationOf(before),
          recognition: { sure: false, label: PRE_BOOKS_PICK_TEXT.proposal(hit, booksStart) },
        }
      }
    }

    // The keys are the rows' own, as they are now: the bank may have changed
    // and the rows been keyed again while recognition ran.
    setRows(prev => {
      const now = new Map(prev.map(p => [p.parsed.id, p]))
      return result.map(r => {
        const p = now.get(r.parsed.id)
        if (!p) return r
        const status: RowStatus = p.already_imported ? 'rejected' : r.already_imported ? 'pending' : r.status
        return { ...r, import_hash: p.import_hash, already_imported: p.already_imported, status }
      })
    })
    setProgress(100)
    setAnalyzing(false)
    setStep('review')
  }

  /**
   * Correct what the file said about a line.
   *
   * Everything downstream -- the posting, the totals, the date range, the AI
   * proposal -- already reads `parsed`, so a correction needs no plumbing of
   * its own and cannot be read by one place and missed by another.
   *
   * `import_hash` lives on the row, NOT here, and is taken once from the file
   * before any of this. A correction therefore leaves it alone, which is the
   * point: it answers "has this line of this file been imported already?",
   * and recomputing it would make a corrected row look new and quietly undo
   * the protection against importing the same statement twice.
   */
  /**
   * Undo an import: delete everything it posted.
   *
   * The same counting, the same warning and the same single-transaction
   * delete the statement dialog does, from the shared module -- because the
   * dangerous part is not the delete, it is the SENTENCE, and two copies of
   * it would drift apart.
   */
  const deleteImport = async (log: any) => {
    const batchId: string = log.filing_ref
    if (!batchId || deletingBatch) return
    setHistoryError(''); setHistoryNotice('')
    setDeletingBatch(batchId)
    try {
      const counts = await gatherDeletion(supabase, batchId)
      if (!window.confirm(deletionWarning(log.file_name, counts))) { setDeletingBatch(null); return }
      setHistoryNotice(deletionSummary(await deleteStatementBatch(supabase, batchId), counts))
      setHistoryRefresh(n => n + 1)
      onImported()
    } catch (err: any) {
      setHistoryError(`Uvoz nije obrisan: ${err.message}`)
    }
    setDeletingBatch(null)
  }

  const updateParsed = useCallback((id: string, patch: Partial<ParsedRow>) => {
    setRows(prev => correctLine(prev, id, patch))
  }, [])

  const updateRow = useCallback((id: string, updates: Partial<ImportRow>) => {
    setRows(prev => prev.map(r => r.parsed.id === id ? { ...r, ...updates } : r))
  }, [])

  // ── A row that moves a revolving line's balance ───────────────────────────
  //
  // Ported from Mintflow (7db6c39, 75605b0, 3901898, a21da84, bb08b4d). The
  // owner books every statement through this import, so it records the same
  // two movements the bank statement does, through the same write path
  // (`recordCreditMovement`), the same currency rule (`creditPayment.ts`) and
  // the same pre-flight: the two doors must not disagree.
  //
  //   A DRAWDOWN is recorded BESIDE the revenue row on the loan stream that
  //   already books the money arriving, never instead of it.
  //
  //   A PRINCIPAL REPAYMENT is a credit payment on a revolving line that ticks
  //   no instalment: a facility has no scheduled principal row to tick, so the
  //   whole bank line is one `repay` movement plus one principal leg.

  /** The revolving lines, which are the only ones a movement can be on. */
  const revolvingCredits = useMemo(
    () => credits.filter((c: any) => c.kind === 'revolving'), [credits])

  /**
   * The revolving line whose PRINCIPAL this row repays, or ''.
   *
   * A credit payment on a revolving line that ticks no instalment. On an
   * annuity the same row pays nothing and is refused (`paysNothing`).
   */
  const repaysPrincipal = (r: ImportRow): string =>
    r.override_tx_type === 'credit_payment'
    && r.override_installment_ids.length === 0
    && !!r.override_credit_id
    && revolvingCredits.some((c: any) => c.id === r.override_credit_id)
      ? r.override_credit_id
      : ''

  /** A row in a sentence: its date and what the bank wrote. */
  const rowLabel = (r: ImportRow) => `${fmtDate(formatDate(r.parsed.date))} ${r.parsed.description || ''}`.trim()

  /** "rata #3", or "rata" when its number is not on screen. */
  const instalmentName = (r: ImportRow, id: string): string => {
    const no = (bulkInstallments[r.parsed.id] || []).find((i: any) => i.id === id)?.installment_no
    return no == null ? 'rata' : `rata #${no}`
  }

  /** The movements already on file for a line, paged — the read `refuseMovement` is weighed against. */
  const movementsOf = (creditId: string) => fetchAllPages<CreditMovement>((from, to) =>
    supabase.from('credit_movements')
      .select('id, moved_on, kind, amount')
      .eq('credit_id', creditId)
      .order('moved_on').order('id')
      .range(from, to))

  /**
   * A line opened from a row: added to the list and chosen on the row.
   *
   * Read back rather than taken from the form, so the list shows the line as
   * it was saved. The form writes no draw; the row's posting records it, once.
   *
   * A read-back that fails is NOT papered over with guessed dates: the line
   * is listed and chosen, marked `unread`, and the pre-flight refuses the row
   * by name. (The pre-flight reads every line it weighs afresh anyway.)
   */
  const lineOpened = async (from: { rowId: string }, created?: CreatedLine) => {
    if (!created) return
    let saved: any = null
    try {
      const { data, error } = await supabase.from('credits')
        .select('id,name,bank,rate_description,currency,kind,credit_limit,disbursement_date,maturity_date')
        .eq('id', created.id).single()
      if (!error && data && data.id === created.id) saved = { ...data, currency: data.currency || 'RSD' }
    } catch { /* left unread; the pre-flight says so */ }
    const theLine = saved ?? { ...created, rate_description: null, unread: true }
    setCredits(prev => [...prev.filter((c: any) => c.id !== theLine.id), theLine]
      .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name))))
    updateRow(from.rowId, {
      override_tx_type: 'direct', override_revenue_stream: REVENUE_STREAM.loans, override_drawdown_credit_id: theLine.id,
    })
  }

  const toggleExpand = (id: string) => setExpandedRow(prev => prev === id ? null : id)
  const acceptRow = (id: string) => updateRow(id, { status: 'accepted' })
  const rejectRow = (id: string) => updateRow(id, { status: 'rejected' })
  // Vec uvezeni redovi se namjerno preskacu: baza bi ih ionako odbila, a
  // prihvatanje bi korisniku prikazalo broj koji nikad nece biti proknjizen.
  /** A payment of a bill that names no bill: accepted only one by one, on purpose. */
  const unlinkedBillPayment = (r: ImportRow) => r.override_tx_type === 'invoice_payment'
    && !r.override_linked_invoice_id && !(r.override_linked_invoice_ids?.length > 0) && !r.override_pre_books
  /**
   * The row without its pre-books invoice: back to how recognition had
   * classified it before proposing one (the partner's history), waiting.
   */
  const withoutPreBooks = (row: ImportRow): Partial<ImportRow> => ({
    ...(row.override_before_pre_books || {}),
    override_pre_books: null, override_before_pre_books: null, status: 'pending' as RowStatus,
  })
  /** A SEF invoice from before books start, closed by the row: it joins the opening balance, so it is accepted only one by one. */
  const preBooksPayment = (r: ImportRow) => r.override_tx_type === 'invoice_payment' && !!r.override_pre_books
  const acceptAll = () => setRows(prev => prev.map(r =>
    r.already_imported || unlinkedBillPayment(r) || preBooksPayment(r) ? r : { ...r, status: 'accepted' as RowStatus }))
  /** Only what the rules were sure of; the rest stays waiting. */
  const acceptSure = () => setRows(prev => prev.map(r =>
    !r.already_imported && r.status === 'pending' && r.recognition?.sure && !preBooksPayment(r) ? { ...r, status: 'accepted' as RowStatus } : r))
  const rejectAll = () => setRows(prev => prev.map(r => ({ ...r, status: 'rejected' as RowStatus })))

  /**
   * The company account this statement goes on, or why it cannot be posted
   * (services/statementAccount.ts). A bank with no account in Settings posts
   * as before, with no statement lines.
   */
  /** Every row carries its key for this company and bank. */
  const rowsKeyed = (): boolean =>
    !!company && !!bank && hashedFor === `${company}|${bank}` && rows.every(r => !!r.import_hash)
  const statementTarget = (): StatementTarget => {
    if (!company || !bank) return { account: null, why: null }
    if (accountsError) return { account: null, why: withStop(accountsError) }
    // *(plan wording, Task 4)*
    if (accountsFor !== company) return { account: null, why: 'Računi firme se još učitavaju.' }
    // Every row needs its own key for this company and bank before anything
    // is posted: it decides what is already imported and which line is whose.
    // *(plan wording, Task 4)*
    if (rows.length > 0 && !rowsKeyed()) {
      return { account: null, why: 'Stavke izvoda se još pripremaju za izabranu banku.' }
    }
    return chooseStatementAccount({
      accounts: companyAccounts.filter(a => a.company_id === company),
      banks: banks.map((b: any) => ({ id: b.id, name: b.name })),
      bankId: bank,
      chosenId: chosenAccountId,
      currencies: rows.map(r => r.parsed.currency),
      halcomOwnAccounts: statementHalcomAccounts(),
    })
  }
  /**
   * The own accounts a Halcom statement names. Halcom rows without them (a
   * file that named none) are a Halcom statement all the same: refused, never
   * put on an account chosen by hand.
   */
  const statementHalcomAccounts = (): string[] | null =>
    halcomOwnAccounts ?? (rows.some(r => r.parsed.source_format === 'halcom') ? [] : null)
  /**
   * Every row of the statement that moves the account: accepted, rejected
   * and waiting alike (the owner's decision). An already imported row has
   * its line from the post that booked it.
   */
  const statementLineRows = (list: ImportRow[]): ImportRow[] =>
    list.filter(r => !r.already_imported && signedBankAmount(r.parsed.debit, r.parsed.credit) !== 0)
  /**
   * A line's key, unique per account, so posting the file again never writes
   * a row twice: Halcom's own id of the line, otherwise the row's import key.
   */
  const lineKeyOf = (r: ImportRow): string =>
    r.parsed.source_format === 'halcom' && r.parsed.natural_key ? r.parsed.natural_key : r.import_hash
  /** A line's date: a Halcom statement's lines carry its cover's date (20261130150000). */
  const lineDateOf = (r: ImportRow): string => halcomCover ? halcomCover.date : formatDate(r.parsed.date)

  const postAccepted = async () => {
    setStep('posting'); setProgress(0); setAnalyzeError(''); setDoneNote(''); setRecordRefusal('')
    setMovementNotes([]); setScheduleWrote([])
    // Idempotentnost — vidi 20260826100000_import_idempotency.sql. First, so
    // the statement lines and every booking of this post share it.
    const importBatchId = crypto.randomUUID()
    const target = statementTarget()
    if (target.why) {
      setAnalyzeError(`${target.why} Ništa nije proknjiženo.`)
      setStep('review')
      return
    }
    const lineRows = target.account ? statementLineRows(rows) : []
    const accepted = rows.filter(r => r.status === 'accepted')
    let done = 0
    // Every write below can succeed while the result is still not what the
    // rows promised — see services/settlementCheck.ts. Collected as the run
    // goes, checked once at the end.
    const settlementExpectations: Expectation[] = []
    const localPartners = [...partners]
    // The four stored columns of a row: as the analysis step attached them
    // when the amount is the one it booked, otherwise at the NBS rates for
    // the row's date.
    const bookRow = makeBooker()
    const bookFor = async (p: any, amount: number): Promise<BookAmounts> => {
      const attached = attachedBook(p)
      const analysedAmount = (p.debit || 0) > 0 ? (p.debit || 0) : (p.credit || 0)
      if (attached && analysedAmount === amount) return attached
      return bookRow(amount, p.currency, formatDate(p.date))
    }

    // Pre-flight: svi kursevi se provjere PRIJE prvog upisa, da import ne
    // ostane napola odradjen. Valuta kredita se takodje provjeri ovdje.
    // An advance with no project, a split, or an invoice is refused by the
    // database partway through the run; refused here, before the first write.
    for (const row of accepted) {
      const why = whyAdvanceNotSavable({
        type: row.override_tx_type, subtype: row.override_tx_subtype, isAdvance: row.override_is_advance,
        projectId: projectIdFromInput(row.override_project_id),
        splitLines: row.override_pl_splits.length,
      })
      if (why) {
        setAnalyzeError(`${formatDate(row.parsed.date)} ${row.parsed.description || ''}: ${why} Ništa nije proknjiženo.`)
        setStep('review')
        return
      }
    }
    // ── The silent no-op, closed ──────────────────────────────────────────
    //
    // A credit payment that names a credit and ticks no instalment used to be
    // posted as a bare bank line that touched nothing on the credit, and
    // nothing on screen said so. On a REVOLVING line such a row is a principal
    // repayment (`repaysPrincipal`) and is booked as one. On an annuity it
    // still pays nothing, and is refused here, by name, before the first write
    // (Mintflow a486e4a, 75605b0).
    const paysNothing = accepted.find(r =>
      r.override_tx_type === 'credit_payment'
      && r.override_credit_id
      && r.override_installment_ids.length === 0
      && !repaysPrincipal(r))
    if (paysNothing) {
      const creditName = credits.find((c: any) => c.id === paysNothing.override_credit_id)?.name || 'koji je izabran'
      setAnalyzeError(
        `${rowLabel(paysNothing)} navodi kredit ${creditName} i ništa na njemu ne plaća: nije izabrana nijedna rata. `
        + 'Označite rate koje je ova uplata zatvorila. Ništa nije proknjiženo.')
      setStep('review')
      return
    }
    // The credit legs' headings, before the first write: an import with a
    // credit payment and no system category for it is refused whole.
    let creditHeads: CreditLegs | null = null
    if (accepted.some(r => r.override_tx_type === 'credit_payment'
      && (r.override_installment_ids.length > 0 || repaysPrincipal(r)))) {
      try {
        creditHeads = creditLegsFrom(systemCategories.map)
      } catch (err: any) {
        setAnalyzeError(`${err.message} Ništa nije proknjiženo.`)
        setStep('review')
        return
      }
    }
    // A SEF invoice from before books start, closed by a row: still offered
    // for the row's partner and direction (either may have changed since).
    const preBooksPicks: PreBooksPick[] = []
    for (const row of accepted) {
      const pick = row.override_tx_type === 'invoice_payment' ? row.override_pre_books : null
      if (!pick) continue
      const label = `${formatDate(row.parsed.date)} ${row.parsed.description || ''}`.trim()
      const key = preBooksListFor(row)
      const offered = key ? (preBooksLists[key]?.items || []) : []
      if (!booksStart || !offered.some(c => preBooksKey(c) === preBooksKey(pick))) {
        setAnalyzeError(`${label}: ${PRE_BOOKS_PICK_TEXT.notOffered(pick, booksStart || '')}`)
        setStep('review')
        return
      }
      preBooksPicks.push({ rowId: row.parsed.id, rowLabel: label, candidate: pick, partnerId: row.override_partner_id })
    }
    try {
      for (const row of accepted) {
        const p = row.parsed
        await bookFor(p, Math.abs(p.debit || p.credit || 0))
        // The credit whose own currency this row is paid in or moves: the one
        // whose instalments it pays, the revolving line whose principal it
        // repays, or the revolving line it draws on.
        const creditId = row.override_tx_type === 'credit_payment'
          && (row.override_installment_ids.length > 0 || repaysPrincipal(row))
          ? row.override_credit_id
          : drawdownOf(row)
        if (creditId) {
          const credit = credits.find((c: any) => c.id === creditId)
          checkCreditCurrency(credit?.currency, credit?.name)
        }
      }
      // A pre-books invoice is booked at the rates of its own date.
      for (const { candidate } of preBooksPicks) {
        if (candidate.issueDate) await bookRow(candidate.amount, candidate.currency, candidate.issueDate)
      }
    } catch (err: any) {
      setAnalyzeError(err instanceof UnsupportedCreditCurrencyError
        ? `${err.message}. Ništa nije proknjiženo.`
        : `Kurs nije dostupan: ${err.message}. Ništa nije proknjiženo.`)
      setStep('review')
      return
    }

    // ── Invoices indexed to another currency, weighed first ───────────────
    //
    // Settled at the index currency's rate on the statement date, with the
    // difference booked automatically, per invoice, also when a line pays
    // several (services/indexedPayment.ts). Both what that needs are asked
    // here, before the first write: the rate (never guessed) and the
    // currency-difference template. A line missing either is refused, so no
    // indexed invoice is ever linked without its difference.
    const indexedRates: Record<string, PaymentRates> = {}
    const indexedRatesFor = async (inv: any, payCurrency: string | null | undefined, date: string): Promise<PaymentRates> => {
      const key = `${inv.index_currency}|${inv.currency}|${payCurrency}|${date}`
      if (!indexedRates[key]) indexedRates[key] = await paymentDateRates(inv, payCurrency, date)
      return indexedRates[key]
    }
    const fxScriptOf = (row: ImportRow) => quickFillScripts.find(sc => sc.id === row.override_fx_script_id)
      || findCurrencyDifference(quickFillScripts)
    for (const row of accepted) {
      if (row.override_tx_type !== 'invoice_payment' || row.override_pre_books) continue
      const ids = row.override_linked_invoice_ids?.length > 0
        ? row.override_linked_invoice_ids
        : row.override_linked_invoice_id ? [row.override_linked_invoice_id] : []
      const label = `${formatDate(row.parsed.date)} ${row.parsed.description || ''}`.trim()
      for (const id of ids) {
        const inv = openInvoices.find(i => i.id === id)
        if (!settlesAsIndexed(inv)) continue
        if (!fxScriptOf(row)) {
          setAnalyzeError(`${label}: ${templateRefusal(inv)} Ništa nije proknjiženo.`)
          setStep('review')
          return
        }
        try {
          await indexedRatesFor(inv, row.parsed.currency, formatDate(row.parsed.date))
        } catch (err) {
          setAnalyzeError(`${label}: ${rateRefusal(inv, formatDate(row.parsed.date), err)} Ništa nije proknjiženo.`)
          setStep('review')
          return
        }
      }
    }

    // ── The movements this import would record, weighed first ─────────────
    //
    // `recordCreditMovement` asks `refuseMovement` again against what the
    // database holds when it writes, and it stays the only write path. This
    // asks the SAME pure function, with the same bounds (the limit with its
    // name and currency, Mintflow 3901898), before the first row is written:
    // a draw over the limit refused halfway through the run would stop it
    // with the statement half in.
    //
    // ONE LIST OF PLANNED MOVEMENTS, taken in date order (the file's order
    // within a day), each weighed against its line's ledger as read once PLUS
    // the movements planned before it here. So two draws that each fit alone
    // and not together are caught, and the row named is the one that breaks
    // the limit, whatever order the file lists them in.
    const refuse = (sentence: string) => { setAnalyzeError(sentence); setStep('review') }
    type Planned = { row: ImportRow; movement: CreditMovement & { credit_id: string } }
    const planned: Planned[] = []
    /**
     * The lines this import moves, as they are NOW, read when Proknjiži is
     * pressed. The list on screen was read when the dialog opened, and a limit
     * lowered or a date corrected on Krediti since then is what the database
     * will weigh the movement against (Mintflow a21da84).
     */
    const fresh: Record<string, any> = {}
    try {
      // ── Every ticked instalment is still on file, for its own credit ──────
      //
      // A payment whose instalment is gone would post its bank line and settle
      // nothing. Asked once, here, so it is never found out mid-run.
      const ticked = accepted.filter(r => !r.already_imported
        && r.override_tx_type === 'credit_payment' && r.override_installment_ids.length > 0)
      const tickedIds = Array.from(new Set(ticked.flatMap(r => r.override_installment_ids)))
      if (tickedIds.length > 0) {
        const onFile = await fetchByIds<any>(tickedIds, chunk =>
          supabase.from('credit_installments').select('id, credit_id, installment_no').in('id', chunk))
        const byId = new Map(onFile.map(i => [i.id, i]))
        for (const r of ticked) {
          for (const id of r.override_installment_ids) {
            const found = byId.get(id)
            if (found && (!found.credit_id || found.credit_id === r.override_credit_id)) continue
            refuse(`${rowLabel(r)}: ${instalmentName(r, id)} označena na ovoj stavci više nije u evidenciji kredita `
              + `${credits.find((c: any) => c.id === r.override_credit_id)?.name || 'koji je izabran'}. `
              + 'Izaberite kredit ponovo da se njegove rate učitaju iznova. Ništa nije proknjiženo.')
            return
          }
        }
      }

      const involved = Array.from(new Set(accepted
        .filter(r => !r.already_imported)
        .map(r => drawdownOf(r) || repaysPrincipal(r))
        .filter(Boolean)))
      if (involved.length > 0) {
        const { data: lines, error: linesErr } = await supabase.from('credits')
          .select('id,name,bank,currency,kind,status,credit_limit,disbursement_date,maturity_date,principal_amount')
          .in('id', involved)
        if (linesErr) throw linesErr
        // A missing currency reads as RSD, as in the list above.
        for (const c of lines || []) fresh[c.id] = { ...c, currency: c.currency || 'RSD' }
      }

      for (const row of accepted) {
        // A row already in the database is refused by it and posts nothing,
        // so its movement is not counted against the line either.
        if (row.already_imported) continue
        // A drawdown (money in) or a principal repayment (money out).
        const drawsOn = drawdownOf(row)
        const lineId = drawsOn || repaysPrincipal(row)
        if (!lineId) continue
        const kind: 'draw' | 'repay' = drawsOn ? 'draw' : 'repay'
        const p = row.parsed
        // A line opened from a row whose read-back failed: the dates it was
        // saved with are not known here, and guessing them is how a draw the
        // pre-flight accepted gets refused mid-run.
        const listed = revolvingCredits.find((c: any) => c.id === lineId)
        if (listed?.unread) {
          refuse(`${rowLabel(row)}, ${listed.name}: nova linija nije mogla da se pročita posle čuvanja, `
            + 'pa se ne zna sa kojim datumima je sačuvana. Zatvorite Bulk import i otvorite ga ponovo: '
            + 'linija je sačuvana i biće na listi. Ništa nije proknjiženo.')
          return
        }
        const theLine = fresh[lineId]
        if (!theLine || theLine.kind !== 'revolving' || (theLine.status && theLine.status !== 'active')) {
          refuse(`${rowLabel(row)}: linija ${kind === 'draw' ? 'sa koje se povlači' : 'kojoj se vraća glavnica'} `
            + 'nije aktivna revolving linija. Ništa nije proknjiženo.')
          return
        }
        // Which way the money went is the movement's kind, so it has to agree:
        // a repayment leaves the account, a drawdown arrives on it.
        if (kind === 'draw' && (p.debit || 0) > 0) {
          refuse(`${rowLabel(row)}, ${theLine.name}: povlačenje sa revolving linije je uplata na račun, a ova stavka je isplata. Ništa nije proknjiženo.`)
          return
        }
        if (kind === 'repay' && (p.credit || 0) > 0) {
          refuse(`${rowLabel(row)}, ${theLine.name}: povraćaj glavnice je isplata sa računa, a ova stavka je uplata. Ništa nije proknjiženo.`)
          return
        }
        // ── A movement is always in the line's currency ──────────────────
        //
        // Read off the row's book columns by the same rule an instalment is
        // paid by (`payableInCreditCurrency`): the dinar figure for a dinar
        // line, the euro figure for a euro one. A euro bank line against a
        // dinar line moves the line by dinars; the bank account's figure is
        // never written as the line's (Review Focus 2). The principal leg of
        // a repayment books the same figure (`creditLegBooker`).
        const own = (kind === 'draw' ? p.credit : p.debit) || 0
        const rowBook = await bookFor(p, own)
        let amount: number
        try {
          amount = payableInCreditCurrency(checkCreditCurrency(theLine.currency, theLine.name), rowBook)
        } catch (err: any) {
          refuse(`${rowLabel(row)}: ${err.message}. Ništa nije proknjiženo.`)
          return
        }
        planned.push({
          row,
          movement: { credit_id: lineId, moved_on: formatDate(p.date), kind, amount: Math.round(amount * 100) / 100 },
        })
      }
      // Stable: rows of one date keep the file's order.
      planned.sort((a, b) => a.movement.moved_on.localeCompare(b.movement.moved_on))

      const ledger: Record<string, CreditMovement[]> = {}
      const today = new Date().toISOString().slice(0, 10)
      const duplicates: string[] = []
      for (const { row, movement } of planned) {
        const theLine = fresh[movement.credit_id]
        if (!ledger[movement.credit_id]) {
          ledger[movement.credit_id] = await movementsOf(movement.credit_id)
          // A principal with no movement behind it (Ruling R14), asked of the
          // ledger as read, before this import's own rows are added: the
          // mirror would overwrite it with the first of them, unsaid.
          const unopened = refuseUnopenedLine(theLine || {}, ledger[movement.credit_id])
          if (unopened) {
            refuse(`${rowLabel(row)}: ${unopened} Ništa nije proknjiženo.`)
            return
          }
        }
        const refused = refuseMovement(movement, ledger[movement.credit_id], {
          drawnOn: theLine?.disbursement_date,
          maturity: theLine?.maturity_date,
          today,
          limit: theLine?.credit_limit == null ? null : Number(theLine.credit_limit),
          name: theLine?.name ?? undefined,
          currency: theLine?.currency ?? undefined,
        })
        if (refused) {
          refuse(`${rowLabel(row)}, ${theLine?.name || 'linija'}: ${refused} Ništa nije proknjiženo.`)
          return
        }
        const same = identicalMovements(movement, ledger[movement.credit_id])
        if (same.length > 0) {
          duplicates.push(
            `${rowLabel(row)}: ${theLine?.name || 'linija'} već ima `
            + `${same.length === 1 ? 'kretanje' : `${same.length} kretanja`} od `
            + `${fmtMoney(Number(movement.amount), theLine?.currency || 'RSD')} `
            + `(${movement.kind === 'draw' ? 'povlačenje' : 'povraćaj glavnice'}) na dan ${fmtDate(movement.moved_on)}`)
        }
        ledger[movement.credit_id] = [...ledger[movement.credit_id], movement]
      }

      // ── A duplicate is a QUESTION, not a refusal ────────────────────────
      //
      // A line may legitimately be drawn twice for the same sum on one day, so
      // this cannot be a rule. It is asked before anything is written, because
      // afterwards both rows are individually legitimate and nothing about
      // them reads as wrong. Posting the same movements again is the answer.
      const signature = JSON.stringify(planned.map(x => x.movement))
      if (duplicates.length > 0 && acknowledgedDuplicates.current !== signature) {
        acknowledgedDuplicates.current = signature
        // Each sentence ends on its date, which `fmtDate` writes with its dot.
        refuse(`${duplicates.join(' ')} Ništa nije proknjiženo — pritisnite „Proknjiži“ ponovo da `
          + `${duplicates.length === 1 ? 'ga' : 'ih'} ipak upišete.`)
        return
      }
    } catch (err: any) {
      refuse('Kreditne linije, njihova kretanja ili označene rate nisu mogli da se pročitaju, pa ništa nije '
        + `proknjiženo: ${withoutStop(err?.message || String(err))}.`)
      return
    }
    const movementOfRow = new Map(planned.map(x => [x.row, x.movement] as const))
    /** What the post leaves the owner to act on; the done screen shows it. */
    const notesToActOn: string[] = []
    /** What a recorded movement wrote into its schedule: to see. */
    const notesToSee: string[] = []
    /** The lines a movement of this post was recorded on, and its schedule rewritten. */
    const linesMoved: string[] = []
    /**
     * Rows whose bank line IS written and whose credit work (a movement, a
     * principal leg, the instalments it settles) is not yet. A stop whose
     * take-back fails must not leave the owner to "post again": that line
     * would be recognised and skipped, and what it carries never written.
     *
     * Keyed by the row itself, as `movementJobs` is, and named by its label
     * (P4): two rows of one date and one description are two rows, and the
     * first to finish must not take the other's name out of the sentence.
     */
    const halfPosted = new Map<ImportRow, string>()

    // ── The statement's lines, before any booking ─────────────────────────
    //
    // A line for every row (accepted, rejected, waiting), and the Halcom
    // cover, so each booking below can point at its line. A row already on
    // the account answers its existing line and writes nothing. Refused, it
    // is refused whole and nothing is booked.
    const lineIdOf: Record<string, string> = {}
    let linesInserted = 0
    if (target.account) {
      try {
        const { ids, inserted } = await recordStatement(supabase as any, target.account.id, importBatchId,
          lineRows.map(r => ({
            key: lineKeyOf(r),
            statementNumber: r.parsed.statement_number || null,
            date: lineDateOf(r),
            amount: signedBankAmount(r.parsed.debit, r.parsed.credit),
          })), halcomCover)
        lineRows.forEach((r, i) => { lineIdOf[r.parsed.id] = ids[i] })
        linesInserted = inserted
      } catch (err: any) {
        setAnalyzeError(`${STATEMENT_ACCOUNT_TEXT.linesFailed(withoutStop(err?.message || String(err)))} Ništa nije proknjiženo.`)
        setStep('review')
        return
      }
    }
    /** The line a row's booking points at, spread into its insert; nothing when it has none. */
    const lineLink = (row: ImportRow) => lineIdOf[row.parsed.id] ? { statement_line_id: lineIdOf[row.parsed.id] } : {}

    /** Bookings of this post written so far: what a failure has to take back. */
    let bookingsWritten = 0
    /** Currency differences written so far: they carry no batch, so a failure cannot take them back. */
    let fxWritten = 0
    /**
     * Takes back what this post wrote when it cannot finish (controller's
     * ruling 2): its bookings by the statement delete, then its lines and
     * cover, so no line is left in a batch no statement record names. What
     * could not be taken back, in the database's words.
     */
    /** What the statement delete answered when it took this post back: which lines it repriced. */
    let takenBack: any = null
    const giveUp = async (): Promise<string[]> => {
      const problems: string[] = []
      if (bookingsWritten > 0) {
        try { takenBack = await deleteStatementBatch(supabase, importBatchId) }
        catch (err: any) { problems.push(withStop(err?.message || String(err))) }
      }
      if (target.account) {
        const { error } = await supabase.rpc('abandon_statement_batch', { p_batch: importBatchId })
        if (error) problems.push(withStop(error.message || String(error)))
      }
      return problems
    }
    /** Why the post stopped, and what of it is left. *(plan wording, Task 4)* */
    const stopped = (reason: string, problems: string[]): string =>
      `Knjiženje je prekinuto: ${withoutStop(reason)}. `
      + (problems.length > 0 ? `Već upisano nije moglo da se ukloni: ${problems.join(' ')}` : '')
      + (fxWritten > 0 ? `${problems.length > 0 ? ' ' : ''}Upisana kursna razlika (${fxWritten}) nije uklonjena — obrišite je na strani Transakcije.` : '')
      + (problems.length === 0 && fxWritten === 0 ? 'Ništa nije proknjiženo.' : '')

    /**
     * The statement record of this batch (`import_logs`): what the history
     * lists and "Obriši izvod" deletes. The database's message when it was
     * refused, else null.
     */
    const writeRecord = async (rowCount: number, booked: string): Promise<string | null> => {
      let dateFrom: string | null
      let dateTo: string | null
      if (target.account) {
        // The statement's span is its lines'.
        const lineDates = lineRows.map(lineDateOf).filter(Boolean).sort()
        dateFrom = lineDates[0] || null
        dateTo = lineDates[lineDates.length - 1] || null
      } else {
        const dates = accepted.map(r => r.parsed.date).filter(Boolean).sort()
        dateFrom = dates[0] ? dates[0].split('.').reverse().join('-') : null
        dateTo = dates[dates.length - 1] ? dates[dates.length - 1].split('.').reverse().join('-') : null
      }
      try {
        const { error } = await supabase.from('import_logs').insert({
          company_id: company,
          bank_id: bank,
          import_type: 'bank_statement',
          file_name: fileName,
          date_from: dateFrom,
          date_to: dateTo,
          row_count: rowCount,
          // *(plan wording)*
          note: target.account ? `${booked} · redova izvoda na računu: ${linesInserted}` : booked,
          filing_ref: importBatchId,
          ...(target.account ? { company_account_id: target.account.id } : {}),
        })
        return error ? (error.message || String(error)) : null
      } catch (err: any) {
        return err?.message || String(err)
      }
    }
    /**
     * A post that stopped. When what it wrote could not all be taken back
     * (the statement delete is the administrator's and the owner's; an
     * administrative assistant's post is refused it), the batch is recorded
     * anyway, so it shows in the history and an administrator or owner can
     * delete it with "Obriši izvod": a record too many can be deleted, one
     * too few cannot (controller's ruling on concern 1).
     */
    const failAndRecord = async (say: (problems: string[]) => string): Promise<void> => {
      const problems = await giveUp()
      let message = say(problems)
      if (problems.length > 0) {
        // *(plan wording, Task 4)*
        const refused = await writeRecord(bookingsWritten, partialNote(bookingsWritten))
        message += refused === null ? PARTIAL_RECORDED : partialNotRecorded(refused)
        if (refused === null) setHistoryRefresh(n => n + 1)
      }
      setAnalyzeError(message)
      setStep('review')
    }

    // Every pre-books invoice the rows close is booked before the first
    // payment is written: a refusal leaves no payment behind, and one booked
    // in an earlier attempt is not booked again (services/sef/preBooksPick.ts).
    let preBooksIds: Record<string, string> = {}
    if (preBooksPicks.length > 0) {
      try {
        preBooksIds = await bookPreBooksPicks(supabase as any, preBooksPicks, preBooksBooked.current, bookRow, booksStart as string)
      } catch (err: any) {
        await failAndRecord(problems => [err.message, ...problems].join(' '))
        return
      }
    }
    /** Booked, but the payment could not be linked to it: said at the end, the rest of the import goes on. */
    const preBooksProblems: string[] = []

    let skippedDuplicates = 0

    /**
     * A movement on a revolving line, beside the bank line that carries it,
     * through the one write path.
     *
     * NOT stored, it stops the post and the post is taken back, the bank line
     * with it. STORED, with only the schedule rewrite failed (`recorded`,
     * Mintflow 3901898, a21da84), it does not: the money moved, the movement
     * says so, and what is booked beside it must be booked too — a re-import
     * would skip this bank line and never finish it. The sentence — "do not
     * enter it again", and where to make the schedule — goes on the done
     * screen instead.
     */
    const moveLine = async (row: ImportRow, movement: CreditMovement & { credit_id: string }, txId: string | null) => {
      const name = fresh[movement.credit_id]?.name || 'linija'
      // `outcome`, not `done`: that name is the run's progress counter.
      const outcome = await recordCreditMovement(supabase, { ...movement, transaction_id: txId })
      if (!outcome.ok) {
        if (!outcome.recorded) throw new Error(`${rowLabel(row)}, ${name}: ${outcome.message}`)
        linesMoved.push(name)
        notesToActOn.push(`${rowLabel(row)}, ${name}: ${outcome.message}`)
        return
      }
      linesMoved.push(name)
      // Two channels on purpose: a note is something to act on, and a count of
      // rows written asks nothing of anybody.
      sayWhatTheScheduleDid(notesToActOn, name, outcome)
      sayWhatTheScheduleWrote(notesToSee, name, outcome)
    }
    /**
     * ── The movements are recorded after the bank lines, in date order ────
     *
     * As the bank statement records them (Task 4). Two reasons:
     *
     *   The pre-flight weighed them in the order the money moved, and they are
     *   written in that same order, so the database is asked exactly what the
     *   pre-flight answered: a repayment listed above the drawdown that funds
     *   it would otherwise reach `recordCreditMovement` first and be refused.
     *
     *   Recording a movement REWRITES the line's schedule from its month on,
     *   which deletes the unpaid instalments there and writes new ones with
     *   new ids. A row of this same import that ticked one of them would then
     *   find nothing to settle (Mintflow a21da84, Review Focus 3). Every row's
     *   instalments are paid in the loop, before any movement: paid, an
     *   instalment holds money and is kept by the rewrite (`replaceableFrom`).
     *
     * Each row's job is queued when its bank line is written; a row skipped as
     * already imported queues none, and records no movement a second time.
     */
    // Each job resolves to the bookings it wrote, which the runner after the
    // loop adds to `bookingsWritten`: a job that changed the counter itself
    // would be a closure over a loop-mutated variable (no-loop-func), and
    // CRA's CI build on Vercel treats that warning as an error.
    const movementJobs = new Map<ImportRow, () => Promise<number>>()

    try {
    for (let rowIndex = 0; rowIndex < accepted.length; rowIndex++) {
      const row = accepted[rowIndex]
      const p = row.parsed
      // Otisak je vec izracunat pri parsiranju, nad punom listom redova.
      // Ne racuna se ponovo ovdje: `rowIndex` je indeks u PRIHVACENIM redovima,
      // pa bi odbacivanje jednog reda promijenilo otiske svima poslije njega.
      const importHash = row.import_hash
      const isExpense = (p.debit || 0) > 0
      const amount = isExpense ? (p.debit || 0) : (p.credit || 0)
      let partnerId: string | null = row.override_partner_id || null
      if (!partnerId) {
        const nameToMatch = row.override_partner_name || p.partner_name
        if (nameToMatch) {
          const existing = localPartners.find(pt => pt.name.toLowerCase() === nameToMatch.toLowerCase())
          if (existing) { partnerId = existing.id }
          else {
            const { data: newP } = await supabase.from('partners').insert({ name: nameToMatch }).select().single()
            if (newP) { partnerId = newP.id; localPartners.push(newP) }
          }
        }
      }
      if (row.override_tx_type === 'passthrough') {
        const rowBook = await bookFor(p, amount)
        const { error: ptErr } = await supabase.from('passthrough').insert({ import_hash: importHash, import_batch_id: importBatchId, company_id: company, bank_id: bank, partner_id: partnerId, transaction_date: formatDate(p.date), direction: row.override_pt_direction, period_month: row.override_pt_period || null, currency: p.currency, amount, ...rowBook, note: row.override_note || p.description || null, account_number: p.account_number || null, model: p.model || null, reference_number: p.reference_number || null, status: 'unpaired', ...lineLink(row) })
        if (ptErr) {
          if (ptErr.code === '23505') { skippedDuplicates++; done++; setProgress(Math.round((done / accepted.length) * 100)); continue }
          throw ptErr
        }
        bookingsWritten++
        done++; setProgress(Math.round((done / accepted.length) * 100)); continue
      }
      const isDirectWithPL = row.override_tx_type === 'direct'
      const rowBook = await bookFor(p, amount)
      /** This bank line as a parent, for its own parts. */
      const rowParent = { currency: p.currency, exchange_rate: rowBook.exchange_rate, eur_rate: rowBook.eur_rate }
      // Only a direct row has a P&L of its own to put on a project, and a
      // split row's projects are on its lines.
      const rowProjectId = isDirectWithPL && row.override_pl_splits.length === 0
        ? projectIdFromInput(row.override_project_id) : null

      // Advance, P&L, and which way an invoice payment moves cash — one rule
      // for every dialog (services/advanceReceipt.ts). Pure; worked out
      // before the split check because the refund below depends on it.
      const firstInvoiceId = row.override_linked_invoice_ids?.[0] || row.override_linked_invoice_id
      const shape = receiptShape({
        type: row.override_tx_type,
        subtype: row.override_tx_subtype,
        isAdvance: row.override_is_advance,
        bankSide: isExpense ? 'expense' : 'revenue',
        invoiceType: openInvoices.find(i => i.id === firstInvoiceId)?.type ?? null,
      })

      // Money that came back, booked as an expense, is a refund: stored with a
      // minus so it reduces the expense it is filed under (services/refund.ts).
      // An advance never is one. `amount` and `rowBook` above stay the line's
      // magnitudes — the rates are asked with them, and the credit and
      // invoice paths below read them. Only what this row writes to
      // `transactions` and `pl_splits` is signed.
      const sign = shape.is_advance
        ? 1
        : bookedSign({ debit: p.debit, credit: p.credit }, row.override_tx_type, row.override_tx_subtype)
      const isRefund = sign === -1
      const bookedAmount = booked(amount, sign) as number
      const bookedBook = bookedAmounts(rowBook, sign)
      // The split is the row's own amount in parts, all three figures signed
      // together (the last line is the remainder, so a parent with one figure
      // positive would not add up). Lines are typed as magnitudes and carry
      // the row's sign and its one-time rule (refundSplitLines); a non-refund
      // passes its own lines through untouched.
      const splitParent = { amount: bookedAmount, currency: p.currency, ...bookedBook }
      const splitLines = refundSplitLines(row.override_pl_splits, sign)

      // Refused before the row is written rather than after. An import posts
      // seventy rows in a loop, and a split that cannot be stored would leave
      // one line booked as a single expense among sixty-nine booked right —
      // which nobody finds, because every other line is correct.
      if (isDirectWithPL) {
        const whyThisSplit = whySplitNotSavable(splitParent, splitLines)
        if (whyThisSplit) {
          throw new Error(`${formatDate(p.date)} ${p.description || ''}: ${whyThisSplit}`)
        }
      }

      const { data: newTx, error: txErr } = await supabase.from('transactions').insert({
        import_hash: importHash, import_batch_id: importBatchId,
        company_id: company, bank_id: bank, partner_id: partnerId, transaction_date: formatDate(p.date), statement_number: p.statement_number || null, type: row.override_tx_type, tx_subtype: shape.tx_subtype, is_advance: shape.is_advance, payment_method: row.override_payment_method || null, currency: p.currency, amount: bookedAmount, ...bookedBook, pl_impact: shape.pl_impact,
        pl_category: isDirectWithPL ? (row.override_pl_category_name || null) : null, pl_subcategory: isDirectWithPL ? (row.override_pl_subcategory_name || null) : null, department: isDirectWithPL ? (row.override_department_name || null) : null, dept_subcategory: null, expense_description: null, revenue_stream: isDirectWithPL ? (row.override_revenue_stream || null) : null,
        project_id: rowProjectId,
        // A refund is one-time and is never carried into a future month (D2).
        // Everything else keeps its own fields; the estimate's fallback is the
        // line's magnitude.
        ...(isRefund ? REFUND_CASH_FLOW : {
          cf_type: isDirectWithPL && row.override_tx_subtype === 'expense' ? (row.override_cf_type || null) : null, cf_frequency: row.override_cf_type === 'recurring' ? row.override_cf_frequency : null, cf_next_month_est: row.override_cf_type === 'recurring' ? (row.override_cf_next_month_est ? parseFloat(row.override_cf_next_month_est) : amount) : null,
        }),
        account_number: p.account_number || null, model: p.model || null, reference_number: p.reference_number || null, note: row.override_note || p.description || null, status: 'posted',
        // The bank line's statement line; its credit legs and a currency
        // difference are the books' own and carry none.
        ...lineLink(row),
      }).select().single()

      if (txErr) {
        // 23505 = red je vec uvezen ranije
        if (txErr.code === '23505') { skippedDuplicates++; done++; setProgress(Math.round((done / accepted.length) * 100)); continue }
        throw txErr
      }
      bookingsWritten++

      // ── The split, once the row has an id to belong to ────────────────
      //
      // Thrown rather than reported: an import posts in a loop, and a line
      // whose split failed is a line booked as one expense among dozens
      // booked correctly. Stopping names it; carrying on hides it.
      if (isDirectWithPL && row.override_pl_splits.length > 0 && newTx?.id) {
        const outcome = await saveSplits(
          supabase, 'transaction', newTx.id, splitParent, splitLines)
        if (!outcome.ok) throw new Error(`${formatDate(p.date)}: ${outcome.message}`)
      }

      // ── A drawdown or a principal repayment, recorded BESIDE the row ──
      //
      // A drawdown: the transaction just written IS the money arriving,
      // booked as revenue on the loan stream, and it is left exactly as it
      // was. The home page draws its "drawn" bars and its balance from the
      // movement (`homeDebt.ts`); the revenue row feeds only the "Bez
      // povučenih kredita" figure. One event, two books, each with its own
      // reader, so nothing is counted twice.
      //
      // A principal repayment: the `repay` movement is what moves the
      // balance and reprices the interest schedule from that month on; one
      // expense leg on the principal heading books it where an annuity's
      // principal lands. Both are the line's share of this bank line, read
      // off the same book columns. Queued, and written after the loop in date
      // order (see `movementJobs`).
      const moved = movementOfRow.get(row)
      if (moved) {
        const thisRow = row
        const txId: string | null = newTx?.id ?? null
        const label = rowLabel(row)
        halfPosted.set(row, label)
        if (moved.kind === 'draw') {
          movementJobs.set(row, async () => {
            await moveLine(thisRow, moved, txId)
            halfPosted.delete(row)
            return 0
          })
        } else {
          const line = fresh[moved.credit_id]
          const lineName = line?.name || 'linija'
          const legs = creditLegBooker(line?.currency, rowBook, lineName)
          const repayPartner = partnerId
          movementJobs.set(row, async () => {
            // The payment is the bank line. One that came back with no id is a
            // stop BEFORE anything is written on the line: never a movement
            // stamped with nothing, nor a leg belonging to nothing.
            if (!txId) {
              throw new Error(`${label}, ${lineName}: stavka izvoda se vratila bez id-a, pa na liniju ništa nije upisano.`)
            }
            await moveLine(thisRow, moved, txId)
            const { error: legErr } = await supabase.from('transactions').insert({
              // The import's batch, so "Obriši izvod" takes this leg with the
              // bank line it came from.
              import_batch_id: importBatchId,
              company_id: company, bank_id: bank,
              partner_id: repayPartner, transaction_date: formatDate(thisRow.parsed.date),
              statement_number: thisRow.parsed.statement_number || null,
              // The payment is the bank line (20261209090000). A facility has
              // no scheduled principal, so no instalment is named.
              credit_payment_id: txId,
              type: 'credit_payment', tx_subtype: 'expense',
              ...legs.book(legs.payable),
              pl_impact: true, ...creditHeads!.principal,
              // NOT `recurring`. A revolving line is repaid when the owner
              // decides to, and a repayment marked monthly would put this
              // figure into every following month of the cash forecast.
              cf_type: 'one_time', cf_frequency: null,
              note: creditNote('principal', lineName, null, legs.payable, thisRow.override_note || thisRow.parsed.description, legs.currency),
              status: 'posted',
            })
            if (legErr) {
              throw new Error(`${label}, ${lineName}: red glavnice povraćaja nije mogao da se proknjiži: ${withoutStop(legErr.message)}`)
            }
            // No instalment is settled, and the line is NOT closed: a
            // revolving facility repaid to nothing is still a line that may be
            // drawn on again (`closeCreditIfSettled` would leave it open).
            halfPosted.delete(row)
            return 1
          })
        }
        done++; setProgress(Math.round((done / accepted.length) * 100)); continue
      }

      if (row.override_tx_type === 'credit_payment' && row.override_installment_ids.length > 0) {
        // Rate kredita su u valuti kredita (RSD ili EUR). Svaki deo se knjizi
        // u toj valuti po kursevima ovog reda izvoda, a poslednji deo nosi
        // zaokruzivanje - services/creditPayment.ts.
        const credit = credits.find((c: any) => c.id === row.override_credit_id)
        const creditName = credit?.name || 'Kredit'
        const legs = creditLegBooker(credit?.currency, rowBook, creditName)
        // The bank line is in; the instalments it settles are not yet.
        const label = rowLabel(row)
        halfPosted.set(row, label)
        // The payment is the bank line: every leg names it and every
        // instalment is stamped with it. One with no id is a stop.
        const bankLineId: string | undefined = newTx?.id
        if (!bankLineId) {
          throw new Error(`${label}, ${creditName}: stavka izvoda se vratila bez id-a, pa na kredit ništa nije upisano.`)
        }

        // Ukupan plaćeni iznos u EUR — amount_eur reda (tačno `amount` za EUR red)
        // (amount_rsd za RSD kredit, amount_eur za EUR kredit)
        let remaining = legs.payable

        // What each ticked instalment still owes on each part is what its own
        // live rows booked to that part: a principal line posted after its
        // interest line finds the principal still due. Read at most once per
        // row, and only when an instalment already holds money. A read that
        // fails, or rows that do not add up to paid_amount, leave the
        // principal-first reading of it, and a note says so (Mintflow
        // 37aca16, 4818e0f). The credit's own name, never the 'Kredit' a
        // missing one is written as.
        const legsFor = bookedLegsReader(supabase, credit?.name ?? null)

        for (const instId of row.override_installment_ids) {
          if (remaining <= 0.005) break

          const { data: inst } = await supabase
            .from('credit_installments')
            .select('id, installment_no, principal_amount, interest_amount, total_amount, paid_amount, status')
            .eq('id', instId).single()
          // Never `continue` past it: the bank line is in, and a payment that
          // settles nothing without saying so is the silent no-op. The
          // pre-flight checked it was on file, so something removed it in the
          // meantime; the post stops and is taken back.
          if (!inst) {
            throw new Error(`${label}, ${creditName}: ${instalmentName(row, instId)} koju plaća više nije u evidenciji, pa uplata na njoj ništa nije zatvorila`)
          }

          // Uzmi u obzir već plaćeni iznos (partial iz prethodnih plaćanja)
          const alreadyPaid = inst.paid_amount || 0
          const due = instalmentDues(
            inst,
            await legsFor(inst.paid_amount, row.override_installment_ids.slice(row.override_installment_ids.indexOf(instId))),
            credit?.name ?? null)
          const remainingPrincipal = due.principal
          const remainingInterest = due.interest
          const remainingTotal = remainingPrincipal + remainingInterest

          if (remainingTotal <= 0.005) continue // već potpuno plaćeno

          let instPaid = 0
          // This instalment's legs of this payment, named on it LAST (Mintflow
          // ruling T3b): a stop before that leaves them with no instalment
          // link, which removing the payment refuses and deleting the import
          // treats as it always did (reset by stamp), so a half-written row
          // is never worse.
          const instLegIds: string[] = []

          // Same rule as the other two paths: the amount decides which leg a
          // line paid, instead of principal always going first.
          const legSplit = allocatePayment(remaining, remainingPrincipal, remainingInterest)

          // 1. Glavnica → system category credit_principal
          if (legSplit.principal > 0.005) {
            const paidPrincipal = legSplit.principal
            remaining = Math.max(0, remaining - paidPrincipal)
            instPaid += paidPrincipal

            const { data: legRow, error: legErr } = await supabase.from('transactions').insert({
              // The import's batch, so "Obriši" on this statement takes the leg
              // with the bank line it came from (20261125090000).
              import_batch_id: importBatchId,
              company_id: company, bank_id: bank,
              partner_id: partnerId, transaction_date: formatDate(p.date),
              statement_number: p.statement_number || null,
              // The payment is the bank line (20261209090000). The instalment
              // is named after it is marked, below.
              credit_payment_id: bankLineId,
              type: 'credit_payment', tx_subtype: 'expense',
              ...legs.book(paidPrincipal),
              pl_impact: true, ...creditHeads!.principal,
              cf_type: 'recurring', cf_frequency: 'monthly',
              note: creditNote('principal', creditName, inst.installment_no, paidPrincipal, row.override_note || p.description, legs.currency),
              status: 'posted',
            }).select('id').single()
            // Stopped, as the statement stops: the bank line is in and the
            // instalment is not yet marked, and the stop says so.
            if (legErr || !legRow?.id) {
              throw new Error(`${label}, ${creditName}: red glavnice za ratu ${inst.installment_no} nije mogao da se proknjiži `
                + `(${legErr ? withoutStop(String(legErr.message)) : 'baza nije vratila red'}).`)
            }
            instLegIds.push(legRow.id)
          }

          // 2. Kamata → system category credit_interest
          if (legSplit.interest > 0.005) {
            const paidInterest = legSplit.interest
            remaining = Math.max(0, remaining - paidInterest)
            instPaid += paidInterest

            const { data: legRow, error: legErr } = await supabase.from('transactions').insert({
              import_batch_id: importBatchId,
              company_id: company, bank_id: bank,
              partner_id: partnerId, transaction_date: formatDate(p.date),
              statement_number: p.statement_number || null,
              credit_payment_id: bankLineId,
              type: 'credit_payment', tx_subtype: 'expense',
              ...legs.book(paidInterest),
              pl_impact: true, ...creditHeads!.interest,
              cf_type: 'recurring', cf_frequency: 'monthly',
              note: creditNote('interest', creditName, inst.installment_no, paidInterest, row.override_note || p.description, legs.currency),
              status: 'posted',
            }).select('id').single()
            if (legErr || !legRow?.id) {
              throw new Error(`${label}, ${creditName}: red kamate za ratu ${inst.installment_no} nije mogao da se proknjiži `
                + `(${legErr ? withoutStop(String(legErr.message)) : 'baza nije vratila red'}).`)
            }
            instLegIds.push(legRow.id)
          }

          // Which of this instalment's rows a link stop names. A stop says
          // what failed and never what stands (Mintflow final review M1): the
          // post's catch takes everything back by the batch before the banner
          // shows, and that take-back says for itself whether it worked.
          const bothRows = legSplit.principal > 0.005 && legSplit.interest > 0.005
          const legRows = bothRows ? 'redovi glavnice i kamate'
            : legSplit.principal > 0.005 ? 'red glavnice' : 'red kamate'

          // 3. Ažuriraj ratu: partial ili paid
          const totalPaid = alreadyPaid + instPaid
          const instFullyPaid = totalPaid >= inst.total_amount - 0.005

          const { data: marked, error: markErr } = await supabase.from('credit_installments').update({
            paid_amount: Math.round(totalPaid * 100) / 100,
            status: instFullyPaid ? 'paid' : 'outstanding', // ostaje outstanding ako nije u potpunosti plaćeno
            paid_date: instFullyPaid ? formatDate(p.date) : null,
            // The bank line that paid it, as the statement dialog stamps it, so
            // deleting that line or the whole import reopens the instalment.
            transaction_id: bankLineId,
            updated_at: new Date().toISOString(),
          }).eq('id', instId).select('id')
          // `.select()` is what makes a zero-row update an error rather than
          // a success. Stopped, as the statement stops, saying what failed.
          // Not "označena kao plaćena": a part-paid instalment stays outstanding.
          if (markErr || !marked || marked.length === 0) {
            throw new Error(`${label}, ${creditName}: rata ${inst.installment_no} nije mogla da primi iznos ovog plaćanja `
              + `(${markErr ? withoutStop(String(markErr.message)) : 'nijedan red nije izmenjen'}).`)
          }

          // 4. Last: the instalment, named on exactly its own legs of this
          // payment. Every leg must answer, or the row stops.
          if (instLegIds.length > 0) {
            const { data: linked, error: linkErr } = await supabase.from('transactions')
              .update({ credit_installment_id: instId }).in('id', instLegIds).select('id')
            if (linkErr || (linked?.length ?? 0) !== instLegIds.length) {
              throw new Error(`${label}, ${creditName}: ${legRows} za ratu ${inst.installment_no} `
                + `${bothRows ? 'nisu mogli da se povežu' : 'nije mogao da se poveže'} sa njom `
                + `(${linkErr ? withoutStop(String(linkErr.message)) : `odgovorilo redova: ${linked?.length ?? 0} od ${instLegIds.length}`}).`)
            }
          }

          // Everything stands; the split was the old one on an instalment
          // that already held money, so the owner is told to look. Not a stop.
          if (splitAsBefore(due, inst.paid_amount, instPaid)) {
            notesToActOn.push(splitAsBeforeNote(`${label}, ${creditName}`, inst.installment_no))
          }
        }

        // ── Closed once nothing is outstanding — but never a revolving line ──
        //
        // An annuity whose last instalment is paid is finished. A revolving
        // line whose only outstanding instalment was just paid is NOT: it may
        // be drawn on again, by a later row of this very import. The rule is
        // `closeCreditIfSettled`'s, as the bank statement uses it; the copy
        // that was here closed a line under its own drawdown (Mintflow bb08b4d).
        //
        // A failure is a note, not a stop: the payment is posted and its
        // instalments are settled, and a stop would take all of it back.
        if (row.override_credit_id) {
          const { error: closeErr } = await closeCreditIfSettled(row.override_credit_id)
          if (closeErr) {
            notesToActOn.push(`${label}, ${creditName}: plaćanje je proknjiženo, ali kredit nije mogao da se zatvori: ${withoutStop(closeErr.message)}.`)
          }
        }
        halfPosted.delete(row)
        done++; setProgress(Math.round((done / accepted.length) * 100)); continue
      }


      if (row.override_tx_type === 'invoice_payment' && newTx?.id) {
        // A pre-books invoice, booked above, is closed like any other.
        const rowPreBooks = row.override_pre_books && preBooksIds[p.id] ? row.override_pre_books : null
        let preBooksUnlinked = false
        // Build list of invoices to close — multi-invoice support
        const invoiceIds = rowPreBooks ? [preBooksIds[p.id]]
          : row.override_linked_invoice_ids?.length > 0
          ? row.override_linked_invoice_ids
          : row.override_linked_invoice_id ? [row.override_linked_invoice_id] : []

        if (invoiceIds.length > 0) {
          // remainingOrig tracks how much of the PAYMENT is left to allocate,
          // in the payment's own currency; its RSD figure is that part of the
          // line at the line's rate (`rowParent`).
          let remainingOrig = amount   // original currency amount (e.g. RSD)
          /** The invoices of this row settled as indexed: their difference is booked below, by itself. */
          const indexedHere = new Set<string>()

          for (const invoiceId of invoiceIds) {
            if (remainingOrig <= 0) break

            // Fetch invoice details including is_indexed flag
            const { data: inv } = await supabase.from('invoices')
              .select('id, invoice_number, type, document_type, amount, amount_rsd, amount_eur, currency, exchange_rate, eur_rate, is_indexed, index_currency, index_amount, project_id, advance_deducted, spread_months')
              .eq('id', invoiceId).single()
            if (!inv) continue

            // ── One currency, and it has to be the same one ───────────────
            //
            // `remainingOrig` is what is left of the PAYMENT, in the payment's
            // currency. `remainingInvOrig` is what is left of the INVOICE, in
            // the invoice's. Taking `Math.min` of the two compared euros with
            // dinars, and for a EUR payment against a dinar invoice it always
            // picked the euros — so the link recorded about 6,074 against a
            // bill of 712,957 while the book column came out right. That is
            // the fault behind every "remaining 0 and still partial" invoice.
            //
            // So the comparison happens in RSD, which both sides have, and
            // the invoice's own currency figure is converted from that with
            // the invoice's own rate. The `is_indexed` rate switch is gone with
            // it: its comment said it existed to stop FX differences leaving
            // invoices partial, which it did by making the arithmetic agree
            // with the wrong number. The gap is real and is booked as a
            // currency difference now.
            const { data: prevAlloc } = await supabase.from('invoice_transaction_links')
              .select('allocated_amount').eq('invoice_id', invoiceId)
            const alreadyAllocOrig = (prevAlloc || []).reduce((s: number, r: any) => s + (r.allocated_amount || 0), 0)
            // Net of the advance a revenue billing deducts: that part is
            // settled already, and the investor does not pay it again.
            const advanceOwn = Number(inv.advance_deducted) || 0
            // Its credit notes count toward what it is owed, and what an
            // advance invoice or a paid proforma already closed of it is not
            // owed again (20261125100000): `invoices` carries neither, the view does.
            const { data: invView } = await supabase.from('v_invoice_status')
              .select('adjustments, advance_used').eq('id', invoiceId).maybeSingle()
            const adjustments = Number(invView?.adjustments) || 0
            const advanceUsed = Number(invView?.advance_used) || 0
            const owed = owedAmount({ amount: inv.amount, adjustments, advance_used: advanceUsed })
            const remainingInvOrig = Math.max(0, owed - advanceOwn - alreadyAllocOrig)

            if (remainingInvOrig <= 0.005) continue // already paid

            // WHERE THE PAYMENT AND THE BILL SHARE A CURRENCY, NOTHING IS
            // CONVERTED. Taking `Math.min` of the payment in the reporting
            // currency at the PAYMENT date's rate and the invoice at the
            // INVOICE date's, and converting the smaller back, left a bill
            // that had been paid in full short by whatever had moved between
            // the two dates. See services/settleInvoice.ts.
            const remainingPayRsd = partBookAmounts(remainingOrig, rowParent).amount_rsd

            // AN INVOICE INDEXED TO ANOTHER CURRENCY is settled at that
            // currency's rate on the statement date, measured in it: a line
            // covering what is left in euros closes it, whatever was booked
            // (services/indexedPayment.ts). Its rates were asked before the
            // first write; one asked only now (an invoice the review did not
            // list) stops the run before this link is written.
            let indexedPart: IndexedPart | null = null
            if (!rowPreBooks && settlesAsIndexed(inv)) {
              const onDate = formatDate(p.date)
              let rates: PaymentRates
              try {
                rates = await indexedRatesFor(inv, p.currency, onDate)
              } catch (err) {
                throw new Error(`${formatDate(p.date)} ${p.description || ''}: plaćanje je proknjiženo, ali nije povezano sa fakturom ${inv.invoice_number || 'bez broja'}: ${rateRefusal(inv, onDate, err)}`)
              }
              // remaining_index is the view's own formula over this outstanding figure
              const viewed = { ...inv, remaining_index: null }
              indexedPart = settleIndexedPart({
                invoice: viewed,
                outstanding: remainingInvOrig,
                remainingIndex: remainingIndexOf(viewed, remainingInvOrig),
                paymentLeft: remainingOrig,
                rates,
                paymentBook: { exchangeRate: Number(rowParent.exchange_rate), eurRate: Number(rowParent.eur_rate) },
              })
              indexedHere.add(invoiceId)
            }
            const settlement = indexedPart ? null : settlementFor({
              invoice: { ...inv, paid_amount: alreadyAllocOrig, adjustments, advance_used: advanceUsed },
              paymentCurrency: p.currency,
              paymentOwn: remainingOrig,
              paymentRsd: remainingPayRsd,
            })
            const allocOwn = indexedPart ? indexedPart.settlement.allocatedOwn : settlement!.own

            // Checked: the database refuses a link that takes the payment
            // beyond what it paid, or pays a bill twice (20261125100000), and
            // a refusal unread would leave a posted payment linked to nothing.
            const { error: linkErr } = await supabase.from('invoice_transaction_links').insert({
              invoice_id: invoiceId,
              transaction_id: newTx.id,
              ...linkAmountsFromOwn(allocOwn, inv),
            })
            if (linkErr && rowPreBooks) {
              preBooksProblems.push(`${formatDate(p.date)} ${p.description || ''}: ${PRE_BOOKS_PICK_TEXT.linkFailed(rowPreBooks, booksStart as string, linkErr.message)}`)
              preBooksUnlinked = true
              break
            }
            if (linkErr) throw new Error(`${formatDate(p.date)} ${p.description || ''}: plaćanje je proknjiženo, ali nije povezano sa fakturom ${inv.invoice_number || 'bez broja'}: ${linkErr.message}`)

            // The indexed invoice's difference, at once and by itself: a
            // loss carried by this line in cash, or a gain linked to the bill
            // for the rest of it. Before the status below, which has to see
            // it. It carries its pair, so taking the payment back (the
            // statement delete) releases it with the payment (20261212120000).
            let linkedDifference = 0
            if (indexedPart) {
              try {
                linkedDifference = await postIndexedPart(supabase, {
                  paymentId: newTx.id, companyId: company, bankId: bank, partnerId: partnerId || null,
                  date: formatDate(p.date), statementNumber: p.statement_number || null,
                  script: fxScriptOf(row),
                }, inv, indexedPart)
              } catch (err: any) {
                throw new Error(`${formatDate(p.date)} ${p.description || ''}: plaćanje je proknjiženo i povezano sa fakturom ${inv.invoice_number || 'bez broja'}, ali njena kursna razlika nije: ${err?.message || err}`)
              }
            }

            // What is left of the payment, in the unit the loop counts in.
            remainingOrig = indexedPart ? indexedPart.leftOnPayment : settlement!.leftOnPayment

            // What this invoice will hold once this row is done: whatever
            // already settled part of it, plus this allocation. A currency
            // gain linked below adds to it.
            settlementExpectations.push({
              invoiceId: invoiceId,
              invoiceNumber: inv.invoice_number || null,
              amount: owed,
              allocated: alreadyAllocOrig + allocOwn + linkedDifference,
              amountRsd: inv.amount_rsd ?? null,
              advanceDeducted: advanceOwn,
            })

            // Update invoice status based on original currency (prevents FX rounding partial)
            const { data: allAlloc } = await supabase.from('invoice_transaction_links')
              .select('allocated_amount').eq('invoice_id', invoiceId)
            const totalAllocatedOrig = (allAlloc || []).reduce((s: number, r: any) => s + (r.allocated_amount || 0), 0)
            const invStatus = settledStatus(owed, totalAllocatedOrig, inv.amount_rsd, advanceOwn)
            await supabase.from('invoices')
              .update({ status: invStatus, updated_at: new Date().toISOString() })
              .eq('id', invoiceId)

            // Auto-close children if parent is fully paid. Only a payroll
            // payable's rows mirror it: a spread bill's rows are the months
            // of one cost and are never paid on their own.
            const { data: children } = inv.spread_months
              ? { data: null }
              : await supabase.from('invoices')
                .select('id, amount, amount_rsd, advance_deducted').eq('parent_invoice_id', invoiceId)
            if (children && children.length > 0) {
              if (invStatus === 'paid') {
                for (const child of children) {
                  await supabase.from('invoices').update({ status: 'paid', updated_at: new Date().toISOString() }).eq('id', child.id)
                }
              } else {
                for (const child of children) {
                  // Use original currency ratio for children too
                  // The child's share of what the parent took, in the child's
                  // own currency — the same unit its own `amount` is in.
                  const childShare = (inv.amount || 0) > 0 ? allocOwn / (inv.amount || 1) : 0
                  const childAllocOrig = Math.round((child.amount || 0) * childShare * 100) / 100
                  // A child is a part of the parent invoice, so its link is
                  // booked at the PARENT's stored rates.
                  const { error: childLinkErr } = await supabase.from('invoice_transaction_links').insert({
                    invoice_id: child.id, transaction_id: newTx.id,
                    ...linkAmountsFromOwn(childAllocOrig, inv),
                  })
                  if (childLinkErr) throw new Error(`${formatDate(p.date)} ${p.description || ''}: plaćanje je proknjiženo, ali nije povezano sa stavkom obračuna računa ${inv.invoice_number || 'bez broja'}: ${childLinkErr.message}`)
                  const childStatus = settledStatus(child.amount || 0, childAllocOrig, child.amount_rsd, Number(child.advance_deducted) || 0)
                  await supabase.from('invoices').update({ status: childStatus, updated_at: new Date().toISOString() }).eq('id', child.id)
                }
              }
            }
          }

          // ── The currency difference ────────────────────────────────────
          //
          // Only for a row that closes ONE invoice. The loop above spreads a
          // payment across several in order, so with more than one there is no
          // single invoice a shortfall can be attributed to — which of them it
          // belongs to is a judgement, not arithmetic.
          //
          // A gain is linked, because nothing else will close the rest of the
          // invoice. A loss is not: the invoice is already settled and the
          // surplus is part of this same bank line.
          const fxScript = quickFillScripts.find(sc => sc.id === row.override_fx_script_id)
            || findCurrencyDifference(quickFillScripts)

          // Not for an indexed invoice: its difference is booked above.
          if (row.override_fx_book && invoiceIds.length === 1 && fxScript && !preBooksUnlinked && !indexedHere.has(invoiceIds[0])) {
            const { data: inv } = await supabase.from('invoices')
              .select('id, invoice_number, type, amount, amount_rsd, amount_eur, currency, exchange_rate, eur_rate, project_id, advance_deducted')
              .eq('id', invoiceIds[0]).single()
            const { data: st } = await supabase.from('v_invoice_status')
              .select('amount, paid_amount').eq('id', invoiceIds[0]).maybeSingle()

            if (inv) {
              // In the invoice's own currency, from the column the
              // settled/partial rule reads, and converted once to RSD at the
              // invoice's rate. The book remainder carries every earlier
              // payment's rate and would report a gap on bills that had in
              // fact been settled exactly.
              const shortfallOwn = outstandingOwn({ ...inv, paid_amount: st?.paid_amount ?? 0 })
              const shortfallRsd = toRsd(shortfallOwn, inv)
              const spareOrig = Math.max(0, remainingOrig)
              const difference = differenceFor({
                invoiceShortfall: shortfallRsd,
                // What is left of the line, at the line's rate.
                paymentUnallocated: partBookAmounts(round2(spareOrig), rowParent).amount_rsd,
                currency: 'RSD',
                // A receipt short of a revenue billing is a loss, not a gain.
                invoiceType: inv.type ?? null,
              })

              if (isBookable(difference)) {
                // The LINKED side - the rest of the invoice: a gain on a
                // supplier's bill, a loss on a revenue billing.
                const isGain = difference.linksToInvoice
                const fxOwn = isGain
                  // The gain IS the rest of the bill, to the para.
                  ? shortfallOwn
                  : Math.round(spareOrig * 100) / 100
                const fxCurrency = isGain ? (inv.currency || p.currency) : p.currency
                // A gain is a part of the invoice, booked at its stored rates;
                // a loss a part of the bank line, at the line's.
                const fxBook = partBookAmounts(fxOwn, isGain ? { ...inv, currency: fxCurrency } : rowParent)
                const fxRates = isGain
                  ? { exchange_rate: inv.exchange_rate, eur_rate: inv.eur_rate }
                  : { exchange_rate: rowBook.exchange_rate, eur_rate: rowBook.eur_rate }

                const { data: fxTx, error: fxErr } = await supabase.from('transactions').insert({
                  company_id: company, bank_id: bank,
                  partner_id: partnerId || null,
                  transaction_date: formatDate(p.date),
                  statement_number: p.statement_number || null,
                  type: 'direct',
                  tx_subtype: difference.direction === 'revenue' ? 'revenue' : 'expense',
                  currency: fxCurrency,
                  amount: fxOwn,
                  ...fxRates,
                  amount_rsd: fxBook.amount_rsd,
                  amount_eur: fxBook.amount_eur,
                  pl_impact: true,
                  pl_category: fxScript.pl_category || null,
                  pl_subcategory: fxScript.pl_subcategory || null,
                  department: fxScript.department || null,
                  // On the bill's project: the difference is part of what that
                  // bill cost or earned.
                  project_id: inv.project_id ?? null,
                  // A gain never touched the bank — see services/cashBasis.ts.
                  cf_type: isGain ? 'accrual' : (fxScript.cf_type || null),
                  status: 'posted',
                  note: entryNote(inv.invoice_number || null, difference),
                }).select('id').single()
                if (fxErr) throw new Error(`Kursna razlika nije proknjižena: ${fxErr.message}`)
                fxWritten++

                if (difference.linksToInvoice && fxTx?.id) {
                  const { error: fxLinkErr } = await supabase.from('invoice_transaction_links').insert({
                    invoice_id: inv.id, transaction_id: fxTx.id,
                    ...linkAmountsFromOwn(shortfallOwn, inv),
                  })
                  if (fxLinkErr) throw new Error(`Kursna razlika je proknjižena, ali nije mogla da se poveže sa fakturom: ${fxLinkErr.message}`)
                  const seen = settlementExpectations.find(e => e.invoiceId === inv.id)
                  if (seen) seen.allocated += shortfallOwn
                  await supabase.from('invoices')
                    .update({ status: 'paid', updated_at: new Date().toISOString() })
                    .eq('id', inv.id)
                }
              }
            }
          }
        }
      }
      done++; setProgress(Math.round((done / accepted.length) * 100))
    }

    // The movements, in the order the pre-flight weighed them: by date, after
    // every row's instalments are paid.
    for (const { row } of planned) {
      const job = movementJobs.get(row)
      if (job) bookingsWritten += await job()
    }
    } catch (err: any) {
      // A booking refused partway: what this post wrote is taken back, and
      // no statement record is written (controller's ruling 2) -- unless the
      // taking back is refused.
      //
      // A movement this post recorded goes with its bank line: the statement
      // delete removes it and the trigger puts the line's principal back. Its
      // interest schedule is priced in the application, not in the database:
      // since 20261209100000 the delete names the line and
      // `deleteStatementBatch` reprices it, and the owner is told that, or
      // what could not be repriced (`movedLinesAfterTakeBack`); before it, he
      // is told where to make it again. Only when everything was taken back:
      // otherwise the movement is still there and the schedule agrees with it.
      //
      // When the taking back is refused, the rows whose bank line is in and
      // whose credit work is not are named: posting the file again would
      // recognise those lines and skip them, and what they carry on the
      // credit would never be written (Mintflow a21da84). The record written
      // for the batch then says to delete it with „Obriši izvod“ first.
      await failAndRecord(problems => stopped(err?.message || String(err), problems)
        + (linesMoved.length > 0 && problems.length === 0 ? movedLinesAfterTakeBack(linesMoved, takenBack) : '')
        + (halfPosted.size > 0 && problems.length > 0
          ? ` ${Array.from(halfPosted.values()).join('; ')}: ${halfPosted.size === 1
            ? 'stavka izvoda JE proknjižena, ali ono što upisuje na kreditu nije upisano do kraja — ponovni uvoz istog fajla '
              + 'bi tu stavku prepoznao kao već uvezenu i preskočio je, pa je nikad ne bi završio.'
            : 'stavke izvoda JESU proknjižene, ali ono što upisuju na kreditu nije upisano do kraja — ponovni uvoz istog fajla '
              + 'bi te stavke prepoznao kao već uvezene i preskočio ih, pa ih nikad ne bi završio.'}`
          : ''))
      return
    }
    setMovementNotes(notesToActOn)
    setScheduleWrote(notesToSee)

    // ── The statement record, last ──────────────────────────────────────
    //
    // Only once every booking is written. A post on an account that wrote
    // nothing at all -- no booking, no new line, no line or cover taken over
    // from an unfinished post (everything was already on the account) --
    // records no statement: "Obriši izvod" would have nothing to delete, and
    // the history would list an import that did nothing (controller's
    // ruling 4).
    let recordIt = rows.length > 0
    if (recordIt && target.account && bookingsWritten === 0 && linesInserted === 0) {
      const [ownLines, ownCover] = await Promise.all([
        supabase.from('statement_lines').select('id').eq('import_batch_id', importBatchId).limit(1),
        supabase.from('statement_bank_balances').select('id').eq('import_batch_id', importBatchId).limit(1),
      ])
      // Unread is as good as owned: a record too many is deletable, one too few is not.
      recordIt = !!(ownLines.error || ownCover.error)
        || (ownLines.data || []).length > 0 || (ownCover.data || []).length > 0
      if (!recordIt) {
        // *(plan wording, Task 4)*
        setDoneNote(`Svi redovi ovog izvoda već su na računu ${formatAccount(target.account.account_number)}, a nijedna stavka nije proknjižena, pa uvoz nije zapisan.`)
      }
    }
    if (recordIt) {
      const booked = skippedDuplicates > 0
        ? `Proknjiženo stavki: ${accepted.length - skippedDuplicates}, preskočeno kao već uvezeno: ${skippedDuplicates}`
        : `Proknjiženo stavki: ${accepted.length}`
      const refused = await writeRecord(accepted.length - skippedDuplicates, booked)
      if (refused !== null) {
        // The record is what lists the statement and lets "Obriši izvod"
        // delete it: refused, the import is not finished, and is not called so.
        // *(plan wording, Task 4)*
        const written = target.account
          ? writtenOnAccount(booked, formatAccount(target.account.account_number), linesInserted, lineRows.length - linesInserted)
          : booked
        setRecordRefusal(notRecorded(written, refused))
      }
    }
    setDoneCounts({ booked: accepted.length - skippedDuplicates, skipped: rows.filter(r => r.status === 'rejected').length + skippedDuplicates })
    // Did the invoices end up where the rows said they would? Nothing here
    // can be undone by this point; this exists so nobody walks away from a
    // finished import that did not do what it showed.
    if (settlementExpectations.length > 0) {
      const { data: after } = await supabase.from('v_invoice_status')
        .select('id, calculated_status')
        .in('id', settlementExpectations.map(e => e.invoiceId))
      const actual: Record<string, Settlement | undefined> = {}
      for (const r of after || []) actual[r.id] = r.calculated_status as Settlement
      const bad = describeMismatches(mismatches(settlementExpectations, actual))
      setSettlementWarning([bad, ...preBooksProblems].filter(Boolean).join(' '))
    } else if (preBooksProblems.length > 0) {
      setSettlementWarning(preBooksProblems.join(' '))
    }

    setStep('done')
  }

  const accepted = rows.filter(r => r.status === 'accepted').length
  const rejected = rows.filter(r => r.status === 'rejected').length
  const pending = rows.filter(r => r.status === 'pending').length
  // The account the statement goes on, and the rows that move it.
  const keysReady = rowsKeyed()
  const target = statementTarget()
  const lineRowCount = target.account ? statementLineRows(rows).length : 0
  const canPost = !target.why && (accepted > 0 || (!!target.account && lineRowCount > 0))
  const bankAccounts = accountsOfBank(companyAccounts.filter(a => a.company_id === company), bank)
  const halcomAccounts = statementHalcomAccounts()
  const isHalcomFile = halcomAccounts !== null
  /** The account a Halcom file names, as Settings keeps it: its currency is the account's. */
  const halcomFound = halcomAccounts && halcomAccounts.length === 1
    ? companyAccounts.find(a => a.company_id === company && sameAccountNumber(a.account_number, halcomAccounts[0])) : undefined
  /** Under the bank: the account the statement goes on, or that it goes on none. */
  const accountPicker = !company || !bank || accountsFor !== company ? null
    : accountsError ? (
      <div style={{ fontSize: '12px', color: DIALOG.amber, marginTop: '8px' }}>{withStop(accountsError)}</div>
    )
    : isHalcomFile ? (
      <div style={{ fontSize: '12px', color: DIALOG.dim, marginTop: '8px' }}>
        {halcomAccounts!.length === 0 ? STATEMENT_ACCOUNT_TEXT.halcomUnreadable
          : STATEMENT_ACCOUNT_TEXT.fromFile(halcomAccounts!.map(formatAccount).join(', '), halcomFound?.currency || 'RSD')}
      </div>
    ) : bankAccounts.length > 0 ? (
      <div style={{ ...s.field, marginTop: '8px' }}>
        <label style={s.lbl} htmlFor="bulk-import-company-account">Račun firme <span style={s.req}>*</span></label>
        <select id="bulk-import-company-account" style={s.select} value={chosenAccountId} onChange={e => setChosenAccountId(e.target.value)}>
          <option value="">Izaberite račun…</option>
          {bankAccounts.map(a => <option key={a.id} value={a.id}>{formatAccount(a.account_number)} · {a.currency}</option>)}
        </select>
      </div>
    ) : (
      <div style={{ fontSize: '12px', color: DIALOG.dim, marginTop: '8px' }}>{STATEMENT_ACCOUNT_TEXT.noAccounts}</div>
    )
  // ── What this batch has already spoken for ──────────────────────────────
  //
  // Nothing is written until the whole import is posted, so until then every
  // row is offered the same open invoices. Three rows would happily tick the
  // same rent invoice while two others were never ticked at all, and the
  // allocator — which walks the rows in order and gives each invoice out once
  // — would close one and leave the others open. This runs that allocator's
  // arithmetic early so the picker stops offering what it will not deliver.
  //
  // Rejected and already-imported rows hold nothing: they are not going to be
  // posted, so what they ticked is not claimed.
  const claimRows = useMemo<ClaimRow[]>(() => rows
    .filter(r => r.override_tx_type === 'invoice_payment'
      && r.status !== 'rejected' && !r.already_imported)
    .map(r => {
      const own = (r.parsed.debit || 0) > 0 ? (r.parsed.debit || 0) : (r.parsed.credit || 0)
      const attached = r.parsed.currency === 'RSD' ? own : (attachedBook(r.parsed)?.amount_rsd || 0)

      // ── Working the dinar figure out rather than giving up on it ───────
      //
      // `amount_rsd` is attached by the analysis step and is missing on a row
      // that skipped it. The row still knows what it paid, in its own
      // currency, and the FIRST invoice it ticked carries the rate it was
      // booked at. Where the two currencies agree, that rate converts the
      // payment.
      //
      // For the picker only. Nothing here is posted; the posting fetches the
      // official rate for the day. What it buys is a partial payment staying
      // partial: a row paying half an invoice must leave the other half on
      // offer, and an unknown amount cannot do that.
      const first = (r.override_linked_invoice_ids || [])[0]
      const inv = first ? openInvoices.find(i => i.id === first) : null
      const viaInvoice = inv && inv.currency === r.parsed.currency && (inv.exchange_rate || 0) > 0
        ? toRsd(own, inv)
        : 0
      const rsd = attached > 0 ? attached : viaInvoice

      return {
        id: r.parsed.id,
        // ── An unknown amount is the WHOLE invoice, not none of it ───────
        //
        // The claims are compared in RSD, and `amount_rsd` is attached by
        // `recognize`. A row that never went through it — or one whose
        // rate lookup gave nothing — had no dinar figure, and this read that
        // as a claim of zero: the row plainly closed a 505,023 RSD invoice,
        // claimed nothing, and the invoice went on being offered to every
        // other line of the statement. Which is the exact trap the claims
        // exist to close, reopened by a silent zero.
        //
        // Only where it genuinely cannot be worked out — a row in one
        // currency against an invoice in another, with no rate on file — is
        // it taken to settle what it ticked in full, the way the bank
        // statement dialog has always taken it. The two errors are not equal:
        // offering an invoice that is already spoken for leaves another one
        // open and still reconciles to the penny, while hiding one that had
        // room is visible, says so, and has a button beside it.
        amount: rsd > 0 ? rsd : Number.POSITIVE_INFINITY,
        invoiceIds: r.override_linked_invoice_ids || [],
      }
    }), [rows, openInvoices])

  /** A row id means nothing to a person; its position in the list does. */
  const claimRowLabel = useCallback((rowId: string) => {
    const idx = rows.findIndex(r => r.parsed.id === rowId)
    return idx >= 0 ? `stavka ${idx + 1}` : 'druga stavka'
  }, [rows])

  const alreadyImported = rows.filter(r => r.already_imported).length

  const toCheck = (r: ImportRow) => !r.already_imported && r.status === 'pending' && !r.recognition?.sure

  const getTxTypeBadge = (type: string) => {
    if (type === 'direct') return { bg: DIALOG.accentFill, color: DIALOG.accent, label: '⚡ Direktna' }
    if (type === 'passthrough') return { bg: DIALOG.amberFill, color: DIALOG.amber, label: '🔄 Prolazna' }
    return { bg: DIALOG.blueFill, color: DIALOG.blue, label: '💳 Plać. fakture' }
  }

  if (step === 'done') return (
    <div style={s.overlay}>
      <div style={{ ...s.dialog, alignItems: 'center', justifyContent: 'center', gap: '16px', minHeight: '260px' }}>
        <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: 'var(--green-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" style={{ stroke: DIALOG.accent }} strokeWidth="2"><path d="M5 13l4 4L19 7" /></svg>
        </div>
        {/* *(plan wording, Task 4)* for the refused record */}
        <div style={{ fontFamily: 'Georgia,serif', fontSize: '22px', color: 'var(--text-1)' }}>{recordRefusal ? 'Uvoz nije zapisan.' : 'Uvoz je završen.'}</div>
        <div style={{ fontSize: '13px', color: 'var(--text-2)', textAlign: 'center' as const }}>Proknjiženo stavki: {doneCounts.booked}.<br />Preskočeno: {doneCounts.skipped}.</div>
        {recordRefusal && (
          <div role="alert" style={{
            fontSize: '12px', lineHeight: 1.5, color: DIALOG.amber, background: DIALOG.amberFill,
            border: '0.5px solid ' + DIALOG.amber, borderRadius: '8px', padding: '10px 14px',
            maxWidth: '560px', textAlign: 'left' as const,
          }}>
            {recordRefusal}
          </div>
        )}
        {doneNote && <div style={{ fontSize: '12px', color: DIALOG.dim, maxWidth: '560px', textAlign: 'center' as const }}>{doneNote}</div>}
        {settlementWarning && (
          <div style={{
            fontSize: '12px', lineHeight: 1.5, color: DIALOG.amber, background: DIALOG.amberFill,
            border: '0.5px solid ' + DIALOG.amber, borderRadius: '8px', padding: '10px 14px',
            maxWidth: '560px', textAlign: 'left' as const,
          }}>
            ⚠ {settlementWarning}
          </div>
        )}
        {/* What a recorded movement or a credit payment left to act on, and
          * what a movement wrote into the schedule — which Budžet i prognoza
          * and Novčani tok read now. */}
        {movementNotes.map((note, i) => (
          <div key={i} role="alert" style={{
            fontSize: '12px', lineHeight: 1.5, color: DIALOG.amber, background: DIALOG.amberFill,
            border: '0.5px solid ' + DIALOG.amber, borderRadius: '8px', padding: '10px 14px',
            maxWidth: '560px', textAlign: 'left' as const,
          }}>
            ⚠ {note}
          </div>
        ))}
        {scheduleWrote.map((note, i) => (
          <div key={i} style={{ fontSize: '12px', lineHeight: 1.5, color: DIALOG.dim, maxWidth: '560px', textAlign: 'left' as const }}>
            {note}
          </div>
        ))}
        <button style={s.btnPrimary} onClick={() => { onImported(); onClose() }}>Prikaži transakcije</button>
      </div>
    </div>
  )

  if (step === 'posting') return (
    <div style={s.overlay}>
      <div style={{ ...s.dialog, alignItems: 'center', justifyContent: 'center', gap: '16px', minHeight: '260px' }}>
        <div style={{ fontSize: '13px', color: DIALOG.dim }}>Knjiženje… {progress}%</div>
        <div style={{ ...s.progressBar, width: '300px' }}><div style={{ ...s.progressFill, width: `${progress}%` }} /></div>
      </div>
    </div>
  )

  return (
    <div style={s.overlay}>
      <div style={s.dialog}>
        <div style={s.header}>
          <div>
            <div style={s.headerTitle}>{step === 'upload' ? '📥 Grupni uvoz — izvod' : `📋 Pregled i knjiženje — stavki: ${rows.length}`}</div>
            <div style={s.headerSub}>{step === 'upload' ? 'Podržano: Raiffeisen/Intesa · Halcom · Truist · Bank of America · Amex · Wio' : `prihvaćeno: ${accepted} · odbijeno: ${rejected} · na čekanju: ${pending}`}</div>
          </div>
          <button style={s.closeBtn} onClick={onClose}>×</button>
        </div>

        <div style={s.body}>
          {step === 'upload' && (
            <>
              <div style={s.section}>
                <div style={s.sectionTitle}>Firma i banka</div>
                <div style={s.row2}>
                  {showPicker && (
                    <div style={s.field}>
                      <label style={s.lbl}>Firma <span style={s.req}>*</span></label>
                      <select style={s.select} value={company} onChange={e => setCompany(e.target.value)}>
                        <option value="">Izaberite firmu…</option>
                        {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </div>
                  )}
                  <div style={s.field}>
                    <label style={s.lbl}>Tekući račun <span style={s.req}>*</span></label>
                    <select style={s.select} value={bank} onChange={e => setBank(e.target.value)} disabled={!company}>
                      <option value="">Izaberite banku…</option>
                      {banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                  </div>
                </div>
                {accountPicker}
              </div>
              <div style={s.section}>
                <div style={s.sectionTitle}>Otpremanje fajla</div>
                <div style={s.dropZone} onDrop={handleDrop} onDragOver={e => e.preventDefault()} onClick={() => fileRef.current?.click()}>
                  <input ref={fileRef} type="file" accept=".txt,.csv,.xlsx,.xls" multiple style={{ display: 'none' }}
                    onChange={e => { handleFiles(Array.from(e.target.files || [])) }} />
                  {fileName ? (
                    <div>
                      <div style={{ fontSize: '24px', marginBottom: '8px' }}>📄</div>
                      <div style={{ fontSize: '14px', fontWeight: '500', color: DIALOG.accent }}>{fileName}</div>
                      {detectedFormat && <div style={{ fontSize: '12px', color: DIALOG.accent, marginTop: '4px', background: DIALOG.accentFill, padding: '3px 10px', borderRadius: '20px', display: 'inline-block' }}>{FORMAT_LABELS[detectedFormat]} detected</div>}
                      {encodingNote && <div style={{ fontSize: '11px', color: DIALOG.amber, marginTop: '4px' }}>{encodingNote}</div>}
                      <div style={{ fontSize: '12px', color: DIALOG.dim, marginTop: '6px' }}>Učitano stavki: {rows.length} — kliknite za promenu</div>
                    </div>
                  ) : (
                    <div>
                      <div style={{ fontSize: '32px', marginBottom: '12px' }}>📂</div>
                      <div style={{ fontSize: '14px', fontWeight: '500', color: DIALOG.text, marginBottom: '8px' }}>Prevucite fajl ovde ili kliknite da ga izaberete</div>
                      <div style={{ display: 'flex', gap: '6px', justifyContent: 'center', flexWrap: 'wrap' as const }}>
                        {Object.entries(FORMAT_LABELS).map(([k, v]) => (
                          <span key={k} style={{ fontSize: '11px', padding: '3px 10px', borderRadius: '20px', background: DIALOG.raised, color: DIALOG.dim }}>{v}</span>
                        ))}
                      </div>
                      <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '8px' }}>Za izvod iz Halcom-a izaberite oba fajla odjednom: fajl sa stavkama i zbirni fajl (_cov.txt).</div>
                    </div>
                  )}
                </div>
                {parseError && <div style={s.errorMsg}>⚠️ {parseError}</div>}
              </div>
              {rows.length > 0 && (
                <div style={s.section}>
                  <div style={s.sectionTitle}>Pregled učitanog</div>
                  <StatementNoteLine note={statementNote} />
                  <div style={s.infoBox}>
                    <strong>stavki: {rows.length}</strong> · <strong>troškova: {rows.filter(r => (r.parsed.debit || 0) > 0).length}</strong> · <strong>prihoda: {rows.filter(r => (r.parsed.credit || 0) > 0).length}</strong>
                    {detectedFormat && <span style={{ marginLeft: '8px', opacity: 0.8 }}>· {FORMAT_LABELS[detectedFormat]}</span>}
                    {rows.filter(r => r.override_partner_id).length > 0 && (
                      <span style={{ marginLeft: '8px', color: DIALOG.accent }}>· ✓ partnera prepoznatih po broju računa: {rows.filter(r => r.override_partner_id).length}</span>
                    )}
                  </div>
                  <div style={s.previewList}>
                    {rows.slice(0, 5).map(r => (
                      <div key={r.parsed.id} style={s.previewRow}>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <div style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-1)' }}>{r.override_partner_name || r.parsed.partner_name || '—'}</div>
                            {r.override_partner_id && <span style={{ fontSize: '10px', color: DIALOG.accent, background: DIALOG.accentFill, padding: '1px 6px', borderRadius: '20px' }}>✓ prepoznat</span>}
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text-2)' }}>{r.parsed.date} · {r.parsed.description?.slice(0, 60)}</div>
                        </div>
                        <div style={{ textAlign: 'right' as const }}>
                          {(r.parsed.debit || 0) > 0 && <div style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.red }}>-{fmtMoney(r.parsed.debit || 0, r.parsed.currency)}</div>}
                          {(r.parsed.credit || 0) > 0 && <div style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.accent }}>+{fmtMoney(r.parsed.credit || 0, r.parsed.currency)}</div>}
                        </div>
                      </div>
                    ))}
                    {rows.length > 5 && <div style={{ padding: '8px 14px', fontSize: '12px', color: DIALOG.faint, textAlign: 'center' as const }}>+ još {rows.length - 5} stavki…</div>}
                  </div>
                </div>
              )}
              {company && bank && (
                <div style={{ ...s.section, marginTop: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', paddingBottom: '6px', borderBottom: '1px solid var(--ink-a06)', marginBottom: '10px' }}
                    onClick={() => setHistoryExpanded(prev => !prev)}>
                    <div style={{ fontSize: '10px', fontWeight: '600', color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.1em' }}>
                      🕐 Prethodni uvozi — ovaj račun
                      {importHistory.length > 0 && <span style={{ marginLeft: '8px', background: 'var(--green-a15)', color: 'var(--green)', padding: '1px 7px', borderRadius: '20px', fontSize: '10px' }}>{importHistory.length}</span>}
                    </div>
                    <span style={{ fontSize: '10px', color: 'var(--text-2)' }}>{historyExpanded ? '▲ Sakrij' : '▼ Prikaži'}</span>
                  </div>
                  {historyNotice && (
                    <div style={{ ...s.infoBox, background: 'var(--green-a08)', borderColor: 'var(--green-a25)', color: 'var(--green)', marginBottom: '10px' }}>{historyNotice}</div>
                  )}
                  {historyError && (
                    <div style={{ ...s.infoBox, background: DIALOG.redFill, borderColor: DIALOG.redSoft, color: DIALOG.red, marginBottom: '10px' }}>⚠️ {historyError}</div>
                  )}
                  {historyExpanded && (
                    importHistory.length === 0 ? (
                      <div style={{ fontSize: '12px', color: 'var(--text-2)', padding: '10px 14px', background: 'var(--ink-a03)', borderRadius: '8px', border: '1px solid var(--ink-a06)' }}>
                        Za ovaj račun nema prethodnih uvoza.
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '6px', maxHeight: '220px', overflowY: 'auto' as const }}>
                        {importHistory.map(log => (
                          <div key={log.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 14px', background: 'var(--ink-a03)', borderRadius: '8px', border: '1px solid var(--ink-a06)' }}>
                            <div style={{ flex: 1 }}>
                              <div style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-1)' }}>{log.file_name || 'Nepoznat fajl'}</div>
                              <div style={{ fontSize: '11px', color: 'var(--text-2)', marginTop: '2px' }}>
                                {log.date_from && log.date_to ? `${log.date_from} → ${log.date_to}` : log.date_from || '—'}
                                {log.row_count ? ` · stavki: ${log.row_count}` : ''}
                              </div>
                            </div>
                            <div style={{ fontSize: '11px', color: 'var(--text-2)', whiteSpace: 'nowrap' as const }}>
                              {new Date(log.created_at).toLocaleDateString('sr-Latn-RS')}
                            </div>
                            <div style={{ fontSize: '10px', padding: '2px 8px', borderRadius: '20px', background: 'var(--green-a10)', color: 'var(--green)', whiteSpace: 'nowrap' as const }}>✓ Uvezeno</div>
                            {/* Without a batch id nothing ties this import's
                                rows together, so there is no statement to
                                reopen. Say so rather than offer a button that
                                cannot work. */}
                            {log.filing_ref ? (
                              <>
                                {onEditStatement && (
                                  <button
                                    style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 11px', border: '0.5px solid ' + DIALOG.border, borderRadius: '6px', background: 'transparent', color: DIALOG.dim, cursor: 'pointer', whiteSpace: 'nowrap' as const }}
                                    title="Otvori ovaj uvoz u uređivaču izvoda i izmeni šta je proknjižio"
                                    onClick={() => onEditStatement(log)}>✎ Izmeni</button>
                                )}
                                <button
                                  style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 11px', border: '0.5px solid ' + DIALOG.red, borderRadius: '6px', background: 'transparent', color: DIALOG.red, cursor: deletingBatch ? 'wait' : 'pointer', whiteSpace: 'nowrap' as const, opacity: deletingBatch === log.filing_ref ? 0.6 : 1 }}
                                  disabled={!!deletingBatch}
                                  title="Obriši ovaj uvoz i svaku transakciju, raspodelu i ratu koju je napravio"
                                  onClick={() => deleteImport(log)}>
                                  {deletingBatch === log.filing_ref ? '…' : '🗑 Obriši'}
                                </button>
                              </>
                            ) : (
                              <span style={{ fontSize: '10px', color: DIALOG.faint, padding: '4px 6px', whiteSpace: 'nowrap' as const }}
                                title="Ovaj uvoz je prošao pre nego što su se redovi pratili kao grupa, pa se ne mogu vezati za njega. Te transakcije se menjaju pojedinačno.">
                                nije povezan
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )
                  )}
                </div>
              )}
              {analyzing && (
                <div style={s.analyzingBox}>
                  <div style={{ fontSize: '13px', color: DIALOG.accent, marginBottom: '8px' }}>🔎 Prepoznajem stavke ({rows.length}): otvorene fakture i ranija knjiženja partnera…</div>
                  <div style={s.progressBar}><div style={{ ...s.progressFill, width: `${progress}%`, transition: 'width 0.5s' }} /></div>
                  <div style={{ fontSize: '11px', color: DIALOG.accent, marginTop: '6px' }}>završeno {progress}%</div>
                </div>
              )}
              {analyzeError && <div style={{ ...s.infoBox, background: DIALOG.redFill, borderColor: DIALOG.redSoft, color: DIALOG.red, marginTop: '12px' }}>⚠️ {analyzeError}</div>}
            </>
          )}

          {step === 'review' && (
            <>
              <StatementNoteLine note={statementNote} />
              {/* Why posting stopped (a rate, an advance, a pre-books invoice
                  refused), or what recognition could not read: until now said
                  only on the upload step, which posting never returns to. */}
              {analyzeError && <div role="alert" style={{ ...s.infoBox, background: DIALOG.redFill, borderColor: DIALOG.redSoft, color: DIALOG.red, marginBottom: '12px' }}>⚠️ {analyzeError}</div>}
              {/* The account can still be chosen here; why posting waits for
                  it is said above the rows, politely: the Halcom note owns
                  role="alert". */}
              {!isHalcomFile && bankAccounts.length > 0 && <div style={{ marginBottom: '12px' }}>{accountPicker}</div>}
              {target.why && (
                <div aria-live="polite" style={{ ...s.infoBox, background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber, marginBottom: '12px' }}>
                  {`${target.why} Ništa nije proknjiženo.`}
                </div>
              )}
              <div style={s.reviewSummary}>
                <div style={s.reviewStat}><span style={{ fontSize: '20px', fontWeight: '600', color: DIALOG.accent }}>{accepted}</span><span style={{ fontSize: '11px', color: 'var(--text-2)' }}>Prihvaćeno</span></div>
                <div style={s.reviewStat}><span style={{ fontSize: '20px', fontWeight: '600', color: DIALOG.red }}>{rejected}</span><span style={{ fontSize: '11px', color: 'var(--text-2)' }}>Odbijeno</span></div>
                <div style={s.reviewStat}><span style={{ fontSize: '20px', fontWeight: '600', color: DIALOG.amber }}>{pending}</span><span style={{ fontSize: '11px', color: 'var(--text-2)' }}>Na čekanju</span></div>
                <div style={s.reviewStat}><span style={{ fontSize: '20px', fontWeight: '600', color: DIALOG.accent }}>{rows.filter(r => r.override_partner_id).length}</span><span style={{ fontSize: '11px', color: 'var(--text-2)' }}>Prepoznato</span></div>
                {alreadyImported > 0 && (
                  <div style={s.reviewStat}>
                    <span style={{ fontSize: '20px', fontWeight: '600', color: 'var(--blue)' }}>{alreadyImported}</span>
                    <span style={{ fontSize: '11px', color: 'var(--text-2)' }}>Već uvezeno</span>
                  </div>
                )}
                <div style={{ marginLeft: 'auto', display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <label style={{ fontSize: '11px', color: 'var(--text-2)', display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={onlyToCheck} onChange={e => setOnlyToCheck(e.target.checked)} style={{ accentColor: DIALOG.amber }} />
                    Samo za proveru ({rows.filter(toCheck).length})
                  </label>
                  {rows.some(r => !r.already_imported && r.status === 'pending' && r.recognition?.sure) && (
                    <button style={s.btnSmallGreen} onClick={acceptSure}>✓ Prihvati sve sigurne</button>
                  )}
                  <button style={s.btnSmallGreen} onClick={acceptAll}>✓ Prihvati sve</button>
                  <button style={s.btnSmallRed} onClick={rejectAll}>✕ Odbij sve</button>
                </div>
              </div>

              <div style={s.reviewList}>
                {rows.filter(r => !onlyToCheck || toCheck(r)).map(row => {
                  const p = row.parsed
                  const isExpense = (p.debit || 0) > 0
                  const amount = isExpense ? p.debit : p.credit
                  // Money that came back, booked as an expense: it will be
                  // stored with a minus and reduce that expense. The same
                  // inputs as the `sign` at posting; an advance never is one.
                  const isRefund = isRefundLine({ debit: p.debit, credit: p.credit }, row.override_tx_type, row.override_tx_subtype)
                    && !effectiveAdvance(row.override_tx_type, row.override_tx_subtype, row.override_is_advance)
                  const isExpanded = expandedRow === p.id
                  const plSubs = getPlSubs(row.override_pl_category_id)
                  const linkedInvoice = openInvoices.find(i => i.id === row.override_linked_invoice_id)
                  const typeBadge = getTxTypeBadge(row.override_tx_type)
                  const rowAccounts = partnerAccounts.filter((pa: any) => pa.partner_id === row.override_partner_id)
                  const parsedAccount = p.account_number?.trim()
                  const parsedAccountClean = (parsedAccount || '').replace(/[\r\n\t]/g, '').trim()
                  const accountInDB = parsedAccountClean && rowAccounts.some((a: any) => {
                    const dbAccClean = (a.account_number || '').replace(/[\r\n\t]/g, '').trim()
                    return dbAccClean === parsedAccountClean ||
                      normalizeAccountNumber(dbAccClean) === normalizeAccountNumber(parsedAccountClean)
                  })

                  return (
                    <div key={p.id} style={{ ...s.reviewRow, ...(row.status === 'accepted' ? s.reviewRowAccepted : {}), ...(row.status === 'rejected' ? s.reviewRowRejected : {}), ...(row.override_tx_type === 'passthrough' ? s.reviewRowPassthrough : {}) }}>
                      <div style={s.reviewRowMain} onClick={() => toggleExpand(p.id)}>
                        <div style={{ flexShrink: 0, width: '14px', fontSize: '11px', color: DIALOG.faint }}>{isExpanded ? '▼' : '▶'}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '2px', flexWrap: 'wrap' as const }}>
                            <span style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-1)' }}>{row.override_partner_name || p.partner_name || '—'}</span>
                            {row.override_partner_id && <span style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: DIALOG.accentFill, color: DIALOG.accent }}>✓ baza</span>}
                            {row.recognition && !row.already_imported && (
                              <span title={row.recognition.label} style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: row.recognition.sure ? DIALOG.accentFill : DIALOG.amberFill, color: row.recognition.sure ? DIALOG.accent : DIALOG.amber }}>
                                {row.recognition.sure ? '✓ ' : 'proveri · '}{row.recognition.label}
                              </span>
                            )}
                            <span style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: typeBadge.bg, color: typeBadge.color }}>{typeBadge.label}</span>
                            {isRefund && <span style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: DIALOG.accentFill, color: DIALOG.accent }}>{REFUND_TAG}</span>}
                            <span style={{ fontSize: '10px', color: DIALOG.faint }}>{FORMAT_LABELS[p.source_format]}</span>
                            {row.already_imported && (
                              <span style={{
                                fontSize: '10px', fontWeight: 600, padding: '2px 7px', borderRadius: '4px',
                                background: 'var(--blue-a15)', color: 'var(--blue)',
                              }}>
                                već uvezeno
                              </span>
                            )}
                            {effectiveAdvance(row.override_tx_type, row.override_tx_subtype, row.override_is_advance) && (
                              <span style={ADVANCE_BADGE_STYLE}>{ADVANCE_LABEL}</span>
                            )}
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--text-2)' }}>{p.date} · {p.description?.slice(0, 65)}{(p.description?.length || 0) > 65 ? '...' : ''}</div>
                          {row.override_tx_type === 'direct' && row.override_pl_category_name && (
                            <div style={{ fontSize: '11px', color: DIALOG.accent, marginTop: '2px' }}>📊 {row.override_pl_category_name}{row.override_department_name ? ` · ${row.override_department_name}` : ''}</div>
                          )}
                          {row.override_tx_type === 'invoice_payment' && (
                            <div style={{ fontSize: '11px', color: DIALOG.blue, marginTop: '2px' }}>💳 Samo novčani tok{row.override_pre_books && booksStart
                              ? <> · Zatvara: {row.override_pre_books.documentNumber || 'bez broja'} <span style={{ color: DIALOG.amber }}>({PRE_BOOKS_PICK_TEXT.label(booksStart)})</span></>
                              : linkedInvoice ? ` · Zatvara: ${linkedInvoice.partner_name || '—'}` : ' · Bez povezane fakture'}</div>
                          )}
                          {row.override_tx_type === 'passthrough' && (
                            <div style={{ fontSize: '11px', color: DIALOG.amber, marginTop: '2px' }}>🔄 {row.override_pt_direction === 'in' ? '📥 UPLATA' : '📤 ISPLATA'} · Period: {row.override_pt_period || '—'}</div>
                          )}
                        </div>
                        <div style={{ textAlign: 'right' as const, flexShrink: 0, marginRight: '10px' }}>
                          {/* A refund reads as money that came back: the green
                              of a credit, with the minus it reduces the
                              expense by — and the tag beside the name says so
                              in words. */}
                          <div data-testid={`review-amount-${p.id}`} style={{ fontSize: '13px', fontWeight: '500', color: isExpense ? DIALOG.red : DIALOG.accent }}>{isExpense || isRefund ? '-' : '+'}{fmtMoney(amount || 0, p.currency)}</div>
                          <div style={{ fontSize: '10px', color: DIALOG.faint }}>{p.statement_number ? `Izvod #${p.statement_number}` : p.date}</div>
                        </div>
                        <div style={{ display: 'flex', gap: '4px', flexShrink: 0 }} onClick={e => e.stopPropagation()}>
                          <button style={{ ...s.actionBtn, ...(row.status === 'accepted' ? s.actionBtnAccepted : {}) }} onClick={() => acceptRow(p.id)}>✓</button>
                          <button style={{ ...s.actionBtn, ...(row.status === 'rejected' ? s.actionBtnRejected : {}) }} onClick={() => rejectRow(p.id)}>✕</button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div style={s.editPanel} onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>
                          {row.recognition && <div style={s.recognitionNote}>{row.recognition.sure ? '✓ Prepoznato' : '⚠ Proverite'}: {row.recognition.label}</div>}

                          {/* The line as the file read it, and correctable --
                              a statement is not always right, and until now
                              only the bank statement dialog let it be fixed. */}
                          <div style={{ marginBottom: '12px' }}>
                            <div style={{ ...s.editLbl, marginBottom: '6px' }}>Sama stavka</div>
                            <div style={s.editGrid2}>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Datum</label>
                                {/* A date input shows nothing at all when it
                                    is handed `14.10.2026`, which is how a
                                    statement writes it and how the file is
                                    kept. */}
                                <input type="date" style={s.editInput} value={isoDate(p.date)}
                                  onChange={e => updateParsed(p.id, { date: e.target.value })} />
                              </div>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Valuta</label>
                                <input style={s.editInput} value={p.currency || ''}
                                  onChange={e => updateParsed(p.id, { currency: e.target.value })} />
                              </div>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Isplata</label>
                                <input type="number" style={{ ...s.editInput, color: (p.debit || 0) > 0 ? DIALOG.red : undefined }}
                                  value={amountText(p.debit)} placeholder="—"
                                  onChange={e => updateParsed(p.id, editedAmounts('debit', e.target.value, { debit: p.debit, credit: p.credit }))} />
                              </div>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Uplata</label>
                                <input type="number" style={{ ...s.editInput, color: (p.credit || 0) > 0 ? DIALOG.accent : undefined }}
                                  value={amountText(p.credit)} placeholder="—"
                                  onChange={e => updateParsed(p.id, editedAmounts('credit', e.target.value, { debit: p.debit, credit: p.credit }))} />
                              </div>
                            </div>
                            <div style={{ ...s.editField, marginTop: '10px' }}>
                              <label style={s.editLbl}>Opis</label>
                              <input style={s.editInput} value={p.description || ''}
                                onChange={e => updateParsed(p.id, { description: e.target.value })} />
                            </div>
                            <div style={{ ...s.editGrid2, marginTop: '10px' }}>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Broj računa</label>
                                <input style={s.editInput} value={p.account_number || ''} placeholder="265-…"
                                  onChange={e => updateParsed(p.id, { account_number: e.target.value })} />
                              </div>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Model</label>
                                <input style={s.editInput} value={p.model || ''} placeholder="97"
                                  onChange={e => updateParsed(p.id, { model: e.target.value })} />
                              </div>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Poziv na broj</label>
                                <input style={s.editInput} value={p.reference_number || ''}
                                  onChange={e => updateParsed(p.id, { reference_number: e.target.value })} />
                              </div>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Partner na stavci</label>
                                <input style={s.editInput} value={p.partner_name || ''}
                                  onChange={e => updateParsed(p.id, { partner_name: e.target.value })} />
                              </div>
                            </div>
                          </div>

                          <div style={s.editGrid2}>
                            {/* Partner field with dropdown search */}
                            <div style={s.editField}>
                              <label style={s.editLbl}>Partner</label>
                              <div style={{ position: 'relative' as const }}>
                                <input
                                  style={{ ...s.editInput, border: row.override_partner_id ? '1.5px solid ' + DIALOG.accent : '1.5px solid ' + DIALOG.border, paddingRight: '28px' }}
                                  value={reviewPartnerSearch[p.id] !== undefined ? reviewPartnerSearch[p.id] : row.override_partner_name}
                                  onChange={e => {
                                    setReviewPartnerSearch(prev => ({ ...prev, [p.id]: e.target.value }))
                                    updateRow(p.id, { override_partner_name: e.target.value, override_partner_id: '' })
                                  }}
                                  onFocus={() => setPartnerFieldFocus(p.id)}
                                  onBlur={() => setPartnerFieldFocus(f => (f === p.id ? null : f))}
                                  placeholder="Pretražite ili unesite partnera…"
                                />
                                <span style={{ position: 'absolute' as const, right: '8px', top: '50%', transform: 'translateY(-50%)', fontSize: '12px', color: row.override_partner_id ? DIALOG.accent : DIALOG.faint, pointerEvents: 'none' as const }}>
                                  {row.override_partner_id ? '✓' : '✎'}
                                </span>
                                {!row.override_partner_id && (partnerFieldFocus === p.id || (reviewPartnerSearch[p.id] ?? '').length > 0 || row.override_partner_name.length > 0) && (
                                  <div style={{ position: 'absolute' as const, top: '100%', left: 0, right: 0, background: DIALOG.panel, border: '1px solid ' + DIALOG.border, borderRadius: '6px', zIndex: 300, boxShadow: '0 8px 24px var(--shade-a15)', maxHeight: '220px', overflowY: 'auto' as const }}>
                                    {partners.filter(pt => pt.name.toLowerCase().includes((reviewPartnerSearch[p.id] ?? row.override_partner_name).toLowerCase())).slice(0, 8).map(pt => (
                                      <div key={pt.id} style={{ padding: '7px 10px', fontSize: '12px', cursor: 'pointer', borderBottom: '0.5px solid ' + DIALOG.borderSoft, display: 'flex', flexDirection: 'column' as const }}
                                        onMouseDown={e => {
                                          e.preventDefault()
                                          updateRow(p.id, { override_partner_name: pt.name, override_partner_id: pt.id })
                                          setReviewPartnerSearch(prev => ({ ...prev, [p.id]: pt.name }))
                                        }}>
                                        <span style={{ fontWeight: '500', color: DIALOG.text }}>{pt.name}</span>
                                        {partnerAccounts.filter((pa: any) => pa.partner_id === pt.id).length > 0 && (
                                          <span style={{ fontSize: '10px', color: DIALOG.accent }}>{partnerAccounts.filter((pa: any) => pa.partner_id === pt.id).length} account(s) on file</span>
                                        )}
                                      </div>
                                    ))}
                                    {(() => {
                                      // Always the last choice, whether or not a name matched: a
                                      // partner that resembles an existing one may still be new.
                                      const searchTerm = (reviewPartnerSearch[p.id] ?? row.override_partner_name).trim()
                                      const noMatch = !!searchTerm && partners.filter(pt => pt.name.toLowerCase().includes(searchTerm.toLowerCase())).length === 0
                                      const initialName = searchTerm || (p.partner_name || '').trim()
                                      return (
                                        <div style={{ padding: '8px 10px', borderTop: '0.5px solid ' + DIALOG.border, background: DIALOG.raised }}>
                                          {noMatch && <div style={{ fontSize: '11px', color: DIALOG.dim, marginBottom: '6px' }}>„{searchTerm}“ nije u bazi partnera</div>}
                                          <button
                                            style={{ fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '5px 12px', border: 'none', borderRadius: '6px', background: noMatch ? DIALOG.accent : 'transparent', color: noMatch ? DIALOG.onAccent : DIALOG.accent, cursor: 'pointer', width: '100%', ...(noMatch ? {} : { border: '0.5px solid ' + DIALOG.accent }) }}
                                            onMouseDown={e => { e.preventDefault(); setReviewPartnerSearch(prev => ({ ...prev, [p.id]: '' })); openPartnerDialog(p.id, initialName, p.account_number || '') }}>
                                            {searchTerm ? <>➕ Dodaj „{searchTerm}“ kao novog partnera (uz pretragu NBS)</> : '➕ Dodaj novog partnera (uz pretragu NBS)'}
                                          </button>
                                        </div>
                                      )
                                    })()}
                                  </div>
                                )}
                              </div>

                              {/* Partner accounts */}
                              {rowAccounts.length > 0 && (
                                <div style={{ marginTop: '6px' }}>
                                  <label style={{ ...s.editLbl, display: 'block', marginBottom: '4px' }}>Račun partnera ({rowAccounts.length})</label>
                                  <select style={{ ...s.editSelect, border: '1.5px solid ' + DIALOG.accent, background: DIALOG.accentFill }}
                                    defaultValue={rowAccounts.find((a: any) => normalizeAccountNumber(a.account_number) === normalizeAccountNumber(parsedAccount || ''))?.account_number || defaultAccount(rowAccounts)?.account_number || ''}>
                                    <option value="">— Bez računa —</option>
                                    {rowAccounts.map((acc: any) => (
                                      <option key={acc.id} value={acc.account_number}>
                                        {acc.account_number}{acc.bank_name ? ` · ${acc.bank_name}` : ''}{accountSuffix(acc)}{acc.is_primary ? ' ★' : ''}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              )}

                              {/* Save account button if not in DB */}
                              {row.override_partner_id && parsedAccount && !accountInDB && (
                                <div style={{ marginTop: '6px', background: DIALOG.amberFill, border: '0.5px solid ' + DIALOG.amber, borderRadius: '6px', padding: '7px 10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                                  <span style={{ fontSize: '11px', color: DIALOG.amber }}>Račun <strong>{parsedAccount}</strong> nije unet za ovog partnera</span>
                                  <button
                                    style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '3px 10px', border: 'none', borderRadius: '5px', background: DIALOG.amber, color: DIALOG.onAccent, cursor: 'pointer', whiteSpace: 'nowrap' as const }}
                                    onClick={() => saveAccountToPartner(p.id, row.override_partner_id, parsedAccount)}>
                                    {savingAccount[p.id] ? '⏳' : '➕ Sačuvaj račun'}
                                  </button>
                                </div>
                              )}
                            </div>

                            <div style={s.editField}>
                              <label style={s.editLbl}>Tip</label>
                              <select style={s.editSelect} value={row.override_tx_type}
                                onChange={e => updateRow(p.id, { override_tx_type: e.target.value as any, override_pl_category_id: '', override_pl_category_name: '', override_pl_subcategory_id: '', override_pl_subcategory_name: '', override_department_id: '', override_department_name: '' })}>
                                <option value="direct">⚡ Direktna (utiče na P&L)</option>
                                <option value="invoice_payment">💳 Plaćanje fakture (samo novac)</option>
                                <option value="passthrough">🔄 Prolazna stavka (tranzit)</option>
                                <option value="credit_payment">🏦 Otplata kredita (zatvara rate)</option>
                              </select>
                            </div>
                          </div>

                          {row.override_tx_type === 'passthrough' && (
                            <>
                              <div style={s.editSectionTitle}>Podaci o prolaznoj stavci</div>
                              <div style={s.editGrid2}>
                                <div style={s.editField}>
                                  <label style={s.editLbl}>Smer</label>
                                  <select style={s.editSelect} value={row.override_pt_direction} onChange={e => updateRow(p.id, { override_pt_direction: e.target.value as 'in' | 'out' })}>
                                    <option value="in">📥 UPLATA</option><option value="out">📤 ISPLATA</option>
                                  </select>
                                </div>
                                <div style={s.editField}>
                                  <label style={s.editLbl}>Period (mesec)</label>
                                  <input type="month" style={s.editInput} value={row.override_pt_period} onChange={e => updateRow(p.id, { override_pt_period: e.target.value })} />
                                </div>
                              </div>
                              <div style={{ marginTop: '8px' }}>
                                <div style={s.editField}>
                                  <label style={s.editLbl}>Napomena</label>
                                  <input style={s.editInput} value={row.override_note} onChange={e => updateRow(p.id, { override_note: e.target.value })} placeholder={p.description?.slice(0, 40)} />
                                </div>
                              </div>
                            </>
                          )}

                          {row.override_tx_type === 'credit_payment' && (
                            <div style={{ gridColumn: '1 / -1', marginTop: '8px' }}>
                              <div style={s.editSectionTitle}>Rate kredita</div>
                              <SystemCategoryNotice what="Otplate kredita" roles={CREDIT_ROLES}
                                map={systemCategories.map} loading={systemCategories.loading} />
                              <CreditInstallmentSelector
                                credits={credits}
                                selectedCreditId={row.override_credit_id}
                                onCreditChange={async id => {
                                  updateRow(p.id, { override_credit_id: id, override_installment_ids: [] })
                                  if (id) {
                                    const { data } = await supabase
                                      .from('credit_installments')
                                      .select('id,installment_no,due_date,principal_amount,interest_amount,total_amount,status')
                                      .eq('credit_id', id).eq('status', 'outstanding').order('due_date')
                                    if (data) setBulkInstallments(prev => ({ ...prev, [p.id]: data }))
                                  }
                                }}
                                installments={bulkInstallments[p.id] || []}
                                selectedInstallmentIds={row.override_installment_ids}
                                onToggle={id => updateRow(p.id, {
                                  override_installment_ids: row.override_installment_ids.includes(id)
                                    ? row.override_installment_ids.filter((x: string) => x !== id)
                                    : [...row.override_installment_ids, id]
                                })}
                                onToggleAll={() => {
                                  const all = (bulkInstallments[p.id] || []).map((i: any) => i.id)
                                  updateRow(p.id, {
                                    override_installment_ids:
                                      row.override_installment_ids.length === all.length ? [] : all
                                  })
                                }}
                                selectedTotal={(bulkInstallments[p.id] || [])
                                  .filter((i: any) => row.override_installment_ids.includes(i.id))
                                  .reduce((s: number, i: any) => s + i.total_amount, 0)}
                                // A revolving line with no interest instalment
                                // outstanding has nothing to tick, and "Sve rate
                                // su već plaćene" would not be what is
                                // happening: its principal is repaid.
                                asksForInstallments={!(revolvingCredits.some((c: any) => c.id === row.override_credit_id)
                                  && (bulkInstallments[p.id] || []).length === 0)}
                              />
                              {repaysPrincipal(row) && (
                                <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '6px' }}>
                                  Nije označena nijedna rata: ceo iznos stavke je povraćaj glavnice linije, a kamata se od tog meseca obračunava ponovo.
                                </div>
                              )}
                            </div>
                          )}


                          {row.override_tx_type !== 'passthrough' && (
                            <div style={{ ...s.editGrid2, marginTop: '8px' }}>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Podtip</label>
                                <select style={s.editSelect} value={row.override_tx_subtype} onChange={e => updateRow(p.id, { override_tx_subtype: e.target.value as any })}>
                                  <option value="expense">📤 Trošak</option><option value="revenue">📥 Prihod</option>
                                </select>
                              </div>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Napomena</label>
                                <input style={s.editInput} value={row.override_note} onChange={e => updateRow(p.id, { override_note: e.target.value })} placeholder={p.description?.slice(0, 40)} />
                              </div>
                            </div>
                          )}

                          {row.override_tx_type === 'invoice_payment' && (
                            <>
                              <div style={s.editSectionTitle}>Podaci za plaćanje</div>
                              <div style={s.editGrid2}>
                                <div style={s.editField}>
                                  <label style={s.editLbl}>Način plaćanja</label>
                                  <select style={s.editSelect} value={row.override_payment_method} onChange={e => updateRow(p.id, { override_payment_method: e.target.value })}>
                                    {PAYMENT_METHODS.map(m => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m] || m}</option>)}
                                  </select>
                                </div>
                                <div style={s.editField}>
                                  <label style={s.editLbl}>Poveži sa otvorenom fakturom</label>
                                  {/* The SEF invoice from before books start it closes */}
                                  {row.override_pre_books && booksStart && !invoicePickerOpen[p.id] && (
                                    <div style={{ marginBottom: '6px' }}>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '5px 8px', borderRadius: '6px', border: '1px solid ' + DIALOG.amber, background: DIALOG.amberFill, marginBottom: '3px' }}>
                                        <span style={{ fontSize: '12px', fontWeight: '500', color: DIALOG.amber, flex: 1 }}>{row.override_pre_books.documentNumber || 'bez broja'} · {PRE_BOOKS_PICK_TEXT.label(booksStart)}</span>
                                        <span style={{ fontSize: '10px', color: 'var(--text-2)' }}>{fmtMoney(row.override_pre_books.amount, row.override_pre_books.currency)}</span>
                                        <button aria-label="Ukloni izbor" style={{ background: 'none', border: 'none', color: 'var(--red)', fontSize: '13px', cursor: 'pointer', padding: '0 2px', lineHeight: 1 }}
                                          onClick={e => { e.stopPropagation(); updateRow(p.id, withoutPreBooks(row)) }}>×</button>
                                      </div>
                                      <button style={{ fontSize: '11px', color: 'var(--text-2)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 0' }}
                                        onClick={e => { e.stopPropagation(); setInvoicePickerOpen(prev => ({ ...prev, [p.id]: true })) }}>
                                        ✎ Izmeni izbor
                                      </button>
                                    </div>
                                  )}
                                  {/* Selected invoices summary */}
                                  {(row.override_linked_invoice_ids?.length > 0) && !invoicePickerOpen[p.id] && (
                                    <div style={{ marginBottom: '6px' }}>
                                      {row.override_linked_invoice_ids.map((invId, idx) => {
                                        const sel = openInvoices.find(i => i.id === invId)
                                        if (!sel) return null
                                        return (
                                          <div key={invId} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '5px 8px', borderRadius: '6px', border: '1px solid var(--green-a40)', background: 'var(--green-a06)', marginBottom: '3px' }}>
                                            <span style={{ fontSize: '10px', color: 'var(--text-2)', width: '14px' }}>{idx + 1}.</span>
                                            <span style={{ fontSize: '12px', fontWeight: '500', color: 'var(--green)', flex: 1 }}>{sel.partner_name || '—'}</span>
                                            <span style={{ fontSize: '10px', color: 'var(--text-2)' }}>preostalo {fmtMoney(outstandingOwn(sel), sel.currency || 'RSD')}</span>
                                            <button style={{ background: 'none', border: 'none', color: 'var(--red)', fontSize: '13px', cursor: 'pointer', padding: '0 2px', lineHeight: 1 }}
                                              onClick={e => { e.stopPropagation(); updateRow(p.id, { override_linked_invoice_ids: row.override_linked_invoice_ids.filter(x => x !== invId), status: row.override_linked_invoice_ids.length <= 1 ? 'pending' as RowStatus : 'accepted' as RowStatus }) }}>×</button>
                                          </div>
                                        )
                                      })}
                                      <button style={{ fontSize: '11px', color: 'var(--text-2)', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 0' }}
                                        onClick={e => { e.stopPropagation(); setInvoicePickerOpen(prev => ({ ...prev, [p.id]: true })) }}>
                                        ✎ Izmeni izbor
                                      </button>
                                    </div>
                                  )}
                                  {/* Search + checkbox list */}
                                  {((!(row.override_linked_invoice_ids?.length > 0) && !row.override_pre_books) || invoicePickerOpen[p.id]) && (
                                    <>
                                  <input
                                    style={{ ...s.editInput, marginBottom: '6px' }}
                                    value={invoiceSearch[p.id] || ''}
                                    onChange={e => { e.stopPropagation(); setInvoiceSearch(prev => ({ ...prev, [p.id]: e.target.value })) }}
                                    onClick={e => e.stopPropagation()}
                                    placeholder="Pretraga po partneru, broju fakture ili iznosu…"
                                    autoFocus={invoicePickerOpen[p.id]}
                                  />
                                  {(() => {
                                    // Counted over the same list the picker
                                    // shows, so the number and the absence
                                    // cannot disagree.
                                    const hidden = openInvoices.filter(inv =>
                                      !(row.override_linked_invoice_ids || []).includes(inv.id)
                                      && freeForRow(
                                        { id: inv.id, remaining: inv.remaining_rsd || 0 } as OpenInvoice,
                                        claimRows, p.id).exhausted).length
                                    if (hidden === 0) return null
                                    return (
                                      <div style={{ fontSize: '11px', color: 'var(--text-2)', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                        <span>
                                          Faktura koje su već zauzete drugom stavkom: {hidden}
                                          {showTaken[p.id] ? ' — prikazane, zasivljene' : ' — skrivene'}
                                        </span>
                                        <button
                                          style={{ background: 'transparent', border: '1px solid var(--border-strong)', borderRadius: '6px', color: 'var(--text-2)', fontSize: '10.5px', padding: '2px 8px', cursor: 'pointer', fontFamily: "'Inter', system-ui, sans-serif" }}
                                          onClick={e => { e.stopPropagation(); setShowTaken(prev => ({ ...prev, [p.id]: !prev[p.id] })) }}>
                                          {showTaken[p.id] ? 'Sakrij ih' : 'Prikaži ih'}
                                        </button>
                                      </div>
                                    )
                                  })()}
                                  <div style={{ maxHeight: '220px', overflowY: 'auto' as const, display: 'flex', flexDirection: 'column' as const, gap: '3px' }}>
                                    <div
                                      style={{ padding: '6px 10px', borderRadius: '6px', border: '1px solid var(--ink-a08)', background: 'var(--ink-a03)', cursor: 'pointer', fontSize: '12px', color: 'var(--text-2)' }}
                                      onClick={e => { e.stopPropagation(); updateRow(p.id, { override_linked_invoice_ids: [], override_linked_invoice_id: '', status: 'pending' as RowStatus, ...(row.override_pre_books ? withoutPreBooks(row) : {}) }); setInvoiceSearch(prev => ({ ...prev, [p.id]: '' })); setInvoicePickerOpen(prev => ({ ...prev, [p.id]: false })) }}>
                                      — Poništi izbor —
                                    </div>
                                    {openInvoices
                                      .filter(inv => {
                                        const q = (invoiceSearch[p.id] || '').toLowerCase()
                                        if (!q) return true
                                        return (inv.partner_name || '').toLowerCase().includes(q)
                                          || (inv.invoice_number || '').toLowerCase().includes(q)
                                          || matchesAmount(q, inv.amount, inv.amount_rsd, inv.remaining_rsd)
                                      })
                                      .filter(inv => !isHiddenForRow(
                                        freeForRow(
                                          { id: inv.id, remaining: inv.remaining_rsd || 0 } as OpenInvoice,
                                          claimRows, p.id),
                                        (row.override_linked_invoice_ids || []).includes(inv.id),
                                        !!showTaken[p.id]))
                                      .map(inv => {
                                        const selectedIds = row.override_linked_invoice_ids || []
                                        const isChecked = selectedIds.includes(inv.id)
                                        const remOwn = outstandingOwn(inv)
                                        const orderNum = isChecked ? selectedIds.indexOf(inv.id) + 1 : null
                                        // What other rows of this batch have left of it. The asking
                                        // row is excluded, so ticking an invoice never makes it look
                                        // unavailable to the row that just ticked it.
                                        const free = freeForRow(
                                          { id: inv.id, remaining: inv.remaining_rsd || 0 } as OpenInvoice,
                                          claimRows, p.id)
                                        const taken = free.exhausted && !isChecked
                                        const notice = claimNotice(free, claimRowLabel)
                                        return (
                                          <div key={inv.id}
                                            title={taken ? notice || undefined : undefined}
                                            style={{ padding: '7px 10px', borderRadius: '6px', border: isChecked ? '1.5px solid var(--green)' : '1px solid var(--ink-a08)', background: isChecked ? 'var(--green-a08)' : 'var(--ink-a03)', cursor: taken ? 'not-allowed' : 'pointer', opacity: taken ? 0.45 : 1, display: 'flex', gap: '8px', alignItems: 'flex-start' }}
                                            onClick={e => {
                                              e.stopPropagation()
                                              // Fully covered by another row in this batch. Ticking it
                                              // here would post nothing and leave some other invoice
                                              // open, which is the trap being closed.
                                              if (taken) return
                                              const newIds = isChecked
                                                ? selectedIds.filter(x => x !== inv.id)
                                                : [...selectedIds, inv.id]
                                              updateRow(p.id, {
                                                override_linked_invoice_ids: newIds,
                                                override_linked_invoice_id: newIds[0] || '',
                                                // A regular invoice and a pre-books one are never closed together.
                                                override_pre_books: null, override_before_pre_books: null,
                                                status: newIds.length > 0 ? 'accepted' as RowStatus : 'pending' as RowStatus
                                              })
                                            }}>
                                            <div style={{ width: '18px', height: '18px', borderRadius: '4px', border: `2px solid ${isChecked ? 'var(--green)' : 'var(--ink-line-a20)'}`, background: isChecked ? 'var(--green)' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginTop: '1px', fontSize: '10px', color: 'var(--on-accent)', fontWeight: '700' }}>
                                              {isChecked ? orderNum : ''}
                                            </div>
                                            <div style={{ flex: 1, minWidth: 0 }}>
                                              <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' as const }}>
                                                <span style={{ fontSize: '12px', fontWeight: '600', color: 'var(--text-1)' }}>{inv.partner_name || '—'}</span>
                                                {inv.invoice_number && <span style={{ fontSize: '10px', color: 'var(--text-2)', background: 'var(--ink-a06)', padding: '1px 5px', borderRadius: '4px', fontFamily: 'monospace' }}>{inv.invoice_number}</span>}
                                              </div>
                                              <div style={{ fontSize: '10px', color: 'var(--text-2)', marginTop: '1px' }}>
                                                {inv.invoice_date}{inv.due_date ? ` · Dospeće: ${inv.due_date}` : ''}
                                              </div>
                                            </div>
                                            <div style={{ textAlign: 'right' as const, flexShrink: 0 }}>
                                              <div style={{ fontSize: '11px', fontWeight: '600', color: 'var(--text-1)' }}>{fmtMoney(inv.amount || 0, inv.currency || 'RSD')}</div>
                                              <div style={{ fontSize: '10px', color: remOwn > 0.01 ? 'var(--red)' : 'var(--green)', marginTop: '1px' }}>
                                                Preostalo: {fmtMoney(remOwn, inv.currency || 'RSD')}
                                              </div>
                                            </div>
                                          </div>
                                        )
                                    })}
                                  </div>
                                  {(() => {
                                    // After the regular open invoices, in amber
                                    // and apart from them: the partner's SEF
                                    // invoices from before books start, in the
                                    // row's direction. Never in the list above
                                    // or its order.
                                    const key = preBooksListFor(row)
                                    const entry = key ? preBooksLists[key] : undefined
                                    if (!booksStart || !entry) return null
                                    const shown = filterPreBooks(entry.items, invoiceSearch[p.id] || '', row.override_partner_name)
                                    if (!entry.error && shown.length === 0) return null
                                    return (
                                      <div data-testid={`pre-books-${p.id}`} style={{ marginTop: '8px' }}>
                                        <div style={{ fontSize: '11px', color: DIALOG.amber, marginBottom: '4px' }}>{PRE_BOOKS_PICK_TEXT.groupTitle(booksStart)}</div>
                                        {entry.error && <div style={{ fontSize: '11px', color: 'var(--text-2)', marginBottom: '4px' }}>{entry.error}</div>}
                                        <div style={{ maxHeight: '180px', overflowY: 'auto' as const, display: 'flex', flexDirection: 'column' as const, gap: '3px' }}>
                                          {shown.map(c => {
                                            const selected = !!row.override_pre_books && preBooksKey(row.override_pre_books) === preBooksKey(c)
                                            return (
                                              <div key={preBooksKey(c)} data-testid="pre-books-option"
                                                style={{ padding: '7px 10px', borderRadius: '6px', border: selected ? '1.5px solid ' + DIALOG.amber : '1px solid var(--ink-a08)', background: selected ? DIALOG.amberFill : 'var(--ink-a03)', cursor: 'pointer' }}
                                                onClick={e => {
                                                  e.stopPropagation()
                                                  updateRow(p.id, {
                                                    override_pre_books: c, override_linked_invoice_ids: [], override_linked_invoice_id: '',
                                                    status: 'accepted' as RowStatus,
                                                  })
                                                  setInvoicePickerOpen(prev => ({ ...prev, [p.id]: false }))
                                                }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                                                  <div style={{ flex: 1, minWidth: 0 }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' as const }}>
                                                      <span style={{ fontSize: '12px', fontWeight: '600', color: 'var(--text-1)', fontFamily: 'monospace' }}>{c.documentNumber || 'bez broja'}</span>
                                                      <span style={{ fontSize: '10px', color: DIALOG.amber, background: DIALOG.amberFill, padding: '1px 5px', borderRadius: '4px' }}>{PRE_BOOKS_PICK_TEXT.label(booksStart)}</span>
                                                    </div>
                                                    <div style={{ fontSize: '10px', color: 'var(--text-2)', marginTop: '1px' }}>
                                                      {c.issueDate ? srDate(c.issueDate) : '—'} · {PRE_BOOKS_PICK_TEXT.source(c)}
                                                    </div>
                                                  </div>
                                                  <div style={{ fontSize: '11px', fontWeight: '600', color: 'var(--text-1)', flexShrink: 0 }}>{fmtMoney(c.amount, c.currency)}</div>
                                                </div>
                                                {c.hasProposal && (
                                                  <div style={{ fontSize: '10px', color: DIALOG.amber, marginTop: '4px' }}>{PRE_BOOKS_TEXT.proposalWarning}</div>
                                                )}
                                              </div>
                                            )
                                          })}
                                        </div>
                                      </div>
                                    )
                                  })()}
                                  {(row.override_linked_invoice_ids?.length > 0) && invoicePickerOpen[p.id] && (
                                    <button style={{ marginTop: '6px', fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 12px', border: '1px solid var(--green)', borderRadius: '6px', background: 'var(--green-a10)', color: 'var(--green)', cursor: 'pointer', width: '100%' }}
                                      onClick={e => { e.stopPropagation(); setInvoicePickerOpen(prev => ({ ...prev, [p.id]: false })) }}>
                                      ✓ Potvrdi izbor ({countOf(row.override_linked_invoice_ids.length, 'faktura', 'fakture', 'faktura')})
                                    </button>
                                  )}
                                    </>
                                  )}
                                </div>
                              </div>
                              {(row.override_linked_invoice_ids?.length > 0) && (
                                <div style={{ ...s.recognitionNote, background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue, marginTop: '8px' }}>
                                  💳 Zatvaraće redom {countOf(row.override_linked_invoice_ids.length, 'fakturu', 'fakture', 'faktura')} ·
                                  Ukupno preostalo: <strong>{fmtRSD(row.override_linked_invoice_ids.reduce((s, id) => { const inv = openInvoices.find(i => i.id === id); return s + (inv?.remaining_rsd || 0) }, 0))}</strong>
                                </div>

                              )}
                              {row.override_pre_books && booksStart && (
                                <div style={{ ...s.recognitionNote, background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber, marginTop: '8px' }}>
                                  💳 {PRE_BOOKS_PICK_TEXT.proposal(row.override_pre_books, booksStart)} <strong>{fmtMoney(row.override_pre_books.amount, row.override_pre_books.currency)}</strong>
                                  {row.override_pre_books.hasProposal && <div style={{ marginTop: '4px' }}>{PRE_BOOKS_TEXT.proposalWarning}</div>}
                                  {preBooksBooks[preBooksKey(row.override_pre_books)] === null && row.override_pre_books.currency !== (p.currency || 'RSD') && (
                                    <div style={{ marginTop: '4px' }}>{PRE_BOOKS_PICK_TEXT.fxUnavailable(row.override_pre_books)}</div>
                                  )}
                                </div>
                              )}
                                {(() => {
                                  // Indexed invoices: settled at the index
                                  // currency's rate on the statement date,
                                  // their difference booked by itself, per
                                  // invoice. Only the template is asked.
                                  const indexed = (row.override_linked_invoice_ids || [])
                                    .map(id => openInvoices.find(i => i.id === id))
                                    .filter(inv => settlesAsIndexed(inv)) as any[]
                                  if (indexed.length === 0 || row.override_pre_books) return null
                                  const script = fxScripts.find(sc => sc.id === row.override_fx_script_id)
                                    || findCurrencyDifference(fxScripts)
                                  return (
                                    <div style={s.fxBox} onClick={e => e.stopPropagation()}>
                                      {indexed.map(inv => (
                                        <div key={inv.id} style={{ ...s.fxNote, marginTop: 0 }}>
                                          Faktura {inv.invoice_number || 'bez broja'} je vezana za {inv.index_currency}: zatvara se
                                          po kursu {inv.index_currency} na dan {formatDate(p.date)}, a njena kursna razlika se
                                          knjiži automatski.
                                        </div>
                                      ))}
                                      <select style={{ ...s.editSelect, width: '100%', marginTop: '8px' }}
                                        value={script?.id || ''}
                                        onChange={e => updateRow(p.id, { override_fx_script_id: e.target.value })}>
                                        {fxScripts.length === 0 && <option value="">Nema sačuvanih šablona</option>}
                                        {fxScripts.map(sc => (
                                          <option key={sc.id} value={sc.id}>{sc.name} — {sc.pl_category}</option>
                                        ))}
                                      </select>
                                      {!script && (
                                        <div style={{ ...s.fxNote, color: DIALOG.red }}>
                                          Nema šablona za kursne razlike, pa nema klasifikacije pod
                                          kojom bi se ovo proknjižilo.
                                        </div>
                                      )}
                                    </div>
                                  )
                                })()}
                                {(() => {
                                  // An invoice indexed to another currency is
                                  // settled at a rate it was not raised at, so
                                  // it never lands exactly.
                                  const fx = fxForRow(row)
                                  if (!fx || !isBookable(fx.difference)) return null
                                  const script = fxScripts.find(sc => sc.id === row.override_fx_script_id)
                                    || findCurrencyDifference(fxScripts)
                                  return (
                                    <div style={s.fxBox} onClick={e => e.stopPropagation()}>
                                      <label style={s.fxHead}>
                                        <input type="checkbox" checked={row.override_fx_book}
                                          onChange={e => updateRow(p.id, { override_fx_book: e.target.checked })}
                                          style={{ accentColor: 'var(--green)', cursor: 'pointer' }} />
                                        <span>
                                          Proknjiži {fx.difference.kind === 'gain' ? 'pozitivnu' : 'negativnu'} kursnu razliku od{' '}
                                          <strong>{formatMoney(fx.amountOwn, fx.currency)}</strong>
                                        </span>
                                      </label>
                                      <div style={s.fxNote}>{fx.difference.note}</div>
                                      {row.override_fx_book && (
                                        <>
                                          <select style={{ ...s.editSelect, width: '100%', marginTop: '8px' }}
                                            value={script?.id || ''}
                                            onChange={e => updateRow(p.id, { override_fx_script_id: e.target.value })}>
                                            {fxScripts.length === 0 && <option value="">Nema sačuvanih šablona</option>}
                                            {fxScripts.map(sc => (
                                              <option key={sc.id} value={sc.id}>{sc.name} — {sc.pl_category}</option>
                                            ))}
                                          </select>
                                          {!script && (
                                            <div style={{ ...s.fxNote, color: DIALOG.red }}>
                                              Nema šablona za kursne razlike, pa nema klasifikacije pod
                                              kojom bi se ovo proknjižilo.
                                            </div>
                                          )}
                                        </>
                                      )}
                                    </div>
                                  )
                                })()}
                            </>
                          )}

                          {row.override_tx_type === 'direct' && row.override_tx_subtype === 'expense' && (
                            <>
                              {isRefund && (
                                <div style={{ fontSize: '11.5px', color: DIALOG.accent, margin: '2px 0 10px', lineHeight: 1.55 }}>
                                  {REFUND_LINE_NOTE}
                                </div>
                              )}
                              {/* ONE BANK LINE, SEVERAL COSTS.
                                  Above the classification, because the first
                                  question is how many expenses this is — and
                                  if it is more than one, the fields below stop
                                  being the answer and become what the cash
                                  side reads instead. */}
                              <SplitEditor
                                parent={{
                                  // A magnitude, for a refund as well: the
                                  // lines are typed positive and the minus is
                                  // put on them when the row is posted.
                                  amount: (p.debit || 0) > 0 ? (p.debit || 0) : (p.credit || 0),
                                  // The book figures are worked out at post
                                  // time from the official rate for the day.
                                  // The lines balance in the currency the bank
                                  // moved, which is the figure on screen.
                                  currency: p.currency || undefined,
                                }}
                                lines={row.override_pl_splits}
                                onChange={lines => {
                                  // The row's own classification follows the
                                  // biggest line: the ledger lists it, and a
                                  // row showing nothing under P&L Category
                                  // reads as one somebody forgot.
                                  const from = classificationFromSplit(lines)
                                  // The project moves between the row and its
                                  // lines by one rule — never on both at once.
                                  const moved = splitProjectChange(
                                    row.override_pl_splits, lines, projectIdFromInput(row.override_project_id))
                                  updateRow(p.id, {
                                    override_pl_splits: moved.lines,
                                    override_project_id: projectIdToInput(moved.parentProjectId),
                                    ...(from ? {
                                      override_pl_category_name: from.pl_category,
                                      override_pl_subcategory_name: from.pl_subcategory,
                                      override_department_name: from.department,
                                    } : {}),
                                  })
                                }}
                                companyId={company || null}
                                scripts={quickFillScripts as any}
                                classification={{ plCategories, plSubcategories, departments }}
                                client={supabase}
                                onScriptsChanged={() => { fetchScripts(supabase).then(setQuickFillScripts as any) }}
                                hint="Jedna stavka izvoda, dva ili više troškova — svaki sa svojom klasifikacijom."
                              />

                              {row.override_pl_splits.length > 0 && (
                                <div style={{ fontSize: '11.5px', color: DIALOG.amber, margin: '2px 0 10px', lineHeight: 1.55 }}>
                                  Klasifikacija ispod je preuzeta iz najveće stavke podele i zaključana
                                  je dok podela postoji. P&amp;L čita podelu; ovo je ono pod čim glavna
                                  knjiga vodi stavku. Svaka stavka podele nosi svoj projekat.
                                </div>
                              )}
                              <div style={{
                                ...(row.override_pl_splits.length > 0
                                  ? { opacity: 0.5, pointerEvents: 'none' as const, userSelect: 'none' as const }
                                  : {}),
                              }}>
                              <div style={s.editSectionTitle}>P&L klasifikacija</div>
                              {/* Quick Fill */}
                              <div style={{ display: 'flex', gap: '6px', marginBottom: '10px', alignItems: 'center' }}>
                                <div style={{ flex: 1, position: 'relative' as const }}>
                                  <div style={{ position: 'relative' as const }}>
                                    <input
                                      style={{ ...s.editInput, width: '100%', boxSizing: 'border-box' as const, border: `1px solid ${qfOpen === p.id ? 'var(--green)' : 'var(--green-a30)'}`, background: 'var(--green-a05)', color: 'var(--green)', fontSize: '12px', paddingRight: '28px' }}
                                      value={qfSearch}
                                      onChange={e => setQfSearch(e.target.value)}
                                      onFocus={() => setQfOpen(p.id)}
                                      onBlur={() => setTimeout(() => setQfOpen(null), 150)}
                                      placeholder="⚡ Brza popuna — kliknite ili pretražite…"
                                    />
                                    <span style={{ position: 'absolute' as const, right: '8px', top: '50%', transform: 'translateY(-50%)', fontSize: '10px', color: 'var(--green)', pointerEvents: 'none' as const }}>
                                      {qfOpen === p.id ? '▲' : '▼'}
                                    </span>
                                  </div>
                                  {qfOpen === p.id && (
                                    <div style={{ position: 'absolute' as const, top: '100%', left: 0, right: 0, background: 'var(--surface-2)', border: '1px solid var(--green-a30)', borderRadius: '8px', zIndex: 400, maxHeight: '220px', overflowY: 'auto' as const, marginTop: '2px', boxShadow: '0 8px 24px var(--shade-a50)' }}>
                                      {(() => {
                                        const filtered = quickFillScripts.filter(sc =>
                                          !qfSearch ||
                                          sc.name.toLowerCase().includes(qfSearch.toLowerCase()) ||
                                          sc.pl_category.toLowerCase().includes(qfSearch.toLowerCase()) ||
                                          sc.department.toLowerCase().includes(qfSearch.toLowerCase())
                                        )
                                        return filtered.length === 0
                                          ? <div style={{ padding: '10px 12px', fontSize: '12px', color: 'var(--text-2)' }}>Nema rezultata za „{qfSearch}“</div>
                                          : filtered.map(sc => (
                                              <div key={sc.id}
                                                style={{ padding: '9px 12px', cursor: 'pointer', borderBottom: '1px solid var(--ink-a05)', display: 'flex', flexDirection: 'column' as const, gap: '2px' }}
                                                onMouseDown={e => {
                                                  e.preventDefault()
                                                  const matchCat = plCategories.find(c => c.name === sc.pl_category)
                                                  const matchDept = departments.find(d => d.name === sc.department)
                                                  const matchSub = plSubcategories.find(sub => sub.name === sc.pl_subcategory && sub.category_id === matchCat?.id)
                                                  updateRow(p.id, {
                                                    override_pl_category_id: matchCat?.id || '',
                                                    override_pl_category_name: matchCat?.name || sc.pl_category,
                                                    override_pl_subcategory_id: matchSub?.id || '',
                                                    override_pl_subcategory_name: matchSub?.name || sc.pl_subcategory,
                                                    override_department_id: matchDept?.id || '',
                                                    override_department_name: matchDept?.name || sc.department,
                                                    override_cf_type: sc.cf_type,
                                                    status: 'accepted' as RowStatus,
                                                  })
                                                  setQfSearch(''); setQfOpen(null)
                                                }}>
                                                <span style={{ fontSize: '12px', fontWeight: '500', color: 'var(--green)' }}>{sc.icon} {sc.name}</span>
                                                <span style={{ fontSize: '10px', color: 'var(--text-2)' }}>{sc.pl_category}{sc.department ? ` · ${sc.department}` : ''}</span>
                                              </div>
                                            ))
                                      })()}
                                    </div>
                                  )}
                                </div>
                                <button
                                  style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 10px', border: '1px solid var(--green-a30)', borderRadius: '6px', background: 'var(--green-a08)', color: 'var(--green)', cursor: 'pointer', whiteSpace: 'nowrap' as const }}
                                  onClick={e => { e.stopPropagation(); setQfEditing({ ...EMPTY_SCRIPT, id: `script_${Date.now()}` }); setQfDialogOpen(true) }}>
                                  + Novi
                                </button>
                                <button
                                  style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 10px', border: '1px solid var(--ink-a10)', borderRadius: '6px', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer', whiteSpace: 'nowrap' as const }}
                                  onClick={e => { e.stopPropagation(); setQfEditing(null); setQfDialogOpen(true) }}>
                                  ✎ Izmeni
                                </button>
                              </div>
                              <div style={s.editGrid2}>
                                <div style={s.editField}>
                                  <label style={s.editLbl}>P&L kategorija</label>
                                  <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                                  <SearchableSelect value={row.override_pl_category_id}
                                    onChange={v => { const c = plCategories.find(x => x.id === v); updateRow(p.id, { override_pl_category_id: v, override_pl_category_name: c?.name || '', override_pl_subcategory_id: '', override_pl_subcategory_name: '' }) }}
                                    options={plCategories.map(c => ({ value: c.id, label: c.name }))}
                                    allLabel="Izaberite kategoriju…" searchPlaceholder="Pretraga kategorija…"
                                    style={pickerChrome} />
                                  <InlineCategoryAdd table="pl_categories"
                                    currentCount={plCategories.length}
                                    onAdded={item => { setPlCategories(prev => [...prev, { ...item, type: 'expense', sort_order: prev.length + 1 }]); updateRow(p.id, { override_pl_category_id: item.id, override_pl_category_name: item.name, override_pl_subcategory_id: '', override_pl_subcategory_name: '' }) }} />
                                  </div>
                                </div>
                                <div style={s.editField}>
                                  <label style={s.editLbl}>Potkategorija</label>
                                  <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                                  <SearchableSelect value={row.override_pl_subcategory_id}
                                    onChange={v => { const sub = plSubcategories.find(x => x.id === v); updateRow(p.id, { override_pl_subcategory_id: v, override_pl_subcategory_name: sub?.name || '' }) }}
                                    options={plSubs.map(sub => ({ value: sub.id, label: sub.name }))}
                                    allLabel="Izaberite potkategoriju…" searchPlaceholder="Pretraga potkategorija…"
                                    disabled={!row.override_pl_category_id || plSubs.length === 0}
                                    style={pickerChrome} />
                                  <InlineCategoryAdd table="pl_subcategories" parentId={row.override_pl_category_id} parentField="category_id"
                                    currentCount={plSubs.length} disabled={!row.override_pl_category_id}
                                    onAdded={item => { setPlSubcategories(prev => [...prev, { ...item, category_id: row.override_pl_category_id, sort_order: prev.length + 1 }]); updateRow(p.id, { override_pl_subcategory_id: item.id, override_pl_subcategory_name: item.name }) }} />
                                  </div>
                                </div>
                              </div>
                              <div style={s.editSectionTitle}>Sektor</div>
                              <div style={s.editGrid2}>
                                <div style={s.editField}>
                                  <label style={s.editLbl}>Sektor</label>
                                  <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                                  <SearchableSelect value={row.override_department_id}
                                    onChange={v => { const d = departments.find(x => x.id === v); updateRow(p.id, { override_department_id: v, override_department_name: d?.name || '' }) }}
                                    options={departments.map(d => ({ value: d.id, label: d.name }))}
                                    allLabel="Izaberite sektor…" searchPlaceholder="Pretraga sektora…"
                                    style={pickerChrome} />
                                  <InlineCategoryAdd table="departments"
                                    currentCount={departments.length}
                                    onAdded={item => { setDepartments(prev => [...prev, { ...item, sort_order: prev.length + 1 }]); updateRow(p.id, { override_department_id: item.id, override_department_name: item.name }) }} />
                                  </div>
                                </div>
                              </div>
                              <div style={s.editSectionTitle}>Klasifikacija novčanog toka</div>
                              {/* A refund is one-time by rule (D2): nothing to choose. */}
                              {isRefund ? (
                                <div style={{ fontSize: '11.5px', color: DIALOG.dim, marginTop: '6px', lineHeight: 1.55 }}>
                                  {REFUND_ONE_TIME_NOTE}
                                </div>
                              ) : (<>
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5,1fr)', gap: '6px', marginTop: '6px' }}>
                                {[{ id: 'recurring', label: '🔁 Ponavljajući' }, { id: 'one_time', label: '1️⃣ Jednokratni' }, { id: 'accrual', label: '📅 Razgraničenje' }, { id: 'capex', label: '🏗 Kap. izdatak' }, { id: 'reimbursable', label: '↩️ Refund.' }].map(a => (
                                  <div key={a.id} style={{ ...s.allocBtn, padding: '6px 4px', ...(row.override_cf_type === a.id ? { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill } : {}) }}
                                    onClick={() => updateRow(p.id, { override_cf_type: row.override_cf_type === a.id ? '' : a.id })}>
                                    <div style={{ fontSize: '10px', fontWeight: '600', color: row.override_cf_type === a.id ? DIALOG.accent : DIALOG.text }}>{a.label}</div>
                                  </div>
                                ))}
                              </div>
                              {row.override_cf_type === 'recurring' && (
                                <div style={{ marginTop: '10px', background: 'var(--ink-a03)', borderRadius: '10px', padding: '12px', border: '1px solid var(--ink-a08)' }}>
                                  <div style={{ display: 'flex', gap: '6px', marginBottom: '10px' }}>
                                    {[{ id: 'monthly', label: '📆 Mesečno' }, { id: 'quarterly', label: '📊 Kvartalno' }, { id: 'yearly', label: '📅 Godišnje' }].map(f => (
                                      <div key={f.id}
                                        style={{ flex: 1, padding: '7px', border: row.override_cf_frequency === f.id ? '2px solid var(--green)' : '1px solid var(--ink-a10)', borderRadius: '8px', background: row.override_cf_frequency === f.id ? 'var(--green-a10)' : 'transparent', cursor: 'pointer', textAlign: 'center' as const, fontSize: '11px', fontWeight: row.override_cf_frequency === f.id ? '600' : '400', color: row.override_cf_frequency === f.id ? 'var(--green)' : 'var(--text-2)' }}
                                        onClick={() => updateRow(p.id, { override_cf_frequency: f.id })}>
                                        {f.label}
                                      </div>
                                    ))}
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '4px' }}>
                                    <label style={s.editLbl}>Procena za sledeći mesec ({p.currency || '—'})</label>
                                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                                      <input
                                        type="number"
                                        style={{ ...s.editInput, flex: 1 }}
                                        value={row.override_cf_next_month_est}
                                        onChange={e => updateRow(p.id, { override_cf_next_month_est: e.target.value })}
                                        placeholder={`Automatski: ${fmtNum(p.debit || p.credit || 0)}`}
                                      />
                                      {!row.override_cf_next_month_est && (
                                        <button
                                          style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 10px', border: '1px solid var(--green-a30)', borderRadius: '6px', background: 'transparent', color: 'var(--green)', cursor: 'pointer', whiteSpace: 'nowrap' as const }}
                                          onClick={() => updateRow(p.id, { override_cf_next_month_est: String(p.debit || p.credit || '') })}>
                                          Preuzmi ovaj iznos
                                        </button>
                                      )}
                                    </div>
                                    {(p.debit || p.credit) && (
                                      <div style={{ fontSize: '10px', color: 'var(--text-2)', marginTop: '2px' }}>
                                        Automatski: {row.override_cf_frequency === 'quarterly'
                                          ? fmtNum((p.debit || p.credit || 0) / 3)
                                          : row.override_cf_frequency === 'yearly'
                                          ? fmtNum((p.debit || p.credit || 0) / 12)
                                          : fmtNum(p.debit || p.credit || 0)} {p.currency}/mes.
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )}
                              </>)}
                              </div>
                            </>
                          )}

                          {row.override_tx_type === 'direct' && row.override_tx_subtype === 'revenue' && (
                            <div style={{ marginTop: '8px' }}>
                              {/* No old project-advance flag on a new receipt: a customer's advance goes through a proforma. */}
                              {effectiveAdvance(row.override_tx_type, row.override_tx_subtype, row.override_is_advance) && !projectIdFromInput(row.override_project_id) && (
                                <div style={{ fontSize: '11px', color: DIALOG.red, marginBottom: '8px' }}>
                                  Avans mora biti na projektu — izaberite projekat ispod.
                                </div>
                              )}
                              {(() => {
                                const hint = doubleCountHint(
                                  { type: row.override_tx_type, subtype: row.override_tx_subtype, isAdvance: row.override_is_advance },
                                  row.override_partner_id || null, openInvoices)
                                return hint ? (
                                  <div style={{ fontSize: '11px', color: DIALOG.amber, background: DIALOG.amberFill, borderRadius: '6px', padding: '6px 8px', marginBottom: '8px', lineHeight: 1.5 }}>
                                    {hint}{' '}
                                    <span style={{ textDecoration: 'underline', cursor: 'pointer', fontWeight: 600 }}
                                      onClick={() => updateRow(p.id, { override_tx_type: 'invoice_payment', override_is_advance: false })}>Prebaci na plaćanje fakture</span>
                                  </div>
                                ) : null
                              })()}
                              <div style={s.editField}>
                                <label style={s.editLbl}>Vrsta prihoda</label>
                                <select style={s.editSelect} value={row.override_revenue_stream} onChange={e => updateRow(p.id, {
                                  override_revenue_stream: e.target.value,
                                  // A drawdown is only asked on the loan stream,
                                  // so the answer does not survive the stream
                                  // being changed (as in the bank statement).
                                  override_drawdown_credit_id: e.target.value === REVENUE_STREAM.loans ? row.override_drawdown_credit_id : '',
                                })}>
                                  <option value="">Izaberite vrstu prihoda…</option>
                                  {REVENUE_STREAMS.map(r => <option key={r}>{r}</option>)}
                                </select>
                              </div>
                            </div>
                          )}

                          {/* ── Is this inflow a drawdown, and on which line? ──
                            *
                            * Asked where the money arrives, because that is
                            * where it is known. Choosing a line books the row
                            * as the bank statement books a drawdown — Direct,
                            * Revenue, the loan stream — and the draw is
                            * recorded beside it when the import is posted.
                            * Only revolving lines: an annuity is drawn once,
                            * by its schedule, and has no movements.
                            */}
                          {row.override_tx_type !== 'passthrough' && row.override_tx_subtype === 'revenue' && (p.credit || 0) > 0 && (
                            <div style={{ marginTop: '8px' }}>
                              <div style={s.editSectionTitle}>Povlačenje sa revolving linije</div>
                              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                                <select style={{ ...s.editSelect, flex: 1 }} value={drawdownOf(row)}
                                  onChange={e => updateRow(p.id, e.target.value
                                    ? { override_tx_type: 'direct', override_revenue_stream: REVENUE_STREAM.loans, override_drawdown_credit_id: e.target.value }
                                    : { override_drawdown_credit_id: '' })}>
                                  <option value="">Nije povlačenje</option>
                                  {revolvingCredits.map((c: any) => (
                                    <option key={c.id} value={c.id}>{revolvingLineLabel(c, lineMovements[c.id] || [], formatDate(p.date))}</option>
                                  ))}
                                </select>
                                <button
                                  style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '6px 10px', border: '1px solid var(--green-a30)', borderRadius: '6px', background: 'transparent', color: 'var(--green)', cursor: 'pointer', whiteSpace: 'nowrap' as const }}
                                  onClick={() => setNewLineFor({
                                    rowId: p.id, date: formatDate(p.date),
                                    bank: row.override_partner_name || p.partner_name || '', currency: p.currency,
                                  })}>
                                  + Nova revolving linija
                                </button>
                              </div>
                              <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '6px' }}>
                                {drawdownOf(row)
                                  ? 'Prihod se knjiži tačno kao i do sada; povlačenje se upisuje pored njega i povećava dug linije.'
                                  : 'Izaberite liniju samo ako je novac povučen sa revolving linije.'}
                              </div>
                            </div>
                          )}

                          {/* Project — one per line; a split line's are on its parts. */}
                          {row.override_tx_type === 'direct' && row.override_pl_splits.length === 0 && (
                            <div style={{ marginTop: '8px' }}>
                              <div style={s.editField}>
                                <label style={s.editLbl}>Projekat</label>
                                <ProjectSelect
                                  value={projectIdFromInput(row.override_project_id)}
                                  onChange={id => updateRow(p.id, { override_project_id: projectIdToInput(id) })}
                                  companyId={company || null}
                                  style={pickerChrome} />
                              </div>
                            </div>
                          )}

                          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px', gap: '6px' }}>
                            <button style={s.btnSmallRed} onClick={() => rejectRow(p.id)}>✕ Odbij</button>
                            <button style={s.btnSmallGreen} onClick={() => { acceptRow(p.id); toggleExpand(p.id) }}>✓ Prihvati i zatvori</button>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>

        <div style={s.footer}>
          {step === 'upload' && (
            <>
              <span style={{ fontSize: '12px', color: DIALOG.dim }}>{rows.length > 0 ? `Spremno stavki: ${rows.length}` : 'Otpremite fajl da biste počeli'}</span>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button style={s.btnGhost} onClick={onClose}>Otkaži</button>
                <button style={{ ...s.btnGhost, opacity: (!company || !bank || rows.length === 0 || analyzing || !keysReady) ? 0.5 : 1 }}
                  onClick={() => { if (company && bank && rows.length > 0 && keysReady) { setRows(prev => prev.map(r => r.already_imported ? r : ({ ...r, status: 'pending' as RowStatus }))); setStep('review') } }}
                  disabled={!company || !bank || rows.length === 0 || analyzing || !keysReady}>
                  📋 Pregledaj ručno
                </button>
                <button style={{ ...s.btnPrimary, opacity: (!company || !bank || rows.length === 0 || analyzing || !keysReady) ? 0.5 : 1 }}
                  onClick={recognize} disabled={!company || !bank || rows.length === 0 || analyzing || !keysReady}>
                  {analyzing ? `🔎 Prepoznavanje… ${progress}%` : '🔎 Prepoznaj i pregledaj'}
                </button>
              </div>
            </>
          )}
          {step === 'review' && (
            <>
              <span style={{ fontSize: '12px', color: DIALOG.dim }}>
                {`Biće proknjiženo stavki: ${accepted}${target.account ? STATEMENT_ACCOUNT_TEXT.footer(formatAccount(target.account.account_number), lineRowCount) : ''}`}
              </span>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button style={s.btnGhost} onClick={() => setStep('upload')}>← Nazad</button>
                {/* A statement of only rejected rows still writes its lines
                    when the account is known (Review Focus 4). */}
                <button style={{ ...s.btnPrimary, opacity: canPost ? 1 : 0.5 }} onClick={postAccepted} disabled={!canPost}>
                  Proknjiži ({accepted})
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Quick Fill Script Manager Dialog */}
      {qfDialogOpen && (
        <div style={{ position: 'fixed', inset: 0, background: DIALOG.overlay, backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}
          onClick={() => setQfDialogOpen(false)}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--ink-a10)', borderRadius: '14px', width: '680px', maxWidth: '95vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column' as const, overflow: 'hidden' }}
            onClick={e => e.stopPropagation()}>
            {/* Header */}
            <div style={{ background: 'var(--page-bg)', padding: '14px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--ink-a07)' }}>
              <div style={{ color: 'var(--text-1)', fontSize: '14px', fontWeight: '500' }}>
                {qfEditing && qfEditing.name === '' ? '➕ Novi šablon' : qfEditing ? `✎ Izmena: ${qfEditing.name}` : '⚡ Šabloni za brzu popunu'}
              </div>
              <button style={{ background: 'none', border: 'none', color: 'var(--ink-a40)', fontSize: '20px', cursor: 'pointer' }} onClick={() => { setQfDialogOpen(false); setQfEditing(null) }}>×</button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto' as const, padding: '16px 20px' }}>
              {qfEditing ? (
                /* Edit / New form */
                <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '12px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '60px 1fr', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '10px', color: 'var(--ink-a35)', marginBottom: '4px', textTransform: 'uppercase' as const }}>Ikona</div>
                      <input style={{ ...s.editInput, textAlign: 'center' as const, fontSize: '20px' }} value={qfEditing.icon} onChange={e => setQfEditing({ ...qfEditing, icon: e.target.value })} />
                    </div>
                    <div>
                      <div style={{ fontSize: '10px', color: 'var(--ink-a35)', marginBottom: '4px', textTransform: 'uppercase' as const }}>Naziv šablona *</div>
                      <input style={s.editInput} value={qfEditing.name} onChange={e => setQfEditing({ ...qfEditing, name: e.target.value })} placeholder="npr. Bankarska provizija — domaća" />
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '10px', color: 'var(--ink-a35)', marginBottom: '4px', textTransform: 'uppercase' as const }}>Izaberite ikonicu</div>
                    <IconPicker value={qfEditing.icon || '⚡'} onChange={icon => setQfEditing({ ...qfEditing, icon })} />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '10px', color: 'var(--ink-a35)', marginBottom: '4px', textTransform: 'uppercase' as const }}>P&L kategorija</div>
                      <select style={s.editSelect} value={qfEditing.pl_category} onChange={e => setQfEditing({ ...qfEditing, pl_category: e.target.value, pl_subcategory: '' })}>
                        <option value="">Izaberite…</option>
                        {plCategories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <div style={{ fontSize: '10px', color: 'var(--ink-a35)', marginBottom: '4px', textTransform: 'uppercase' as const }}>Potkategorija</div>
                      <select style={s.editSelect} value={qfEditing.pl_subcategory} onChange={e => setQfEditing({ ...qfEditing, pl_subcategory: e.target.value })}>
                        <option value="">Izaberite…</option>
                        {plSubcategories.filter(sub => { const cat = plCategories.find(c => c.name === qfEditing.pl_category); return cat && sub.category_id === cat.id }).map(sub => <option key={sub.id} value={sub.name}>{sub.name}</option>)}
                      </select>
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '10px', color: 'var(--ink-a35)', marginBottom: '4px', textTransform: 'uppercase' as const }}>Sektor</div>
                      <select style={s.editSelect} value={qfEditing.department} onChange={e => setQfEditing({ ...qfEditing, department: e.target.value })}>
                        <option value="">Izaberite…</option>
                        {departments.map(d => <option key={d.id} value={d.name}>{d.name}</option>)}
                      </select>
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '10px', color: 'var(--ink-a35)', marginBottom: '4px', textTransform: 'uppercase' as const }}>Tip novčanog toka</div>
                      <select style={s.editSelect} value={qfEditing.cf_type} onChange={e => setQfEditing({ ...qfEditing, cf_type: e.target.value })}>
                        <option value="recurring">Ponavljajući</option>
                        <option value="one_time">Jednokratni</option>
                        <option value="accrual">Razgraničenje</option>
                        <option value="capex">Kapitalni izdatak</option>
                        <option value="">— Bez —</option>
                      </select>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', paddingTop: '8px', borderTop: '1px solid var(--ink-a07)' }}>
                    <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 16px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer' }}
                      onClick={() => setQfEditing(null)}>← Nazad</button>
                    <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 16px', border: 'none', borderRadius: '8px', background: 'var(--green)', color: 'var(--on-accent)', cursor: 'pointer', fontWeight: '600', opacity: !qfEditing.name.trim() ? 0.5 : 1 }}
                      disabled={!qfEditing.name.trim()}
                      onClick={async () => {
                        const exists = quickFillScripts.some(sc => sc.id === qfEditing.id)
                        if (await persistScript(exists ? qfEditing : { ...qfEditing, id: undefined as any })) {
                          setQfEditing(null)
                        }
                      }}>
                      ✓ Sačuvaj šablon
                    </button>
                  </div>
                </div>
              ) : (
                /* Script list */
                <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '6px' }}>
                  {quickFillScripts.map(sc => (
                    <div key={sc.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', background: 'var(--ink-a03)', border: '1px solid var(--ink-a07)', borderRadius: '8px' }}>
                      <span style={{ fontSize: '18px', width: '28px', textAlign: 'center' as const }}>{sc.icon}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: '13px', fontWeight: '500', color: 'var(--text-1)' }}>{sc.name}</div>
                        <div style={{ fontSize: '10px', color: 'var(--text-2)', marginTop: '2px' }}>
                          {sc.pl_category}{sc.pl_subcategory ? ` › ${sc.pl_subcategory}` : ''} · {sc.department}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 10px', border: '1px solid var(--ink-a10)', borderRadius: '6px', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer' }}
                          onClick={() => setQfEditing(sc)}>✎ Izmeni</button>
                        <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 10px', border: '1px solid var(--red-a30)', borderRadius: '6px', background: 'transparent', color: 'var(--red)', cursor: 'pointer' }}
                          onClick={() => { if (window.confirm(`Obrisati „${sc.name}“?\n\nŠablon je zajednički, pa se briše za sve. Stavke koje su već razvrstane njime zadržavaju klasifikaciju.`)) removeScriptById(sc.id) }}>✕</button>
                      </div>
                    </div>
                  ))}
                  <button style={{ marginTop: '8px', fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '8px', border: '1px dashed var(--green-a30)', borderRadius: '8px', background: 'transparent', color: 'var(--green)', cursor: 'pointer', width: '100%' }}
                    onClick={() => setQfEditing({ ...EMPTY_SCRIPT, id: `script_${Date.now()}` })}>
                    + Dodaj šablon
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* A revolving line opened from a row: no opening draw is written — the
        * row's own posting records it, so it is never written twice. */}
      {newLineFor && (
        <CreditDialog
          fromStatement={{ date: newLineFor.date, bank: newLineFor.bank, currency: newLineFor.currency }}
          onClose={() => setNewLineFor(null)}
          onSaved={created => { void lineOpened(newLineFor, created) }}
        />
      )}

      {partnerDialogRow && (
        <PartnerDialog
          initialName={partnerDialogRow.initialName}
          initialAccountNumber={partnerDialogRow.initialAccount}
          lookupByAccount
          onClose={() => setPartnerDialogRow(null)}
          onSaved={(newPartner) => {
            setPartners(prev => [...prev, newPartner])
            supabase.from('partner_accounts').select('id,partner_id,account_number,bank_name,is_primary,is_dedicated')
              .eq('partner_id', newPartner.id)
              .then(({ data }) => { if (data) setPartnerAccounts(prev => [...prev, ...data]) })
            const rowId = partnerDialogRow.rowId
            updateRow(rowId, { override_partner_name: newPartner.name, override_partner_id: newPartner.id })
            setReviewPartnerSearch(prev => ({ ...prev, [rowId]: newPartner.name }))
            setPartnerDialogRow(null)
          }}
        />
      )}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  overlay: { position: 'fixed', inset: 0, colorScheme: 'var(--color-scheme)', background: DIALOG.overlay, backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: DIALOG.z },
  dialog: { background: 'var(--surface)', borderRadius: '16px', width: '920px', maxWidth: '96vw', maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  header: { background: 'var(--page-bg)', padding: '1rem 1.5rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between' },
  headerTitle: { color: DIALOG.text, fontSize: '15px', fontWeight: '500', marginBottom: '3px' },
  headerSub: { color: 'var(--ink-a45)', fontSize: '12px' },
  closeBtn: { background: 'none', border: 'none', color: 'var(--ink-a50)', fontSize: '22px', cursor: 'pointer', padding: '0 4px', lineHeight: 1 },
  body: { padding: '1.5rem', overflowY: 'auto', flex: 1, background: 'var(--surface)' },
  footer: { padding: '1rem 1.5rem', borderTop: '1px solid var(--ink-a07)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--page-bg)' },
  section: { marginBottom: '1.5rem' },
  sectionTitle: { fontSize: '10px', fontWeight: '600', color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.1em', marginBottom: '10px', paddingBottom: '6px', borderBottom: '1px solid var(--ink-a06)' },
  row2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' },
  field: { display: 'flex', flexDirection: 'column' as const, gap: '4px' },
  lbl: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.07em' },
  req: { color: DIALOG.red },
  select: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none' },
  dropZone: { border: '2px dashed var(--ink-a12)', borderRadius: '12px', padding: '2.5rem', textAlign: 'center' as const, cursor: 'pointer', background: 'var(--ink-a02)' },
  infoBox: { background: 'var(--green-a08)', border: '1px solid var(--green-a25)', borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: 'var(--green)', marginBottom: '12px' },
  errorMsg: { fontSize: '12px', color: DIALOG.red, marginTop: '8px' },
  previewList: { border: '1px solid var(--ink-a07)', borderRadius: '10px', overflow: 'hidden' },
  previewRow: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 14px', borderBottom: '1px solid var(--ink-a05)', background: 'var(--surface-2)' },
  analyzingBox: { background: DIALOG.accentFill, border: '0.5px solid ' + DIALOG.accent, borderRadius: '10px', padding: '16px', textAlign: 'center' as const },
  progressBar: { width: '100%', height: '6px', background: DIALOG.border, borderRadius: '3px', overflow: 'hidden' },
  progressFill: { height: '100%', background: DIALOG.accent, borderRadius: '3px' },
  reviewSummary: { display: 'flex', alignItems: 'center', gap: '24px', padding: '12px 16px', background: 'var(--surface-2)', borderRadius: '10px', marginBottom: '12px', border: '1px solid var(--ink-a07)' },
  reviewStat: { display: 'flex', flexDirection: 'column' as const, alignItems: 'center', gap: '2px' },
  reviewList: { display: 'flex', flexDirection: 'column' as const, gap: '6px' },
  reviewRow: { border: '1px solid var(--ink-a08)', borderRadius: '10px', background: 'var(--surface)', overflow: 'visible' },
  reviewRowAccepted: { border: '1.5px solid var(--green)', background: 'var(--green-a06)' },
  reviewRowRejected: { opacity: 0.45 },
  reviewRowPassthrough: { border: '1px solid var(--amber-a40)', background: 'var(--amber-a05)' },
  reviewRowMain: { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 14px', cursor: 'pointer', background: 'var(--surface-2)', borderRadius: '10px 10px 0 0' },
  editPanel: { padding: '14px 16px', borderTop: '1px solid var(--ink-a07)', background: 'var(--surface)' },
  recognitionNote: { fontSize: '11px', color: 'var(--green)', background: 'var(--green-a08)', border: '1px solid var(--green-a20)', borderRadius: '6px', padding: '6px 10px', marginBottom: '12px' },
  editSectionTitle: { fontSize: '10px', fontWeight: '600', color: 'var(--text-2)', textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginTop: '14px', marginBottom: '8px', paddingBottom: '4px', borderBottom: '1px solid var(--ink-a06)' },
  editGrid2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' },
  editField: { display: 'flex', flexDirection: 'column' as const, gap: '4px' },
  editLbl: { fontSize: '10px', fontWeight: '500', color: 'var(--ink-a35)', textTransform: 'uppercase' as const, letterSpacing: '0.07em' },
  editInput: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '7px 10px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none' },
  editSelect: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '7px 10px', border: '1px solid var(--ink-a10)', borderRadius: '8px', background: 'var(--surface-2)', color: 'var(--text-1)', outline: 'none' },
  fxBox: {
    marginTop: '8px', padding: '9px 12px', borderRadius: '8px',
    border: '1px solid var(--ink-a10)', background: 'var(--ink-a03)',
  },
  fxHead: {
    display: 'flex', alignItems: 'flex-start', gap: '8px',
    fontSize: '12px', color: 'var(--text-1)', lineHeight: 1.5, cursor: 'pointer',
  },
  fxNote: { fontSize: '10.5px', color: 'var(--text-2)', lineHeight: 1.5, marginTop: '6px' },
  allocGrid: { display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: '8px', marginTop: '6px' },
  allocBtn: { border: '1px solid var(--ink-a08)', borderRadius: '8px', padding: '8px 6px', background: 'var(--ink-a03)', cursor: 'pointer', textAlign: 'center' as const },
  allocBtnActive: { border: '2px solid var(--green)', background: 'var(--green-a10)' },
  actionBtn: { width: '28px', height: '28px', borderRadius: '6px', border: '1px solid var(--ink-a08)', background: 'var(--ink-a04)', cursor: 'pointer', fontSize: '12px', color: 'var(--text-2)', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  actionBtnAccepted: { background: 'var(--green-a15)', border: '1.5px solid var(--green)', color: 'var(--green)' },
  actionBtnRejected: { background: 'var(--red-a12)', border: '1.5px solid var(--red)', color: 'var(--red)' },
  btnSmallGreen: { fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 12px', border: '0.5px solid ' + DIALOG.accent, borderRadius: '6px', background: 'transparent', color: DIALOG.accent, cursor: 'pointer' },
  btnSmallRed: { fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 12px', border: '0.5px solid ' + DIALOG.red, borderRadius: '6px', background: 'transparent', color: DIALOG.red, cursor: 'pointer' },
  btnGhost: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 16px', borderRadius: '8px', border: '1px solid var(--ink-a12)', background: 'transparent', color: 'var(--text-2)', cursor: 'pointer' },
  btnPrimary: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 18px', borderRadius: '8px', border: 'none', background: 'var(--green)', color: 'var(--on-accent)', cursor: 'pointer', fontWeight: '600' },
}

// `SearchableSelect` paints its border with longhands so it can recolour just
// the edge when the list opens, and React warns about mixing those with the
// `border` shorthand on one element. So the shorthand is dropped here and the
// control keeps its own border, which is the same weight and colour.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { border: _pickerBorder, ...pickerChrome } = s.editSelect
