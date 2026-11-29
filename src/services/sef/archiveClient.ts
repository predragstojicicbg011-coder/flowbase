// The browser's side of the SEF archive (Settings → SEF): books start, the
// archive pull, the opening-balance proposals and the archive's PIBs that no
// partner has.
//
// The database does the deciding:
//   * `books_start()` / `set_books_start(date)` (migration 20261130090000):
//     every member reads it, only the administrator sets it;
//   * `sef_archive` / `sef_archive_runs` are read under RLS (company access);
//     nothing here writes them;
//   * `sef_archive_decide(archive, invoice, accept)` is administrator only;
//   * `sef_archive_unmatched_partners()` is invoker, so RLS applies.
// The edge function `sef-archive` (supabase/functions/sef-archive) pulls one
// step per call and answers with a Serbian sentence either way; its refusals
// are shown word for word, never replaced by a guess (a 401 there is SEF's
// refusal of the key, not "sign in again").

export type ArchiveDirection = 'purchase' | 'sales'

export interface ArchiveClientLike {
  rpc: (fn: string, args?: Record<string, any>) => PromiseLike<{ data: any; error: any }>
  from: (table: string) => any
  functions: {
    invoke: (name: string, options: { body: Record<string, any> }) => Promise<{ data: any; error: any }>
  }
}

// ── The period (mirrors archivePeriod / periodLabel in sef-archive/archive.ts) ──

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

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

/** dd.mm.yyyy */
export const srDate = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
/** mm.yyyy */
export const srMonth = (iso: string) => `${iso.slice(5, 7)}.${iso.slice(0, 4)}`

export interface ArchivePeriod { from: string; to: string }

/** 1 January of the books-start year to the day before books start; null for no (valid) books start. */
export function archivePeriod(booksStart: string | null): ArchivePeriod | null {
  if (!isIsoDate(booksStart)) return null
  return { from: `${booksStart.slice(0, 4)}-01-01`, to: addDays(booksStart, -1) }
}

/** Books start on 1 January: nothing before it in that year. */
export const periodIsEmpty = (p: ArchivePeriod) => p.from > p.to

/** "od 01.01. do 31.10.2026" */
export const periodLabel = (p: ArchivePeriod) => `od ${srDate(p.from).slice(0, 6)} do ${srDate(p.to)}`

/** "Povuci fakture od 01.01. do 31.10.2026"; null when there is nothing to pull. */
export function pullButtonLabel(booksStart: string | null): string | null {
  const p = archivePeriod(booksStart)
  if (!p || periodIsEmpty(p)) return null
  return `Povuci fakture ${periodLabel(p)}`
}

/** The first day of every month of the period, in order. */
export function periodMonths(p: ArchivePeriod): string[] {
  const out: string[] = []
  if (periodIsEmpty(p)) return out
  let y = +p.from.slice(0, 4)
  let m = +p.from.slice(5, 7)
  for (;;) {
    const first = `${y}-${String(m).padStart(2, '0')}-01`
    if (first > p.to) break
    out.push(first)
    m += 1
    if (m > 12) { m = 1; y += 1 }
  }
  return out
}

// ── Books start ─────────────────────────────────────────────────────────────

export const PERIOD_EMPTY_TEXT =
  'Početak knjiga je 1. januar, pa u toj godini pre njega nema faktura za arhivu.'

export async function loadBooksStart(client: ArchiveClientLike): Promise<string | null> {
  const { data, error } = await client.rpc('books_start')
  if (error) throw new Error(`Početak knjiga nije mogao da se pročita: ${error.message}`)
  const v = Array.isArray(data) ? data[0] : data
  return isIsoDate(v) ? v : (typeof v === 'string' && isIsoDate(v.slice(0, 10)) ? v.slice(0, 10) : null)
}

export async function saveBooksStart(
  client: ArchiveClientLike, date: string | null,
): Promise<{ ok: boolean; message: string | null }> {
  if (date !== null && !isIsoDate(date)) return { ok: false, message: 'Upišite ceo datum početka knjiga.' }
  try {
    const { error } = await client.rpc('set_books_start', { p_date: date })
    if (error) return { ok: false, message: error.message || 'Početak knjiga nije sačuvan.' }
    return { ok: true, message: null }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}

// ── The function's answers ─────────────────────────────────────────────────

/** The body of a non-2xx answer, read once (a Response body can be read only once). */
async function failureBody(err: any): Promise<{ status: number | null; body: any }> {
  const ctx = err?.context
  const status: number | null = typeof ctx?.status === 'number' ? ctx.status : null
  let body: any = null
  try { body = await ctx?.json?.() } catch { body = null }
  return { status, body }
}

const num = (v: any): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: any): string | null => (typeof v === 'string' && v ? v : null)

/** A call that got no answer of the function's own (network, gateway): no technical names. */
export const SERVER_SILENT = 'Server nije odgovorio. Pokušajte ponovo.'

export interface PassCounts {
  inserted: number
  refreshed: number
  skippedInInbox: number
  linked: number
  proposals: number
}

export type PassResult =
  | {
      ok: true
      done: boolean
      /** 'YYYY-MM' this pass read, or null. */
      month: string | null
      message: string
      counts: PassCounts
      /** The run so far, as the function keeps it. */
      totals: { inserted: number; refreshed: number; skippedInInbox: number } | null
      /** Sales: ids of the month still to fetch after this call; purchase: 0. */
      remaining: number
      /** False when another pass took the run over: nothing was written to the cursor. */
      cursorKept: boolean
    }
  | {
      ok: false
      /** HTTP status of the answer, null when there was none. */
      status: number | null
      /** The function's own sentence, shown as is. */
      error: string
      /** 409: another pass holds the run. */
      busy: boolean
      /** The progress line of what was saved before the stop, when the answer carries one. */
      message: string | null
      month: string | null
    }

function readCounts(d: any): PassCounts {
  return {
    inserted: num(d?.inserted),
    refreshed: num(d?.refreshed),
    skippedInInbox: num(d?.skipped_in_inbox),
    linked: num(d?.linked),
    proposals: num(d?.proposals),
  }
}

/** One call of `pull`: one month of purchase, or one step of one month of sales. */
export async function runArchivePass(client: ArchiveClientLike, direction: ArchiveDirection): Promise<PassResult> {
  let data: any, error: any
  try {
    ({ data, error } = await client.functions.invoke('sef-archive', { body: { action: 'pull', direction } }))
  } catch (e) {
    return { ok: false, status: null, error: SERVER_SILENT, busy: false, message: null, month: null }
  }
  if (error) {
    const { status, body } = await failureBody(error)
    return {
      ok: false,
      status,
      error: str(body?.error) || SERVER_SILENT,
      busy: status === 409,
      message: str(body?.message),
      month: str(body?.month),
    }
  }
  if (!data || typeof data !== 'object' || typeof data.done !== 'boolean') {
    return { ok: false, status: null, error: str(data?.error) || SERVER_SILENT, busy: false, message: null, month: null }
  }
  const t = data.totals
  return {
    ok: true,
    done: data.done === true,
    month: str(data.month),
    message: str(data.message) || '',
    counts: readCounts(data),
    totals: t && typeof t === 'object'
      ? { inserted: num(t.inserted), refreshed: num(t.refreshed), skippedInInbox: num(t.skipped_in_inbox) }
      : null,
    remaining: num(data.remaining),
    cursorKept: data.cursor_kept !== false,
  }
}

export type OpeningPdfsResult =
  | { ok: true; saved: number; failed: number; skippedNew: number; remaining: number; done: boolean; message: string }
  | { ok: false; status: number | null; error: string }

/** One call of `opening-pdfs`. Call again only while `!done && saved > 0`. */
export async function runOpeningPdfs(client: ArchiveClientLike): Promise<OpeningPdfsResult> {
  let data: any, error: any
  try {
    ({ data, error } = await client.functions.invoke('sef-archive', { body: { action: 'opening-pdfs' } }))
  } catch (e) {
    return { ok: false, status: null, error: SERVER_SILENT }
  }
  if (error) {
    const { status, body } = await failureBody(error)
    return { ok: false, status, error: str(body?.error) || SERVER_SILENT }
  }
  if (!data || typeof data !== 'object' || typeof data.done !== 'boolean') {
    return { ok: false, status: null, error: str(data?.error) || SERVER_SILENT }
  }
  return {
    ok: true,
    saved: num(data.saved),
    failed: num(data.failed),
    skippedNew: num(data.skipped_new),
    remaining: num(data.remaining),
    done: data.done === true,
    message: str(data.message) || str(data.error) || '',
  }
}

// ── An archive invoice's PDF, on a click (partner card) ────────────────────

/** Word for word the function's CONFIRM_SEEN: shown when its answer carries no sentence of its own. */
export const CONFIRM_SEEN_TEXT = 'SEF će ovu fakturu označiti kao viđenu. Nastaviti?'

export type ArchivePdfResult =
  /** The PDF is in storage (bucket sef-pdf) at this path; the caller signs it. */
  | { kind: 'path'; path: string }
  /**
   * A received invoice still New (or of unknown status) on SEF: a fetch would
   * mark it Seen. `message` is the function's sentence; offer the confirm only
   * when `canConfirm` (someone who keeps the books), otherwise it is the reason.
   */
  | { kind: 'confirm'; canConfirm: boolean; message: string | null }
  /** A refusal, shown as is (SEF's 401/403/429 are passed through: never "sign in again"). */
  | { kind: 'error'; status: number | null; error: string }

/** One call of `pdf`. `confirmSeen` only after the person said yes to the confirm. */
export async function requestArchivePdf(
  client: ArchiveClientLike, archiveId: string, confirmSeen = false,
): Promise<ArchivePdfResult> {
  let data: any, error: any
  try {
    ({ data, error } = await client.functions.invoke('sef-archive', {
      body: { action: 'pdf', archiveId, ...(confirmSeen ? { confirmSeen: true } : {}) },
    }))
  } catch (e) {
    return { kind: 'error', status: null, error: SERVER_SILENT }
  }
  if (error) {
    const { status, body } = await failureBody(error)
    return { kind: 'error', status, error: str(body?.error) || SERVER_SILENT }
  }
  if (data && typeof data === 'object' && data.needsConfirm === true) {
    return { kind: 'confirm', canConfirm: data.canConfirm !== false, message: str(data.message) }
  }
  if (data && typeof data === 'object' && str(data.path)) return { kind: 'path', path: data.path }
  return { kind: 'error', status: null, error: str(data?.error) || SERVER_SILENT }
}

// ── Where the pull stands (sef_archive_runs, read under RLS) ───────────────

export interface ArchiveRunState {
  direction: ArchiveDirection
  /** The first day of the last month read to the end, or null. */
  monthDone: string | null
  finished: boolean
}

/**
 * The company the SEF key belongs to: `sef_key_status().company_id`, which
 * is the active key's `extra.company_id`, the same value `sef-archive` files
 * the archive and its runs under. Null when no key is set or it cannot be read.
 */
export async function loadKeyCompany(client: ArchiveClientLike): Promise<string | null> {
  try {
    const { data, error } = await client.rpc('sef_key_status')
    if (error) return null
    const r: any = Array.isArray(data) ? data[0] : data
    return r && r.configured === true && typeof r.company_id === 'string' && r.company_id ? r.company_id : null
  } catch {
    return null
  }
}

/**
 * Where each direction stands for THIS period, for the key's company when it
 * is known. A run of another period (books start moved) counts as not
 * started: the function resets it. With the company unknown and several rows
 * of one direction, the latest one counts.
 */
export async function loadRunStates(
  client: ArchiveClientLike, period: ArchivePeriod, companyId: string | null = null,
): Promise<Record<ArchiveDirection, ArchiveRunState>> {
  const empty = (direction: ArchiveDirection): ArchiveRunState => ({ direction, monthDone: null, finished: false })
  const out: Record<ArchiveDirection, ArchiveRunState> = { purchase: empty('purchase'), sales: empty('sales') }
  let q = client.from('sef_archive_runs')
    .select('company_id, direction, period_from, period_to, month_done, finished_at, updated_at')
  if (companyId) q = q.eq('company_id', companyId)
  const { data, error } = await q.order('updated_at', { ascending: false })
  if (error) throw new Error(`Stanje povlačenja nije moglo da se pročita: ${error.message}`)
  const seen = new Set<string>()
  for (const r of (data || []) as any[]) {
    const dir = r.direction as ArchiveDirection
    if ((dir !== 'purchase' && dir !== 'sales') || seen.has(dir)) continue
    seen.add(dir)
    if (r.period_from !== period.from || r.period_to !== period.to) continue
    out[dir] = {
      direction: dir,
      monthDone: isIsoDate(r.month_done) ? r.month_done : null,
      finished: !!r.finished_at,
    }
  }
  return out
}

// ── Proposals ──────────────────────────────────────────────────────────────

export interface OpeningCandidate {
  id: string
  invoiceNumber: string | null
  invoiceDate: string | null
  amount: number | null
  currency: string | null
  partnerName: string | null
  /** False when the caller cannot see the invoice (deleted, or no access). */
  found: boolean
}

export interface OpeningProposal {
  archiveId: string
  direction: ArchiveDirection
  sefInvoiceId: number | null
  documentNumber: string | null
  documentType: string | null
  partnerName: string | null
  partnerVatNumber: string | null
  issueDate: string | null
  amount: number | null
  currency: string | null
  sefStatus: string | null
  candidates: OpeningCandidate[]
}

const numOrNull = (v: any): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** Archive rows that carry proposals, each with its candidate opening invoices. */
export async function loadProposals(client: ArchiveClientLike): Promise<OpeningProposal[]> {
  const { data, error } = await client.from('sef_archive')
    .select('id, direction, sef_invoice_id, document_number, document_type, partner_name, partner_vat_number, issue_date, amount, currency, sef_status, proposal_invoice_ids')
    .neq('proposal_invoice_ids', '{}')
    .order('issue_date', { ascending: true })
  if (error) throw new Error(`Predlozi nisu mogli da se učitaju: ${error.message}`)
  const rows = ((data || []) as any[]).filter(r => Array.isArray(r.proposal_invoice_ids) && r.proposal_invoice_ids.length > 0)
  const ids = Array.from(new Set(rows.flatMap(r => r.proposal_invoice_ids as string[])))
  const invoices = new Map<string, any>()
  if (ids.length > 0) {
    const { data: inv, error: invErr } = await client.from('invoices')
      .select('id, invoice_number, invoice_date, amount, currency, partners(name)')
      .in('id', ids)
    if (invErr) throw new Error(`Fakture iz početnog stanja nisu mogle da se učitaju: ${invErr.message}`)
    for (const i of (inv || []) as any[]) invoices.set(i.id, i)
  }
  return rows.map(r => ({
    archiveId: r.id,
    direction: r.direction === 'sales' ? 'sales' : 'purchase',
    sefInvoiceId: numOrNull(r.sef_invoice_id),
    documentNumber: str(r.document_number),
    documentType: str(r.document_type),
    partnerName: str(r.partner_name),
    partnerVatNumber: str(r.partner_vat_number),
    issueDate: str(r.issue_date),
    amount: numOrNull(r.amount),
    currency: str(r.currency),
    sefStatus: str(r.sef_status),
    candidates: (r.proposal_invoice_ids as string[]).map(id => {
      const i = invoices.get(id)
      return {
        id,
        invoiceNumber: str(i?.invoice_number),
        invoiceDate: str(i?.invoice_date),
        amount: numOrNull(i?.amount),
        currency: str(i?.currency),
        partnerName: str(i?.partners?.name),
        found: !!i,
      }
    }),
  }))
}

/** Accept (link) or reject one proposal. The database checks the administrator and re-checks the match. */
export async function decideProposal(
  client: ArchiveClientLike, archiveId: string, invoiceId: string, accept: boolean,
): Promise<{ ok: boolean; message: string | null }> {
  try {
    const { error } = await client.rpc('sef_archive_decide', {
      p_archive_id: archiveId, p_invoice_id: invoiceId, p_accept: accept,
    })
    if (error) return { ok: false, message: error.message || 'Odluka nije upisana.' }
    return { ok: true, message: null }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) }
  }
}

// ── PIBs without a partner ─────────────────────────────────────────────────

export interface UnmatchedPartner {
  direction: ArchiveDirection
  /** Digits only; null for archive rows with no PIB at all. */
  vatNumber: string | null
  name: string | null
  invoices: number
}

export async function loadUnmatched(client: ArchiveClientLike): Promise<UnmatchedPartner[]> {
  const { data, error } = await client.rpc('sef_archive_unmatched_partners')
  if (error) throw new Error(`Spisak nije mogao da se učita: ${error.message}`)
  return ((data || []) as any[]).map(r => ({
    direction: r.direction === 'sales' ? 'sales' : 'purchase',
    vatNumber: str(r.partner_vat_number),
    name: str(r.partner_name),
    invoices: num(Number(r.invoices)),
  }))
}
