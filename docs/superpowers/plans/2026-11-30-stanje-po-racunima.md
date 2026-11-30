# Stanje po računima Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On Novčani tok the owner sees, for any day, the exact balance of every company bank account: the opening balance (end of the day before `books_start()`) plus every statement line of that account since books start, with Halcom statements checked against the bank's own closing balance.

**Architecture:** Every statement line becomes its own row in `statement_lines` (account, number, date, the bank's signed amount in the account's currency), written by the two statement screens BEFORE any booking; the bookings point back at it (`transactions.statement_line_id`, `passthrough.statement_line_id`), so a balance reads only `statement_lines` and never a classification. Opening balances live on `company_bank_accounts`, set by the administrator through a definer function with an audit table; Halcom covers go to `statement_bank_balances`. Three invoker SQL functions compute balances, one account's days, and the banks without accounts, so the page never loads ledger history.

**Tech Stack:** CRA + React 19 + TypeScript (inline styles), Supabase Postgres (RLS, definer/invoker functions, triggers), Jest (`react-scripts test`, render + service tests), SQL tests under `supabase/tests` on a throwaway PostgreSQL 18.6 cluster.

**Spec:** `docs/superpowers/specs/2026-11-30-stanje-po-racunima-design.md` (FlowBase repo). Read it before every task.

## Global Constraints

- Repo: FlowBase `C:\Users\Predrag PC\flowbase`, branch `main`. MCFlow takes it only by merge, done by the controller after Task 6 (not a task here).
- UI copy: Serbian, Latin script, formal "vi", vocabulary from `docs/recnik.md` (Task 3 adds the section "Stanje po računima"). Tests pin every sentence. Wording the spec does not fix is set in this plan and marked *(plan wording)*.
- No client, partner or bank-customer names, no real account numbers, no real amounts in fixtures, comments or commit messages. Invent: firms "… Primer", accounts like `105-0000000000001-11`, e-mails `@primer.rs`. The owner types his own accounts and balances; nothing of his goes into code.
- Migrations: `supabase/migrations/20261130140000_racuni_firme_i_pocetno_stanje.sql` (Task 1), `supabase/migrations/20261130150000_redovi_izvoda_i_stanje_racuna.sql` (Task 2). Everything up to `20261130130000` is applied: never edit it.
- Every file under `supabase/` is LF only, 0 CR bytes: `tr -cd '\r' < FILE | wc -c` prints `0` (a `grep -c $'\r'` cannot tell).
- RLS on every new table, plus the restrictive `members_only` policy (`using (public.is_member()) with check (public.is_member())`) that 20261010090000 put on every table.
- Every definer function: `security definer`, `set search_path = public, pg_temp`, `revoke all … from public, anon`, a caller check as its first statement. Read/insert helpers that RLS already guards are `security invoker` and still pin `search_path = public, pg_temp`.
- Bars: administrator only = `public.caller_is_administrator()`; posting a statement = `public.can_write_books()` (administrator, owner, administrative assistant — the `transactions_insert` roles); deleting = `get_my_role() in ('administrator','owner')` (the `transactions_delete` bar); scope = `public.has_company_access(company_id)`.
- A balance is computed from `statement_lines` ONLY. No balance code reads `transactions.type`, `tx_subtype`, `amount`, `cashDirection` or `cashRowIsIn`.
- Existing figures unchanged: the Cash Flow period view, the 12-month line (`loadCashTimeline`, `CashPositionDialog`), Reports, the forecast. Their queries are not touched; `transactions` and `passthrough` gain one nullable column; insert payloads gain `statement_line_id` only when a line exists (spread, never `statement_line_id: null`).
- The opening balance date is `books_start() − 1 day`, never stored. `books_start()` null → no balance is computed and the screen says so.
- Period lock: `enforce_period_lock` is NOT replaced; it is attached to the two new tables on `statement_date`. The opening balance is not in a period and is not locked.
- Proof per SQL task: throwaway cluster from EMPTY. Copy `preamble.sql`, `build-base.sh`, `run.sh`, `noop.sql` from `C:\Users\PREDRA~1\AppData\Local\Temp\claude\ee22d7af6f698026\f13dddee-36d1-447a-ada1-5c451ebe3c83\scratchpad\sef-arhiva-pg\` into `…\scratchpad\stanje-pg\` and set `S=` in both scripts to the new folder. Then `bash "$S/build-base.sh" "C:/Users/Predrag PC/flowbase/supabase/migrations" 55493 fb <version of this task>` (builds every migration except this task's), `bash "$S/run.sh" 55493 t1 <this task's migration> twice <this task's test>` → `apply 1: ok`, `apply 2: ok`, `ALL TESTS PASSED`. Re-run `supabase/tests/delete_statement_cascade_test.sql` and `supabase/tests/pocetak_knjiga_i_zanemarene_test.sql` with their own migrations (each still `ALL TESTS PASSED`). Mutation-check: each listed mutant makes the test fail.
- Proof per TS task: `npx tsc --noEmit`; the touched tests; at the end `CI=true npx react-scripts test --watchAll=false --no-cache --maxWorkers=3` (a failed run with zero failing tests is the jest cache; `--no-cache` is the real count).
- Never: `git push`, any supabase command against a remote, a live database, reading `.env`/`.supabase-cli.env`. No `git add -A`, stash, reset, `checkout --`, amend, force. Commit by explicit pathspec; every message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Rejected now, booked later.** A row rejected at the first import of a file (its line is written, no booking), then the same file imported again and the row accepted: the balance moves exactly once, the booking links to the existing line, and deleting either batch removes the line only when no live booking of the other batch still uses it. Tests: Task 2 (`record_statement` twice, delete B2 keeps L1, delete B1 passes L1 to B3), Task 4 (re-import render test).
2. **The same account written two ways.** Settings holds `170-123456-11`, the Halcom file `170000000012345611`: they are one account. A Halcom account that is EUR in Settings, linked to another bank, or not linked to a bank, is refused with a sentence that names it. Tests: Task 4 (`statementAccount.test.ts`, BulkImport render).
3. **Reclassifying is not correcting.** In the statement editor, changing type, subtype, pass-through direction, category or partner leaves the line alone; changing the figure, moving it to the other box, or the date rewrites the line; removing a row deletes the line of a manual statement and keeps the line of a file statement. Tests: Task 5 (`lineCorrection` unit tests + editor render tests); Task 2 (updating a booking leaves `account_balances` unchanged).
4. **A statement of only rejected lines** (own transfers, FX purchase): it can be posted (`Proknjiži (0)` enabled when the account is known), it writes its lines and its import record and no transaction, it shows in the history, and "Obriši izvod" deletes it instead of answering "nema nijednu stavku". Tests: Task 2 (batch B4), Task 4 (render).
5. **Two accounts at one bank, two currencies.** A bank with two RSD accounts preselects nothing and refuses posting without a choice; an EUR statement never lands on an RSD account; totals are per currency and an account without an opening balance is left out of its total with a visible note. Tests: Task 4 and Task 5 (no preselect, refusals), Task 6 (`currencyTotals`, panel render).

---

### Task 1: Company accounts — bank link, opening balance, its audit, reading by company (SQL)

**Files:**
- Create: `supabase/migrations/20261130140000_racuni_firme_i_pocetno_stanje.sql`
- Create: `supabase/tests/racuni_firme_i_pocetno_stanje_test.sql`

**Interfaces:**
- Consumes: `public.caller_is_administrator()` (20261129090000), `public.has_company_access(uuid)`, `public.is_member()`, `public.is_admin()`, `public.banks`, `public.profiles(email)`.
- Produces:
  - `company_bank_accounts.bank_id uuid null references public.banks(id) on delete set null`
  - `company_bank_accounts.opening_balance numeric(18,2) not null default 0`
  - `company_bank_accounts.opening_balance_set boolean not null default false`
  - constraint `company_bank_accounts_opening_unset_is_zero check (opening_balance_set or opening_balance = 0)`
  - constraint `company_bank_accounts_id_company_key unique (id, company_id)` (target of Task 2's composite foreign keys)
  - `public.company_bank_accounts_opening_by_function() returns trigger` — `security invoker`; refuses, when `current_user in ('authenticated','anon')`, an INSERT with `opening_balance_set` true or `opening_balance <> 0`, and an UPDATE where either column is distinct from old; errcode `insufficient_privilege`, message `Početno stanje računa se menja samo u Podešavanjima → Profili firmi → Tekući računi. Ništa nije promenjeno.` Trigger `company_bank_accounts_opening_by_function` `before insert or update of opening_balance, opening_balance_set` (pattern of `invoices_opening_balance_by_function`, 20261130090000: a column revoke is a no-op beside the table grant).
  - table `public.company_account_opening_changes (id uuid pk default gen_random_uuid(), company_account_id uuid not null references public.company_bank_accounts(id) on delete cascade, changed_by uuid, changed_by_email text, changed_at timestamptz not null default now(), old_set boolean not null, old_amount numeric(18,2) not null, new_set boolean not null, new_amount numeric(18,2) not null)`; index `(company_account_id, changed_at desc)`. RLS: `members_only`; one policy `company_account_opening_changes_read for select to authenticated using (public.caller_is_administrator())`. Grants: `revoke all … from public, anon, authenticated; grant select to authenticated; grant all to service_role`.
  - `public.set_account_opening_balance(p_account_id uuid, p_amount numeric) returns void` — definer. First `if not coalesce(public.caller_is_administrator(), false)` → `insufficient_privilege`, `Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.` Account not found or `not public.has_company_access(company_id)` → errcode `no_data_found`, `Račun firme nije pronađen. Ništa nije promenjeno.` `p_amount` null → `(set=false, amount=0)`; else `(set=true, amount=round(p_amount, 2))`. Writes the account and ONE audit row (`changed_by = auth.uid()`, `changed_by_email` from `profiles`) only when `(set, amount)` changes. Granted to `authenticated` only.
  - SELECT on `company_bank_accounts`: drop policy `"authenticated can select"` (baseline `using (true)`), create `company_bank_accounts_select for select to authenticated using (public.has_company_access(company_id))`. The write policies of 20261010090000 (`is_admin()`) stay.
  - Self-checks at the end (house style of 20261130090000 §6): the three columns exist with their defaults; exactly one permissive SELECT policy on `company_bank_accounts` and its text contains `has_company_access(company_id)`; the trigger fires `BEFORE INSERT OR UPDATE OF opening_balance, opening_balance_set` and its function is NOT definer; `set_account_opening_balance` is definer, pinned, not executable by public/anon, executable by authenticated, and its source contains `if not coalesce(public.caller_is_administrator(), false) then`; `company_account_opening_changes` has RLS on, `members_only`, and authenticated holds no INSERT/UPDATE/DELETE on it.

- [ ] **Step 1: Write the SQL test** (header like `pocetak_knjiga_i_zanemarene_test.sql`; helper `pg_temp.rp_as(p_user text, p_sql text, p_role text default 'authenticated') returns text` = copy of `pk_as`, answering `sqlstate|message|result`). Fixtures: users `…f1` administrator, `…f2` owner, `…f3` manager with `company_access = {co}`, `…f4` administrative assistant with `company_access = {}`, `…f5` signed in without profile (e-mails `rp-test-fN@primer.rs`); companies `co` "Test firma (TEST-RP)" and `co2` "Druga firma (TEST-RP)"; banks `b1` (co), `b2` (co2); accounts `A1` (co, b1, `105-0000000000001-11`, RSD) and `A2` (co2, `105-0000000000002-22`, EUR). Assertions:
  ```sql
  -- 1 reading by company (Reports' query shape included)
  assert split_part(pg_temp.rp_as(F1, 'select count(*)::text from public.company_bank_accounts'), '|', 3) = '2';
  assert split_part(pg_temp.rp_as(F3, 'select count(*)::text from public.company_bank_accounts'), '|', 3) = '1';
  assert split_part(pg_temp.rp_as(F3, format('select count(*)::text from public.company_bank_accounts where company_id = %L and currency = ''RSD''', CO)), '|', 3) = '1';
  assert split_part(pg_temp.rp_as(F4, 'select count(*)::text from public.company_bank_accounts'), '|', 3) = '0';
  assert split_part(pg_temp.rp_as(F5, 'select count(*)::text from public.company_bank_accounts'), '|', 3) = '0';
  -- 2 no hand on the opening columns; the bank link stays writable by is_admin()
  assert pg_temp.rp_as(F2, format('update public.company_bank_accounts set opening_balance = 5, opening_balance_set = true where id = %L returning 1', A1))
       = '42501|Početno stanje računa se menja samo u Podešavanjima → Profili firmi → Tekući računi. Ništa nije promenjeno.|';
  assert split_part(pg_temp.rp_as(F2, format('update public.company_bank_accounts set bank_id = %L where id = %L returning bank_id::text', B1, A1)), '|', 1) = '00000';
  assert split_part(pg_temp.rp_as(F1, format('insert into public.company_bank_accounts (company_id, bank_name, account_number, opening_balance_set) values (%L, ''X'', ''105-0000000000003-33'', true) returning 1', CO)), '|', 1) = '42501';
  -- 3 the setter
  assert pg_temp.rp_as(F2, format('select public.set_account_opening_balance(%L, 100)::text', A1))
       = '42501|Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.|';
  assert split_part(pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 125000.505)::text', A1)), '|', 1) = '00000';
  assert (select opening_balance_set::text || '/' || opening_balance from public.company_bank_accounts where id = A1) = 'true/125000.51';
  assert (select count(*) from public.company_account_opening_changes where company_account_id = A1) = 1;
  assert (select old_set::text || '/' || old_amount || '/' || new_set || '/' || new_amount || '/' || changed_by_email
            from public.company_account_opening_changes where company_account_id = A1) = 'false/0.00/true/125000.51/rp-test-f1@primer.rs';
  perform pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 125000.51)::text', A1));   -- same value
  assert (select count(*) from public.company_account_opening_changes where company_account_id = A1) = 1;
  perform pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 0)::text', A1));           -- zero is a real balance
  assert (select opening_balance_set::text || '/' || opening_balance from public.company_bank_accounts where id = A1) = 'true/0.00';
  perform pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, null)::text', A1));        -- cleared
  assert (select opening_balance_set::text || '/' || opening_balance from public.company_bank_accounts where id = A1) = 'false/0.00';
  assert (select count(*) from public.company_account_opening_changes where company_account_id = A1) = 3;
  assert pg_temp.rp_as(F1, 'select public.set_account_opening_balance(''00000000-0000-4000-8000-000000000999'', 1)::text')
       = 'P0002|Račun firme nije pronađen. Ništa nije promenjeno.|';
  -- 4 a closed month does not lock the opening balance
  insert into public.closed_periods (company_id, period) values (CO, '2026-10-01');
  assert split_part(pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 10)::text', A1)), '|', 1) = '00000';
  -- 5 the audit is the administrator's to read
  assert split_part(pg_temp.rp_as(F2, 'select count(*)::text from public.company_account_opening_changes'), '|', 3) = '0';
  assert split_part(pg_temp.rp_as(F1, 'select count(*)::text from public.company_account_opening_changes'), '|', 3) = '4';
  assert split_part(pg_temp.rp_as(F1, format('insert into public.company_account_opening_changes (company_account_id, old_set, old_amount, new_set, new_amount) values (%L, false, 0, true, 1) returning 1', A1)), '|', 1) = '42501';
  -- 6 unset is zero; deleting the bank unlinks the account
  -- (as owner of the database) update … set opening_balance_set = false, opening_balance = 5 → sqlstate 23514
  -- delete from public.banks where id = B1 → (select bank_id from … where id = A1) is null
  ```
  Ends with `raise notice 'ALL TESTS PASSED'`.
- [ ] **Step 2: Run it before the migration exists:** `bash "$S/build-base.sh" "C:/Users/Predrag PC/flowbase/supabase/migrations" 55493 fb 20261130140000` then `bash "$S/run.sh" 55493 t1 "$S/noop.sql" once supabase/tests/racuni_firme_i_pocetno_stanje_test.sql` → FAIL (`column "opening_balance" … does not exist` / `function public.set_account_opening_balance(uuid, numeric) does not exist`).
- [ ] **Step 3: Write the migration** as listed under Produces, one `begin; … commit;`, idempotent (`add column if not exists`, `drop policy if exists`, `drop trigger if exists`, `create or replace`, constraints dropped by name before being added), header comment explaining: why a trigger and not a column revoke; why `has_company_access` (same scope as `transactions_select`); that rows with `company_id is null` become visible to administrator/owner only.
- [ ] **Step 4: Run** `bash "$S/run.sh" 55493 t1 supabase/migrations/20261130140000_racuni_firme_i_pocetno_stanje.sql twice supabase/tests/racuni_firme_i_pocetno_stanje_test.sql` → `apply 1: ok`, `apply 2: ok`, `ALL TESTS PASSED`. CR check prints `0` for both files. Mutants, each must FAIL the test: SELECT policy back to `using (true)`; setter asks `is_admin()` instead of `caller_is_administrator()`; trigger made `security definer`; audit written on an unchanged value; `round(p_amount, 2)` dropped.
- [ ] **Step 5: Commit**
  ```bash
  git add supabase/migrations/20261130140000_racuni_firme_i_pocetno_stanje.sql supabase/tests/racuni_firme_i_pocetno_stanje_test.sql
  git commit -m "feat(racuni): veza računa sa bankom, početno stanje i zapis promena (baza)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  ```

### Task 2: Statement lines, bank balances, account balances, statement delete (SQL)

**Files:**
- Create: `supabase/migrations/20261130150000_redovi_izvoda_i_stanje_racuna.sql`
- Create: `supabase/tests/redovi_izvoda_i_stanje_racuna_test.sql`

**Interfaces:**
- Consumes: Task 1 (`company_bank_accounts.bank_id`, `opening_balance`, `opening_balance_set`, `company_bank_accounts_id_company_key`); `public.books_start()`; `public.enforce_period_lock()`; `public.audit_trigger()`; `public.can_write_books()`, `get_my_role()`, `has_company_access(uuid)`, `is_member()`; `public.delete_statement_cascade(text, uuid)` as left by 20261125090000.
- Produces:
  - table `public.statement_lines`: `id uuid pk default gen_random_uuid()`, `company_id uuid not null`, `company_account_id uuid not null`, `import_batch_id uuid not null`, `statement_number text`, `statement_date date not null`, `amount numeric(18,2) not null check (amount <> 0)` (signed: + uplata, − isplata, in the account's currency), `dedup_key text`, `created_at timestamptz not null default now()`, `created_by uuid default auth.uid()`. FK `(company_account_id, company_id) references public.company_bank_accounts(id, company_id) on delete restrict`. Indexes: `statement_lines_account_date_idx (company_account_id, statement_date)`, `statement_lines_batch_idx (import_batch_id)`, unique `statement_lines_dedup_key_uidx (dedup_key) where dedup_key is not null`.
  - table `public.statement_bank_balances`: `id uuid pk`, `company_id uuid not null`, `company_account_id uuid not null`, `import_batch_id uuid not null`, `statement_number text not null`, `statement_date date not null`, `opening_balance numeric(18,2) not null`, `closing_balance numeric(18,2) not null`, `debit_total numeric(18,2) not null`, `credit_total numeric(18,2) not null`, `debit_count int not null`, `credit_count int not null`, `created_at timestamptz not null default now()`; same composite FK `on delete restrict`; unique `(company_account_id, statement_date, statement_number)`.
  - `transactions.statement_line_id uuid null references public.statement_lines(id) on delete set null`, `passthrough.statement_line_id` the same; partial indexes `where statement_line_id is not null`.
  - `import_logs.company_account_id uuid null references public.company_bank_accounts(id) on delete set null`.
  - RLS on both tables: `members_only` (restrictive); `<t>_select for select to authenticated using (public.has_company_access(company_id))`; `<t>_insert for insert to authenticated with check (public.get_my_role() in ('administrator','owner','administrative_assistant') and public.has_company_access(company_id))`. `statement_lines` also: `statement_lines_update for update` (same as insert, using and with check) and `statement_lines_delete for delete using (public.get_my_role() in ('administrator','owner') and public.has_company_access(company_id))`. `statement_bank_balances`: no update, no delete policy (only the cascade removes it).
  - Grants: `revoke all on both from public, anon, authenticated`; `statement_lines`: `grant select, insert, delete` + `grant update (statement_number, statement_date, amount)` to authenticated; `statement_bank_balances`: `grant select, insert` to authenticated; `grant all … to service_role`.
  - Triggers: `period_lock_statement_lines` and `period_lock_statement_bank_balances` `before insert or delete or update … for each row execute function public.enforce_period_lock('statement_date')`; `audit_statement_lines after insert or delete or update … execute function public.audit_trigger()`.
  - `public.record_statement(p_company_account_id uuid, p_import_batch_id uuid, p_lines jsonb, p_cover jsonb default null) returns jsonb` — `security invoker`, `volatile`, pinned. `p_lines` = array of `{"key": text|null, "statement_number": text|null, "date": "YYYY-MM-DD", "amount": number}`; `p_cover` = `{"statement_number","date","opening","closing","debit_total","credit_total","debit_count","credit_count"}` or null. In order: `if not coalesce(public.can_write_books(), false)` → `insufficient_privilege`, `Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.`; batch null → `invalid_parameter_value`, `Izvod nije naveden. Ništa nije zapisano.`; account not visible (select under RLS) → `no_data_found`, `Račun firme nije pronađen ili nemate pristup toj firmi. Ništa nije zapisano.`; per element n (1-based): missing date or amount null/0 → `invalid_parameter_value`, `Red izvoda {n} nema datum ili iznos. Ništa nije zapisano.`; a key already on ANOTHER account → `check_violation`, `Red izvoda {n} je već zapisan na drugom računu ({account_number}). Ništa nije zapisano.`; else `insert … on conflict (dedup_key) where dedup_key is not null do nothing returning id`, falling back to the existing id of that key. Cover: `insert … on conflict (company_account_id, statement_date, statement_number) do nothing`. Returns `{"ids": [uuid per element, in order], "inserted": <new lines>}`. Granted to authenticated.
  - `public.account_balances(p_company_ids uuid[], p_on date) returns table(company_account_id uuid, company_id uuid, bank_id uuid, bank_name text, account_number text, currency text, opening_set boolean, opening_balance numeric, inflow numeric, outflow numeric, balance numeric, last_statement_number text, last_statement_date date, last_cover_number text, last_cover_date date, last_cover_closing numeric, ours_at_last_cover numeric, first_cover_number text, first_cover_date date, first_cover_opening numeric, ours_before_first_cover numeric)` — `language sql stable security invoker`, pinned. Empty when `books_start()` or `p_on` is null. One row per visible account of `p_company_ids` (null = every visible company), ordered by bank name then account number. `bank_name = coalesce(banks.name, a.bank_name)`. With `bs = books_start()`: lines counted are `bs <= statement_date <= p_on`; `inflow = sum(amount) filter (amount > 0)`, `outflow = sum(-amount) filter (amount < 0)` (0, not null, when none); `balance = opening_balance + inflow − outflow`. Last statement = the counted line with the latest `statement_date`, then latest `created_at`. Last cover = cover with `bs <= statement_date <= p_on`, latest date, then highest numeric `statement_number`; `ours_at_last_cover = opening + sum(lines bs..cover date)`. First cover = earliest such cover (date, then lowest number); `ours_before_first_cover = opening + sum(lines bs..cover date − 1)`.
  - `public.account_daily(p_company_account_id uuid, p_to date) returns table(day date, statements text, inflow numeric, outflow numeric, balance numeric)` — invoker sql, pinned. Days with lines in `books_start() .. p_to` only, ascending; `statements = string_agg(distinct statement_number, ', ')` (null when none); `balance = opening + running sum` when `opening_balance_set`, else null.
  - `public.statement_banks_without_accounts(p_company_ids uuid[]) returns table(bank_id uuid, bank_name text, statements bigint)` — invoker sql, pinned. `import_logs` of type `bank_statement` or `manual_statement`, of those companies, with a `bank_id`, `date_to is null or date_to >= books_start()`, whose bank has no `company_bank_accounts` row with that `bank_id` in that company; grouped by bank, ordered by name. Empty when `books_start()` is null.
  - `public.delete_statement_cascade(p_batch_id text, p_deleted_by uuid default null) returns jsonb` replaced: 20261125090000's body word for word, plus (a) step 0 also refuses `Nemate pristup toj firmi.` when a line of the batch is outside `has_company_access(l.company_id)`; (b) step 0b's lock union gains `union all select l.company_id, l.statement_date from public.statement_lines l where l.import_batch_id = v_batch`; (c) new step 1b after the two soft deletes: lines with `import_batch_id = v_batch` that a live booking of ANOTHER batch points to (`transactions`/`passthrough`, `deleted_at is null`, `statement_line_id = l.id`, `import_batch_id is distinct from v_batch`) pass to that booking's batch (`update … set import_batch_id = <that batch>`, counted `n_kept`); every other line of the batch is deleted (`n_lines`); `delete from public.statement_bank_balances where import_batch_id = v_batch` (`n_covers`); (d) the "nema nijednu stavku" refusal fires only when `n_tx = 0 and n_pt = 0 and n_lines = 0 and n_kept = 0 and n_covers = 0`, same message and errcode; (e) the return object gains `'statement_lines_removed', n_lines, 'statement_lines_kept', n_kept, 'bank_balances_removed', n_covers`. A booking of this batch that pointed at another batch's line is soft-deleted as before and the line is NOT touched. Section C checks of 20261125090000 copied verbatim (they must still hold), plus: the body deletes from `statement_lines` and `statement_bank_balances`, and asks `has_company_access(l.company_id)` before the first update.
  - Self-checks: both tables have RLS, `members_only`, the policies above and no permissive DELETE on `statement_bank_balances`; authenticated holds no UPDATE on `statement_lines.dedup_key`, `company_account_id`, `company_id`, `import_batch_id`; `enforce_period_lock()` is called by exactly 6 enabled triggers; `record_statement`, `account_balances`, `account_daily`, `statement_banks_without_accounts` are NOT definer, are pinned, not executable by public/anon; `record_statement` source starts with the `can_write_books()` check.

- [ ] **Step 1: Write the SQL test** (helper `pg_temp.rs_as` = copy of `pk_as`). Fixtures: users `…g1` administrator, `…g2` owner, `…g3` manager (`company_access {co}`), `…g4` administrative assistant (`company_access {co}`), `…g5` no profile; `job_config books_start = '2026-11-01'` (written directly, as the owner of the database); company `co`; banks `b1` "Banka Primer", `b2` "Strana banka Primer"; accounts `R1` (b1, `105-0000000000001-11`, RSD, opening set 100000.00), `R2` (b1, `105-0000000000002-22`, RSD, opening not set), `E1` (b1, `105-0000000000003-33`, EUR, opening set 1000.00). Assertions:
  ```sql
  -- 1 record_statement (B1 on R1: three lines and the cover of statement 12)
  r := split_part(pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"k1","statement_number":"12","date":"2026-11-03","amount":-1500},
           {"key":"k2","statement_number":"12","date":"2026-11-03","amount":9000},
           {"key":"k3","statement_number":"12","date":"2026-11-03","amount":-250}]',
         '{"statement_number":"12","date":"2026-11-03","opening":100000,"closing":107250,"debit_total":1750,"credit_total":9000,"debit_count":2,"credit_count":1}')::text$q$, R1, B1)), '|', 3)::jsonb;
  assert (r ->> 'inserted')::int = 3 and jsonb_array_length(r -> 'ids') = 3;
  r2 := … the same call again …;
  assert (r2 ->> 'inserted')::int = 0 and r2 -> 'ids' = r -> 'ids';
  assert (select count(*) from public.statement_bank_balances where company_account_id = R1) = 1;
  assert pg_temp.rs_as(G3, format('select public.record_statement(%L, %L, ''[]'')::text', R1, B1))
       = '42501|Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.|';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"k1","date":"2026-11-03","amount":-1500}]')::text$q$, E1, B1))
       = '23514|Red izvoda 1 je već zapisan na drugom računu (105-0000000000001-11). Ništa nije zapisano.|';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":null,"date":"2026-11-03","amount":0}]')::text$q$, R1, B1))
       = '22023|Red izvoda 1 nema datum ili iznos. Ništa nije zapisano.|';
  -- 2 balances on 30.11 and on 02.11; a line before books start does not count
  … record_statement(R1, B0, '[{"key":"k0","date":"2026-10-31","amount":-999}]') …
  assert (select inflow || '/' || outflow || '/' || balance || '/' || last_statement_number || '/' || last_statement_date
            from public.account_balances(array[CO], '2026-11-30') where company_account_id = R1) = '9000.00/1750.00/107250.00/12/2026-11-03';
  assert (select last_cover_closing || '/' || ours_at_last_cover || '/' || first_cover_opening || '/' || ours_before_first_cover
            from public.account_balances(array[CO], '2026-11-30') where company_account_id = R1) = '107250.00/107250.00/100000.00/100000.00';
  assert (select inflow || '/' || balance || '/' || coalesce(last_statement_number, 'null')
            from public.account_balances(array[CO], '2026-11-02') where company_account_id = R1) = '0/100000.00/null';
  assert (select opening_set from public.account_balances(array[CO], '2026-11-30') where company_account_id = R2) = false;
  assert (select count(*) from public.account_balances(array[CO], '2026-11-30')) = 3;
  -- 3 a booking is not the balance: reclassify, re-amount and add legs to the booking of k2
  insert into public.transactions (…, import_batch_id, statement_line_id) values (…, B1, r -> 'ids' ->> 1) returning id into T1;
  update public.transactions set type = 'direct', tx_subtype = 'expense', amount = -1 where id = T1;
  insert two credit legs (type credit_payment, pl_impact true, import_batch_id null, statement_line_id null);
  assert (select balance from public.account_balances(array[CO], '2026-11-30') where company_account_id = R1) = 107250.00;
  -- 4 days (R2 gets one line +500 on 2026-11-04 in batch B6; it has no opening balance)
  assert (select string_agg(day || '/' || statements || '/' || inflow || '/' || outflow || '/' || balance, ';')
            from public.account_daily(R1, '2026-11-30')) = '2026-11-03/12/9000.00/1750.00/107250.00';
  assert (select count(*) from public.account_daily(R2, '2026-11-30')) = 1
     and (select balance from public.account_daily(R2, '2026-11-30')) is null;
  -- 5 banks without accounts: one b2 log dated 2026-11-10 counts, one dated to 2026-09-30 does not
  assert (select bank_name || '/' || statements from public.statement_banks_without_accounts(array[CO])) = 'Strana banka Primer/1';
  -- 6 RLS and column grants
  assert split_part(pg_temp.rs_as(G5, 'select count(*)::text from public.statement_lines'), '|', 3) = '0';
  assert split_part(pg_temp.rs_as(G4, format('update public.statement_lines set dedup_key = ''x'' where id = %L returning 1', L1)), '|', 1) = '42501';
  assert split_part(pg_temp.rs_as(G4, format('update public.statement_lines set amount = -1600 where id = %L returning 1', L1)), '|', 1) = '00000';
  assert split_part(pg_temp.rs_as(G4, format('with d as (delete from public.statement_lines where id = %L returning 1) select count(*)::text from d', L3)), '|', 3) = '0';
  -- 7 period lock: November closed refuses insert, update, delete of a line
  insert into public.closed_periods (company_id, period) values (CO, '2026-11-01');
  assert split_part(pg_temp.rs_as(G4, … record_statement(R1, B9, '[{"key":"k9","date":"2026-11-05","amount":5}]') …), '|', 1) = '23514';
  assert split_part(pg_temp.rs_as(G2, format('update public.statement_lines set amount = 1 where id = %L returning 1', L1)), '|', 1) = '23514';
  delete from public.closed_periods where company_id = CO and period = '2026-11-01';
  -- 8 delete cascade (Review Focus 1 and 4)
  --   B1 = k1,k2,k3 + cover + import_log; k2 booked by T1 in B1; k1 booked later by T2 in batch B2.
  assert split_part(pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', B2)), '|', 3)::jsonb
         @> '{"transactions_deleted":1,"statement_lines_removed":0,"statement_lines_kept":0,"bank_balances_removed":0}';
  assert (select import_batch_id from public.statement_lines where id = L1) = B1;
  --   k1 booked again by T3 in B3; deleting B1 removes k2,k3 and the cover, and passes k1 to B3
  assert split_part(pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', B1)), '|', 3)::jsonb
         @> '{"transactions_deleted":1,"statement_lines_removed":2,"statement_lines_kept":1,"bank_balances_removed":1,"statement_records_removed":1}';
  assert (select import_batch_id from public.statement_lines where id = L1) = B3;
  --   B4: two lines, no booking, one import_log (all rows rejected)
  assert split_part(pg_temp.rs_as(G2, format('select public.delete_statement_cascade(%L)::text', B4)), '|', 3)::jsonb
         @> '{"transactions_deleted":0,"statement_lines_removed":2,"statement_records_removed":1}';
  assert pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', B4)) like 'P0002|Izvod % nema nijednu stavku%';
  --   B5: lines only, dated 2026-11-05 (recorded while November was open), then November closed →
  --   refused before any write, Serbian
  insert into public.closed_periods (company_id, period) values (CO, '2026-11-01');
  assert pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', B5)) like '23514|Ništa nije obrisano: izvod ima stavke u zaključanom periodu 2026-11%';
  assert (select count(*) from public.statement_lines where import_batch_id = B5) = 2;
  assert pg_temp.rs_as(G3, format('select public.delete_statement_cascade(%L)::text', B5)) = '42501|Samo administrator ili vlasnik može da obriše izvod.|';
  -- 9 an account with lines cannot be deleted
  -- delete from public.company_bank_accounts where id = R1 → sqlstate 23503
  ```
- [ ] **Step 2: Run before the migration:** `bash "$S/build-base.sh" "C:/Users/Predrag PC/flowbase/supabase/migrations" 55493 fb 20261130150000`; `bash "$S/run.sh" 55493 t2 "$S/noop.sql" once supabase/tests/redovi_izvoda_i_stanje_racuna_test.sql` → FAIL (`function public.record_statement(uuid, uuid, unknown, unknown) does not exist`).
- [ ] **Step 3: Write the migration** (one `begin; … commit;`, idempotent; header comment: why the bookings point at the line and not the reverse; why lines are written before bookings; line ownership on delete; why Halcom lines carry the cover's date — Task 4).
- [ ] **Step 4: Run** `bash "$S/run.sh" 55493 t2 supabase/migrations/20261130150000_redovi_izvoda_i_stanje_racuna.sql twice supabase/tests/redovi_izvoda_i_stanje_racuna_test.sql` → `ALL TESTS PASSED`; re-run `delete_statement_cascade_test.sql` (with 20261125090000) and `racuni_firme_i_pocetno_stanje_test.sql` (with Task 1's migration) → both `ALL TESTS PASSED`; CR check `0`. Mutants that must fail: `>= bs` dropped from the balance filter; cover fallback to the first date instead of the last; `n_kept` pass-over removed (line deleted instead); lines' months left out of step 0b; `on conflict do nothing` replaced by plain insert; `can_write_books()` check removed.
- [ ] **Step 5: Commit**
  ```bash
  git add supabase/migrations/20261130150000_redovi_izvoda_i_stanje_racuna.sql supabase/tests/redovi_izvoda_i_stanje_racuna_test.sql
  git commit -m "feat(izvodi): redovi izvoda, bankino stanje i stanje po računima (baza)" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  ```

### Task 3: Settings — bank link and opening balance per account

**Files:**
- Create: `src/services/companyAccounts.ts`, `src/services/accountOpening.ts`, `src/components/CompanyAccountsPanel.tsx`
- Modify: `src/pages/Settings.tsx` (the "🏦 Tekući računi" block of `CompanyProfilesTab`, lines ~111–200 and ~268–320, moves into the new component), `docs/recnik.md` (new section "Stanje po računima")
- Test: `src/services/accountOpening.test.ts`, `src/components/CompanyAccountsPanel.render.test.tsx`

**Interfaces:**
- Consumes: Task 1 (`bank_id`, `opening_balance`, `opening_balance_set`, `set_account_opening_balance`, `company_account_opening_changes`); `loadBooksStart`, `srDate` (`src/services/sef/archiveClient.ts`); `runWrite` (`src/services/writeOrder.ts`); `fmtNum` (`src/utils/formatters.ts`); `formatAccount` (`src/services/bankCodes.ts`).
- Produces:
  - `companyAccounts.ts`: `export interface CompanyAccount { id: string; company_id: string; bank_id: string | null; bank_name: string; account_number: string; currency: string; is_primary: boolean; swift: string | null; iban: string | null; opening_balance: number; opening_balance_set: boolean }`; `export async function loadCompanyAccounts(client: { from: (t: string) => any }, companyId: string): Promise<CompanyAccount[]>` (`select('*').eq('company_id', companyId).order('is_primary', { ascending: false })`, numbers coerced with `Number`, missing new columns read as `bank_id: null, opening_balance: 0, opening_balance_set: false`; throws `Računi firme nisu učitani: {message}`).
  - `accountOpening.ts`: `parseOpeningInput(text: string): number | null | 'invalid'`; `openingText(a: Pick<CompanyAccount, 'opening_balance' | 'opening_balance_set'>): string` (`fmtNum(amount)` or `nije uneto`); `openingLine(booksStart: string | null, a: CompanyAccount): string`; `saveOpeningBalance(client, accountId: string, amount: number | null): Promise<{ ok: boolean; message: string | null }>` (rpc `set_account_opening_balance`, `{ p_account_id, p_amount }`; the server's message on error); `export interface OpeningChange { company_account_id: string; changed_by_email: string | null; changed_at: string; old_set: boolean; old_amount: number; new_set: boolean; new_amount: number }`; `loadOpeningChanges(client, accountIds: string[]): Promise<Record<string, OpeningChange>>` (latest per account); `openingChangeText(c: OpeningChange): string`; `accountInUseText(accountNumber: string): string`.
  - `CompanyAccountsPanel` default export, props `{ companyId: string; canEdit: boolean }` (`canEdit` = `canManageSettings`, administrator only). Loads accounts, the company's `banks` (`id,name`), books start, and — when `canEdit` — the opening changes.
- Copy *(plan wording unless the spec fixes it)*:
  - bank select label `Banka iz uvoza`, empty option `— nije povezan —`; under an unlinked account (everyone sees it): `Nije povezan sa bankom iz uvoza — izvodi ne mogu da se vežu za ovaj račun.`
  - `openingLine`: books start set → `Početno stanje na kraju {dd.mm.yyyy}: {fmtNum} {currency}` or `Početno stanje na kraju {dd.mm.yyyy}: nije uneto`; books start null → `Početno stanje: početak knjiga nije podešen (Podešavanja → SEF).`
  - buttons `Unesi početno stanje` (not set) / `Izmeni početno stanje` (set), `Sačuvaj`, `Otkaži`, `Obriši početno stanje`; invalid input `Upišite iznos, npr. 125000,50 ili -300.`
  - confirm change `Početno stanje pomera sva stanja računa {formatAccount(n)}. Promeniti sa {staro} na {novo}?` (staro/novo via `openingText`); confirm clear `Obrisati početno stanje računa {formatAccount(n)}? Stanje tog računa se ne računa dok se ponovo ne unese.`
  - `openingChangeText`: `Poslednja promena: {email ili 'nepoznat korisnik'}, {dd.mm.yyyy HH:mm u Europe/Belgrade} — {staro} → {novo}`
  - `accountInUseText`: `Račun {formatAccount(n)} ima zapisane redove izvoda i ne može da se obriše.` (asked by a `statement_lines` head count before the delete; the foreign key is the guard).
  - `docs/recnik.md`, section "Stanje po računima": Account balances → Stanje po računima; Balance on (date) → Stanje na dan; Opening balance (account) → Početno stanje; Statement line → Red izvoda; Bank's balance check → Banka kaže / slaže se / razlika; Last statement → Poslednji izvod; Daily view → Dnevni pregled; Bank from the import → Banka iz uvoza; Company account → Račun firme.

- [ ] **Step 1: Write the failing tests.**
  ```ts
  // accountOpening.test.ts
  it.each([
    ['', null], ['125000,50', 125000.5], ['125.000,50', 125000.5], ['125000.50', 125000.5],
    ['1.234', 1234], ['12.50', 12.5], ['-300', -300], [' 0 ', 0], ['abc', 'invalid'], ['1,2,3', 'invalid'],
  ])('parseOpeningInput(%p) is %p', (text, v) => expect(parseOpeningInput(text)).toBe(v))
  it('says the opening of a set account, and of one never entered', () => {
    const a = { id: 'a1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer', account_number: '105-0000000000001-11',
      currency: 'RSD', is_primary: true, swift: null, iban: null, opening_balance: 125000.5, opening_balance_set: true }
    expect(openingLine('2026-11-01', a)).toBe('Početno stanje na kraju 31.10.2026: 125.000,50 RSD')
    expect(openingLine('2026-11-01', { ...a, opening_balance: 0, opening_balance_set: false })).toBe('Početno stanje na kraju 31.10.2026: nije uneto')
    expect(openingLine('2026-11-01', { ...a, opening_balance: 0 })).toBe('Početno stanje na kraju 31.10.2026: 0,00 RSD')
    expect(openingLine(null, a)).toBe('Početno stanje: početak knjiga nije podešen (Podešavanja → SEF).')
  })
  it('names who changed it, when, and from what to what', () => {
    expect(openingChangeText({ company_account_id: 'a1', changed_by_email: 'admin@primer.rs', changed_at: '2026-11-30T09:15:00Z',
      old_set: false, old_amount: 0, new_set: true, new_amount: 125000.5 }))
      .toBe('Poslednja promena: admin@primer.rs, 30.11.2026 10:15 — nije uneto → 125.000,50')
  })
  it('saves through the function and hands back its sentence', async () => {
    const rpc = jest.fn(async () => ({ data: null, error: { message: 'Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.' } }))
    expect(await saveOpeningBalance({ rpc } as any, 'a1', 10)).toEqual({ ok: false, message: 'Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.' })
    expect(rpc).toHaveBeenCalledWith('set_account_opening_balance', { p_account_id: 'a1', p_amount: 10 })
  })
  ```
  `CompanyAccountsPanel.render.test.tsx` (supabase mock in the style of `BulkImport.refund.render.test.tsx`, with `rpc` recorded; `books_start` answers `'2026-11-01'`; accounts `a1` linked to `b1` with opening 125000.5 set, `a2` unlinked, not set; `window.confirm` mocked to `true`):
  - `it('shows each account with its bank link and its opening balance')` → `getByText('Početno stanje na kraju 31.10.2026: 125.000,50 RSD')`, `getByText('Početno stanje na kraju 31.10.2026: nije uneto')`, `getByText('Nije povezan sa bankom iz uvoza — izvodi ne mogu da se vežu za ovaj račun.')`, the `Banka iz uvoza` select of `a1` has value `b1`.
  - `it('lets the administrator enter an opening balance, asking first')` → click `Unesi početno stanje` on `a2`, type `250.000,00`, click `Sačuvaj` → `confirm` called with `Početno stanje pomera sva stanja računa 105-0000000000002-22. Promeniti sa nije uneto na 250.000,00?`; `rpc` called with `('set_account_opening_balance', { p_account_id: 'a2', p_amount: 250000 })`.
  - `it('refuses a figure it cannot read')` → type `abc`, `Sačuvaj` → `getByText('Upišite iznos, npr. 125000,50 ili -300.')`, no rpc call.
  - `it('shows the last change to the administrator')` → `getByText('Poslednja promena: admin@primer.rs, 30.11.2026 10:15 — nije uneto → 125.000,50')`.
  - `it('shows the owner the balances and no buttons')` (`canEdit=false`) → no `Unesi početno stanje`, no `Izmeni početno stanje`, the select disabled, no read of `company_account_opening_changes`.
  - `it('changes the bank link with an update of bank_id only')` → change `a2`'s select to `b1` → recorded write `{ table: 'company_bank_accounts', op: 'update', payload: { bank_id: 'b1' } }`.
  - `it('refuses to delete an account with statement lines')` → `statement_lines` head count 3 → `window.alert` called with `Račun 105-0000000000001-11 ima zapisane redove izvoda i ne može da se obriše.`, no delete written.
  - `it('offers the bank link when adding an account')` → the add form has `Banka iz uvoza`; the inserted payload carries `bank_id`.
- [ ] **Step 2: Run** `CI=true npx react-scripts test --watchAll=false --no-cache src/services/accountOpening.test.ts src/components/CompanyAccountsPanel.render.test.tsx` → FAIL (modules not found).
- [ ] **Step 3: Implement** the three modules; in `Settings.tsx` replace the accounts block with `<CompanyAccountsPanel companyId={selectedCompany.id} canEdit={canEdit} />` and remove `bankAccounts`, `companyBanks`, `newBankName…newIsPrimary`, `addBankAccount`, `deleteBankAccount`, `setPrimaryAccount`, `currencyColor` from `CompanyProfilesTab` (moved unchanged into the panel, plus `bank_id`). Styles from `settingsStyles` (exported). Add the recnik section.
- [ ] **Step 4: Run** the two test files → PASS; `npx tsc --noEmit`; full suite.
- [ ] **Step 5: Commit**
  ```bash
  git add src/services/companyAccounts.ts src/services/accountOpening.ts src/services/accountOpening.test.ts src/components/CompanyAccountsPanel.tsx src/components/CompanyAccountsPanel.render.test.tsx src/pages/Settings.tsx docs/recnik.md
  git commit -m "feat(podesavanja): banka iz uvoza i početno stanje po računu" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  ```

### Task 4: Bulk import — account choice, Halcom by its own number, a line for every row

**Files:**
- Create: `src/services/statementAccount.ts`, `src/services/statementLines.ts`
- Modify: `src/components/BulkImport.tsx` (state near 561; `handleFile` ~1030–1039; `postAccepted` ~1367–1966; upload step ~2105; review footer ~3201); existing Halcom render tests that post (`grep -l "SAMPLE_LINES\|halcomLine" src/components/*.test.tsx`, then those that click `Proknjiži`)
- Test: `src/services/statementAccount.test.ts`, `src/services/statementLines.test.ts`, `src/components/BulkImport.accounts.render.test.tsx`

**Interfaces:**
- Consumes: Task 2 (`record_statement`, `statement_line_id`, `import_logs.company_account_id`); Task 3 (`CompanyAccount`, `loadCompanyAccounts`); `sameAccountNumber` (`partnerAccountChoice.ts`), `formatAccount` (`bankCodes.ts`), `HalcomCover`, `HalcomLine` (`halcomStatement.ts`), `isoDate` (`statementLineEdit.ts`).
- Produces:
  - `statementAccount.ts`:
    - `accountsOfBank(accounts: CompanyAccount[], bankId: string): CompanyAccount[]`
    - `preselectAccount(accounts: CompanyAccount[], bankId: string, currency: string | null): string` — the id of the only account of that bank in that currency, else `''`.
    - `statementCurrencyOf(currencies: string[]): { currency: string | null; mixed: string[] }` — distinct, sorted, `currency` null when 0 or >1.
    - `export interface StatementTarget { account: CompanyAccount | null; why: string | null }`
    - `chooseStatementAccount(i: { accounts: CompanyAccount[]; banks: { id: string; name: string }[]; bankId: string; chosenId: string; currencies: string[]; halcomOwnAccounts: string[] | null }): StatementTarget`. Halcom (`halcomOwnAccounts !== null`): more than one → `halcomMany`; the account found by `sameAccountNumber` among ALL accounts (else `halcomMissing`), `currency !== 'RSD'` → `halcomNotRsd`, `bank_id === null` → `halcomNoBank`, `bank_id !== bankId` → `halcomOtherBank` (with that bank's name). Otherwise: no account of the bank → `{ account: null, why: null }` (posts as today, no lines); mixed currencies → `mixed`; nothing chosen → `required`; chosen currency ≠ statement currency → `mismatch`.
    - `rowCurrencyProblem(rows: { currency: string }[], positions: number[], account: CompanyAccount): string | null` — first row whose currency differs, as `rowMismatch(position, …)`.
    - `export const STATEMENT_ACCOUNT_TEXT` *(plan wording)*:
      ```ts
      halcomMissing: (n: string) => `Račun ${n} iz izvoda nije među računima firme. Dodajte ga u Podešavanja → Profili firmi → Tekući računi i povežite sa bankom, pa ponovo učitajte izvod.`,
      halcomNotRsd: (n: string, cur: string) => `Račun ${n} je u Podešavanjima vođen u valuti ${cur}, a Halcom izvod se čita u dinarima.`,
      halcomNoBank: (n: string) => `Račun ${n} nije povezan sa bankom iz uvoza. Povežite ga u Podešavanjima → Profili firmi → Tekući računi.`,
      halcomOtherBank: (n: string, bank: string) => `Račun ${n} je u Podešavanjima vezan za banku ${bank}. Izaberite tu banku pa ponovo učitajte izvod.`,
      halcomMany: (list: string) => `Izvod ima stavke sa više računa firme (${list}). Uvezite svaki račun posebno.`,
      mixed: (list: string) => `Izvod ima stavke u više valuta (${list}), a stanje računa se vodi u jednoj.`,
      required: 'Izaberite račun firme na koji ide ovaj izvod.',
      mismatch: (n: string, acc: string, stmt: string) => `Račun ${n} vodi se u valuti ${acc}, a izvod je u ${stmt}.`,
      rowMismatch: (i: number, cur: string, n: string, acc: string) => `Stavka ${i} je u valuti ${cur}, a račun ${n} vodi se u ${acc}.`,
      noAccounts: 'Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.',
      fromFile: (n: string, cur: string) => `Račun iz izvoda: ${n} (${cur})`,
      footer: (n: string, k: number) => ` · na stanje računa ${n} ide redova izvoda: ${k}`,
      linesFailed: (msg: string) => `Redovi izvoda nisu zapisani: ${msg}.`,
      ```
      Account numbers in every sentence are `formatAccount(...)`. Callers append ` Ništa nije proknjiženo.` (BulkImport) or ` Ništa nije sačuvano.` (statement dialog).
  - `statementLines.ts`:
    - `export interface StatementLineInput { key: string | null; statementNumber: string | null; date: string; amount: number }`
    - `export interface BankCover { statementNumber: string; date: string; opening: number; closing: number; debitTotal: number; creditTotal: number; debitCount: number; creditCount: number }`
    - `recordStatement(client: { rpc: (fn: string, args: object) => any }, accountId: string, batchId: string, lines: StatementLineInput[], cover?: BankCover | null): Promise<{ ids: string[]; inserted: number }>` — rpc `record_statement` with `{ p_company_account_id, p_import_batch_id, p_lines: [{ key, statement_number, date, amount }], p_cover: { statement_number, date, opening, closing, debit_total, credit_total, debit_count, credit_count } | null }`; throws `Error(server message)` on error, and `Error('baza nije vratila redove izvoda')` when `ids` is missing or its length differs from `lines`.
    - `signedBankAmount(debit: number | null | undefined, credit: number | null | undefined): number` — `round2((credit || 0) − (debit || 0))`.
    - `coverFromHalcom(cover: HalcomCover, statementNumber: string): BankCover` — paras / 100, `date = isoDate(cover.date)`, `statementNumber` = the booked number (`halcomStatementNumber`).
  - `BulkImport.tsx` behaviour:
    - Loads `loadCompanyAccounts(company)` when the company changes. Upload step: under the bank select, `Račun firme` select (`{formatAccount(number)} · {currency}`, empty option `Izaberite račun…`) shown when the bank has accounts and the file is not Halcom; `noAccounts` note when it has none; for a Halcom file `fromFile(...)` instead of the select. Preselect with `preselectAccount(accounts, bank, statementCurrencyOf(rows' currencies).currency)` when bank or rows change.
    - `handleFile` (Halcom branch) keeps `halcomOwnAccounts = distinct([cover?.ownAccount, ...lines.map(l => l.ownAccount)] without '')` and `halcomCover = cover ? coverFromHalcom(cover, statementNumber) : null`; both null for other formats (reset on every file).
    - Review step: `target = chooseStatementAccount(...)`; `target.why` shown above the rows (`div`, `aria-live="polite"`, amber; NOT `role="alert"`, which the Halcom note uses) followed by ` Ništa nije proknjiženo.`; the post button is disabled while `why` is set. `lineRows = rows.filter(r => !r.already_imported && signedBankAmount(r.parsed.debit, r.parsed.credit) !== 0)` (accepted, rejected and pending alike). Button enabled when `!target.why && (accepted > 0 || (target.account && lineRows.length > 0))`; label stays `Proknjiži ({accepted})`; footer `Biće proknjiženo stavki: {accepted}` + `footer(...)` when `target.account`.
    - `postAccepted`: `importBatchId` created first; `target` recomputed (refuse with `why` + ` Ništa nije proknjiženo.`, nothing written); after the rate pre-flight and BEFORE `bookPreBooksPicks`, when `target.account`: `recordStatement(supabase, account.id, importBatchId, lineRows.map(r => ({ key: r.import_hash, statementNumber: r.parsed.statement_number || null, date: halcomCover ? halcomCover.date : formatDate(r.parsed.date), amount: signedBankAmount(r.parsed.debit, r.parsed.credit) })), halcomCover)`; failure → `setAnalyzeError(linesFailed(msg) + ' Ništa nije proknjiženo.')`, back to review, nothing booked. `lineIdOf[import_hash] = ids[i]`. The bank-line `transactions` insert and the `passthrough` insert spread `...(lineIdOf[row.import_hash] ? { statement_line_id: lineIdOf[row.import_hash] } : {})`; credit legs and currency-difference rows get none. `import_logs` insert spreads `company_account_id` when `target.account`, takes its `date_from/date_to` from `lineRows` when `target.account` (else from `accepted`, as today), and its note gains ` · redova izvoda na računu: {inserted}` *(plan wording)* when `target.account`.

- [ ] **Step 1: Write the failing tests.**
  ```ts
  // statementAccount.test.ts
  const acc = (o: Partial<CompanyAccount> = {}): CompanyAccount => ({ id: 'a1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer',
    account_number: '105-0000000000001-11', currency: 'RSD', is_primary: false, swift: null, iban: null, opening_balance: 0, opening_balance_set: false, ...o })
  const banks = [{ id: 'b1', name: 'Banka Primer' }, { id: 'b2', name: 'Druga banka Primer' }]
  const base = { banks, bankId: 'b1', chosenId: '', currencies: ['RSD'], halcomOwnAccounts: null }
  it('preselects the only account of the bank in the statement currency', () =>
    expect(preselectAccount([acc(), acc({ id: 'a2', currency: 'EUR' })], 'b1', 'RSD')).toBe('a1'))
  it('preselects nothing with two accounts of the bank in that currency (Review Focus 5)', () =>
    expect(preselectAccount([acc(), acc({ id: 'a2', account_number: '105-0000000000002-22' })], 'b1', 'RSD')).toBe(''))
  it('posts as today when the bank has no account', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ bank_id: 'b2' })] })).toEqual({ account: null, why: null }))
  it('requires a choice when the bank has accounts', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc(), acc({ id: 'a2' })] }).why).toBe('Izaberite račun firme na koji ide ovaj izvod.'))
  it('refuses an EUR statement on an RSD account', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc()], chosenId: 'a1', currencies: ['EUR'] }).why)
      .toBe('Račun 105-0000000000001-11 vodi se u valuti RSD, a izvod je u EUR.'))
  it('refuses a file in two currencies', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc()], chosenId: 'a1', currencies: ['RSD', 'EUR'] }).why)
      .toBe('Izvod ima stavke u više valuta (EUR, RSD), a stanje računa se vodi u jednoj.'))
  it('Halcom finds the account however Settings wrote it (Review Focus 2)', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ id: 'h1', account_number: '170-123456-11' })],
      halcomOwnAccounts: ['170-0000000123456-11'] }).account?.id).toBe('h1'))
  it('Halcom refuses an account not in Settings, naming it', () =>
    expect(chooseStatementAccount({ ...base, accounts: [], halcomOwnAccounts: ['170-0000000123456-11'] }).why)
      .toBe('Račun 170-0000000123456-11 iz izvoda nije među računima firme. Dodajte ga u Podešavanja → Profili firmi → Tekući računi i povežite sa bankom, pa ponovo učitajte izvod.'))
  it('Halcom refuses an EUR account', () =>
    expect(chooseStatementAccount({ ...base, accounts: [acc({ account_number: '170-0000000123456-11', currency: 'EUR' })], halcomOwnAccounts: ['170-0000000123456-11'] }).why)
      .toBe('Račun 170-0000000123456-11 je u Podešavanjima vođen u valuti EUR, a Halcom izvod se čita u dinarima.'))
  it('Halcom refuses an account of another bank, and one with no bank', () => {
    const own = ['170-0000000123456-11']
    expect(chooseStatementAccount({ ...base, accounts: [acc({ account_number: own[0], bank_id: 'b2' })], halcomOwnAccounts: own }).why)
      .toBe('Račun 170-0000000123456-11 je u Podešavanjima vezan za banku Druga banka Primer. Izaberite tu banku pa ponovo učitajte izvod.')
    expect(chooseStatementAccount({ ...base, accounts: [acc({ account_number: own[0], bank_id: null })], halcomOwnAccounts: own }).why)
      .toBe('Račun 170-0000000123456-11 nije povezan sa bankom iz uvoza. Povežite ga u Podešavanjima → Profili firmi → Tekući računi.')
  })
  it('Halcom refuses a file of two own accounts', () =>
    expect(chooseStatementAccount({ ...base, accounts: [], halcomOwnAccounts: ['170-0000000123456-11', '160-0000000000000-99'] }).why)
      .toBe('Izvod ima stavke sa više računa firme (170-0000000123456-11, 160-0000000000000-99). Uvezite svaki račun posebno.'))
  // statementLines.test.ts
  it('signs the bank amount from the two boxes', () => {
    expect(signedBankAmount(1500, null)).toBe(-1500); expect(signedBankAmount(null, 9000)).toBe(9000)
    expect(signedBankAmount(0.1, 0.3)).toBe(0.2)
  })
  it('turns a Halcom cover into dinars at the booked number', () =>
    expect(coverFromHalcom({ ownAccount: '170-0000000123456-11', date: '10.10.2026', statementNumber: '41', openingParas: 5000000,
      debitCount: 2, debitParas: 150000, creditCount: 1, creditParas: 900000, closingParas: 5750000 }, '1041'))
      .toEqual({ statementNumber: '1041', date: '2026-10-10', opening: 50000, closing: 57500, debitTotal: 1500, creditTotal: 9000, debitCount: 2, creditCount: 1 }))
  it('sends the lines and the cover in the function\'s keys', async () => {
    const rpc = jest.fn(async () => ({ data: { ids: ['l1'], inserted: 1 }, error: null }))
    await recordStatement({ rpc }, 'a1', 'batch', [{ key: 'h', statementNumber: '12', date: '2026-11-03', amount: -1500 }], null)
    expect(rpc).toHaveBeenCalledWith('record_statement', { p_company_account_id: 'a1', p_import_batch_id: 'batch',
      p_lines: [{ key: 'h', statement_number: '12', date: '2026-11-03', amount: -1500 }], p_cover: null })
  })
  it('throws when the database hands back fewer ids than lines', async () =>
    await expect(recordStatement({ rpc: async () => ({ data: { ids: [], inserted: 0 }, error: null }) }, 'a1', 'b', [{ key: null, statementNumber: null, date: '2026-11-03', amount: 1 }]))
      .rejects.toThrow('baza nije vratila redove izvoda'))
  ```
  `BulkImport.accounts.render.test.tsx` (mock of `BulkImport.refund.render.test.tsx` plus `rpc` recorded and answering `record_statement` with `{ ids: p_lines.map((_, i) => 'line-' + i), inserted: p_lines.length }`; Halcom files from `halcomStatement.fixture`; bank `b1`):
  - `it('a bank with no account posts as before: no lines, no account picker')` → `getByText('Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.')`; after posting, no `record_statement` call; the `transactions` insert payload has no `statement_line_id` key; the `import_logs` payload has no `company_account_id` key.
  - `it('Halcom with its account: a line for every row, the cover, bookings linked')` (account `h1`, `170-123456-11`, bank `b1`, RSD) → `getByText('Račun iz izvoda: 170-0000000123456-11 (RSD)')`; accept row 1, reject row 2, leave row 3 pending, post → one `record_statement` call with `p_company_account_id: 'h1'`, `p_lines.length === 3`, every `date === '2026-10-10'`, `p_lines.reduce((s, l) => s + l.amount, 0) === 7500`, `p_cover` equal to `coverFromHalcom` of `SAMPLE_COVER` at `'41'`; the one `transactions` bank-line insert carries `statement_line_id: 'line-0'`; the `import_logs` payload carries `company_account_id: 'h1'`; `record_statement` was called before the first `transactions` insert.
  - `it('Halcom without its account refuses and names the number (Review Focus 2)')` → text `Račun 170-0000000123456-11 iz izvoda nije među računima firme. Dodajte ga u Podešavanja → Profili firmi → Tekući računi i povežite sa bankom, pa ponovo učitajte izvod. Ništa nije proknjiženo.`; `Proknjiži (1)` disabled after accepting a row.
  - `it('two RSD accounts at the bank: nothing preselected, posting refused until one is chosen (Review Focus 5)')` → Raiffeisen file; select shows `Izaberite račun…`; text `Izaberite račun firme na koji ide ovaj izvod. Ništa nije proknjiženo.`; choosing `a2` removes it and enables the button.
  - `it('a statement of only rejected rows writes its lines and its record (Review Focus 4)')` → reject all; `Proknjiži (0)` enabled; footer `Biće proknjiženo stavki: 0 · na stanje računa 105-0000000000001-11 ide redova izvoda: 3`; post → `record_statement` with 3 lines, zero `transactions`/`passthrough` inserts, one `import_logs` insert.
  - `it('importing the file again: already imported rows get no line; a row only recorded before is booked on its line (Review Focus 1)')` → `transactions` table holds the hashes of rows 1–2; accept row 3; post → `p_lines` holds only row 3's key; the rpc answers `ids: ['line-existing']`, the row-3 `transactions` insert carries `statement_line_id: 'line-existing'`.
  - `it('a failed line write books nothing')` → rpc answers error `{ message: 'neki razlog' }` → text `Redovi izvoda nisu zapisani: neki razlog. Ništa nije proknjiženo.`, zero `transactions` inserts.
- [ ] **Step 2: Run** `CI=true npx react-scripts test --watchAll=false --no-cache src/services/statementAccount.test.ts src/services/statementLines.test.ts src/components/BulkImport.accounts.render.test.tsx` → FAIL.
- [ ] **Step 3: Implement** the two services and the BulkImport changes. In every existing render test that posts a Halcom file, add `company_bank_accounts: [{ id: 'h1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer', account_number: '170-0000000123456-11', currency: 'RSD', is_primary: true, opening_balance: 0, opening_balance_set: false }]` and the `record_statement` rpc answer above; change no other expectation.
- [ ] **Step 4: Run** the three files and every `src/components/BulkImport.*.test.tsx` → PASS; `npx tsc --noEmit`; full suite.
- [ ] **Step 5: Commit**
  ```bash
  git add src/services/statementAccount.ts src/services/statementAccount.test.ts src/services/statementLines.ts src/services/statementLines.test.ts src/components/BulkImport.tsx src/components/BulkImport.accounts.render.test.tsx <the Halcom render tests changed in Step 3, by name>
  git commit -m "feat(izvodi): uvoz vezuje izvod za račun firme i zapisuje svaki red izvoda" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  ```

### Task 5: Statement dialog — manual statements, appended lines, edits and deletes keep the lines

**Files:**
- Modify: `src/components/BankStatementDialog.tsx` (bank select ~1996; `removeRow` ~712; `startEdit` ~756; `handlePost` ~1136–1665; `handleSaveEdit` ~1678–1949), `src/services/statementEdit.ts`, `src/services/statementDelete.ts`, `src/services/statementLines.ts`, `src/components/BulkImport.tsx` (delete summary only, if its text changes)
- Test: `src/services/statementEdit.test.ts`, `src/services/statementDelete.test.ts`, `src/services/statementLines.test.ts`, `src/components/BankStatementDialog.accounts.render.test.tsx`

**Interfaces:**
- Consumes: Task 2 (`record_statement`, `statement_lines` update/delete, `statement_line_id`, `import_logs.company_account_id`, the new delete keys); Task 3 (`loadCompanyAccounts`); Task 4 (`accountsOfBank`, `preselectAccount`, `chooseStatementAccount`, `rowCurrencyProblem`, `STATEMENT_ACCOUNT_TEXT`, `recordStatement`, `signedBankAmount`).
- Produces:
  - `statementLines.ts`: `existingImportHashes(client: { from: (t: string) => any }, hashes: string[]): Promise<Set<string>>` — chunks of 100, `transactions` and `passthrough` `select('import_hash').in('import_hash', chunk)` (the read `markAlreadyImported` does).
  - `statementEdit.ts`: `RowSeed.statement_line_id: string | null` (filled by `txToSeed` and `passthroughToSeed` from `statement_line_id ?? null`); `lineCorrection(row: { date: string; debit: string; credit: string }, seed: { date: string; debit: string; credit: string } | null): { statement_date: string; amount: number } | null` — null when `seed` is null or date, debit and credit are unchanged to the cent; else `{ statement_date: row.date, amount: signedBankAmount(debit, credit) }` from the grid's two boxes (`rowLine`).
  - `statementDelete.ts`: `DeletionCounts.statementLines?: number | null` (count of `statement_lines` with `import_batch_id = batchId`; null when the read fails); `deletionWarning` adds `· redova izvoda (stanje računa): {n}` when > 0, and `Nije bilo moguće proveriti redove izvoda; brisanje ih svejedno uklanja.` when null *(plan wording)*; `deletionSummary` adds `, uklonjeno redova izvoda: {statement_lines_removed}` when > 0.
  - `BankStatementDialog` behaviour:
    - `Račun firme` select beside the bank select (same rules and copy as Task 4; statement currency = `defaultCurrency`); preselected by `preselectAccount` on bank or currency change while not editing; `noAccounts` note when the bank has none; disabled while editing.
    - `handlePost`: the hashes move to a pass before the loop (same parts, same `rowIndex`, so the same values); `target = chooseStatementAccount({ …, currencies: [defaultCurrency], halcomOwnAccounts: null })`, then `rowCurrencyProblem(validRows, positions in the grid, account)`; either refusal → `setError(why + ' Ništa nije sačuvano.')`, nothing written. When `target.account`: `existing = await existingImportHashes(supabase, hashes)`; `recordStatement(supabase, account.id, importBatchId, validRows not in existing → { key: hash, statementNumber: statementNumber || null, date: row.date, amount: signedBankAmount(debit, credit of the boxes) })` before `bookPreBooksPicks`; failure → `setError(linesFailed(msg) + ' Ništa nije sačuvano.')`. Bank-line `transactions` and `passthrough` inserts spread `statement_line_id`; legs and currency differences none. `import_logs` insert spreads `company_account_id`.
    - `startEdit`: `editing.accountId = log.company_account_id ?? null`; `editing.fromFile` as today; when `accountId` is null, `legacyEdit` is shown under the edit banner.
    - `removeRow` records `{ id, source, statement_line_id }`; on save, after the soft delete: `!editing.fromFile && statement_line_id` → `supabase.from('statement_lines').delete().eq('id', statement_line_id)`; a file statement keeps the line.
    - `handleSaveEdit`: when `editing.accountId`, `rowCurrencyProblem` over the editable rows first. For a stored row with `statement_line_id`, `lineCorrection(row, row.seed)` non-null → `supabase.from('statement_lines').update(correction).eq('id', statement_line_id)` right after the row's own write (error thrown like the booking's). A new row: when `editing.accountId`, `recordStatement(supabase, editing.accountId, editing.batchId, [{ key: null, statementNumber: statementNumber || null, date: row.date, amount }])` and the insert carries its id; otherwise no line.

- [ ] **Step 1: Write the failing tests.**
  ```ts
  // statementEdit.test.ts (Review Focus 3)
  it('carries the line a booking was made from', () => {
    expect(txToSeed({ ...expenseTx, statement_line_id: 'l1' }).statement_line_id).toBe('l1')
    expect(txToSeed(expenseTx).statement_line_id).toBeNull()
    expect(passthroughToSeed({ ...ptOut, statement_line_id: 'l2' }).statement_line_id).toBe('l2')
  })
  const seed = { date: '2026-11-03', debit: '1500', credit: '' }
  it('leaves the line alone when only the classification changed', () => expect(lineCorrection({ ...seed }, seed)).toBeNull())
  it('treats 1500 and 1500.00 as the same figure', () => expect(lineCorrection({ ...seed, debit: '1500.00' }, seed)).toBeNull())
  it('rewrites the amount when the figure changed', () =>
    expect(lineCorrection({ ...seed, debit: '1600' }, seed)).toEqual({ statement_date: '2026-11-03', amount: -1600 }))
  it('turns the sign when the figure moved to the other box', () =>
    expect(lineCorrection({ date: '2026-11-03', debit: '', credit: '1500' }, seed)).toEqual({ statement_date: '2026-11-03', amount: 1500 }))
  it('moves the line with the date', () =>
    expect(lineCorrection({ ...seed, date: '2026-11-04' }, seed)).toEqual({ statement_date: '2026-11-04', amount: -1500 }))
  it('a row typed in now has nothing to correct', () => expect(lineCorrection(seed, null)).toBeNull())
  // statementDelete.test.ts
  it('names the statement lines in the warning and the summary', () => {
    expect(deletionWarning('izvod.txt', counts({ transactions: 0, statementLines: 3 }))).toContain('· redova izvoda (stanje računa): 3')
    expect(deletionWarning('izvod.txt', counts({ statementLines: null }))).toContain('Nije bilo moguće proveriti redove izvoda; brisanje ih svejedno uklanja.')
    expect(deletionSummary({ transactions_deleted: 0, allocations_removed: 0, statement_lines_removed: 3 }))
      .toBe('Obrisano transakcija: 0, uklonjeno raspodela: 0, uklonjeno redova izvoda: 3.')
  })
  it('counts the lines of the batch', async () =>
    expect((await gatherDeletion(client({ statement_lines: { count: 3, error: null } }), 'batch-1')).statementLines).toBe(3))
  // statementLines.test.ts
  it('finds which hashes are already booked, in chunks of a hundred', async () => { /* 150 hashes → 2 reads per table; returns the union */ })
  ```
  Update every existing `toEqual` on a whole `RowSeed` in `statementEdit.test.ts` with `statement_line_id: null`.
  `BankStatementDialog.accounts.render.test.tsx` (mock of `BankStatementDialog.refund.render.test.tsx`, writes and rpc calls recorded, `record_statement` answered as in Task 4; account `a1` = bank `b1`, `105-0000000000001-11`, RSD):
  - `it('preselects the only RSD account and writes the lines before the bookings')` → two rows (isplata 1500, uplata 9000), post → `record_statement` with `p_company_account_id: 'a1'`, `p_lines` amounts `[-1500, 9000]`, keys equal to the hashes the `transactions` inserts carry; inserts carry `statement_line_id` `line-0`, `line-1`; `import_logs` carries `company_account_id: 'a1'`.
  - `it('refuses a row in EUR on the RSD account')` → row 2 currency EUR → text `Stavka 2 je u valuti EUR, a račun 105-0000000000001-11 vodi se u RSD. Ništa nije sačuvano.`; no write.
  - `it('two RSD accounts: nothing preselected, posting refused (Review Focus 5)')` → text `Izaberite račun firme na koji ide ovaj izvod. Ništa nije sačuvano.`
  - `it('a bank with no account posts as before')` → note `Ova banka nema račun u Podešavanjima — izvod se knjiži, ali ne ulazi u stanje po računima.`; no `record_statement`; no `statement_line_id` key in any payload.
  - Editing (opened with `editLog` = a `manual_statement` log with `company_account_id: 'a1'`; `transactions` rows carry `statement_line_id`) — Review Focus 3:
    - `it('reclassifying a row does not touch its line')` → change the row's subtype card from Trošak to Prihod, save → no `statement_lines` write.
    - `it('a new figure rewrites the line')` → isplata 1500 → 1600, save → `statement_lines` update `{ statement_date: '2026-11-03', amount: -1600 }` on `l1`.
    - `it('a row added to the statement gets its line on the statement\'s account')` → `record_statement` with `p_lines: [{ key: null, statement_number: <number>, date: <row date>, amount: 250 }]`; the `transactions` insert carries `statement_line_id: 'line-0'` and `import_batch_id` = the batch.
    - `it('removing a row of a manual statement deletes its line')` → `statement_lines` delete on `l1`.
    - `it('removing a row of a file statement keeps its line')` (`import_type: 'bank_statement'`) → no `statement_lines` delete.
    - `it('a statement with no account says its edits do not move the balance')` (`company_account_id: null`) → text `Ovaj izvod nije vezan za račun firme, pa izmene i dodate stavke ne pomeraju stanje po računima.`; an added row → no `record_statement`.
- [ ] **Step 2: Run** `CI=true npx react-scripts test --watchAll=false --no-cache src/services/statementEdit.test.ts src/services/statementDelete.test.ts src/services/statementLines.test.ts src/components/BankStatementDialog.accounts.render.test.tsx` → FAIL.
- [ ] **Step 3: Implement** as listed.
- [ ] **Step 4: Run** those files and every `src/components/BankStatementDialog.*.test.tsx` and `BulkImport.*.test.tsx` → PASS; `npx tsc --noEmit`; full suite.
- [ ] **Step 5: Commit**
  ```bash
  git add src/components/BankStatementDialog.tsx src/components/BankStatementDialog.accounts.render.test.tsx src/services/statementEdit.ts src/services/statementEdit.test.ts src/services/statementDelete.ts src/services/statementDelete.test.ts src/services/statementLines.ts src/services/statementLines.test.ts
  git commit -m "feat(izvodi): ručni izvod, dopisan red, izmena i brisanje drže redove izvoda" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  ```
  (Add `src/components/BulkImport.tsx` to the pathspec only if Step 3 changed it.)

### Task 6: Novčani tok — "Stanje po računima", date, daily view, banks without accounts

**Files:**
- Create: `src/services/accountBalances.ts`, `src/components/AccountBalancesPanel.tsx`
- Modify: `src/pages/CashFlow.tsx` (render the panel right under the page header, above `SystemCategoryNotice`), `src/pages/CashFlow.transactionList.render.test.tsx` (mock the panel)
- Test: `src/services/accountBalances.test.ts`, `src/components/AccountBalancesPanel.render.test.tsx`

**Interfaces:**
- Consumes: Task 2 (`account_balances`, `account_daily`, `statement_banks_without_accounts`); `loadBooksStart`, `srDate`; `fmtNum`; `formatAccount`.
- Produces (`accountBalances.ts`):
  - `export interface AccountBalanceRow` — the columns of `account_balances` with `numeric` as `number` and nullable ones `| null`: `company_account_id, company_id, bank_id, bank_name, account_number, currency, opening_set, opening_balance, inflow, outflow, balance, last_statement_number, last_statement_date, last_cover_number, last_cover_date, last_cover_closing, ours_at_last_cover, first_cover_number, first_cover_date, first_cover_opening, ours_before_first_cover`.
  - `export interface AccountDay { day: string; statements: string | null; inflow: number; outflow: number; balance: number | null }`
  - `export interface BankWithoutAccount { bank_id: string; bank_name: string; statements: number }`
  - `export interface CurrencyTotal { currency: string; opening: number; inflow: number; outflow: number; balance: number; excluded: number }`
  - `loadAccountBalances(client: { rpc: … }, companyIds: string[], on: string): Promise<{ rows: AccountBalanceRow[]; banksWithoutAccounts: BankWithoutAccount[] }>` — rpc `account_balances` `{ p_company_ids, p_on }` and `statement_banks_without_accounts` `{ p_company_ids }` in parallel; numeric strings → numbers; throws the server message.
  - `loadAccountDaily(client, accountId: string, to: string): Promise<AccountDay[]>` — rpc `account_daily` `{ p_company_account_id, p_to }`.
  - `dayBefore(iso: string): string`
  - `bankSays(r: AccountBalanceRow): string` — `—` when `!opening_set` or no cover; `|ours_at_last_cover − last_cover_closing| < 0.005` → `✓ slaže se`; else `razlika {fmtNum(ours − bank)}`.
  - `openingCheck(r: AccountBalanceRow): string | null` — null unless `opening_set` and a first cover whose opening differs by ≥ 0.005 from `ours_before_first_cover`: `početno: razlika {fmtNum(ours − bank)}` *(plan wording)*.
  - `currencyTotals(rows: AccountBalanceRow[]): CurrencyTotal[]` — per currency in first-seen order, sums over `opening_set` rows only, `excluded` = rows of that currency without an opening balance; currencies never summed together.
  - `lastStatementText(r: AccountBalanceRow): string` — `{number} · {dd.mm.yyyy}`, `{dd.mm.yyyy}` without a number, `—` without a line.
- `AccountBalancesPanel` default export, props `{ companyIds: string[] }`. Layout and colours from `CashFlow.tsx`'s `s` (`sectionLabel`, `tableWrap`, `table`, `theadRow`, `th`, `td`, `dataRow`, `subTotalRow`, `subTotalCell`), right-aligned figures, `fmtNum(x)` (2 decimals) in the account's own currency. Copy:
  - title `Stanje po računima`; date label `Stanje na dan:` with `<input type="date">`, default today (`new Date().toISOString().slice(0, 10)`), `min` = `dayBefore(books start)`.
  - columns `Banka`, `Račun`, `Val.`, `Početno {dd.mm}` (books start − 1, e.g. `Početno 31.10`), `Prilivi`, `Odlivi`, `Stanje`, `Poslednji izvod`, `Banka kaže`. Account cell `formatAccount(account_number)`; a row with `bank_id` null: Banka cell `{bank_name} · nije povezan sa bankom iz uvoza` *(plan wording)*.
  - no opening: Početno cell `početno stanje nije uneto`, Stanje `—`, the row left out of its total.
  - `Banka kaže` cell: `bankSays(r)`; when `openingCheck(r)` is non-null, a second line with it.
  - totals: one row per currency `Ukupno {cur}` with Početno, Prilivi, Odlivi, Stanje; `excluded > 0` adds ` — nije uključeno računa bez početnog stanja: {n}` *(plan wording)*.
  - under the table, when any: `Banke sa proknjiženim izvodima bez računa u Podešavanjima: {names, ', '}` (spec wording).
  - books start null: only `Početak knjiga nije podešen, pa se stanja po računima ne računaju. Podesite ga u Podešavanjima → SEF.` and no `account_balances` call. No account: `Firma nema račune u Podešavanjima → Profili firmi → Tekući računi.` Error: `Stanje po računima nije učitano: {message}`. *(plan wording)*
  - a click on an account row opens, under the table, `Dnevni pregled — {bank_name} {formatAccount(account_number)}` with `Zatvori`; columns `Dan`, `Izvod`, `Prilivi`, `Odlivi`, `Stanje`; first row `{dd.mm.yyyy of books start − 1}`, `Početno stanje`, `—`, `—`, `fmtNum(opening)` (or `nije uneto`); then each day; no day → `Nema prometa od {dd.mm.yyyy books start} do {dd.mm.yyyy chosen}.` Re-read when the date changes while open.
  - Two rpc reads on open and one per date change; nothing reads `transactions`.
- `CashFlow.tsx`: `<AccountBalancesPanel companyIds={companyId === 'all' ? companies.map(c => c.id) : [companyId]} />`. Nothing else on the page changes.

- [ ] **Step 1: Write the failing tests.**
  ```ts
  // accountBalances.test.ts
  const row = (o: Partial<AccountBalanceRow> = {}): AccountBalanceRow => ({ company_account_id: 'r1', company_id: 'co', bank_id: 'b1', bank_name: 'Banka Primer',
    account_number: '105-0000000000001-11', currency: 'RSD', opening_set: true, opening_balance: 100000, inflow: 9000, outflow: 1750, balance: 107250,
    last_statement_number: '12', last_statement_date: '2026-11-03', last_cover_number: '12', last_cover_date: '2026-11-03', last_cover_closing: 107250,
    ours_at_last_cover: 107250, first_cover_number: '12', first_cover_date: '2026-11-03', first_cover_opening: 100000, ours_before_first_cover: 100000, ...o })
  it('agrees with the bank', () => expect(bankSays(row())).toBe('✓ slaže se'))
  it('says the difference, ours less the bank\'s', () => expect(bankSays(row({ last_cover_closing: 107000 }))).toBe('razlika 250,00'))
  it('says nothing without a cover or an opening balance', () => {
    expect(bankSays(row({ last_cover_closing: null, ours_at_last_cover: null }))).toBe('—')
    expect(bankSays(row({ opening_set: false }))).toBe('—')
  })
  it('catches an opening balance typed wrong against the first statement', () => {
    expect(openingCheck(row({ first_cover_opening: 99000 }))).toBe('početno: razlika 1.000,00')
    expect(openingCheck(row())).toBeNull()
  })
  it('totals each currency apart and leaves out an account without an opening balance (Review Focus 5)', () =>
    expect(currencyTotals([row(), row({ company_account_id: 'r2', opening_set: false, opening_balance: 0, inflow: 5, outflow: 0, balance: 5 }),
      row({ company_account_id: 'e1', currency: 'EUR', opening_balance: 1000, inflow: 0, outflow: 0, balance: 1000 })])).toEqual([
      { currency: 'RSD', opening: 100000, inflow: 9000, outflow: 1750, balance: 107250, excluded: 1 },
      { currency: 'EUR', opening: 1000, inflow: 0, outflow: 0, balance: 1000, excluded: 0 }]))
  it('the day before', () => { expect(dayBefore('2026-11-01')).toBe('2026-10-31'); expect(dayBefore('2027-01-01')).toBe('2026-12-31') })
  it('the last statement', () => {
    expect(lastStatementText(row())).toBe('12 · 03.11.2026')
    expect(lastStatementText(row({ last_statement_number: null }))).toBe('03.11.2026')
    expect(lastStatementText(row({ last_statement_number: null, last_statement_date: null }))).toBe('—')
  })
  it('asks the two functions and turns their figures into numbers', async () => { /* rpc answers inflow '9000.00' → 9000; called with
    ('account_balances', { p_company_ids: ['co'], p_on: '2026-11-30' }) and ('statement_banks_without_accounts', { p_company_ids: ['co'] }) */ })
  ```
  `AccountBalancesPanel.render.test.tsx` (clock pinned to 2026-11-30 as in `CashFlow.transactionList.render.test.tsx`; rpc mock: `books_start` → `'2026-11-01'`, `account_balances` → R1 (as `row()`), R2 (RSD, no opening, inflow 500), E1 (EUR, opening 1000, no cover), `statement_banks_without_accounts` → `[{ bank_id: 'b2', bank_name: 'Strana banka Primer', statements: 1 }]`, `account_daily` → `[{ day: '2026-11-03', statements: '12', inflow: '9000.00', outflow: '1750.00', balance: '107250.00' }]`):
  - `it('shows every account with its opening, flows, balance, last statement and the bank\'s word')` → `getByText('Stanje po računima')`, `getByText('Početno 31.10')`, R1's row contains `100.000,00`, `9.000,00`, `1.750,00`, `107.250,00`, `12 · 03.11.2026`, `✓ slaže se`; R2's row `početno stanje nije uneto`; E1's `Banka kaže` is `—`.
  - `it('totals RSD and EUR apart and says what it left out')` → `getByText('Ukupno RSD — nije uključeno računa bez početnog stanja: 1')`, `getByText('Ukupno EUR')`.
  - `it('names the banks with statements and no account')` → `getByText('Banke sa proknjiženim izvodima bez računa u Podešavanjima: Strana banka Primer')`.
  - `it('asks again for another day')` → change the date input to `2026-11-15` → `account_balances` called with `p_on: '2026-11-15'`.
  - `it('opens one account\'s days, opening first')` → click R1's account cell → `getByText('Dnevni pregled — Banka Primer 105-0000000000001-11')`; first body row `31.10.2026 · Početno stanje · — · — · 100.000,00`; next `03.11.2026 · 12 · 9.000,00 · 1.750,00 · 107.250,00`; `account_daily` called with `{ p_company_account_id: 'r1', p_to: '2026-11-30' }`; `Zatvori` hides it.
  - `it('says so when books start is not set, and asks nothing else')` → `books_start` → null → `getByText('Početak knjiga nije podešen, pa se stanja po računima ne računaju. Podesite ga u Podešavanjima → SEF.')`; no `account_balances` call.
  - `it('says when a firm has no accounts')` → `account_balances` → `[]` → `getByText('Firma nema račune u Podešavanjima → Profili firmi → Tekući računi.')`.
  - `it('reads nothing from the ledger')` → no `supabase.from('transactions')` call.
  In `CashFlow.transactionList.render.test.tsx` add `jest.mock('../components/AccountBalancesPanel', () => () => null)`; its existing assertions stay as they are.
- [ ] **Step 2: Run** `CI=true npx react-scripts test --watchAll=false --no-cache src/services/accountBalances.test.ts src/components/AccountBalancesPanel.render.test.tsx` → FAIL.
- [ ] **Step 3: Implement** the service, the panel, the one line in `CashFlow.tsx`, the mock line in the existing CashFlow test.
- [ ] **Step 4: Run** the two files and `src/pages/CashFlow.transactionList.render.test.tsx`, `src/components/CashFlowTimeline.render.test.tsx`, `src/services/cashTimeline.test.ts`, `src/services/loadCashTimeline.test.ts` (unchanged and green — existing figures) → PASS; `npx tsc --noEmit`; full suite; `npm run build` compiles.
- [ ] **Step 5: Commit**
  ```bash
  git add src/services/accountBalances.ts src/services/accountBalances.test.ts src/components/AccountBalancesPanel.tsx src/components/AccountBalancesPanel.render.test.tsx src/pages/CashFlow.tsx src/pages/CashFlow.transactionList.render.test.tsx
  git commit -m "feat(novcani-tok): stanje po računima na dan, dnevni pregled računa i banke bez računa" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
  ```

## Execution order and what follows

Tasks 1 → 6 in order (3 needs 1; 4 needs 1–3; 5 needs 4; 6 needs 2).

**MCFlow (controller, not a task):** merge FlowBase `main` into MCFlow after Task 6, MCFlow tsc + full suite + build, SQL tests from empty on MCFlow's migration list. MCFlow has no posted statements, so nothing is backfilled.

**Deploy order for the owner (both apps, FlowBase first):** before db push, read-only: `select count(*) from public.company_bank_accounts where company_id is null;` (those rows become visible to administrator/owner only). Then `db push` (20261130140000, 20261130150000) → `git push`. No edge function changes. After deploy: Settings → Profili firmi → Tekući računi — link each account to its bank and enter its opening balance at 31.10.2026.

## Self-review against the spec

- Coverage: §1 opening per account, admin only, audited, zero vs not entered → Tasks 1, 3. §2 lines independent of bookings, both screens, appended line, delete and edit rules, period lock, no backfill, Halcom auto by number and refusals, other formats' choice and preselect, banks without accounts, Halcom without cover → Tasks 2, 4, 5 (no "Stavke bez računa" screen is built). §3 cover kept, closing check, first-statement opening check, cover deleted with its statement → Tasks 2, 4, 6. §4 table, date, per-currency totals, daily view, banks note → Task 6. §5 rights and the `company_bank_accounts` SELECT narrowing with Reports' query → Task 1. Rejected and already-imported rows → Tasks 2, 4. "Nije cilj": the 12-month line, forecast and currency conversion untouched (Task 6 Step 4 runs their tests unchanged).
- Types: `CompanyAccount` (Task 3) is the one account type of Tasks 4–5; `StatementLineInput`/`BankCover` map 1:1 to `record_statement`'s JSON keys (Task 2); `RowSeed.statement_line_id` (Task 5) is the column of Task 2; `AccountBalanceRow` mirrors `account_balances`' column list exactly; the delete keys `statement_lines_removed`, `statement_lines_kept`, `bank_balances_removed` are read by `deletionSummary` (Task 5).
- Review Focus 1–5 each have a named test in their owning task (marked in the test names).
