# Pozovi korisnika i izmena uloge — dizajn (kratak)

Datum: 2026-11-29. Vlasnik: Predrag. Odobreno u razgovoru 2026-11-29 („Da, kreni odmah“).

## Zašto
U FlowBase-u (pa i u MCFlow-u) „Pozovi korisnika“ zove `supabase.auth.admin.inviteUserByEmail` iz
pregledača sa anon ključem, i Supabase to odbija. Pozvani korisnik nema red u `profiles`, pa ne vidi
nijedan podatak (`members_only` → `is_member()`), a administrator ga ne vidi na listi, jer
`own_profile_only` daje svakome samo sopstveni red. Uz to, `own_profile_update` i `GRANT ALL` na
`profiles` dozvoljavaju svakom prijavljenom korisniku da sebi upiše `role = 'administrator'`.
Isti propust je Mintflow zatvorio u `20261029090000_a_profile_cannot_promote_itself.sql`, a pozivanje
rešio edge funkcijom `manage-user`.

## Odluke
- **Samo administrator** (`role = 'administrator'`, ne `owner`) vidi sve korisnike, poziva i menja
  ulogu i firme (**njegovo**, 2026-11-29).
- Migracija (FlowBase, verzija `20261129090000`): korisnik može da menja samo svoje `full_name`
  (kolonski grant, kao Mintflow); `anon` gubi sve na `profiles`; nijedan prijavljeni korisnik ne može
  da upiše ili obriše red; `caller_is_administrator()` (security definer, samo `administrator`);
  politika čitanja: sopstveni red ILI administrator.
- Edge funkcija `manage-user` (model: Mintflow `supabase/functions/manage-user/index.ts`):
  `invite` (email, ime, uloga, firme → poziv + red u `profiles` odmah) i `update` (uloga, firme, ime
  drugog korisnika). Pozivalac se proverava KAO ON SAM (anon klijent sa njegovim tokenom,
  `caller_is_administrator()`), i tek posle toga nastaje service-role klijent. Administrator ne može
  sebi da ukine ulogu administratora.
- Ekran Korisnici: dijalog poziva dobija ulogu i firme; izmena ide kroz funkciju; tekst na srpskom.
- Tri sitnice iz pregleda ekrana za lozinku: naslov „Promenite lozinku“ → „Nova lozinka“,
  „Odgovor:“ → „Supabase je odgovorio:“, „Radi samo jednom“ → „Može da se iskoristi samo jednom“.

## Redosled za vlasnika
FlowBase: db push (flowbase-demo) → `functions deploy manage-user` → git push. Zatim MCFlow (merge):
db push → `functions deploy manage-user` → git push.

## Prepušteno izvođaču
Imena pomoćnih funkcija, raspored testova, tačne rečenice (srpski, latinica, formalno „vi“, rečnik
`docs/recnik.md`).
