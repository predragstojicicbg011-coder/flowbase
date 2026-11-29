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
//       `direction: 'sales'` is refused here; the sales pass is the next step.
//   { action: 'pdf', archiveId, confirmSeen? }
//       The PDF of one archive invoice, on a person's click. Stored once in
//       `sef-pdf`; a second click is served from storage.
//   { action: 'opening-pdfs' }
//       PDFs for received invoices already linked to an opening-balance
//       invoice (imported `sef_inbox` rows with no PDF), a few per call.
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
export const SALES_NOT_YET = 'Arhiva izlaznih faktura još nije uključena u ovu verziju funkcije. Ništa nije urađeno.'
export const SALES_PDF_NOT_YET = 'PDF izlazne fakture iz arhive još nije uključen u ovu verziju funkcije. Ništa nije preuzeto.'
export const ARCHIVE_BUSY =
  'Arhiva se upravo povlači (u drugom prozoru ili od prethodnog klika). Sačekajte nekoliko minuta pa pokušajte ponovo. Ništa nije urađeno.'
export const NO_CREDENTIALS = 'Nema aktivnog SEF ključa (integration_credentials, provider sef). Ništa nije urađeno.'
export const NO_COMPANY =
  'SEF ključ nema company_id u koloni extra, pa se ne zna pod kojom firmom se fakture čuvaju. Ništa nije urađeno.'
export const SEF_KEY_REJECTED =
  'SEF je odbio ključ. Proverite ga u Podešavanjima → API Management i ažurirajte integration_credentials.'
export const SEF_FORBIDDEN = 'SEF je odbio zahtev — ključ možda nema dozvolu za ulazne fakture.'
export const SEF_RATE_LIMITED = 'SEF je ograničio broj zahteva (429). Sačekajte minut pa pokušajte ponovo.'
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

/** One SEF GET at a time with a gap between them. 401, 403 and 429 stop the request (`SefStop`). */
function sefCaller(deps: Deps, cred: Credentials) {
  let lastStartedAt: number | null = null
  return async (path: string): Promise<SefResponse> => {
    if (lastStartedAt !== null) {
      const wait = lastStartedAt + MIN_GAP_MS - deps.now()
      if (wait > 0) await deps.sleep(wait)
    }
    lastStartedAt = deps.now()
    let res: SefResponse
    try {
      res = await deps.fetch(`${cred.base}${path}`, { method: 'GET', headers: { ApiKey: cred.apiKey } })
    } catch (e) {
      throw new Error(`SEF nije dostupan: ${errText(e)}`)
    }
    if (res.status === 401) throw new SefStop(SEF_KEY_REJECTED, 401)
    if (res.status === 403) throw new SefStop(SEF_FORBIDDEN, 403)
    if (res.status === 429) throw new SefStop(SEF_RATE_LIMITED, 429)
    return res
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

interface SavedPdf { pdf_path: string; pdf_sha256: string; pdf_bytes: number; pdf_kind: PdfKind; pdf_saved_at: string }

async function uploadPdf(admin: any, deps: Deps, path: string, base64: string): Promise<{ sha256: string; bytes: number }> {
  const bytes = toBytes(base64)
  const { error } = await admin.storage.from('sef-pdf')
    .upload(path, bytes, { contentType: 'application/pdf', upsert: true })
  if (error) throw new Error(`PDF nije sačuvan: ${error.message}`)
  return { sha256: await deps.sha256Hex(bytes), bytes: bytes.length }
}

// ─── action: pull ──────────────────────────────────────────────────────────

const RUN_COLUMNS = 'period_from, period_to, month_done, finished_at, running_until, inserted, refreshed, skipped_in_inbox'

async function pull(body: Payload, asCaller: any, deps: Deps, url: string, serviceKey: string): Promise<Answer> {
  const direction = typeof body.direction === 'string' ? body.direction : ''
  if (direction !== 'purchase' && direction !== 'sales') {
    return refuse(400, 'Smer mora biti „purchase“ ili „sales“. Ništa nije urađeno.')
  }
  if (direction === 'sales') return refuse(400, SALES_NOT_YET)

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
      message: `Ulazne fakture ${periodLabel(period)} su povučene.`, period,
      totals: { inserted: run.inserted ?? 0, refreshed: run.refreshed ?? 0, skipped_in_inbox: run.skipped_in_inbox ?? 0 },
    })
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

  if (row.direction !== 'purchase') return refuse(400, SALES_PDF_NOT_YET)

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

  // An automatic step: New, ReNotified and unknown are never fetched.
  const quiet = candidates.filter(r => fetchIsQuiet(r.sef_status))
  const skippedNew = candidates.length - quiet.length

  const sef = sefCaller(deps, cred)
  let saved = 0
  let attempted = 0
  let attachmentProblems = 0
  const failures: { sef_invoice_id: number | string; error: string }[] = []
  let stopped: SefStop | null = null

  for (const row of quiet) {
    if (attempted >= MAX_OPENING_PDFS_PER_CALL) break
    if (deps.now() - startedAt + SEF_TIMEOUT_MS + OPENING_PDFS_UPLOAD_MARGIN_MS > OPENING_PDFS_DEADLINE_MS) break
    attempted++
    try {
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

  const remaining = quiet.length - attempted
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
