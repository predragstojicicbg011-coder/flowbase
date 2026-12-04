// FIRST, before the client exists: how the person arrived (a mail link's
// fragment, which supabase-js consumes and clears once the client is created).
// See src/arrival.ts.
import './arrival'
import { createClient } from '@supabase/supabase-js'
import { trackedFetch } from './services/inflight'

const supabaseUrl = process.env.REACT_APP_SUPABASE_URL!
const supabaseKey = process.env.REACT_APP_SUPABASE_ANON_KEY!

// ─────────────────────────────────────────────────────────────────────────────
// Ukljucivanje tipova iz seme (dva koraka):
//
//   1) npx supabase login
//   2) npm run gen:types          -> pravi src/types/database.ts
//
//   3) zatim ovdje odkomentarisi import i zamijeni createClient sa varijantom
//      ispod:
//
//        import type { Database } from './types/database'
//        export const supabase = createClient<Database>(supabaseUrl, supabaseKey, { ... })
//
// Nakon toga TypeScript hvata pogresna imena kolona, pogresne tipove u
// insert/update i nepostojece tabele. Ocekuj seriju gresaka pri prvom
// kompajliranju — to su stvarna neslaganja koda i seme.
// ─────────────────────────────────────────────────────────────────────────────
export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    autoRefreshToken: true,
    persistSession: true,
  },
  // Svaki zahtjev se broji dok traje; pocetni logo ceka da brojac stane na nulu
  // (src/services/inflight.ts, OpeningLogo.tsx).
  global: { fetch: trackedFetch() },
})
