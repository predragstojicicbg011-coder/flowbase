import fs from 'fs'
import path from 'path'
import ts from 'typescript'
import {
  handleSefArchive, archivePeriod, nextMonth, turnoverDate, issueDate, purchaseArchiveRow, periodLabel,
  belgradeDate, fetchIsQuiet, FN_VERSION, LEASE_MS, MAX_OPENING_PDFS_PER_CALL,
  NOT_SIGNED_IN, ONLY_ADMINISTRATOR, ONLY_MEMBERS, BOOKS_START_MISSING, PERIOD_EMPTY,
  ARCHIVE_BUSY, NO_CREDENTIALS, NO_COMPANY, SEF_KEY_REJECTED, CONFIRM_SEEN,
  CONFIRM_UNKNOWN_STATUS, NOT_IN_ARCHIVE, OTHER_COMPANY, NO_PDF_IN_DOCUMENT, NOTE_ARCHIVE_RENDERING,
  NOTE_ARCHIVE_ATTACHMENT, NOTE_OPENING_RENDERING, ONLY_BOOKKEEPERS_OPEN_NEW, SEF_TIMEOUT_MS,
  OPENING_PDFS_DEADLINE_MS, OPENING_PDFS_UPLOAD_MARGIN_MS,
  SEF_RATE_LIMITED, SEF_SALES_FORBIDDEN, MIN_GAP_MS, MAX_NEW_SALES_PER_CALL, SALES_DEADLINE_MS,
  SALES_WRITE_MARGIN_MS, MAX_RATE_RETRIES, SALES_PULLED_STATUSES, SALES_VOIDED_STATUSES, SALES_ARCHIVE_STATUSES,
  salesIdsPath, readSalesIds, readSalesStatus, salesHeaderFromUbl, salesArchiveRow, salesPdfPath,
  chooseSalesPdf, slimXml,
} from '../../supabase/functions/sef-archive/archive'
import * as salesOriginal from '../../supabase/functions/sef-pull-sales/salesInvoice'

/**
 * The `sef-archive` edge function, run against a fake Supabase and a fake SEF.
 *
 * `archive.ts` imports nothing, so it is imported here as it is (the
 * manage-user pattern); `index.ts` only hands it the request, the
 * environment, supabase-js, `fetch`, a clock and SHA-256.
 *
 * WHAT THE FAKE MODELS:
 *   * `createClient` is RECORDED with its key, so "refused before any service
 *     client exists" is a statement about the factory, not a status code.
 *   * `rpc()` answers role questions from the TOKEN the client carries; the
 *     service-role RPCs (`sef_archive_upsert`, `sef_archive_link`) refuse any
 *     other key, as their grants do.
 *   * `sef_archive` read through a caller's client shows only the companies
 *     that caller may see (RLS); every write is refused on anything but the
 *     service key.
 *   * `sef_archive_runs` honours the filters the function sends, including
 *     the lease (`or(running_until.is.null,running_until.lt."…")`) and the
 *     fence (`eq('running_until', lease)`), so a lost lease writes nothing.
 *   * SEF answers by URL; every SEF call is recorded in order with the other
 *     events, so "overview, then upsert, then link" is checked as a sequence.
 */

const ARCHIVE_PATH = path.join(__dirname, '../../supabase/functions/sef-archive/archive.ts')
const SOURCE = fs.readFileSync(ARCHIVE_PATH, 'utf8')
const INDEX_SOURCE = fs.readFileSync(path.join(__dirname, '../../supabase/functions/sef-archive/index.ts'), 'utf8')

const URL_ = 'http://db'
const ANON_KEY = 'anon-key'
const SERVICE_KEY = 'service-key'
const SEF_BASE = 'https://sef.primer.rs/api'
const COMPANY = '11111111-1111-4111-8111-111111111111'
const OTHER_CO = '22222222-2222-4222-8222-222222222222'
const T0 = Date.UTC(2026, 10, 29, 9, 0, 0) // 29.11.2026 09:00 UTC

type Handler = typeof handleSefArchive

interface Caller { id: string; role: string; member: boolean; books: boolean; companies: string[] | 'all' }

const CALLERS: Record<string, Caller> = {
  'admin-token': { id: 'u-admin', role: 'administrator', member: true, books: true, companies: 'all' },
  'owner-token': { id: 'u-owner', role: 'owner', member: true, books: true, companies: 'all' },
  'assistant-token': { id: 'u-assistant', role: 'administrative_assistant', member: true, books: true, companies: [COMPANY] },
  'manager-token': { id: 'u-manager', role: 'manager', member: true, books: false, companies: [COMPANY] },
  'outsider-manager-token': { id: 'u-out', role: 'manager', member: true, books: false, companies: [OTHER_CO] },
  'stranger-token': { id: 'u-stranger', role: 'none', member: false, books: false, companies: [] },
}

const b64 = (s: string) => Buffer.from(s, 'latin1').toString('base64')
const PDF_MAIN = b64('%PDF-1.4 the invoice')
const PDF_ATTACH = b64('%PDF-1.4 a delivery note')

function sefDocument(id: number | string, opts: { rendering?: boolean; attachment?: boolean; actualDelivery?: string } = {}) {
  const rendering = opts.rendering === false ? '' : PDF_MAIN
  const attach = opts.attachment
    ? `<cac:AdditionalDocumentReference><cbc:ID>OTP-1</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="otpremnica.pdf">${PDF_ATTACH}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`
    : ''
  const delivery = opts.actualDelivery ? `<cac:Delivery><cbc:ActualDeliveryDate>${opts.actualDelivery}</cbc:ActualDeliveryDate></cac:Delivery>` : ''
  return `<env:DocumentEnvelope><env:DocumentHeader><env:PurchaseInvoiceId>${id}</env:PurchaseInvoiceId>`
    + `<env:DocumentPdf mimeType="application/pdf">${rendering}</env:DocumentPdf></env:DocumentHeader>`
    + `<env:DocumentBody><Invoice><cbc:IssueDate>2026-03-02</cbc:IssueDate>${attach}${delivery}</Invoice></env:DocumentBody></env:DocumentEnvelope>`
}

const overviewRow = (id: number, over: Record<string, unknown> = {}) => ({
  InvoiceId: id, DocumentNumber: `UL-${id}`, DocumentType: 'Invoice', SupplierName: 'Dobavljač Primer',
  SupplierVatRegistrationNumber: '100000001', SupplierRegistrationNumber: '20000001', Amount: 1200.5,
  Currency: 'RSD', DeliveryDate: '2026-01-14', SentDate: '2026-01-15T10:00:00Z', DueDate: '2026-02-14',
  Status: 'Seen', ...over,
})

interface SefAnswer { status?: number; body?: unknown; text?: string; bytes?: Uint8Array; throws?: string }

interface Stubs {
  token?: string | null
  rawAuthorization?: string
  method?: string
  missingEnv?: string[]
  booksStart?: string | null
  booksStartError?: string
  roleError?: string
  credentials?: any[]
  runs?: any[]
  archive?: any[]
  inbox?: any[]
  invoices?: any[]
  sef?: (url: string) => SefAnswer
  upsertError?: string
  upsertAnswer?: any
  linkError?: string
  linkAnswer?: any
  /** Runs inside the link RPC, to change the world mid-pass (e.g. another pass stealing the lease). */
  duringLink?: (world: World) => void
  uploadError?: (path: string) => string | undefined
  unreadableBody?: boolean
  clockStepMs?: number
  /** An error for an update of `sef_archive_runs` with this patch, or undefined to let it land. */
  runsUpdateError?: (patch: any) => string | undefined
  booksError?: string
}

interface World {
  runs: any[]
  archive: any[]
  inbox: any[]
  invoices: any[]
  attachments: any[]
  uploads: { path: string; bytes: number; options: any }[]
}

interface Run {
  status: number
  body: any
  clients: { key: string; token: string | null }[]
  serviceClients: number
  rpcCalls: { name: string; key: string; token: string | null; args: any; serviceClientsBefore: number }[]
  /** `method` only when it is not GET, so the purchase calls read as they always have. */
  sefCalls: { url: string; headers: Record<string, string>; method?: string; at?: number }[]
  order: string[]
  world: World
  sleeps: number[]
}

const DEFAULT_CREDENTIALS = [{ provider: 'sef', is_active: true, api_key: 'sef-key', extra: { company_id: COMPANY, base_url: SEF_BASE } }]

function callFunction(body: unknown, stubs: Stubs = {}, handler: Handler = handleSefArchive): Promise<Run> {
  const token = stubs.token === undefined ? 'admin-token' : stubs.token
  const world: World = {
    runs: (stubs.runs ?? []).map(r => ({ ...r })),
    archive: (stubs.archive ?? []).map(r => ({ ...r })),
    inbox: (stubs.inbox ?? []).map(r => ({ ...r })),
    invoices: (stubs.invoices ?? []).map(r => ({ ...r })),
    attachments: [],
    uploads: [],
  }
  const credentials = stubs.credentials ?? DEFAULT_CREDENTIALS
  const run: Run = {
    status: 0, body: null, clients: [], serviceClients: 0, rpcCalls: [], sefCalls: [], order: [], world, sleeps: [],
  }
  let clock = T0
  const step = stubs.clockStepMs ?? 10

  const makeClient = (_url: string, key: string, options: any) => {
    const header: string | undefined = options?.global?.headers?.Authorization
    const clientToken = typeof header === 'string' ? header.replace(/^Bearer\s+/i, '') : null
    const isService = key === SERVICE_KEY
    run.clients.push({ key, token: clientToken })
    if (isService) run.serviceClients++
    const caller = clientToken ? CALLERS[clientToken] : undefined

    const tableRows = (table: string): any[] => {
      if (table === 'sef_archive_runs') return world.runs
      if (table === 'sef_archive') return world.archive
      if (table === 'sef_inbox') return world.inbox
      if (table === 'invoices') return world.invoices
      if (table === 'integration_credentials') return credentials
      if (table === 'sef_inbox_attachments') return world.attachments
      return []
    }
    const visible = (table: string, row: any) => {
      if (isService) return true
      if (!caller || !caller.member) return false
      if (table === 'sef_archive') return caller.companies === 'all' || caller.companies.includes(row.company_id)
      return table !== 'integration_credentials'
    }

    const from = (table: string) => {
      const st: { op: string; payload: any; options: any; filters: ((r: any) => boolean)[]; columns: string | null; limit: number | null; returning: boolean } =
        { op: 'select', payload: null, options: null, filters: [], columns: null, limit: null, returning: false }
      const project = (row: any) => {
        if (!st.columns || st.columns.trim() === '*') return { ...row }
        const out: any = {}
        for (const col of st.columns.split(',').map(c => c.trim()).filter(Boolean)) out[col] = row[col] ?? null
        return out
      }
      const matching = () => tableRows(table).filter(r => visible(table, r) && st.filters.every(f => f(r)))
      const resolve = async (): Promise<any> => {
        if (st.op === 'select') {
          const rows = matching().map(project)
          return { data: st.limit === null ? rows : rows.slice(0, st.limit), error: null }
        }
        if (!isService) return { data: null, error: { message: `permission denied for table ${table}` } }
        if (st.op === 'update') {
          const failure = table === 'sef_archive_runs' ? stubs.runsUpdateError?.(st.payload) : undefined
          if (failure) { run.order.push(`${table}.update:failed`); return { data: null, error: { message: failure } } }
          const hit = matching()
          for (const r of hit) Object.assign(r, st.payload)
          run.order.push(`${table}.update`)
          return { data: st.returning ? hit.map(project) : null, error: null }
        }
        if (st.op === 'upsert') {
          const rows = Array.isArray(st.payload) ? st.payload : [st.payload]
          const out: any[] = []
          for (const row of rows) {
            if (table === 'sef_archive_runs') {
              const clash = world.runs.find(r => r.company_id === row.company_id && r.direction === row.direction)
              if (clash) { if (!st.options?.ignoreDuplicates) Object.assign(clash, row); continue }
              world.runs.push({ ...row }); out.push(row)
            } else if (table === 'sef_inbox_attachments') {
              const clash = world.attachments.find(r => r.path === row.path)
              if (clash) Object.assign(clash, row); else world.attachments.push({ ...row })
              out.push(row)
            }
          }
          run.order.push(`${table}.upsert`)
          return { data: st.returning ? out.map(project) : null, error: null }
        }
        return { data: null, error: null }
      }
      const q: any = {
        select: (cols?: string) => { st.columns = cols ?? '*'; if (st.op !== 'select') st.returning = true; return q },
        eq: (col: string, val: any) => { st.filters.push(r => String(r[col]) === String(val)); return q },
        is: (col: string, val: any) => { st.filters.push(r => (r[col] ?? null) === val); return q },
        in: (col: string, vals: any[]) => { st.filters.push(r => vals.map(String).includes(String(r[col]))); return q },
        or: (expr: string) => {
          const m = /^running_until\.is\.null,running_until\.lt\."([^"]+)"$/.exec(expr)
          if (!m) throw new Error(`the fake does not know the filter ${expr}`)
          const cut = Date.parse(m[1])
          st.filters.push(r => r.running_until == null || Date.parse(r.running_until) < cut)
          return q
        },
        limit: (n: number) => { st.limit = n; return q },
        update: (patch: any) => { st.op = 'update'; st.payload = patch; return q },
        upsert: (row: any, options: any) => { st.op = 'upsert'; st.payload = row; st.options = options; return q },
        maybeSingle: async () => {
          const r = await resolve()
          return { data: r.error ? null : ((r.data || [])[0] ?? null), error: r.error }
        },
        then: (f: any, r: any) => resolve().then(f, r),
      }
      return q
    }

    return {
      from,
      storage: {
        from: (bucket: string) => ({
          upload: async (p: string, bytes: Uint8Array, opts: any) => {
            if (!isService) return { data: null, error: { message: 'new row violates row-level security policy' } }
            const e = stubs.uploadError?.(p)
            if (e) return { data: null, error: { message: e } }
            world.uploads.push({ path: `${bucket}/${p}`, bytes: bytes.length, options: opts })
            run.order.push(`upload:${p}`)
            return { data: { path: p }, error: null }
          },
        }),
      },
      auth: {
        getUser: async (jwt: string) => {
          const c = CALLERS[jwt]
          if (!c) return { data: { user: null }, error: { message: 'invalid JWT' } }
          return { data: { user: { id: c.id } }, error: null }
        },
      },
      rpc: async (name: string, args?: any) => {
        run.rpcCalls.push({ name, key, token: clientToken, args, serviceClientsBefore: run.serviceClients })
        run.order.push(`rpc:${name}`)
        if (name === 'caller_is_administrator') {
          if (stubs.roleError) return { data: null, error: { message: stubs.roleError } }
          return { data: !!caller && caller.role === 'administrator', error: null }
        }
        if (name === 'is_member') {
          if (stubs.roleError) return { data: null, error: { message: stubs.roleError } }
          return { data: !!caller && caller.member, error: null }
        }
        if (name === 'can_write_books') {
          if (stubs.booksError) return { data: null, error: { message: stubs.booksError } }
          return { data: !!caller && caller.member && caller.books, error: null }
        }
        if (name === 'books_start') {
          if (stubs.booksStartError) return { data: null, error: { message: stubs.booksStartError } }
          const answers = isService || (!!caller && caller.member)
          return { data: answers ? (stubs.booksStart === undefined ? '2026-11-01' : stubs.booksStart) : null, error: null }
        }
        if (name === 'sef_archive_upsert') {
          if (!isService) return { data: null, error: { message: 'permission denied for function sef_archive_upsert' } }
          if (stubs.upsertError) return { data: null, error: { message: stubs.upsertError } }
          // As the SQL does: an id the inbox has is skipped; a known one is
          // refreshed with every key that is not null, and a checked date; a
          // new one is inserted; a document stamps ubl_fetched_at.
          const counts = { inserted: 0, refreshed: 0, skipped_in_inbox: 0, unreadable: 0, removed_now_in_inbox: 0 }
          const nowIso = new Date(clock).toISOString()
          for (const row of (args.p_rows || []) as any[]) {
            const id = Number(row.sef_invoice_id)
            if (!Number.isSafeInteger(id)) { counts.unreadable++; continue }
            const same = (r: any) => r.company_id === args.p_company && r.direction === args.p_direction && Number(r.sef_invoice_id) === id
            if (world.inbox.some(same)) { counts.skipped_in_inbox++; continue }
            const known = world.archive.find(same)
            const given = Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null && v !== undefined))
            const stamp = { status_checked_at: nowIso, ...(row.ubl_xml ? { ubl_fetched_at: nowIso } : {}) }
            if (known) { Object.assign(known, given, stamp); counts.refreshed++ }
            else { world.archive.push({ company_id: args.p_company, direction: args.p_direction, ...row, ...stamp }); counts.inserted++ }
          }
          return { data: stubs.upsertAnswer ?? counts, error: null }
        }
        if (name === 'sef_archive_link') {
          if (!isService) return { data: null, error: { message: 'permission denied for function sef_archive_link' } }
          stubs.duringLink?.(world)
          if (stubs.linkError) return { data: null, error: { message: stubs.linkError } }
          return { data: stubs.linkAnswer ?? { linked: 0, proposed: 0, unmatched: 0, already_in_inbox: 0 }, error: null }
        }
        return { data: null, error: { message: `function public.${name} does not exist` } }
      },
    }
  }

  const env: Record<string, string> = { SUPABASE_URL: URL_, SUPABASE_ANON_KEY: ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY }
  for (const name of stubs.missingEnv ?? []) delete env[name]

  const sefFetch = async (url: string, init: { method: string; headers: Record<string, string> }) => {
    run.sefCalls.push({
      url, headers: init.headers,
      ...(init.method !== 'GET' ? { method: init.method } : {}),
      ...(stubs.clockStepMs ? { at: clock - T0 } : {}),
    })
    run.order.push(`sef:${url.replace(SEF_BASE, '')}`)
    const a = stubs.sef ? stubs.sef(url) : defaultSef(url)
    if (a.throws) throw new Error(a.throws)
    const status = a.status ?? 200
    return {
      status, ok: status >= 200 && status < 300,
      text: async () => (a.text !== undefined ? a.text : JSON.stringify(a.body ?? null)),
      json: async () => (a.text !== undefined ? JSON.parse(a.text) : a.body),
      arrayBuffer: async () => {
        const b = a.bytes ?? new Uint8Array(Buffer.from(a.text !== undefined ? a.text : JSON.stringify(a.body ?? null), 'latin1'))
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
      },
    }
  }

  const authorization = stubs.rawAuthorization !== undefined ? stubs.rawAuthorization
    : token !== null ? `Bearer ${token}` : null

  return handler({
    method: stubs.method ?? 'POST',
    authorization,
    json: async () => {
      if (stubs.unreadableBody) throw new SyntaxError('Unexpected end of JSON input')
      return body
    },
  }, {
    env: (k: string) => env[k],
    createClient: makeClient,
    fetch: sefFetch,
    now: () => { clock += step; return clock },
    sleep: async (ms: number) => { run.sleeps.push(ms); clock += ms },
    sha256Hex: async (bytes: Uint8Array) => `sha-${bytes.length}`,
  }).then(res => {
    run.status = res.status
    run.body = res.body
    return run
  })
}

function defaultSef(url: string): SefAnswer {
  if (url.includes('/purchase-invoice/overview')) return { body: [overviewRow(501), overviewRow(502)] }
  const doc = /invoiceId=(\d+)/.exec(url)
  if (url.includes('/purchase-invoice/xml') && doc) return { text: sefDocument(doc[1]) }
  return { status: 404, text: 'nema' }
}

const pull = (direction = 'purchase') => ({ action: 'pull', direction })

const archiveRow = (over: Record<string, unknown> = {}) => ({
  id: 'aaaaaaaa-0000-4000-8000-000000000001', company_id: COMPANY, direction: 'purchase', sef_invoice_id: 7001,
  sef_status: 'Seen', pdf_path: null, pdf_kind: null, ubl_xml: null, ...over,
})

const seenNoDocCalls = (r: Run) => r.sefCalls.filter(c => c.url.includes('/purchase-invoice/xml')).length

// ─── Issued invoices: a made-up SEF ─────────────────────────────────────────

const ISSUED_PDF = new Uint8Array(Buffer.from('%PDF-1.4 issued', 'latin1'))

interface SalesDocOptions { vat?: string; amount?: string; issue?: string; delivery?: string; credit?: boolean; rendering?: boolean; named?: number }

/** An issued invoice's document as SEF's xml endpoint sends it: envelope, rendering, UBL. Invented. */
function salesDocument(id: number, o: SalesDocOptions = {}) {
  const tag = o.credit ? 'CreditNote' : 'Invoice'
  const vat = o.vat ?? '100000002'
  return `<?xml version="1.0" encoding="utf-8"?><env:DocumentEnvelope><env:DocumentHeader>`
    + `<env:SalesInvoiceId>${o.named ?? id}</env:SalesInvoiceId>`
    + `<env:DocumentPdf mimeCode="application/pdf">${o.rendering === false ? '' : PDF_MAIN}</env:DocumentPdf></env:DocumentHeader>`
    + `<env:DocumentBody><${tag}><cbc:ID>IZ-${id}/2026</cbc:ID><cbc:IssueDate>${o.issue ?? '2026-01-20'}</cbc:IssueDate>`
    + `<cbc:DueDate>2026-02-19</cbc:DueDate><cbc:${tag}TypeCode>${o.credit ? '381' : '380'}</cbc:${tag}TypeCode>`
    + `<cbc:DocumentCurrencyCode>RSD</cbc:DocumentCurrencyCode>`
    + `<cac:AccountingSupplierParty><cac:Party><cbc:EndpointID>100000009</cbc:EndpointID></cac:Party></cac:AccountingSupplierParty>`
    + `<cac:AccountingCustomerParty><cac:Party><cbc:EndpointID>${vat}</cbc:EndpointID>`
    + `<cac:PartyName><cbc:Name>Kupac Primer</cbc:Name></cac:PartyName>`
    + `<cac:PartyTaxScheme><cbc:CompanyID>RS${vat}</cbc:CompanyID></cac:PartyTaxScheme>`
    + `<cac:PartyLegalEntity><cbc:RegistrationName>Kupac Primer d.o.o.</cbc:RegistrationName><cbc:CompanyID>30000001</cbc:CompanyID></cac:PartyLegalEntity>`
    + `</cac:Party></cac:AccountingCustomerParty>`
    + (o.delivery ? `<cac:Delivery><cbc:ActualDeliveryDate>${o.delivery}</cbc:ActualDeliveryDate></cac:Delivery>` : '')
    + `<cac:TaxTotal><cbc:TaxAmount>200.00</cbc:TaxAmount></cac:TaxTotal>`
    + `<cac:LegalMonetaryTotal><cbc:TaxExclusiveAmount>1000.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount>${o.amount ?? '1200.00'}</cbc:TaxInclusiveAmount></cac:LegalMonetaryTotal>`
    + `</${tag}></env:DocumentBody></env:DocumentEnvelope>`
}

interface SalesWorld {
  /** The ids SEF lists per status for any month asked. */
  lists: Record<string, number[]>
  /** The status the per-invoice call answers; default: the status it is listed under. */
  status?: Record<number, string>
  docs?: Record<number, SalesDocOptions>
  /** An answer that overrides the made-up SEF for a URL, or undefined. */
  special?: (url: string) => SefAnswer | undefined
}

function salesSef(w: SalesWorld) {
  return (url: string): SefAnswer => {
    const special = w.special?.(url)
    if (special) return special
    const list = /\/sales-invoice\/ids\?status=(\w+)&/.exec(url)
    if (list) return { body: { SalesInvoiceIds: w.lists[list[1]] ?? [] } }
    const id = Number(/invoiceId=(\d+)/.exec(url)?.[1])
    const listedAs = Object.entries(w.lists).find(([, ids]) => ids.includes(id))?.[0] ?? null
    if (/\/sales-invoice\?invoiceId=/.test(url)) return { body: { InvoiceId: id, Status: w.status?.[id] ?? listedAs } }
    if (url.includes('/sales-invoice/xml')) return { text: salesDocument(id, w.docs?.[id]) }
    if (url.includes('/sales-invoice/pdf')) return { bytes: ISSUED_PDF }
    return { status: 404, text: 'nema' }
  }
}

const salesRun = (over: Record<string, unknown> = {}) => ({
  company_id: COMPANY, direction: 'sales', period_from: '2026-01-01', period_to: '2026-10-31', month_done: null,
  finished_at: null, running_until: null, inserted: 0, refreshed: 0, skipped_in_inbox: 0, pending_ids: [], ...over,
})

const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i)
const listCalls = (r: Run) => r.sefCalls.filter(c => c.url.includes('/sales-invoice/ids'))
const statusCalls = (r: Run) => r.sefCalls.filter(c => /\/sales-invoice\?invoiceId=/.test(c.url))
const docCalls = (r: Run) => r.sefCalls.filter(c => c.url.includes('/sales-invoice/xml'))
const idOf = (url: string) => Number(/invoiceId=(\d+)/.exec(url)![1])
const salesArchive = (r: Run) => r.world.archive.filter(a => a.direction === 'sales')

// ─── Pure helpers ───────────────────────────────────────────────────────────

describe('the archive period and the months', () => {
  it('books start 01.11.2026 gives 01.01.2026 to 31.10.2026', () => {
    expect(archivePeriod('2026-11-01')).toEqual({ from: '2026-01-01', to: '2026-10-31' })
    expect(periodLabel(archivePeriod('2026-11-01'))).toBe('od 01.01. do 31.10.2026')
  })

  it('a books start mid-month and in a leap year end the day before', () => {
    expect(archivePeriod('2026-11-15')).toEqual({ from: '2026-01-01', to: '2026-11-14' })
    expect(archivePeriod('2028-03-01')).toEqual({ from: '2028-01-01', to: '2028-02-29' })
  })

  it('a books start on 1 January leaves nothing to read', () => {
    const p = archivePeriod('2027-01-01')
    expect(p.from > p.to).toBe(true)
    expect(nextMonth(null, p)).toBeNull()
  })

  it('refuses a books start that is not a date', () => {
    expect(() => archivePeriod('2026-02-30')).toThrow()
    expect(() => archivePeriod('nije datum')).toThrow()
  })

  it('walks the months from January to the day before books start, then stops', () => {
    const p = archivePeriod('2026-11-01')
    expect(nextMonth(null, p)).toEqual({ from: '2026-01-01', to: '2026-01-31' })
    expect(nextMonth('2026-01-01', p)).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(nextMonth('2026-09-01', p)).toEqual({ from: '2026-10-01', to: '2026-10-31' })
    expect(nextMonth('2026-10-01', p)).toBeNull()
    const mid = archivePeriod('2026-11-15')
    expect(nextMonth('2026-10-01', mid)).toEqual({ from: '2026-11-01', to: '2026-11-14' })
    expect(nextMonth('2026-11-01', mid)).toBeNull()
  })
})

describe('the dates of a received invoice', () => {
  it('turnover: the UBL ActualDeliveryDate of the invoice, never a line one', () => {
    const xml = '<Invoice><cac:Delivery><cbc:ActualDeliveryDate>2026-09-30</cbc:ActualDeliveryDate></cac:Delivery></Invoice>'
    expect(turnoverDate({ ubl_xml: xml, delivery_date: '2026-10-10', sent_date: '2026-10-11T08:00:00Z' })).toBe('2026-09-30')
    const lineOnly = '<Invoice><cac:InvoiceLine><cac:Delivery><cbc:ActualDeliveryDate>2026-09-01</cbc:ActualDeliveryDate></cac:Delivery></cac:InvoiceLine></Invoice>'
    expect(turnoverDate({ ubl_xml: lineOnly, delivery_date: '2026-10-10' })).toBe('2026-10-10')
    expect(turnoverDate({ ubl_xml: '<Invoice><cbc:ActualDeliveryDate>2026-02-30</cbc:ActualDeliveryDate></Invoice>', delivery_date: '2026-10-10' })).toBe('2026-10-10')
  })

  it('turnover: else the delivery date, else the sent date in Belgrade', () => {
    expect(turnoverDate({ delivery_date: '2026-10-10', sent_date: '2026-10-11T08:00:00Z' })).toBe('2026-10-10')
    expect(turnoverDate({ sent_date: '2026-10-15T22:30:00Z' })).toBe('2026-10-16') // summer time, +2
    expect(turnoverDate({ sent_date: '2026-11-30T23:30:00Z' })).toBe('2026-12-01') // winter time, +1
    expect(turnoverDate({ sent_date: '2026-10-31T23:30:00' })).toBe('2026-11-01') // no offset: read as UTC
    expect(turnoverDate({})).toBeNull()
    expect(belgradeDate('2026-11-15T00:00:00+01:00')).toBe('2026-11-15')
    expect(belgradeDate('nije datum')).toBeNull()
  })

  it('issue date: the UBL IssueDate when known, else SEF sent value as SEF wrote it', () => {
    expect(issueDate({ ubl_xml: '<Invoice><cbc:IssueDate>2026-03-02</cbc:IssueDate></Invoice>', sent_date: '2026-03-05T10:00:00Z' })).toBe('2026-03-02')
    expect(issueDate({ sent_date: '2026-03-05T23:10:00Z' })).toBe('2026-03-05T23:10:00Z')
    expect(issueDate({})).toBeNull()
  })

  it('an overview row becomes an archive row in sef_archive_upsert shape, dates untouched', () => {
    const row = purchaseArchiveRow(overviewRow(501, { SentDate: '2026-01-31T23:30:00Z', DeliveryDate: null }))
    expect(row).toEqual({
      sef_invoice_id: 501, document_number: 'UL-501', document_type: 'Invoice', partner_name: 'Dobavljač Primer',
      partner_vat_number: '100000001', partner_registration_number: '20000001',
      issue_date: '2026-01-31T23:30:00Z', delivery_date: null, sent_date: '2026-01-31T23:30:00Z', due_date: '2026-02-14',
      amount: 1200.5, currency: 'RSD', sef_status: 'Seen',
      overview_json: overviewRow(501, { SentDate: '2026-01-31T23:30:00Z', DeliveryDate: null }),
    })
    expect(row).not.toHaveProperty('turnover_date')
    // Keys in any case, as SEF's overview may send them.
    expect(purchaseArchiveRow({ invoiceid: 9, suppliervatregistrationnumber: '1', status: 'New' }))
      .toMatchObject({ sef_invoice_id: 9, partner_vat_number: '1', sef_status: 'New' })
  })

  it('only statuses a fetch leaves alone are quiet', () => {
    for (const s of ['Seen', 'Approved', 'Rejected', 'Cancelled', 'Storno', ' seen ']) expect(fetchIsQuiet(s)).toBe(true)
    for (const s of ['New', 'ReNotified', '', null, undefined, 'Unknown']) expect(fetchIsQuiet(s as any)).toBe(false)
  })
})

// ─── The gate ───────────────────────────────────────────────────────────────

describe('who may call it', () => {
  it('refuses a request with no token and builds no client of any kind', async () => {
    for (const stubs of [{ token: null }, { rawAuthorization: '' }, { rawAuthorization: 'Bearer ' }] as Stubs[]) {
      const r = await callFunction(pull(), stubs)
      expect(r.status).toBe(401)
      expect(r.body.error).toBe(NOT_SIGNED_IN)
      expect(r.clients).toEqual([])
    }
    const bad = await callFunction(pull(), { token: 'forged' })
    expect(bad.status).toBe(401)
    expect(bad.serviceClients).toBe(0)
  })

  it('refuses a non-administrator pull before any service client exists', async () => {
    for (const token of ['manager-token', 'owner-token', 'stranger-token']) {
      const r = await callFunction(pull(), { token })
      expect(r.status).toBe(403)
      expect(r.body.error).toBe(ONLY_ADMINISTRATOR)
      expect(r.serviceClients).toBe(0)
      expect(r.sefCalls).toEqual([])
    }
  })

  it('asks caller_is_administrator() AS THE CALLER with the anon key, first', async () => {
    const r = await callFunction(pull())
    expect(r.rpcCalls[0]).toEqual({ name: 'caller_is_administrator', key: ANON_KEY, token: 'admin-token', args: undefined, serviceClientsBefore: 0 })
    expect(r.clients[0]).toEqual({ key: ANON_KEY, token: 'admin-token' })
  })

  it('refuses opening-pdfs to a non-administrator, and pdf to a non-member, before any service client', async () => {
    const o = await callFunction({ action: 'opening-pdfs' }, { token: 'manager-token' })
    expect(o.status).toBe(403)
    expect(o.body.error).toBe(ONLY_ADMINISTRATOR)
    expect(o.serviceClients).toBe(0)
    const p = await callFunction({ action: 'pdf', archiveId: archiveRow().id }, { token: 'stranger-token', archive: [archiveRow()] })
    expect(p.status).toBe(403)
    expect(p.body.error).toBe(ONLY_MEMBERS)
    expect(p.serviceClients).toBe(0)
    expect(p.rpcCalls.map(c => c.name)).toEqual(['is_member'])
  })

  it('a role check that fails, an unknown action, a missing environment and a preflight', async () => {
    const e = await callFunction(pull(), { roleError: 'boom' })
    expect(e.status).toBe(500)
    expect(e.serviceClients).toBe(0)
    const u = await callFunction({ action: 'brisanje' })
    expect(u.status).toBe(400)
    expect(u.body.error).toBe('Nepoznata radnja „brisanje“; funkcija zna „pull“, „pdf“ i „opening-pdfs“. Ništa nije urađeno.')
    expect(u.serviceClients).toBe(0)
    const m = await callFunction(pull(), { missingEnv: ['SUPABASE_SERVICE_ROLE_KEY'] })
    expect(m.status).toBe(500)
    expect(m.body.error).toBe('Funkciji na serveru nedostaje SUPABASE_SERVICE_ROLE_KEY. Ništa nije urađeno.')
    expect(m.clients).toEqual([])
    const o = await callFunction(pull(), { method: 'OPTIONS' })
    expect(o).toMatchObject({ status: 200, body: 'ok' })
    expect(o.clients).toEqual([])
    const g = await callFunction(pull(), { method: 'GET' })
    expect(g.status).toBe(405)
    const b = await callFunction(pull(), { unreadableBody: true })
    expect(b.status).toBe(400)
    expect(b.serviceClients).toBe(0)
  })

  it('every answer carries the version', async () => {
    const r = await callFunction(pull(), { token: 'manager-token' })
    expect(r.body.fnVersion).toBe(FN_VERSION)
  })
})

// ─── action: pull ───────────────────────────────────────────────────────────

describe('pull', () => {
  it('refuses with books start not set, before any service client, and asks SEF nothing', async () => {
    const r = await callFunction(pull(), { booksStart: null })
    expect(r.status).toBe(400)
    expect(r.body.error).toBe(BOOKS_START_MISSING)
    expect(r.body.error).toBe('Početak knjiga nije podešen. Upišite ga u Podešavanjima → SEF.')
    expect(r.serviceClients).toBe(0)
    expect(r.sefCalls).toEqual([])
    const books = r.rpcCalls.find(c => c.name === 'books_start')!
    expect(books.key).toBe(ANON_KEY)
  })

  it('books start on 1 January: done at once, nothing asked', async () => {
    const r = await callFunction(pull(), { booksStart: '2027-01-01' })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ done: true, month: null, message: PERIOD_EMPTY })
    expect(r.sefCalls).toEqual([])
  })

  it('refuses a direction that is neither, before any service client', async () => {
    const x = await callFunction(pull('ulazne'))
    expect(x.status).toBe(400)
    expect(x.body.error).toBe('Smer mora biti „purchase“ ili „sales“. Ništa nije urađeno.')
    expect(x.serviceClients).toBe(0)
  })

  it('a received-invoice 429 still stops at once (no wait, no retry): the purchase pass is as it was', async () => {
    const r = await callFunction(pull(), { sef: () => ({ status: 429, text: 'slow down' }) })
    expect(r.status).toBe(429)
    expect(r.body.error).toBe(`${SEF_RATE_LIMITED} Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.`)
    expect(r.sefCalls).toHaveLength(1)
    expect(r.sleeps).toEqual([])
  })

  it('a first pass reads January with the overview, then upserts, then links, then moves the cursor', async () => {
    const r = await callFunction(pull(), { linkAnswer: { linked: 1, proposed: 1, unmatched: 0, already_in_inbox: 0 } })
    expect(r.status).toBe(200)
    expect(r.sefCalls).toEqual([{ url: `${SEF_BASE}/purchase-invoice/overview?dateFrom=2026-01-01&dateTo=2026-01-31`, headers: { ApiKey: 'sef-key' } }])
    const steps = r.order.filter(s => s.startsWith('sef:') || s === 'rpc:sef_archive_upsert' || s === 'rpc:sef_archive_link' || s === 'sef_archive_runs.update' || s === 'sef_archive_runs.upsert')
    expect(steps).toEqual([
      'sef_archive_runs.upsert',
      'sef:/purchase-invoice/overview?dateFrom=2026-01-01&dateTo=2026-01-31',
      'rpc:sef_archive_upsert', 'rpc:sef_archive_link', 'sef_archive_runs.update',
    ])
    const up = r.rpcCalls.find(c => c.name === 'sef_archive_upsert')!
    expect(up.key).toBe(SERVICE_KEY)
    expect(up.args.p_company).toBe(COMPANY)
    expect(up.args.p_direction).toBe('purchase')
    expect(up.args.p_rows).toEqual([purchaseArchiveRow(overviewRow(501)), purchaseArchiveRow(overviewRow(502))])
    expect(up.args.p_rows[0].sent_date).toBe('2026-01-15T10:00:00Z') // SEF value, the SQL converts
    expect(r.rpcCalls.find(c => c.name === 'sef_archive_link')!.args).toEqual({ p_company: COMPANY })
    expect(r.body).toMatchObject({
      done: false, month: '2026-01', inserted: 2, refreshed: 0, skipped_in_inbox: 0, linked: 1, proposals: 1,
      totals: { inserted: 2, refreshed: 0, skipped_in_inbox: 0 }, cursor_kept: true, turnover_from_books_start: 0,
    })
    expect(r.body.message).toBe('Ulazne fakture za 01.2026: novih 2, osveženih 0, već u sandučetu 0. Povezano sa početnim stanjem: 1; predloga za potvrdu: 1. Sledeći prolaz čita 02.2026.')
    expect(r.world.runs).toHaveLength(1)
    expect(r.world.runs[0]).toMatchObject({
      company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31',
      month_done: '2026-01-01', running_until: null, finished_at: null, inserted: 2,
    })
  })

  it('resumes after the cursor and finishes on the last month', async () => {
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-09-01', finished_at: null, running_until: null, inserted: 40, refreshed: 0, skipped_in_inbox: 3 }]
    const r = await callFunction(pull(), { runs, upsertAnswer: { inserted: 1, refreshed: 1, skipped_in_inbox: 0 } })
    expect(r.sefCalls[0].url).toContain('dateFrom=2026-10-01&dateTo=2026-10-31')
    expect(r.body).toMatchObject({ done: true, month: '2026-10', inserted: 1, refreshed: 1, totals: { inserted: 41, refreshed: 1, skipped_in_inbox: 3 } })
    expect(r.body.message).toContain('Povučeno je sve od 01.01. do 31.10.2026.')
    expect(r.world.runs[0].month_done).toBe('2026-10-01')
    expect(r.world.runs[0].finished_at).not.toBeNull()
    expect(r.world.runs[0].running_until).toBeNull()
  })

  it('a click on a finished archive starts over from January and refreshes (no duplicate run row)', async () => {
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-10-01', finished_at: '2026-11-28T10:00:00Z', running_until: null, inserted: 80, refreshed: 0, skipped_in_inbox: 3 }]
    const r = await callFunction(pull(), { runs, upsertAnswer: { inserted: 0, refreshed: 2, skipped_in_inbox: 0 } })
    expect(r.sefCalls[0].url).toContain('dateFrom=2026-01-01&dateTo=2026-01-31')
    expect(r.body).toMatchObject({ done: false, month: '2026-01', refreshed: 2, totals: { inserted: 0, refreshed: 2, skipped_in_inbox: 0 } })
    expect(r.world.runs).toHaveLength(1)
    expect(r.world.runs[0]).toMatchObject({ month_done: '2026-01-01', finished_at: null, inserted: 0, refreshed: 2 })
  })

  it('a different window (books start moved) starts over', async () => {
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-09-30', month_done: '2026-05-01', finished_at: null, running_until: null, inserted: 9, refreshed: 0, skipped_in_inbox: 0 }]
    const r = await callFunction(pull(), { runs })
    expect(r.sefCalls[0].url).toContain('dateFrom=2026-01-01&dateTo=2026-01-31')
    expect(r.world.runs[0]).toMatchObject({ period_to: '2026-10-31', month_done: '2026-01-01', inserted: 2 })
  })

  it('a run somebody holds is not read twice: refused, SEF not asked, nothing changed', async () => {
    const held = new Date(T0 + 60_000).toISOString()
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-03-01', finished_at: null, running_until: held, inserted: 1, refreshed: 0, skipped_in_inbox: 0 }]
    const r = await callFunction(pull(), { runs })
    expect(r.status).toBe(409)
    expect(r.body.error).toBe(ARCHIVE_BUSY)
    expect(r.sefCalls).toEqual([])
    expect(r.world.runs[0]).toMatchObject({ month_done: '2026-03-01', running_until: held })
  })

  it('an expired lease is taken over', async () => {
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-03-01', finished_at: null, running_until: new Date(T0 - 1000).toISOString(), inserted: 1, refreshed: 0, skipped_in_inbox: 0 }]
    const r = await callFunction(pull(), { runs })
    expect(r.status).toBe(200)
    expect(r.body.month).toBe('2026-04')
  })

  it('claims with a lease and fences the cursor write on it', async () => {
    let leaseDuringLink: string | null = null
    const r = await callFunction(pull(), { duringLink: w => { leaseDuringLink = w.runs[0].running_until } })
    expect(leaseDuringLink).not.toBeNull()
    expect(Date.parse(leaseDuringLink!) - T0).toBeGreaterThanOrEqual(LEASE_MS)
    expect(r.world.runs[0].running_until).toBeNull()
  })

  it('a pass that lost its lease mid-way writes nothing to the cursor and does not say done', async () => {
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-09-01', finished_at: null, running_until: null, inserted: 0, refreshed: 0, skipped_in_inbox: 0 }]
    const stolen = new Date(T0 + 999_000).toISOString()
    const r = await callFunction(pull(), { runs, duringLink: w => { w.runs[0].running_until = stolen } })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ done: false, month: '2026-10', cursor_kept: false })
    expect(r.body.message).toContain('Mesto do kog se stiglo nije zapamćeno (povlačenje je u međuvremenu preuzeo drugi prolaz); sledeći klik ponovo čita ovaj mesec, bez dupliranja.')
    expect(r.world.runs[0]).toMatchObject({ month_done: '2026-09-01', running_until: stolen, finished_at: null })
  })

  it('a key SEF rejects: the month is not advanced, the lease is released, the error is kept', async () => {
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-02-01', finished_at: null, running_until: null, inserted: 0, refreshed: 0, skipped_in_inbox: 0 }]
    const r = await callFunction(pull(), { runs, sef: () => ({ status: 401, text: 'no' }) })
    expect(r.status).toBe(401)
    expect(r.body.error).toBe(`${SEF_KEY_REJECTED} Mesec 03.2026 nije upisan; sledeći klik ga čita ponovo.`)
    expect(r.rpcCalls.map(c => c.name)).not.toContain('sef_archive_upsert')
    expect(r.world.runs[0]).toMatchObject({ month_done: '2026-02-01', running_until: null, last_error: r.body.error })
  })

  it('SEF unreachable, a non-list, an upsert refusal: never advanced', async () => {
    const down = await callFunction(pull(), { sef: () => ({ throws: 'connection reset' }) })
    expect(down.status).toBe(502)
    expect(down.body.error).toBe('SEF nije dostupan: connection reset Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.')
    expect(down.world.runs[0].month_done).toBeNull()
    const junk = await callFunction(pull(), { sef: () => ({ body: { not: 'a list' } }) })
    expect(junk.status).toBe(502)
    expect(junk.body.error).toBe('SEF nije vratio spisak faktura. Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.')
    const up = await callFunction(pull(), { upsertError: 'boom' })
    expect(up.status).toBe(500)
    expect(up.body.error).toBe('Arhiva nije prihvatila fakture: boom. Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.')
    expect(up.world.runs[0]).toMatchObject({ month_done: null, running_until: null })
    expect(up.rpcCalls.map(c => c.name)).not.toContain('sef_archive_link')
  })

  it('a failed link keeps the month to be read again', async () => {
    const r = await callFunction(pull(), { linkError: 'deadlock' })
    expect(r.status).toBe(500)
    expect(r.body.error).toBe('Fakture su upisane u arhivu, ali povezivanje sa početnim stanjem nije uspelo: deadlock. Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.')
    expect(r.world.runs[0]).toMatchObject({ month_done: null, running_until: null })
  })

  it('no SEF key, or one without a company: refused, nothing claimed', async () => {
    const none = await callFunction(pull(), { credentials: [] })
    expect(none.status).toBe(400)
    expect(none.body.error).toBe(NO_CREDENTIALS)
    expect(none.world.runs).toEqual([])
    const noCo = await callFunction(pull(), { credentials: [{ provider: 'sef', is_active: true, api_key: 'k', extra: {} }] })
    expect(noCo.body.error).toBe(NO_COMPANY)
  })

  it('the default SEF base URL when the credential names none', async () => {
    const r = await callFunction(pull(), { credentials: [{ provider: 'sef', is_active: true, api_key: 'k', extra: { company_id: COMPANY } }] })
    expect(r.sefCalls[0].url.startsWith('https://efaktura.mfin.gov.rs/api/publicApi/purchase-invoice/overview?')).toBe(true)
  })

  it('M1: a cursor write that fails is followed by one write that releases the lease alone', async () => {
    const r = await callFunction(pull(), { runsUpdateError: p => ('month_done' in p ? 'connection lost' : undefined) })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ done: false, cursor_kept: false })
    expect(r.body.message).toContain('Mesto do kog se stiglo nije zapamćeno (connection lost); sledeći klik ponovo čita ovaj mesec, bez dupliranja.')
    expect(r.order.filter(s => s.startsWith('sef_archive_runs.update'))).toEqual(['sef_archive_runs.update:failed', 'sef_archive_runs.update'])
    expect(r.world.runs[0]).toMatchObject({ month_done: null, running_until: null, last_error: 'connection lost' })
  })

  it('M1: a release that fails is tried once more', async () => {
    let failures = 0
    const r = await callFunction(pull(), {
      sef: () => ({ status: 500, text: 'down' }),
      runsUpdateError: p => (p.last_error && failures++ === 0 ? 'timeout' : undefined),
    })
    expect(r.status).toBe(502)
    expect(r.order.filter(s => s.startsWith('sef_archive_runs.update'))).toEqual(['sef_archive_runs.update:failed', 'sef_archive_runs.update'])
    expect(r.world.runs[0]).toMatchObject({ running_until: null, last_error: r.body.error })
  })

  it('M1: a lease lost to another pass is not touched by a second write', async () => {
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: null, finished_at: null, running_until: null, inserted: 0, refreshed: 0, skipped_in_inbox: 0 }]
    const stolen = new Date(T0 + 999_000).toISOString()
    const r = await callFunction(pull(), { runs, duringLink: w => { w.runs[0].running_until = stolen } })
    // The claim, then the one fenced cursor write that finds no row.
    expect(r.order.filter(s => s.startsWith('sef_archive_runs.update'))).toEqual(['sef_archive_runs.update', 'sef_archive_runs.update'])
    expect(r.world.runs[0].running_until).toBe(stolen)
  })

  it('M2: rows SEF listed with no usable id are reported in the counts and the message', async () => {
    const r = await callFunction(pull(), { upsertAnswer: { inserted: 1, refreshed: 0, skipped_in_inbox: 0, unreadable: 2, removed_now_in_inbox: 0 } })
    expect(r.body.unreadable).toBe(2)
    expect(r.body.message).toBe('Ulazne fakture za 01.2026: novih 1, osveženih 0, već u sandučetu 0. Povezano sa početnim stanjem: 0; predloga za potvrdu: 0. Bez upotrebljivog broja fakture na SEF-u, pa nisu upisane: 2. Sledeći prolaz čita 02.2026.')
    const none = await callFunction(pull())
    expect(none.body.unreadable).toBe(0)
    expect(none.body.message).not.toContain('Bez upotrebljivog broja')
  })

  it('never asks SEF for a document during a pull', async () => {
    const r = await callFunction(pull(), { sef: url => (url.includes('overview') ? { body: [overviewRow(1, { Status: 'New' })] } : { status: 500 }) })
    expect(r.sefCalls.every(c => c.url.includes('/purchase-invoice/overview'))).toBe(true)
  })

  it('counts rows whose turnover is already on or after books start, and says so', async () => {
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-09-01', finished_at: null, running_until: null, inserted: 0, refreshed: 0, skipped_in_inbox: 0 }]
    const r = await callFunction(pull(), {
      runs,
      sef: () => ({ body: [overviewRow(1, { DeliveryDate: '2026-11-02', SentDate: '2026-10-31T09:00:00Z' }), overviewRow(2, { DeliveryDate: '2026-10-20' })] }),
    })
    expect(r.body.turnover_from_books_start).toBe(1)
    expect(r.body.message).toContain('Sa prometom od početka knjiga (01.11.2026): 1; ostaju u arhivi dok ih redovno povlačenje ne preuzme.')
  })
})

// ─── action: pdf ────────────────────────────────────────────────────────────

describe('pdf on a click', () => {
  it('a New received invoice without confirmation: needsConfirm, no SEF document call, no service client', async () => {
    const row = archiveRow({ sef_status: 'New' })
    const r = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row] })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ needsConfirm: true, canConfirm: true, message: CONFIRM_SEEN })
    expect(r.body.message).toBe('SEF će ovu fakturu označiti kao viđenu. Nastaviti?')
    expect(r.sefCalls).toEqual([])
    expect(r.serviceClients).toBe(0)
  })

  it('R7: a manager is told he cannot confirm (canConfirm false), and a confirm from him is refused before any service client', async () => {
    const row = archiveRow({ sef_status: 'New' })
    const ask = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], token: 'manager-token' })
    expect(ask.status).toBe(200)
    expect(ask.body).toMatchObject({ needsConfirm: true, canConfirm: false, message: ONLY_BOOKKEEPERS_OPEN_NEW })
    expect(ask.body.message).toBe('Fakturu koja je na SEF-u još nova može da otvori samo ko knjiži, jer je SEF tada označava kao viđenu.')
    expect(ask.serviceClients).toBe(0)
    const forced = await callFunction({ action: 'pdf', archiveId: row.id, confirmSeen: true }, { archive: [row], token: 'manager-token' })
    expect(forced.status).toBe(403)
    expect(forced.body.error).toBe(ONLY_BOOKKEEPERS_OPEN_NEW)
    expect(forced.serviceClients).toBe(0)
    expect(forced.sefCalls).toEqual([])
    expect(forced.world.uploads).toEqual([])
    const books = forced.rpcCalls.find(c => c.name === 'can_write_books')!
    expect(books).toMatchObject({ key: ANON_KEY, token: 'manager-token', serviceClientsBefore: 0 })
  })

  it('R7: a bookkeeper (administrative assistant) is offered the confirm and the confirmed fetch succeeds', async () => {
    const row = archiveRow({ sef_status: 'New' })
    const ask = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], token: 'assistant-token' })
    expect(ask.body).toMatchObject({ needsConfirm: true, canConfirm: true, message: CONFIRM_SEEN })
    const ok = await callFunction({ action: 'pdf', archiveId: row.id, confirmSeen: true }, { archive: [row], token: 'assistant-token' })
    expect(ok.status).toBe(200)
    expect(ok.body).toMatchObject({ path: `${COMPANY}/7001.pdf`, already_had_it: false })
    expect(seenNoDocCalls(ok)).toBe(1)
  })

  it('R7: a manager opens an Approved invoice (is_member is enough there; can_write_books is not asked)', async () => {
    const row = archiveRow({ sef_status: 'Approved' })
    const r = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], token: 'manager-token' })
    expect(r.status).toBe(200)
    expect(r.body.path).toBe(`${COMPANY}/7001.pdf`)
    expect(r.rpcCalls.map(c => c.name)).not.toContain('can_write_books')
  })

  it('R7: a failed can_write_books check refuses, nothing fetched', async () => {
    const row = archiveRow({ sef_status: 'New' })
    const r = await callFunction({ action: 'pdf', archiveId: row.id, confirmSeen: true }, { archive: [row], booksError: 'boom' })
    expect(r.status).toBe(500)
    expect(r.body.error).toBe('Vaša uloga nije mogla da se proveri, pa ništa nije preuzeto: boom')
    expect(r.serviceClients).toBe(0)
    expect(r.sefCalls).toEqual([])
  })

  it('ReNotified and an unknown status also ask first; confirmSeen other than true does not count', async () => {
    const re = archiveRow({ sef_status: 'ReNotified' })
    expect((await callFunction({ action: 'pdf', archiveId: re.id }, { archive: [re] })).body.needsConfirm).toBe(true)
    const unknown = archiveRow({ sef_status: null })
    const u = await callFunction({ action: 'pdf', archiveId: unknown.id, confirmSeen: 'true' }, { archive: [unknown] })
    expect(u.body).toMatchObject({ needsConfirm: true, canConfirm: true, message: CONFIRM_UNKNOWN_STATUS })
    expect(u.sefCalls).toEqual([])
  })

  it('with confirmSeen: true it fetches once, stores the PDF at the inbox path and records it on the archive row', async () => {
    const row = archiveRow({ sef_status: 'New' })
    const r = await callFunction({ action: 'pdf', archiveId: row.id, confirmSeen: true }, {
      archive: [row], sef: url => ({ text: sefDocument(7001, { actualDelivery: '2026-03-01' }) }),
    })
    expect(r.status).toBe(200)
    expect(r.sefCalls.map(c => c.url)).toEqual([`${SEF_BASE}/purchase-invoice/xml?invoiceId=7001`])
    expect(r.body).toMatchObject({ path: `${COMPANY}/7001.pdf`, pdf_kind: 'sef_rendering', already_had_it: false })
    expect(r.world.uploads).toEqual([{ path: `sef-pdf/${COMPANY}/7001.pdf`, bytes: '%PDF-1.4 the invoice'.length, options: { contentType: 'application/pdf', upsert: true } }])
    const stored = r.world.archive[0]
    expect(stored).toMatchObject({
      pdf_path: `${COMPANY}/7001.pdf`, pdf_kind: 'sef_rendering', pdf_bytes: 20, pdf_sha256: 'sha-20', pdf_note: NOTE_ARCHIVE_RENDERING,
    })
    expect(stored.pdf_saved_at).toBeTruthy()
    expect(stored.ubl_xml).toContain('<cbc:ActualDeliveryDate>2026-03-01</cbc:ActualDeliveryDate>')
    expect(stored.ubl_xml).not.toContain(PDF_MAIN)
    expect(stored.ubl_fetched_at).toBeTruthy()
  })

  it('a Seen invoice needs no confirmation; an attachment stands in when SEF has no rendering', async () => {
    const row = archiveRow({ sef_status: 'Approved' })
    const r = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], sef: () => ({ text: sefDocument(7001, { rendering: false, attachment: true }) }) })
    expect(r.status).toBe(200)
    expect(r.body.pdf_kind).toBe('supplier_attachment')
    expect(r.world.archive[0].pdf_note).toBe(NOTE_ARCHIVE_ATTACHMENT)
  })

  it('a stored PDF is served from storage: no SEF call and no confirmation, even when New', async () => {
    const row = archiveRow({ sef_status: 'New', pdf_path: `${COMPANY}/7001.pdf`, pdf_kind: 'sef_rendering' })
    const r = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row] })
    expect(r.body).toMatchObject({ path: `${COMPANY}/7001.pdf`, already_had_it: true })
    expect(r.sefCalls).toEqual([])
    expect(r.serviceClients).toBe(0)
  })

  it('reads the row as the caller: a member without access to its company is told it is not there', async () => {
    const row = archiveRow()
    const r = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], token: 'outsider-manager-token' })
    expect(r.status).toBe(404)
    expect(r.body.error).toBe(NOT_IN_ARCHIVE)
    expect(r.serviceClients).toBe(0)
    const ok = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], token: 'manager-token' })
    expect(ok.status).toBe(200)
  })

  it('refuses a bad id, another company and a document that is not this invoice', async () => {
    const bad = await callFunction({ action: 'pdf', archiveId: 'x' }, { archive: [archiveRow()] })
    expect(bad.status).toBe(400)
    expect(bad.body.error).toBe('Nije rečeno koja faktura iz arhive (archiveId). Ništa nije preuzeto.')
    const other = archiveRow({ company_id: OTHER_CO })
    const o = await callFunction({ action: 'pdf', archiveId: other.id }, { archive: [other] })
    expect(o.status).toBe(409)
    expect(o.body.error).toBe(OTHER_COMPANY)
    expect(o.sefCalls).toEqual([])
    const wrong = await callFunction({ action: 'pdf', archiveId: archiveRow().id }, { archive: [archiveRow()], sef: () => ({ text: sefDocument(9999) }) })
    expect(wrong.status).toBe(502)
    expect(wrong.body.error).toBe('SEF je vratio dokument fakture 9999, a ne 7001. Ništa nije sačuvano.')
    expect(wrong.world.uploads).toEqual([])
    expect(wrong.world.archive[0].pdf_path).toBeNull()
  })

  it('a document with no PDF, or junk, stores nothing', async () => {
    const none = await callFunction({ action: 'pdf', archiveId: archiveRow().id }, { archive: [archiveRow()], sef: () => ({ text: sefDocument(7001, { rendering: false }) }) })
    expect(none.status).toBe(502)
    expect(none.body.error).toBe(NO_PDF_IN_DOCUMENT)
    expect(none.world.archive[0].pdf_path).toBeNull()
    const junk = await callFunction({ action: 'pdf', archiveId: archiveRow().id }, { archive: [archiveRow()], sef: () => ({ text: '<html>WAF</html>' }) })
    expect(junk.status).toBe(502)
    expect(junk.body.error).toBe('SEF nije vratio dokument fakture. Ništa nije sačuvano; pokušajte ponovo.')
    expect(junk.world.uploads).toEqual([])
  })
})

// ─── action: opening-pdfs ───────────────────────────────────────────────────

const OPEN_A = 'bbbbbbbb-0000-4000-8000-00000000000a'
const OPEN_B = 'bbbbbbbb-0000-4000-8000-00000000000b'
const NOT_OPENING = 'bbbbbbbb-0000-4000-8000-00000000000c'

const inboxRow = (n: number, over: Record<string, unknown> = {}) => ({
  id: `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`, company_id: COMPANY, direction: 'purchase', state: 'imported',
  imported_invoice_id: OPEN_A, sef_invoice_id: 8000 + n, sef_status: 'Approved', pdf_path: null, ubl_xml: null, ...over,
})

const INVOICES = [
  { id: OPEN_A, company_id: COMPANY, opening_balance: true, deleted_at: null },
  { id: OPEN_B, company_id: COMPANY, opening_balance: true, deleted_at: null },
  { id: NOT_OPENING, company_id: COMPANY, opening_balance: false, deleted_at: null },
]

describe('opening-pdfs', () => {
  it('fetches only linked opening invoices that a fetch leaves alone; New and unknown are skipped', async () => {
    const inbox = [
      inboxRow(1),                                              // fetched
      inboxRow(2, { sef_status: 'New', imported_invoice_id: OPEN_B }),  // skipped_new
      inboxRow(3, { sef_status: null }),                        // skipped_new
      inboxRow(4, { sef_status: 'ReNotified' }),                // skipped_new
      inboxRow(5, { imported_invoice_id: NOT_OPENING }),        // not an opening invoice
      inboxRow(6, { pdf_path: 'x.pdf' }),                       // already has a PDF
      inboxRow(7, { direction: 'sales', sef_status: 'Sent' }),  // issued: fetched after the received ones
      inboxRow(8, { company_id: OTHER_CO }),                    // another company
      inboxRow(9, { state: 'pending' }),                        // not linked
      inboxRow(10, { sef_status: 'Seen', ubl_xml: '<Invoice>kept</Invoice>' }), // fetched, XML kept
    ]
    const r = await callFunction({ action: 'opening-pdfs' }, {
      inbox, invoices: INVOICES,
      sef: url => (url.includes('/sales-invoice/pdf') ? { bytes: ISSUED_PDF }
        : { text: sefDocument(/invoiceId=(\d+)/.exec(url)![1], { attachment: true }) }),
    })
    expect(r.status).toBe(200)
    expect(r.sefCalls.map(c => c.url)).toEqual([
      `${SEF_BASE}/purchase-invoice/xml?invoiceId=8001`, `${SEF_BASE}/purchase-invoice/xml?invoiceId=8010`,
      `${SEF_BASE}/sales-invoice/pdf?invoiceId=8007`,
    ])
    expect(r.body).toMatchObject({ saved: 3, skipped_new: 3, failed: 0, remaining: 0, done: true })
    expect(r.body.message).toBe('PDF sačuvan: 3; nije uspelo: 0; preskočeno jer su na SEF-u još nove ili im status nije poznat: 3.')
    expect(r.world.inbox.find(x => x.sef_invoice_id === 8007)).toMatchObject({ pdf_path: `${COMPANY}/sales/8007.pdf`, pdf_kind: 'sef_rendering', pdf_note: NOTE_OPENING_RENDERING })
    const one = r.world.inbox.find(x => x.sef_invoice_id === 8001)
    expect(one).toMatchObject({ pdf_path: `${COMPANY}/8001.pdf`, pdf_kind: 'sef_rendering', pdf_note: NOTE_OPENING_RENDERING })
    expect(one.ubl_xml).toContain('<Invoice>')
    expect(r.world.inbox.find(x => x.sef_invoice_id === 8010).ubl_xml).toBe('<Invoice>kept</Invoice>')
    expect(r.world.inbox.find(x => x.sef_invoice_id === 8002).pdf_path).toBeNull()
    expect(r.world.attachments.map(a => a.path)).toEqual([`${COMPANY}/8001/prilog-1.pdf`, `${COMPANY}/8010/prilog-1.pdf`])
    // The SEF calls keep a gap between them.
    expect(r.sleeps.length).toBeGreaterThanOrEqual(1)
  })

  it('at most N per call, the rest reported as remaining; a failure is counted and does not stop the rest', async () => {
    const inbox = Array.from({ length: MAX_OPENING_PDFS_PER_CALL + 3 }, (_, i) => inboxRow(i + 1))
    const r = await callFunction({ action: 'opening-pdfs' }, {
      inbox, invoices: INVOICES,
      sef: url => (url.endsWith('=8002') ? { status: 500, text: 'oops' } : { text: sefDocument(/invoiceId=(\d+)/.exec(url)![1]) }),
    })
    expect(r.sefCalls).toHaveLength(MAX_OPENING_PDFS_PER_CALL)
    expect(r.body).toMatchObject({ saved: MAX_OPENING_PDFS_PER_CALL - 1, failed: 1, remaining: 3, done: false })
    expect(r.body.failures).toEqual([{ sef_invoice_id: 8002, error: 'SEF je odgovorio 500: oops' }])
    expect(r.body.message).toContain('Ostalo je još 3; sledeći prolaz nastavlja.')
  })

  it('a rejected key stops the pass and is reported', async () => {
    const r = await callFunction({ action: 'opening-pdfs' }, { inbox: [inboxRow(1), inboxRow(2)], invoices: INVOICES, sef: () => ({ status: 401 }) })
    expect(r.status).toBe(401)
    expect(r.body.error).toBe(SEF_KEY_REJECTED)
    expect(r.sefCalls).toHaveLength(1)
    expect(r.body.remaining).toBe(2)
  })

  it('a lost attachment is reported and never costs the invoice PDF', async () => {
    const r = await callFunction({ action: 'opening-pdfs' }, {
      inbox: [inboxRow(1)], invoices: INVOICES,
      sef: url => ({ text: sefDocument(/invoiceId=(\d+)/.exec(url)![1], { attachment: true }) }),
      uploadError: p => (p.includes('prilog') ? 'disk full' : undefined),
    })
    expect(r.body).toMatchObject({ saved: 1, failed: 0, attachment_problems: 1 })
    expect(r.body.message).toContain('Priloga dobavljača koji nisu sačuvani: 1 (PDF računa jeste).')
    expect(r.world.inbox[0].pdf_path).toBe(`${COMPANY}/8001.pdf`)
  })

  it('M3: a fetch starts only while one more SEF call at its timeout still ends before the deadline', async () => {
    expect(SEF_TIMEOUT_MS).toBe(60_000)
    expect(OPENING_PDFS_DEADLINE_MS).toBeLessThanOrEqual(120_000)
    const inbox = Array.from({ length: MAX_OPENING_PDFS_PER_CALL }, (_, i) => inboxRow(i + 1))
    const r = await callFunction({ action: 'opening-pdfs' }, { inbox, invoices: INVOICES, clockStepMs: 2000 })
    expect(r.sefCalls.length).toBeGreaterThan(0)
    expect(r.sefCalls.length).toBeLessThan(MAX_OPENING_PDFS_PER_CALL)
    // The check is a few clock reads before the fetch; the margin covers them.
    for (const c of r.sefCalls) expect(c.at! + SEF_TIMEOUT_MS).toBeLessThanOrEqual(OPENING_PDFS_DEADLINE_MS - OPENING_PDFS_UPLOAD_MARGIN_MS + 5000)
    expect(r.body.remaining).toBe(MAX_OPENING_PDFS_PER_CALL - r.sefCalls.length)
    expect(r.body.done).toBe(false)
  })

  it('does not need books start', async () => {
    const r = await callFunction({ action: 'opening-pdfs' }, { booksStart: null, inbox: [inboxRow(1)], invoices: INVOICES })
    expect(r.body.saved).toBe(1)
  })
})

// ─── Issued invoices: the copies of salesInvoice.ts ─────────────────────────

describe('the issued-invoice helpers copied from sef-pull-sales', () => {
  const fixture = fs.readFileSync(path.join(__dirname, 'sef', 'fixtures', 'sales-invoice-sample.xml'), 'utf8')

  it('every copy still answers as salesInvoice.ts does', () => {
    expect([...SALES_PULLED_STATUSES]).toEqual([...salesOriginal.PULLED_STATUSES])
    expect([...SALES_VOIDED_STATUSES]).toEqual([...salesOriginal.VOIDED_STATUSES])
    expect(MAX_NEW_SALES_PER_CALL).toBe(salesOriginal.MAX_NEW_PER_PASS)
    expect(MAX_RATE_RETRIES).toBe(salesOriginal.MAX_RATE_RETRIES)
    expect(MIN_GAP_MS).toBe(salesOriginal.MIN_GAP_MS)
    expect(SEF_SALES_FORBIDDEN).toBe(salesOriginal.SALES_FORBIDDEN)
    expect(salesIdsPath('Storno', '2026-01-01', '2026-01-31')).toBe(salesOriginal.idsUrl('', 'Storno', '2026-01-01', '2026-01-31'))
    expect(salesPdfPath(COMPANY, 9)).toBe(salesOriginal.salesPdfPath(COMPANY, 9))
    const credit = fixture.replace('<Invoice ', '<CreditNote ').replace('</Invoice>', '</CreditNote>')
      .replace('<cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>', '<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>')
    for (const xml of [fixture, credit, salesDocument(5, { credit: true, delivery: '2026-01-02' }), '<Invoice></Invoice>']) {
      expect(salesHeaderFromUbl(xml)).toEqual(salesOriginal.headerFromUbl(xml))
      expect(slimXml(xml)).toBe(salesOriginal.slimXml(xml))
    }
    for (const body of [{ InvoiceId: 9, Status: 'Storno', StornoComment: 'greška' }, { invoiceId: '10', status: 'Cancelled', CancelComment: 'x' }, { Status: 'Sent' }, null]) {
      expect(readSalesStatus(body)).toEqual(salesOriginal.readStatus(body))
    }
    for (const body of [{ salesInvoiceIds: [5, '7', 5] }, { SalesInvoiceIds: [1, 'x', 2] }, { SalesInvoiceIds: [] }]) {
      expect(readSalesIds(body)).toEqual(salesOriginal.readIds(body))
    }
    const enc = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'))
    for (const [body, xml, problem] of [
      [enc('%PDF-1.4 body'), fixture, undefined], [enc('JVBERi0xLjQKYm9keQ=='), fixture, undefined],
      [enc('{"Pdf":"x"}'), fixture, undefined], [null, fixture, 'SEF 500'], [enc('<html>'), slimXml(fixture), undefined],
    ] as [Uint8Array | null, string, string | undefined][]) {
      expect(chooseSalesPdf(body, xml, problem)).toEqual(salesOriginal.choosePdf(body, xml, problem))
    }
  })

  it('differs on purpose in one place: an answer with no list is null, not an empty month', () => {
    expect(readSalesIds(null)).toBeNull()
    expect(readSalesIds({})).toBeNull()
    expect(salesOriginal.readIds(null)).toEqual([])
  })

  it('lists by all eight statuses, the voided ones last', () => {
    expect([...SALES_ARCHIVE_STATUSES]).toEqual(['Sent', 'Approved', 'Paid', 'OverDue', 'Archived', 'Cancelled', 'Storno', 'Rejected'])
  })

  it('an issued invoice becomes an archive row: the customer is the partner, sent date = issue date, the document slimmed', () => {
    const row = salesArchiveRow(601, 'Sent', { InvoiceId: 601, Status: 'Sent' }, salesDocument(601, { delivery: '2026-01-18' }))
    expect(row).toEqual({
      sef_invoice_id: 601, document_number: 'IZ-601/2026', document_type: 'Invoice', partner_name: 'Kupac Primer d.o.o.',
      partner_vat_number: '100000002', partner_registration_number: '30000001',
      issue_date: '2026-01-20', delivery_date: '2026-01-18', sent_date: '2026-01-20', due_date: '2026-02-19',
      amount: 1200, currency: 'RSD', sef_status: 'Sent', overview_json: { InvoiceId: 601, Status: 'Sent' },
      ubl_xml: slimXml(salesDocument(601, { delivery: '2026-01-18' })),
    })
    expect(row.ubl_xml).not.toContain(PDF_MAIN)
    expect(row).not.toHaveProperty('turnover_date')
    expect(salesArchiveRow(7, null, null, salesDocument(7, { credit: true }))).toMatchObject({ document_type: 'CreditNote', overview_json: null })
  })
})

// ─── action: pull, direction sales ──────────────────────────────────────────

describe('pull, issued invoices', () => {
  it('lists the month once per status with POST, the voided ones included, and archives a Storno and a Cancelled invoice', async () => {
    const r = await callFunction(pull('sales'), { sef: salesSef({ lists: { Sent: [601], Paid: [602], Storno: [603], Cancelled: [604] } }) })
    expect(r.status).toBe(200)
    expect(listCalls(r)).toEqual(SALES_ARCHIVE_STATUSES.map(s => ({
      url: `${SEF_BASE}/sales-invoice/ids?status=${s}&dateFrom=2026-01-01&dateTo=2026-01-31`, headers: { ApiKey: 'sef-key' }, method: 'POST',
    })))
    // In the order of the lists: Cancelled comes before Storno.
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual([601, 602, 604, 603])
    expect(docCalls(r).map(c => idOf(c.url))).toEqual([601, 602, 604, 603])
    // Never the PDF in a pull.
    expect(r.sefCalls.filter(c => c.url.includes('/pdf'))).toEqual([])
    expect(salesArchive(r).map(a => [a.sef_invoice_id, a.sef_status])).toEqual([[601, 'Sent'], [602, 'Paid'], [604, 'Cancelled'], [603, 'Storno']])
    const steps = r.order.filter(s => s.startsWith('rpc:sef_archive') || s.startsWith('sef_archive_runs.'))
    expect(steps).toEqual(['sef_archive_runs.upsert', 'rpc:sef_archive_upsert', 'rpc:sef_archive_link', 'sef_archive_runs.update'])
    expect(r.rpcCalls.find(c => c.name === 'sef_archive_upsert')!.args.p_direction).toBe('sales')
    expect(r.body).toMatchObject({
      done: false, month: '2026-01', inserted: 4, refreshed: 0, skipped_in_inbox: 0, linked: 0, proposals: 0,
      listed: 4, fetched: 4, failed: 0, failures: [], remaining: 0, cursor_kept: true,
      totals: { inserted: 4, refreshed: 0, skipped_in_inbox: 0 },
    })
    expect(r.body.message).toBe('Izlazne fakture za 01.2026: novih 4, osveženih 0, već u sandučetu 0. Povezano sa početnim stanjem: 0; predloga za potvrdu: 0. Sledeći prolaz čita 02.2026.')
    expect(r.world.runs).toEqual([expect.objectContaining({ direction: 'sales', month_done: '2026-01-01', pending_ids: [], running_until: null, last_error: null })])
  })

  it('the status of the per-invoice call wins over the list; the row carries the document', async () => {
    const r = await callFunction(pull('sales'), { sef: salesSef({ lists: { Sent: [601] }, status: { 601: 'Paid' }, docs: { 601: { delivery: '2026-01-18' } } }) })
    const up = r.rpcCalls.find(c => c.name === 'sef_archive_upsert')!
    expect(up.key).toBe(SERVICE_KEY)
    expect(up.args.p_rows).toEqual([salesArchiveRow(601, 'Paid', { InvoiceId: 601, Status: 'Paid' }, salesDocument(601, { delivery: '2026-01-18' }))])
    expect(salesArchive(r)[0]).toMatchObject({ sef_status: 'Paid', partner_vat_number: '100000002', ubl_fetched_at: expect.any(String) })
  })

  it('an id the inbox already has (issued) is skipped: no SEF call about it, and counted', async () => {
    const r = await callFunction(pull('sales'), {
      inbox: [
        { company_id: COMPANY, direction: 'sales', sef_invoice_id: 601 },
        { company_id: COMPANY, direction: 'purchase', sef_invoice_id: 602 }, // a received one with the same number is not this
        { company_id: OTHER_CO, direction: 'sales', sef_invoice_id: 603 },  // another company's
      ],
      sef: salesSef({ lists: { Sent: [601, 602, 603] } }),
    })
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual([602, 603])
    expect(r.body).toMatchObject({ skipped_in_inbox: 1, inserted: 2, fetched: 2 })
    expect(r.body.message).toContain('već u sandučetu 1.')
    expect(salesArchive(r).map(a => a.sef_invoice_id)).toEqual([602, 603])
  })

  it(`at most ${40} new invoices per call: the rest waits in pending_ids, the month is not done, done is false`, async () => {
    expect(MAX_NEW_SALES_PER_CALL).toBe(40)
    const r = await callFunction(pull('sales'), { sef: salesSef({ lists: { Sent: range(1001, 45) } }) })
    expect(r.status).toBe(200)
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual(range(1001, 40))
    expect(docCalls(r)).toHaveLength(40)
    expect(r.body).toMatchObject({ done: false, month: '2026-01', listed: 45, fetched: 40, remaining: 5, inserted: 40, cursor_kept: true })
    expect(r.body.message).toBe('Izlazne fakture za 01.2026: novih 40, osveženih 0, već u sandučetu 0. Povezano sa početnim stanjem: 0; predloga za potvrdu: 0. Za 01.2026 ostalo je još 5; sledeći prolaz nastavlja.')
    expect(r.world.runs[0]).toMatchObject({ month_done: null, pending_ids: range(1041, 5), running_until: null, inserted: 40 })
  })

  it('the next call resumes from pending_ids: no list, nothing fetched twice, then the month is done', async () => {
    const archive = range(1001, 40).map(id => ({ company_id: COMPANY, direction: 'sales', sef_invoice_id: id, sef_status: 'Sent', ubl_fetched_at: '2026-11-29T08:00:00Z' }))
    // 1040 is still listed as pending (say a pass whose link failed stored it): it is not asked about again.
    const runs = [salesRun({ pending_ids: [1040, ...range(1041, 5)], inserted: 40 })]
    const r = await callFunction(pull('sales'), { runs, archive, sef: salesSef({ lists: { Sent: range(1001, 45) } }) })
    expect(listCalls(r)).toEqual([])
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual(range(1041, 5))
    expect(r.body).toMatchObject({ done: false, month: '2026-01', listed: null, fetched: 5, remaining: 0, inserted: 5, totals: { inserted: 45 } })
    expect(r.body.message).toContain('Sledeći prolaz čita 02.2026.')
    expect(r.world.runs[0]).toMatchObject({ month_done: '2026-01-01', pending_ids: [], running_until: null })
    expect(salesArchive(r)).toHaveLength(45)
  })

  it('a click on a finished archive starts over and refreshes statuses from the lists; only a row without its document is fetched', async () => {
    const runs = [salesRun({ month_done: '2026-10-01', finished_at: '2026-11-28T10:00:00Z', inserted: 9 })]
    const archive = [
      { company_id: COMPANY, direction: 'sales', sef_invoice_id: 701, sef_status: 'Sent', document_number: 'IZ-701/2026', ubl_fetched_at: '2026-11-28T10:00:00Z', status_checked_at: '2026-11-28T10:00:00Z' },
      { company_id: COMPANY, direction: 'sales', sef_invoice_id: 702, sef_status: 'Sent', ubl_fetched_at: null },
    ]
    const r = await callFunction(pull('sales'), { runs, archive, sef: salesSef({ lists: { Paid: [701], Storno: [702] } }) })
    expect(r.body.month).toBe('2026-01')
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual([702])
    const rows = r.rpcCalls.find(c => c.name === 'sef_archive_upsert')!.args.p_rows
    expect(rows[0]).toEqual({ sef_invoice_id: 701, sef_status: 'Paid' })
    const [a701, a702] = salesArchive(r)
    expect(a701).toMatchObject({ sef_status: 'Paid', document_number: 'IZ-701/2026' })
    expect(a701.status_checked_at).not.toBe('2026-11-28T10:00:00Z')
    expect(a702).toMatchObject({ sef_status: 'Storno', ubl_fetched_at: expect.any(String), partner_vat_number: '100000002' })
    expect(r.body).toMatchObject({ inserted: 0, refreshed: 2, totals: { inserted: 0, refreshed: 2, skipped_in_inbox: 0 } })
    expect(r.world.runs).toHaveLength(1)
    expect(r.world.runs[0]).toMatchObject({ month_done: '2026-01-01', finished_at: null, pending_ids: [] })
  })

  it('a month SEF lists nothing for: the cursor moves on without an archive write', async () => {
    const r = await callFunction(pull('sales'), { sef: salesSef({ lists: {} }) })
    expect(r.rpcCalls.map(c => c.name)).not.toContain('sef_archive_upsert')
    expect(r.rpcCalls.map(c => c.name)).not.toContain('sef_archive_link')
    expect(r.body).toMatchObject({ done: false, month: '2026-01', listed: 0, inserted: 0 })
    expect(r.world.runs[0]).toMatchObject({ month_done: '2026-01-01', pending_ids: [] })
  })

  it('the last month finishes the run; a run with no month left says so', async () => {
    const r = await callFunction(pull('sales'), { runs: [salesRun({ month_done: '2026-09-01' })], sef: salesSef({ lists: { Sent: [801] } }) })
    expect(listCalls(r)[0].url).toContain('dateFrom=2026-10-01&dateTo=2026-10-31')
    expect(r.body).toMatchObject({ done: true, month: '2026-10' })
    expect(r.body.message).toContain('Povučeno je sve od 01.01. do 31.10.2026.')
    expect(r.world.runs[0].finished_at).not.toBeNull()
    const left = await callFunction(pull('sales'), { runs: [salesRun({ month_done: '2026-10-01' })] })
    expect(left.body).toMatchObject({ done: true, month: null, message: 'Izlazne fakture od 01.01. do 31.10.2026 su povučene.' })
    expect(left.sefCalls).toEqual([])
  })

  it('books start not set and a run somebody holds are refused as on the purchase side', async () => {
    const none = await callFunction(pull('sales'), { booksStart: null })
    expect(none.status).toBe(400)
    expect(none.body.error).toBe(BOOKS_START_MISSING)
    expect(none.serviceClients).toBe(0)
    const held = new Date(T0 + 60_000).toISOString()
    const busy = await callFunction(pull('sales'), { runs: [salesRun({ running_until: held, pending_ids: [5] })] })
    expect(busy.status).toBe(409)
    expect(busy.body.error).toBe(ARCHIVE_BUSY)
    expect(busy.sefCalls).toEqual([])
    expect(busy.world.runs[0]).toMatchObject({ running_until: held, pending_ids: [5] })
    // The purchase run is its own: a held sales run does not stop it.
    const purchase = await callFunction(pull(), { runs: [salesRun({ running_until: held })] })
    expect(purchase.status).toBe(200)
  })

  it('the clock: no SEF call starts unless one more call at its timeout still answers before the deadline; what was fetched is kept', async () => {
    expect(SALES_DEADLINE_MS).toBeLessThanOrEqual(120_000) // the gateway gives up at 150 s
    expect(SALES_DEADLINE_MS).toBeLessThan(LEASE_MS)
    expect(SALES_DEADLINE_MS - SEF_TIMEOUT_MS - SALES_WRITE_MARGIN_MS).toBe(45_000)
    const r = await callFunction(pull('sales'), { clockStepMs: 500, sef: salesSef({ lists: { Sent: range(1001, 40) } }) })
    expect(r.status).toBe(200)
    // The check is a couple of clock reads before the fetch.
    for (const c of r.sefCalls) expect(c.at! + SEF_TIMEOUT_MS + SALES_WRITE_MARGIN_MS).toBeLessThanOrEqual(SALES_DEADLINE_MS + 1_500)
    expect(r.body.fetched).toBeGreaterThan(0)
    expect(r.body.fetched).toBeLessThan(40)
    expect(r.body).toMatchObject({ done: false, remaining: 40 - r.body.fetched, cursor_kept: true })
    expect(r.world.runs[0].pending_ids).toHaveLength(40 - r.body.fetched)
    expect(r.world.runs[0].running_until).toBeNull()
    expect(salesArchive(r)).toHaveLength(r.body.fetched)
  })

  it(`keeps at least ${MIN_GAP_MS} ms between two SEF calls`, async () => {
    const r = await callFunction(pull('sales'), { clockStepMs: 1, sef: salesSef({ lists: { Sent: [601, 602, 603] } }) })
    expect(r.sefCalls).toHaveLength(8 + 6)
    for (let i = 1; i < r.sefCalls.length; i++) expect(r.sefCalls[i].at! - r.sefCalls[i - 1].at!).toBeGreaterThanOrEqual(MIN_GAP_MS)
  })

  it('a 429 is waited out (1 s, then 2 s) and the pass goes on', async () => {
    let refusals = 0
    const r = await callFunction(pull('sales'), {
      sef: salesSef({ lists: { Sent: [601] }, special: url => (url.endsWith('/sales-invoice?invoiceId=601') && refusals++ < 2 ? { status: 429, text: 'slow' } : undefined) }),
    })
    expect(r.status).toBe(200)
    expect(r.sleeps).toEqual(expect.arrayContaining([1000, 2000]))
    expect(r.body).toMatchObject({ fetched: 1, remaining: 0 })
  })

  it('a 429 that does not let go stops the pass; what was fetched before it is kept', async () => {
    const r = await callFunction(pull('sales'), {
      sef: salesSef({ lists: { Sent: [601, 602] }, special: url => (url.endsWith('/sales-invoice?invoiceId=602') ? { status: 429, text: 'slow' } : undefined) }),
    })
    expect(r.status).toBe(429)
    expect(r.body.error).toBe(`${SEF_RATE_LIMITED} Ono što je preuzeto pre toga je sačuvano; sledeći klik nastavlja.`)
    expect(r.sleeps).toEqual(expect.arrayContaining([1000, 2000, 4000]))
    expect(statusCalls(r).filter(c => idOf(c.url) === 602)).toHaveLength(1 + MAX_RATE_RETRIES)
    expect(r.body).toMatchObject({ fetched: 1, remaining: 1, done: false })
    expect(salesArchive(r).map(a => a.sef_invoice_id)).toEqual([601])
    expect(r.world.runs[0]).toMatchObject({ month_done: null, pending_ids: [602], running_until: null, last_error: r.body.error })
  })

  it('a key without the issued-invoice role: sef-pull-sales’ sentence, nothing written, the lease released', async () => {
    const r = await callFunction(pull('sales'), { sef: () => ({ status: 403, text: 'no' }) })
    expect(r.status).toBe(403)
    expect(r.body.error).toBe(`${SEF_SALES_FORBIDDEN} Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.`)
    expect(r.rpcCalls.map(c => c.name)).not.toContain('sef_archive_upsert')
    expect(r.world.runs[0]).toMatchObject({ month_done: null, pending_ids: [], running_until: null, last_error: r.body.error })
  })

  it('a list SEF answers with junk or an error: nothing is fetched and the month is not advanced', async () => {
    const junk = await callFunction(pull('sales'), { sef: salesSef({ lists: { Sent: [601] }, special: url => (url.includes('status=Storno') ? { text: '<html>WAF</html>' } : undefined) }) })
    expect(junk.status).toBe(502)
    expect(junk.body.error).toBe('SEF nije vratio spisak faktura. Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.')
    expect(statusCalls(junk)).toEqual([])
    expect(junk.world.runs[0]).toMatchObject({ month_done: null, pending_ids: [], running_until: null })
    const down = await callFunction(pull('sales'), { sef: salesSef({ lists: {}, special: url => (url.includes('status=Paid') ? { status: 500, text: 'down' } : undefined) }) })
    expect(down.status).toBe(502)
    expect(down.body.error).toBe('SEF je odgovorio 500: down. Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.')
  })

  it('an invoice that is itself the problem (a 4xx, not a document, another invoice) is kept half-known, reported, and the month goes on', async () => {
    const r = await callFunction(pull('sales'), {
      sef: salesSef({
        lists: { Sent: [601, 602, 603, 604, 605] },
        special: url => (url.endsWith('xml?invoiceId=602') ? { status: 404, text: 'nema' }
          : url.endsWith('/sales-invoice?invoiceId=603') ? { status: 400, text: 'los zahtev' }
          : url.endsWith('xml?invoiceId=604') ? { text: salesDocument(999) }
          : url.endsWith('xml?invoiceId=605') ? { text: '<html>WAF</html>' } : undefined),
      }),
    })
    expect(r.status).toBe(200)
    expect(r.body.failures).toEqual([
      { sef_invoice_id: 602, error: 'SEF je odgovorio 404: nema' },
      { sef_invoice_id: 603, error: 'SEF je odgovorio 400 na pitanje o statusu.' },
      { sef_invoice_id: 604, error: 'SEF je vratio dokument fakture 999, a ne 604. Ništa nije sačuvano.' },
      { sef_invoice_id: 605, error: 'SEF nije vratio dokument fakture. Ništa nije sačuvano; pokušajte ponovo.' },
    ])
    expect(r.body).toMatchObject({ fetched: 1, failed: 4, remaining: 0, inserted: 5 })
    expect(r.body.message).toBe('Izlazne fakture za 01.2026: novih 5, osveženih 0, već u sandučetu 0. Povezano sa početnim stanjem: 0; predloga za potvrdu: 0. Dokument sa SEF-a nije preuzet za 4, pa su u arhivi samo sa brojem i statusom; ponovo se traži kad se arhiva sledeći put osveži. Sledeći prolaz čita 02.2026.')
    expect(salesArchive(r).find(a => a.sef_invoice_id === 602)).toEqual(expect.objectContaining({ sef_status: 'Sent' }))
    expect(salesArchive(r).find(a => a.sef_invoice_id === 602).ubl_fetched_at).toBeUndefined()
    expect(r.world.runs[0]).toMatchObject({ month_done: '2026-01-01', pending_ids: [] })
  })

  it('I1: SEF failing (a 503 on the status call) stops the pass: what was fetched is kept, that invoice goes back first in pending_ids', async () => {
    const r = await callFunction(pull('sales'), {
      sef: salesSef({ lists: { Sent: [601, 602, 603] }, special: url => (url.endsWith('/sales-invoice?invoiceId=602') ? { status: 503, text: 'busy' } : undefined) }),
    })
    expect(r.status).toBe(503)
    expect(r.body.error).toBe('SEF je odgovorio 503 na pitanje o statusu. Faktura 602 nije preuzeta; ono što je preuzeto pre nje je sačuvano, a sledeći klik nastavlja od nje.')
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual([601, 602])
    expect(salesArchive(r).map(a => a.sef_invoice_id)).toEqual([601])
    expect(r.body).toMatchObject({ fetched: 1, failed: 0, failures: [], remaining: 2, done: false, cursor_kept: true })
    expect(r.world.runs[0]).toMatchObject({ month_done: null, pending_ids: [602, 603], running_until: null, last_error: r.body.error })
  })

  it('I1: a 5xx or a 408 on the document stops the pass the same way (502)', async () => {
    for (const [status, text] of [[500, 'busy'], [408, 'timeout']] as [number, string][]) {
      const r = await callFunction(pull('sales'), {
        sef: salesSef({ lists: { Sent: [601, 602] }, special: url => (url.endsWith('xml?invoiceId=601') ? { status, text } : undefined) }),
      })
      expect(r.status).toBe(502)
      expect(r.body.error).toBe(`SEF je odgovorio ${status}: ${text}. Faktura 601 nije preuzeta; ono što je preuzeto pre nje je sačuvano, a sledeći klik nastavlja od nje.`)
      expect(salesArchive(r)).toEqual([])
      expect(r.world.runs[0]).toMatchObject({ month_done: null, pending_ids: [601, 602], running_until: null })
    }
  })

  it('I1: an invoice whose document call times out after its status was read stays pending, not half-known', async () => {
    const r = await callFunction(pull('sales'), {
      sef: salesSef({ lists: { Sent: [601, 602, 603] }, special: url => (url.endsWith('xml?invoiceId=602') ? { throws: 'The operation was aborted due to timeout' } : undefined) }),
    })
    expect(r.status).toBe(502)
    expect(r.body.error).toBe('SEF nije dostupan: The operation was aborted due to timeout. Faktura 602 nije preuzeta; ono što je preuzeto pre nje je sačuvano, a sledeći klik nastavlja od nje.')
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual([601, 602])
    expect(salesArchive(r).map(a => a.sef_invoice_id)).toEqual([601])
    expect(r.world.runs[0]).toMatchObject({ pending_ids: [602, 603], month_done: null, running_until: null })
  })

  it('M2: on a resumed pass a status call SEF cannot answer stops the pass; no half-known row with no status', async () => {
    const runs = [salesRun({ pending_ids: [1041, 1042] })]
    const r = await callFunction(pull('sales'), { runs, sef: salesSef({ lists: {}, special: url => (url.endsWith('invoiceId=1041') ? { throws: 'connection reset' } : undefined) }) })
    expect(r.status).toBe(502)
    expect(listCalls(r)).toEqual([])
    expect(r.rpcCalls.map(c => c.name)).not.toContain('sef_archive_upsert')
    expect(salesArchive(r)).toEqual([])
    expect(r.world.runs[0]).toMatchObject({ pending_ids: [1041, 1042], month_done: null, running_until: null, last_error: r.body.error })
  })

  it('M1: an id listed under an issued status and a voided one takes the voided one', async () => {
    const archive = [{ company_id: COMPANY, direction: 'sales', sef_invoice_id: 701, sef_status: 'Sent', ubl_fetched_at: '2026-11-28T10:00:00Z' }]
    const r = await callFunction(pull('sales'), {
      archive,
      sef: salesSef({
        lists: { Sent: [701, 702], Paid: [703], Storno: [701], Cancelled: [702, 703] },
        // 702's own status call is refused as a bad request: it lands half-known, with the list's status.
        special: url => (url.endsWith('/sales-invoice?invoiceId=702') ? { status: 400, text: 'x' } : undefined),
      }),
    })
    const rows = r.rpcCalls.find(c => c.name === 'sef_archive_upsert')!.args.p_rows
    expect(rows[0]).toEqual({ sef_invoice_id: 701, sef_status: 'Storno' })
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual([702, 703]) // the order the ids were first listed in
    expect(salesArchive(r).find(a => a.sef_invoice_id === 701).sef_status).toBe('Storno')
    expect(salesArchive(r).find(a => a.sef_invoice_id === 702).sef_status).toBe('Cancelled')
  })

  it('a pass that lost its lease writes neither the cursor nor pending_ids', async () => {
    const stolen = new Date(T0 + 999_000).toISOString()
    const runs = [salesRun({ pending_ids: [1041, 1042] })]
    const r = await callFunction(pull('sales'), { runs, sef: salesSef({ lists: {} }), duringLink: w => { w.runs[0].running_until = stolen } })
    expect(r.body).toMatchObject({ done: false, cursor_kept: false })
    expect(r.body.message).toContain('Mesto do kog se stiglo nije zapamćeno (povlačenje je u međuvremenu preuzeo drugi prolaz)')
    expect(r.world.runs[0]).toMatchObject({ pending_ids: [1041, 1042], month_done: null, running_until: stolen })
  })

  it('a failed archive write or link writes nothing of the cursor and releases the lease', async () => {
    const runs = [salesRun({ pending_ids: [1041, 1042] })]
    const link = await callFunction(pull('sales'), { runs, linkError: 'deadlock', sef: salesSef({ lists: {} }) })
    expect(link.status).toBe(500)
    expect(link.body.error).toBe('Fakture su upisane u arhivu, ali povezivanje sa početnim stanjem nije uspelo: deadlock. Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.')
    expect(link.world.runs[0]).toMatchObject({ pending_ids: [1041, 1042], running_until: null, last_error: link.body.error })
    const up = await callFunction(pull('sales'), { runs, upsertError: 'boom', sef: salesSef({ lists: {} }) })
    expect(up.status).toBe(500)
    expect(up.body.error).toBe('Arhiva nije prihvatila fakture: boom. Mesec 01.2026 nije upisan; sledeći klik ga čita ponovo.')
    expect(up.world.runs[0]).toMatchObject({ pending_ids: [1041, 1042], running_until: null })
  })

  it('counts invoices whose turnover is already on or after books start', async () => {
    const r = await callFunction(pull('sales'), {
      runs: [salesRun({ month_done: '2026-09-01' })],
      sef: salesSef({ lists: { Sent: [901, 902] }, docs: { 901: { issue: '2026-10-31', delivery: '2026-11-02' }, 902: { issue: '2026-10-20' } } }),
    })
    expect(r.body.turnover_from_books_start).toBe(1)
    expect(r.body.message).toContain('Sa prometom od početka knjiga (01.11.2026): 1; ostaju u arhivi dok ih redovno povlačenje ne preuzme.')
  })
})

// ─── action: pdf, an issued invoice ─────────────────────────────────────────

describe('pdf on a click, issued invoice', () => {
  const salesRow = (over: Record<string, unknown> = {}) => archiveRow({ direction: 'sales', sef_status: 'Sent', ...over })

  it('asks for no confirmation whatever the status; one call to the pdf endpoint; kept at the issued-invoice path', async () => {
    for (const status of ['Sent', 'New', null]) {
      const row = salesRow({ sef_status: status })
      const r = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], token: 'manager-token', sef: salesSef({ lists: {} }) })
      expect(r.status).toBe(200)
      expect(r.body).toEqual({ fnVersion: FN_VERSION, path: `${COMPANY}/sales/7001.pdf`, pdf_kind: 'sef_rendering', already_had_it: false })
      expect(r.sefCalls.map(c => c.url)).toEqual([`${SEF_BASE}/sales-invoice/pdf?invoiceId=7001`])
      expect(r.rpcCalls.map(c => c.name)).not.toContain('can_write_books')
      expect(r.world.uploads).toEqual([{ path: `sef-pdf/${COMPANY}/sales/7001.pdf`, bytes: ISSUED_PDF.length, options: { contentType: 'application/pdf', upsert: true } }])
      expect(r.world.archive[0]).toMatchObject({
        pdf_path: `${COMPANY}/sales/7001.pdf`, pdf_kind: 'sef_rendering', pdf_bytes: ISSUED_PDF.length, pdf_note: NOTE_ARCHIVE_RENDERING,
      })
    }
  })

  it('the endpoint gives no PDF: SEF rendering from the document, which is kept when the row has none; base64 text is read', async () => {
    const row = salesRow()
    const r = await callFunction({ action: 'pdf', archiveId: row.id }, {
      archive: [row], sef: salesSef({ lists: {}, special: url => (url.includes('/pdf') ? { status: 500, text: 'x' } : undefined) }),
    })
    expect(r.status).toBe(200)
    expect(r.sefCalls.map(c => c.url)).toEqual([`${SEF_BASE}/sales-invoice/pdf?invoiceId=7001`, `${SEF_BASE}/sales-invoice/xml?invoiceId=7001`])
    expect(r.world.uploads[0].bytes).toBe('%PDF-1.4 the invoice'.length)
    expect(r.world.archive[0].ubl_xml).toContain('IZ-7001/2026')
    expect(r.world.archive[0].ubl_xml).not.toContain(PDF_MAIN)
    const b64 = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], sef: () => ({ text: PDF_MAIN }) })
    expect(b64.status).toBe(200)
    expect(b64.sefCalls).toHaveLength(1)
  })

  it('a key without the role, no PDF anywhere, another company: refused, nothing stored', async () => {
    const row = salesRow()
    const forbidden = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row], sef: () => ({ status: 403 }) })
    expect(forbidden.status).toBe(403)
    expect(forbidden.body.error).toBe(SEF_SALES_FORBIDDEN)
    const none = await callFunction({ action: 'pdf', archiveId: row.id }, {
      archive: [row], sef: salesSef({ lists: {}, docs: { 7001: { rendering: false } }, special: url => (url.includes('/pdf') ? { status: 404 } : undefined) }),
    })
    expect(none.status).toBe(502)
    expect(none.body.error).toBe(NO_PDF_IN_DOCUMENT)
    expect(none.world.uploads).toEqual([])
    expect(none.world.archive[0].pdf_path).toBeNull()
    const other = salesRow({ company_id: OTHER_CO })
    const o = await callFunction({ action: 'pdf', archiveId: other.id }, { archive: [other] })
    expect(o.status).toBe(409)
    expect(o.body.error).toBe(OTHER_COMPANY)
    expect(o.sefCalls).toEqual([])
  })
})

describe('opening-pdfs, issued invoices', () => {
  it('issued invoices linked to the opening balance get their PDF whatever their status; others are left', async () => {
    const inbox = [
      inboxRow(21, { direction: 'sales', sef_status: 'Sent' }),
      inboxRow(22, { direction: 'sales', sef_status: null, imported_invoice_id: OPEN_B, ubl_xml: null }),
      inboxRow(23, { direction: 'sales', imported_invoice_id: NOT_OPENING }),
      inboxRow(24, { direction: 'sales', state: 'pending' }),
      inboxRow(25, { direction: 'sales', company_id: OTHER_CO }),
      inboxRow(26, { direction: 'sales', pdf_path: 'x.pdf' }),
    ]
    const r = await callFunction({ action: 'opening-pdfs' }, {
      inbox, invoices: INVOICES,
      sef: salesSef({ lists: {}, special: url => (url.endsWith('pdf?invoiceId=8022') ? { status: 500 } : undefined) }),
    })
    expect(r.status).toBe(200)
    expect(r.sefCalls.map(c => c.url)).toEqual([
      `${SEF_BASE}/sales-invoice/pdf?invoiceId=8021`,
      `${SEF_BASE}/sales-invoice/pdf?invoiceId=8022`, `${SEF_BASE}/sales-invoice/xml?invoiceId=8022`,
    ])
    expect(r.body).toMatchObject({ saved: 2, skipped_new: 0, failed: 0, remaining: 0, done: true })
    expect(r.world.inbox.find(x => x.sef_invoice_id === 8021)).toMatchObject({ pdf_path: `${COMPANY}/sales/8021.pdf`, pdf_note: NOTE_OPENING_RENDERING })
    const fromDoc = r.world.inbox.find(x => x.sef_invoice_id === 8022)
    expect(fromDoc.pdf_path).toBe(`${COMPANY}/sales/8022.pdf`)
    expect(fromDoc.ubl_xml).toContain('IZ-8022/2026')
    expect(r.world.inbox.find(x => x.sef_invoice_id === 8026).pdf_path).toBe('x.pdf')
  })
})

// ─── index.ts ───────────────────────────────────────────────────────────────

describe('index.ts', () => {
  it('only hands the request to archive.ts, with a timeout on every SEF call', () => {
    expect(INDEX_SOURCE).toContain("import { handleSefArchive, SEF_TIMEOUT_MS } from './archive.ts'")
    expect(INDEX_SOURCE).toContain('AbortSignal.timeout(SEF_TIMEOUT_MS)')
    expect(INDEX_SOURCE).not.toMatch(/purchase-invoice|integration_credentials|\.rpc\(/)
  })

  it('archive.ts imports nothing', () => {
    expect(SOURCE).not.toMatch(/^\s*import\s/m)
  })
})

// ─── Mutations ──────────────────────────────────────────────────────────────

function mutant(edits: [string, string][]): Handler {
  let out = SOURCE
  for (const [from, to] of edits) {
    const hits = out.split(from).length - 1
    if (hits !== 1) throw new Error(`the mutation anchor ${JSON.stringify(from.slice(0, 80))} appears ${hits} times in archive.ts`)
    out = out.replace(from, () => to)
  }
  const js = ts.transpileModule(out, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const exportsObj: any = {}
  // eslint-disable-next-line no-new-func
  new Function('exports', js)(exportsObj)
  return exportsObj.handleSefArchive
}

describe('each guard is what a test above depends on', () => {
  it('the source loads unchanged through the mutation loader', async () => {
    const r = await callFunction(pull(), {}, mutant([]))
    expect(r.status).toBe(200)
  })

  it('without the administrator check a manager pulls', async () => {
    const h = mutant([['if (allowed !== true) return refuse', 'if (false) return refuse']])
    const r = await callFunction(pull(), { token: 'manager-token' }, h)
    expect(r.status).toBe(200)
    expect(r.serviceClients).toBeGreaterThan(0)
  })

  it('without the confirmation check a New invoice is fetched', async () => {
    const h = mutant([['if (body.confirmSeen !== true) {', 'if (false) {']])
    const row = archiveRow({ sef_status: 'New' })
    const r = await callFunction({ action: 'pdf', archiveId: row.id }, { archive: [row] }, h)
    expect(seenNoDocCalls(r)).toBe(1)
  })

  it('R7: without the bookkeeper check a manager turns a New invoice Seen', async () => {
    const h = mutant([['if (!canConfirm) return refuse(403, ONLY_BOOKKEEPERS_OPEN_NEW)', '']])
    const row = archiveRow({ sef_status: 'New' })
    const r = await callFunction({ action: 'pdf', archiveId: row.id, confirmSeen: true }, { archive: [row], token: 'manager-token' }, h)
    expect(seenNoDocCalls(r)).toBe(1)
  })

  it('M3: with the old 100 s budget a fetch starts so late that its timeout passes the deadline', async () => {
    const h = mutant([['deps.now() - startedAt + SEF_TIMEOUT_MS + OPENING_PDFS_UPLOAD_MARGIN_MS > OPENING_PDFS_DEADLINE_MS', 'deps.now() - startedAt > 100_000']])
    const inbox = Array.from({ length: MAX_OPENING_PDFS_PER_CALL }, (_, i) => inboxRow(i + 1))
    const r = await callFunction({ action: 'opening-pdfs' }, { inbox, invoices: INVOICES, clockStepMs: 2000 }, h)
    expect(Math.max(...r.sefCalls.map(c => c.at!)) + SEF_TIMEOUT_MS).toBeGreaterThan(OPENING_PDFS_DEADLINE_MS)
  })

  it('M1: without the second release a failed cursor write leaves the lease held', async () => {
    const h = mutant([['if (first.error) await fenced(', 'if (false) await fenced(']])
    const r = await callFunction(pull(), { runsUpdateError: p => ('month_done' in p ? 'connection lost' : undefined) }, h)
    expect(r.world.runs[0].running_until).not.toBeNull()
  })

  it('without the quiet filter opening-pdfs fetches a New invoice', async () => {
    const h = mutant([['candidates.filter(r => fetchIsQuiet(r.sef_status))', 'candidates']])
    const r = await callFunction({ action: 'opening-pdfs' }, { inbox: [inboxRow(1, { sef_status: 'New' })], invoices: INVOICES }, h)
    expect(seenNoDocCalls(r)).toBe(1)
  })

  it('without the books-start check a pull runs with no books start', async () => {
    const h = mutant([['if (!isIsoDate(start)) return refuse(400, BOOKS_START_MISSING)', ''],
      ['const period = archivePeriod(start)', "const period = archivePeriod(isIsoDate(start) ? start : '2026-11-01')"]])
    const r = await callFunction(pull(), { booksStart: null }, h)
    expect(r.status).toBe(200)
    expect(r.sefCalls.length).toBe(1)
  })

  it('without the fence a pass that lost its lease overwrites the cursor', async () => {
    const h = mutant([[".eq('company_id', companyId).eq('direction', direction).eq('running_until', lease)", ".eq('company_id', companyId).eq('direction', direction)"]])
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-09-01', finished_at: null, running_until: null, inserted: 0, refreshed: 0, skipped_in_inbox: 0 }]
    const r = await callFunction(pull(), { runs, duringLink: w => { w.runs[0].running_until = new Date(T0 + 999_000).toISOString() } }, h)
    expect(r.world.runs[0].month_done).toBe('2026-10-01')
  })

  it('without the lease condition a held run is read twice', async () => {
    const h = mutant([['.or(`running_until.is.null,running_until.lt."${nowIso}"`)', '']])
    const runs = [{ company_id: COMPANY, direction: 'purchase', period_from: '2026-01-01', period_to: '2026-10-31', month_done: '2026-03-01', finished_at: null, running_until: new Date(T0 + 60_000).toISOString(), inserted: 0, refreshed: 0, skipped_in_inbox: 0 }]
    const r = await callFunction(pull(), { runs }, h)
    expect(r.status).toBe(200)
    expect(r.sefCalls).toHaveLength(1)
  })

  it('with the service client built before the gate, a refused manager has caused one', async () => {
    const h = mutant([["const predicate = action === 'pdf'", "serviceClient(deps, url, serviceKey)\n  const predicate = action === 'pdf'"]])
    const r = await callFunction(pull(), { token: 'manager-token' }, h)
    expect(r.status).toBe(403)
    expect(r.serviceClients).toBe(1)
  })

  it('sales: without the voided statuses a Storno invoice never reaches the archive', async () => {
    const h = mutant([['[...SALES_PULLED_STATUSES, ...SALES_VOIDED_STATUSES]', '[...SALES_PULLED_STATUSES]']])
    const r = await callFunction(pull('sales'), { sef: salesSef({ lists: { Sent: [601], Storno: [603] } }) }, h)
    expect(listCalls(r).some(c => c.url.includes('status=Storno'))).toBe(false)
    expect(salesArchive(r).map(a => a.sef_invoice_id)).toEqual([601])
  })

  it('sales: without the cap one call fetches more than 40', async () => {
    const h = mutant([['pending.slice(0, MAX_NEW_SALES_PER_CALL)', 'pending']])
    const r = await callFunction(pull('sales'), { sef: salesSef({ lists: { Sent: range(1001, 45) } }) }, h)
    expect(statusCalls(r).length).toBeGreaterThan(MAX_NEW_SALES_PER_CALL)
  })

  it('sales: without the inbox check an id the inbox has is asked about', async () => {
    const h = mutant([['if (inInbox.has(id)) { skippedInInbox++; continue }', '']])
    const r = await callFunction(pull('sales'), { inbox: [{ company_id: COMPANY, direction: 'sales', sef_invoice_id: 601 }], sef: salesSef({ lists: { Sent: [601] } }) }, h)
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual([601])
  })

  it('sales: without the archive check a finished id is fetched again on resume', async () => {
    const h = mutant([['if (archived.get(id) === true) {', 'if (false) {']])
    const archive = [{ company_id: COMPANY, direction: 'sales', sef_invoice_id: 1040, ubl_fetched_at: '2026-11-29T08:00:00Z' }]
    const r = await callFunction(pull('sales'), { runs: [salesRun({ pending_ids: [1040, 1041] })], archive, sef: salesSef({ lists: {} }) }, h)
    expect(statusCalls(r).map(c => idOf(c.url))).toEqual([1040, 1041])
  })

  it('sales: without the clock a SEF call starts so late its timeout passes the deadline', async () => {
    const h = mutant([['const roomFor = (waitMs: number) =>\n    !budget ||', 'const roomFor = (waitMs: number) =>\n    true ||']])
    const r = await callFunction(pull('sales'), { clockStepMs: 500, sef: salesSef({ lists: { Sent: range(1001, 40) } }) }, h)
    expect(Math.max(...r.sefCalls.map(c => c.at!)) + SEF_TIMEOUT_MS + SALES_WRITE_MARGIN_MS).toBeGreaterThan(SALES_DEADLINE_MS + 1_500)
  })

  it('sales: without the 429 retry the first 429 stops the pass', async () => {
    const h = mutant([['if (budget && attempt < MAX_RATE_RETRIES) {', 'if (false) {']])
    let refusals = 0
    const r = await callFunction(pull('sales'), {
      sef: salesSef({ lists: { Sent: [601] }, special: url => (url.endsWith('/sales-invoice?invoiceId=601') && refusals++ < 2 ? { status: 429 } : undefined) }),
    }, h)
    expect(r.status).toBe(429)
  })

  it('sales: without the fence a pass that lost its lease overwrites pending_ids', async () => {
    const h = mutant([[".eq('company_id', companyId).eq('direction', direction).eq('running_until', lease)", ".eq('company_id', companyId).eq('direction', direction)"]])
    const r = await callFunction(pull('sales'), {
      runs: [salesRun({ pending_ids: [1041, 1042] })], sef: salesSef({ lists: {} }),
      duringLink: w => { w.runs[0].running_until = new Date(T0 + 999_000).toISOString() },
    }, h)
    expect(r.world.runs[0].pending_ids).toEqual([])
  })

  it('I1: without the transient check a 503 stores the invoice half-known and the pass goes on', async () => {
    const h = mutant([['if (isTransient(e)) {', 'if (false) {']])
    const r = await callFunction(pull('sales'), {
      sef: salesSef({ lists: { Sent: [601, 602] }, special: url => (url.endsWith('/sales-invoice?invoiceId=601') ? { status: 503 } : undefined) }),
    }, h)
    expect(r.status).toBe(200)
    expect(r.world.runs[0].pending_ids).toEqual([])
  })

  it('M1: without the voided preference the first list wins', async () => {
    const h = mutant([[' || (SALES_VOIDED_STATUSES as readonly string[]).includes(status)', '']])
    const archive = [{ company_id: COMPANY, direction: 'sales', sef_invoice_id: 701, sef_status: 'Sent', ubl_fetched_at: '2026-11-28T10:00:00Z' }]
    const r = await callFunction(pull('sales'), { archive, sef: salesSef({ lists: { Sent: [701], Storno: [701] } }) }, h)
    expect(r.rpcCalls.find(c => c.name === 'sef_archive_upsert')!.args.p_rows[0].sef_status).toBe('Sent')
  })
})
