// ─── sef-archive ────────────────────────────────────────────────────────────
//
// The SEF archive before books start (docs/superpowers/specs/
// 2026-11-29-sef-arhiva-design.md). Three actions, all POST:
//
//   { action: 'pull', direction: 'purchase' }
//       One month of received invoices per call, from 1 January of the
//       books-start year to the day before books start. The month is read with
//       `purchase-invoice/overview` (headers only: it never marks anything
//       Seen), stored with `sef_archive_upsert`, then `sef_archive_link` links
//       what is surely an opening-balance invoice. The cursor is the row of
//       `sef_archive_runs` for (company, direction); a pass claims it with a
//       lease and every write it makes is fenced on that lease.
//   { action: 'pull', direction: 'sales' }
//       Issued invoices, the same window and cursor. SEF has no overview for
//       them: a month is listed once per status, ALL statuses (the five of a
//       really issued invoice and the three voided ones), and the ids still to
//       fetch are kept in the run's `pending_ids`. Each call then asks SEF for
//       the status and the document of at most MAX_NEW_SALES_PER_CALL of them
//       (never the PDF: that is fetched on a click, or by `opening-pdfs` once
//       the invoice is linked), stores them, links, and writes the cursor. An
//       id already in the inbox is skipped; an id already in the archive with
//       its document gets the status the list gave, with no call of its own.
//   { action: 'pdf', archiveId, confirmSeen? }
//       The PDF of one archive invoice, on a person's click. Stored once in
//       `sef-pdf`; a second click is served from storage.
//   { action: 'opening-pdfs' }
//       PDFs for SEF invoices already linked to an opening-balance invoice
//       (imported `sef_inbox` rows with no PDF), received and issued, a few
//       per call.
//
// This file is the whole of the function's logic and imports nothing, so the
// Jest suite runs it as it is (src/services/sefArchive.function.test.ts).
// `index.ts` hands it the request, the environment, supabase-js, `fetch` with
// a timeout, a clock and SHA-256.
//
// ── THE CALLER CHECK, AND ITS ORDER ─────────────────────────────────────────
//
//   1. The caller's token is read from `Authorization`. Absent or empty, the
//      request is refused and NO CLIENT OF ANY KIND is built.
//   2. The role is asked AS THAT CALLER, through a client built with the ANON
//      key and the caller's token (the manage-user model):
//      `caller_is_administrator()` for `pull` and `opening-pdfs`, `is_member()`
//      for `pdf`. Asked with the service role it would answer about the
//      service role.
//   3. Everything that can be refused without SEF or a write is refused next,
//      still as the caller: books start missing, a sales request, an archive
//      row the caller's RLS does not show, a New invoice without the person's
//      confirmation.
//   4. ONLY THEN is the service-role client built.
//
// ── SEF "SEEN" ──────────────────────────────────────────────────────────────
//
// Fetching the document of a received invoice moves it from New to Seen on
// SEF, and the accounting firm reads the same mailbox. So:
//   * `pull` never fetches a document (overview only);
//   * `opening-pdfs` is an automatic step: it fetches only invoices whose SEF
//     status is one a fetch leaves as it is (the set of
//     src/services/sef/documentPrefetch.ts: seen, approved, rejected,
//     cancelled, storno). New, ReNotified and unknown are counted as
//     `skipped_new` and never fetched;
//   * `pdf` on such an invoice answers `{ needsConfirm: true, canConfirm,
//     message }` unless the body says `confirmSeen: true`, which the screen
//     sends only after the person has said yes; and the yes counts only from
//     someone who keeps the books (`can_write_books()`, asked as the caller,
//     as sef-fetch-invoice asks it). A member who does not may open only what
//     SEF has already seen (ruling R7).
// Reading an ISSUED invoice marks nothing for anybody (sef-pull-sales), so
// none of this applies to the sales side.
//
// The SEF key and base URL are read exactly as sef-pull and sef-fetch-invoice
// read them: the active `integration_credentials` row with provider `sef`,
// `api_key`, `extra.company_id`, `extra.base_url`. The key never leaves here.

export const FN_VERSION = 'v1'

// ─── The sentences ─────────────────────────────────────────────────────────

export const NOT_SIGNED_IN = 'Prijavite se ponovo: zahtev nije nosio važeću prijavu.'
export const ONLY_ADMINISTRATOR =
  'Arhivu sa SEF-a i PDF-ove početnog stanja preuzima samo administrator, a vaš nalog nije administrator. Ništa nije urađeno.'
export const ONLY_MEMBERS = 'PDF fakture iz arhive otvaraju samo članovi firme. Ništa nije preuzeto.'
export const BOOKS_START_MISSING = 'Početak knjiga nije podešen. Upišite ga u Podešavanjima → SEF.'
export const PERIOD_EMPTY = 'Početak knjiga je 1. januar, pa u toj godini pre njega nema faktura za arhivu.'
export const ARCHIVE_BUSY =
  'Arhiva se upravo povlači (u drugom prozoru ili od prethodnog klika). Sačekajte nekoliko minuta pa pokušajte ponovo. Ništa nije urađeno.'
export const NO_CREDENTIALS = 'Nema aktivnog SEF ključa (integration_credentials, provider sef). Ništa nije urađeno.'
export const NO_COMPANY =
  'SEF ključ nema company_id u koloni extra, pa se ne zna pod kojom firmom se fakture čuvaju. Ništa nije urađeno.'
export const SEF_KEY_REJECTED =
  'SEF je odbio ključ. Proverite ga u Podešavanjima → API Management i ažurirajte integration_credentials.'
export const SEF_FORBIDDEN = 'SEF je odbio zahtev — ključ možda nema dozvolu za ulazne fakture.'
export const SEF_RATE_LIMITED = 'SEF je ograničio broj zahteva (429). Sačekajte minut pa pokušajte ponovo.'
/** Word for word sef-pull-sales' sentence (salesInvoice.ts SALES_FORBIDDEN). */
export const SEF_SALES_FORBIDDEN =
  'SEF ključ nema pravo na izlazne fakture — u SEF portalu dodelite ulogu „Korisnik za izlazne dokumente“ korisniku ovog API ključa.'
export const CONFIRM_SEEN = 'SEF će ovu fakturu označiti kao viđenu. Nastaviti?'
export const CONFIRM_UNKNOWN_STATUS =
  'SEF status ove fakture nije poznat. Ako je na SEF-u još nova, SEF će je označiti kao viđenu. Nastaviti?'
export const ONLY_BOOKKEEPERS_OPEN_NEW =
  'Fakturu koja je na SEF-u još nova može da otvori samo ko knjiži, jer je SEF tada označava kao viđenu.'
export const NOT_IN_ARCHIVE =
  'Te fakture više nema u arhivi: povezana je sa početnim stanjem ili je stigla u sanduče. Osvežite prikaz.'
export const OTHER_COMPANY =
  'Ova faktura pripada drugoj firmi, a ne onoj za koju je podešen SEF ključ. Ništa nije preuzeto.'
export const NO_PDF_IN_DOCUMENT = 'Dokument sa SEF-a nema PDF. Ništa nije sačuvano.'
export const NOTE_ARCHIVE_RENDERING = 'Preuzeto sa SEF-a na klik, iz arhive pre početka knjiga'
export const NOTE_ARCHIVE_ATTACHMENT =
  'Preuzeto sa SEF-a na klik, iz arhive pre početka knjiga; dokument nema SEF-ov prikaz računa, pa je PDF prilog dobavljača'
export const NOTE_OPENING_RENDERING = 'Preuzeto sa SEF-a za fakturu iz početnog stanja'
export const NOTE_OPENING_ATTACHMENT =
  'Preuzeto sa SEF-a za fakturu iz početnog stanja; dokument nema SEF-ov prikaz računa, pa je PDF prilog dobavljača'

// ─── The limits ────────────────────────────────────────────────────────────

/** How long a pull pass holds the run. Longer than one pass can take (one SEF call of at most 60 s, then two RPCs). */
export const LEASE_MS = 240_000
/** The gap between two SEF calls of one request (SEF allows about 3 a second; the other pulls share the key). */
export const MIN_GAP_MS = 400
/** The bound `index.ts` puts on every SEF call (the same as sef-pull and sef-fetch-invoice). */
export const SEF_TIMEOUT_MS = 60_000
/** `opening-pdfs`: at most this many documents per call ... */
export const MAX_OPENING_PDFS_PER_CALL = 20
/**
 * ... and a fetch is started only while (time spent + one SEF call at its
 * timeout + this margin for the uploads and the writes) stays under
 * `OPENING_PDFS_DEADLINE_MS`, so the answer arrives well inside the gateway's
 * 150 s limit even when the last SEF call hangs to its timeout.
 */
export const OPENING_PDFS_UPLOAD_MARGIN_MS = 10_000
export const OPENING_PDFS_DEADLINE_MS = 120_000
/** A sales pass asks SEF about at most this many invoices not yet in the archive (two calls each). */
export const MAX_NEW_SALES_PER_CALL = 40
/**
 * The sales pass's clock, counted from the start of the pull. A SEF call
 * (a list, a status, a document, or the wait before a 429 retry) is started
 * only while (time spent + the wait + one SEF call at its timeout + this
 * margin for the archive write, the link and the cursor write) stays under
 * SALES_DEADLINE_MS. So no SEF call starts after 45 s, and even one that hangs
 * to its 60 s timeout leaves the answer by about 120 s: under the gateway's
 * 150 s and half of the 240 s lease.
 */
export const SALES_WRITE_MARGIN_MS = 15_000
export const SALES_DEADLINE_MS = 120_000
/** How many times a 429 is waited out (1 s, 2 s, 4 s) in a sales pass, as sef-pull-sales does. */
export const MAX_RATE_RETRIES = 3

const DEFAULT_BASE = 'https://efaktura.mfin.gov.rs/api/publicApi'

/** SEF statuses a document fetch leaves as they are (src/services/sef/documentPrefetch.ts). */
const QUIET_STATUSES = new Set(['seen', 'approved', 'rejected', 'cancelled', 'storno'])

/** Whether fetching the document of a received invoice with this SEF status leaves the status as it is. */
export const fetchIsQuiet = (status: string | null | undefined): boolean =>
  QUIET_STATUSES.has(String(status ?? '').trim().toLowerCase())

// ─── Dates ─────────────────────────────────────────────────────────────────

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** A real calendar date written YYYY-MM-DD. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = ISO_DATE.exec(value)
  if (!m) return false
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]
}

const ymd = (d: Date) => d.toISOString().slice(0, 10)

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  return ymd(new Date(Date.UTC(y, m - 1, d + days)))
}

const firstOfMonth = (iso: string) => `${iso.slice(0, 7)}-01`

function lastOfMonth(iso: string): string {
  const [y, m] = iso.split('-').map(Number)
  return ymd(new Date(Date.UTC(y, m, 0)))
}

/** dd.mm.yyyy */
export const sr = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
/** mm.yyyy */
const srMonth = (iso: string) => `${iso.slice(5, 7)}.${iso.slice(0, 4)}`

export interface Period { from: string; to: string }

/**
 * The archive's window: 1 January of the books-start year to the day before
 * books start. Books start on 1 January gives `from > to`: nothing to read.
 */
export function archivePeriod(booksStart: string): Period {
  if (!isIsoDate(booksStart)) throw new Error(`Početak knjiga nije datum: ${booksStart}`)
  return { from: `${booksStart.slice(0, 4)}-01-01`, to: addDays(booksStart, -1) }
}

export const periodIsEmpty = (p: Period) => p.from > p.to

/** "od 01.01. do 31.10.2026", the words of the Settings button. */
export const periodLabel = (p: Period) => `od ${sr(p.from).slice(0, 6)} do ${sr(p.to)}`

/**
 * The month after `cursor` (the first day of the last month read to the end;
 * null before the first), clipped to the period. Null when the period is read.
 */
export function nextMonth(cursor: string | null, period: Period): Period | null {
  if (periodIsEmpty(period)) return null
  const start = cursor ? addDays(lastOfMonth(cursor), 1) : firstOfMonth(period.from)
  if (start > period.to) return null
  const from = start < period.from ? period.from : start
  const end = lastOfMonth(start)
  return { from, to: end > period.to ? period.to : end }
}

/** SEF's timestamp as a Belgrade calendar date; an offset-less one is read as UTC, as Supabase's sessions read it. */
export function belgradeDate(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const v = value.trim()
  if (ISO_DATE.test(v)) return isIsoDate(v) ? v : null
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)(Z|[+-]\d{2}(?::?\d{2})?)?$/i.exec(v)
  if (!m || !isIsoDate(m[1])) return null
  let zone = m[3] ?? 'Z'
  if (/^[+-]\d{2}$/.test(zone)) zone += ':00'
  else if (/^[+-]\d{4}$/.test(zone)) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`
  const t = new Date(`${m[1]}T${m[2]}${zone.toUpperCase()}`)
  if (Number.isNaN(t.getTime())) return null
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Belgrade', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(t)
}

/** The invoice-level part of a UBL document: everything before the first line. */
function ublHeader(xml: string): string {
  const cut = xml.search(/<(?:[\w-]+:)?(?:InvoiceLine|CreditNoteLine|DebitNoteLine)\b/)
  return cut < 0 ? xml : xml.slice(0, cut)
}

function ublHeaderDate(xml: string | null | undefined, tag: string): string | null {
  if (!xml) return null
  const m = new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>\\s*(\\d{4}-\\d{2}-\\d{2})\\s*<`).exec(ublHeader(xml))
  return m && isIsoDate(m[1]) ? m[1] : null
}

/** What an archive row knows about its dates, in the archive's own column names. */
export interface DatedRow {
  ubl_xml?: string | null
  delivery_date?: string | null
  sent_date?: string | null
}

/**
 * The turnover date, R1 (Task 1's `sef_turnover_date_from`): the UBL's
 * invoice-level ActualDeliveryDate when the document is known, else the
 * delivery date, else the sent date in Belgrade. THE DATABASE COMPUTES THE
 * STORED VALUE (a trigger on `sef_archive`); this mirror only counts, in a
 * pass, the rows whose turnover is already on or after books start.
 */
export function turnoverDate(row: DatedRow): string | null {
  return ublHeaderDate(row.ubl_xml, 'ActualDeliveryDate')
    ?? belgradeDate(row.delivery_date)
    ?? belgradeDate(row.sent_date)
}

/**
 * The value sent as `issue_date`: the UBL's IssueDate when the document is
 * known, else SEF's sent timestamp AS SEF WROTE IT (the received-invoice
 * overview has no issue date; the sent date in Belgrade equals it in every
 * checked case). `sef_archive_upsert` turns it into a Belgrade date.
 */
export function issueDate(row: DatedRow): string | null {
  return ublHeaderDate(row.ubl_xml, 'IssueDate')
    ?? (typeof row.sent_date === 'string' && row.sent_date.trim() !== '' ? row.sent_date : null)
}

// ─── The overview row, as the archive takes it ─────────────────────────────

/** An overview row with its keys folded to lower case, as `sef_inbox_upsert` reads it. */
function folded(row: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (row && typeof row === 'object' && !Array.isArray(row)) {
    for (const [k, v] of Object.entries(row as Record<string, unknown>)) out[k.toLowerCase()] = v
  }
  return out
}

const text = (v: unknown): string | null =>
  v === null || v === undefined ? null : typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null

/**
 * One `purchase-invoice/overview` row in `sef_archive_upsert`'s input shape.
 * Dates go as SEF wrote them; the SQL converts them to Belgrade dates.
 */
export function purchaseArchiveRow(overview: unknown): Record<string, unknown> {
  const f = folded(overview)
  const sent = text(f.sentdate)
  return {
    sef_invoice_id: f.invoiceid ?? null,
    document_number: text(f.documentnumber),
    document_type: text(f.documenttype),
    partner_name: text(f.suppliername),
    partner_vat_number: text(f.suppliervatregistrationnumber),
    partner_registration_number: text(f.supplierregistrationnumber),
    issue_date: issueDate({ sent_date: sent }),
    delivery_date: text(f.deliverydate),
    sent_date: sent,
    due_date: text(f.duedate),
    amount: f.amount ?? null,
    currency: text(f.currency),
    sef_status: text(f.status),
    overview_json: overview,
  }
}

// ─── Issued invoices, as SEF gives them ────────────────────────────────────
//
// A COPY of what this pass needs from supabase/functions/sef-pull-sales/
// salesInvoice.ts: the edge functions share no code (there is no `_shared`
// directory, and no function imports another's file), and this file must
// import nothing so the Jest suite can run it as it is. The suite checks that
// each copy still answers as the original does; change them together.

/** The five statuses of an invoice that was really issued (salesInvoice.ts PULLED_STATUSES). */
export const SALES_PULLED_STATUSES = ['Sent', 'Approved', 'Paid', 'OverDue', 'Archived'] as const
/** The voided ones (salesInvoice.ts VOIDED_STATUSES): the regular pull skips them, the archive keeps them. */
export const SALES_VOIDED_STATUSES = ['Cancelled', 'Storno', 'Rejected'] as const
/** Every status the archive lists a month by. */
export const SALES_ARCHIVE_STATUSES: readonly string[] = [...SALES_PULLED_STATUSES, ...SALES_VOIDED_STATUSES]

/** salesInvoice.ts idsUrl, without the base (the SEF caller adds it). */
export const salesIdsPath = (status: string, from: string, to: string) =>
  `/sales-invoice/ids?status=${status}&dateFrom=${from}&dateTo=${to}`

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A key whatever its case: SEF's casing has differed between its services. */
function pick(o: unknown, key: string): unknown {
  if (!isObject(o)) return undefined
  const k = Object.keys(o).find(x => x.toLowerCase() === key.toLowerCase())
  return k === undefined ? undefined : o[k]
}

function asId(v: unknown): number | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : null
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim())
    return Number.isSafeInteger(n) ? n : null
  }
  return null
}

function asText(v: unknown): string | null {
  if (typeof v === 'string') { const t = v.trim(); return t || null }
  if (typeof v === 'number') return String(v)
  return null
}

/**
 * salesInvoice.ts readIds, except that an answer without a list is null, not
 * an empty month: a WAF page must not pass for "no invoices this month".
 */
export function readSalesIds(body: unknown): number[] | null {
  const list = pick(body, 'SalesInvoiceIds')
  if (!Array.isArray(list)) return null
  const out: number[] = []
  for (const v of list) {
    const n = asId(v)
    if (n !== null && !out.includes(n)) out.push(n)
  }
  return out
}

export interface SalesStatus {
  invoiceId: number
  status: string | null
  globUniqId: string | null
  cirInvoiceId: string | null
  comment: string | null
}

/** salesInvoice.ts readStatus. */
export function readSalesStatus(body: unknown): SalesStatus | null {
  const invoiceId = asId(pick(body, 'InvoiceId'))
  if (invoiceId === null) return null
  return {
    invoiceId,
    status: asText(pick(body, 'Status')),
    globUniqId: asText(pick(body, 'GlobUniqId')),
    cirInvoiceId: asText(pick(body, 'CirInvoiceId')),
    comment: asText(pick(body, 'StornoComment')) ?? asText(pick(body, 'CancelComment')),
  }
}

export interface SalesHeader {
  documentNumber: string | null
  documentType: 'Invoice' | 'Prepayment' | 'CreditNote' | 'DebitNote' | null
  customerName: string | null
  customerVatNumber: string | null
  customerRegistrationNumber: string | null
  amount: number | null
  sumWithoutVat: number | null
  vatAmount: number | null
  currency: string | null
  issueDate: string | null
  deliveryDate: string | null
  dueDate: string | null
}

/** First `<prefix:tag ...>text</prefix:tag>` inside a fragment. */
function textIn(fragment: string, tag: string): string | null {
  const m = new RegExp(`<(?:cbc|cac):${tag}\\b[^>]*>([^<]*)</(?:cbc|cac):${tag}>`).exec(fragment)
  const t = m ? unescapeXml(m[1]).trim() : ''
  return t || null
}

function blockOf(xml: string, tag: string): string {
  const m = new RegExp(`<cac:${tag}\\b[^>]*>([\\s\\S]*?)</cac:${tag}>`).exec(xml)
  return m ? m[1] : ''
}

function numberIn(fragment: string, tag: string): number | null {
  const t = textIn(fragment, tag)
  if (t === null || !/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null
  return Number(t)
}

function dateIn(fragment: string, tag: string): string | null {
  const t = textIn(fragment, tag)
  const m = t ? /^\d{4}-\d{2}-\d{2}/.exec(t) : null
  return m ? m[0] : null
}

const SALES_DOCUMENT_TYPES: Record<string, SalesHeader['documentType']> = {
  '380': 'Invoice', '386': 'Prepayment', '381': 'CreditNote', '383': 'DebitNote',
}

/** salesInvoice.ts headerFromUbl. */
export function salesHeaderFromUbl(xml: string): SalesHeader {
  // The embedded PDFs are most of a document and can hold anything; the header
  // is read from what is left.
  const doc = xml.replace(/(<cbc:EmbeddedDocumentBinaryObject[^>]*>)[^<]*(<\/cbc:EmbeddedDocumentBinaryObject>)/g, '$1$2')

  const customer = blockOf(doc, 'AccountingCustomerParty')
  const legal = blockOf(customer, 'PartyLegalEntity')
  const taxScheme = blockOf(customer, 'PartyTaxScheme')
  const vat = (textIn(taxScheme, 'CompanyID') ?? textIn(customer, 'EndpointID') ?? '')
    .replace(/^RS/i, '').trim()

  const totals = blockOf(doc, 'LegalMonetaryTotal')
  // The first TaxTotal is the document's; its subtotals come after its own amount.
  const taxTotal = blockOf(doc, 'TaxTotal')
  const head = doc.slice(0, doc.search(/<cac:AccountingSupplierParty\b/) >= 0
    ? doc.search(/<cac:AccountingSupplierParty\b/) : undefined)

  return {
    documentNumber: textIn(head, 'ID'),
    documentType: SALES_DOCUMENT_TYPES[textIn(doc, 'InvoiceTypeCode') ?? textIn(doc, 'CreditNoteTypeCode') ?? ''] ?? null,
    customerName: textIn(legal, 'RegistrationName') ?? textIn(blockOf(customer, 'PartyName'), 'Name'),
    customerVatNumber: vat || null,
    customerRegistrationNumber: textIn(legal, 'CompanyID'),
    amount: numberIn(totals, 'TaxInclusiveAmount'),
    sumWithoutVat: numberIn(totals, 'TaxExclusiveAmount'),
    vatAmount: numberIn(taxTotal, 'TaxAmount'),
    currency: textIn(head, 'DocumentCurrencyCode'),
    issueDate: dateIn(head, 'IssueDate'),
    deliveryDate: dateIn(blockOf(doc, 'Delivery'), 'ActualDeliveryDate'),
    dueDate: dateIn(head, 'DueDate') ?? dateIn(blockOf(doc, 'PaymentMeans'), 'PaymentDueDate'),
  }
}

/**
 * One issued invoice in `sef_archive_upsert`'s input shape, from its status
 * answer and its document. `sent_date` is the issue date, as sef_sales_upsert
 * writes it for the inbox, so a row moved there looks like one the regular
 * pull stored. The document goes slimmed (no PDFs), so the trigger reads its
 * ActualDeliveryDate and a moved row carries it into the inbox.
 */
export function salesArchiveRow(id: number, status: string | null, statusAnswer: unknown, xml: string): Record<string, unknown> {
  const h = salesHeaderFromUbl(xml)
  return {
    sef_invoice_id: id,
    document_number: h.documentNumber,
    document_type: h.documentType,
    partner_name: h.customerName,
    partner_vat_number: h.customerVatNumber,
    partner_registration_number: h.customerRegistrationNumber,
    issue_date: h.issueDate,
    delivery_date: h.deliveryDate,
    sent_date: h.issueDate,
    due_date: h.dueDate,
    amount: h.amount,
    currency: h.currency,
    sef_status: status,
    overview_json: isObject(statusAnswer) ? statusAnswer : null,
    ubl_xml: slimXml(xml),
  }
}

// ─── The PDFs ──────────────────────────────────────────────────────────────
//
// A minimal copy of src/services/sef/sefPdf.ts, as sef-fetch-invoice carries
// one: the edge functions share no code with the app. Change them together.
// The main PDF is SEF's rendering whenever there is one; a supplier PDF
// attachment stands in only when it is missing.

export type PdfKind = 'supplier_attachment' | 'sef_rendering'

interface Attachment { n: number; filename: string | null; description: string | null; base64: string }

const unescapeXml = (s: string) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&')

function textOf(fragment: string, tag: string): string | null {
  const m = new RegExp(`<cbc:${tag}\\b[^>]*>([^<]*)</cbc:${tag}>`).exec(fragment)
  const t = m ? unescapeXml(m[1]).trim() : ''
  return t || null
}

function attrOf(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs)
  const v = m ? unescapeXml(m[1] ?? m[2] ?? '').trim() : ''
  return v || null
}

function envelopeAttachments(xml: string): Attachment[] {
  const out: Attachment[] = []
  const reference = /<cac:AdditionalDocumentReference\b[^>]*>([\s\S]*?)<\/cac:AdditionalDocumentReference>/g
  let ref: RegExpExecArray | null
  while ((ref = reference.exec(xml)) !== null) {
    const body = ref[1]
    const bin = /<cbc:EmbeddedDocumentBinaryObject([^>]*)>([^<]*)<\/cbc:EmbeddedDocumentBinaryObject>/.exec(body)
    if (!bin) continue
    const b64 = bin[2].replace(/\s+/g, '')
    if (!/mimeCode\s*=\s*["']application\/pdf["']/i.test(bin[1]) || !b64.startsWith('JVBERi0')) continue
    const at = body.search(/<cac:Attachment\b/)
    const head = at < 0 ? body : body.slice(0, at)
    out.push({
      n: out.length + 1,
      filename: attrOf(bin[1], 'filename') ?? textOf(head, 'ID'),
      description: textOf(body, 'DocumentDescription') ?? textOf(body, 'DocumentType'),
      base64: b64,
    })
  }
  return out
}

export function extractEnvelopePdfs(xml: string): { main: { kind: PdfKind; base64: string } | null; attachments: Attachment[] } {
  const attachments = envelopeAttachments(xml)
  const r = /<env:DocumentPdf[^>]*>([^<]*)<\/env:DocumentPdf>/.exec(xml)
  const rendering = r ? r[1].replace(/\s+/g, '') : ''
  const main = rendering.startsWith('JVBERi0')
    ? { kind: 'sef_rendering' as const, base64: rendering }
    : attachments[0] ? { kind: 'supplier_attachment' as const, base64: attachments[0].base64 } : null
  return { main, attachments }
}

/** The document without its base64 PDFs, as sef-fetch-invoice stores it. */
export const slimXml = (xml: string) => xml
  .replace(/(<env:DocumentPdf[^>]*>)[^<]*(<\/env:DocumentPdf>)/g, '$1$2')
  .replace(/(<cbc:EmbeddedDocumentBinaryObject[^>]*>)[^<]*(<\/cbc:EmbeddedDocumentBinaryObject>)/g, '$1$2')

function toBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/** `<company_id>/<sef_invoice_id>.pdf`: the inbox's convention, so a row moved into the inbox keeps a path the inbox reads. */
export const purchasePdfPath = (companyId: string, sefInvoiceId: number | string) => `${companyId}/${sefInvoiceId}.pdf`
const purchaseAttachmentPath = (companyId: string, sefInvoiceId: number | string, n: number) =>
  `${companyId}/${sefInvoiceId}/prilog-${n}.pdf`

/** salesInvoice.ts salesPdfPath: the issued-invoice inbox's convention, beside the purchase files. */
export const salesPdfPath = (companyId: string, id: number | string) => `${companyId}/sales/${id}.pdf`

const isPdfBytes = (b: Uint8Array) =>
  b.length > 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d

function pdfFromBase64(t0: string): Uint8Array | null {
  const t = t0.replace(/\s+/g, '')
  if (!t.startsWith('JVBERi0') || !/^[A-Za-z0-9+/]+=*$/.test(t)) return null
  try {
    const bytes = toBytes(t)
    return isPdfBytes(bytes) ? bytes : null
  } catch { return null }
}

/**
 * salesInvoice.ts choosePdf: what the pdf endpoint sent if that is a PDF (raw,
 * or base64 text), else SEF's rendering inside the document, else nothing.
 */
export function chooseSalesPdf(
  endpointBody: Uint8Array | null, xml: string, endpointProblem?: string,
): { bytes: Uint8Array; source: 'endpoint' | 'document'; note?: undefined }
 | { bytes: null; source?: undefined; note: string } {
  if (endpointBody && isPdfBytes(endpointBody)) return { bytes: endpointBody, source: 'endpoint' }
  if (endpointBody) {
    const decoded = pdfFromBase64(new TextDecoder().decode(endpointBody))
    if (decoded) return { bytes: decoded, source: 'endpoint' }
  }
  const inside = /<env:DocumentPdf[^>]*>([^<]*)<\/env:DocumentPdf>/.exec(xml)
  const fromDocument = inside ? pdfFromBase64(inside[1]) : null
  if (fromDocument) return { bytes: fromDocument, source: 'document' }
  return { bytes: null, note: `PDF računa nije preuzet (${endpointProblem ?? 'odgovor nije PDF'}), a dokument ga ne sadrži.` }
}

// ─── The plumbing ──────────────────────────────────────────────────────────

/** What the function needs of a request; `index.ts` builds it from the real one. */
export interface Incoming {
  method: string
  authorization: string | null
  json: () => Promise<unknown>
}

/** What it answers; a string body is sent as text (the preflight's `ok`), anything else as JSON. */
export interface Answer {
  status: number
  body: unknown
}

/** As much of a fetch Response as this reads. */
export interface SefResponse {
  status: number
  ok: boolean
  text: () => Promise<string>
  json: () => Promise<unknown>
  /** The raw bytes: the issued-invoice pdf endpoint answers with a PDF. */
  arrayBuffer: () => Promise<ArrayBuffer>
}

/** supabase-js's `createClient`, or a fake of it. */
export type MakeClient = (url: string, key: string, options: Record<string, unknown>) => any

export interface Deps {
  env: (name: string) => string | undefined
  createClient: MakeClient
  /** `fetch` with a timeout; `index.ts` adds the abort signal. */
  fetch: (url: string, init: { method: string; headers: Record<string, string> }) => Promise<SefResponse>
  now: () => number
  sleep: (ms: number) => Promise<void>
  sha256Hex: (bytes: Uint8Array) => Promise<string>
}

interface Payload {
  action?: unknown
  direction?: unknown
  archiveId?: unknown
  confirmSeen?: unknown
}

const answer = (status: number, body: Record<string, unknown>): Answer =>
  ({ status, body: { fnVersion: FN_VERSION, ...body } })

const refuse = (status: number, error: string): Answer => answer(status, { error })

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Thrown out of a SEF call when the whole request must stop: a dead key, a key without the role, a rate limit. */
class SefStop extends Error {
  constructor(message: string, readonly httpStatus: number) { super(message) }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function handleSefArchive(req: Incoming, deps: Deps): Promise<Answer> {
  if (req.method === 'OPTIONS') return { status: 200, body: 'ok' }
  if (req.method !== 'POST') return refuse(405, 'Koristite POST.')

  const url = deps.env('SUPABASE_URL') || ''
  const anonKey = deps.env('SUPABASE_ANON_KEY') || ''
  const serviceKey = deps.env('SUPABASE_SERVICE_ROLE_KEY') || ''
  const missingEnv = [
    ['SUPABASE_URL', url], ['SUPABASE_ANON_KEY', anonKey], ['SUPABASE_SERVICE_ROLE_KEY', serviceKey],
  ].filter(([, value]) => !value).map(([name]) => name)
  if (missingEnv.length > 0) {
    return refuse(500, `Funkciji na serveru nedostaje ${missingEnv.join(', ')}. Ništa nije urađeno.`)
  }

  // ── 1. The caller's token ────────────────────────────────────────────────
  const bearer = (req.authorization || '').replace(/^Bearer\b\s*/i, '').trim()
  if (bearer === '') return refuse(401, NOT_SIGNED_IN)

  // ── 2. Who that is, as that caller ──────────────────────────────────────
  const asCaller = deps.createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${bearer}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: who, error: whoErr } = await asCaller.auth.getUser(bearer)
  if (whoErr || !who?.user?.id) return refuse(401, NOT_SIGNED_IN)

  const body = await req.json().catch(() => null) as Payload | null
  if (!body || typeof body !== 'object') return refuse(400, 'Zahtev nema čitljiv sadržaj. Ništa nije urađeno.')
  const action = typeof body.action === 'string' ? body.action : ''
  if (action !== 'pull' && action !== 'pdf' && action !== 'opening-pdfs') {
    return refuse(400, `Nepoznata radnja ${action ? `„${action}“` : '(nije navedena)'}; funkcija zna „pull“, „pdf“ i „opening-pdfs“. Ništa nije urađeno.`)
  }

  const predicate = action === 'pdf' ? 'is_member' : 'caller_is_administrator'
  const { data: allowed, error: roleErr } = await asCaller.rpc(predicate)
  if (roleErr) return refuse(500, `Vaša uloga nije mogla da se proveri, pa ništa nije urađeno: ${roleErr.message}`)
  // `!== true`: only the boolean true passes; the string "false" is truthy.
  if (allowed !== true) return refuse(403, action === 'pdf' ? ONLY_MEMBERS : ONLY_ADMINISTRATOR)

  if (action === 'pull') return pull(body, asCaller, deps, url, serviceKey)
  if (action === 'pdf') return archivePdf(body, asCaller, deps, url, serviceKey)
  return openingPdfs(deps, url, serviceKey)
}

// ─── Shared steps after the gate ───────────────────────────────────────────

function serviceClient(deps: Deps, url: string, serviceKey: string) {
  return deps.createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
}

interface Credentials { apiKey: string; companyId: string; base: string }

/** The SEF key, company and base URL, read as sef-pull reads them; or the refusal to send. */
async function readCredentials(admin: any): Promise<Credentials | Answer> {
  const { data: creds, error } = await admin
    .from('integration_credentials').select('*')
    .eq('provider', 'sef').eq('is_active', true).limit(1)
  if (error) return refuse(500, `SEF ključ nije mogao da se pročita: ${error.message}. Ništa nije urađeno.`)
  const cred = creds?.[0]
  if (!cred?.api_key) return refuse(400, NO_CREDENTIALS)
  const extra = (cred.extra || {}) as { company_id?: string; base_url?: string }
  if (!extra.company_id) return refuse(400, NO_COMPANY)
  return { apiKey: cred.api_key, companyId: extra.company_id, base: extra.base_url || DEFAULT_BASE }
}

const isAnswer = (v: unknown): v is Answer => !!v && typeof v === 'object' && 'status' in v && 'body' in v

/** Thrown out of a SEF call of a sales pass that would not end before the pass's deadline: the pass keeps what it has. */
class OutOfTime extends Error {}

/** SEF could not be reached at all (the fetch threw: a reset, a timeout). The message is the same plain sentence as before. */
class SefUnreachable extends Error {}

/** SEF answered, with a status that is not 2xx (401, 403 and 429 are `SefStop` before this). */
class SefHttpError extends Error {
  constructor(message: string, readonly httpStatus: number) { super(message) }
}

/**
 * A failure that says nothing about the invoice itself (SEF down, a 5xx, a
 * 408): the sales pass stops on it and asks again next time, rather than
 * storing the invoice half-known. Anything else (another 4xx, an answer that
 * is not a document, a document of another invoice) is the invoice's own.
 */
const isTransient = (e: unknown): e is SefUnreachable | SefHttpError =>
  e instanceof SefUnreachable || (e instanceof SefHttpError && (e.httpStatus >= 500 || e.httpStatus === 408))

interface CallerOptions {
  /**
   * A sales pass's clock. With it, a call (or a 429 wait) is started only
   * while it can end before the deadline (else `OutOfTime`), and a 429 is
   * waited out MAX_RATE_RETRIES times before it stops the request. Without
   * it (purchase, pdf, opening-pdfs) the caller is exactly Task 3's.
   */
  budget?: { startedAt: number; deadlineMs: number; marginMs: number }
}

type Sef = (path: string, method?: 'GET' | 'POST') => Promise<SefResponse>

/** One SEF call at a time with a gap between them. 401, 403 and 429 stop the request (`SefStop`). */
function sefCaller(deps: Deps, cred: Credentials, opts: CallerOptions = {}): Sef {
  let lastStartedAt: number | null = null
  const budget = opts.budget
  const roomFor = (waitMs: number) =>
    !budget || deps.now() - budget.startedAt + waitMs + SEF_TIMEOUT_MS + budget.marginMs <= budget.deadlineMs
  return async (path: string, method: 'GET' | 'POST' = 'GET'): Promise<SefResponse> => {
    for (let attempt = 0; ; attempt++) {
      if (lastStartedAt !== null) {
        const wait = lastStartedAt + MIN_GAP_MS - deps.now()
        if (!roomFor(Math.max(0, wait))) throw new OutOfTime()
        if (wait > 0) await deps.sleep(wait)
      } else if (!roomFor(0)) throw new OutOfTime()
      lastStartedAt = deps.now()
      let res: SefResponse
      try {
        res = await deps.fetch(`${cred.base}${path}`, { method, headers: { ApiKey: cred.apiKey } })
      } catch (e) {
        throw new SefUnreachable(`SEF nije dostupan: ${errText(e)}`)
      }
      if (res.status === 401) throw new SefStop(SEF_KEY_REJECTED, 401)
      // The purchase sentence names received invoices; an issued-invoice call gets sef-pull-sales' own.
      if (res.status === 403) throw new SefStop(path.startsWith('/sales-invoice') ? SEF_SALES_FORBIDDEN : SEF_FORBIDDEN, 403)
      if (res.status === 429) {
        if (budget && attempt < MAX_RATE_RETRIES) {
          const backoff = 1000 * 2 ** attempt
          if (!roomFor(backoff)) throw new OutOfTime()
          await res.text().catch(() => '')
          await deps.sleep(backoff)
          continue
        }
        throw new SefStop(SEF_RATE_LIMITED, 429)
      }
      return res
    }
  }
}

/**
 * The document of one received invoice, checked to be a document and to be
 * THAT invoice. Throws with a Serbian sentence; nothing is stored on a throw.
 */
async function fetchPurchaseDocument(sef: (path: string) => Promise<SefResponse>, sefInvoiceId: number | string): Promise<string> {
  const res = await sef(`/purchase-invoice/xml?invoiceId=${sefInvoiceId}`)
  if (!res.ok) throw new Error(`SEF je odgovorio ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`)
  const xml = await res.text()
  if (!xml.trimStart().startsWith('<') || !(xml.includes('<Invoice') || xml.includes('<CreditNote'))) {
    throw new Error('SEF nije vratio dokument fakture. Ništa nije sačuvano; pokušajte ponovo.')
  }
  const named = /<env:PurchaseInvoiceId>\s*([^<\s]+)\s*<\/env:PurchaseInvoiceId>/.exec(xml)?.[1]
  if (named && named !== String(sefInvoiceId)) {
    throw new Error(`SEF je vratio dokument fakture ${named}, a ne ${sefInvoiceId}. Ništa nije sačuvano.`)
  }
  return xml
}

/**
 * The document of one issued invoice, checked as sef-pull-sales checks it, and
 * to be THAT invoice when the envelope names one. Throws with a Serbian
 * sentence; nothing is stored on a throw.
 */
async function fetchSalesDocument(sef: Sef, id: number | string): Promise<string> {
  const res = await sef(`/sales-invoice/xml?invoiceId=${id}`)
  if (!res.ok) throw new SefHttpError(`SEF je odgovorio ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`, res.status)
  const xml = await res.text()
  if (!xml.trimStart().startsWith('<') || !(xml.includes('<Invoice') || xml.includes('<CreditNote'))) {
    throw new Error('SEF nije vratio dokument fakture. Ništa nije sačuvano; pokušajte ponovo.')
  }
  const named = /<env:SalesInvoiceId>\s*([^<\s]+)\s*<\/env:SalesInvoiceId>/.exec(xml)?.[1]
  if (named && named !== String(id)) {
    throw new Error(`SEF je vratio dokument fakture ${named}, a ne ${id}. Ništa nije sačuvano.`)
  }
  return xml
}

/**
 * The PDF of one issued invoice: the pdf endpoint first (one call); its
 * answer not a PDF, SEF's rendering inside the document (a second call).
 * `xml` is the document when it had to be fetched. SefStop passes through.
 */
async function fetchSalesPdf(sef: Sef, id: number | string): Promise<{ bytes: Uint8Array; xml: string | null }> {
  let body: Uint8Array | null = null
  let problem: string | undefined
  try {
    const res = await sef(`/sales-invoice/pdf?invoiceId=${id}`)
    if (res.ok) body = new Uint8Array(await res.arrayBuffer())
    else { problem = `SEF ${res.status}`; await res.text().catch(() => '') }
  } catch (e) {
    if (e instanceof SefStop) throw e
    problem = errText(e)
  }
  const direct = chooseSalesPdf(body, '', problem)
  if (direct.bytes) return { bytes: direct.bytes, xml: null }
  const xml = await fetchSalesDocument(sef, id)
  const inside = chooseSalesPdf(body, xml, problem)
  if (!inside.bytes) throw new Error(NO_PDF_IN_DOCUMENT)
  return { bytes: inside.bytes, xml }
}

interface SavedPdf { pdf_path: string; pdf_sha256: string; pdf_bytes: number; pdf_kind: PdfKind; pdf_saved_at: string }

async function uploadPdf(admin: any, deps: Deps, path: string, base64: string): Promise<{ sha256: string; bytes: number }> {
  return uploadBytes(admin, deps, path, toBytes(base64))
}

async function uploadBytes(admin: any, deps: Deps, path: string, bytes: Uint8Array): Promise<{ sha256: string; bytes: number }> {
  const { error } = await admin.storage.from('sef-pdf')
    .upload(path, bytes, { contentType: 'application/pdf', upsert: true })
  if (error) throw new Error(`PDF nije sačuvan: ${error.message}`)
  return { sha256: await deps.sha256Hex(bytes), bytes: bytes.length }
}

// ─── action: pull ──────────────────────────────────────────────────────────

const RUN_COLUMNS = 'period_from, period_to, month_done, finished_at, running_until, inserted, refreshed, skipped_in_inbox, pending_ids'

async function pull(body: Payload, asCaller: any, deps: Deps, url: string, serviceKey: string): Promise<Answer> {
  // The sales pass's clock starts here, before the claim and its reads.
  const startedAt = deps.now()
  const direction = typeof body.direction === 'string' ? body.direction : ''
  if (direction !== 'purchase' && direction !== 'sales') {
    return refuse(400, 'Smer mora biti „purchase“ ili „sales“. Ništa nije urađeno.')
  }

  // Books start, asked as the caller (an administrator is a member, and
  // `books_start()` answers members), so a refusal never builds a service client.
  const { data: start, error: startErr } = await asCaller.rpc('books_start')
  if (startErr) return refuse(500, `Početak knjiga nije mogao da se pročita: ${startErr.message}. Ništa nije urađeno.`)
  if (!isIsoDate(start)) return refuse(400, BOOKS_START_MISSING)
  const period = archivePeriod(start)
  if (periodIsEmpty(period)) {
    return answer(200, {
      done: true, month: null, inserted: 0, refreshed: 0, skipped_in_inbox: 0, linked: 0, proposals: 0,
      message: PERIOD_EMPTY, period,
    })
  }

  // ── The service-role client, from here on ────────────────────────────────
  const admin = serviceClient(deps, url, serviceKey)
  const cred = await readCredentials(admin)
  if (isAnswer(cred)) return cred
  const companyId = cred.companyId

  // ── Claim the run ────────────────────────────────────────────────────────
  // A first-ever run is inserted (on conflict nothing: a parallel first click
  // gets nothing back and is told the run is busy). An existing run is taken
  // only when nobody holds it. A run of another window (books start moved),
  // or one already read to the end, starts over from January: a new click on
  // a finished archive refreshes every status.
  const nowIso = new Date(deps.now()).toISOString()
  const lease = new Date(deps.now() + LEASE_MS).toISOString()
  const fresh = {
    period_from: period.from, period_to: period.to, month_done: null, pending_ids: [],
    inserted: 0, refreshed: 0, skipped_in_inbox: 0, started_at: nowIso, finished_at: null, last_error: null,
  }
  const runs = () => admin.from('sef_archive_runs')

  const { data: existing, error: readErr } = await runs()
    .select(RUN_COLUMNS).eq('company_id', companyId).eq('direction', direction).maybeSingle()
  if (readErr) return refuse(500, `Stanje povlačenja nije moglo da se pročita: ${readErr.message}. Ništa nije urađeno.`)

  let run: any
  if (!existing) {
    const { data: inserted, error } = await runs()
      .upsert({ company_id: companyId, direction, ...fresh, running_until: lease, updated_at: nowIso },
        { onConflict: 'company_id,direction', ignoreDuplicates: true })
      .select(RUN_COLUMNS)
    if (error) return refuse(500, `Povlačenje nije moglo da počne: ${error.message}. Ništa nije urađeno.`)
    run = inserted?.[0]
  } else {
    const startOver = existing.period_from !== period.from || existing.period_to !== period.to
      || existing.finished_at !== null
    const { data: claimed, error } = await runs()
      .update({ ...(startOver ? fresh : {}), running_until: lease, updated_at: nowIso })
      .eq('company_id', companyId).eq('direction', direction)
      .or(`running_until.is.null,running_until.lt."${nowIso}"`)
      .select(RUN_COLUMNS)
    if (error) return refuse(500, `Povlačenje nije moglo da počne: ${error.message}. Ništa nije urađeno.`)
    run = claimed?.[0]
  }
  if (!run) return refuse(409, ARCHIVE_BUSY)

  // Every write from here on is fenced on the lease: a pass that outlived it
  // and lost the run to another one writes nothing to the cursor.
  const fenced = (patch: Record<string, unknown>) => runs()
    .update({ ...patch, updated_at: new Date(deps.now()).toISOString() })
    .eq('company_id', companyId).eq('direction', direction).eq('running_until', lease)
    .select('month_done')
  // A write that ends the pass releases the lease. If it fails (not: finds
  // the lease gone, which is another pass's run now), one best-effort second
  // write releases it alone, so the run is not held for the whole lease.
  const endPass = async (patch: Record<string, unknown>, lastError: string | null) => {
    const first = await fenced(patch)
    if (first.error) await fenced({ running_until: null, last_error: lastError ?? first.error.message })
    return first
  }
  const release = async (message: string, status: number, extra: Record<string, unknown> = {}) => {
    await endPass({ running_until: null, last_error: message }, message)
    return answer(status, { error: message, ...extra })
  }

  const month = nextMonth(run.month_done ?? null, period)
  if (!month) {
    await endPass({ running_until: null, finished_at: new Date(deps.now()).toISOString(), last_error: null }, null)
    return answer(200, {
      done: true, month: null, inserted: 0, refreshed: 0, skipped_in_inbox: 0, linked: 0, proposals: 0,
      message: `${direction === 'sales' ? 'Izlazne' : 'Ulazne'} fakture ${periodLabel(period)} su povučene.`, period,
      totals: { inserted: run.inserted ?? 0, refreshed: run.refreshed ?? 0, skipped_in_inbox: run.skipped_in_inbox ?? 0 },
    })
  }
  if (direction === 'sales') {
    return salesPass({ deps, admin, cred, companyId, period, start, month, run, endPass, release, startedAt })
  }
  const monthKey = month.from.slice(0, 7)
  const notWritten = `Mesec ${srMonth(month.from)} nije upisan; sledeći klik ga čita ponovo.`

  // ── 1. The month, from the overview (headers only: never marks Seen) ────
  const sef = sefCaller(deps, cred)
  let res: SefResponse
  try {
    res = await sef(`/purchase-invoice/overview?dateFrom=${month.from}&dateTo=${month.to}`)
  } catch (e) {
    const status = e instanceof SefStop ? e.httpStatus : 502
    return release(`${errText(e)} ${notWritten}`, status, { month: monthKey })
  }
  if (!res.ok) {
    return release(`SEF je odgovorio ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}. ${notWritten}`, 502, { month: monthKey })
  }
  const listed = await res.json().catch(() => null)
  if (!Array.isArray(listed)) return release(`SEF nije vratio spisak faktura. ${notWritten}`, 502, { month: monthKey })

  // ── 2. Into the archive ──────────────────────────────────────────────────
  const rows = listed.map(purchaseArchiveRow)
  const { data: up, error: upErr } = await admin
    .rpc('sef_archive_upsert', { p_company: companyId, p_direction: direction, p_rows: rows })
  if (upErr) return release(`Arhiva nije prihvatila fakture: ${upErr.message}. ${notWritten}`, 500, { month: monthKey })
  const u = (Array.isArray(up) ? up[0] : up) || {}

  // ── 3. Linked to the opening balance ─────────────────────────────────────
  // A failed link keeps the cursor where it was: the month is read again and
  // linked on the next click (both steps are idempotent).
  const { data: lk, error: linkErr } = await admin.rpc('sef_archive_link', { p_company: companyId })
  if (linkErr) {
    return release(`Fakture su upisane u arhivu, ali povezivanje sa početnim stanjem nije uspelo: ${linkErr.message}. ${notWritten}`, 500, { month: monthKey })
  }
  const l = (Array.isArray(lk) ? lk[0] : lk) || {}

  const counts = {
    inserted: Number(u.inserted ?? 0),
    refreshed: Number(u.refreshed ?? 0),
    skipped_in_inbox: Number(u.skipped_in_inbox ?? 0),
    // Rows SEF listed with no usable invoice id: not stored, and said so.
    unreadable: Number(u.unreadable ?? 0),
    linked: Number(l.linked ?? 0),
    proposals: Number(l.proposed ?? 0),
  }
  const afterStart = rows.filter(r => {
    const t = turnoverDate(r as DatedRow)
    return t !== null && t >= start
  }).length

  // ── 4. The cursor, fenced ───────────────────────────────────────────────
  const following = nextMonth(firstOfMonth(month.from), period)
  const done = following === null
  const totals = {
    inserted: (run.inserted ?? 0) + counts.inserted,
    refreshed: (run.refreshed ?? 0) + counts.refreshed,
    skipped_in_inbox: (run.skipped_in_inbox ?? 0) + counts.skipped_in_inbox,
  }
  const { data: wrote, error: cursorErr } = await endPass({
    month_done: firstOfMonth(month.from), ...totals, running_until: null, last_error: null,
    finished_at: done ? new Date(deps.now()).toISOString() : null,
  }, null)
  const kept = !cursorErr && Array.isArray(wrote) && wrote.length > 0

  let message = `Ulazne fakture za ${srMonth(month.from)}: novih ${counts.inserted}, osveženih ${counts.refreshed}, `
    + `već u sandučetu ${counts.skipped_in_inbox}. Povezano sa početnim stanjem: ${counts.linked}; `
    + `predloga za potvrdu: ${counts.proposals}.`
  if (counts.unreadable > 0) {
    message += ` Bez upotrebljivog broja fakture na SEF-u, pa nisu upisane: ${counts.unreadable}.`
  }
  if (afterStart > 0) {
    message += ` Sa prometom od početka knjiga (${sr(start)}): ${afterStart}; ostaju u arhivi dok ih redovno povlačenje ne preuzme.`
  }
  if (!kept) {
    message += ` Mesto do kog se stiglo nije zapamćeno${cursorErr ? ` (${cursorErr.message})` : ' (povlačenje je u međuvremenu preuzeo drugi prolaz)'}; sledeći klik ponovo čita ovaj mesec, bez dupliranja.`
  } else {
    message += done ? ` Povučeno je sve ${periodLabel(period)}.` : ` Sledeći prolaz čita ${srMonth(following!.from)}.`
  }

  return answer(200, {
    done: kept ? done : false,
    month: monthKey,
    ...counts,
    turnover_from_books_start: afterStart,
    message,
    period,
    totals,
    cursor_kept: kept,
  })
}

// ─── action: pull, direction: sales ────────────────────────────────────────
//
// One call is one step of one month:
//   1. When the run keeps no ids for the month (`pending_ids` empty), the month
//      is listed once per status, ALL eight. Otherwise the kept ids are used
//      and SEF is not asked for a list.
//   2. An id the inbox has is skipped (no SEF call). An id the archive has with
//      its document gets the list's status (no call of its own: a refresh). The
//      rest are the month's ids to fetch.
//   3. For at most MAX_NEW_SALES_PER_CALL of them, while the clock allows:
//      status, then document. Never the PDF.
//   4. `sef_archive_upsert`, then `sef_archive_link`.
//   5. The fenced cursor write: the ids not reached go back to `pending_ids`;
//      when none is left, `month_done` moves to this month.
// A failure anywhere before 5 writes nothing and releases the lease, as on the
// purchase side; a pass that stopped for time, on a SEF refusal in step 3, or
// on a transient SEF failure in step 3 (unreachable, 5xx, 408: that invoice
// goes back to the front of `pending_ids`), keeps what it fetched. An
// invoice's own failure (another 4xx, not a document, another invoice's
// document) stores it half-known and the pass goes on.

interface SalesPassContext {
  deps: Deps
  admin: any
  cred: Credentials
  companyId: string
  period: Period
  start: string
  month: Period
  run: any
  endPass: (patch: Record<string, unknown>, lastError: string | null) => Promise<{ data: any; error: any }>
  release: (message: string, status: number, extra?: Record<string, unknown>) => Promise<Answer>
  startedAt: number
}

/** Which of `ids` the table holds for this company's issued invoices, and whether each has its document. */
async function knownSalesIds(admin: any, companyId: string, table: 'sef_inbox' | 'sef_archive', ids: number[]): Promise<Map<number, boolean> | string> {
  const out = new Map<number, boolean>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await admin.from(table)
      .select(table === 'sef_archive' ? 'sef_invoice_id, ubl_fetched_at' : 'sef_invoice_id')
      .eq('company_id', companyId).eq('direction', 'sales').in('sef_invoice_id', ids.slice(i, i + 200))
    if (error) return String(error.message)
    for (const r of (data || []) as { sef_invoice_id: number | string; ubl_fetched_at?: string | null }[]) {
      out.set(Number(r.sef_invoice_id), !!r.ubl_fetched_at)
    }
  }
  return out
}

async function salesPass(c: SalesPassContext): Promise<Answer> {
  const { deps, admin, cred, companyId, period, start, month, run, endPass, release } = c
  const monthKey = month.from.slice(0, 7)
  const label = srMonth(month.from)
  const notWritten = `Mesec ${label} nije upisan; sledeći klik ga čita ponovo.`
  const sef = sefCaller(deps, cred, {
    budget: { startedAt: c.startedAt, deadlineMs: SALES_DEADLINE_MS, marginMs: SALES_WRITE_MARGIN_MS },
  })

  const kept: number[] = (Array.isArray(run.pending_ids) ? run.pending_ids : [])
    .map((v: unknown) => Number(v)).filter((n: number) => Number.isSafeInteger(n))
  const listing = kept.length === 0
  const listedStatus = new Map<number, string>()

  // ── 1. The month's ids ───────────────────────────────────────────────────
  if (listing) {
    try {
      for (const status of SALES_ARCHIVE_STATUSES) {
        const res = await sef(salesIdsPath(status, month.from, month.to), 'POST')
        if (!res.ok) {
          return release(`SEF je odgovorio ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}. ${notWritten}`, 502, { month: monthKey })
        }
        const ids = readSalesIds(await res.json().catch(() => null))
        if (ids === null) return release(`SEF nije vratio spisak faktura. ${notWritten}`, 502, { month: monthKey })
        // An id listed under more than one status: a voided one (listed last)
        // wins, since an invoice that was stornoed may still sit in an older list.
        for (const id of ids) {
          if (!listedStatus.has(id) || (SALES_VOIDED_STATUSES as readonly string[]).includes(status)) listedStatus.set(id, status)
        }
      }
    } catch (e) {
      if (e instanceof OutOfTime) {
        return release(`SEF odgovara presporo, pa spisak izlaznih faktura za ${label} nije pročitan do kraja. Pokušajte ponovo za nekoliko minuta. ${notWritten}`, 503, { month: monthKey })
      }
      return release(`${errText(e)} ${notWritten}`, e instanceof SefStop ? e.httpStatus : 502, { month: monthKey })
    }
  }
  const candidates = listing ? [...listedStatus.keys()] : kept

  // ── 2. What the inbox and the archive already have ──────────────────────
  const inInbox = await knownSalesIds(admin, companyId, 'sef_inbox', candidates)
  if (typeof inInbox === 'string') return release(`Sanduče nije moglo da se pročita: ${inInbox}. ${notWritten}`, 500, { month: monthKey })
  const archived = await knownSalesIds(admin, companyId, 'sef_archive', candidates)
  if (typeof archived === 'string') return release(`Arhiva nije mogla da se pročita: ${archived}. ${notWritten}`, 500, { month: monthKey })

  let skippedInInbox = 0
  const refreshRows: Record<string, unknown>[] = []
  const pending: number[] = []
  for (const id of candidates) {
    if (inInbox.has(id)) { skippedInInbox++; continue }
    if (archived.get(id) === true) {
      // In the archive with its document: the status the list gave, with no
      // call of its own. (A later pass of the month finds here what a pass
      // whose link failed had stored; it is not fetched again.)
      if (listing) refreshRows.push({ sef_invoice_id: id, sef_status: listedStatus.get(id) ?? null })
      continue
    }
    pending.push(id)
  }

  // ── 3. Status and document, never the PDF ───────────────────────────────
  const fetched: Record<string, unknown>[] = []
  const halfKnown: Record<string, unknown>[] = []
  const failures: { sef_invoice_id: number; error: string }[] = []
  const finished = new Set<number>()
  // A stop: a SEF refusal (`SefStop`), or a transient failure, which names the
  // invoice it stopped at.
  let stopped: { message: string; httpStatus: number } | null = null
  let stoppedAt: number | null = null
  for (const id of pending.slice(0, MAX_NEW_SALES_PER_CALL)) {
    let status: string | null = listedStatus.get(id) ?? null
    try {
      const sres = await sef(`/sales-invoice?invoiceId=${id}`)
      if (!sres.ok) throw new SefHttpError(`SEF je odgovorio ${sres.status} na pitanje o statusu.`, sres.status)
      const said = await sres.json().catch(() => null)
      status = readSalesStatus(said)?.status ?? status
      const xml = await fetchSalesDocument(sef, id)
      fetched.push(salesArchiveRow(id, status, said, xml))
    } catch (e) {
      if (e instanceof OutOfTime) break
      if (e instanceof SefStop) { stopped = e; break }
      if (isTransient(e)) {
        // SEF down or failing, not this invoice: stop here, keep what was
        // fetched, and ask about this one first next time.
        const cause = /[.!?]$/.test(e.message) ? e.message : `${e.message}.`
        stopped = {
          message: `${cause} Faktura ${id} nije preuzeta; ono što je preuzeto pre nje je sačuvano, a sledeći klik nastavlja od nje.`,
          httpStatus: e instanceof SefHttpError && e.httpStatus === 503 ? 503 : 502,
        }
        stoppedAt = id
        break
      }
      // The invoice's own failure. Never dropped: the row lands with what is
      // known, and an archive row without its document is fetched again when
      // the archive is refreshed.
      halfKnown.push({ sef_invoice_id: id, sef_status: status })
      failures.push({ sef_invoice_id: id, error: errText(e) })
    }
    finished.add(id)
  }
  const notReached = pending.filter(id => !finished.has(id) && id !== stoppedAt)
  const remaining = stoppedAt !== null ? [stoppedAt, ...notReached] : notReached
  const rows = [...refreshRows, ...fetched, ...halfKnown]

  // ── 4. Into the archive, then linked to the opening balance ─────────────
  let u: any = {}
  let l: any = {}
  if (rows.length > 0) {
    const { data: up, error: upErr } = await admin
      .rpc('sef_archive_upsert', { p_company: companyId, p_direction: 'sales', p_rows: rows })
    if (upErr) return release(`Arhiva nije prihvatila fakture: ${upErr.message}. ${notWritten}`, 500, { month: monthKey })
    u = (Array.isArray(up) ? up[0] : up) || {}
    const { data: lk, error: linkErr } = await admin.rpc('sef_archive_link', { p_company: companyId })
    if (linkErr) {
      return release(`Fakture su upisane u arhivu, ali povezivanje sa početnim stanjem nije uspelo: ${linkErr.message}. ${notWritten}`, 500, { month: monthKey })
    }
    l = (Array.isArray(lk) ? lk[0] : lk) || {}
  }

  const counts = {
    inserted: Number(u.inserted ?? 0),
    refreshed: Number(u.refreshed ?? 0),
    skipped_in_inbox: skippedInInbox + Number(u.skipped_in_inbox ?? 0),
    unreadable: Number(u.unreadable ?? 0),
    linked: Number(l.linked ?? 0),
    proposals: Number(l.proposed ?? 0),
  }
  const afterStart = fetched.filter(r => {
    const t = turnoverDate(r as DatedRow)
    return t !== null && t >= start
  }).length

  // ── 5. The cursor, fenced ───────────────────────────────────────────────
  const monthDone = remaining.length === 0
  const following = monthDone ? nextMonth(firstOfMonth(month.from), period) : null
  const done = monthDone && following === null
  const totals = {
    inserted: (run.inserted ?? 0) + counts.inserted,
    refreshed: (run.refreshed ?? 0) + counts.refreshed,
    skipped_in_inbox: (run.skipped_in_inbox ?? 0) + counts.skipped_in_inbox,
  }
  const stopMessage = stopped === null ? null
    : stoppedAt !== null ? stopped.message
    : `${stopped.message} Ono što je preuzeto pre toga je sačuvano; sledeći klik nastavlja.`
  const { data: wrote, error: cursorErr } = await endPass({
    ...(monthDone ? { month_done: firstOfMonth(month.from) } : {}),
    pending_ids: remaining, ...totals, running_until: null, last_error: stopMessage,
    finished_at: done ? new Date(deps.now()).toISOString() : null,
  }, stopMessage)
  const cursorKept = !cursorErr && Array.isArray(wrote) && wrote.length > 0

  let message = `Izlazne fakture za ${label}: novih ${counts.inserted}, osveženih ${counts.refreshed}, `
    + `već u sandučetu ${counts.skipped_in_inbox}. Povezano sa početnim stanjem: ${counts.linked}; `
    + `predloga za potvrdu: ${counts.proposals}.`
  if (failures.length > 0) {
    message += ` Dokument sa SEF-a nije preuzet za ${failures.length}, pa su u arhivi samo sa brojem i statusom; ponovo se traži kad se arhiva sledeći put osveži.`
  }
  if (counts.unreadable > 0) {
    message += ` Bez upotrebljivog broja fakture na SEF-u, pa nisu upisane: ${counts.unreadable}.`
  }
  if (afterStart > 0) {
    message += ` Sa prometom od početka knjiga (${sr(start)}): ${afterStart}; ostaju u arhivi dok ih redovno povlačenje ne preuzme.`
  }
  if (!cursorKept) {
    message += ` Mesto do kog se stiglo nije zapamćeno${cursorErr ? ` (${cursorErr.message})` : ' (povlačenje je u međuvremenu preuzeo drugi prolaz)'}; sledeći klik ponovo čita ovaj mesec, bez dupliranja.`
  } else if (!monthDone) {
    message += ` Za ${label} ostalo je još ${remaining.length}; sledeći prolaz nastavlja.`
  } else {
    message += done ? ` Povučeno je sve ${periodLabel(period)}.` : ` Sledeći prolaz čita ${srMonth(following!.from)}.`
  }

  const result = {
    done: cursorKept ? done : false,
    month: monthKey,
    ...counts,
    turnover_from_books_start: afterStart,
    message,
    period,
    totals,
    cursor_kept: cursorKept,
    listed: listing ? listedStatus.size : null,
    fetched: fetched.length,
    failed: failures.length,
    failures,
    remaining: remaining.length,
  }
  if (stopped) return answer(stopped.httpStatus, { error: stopMessage, ...result })
  return answer(200, result)
}

// ─── action: pdf ───────────────────────────────────────────────────────────

const ARCHIVE_PDF_COLUMNS = 'id, company_id, direction, sef_invoice_id, sef_status, pdf_path, pdf_kind, ubl_xml'

async function archivePdf(body: Payload, asCaller: any, deps: Deps, url: string, serviceKey: string): Promise<Answer> {
  const archiveId = typeof body.archiveId === 'string' ? body.archiveId.trim() : ''
  if (!UUID.test(archiveId)) return refuse(400, 'Nije rečeno koja faktura iz arhive (archiveId). Ništa nije preuzeto.')

  // Read AS THE CALLER: RLS shows only the archive of companies he may see.
  const { data: row, error: rowErr } = await asCaller
    .from('sef_archive').select(ARCHIVE_PDF_COLUMNS).eq('id', archiveId).maybeSingle()
  if (rowErr) return refuse(500, `Faktura iz arhive nije mogla da se pročita: ${rowErr.message}. Ništa nije preuzeto.`)
  if (!row) return refuse(404, NOT_IN_ARCHIVE)

  // Already kept: served from storage, SEF is not asked again.
  if (row.pdf_path) return answer(200, { path: row.pdf_path, pdf_kind: row.pdf_kind ?? null, already_had_it: true })

  // An issued invoice: reading it marks nothing, so no confirmation is asked.
  if (row.direction === 'sales') return salesArchivePdf(row, deps, url, serviceKey)

  // A fetch would mark a New invoice Seen. Only the person's explicit yes,
  // and only from someone who keeps the books (R7, as sef-fetch-invoice):
  // a member who does not may open what SEF has already seen, nothing else.
  if (!fetchIsQuiet(row.sef_status)) {
    const { data: books, error: booksErr } = await asCaller.rpc('can_write_books')
    if (booksErr) return refuse(500, `Vaša uloga nije mogla da se proveri, pa ništa nije preuzeto: ${booksErr.message}`)
    const canConfirm = books === true
    if (body.confirmSeen !== true) {
      const known = String(row.sef_status ?? '').trim() !== ''
      return answer(200, {
        needsConfirm: true, canConfirm,
        message: canConfirm ? (known ? CONFIRM_SEEN : CONFIRM_UNKNOWN_STATUS) : ONLY_BOOKKEEPERS_OPEN_NEW,
        sef_status: row.sef_status ?? null,
      })
    }
    if (!canConfirm) return refuse(403, ONLY_BOOKKEEPERS_OPEN_NEW)
  }

  // ── The service-role client, from here on ────────────────────────────────
  const admin = serviceClient(deps, url, serviceKey)
  const cred = await readCredentials(admin)
  if (isAnswer(cred)) return cred
  if (String(row.company_id) !== String(cred.companyId)) return refuse(409, OTHER_COMPANY)

  let xml: string
  try {
    xml = await fetchPurchaseDocument(sefCaller(deps, cred), row.sef_invoice_id)
  } catch (e) {
    return refuse(e instanceof SefStop ? e.httpStatus : 502, errText(e))
  }

  const { main } = extractEnvelopePdfs(xml)
  if (!main) return refuse(502, NO_PDF_IN_DOCUMENT)

  const path = purchasePdfPath(row.company_id, row.sef_invoice_id)
  let stored: { sha256: string; bytes: number }
  try {
    stored = await uploadPdf(admin, deps, path, main.base64)
  } catch (e) {
    return refuse(500, `${errText(e)}. Ništa nije zapisano.`)
  }
  const nowIso = new Date(deps.now()).toISOString()
  const saved: SavedPdf & { pdf_note: string } = {
    pdf_path: path, pdf_sha256: stored.sha256, pdf_bytes: stored.bytes, pdf_kind: main.kind, pdf_saved_at: nowIso,
    pdf_note: main.kind === 'sef_rendering' ? NOTE_ARCHIVE_RENDERING : NOTE_ARCHIVE_ATTACHMENT,
  }
  // The document itself is kept too when the row has none: the turnover
  // trigger then reads its ActualDeliveryDate, and no later step asks SEF again.
  const patch: Record<string, unknown> = { ...saved }
  if (!row.ubl_xml) { patch.ubl_xml = slimXml(xml); patch.ubl_fetched_at = nowIso }

  const { data: updated, error: saveErr } = await admin.from('sef_archive')
    .update(patch).eq('id', row.id).select('id')
  if (saveErr) return refuse(500, `PDF je sačuvan, ali nije zabeležen uz fakturu: ${saveErr.message}`)
  if (!Array.isArray(updated) || updated.length === 0) {
    // Linked to the opening balance (or reached the inbox) in the meantime.
    return refuse(409, NOT_IN_ARCHIVE)
  }
  return answer(200, { path, pdf_kind: main.kind, already_had_it: false })
}

/**
 * The PDF of an issued archive invoice, on a click: the pdf endpoint, else
 * SEF's rendering inside the document. Kept at the issued-invoice inbox's
 * path, so a row moved into the inbox keeps a path the inbox reads.
 */
async function salesArchivePdf(row: any, deps: Deps, url: string, serviceKey: string): Promise<Answer> {
  const admin = serviceClient(deps, url, serviceKey)
  const cred = await readCredentials(admin)
  if (isAnswer(cred)) return cred
  if (String(row.company_id) !== String(cred.companyId)) return refuse(409, OTHER_COMPANY)

  let got: { bytes: Uint8Array; xml: string | null }
  try {
    got = await fetchSalesPdf(sefCaller(deps, cred), row.sef_invoice_id)
  } catch (e) {
    return refuse(e instanceof SefStop ? e.httpStatus : 502, errText(e))
  }

  const path = salesPdfPath(row.company_id, row.sef_invoice_id)
  let stored: { sha256: string; bytes: number }
  try {
    stored = await uploadBytes(admin, deps, path, got.bytes)
  } catch (e) {
    return refuse(500, `${errText(e)}. Ništa nije zapisano.`)
  }
  const nowIso = new Date(deps.now()).toISOString()
  // SEF's own rendering, whether the endpoint sent it or the document held it (as sef-pull-sales labels it).
  const patch: Record<string, unknown> = {
    pdf_path: path, pdf_sha256: stored.sha256, pdf_bytes: stored.bytes, pdf_kind: 'sef_rendering', pdf_saved_at: nowIso,
    pdf_note: NOTE_ARCHIVE_RENDERING,
  }
  if (!row.ubl_xml && got.xml) { patch.ubl_xml = slimXml(got.xml); patch.ubl_fetched_at = nowIso }

  const { data: updated, error: saveErr } = await admin.from('sef_archive')
    .update(patch).eq('id', row.id).select('id')
  if (saveErr) return refuse(500, `PDF je sačuvan, ali nije zabeležen uz fakturu: ${saveErr.message}`)
  if (!Array.isArray(updated) || updated.length === 0) return refuse(409, NOT_IN_ARCHIVE)
  return answer(200, { path, pdf_kind: 'sef_rendering', already_had_it: false })
}

// ─── action: opening-pdfs ──────────────────────────────────────────────────

async function openingPdfs(deps: Deps, url: string, serviceKey: string): Promise<Answer> {
  const startedAt = deps.now()
  const admin = serviceClient(deps, url, serviceKey)
  const cred = await readCredentials(admin)
  if (isAnswer(cred)) return cred
  const companyId = cred.companyId

  // The opening-balance invoices of the company whose SEF key this is ...
  const { data: opening, error: openErr } = await admin.from('invoices').select('id')
    .eq('company_id', companyId).eq('opening_balance', true).is('deleted_at', null)
  if (openErr) return refuse(500, `Fakture početnog stanja nisu mogle da se pročitaju: ${openErr.message}. Ništa nije urađeno.`)
  const ids: string[] = (opening || []).map((r: { id: string }) => String(r.id))

  // ... and the received SEF invoices linked to them that have no PDF yet.
  const candidates: any[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await admin.from('sef_inbox')
      .select('id, company_id, sef_invoice_id, sef_status, ubl_xml')
      .eq('company_id', companyId).eq('direction', 'purchase').eq('state', 'imported')
      .is('pdf_path', null).in('imported_invoice_id', ids.slice(i, i + 100))
    if (error) return refuse(500, `SEF fakture početnog stanja nisu mogle da se pročitaju: ${error.message}. Ništa nije urađeno.`)
    candidates.push(...(data || []))
  }
  candidates.sort((a, b) => Number(a.sef_invoice_id) - Number(b.sef_invoice_id))

  // ... and the ISSUED SEF invoices linked to them that have no PDF yet (an
  // archive row the link moved arrives without one). Reading an issued
  // invoice marks nothing, so none of them is held back.
  const salesCandidates: any[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await admin.from('sef_inbox')
      .select('id, company_id, sef_invoice_id, sef_status, ubl_xml')
      .eq('company_id', companyId).eq('direction', 'sales').eq('state', 'imported')
      .is('pdf_path', null).in('imported_invoice_id', ids.slice(i, i + 100))
    if (error) return refuse(500, `SEF fakture početnog stanja nisu mogle da se pročitaju: ${error.message}. Ništa nije urađeno.`)
    salesCandidates.push(...(data || []))
  }
  salesCandidates.sort((a, b) => Number(a.sef_invoice_id) - Number(b.sef_invoice_id))

  // An automatic step: New, ReNotified and unknown are never fetched.
  const quiet = candidates.filter(r => fetchIsQuiet(r.sef_status))
  const skippedNew = candidates.length - quiet.length
  // Received first, then issued.
  const work = [...quiet.map(row => ({ row, sales: false })), ...salesCandidates.map(row => ({ row, sales: true }))]

  // One caller for both directions, so the gap holds between every two calls.
  const sef = sefCaller(deps, cred)
  let saved = 0
  let attempted = 0
  let attachmentProblems = 0
  const failures: { sef_invoice_id: number | string; error: string }[] = []
  let stopped: SefStop | null = null

  for (const { row, sales } of work) {
    if (attempted >= MAX_OPENING_PDFS_PER_CALL) break
    if (deps.now() - startedAt + SEF_TIMEOUT_MS + OPENING_PDFS_UPLOAD_MARGIN_MS > OPENING_PDFS_DEADLINE_MS) break
    attempted++
    try {
      if (sales) {
        await openingSalesPdf(admin, deps, sef, companyId, row)
        saved++
        continue
      }
      const xml = await fetchPurchaseDocument(sef, row.sef_invoice_id)
      const { main, attachments } = extractEnvelopePdfs(xml)
      if (!main) throw new Error(NO_PDF_IN_DOCUMENT)
      const path = purchasePdfPath(companyId, row.sef_invoice_id)
      const stored = await uploadPdf(admin, deps, path, main.base64)
      const nowIso = new Date(deps.now()).toISOString()

      // The supplier's attachments beside it, as sef-fetch-invoice keeps them.
      // A lost attachment never costs the invoice's PDF.
      const kept = []
      for (const a of attachments) {
        try {
          const aPath = purchaseAttachmentPath(companyId, row.sef_invoice_id, a.n)
          const s = await uploadPdf(admin, deps, aPath, a.base64)
          kept.push({
            inbox_id: row.id, company_id: companyId, n: a.n, path: aPath,
            filename: a.filename, description: a.description, sha256: s.sha256, bytes: s.bytes, saved_at: nowIso,
          })
        } catch { attachmentProblems++ /* the invoice's PDF still lands */ }
      }
      if (kept.length) {
        const { error: attErr } = await admin.from('sef_inbox_attachments').upsert(kept, { onConflict: 'path' })
        if (attErr) attachmentProblems += kept.length
      }

      const patch: Record<string, unknown> = {
        pdf_path: path, pdf_sha256: stored.sha256, pdf_bytes: stored.bytes, pdf_kind: main.kind, pdf_saved_at: nowIso,
        pdf_note: main.kind === 'sef_rendering' ? NOTE_OPENING_RENDERING : NOTE_OPENING_ATTACHMENT,
      }
      if (!row.ubl_xml) { patch.ubl_xml = slimXml(xml); patch.ubl_fetched_at = nowIso }
      const { error } = await admin.from('sef_inbox').update(patch).eq('id', row.id).is('pdf_path', null)
      if (error) throw new Error(`PDF je sačuvan, ali nije zabeležen uz fakturu: ${error.message}`)
      saved++
    } catch (e) {
      if (e instanceof SefStop) { stopped = e; attempted--; break }
      failures.push({ sef_invoice_id: row.sef_invoice_id, error: errText(e) })
    }
  }

  const remaining = work.length - attempted
  let message = `PDF sačuvan: ${saved}; nije uspelo: ${failures.length}; `
    + `preskočeno jer su na SEF-u još nove ili im status nije poznat: ${skippedNew}.`
  if (attachmentProblems > 0) message += ` Priloga dobavljača koji nisu sačuvani: ${attachmentProblems} (PDF računa jeste).`
  if (stopped) message += ` ${stopped.message}`
  if (remaining > 0) message += ` Ostalo je još ${remaining}; sledeći prolaz nastavlja.`

  const result = {
    saved, skipped_new: skippedNew, failed: failures.length, remaining, done: remaining === 0,
    failures, attachment_problems: attachmentProblems, message,
  }
  if (stopped && saved === 0 && failures.length === 0) return answer(stopped.httpStatus, { error: stopped.message, ...result })
  return answer(200, result)
}

/**
 * One issued invoice linked to an opening-balance invoice: its PDF (the pdf
 * endpoint, else SEF's rendering inside the document) at the issued-invoice
 * inbox's path, recorded on its inbox row. Throws with a Serbian sentence.
 */
async function openingSalesPdf(admin: any, deps: Deps, sef: Sef, companyId: string, row: any): Promise<void> {
  const got = await fetchSalesPdf(sef, row.sef_invoice_id)
  const path = salesPdfPath(companyId, row.sef_invoice_id)
  const stored = await uploadBytes(admin, deps, path, got.bytes)
  const nowIso = new Date(deps.now()).toISOString()
  const patch: Record<string, unknown> = {
    pdf_path: path, pdf_sha256: stored.sha256, pdf_bytes: stored.bytes, pdf_kind: 'sef_rendering', pdf_saved_at: nowIso,
    pdf_note: NOTE_OPENING_RENDERING,
  }
  if (!row.ubl_xml && got.xml) { patch.ubl_xml = slimXml(got.xml); patch.ubl_fetched_at = nowIso }
  const { error } = await admin.from('sef_inbox').update(patch).eq('id', row.id).is('pdf_path', null)
  if (error) throw new Error(`PDF je sačuvan, ali nije zabeležen uz fakturu: ${error.message}`)
}
