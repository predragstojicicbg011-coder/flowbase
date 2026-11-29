// ─── manage-user ────────────────────────────────────────────────────────────
//
// The administrator invites a person and gives them a role and companies in
// one step, and changes an existing person's role, companies and name.
// Nothing else. Ported from Mintflow's `manage-user` (reviewed, live), without
// Mintflow's page and unit access, which FlowBase does not have. The design
// is docs/superpowers/specs/2026-11-29-pozovi-korisnika-design.md.
//
// This file is the whole of the function's logic and imports nothing, so the
// Jest suite can run it as it is (src/services/manageUser.function.test.ts);
// `index.ts` beside it only hands it the request, the environment and
// supabase-js's `createClient`, and turns its answer into a Response.
//
// ── Why it exists ───────────────────────────────────────────────────────────
//
// "Pozovi korisnika" called `supabase.auth.admin.inviteUserByEmail` from the
// browser. `auth.admin.*` is the service-role API and the browser holds the
// anon key, so Supabase refused it for every caller -- and the screen then
// said "Proverite da li imate administratorski pristup", a cause that never
// existed. And editing a user wrote `role` and `company_access` straight from
// the browser; 20261129090000 revokes those columns from `authenticated`
// (that is what stops a manager making himself administrator), so the edit
// needs a server-side path too. Both are here, behind one caller check.
//
// ── THE CALLER CHECK, AND ITS ORDER ─────────────────────────────────────────
//
// This function is what makes a second profile row exist, so the check below
// is the whole of what stands between a manager and the role column. The
// order is load-bearing:
//
//   1. The caller's JWT is read from `Authorization`. Absent or empty, the
//      request is refused and NO CLIENT OF ANY KIND is built.
//   2. `public.caller_is_administrator()` is asked AS THAT CALLER, through a
//      client built with the ANON key and the caller's own token. Asked with
//      the service role it would answer about the service role (`auth.uid()`
//      is null there) -- and a version that "fixed" that by passing an id
//      would answer about whatever id it was handed.
//   3. ONLY THEN, and only once the request is found well formed, is the
//      service-role client built, at one point in this file. A caller who is
//      not the administrator never causes one to exist at all, which is what
//      the tests assert.
//
// `caller_is_administrator()` and NOT `is_admin()`: the latter is true for an
// owner too. Only the administrator manages users (his ruling, 2026-11-29),
// and there is a test whose only job is to refuse an owner.
//
// No grant to `authenticated`, no security definer helper beyond
// `caller_is_administrator()`, and no id telling it whose role to check.
//
// ── What it refuses, before anything is created or changed ─────────────────
//
//   * a role that is not one of the four `profiles_role_check` allows;
//   * a manager or administrative assistant with no company -- that person
//     signs in and sees nothing;
//   * a company id that is not in `companies` -- a grant that looks live and
//     is dead;
//   * for an invite, an address that already has a profile, in those words;
//   * for an update, a user who does not exist;
//   * THE ADMINISTRATOR TAKING HIS OWN ADMINISTRATOR ROLE AWAY: nobody would
//     be left who can manage users, and no screen here can put it back;
//   * a change that would leave no administrator at all (the race the door
//     above cannot see: two administrators demoting each other at once).
//
// An all-access role (administrator, owner) carries `company_access = []`:
// not "no companies" but "the question does not apply", as
// `has_company_access` reads it. A list sent with such a role is dropped.
//
// ── When the invite succeeds and the profile write fails ────────────────────
//
// THE INVITED AUTH USER IS REMOVED AND THE WHOLE THING IS REPORTED FAILED. An
// auth user with no profile row can follow the mail, set a password, sign in
// and see nothing, and the address cannot be invited again. The profile row
// for the new id is deleted FIRST, because `profiles_id_fkey` has no ON
// DELETE action and refuses the auth delete while a row exists (20261129090000
// asserts that). If the auth delete still fails, the refusal says exactly
// what exists and that it must be removed in the Supabase dashboard.
//
// The profile row is UPSERTED on `id`, not inserted, in case a trigger on
// `auth.users` already made one.
//
// ── What never leaves it ────────────────────────────────────────────────────
//
// No key appears in any answer or log. Nothing that names a person is logged;
// an address appears only in a refusal, returned to the administrator who
// typed it. Every refusal is in Serbian and is printed by the Users screen as
// it arrives, so each one says what was wrong and that nothing was done.

// Bump on every change. Returned with every answer, so a pasted error says
// which deployment produced it.
export const FN_VERSION = 'v1'

// The four words `profiles_role_check` allows, in the order the Users screen
// shows them. The test pins this list against the database constraint text in
// the migration, so keep it one array literal on one line.
export const USER_ROLES = ['administrator', 'owner', 'manager', 'administrative_assistant']

// The roles that see every company and therefore carry no company list.
const ALL_ACCESS_ROLES = ['administrator', 'owner']

// The names the screen gives the roles, for refusals the administrator reads.
const ROLE_LABELS: Record<string, string> = {
  administrator: 'Administrator',
  owner: 'Vlasnik',
  manager: 'Menadžer',
  administrative_assistant: 'Administrativni asistent',
}

export const NOT_SIGNED_IN = 'Prijavite se ponovo: zahtev nije nosio važeću prijavu.'
export const ONLY_ADMINISTRATOR =
  'Korisnike poziva i menja samo administrator, a vaš nalog nije administrator.'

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

/** supabase-js's `createClient`, or a fake of it. */
export type MakeClient = (url: string, key: string, options: Record<string, unknown>) => any

export interface Deps {
  env: (name: string) => string | undefined
  createClient: MakeClient
}

interface Payload {
  action?: unknown
  email?: unknown
  full_name?: unknown
  role?: unknown
  company_access?: unknown
  user_id?: unknown
}

const answer = (status: number, body: Record<string, unknown>): Answer =>
  ({ status, body: { fnVersion: FN_VERSION, ...body } })

const refuse = (status: number, error: string): Answer => answer(status, { error })

/** Trimmed and lower-cased; '' for anything that is not a string. */
export const normaliseEmail = (raw: unknown): string =>
  typeof raw === 'string' ? raw.trim().toLowerCase() : ''

const looksLikeEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)

/**
 * Two ids naming the same person, whatever the spelling.
 *
 * NOT `a === b`. `profiles.id` is a uuid, and Postgres reads a uuid in any
 * case, with or without braces and hyphens, so `.eq('id', '{A0EE...}')`
 * matches the row `a0ee...`. The one-way door below is the only check that
 * compares an id the CALLER chose with one the SERVER knows, so it is the only
 * one a respelled id could walk around. Braces and every hyphen stripped and
 * the rest lower-cased, every spelling Postgres accepts lands on one string.
 */
export const sameUser = (a: string, b: string): boolean => {
  const canonical = (v: string) => v.trim().toLowerCase().replace(/[{}-]/g, '')
  return a !== '' && canonical(a) === canonical(b)
}

export async function handleManageUser(req: Incoming, deps: Deps): Promise<Answer> {
  if (req.method === 'OPTIONS') return { status: 200, body: 'ok' }
  if (req.method !== 'POST') return refuse(405, 'Koristite POST.')

  const url = deps.env('SUPABASE_URL') || ''
  const anonKey = deps.env('SUPABASE_ANON_KEY') || ''
  const serviceKey = deps.env('SUPABASE_SERVICE_ROLE_KEY') || ''
  // Said before the caller is looked at: a function missing its own
  // environment cannot answer the question either way. The missing NAME is
  // given (a name is not a secret); no value is ever read out.
  const missingEnv = [
    ['SUPABASE_URL', url], ['SUPABASE_ANON_KEY', anonKey], ['SUPABASE_SERVICE_ROLE_KEY', serviceKey],
  ].filter(([, value]) => !value).map(([name]) => name)
  if (missingEnv.length > 0) {
    return refuse(500, `Funkciji na serveru nedostaje ${missingEnv.join(', ')}. Ništa nije urađeno.`)
  }

  // ── 1. The caller's token ────────────────────────────────────────────────
  // An absent header, an empty one, whitespace, and `Bearer` (any case) with
  // nothing after it all reduce to ''. `\b` so that `Bearerfoo` is not read
  // as the token `foo`; `\s*` so that a bare `Bearer` is not read as a token.
  const bearer = (req.authorization || '').replace(/^Bearer\b\s*/i, '').trim()
  if (bearer === '') return refuse(401, NOT_SIGNED_IN)

  // ── 2. Who that is, and whether they are the administrator ──────────────
  // The ANON key with the caller's token: every statement is the caller's,
  // under RLS. The only client that exists until the gate is passed.
  const asCaller = deps.createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${bearer}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const { data: who, error: whoErr } = await asCaller.auth.getUser(bearer)
  const callerId: string | undefined = who?.user?.id
  if (whoErr || !callerId) return refuse(401, NOT_SIGNED_IN)

  const { data: isAdministrator, error: roleErr } = await asCaller.rpc('caller_is_administrator')
  if (roleErr) {
    return refuse(500, `Vaša uloga nije mogla da se proveri, pa ništa nije urađeno: ${roleErr.message}`)
  }
  // `!== true`: the value crosses PostgREST as JSON, and the string "false"
  // is truthy. Only the boolean true is the administrator.
  if (isAdministrator !== true) return refuse(403, ONLY_ADMINISTRATOR)

  // ── 3. What was asked, checked before any client that can write exists ───
  const body = await req.json().catch(() => null) as Payload | null
  if (!body || typeof body !== 'object') return refuse(400, 'Zahtev nema čitljiv sadržaj. Ništa nije urađeno.')

  const action = typeof body.action === 'string' ? body.action : ''
  if (action !== 'invite' && action !== 'update') {
    return refuse(400, `Nepoznata radnja ${action ? `„${action}“` : '(nije navedena)'}; funkcija zna samo „invite“ i „update“.`)
  }

  const role = typeof body.role === 'string' ? body.role : ''
  if (!USER_ROLES.includes(role)) {
    return refuse(400, `${role ? `„${role}“ nije uloga` : 'Uloga nije navedena'}. Uloge su: ${USER_ROLES.join(', ')}.`)
  }

  if (body.company_access !== undefined && body.company_access !== null && !Array.isArray(body.company_access)) {
    return refuse(400, 'Pristup firmama (company_access) mora biti lista ID-jeva firmi.')
  }
  const givenAccess: unknown[] = Array.isArray(body.company_access) ? body.company_access : []

  let companyAccess: string[] = []
  if (!ALL_ACCESS_ROLES.includes(role)) {
    if (givenAccess.some(id => typeof id !== 'string' || id.trim() === '')) {
      return refuse(400, 'Svaka stavka u pristupu firmama mora biti ID firme.')
    }
    // Trimmed, then de-duplicated: an id with a stray space is not the id,
    // and the existence check below would not find it. First one wins, so
    // the order the administrator ticked them in is kept.
    companyAccess = [...new Set(givenAccess.map(id => (id as string).trim()))]
    if (companyAccess.length === 0) {
      return refuse(400, `${ROLE_LABELS[role]} mora da dobije bar jednu firmu; bez nje se prijavljuje i ne vidi nikakve podatke.`)
    }
  }

  // The name: absent or null leaves it as it is; a string is trimmed, and an
  // empty one clears it. Anything else is not a name.
  if (body.full_name !== undefined && body.full_name !== null && typeof body.full_name !== 'string') {
    return refuse(400, 'Ime i prezime mora biti tekst.')
  }
  const nameGiven = typeof body.full_name === 'string'
  const fullName = nameGiven && (body.full_name as string).trim() !== '' ? (body.full_name as string).trim() : null

  const email = normaliseEmail(body.email)
  const targetId = typeof body.user_id === 'string' ? body.user_id.trim() : ''

  if (action === 'invite') {
    if (email === '') return refuse(400, 'Unesite email adresu.')
    if (!looksLikeEmail(email)) return refuse(400, `„${email}“ nije email adresa.`)
  } else {
    if (targetId === '') return refuse(400, 'Nije rečeno kog korisnika menjate (nema user_id). Ništa nije promenjeno.')
    // THE ONE-WAY DOOR. Refused by name, before the service-role client
    // exists, through `sameUser` and not `===`.
    if (sameUser(targetId, callerId) && role !== 'administrator') {
      return refuse(403, 'Ne možete sami sebi da ukinete ulogu administratora: ne bi ostao niko ko upravlja korisnicima. To može da uradi drugi administrator.')
    }
  }

  // ── 4. The service-role client, constructed here and nowhere else ────────
  const admin = deps.createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  // Every company named must exist.
  if (companyAccess.length > 0) {
    const { data: found, error: companiesErr } = await admin.from('companies').select('id').in('id', companyAccess)
    if (companiesErr) {
      return refuse(500, `Firme nisu mogle da se pročitaju, pa ništa nije urađeno: ${companiesErr.message}`)
    }
    const known = new Set((found || []).map((c: { id: string }) => String(c.id)))
    const missing = companyAccess.filter(id => !known.has(id))
    if (missing.length > 0) {
      return refuse(400, `Nema firme sa ID-jem ${missing.join(', ')}. Ništa nije promenjeno.`)
    }
  }

  if (action === 'invite') {
    // The address must be free, asked here and said in these words. `ilike`
    // because addresses are compared without case, then compared again in
    // code, because `%` and `_` in an address are wildcards to `ilike`: it can
    // match more rows than it should, never fewer.
    const { data: clashes, error: clashErr } = await admin.from('profiles').select('id, email').ilike('email', email)
    if (clashErr) {
      return refuse(500, `Postojeći korisnici nisu mogli da se pročitaju, pa niko nije pozvan: ${clashErr.message}`)
    }
    const clash = (clashes || []).find((r: { email: string | null }) => normaliseEmail(r.email) === email)
    if (clash) {
      return refuse(409, `${email} već ima nalog ovde. Izmenite tog korisnika umesto da ga ponovo pozivate.`)
    }

    // Supabase sends the mail; the person follows the link and sets their own
    // password. No password is typed, generated, shown or stored here.
    const { data: invited, error: inviteErr } = await admin.auth.admin.inviteUserByEmail(email, {
      data: fullName ? { full_name: fullName } : {},
    })
    const newId: string | undefined = invited?.user?.id
    if (inviteErr || !newId) {
      return refuse(502, `Poziv nije poslat: ${inviteErr?.message || 'Supabase nije vratio novog korisnika.'}`)
    }

    const { error: writeErr } = await admin.from('profiles').upsert({
      id: newId,
      email,
      full_name: fullName,
      role,
      company_access: companyAccess,
    }, { onConflict: 'id' })

    if (writeErr) {
      // THE ROLLBACK: the profile row first, then the auth user (see header).
      const { error: rowErr } = await admin.from('profiles').delete().eq('id', newId)
      const { error: undoErr } = await admin.auth.admin.deleteUser(newId)
      if (undoErr) {
        return answer(500, {
          error: `${email} je pozvan, ali nije mogao da dobije ulogu (${writeErr.message}), a ni započeti nalog nije mogao da se povuče (${undoErr.message}`
            + `${rowErr ? `; ni red u profilima nije mogao da se obriše: ${rowErr.message}` : ''}). `
            + 'Nalog postoji u Supabase-u bez uloge i bez firmi: obrišite ga u Supabase Dashboard-u '
            + '(Authentication → Users) pre nego što ponovo pozovete ovu adresu.',
          invited_user_id: newId,
          profile_written: false,
          auth_user_removed: false,
        })
      }
      return answer(500, {
        error: `${email} nije mogao da dobije ulogu (${writeErr.message}), pa je poziv povučen i ništa nije napravljeno. Pokušajte ponovo.`,
        profile_written: false,
        auth_user_removed: true,
      })
    }

    return answer(200, { ok: true, action: 'invite', user_id: newId, email, role, company_access: companyAccess })
  }

  // ── action: update ───────────────────────────────────────────────────────
  const { data: target, error: targetErr } = await admin.from('profiles').select('id, role').eq('id', targetId).maybeSingle()
  if (targetErr) {
    return refuse(500, `Korisnik nije mogao da se pročita, pa ništa nije promenjeno: ${targetErr.message}`)
  }
  if (!target) return refuse(404, 'Ne postoji korisnik sa tim ID-jem. Ništa nije promenjeno.')

  // The last administrator. Read, not assumed, and only on the one path that
  // can empty the role: a row that is administrator now and will not be. In
  // sequence the door above already prevents it; this is for the race in
  // which two administrators demote each other at once. It narrows that
  // window and does not close it.
  if ((target as { role?: string }).role === 'administrator' && role !== 'administrator') {
    const { data: admins, error: adminsErr } = await admin.from('profiles').select('id').eq('role', 'administrator')
    if (adminsErr) {
      return refuse(500, `Administratori nisu mogli da se prebroje, pa ništa nije promenjeno: ${adminsErr.message}`)
    }
    // Subtracted by the id ON THE ROW, which is the spelling the list
    // carries, not by the caller's spelling.
    const targetRowId = String((target as { id: string }).id)
    const remaining = (admins || []).filter((r: { id: string }) => String(r.id) !== targetRowId)
    if (remaining.length === 0) {
      return refuse(409, 'To je poslednji administrator, a ova izmena bi ostavila aplikaciju bez ikoga ko upravlja korisnicima. Prvo nekom drugom dodelite ulogu administratora. Ništa nije promenjeno.')
    }
  }

  // Role and companies always; the name only when it was sent. Not the
  // address, not `created_at`: a column written by accident is a column that
  // can be wiped by accident.
  const patch: Record<string, unknown> = { role, company_access: companyAccess }
  if (nameGiven) patch.full_name = fullName
  const { error: updateErr } = await admin.from('profiles').update(patch).eq('id', targetId)
  if (updateErr) return refuse(500, `Korisnik nije mogao da se izmeni: ${updateErr.message}`)

  return answer(200, {
    ok: true, action: 'update', user_id: targetId, role, company_access: companyAccess,
    ...(nameGiven ? { full_name: fullName } : {}),
  })
}
