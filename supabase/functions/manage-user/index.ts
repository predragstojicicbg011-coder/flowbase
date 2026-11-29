import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { handleManageUser } from './manageUser.ts'

// manage-user: the administrator invites a user and changes a user's role,
// companies and name. Everything it decides is in ./manageUser.ts -- read its
// header first, above all the order of the caller check. This file only hands
// that code the request, the environment and supabase-js, and turns its answer
// into a Response with the CORS headers a browser call needs.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  const result = await handleManageUser(
    {
      method: req.method,
      authorization: req.headers.get('Authorization'),
      json: () => req.json(),
    },
    {
      env: (name) => Deno.env.get(name),
      createClient: (url, key, options) =>
        createClient(url, key, options as Parameters<typeof createClient>[2]),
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
