import { advancePaymentProblem, advanceProformaSide, advancesPayableBy, proformaFromPayment, type PaymentSide } from '../services/advances'
import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { supabase } from '../supabase'
import { PAYABLE_TYPES } from '../services/documentType'
import { matchesAmount } from '../services/amountSearch'
import { brand } from '../config/brand'
import { useCompanies } from '../contexts/CompaniesContext'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import InlineCategoryAdd from './InlineCategoryAdd'

import { importRowHash } from '../utils/importHash'
import { fetchAllPages } from '../utils/fetchAllPages'
import {
  gatherDeletion, deletionWarning, deletionSummary, deleteStatementBatch, movedLinesAfterTakeBack,
} from '../services/statementDelete'
import { softDeleteRow } from '../services/writeOrder'
import CreditInstallmentSelector from './CreditInstallmentSelector'
import { DIALOG, chrome } from './dialogTheme'
import IconPicker from './IconPicker'
import SearchableSelect from './SearchableSelect'
import PartnerDialog from './PartnerDialog'
import { REVENUE_STREAM, REVENUE_STREAMS } from '../services/revenueStreams'
import {
  claimNotice, freeForRow, isHiddenForRow, type ClaimRow, type OpenInvoice,
} from '../services/invoiceClaims'
import { differenceFor, entryNote, isBookable } from '../services/currencyDifference'
import {
  ADVANCE_BADGE_STYLE, ADVANCE_LABEL, doubleCountHint, effectiveAdvance, receiptShape, showsLegacyAdvance, whyAdvanceNotSavable,
} from '../services/advanceReceipt'
import {
  describeMismatches, mismatches, type Expectation, type Settlement,
} from '../services/settlementCheck'
import { formatMoney, toOwn, toRsd } from '../services/allocationDisplay'
import { invoiceRates, linkAmountsFromOwn } from '../services/invoiceLinks'
import { outstandingOwn, settlementFor, owedAmount } from '../services/settleInvoice'
import {
  settlesAsIndexed, paymentDateRates, settleIndexedPart, remainingIndexOf, postIndexedPart,
  rateRefusal, templateRefusal, type PaymentRates, type IndexedPart,
} from '../services/indexedPayment'
import {
  fetchScripts, saveScript, removeScript, orderedForDifference, findCurrencyDifference,
} from '../services/quickFillStore'
import { creditLegsFrom, type CreditLegs } from '../services/creditClassification'
import { postCreditPayment } from '../services/creditPosting'
import { CREDIT_ROLES } from '../services/systemCategories'
import { useSystemCategories } from '../contexts/SystemCategoriesContext'
import SystemCategoryNotice from './SystemCategoryNotice'
import { checkCreditCurrency, payableInCreditCurrency } from '../services/creditPayment'
import { recordCreditMovement, sayWhatTheScheduleDid, sayWhatTheScheduleWrote } from '../services/recordCreditMovement'
import {
  refuseMovement, refuseUnopenedLine, identicalMovements, revolvingLineLabel, type CreditMovement,
} from '../services/creditMovements'
import { closeCreditIfSettled } from '../services/closeCreditIfSettled'
import { fmtDate } from './RevolvingCredits'
import {
  storedRowSeed, allowedTypes, statementSpan, statementLabel, statementLines,
  editedStatementName, editedStatementNote, savedStatementNotice, monthsTouchedBySave,
  invoiceStatus, rowAmount, rowLine, lineCorrection, type RowSeed, type RowSource,
} from '../services/statementEdit'
import TransactionDialog, { type SavedRow } from './TransactionDialog'
import { readRowForEdit } from '../services/editRow'
import type { CreditPaymentRead } from '../services/creditPaymentRemoval'
import { loadCompanyAccounts, type CompanyAccount } from '../services/companyAccounts'
import {
  accountsOfBank, chooseStatementAccount, preselectAccount, rowCurrencyProblem, STATEMENT_ACCOUNT_TEXT,
  type StatementTarget,
} from '../services/statementAccount'
import { existingImportHashes, recordStatement, signedBankAmount } from '../services/statementLines'
import {
  notRecorded, PARTIAL_RECORDED, partialNote, partialNotRecorded, withoutStop, withStop, writtenOnAccount,
} from '../services/statementPostText'
import { formatAccount } from '../services/bankCodes'
import {
  isRefundLine, bookedSign, booked, bookedAmounts, refundSplitLines,
  REFUND_TAG, REFUND_LINE_NOTE, REFUND_ONE_TIME_NOTE, REFUND_CASH_FLOW,
} from '../services/refund'
import { fetchAllPartners } from '../services/allPartners'
import SplitEditor from './SplitEditor'
import ProjectSelect from './ProjectSelect'
import { projectIdFromInput, projectIdToInput } from '../services/projects'
import {
  whySplitNotSavable, classificationFromSplit, splitProjectChange, type SplitLine,
} from '../services/expenseSplit'
import { saveSplits } from '../services/saveSplits'
import { accountSuffix } from '../services/partnerAccountChoice'
import {
  DOCUMENT_CURRENCIES, bookAmounts, getBookRates, partBookAmounts, partFromRsd,
  type BookAmounts, type BookRates,
} from '../services/bookAmounts'
import { fmtMoney, fmtNum } from '../utils/formatters'
import { loadBooksStart, srDate } from '../services/sef/archiveClient'
import { loadPreBooksCandidates, PRE_BOOKS_TEXT, type PreBooksCandidate } from '../services/sef/preBooks'
import {
  PRE_BOOKS_PICK_TEXT, bookPreBooksPicks, filterPreBooks, isPreBooksPickId, preBooksAsInvoice, preBooksKey, preBooksListKey,
  preBooksNumbers, preBooksPickId,
  type PreBooksPick,
} from '../services/sef/preBooksPick'
import { countOf } from '../utils/plural'
// credit payment P&L logic is inline

/** How many posted statements the history list shows before "Load more". */
const HISTORY_PAGE = 8

/** Under the edit banner, for a statement posted on no company account. *(plan wording)* */
const LEGACY_EDIT = 'Ovaj izvod nije vezan za račun firme, pa izmene i dodate stavke ne pomeraju stanje po računima.'
/** Lines of removed rows that the delete did not reach (RLS: deleting a line is the administrator's and the owner's). *(plan wording)* */
const linesKeptText = (n: number) =>
  `Redova izvoda uklonjenih stavki koji nisu obrisani: ${n}. Oni i dalje ulaze u stanje računa; administrator ili vlasnik može da ih ukloni brisanjem celog izvoda preko „Obriši izvod“.`
/** A line written for a row added in this save could not be taken back after the save failed. *(plan wording)* */
const LINE_LEFT_BEHIND = ' Red izvoda dodate stavke ostao je zapisan na računu; sačuvajte izmenu ponovo i stavka će ga preuzeti.'

interface Props {
  onClose: () => void
  onImported: () => void
  /**
   * An `import_logs` row to open straight onto, instead of a blank entry.
   *
   * This dialog is the one place a posted statement is reopened and edited,
   * and it already does it properly: rows are UPDATED in place, so an
   * imported row keeps the `import_hash` that stops its file being imported
   * twice. The bulk import hands statements here rather than growing a
   * second editor that would have to be taught the same things.
   */
  editLog?: any
}

/** What a saved row's pre-books pick changes on it, read first so it can be put back. */
const SAVED_PICK_FIELDS = [
  'id', 'type', 'pl_impact', 'is_advance', 'pl_category', 'pl_subcategory', 'department', 'dept_subcategory',
  'expense_description', 'revenue_stream', 'project_id', 'cf_type', 'cf_frequency', 'cf_next_month_est',
] as const

/**
 * The invoice link a booked added row still owes: the invoice, and the
 * payment as the row was booked (its currency, its own figure, its dinars).
 * The link's amounts are worked out from the invoice when it is written.
 * `preBooks`: the invoice is one from before books start, booked by this
 * editor, so a failure is said in those words.
 */
interface OwedLink {
  invoice_id: string
  /** The invoice's number, as the grid knew it, to name it on leaving. */
  invoice_number: string
  currency: string
  own: number
  rsd: number
  preBooks: PreBooksCandidate | null
  /** The row's date: an indexed invoice is settled at that day's rate. */
  date?: string
  /** The row's partner, for an indexed invoice's currency difference. */
  partner_id?: string | null
}

/**
 * An indexed invoice's link was written and its currency difference was not.
 * Not a link the row still owes: Save again would link it a second time.
 */
class DifferenceNotPosted extends Error {}

interface StatementRow {
  id: string
  // Set only when the row is a stored row being edited. Its absence is what
  // makes a row an insert rather than an update.
  tx_id?: string
  source?: RowSource
  /** Credit payments are shown while editing but never changed here. */
  locked?: boolean
  date: string
  partner_name: string
  partner_id: string | null
  description: string
  debit: string
  credit: string
  currency: string
  reference_number: string
  model: string
  account_number: string
  // Classification
  tx_type: 'direct' | 'invoice_payment' | 'passthrough' | 'credit_payment'
  tx_subtype: 'expense' | 'revenue'
  /**
   * Somebody has said what this row is: clicked a Podtip card, typed a split
   * of expenses, applied a quick fill, classified it in the Trošak panel
   * (EXPENSE_CHOSEN), or the row came from a stored transaction. Until then
   * the subtype follows the box the figure is typed into — Uplata is revenue,
   * Isplata is expense — so an uplata nobody classified is not booked as a
   * cost. Once chosen, typing never changes it: an uplata filed as an expense
   * is a refund (services/refund.ts).
   *
   * Not limited to direct rows, so the row reads the same whatever its type,
   * as the statement import sets it. What it changes in the database: a direct
   * row, and a credit-payment row (a loan instalment typed into Uplata is now
   * stored `revenue`, as the import writes it; nothing sums that row — its
   * principal and interest legs are written as expense on their own, and the
   * row itself carries no P&L). An invoice payment's stored subtype comes from
   * `paymentSubtypeFor(invoiceType, bankSide)` (receiptShape) and never reads
   * this one; a pass-through row has no subtype column.
   */
  subtype_chosen: boolean
  pt_direction: 'in' | 'out'
  pt_period: string
  linked_invoice_id: string
  /**
   * A SEF invoice from before books start this row closes, while
   * `linked_invoice_id` holds its pick id (services/sef/preBooksPick.ts).
   * Booked as a late opening-balance invoice when the statement is saved,
   * and the payment is then linked to it like to any invoice.
   */
  pre_books: PreBooksCandidate | null
  /**
   * A saved row the entry dialog saved but this editor could not read back:
   * what the grid shows of it may be out of date, so nothing is written from
   * it here (no pre-books pick) until it is opened and confirmed again.
   */
  unread?: true
  /**
   * What of the row's statement line was due a correction from the entry
   * dialog and was not written (refused, skipped, or never reached): the
   * next confirm writes it even if that confirm itself changes neither the
   * figure nor the date. Held in this editor only, so it is owed until the
   * statement is closed.
   */
  line_retry?: { amount: boolean; date: boolean }
  /**
   * What a saved row's statement line is measured against on the next
   * confirm, when an earlier confirm's read-back failed: the row as THAT
   * dialog opened it. Without it the next confirm would measure against the
   * row as it opens then -- already changed -- and see nothing to correct.
   */
  line_base?: RowSeed
  /**
   * A row added here whose booking is written but whose invoice link was not
   * (refused, or the invoice could not be read): the link it still owes, as
   * the payment's figures. The grid holds the row as booked, so the next Save
   * writes only this link, never a second booking, and then drops it.
   */
  link_owed?: OwedLink
  /**
   * The costs this one line is made of, where it is more than one.
   *
   * On the ROW rather than in a map beside it, for the same reason every
   * other classification field is: a statement is edited row by row, rows are
   * added and removed, and a second structure keyed by row id is a second
   * thing to keep in step. Empty means a single expense.
   */
  pl_splits: SplitLine[]
  /**
   * A posted row, reopened for editing, that already has split lines stored.
   * Shown as a mark on the row. A saved row is read-only in this grid and
   * corrected in the entry dialog, which loads and saves its split lines
   * with it.
   */
  stored_split: boolean
  /**
   * What a reopened row was loaded with, as the grid held it then; null for a
   * row typed in now. Its statement line is what x removes with it, and what
   * a figure or date corrected in the entry dialog is compared against (see
   * `replaceSavedRow`).
   */
  seed: RowSeed | null
  /** The stored receipt was saved as an old project advance (is_advance): only then is that flag offered. */
  stored_advance: boolean
  /** Book the leftover against this invoice as a currency difference. */
  fx_book: boolean
  /** Which quick-fill template classifies it. Empty means the default one. */
  fx_script_id: string
  pl_category_id: string
  pl_category_name: string
  pl_subcategory_id: string
  pl_subcategory_name: string
  department_id: string
  department_name: string
  revenue_stream: string
  /** The row's project: an id, or '' for company overhead. '' while split. */
  project_id: string
  cf_type: string
  cf_frequency: string
  cf_next_month_est: string
  note: string
  selected_credit_id: string
  selected_installment_ids: string[]
  /**
   * What a payment against a REVOLVING line is paying.
   *
   * `installment` is the schedule — the only thing an annuity has, and the
   * interest row of a revolving line. `principal` is a repayment on the
   * facility itself, which has no scheduled row to tick: the whole bank line
   * becomes one `repay` movement and one principal expense leg. The field is
   * only ever read for a `credit_payment` row whose credit is revolving.
   */
  credit_leg: 'installment' | 'principal'
  /**
   * The revolving line this INFLOW was drawn on, if it was.
   *
   * A drawdown arrives as revenue on the loan stream ('Krediti') and stays
   * that way. This records the movement BESIDE the revenue row, never instead
   * of it: the home page draws the "drawn" bars and the balance from the
   * movements (`homeDebt.ts`), and the revenue row is what the ledger books —
   * on the home page only the "Bez povučenih kredita" figure reads it, to take
   * the loan out of income.
   */
  drawdown_credit_id: string
  /** An advance received (avans): kept only while the row is a direct revenue receipt. */
  is_advance: boolean
}

/**
 * Classifying a row in the Trošak panel (a P&L category, a subcategory, a
 * sector, or one added on the spot) is the choice of expense, as clicking the
 * Trošak card is. Otherwise a figure moved to Uplata afterwards would flip the
 * row to revenue, hide the panel, and post a revenue still carrying that
 * classification with nothing on screen to show it. A revenue stream picked
 * in the Prihod panel is deliberately not a choice.
 */
const EXPENSE_CHOSEN = { tx_subtype: 'expense' as const, subtype_chosen: true }

let rowCounter = 0
/** Today, in the form every row's date input uses. */
const todayISO = new Date().toISOString().split('T')[0]

function makeRow(defaultCurrency = 'RSD', date = ''): StatementRow {
  rowCounter++
  return {
    id: `row_${rowCounter}`,
    date: date || todayISO,
    partner_name: '', partner_id: null, description: '',
    debit: '', credit: '',
    currency: defaultCurrency,
    reference_number: '', model: '', account_number: '',
    tx_type: 'direct', tx_subtype: 'expense', subtype_chosen: false,
    pt_direction: 'out', pt_period: new Date().toISOString().slice(0, 7),
    linked_invoice_id: '', pre_books: null, fx_book: false, fx_script_id: '',
    pl_splits: [], stored_split: false, seed: null, stored_advance: false,
    pl_category_id: '', pl_category_name: '',
    pl_subcategory_id: '', pl_subcategory_name: '',
    department_id: '', department_name: '',
    revenue_stream: '',
    project_id: '',
    cf_type: '', cf_frequency: 'monthly', cf_next_month_est: '',
    note: '',
    selected_credit_id: '',
    selected_installment_ids: [],
    credit_leg: 'installment',
    drawdown_credit_id: '',
    is_advance: false,
  }
}

export default function BankStatementDialog({ onClose, onImported, editLog }: Props) {
  const { companies, defaultCompany, showPicker } = useCompanies()
  const { invalidate } = useDataRefresh()
  /** Where a credit instalment's two legs post — see services/systemCategories. */
  const systemCategories = useSystemCategories()
  const [company, setCompany] = useState('')

  // One company: it is the company, and nobody is asked to choose it.
  useEffect(() => {
    if (!showPicker && defaultCompany) setCompany(prev => prev || defaultCompany.id)
  }, [showPicker, defaultCompany])
  const [bank, setBank] = useState('')
  /**
   * The company's own accounts (Settings → Profili firmi → Tekući računi), and
   * the company they were read for: until they are, nothing is posted, so a
   * statement never misses its account by being posted too early.
   */
  const [companyAccounts, setCompanyAccounts] = useState<CompanyAccount[]>([])
  const [accountsFor, setAccountsFor] = useState('')
  const [accountsError, setAccountsError] = useState('')
  /** The account the statement goes on, among the bank's. */
  const [chosenAccountId, setChosenAccountId] = useState('')
  /**
   * The key a row added to a reopened statement gives its line: this dialog's
   * own, made once when first needed, with the grid row's id. A typed row has
   * no natural key, and a save tried again (after a failure, or a second
   * click) must find the line the first try wrote instead of writing a
   * second one (controller's ruling).
   */
  const lineKeySession = React.useRef<string | null>(null)
  /** A post or a save is running: a second click does not start another. */
  const busy = React.useRef(false)
  const [statementNumber, setStatementNumber] = useState('')
  /**
   * The date on the statement, carried to every row that still follows it.
   *
   * Changing it does NOT overwrite a row somebody has dated by hand. Only the
   * rows still showing the previous header date move — a statement usually
   * shares one date and occasionally does not, and a header that flattens a
   * deliberate edit teaches people not to use it.
   */
  const [statementDate, setStatementDate] = useState('')
  const [defaultCurrency, setDefaultCurrency] = useState('RSD')
  const [banks, setBanks] = useState<any[]>([])
  const [allBanks, setAllBanks] = useState<any[]>([])
  const [openInvoices, setOpenInvoices] = useState<any[]>([])
  /** Why a proforma could not be made from a row's payment, by row. */
  const [proformaWhy, setProformaWhy] = useState<Record<string, string>>({})
  /** Proformas proposed from a row's payment, written when the statement is posted. */
  const [pendingProformas, setPendingProformas] = useState<Record<string, Record<string, unknown>>>({})
  /** Advance invoices booked before their payment (no proforma yet): a payment
   *  can pay one straight from the statement. */
  const [unlinkedAdvances, setUnlinkedAdvances] = useState<any[]>([])
  /** The advance invoice a row's payment pays, by row: its proposed proforma
   *  is covered by it once the statement is posted. */
  const [pendingAdvance, setPendingAdvance] = useState<Record<string, { id: string; amount: number; invoice_number: string | null }>>({})
  const [partners, setPartners] = useState<any[]>([])
  /** The one-off loads are in; `startEdit` reads partners to name rows. */
  const [refsLoaded, setRefsLoaded] = useState(false)
  const [pendingEdit, setPendingEdit] = useState<any>(editLog ?? null)
  const [allPartnerAccounts, setAllPartnerAccounts] = useState<any[]>([])
  const [partnerSearch, setPartnerSearch] = useState<Record<string, string>>({})
  /** The row whose partner field has the focus: its list (and „Dodaj novog partnera“) shows then. */
  const [partnerFieldFocus, setPartnerFieldFocus] = useState<string | null>(null)
  /** The row a new partner is being added for, from its partner list. */
  const [partnerDialogRow, setPartnerDialogRow] = useState<{ rowId: string; initialName: string; initialAccount: string } | null>(null)
  const [plCategories, setPlCategories] = useState<any[]>([])
  const [plSubcategories, setPlSubcategories] = useState<any[]>([])
  const [departments, setDepartments] = useState<any[]>([])
  const [rows, setRows] = useState<StatementRow[]>([makeRow(), makeRow(), makeRow()])
  const [expandedRow, setExpandedRow] = useState<string | null>(null)
  const [posting, setPosting] = useState(false)
  const [credits, setCredits] = useState<any[]>([])
  /** Each revolving line's movements, by credit id, for the "raspoloživo" in a label. */
  const [lineMovements, setLineMovements] = useState<Record<string, CreditMovement[]>>({})
  /**
   * The planned movements the owner has already been told duplicate one on
   * file. Pressing Proknjiži again with the same plan is his answer.
   */
  const acknowledgedDuplicates = React.useRef('')
  const [rowInstallments, setRowInstallments] = useState<Record<string, any[]>>({})

  // ── Quick Fill Scripts ────────────────────────────────────────────────────
  interface QuickFillScript {
    id: string; name: string; icon: string
    pl_category: string; pl_subcategory: string
    department: string; cf_type: string
  }

  const [qfSearch, setQfSearch] = useState<Record<string, string>>({})
  const [qfOpen, setQfOpen] = useState<string | null>(null)

  // The templates are shared now — see 20260922140000 — so a change here is a
  // change for everyone, and the table is the thing that decides whether it
  // was allowed. `runWrite` inside `saveScript` is what turns a refusal into a
  // sentence instead of a list that quietly does not change.
  const refreshQfScripts = useCallback(async () => {
    setQuickFillScriptsState(await fetchScripts(supabase) as QuickFillScript[])
  }, [])

  const persistQfScript = async (draft: QuickFillScript) => {
    const { ok, message } = await saveScript(supabase, draft as any)
    if (!ok) { window.alert(message); return false }
    await refreshQfScripts()
    return true
  }

  const removeQfScript = async (id: string) => {
    const { ok, message } = await removeScript(supabase, id)
    if (!ok) { window.alert(message); return }
    await refreshQfScripts()
  }
  const [quickFillScriptsState, setQuickFillScriptsState] = useState<QuickFillScript[]>([])
  const quickFillScripts = quickFillScriptsState
  useEffect(() => { refreshQfScripts() }, [refreshQfScripts])
  const [qfDialogOpen, setQfDialogOpen] = useState(false)
  const [qfEditing, setQfEditing] = useState<QuickFillScript | null>(null)
  const EMPTY_SCRIPT: QuickFillScript = { id: '', name: '', icon: '⚡', pl_category: '', pl_subcategory: '', department: '', cf_type: 'recurring' }

  // ── Posted statements ─────────────────────────────────────────────────────
  const [importHistory, setImportHistory] = useState<any[]>([])
  /** Bumped to make the history effect run again after a statement is deleted. */
  const [historyRefresh, setHistoryRefresh] = useState(0)
  const [historyExpanded, setHistoryExpanded] = useState(false)
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE)
  const [historyTotal, setHistoryTotal] = useState(0)
  const [historyLoading, setHistoryLoading] = useState(false)
  // Bumped after a save, so the list redraws without reopening the dialog.
  const [historyVersion, setHistoryVersion] = useState(0)

  // Statements posted before their rows were tracked as a batch. They cannot
  // be filtered or reopened, so they are kept out of the main list and shown
  // on request rather than hidden.
  const [unlinkedCount, setUnlinkedCount] = useState(0)
  const [unlinkedLogs, setUnlinkedLogs] = useState<any[]>([])
  const [showUnlinked, setShowUnlinked] = useState(false)
  const [unlinkedLimit, setUnlinkedLimit] = useState(HISTORY_PAGE)

  // ── Editing a posted statement ────────────────────────────────────────────
  interface EditTarget {
    logId: string
    batchId: string
    label: string
    /** The rows came out of a bank file, not somebody typing. The log keeps
     *  the file's name on save, and is not relabelled as a manual entry. */
    fromFile: boolean
    fileName: string | null
    /**
     * The company account the statement was posted on
     * (`import_logs.company_account_id`), or null: posted on none, so its
     * edits and added rows move no balance.
     */
    accountId: string | null
    /**
     * The statement number as the editor showed it when the statement was
     * opened. The Save writes it onto the saved rows only when it has changed
     * since.
     */
    statementNumber: string
    /**
     * The bank's statement number a FILE statement's lines carry (its
     * bookings' number; the editor's box shows none for a file), for the line
     * of a row added to it; null when no booking carries one.
     */
    fileNumber: string | null
  }
  const [editing, setEditing] = useState<EditTarget | null>(null)
  const [editDescription, setEditDescription] = useState('')
  const [loadingStatement, setLoadingStatement] = useState(false)
  /** The statement being deleted, once its consequences have been counted. */
  const [deleting, setDeleting] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  // Rows dropped while editing. They are soft-deleted on save, not before, so
  // closing the dialog without saving changes nothing.
  // A row of a typed statement takes its statement line with it; a file
  // statement's row keeps its line, because the bank did move that money.
  // `soft_deleted`: a save that failed afterwards already soft-deleted it, so
  // the next save does not try again (it would be refused as already gone).
  // The date is what the closed-period check reads: removing a row writes
  // into its month.
  const [removedRows, setRemovedRows] = useState<{ id: string; source: RowSource; date: string; statement_line_id: string | null; soft_deleted?: boolean; line_kept?: boolean }[]>([])
  /**
   * The saved row open in the entry dialog: its grid row, the table it was
   * read from, and the row as read. The dialog saves it on confirm; see
   * `replaceSavedRow`.
   */
  const [dialogRow, setDialogRow] = useState<{
    gridId: string; table: RowSource; row: any
    /** The credit payment the row belongs to, read as one (`readRowForEdit`). */
    creditPayment?: CreditPaymentRead
  } | null>(null)
  /** The saved row whose pre-books picker is open in the grid (see `savedPickable`). */
  const [preBooksOpenRow, setPreBooksOpenRow] = useState<string | null>(null)

  const applyQuickFillRow = (rowId: string, scriptId: string) => {
    const script = quickFillScripts.find(sc => sc.id === scriptId)
    if (!script) return
    const matchCat = plCategories.find(c => c.name === script.pl_category)
    const matchDept = departments.find(d => d.name === script.department)
    const matchSub = plSubcategories.find(s => s.name === script.pl_subcategory && s.category_id === matchCat?.id)
    updateRow(rowId, {
      pl_category_id: matchCat?.id || '',
      pl_category_name: matchCat?.name || script.pl_category,
      pl_subcategory_id: matchSub?.id || '',
      pl_subcategory_name: matchSub?.name || script.pl_subcategory,
      department_id: matchDept?.id || '',
      department_name: matchDept?.name || script.department,
      cf_type: script.cf_type || '',
      // A quick fill classifies an expense — it is offered only in the Trošak
      // panel — so applying one is that choice, and moving the figure to
      // Uplata afterwards does not turn the row into revenue.
      tx_subtype: 'expense',
      subtype_chosen: true,
    })
  }
  const [posted, setPosted] = useState(false)
  /**
   * What the finished screen says: bookings written, rows skipped as already
   * booked, the statement record refused (its message), or that the post
   * wrote nothing at all and so recorded nothing.
   *
   * Two more, from the revolving port (Mintflow ac263ba, 02794ee):
   *
   *   `afterward` is what the post left the owner to act on — a movement that
   *   left a stale interest schedule standing, a month kept at its old price,
   *   a credit payment that settled nothing. It keeps this screen open until
   *   he closes it: a screen that shuts itself is a screen nobody read. The
   *   Proknjiži button is gone with the grid, so nothing can be posted twice.
   *
   *   `wrote` is how many instalment rows the movements wrote into their
   *   schedules. A count asks nothing of anybody, so it rides the screen that
   *   closes by itself.
   */
  const [done, setDone] = useState<{
    booked: number; skipped: number; refusal: string; note: string; afterward?: string; wrote?: string
  }>({ booked: 0, skipped: 0, refusal: '', note: '' })
  const [error, setError] = useState('')
  const [invoiceSearch, setInvoiceSearch] = useState<Record<string, string>>({})
  /**
   * Per row: whether the picker still lists invoices another line has taken.
   *
   * OUT OF THE LIST, not greyed in it — the same change as the bulk import,
   * for the same reason. Greying one of two identical invoices is a
   * distinction nobody makes at a glance, and the list is longest precisely
   * when the invoices repeat: six identical open bills and six identical
   * payments, which is the case where closing one twice leaves another
   * outstanding and still reconciles to the penny.
   *
   * A toggle and not a hard filter: what is hidden is said, and reachable,
   * because the claim on the other line may itself be the mistake.
   */
  const [showTaken, setShowTaken] = useState<Record<string, boolean>>({})
  /**
   * Books start, or null: with none, no SEF invoice from before it is offered.
   * The candidates per company, partner and direction (preBooksListKey), read
   * once each; `booked` remembers every one booked, so a save tried again
   * after a failure links to it instead of booking it twice.
   */
  const [booksStart, setBooksStart] = useState<string | null>(null)
  const [preBooksLists, setPreBooksLists] = useState<Record<string, { items: PreBooksCandidate[]; error: string }>>({})
  const preBooksLoading = React.useRef<Set<string>>(new Set())
  const preBooksBooked = React.useRef<Map<string, string>>(new Map())
  /**
   * A chosen pre-books invoice at the NBS rates of its own date, per
   * candidate (preBooksKey): what it will be booked at, so the row can preview
   * and offer its currency difference. null: the rate could not be read.
   */
  const [preBooksBooks, setPreBooksBooks] = useState<Record<string, BookAmounts | null>>({})
  const preBooksBooksLoading = React.useRef<Set<string>>(new Set())

  useEffect(() => {
    const load = async () => {
      const [
        { data: bnk }, part,
        { data: plCat }, { data: plSub },
        { data: dept },
        { data: pacc },
      ] = await Promise.all([
        supabase.from('banks').select('*').order('name'),
        fetchAllPartners(supabase),
        supabase.from('pl_categories').select('id,name,sort_order').order('sort_order'),
        supabase.from('pl_subcategories').select('id,name,category_id,sort_order').order('sort_order'),
        supabase.from('departments').select('id,name,sort_order').order('sort_order'),
        supabase.from('partner_accounts').select('id,partner_id,account_number,bank_name,currency,is_primary,is_dedicated').order('is_primary', { ascending: false }),
      ])
      if (bnk) setAllBanks(bnk)
      if (part) setPartners(part)
      if (plCat) setPlCategories(plCat)
      if (plSub) setPlSubcategories(plSub)
      if (dept) setDepartments(dept)
      if (pacc) setAllPartnerAccounts(pacc)
      const { data: creds } = await supabase
        // `kind` decides whether the principal/interest question is asked at
        // all, the two dates are what a movement is weighed against before
        // anything is written, and `credit_limit` is what the drawdown list
        // prints as "raspoloživo" and what the pre-flight weighs a draw by;
        // `principal_amount` says whether a line with no movement owes one.
        .from('credits').select('id,name,bank,rate_description,currency,kind,disbursement_date,maturity_date,credit_limit,principal_amount')
        .eq('status', 'active').order('name')
      // A credit's figures are in its own currency; a missing one reads as
      // RSD, as in useCreditPayment.
      if (creds) setCredits(creds.map((c: any) => ({ ...c, currency: c.currency || 'RSD' })))
      // One read for every revolving line's movements, so each line in the
      // drawdown list can say what is left of its limit on the row's date. The
      // list is a label only: the check that refuses a draw reads the ledger
      // afresh, per line, when the statement is posted.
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
      setRefsLoaded(true)
    }
    load()
  }, [])

  useEffect(() => {
    if (company) setBanks(allBanks.filter(b => b.company_id === company))
    else setBanks([])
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

  // The only account of the bank in the statement's currency is chosen for
  // it; a posted statement keeps the account it was posted on.
  useEffect(() => {
    if (editing) return
    setChosenAccountId(preselectAccount(companyAccounts.filter(a => a.company_id === company), bank, defaultCurrency))
    // `editing` matters only as open or not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyAccounts, company, bank, defaultCurrency, !!editing])

  // Changing the account or the currency starts the list again from the top;
  // otherwise "Load more" would carry a page count over to a different list.
  useEffect(() => { setHistoryLimit(HISTORY_PAGE) }, [company, bank, defaultCurrency])

  useEffect(() => {
    if (!company || !bank) { setImportHistory([]); setHistoryTotal(0); return }
    let cancelled = false

    const fetchHistory = async () => {
      setHistoryLoading(true)
      const base = () => supabase
        .from('import_logs')
        .select('*', { count: 'exact' })
        .eq('company_id', company)
        .eq('bank_id', bank)
        .eq('import_type', 'manual_statement')

      // The main list is statements whose rows can still be found: they have a
      // batch id, so they carry a currency and can be reopened. Statements
      // without one are counted separately and shown on request — mixing them
      // in would leave the currency filter looking broken, because there is
      // nothing to filter them by.
      //
      // `default_currency.is.null` stays in the OR for the rare linked
      // statement whose rows are all gone, so it is not hidden outright.
      let res = await base()
        .not('filing_ref', 'is', null)
        .or(`default_currency.eq.${defaultCurrency},default_currency.is.null`)
        .order('created_at', { ascending: false })
        .range(0, historyLimit - 1)

      // Until the migration adding the column has been pushed, that filter is
      // a 42703. Fall back to the unfiltered list rather than showing nothing.
      if (res.error) {
        res = await base().order('created_at', { ascending: false }).range(0, historyLimit - 1)
      }
      if (cancelled) return

      setImportHistory(res.data || [])
      setHistoryTotal(res.count ?? (res.data || []).length)
      if ((res.data || []).length > 0) setHistoryExpanded(true)

      const { count: unlinked } = await supabase
        .from('import_logs')
        .select('id', { count: 'exact', head: true })
        .eq('company_id', company)
        .eq('bank_id', bank)
        .eq('import_type', 'manual_statement')
        .is('filing_ref', null)
      if (cancelled) return
      setUnlinkedCount(unlinked || 0)
      setHistoryLoading(false)
    }

    fetchHistory()
    return () => { cancelled = true }
  }, [company, bank, defaultCurrency, historyLimit, historyVersion, historyRefresh])

  // Fetched only once the group is opened — most of the time nobody looks.
  useEffect(() => {
    if (!company || !bank || !showUnlinked) return
    let cancelled = false
    supabase.from('import_logs').select('*')
      .eq('company_id', company)
      .eq('bank_id', bank)
      .eq('import_type', 'manual_statement')
      .is('filing_ref', null)
      .order('created_at', { ascending: false })
      .range(0, unlinkedLimit - 1)
      .then(({ data }) => { if (!cancelled) setUnlinkedLogs(data || []) })
    return () => { cancelled = true }
  }, [company, bank, showUnlinked, unlinkedLimit, historyVersion])

  useEffect(() => { setShowUnlinked(false); setUnlinkedLimit(HISTORY_PAGE) }, [company, bank])

  useEffect(() => {
    if (!company) return
    supabase.from('v_invoice_status').select('*').eq('company_id', company)
      .in('document_type', PAYABLE_TYPES)
      .in('calculated_status', ['unpaid', 'partial']).order('due_date', { ascending: true })
      .then(({ data }) => { if (data) setOpenInvoices(data) })
    supabase.from('v_invoice_status').select('*').eq('company_id', company)
      .eq('document_type', 'advance_invoice').eq('unlinked', true)
      .then(({ data }) => { if (data) setUnlinkedAdvances(data.filter((a: any) => a.unlinked)) })
  }, [company])

  useEffect(() => {
    let cancelled = false
    loadBooksStart(supabase as any)
      .then(v => { if (!cancelled) setBooksStart(v) })
      // Unread is as good as unset here: nothing from before it is offered.
      .catch(() => { if (!cancelled) setBooksStart(null) })
    return () => { cancelled = true }
  }, [])

  /**
   * A saved row that may still close a SEF invoice from before books start
   * here, in the grid (FlowBase; ruled to stay when saved rows moved to the
   * entry dialog, which has no such picker): a `transactions` row, unlocked,
   * not split, linked to no invoice, a direct row or an invoice payment, its
   * money going the way its subtype says (a refund is neither). Only the
   * picker is shown for it; the statement's Save books the invoice and links
   * the row. Read from the row as it was loaded, so choosing an invoice does
   * not change whether it is offered.
   */
  const savedPickable = (row: StatementRow): boolean => {
    const seed = row.seed
    if (!editing || !row.tx_id || row.locked || !seed || row.stored_split || row.unread) return false
    if ((row.source || 'transactions') !== 'transactions' || seed.linked_invoice_id) return false
    if (seed.tx_type !== 'direct' && seed.tx_type !== 'invoice_payment') return false
    const out = parseFloat(seed.debit) > 0
    const inn = parseFloat(seed.credit) > 0
    return (out && seed.tx_subtype === 'expense') || (inn && seed.tx_subtype === 'revenue')
  }

  /** The list of SEF invoices from before books start a row may close, or null where none is offered. */
  const preBooksListFor = (row: StatementRow): string | null => {
    if (!booksStart || !company || !row.partner_id || row.locked) return null
    if (row.tx_type !== 'invoice_payment' && !savedPickable(row)) return null
    const isExpense = parseFloat(row.debit) > 0 ? true : parseFloat(row.credit) > 0 ? false : null
    if (isExpense === null) return null
    return preBooksListKey(company, row.partner_id, isExpense)
  }

  useEffect(() => {
    if (!booksStart || !company || (!expandedRow && !preBooksOpenRow)) return
    // Only the open row shows the picker (a saved row: only its picker).
    for (const row of rows.filter(r => r.id === expandedRow || r.id === preBooksOpenRow)) {
      const key = preBooksListFor(row)
      if (!key || key in preBooksLists || preBooksLoading.current.has(key)) continue
      preBooksLoading.current.add(key)
      loadPreBooksCandidates(supabase as any, company, row.partner_id as string, parseFloat(row.debit) > 0)
        .then(items => setPreBooksLists(prev => ({ ...prev, [key]: { items, error: '' } })))
        .catch(err => setPreBooksLists(prev => ({ ...prev, [key]: { items: [], error: PRE_BOOKS_PICK_TEXT.loadFailed(err?.message || String(err)) } })))
        .finally(() => { preBooksLoading.current.delete(key) })
    }
    // preBooksListFor reads only booksStart, company and the row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, expandedRow, preBooksOpenRow, booksStart, company, preBooksLists])

  useEffect(() => {
    for (const row of rows) {
      const pick = row.tx_type === 'invoice_payment' && isPreBooksPickId(row.linked_invoice_id) ? row.pre_books : null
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

  /** A refusal of linking a pre-books invoice: its own sentence already says it is booked. */
  const preBooksLinkError = (message: string) => Object.assign(new Error(message), { preBooks: true })
  /**
   * After a later failure: which pre-books invoices this attempt booked, and
   * that a retry reuses them. `takenBack`: the post took its payments back
   * (the post path), so they are linked when the statement is posted again.
   */
  const preBooksAfterFailure = (err: any, picks: PreBooksPick[], ids: Record<string, string>, takenBack = false): string => {
    if (err?.preBooks) return ''
    const booked = preBooksNumbers(picks.filter(p => ids[p.rowId]).map(p => p.candidate))
    if (booked.length === 0) return ''
    return ` ${takenBack ? PRE_BOOKS_PICK_TEXT.bookedBeforeTakenBack(booked) : PRE_BOOKS_PICK_TEXT.bookedBeforeFailure(booked)}`
  }

  /** The pre-books invoice a row closes, if it closes one. */
  const preBooksPickOf = (row: StatementRow): PreBooksCandidate | null =>
    row.tx_type === 'invoice_payment' && isPreBooksPickId(row.linked_invoice_id) ? row.pre_books : null

  /**
   * Every pre-books invoice the rows close, checked against what is offered to
   * the row now (its partner or side may have changed since), or the sentence
   * that refuses the save.
   */
  const preBooksPicksOf = (list: StatementRow[]): { picks: PreBooksPick[]; why: string | null } => {
    const picks: PreBooksPick[] = []
    for (const row of list) {
      const pick = preBooksPickOf(row)
      if (!isPreBooksPickId(row.linked_invoice_id) || row.tx_type !== 'invoice_payment') continue
      const key = preBooksListFor(row)
      const offered = key ? (preBooksLists[key]?.items || []) : []
      const label = `Stavka ${row.date}${row.description ? ` ${row.description}` : ''}`
      if (!pick || !booksStart || !row.partner_id || !offered.some(c => preBooksKey(c) === preBooksKey(pick))) {
        return { picks: [], why: `${label}: ${PRE_BOOKS_PICK_TEXT.notOffered(pick || { documentNumber: null }, booksStart || '')}` }
      }
      picks.push({ rowId: row.id, rowLabel: label, candidate: pick, partnerId: row.partner_id })
    }
    return { picks, why: null }
  }

  const getPlSubs = (catId: string) => plSubcategories.filter(s => s.category_id === catId)
  const normalizeAccountNumber = (acc: string): string => {
    if (!acc) return ''
    const a = acc.trim().replace(/\s/g, '')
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

  const getPartnerAccounts = (partnerId: string | null) => {
    if (!partnerId) return []
    return allPartnerAccounts.filter(pa => pa.partner_id === partnerId)
  }

  const loadRowInstallments = async (rowId: string, creditId: string) => {
    if (!creditId) return
    const { data } = await supabase
      .from('credit_installments')
      .select('id,installment_no,due_date,principal_amount,interest_amount,total_amount,status')
      .eq('credit_id', creditId).eq('status', 'outstanding').order('due_date')
    if (data) setRowInstallments(prev => ({ ...prev, [rowId]: data }))
  }

  const applyStatementDate = (next: string) => {
    const previous = statementDate
    setStatementDate(next)
    if (!next) return
    setRows(prev => prev.map(r =>
      // Untouched means: still showing whatever the header said last, or the
      // default it was created with.
      (!previous || r.date === previous || r.date === todayISO) && !r.locked
        ? { ...r, date: next }
        : r))
  }

  /**
   * Delete a statement and everything it created.
   *
   * The counting happens first and out loud. This removes transactions, the
   * invoice allocations they carried, and the credit instalments they closed
   * — which means invoices that read `paid` go back to owing money. Nobody
   * should discover that afterwards, so the confirmation names the figures
   * before anything is touched.
   *
   * The deletion itself is one call: `delete_statement_cascade` does it in a
   * single database transaction, so a closed period refuses the whole batch
   * rather than leaving half a statement behind.
   */
  const deleteStatement = async (log: any) => {
    const batchId: string = log.filing_ref
    if (!batchId || deleting) return
    setError(''); setNotice('')
    setDeleting(batchId)
    try {
      const counts = await gatherDeletion(supabase, batchId)
      if (!window.confirm(deletionWarning(log.file_name, counts))) { setDeleting(null); return }
      setNotice(deletionSummary(await deleteStatementBatch(supabase, batchId), counts))
      setHistoryRefresh(n => n + 1)
      onImported()
    } catch (err: any) {
      setError(`Izvod nije obrisan: ${err.message}`)
    }
    setDeleting(null)
  }

  const addRow = () => setRows(prev => [...prev, makeRow(defaultCurrency, statementDate)])

  const removeRow = (id: string) => {
    const row = rows.find(r => r.id === id)
    if (row?.locked) return
    // Remember it so the save can soft-delete it. Dropping it from the grid
    // alone would leave the stored row behind.
    if (row?.tx_id) {
      const txId = row.tx_id
      const src = row.source || 'transactions'
      const lineId = row.seed?.statement_line_id ?? null
      setRemovedRows(prev => [...prev, { id: txId, source: src, date: row.date, statement_line_id: lineId }])
    }
    setRows(prev => prev.filter(r => r.id !== id))
  }

  const updateRow = (id: string, updates: Partial<StatementRow>) => {
    setRows(prev => prev.map(r => (r.id === id ? (r.locked ? r : { ...r, ...updates }) : r)))
  }

  /**
   * A reopened row stores its classification as names; the dropdowns bind to
   * ids. Anything the lookup tables no longer hold keeps its name and shows up
   * as unselected rather than being silently blanked.
   */
  const resolveLookupIds = (seed: RowSeed) => {
    const cat = plCategories.find(c => c.name === seed.pl_category_name)
    const sub = plSubcategories.find(s => s.name === seed.pl_subcategory_name && s.category_id === cat?.id)
    const dept = departments.find(d => d.name === seed.department_name)
    return {
      pl_category_id: cat?.id || '',
      pl_subcategory_id: sub?.id || '',
      department_id: dept?.id || '',
    }
  }

  /**
   * Leaving the editor (Odbaci izmene, Otkaži izmenu, ×) while a payment
   * added here is booked and its invoice link still owed: the link lives
   * only in this grid, so it is asked first, naming the payments. Cancel
   * keeps the editor open.
   */
  const confirmLeave = (leave: () => void) => {
    const owed = rows.filter(r => r.tx_id && r.link_owed)
    if (owed.length > 0) {
      const list = owed.map(r => {
        const o = r.link_owed as OwedLink
        return `• ${srDate(r.date)} · ${fmtMoney(o.own, o.currency)} · faktura ${o.invoice_number || 'bez broja'}`
      }).join('\n')
      const ok = window.confirm(`Ova plaćanja su proknjižena, a nisu vezana za fakturu:\n${list}\n\n`
        + 'Ako sada izađete, plaćanje ostaje proknjiženo bez fakture i mora se vezati u Transakcijama. Izaći ipak?')
      if (!ok) return
    }
    leave()
  }

  const exitEdit = () => {
    setEditing(null)
    setEditDescription('')
    setRemovedRows([])
    setExpandedRow(null)
    setDialogRow(null)
    setPreBooksOpenRow(null)
    setRows([makeRow(defaultCurrency), makeRow(defaultCurrency), makeRow(defaultCurrency)])
    setStatementNumber('')
    setError('')
  }

  const nameOf = (pid: string | null) => partners.find(p => p.id === pid)?.name || ''

  /**
   * A stored row's seed as a grid row, the seed kept beside it. What it is
   * was decided when it was posted; typing a new figure into it must not
   * reclassify it.
   */
  const gridRowOf = (seed: RowSeed & { stored_split: boolean; stored_advance?: boolean }, id: string): StatementRow => ({
    ...makeRow(seed.currency),
    ...seed,
    seed,
    ...resolveLookupIds(seed),
    subtype_chosen: true,
    id,
  })

  /**
   * Open a saved row — either table, a credit payment too — in the entry
   * dialog, read fresh from the table it lives in now. A row gone since the
   * grid was read is said, not opened empty. (Mintflow also masks staff
   * names here; FlowBase has no such masking.)
   */
  const openSavedRow = async (row: StatementRow) => {
    if (!row.tx_id) return
    const table: RowSource = row.source || 'transactions'
    const res = await readRowForEdit(supabase as any, table, row.tx_id)
    if (!res.ok) { setError(res.message); return }
    setDialogRow({ gridId: row.id, table, row: res.row, creditPayment: res.creditPayment })
  }

  /** The grid as it is now, for work that finishes after an await. */
  const rowsRef = React.useRef(rows)
  useEffect(() => { rowsRef.current = rows }, [rows])

  /**
   * The entry dialog saved a row: replace that one grid row with the row as
   * it is stored now, read from wherever it lives — a move changes its table
   * and its id, so the next click opens the new one. Added rows and pending
   * removals are not touched. The statement's date span follows, because the
   * row's date may have changed, and so does its statement line when the
   * figure, side or date was corrected (as this editor's Save did before the
   * row was corrected in the dialog: a FILE statement's line takes only a new
   * amount, a typed one's the date too).
   */
  const replaceSavedRow = async (gridId: string, saved: SavedRow, opened: { table: RowSource; row: any }) => {
    if (!editing) return
    // GONE, and nothing replaced it (Mintflow ruling T8b): a credit payment
    // removed to be posted again whose new posting stopped before its first
    // row. The grid never shows a row that is gone, so it leaves at once,
    // unread, and the statement's date span follows. `.select` so a write
    // that matched no log is said.
    if (saved.removed) {
      const after = rowsRef.current.filter(r => r.id !== gridId)
      setRows(prev => prev.filter(r => r.id !== gridId))
      const span = statementSpan(after.filter(r => r.tx_id))
      const { data: logs, error: logErr } = await supabase.from('import_logs')
        .update({ date_from: span.date_from, date_to: span.date_to })
        .eq('id', editing.logId).select('id')
      if (logErr || !logs || logs.length === 0) {
        setError(`Stavka je uklonjena, ali datumi izvoda nisu ažurirani (${logErr?.message || 'nijedan unos izvoda nije izmenjen'}).`)
      }
      setHistoryVersion(v => v + 1)
      onImported()
      return
    }
    // A row saved `alongside` replaces nothing: the row the dialog opened may
    // still stand (a removal refused and not taken back, or not known), so it
    // keeps its place and the new row is ADDED under a grid id of its own. A
    // row is replaced only when its removal is known done. Its statement
    // line is not corrected from here: while the old row may stand, the line
    // may still be that row's.
    const into = saved.alongside ? makeRow(defaultCurrency).id : gridId
    // What the grid held of the row (its line, should the stored row not
    // name one).
    const before = rowsRef.current.find(r => r.id === gridId)?.seed ?? null
    const lineRetry = rowsRef.current.find(r => r.id === gridId)?.line_retry ?? null
    // What the figure and date are measured against: the row as the dialog
    // opened it, read fresh then -- not the grid's memory of it, which a
    // change made elsewhere since the statement was opened would leave
    // stale. After an earlier confirm whose read-back failed, the row as
    // THAT dialog opened it (`line_base`), so its change is still seen.
    const base: RowSeed = rowsRef.current.find(r => r.id === gridId)?.line_base
      ?? storedRowSeed(opened.table, opened.row, { partnerName: '', linkedInvoiceId: '', isSplit: false })
    // A pre-books invoice chosen for this row in the grid is dropped: the
    // dialog has just saved the row as it saw it, and the statement's Save
    // must not convert and link it from what the grid remembered.
    const droppedPick = !!rowsRef.current.find(r => r.id === gridId)?.pre_books
    const pickDropped = droppedPick
      ? ' Izbor fakture sa SEF-a iz perioda pre početka knjiga za ovu stavku je poništen — izaberite je ponovo ako je i dalje potrebna.'
      : ''
    // Where the row lives now, at once and before any read: × and a second
    // click must name the new table and id, never the soft-deleted old row —
    // even if the read below fails.
    //
    // A credit payment's bank line is LOCKED at once too, for the same
    // reason: unlocked it would offer ×, and × is a plain soft delete that
    // leaves its legs and the instalments it settled behind. Such a row is
    // removed by the Krediti cascade, never here. And the other way round: a
    // row the dialog reports as no credit payment -- one made another type
    // (Mintflow delivery 2) -- is UNLOCKED at once, so it is a row of the
    // grid like any other even when the read below fails.
    if (!saved.alongside) {
      setRows(prev => prev.map(r => (r.id === gridId
        ? {
          ...r, tx_id: saved.id, source: saved.table, unread: true as const, link_owed: undefined,
          locked: saved.creditPayment === true,
          ...(r.pre_books ? { pre_books: null, linked_invoice_id: '', tx_type: r.seed?.tx_type ?? r.tx_type } : {}),
        }
        : r)))
      if (droppedPick) setNotice(pickDropped.trim())
    }
    try {
      const { data: stored, error: readErr } = await supabase.from(saved.table).select('*')
        .eq('id', saved.id).maybeSingle()
      if (readErr || !stored) {
        throw new Error(readErr?.message || `stavka ${saved.id} nije mogla ponovo da se pročita`)
      }
      let linkedInvoiceId = ''
      let isSplit = false
      if (saved.table === 'transactions') {
        const [{ data: links, error: linkErr }, { data: splits, error: splitErr }] = await Promise.all([
          supabase.from('invoice_transaction_links').select('invoice_id').eq('transaction_id', saved.id),
          supabase.from('pl_splits').select('source_id').eq('source', 'transaction').eq('source_id', saved.id),
        ])
        if (linkErr) throw new Error(linkErr.message)
        if (splitErr) throw new Error(splitErr.message)
        linkedInvoiceId = links?.[0]?.invoice_id || ''
        isSplit = (splits || []).length > 0
        // An invoice the row settled is no longer open, so the picker would
        // not list it. Add it back or the summary reads blank.
        if (linkedInvoiceId && !openInvoices.some(i => i.id === linkedInvoiceId)) {
          // A read that fails is said, not shown as a blank invoice.
          const { data: linked, error: linkedErr } = await supabase.from('v_invoice_status').select('*').eq('id', linkedInvoiceId)
          if (linkedErr) throw new Error(linkedErr.message)
          if (linked && linked.length > 0) {
            setOpenInvoices(prev => (prev.some(i => i.id === linkedInvoiceId) ? prev : [...prev, ...linked]))
          }
        }
      }
      // A partner the dialog has just created is not in this editor's list
      // yet: its name is read by id.
      const partnerId: string | null = stored.partner_id ?? null
      let partnerName = nameOf(partnerId)
      if (partnerId && !partnerName) {
        const { data: partner, error: partnerErr } = await supabase.from('partners')
          .select('id, name').eq('id', partnerId).maybeSingle()
        // Said, not shown as a row with no partner.
        if (partnerErr) throw new Error(partnerErr.message)
        partnerName = partner?.name || ''
      }
      let next = gridRowOf({
        ...storedRowSeed(saved.table, stored, { partnerName, linkedInvoiceId, isSplit }),
        stored_advance: saved.table === 'transactions' && showsLegacyAdvance(stored),
      }, into)

      const problems: string[] = []
      // Said after the problems, as a sentence of its own.
      const remarks: string[] = []
      // Problems that opening the row and confirming it again puts right.
      let retry = false
      // The row's statement line, brought to the row's figure and (on a typed
      // statement) its date, measured against the line as it is stored and
      // never turning its sign (see `lineCorrection`) -- field by field, and
      // only the fields THIS save changed (against the row as the dialog
      // opened it, `base`) or an earlier save still owes (`line_retry`). A
      // field that differs otherwise was left so on purpose or by
      // Transakcije, which never touches lines: it is said, not overwritten
      // -- on a file statement the figure is the bank's printed one. The line
      // is kept in the account's currency, so a row in another currency does
      // not rewrite it. `.select` so a write that matched no line is said.
      const lineId: string | null = saved.alongside ? null
        : stored.statement_line_id ?? before?.statement_line_id ?? null
      const cents = (n: number) => Math.round(n * 100)
      const figureOf = (r: { debit: string; credit: string }) => cents(Math.abs(signedBankAmount(rowLine(r).debit, rowLine(r).credit)))
      const want = {
        amount: figureOf(next) !== figureOf(base) || !!lineRetry?.amount,
        date: !editing.fromFile && (next.date !== base.date || !!lineRetry?.date),
      }
      const owes = want.amount || want.date
      let owed: { amount: boolean; date: boolean } | null = null
      // Nothing owed means nothing was to be corrected: the line went unchecked.
      const notDone = owes ? 'ispravljen' : 'proveren'
      if (lineId) {
        const accountCurrency = companyAccounts.find(a => a.id === editing.accountId)?.currency ?? null
        const rowCurrency = next.currency || defaultCurrency
        if (!accountCurrency) {
          problems.push(`račun izvoda nije učitan, pa red izvoda nije ${notDone}`)
          if (owes) { retry = true; owed = want }
        } else if (rowCurrency !== accountCurrency) {
          problems.push(`valuta stavke (${rowCurrency}) nije valuta računa (${accountCurrency}), pa red izvoda nije ispravljen`)
          if (owes) owed = want
        } else {
          const { data: line, error: lineReadErr } = await supabase.from('statement_lines')
            .select('id, amount, statement_date').eq('id', lineId).maybeSingle()
          if (lineReadErr) {
            problems.push(`red izvoda nije pročitan (${lineReadErr.message}), pa nije ${notDone}`)
            if (owes) { retry = true; owed = want }
          } else if (!line) {
            problems.push('red izvoda nije pronađen, pa nije ispravljen')
          } else {
            const correction = lineCorrection(next, line, { fromFile: editing.fromFile })
            const patch: { amount?: number; statement_date?: string } = {}
            if (correction?.amount !== undefined && want.amount) patch.amount = correction.amount
            if (correction?.statement_date !== undefined && want.date) patch.statement_date = correction.statement_date
            if (Object.keys(patch).length > 0) {
              const { data: lines, error: lineErr } = await supabase.from('statement_lines')
                .update(patch).eq('id', lineId).select('id')
              if (lineErr || !lines || lines.length === 0) {
                problems.push(`red izvoda nije ispravljen (${lineErr?.message || 'nijedan red izvoda nije izmenjen'})`)
                retry = true
                owed = want
              }
            }
            // What differs and was not this save's to change: said, field by field.
            if (correction?.amount !== undefined && patch.amount === undefined) {
              remarks.push(`Iznos reda izvoda (${fmtMoney(Number(line.amount), accountCurrency)}) se razlikuje od iznosa stavke `
                + `(${fmtMoney(correction.amount, accountCurrency)}) i nije menjan.`)
            }
            if (correction?.statement_date !== undefined && patch.statement_date === undefined) {
              remarks.push(`Datum reda izvoda (${srDate(String(line.statement_date).slice(0, 10))}) se razlikuje od datuma stavke `
                + `(${srDate(correction.statement_date)}) i nije menjan.`)
            }
          }
        }
      }
      if (owed) next = { ...next, line_retry: owed }
      // From the grid as it is now, not as it was when the save began.
      const shown = next
      const placed = (list: StatementRow[]) => (saved.alongside
        ? [...list, shown]
        : list.map(r => (r.id === gridId ? shown : r)))
      const after = placed(rowsRef.current)
      setRows(prev => placed(prev))

      // The header's date span, from the rows that are saved. `.select` so a
      // write that matched no log is an error, not a silent success.
      const span = statementSpan(after.filter(r => r.tx_id))
      const { data: logs, error: logErr } = await supabase.from('import_logs')
        .update({ date_from: span.date_from, date_to: span.date_to })
        .eq('id', editing.logId).select('id')
      if (logErr || !logs || logs.length === 0) {
        problems.push(`datumi izvoda nisu ažurirani (${logErr?.message || 'nijedan unos izvoda nije izmenjen'})`)
      }
      if (problems.length > 0 || remarks.length > 0) {
        const head = problems.length > 0
          ? `Stavka je sačuvana, ali ${problems.join('; ')}.${retry ? ' Otvorite stavku ponovo i potvrdite je pre zatvaranja izvoda.' : ''}`
          : 'Stavka je sačuvana.'
        setError([head, ...remarks].join(' '))
      }
      setHistoryVersion(v => v + 1)
      onImported()
    } catch (err: any) {
      // Nothing after the read was written: with a statement line, that line
      // and the statement's dates may still say what they said before. The
      // grid row keeps what this dialog opened on (`line_base`), so
      // confirming it again in the dialog sees the change and corrects them.
      if (!saved.alongside) setRows(prev => prev.map(r => (r.id === gridId ? { ...r, line_base: base } : r)))
      setError(!saved.alongside && before?.statement_line_id
        ? `Stavka je sačuvana, ali ovde nije mogla ponovo da se prikaže: ${err.message}. Red izvoda i datumi izvoda možda nisu ispravljeni — otvorite stavku ponovo i potvrdite je pre zatvaranja izvoda.`
        : `Stavka je sačuvana, ali ovde nije mogla ponovo da se prikaže: ${err.message}. Zatvorite izvod i otvorite ga ponovo.`)
      if (droppedPick && !saved.alongside) setNotice(pickDropped.trim())
    }
  }

  /** Reopen a posted statement: load its rows back into the grid. */
  const startEdit = async (log: any) => {
    const batchId: string | null = log.filing_ref || null
    if (!batchId) {
      setError('Ovaj unos je proknjižen pre nego što su izvodi praćeni kao celina, pa se njegove stavke ne mogu povezati. Izmenite te transakcije pojedinačno.')
      return
    }
    setLoadingStatement(true); setError(''); setNotice('')
    try {
      // Deleted rows are hidden by a restrictive policy, so these come back
      // already filtered. Paged, and ordered by id last so the sort is unique:
      // a statement long enough to cross the row cap would otherwise repeat
      // rows and drop others. See fetchAllPages.
      const [batchTxRows, ptRows] = await Promise.all([
        fetchAllPages<any>((from, to) => supabase.from('transactions').select('*')
          .eq('import_batch_id', batchId)
          .order('transaction_date').order('created_at').order('id').range(from, to)),
        fetchAllPages<any>((from, to) => supabase.from('passthrough').select('*')
          .eq('import_batch_id', batchId)
          .order('transaction_date').order('created_at').order('id').range(from, to)),
      ])
      // The principal and interest legs a credit payment wrote carry the
      // batch too, so the statement delete takes them; they are not lines of
      // the statement and are not put in the grid. See `statementLines`.
      const txRows = statementLines(batchTxRows)
      if (txRows.length === 0 && ptRows.length === 0) {
        setError('Ovaj izvod više nema stavki — obrisane su ili premeštene.')
        setLoadingStatement(false)
        return
      }

      // Which invoice each payment row closed. Without this the link is
      // invisible in the grid and would be dropped on the next save.
      const linkByTx: Record<string, string> = {}
      const splitTx = new Set<string>()
      const txIds = txRows.map(t => t.id)
      if (txIds.length > 0) {
        const { data: links } = await supabase
          .from('invoice_transaction_links')
          .select('invoice_id,transaction_id')
          .in('transaction_id', txIds)
        for (const l of links || []) linkByTx[l.transaction_id] = l.invoice_id

        const { data: splitRows, error: splitErr } = await supabase
          .from('pl_splits').select('source_id')
          .eq('source', 'transaction').in('source_id', txIds)
        if (splitErr) throw splitErr
        for (const sp of splitRows || []) splitTx.add(sp.source_id)

        // An invoice these rows already settled is no longer open, so the
        // picker would not list it. Add it back or the selection reads blank.
        const invIds = Array.from(new Set(Object.values(linkByTx)))
        if (invIds.length > 0) {
          const { data: linked } = await supabase.from('v_invoice_status').select('*').in('id', invIds)
          if (linked && linked.length > 0) {
            setOpenInvoices(prev => {
              const seen = new Set(prev.map(i => i.id))
              return [...prev, ...linked.filter(i => !seen.has(i.id))]
            })
          }
        }
      }

      const loaded = [
        ...txRows.map(t => gridRowOf({
          ...storedRowSeed('transactions', t, {
            partnerName: nameOf(t.partner_id), linkedInvoiceId: linkByTx[t.id] || '', isSplit: splitTx.has(t.id),
          }),
          stored_advance: showsLegacyAdvance(t),
        }, `row_${++rowCounter}`)),
        ...ptRows.map(p => gridRowOf(storedRowSeed('passthrough', p, {
          partnerName: nameOf(p.partner_id), linkedInvoiceId: '', isSplit: false,
        }), `row_${++rowCounter}`)),
      ]

      setRows(loaded)
      setRemovedRows([])
      setExpandedRow(null)
      // A file's name is not a statement number, so it is left out of that
      // box rather than shown there as one.
      const openedNumber = log.import_type === 'bank_statement'
        ? ''
        : String(log.file_name || '').replace(/^Statement #/, '').replace(/^Izvod #/, '').trim()
      setStatementNumber(openedNumber)
      setEditDescription(log.note || '')
      if (log.default_currency) setDefaultCurrency(log.default_currency)
      setEditing({
        logId: log.id,
        batchId,
        // Where these rows came from. A statement out of a bank file keeps
        // the file's name when it is saved again, and is not relabelled as
        // something typed in by hand.
        fromFile: log.import_type === 'bank_statement',
        fileName: log.file_name || null,
        accountId: log.company_account_id ?? null,
        statementNumber: openedNumber,
        fileNumber: txRows.map(t => t.statement_number).find(n => !!n) ?? null,
        label: log.file_name || 'Ručni unos',
      })
      setPartnerSearch({})
    } catch (err: any) {
      setError(`Izvod nije mogao da se otvori: ${err.message}`)
    }
    setLoadingStatement(false)
  }

  // Opened on a statement chosen somewhere else -- today, the bulk import's
  // list of previous imports. The account and the company have to be the
  // log's own before the rows can be loaded, because the editor locks both
  // while a statement is open, and the partners have to be in before the rows
  // can be named. Each pass sets one of those and comes back.
  useEffect(() => {
    if (!pendingEdit) return
    if (company !== pendingEdit.company_id) { setCompany(pendingEdit.company_id); return }
    if (bank !== pendingEdit.bank_id) { setBank(pendingEdit.bank_id); return }
    if (!refsLoaded) return
    const log = pendingEdit
    setPendingEdit(null)
    startEdit(log)
    // `startEdit` is recreated every render and would re-run this on each one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingEdit, company, bank, refsLoaded])

  const validRows = rows.filter(r => r.date && (parseFloat(r.debit) > 0 || parseFloat(r.credit) > 0))
  /** The rows added to a statement being edited: what its Save inserts. */
  const addedRows = rows.filter(r => !r.tx_id && !r.locked)
  const totalDebit = rows.reduce((s, r) => s + (parseFloat(r.debit) || 0), 0)
  const totalCredit = rows.reduce((s, r) => s + (parseFloat(r.credit) || 0), 0)

  // ── What this statement has already spoken for ──────────────────────────
  //
  // Nothing is written until the statement is posted, so until then every row
  // is offered the same open invoices. With three identical invoices open —
  // the same rent, three months — it was easy to tick the same one on two
  // rows and leave the third untouched, and nothing said so.
  //
  // The arithmetic runs in the INVOICE's own currency. A row's payment is the
  // figure typed into it, in the row's currency, and the rate that would
  // convert it is only fetched at post time. Where the two currencies differ
  // the amount is unknown here, and the row is taken to settle the invoice in
  // full — which is what a cross-currency payment against one invoice is.
  const claimRows = useMemo<ClaimRow[]>(() => rows
    .filter(r => r.tx_type === 'invoice_payment' && r.linked_invoice_id && !r.locked)
    .map(r => {
      const inv = openInvoices.find(i => i.id === r.linked_invoice_id)
      const typed = parseFloat(r.debit) || parseFloat(r.credit) || 0
      return {
        id: r.id,
        amount: inv && inv.currency === r.currency && typed > 0 ? typed : Number.POSITIVE_INFINITY,
        invoiceIds: [r.linked_invoice_id],
      }
    }), [rows, openInvoices])

  /** A row id means nothing to a person; its position in the statement does. */
  const claimRowLabel = useCallback((rowId: string) => {
    const idx = rows.findIndex(r => r.id === rowId)
    return idx >= 0 ? `stavka ${idx + 1}` : 'druga stavka'
  }, [rows])

  /**
   * One invoice's remainder, in its own currency, and what the statement has
   * left of it. Read from what the bill holds (`amount - paid_amount`), the
   * same figure the settled/partial rule is decided on.
   */
  const invoiceClaim = useCallback((inv: any, rowId: string) => {
    const remaining = outstandingOwn(inv)
    const free = freeForRow({ id: inv.id, remaining } as OpenInvoice, claimRows, rowId)
    const format = (n: number) => formatMoney(n, inv.currency || 'RSD')
    return { free, notice: claimNotice(free, claimRowLabel, format) }
  }, [claimRows, claimRowLabel])

  /**
   * The leftover on a row that closes one invoice, and what to do with it.
   *
   * An invoice in (or indexed to) a foreign currency is settled at a rate it
   * was not raised at, so in dinars it never lands exactly. Everything is
   * worked out in RSD, the book currency the row and the invoice are both
   * expressed in. See services/currencyDifference.ts.
   *
   * A PREVIEW. The row's own NBS rate is fetched at post time, so here the
   * row is valued at the INVOICE's stored rate for the row's currency (RSD is
   * 1; the invoice's own currency is its exchange_rate; EUR is its eur_rate).
   * The posting recomputes the difference at the row's actual rate. A USD row
   * against a non-USD invoice has no stored rate to preview with.
   */
  const fxFor = useCallback((row: StatementRow) => {
    // A pre-books invoice is previewed as what it will be once booked: its
    // amount at its own date's rates, nothing paid (preBooksAsInvoice).
    const pick = row.tx_type === 'invoice_payment' && isPreBooksPickId(row.linked_invoice_id) ? row.pre_books : null
    const pickBook = pick ? preBooksBooks[preBooksKey(pick)] : null
    const inv = pick
      ? (pickBook ? preBooksAsInvoice(pick, parseFloat(row.debit) > 0, pickBook) : undefined)
      : openInvoices.find(i => i.id === row.linked_invoice_id)
    if (!inv || row.tx_type !== 'invoice_payment') return null
    // An indexed bill books its difference by itself (indexedPayment.ts).
    if (!pick && settlesAsIndexed(inv)) return null
    const own = parseFloat(row.debit) || parseFloat(row.credit) || 0
    if (own <= 0) return null
    const rowCur = row.currency || defaultCurrency
    const rates = invoiceRates(inv)
    if (!rates) return null
    const rowRate = rowCur === 'RSD' ? 1
      : rowCur === (inv.currency || 'RSD') ? rates.exchangeRate
      : rowCur === 'EUR' ? rates.eurRate
      : null
    if (rowRate === null) return null
    const rowParent = { currency: rowCur, exchange_rate: rowRate, eur_rate: rates.eurRate }
    let rowRsd: number
    try { rowRsd = partBookAmounts(own, rowParent).amount_rsd } catch { return null }
    const outstandingRsd = toRsd(outstandingOwn(inv), inv)
    const allocRsd = Math.min(rowRsd, outstandingRsd)
    const difference = differenceFor({
      invoiceShortfall: outstandingRsd - allocRsd,
      paymentUnallocated: rowRsd - allocRsd,
      currency: 'RSD',
      invoiceType: inv.type ?? null,
    })
    let lossOwn = 0
    try { lossOwn = partFromRsd(difference.amount, rowParent).amount } catch { lossOwn = 0 }
    return {
      inv,
      difference,
      // The linked side is the rest of the invoice and belongs in its
      // currency; a surplus is part of this bank line and belongs in the
      // currency the bank moved.
      amountOwn: difference.linksToInvoice ? toOwn(difference.amount, inv) : lossOwn,
      currency: difference.linksToInvoice ? (inv.currency || rowCur) : rowCur,
    }
  }, [openInvoices, defaultCurrency, preBooksBooks])

  const fxScripts = useMemo(() => orderedForDifference(quickFillScripts), [quickFillScripts])

  const getRowSummary = (row: StatementRow) => {
    if (row.tx_type === 'credit_payment') return `🏦 Otplata kredita${row.selected_credit_id ? ' · ' + (credits.find(c => c.id === row.selected_credit_id)?.name || '') : ''}`
    if (row.tx_type === 'passthrough') return `🔄 Prolazna stavka — ${row.pt_direction === 'in' ? 'UPLATA' : 'ISPLATA'}`
    if (row.tx_type === 'invoice_payment') {
      const inv = openInvoices.find(i => i.id === row.linked_invoice_id)
      return `💳 Plaćanje fakture${inv ? ` · ${inv.partner_name}` : ''}`
    }
    if (row.tx_subtype === 'revenue' && effectiveAdvance(row.tx_type, row.tx_subtype, row.is_advance)) return `📥 ${ADVANCE_LABEL}`
    if (row.tx_subtype === 'revenue') return `📥 Prihod${row.revenue_stream ? ` · ${row.revenue_stream}` : ''}`
    const parts = [row.pl_category_name, row.department_name].filter(Boolean)
    return `📤 Trošak${parts.length ? ` · ${parts.join(' / ')}` : ' · nerazvrstano'}`
  }

  /**
   * A row's four stored columns at the NBS rates for its date, memoised per
   * date for the run.
   *
   * Throws RateUnavailableError when NBS has nothing for a date. Refusing to
   * post beats posting a figure that is wrong, which is what a hardcoded
   * fallback rate once did here, leaving no trace.
   */
  const makeBooker = () => {
    const rateCache: Record<string, Promise<BookRates>> = {}
    return async (amount: number, cur: string, date: string): Promise<BookAmounts> => {
      if (!rateCache[date]) rateCache[date] = getBookRates(date)
      let rates: BookRates
      try {
        rates = await rateCache[date]
      } catch (err) {
        delete rateCache[date]
        throw err
      }
      return bookAmounts(amount, cur, rates)
    }
  }

  // ── A statement line that moves a revolving line's balance ────────────────
  //
  // Ported from Mintflow (a486e4a, ac263ba, 9220c79, 02794ee, d89a6d2,
  // 3901898). Two of them, and they are not symmetrical:
  //
  //   A PRINCIPAL REPAYMENT replaces the instalment selector. A revolving line
  //   has no scheduled principal row to tick, so with the whole credit block
  //   behind "an instalment is selected" a repayment was posted as a bank line
  //   that touched nothing, and nothing on screen said so.
  //
  //   A DRAWDOWN is recorded BESIDE the revenue row that already books the
  //   money arriving, never instead of it; one event, two books, each read by
  //   its own reader. The home page draws its "drawn" bars and its balance
  //   from the movements (`homeDebt.ts`); the revenue rows on the loan stream
  //   feed only the "Bez povučenih kredita" figure, which takes the loan out
  //   of income (`homeLedgerFigures.ts`). Neither reads the other's record,
  //   so nothing is counted twice — keep it that way.

  /** The revolving lines, which are the only ones that have movements. */
  const revolvingCredits = useMemo(
    () => credits.filter((c: any) => c.kind === 'revolving'), [credits])

  const isRevolving = (creditId: string) =>
    !!creditId && revolvingCredits.some((c: any) => c.id === creditId)

  /** Does this row pay a revolving line's principal rather than an instalment? */
  const paysPrincipal = (row: StatementRow) =>
    row.tx_type === 'credit_payment'
    && row.credit_leg === 'principal'
    && isRevolving(row.selected_credit_id)

  /** Is this inflow marked as drawn on a revolving line? */
  const drawsOnLine = (row: StatementRow) =>
    row.tx_type === 'direct' && row.tx_subtype === 'revenue'
    && row.revenue_stream === REVENUE_STREAM.loans
    && isRevolving(row.drawdown_credit_id)

  /** A row's position in the statement, which is how a person finds it. */
  const rowLabel = (row: StatementRow) => {
    const idx = rows.findIndex(r => r.id === row.id)
    return idx >= 0 ? `Stavka ${idx + 1}` : 'Stavka'
  }

  /**
   * The rows paying an invoice indexed to another currency, asked before the
   * first write: the rate on each row's date (never guessed) and the
   * currency-difference template. The sentence that refuses the first row
   * missing either, or ''. A row refused here is never linked without its
   * difference (services/indexedPayment.ts).
   */
  const indexedRefusal = async (
    list: StatementRow[],
    rates: (inv: any, cur: string, date: string) => Promise<PaymentRates>,
    nothing: string,
  ): Promise<string> => {
    for (const row of list) {
      // A row still owing its link (an earlier try booked it) is weighed by
      // the link it owes; a new one by the invoice it pays.
      const owed = row.link_owed
      const invoiceId = owed?.invoice_id || (row.tx_type === 'invoice_payment' ? row.linked_invoice_id : '')
      if (!invoiceId) continue
      const inv = openInvoices.find(i => i.id === invoiceId)
      if (!settlesAsIndexed(inv)) continue
      const date = owed?.date || row.date
      const script = quickFillScripts.find(sc => sc.id === row.fx_script_id) || findCurrencyDifference(quickFillScripts)
      if (!script) return `${rowLabel(row)}: ${templateRefusal(inv)} ${nothing}`
      try {
        await rates(inv, owed?.currency || row.currency || defaultCurrency, date)
      } catch (err) {
        return `${rowLabel(row)}: ${rateRefusal(inv, date, err)} ${nothing}`
      }
    }
    return ''
  }
  /** The payment-date rates of an indexed invoice, memoised for one run. */
  const makeIndexedRates = () => {
    const cache: Record<string, PaymentRates> = {}
    return async (inv: any, cur: string, date: string): Promise<PaymentRates> => {
      const key = `${inv.index_currency}|${inv.currency}|${cur}|${date}`
      if (!cache[key]) cache[key] = await paymentDateRates(inv, cur, date)
      return cache[key]
    }
  }

  const creditName = (creditId: string) =>
    credits.find((c: any) => c.id === creditId)?.name || 'kredit'

  /**
   * The movement this row would record, in the LINE's own currency, or why
   * there is none and why it cannot be priced.
   *
   * ── A movement is always in the line's currency ─────────────────────────
   *
   * The bank line is booked first, at its date's rates, and the line's share
   * of it is read off those book columns by the same rule an instalment is
   * paid by (`payableInCreditCurrency`): the dinar figure for a dinar line,
   * the euro figure for a euro one. A euro bank line against a dinar line
   * moves the line by dinars; the euro figure is never written as the line's.
   * A line in a currency the books cannot price is refused by name.
   */
  const movementFor = async (
    row: StatementRow,
    bookRow: (amount: number, cur: string, date: string) => Promise<BookAmounts>,
  ): Promise<{ movement: CreditMovement & { credit_id: string } } | { message: string } | null> => {
    const repays = paysPrincipal(row)
    const creditId = repays ? row.selected_credit_id : (drawsOnLine(row) ? row.drawdown_credit_id : '')
    if (!creditId) return null

    // Which way the money went is the movement's kind, so it has to agree:
    // a repayment leaves the account, a drawdown arrives on it.
    const out = parseFloat(row.debit) > 0
    if (repays && !out) return { message: 'povraćaj glavnice je isplata sa računa, a ova stavka je uplata.' }
    if (!repays && out) return { message: 'povlačenje sa revolving linije je uplata na račun, a ova stavka je isplata.' }

    const theCredit = credits.find((c: any) => c.id === creditId)
    const own = out ? parseFloat(row.debit) : parseFloat(row.credit)
    const rowBook = await bookRow(own, row.currency || defaultCurrency, row.date)
    let amount: number
    try {
      amount = payableInCreditCurrency(
        checkCreditCurrency(theCredit?.currency, theCredit?.name), rowBook)
    } catch (err: any) {
      return { message: `${err.message}.` }
    }
    return {
      movement: {
        credit_id: creditId,
        moved_on: row.date,
        kind: repays ? 'repay' : 'draw',
        amount: Math.round(amount * 100) / 100,
      },
    }
  }

  /**
   * Close the credit if nothing of it is still owed — through the one rule.
   *
   * This file used to carry its own copy: "no outstanding instalment, so
   * close it". That is right for an annuity, whose schedule is the bank's and
   * ends, and wrong for a revolving facility, which may be drawn again
   * tomorrow and whose interest schedule stops the moment it is closed.
   * `closeCreditIfSettled` knows the difference.
   *
   * A failure is SAID, not thrown. In Mintflow it stopped the post; here a
   * throw inside the write loop takes back the whole statement, and the
   * instalment that was paid is not a reason to unpost every other line. So
   * the sentence goes into `notes`, which keep the finished screen open.
   */
  const closeTheCredit = async (creditId: string, notes: string[]) => {
    const { error: closeErr } = await closeCreditIfSettled(creditId)
    if (closeErr) {
      notes.push(
        `${creditName(creditId)}: plaćanje je proknjiženo, ali kredit nije mogao da se zatvori: ${closeErr.message}`)
    }
  }

  /** The movements already on file for a line, paged — the read `refuseMovement` is weighed against. */
  const movementsOf = (creditId: string) => fetchAllPages<CreditMovement>((from, to) =>
    supabase.from('credit_movements')
      .select('id, moved_on, kind, amount')
      .eq('credit_id', creditId)
      .order('moved_on').order('id')
      .range(from, to))

  /** The partner a row names, looked up or created. */
  const resolvePartnerId = async (row: StatementRow): Promise<string | null> => {
    if (row.partner_id) return row.partner_id
    const name = row.partner_name.trim()
    if (!name) return null
    const { data: existing } = await supabase.from('partners').select('id').ilike('name', name).single()
    if (existing) return existing.id
    const { data: created } = await supabase.from('partners').insert({ name }).select().single()
    return created?.id ?? null
  }

  /** Set an invoice's status from everything currently allocated against it. */
  const refreshInvoiceStatus = async (invoiceId: string) => {
    // The view, not the table: it carries the bill's credit notes and what an
    // advance invoice or a paid proforma already closed of it (20261125100000).
    const { data: inv } = await supabase.from('v_invoice_status')
      .select('amount, amount_rsd, advance_deducted, adjustments, advance_used').eq('id', invoiceId).maybeSingle()
    if (!inv) return
    const { data: allocations } = await supabase.from('invoice_transaction_links')
      .select('allocated_amount').eq('invoice_id', invoiceId)
    const total = (allocations || []).reduce((s: number, r: any) => s + (r.allocated_amount || 0), 0)
    await supabase.from('invoices').update({
      status: invoiceStatus(total, owedAmount(inv), inv.amount_rsd, inv.advance_deducted),
    }).eq('id', invoiceId)
  }

  /**
   * What the row is, in the columns that decide it: an advance is a direct
   * revenue receipt with no P&L; an invoice payment carries its invoice's
   * side, so the cash line reads a receipt as an inflow. See
   * services/advanceReceipt.ts.
   */
  /** Which way a statement row's money went: debit out (expense), credit in (revenue). */
  const rowSide = (row: StatementRow): PaymentSide | null =>
    parseFloat(row.debit) > 0 ? 'expense' : parseFloat(row.credit) > 0 ? 'revenue' : null
  /** The row's amount on that side. */
  const rowMoney = (row: StatementRow, side: PaymentSide): number =>
    (side === 'revenue' ? parseFloat(row.credit) : parseFloat(row.debit)) || 0

  /**
   * Money released to a supplier with no proforma: the proforma is PROPOSED
   * here and written only when the payment is saved (a cancelled payment
   * leaves nothing payable behind). Until then it stands in the list of open
   * documents under a placeholder id.
   */
  const makeProformaFrom = async (row: StatementRow, advance?: any) => {
    // A receipt (credit) makes the customer's proforma, a payment out the
    // supplier's; an advance invoice paid from the row must be on that side.
    let side: PaymentSide = rowSide(row) || 'expense'
    if (advance) {
      const decided = advanceProformaSide(advance, rowSide(row))
      if (!decided.ok) { setProformaWhy(prev => ({ ...prev, [row.id]: decided.why })); return }
      side = decided.side
      const why = advancePaymentProblem(rowMoney(row, side),
        { invoice_number: advance.invoice_number, amount: Number(advance.amount) || 0, currency: advance.currency }, row.currency || defaultCurrency)
      if (why) { setProformaWhy(prev => ({ ...prev, [row.id]: why })); return }
    }
    let eurRate: number | null = null
    try { eurRate = (await getBookRates(row.date)).eurRate } catch { eurRate = null }
    const made = proformaFromPayment({
      companyId: company || null, partnerId: advance?.partner_id || row.partner_id, date: row.date,
      side,
      amount: rowMoney(row, side), currency: row.currency || defaultCurrency,
      accountNumber: row.account_number || null, description: row.description || null, eurRate,
      forAdvance: advance ? (advance.invoice_number || 'bez broja') : null,
    })
    if (!made.ok) { setProformaWhy(prev => ({ ...prev, [row.id]: made.why })); return }
    const id = `pending-${row.id}`
    const r = made.row as any
    setPendingProformas(prev => ({ ...prev, [row.id]: made.row }))
    setOpenInvoices(prev => [...prev.filter(i => i.id !== id), {
      ...r, id, invoice_number: 'Novi predračun', partner_name: row.partner_name,
      paid_amount: 0, remaining_rsd: r.amount_rsd, remaining_eur: r.amount_eur, calculated_status: 'unpaid',
      advance_deducted: 0, adjustments: 0, advance_used: 0,
    }])
    setPendingAdvance(prev => {
      const next = { ...prev }
      if (advance) next[row.id] = { id: advance.id, amount: Number(advance.amount) || 0, invoice_number: advance.invoice_number }
      else delete next[row.id]
      return next
    })
    setProformaWhy(prev => ({ ...prev, [row.id]: '' }))
    updateRow(row.id, { linked_invoice_id: id })
  }

  const shapeOf = (row: StatementRow) => receiptShape({
    type: row.tx_type,
    subtype: row.tx_subtype,
    isAdvance: row.is_advance,
    bankSide: parseFloat(row.debit) > 0 ? 'expense' : 'revenue',
    invoiceType: openInvoices.find(i => i.id === row.linked_invoice_id)?.type ?? null,
  })

  /** The first advance among `list` that cannot be saved, said with its line. */
  const advanceProblem = (list: StatementRow[]): string | null => {
    for (const row of list) {
      const why = whyAdvanceNotSavable({
        type: row.tx_type, subtype: row.tx_subtype, isAdvance: row.is_advance,
        projectId: projectIdFromInput(row.project_id),
        splitLines: row.pl_splits.length + (row.stored_split ? 1 : 0),
      })
      if (why) return `Stavka ${row.date} ${row.description || ''}: ${why}`
    }
    return null
  }

  /**
   * The company account this statement goes on, or why it cannot be posted
   * (services/statementAccount.ts): the account chosen among the bank's, in
   * the statement's currency. A bank with no account in Settings posts as
   * before, with no statement lines. Only the company's own banks are
   * offered and its own accounts read, so an account linked to another
   * company's bank is never taken (controller's ruling).
   */
  const statementTarget = (): StatementTarget => {
    if (!company || !bank) return { account: null, why: null }
    if (accountsError) return { account: null, why: withStop(accountsError) }
    // *(plan wording, Task 4)*
    if (accountsFor !== company) return { account: null, why: 'Računi firme se još učitavaju.' }
    return chooseStatementAccount({
      accounts: companyAccounts.filter(a => a.company_id === company),
      banks: banks.map((b: any) => ({ id: b.id, name: b.name })),
      bankId: bank,
      chosenId: chosenAccountId,
      currencies: [defaultCurrency],
      halcomOwnAccounts: null,
    })
  }
  /** Where these rows stand in the grid, counted as a person counts them. */
  const positionsOf = (list: StatementRow[]): number[] => list.map(r => rows.indexOf(r) + 1)
  /** A row as its statement line holds it: the bank's sign, from the two boxes. */
  const bankAmountOf = (row: { debit?: string; credit?: string }): number => {
    const line = rowLine(row)
    return signedBankAmount(line.debit, line.credit)
  }

  const handlePost = async () => {
    if (busy.current) return
    busy.current = true
    try { await postStatement() } finally { busy.current = false }
  }

  const postStatement = async () => {
    if (!company || !bank) { setError('Izaberite firmu i banku.'); return }
    {
      const why = advanceProblem(validRows)
      if (why) { setError(`${why} Ništa nije sačuvano.`); return }
    }
    if (validRows.length === 0) { setError('Dodajte bar jednu stavku sa datumom i iznosom.'); return }
    const preBooks = preBooksPicksOf(validRows)
    if (preBooks.why) { setError(preBooks.why); return }
    // The account the statement goes on, and every row in its currency,
    // before anything is written.
    const target = statementTarget()
    if (target.why) { setError(`${target.why} Ništa nije sačuvano.`); return }
    if (target.account) {
      const why = rowCurrencyProblem(validRows.map(r => ({ currency: r.currency || defaultCurrency })), positionsOf(validRows), target.account)
      if (why) { setError(`${why} Ništa nije sačuvano.`); return }
    }

    // ── The silent no-op, closed ──────────────────────────────────────────
    //
    // A credit payment that names a credit and pays NEITHER an instalment nor
    // a principal repayment is refused here, by name, before the first write.
    // Until now it was written as an ordinary bank line, the credit was not
    // touched, and nothing on screen said so (Mintflow a486e4a).
    const paysNothing = validRows.find(r =>
      r.tx_type === 'credit_payment'
      && r.selected_credit_id
      && r.selected_installment_ids.length === 0
      && !paysPrincipal(r))
    if (paysNothing) {
      setError(
        `${rowLabel(paysNothing)} navodi kredit ${creditName(paysNothing.selected_credit_id)} i ništa na njemu ne plaća: `
        + `nije izabrana nijedna rata${isRevolving(paysNothing.selected_credit_id)
          ? ' i nije označena kao povraćaj glavnice'
          : ''}. `
        + 'Ništa nije sačuvano.')
      return
    }

    setPosting(true); setError('')
    // Every write below can succeed while the result is still not what the
    // rows promised. Collected as they go, checked once at the end.
    const settlementExpectations: Expectation[] = []
    /**
     * What the post leaves the owner to act on: a recorded movement that left
     * a stale schedule standing or a month at its old price, a credit payment
     * that settled nothing, a credit that could not be closed. Each keeps the
     * finished screen open (Mintflow ac263ba).
     */
    const movementNotes: string[] = []
    /**
     * What a recorded movement WROTE: rows now in Budžet i prognoza and
     * Novčani tok. A separate list, because a count asks nothing and rides
     * the screen that closes by itself (Mintflow 02794ee).
     */
    const scheduleWrote: string[] = []
    /** Credit-payment rows whose instalments were all settled already. */
    const paidNothing: string[] = []
    /** The lines a movement of this post was recorded on, and its schedule rewritten. */
    const linesMoved: string[] = []

    const bookRow = makeBooker()

    // The credit legs' headings, before the first write: a statement with a
    // credit payment and no system category for it is refused whole.
    let creditHeads: CreditLegs | null = null
    if (validRows.some(r => r.tx_type === 'credit_payment' && (r.selected_installment_ids.length > 0 || paysPrincipal(r)))) {
      try {
        creditHeads = creditLegsFrom(systemCategories.map)
      } catch (err: any) {
        setError(`${err.message} Ništa nije sačuvano.`)
        setPosting(false)
        return
      }
    }

    // An advance invoice paid from a row: the row may have changed since.
    for (const row of validRows) {
      const adv = row.linked_invoice_id.startsWith('pending-') ? pendingAdvance[row.id] : undefined
      if (!adv) continue
      const why = advancePaymentProblem(rowMoney(row, rowSide(row) || 'expense'), { ...adv, currency: row.currency || defaultCurrency }, row.currency || defaultCurrency)
      if (why) { setError(`Stavka ${row.date}: ${why} Ništa nije sačuvano.`); setPosting(false); return }
    }

    // Pre-flight: check every rate BEFORE the first write, so a statement
    // cannot end up half in the database and half not.
    try {
      for (const row of validRows) {
        const { amount } = rowAmount(row)
        await bookRow(amount, row.currency || defaultCurrency, row.date)
        if (row.tx_type === 'credit_payment' && row.selected_installment_ids.length > 0) {
          const credit = credits.find((c: any) => c.id === row.selected_credit_id)
          checkCreditCurrency(credit?.currency, credit?.name)
        }
      }
      // A pre-books invoice is booked at the rates of its own date.
      for (const { candidate } of preBooks.picks) {
        if (candidate.issueDate) await bookRow(candidate.amount, candidate.currency, candidate.issueDate)
      }
    } catch (err: any) {
      setError(`${err.message}. Ništa nije sačuvano.`)
      setPosting(false)
      return
    }
    const indexedRatesFor = makeIndexedRates()
    {
      const why = await indexedRefusal(validRows, indexedRatesFor, 'Ništa nije sačuvano.')
      if (why) { setError(why); setPosting(false); return }
    }

    // ── The movements this statement would record, weighed first ──────────
    //
    // `recordCreditMovement` asks `refuseMovement` again against what the
    // database holds at the moment it writes, and it stays the only write
    // path. This asks the SAME pure function before the first booking,
    // because a movement refused halfway through the loop would stop the post
    // — and the limit with it (Mintflow 3901898): a draw over the limit found
    // only at write time would have the earlier lines and the draw's own
    // revenue row written before it was refused.
    //
    // Each movement is weighed against the line's file PLUS the rows before
    // it in this same statement, in date order, so two repayments that each
    // fit alone and do not fit together are caught here.
    const planned: { row: StatementRow; movement: CreditMovement & { credit_id: string } }[] = []
    /**
     * The line whose ledger is being read, while it is. Everything else in the
     * try below can throw too -- the rates a movement is converted at above
     * all -- and the catch says which it was instead of calling every fault a
     * failed read.
     */
    let readingLine: string | null = null
    try {
      const asked: { row: StatementRow; movement: CreditMovement & { credit_id: string } }[] = []
      for (const row of validRows) {
        const got = await movementFor(row, bookRow)
        if (!got) continue
        if ('message' in got) {
          setError(`${rowLabel(row)}: ${got.message} Ništa nije sačuvano.`)
          setPosting(false)
          return
        }
        asked.push({ row, movement: got.movement })
      }
      // Date order, then the grid's: a statement typed out of order is
      // weighed as the money moved, which is how the ledger will hold it.
      const inOrder = asked
        .map((p, i) => ({ ...p, i }))
        .sort((a, b) => (a.movement.moved_on < b.movement.moved_on ? -1 : a.movement.moved_on > b.movement.moved_on ? 1 : a.i - b.i))
      const ledger: Record<string, CreditMovement[]> = {}
      const today = new Date().toISOString().slice(0, 10)
      const duplicates: string[] = []
      for (const { row, movement } of inOrder) {
        const theCredit = credits.find((c: any) => c.id === movement.credit_id)
        if (!ledger[movement.credit_id]) {
          readingLine = movement.credit_id
          ledger[movement.credit_id] = await movementsOf(movement.credit_id)
          readingLine = null
          // ── A principal with no movement behind it (Ruling R14) ─────────
          //
          // Asked of the ledger as READ, before this statement's own rows are
          // added to it: the mirror would overwrite that principal with this
          // statement's first movement, and the line would lose it unsaid.
          const unopened = refuseUnopenedLine(theCredit || {}, ledger[movement.credit_id])
          if (unopened) {
            setError(`${rowLabel(row)}: ${unopened} Ništa nije sačuvano.`)
            setPosting(false)
            return
          }
        }
        const refused = refuseMovement(movement, ledger[movement.credit_id], {
          drawnOn: theCredit?.disbursement_date,
          maturity: theCredit?.maturity_date,
          today,
          limit: theCredit?.credit_limit == null ? null : Number(theCredit.credit_limit),
          name: theCredit?.name ?? undefined,
          currency: theCredit?.currency ?? undefined,
        })
        if (refused) {
          setError(`${rowLabel(row)}, ${creditName(movement.credit_id)}: ${refused} Ništa nije sačuvano.`)
          setPosting(false)
          return
        }
        const same = identicalMovements(movement, ledger[movement.credit_id])
        if (same.length > 0) {
          duplicates.push(
            `${rowLabel(row)}: ${creditName(movement.credit_id)} već ima `
            + `${same.length === 1 ? 'kretanje' : `${same.length} kretanja`} od `
            + `${fmtMoney(Number(movement.amount), theCredit?.currency || 'RSD')} `
            + `(${movement.kind === 'draw' ? 'povlačenje' : 'povraćaj glavnice'}) na dan ${fmtDate(movement.moved_on)}`)
        }
        ledger[movement.credit_id] = [...ledger[movement.credit_id], movement]
        planned.push({ row, movement })
      }

      // ── A duplicate is a QUESTION, not a refusal ────────────────────────
      //
      // A line may legitimately be drawn twice for the same sum on one day, so
      // this cannot be a rule. It can only be asked in the moment before the
      // row is written, because afterwards nothing about it reads as wrong:
      // both rows are individually legitimate and the balance has simply
      // moved twice. Pressing Proknjiži again with the same plan is the answer.
      const signature = JSON.stringify(planned.map(p => p.movement))
      if (duplicates.length > 0 && acknowledgedDuplicates.current !== signature) {
        acknowledgedDuplicates.current = signature
        setError(`${duplicates.join(' ')} Ništa nije sačuvano — pritisnite „Proknjiži“ ponovo da ${duplicates.length === 1 ? 'ga' : 'ih'} ipak upišete.`)
        setPosting(false)
        return
      }
    } catch (err: any) {
      const why = withoutStop(err?.message || String(err))
      setError(readingLine
        ? `Kretanja linije ${creditName(readingLine)} nisu mogla da se pročitaju, pa ništa nije sačuvano: ${why}.`
        : `${why}. Ništa nije sačuvano.`)
      setPosting(false)
      return
    }
    const movementOfRow = (row: StatementRow) => planned.find(p => p.row.id === row.id)?.movement

    // Idempotency: every source row gets a fingerprint. Re-importing the same
    // statement produces the same fingerprints and the database rejects it
    // (unique index) instead of creating duplicates. See
    // 20260826100000_import_idempotency.sql. Taken in a pass of their own,
    // before anything is written: the statement's lines are keyed by them.
    const importBatchId = crypto.randomUUID()
    const hashes: string[] = []
    for (let rowIndex = 0; rowIndex < validRows.length; rowIndex++) {
      const row = validRows[rowIndex]
      hashes.push(await importRowHash([
        company, bank, statementNumber, rowIndex,
        row.date, row.debit, row.credit, row.currency || defaultCurrency,
        row.description, row.reference_number, row.account_number,
      ]))
    }
    let skippedDuplicates = 0

    // ── The statement's lines, before any booking ─────────────────────────
    //
    // A line for every row on the account, so each booking below can point
    // at its line. Its key is the row's fingerprint, unique per account: a
    // post tried again (after a failure, or a second click) is answered the
    // line the first try wrote instead of writing a second one. A row
    // already booked has its line from the post that booked it (or was
    // booked before lines existed) and gets none. Refused, nothing is booked.
    const lineIdOf: Record<string, string> = {}
    let linesInserted = 0
    /** Lines this post sent that were already on the account (answered, perhaps taken over). */
    let linesAnswered = 0
    if (target.account) {
      try {
        const existing = await existingImportHashes(supabase as any, hashes)
        const lineRows = validRows.map((row, i) => ({ row, hash: hashes[i] }))
          .filter(({ row, hash }) => !existing.has(hash) && bankAmountOf(row) !== 0)
        if (lineRows.length > 0) {
          const { ids, inserted } = await recordStatement(supabase as any, target.account.id, importBatchId,
            lineRows.map(({ row, hash }) => ({
              key: hash,
              statementNumber: statementNumber || null,
              date: row.date,
              amount: bankAmountOf(row),
            })))
          lineRows.forEach(({ hash }, i) => { lineIdOf[hash] = ids[i] })
          linesInserted = inserted
          linesAnswered = lineRows.length - inserted
        }
      } catch (err: any) {
        setError(`${STATEMENT_ACCOUNT_TEXT.linesFailed(withoutStop(err?.message || String(err)))} Ništa nije sačuvano.`)
        setPosting(false)
        return
      }
    }
    /** The line a row's booking points at, spread into its insert; nothing when it has none. */
    const lineLink = (hash: string) => lineIdOf[hash] ? { statement_line_id: lineIdOf[hash] } : {}

    /** Bookings of this post written so far: what a failure has to take back. */
    let bookingsWritten = 0
    /** Currency differences written so far: they carry no batch, so a failure cannot take them back. */
    let fxWritten = 0

    /**
     * The statement record of this batch (`import_logs`): what the history
     * lists, "Izmeni" reopens and "Obriši izvod" deletes. The database's
     * message when it was refused, else null.
     */
    const writeRecord = async (rowCount: number, note: string): Promise<string | null> => {
      const span = statementSpan(validRows)
      try {
        const { error: logErr } = await supabase.from('import_logs').insert({
          company_id: company,
          bank_id: bank,
          import_type: 'manual_statement',
          file_name: statementLabel(statementNumber),
          date_from: span.date_from,
          date_to: span.date_to,
          row_count: rowCount,
          default_currency: defaultCurrency,
          note,
          filing_ref: importBatchId,
          ...(target.account ? { company_account_id: target.account.id } : {}),
        })
        return logErr ? (logErr.message || String(logErr)) : null
      } catch (err: any) {
        return err?.message || String(err)
      }
    }

    /**
     * Takes back what this post wrote on an account when it cannot finish
     * (controller's ruling): its bookings by the statement delete, then its
     * lines, so no line is left in a batch no statement record names. What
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
      // A post on no account wrote no line: nothing to give up (as BulkImport).
      if (target.account) {
        const { error: abandonErr } = await supabase.rpc('abandon_statement_batch', { p_batch: importBatchId })
        if (abandonErr) problems.push(withStop(abandonErr.message || String(abandonErr)))
      }
      return problems
    }
    /** Why the post stopped, and what of it is left. *(plan wording, Task 4; this dialog's ending)* */
    const stopped = (reason: string, problems: string[]): string =>
      `Knjiženje je prekinuto: ${withoutStop(reason)}. `
      + (problems.length > 0 ? `Već upisano nije moglo da se ukloni: ${problems.join(' ')}` : '')
      + (fxWritten > 0 ? `${problems.length > 0 ? ' ' : ''}Upisana kursna razlika (${fxWritten}) nije uklonjena — obrišite je na strani Transakcije.` : '')
      + (problems.length === 0 && fxWritten === 0 ? 'Ništa nije sačuvano.' : '')
    /**
     * A post that stopped, on an account or not (as BulkImport: final review
     * M4). When what it wrote could not all be
     * taken back (the statement delete is the administrator's and the
     * owner's; an administrative assistant's post is refused it), the batch
     * is recorded anyway, so it shows in the history and an administrator or
     * owner can delete it with "Obriši izvod": a record too many can be
     * deleted, one too few cannot (controller's ruling).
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
      setError(message)
    }

    // Every pre-books invoice the rows close is booked before the first
    // payment is written: a refusal leaves no payment behind, and one booked
    // in an earlier attempt is not booked again (services/sef/preBooksPick.ts).
    let preBooksIds: Record<string, string> = {}
    if (preBooks.picks.length > 0) {
      try {
        preBooksIds = await bookPreBooksPicks(supabase as any, preBooks.picks, preBooksBooked.current, bookRow, booksStart as string)
      } catch (err: any) {
        await failAndRecord(problems => [err.message, ...problems].join(' '))
        setPosting(false)
        return
      }
    }

    /**
     * A movement on a revolving line, beside the bank line that carries it,
     * through the one write path.
     *
     * Refused, it stops the post and the post is taken back, the bank line
     * with it. RECORDED, with only the schedule rewrite failed (`recorded`,
     * Mintflow 3901898), it does not: the money moved, the movement says so,
     * and the leg beside it must be booked too. The sentence — "do not enter
     * it again", and where to make the schedule — keeps the finished screen
     * open instead.
     */
    const moveLine = async (row: StatementRow, movement: CreditMovement & { credit_id: string }, txId: string | null) => {
      const name = creditName(movement.credit_id)
      // `outcome`, not `done`: that name is the finished screen's state.
      const outcome = await recordCreditMovement(supabase, { ...movement, transaction_id: txId })
      if (!outcome.ok) {
        if (!outcome.recorded) throw new Error(`${rowLabel(row)}, ${name}: ${outcome.message}`)
        linesMoved.push(name)
        movementNotes.push(`${rowLabel(row)}, ${name}: ${outcome.message}`)
        return
      }
      linesMoved.push(name)
      // Two channels on purpose: a note keeps the finished screen open, and a
      // count of rows written asks nothing of anybody.
      sayWhatTheScheduleDid(movementNotes, name, outcome)
      sayWhatTheScheduleWrote(scheduleWrote, name, outcome)
    }
    /**
     * ── The movements are recorded after the bank lines, in date order ────
     *
     * The pre-flight weighed them in the order the money moved, and they are
     * written in that same order, so the database is asked exactly what the
     * pre-flight answered: a repayment typed above the drawdown that funds it
     * would otherwise reach `recordCreditMovement` first and be refused there,
     * against a ledger the pre-flight had already let it into. Each row's job
     * is queued when its bank line is written; a row skipped as already
     * imported queues none, and records no movement a second time.
     */
    const movementJobs: Record<string, () => Promise<void>> = {}

    try {
      for (let rowIndex = 0; rowIndex < validRows.length; rowIndex++) {
        let row = validRows[rowIndex]
        let madeProformaId: string | null = null
        // Booked above; from here on the row closes that invoice like any other.
        const rowPreBooks = preBooksPickOf(row)
        if (rowPreBooks && preBooksIds[row.id]) row = { ...row, linked_invoice_id: preBooksIds[row.id] }
        const importHash = hashes[rowIndex]
        const isExpense = parseFloat(row.debit) > 0
        const amount = isExpense ? parseFloat(row.debit) : parseFloat(row.credit)
        const cur = row.currency || defaultCurrency
        const rowBook = await bookRow(amount, cur, row.date)

        const partnerId: string | null = await resolvePartnerId(row)

        if (row.tx_type === 'passthrough') {
          const { error: ptErr } = await supabase.from('passthrough').insert({
            import_hash: importHash, import_batch_id: importBatchId,
            company_id: company, bank_id: bank, partner_id: partnerId,
            transaction_date: row.date, direction: row.pt_direction,
            period_month: row.pt_period || null,
            currency: cur, amount, ...rowBook,
            note: row.note || row.description || null,
            account_number: row.account_number || null,
            model: row.model || null, reference_number: row.reference_number || null,
            status: 'unpaired',
            ...lineLink(importHash),
          })
          if (ptErr) {
            if (ptErr.code === '23505') { skippedDuplicates++; continue }
            throw ptErr
          }
          bookingsWritten++
          continue
        }

        const isDirectWithPL = row.tx_type === 'direct'
        // Only a direct row has a P&L of its own to put on a project, and a
        // split row's projects are on its lines.
        const rowProjectId = isDirectWithPL && row.pl_splits.length === 0 && !row.stored_split
          ? projectIdFromInput(row.project_id) : null

        // Advance, P&L, and which way an invoice payment moves cash — one
        // rule for every dialog (services/advanceReceipt.ts). Pure.
        const shape = shapeOf(row)
        // Money that came in, booked as an expense, is a refund: stored with a
        // minus so it reduces the expense it is filed under
        // (services/refund.ts). An advance never is one. `amount` and
        // `rowBook` above stay the line's magnitudes — the rates were asked
        // with them, and the credit, invoice and currency-difference paths
        // below read them. Only what this row writes to `transactions` and
        // `pl_splits` is signed.
        const sign = shape.is_advance ? 1 : bookedSign(rowLine(row), row.tx_type, row.tx_subtype)
        const isRefund = sign === -1
        const bookedAmount = booked(amount, sign) as number
        const bookedBook = bookedAmounts(rowBook, sign)
        // The split is the row's own amount in parts, all three figures signed
        // together (the last line is the remainder, so a parent with one
        // figure positive would not add up). Lines are typed as magnitudes and
        // carry the row's sign and its one-time rule (refundSplitLines); a
        // non-refund passes its own lines through.
        const splitParent = { amount: bookedAmount, currency: cur, ...bookedBook }
        const splitLines = refundSplitLines(row.pl_splits, sign)

        // Refused before the row is written rather than after. A statement
        // posts many rows in a loop, and a split that cannot be stored would
        // otherwise leave this line booked as one expense while every line
        // before it went in correctly — a mess to find and worse to undo.
        const whyThisSplit = isDirectWithPL
          ? whySplitNotSavable(splitParent, splitLines)
          : null
        if (whyThisSplit) {
          throw new Error(`Stavka ${row.date} ${row.description || ''}: ${whyThisSplit}`)
        }

        const { data: newTx, error: txErr } = await supabase.from('transactions').insert({
          import_hash: importHash, import_batch_id: importBatchId,
          company_id: company, bank_id: bank, partner_id: partnerId,
          transaction_date: row.date, statement_number: statementNumber || null,
          type: row.tx_type, tx_subtype: shape.tx_subtype, is_advance: shape.is_advance,
          currency: cur, amount: bookedAmount, ...bookedBook,
          pl_impact: shape.pl_impact,
          pl_category: isDirectWithPL ? (row.pl_category_name || null) : null,
          pl_subcategory: isDirectWithPL ? (row.pl_subcategory_name || null) : null,
          department: isDirectWithPL ? (row.department_name || null) : null,
          // No longer part of a transaction: null, so an edited row never
          // keeps an old value there.
          dept_subcategory: null,
          expense_description: null,
          revenue_stream: isDirectWithPL ? (row.revenue_stream || null) : null,
          project_id: rowProjectId,
          // A refund is one-time and is never carried into a future month
          // (D2). Everything else keeps exactly the fields it had.
          ...(isRefund ? REFUND_CASH_FLOW : {
            cf_type: isDirectWithPL && row.tx_subtype === 'expense' ? (row.cf_type || null) : null,
            cf_frequency: row.cf_type === 'recurring' ? row.cf_frequency : null,
            cf_next_month_est: row.cf_type === 'recurring' ? (row.cf_next_month_est ? parseFloat(row.cf_next_month_est) : (parseFloat(row.debit) || null)) : null,
          }),
          account_number: row.account_number || null,
          model: row.model || null, reference_number: row.reference_number || null,
          note: row.note || row.description || null, status: 'posted',
          ...lineLink(importHash),
        }).select().single()

        if (txErr) {
          // 23505 = unique violation on import_hash -> already imported before
          if (txErr.code === '23505') { skippedDuplicates++; continue }
          throw txErr
        }
        bookingsWritten++

        // ── The split, once the row has an id to belong to ──────────────
        //
        // Thrown rather than reported: a statement posts in a loop, and a
        // line whose split failed is a line booked as one expense among
        // dozens booked correctly. Stopping names it; carrying on hides it.
        if (isDirectWithPL && row.pl_splits.length > 0 && newTx?.id) {
          const outcome = await saveSplits(
            supabase, 'transaction', newTx.id, splitParent, splitLines)
          if (!outcome.ok) throw new Error(`Stavka ${row.date}: ${outcome.message}`)
        }

        // ── A drawdown, recorded BESIDE the row above ───────────────────
        //
        // The transaction just written IS the money arriving, booked as
        // revenue on the loan stream, and it is left exactly as it was. The
        // home page draws its "drawn" bars and its balance from the movement
        // (`homeDebt.ts`); the revenue row feeds only the "Bez povučenih
        // kredita" figure. One event, two books, each with its own reader.
        // Queued, and recorded after the loop in date order (see
        // `movementJobs`).
        const thisRow = row
        const txId: string | null = newTx?.id ?? null
        const drawn = drawsOnLine(row) ? movementOfRow(row) : undefined
        if (drawn) movementJobs[row.id] = () => moveLine(thisRow, drawn, txId)

        if (row.tx_type === 'credit_payment' && (row.selected_installment_ids.length > 0 || paysPrincipal(row))) {
          const credit = credits.find((c: any) => c.id === row.selected_credit_id)
          const theCreditName = credit?.name || 'Kredit'
          const label = `${rowLabel(row)}, ${theCreditName}`

          // ── The legs, the instalments and the movement ─────────────────
          //
          // Written by `creditPosting`, the one place that writes them, in
          // the statement's own mode: a refusal stops the run through the
          // catch below, and the statement is taken back by its batch, as at
          // every other stop in this loop. Each leg is a row in the credit's
          // own currency at this bank line's rates, the last one taking the
          // rounding, so the legs add up to the line (services/creditPayment.ts);
          // only the instalments this row names are settled.
          //
          // AN INSTALMENT LEG OR INSTALMENT REFUSED NOW STOPS THE RUN. It used
          // to be ignored, which left an instalment reading paid with no P&L
          // row behind it, or the reverse.
          const repaid = paysPrincipal(row) ? movementOfRow(row) : undefined
          if (paysPrincipal(row) && !repaid) {
            throw new Error(`${label}: povraćaj nije proveren pre knjiženja, pa nije upisan.`)
          }
          const postInput = {
            bankLineId: newTx.id as string,
            importBatchId,
            companyId: company, bankId: bank, partnerId,
            date: row.date,
            statementNumber: statementNumber || null,
            // `rowBook` above: the line's magnitudes at its date's rates.
            payment: rowBook,
            // `known`: a credit not loaded prints as 'Kredit', and no note is matched on that.
            credit: { id: row.selected_credit_id, name: theCreditName, currency: credit?.currency, known: !!credit },
            creditHeads: creditHeads!,
            installmentIds: row.selected_installment_ids,
            repayment: repaid ?? null,
            noteText: row.note || row.description,
            label,
          }

          // ── A principal repayment on a revolving line ──────────────────
          //
          // No instalment is selected and none is asked for: a facility has
          // no scheduled principal row to tick. The whole bank line becomes
          // one `repay` movement — which is what moves the balance, reprices
          // the interest schedule from that month on and feeds Budžet i
          // prognoza and Novčani tok — plus one expense leg on the principal
          // heading, exactly where an annuity's principal lands. The movement
          // and the leg are the same figure: both are the line's share of
          // this bank line, read off the same book columns.
          //
          // Queued with the other movements, and recorded after the loop in
          // date order (see `movementJobs`). The movement is recorded first
          // and its leg after it: a leg refused then is a note and not a
          // stop, because the repayment is already on file. A movement
          // recorded with only its schedule rewrite failed is a note too.
          if (repaid) {
            movementJobs[row.id] = async () => {
              const posted = await postCreditPayment(supabase, postInput, 'report')
              // The movement's refusal is its own sentence and names no line.
              // The credit is named once: a refusal that already names it (its
              // currency, a line with no opening movement) gets the row alone.
              if (!posted.ok) {
                const namesCredit = !!theCreditName && posted.message.includes(theCreditName)
                throw new Error(`${namesCredit ? rowLabel(row) : label}: ${posted.message}`)
              }
              if (posted.writes.movementRecorded) linesMoved.push(theCreditName)
              // Two channels on purpose: a note keeps the finished screen
              // open, and a count of rows written asks nothing of anybody.
              movementNotes.push(...posted.notes)
              scheduleWrote.push(...posted.scheduleWrote)
            }
            // NOT `closeTheCredit`. A revolving facility repaid to nothing is
            // still a line — it may be drawn again, and closing it would stop
            // its interest schedule — so `closeCreditIfSettled` returns early
            // for every one of them and a call here could only ever do nothing.
            continue
          }

          // The leg and instalment sentences already start with the row.
          const posted = await postCreditPayment(supabase, postInput, 'report')
          if (!posted.ok) throw new Error(posted.message)
          movementNotes.push(...posted.notes)
          scheduleWrote.push(...posted.scheduleWrote)

          // ── A green tick that was not earned ─────────────────────────
          //
          // The pre-flight refuses a row that names a credit and selects no
          // instalment. It cannot refuse this one: the instalments ARE
          // selected, and only reading them says that every one of them was
          // already settled — `loadRowInstallments` reads the outstanding
          // list when the credit is picked and never refreshes it, so one
          // settled in another tab since then is still tickable. An amount
          // below half a para in the credit's currency gets here too.
          //
          // Said on the finished screen rather than thrown: a throw here
          // takes back the whole statement for a line that harmed nothing,
          // and what must not happen is a success screen that was not earned.
          if (posted.settled <= 0) {
            paidNothing.push(`${rowLabel(row)} (${theCreditName})`)
          }
          // Through the one rule, which leaves a revolving line open when its
          // last interest instalment is paid (the copy that was here closed it).
          await closeTheCredit(row.selected_credit_id, movementNotes)
          continue
        }

        // A proforma proposed from this payment is written now, with the
        // payment it is paid by (see makeProformaFrom).
        if (row.tx_type === 'invoice_payment' && row.linked_invoice_id.startsWith('pending-') && newTx?.id) {
          // Paying an advance invoice: the proforma is that supplier's, or
          // the advance invoice could not be linked to it.
          const draft = pendingProformas[row.id]
          if (!draft) throw new Error(`Stavka ${row.date}: predloženi predračun nije pronađen.`)
          const { data: made, error: madeErr } = await supabase.from('invoices')
            .insert({ ...draft, partner_id: pendingAdvance[row.id] ? draft.partner_id : (partnerId || draft.partner_id) }).select('id').single()
          if (madeErr || !made?.id) throw new Error(`Stavka ${row.date}: predračun nije napravljen: ${madeErr?.message || 'baza nije vratila red'}`)
          row = { ...row, linked_invoice_id: made.id }
          madeProformaId = made.id
        }

        if (row.tx_type === 'invoice_payment' && row.linked_invoice_id && newTx?.id) {
          // Fetch invoice to determine correct rate
          const { data: inv } = await supabase.from('invoices')
            .select('id, invoice_number, type, document_type, amount, amount_rsd, amount_eur, currency, exchange_rate, eur_rate, is_indexed, index_currency, index_amount, project_id, advance_deducted')
            .eq('id', row.linked_invoice_id).single()

          if (inv) {
            // `allocated_amount` is in the INVOICE's currency, and
            // `allocated_amount_rsd` / `_eur` are that figure at the
            // INVOICE's stored rates (`linkAmountsFromOwn`).
            //
            // What was here before took a rate that depended on `is_indexed`:
            // the row's own rate for an indexed invoice, the invoice's for the
            // rest. For a EUR payment against a dinar invoice the first of
            // those produced EUR and wrote it into the dinar column — a link
            // recording 6,074 against a bill of 712,957, with the book side
            // perfectly correct. That is the fault behind every "remaining 0
            // and still partial" invoice we had been chasing.
            //
            // The comment on it said it was there to "avoid FX partial
            // closing", which it did by making the arithmetic agree with the
            // wrong thing. The gap it was hiding is real and is now booked as
            // a currency difference instead.

            // What the invoice still wants, so a row bigger than the bill does
            // not allocate more to it than it is worth. This used to assign the
            // whole row regardless — `allocOrig = amount` — which over-allocated
            // every payment that exceeded its invoice.
            const { data: invStatus } = await supabase.from('v_invoice_status')
              .select('paid_amount, adjustments, advance_used').eq('id', inv.id).maybeSingle()
            // Its credit notes count toward what it is owed, and what an
            // advance invoice or a paid proforma already closed of it is not
            // owed again (20261125100000): owedAmount takes both into account.
            const adjustments = Number(invStatus?.adjustments) || 0
            const advanceUsed = Number(invStatus?.advance_used) || 0

            // WHERE THE ROW AND THE BILL SHARE A CURRENCY, NOTHING IS
            // CONVERTED. Comparing the row in the book currency at the ROW
            // date's rate against the invoice at the INVOICE date's would
            // leave a bill paid in full reading short, and offer the gap as a
            // currency difference. See services/settleInvoice.ts.
            const rowRsd = rowBook.amount_rsd
            const alreadyOwn = Math.max(0, invStatus?.paid_amount ?? 0)

            // AN INVOICE INDEXED TO ANOTHER CURRENCY is settled at that
            // currency's rate on the line's date, measured in it, and its
            // difference is booked below by itself (services/indexedPayment.ts).
            let indexedPart: IndexedPart | null = null
            if (!rowPreBooks && settlesAsIndexed(inv)) {
              let rates: PaymentRates
              try {
                rates = await indexedRatesFor(inv, cur, row.date)
              } catch (err) {
                throw new Error(`Stavka ${row.date}: plaćanje je proknjiženo, ali nije povezano sa fakturom ${inv.invoice_number || 'bez broja'}: ${rateRefusal(inv, row.date, err)}`)
              }
              const outstanding = outstandingOwn({ ...inv, paid_amount: alreadyOwn, adjustments, advance_used: advanceUsed })
              // remaining_index is the view's own formula over this outstanding figure
              const viewed = { ...inv, remaining_index: null }
              indexedPart = settleIndexedPart({
                invoice: viewed, outstanding, remainingIndex: remainingIndexOf(viewed, outstanding),
                paymentLeft: amount, rates,
                paymentBook: { exchangeRate: Number(rowBook.exchange_rate), eurRate: Number(rowBook.eur_rate) },
              })
            }
            const settlement = indexedPart ? null : settlementFor({
              invoice: { ...inv, paid_amount: alreadyOwn, adjustments, advance_used: advanceUsed },
              paymentCurrency: row.currency || defaultCurrency,
              paymentOwn: amount,
              paymentRsd: rowRsd,
            })
            const allocOrig = indexedPart ? indexedPart.settlement.allocatedOwn : settlement!.own

            // What this invoice will hold once the writes below are done:
            // whatever already settled part of it, plus this row, plus a
            // currency gain if one is booked against it. Checked afterwards
            // against what the database actually says — see
            // services/settlementCheck.ts.
            let willHold = alreadyOwn + allocOrig

            // Checked: the database refuses a link that takes the payment
            // beyond what it paid, or pays a bill twice (20261125100000), and
            // a refusal unread would leave a posted payment linked to nothing.
            const { error: linkErr } = await supabase.from('invoice_transaction_links').insert({
              invoice_id: row.linked_invoice_id, transaction_id: newTx.id,
              ...linkAmountsFromOwn(allocOrig, inv),
            })
            if (linkErr && rowPreBooks) throw preBooksLinkError(`Stavka ${row.date}: ${PRE_BOOKS_PICK_TEXT.linkFailedTakenBack(rowPreBooks, booksStart as string, linkErr.message)}`)
            if (linkErr) throw new Error(`Stavka ${row.date}: plaćanje je proknjiženo, ali nije povezano sa fakturom ${inv.invoice_number || 'bez broja'}: ${linkErr.message}`)

            // The indexed invoice's difference, at once and by itself.
            if (indexedPart) {
              try {
                willHold += await postIndexedPart(supabase, {
                  paymentId: newTx.id, companyId: company, bankId: bank, partnerId: partnerId || null,
                  date: row.date, statementNumber: statementNumber || null,
                  script: quickFillScripts.find(sc => sc.id === row.fx_script_id) || findCurrencyDifference(quickFillScripts),
                }, inv, indexedPart)
              } catch (err: any) {
                throw new Error(`Stavka ${row.date}: plaćanje je proknjiženo i povezano sa fakturom ${inv.invoice_number || 'bez broja'}, ali njena kursna razlika nije: ${err?.message || err}`)
              }
            }

            // ── The currency difference ──────────────────────────────────
            //
            // A gain is linked, because nothing else will close the rest of
            // the invoice. A loss is not: the invoice is already settled and
            // the surplus is part of this same bank line.
            // The shortfall in the bill's own currency, converted once to RSD
            // at the invoice's rate — not read off the book remainder, which
            // carries every earlier payment's rate.
            // Not for an indexed invoice: its difference is booked above.
            const shortfallOwn = settlement ? settlement.leftOnInvoice : 0
            const difference = differenceFor({
              invoiceShortfall: settlement ? toRsd(shortfallOwn, inv) : 0,
              // The line at its own rate, less the allocation at the invoice's.
              paymentUnallocated: settlement ? rowRsd - settlement.rsd : 0,
              currency: 'RSD',
              // A receipt short of a revenue billing is a loss, not a gain.
              invoiceType: inv.type ?? null,
            })
            const fxScript = quickFillScripts.find(sc => sc.id === row.fx_script_id)
              || findCurrencyDifference(quickFillScripts)

            if (settlement && row.fx_book && isBookable(difference) && fxScript) {
              // The LINKED side - the rest of the invoice: a gain on a
              // supplier's bill, a loss on a revenue billing.
              const isGain = difference.linksToInvoice
              const rowParent = { currency: cur, exchange_rate: rowBook.exchange_rate, eur_rate: rowBook.eur_rate }
              const fxOwn = isGain
                // The gain IS the rest of the bill, to the para.
                ? shortfallOwn
                // A loss is part of this bank line, at the line's rate.
                : partFromRsd(difference.amount, rowParent).amount
              const fxCurrency = isGain ? (inv.currency || cur) : cur
              // A gain is a part of the invoice, booked at its stored rates;
              // a loss a part of the bank line, at the line's.
              const fxParent = isGain ? { ...inv, currency: fxCurrency } : rowParent
              const fxBook = partBookAmounts(fxOwn, fxParent)
              const fxRates = isGain
                ? { exchange_rate: inv.exchange_rate, eur_rate: inv.eur_rate }
                : { exchange_rate: rowBook.exchange_rate, eur_rate: rowBook.eur_rate }

              const { data: fxTx, error: fxErr } = await supabase.from('transactions').insert({
                company_id: company, bank_id: bank,
                partner_id: partnerId || null,
                transaction_date: row.date,
                statement_number: statementNumber || null,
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
                willHold += shortfallOwn
              }
            }

            settlementExpectations.push({
              invoiceId: inv.id,
              invoiceNumber: inv.invoice_number || null,
              amount: owedAmount({ amount: inv.amount, adjustments, advance_used: advanceUsed }),
              allocated: willHold,
              amountRsd: inv.amount_rsd ?? null,
              advanceDeducted: Number(inv.advance_deducted) || 0,
            })

            // Status follows what is allocated, in the invoice's own currency.
            await refreshInvoiceStatus(row.linked_invoice_id)
          }
        }

        // The advance invoice this payment pays: covered by the proforma just
        // made and paid, in one transaction (replace_advance_links).
        const paysAdvance = validRows[rowIndex] && pendingAdvance[validRows[rowIndex].id]
        if (paysAdvance && madeProformaId) {
          const { error: covErr } = await supabase.rpc('replace_advance_links', {
            p_invoice: paysAdvance.id,
            p_coverage: [{ proforma_id: madeProformaId, amount: paysAdvance.amount }],
            p_usage: null,
          })
          if (covErr) throw new Error(`Stavka ${row.date}: uplata je proknjižena, ali avansni račun ${paysAdvance.invoice_number || ''} nije vezan: ${covErr.message}`)
        }
      }

      // The movements, in the order the pre-flight weighed them: by date.
      for (const { row } of planned) {
        const job = movementJobs[row.id]
        if (job) await job()
      }
    } catch (err: any) {
      // A booking refused partway: what this post wrote is taken back, and
      // no statement record is written -- unless the taking back is refused.
      // On an account or not (final review M4): a post on no account that
      // stopped partway is taken back, or recorded so "Obriši izvod" reaches it.
      //
      // A movement this post recorded goes with its bank line: the statement
      // delete removes it and the trigger puts the line's principal back. Its
      // interest schedule is priced in the application (revolvingCredit.ts),
      // not in the database: since 20261209100000 the delete names the line
      // and `deleteStatementBatch` reprices it, and the owner is told that, or
      // what could not be repriced (`movedLinesAfterTakeBack`); before it, he
      // is told where to make it again. Only when everything was taken back:
      // otherwise the movement is still there and the schedule agrees with it.
      await failAndRecord(problems => stopped(err?.message || String(err), problems)
        + (linesMoved.length > 0 && problems.length === 0 ? movedLinesAfterTakeBack(linesMoved, takenBack) : '')
        + preBooksAfterFailure(err, preBooks.picks, preBooksIds, true))
      setPosting(false)
      return
    }

    try {
      // ── The statement record, last ────────────────────────────────────
      //
      // Only once every booking is written. A row refused as already booked
      // (23505: its booking exists, perhaps soft-deleted and hidden) is
      // skipped and counted, and keeps the line this post wrote for it -- the
      // record makes that line deletable. A post on an account that wrote
      // nothing at all -- no booking, no new line, no line taken over from an
      // unfinished post -- records no statement: "Obriši izvod" would have
      // nothing to delete (BulkImport's ruling 4).
      let recordIt = true
      let doneNote = ''
      if (target.account && bookingsWritten === 0 && linesInserted === 0) {
        const [ownLines, ownCover] = await Promise.all([
          supabase.from('statement_lines').select('id').eq('import_batch_id', importBatchId).limit(1),
          supabase.from('statement_bank_balances').select('id').eq('import_batch_id', importBatchId).limit(1),
        ])
        // Unread is as good as owned: a record too many is deletable, one too few is not.
        recordIt = !!(ownLines.error || ownCover.error)
          || (ownLines.data || []).length > 0 || (ownCover.data || []).length > 0
        // *(plan wording, after Task 4)*
        if (!recordIt) doneNote = `Svi redovi ovog izvoda već su na računu ${formatAccount(target.account.account_number)}, a nijedna stavka nije proknjižena, pa izvod nije zapisan.`
      }
      let refusal = ''
      if (recordIt) {
        // Record the batch, so the statement can be found and reopened later.
        const booked = skippedDuplicates > 0
          ? `Proknjiženo stavki: ${validRows.length - skippedDuplicates}, preskočeno kao već uvezeno: ${skippedDuplicates}`
          : `Ručno proknjiženo stavki: ${validRows.length}`
        const refused = await writeRecord(validRows.length - skippedDuplicates, booked)
        if (refused !== null) {
          // The record is what lists the statement and lets "Obriši izvod"
          // delete it: refused, the post is not finished, and is not called
          // so. *(plan wording, Task 4)*
          const written = target.account
            ? writtenOnAccount(booked, formatAccount(target.account.account_number), linesInserted, linesAnswered)
            : booked
          refusal = notRecorded(written, refused)
          setHistoryRefresh(n => n + 1)
        }
      }
      // Did the invoices end up where the rows said they would? Nothing here
      // can be undone by this point; this exists so nobody walks away from a
      // green tick that was not earned. Asked before anything is said, so a
      // refused record does not hide it (final fix wave).
      let bad = ''
      if (settlementExpectations.length > 0) {
        const { data: after } = await supabase.from('v_invoice_status')
          .select('id, calculated_status')
          .in('id', settlementExpectations.map(e => e.invoiceId))
        const actual: Record<string, Settlement | undefined> = {}
        for (const r of after || []) actual[r.id] = r.calculated_status as Settlement
        bad = describeMismatches(mismatches(settlementExpectations, actual))
      }
      // ── Posted, and something still has to be said ────────────────────
      //
      // A movement that left a stale schedule standing, a month kept at its
      // old price, a credit payment that settled nothing, a credit that
      // could not be closed: each is something the owner has to act on, and
      // the success screen closes itself a second and a half later. So the
      // finished screen stays until he closes it, and the grid with its
      // Proknjiži button is gone: a second press would re-weigh a movement
      // that is already recorded, or record it twice where it fits twice.
      //
      // The count of rows the movements wrote (`scheduleWrote`) is not in
      // here: it asks nothing, and rides whichever screen is shown.
      const afterward = [
        ...(paidNothing.length > 0 ? [
          `${paidNothing.join('; ')}: stavka izvoda je proknjižena, a na kreditu se NIŠTA nije `
          + 'promenilo — svaka rata koju navodi već je bila plaćena, ili je iznos premali da bi se '
          + 'rasporedio na nju. Nijedna rata nije označena kao plaćena i nijedna stavka glavnice ni '
          + 'kamate nije upisana. Otvorite kredit na stranici Krediti da vidite šta je još neplaćeno, '
          + 'a transakciju ispravite iz Glavne knjige.',
        ] : []),
        ...movementNotes,
      ].join(' ')
      const wrote = scheduleWrote.join(' ')
      if (refusal || doneNote || afterward) {
        // Said on the finished screen, which stays until it is closed.
        setDone({
          booked: validRows.length - skippedDuplicates, skipped: skippedDuplicates,
          refusal: refusal && bad ? `${refusal} ${bad}` : refusal,
          note: !refusal && doneNote && bad ? `${doneNote} ${bad}` : doneNote,
          // A settlement that did not land is said beside the rest; it is
          // carried by whichever of the three sentences this screen shows.
          afterward: !refusal && !doneNote && bad ? `${afterward} ${bad}` : afterward,
          wrote,
        })
        setPosted(true)
        setPosting(false)
        return
      }
      setDone({ booked: validRows.length - skippedDuplicates, skipped: skippedDuplicates, refusal, note: doneNote, wrote })
      if (skippedDuplicates > 0) {
        setError(`Napomena: ${skippedDuplicates} od ${validRows.length} stavki je već bilo uvezeno i preskočeno je.`)
      }
      if (bad) {
        setError(bad)
        setPosting(false)
        return
      }

      setPosted(true)
      setTimeout(() => { onImported(); onClose() }, 1500)
    } catch (err: any) {
      setError(`Greška: ${err.message}${preBooksAfterFailure(err, preBooks.picks, preBooksIds)}`)
    }
    setPosting(false)
  }

  /**
   * Save changes to a statement that was already posted.
   *
   * A saved row is not written here: it was corrected in the entry dialog and
   * saved when that was confirmed (see `replaceSavedRow`). This writes the
   * rest of the work. Rows typed into the grid are inserted under the
   * statement's batch id, rows marked × are soft-deleted, a changed statement
   * number is carried onto the saved rows, and the log entry is rewritten to
   * match what the statement now holds. See `statementEdit.ts`.
   */
  const handleSaveEdit = async () => {
    if (busy.current) return
    busy.current = true
    try { await saveEdit() } finally { busy.current = false }
  }

  const saveEdit = async () => {
    if (!editing) return
    // The rows added here. Every other row is saved already.
    const editable = rows.filter(r => !r.tx_id && !r.locked)
    // Rows an earlier try booked and could not link to their invoice: only
    // the link is written for them now.
    const owedRows = rows.filter(r => r.tx_id && r.link_owed)
    const incomplete = editable.filter(r => !(r.date && (parseFloat(r.debit) > 0 || parseFloat(r.credit) > 0)))
    if (incomplete.length > 0) {
      setError(`Stavke bez datuma ili iznosa: ${incomplete.length}. Popunite ih ili uklonite.`)
      return
    }
    {
      const why = advanceProblem(editable)
      if (why) { setError(`${why} Ništa nije promenjeno.`); return }
    }
    // Saved rows that close a SEF invoice from before books start: booked
    // with the added rows' picks, before the first write.
    const savedPickRows = rows.filter(r => savedPickable(r) && preBooksPickOf(r))
    const preBooks = preBooksPicksOf([...editable, ...savedPickRows])
    if (preBooks.why) { setError(preBooks.why); return }
    // A statement posted on an account: every row stays in that account's
    // currency, a row added to it included.
    if (editing.accountId) {
      if (accountsError) { setError(`${withStop(accountsError)} Ništa nije promenjeno.`); return }
      // *(plan wording, Task 4)*
      if (accountsFor !== company) { setError('Računi firme se još učitavaju. Ništa nije promenjeno.'); return }
      const account = companyAccounts.find(a => a.id === editing.accountId)
      const why = account
        ? rowCurrencyProblem(editable.map(r => ({ currency: r.currency || defaultCurrency })), positionsOf(editable), account)
        : null
      if (why) { setError(`${why} Ništa nije promenjeno.`); return }
    }
    // The type cards already refuse this, but the check is repeated here: a
    // row added to a posted statement may be anything except a credit
    // payment, which has to be posted so its instalments follow.
    const misplaced = editable.filter(r => !allowedTypes(r).includes(r.tx_type))
    if (misplaced.length > 0) {
      setError('Stavka dodata u proknjižen izvod ne može biti otplata kredita. Proknjižite je kao nov izvod ili je unesite iz Transakcija.')
      return
    }
    // The saved rows that carry the statement number, and whether it changed
    // since the statement was opened. Only then are they written at all.
    const numberChanged = statementNumber !== editing.statementNumber
    const numbered = numberChanged
      ? rows.filter(r => r.tx_id && !r.locked && (r.source || 'transactions') === 'transactions')
      : []
    setPosting(true); setError(''); setNotice('')

    const bookRow = makeBooker()
    try {
      for (const row of [...editable, ...savedPickRows]) await bookRow(rowAmount(row).amount, row.currency || defaultCurrency, row.date)
      for (const { candidate } of preBooks.picks) {
        if (candidate.issueDate) await bookRow(candidate.amount, candidate.currency, candidate.issueDate)
      }
    } catch (err: any) {
      setError(`${err.message}. Ništa nije promenjeno.`)
      setPosting(false)
      return
    }
    const indexedRatesFor = makeIndexedRates()
    {
      const why = await indexedRefusal([...editable, ...owedRows], indexedRatesFor, 'Ništa nije promenjeno.')
      if (why) { setError(why); setPosting(false); return }
    }

    // A save is many writes and not one transaction, so anything certain to be
    // refused is checked before the first one. A closed month is the likeliest:
    // the trigger would reject it partway through and leave half the statement
    // written. The months are those of every row this save writes: the rows
    // added, the rows removed, and the saved rows when the statement number
    // is carried onto them.
    try {
      // A new number on a typed statement reaches every line of the batch
      // (below), so the month of every row of it counts: pass-through and
      // credit rows too.
      const lineRows: { date?: string }[] = numberChanged && !editing.fromFile ? rows.filter(r => r.tx_id) : []
      // ... and the lines' own dates, which the trigger on the lines checks
      // (a line need not sit on its booking's date).
      if (numberChanged && !editing.fromFile && editing.accountId) {
        const { data: lineDates, error: lineDatesErr } = await supabase.from('statement_lines')
          .select('statement_date').eq('import_batch_id', editing.batchId)
        // A read that fails still leaves the rows' months to check.
        if (!lineDatesErr) for (const l of lineDates || []) lineRows.push({ date: String(l.statement_date || '') })
      }
      const months = monthsTouchedBySave([...editable, ...numbered, ...lineRows, ...savedPickRows, ...owedRows], removedRows)
      const { data: flag } = await supabase.from('feature_flags').select('enabled').eq('name', 'period_lock').single()
      if (flag?.enabled !== false && months.length > 0) {
        const { data: closed } = await supabase.from('closed_periods')
          .select('period').eq('company_id', company)
          .in('period', months.map(m => `${m}-01`))
        if (closed && closed.length > 0) {
          const list = closed.map((c: any) => String(c.period).slice(0, 7)).sort().join(', ')
          setError(`Period ${list} je zaključan za ovu firmu — ništa nije promenjeno. Otključajte ga u Podešavanjima i pokušajte ponovo.`)
          setPosting(false)
          return
        }
      }
    } catch {
      // The pre-check is a courtesy. If it cannot run, the trigger still holds.
    }

    // As at posting: the pre-books invoices are booked before the first write.
    let preBooksIds: Record<string, string> = {}
    if (preBooks.picks.length > 0) {
      try {
        preBooksIds = await bookPreBooksPicks(supabase as any, preBooks.picks, preBooksBooked.current, bookRow, booksStart as string)
      } catch (err: any) {
        setError(err.message)
        setPosting(false)
        return
      }
    }

    // Every invoice whose allocations this save disturbs, recomputed once at
    // the end. Doing it per row would leave an invoice wrong in between.
    const touchedInvoices = new Set<string>()

    /**
     * The line of a row added to the statement, written before its booking
     * on the statement's account (none when the statement has no account).
     * Its key is this dialog's, per grid row, so a save tried again is
     * answered the line the first try wrote; a line answered that way is
     * brought to what the row says now. `pendingLines`: lines this try wrote
     * whose booking is not written yet -- taken back if the save fails.
     */
    const pendingLines = new Set<string>()
    const lineForNewRow = async (row: StatementRow): Promise<{ statement_line_id: string } | {}> => {
      if (!editing.accountId) return {}
      const amount = bankAmountOf(row)
      if (amount === 0) return {}
      if (!lineKeySession.current) lineKeySession.current = crypto.randomUUID()
      // A file statement's lines keep the bank's number (see below).
      const lineNumber = (editing.fromFile ? editing.fileNumber : statementNumber) || null
      const { ids, inserted } = await recordStatement(supabase as any, editing.accountId, editing.batchId, [{
        key: `rucno:${lineKeySession.current}:${row.id}`,
        statementNumber: lineNumber,
        date: row.date,
        amount,
      }])
      const lineId = ids[0]
      if (inserted > 0) {
        pendingLines.add(lineId)
      } else {
        const { error: lineErr } = await supabase.from('statement_lines')
          .update({ statement_date: row.date, amount, statement_number: lineNumber }).eq('id', lineId)
        if (lineErr) throw lineErr
      }
      return { statement_line_id: lineId }
    }
    /**
     * A row added in this save, once its booking is written: the grid holds
     * it as a stored row from now on, so a save tried again after a later
     * failure leaves it alone instead of booking it a second time. What is
     * still owed of it is held on the row and written by that save: its
     * invoice link (`link_owed`, set by `linkOwedError`). Nothing else is
     * written for an added row after its booking.
     */
    const markBooked = (original: StatementRow, txId: string, source: RowSource, lineId: string | null) => {
      const seed: RowSeed = {
        tx_id: txId, source, locked: false,
        date: original.date, partner_name: original.partner_name, partner_id: original.partner_id,
        description: original.description, debit: original.debit, credit: original.credit,
        currency: original.currency, reference_number: original.reference_number, model: original.model,
        account_number: original.account_number, tx_type: original.tx_type, tx_subtype: original.tx_subtype,
        pt_direction: original.pt_direction, pt_period: original.pt_period, linked_invoice_id: original.linked_invoice_id,
        pl_category_name: original.pl_category_name, pl_subcategory_name: original.pl_subcategory_name,
        department_name: original.department_name, revenue_stream: original.revenue_stream,
        project_id: original.project_id, cf_type: original.cf_type, cf_frequency: original.cf_frequency,
        cf_next_month_est: original.cf_next_month_est, note: original.note, is_advance: original.is_advance,
        statement_line_id: lineId,
      }
      setRows(prev => prev.map(r => r.id === original.id ? { ...r, tx_id: txId, source, seed, subtype_chosen: true } : r))
    }
    /**
     * Link a booked row to its invoice. The amounts are in the INVOICE's
     * currency, worked out from the invoice as it is now: a EUR payment
     * against a dinar invoice once recorded 6,074 against a bill of 712,957,
     * and `linkAmountsFromOwn` fills all three columns from one
     * invoice-currency figure at the invoice's rates. Settled in the bill's
     * own currency where the row is in it, so re-saving a statement does not
     * shave a dinar off what the row already closed (services/settleInvoice.ts).
     * Throws with the reason, nothing written, when the invoice cannot be
     * read or the link is refused.
     */
    const writeLink = async (txId: string, owed: OwedLink, row: StatementRow) => {
      const { data: inv, error: invErr } = await supabase.from('invoices')
        .select('id, invoice_number, type, document_type, amount, amount_rsd, amount_eur, currency, exchange_rate, eur_rate, is_indexed, index_currency, index_amount, project_id, advance_deducted')
        .eq('id', owed.invoice_id).single()
      if (invErr || !inv) throw new Error(invErr?.message || 'faktura nije pronađena')
      // Indexed to another currency: settled at its rate on the row's date,
      // and the difference booked with the link (services/indexedPayment.ts).
      if (!owed.preBooks && settlesAsIndexed(inv)) {
        const date = owed.date || row.date
        const rates = await indexedRatesFor(inv, owed.currency, date)
        // The payment's own book rates, at its date: what its difference is booked at.
        const payBook = await bookRow(owed.own, owed.currency, date)
        const { data: st, error: stErr } = await supabase.from('v_invoice_status')
          .select('paid_amount, adjustments, advance_used, remaining_index').eq('id', inv.id).maybeSingle()
        if (stErr) throw stErr
        const outstanding = outstandingOwn({ ...inv, paid_amount: st?.paid_amount ?? 0, adjustments: st?.adjustments ?? 0, advance_used: st?.advance_used ?? 0 })
        const viewed = { ...inv, remaining_index: st?.remaining_index }
        const part = settleIndexedPart({
          invoice: viewed, outstanding, remainingIndex: remainingIndexOf(viewed, outstanding),
          paymentLeft: owed.own, rates,
          paymentBook: { exchangeRate: Number(payBook.exchange_rate), eurRate: Number(payBook.eur_rate) },
        })
        const { error: linkErr } = await supabase.from('invoice_transaction_links').insert({
          invoice_id: owed.invoice_id, transaction_id: txId, ...linkAmountsFromOwn(part.settlement.allocatedOwn, inv),
        })
        if (linkErr) throw linkErr
        try {
          await postIndexedPart(supabase, {
            paymentId: txId, companyId: company, bankId: bank, partnerId: owed.partner_id ?? row.partner_id ?? null,
            date, statementNumber: statementNumber || null,
            script: quickFillScripts.find(sc => sc.id === row.fx_script_id) || findCurrencyDifference(quickFillScripts),
          }, inv, part)
        } catch (err: any) {
          setRows(prev => prev.map(r => (r.id === row.id ? { ...r, link_owed: undefined } : r)))
          throw new DifferenceNotPosted(`Stavka ${row.date} je proknjižena i povezana sa fakturom ${inv.invoice_number || 'bez broja'}, `
            + `ali njena kursna razlika nije: ${err?.message || err}`)
        }
        return
      }
      const edited = settlementFor({
        invoice: inv, paymentCurrency: owed.currency, paymentOwn: owed.own, paymentRsd: owed.rsd,
      })
      const { error: linkErr } = await supabase.from('invoice_transaction_links').insert({
        invoice_id: owed.invoice_id, transaction_id: txId, ...linkAmountsFromOwn(edited.own, inv),
      })
      if (linkErr) throw linkErr
    }
    /**
     * A booked row whose link could not be written: the link is held on the
     * grid row, so Save tried again writes only it, and the error says so.
     */
    const linkOwedError = (row: StatementRow, owed: OwedLink, err: any): Error => {
      setRows(prev => prev.map(r => (r.id === row.id ? { ...r, link_owed: owed } : r)))
      const reason = err?.message || String(err)
      return owed.preBooks
        ? preBooksLinkError(`Stavka ${row.date}: ${PRE_BOOKS_PICK_TEXT.linkOwed(owed.preBooks, booksStart as string, reason)}`)
        : new Error(`Stavka ${row.date} je proknjižena, ali nije povezana sa fakturom: ${withStop(reason)} Ponovo sačuvajte izvod i stavka će biti povezana; neće biti proknjižena dva puta.`)
    }
    /**
     * Lines of removed rows the delete did not reach -- counted from the
     * removed rows' flag, so a save tried again after a later failure still
     * says so (by then the row no longer points at its line).
     */
    let linesKept = removedRows.filter(r => r.line_kept).length

    try {
      // ── Rows dropped from the grid ────────────────────────────────────────
      for (const removed of removedRows) {
        if (!removed.soft_deleted) {
          if (removed.source === 'transactions') {
            const { data: links } = await supabase.from('invoice_transaction_links')
              .select('invoice_id').eq('transaction_id', removed.id)
            for (const l of links || []) touchedInvoices.add(l.invoice_id)
            // A refusal here (a locked period) stops the removal: the row is
            // not deleted with its links still standing.
            const { error: unlinkErr } = await supabase.from('invoice_transaction_links').delete().eq('transaction_id', removed.id)
            if (unlinkErr) {
              throw new Error(`Stavka ${removed.date} nije mogla da se ukloni: njene veze sa fakturama nisu mogle da se obrišu (${unlinkErr.message}).`)
            }
          }
          const del = await softDeleteRow(supabase, removed.source, removed.id)
          if (!del.ok) throw new Error(del.message)
          setRemovedRows(prev => prev.map(r => r.id === removed.id ? { ...r, soft_deleted: true } : r))
        }
        // A typed statement's row takes its line: the bank never moved that
        // money. A file statement's row keeps it -- the bank did. A delete
        // RLS refuses removes nothing and says nothing, so the rows it
        // removed are counted.
        if (!editing.fromFile && removed.statement_line_id) {
          const { data: gone, error: lineErr } = await supabase.from('statement_lines')
            .delete().eq('id', removed.statement_line_id).select('id')
          if (lineErr) throw lineErr
          const kept = (gone || []).length === 0
          if (kept) linesKept++
          setRemovedRows(prev => prev.map(r => r.id === removed.id ? { ...r, statement_line_id: null, line_kept: kept || r.line_kept } : r))
        }
      }

      // ── Links owed by rows an earlier try booked ──────────────────────────
      for (const row of owedRows) {
        const owed = row.link_owed as OwedLink
        try {
          await writeLink(row.tx_id as string, owed, row)
        } catch (err) {
          if (err instanceof DifferenceNotPosted) throw err
          throw linkOwedError(row, owed, err)
        }
        touchedInvoices.add(owed.invoice_id)
        setRows(prev => prev.map(r => (r.id === row.id ? { ...r, link_owed: undefined } : r)))
      }

      // ── Rows added to the statement here ──────────────────────────────────
      for (const original of editable) {
        const rowPreBooks = preBooksPickOf(original)
        const row = rowPreBooks && preBooksIds[original.id]
          ? { ...original, linked_invoice_id: preBooksIds[original.id] } : original
        const { amount } = rowAmount(row)
        const cur = row.currency || defaultCurrency
        const rowBook = await bookRow(amount, cur, row.date)
        const partnerId = await resolvePartnerId(row)

        if (row.tx_type === 'passthrough') {
          const payload = {
            company_id: company, bank_id: bank, partner_id: partnerId,
            transaction_date: row.date, statement_number: statementNumber || null, direction: row.pt_direction,
            period_month: row.pt_period || null,
            currency: cur, amount, ...rowBook,
            note: row.note || row.description || null,
            account_number: row.account_number || null,
            model: row.model || null, reference_number: row.reference_number || null,
          }
          // No import_hash: a row typed into an existing statement has no
          // source file line to be idempotent against.
          const line = await lineForNewRow(row)
          const { data: createdPt, error: ptErr } = await supabase.from('passthrough')
            .insert({ ...payload, import_batch_id: editing.batchId, status: 'unpaired', ...line }).select('id').single()
          if (ptErr) throw ptErr
          const lineId = 'statement_line_id' in line ? line.statement_line_id : null
          if (lineId) pendingLines.delete(lineId)
          if (!createdPt?.id) throw new Error('Stavka dodata u izvod nije vratila ID — možda nije sačuvana.')
          markBooked(original, createdPt.id, 'passthrough', lineId)
          continue
        }

        const isDirectWithPL = row.tx_type === 'direct'
        // Only a direct row has a P&L of its own to put on a project, and a
        // split row's projects are on its lines.
        const rowProjectId = isDirectWithPL && row.pl_splits.length === 0 && !row.stored_split
          ? projectIdFromInput(row.project_id) : null

        // A refund — an uplata filed as an expense here — is written with its
        // minus, as posting writes it. `amount` and `rowBook` stay magnitudes: the
        // invoice link below settles with them.
        const shape = shapeOf(row)
        const sign = shape.is_advance ? 1 : bookedSign(rowLine(row), row.tx_type, row.tx_subtype)
        const isRefund = sign === -1

        const payload = {
          company_id: company, bank_id: bank, partner_id: partnerId,
          transaction_date: row.date, statement_number: statementNumber || null,
          type: row.tx_type, tx_subtype: shape.tx_subtype, is_advance: shape.is_advance,
          currency: cur, amount: booked(amount, sign) as number, ...bookedAmounts(rowBook, sign),
          pl_impact: shape.pl_impact,
          pl_category: isDirectWithPL ? (row.pl_category_name || null) : null,
          pl_subcategory: isDirectWithPL ? (row.pl_subcategory_name || null) : null,
          department: isDirectWithPL ? (row.department_name || null) : null,
          // No longer part of a transaction: null, so an edited row never
          // keeps an old value there.
          dept_subcategory: null,
          expense_description: null,
          revenue_stream: isDirectWithPL ? (row.revenue_stream || null) : null,
          project_id: rowProjectId,
          // A refund is one-time and is never carried into a future month
          // (D2). Everything else keeps exactly the fields it had.
          ...(isRefund ? REFUND_CASH_FLOW : {
            cf_type: isDirectWithPL && row.tx_subtype === 'expense' ? (row.cf_type || null) : null,
            cf_frequency: row.cf_type === 'recurring' ? row.cf_frequency : null,
            cf_next_month_est: row.cf_type === 'recurring'
              ? (row.cf_next_month_est ? parseFloat(row.cf_next_month_est) : (amount || null))
              : null,
          }),
          account_number: row.account_number || null,
          model: row.model || null, reference_number: row.reference_number || null,
          note: row.note || row.description || null, status: 'posted',
        }

        const line = await lineForNewRow(row)
        const { data: created, error: txErr } = await supabase.from('transactions')
          .insert({ ...payload, import_batch_id: editing.batchId, ...line }).select().single()
        if (txErr) throw txErr
        const lineId = 'statement_line_id' in line ? line.statement_line_id : null
        if (lineId) pendingLines.delete(lineId)
        const txId: string | undefined = created?.id
        if (!txId) throw new Error('Stavka dodata u izvod nije vratila ID — možda nije sačuvana.')
        markBooked(original, txId, 'transactions', lineId)

        // Linked after the booking: a link that cannot be written leaves the
        // row booked and owing it (see `linkOwedError`).
        if (row.tx_type === 'invoice_payment' && row.linked_invoice_id) {
          const owed: OwedLink = {
            invoice_id: row.linked_invoice_id,
            invoice_number: rowPreBooks?.documentNumber ?? (openInvoices.find(i => i.id === row.linked_invoice_id)?.invoice_number || ''),
            currency: cur, own: amount, rsd: rowBook.amount_rsd, preBooks: rowPreBooks,
            date: row.date, partner_id: partnerId,
          }
          try {
            await writeLink(txId, owed, original)
          } catch (err) {
            if (err instanceof DifferenceNotPosted) throw err
            throw linkOwedError(original, owed, err)
          }
          touchedInvoices.add(row.linked_invoice_id)
        }
      }

      // ── Saved rows that close a SEF invoice from before books start ────────
      //
      // The invoice is booked above. The row becomes its payment (no P&L of
      // its own, as an invoice payment is posted) and is linked to it, as an
      // added row is. `.select` so a row gone since it was loaded is said.
      for (const row of savedPickRows) {
        const pick = preBooksPickOf(row) as PreBooksCandidate
        const invoiceId = preBooksIds[row.id]
        if (!invoiceId) throw new Error(`Stavka ${row.date}: faktura iz perioda pre početka knjiga nije proknjižena.`)
        const { amount } = rowAmount(row)
        const cur = row.currency || defaultCurrency
        const rowBook = await bookRow(amount, cur, row.date)
        // Everything the link needs is read before the row changes, so a
        // read that fails leaves the row as it was.
        const { data: inv, error: invErr } = await supabase.from('invoices')
          .select('id, amount, amount_rsd, amount_eur, currency, exchange_rate, eur_rate, is_indexed, advance_deducted')
          .eq('id', invoiceId).single()
        if (invErr || !inv) {
          throw preBooksLinkError(`Stavka ${row.date}: ${PRE_BOOKS_PICK_TEXT.linkFailed(pick, booksStart as string, invErr?.message || 'faktura nije pronađena')}`)
        }
        const settled = settlementFor({ invoice: inv, paymentCurrency: cur, paymentOwn: amount, paymentRsd: rowBook.amount_rsd })
        // What the row is now, to put it back should the link be refused.
        const { data: was, error: wasErr } = await supabase.from('transactions')
          .select(SAVED_PICK_FIELDS.join(', ')).eq('id', row.tx_id as string).maybeSingle()
        if (wasErr) throw wasErr
        if (!was) throw new Error(`Stavka ${row.date}: nije mogla da se izmeni — možda je u međuvremenu obrisana.`)
        const { data: changed, error: updErr } = await supabase.from('transactions').update({
          type: 'invoice_payment', pl_impact: false, is_advance: false,
          pl_category: null, pl_subcategory: null, department: null, dept_subcategory: null,
          expense_description: null, revenue_stream: null, project_id: null,
          cf_type: null, cf_frequency: null, cf_next_month_est: null,
        }).eq('id', row.tx_id as string).select('id')
        if (updErr) throw updErr
        if (!changed || changed.length !== 1) {
          throw new Error(`Stavka ${row.date}: nije mogla da se izmeni — možda je u međuvremenu obrisana.`)
        }
        const { error: linkErr } = await supabase.from('invoice_transaction_links').insert({
          invoice_id: invoiceId, transaction_id: row.tx_id, ...linkAmountsFromOwn(settled.own, inv),
        })
        if (linkErr) {
          const restore: Record<string, unknown> = {}
          for (const f of SAVED_PICK_FIELDS) if (f !== 'id') restore[f] = (was as any)[f]
          const { data: back, error: backErr } = await supabase.from('transactions')
            .update(restore).eq('id', row.tx_id as string).select('id')
          const after = backErr || !back || back.length !== 1
            ? ` Stavka ${row.date} je ostala bez P&L razvrstavanja i bez veze sa fakturom (${backErr?.message || 'nije vraćena'}) — ispravite je u Transakcijama.`
            : ` Stavka ${row.date} je vraćena kako je bila.`
          throw preBooksLinkError(`Stavka ${row.date}: ${PRE_BOOKS_PICK_TEXT.linkFailed(pick, booksStart as string, linkErr.message)}${after}`)
        }
        touchedInvoices.add(invoiceId)
        // Linked now: no longer offered, so a save tried again after a later
        // failure does not link it a second time.
        setRows(prev => prev.map(r => (r.id === row.id ? {
          ...r, linked_invoice_id: invoiceId, pre_books: null,
          seed: r.seed ? { ...r.seed, tx_type: 'invoice_payment' as const, linked_invoice_id: invoiceId } : r.seed,
        } : r)))
      }

      for (const invoiceId of Array.from(touchedInvoices)) await refreshInvoiceStatus(invoiceId)

      // ── The statement number, onto the saved rows, only when it changed ───
      //
      // Nothing else of a saved row is written here: what the entry dialog
      // saved stays as it saved it. A pass-through and a credit payment's
      // bank line are left as they are, as this Save has always left them.
      if (numbered.length > 0) {
        const ids = numbered.map(r => r.tx_id as string)
        const { data: renumbered, error: numErr } = await supabase.from('transactions')
          .update({ statement_number: statementNumber || null }).in('id', ids).select('id')
        if (numErr) throw numErr
        if (!renumbered || renumbered.length !== ids.length) {
          throw new Error(`Broj izvoda je upisan na ${renumbered?.length ?? 0} od ${ids.length} sačuvanih stavki.`)
        }
        // The currency differences these payments booked against indexed
        // invoices are not lines of the statement, but are filed under it.
        const { error: diffNumErr } = await supabase.from('transactions')
          .update({ statement_number: statementNumber || null })
          .in('index_difference_of_tx', ids).is('deleted_at', null)
        if (diffNumErr) {
          throw new Error(`Broj izvoda je upisan na stavke, ali ne i na njihove kursne razlike (${diffNumErr.message}).`)
        }
      }

      // A new statement number reaches the statement's lines too, so one
      // statement's lines never carry two numbers (controller's ruling). Not
      // a file statement's: its lines keep the bank's number, the one its
      // cover carries and the bank's check orders them by (final fix wave).
      if (statementNumber !== editing.statementNumber && !editing.fromFile) {
        const { error: numberErr } = await supabase.from('statement_lines')
          .update({ statement_number: statementNumber || null }).eq('import_batch_id', editing.batchId)
        if (numberErr) throw numberErr
      }

      // ── The log entry, rewritten to match what the statement now holds ────
      const span = statementSpan(rows)
      const { error: logErr } = await supabase.from('import_logs').update({
        file_name: editedStatementName(editing, statementNumber),
        date_from: span.date_from,
        date_to: span.date_to,
        row_count: span.row_count,
        default_currency: defaultCurrency,
        note: editDescription.trim() || editedStatementNote(editing, span.row_count),
      }).eq('id', editing.logId)
      if (logErr) throw logErr

      setNotice(savedStatementNotice(editable.length, removedRows.length, savedPickRows.length + owedRows.length))
      exitEdit()
      if (linesKept > 0) setError(linesKeptText(linesKept))
      setHistoryVersion(v => v + 1)
      onImported()
    } catch (err: any) {
      // The links this try wrote or took away stand, and a Save tried again
      // does not reach those rows: their invoices' status follows them now.
      for (const invoiceId of Array.from(touchedInvoices)) {
        try { await refreshInvoiceStatus(invoiceId) } catch { /* the status stays as it was; the error below is said */ }
      }
      // A line this try wrote for an added row whose booking was not written
      // is taken back, so it does not move the balance with no booking. If
      // it cannot be (deleting a line is the administrator's and the
      // owner's), the next save finds it by its key and takes it over.
      let leftBehind = false
      for (const lineId of Array.from(pendingLines)) {
        try {
          const { data: gone, error: delErr } = await supabase.from('statement_lines').delete().eq('id', lineId).select('id')
          if (delErr || !(gone || []).length) leftBehind = true
        } catch {
          leftBehind = true
        }
      }
      setError(`Greška: ${err.message}${preBooksAfterFailure(err, preBooks.picks, preBooksIds)}${leftBehind ? LINE_LEFT_BEHIND : ''}`
        + (linesKept > 0 ? ` ${linesKeptText(linesKept)}` : ''))
    }
    setPosting(false)
  }

  /**
   * After the regular open invoices, in amber and apart from them: the
   * partner's SEF invoices from before books start, in the row's direction.
   * Never in the regular list or its order. A saved row (`savedPickable`)
   * shows this alone; choosing one makes it an invoice payment on Save.
   */
  const preBooksPicker = (row: StatementRow) => {
    const key = preBooksListFor(row)
    const entry = key ? preBooksLists[key] : undefined
    if (!booksStart || !entry) return null
    const shown = filterPreBooks(entry.items, invoiceSearch[row.id] || '', row.partner_name)
    if (!entry.error && shown.length === 0) return null
    return (
      <div data-testid={`pre-books-${row.id}`} style={{ marginTop: '10px' }}>
        <div style={{ fontSize: '11px', color: DIALOG.amber, marginBottom: '6px' }}>
          {PRE_BOOKS_PICK_TEXT.groupTitle(booksStart)}
        </div>
        {entry.error && <div style={{ fontSize: '11px', color: DIALOG.dim, marginBottom: '6px' }}>{entry.error}</div>}
        <div style={{ maxHeight: '180px', overflowY: 'auto' as const, display: 'flex', flexDirection: 'column' as const, gap: '4px' }}>
          {shown.map(c => {
            const selected = row.linked_invoice_id === preBooksPickId(c)
            return (
              <div key={preBooksKey(c)} data-testid="pre-books-option"
                style={{ padding: '8px 10px', borderRadius: '7px', border: selected ? '1.5px solid ' + DIALOG.amber : '0.5px solid ' + DIALOG.border, background: selected ? DIALOG.amberFill : DIALOG.raised, cursor: 'pointer' }}
                onClick={e => {
                  e.stopPropagation()
                  updateRow(row.id, { linked_invoice_id: preBooksPickId(c), pre_books: c, ...(row.tx_id ? { tx_type: 'invoice_payment' as const } : {}) })
                }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' as const }}>
                      <span style={{ fontSize: '12px', fontWeight: '600', color: DIALOG.text, fontFamily: 'monospace' }}>{c.documentNumber || 'bez broja'}</span>
                      <span style={{ fontSize: '10px', color: DIALOG.amber, background: DIALOG.amberFill, padding: '1px 6px', borderRadius: '4px' }}>{PRE_BOOKS_PICK_TEXT.label(booksStart)}</span>
                    </div>
                    <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '2px' }}>
                      {c.issueDate ? srDate(c.issueDate) : '—'} · {PRE_BOOKS_PICK_TEXT.source(c)}
                    </div>
                  </div>
                  <div style={{ fontSize: '12px', fontWeight: '600', color: DIALOG.text, flexShrink: 0 }}>{fmtMoney(c.amount, c.currency)}</div>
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
  }

  /** The pre-books invoice a row will close, said under the picker. */
  const preBooksPickNote = (row: StatementRow) => {
    const pick = preBooksPickOf(row)
    if (!pick || !booksStart) return null
    return (
      <div style={{ marginTop: '8px', background: DIALOG.amberFill, border: '0.5px solid ' + DIALOG.amber, borderRadius: '8px', padding: '8px 12px', fontSize: '12px', color: DIALOG.amber }}>
        💳 {PRE_BOOKS_PICK_TEXT.proposal(pick, booksStart)} <strong>{fmtMoney(pick.amount, pick.currency)}</strong>
        {pick.hasProposal && <div style={{ marginTop: '4px' }}>{PRE_BOOKS_TEXT.proposalWarning}</div>}
        {preBooksBooks[preBooksKey(pick)] === null && pick.currency !== (row.currency || defaultCurrency) && (
          <div style={{ marginTop: '4px' }}>{PRE_BOOKS_PICK_TEXT.fxUnavailable(pick)}</div>
        )}
      </div>
    )
  }

  const bankAccounts = accountsOfBank(companyAccounts.filter(a => a.company_id === company), bank)
  /**
   * Under the bank: the account the statement goes on, or that it goes on
   * none. A reopened statement shows the account it was posted on, and it
   * cannot be changed there.
   */
  const accountPicker = !company || !bank || accountsFor !== company ? null
    : accountsError ? (
      <div style={{ fontSize: '12px', color: DIALOG.amber, marginTop: '8px' }}>{withStop(accountsError)}</div>
    )
    : bankAccounts.length > 0 || editing?.accountId ? (
      <div style={{ ...s.field, marginTop: '8px' }}>
        <label style={s.lbl} htmlFor="statement-company-account">Račun firme {!editing && <span style={s.req}>*</span>}</label>
        <select id="statement-company-account" style={s.select}
          value={editing ? (editing.accountId || '') : chosenAccountId}
          onChange={e => setChosenAccountId(e.target.value)} disabled={!!editing}>
          <option value="">Izaberite račun…</option>
          {bankAccounts.map(a => <option key={a.id} value={a.id}>{formatAccount(a.account_number)} · {a.currency}</option>)}
          {editing?.accountId && !bankAccounts.some(a => a.id === editing.accountId) && (() => {
            const a = companyAccounts.find(x => x.id === editing.accountId)
            return <option value={editing.accountId}>{a ? `${formatAccount(a.account_number)} · ${a.currency}` : editing.accountId}</option>
          })()}
        </select>
      </div>
    ) : (
      <div style={{ fontSize: '12px', color: DIALOG.dim, marginTop: '8px' }}>{STATEMENT_ACCOUNT_TEXT.noAccounts}</div>
    )

  if (posted) return (
    <div style={s.overlay}>
      <div style={{ ...s.dialog, alignItems: 'center', justifyContent: 'center', gap: '16px', minHeight: '220px' }}>
        <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: DIALOG.accentFill, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ stroke: DIALOG.accent }} strokeWidth="2"><path d="M5 13l4 4L19 7" /></svg>
        </div>
        {/* *(plan wording)* for the refused record and the post that wrote nothing */}
        <div style={{ fontFamily: 'Georgia,serif', fontSize: '20px', color: DIALOG.text }}>
          {done.refusal ? 'Izvod nije zapisan.' : done.note ? 'Ništa nije proknjiženo.' : 'Izvod je proknjižen.'}
        </div>
        <div style={{ fontSize: '13px', color: DIALOG.dim }}>
          Dodato: {countOf(done.booked, 'transakcija', 'transakcije', 'transakcija')}.
          {done.skipped > 0 && ` Preskočeno kao već uvezeno: ${done.skipped}.`}
        </div>
        {done.refusal && (
          <div role="alert" style={{
            fontSize: '12px', lineHeight: 1.5, color: DIALOG.amber, background: DIALOG.amberFill,
            border: '0.5px solid ' + DIALOG.amber, borderRadius: '8px', padding: '10px 14px',
            maxWidth: '560px', textAlign: 'left' as const,
          }}>
            {done.refusal}
          </div>
        )}
        {done.note && <div style={{ fontSize: '12px', color: DIALOG.dim, maxWidth: '560px', textAlign: 'center' as const }}>{done.note}</div>}
        {done.afterward && (
          <div role="alert" style={{
            fontSize: '12px', lineHeight: 1.5, color: DIALOG.amber, background: DIALOG.amberFill,
            border: '0.5px solid ' + DIALOG.amber, borderRadius: '8px', padding: '10px 14px',
            maxWidth: '560px', textAlign: 'left' as const,
          }}>
            {done.afterward}
          </div>
        )}
        {done.wrote && <div style={{ fontSize: '12px', color: DIALOG.dim, maxWidth: '560px', textAlign: 'center' as const }}>{done.wrote}</div>}
        {(done.refusal || done.note || done.afterward) && (
          <button style={s.btnPrimary} onClick={() => { onImported(); onClose() }}>Zatvori</button>
        )}
      </div>
    </div>
  )

  return (
    <>
    <div style={s.overlay}>
      <div style={s.dialog}>
        <div style={s.header}>
          <div>
            <div style={s.headerTitle}>Ručni unos izvoda</div>
            <div style={s.headerSub}>Unesite transakcije red po red — kliknite na red da ga razvrstate</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={s.plBadge}>Utiče na P&amp;L</div>
            <span style={s.logoText}>{brand.appName}</span>
            <button style={s.closeBtn} onClick={() => confirmLeave(onClose)}>×</button>
          </div>
        </div>

        <div style={s.body}>
          {/* Statement details */}
          <div style={s.section}>
            <div style={s.sectionTitle}>Podaci o izvodu</div>
            <div style={{ display: 'grid', gridTemplateColumns: showPicker ? '1fr 1fr 160px 120px' : '1fr 160px 120px', gap: '12px' }}>
              {showPicker && (
                <div style={s.field}>
                  <label style={s.lbl}>Firma <span style={s.req}>*</span></label>
                  {/* Locked while editing: the account is what scopes the batch,
                      and moving a posted statement to another one is not an edit. */}
                  <select style={s.select} value={company} onChange={e => setCompany(e.target.value)} disabled={!!editing}>
                    <option value="">Izaberite firmu…</option>
                    {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              )}
              <div style={s.field}>
                <label style={s.lbl}>Tekući račun <span style={s.req}>*</span></label>
                <select style={s.select} value={bank} onChange={e => setBank(e.target.value)} disabled={!company || !!editing}>
                  <option value="">Izaberite banku…</option>
                  {banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
                {accountPicker}
              </div>
              <div style={s.field}>
                <label style={s.lbl}>Izvod br.</label>
                <input style={s.input} value={statementNumber} onChange={e => setStatementNumber(e.target.value)} placeholder="npr. 2026-05" />
              </div>
              <div style={s.field}>
                <label style={s.lbl}>Datum izvoda</label>
                <input type="date" style={s.input} value={statementDate}
                  onChange={e => applyStatementDate(e.target.value)} />
                <span style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '3px', lineHeight: 1.4 }}>
                  Prenosi se na svaki red koji ga i dalje prati. Red kome sami unesete datum zadržava svoj.
                </span>
              </div>
              <div style={s.field}>
                <label style={s.lbl}>Podrazumevana valuta</label>
                <select style={s.select} value={defaultCurrency} onChange={e => setDefaultCurrency(e.target.value)}>
                  {DOCUMENT_CURRENCIES.map(c => <option key={c}>{c}</option>)}
                </select>
              </div>
            </div>
          </div>

          {/* Posted statements for this account */}
          {company && bank && !editing && (
            <div style={{ ...s.section, marginTop: '-8px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', paddingBottom: '6px', borderBottom: '0.5px solid ' + DIALOG.border, marginBottom: '10px' }}
                onClick={() => setHistoryExpanded(prev => !prev)}>
                <div style={{ fontSize: '10px', fontWeight: '600', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.08em' }}>
                  🕐 Proknjiženi izvodi — ovaj račun · {defaultCurrency}
                  {historyTotal > 0 && <span style={{ marginLeft: '8px', background: DIALOG.accentFill, color: DIALOG.accent, padding: '1px 7px', borderRadius: '20px', fontSize: '10px' }}>{historyTotal}</span>}
                </div>
                <span style={{ fontSize: '10px', color: DIALOG.dim }}>{historyExpanded ? '▲ Sakrij' : '▼ Prikaži'}</span>
              </div>
              {historyExpanded && (
                importHistory.length === 0 ? (
                  <div style={{ fontSize: '12px', color: DIALOG.faint, padding: '10px 12px', background: DIALOG.raised, borderRadius: '8px', border: '0.5px solid ' + DIALOG.border }}>
                    {historyLoading ? 'Učitavanje…' : `Za ovaj račun još nema proknjiženih izvoda u ${defaultCurrency}.`}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '5px' }}>
                    {importHistory.map(log => (
                      <div key={log.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '8px 12px', background: DIALOG.raised, borderRadius: '8px', border: '0.5px solid ' + DIALOG.border }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '12px', fontWeight: '500', color: DIALOG.text }}>
                            {log.file_name || 'Ručni unos'}
                            {log.default_currency && (
                              <span style={{ marginLeft: '8px', fontSize: '10px', color: DIALOG.dim, fontWeight: '400' }}>{log.default_currency}</span>
                            )}
                          </div>
                          <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>
                            {log.date_from && log.date_to ? `${log.date_from} → ${log.date_to}` : log.date_from || '—'}
                            {log.row_count ? ` · stavki: ${log.row_count}` : ''}
                            {log.note ? ` · ${log.note}` : ''}
                          </div>
                        </div>
                        <div style={{ fontSize: '11px', color: DIALOG.dim, whiteSpace: 'nowrap' as const }}>
                          {new Date(log.created_at).toLocaleDateString('sr-Latn-RS')}
                        </div>
                        <div style={{ fontSize: '10px', padding: '2px 8px', borderRadius: '20px', background: DIALOG.accentFill, color: DIALOG.accent, whiteSpace: 'nowrap' as const }}>✓ Proknjiženo</div>
                        {/* Without a batch id nothing ties the statement's rows
                            together, so there is no statement to reopen. Say so
                            here rather than offering a button that cannot work. */}
                        {log.filing_ref ? (
                          <>
                            <button
                              style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 11px', border: '0.5px solid ' + DIALOG.border, borderRadius: '6px', background: 'transparent', color: DIALOG.dim, cursor: loadingStatement ? 'wait' : 'pointer', whiteSpace: 'nowrap' as const }}
                              disabled={loadingStatement}
                              onClick={() => startEdit(log)}>✎ Izmeni</button>
                            <button
                              style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 11px', border: '0.5px solid ' + DIALOG.red, borderRadius: '6px', background: 'transparent', color: DIALOG.red, cursor: deleting ? 'wait' : 'pointer', whiteSpace: 'nowrap' as const, opacity: deleting === log.filing_ref ? 0.6 : 1 }}
                              disabled={!!deleting}
                              title="Obriši ovaj izvod i sve transakcije, raspodele i rate koje je napravio"
                              onClick={() => deleteStatement(log)}>
                              {deleting === log.filing_ref ? '…' : '🗑 Obriši'}
                            </button>
                          </>
                        ) : (
                          <span style={{ fontSize: '10px', color: DIALOG.faint, padding: '4px 6px', whiteSpace: 'nowrap' as const }}
                            title="Ovaj izvod je proknjižen pre nego što su stavke praćene kao celina, pa se ne mogu povezati sa njim. Izmenite te transakcije pojedinačno.">
                            nepovezano
                          </span>
                        )}
                      </div>
                    ))}

                    {/* Paged rather than capped: the whole history is reachable
                        without the list taking over the dialog. */}
                    {importHistory.length < historyTotal && (
                      <button
                        style={{ marginTop: '4px', fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '7px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: 'transparent', color: DIALOG.dim, cursor: historyLoading ? 'wait' : 'pointer', width: '100%' }}
                        disabled={historyLoading}
                        onClick={() => setHistoryLimit(n => n + HISTORY_PAGE)}>
                        {historyLoading ? 'Učitavanje…' : `Učitaj još — starijih: ${historyTotal - importHistory.length}`}
                      </button>
                    )}
                    {importHistory.length >= historyTotal && historyTotal > HISTORY_PAGE && (
                      <div style={{ fontSize: '10px', color: DIALOG.faint, textAlign: 'center' as const, paddingTop: '4px' }}>
                        Prikazano svih {historyTotal}
                      </div>
                    )}
                  </div>
                )
              )}

              {/* Statements posted before their rows were tracked as a batch.
                  Nothing ties those rows to the entry, so they cannot be
                  filtered by currency or reopened — but they are still history
                  and should not simply disappear. */}
              {historyExpanded && unlinkedCount > 0 && (
                <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: '0.5px solid ' + DIALOG.borderSoft }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', cursor: 'pointer' }}
                    onClick={() => setShowUnlinked(v => !v)}>
                    <span style={{ fontSize: '10px', color: DIALOG.faint }}>
                      Stariji izvodi koji nisu povezani sa stavkama: {unlinkedCount} — bez valute, ne mogu se ponovo otvoriti
                    </span>
                    <span style={{ fontSize: '10px', color: DIALOG.dim, whiteSpace: 'nowrap' as const }}>
                      {showUnlinked ? '▲ Sakrij' : '▼ Prikaži'}
                    </span>
                  </div>

                  {showUnlinked && (
                    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '4px', marginTop: '8px' }}>
                      {unlinkedLogs.map(log => (
                        <div key={log.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '7px 12px', background: DIALOG.panel, borderRadius: '8px', border: '0.5px solid ' + DIALOG.borderSoft, opacity: 0.75 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: '12px', color: DIALOG.dim }}>{log.file_name || 'Ručni unos'}</div>
                            <div style={{ fontSize: '10px', color: DIALOG.faint, marginTop: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>
                              {log.date_from && log.date_to ? `${log.date_from} → ${log.date_to}` : log.date_from || '—'}
                              {log.row_count ? ` · stavki: ${log.row_count}` : ''}
                            </div>
                          </div>
                          <div style={{ fontSize: '11px', color: DIALOG.faint, whiteSpace: 'nowrap' as const }}>
                            {new Date(log.created_at).toLocaleDateString('sr-Latn-RS')}
                          </div>
                          <span style={{ fontSize: '10px', color: DIALOG.faint, whiteSpace: 'nowrap' as const }}
                            title="Izmenite ove transakcije pojedinačno na strani Transakcije.">
                            nepovezano
                          </span>
                        </div>
                      ))}
                      {unlinkedLogs.length < unlinkedCount && (
                        <button
                          style={{ marginTop: '2px', fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '6px', border: '0.5px solid ' + DIALOG.borderSoft, borderRadius: '8px', background: 'transparent', color: DIALOG.faint, cursor: 'pointer', width: '100%' }}
                          onClick={() => setUnlinkedLimit(n => n + HISTORY_PAGE)}>
                          Učitaj još — starijih: {unlinkedCount - unlinkedLogs.length}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Editing a posted statement */}
          {editing && (
            <div style={{ ...s.section, marginTop: '-8px' }}>
              <div style={{ background: DIALOG.blueFill, border: '0.5px solid var(--blue-a30)', borderRadius: '10px', padding: '12px 14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginBottom: '10px' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '13px', fontWeight: '600', color: DIALOG.blue }}>✎ Izmena: {editing.label}</div>
                    <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '3px' }}>
                      Sačuvana stavka se ispravlja u dijalogu transakcije i čuva se kada je tamo potvrdite. „Sačuvaj izmene“ upisuje stavke koje ovde dodate i uklanja one označene sa ×.
                    </div>
                    {!editing.accountId && (
                      <div style={{ fontSize: '11px', color: DIALOG.amber, marginTop: '4px' }}>{LEGACY_EDIT}</div>
                    )}
                  </div>
                  <button style={{ ...s.btnGhost, fontSize: '12px', padding: '6px 14px', whiteSpace: 'nowrap' as const }} onClick={() => confirmLeave(exitEdit)}>
                    ✕ Otkaži izmenu
                  </button>
                </div>
                <div style={s.field}>
                  <label style={s.lbl}>Opis izvoda</label>
                  <input style={{ ...s.input, width: '100%', boxSizing: 'border-box' as const }}
                    value={editDescription}
                    onChange={e => setEditDescription(e.target.value)}
                    placeholder="Šta ovaj izvod obuhvata" />
                </div>
              </div>
            </div>
          )}

          {/* Rows */}
          <div style={s.section}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
              <div style={s.sectionTitle}>
                {editing ? 'Stavke izvoda — kliknite na sačuvanu stavku da je ispravite' : 'Transakcije — kliknite na red da ga razvrstate'}
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <span style={{ fontSize: '11px', color: DIALOG.dim }}>ispravnih: {validRows.length}</span>
                <button style={s.addRowBtn} onClick={addRow}>+ Dodaj red</button>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '6px' }}>
              {rows.map((row) => {
                // A saved row of the statement being edited — either table, a
                // credit payment too — opens in the entry dialog, which saves
                // it on confirm. Its cells here are read-only.
                const opensDialog = !!editing && !!row.tx_id
                const isExpanded = expandedRow === row.id && !opensDialog
                /** A click on a cell of a saved row reaches the row, and opens it. */
                const keepClick = (e: React.MouseEvent) => { if (!opensDialog) e.stopPropagation() }
                const hasAmount = parseFloat(row.debit) > 0 || parseFloat(row.credit) > 0
                const isValid = row.date && hasAmount
                // Money that came in, filed as an expense: it will be stored
                // with a minus and reduce that expense. The same inputs as the
                // `sign` at posting; an advance never is one.
                const isRefund = isRefundLine(rowLine(row), row.tx_type, row.tx_subtype)
                  && !effectiveAdvance(row.tx_type, row.tx_subtype, row.is_advance)
                const plSubs = getPlSubs(row.pl_category_id)
                const linkedInvoice = openInvoices.find(i => i.id === row.linked_invoice_id)
                const rowPartnerAccounts = getPartnerAccounts(row.partner_id)

                // A credit payment is shown compact: it settles instalments and
                // writes principal and interest rows of its own, so it is never
                // changed in this grid. While a statement is edited it opens
                // in the entry dialog like any saved row.
                if (row.locked) {
                  const { amount } = rowAmount(row)
                  return (
                    <div key={row.id} data-testid="statement-row" style={{
                      border: '1px solid ' + DIALOG.border, borderRadius: '10px',
                      background: DIALOG.panel, padding: '10px 12px',
                      display: 'flex', alignItems: 'center', gap: '12px',
                      ...(opensDialog ? { cursor: 'pointer' } : {}),
                    }}
                      onClick={opensDialog ? () => { openSavedRow(row) } : undefined}>
                      <span style={{ fontSize: '13px' }}>🏦</span>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: '12px', color: DIALOG.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>
                          {row.description || 'Otplata kredita'}
                        </div>
                        <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '2px' }}>
                          {row.date} · {fmtMoney(amount, row.currency || defaultCurrency)}
                        </div>
                      </div>
                      {opensDialog ? (
                        <div style={{ fontSize: '10px', padding: '2px 9px', borderRadius: '20px', background: DIALOG.blueFill, color: DIALOG.blue, whiteSpace: 'nowrap' as const }}
                          title="Otplate kredita zatvaraju rate i knjiže svoje stavke glavnice i kamate. Kliknite da je otvorite u dijalogu transakcije.">
                          🏦 Otplata kredita — otvara se u dijalogu transakcije
                        </div>
                      ) : (
                        <div style={{ fontSize: '10px', padding: '2px 9px', borderRadius: '20px', background: DIALOG.blueFill, color: DIALOG.blue, whiteSpace: 'nowrap' as const }}
                          title="Otplate kredita zatvaraju rate i knjiže svoje stavke glavnice i kamate. Menjajte ih na ekranu Krediti.">
                          🔒 Kredit — ne menja se ovde
                        </div>
                      )}
                    </div>
                  )
                }

                return (
                  <div key={row.id} data-testid="statement-row" style={{
                    border: isExpanded ? '1.5px solid ' + DIALOG.accent : isValid ? '1px solid ' + DIALOG.accentSoft : '1px solid ' + DIALOG.border,
                    borderRadius: '10px',
                    // NOTE: no overflow:hidden here so dropdowns can overlay other rows
                    background: DIALOG.raised,
                  }}>
                    {/* Row header — always visible */}
                    <div style={{ display: 'grid', gridTemplateColumns: '130px 1fr 1fr 100px 100px 70px auto 32px', gap: '6px', alignItems: 'center', padding: '8px 10px', cursor: 'pointer' }}
                      onClick={() => { if (opensDialog) openSavedRow(row); else setExpandedRow(isExpanded ? null : row.id) }}>
                      <input type="date" style={s.cellInput} value={row.date} readOnly={opensDialog}
                        onChange={e => { e.stopPropagation(); updateRow(row.id, { date: e.target.value }) }}
                        onClick={keepClick} />

                      {/* Partner search with dropdown */}
                      <div style={{ position: 'relative' as const }} onClick={keepClick}>
                        <input style={s.cellInput} value={partnerSearch[row.id] ?? row.partner_name} readOnly={opensDialog}
                          onChange={e => {
                            setPartnerSearch(prev => ({ ...prev, [row.id]: e.target.value }))
                            updateRow(row.id, { partner_name: e.target.value, partner_id: null })
                          }}
                          onFocus={() => { if (!opensDialog) setPartnerFieldFocus(row.id) }}
                          onBlur={() => setPartnerFieldFocus(f => (f === row.id ? null : f))}
                          placeholder="Naziv partnera" />
                        {!opensDialog && !row.partner_id && (partnerFieldFocus === row.id || (partnerSearch[row.id] ?? '').length > 0) && (
                          <div style={{ position: 'absolute' as const, top: '100%', left: 0, right: 0, background: DIALOG.panel, border: '1px solid ' + DIALOG.border, borderRadius: '6px', zIndex: 200, boxShadow: '0 8px 24px var(--shade-a15)', maxHeight: '240px', overflowY: 'auto' as const }}>
                            {partners.filter(p => p.name.toLowerCase().includes((partnerSearch[row.id] ?? row.partner_name).toLowerCase())).slice(0, 8).map(p => (
                              <div key={p.id} style={{ padding: '7px 10px', fontSize: '12px', cursor: 'pointer', borderBottom: '0.5px solid ' + DIALOG.borderSoft, display: 'flex', flexDirection: 'column' as const }}
                                onMouseDown={e => {
                                  e.preventDefault()
                                  updateRow(row.id, { partner_name: p.name, partner_id: p.id })
                                  setPartnerSearch(prev => ({ ...prev, [row.id]: p.name }))
                                }}>
                                <span style={{ fontWeight: '500', color: DIALOG.text }}>{p.name}</span>
                                {allPartnerAccounts.filter(pa => pa.partner_id === p.id).length > 0 && (
                                  <span style={{ fontSize: '10px', color: 'var(--text-2)' }}>
                                    računa: {allPartnerAccounts.filter(pa => pa.partner_id === p.id).length}
                                  </span>
                                )}
                              </div>
                            ))}
                            {(partnerSearch[row.id] ?? row.partner_name).trim() !== '' && partners.filter(p => p.name.toLowerCase().includes((partnerSearch[row.id] ?? row.partner_name).toLowerCase())).length === 0 && (
                              <div style={{ padding: '7px 10px', fontSize: '12px', color: DIALOG.faint }}>Novi partner: „{partnerSearch[row.id] ?? row.partner_name}“</div>
                            )}
                            {/* Always the last choice: the partner with its PIB, MB and accounts
                                (NBS register), set on this row. Without it, a typed name is
                                still saved as a partner with only a name, as before. */}
                            <div style={{ padding: '8px 10px', borderTop: '0.5px solid ' + DIALOG.border, background: DIALOG.raised }}>
                              <button
                                style={{ fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '5px 12px', border: '0.5px solid ' + DIALOG.accent, borderRadius: '6px', background: 'transparent', color: DIALOG.accent, cursor: 'pointer', width: '100%' }}
                                onMouseDown={e => {
                                  e.preventDefault()
                                  setPartnerDialogRow({ rowId: row.id, initialName: (partnerSearch[row.id] ?? row.partner_name).trim(), initialAccount: row.account_number || '' })
                                }}>
                                ➕ Dodaj novog partnera (uz pretragu NBS)
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      <input style={s.cellInput} value={row.description} readOnly={opensDialog}
                        onChange={e => { e.stopPropagation(); updateRow(row.id, { description: e.target.value }) }}
                        onClick={keepClick} placeholder="Opis" />
                      <input type="number" style={{ ...s.cellInput, color: parseFloat(row.debit) > 0 ? DIALOG.red : DIALOG.text }}
                        value={row.debit} placeholder="Isplata" readOnly={opensDialog}
                        onChange={e => {
                          e.stopPropagation()
                          updateRow(row.id, {
                            debit: e.target.value, credit: e.target.value ? '' : row.credit,
                            // Money out is an expense, until somebody says what it is.
                            ...(!row.subtype_chosen && e.target.value ? { tx_subtype: 'expense' as const } : {}),
                          })
                        }}
                        onClick={keepClick} />
                      {/* A refund is typed here too, as the magnitude that came
                          in; it keeps the green of money in, and the tag beside
                          the summary says in words that it reduces an expense. */}
                      <input type="number" style={{ ...s.cellInput, color: parseFloat(row.credit) > 0 ? DIALOG.accent : DIALOG.text }}
                        value={row.credit} placeholder="Uplata" readOnly={opensDialog}
                        onChange={e => {
                          e.stopPropagation()
                          updateRow(row.id, {
                            credit: e.target.value, debit: e.target.value ? '' : row.debit,
                            // Money in is revenue, until somebody says what it is.
                            ...(!row.subtype_chosen && e.target.value ? { tx_subtype: 'revenue' as const } : {}),
                          })
                        }}
                        onClick={keepClick} />
                      <select style={s.cellInput} value={row.currency} disabled={opensDialog}
                        onChange={e => { e.stopPropagation(); updateRow(row.id, { currency: e.target.value }) }}
                        onClick={keepClick}>
                        {DOCUMENT_CURRENCIES.map(c => <option key={c}>{c}</option>)}
                      </select>
                      <div style={{ fontSize: '10px', color: DIALOG.dim, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>
                        {hasAmount && effectiveAdvance(row.tx_type, row.tx_subtype, row.is_advance) && (
                          <span style={{ ...ADVANCE_BADGE_STYLE, marginRight: '4px' }}>{ADVANCE_LABEL}</span>
                        )}
                        {isRefund && (
                          <span style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: DIALOG.accentFill, color: DIALOG.accent, marginRight: '4px' }}>{REFUND_TAG}</span>
                        )}
                        {hasAmount ? getRowSummary(row) : <span style={{ color: DIALOG.faint }}>kliknite da razvrstate</span>}
                        {opensDialog && row.stored_split && <> · <span>podeljeno na više troškova</span></>}
                        {opensDialog && <span data-testid="opens-dialog"> · ✎ otvara se u dijalogu transakcije</span>}
                        {row.link_owed && (
                          <span data-testid="link-owed" style={{ fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px', background: DIALOG.amberFill, color: DIALOG.amber, marginLeft: '6px' }}>
                            Proknjiženo — faktura još nije vezana; Sačuvaj ponovo je vezuje
                          </span>
                        )}
                      </div>
                      <button style={{ background: 'none', border: 'none', color: DIALOG.faint, fontSize: '15px', cursor: 'pointer', padding: '2px' }}
                        onClick={e => { e.stopPropagation(); removeRow(row.id) }}>×</button>
                    </div>

                    {/* A saved row may still close a SEF invoice from before
                        books start: only that picker, never the whole panel. */}
                    {opensDialog && savedPickable(row) && booksStart && row.partner_id && (
                      <div data-testid="saved-pre-books" style={{ padding: '0 10px 8px' }}>
                        <button style={{ ...s.addRowBtn, fontSize: '11px', padding: '4px 10px', borderColor: DIALOG.amber, color: DIALOG.amber }}
                          onClick={e => { e.stopPropagation(); setPreBooksOpenRow(preBooksOpenRow === row.id ? null : row.id) }}>
                          💳 Zatvori fakturu sa SEF-a {PRE_BOOKS_PICK_TEXT.label(booksStart)}
                        </button>
                        {preBooksOpenRow === row.id && preBooksPicker(row)}
                        {preBooksPickNote(row)}
                        {preBooksPickOf(row) && (
                          <button style={{ ...s.btnGhost, fontSize: '11px', padding: '4px 10px', marginTop: '6px' }}
                            onClick={e => {
                              e.stopPropagation()
                              updateRow(row.id, { linked_invoice_id: '', pre_books: null, tx_type: row.seed?.tx_type || row.tx_type })
                            }}>
                            Poništi izbor
                          </button>
                        )}
                      </div>
                    )}

                    {/* Expanded classification panel */}
                    {isExpanded && (
                      <div style={{ padding: '14px 16px', borderTop: '0.5px solid ' + DIALOG.border, background: DIALOG.panel, borderRadius: '0 0 9px 9px' }}>

                        {/* Transaction type */}
                        <div style={s.classTitle}>Tip transakcije</div>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginBottom: '14px' }}>
                          {[
                            { id: 'direct', icon: '⚡', label: 'Direktna transakcija', sub: 'Direktno utiče na P&L', activeColor: DIALOG.accent, activeBg: DIALOG.accentFill },
                            { id: 'invoice_payment', icon: '💳', label: 'Plaćanje fakture', sub: 'Zatvara otvorene fakture', activeColor: DIALOG.blue, activeBg: DIALOG.blueFill },
                            { id: 'passthrough', icon: '🔄', label: 'Prolazna stavka', sub: 'Novac u prolazu', activeColor: DIALOG.amber, activeBg: DIALOG.amberFill },
                            { id: 'credit_payment', icon: '🏦', label: 'Otplata kredita', sub: 'Zatvara rate', activeColor: DIALOG.blue, activeBg: DIALOG.blueFill },
                          ].map(t => {
                            // While editing, a saved row cannot change what
                            // table it lives in, and a credit payment cannot
                            // change at all. See allowedTypes for why.
                            const selectable = !editing || allowedTypes(row).includes(t.id as any)
                            const active = row.tx_type === t.id
                            return (
                              <div key={t.id} style={{
                                border: active ? `1.5px solid ${t.activeColor}` : '0.5px solid ' + DIALOG.border,
                                background: active ? t.activeBg : DIALOG.raised,
                                borderRadius: '8px', padding: '9px 11px',
                                cursor: selectable ? 'pointer' : 'not-allowed',
                                opacity: selectable ? 1 : 0.4,
                              }}
                                title={selectable ? undefined : 'Proknjižena stavka ne može da se promeni u ovaj tip'}
                                onClick={() => { if (selectable) updateRow(row.id, { tx_type: t.id as any }) }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                                  <span style={{ fontSize: '13px' }}>{t.icon}</span>
                                  <span style={{ fontSize: '12px', fontWeight: '600', color: active ? t.activeColor : DIALOG.text }}>{t.label}</span>
                                </div>
                                <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '3px' }}>{t.sub}</div>
                              </div>
                            )
                          })}
                        </div>

                        {/* Pass-through */}
                        {row.tx_type === 'passthrough' && (
                          <>
                            <div style={s.classTitle}>Podaci o prolaznoj stavci</div>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '14px' }}>
                              <div style={s.field}>
                                <label style={s.lbl}>Smer</label>
                                <div style={{ display: 'flex', gap: '8px' }}>
                                  {[{ id: 'in', label: '📥 UPLATA' }, { id: 'out', label: '📤 ISPLATA' }].map(d => (
                                    <div key={d.id} style={{ flex: 1, textAlign: 'center' as const, padding: '8px', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '500',
                                      border: row.pt_direction === d.id ? `2px solid ${d.id === 'in' ? DIALOG.accent : DIALOG.red}` : '0.5px solid ' + DIALOG.border,
                                      background: row.pt_direction === d.id ? (d.id === 'in' ? DIALOG.accentFill : DIALOG.redFill) : DIALOG.raised,
                                      color: row.pt_direction === d.id ? (d.id === 'in' ? DIALOG.accent : DIALOG.red) : DIALOG.dim,
                                    }} onClick={() => updateRow(row.id, { pt_direction: d.id as any })}>{d.label}</div>
                                  ))}
                                </div>
                              </div>
                              <div style={s.field}>
                                <label style={s.lbl}>Period</label>
                                <input type="month" style={s.input} value={row.pt_period} onChange={e => updateRow(row.id, { pt_period: e.target.value })} />
                              </div>
                            </div>
                          </>
                        )}

                        {/* Invoice payment */}
                        {row.tx_type === 'invoice_payment' && (
                          <>
                            <div style={s.classTitle}>Poveži sa otvorenom fakturom</div>
                            {(parseFloat(row.debit) > 0 || parseFloat(row.credit) > 0) && !row.linked_invoice_id && !editing && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                                <button type="button"
                                  style={{ background: 'transparent', border: '0.5px solid ' + DIALOG.border, borderRadius: '6px', color: DIALOG.accent, fontSize: '11.5px', padding: '4px 10px', cursor: 'pointer' }}
                                  onClick={e => { e.stopPropagation(); makeProformaFrom(row) }}>
                                  Nov predračun iz ove uplate
                                </button>
                                <span style={{ fontSize: '11px', color: proformaWhy[row.id] ? DIALOG.red : DIALOG.faint }}>
                                  {proformaWhy[row.id] || (parseFloat(row.credit) > 0
                                    ? 'Kad je kupac uplatio bez predračuna: pravi predračun kupcu i zatvara ga ovom uplatom, bez P&L.'
                                    : 'Kad je novac pušten bez predračuna: pravi predračun i zatvara ga ovom uplatom, bez P&L.')}
                                </span>
                              </div>
                            )}
                            <div style={{ marginBottom: '14px' }}>
                              {openInvoices.length === 0 ? (
                                <div style={{ fontSize: '12px', color: DIALOG.faint, padding: '8px', background: DIALOG.raised, borderRadius: '8px' }}>
                                  Ova firma nema otvorenih faktura. Prvo izaberite firmu.
                                </div>
                              ) : (
                                <>
                                  <input
                                    style={{ ...s.input, marginBottom: '8px', width: '100%', boxSizing: 'border-box' as const }}
                                    value={invoiceSearch[row.id] || ''}
                                    onChange={e => { e.stopPropagation(); setInvoiceSearch(prev => ({ ...prev, [row.id]: e.target.value })) }}
                                    onClick={e => e.stopPropagation()}
                                    placeholder="Pretraga po partneru, broju fakture ili iznosu…"
                                  />
                                  {(() => {
                                    // Counted over the same list the picker draws
                                    // from, so the number and the absence cannot
                                    // disagree with each other.
                                    const hidden = openInvoices.filter(inv =>
                                      row.linked_invoice_id !== inv.id
                                      && invoiceClaim(inv, row.id).free.exhausted).length
                                    if (hidden === 0) return null
                                    return (
                                      <div style={{ fontSize: '11px', color: DIALOG.dim, marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                        <span>
                                          Faktura koje su već zauzete drugom stavkom: {hidden}
                                          {showTaken[row.id] ? ' — prikazane, zasivljene' : ' — skrivene'}
                                        </span>
                                        <button
                                          style={{ background: 'transparent', border: '0.5px solid ' + DIALOG.border, borderRadius: '6px', color: DIALOG.dim, fontSize: '10.5px', padding: '2px 8px', cursor: 'pointer', fontFamily: "'Inter', system-ui, sans-serif" }}
                                          onClick={e => { e.stopPropagation(); setShowTaken(prev => ({ ...prev, [row.id]: !prev[row.id] })) }}>
                                          {showTaken[row.id] ? 'Sakrij ih' : 'Prikaži ih'}
                                        </button>
                                      </div>
                                    )
                                  })()}
                                  <div style={{ maxHeight: '220px', overflowY: 'auto' as const, display: 'flex', flexDirection: 'column' as const, gap: '4px' }}>
                                    <div
                                      style={{ padding: '7px 10px', borderRadius: '7px', border: !row.linked_invoice_id ? '1.5px solid ' + DIALOG.accent : '0.5px solid ' + DIALOG.border, background: !row.linked_invoice_id ? DIALOG.accentFill : DIALOG.raised, cursor: 'pointer', fontSize: '12px', color: DIALOG.dim }}
                                      onClick={e => { e.stopPropagation(); updateRow(row.id, { linked_invoice_id: '' }) }}>
                                      — Bez fakture (samostalno) —
                                    </div>
                                    {openInvoices
                                      .filter(inv => {
                                        const q = (invoiceSearch[row.id] || '').toLowerCase()
                                        if (!q) return true
                                        return (inv.partner_name || '').toLowerCase().includes(q)
                                          || (inv.invoice_number || '').toLowerCase().includes(q)
                                          || matchesAmount(q, inv.amount, inv.amount_rsd, inv.remaining_rsd)
                                      })
                                      .filter(inv => !isHiddenForRow(
                                        invoiceClaim(inv, row.id).free,
                                        row.linked_invoice_id === inv.id,
                                        !!showTaken[row.id]))
                                      .map(inv => {
                                        const selected = row.linked_invoice_id === inv.id
                                        const remOwn = outstandingOwn(inv)
                                        // Another line of this statement may already cover it.
                                        const { free, notice } = invoiceClaim(inv, row.id)
                                        const taken = free.exhausted && !selected
                                        return (
                                          <div key={inv.id}
                                            style={{ padding: '8px 10px', borderRadius: '7px', border: selected ? '1.5px solid ' + DIALOG.accent : '0.5px solid ' + DIALOG.border, background: selected ? DIALOG.accentFill : DIALOG.raised, cursor: taken ? 'not-allowed' : 'pointer', opacity: taken ? 0.45 : 1 }}
                                            onClick={e => {
                                              e.stopPropagation()
                                              // Already settled by another line here. Picking it would
                                              // post nothing and leave the invoice it displaced open.
                                              if (taken) return
                                              updateRow(row.id, { linked_invoice_id: inv.id })
                                            }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                                              <div style={{ minWidth: 0, flex: 1 }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' as const }}>
                                                  <span style={{ fontSize: '12px', fontWeight: '600', color: DIALOG.text }}>{inv.partner_name || '—'}</span>
                                                  {inv.invoice_number && <span style={{ fontSize: '10px', color: DIALOG.dim, background: DIALOG.raised, padding: '1px 6px', borderRadius: '4px', fontFamily: 'monospace' }}>{inv.invoice_number}</span>}
                                                </div>
                                                <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '2px' }}>
                                                  {inv.invoice_date}{inv.due_date ? ` · Dospeće: ${inv.due_date}` : ''}
                                                </div>
                                              </div>
                                              <div style={{ textAlign: 'right' as const, flexShrink: 0 }}>
                                                <div style={{ fontSize: '12px', fontWeight: '600', color: DIALOG.text }}>{fmtMoney(inv.amount || 0, inv.currency || 'RSD')}</div>
                                                <div style={{ fontSize: '10px', color: remOwn > 0 ? DIALOG.red : DIALOG.accent, marginTop: '1px' }}>
                                                  Preostalo: {fmtMoney(remOwn, inv.currency || 'RSD')}
                                                </div>
                                              </div>
                                            </div>
                                            {notice && !selected && (
                                              <div style={{ fontSize: '10px', color: DIALOG.amber, marginTop: '4px' }}>{notice}</div>
                                            )}
                                          </div>
                                        )
                                    })}
                                    {/* Not while editing a saved statement: the proposed proforma is
                                        written by the first posting only. */}
                                    {!editing && rowSide(row) && advancesPayableBy(unlinkedAdvances, rowSide(row), row.partner_id)
                                      .map(a => {
                                        const selected = pendingAdvance[row.id]?.id === a.id && row.linked_invoice_id.startsWith('pending-')
                                        return (
                                          <div key={`adv-${a.id}`}
                                            style={{ padding: '7px 10px', borderRadius: '7px', border: selected ? '1.5px solid ' + DIALOG.amber : '0.5px solid ' + DIALOG.border, background: selected ? DIALOG.amberFill : DIALOG.raised, cursor: 'pointer', fontSize: '12px', color: DIALOG.text }}
                                            onClick={e => { e.stopPropagation(); makeProformaFrom(row, a) }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                                              <span><strong>{a.partner_name || '—'}</strong> · {a.invoice_number || 'bez broja'} · <span style={{ color: DIALOG.amber }}>avansni račun — plaćanje</span></span>
                                              <span style={{ fontWeight: 600 }}>{fmtMoney(Number(a.amount) || 0, a.currency || 'RSD')}</span>
                                            </div>
                                            <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '2px' }}>
                                              Uplata pravi predračun, zatvara ga i vezuje avansni račun za njega (bez P&L).
                                            </div>
                                          </div>
                                        )
                                      })}
                                  </div>
                                </>
                              )}
                              {preBooksPicker(row)}
                              {preBooksPickNote(row)}
                              {linkedInvoice && (
                                <div style={{ marginTop: '8px', background: DIALOG.blueFill, border: '0.5px solid ' + DIALOG.blue, borderRadius: '8px', padding: '8px 12px', fontSize: '12px', color: DIALOG.blue }}>
                                  💳 Zatvara: <strong>{linkedInvoice.partner_name}</strong>
                                  {linkedInvoice.invoice_number && ` · ${linkedInvoice.invoice_number}`}
                                  {' · '}<strong>{fmtMoney(linkedInvoice.amount || 0, linkedInvoice.currency || 'RSD')}</strong>
                                  {' · '}Preostalo: <strong>{fmtMoney(outstandingOwn(linkedInvoice), linkedInvoice.currency || 'RSD')}</strong>
                                </div>
                              )}
                              {(() => {
                                // Indexed: settled at the index currency's rate
                                // on the line's date, the difference booked by
                                // itself. Only the template is asked.
                                if (!linkedInvoice || !settlesAsIndexed(linkedInvoice)) return null
                                const script = fxScripts.find(sc => sc.id === row.fx_script_id)
                                  || findCurrencyDifference(fxScripts)
                                return (
                                  <div style={s.fxBox}>
                                    <div style={{ ...s.fxNote, marginTop: 0 }}>
                                      Faktura {linkedInvoice.invoice_number || 'bez broja'} je vezana za {linkedInvoice.index_currency}:
                                      zatvara se po kursu {linkedInvoice.index_currency} na dan {row.date ? srDate(row.date) : 'stavke'}, a njena
                                      kursna razlika se knjiži automatski.
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
                                      <span style={{ fontSize: '11.5px', color: DIALOG.dim, whiteSpace: 'nowrap' as const }}>Razvrstaj kao</span>
                                      <select style={{ ...s.select, flex: 1 }} value={script?.id || ''}
                                        onChange={e => updateRow(row.id, { fx_script_id: e.target.value })}>
                                        {fxScripts.length === 0 && <option value="">Nema sačuvanih šablona</option>}
                                        {fxScripts.map(sc => (
                                          <option key={sc.id} value={sc.id}>{sc.name} — {sc.pl_category}</option>
                                        ))}
                                      </select>
                                    </div>
                                    {!script && (
                                      <div style={{ ...s.fxNote, color: DIALOG.red }}>
                                        Nema šablona za kursne razlike, pa nema klasifikacije pod kojom bi se ovo proknjižilo.
                                      </div>
                                    )}
                                  </div>
                                )
                              })()}
                              {(() => {
                                // An invoice indexed to another currency never
                                // settles exactly. What is left is not a part
                                // payment.
                                const fx = fxFor(row)
                                if (!fx) return null
                                if (fx.difference.kind === 'allocate-first') return null
                                if (!isBookable(fx.difference)) return null
                                const script = fxScripts.find(sc => sc.id === row.fx_script_id)
                                  || findCurrencyDifference(fxScripts)
                                return (
                                  <div style={s.fxBox}>
                                    <label style={s.fxHead}>
                                      <input type="checkbox" checked={row.fx_book}
                                        onChange={e => updateRow(row.id, { fx_book: e.target.checked })}
                                        style={{ accentColor: DIALOG.accent, cursor: 'pointer' }} />
                                      <span>
                                        Proknjiži {fx.difference.kind === 'gain' ? 'pozitivnu' : 'negativnu'} kursnu razliku od{' '}
                                        <strong>{formatMoney(fx.amountOwn, fx.currency)}</strong>
                                      </span>
                                    </label>
                                    <div style={s.fxNote}>{fx.difference.note}</div>
                                    {row.fx_book && (
                                      <>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
                                          <span style={{ fontSize: '11.5px', color: DIALOG.dim, whiteSpace: 'nowrap' as const }}>Razvrstaj kao</span>
                                          <select style={{ ...s.select, flex: 1 }} value={script?.id || ''}
                                            onChange={e => updateRow(row.id, { fx_script_id: e.target.value })}>
                                            {fxScripts.length === 0 && <option value="">Nema sačuvanih šablona</option>}
                                            {fxScripts.map(sc => (
                                              <option key={sc.id} value={sc.id}>{sc.name} — {sc.pl_category}</option>
                                            ))}
                                          </select>
                                        </div>
                                        {!script && (
                                          <div style={{ ...s.fxNote, color: DIALOG.red }}>
                                            Nema šablona za kursne razlike, pa nema klasifikacije pod
                                            kojom bi se ovo proknjižilo. Napravite šablon „Kursne
                                            razlike“ dugmetom + Novi iznad.
                                          </div>
                                        )}
                                      </>
                                    )}
                                  </div>
                                )
                              })()}
                            </div>
                          </>
                        )}

                        {/* Direct — subtype */}
                        {row.tx_type === 'direct' && (
                          <>
                            {/* ONE LINE OF THE STATEMENT, SEVERAL COSTS.
                                Only on a direct row: an invoice payment has
                                no P&L of its own to divide — it closes a bill
                                classified when it was raised. */}
                            {!effectiveAdvance(row.tx_type, row.tx_subtype, row.is_advance) && <SplitEditor
                              parent={{
                                // A magnitude, for a refund as well: the lines
                                // are typed positive and the minus is put on
                                // them when the row is posted.
                                amount: parseFloat(row.debit) || parseFloat(row.credit) || 0,
                                // The book figures are worked out at post
                                // time from the official rate for the day, so
                                // they are not known here. The lines still
                                // have to add up in the currency the bank
                                // moved, which is the figure a person is
                                // looking at.
                                currency: row.currency || undefined,
                              }}
                              lines={row.pl_splits}
                              onChange={lines => {
                                // The row's own classification follows the
                                // biggest line, because the ledger lists it
                                // and a row showing nothing under P&L
                                // Category reads as one somebody forgot.
                                const from = classificationFromSplit(lines)
                                // The project moves between the row and its
                                // lines by one rule — never on both at once.
                                const moved = splitProjectChange(
                                  row.pl_splits, lines, projectIdFromInput(row.project_id))
                                updateRow(row.id, {
                                  pl_splits: moved.lines,
                                  project_id: projectIdToInput(moved.parentProjectId),
                                  // A split of expenses IS the choice of
                                  // Trošak — the Podtip cards are locked while
                                  // it stands, so it is the only chance to
                                  // make it. On an uplata, a refund.
                                  ...(!row.subtype_chosen && lines.length > 0
                                    ? { tx_subtype: 'expense' as const, subtype_chosen: true } : {}),
                                  ...(from ? {
                                    pl_category_name: from.pl_category,
                                    pl_subcategory_name: from.pl_subcategory,
                                    department_name: from.department,
                                  } : {}),
                                })
                              }}
                              companyId={company || null}
                              scripts={quickFillScripts as any}
                              classification={{ plCategories, plSubcategories, departments }}
                              client={supabase}
                              onScriptsChanged={refreshQfScripts}
                              hint="Jedna stavka izvoda, dva ili više troškova — svaki sa svojom klasifikacijom."
                            />}

                            {row.pl_splits.length > 0 && (
                              <div style={{ fontSize: '11.5px', color: DIALOG.amber, margin: '2px 0 10px', lineHeight: 1.55 }}>
                                Klasifikacija ispod je preuzeta iz najveće stavke podele i zaključana
                                je dok podela postoji. P&amp;L čita podelu; ovo je ono pod čim glavna
                                knjiga vodi stavku. Svaka stavka podele nosi svoj projekat.
                              </div>
                            )}
                            <div style={{
                              ...(row.pl_splits.length > 0
                                ? { opacity: 0.5, pointerEvents: 'none' as const, userSelect: 'none' as const }
                                : {}),
                            }}>
                            <div style={s.classTitle}>Podtip</div>
                            <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
                              {[{ id: 'expense', label: '📤  Trošak' }, { id: 'revenue', label: '📥  Prihod' }].map(sub => (
                                <div key={sub.id} style={{ flex: 1, textAlign: 'center' as const, padding: '9px', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '500',
                                  border: row.tx_subtype === sub.id ? `1.5px solid ${sub.id === 'expense' ? DIALOG.red : DIALOG.accent}` : '0.5px solid ' + DIALOG.border,
                                  background: row.tx_subtype === sub.id ? (sub.id === 'expense' ? DIALOG.redFill : DIALOG.accentFill) : DIALOG.raised,
                                  color: row.tx_subtype === sub.id ? (sub.id === 'expense' ? DIALOG.red : DIALOG.accent) : DIALOG.dim,
                                }} onClick={() => updateRow(row.id, { tx_subtype: sub.id as any, subtype_chosen: true })}>{sub.label}</div>
                              ))}
                            </div>

                            {/* Expense classification */}
                            {row.tx_subtype === 'expense' && (
                              <>
                                {isRefund && (
                                  <div style={{ fontSize: '11.5px', color: DIALOG.accent, margin: '-6px 0 12px', lineHeight: 1.55 }}>
                                    {REFUND_LINE_NOTE}
                                  </div>
                                )}
                                <div style={s.classTitle}>P&L klasifikacija</div>
                                <div style={{ marginBottom: '10px', display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                                  <div style={{ flex: 1, position: 'relative' as const }}>
                                    <div style={{ position: 'relative' as const }}>
                                      <input
                                        style={{ width: '100%', boxSizing: 'border-box' as const, fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 28px 7px 10px', border: `1px solid ${qfOpen === row.id ? DIALOG.accent : 'var(--entity-constel-a30)'}`, borderRadius: '8px', background: 'var(--entity-constel-a05)', color: DIALOG.accent, outline: 'none' }}
                                        value={qfSearch[row.id] || ''}
                                        onChange={e => setQfSearch(prev => ({ ...prev, [row.id]: e.target.value }))}
                                        onFocus={() => setQfOpen(row.id)}
                                        onBlur={() => setTimeout(() => setQfOpen(null), 150)}
                                        placeholder="⚡ Brza popuna — kliknite ili pretražite…"
                                      />
                                      <span style={{ position: 'absolute' as const, right: '10px', top: '50%', transform: 'translateY(-50%)', fontSize: '10px', color: DIALOG.accent, pointerEvents: 'none' as const }}>
                                        {qfOpen === row.id ? '▲' : '▼'}
                                      </span>
                                    </div>
                                    {qfOpen === row.id && (
                                      <div style={{ position: 'absolute' as const, top: '100%', left: 0, right: 0, background: DIALOG.panel, border: '0.5px solid ' + DIALOG.accent, borderRadius: '8px', zIndex: 300, maxHeight: '200px', overflowY: 'auto' as const, marginTop: '2px', boxShadow: '0 8px 24px var(--shade-a12)' }}>
                                        {(() => {
                                          const filtered = quickFillScripts.filter(sc =>
                                            !(qfSearch[row.id]) ||
                                            sc.name.toLowerCase().includes((qfSearch[row.id] || '').toLowerCase()) ||
                                            sc.pl_category.toLowerCase().includes((qfSearch[row.id] || '').toLowerCase()) ||
                                            sc.department.toLowerCase().includes((qfSearch[row.id] || '').toLowerCase())
                                          )
                                          return filtered.length === 0
                                            ? <div style={{ padding: '10px 12px', fontSize: '12px', color: DIALOG.dim }}>Nema rezultata za „{qfSearch[row.id]}“</div>
                                            : filtered.map(sc => (
                                                <div key={sc.id}
                                                  style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '0.5px solid ' + DIALOG.borderSoft, display: 'flex', flexDirection: 'column' as const, gap: '2px' }}
                                                  onMouseDown={e => {
                                                    e.preventDefault()
                                                    applyQuickFillRow(row.id, sc.id)
                                                    setQfSearch(prev => ({ ...prev, [row.id]: '' }))
                                                    setQfOpen(null)
                                                  }}>
                                                  <span style={{ fontSize: '12px', fontWeight: '500', color: DIALOG.accent }}>{sc.icon} {sc.name}</span>
                                                  <span style={{ fontSize: '10px', color: DIALOG.dim }}>{sc.pl_category}{sc.department ? ` · ${sc.department}` : ''}</span>
                                                </div>
                                              ))
                                        })()}
                                      </div>
                                    )}
                                  </div>
                                  <button
                                    style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 10px', border: '1px solid var(--entity-constel-a30)', borderRadius: '6px', background: 'var(--entity-constel-a08)', color: DIALOG.accent, cursor: 'pointer', whiteSpace: 'nowrap' as const, flexShrink: 0 }}
                                    onClick={e => { e.stopPropagation(); setQfEditing({ ...EMPTY_SCRIPT, id: `script_${Date.now()}` }); setQfDialogOpen(true) }}>
                                    + Novi
                                  </button>
                                  <button
                                    style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '6px', background: 'transparent', color: DIALOG.dim, cursor: 'pointer', whiteSpace: 'nowrap' as const, flexShrink: 0 }}
                                    onClick={e => { e.stopPropagation(); setQfEditing(null); setQfDialogOpen(true) }}>
                                    ✎ Izmeni
                                  </button>
                                </div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
                                  <div style={s.field}>
                                    <label style={s.lbl}>P&L kategorija</label>
                                    <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                                    <SearchableSelect value={row.pl_category_id}
                                      onChange={v => { const c = plCategories.find(x => x.id === v); updateRow(row.id, { ...EXPENSE_CHOSEN, pl_category_id: v, pl_category_name: c?.name || '', pl_subcategory_id: '', pl_subcategory_name: '' }) }}
                                      options={plCategories.map(c => ({ value: c.id, label: c.name }))}
                                      allLabel="Izaberite kategoriju…" searchPlaceholder="Pretraga kategorija…"
                                      style={{ ...pickerChrome, flex: 1 }} />
                                    <InlineCategoryAdd table="pl_categories"
                                      currentCount={plCategories.length}
                                      onAdded={item => { setPlCategories(prev => [...prev, { ...item, type: 'expense', sort_order: prev.length + 1 }]); updateRow(row.id, { ...EXPENSE_CHOSEN, pl_category_id: item.id, pl_category_name: item.name, pl_subcategory_id: '', pl_subcategory_name: '' }) }} />
                                    </div>
                                  </div>
                                  <div style={s.field}>
                                    <label style={s.lbl}>Potkategorija</label>
                                    <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                                    <SearchableSelect value={row.pl_subcategory_id}
                                      onChange={v => { const sub = plSubcategories.find(x => x.id === v); updateRow(row.id, { ...EXPENSE_CHOSEN, pl_subcategory_id: v, pl_subcategory_name: sub?.name || '' }) }}
                                      options={plSubs.map(sub => ({ value: sub.id, label: sub.name }))}
                                      allLabel="Izaberite potkategoriju…" searchPlaceholder="Pretraga potkategorija…"
                                      disabled={!row.pl_category_id || plSubs.length === 0}
                                      style={{ ...pickerChrome, flex: 1 }} />
                                    <InlineCategoryAdd table="pl_subcategories" parentId={row.pl_category_id} parentField="category_id"
                                      currentCount={plSubs.length} disabled={!row.pl_category_id}
                                      onAdded={item => { setPlSubcategories(prev => [...prev, { ...item, category_id: row.pl_category_id, sort_order: prev.length + 1 }]); updateRow(row.id, { ...EXPENSE_CHOSEN, pl_subcategory_id: item.id, pl_subcategory_name: item.name }) }} />
                                    </div>
                                  </div>
                                </div>

                                <div style={s.classTitle}>Sektor</div>
                                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
                                  <div style={s.field}>
                                    <label style={s.lbl}>Sektor</label>
                                    <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                                    <SearchableSelect value={row.department_id}
                                      onChange={v => { const d = departments.find(x => x.id === v); updateRow(row.id, { ...EXPENSE_CHOSEN, department_id: v, department_name: d?.name || '' }) }}
                                      options={departments.map(d => ({ value: d.id, label: d.name }))}
                                      allLabel="Izaberite sektor…" searchPlaceholder="Pretraga sektora…"
                                      style={{ ...pickerChrome, flex: 1 }} />
                                    <InlineCategoryAdd table="departments"
                                      currentCount={departments.length}
                                      onAdded={item => { setDepartments(prev => [...prev, { ...item, sort_order: prev.length + 1 }]); updateRow(row.id, { ...EXPENSE_CHOSEN, department_id: item.id, department_name: item.name }) }} />
                                    </div>
                                  </div>
                                </div>

                              </>
                            )}

                            {/* Cash Flow Classification */}
                            <div style={s.classTitle}>Klasifikacija novčanog toka</div>
                            {/* A refund is one-time by rule (D2): nothing to choose. */}
                            {isRefund ? (
                              <div style={{ marginBottom: '10px', fontSize: '11.5px', color: DIALOG.dim, lineHeight: 1.55 }}>
                                {REFUND_ONE_TIME_NOTE}
                              </div>
                            ) : (<>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5,1fr)', gap: '6px', marginBottom: '10px' }}>
                              {[
                                { id: 'recurring', label: '🔁 Ponavljajući' },
                                { id: 'one_time', label: '1️⃣ Jednokratni' },
                                { id: 'accrual', label: '📅 Razgraničenje' },
                                { id: 'capex', label: '🏗 Kap. izdatak' },
                                { id: 'reimbursable', label: '↩️ Refund.' },
                              ].map(a => (
                                <div key={a.id} style={{ ...s.allocBtn, padding: '6px 4px', ...(row.cf_type === a.id ? { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill } : {}) }}
                                  onClick={() => updateRow(row.id, { cf_type: row.cf_type === a.id ? '' : a.id })}>
                                  <div style={{ fontSize: '10px', fontWeight: '600', color: row.cf_type === a.id ? DIALOG.accent : DIALOG.text }}>{a.label}</div>
                                </div>
                              ))}
                            </div>
                            {row.cf_type === 'recurring' && (
                              <div style={{ marginBottom: '10px', background: DIALOG.raised, borderRadius: '8px', padding: '12px', border: '0.5px solid ' + DIALOG.border }}>
                                <div style={{ display: 'flex', gap: '6px', marginBottom: '10px' }}>
                                  {[{ id: 'monthly', label: '📆 Mesečno' }, { id: 'quarterly', label: '📊 Kvartalno' }, { id: 'yearly', label: '📅 Godišnje' }].map(f => (
                                    <div key={f.id}
                                      style={{ flex: 1, padding: '7px', border: row.cf_frequency === f.id ? '2px solid ' + DIALOG.accent : '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: row.cf_frequency === f.id ? DIALOG.accentFill : DIALOG.raised, cursor: 'pointer', textAlign: 'center' as const, fontSize: '11px', fontWeight: row.cf_frequency === f.id ? '600' : '400', color: row.cf_frequency === f.id ? DIALOG.accent : DIALOG.dim }}
                                      onClick={() => updateRow(row.id, { cf_frequency: f.id })}>{f.label}</div>
                                  ))}
                                </div>
                                <div style={s.field}>
                                  <label style={s.lbl}>Procena za sledeći mesec ({row.currency})</label>
                                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                    <input type="number" style={{ ...s.input, flex: 1 }} value={row.cf_next_month_est}
                                      onChange={e => updateRow(row.id, { cf_next_month_est: e.target.value })}
                                      placeholder={row.debit ? `Automatski: ${fmtNum(parseFloat(row.debit))}` : '0.00'} />
                                    {!row.cf_next_month_est && row.debit && (
                                      <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 10px', border: '1px solid var(--entity-constel-a30)', borderRadius: '6px', background: 'transparent', color: DIALOG.accent, cursor: 'pointer', whiteSpace: 'nowrap' as const }}
                                        onClick={() => updateRow(row.id, { cf_next_month_est: row.debit })}>
                                        Preuzmi ovaj iznos
                                      </button>
                                    )}
                                  </div>
                                  {row.debit && (
                                    <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '4px' }}>
                                      Automatski: {row.cf_frequency === 'quarterly'
                                        ? fmtNum(parseFloat(row.debit) / 3)
                                        : row.cf_frequency === 'yearly'
                                        ? fmtNum(parseFloat(row.debit) / 12)
                                        : fmtNum(parseFloat(row.debit))} {row.currency}/mes.
                                    </div>
                                  )}
                                </div>
                              </div>
                            )}
                            {row.cf_type === 'one_time' && (
                              <div style={{ marginBottom: '10px', fontSize: '11px', color: DIALOG.dim, background: DIALOG.raised, borderRadius: '6px', padding: '8px 10px' }}>
                                Jednokratni — neće ući u buduće procene.
                              </div>
                            )}
                            </>)}

                            {/* Revenue */}
                            {row.tx_subtype === 'revenue' && (
                              <>
                                {row.stored_advance && <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', cursor: 'pointer', fontSize: '12px', marginBottom: '8px' }}>
                                  <input type="checkbox" checked={!!row.is_advance}
                                    disabled={row.pl_splits.length > 0 || row.stored_split}
                                    onChange={e => updateRow(row.id, { is_advance: e.target.checked })}
                                    style={{ accentColor: DIALOG.accent, cursor: 'pointer', marginTop: '2px' }} />
                                  <span>
                                    <strong>{ADVANCE_LABEL}</strong> — primljen od investitora
                                    <span style={{ display: 'block', fontSize: '10.5px', color: DIALOG.dim, lineHeight: 1.4 }}>
                                      Obaveza, ne prihod: bez uticaja na bilans uspeha, obavezno na projektu, bez podele i bez povezivanja sa fakturom.
                                    </span>
                                  </span>
                                </label>}
                                {effectiveAdvance(row.tx_type, row.tx_subtype, row.is_advance) && !projectIdFromInput(row.project_id) && (
                                  <div style={{ fontSize: '11px', color: DIALOG.red, marginBottom: '8px' }}>
                                    Avans mora biti na projektu — izaberite projekat ispod.
                                  </div>
                                )}
                                {(() => {
                                  const hint = doubleCountHint(
                                    { type: row.tx_type, subtype: row.tx_subtype, isAdvance: row.is_advance },
                                    row.partner_id, openInvoices)
                                  return hint ? (
                                    <div style={{ fontSize: '11px', color: DIALOG.amber, background: DIALOG.amberFill, borderRadius: '6px', padding: '6px 8px', marginBottom: '10px', lineHeight: 1.5 }}>
                                      {hint}{' '}
                                      <span style={{ textDecoration: 'underline', cursor: 'pointer', fontWeight: 600 }}
                                        onClick={() => updateRow(row.id, { tx_type: 'invoice_payment', is_advance: false })}>Prebaci na plaćanje fakture</span>
                                    </div>
                                  ) : null
                                })()}
                                <div style={s.classTitle}>Vrsta prihoda</div>
                                <div style={{ marginBottom: '10px' }}>
                                  <select style={{ ...s.select, width: '100%' }} value={row.revenue_stream}
                                    onChange={e => updateRow(row.id, {
                                      revenue_stream: e.target.value,
                                      // The question is only asked on the
                                      // loan stream, so the answer may not
                                      // survive the stream being changed.
                                      drawdown_credit_id: e.target.value === REVENUE_STREAM.loans ? row.drawdown_credit_id : '',
                                    })}>
                                    <option value="">Izaberite vrstu prihoda…</option>
                                    {REVENUE_STREAMS.map(r => <option key={r}>{r}</option>)}
                                  </select>
                                </div>

                                {/* ── Is this a drawdown, and on which line? ──
                                  *
                                  * Asked where the money arrives, because that
                                  * is where it is known. The revenue row is
                                  * written exactly as it always was, for the
                                  * ledger, and the movement is recorded BESIDE
                                  * it — the home page draws its "drawn" bars
                                  * and the balance from the movement
                                  * (homeDebt.ts). One event, two books.
                                  *
                                  * Not asked while a posted statement is being
                                  * changed: saving it writes no movement, and a
                                  * question whose answer is dropped is worse
                                  * than none. A posted row is made into a
                                  * movement from its transaction.
                                  */}
                                {!editing && row.revenue_stream === REVENUE_STREAM.loans && revolvingCredits.length > 0 && (
                                  <>
                                    <div style={s.classTitle}>Povlačenje sa revolving linije</div>
                                    <div style={{ marginBottom: '10px' }}>
                                      <select style={{ ...s.select, width: '100%' }} value={row.drawdown_credit_id}
                                        onChange={e => updateRow(row.id, { drawdown_credit_id: e.target.value })}>
                                        <option value="">Nije povlačenje</option>
                                        {revolvingCredits.map((c: any) => (
                                          <option key={c.id} value={c.id}>{revolvingLineLabel(c, lineMovements[c.id] || [], row.date)}</option>
                                        ))}
                                      </select>
                                      <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '6px' }}>
                                        {row.drawdown_credit_id
                                          ? 'Prihod se knjiži tačno kao i do sada; povlačenje se upisuje pored njega i povećava dug linije.'
                                          : 'Izaberite liniju samo ako je novac povučen sa revolving linije.'}
                                      </div>
                                    </div>
                                  </>
                                )}
                              </>
                            )}

                            {/* Project — one per row; a split row's are on its lines. */}
                            {row.stored_split && (
                              <>
                                <div style={s.classTitle}>Projekat</div>
                                <div style={{ marginBottom: '10px', fontSize: '12px', color: DIALOG.dim }}>
                                  Ova stavka je podeljena na više projekata. Podelu menjajte iz Glavne knjige.
                                </div>
                              </>
                            )}
                            {row.pl_splits.length === 0 && !row.stored_split && (
                              <>
                                <div style={s.classTitle}>Projekat</div>
                                <div style={{ marginBottom: '10px' }}>
                                  <ProjectSelect
                                    value={projectIdFromInput(row.project_id)}
                                    onChange={id => updateRow(row.id, { project_id: projectIdToInput(id) })}
                                    companyId={company || null}
                                    style={{ ...pickerChrome, width: '100%' }} />
                                </div>
                              </>
                            )}
                            </div>
                          </>
                        )}

                        {/* Credit payment */}
                        {row.tx_type === 'credit_payment' && (
                          <>
                            <div style={s.classTitle}>Rate kredita</div>
                            <SystemCategoryNotice what="Otplate kredita" roles={CREDIT_ROLES}
                              map={systemCategories.map} loading={systemCategories.loading} />
                            {/* ── What a revolving line is being paid ──────
                              *
                              * Only a revolving line is asked. An annuity has
                              * no such thing as a principal repayment outside
                              * its schedule: its principal is in the rows the
                              * bank gave, and paying it is ticking one.
                              */}
                            {isRevolving(row.selected_credit_id) && (
                              <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
                                {[
                                  { id: 'installment', label: 'Rata kamate', sub: 'Označite ratu iz plana otplate koju plaća' },
                                  { id: 'principal', label: 'Povraćaj glavnice', sub: 'Ceo iznos stavke, sa duga linije' },
                                ].map(choice => {
                                  const active = row.credit_leg === choice.id
                                  return (
                                    <div key={choice.id} role="button" style={{
                                      flex: 1,
                                      border: active ? `1.5px solid ${DIALOG.blue}` : '0.5px solid ' + DIALOG.border,
                                      background: active ? DIALOG.blueFill : DIALOG.raised,
                                      borderRadius: '8px', padding: '9px 11px', cursor: 'pointer',
                                    }}
                                      onClick={() => updateRow(row.id, {
                                        credit_leg: choice.id as 'installment' | 'principal',
                                        // A principal repayment selects no
                                        // instalment and asks for none.
                                        selected_installment_ids: [],
                                      })}>
                                      <div style={{ fontSize: '12px', fontWeight: '600', color: active ? DIALOG.blue : DIALOG.text }}>{choice.label}</div>
                                      <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '3px' }}>{choice.sub}</div>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                            {paysPrincipal(row) && (
                              <div style={{ marginBottom: '14px', fontSize: '11px', color: DIALOG.dim, background: DIALOG.raised, borderRadius: '6px', padding: '8px 10px' }}>
                                Ceo iznos stavke skida se sa duga linije {creditName(row.selected_credit_id)} na dan {fmtDate(row.date)}, a
                                kamata se od tog meseca obračunava ponovo. Nijedna rata se ne bira, jer revolving linija nema ratu
                                glavnice u planu otplate.
                              </div>
                            )}
                            <div style={{ marginBottom: '14px' }}>
                              <CreditInstallmentSelector
                                asksForInstallments={!paysPrincipal(row)}
                                credits={credits}
                                selectedCreditId={row.selected_credit_id}
                                onCreditChange={id => {
                                  updateRow(row.id, {
                                    selected_credit_id: id,
                                    selected_installment_ids: [],
                                    // An annuity is never asked the question,
                                    // so it must not carry the answer either
                                    // — nor carry it back to a revolving line.
                                    credit_leg: isRevolving(id) ? row.credit_leg : 'installment',
                                  })
                                  loadRowInstallments(row.id, id)
                                }}
                                installments={rowInstallments[row.id] || []}
                                selectedInstallmentIds={row.selected_installment_ids}
                                onToggle={id => updateRow(row.id, {
                                  selected_installment_ids: row.selected_installment_ids.includes(id)
                                    ? row.selected_installment_ids.filter((x: string) => x !== id)
                                    : [...row.selected_installment_ids, id]
                                })}
                                onToggleAll={() => {
                                  const all = (rowInstallments[row.id] || []).map((i: any) => i.id)
                                  updateRow(row.id, {
                                    selected_installment_ids:
                                      row.selected_installment_ids.length === all.length ? [] : all
                                  })
                                }}
                                selectedTotal={(rowInstallments[row.id] || [])
                                  .filter((i: any) => row.selected_installment_ids.includes(i.id))
                                  .reduce((s: number, i: any) => s + i.total_amount, 0)}
                              />
                            </div>
                          </>
                        )}

                        {/* Payment reference */}
                        <div style={s.classTitle}>Podaci za plaćanje</div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 60px 1fr', gap: '10px', marginBottom: '10px' }}>
                          <div style={s.field}>
                            <label style={s.lbl}>Broj računa {rowPartnerAccounts.length > 0 ? `(partnerovih: ${rowPartnerAccounts.length})` : ''}</label>
                            {rowPartnerAccounts.length > 0 ? (
                              <select style={s.select}
                                value={rowPartnerAccounts.find(a => normalizeAccountNumber(a.account_number) === normalizeAccountNumber(row.account_number))?.account_number || row.account_number}
                                onChange={e => {
                                  const acc = rowPartnerAccounts.find(a => a.account_number === e.target.value)
                                  updateRow(row.id, { account_number: e.target.value, model: acc?.model || row.model })
                                }}>
                                <option value="">— Bez računa —</option>
                                {rowPartnerAccounts.map(acc => (
                                  <option key={acc.id} value={acc.account_number}>
                                    {acc.account_number}{acc.bank_name ? ` (${acc.bank_name})` : ''}{accountSuffix(acc)}{acc.is_primary ? ' ★' : ''}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input style={s.input} value={row.account_number} onChange={e => updateRow(row.id, { account_number: e.target.value })} placeholder="265-..." />
                            )}
                          </div>
                          <div style={s.field}>
                            <label style={s.lbl}>Model</label>
                            <input style={s.input} value={row.model} onChange={e => updateRow(row.id, { model: e.target.value })} placeholder="97" />
                          </div>
                          <div style={s.field}>
                            <label style={s.lbl}>Poziv na broj</label>
                            <input style={s.input} value={row.reference_number} onChange={e => updateRow(row.id, { reference_number: e.target.value })} placeholder="Poziv na broj" />
                          </div>
                        </div>

                        <div style={s.field}>
                          <label style={s.lbl}>Napomena</label>
                          <input style={s.input} value={row.note} onChange={e => updateRow(row.id, { note: e.target.value })} placeholder="Dodatna napomena…" />
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px' }}>
                          <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '6px 16px', borderRadius: '8px', border: 'none', background: DIALOG.accent, color: DIALOG.onAccent, cursor: 'pointer' }}
                            onClick={() => setExpandedRow(null)}>✓ Gotovo</button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <button style={{ ...s.addRowBtn, marginTop: '10px', width: '100%', padding: '10px' }} onClick={addRow}>+ Dodaj red</button>
          </div>

          {notice && (
            <div style={{ background: DIALOG.accentFill, border: '0.5px solid ' + DIALOG.accentSoft, borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: DIALOG.accent, marginBottom: '12px' }}>✓ <span>{notice}</span></div>
          )}
          {error && (
            <div style={{ background: DIALOG.redFill, border: '0.5px solid ' + DIALOG.redSoft, borderRadius: '8px', padding: '10px 14px', fontSize: '13px', color: DIALOG.red, marginBottom: '12px' }}>⚠️ {error}</div>
          )}
        </div>

        <div style={s.footer}>
          <div style={{ fontSize: '12px', color: DIALOG.dim }}>
            {editing
              ? `Stavki za dodavanje: ${addedRows.length}` +
                (removedRows.length > 0 ? ` · za uklanjanje: ${removedRows.length}` : '')
              : `Spremno transakcija: ${validRows.length}`}
            {totalDebit > 0 && <span style={{ color: DIALOG.red, marginLeft: '12px' }}>Isplate: {fmtMoney(totalDebit, defaultCurrency)}</span>}
            {totalCredit > 0 && <span style={{ color: DIALOG.accent, marginLeft: '12px' }}>Uplate: {fmtMoney(totalCredit, defaultCurrency)}</span>}
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button style={s.btnGhost} onClick={editing ? () => confirmLeave(exitEdit) : onClose}>{editing ? 'Odbaci izmene' : 'Otkaži'}</button>
            {editing ? (
              <button style={{ ...s.btnPrimary, opacity: posting ? 0.5 : 1 }}
                onClick={handleSaveEdit} disabled={posting}>
                {posting ? 'Čuvanje…' : 'Sačuvaj izmene'}
              </button>
            ) : (
              <button style={{ ...s.btnPrimary, opacity: (!company || !bank || validRows.length === 0 || posting) ? 0.5 : 1 }}
                onClick={handlePost} disabled={!company || !bank || validRows.length === 0 || posting}>
                {posting ? 'Knjiženje…' : `Proknjiži (${validRows.length})`}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Quick Fill Script Manager Dialog */}
      {qfDialogOpen && (
        <div style={{ position: 'fixed', inset: 0, background: DIALOG.overlay, backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}
          onClick={() => setQfDialogOpen(false)}>
          <div style={{ background: DIALOG.panel, border: '0.5px solid ' + DIALOG.border, borderRadius: '14px', width: '660px', maxWidth: '95vw', maxHeight: '85vh', display: 'flex', flexDirection: 'column' as const, overflow: 'hidden', boxShadow: '0 20px 60px var(--shade-a20)' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ background: DIALOG.panelDeep, padding: '14px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ color: DIALOG.text, fontSize: '14px', fontWeight: '500' }}>
                {qfEditing && qfEditing.name === '' ? '➕ Novi šablon' : qfEditing ? `✎ Izmena: ${qfEditing.name}` : '⚡ Šabloni za brzu popunu'}
              </div>
              <button style={{ background: 'none', border: 'none', color: 'var(--ink-a50)', fontSize: '20px', cursor: 'pointer' }}
                onClick={() => { setQfDialogOpen(false); setQfEditing(null) }}>×</button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto' as const, padding: '16px 20px' }}>
              {qfEditing ? (
                <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '12px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '60px 1fr', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '10px', color: DIALOG.dim, marginBottom: '4px', textTransform: 'uppercase' as const }}>Ikona</div>
                      <input style={{ ...s.input, textAlign: 'center' as const, fontSize: '20px' }}
                        value={qfEditing.icon} onChange={e => setQfEditing({ ...qfEditing, icon: e.target.value })} />
                    </div>
                    <div>
                      <div style={{ fontSize: '10px', color: DIALOG.dim, marginBottom: '4px', textTransform: 'uppercase' as const }}>Naziv šablona *</div>
                      <input style={s.input} value={qfEditing.name}
                        onChange={e => setQfEditing({ ...qfEditing, name: e.target.value })}
                        placeholder="npr. Bankarska provizija — domaća" />
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '10px', color: DIALOG.dim, marginBottom: '4px', textTransform: 'uppercase' as const }}>Izaberite ikonicu</div>
                    <IconPicker value={qfEditing.icon || '⚡'} onChange={icon => setQfEditing({ ...qfEditing, icon })} />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '10px', color: DIALOG.dim, marginBottom: '4px', textTransform: 'uppercase' as const }}>P&L kategorija</div>
                      <select style={s.select} value={qfEditing.pl_category}
                        onChange={e => setQfEditing({ ...qfEditing, pl_category: e.target.value, pl_subcategory: '' })}>
                        <option value="">Izaberite…</option>
                        {plCategories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                      </select>
                    </div>
                    <div>
                      <div style={{ fontSize: '10px', color: DIALOG.dim, marginBottom: '4px', textTransform: 'uppercase' as const }}>Potkategorija</div>
                      <select style={s.select} value={qfEditing.pl_subcategory}
                        onChange={e => setQfEditing({ ...qfEditing, pl_subcategory: e.target.value })}>
                        <option value="">Izaberite…</option>
                        {plSubcategories.filter(sub => {
                          const cat = plCategories.find(c => c.name === qfEditing.pl_category)
                          return cat && sub.category_id === cat.id
                        }).map(sub => <option key={sub.id} value={sub.name}>{sub.name}</option>)}
                      </select>
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '10px', color: DIALOG.dim, marginBottom: '4px', textTransform: 'uppercase' as const }}>Sektor</div>
                      <select style={s.select} value={qfEditing.department}
                        onChange={e => setQfEditing({ ...qfEditing, department: e.target.value })}>
                        <option value="">Izaberite…</option>
                        {departments.map(d => <option key={d.id} value={d.name}>{d.name}</option>)}
                      </select>
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '8px' }}>
                    <div>
                      <div style={{ fontSize: '10px', color: DIALOG.dim, marginBottom: '4px', textTransform: 'uppercase' as const }}>Tip novčanog toka</div>
                      <select style={s.select} value={qfEditing.cf_type}
                        onChange={e => setQfEditing({ ...qfEditing, cf_type: e.target.value })}>
                        <option value="recurring">Ponavljajući</option>
                        <option value="one_time">Jednokratni</option>
                        <option value="accrual">Razgraničenje</option>
                        <option value="capex">Kapitalni izdatak</option>
                        <option value="">— Bez —</option>
                      </select>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', paddingTop: '8px', borderTop: '0.5px solid ' + DIALOG.border }}>
                    <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 16px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: 'transparent', color: DIALOG.dim, cursor: 'pointer' }}
                      onClick={() => setQfEditing(null)}>← Nazad</button>
                    <button
                      style={{ fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '7px 16px', border: 'none', borderRadius: '8px', background: DIALOG.accent, color: DIALOG.onAccent, cursor: 'pointer', fontWeight: '600', opacity: !qfEditing.name.trim() ? 0.5 : 1 }}
                      disabled={!qfEditing.name.trim()}
                      onClick={async () => {
                        // An id only means something here if the table already
                        // has it; one the dialog invented for a new template
                        // would make this an update of a row that is not there.
                        const exists = quickFillScripts.some(sc => sc.id === qfEditing.id)
                        if (await persistQfScript(exists ? qfEditing : { ...qfEditing, id: undefined as any })) {
                          setQfEditing(null)
                        }
                      }}>
                      ✓ Sačuvaj šablon
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column' as const, gap: '6px' }}>
                  {quickFillScripts.map(sc => (
                    <div key={sc.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', background: DIALOG.raised, border: '0.5px solid ' + DIALOG.border, borderRadius: '8px' }}>
                      <span style={{ fontSize: '18px', width: '28px', textAlign: 'center' as const }}>{sc.icon}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.text }}>{sc.name}</div>
                        <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '2px' }}>
                          {sc.pl_category}{sc.pl_subcategory ? ` › ${sc.pl_subcategory}` : ''}
                          {sc.department ? ` · ${sc.department}` : ''}
                        </div>
                      </div>
                      <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '6px', background: 'transparent', color: DIALOG.dim, cursor: 'pointer' }}
                        onClick={() => setQfEditing(sc)}>✎ Izmeni</button>
                      <button style={{ fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 10px', border: '0.5px solid ' + DIALOG.redSoft, borderRadius: '6px', background: 'transparent', color: DIALOG.red, cursor: 'pointer' }}
                        onClick={() => { if (window.confirm(`Obrisati „${sc.name}“?\n\nŠablon je zajednički, pa se briše za sve. Stavke koje su već razvrstane njime zadržavaju klasifikaciju.`)) removeQfScript(sc.id) }}>✕</button>
                    </div>
                  ))}
                  {quickFillScripts.length === 0 && (
                    <div style={{ fontSize: '12px', color: DIALOG.faint, padding: '16px', textAlign: 'center' as const, background: DIALOG.raised, borderRadius: '8px' }}>
                      Još nema šablona — dodajte prvi ispod.
                    </div>
                  )}
                  <button style={{ marginTop: '8px', fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '8px', border: '0.5px solid ' + DIALOG.accentSoft, borderRadius: '8px', background: 'transparent', color: DIALOG.accent, cursor: 'pointer', width: '100%' }}
                    onClick={() => setQfEditing({ ...EMPTY_SCRIPT, id: `script_${Date.now()}` })}>
                    + Dodaj šablon
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {partnerDialogRow && (
        <PartnerDialog
          initialName={partnerDialogRow.initialName}
          initialAccountNumber={partnerDialogRow.initialAccount}
          lookupByAccount
          onClose={() => setPartnerDialogRow(null)}
          onSaved={(newPartner) => {
            const rowId = partnerDialogRow.rowId
            setPartners(prev => [...prev, newPartner])
            supabase.from('partner_accounts').select('id,partner_id,account_number,bank_name,currency,is_primary,is_dedicated')
              .eq('partner_id', newPartner.id)
              .then(({ data }) => { if (data) setAllPartnerAccounts(prev => [...prev, ...data]) })
            updateRow(rowId, { partner_name: newPartner.name, partner_id: newPartner.id })
            setPartnerSearch(prev => ({ ...prev, [rowId]: newPartner.name }))
            setPartnerDialogRow(null)
          }}
        />
      )}
    </div>

    {/* A saved row, open in the entry dialog. After the statement's own
        overlay, so it stacks above it. It saves the row on confirm and says
        where the row lives now; only that grid row is replaced. */}
    {dialogRow && (
      <TransactionDialog
        transaction={dialogRow.row}
        sourceTable={dialogRow.table}
        creditPayment={dialogRow.creditPayment}
        lockAccount={{ currency: editing?.accountId ? (companyAccounts.find(a => a.id === editing.accountId)?.currency ?? null) : null }}
        onClose={() => setDialogRow(null)}
        onSaved={saved => {
          // A credit payment written or undone moves its credit's
          // instalments, and a drawdown recorded, changed or taken off moves
          // its line: Krediti reads them again, as after the Transactions
          // page's dialog. A plain correction leaves Krediti alone.
          if (saved.creditPayment || saved.movedLine || dialogRow.row?.type === 'credit_payment') invalidate('credits')
          replaceSavedRow(dialogRow.gridId, saved, dialogRow)
        }} />
    )}
    </>
  )
}

const s: Record<string, React.CSSProperties> = {
  ...chrome,

  dialog: { background: DIALOG.panel, borderRadius: '16px', width: '1000px', maxWidth: '98vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' },

  body: { padding: '1.5rem', overflowY: 'auto', flex: 1 },
  footer: { padding: '1rem 1.5rem', borderTop: '0.5px solid ' + DIALOG.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: DIALOG.raised },
  section: { marginBottom: '1.5rem' },
  sectionTitle: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '10px', paddingBottom: '6px', borderBottom: '0.5px solid ' + DIALOG.border },
  classTitle: { fontSize: '10px', fontWeight: '500', color: DIALOG.faint, textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '8px', marginTop: '4px', paddingBottom: '4px', borderBottom: '0.5px solid ' + DIALOG.border },
  field: { display: 'flex', flexDirection: 'column' as const, gap: '4px' },
  lbl: { fontSize: '10px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.07em' },
  req: { color: DIALOG.red },
  select: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel, color: DIALOG.text, outline: 'none' },
  input: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel, color: DIALOG.text, outline: 'none' },
  cellInput: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '5px 7px', border: '0.5px solid ' + DIALOG.border, borderRadius: '6px', background: DIALOG.panel, color: DIALOG.text, outline: 'none', width: '100%' },
  addRowBtn: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '6px 14px', border: '0.5px solid ' + DIALOG.accent, borderRadius: '6px', background: 'transparent', color: DIALOG.accent, cursor: 'pointer' },
  fxBox: {
    marginTop: '8px', padding: '9px 12px', borderRadius: '8px',
    borderWidth: '0.5px', borderStyle: 'solid', borderColor: DIALOG.border,
    background: DIALOG.raised,
  },
  fxHead: {
    display: 'flex', alignItems: 'flex-start', gap: '8px',
    fontSize: '12px', color: DIALOG.text, lineHeight: 1.5, cursor: 'pointer',
  },
  fxNote: { fontSize: '10.5px', color: DIALOG.dim, lineHeight: 1.5, marginTop: '6px' },
  allocBtn: { border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', padding: '8px 6px', background: DIALOG.raised, cursor: 'pointer', textAlign: 'center' as const },
  allocBtnActive: { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill },
  btnGhost: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 16px', borderRadius: '8px', border: '0.5px solid ' + DIALOG.border, background: 'transparent', color: DIALOG.dim, cursor: 'pointer' },
  btnPrimary: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 18px', borderRadius: '8px', border: 'none', background: DIALOG.accent, color: DIALOG.onAccent, cursor: 'pointer', fontWeight: '500' },
}

// `SearchableSelect` paints its border with longhands so it can recolour just
// the edge when the list opens, and React warns about mixing those with the
// `border` shorthand on one element. So the shorthand is dropped here and the
// control keeps its own border, which is the same weight and colour.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { border: _pickerBorder, ...pickerChrome } = s.select
