-- ============================================================================
-- Company accounts: the bank link, the opening balance, its audit, and reading
-- by company
--
-- The groundwork for "Stanje po računima" on the Cash Flow page
-- (docs/superpowers/specs/2026-11-30-stanje-po-racunima-design.md). Nothing
-- here computes a balance; the statement lines (20261130150000) and the screen
-- build on what this file gives each account of `company_bank_accounts`:
--
-- 1. THE BANK LINK, `bank_id`, to `public.banks`: which bank of the import
--    choice the account belongs to. Optional (old rows have none), and
--    deleting the bank unlinks the account rather than deleting it.
--
-- 2. THE OPENING BALANCE, `opening_balance` in the account's currency, and
--    `opening_balance_set`: zero is a real balance, "not entered" is something
--    else, so the mark is its own column. Unset is always zero
--    (`company_bank_accounts_opening_unset_is_zero`). Its date is not stored:
--    it is the end of the day before `books_start()`. It is not in a period,
--    so the period lock does not apply to it.
--
--    It is written by `set_account_opening_balance(uuid, numeric)` alone, by
--    the administrator alone (the pattern of `set_books_start`). Null clears
--    it; any other amount is rounded to two decimals and set.
--
--    WHY A TRIGGER AND NOT A COLUMN REVOKE. `authenticated` holds a TABLE-level
--    UPDATE and INSERT on `company_bank_accounts` (baseline `grant all`), and
--    the Settings screen writes the table through them (the account, its
--    currency, the primary flag; the owner may link the bank). A column-level
--    `revoke update (opening_balance)` is a no-op beside a table-level grant:
--    Postgres checks the table privilege first and never looks at the column.
--    So, as `invoices_opening_balance_by_function` (20261130090000) does for
--    the invoice mark, an INVOKER trigger refuses a change of either opening
--    column whenever the role doing it is `authenticated` or `anon`. Inside
--    the definer setter the role is the function's owner, so the setter
--    passes; a direct write from the browser does not. Repeating the value a
--    column already has (a screen saving the whole row) is not a change.
--
-- 3. THE AUDIT, `company_account_opening_changes`: every change of an opening
--    balance moves every balance of that account, so who, when, old and new
--    are kept. One row per real change, written by the setter; nobody writes
--    it by hand. The administrator reads it.
--
-- 4. READING BY COMPANY. The baseline let every signed-in user read every
--    account (`"authenticated can select"`, `using (true)`). Reading now
--    follows `public.has_company_access(company_id)`, the scope of
--    `transactions_select`: who sees a company's transactions sees its
--    accounts, and nobody else does. Reports reads the table filtered by its
--    company, so it is unchanged for anybody who may see that company. A row
--    with `company_id is null` (none is written by the screens) becomes
--    visible to the administrator and the owner only: `has_company_access`
--    answers true for their roles whatever the company, and for anybody else
--    `null::text = any (company_access)` is never true. The write policies of
--    20261010090000 (`is_admin()`) stay as they are.
--
-- `(id, company_id)` is made unique so the statement lines of 20261130150000
-- can point at an account AND its company with one composite foreign key.
-- ============================================================================

begin;

-- ── 1. The bank link and the opening balance ─────────────────────────────

alter table public.company_bank_accounts
  add column if not exists bank_id uuid null references public.banks (id) on delete set null,
  add column if not exists opening_balance numeric(18,2) not null default 0,
  add column if not exists opening_balance_set boolean not null default false;

comment on column public.company_bank_accounts.bank_id is
  'The bank (public.banks) this account belongs to, as chosen at statement import. Null when not linked; deleting the bank unlinks the account. 20261130140000.';
comment on column public.company_bank_accounts.opening_balance is
  'Opening balance in the account''s currency at the end of the day before books_start(). Written only by set_account_opening_balance; 0 while opening_balance_set is false. 20261130140000.';
comment on column public.company_bank_accounts.opening_balance_set is
  'The opening balance has been entered (zero is a real balance). Written only by set_account_opening_balance. 20261130140000.';

alter table public.company_bank_accounts drop constraint if exists company_bank_accounts_opening_unset_is_zero;
alter table public.company_bank_accounts
  add constraint company_bank_accounts_opening_unset_is_zero check (opening_balance_set or opening_balance = 0);

alter table public.company_bank_accounts drop constraint if exists company_bank_accounts_id_company_key;
alter table public.company_bank_accounts
  add constraint company_bank_accounts_id_company_key unique (id, company_id);

-- INVOKER on purpose: `current_user` must be the role doing the write. A
-- definer trigger would always see its own owner and refuse nothing.
create or replace function public.company_bank_accounts_opening_by_function()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  if current_user in ('authenticated', 'anon')
     and ((tg_op = 'INSERT' and (new.opening_balance_set or new.opening_balance <> 0))
          or (tg_op = 'UPDATE' and (new.opening_balance is distinct from old.opening_balance
                                    or new.opening_balance_set is distinct from old.opening_balance_set))) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Početno stanje računa se menja samo u Podešavanjima → Profili firmi → Tekući računi. Ništa nije promenjeno.';
  end if;
  return new;
end $fn$;

comment on function public.company_bank_accounts_opening_by_function() is
  'Refuses a direct write of opening_balance / opening_balance_set by authenticated or anon; set_account_opening_balance is the only way. Invoker on purpose. 20261130140000.';

revoke all on function public.company_bank_accounts_opening_by_function() from public, anon;

drop trigger if exists company_bank_accounts_opening_by_function on public.company_bank_accounts;
create trigger company_bank_accounts_opening_by_function
  before insert or update of opening_balance, opening_balance_set on public.company_bank_accounts
  for each row execute function public.company_bank_accounts_opening_by_function();

-- ── 2. The audit of opening-balance changes ──────────────────────────────

create table if not exists public.company_account_opening_changes (
  id                 uuid primary key default gen_random_uuid(),
  company_account_id uuid not null references public.company_bank_accounts (id) on delete cascade,
  changed_by         uuid,
  changed_by_email   text,
  changed_at         timestamptz not null default now(),
  old_set            boolean not null,
  old_amount         numeric(18,2) not null,
  new_set            boolean not null,
  new_amount         numeric(18,2) not null
);

comment on table public.company_account_opening_changes is
  'One row per change of a company account''s opening balance (who, when, old -> new), written by set_account_opening_balance. Read by the administrator. 20261130140000.';

create index if not exists company_account_opening_changes_account_idx
  on public.company_account_opening_changes (company_account_id, changed_at desc);

alter table public.company_account_opening_changes enable row level security;

revoke all on table public.company_account_opening_changes from public, anon, authenticated;
grant select on table public.company_account_opening_changes to authenticated;
grant all on table public.company_account_opening_changes to service_role;

drop policy if exists members_only on public.company_account_opening_changes;
create policy members_only on public.company_account_opening_changes as restrictive
  for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists company_account_opening_changes_read on public.company_account_opening_changes;
create policy company_account_opening_changes_read
  on public.company_account_opening_changes for select to authenticated
  using (public.caller_is_administrator());

-- ── 3. The setter ─────────────────────────────────────────────────────────

create or replace function public.set_account_opening_balance(p_account_id uuid, p_amount numeric)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_acc        public.company_bank_accounts%rowtype;
  v_new_set    boolean;
  -- Unconstrained on purpose: the rounding is `round` below, said once, and
  -- the comparison with the stored amount is made on the rounded figure.
  v_new_amount numeric;
begin
  if not coalesce(public.caller_is_administrator(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.';
  end if;

  select * into v_acc
    from public.company_bank_accounts
   where id = p_account_id
   for update;
  if not found or not coalesce(public.has_company_access(v_acc.company_id), false) then
    raise exception using errcode = 'no_data_found',
      message = 'Račun firme nije pronađen. Ništa nije promenjeno.';
  end if;

  -- Null clears; any amount, zero included, is an entered balance.
  if p_amount is null then
    v_new_set := false;
    v_new_amount := 0;
  else
    v_new_set := true;
    v_new_amount := round(p_amount, 2);
  end if;

  -- The same pair again is not a change: nothing is written, nothing logged.
  if v_new_set = v_acc.opening_balance_set and v_new_amount = v_acc.opening_balance then
    return;
  end if;

  update public.company_bank_accounts
     set opening_balance = v_new_amount,
         opening_balance_set = v_new_set
   where id = v_acc.id;

  insert into public.company_account_opening_changes
    (company_account_id, changed_by, changed_by_email, old_set, old_amount, new_set, new_amount)
  values
    (v_acc.id, auth.uid(), (select p.email from public.profiles p where p.id = auth.uid()),
     v_acc.opening_balance_set, v_acc.opening_balance, v_new_set, v_new_amount);
end $fn$;

comment on function public.set_account_opening_balance(uuid, numeric) is
  'Sets (amount, rounded to 2 decimals) or clears (null) a company account''s opening balance, and logs the change in company_account_opening_changes when it is one. Administrator only. 20261130140000.';

revoke all on function public.set_account_opening_balance(uuid, numeric) from public, anon, service_role;
grant execute on function public.set_account_opening_balance(uuid, numeric) to authenticated;

-- ── 4. Reading by company ─────────────────────────────────────────────────

drop policy if exists "authenticated can select" on public.company_bank_accounts;
drop policy if exists company_bank_accounts_select on public.company_bank_accounts;
create policy company_bank_accounts_select
  on public.company_bank_accounts for select to authenticated
  using (public.has_company_access(company_id));

-- ── 5. Checks ─────────────────────────────────────────────────────────────

do $$
declare
  v_sig  text := 'public.set_account_opening_balance(uuid, numeric)';
  v_def  boolean;
  v_conf text[];
  v_src  text;
  v_n    int;
  v_qual text;
  v_priv text;
begin
  -- The three columns, with their defaults.
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'company_bank_accounts' and column_name = 'bank_id'
                    and data_type = 'uuid' and is_nullable = 'YES') then
    raise exception 'company_bank_accounts.bank_id is missing or not a nullable uuid -- rolling back';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'company_bank_accounts' and column_name = 'opening_balance'
                    and is_nullable = 'NO' and numeric_precision = 18 and numeric_scale = 2 and column_default = '0') then
    raise exception 'company_bank_accounts.opening_balance is missing, nullable, not numeric(18,2) or not 0 by default -- rolling back';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'company_bank_accounts' and column_name = 'opening_balance_set'
                    and is_nullable = 'NO' and column_default = 'false') then
    raise exception 'company_bank_accounts.opening_balance_set is missing, nullable, or not false by default -- rolling back';
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.company_bank_accounts'::regclass and conname = 'company_bank_accounts_opening_unset_is_zero'
                    and contype = 'c') then
    raise exception 'company_bank_accounts_opening_unset_is_zero is missing -- rolling back';
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.company_bank_accounts'::regclass and conname = 'company_bank_accounts_id_company_key'
                    and contype = 'u') then
    raise exception 'company_bank_accounts_id_company_key is missing -- rolling back';
  end if;

  -- Exactly one permissive reading policy, and it is the company scope.
  select count(*), min(pg_get_expr(polqual, polrelid)) into v_n, v_qual
    from pg_policy
   where polrelid = 'public.company_bank_accounts'::regclass and polpermissive and polcmd in ('r', '*');
  if v_n <> 1 or v_qual not like '%has_company_access(company_id)%' then
    raise exception 'company_bank_accounts has % permissive reading policies (first: %), and must have exactly one, by has_company_access(company_id) -- rolling back', v_n, v_qual;
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.company_bank_accounts'::regclass
                   and polname = 'members_only' and not polpermissive) then
    raise exception 'company_bank_accounts lost its restrictive members_only policy -- rolling back';
  end if;

  -- The trigger, and its function INVOKER.
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.company_bank_accounts'::regclass and tgname = 'company_bank_accounts_opening_by_function'
                    and not tgisinternal and tgenabled <> 'D'
                    and pg_get_triggerdef(oid) like '%BEFORE INSERT OR UPDATE OF opening_balance, opening_balance_set ON public.company_bank_accounts FOR EACH ROW%') then
    raise exception 'company_bank_accounts_opening_by_function does not fire on insert and on opening_balance, opening_balance_set -- rolling back';
  end if;
  select p.prosecdef into v_def from pg_proc p
   where p.oid = 'public.company_bank_accounts_opening_by_function()'::regprocedure;
  if v_def then
    raise exception 'public.company_bank_accounts_opening_by_function() is security definer and must not be -- rolling back';
  end if;

  -- The setter: definer, pinned, closed to public and anon, open to
  -- authenticated, and asking for the administrator first.
  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_conf, v_src from pg_proc p where p.oid = v_sig::regprocedure;
  if not v_def then
    raise exception '% is not security definer -- rolling back', v_sig;
  end if;
  if not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
    raise exception '% does not pin search_path to public, pg_temp -- rolling back', v_sig;
  end if;
  if (select p.proacl is null from pg_proc p where p.oid = v_sig::regprocedure)
     or has_function_privilege('public', v_sig, 'EXECUTE') then
    raise exception 'public may execute % -- rolling back', v_sig;
  end if;
  if has_function_privilege('anon', v_sig, 'EXECUTE') then
    raise exception 'anon may execute % -- rolling back', v_sig;
  end if;
  if not has_function_privilege('authenticated', v_sig, 'EXECUTE') then
    raise exception 'authenticated may not execute %, and the Settings screen calls it as that role -- rolling back', v_sig;
  end if;
  if v_src not like '%if not coalesce(public.caller_is_administrator(), false) then%' then
    raise exception '% does not ask caller_is_administrator() first -- rolling back', v_sig;
  end if;

  -- The audit: RLS on, members only, read-only for authenticated.
  if not (select relrowsecurity from pg_class where oid = 'public.company_account_opening_changes'::regclass) then
    raise exception 'company_account_opening_changes has no row level security -- rolling back';
  end if;
  if not exists (select 1 from pg_policy where polrelid = 'public.company_account_opening_changes'::regclass
                   and polname = 'members_only' and not polpermissive) then
    raise exception 'company_account_opening_changes has no restrictive members_only policy -- rolling back';
  end if;
  foreach v_priv in array array['INSERT', 'UPDATE', 'DELETE'] loop
    if has_table_privilege('authenticated', 'public.company_account_opening_changes', v_priv) then
      raise exception 'authenticated holds % on company_account_opening_changes -- rolling back', v_priv;
    end if;
  end loop;
end $$;

commit;
