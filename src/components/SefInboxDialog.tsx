import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { supabase } from '../supabase'
import { DIALOG, chrome } from './dialogTheme'
import PartnerDialog from './PartnerDialog'
import InvoiceDialog from './InvoiceDialog'
import { fetchAllPages } from '../utils/fetchAllPages'
import { plural } from '../utils/plural'
import { findLikelyDuplicate, type LedgerInvoice } from '../services/sef/sefDuplicate'
import { matchSupplier, type PartnerLite, type SupplierMatch } from '../services/sef/matchPartner'
import { matchCompany, type CompanyLite } from '../services/sef/matchCompany'
import { sharedIdentifier, sharedIdentifierSentence, type SefSupplier, type SharedIdentifier } from '../services/sef/supplierIdentity'
import { proposeClassification, type PastInvoice, type Proposal } from '../services/sef/proposeClassification'
import { parseUbl } from '../services/sef/ublInvoice'
import { draftFromUbl, reviewNotesFor, bookedDateOf } from '../services/sef/draftFromUbl'
import {
  sefPdfUrl, sefObjectUrl, attachmentsByInbox, attachmentLabel, offersRefetchPdf, refetchSefPdf,
  openInNewTab, ATTACHMENT_COLUMNS, type SefAttachmentRow,
} from '../services/sef/sefPdf'
import {
  decideOnSef, readSefDecisionsEnabled, decisionActions, SWITCH_OFF_MESSAGE, type SefDecision,
} from '../services/sef/sefDecide'
import { sefDecisionGuard, sefOutsideBadge, sefStatusRank } from '../services/sef/sefDecisionGuard'
import { sefStatusWord, sefStatusTone, type SefStatusTone } from '../services/sef/sefStatusWords'
import { useAuth } from '../contexts/AuthContext'
import { fetchScripts } from '../services/quickFillStore'
import { getBookRates, rateFor } from '../services/bookAmounts'
import type { ScriptLike } from '../services/expenseSplit'
import { fetchesQuietly, runLimited } from '../services/sef/documentPrefetch'
import {
  loadInstalmentCandidates, loadDayRates, proposeInstalment, rememberedCredits,
  rememberedCreditNames, rememberedSentence, rememberedRateMissing,
  linkToInstalment, differenceSentence, differs, needsRate, rankInstalments,
  basisOf, figureOf, hasWholeAmount, PRINCIPAL_NOTE,
  type InstalmentCandidate, type InvoiceFacts, type DayRates, type LinkBasis,
} from '../services/sef/creditInterestLink'
import SefCreditLinkChooser from './SefCreditLinkChooser'
import { fmtDate, fmtAmount } from './sefFormat'
import { loadBooksStart } from '../services/sef/archiveClient'
import {
  isBeforeBooks, markLabel, ignoreAllLabel, confirmIgnoreAll, ignoredLine, ignoredFlag, proposalLine, linkedLine,
  linkFailedLine, ignoreRows, unignoreRows, loadOpeningProposals, linkOpeningRow, BEFORE_BOOKS_TEXT, type OpeningCandidate,
} from '../services/sef/beforeBooks'
import { isVoidedOnSef } from '../services/sef/salesDraft'

// The inbox of invoices SEF has sent us.
//
// One asymmetry shapes the whole screen. Fetching an invoice's DOCUMENT moves
// its status in SEF from New to Seen, and the owner's accounting firm reads
// the same mailbox and relies on that status. So everything the owner needs to
// DECIDE — supplier, number, amount, dates — is already on the row, declining
// is a write to our own table and never touches SEF, and "Open and book" says
// what it costs before the click.

interface Props {
  onClose: () => void
  /** Called once an invoice has been booked and its row marked. */
  onImported: () => void
}

type State = 'pending' | 'imported' | 'dismissed' | 'linked' | 'ignored'
type Filter = State | 'all'

interface SefRow {
  id: string
  /** The company SEF delivered it to; a link goes to that company's credits only. */
  company_id?: string | null
  sef_invoice_id: number
  document_number: string | null
  document_type: string | null
  supplier_name: string | null
  supplier_vat_number: string | null
  supplier_registration_number: string | null
  amount: number | null
  currency: string | null
  delivery_date: string | null
  due_date: string | null
  sent_date: string | null
  sef_status: string | null
  state: State
  dismiss_reason: string | null
  dismissed_at: string | null
  imported_at: string | null
  ubl_fetched_at: string | null
  /** Set once the invoice's PDF is kept in the private `sef-pdf` bucket. */
  pdf_path: string | null
  /** Which PDF that is: SEF's rendering of the invoice, or (older rows, or no
   *  rendering) a supplier attachment. */
  pdf_kind?: string | null
  pdf_note?: string | null
  /** The decision SEF has recorded, made from here through `sef-decide`. */
  sef_decision: SefDecision | null
  sef_decision_comment: string | null
  sef_decided_at: string | null
  sef_decided_by_name: string | null
  /** Set while the row is linked to a credit instalment (state `linked`). */
  credit_installment_id?: string | null
  linked_at?: string | null
  /** What the linked invoice covers: 'interest', or 'instalment' (principal + interest). */
  linked_as?: string | null
  /** The turnover date the database keeps (R1); compared with books start, never recomputed here. */
  turnover_date?: string | null
  /** Set while the row is ignored (state `ignored`): its turnover predates books start. */
  ignored_at?: string | null
  ignored_reason?: string | null
}

/** A decision on SEF waiting for its confirmation. */
interface Deciding {
  row: SefRow
  accepted: boolean
}

interface SyncRun {
  started_at: string | null
  finished_at: string | null
  status: string
  error: string | null
}

type LedgerRow = LedgerInvoice & PastInvoice

/** An invoice being booked: the row it came from and what the dialog opens with. */
interface Booking {
  row: SefRow
  draft: Record<string, unknown>
  notes: string[]
  isCreditNote: boolean
  /** The invoice's PDF and the supplier's attachments, saved by the fetch
   *  that opened it: offered in the booking dialog from the start. */
  documents: { label: string; open: () => void }[]
  /** The supplier as the document names it: what a partner created while
   *  booking is created with, and what a matched partner lacking its PIB is
   *  given (supplierIdentity). */
  supplier: SefSupplier
}

// Named, not `*`: the table also holds each invoice's whole UBL document and
// its raw overview, and a list of a few thousand rows has no use for either.
const INBOX_COLUMNS = [
  'id', 'sef_invoice_id', 'document_number', 'document_type', 'supplier_name',
  'supplier_vat_number', 'supplier_registration_number', 'amount', 'currency',
  'delivery_date', 'due_date', 'sent_date', 'sef_status', 'state',
  'dismiss_reason', 'dismissed_at', 'imported_at', 'ubl_fetched_at', 'pdf_path', 'pdf_kind', 'pdf_note',
  'sef_decision', 'sef_decision_comment', 'sef_decided_at', 'sef_decided_by_name',
  'company_id', 'credit_installment_id', 'linked_at', 'linked_as', 'turnover_date', 'ignored_at', 'ignored_reason',
].join(', ')

const LEDGER_COLUMNS = [
  'id', 'invoice_number', 'invoice_date', 'amount', 'currency', 'partner_id',
  'pl_category', 'pl_subcategory', 'department', 'cf_type',
].join(', ')

const STALE_AFTER_MS = 2 * 60 * 60 * 1000

/** The calendar day a moment fell on in Belgrade. The pull window runs on
 *  Belgrade dates, so a bill sent at 23:30 UTC must read as the next day here
 *  or the screen disagrees with the window that caught it by one day. */
// `en-CA` is not a display format: it is the shortest route to a YYYY-MM-DD
// key, which is what this is compared on. Nothing here reaches the screen.
const belgrade = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Belgrade' })
function belgradeDay(moment: string | null | undefined): string {
  if (!moment) return ''
  const d = new Date(moment)
  return isNaN(d.getTime()) ? '' : belgrade.format(d)
}

function fmtMoment(value: string): string {
  const d = new Date(value)
  if (isNaN(d.getTime())) return value
  return d.toLocaleString('sr-Latn-RS', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function ago(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60000))
  if (minutes < 1) return 'upravo sada'
  if (minutes < 60) return `pre ${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `pre ${hours} h`
  const days = Math.round(hours / 24)
  return `pre ${days} ${plural(days, 'dan', 'dana', 'dana')}`
}

const isCreditNote = (r: SefRow) => /credit/i.test(r.document_type || '')

/** `partners.tax_id` holds bare digits; an identifier with none is no identifier. */
const digitsOrNull = (s: string | null | undefined): string | null => (s || '').replace(/\D/g, '') || null

/** A failed call's real reason is in the response body, not in `message`. */
async function reasonFrom(err: any): Promise<string> {
  try {
    const body = await err?.context?.json?.()
    if (body?.error) return String(body.error)
    if (body?.message) return String(body.message)
  } catch { /* the body was not JSON; fall through to the client's own words */ }
  return err?.message || 'Poziv nije uspeo.'
}

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'pending', label: 'Na čekanju' },
  { key: 'imported', label: 'Proknjižene' },
  { key: 'dismissed', label: 'Odbijene' },
  { key: 'ignored', label: BEFORE_BOOKS_TEXT.ignoredTab },
  { key: 'linked', label: 'Vezane za kredite' },
  { key: 'all', label: 'Sve' },
]

const EMPTY_TEXT: Record<Filter, string> = {
  pending: 'Ništa ne čeka. Nove fakture se pojavljuju ovde posle sledećeg povlačenja.',
  imported: 'Još ništa nije proknjiženo iz SEF-a.',
  dismissed: 'Nijedna faktura nije odbijena.',
  ignored: BEFORE_BOOKS_TEXT.ignoredEmpty,
  linked: 'Nijedna faktura još nije povezana sa ratom kredita.',
  all: 'Sanduče je prazno.',
}

export default function SefInboxDialog({ onClose, onImported }: Props) {
  const [rows, setRows] = useState<SefRow[]>([])
  const [ledger, setLedger] = useState<LedgerRow[]>([])
  const [partners, setPartners] = useState<PartnerLite[]>([])
  const [companies, setCompanies] = useState<CompanyLite[]>([])
  const [scripts, setScripts] = useState<ScriptLike[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<Filter>('pending')
  const [lastPull, setLastPull] = useState<SyncRun | null>(null)
  const [lastFailure, setLastFailure] = useState<SyncRun | null>(null)
  const [pullFrom, setPullFrom] = useState('')
  const [declining, setDeclining] = useState<SefRow | null>(null)
  const [reason, setReason] = useState('')
  const [newSupplier, setNewSupplier] = useState<SefSupplier | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [booking, setBooking] = useState<Booking | null>(null)
  const [inboxFailed, setInboxFailed] = useState(false)
  // The refusal belongs to the row it is about: a banner at the top of a long
  // scroll is off-screen from the button that was pressed.
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null)
  const [rowNotice, setRowNotice] = useState<{ id: string; text: string } | null>(null)
  // The supplier's PDF attachments, by inbox row, and the row whose list is open.
  const [attachments, setAttachments] = useState<Map<string, SefAttachmentRow[]>>(new Map())
  const [attachmentsOpen, setAttachmentsOpen] = useState<string | null>(null)
  // Accepting or rejecting ON SEF. Off until an administrator turns it on, and
  // only for the people who keep the books.
  const { canEdit: keepsBooks } = useAuth()
  const [decisionsEnabled, setDecisionsEnabled] = useState(false)
  const [deciding, setDeciding] = useState<Deciding | null>(null)
  const [decisionComment, setDecisionComment] = useState('')
  // Every credit instalment, for linking a bank's interest invoice to one, and
  // the row whose chooser is open.
  const [instalments, setInstalments] = useState<InstalmentCandidate[]>([])
  const [linking, setLinking] = useState<SefRow | null>(null)
  // NBS rates by day, for an invoice in another currency than the credit;
  // a day that could not be read keeps its reason.
  const [dayRates, setDayRates] = useState<Map<string, DayRates | { problem: string }>>(new Map())
  const ratesAsked = useRef(new Set<string>())
  // Books start (Podešavanja → SEF). Without it nothing is marked and nothing
  // can be ignored. Read through the function: `job_config` is not readable here.
  const [booksStart, setBooksStart] = useState<string | null>(null)
  // Opening-balance invoices that may be a marked waiting row, by row id.
  const [proposals, setProposals] = useState<Map<string, OpeningCandidate[]>>(new Map())
  const [proposalProblem, setProposalProblem] = useState('')
  // Rows already asked about, for the life of the dialog: a reload asks only new ones.
  const proposalsAsked = useRef(new Set<string>())

  // State is asynchronous and a double click arrives faster than a render, so
  // the guard is a ref. What a second click would cost is a SEF call and a
  // status change somebody else is watching.
  const inFlight = useRef(false)
  // Rows already reported as booked in this session.
  const markedRows = useRef(new Set<string>())
  const mounted = useRef(true)
  useEffect(() => {
    // Set here as well as cleared below: StrictMode runs mount, cleanup, mount
    // in development, and a flag only ever cleared stays false for good.
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const load = useCallback(async () => {
    const problems: string[] = []
    const today = new Date().toLocaleDateString('en-CA')

    const [inbox, ledgerRows, partnerRows, companyRows, scriptRows, complete, failed, floor, decisionsOn, attachmentRows, instalmentRows, start] = await Promise.all([
      // Paged, because PostgREST caps a response at 1000 rows and says nothing.
      // `nullsFirst: false` because a descending sort otherwise puts undated
      // rows above everything that has a date.
      fetchAllPages<SefRow>((from, to) =>
        supabase.from('sef_inbox').select(INBOX_COLUMNS)
          // The inbox is what the company RECEIVES; its issued invoices are a
          // different queue and a different screen.
          .eq('direction', 'purchase')
          .order('sent_date', { ascending: false, nullsFirst: false }).order('id')
          .range(from, to))
        .catch((e: any) => { problems.push(`Could not read the inbox: ${e?.message || e}`); return null }),
      fetchAllPages<LedgerRow>((from, to) =>
        supabase.from('invoices').select(LEDGER_COLUMNS)
          .eq('type', 'expense')
          // Payroll and split-payment children carry a partner, type 'expense'
          // and a classification of their own. Left in, they enter the
          // per-partner history and make it disagree with itself; every other
          // screen reads through v_invoice_status, which is parent-less only.
          .is('parent_invoice_id', null)
          .order('invoice_date', { ascending: false }).order('id')
          .range(from, to))
        .catch((e: any) => { problems.push(`Could not read the ledger, so duplicates and classifications are not checked: ${e?.message || e}`); return [] as LedgerRow[] }),
      fetchAllPages<PartnerLite>((from, to) =>
        supabase.from('partners').select('id, name, tax_id, registration_number')
          .order('id').range(from, to))
        .catch((e: any) => { problems.push(`Could not read the partners, so suppliers are not matched: ${e?.message || e}`); return [] as PartnerLite[] }),
      // The bill names its addressee by PIB, and the PIB lives on the profile
      // rather than on the company itself. Two small reads joined here, rather
      // than a PostgREST embed whose relationship name this would be guessing
      // at. A profile that cannot be read is reported: without it nothing
      // matches, and a silently empty company field reads as a bill that named
      // nobody.
      Promise.all([
        Promise.resolve(supabase.from('companies').select('id, name').order('name')),
        Promise.resolve(supabase.from('company_profiles').select('company_id, pib, mb')),
      ]).then(([c, prof]: any[]) => {
        if (c.error) throw c.error
        if (prof.error) throw prof.error
        const byCompany = new Map<string, any>()
        ;(prof.data || []).forEach((r: any) => byCompany.set(r.company_id, r))
        return (c.data || []).map((r: any) => ({
          id: r.id, name: r.name,
          pib: byCompany.get(r.id)?.pib ?? null,
          mb: byCompany.get(r.id)?.mb ?? null,
        })) as CompanyLite[]
      }).catch((e: any) => {
        problems.push(`Could not read the companies, so the bill's addressee is not matched: ${e?.message || e}`)
        return [] as CompanyLite[]
      }),
      fetchScripts(supabase).catch(() => []),
      // One row per day for `sef`, reclaimed on every pass — not a history. The
      // newest COMPLETE row is the best available "last successful pull", and
      // it errs toward understating freshness, which is the safe side.
      Promise.resolve(supabase.from('processor_sync_runs')
        .select('started_at, finished_at, status, error')
        .eq('provider', 'sef').eq('status', 'complete')
        .order('finished_at', { ascending: false, nullsFirst: false }).limit(1))
        .then((r: any) => r.data?.[0] ?? null, () => null),
      Promise.resolve(supabase.from('processor_sync_runs')
        .select('started_at, finished_at, status, error')
        .eq('provider', 'sef').eq('status', 'failed')
        .order('started_at', { ascending: false }).limit(1))
        .then((r: any) => r.data?.[0] ?? null, () => null),
      // `job_config` has RLS and no policy, so a direct read comes back empty
      // and the date would print blank. The function is granted for this. It
      // answers with the LATER of the floor and the range's start, so a range
      // that begins long ago returns the floor itself — which is the date the
      // sentence is about. With no range it would return the 45-day window's
      // start instead.
      Promise.resolve(supabase.rpc('sef_pull_window', { p_from: '1900-01-01', p_to: today }))
        .then((r: any) => r.data?.[0]?.date_from ?? '', () => ''),
      // Anything but a readable `true` is off.
      readSefDecisionsEnabled(supabase),
      fetchAllPages<SefAttachmentRow>((from, to) =>
        supabase.from('sef_inbox_attachments').select(ATTACHMENT_COLUMNS)
          .order('id').range(from, to))
        .catch((e: any) => { problems.push(`Could not read the invoices' attachments: ${e?.message || e}`); return [] as SefAttachmentRow[] }),
      loadInstalmentCandidates(supabase)
        .catch((e: any) => { problems.push(`Krediti nisu mogli da se pročitaju, pa fakture ne mogu da se povežu sa ratom: ${e?.message || e}`); return [] as InstalmentCandidate[] }),
      // Unread is unset: nothing is marked, which hides nothing.
      loadBooksStart(supabase as any)
        .catch((e: any) => { problems.push(`${e?.message || e} Fakture sa prometom pre početka knjiga zato nisu označene.`); return null }),
    ])

    if (!mounted.current) return
    // A queue that cannot say what is in it must not say there is nothing, so
    // a failed read is remembered and the body shows the failure alone.
    setInboxFailed(!inbox)
    if (inbox) setRows(inbox)
    setLedger(ledgerRows)
    setPartners(partnerRows)
    setCompanies(companyRows)
    setScripts(scriptRows as ScriptLike[])
    setLastPull(complete)
    setLastFailure(failed)
    // 1900 is the stand-in for "no floor configured".
    setPullFrom(floor && floor > '2000' ? floor : '')
    setDecisionsEnabled(decisionsOn)
    setAttachments(attachmentsByInbox(attachmentRows))
    setInstalments(instalmentRows)
    setBooksStart(start)
    setError(problems.join(' '))
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  // ── The PDFs of waiting invoices, fetched as soon as they are listed ──
  //
  // Only for invoices SEF has already seen or settled, where the fetch changes
  // nothing there (documentPrefetch). Two at a time, each row once per visit,
  // and the row shows its PDF and attachments the moment its own fetch is
  // done. "Otvori i proknjiži" on a row still being fetched waits for it
  // rather than asking SEF a second time.
  const prefetchTried = useRef(new Set<string>())
  const prefetching = useRef(new Map<string, Promise<void>>())
  const [prefetch, setPrefetch] = useState<{ done: number; total: number; failed: number; reason: string } | null>(null)

  /** A row and its attachments read again, after its document was fetched. */
  const refreshRow = useCallback(async (id: string) => {
    const [{ data: fresh }, { data: atts }] = await Promise.all([
      supabase.from('sef_inbox').select(INBOX_COLUMNS).eq('id', id),
      supabase.from('sef_inbox_attachments').select(ATTACHMENT_COLUMNS).eq('inbox_id', id).order('n'),
    ])
    if (!mounted.current) return
    const updated = ((fresh || []) as unknown as SefRow[]).find(r => r.id === id)
    if (updated) setRows(prev => prev.map(r => (r.id === id ? { ...r, ...updated } : r)))
    setAttachments(prev => new Map(prev).set(id, ((atts || []) as SefAttachmentRow[]).filter(a => a.inbox_id === id)))
  }, [])

  /** The document of one row, from the function that keeps its PDFs. Throws the refusal. */
  const fetchDocuments = useCallback(async (id: string) => {
    const { data, error: fnErr } = await supabase.functions.invoke('sef-fetch-invoice', { body: { id } })
    if (fnErr) throw new Error(await reasonFrom(fnErr))
    if (!data || data.error) throw new Error(data?.error || 'Dokument nije mogao da se preuzme.')
    await refreshRow(id)
  }, [refreshRow])

  useEffect(() => {
    if (!keepsBooks) return
    const todo = rows.filter(r => fetchesQuietly(r) && !prefetchTried.current.has(r.id))
    if (todo.length === 0) return
    todo.forEach(r => prefetchTried.current.add(r.id))
    setPrefetch(prev => ({ done: prev?.done ?? 0, total: (prev?.total ?? 0) + todo.length, failed: prev?.failed ?? 0, reason: prev?.reason ?? '' }))
    runLimited(todo, 2, async r => {
      const run = fetchDocuments(r.id)
        .then(() => { if (mounted.current) setPrefetch(p => p && { ...p, done: p.done + 1 }) })
        .catch(e => {
          if (mounted.current) setPrefetch(p => p && { ...p, done: p.done + 1, failed: p.failed + 1, reason: p.reason || (e instanceof Error ? e.message : String(e)) })
        })
        .finally(() => prefetching.current.delete(r.id))
      prefetching.current.set(r.id, run)
      await run
    })
  }, [rows, keepsBooks, fetchDocuments])

  /** Runs one action at a time. Everything that writes, or will fetch, goes through it. */
  const exclusive = async (fn: () => Promise<void>) => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try { await fn() } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { pending: 0, imported: 0, dismissed: 0, ignored: 0, linked: 0, all: rows.length }
    // An ignored row counts only under its own tab, never as waiting.
    rows.forEach(r => { if (r.state in c) c[r.state] += 1 })
    return c
  }, [rows])

  // Waiting rows whose turnover predates books start: marked, and ignorable.
  const marked = useMemo(
    () => rows.filter(r => r.state === 'pending' && isBeforeBooks(r, booksStart)), [rows, booksStart])
  const markedKey = marked.map(r => r.id).join(',')

  // Proposals only for the people who can link one (sef_inbox_link_opening_row
  // is theirs). Each row is asked once for the life of the dialog; a reload asks
  // only rows marked since, and a row that left the queue drops out of `marked`.
  // A voided invoice is never asked: the database never links it.
  useEffect(() => {
    if (!keepsBooks || !booksStart) return
    const todo = marked.filter(r => !isVoidedOnSef(r.sef_status) && !proposalsAsked.current.has(r.id))
    if (todo.length === 0) return
    todo.forEach(r => proposalsAsked.current.add(r.id))
    loadOpeningProposals(supabase, todo.map(r => ({
      rowId: r.id, companyId: r.company_id, direction: 'purchase' as const,
      vatNumber: r.supplier_vat_number, number: r.document_number, documentType: r.document_type,
      amount: r.amount, currency: r.currency,
    }))).then(a => {
      if (!mounted.current) return
      if (a.byRow.size) setProposals(prev => { const next = new Map(prev); a.byRow.forEach((v, k) => next.set(k, v)); return next })
      if (a.problem) setProposalProblem(a.problem)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markedKey, booksStart, keepsBooks])

  // New invoices (still New on SEF) first, the rest in the order they came
  // (newest sent first). The sort is stable, so within each group it holds.
  const visible = useMemo(
    () => (filter === 'all' ? rows : rows.filter(r => r.state === filter))
      .slice().sort((a, b) => sefStatusRank(a.sef_status) - sefStatusRank(b.sef_status)),
    [rows, filter])

  const ledgerByPartner = useMemo(() => {
    const m = new Map<string, LedgerRow[]>()
    ledger.forEach(i => {
      if (!i.partner_id) return
      const list = m.get(i.partner_id)
      if (list) list.push(i); else m.set(i.partner_id, [i])
    })
    return m
  }, [ledger])

  // Matched for the rows on screen only: it compares one row against every
  // partner, and the full list is rarely what is being looked at.
  const matches = useMemo(() => {
    const m = new Map<string, SupplierMatch | null>()
    visible.forEach(r => m.set(r.id, matchSupplier({
      vatNumber: r.supplier_vat_number,
      registrationNumber: r.supplier_registration_number,
      name: r.supplier_name,
    }, partners)))
    return m
  }, [visible, partners])

  // The rows nobody matched because two partners already share the bill's
  // PIB: those name the pair and offer no third.
  const shareds = useMemo(() => {
    const m = new Map<string, SharedIdentifier>()
    visible.forEach(r => {
      if (matches.get(r.id)) return
      const shared = sharedIdentifier({ vatNumber: r.supplier_vat_number, registrationNumber: r.supplier_registration_number }, partners)
      if (shared) m.set(r.id, shared)
    })
    return m
  }, [visible, partners, matches])

  const decline = () => exclusive(async () => {
    if (!declining || !reason.trim()) return
    setError(''); setNotice(''); setRowError(null)
    // `select('id')` so a write that RLS quietly turned into zero rows is
    // told apart from one that worked.
    const { data, error: err } = await supabase.from('sef_inbox').update({
      state: 'dismissed',
      dismiss_reason: reason.trim(),
      dismissed_at: new Date().toISOString(),
    }).eq('id', declining.id).select('id')
    if (err) { setRowError({ id: declining.id, text: err.message }); return }
    if (!data || data.length === 0) { setRowError({ id: declining.id, text: 'Ništa nije promenjeno. Faktura je možda uklonjena ili nije vaša da je odbijete.' }); return }
    setDeclining(null); setReason('')
    await load()
  })

  /**
   * Accepts or rejects the invoice ON SEF, after the confirmation panel.
   *
   * Through `exclusive`, like the fetch: a double click would be a second
   * decision sent to a register, and the call is not safe to repeat. A
   * failure is shown on the row and never retried from here.
   */
  const decideOnSefNow = () => exclusive(async () => {
    if (!deciding) return
    const { row, accepted } = deciding
    setError(''); setNotice(''); setRowError(null); setRowNotice(null)
    const r = await decideOnSef(supabase, { inboxId: row.id, accepted, comment: decisionComment })
    if (!mounted.current) return
    if (!r.ok) {
      if (r.code === 'switch_off') setDecisionsEnabled(false)
      // Reloaded when SEF may have the decision even though we do not.
      if (r.code === 'saved_on_sef_only' || r.code === 'already_accepted' || r.code === 'already_rejected'
        || r.code === 'accepted_outside' || r.code === 'rejected_outside' || r.code === 'withdrawn') await load()
      setRowError({ id: row.id, text: r.message })
      return
    }
    setDeciding(null); setDecisionComment('')
    await load()
    const who = [r.decidedByName, r.decidedAt ? fmtMoment(r.decidedAt) : null].filter(Boolean).join(', ')
    setRowNotice({
      id: row.id,
      text: `${r.decision === 'accepted' ? 'Prihvaćeno' : 'Odbijeno'} na SEF-u. SEF status: ${sefStatusWord(r.sefStatus) ?? r.sefStatus}${who ? ` (${who})` : ''}.`
        + (r.warning ? ` ${r.warning}` : ''),
    })
  })

  /**
   * Opens a kept PDF in a new tab. Reads our own storage, never SEF, so it
   * changes nothing there. The tab is opened before the link is signed, inside
   * the click, so a popup blocker does not eat it.
   */
  const openSigned = async (rowId: string, sign: () => Promise<string | null>) => {
    setRowError(null)
    const refused = await openInNewTab(sign)
    if (refused) setRowError({ id: rowId, text: refused })
  }
  const showPdf = (row: SefRow) => openSigned(row.id, () => sefPdfUrl(supabase, row))
  const showAttachment = (row: SefRow, a: SefAttachmentRow) => openSigned(row.id, () => sefObjectUrl(supabase, a.path))

  /**
   * For a row opened before the invoice came first: fetches the document
   * again, for its PDFs only. Offered only when SEF no longer shows it New, so
   * nothing changes there; the function refuses New as well.
   */
  /**
   * The PDF and the attachments of a row that is not fetched by itself (New,
   * renotified, or of unknown status), when someone asks for them. For a New
   * one that marks it Seen on SEF, which is said first.
   */
  const fetchDocumentsNow = (row: SefRow) => exclusive(async () => {
    setError(''); setNotice(''); setRowError(null)
    const status = String(row.sef_status ?? '').trim().toLowerCase()
    if (status !== 'seen' && !window.confirm(
      'Preuzimanje dokumenta sa SEF-a će ovu fakturu tamo označiti kao pregledanu, i to vidi i knjigovodstvena agencija.\n\nPreuzeti PDF i priloge?',
    )) return
    try {
      await fetchDocuments(row.id)
    } catch (e) {
      setRowError({ id: row.id, text: e instanceof Error ? e.message : String(e) })
    }
  })

  const refetchInvoicePdf = (row: SefRow) => exclusive(async () => {
    setError(''); setNotice(''); setRowError(null); setRowNotice(null)
    try {
      const r = await refetchSefPdf(supabase, row, reasonFrom)
      await load()
      setRowNotice({
        id: row.id,
        text: (r.pdfKind === 'sef_rendering'
          ? 'Račun je preuzet sa SEF-a i sada se prikazuje kao faktura.'
          : 'Dokument je preuzet, ali SEF u njemu nema prikaz računa; ostaje PDF dobavljača.')
          + (r.attachments ? ` Prilozi: ${r.attachments}.` : '')
          + ' Status na SEF-u se nije promenio.',
      })
    } catch (e) {
      setRowError({ id: row.id, text: e instanceof Error ? e.message : String(e) })
    }
  })

  // ── Turnover before books start: ignore, ignore all, put back, link ──

  const ignoreOne = (row: SefRow) => exclusive(async () => {
    setError(''); setNotice(''); setRowError(null); setRowNotice(null)
    const r = await ignoreRows(supabase, [row.id])
    if (!r.ok) { setRowError({ id: row.id, text: r.message }); return }
    await load()
    if (mounted.current) setNotice(ignoredLine(r.n))
  })

  const ignoreAll = () => exclusive(async () => {
    if (!booksStart || marked.length === 0) return
    setError(''); setNotice(''); setRowError(null); setRowNotice(null)
    if (!window.confirm(confirmIgnoreAll(marked.length, booksStart))) return
    const r = await ignoreRows(supabase, marked.map(m => m.id))
    if (!r.ok) { setError(r.message); return }
    await load()
    if (mounted.current) setNotice(ignoredLine(r.n))
  })

  const unignore = (row: SefRow) => exclusive(async () => {
    setError(''); setNotice(''); setRowError(null); setRowNotice(null)
    const r = await unignoreRows(supabase, [row.id])
    if (!r.ok) { setRowError({ id: row.id, text: r.message }); return }
    await load()
    if (mounted.current) setNotice(r.n > 0 ? BEFORE_BOOKS_TEXT.restored : BEFORE_BOOKS_TEXT.noneRestored)
  })

  /** Links a waiting row to the opening-balance invoice it was proposed; the database checks the proposal again. Nothing is booked. */
  const linkOpening = (row: SefRow, c: OpeningCandidate) => exclusive(async () => {
    setError(''); setNotice(''); setRowError(null); setRowNotice(null)
    try {
      await linkOpeningRow(supabase, row.id, c.invoiceId)
    } catch (e) {
      setRowError({ id: row.id, text: linkFailedLine(e instanceof Error ? e.message : String(e)) })
      return
    }
    await load()
    if (!mounted.current) return
    setNotice(linkedLine(c.number))
    onImported()
  })

  const restore = (row: SefRow) => exclusive(async () => {
    setError(''); setNotice(''); setRowError(null)
    const { data, error: err } = await supabase.from('sef_inbox').update({
      state: 'pending', restored_at: new Date().toISOString(),
    }).eq('id', row.id).select('id')
    // The trigger refuses an imported row whose ledger invoice is still there,
    // and names it. That message is the useful one — shown as it came.
    if (err) { setRowError({ id: row.id, text: err.message }); return }
    if (!data || data.length === 0) { setRowError({ id: row.id, text: 'Ništa nije promenjeno. Faktura je možda uklonjena ili nije vaša da je vratite.' }); return }
    await load()
  })

  // ── A bank's interest invoice, linked to its credit instalment ──

  /** The day whose NBS rate converts the invoice into a credit's currency:
   *  the day SEF received it (the day it was issued), else its delivery or due date. */
  const rateDateOf = (row: SefRow): string | null =>
    belgradeDay(row.sent_date) || row.delivery_date || row.due_date || null

  /** What the row says about the invoice, for ranking the instalments it may be for. */
  const factsOf = (row: SefRow): InvoiceFacts => ({
    amount: row.amount === null || row.amount === undefined ? null : Number(row.amount),
    currency: row.currency,
    companyId: row.company_id ?? null,
    dates: [row.delivery_date, row.due_date, belgradeDay(row.sent_date) || null],
    supplierPib: row.supplier_vat_number,
    rateDate: rateDateOf(row),
  })

  const instalmentById = useMemo(
    () => new Map(instalments.map(i => [i.installmentId, i])), [instalments])

  const ratesOf = (row: SefRow): DayRates | null => {
    const d = rateDateOf(row)
    const r = d ? dayRates.get(d) : undefined
    return r && 'rsdPer' in r ? r : null
  }
  const rateProblemOf = (row: SefRow): string | null => {
    const d = rateDateOf(row)
    const r = d ? dayRates.get(d) : undefined
    return r && 'problem' in r ? r.problem : null
  }

  // The days whose rates are needed: an invoice whose chooser is open, or
  // whose PIB is remembered on a credit, or that is linked, in another
  // currency than the credit. Each day is asked once per visit.
  const rateDays = useMemo(() => {
    const out = new Set<string>()
    for (const r of rows) {
      const d = rateDateOf(r)
      if (!d) continue
      const other = (list: InstalmentCandidate[]) => list.some(c => needsRate(r.currency, c.currency))
      if (r.state === 'pending') {
        if (linking?.id === r.id ? other(instalments) : other(rememberedCredits(factsOf(r), instalments))) out.add(d)
      } else if (r.state === 'linked' && r.credit_installment_id) {
        const c = instalmentById.get(r.credit_installment_id)
        if (c && needsRate(r.currency, c.currency)) out.add(d)
      }
    }
    return Array.from(out).sort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, instalments, instalmentById, linking])

  useEffect(() => {
    for (const d of rateDays) {
      if (ratesAsked.current.has(d)) continue
      ratesAsked.current.add(d)
      loadDayRates(d).then(
        r => { if (mounted.current) setDayRates(prev => new Map(prev).set(d, r)) },
        (e: unknown) => { if (mounted.current) setDayRates(prev => new Map(prev).set(d, { problem: e instanceof Error ? e.message : String(e) })) })
    }
  }, [rateDays])

  /**
   * Links a bank's interest invoice to its credit instalment, through the one
   * function that may: no invoice is created and nothing reaches P&L, and SEF
   * is not touched. The function refuses in words, shown on the row as they came.
   */
  const link = (row: SefRow, installmentId: string, basis: LinkBasis) => exclusive(async () => {
    setError(''); setNotice(''); setRowError(null); setRowNotice(null)
    try {
      await linkToInstalment(supabase, row.id, installmentId, basis)
    } catch (e) {
      setRowError({ id: row.id, text: e instanceof Error ? e.message : String(e) })
      return
    }
    const inst = instalmentById.get(installmentId)
    const said = inst ? linkedDifference(row, inst, basis) : null
    setLinking(null)
    await load()
    const what = (inst ? `ratom #${inst.installmentNo} kredita „${inst.creditName}“` : 'ratom kredita')
      + (basis === 'instalment' ? ' (glavnica + kamata)' : '')
    setNotice(`Faktura${row.document_number ? ` ${row.document_number}` : ''} je povezana sa ${what}. Ništa nije proknjiženo.`
      + (said ? ` Iznosi se razlikuju: ${said}.` : ''))
  })

  /** The difference between the invoice and the figure it covers (interest, or the whole instalment), said; null when there is none to say. */
  const linkedDifference = (row: SefRow, inst: InstalmentCandidate, basis: LinkBasis): string | null => {
    const amount = row.amount === null || row.amount === undefined ? null : Number(row.amount)
    if (amount === null) return null
    // No whole amount to measure against: the row says so, and no difference is computed.
    if (basis === 'instalment' && !hasWholeAmount(inst)) return null
    const [r] = rankInstalments(factsOf(row), [inst], { includeClosed: true, rates: ratesOf(row) })
    if (!r || !differs(amount, r, basis)) return null
    return differenceSentence({ amount, currency: row.currency }, r, rateDateOf(row), basis)
  }

  /**
   * Fetches the document, reads it, and opens the invoice dialog on a draft.
   *
   * Everything that matters about the fetch is decided before this runs: it is
   * reachable only from a `pending` row, because the fetch is what marks the
   * invoice Seen in SEF and the accounting firm reads the same mailbox. And it
   * runs through `exclusive`, so a second click while the first is in flight
   * is dropped rather than spending another SEF call.
   */
  const openAndBook = (row: SefRow) => exclusive(async () => {
    setError(''); setNotice(''); setRowError(null)
    // Its documents may be on their way already; one SEF call is enough.
    await prefetching.current.get(row.id)

    const { data, error: fnErr } = await supabase.functions
      .invoke('sef-fetch-invoice', { body: { id: row.id } })
    if (fnErr) { setError(await reasonFrom(fnErr)); return }
    if (!data?.ubl_xml) { setError(data?.error || 'Dokument nije mogao da se preuzme.'); return }

    const ubl = parseUbl(String(data.ubl_xml))

    // The document names the invoice it is, and the row names the one that was
    // asked for. A document for another invoice would be booked under this
    // row's header and then linked to it, with nothing to say so. An envelope
    // with no id (a bare Invoice) cannot be checked, and is not refused for it.
    if (ubl.sefPurchaseInvoiceId !== null && ubl.sefPurchaseInvoiceId !== String(row.sef_invoice_id)) {
      await load()
      setError(`SEF returned the document of invoice ${ubl.sefPurchaseInvoiceId}, but this row is invoice ${row.sef_invoice_id}, so nothing was opened.`)
      return
    }
    // The document is stored by now, and the row reads Seen. A document with
    // no amount or no date to book on is not an invoice this can book from, and an
    // empty form would pass for a real booking. Re-reading it costs no SEF
    // call: the fix is a deploy of this application, not another fetch.
    if (ubl.total === null || !bookedDateOf(ubl)) {
      // Reloaded FIRST: `load` rewrites the banner, and would wipe this one.
      await load()
      setError('Dokument je preuzet ali ne može da se pročita kao faktura, pa ništa nije otvoreno. Sačuvan je, pa se ovo ispravlja bez novog poziva SEF-u.')
      return
    }

    // Matched on the document's own supplier, which is the bill; the row's
    // header fields only fill what the document leaves out.
    const match = matchSupplier({
      vatNumber: ubl.supplierVatNumber ?? row.supplier_vat_number,
      registrationNumber: ubl.supplierRegistrationNumber ?? row.supplier_registration_number,
      name: ubl.supplierName ?? row.supplier_name,
    }, partners)
    const partnerId = match?.partnerId ?? null

    const history = partnerId
      ? (ledgerByPartner.get(partnerId) || []).slice()
          .sort((a, b) => (b.invoice_date || '').localeCompare(a.invoice_date || ''))
      : []
    const proposal: Proposal | null = partnerId
      ? proposeClassification(ubl.supplierName || row.supplier_name || '', history, scripts)
      : null

    // What the partner already has saved decides which of several accounts on
    // the bill, if any, is used. A failed read leaves none matched, which is
    // the safe side: the owner then picks.
    let saved: string[] = []
    let savedUnread = false
    if (partnerId && ubl.bankAccounts.length > 1) {
      const { data: accounts, error: accErr } = await supabase
        .from('partner_accounts').select('account_number, is_dedicated').eq('partner_id', partnerId)
      if (accErr) savedUnread = true
      else saved = (accounts || []).filter((a: any) => a.is_dedicated !== true).map((a: any) => a.account_number).filter(Boolean)
    }

    // Whose bill this is, read off the bill. The owner has several companies
    // and the screen behind this dialog may be showing any of them; the
    // document says which one SEF delivered to.
    const companyMatch = matchCompany({
      vatNumber: ubl.customerVatNumber,
      registrationNumber: ubl.customerRegistrationNumber,
    }, companies)
    const companyId = companyMatch?.companyId ?? null

    // The rates the bill is booked at. Its currency and its date of supply
    // both come off the document, so the answer is already determined and
    // there is nothing to ask.
    //
    // ON THE DATE OF SUPPLY, not the issue date: that is the date the invoice
    // is booked on, and a rate taken on another day converts it at a number
    // belonging to a different day's books.
    //
    // `getBookRates` throws when the National Bank has no rate for that day
    // rather than answering with a guess, so there is no fallback to screen
    // out: either both rates are official or neither is carried, the fields
    // stay empty, and the owner presses Preuzmi and is told why. A bill in
    // dinars needs no call at all -- its rate is 1.
    let rate: number | null = null
    let eurRate: number | null = null
    try {
      const day = bookedDateOf(ubl)
      if (day) {
        const rates = await getBookRates(day)
        const r = rateFor(ubl.currency || row.currency || 'RSD', rates)
        if (Number.isFinite(r) && r > 0) rate = r
        if (Number.isFinite(rates.eurRate) && rates.eurRate > 0) eurRate = rates.eurRate
      }
    } catch {
      // Left to the owner, with the button the invoice dialog already has.
    }

    const supplier: SefSupplier = {
      name: ubl.supplierName ?? row.supplier_name,
      taxId: digitsOrNull(ubl.supplierVatNumber ?? row.supplier_vat_number),
      registrationNumber: digitsOrNull(ubl.supplierRegistrationNumber ?? row.supplier_registration_number),
      address: ubl.supplierAddress,
      city: ubl.supplierCity,
      matchedPartnerId: partnerId,
    }
    const shared = match ? null : sharedIdentifier({ vatNumber: supplier.taxId, registrationNumber: supplier.registrationNumber }, partners)

    const notes = reviewNotesFor(ubl, {
      matchedBy: match?.by ?? null, proposal, saved,
      shared: shared ? sharedIdentifierSentence(shared) : null,
      company: {
        by: companyMatch?.by ?? null,
        name: companies.find(c => c.id === companyId)?.name ?? null,
      },
      header: { amount: row.amount, currency: row.currency },
    })
    if (savedUnread) notes.push("Računi ovog dobavljača nisu mogli da se pročitaju, pa nijedan račun sa fakture nije upoređen sa njima.")

    // The fetch just saved the PDF and the attachments; the row in the list
    // predates it. Read both again so the booking dialog can show them now,
    // not only after it is closed and the inbox reloads.
    const [{ data: fresh }, { data: atts }] = await Promise.all([
      supabase.from('sef_inbox').select(INBOX_COLUMNS).eq('id', row.id).maybeSingle(),
      supabase.from('sef_inbox_attachments').select(ATTACHMENT_COLUMNS).eq('inbox_id', row.id).order('n'),
    ])
    const opened = { ...row, ...((fresh as any) || {}) } as SefRow
    const documents = [
      ...(opened.pdf_path ? [{
        label: opened.pdf_kind === 'supplier_attachment' ? 'PDF dobavljača' : 'Račun (SEF)',
        open: () => showPdf(opened),
      }] : []),
      ...((atts || []) as SefAttachmentRow[]).map(a => ({ label: attachmentLabel(a), open: () => showAttachment(opened, a) })),
    ]

    if (!mounted.current) return
    setBooking({
      row, notes, isCreditNote: ubl.isCreditNote, documents, supplier,
      draft: draftFromUbl(ubl, row, partnerId, proposal, saved, companyId, rate, eurRate),
    })
  })

  /**
   * The invoice dialog has created an invoice. Mark the queue row against it.
   *
   * THE ORDER IS FIXED: the invoice first, this row second. If this call
   * fails the invoice exists and the row stays pending, and next time it
   * carries the "you already have this" warning. The other order leaves a row
   * marked imported with no invoice behind it, which nothing would ever
   * notice. `writeOrder`'s rule: a failure may leave more than was asked for,
   * never less.
   *
   * Through the rpc and never an update: `authenticated` may write only the
   * decision columns of `sef_inbox`, and the link to an invoice is not one.
   * The rpc raises rather than failing quietly (a row that is not pending, one
   * already linked, an invoice that does not exist), so its message is shown
   * as it came.
   */
  const markImported = async (row: SefRow, invoiceId: string) => {
    // Only the first report counts: a second would be refused by the rpc, and
    // the refusal would read as a failure of a booking that worked.
    if (markedRows.current.has(row.id)) return
    markedRows.current.add(row.id)
    try {
      const { error: rpcErr } = await supabase.rpc('sef_inbox_mark_imported', { p_id: row.id, p_invoice_id: invoiceId })
      if (rpcErr) throw rpcErr
    } catch (e: any) {
      markedRows.current.delete(row.id)
      // Linked to a credit instalment meanwhile (another tab, another
      // person): the interest is already in the books with the instalment,
      // and the invoice just saved books it a second time.
      let nowLinked = false
      try {
        const { data: now } = await supabase.from('sef_inbox').select('state').eq('id', row.id).maybeSingle()
        nowLinked = (now as any)?.state === 'linked'
      } catch { /* the generic sentence below stands */ }
      if (mounted.current) {
        setRowError({
          id: row.id,
          text: nowLinked
            ? 'Faktura je sačuvana u knjigama, ali je ovaj red SEF sandučeta u međuvremenu povezan sa ratom kredita, '
              + 'pa nije označen kao proknjižen. Kamata je već u knjigama sa otplatom rate: obrišite upravo sačuvanu '
              + 'fakturu, inače je kamata proknjižena dvaput.'
            : `The invoice was saved, but this row could not be marked as booked: ${e?.message || e}`,
        })
      }
      return
    }
    if (!mounted.current) return
    await load()
    onImported()
  }

  const pullNow = () => exclusive(async () => {
    setError(''); setNotice('')
    const { data, error: err } = await supabase.functions.invoke('sef-pull', { body: {} })
    if (err) { setError(await reasonFrom(err)); return }
    if (data?.skipped && data?.message) setNotice(String(data.message))
    await load()
  })

  const stale = lastPull?.finished_at ? Date.now() - new Date(lastPull.finished_at).getTime() > STALE_AFTER_MS : true
  const failedSince = !!lastFailure && (!lastPull?.finished_at
    || new Date(lastFailure.finished_at || lastFailure.started_at || 0).getTime() > new Date(lastPull.finished_at).getTime())
  const pullAmber = stale || failedSince

  const proposalFor = (row: SefRow, match: SupplierMatch | null) => {
    if (!match || row.state !== 'pending') return null
    const history = (ledgerByPartner.get(match.partnerId) || [])
      .slice().sort((a, b) => (b.invoice_date || '').localeCompare(a.invoice_date || ''))
    return proposeClassification(row.supplier_name || '', history, scripts)
  }

  const startDeciding = (row: SefRow, accepted: boolean) => {
    setDeciding({ row, accepted }); setDecisionComment('')
    setDeclining(null); setLinking(null); setError(''); setNotice(''); setRowError(null); setRowNotice(null)
  }

  /** " 18.10.2026. 10:00 · Osoba A" — when and who, as far as it is known. */
  const decidedBy = (row: SefRow) => {
    const parts = [row.sef_decided_at ? fmtMoment(row.sef_decided_at) : null, row.sef_decided_by_name].filter(Boolean)
    return parts.length ? ` ${parts.join(' · ')}` : ''
  }

  /**
   * Opens the new-partner form on the supplier the row names. Where the
   * document has already been fetched, its address and city come too: read
   * from our own copy of it, which costs nothing on SEF.
   */
  const createSupplier = async (row: SefRow) => {
    let address: string | null = null
    let city: string | null = null
    if (row.ubl_fetched_at) {
      try {
        const { data } = await supabase.from('sef_inbox').select('ubl_xml').eq('id', row.id).maybeSingle()
        if ((data as any)?.ubl_xml) {
          const ubl = parseUbl(String((data as any).ubl_xml))
          address = ubl.supplierAddress
          city = ubl.supplierCity
        }
      } catch {
        // The form opens without them; the identifiers are on the row.
      }
    }
    if (!mounted.current) return
    setNewSupplier({
      name: row.supplier_name,
      taxId: digitsOrNull(row.supplier_vat_number),
      registrationNumber: digitsOrNull(row.supplier_registration_number),
      address, city,
    })
  }

  const renderRow = (row: SefRow) => {
    const match = matches.get(row.id) ?? null
    // Two partners already on the bill's PIB: a third is not offered.
    const shared = shareds.get(row.id) ?? null
    const dup = findLikelyDuplicate(
      { document_number: row.document_number, amount: row.amount, currency: row.currency, partner_id: match?.partnerId ?? null },
      ledger)
    // A bank whose PIB is remembered on a credit: its invoice is interest, and
    // the instalment is proposed instead of a classification.
    const creditProposal = row.state === 'pending' ? proposeInstalment(factsOf(row), instalments, ratesOf(row)) : null
    // Remembered but matching nothing: no category proposal either, because a
    // proposal invites booking what may be interest already in the books.
    const rememberedOn = row.state === 'pending' && !creditProposal ? rememberedCreditNames(factsOf(row), instalments) : []
    const proposal = creditProposal || rememberedOn.length > 0 ? null : proposalFor(row, match)
    const linkedTo = row.state === 'linked' && row.credit_installment_id
      ? instalmentById.get(row.credit_installment_id) ?? null : null
    const linkedBasis = basisOf(row.linked_as)
    const linkedDiff = linkedTo ? linkedDifference(row, linkedTo, linkedBasis) : null
    const opened = !!row.ubl_fetched_at
    const rowAttachments = attachments.get(row.id) || []
    // What the row allows, narrowed by what SEF's own status already settles
    // (decided in the SEF portal, or withdrawn by the supplier). An ignored row
    // allows nothing on SEF: ignoring means it affects nothing.
    const ignored = row.state === 'ignored'
    const beforeBooks = row.state === 'pending' && isBeforeBooks(row, booksStart)
    const rowProposals = beforeBooks && keepsBooks ? proposals.get(row.id) || [] : []
    const allowed = ignored ? { accept: false, reject: false } : decisionActions(row)
    const acceptRefusal = sefDecisionGuard(row, true)
    const rejectRefusal = sefDecisionGuard(row, false)
    const sefActions = { accept: allowed.accept && !acceptRefusal, reject: allowed.reject && !rejectRefusal }
    const guardNote = allowed.accept && acceptRefusal ? acceptRefusal.message
      : allowed.reject && rejectRefusal ? 'Faktura je već odbijena na SEF-u van aplikacije — može se još samo prihvatiti.'
      : null
    // Cancelled and Storno are already worn by the status badge; only the
    // "decided outside the app" note adds something.
    const outsideBadge = ['cancelled', 'storno'].includes((row.sef_status || '').trim().toLowerCase()) ? null : sefOutsideBadge(row)
    const statusWord = sefStatusWord(row.sef_status)
    const statusColors = STATUS_TONE[sefStatusTone(row.sef_status)]

    return (
      <div key={row.id} data-row={row.id} style={s.row}>
        <div style={s.rowTop}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={s.supplierLine}>
              <span style={s.supplier}>{row.supplier_name || 'Nepoznat dobavljač'}</span>
              {statusWord && <span data-sef-status style={{ ...s.badge, ...statusColors }}>{statusWord}</span>}
              {beforeBooks && booksStart && (
                <span data-before-books style={{ ...s.badge, background: DIALOG.amberFill, color: DIALOG.amber }}>{markLabel(booksStart)}</span>
              )}
              {isCreditNote(row) && <span style={{ ...s.badge, background: DIALOG.blueFill, color: DIALOG.blue }}>Knjižno odobrenje</span>}
              {/prepayment/i.test(row.document_type || '') && <span style={{ ...s.badge, background: DIALOG.amberFill, color: DIALOG.amber }}>Avansni račun</span>}
              {outsideBadge && (
                <span style={{
                  ...s.badge,
                  background: outsideBadge.tone === 'red' ? DIALOG.redFill : DIALOG.raised,
                  color: outsideBadge.tone === 'red' ? DIALOG.red : DIALOG.dim,
                }}>{outsideBadge.label}</span>
              )}
              {!match && !shared && (
                <button style={s.linkBtn} disabled={busy} onClick={() => createSupplier(row)}>Nov dobavljač — napravi</button>
              )}
              {match?.by === 'name' && (
                <span style={{ ...s.badge, background: DIALOG.amberFill, color: DIALOG.amber }}>Prepoznat samo po imenu</span>
              )}
            </div>
            <div style={s.meta}>
              {row.supplier_vat_number ? `PIB ${row.supplier_vat_number}` : 'Bez PIB-a'}
              {' · '}Br. {row.document_number || '—'}
            </div>
            <div style={s.meta}>
              Poslato {fmtDate(belgradeDay(row.sent_date))} · Dospeva {fmtDate(row.due_date)}
            </div>
          </div>
          <div style={s.amount}>{fmtAmount(row.amount, row.currency)}</div>
        </div>

        {shared && (
          <div style={{ ...s.flag, color: DIALOG.amber, background: DIALOG.amberFill }}>{sharedIdentifierSentence(shared)}</div>
        )}
        {opened && (
          <div style={{ ...s.flag, color: DIALOG.amber, background: DIALOG.amberFill }}>
            Otvorena — već pregledana na SEF-u
          </div>
        )}
        {dup && <div style={{ ...s.flag, color: DIALOG.amber, background: DIALOG.amberFill }}>{dup.text}</div>}
        {creditProposal && (
          <div style={{ ...s.flag, color: DIALOG.dim, background: DIALOG.raised }}>
            {(() => {
              const b = creditProposal.matchedBasis ?? 'interest'
              const figure = b === 'instalment' ? 'glavnica + kamata' : 'kamata'
              return `Predlog: poveži sa kreditom „${creditProposal.creditName}“ · rata #${creditProposal.installmentNo} · dospeva ${fmtDate(creditProposal.dueDate)} · ${figure} ${fmtAmount(figureOf(creditProposal, b), creditProposal.currency)}. PIB ovog dobavljača je zapamćen na tom kreditu.`
            })()}
          </div>
        )}
        {rememberedOn.length > 0 && (
          <div data-testid="remembered-pib" style={{ ...s.flag, color: DIALOG.amber, background: DIALOG.amberFill }}>
            {rememberedSentence(rememberedOn, {
              missing: rememberedRateMissing(factsOf(row), instalments, ratesOf(row)), date: rateDateOf(row),
            })}
          </div>
        )}
        {proposal && (
          <div style={{ ...s.flag, color: DIALOG.dim, background: DIALOG.raised }}>
            <span>Predlog: {[proposal.pl_category, proposal.pl_subcategory, proposal.department].filter(Boolean).join(' › ')}. </span>
            <span style={{ color: proposal.basis === 'mixed' ? DIALOG.amber : DIALOG.dim }}>{proposal.reason}</span>
          </div>
        )}
        {row.state === 'dismissed' && (
          <div style={{ ...s.flag, color: DIALOG.dim, background: DIALOG.raised }}>
            Odbijena{row.dismissed_at ? ` ${fmtDate(belgradeDay(row.dismissed_at))}` : ''}: {row.dismiss_reason}
          </div>
        )}
        {ignored && (
          <div data-ignored-flag style={{ ...s.flag, color: DIALOG.dim, background: DIALOG.raised }}>
            {ignoredFlag(belgradeDay(row.ignored_at), row.ignored_reason)}
          </div>
        )}
        {rowProposals.map(c => (
          <div key={c.invoiceId} data-proposal={c.invoiceId}
            style={{ ...s.flag, color: DIALOG.blue, background: DIALOG.blueFill, display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              {proposalLine(c.number)}
              <span style={{ color: DIALOG.dim }}> · {fmtDate(c.date)} · {fmtAmount(c.amount, c.currency)}</span>
            </span>
            <button style={{ ...s.btnGhost, opacity: busy ? 0.5 : 1 }} disabled={busy}
              title={BEFORE_BOOKS_TEXT.linkTitle}
              onClick={() => linkOpening(row, c)}>{BEFORE_BOOKS_TEXT.link}</button>
          </div>
        ))}
        {row.state === 'linked' && (
          <div style={{ ...s.flag, color: DIALOG.blue, background: DIALOG.blueFill }}>
            {linkedTo
              ? `Povezana sa kreditom „${linkedTo.creditName}“ · rata #${linkedTo.installmentNo} · dospeva ${fmtDate(linkedTo.dueDate)} · ${
                linkedBasis === 'interest' ? `kamata ${fmtAmount(linkedTo.interestAmount, linkedTo.currency)}`
                : hasWholeAmount(linkedTo) ? `glavnica + kamata ${fmtAmount(figureOf(linkedTo, linkedBasis), linkedTo.currency)}`
                : 'glavnica + kamata (iznos cele rate nije poznat)'}. Nije proknjižena: kamata je u knjigama sa otplatom rate.`
              : `Povezana sa ratom kredita koja ne može da se pročita${linkedBasis === 'instalment' ? ' (glavnica + kamata)' : ''}.`}
          </div>
        )}
        {row.state === 'linked' && linkedBasis === 'instalment' && (
          <div data-principal-note style={{ ...s.hint, marginTop: '4px' }}>{PRINCIPAL_NOTE}</div>
        )}
        {linkedDiff && (
          <div style={{ ...s.flag, color: DIALOG.amber, background: DIALOG.amberFill }}>
            Iznosi se razlikuju: {linkedDiff}.
          </div>
        )}
        {row.state === 'imported' && (
          <div style={{ ...s.flag, color: DIALOG.accent, background: DIALOG.accentFill }}>
            Proknjižena{row.imported_at ? ` ${fmtDate(belgradeDay(row.imported_at))}` : ''}
          </div>
        )}

        {row.sef_decision === 'accepted' && (
          <div style={{ ...s.flag, color: DIALOG.accent, background: DIALOG.accentFill }}>
            Prihvaćeno na SEF-u{decidedBy(row)} · SEF status {sefStatusWord(row.sef_status) ?? '—'}
            {row.sef_decision_comment ? ` · ${row.sef_decision_comment}` : ''}
          </div>
        )}
        {row.sef_decision === 'rejected' && (
          <div style={{ ...s.flag, color: DIALOG.amber, background: DIALOG.amberFill }}>
            Odbijeno na SEF-u — može se naknadno prihvatiti{decidedBy(row)} · SEF status {sefStatusWord(row.sef_status) ?? '—'}
            {row.sef_decision_comment ? ` · Razlog: ${row.sef_decision_comment}` : ''}
          </div>
        )}

        {rowError?.id === row.id && (
          <div role="alert" style={{ ...s.flag, color: DIALOG.red, background: DIALOG.redFill }}>{rowError.text}</div>
        )}
        {rowNotice?.id === row.id && (
          <div role="status" style={{ ...s.flag, color: DIALOG.accent, background: DIALOG.accentFill }}>{rowNotice.text}</div>
        )}

        {deciding?.row.id === row.id && (
          <div style={s.declinePanel}>
            <div style={{ fontSize: '13px', color: DIALOG.text, fontWeight: 500 }}>
              {deciding.accepted ? 'Prihvatiti ovu fakturu na SEF-u?' : 'Odbiti ovu fakturu na SEF-u?'}
            </div>
            <div style={{ ...s.hint, fontSize: '12px', color: DIALOG.dim }}>
              {deciding.accepted
                ? 'Odluka se upisuje na SEF-u i vide je dobavljač i računovođa. Prihvatanje je konačno: posle njega faktura ne može da se odbije.'
                : 'Odluka se upisuje na SEF-u i vide je dobavljač i računovođa. Odbijena faktura može kasnije da se prihvati.'}
            </div>
            <label style={{ ...s.lbl, marginTop: '8px' }}>
              {deciding.accepted ? 'Komentar (nije obavezan)' : 'Razlog odbijanja (obavezan)'}
              <textarea
                aria-label={deciding.accepted ? 'Komentar za SEF' : 'Razlog odbijanja na SEF-u'}
                style={s.textarea}
                rows={2}
                maxLength={1000}
                value={decisionComment}
                autoFocus
                onChange={e => setDecisionComment(e.target.value)} />
            </label>
            <div style={s.actions}>
              <button style={s.btnGhost} disabled={busy}
                onClick={() => { setDeciding(null); setDecisionComment(''); setRowError(null) }}>Otkaži</button>
              {(() => {
                const blocked = busy || (!deciding.accepted && !decisionComment.trim())
                return (
                  <button
                    style={{ ...(deciding.accepted ? s.btnPrimary : s.btnDanger), opacity: blocked ? 0.5 : 1 }}
                    disabled={blocked} onClick={decideOnSefNow}>
                    {busy ? 'Šalje se SEF-u…' : deciding.accepted ? 'Potvrdi prihvatanje na SEF-u' : 'Potvrdi odbijanje na SEF-u'}
                  </button>
                )
              })()}
            </div>
          </div>
        )}

        {declining?.id === row.id && (
          <div style={s.declinePanel}>
            <label style={s.lbl}>
              Zašto je odbijate?
              <textarea
                aria-label="Razlog"
                style={s.textarea}
                rows={2}
                value={reason}
                autoFocus
                onChange={e => setReason(e.target.value)} />
            </label>
            <div style={s.hint}>
              Odbijanje ne otvara fakturu, pa SEF ostaje netaknut i računovođa je i dalje vidi kao novu.
            </div>
            <div style={s.actions}>
              <button style={s.btnGhost} disabled={busy} onClick={() => { setDeclining(null); setReason('') }}>Otkaži</button>
              <button style={{ ...s.btnDanger, opacity: !reason.trim() || busy ? 0.5 : 1 }}
                disabled={!reason.trim() || busy} onClick={decline}>Odbij ovu fakturu</button>
            </div>
          </div>
        )}

        {linking?.id === row.id && (
          <SefCreditLinkChooser
            rowId={row.id}
            invoice={factsOf(row)}
            candidates={instalments}
            proposed={creditProposal?.installmentId ?? null}
            rates={ratesOf(row)}
            rateProblem={rateProblemOf(row)}
            busy={busy}
            onCancel={() => setLinking(null)}
            onLink={(id, basis) => link(row, id, basis)} />
        )}

        {declining?.id !== row.id && deciding?.row.id !== row.id && linking?.id !== row.id && (
          <div style={s.actions}>
            {keepsBooks && guardNote && (
              <span style={{ ...s.hint, marginTop: 0, alignSelf: 'center', marginRight: 'auto' }}>{guardNote}</span>
            )}
            {keepsBooks && (sefActions.accept || sefActions.reject) && (
              <>
                {!decisionsEnabled && (
                  <span style={{ ...s.hint, marginTop: 0, alignSelf: 'center', marginRight: 'auto' }}>
                    {SWITCH_OFF_MESSAGE}
                  </span>
                )}
                {sefActions.accept && (
                  <button style={{ ...s.btnGhost, opacity: busy || !decisionsEnabled ? 0.5 : 1 }}
                    disabled={busy || !decisionsEnabled}
                    title={decisionsEnabled ? 'Upisuje prihvatanje na SEF-u; prihvatanje je konačno' : SWITCH_OFF_MESSAGE}
                    onClick={() => startDeciding(row, true)}>Prihvati na SEF-u</button>
                )}
                {sefActions.reject && (
                  <button style={{ ...s.btnGhost, opacity: busy || !decisionsEnabled ? 0.5 : 1 }}
                    disabled={busy || !decisionsEnabled}
                    title={decisionsEnabled ? 'Upisuje odbijanje na SEF-u, uz razlog' : SWITCH_OFF_MESSAGE}
                    onClick={() => startDeciding(row, false)}>Odbij na SEF-u</button>
                )}
              </>
            )}
            {row.state === 'pending' && (
              <>
                <button
                  style={{ ...s.btnPrimary, opacity: busy ? 0.5 : 1 }}
                  disabled={busy}
                  title={opened
                    ? 'Dokument je već preuzet, pa ponovno otvaranje ne menja status na SEF-u'
                    : 'Otvaranje preuzima dokument, čime faktura na SEF-u postaje pregledana'}
                  onClick={() => openAndBook(row)}>Otvori i proknjiži</button>
                {keepsBooks && (
                  <button style={s.btnGhost} disabled={busy}
                    title='Za kamatu banke koja je već proknjižena sa otplatom rate: povezuje fakturu sa ratom i ništa ne knjiži'
                    onClick={() => { setLinking(row); setDeclining(null); setDeciding(null); setError(''); setNotice(''); setRowError(null) }}>Poveži sa ratom kredita</button>
                )}
                <button style={s.btnGhost} disabled={busy}
                  onClick={() => { setDeclining(row); setDeciding(null); setLinking(null); setReason(''); setError(''); setNotice(''); setRowError(null) }}>Odbij</button>
                {keepsBooks && beforeBooks && (
                  <button style={s.btnGhost} disabled={busy} title={BEFORE_BOOKS_TEXT.ignoreTitle}
                    onClick={() => ignoreOne(row)}>{BEFORE_BOOKS_TEXT.ignore}</button>
                )}
              </>
            )}
            {ignored && keepsBooks && (
              <button style={s.btnGhost} disabled={busy} title={BEFORE_BOOKS_TEXT.restoreTitle}
                onClick={() => unignore(row)}>{BEFORE_BOOKS_TEXT.restore}</button>
            )}
            {row.state === 'linked' && (
              <button style={s.btnGhost} disabled={busy}
                title='Vraća fakturu u red; u knjigama se ništa ne menja'
                onClick={() => restore(row)}>Odveži</button>
            )}
            {row.state !== 'pending' && row.state !== 'linked' && !ignored && (
              <button style={s.btnGhost} disabled={busy} onClick={() => restore(row)}>Vrati u red</button>
            )}
            {/* Only an opened row can have a PDF: it is kept at that one fetch.
                A linked row may still fetch it, so the Krediti page can show it. */}
            {!opened && (row.state === 'pending' || row.state === 'linked') && keepsBooks && (prefetching.current.has(row.id) || fetchesQuietly(row)
              ? <span style={{ ...s.hint, marginTop: 0, alignSelf: 'center' }}>Preuzimam PDF i priloge…</span>
              : <button style={{ ...s.btnGhost, opacity: busy ? 0.5 : 1 }} disabled={busy}
                  title='Preuzima dokument sa SEF-a radi PDF-a i priloga. Faktura na SEF-u time postaje pregledana.'
                  onClick={() => fetchDocumentsNow(row)}>Preuzmi PDF i priloge</button>)}
            {opened && (row.pdf_path
              ? <button style={s.btnGhost}
                  title={row.pdf_kind === 'supplier_attachment'
                    ? 'Za ovu fakturu je sačuvan PDF koji je dobavljač priložio, ne SEF-ov prikaz računa'
                    : 'SEF-ov prikaz računa'}
                  onClick={() => showPdf(row)}>Prikaži fakturu</button>
              : <span style={{ ...s.hint, marginTop: 0, alignSelf: 'center' }}>PDF nije dostupan</span>)}
            {rowAttachments.length > 0 && (
              <button style={s.btnGhost} aria-expanded={attachmentsOpen === row.id}
                onClick={() => setAttachmentsOpen(attachmentsOpen === row.id ? null : row.id)}>
                Prilozi ({rowAttachments.length})
              </button>
            )}
            {keepsBooks && !ignored && offersRefetchPdf(row) && (
              <button style={{ ...s.btnGhost, opacity: busy ? 0.5 : 1 }} disabled={busy}
                title='Ponovo preuzima dokument sa SEF-a samo radi PDF-a računa. Faktura je na SEF-u već pregledana, pa se njen status ne menja.'
                onClick={() => refetchInvoicePdf(row)}>Preuzmi račun sa SEF-a</button>
            )}
          </div>
        )}
        {keepsBooks && !ignored && offersRefetchPdf(row) && declining?.id !== row.id && deciding?.row.id !== row.id && linking?.id !== row.id && (
          <div style={s.hint}>
            Sačuvan je PDF koji je dobavljač priložio (npr. otpremnica), ne račun. „Preuzmi račun sa SEF-a“ ga zamenjuje SEF-ovim prikazom računa; status na SEF-u se ne menja.
          </div>
        )}
        {row.pdf_note && <div style={s.hint}>{row.pdf_note}</div>}
        {attachmentsOpen === row.id && rowAttachments.length > 0 && (
          <ul aria-label='Prilozi dobavljača' style={{ margin: '6px 0 0', paddingLeft: '18px', fontSize: '12px' }}>
            {rowAttachments.map(a => (
              <li key={a.id}>
                <button style={s.linkBtn} onClick={() => showAttachment(row, a)}>{attachmentLabel(a)}</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  return (
    <>
      <div style={chrome.overlay}>
        <div style={s.dialog}>
          <div style={chrome.header}>
            <div>
              <div style={chrome.headerTitle}>📨 SEF sanduče</div>
              <div style={chrome.headerSub}>Fakture koje su nam poslate preko SEF-a</div>
            </div>
            <button style={chrome.closeBtn} onClick={onClose} aria-label="Zatvori">×</button>
          </div>

          <div style={s.body}>
            <div style={{ ...s.strip, borderColor: pullAmber ? DIALOG.amber : DIALOG.border }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '13px', color: pullAmber ? DIALOG.amber : DIALOG.text, fontWeight: 500 }}>
                  Poslednje uspešno povlačenje: {loading ? '…' : lastPull?.finished_at
                    ? `${fmtMoment(lastPull.finished_at)} (${ago(Date.now() - new Date(lastPull.finished_at).getTime())})`
                    : 'nikad'}
                </div>
                {failedSince && (
                  <div style={{ fontSize: '12px', color: DIALOG.red, marginTop: '4px' }}>
                    Poslednje povlačenje nije uspelo{lastFailure?.error ? `: ${lastFailure.error}` : '.'} Prikazano može biti zastarelo.
                  </div>
                )}
                {!failedSince && stale && !loading && (
                  <div style={{ fontSize: '12px', color: DIALOG.amber, marginTop: '4px' }}>
                    To je pre više od dva sata, pa novije fakture možda još nisu na spisku.
                  </div>
                )}
                {lastPull?.error && (
                  <div style={{ fontSize: '12px', color: DIALOG.dim, marginTop: '4px' }}>Napomena sa tog povlačenja: {lastPull.error}</div>
                )}
                <div style={{ fontSize: '12px', color: DIALOG.dim, marginTop: '4px' }}>
                  {pullFrom ? `Sve fakture poslate nam od ${fmtDate(pullFrom)}` : 'Sve fakture poslate nam'}
                  , ponovo provereno za poslednjih 45 dana. Poređano po datumu slanja.
                </div>
              </div>
              <button style={{ ...s.btnGhost, opacity: busy ? 0.5 : 1 }} disabled={busy} onClick={pullNow}>Povuci sada</button>
            </div>

            {error && <div style={{ ...s.banner, background: DIALOG.redFill, borderColor: DIALOG.redSoft, color: DIALOG.red }}>{error}</div>}
            {notice && <div style={{ ...s.banner, background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber }}>{notice}</div>}
            {prefetch && prefetch.done < prefetch.total && (
              <div role="status" style={{ ...s.banner, background: DIALOG.raised, borderColor: DIALOG.border, color: DIALOG.dim }}>
                Preuzimam PDF i priloge sa SEF-a: {prefetch.done} od {prefetch.total}. Status faktura na SEF-u se ne menja.
              </div>
            )}
            {prefetch && prefetch.done >= prefetch.total && prefetch.failed > 0 && (
              <div style={{ ...s.banner, background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber }}>
                Za {prefetch.failed} {plural(prefetch.failed, 'fakturu', 'fakture', 'faktura')} PDF nije preuzet: {prefetch.reason}
              </div>
            )}

            {proposalProblem && (
              <div style={{ ...s.banner, background: DIALOG.amberFill, borderColor: DIALOG.amber, color: DIALOG.amber }}>{proposalProblem}</div>
            )}
            {!loading && !inboxFailed && keepsBooks && booksStart && marked.length > 0 && (
              <div data-before-books-bar style={s.beforeBar}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  Na čekanju: {marked.length} {plural(marked.length, 'faktura', 'fakture', 'faktura')} sa prometom pre početka knjiga.
                </span>
                <button style={{ ...s.btnGhost, opacity: busy ? 0.5 : 1 }} disabled={busy}
                  onClick={ignoreAll}>{ignoreAllLabel(booksStart)}</button>
              </div>
            )}

            {!loading && inboxFailed && (
              <div style={s.empty}>
                Sanduče nije moglo da se pročita, pa se ne zna šta čeka.
                <div style={{ marginTop: '10px' }}>
                  <button style={s.btnGhost} disabled={busy} onClick={() => { setLoading(true); load() }}>Pokušaj ponovo</button>
                </div>
              </div>
            )}

            {!inboxFailed && <div style={s.chips}>
              {FILTERS.map(f => (
                <button key={f.key} onClick={() => setFilter(f.key)}
                  style={{
                    ...s.chip,
                    background: filter === f.key ? 'var(--ink-a08)' : 'transparent',
                    color: filter === f.key ? DIALOG.text : DIALOG.faint,
                    borderColor: filter === f.key ? 'var(--ink-line-a15)' : 'transparent',
                  }}>
                  <span>{f.label}</span>
                  <span style={{ marginLeft: '6px', opacity: 0.7 }}>{counts[f.key]}</span>
                </button>
              ))}
            </div>}

            {loading && <div style={s.empty}>Učitavanje…</div>}
            {!loading && !inboxFailed && visible.length === 0 && <div style={s.empty}>{EMPTY_TEXT[filter]}</div>}
            {!loading && !inboxFailed && visible.map(renderRow)}
          </div>
        </div>
      </div>

      {booking && (
        <InvoiceDialog
          invoice={booking.draft}
          creditNote={booking.isCreditNote}
          sourceDocuments={booking.documents}
          reviewNotes={booking.notes}
          sefSupplier={booking.supplier}
          // Left open until the dialog closes itself, so the owner sees its
          // confirmation; the queue behind it is refreshed by `markImported`.
          onSaved={(invoiceId: string) => markImported(booking.row, invoiceId)}
          onClose={() => { setBooking(null); load() }} />
      )}

      {newSupplier && (
        <PartnerDialog
          initialName={newSupplier.name || ''}
          initialTaxId={newSupplier.taxId || ''}
          initialRegistrationNumber={newSupplier.registrationNumber || ''}
          initialAddress={newSupplier.address || ''}
          initialCity={newSupplier.city || ''}
          onClose={() => setNewSupplier(null)}
          onSaved={(p: PartnerLite) => { setPartners(prev => [...prev, p]); setNewSupplier(null) }} />
      )}
    </>
  )
}

// The badge colours of a SEF status. The word is always written, so colour never carries the meaning alone.
const STATUS_TONE: Record<SefStatusTone, React.CSSProperties> = {
  blue: { background: DIALOG.blueFill, color: DIALOG.blue },
  amber: { background: DIALOG.amberFill, color: DIALOG.amber },
  green: { background: DIALOG.accentFill, color: DIALOG.accent },
  red: { background: DIALOG.redFill, color: DIALOG.red },
  grey: { background: DIALOG.raised, color: DIALOG.dim },
  neutral: { background: DIALOG.raised, color: DIALOG.dim },
}

const s: Record<string, React.CSSProperties> = {
  dialog: { background: DIALOG.panel, borderRadius: '16px', width: '920px', maxWidth: '96vw', maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: DIALOG.shadow },
  body: { padding: '1.25rem 1.5rem 1.5rem', overflowY: 'auto', flex: 1, background: DIALOG.panel },
  strip: { display: 'flex', alignItems: 'flex-start', gap: '16px', padding: '12px 14px', border: '0.5px solid', borderRadius: '10px', background: DIALOG.raised, marginBottom: '12px' },
  banner: { fontSize: '12px', lineHeight: 1.5, border: '0.5px solid', borderRadius: '8px', padding: '10px 14px', marginBottom: '12px' },
  chips: { display: 'flex', gap: '6px', marginBottom: '14px', flexWrap: 'wrap' },
  beforeBar: { display: 'flex', alignItems: 'center', gap: '12px', fontSize: '12px', color: DIALOG.amber, background: DIALOG.amberFill, border: '0.5px solid ' + DIALOG.amber, borderRadius: '8px', padding: '8px 12px', marginBottom: '12px' },
  chip: { fontFamily: 'system-ui,sans-serif', fontSize: '12px', fontWeight: 500, padding: '5px 12px', borderRadius: '20px', border: '1px solid', cursor: 'pointer' },
  empty: { fontSize: '13px', color: DIALOG.dim, textAlign: 'center', padding: '36px 0' },
  row: { border: '0.5px solid ' + DIALOG.border, borderRadius: '10px', background: DIALOG.raised, padding: '12px 14px', marginBottom: '10px' },
  rowTop: { display: 'flex', alignItems: 'flex-start', gap: '16px' },
  supplierLine: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
  supplier: { fontSize: '14px', fontWeight: 500, color: DIALOG.text },
  meta: { fontSize: '12px', color: DIALOG.dim, marginTop: '3px' },
  amount: { fontSize: '15px', fontWeight: 600, color: DIALOG.text, whiteSpace: 'nowrap' },
  badge: { fontSize: '10px', fontWeight: 500, padding: '2px 8px', borderRadius: '20px' },
  flag: { fontSize: '12px', lineHeight: 1.5, borderRadius: '6px', padding: '6px 10px', marginTop: '8px' },
  actions: { display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '10px' },
  declinePanel: { marginTop: '10px', paddingTop: '10px', borderTop: '0.5px solid ' + DIALOG.border },
  lbl: { display: 'block', fontSize: '12px', color: DIALOG.dim },
  hint: { fontSize: '11px', color: DIALOG.faint, marginTop: '6px' },
  textarea: { display: 'block', width: '100%', boxSizing: 'border-box', marginTop: '6px', background: DIALOG.panel, color: DIALOG.text, border: '1px solid ' + DIALOG.border, borderRadius: '8px', padding: '8px 10px', fontFamily: 'system-ui,sans-serif', fontSize: '13px', resize: 'vertical' },
  btnPrimary: { background: DIALOG.accent, color: DIALOG.onAccent, border: 'none', borderRadius: '8px', padding: '7px 14px', fontFamily: 'system-ui,sans-serif', fontSize: '12px', fontWeight: 600, cursor: 'pointer' },
  btnGhost: { background: 'transparent', color: DIALOG.dim, border: '1px solid ' + DIALOG.border, borderRadius: '8px', padding: '7px 14px', fontFamily: 'system-ui,sans-serif', fontSize: '12px', fontWeight: 500, cursor: 'pointer' },
  btnDanger: { background: DIALOG.redFill, color: DIALOG.red, border: '1px solid ' + DIALOG.redSoft, borderRadius: '8px', padding: '7px 14px', fontFamily: 'system-ui,sans-serif', fontSize: '12px', fontWeight: 600, cursor: 'pointer' },
  linkBtn: { background: 'none', border: 'none', color: DIALOG.accent, fontFamily: 'system-ui,sans-serif', fontSize: '12px', cursor: 'pointer', padding: 0, textDecoration: 'underline' },
}
