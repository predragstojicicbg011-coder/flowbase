// ─── The NBS account register, read ─────────────────────────────────────────
//
// Jedinstveni registar računa (NBS): the public search of residents' current
// accounts. A plain GET by registration number (matični broj), by tax number
// (PIB) or by one account answers with an HTML table, one row per account,
// the company repeated on each row: name, PIB, address, place, municipality,
// activity, bank, account, status, whether it can be blocked, the date it was
// opened. No login, no token, no AI.
//
// The search form, read from the register's empty search page (2026-11-29),
// has the fields BankCode, AccountNumber and ControlNumber (an account in its
// three parts), CompanyNationalCode (MB), CompanyTaxCode (PIB), CompanyName
// and City, and says that an account, an MB, a PIB or a name must be given.
//
// Pure functions, no Deno APIs, so the app's tests can read them too.

export const REGISTER_ORIGIN = 'https://webappcenter.nbs.rs'
const REGISTER_PATH = '/PnWebApp/CompanyAccount/CompanyAccountResident'
export const PAGE_SIZE = 50

/** What the register is searched by: one of the three, never more. */
export type RegisterQuery = { mb: string } | { pib: string } | { account: string }

/**
 * An account as the register writes it („160-0000000000002-22“), from any
 * written form: with or without dashes, without the middle part's leading
 * zeros, as a Serbian IBAN. Null when it is not a Serbian account.
 */
export function registerAccount(written: string): string | null {
  let raw = String(written ?? '').trim().replace(/\s/g, '')
  if (/^RS\d{2}/i.test(raw)) raw = raw.slice(4)
  if (!raw || /[^\d-]/.test(raw)) return null
  const parts = raw.split('-').filter(Boolean)
  let d: string
  if (parts.length === 3) {
    if (parts[0].length > 3 || parts[1].length > 13 || parts[2].length > 2) return null
    d = parts[0].padStart(3, '0') + parts[1].padStart(13, '0') + parts[2].padStart(2, '0')
  } else {
    const digits = parts.join('')
    if (digits.length === 18) d = digits
    else if (digits.length >= 10 && digits.length < 18) d = digits.slice(0, 3) + digits.slice(3, -2).padStart(13, '0') + digits.slice(-2)
    else return null
  }
  return `${d.slice(0, 3)}-${d.slice(3, 16)}-${d.slice(16)}`
}

/** The query a request body asks for, or why it cannot be asked. An account wins over a PIB, a PIB over an MB. */
export function queryFromBody(body: any): { query: RegisterQuery } | { error: string } {
  const given = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== ''
  if (given(body?.account)) {
    const account = registerAccount(String(body.account))
    return account ? { query: { account } } : { error: 'Broj računa nije ispravan: potrebno je 18 cifara (banka-broj-kontrolni broj).' }
  }
  if (given(body?.pib)) {
    const pib = String(body.pib).replace(/\D/g, '')
    return pib.length === 9 ? { query: { pib } } : { error: 'PIB ima 9 cifara.' }
  }
  const mb = String(body?.mb ?? '').replace(/\D/g, '')
  return mb.length === 8 ? { query: { mb } } : { error: 'Matični broj ima 8 cifara.' }
}

/** Dinar current accounts (TypeID 1) of one registration number, PIB or account, one page. */
export function registerSearchUrl(query: RegisterQuery, page = 1): string {
  const by: Record<string, string> =
    'account' in query
      ? { BankCode: query.account.slice(0, 3), AccountNumber: query.account.slice(4, 17), ControlNumber: query.account.slice(18) }
      : 'pib' in query ? { CompanyTaxCode: query.pib } : { CompanyNationalCode: query.mb }
  const q = new URLSearchParams({
    isSearchExecuted: 'true', ...by, TypeID: '1', OrderBy: '',
    'Pagging.CurrentPage': String(page), 'Pagging.PageSize': String(PAGE_SIZE),
  })
  return `${REGISTER_ORIGIN}${REGISTER_PATH}?${q.toString()}`
}

/** What the answer says when the register has nobody for the query. */
export function notFoundMessage(query: RegisterQuery): string {
  if ('account' in query) return 'U registru NBS nema dinarskog računa sa tim brojem.'
  if ('pib' in query) return 'U registru NBS nema firme sa tim PIB-om.'
  return 'U registru NBS nema firme sa tim matičnim brojem.'
}

export interface RegisterRow {
  name: string
  mb: string
  pib: string
  address: string
  city: string
  municipality: string
  activity: string
  bankName: string
  account: string
  /** As the register writes it: "Укључен" is open. */
  status: string
  blockable: string
  /** ISO date, or '' when unreadable. */
  opened: string
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** A cell's text: tags out, entities decoded, whitespace folded. */
function text(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
      e[0] === '#'
        ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
        : ENTITIES[e.toLowerCase()] ?? m)
    .replace(/\s+/g, ' ')
    .trim()
}

/** "29.7.2003." → "2003-07-29". */
function isoDate(s: string): string {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\.?$/.exec(s.trim())
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : ''
}

const FIELD: Record<string, keyof RegisterRow> = {
  'Назив корисника рачуна': 'name',
  'Матични број': 'mb',
  'Порески број': 'pib',
  'Адреса': 'address',
  'Место': 'city',
  'Општина': 'municipality',
  'Делатност': 'activity',
  'Банка': 'bankName',
  'Рачун': 'account',
  'Статус': 'status',
  'Подлеже/не подлеже блокади': 'blockable',
  'Датум отварања': 'opened',
}

/** The account rows of one page and the register's total, by each cell's data-title. */
export function parseRegisterPage(html: string): { rows: RegisterRow[]; total: number } {
  const body = /<tbody[^>]*>([\s\S]*?)<\/tbody>/i.exec(html)?.[1] ?? ''
  const rows: RegisterRow[] = []
  for (const tr of body.match(/<tr[\s>][\s\S]*?<\/tr>/gi) ?? []) {
    const row: RegisterRow = {
      name: '', mb: '', pib: '', address: '', city: '', municipality: '', activity: '',
      bankName: '', account: '', status: '', blockable: '', opened: '',
    }
    for (const td of tr.matchAll(/<td\b[^>]*data-title="([^"]*)"[^>]*>([\s\S]*?)<\/td>/gi)) {
      const key = FIELD[text(td[1])]
      if (key) row[key] = text(td[2])
    }
    row.opened = isoDate(row.opened)
    if (row.account) rows.push(row)
  }
  const total = Number(/Укупан број резултата:\s*(\d+)/.exec(text(html))?.[1] ?? rows.length)
  return { rows, total }
}

export interface RegisterCompany {
  name: string
  mb: string
  pib: string
  address: string
  city: string
  municipality: string
  activity: string
  /** Open accounts only, newest first. */
  accounts: { account: string; bankName: string; opened: string; dedicated: boolean }[]
}

const isOpen = (r: RegisterRow) => /укључен/i.test(r.status)

/** A dedicated account (namenski račun): the register lists it as not subject to blocking. */
export const isDedicatedRow = (r: RegisterRow): boolean => /не\s*подлеже/i.test(r.blockable)

/**
 * The company the rows describe. Its name and address as on the newest open
 * account: older accounts keep the name the company had when they were opened.
 */
export function companyFromRows(rows: RegisterRow[]): RegisterCompany | null {
  if (rows.length === 0) return null
  const open = rows.filter(isOpen).sort((a, b) => b.opened.localeCompare(a.opened))
  const head = open[0] ?? rows.slice().sort((a, b) => b.opened.localeCompare(a.opened))[0]
  return {
    name: head.name, mb: head.mb, pib: head.pib, address: head.address, city: head.city,
    municipality: head.municipality, activity: head.activity,
    accounts: open.map(r => ({ account: r.account, bankName: r.bankName, opened: r.opened, dedicated: isDedicatedRow(r) })),
  }
}

/** The register answered with an HTTP error. */
export class RegisterHttpError extends Error {
  status: number
  constructor(status: number) {
    super(`Registar NBS je odgovorio ${status}.`)
    this.status = status
  }
}

/** One page of the register as HTML; throws RegisterHttpError when the register refuses. */
export type FetchPage = (url: string) => Promise<string>

/** The register is asked no more often than this, also within one lookup (extra pages, the second search by account). */
export const REGISTER_REQUEST_GAP_MS = 1000

/** `fetchPage` with `wait` before every request but the first. */
export function spacedPages(fetchPage: FetchPage, wait: () => Promise<void>): FetchPage {
  let first = true
  return async (url: string) => {
    if (!first) await wait()
    first = false
    return fetchPage(url)
  }
}

/** Every row the register has for the query, page by page, at most `maxPages` pages. */
export async function readRegister(query: RegisterQuery, fetchPage: FetchPage, maxPages: number): Promise<RegisterRow[]> {
  const rows: RegisterRow[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= maxPages; page++) {
    const parsed = parseRegisterPage(await fetchPage(registerSearchUrl(query, page)))
    const fresh = parsed.rows.filter(r => !seen.has(r.account))
    fresh.forEach(r => { seen.add(r.account); rows.push(r) })
    if (fresh.length === 0 || rows.length >= parsed.total) break
  }
  return rows
}

/**
 * The company a query names, with all its open accounts.
 *
 * A search by account finds that one account; the company's other accounts
 * are then read by the matični broj its row carries. A search by PIB or MB
 * already lists them all.
 */
export async function lookupCompany(
  query: RegisterQuery, fetchPage: FetchPage, maxPages: number, wait: () => Promise<void> = async () => {},
): Promise<RegisterCompany | null> {
  const spaced = spacedPages(fetchPage, wait)
  let rows = await readRegister(query, spaced, maxPages)
  if ('account' in query) {
    const mb = rows.find(r => /^\d{8}$/.test(r.mb))?.mb
    if (mb) {
      const all = await readRegister({ mb }, spaced, maxPages)
      if (all.length > 0) rows = all
    }
  }
  return companyFromRows(rows)
}
