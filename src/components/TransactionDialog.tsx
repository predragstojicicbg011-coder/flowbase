import { advancePaymentProblem, advanceProformaSide, advancesPayableBy, paymentSide, proformaFromPayment, proformaSidesOffered } from '../services/advances'
import { isPayable } from '../services/documentType'
import React, { useState, useMemo, useEffect, useRef } from 'react'
import { supabase } from '../supabase'
import { matchesAmount } from '../services/amountSearch'
import { brand } from '../config/brand'
import { useCompanies } from '../contexts/CompaniesContext'
import { fetchScripts, saveScript, whyNotSavable } from '../services/quickFillStore'
import SplitEditor from './SplitEditor'
import {
  linesFrom, whySplitNotSavable, classificationFromSplit, splitProjectChange, type SplitLine,
} from '../services/expenseSplit'
import ProjectSelect from './ProjectSelect'
import { useProjects } from '../contexts/ProjectsContext'
import { projectLabelById } from '../services/projects'
import { saveSplits, loadSplits } from '../services/saveSplits'
import InlineCategoryAdd from './InlineCategoryAdd'

import CreditInstallmentSelector from './CreditInstallmentSelector'
import { useCreditPayment, type OwnPayment, type CreditInstallment } from './useCreditPayment'
import { chooseAccount, carriedAccountOf, defaultAccount, accountSuffix } from '../services/partnerAccountChoice'
import { DIALOG, chrome } from './dialogTheme'
import SearchableSelect from './SearchableSelect'
import { REVENUE_STREAM, REVENUE_STREAMS } from '../services/revenueStreams'
import { linkAmountsFromOwn } from '../services/invoiceLinks'
import { outstandingOwn, settlementFor } from '../services/settleInvoice'
import { planLinkChanges, describeChanges, shrinkingFirst } from '../services/linkPlan'
import { allocationsExceedPayment, type SavedAllocation } from '../services/paymentLeft'
import {
  allocationCurrency, commonCurrency, formatMoney, toRsd,
} from '../services/allocationDisplay'
import { differenceFor, entryNote, isBookable } from '../services/currencyDifference'
import {
  settlesAsIndexed, paymentDateRates, settleIndexedPart, proposedPart, remainingIndexOf, postIndexedPart,
  rateRefusal, templateRefusal, type PaymentRates, type IndexedPart,
} from '../services/indexedPayment'
import { srDate } from '../services/currencyService'
import {
  describeMismatches, mismatches, type Expectation, type Settlement,
} from '../services/settlementCheck'
import { orderedForDifference, findCurrencyDifference } from '../services/quickFillStore'
import { creditLegsFrom, creditNote, allocatePayment, type CreditLegs } from '../services/creditClassification'
import {
  holdsMoney, instalmentDues, readBookedLegs, splitAsBefore, splitAsBeforeNote,
} from '../services/creditInstalmentDues'
import { CREDIT_ROLES } from '../services/systemCategories'
import { useSystemCategories } from '../contexts/SystemCategoriesContext'
import SystemCategoryNotice from './SystemCategoryNotice'
import { creditLegBooker, checkCreditCurrency, payableInCreditCurrency } from '../services/creditPayment'
import { recordCreditMovement, sayWhatTheScheduleDid, sayWhatTheScheduleWrote } from '../services/recordCreditMovement'
import {
  refuseMovement, refuseUnopenedLine, identicalMovements, revolvingLineLabel, type CreditMovement,
} from '../services/creditMovements'
import {
  isDrawdownShape, drawdownAmount, planDrawdown, refuseTakingOff, removalQuestion, removedNote,
  savedBeforeTheRow, notRecordedAfterRemoval, notRemoved as drawdownNotRemoved, keptAsOpened, carriedUnread, NOT_AN_ACTIVE_LINE,
  DRAWDOWN_ON_A_MOVE, LINE_NOT_FOUND, type CarriedDraw, type DrawdownPlan, type WantedDraw,
} from '../services/drawdownEdit'
import { closeCreditIfSettled } from '../services/closeCreditIfSettled'
import { fetchAllPages } from '../utils/fetchAllPages'
import { fmtDate } from './RevolvingCredits'
import {
  planSave, isCrossTableMove, typeChangeReleaseNotice, typeChangePairNotice, TYPE_LABELS,
  type TxTable, type TxType,
} from '../services/transactionMove'
import { deleteTransactionSafely, softDeleteRow, linkedPaymentRemovesText } from '../services/writeOrder'
import {
  NOT_LINKED, removeCreditPayment, readCreditPayment, repriceAndSay, type CreditPaymentRead,
} from '../services/creditPaymentRemoval'
import { postCreditPayment } from '../services/creditPosting'
import { readRowForEdit } from '../services/editRow'
import { useAuth } from '../contexts/AuthContext'
import {
  moveRow, releaseSource, restoreSource, sourceRowOf, type Released,
} from '../services/rowMove'
import { convertToCreditPayment } from '../services/convertToCreditPayment'
import { pairStatus, planPairWrites, type PairWrites, type PairStatus } from '../services/passthroughPairing'
import { fetchAllPartners } from '../services/allPartners'
import {
  DOCUMENT_CURRENCIES, bookAmountsAtRate, getBookRates, partBookAmounts, partFromRsd, rateFor,
  type BookAmounts,
} from '../services/bookAmounts'
import { fmtMoney, fmtNum } from '../utils/formatters'
import {
  ADVANCE_BADGE_STYLE, ADVANCE_LABEL, doubleCountHint, effectiveAdvance, paymentSubtypeFor, showsLegacyAdvance, whyAdvanceNotSavable,
} from '../services/advanceReceipt'
import { countOf } from '../utils/plural'
import {
  booked as signedFigure, bookedAmounts, isRefundRow, refundSplitLines,
  REFUND_TAG, REFUND_SWITCH, REFUND_SWITCH_NOTE, REFUND_ONE_TIME_NOTE, REFUND_CASH_FLOW,
} from '../services/refund'

/** Display labels for the stored tag keys; the keys stay as they are in the data. */
const TAG_LABEL: Record<string, string> = {
  Recurring: 'Ponavljajući', Prepayment: 'Unapred plaćeno', Accrual: 'Razgraničenje',
  'Capital expenditure': 'Kapitalni izdatak', 'Tax deductible': 'Poreski priznat', Reimbursable: 'Refundacija',
}

interface Props {
  onClose: () => void
  transaction?: any
  /**
   * Which table `transaction` was read from.
   *
   * The type picker spans two tables, so the save cannot know whether it is
   * updating a row or moving one without being told where the row came from —
   * and the row's own columns do not say. Both callers fetch from
   * `transactions`, which is why that is the default, but the default is a
   * statement about them rather than a guess about the row: hand a
   * `passthrough` row to this dialog and you have to say so.
   */
  sourceTable?: TxTable
  /**
   * Called once per successful save of a row opened with `transaction`,
   * saying where the row lives now: an update keeps its table and id, a move
   * gives the new table and id, a conversion the bank line's id. That
   * includes a save that held the dialog open with a note — the row itself
   * was saved. Not called when nothing was saved, and never for a new row.
   */
  onSaved?: (saved: SavedRow) => void
  /**
   * Opened from the statement editor: the row belongs to that statement, so
   * its company and bank are not changed here. `currency`, when the
   * statement is on a company account: the account's currency, which the
   * row keeps too (the statement line is kept in it).
   */
  lockAccount?: { currency: string | null }
  /**
   * The credit payment `transaction` belongs to, as `readRowForEdit` read it
   * -- only for a credit-payment row. A LINKED payment opens as one: the
   * credit and its instalments, or its revolving repayment, are preselected,
   * and saving it either makes it another type (`fromCredit`) or posts it
   * again (`recredit`), both by removing the whole payment first. Absent, or
   * read as not linked, a credit payment's type cannot be changed here.
   */
  creditPayment?: CreditPaymentRead
  /**
   * A NEW drawdown on this revolving line, asked for from Krediti: the dialog
   * opens as Direktna, Prihod, on the loan stream, with this line chosen and
   * the date every new transaction defaults to. The bank account, the amount
   * and the note are still the person's to enter -- a drawdown is money
   * arriving in an account, and stays a real transaction. Ignored when
   * `transaction` is given.
   */
  drawdownOn?: string
}

// ─── A linked credit payment changed here: what is said ─────────────────────
//
// Each sentence is said where the change stopped, and says what stands
// (Mintflow delivery 2, Task 8, through e0fe7bd).

/** A payment the dialog cannot show as one entry (Mintflow ruling T6a). */
const MANY_CREDITS = 'Ova otplata kredita plaća više od jednog kredita, pa ovde ne može da se izmeni kao jedna stavka. '
  + 'Obrišite je u Glavnoj knjizi i proknjižite je ponovo.'
const MIXED_CURRENCY = 'Redovi ove otplate kredita su u različitim valutama, pa ovde ne može da se izmeni kao jedna stavka. '
  + 'Obrišite je u Glavnoj knjizi i proknjižite je ponovo.'
/** After a removal whose answer was lost, beside its own sentence. */
const NEW_ROW_STANDS = 'Nova stavka je upisana i nije povučena.'
/** A re-post that settled nothing, as the reason it was not posted. */
const SETTLED_NOTHING = 'ništa nije platila — svaka rata koju navodi već je bila plaćena, '
  + 'ili je iznos premali da bi se stavio na neku od njih'

/** A sentence's text without its full stop, for use inside another. */
const bare = (said: string) => String(said).trim().replace(/\.+$/, '')
const notRemoved = (reason: string) =>
  `Otplata kredita nije mogla da se ukloni (${bare(reason)}), pa je nova stavka povučena. Ništa nije promenjeno.`
const bothStand = (reason: string, reason2: string) =>
  `Otplata kredita nije mogla da se ukloni (${bare(reason)}), a nova stavka nije mogla da se povuče `
  + `(${bare(reason2)}). Sada postoje obe: obrišite novu stavku u Glavnoj knjizi.`
const notReposted = (reason: string) =>
  `Stara otplata je uklonjena, a nova nije proknjižena: ${bare(reason)}. `
  + 'Proknjižite je ponovo: od stare otplate nije ostalo ništa što bi trebalo poništiti.'
/**
 * Where the owner goes next: Glavna knjiga -- unless the reason already sent
 * him there, which is said once.
 */
const toLedger = (reason: string) =>
  (/obrišite (ga|je|ih) u Glavnoj knjizi/i.test(reason)
    ? 'Zatim je proknjižite ponovo.'
    : 'Obrišite je u Glavnoj knjizi i proknjižite je ponovo.')
/**
 * A re-post without a stavka izvoda that stopped after part of the new
 * payment was written (the fresh path has no undo). "Proknjižite je ponovo"
 * would pay the written part twice, so what stands is named and Glavna
 * knjiga is where it goes.
 */
const partlyPosted = (reason: string, stands: string) =>
  `Stara otplata je uklonjena, a nova je proknjižena samo delimično: ${bare(reason)}. `
  + `Od nove stoji: ${stands}. ${toLedger(reason)}`
/** A re-post on a stavka izvoda that stopped, and whose undo left some of it standing. */
const partlyUndone = (reason: string) =>
  `Stara otplata je uklonjena, a nova je stala na pola puta: ${bare(reason)}. `
  + `Deo nje i dalje stoji, pa je ovde ne knjižite ponovo. ${toLedger(reason)}`
/**
 * A re-post on a stavka izvoda that stopped, after which the line cannot be
 * posted again here: an unlinked credit row of the same day may be its own
 * (Mintflow ruling T8c), so it reads as not linked.
 */
const notRepostedHere = (reason: string) =>
  `Stara otplata je uklonjena, a nova nije proknjižena: ${bare(reason)}. `
  + 'Njena stavka izvoda ovde ne može ponovo da se proknjiži, jer drugi redovi kredita tog dana mogu biti njeni: '
  + 'obrišite je u Glavnoj knjizi i proknjižite je ponovo.'
/** Ruling C1, asked before the first write: both plans remove the old payment's rows. */
export const ROLE_REFUSED = 'Samo administrator ili vlasnik može da izmeni otplatu kredita, '
  + 'jer se time uklanjaju redovi stare otplate.'
/** An empty stavka izvoda that was posted elsewhere between opening and Save (T8a, asked again). */
export const POSTED_ELSEWHERE = 'Ova stavka izvoda je u međuvremenu proknjižena kao otplata kredita na drugom mestu, '
  + 'pa ništa nije upisano. Zatvorite dijalog i otvorite stavku ponovo.'

/**
 * A stop whose sentence is already the whole answer, thrown out of the save:
 * said as it is, and `hold` keeps the dialog open with its button off.
 */
class Said extends Error {
  hold: boolean
  constructor(message: string, hold: boolean) {
    super(message)
    this.hold = hold
  }
}

/**
 * Where a saved row lives after the dialog saved it. `creditPayment` when it
 * is now a credit payment's bank line — a conversion, or a credit payment
 * corrected: the statement editor keeps such a row locked whatever its
 * read-back finds, because removing it is Krediti's cascade and never a
 * plain soft delete.
 *
 * `removed` when NOTHING of the row stands any more and nothing replaced it:
 * a credit payment with no bank line, removed to be posted again, whose new
 * posting stopped before its first row stood (Mintflow ruling T8b). The list
 * behind drops it, so it never shows a row that is gone.
 *
 * `alongside` when the row is NEW and the row the dialog opened may still
 * stand beside it: a credit payment made another type whose removal was
 * refused and not taken back, or whose answer was lost. The list keeps the
 * opened row and adds this one; a row is replaced only when its removal is
 * known done.
 */
export interface SavedRow {
  table: TxTable; id: string; creditPayment?: true; removed?: true; alongside?: true
  /** A drawdown this save recorded, changed or took off: its line moved, and Krediti reads it again. */
  movedLine?: true
}

interface LinkedInvoice {
  invoice_id: string
  /** A payroll child (mirrors its parent's share), or an invoice the reader
   *  cannot see: neither is counted against the payment (paymentLeft.ts). */
  child?: boolean
  unseen?: boolean
  invoice_number: string
  partner_name: string
  invoice_date: string
  due_date: string
  currency: string
  amount: number
  /** The invoice's book figure and the stored rates it was booked at. */
  amount_rsd: number
  exchange_rate: number | null
  eur_rate: number | null
  /**
   * What the bill is owed IN ITS OWN CURRENCY, excluding this payment's link.
   *
   * The figure the settled/partial rule is decided on, so it is the figure
   * the field has to be judged against.
   */
  outstanding_own: number
  /**
   * The allocation in RSD at the invoice's stored rate, for the book totals.
   * Derived from what was settled; never the other way.
   */
  allocated_rsd: number
  /**
   * What the field shows, in the invoice's own currency, exactly as typed.
   *
   * Held rather than converted on each render: a field that rewrites a figure
   * after you leave it is how one gets corrected twice.
   */
  allocated_own: number
  /** The bill's project, so a currency difference on it lands on the same site. */
  project_id?: string | null
  /** 'expense' or 'revenue': which way the payment moves cash, and which way a currency difference goes. */
  type?: string | null
  /**
   * An invoice indexed to another currency (20261212120000): the index
   * columns and the view's `remaining_index`. For such an invoice the field
   * is what this payment pays toward it, and the link is settled from that
   * at the payment date's rate (services/indexedPayment.ts).
   */
  /** A proforma or an advance invoice settles as plain (settlesAsIndexed). */
  document_type?: string | null
  index_currency?: string | null
  index_amount?: number | null
  remaining_index?: number | null
  /** A revenue billing's advance deducted, own currency: settled, but not by this or any payment. */
  advance_deducted?: number | null
}

interface ValidationErrors { [key: string]: string }

/** What a pairing row shows: the other side's date, period, bank, partner and both amounts. */
const PAIR_COLUMNS = 'id, company_id, direction, status, pair_id, transaction_date, period_month, '
  + 'currency, amount, amount_rsd, partners(name), banks(name)'

export default function TransactionDialog({
  onClose, transaction, sourceTable = 'transactions', onSaved, lockAccount, creditPayment, drawdownOn,
}: Props) {
  // Ruling C1: removing a credit payment's rows is a delete, which only an
  // administrator or an owner may do; `user` signs the take-back.
  const { user, canDelete } = useAuth()
  // The row being edited, and where it lives. Null on both counts for a new
  // transaction, which is an insert and can never be a move.
  const rowId: string | null = transaction?.id ?? null
  const rowTable: TxTable | null = rowId ? sourceTable : null
  const rowType: TxType | null = !rowId
    ? null
    : rowTable === 'passthrough'
      ? 'passthrough'
      : ((transaction.type as TxType) || 'direct')

  /**
   * Is the row being edited a refund — a direct expense stored with a minus?
   *
   * The form holds magnitudes, so what this row was read with has its minus
   * taken off where it is read (the amount, the split lines) and put back by
   * the save while "Ovo je povraćaj" stays on. See services/refund.ts.
   */
  const storedRefund: boolean = rowType === 'direct' && rowTable === 'transactions'
    && !transaction?.is_advance && isRefundRow(transaction)

  /**
   * Is the row being edited one of the LEGS a credit payment writes, rather
   * than the bank line it came from? (Mintflow d521bb0.)
   *
   * Every row in that family carries `type = 'credit_payment'`, so the type
   * cannot tell them apart. `pl_impact` can, and not by accident: the bank
   * line is written with `pl_impact: false` wherever it comes from — the bank
   * statement and Bulk import write it, and this dialog makes one when it
   * converts a saved row into a credit payment — and each principal/interest
   * leg with `pl_impact: true`, because the leg is the row the P&L reads. See `planSave`, which refuses a
   * leg: a leg is what a repayment PRODUCES, and recording a repayment from a
   * principal leg writes a second movement for money already off the balance.
   */
  /**
   * The payment as last read: as handed in, then as read again after a
   * re-post that stopped (Mintflow ruling T8a), so the next press acts on
   * what the database holds.
   */
  const [paymentRead, setPaymentRead] = useState<CreditPaymentRead | undefined>(creditPayment)
  /**
   * The linked credit payment this row belongs to, or null. Opening any row
   * of one opens the whole payment (`readRowForEdit`), so a linked leg is
   * not a leg here: `rowIsCreditLeg` is false for it.
   */
  const linkedPayment = paymentRead && paymentRead.ok && paymentRead.linked ? paymentRead : null
  /**
   * An EMPTY credit-payment stavka izvoda (ruling T8a): nothing of a payment
   * is left on it, so it is posted on as it stands, or saved as another type
   * like any row of its table.
   */
  const emptyLine = !!paymentRead && paymentRead.ok && !paymentRead.linked && paymentRead.empty === true
  /**
   * Why this linked payment cannot be changed here as one entry, or null: it
   * pays several credits, or its rows are in several currencies. Its delete
   * works (ruling T6a); its change of type and its re-post are refused.
   */
  const notOneEntry: string | null = !linkedPayment ? null
    : linkedPayment.creditIds.length > 1 ? MANY_CREDITS
      : linkedPayment.mixedCurrency ? MIXED_CURRENCY : null
  const rowIsCreditLeg: boolean = !linkedPayment
    && !!rowId && rowType === 'credit_payment' && transaction?.pl_impact === true
  /**
   * What the payment paid, for the credit picker: its credit, its
   * instalments, and its own amount on each, so they are listed as its
   * removal will leave them and ticked. None for a payment that cannot be
   * shown as one.
   */
  const ownPayment: OwnPayment | null = useMemo(() => {
    if (!linkedPayment || notOneEntry || linkedPayment.creditIds.length === 0) return null
    const paidHere: Record<string, number> = {}
    for (const l of linkedPayment.legs) {
      const inst = l.credit_installment_id
      if (inst) paidHere[inst] = (paidHere[inst] || 0) + (Number(l.amount) || 0)
    }
    return { creditId: linkedPayment.creditIds[0], installmentIds: linkedPayment.installmentIds, paidHere }
  }, [linkedPayment, notOneEntry])
  /**
   * What the payment's stavka izvoda carries over to the row that replaces
   * it: its import batch, and its statement line (FlowBase). The removal
   * hands over only the fingerprint (`import_hash`), and the stavka izvoda
   * it soft-deletes keeps its `statement_line_id` -- so without this the new
   * row would book money the account's balance no longer counts. A payment
   * typed without a stavka izvoda carries neither.
   */
  const statementBatch: { import_batch_id?: string; statement_line_id?: string } = linkedPayment?.bankLine ? {
    ...(transaction?.import_batch_id ? { import_batch_id: transaction.import_batch_id } : {}),
    ...(transaction?.statement_line_id ? { statement_line_id: transaction.statement_line_id } : {}),
  } : {}

  /**
   * The import batch of the bank line being corrected, carried onto every leg
   * written beside it.
   *
   * "Obriši izvod" (`delete_statement_cascade`) takes what carries the
   * statement's batch. A leg written here without it outlived the delete: the
   * bank line went, the repayment's movement went with it and the line owed the
   * amount again, and the principal expense stayed in the P&L — to be booked a
   * second time by the re-import. The statement dialog and Bulk import have
   * always stamped their legs; this is the third door doing the same.
   *
   * Spread, not written as null: a payment typed in fresh has no bank line and
   * no batch, and its legs are written exactly as they always were.
   *
   * From either table: a pass-through line belongs to its statement as surely
   * as a `transactions` row does, and a row moved or converted out of it has
   * to stay in that statement.
   */
  const legBatch: { import_batch_id?: string } =
    transaction?.import_batch_id ? { import_batch_id: transaction.import_batch_id } : {}

  const [step, setStep] = useState(1)
  const [saving, setSaving] = useState(false)
  const [success, setSuccess] = useState(false)
  // Set only when the save moved the row between tables, so the confirmation
  // says what actually happened rather than "updated".
  const [movedTo, setMovedTo] = useState<TxTable | null>(null)
  // Set when the save turned a saved row into a credit payment's bank line.
  const [converted, setConverted] = useState(false)
  const [errors, setErrors] = useState<ValidationErrors>({})
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [showValidationSummary, setShowValidationSummary] = useState(false)
  const [postError, setPostError] = useState('')

  const { companies, defaultCompany, showPicker } = useCompanies()
  /** Where a credit instalment's two legs post — see services/systemCategories. */
  const systemCategories = useSystemCategories()
  const { projects } = useProjects()
  const [banks, setBanks] = useState<any[]>([])
  const [allBanks, setAllBanks] = useState<any[]>([])
  const [partners, setPartners] = useState<any[]>([])
  const [openInvoices, setOpenInvoices] = useState<any[]>([])
  const [plCategories, setPlCategories] = useState<any[]>([])
  const [plSubcategories, setPlSubcategories] = useState<any[]>([])
  const [departments, setDepartments] = useState<any[]>([])

  // Step 1
  const [companyId, setCompanyId] = useState('')

  // One company: it is the company, and nobody is asked to choose it.
  useEffect(() => {
    if (!showPicker && defaultCompany) setCompanyId(prev => prev || defaultCompany.id)
  }, [showPicker, defaultCompany])
  const [bankId, setBankId] = useState('')
  const [currency, setCurrency] = useState('')
  const [txDate, setTxDate] = useState(new Date().toISOString().split('T')[0])
  const [statement, setStatement] = useState('')
  const [partnerId, setPartnerId] = useState('')
  const [partnerSearch, setPartnerSearch] = useState('')
  const [newPartnerName, setNewPartnerName] = useState('')
  const [showNewPartner, setShowNewPartner] = useState(false)
  const [showBankFields, setShowBankFields] = useState(false)
  const [accNum, setAccNum] = useState('')
  const [model, setModel] = useState('')
  const [refNum, setRefNum] = useState('')
  const [partnerAccounts, setPartnerAccounts] = useState<any[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState('')

  // Step 3
  const [txType, setTxType] = useState<'invoice_payment' | 'direct' | 'passthrough' | 'credit_payment'>('invoice_payment')
  const [ptDirection, setPtDirection] = useState<'in' | 'out'>('out')
  const [ptPeriodMonth, setPtPeriodMonth] = useState(new Date().toISOString().slice(0, 7))

  // ── Pairing a pass-through UPLATA with an ISPLATA ────────────────────────
  //
  // Offered on a pass-through entry being edited, and on a new one. NOT on a
  // row being moved in from `transactions`: that one is written unpaired, and
  // is paired by opening it again once it is a pass-through (Mintflow fb441f5).
  const pairingOffered = !rowId || rowTable === 'passthrough'
  /** The partner this entry was saved with, if it was saved with one. */
  const savedPairId: string | null =
    rowTable === 'passthrough' ? (transaction?.pair_id || null) : null
  /** The partner chosen on screen; '' for none. */
  const [pairId, setPairId] = useState('')
  /** Unpaired entries of the other direction, in the same company. */
  const [pairCandidates, setPairCandidates] = useState<any[]>([])
  const [pairListError, setPairListError] = useState('')
  /**
   * The saved partner, read by id: it is paired, so the unpaired list never
   * holds it. `undefined` while unread (or unreadable), `null` when it no
   * longer exists — deleted, or paired with another entry since.
   */
  const [savedPartner, setSavedPartner] = useState<any | null | undefined>(undefined)
  /** The pair status a pass-through save wrote, for the success screen. */
  const [ptSavedStatus, setPtSavedStatus] = useState<PairStatus | null>(null)
  const [directSubtype,setDirectSubtype] = useState<'expense' | 'revenue'>('expense')
  // An advance received (avans): a direct revenue receipt on a project, not
  // revenue. Only kept while the row is a direct revenue receipt — see
  // services/advanceReceipt.ts.
  const [isAdvanceFlag, setIsAdvanceFlag] = useState<boolean>(!!transaction?.is_advance)
  const advance = effectiveAdvance(txType, directSubtype, isAdvanceFlag)
  /**
   * "Ovo je povraćaj": money came back from the supplier, and this direct
   * expense is booked with a minus so it reduces the expense it is filed
   * under. Only ever honoured through `bookAsRefund` below, which also asks
   * that the row still be a direct expense; every control that makes it
   * something else turns this off as well, so no minus is carried along.
   */
  const [isRefund, setIsRefund] = useState(false)
  const [linkedInvoices, setLinkedInvoices] = useState<LinkedInvoice[]>([])
  /**
   * The invoices this payment closed when the dialog opened.
   *
   * Kept apart from `linkedInvoices` because saving needs the difference, not
   * the result: an invoice removed from the list has a row to delete and a
   * status to put back, and neither is visible in what is on screen at the end.
   */
  const [originalLinkIds, setOriginalLinkIds] = useState<string[]>([])
  /** The same rows, so a released invoice can be named rather than counted. */
  const [originalLinks, setOriginalLinks] = useState<{
    invoice_id: string; invoice_number: string; allocated_own: number; allocated_rsd: number
    currency: string | null; child: boolean; unseen: boolean
  }[]>([])
  const [linksLoading, setLinksLoading] = useState(false)
  /**
   * The read of this row's links failed. A plain edit may still be saved; a
   * change of type may not, because what it would release is unknown and an
   * invoice payment made direct would keep closing its invoices.
   */
  const [linksUnread, setLinksUnread] = useState(false)
  /** What the save did to the links, shown on the success screen. */
  const [linkSummary, setLinkSummary] = useState('')
  /** Set when the database does not agree with what the dialog promised. */
  const [settlementWarning, setSettlementWarning] = useState('')
  /** Whether to book the leftover as a currency difference when posting. */
  const [bookDifference, setBookDifference] = useState(false)
  const [differenceScriptId, setDifferenceScriptId] = useState('')
  /**
   * The payment-date rates of each indexed invoice newly linked here, keyed
   * on the invoice, with the currency and date they were read for. `why` is
   * the refusal when NBS has none: never guessed.
   */
  const [indexedRates, setIndexedRates] = useState<Record<string, { key: string; rates?: PaymentRates; why?: string }>>({})
  /** Indexed invoices just ticked, whose figure is proposed once their rate is read. */
  const indexedToPropose = useRef<Set<string>>(new Set())
  const [invoiceSearch, setInvoiceSearch] = useState('')

  // Credit payment
  const {
    credits, selectedCreditId, setSelectedCreditId,
    creditInstallments, selectedInstallmentIds,
    toggleInstallment, toggleAll: toggleAllInstallments, clearInstallments,
    selectedTotal: creditSelectedTotal, selectedCurrency: creditCurrency, reset: resetCredit,
  } = useCreditPayment(ownPayment)

  /**
   * What a payment against a REVOLVING line is paying (Mintflow 3cba289).
   *
   * `installment` is the schedule — the only thing an annuity has, and the
   * interest row of a revolving line. `principal` is a repayment on the
   * facility itself, which has no scheduled row to tick: the whole payment
   * becomes one `repay` movement and one principal expense leg. Only ever read
   * for a `credit_payment` whose credit is revolving.
   */
  const [creditLeg, setCreditLeg] = useState<'installment' | 'principal'>('installment')

  const isRevolving = (creditId: string) =>
    !!creditId && credits.some(c => c.id === creditId && c.kind === 'revolving')

  // A linked payment opens on what it paid: its credit -- whose list then
  // ticks its instalments -- and, for a revolving repayment, the principal.
  useEffect(() => {
    if (!ownPayment) return
    setSelectedCreditId(ownPayment.creditId)
    if (linkedPayment?.revolvingRepayment) setCreditLeg('principal')
  }, [ownPayment]) // eslint-disable-line react-hooks/exhaustive-deps

  /** Does this payment repay a revolving line's principal rather than an instalment? */
  const paysPrincipal =
    txType === 'credit_payment' && creditLeg === 'principal' && isRevolving(selectedCreditId)

  /**
   * Saved, and still on screen holding something that has to be read.
   *
   * The success screen closes itself a second and a half later, which is no
   * place for "the schedule could not be rewritten". So the save succeeds, the
   * dialog stays open with the sentence — AND THE BUTTON GOES OFF. Pressing it
   * again would weigh a repayment that is already recorded against the balance
   * it just lowered and print a refusal that is false about the press before
   * it, or, where the repayment fits twice, record it twice.
   */
  const [heldOpen, setHeldOpen] = useState(false)

  /**
   * What a recorded movement wrote into the schedule, for the success screen.
   *
   * It rides the screen that CLOSES BY ITSELF, unlike `postError`, because a
   * count of rows is something to see and not something to decide about. See
   * `sayWhatTheScheduleWrote` (Mintflow 02794ee).
   */
  const [wroteNote, setWroteNote] = useState('')

  /**
   * One save at a time, and one answer to each question.
   *
   * `saving` is state: two clicks in the same tick both read the value React
   * has not re-rendered yet and both write. The ref is written synchronously.
   * `acknowledgedDuplicate` holds the movement the owner has already been
   * asked about, so pressing the button again records it rather than asking
   * for ever — two real movements CAN be identical.
   */
  const writing = useRef(false)
  const acknowledgedDuplicate = useRef('')
  /** The same-day settlement the owner has already been asked about (Mintflow ec3d6f3). */
  const acknowledgedSameDay = useRef('')

  /**
   * A principal repayment ticks no instalment, and KEEPS ticking none.
   *
   * `useCreditPayment` ticks the first outstanding instalment when a credit is
   * picked, and it does that after the read comes back. Clearing once, on the
   * click, is therefore a race: press „Povraćaj glavnice“ before the list
   * resolves and the tick is made after the clear, so the row carries a
   * selection nobody made in that mode. This runs again whenever the list
   * changes, so a read already in flight cannot undo the answer.
   */
  useEffect(() => {
    if (paysPrincipal && selectedInstallmentIds.length > 0) clearInstallments()
  }, [paysPrincipal, creditInstallments, selectedInstallmentIds]) // eslint-disable-line

  /** The line's name, which is how the owner knows which one is being talked about. */
  const creditLabel = (creditId: string) =>
    credits.find(c => c.id === creditId)?.name || 'kredit'

  /**
   * The movements already on file for a line, paged.
   *
   * PostgREST answers at most 1000 rows and does not say it stopped, so past a
   * thousand movements an unpaged read would weigh a repayment against an
   * arbitrary thousand of them — refusing or accepting it with no error. Paged
   * on a unique sort: `id` last, since paging against a tie can put a row on
   * two pages or on none.
   */
  const movementsOf = (creditId: string) => fetchAllPages<CreditMovement>((from, to) =>
    supabase.from('credit_movements')
      // `transaction_id`, so a payment posted again can be weighed without
      // the movement its removal takes off.
      .select('id, moved_on, kind, amount, transaction_id')
      .eq('credit_id', creditId)
      .order('moved_on').order('id')
      .range(from, to))

  const [plCatId, setPlCatId] = useState('')
  const [plCatName, setPlCatName] = useState('')
  const [plSubId, setPlSubId] = useState('')
  const [plSubName, setPlSubName] = useState('')
  const [deptId, setDeptId] = useState('')
  const [deptName, setDeptName] = useState('')
  const [revStream, setRevStream] = useState('')
  // The site or building this payment belongs to; null is company overhead.
  // Null while the payment is split — the lines carry the projects then.
  const [projectId, setProjectId] = useState<string | null>(null)
  const [deptSplit, setDeptSplit] = useState('none')
  const [note, setNote] = useState('')
  const [tags, setTags] = useState<string[]>([])

  // ── A drawdown on a revolving line ─────────────────────────────────────
  //
  // Booked as Bank statement and Bulk import book one: a direct revenue row on
  // the loan stream, with a `draw` movement recorded BESIDE it that carries the
  // row's id. The row is left exactly as it is; the movement is what raises
  // the line's debt (Mintflow b037eea).

  /** The line chosen in "Povlačenje sa revolving linije"; '' is Nije povlačenje. */
  const [drawdownCreditId, setDrawdownCreditId] = useState('')
  /** The drawdown this saved row carried when it was opened. The save reads it again. */
  const [carriedOnOpen, setCarriedOnOpen] = useState<CarriedDraw | null>(null)
  /**
   * Why the drawdown this saved row carries could not be read on opening, or
   * ''. The form would then read Nije povlačenje, and a save would offer to
   * take a real drawdown off: so the row is not saved here until reopened.
   */
  const [carriedUnreadWhy, setCarriedUnreadWhy] = useState('')
  /** That drawdown's line, read by id: it may no longer be in the active list. */
  const [carriedLineRow, setCarriedLineRow] = useState<any | null>(null)
  /** Each revolving line's movements, for the "raspoloživo" in the list. A label only. */
  const [lineMovements, setLineMovements] = useState<Record<string, CreditMovement[]>>({})
  /** The removal the owner has already been asked about, so pressing again removes it. */
  const acknowledgedRemoval = useRef('')

  const drawdownShape = isDrawdownShape(txType, directSubtype, revStream)
  /** The line this row draws on as the form now reads, or ''. */
  const drawsOn = drawdownShape ? drawdownCreditId : ''
  /** The revolving lines, which are the only ones a drawdown can be on. */
  const revolvingLines = useMemo(() => {
    const list: any[] = credits.filter(c => c.kind === 'revolving')
    return carriedLineRow && carriedLineRow.kind === 'revolving' && !list.some(c => c.id === carriedLineRow.id)
      ? [...list, { ...carriedLineRow, currency: carriedLineRow.currency || 'RSD' }]
      : list
  }, [credits, carriedLineRow])
  const lineName = (creditId: string) => revolvingLines.find(c => c.id === creditId)?.name || 'linija'

  // Opened from Krediti: a new drawdown on that line, on the date any new
  // transaction defaults to -- the UTC day, as the movement's own "after
  // today" check counts it (`refuseMovement`).
  //
  // The line is read first. The address can name anything, so a line that is
  // not there, not revolving or not active prefills nothing, and says so.
  useEffect(() => {
    if (transaction || !drawdownOn) return
    let cancelled = false
    const load = async () => {
      const { data: line, error } = await supabase.from('credits')
        .select('id, kind, status').eq('id', drawdownOn).maybeSingle()
      if (cancelled) return
      if (error || !line || line.kind !== 'revolving' || line.status !== 'active') {
        setPostError(LINE_NOT_FOUND)
        return
      }
      setTxType('direct')
      setDirectSubtype('revenue')
      setRevStream(REVENUE_STREAM.loans)
      setDrawdownCreditId(line.id)
    }
    load()
    return () => { cancelled = true }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // A saved row opens on the drawdown it carries, if it carries exactly one.
  useEffect(() => {
    if (!rowId || rowTable !== 'transactions') return
    let cancelled = false
    const load = async () => {
      const { data, error } = await supabase.from('credit_movements')
        .select('id, credit_id, moved_on, kind, amount')
        .eq('transaction_id', rowId).eq('kind', 'draw')
      if (cancelled) return
      if (error || !data) {
        const why = error?.message || 'baza nije vratila odgovor'
        setCarriedUnreadWhy(why)
        setPostError(carriedUnread(why))
        return
      }
      if (data.length !== 1) return
      const held = data[0] as CarriedDraw
      setCarriedOnOpen(held)
      setDrawdownCreditId(held.credit_id)
      const { data: line } = await supabase.from('credits')
        .select('id, name, bank, rate_description, currency, kind, status, disbursement_date, maturity_date, principal_amount, credit_limit')
        .eq('id', held.credit_id).maybeSingle()
      if (!cancelled && line) setCarriedLineRow(line)
    }
    load()
    return () => { cancelled = true }
  }, [rowId, rowTable])

  // What each line has drawn, read when the list is on screen.
  const revolvingKey = revolvingLines.map(c => c.id).join(',')
  useEffect(() => {
    if (!drawdownShape || revolvingLines.length === 0) return
    let cancelled = false
    const load = async () => {
      const by: Record<string, CreditMovement[]> = {}
      for (const c of revolvingLines) {
        // A label only: a line whose read fails prints its limit unreduced,
        // and the save weighs the drawdown against the ledger read afresh.
        try { by[c.id] = await movementsOf(c.id) } catch { by[c.id] = [] }
      }
      if (!cancelled) setLineMovements(by)
    }
    load()
    return () => { cancelled = true }
  }, [drawdownShape, revolvingKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // Cash Flow Classification
  const [cfType, setCfType] = useState(transaction?.cf_type || '')
  const [cfFrequency, setCfFrequency] = useState(transaction?.cf_frequency || 'monthly')
  const [cfNextMonthEst, setCfNextMonthEst] = useState(transaction?.cf_next_month_est?.toString() || '')
  const [cfAccrualFrom, setCfAccrualFrom] = useState(transaction?.cf_accrual_from || '')
  const [cfAccrualTo, setCfAccrualTo] = useState(transaction?.cf_accrual_to || '')
  const [cfCapexMonths, setCfCapexMonths] = useState(transaction?.cf_capex_months?.toString() || '')
  const [cfReimbursableDate, setCfReimbursableDate] = useState(transaction?.cf_reimbursable_date || '')

  // ── Quick Fill Scripts ──────────────────────────────────────────────────
  interface QuickFillScript {
    id: string; name: string; icon: string
    pl_category: string; pl_subcategory: string
    department: string; cf_type: string
  }
  // Read from the shared table rather than from this browser — see
  // 20260922140000. Nothing is thrown when it cannot be read: a dialog whose
  // templates are missing is still one somebody can classify by hand in, and
  // taking it down over a shortcut would be the wrong trade.
  const [quickFillScripts, setQuickFillScripts] = useState<QuickFillScript[]>([])
  useEffect(() => { fetchScripts(supabase).then(setQuickFillScripts) }, [])
  const [qfSearch, setQfSearch] = useState('')
  const [qfOpen, setQfOpen] = useState(false)

  /** Naming a template made from what is on the form right now. */
  const [savingTemplate, setSavingTemplate] = useState(false)
  const [templateName, setTemplateName] = useState('')

  /**
   * The classification currently filled in, saved as a template.
   *
   * Stored as NAMES rather than ids, which is how a template is applied: the
   * dialogs look the names up again when they read one. An id would break the
   * moment a category is renamed, and a renamed category is exactly when the
   * template should still work.
   */
  const saveAsTemplate = async () => {
    const draft = {
      name: templateName,
      icon: '⚡',
      pl_category: plCatName || '',
      pl_subcategory: plSubName || '',
      department: deptName || '',
      cf_type: cfType || '',
    }
    const why = whyNotSavable(draft, quickFillScripts)
    if (why) { window.alert(why); return }
    const { ok, message } = await saveScript(supabase, draft)
    if (!ok) { window.alert(message); return }
    setQuickFillScripts(await fetchScripts(supabase) as QuickFillScript[])
    setTemplateName('')
    setSavingTemplate(false)
  }

  const applyQuickFill = (scriptId: string) => {
    const script = quickFillScripts.find(sc => sc.id === scriptId)
    if (!script) return
    const matchCat = plCategories.find(c => c.name === script.pl_category)
    const matchDept = departments.find(d => d.name === script.department)
    const matchSub = plSubcategories.find(s => s.name === script.pl_subcategory && s.category_id === matchCat?.id)
    if (matchCat) { setPlCatId(matchCat.id); setPlCatName(matchCat.name) }
    if (matchSub) { setPlSubId(matchSub.id); setPlSubName(matchSub.name) }
    if (matchDept) { setDeptId(matchDept.id); setDeptName(matchDept.name) }
    setCfType(script.cf_type || '')
  }

  // Step 2
  const [amount, setAmount] = useState('')
  // RSD per 1 unit of `currency`, and RSD per 1 EUR — fetched from NBS or
  // typed by hand. On a EUR payment the two are the same number.
  const [exRate, setExRate] = useState('')
  const [eurRate, setEurRate] = useState('')
  const [isIndexed, setIsIndexed] = useState(false)
  const [rateSource, setRateSource] = useState('')
  const [rateMissing, setRateMissing] = useState(false)
  const [fetchingRate, setFetchingRate] = useState(false)

  // The four stored columns, from the rates in hand (bookAmountsAtRate, so a
  // hand-typed rate is booked exactly like a fetched one). A missing rate is
  // an error to show, never a figure to guess.
  const book: { amounts: BookAmounts | null; error: string } = (() => {
    const a = parseFloat(amount)
    if (!currency || !(a > 0)) return { amounts: null, error: '' }
    const own = currency === 'RSD' ? 1 : parseFloat(exRate)
    const eur = currency === 'EUR' ? parseFloat(exRate) : parseFloat(eurRate)
    try {
      return { amounts: bookAmountsAtRate(a, currency, own, eur), error: '' }
    } catch (err) {
      return { amounts: null, error: err instanceof Error ? err.message : String(err) }
    }
  })()
  const amountRsd = book.amounts?.amount_rsd ?? 0
  const amountEur = book.amounts?.amount_eur ?? 0
  /** This payment as a parent row: for its split lines and its own parts. */
  const paymentRow = {
    amount: parseFloat(amount) || 0,
    currency: currency || undefined,
    exchange_rate: book.amounts?.exchange_rate ?? null,
    eur_rate: book.amounts?.eur_rate ?? null,
    amount_rsd: book.amounts?.amount_rsd ?? null,
    amount_eur: book.amounts?.amount_eur ?? null,
  }

  /**
   * The costs this one payment is made of, where it is more than one.
   *
   * Empty means a single expense, classified by the fields below. A split does
   * not replace them: the transaction still carries a classification of its
   * own, which is what the cash side and the reconciliation read. It says what
   * the P&L should see instead.
   */
  const [splitLines, setSplitLines] = useState<SplitLine[]>([])

  useEffect(() => {
    if (!rowId) { setSplitLines([]); return }
    let cancelled = false
    loadSplits(supabase, 'transaction', rowId).then(rows => {
      if (cancelled) return
      const lines = linesFrom(rows as any, n => `line-${n}`)
      // A refund's lines are stored with its minus; they are typed, checked
      // and shown as magnitudes, and the save puts the minus back.
      setSplitLines(storedRefund
        ? lines.map(l => ({ ...l, amount: signedFigure(l.amount, -1) }))
        : lines)
    })
    return () => { cancelled = true }
  }, [rowId, storedRefund])

  /**
   * Why the split cannot be posted, or null. Guards the button too.
   *
   * Only a direct transaction has one. Lines left over from before the type
   * was changed are not written and must not block the save either — a
   * payment refused because of a split it will not carry is a dead end with
   * nothing on screen to explain it.
   */
  const whySplit = txType === 'direct'
    ? whySplitNotSavable(paymentRow, splitLines)
    : null

  const splitActive = txType === 'direct' && splitLines.length > 0

  /**
   * Whether "Ovo je povraćaj" is offered at all: on a direct expense that is
   * not an advance and not linked to a bill. A payment against a bill closes
   * it; it is not money back from a supplier.
   *
   * A STORED REFUND IS ALWAYS OFFERED IT, links or not. Its figures are shown
   * as magnitudes, so hiding the switch would let an untouched save write the
   * row back positive. Shown, it keeps its minus unless somebody turns it off.
   */
  const refundOffered = txType === 'direct' && directSubtype === 'expense' && !advance
    && (linkedInvoices.length === 0 || storedRefund)
  /**
   * Whether this save books a refund — the ONE decision every write reads.
   * Every figure the form shows, checks and converts stays the magnitude
   * typed; the minus is put only on what the row writes (services/refund.ts).
   */
  const bookAsRefund = isRefund && refundOffered

  /** Lines changed in the editor: the project moves between the payment and
   *  its lines by one rule (splitProjectChange) — never on both at once. */
  const changeSplitLines = (next: SplitLine[]) => {
    const out = splitProjectChange(splitLines, next, projectId)
    setSplitLines(out.lines)
    setProjectId(out.parentProjectId)
  }

  /**
   * While a payment is split, its own classification is TAKEN from the split
   * rather than typed — the ledger lists it and the cash side reads it, but
   * two classifications on one screen, one of which the report ignores, is a
   * form that invites somebody to set the wrong one carefully.
   */
  useEffect(() => {
    const from = classificationFromSplit(splitLines)
    if (!from || txType !== 'direct') return
    setPlCatName(from.pl_category)
    setPlSubName(from.pl_subcategory)
    setDeptName(from.department)
    setPlCatId(plCategories.find(c => c.name === from.pl_category)?.id || '')
    setPlSubId(plSubcategories.find(c => c.name === from.pl_subcategory)?.id || '')
    setDeptId(departments.find(c => c.name === from.department)?.id || '')
  }, [splitLines, txType, plCategories, plSubcategories, departments])

  /** What is allocated, in RSD at each invoice's stored rate. */
  const totalAllocatedRsd = linkedInvoices.reduce((s, i) => s + (i.allocated_rsd || 0), 0)
  /** The same totals in the shared currency, when there is one to share. */
  const allocCurrency = commonCurrency(currency, linkedInvoices)
  const totalAllocatedOwn = linkedInvoices.reduce((s, i) => s + (i.allocated_own || 0), 0)
  const unallocatedOwn = (parseFloat(amount) || 0) - totalAllocatedOwn
  /** In RSD: the payment at its own rate, less the allocations at the invoices'. */
  const unallocatedRsd = amountRsd - totalAllocatedRsd

  const expenseCategories = plCategories.filter(c => c.type !== 'revenue')
  const getPlSubs = (catId: string) => plSubcategories.filter(s => s.category_id === catId)

  const currentPlSubs = getPlSubs(plCatId)

  const runValidation = () => {
    const e: ValidationErrors = {}
    if (!companyId) e.companyId = 'Firma je obavezna'
    if (!bankId) e.bankId = 'Banka je obavezna'
    if (!currency) e.currency = 'Valuta je obavezna'
    if (!txDate) e.txDate = 'Datum transakcije je obavezan'
    if (!amount || parseFloat(amount) <= 0) e.amount = 'Iznos mora biti veći od 0'
    if (currency && parseFloat(amount) > 0 && !book.amounts) e.exRate = book.error || 'Kurs je obavezan'
    if (txType === 'invoice_payment' && linkedInvoices.length === 0) e.linkedInvoices = 'Izaberite bar jednu fakturu koju plaćanje zatvara'
    // ── Invoices indexed to another currency ──────────────────────────────
    //
    // Settled at the payment date's rate with the difference booked at once
    // (services/indexedPayment.ts). So the rate has to be there, and the
    // template to book the difference under; neither is guessed. A link this
    // payment already settled keeps its figure: changed, its difference
    // booked with it would no longer be true.
    if (txType === 'invoice_payment') {
      // A saved payment that settles an indexed invoice is held as it was
      // settled: its difference was booked at this amount, date, currency,
      // bank and company. Changed, the difference would no longer be true.
      const held = transaction ? linkedInvoices.find(l => settlesAsIndexed(l as any)
        && originalLinks.some(o => o.invoice_id === l.invoice_id)) : undefined
      if (held) {
        const changed: string[] = []
        // The form types a magnitude (a refund's minus goes back on at save).
        if (Math.abs((parseFloat(amount) || 0) - Math.abs(Number(transaction.amount) || 0)) > 0.005) changed.push('iznos')
        if ((txDate || '') !== (transaction.transaction_date || '')) changed.push('datum')
        if ((currency || '') !== (transaction.currency || '')) changed.push('valuta')
        if ((bankId || '') !== (transaction.bank_id || '')) changed.push('banka')
        if ((companyId || '') !== (transaction.company_id || '')) changed.push('firma')
        if (changed.length > 0) {
          e.linkedInvoices = `Faktura ${held.invoice_number} je vezana za ${held.index_currency}, a ovo plaćanje ju je zatvorilo zajedno sa kursnom razlikom, `
            + `pa se ovde ne može promeniti: ${changed.join(', ')}. `
            + 'Odvojite fakturu i sačuvajte, pa je ponovo povežite — kursna razlika se uklanja zajedno sa vezom.'
        }
      }
      for (const l of linkedInvoices) {
        if (!settlesAsIndexed(l as any)) continue
        const was = originalLinks.find(o => o.invoice_id === l.invoice_id)
        if (was) {
          if (!e.linkedInvoices && Math.abs((was.allocated_own || 0) - (l.allocated_own || 0)) > 0.005) {
            e.linkedInvoices = `Faktura ${l.invoice_number} je vezana za ${l.index_currency}, a ovo plaćanje ju je zatvorilo zajedno sa kursnom razlikom. `
              + 'Odvojite fakturu i sačuvajte, pa je ponovo povežite — kursna razlika se uklanja zajedno sa vezom.'
          }
          continue
        }
        const s = indexedSettlementOf(l)
        if (s.reading) e.linkedInvoices = `Čita se kurs ${l.index_currency} za ${srDate(txDate)} za fakturu ${l.invoice_number}…`
        else if (s.why) e.linkedInvoices = s.why
        else if (!fxScript) e.linkedInvoices = templateRefusal({ invoice_number: l.invoice_number, index_currency: l.index_currency })
      }
    }
    // ── A credit payment that pays nothing is refused by name ──────────────
    //
    // A principal repayment is the ONE case that legitimately selects no
    // instalment — a facility has no scheduled principal row — so the guard is
    // relaxed for that and for nothing else (Mintflow 3cba289).
    //
    // THE MESSAGE NAMES THE PRINCIPAL CHOICE ONLY WHERE THE CHOICE EXISTS. On
    // an annuity there is no such card on screen, and telling somebody to
    // press a control that is not there is worse than saying less.
    if (txType === 'credit_payment' && selectedInstallmentIds.length === 0 && !paysPrincipal) {
      e.creditInstallments = isRevolving(selectedCreditId)
        ? 'Izaberite bar jednu ratu ili označite povraćaj glavnice — ovako se na kreditu ništa ne plaća'
        : 'Izaberite bar jednu ratu — ovako se na kreditu ništa ne plaća'
    }
    if (txType === 'direct') {
      if (directSubtype === 'expense') {
        // A split payment is classified by its lines, and the fields below
        // are filled from them. Demanding them again would refuse a payment
        // that is fully classified.
        if (!plCatId && !splitActive) e.plCat = 'P&L kategorija je obavezna'
        if (!deptId && !splitActive) e.dept = 'Sektor je obavezan'
      }
      if (directSubtype === 'revenue' && !revStream && !isAdvanceFlag) e.revStream = 'Vrsta prihoda je obavezna'
      const whyAdvance = whyAdvanceNotSavable({
        type: txType, subtype: directSubtype, isAdvance: isAdvanceFlag, projectId,
        splitLines: splitLines.length,
      })
      if (whyAdvance) e.advance = whyAdvance
    }
    // The period is NOT NULL on a pass-through entry; an empty field would
    // otherwise come back as the database's own refusal (Mintflow c3f9d50).
    if (txType === 'passthrough' && !ptPeriodMonth) e.ptPeriod = 'Period je obavezan'
    return e
  }

  useEffect(() => {
    setErrors(runValidation())
  }, [companyId, bankId, currency, txDate, amount, exRate, eurRate, txType, linkedInvoices, indexedRates, quickFillScripts, differenceScriptId, originalLinks, selectedInstallmentIds, selectedCreditId, creditLeg, credits, directSubtype, plCatId, deptId, revStream, isAdvanceFlag, projectId, splitLines, ptPeriodMonth]) // eslint-disable-line

  useEffect(() => {
    const load = async () => {
      const [
        { data: bnk }, part,
        { data: plCat }, { data: plSub },
        { data: dept },
      ] = await Promise.all([
        supabase.from('banks').select('*').order('name'),
        fetchAllPartners(supabase),
        supabase.from('pl_categories').select('id,name,type,sort_order').order('sort_order'),
        supabase.from('pl_subcategories').select('id,name,category_id,sort_order').order('sort_order'),
        supabase.from('departments').select('id,name,sort_order').order('sort_order'),
      ])
      if (bnk) setAllBanks(bnk)
      if (part) setPartners(part)
      if (plCat) setPlCategories(plCat)
      if (plSub) setPlSubcategories(plSub)
      if (dept) setDepartments(dept)
    }
    load()
  }, [])

  useEffect(() => {
    if (companyId) {
      setBanks(allBanks.filter(b => b.company_id === companyId))
      if (!transaction) { setBankId(''); setCurrency('') }
    }
  }, [companyId, allBanks, transaction])

  useEffect(() => {
    if (!companyId) return
    const fetchOpenInvoices = async () => {
      const { data } = await supabase
        .from('v_invoice_status').select('*').eq('company_id', companyId)
        .in('calculated_status', ['unpaid', 'partial', 'overpaid'])
        .order('due_date', { ascending: true })
      // A credit or debit note is settled through its bill, never by a payment.
      if (data) setOpenInvoices(data.filter((i: any) => isPayable(i.document_type ?? 'invoice')))
      // Advance invoices booked before their payment: this payment can pay one.
      const { data: adv } = await supabase.from('v_invoice_status').select('*').eq('company_id', companyId)
        .eq('document_type', 'advance_invoice').eq('unlinked', true)
      setUnlinkedAdvances((adv || []).filter((a: any) => a.unlinked))
    }
    fetchOpenInvoices()
  }, [companyId])

  /**
   * The partner's accounts, and which one this record is talking about.
   *
   * THE DEFAULT IS OFFERED, NEVER IMPOSED. This effect is keyed on the
   * partner, and opening a saved record SETS the partner — so it fires on
   * every open, resolves after the record has been read into the form, and
   * used to overwrite the account with the partner's primary one.
   *
   * That was not a display fault. The overwritten number is what the next save
   * wrote back, so opening a bill to correct a date moved it to a different
   * account, and the payment-order export — which rightly trusts the number on
   * the invoice — exported it. See `chooseAccount`, where the rule lives.
   */
  useEffect(() => {
    if (!partnerId) { setPartnerAccounts([]); setSelectedAccountId(''); return }
    let cancelled = false
    const load = async () => {
      const { data } = await supabase
        .from('partner_accounts').select('*').eq('partner_id', partnerId).eq('currency', 'RSD')
        .order('is_primary', { ascending: false })
      if (cancelled) return
      const accounts = data || []
      setPartnerAccounts(accounts)

      const carried = carriedAccountOf(transaction, partnerId)

      const chosen = chooseAccount(accounts, carried)
      if (!chosen) { setSelectedAccountId(''); return }

      setSelectedAccountId(chosen.accountId)
      setAccNum(chosen.accountNumber)
      setModel(chosen.model)
      setShowBankFields(true)

      if (!carried) {
        const fallback = defaultAccount(accounts)
        if (fallback?.reference_number) {
          setRefNum((prev: string) => prev || fallback.reference_number || '')
        }
      }
    }
    load()
    return () => { cancelled = true }
  }, [partnerId, transaction]) // eslint-disable-line

  useEffect(() => {
    if (!transaction) return
    setCompanyId(transaction.company_id || '')
    setBankId(transaction.bank_id || '')
    setCurrency(transaction.currency || '')
    setStatement(transaction.statement_number || '')
    setTxDate(transaction.transaction_date || '')
    setPartnerId(transaction.partner_id || '')
    setPartnerSearch(transaction.partners?.name || '')
    // A pass-through row has no `type` column — the table it is in is its type.
    setTxType(rowType || 'invoice_payment')
    setPtDirection(transaction.direction === 'in' ? 'in' : 'out')
    // Only a pass-through row has a pair to keep.
    setPairId(rowType === 'passthrough' ? (transaction.pair_id || '') : '')
    if (transaction.period_month || transaction.transaction_date)
      setPtPeriodMonth(String(transaction.period_month || transaction.transaction_date).slice(0, 7))
    setDirectSubtype(transaction.tx_subtype || 'expense')
    setIsAdvanceFlag(!!transaction.is_advance)
    setNote(transaction.note || '')
    // A refund opens with its switch on and its figures as magnitudes, which
    // is what the form types and checks; the save puts the minus back.
    setIsRefund(storedRefund)
    const read = (n: number | null | undefined) => (storedRefund ? signedFigure(n, -1) : n)
    setAmount(read(transaction.amount)?.toString() || '')
    setExRate(transaction.exchange_rate?.toString() || '')
    setEurRate(transaction.eur_rate?.toString() || '')
    setIsIndexed(transaction.is_indexed || false)
    setPlCatName(transaction.pl_category || '')
    setPlSubName(transaction.pl_subcategory || '')
    setDeptName(transaction.department || '')
    setRevStream(transaction.revenue_stream || '')
    setProjectId(transaction.project_id ?? null)
    setDeptSplit(transaction.dept_split_type || 'none')
    setTags(transaction.tags || [])
    setAccNum(transaction.account_number || '')
    setModel(transaction.model || '')
    setRefNum(transaction.reference_number || '')
    setCfType(transaction.cf_type || '')
    setCfFrequency(transaction.cf_frequency || 'monthly')
    setCfNextMonthEst(read(transaction.cf_next_month_est)?.toString() || '')
    setCfAccrualFrom(transaction.cf_accrual_from || '')
    setCfAccrualTo(transaction.cf_accrual_to || '')
    setCfCapexMonths(transaction.cf_capex_months?.toString() || '')
    setCfReimbursableDate(transaction.cf_reimbursable_date || '')
  }, [transaction, rowType, storedRefund])

  // The unpaired entries of the other direction this one may be paired with.
  useEffect(() => {
    if (!pairingOffered || txType !== 'passthrough' || !companyId) {
      setPairCandidates([]); setPairListError(''); return
    }
    let cancelled = false
    let q = supabase.from('passthrough').select(PAIR_COLUMNS)
      .eq('company_id', companyId)
      .eq('status', 'unpaired')
      .eq('direction', ptDirection === 'in' ? 'out' : 'in')
    if (rowId) q = q.neq('id', rowId)
    q.order('transaction_date', { ascending: false }).then(({ data, error }: any) => {
      if (cancelled) return
      setPairListError(error ? error.message : '')
      // Never the entry itself, whatever the filter above was answered with.
      setPairCandidates((data || []).filter((r: any) => r.id !== rowId && r.direction !== ptDirection))
    })
    return () => { cancelled = true }
  }, [pairingOffered, txType, companyId, ptDirection, rowId])

  // The partner this entry was saved with, which the unpaired list cannot hold.
  useEffect(() => {
    if (!savedPairId) { setSavedPartner(undefined); return }
    let cancelled = false
    supabase.from('passthrough').select(PAIR_COLUMNS).eq('id', savedPairId).then(({ data, error }: any) => {
      if (cancelled) return
      if (error) { setSavedPartner(undefined); return }
      const found = (data || [])[0]
      // Paired with another entry since: no longer this one's partner.
      setSavedPartner(found && (!found.pair_id || found.pair_id === rowId) ? found : null)
    })
    return () => { cancelled = true }
  }, [savedPairId, rowId])

  /** What may be chosen: the saved partner first, while it still faces the other way, in this company. */
  const pairChoices: any[] = [
    ...(savedPartner && savedPartner.direction !== ptDirection
      && (savedPartner.company_id ?? null) === (companyId || null) ? [savedPartner] : []),
    ...pairCandidates.filter(p => p.id !== savedPartner?.id),
  ]
  /** The partner on screen, or null — which is what the save writes, too. */
  const chosenPair: any | null = pairingOffered && pairId
    ? (pairChoices.find(p => p.id === pairId) || null) : null
  /**
   * The saved pair is still the choice, but its row has not been read (yet, or
   * at all). The save reads it again and keeps it if it still stands, so the
   * screen must not say it will be saved unpaired.
   */
  const keepingUnreadPair = pairingOffered && !!pairId && pairId === savedPairId
    && savedPartner === undefined
  // Balanced is decided in the book currency: both sides in RSD.
  const pairDiff = chosenPair ? Math.abs((chosenPair.amount_rsd || 0) - amountRsd) : 0
  const pairPreview = chosenPair ? pairStatus(chosenPair.amount_rsd ?? 0, amountRsd) : 'unpaired'
  /** The other side's label: UPLATA pairs with ISPLATA, and the other way round. */
  const otherSide = ptDirection === 'in' ? 'ISPLATA' : 'UPLATA'
  /** A new direction faces other entries: the pair chosen for the old one goes. */
  const chooseDirection = (dir: 'in' | 'out') => {
    if (dir === ptDirection) return
    setPtDirection(dir)
    setPairId('')
  }

  useEffect(() => {
    if (transaction && plCategories.length > 0) {
      const cat = plCategories.find(c => c.name === transaction.pl_category)
      if (cat) setPlCatId(cat.id)
    }
  }, [transaction, plCategories])
  useEffect(() => {
    if (transaction && plSubcategories.length > 0 && plCatId) {
      const sub = plSubcategories.find(s => s.name === transaction.pl_subcategory && s.category_id === plCatId)
      if (sub) setPlSubId(sub.id)
    }
  }, [transaction, plSubcategories, plCatId])
  useEffect(() => {
    if (transaction && departments.length > 0) {
      const dept = departments.find(d => d.name === transaction.department)
      if (dept) setDeptId(dept.id)
    }
  }, [transaction, departments])

  const filteredPartners = partners.filter(p =>
    !partnerSearch || p.name.toLowerCase().includes(partnerSearch.toLowerCase())
  )
  const filteredOpenInvoices = openInvoices.filter(inv => {
    if (!invoiceSearch) return true
    return (inv.partner_name || '').toLowerCase().includes(invoiceSearch.toLowerCase()) ||
      (inv.invoice_number || '').toLowerCase().includes(invoiceSearch.toLowerCase()) ||
      matchesAmount(invoiceSearch, inv.amount, inv.amount_rsd, inv.remaining_rsd)
  })

  const touch = (field: string) => setTouched(prev => ({ ...prev, [field]: true }))
  const fieldErr = (field: string) => touched[field] ? errors[field] : undefined
  const totalErrors = Object.keys(errors).length
  const isValid = totalErrors === 0

  const touchStep = (n: number) => {
    if (n === 1) setTouched(p => ({ ...p, companyId: true, bankId: true, currency: true, txDate: true }))
    if (n === 2) setTouched(p => ({ ...p, amount: true, exRate: true }))
    if (n === 3) setTouched(p => ({ ...p, linkedInvoices: true, creditInstallments: true, plCat: true, dept: true, revStream: true, advance: true }))
  }
  const stepHasError = (n: number) => {
    const stepFields: Record<number, string[]> = {
      1: ['companyId', 'bankId', 'currency', 'txDate'],
      2: ['amount', 'exRate'],
      3: ['linkedInvoices', 'creditInstallments', 'plCat', 'dept', 'revStream', 'advance'],
    }
    return (stepFields[n] || []).some(f => !!errors[f])
  }

  // ── What this payment already closes ────────────────────────────────────
  //
  // The dialog used to open with an empty list however many invoices the
  // payment was against, so editing one meant guessing what it had been. The
  // links are read back with the invoice they point at, and the ids are kept
  // separately as the starting point to compare against on save.
  useEffect(() => {
    if (!rowId || rowTable !== 'transactions') return
    let cancelled = false
    const load = async () => {
      setLinksLoading(true)
      const { data, error } = await supabase
        .from('invoice_transaction_links')
        // `parent_invoice_id`: a payroll child mirrors its parent's share of the
        // payment and is not counted against it twice (services/paymentLeft.ts).
        .select('invoice_id, allocated_amount, allocated_amount_rsd, invoices(id, invoice_number, invoice_date, due_date, currency, amount, amount_rsd, exchange_rate, eur_rate, project_id, type, document_type, index_currency, index_amount, advance_deducted, parent_invoice_id, partners(name))')
        .eq('transaction_id', rowId)
      // What is actually left on each of them. The invoice's own amount is not
      // that: a partly paid invoice would show its full value as outstanding,
      // at the exact moment someone is deciding how much to allocate.
      const ids = (data || []).map((l: any) => l.invoice_id)
      const { data: statuses } = ids.length > 0
        ? await supabase.from('v_invoice_status').select('id, amount, paid_amount').in('id', ids)
        : { data: [] as any[] }
      // `paid_amount` is the view's sum of `allocated_amount` — the invoice's
      // own currency, and the column the settled/partial rule reads. The
      // book remainder beside it cannot answer the same question: it carries
      // the rates of every payment that went against the bill.
      const paidById = new Map<string, number>((statuses || []).map((r: any) => [r.id, r.paid_amount || 0]))
      if (cancelled) { return }
      if (error) {
        // Not fatal: the payment can still be edited. But it must not look as
        // though it closes nothing, which is the state this whole effect
        // exists to stop.
        setPostError(`Fakture koje ovo plaćanje zatvara nisu mogle da se učitaju: ${error.message}`)
        setLinksUnread(true)
        setLinksLoading(false)
        return
      }
      const rows = (data || []).map((l: any) => ({
        invoice_id: l.invoice_id,
        invoice_number: l.invoices?.invoice_number || '—',
        partner_name: l.invoices?.partners?.name || '—',
        invoice_date: l.invoices?.invoice_date,
        due_date: l.invoices?.due_date,
        currency: l.invoices?.currency,
        amount: l.invoices?.amount,
        amount_rsd: l.invoices?.amount_rsd,
        exchange_rate: l.invoices?.exchange_rate ?? null,
        eur_rate: l.invoices?.eur_rate ?? null,
        project_id: l.invoices?.project_id ?? null,
        type: l.invoices?.type ?? null,
        advance_deducted: Number(l.invoices?.advance_deducted) || 0,
        // What the bill is owed with this payment's own link taken back out,
        // which is what the figure beside it has to be judged against.
        outstanding_own: outstandingOwn({
          currency: l.invoices?.currency,
          amount: l.invoices?.amount,
          paid_amount: (paidById.get(l.invoice_id) ?? 0) - (l.allocated_amount || 0),
          advance_deducted: l.invoices?.advance_deducted,
        }),
        allocated_rsd: l.allocated_amount_rsd || 0,
        // What the field shows and the user edits, in the invoice's own
        // currency — READ STRAIGHT OUT OF THE COLUMN that holds it. Seeding it
        // from the book column instead would put a round trip in on every reopen.
        allocated_own: l.allocated_amount || 0,
        // Not counted against the payment: a payroll child, or an invoice the
        // embed cannot see (deleted, hidden by RLS) -- as the database counts.
        child: !!l.invoices?.parent_invoice_id,
        unseen: !l.invoices,
        // An indexed invoice this payment already settled: its figure is
        // held as it is (its difference is booked), see runValidation.
        document_type: l.invoices?.document_type ?? null,
        index_currency: l.invoices?.index_currency ?? null,
        index_amount: l.invoices?.index_amount ?? null,
      }))
      setLinkedInvoices(rows as any)
      setOriginalLinkIds(rows.map(r => r.invoice_id))
      setOriginalLinks(rows.map(r => ({
        invoice_id: r.invoice_id, invoice_number: r.invoice_number, allocated_own: r.allocated_own, allocated_rsd: r.allocated_rsd,
        currency: r.currency ?? null, child: r.child, unseen: r.unseen,
      })))
      setLinksLoading(false)
    }
    load()
    return () => { cancelled = true }
  }, [rowId, rowTable])

  // ── The currency difference ─────────────────────────────────────────────
  //
  // An invoice in (or indexed to) a foreign currency is booked at one rate
  // and settled at another, so in RSD it never lands exactly. What is left —
  // in RSD, the book currency both sides share — is worked out in
  // services/currencyDifference.ts, which also decides which way it goes and
  // whether it has to be linked to close the invoice.
  //
  // Offered only when the payment closes ONE invoice. With several, which of
  // them the difference belongs to is a judgement, and guessing it would put a
  // figure in the P&L against a bill nobody chose.
  // The dialog already reads the templates; this only reorders them so the
  // currency-difference one is the obvious choice.
  const fxScripts = useMemo(() => orderedForDifference(quickFillScripts), [quickFillScripts])
  // An indexed bill books its difference by itself (indexedPayment.ts).
  const fxInvoice = linkedInvoices.length === 1 && !settlesAsIndexed(linkedInvoices[0] as any) ? linkedInvoices[0] : null
  // The shortfall is asked in the invoice's own currency and converted to RSD
  // at the invoice's rate, not read off the book remainder. Read off the
  // book, a euro payment that settled a euro bill to the cent would still
  // show a gap — the rate had moved between the two dates — and the dialog
  // would offer to book it as a gain.
  const fxShortfallOwn = fxInvoice
    ? Math.round(((fxInvoice.outstanding_own || 0) - (fxInvoice.allocated_own || 0)) * 100) / 100
    : 0
  const fxShortfallRsd = fxInvoice ? toRsd(Math.max(0, fxShortfallOwn), fxInvoice) : 0
  const fxDifference = differenceFor({
    invoiceShortfall: fxShortfallRsd,
    // A surplus is the payment at its own rate less the allocations at the
    // invoice's. Only meaningful in a currency other than the bill's: a
    // same-currency surplus is an unallocated part, not a rate difference.
    paymentUnallocated: fxInvoice ? unallocatedRsd : 0,
    currency: 'RSD',
    // A receipt short of a revenue billing is a loss, not a gain.
    invoiceType: fxInvoice?.type ?? null,
  })
  /** The same figure in the currency the created entry will carry. */
  const fxAmountOwn = (() => {
    if (!fxInvoice) return 0
    // The linked side IS the rest of the bill, to the cent, in the bill's
    // currency — a gain on a supplier's bill, a loss on a revenue billing.
    if (fxDifference.linksToInvoice) return Math.max(0, fxShortfallOwn)
    // A loss is part of this bank line, in the payment's currency at its rate.
    try {
      return partFromRsd(fxDifference.amount, paymentRow).amount
    } catch {
      return 0
    }
  })()
  const fxCurrency = !fxInvoice ? currency
    : fxDifference.linksToInvoice ? allocationCurrency(fxInvoice) : currency
  const fxScript = fxScripts.find(sc => sc.id === differenceScriptId)
    || findCurrencyDifference(fxScripts)

  /** Invoices this payment closed that are no longer on the list. */
  const releasing = originalLinks.filter(o => !linkedInvoices.some(l => l.invoice_id === o.invoice_id))
  /**
   * Whether this save lets go of EVERY invoice the row closed, because its
   * type is changing to one that closes none: an invoice payment made direct,
   * or any row moved to Pass-through or made a credit payment.
   *
   * A change of type, and only that. A stored direct row that is linked to a
   * bill and stays direct keeps its link on an ordinary edit — a correction to
   * its note is not a decision about the bill.
   */
  const releasesAllLinks = !!rowId && originalLinks.length > 0
    && txType !== 'invoice_payment' && txType !== rowType

  const isInvoiceLinked = (id: string) => linkedInvoices.some(l => l.invoice_id === id)
  /**
   * What ticking an invoice should put in the field.
   *
   * IN THE CURRENCY OF THE BILL. A dinar payment against a dinar bill needs
   * no rate at all: it pays what it pays, up to what is owed. Routing it
   * through the book currency compared the payment date's rate against the invoice
   * date's and left the bill short by whatever had moved between them — a
   * remainder that then offered itself as a currency difference, though
   * dinars had settled a dinar bill in full.
   */
  /** Why a proforma could not be made from this payment. */
  const [proformaWhy, setProformaWhy] = useState('')
  /** A proforma proposed from this payment, written when the payment is posted. */
  const [pendingProforma, setPendingProforma] = useState<Record<string, unknown> | null>(null)
  /** Advance invoices with no proforma yet, and the one this payment pays. */
  const [unlinkedAdvances, setUnlinkedAdvances] = useState<any[]>([])
  const [paysAdvance, setPaysAdvance] = useState<{ id: string; amount: number; invoice_number: string | null } | null>(null)
  /** Which way this payment's money went, where its invoices or its saved side say it. */
  const txSide = paymentSide({
    linkedTypes: linkedInvoices.map(l => l.type),
    storedSubtype: transaction?.type === 'invoice_payment' ? transaction?.tx_subtype : null,
  })

  /**
   * Money released to a supplier with no proforma: the proforma is PROPOSED
   * here and written only when the payment is saved (a cancelled payment
   * leaves nothing payable behind). Until then it stands in the list of open
   * documents under a placeholder id.
   */
  const makeProformaFrom = async (advance?: any, chosenSide: 'expense' | 'revenue' = 'expense') => {
    if (linkedInvoices.some(l => l.invoice_id === 'pending-proforma')) return
    const left = Math.max(0, (parseFloat(amount) || 0) - totalAllocatedOwn)
    // Paying an advance invoice: the proforma is on its side (a customer's
    // from a receipt, a supplier's from a payment out), never assumed.
    let side = chosenSide
    if (advance) {
      const decided = advanceProformaSide(advance, txSide)
      if (!decided.ok) { setProformaWhy(decided.why); return }
      side = decided.side
    }
    if (advance) {
      const why = advancePaymentProblem(left, { invoice_number: advance.invoice_number, amount: Number(advance.amount) || 0, currency: advance.currency }, currency || 'RSD')
      if (why) { setProformaWhy(why); return }
    }
    let eurRate: number | null = null
    try { eurRate = (await getBookRates(txDate)).eurRate } catch { eurRate = null }
    const made = proformaFromPayment({
      companyId: companyId || null, partnerId: advance?.partner_id || partnerId || null, date: txDate,
      side, amount: left, currency: currency || 'RSD',
      accountNumber: accNum || null, description: note || null, eurRate,
      forAdvance: advance ? (advance.invoice_number || 'bez broja') : null,
    })
    if (!made.ok) { setProformaWhy(made.why); return }
    const r = made.row as any
    const placeholder = {
      ...r, id: 'pending-proforma', invoice_number: 'Novi predračun',
      partner_name: partners.find((p: any) => p.id === partnerId)?.name || '—',
      paid_amount: 0, remaining_rsd: r.amount_rsd, remaining_eur: r.amount_eur, calculated_status: 'unpaid',
      advance_deducted: 0, adjustments: 0, advance_used: 0,
    }
    setPendingProforma(made.row)
    setPaysAdvance(advance ? { id: advance.id, amount: Number(advance.amount) || 0, invoice_number: advance.invoice_number } : null)
    setProformaWhy('')
    setOpenInvoices(prev => [...prev.filter(i => i.id !== 'pending-proforma'), placeholder])
    addInvoiceLink(placeholder)
  }

  const addInvoiceLink = (inv: any) => {
    if (isInvoiceLinked(inv.id)) return
    const outstanding = outstandingOwn(inv)
    let settlement: ReturnType<typeof settlementFor>
    try {
      settlement = settlementFor({
        invoice: inv,
        paymentCurrency: currency,
        paymentOwn: Math.max(0, (parseFloat(amount) || 0) - totalAllocatedOwn),
        paymentRsd: Math.max(0, amountRsd - totalAllocatedRsd),
      })
    } catch (err) {
      // RateUnavailableError: the invoice carries no stored rate, so its
      // allocation cannot be booked. Say so rather than guess.
      setPostError(err instanceof Error ? err.message : String(err))
      return
    }
    setLinkedInvoices(prev => [...prev, {
      invoice_id: inv.id, invoice_number: inv.invoice_number || '—',
      partner_name: inv.partner_name || '—', invoice_date: inv.invoice_date,
      due_date: inv.due_date, currency: inv.currency, amount: inv.amount,
      amount_rsd: inv.amount_rsd,
      exchange_rate: inv.exchange_rate ?? null,
      eur_rate: inv.eur_rate ?? null,
      project_id: inv.project_id ?? null,
      type: inv.type ?? null,
      advance_deducted: Number(inv.advance_deducted) || 0,
      outstanding_own: outstanding,
      allocated_rsd: settlement.rsd,
      allocated_own: settlement.own,
      document_type: inv.document_type ?? null,
      index_currency: inv.index_currency ?? null,
      index_amount: inv.index_amount ?? null,
      remaining_index: inv.remaining_index ?? null,
    }])
    // Indexed: what it needs at the payment date's rate is proposed once
    // that rate is read (the effect below), not the booked figure.
    if (settlesAsIndexed(inv)) indexedToPropose.current.add(inv.id)
    touch('linkedInvoices')
  }

  /** The indexed invoices newly linked here; a link already saved is held as it is. */
  const newIndexedLinks = linkedInvoices.filter(l => settlesAsIndexed(l as any) && !originalLinkIds.includes(l.invoice_id))
  const indexedKey = `${currency || 'RSD'}|${txDate}`
  const indexedIdsKey = newIndexedLinks.map(l => l.invoice_id).join(',')

  // ── Indexed invoices: the rate on the payment's date ────────────────────
  //
  // Read for each newly linked indexed invoice, and again when the date or
  // the currency changes. A rate NBS does not have is a refusal, said under
  // the invoice and by the validation; it is never guessed.
  //
  // The figure is proposed when the invoice is ticked (again, after a
  // removal), and again when the date or the currency changes: the rates it
  // was proposed at are then no longer the payment's.
  useEffect(() => {
    let cancelled = false
    const propose = (invoiceId: string, rates: PaymentRates) => {
      indexedToPropose.current.delete(invoiceId)
      setLinkedInvoices(prev => {
        const others = prev.filter(l => l.invoice_id !== invoiceId)
          .reduce((sum, l) => sum + (l.allocated_own || 0), 0)
        return prev.map(l => {
          if (l.invoice_id !== invoiceId) return l
          const own = proposedPart({
            invoice: l as any, outstanding: l.outstanding_own,
            remainingIndex: remainingIndexOf(l as any, l.outstanding_own),
            paymentLeft: Math.max(0, (parseFloat(amount) || 0) - others), rates,
          })
          return { ...l, allocated_own: own, allocated_rsd: toRsd(own, l) }
        })
      })
    }
    newIndexedLinks.forEach(link => {
      const id = link.invoice_id
      const key = indexedKey
      const held = indexedRates[id]
      if (held?.key === key) {
        if (held.rates && indexedToPropose.current.has(id)) propose(id, held.rates)
        else if (held.why) indexedToPropose.current.delete(id)
        return
      }
      if (held) indexedToPropose.current.add(id)
      paymentDateRates(link as any, currency || 'RSD', txDate)
        .then(rates => {
          if (cancelled) return
          setIndexedRates(prev => ({ ...prev, [id]: { key, rates } }))
          if (indexedToPropose.current.has(id)) propose(id, rates)
        })
        .catch(err => {
          if (cancelled) return
          indexedToPropose.current.delete(id)
          setIndexedRates(prev => ({ ...prev, [id]: { key, why: rateRefusal(link as any, txDate, err) } }))
        })
    })
    return () => { cancelled = true }
  }, [indexedIdsKey, indexedKey]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * One indexed link's settlement at the figure on screen, or why it cannot
   * be settled. What the save writes and what the row says are this.
   */
  const indexedSettlementOf = (l: LinkedInvoice): { part?: IndexedPart; why?: string; reading?: boolean } => {
    const got = indexedRates[l.invoice_id]
    if (!got || got.key !== indexedKey) return { reading: true }
    if (got.why || !got.rates) return { why: got.why }
    return {
      part: settleIndexedPart({
        invoice: l as any, outstanding: l.outstanding_own,
        remainingIndex: remainingIndexOf(l as any, l.outstanding_own),
        paymentLeft: l.allocated_own || 0, payOwn: l.allocated_own || 0,
        rates: got.rates,
        paymentBook: { exchangeRate: Number(paymentRow.exchange_rate), eurRate: Number(paymentRow.eur_rate) },
      }),
    }
  }
  const removeInvoiceLink = (invId: string) => setLinkedInvoices(prev => prev.filter(l => l.invoice_id !== invId))
  /**
   * The user types in the invoice's currency; the dinars follow.
   *
   * `allocated_own` is what the field shows, so it is stored exactly as
   * entered. `allocated_rsd` is derived here, at the invoice's rate, for the
   * running totals. Deriving the other way would redisplay a figure altered.
   */
  const updateAllocated = (invId: string, own: number) => setLinkedInvoices(prev =>
    prev.map(l => l.invoice_id === invId
      ? { ...l, allocated_own: own, allocated_rsd: toRsd(own, l) }
      : l))
  const handleAccountSelect = (accountId: string) => {
    setSelectedAccountId(accountId)
    const acc = partnerAccounts.find((a: any) => a.id === accountId)
    if (acc) { setAccNum(acc.account_number || ''); setModel(acc.model || '') }
  }

  // Both NBS rates for the transaction date. An RSD payment still needs the
  // EUR rate, for amount_eur.
  const fetchRate = async () => {
    if (!currency) return
    setFetchingRate(true)
    try {
      const rates = await getBookRates(txDate)
      setExRate(String(rateFor(currency, rates)))
      setEurRate(String(rates.eurRate))
      setRateSource(rates.source)
      setRateMissing(false)
    } catch (err) {
      // RateUnavailableError, in its own words. Nothing is guessed; the
      // person can retry or type the rate.
      setRateSource(err instanceof Error ? `${err.message} — unesite ga ručno` : 'Nema zvaničnog kursa — unesite ga ručno')
      setRateMissing(true)
    }
    setFetchingRate(false)
  }

  const toggleTag = (t: string) => setTags(prev => prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t])

  const stepTitles = ['Osnovni podaci', 'Iznos i valuta', 'Tip i klasifikacija', 'Pregled']

  const getStatusStyle = (status: string): React.CSSProperties => {
    const map: Record<string, React.CSSProperties> = {
      unpaid: { background: DIALOG.redFill, color: DIALOG.red },
      partial: { background: DIALOG.amberFill, color: DIALOG.amber },
      paid: { background: DIALOG.accentFill, color: DIALOG.accent },
      reconciled: { background: DIALOG.raised, color: DIALOG.dim },
    }
    return map[status] || { background: DIALOG.raised, color: DIALOG.dim }
  }

  /** The cash-flow type in words: the one chosen, unless another is named. */
  const cfLabel = (type: string = cfType) => {
    if (!type) return '—'
    if (type === 'recurring') return `Ponavljajući, ${cfFrequency === 'monthly' ? 'mesečno' : cfFrequency === 'quarterly' ? 'kvartalno' : cfFrequency === 'yearly' ? 'godišnje' : cfFrequency}`
    if (type === 'one_time') return 'Jednokratni'
    if (type === 'accrual') return `Razgraničenje ${cfAccrualFrom ? `${cfAccrualFrom} → ${cfAccrualTo}` : ''}`
    if (type === 'capex') return `Kapitalni izdatak (${cfCapexMonths || '?'} mes.)`
    if (type === 'reimbursable') return `Refundacija${cfReimbursableDate ? ` do ${cfReimbursableDate}` : ''}`
    return '—'
  }

  /**
   * Set each invoice's stored `status` to what `v_invoice_status` now
   * computes from its links. Read after the links are written, because the
   * view recomputes from them. Answers the database's message on a failure,
   * or null — and an update that matched no invoice is a failure, which is
   * why it asks `.select()` for the rows it changed.
   */
  const refreshInvoiceStatuses = async (ids: string[]): Promise<string | null> => {
    for (const invoiceId of ids) {
      const { data: invStatus, error: statusErr } = await supabase
        .from('v_invoice_status').select('calculated_status').eq('id', invoiceId).maybeSingle()
      if (statusErr) return statusErr.message
      if (invStatus) {
        const { data: set, error: invErr } = await supabase.from('invoices')
          .update({ status: invStatus.calculated_status }).eq('id', invoiceId).select('id')
        if (invErr) return invErr.message
        if (!set || set.length === 0) return `nijedna faktura sa ID-jem ${invoiceId} nije izmenjena`
      }
    }
    return null
  }

  /** A release that went through, with invoices whose stored status did not follow it. */
  const releasedButStale = (message: string) =>
    `Fakture su odvojene od ovog plaćanja, ali njihov status nije mogao da se osveži (${message}). `
    + 'Otvorite ih na kartici Fakture u Glavnoj knjizi da vidite gde stoje.'

  /**
   * The pair's writes beside a saved pass-through: the partner pointed back at
   * it, then the previous partner released. Each half is attempted whatever
   * the other did, and each says how it went (Mintflow fb441f5, f0eb68f).
   *
   * THE PARTNER IS WRITTEN ONLY WHILE IT IS FREE, or already points at this
   * entry. One paired with another entry between the read and this write is
   * not overwritten: the write matches no row, and that is a failure.
   *
   * THE RELEASE NARROWS ON THE PARTNER STILL POINTING AT THIS ENTRY. A previous
   * partner that is gone, or has been paired with another entry since, is not
   * this entry's to release: the write matches no row, and that is skipped
   * without error rather than unpairing somebody else's pair.
   */
  const writePairSides = async (w: PairWrites, selfId: string): Promise<{
    partnerErr: string | null; releaseErr: string | null; released: boolean
  }> => {
    let partnerErr: string | null = null
    let releaseErr: string | null = null
    let released = false
    if (w.partner) {
      const { data, error } = await supabase.from('passthrough')
        .update({ pair_id: w.partner.pair_id, status: w.partner.status })
        .eq('id', w.partner.id)
        .or(`pair_id.is.null,pair_id.eq.${selfId}`)
        .select('id')
      if (error) partnerErr = error.message
      else if (!data || data.length === 0) {
        partnerErr = `stavka ${w.partner.id} više ne postoji ili je uparena sa drugom stavkom`
      }
    }
    if (w.release) {
      const { data, error } = await supabase.from('passthrough')
        .update({ pair_id: null, status: 'unpaired' })
        .eq('id', w.release).eq('pair_id', selfId).select('id')
      if (error) releaseErr = error.message
      else released = !!data && data.length > 0
    }
    return { partnerErr, releaseErr, released }
  }

  /**
   * One save at a time.
   *
   * `saving` disables the button, but a second click in the same tick reads
   * the state before React has re-rendered and gets `false` too. The ref is
   * written synchronously, so the second call returns having done nothing.
   * Every other write this dialog makes is an update by id or is caught by a
   * unique index; a MOVEMENT carries no fingerprint, so a second pass would
   * step the balance down twice.
   */
  const handlePost = async () => {
    if (writing.current) return
    writing.current = true
    try { await postTransaction() } finally { writing.current = false }
  }

  const postTransaction = async () => {
    // A refusal that does not depend on the form's contents comes before the
    // form is judged. Telling someone to pick an instalment on a row that may
    // not be saved at all is an answer to a question they did not ask.
    const upFront = planSave({
      rowId, sourceTable: rowTable, currentType: rowType, nextType: txType,
      paysRevolvingPrincipal: paysPrincipal, rowIsCreditLeg,
      creditPaymentLinked: !!linkedPayment, creditPaymentHasBankLine: !!linkedPayment?.bankLine,
      creditPaymentEmpty: emptyLine,
    })
    if (upFront.kind === 'refuse') { setShowValidationSummary(false); setPostError(upFront.reason); return }
    // Ruling C1, refined: removing the old payment is a delete, which only an
    // administrator or an owner may do. Asked HERE, before the first write --
    // asked by the database, it came after the new row was inserted, and the
    // take-back is a delete too: both rows stood. An empty stavka izvoda
    // removes nothing, so it is not asked.
    const removes = upFront.kind === 'fromCredit' || (upFront.kind === 'recredit' && !upFront.nothingToRemove)
    if (removes && !canDelete) { setShowValidationSummary(false); setPostError(ROLE_REFUSED); return }
    // A linked payment over several credits, or in several currencies, is
    // not one entry here: neither changed nor posted again (ruling T6a).
    if ((upFront.kind === 'fromCredit' || upFront.kind === 'recredit') && notOneEntry) {
      setShowValidationSummary(false); setPostError(notOneEntry); return
    }

    // What this row closes has to be known before it is saved: the links
    // released by a change of type, and the starting point an invoice
    // payment's own edit is compared against, are both read on open.
    if (linksLoading) {
      setShowValidationSummary(false)
      setPostError('Još se učitavaju fakture koje ovo plaćanje zatvara. Ništa nije sačuvano — pritisnite ponovo za trenutak.')
      return
    }
    if (linksUnread && rowId && rowTable === 'transactions' && txType !== rowType) {
      setShowValidationSummary(false)
      setPostError('Fakture koje ovo plaćanje zatvara nisu mogle da se učitaju, pa mu se tip ne može promeniti: '
        + 'ostale bi vezane za njega. Zatvorite dijalog i ponovo otvorite stavku. Ništa nije promenjeno.')
      return
    }

    setTouched({ companyId: true, bankId: true, currency: true, txDate: true, linkedInvoices: true, plCat: true, dept: true, revStream: true, amount: true, exRate: true, advance: true, ptPeriod: true })
    const e = runValidation()
    if (Object.keys(e).length > 0) { setShowValidationSummary(true); return }
    setPostError('')

    // ── A payment is not allocated beyond what it paid ────────────────────
    //
    // Asked of the whole set this save leaves on the payment, BEFORE a single
    // row is written, in dinars as the payment sees each link: the database
    // refuses a link that does (it judges each write by itself,
    // links_stay_within_their_payment), and by then the row and the released
    // links would already have been written. Only a RAISE is refused,
    // measured against the links it opened with.
    if (txType === 'invoice_payment') {
      const asSaved = (l: { allocated_own?: number; allocated_rsd?: number; currency?: string | null; child?: boolean; unseen?: boolean }, rsd?: number): SavedAllocation =>
        ({ allocated: l.allocated_own || 0, allocated_rsd: rsd ?? l.allocated_rsd ?? null, currency: l.currency ?? null, child: !!l.child, unseen: !!l.unseen })
      const tooMuch = allocationsExceedPayment(
        { amount: parseFloat(amount) || 0, amount_rsd: book.amounts?.amount_rsd ?? null, currency: currency || null },
        linkedInvoices.map(l => asSaved(l, toRsd(l.allocated_own || 0, l))), originalLinks.map(l => asSaved(l)))
      if (tooMuch) { setShowValidationSummary(false); setPostError(tooMuch); return }
    }

    // ── Which table is this save actually writing to? ─────────────────────
    //
    // The type picker spans `transactions` and `passthrough`, so changing the
    // type can change the table. Until this check existed, a row moved across
    // was UPDATEd in the table it was moving to, by an id that table does not
    // hold — zero rows changed, and PostgREST calls that a success.
    //
    // Anything that would leave a reference dangling is refused here, before a
    // single row is written.
    //
    // AND FOR ANY SAVE THAT WOULD RECORD A CREDIT PAYMENT ON A ROW THAT
    // ALREADY EXISTS, which is not a move (Mintflow d521bb0). A credit payment
    // staying a credit payment never crosses tables, so a count taken only on
    // a move is a hard zero here — and `planSave` would then let a bank line
    // that has ALREADY settled an instalment become a principal repayment as
    // well, paying the line's interest and taking the same money off its
    // balance.
    //
    // ── WHAT THIS COUNT CAN AND CANNOT SEE ────────────────────────────────
    //
    // It asks `credit_installments.transaction_id`, and that column does not
    // mean one thing everywhere. `BankStatementDialog` and `BulkImport` stamp
    // it with the BANK LINE that paid the instalment — which is the row this
    // dialog opens, so for them this count is the real answer. This file
    // stamps it with the principal LEG's id, and leaves it null for an
    // interest-only instalment. And an instalment paid by two bank lines
    // remembers only the second one.
    //
    // It is therefore a guard that catches most of what a row settled, and not
    // a proof that it settled nothing (Mintflow a98af79, where the statement
    // did not stamp the column at all).
    //
    // WHAT COVERS THE REST OF IT IS A QUESTION, NOT A RULE. A same-day
    // settlement on the line is asked about before the first write — see the
    // pre-flight below. A warning does not need the certainty a refusal does,
    // which is how the half this count cannot see is reached at all.
    //
    // THE SAME QUESTION FOR A MOVEMENT AND A SPLIT. A revolving movement that
    // carries this row's id would be left pointing at a soft-deleted row, and
    // a split over several costs has nowhere to go on a credit payment, which
    // carries no classification of its own. `planSave` refuses both.
    let instalments = 0
    let movements = 0
    let splitLineCount = 0
    const isMove = isCrossTableMove({ rowId, sourceTable: rowTable, nextType: txType })
    if (rowTable === 'transactions' && rowId && (isMove || txType === 'credit_payment')) {
      const [instRes, moveRes, splitRes] = await Promise.all([
        supabase.from('credit_installments')
          .select('id', { count: 'exact', head: true }).eq('transaction_id', rowId),
        supabase.from('credit_movements')
          .select('id', { count: 'exact', head: true }).eq('transaction_id', rowId),
        supabase.from('pl_splits')
          .select('id', { count: 'exact', head: true }).eq('source', 'transaction').eq('source_id', rowId),
      ])
      const countErr = instRes.error || moveRes.error || splitRes.error
      if (countErr) {
        setPostError(isMove
          ? `Nije moguće proveriti da li ova transakcija sme da se premesti: ${countErr.message}. Ništa nije promenjeno.`
          : `Nije moguće proveriti da li je ova transakcija već zatvorila neku ratu: ${countErr.message}. Ništa nije promenjeno.`)
        return
      }
      instalments = instRes.count ?? 0
      movements = moveRes.count ?? 0
      splitLineCount = splitRes.count ?? 0
    }

    const plan = planSave({
      rowId, sourceTable: rowTable, currentType: rowType, nextType: txType,
      settledInstallmentCount: instalments, movementCount: movements, splitLineCount,
      paysRevolvingPrincipal: paysPrincipal, rowIsCreditLeg,
      creditPaymentLinked: !!linkedPayment, creditPaymentHasBankLine: !!linkedPayment?.bankLine,
      creditPaymentEmpty: emptyLine,
    })
    if (plan.kind === 'refuse') { setPostError(plan.reason); return }
    // An empty stavka izvoda is posted on as it stands -- as it stands NOW.
    // It was read when the dialog opened; posted elsewhere since, a press here
    // would post it twice. So it is asked again, fresh, before anything is
    // written (rulings T8a, T8c).
    //
    // The same on a change of type: an empty line saved as another type is an
    // update or a move with nothing to unwind -- only while it is empty. The
    // revolving door (an empty line kept a credit payment, repaying the
    // principal) is not asked: it finds its own movement on a second save.
    const emptyAtSave = (plan.kind === 'recredit' && plan.nothingToRemove)
      || (emptyLine && txType !== 'credit_payment' && (plan.kind === 'update' || plan.kind === 'move'))
    if (emptyAtSave && rowId) {
      const now = await readCreditPayment(supabase, rowId)
      if (!now.ok) { setPostError(now.message); return }
      if (now.linked || !now.empty) { setPostError(POSTED_ELSEWHERE); return }
    }
    /**
     * A linked payment posted again. It is removed before it is posted, so
     * what it holds now -- its movement on the line, the instalments it
     * settled today -- is not weighed against the new posting.
     */
    const recrediting = plan.kind === 'recredit'
    const paymentRowIds = new Set<string>(linkedPayment
      ? [linkedPayment.paymentId, ...linkedPayment.legs.map(l => String(l.id))] : [])

    // The book columns of the payment, checked BEFORE anything is written. A
    // credit's instalments are in the credit's own currency (RSD or EUR), and
    // the payment's stored figure in that currency is what they are paid
    // down by — see services/creditPayment.ts.
    const booked = book.amounts
    if (!booked) {
      setPostError(`${book.error || 'Kurs je obavezan'}. Ništa nije proknjiženo.`)
      return
    }
    let creditLegs: ReturnType<typeof creditLegBooker> | null = null
    // The two legs' headings, before anything is written: unset, the payment
    // is refused rather than booked under no heading.
    let creditHeads: CreditLegs | null = null
    if (txType === 'credit_payment') {
      const credit = credits.find(c => c.id === selectedCreditId)
      try {
        creditHeads = creditLegsFrom(systemCategories.map)
      } catch (err: any) {
        setPostError(`${err.message} Ništa nije proknjiženo.`)
        return
      }
      try {
        creditLegs = creditLegBooker(credit?.currency, booked, credit?.name)
      } catch (err: any) {
        setPostError(`${err.message}. Ništa nije proknjiženo.`)
        return
      }
    }

    // ── The movement this payment would record, weighed before any write ──
    //
    // `recordCreditMovement` asks `refuseMovement` again against what the
    // database holds at the moment it writes, and it stays the ONLY write
    // path: an insert straight to the table skips the after-today,
    // before-drawn, after-maturity and amount checks. This asks the same pure
    // function first, so a repayment the ledger will not take stops the save
    // instead of leaving a principal expense leg posted against a balance that
    // never moved (Mintflow 3cba289).
    let repayment: (CreditMovement & { credit_id: string }) | null = null
    /** The movement this row already carries, when it carries one. */
    let alreadyRecorded: { credit_id?: string; moved_on: string; kind: string; amount: number | string } | null = null
    if (paysPrincipal && creditLegs) {
      const theCredit = credits.find(c => c.id === selectedCreditId)
      // The whole payment, in the LINE's own money, by the rule an instalment
      // is paid by: the payment's dinar figure for a dinar line, its euro
      // figure for a euro one. A euro payment against a dinar line becomes
      // dinars before it becomes an amount, and the payment's own figure is
      // never written as the line's. The principal leg below books the same
      // figure through `creditLegs`.
      const repaid = payableInCreditCurrency(
        checkCreditCurrency(theCredit?.currency, theCredit?.name), booked)
      repayment = {
        credit_id: selectedCreditId,
        moved_on: txDate,
        kind: 'repay',
        amount: Math.round(repaid * 100) / 100,
      }
      try {
        // ── Already recorded, and not recorded twice ──────────────────────
        //
        // A posted row corrected into a movement carries its own id onto the
        // movement, so the two can be read together afterwards — AND so that
        // saving the same row again does not step the balance down a second
        // time. A movement carries no fingerprint of its own; the row it came
        // from is the only thing that can say "this one is already on file".
        //
        // THE ROW IS STILL SAVED (Mintflow d521bb0). Refusing the whole save
        // left the corrected row editable exactly once and for ever. Only the
        // MOVEMENT and its leg are skipped, and what that leaves behind is
        // said out loud. Posted again, the old payment's movement goes with
        // its removal, so it is not this row's movement any more.
        if (rowId && !recrediting) {
          const { data: already, error: alreadyErr } = await supabase
            .from('credit_movements')
            .select('id, credit_id, moved_on, kind, amount')
            .eq('transaction_id', rowId)
          if (alreadyErr) throw alreadyErr
          if (already && already.length > 0) alreadyRecorded = already[0]
        }

        // Weighed only when there is still a movement to record. Against a
        // row that already carries one, the ledger read, the refusal and the
        // questions are all answering about a write that will not happen —
        // and `refuseMovement` would refuse the repayment for being larger
        // than a balance this save is not going to lower.
        if (!alreadyRecorded) {
          // Posted again: weighed without the movement the removal takes off.
          const ledger = (await movementsOf(selectedCreditId)).filter(m =>
            !recrediting || !paymentRowIds.has(String((m as { transaction_id?: string | null }).transaction_id)))
          // A principal with no movement behind it (Ruling R14): the mirror
          // would overwrite it with this repayment's net, unsaid.
          const unopened = refuseUnopenedLine(theCredit || {}, ledger)
          if (unopened) {
            setPostError(`${unopened} Ništa nije sačuvano.`)
            return
          }
          const refused = refuseMovement(repayment, ledger, {
            drawnOn: theCredit?.disbursement_date,
            maturity: theCredit?.maturity_date,
            today: new Date().toISOString().slice(0, 10),
            limit: theCredit?.credit_limit == null ? null : Number(theCredit.credit_limit),
            name: theCredit?.name ?? undefined,
            currency: theCredit?.currency ?? undefined,
          })
          if (refused) {
            setPostError(`${creditLabel(selectedCreditId)}: ${refused} Ništa nije sačuvano.`)
            return
          }

          const again = transaction ? '„Sačuvaj izmene“' : '„Proknjiži transakciju“'

          // ── The question the count above cannot answer ────────────────
          //
          // The settled-instalment refusal asks
          // `credit_installments.transaction_id`, which is not stamped
          // everywhere (see the count above), so a bank line that has
          // already settled an instalment can still reach here. A WARNING
          // DOES NOT NEED CERTAINTY, which is why this can be asked where a
          // refusal cannot be made (Mintflow ec3d6f3). If anything on THIS
          // line was settled on this row's own date, say so and let him
          // decide: he may legitimately repay principal on the same day
          // another bank line paid an instalment. Pressing again is his
          // answer, exactly as it is for an identical movement below.
          //
          // SAVED ROWS ONLY. A row being posted for the first time has paid
          // nothing yet, so the question would be noise on every repayment
          // entered on an instalment's due date.
          if (rowId) {
            const { data: sameDayRead, error: sameDayErr } = await supabase
              .from('credit_installments')
              .select('id, installment_no')
              .eq('credit_id', selectedCreditId)
              .eq('paid_date', txDate)
            if (sameDayErr) throw sameDayErr
            // Posted again: the instalments the old payment settled are put
            // back by its removal, so they are no question about this one.
            const sameDay = (sameDayRead || []).filter((i: { id: string }) =>
              !recrediting || !linkedPayment?.installmentIds.includes(i.id))
            const settledSignature = `${selectedCreditId}|${txDate}|`
              + (sameDay || []).map((i: any) => i.id).sort().join(',')
            if (sameDay && sameDay.length > 0 && acknowledgedSameDay.current !== settledSignature) {
              acknowledgedSameDay.current = settledSignature
              setPostError(
                `${creditLabel(selectedCreditId)}: na dan ${fmtDate(txDate)} `
                + `${sameDay.length === 1 ? 'zatvorena je jedna rata' : `zatvoreno je ${countOf(sameDay.length, 'rata', 'rate', 'rata')}`}. `
                + `Ako ${sameDay.length === 1 ? 'ju' : 'ih'} je platila ova stavka, upis povraćaja glavnice računa isti novac dvaput — `
                + 'jednom na rati i jednom sa duga linije. Ništa nije sačuvano — pritisnite '
                + `${again} ponovo da ga ipak upišete.`)
              return
            }
          }

          // ── A duplicate is a QUESTION, not a refusal ──────────────────
          //
          // A line may legitimately be repaid the same sum twice in one day,
          // so this cannot be a rule. It can only be asked in the moment
          // before the row is written, because afterwards nothing about it
          // reads as wrong: both movements are individually legitimate and the
          // balance has simply stepped down twice.
          const same = identicalMovements(repayment, ledger)
          const signature = JSON.stringify(repayment)
          if (same.length > 0 && acknowledgedDuplicate.current !== signature) {
            acknowledgedDuplicate.current = signature
            setPostError(
              `${creditLabel(selectedCreditId)} već ima `
              + `${same.length === 1 ? 'kretanje' : `${same.length} kretanja`} od `
              + `${fmtMoney(Number(repayment.amount), creditLegs.currency)} (povraćaj glavnice) `
              + `na dan ${fmtDate(repayment.moved_on)}. Ništa nije sačuvano — pritisnite `
              + `${again} ponovo da ga ipak upišete.`)
            return
          }
        }
      } catch (err: any) {
        setPostError(`Kretanja linije nisu mogla da se pročitaju, pa ništa nije sačuvano: ${err?.message || err}`)
        return
      }
    }

    // ── The drawdown this row records, carries, or lets go of ──────────────
    //
    // Weighed before any write, as the repayment above is and as Bulk import
    // weighs a drawdown: the line read afresh (a limit lowered on Krediti since
    // the dialog opened is what the database will weigh it against), the
    // amount in the line's own money by the row's book figure, the same
    // `refuseMovement` with the limit, and the same duplicate question.
    // `recordCreditMovement` asks again when it writes, and stays the only
    // write path for a movement.
    //
    // A saved row's drawdown is read again here, not taken from when the dialog
    // opened: a save that stopped after its movement was written finds it, and
    // the next press saves only the row.
    let drawdownPlan: DrawdownPlan = { kind: 'none' }
    /** The line a drawdown is recorded on, as read now. */
    let drawLine: any = null
    /** The line the carried drawdown is on, as read now. */
    let carriedLine: any = null
    if (carriedUnreadWhy) {
      setPostError(carriedUnread(carriedUnreadWhy))
      return
    }
    /**
     * Whether this save is one the drawdown step handles: a row inserted or
     * updated in `transactions` that neither is nor was a credit payment. A
     * line chosen on any other save -- a move between tables, a credit payment
     * made another type, an empty credit-payment stavka izvoda (ruling T8a)
     * saved as Direktna -- is refused rather than saved without its drawdown
     * (Mintflow a624fd7, I1). A drawdown row made a pass-through or a credit
     * payment is refused by `planSave` (its movement is counted).
     */
    const drawdownHandled = (plan.kind === 'insert' || plan.kind === 'update') && rowTable !== 'passthrough'
      && txType !== 'passthrough' && txType !== 'credit_payment' && rowType !== 'credit_payment'
    if (drawsOn && !drawdownHandled) {
      setPostError(DRAWDOWN_ON_A_MOVE)
      return
    }
    if (drawdownHandled) {
      let carried: CarriedDraw[] = []
      try {
        if (plan.kind === 'update' && rowId) {
          const { data, error } = await supabase.from('credit_movements')
            .select('id, credit_id, moved_on, kind, amount')
            .eq('transaction_id', rowId).eq('kind', 'draw')
          if (error) throw error
          carried = (data || []) as CarriedDraw[]
        }
        if (drawsOn) {
          const { data: line, error: lineErr } = await supabase.from('credits')
            // `principal_amount`: whether a line with no movement owes one.
            .select('id, name, bank, currency, kind, status, credit_limit, disbursement_date, maturity_date, principal_amount')
            .eq('id', drawsOn).maybeSingle()
          if (lineErr) throw lineErr
          // A missing currency reads as RSD, as everywhere a credit is listed.
          drawLine = line ? { ...line, currency: line.currency || 'RSD' } : null
        }
      } catch (err: any) {
        setPostError(`Kretanja linije nisu mogla da se pročitaju, pa ništa nije sačuvano: ${err?.message || err}`)
        return
      }
      // A line that is not there, or not revolving, cannot be drawn on. One
      // that is no longer active is refused below only if this save would
      // RECORD on it: a row whose drawdown on it is unchanged is still saved.
      if (drawsOn && (!drawLine || drawLine.kind !== 'revolving')) {
        setPostError(NOT_AN_ACTIVE_LINE)
        return
      }

      // Nothing about the drawdown changed since the dialog opened: it is the
      // movement on file, kept as it is -- not weighed again.
      let wanted: WantedDraw | null = drawsOn ? keptAsOpened(carriedOnOpen, transaction ?? null, {
        creditId: drawsOn, date: txDate, amount, currency, exchangeRate: exRate, eurRate,
      }) : null
      if (drawsOn && !wanted) {
        // What the line moves by, in ITS OWN money: Bulk import's rule, the
        // row's dinar book figure for a dinar line and its euro one for a
        // euro line.
        try {
          wanted = { credit_id: drawsOn, moved_on: txDate, amount: drawdownAmount(drawLine, booked) }
        } catch (err: any) {
          setPostError(`${bare(err?.message || String(err))}. Ništa nije sačuvano.`)
          return
        }
      }

      drawdownPlan = planDrawdown(carried, wanted)
      if (drawdownPlan.kind === 'refuse') { setPostError(`${drawdownPlan.reason} Ništa nije sačuvano.`); return }
      if ((drawdownPlan.kind === 'record' || drawdownPlan.kind === 'replace')
        && drawLine.status && drawLine.status !== 'active') {
        setPostError(NOT_AN_ACTIVE_LINE)
        return
      }

      // ── A closed month: refused before the line is touched ─────────────
      //
      // On a saved row the movement is written BEFORE the row, and
      // `credit_movements` carries no period lock: a row in a closed month,
      // or one moved into one, would have its drawdown removed or replaced
      // and the line repriced, and only then be refused by the row's own
      // trigger -- every press, for good. So the months of both dates are
      // weighed first, as the statement editor weighs its rows.
      //
      // Unlike the statement editor's courtesy check this one FAILS CLOSED,
      // as Mintflow's does: the trigger would only stop the row after the
      // line had moved, so a lock that cannot be read refuses the save. A
      // lock switched off lets it through.
      if (plan.kind === 'update' && drawdownPlan.kind !== 'none' && drawdownPlan.kind !== 'keep') {
        const unread = (why: string) => setPostError(`Zaključani periodi nisu mogli da se pročitaju (${bare(why)}), `
          + 'pa povlačenje nije promenjeno i ništa nije sačuvano.')
        try {
          const oldDate = String(transaction?.transaction_date || '').slice(0, 10)
          const months = Array.from(new Set([oldDate, txDate].filter(Boolean).map(d => d.slice(0, 7))))
          const companies = Array.from(new Set([transaction?.company_id, companyId].filter(Boolean) as string[]))
          const { data: flag, error: flagErr } = await supabase.from('feature_flags')
            .select('enabled').eq('name', 'period_lock').maybeSingle()
          if (flagErr) { unread(flagErr.message); return }
          if (flag?.enabled !== false && months.length > 0 && companies.length > 0) {
            const { data: closed, error: closedErr } = await supabase.from('closed_periods')
              .select('company_id, period').in('company_id', companies)
              .in('period', months.map(m => `${m}-01`))
            if (closedErr || !closed) { unread(closedErr?.message || 'baza nije vratila odgovor'); return }
            if (closed.length > 0) {
              const list = Array.from(new Set(closed.map((c: any) => String(c.period).slice(0, 7)))).sort()
                .map(m => `${m.slice(5, 7)}.${m.slice(0, 4)}.`).join(', ')
              setPostError(`Period ${list} je zaključan za ovu firmu — ništa nije promenjeno. `
                + 'Otključajte ga u Podešavanjima i pokušajte ponovo.')
              return
            }
          }
        } catch (err: any) {
          unread(err?.message || String(err))
          return
        }
      }

      const taken = drawdownPlan.kind === 'remove' || drawdownPlan.kind === 'replace' ? drawdownPlan.carried : null
      try {
        if (taken) {
          if (drawLine && drawLine.id === taken.credit_id) carriedLine = drawLine
          else {
            const { data: line, error: lineErr } = await supabase.from('credits')
              .select('id, name, currency').eq('id', taken.credit_id).maybeSingle()
            if (lineErr) throw lineErr
            carriedLine = line ? { ...line, currency: line.currency || 'RSD' } : { id: taken.credit_id, name: 'Linija', currency: 'RSD' }
          }
        }
        /** Each line's ledger, read once: the one the movement is weighed against. */
        const ledgers: Record<string, CreditMovement[]> = {}
        const ledgerOf = async (creditId: string) => {
          if (!ledgers[creditId]) ledgers[creditId] = await movementsOf(creditId)
          return ledgers[creditId]
        }

        // ── Taking it off must not leave a later repayment below zero ─────
        if (taken) {
          const before = await ledgerOf(taken.credit_id)
          const without = before.filter(m => m.id !== taken.id)
          const after: CreditMovement[] = drawdownPlan.kind === 'replace' && drawdownPlan.wanted.credit_id === taken.credit_id
            ? [...without, { moved_on: drawdownPlan.wanted.moved_on, kind: 'draw', amount: drawdownPlan.wanted.amount }]
            : without
          const off = refuseTakingOff(after, taken, carriedLine, drawdownPlan.kind === 'remove' ? 'removed' : 'changed', before)
          if (off) { setPostError(off); return }
        }

        if (drawdownPlan.kind === 'record' || drawdownPlan.kind === 'replace') {
          const w = drawdownPlan.wanted
          const full = await ledgerOf(w.credit_id)
          // A principal with no movement behind it, asked of the ledger as
          // read: the mirror would overwrite it with this drawdown, unsaid.
          const unopened = refuseUnopenedLine(drawLine, full)
          if (unopened) { setPostError(`${unopened} Ništa nije sačuvano.`); return }
          // Without the drawdown this save takes off, or it is counted
          // against the limit beside its own replacement.
          const ledger = taken ? full.filter(m => m.id !== taken.id) : full
          const draw: CreditMovement & { credit_id: string } = {
            credit_id: w.credit_id, moved_on: w.moved_on, kind: 'draw', amount: w.amount,
          }
          const refused = refuseMovement(draw, ledger, {
            drawnOn: drawLine.disbursement_date,
            maturity: drawLine.maturity_date,
            today: new Date().toISOString().slice(0, 10),
            limit: drawLine.credit_limit == null ? null : Number(drawLine.credit_limit),
            name: drawLine.name ?? undefined,
            currency: drawLine.currency ?? undefined,
          })
          if (refused) { setPostError(`${drawLine.name}: ${refused} Ništa nije sačuvano.`); return }

          // ── A duplicate is a QUESTION, not a refusal ──────────────────
          //
          // A line may legitimately be drawn twice for the same sum on one
          // day. Asked before anything is written, as the repayment is.
          const same = identicalMovements(draw, ledger)
          const signature = JSON.stringify(draw)
          if (same.length > 0 && acknowledgedDuplicate.current !== signature) {
            acknowledgedDuplicate.current = signature
            setPostError(
              `${drawLine.name} već ima `
              + `${same.length === 1 ? 'kretanje' : `${same.length} kretanja`} od `
              + `${fmtMoney(w.amount, drawLine.currency)} (povlačenje) na dan ${fmtDate(w.moved_on)} `
              + 'Ništa nije sačuvano — pritisnite '
              + `${transaction ? '„Sačuvaj izmene“' : '„Proknjiži transakciju“'} ponovo da ga ipak upišete.`)
            return
          }
        }

        // ── Taking a drawdown off is asked first ──────────────────────────
        //
        // The row is no longer a drawdown -- another type, subtype or stream,
        // or Nije povlačenje chosen -- so its movement comes off the line and
        // the schedule is repriced. Said with the line and the amount before
        // anything is written; pressing again is the answer.
        if (drawdownPlan.kind === 'remove' && acknowledgedRemoval.current !== drawdownPlan.carried.id) {
          acknowledgedRemoval.current = drawdownPlan.carried.id
          setPostError(removalQuestion(carriedLine.name, drawdownPlan.carried, carriedLine.currency))
          return
        }
      } catch (err: any) {
        setPostError(`Kretanja linije nisu mogla da se pročitaju, pa ništa nije sačuvano: ${err?.message || err}`)
        return
      }
    }
    /**
     * What the drawdown step said that a later failure must not lose: the
     * removal's reprice sentences, a recorded drawdown's schedule notes, and
     * that the movement changed before the row could be saved.
     */
    const drawdownNotes: string[] = []
    let drawdownFact = ''

    /** What a recorded movement left standing, or kept at its old price. */
    const creditNotes: string[] = []
    /**
     * What a recorded movement WROTE: rows now in Budžet i prognoza and
     * Novčani tok.
     *
     * A separate list from `creditNotes` because they leave by different
     * doors. A note holds the dialog open with the button dead, which is what
     * something to act on deserves; this rides the success screen and goes
     * with it (Mintflow 02794ee).
     */
    const scheduleWrote: string[] = []
    /** Set when a credit payment settled nothing at all — see below. */
    let paidNothing = ''
    /**
     * Where the opened row lives once it itself is written — moved, converted,
     * updated. Set at that write and not later, so a failure after it (a pair,
     * a link, a status refresh, a split) still reports the row as saved: it
     * was. Reported through `onSaved` on every way out of this function.
     */
    let savedRow: SavedRow | null = null
    const reportSaved = () => { if (savedRow && rowId && onSaved) onSaved(savedRow) }
    /** Set when a pass-through was saved but its pair could not be written. */
    let pairNote = ''

    /** A re-post: true from the removal of the old payment until the new one is posted. */
    let recreditPending = false
    /** What the removal said of the lines it repriced, said with whatever follows. */
    let removalNotes: string[] = []
    /**
     * What a re-post without a stavka izvoda has written of the new payment,
     * so a failure can say what stands: its first leg (`anchorPayment`) while
     * it stands, the principal and interest rows standing, and the
     * instalments it put its amount on. The fresh path has no undo.
     */
    const fresh: { anchorId: string | null; rows: number; marked: number[] } = { anchorId: null, rows: 0, marked: [] }
    /** A re-post on a stavka izvoda whose undo left some of its writes standing. */
    let postLeft = false

    /**
     * `fromCredit`, after the new row is written: the old payment removed,
     * its stavka izvoda's fingerprint handed to the new row when it has one --
     * so the statement line imports exactly once -- and the new row taken
     * back when the removal is refused. Every stop is a `Said`.
     *
     * NOT KNOWN IS NOT A REFUSAL. The removal may have committed, so the new
     * row is not taken back (it may be all that stands for the money) and is
     * reported, so the statement editor reads it again.
     */
    const takeOver = async (to: TxTable, newId: string) => {
      if (!linkedPayment) throw new Said(NOT_LINKED, false)
      const hand = linkedPayment.bankLine && transaction?.import_hash ? { table: to, id: newId } : undefined
      const removed = await removeCreditPayment(supabase, linkedPayment.paymentId, { handHashTo: hand, by: 'edit' })
      if (removed.ok) {
        // Also kept apart, so a step after this that fails still says them.
        removalNotes = removed.repriceNotes
        creditNotes.push(...removed.repriceNotes)
        // Its invoice links went with it; their stored status follows.
        if (removed.invoiceLinksRemoved > 0 && originalLinks.length > 0) {
          const staleErr = await refreshInvoiceStatuses(originalLinks.map(l => l.invoice_id))
          if (staleErr) creditNotes.push(releasedButStale(staleErr))
        }
        return
      }
      // The old payment may stand beside the new row: reported `alongside`,
      // so a list shows both rather than one in the other's place.
      if (removed.notKnown) {
        savedRow = { table: to, id: newId, alongside: true }
        throw new Said(`${removed.message} ${NEW_ROW_STANDS}`, true)
      }
      const back = await softDeleteRow(supabase, to, newId, user?.id ?? null)
      if (back.ok) throw new Said(removed.notLinked ? NOT_LINKED : notRemoved(removed.message), false)
      savedRow = { table: to, id: newId, alongside: true }
      throw new Said(bothStand(removed.message, back.message), true)
    }

    setSaving(true)
    try {
      let finalPartnerId = partnerId
      if (showNewPartner && newPartnerName) {
        const { data: newP, error: partnerErr } = await supabase.from('partners').insert({ name: newPartnerName }).select().single()
        if (partnerErr) throw partnerErr
        if (newP) finalPartnerId = newP.id
      }
      const isDirectWithPL = txType === 'direct'
      // An advance is a direct revenue receipt, but cash and a liability —
      // never P&L (CHECK transactions_advance_shape).
      const plImpact = isDirectWithPL && !advance
      // Everything above is a magnitude, as typed and as booked. A refund
      // writes the same figures with a minus — the amount and both book
      // figures together, never the two rates. Anything else writes exactly
      // what it wrote before.
      const writtenBook = bookAsRefund ? bookedAmounts(booked, -1) : booked
      const writtenAmount = bookAsRefund ? signedFigure(parseFloat(amount), -1) as number : parseFloat(amount)

      const payload = {
        company_id: companyId || null, bank_id: bankId || null,
        partner_id: finalPartnerId || null, transaction_date: txDate,
        statement_number: statement || null, type: txType,
        // An invoice payment carries the side of the invoices it settles:
        // the cash line reads a receipt against a revenue billing as an
        // inflow by it (cashTimeline.cashDirection).
        tx_subtype: txType === 'direct' ? directSubtype
          : txType === 'invoice_payment' ? paymentSubtypeFor(linkedInvoices.map(l => l.type)) : null,
        is_advance: advance,
        currency, amount: writtenAmount,
        exchange_rate: booked.exchange_rate, eur_rate: booked.eur_rate,
        amount_rsd: writtenBook.amount_rsd, amount_eur: writtenBook.amount_eur,
        is_indexed: isIndexed, pl_impact: plImpact,
        pl_category: isDirectWithPL ? (plCatName || null) : null,
        pl_subcategory: isDirectWithPL ? (plSubName || null) : null,
        department: isDirectWithPL ? (deptName || null) : null,
        // No longer part of a transaction: written null, so an edited row
        // never keeps an old value there.
        dept_subcategory: null,
        expense_description: null,
        revenue_stream: isDirectWithPL ? (revStream || null) : null,
        // Only a direct row has a P&L of its own to put on a project (an
        // invoice payment's project is the invoice's), and a split row's
        // projects are on its lines.
        project_id: isDirectWithPL && !splitActive ? projectId : null,
        dept_split_type: deptSplit,
        cf_type: isDirectWithPL && directSubtype === 'expense' ? (cfType || null) : null,
        cf_frequency: cfType === 'recurring' ? cfFrequency : null,
        cf_next_month_est: cfType === 'recurring' ? (cfNextMonthEst ? parseFloat(cfNextMonthEst) : (amount ? parseFloat(amount) : null)) : null,
        cf_accrual_from: cfType === 'accrual' ? (cfAccrualFrom || null) : null,
        cf_accrual_to: cfType === 'accrual' ? (cfAccrualTo || null) : null,
        cf_capex_months: cfType === 'capex' ? (cfCapexMonths ? parseInt(cfCapexMonths) : null) : null,
        cf_reimbursable_date: cfType === 'reimbursable' ? (cfReimbursableDate || null) : null,
        // A refund is one-time and is never carried into a future month
        // (D2). Overwrites the seven keys above in place; adds nothing.
        ...(bookAsRefund ? REFUND_CASH_FLOW : {}),
        account_number: accNum || null, model: model || null,
        reference_number: refNum || null, note: note || null,
        tags: tags.length > 0 ? tags : null, status: 'posted',
      }

      if (plan.kind === 'convert') {
        // ── A saved row that becomes a credit payment ─────────────────────────
        //
        // The row itself becomes the bank line, in the statement's shape:
        // `payload` is already typed `credit_payment`, with `pl_impact: false`
        // and its classification cleared, because the type is not `direct`.
        // The legs, the instalments and any movement are posted beside it by
        // the statement's own code, and all of it is taken back if any step
        // fails. See services/convertToCreditPayment.ts.
        //
        // Weighed above like any credit payment: the credit's currency, the
        // headings of its legs, and on a revolving line the repayment against
        // the ledger.
        if (!creditLegs || !creditHeads) throw new Error('Otplata kredita nije pripremljena — ništa nije proknjiženo.')
        const theCredit = credits.find(c => c.id === selectedCreditId)
        const creditName = theCredit?.name || 'Kredit'
        // Oldest first, as the new-payment path walks them. Only these: what
        // is left after them goes nowhere, as on the statement.
        const sortedInstIds = [...selectedInstallmentIds].sort((a, b) => {
          const ia = creditInstallments.find(i => i.id === a)
          const ib = creditInstallments.find(i => i.id === b)
          return (ia?.due_date || '').localeCompare(ib?.due_date || '')
        })
        const done = await convertToCreditPayment(supabase, {
          source: sourceRowOf(plan.from, transaction),
          bankLine: payload,
          posting: {
            companyId: companyId || null,
            bankId: bankId || null,
            partnerId: finalPartnerId || null,
            date: txDate,
            statementNumber: statement || null,
            payment: booked,
            // `known`: a credit not loaded prints as 'Kredit', and no note is matched on that.
            credit: { id: selectedCreditId, name: creditName, currency: theCredit?.currency, known: !!theCredit },
            creditHeads,
            installmentIds: sortedInstIds,
            repayment,
            noteText: note || null,
            label: creditName,
          },
        })
        if (!done.ok) {
          // Invoices whose links were left released; their stored status has
          // to follow, and a refresh that fails is said with the rest.
          const staleErr = await refreshInvoiceStatuses(done.releasedInvoiceIds)
          const said = staleErr ? `${done.message} ${releasedButStale(staleErr)}` : done.message
          // The posting could not all be taken back, so the row was left the
          // bank line of the rows still standing: it WAS changed. Said as
          // saved, and held open below, so a second press cannot post a
          // second set of legs beside them.
          if (done.bankLineStands && done.bankLineId) {
            savedRow = { table: 'transactions', id: done.bankLineId, creditPayment: true }
          }
          // Settled nothing and changed nothing: said bare, as the
          // new-payment path says it, and not as a failure to post.
          if (!done.settledNothing) throw new Error(said)
          paidNothing = said
        } else {
          savedRow = { table: 'transactions', id: done.bankLineId, creditPayment: true }
          // From here the payment is posted and stays posted: what fails is
          // said, never undone.
          const refreshErr = await refreshInvoiceStatuses(done.releasedInvoiceIds)
          if (refreshErr) creditNotes.push(releasedButStale(refreshErr))
          // A revolving line is never closed by a balance; see
          // `closeCreditIfSettled`. Only the instalment path can finish a credit.
          if (!repayment) {
            const { error: closeErr } = await closeCreditIfSettled(selectedCreditId)
            if (closeErr) {
              creditNotes.push(
                `${creditName}: plaćanje je proknjiženo, ali kredit nije mogao da se zatvori: ${closeErr.message}`)
            }
          }
          // Two channels, as on every credit payment: a note holds this dialog
          // open, and what the schedule wrote rides the success screen.
          creditNotes.push(...done.notes)
          scheduleWrote.push(...done.scheduleWrote)
          setConverted(true)
        }

      } else if (txType === 'passthrough') {
        // ── Pass-through ──────────────────────────────────────────────────────
        // The pair is not in here: it is decided below, per kind of save.
        const ptPayload = {
          company_id: companyId || null, bank_id: bankId || null,
          partner_id: finalPartnerId || null, transaction_date: txDate,
          // Written as the old pass-through dialog wrote it, so the field on the
          // first step is not shown and then silently dropped.
          statement_number: statement || null,
          direction: ptDirection, period_month: ptPeriodMonth || null,
          currency, amount: parseFloat(amount),
          exchange_rate: booked.exchange_rate, eur_rate: booked.eur_rate,
          amount_rsd: booked.amount_rsd, amount_eur: booked.amount_eur,
          note: note || null,
          account_number: accNum || null, model: model || null, reference_number: refNum || null,
        }
        if (plan.kind === 'move') {
          // Out of `transactions` and into `passthrough`: inserted carrying
          // its statement batch and fingerprint, its invoices released, the
          // source soft-deleted last, and all of it taken back on a failure.
          // See services/rowMove.ts. Written `unpaired` with no pair: pairing
          // is done by opening the entry again.
          const moved = await moveRow(supabase, sourceRowOf('transactions', transaction), 'passthrough',
            { ...ptPayload, pair_id: null, status: 'unpaired' })
          if (!moved.ok) {
            // Invoices whose links the undo could not write back; a refresh
            // that fails is said with the rest.
            const staleErr = await refreshInvoiceStatuses(moved.releasedInvoiceIds)
            throw new Error(staleErr ? `${moved.message} ${releasedButStale(staleErr)}` : moved.message)
          }
          savedRow = { table: 'passthrough', id: moved.newId }
          const refreshErr = await refreshInvoiceStatuses(moved.releasedInvoiceIds)
          if (refreshErr) creditNotes.push(releasedButStale(refreshErr))
        } else if (plan.kind === 'fromCredit') {
          // ── A linked credit payment made a pass-through ───────────────────
          //
          // The new entry first, with the statement's batch and statement
          // line and none of the fingerprint; then the payment removed,
          // handing it the fingerprint (`takeOver`). Written unpaired, as a
          // moved row is.
          const { data: made, error: ptErr } = await supabase.from('passthrough')
            .insert({ ...ptPayload, ...statementBatch, pair_id: null, status: 'unpaired' }).select('id').single()
          if (ptErr) throw ptErr
          if (!made?.id) throw new Error('Prolazna stavka nije vratila ID — možda nije sačuvana.')
          await takeOver('passthrough', made.id)
          savedRow = { table: 'passthrough', id: made.id }
          setPtSavedStatus('unpaired')
        } else {
          // ── The pair, read fresh before anything is written ───────────────
          //
          // What the list showed may be stale. The partner is read again by
          // id; only one that still exists and is free — or still points at
          // this entry — is written as its pair.
          //
          // THE SAVED PAIR, GONE, IS DROPPED: the entry is saved unpaired and
          // the success screen says so, rather than keeping a `pair_id` that
          // points at nothing. The same for a saved partner that no longer
          // belongs with this entry: another company, or the same direction.
          //
          // A NEWLY CHOSEN partner that is gone, taken, or no longer belongs
          // with it is refused before any write: the owner chose a pair, and
          // saving it without one would not be what was pressed.
          let next: { id: string; amount_rsd: number | null } | null = null
          let droppedSavedPair = false
          const chosenId = pairingOffered && pairId ? pairId : null
          if (chosenId) {
            const { data: found, error: readErr } = await supabase
              .from('passthrough').select('id, amount_rsd, pair_id, direction, company_id').eq('id', chosenId)
            if (readErr) throw new Error(`Stavka sa kojom je uparena nije mogla da se učita (${readErr.message}). Ništa nije sačuvano.`)
            const partner = (found || [])[0]
            const free = !!partner && (!partner.pair_id || (!!rowId && partner.pair_id === rowId))
            const belongs = !!partner
              && (partner.company_id ?? null) === (companyId || null)
              && partner.direction !== ptDirection
            if (free && belongs) next = { id: partner.id, amount_rsd: partner.amount_rsd ?? null }
            else if (chosenId === savedPairId) droppedSavedPair = true
            else if (!free) throw new Error('Stavka izabrana za par više ne postoji ili je u međuvremenu uparena sa drugom stavkom. Ništa nije sačuvano — ponovo izaberite par.')
            else throw new Error(`Stavka izabrana za par više nije neuparena stavka ove firme (${otherSide}). Ništa nije sačuvano — ponovo izaberite par.`)
          }
          // `own` does not depend on the row's id, so it can be written with
          // the row; the partner's write needs the id, which an insert returns.
          const pairPlanFor = (id: string): PairWrites =>
            planPairWrites({ rowId: id, previousPairId: savedPairId, next, ownRsd: booked.amount_rsd })
          const rowPayload = { ...ptPayload, ...pairPlanFor(rowId ?? '').own }

          let savedId: string
          if (plan.kind === 'update') {
            const { data: updated, error: ptErr } = await supabase
              .from('passthrough').update(rowPayload).eq('id', rowId).select('id')
            if (ptErr) throw ptErr
            if (!updated || updated.length === 0)
              throw new Error(`Prolazna stavka ${rowId} nije izmenjena — ništa nije sačuvano.`)
            savedId = rowId as string
          } else {
            const { data: made, error: ptErr } = await supabase
              .from('passthrough').insert(rowPayload).select('id').single()
            if (ptErr) throw ptErr
            if (!made?.id) throw new Error('Prolazna stavka nije vratila ID — možda nije sačuvana.')
            savedId = made.id
          }
          savedRow = { table: 'passthrough', id: savedId }

          // ── From here the entry is saved, and stays saved ──────────────────
          const sides = await writePairSides(pairPlanFor(savedId), savedId)
          if (sides.partnerErr) {
            pairNote = `Stavka je sačuvana, ali njen par nije mogao da se upiše (${sides.partnerErr}). Otvorite drugu stavku i ponovo je uparite.`
            // Both halves are said: the release was still attempted.
            if (sides.releaseErr) {
              pairNote += ` Ni prethodni par nije mogao da se odvoji (${sides.releaseErr}).`
            } else if (sides.released) {
              pairNote += ' Prethodni par je odvojen i sada je neuparen.'
            }
          } else if (sides.releaseErr) {
            pairNote = `Stavka je sačuvana, ali prethodni par nije mogao da se odvoji (${sides.releaseErr}). Otvorite tu stavku i ponovo je sačuvajte — biće sačuvana kao neuparena.`
          }
          setPtSavedStatus(pairPlanFor(savedId).own.status)
          if (droppedSavedPair) {
            scheduleWrote.push('Stavka sa kojom je bila uparena više ne postoji, pa je sačuvana kao neuparena.')
          }
        }

      } else if (txType === 'credit_payment') {
        // ── Credit payment ────────────────────────────────────────────────────
        // Instalments are in the credit's own currency. The payment covers its
        // stored figure in that currency, and each leg is a row in that
        // currency at the payment's rates, the last leg taking the rounding —
        // services/creditPayment.ts.
        if (!creditLegs) throw new Error('Otplata kredita nije pripremljena — ništa nije proknjiženo.')
        const legs = creditLegs
        const creditName = credits.find(c => c.id === selectedCreditId)?.name || 'Kredit'

        // ── The payment's id, on a payment typed here ────────────────────
        //
        // A credit payment's rows name the payment they belong to
        // (`credit_payment_id`, 20261209090000), which is how it is removed
        // exactly. A payment with a bank line is named by that line. One typed
        // in fresh here has no bank line, so its id is its FIRST leg's id, and
        // that leg names itself: one checked update right after its insert,
        // before any other leg is written, so no later leg names a payment
        // that is not there yet. `.select()` turns a zero-row update into an
        // error rather than a silent success.
        //
        // REFUSED, THE LEG IS TAKEN BACK and nothing is posted, the way a
        // refused movement takes back the repayment's leg below: through
        // `delete_transaction_cascade`. Nothing else of the payment exists yet
        // (Mintflow ce1265f, a88c3c5).
        const anchorPayment = async (legId: string, what: 'glavnice' | 'kamate', amountCcy: number) => {
          const { data: linked, error: linkErr } = await supabase
            .from('transactions').update({ credit_payment_id: legId }).eq('id', legId).select('id')
          if (!linkErr && linked && linked.length > 0) { fresh.anchorId = legId; return }
          const why = (linkErr?.message || 'nijedan red nije izmenjen').replace(/\.+$/, '')
          const back = await deleteTransactionSafely(supabase, { transactionId: legId })
          if (back.ok) {
            fresh.rows = Math.max(0, fresh.rows - 1)
            throw new Error(`${creditName}: red ${what} nije mogao da se poveže sa svojim plaćanjem (${why}), `
              + 'pa je povučen. Ništa nije proknjiženo.')
          }
          const stands = `${creditName}: red ${what} nije mogao da se poveže sa svojim plaćanjem (${why}). `
            + `Red ${what} od ${fmtMoney(amountCcy, legs.currency)} JE upisan, a nije mogao da se povuče: `
            + `${back.message.replace(/\.+$/, '')}. Obrišite ga u Glavnoj knjizi ili zamolite administratora da to uradi.`
          // A re-post says this as its own partial post, and decides there.
          if (recreditPending) throw new Error(stands)
          // The leg stands: held, so a second press writes no second one.
          throw new Said(stands, true)
        }

        // ── A principal repayment on a revolving line ────────────────────
        //
        // No instalment is selected and none is asked for: a facility has no
        // scheduled principal row to tick. The whole payment becomes one
        // `repay` movement — which is what moves the balance, reprices the
        // interest schedule from that month on and feeds Budžet i prognoza
        // and Novčani tok — plus one expense leg on the principal heading,
        // exactly where an annuity's principal lands (Mintflow 3cba289).
        //
        // ON A POSTED ROW THE MOVEMENT IS WRITTEN FIRST. It is the write that
        // can still be refused, and a refusal after the leg was written would
        // leave an expense posted against a balance that never moved.
        //
        // TYPED IN FRESH, THE LEG IS WRITTEN FIRST, and the movement points at
        // it (Ruling R15). There is no bank line on this path, so the leg is
        // the only row the movement can belong to — and a movement that
        // belongs to no row is one no delete can ever remove: deleting the leg
        // left the line owing less for good (final review I3). Refused, the
        // leg is taken back.
        //
        // ── Posted again: the old payment removed first ─────────────────
        //
        // A linked credit payment kept as one is removed whole -- its legs,
        // its amounts on its instalments, its movements -- and posted again
        // as the form now reads (Mintflow delivery 2, Task 8). With a stavka
        // izvoda the line is KEPT (its id, its fingerprint, its statement and
        // statement line) and posted on; without one the payment is posted as
        // a fresh one, which writes a new anchor.
        //
        // A refusal has changed nothing and is said as the database said it.
        // A lost answer is said as not known and nothing more is written: the
        // payment may be gone or may stand, and only a fresh read says. From
        // the removal on, a failure says the old payment is gone.
        /** The posted row this save corrects; none when the payment is posted afresh. */
        const postedRowId = recrediting ? null : rowId
        if (plan.kind === 'recredit' && plan.nothingToRemove) {
          // An empty stavka izvoda (ruling T8a): its old payment was removed
          // by an earlier save, so a failure from here is said the same way.
          recreditPending = true
          if (rowId) savedRow = { table: 'transactions', id: rowId, creditPayment: true }
        } else if (plan.kind === 'recredit') {
          if (!linkedPayment) throw new Said(NOT_LINKED, false)
          const removed = await removeCreditPayment(supabase, linkedPayment.paymentId,
            { keepBankLine: plan.keepBankLine, by: 'edit' })
          if (!removed.ok) {
            if (removed.notKnown && linkedPayment.bankLine) {
              savedRow = { table: 'transactions', id: linkedPayment.paymentId, creditPayment: true }
            }
            throw new Said(removed.message, !!removed.notKnown)
          }
          recreditPending = true
          removalNotes = removed.repriceNotes
          if (plan.keepBankLine) savedRow = { table: 'transactions', id: linkedPayment.paymentId, creditPayment: true }
        }

        /** The stavka izvoda a re-post is posted on: the kept one, or an empty one. */
        const bankLineId: string | null = plan.kind !== 'recredit' || !plan.keepBankLine ? null
          : plan.nothingToRemove ? rowId : linkedPayment?.paymentId ?? null
        if (bankLineId) {
          // ── Posted again on its own stavka izvoda ──────────────────────
          //
          // The line's own fields first, as the form holds them, in one
          // checked update; then the statement's posting on it, in 'undo'
          // mode, which takes back its own writes if it stops. The legs are
          // booked off the form's book columns (`booked`), as a statement
          // books them off the line's.
          const { data: updated, error: updErr } = await supabase
            .from('transactions').update(payload).eq('id', bankLineId).select('id')
          if (updErr || !updated || updated.length === 0) {
            throw new Error(`stavka izvoda nije mogla da se izmeni (${bare(updErr?.message || 'nijedan red nije izmenjen')})`)
          }
          const sortedInstIds = [...selectedInstallmentIds].sort((a, b) => {
            const ia = creditInstallments.find(i => i.id === a)
            const ib = creditInstallments.find(i => i.id === b)
            return (ia?.due_date || '').localeCompare(ib?.due_date || '')
          })
          const done = await postCreditPayment(supabase, {
            bankLineId,
            importBatchId: transaction?.import_batch_id ?? null,
            companyId: companyId || null,
            bankId: bankId || null,
            partnerId: finalPartnerId || null,
            date: txDate,
            statementNumber: statement || null,
            payment: booked,
            // `known`: a credit not loaded prints as 'Kredit', and no note is matched on that.
            credit: { id: selectedCreditId, name: creditName, currency: legs.currency, known: credits.some(c => c.id === selectedCreditId) },
            creditHeads: creditHeads!,
            installmentIds: sortedInstIds,
            repayment,
            noteText: note || null,
            label: creditName,
          }, 'undo')
          if (!done.ok) {
            postLeft = done.writes.legIds.length > 0 || done.writes.installments.length > 0 || done.writes.movementRecorded
            throw new Error(done.message)
          }
          if (!repayment && done.settled <= 0) throw new Error(SETTLED_NOTHING)
          recreditPending = false
          // A revolving line is never closed by a balance; see
          // `closeCreditIfSettled`. Only the instalment path can finish a credit.
          if (!repayment) {
            const { error: closeErr } = await closeCreditIfSettled(selectedCreditId)
            if (closeErr) {
              creditNotes.push(
                `${creditName}: plaćanje je proknjiženo, ali kredit nije mogao da se zatvori: ${closeErr.message}`)
            }
          }
          creditNotes.push(...done.notes)
          scheduleWrote.push(...done.scheduleWrote)
        } else if (repayment) {
          // The leg: the same figure the movement carries, the line's share of
          // the payment, read off the same book columns.
          const legRow = {
            // The bank line's batch, so "Obriši izvod" takes this leg with it.
            ...legBatch,
            company_id: companyId || null,
            bank_id: bankId || null,
            partner_id: finalPartnerId || null,
            transaction_date: txDate,
            statement_number: statement || null,
            // The payment it belongs to. On a posted row that is the row
            // itself, the bank line this correction makes it. Typed in fresh
            // there is no bank line: the leg is written with none and made
            // its own payment right after (`anchorPayment`). A facility has
            // no scheduled principal, so no instalment is named. Posted
            // again without a stavka izvoda, it is a fresh payment too.
            credit_payment_id: postedRowId,
            type: 'credit_payment',
            tx_subtype: 'expense',
            ...legs.book(legs.payable),
            pl_impact: true,
            ...creditHeads!.principal,
            // NOT `recurring`. A revolving line is repaid when the owner
            // decides to, and a repayment marked monthly would put this
            // figure into every following month of the cash forecast.
            cf_type: 'one_time',
            cf_frequency: null,
            note: creditNote('principal', creditName, null, legs.payable, note, legs.currency),
            status: 'posted',
          }
          /** What a recorded movement says, through the two channels. */
          const sayRecorded = (done: Awaited<ReturnType<typeof recordCreditMovement>>) => {
            if (!done.ok) {
              // RECORDED, with only the schedule rewrite failed (Mintflow
              // 3901898): the money moved and the movement says so, so the
              // row and the leg beside it are saved too. The sentence — "do
              // not enter it again", and where to make the schedule — holds
              // the dialog open with its button dead.
              creditNotes.push(`${creditName}: ${done.message}`)
              return
            }
            // Two channels on purpose. `creditNotes` HOLDS THIS DIALOG OPEN
            // with the button dead; `scheduleWrote` rides the success screen,
            // which closes by itself. A stale forecast or a month kept at its
            // old price is something to act on; a count of rows written is not.
            sayWhatTheScheduleDid(creditNotes, creditName, done)
            sayWhatTheScheduleWrote(scheduleWrote, creditName, done)
          }

          if (alreadyRecorded) {
            // ── Recorded once, and the row still saveable ──────────────
            //
            // The movement and its leg were written the first time this row
            // was corrected; neither is written again. The row IS saved, so a
            // later correction to the date, the amount or the partner is not
            // refused for ever — and if that correction moves the figures away
            // from what the movement holds, it is named, because the balance
            // and the interest schedule follow the MOVEMENT. A recorded
            // movement cannot be changed from any screen in this app, so this
            // sentence points at no control: it says what is true and where it
            // can be seen (Mintflow d521bb0).
            const held = {
              amount: Number(alreadyRecorded.amount),
              on: alreadyRecorded.moved_on,
              name: creditLabel(alreadyRecorded.credit_id || repayment.credit_id),
            }
            const moved = held.amount !== Number(repayment.amount) || held.on !== repayment.moved_on
            creditNotes.push(
              `${held.name}: ova transakcija već nosi `
              + `${alreadyRecorded.kind === 'repay' ? 'povraćaj glavnice' : 'povlačenje'} od `
              + `${fmtMoney(held.amount, legs.currency)} na dan ${fmtDate(held.on)}, pa nije upisano ni `
              + 'drugo kretanje ni drugi red glavnice.'
              + (moved
                ? ` Stavka sada glasi ${fmtMoney(Number(repayment.amount), legs.currency)}`
                  + ` na dan ${fmtDate(repayment.moved_on)}, a dug i plan otplate kamate prate`
                  + ' kretanje, ne stavku. To dvoje se može uporediti ispod linije na stranici Krediti.'
                : ''))
          } else if (postedRowId) {
            const done = await recordCreditMovement(
              // The posted row this correction is being made on, carried onto
              // the movement so the two can be read together — and so saving it
              // again finds the movement rather than writing a second.
              supabase, { ...repayment, transaction_id: postedRowId })
            // Not stored: nothing is, and the save stops before the row or
            // the leg.
            if (!done.ok && !done.recorded) throw new Error(`${creditName}: ${done.message}`)
            sayRecorded(done)
          } else {
            const { data: leg, error: legErr } = await supabase
              .from('transactions').insert(legRow).select('id').single()
            if (legErr || !leg?.id) {
              throw new Error(`${creditName}: red glavnice nije mogao da se upiše `
                + `(${legErr?.message || 'baza nije vratila red'}), pa ni povraćaj nije upisan.`)
            }
            fresh.rows += 1
            // Its own payment, before the movement is written against it.
            await anchorPayment(leg.id, 'glavnice', legs.payable)
            const done = await recordCreditMovement(supabase, { ...repayment, transaction_id: leg.id })
            if (!done.ok && !done.recorded) {
              // Taken back the way the owner would delete it, through
              // `delete_transaction_cascade`, which also removes a movement
              // that landed while the answer did not ("ne zna se da li je
              // kretanje upisano"): it points at this leg.
              const back = await deleteTransactionSafely(supabase, { transactionId: leg.id })
              // Taken back: nothing of the new payment stands, its anchor neither.
              if (back.ok) { fresh.anchorId = null; fresh.rows = 0 }
              if (back.ok) throw new Error(`${creditName}: ${done.message}`)
              const stands = `${creditName}: ${done.message.replace(/\.+$/, '')}. `
                + `Red glavnice od ${fmtMoney(legs.payable, legs.currency)} JE upisan, a nije mogao da se povuče: `
                + `${back.message} Obrišite ga u Glavnoj knjizi.`
              // A re-post says this as its own partial post, and decides there.
              if (recreditPending) throw new Error(stands)
              // The leg stands: held, so a second press writes no second one.
              throw new Said(stands, true)
            }
            sayRecorded(done)
          }
          // Posted again: what fails from here is not the re-post. A movement
          // recorded with only its schedule rewrite failed is no partial
          // re-post either: `sayRecorded` said it as a note.
          recreditPending = false

          // ── The posted row, corrected ────────────────────────────────
          //
          // This is the only credit payment that can be saved from a row that
          // already exists, so it is the only one whose row can be edited at
          // the same time. Without this the dialog would say "Transakcija je
          // izmenjena" over a row it had not touched, and a corrected date or
          // amount would reach the movement and not the row it came from.
          //
          // `.select()` is what turns a zero-row update into an error: without
          // it PostgREST answers 200 whether or not it changed anything.
          if (plan.kind === 'update') {
            const { data: updated, error: updErr } = await supabase
              .from('transactions').update(payload).eq('id', rowId).select('id')
            if (updErr) throw updErr
            if (!updated || updated.length === 0) {
              throw new Error(alreadyRecorded
                ? `${creditName}: transakcija ${rowId} nije izmenjena — ništa nije sačuvano. `
                  + 'Ni kretanje koje ova stavka već nosi nije menjano.'
                : `${creditName}: kretanje JE upisano, ali transakcija ${rowId} nije izmenjena. `
                  + 'Ne upisujte povraćaj ponovo — ispravite stavku u Glavnoj knjizi.')
            }
            savedRow = { table: 'transactions', id: rowId as string, creditPayment: true }
          }

          // On a posted row the leg follows the movement; typed in fresh it
          // was written above, before it.
          if (!alreadyRecorded && postedRowId) {
            const { error: legErr } = await supabase.from('transactions').insert(legRow)
            // NOT thrown. By now the movement IS recorded (and, on a posted
            // row, the row saved), so "Transakcija nije proknjižena" would be
            // false, and a second save would find the movement, write no leg,
            // and leave the P&L short without a word. Said instead, in the
            // style of the zero-row note: what is written, what is not, and
            // what to do. The note holds the dialog open with its button dead.
            if (legErr) {
              creditNotes.push(
                `${creditName}: kretanje JE upisano${plan.kind === 'update' ? ' i stavka je sačuvana' : ''}, `
                + `ali red glavnice od ${fmtMoney(legs.payable, legs.currency)} NIJE upisan (${legErr.message}). `
                + 'Ne upisujte povraćaj ponovo — ponovno čuvanje ne bi upisalo ni red glavnice. '
                + 'Unesite red glavnice ručno u Glavnoj knjizi, '
                + 'inače P&L nema tu otplatu.')
            }
          }
          // NO CLOSE. A revolving facility repaid to nothing is still a line —
          // it may be drawn again, and closing it would stop its interest
          // schedule — so `closeCreditIfSettled` returns early for every one of
          // them and a call here could only ever do nothing.
        } else {

        let remaining = legs.payable

        // What this payment actually settled, in the credit's currency. A
        // payment that settles NOTHING — every instalment it names already
        // settled since the list was read, or an amount too small to put
        // against one — can only be known after the loop has read them all.
        let settledHere = 0

        // Sort selected installments by due_date (oldest first)
        const sortedInstIds = [...selectedInstallmentIds].sort((a, b) => {
          const ia = creditInstallments.find(i => i.id === a)
          const ib = creditInstallments.find(i => i.id === b)
          return (ia?.due_date || '').localeCompare(ib?.due_date || '')
        })

        // Fetch next outstanding installments for overflow
        const { data: nextInsts, error: nextErr } = await supabase
          .from('credit_installments')
          .select('id, installment_no, due_date, principal_amount, interest_amount, total_amount, status, paid_amount')
          .eq('credit_id', selectedCreditId)
          .eq('status', 'outstanding')
          .order('due_date')
        if (nextErr) throw nextErr

        // Posted again: the instalments it names as the removal left them,
        // read now. The list on screen was read before the removal.
        let freshSelected: CreditInstallment[] = []
        if (recrediting && sortedInstIds.length > 0) {
          const { data: again, error: againErr } = await supabase.from('credit_installments')
            .select('id, installment_no, due_date, principal_amount, interest_amount, total_amount, status, paid_amount')
            .in('id', sortedInstIds)
          if (againErr) throw againErr
          // `numeric` may arrive as a string; added to a number it would concatenate.
          freshSelected = ((again || []) as CreditInstallment[]).map(i => ({
            ...i,
            principal_amount: Number(i.principal_amount) || 0,
            interest_amount: Number(i.interest_amount) || 0,
            total_amount: Number(i.total_amount) || 0,
            paid_amount: Number(i.paid_amount) || 0,
          }))
        }

        // Build full ordered list: selected first (sorted), then remaining for overflow
        const selectedSet = new Set(sortedInstIds)
        const overflowIds = (nextInsts || [])
          .filter(i => !selectedSet.has(i.id))
          .map(i => i.id)
        const allInstIds = [...sortedInstIds, ...overflowIds]

        /** An instalment as this save reads it: re-read on a re-post, else as listed. */
        const instFor = (instId: string) => (recrediting
          ? freshSelected.find(i => i.id === instId) || (nextInsts || []).find(i => i.id === instId)
          : creditInstallments.find(i => i.id === instId) || (nextInsts || []).find(i => i.id === instId))

        // What each instalment still owes on each part is what its own live
        // rows booked to that part, read once for all of them: a principal
        // payment after the interest line finds the principal still due. Only
        // instalments that already hold money are read -- with nothing paid,
        // every part is due either way -- and none at all when none does. A
        // read that fails, or rows that do not add up to paid_amount, leave
        // the principal-first reading of it, and a note says so (Mintflow
        // 37aca16, 4818e0f). The credit's own name, never the 'Kredit' a
        // missing one is written as.
        const bookedName = credits.find(c => c.id === selectedCreditId)?.name ?? null
        const heldIds = allInstIds.filter(id => holdsMoney(instFor(id)?.paid_amount))
        const bookedLegs = heldIds.length > 0 ? await readBookedLegs(supabase, bookedName, heldIds) : []

        // The payment's id: its first leg, whichever that is, made so the
        // moment it is written (`anchorPayment`). Every later leg names it.
        //
        // THE INSTALMENT IS NAMED LAST (Mintflow ruling T3b). The legs are
        // written with no `credit_installment_id`; once the instalment is
        // marked, one checked update names it on exactly that instalment's
        // legs of this payment -- an overflow instalment's too. A stop before
        // that leaves instalment-shaped legs with no link, which removing the
        // payment refuses and the delete cascades treat as they always did
        // (reset by stamp): a half-written payment is never made worse.
        let anchorId: string | null = null

        for (const instId of allInstIds) {
          if (remaining <= 0.01) break

          // Get installment data
          const inst = instFor(instId)
          if (!inst) continue

          // Account for already paid amount (partial from previous payment)
          const alreadyPaid = inst.paid_amount || 0
          const due = instalmentDues(inst, holdsMoney(inst.paid_amount) ? bookedLegs : [], bookedName)
          const remainingPrincipal = due.principal
          const remainingInterest = due.interest
          const remainingTotal = remainingPrincipal + remainingInterest

          if (remainingTotal <= 0.01) continue  // already fully paid

          let instPaid = 0
          const firstTxId: string[] = []
          /** This instalment's legs of this payment, named on it at the end. */
          const instLegIds: string[] = []

          // Which leg this payment is. Satisfying principal first put an
          // interest-only line on principal and pushed the tail of the
          // principal line onto interest — the two crossed over and, because
          // they were equal, the totals hid it.
          const legSplit = allocatePayment(remaining, remainingPrincipal, remainingInterest)

          // 1. Principal → system category credit_principal
          if (legSplit.principal > 0) {
            const paidPrincipal = legSplit.principal
            const principalMoney = legs.book(paidPrincipal)
            remaining -= paidPrincipal
            instPaid  += paidPrincipal

            const { data: txP, error: txPErr } = await supabase.from('transactions').insert({
              ...legBatch,
              company_id: companyId || null,
              bank_id: bankId || null,
              partner_id: finalPartnerId || null,
              transaction_date: txDate,
              statement_number: statement || null,
              credit_payment_id: anchorId,
              type: 'credit_payment',
              tx_subtype: 'expense',
              ...principalMoney,
              pl_impact: true,
              ...creditHeads!.principal,
              cf_type: 'recurring',
              cf_frequency: 'monthly',
              note: creditNote('principal', creditName, inst.installment_no, paidPrincipal, note, legs.currency),
              status: 'posted',
            }).select('id').single()
            if (txPErr) throw txPErr
            // A leg that came back with no id could not be linked: a stop,
            // never a leg left out of its payment.
            if (!txP?.id) throw new Error(`${creditName}: red glavnice nije mogao da se upiše (baza nije vratila red).`)
            if (postedRowId === null) fresh.rows += 1
            firstTxId.push(txP.id)
            instLegIds.push(txP.id)
            if (!anchorId) {
              // Annotated: this id becomes `anchorId`, which the leg payloads
              // read, and inferred the two would be defined by each other.
              const legId: string = txP.id
              await anchorPayment(legId, 'glavnice', paidPrincipal)
              anchorId = legId
            }
          }

          // 2. Interest → system category credit_interest
          if (legSplit.interest > 0) {
            const paidInterest = legSplit.interest
            const interestMoney = legs.book(paidInterest)
            remaining -= paidInterest
            instPaid  += paidInterest

            const { data: txI, error: txIErr } = await supabase.from('transactions').insert({
              ...legBatch,
              company_id: companyId || null,
              bank_id: bankId || null,
              partner_id: finalPartnerId || null,
              transaction_date: txDate,
              statement_number: statement || null,
              credit_payment_id: anchorId,
              type: 'credit_payment',
              tx_subtype: 'expense',
              ...interestMoney,
              pl_impact: true,
              ...creditHeads!.interest,
              cf_type: 'recurring',
              cf_frequency: 'monthly',
              note: creditNote('interest', creditName, inst.installment_no, paidInterest, note, legs.currency),
              status: 'posted',
            }).select('id').single()
            if (txIErr) throw txIErr
            if (!txI?.id) throw new Error(`${creditName}: red kamate nije mogao da se upiše (baza nije vratila red).`)
            if (postedRowId === null) fresh.rows += 1
            instLegIds.push(txI.id)
            // An interest-only payment starts with this leg.
            if (!anchorId) {
              const legId: string = txI.id
              await anchorPayment(legId, 'kamate', paidInterest)
              anchorId = legId
            }
          }

          settledHere += instPaid

          // Update installment
          const totalPaid = alreadyPaid + instPaid
          const instStatus = totalPaid >= inst.total_amount - 0.01 ? 'paid' : 'outstanding'

          const { data: instRows, error: instErr } = await supabase.from('credit_installments').update({
            status: instStatus,
            paid_date: instStatus === 'paid' ? txDate : null,
            transaction_id: firstTxId[0] || null,
            paid_amount: Math.round(totalPaid * 100) / 100,
            updated_at: new Date().toISOString(),
          }).eq('id', instId).select('id')
          if (instErr) throw instErr
          if (!instRows || instRows.length === 0)
            throw new Error(`Rata ${inst.installment_no} nije mogla da primi iznos ovog plaćanja — stavke plaćanja za nju su već proknjižene, pa kredit treba ručno proveriti.`)
          fresh.marked.push(inst.installment_no)

          // Last: the instalment, named on exactly its own legs of this
          // payment. Every leg must answer, or it is a failure. Not "označena
          // kao plaćena": an instalment this payment only part pays took its
          // amount and stays outstanding.
          if (instLegIds.length > 0) {
            const { data: linkedRows, error: linkErr } = await supabase.from('transactions')
              .update({ credit_installment_id: instId }).in('id', instLegIds).select('id')
            if (linkErr || (linkedRows?.length ?? 0) !== instLegIds.length) {
              throw new Error(`Rata ${inst.installment_no} je primila iznos ovog plaćanja, ali njene stavke plaćanja nisu mogle da se povežu sa njom `
                + `(${linkErr ? String(linkErr.message).replace(/\.+$/, '') : `odgovorilo redova: ${linkedRows?.length ?? 0} od ${instLegIds.length}`}) — `
                + 'stavke plaćanja za nju su već proknjižene, pa kredit treba ručno proveriti.')
            }
          }

          // Everything stands; the split was the old one on an instalment
          // that already held money, so the owner is told to look. Not a stop.
          if (splitAsBefore(due, inst.paid_amount, instPaid)) {
            creditNotes.push(splitAsBeforeNote(creditName, inst.installment_no))
          }
        }

        // ── A green tick that was not earned ──────────────────────────
        //
        // Validation refuses a credit payment that selects no instalment. It
        // cannot refuse this one: the instalments ARE selected, and only
        // reading them says that every one of them was already settled —
        // `useCreditPayment` reads the outstanding list when the credit is
        // picked and never refreshes it, so one settled in another tab since
        // then is still tickable (Mintflow 3cba289).
        //
        // NOTHING WAS WRITTEN ON THIS PATH — no leg, no instalment — so it is
        // reported and the success screen is not shown. Glavna knjiga is not
        // named: this dialog writes no bank line of its own here, so there is
        // no row there to correct.
        //
        // AND THE CLOSE IS SKIPPED WITH IT, so the sentence is true of every
        // write this branch makes and not only of most of them.
        //
        // POSTED AGAIN AND NOTHING SETTLED IS NOT THIS: the old payment is
        // gone and no new one stands, so "nothing changed" would be false. It
        // is a failure, said as one (Mintflow delivery 2, Task 8).
        if (recrediting && settledHere <= 0) throw new Error(SETTLED_NOTHING)
        recreditPending = false
        if (settledHere <= 0) {
          paidNothing =
            `${creditName}: ništa nije sačuvano i na kreditu se ništa nije promenilo — svaka rata `
            + 'koju ovo plaćanje navodi već je bila plaćena, ili je iznos premali da bi se stavio na '
            + 'neku od njih. Nijedna rata nije označena kao plaćena i nije upisan nijedan red troška. '
            + 'Otvorite kredit na stranici Krediti da vidite šta je još neplaćeno.'
        } else {

        // ── Close the credit if nothing of it is still owed ────────────
        //
        // Through the one rule. This file used to carry its own copy — "no
        // outstanding instalment, so close it" — which is right for an annuity,
        // whose schedule is the bank's and ends, and wrong for a revolving
        // facility: it may be drawn again tomorrow, and closing it stops its
        // interest schedule with nobody deciding to. `closeCreditIfSettled`
        // knows the difference (Mintflow 3cba289; carry-forward C1).
        //
        // A failure is SAID, not thrown: the legs and the instalments are
        // already written, and a throw would print "Transakcija nije
        // proknjižena" over a payment that was. It goes into `creditNotes`,
        // which hold the dialog open with the button dead, as the statement
        // dialog does with the same failure.
        const { error: closeErr } = await closeCreditIfSettled(selectedCreditId)
        if (closeErr) {
          creditNotes.push(
            `${creditName}: plaćanje je proknjiženo, ali kredit nije mogao da se zatvori: ${closeErr.message}`)
        }
        }
        }
      } else {
        // ── Invoice payment or Direct transaction ─────────────────────────────
        let txId: string
        if (plan.kind === 'move') {
          // Out of `passthrough` and into `transactions`. Same order and the
          // same reason as the move the other way; here it is the pair that
          // is released.
          const moved = await moveRow(supabase, sourceRowOf('passthrough', transaction), 'transactions', payload)
          if (!moved.ok) {
            // Invoices whose links the undo could not write back; a refresh
            // that fails is said with the rest.
            const staleErr = await refreshInvoiceStatuses(moved.releasedInvoiceIds)
            throw new Error(staleErr ? `${moved.message} ${releasedButStale(staleErr)}` : moved.message)
          }
          txId = moved.newId
          savedRow = { table: 'transactions', id: txId }
          const refreshErr = await refreshInvoiceStatuses(moved.releasedInvoiceIds)
          if (refreshErr) creditNotes.push(releasedButStale(refreshErr))
        } else if (plan.kind === 'fromCredit') {
          // ── A linked credit payment made another type ─────────────────
          //
          // The order is fixed: the new row, with every field the form holds
          // and the statement's batch and statement line but no fingerprint;
          // then the payment removed, handing the fingerprint to it; then, if
          // that is refused, the new row taken back (`takeOver`).
          const { data: made, error: insErr } = await supabase.from('transactions')
            .insert({ ...payload, ...statementBatch }).select('id').single()
          if (insErr) throw insErr
          if (!made?.id) throw new Error('Transakcija nije vratila ID — možda nije sačuvana.')
          txId = made.id
          await takeOver('transactions', made.id)
          savedRow = { table: 'transactions', id: made.id }
        } else if (plan.kind === 'update') {
          // ── The drawdown, before the row ─────────────────────────────────
          //
          // ON A POSTED ROW THE MOVEMENT IS WRITTEN FIRST, as the principal
          // repayment's is: it is the write that can still be refused, and a
          // refusal after the row was saved would leave the row reading one
          // thing and the line another. A movement is never updated (UPDATE is
          // granted to nobody): a changed amount, date or line is the old one
          // removed and the new one recorded, each exactly as its own path does
          // it -- the removal repriced as a deleted row's movement is
          // (`repriceAndSay`), the recording through `recordCreditMovement`.
          //
          // The row's save after it can still fail. The save reads what the row
          // carries again on the next press, finds the movement as the form
          // asks for it, and saves only the row; `drawdownFact` says so.
          if (drawdownPlan.kind === 'remove' || drawdownPlan.kind === 'replace') {
            const taken = drawdownPlan.carried
            const oldName = carriedLine?.name || 'Linija'
            const oldCcy = carriedLine?.currency || 'RSD'
            const { data: gone, error: delErr } = await supabase.from('credit_movements')
              .delete().eq('id', taken.id).eq('transaction_id', rowId).select('id')
            if (delErr || !gone || gone.length === 0) {
              throw new Error(drawdownNotRemoved(oldName, taken, oldCcy, delErr?.message || 'nije pronađeno'))
            }
            drawdownNotes.push(...await repriceAndSay(supabase,
              [{ creditId: taken.credit_id, fromMonth: taken.moved_on.slice(0, 7) }],
              drawdownPlan.kind === 'remove' ? 'drawdownRemoved' : 'drawdown'))
            if (drawdownPlan.kind === 'remove') {
              scheduleWrote.push(removedNote(oldName, taken, oldCcy))
              drawdownFact = savedBeforeTheRow(oldName, 'removed', taken, oldCcy)
            }
          }
          if (drawdownPlan.kind === 'record' || drawdownPlan.kind === 'replace') {
            const w = drawdownPlan.wanted
            const name = drawLine?.name || 'Linija'
            const done = await recordCreditMovement(supabase, {
              credit_id: w.credit_id, moved_on: w.moved_on, kind: 'draw', amount: w.amount, transaction_id: rowId,
            })
            if (!done.ok && !done.recorded) {
              if (drawdownPlan.kind === 'replace') {
                // The old one is gone and the new one is not on file: the row
                // carries none, so the next press records it.
                throw new Said([notRecordedAfterRemoval(carriedLine?.name || 'Linija', drawdownPlan.carried,
                  carriedLine?.currency || 'RSD', name, done.message), ...drawdownNotes].join(' '), false)
              }
              throw new Error(`${name}: ${done.message}`)
            }
            // RECORDED, with only the schedule rewrite failed: the money moved
            // and the movement says so, so the row is saved too -- as the
            // principal repayment's posted row is (Ruling R11) -- and the
            // sentence holds the dialog with its button off.
            if (!done.ok) drawdownNotes.push(`${name}: ${done.message}`)
            else {
              sayWhatTheScheduleDid(drawdownNotes, name, done)
              sayWhatTheScheduleWrote(scheduleWrote, name, done)
            }
            drawdownFact = savedBeforeTheRow(name, drawdownPlan.kind === 'replace' ? 'changed' : 'recorded', w, drawLine?.currency)
          }

          // ── A payment that is no longer an invoice payment ──────────────
          //
          // It closes nothing any more, so the invoices it closed are
          // released: the Review step named them before this was pressed
          // (`typeChangeReleaseNotice`).
          //
          // BEFORE THE ROW, because the release is the write that can be
          // taken back. A link a trigger refuses to let go of (a proforma
          // that still carries its payment, say) stops the save with nothing
          // written; the other order saved a direct P&L row that still
          // closed its invoices, the same money counted twice, with no save
          // that could ever finish it. A row the database then refuses gets
          // its links written back. The row keeps its id and fingerprint, so
          // nothing but the links is released.
          let releasedLinks: Released | null = null
          if (releasesAllLinks) {
            const rel = await releaseSource(supabase, sourceRowOf('transactions', transaction),
              { releaseLinks: true, clearHash: false })
            if (!rel.ok) {
              const back = await restoreSource(supabase, sourceRowOf('transactions', transaction), rel.released)
              // A drawdown changed above is not "nothing": `drawdownFact`,
              // added by the catch, says it was.
              throw new Error(back.ok
                ? `${rel.message}${drawdownFact ? '' : ' Ništa nije promenjeno.'}`
                : `${rel.message} Nije sve moglo da se vrati: ${back.message}.`)
            }
            releasedLinks = rel.released
          }

          // `.select()` is what turns a zero-row update back into an error.
          // Without it this call answers 200 whether or not it changed a thing.
          const { data: updated, error: updErr } = await supabase
            .from('transactions').update(payload).eq('id', rowId).select('id')
          if (updErr || !updated || updated.length === 0) {
            const why = updErr
              ? updErr.message
              : `Transakcija ${rowId} nije izmenjena — ništa nije sačuvano.`
            if (releasedLinks && releasedLinks.links.length > 0) {
              const back = await restoreSource(supabase, sourceRowOf('transactions', transaction), releasedLinks)
              if (!back.ok) {
                // The links are gone and the row is as it was: the invoices'
                // stored status has to follow what is now true.
                const staleErr = await refreshInvoiceStatuses(releasedLinks.links.map(l => String(l.invoice_id)))
                throw new Error(`${why} Nije sve moglo da se vrati: ${back.message}.`
                  + (staleErr ? ` ${releasedButStale(staleErr)}` : ''))
              }
              throw new Error(`${why} Fakture koje je ova transakcija zatvarala ponovo su vezane za nju — ništa nije promenjeno.`)
            }
            throw new Error(why)
          }
          txId = rowId as string
          savedRow = drawdownPlan.kind === 'none' || drawdownPlan.kind === 'keep'
            ? { table: 'transactions', id: txId }
            : { table: 'transactions', id: txId, movedLine: true }
          // The row is saved: the drawdown and the row agree again.
          drawdownFact = ''
          creditNotes.push(...drawdownNotes)
          drawdownNotes.length = 0

          if (releasedLinks && releasedLinks.links.length > 0) {
            const refreshErr = await refreshInvoiceStatuses(
              Array.from(new Set(releasedLinks.links.map(l => String(l.invoice_id)))))
            if (refreshErr) creditNotes.push(releasedButStale(refreshErr))
          }
        } else {
          const { data: newTx, error: insErr } = await supabase.from('transactions').insert(payload).select('id').single()
          if (insErr) throw insErr
          txId = newTx.id

          // ── A drawdown typed in fresh: the row first, the movement beside it
          //
          // The movement points at the row, so the row has to exist first --
          // and a movement that belongs to no row is one no delete can remove.
          // Not recorded, the row is taken back the way the owner would delete
          // it (`delete_transaction_cascade`, which also removes a movement
          // that may have landed while its answer did not), exactly as a
          // principal repayment typed in fresh takes back its leg.
          if (drawdownPlan.kind === 'record') {
            const w = drawdownPlan.wanted
            const name = drawLine?.name || 'Linija'
            const done = await recordCreditMovement(supabase, {
              credit_id: w.credit_id, moved_on: w.moved_on, kind: 'draw', amount: w.amount, transaction_id: txId,
            })
            if (!done.ok && !done.recorded) {
              const back = await deleteTransactionSafely(supabase, { transactionId: txId })
              if (back.ok) throw new Error(`${name}: ${done.message}`)
              // The row stands and could not be taken back: said as written,
              // with the button off -- a second press is a second row.
              throw new Said(`${name}: ${bare(done.message)}. `
                + `Red prihoda od ${fmtMoney(parseFloat(amount) || 0, currency)} JE upisan, a nije mogao da se povuče: `
                + `${bare(back.message)}. Obrišite ga u Glavnoj knjizi.`, true)
            }
            // The row and the movement belong together and both stand: what
            // fails from here is said as SAVED, with the button off. "Nije
            // proknjižena" over a live button invited a second press, which
            // is a second row and, past the duplicate question, a second
            // drawdown (Mintflow a624fd7, I3).
            savedRow = { table: 'transactions', id: txId }
            // RECORDED, with only the schedule rewrite failed: said as the
            // principal repayment typed in fresh says it, a note that holds
            // the dialog open with its button off.
            if (!done.ok) creditNotes.push(`${name}: ${done.message}`)
            else {
              sayWhatTheScheduleDid(creditNotes, name, done)
              sayWhatTheScheduleWrote(scheduleWrote, name, done)
            }
          }
        }
        // ── The split, after the row itself ───────────────────────────
        //
        // After, because a split names the payment it belongs to and there is
        // no id to name until the insert comes back. An invoice payment never
        // carries one: it closes a bill classified when it was raised.
        //
        // A refund's split is saved against the signed row — all three
        // figures negative, since the last line is the remainder of each —
        // and every line carries its minus and is one-time: typed as
        // magnitudes, stored as the row is (refundSplitLines).
        {
          const outcome = await saveSplits(
            supabase, 'transaction', txId,
            bookAsRefund
              ? { amount: writtenAmount, currency, ...writtenBook }
              : { amount: parseFloat(amount) || 0, currency, ...booked },
            txType !== 'direct' ? []
              : refundSplitLines(splitLines, bookAsRefund ? -1 : 1))
          if (!outcome.ok) {
            setSaving(false)
            // What the movement step said is not lost under the split's
            // sentence. A new drawdown stands with its movement, so the dialog
            // is held: a second press is a second row and a second drawdown.
            setPostError([outcome.message, ...creditNotes].join(' '))
            if (creditNotes.length > 0 || (plan.kind === 'insert' && drawdownPlan.kind === 'record')) setHeldOpen(true)
            reportSaved()
            return
          }
        }

        // A credit payment made an invoice payment is a NEW row: it closed
        // nothing before, whatever its stavka izvoda did (the removal took
        // those), so it has no link to release. The order of its writes may
        // still be weighed against the old links: every one of them is new.
        const linksBefore = plan.kind === 'fromCredit' ? [] : originalLinkIds
        if (txType === 'invoice_payment' && txId) {
          // What changed, not what is on screen. A link that was here and is
          // not any more has a row to delete AND an invoice to put back to
          // unpaid — the half of the edit with nothing left on screen to
          // stand for it. See services/linkPlan.ts.
          const plan = planLinkChanges(
            linksBefore,
            // By what it settles, in the bill's own currency: an allocation
            // worth less than a cent is still an allocation, and dropping it
            // for reading as zero in the book would release the invoice.
            linkedInvoices.map(l => ({ invoiceId: l.invoice_id, allocated: l.allocated_own })))

          if (plan.toRemove.length > 0) {
            // `.select()` because a delete that matched nothing is a 200 with
            // an empty body, and silence here would leave an invoice closed by
            // a payment that no longer claims it.
            const { data: removed, error: delErr } = await supabase
              .from('invoice_transaction_links')
              .delete()
              .eq('transaction_id', txId)
              .in('invoice_id', plan.toRemove)
              .select('invoice_id')
            if (delErr) throw delErr
            if (!removed || removed.length < plan.toRemove.length) {
              throw new Error(
                `Očekivano je da se od ovog plaćanja odvoji faktura: ${plan.toRemove.length}, a odvojeno je: ${removed?.length ?? 0}. Ništa drugo nije promenjeno.`)
            }
          }

          // A proforma proposed from this payment is written now, with it.
          let links = linkedInvoices
          let madeProformaId: string | null = null
          if (pendingProforma && links.some(l => l.invoice_id === 'pending-proforma')) {
            const { data: made, error: madeErr } = await supabase.from('invoices').insert(pendingProforma).select('id').single()
            if (madeErr || !made?.id) throw new Error(`Predračun nije napravljen: ${madeErr?.message || 'baza nije vratila red'}`)
            links = links.map(l => l.invoice_id === 'pending-proforma' ? { ...l, invoice_id: made.id } : l)
            madeProformaId = made.id
          }
          // Indexed invoices newly linked: settled at the payment date's rate.
          // The link is what that settles, the figure typed is what was paid
          // toward it. Validation saw every one of them has its rate.
          const indexedParts: Record<string, IndexedPart> = {}
          for (const l of links) {
            if (!settlesAsIndexed(l as any) || originalLinkIds.includes(l.invoice_id) || !(l.allocated_own > 0)) continue
            const s = indexedSettlementOf(l)
            if (!s.part) throw new Error(s.why || `Kurs ${l.index_currency} za fakturu ${l.invoice_number} još nije pročitan. Ništa od nje nije povezano.`)
            indexedParts[l.invoice_id] = s.part
          }
          const linkFigure = (l: LinkedInvoice) => indexedParts[l.invoice_id]?.settlement.allocatedOwn ?? l.allocated_own
          // Lowered allocations first: the database refuses any one write that
          // takes this payment's links above what it paid (services/linkPlan.ts).
          for (const link of shrinkingFirst(links.filter(l => l.allocated_own > 0), originalLinks)) {
            // THE FIGURE THAT WAS TYPED IS THE FIGURE THAT IS STORED. It goes
            // into `allocated_amount`, which is the column the settled/partial
            // rule reads, and the dinars and euros are derived from it at the
            // invoice's stored rates. An indexed invoice's link is what the
            // typed figure settles of it (`linkFigure`).
            const { error: linkErr } = await supabase.from('invoice_transaction_links').upsert({
              invoice_id: link.invoice_id, transaction_id: txId,
              ...linkAmountsFromOwn(linkFigure(link), link),
            }, { onConflict: 'invoice_id,transaction_id' })
            if (linkErr) throw linkErr
          }

          // Their differences, at once, per invoice: a loss carried by this
          // payment in cash, or a gain linked to the bill for the rest. Before
          // the status refresh, which has to see a linked one.
          const indexedLinked: Record<string, number> = {}
          for (const l of links) {
            const part = indexedParts[l.invoice_id]
            if (!part) continue
            try {
              indexedLinked[l.invoice_id] = await postIndexedPart(supabase, {
                paymentId: txId, companyId: companyId || null, bankId: bankId || null, partnerId: finalPartnerId || null,
                date: txDate, statementNumber: statement || null, script: fxScript,
              }, { ...l, id: l.invoice_id } as any, part)
            } catch (err: any) {
              throw new Error(`Plaćanje je proknjiženo i povezano sa fakturom ${l.invoice_number}, ali njena kursna razlika nije: ${err?.message || err}`)
            }
          }

          // Every invoice on either side of the change — the ones gaining the
          // payment and the ones that just lost it. The view recomputes from
          // the links, so this is read after they are all written.
          const refreshErr = await refreshInvoiceStatuses(plan.toRefresh)
          if (refreshErr) throw new Error(refreshErr)
          // ── The currency difference ────────────────────────────────────
          //
          // Written after the links, because a gain has to be linked to the
          // invoice for it to close, and because the status refresh below has
          // to see both. A loss is not linked: the invoice is already settled
          // by the payment, and the surplus is part of the same bank line.
          if (bookDifference && fxInvoice && isBookable(fxDifference) && fxScript && fxAmountOwn > 0) {
            // The LINKED side (the invoice short: a gain on a supplier's bill,
            // a loss on a revenue billing) is the rest of the invoice, so it
            // is booked as a part of the invoice at the invoice's stored
            // rates; the surplus side is a part of this bank line, at the
            // payment's. Either way its RSD figure is the difference itself
            // (to the rounding of the part).
            const isGain = fxDifference.linksToInvoice
            const fxParent = isGain ? fxInvoice : { ...paymentRow, ...booked }
            const fxBook = partBookAmounts(fxAmountOwn, { ...fxParent, currency: fxCurrency })
            const fxRates = isGain
              ? { exchange_rate: fxInvoice.exchange_rate, eur_rate: fxInvoice.eur_rate }
              : { exchange_rate: booked.exchange_rate, eur_rate: booked.eur_rate }
            const { data: fxTx, error: fxErr } = await supabase.from('transactions').insert({
              company_id: companyId || null,
              bank_id: bankId || null,
              partner_id: finalPartnerId || null,
              transaction_date: txDate,
              statement_number: statement || null,
              type: 'direct',
              // The economics, from currencyDifference: on a revenue billing
              // a short receipt is a loss.
              tx_subtype: fxDifference.direction === 'revenue' ? 'revenue' : 'expense',
              currency: fxCurrency,
              amount: fxAmountOwn,
              ...fxRates,
              amount_rsd: fxBook.amount_rsd,
              amount_eur: fxBook.amount_eur,
              pl_impact: true,
              pl_category: fxScript.pl_category || null,
              pl_subcategory: fxScript.pl_subcategory || null,
              department: fxScript.department || null,
              // On the bill's project: the difference is part of what that
              // bill cost or earned.
              project_id: fxInvoice.project_id ?? null,
              // A gain is not cash. Nothing arrived in the bank: the entry
              // exists to extinguish the rest of an invoice the exchange rate
              // made unpayable. `accrual` is the marker for that, so Cash Flow
              // has something to exclude it by.
              //
              // A loss IS cash — it is part of the bank line this payment came
              // from, split off it — so it keeps whatever the template says.
              cf_type: isGain ? 'accrual' : (fxScript.cf_type || null),
              status: 'posted',
              note: entryNote(fxInvoice.invoice_number, fxDifference),
            }).select('id').single()
            if (fxErr) throw fxErr

            if (fxDifference.linksToInvoice && fxTx?.id) {
              // Without this the invoice stays short by exactly the gain and
              // reads partial for ever — the whole reason a gain is booked at
              // all rather than written off.
              const { error: fxLinkErr } = await supabase.from('invoice_transaction_links').insert({
                invoice_id: fxInvoice.invoice_id,
                transaction_id: fxTx.id,
                // The exact remainder, so the bill closes rather than
                // ending a para short of closing.
                ...linkAmountsFromOwn(Math.max(0, fxShortfallOwn), fxInvoice),
              })
              if (fxLinkErr) throw fxLinkErr
            }
          }

          // ── Did it do what it said it would? ──────────────────────────
          //
          // Every write above succeeded; that is not the same as the result
          // being right. The figures this dialog reasoned from were read when
          // it opened, and one stale remainder was enough to leave an invoice
          // short AND book a currency difference in the wrong direction, with
          // nothing refused and a green tick at the end.
          //
          // So the claim is read back in the database's own terms. It cannot
          // undo anything by this point, and it does not pretend to — it says
          // what happened while the person is still here.
          // The advance invoice this payment pays: covered by the proforma
          // just made and paid, in one transaction.
          if (paysAdvance && madeProformaId) {
            const { error: covErr } = await supabase.rpc('replace_advance_links', {
              p_invoice: paysAdvance.id, p_coverage: [{ proforma_id: madeProformaId, amount: paysAdvance.amount }], p_usage: null,
            })
            if (covErr) throw new Error(`Plaćanje je proknjiženo, ali avansni račun ${paysAdvance.invoice_number || ''} nije vezan: ${covErr.message}`)
          }
          const expectations: Expectation[] = links
            .filter(l => l.allocated_own > 0)
            .map(l => ({
              invoiceId: l.invoice_id,
              invoiceNumber: l.invoice_number,
              amount: l.amount || 0,
              // Settled, but not money: the check counts it apart, so the
              // money figure below leaves it out.
              advanceDeducted: l.advance_deducted || 0,
              // All in the bill's own currency, which is the unit the check
              // reads back in. What this payment allocates, what everything
              // else had already settled — `outstanding_own` is net of that —
              // and a currency gain if one is being linked to the same bill.
              allocated: linkFigure(l) + (indexedLinked[l.invoice_id] || 0)
                + Math.max(0, (l.amount || 0) - (l.advance_deducted || 0) - (l.outstanding_own || 0))
                + (bookDifference && fxInvoice?.invoice_id === l.invoice_id
                   && fxDifference.linksToInvoice ? Math.max(0, fxShortfallOwn) : 0),
            }))

          if (expectations.length > 0) {
            const { data: after } = await supabase.from('v_invoice_status')
              .select('id, calculated_status')
              .in('id', expectations.map(e => e.invoiceId))
            const actual: Record<string, Settlement | undefined> = {}
            for (const r of after || []) actual[r.id] = r.calculated_status as Settlement
            setSettlementWarning(describeMismatches(mismatches(expectations, actual)))
          }

          setLinkSummary(describeChanges(plan))
        }
      }
      // A re-post finished: it reports its stavka izvoda (set at the removal)
      // or its new anchor, and what the removal's reprice said comes first.
      if (plan.kind === 'recredit') {
        if (!plan.keepBankLine && fresh.anchorId) {
          savedRow = { table: 'transactions', id: fresh.anchorId, creditPayment: true }
        }
        creditNotes.unshift(...removalNotes)
      }

      // ── Saved, and something still has to be said ────────────────────
      //
      // A credit payment that settled nothing, a movement that left a stale
      // schedule standing, a month kept at its old price: each is something
      // the owner has to act on. The success screen replaces this dialog and
      // closes it a second and a half later, which is no place for any of
      // them (Mintflow 3cba289, 9220c79, 02794ee).
      if (paidNothing) {
        setPostError(paidNothing)
      } else if (pairNote) {
        // Saved, so the button goes off as below; the sentence already says
        // the entry was saved, and what is left to do about its pair.
        setPostError([pairNote, ...scheduleWrote].join(' '))
        setHeldOpen(true)
      } else if (creditNotes.length > 0) {
        // AND THE BUTTON GOES OFF. Every other path that leaves this dialog
        // open is reporting a failure; this one is reporting success, so the
        // control that would repeat the work must not stay live — a second
        // press would weigh a repayment that is already recorded against the
        // balance it just lowered.
        //
        // What the rewrite WROTE rides along here rather than being dropped:
        // the success screen it normally travels on is not shown on this path,
        // and the rows are in Budžet i prognoza either way.
        setPostError(`${transaction ? 'Transakcija je izmenjena.' : 'Transakcija je proknjižena.'} ${[...creditNotes, ...scheduleWrote].join(' ')}`)
        setHeldOpen(true)
      } else {
        if (plan.kind === 'move') setMovedTo(plan.to)
        setWroteNote(scheduleWrote.join(' '))
        setSuccess(true)
        // Long enough to read a warning, and no auto-close at all when there is
        // one: a dialog that shuts itself is a dialog that was not read.
        if (!settlementWarning) setTimeout(() => { setSuccess(false); onClose() }, 1500)
      }
    } catch (err: any) {
      if (!(err instanceof Said)) console.error(err)
      // A re-post without a stavka izvoda whose first leg stands: that leg is
      // the new payment, and it is what is reported.
      if (plan.kind === 'recredit' && !plan.keepBankLine && fresh.anchorId) {
        savedRow = { table: 'transactions', id: fresh.anchorId, creditPayment: true }
      }
      if (err instanceof Said) {
        // Already the whole answer, in its own words.
        setPostError(err.message)
        if (err.hold) setHeldOpen(true)
      } else if (recreditPending) {
        // The old payment is removed and the new one did not post, or posted
        // only in part: said as exactly that, with what the removal's reprice
        // said. "Proknjižite je ponovo" only where nothing of the new one
        // stands.
        const why = err?.message || String(err)
        const say = (sentence: string) => setPostError([sentence, ...removalNotes].join(' '))
        const lineId = plan.kind === 'recredit' && plan.keepBankLine
          ? (plan.nothingToRemove ? rowId : linkedPayment?.paymentId ?? null) : null
        if (lineId && postLeft) {
          // Its undo could not take all of it back: what stands is in Glavna
          // knjiga, and posting again would pay it twice.
          say(partlyUndone(why))
          setHeldOpen(true)
        } else if (lineId) {
          // ON A STAVKA IZVODA it is no dead end (ruling T8a): the line is
          // read again, so the next press acts on what the database holds --
          // an empty line, posted on with nothing to remove. A line that is
          // not empty (an unlinked credit row beside it, T8c) cannot be
          // posted here, and a read that fails leaves nothing known to act
          // on: the dialog holds.
          const again = await readRowForEdit(supabase, 'transactions', lineId)
          const read = again.ok ? again.creditPayment : undefined
          if (read && read.ok && !read.linked && read.empty) {
            say(notReposted(why))
            setPaymentRead(read)
          } else if (read && read.ok) {
            say(notRepostedHere(why))
            setPaymentRead(read)
            setHeldOpen(true)
          } else {
            say(notReposted(why))
            setHeldOpen(true)
          }
        } else if (fresh.rows > 0 || fresh.marked.length > 0) {
          // Without a stavka izvoda, and part of the new payment written:
          // there is no undo on this path, so what stands is named.
          const n = fresh.rows
          const stands = [
            n > 0 ? (n === 1 ? 'jedan red glavnice ili kamate' : `redovi glavnice i kamate (${n})`) : null,
            fresh.marked.length > 0
              ? `njen iznos na ${fresh.marked.length === 1 ? 'rati' : 'ratama'} #${fresh.marked.join(', #')}` : null,
          ].filter(Boolean).join(' i ')
          say(partlyPosted(why, stands))
          // With no anchor standing there is no new payment to report, but the
          // old one is gone all the same: the list is told so (ruling T8b).
          if (!fresh.anchorId && linkedPayment) savedRow = { table: 'transactions', id: linkedPayment.paymentId, removed: true }
          setHeldOpen(true)
        } else {
          // Nothing of the new one stands -- its anchor, if written, was taken
          // back -- and the old payment's rows are gone: the list behind is
          // told the row is gone (ruling T8b).
          say(notReposted(why))
          if (linkedPayment) savedRow = { table: 'transactions', id: linkedPayment.paymentId, removed: true }
          setHeldOpen(true)
        }
      } else if (savedRow) {
        // THE ROW ITSELF WAS WRITTEN — moved, converted, updated — and
        // something after it was not (a link, a status refresh, a currency
        // difference). "Nije proknjižena" would be false, and would invite the
        // row being entered again by hand: the same money twice. So it is
        // said as saved, and the button goes off: pressed again it would act
        // on a source that may already be soft-deleted, or post a credit
        // payment a second time (Mintflow 4cc380e). `onSaved` reports it below.
        // What the removal's reprice said is still true, and nowhere else.
        const head = `Stavka je sačuvana, ali čuvanje nije završeno: ${err?.message || err}`
        const more = [...removalNotes, ...drawdownNotes]
        setPostError(more.length > 0 ? [`${bare(head)}.`, ...more].join(' ') : head)
        setHeldOpen(true)
      } else {
        // A drawdown changed before the row could be saved is said with it.
        setPostError([`Transakcija nije proknjižena: ${err?.message || err}`, drawdownFact, ...drawdownNotes]
          .filter(Boolean).join(' '))
      }
    }
    setSaving(false)
    reportSaved()
  }

  if (success) return (
    <div style={s.overlay}>
      <div style={{ ...s.dialog, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '1rem', minHeight: '220px' }}>
        <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: DIALOG.accentFill, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ stroke: DIALOG.accent }} strokeWidth="2"><path d="M5 13l4 4L19 7" /></svg>
        </div>
        <div style={{ fontFamily: 'Georgia,serif', fontSize: '20px', color: DIALOG.text }}>{converted ? 'Transakcija je pretvorena u otplatu kredita.' : movedTo ? 'Transakcija je premeštena.' : transaction ? 'Transakcija je izmenjena.' : 'Transakcija je proknjižena.'}</div>
        {settlementWarning && (
          <div style={{
            fontSize: '12px', lineHeight: 1.5, color: DIALOG.amber, background: DIALOG.amberFill,
            border: '0.5px solid ' + DIALOG.amber, borderRadius: '8px', padding: '10px 14px',
            maxWidth: '520px', textAlign: 'left' as const,
          }}>
            ⚠ {settlementWarning}
          </div>
        )}
        {wroteNote && (
          <div style={{
            fontSize: '12px', lineHeight: 1.5, color: DIALOG.blue, background: DIALOG.blueFill,
            border: '0.5px solid ' + DIALOG.blue, borderRadius: '8px', padding: '10px 14px',
            maxWidth: '520px', textAlign: 'left' as const,
          }}>
            {wroteNote}
          </div>
        )}
        <div style={{ fontSize: '13px', color: DIALOG.dim }}>{
          movedTo === 'passthrough' ? 'Premešteno u prolazne stavke. Originalna transakcija je uklonjena.'
            : movedTo === 'transactions' ? 'Premešteno iz prolaznih stavki. Originalna stavka je uklonjena.'
              // The pass-through dialog's own line: a pass-through touches no P&L.
              : txType === 'passthrough' ? (ptSavedStatus === 'balanced' ? 'Uparena i usklađena ✓'
                : ptSavedStatus === 'paired' ? 'Uparena — iznosi se razlikuju, proverite stanje.'
                  : 'Neuparena — čeka odgovarajuću stavku.')
              : txType === 'invoice_payment' ? (linkSummary || `Ažurirano faktura: ${linkedInvoices.length}.`)
                : 'Proknjiženo u P&L i novčani tok.'
        }</div>
      </div>
    </div>
  )

  // ── Project panel (reusable JSX) ──────
  // One picker; null is company overhead. Hidden while the payment is split,
  // because then each line carries its own project and this one is null.
  const projectPanel = (
    <div style={s.section}>
      <div style={s.sectionTitle}>Projekat</div>
      {splitActive ? (
        <div style={{ fontSize: '11.5px', color: DIALOG.dim, lineHeight: 1.5 }}>
          Plaćanje je podeljeno — svaka stavka iznad nosi svoj projekat.
          Uklonite podelu da biste celo plaćanje stavili na jedan projekat.
        </div>
      ) : (
        <ProjectSelect value={projectId} onChange={setProjectId} companyId={companyId || null}
          style={pickerChrome} />
      )}
    </div>
  )

  // ── Cash Flow Classification panel ──────────────────
  const cfPanel = (
    <div style={s.section}>
      <div style={s.sectionTitle}>Klasifikacija novčanog toka</div>
      {/* A refund is one-time, always (D2): no choice is offered, and the
          save writes REFUND_CASH_FLOW whatever is held below. */}
      {bookAsRefund ? (
        <div style={{ fontSize: '12px', color: DIALOG.dim, background: DIALOG.raised, borderRadius: '8px', padding: '10px 12px', lineHeight: 1.55 }}>
          {REFUND_ONE_TIME_NOTE}
        </div>
      ) : (<>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5,1fr)', gap: '8px' }}>
        {[
          { id: 'recurring', label: '🔁 Ponavljajući', sub: 'Mesečno/kvart./god.' },
          { id: 'one_time', label: '1️⃣ Jednokratni', sub: 'Ne ponavlja se' },
          { id: 'accrual', label: '📅 Razgraničenje', sub: 'Po periodu' },
          { id: 'capex', label: '🏗 Kap. izdatak', sub: 'Kapitalni izdatak' },
          { id: 'reimbursable', label: '↩️ Refundacija', sub: 'Očekuje se povraćaj' },
        ].map(a => (
          <div key={a.id}
            style={{ ...s.allocBtn, ...(cfType === a.id ? { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill } : {}) }}
            onClick={() => setCfType(cfType === a.id ? '' : a.id)}>
            <div style={{ fontSize: '11px', fontWeight: '600', color: cfType === a.id ? DIALOG.accent : DIALOG.text }}>{a.label}</div>
            <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '2px' }}>{a.sub}</div>
          </div>
        ))}
      </div>

      {cfType === 'recurring' && (
        <div style={{ marginTop: '12px', background: DIALOG.raised, borderRadius: '10px', padding: '14px', border: '0.5px solid ' + DIALOG.border }}>
          <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
            {[{ id: 'monthly', label: '📆 Mesečno' }, { id: 'quarterly', label: '📊 Kvartalno' }, { id: 'yearly', label: '📅 Godišnje' }].map(f => (
              <div key={f.id}
                style={{ flex: 1, padding: '8px', border: cfFrequency === f.id ? '2px solid ' + DIALOG.accent : '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: cfFrequency === f.id ? DIALOG.accentFill : DIALOG.raised, cursor: 'pointer', textAlign: 'center' as const, fontSize: '12px', fontWeight: cfFrequency === f.id ? '600' : '400', color: cfFrequency === f.id ? DIALOG.accent : DIALOG.dim }}
                onClick={() => setCfFrequency(f.id)}>{f.label}</div>
            ))}
          </div>
          <div style={s.field}>
            <label style={s.lbl}>Procena za sledeći mesec ({currency || '—'})</label>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input type="number" style={{ ...s.input, flex: 1 }} value={cfNextMonthEst}
                onChange={e => setCfNextMonthEst(e.target.value)}
                placeholder={amount ? `Automatski: ${fmtNum(parseFloat(amount))}` : '0.00'} />
              {!cfNextMonthEst && amount && (
                <button style={s.linkBtn} onClick={() => setCfNextMonthEst(amount)}>Preuzmi ovaj iznos</button>
              )}
            </div>
            {amount && (
              <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '4px' }}>
                Automatski: {fmtNum(cfFrequency === 'monthly' ? parseFloat(amount) : cfFrequency === 'quarterly' ? parseFloat(amount) / 3 : parseFloat(amount) / 12)} {currency}/mes.
              </div>
            )}
          </div>
        </div>
      )}

      {cfType === 'accrual' && (
        <div style={{ marginTop: '12px', background: DIALOG.raised, borderRadius: '10px', padding: '14px', border: '0.5px solid ' + DIALOG.border }}>
          <div style={s.row2}>
            <div style={s.field}>
              <label style={s.lbl}>Od</label>
              <input type="date" style={s.input} value={cfAccrualFrom} onChange={e => setCfAccrualFrom(e.target.value)} />
            </div>
            <div style={s.field}>
              <label style={s.lbl}>Do</label>
              <input type="date" style={s.input} value={cfAccrualTo} onChange={e => setCfAccrualTo(e.target.value)} />
            </div>
          </div>
          {cfAccrualFrom && cfAccrualTo && amount && (
            <div style={{ fontSize: '11px', color: DIALOG.accent, marginTop: '4px' }}>
              {(() => { const m = Math.max(1, Math.round((new Date(cfAccrualTo).getTime() - new Date(cfAccrualFrom).getTime()) / (1000*60*60*24*30))); return `Mesečno: ${fmtMoney(parseFloat(amount)/m, currency)} × ${m} mes.` })()}
            </div>
          )}
        </div>
      )}

      {cfType === 'capex' && (
        <div style={{ marginTop: '12px', background: DIALOG.raised, borderRadius: '10px', padding: '14px', border: '0.5px solid ' + DIALOG.border }}>
          <div style={s.field}>
            <label style={s.lbl}>Period amortizacije (meseci)</label>
            <input type="number" style={s.input} value={cfCapexMonths} onChange={e => setCfCapexMonths(e.target.value)} placeholder="npr. 36" min="1" />
            {cfCapexMonths && amount && (
              <div style={{ fontSize: '11px', color: DIALOG.accent, marginTop: '4px' }}>
                Mesečna amortizacija: {fmtNum(parseFloat(amount) / parseFloat(cfCapexMonths))} {currency}/mes.
              </div>
            )}
          </div>
        </div>
      )}

      {cfType === 'reimbursable' && (
        <div style={{ marginTop: '12px', background: DIALOG.raised, borderRadius: '10px', padding: '14px', border: '0.5px solid ' + DIALOG.border }}>
          <div style={s.field}>
            <label style={s.lbl}>Očekivani datum refundacije</label>
            <input type="date" style={s.input} value={cfReimbursableDate} onChange={e => setCfReimbursableDate(e.target.value)} />
          </div>
        </div>
      )}

      {cfType === 'one_time' && (
        <div style={{ marginTop: '8px', fontSize: '12px', color: DIALOG.dim, background: DIALOG.raised, borderRadius: '8px', padding: '10px 12px' }}>
          Jednokratni trošak — neće ući u procene za naredne mesece.
        </div>
      )}
      </>)}
    </div>
  )

  return (
    <div style={s.overlay}>
      <div style={s.dialog}>
        <div style={s.header}>
          <div>
            <div style={s.headerTitle}>{transaction ? 'Izmena transakcije' : 'Nova transakcija'}</div>
            <div style={s.headerSub}>Korak {step} od 4 — {stepTitles[step - 1]}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {txType === 'direct' && <div style={s.plBadge}>Utiče na P&L</div>}
            {txType === 'invoice_payment' && <div style={s.cashBadge}>Samo novčani tok</div>}
            {advance && <span style={{ ...ADVANCE_BADGE_STYLE, marginLeft: '6px' }}>{ADVANCE_LABEL}</span>}
            {txType === 'passthrough' && <div style={{ ...s.cashBadge, background: 'var(--yellow-a20)', color: DIALOG.amber, border: '0.5px solid var(--yellow-a30)' }}>Prolazna stavka</div>}
            {txType === 'credit_payment' && <div style={{ ...s.cashBadge, background: 'var(--blue-a20)', color: 'var(--blue)', border: '0.5px solid var(--blue-a30)' }}>Otplata kredita</div>}
            <span style={s.logoText}>{brand.appName}</span>
            <button style={s.closeBtn} onClick={onClose}>×</button>
          </div>
        </div>

        <div style={s.stepsBar}>
          {stepTitles.map((t, i) => {
            const hasErr = step > i + 1 && stepHasError(i + 1)
            return (
              <React.Fragment key={i}>
                <div style={s.stepItem} onClick={() => { touchStep(step); setStep(i + 1) }}>
                  <div style={{ ...s.stepNum, ...(step === i + 1 ? s.stepActive : {}), ...(step > i + 1 && !hasErr ? s.stepDone : {}), ...(hasErr ? s.stepError : {}) }}>
                    {step > i + 1 ? (hasErr ? '!' : '✓') : i + 1}
                  </div>
                  <span style={{ ...s.stepLabel, ...(step === i + 1 ? { color: DIALOG.accent, fontWeight: '500' } : {}) }}>{t}</span>
                </div>
                {i < 3 && <div style={s.stepDiv} />}
              </React.Fragment>
            )
          })}
        </div>

        {postError && (
          <div style={s.validationBanner}>
            <span>⚠️</span>
            <div style={{ flex: 1, fontSize: '12px', fontWeight: 500 }}>{postError}</div>
            <button style={s.bannerClose} onClick={() => setPostError('')}>×</button>
          </div>
        )}

        {showValidationSummary && !isValid && (
          <div style={s.validationBanner}>
            <span>⚠️</span>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: '500', fontSize: '12px' }}>Ispravite pre knjiženja ({countOf(totalErrors, 'greška', 'greške', 'grešaka')}):</div>
              <div style={{ fontSize: '11px', marginTop: '2px', opacity: 0.9 }}>{Object.values(errors).join(' · ')}</div>
            </div>
            <button style={s.bannerClose} onClick={() => setShowValidationSummary(false)}>×</button>
          </div>
        )}

        <div style={s.body}>

          {/* ── STEP 1 ── */}
          {step === 1 && (
            <>
              <div style={s.section}>
                <div style={s.sectionTitle}>Banka i račun</div>
                <div style={s.row2}>
                  {showPicker && (
                    <div style={s.field}>
                      <label style={s.lbl}>Firma <span style={s.req}>*</span></label>
                      <select style={{ ...s.select, ...(fieldErr('companyId') ? s.inputError : {}) }} value={companyId}
                        disabled={!!lockAccount}
                        onChange={e => { setCompanyId(e.target.value); touch('companyId') }} onBlur={() => touch('companyId')}>
                        <option value="">Izaberite firmu…</option>
                        {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                      {fieldErr('companyId') && <span style={s.errorMsg}>{fieldErr('companyId')}</span>}
                    </div>
                  )}
                  <div style={s.field}>
                    <label style={s.lbl}>Banka / račun <span style={s.req}>*</span></label>
                    <select style={{ ...s.select, ...(fieldErr('bankId') ? s.inputError : {}) }} value={bankId}
                      disabled={!!lockAccount}
                      onChange={e => { setBankId(e.target.value); touch('bankId') }} onBlur={() => touch('bankId')}>
                      <option value="">Izaberite banku…</option>
                      {banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                    </select>
                    {fieldErr('bankId') && <span style={s.errorMsg}>{fieldErr('bankId')}</span>}
                  </div>
                </div>
                {lockAccount && (
                  <div data-testid="account-locked" style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '6px' }}>
                    Stavka pripada izvodu: firma, banka i broj izvoda{lockAccount.currency ? ', kao i valuta računa,' : ''} ovde se ne menjaju.
                  </div>
                )}
                <div style={s.row2}>
                  <div style={s.field}>
                    <label style={s.lbl}>Valuta <span style={s.req}>*</span></label>
                    <select style={{ ...s.select, ...(fieldErr('currency') ? s.inputError : {}) }} value={currency}
                      disabled={!!lockAccount?.currency && currency === lockAccount.currency}
                      onChange={e => { setCurrency(e.target.value); touch('currency') }} onBlur={() => touch('currency')}>
                      <option value="">Izaberite…</option>
                      {/* Locked to the account's currency: a row already in
                          another one can only be brought to it. */}
                      {(lockAccount?.currency
                        ? Array.from(new Set([currency, lockAccount.currency].filter(Boolean)))
                        : (companies.find(c => c.id === companyId)?.currencies || DOCUMENT_CURRENCIES)).map((cur: string) => (
                        <option key={cur} disabled={!!lockAccount?.currency && cur !== lockAccount.currency}>{cur}</option>
                      ))}
                    </select>
                    {fieldErr('currency') && <span style={s.errorMsg}>{fieldErr('currency')}</span>}
                    {lockAccount?.currency && currency && currency !== lockAccount.currency && (
                      <span style={s.errorMsg}>Valuta stavke ({currency}) nije valuta računa ({lockAccount.currency}) — red izvoda se ne ispravlja.</span>
                    )}
                  </div>
                  <div style={s.field}>
                    <label style={s.lbl}>Broj izvoda</label>
                    {/* A row of a statement carries that statement's number: it is
                        changed on the statement, for all its rows at once. */}
                    <input style={s.input} value={statement} onChange={e => setStatement(e.target.value)} placeholder="npr. 2026-001"
                      disabled={!!lockAccount} />
                  </div>
                </div>
              </div>

              <div style={s.section}>
                <div style={s.sectionTitle}>Datum i partner</div>
                <div style={s.row2}>
                  <div style={s.field}>
                    <label style={s.lbl}>Datum transakcije <span style={s.req}>*</span></label>
                    <input type="date" style={{ ...s.input, ...(fieldErr('txDate') ? s.inputError : {}) }} value={txDate}
                      onChange={e => { setTxDate(e.target.value); touch('txDate') }} onBlur={() => touch('txDate')} />
                    {fieldErr('txDate') && <span style={s.errorMsg}>{fieldErr('txDate')}</span>}
                  </div>
                  <div style={s.field}>
                    <label style={s.lbl}>Partner</label>
                    {!showNewPartner ? (
                      <>
                        <input style={s.input} value={partnerSearch}
                          onChange={e => { setPartnerSearch(e.target.value); setPartnerId('') }} placeholder="Pretraga partnera…" />
                        {partnerSearch && !partnerId && (
                          <div style={s.dropdown}>
                            {filteredPartners.slice(0, 6).map(p => (
                              <div key={p.id} style={s.dropdownItem} onClick={() => { setPartnerId(p.id); setPartnerSearch(p.name) }}>{p.name}</div>
                            ))}
                            <div style={{ ...s.dropdownItem, color: DIALOG.accent }} onClick={() => { setShowNewPartner(true); setPartnerSearch('') }}>+ Dodaj novog partnera</div>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <input style={s.input} value={newPartnerName} onChange={e => setNewPartnerName(e.target.value)} placeholder="Naziv novog partnera…" />
                        <button style={s.linkBtn} onClick={() => setShowNewPartner(false)}>← Nazad na pretragu</button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div style={s.section}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                  <div style={s.sectionTitle}>Podaci za plaćanje</div>
                  <button style={s.linkBtn} onClick={() => setShowBankFields(!showBankFields)}>{showBankFields ? '− Sakrij' : '+ Prikaži'}</button>
                </div>
                {showBankFields ? (
                  <div style={s.row3}>
                    <div style={s.field}>
                      <label style={s.lbl}>Broj računa (RSD)</label>
                      {partnerAccounts.length > 1 ? (
                        <>
                          <select style={s.select} value={selectedAccountId} onChange={e => handleAccountSelect(e.target.value)}>
                            {!selectedAccountId && <option value="">Uneto ručno — nije sačuvan račun</option>}
                            {partnerAccounts.map((acc: any) => (
                              <option key={acc.id} value={acc.id}>{acc.account_number}{acc.bank_name ? ` — ${acc.bank_name}` : ''}{accountSuffix(acc)}{acc.is_primary ? ' ★' : ''}</option>
                            ))}
                          </select>
                          {!selectedAccountId && (
                            <input style={{ ...s.input, marginTop: '4px' }} value={accNum}
                              onChange={e => setAccNum(e.target.value)} placeholder="Račun partnera" />
                          )}
                        </>
                      ) : (
                        <input style={s.input} value={accNum} onChange={e => setAccNum(e.target.value)} placeholder="Račun partnera" />
                      )}
                    </div>
                    <div style={s.field}><label style={s.lbl}>Model</label><input style={s.input} value={model} onChange={e => setModel(e.target.value)} placeholder="npr. 97" /></div>
                    <div style={s.field}><label style={s.lbl}>Poziv na broj</label><input style={s.input} value={refNum} onChange={e => setRefNum(e.target.value)} placeholder="Poziv na broj" /></div>
                  </div>
                ) : (
                  <div style={{ fontSize: '12px', color: DIALOG.faint }}>Broj računa, model, poziv na broj.</div>
                )}
              </div>
            </>
          )}

          {/* ── STEP 2 ── */}
          {step === 2 && (
            <div style={s.section}>
              <div style={s.sectionTitle}>Iznos i preračun valute</div>
              <div style={s.toggleRow}>
                <span style={s.toggleLabel}>Iznos indeksiran u stranoj valuti?</span>
                <label style={s.toggle}>
                  <input type="checkbox" checked={isIndexed} onChange={e => setIsIndexed(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                  <span style={{ ...s.toggleSlider, background: isIndexed ? DIALOG.accent : DIALOG.border }} />
                </label>
              </div>
              <div style={{ ...s.infoBox, margin: '10px 0' }}>
                {currency === 'RSD'
                  ? `Knjiži se u RSD; iznos u EUR daje kurs NBS za EUR na datum transakcije (${txDate}).`
                  : `Srednji kurs NBS na datum transakcije (${txDate}), u RSD za 1 ${currency || 'jedinicu'}.`}
                {txType === 'credit_payment' && ` Rate se umanjuju za iznos u ${creditCurrency || 'valuti kredita'}.`}
              </div>
              <div style={s.row2}>
                <div style={s.field}>
                  <label style={s.lbl}>Iznos ({currency || '—'}) <span style={s.req}>*</span></label>
                  <input type="number" style={{ ...s.input, ...(fieldErr('amount') ? s.inputError : {}) }} value={amount}
                    onChange={e => { setAmount(e.target.value); touch('amount') }} onBlur={() => touch('amount')} placeholder="0.00" />
                  {fieldErr('amount') && <span style={s.errorMsg}>{fieldErr('amount')}</span>}
                  {lockAccount?.currency && transaction?.currency && transaction.currency !== lockAccount.currency
                    && currency === lockAccount.currency && (
                    <span data-testid="restate-amount" style={{ fontSize: '11px', color: DIALOG.amber, marginTop: '4px' }}>
                      Upišite iznos u {lockAccount.currency}.
                    </span>
                  )}
                </div>
                <div style={s.field}>
                  <label style={s.lbl}>{currency && currency !== 'RSD' ? `RSD za 1 ${currency}` : 'RSD za 1 EUR'} <span style={s.req}>*</span></label>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    {currency && currency !== 'RSD' ? (
                      <input type="number" style={{ ...s.input, flex: 1, ...(fieldErr('exRate') ? s.inputError : {}) }} value={exRate}
                        onChange={e => { setExRate(e.target.value); touch('exRate') }} onBlur={() => touch('exRate')}
                        placeholder="Kliknite Preuzmi" />
                    ) : (
                      <input type="number" style={{ ...s.input, flex: 1, ...(fieldErr('exRate') ? s.inputError : {}) }} value={eurRate}
                        onChange={e => { setEurRate(e.target.value); touch('exRate') }} onBlur={() => touch('exRate')}
                        placeholder="Kliknite Preuzmi" />
                    )}
                    <button style={s.fetchBtn} onClick={fetchRate} disabled={fetchingRate || !currency}>{fetchingRate ? '...' : 'Preuzmi'}</button>
                  </div>
                  {currency === 'USD' && (
                    <input type="number" style={{ ...s.input, marginTop: '6px' }} value={eurRate}
                      onChange={e => { setEurRate(e.target.value); touch('exRate') }} onBlur={() => touch('exRate')}
                      placeholder="RSD za 1 EUR" aria-label="RSD za 1 EUR" />
                  )}
                  {rateSource && <div style={{ fontSize: '11px', color: rateMissing ? 'var(--red)' : DIALOG.accent, fontWeight: rateMissing ? 600 : 400, marginTop: '4px' }}>Izvor: {rateSource}</div>}
                  {fieldErr('exRate') && <span style={s.errorMsg}>{fieldErr('exRate')}</span>}
                </div>
              </div>
              <div style={s.convRow}>
                <div><div style={s.convLabel}>Originalni iznos</div><div style={s.convVal}>{amount ? fmtMoney(parseFloat(amount), currency) : '—'}</div></div>
                <div style={{ fontSize: '20px', color: DIALOG.faint, alignSelf: 'flex-end', paddingBottom: '4px' }}>→</div>
                {/* A stored refund is already marked one here, so its book
                    figures are shown as they will be booked: with the minus.
                    A new row is marked on the next step; the review shows it. */}
                <div><div style={s.convLabel}>RSD (knjiženo)</div><div style={{ ...s.convVal, color: DIALOG.accent }}>{book.amounts ? fmtMoney(storedRefund && bookAsRefund ? -amountRsd : amountRsd, 'RSD') : '—'}</div></div>
                <div><div style={s.convLabel}>EUR</div><div style={{ ...s.convVal, color: DIALOG.accent }}>{book.amounts ? fmtMoney(storedRefund && bookAsRefund ? -amountEur : amountEur, 'EUR') : '—'}</div></div>
              </div>
            </div>
          )}

          {/* ── STEP 3 ── */}
          {step === 3 && (
            <>
              {/* ONE PAYMENT, SEVERAL COSTS.
                  Only on a direct transaction: an invoice payment has no P&L
                  of its own to divide — it closes a bill that was classified
                  when it was raised, and splitting it here would book the
                  cost twice. */}
              {txType === 'direct' && !advance && (
                <SplitEditor
                  parent={paymentRow}
                  lines={splitLines}
                  onChange={changeSplitLines}
                  companyId={companyId || null}
                  scripts={quickFillScripts as any}
                  classification={{ plCategories, plSubcategories, departments }}
                  client={supabase}
                  onScriptsChanged={() => { fetchScripts(supabase).then(setQuickFillScripts as any) }}
                  hint="Jedno plaćanje, dva ili više troškova — svaki sa svojom klasifikacijom."
                />
              )}

              <div style={s.section}>
                <div style={s.sectionTitle}>Tip transakcije <span style={s.req}>*</span></div>
                <div style={{ ...s.typeGrid, gridTemplateColumns: '1fr 1fr 1fr 1fr' }}>
                  <div style={{ ...s.typeCard, ...(txType === 'invoice_payment' ? s.typeCardPayment : {}) }} onClick={() => { setTxType('invoice_payment'); setIsRefund(false) }}>
                    <div style={{ fontSize: '24px', marginBottom: '6px' }}>💳</div>
                    <div style={s.typeCardTitle}>Plaćanje fakture</div>
                    <div style={s.typeCardSub}>Zatvara jednu ili više otvorenih faktura. Bez novog uticaja na P&L.</div>
                  </div>
                  <div style={{ ...s.typeCard, ...(txType === 'direct' ? s.typeCardDirect : {}) }} onClick={() => setTxType('direct')}>
                    <div style={{ fontSize: '24px', marginBottom: '6px' }}>⚡</div>
                    <div style={s.typeCardTitle}>Direktna transakcija</div>
                    <div style={s.typeCardSub}>Faktura ne postoji niti će postojati. Direktno utiče na P&L.</div>
                  </div>
                  <div style={{ ...s.typeCard, ...(txType === 'passthrough' ? { border: '2px solid ' + DIALOG.amber, background: DIALOG.amberFill } : {}) }} onClick={() => { setTxType('passthrough'); setIsRefund(false) }}>
                    <div style={{ fontSize: '24px', marginBottom: '6px' }}>🔄</div>
                    <div style={s.typeCardTitle}>Prolazna stavka</div>
                    <div style={s.typeCardSub}>Novac u prolazu — bez uticaja na P&L. Uparene UPLATA i ISPLATA.</div>
                  </div>
                  <div style={{ ...s.typeCard, ...(txType === 'credit_payment' ? { border: '2px solid var(--blue)', background: DIALOG.blueFill } : {}) }} onClick={() => { setTxType('credit_payment'); setIsRefund(false); resetCredit(); setCreditLeg('installment') }}>
                    <div style={{ fontSize: '24px', marginBottom: '6px' }}>🏦</div>
                    <div style={s.typeCardTitle}>Otplata kredita</div>
                    <div style={s.typeCardSub}>Zatvara rate kredita. Označava ih kao plaćene u Kreditima.</div>
                  </div>
                </div>
              </div>

              {txType === 'passthrough' && (
                <div style={s.section}>
                  <div style={s.row2}>
                    <div style={s.field}>
                      <label style={s.lbl}>Smer <span style={s.req}>*</span></label>
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <div style={{ ...s.typeChip, flex: 1, ...(ptDirection === 'in' ? { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill, color: DIALOG.accent, fontWeight: '500' } : {}) }}
                          onClick={() => chooseDirection('in')}>📥 UPLATA</div>
                        <div style={{ ...s.typeChip, flex: 1, ...(ptDirection === 'out' ? { border: '2px solid ' + DIALOG.red, background: DIALOG.redFill, color: DIALOG.red, fontWeight: '500' } : {}) }}
                          onClick={() => chooseDirection('out')}>📤 ISPLATA</div>
                      </div>
                    </div>
                    <div style={s.field}>
                      <label style={s.lbl}>Period <span style={s.req}>*</span></label>
                      <input type="month" style={{ ...s.input, ...(fieldErr('ptPeriod') ? s.inputError : {}) }} value={ptPeriodMonth}
                        onChange={e => { setPtPeriodMonth(e.target.value); touch('ptPeriod') }} onBlur={() => touch('ptPeriod')} />
                      {fieldErr('ptPeriod') && <span style={s.errorMsg}>{fieldErr('ptPeriod')}</span>}
                    </div>
                  </div>
                  <div style={s.field}>
                    <label style={s.lbl}>Napomena</label>
                    <textarea style={{ ...s.textarea, marginTop: '4px' }} value={note} onChange={e => setNote(e.target.value)} placeholder="Opis prolazne stavke…" />
                  </div>

                  {/* ── Pair with an entry of the other direction ──────────
                    * Not offered on a row being moved in from transactions:
                    * that one is saved unpaired and paired once it is here. */}
                  {pairingOffered && (
                    <div style={{ marginTop: '16px' }}>
                      <div style={s.sectionTitle}>Upari sa postojećom stavkom</div>
                      <div style={{ fontSize: '12px', color: DIALOG.dim, marginBottom: '12px' }}>
                        {`Po želji povežite sa postojećom neuparenom stavkom (${otherSide}). Može i kasnije.`}
                      </div>
                      {pairListError && (
                        <div style={{ ...s.errorMsg, marginBottom: '8px' }}>{`Neuparene stavke nisu mogle da se učitaju: ${pairListError}`}</div>
                      )}
                      {pairChoices.length === 0 ? (
                        <div style={{ fontSize: '12px', color: DIALOG.dim, padding: '8px 0' }}>
                          {`Za ovu firmu nema neuparenih stavki (${otherSide}).`}
                        </div>
                      ) : (
                        <div style={s.invoiceList}>
                          <div style={{ ...s.invoiceRow, cursor: 'pointer', ...(!chosenPair && !keepingUnreadPair ? s.invoiceRowLinked : {}) }} onClick={() => setPairId('')}>
                            <div style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.dim }}>Bez para — ostaje neuparena</div>
                          </div>
                          {pairChoices.map(p => (
                            <div key={p.id} style={{ ...s.invoiceRow, cursor: 'pointer', ...(chosenPair?.id === p.id ? s.invoiceRowLinked : {}) }} onClick={() => setPairId(p.id)}>
                              <div style={{ flex: 1 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <span style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.text }}>{p.partners?.name || '—'}</span>
                                  <span style={s.invNumBadge}>{p.direction === 'in' ? 'UPLATA' : 'ISPLATA'}</span>
                                </div>
                                <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '2px' }}>
                                  {`${p.transaction_date} · Period: ${p.period_month || '—'}${p.banks?.name ? ` · ${p.banks.name}` : ''}`}
                                </div>
                              </div>
                              <div style={{ textAlign: 'right' as const }}>
                                <div style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.text }}>{fmtMoney(p.amount || 0, p.currency)}</div>
                                <div style={{ fontSize: '11px', color: DIALOG.dim }}>{fmtMoney(p.amount_rsd || 0, 'RSD')}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {chosenPair && (
                        pairPreview === 'balanced'
                          ? <div style={{ ...s.infoBox, marginTop: '10px' }}>Iznosi se slažu — par će biti usklađen.</div>
                          : <div style={{ ...s.releaseNotice, marginTop: '10px' }}>{`Razlika od ${fmtMoney(pairDiff, 'RSD')} — par će biti uparen, ali neusklađen.`}</div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {txType === 'credit_payment' && (
                <div style={s.section}>
                  <SystemCategoryNotice what="Otplate kredita" roles={CREDIT_ROLES}
                    map={systemCategories.map} loading={systemCategories.loading} />
                  {/* ── What a revolving line is being paid ────────────────
                    *
                    * Only a revolving line is asked. An annuity has no such
                    * thing as a principal repayment outside its schedule: its
                    * principal is in the rows the bank gave, and paying it is
                    * ticking one.
                    */}
                  {isRevolving(selectedCreditId) && (
                    <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
                      {[
                        { id: 'installment', label: 'Rata kamate', sub: 'Označite ratu iz plana otplate koju plaća' },
                        { id: 'principal', label: 'Povraćaj glavnice', sub: 'Ceo iznos, sa duga linije' },
                      ].map(choice => {
                        const active = creditLeg === choice.id
                        return (
                          <div key={choice.id} role="button" style={{
                            flex: 1,
                            border: active ? `1.5px solid ${DIALOG.blue}` : '0.5px solid ' + DIALOG.border,
                            background: active ? DIALOG.blueFill : DIALOG.raised,
                            borderRadius: '8px', padding: '9px 11px', cursor: 'pointer',
                          }}
                            onClick={() => setCreditLeg(choice.id as 'installment' | 'principal')}>
                            <div style={{ fontSize: '12px', fontWeight: '600', color: active ? DIALOG.blue : DIALOG.text }}>{choice.label}</div>
                            <div style={{ fontSize: '10px', color: DIALOG.dim, marginTop: '3px' }}>{choice.sub}</div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {paysPrincipal && (
                    <div style={{ marginBottom: '14px', fontSize: '11px', color: DIALOG.dim, background: DIALOG.raised, borderRadius: '6px', padding: '8px 10px' }}>
                      Ceo iznos skida se sa duga linije {creditLabel(selectedCreditId)} na dan {fmtDate(txDate)}, a
                      kamata se od tog meseca obračunava ponovo. Nijedna rata se ne bira, jer revolving linija nema ratu
                      glavnice u planu otplate.
                    </div>
                  )}
                  <CreditInstallmentSelector
                    asksForInstallments={!paysPrincipal}
                    credits={credits}
                    selectedCreditId={selectedCreditId}
                    onCreditChange={id => {
                      setSelectedCreditId(id)
                      // An annuity is never asked the question, so it must not
                      // carry the answer either — and that reset is what stops
                      // a principal repayment armed on one revolving line from
                      // surviving a detour through another credit and landing
                      // on a line nobody repaid (Mintflow ac263ba).
                      if (!isRevolving(id)) setCreditLeg('installment')
                    }}
                    installments={creditInstallments}
                    selectedInstallmentIds={selectedInstallmentIds}
                    onToggle={toggleInstallment}
                    onToggleAll={toggleAllInstallments}
                    selectedTotal={creditSelectedTotal}
                    error={fieldErr('creditInstallments')}
                  />
                </div>
              )}

              {txType === 'invoice_payment' && (
                <div style={s.section}>
                  <div style={{ ...s.infoBox, marginBottom: '12px' }}>
                    Ova transakcija zatvara izabrane fakture. P&L je već proknjižen kada su te fakture proknjižene.
                  </div>
                  {fieldErr('linkedInvoices') && (
                    <div style={{ ...s.infoBox, background: DIALOG.redFill, borderColor: DIALOG.redSoft, color: DIALOG.red, marginBottom: '12px' }}>
                      ⚠️ {fieldErr('linkedInvoices')}
                    </div>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                    {proformaSidesOffered(txSide).map(side => (
                      <button key={side} type="button" style={s.linkBtn} onClick={() => makeProformaFrom(undefined, side)}>
                        {side === 'revenue' ? 'Nov predračun iz ove uplate kupca' : 'Nov predračun iz ove uplate'}
                      </button>
                    ))}
                    {proformaWhy && <span style={{ fontSize: '11px', color: DIALOG.red }}>{proformaWhy}</span>}
                  </div>
                  {!transaction?.id && advancesPayableBy(unlinkedAdvances, txSide, partnerId).map(a => (
                    <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px', fontSize: '12px', color: DIALOG.text }}>
                      <span style={{ flex: 1 }}>{a.partner_name || '—'} · {a.invoice_number || 'bez broja'} · {formatMoney(Number(a.amount) || 0, a.currency || 'RSD')} · <span style={{ color: DIALOG.amber }}>avansni račun bez predračuna</span></span>
                      <button type="button" style={s.linkBtn} onClick={() => makeProformaFrom(a)}>
                        {paysAdvance?.id === a.id ? '✓ Plaća se ovom uplatom' : 'Plati ovom uplatom'}
                      </button>
                    </div>
                  ))}
                  <input style={{ ...s.input, marginBottom: '10px', width: '100%', boxSizing: 'border-box' as const }}
                    value={invoiceSearch} onChange={e => setInvoiceSearch(e.target.value)}
                    placeholder="Pretraga po partneru, broju fakture ili iznosu…" />
                  {filteredOpenInvoices.length === 0 ? (
                    <div style={{ padding: '20px', textAlign: 'center' as const, color: DIALOG.faint, fontSize: '13px', background: DIALOG.raised, borderRadius: '8px' }}>
                      Ova firma nema otvorenih faktura.
                    </div>
                  ) : (
                    <div style={s.invoiceList}>
                      {filteredOpenInvoices.map(inv => {
                        const linked = isInvoiceLinked(inv.id)
                        // What is left, in the bill's own currency — the same
                        // figure the allocation is judged against.
                        const remOwn = outstandingOwn(inv)
                        return (
                          <div key={inv.id} style={{ ...s.invoiceRow, ...(linked ? s.invoiceRowLinked : {}) }}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '2px', flexWrap: 'wrap' as const }}>
                                <span style={{ fontSize: '13px', fontWeight: '600', color: DIALOG.text }}>{inv.partner_name || '—'}</span>
                                {inv.invoice_number && <span style={s.invNumBadge}>{inv.invoice_number}</span>}
                                <span style={{ ...s.statusBadge, ...getStatusStyle(inv.calculated_status) }}>{({ paid: 'plaćeno', partial: 'delimično', unpaid: 'neplaćeno', overdue: 'u kašnjenju' } as Record<string, string>)[inv.calculated_status] || inv.calculated_status}</span>
                              </div>
                              <div style={{ fontSize: '11px', color: DIALOG.dim, marginBottom: '2px' }}>
                                {inv.invoice_date}{inv.due_date && ` · Dospeće: ${inv.due_date}`}
                              </div>
                            </div>
                            <div style={{ textAlign: 'right' as const, marginRight: '10px', flexShrink: 0 }}>
                              <div style={{ fontSize: '13px', fontWeight: '600', color: DIALOG.text }}>
                                {fmtMoney(inv.amount || 0, inv.currency || 'RSD')}
                              </div>
                              <div style={{ fontSize: '11px', color: remOwn > 0 ? DIALOG.red : DIALOG.accent, marginTop: '1px' }}>
                                Preostalo: {fmtMoney(remOwn, inv.currency || 'RSD')}
                              </div>
                            </div>
                            {!linked
                              ? <button style={s.addBtn} onClick={() => addInvoiceLink(inv)}>+ Dodaj</button>
                              : <button style={s.removeBtn} onClick={() => removeInvoiceLink(inv.id)}>✕ Ukloni</button>
                            }
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {linksLoading && (
                    <div style={{ marginTop: '16px', fontSize: '12px', color: DIALOG.dim }}>
                      Učitavanje faktura koje ovo plaćanje zatvara…
                    </div>
                  )}
                  {!linksLoading && linkedInvoices.length === 0 && releasing.length > 0 && (
                    <div style={{ ...s.releaseNotice, marginTop: '16px' }}>
                      Čuvanjem se od ovog plaćanja odvajaju sve fakture koje je zatvaralo — {releasing.map(r => r.invoice_number).join(', ')}.
                      Izaberite bar jednu koju zatvara ili ostavite transakciju kakva jeste.
                    </div>
                  )}
                  {!linksLoading && linkedInvoices.length > 0 && (
                    <div style={{ marginTop: '16px' }}>
                      <div style={s.sectionTitle}>
                        {originalLinkIds.length > 0 ? 'Fakture koje ovo plaćanje zatvara' : 'Raspodela po fakturi'}
                      </div>
                      {linkedInvoices.map(link => (
                        <div key={link.invoice_id} style={s.allocRow}>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.text }}>{link.partner_name}</div>
                            <div style={{ fontSize: '11px', color: DIALOG.dim }}>
                              {link.invoice_number} · Faktura {formatMoney(link.amount ?? 0, allocationCurrency(link))}
                              {' · '}Preostali dug {formatMoney(link.outstanding_own || 0, allocationCurrency(link))}
                            </div>
                            {/* What the invoice is still owed AFTER this figure.
                                The field means "what this link allocates in
                                total", not "what to add", and reading the
                                outstanding figure as the amount to type leaves
                                the invoice short by whatever this link already
                                held. Saying the result removes the ambiguity
                                rather than explaining it. */}
                            {(() => {
                              // Indexed, newly linked: what the figure settles
                              // at the payment date's rate, and the difference
                              // booked with it.
                              if (!settlesAsIndexed(link as any) || originalLinkIds.includes(link.invoice_id)) return null
                              const got = indexedSettlementOf(link)
                              if (got.reading) {
                                return <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '2px' }}>Čita se kurs {link.index_currency} za {srDate(txDate)}…</div>
                              }
                              if (!got.part) {
                                return <div style={{ fontSize: '11px', color: DIALOG.red, marginTop: '2px' }}>{got.why}</div>
                              }
                              const st = got.part.settlement
                              const ccy = allocationCurrency(link)
                              const diff = st.difference
                                ? ` — sa njom se knjiži ${st.difference.kind === 'gain' ? 'pozitivna' : 'negativna'} kursna razlika od ${formatMoney(st.difference.own, ccy)}`
                                : ''
                              return (
                                <div style={{ fontSize: '11px', color: st.closes ? DIALOG.accent : DIALOG.amber, marginTop: '2px' }}>
                                  {st.closes
                                    ? `✓ Zatvara ovu fakturu, vezanu za ${link.index_currency}, po kursu na dan ${srDate(txDate)}${diff}`
                                    : `Plaća deo ove fakture, vezane za ${link.index_currency}, po kursu na dan ${srDate(txDate)}${diff}`}
                                </div>
                              )
                            })()}
                            {!(settlesAsIndexed(link as any) && !originalLinkIds.includes(link.invoice_id)) && (() => {
                              // In the bill's own currency, because that is
                              // what settles it. Read off the book columns
                              // this line disagreed with the rule the status
                              // is decided by.
                              const left = Math.round(
                                ((link.outstanding_own || 0) - (link.allocated_own || 0)) * 100) / 100
                              if (Math.abs(left) <= 0.01) {
                                return (
                                  <div style={{ fontSize: '11px', color: DIALOG.accent, marginTop: '2px' }}>
                                    ✓ Zatvara ovu fakturu u celosti
                                  </div>
                                )
                              }
                              return (
                                <div style={{ fontSize: '11px', color: left > 0 ? DIALOG.amber : DIALOG.red, marginTop: '2px' }}>
                                  {left > 0
                                    ? `Ostaje dug od ${formatMoney(left, allocationCurrency(link))}`
                                    : `Raspoređuje ${formatMoney(-left, allocationCurrency(link))} više od duga po ovoj fakturi`}
                                </div>
                              )
                            })()}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <span style={{ fontSize: '12px', color: DIALOG.dim }}>{allocationCurrency(link)}</span>
                            <input type="number" style={{ ...s.input, width: '130px', textAlign: 'right' as const }}
                              value={link.allocated_own ?? 0}
                              onChange={e => updateAllocated(link.invoice_id, parseFloat(e.target.value) || 0)} />
                            <button type="button" style={s.detachBtn}
                              title={`Odvoji ${link.invoice_number} od ovog plaćanja`}
                              onClick={() => removeInvoiceLink(link.invoice_id)}>Odvoji</button>
                          </div>
                        </div>
                      ))}
                      {releasing.length > 0 && (
                        <div style={s.releaseNotice}>
                          Čuvanjem se od ovog plaćanja odvaja {countOf(releasing.length, 'faktura', 'fakture', 'faktura')}
                          — {releasing.map(r => r.invoice_number).join(', ')}.
                          {releasing.length === 1 ? ' Vraća se' : ' Vraćaju se'} u neplaćene, osim ako ih ne pokrije
                          drugo plaćanje.
                        </div>
                      )}
                      {/* In the shared currency when the payment and every
                          invoice agree, which is the ordinary case. When they
                          do not, no single currency these totals mean anything
                          in exists, so they fall back to dinars and say so
                          rather than converting something into nobody's money. */}
                      <div style={s.allocSummaryBox}>
                        <div style={s.allocSummaryRow}>
                          <span>Iznos transakcije</span>
                          <span style={{ fontWeight: '500' }}>{formatMoney(allocCurrency ? (parseFloat(amount) || 0) : amountRsd, allocCurrency || 'RSD')}</span>
                        </div>
                        <div style={s.allocSummaryRow}>
                          <span>Ukupno raspoređeno</span>
                          <span style={{ fontWeight: '500', color: DIALOG.accent }}>{formatMoney(allocCurrency ? totalAllocatedOwn : totalAllocatedRsd, allocCurrency || 'RSD')}</span>
                        </div>
                        {Math.abs(allocCurrency ? unallocatedOwn : unallocatedRsd) > 0.01 && (
                          <div style={{ ...s.allocSummaryRow, color: (allocCurrency ? unallocatedOwn : unallocatedRsd) > 0 ? DIALOG.amber : DIALOG.red }}>
                            <span>{(allocCurrency ? unallocatedOwn : unallocatedRsd) > 0 ? 'Neraspoređeno' : 'Previše raspoređeno'}</span>
                            <span style={{ fontWeight: '500' }}>{formatMoney(Math.abs(allocCurrency ? unallocatedOwn : unallocatedRsd), allocCurrency || 'RSD')}</span>
                          </div>
                        )}
                        {!allocCurrency && linkedInvoices.length > 0 && (
                          <div style={{ fontSize: '10.5px', color: DIALOG.dim, marginTop: '6px', lineHeight: 1.4 }}>
                            Prikazano u RSD (knjiženo): ovo plaćanje i fakture koje zatvara nisu sve u istoj valuti.
                          </div>
                        )}
                      </div>

                      {/* Indexed invoices newly linked: their difference is
                          booked automatically; only the template is asked. */}
                      {newIndexedLinks.length > 0 && (
                        <div style={s.fxBox}>
                          <div style={{ ...s.fxNote, marginTop: 0 }}>
                            {newIndexedLinks.map(l => l.invoice_number).join(', ')}{' '}
                            {newIndexedLinks.length === 1
                              ? `je vezana za stranu valutu: zatvara se po kursu na dan ${srDate(txDate)}, a kursna razlika se knjiži automatski.`
                              : `su vezane za stranu valutu: zatvaraju se po kursu na dan ${srDate(txDate)}, a kursne razlike se knjiže automatski.`}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
                            <span style={{ fontSize: '11.5px', color: DIALOG.dim, whiteSpace: 'nowrap' as const }}>Razvrstaj kao</span>
                            <select style={{ ...s.select, flex: 1 }}
                              value={fxScript?.id || ''}
                              onChange={e => setDifferenceScriptId(e.target.value)}>
                              {fxScripts.length === 0 && <option value="">Nema sačuvanih šablona</option>}
                              {fxScripts.map(sc => (
                                <option key={sc.id} value={sc.id}>{sc.name} — {sc.pl_category}</option>
                              ))}
                            </select>
                          </div>
                          {!fxScript && (
                            <div style={{ ...s.fxNote, color: DIALOG.red }}>
                              Nema šablona za kursne razlike, pa nema klasifikacije pod kojom bi se ovo proknjižilo.
                            </div>
                          )}
                        </div>
                      )}
                      {/* An invoice in, or indexed to, a foreign currency is
                          settled at a different rate than it was raised at, so
                          in dinars it never lands exactly. What is left is not
                          a part payment. */}
                      {fxInvoice && isBookable(fxDifference) && (
                        <div style={s.fxBox}>
                          <label style={s.fxHead}>
                            <input type="checkbox" checked={bookDifference}
                              onChange={e => setBookDifference(e.target.checked)}
                              style={{ accentColor: DIALOG.accent, cursor: 'pointer' }} />
                            <span>
                              Proknjiži {fxDifference.kind === 'gain' ? 'pozitivnu' : 'negativnu'} kursnu razliku od{' '}
                              <strong>{formatMoney(fxAmountOwn, fxCurrency)}</strong>
                            </span>
                          </label>
                          <div style={s.fxNote}>{fxDifference.note}</div>
                          {bookDifference && (
                            <>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
                                <span style={{ fontSize: '11.5px', color: DIALOG.dim, whiteSpace: 'nowrap' as const }}>Razvrstaj kao</span>
                                <select style={{ ...s.select, flex: 1 }}
                                  value={fxScript?.id || ''}
                                  onChange={e => setDifferenceScriptId(e.target.value)}>
                                  {fxScripts.length === 0 && <option value="">Nema sačuvanih šablona</option>}
                                  {fxScripts.map(sc => (
                                    <option key={sc.id} value={sc.id}>{sc.name} — {sc.pl_category}</option>
                                  ))}
                                </select>
                              </div>
                              {!fxScript && (
                                <div style={{ ...s.fxNote, color: DIALOG.red }}>
                                  Nema šablona za kursne razlike, pa nema klasifikacije pod kojom bi se ovo
                                  proknjižilo. Prvo napravite šablon „Kursne razlike“ u stavci izvoda ili
                                  grupnog uvoza.
                                </div>
                              )}
                              {fxScript && (
                                <div style={s.fxNote}>
                                  Dodatna transakcija ({fxDifference.direction === 'revenue' ? 'prihod' : 'trošak'}) od{' '}
                                  {formatMoney(fxAmountOwn, fxCurrency)} biće proknjižena {txDate} pod{' '}
                                  {fxScript.pl_category}{fxScript.pl_subcategory ? ' / ' + fxScript.pl_subcategory : ''}
                                  {fxDifference.linksToInvoice
                                    ? ' i povezana sa ovom fakturom da bi se ona zatvorila.'
                                    : '. Faktura je već zatvorena samim plaćanjem.'}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                      {fxInvoice && fxDifference.kind === 'allocate-first' && (
                        <div style={{ ...s.fxBox, borderColor: DIALOG.amber }}>
                          <div style={{ ...s.fxNote, color: DIALOG.amber, marginTop: 0 }}>{fxDifference.note}</div>
                        </div>
                      )}
                      {linkedInvoices.length > 1 && (parseFloat(amount) || 0) > 0 && Math.abs(unallocatedRsd) > 0.01 && (
                        <div style={s.fxBox}>
                          <div style={{ ...s.fxNote, marginTop: 0 }}>
                            Kursna razlika može da se proknjiži samo kada plaćanje zatvara jednu fakturu — kod
                            više faktura, kojoj razlika pripada je stvar procene, a ne računa.
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {txType === 'direct' && (
                <>
                  <div style={s.section}>
                    <div style={s.sectionTitle}>Podtip</div>
                    <div style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
                      <div style={{ ...s.typeChip, ...(directSubtype === 'expense' ? s.typeChipExpense : {}) }} onClick={() => setDirectSubtype('expense')}>📤 Trošak</div>
                      <div style={{ ...s.typeChip, ...(directSubtype === 'revenue' ? s.typeChipRevenue : {}) }} onClick={() => { setDirectSubtype('revenue'); setIsRefund(false) }}>📥 Prihod</div>
                    </div>
                    {/* Money that came back from the supplier, filed under the
                        expense it reduces. Typed as a magnitude like any other
                        amount; the minus is the save's. */}
                    {refundOffered && (
                      <div style={{ marginTop: '4px' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: DIALOG.text, cursor: 'pointer' }}>
                          <input type="checkbox" checked={isRefund} onChange={e => setIsRefund(e.target.checked)}
                            style={{ accentColor: DIALOG.accent, cursor: 'pointer' }} />
                          {REFUND_SWITCH}
                        </label>
                        {/* Read before it is turned on, so it is always there. */}
                        <div style={{ fontSize: '11.5px', color: isRefund ? DIALOG.accent : DIALOG.dim, margin: '4px 0 0 24px', lineHeight: 1.55 }}>
                          {REFUND_SWITCH_NOTE}
                        </div>
                      </div>
                    )}
                  </div>

                  {directSubtype === 'expense' && (
                    <>
                      <div style={{
                        ...s.section,
                        ...(splitActive
                          ? { opacity: 0.5, pointerEvents: 'none' as const, userSelect: 'none' as const }
                          : {}),
                      }}>
                        <div style={s.sectionTitle}>P&L klasifikacija</div>
                        {splitActive && (
                          <div style={{ ...s.infoBox, marginBottom: '12px', background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber }}>
                            Preuzeto iz najveće stavke podele iznad i zaključano dok podela postoji.
                            P&amp;L čita podelu; ovo je ono pod čim glavna knjiga vodi plaćanje.
                            Uklonite podelu da biste ovo podesili ručno.
                          </div>
                        )}
                        {(
                          <div style={{ marginBottom: '12px', position: 'relative' as const }}>
                            <div style={{ position: 'relative' as const }}>
                              <input
                                style={{ width: '100%', boxSizing: 'border-box' as const, fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '8px 28px 8px 10px', border: `1px solid ${qfOpen ? DIALOG.accent : 'var(--entity-constel-a30)'}`, borderRadius: '8px', background: 'var(--entity-constel-a05)', color: DIALOG.accent, outline: 'none' }}
                                value={qfSearch}
                                onChange={e => setQfSearch(e.target.value)}
                                onFocus={() => setQfOpen(true)}
                                onBlur={() => setTimeout(() => setQfOpen(false), 150)}
                                placeholder={quickFillScripts.length > 0 ? '⚡ Brza popuna — kliknite ili pretražite…' : '⚡ Još nema šablona — sačuvajte ovu klasifikaciju kao prvi'}
                                disabled={quickFillScripts.length === 0}
                              />
                              <span style={{ position: 'absolute' as const, right: '10px', top: '50%', transform: 'translateY(-50%)', fontSize: '10px', color: DIALOG.accent, pointerEvents: 'none' as const }}>
                                {qfOpen ? '▲' : '▼'}
                              </span>
                            </div>
                            {qfOpen && (
                              <div style={{ position: 'absolute' as const, top: '100%', left: 0, right: 0, background: DIALOG.panel, border: '0.5px solid ' + DIALOG.accent, borderRadius: '8px', zIndex: 200, maxHeight: '220px', overflowY: 'auto' as const, marginTop: '2px', boxShadow: '0 8px 24px var(--shade-a12)' }}>
                                {(() => {
                                  const filtered = quickFillScripts.filter(sc =>
                                    !qfSearch ||
                                    sc.name.toLowerCase().includes(qfSearch.toLowerCase()) ||
                                    sc.pl_category.toLowerCase().includes(qfSearch.toLowerCase()) ||
                                    sc.department.toLowerCase().includes(qfSearch.toLowerCase())
                                  )
                                  return filtered.length === 0
                                    ? <div style={{ padding: '10px 12px', fontSize: '12px', color: DIALOG.dim }}>Nema rezultata za „{qfSearch}“</div>
                                    : filtered.map(sc => (
                                        <div key={sc.id}
                                          style={{ padding: '9px 12px', cursor: 'pointer', borderBottom: '0.5px solid ' + DIALOG.borderSoft, display: 'flex', flexDirection: 'column' as const, gap: '2px' }}
                                          onMouseDown={e => { e.preventDefault(); applyQuickFill(sc.id); setQfSearch(''); setQfOpen(false) }}>
                                          <span style={{ fontSize: '12px', fontWeight: '500', color: DIALOG.accent }}>{sc.icon} {sc.name}</span>
                                          <span style={{ fontSize: '10px', color: DIALOG.dim }}>{sc.pl_category}{sc.department ? ` · ${sc.department}` : ''}</span>
                                        </div>
                                      ))
                                })()}
                              </div>
                            )}
                            {savingTemplate ? (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '6px' }}>
                                <input autoFocus style={{ ...s.input, flex: 1, fontSize: '12px', padding: '6px 9px' }}
                                  placeholder="Naziv šablona…"
                                  value={templateName}
                                  onChange={e => setTemplateName(e.target.value)}
                                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveAsTemplate() } }} />
                                <button type="button" style={s.qfSaveBtn} onClick={saveAsTemplate}>Sačuvaj</button>
                                <button type="button" style={s.qfCancelBtn}
                                  onClick={() => { setSavingTemplate(false); setTemplateName('') }}>Otkaži</button>
                              </div>
                            ) : (
                              <button type="button" style={s.qfNewBtn}
                                title="Sačuvaj gornju klasifikaciju kao šablon, zajednički za sve"
                                onClick={() => setSavingTemplate(true)}>
                                + Sačuvaj ovu klasifikaciju kao šablon
                              </button>
                            )}
                          </div>
                        )}
                        <div style={s.row2}>
                          <div style={s.field}>
                            <label style={s.lbl}>P&L kategorija <span style={s.req}>*</span></label>
                            <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                            <SearchableSelect value={plCatId}
                              onChange={v => { const cat = plCategories.find(c => c.id === v); setPlCatId(v); setPlCatName(cat?.name || ''); setPlSubId(''); setPlSubName(''); touch('plCat') }}
                              options={expenseCategories.map(c => ({ value: c.id, label: c.name }))}
                              allLabel="Izaberite P&L kategoriju…" searchPlaceholder="Pretraga kategorija…"
                              style={{ ...pickerChrome, flex: 1, ...(fieldErr('plCat') ? pickerError : {}) }} />
                            <InlineCategoryAdd table="pl_categories"
                              currentCount={plCategories.length}
                              onAdded={item => { setPlCategories(prev => [...prev, { ...item, type: 'expense', sort_order: prev.length + 1 }]); setPlCatId(item.id); setPlCatName(item.name); setPlSubId(''); setPlSubName('') }} />
                            </div>
                            {fieldErr('plCat') && <span style={s.errorMsg}>{fieldErr('plCat')}</span>}
                          </div>
                          <div style={s.field}>
                            <label style={s.lbl}>Potkategorija</label>
                            <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                            <SearchableSelect value={plSubId}
                              onChange={v => { const sub = plSubcategories.find(s => s.id === v); setPlSubId(v); setPlSubName(sub?.name || '') }}
                              options={currentPlSubs.map(sub => ({ value: sub.id, label: sub.name }))}
                              allLabel="Izaberite potkategoriju…" searchPlaceholder="Pretraga potkategorija…"
                              disabled={!plCatId || currentPlSubs.length === 0}
                              style={{ ...pickerChrome, flex: 1 }} />
                            <InlineCategoryAdd table="pl_subcategories" parentId={plCatId} parentField="category_id"
                              currentCount={currentPlSubs.length} disabled={!plCatId}
                              onAdded={item => { setPlSubcategories(prev => [...prev, { ...item, category_id: plCatId, sort_order: prev.length + 1 }]); setPlSubId(item.id); setPlSubName(item.name) }} />
                            </div>
                          </div>
                        </div>
                        <div style={s.row2}>
                          <div style={s.field}>
                            <label style={s.lbl}>Sektor <span style={s.req}>*</span></label>
                            <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                            <SearchableSelect value={deptId}
                              onChange={v => { const dept = departments.find(d => d.id === v); setDeptId(v); setDeptName(dept?.name || ''); touch('dept') }}
                              options={departments.map(d => ({ value: d.id, label: d.name }))}
                              allLabel="Izaberite sektor…" searchPlaceholder="Pretraga sektora…"
                              style={{ ...pickerChrome, flex: 1, ...(fieldErr('dept') ? pickerError : {}) }} />
                            <InlineCategoryAdd table="departments"
                              currentCount={departments.length}
                              onAdded={item => { setDepartments(prev => [...prev, { ...item, sort_order: prev.length + 1 }]); setDeptId(item.id); setDeptName(item.name) }} />
                            </div>
                            {fieldErr('dept') && <span style={s.errorMsg}>{fieldErr('dept')}</span>}
                          </div>
                        </div>
                      </div>

                      {/* ── Project ── */}
                      {projectPanel}

                      {/* ── Cash Flow Classification ── */}
                      {cfPanel}
                    </>
                  )}

                  {directSubtype === 'revenue' && (
                    <>
                    {showsLegacyAdvance(transaction) && <div style={s.section}>
                      <label style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', cursor: 'pointer', fontSize: '12.5px' }}>
                        <input type="checkbox" checked={isAdvanceFlag}
                          onChange={e => { setIsAdvanceFlag(e.target.checked); touch('advance') }}
                          style={{ accentColor: DIALOG.accent, cursor: 'pointer', marginTop: '2px' }} />
                        <span>
                          <strong>Avans</strong> — primljen od investitora
                          <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '2px', lineHeight: 1.4 }}>
                            Obaveza, ne prihod: ne ulazi u bilans uspeha, mora biti na projektu, ne deli se i ne povezuje
                            sa fakturom. Situacije ga kasnije odbijaju kroz „Odbijeni avans”.
                          </div>
                        </span>
                      </label>
                      {fieldErr('advance') && <span style={s.errorMsg}>{fieldErr('advance')}</span>}
                    </div>}
                    {(() => {
                      const hint = doubleCountHint(
                        { type: txType, subtype: directSubtype, isAdvance: advance }, partnerId, openInvoices)
                      return hint ? (
                        <div style={{ ...s.infoBox, background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber, marginBottom: '12px', fontSize: '11.5px', lineHeight: 1.5 }}>
                          {hint}{' '}
                          <span style={{ textDecoration: 'underline', cursor: 'pointer', fontWeight: 600 }}
                            onClick={() => { setTxType('invoice_payment'); setIsRefund(false) }}>Prebaci na plaćanje fakture</span>
                        </div>
                      ) : null
                    })()}
                    <div style={s.section}>
                      <div style={s.sectionTitle}>Podaci o prihodu</div>
                      <div style={s.field}>
                        <label style={s.lbl}>Vrsta prihoda {!advance && <span style={s.req}>*</span>}</label>
                        <select style={{ ...s.select, ...(fieldErr('revStream') ? s.inputError : {}) }} value={revStream}
                          onChange={e => { setRevStream(e.target.value); touch('revStream') }} onBlur={() => touch('revStream')}>
                          <option value="">Izaberite vrstu prihoda…</option>
                          {REVENUE_STREAMS.map(r => <option key={r}>{r}</option>)}
                        </select>
                        {fieldErr('revStream') && <span style={s.errorMsg}>{fieldErr('revStream')}</span>}
                      </div>
                      {/* ── Is this a drawdown, and on which line? ──
                        *
                        * Asked as Bulk import asks it, on the loan stream
                        * alone (its `drawdownOf`). Only revolving lines -- an
                        * annuity is drawn once, by its schedule, and has no
                        * movements. Each shows what it has available on the
                        * row's date, this row's own drawdown not counted
                        * against it. */}
                      {revStream === REVENUE_STREAM.loans && revolvingLines.length > 0 && (
                        <div style={{ ...s.field, marginTop: '12px' }}>
                          <label style={s.lbl}>Povlačenje sa revolving linije</label>
                          <select style={s.select} value={drawdownCreditId}
                            onChange={e => setDrawdownCreditId(e.target.value)}>
                            <option value="">Nije povlačenje</option>
                            {revolvingLines.map(c => (
                              <option key={c.id} value={c.id}>{revolvingLineLabel(
                                { ...c, currency: c.currency || 'RSD' },
                                (lineMovements[c.id] || []).filter(m => !carriedOnOpen || m.id !== carriedOnOpen.id),
                                txDate)}</option>
                            ))}
                          </select>
                          <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '6px' }}>
                            {drawdownCreditId
                              ? 'Prihod se knjiži tačno kao i do sada; povlačenje se upisuje pored njega i povećava dug linije.'
                              : 'Izaberite liniju samo ako je novac povučen sa revolving linije.'}
                          </div>
                        </div>
                      )}
                    </div>
                    {projectPanel}
                    </>
                  )}

                  <div style={s.section}>
                    <div style={s.sectionTitle}>Oznake i napomena</div>
                    <div style={s.tagRow}>
                      {['Recurring', 'Prepayment', 'Accrual', 'Capital expenditure', 'Tax deductible', 'Reimbursable'].map(t => (
                        <span key={t} style={{ ...s.tag, ...(tags.includes(t) ? s.tagActive : {}) }} onClick={() => toggleTag(t)}>{TAG_LABEL[t] || t}</span>
                      ))}
                    </div>
                    <div style={{ marginTop: '10px' }}>
                      <label style={s.lbl}>Napomena</label>
                      <textarea style={{ ...s.textarea, marginTop: '4px' }} value={note} onChange={e => setNote(e.target.value)} placeholder="Dodatne napomene…" />
                    </div>
                  </div>
                </>
              )}
            </>
          )}

          {/* ── STEP 4 — Review ── */}
          {step === 4 && (
            <div style={s.section}>
              <div style={s.sectionTitle}>Pregled</div>
              {/* A PRINCIPAL REPAYMENT CLOSES NO INSTALMENT, so the summary
                * beside it cannot be written in instalments. Saying "Zatvara
                * se 0 rata" about the one payment that is not closing any is
                * a confident wrong sentence. */}
              {/* A drawdown is recorded BESIDE the revenue row, and said so here
                * as the repayment beside it is. */}
              {drawsOn && (
                <div style={{ ...s.infoBox, background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue, marginBottom: '14px', display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <span>🏦</span>
                  <div>
                    <div style={{ fontWeight: '500', marginBottom: '2px' }}>
                      Povlačenje sa linije: {lineName(drawsOn)}
                    </div>
                    <div style={{ fontSize: '11px', fontFamily: "'DM Mono',monospace" }}>
                      Upisuje jedno povlačenje na liniji, pored ovog prihoda.
                    </div>
                  </div>
                </div>
              )}
              {paysPrincipal ? (
                <div style={{ ...s.infoBox, background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue, marginBottom: '14px', display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <span>🏦</span>
                  <div>
                    <div style={{ fontWeight: '500', marginBottom: '2px' }}>
                      Povraćaj glavnice na liniji: {creditLabel(selectedCreditId)}
                    </div>
                    <div style={{ fontSize: '11px', fontFamily: "'DM Mono',monospace" }}>
                      Ceo iznos skida se sa duga linije. Nijedna rata se ne zatvara.
                    </div>
                  </div>
                </div>
              ) : txType === 'credit_payment' && selectedInstallmentIds.length > 0 && (
                <div style={{ ...s.infoBox, background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue, marginBottom: '14px', display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <span>🏦</span>
                  <div>
                    <div style={{ fontWeight: '500', marginBottom: '2px' }}>
                      Zatvara se {countOf(selectedInstallmentIds.length, 'rata', 'rate', 'rata')} kredita: {credits.find(c => c.id === selectedCreditId)?.name || '—'}
                    </div>
                    <div style={{ fontSize: '11px', fontFamily: "'DM Mono',monospace" }}>
                      Ukupno: {fmtMoney(creditSelectedTotal, creditCurrency || 'RSD')}
                    </div>
                  </div>
                </div>
              )}
              {/* WHAT A CHANGE OF TYPE LETS GO OF, said before it is pressed.
                * The invoices this payment closed go back to unpaid, and a
                * paired pass-through's partner goes back to unpaired. */}
              {[
                typeChangeReleaseNotice(txType, releasesAllLinks ? originalLinks.map(l => l.invoice_number) : []),
                typeChangePairNotice(txType, !!transaction?.pair_id && rowTable === 'passthrough'),
              ].filter((n): n is string => !!n).map(n => (
                <div key={n} style={{ ...s.releaseNotice, marginBottom: '14px' }}>{n}</div>
              ))}
              {/* A LINKED CREDIT PAYMENT IS REMOVED BEFORE ANYTHING IS
                * WRITTEN, whether it becomes another type or is posted again:
                * both halves are said, one line each, before it is pressed. */}
              {linkedPayment && !notOneEntry && (
                <div style={{ ...s.releaseNotice, marginBottom: '14px' }}>
                  <div>{linkedPaymentRemovesText({
                    rows: linkedPayment.legs.length,
                    instalments: linkedPayment.installmentIds.length,
                    revolvingRepayment: linkedPayment.revolvingRepayment,
                  })}</div>
                  <div>{`Upisuje se: ${TYPE_LABELS[txType]} od ${fmtMoney(parseFloat(amount), currency)}.`}</div>
                </div>
              )}
          {isValid ? (
                <div style={{ ...s.infoBox, marginBottom: '14px', display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <span>✅</span>
                  <div>
                    <div style={{ fontWeight: '500', marginBottom: '2px' }}>Sva polja su ispravna — spremno za knjiženje</div>
                    <div style={{ fontSize: '11px', opacity: 0.85 }}>{advance ? 'Avans: novac primljen, obaveza prema investitoru — bez uticaja na bilans uspeha.' : txType === 'direct' ? 'Ova transakcija direktno utiče na P&L.' : txType === 'passthrough' ? 'Bez uticaja na P&L. Samo novčani tok.' : txType === 'credit_payment' ? (paysPrincipal ? 'Upisuje jedno kretanje (povraćaj glavnice) na liniji i jednu P&L stavku glavnice.' : `Pravi P&L stavki: ${selectedInstallmentIds.length * 2} (glavnica i kamata po rati).`) : `Ova transakcija zatvara ${countOf(linkedInvoices.length, 'fakturu', 'fakture', 'faktura')}. Bez uticaja na P&L.`}</div>
                  </div>
                </div>
              ) : (
                <div style={{ ...s.validationBanner, marginBottom: '14px', position: 'relative' }}>
                  <span>⚠️</span>
                  <div>
                    <div style={{ fontWeight: '500', fontSize: '12px' }}>Nedostaju obavezna polja: {totalErrors}</div>
                    <div style={{ fontSize: '11px', marginTop: '2px' }}>{Object.values(errors).join(' · ')}</div>
                  </div>
                </div>
              )}
              {[
                { title: 'Podaci o transakciji', rows: [
                  ['Firma', companies.find(c => c.id === companyId)?.name || '—'],
                  ['Banka', banks.find(b => b.id === bankId)?.name || '—'],
                  ['Partner', showNewPartner ? newPartnerName : (partners.find(p => p.id === partnerId)?.name || partnerSearch || '—')],
                  ['Datum', txDate],
                  ['Tip', txType === 'invoice_payment' ? 'Plaćanje fakture' : txType === 'credit_payment' ? 'Otplata kredita' : txType === 'passthrough' ? 'Prolazna stavka' : advance ? `${ADVANCE_LABEL} (bez uticaja na bilans uspeha)` : bookAsRefund ? `Direktna (trošak) · ${REFUND_TAG}` : `Direktna (${directSubtype === 'revenue' ? 'prihod' : 'trošak'})`],
                  ...(advance ? [['Projekat', projectLabelById(projects, projectId)]] : []),
                ]},
                // The pair this save writes: the one on screen. A row moved in
                // from transactions has none.
                ...(txType === 'passthrough' ? [{ title: 'Uparivanje i status', rows: [
                  ['Par', chosenPair ? `${chosenPair.partners?.name || '—'} · ${chosenPair.transaction_date}`
                    : keepingUnreadPair ? 'Zadržava sačuvani par' : 'Nema — biće neuparena'],
                  ['Očekivani status', keepingUnreadPair ? 'Proverava se ponovo pri čuvanju'
                    : pairPreview === 'balanced' ? 'Usklađeno' : pairPreview === 'paired' ? 'Upareno (iznosi se razlikuju)' : 'Neupareno'],
                  // The old pass-through dialog's line, kept when it was removed.
                  ['Uticaj na P&L', 'Nema — samo novčani tok'],
                ]}] : []),
                ...(txType === 'invoice_payment' && linkedInvoices.length > 0 ? [{ title: 'Povezane fakture', rows: linkedInvoices.map(l => [`${l.partner_name} (${l.invoice_number})`, `raspoređeno ${formatMoney(l.allocated_own || 0, allocationCurrency(l))}`]) }] : []),
                ...(txType === 'direct' && directSubtype === 'expense' ? [{ title: 'P&L i vrsta troška', rows: [
                  ['P&L kategorija', plCatName || '—'],
                  ['Sektor', deptName || '—'],
                  ['Projekat', splitActive ? 'Po stavkama podele' : projectLabelById(projects, projectId)],
                  // What the save writes for a refund, whatever is held below.
                  ['Novčani tok', cfLabel(bookAsRefund ? REFUND_CASH_FLOW.cf_type : cfType)],
                ]}] : []),
                { title: 'Iznosi', rows: [
                  ['Originalni iznos', amount ? fmtMoney(parseFloat(amount), currency) : '—'],
                  ['Kurs', book.amounts ? `${fmtNum(book.amounts.exchange_rate, 4)} RSD/${currency} · EUR ${fmtNum(book.amounts.eur_rate, 4)} (${rateSource || 'ručno'})` : 'nije dostupno'],
                  // As they will be booked: a refund's two book figures carry
                  // its minus. The original amount above stays what was typed.
                  ['RSD (knjiženo)', book.amounts ? fmtMoney(bookAsRefund ? -amountRsd : amountRsd, 'RSD') : '—'],
                  ['EUR', book.amounts ? fmtMoney(bookAsRefund ? -amountEur : amountEur, 'EUR') : '—'],
                ]},
              ].map(sec => (
                <div key={sec.title} style={s.reviewSection}>
                  <div style={s.reviewTitle}>{sec.title}</div>
                  <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: '13px' }}>
                    {/* The browser inserts a tbody anyway; written out, React
                        builds the same tree the page shows. */}
                    <tbody>
                    {sec.rows.map(([k, v]) => (
                      <tr key={k}>
                        <td style={{ color: DIALOG.dim, padding: '5px 0', width: '45%', borderBottom: '0.5px solid ' + DIALOG.borderSoft }}>{k}</td>
                        <td style={{ fontWeight: '500', color: DIALOG.text, padding: '5px 0', borderBottom: '0.5px solid ' + DIALOG.borderSoft }}>{v}</td>
                      </tr>
                    ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={s.footer}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', color: DIALOG.dim }}>Korak {step} od 4</span>
            {totalErrors > 0 && Object.keys(touched).length > 0 && (
              <span style={{ fontSize: '11px', color: DIALOG.red, background: DIALOG.redFill, padding: '2px 8px', borderRadius: '20px' }}>
                Nedostaje polja: {totalErrors}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            {step > 1 && <button style={s.btnGhost} onClick={() => setStep(step - 1)}>Nazad</button>}
            {step < 4 && <button style={s.btnPrimary} onClick={() => { touchStep(step); setStep(step + 1) }}>Dalje</button>}
            {step === 4 && (
              <button
                style={{ ...s.btnPrimary, opacity: saving || heldOpen || whySplit || linksLoading ? 0.55 : 1 }}
                onClick={handlePost}
                disabled={saving || heldOpen || !!whySplit || linksLoading}
                title={whySplit || (linksLoading ? 'Učitavanje faktura koje ovo plaćanje zatvara…' : undefined)}>
                {heldOpen ? 'Transakcija je sačuvana' : saving ? 'Čuvanje…' : transaction ? 'Sačuvaj izmene' : 'Proknjiži transakciju'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  ...chrome,

  dialog: { background: DIALOG.panel, borderRadius: '16px', width: '800px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' },

  stepsBar: { display: 'flex', alignItems: 'center', padding: '0.75rem 1.5rem', borderBottom: '0.5px solid ' + DIALOG.border, gap: 0, overflowX: 'auto' },
  stepItem: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', padding: '4px 8px', borderRadius: '8px', whiteSpace: 'nowrap' as const },
  stepNum: { width: '22px', height: '22px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: '500', background: DIALOG.raised, color: DIALOG.dim, border: '0.5px solid ' + DIALOG.border, flexShrink: 0 },
  // The full `border`, not `borderColor`: `stepNum` sets the shorthand, and a
  // dot that loses its state on a step change would otherwise drop a longhand
  // out from under it (React warns, and the colour can stick). Same width and
  // style as `stepNum`, so each dot looks exactly as before.
  stepActive: { background: DIALOG.accent, color: DIALOG.onAccent, border: '0.5px solid ' + DIALOG.accent },
  stepDone: { background: DIALOG.accentFill, color: DIALOG.accent, border: '0.5px solid ' + DIALOG.accent },
  stepError: { background: DIALOG.redFill, color: DIALOG.red, border: '0.5px solid ' + DIALOG.red },
  stepLabel: { fontSize: '12px', color: DIALOG.dim },
  stepDiv: { width: '20px', height: '0.5px', background: DIALOG.border, flexShrink: 0 },
  validationBanner: { display: 'flex', alignItems: 'flex-start', gap: '10px', background: DIALOG.redFill, borderBottom: '0.5px solid ' + DIALOG.redSoft, padding: '10px 1.5rem', color: DIALOG.red },
  bannerClose: { background: 'none', border: 'none', fontSize: '18px', cursor: 'pointer', color: DIALOG.red, padding: '0', lineHeight: 1 },
  body: { padding: '1.5rem', overflowY: 'auto', flex: 1 },
  footer: { padding: '1rem 1.5rem', borderTop: '0.5px solid ' + DIALOG.border, display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: DIALOG.raised },
  section: { marginBottom: '1.5rem' },
  sectionTitle: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.08em', marginBottom: '10px', paddingBottom: '6px', borderBottom: '0.5px solid ' + DIALOG.border },
  row2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' },
  row3: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', marginBottom: '12px' },
  field: { display: 'flex', flexDirection: 'column' as const, gap: '4px', position: 'relative' as const },
  lbl: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.07em' },
  req: { color: DIALOG.red },
  qfNewBtn: {
    fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '5px 0',
    border: 'none', background: 'transparent', color: DIALOG.accent,
    cursor: 'pointer', marginTop: '4px', textAlign: 'left' as const,
  },
  qfSaveBtn: {
    fontFamily: 'system-ui,sans-serif', fontSize: '11.5px', padding: '6px 12px',
    border: 'none', borderRadius: '6px', background: DIALOG.accent,
    color: DIALOG.onAccent, fontWeight: '600', cursor: 'pointer', whiteSpace: 'nowrap' as const,
  },
  qfCancelBtn: {
    fontFamily: 'system-ui,sans-serif', fontSize: '11.5px', padding: '6px 10px',
    borderRadius: '6px', border: '0.5px solid ' + DIALOG.border,
    background: 'transparent', color: DIALOG.dim, cursor: 'pointer', whiteSpace: 'nowrap' as const,
  },
  select: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel, color: DIALOG.text, outline: 'none' },
  input: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel, color: DIALOG.text, outline: 'none' },
  inputError: { border: '1.5px solid ' + DIALOG.red, background: DIALOG.redFill },
  errorMsg: { fontSize: '11px', color: DIALOG.red, marginTop: '2px' },
  textarea: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel, color: DIALOG.text, outline: 'none', resize: 'vertical' as const, minHeight: '60px' },
  dropdown: { position: 'absolute' as const, top: '100%', left: 0, right: 0, background: DIALOG.panel, border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', zIndex: 100, boxShadow: '0 4px 12px var(--shade-a08)', marginTop: '2px' },
  dropdownItem: { padding: '8px 12px', fontSize: '13px', color: DIALOG.text, cursor: 'pointer', borderBottom: '0.5px solid ' + DIALOG.borderSoft },
  linkBtn: { background: 'none', border: 'none', color: DIALOG.accent, fontSize: '12px', cursor: 'pointer', padding: '4px 0', fontFamily: 'system-ui,sans-serif' },
  typeGrid: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' },
  typeCard: { border: '0.5px solid ' + DIALOG.border, borderRadius: '10px', padding: '16px', background: DIALOG.raised, cursor: 'pointer', textAlign: 'center' as const },
  typeCardPayment: { border: '2px solid ' + DIALOG.blue, background: DIALOG.blueFill },
  typeCardDirect: { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill },
  typeCardTitle: { fontSize: '13px', fontWeight: '600', color: DIALOG.text, marginBottom: '4px' },
  typeCardSub: { fontSize: '11px', color: DIALOG.dim, lineHeight: '1.4' },
  typeChip: { flex: 1, padding: '9px 12px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.raised, fontSize: '13px', cursor: 'pointer', textAlign: 'center' as const, fontWeight: '500', color: DIALOG.dim },
  typeChipExpense: { border: '2px solid ' + DIALOG.red, background: DIALOG.redFill, color: DIALOG.red },
  typeChipRevenue: { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill, color: DIALOG.accent },
  infoBox: { background: DIALOG.accentFill, border: '0.5px solid ' + DIALOG.accent, borderRadius: '8px', padding: '8px 12px', fontSize: '12px', color: DIALOG.accent },
  invoiceList: { display: 'flex', flexDirection: 'column' as const, gap: '6px', maxHeight: '240px', overflowY: 'auto' as const },
  invoiceRow: { display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel },
  invoiceRowLinked: { border: '1.5px solid ' + DIALOG.accent, background: DIALOG.accentFill },
  invNumBadge: { fontSize: '11px', color: DIALOG.dim, background: DIALOG.raised, padding: '1px 6px', borderRadius: '4px', fontFamily: 'monospace' },
  statusBadge: { fontSize: '10px', fontWeight: '500', padding: '1px 7px', borderRadius: '20px' },
  addBtn: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '5px 12px', border: '0.5px solid ' + DIALOG.accent, borderRadius: '6px', background: 'transparent', color: DIALOG.accent, cursor: 'pointer', whiteSpace: 'nowrap' as const },
  removeBtn: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '5px 12px', border: '0.5px solid ' + DIALOG.red, borderRadius: '6px', background: 'transparent', color: DIALOG.red, cursor: 'pointer', whiteSpace: 'nowrap' as const },
  allocRow: { display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', background: DIALOG.raised, borderRadius: '8px', marginBottom: '6px' },
  fxBox: {
    marginTop: '10px', padding: '10px 12px', borderRadius: '8px',
    borderWidth: '0.5px', borderStyle: 'solid', borderColor: DIALOG.border,
    background: DIALOG.raised,
  },
  fxHead: {
    display: 'flex', alignItems: 'flex-start', gap: '8px',
    fontSize: '12.5px', color: DIALOG.text, lineHeight: 1.5, cursor: 'pointer',
  },
  fxNote: { fontSize: '11px', color: DIALOG.dim, lineHeight: 1.5, marginTop: '6px' },
  detachBtn: {
    fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '6px 10px',
    borderRadius: '6px', border: '0.5px solid ' + DIALOG.border,
    background: 'transparent', color: DIALOG.dim, cursor: 'pointer', whiteSpace: 'nowrap' as const,
  },
  releaseNotice: {
    fontSize: '11.5px', lineHeight: 1.5, color: DIALOG.amber,
    background: DIALOG.amberFill, border: '0.5px solid ' + DIALOG.amber,
    borderRadius: '8px', padding: '9px 12px', marginBottom: '10px',
  },
  allocSummaryBox: { background: DIALOG.panel, border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', padding: '10px 14px', marginTop: '8px' },
  allocSummaryRow: { display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: DIALOG.dim, padding: '3px 0', borderBottom: '0.5px solid ' + DIALOG.borderSoft },
  allocGrid: { display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: '8px' },
  allocBtn: { border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', padding: '8px 6px', background: DIALOG.raised, cursor: 'pointer', textAlign: 'center' as const },
  allocBtnActive: { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill },
  allocBtnLabel: { fontSize: '11px', fontWeight: '500', color: DIALOG.text },
  allocBtnSub: { fontSize: '10px', color: DIALOG.dim, marginTop: '2px' },
  tagRow: { display: 'flex', flexWrap: 'wrap' as const, gap: '6px' },
  tag: { fontSize: '11px', padding: '4px 10px', borderRadius: '20px', border: '0.5px solid ' + DIALOG.border, background: DIALOG.raised, color: DIALOG.dim, cursor: 'pointer' },
  tagActive: { background: DIALOG.accentFill, borderColor: DIALOG.accent, color: DIALOG.accent },
  toggleRow: { display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 12px', background: DIALOG.raised, borderRadius: '8px', border: '0.5px solid ' + DIALOG.border, marginBottom: '8px' },
  toggleLabel: { fontSize: '13px', color: DIALOG.text, flex: 1 },
  toggle: { position: 'relative' as const, width: '36px', height: '20px', cursor: 'pointer', flexShrink: 0 },
  toggleSlider: { position: 'absolute' as const, inset: 0, borderRadius: '10px', transition: 'background 0.2s', display: 'block' },
  fetchBtn: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', padding: '8px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.raised, color: DIALOG.dim, cursor: 'pointer' },
  convRow: { display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: '12px', alignItems: 'center', marginTop: '12px', padding: '12px', background: DIALOG.raised, borderRadius: '8px' },
  convLabel: { fontSize: '11px', color: DIALOG.dim, marginBottom: '4px' },
  convVal: { fontSize: '16px', fontWeight: '500', color: DIALOG.text },
  reviewSection: { background: DIALOG.raised, borderRadius: '8px', padding: '12px', marginBottom: '10px' },
  reviewTitle: { fontSize: '11px', fontWeight: '500', color: DIALOG.dim, textTransform: 'uppercase' as const, letterSpacing: '0.07em', marginBottom: '8px' },
  btnGhost: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 16px', borderRadius: '8px', border: '0.5px solid ' + DIALOG.border, background: 'transparent', color: DIALOG.dim, cursor: 'pointer' },
  btnPrimary: { fontFamily: 'system-ui,sans-serif', fontSize: '13px', padding: '8px 16px', borderRadius: '8px', border: 'none', background: DIALOG.accent, color: DIALOG.onAccent, cursor: 'pointer', fontWeight: '500' },
}

// `SearchableSelect` paints its border with longhands so it can recolour just
// the edge when the list opens, and React warns about mixing those with the
// `border` shorthand on one element. So the shorthand is dropped here and the
// control keeps its own border, which is the same weight and colour.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const { border: _pickerBorder, ...pickerChrome } = s.select
/** The invalid state, in longhands for the same reason. */
const pickerError: React.CSSProperties = {
  borderWidth: '1.5px', borderStyle: 'solid', borderColor: DIALOG.red, background: DIALOG.redFill,
}
