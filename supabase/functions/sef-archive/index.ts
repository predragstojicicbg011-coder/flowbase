import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { handleSefArchive, SEF_TIMEOUT_MS } from './archive.ts'

// sef-archive: the SEF archive before books start -- the month-by-month pull
// of received and of issued invoices, an archive invoice's PDF on a click, and
// the PDFs of opening-balance invoices already linked. Everything it decides is in ./archive.ts; read its
// header first, above all the order of the caller check and the SEF "Seen"
// rule. This file only hands that code the request, the environment,
// supabase-js, `fetch` with a timeout, a clock and SHA-256, and turns its
// answer into a Response with the CORS headers a browser call needs.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// A hung connection would otherwise hold the run's lease until it expires.
// `SEF_TIMEOUT_MS` (60 s, as sef-pull and sef-fetch-invoice) lives in
// archive.ts, whose opening-pdfs deadline counts on it.

Deno.serve(async (req) => {
  const result = await handleSefArchive(
    {
      method: req.method,
      authorization: req.headers.get('Authorization'),
      json: () => req.json(),
    },
    {
      env: (name) => Deno.env.get(name),
      createClient: (url, key, options) =>
        createClient(url, key, options as Parameters<typeof createClient>[2]),
      fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(SEF_TIMEOUT_MS) }),
      now: () => Date.now(),
      sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      sha256Hex: async (bytes) => {
        // A copy, so the view is over a plain ArrayBuffer as `digest` is typed to want.
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))
        return Array.from(digest).map((b) => b.toString(16).padStart(2, '0')).join('')
      },
    },
  )
  if (typeof result.body === 'string') {
    return new Response(result.body, { status: result.status, headers: corsHeaders })
  }
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
})
