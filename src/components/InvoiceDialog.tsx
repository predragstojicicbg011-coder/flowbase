import React, { useState, useEffect, useRef } from 'react'
import { supabase } from '../supabase'
import { matchesAmount } from '../services/amountSearch'
import { brand } from '../config/brand'
import { useCompanies } from '../contexts/CompaniesContext'
import { fetchScripts, saveScript, whyNotSavable } from '../services/quickFillStore'
import SplitEditor from './SplitEditor'
import {
  linesFrom, whySplitNotSavable, classificationFromSplit, splitProjectChange, type SplitLine, type SplitRow,
} from '../services/expenseSplit'
import ProjectSelect from './ProjectSelect'
import { useProjects } from '../contexts/ProjectsContext'
import { projectLabelById } from '../services/projects'
import { saveSplits, loadSplits } from '../services/saveSplits'
import InlineCategoryAdd from './InlineCategoryAdd'
import { bookAmountsAtRate, getBookRates, rateFor, type BookAmounts } from '../services/bookAmounts'
import PartnerDialog from './PartnerDialog'
import { DIALOG, chrome } from './dialogTheme'
import SearchableSelect from './SearchableSelect'
import { reallocateInvoiceLinks } from '../services/writeOrder'
import { allocateAcross } from '../services/multiLink'
import { isRefundRow } from '../services/refund'
import {
  chooseAccount, carriedAccountOf, defaultAccount, sameAccountNumber, accountSuffix, becomesPrimary, isDedicated,
} from '../services/partnerAccountChoice'
import { fmtLocal, fmtMoney, fmtNum } from '../utils/formatters'
import { fetchAllPartners } from '../services/allPartners'
import { identityFill, identityFillSentence, saveIdentityFill, fillFailureSentence, isFromDocument, type SefSupplier } from '../services/sef/supplierIdentity'
import { DOCUMENT_CURRENCIES } from '../services/bookAmounts'
import { REVENUE_STREAMS, streamForProjectKind } from '../services/revenueStreams'
import {
  advanceDeductionBook, projectAdvanceBalance, validateAdvanceDeduction,
  type AdvanceDeduction, type AdvanceReceipt,
} from '../services/revenue'
import { round2 } from '../services/bookAmounts'
import {
  REVENUE_KIND_LABEL, classificationProblem, revenueKindOf, type RevenueKind,
} from '../services/revenueClassification'
import { leaseMonthRent, type RentalLease } from '../services/revenuePlan'
import { isDuplicateRentError } from '../services/revenuePage'
import { countOf } from '../utils/plural'
import { useAuth } from '../contexts/AuthContext'
import { deleteConsequences, deleteInvoiceCascade, previewDelete, type DeletePreview } from '../services/invoiceDelete'
import { bankNameForAccount, formatAccount } from '../services/bankCodes'
import {
  DOCUMENT_TYPES, DOCUMENT_TYPE_LABEL, billTotal, creditProblem, defaultDocumentType, hasNoPl, invoiceNumberKey, scaleSplits, signProblem,
  type AdjustableBill, type DocumentType,
} from '../services/documentType'
import {
  coverageProblem, openAdvancesNotice, proformaOpen, proposeCoverage, proposeProformaUse, proposeUsage, usableProformasNotice, usageProblem,
  type AdvanceRef, type OpenAdvance, type PaidProforma, type UsableProforma,
} from '../services/advances'
import { linkDinars, overAllocationProblem, readHeldLinks } from '../services/paymentLeft'
import { toleranceFor } from '../services/settleInvoice'
import { instalmentPreview, spreadRefusal, spreadSummary, type PlanInstalment } from '../services/spreadPlan'
import { hasPostingTag } from '../services/payroll/partnerMatch'
import InstalmentTable from './InstalmentTable'
import {
  defaultIndexCurrency, indexCurrencyOptions, proposeIndexAmount, signedIndexAmount, todayLine, RATE_UNAVAILABLE,
  NO_INDEX_AMOUNT,
} from '../services/indexedInvoice'
import { NO_PL_DOCUMENTS } from '../services/indexedPayment'
import { indexRateOn, RateUnavailable } from '../services/indexRates'

/** Display labels for the stored tag keys; the keys stay as they are in the data. */
const TAG_LABEL: Record<string, string> = {
  Recurring: 'Ponavljajući', Prepayment: 'Unapred plaćeno', Accrual: 'Razgraničenje',
  'Capital expenditure': 'Kapitalni izdatak', 'Tax deductible': 'Poreski priznat', Reimbursable: 'Refundacija',
}

interface Props {
  onClose: () => void
  invoice?: any
  /**
   * The id of the invoice this dialog just created.
   *
   * Handed over rather than found again: a caller that looks up "the invoice
   * just written" by number links the wrong one as soon as two bills share a
   * number. It is awaited, so whatever the caller does finishes before the
   * dialog reports success -- but a failure in it is the caller's to show.
   * The invoice exists by then, and reading it as "not posted" would invite a
   * second click and a second invoice.
   */
  onSaved?: (invoiceId: string) => void | Promise<void>
  /** Lines shown above every step: what the person confirming should have
   *  read first, such as a proposed classification and the reason for it. */
  reviewNotes?: string[]
  /** Open as a credit note (knjižno odobrenje): its amount is NEGATIVE where
   *  a bill's must be greater than zero. The type can still be changed in the
   *  header. */
  creditNote?: boolean
  /** Documents of the source (a SEF invoice's PDF and attachments), offered
   *  from the header while booking it. */
  sourceDocuments?: { label: string; open: () => void }[]
  /** The other party as a SEF document names it (the supplier on a bill,
   *  the customer on an invoice we issued). A partner created from here is
   *  created with its PIB, registration number and address, and a partner
   *  the document is saved against is given the identifiers it lacks. */
  sefSupplier?: SefSupplier
  /** The P&L split lines a draft WITHOUT an id starts from: a duplicate's,
   *  which cannot be loaded by an id the draft does not have. Read once, when
   *  the dialog opens on the draft; a saved invoice loads its own. */
  initialSplits?: SplitRow[]
  /** Fetch the NBS rates for the draft's date as soon as the dialog opens,
   *  and again on each change of its date or currency, until a rate box is
   *  typed by hand: from then on that box keeps what was typed, and the other
   *  still follows. A fetch that fails empties the boxes it would have
   *  filled. For a duplicate, whose original rates are never carried over.
   *  Ignored for an edit. */
  fetchRateOnOpen?: boolean
}

interface ValidationErrors { [key: string]: string }

export default function InvoiceDialog({ onClose, invoice, onSaved, reviewNotes, creditNote, sourceDocuments, sefSupplier, initialSplits, fetchRateOnOpen }: Props) {
  const [docsOpen, setDocsOpen] = useState(false)
  // A draft handed in WITHOUT an id is a new invoice, as a SEF booking or a
  // duplicate is. Only a saved one is being edited, and the labels must not
  // say otherwise.
  const isEdit = !!invoice?.id
  const [step, setStep] = useState(1)
  const [saving, setSaving] = useState(false)
  /** The id of the invoice this dialog inserted, once it has. Post is disabled
   *  from then on: the invoice exists, a second press cannot undo whatever
   *  failed after the insert, and it can only add a second invoice that
   *  nothing will link or report. */
  const [insertedId, setInsertedId] = useState('')
  const [success, setSuccess] = useState(false)
  const [errors, setErrors] = useState<ValidationErrors>({})
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  const [showValidationSummary, setShowValidationSummary] = useState(false)
  /** What the database refused, shown to the owner instead of logged to a console they never open. */
  const [saveError, setSaveError] = useState('')
  // Deleting an existing revenue invoice and everything linked to it.
  const { canEdit: keepsBooks } = useAuth()
  const [delPreview, setDelPreview] = useState<DeletePreview | null>(null)
  const [delBusy, setDelBusy] = useState(false)
  const canDeleteInvoice = !!invoice?.id && invoice.type === 'revenue' && keepsBooks
  const askDelete = async () => {
    setDelBusy(true)
    try { setDelPreview(await previewDelete(supabase, invoice.id)); setSaveError('') }
    catch (e: any) { setSaveError(e?.message || 'Brisanje nije uspelo.') }
    finally { setDelBusy(false) }
  }
  const confirmDelete = async () => {
    setDelBusy(true)
    try { await deleteInvoiceCascade(supabase, invoice.id); onClose() }
    catch (e: any) { setSaveError(e?.message || 'Brisanje nije uspelo.'); setDelPreview(null) }
    finally { setDelBusy(false) }
  }

  const { companies, defaultCompany, showPicker } = useCompanies()
  const { projects } = useProjects()
  const [partners, setPartners] = useState<any[]>([])
  const [plCategories, setPlCategories] = useState<any[]>([])
  const [plSubcategories, setPlSubcategories] = useState<any[]>([])
  const [departments, setDepartments] = useState<any[]>([])
  const [directTransactions, setDirectTransactions] = useState<any[]>([])
  /** Direct transactions already in the books that this bill closes: one,
   *  or several (a bank's fees through the month). P&L stays on them. */
  const [linkedTxIds, setLinkedTxIds] = useState<string[]>([])
  const linkedTxId = linkedTxIds[0] || ''
  const [reconcileSearch, setReconcileSearch] = useState('')
  const [plImpact, setPlImpact] = useState(true)
  const [partnerAccounts, setPartnerAccounts] = useState<any[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState('')

  const [companyId, setCompanyId] = useState('')

  // One company: it is the company, and nobody is asked to choose it.
  useEffect(() => {
    if (!showPicker && defaultCompany) setCompanyId(prev => prev || defaultCompany.id)
  }, [showPicker, defaultCompany])
  const [partnerId, setPartnerId] = useState('')
  const [partnerSearch, setPartnerSearch] = useState('')
  const [newPartnerName, setNewPartnerName] = useState('') // eslint-disable-line
  const [showNewPartner, setShowNewPartner] = useState(false) // eslint-disable-line
  const [partnerDialogOpen, setPartnerDialogOpen] = useState(false)
  const [partnerDialogInitialName, setPartnerDialogInitialName] = useState('')
  /** A partner created in this dialog from the SEF document's party. */
  const [createdFromBillId, setCreatedFromBillId] = useState('')
  /** The fields a refused PIB fill left unwritten, said at the end of the
   *  banner ("upišite PIB u Partnerima"); null for any other failure. */
  const [fillRefused, setFillRefused] = useState<string | null>(null)
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().split('T')[0])
  const [dueDate, setDueDate] = useState('')
  const [invType, setInvType] = useState<'expense' | 'revenue'>('expense')
  const [plCatId, setPlCatId] = useState('')
  const [plCatName, setPlCatName] = useState('')
  const [plSubId, setPlSubId] = useState('')
  const [plSubName, setPlSubName] = useState('')
  const [deptId, setDeptId] = useState('')
  const [deptName, setDeptName] = useState('')
  const [revStream, setRevStream] = useState('')
  // Whether the user picked the stream themselves. Until they do, a revenue
  // invoice's stream follows its project's kind (a site bills progress, a
  // building rent) — see streamForProjectKind.
  const [revStreamChosen, setRevStreamChosen] = useState(false)
  // ── The advance this billing deducts (Odbijeni avans) ──────────────────
  // Typed in the invoice's currency. Only on a revenue invoice that is on
  // one project and not split (CHECK invoices_advance_deducted_check); the
  // project's advance balance comes from its is_advance receipts less what
  // its other billings already deducted (revenue.projectAdvanceBalance).
  const [advanceInput, setAdvanceInput] = useState('')
  const [projectAdvances, setProjectAdvances] = useState<AdvanceReceipt[]>([])
  const [projectDeductions, setProjectDeductions] = useState<AdvanceDeduction[]>([])
  // The site or building this bill belongs to; null is company overhead.
  // Null while the bill is split — the lines carry the projects then.
  const [projectId, setProjectId] = useState<string | null>(null)
  // A revenue invoice is a project, a lease or sales of services: chosen by
  // the person, null until then. For a lease, `serviceMonth` is `YYYY-MM`.
  const [revKind, setRevKind] = useState<RevenueKind | null>(null)
  const [leaseId, setLeaseId] = useState('')
  const [serviceMonth, setServiceMonth] = useState('')
  const [leases, setLeases] = useState<RentalLease[]>([])
  /** `leaseId|YYYY-MM` of the months of the loaded leases that already have a live invoice. */
  const [billedMonths, setBilledMonths] = useState<Set<string>>(new Set())
  const [deptSplit, setDeptSplit] = useState('none')
  const [note, setNote] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [accNum, setAccNum] = useState('')
  const [model, setModel] = useState('')
  const [refNum, setRefNum] = useState('')
  const [currency, setCurrency] = useState('')
  const [amount, setAmount] = useState('')
  /**
   * Bill, credit note or debit note. Until the person picks one it follows
   * the amount's sign (a minus is a credit note); once picked it stays.
   */
  const [docType, setDocType] = useState<DocumentType>(invoice?.document_type || (creditNote ? 'credit_note' : 'invoice'))
  const [docTypeChosen, setDocTypeChosen] = useState<boolean>(!!invoice?.document_type || !!creditNote)
  /** The bill a note adjusts; '' is a note not linked yet. */
  const [adjustsId, setAdjustsId] = useState<string>(invoice?.adjusts_invoice_id || '')
  /** The partner's bills a note can point to, from v_invoice_status. */
  const [baseBills, setBaseBills] = useState<any[]>([])
  /** The picked bill's split, to scale to this note's amount. */
  const [baseSplit, setBaseSplit] = useState<{ amount: number; lines: SplitLine[] } | null>(null)
  const isNote = docType === 'credit_note' || docType === 'debit_note'
  /** A proforma or an advance invoice: never in the P&L (20261021090000). */
  const noPl = hasNoPl(docType)
  /** An advance invoice paid before the books: no proforma. */
  const [priorPeriod, setPriorPeriod] = useState<boolean>(!!invoice?.prior_period)
  /** The partner's paid proformas an advance invoice can cover. */
  const [paidProformas, setPaidProformas] = useState<PaidProforma[]>([])
  /** How much of each proforma this advance invoice covers, as typed. */
  const [coverage, setCoverage] = useState<Record<string, string>>({})
  const [coverageTouched, setCoverageTouched] = useState(false)
  /** The links this document already has were read: only then may a save
   *  replace them (a save before they arrive would replace them with none). */
  const [coverageLoaded, setCoverageLoaded] = useState(!invoice?.id)
  const [usageLoaded, setUsageLoaded] = useState(!invoice?.id)
  /** A supplier's bill: the advance invoices with something left to use. */
  const [openAdvances, setOpenAdvances] = useState<OpenAdvance[]>([])
  /** A final invoice, either direction: the partner's paid proformas it can
   *  use directly, with no advance invoice in between (20261125100000). */
  const [usableProformas, setUsableProformas] = useState<UsableProforma[]>([])
  /** What ordinary payments already hold of this bill (v_invoice_status.paid_amount), when editing. */
  const [billPaid, setBillPaid] = useState(0)
  /** Its credit notes (v_invoice_status.adjustments, negative), when editing. */
  const [billAdj, setBillAdj] = useState(0)
  /** How much of each advance (or proforma) this final invoice uses, as typed. */
  const [usage, setUsage] = useState<Record<string, string>>({})
  const [usageTouched, setUsageTouched] = useState(false)
  /** Advance invoices from an earlier period, added from this final invoice
   *  (it names them; they are not in the books). Saved with it. */
  const [priorAdvances, setPriorAdvances] = useState<{ number: string; date: string | null; amount: number }[]>([])
  /** The advances a SEF final invoice names, and what they paid. */
  const advanceRefs: AdvanceRef[] = Array.isArray(invoice?.advance_refs) ? invoice.advance_refs : []
  const advanceUsedOnBill = Number(invoice?.advance_used) || 0
  /** A final invoice from SEF: it may not be posted without its advances. */
  const advancesRequired = docType === 'invoice' && advanceRefs.length > 0 && advanceUsedOnBill > 0
  /** An ordinary invoice, in either direction, that can use advances: a supplier's bill or ours to a customer. */
  const hasOldDeduction = invType === 'revenue' && Number(invoice?.advance_deducted) > 0
  // The old project advance (advance_deducted) and the advance chain are never
  // both on one invoice: the database refuses it.
  const isFinalBill = docType === 'invoice' && !hasOldDeduction
  // RSD per 1 unit of `currency`, and RSD per 1 EUR — fetched from NBS or
  // typed by hand. On a EUR invoice the two are the same number.
  const [exRate, setExRate] = useState('')
  const [eurRate, setEurRate] = useState('')
  const [isIndexed, setIsIndexed] = useState(false)
  // ── Vezano za stranu valutu (plan 2026-12-12) ──
  // The currency and the amount the bill is worth in it. The amount is
  // proposed from the invoice-date rate until a figure is typed or loaded;
  // `indexTyped` says which, so a proposal never lands over a person's figure.
  const [indexCurrency, setIndexCurrency] = useState('')
  const [indexAmount, setIndexAmount] = useState('')
  const indexTyped = useRef(false)
  /** The currency whose invoice-date rate could not be read: nothing is proposed. */
  const [indexRateMissing, setIndexRateMissing] = useState<string | null>(null)
  /** A proposal is on its way: the field is empty because it has not arrived, not because none can be made. */
  const [indexProposing, setIndexProposing] = useState(false)
  /** What the index amount is worth today, or that today's rate is missing. */
  const [indexToday, setIndexToday] = useState<{ value: number; rate: number } | 'missing' | null>(null)
  const indexRequest = useRef(0)
  const todayRequest = useRef(0)
  const [rateSource, setRateSource] = useState('')
  const [rateMissing, setRateMissing] = useState(false)
  const [fetchingRate, setFetchingRate] = useState(false)

  // Cash Flow Classification
  const [cfType, setCfType] = useState(invoice?.cf_type || '')
  const [cfFrequency, setCfFrequency] = useState(invoice?.cf_frequency || 'monthly')
  const [cfNextMonthEst, setCfNextMonthEst] = useState(invoice?.cf_next_month_est?.toString() || '')
  const [cfAccrualFrom, setCfAccrualFrom] = useState(invoice?.cf_accrual_from || '')
  const [cfAccrualTo, setCfAccrualTo] = useState(invoice?.cf_accrual_to || '')
  const [cfCapexMonths, setCfCapexMonths] = useState(invoice?.cf_capex_months?.toString() || '')
  const [cfReimbursableDate, setCfReimbursableDate] = useState(invoice?.cf_reimbursable_date || '')

  // ── Rasporedi trošak / Plaćanje na rate (20261212100000) ─────────────────
  //
  // Held here as typed, and written ONLY through set_invoice_spread and
  // set_invoice_plan after the bill itself is saved: a plain insert or update
  // naming one of these columns is refused (SPREAD_WRITER). A value not typed
  // yet follows its default: the first month the invoice month, the first due
  // date the due date (else the invoice date), the day of month the first due
  // date's day.
  const [spreadOn, setSpreadOn] = useState<boolean>(!!invoice?.spread_months)
  const [spreadMonths, setSpreadMonths] = useState<string>(invoice?.spread_months ? String(invoice.spread_months) : '12')
  const [spreadStart, setSpreadStart] = useState<string>((invoice?.spread_start || '').slice(0, 7))
  const [spreadStartTyped, setSpreadStartTyped] = useState<boolean>(!!invoice?.spread_start)
  const [planOn, setPlanOn] = useState<boolean>(!!invoice?.plan_count)
  const [planCount, setPlanCount] = useState<string>(invoice?.plan_count ? String(invoice.plan_count) : '12')
  const [planFirstDue, setPlanFirstDue] = useState<string>(invoice?.plan_first_due || '')
  const [planFirstDueTyped, setPlanFirstDueTyped] = useState<boolean>(!!invoice?.plan_first_due)
  const [planDay, setPlanDay] = useState<string>(invoice?.plan_day ? String(invoice.plan_day) : '')
  const [planDayTyped, setPlanDayTyped] = useState<boolean>(!!invoice?.plan_day)
  /** A saved bill's instalments as v_invoice_status reads them today
   *  (20261212110000): what each is, what of it is paid, where it stands. */
  const [savedPlan, setSavedPlan] = useState<PlanInstalment[]>([])
  useEffect(() => {
    setSavedPlan([])
    // Only a bill that has a plan has instalments to read.
    if (!invoice?.id || !invoice?.plan_count) return
    let cancelled = false
    const load = async () => {
      try {
        const { data, error } = await supabase.from('v_invoice_status')
          .select('plan_instalments').eq('id', invoice.id).limit(1)
        if (cancelled) return
        if (error) { console.warn('instalment plan load error:', error.message); return }
        const row = Array.isArray(data) ? data[0] : data
        setSavedPlan(Array.isArray(row?.plan_instalments) ? row.plan_instalments : [])
      } catch (e: any) {
        if (!cancelled) console.warn('instalment plan load error:', e?.message || String(e))
      }
    }
    load()
    return () => { cancelled = true }
  }, [invoice?.id, invoice?.plan_count])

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

  /**
   * The costs this one bill is made of, where it is more than one.
   *
   * Empty means what it has always meant: a single expense, classified by the
   * fields below. The split does not replace them — the bill still carries a
   * classification of its own, which is what every reader outside the P&L
   * uses — it says what the P&L should see INSTEAD.
   */
  const [splitLines, setSplitLines] = useState<SplitLine[]>([])

  useEffect(() => {
    // A draft has no id to load a split by: a duplicate hands its original's
    // lines in instead. Not a dependency: a parent re-rendering with a new
    // array must not wipe the lines being edited.
    if (!invoice?.id) { setSplitLines(initialSplits ? linesFrom(initialSplits, n => `line-${n}`) : []); return }
    let cancelled = false
    loadSplits(supabase, 'invoice', invoice.id).then(rows => {
      if (!cancelled) setSplitLines(linesFrom(rows as any, n => `line-${n}`))
    })
    return () => { cancelled = true }
  }, [invoice?.id]) // eslint-disable-line react-hooks/exhaustive-deps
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


  // The four stored columns, from the rates in hand (bookAmountsAtRate, so a
  // hand-typed rate is booked exactly like a fetched one). A missing rate is
  // an error to show, never a figure to guess.
  const book: { amounts: BookAmounts | null; error: string } = (() => {
    // A credit note is negative and is booked like any other figure.
    const a = parseFloat(amount)
    if (!currency || !Number.isFinite(a) || a === 0) return { amounts: null, error: '' }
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
  /** The bill as a split parent: its own figure and its book columns. */
  const splitParent = {
    amount: parseFloat(amount) || 0,
    currency: currency || undefined,
    exchange_rate: book.amounts?.exchange_rate ?? null,
    eur_rate: book.amounts?.eur_rate ?? null,
    amount_rsd: book.amounts?.amount_rsd ?? null,
    amount_eur: book.amounts?.amount_eur ?? null,
  }

  /**
   * Why the split cannot be posted, or null. Guards the button as well as
   * showing in the editor: a reader can reach step 4 without scrolling back,
   * and a bill posted with a split that does not add up is a P&L short by the
   * difference in one category and long in none.
   */
  const whySplit = whySplitNotSavable(splitParent, splitLines)

  const splitActive = splitLines.length > 0
  // A split revenue invoice is on no project of its own; its lines carry them.
  useEffect(() => {
    if (invType === 'revenue' && splitActive && revKind !== 'lease' && revKind !== 'project') setRevKind('project')
  }, [invType, splitActive, revKind])

  /** Lines changed in the editor: the project moves between the bill and
   *  its lines by one rule (splitProjectChange) — never on both at once. */
  const changeSplitLines = (next: SplitLine[]) => {
    const out = splitProjectChange(splitLines, next, projectId)
    setSplitLines(out.lines)
    setProjectId(out.parentProjectId)
  }

  /**
   * While a bill is split, its own classification is TAKEN from the split
   * rather than typed.
   *
   * It is still needed — the ledger lists it and the cash side reads it — but
   * two classifications on one screen, one of which the report ignores, is a
   * form that invites somebody to set the wrong one carefully. So the fields
   * below are filled from the biggest line and locked, and say so.
   */
  useEffect(() => {
    const from = classificationFromSplit(splitLines)
    if (!from) return
    setPlCatName(from.pl_category)
    setPlSubName(from.pl_subcategory)
    setDeptName(from.department)
    // The pickers are keyed by id, so the ids follow the names or the
    // controls would show nothing while the payload carried something.
    setPlCatId(plCategories.find(c => c.name === from.pl_category)?.id || '')
    setPlSubId(plSubcategories.find(c => c.name === from.pl_subcategory)?.id || '')
    setDeptId(departments.find(c => c.name === from.department)?.id || '')
  }, [splitLines, plCategories, plSubcategories, departments])

  const getPlSubs = (catId: string) => plSubcategories.filter(s => s.category_id === catId)
  const revenueStreams = REVENUE_STREAMS

  /** Whether this bill may deduct an advance at all. */
  const advanceEligible = invType === 'revenue' && revKind !== 'lease' && !splitActive && !!projectId && (parseFloat(amount) || 0) > 0
  /** The deduction as it will be saved, in the invoice's currency: 0 where not allowed. */
  const advanceOwn = advanceEligible ? round2(Math.max(0, parseFloat(advanceInput) || 0)) : 0
  /** The project's advance still to deduct, this bill's own old deduction left out. */
  const advanceBalance = projectId
    ? projectAdvanceBalance(projectId, projectAdvances, projectDeductions.filter(d => !invoice?.id || d.id !== invoice.id))
    : null
  /** What the investor is billed to pay: the amount less the advance. */
  const amountDue = round2((parseFloat(amount) || 0) - advanceOwn)
  /** The deduction's book figures at this invoice's rates, for the totals. */
  const advanceBook = (() => {
    if (!(advanceOwn > 0) || !book.amounts) return null
    try {
      return advanceDeductionBook(advanceOwn, { currency, exchange_rate: book.amounts.exchange_rate, eur_rate: book.amounts.eur_rate })
    } catch { return null }
  })()

  /** The bill this note adjusts, its notes counted without this one. */
  const baseBill: AdjustableBill | null = (() => {
    const b = isNote && adjustsId ? baseBills.find(x => x.id === adjustsId) : null
    if (!b) return null
    const own = invoice?.id && invoice?.adjusts_invoice_id === b.id ? Number(invoice.amount) || 0 : 0
    return {
      id: b.id, invoice_number: b.invoice_number, invoice_date: b.invoice_date,
      amount: Number(b.amount) || 0, adjustments: (Number(b.adjustments) || 0) - own,
      paid_amount: Number(b.paid_amount) || 0, currency: b.currency,
    }
  })()

  // A proforma or an advance invoice is stored with no P&L; turned into a
  // bill, it is in the P&L again (the person can still switch it off).
  const wasNoPl = useRef(noPl)
  useEffect(() => {
    if (wasNoPl.current && !noPl) setPlImpact(true)
    wasNoPl.current = noPl
  }, [noPl])

  // The type follows the sign until the person picks one.
  useEffect(() => {
    if (!docTypeChosen) setDocType(defaultDocumentType(parseFloat(amount)))
  }, [amount, docTypeChosen])

  // The partner's bills a note can point to: same company, partner and
  // direction, bills only (not other notes). Deleted ones are hidden by RLS.
  useEffect(() => {
    if (!isNote || !companyId || !partnerId) { setBaseBills([]); return }
    let cancelled = false
    supabase.from('v_invoice_status')
      .select('id, invoice_number, invoice_date, type, currency, amount, adjustments, paid_amount, amount_due, exchange_rate, eur_rate, pl_category, pl_subcategory, department, revenue_stream, project_id, pl_impact, cf_type')
      .eq('company_id', companyId).eq('partner_id', partnerId).eq('type', invType).eq('document_type', 'invoice')
      .order('invoice_date', { ascending: false }).limit(300)
      .then(({ data, error }: any) => {
        if (cancelled) return
        if (error) console.warn('base bills load error:', error.message)
        setBaseBills((data || []).filter((b: any) => b.id !== invoice?.id))
      })
    return () => { cancelled = true }
  }, [isNote, companyId, partnerId, invType]) // eslint-disable-line

  // A picked bill's split, scaled to this note's amount whenever it changes.
  useEffect(() => {
    if (!baseSplit) return
    const a = parseFloat(amount)
    if (!Number.isFinite(a) || a === 0) return
    setSplitLines(scaleSplits(baseSplit.lines.map(l => ({ ...l, amount: l.amount || 0 })), baseSplit.amount, a))
  }, [baseSplit, amount])

  /**
   * Link the note to a bill, and book it like the bill: classification,
   * project, P&L impact, cash-flow type, currency and rates, and the split
   * scaled to the note. Everything stays editable.
   */
  const pickBase = async (id: string) => {
    setAdjustsId(id)
    setBaseSplit(null)
    const b = baseBills.find(x => x.id === id)
    if (!b) return
    setPlCatName(b.pl_category || ''); setPlCatId(plCategories.find(c => c.name === b.pl_category)?.id || '')
    setPlSubName(b.pl_subcategory || ''); setPlSubId(plSubcategories.find(c => c.name === b.pl_subcategory)?.id || '')
    setDeptName(b.department || ''); setDeptId(departments.find(c => c.name === b.department)?.id || '')
    if (b.revenue_stream) { setRevStream(b.revenue_stream); setRevStreamChosen(true) }
    setProjectId(b.project_id ?? null)
    setPlImpact(b.pl_impact !== false)
    setCfType(b.cf_type || '')
    if (b.currency) setCurrency(b.currency)
    // A credit note is in its bill's figures; a debit note is a document of
    // its own, at its own date's rate (20261027090000).
    if (docType === 'credit_note') {
      if (b.exchange_rate != null) setExRate(String(b.exchange_rate))
      if (b.eur_rate != null) setEurRate(String(b.eur_rate))
      setRateSource('kurs osnovnog računa'); setRateMissing(false)
    }
    const rows = await loadSplits(supabase, 'invoice', id)
    if (rows.length > 0) setBaseSplit({ amount: Number(b.amount) || 0, lines: linesFrom(rows as any, n => `line-${n}`) })
    else setSplitLines([])
  }

  // A note from SEF names the bill it adjusts: that bill is proposed, once,
  // when the partner's bills arrive. No match leaves it unlinked.
  const [refProposed, setRefProposed] = useState(false)
  useEffect(() => {
    const ref = invoiceNumberKey(invoice?.billing_reference)
    if (refProposed || !ref || adjustsId || baseBills.length === 0) return
    setRefProposed(true)
    const match = baseBills.find(b => invoiceNumberKey(b.invoice_number) === ref)
    if (match) pickBase(match.id)
  }, [baseBills]) // eslint-disable-line

  // An advance invoice: the partner's proformas with something paid and not
  // yet covered (this invoice's own coverage counted back in when editing).
  useEffect(() => {
    if (docType !== 'advance_invoice' || !companyId || !partnerId) { setPaidProformas([]); return }
    let cancelled = false
    const load = async () => {
      const [{ data, error }, own] = await Promise.all([
        supabase.from('v_invoice_status')
          .select('id, invoice_number, invoice_date, currency, paid_amount, covered, used_directly')
          .eq('company_id', companyId).eq('partner_id', partnerId).eq('type', invType).eq('document_type', 'proforma')
          .order('invoice_date', { ascending: true }).limit(300),
        invoice?.id
          ? supabase.from('advance_coverage').select('proforma_id, amount').eq('advance_invoice_id', invoice.id)
          : Promise.resolve({ data: [] as any[] }),
      ])
      if (cancelled) return
      if (error) console.warn('proformas load error:', error.message)
      const mine = new Map<string, number>(((own as any).data || []).map((c: any) => [c.proforma_id, Number(c.amount) || 0]))
      const rows: PaidProforma[] = (data || []).map((r: any) => ({
        id: r.id, invoice_number: r.invoice_number, currency: r.currency,
        // What final invoices use of it directly is spoken for as well.
        paid: Number(r.paid_amount) || 0,
        covered: (Number(r.covered) || 0) + (Number(r.used_directly) || 0) - (mine.get(r.id) || 0),
      })).filter((r: PaidProforma) => r.paid - r.covered > 0.005)
      setPaidProformas(rows)
      setCoverageLoaded(true)
      if (mine.size > 0) {
        setCoverage(Object.fromEntries(Array.from(mine.entries()).map(([k, v]) => [k, String(v)])))
        setCoverageTouched(true)
      }
    }
    load()
    return () => { cancelled = true }
  }, [docType, companyId, partnerId, invType]) // eslint-disable-line

  // Until the person types, the coverage follows the amount: the proforma the
  // advance invoice names first, then the oldest.
  useEffect(() => {
    if (docType !== 'advance_invoice' || coverageTouched || priorPeriod) return
    const a = parseFloat(amount)
    if (!(a > 0) || paidProformas.length === 0) return
    const hints: string[] = Array.isArray(invoice?.proforma_hints) ? invoice.proforma_hints : []
    const proposal = proposeCoverage(a, paidProformas, hints)
    setCoverage(Object.fromEntries(proposal.map(p => [p.proformaId, String(p.amount)])))
  }, [docType, amount, paidProformas, coverageTouched, priorPeriod]) // eslint-disable-line

  // A final invoice: the partner's advance invoices with something left, and
  // its paid proformas with something neither covered nor used (this bill's
  // own usage counted back in when editing).
  useEffect(() => {
    if (!isFinalBill || !companyId || !partnerId) { setOpenAdvances([]); setUsableProformas([]); return }
    let cancelled = false
    const load = async () => {
      const [{ data, error }, own, pf, held] = await Promise.all([
        supabase.from('v_invoice_status')
          .select('id, invoice_number, invoice_date, currency, amount, advance_open')
          .eq('company_id', companyId).eq('partner_id', partnerId).eq('type', invType).eq('document_type', 'advance_invoice')
          .order('invoice_date', { ascending: true }).limit(300),
        invoice?.id
          ? supabase.from('advance_usage').select('advance_invoice_id, amount').eq('final_invoice_id', invoice.id)
          : Promise.resolve({ data: [] as any[] }),
        supabase.from('v_invoice_status')
          .select('id, invoice_number, invoice_date, currency, paid_amount, covered, used_directly')
          .eq('company_id', companyId).eq('partner_id', partnerId).eq('type', invType).eq('document_type', 'proforma')
          .order('invoice_date', { ascending: true }).limit(300),
        invoice?.id
          ? supabase.from('v_invoice_status').select('paid_amount, adjustments').eq('id', invoice.id).limit(1)
          : Promise.resolve({ data: null as any }),
      ])
      if (cancelled) return
      if (error) console.warn('advances load error:', error.message)
      const heldRow = (held as any)?.data
      const heldOne = Array.isArray(heldRow) ? heldRow[0] : heldRow
      setBillPaid(Number(heldOne?.paid_amount) || 0)
      setBillAdj(Number(heldOne?.adjustments) || 0)
      if ((pf as any)?.error) console.warn('proformas load error:', (pf as any).error.message)
      const mine = new Map<string, number>(((own as any).data || []).map((u: any) => [u.advance_invoice_id, Number(u.amount) || 0]))
      setOpenAdvances((data || []).map((r: any) => ({
        id: r.id, invoice_number: r.invoice_number, invoice_date: r.invoice_date, currency: r.currency,
        amount: Number(r.amount) || 0, open: (Number(r.advance_open) || 0) + (mine.get(r.id) || 0),
      })).filter((a: OpenAdvance) => a.open > 0.005))
      setUsableProformas(((((pf as any)?.data) || []) as any[]).map(r => ({
        id: r.id, invoice_number: r.invoice_number, invoice_date: r.invoice_date, currency: r.currency,
        paid: Number(r.paid_amount) || 0, open: Math.round((proformaOpen(r) + (mine.get(r.id) || 0)) * 100) / 100,
      })).filter((p: UsableProforma) => p.open > 0.005))
      setUsageLoaded(true)
      if (mine.size > 0) {
        setUsage(Object.fromEntries(Array.from(mine.entries()).map(([k, v]) => [k, String(v)])))
        setUsageTouched(true)
      }
    }
    load()
    return () => { cancelled = true }
  }, [isFinalBill, companyId, partnerId, invType]) // eslint-disable-line

  /** What the bill's named advances come to against what is booked. */
  const usageProposal = advancesRequired ? proposeUsage(advanceRefs, advanceUsedOnBill, openAdvances) : null
  /** Named advances still missing: not booked and not added from an earlier period. */
  const missingAdvances = (usageProposal?.missing || [])
    .filter(m => !priorAdvances.some(pa => invoiceNumberKey(pa.number) === invoiceNumberKey(m.number)))

  // Until the person types, a SEF final invoice's advances are filled in.
  useEffect(() => {
    if (!usageProposal || usageTouched) return
    setUsage(Object.fromEntries(usageProposal.usage.map(u => [u.advanceId, String(u.amount)])))
  }, [openAdvances, usageTouched]) // eslint-disable-line

  /** The paid proformas this bill can use: the partner's, in the bill's currency. */
  const billProformas = isFinalBill
    ? usableProformas.filter(p => !currency || (p.currency || 'RSD') === currency)
    : []

  // Until the person types, a NEW bill with exactly ONE paid proforma to use
  // is closed by it: what the bill still owes (its amount with its credit
  // notes, less what payments hold), up to what is left of the proforma. Not
  // where SEF names advance invoices (those are filled above), not where the
  // bill is being linked to transactions that pay it, and not where it
  // deducts the old project advance (the database refuses both on one
  // invoice). An existing bill opened for editing lists its usable proformas
  // and fills nothing: an old bill was paid some other way, or on purpose not
  // at all, and opening it must not change that (fix round 1).
  useEffect(() => {
    if (!isFinalBill || usageTouched || advancesRequired || invoice?.id) return
    const proposal = linkedTxIds.length > 0 || advanceOwn > 0 ? null
      : proposeProformaUse((parseFloat(amount) || 0) + billAdj, billPaid, billProformas)
    setUsage(proposal ? { [proposal.proformaId]: String(proposal.amount) } : {})
  }, [usableProformas, billPaid, billAdj, amount, currency, usageTouched, isFinalBill, linkedTxIds.length, advanceOwn]) // eslint-disable-line

  /** Add a named advance from an earlier period, sized by what the bill says it paid. */
  const addPriorAdvance = (ref: AdvanceRef) => {
    const already = priorAdvances.reduce((sum, a) => sum + a.amount, 0)
    const share = ref.amount ?? Math.max(0, Math.round(((usageProposal?.left || 0) - already) * 100) / 100)
    setPriorAdvances(prev => [...prev, { number: ref.number, date: ref.date, amount: share }])
    touch('advances')
  }

  /** The usage as it will be saved: booked advances and paid proformas with an amount. */
  const usageRows: { a: { id: string; open: number }; amount: number; kind: 'advance_invoice' | 'proforma' }[] = isFinalBill
    ? [
        ...openAdvances.map(a => ({ a, kind: 'advance_invoice' as const })),
        ...billProformas.map(a => ({ a, kind: 'proforma' as const })),
      ]
        .map(r => ({ ...r, amount: parseFloat((usage[r.a.id] || '').replace(',', '.')) || 0 }))
        .filter(r => r.amount > 0)
    : []

  /** The coverage as it will be saved: proformas with an amount. */
  const coverageRows = docType === 'advance_invoice' && !priorPeriod
    ? paidProformas
        .map(p => ({ p, amount: parseFloat((coverage[p.id] || '').replace(',', '.')) || 0 }))
        .filter(r => r.amount > 0)
    : []

  /** Raspored i rate are offered on a supplier's own bill only: not on a
   *  note, a proforma, an advance, a payroll row (it carries its posting's
   *  tag, see hasPostingTag) or a row of another invoice. The database
   *  refuses the same (SPREAD_NOT_A_BILL, SPREAD_PAYROLL and kin). */
  const spreadPlanOffered = invType === 'expense' && docType === 'invoice' && !noPl
    && !hasPostingTag(invoice?.note) && !invoice?.parent_invoice_id
  const spreading = spreadPlanOffered && spreadOn
  const planning = spreadPlanOffered && planOn
  /** The saved bill already has a spread / a plan: a save that stops before
   *  set_invoice_spread / set_invoice_plan leaves it as it was. */
  const hadSpread = isEdit && !!invoice?.spread_months
  const hadPlan = isEdit && !!invoice?.plan_count
  // A bill with a spread or a plan keeps its type and document type: the
  // database refuses the change (SPREAD_TYPE_LOCKED, 20261212100000), as its
  // months and instalments are a supplier bill's. Turned off and saved, the
  // bill can change its type again.
  const typeLocked = hadSpread || hadPlan
  const typeLockedWhy = typeLocked
    ? 'Faktura ima raspoređen trošak ili plaćanje na rate, pa joj se ne menja ni smer ni vrsta dokumenta. Prvo isključite „Rasporedi trošak“ i „Plaćanje na rate“.'
    : undefined
  /** What a save that stops before the spread and the plan did not do. A new
   *  spread or plan was not set; one the bill already had was not changed,
   *  and that covers turning it off. Empty when neither is touched. */
  const spreadPlanNotSaved = (): string => {
    const spreadNew = spreading && !hadSpread
    const planNew = planning && !hadPlan
    if (spreadNew && planNew) return 'Raspored troška i plan rata nisu postavljeni.'
    return [
      hadSpread ? 'Izmena rasporeda troška nije sačuvana.' : spreadNew ? 'Raspored troška nije postavljen.' : '',
      hadPlan ? 'Izmena plana rata nije sačuvana.' : planNew ? 'Plan rata nije postavljen.' : '',
    ].filter(Boolean).join(' ')
  }
  const spreadN = Number(spreadMonths)
  const spreadStartMonth = spreadStartTyped ? spreadStart : (invoiceDate || '').slice(0, 7)
  const planN = Number(planCount)
  const planFirst = planFirstDueTyped ? planFirstDue : (dueDate || invoiceDate || '')
  const planDayN = planDayTyped ? (planDay.trim() === '' ? NaN : Number(planDay))
    : (planFirst.length >= 10 ? Number(planFirst.slice(8, 10)) : NaN)
  const isCount = (n: number) => Number.isInteger(n) && n >= 2 && n <= 120
  /** The bill's books as the save will write them: both cut like its own
   *  amount (SPREAD_NO_BOOK / PLAN_NO_BOOK, and each book's size). */
  const spreadBooks = { rsd: book.amounts?.amount_rsd ?? null, eur: book.amounts?.amount_eur ?? null }
  /** Why the spread cannot be saved, or null. */
  const spreadProblem = (): string | null => {
    if (!spreading) return null
    if (!isCount(spreadN)) return 'Trošak se raspoređuje na 2 do 120 meseci.'
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(spreadStartMonth)) return 'Izaberite mesec od kog počinje raspored.'
    const a = parseFloat(amount)
    return Number.isFinite(a) && a !== 0 ? spreadRefusal(a, spreadN, 'spread', spreadBooks) : null
  }
  const planProblem = (): string | null => {
    if (!planning) return null
    if (!isCount(planN)) return 'Plan ima 2 do 120 rata.'
    if (!/^\d{4}-\d{2}-\d{2}$/.test(planFirst)) return 'Izaberite datum dospeća prve rate.'
    if (!Number.isInteger(planDayN) || planDayN < 1 || planDayN > 31) return 'Dan u mesecu je od 1 do 31.'
    const a = parseFloat(amount)
    return Number.isFinite(a) && a !== 0 ? spreadRefusal(a, planN, 'plan', spreadBooks) : null
  }

  const runValidation = () => {
    const e: ValidationErrors = {}
    if (!companyId) e.companyId = 'Firma je obavezna'
    if (!currency) e.currency = 'Valuta je obavezna'
    if (!invoiceDate) e.invoiceDate = 'Datum fakture je obavezan'
    if (!partnerId && !(showNewPartner && newPartnerName.trim())) e.partnerId = 'Partner je obavezan'
    // The sign follows the document type: a credit note is negative by
    // design, a bill and a debit note are positive. The database holds the
    // same rule (invoices_adjustment_rules).
    if (isNote) {
      const why = signProblem(docType, parseFloat(amount) || 0)
      if (why) e.amount = why
      else if (baseBill) {
        const over = creditProblem(parseFloat(amount), baseBill)
        if (over) e.amount = over
        if (currency && baseBill.currency && currency !== baseBill.currency)
          e.currency = `Valuta mora biti ista kao na računu ${baseBill.invoice_number || ''} (${baseBill.currency})`
      }
    } else if (!amount || parseFloat(amount) <= 0) e.amount = 'Iznos mora biti veći od 0'
    if (currency && parseFloat(amount) && !book.amounts) e.exRate = book.error || 'Kurs je obavezan'
    if (docType === 'advance_invoice' && coverageRows.length > 0) {
      const total = Math.round(coverageRows.reduce((sum, r) => sum + r.amount, 0) * 100) / 100
      const a = parseFloat(amount) || 0
      const over = coverageRows.find(r => r.amount > r.p.paid - r.p.covered + 0.005)
      if (over || total > a + 0.005) e.coverage = coverageProblem(a, coverageRows.map(r => r.p)) || `Pokriće (${fmtNum(total)}) je veće od avansnog računa (${fmtNum(a)}).`
      else if (Math.abs(total - a) > 0.005) e.coverage = coverageProblem(a, coverageRows.map(r => r.p))
        || `Zbir pokrića (${fmtNum(total)}) nije jednak avansnom računu (${fmtNum(a)}).`
    }
    if (isFinalBill && (usageRows.length > 0 || priorAdvances.length > 0 || advancesRequired)) {
      // What SEF says was paid by advance is advance invoices only: a proforma
      // used directly is the rest of the bill, paid ahead.
      const total = Math.round((usageRows.filter(r => r.kind === 'advance_invoice').reduce((sum, r) => sum + r.amount, 0)
        + priorAdvances.reduce((sum, a) => sum + a.amount, 0)) * 100) / 100
      // What payments will hold once it is saved: the transactions being
      // linked now (they replace its links), or the links it has.
      const paidAfter = linkedTxIds.length > 0 ? (linkPreview?.covered ?? 0) : billPaid
      const owes = (parseFloat(amount) || 0) + billAdj
      const why = usageProblem(owes, [
        ...usageRows.map(r => ({ amount: r.amount, open: r.a.open, kind: r.kind })),
        ...priorAdvances.map(a => ({ amount: a.amount, open: a.amount })),
      ], paidAfter, toleranceFor(parseFloat(amount) || 0, book.amounts?.amount_rsd ?? null))
      if (missingAdvances.length > 0) {
        e.advances = `${invType === 'revenue' ? 'Konačna faktura' : 'Konačni račun'} navodi avansni račun ${missingAdvances.map(m => m.number).join(', ')} koji nije u knjigama.`
      } else if (why) {
        e.advances = why
      } else if (advancesRequired && Math.abs(total - advanceUsedOnBill) > 0.005) {
        e.advances = `Račun kaže da je avansom plaćeno ${fmtNum(advanceUsedOnBill)}, a vezano je ${fmtNum(total)}. Bez veze sa avansom konačni račun se ne knjiži.`
      }
    }
    if (invType === 'expense' && plImpact && !noPl && !linkedTxId) {
      // A split bill is classified by its lines, and the fields below are
      // filled from them. Demanding them again would refuse a bill that is
      // fully classified, which is how a correct entry comes to look wrong.
      if (!plCatId && !splitActive) e.plCat = 'P&L kategorija je obavezna'
      if (!deptId && !splitActive) e.dept = 'Sektor je obavezan'
    }
    if (invType === 'revenue' && !noPl && !revStream) e.revStream = 'Vrsta prihoda je obavezna'
    if (invType === 'revenue') {
      const why = classificationProblem(
        { kind: revKind, projectId, leaseId: leaseId || null, serviceMonth: serviceMonth || null, split: splitActive }, docType)
      if (why) e.classification = why
    }
    if (advanceOwn > 0) {
      const why = validateAdvanceDeduction({
        invoice: {
          id: invoice?.id, type: invType, project_id: projectId, amount: parseFloat(amount) || 0,
          currency: currency || 'RSD',
          exchange_rate: book.amounts?.exchange_rate ?? null, eur_rate: book.amounts?.eur_rate ?? null,
        },
        advanceDeducted: advanceOwn,
        advances: projectAdvances,
        deductions: projectDeductions,
      })
      if (why) e.advance = why
    }
    const whySpread = spreadProblem()
    if (whySpread) e.spread = whySpread
    const whyPlan = planProblem()
    if (whyPlan) e.plan = whyPlan
    return e
  }

  useEffect(() => {
    setErrors(runValidation())
  }, [companyId, currency, invoiceDate, partnerId, newPartnerName, showNewPartner, invType, plCatId, deptId, revStream, amount, exRate, eurRate, plImpact, linkedTxId, advanceInput, projectId, splitLines, projectAdvances, projectDeductions, docType, adjustsId, baseBills, coverage, paidProformas, priorPeriod, usage, openAdvances, usableProformas, priorAdvances, revKind, leaseId, serviceMonth, linkedTxIds, billPaid, billAdj, directTransactions, dueDate, spreadOn, spreadMonths, spreadStart, spreadStartTyped, planOn, planCount, planFirstDue, planFirstDueTyped, planDay, planDayTyped]) // eslint-disable-line

  useEffect(() => {
    const load = async () => {
      const [
        part,
        { data: plCat }, { data: plSub },
        { data: dept },
      ] = await Promise.all([
        fetchAllPartners(supabase),
        supabase.from('pl_categories').select('id,name,type,sort_order').order('sort_order'),
        supabase.from('pl_subcategories').select('id,name,category_id,sort_order').order('sort_order'),
        supabase.from('departments').select('id,name,sort_order').order('sort_order'),
      ])
      if (part) setPartners(part)
      if (plCat) setPlCategories(plCat)
      if (plSub) setPlSubcategories(plSub)
      if (dept) setDepartments(dept)
    }
    load()
  }, [])

  // The project's advances and the billings that already deduct them, read
  // whenever the project of a revenue invoice changes.
  useEffect(() => {
    if (invType !== 'revenue' || !projectId) { setProjectAdvances([]); setProjectDeductions([]); return }
    let cancelled = false
    const load = async () => {
      const [adv, ded] = await Promise.all([
        supabase.from('transactions')
          .select('id, project_id, currency, amount, amount_rsd, amount_eur, status, deleted_at')
          .eq('project_id', projectId).eq('is_advance', true),
        supabase.from('invoices')
          .select('id, project_id, currency, advance_deducted, advance_deducted_rsd, advance_deducted_eur, deleted_at')
          .eq('project_id', projectId).gt('advance_deducted', 0),
      ])
      if (cancelled) return
      if (adv.error || ded.error) console.warn('advance balance load error:', (adv.error || ded.error)?.message)
      setProjectAdvances((adv.data || []) as AdvanceReceipt[])
      setProjectDeductions((ded.data || []) as AdvanceDeduction[])
    }
    load()
    return () => { cancelled = true }
  }, [invType, projectId])

  // The company's active leases, for the Zakup choice, and which of their
  // months already have a live invoice (the database refuses a second one).
  useEffect(() => {
    if (invType !== 'revenue' || !companyId) { setLeases([]); setBilledMonths(new Set()); return }
    let cancelled = false
    const load = async () => {
      try {
        const { data, error } = await supabase.from('rental_leases')
          .select('id, company_id, project_id, tenant_partner_id, monthly_rent, currency, start_date, end_date, invoice_day, payment_days, active')
          .eq('company_id', companyId).eq('active', true)
        if (cancelled) return
        if (error) throw error
        const list = (data || []) as RentalLease[]
        setLeases(list)
        if (list.length === 0) { setBilledMonths(new Set()); return }
        const { data: billed, error: billedErr } = await supabase.from('invoices')
          .select('lease_id, service_month').in('lease_id', list.map(l => l.id)).is('deleted_at', null)
        if (cancelled) return
        if (billedErr) throw billedErr
        setBilledMonths(new Set((billed || []).map((b: any) => `${b.lease_id}|${String(b.service_month || '').slice(0, 7)}`)))
      } catch (e: any) {
        if (!cancelled) console.warn('lease load error:', e?.message || e)
      }
    }
    load()
    return () => { cancelled = true }
  }, [invType, companyId])

  // A revenue invoice's stream follows its project's kind until the user
  // picks one: 'Građevinske situacije' on a construction site, 'Zakup' on a
  // rental building.
  useEffect(() => {
    if (invType !== 'revenue' || revStreamChosen || !projectId) return
    const kind = projects.find(p => p.id === projectId)?.kind
    const stream = streamForProjectKind(kind)
    if (stream && stream !== revStream) setRevStream(stream)
  }, [invType, projectId, projects, revStreamChosen]) // eslint-disable-line

  useEffect(() => {
    if (!companyId) return
    const load = async () => {
      const { data, error } = await supabase
        .from('transactions')
        .select('id, type, tx_subtype, transaction_date, is_advance, amount, amount_rsd, amount_eur, currency, pl_category, pl_subcategory, department, revenue_stream, project_id, dept_split_type, tags, note, exchange_rate, eur_rate, is_indexed, banks(id,name), partners(id,name)')
        .eq('company_id', companyId).eq('type', 'direct').eq('status', 'posted')
        .order('transaction_date', { ascending: false }).limit(150)
      if (error) console.error('transactions load error:', error)
      // An advance carries no P&L and is never an invoice's payment: a
      // billing uses it through advance_deducted only.
      if (data) setDirectTransactions(data.filter((t: any) => !t.is_advance))
    }
    load()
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
      const { data } = await supabase.from('partner_accounts').select('*')
        .eq('partner_id', partnerId).eq('currency', 'RSD').order('is_primary', { ascending: false })
      // A second partner picked before the first resolved would otherwise
      // land its accounts on top of the right ones.
      if (cancelled) return
      const accounts = data || []
      setPartnerAccounts(accounts)

      // What the bill ALREADY says — and only where this is the bill's own
      // partner. Picking a different supplier mid-edit means the old account
      // belongs to somebody else, and the new one's default is then right.
      const carried = carriedAccountOf(invoice, partnerId)

      const chosen = chooseAccount(accounts, carried)
      if (chosen) {
        setSelectedAccountId(chosen.accountId)
        setAccNum(chosen.accountNumber)
        setModel(chosen.model)
      } else if (!carried) {
        const partner = partners.find(p => p.id === partnerId)
        if (partner?.account_number && accounts.length === 0) setAccNum(partner.account_number)
        if (partner?.model) setModel(partner.model)
      }

      // The reference number is a default for a bill that has none, and this
      // resolves long after the closure was made — so it is read from the
      // current value rather than from a `refNum` captured when the partner
      // changed, which is how a stale empty string overwrites a typed one.
      if (!carried) {
        const fallback = defaultAccount(accounts)
        if (fallback?.reference_number) {
          setRefNum(prev => prev || fallback.reference_number || '')
        }
      }
    }
    load()
    return () => { cancelled = true }
  }, [partnerId, invoice]) // eslint-disable-line

  useEffect(() => {
    if (invoiceNumber && !linkedTxId) setRefNum(invoiceNumber)
  }, [invoiceNumber]) // eslint-disable-line

  // The bill names an account the partner does not have saved: it can be
  // saved from here, in full form and with its bank (the obvious next step).
  const [accountSaved, setAccountSaved] = useState('')
  const savingAccount = useRef(false)
  const accountIsNew = !!partnerId && accNum.trim() !== ''
    && !partnerAccounts.some(a => sameAccountNumber(a.account_number, accNum))
  const saveAccountToPartner = async () => {
    if (savingAccount.current) return
    savingAccount.current = true
    const row = {
      partner_id: partnerId, account_number: formatAccount(accNum), bank_name: bankNameForAccount(accNum),
      currency: 'RSD', is_primary: becomesPrimary(partnerAccounts.filter(a => !isDedicated(a)).length, false),
    }
    const { data, error } = await supabase.from('partner_accounts').insert(row).select().single()
    savingAccount.current = false
    if (error || !data) { setAccountSaved(`Račun nije sačuvan: ${error?.message || 'baza nije vratila red'}`); return }
    setPartnerAccounts(prev => [...prev, data])
    setSelectedAccountId(data.id)
    setAccNum(data.account_number || row.account_number)
    setAccountSaved('Račun je sačuvan kod partnera.')
  }

  const handleAccountSelect = (accountId: string) => {
    setSelectedAccountId(accountId)
    const acc = partnerAccounts.find(a => a.id === accountId)
    if (acc) { setAccNum(acc.account_number || ''); setModel(acc.model || '') }
  }

  const handleLinkTransaction = (tx: any) => {
    if (linkedTxIds.includes(tx.id)) return
    // A further transaction only adds to what closes the bill; the first one
    // fills the form, as before.
    if (linkedTxIds.length > 0) { setLinkedTxIds(prev => [...prev, tx.id]); return }
    setLinkedTxIds([tx.id]); setPlImpact(false)
    if (tx.partners) { setPartnerId(tx.partners.id || ''); setPartnerSearch(tx.partners.name || '') }
    if (tx.pl_category) { const cat = plCategories.find(c => c.name === tx.pl_category); if (cat) { setPlCatId(cat.id); setPlCatName(cat.name) } }
    if (tx.pl_subcategory) { setPlSubName(tx.pl_subcategory); const sub = plSubcategories.find(s => s.name === tx.pl_subcategory); if (sub) setPlSubId(sub.id) }
    if (tx.department) { const dept = departments.find(d => d.name === tx.department); if (dept) { setDeptId(dept.id); setDeptName(dept.name) } }
    if (tx.revenue_stream) setRevStream(tx.revenue_stream)
    if (tx.project_id) setProjectId(tx.project_id)
    if (tx.dept_split_type) setDeptSplit(tx.dept_split_type)
    if (tx.tags) setTags(tx.tags)
    if (tx.note) setNote(tx.note)
    // The bill's own amount stands where it has one (a SEF bill, or one the
    // transactions only partly cover).
    // Amount, currency and rates come over together, or not at all: a bill
    // in euros linked to a dinar transaction stays in euros.
    if (tx.amount && !amount) {
      setAmount(Math.abs(tx.amount).toString())
      if (tx.currency) setCurrency(tx.currency)
      if (tx.exchange_rate) { setExRate(tx.exchange_rate.toString()); setRateSource('iz transakcije') }
      if (tx.eur_rate) setEurRate(tx.eur_rate.toString())
    }
    if (tx.is_indexed !== undefined) setIsIndexed(tx.is_indexed)
    if (invoiceNumber) setRefNum(invoiceNumber)
  }

  const handleUnlink = () => { setLinkedTxIds([]); setPlImpact(true) }
  const unlinkOne = (id: string) => setLinkedTxIds(prev => {
    const next = prev.filter(x => x !== id)
    if (next.length === 0) setPlImpact(true)
    return next
  })

  useEffect(() => {
    if (!invoice) return
    setCompanyId(invoice.company_id || ''); setPartnerId(invoice.partner_id || '')
    setPartnerSearch(invoice.partners?.name || ''); setInvoiceNumber(invoice.invoice_number || '')
    setInvoiceDate(invoice.invoice_date || ''); setDueDate(invoice.due_date || '')
    setInvType(invoice.type || 'expense'); setPlCatName(invoice.pl_category || '')
    setPlSubName(invoice.pl_subcategory || ''); setDeptName(invoice.department || '')
    setRevStream(invoice.revenue_stream || ''); setProjectId(invoice.project_id ?? null)
    // The classification of a revenue invoice. A booked one is read from what
    // it is on; a draft says what it was drafted as, or leaves it to the person.
    {
      const kind: RevenueKind | null = invoice.revenue_kind
        || (invoice.id || invoice.lease_id || invoice.project_id ? revenueKindOf(invoice) : null)
      setRevKind(kind)
      setLeaseId(invoice.lease_id || '')
      setServiceMonth(invoice.service_month ? String(invoice.service_month).slice(0, 7) : '')
      if (kind === 'services') setProjectId(null)
    }
    // An existing bill's stream is the user's, not the project's default.
    setRevStreamChosen(!!invoice.revenue_stream)
    setAdvanceInput(Number(invoice.advance_deducted) > 0 ? String(invoice.advance_deducted) : '')
    setDeptSplit(invoice.dept_split_type || 'none'); setNote(invoice.note || '')
    setTags(invoice.tags || []); setAccNum(invoice.account_number || '')
    setModel(invoice.model || ''); setRefNum(invoice.reference_number || '')
    setCurrency(invoice.currency || ''); setAmount(invoice.amount?.toString() || '')
    if (invoice.document_type) { setDocType(invoice.document_type); setDocTypeChosen(true) }
    setAdjustsId(invoice.adjusts_invoice_id || '')
    setExRate(invoice.exchange_rate?.toString() || ''); setIsIndexed(invoice.is_indexed || false)
    // An amount already saved is the person's: shown, never proposed over. A
    // legacy row (indexed, no amount) gets a proposal, written only on save.
    const savedIndex = invoice.index_amount !== null && invoice.index_amount !== undefined && invoice.index_currency
    setIndexCurrency(invoice.index_currency || '')
    setIndexAmount(savedIndex ? String(invoice.index_amount) : '')
    indexTyped.current = !!savedIndex
    setEurRate(invoice.eur_rate?.toString() || '')
    // A spread bill's own P&L was switched off BY its spread (set_invoice_spread),
    // not by the person: its update leaves pl_impact to the database, and a
    // duplicate of it carries its cost until its own spread is set.
    setPlImpact(invoice.spread_months ? true : invoice.pl_impact !== false)
    setSpreadOn(!!invoice.spread_months)
    setSpreadMonths(invoice.spread_months ? String(invoice.spread_months) : '12')
    setSpreadStart((invoice.spread_start || '').slice(0, 7)); setSpreadStartTyped(!!invoice.spread_start)
    setPlanOn(!!invoice.plan_count)
    setPlanCount(invoice.plan_count ? String(invoice.plan_count) : '12')
    setPlanFirstDue(invoice.plan_first_due || ''); setPlanFirstDueTyped(!!invoice.plan_first_due)
    setPlanDay(invoice.plan_day ? String(invoice.plan_day) : ''); setPlanDayTyped(!!invoice.plan_day)
    setCfType(invoice.cf_type || '')
    setCfFrequency(invoice.cf_frequency || 'monthly')
    setCfNextMonthEst(invoice.cf_next_month_est?.toString() || '')
    setCfAccrualFrom(invoice.cf_accrual_from || '')
    setCfAccrualTo(invoice.cf_accrual_to || '')
    setCfCapexMonths(invoice.cf_capex_months?.toString() || '')
    setCfReimbursableDate(invoice.cf_reimbursable_date || '')
  }, [invoice])

  useEffect(() => { if (invoice && plCategories.length > 0) { const cat = plCategories.find(c => c.name === invoice.pl_category); if (cat) setPlCatId(cat.id) } }, [invoice, plCategories])
  useEffect(() => { if (invoice && plSubcategories.length > 0 && plCatId) { const sub = plSubcategories.find(s => s.name === invoice.pl_subcategory && s.category_id === plCatId); if (sub) setPlSubId(sub.id) } }, [invoice, plSubcategories, plCatId])
  useEffect(() => { if (invoice && departments.length > 0) { const dept = departments.find(d => d.name === invoice.department); if (dept) setDeptId(dept.id) } }, [invoice, departments])

  const filteredPartners = partners.filter(p => !partnerSearch || p.name.toLowerCase().includes(partnerSearch.toLowerCase()))
  // What a SEF document adds to the partner it is saved against: the PIB and
  // registration number the partner lacks, never over one it has. Said under
  // the partner before the save, and written by it (handlePost).
  //
  // ONLY to the partner the inbox matched, or one just created here from
  // this document. A partner picked by hand may be a catch-all ("Razni
  // dobavljači"), and the supplier's PIB written onto it would pull every
  // later bill of this supplier onto that partner.
  const fillsPartner = !!sefSupplier && !sefSupplier.skipFill && !!partnerId
    && (partnerId === sefSupplier.matchedPartnerId || partnerId === createdFromBillId)
  const partnerFill = fillsPartner
    ? identityFill(partners.find(p => p.id === partnerId), sefSupplier, partners)
    : {}
  const partnerFillSentence = identityFillSentence(partnerFill)
  // A refund is money that came back; it paid no bill, so it is never offered
  // as a payment. `directTransactions` itself stays whole, so a refund that is
  // already linked still resolves in `linkedTxs` and can be unlinked.
  const offerableTx = directTransactions.filter(tx => !isRefundRow(tx))
  const filteredDirectTx = offerableTx.filter(tx => {
    if (!reconcileSearch) return true
    return (tx.partners?.name || '').toLowerCase().includes(reconcileSearch.toLowerCase()) ||
      (tx.pl_category || '').toLowerCase().includes(reconcileSearch.toLowerCase()) ||
      (tx.transaction_date || '').includes(reconcileSearch) ||
      // A transaction with no partner on it cannot be found by name, and that
      // is the one that has to be linked by hand. Both figures on the row are
      // offered, because he types whichever he is reading.
      matchesAmount(reconcileSearch, tx.amount, tx.amount_rsd)
  })
  const linkedTxs = linkedTxIds.map(id => directTransactions.find(t => t.id === id)).filter(Boolean) as any[]
  /**
   * An invoice indexed to a currency is not linked to direct transactions here.
   *
   * This step leaves the P&L on the transactions, which already hold what was
   * paid. An indexed invoice is settled at the payment date's rate with its
   * currency difference booked as an entry of its own (plan 2026-12-12):
   * booked here it would count the difference twice, and not booked the
   * invoice would be linked without it. Reconciling the payment with the
   * invoice moves the P&L onto the invoice and books the difference
   * (ReconcilePanel). A legacy row with no index amount, a credit note, and a
   * document with no P&L of its own (a proforma, an advance invoice:
   * NO_PL_DOCUMENTS) link as before.
   */
  const indexedLinkRefusal = linkedTxIds.length > 0 && isIndexed && !!indexCurrency && indexCurrency !== (currency || 'RSD')
    && !NO_PL_DOCUMENTS.includes(docType)
    && (parseFloat(amount) || 0) > 0 && signedIndexAmount(parseFloat(amount), parseFloat(indexAmount)) !== null
    ? `Faktura ${invoiceNumber || 'bez broja'} je vezana za ${indexCurrency}: povezana ovde, P&L ostaje na transakciji, `
      + 'koja već sadrži ono što je plaćeno, pa bi se njena kursna razlika računala dva puta. Uklonite transakciju i '
      + 'sačuvajte fakturu, pa plaćanje uparite sa njom iz Transakcija: tako se zatvara po kursu na dan plaćanja '
      + 'i knjiži se razlika.'
    : ''
  /** How the bill is shared over the linked transactions, at its own rates. */
  const linkAllocation = (bookedAmounts: BookAmounts | null) => bookedAmounts && linkedTxs.length > 0
    ? allocateAcross(
        { amount: parseFloat(amount) || 0, currency: currency || 'RSD', ...bookedAmounts },
        linkedTxs.map(t => ({ id: t.id, amount_rsd: Number(t.amount_rsd) || 0, amount: Number(t.amount) || 0, currency: t.currency, type: t.type, tx_subtype: t.tx_subtype })))
    : null
  const linkPreview = linkAllocation(book.amounts)

  const touch = (field: string) => setTouched(prev => ({ ...prev, [field]: true }))
  const fieldErr = (field: string) => touched[field] ? errors[field] : undefined
  const totalErrors = Object.keys(errors).length
  const isValid = totalErrors === 0

  const touchStep = (n: number) => {
    if (n === 1) setTouched(p => ({ ...p, companyId: true, currency: true, invoiceDate: true, partnerId: true }))
    if (n === 2) setTouched(p => ({ ...p, amount: true, exRate: true }))
    if (n === 3) setTouched(p => ({ ...p, plCat: true, dept: true, revStream: true, advance: true, classification: true, spread: true, plan: true }))
  }

  const stepHasError = (n: number) => {
    const stepFields: Record<number, string[]> = {
      1: ['companyId', 'currency', 'invoiceDate', 'partnerId'],
      2: ['amount', 'exRate'],
      3: ['plCat', 'dept', 'revStream', 'advance', 'classification', 'spread', 'plan'],
    }
    return (stepFields[n] || []).some(f => !!errors[f])
  }

  /** Counts rate requests. Only the latest request's answer is written: a
   *  slow fetch for the old date or currency must not land over the new one,
   *  nor over a rate typed by hand while it was on its way. */
  const rateRequest = useRef(0)
  /** On a duplicate, each rate box typed by hand: the invoice currency's
   *  (`exRate`) and the EUR one (`eurRate`). A fetch on its own never writes
   *  over a box typed into; the other box still follows the date. */
  const exRateTyped = useRef(false)
  const eurRateTyped = useRef(false)
  /** The rates are fetched on their own: a duplicate's. */
  const followsDate = !!fetchRateOnOpen && !isEdit
  /** Every box this currency shows is typed by hand: nothing left to fetch.
   *  An RSD invoice shows only the EUR box, a EUR invoice only its own. */
  const allRatesTyped = () => currency === 'RSD' ? eurRateTyped.current
    : currency === 'EUR' ? exRateTyped.current
    : exRateTyped.current && eurRateTyped.current

  // Both NBS rates for the invoice date. An RSD invoice still needs the EUR
  // rate, for amount_eur. `auto` is a fetch on its own (a duplicate's date or
  // currency changed); the Preuzmi button is the person asking, so it fills
  // both boxes and they follow the date again.
  const fetchRate = async (auto = false) => {
    const request = ++rateRequest.current
    if (!currency) return
    if (!auto && followsDate) { exRateTyped.current = false; eurRateTyped.current = false }
    setFetchingRate(true)
    try {
      const rates = await getBookRates(invoiceDate)
      if (request !== rateRequest.current) return
      // A box typed into while the fetch was on its way keeps what was typed.
      if (!exRateTyped.current) setExRate(String(rateFor(currency, rates)))
      if (!eurRateTyped.current) setEurRate(String(rates.eurRate))
      setRateSource(rates.source)
      setRateMissing(false)
    } catch (err) {
      if (request !== rateRequest.current) return
      // On a duplicate the boxes hold another date's rates: kept, they would
      // be booked as this date's. Emptied, validation asks for the rate.
      if (followsDate) {
        if (!exRateTyped.current) setExRate('')
        if (!eurRateTyped.current) setEurRate('')
      }
      // RateUnavailableError, in its own words. Nothing is guessed; the
      // person can retry or type the rate.
      setRateSource(err instanceof Error ? `${err.message} — unesite ga ručno` : 'Nema zvaničnog kursa — unesite ga ručno')
      setRateMissing(true)
    }
    setFetchingRate(false)
  }

  // A duplicate's rates are the ones for ITS date and currency, never its
  // original's. Fetched as soon as the draft's currency and date are in the
  // form, and again whenever either is changed, until a rate is typed by
  // hand: a date moved to the one printed on the bill must not keep today's
  // rates without a word. A plain new invoice and an edit are fetched by hand.
  useEffect(() => {
    if (!followsDate || allRatesTyped()) return
    if (!currency || !invoiceDate) return
    fetchRate(true)
  }, [followsDate, currency, invoiceDate]) // eslint-disable-line react-hooks/exhaustive-deps

  // The index currency is never the invoice's own: EUR, or USD on a euro bill.
  useEffect(() => {
    if (!isIndexed) return
    if (!indexCurrency) setIndexCurrency(defaultIndexCurrency(currency))
    // The invoice was moved into the index currency itself: a figure in that
    // currency no longer means anything, so it is proposed again.
    if (indexCurrency && indexCurrency === (currency || 'RSD')) {
      indexTyped.current = false
      setIndexAmount('')
      setIndexCurrency(defaultIndexCurrency(currency))
    }
  }, [isIndexed, indexCurrency, currency])

  // The proposal: the amount at the invoice-date rate, to the cent, until a
  // figure is typed. Only the latest request writes. No rate, no proposal.
  useEffect(() => {
    const request = ++indexRequest.current
    setIndexRateMissing(null)
    setIndexProposing(false)
    if (!isIndexed || indexTyped.current) return
    const amt = parseFloat(amount)
    if (!indexCurrency || indexCurrency === currency || !currency || !invoiceDate || !Number.isFinite(amt) || amt === 0) return
    setIndexProposing(true)
    indexRateOn(indexCurrency, currency, invoiceDate)
      .then(rate => {
        if (request !== indexRequest.current) return
        setIndexProposing(false)
        if (!indexTyped.current) setIndexAmount(proposeIndexAmount(amt, rate).toFixed(2))
      })
      .catch(e => {
        if (request !== indexRequest.current) return
        setIndexProposing(false)
        if (indexTyped.current) return
        setIndexAmount('')
        // Whichever leg is missing: the index currency's, or the invoice's own.
        setIndexRateMissing(e instanceof RateUnavailable ? e.currency : indexCurrency)
      })
  }, [isIndexed, indexCurrency, currency, invoiceDate, amount])

  // What it is worth today, said beside it. A missing rate is said, not guessed.
  useEffect(() => {
    const request = ++todayRequest.current
    const idx = parseFloat(indexAmount)
    if (!isIndexed || !indexCurrency || indexCurrency === currency || !currency || !Number.isFinite(idx) || idx === 0) {
      setIndexToday(null)
      return
    }
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    indexRateOn(indexCurrency, currency, today)
      .then(rate => { if (request === todayRequest.current) setIndexToday({ value: round2(idx * rate), rate }) })
      .catch(() => { if (request === todayRequest.current) setIndexToday('missing') })
  }, [isIndexed, indexCurrency, indexAmount, currency])

  /** The toggle. Off clears both fields, and the next on proposes afresh. */
  const switchIndexed = (on: boolean) => {
    setIsIndexed(on)
    if (!on) {
      setIndexCurrency(''); setIndexAmount(''); setIndexRateMissing(null)
      indexTyped.current = false
    }
  }

  /** A rate box typed into: the invoice currency's (`ex`) or the EUR one
   *  (`eur`). On a duplicate this ends the fetching of THAT box only. */
  const typeRate = (box: 'ex' | 'eur', value: string) => {
    if (followsDate) (box === 'ex' ? exRateTyped : eurRateTyped).current = true
    if (box === 'ex') setExRate(value)
    else setEurRate(value)
    touch('exRate')
  }

  const toggleTag = (t: string) => setTags(prev => prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t])

  const cfLabel = () => {
    if (!cfType) return '—'
    if (cfType === 'recurring') return `Ponavljajući, ${cfFrequency === 'monthly' ? 'mesečno' : cfFrequency === 'quarterly' ? 'kvartalno' : cfFrequency === 'yearly' ? 'godišnje' : cfFrequency}`
    if (cfType === 'one_time') return 'Jednokratni'
    if (cfType === 'accrual') return `Razgraničenje ${cfAccrualFrom ? `${cfAccrualFrom} → ${cfAccrualTo}` : ''}`
    if (cfType === 'capex') return `Kapitalni izdatak (${cfCapexMonths || '?'} mes.)`
    if (cfType === 'reimbursable') return `Refundacija${cfReimbursableDate ? ` do ${cfReimbursableDate}` : ''}`
    return '—'
  }

  const stepTitles = ['Osnovni podaci', 'Iznos i valuta', 'Klasifikacija i P&L', 'Pregled i knjiženje']

  const handlePost = async () => {
    setTouched({ companyId: true, currency: true, invoiceDate: true, partnerId: true, plCat: true, dept: true, revStream: true, amount: true, exRate: true, advance: true, spread: true, plan: true })
    const e = runValidation()
    if (Object.keys(e).length > 0) { setShowValidationSummary(true); return }
    const booked = book.amounts
    if (!booked) { setSaveError(book.error || 'Kurs je obavezan'); return }
    setSaveError('')
    setFillRefused(null)
    if (indexedLinkRefusal) { setSaveError(indexedLinkRefusal); return }
    setSaving(true)
    // A posted transaction linked here may already pay other bills: it is
    // asked what is left of it BEFORE anything is written (the database
    // refuses the same, links_stay_within_their_payment), counted in dinars as
    // the payment sees each link. Its link to this very bill is left out: the
    // save rewrites it.
    if (linkedTxId) {
      const planned = linkAllocation(booked)
      for (const l of planned?.links || []) {
        const tx = linkedTxs.find(t => t.id === l.transactionId)
        if (!tx) continue
        const payment = { amount: Number(tx.amount) || 0, amount_rsd: tx.amount_rsd ?? null, currency: tx.currency ?? null }
        const link = { currency: currency || 'RSD', allocated_amount: l.allocatedAmount, allocated_amount_rsd: l.allocatedAmountRsd }
        const asked = linkDinars(payment, link)
        if (asked === null) continue
        const { held } = await readHeldLinks(supabase, tx.id, invoice?.id ?? null)
        const why = overAllocationProblem({ ...payment, label: `od ${String(tx.transaction_date || '').split('-').reverse().join('.')}`.trim() }, held, asked, [link])
        if (why) { setSaveError(why); setSaving(false); return }
      }
    }
    try {
      let finalPartnerId = partnerId
      if (showNewPartner && newPartnerName) {
        const { data: newP, error: partnerErr } = await supabase.from('partners').insert({ name: newPartnerName }).select().single()
        if (partnerErr) throw partnerErr
        if (!newP?.id) throw new Error('Novi partner je sačuvan, ali baza nije vratila njegov ID — ništa nije proknjiženo.')
        finalPartnerId = newP.id
      }
      const effectivePlImpact = linkedTxId || noPl ? false : plImpact
      // Several transactions may cover the bill only in part: then it stays
      // partly closed, its remainder open (the client's decision).
      const savedLinks = linkAllocation(booked)
      // The transactions the bill actually uses; one it did not need keeps its own classification.
      const usedTxIds = (savedLinks?.links || []).map(l => l.transactionId)
      if (linkedTxId && usedTxIds.length === 0) {
        setSaving(false)
        if (linkedTxs.length > 0 && linkedTxs.every(isRefundRow)) {
          setSaveError('Povraćaj nije plaćanje i ne može da zatvori fakturu. Uklonite ga iz povezanih i sačuvajte ponovo.')
          return
        }
        setSaveError('Izabrane transakcije nisu učitane, pa račun nije vezan ni za jednu. Ništa nije sačuvano.')
        return
      }
      const effectiveStatus = linkedTxId ? (savedLinks && savedLinks.left > 0.005 ? 'partial' : 'paid') : 'unpaid'
      // A split bill's projects are on its lines; the bill itself is on none.
      // A revenue invoice: sales of services is on no project, a lease is on
      // its own building, whatever the project picker last held.
      const leaseOf = invType === 'revenue' && revKind === 'lease' ? leases.find(l => l.id === leaseId) : undefined
      const ownProjectId = invType === 'revenue' && revKind === 'services' ? null
        : leaseOf && !invoice?.id ? leaseOf.project_id
          : splitActive ? null : projectId
      // A new rent invoice carries its lease and month; a booked one keeps
      // them through an edit (never written here).
      const rentLink = !invoice?.id && invType === 'revenue' && revKind === 'lease'
        ? { lease_id: leaseId, service_month: `${serviceMonth}-01` } : {}

      // No spread or plan column here: the database refuses a client write
      // that sets or changes one (SPREAD_WRITER). They are written by
      // set_invoice_spread / set_invoice_plan below.
      const payload: Record<string, unknown> = {
        company_id: companyId || null, partner_id: finalPartnerId || null,
        invoice_number: invoiceNumber || null, invoice_date: invoiceDate,
        due_date: dueDate || null, type: invType,
        pl_category: plCatName || null, pl_subcategory: plSubName || null,
        // Sub-sector and cost description are no longer part of a bill.
        // Written null, so an edited bill never keeps an old value there.
        department: deptName || null, dept_subcategory: null,
        expense_description: null,
        // A proforma and an advance invoice are no revenue yet: no stream.
        revenue_stream: invType === 'revenue' && !noPl ? (revStream || null) : null,
        project_id: ownProjectId, dept_split_type: deptSplit,
        cf_type: invType === 'expense' ? (cfType || null) : null,
        cf_frequency: cfType === 'recurring' ? cfFrequency : null,
        cf_next_month_est: cfType === 'recurring' ? (cfNextMonthEst ? parseFloat(cfNextMonthEst) : (amount ? parseFloat(amount) : null)) : null,
        cf_accrual_from: cfType === 'accrual' ? (cfAccrualFrom || null) : null,
        cf_accrual_to: cfType === 'accrual' ? (cfAccrualTo || null) : null,
        cf_capex_months: cfType === 'capex' ? (cfCapexMonths ? parseInt(cfCapexMonths) : null) : null,
        cf_reimbursable_date: cfType === 'reimbursable' ? (cfReimbursableDate || null) : null,
        currency, amount: parseFloat(amount),
        document_type: docType, adjusts_invoice_id: isNote ? (adjustsId || null) : null,
        prior_period: docType === 'advance_invoice' && priorPeriod,
        exchange_rate: booked.exchange_rate, eur_rate: booked.eur_rate,
        amount_rsd: booked.amount_rsd, amount_eur: booked.amount_eur,
        is_indexed: isIndexed, account_number: accNum || null,
        // Both or neither (20261212120000): an indexed bill with no figure is
        // saved as the legacy state, indexed with neither column.
        ...(() => {
          const idx = isIndexed && indexCurrency && indexCurrency !== currency
            ? signedIndexAmount(parseFloat(amount), parseFloat(indexAmount)) : null
          return { index_currency: idx === null ? null : indexCurrency, index_amount: idx }
        })(),
        model: model || null, reference_number: refNum || null,
        note: note || null, tags: tags.length > 0 ? tags : null,
        pl_impact: effectivePlImpact, status: effectiveStatus,
        // The advance this billing uses up, at the invoice's own rates
        // (three zeros when it deducts none — which is also what a bill that
        // stopped being a single-project revenue invoice must say, or the
        // CHECK refuses it). lease_id and service_month are never written
        // here: a rent invoice keeps them through an edit.
        ...advanceDeductionBook(advanceOwn, booked),
        ...rentLink,
      }
      // A spread bill's own P&L is the database's: set_invoice_spread switches
      // it off (its months carry the cost), mutes a direct payment it stands
      // on, or refuses a bill with no cost at all (SPREAD_NO_COST), and puts
      // it back when the spread goes. So an update of a bill that IS spread
      // leaves it out: writing true over a bill with live months is refused
      // outright (PARENT_PL). A bill not spread yet (new, or spread for the
      // first time now) has no months, and is sent its own P&L as on any
      // save: off when a linked payment carries the cost. The spread call
      // then moves it, and should that call fail the bill stands as an
      // ordinary save leaves it, never counted beside its payment.
      if (isEdit && invoice?.spread_months) delete payload.pl_impact

      // `.select('id')` is what turns a zero-row update back into an error.
      // Without it PostgREST answers 200 and an empty list whether or not it
      // changed a thing, and the dialog reported a save that never happened.
      // Same pattern as TransactionDialog's save.
      let invoiceId: string
      if (invoice?.id) {
        const { data: updated, error: updErr } = await supabase.from('invoices').update(payload).eq('id', invoice.id).select('id')
        if (updErr) throw updErr
        if (!updated || updated.length === 0)
          throw new Error(`Faktura ${invoice.id} nije izmenjena — ništa nije sačuvano.`)
        invoiceId = invoice.id
        if (linkedTxId && plCatName) {
          const { data: tx, error: txErr } = await supabase.from('transactions').update({ pl_category: plCatName || null, pl_subcategory: plSubName || null, department: deptName || null, dept_subcategory: null, expense_description: null, revenue_stream: revStream || null, project_id: ownProjectId }).in('id', usedTxIds).select('id')
          if (txErr) throw txErr
          if (!tx || tx.length < usedTxIds.length)
            throw new Error(`Faktura je sačuvana, ali ${linkedTxIds.length > 1 ? 'neke povezane transakcije nisu izmenjene' : `transakcija ${linkedTxId} nije izmenjena`} — njihova P&L klasifikacija se sada ne slaže sa fakturom.`)
        }
      } else {
        const { data: newInv, error: insErr } = await supabase.from('invoices').insert(payload).select().single()
        if (insErr) throw insErr
        // An unchecked insert that returned nothing is how `invoiceId` used to
        // end up undefined, which then made the link write below operate on
        // `invoice_id=undefined` — deleting nothing, inserting nothing, and
        // reporting success.
        if (!newInv?.id) throw new Error('Faktura nije sačuvana — baza nije vratila red.')
        invoiceId = newInv.id
        setInsertedId(newInv.id)
        // From here the invoice EXISTS, whatever the steps below do. Handed
        // over now so a later failure cannot leave it unlinked.
        if (onSaved) {
          try { await onSaved(newInv.id) } catch { /* the caller shows its own failure; see `onSaved` above */ }
        }
        if (linkedTxId && plCatName) {
          const { data: tx, error: txErr } = await supabase.from('transactions').update({ pl_category: plCatName || null, pl_subcategory: plSubName || null, department: deptName || null, dept_subcategory: null, expense_description: null, project_id: ownProjectId }).in('id', usedTxIds).select('id')
          if (txErr) throw txErr
          if (!tx || tx.length < usedTxIds.length)
            throw new Error(`Faktura je sačuvana, ali ${linkedTxIds.length > 1 ? 'neke povezane transakcije nisu izmenjene' : `transakcija ${linkedTxId} nije izmenjena`} — njihova P&L klasifikacija se sada ne slaže sa fakturom.`)
        }
      }
      // ── The split, after the bill itself ────────────────────────────
      //
      // After, because a split names the payment it belongs to and there is
      // no id to name until the insert comes back. A failure here is reported
      // rather than thrown: the bill is saved and correct, and what is left
      // is a classification to redo rather than an entry to unpick.
      {
        const outcome = await saveSplits(
          supabase, 'invoice', invoiceId,
          { amount: parseFloat(amount) || 0, currency, ...booked },
          noPl ? [] : splitLines)
        if (!outcome.ok) {
          setSaving(false)
          // The spread and the plan are set after this, so they were not set:
          // said, so nobody reads the bill as spread or planned. A bill that
          // already had one keeps it as it was, so what was not saved is the
          // change, turning it off included.
          const notSet = spreadPlanNotSaved()
          setSaveError(notSet ? `${outcome.message} ${notSet}` : outcome.message)
          return
        }
      }

      // ── The advances a final invoice uses, after it exists ───────────
      //
      // An advance from an earlier period is booked first (no proforma, no
      // P&L, at this bill's rates), then every use in one insert.
      const usageIds: { id: string; amount: number; kind: 'advance_invoice' | 'proforma' }[] =
        usageRows.map(r => ({ id: r.a.id, amount: r.amount, kind: r.kind }))
      {
        const ids = usageIds
        for (const pa of priorAdvances) {
          const rsd = Math.round(pa.amount * (booked.exchange_rate || 1) * 100) / 100
          const { data: made, error: madeErr } = await supabase.from('invoices').insert({
            company_id: companyId || null, partner_id: finalPartnerId || null,
            invoice_number: pa.number, invoice_date: pa.date || invoiceDate, type: invType, currency,
            amount: pa.amount, amount_rsd: rsd,
            exchange_rate: booked.exchange_rate, eur_rate: booked.eur_rate,
            amount_eur: booked.eur_rate ? Math.round((rsd / booked.eur_rate) * 100) / 100 : null,
            document_type: 'advance_invoice', prior_period: true, pl_impact: false, status: 'unpaid',
            note: `Avansni račun iz ranijeg perioda, dodat sa konačnog računa ${invoiceNumber || ''}.`,
          }).select().single()
          if (madeErr) throw new Error(`Račun je sačuvan, ali avansni račun ${pa.number} nije: ${madeErr.message}`)
          if (!made?.id) throw new Error(`Račun je sačuvan, ali avansni račun ${pa.number} nije — baza nije vratila red.`)
          ids.push({ id: made.id, amount: pa.amount, kind: 'advance_invoice' })
        }
      }

      // ── Its links, replaced in ONE transaction ──────────────────────
      //
      // The proformas an advance invoice covers, the advances a supplier's
      // bill uses. One call: a refusal leaves the links that were there
      // (replace_advance_links, 20261021100000). Left alone (null) where the
      // document has no such links or they were not read yet.
      {
        const p_coverage = docType === 'advance_invoice' && coverageLoaded
          ? coverageRows.map(r => ({ proforma_id: r.p.id, amount: Math.round(r.amount * 100) / 100 }))
          : null
        const p_usage = isFinalBill && usageLoaded
          ? usageIds.map(u => u.kind === 'proforma'
              ? { proforma_id: u.id, amount: Math.round(u.amount * 100) / 100 }
              : { advance_invoice_id: u.id, amount: Math.round(u.amount * 100) / 100 })
          : null
        if (p_coverage !== null || p_usage !== null) {
          const { error: linkErr } = await supabase.rpc('replace_advance_links', { p_invoice: invoiceId, p_coverage, p_usage })
          if (linkErr) throw new Error(`Dokument je sačuvan, ali veze sa avansom nisu (ostale su kakve su bile): ${linkErr.message}`)
        }
      }

      if (linkedTxId && invoiceId) {
        // Was: delete every link on the invoice, then insert the replacement,
        // neither checked. Between those two calls the invoice had no
        // allocation at all, and a rejected insert made that permanent.
        // `reallocateInvoiceLink` writes the replacement first and only then
        // removes what it supersedes, so a failure leaves the old allocation
        // standing rather than nothing at all.
        // Each transaction its share of the bill, at the bill's rates; the
        // last one of a covered bill takes the exact remainder.
        const outcome = await reallocateInvoiceLinks(supabase, invoiceId, savedLinks?.links || [],
          'Upareno — P&L je već proknjižen kroz direktnu transakciju')
        if (!outcome.ok) throw new Error(outcome.message)
      }

      // ── The spread, then the plan, after the links ──────────────────
      //
      // After the links, because the spread mutes the direct payment the bill
      // stands on and must see the links this save wrote. Called on every
      // save of a spread bill (the database regenerates its months), and with
      // nulls to take one off. A draft (a duplicate, a SEF bill) carrying the
      // settings was inserted without them and gets them here, by its new id.
      // Each call is one transaction: a refusal leaves the bill as the save
      // above left it, with the spread or the plan it had before. A refusal
      // comes back as `CODE: rečenica` and is shown as it is.
      if (spreading || hadSpread) {
        const { error: spreadErr } = await supabase.rpc('set_invoice_spread', {
          p_invoice: invoiceId,
          p_months: spreading ? spreadN : null,
          p_start: spreading ? `${spreadStartMonth}-01` : null,
        })
        if (spreadErr) {
          // The plan call comes after this one and is not made. A saved plan
          // stays as it was; a new one was never set.
          const planToo = hadPlan ? ' Izmena plana rata nije sačuvana.'
            : planning ? ' Ni plan rata nije postavljen.'
            : ''
          throw new Error(hadSpread
            ? `Faktura je sačuvana, ali izmena rasporeda troška nije sačuvana: ${spreadErr.message}${planToo}`
            : `Faktura je sačuvana kao običan račun, ali raspored troška nije postavljen: ${spreadErr.message}${planToo}`)
        }
      }
      if (planning || hadPlan) {
        const { error: planErr } = await supabase.rpc('set_invoice_plan', {
          p_invoice: invoiceId,
          p_count: planning ? planN : null,
          p_first_due: planning ? planFirst : null,
          p_day: planning ? planDayN : null,
        })
        if (planErr) {
          throw new Error(hadPlan
            ? `Faktura je sačuvana, ali izmena plana rata nije sačuvana: ${planErr.message}`
            : `Faktura je sačuvana, ali plan rata nije postavljen: ${planErr.message}`)
        }
      }

      // ── The document's PIB onto its partner, last ───────────────────
      //
      // Last, because it is the least of what this save does: a refusal here
      // must not stop the splits or the links above. Reported, not thrown —
      // the invoice is saved and right, and what is left is a PIB to type.
      if (finalPartnerId && finalPartnerId === partnerId && (partnerFill.tax_id || partnerFill.registration_number)) {
        const held = partners.find(p => p.id === finalPartnerId)
        const failure = await saveIdentityFill(supabase, finalPartnerId, partnerFill, {
          tax_id: held?.tax_id ?? null, registration_number: held?.registration_number ?? null,
        })
        if (failure) {
          setSaving(false)
          setSaveError(fillFailureSentence(failure))
          setFillRefused(failure.fields.includes('tax_id') ? 'PIB' : 'matični broj')
          return
        }
      }
      setSuccess(true)
      setTimeout(() => { setSuccess(false); onClose() }, 1500)
    } catch (err: any) {
      // This block used to be unreachable for the failures it was there to
      // catch. supabase-js does not throw: a PostgREST refusal — a closed
      // period, an RLS denial, a bad id — comes back as `{ data: null, error }`
      // and the `await` resolves perfectly happily. So every unchecked write
      // above fell straight through to `setSuccess(true)`, which is why this
      // went unnoticed for as long as it did. Every write above now reads its
      // own `error` and throws it here itself; that, and only that, is what
      // reaches this block.
      setSaveError(
        !invoice?.id && invType === 'revenue' && revKind === 'lease' && isDuplicateRentError(err)
          ? 'Za ovaj zakup i mesec faktura već postoji.'
          : err?.message || String(err))
      setSaving(false)
      return
    }
    setSaving(false)
  }

  if (success) return (
    <div style={s.overlay}>
      <div style={{ ...s.dialog, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '1rem', minHeight: '220px' }}>
        <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: DIALOG.accentFill, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ stroke: DIALOG.accent }} strokeWidth="2"><path d="M5 13l4 4L19 7" /></svg>
        </div>
        <div style={{ fontFamily: 'Georgia,serif', fontSize: '20px', color: DIALOG.text }}>{isEdit ? 'Faktura je izmenjena.' : 'Faktura je proknjižena.'}</div>
        <div style={{ fontSize: '13px', color: DIALOG.dim }}>{linkedTxId ? 'Uparena — P&L je usklađen sa direktnom transakcijom.' : 'Uspešno sačuvano u P&L.'}</div>
      </div>
    </div>
  )

  const expenseCategories = plCategories.filter(c => c.type !== 'revenue')
  const currentPlSubs = getPlSubs(plCatId)

  // ── Project panel ────────────────────────────
  // One picker; null is company overhead. Hidden while the bill is split,
  // because then each line carries its own project and this one is null.
  // A booked rent invoice stays on its lease and month, as it always did.
  const lockedLease = !!invoice?.id && !!invoice?.lease_id
  const projectPanel = (
    <div style={s.section}>
      <div style={s.sectionTitle}>Projekat</div>
      {splitActive ? (
        <div style={{ fontSize: '11.5px', color: DIALOG.dim, lineHeight: 1.5 }}>
          Faktura je podeljena — svaka stavka iznad nosi svoj projekat.
          Uklonite podelu da biste celu fakturu stavili na jedan projekat.
        </div>
      ) : lockedLease ? (
        <>
          <ProjectSelect value={projectId} onChange={() => {}} companyId={companyId || null}
            style={pickerChrome} disabled title="Faktura za zakup pripada projektu ugovora o zakupu" />
          <div style={{ fontSize: '11.5px', color: DIALOG.dim, marginTop: '6px', lineHeight: 1.5 }}>
            Faktura za zakup pripada projektu ugovora o zakupu — projekat se ne menja ovde.
          </div>
        </>
      ) : (
        <ProjectSelect value={projectId} onChange={setProjectId} companyId={companyId || null}
          style={pickerChrome} />
      )}
    </div>
  )


  // ── Classification of a revenue invoice ──────
  // Exactly one of: a project, a lease (and its month), sales of services.
  const pickRevKind = (k: RevenueKind) => {
    touch('classification')
    if (k === 'services') setProjectId(null)
    else if (k === 'lease') setProjectId(leases.find(l => l.id === leaseId)?.project_id ?? null)
    else if (revKind === 'lease') setProjectId(null)
    setRevKind(k)
  }
  const pickLease = (id: string) => {
    touch('classification')
    setLeaseId(id)
    setProjectId(leases.find(l => l.id === id)?.project_id ?? null)
  }
  const chosenLease = leases.find(l => l.id === leaseId)
  const monthAlreadyBilled = !lockedLease && !!leaseId && !!serviceMonth && billedMonths.has(`${leaseId}|${serviceMonth}`)
  const partnerNameOf = (id: string) => partners.find(p => p.id === id)?.name || '—'
  const classificationPanel = (
    <fieldset aria-label="Razvrstavanje" style={{ ...s.section, border: 'none', padding: 0, margin: '0 0 1.5rem' }}>
      <div style={s.sectionTitle}>Razvrstavanje <span style={s.req}>*</span></div>
      <div style={{ display: 'flex', gap: '18px', flexWrap: 'wrap', marginBottom: '10px' }}>
        {(['project', 'lease', 'services'] as RevenueKind[]).map(k => {
          // Rent is billed on an ordinary invoice only; a proforma or an advance goes to a project or to services.
          if (k === 'lease' && docType !== 'invoice' && revKind !== 'lease') return null
          const blocked = lockedLease || (k === 'lease' && !!invoice?.id)
          return (
            <label key={k} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: blocked && revKind !== k ? DIALOG.faint : DIALOG.text }}
              title={blocked && k === 'lease' && !lockedLease ? 'Zakup se bira pri unosu nove fakture' : undefined}>
              <input type="radio" name="revenue-kind" checked={revKind === k} disabled={blocked}
                onChange={() => pickRevKind(k)} />
              {REVENUE_KIND_LABEL[k]}
            </label>
          )
        })}
      </div>
      {revKind === 'project' && projectPanel}
      {revKind === 'lease' && (lockedLease ? projectPanel : (
        <div>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <select aria-label="Zakup" style={{ ...s.select, flex: '1 1 260px' }} value={leaseId}
              onChange={e => pickLease(e.target.value)}>
              <option value="">Izaberite zakup…</option>
              {leases.map(l => (
                <option key={l.id} value={l.id}>{partnerNameOf(l.tenant_partner_id)} · {projectLabelById(projects, l.project_id)}</option>
              ))}
            </select>
            <input type="month" aria-label="Mesec usluge" style={{ ...s.select, flex: '0 0 170px' }} value={serviceMonth}
              onChange={e => { setServiceMonth(e.target.value); touch('classification') }} />
          </div>
          {chosenLease && serviceMonth && (
            <div style={{ fontSize: '11.5px', color: DIALOG.dim, marginTop: '6px', lineHeight: 1.5 }}>
              Zakupnina za taj mesec po ugovoru: {fmtMoney(leaseMonthRent(chosenLease, serviceMonth), chosenLease.currency)}.
              Faktura se vezuje za objekat ugovora.
            </div>
          )}
          {monthAlreadyBilled && (
            <div role="alert" style={{ fontSize: '11.5px', color: DIALOG.amber, marginTop: '6px', lineHeight: 1.5 }}>
              Za ovaj zakup je mesec već fakturisan.
            </div>
          )}
        </div>
      ))}
      {revKind === 'services' && (
        <div style={{ fontSize: '11.5px', color: DIALOG.dim, lineHeight: 1.5 }}>
          Prodaja usluga ne ide ni na jedan projekat.
        </div>
      )}
      {invoice?.classification_why && (
        <div style={{ fontSize: '11.5px', color: DIALOG.dim, marginTop: '6px', lineHeight: 1.5 }}>{invoice.classification_why}</div>
      )}
      {fieldErr('classification') && <span style={s.errorMsg}>{fieldErr('classification')}</span>}
    </fieldset>
  )

  // ── Cash Flow Classification panel ──────────────────
  // Razgraničenje is not offered on a new invoice: a cost over a period is
  // now a spread („Rasporedi trošak“, below). A saved invoice that has it
  // keeps it, and a value that is selected is never hidden (a draft carrying it).
  const cfTiles = [
    { id: 'recurring', label: '🔁 Ponavljajući', sub: 'Mesečno/kvart./god.' },
    { id: 'one_time', label: '1️⃣ Jednokratni', sub: 'Ne ponavlja se' },
    { id: 'accrual', label: '📅 Razgraničenje', sub: 'Po periodu' },
    { id: 'capex', label: '🏗 Kap. izdatak', sub: 'Kapitalni izdatak' },
    { id: 'reimbursable', label: '↩️ Refundacija', sub: 'Očekuje se povraćaj' },
  ].filter(a => a.id !== 'accrual' || cfType === 'accrual' || (isEdit && invoice?.cf_type === 'accrual'))
  const cfPanel = (
    <div style={s.section}>
      <div style={s.sectionTitle}>Klasifikacija novčanog toka</div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cfTiles.length},1fr)`, gap: '8px' }}>
        {cfTiles.map(a => (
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
              {(() => { const m = Math.max(1, Math.round((new Date(cfAccrualTo).getTime() - new Date(cfAccrualFrom).getTime()) / (1000*60*60*24*30))); return `Mesečno: ${fmtNum(parseFloat(amount)/m)} ${currency} × ${m} mes.` })()}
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
    </div>
  )

  // ── Raspored i rate panel ──────────────────────
  // Previews only: the database cuts the months and the instalments by the
  // same rounding (spreadPlan.ts mirrors spread_split) when the bill is saved.
  const whySpreadNow = spreadProblem()
  const whyPlanNow = planProblem()
  const previewAmount = parseFloat(amount)
  const hasPreviewAmount = Number.isFinite(previewAmount) && previewAmount !== 0
  const spreadLine = spreading && !whySpreadNow && hasPreviewAmount
    ? spreadSummary(previewAmount, currency || 'RSD', spreadStartMonth, spreadN)
    : null
  const planRows = planning && !whyPlanNow && hasPreviewAmount
    ? instalmentPreview(previewAmount, planFirst, planN, planDayN)
    : []
  /** The saved plan stands as it is shown: on, and nothing it is cut from
   *  changed in this dialog. Then its instalments are shown with what is
   *  paid of each; once anything changes, the preview of the new plan is. */
  const showSavedPlan = planning && !whyPlanNow && hadPlan && savedPlan.length > 0
    && planN === Number(invoice?.plan_count)
    && planFirst === String(invoice?.plan_first_due || '').slice(0, 10)
    && planDayN === Number(invoice?.plan_day)
    && hasPreviewAmount && Math.round(previewAmount * 100) === Math.round(Number(invoice?.amount) * 100)
  const todayLocal = (() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  })()
  const savedPlanTable = showSavedPlan
    ? <InstalmentTable rows={savedPlan} currency={currency || 'RSD'} today={todayLocal} />
    : null
  /** The plan's months, as a spread: as many months as instalments, from the
   *  month the first one is due. */
  const spreadSameWay = () => {
    setSpreadOn(true)
    setSpreadMonths(planCount)
    setSpreadStart(planFirst.slice(0, 7))
    setSpreadStartTyped(true)
  }
  const spreadPanel = (
    <div style={s.section}>
      <div style={s.sectionTitle}>Raspored i rate</div>

      <label style={{ ...s.toggleRow, cursor: 'pointer' }}>
        <input type="checkbox" checked={spreadOn} onChange={e => setSpreadOn(e.target.checked)} />
        <span style={s.toggleLabel}>Rasporedi trošak</span>
      </label>
      {spreadOn && (
        <div style={{ margin: '4px 0 12px', background: DIALOG.raised, borderRadius: '10px', padding: '14px', border: '0.5px solid ' + DIALOG.border }}>
          <div style={s.row2}>
            <div style={s.field}>
              <label style={s.lbl} htmlFor="invoice-spread-months">Broj meseci</label>
              <input id="invoice-spread-months" type="number" min="2" max="120" step="1"
                style={{ ...s.input, ...(whySpreadNow ? s.inputError : {}) }}
                value={spreadMonths} onChange={e => { setSpreadMonths(e.target.value); touch('spread') }} />
            </div>
            <div style={s.field}>
              <label style={s.lbl} htmlFor="invoice-spread-start">Prvi mesec</label>
              <input id="invoice-spread-start" type="month"
                style={{ ...s.input, ...(whySpreadNow ? s.inputError : {}) }}
                value={spreadStartMonth} onChange={e => { setSpreadStart(e.target.value); setSpreadStartTyped(true); touch('spread') }} />
            </div>
          </div>
          {whySpreadNow
            ? <div style={s.errorMsg}>{whySpreadNow}</div>
            : spreadLine && <div style={{ fontSize: '12px', color: DIALOG.accent }}>{spreadLine}</div>}
        </div>
      )}

      <label style={{ ...s.toggleRow, cursor: 'pointer' }}>
        <input type="checkbox" checked={planOn} onChange={e => setPlanOn(e.target.checked)} />
        <span style={s.toggleLabel}>Plaćanje na rate</span>
      </label>
      {planOn && (
        <div style={{ marginTop: '4px', background: DIALOG.raised, borderRadius: '10px', padding: '14px', border: '0.5px solid ' + DIALOG.border }}>
          <div style={s.row3}>
            <div style={s.field}>
              <label style={s.lbl} htmlFor="invoice-plan-count">Broj rata</label>
              <input id="invoice-plan-count" type="number" min="2" max="120" step="1"
                style={{ ...s.input, ...(whyPlanNow ? s.inputError : {}) }}
                value={planCount} onChange={e => { setPlanCount(e.target.value); touch('plan') }} />
            </div>
            <div style={s.field}>
              <label style={s.lbl} htmlFor="invoice-plan-first-due">Prva rata dospeva</label>
              <input id="invoice-plan-first-due" type="date"
                style={{ ...s.input, ...(whyPlanNow ? s.inputError : {}) }}
                value={planFirst} onChange={e => { setPlanFirstDue(e.target.value); setPlanFirstDueTyped(true); touch('plan') }} />
            </div>
            <div style={s.field}>
              <label style={s.lbl} htmlFor="invoice-plan-day">Dan u mesecu</label>
              <input id="invoice-plan-day" type="number" min="1" max="31" step="1"
                style={{ ...s.input, ...(whyPlanNow ? s.inputError : {}) }}
                value={planDayTyped ? planDay : (Number.isFinite(planDayN) ? String(planDayN) : '')}
                onChange={e => { setPlanDay(e.target.value); setPlanDayTyped(true); touch('plan') }} />
            </div>
          </div>
          {!spreadOn && (
            <button type="button" style={s.linkBtn} onClick={spreadSameWay}>Rasporedi trošak isto tako</button>
          )}
          {whyPlanNow
            ? <div style={s.errorMsg}>{whyPlanNow}</div>
            : savedPlanTable || (planRows.length > 0 && (
              <table aria-label="Pregled rata" style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: '12px', marginTop: '8px' }}>
                <thead>
                  <tr>
                    {['#', 'Dospeva', 'Iznos'].map(h => (
                      <th key={h} style={{ textAlign: h === 'Iznos' ? 'right' as const : 'left' as const, color: DIALOG.dim, fontWeight: 500, padding: '4px 0', borderBottom: '0.5px solid ' + DIALOG.border }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {planRows.map(r => (
                    <tr key={r.seq}>
                      <td style={{ padding: '3px 0', color: DIALOG.dim }}>{r.seq}</td>
                      <td style={{ padding: '3px 0', color: DIALOG.text }}>{r.dueDate}</td>
                      <td style={{ padding: '3px 0', color: DIALOG.text, textAlign: 'right' as const }}>{fmtMoney(r.amount, currency || 'RSD')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
        </div>
      )}
    </div>
  )

  return (
    <div style={s.overlay}>
      <div style={s.dialog}>
        <div style={s.header}>
          <div>
            <div style={s.headerTitle}>{isEdit ? 'Izmena fakture' : 'Nova faktura'}</div>
            <div style={s.headerSub}>Korak {step} od 4 — {stepTitles[step - 1]}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {sourceDocuments && sourceDocuments.length > 0 && (
              <div style={{ position: 'relative' }}>
                <button type="button" aria-expanded={docsOpen} onClick={() => setDocsOpen(o => !o)}
                  style={{ ...s.select, width: 'auto', padding: '6px 10px', fontSize: '12px', cursor: 'pointer' }}>
                  📎 Račun i prilozi ({sourceDocuments.length})
                </button>
                {docsOpen && (
                  <div role="menu" style={{ position: 'absolute', top: '110%', right: 0, zIndex: 10, background: DIALOG.raised, border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', padding: '4px', minWidth: '220px' }}>
                    {sourceDocuments.map((d, i) => (
                      <button key={`${i}-${d.label}`} type="button" role="menuitem" onClick={() => { d.open(); setDocsOpen(false) }}
                        style={{ display: 'block', width: '100%', textAlign: 'left', background: 'none', border: 'none', color: DIALOG.text, fontSize: '12px', padding: '6px 8px', cursor: 'pointer' }}>
                        {d.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <select aria-label="Vrsta dokumenta" style={{ ...s.select, width: 'auto', padding: '6px 10px', fontSize: '12px' }}
              value={docType} disabled={typeLocked} title={typeLockedWhy}
              onChange={e => { setDocType(e.target.value as DocumentType); setDocTypeChosen(true); touch('amount') }}>
              {DOCUMENT_TYPES.map(t => <option key={t} value={t}>{DOCUMENT_TYPE_LABEL[t]}</option>)}
            </select>
            <div style={{ ...s.invBadge, ...(linkedTxId ? { background: 'var(--chip-blue-fg-a20)', color: DIALOG.blue, borderColor: 'var(--chip-blue-fg-a30)' } : {}) }}>
              {linkedTxId ? '🔗 Uparena' : noPl ? 'Bez P&L' : 'Utiče na P&L'}
            </div>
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

        {saveError && (
          <div style={s.validationBanner}>
            <span>⚠️</span>
            <div style={{ flex: 1 }}>
              {/* Once the insert has gone through, "not posted" is the opposite
                  of the truth, and it would sit beside a Post button that can
                  no longer be pressed. */}
              <div style={{ fontWeight: '500', fontSize: '12px' }}>
                {insertedId
                  ? `Faktura JE proknjižena${invoiceNumber ? ` — ${invoiceNumber} je u knjigama` : ''}`
                  : 'Faktura nije proknjižena'}
              </div>
              <div style={{ fontSize: '11px', marginTop: '2px', opacity: 0.9 }}>{saveError}</div>
              {insertedId && (
                <div style={{ fontSize: '11px', marginTop: '2px', opacity: 0.9 }}>
                  {fillRefused
                    ? `Ono što nije uspelo došlo je posle nje, a ponovno knjiženje bi samo dodalo drugu. Zatvorite ovo i upišite ${fillRefused} u Partnerima.`
                    : 'Ono što nije uspelo došlo je posle nje, a ponovno knjiženje bi samo dodalo drugu. Zatvorite ovo i ispravite iz knjige faktura.'}
                </div>
              )}
            </div>
            <button style={s.bannerClose} onClick={() => setSaveError('')}>×</button>
          </div>
        )}

        {reviewNotes && reviewNotes.length > 0 && (
          <div data-testid="review-notes" style={{ ...s.validationBanner, background: DIALOG.raised, borderColor: DIALOG.border, color: DIALOG.text }}>
            <div style={{ flex: 1, fontSize: '12px', lineHeight: 1.5 }}>
              {reviewNotes.map((n, i) => <div key={i} style={{ marginTop: i ? '4px' : 0 }}>{n}</div>)}
            </div>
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
              {companyId && (
                <div style={{ ...s.reconcileBox, marginBottom: '20px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                    <div>
                      <div style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.blue }}>🔗 Poveži sa postojećom direktnom transakcijom</div>
                      <div style={{ fontSize: '11px', color: DIALOG.blue, marginTop: '2px' }}>Izaberite direktnu transakciju da se sva polja popune automatski. Faktura će biti označena kao plaćena, bez dvostrukog P&L.</div>
                    </div>
                    {linkedTxId && <button style={s.unlinkBtn} onClick={handleUnlink}>{linkedTxIds.length > 1 ? '✕ Raskini sve veze' : '✕ Raskini vezu'}</button>}
                  </div>
                  {linkedTxs.length > 0 && (
                    <div style={s.linkedTxCard}>
                      {linkedTxs.map(t => (
                        <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                          <span style={{ fontSize: '14px' }}>✅</span>
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: '13px', fontWeight: '500', color: DIALOG.accent }}>{t.partners?.name || '—'}</div>
                            <div style={{ fontSize: '11px', color: DIALOG.accent }}>{t.transaction_date} · {t.pl_category || '—'} · {t.banks?.name || '—'} · {fmtMoney(Math.abs(t.amount_rsd || 0), 'RSD')}</div>
                            {linkPreview?.unused.includes(t.id) && <div style={{ fontSize: '10px', color: DIALOG.amber }}>{isRefundRow(t) ? 'Povraćaj nije plaćanje, pa se neće povezati.' : 'nije potrebna — račun je već pokriven; neće biti vezana'}</div>}
                          </div>
                          <button type="button" aria-label="Ukloni transakciju" style={s.unlinkBtn} onClick={() => unlinkOne(t.id)}>✕</button>
                        </div>
                      ))}
                      {linkPreview && book.amounts && (
                        <div style={{ fontSize: '11px', color: linkPreview.left > 0.005 ? DIALOG.amber : DIALOG.accent, marginTop: '4px' }}>
                          {`Izabrano: ${countOf(linkedTxs.length, 'transakcija', 'transakcije', 'transakcija')} · `
                            + `${fmtMoney(linkPreview.links.reduce((sum, l) => sum + l.allocatedAmountRsd, 0), 'RSD')} od ${fmtMoney(book.amounts.amount_rsd, 'RSD')}`
                            + (linkPreview.left > 0.005
                              ? ` · ostaje ${fmtMoney(round2(book.amounts.amount_rsd - linkPreview.links.reduce((sum, l) => sum + l.allocatedAmountRsd, 0)), 'RSD')} — račun ostaje delimično zatvoren`
                              : ' · račun je zatvoren')}
                        </div>
                      )}
                      {indexedLinkRefusal && (
                        <div style={{ fontSize: '11px', color: DIALOG.red, marginTop: '4px' }}>{indexedLinkRefusal}</div>
                      )}
                      <div style={{ ...s.infoBox, marginTop: '8px', background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue, fontSize: '11px' }}>
                        ℹ️ Polja su popunjena iz prve transakcije. I dalje ih možete menjati ispod. P&L se usklađuje pri knjiženju. Ispod možete dodati još transakcija.
                      </div>
                    </div>
                  )}
                  <>
                    <input style={{ ...s.input, margin: '8px 0', width: '100%', boxSizing: 'border-box' as const }}
                      value={reconcileSearch} onChange={e => setReconcileSearch(e.target.value)} placeholder="Pretraga po partneru, kategoriji, datumu ili iznosu…" />
                    {offerableTx.length === 0 ? (
                      <div style={{ fontSize: '12px', color: DIALOG.faint, padding: '8px', textAlign: 'center' as const }}>Ova firma još nema direktnih transakcija.</div>
                    ) : (
                      <div style={s.txList}>
                        {filteredDirectTx.filter(tx => !linkedTxIds.includes(tx.id)).slice(0, 8).map(tx => (
                          <div key={tx.id} style={s.txRow} onClick={() => handleLinkTransaction(tx)}>
                            <div style={{ flex: 1 }}>
                              <div style={{ fontSize: '12px', fontWeight: '500', color: DIALOG.text }}>{tx.partners?.name || '—'}</div>
                              <div style={{ fontSize: '11px', color: DIALOG.dim }}>{tx.transaction_date} · {tx.pl_category || '—'} · {tx.banks?.name || '—'}</div>
                            </div>
                            <div style={{ textAlign: 'right' as const, flexShrink: 0 }}>
                              <div style={{ fontSize: '12px', fontWeight: '500', color: DIALOG.red }}>{fmtLocal(tx.amount || 0, tx.currency)}</div>
                              <div style={{ fontSize: '11px', color: DIALOG.dim }}>{fmtMoney(tx.amount_rsd || 0, 'RSD')}</div>
                            </div>
                          </div>
                        ))}
                        {filteredDirectTx.length === 0 && reconcileSearch && (
                          <div style={{ fontSize: '12px', color: DIALOG.faint, padding: '8px', textAlign: 'center' as const }}>Nema rezultata za „{reconcileSearch}“</div>
                        )}
                      </div>
                    )}
                  </>
                </div>
              )}

              <div style={s.section}>
                <div style={s.sectionTitle}>Firma i podaci o fakturi</div>
                <div style={s.row2}>
                  {showPicker && (
                    <div style={s.field}>
                      <label style={s.lbl}>Firma <span style={s.req}>*</span></label>
                      <select style={{ ...s.select, ...(fieldErr('companyId') ? s.inputError : {}) }} value={companyId}
                        onChange={e => { setCompanyId(e.target.value); setCurrency(''); setLinkedTxIds([]); touch('companyId') }} onBlur={() => touch('companyId')}>
                        <option value="">Izaberite firmu…</option>
                        {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                      {fieldErr('companyId') && <span style={s.errorMsg}>{fieldErr('companyId')}</span>}
                    </div>
                  )}
                  <div style={s.field}>
                    <label style={s.lbl}>Valuta <span style={s.req}>*</span></label>
                    <select style={{ ...s.select, ...(fieldErr('currency') ? s.inputError : {}) }} value={currency}
                      onChange={e => { setCurrency(e.target.value); touch('currency') }} onBlur={() => touch('currency')}>
                      <option value="">Izaberite…</option>
                      {(companies.find(c => c.id === companyId)?.currencies || DOCUMENT_CURRENCIES).map((cur: string) => (
                        <option key={cur}>{cur}</option>
                      ))}
                    </select>
                    {fieldErr('currency') && <span style={s.errorMsg}>{fieldErr('currency')}</span>}
                  </div>
                </div>
                <div style={s.row3}>
                  <div style={s.field}>
                    <label style={s.lbl}>Broj fakture</label>
                    <input style={s.input} value={invoiceNumber} onChange={e => { setInvoiceNumber(e.target.value); setRefNum(e.target.value) }} placeholder="npr. F-001/2026" />
                  </div>
                  <div style={s.field}>
                    <label style={s.lbl}>Datum fakture <span style={s.req}>*</span></label>
                    <input type="date" style={{ ...s.input, ...(fieldErr('invoiceDate') ? s.inputError : {}) }} value={invoiceDate}
                      onChange={e => { setInvoiceDate(e.target.value); touch('invoiceDate') }} onBlur={() => touch('invoiceDate')} />
                    {fieldErr('invoiceDate') && <span style={s.errorMsg}>{fieldErr('invoiceDate')}</span>}
                  </div>
                  <div style={s.field}>
                    <label style={s.lbl}>Datum dospeća</label>
                    <input type="date" style={s.input} value={dueDate} onChange={e => setDueDate(e.target.value)} />
                  </div>
                </div>
              </div>

              <div style={s.section}>
                <div style={s.sectionTitle}>Partner i tip</div>
                <div style={s.row2}>
                  <div style={s.field}>
                    <label style={s.lbl}>Partner <span style={s.req}>*</span></label>
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'flex-start' }}>
                      <div style={{ flex: 1, position: 'relative' as const }}>
                        <input style={{ ...s.input, ...(fieldErr('partnerId') ? s.inputError : {}) }} value={partnerSearch}
                          onChange={e => { setPartnerSearch(e.target.value); setPartnerId(''); touch('partnerId') }}
                          onBlur={() => touch('partnerId')} placeholder="Pretraga partnera…" />
                        {partnerSearch && !partnerId && (
                          <div style={s.dropdown}>
                            {filteredPartners.slice(0, 8).map(p => (
                              <div key={p.id} style={s.dropdownItem} onClick={() => { setPartnerId(p.id); setPartnerSearch(p.name) }}>
                                <div>{p.name}</div>
                                {p.account_number && <div style={{ fontSize: '11px', color: DIALOG.faint }}>{p.account_number}</div>}
                              </div>
                            ))}
                          </div>
                        )}
                        {fieldErr('partnerId') && <span style={s.errorMsg}>{fieldErr('partnerId')}</span>}
                        {partnerFillSentence && (
                          <div role="status" style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '4px' }}>{partnerFillSentence}</div>
                        )}
                      </div>
                      <button
                        style={{ fontFamily: 'system-ui,sans-serif', fontSize: '20px', width: '36px', height: '36px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.raised, color: DIALOG.accent, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
                        // From a SEF document the form opens on the party the
                        // document names, PIB and all: a partner made with the
                        // name alone is findable only by its spelling, and
                        // the next spelling makes a duplicate.
                        onClick={() => { setPartnerDialogInitialName(sefSupplier?.name || partnerSearch); setPartnerDialogOpen(true) }}
                        title="Dodaj novog partnera (pretraga NBS)">+</button>
                    </div>
                  </div>
                  <div style={s.field}>
                    <label style={s.lbl}>Tip fakture <span style={s.req}>*</span></label>
                    <div style={s.typeRow}>
                      <div style={{ ...s.typeChip, ...(invType === 'expense' ? s.typeChipExpense : {}), ...(typeLocked ? { cursor: 'not-allowed' } : {}) }} aria-disabled={typeLocked || undefined} onClick={() => { if (!invoice?.lease_id && !typeLocked) setInvType('expense') }} title={typeLockedWhy ?? (invoice?.lease_id ? 'Faktura za zakup je uvek izlazna' : undefined)}>📤 Ulazna</div>
                      <div style={{ ...s.typeChip, ...(invType === 'revenue' ? s.typeChipRevenue : {}), ...(typeLocked ? { cursor: 'not-allowed', opacity: 0.6 } : {}) }} aria-disabled={typeLocked || undefined} onClick={() => { if (!typeLocked) setInvType('revenue') }} title={typeLockedWhy}>📥 Izlazna</div>
                    </div>
                  </div>
                </div>
                {isNote && (
                  <div style={{ ...s.field, marginBottom: '14px' }}>
                    <label style={s.lbl}>Odnosi se na račun</label>
                    <select aria-label="Odnosi se na račun" style={s.select} value={adjustsId}
                      onChange={e => { pickBase(e.target.value); touch('amount') }}
                      disabled={!partnerId}>
                      <option value="">— nije vezano za račun —</option>
                      {baseBills.filter(b => !currency || !b.currency || b.currency === currency || b.id === adjustsId).map(b => {
                        const total = billTotal({ ...b, amount: Number(b.amount) || 0, adjustments: Number(b.adjustments) || 0 })
                        const left = round2((Number(b.amount_due) || 0) - (Number(b.paid_amount) || 0))
                        return (
                          <option key={b.id} value={b.id}>
                            {b.invoice_number || 'bez broja'} · {b.invoice_date ? b.invoice_date.split('-').reverse().join('.') : '—'} · {fmtMoney(total, b.currency || '')} · ostalo {fmtMoney(left, b.currency || '')}
                          </option>
                        )
                      })}
                    </select>
                    {!partnerId && <div style={{ fontSize: '11px', color: DIALOG.dim, marginTop: '4px' }}>Prvo izaberite partnera.</div>}
                    {partnerId && !adjustsId && (
                      <div style={{ ...s.infoBox, marginTop: '6px', background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber, fontSize: '12px' }}>
                        Nije vezano za račun — veže se kasnije
                      </div>
                    )}
                  </div>
                )}
                {isFinalBill && (openAdvances.length > 0 || billProformas.length > 0 || advancesRequired) && (
                  <fieldset aria-label="Avansi" style={{ border: 0, padding: 0, margin: '0 0 14px' }}>
                    {openAdvancesNotice(openAdvances, invType) && (
                      <div style={{ ...s.infoBox, marginBottom: '6px', background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue, fontSize: '12px' }}>
                        {openAdvancesNotice(openAdvances, invType)}
                      </div>
                    )}
                    {advancesRequired && (
                      <div style={{ fontSize: '12px', color: DIALOG.text, marginBottom: '6px' }}>
                        {invType === 'revenue' ? 'Konačna faktura' : 'Konačni račun'}: avansom je {invType === 'revenue' ? 'primljeno' : 'plaćeno'} {fmtNum(advanceUsedOnBill)}. Vežite avansne račune koje navodi.
                      </div>
                    )}
                    {openAdvances.map(a => (
                      <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px' }}>
                        <span style={{ flex: 1, fontSize: '12px', color: DIALOG.text }}>
                          {a.invoice_number || 'bez broja'} · avans {fmtNum(a.amount)} · ostalo {fmtNum(a.open)}
                        </span>
                        <input aria-label={`Avans ${a.invoice_number || a.id}`} style={{ ...s.input, width: '140px' }}
                          value={usage[a.id] || ''} placeholder="0,00"
                          onChange={e => { setUsage(prev => ({ ...prev, [a.id]: e.target.value })); setUsageTouched(true); touch('advances') }} />
                      </div>
                    ))}
                    {usableProformasNotice(billProformas) && (
                      <div style={{ ...s.infoBox, margin: '6px 0', background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue, fontSize: '12px' }}>
                        {usableProformasNotice(billProformas)}
                      </div>
                    )}
                    {billProformas.map(p => (
                      <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px' }}>
                        <span style={{ flex: 1, fontSize: '12px', color: DIALOG.text }}>
                          Predračun {p.invoice_number || 'bez broja'} · plaćeno {fmtNum(p.paid)} · neiskorišćeno {fmtNum(p.open)}
                        </span>
                        <input aria-label={`Predračun ${p.invoice_number || p.id}`} style={{ ...s.input, width: '140px' }}
                          value={usage[p.id] || ''} placeholder="0,00"
                          onChange={e => { setUsage(prev => ({ ...prev, [p.id]: e.target.value })); setUsageTouched(true); touch('advances') }} />
                      </div>
                    ))}
                    {priorAdvances.map(pa => (
                      <div key={pa.number} style={{ fontSize: '12px', color: DIALOG.text, marginTop: '4px' }}>
                        {pa.number} · iz ranijeg perioda · {fmtNum(pa.amount)} (biće dodat pri knjiženju)
                      </div>
                    ))}
                    {missingAdvances.map(m => (
                      <div key={m.number} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' }}>
                        <span style={{ flex: 1, fontSize: '12px', color: DIALOG.amber }}>
                          {invType === 'revenue' ? 'Konačna faktura' : 'Konačni račun'} navodi avansni račun {m.number} koji nije u knjigama.
                        </span>
                        <button type="button" style={s.linkBtn} onClick={() => addPriorAdvance(m)}>Dodaj avansni račun iz ranijeg perioda</button>
                      </div>
                    ))}
                    {fieldErr('advances') && missingAdvances.length === 0 && <span style={s.errorMsg}>{fieldErr('advances')}</span>}
                  </fieldset>
                )}
                {docType === 'advance_invoice' && (
                  <fieldset aria-label="Plaćeni predračuni" style={{ border: 0, padding: 0, margin: '0 0 14px' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: DIALOG.text, marginBottom: '8px' }}>
                      <input type="checkbox" aria-label="Iz ranijeg perioda" checked={priorPeriod}
                        onChange={e => { setPriorPeriod(e.target.checked); touch('coverage') }} />
                      Iz ranijeg perioda (plaćen pre početka knjiga, bez predračuna)
                    </label>
                    {!priorPeriod && (
                      <>
                        <div style={s.lbl}>Plaćeni predračuni koje ovaj avansni račun pokriva</div>
                        {paidProformas.map(p => (
                          <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px' }}>
                            <span style={{ flex: 1, fontSize: '12px', color: DIALOG.text }}>
                              {p.invoice_number || 'bez broja'} · plaćeno {fmtNum(p.paid)} · nepokriveno {fmtNum(p.paid - p.covered)}
                            </span>
                            <input aria-label={`Pokriće ${p.invoice_number || p.id}`} style={{ ...s.input, width: '140px' }}
                              value={coverage[p.id] || ''} placeholder="0,00"
                              onChange={e => { setCoverage(prev => ({ ...prev, [p.id]: e.target.value })); setCoverageTouched(true); touch('coverage') }} />
                          </div>
                        ))}
                        {coverageRows.length === 0 && (
                          <div style={{ ...s.infoBox, marginTop: '6px', background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber, fontSize: '12px' }}>
                            Nije vezano za predračun — veže se kasnije
                          </div>
                        )}
                        {fieldErr('coverage') && <span style={s.errorMsg}>{fieldErr('coverage')}</span>}
                      </>
                    )}
                  </fieldset>
                )}
                <div style={s.sectionTitle}>Podaci za plaćanje</div>
                <div style={s.row3}>
                  <div style={s.field}>
                    <label style={s.lbl}>Broj računa (RSD)</label>
                    {partnerAccounts.length > 1 ? (
                      <>
                        {/* A number that is none of the saved accounts needs a
                            row of its own, or the select lights up the FIRST
                            account instead — a different account from the one
                            that will be paid, shown as though it were chosen. */}
                        <select style={s.select} value={selectedAccountId} onChange={e => handleAccountSelect(e.target.value)}>
                          {!selectedAccountId && <option value="">Uneto ručno — nije sačuvan račun</option>}
                          {partnerAccounts.map(acc => (
                            <option key={acc.id} value={acc.id}>{acc.account_number}{acc.bank_name ? ` — ${acc.bank_name}` : ''}{accountSuffix(acc)}{acc.is_primary ? ' ★' : ''}</option>
                          ))}
                        </select>
                        {!selectedAccountId && (
                          <input style={{ ...s.input, marginTop: '4px' }} value={accNum}
                            onChange={e => setAccNum(e.target.value)} placeholder="Tekući račun partnera" />
                        )}
                      </>
                    ) : (
                      <input style={s.input} value={accNum} onChange={e => setAccNum(e.target.value)} placeholder="Tekući račun partnera" />
                    )}
                    {partnerAccounts.length > 0 && <div style={{ fontSize: '10px', color: DIALOG.accent, marginTop: '2px' }}>Pronađeno računa: {partnerAccounts.length}</div>}
                    {accountIsNew && (
                      <button type="button" style={{ ...s.linkBtn, fontSize: '11px' }} onClick={saveAccountToPartner}
                        title={`Čuva ${formatAccount(accNum)}${bankNameForAccount(accNum) ? ` (${bankNameForAccount(accNum)})` : ''} kod partnera`}>
                        + Sačuvaj račun kod partnera
                      </button>
                    )}
                    {accountSaved && <div style={{ fontSize: '10px', color: accountSaved.startsWith('Račun nije') ? DIALOG.red : DIALOG.accent, marginTop: '2px' }}>{accountSaved}</div>}
                  </div>
                  <div style={s.field}>
                    <label style={s.lbl}>Model</label>
                    <input style={s.input} value={model} onChange={e => setModel(e.target.value)} placeholder="npr. 97" />
                  </div>
                  <div style={s.field}>
                    <label style={s.lbl}>Poziv na broj</label>
                    <input style={s.input} value={refNum} onChange={e => setRefNum(e.target.value)} placeholder="Auto = broj fakture" />
                    {invoiceNumber && refNum === invoiceNumber && <div style={{ fontSize: '10px', color: DIALOG.accent, marginTop: '2px' }}>Auto iz broja fakture</div>}
                  </div>
                </div>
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
                  <input type="checkbox" checked={isIndexed} onChange={e => switchIndexed(e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                  <span style={{ ...s.toggleSlider, background: isIndexed ? DIALOG.accent : DIALOG.border }} />
                </label>
              </div>
              {isIndexed && (
                <div style={{ marginBottom: '10px' }}>
                  <div style={s.row2}>
                    <div style={s.field}>
                      <label style={s.lbl}>Valuta indeksacije</label>
                      <select style={s.input} value={indexCurrency}
                        onChange={e => setIndexCurrency(e.target.value)}>
                        {indexCurrencyOptions(currency, indexCurrency).map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                    <div style={s.field}>
                      <label style={s.lbl}>Iznos u valuti indeksacije</label>
                      <input type="number" style={s.input} value={indexAmount} placeholder="0,00"
                        onChange={e => { indexTyped.current = true; setIndexAmount(e.target.value); setIndexRateMissing(null) }} />
                    </div>
                  </div>
                  {indexRateMissing && (
                    <div style={{ fontSize: '11px', color: DIALOG.red, marginTop: '4px' }}>
                      Kurs {indexRateMissing} na datum fakture nije dostupan — unesite iznos u {indexCurrency}.
                    </div>
                  )}
                  {!indexProposing && signedIndexAmount(parseFloat(amount), parseFloat(indexAmount)) === null && (
                    <div style={{ fontSize: '11px', color: DIALOG.amber, marginTop: '4px' }}>{NO_INDEX_AMOUNT}</div>
                  )}
                  {indexToday === 'missing' && (
                    <div style={{ fontSize: '11px', color: DIALOG.red, marginTop: '4px' }}>{RATE_UNAVAILABLE}</div>
                  )}
                  {indexToday && indexToday !== 'missing' && (
                    <div style={{ fontSize: '11px', color: DIALOG.accent, marginTop: '4px' }}>
                      {todayLine(parseFloat(indexAmount), indexCurrency, indexToday.value, currency, indexToday.rate)}
                    </div>
                  )}
                </div>
              )}
              {linkedTxId && (
                <div style={{ ...s.infoBox, marginBottom: '10px', background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue, fontSize: '11px' }}>
                  🔗 Iznos je preuzet iz direktne transakcije. Izmenite ga ako se iznos fakture razlikuje.
                </div>
              )}
              <div style={{ ...s.infoBox, margin: '10px 0' }}>
                {currency === 'RSD'
                  ? 'Knjiži se u RSD; iznos u EUR daje kurs NBS za EUR na datum fakture.'
                  : `Srednji kurs NBS na datum fakture, u RSD za 1 ${currency || 'jedinicu'}.`}
              </div>
              <div style={s.row2}>
                <div style={s.field}>
                  <label style={s.lbl}>Iznos ({currency || '—'}) <span style={s.req}>*</span></label>
                  <input type="number" style={{ ...s.input, ...(fieldErr('amount') ? s.inputError : {}) }} value={amount}
                    onChange={e => { setAmount(e.target.value); touch('amount') }} onBlur={() => touch('amount')} placeholder="0.00" />
                  {fieldErr('amount') && <span style={s.errorMsg}>{fieldErr('amount')}</span>}
                </div>
                <div style={s.field}>
                  <label style={s.lbl}>{currency && currency !== 'RSD' ? `RSD za 1 ${currency}` : 'RSD za 1 EUR'} <span style={s.req}>*</span></label>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    {currency && currency !== 'RSD' ? (
                      <input type="number" style={{ ...s.input, flex: 1, ...(fieldErr('exRate') ? s.inputError : {}) }} value={exRate}
                        onChange={e => typeRate('ex', e.target.value)} onBlur={() => touch('exRate')}
                        placeholder="Kliknite Preuzmi" />
                    ) : (
                      <input type="number" style={{ ...s.input, flex: 1, ...(fieldErr('exRate') ? s.inputError : {}) }} value={eurRate}
                        onChange={e => typeRate('eur', e.target.value)} onBlur={() => touch('exRate')}
                        placeholder="Kliknite Preuzmi" />
                    )}
                    <button style={s.fetchBtn} onClick={() => fetchRate()} disabled={fetchingRate || !currency}>{fetchingRate ? '...' : 'Preuzmi'}</button>
                  </div>
                  {currency === 'USD' && (
                    <input type="number" style={{ ...s.input, marginTop: '6px' }} value={eurRate}
                      onChange={e => typeRate('eur', e.target.value)} onBlur={() => touch('exRate')}
                      placeholder="RSD za 1 EUR" aria-label="RSD za 1 EUR" />
                  )}
                  {rateSource && <div style={{ fontSize: '11px', color: rateMissing ? 'var(--red)' : DIALOG.accent, fontWeight: rateMissing ? 600 : 400, marginTop: '4px' }}>Izvor: {rateSource}</div>}
                  {fieldErr('exRate') && <span style={s.errorMsg}>{fieldErr('exRate')}</span>}
                </div>
              </div>
              <div style={s.convRow}>
                <div><div style={s.convLabel}>Iznos fakture</div><div style={s.convVal}>{amount ? fmtLocal(parseFloat(amount), currency) : '—'}</div></div>
                <div style={{ fontSize: '20px', color: DIALOG.faint, alignSelf: 'flex-end', paddingBottom: '4px' }}>→</div>
                <div><div style={s.convLabel}>RSD (knjiženo)</div><div style={{ ...s.convVal, color: DIALOG.accent }}>{book.amounts ? fmtMoney(amountRsd, 'RSD') : '—'}</div></div>
                <div><div style={s.convLabel}>EUR</div><div style={{ ...s.convVal, color: DIALOG.accent }}>{book.amounts ? fmtMoney(amountEur, 'EUR') : '—'}</div></div>
              </div>
              {dueDate && <div style={{ ...s.infoBox, marginTop: '12px', background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber }}>📅 Datum dospeća: <strong>{dueDate}</strong></div>}
            </div>
          )}

          {/* ── STEP 3 ── */}
          {step === 3 && noPl && (
            <div style={{ ...s.infoBox, margin: '10px 0' }}>
              {DOCUMENT_TYPE_LABEL[docType]} ne ulazi u troškove (bez uticaja na P&L). Trošak se knjiži konačnim računom.
            </div>
          )}
          {step === 3 && noPl && invType === 'revenue' && classificationPanel}
          {step === 3 && !noPl && (
            <>
              {/* ONE BILL, SEVERAL COSTS.
                  Above the classification rather than below it, because the
                  first question is how many expenses this is — and if it is
                  more than one, the fields underneath stop being the answer
                  and become the fallback the rest of the application reads. */}
              {/* A rent invoice stays on its lease's project, whole. */}
              {!invoice?.lease_id && <SplitEditor
                parent={splitParent}
                lines={splitLines}
                onChange={changeSplitLines}
                companyId={companyId || null}
                scripts={quickFillScripts as any}
                classification={{ plCategories, plSubcategories, departments }}
                client={supabase}
                onScriptsChanged={() => { fetchScripts(supabase).then(setQuickFillScripts as any) }}
                hint="Jedna faktura, dva ili više troškova — npr. laptop i godinu dana podrške."
              />}
              {linkedTxId && (
                <div style={{ ...s.infoBox, marginBottom: '16px', background: DIALOG.blueFill, borderColor: DIALOG.blue, color: DIALOG.blue }}>
                  🔗 Povezano sa direktnom transakcijom — P&L polja su popunjena automatski. Izmene se pri knjiženju prenose na transakciju.
                </div>
              )}
              {invType === 'expense' && (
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
                        P&amp;L čita podelu; ovo je ono pod čim glavna knjiga vodi fakturu.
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
                        <label style={s.lbl}>P&L kategorija {!linkedTxId && <span style={s.req}>*</span>}</label>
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
                        <label style={s.lbl}>Sektor {!linkedTxId && <span style={s.req}>*</span>}</label>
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

                  {/* ── Raspored i rate ── */}
                  {spreadPlanOffered && spreadPanel}
                </>
              )}

              {invType === 'revenue' && (
                <div style={s.section}>
                  <div style={s.sectionTitle}>Podaci o prihodu</div>
                  <div style={s.field}>
                    <label style={s.lbl}>Vrsta prihoda <span style={s.req}>*</span></label>
                    <select style={{ ...s.select, ...(fieldErr('revStream') ? s.inputError : {}) }} value={revStream}
                      onChange={e => { setRevStream(e.target.value); setRevStreamChosen(true); touch('revStream') }} onBlur={() => touch('revStream')}>
                      <option value="">Izaberite vrstu prihoda…</option>
                      {revenueStreams.map(r => <option key={r}>{r}</option>)}
                    </select>
                    {fieldErr('revStream') && <span style={s.errorMsg}>{fieldErr('revStream')}</span>}
                  </div>
                  {lockedLease && (
                    <div style={{ fontSize: '11.5px', color: DIALOG.dim, marginTop: '6px', lineHeight: 1.5 }}>
                      Faktura zakupa{invoice.service_month ? ` za ${String(invoice.service_month).slice(0, 7)}` : ''} — ostaje vezana za ugovor o zakupu i svoj mesec.
                    </div>
                  )}
                </div>
              )}
              {invType === 'revenue' && classificationPanel}

              {hasOldDeduction && (
                <div style={s.section}>
                  <div style={s.sectionTitle}>Odbijeni avans</div>
                  {!advanceEligible ? (
                    <div style={{ fontSize: '11.5px', color: DIALOG.dim, lineHeight: 1.5 }}>
                      Avans se odbija samo na izlaznoj fakturi koja je na jednom projektu i nije podeljena.
                    </div>
                  ) : (
                    <>
                      <div style={{ fontSize: '11.5px', color: DIALOG.dim, marginBottom: '8px', lineHeight: 1.5 }}>
                        Preostali avans na projektu:{' '}
                        <strong style={{ color: DIALOG.text }}>
                          {!advanceBalance || (advanceBalance.received_rsd === 0 && advanceBalance.deducted_rsd === 0)
                            ? 'nema primljenog avansa'
                            : advanceBalance.currency && advanceBalance.remaining !== null
                              ? fmtMoney(advanceBalance.remaining, advanceBalance.currency)
                              : `${fmtMoney(advanceBalance.remaining_rsd, 'RSD')} · ${fmtMoney(advanceBalance.remaining_eur, 'EUR')}`}
                        </strong>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <input type="number" min="0" step="0.01"
                          style={{ ...s.input, flex: 1, ...(fieldErr('advance') ? s.inputError : {}) }}
                          value={advanceInput}
                          onChange={e => { setAdvanceInput(e.target.value); touch('advance') }}
                          onBlur={() => touch('advance')}
                          placeholder={`0.00 ${currency || ''}`} />
                        {advanceBalance && advanceBalance.currency === (currency || 'RSD') && (advanceBalance.remaining || 0) > 0 && (
                          <button style={s.linkBtn} onClick={() => {
                            const max = Math.min(advanceBalance.remaining || 0, parseFloat(amount) || 0)
                            setAdvanceInput(String(round2(max))); touch('advance')
                          }}>Odbij preostali</button>
                        )}
                      </div>
                      {fieldErr('advance') && <span style={s.errorMsg}>{fieldErr('advance')}</span>}
                      {advanceOwn > 0 && (
                        <div style={{ fontSize: '11.5px', color: DIALOG.dim, marginTop: '6px' }}>
                          Za naplatu: <strong style={{ color: DIALOG.text }}>{fmtMoney(amountDue, currency || 'RSD')}</strong>
                          {' '}(prihod ostaje pun iznos fakture)
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              <div style={s.section}>
                <div style={s.sectionTitle}>Oznake i napomena</div>
                <div style={s.tagRow}>
                  {['Recurring', 'Prepayment', 'Accrual', 'Capital expenditure', 'Tax deductible', 'Reimbursable'].map(t => (
                    <span key={t} style={{ ...s.tag, ...(tags.includes(t) ? s.tagActive : {}) }} onClick={() => toggleTag(t)}>{TAG_LABEL[t] || t}</span>
                  ))}
                </div>
                <div style={{ marginTop: '12px' }}>
                  <label style={s.lbl}>Napomena</label>
                  <textarea style={s.textarea} value={note} onChange={e => setNote(e.target.value)} placeholder="Dodatne napomene…" />
                </div>
              </div>
            </>
          )}

          {/* ── STEP 4 ── */}
          {step === 4 && (
            <div style={s.section}>
              <div style={s.sectionTitle}>Pregled pre knjiženja</div>

              {/* The split belongs in the review for the same reason every
                  other figure does: this is the page somebody checks before
                  the entry exists. */}
              {splitLines.length > 0 && (
                <div style={{ ...s.infoBox, marginBottom: '16px', ...(whySplit
                  ? { background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber }
                  : {}) }}>
                  <div style={{ fontWeight: 500, marginBottom: '4px' }}>
                    Podela na {countOf(splitLines.length, 'trošak', 'troška', 'troškova')}
                  </div>
                  {splitLines.map((l, i) => (
                    <div key={l.key} style={{ fontSize: '11.5px', opacity: 0.9, lineHeight: 1.7 }}>
                      {i + 1}. {[l.pl_category, l.pl_subcategory, l.department]
                        .filter(Boolean).join(' › ') || 'ništa nije izabrano'}
                      {' · '}{projectLabelById(projects, l.project_id)}
                      {' — '}
                      <strong>
                        {currency ? fmtMoney(l.amount || 0, currency) : fmtNum(l.amount || 0)}
                      </strong>
                    </div>
                  ))}
                  {whySplit && <div style={{ fontSize: '11.5px', marginTop: '6px' }}>{whySplit}</div>}
                </div>
              )}

              {(spreading || planning) && (
                <div style={{ ...s.infoBox, marginBottom: '16px', ...(whySpreadNow || whyPlanNow
                  ? { background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber }
                  : {}) }}>
                  {spreading && <div>{`Raspored: ${whySpreadNow || spreadLine || '—'}`}</div>}
                  {planning && <div>{whyPlanNow || `Rate: ${planN}, prva ${planFirst}, zatim svakog ${planDayN}. u mesecu`}</div>}
                  {savedPlanTable}
                </div>
              )}

              {isValid ? (
                <div style={{ ...s.infoBox, marginBottom: '16px', display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <span>✅</span>
                  <div>
                    <div style={{ fontWeight: '500', marginBottom: '2px' }}>Sva polja su ispravna — spremno za knjiženje</div>
                    <div style={{ fontSize: '11px', opacity: 0.85 }}>{spreadLine ? `Faktura utiče na P&L u mesečnim delovima: ${spreadLine}.` : linkedTxId ? 'Faktura će biti uparena. P&L polja se usklađuju sa direktnom transakcijom.' : noPl ? `${DOCUMENT_TYPE_LABEL[docType]} ne utiče na P&L.` : `Faktura utiče na P&L na datum ${invoiceDate}.`}</div>
                  </div>
                </div>
              ) : (
                <div style={{ ...s.validationBanner, marginBottom: '16px', position: 'relative' }}>
                  <span>⚠️</span>
                  <div>
                    <div style={{ fontWeight: '500', fontSize: '12px' }}>Nedostaju obavezna polja: {totalErrors}</div>
                    <div style={{ fontSize: '11px', marginTop: '2px' }}>{Object.values(errors).join(' · ')}</div>
                  </div>
                </div>
              )}
              {[
                { title: 'Podaci o fakturi', rows: [
                  ['Firma', companies.find(c => c.id === companyId)?.name || '—'],
                  ['Partner', showNewPartner ? newPartnerName : (partners.find(p => p.id === partnerId)?.name || partnerSearch || '—')],
                  ['Broj fakture', invoiceNumber || '—'],
                  ['Datum fakture', invoiceDate || '—'],
                  ['Datum dospeća', dueDate || '—'],
                  ['Tip', invType === 'revenue' ? 'Izlazna' : 'Ulazna'],
                  ['Uticaj na P&L', spreadLine ? `✅ Da, u ${countOf(spreadN, 'mesečnom delu', 'mesečna dela', 'mesečnih delova')}` : linkedTxId ? '❌ Nema — upareno sa direktnom transakcijom' : noPl ? `❌ Nema — ${DOCUMENT_TYPE_LABEL[docType].toLowerCase()}` : '✅ Da'],
                ]},
                { title: 'Iznosi', rows: [
                  ['Originalni iznos', amount ? fmtLocal(parseFloat(amount), currency) : '—'],
                  ['Kurs', book.amounts ? `${fmtNum(book.amounts.exchange_rate, 4)} RSD/${currency} · EUR ${fmtNum(book.amounts.eur_rate, 4)} (${rateSource || 'ručno'})` : 'nije dostupno'],
                  ['RSD (knjiženo)', book.amounts ? fmtMoney(amountRsd, 'RSD') : '—'],
                  ['EUR', book.amounts ? fmtMoney(amountEur, 'EUR') : '—'],
                  ...(advanceOwn > 0 ? [
                    ['Odbijeni avans', `${fmtMoney(advanceOwn, currency || 'RSD')}${advanceBook && currency !== 'RSD' ? ` · ${fmtMoney(advanceBook.advance_deducted_rsd, 'RSD')}` : ''}`],
                    ['Za naplatu', `${fmtMoney(amountDue, currency || 'RSD')}${advanceBook && book.amounts ? ` · ${fmtMoney(round2(amountRsd - advanceBook.advance_deducted_rsd), 'RSD')} · ${fmtMoney(round2(amountEur - advanceBook.advance_deducted_eur), 'EUR')}` : ''}`],
                  ] : []),
                ]},
                { title: 'P&L i novčani tok', rows: [
                  ['P&L kategorija', plCatName || '—'],
                  ['Sektor', deptName || '—'],
                  ['Projekat', splitActive ? 'Po stavkama podele' : projectLabelById(projects, projectId)],
                  ['Novčani tok', cfLabel()],
                ]},
              ].map(sec => (
                <div key={sec.title} style={s.reviewSection}>
                  <div style={s.reviewTitle}>{sec.title}</div>
                  <table style={{ width: '100%', borderCollapse: 'collapse' as const, fontSize: '13px' }}>
                    {sec.rows.map(([k, v]) => (
                      <tr key={k}>
                        <td style={{ color: DIALOG.dim, padding: '5px 0', width: '45%', borderBottom: '0.5px solid ' + DIALOG.borderSoft }}>{k}</td>
                        <td style={{ fontWeight: '500', color: DIALOG.text, padding: '5px 0', borderBottom: '0.5px solid ' + DIALOG.borderSoft }}>{v}</td>
                      </tr>
                    ))}
                  </table>
                </div>
              ))}
            </div>
          )}
        </div>

        {delPreview && (
          <div data-testid="delete-panel" style={{ ...s.validationBanner, background: DIALOG.redFill, borderColor: DIALOG.red, color: DIALOG.text, margin: '0 1.5rem 0.75rem' }}>
            <div style={{ flex: 1, fontSize: '12px', lineHeight: 1.5 }}>
              <div style={{ fontWeight: '500' }}>Brisanje fakture {delPreview.invoice_number || ''}</div>
              {deleteConsequences(delPreview).map((line, i) => <div key={i} style={{ marginTop: '4px' }}>{line}</div>)}
              <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                <button style={{ ...s.btnPrimary, background: DIALOG.red, color: 'var(--white)' }} disabled={delBusy} onClick={confirmDelete}>
                  {delBusy ? 'Brisanje…' : 'Obriši'}
                </button>
                <button style={s.btnGhost} disabled={delBusy} onClick={() => setDelPreview(null)}>Odustani</button>
              </div>
            </div>
          </div>
        )}

        <div style={s.footer}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', color: DIALOG.dim }}>Korak {step} od 4</span>
            {canDeleteInvoice && !delPreview && (
              <button style={{ ...s.btnGhost, color: DIALOG.red, padding: '4px 10px', fontSize: '12px' }} disabled={delBusy} onClick={askDelete}>
                Obriši fakturu i sve vezano
              </button>
            )}
            {totalErrors > 0 && touched.companyId && (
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
                style={{ ...s.btnPrimary, opacity: saving || whySplit || whySpreadNow || whyPlanNow || insertedId ? 0.55 : 1 }}
                onClick={handlePost}
                disabled={saving || !!whySplit || !!whySpreadNow || !!whyPlanNow || !!insertedId}
                title={whySplit || whySpreadNow || whyPlanNow || (insertedId ? 'Faktura je već sačuvana. Ponovno knjiženje bi dodalo drugu.' : undefined)}>
                {saving ? 'Čuvanje…' : isEdit ? 'Sačuvaj izmene' : 'Proknjiži fakturu'}
              </button>
            )}
          </div>
        </div>
      </div>

      {partnerDialogOpen && (
        <PartnerDialog
          initialName={partnerDialogInitialName}
          initialAccountNumber=""
          initialTaxId={sefSupplier?.taxId || ''}
          initialRegistrationNumber={sefSupplier?.registrationNumber || ''}
          initialAddress={sefSupplier?.address || ''}
          initialCity={sefSupplier?.city || ''}
          onClose={() => setPartnerDialogOpen(false)}
          onSaved={(newPartner) => {
            setPartners(prev => [...prev, newPartner])
            setPartnerId(newPartner.id)
            setPartnerSearch(newPartner.name)
            // Made from the document's party: the one partner besides the
            // matched one that the document may complete.
            // Only while it is still that party: the form may have been
            // retyped into another company, which the document must not fill.
            if (sefSupplier && isFromDocument(newPartner, sefSupplier)) setCreatedFromBillId(newPartner.id)
            setPartnerDialogOpen(false)
          }}
        />
      )}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  ...chrome,

  dialog: { background: DIALOG.panel, borderRadius: '16px', width: '800px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' },

  invBadge: { fontSize: '10px', fontWeight: '500', padding: '3px 8px', borderRadius: '20px', background: 'var(--entity-constel-a20)', color: DIALOG.accent, border: '0.5px solid var(--entity-constel-a30)' },
  stepsBar: { display: 'flex', alignItems: 'center', padding: '0.75rem 1.5rem', borderBottom: '0.5px solid ' + DIALOG.border, gap: 0, overflowX: 'auto' },
  stepItem: { display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', padding: '4px 8px', borderRadius: '8px', whiteSpace: 'nowrap' as const },
  stepNum: { width: '22px', height: '22px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: '500', background: DIALOG.raised, color: DIALOG.dim, border: '0.5px solid ' + DIALOG.border, flexShrink: 0 },
  stepActive: { background: DIALOG.accent, color: DIALOG.onAccent, borderColor: DIALOG.accent },
  stepDone: { background: DIALOG.accentFill, color: DIALOG.accent, borderColor: DIALOG.accent },
  stepError: { background: DIALOG.redFill, color: DIALOG.red, borderColor: DIALOG.red },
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
  dropdown: { position: 'absolute' as const, top: '100%', left: 0, right: 0, background: DIALOG.panel, border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', zIndex: 100, boxShadow: '0 4px 12px var(--shade-a08)', marginTop: '2px', maxHeight: '200px', overflowY: 'auto' as const },
  dropdownItem: { padding: '8px 12px', fontSize: '13px', color: DIALOG.text, cursor: 'pointer', borderBottom: '0.5px solid ' + DIALOG.borderSoft },
  linkBtn: { background: 'none', border: 'none', color: DIALOG.accent, fontSize: '12px', cursor: 'pointer', padding: '4px 0', fontFamily: 'system-ui,sans-serif' },
  typeRow: { display: 'flex', gap: '8px' },
  typeChip: { flex: 1, padding: '9px 12px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.raised, fontSize: '13px', cursor: 'pointer', textAlign: 'center' as const, fontWeight: '500', color: DIALOG.dim },
  typeChipExpense: { border: '2px solid ' + DIALOG.red, background: DIALOG.redFill, color: DIALOG.red },
  typeChipRevenue: { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill, color: DIALOG.accent },
  infoBox: { background: DIALOG.accentFill, border: '0.5px solid ' + DIALOG.accent, borderRadius: '8px', padding: '8px 12px', fontSize: '12px', color: DIALOG.accent },
  allocGrid: { display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: '8px' },
  allocBtn: { border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', padding: '8px 6px', background: DIALOG.raised, cursor: 'pointer', textAlign: 'center' as const },
  allocBtnActive: { border: '2px solid ' + DIALOG.accent, background: DIALOG.accentFill },
  allocLabel: { fontSize: '11px', fontWeight: '500', color: DIALOG.text },
  allocSub: { fontSize: '10px', color: DIALOG.dim, marginTop: '2px' },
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
  reconcileBox: { background: DIALOG.blueFill, border: '0.5px solid ' + DIALOG.blue, borderRadius: '10px', padding: '14px 16px' },
  linkedTxCard: { background: DIALOG.accentFill, border: '0.5px solid ' + DIALOG.accent, borderRadius: '8px', padding: '10px 12px' },
  unlinkBtn: { fontFamily: 'system-ui,sans-serif', fontSize: '11px', padding: '4px 10px', border: '0.5px solid ' + DIALOG.red, borderRadius: '6px', background: 'transparent', color: DIALOG.red, cursor: 'pointer', whiteSpace: 'nowrap' as const },
  txList: { display: 'flex', flexDirection: 'column' as const, gap: '4px', maxHeight: '220px', overflowY: 'auto' as const },
  txRow: { display: 'flex', alignItems: 'center', gap: '12px', padding: '8px 10px', border: '0.5px solid ' + DIALOG.border, borderRadius: '8px', background: DIALOG.panel, cursor: 'pointer' },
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
