import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  queryFromBody, lookupCompany, notFoundMessage, RegisterHttpError, REGISTER_REQUEST_GAP_MS, type RegisterCompany,
} from './nbsRegister.ts'

// ─── A company from the NBS account register ────────────────────────────────
//
// POST { mb }        (matični broj, 8 digits)
// POST { pib }       (PIB, 9 digits)
// POST { account }   (one dinar account, in any written form; the company's
//                     other accounts are then read by its matični broj)
//
// One of the three per request; an account wins over a PIB, a PIB over an MB.
//
// Reads the public Jedinstveni registar računa of the National Bank of Serbia
// (nbsRegister.ts) and answers the partner form with the company's name, PIB,
// address and place, and its open dinar accounts with their banks:
//
//   { success: true, name, pib, mb, address, city, municipality, activity,
//     accounts: [{ account, bankName, opened, dedicated }] }
//   { success: false, notFound: true, error }   (200: the register has nobody)
//   { success: false, error }                   (4xx/5xx: not asked or not read)
//
// No AI and no paid service: one plain request per page of the register.
// Members only (is_member(), asked with the caller's own token), so the
// function is not an open relay to the register.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

const fail = (status: number, error: string) => json({ success: false, error }, status)

const NBS_TIMEOUT_MS = 20_000
/** The register pages its answer; a company with this many pages of accounts does not exist. */
const MAX_PAGES = 10

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return fail(405, 'Samo POST.')

  // ── WHO IS CALLING ──────────────────────────────────────────────────────
  const url = Deno.env.get('SUPABASE_URL')!
  const supabase = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!bearer) return fail(401, 'Prijavite se ponovo.')
  const { data: who, error: whoErr } = await supabase.auth.getUser(bearer)
  if (whoErr || !who?.user) return fail(401, 'Prijavite se ponovo.')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || ''
  if (!anonKey) return fail(500, 'Funkciji nedostaje SUPABASE_ANON_KEY.')
  const asCaller = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${bearer}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const member = await asCaller.rpc('is_member')
  if (member.error) return fail(500, `Uloga nije mogla da se proveri: ${member.error.message}`)
  if (member.data !== true) return fail(403, 'Registar pretražuju samo članovi firme.')

  // ── WHAT IS ASKED ───────────────────────────────────────────────────────
  let body: any = {}
  try { body = await req.json() } catch { /* empty body */ }
  const asked = queryFromBody(body)
  if ('error' in asked) return fail(400, asked.error)

  // ── THE REGISTER, PAGE BY PAGE ──────────────────────────────────────────
  const fetchPage = async (pageUrl: string): Promise<string> => {
    const res = await fetch(pageUrl, {
      headers: { 'Accept': 'text/html', 'Accept-Language': 'sr' },
      signal: AbortSignal.timeout(NBS_TIMEOUT_MS),
    })
    if (!res.ok) throw new RegisterHttpError(res.status)
    return await res.text()
  }
  let company: RegisterCompany | null
  try {
    // A second request within one lookup (a next page, or the matični broj
    // after an account) waits a second, as the bulk run does between partners.
    company = await lookupCompany(asked.query, fetchPage, MAX_PAGES,
      () => new Promise<void>(resolve => setTimeout(resolve, REGISTER_REQUEST_GAP_MS)))
  } catch (e) {
    if (e instanceof RegisterHttpError) return fail(502, e.message)
    return fail(502, `Registar NBS nije dostupan: ${e instanceof Error ? e.message : String(e)}`)
  }

  // Nobody found is an answer, not a failure: 200 with notFound, so the
  // caller can tell it from a register that could not be read.
  if (!company) return json({ success: false, notFound: true, error: notFoundMessage(asked.query) })
  return json({ success: true, ...company })
})
