-- ============================================================================
-- Statement lines, the bank's balance, balances per account, statement delete
--
-- The database half of "Stanje po računima" on the Cash Flow page
-- (docs/superpowers/specs/2026-11-30-stanje-po-racunima-design.md). It stands
-- on 20261130140000 (each company account's bank link and opening balance,
-- and `company_bank_accounts_id_company_key`).
--
-- WHAT THIS FILE ADDS
--
--   `public.statement_lines`          one row per row of a posted bank
--                                     statement: the account, the statement
--                                     number and date, the bank's SIGNED amount
--                                     (+ uplata, − isplata) in the account's
--                                     currency. A balance is computed from these
--                                     rows and from nothing else.
--   `public.statement_bank_balances`  the cover of a statement that carries one
--                                     (Halcom): the bank's opening and closing
--                                     balance, debit and credit totals.
--   `transactions.statement_line_id`, `passthrough.statement_line_id`
--                                     which line a booking came from.
--   `import_logs.company_account_id`  which account a posted statement is on.
--   `record_statement(...)`           writes a statement's lines and cover.
--   `abandon_statement_batch(uuid)`   removes them again when the bookings
--                                     that should follow them failed.
--   `adopt_orphan_statement_row(...)` hands such rows, when the same file is
--                                     posted again, to the new post.
--   `check_statement_batch_company(...)` refuses a batch id that already
--                                     belongs to another company.
--   `account_balances(...)`, `account_daily(...)`,
--   `statement_banks_without_accounts(...)`  what the screen reads.
--   `delete_statement_cascade(text, uuid)`   also removes the lines and the
--                                     cover of the statement it deletes.
--
-- ── WHY THE BOOKING POINTS AT THE LINE, AND NOT THE LINE AT ITS BOOKINGS ──
--
-- One statement row becomes any number of bookings: none (a rejected row --
-- an own transfer, an FX purchase -- which, by the owner's decision, still
-- moves the balance), one, or several (one payment of several invoices, a
-- credit instalment split into principal and interest legs, pass-throughs).
-- And a booking can be reclassified, re-amounted, split and joined in the
-- books at any time. So the line is the fixed point, and each booking that
-- came from it says so with one nullable column. A booking typed in by hand
-- (TransactionDialog, PassthroughDialog, payroll) has no line and moves no
-- bank balance: the money shows on the account when its statement arrives.
-- Nothing that computes a balance reads `transactions` or `passthrough`.
--
-- ── WHY THE LINES ARE WRITTEN BEFORE THE BOOKINGS ─────────────────────────
--
-- A booking needs its line's id to point at, so `record_statement` runs first
-- and answers the ids in the order of the rows it was given. A rejected row
-- gets its line and no booking. Every line carries a key (the row's
-- `import_hash`), unique PER ACCOUNT: the same file imported again gets the
-- id of the line that is already there instead of a second line, so a row
-- rejected at the first import and accepted at the second moves the balance
-- once, and its booking points at the existing line. The same key on another
-- account is another line (two accounts at one bank can carry identical fee
-- rows; controller's ruling A). A key already on the account is answered
-- without an insert, so a statement posted again into a closed month is not
-- refused by the period lock for writing nothing.
--
-- If the bookings fail after the lines are written, the client gives the
-- batch up with `abandon_statement_batch(batch)` (ruling B): it deletes the
-- lines and the cover of a batch that has no statement record and no live
-- booking, and refuses anything already posted.
--
-- ── WHO OWNS A LINE WHEN A STATEMENT IS DELETED ──────────────────────────
--
-- A line belongs to the batch (`import_batch_id`) that first wrote it.
-- Deleting that batch deletes the line -- unless a LIVE booking of another
-- batch still points at it (the row was rejected in the first import and
-- booked in a later one): then the line passes to that booking's batch and
-- stays, so deleting the first statement does not take money off an account
-- that a later, still posted statement shows. A booking of the deleted batch
-- that points at another batch's line is soft-deleted as always and the line
-- is not touched: it belongs to its own batch. The cover goes with its batch.
-- A statement of only rejected rows (lines and a statement record, no
-- booking) is now something to delete, not "nema nijednu stavku".
--
-- ── WHY A HALCOM LINE CARRIES THE COVER'S DATE (Task 4) ──────────────────
--
-- The bank's closing balance on the cover is the balance at the end of the
-- statement's date. Halcom rows carry their own value dates, which may fall
-- before or after it. The check "ours after that statement = the bank's
-- closing" (`ours_at_last_cover`) is a sum of lines up to the cover's date and
-- statement number (another statement of the same date counts when it is
-- numbered before the cover's, not after -- final fix wave), so every line of
-- a Halcom statement is dated with its cover's date and carries its number --
-- otherwise a row valued a day later would make a correct statement disagree.
-- Other formats carry no cover and keep each row's own date.
--
-- ── WHO MAY ───────────────────────────────────────────────────────────────
--
-- Both tables: RLS, the restrictive `members_only`, reading by
-- `has_company_access(company_id)`, writing by the `transactions_insert` roles
-- (`can_write_books()`); deleting a line by the `transactions_delete` roles.
-- A line's amount, number and date can be corrected (Task 5); its key,
-- account, company and batch cannot (no column grant). A cover is never
-- updated and is deleted only by `delete_statement_cascade`. The period lock
-- (`enforce_period_lock`, not replaced) is attached to both on
-- `statement_date`; the opening balance is not in a period.
--
-- The four new functions are INVOKER: RLS already decides what each caller
-- may read and write, and each still pins `search_path`.
--
-- Re-applying 20261130140000 after this file fails (it drops and re-adds
-- `company_bank_accounts_id_company_key`, which the foreign keys below now
-- depend on). Accepted: migrations apply once.
--
-- Tests: supabase/tests/redovi_izvoda_i_stanje_racuna_test.sql.
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file stands on ──────────────────────────────────────────
do $$
begin
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.company_bank_accounts'::regclass
                    and conname = 'company_bank_accounts_id_company_key' and contype = 'u') then
    raise exception 'company_bank_accounts_id_company_key is missing: 20261130140000 has not been applied -- rolling back';
  end if;
  if to_regprocedure('public.books_start()') is null
     or to_regprocedure('public.enforce_period_lock()') is null
     or to_regprocedure('public.audit_trigger()') is null
     or to_regprocedure('public.can_write_books()') is null
     or to_regprocedure('public.get_my_role()') is null
     or to_regprocedure('public.is_member()') is null
     or to_regprocedure('public.has_company_access(uuid)') is null
     or to_regprocedure('public.delete_statement_cascade(text, uuid)') is null then
    raise exception 'a function this file calls or replaces is missing -- rolling back';
  end if;
  if (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
       where a.attrelid = 'public.transactions'::regclass and a.attname = 'import_batch_id' and not a.attisdropped)
     is distinct from 'uuid' then
    raise exception 'transactions.import_batch_id is no longer uuid -- rolling back';
  end if;
end $$;

-- ── 1. The statement lines ───────────────────────────────────────────────

create table if not exists public.statement_lines (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null,
  company_account_id uuid not null,
  import_batch_id    uuid not null,
  statement_number   text,
  statement_date     date not null,
  amount             numeric(18,2) not null,
  dedup_key          text,
  created_at         timestamptz not null default now(),
  created_by         uuid default auth.uid(),
  constraint statement_lines_amount_not_zero check (amount <> 0),
  constraint statement_lines_account_fkey foreign key (company_account_id, company_id)
    references public.company_bank_accounts (id, company_id) on delete restrict
);

comment on table public.statement_lines is
  'One row per row of a posted bank statement: the account, the statement number and date, and the bank''s signed amount (+ in, - out) in the account''s currency. Account balances are computed from this table only. Bookings point at it (transactions/passthrough.statement_line_id). 20261130150000.';
comment on column public.statement_lines.amount is
  'Signed as the bank writes it: + uplata (credit), - isplata (debit), in the account''s currency. Never zero.';
comment on column public.statement_lines.dedup_key is
  'The row''s import key (import_hash); unique per account, so the same row imported again finds its line instead of writing a second one. Null for a row without a key.';
comment on column public.statement_lines.import_batch_id is
  'The statement (batch) that owns the line: the one that first wrote it, or a later one it passed to when the first was deleted while a booking of the later one used it.';

create index if not exists statement_lines_account_date_idx on public.statement_lines (company_account_id, statement_date);
create index if not exists statement_lines_batch_idx on public.statement_lines (import_batch_id);
-- Per account (ruling A). Dropped and made again so that a database holding an
-- earlier draft of this file gets this definition.
drop index if exists public.statement_lines_dedup_key_uidx;
create unique index statement_lines_dedup_key_uidx on public.statement_lines (company_account_id, dedup_key) where dedup_key is not null;

-- ── 2. The bank's balance from a statement's cover ───────────────────────

create table if not exists public.statement_bank_balances (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null,
  company_account_id uuid not null,
  import_batch_id    uuid not null,
  statement_number   text not null,
  statement_date     date not null,
  opening_balance    numeric(18,2) not null,
  closing_balance    numeric(18,2) not null,
  debit_total        numeric(18,2) not null,
  credit_total       numeric(18,2) not null,
  debit_count        int not null,
  credit_count       int not null,
  created_at         timestamptz not null default now(),
  constraint statement_bank_balances_account_fkey foreign key (company_account_id, company_id)
    references public.company_bank_accounts (id, company_id) on delete restrict,
  constraint statement_bank_balances_account_date_number_key unique (company_account_id, statement_date, statement_number)
);

comment on table public.statement_bank_balances is
  'The cover of a statement that carries one (Halcom): the bank''s opening and closing balance and debit/credit totals, for comparing with our balance. Written by record_statement, removed only by delete_statement_cascade. 20261130150000.';

create index if not exists statement_bank_balances_batch_idx on public.statement_bank_balances (import_batch_id);

-- ── 3. Which line a booking came from; which account a statement is on ───

alter table public.transactions
  add column if not exists statement_line_id uuid null references public.statement_lines (id) on delete set null;
alter table public.passthrough
  add column if not exists statement_line_id uuid null references public.statement_lines (id) on delete set null;
alter table public.import_logs
  add column if not exists company_account_id uuid null references public.company_bank_accounts (id) on delete set null;

comment on column public.transactions.statement_line_id is
  'The statement line this booking came from (several bookings may share one). Null for a booking typed in by hand. Never read by a balance. 20261130150000.';
comment on column public.passthrough.statement_line_id is
  'The statement line this pass-through came from. Null for one typed in by hand. 20261130150000.';
comment on column public.import_logs.company_account_id is
  'The company account the statement was posted on; null when its bank has no account in Settings. 20261130150000.';

create index if not exists transactions_statement_line_idx on public.transactions (statement_line_id) where statement_line_id is not null;
create index if not exists passthrough_statement_line_idx on public.passthrough (statement_line_id) where statement_line_id is not null;

-- ── 4. Who may: RLS, grants, triggers ────────────────────────────────────

alter table public.statement_lines enable row level security;
alter table public.statement_bank_balances enable row level security;

drop policy if exists members_only on public.statement_lines;
create policy members_only on public.statement_lines as restrictive
  for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists statement_lines_select on public.statement_lines;
create policy statement_lines_select on public.statement_lines
  for select to authenticated
  using (public.has_company_access(company_id));

drop policy if exists statement_lines_insert on public.statement_lines;
create policy statement_lines_insert on public.statement_lines
  for insert to authenticated
  with check (public.get_my_role() in ('administrator', 'owner', 'administrative_assistant') and public.has_company_access(company_id));

drop policy if exists statement_lines_update on public.statement_lines;
create policy statement_lines_update on public.statement_lines
  for update to authenticated
  using (public.get_my_role() in ('administrator', 'owner', 'administrative_assistant') and public.has_company_access(company_id))
  with check (public.get_my_role() in ('administrator', 'owner', 'administrative_assistant') and public.has_company_access(company_id));

drop policy if exists statement_lines_delete on public.statement_lines;
create policy statement_lines_delete on public.statement_lines
  for delete to authenticated
  using (public.get_my_role() in ('administrator', 'owner') and public.has_company_access(company_id));

drop policy if exists members_only on public.statement_bank_balances;
create policy members_only on public.statement_bank_balances as restrictive
  for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists statement_bank_balances_select on public.statement_bank_balances;
create policy statement_bank_balances_select on public.statement_bank_balances
  for select to authenticated
  using (public.has_company_access(company_id));

drop policy if exists statement_bank_balances_insert on public.statement_bank_balances;
create policy statement_bank_balances_insert on public.statement_bank_balances
  for insert to authenticated
  with check (public.get_my_role() in ('administrator', 'owner', 'administrative_assistant') and public.has_company_access(company_id));

-- `revoke all` on a table also takes back its column grants, so a second run
-- starts from nothing as the first did.
revoke all on table public.statement_lines from public, anon, authenticated;
grant select, insert, delete on table public.statement_lines to authenticated;
grant update (statement_number, statement_date, amount) on table public.statement_lines to authenticated;
grant all on table public.statement_lines to service_role;

revoke all on table public.statement_bank_balances from public, anon, authenticated;
grant select, insert on table public.statement_bank_balances to authenticated;
grant all on table public.statement_bank_balances to service_role;

drop trigger if exists period_lock_statement_lines on public.statement_lines;
create trigger period_lock_statement_lines
  before insert or delete or update on public.statement_lines
  for each row execute function public.enforce_period_lock('statement_date');

drop trigger if exists period_lock_statement_bank_balances on public.statement_bank_balances;
create trigger period_lock_statement_bank_balances
  before insert or delete or update on public.statement_bank_balances
  for each row execute function public.enforce_period_lock('statement_date');

drop trigger if exists audit_statement_lines on public.statement_lines;
create trigger audit_statement_lines
  after insert or delete or update on public.statement_lines
  for each row execute function public.audit_trigger();

-- ── 5a'. A batch belongs to one company (final fix wave) ────────────────
--
-- A batch id is chosen by the client. Without this, a poster could write
-- lines into -- or move an orphan line into -- a batch of another company,
-- and that company's "Obriši izvod" would then meet a line it cannot see.
-- Refused when the batch already has a statement record, a line, a cover or
-- a booking of another company. Definer, because RLS hides another company's
-- rows from the caller; it answers nothing about them but this refusal.
-- `record_statement` (invoker) calls it as the caller, so authenticated
-- holds EXECUTE; it asks the posting bar and the company first.

create or replace function public.check_statement_batch_company(
  p_batch   uuid,
  p_company uuid
)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.';
  end if;

  if p_batch is null or p_company is null then
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Izvod nije naveden. Ništa nije zapisano.';
  end if;

  if not coalesce(public.has_company_access(p_company), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Nemate pristup toj firmi.';
  end if;

  if exists (select 1 from public.import_logs g
              where g.filing_ref = p_batch::text and g.company_id <> p_company)
     or exists (select 1 from public.statement_lines l
                 where l.import_batch_id = p_batch and l.company_id <> p_company)
     or exists (select 1 from public.statement_bank_balances c
                 where c.import_batch_id = p_batch and c.company_id <> p_company)
     or exists (select 1 from public.transactions t
                 where t.import_batch_id = p_batch and t.company_id <> p_company)
     or exists (select 1 from public.passthrough p
                 where p.import_batch_id = p_batch and p.company_id <> p_company) then
    -- *(plan wording)*
    raise exception using errcode = 'check_violation',
      message = 'Ovaj izvod pripada drugoj firmi. Ništa nije zapisano.';
  end if;
end $fn$;

comment on function public.check_statement_batch_company(uuid, uuid) is
  'Refuses (check_violation) a statement batch that already has an import_logs row, statement line, cover or booking of a company other than p_company. Called by record_statement and adopt_orphan_statement_row before they write into a batch. can_write_books() and has_company_access first. SECURITY DEFINER. 20261130150000.';

revoke all on function public.check_statement_batch_company(uuid, uuid) from public, anon;
grant execute on function public.check_statement_batch_company(uuid, uuid) to authenticated;

-- ── 5a. Taking over the rows of an unfinished post (fix round 2) ────────
--
-- A post whose bookings failed and that was never given up
-- (`abandon_statement_batch`) leaves lines in a batch that has no statement
-- record. When the same file is posted again, `record_statement` answers
-- those lines by key -- and if they stayed in the old batch, "Obriši izvod" on
-- the new statement would not remove them and nothing could. So a line (or a
-- cover) that a new post answers passes to the new batch when its own batch
-- is unfinished: no `import_logs` row names it and no live booking of the same
-- company belongs to it or points at one of its lines. A line of a recorded
-- or booked batch is answered where it is, as before.
--
-- Definer, because moving a row's batch is a write no caller holds (no UPDATE
-- on `statement_lines.import_batch_id`, none at all on the covers).
-- `record_statement` stays invoker and calls this AS THE CALLER, so the caller
-- needs EXECUTE: it is granted to authenticated. That opens nothing a poster
-- could not do anyway: it asks `can_write_books()` and the row's company
-- first, and moves only a row of an unfinished batch to a batch the caller
-- names -- which is what posting the file again does.
--
-- A line in a closed month is not moved: the period lock would refuse the
-- update in English, so the refusal is asked first, in Serbian.
--
-- Final fix wave: a row written in the last 15 minutes is never taken over --
-- its post may still be writing its bookings in another session, and its
-- batch only looks unfinished. A row deleted between the caller's look-up and
-- this call is refused as a serialization failure (try again), not answered 0:
-- the caller would otherwise hand a booking the id of a line that is gone. And
-- a batch that already belongs to another company is refused
-- (`check_statement_batch_company`).

create or replace function public.adopt_orphan_statement_row(
  p_kind            text,
  p_id              uuid,
  p_import_batch_id uuid
)
returns int
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_old     uuid;
  v_company uuid;
  v_account uuid;
  v_number  text;
  v_date    date;
  v_months  text;
  v_created timestamptz;
  v_n       int := 0;
  v_more    int := 0;
begin
  if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.';
  end if;

  if p_import_batch_id is null or p_id is null then
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Izvod nije naveden. Ništa nije zapisano.';
  end if;

  if p_kind = 'line' then
    select l.import_batch_id, l.company_id, l.company_account_id, l.statement_number, l.statement_date, l.created_at
      into v_old, v_company, v_account, v_number, v_date, v_created
      from public.statement_lines l where l.id = p_id
       for update;
  elsif p_kind = 'cover' then
    select c.import_batch_id, c.company_id, c.company_account_id, c.statement_number, c.statement_date, c.created_at
      into v_old, v_company, v_account, v_number, v_date, v_created
      from public.statement_bank_balances c where c.id = p_id
       for update;
  else
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Izvod nije naveden. Ništa nije zapisano.';
  end if;

  -- Gone since the caller found it: its id must not be handed to a booking.
  -- *(plan wording)*
  if v_old is null then
    raise exception using errcode = 'serialization_failure',
      message = case when p_kind = 'line'
                     then 'Red izvoda je istovremeno obrisan; pokušajte ponovo. Ništa nije zapisano.'
                     else 'Zaglavlje izvoda je istovremeno obrisano; pokušajte ponovo. Ništa nije zapisano.' end;
  end if;

  if v_old = p_import_batch_id then
    return 0;
  end if;

  if not coalesce(public.has_company_access(v_company), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Nemate pristup toj firmi.';
  end if;

  -- The batch it would pass to is this company's (or nobody's yet).
  perform public.check_statement_batch_company(p_import_batch_id, v_company);

  -- Written in the last 15 minutes: its post may still be booking in another
  -- session. Answered where it is.
  if v_created >= now() - interval '15 minutes' then
    return 0;
  end if;

  -- Recorded or booked: answered where it is.
  if exists (select 1 from public.import_logs g where g.filing_ref = v_old::text)
     or exists (select 1 from public.transactions t
                 where t.deleted_at is null
                   and t.company_id = v_company
                   and (t.import_batch_id = v_old
                        or t.statement_line_id in (select l.id from public.statement_lines l
                                                    where l.import_batch_id = v_old)))
     or exists (select 1 from public.passthrough p
                 where p.deleted_at is null
                   and p.company_id = v_company
                   and (p.import_batch_id = v_old
                        or p.statement_line_id in (select l.id from public.statement_lines l
                                                    where l.import_batch_id = v_old))) then
    return 0;
  end if;

  -- The month of what moves: the row, and for a line, its batch's cover of
  -- the same statement.
  select string_agg(distinct to_char(d.dt, 'YYYY-MM'), ', ' order by to_char(d.dt, 'YYYY-MM'))
    into v_months
    from (select v_date as dt
          union all
          select c.statement_date from public.statement_bank_balances c
           where p_kind = 'line' and v_number is not null
             and c.import_batch_id = v_old and c.company_account_id = v_account
             and c.statement_number = v_number) d
    join public.closed_periods cp
      on cp.company_id = v_company
     and cp.period = date_trunc('month', d.dt)::date
   where coalesce((select f.enabled from public.feature_flags f
                    where f.name = 'period_lock'), true);
  if v_months is not null then
    -- *(plan wording)*
    raise exception
      'Ništa nije zapisano: izvod ponovo knjiži redove nedovršenog knjiženja iz zaključanog perioda % — otključajte % u Podešavanjima → Zaključani periodi, pa ponovo proknjižite izvod.',
      v_months, v_months
      using errcode = 'check_violation';
  end if;

  if p_kind = 'line' then
    update public.statement_lines set import_batch_id = p_import_batch_id where id = p_id;
    get diagnostics v_n = row_count;
    if v_number is not null then
      update public.statement_bank_balances c
         set import_batch_id = p_import_batch_id
       where c.import_batch_id = v_old and c.company_account_id = v_account
         and c.statement_number = v_number;
      get diagnostics v_more = row_count;
    end if;
  else
    update public.statement_bank_balances set import_batch_id = p_import_batch_id where id = p_id;
    get diagnostics v_n = row_count;
  end if;

  return v_n + v_more;
end $fn$;

comment on function public.adopt_orphan_statement_row(text, uuid, uuid) is
  'Moves a statement line (with its batch''s cover of the same statement) or a cover to p_import_batch_id when its own batch is unfinished: no import_logs row, no live booking of the same company on it, and the row is older than 15 minutes (an in-flight post is never taken over). Called by record_statement when a re-post answers an existing row; returns the rows moved. A row gone since the caller found it is a serialization_failure; a target batch of another company is refused. can_write_books() and has_company_access first. SECURITY DEFINER. 20261130150000.';

revoke all on function public.adopt_orphan_statement_row(text, uuid, uuid) from public, anon;
grant execute on function public.adopt_orphan_statement_row(text, uuid, uuid) to authenticated;

-- ── 5. Writing a statement's lines and cover ─────────────────────────────

create or replace function public.record_statement(
  p_company_account_id uuid,
  p_import_batch_id    uuid,
  p_lines              jsonb,
  p_cover              jsonb default null
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_acc_id      uuid;
  v_acc_company uuid;
  v_lines       jsonb := coalesce(p_lines, '[]'::jsonb);
  v_el          jsonb;
  v_n           int := 0;
  v_text        text;
  v_key         text;
  v_number      text;
  v_date        date;
  v_amount      numeric;
  v_id          uuid;
  v_ids         uuid[] := '{}';
  v_inserted    int := 0;
  c_number      text;
  c_date        date;
  c_opening     numeric;
  c_closing     numeric;
  c_debit       numeric;
  c_credit      numeric;
  c_debit_n     int;
  c_credit_n    int;
begin
  if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.';
  end if;

  if p_import_batch_id is null then
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Izvod nije naveden. Ništa nije zapisano.';
  end if;

  -- Under RLS: an account of a company the caller may not see is not found.
  select a.id, a.company_id into v_acc_id, v_acc_company
    from public.company_bank_accounts a
   where a.id = p_company_account_id;
  if v_acc_id is null or v_acc_company is null then
    raise exception using errcode = 'no_data_found',
      message = 'Račun firme nije pronađen ili nemate pristup toj firmi. Ništa nije zapisano.';
  end if;

  -- A batch that already belongs to another company is refused (final fix wave).
  perform public.check_statement_batch_company(p_import_batch_id, v_acc_company);

  if jsonb_typeof(v_lines) <> 'array' then
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Redovi izvoda nisu poslati kao lista. Ništa nije zapisano.';
  end if;

  for v_el in
    select e.value from jsonb_array_elements(v_lines) with ordinality as e(value, n) order by e.n
  loop
    v_n := v_n + 1;
    v_date := null;
    v_amount := null;
    if jsonb_typeof(v_el) = 'object' then
      -- Only YYYY-MM-DD: a bare `::date` would read 03.11.2026 by DateStyle.
      v_text := btrim(v_el ->> 'date');
      begin
        if v_text ~ '^\d{4}-\d{2}-\d{2}$' then
          v_date := v_text::date;
        end if;
        v_amount := round((v_el ->> 'amount')::numeric, 2);
      exception when invalid_datetime_format or datetime_field_overflow
                  or invalid_text_representation or numeric_value_out_of_range then
        v_date := null;
        v_amount := null;
      end;
    end if;
    if v_date is null or v_amount is null or v_amount = 0 then
      raise exception using errcode = 'invalid_parameter_value',
        message = format('Red izvoda %s nema datum ili iznos. Ništa nije zapisano.', v_n);
    end if;
    -- numeric(18,2) holds less than 10^16. *(plan wording)*
    if abs(v_amount) >= 1e16 then
      raise exception using errcode = 'numeric_value_out_of_range',
        message = format('Red izvoda %s ima iznos veći nego što baza može da zapiše. Ništa nije zapisano.', v_n);
    end if;

    v_key := nullif(v_el ->> 'key', '');
    v_number := nullif(btrim(v_el ->> 'statement_number'), '');

    -- A key already on this account: its line answers for this row and
    -- nothing is inserted. (The period lock fires BEFORE INSERT, ahead of any
    -- conflict test, and would refuse a pure re-post into a closed month.)
    v_id := null;
    if v_key is not null then
      select l.id into v_id
        from public.statement_lines l
       where l.company_account_id = v_acc_id and l.dedup_key = v_key;
    end if;

    if v_id is null then
      insert into public.statement_lines
        (company_id, company_account_id, import_batch_id, statement_number, statement_date, amount, dedup_key)
      values
        (v_acc_company, v_acc_id, p_import_batch_id, v_number, v_date, v_amount, v_key)
      on conflict (company_account_id, dedup_key) where dedup_key is not null do nothing
      returning id into v_id;

      if v_id is not null then
        v_inserted := v_inserted + 1;
      else
        -- Written by a concurrent call between the look-up and the insert.
        select l.id into v_id
          from public.statement_lines l
         where l.company_account_id = v_acc_id and l.dedup_key = v_key;
        if v_id is null then
          -- Written and gone again before this call could read it.
          -- *(plan wording)*
          raise exception using errcode = 'serialization_failure',
            message = format('Red izvoda %s je istovremeno upisan i obrisan; pokušajte ponovo. Ništa nije zapisano.', v_n);
        end if;
        perform public.adopt_orphan_statement_row('line', v_id, p_import_batch_id);
      end if;
    else
      -- The line of an unfinished post (its batch has no statement record and
      -- no booking) is taken over by this one, so "Obriši izvod" on this
      -- statement removes it (ruling of fix round 2).
      perform public.adopt_orphan_statement_row('line', v_id, p_import_batch_id);
    end if;

    v_ids := v_ids || v_id;
  end loop;

  if p_cover is not null and jsonb_typeof(p_cover) <> 'null' then
    begin
      c_number  := nullif(btrim(p_cover ->> 'statement_number'), '');
      v_text    := btrim(p_cover ->> 'date');
      if v_text ~ '^\d{4}-\d{2}-\d{2}$' then
        c_date := v_text::date;
      end if;
      c_opening  := round((p_cover ->> 'opening')::numeric, 2);
      c_closing  := round((p_cover ->> 'closing')::numeric, 2);
      c_debit    := round((p_cover ->> 'debit_total')::numeric, 2);
      c_credit   := round((p_cover ->> 'credit_total')::numeric, 2);
      c_debit_n  := (p_cover ->> 'debit_count')::int;
      c_credit_n := (p_cover ->> 'credit_count')::int;
    exception when invalid_datetime_format or datetime_field_overflow
                or invalid_text_representation or numeric_value_out_of_range then
      c_date := null;
    end;
    if jsonb_typeof(p_cover) <> 'object' or c_number is null or c_date is null
       or c_opening is null or c_closing is null or c_debit is null or c_credit is null
       or c_debit_n is null or c_credit_n is null then
      -- *(plan wording)*
      raise exception using errcode = 'invalid_parameter_value',
        message = 'Zaglavlje izvoda nema broj, datum, stanja ili zbirove. Ništa nije zapisano.';
    end if;
    if greatest(abs(c_opening), abs(c_closing), abs(c_debit), abs(c_credit)) >= 1e16 then
      -- *(plan wording)*
      raise exception using errcode = 'numeric_value_out_of_range',
        message = 'Zaglavlje izvoda ima iznos veći nego što baza može da zapiše. Ništa nije zapisano.';
    end if;

    -- A cover already written is not inserted again, for the same reason as
    -- a line, and is taken over from an unfinished post as a line is.
    select c.id into v_id
      from public.statement_bank_balances c
     where c.company_account_id = v_acc_id
       and c.statement_date = c_date
       and c.statement_number = c_number;
    if v_id is not null then
      perform public.adopt_orphan_statement_row('cover', v_id, p_import_batch_id);
    else
      insert into public.statement_bank_balances
        (company_id, company_account_id, import_batch_id, statement_number, statement_date,
         opening_balance, closing_balance, debit_total, credit_total, debit_count, credit_count)
      values
        (v_acc_company, v_acc_id, p_import_batch_id, c_number, c_date,
         c_opening, c_closing, c_debit, c_credit, c_debit_n, c_credit_n)
      on conflict (company_account_id, statement_date, statement_number) do nothing;
    end if;
  end if;

  return jsonb_build_object('ids', to_jsonb(v_ids), 'inserted', v_inserted);
end $fn$;

comment on function public.record_statement(uuid, uuid, jsonb, jsonb) is
  'Writes a statement''s lines on a company account (one per element of p_lines; a key already on that account answers its existing line, nothing inserted) and its cover when given. Returns {"ids": [one per element, in order], "inserted": new lines}. All or nothing. Invoker: RLS decides; can_write_books() first. 20261130150000.';

revoke all on function public.record_statement(uuid, uuid, jsonb, jsonb) from public, anon;
grant execute on function public.record_statement(uuid, uuid, jsonb, jsonb) to authenticated;

-- ── 6. Balances per account ──────────────────────────────────────────────
--
-- Every figure is read from `statement_lines` through
-- `statement_lines_account_date_idx`: one range per account (books start ..
-- the day), read once for all the sums, never the whole history of every
-- account. `bs` is materialized so `books_start()` is asked once per call.
-- Most of the time goes to RLS (`has_company_access` and `is_member` are asked
-- per line read), which is why each line is read once.

create or replace function public.account_balances(p_company_ids uuid[], p_on date)
returns table (
  company_account_id      uuid,
  company_id              uuid,
  bank_id                 uuid,
  bank_name               text,
  account_number          text,
  currency                text,
  opening_set             boolean,
  opening_balance         numeric,
  inflow                  numeric,
  outflow                 numeric,
  balance                 numeric,
  last_statement_number   text,
  last_statement_date     date,
  last_cover_number       text,
  last_cover_date         date,
  last_cover_closing      numeric,
  ours_at_last_cover      numeric,
  first_cover_number      text,
  first_cover_date        date,
  first_cover_opening     numeric,
  ours_before_first_cover numeric
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  with bs as materialized (
    select public.books_start() as d
  )
  select a.id,
         a.company_id,
         a.bank_id,
         coalesce(b.name, a.bank_name),
         a.account_number,
         a.currency,
         a.opening_balance_set,
         a.opening_balance,
         t.inflow,
         t.outflow,
         a.opening_balance + t.inflow - t.outflow,
         ls.statement_number,
         ls.statement_date,
         lc.statement_number,
         lc.statement_date,
         lc.closing_balance,
         case when lc.id is not null then a.opening_balance + t.to_last_cover end,
         fc.statement_number,
         fc.statement_date,
         fc.opening_balance,
         case when fc.id is not null then a.opening_balance + t.before_first_cover end
    from bs
    join public.company_bank_accounts a
      on p_company_ids is null or a.company_id = any (p_company_ids)
    left join public.banks b on b.id = a.bank_id
    left join lateral (
      select l.statement_number, l.statement_date
        from public.statement_lines l
       where l.company_account_id = a.id
         and l.statement_date >= bs.d
         and l.statement_date <= p_on
       order by l.statement_date desc,
                nullif(regexp_replace(l.statement_number, '\D', '', 'g'), '')::numeric desc nulls last,
                l.statement_number desc nulls last,
                l.created_at desc, l.id desc
       limit 1
    ) ls on true
    left join lateral (
      select c.id, c.statement_number, c.statement_date, c.closing_balance,
             nullif(regexp_replace(c.statement_number, '\D', '', 'g'), '')::numeric as num
        from public.statement_bank_balances c
       where c.company_account_id = a.id
         and c.statement_date >= bs.d
         and c.statement_date <= p_on
       order by c.statement_date desc,
                nullif(regexp_replace(c.statement_number, '\D', '', 'g'), '')::numeric desc nulls last,
                c.statement_number desc
       limit 1
    ) lc on true
    left join lateral (
      select c.id, c.statement_number, c.statement_date, c.opening_balance,
             nullif(regexp_replace(c.statement_number, '\D', '', 'g'), '')::numeric as num
        from public.statement_bank_balances c
       where c.company_account_id = a.id
         and c.statement_date >= bs.d
         and c.statement_date <= p_on
       order by c.statement_date asc,
                nullif(regexp_replace(c.statement_number, '\D', '', 'g'), '')::numeric asc nulls first,
                c.statement_number asc
       limit 1
    ) fc on true
    -- One pass over the account's lines of the period gives every sum: both
    -- covers lie inside it. A cover is compared at its STATEMENT, not at its
    -- date (final fix wave): our balance at the last cover counts every line
    -- up to and including that statement, in the order the covers are taken
    -- (date, then the number's digits, a number without digits first, then
    -- its text), so a statement posted without a cover on the same date counts
    -- when it comes before the cover and not when it comes after; our balance
    -- before the first cover counts the lines strictly before its statement.
    cross join lateral (
      select coalesce(sum(x.amount) filter (where x.amount > 0), 0) as inflow,
             coalesce(sum(-x.amount) filter (where x.amount < 0), 0) as outflow,
             coalesce(sum(x.amount) filter (
               where (x.statement_date, x.num is not null, coalesce(x.num, 0), x.txt)
                  <= (lc.statement_date, lc.num is not null, coalesce(lc.num, 0), lc.statement_number)), 0) as to_last_cover,
             coalesce(sum(x.amount) filter (
               where (x.statement_date, x.num is not null, coalesce(x.num, 0), x.txt)
                   < (fc.statement_date, fc.num is not null, coalesce(fc.num, 0), fc.statement_number)), 0) as before_first_cover
        from (select l.amount, l.statement_date,
                     nullif(regexp_replace(l.statement_number, '\D', '', 'g'), '')::numeric as num,
                     coalesce(l.statement_number, '') as txt
                from public.statement_lines l
               where l.company_account_id = a.id
                 and l.statement_date >= bs.d
                 and l.statement_date <= p_on) x
    ) t
   where bs.d is not null
     and p_on is not null
   order by coalesce(b.name, a.bank_name), a.account_number;
$fn$;

comment on function public.account_balances(uuid[], date) is
  'One row per visible company account of the given companies (null = every visible company): opening balance, inflow and outflow from books start to p_on, the balance at the end of p_on, the last statement, and the last/first bank cover with our balance after / before its statement (statements ordered by date, the number''s digits, then its text). From statement_lines only. Empty without books_start() or p_on. Invoker. 20261130150000.';

revoke all on function public.account_balances(uuid[], date) from public, anon;
grant execute on function public.account_balances(uuid[], date) to authenticated;

create or replace function public.account_daily(p_company_account_id uuid, p_to date)
returns table (
  day        date,
  statements text,
  inflow     numeric,
  outflow    numeric,
  balance    numeric
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  with bs as materialized (
    select public.books_start() as d
  ),
  acc as materialized (
    select a.id, a.opening_balance, a.opening_balance_set
      from public.company_bank_accounts a
     where a.id = p_company_account_id
  ),
  -- Per day and statement number first, so the numbers of a day can be
  -- listed in numeric order (as account_balances orders covers: 9 before 10)
  -- from the same single pass over the lines.
  per_number as (
    select l.statement_date as day,
           l.statement_number as number,
           sum(l.amount) filter (where l.amount > 0) as inflow,
           sum(-l.amount) filter (where l.amount < 0) as outflow,
           sum(l.amount) as net
      from bs
      cross join acc
      join public.statement_lines l on l.company_account_id = acc.id
     where l.statement_date >= bs.d
       and l.statement_date <= p_to
     group by l.statement_date, l.statement_number
  ),
  days as (
    select n.day,
           string_agg(n.number, ', '
                      order by nullif(regexp_replace(n.number, '\D', '', 'g'), '')::numeric nulls last, n.number) as statements,
           coalesce(sum(n.inflow), 0) as inflow,
           coalesce(sum(n.outflow), 0) as outflow,
           sum(n.net) as net
      from per_number n
     group by n.day
  )
  select d.day,
         d.statements,
         d.inflow,
         d.outflow,
         case when acc.opening_balance_set then acc.opening_balance + sum(d.net) over (order by d.day) end
    from days d
    cross join acc
   order by d.day;
$fn$;

comment on function public.account_daily(uuid, date) is
  'The days with statement lines of one visible account, books start to p_to: statement numbers, inflow, outflow, and the balance at the end of the day (null while the opening balance is not entered). From statement_lines only. Invoker. 20261130150000.';

revoke all on function public.account_daily(uuid, date) from public, anon;
grant execute on function public.account_daily(uuid, date) to authenticated;

create or replace function public.statement_banks_without_accounts(p_company_ids uuid[])
returns table (
  bank_id    uuid,
  bank_name  text,
  statements bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  with bs as materialized (
    select public.books_start() as d
  )
  -- `import_logs` is readable by every member (baseline), so the company
  -- scope is asked here.
  --
  -- Statements, not banks (final fix wave): a statement posted while its bank
  -- had no account carries no line and stays out of every balance even after
  -- the account is added (posting the file again finds every row already
  -- booked and writes no line). So every such statement is counted, whether
  -- or not its bank has an account now: a record on no account whose batch
  -- holds no line. A record on an account whose rows were all answered by
  -- lines of an earlier statement is in the balance and is not counted.
  select b.id, b.name, count(*)::bigint
    from bs
    join public.import_logs g on true
    join public.banks b on b.id = g.bank_id
   where bs.d is not null
     and g.import_type in ('bank_statement', 'manual_statement')
     and g.bank_id is not null
     and g.company_id is not null
     and (p_company_ids is null or g.company_id = any (p_company_ids))
     and public.has_company_access(g.company_id)
     and (g.date_to is null or g.date_to >= bs.d)
     and g.company_account_id is null
     and not exists (select 1 from public.statement_lines l
                      where l.import_batch_id =
                            case when g.filing_ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                 then g.filing_ref::uuid end)
   group by b.id, b.name
   order by b.name;
$fn$;

comment on function public.statement_banks_without_accounts(uuid[]) is
  'Per bank, the statements posted since books start (import_logs bank_statement/manual_statement) that are in no balance: posted on no company account and holding no statement line -- whether or not the bank has an account now; for the note under "Stanje po računima". Empty without books_start(). Invoker. 20261130150000.';

revoke all on function public.statement_banks_without_accounts(uuid[]) from public, anon;
grant execute on function public.statement_banks_without_accounts(uuid[]) to authenticated;

-- ── 7. Deleting a statement also removes its lines and its cover ─────────
--
-- 20261125090000's body word for word, plus: step 0 asks the company of every
-- line of the batch; step 0b asks the months of its lines (and of its covers:
-- a statement of a cover alone would otherwise be refused by the trigger, in
-- English, after the writes); step 1b passes a line that a live booking of
-- another batch uses to that batch, deletes the rest, and deletes the covers;
-- the "nema nijednu stavku" refusal counts lines and covers too; and the
-- result gains three keys.

create or replace function public.delete_statement_cascade(
  p_batch_id   text,
  p_deleted_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n_tx       int;
  n_pt       int;
  n_links    int;
  n_inst     int;
  n_credits  int;
  v_credits  uuid[];
  n_invoices int;
  n_logs     int;
  n_lines    int;
  n_kept     int;
  n_covers   int;
  v_role     text;
  v_batch    uuid;
  v_inv      text;
  v_months   text;
begin
  if p_batch_id is null or btrim(p_batch_id) = '' then
    raise exception 'Nije naveden nijedan izvod.' using errcode = 'invalid_parameter_value';
  end if;

  -- 0. Who may (20261125090000). `security definer` has thrown the policies
  --    away, so what they decided is decided here, before any write.
  v_role := public.get_my_role();
  if v_role is null or v_role not in ('administrator', 'owner') or not public.is_member() then
    raise exception 'Samo administrator ili vlasnik može da obriše izvod.'
      using errcode = 'insufficient_privilege';
  end if;

  --    The columns hold a uuid and the name arrives as text. Read once; a
  --    name that is not a uuid matches nothing and ends in the "nema
  --    nijednu stavku" refusal below.
  begin
    v_batch := btrim(p_batch_id)::uuid;
  exception when invalid_text_representation then
    v_batch := null;
  end;

  --    And every line of the batch (20261130150000).
  if exists (select 1 from public.transactions t
              where t.import_batch_id = v_batch and t.deleted_at is null
                and not public.has_company_access(t.company_id))
     or exists (select 1 from public.passthrough p
              where p.import_batch_id = v_batch and p.deleted_at is null
                and not public.has_company_access(p.company_id))
     or exists (select 1 from public.statement_lines l
              where l.import_batch_id = v_batch
                and not public.has_company_access(l.company_id)) then
    raise exception 'Nemate pristup toj firmi.'
      using errcode = 'insufficient_privilege';
  end if;

  -- Which invoices this batch was paying, captured BEFORE the allocations go,
  -- because afterwards there is nothing left to say so.
  drop table if exists pg_temp._touched_invoices;
  create temporary table _touched_invoices on commit drop as
  select distinct l.invoice_id
    from public.invoice_transaction_links l
    join public.transactions t on t.id = l.transaction_id
   where t.import_batch_id = v_batch;

  -- 0b. The statement's own rows in a locked month (20261125090000). The
  --    period-lock trigger would refuse step 1 in English; the same test is
  --    asked here, before any write, of every live row of the batch -- and of
  --    its lines and covers (20261130150000), which step 1b deletes.
  select string_agg(distinct to_char(d.dt, 'YYYY-MM'), ', ' order by to_char(d.dt, 'YYYY-MM'))
    into v_months
    from (select t.company_id, t.transaction_date as dt from public.transactions t
           where t.import_batch_id = v_batch and t.deleted_at is null
          union all
          select p.company_id, p.transaction_date from public.passthrough p
           where p.import_batch_id = v_batch and p.deleted_at is null
          union all
          select l.company_id, l.statement_date from public.statement_lines l
           where l.import_batch_id = v_batch
          union all
          select c.company_id, c.statement_date from public.statement_bank_balances c
           where c.import_batch_id = v_batch) d
    join public.closed_periods cp
      on cp.company_id = d.company_id
     and cp.period = date_trunc('month', d.dt)::date
   where coalesce((select f.enabled from public.feature_flags f
                    where f.name = 'period_lock'), true);
  if v_months is not null then
    raise exception
      'Ništa nije obrisano: izvod ima stavke u zaključanom periodu % — otključajte % u Podešavanjima → Zaključani periodi, pa ponovo obrišite izvod.',
      v_months, v_months
      using errcode = 'check_violation';
  end if;

  --    An invoice this batch paid that is dated in a locked month
  --    (20261125090000). Step 4 would rewrite its status and
  --    `period_lock_invoices` would refuse it after the writes, naming a month
  --    the statement is not in. The refusal stands; it is asked here, before
  --    any write, with the `enforce_period_lock` test (the switch, then
  --    `closed_periods` by the invoice's company and the month of
  --    `invoice_date`), and said plainly.
  select string_agg(distinct coalesce(i.invoice_number, '(bez broja)'), ', '),
         string_agg(distinct to_char(i.invoice_date, 'YYYY-MM'), ', ')
    into v_inv, v_months
    from public.invoices i
    join public.closed_periods cp
      on cp.company_id = i.company_id
     and cp.period = date_trunc('month', i.invoice_date)::date
   where i.id in (select invoice_id from pg_temp._touched_invoices)
     and coalesce((select f.enabled from public.feature_flags f
                    where f.name = 'period_lock'), true);
  if v_inv is not null then
    raise exception
      'Ništa nije obrisano: ovaj izvod je platio fakturu(e) % datiranu(e) u zaključanom periodu %, pa bi njegovo brisanje promenilo dug po njima u zaključanom mesecu — otključajte % u Podešavanjima → Zaključani periodi, pa ponovo obrišite izvod.',
      v_inv, v_months, v_months
      using errcode = 'check_violation';
  end if;

  -- 1. Soft delete the transactions. First, because the closed-period trigger
  --    is the only thing that refuses any of this, and it must refuse before
  --    an allocation has been removed.
  --
  --    `import_hash` is cleared in the same write (20261125090000): the
  --    unique indexes on it count soft-deleted rows, and a statement that was
  --    deleted must import again rather than read as "already imported".
  update public.transactions
     set deleted_at = now(), deleted_by = auth.uid(), import_hash = null
   where import_batch_id = v_batch
     and deleted_at is null;
  get diagnostics n_tx = row_count;

  update public.passthrough
     set deleted_at = now(), deleted_by = auth.uid(), import_hash = null
   where import_batch_id = v_batch
     and deleted_at is null;
  get diagnostics n_pt = row_count;

  -- 1b. The statement's lines and cover (20261130150000). A line of this
  --    batch that a live booking of ANOTHER batch uses (rejected here, booked
  --    there) passes to that batch and stays; the batch of the earliest such
  --    booking takes it. Every other line of the batch goes, and its cover.
  --    A line of another batch that a booking of this one used is not
  --    touched. A booking with no batch is not "another statement": the line
  --    it uses goes with this one (and the booking's link is cleared by the
  --    foreign key), and neither is a booking of another company: its link
  --    cannot be checked by RLS (a foreign key reads past it), so it never
  --    takes a line across companies.
  with passing as (
    select distinct on (l.id) l.id, k.batch
      from public.statement_lines l
      join lateral (
        select t.import_batch_id as batch, t.created_at
          from public.transactions t
         where t.statement_line_id = l.id
           and t.company_id = l.company_id
           and t.deleted_at is null
           and t.import_batch_id is not null
           and t.import_batch_id is distinct from v_batch
        union all
        select p.import_batch_id, p.created_at
          from public.passthrough p
         where p.statement_line_id = l.id
           and p.company_id = l.company_id
           and p.deleted_at is null
           and p.import_batch_id is not null
           and p.import_batch_id is distinct from v_batch
      ) k on true
     where l.import_batch_id = v_batch
     order by l.id, k.created_at, k.batch
  )
  update public.statement_lines l
     set import_batch_id = passing.batch
    from passing
   where l.id = passing.id;
  get diagnostics n_kept = row_count;

  delete from public.statement_lines where import_batch_id = v_batch;
  get diagnostics n_lines = row_count;

  delete from public.statement_bank_balances where import_batch_id = v_batch;
  get diagnostics n_covers = row_count;

  if n_tx = 0 and n_pt = 0 and n_lines = 0 and n_kept = 0 and n_covers = 0 then
    raise exception
      'Izvod % nema nijednu stavku — možda je već obrisan, ili njegove stavke nikad nisu označene njime.',
      p_batch_id using errcode = 'no_data_found';
  end if;

  -- 2. The allocations. A deleted transaction must not go on closing an
  --    invoice.
  delete from public.invoice_transaction_links l
   using public.transactions t
   where l.transaction_id = t.id
     and t.import_batch_id = v_batch;
  get diagnostics n_links = row_count;

  -- 3. Credit instalments these rows were paying, back to outstanding.
  with reopened as (
    update public.credit_installments ci
       set transaction_id = null, paid_amount = 0, status = 'outstanding',
           paid_date = null, updated_at = now()
      from public.transactions t
     where ci.transaction_id = t.id
       and t.import_batch_id = v_batch
    returning ci.credit_id
  )
  select count(*), array_agg(distinct credit_id) into n_inst, v_credits from reopened;

  -- 3b. And a credit those instalments had closed, open again
  --    (20261125090000).
  update public.credits
     set status = 'active', updated_at = now()
   where id = any (coalesce(v_credits, '{}'))
     and status = 'closed';
  get diagnostics n_credits = row_count;

  -- 4. The invoices, back to what they are now actually owed. Without this a
  --    fully paid invoice keeps saying `paid` while the payment that closed it
  --    is gone.
  update public.invoices i
     set status = v.calculated_status, updated_at = now()
    from public.v_invoice_status v
   where v.id = i.id
     and i.id in (select invoice_id from pg_temp._touched_invoices)
     and i.status is distinct from v.calculated_status;
  get diagnostics n_invoices = row_count;

  -- 5. And the statement record itself.
  delete from public.import_logs where filing_ref = p_batch_id;
  get diagnostics n_logs = row_count;

  return jsonb_build_object(
    'transactions_deleted', n_tx,
    'passthroughs_deleted', n_pt,
    'allocations_removed',  n_links,
    'installments_reopened', n_inst,
    'credits_reopened',     n_credits,
    'invoices_restated',    n_invoices,
    'statement_records_removed', n_logs,
    'statement_lines_removed', n_lines,
    'statement_lines_kept', n_kept,
    'bank_balances_removed', n_covers
  );
end;
$$;

revoke all on function public.delete_statement_cascade(text, uuid) from public;
revoke all on function public.delete_statement_cascade(text, uuid) from anon;
grant execute on function public.delete_statement_cascade(text, uuid) to authenticated, service_role;

comment on function public.delete_statement_cascade(text, uuid) is
  'Removes a posted statement and everything it created: its transactions and '
  'pass-throughs (soft, deleted_by the caller, their import_hash cleared so the '
  'file imports again), their invoice allocations, the credit instalments they '
  'closed (and the credits those had closed), its statement lines (a line a live '
  'booking of another statement uses passes to that statement), its bank cover, '
  'and the statement record. Restates every invoice it touched. All or nothing: a '
  'closed month of its own rows or of an invoice it paid is refused before any '
  'write. SECURITY DEFINER, because the restrictive '
  '_hide_deleted policies refuse the soft delete under invoker and then hide '
  'the deleted rows from the steps keyed on them; it re-imposes administrator '
  'or owner, is_member() and has_company_access of every live row and line itself. '
  'The batch is compared as a uuid. 20261125090000, 20261130150000.';

-- ── 7b. Giving up a batch whose bookings failed (ruling B) ──────────────
--
-- `record_statement` and the bookings are separate calls. When the bookings
-- fail after the lines are written, the lines stand in a batch with no
-- statement record, which no screen lists and which moves the balance. The
-- administrative assistant, who may post, may neither call
-- `delete_statement_cascade` nor delete a line. So the client gives the batch
-- up with this function, under the bar of posting (`can_write_books()`), and
-- only while the batch is not posted: no `import_logs` row names it, and no
-- live booking belongs to it or points at one of its lines. Anything posted is
-- refused and is deleted with "Obriši izvod".
--
-- Definer, because the assistant has no DELETE on either table; it re-imposes
-- the posting bar and the company of every line and cover itself, and asks the
-- closed months before any write, as the statement delete does. The batch's
-- lines are locked first, so a booking that would point at one of them waits
-- for this call (its foreign key check needs the row) and then finds it gone.

create or replace function public.abandon_statement_batch(p_batch uuid)
returns int
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_n      int;
  v_months text;
begin
  if not coalesce(public.can_write_books(), false) then
    -- *(plan wording)*
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da poništi nedovršeno knjiženje izvoda. Ništa nije obrisano.';
  end if;

  if p_batch is null then
    -- *(plan wording)*
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Izvod nije naveden. Ništa nije obrisano.';
  end if;

  if exists (select 1 from public.statement_lines l
              where l.import_batch_id = p_batch
                and not coalesce(public.has_company_access(l.company_id), false))
     or exists (select 1 from public.statement_bank_balances c
              where c.import_batch_id = p_batch
                and not coalesce(public.has_company_access(c.company_id), false)) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Nemate pristup toj firmi.';
  end if;

  perform 1 from public.statement_lines l where l.import_batch_id = p_batch for update;

  -- A booking of another company on one of its lines (a foreign key reads past
  -- RLS) does not make the batch posted.
  if exists (select 1 from public.import_logs g where g.filing_ref = p_batch::text)
     or exists (select 1 from public.transactions t
                 where t.deleted_at is null
                   and (t.import_batch_id = p_batch
                        or t.statement_line_id in (select l.id from public.statement_lines l
                                                    where l.import_batch_id = p_batch
                                                      and l.company_id = t.company_id)))
     or exists (select 1 from public.passthrough p
                 where p.deleted_at is null
                   and (p.import_batch_id = p_batch
                        or p.statement_line_id in (select l.id from public.statement_lines l
                                                    where l.import_batch_id = p_batch
                                                      and l.company_id = p.company_id))) then
    raise exception using errcode = 'check_violation',
      message = 'Izvod je već proknjižen; briše se preko „Obriši izvod“. Ništa nije obrisano.';
  end if;

  -- The period lock would refuse the deletes below in English, after a first
  -- write; asked here, in the statement delete's sentence.
  select string_agg(distinct to_char(d.dt, 'YYYY-MM'), ', ' order by to_char(d.dt, 'YYYY-MM'))
    into v_months
    from (select l.company_id, l.statement_date as dt from public.statement_lines l
           where l.import_batch_id = p_batch
          union all
          select c.company_id, c.statement_date from public.statement_bank_balances c
           where c.import_batch_id = p_batch) d
    join public.closed_periods cp
      on cp.company_id = d.company_id
     and cp.period = date_trunc('month', d.dt)::date
   where coalesce((select f.enabled from public.feature_flags f
                    where f.name = 'period_lock'), true);
  if v_months is not null then
    raise exception
      'Ništa nije obrisano: izvod ima stavke u zaključanom periodu % — otključajte % u Podešavanjima → Zaključani periodi, pa ponovo obrišite izvod.',
      v_months, v_months
      using errcode = 'check_violation';
  end if;

  delete from public.statement_lines where import_batch_id = p_batch;
  get diagnostics v_n = row_count;

  delete from public.statement_bank_balances where import_batch_id = p_batch;

  return v_n;
end $fn$;

comment on function public.abandon_statement_batch(uuid) is
  'Deletes the statement lines and cover of a batch that was never posted (no import_logs row, no live booking of it or on its lines), for when the bookings fail after record_statement; returns the lines deleted. Refuses a posted batch ("Obriši izvod" deletes those). can_write_books() and has_company_access first. SECURITY DEFINER. 20261130150000.';

revoke all on function public.abandon_statement_batch(uuid) from public, anon;
grant execute on function public.abandon_statement_batch(uuid) to authenticated;

-- ── 8. Checks ─────────────────────────────────────────────────────────────

-- 20261125090000's section C, verbatim: it must still hold.
do $$
declare
  v_src  text;
  v_cfg  text[];
  v_fn   text;
begin
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'delete_statement_cascade') <> 1 then
    raise exception 'public.delete_statement_cascade is not exactly one function -- an overload beside it would be called by a client that guessed the other signature -- rolling back';
  end if;

  select p.prosrc, p.proconfig into v_src, v_cfg
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'delete_statement_cascade' and p.prosecdef;
  if v_src is null then
    raise exception
      'public.delete_statement_cascade is not security definer, so its soft delete meets the restrictive _hide_deleted policies and every caller gets "new row violates row-level security policy" -- rolling back';
  end if;

  if not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'))) then
    raise exception
      'public.delete_statement_cascade is security definer with settings %, not search_path=public, pg_temp -- a definer function must not resolve names through the caller''s path -- rolling back', v_cfg;
  end if;

  -- What the policies decided, decided in the body. The behaviour of the role
  -- check is asked of real people in section D; these are the parts that are
  -- TRUE for every administrator and owner today and so cannot be seen
  -- failing as anybody.
  if v_src not like '%v_role := public.get_my_role();%'
     or v_src not like '%v_role not in (''administrator'', ''owner'')%' then
    raise exception 'public.delete_statement_cascade does not ask get_my_role() for administrator or owner, so as definer it would let anybody signed in delete -- rolling back';
  end if;
  if v_src not like '%or not public.is_member() then%' then
    raise exception 'public.delete_statement_cascade does not ask is_member(), the RESTRICTIVE members_only it steps past -- rolling back';
  end if;
  if (select count(*) from regexp_matches(v_src, 'not public\.has_company_access\([tp]\.company_id\)', 'g')) <> 2 then
    raise exception 'public.delete_statement_cascade does not ask has_company_access of both its transactions and its pass-throughs, so as definer it would reach rows of companies the caller cannot see -- rolling back';
  end if;

  if not has_function_privilege('authenticated', 'public.delete_statement_cascade(text, uuid)', 'execute') then
    raise exception 'authenticated cannot call public.delete_statement_cascade -- "Obriši izvod" would fail -- rolling back';
  end if;
  if has_function_privilege('anon', 'public.delete_statement_cascade(text, uuid)', 'execute') then
    raise exception 'anon can call public.delete_statement_cascade, a definer function that deletes -- rolling back';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
                    aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
              where n.nspname = 'public' and p.proname = 'delete_statement_cascade'
                and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
    raise exception 'PUBLIC holds EXECUTE on public.delete_statement_cascade, a definer function that deletes -- rolling back';
  end if;

  -- The batch is compared as a uuid. `import_batch_id = p_batch_id` is
  -- `uuid = text` and fails at call time on every call.
  if v_src ~ 'import_batch_id\s*=\s*p_batch_id' then
    raise exception 'public.delete_statement_cascade still compares import_batch_id (uuid) with p_batch_id (text): operator does not exist: uuid = text, on every call -- rolling back';
  end if;

  -- A deleted statement imports again: both soft deletes clear the hash the
  -- unique indexes hold.
  if (select count(*) from regexp_matches(v_src,
        'set deleted_at = now\(\), deleted_by = auth\.uid\(\), import_hash = null', 'g')) <> 2 then
    raise exception 'public.delete_statement_cascade does not clear import_hash in both of its soft deletes, so the unique import_hash indexes, which count soft-deleted rows, refuse every line of the same statement imported again and the import screens report them as already imported -- rolling back';
  end if;

  -- A paid invoice in a locked month is refused before any write, by name.
  -- Asked of the text, because no row may be written to exercise it: the
  -- join to the locked month, the refusal that follows it, and that it comes
  -- before the first update.
  if v_src !~ 'cp\.company_id = i\.company_id\s+and cp\.period = date_trunc\(''month'', i\.invoice_date\)::date'
     or v_src !~ 'if v_inv is not null then\s+raise exception\s+''Ništa nije obrisano: ovaj izvod je platio fakturu\(e\)'
     or v_src not like '%otključajte % u Podešavanjima → Zaključani periodi%'
     or strpos(v_src, 'if v_inv is not null then') > strpos(v_src, 'update public.transactions') then
    raise exception 'public.delete_statement_cascade does not ask closed_periods for the invoices it restates before its first write, so an invoice dated in a locked month is refused by period_lock_invoices after the writes, naming a month the statement is not in -- rolling back';
  end if;

  -- The statement's own rows in a locked month, refused before any write, in
  -- Serbian: both tables, joined to the month, ahead of the first update.
  if v_src !~ 'from public\.transactions t\s+where t\.import_batch_id = v_batch and t\.deleted_at is null\s+union all\s+select p\.company_id, p\.transaction_date from public\.passthrough p'
     or v_src !~ 'cp\.company_id = d\.company_id\s+and cp\.period = date_trunc\(''month'', d\.dt\)::date'
     or v_src !~ 'if v_months is not null then\s+raise exception\s+''Ništa nije obrisano: izvod ima stavke u zaključanom periodu'
     or strpos(v_src, 'if v_months is not null then') > strpos(v_src, 'update public.transactions') then
    raise exception 'public.delete_statement_cascade does not ask closed_periods for its own rows before its first write, so the period-lock trigger refuses it after the writes in English -- rolling back';
  end if;

  -- A deleted invoice is restated by step 4 (v_invoice_status does not hide
  -- it) and so meets period_lock_invoices: the check must not skip it.
  if v_src ~ 'from public\.invoices i\s+join public\.closed_periods[^;]*i\.deleted_at is null' then
    raise exception 'public.delete_statement_cascade skips soft-deleted invoices in its closed-month check, but step 4 restates them and period_lock_invoices refuses them after the writes -- rolling back';
  end if;

  -- The caller is who deleted, not what the client sent.
  if v_src ~ 'deleted_by = p_deleted_by' then
    raise exception 'public.delete_statement_cascade writes deleted_by from its parameter, not auth.uid() -- rolling back';
  end if;

  -- A definer function bypasses RLS only if its OWNER does. Live, the owner
  -- is `postgres`, which carries BYPASSRLS; an owner without it would meet
  -- `_hide_deleted` exactly as an invoker caller does.
  for v_fn in
    select p.proname || ' (owner ' || ro.rolname || ')'
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      join pg_roles ro on ro.oid = p.proowner
     where n.nspname = 'public'
       and p.proname in ('delete_statement_cascade', 'delete_transaction_cascade')
       and not (ro.rolsuper or ro.rolbypassrls)
  loop
    raise exception 'public.% neither is a superuser nor carries BYPASSRLS, so as definer it still meets the restrictive _hide_deleted policies and every delete fails as it did -- rolling back', v_fn;
  end loop;

  -- Both deletes reopen the credit an instalment they reopen had closed, from
  -- the credit ids that instalment update returned.
  foreach v_fn in array array['delete_statement_cascade', 'delete_transaction_cascade'] loop
    select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_fn;
    if v_src !~ 'returning (ci\.)?credit_id\s+\)\s+select count\(\*\), array_agg\(distinct credit_id\) into'
       or v_src !~ 'update public\.credits\s+set status = ''active'', updated_at = now\(\)\s+where id = any \(coalesce\(v_credits, ''\{\}''\)\)\s+and status = ''closed''' then
      raise exception 'public.% does not set a credit it reopened an instalment of back to active, so a deleted last payment leaves the credit closed with an unpaid instalment nobody can pick -- rolling back', v_fn;
    end if;
  end loop;

  -- The single delete: one function, definer, its first step soft_delete_row
  -- as the caller, and the grants of a definer that deletes.
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'delete_transaction_cascade') <> 1 then
    raise exception 'public.delete_transaction_cascade is not exactly one function -- rolling back';
  end if;
  select p.prosrc, p.proconfig into v_src, v_cfg
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'delete_transaction_cascade' and p.prosecdef;
  if v_src is null or not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'))) then
    raise exception 'public.delete_transaction_cascade is not security definer with search_path=public, pg_temp -- rolling back';
  end if;
  if strpos(v_src, 'if not public.soft_delete_row(''transactions'', p_transaction_id, auth.uid()) then') = 0
     or strpos(v_src, 'if not public.soft_delete_row(''transactions''') > strpos(v_src, 'delete from public.invoice_transaction_links') then
    raise exception 'public.delete_transaction_cascade does not start with soft_delete_row as the caller, the one step that checks who may delete -- rolling back';
  end if;
  if not has_function_privilege('authenticated', 'public.delete_transaction_cascade(uuid, uuid)', 'execute')
     or has_function_privilege('anon', 'public.delete_transaction_cascade(uuid, uuid)', 'execute')
     or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
                       aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where n.nspname = 'public' and p.proname = 'delete_transaction_cascade'
                   and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
    raise exception 'public.delete_transaction_cascade: authenticated must call it, anon and PUBLIC must not -- rolling back';
  end if;

  -- What the definer does NOT step past: the closed-period triggers.
  foreach v_fn in array array['transactions', 'passthrough', 'invoices'] loop
    if not exists (select 1 from pg_trigger t
                    where t.tgrelid = format('public.%I', v_fn)::regclass
                      and t.tgname = 'period_lock_' || v_fn
                      and t.tgenabled <> 'D') then
      raise exception
        'period_lock_% is not an enabled trigger on public.%, so a closed month would no longer refuse what this function writes -- rolling back', v_fn, v_fn;
    end if;
  end loop;
end $$;

-- What this file adds.
do $$
declare
  v_src  text;
  v_cfg  text[];
  v_def  boolean;
  v_sig  text;
  v_t    text;
  v_col  text;
  v_n    int;
begin
  -- The statement delete reaches the lines and the cover, and asks the
  -- company of every line before its first write.
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.delete_statement_cascade(text, uuid)'::regprocedure;
  if v_src not like '%delete from public.statement_lines where import_batch_id = v_batch;%'
     or v_src not like '%delete from public.statement_bank_balances where import_batch_id = v_batch;%' then
    raise exception 'public.delete_statement_cascade does not delete the statement''s lines and cover, so a deleted statement goes on moving the balance -- rolling back';
  end if;
  if strpos(v_src, 'not public.has_company_access(l.company_id)') = 0
     or strpos(v_src, 'not public.has_company_access(l.company_id)') > strpos(v_src, 'update public.transactions') then
    raise exception 'public.delete_statement_cascade does not ask has_company_access of the batch''s lines before its first write -- rolling back';
  end if;
  if v_src !~ 'union all\s+select l\.company_id, l\.statement_date from public\.statement_lines l\s+where l\.import_batch_id = v_batch' then
    raise exception 'public.delete_statement_cascade does not ask the months of its lines before its first write, so the period-lock trigger refuses a statement of lines alone in English -- rolling back';
  end if;

  -- Both tables: RLS, members_only, the policies, and no permissive DELETE on
  -- the covers.
  foreach v_t in array array['statement_lines', 'statement_bank_balances'] loop
    if not (select relrowsecurity from pg_class where oid = format('public.%I', v_t)::regclass) then
      raise exception 'public.% has no row level security -- rolling back', v_t;
    end if;
    if not exists (select 1 from pg_policy where polrelid = format('public.%I', v_t)::regclass
                     and polname = 'members_only' and not polpermissive
                     and pg_get_expr(polqual, polrelid) like '%is_member()%'
                     and pg_get_expr(polwithcheck, polrelid) like '%is_member()%') then
      raise exception 'public.% has no restrictive members_only policy -- rolling back', v_t;
    end if;
    if not exists (select 1 from pg_policy where polrelid = format('public.%I', v_t)::regclass
                     and polname = v_t || '_select' and polpermissive and polcmd = 'r'
                     and pg_get_expr(polqual, polrelid) like '%has_company_access(company_id)%') then
      raise exception 'public.% has no %_select by has_company_access(company_id) -- rolling back', v_t, v_t;
    end if;
    if not exists (select 1 from pg_policy where polrelid = format('public.%I', v_t)::regclass
                     and polname = v_t || '_insert' and polpermissive and polcmd = 'a'
                     and pg_get_expr(polwithcheck, polrelid) like '%administrative_assistant%'
                     and pg_get_expr(polwithcheck, polrelid) like '%has_company_access(company_id)%') then
      raise exception 'public.% has no %_insert by the bookkeeping roles and company -- rolling back', v_t, v_t;
    end if;
  end loop;
  if not exists (select 1 from pg_policy where polrelid = 'public.statement_lines'::regclass
                   and polname = 'statement_lines_update' and polpermissive and polcmd = 'w'
                   and pg_get_expr(polqual, polrelid) like '%has_company_access(company_id)%'
                   and pg_get_expr(polwithcheck, polrelid) like '%has_company_access(company_id)%') then
    raise exception 'public.statement_lines has no statement_lines_update -- rolling back';
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.statement_lines'::regclass
                   and polname = 'statement_lines_delete' and polpermissive and polcmd = 'd'
                   and pg_get_expr(polqual, polrelid) like '%has_company_access(company_id)%'
                   and pg_get_expr(polqual, polrelid) not like '%administrative_assistant%') then
    raise exception 'public.statement_lines has no statement_lines_delete for the administrator and the owner -- rolling back';
  end if;
  if exists (select 1 from pg_policy where polrelid = 'public.statement_bank_balances'::regclass
               and polpermissive and polcmd in ('d', 'w', '*')) then
    raise exception 'public.statement_bank_balances has a permissive update or delete policy; only delete_statement_cascade removes a cover -- rolling back';
  end if;
  foreach v_col in array array['dedup_key', 'company_account_id', 'company_id', 'import_batch_id'] loop
    if has_column_privilege('authenticated', 'public.statement_lines', v_col, 'UPDATE') then
      raise exception 'authenticated may update statement_lines.% -- rolling back', v_col;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.statement_bank_balances', 'UPDATE')
     or has_table_privilege('authenticated', 'public.statement_bank_balances', 'DELETE')
     or has_table_privilege('anon', 'public.statement_lines', 'SELECT')
     or has_table_privilege('anon', 'public.statement_bank_balances', 'SELECT') then
    raise exception 'statement_bank_balances is writable beyond insert by authenticated, or anon reads a statement table -- rolling back';
  end if;

  -- The period lock on both tables, and nothing else moved: 4 + 2.
  select count(*) into v_n from pg_trigger
   where tgfoid = 'public.enforce_period_lock()'::regprocedure and not tgisinternal and tgenabled <> 'D';
  if v_n <> 6 then
    raise exception 'public.enforce_period_lock() is called by % enabled triggers, and must be by six (invoices, passthrough, payroll_records, transactions, statement_lines, statement_bank_balances) -- rolling back', v_n;
  end if;
  foreach v_t in array array['statement_lines', 'statement_bank_balances'] loop
    if not exists (select 1 from pg_trigger t where t.tgrelid = format('public.%I', v_t)::regclass
                     and t.tgname = 'period_lock_' || v_t and t.tgenabled <> 'D'
                     and pg_get_triggerdef(t.oid) like '%BEFORE INSERT OR DELETE OR UPDATE%enforce_period_lock(''statement_date'')%') then
      raise exception 'period_lock_% is not an enabled trigger on statement_date -- rolling back', v_t;
    end if;
  end loop;
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'public.statement_lines'::regclass
                   and t.tgname = 'audit_statement_lines' and t.tgenabled <> 'D'
                   and t.tgfoid = 'public.audit_trigger()'::regprocedure) then
    raise exception 'audit_statement_lines is missing -- rolling back';
  end if;

  -- The four new functions: invoker, pinned, closed to public and anon, open
  -- to authenticated.
  foreach v_sig in array array['public.record_statement(uuid, uuid, jsonb, jsonb)',
                               'public.account_balances(uuid[], date)',
                               'public.account_daily(uuid, date)',
                               'public.statement_banks_without_accounts(uuid[])'] loop
    select p.prosecdef, p.proconfig into v_def, v_cfg from pg_proc p where p.oid = v_sig::regprocedure;
    if v_def then
      raise exception '% is security definer and must be invoker: RLS decides what it reads and writes -- rolling back', v_sig;
    end if;
    if not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'::text[]))) then
      raise exception '% does not pin search_path to public, pg_temp -- rolling back', v_sig;
    end if;
    if (select p.proacl is null from pg_proc p where p.oid = v_sig::regprocedure)
       or has_function_privilege('public', v_sig, 'EXECUTE')
       or has_function_privilege('anon', v_sig, 'EXECUTE') then
      raise exception 'public or anon may execute % -- rolling back', v_sig;
    end if;
    if not has_function_privilege('authenticated', v_sig, 'EXECUTE') then
      raise exception 'authenticated may not execute %, and the screens call it as that role -- rolling back', v_sig;
    end if;
  end loop;

  -- record_statement asks can_write_books() before anything else.
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.record_statement(uuid, uuid, jsonb, jsonb)'::regprocedure;
  if strpos(v_src, E'begin\n  if not coalesce(public.can_write_books(), false) then') = 0
     or strpos(v_src, E'begin\n  if not coalesce(public.can_write_books(), false) then') <> strpos(v_src, 'begin') then
    raise exception 'public.record_statement does not start with the can_write_books() check -- rolling back';
  end if;
  -- Its insert still steps aside for a key written by a concurrent call (the
  -- look-up ahead of it answers every key a single session can see, so no
  -- test in one session reaches this path).
  if strpos(v_src, 'on conflict (company_account_id, dedup_key) where dedup_key is not null do nothing') = 0 then
    raise exception 'public.record_statement inserts a line without on conflict do nothing, so two posts of one file at once fail with a unique violation -- rolling back';
  end if;

  -- The key is unique per account (ruling A).
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and indexname = 'statement_lines_dedup_key_uidx'
                    and indexdef like 'CREATE UNIQUE INDEX%(company_account_id, dedup_key) WHERE (dedup_key IS NOT NULL)') then
    raise exception 'statement_lines_dedup_key_uidx is not unique on (company_account_id, dedup_key) where dedup_key is not null -- rolling back';
  end if;

  -- The statement delete never passes a line to another company's booking.
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.delete_statement_cascade(text, uuid)'::regprocedure;
  if (select count(*) from regexp_matches(v_src, 'and [tp]\.company_id = l\.company_id', 'g')) <> 2 then
    raise exception 'public.delete_statement_cascade may pass a line to a booking of another company -- rolling back';
  end if;

  -- Taking over an unfinished post's rows: definer, pinned, closed to public
  -- and anon, open to authenticated (record_statement calls it as the
  -- caller), the posting bar first; and record_statement calls it for a line
  -- it answers and for a cover it answers.
  v_sig := 'public.adopt_orphan_statement_row(text, uuid, uuid)';
  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_cfg, v_src from pg_proc p where p.oid = v_sig::regprocedure;
  if not v_def or not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'::text[]))) then
    raise exception '% is not security definer pinned to public, pg_temp -- rolling back', v_sig;
  end if;
  if (select p.proacl is null from pg_proc p where p.oid = v_sig::regprocedure)
     or has_function_privilege('public', v_sig, 'EXECUTE')
     or has_function_privilege('anon', v_sig, 'EXECUTE')
     or not has_function_privilege('authenticated', v_sig, 'EXECUTE') then
    raise exception '% must be executable by authenticated and by neither public nor anon -- rolling back', v_sig;
  end if;
  if strpos(v_src, E'begin\n  if not coalesce(public.can_write_books(), false) then') = 0
     or strpos(v_src, E'begin\n  if not coalesce(public.can_write_books(), false) then') <> strpos(v_src, 'begin') then
    raise exception '% does not start with the can_write_books() check -- rolling back', v_sig;
  end if;
  if strpos(v_src, 'from public.import_logs g where g.filing_ref = v_old::text') = 0 then
    raise exception '% does not leave a recorded batch''s rows where they are -- rolling back', v_sig;
  end if;
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.record_statement(uuid, uuid, jsonb, jsonb)'::regprocedure;
  if (select count(*) from regexp_matches(v_src, 'perform public\.adopt_orphan_statement_row\(''line'', v_id, p_import_batch_id\)', 'g')) <> 2
     or strpos(v_src, 'perform public.adopt_orphan_statement_row(''cover'', v_id, p_import_batch_id)') = 0 then
    raise exception 'public.record_statement does not take over the rows of an unfinished post it answers -- rolling back';
  end if;

  -- A batch belongs to one company (final fix wave): the check is a definer,
  -- pinned, closed to public and anon, open to authenticated, the posting bar
  -- first; record_statement asks it before its first write, and the take-over
  -- asks it before it moves a row.
  v_sig := 'public.check_statement_batch_company(uuid, uuid)';
  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_cfg, v_src from pg_proc p where p.oid = v_sig::regprocedure;
  if not v_def or not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'::text[]))) then
    raise exception '% is not security definer pinned to public, pg_temp -- rolling back', v_sig;
  end if;
  if (select p.proacl is null from pg_proc p where p.oid = v_sig::regprocedure)
     or has_function_privilege('public', v_sig, 'EXECUTE')
     or has_function_privilege('anon', v_sig, 'EXECUTE')
     or not has_function_privilege('authenticated', v_sig, 'EXECUTE') then
    raise exception '% must be executable by authenticated and by neither public nor anon -- rolling back', v_sig;
  end if;
  if strpos(v_src, E'begin\n  if not coalesce(public.can_write_books(), false) then') = 0
     or strpos(v_src, E'begin\n  if not coalesce(public.can_write_books(), false) then') <> strpos(v_src, 'begin') then
    raise exception '% does not start with the can_write_books() check -- rolling back', v_sig;
  end if;
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.record_statement(uuid, uuid, jsonb, jsonb)'::regprocedure;
  if strpos(v_src, 'perform public.check_statement_batch_company(p_import_batch_id, v_acc_company);') = 0
     or strpos(v_src, 'perform public.check_statement_batch_company(p_import_batch_id, v_acc_company);')
        > strpos(v_src, 'insert into public.statement_lines') then
    raise exception 'public.record_statement does not refuse a batch of another company before it writes -- rolling back';
  end if;
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.adopt_orphan_statement_row(text, uuid, uuid)'::regprocedure;
  if strpos(v_src, 'perform public.check_statement_batch_company(p_import_batch_id, v_company);') = 0
     or strpos(v_src, 'perform public.check_statement_batch_company(p_import_batch_id, v_company);')
        > strpos(v_src, 'update public.statement_lines') then
    raise exception 'public.adopt_orphan_statement_row does not refuse a batch of another company before it moves a row -- rolling back';
  end if;

  -- Giving up a batch: definer, pinned, closed to public and anon, open to
  -- authenticated, the posting bar first, and refusing a posted batch.
  v_sig := 'public.abandon_statement_batch(uuid)';
  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_cfg, v_src from pg_proc p where p.oid = v_sig::regprocedure;
  if not v_def or not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'::text[]))) then
    raise exception '% is not security definer pinned to public, pg_temp -- rolling back', v_sig;
  end if;
  if (select p.proacl is null from pg_proc p where p.oid = v_sig::regprocedure)
     or has_function_privilege('public', v_sig, 'EXECUTE')
     or has_function_privilege('anon', v_sig, 'EXECUTE')
     or not has_function_privilege('authenticated', v_sig, 'EXECUTE') then
    raise exception '% must be executable by authenticated and by neither public nor anon -- rolling back', v_sig;
  end if;
  if strpos(v_src, E'begin\n  if not coalesce(public.can_write_books(), false) then') = 0
     or strpos(v_src, E'begin\n  if not coalesce(public.can_write_books(), false) then') <> strpos(v_src, 'begin') then
    raise exception '% does not start with the can_write_books() check -- rolling back', v_sig;
  end if;
  if strpos(v_src, 'from public.import_logs g where g.filing_ref = p_batch::text') = 0
     or strpos(v_src, 'not coalesce(public.has_company_access(l.company_id), false)') = 0
     or strpos(v_src, 'Izvod je već proknjižen') > strpos(v_src, 'delete from public.statement_lines') then
    raise exception '% does not refuse a posted batch, or a batch of a company the caller may not see, before it deletes -- rolling back', v_sig;
  end if;
end $$;

commit;
