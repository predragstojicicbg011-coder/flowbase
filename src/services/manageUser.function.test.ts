import fs from 'fs'
import path from 'path'
import ts from 'typescript'
import {
  handleManageUser, USER_ROLES, NOT_SIGNED_IN, ONLY_ADMINISTRATOR, FN_VERSION, sameUser,
} from '../../supabase/functions/manage-user/manageUser'

/**
 * The `manage-user` edge function, run against a fake Supabase.
 *
 * The function's whole logic is `manageUser.ts`, which imports nothing, so it
 * is imported here as it is (the way nbsRegister and sefSales are tested), and
 * `index.ts` only hands it the request, the environment and `createClient`.
 *
 * WHAT THE FAKE MODELS:
 *   * `createClient` is RECORDED with the key it was given, so "a manager is
 *     refused" is a statement about whether a service-role client was ever
 *     built, not only about a status code.
 *   * `auth.admin.*` answers `User not allowed` on anything but the service
 *     key, as the real API does to the anon key.
 *   * writes to `profiles` are refused on anything but the service key,
 *     because 20261129090000 revokes them from `authenticated`.
 *   * `rpc()` answers from the TOKEN THE CLIENT CARRIES: a client with no
 *     caller token gets `false`, because `auth.uid()` is null there.
 *   * `ilike` is a real LIKE: `%` and `_` are wildcards.
 *   * `select('id, role')` returns only those columns, and `.eq('id', …)`
 *     matches a uuid the way Postgres does (case, braces, hyphens).
 *
 * The last describe applies mutations to the real source and shows each one
 * producing the behaviour a test above forbids, so no test here is one that
 * cannot fail for the thing it names.
 */

const SOURCE_PATH = path.join(__dirname, '../../supabase/functions/manage-user/manageUser.ts')
const SOURCE = fs.readFileSync(SOURCE_PATH, 'utf8')
const INDEX_SOURCE = fs.readFileSync(path.join(__dirname, '../../supabase/functions/manage-user/index.ts'), 'utf8')

const URL_ = 'http://db'
const ANON_KEY = 'anon-key'
const SERVICE_KEY = 'service-key'

type Handler = typeof handleManageUser

/** One anchored substitution per edit; exactly one occurrence or the test errors. */
function mutate(source: string, edits: [string, string][]): string {
  let out = source
  for (const [from, to] of edits) {
    const hits = out.split(from).length - 1
    if (hits !== 1) {
      throw new Error(`the mutation anchor ${JSON.stringify(from.slice(0, 80))} appears ${hits} times in manageUser.ts`)
    }
    out = out.replace(from, () => to)
  }
  return out
}

/** The real source with the edits applied, compiled and loaded. */
function mutant(edits: [string, string][]): Handler {
  const js = ts.transpileModule(mutate(SOURCE, edits), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const exportsObj: any = {}
  // eslint-disable-next-line no-new-func
  new Function('exports', js)(exportsObj)
  return exportsObj.handleManageUser
}

interface Caller { id: string; role: string }

interface Stubs {
  callers?: Record<string, Caller>
  /** The token sent; `null` sends no Authorization header. */
  token?: string | null
  /** The Authorization header exactly as written, in place of `token`. */
  rawAuthorization?: string
  profiles?: { id: string; email?: string | null; role?: string }[]
  companies?: { id: string }[]
  rpcError?: string
  rpcAnswer?: unknown
  companiesReadError?: string
  profilesReadError?: string
  administratorsReadError?: string
  inviteError?: string
  inviteReturnsNoUser?: boolean
  profileWriteError?: string
  profileDeleteError?: string
  deleteUserError?: string
  updateError?: string
  unreadableBody?: boolean
  method?: string
  missingEnv?: string[]
}

interface Run {
  status: number
  body: any
  clients: { key: string; token: string | null }[]
  serviceClients: number
  rpcCalls: { name: string; key: string; token: string | null; serviceClientsBefore: number }[]
  getUserCalls: { jwt: string; key: string }[]
  invites: { email: string; options: any }[]
  upserts: { row: any; options: any }[]
  updates: { patch: any; filters: any[] }[]
  companyReads: number
  order: string[]
}

function likeMatches(pattern: string, value: string): boolean {
  const re = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')
  return new RegExp(`^${re}$`, 'i').test(value)
}

const DEFAULT_CALLERS: Record<string, Caller> = {
  'admin-token': { id: 'u-admin', role: 'administrator' },
  'owner-token': { id: 'u-owner', role: 'owner' },
  'manager-token': { id: 'u-manager', role: 'manager' },
  'assistant-token': { id: 'u-assistant', role: 'administrative_assistant' },
}

async function callFunction(body: unknown, stubs: Stubs = {}, handler: Handler = handleManageUser): Promise<Run> {
  const callers = stubs.callers ?? DEFAULT_CALLERS
  const profiles = stubs.profiles ?? [{ id: 'u-admin', email: 'admin@primer.rs', role: 'administrator' }]
  const companies = stubs.companies ?? [{ id: 'c1' }, { id: 'c2' }]
  const token = stubs.token === undefined ? 'admin-token' : stubs.token
  const run: Run = {
    status: 0, body: null, clients: [], serviceClients: 0, rpcCalls: [], getUserCalls: [],
    invites: [], upserts: [], updates: [], companyReads: 0, order: [],
  }

  const makeClient = (_url: string, key: string, options: any) => {
    const header: string | undefined = options?.global?.headers?.Authorization
    const clientToken = typeof header === 'string' ? header.replace(/^Bearer\s+/i, '') : null
    const isService = key === SERVICE_KEY
    run.clients.push({ key, token: clientToken })
    if (isService) run.serviceClients++

    const from = (table: string) => {
      const st: { op: string; payload: any; options: any; filters: any[]; columns: string | null } =
        { op: 'select', payload: null, options: null, filters: [], columns: null }
      const rows = (): any[] => (table === 'profiles' ? profiles : table === 'companies' ? companies : [])
      const readError = () => {
        if (table === 'companies') return stubs.companiesReadError
        if (table !== 'profiles') return undefined
        const countsAdministrators = st.filters.some(([k, c, v]) => k === 'eq' && c === 'role' && v === 'administrator')
        if (countsAdministrators && stubs.administratorsReadError) return stubs.administratorsReadError
        return stubs.profilesReadError
      }
      const project = (row: any) => {
        if (!st.columns || st.columns.trim() === '*') return { ...row }
        const out: any = {}
        for (const col of st.columns.split(',').map(c => c.trim()).filter(Boolean)) out[col] = row[col]
        return out
      }
      const canonicalId = (v: unknown) => String(v).toLowerCase().replace(/[{}-]/g, '')
      const matches = (row: any) => st.filters.every(([kind, col, val]) =>
        kind === 'eq' ? (col === 'id' ? canonicalId(row[col]) === canonicalId(val) : row[col] === val)
          : kind === 'in' ? (val as any[]).includes(row[col])
            : likeMatches(String(val), String(row[col] ?? '')))
      const resolve = async (): Promise<any> => {
        if (st.op === 'select') {
          if (table === 'companies') run.companyReads++
          const e = readError()
          if (e) return { data: null, error: { message: e } }
          return { data: rows().filter(matches).map(project), error: null }
        }
        if (!isService) return { data: null, error: { message: `permission denied for table ${table}` } }
        if (st.op === 'upsert') {
          run.upserts.push({ row: st.payload, options: st.options })
          run.order.push('profiles.upsert')
          return { data: null, error: stubs.profileWriteError ? { message: stubs.profileWriteError } : null }
        }
        if (st.op === 'update') {
          run.updates.push({ patch: st.payload, filters: st.filters })
          return { data: null, error: stubs.updateError ? { message: stubs.updateError } : null }
        }
        if (st.op === 'delete') {
          const id = st.filters.find(([k, c]) => k === 'eq' && c === 'id')?.[2]
          run.order.push(`profiles.delete:${id}`)
          return { data: null, error: stubs.profileDeleteError ? { message: stubs.profileDeleteError } : null }
        }
        return { data: null, error: null }
      }
      const q: any = {
        select: (cols?: string) => { st.columns = cols ?? '*'; return q },
        eq: (col: string, val: any) => { st.filters.push(['eq', col, val]); return q },
        in: (col: string, val: any[]) => { st.filters.push(['in', col, val]); return q },
        ilike: (col: string, val: string) => { st.filters.push(['ilike', col, val]); return q },
        upsert: (row: any, options: any) => { st.op = 'upsert'; st.payload = row; st.options = options; return resolve() },
        update: (patch: any) => { st.op = 'update'; st.payload = patch; return q },
        delete: () => { st.op = 'delete'; return q },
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
      auth: {
        admin: {
          inviteUserByEmail: async (email: string, options: any) => {
            if (!isService) return { data: { user: null }, error: { message: 'User not allowed' } }
            run.invites.push({ email, options })
            run.order.push(`auth.invite:${email}`)
            if (stubs.inviteError) return { data: { user: null }, error: { message: stubs.inviteError } }
            if (stubs.inviteReturnsNoUser) return { data: { user: null }, error: null }
            return { data: { user: { id: 'u-new', email } }, error: null }
          },
          deleteUser: async (id: string) => {
            if (!isService) return { data: null, error: { message: 'User not allowed' } }
            run.order.push(`auth.deleteUser:${id}`)
            return { data: null, error: stubs.deleteUserError ? { message: stubs.deleteUserError } : null }
          },
        },
        getUser: async (jwt: string) => {
          run.getUserCalls.push({ jwt, key })
          const caller = callers[jwt]
          if (!caller) return { data: { user: null }, error: { message: 'invalid JWT' } }
          return { data: { user: { id: caller.id } }, error: null }
        },
      },
      rpc: async (name: string) => {
        run.rpcCalls.push({ name, key, token: clientToken, serviceClientsBefore: run.serviceClients })
        if (stubs.rpcError) return { data: null, error: { message: stubs.rpcError } }
        if (stubs.rpcAnswer !== undefined) return { data: stubs.rpcAnswer, error: null }
        const caller = clientToken ? callers[clientToken] : undefined
        if (name === 'caller_is_administrator') return { data: !!caller && caller.role === 'administrator', error: null }
        if (name === 'is_admin') return { data: !!caller && ['administrator', 'owner'].includes(caller.role), error: null }
        return { data: null, error: { message: `function public.${name} does not exist` } }
      },
    }
  }

  const env: Record<string, string> = {
    SUPABASE_URL: URL_, SUPABASE_ANON_KEY: ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  }
  for (const name of stubs.missingEnv ?? []) delete env[name]

  const authorization = stubs.rawAuthorization !== undefined ? stubs.rawAuthorization
    : token !== null ? `Bearer ${token}` : null
  const res = await handler({
    method: stubs.method ?? 'POST',
    authorization,
    json: async () => {
      if (stubs.unreadableBody) throw new SyntaxError('Unexpected end of JSON input')
      return body
    },
  }, { env: (k: string) => env[k], createClient: makeClient })
  run.status = res.status
  run.body = res.body
  return run
}

const invite = (over: Record<string, unknown> = {}) => ({
  action: 'invite', email: 'nova.osoba@primer.rs', full_name: 'Nova Osoba',
  role: 'manager', company_access: ['c1'], ...over,
})

const update = (over: Record<string, unknown> = {}) => ({
  action: 'update', user_id: 'u-other', role: 'manager', company_access: ['c1'], ...over,
})

const WITH_OTHER = [
  { id: 'u-admin', email: 'admin@primer.rs', role: 'administrator' },
  { id: 'u-other', email: 'drugi@primer.rs', role: 'manager' },
]

const TWO_ADMINS = [
  { id: 'u-admin', email: 'admin@primer.rs', role: 'administrator' },
  { id: 'u-second', email: 'drugi.admin@primer.rs', role: 'administrator' },
  { id: 'u-other', email: 'drugi@primer.rs', role: 'manager' },
]

// ─── The gate ───────────────────────────────────────────────────────────────

describe('who may call this function at all', () => {
  it('refuses a manager, and never builds a service-role client', async () => {
    const run = await callFunction(invite(), { token: 'manager-token' })
    expect(run.status).toBe(403)
    expect(run.body.error).toBe(ONLY_ADMINISTRATOR)
    expect(run.serviceClients).toBe(0)
    expect(run.invites).toEqual([])
    expect(run.upserts).toEqual([])
  })

  it('refuses an OWNER: only the administrator manages users, and it asks the narrow predicate', async () => {
    const run = await callFunction(invite(), { token: 'owner-token' })
    expect(run.status).toBe(403)
    expect(run.body.error).toBe(ONLY_ADMINISTRATOR)
    expect(run.serviceClients).toBe(0)
    expect(run.rpcCalls.map(c => c.name)).toEqual(['caller_is_administrator'])
  })

  it('refuses an administrative assistant', async () => {
    const run = await callFunction(update(), { token: 'assistant-token', profiles: WITH_OTHER })
    expect(run.status).toBe(403)
    expect(run.serviceClients).toBe(0)
    expect(run.updates).toEqual([])
  })

  it('asks caller_is_administrator() AS THE CALLER, with the anon key, before any service client exists', async () => {
    const run = await callFunction(invite())
    expect(run.rpcCalls).toEqual([
      { name: 'caller_is_administrator', key: ANON_KEY, token: 'admin-token', serviceClientsBefore: 0 },
    ])
    expect(run.getUserCalls).toEqual([{ jwt: 'admin-token', key: ANON_KEY }])
    expect(run.clients[0]).toEqual({ key: ANON_KEY, token: 'admin-token' })
  })

  it('answers a CORS preflight, and builds no client to do it', async () => {
    const run = await callFunction(invite(), { method: 'OPTIONS' })
    expect(run.status).toBe(200)
    expect(run.body).toBe('ok')
    expect(run.clients).toEqual([])
  })

  it('refuses anything that is not a POST', async () => {
    const run = await callFunction(invite(), { method: 'GET' })
    expect(run.status).toBe(405)
    expect(run.body.error).toBe('Koristite POST.')
    expect(run.clients).toEqual([])
  })

  it('refuses a request with no Authorization header, before any client exists', async () => {
    const run = await callFunction(invite(), { token: null })
    expect(run.status).toBe(401)
    expect(run.body.error).toBe(NOT_SIGNED_IN)
    expect(run.clients).toEqual([])
  })

  describe.each([
    ['an empty Bearer', 'Bearer '],
    ['a Bearer with only whitespace after it', 'Bearer \t  '],
    ['a lower-case bearer with nothing after it', 'bearer   '],
    ['a bare Bearer', 'Bearer'],
    ['an empty header', ''],
    ['a header of whitespace', '   '],
  ])('%s', (_name, header) => {
    it('is refused before a client of any kind is built', async () => {
      const run = await callFunction(invite(), { rawAuthorization: header })
      expect(run.status).toBe(401)
      expect(run.body.error).toBe(NOT_SIGNED_IN)
      expect(run.clients).toEqual([])
      expect(run.getUserCalls).toEqual([])
    })
  })

  it('does not invent a token out of "Bearerfoo": that is a token getUser refuses', async () => {
    const run = await callFunction(invite(), { rawAuthorization: 'Bearerfoo' })
    expect(run.status).toBe(401)
    expect(run.getUserCalls.map(c => c.jwt)).toEqual(['Bearerfoo'])
    expect(run.serviceClients).toBe(0)
  })

  it('refuses a token that is not a session', async () => {
    const run = await callFunction(invite(), { token: 'forged' })
    expect(run.status).toBe(401)
    expect(run.body.error).toBe(NOT_SIGNED_IN)
    expect(run.rpcCalls).toEqual([])
    expect(run.serviceClients).toBe(0)
  })

  it('says the role could not be checked, and builds no service client', async () => {
    const run = await callFunction(invite(), { rpcError: 'permission denied for function caller_is_administrator' })
    expect(run.status).toBe(500)
    expect(run.body.error).toBe('Vaša uloga nije mogla da se proveri, pa ništa nije urađeno: permission denied for function caller_is_administrator')
    expect(run.serviceClients).toBe(0)
  })

  it('takes only the boolean true as the administrator, not the string "true"', async () => {
    const run = await callFunction(invite(), { rpcAnswer: 'true' })
    expect(run.status).toBe(403)
    expect(run.serviceClients).toBe(0)
  })

  it('names what the server is missing, and builds nothing', async () => {
    const run = await callFunction(invite(), { missingEnv: ['SUPABASE_SERVICE_ROLE_KEY'] })
    expect(run.status).toBe(500)
    expect(run.body.error).toBe('Funkciji na serveru nedostaje SUPABASE_SERVICE_ROLE_KEY. Ništa nije urađeno.')
    expect(run.clients).toEqual([])
  })

  it('carries its version on every answer', async () => {
    expect((await callFunction(invite())).body.fnVersion).toBe(FN_VERSION)
    expect((await callFunction(invite(), { token: 'manager-token' })).body.fnVersion).toBe(FN_VERSION)
  })
})

// ─── What was asked ─────────────────────────────────────────────────────────

describe('a request that is not well formed', () => {
  it('refuses an unreadable body, before a service client exists', async () => {
    const run = await callFunction(null, { unreadableBody: true })
    expect(run.status).toBe(400)
    expect(run.body.error).toBe('Zahtev nema čitljiv sadržaj. Ništa nije urađeno.')
    expect(run.serviceClients).toBe(0)
  })

  it('refuses an action it does not know', async () => {
    const run = await callFunction({ action: 'delete', user_id: 'u-other' })
    expect(run.status).toBe(400)
    expect(run.body.error).toBe('Nepoznata radnja „delete“; funkcija zna samo „invite“ i „update“.')
    expect(run.serviceClients).toBe(0)
  })

  it('refuses a role that is not one of the four, and lists them', async () => {
    const run = await callFunction(invite({ role: 'superadmin' }))
    expect(run.status).toBe(400)
    expect(run.body.error).toBe('„superadmin“ nije uloga. Uloge su: administrator, owner, manager, administrative_assistant.')
    expect(run.serviceClients).toBe(0)
  })

  it.each([
    ['manager', 'Menadžer'],
    ['administrative_assistant', 'Administrativni asistent'],
  ])('refuses a %s with no company, in the words of the screen', async (role, label) => {
    const run = await callFunction(invite({ role, company_access: [] }))
    expect(run.status).toBe(400)
    expect(run.body.error).toBe(`${label} mora da dobije bar jednu firmu; bez nje se prijavljuje i ne vidi nikakve podatke.`)
    expect(run.serviceClients).toBe(0)
  })

  it('refuses company_access that is not a list, or an entry that is not an id', async () => {
    const notList = await callFunction(invite({ company_access: 'c1' }))
    expect(notList.status).toBe(400)
    expect(notList.body.error).toBe('Pristup firmama (company_access) mora biti lista ID-jeva firmi.')
    const badEntry = await callFunction(invite({ company_access: ['c1', '  '] }))
    expect(badEntry.status).toBe(400)
    expect(badEntry.body.error).toBe('Svaka stavka u pristupu firmama mora biti ID firme.')
  })

  it('trims and de-duplicates the company ids, keeping the order', async () => {
    const run = await callFunction(invite({ company_access: [' c2', 'c1', 'c2 '] }))
    expect(run.status).toBe(200)
    expect(run.upserts[0].row.company_access).toEqual(['c2', 'c1'])
  })

  it('drops a company list sent with an all-access role, and reads no companies for it', async () => {
    const run = await callFunction(invite({ role: 'owner', company_access: ['c1', 'nonexistent'] }))
    expect(run.status).toBe(200)
    expect(run.upserts[0].row.company_access).toEqual([])
    expect(run.companyReads).toBe(0)
  })

  it('refuses a company that does not exist, and invites nobody', async () => {
    const run = await callFunction(invite({ company_access: ['c1', 'c9'] }))
    expect(run.status).toBe(400)
    expect(run.body.error).toBe('Nema firme sa ID-jem c9. Ništa nije promenjeno.')
    expect(run.invites).toEqual([])
  })

  it('says the companies could not be read, and invites nobody', async () => {
    const run = await callFunction(invite(), { companiesReadError: 'timeout' })
    expect(run.status).toBe(500)
    expect(run.body.error).toBe('Firme nisu mogle da se pročitaju, pa ništa nije urađeno: timeout')
    expect(run.invites).toEqual([])
  })

  it('refuses a name that is not text', async () => {
    const run = await callFunction(update({ full_name: 42 }), { profiles: WITH_OTHER })
    expect(run.status).toBe(400)
    expect(run.body.error).toBe('Ime i prezime mora biti tekst.')
    expect(run.serviceClients).toBe(0)
  })
})

// ─── invite ─────────────────────────────────────────────────────────────────

describe('invite', () => {
  it('sends the invitation with the service key and writes the profile row at once', async () => {
    const run = await callFunction(invite({ email: '  Nova.Osoba@Primer.RS ', full_name: '  Nova Osoba ' }))
    expect(run.status).toBe(200)
    expect(run.body).toEqual({
      fnVersion: FN_VERSION, ok: true, action: 'invite', user_id: 'u-new',
      email: 'nova.osoba@primer.rs', role: 'manager', company_access: ['c1'],
    })
    expect(run.invites).toEqual([{ email: 'nova.osoba@primer.rs', options: { data: { full_name: 'Nova Osoba' } } }])
    expect(run.upserts).toEqual([{
      row: { id: 'u-new', email: 'nova.osoba@primer.rs', full_name: 'Nova Osoba', role: 'manager', company_access: ['c1'] },
      options: { onConflict: 'id' },
    }])
    expect(run.order).toEqual(['auth.invite:nova.osoba@primer.rs', 'profiles.upsert'])
  })

  it.each(USER_ROLES)('invites with the role %s', async role => {
    const run = await callFunction(invite({ role }))
    expect(run.status).toBe(200)
    expect(run.upserts[0].row.role).toBe(role)
  })

  it('stores no name when none was typed', async () => {
    const run = await callFunction(invite({ full_name: '   ' }))
    expect(run.upserts[0].row.full_name).toBeNull()
    expect(run.invites[0].options).toEqual({ data: {} })
  })

  it('asks for an address, and refuses one that is not an address', async () => {
    const none = await callFunction(invite({ email: '  ' }))
    expect(none.status).toBe(400)
    expect(none.body.error).toBe('Unesite email adresu.')
    const bad = await callFunction(invite({ email: 'nije-adresa' }))
    expect(bad.status).toBe(400)
    expect(bad.body.error).toBe('„nije-adresa“ nije email adresa.')
    expect(bad.serviceClients).toBe(0)
  })

  it('refuses an address that already has a user, whatever its case', async () => {
    const run = await callFunction(invite({ email: 'DRUGI@primer.rs' }), { profiles: WITH_OTHER })
    expect(run.status).toBe(409)
    expect(run.body.error).toBe('drugi@primer.rs već ima nalog ovde. Izmenite tog korisnika umesto da ga ponovo pozivate.')
    expect(run.invites).toEqual([])
  })

  it('does not take an ilike wildcard match for a clash', async () => {
    const run = await callFunction(invite({ email: 'a_b@primer.rs' }), {
      profiles: [...WITH_OTHER, { id: 'u-x', email: 'axb@primer.rs', role: 'manager' }],
    })
    expect(run.status).toBe(200)
    expect(run.invites).toHaveLength(1)
  })

  it('says the users could not be read, and invites nobody', async () => {
    const run = await callFunction(invite(), { profilesReadError: 'timeout' })
    expect(run.status).toBe(500)
    expect(run.body.error).toBe('Postojeći korisnici nisu mogli da se pročitaju, pa niko nije pozvan: timeout')
    expect(run.invites).toEqual([])
  })

  it('says what Supabase answered when the invitation is refused, and writes no row', async () => {
    const run = await callFunction(invite(), { inviteError: 'Email rate limit exceeded' })
    expect(run.status).toBe(502)
    expect(run.body.error).toBe('Poziv nije poslat: Email rate limit exceeded')
    expect(run.upserts).toEqual([])
  })

  it('says so when the invitation comes back without a user', async () => {
    const run = await callFunction(invite(), { inviteReturnsNoUser: true })
    expect(run.status).toBe(502)
    expect(run.body.error).toBe('Poziv nije poslat: Supabase nije vratio novog korisnika.')
    expect(run.upserts).toEqual([])
  })

  it('withdraws the invitation when the row cannot be written: the row first, then the auth user', async () => {
    const run = await callFunction(invite(), { profileWriteError: 'violates check constraint' })
    expect(run.status).toBe(500)
    expect(run.order).toEqual([
      'auth.invite:nova.osoba@primer.rs', 'profiles.upsert', 'profiles.delete:u-new', 'auth.deleteUser:u-new',
    ])
    expect(run.body.auth_user_removed).toBe(true)
    expect(run.body.profile_written).toBe(false)
    expect(run.body.error).toBe('nova.osoba@primer.rs nije mogao da dobije ulogu (violates check constraint), pa je poziv povučen i ništa nije napravljeno. Pokušajte ponovo.')
  })

  it('says exactly what is left when the withdrawal fails too', async () => {
    const run = await callFunction(invite(), {
      profileWriteError: 'boom', deleteUserError: 'still referenced', profileDeleteError: 'no',
    })
    expect(run.status).toBe(500)
    expect(run.body.auth_user_removed).toBe(false)
    expect(run.body.invited_user_id).toBe('u-new')
    expect(run.body.error).toBe(
      'nova.osoba@primer.rs je pozvan, ali nije mogao da dobije ulogu (boom), a ni započeti nalog nije mogao da se povuče '
      + '(still referenced; ni red u profilima nije mogao da se obriše: no). Nalog postoji u Supabase-u bez uloge i bez firmi: '
      + 'obrišite ga u Supabase Dashboard-u (Authentication → Users) pre nego što ponovo pozovete ovu adresu.')
  })
})

// ─── update ─────────────────────────────────────────────────────────────────

describe('update', () => {
  it('changes the role, the companies and the name of somebody else, and nothing more', async () => {
    const run = await callFunction(update({ role: 'administrative_assistant', company_access: ['c2'], full_name: ' Drugo Ime ' }),
      { profiles: WITH_OTHER })
    expect(run.status).toBe(200)
    expect(run.updates).toEqual([{
      patch: { role: 'administrative_assistant', company_access: ['c2'], full_name: 'Drugo Ime' },
      filters: [['eq', 'id', 'u-other']],
    }])
    expect(run.invites).toEqual([])
    expect(run.body).toEqual({
      fnVersion: FN_VERSION, ok: true, action: 'update', user_id: 'u-other',
      role: 'administrative_assistant', company_access: ['c2'], full_name: 'Drugo Ime',
    })
  })

  it('leaves the name alone when none was sent, and clears it when an empty one was', async () => {
    const without = await callFunction(update(), { profiles: WITH_OTHER })
    expect(without.updates[0].patch).toEqual({ role: 'manager', company_access: ['c1'] })
    const cleared = await callFunction(update({ full_name: '  ' }), { profiles: WITH_OTHER })
    expect(cleared.updates[0].patch).toEqual({ role: 'manager', company_access: ['c1'], full_name: null })
  })

  it('asks which user', async () => {
    const run = await callFunction(update({ user_id: '  ' }), { profiles: WITH_OTHER })
    expect(run.status).toBe(400)
    expect(run.body.error).toBe('Nije rečeno kog korisnika menjate (nema user_id). Ništa nije promenjeno.')
    expect(run.serviceClients).toBe(0)
  })

  it('says there is no such user, and changes nothing', async () => {
    const run = await callFunction(update({ user_id: 'u-nobody' }), { profiles: WITH_OTHER })
    expect(run.status).toBe(404)
    expect(run.body.error).toBe('Ne postoji korisnik sa tim ID-jem. Ništa nije promenjeno.')
    expect(run.updates).toEqual([])
  })

  it('says the user could not be read, and changes nothing', async () => {
    const run = await callFunction(update(), { profiles: WITH_OTHER, profilesReadError: 'timeout' })
    expect(run.status).toBe(500)
    expect(run.body.error).toBe('Korisnik nije mogao da se pročita, pa ništa nije promenjeno: timeout')
    expect(run.updates).toEqual([])
  })

  it('says the write was refused', async () => {
    const run = await callFunction(update(), { profiles: WITH_OTHER, updateError: 'deadlock' })
    expect(run.status).toBe(500)
    expect(run.body.error).toBe('Korisnik nije mogao da se izmeni: deadlock')
  })

  describe('the one-way door: the administrator cannot take his own administrator role away', () => {
    it.each(['u-admin', 'U-ADMIN', '{u-admin}', ' u-admin '])('refused for the id spelled %p, before a service client exists', async id => {
      const run = await callFunction(update({ user_id: id, role: 'owner', company_access: [] }), { profiles: TWO_ADMINS })
      expect(run.status).toBe(403)
      expect(run.body.error).toBe('Ne možete sami sebi da ukinete ulogu administratora: ne bi ostao niko ko upravlja korisnicima. To može da uradi drugi administrator.')
      expect(run.serviceClients).toBe(0)
      expect(run.updates).toEqual([])
    })

    it('lets him change his own name while staying administrator', async () => {
      const run = await callFunction(update({ user_id: 'u-admin', role: 'administrator', company_access: [], full_name: 'Novo Ime' }),
        { profiles: TWO_ADMINS })
      expect(run.status).toBe(200)
      expect(run.updates[0].patch).toEqual({ role: 'administrator', company_access: [], full_name: 'Novo Ime' })
    })

    it('lets him demote ANOTHER administrator while one remains', async () => {
      const run = await callFunction(update({ user_id: 'u-second', role: 'owner', company_access: [] }), { profiles: TWO_ADMINS })
      expect(run.status).toBe(200)
    })
  })

  it('refuses a change that would leave no administrator at all (the race the door cannot see)', async () => {
    // The caller's gate said administrator a moment ago, but the table now
    // holds one administrator: the target.
    const run = await callFunction(update({ user_id: 'u-second', role: 'manager' }), {
      profiles: [
        { id: 'u-admin', email: 'admin@primer.rs', role: 'manager' },
        { id: 'u-second', email: 'drugi.admin@primer.rs', role: 'administrator' },
      ],
    })
    expect(run.status).toBe(409)
    expect(run.body.error).toBe('To je poslednji administrator, a ova izmena bi ostavila aplikaciju bez ikoga ko upravlja korisnicima. Prvo nekom drugom dodelite ulogu administratora. Ništa nije promenjeno.')
    expect(run.updates).toEqual([])
  })

  it('says the administrators could not be counted, and changes nothing', async () => {
    const run = await callFunction(update({ user_id: 'u-second', role: 'manager' }),
      { profiles: TWO_ADMINS, administratorsReadError: 'timeout' })
    expect(run.status).toBe(500)
    expect(run.body.error).toBe('Administratori nisu mogli da se prebroje, pa ništa nije promenjeno: timeout')
    expect(run.updates).toEqual([])
  })

  it('counts administrators only when an administrator is being demoted', async () => {
    const run = await callFunction(update({ role: 'administrative_assistant' }),
      { profiles: WITH_OTHER, administratorsReadError: 'would have been asked' })
    expect(run.status).toBe(200)
  })
})

// ─── What the copies must agree with ────────────────────────────────────────

describe('the copies this function keeps', () => {
  it('knows exactly the four roles profiles_role_check allows, in that order', () => {
    const baseline = fs.readFileSync(path.join(__dirname,
      '../../supabase/migrations/20261008120000_baseline_from_mintflow.sql'), 'utf8')
    const check = /CONSTRAINT profiles_role_check CHECK \(\(role = ANY \(ARRAY\[([^\]]*)\]\)\)\)/.exec(baseline)
    expect(check).not.toBeNull()
    const words = Array.from(check![1].matchAll(/'([^']*)'::text/g)).map(m => m[1])
    expect([...USER_ROLES]).toEqual(words)
  })

  it('index.ts hands the handler the real request, the environment and createClient, and nothing else decides', () => {
    expect(INDEX_SOURCE).toContain("import { handleManageUser } from './manageUser.ts'")
    expect(INDEX_SOURCE).toContain("authorization: req.headers.get('Authorization')")
    expect(INDEX_SOURCE).toContain('env: (name) => Deno.env.get(name)')
    expect(INDEX_SOURCE).not.toMatch(/SERVICE_ROLE|\.rpc\(|\.from\(/)
  })

  it('compares ids the way Postgres reads a uuid', () => {
    expect(sameUser('A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11', '{a0eebc999c0b4ef8bb6d6bb9bd380a11}')).toBe(true)
    expect(sameUser('', '')).toBe(false)
    expect(sameUser('u-admin', 'u-other')).toBe(false)
  })
})

// ─── Each test above can fail ───────────────────────────────────────────────

describe('mutations of the real source, each caught by a test above', () => {
  it('without the gate, a manager would invite somebody', async () => {
    const run = await callFunction(invite(), { token: 'manager-token' },
      mutant([['if (isAdministrator !== true) return refuse(403, ONLY_ADMINISTRATOR)', '']]))
    expect(run.status).toBe(200)
    expect(run.invites).toHaveLength(1)
  })

  it('asking is_admin() instead would let an owner through', async () => {
    const run = await callFunction(invite(), { token: 'owner-token' },
      mutant([["asCaller.rpc('caller_is_administrator')", "asCaller.rpc('is_admin')"]]))
    expect(run.status).toBe(200)
  })

  it('asking with the service key would refuse even the administrator, and build the service client first', async () => {
    const run = await callFunction(invite(), {},
      mutant([["const { data: isAdministrator, error: roleErr } = await asCaller.rpc('caller_is_administrator')",
        "const { data: isAdministrator, error: roleErr } = await deps.createClient(url, serviceKey, {}).rpc('caller_is_administrator')"]]))
    expect(run.status).toBe(403)
    expect(run.rpcCalls[0].key).toBe(SERVICE_KEY)
  })

  it('a truthiness test would take the string "false" as the administrator', async () => {
    const run = await callFunction(invite(), { rpcAnswer: 'false' },
      mutant([['if (isAdministrator !== true)', 'if (!isAdministrator)']]))
    expect(run.status).toBe(200)
  })

  it('without the door, the administrator would demote himself', async () => {
    const run = await callFunction(update({ user_id: 'u-admin', role: 'owner', company_access: [] }), { profiles: TWO_ADMINS },
      mutant([["if (sameUser(targetId, callerId) && role !== 'administrator')", 'if (false)']]))
    expect(run.status).toBe(200)
    expect(run.updates).toHaveLength(1)
  })

  it('with === instead of sameUser, a respelled id would walk through the door', async () => {
    const run = await callFunction(update({ user_id: 'U-ADMIN', role: 'owner', company_access: [] }), { profiles: TWO_ADMINS },
      mutant([["if (sameUser(targetId, callerId) && role !== 'administrator')", "if (targetId === callerId && role !== 'administrator')"]]))
    expect(run.status).toBe(200)
  })

  it('without the count, the last administrator would be demoted', async () => {
    const run = await callFunction(update({ user_id: 'u-second', role: 'manager' }), {
      profiles: [
        { id: 'u-admin', email: 'admin@primer.rs', role: 'manager' },
        { id: 'u-second', email: 'drugi.admin@primer.rs', role: 'administrator' },
      ],
    }, mutant([['if (remaining.length === 0) {', 'if (false) {']]))
    expect(run.status).toBe(200)
  })

  it('with the rollback swapped, the auth user would be deleted while its row still exists', async () => {
    const run = await callFunction(invite(), { profileWriteError: 'x' }, mutant([[
      "const { error: rowErr } = await admin.from('profiles').delete().eq('id', newId)\n      const { error: undoErr } = await admin.auth.admin.deleteUser(newId)",
      "const { error: undoErr } = await admin.auth.admin.deleteUser(newId)\n      const { error: rowErr } = await admin.from('profiles').delete().eq('id', newId)",
    ]]))
    expect(run.order.slice(2)).toEqual(['auth.deleteUser:u-new', 'profiles.delete:u-new'])
  })

  it('without the company check, a dead grant would be stored', async () => {
    const run = await callFunction(invite({ company_access: ['c9'] }), {},
      mutant([['if (missing.length > 0) {', 'if (false) {']]))
    expect(run.status).toBe(200)
    expect(run.upserts[0].row.company_access).toEqual(['c9'])
  })

  it('writing the name unconditionally would wipe it when none was sent', async () => {
    const run = await callFunction(update(), { profiles: WITH_OTHER },
      mutant([['if (nameGiven) patch.full_name = fullName', 'patch.full_name = fullName']]))
    expect(run.updates[0].patch).toHaveProperty('full_name', null)
  })
})
