-- ============================================================================
-- A cost can be spread, and a bill paid in instalments (trošak se raspoređuje,
-- a račun plaća na rate)
--
-- FlowBase's port of Mintflow's 20270123090000, re-derived from FlowBase's
-- own latest bodies. Design: Mintflow
-- docs/superpowers/specs/2026-12-11-instalment-invoices-design.md, "Data";
-- plan: docs/superpowers/plans/2026-12-12-fakture-na-rate.md, Task 1.
--
-- WHAT THIS FILE CHANGES. Schema only: no row is written, no view is changed,
-- no function a client calls is made.
--
--   `public.invoices`                         six new nullable columns, six checks,
--                                             two new indexes, one index re-created
--   `public.invoice_instalments`              new table, RLS, members_only and
--                                             four policies
--   `public.invoice_instalments_must_balance()`  new, trigger only
--   `public.invoices_one_per_supplier_number()`  last 20261020100000; re-created
--
-- Migration 20261212100000 writes the children and the plan; this file only
-- makes the places they are written to.
--
-- ── THE SPREAD ───────────────────────────────────────────────────────────
--
-- A spread bill becomes a PARENT with `pl_impact = false` that owns one child
-- row in `invoices` per month, linked by `parent_invoice_id` -- the payroll
-- pattern, so `v_pl_entries` takes the children as ordinary P&L rows and is
-- not taught anything. The parent records the setting:
--
--   `spread_months`  2..120, how many months
--   `spread_start`   the first of the first month
--
-- Both or neither. `spread_muted_tx_ids` is the list of payment rows whose own
-- P&L the spread stands in for; it is read by id, hence the GIN index.
--
-- ── THE PLAN ─────────────────────────────────────────────────────────────
--
-- A plan is how a bill is PAID, independent of how its cost is spread. The
-- parent records the setting -- `plan_count` 2..120, `plan_first_due`,
-- `plan_day` 1..31, all three or none -- and `invoice_instalments` holds one
-- row per instalment, in invoice currency and in both books (`amount_rsd`,
-- `amount_eur`). Payments keep linking to the invoice; an instalment's state
-- is derived from them in order and never stored here.
--
-- THE SUM IS A CONSTRAINT. The instalments of an invoice add up to its amount
-- within 0.01, or the transaction does not commit (`PLAN_SUM: ...`). It is
-- checked by two constraint triggers, deferred to commit as `pl_splits_balance`
-- is, because a plan is rewritten as a whole -- every row deleted and inserted
-- again, or the amount and the rows changed together -- and only the end
-- state means anything:
--
--   `invoice_instalments_balance`  any insert, update or delete of a row
--   `invoices_plan_balance`        a change of `invoices.amount` on a bill
--                                  that has a plan
--
-- An invoice with no instalments has nothing to balance. The function is
-- `security definer`: the sum is a fact about the rows, not about what the
-- person committing may see of them. The book columns are cut to the cent by
-- the writer (20261212100000), as Mintflow cuts its USD; the constraint holds
-- the invoice currency, as Mintflow's does.
--
-- ── WHO MAY READ AND WRITE AN INSTALMENT ─────────────────────────────────
--
-- The same people who may read and write its invoice, asked THROUGH the
-- invoice: read with access to its company; insert and update as an
-- administrator, owner or administrative assistant with that access; delete
-- as an administrator or owner. The four permissive policies mirror
-- `invoices_select`, `_insert`, `_update` and `_delete` one for one, and the
-- RESTRICTIVE `members_only` (`public.is_member()`) is there as on every
-- FlowBase table (docs/NADOGRADNJA.md, rule 3). `anon` gets nothing.
--
-- ── A CHILD CARRIES ITS PARENT'S NUMBER ──────────────────────────────────
--
-- Every spread child is the supplier's one document, booked a month at a
-- time, so it carries the parent's number. `invoices_one_per_supplier_number`
-- exempts a row with `parent_invoice_id` set -- the first exemption this rule
-- has in FlowBase --; it no longer counts a child as the earlier booking; and
-- it fires when `parent_invoice_id` changes, so a child turned top-level is
-- checked like any other bill. Its index follows the rows the rule checks.
--
-- ── NOT IN THIS PORT ─────────────────────────────────────────────────────
--
-- Mintflow's section 2 declares the table for its page gates
-- (`src/pageTables.test.ts`). FlowBase has no page gates (no `can_see_page`),
-- so there is nothing to declare.
--
-- ── NOT RE-RUNNABLE ──────────────────────────────────────────────────────
--
-- Section 0 refuses if any column, table, function or index this file makes
-- is there already: it is their only author.
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file stands on ────────────────────────────────────────────
do $$
declare
  n int;
  s text;
begin
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.invoices'::regclass
         and a.attname in ('parent_invoice_id', 'deleted_at', 'amount', 'amount_rsd', 'amount_eur', 'company_id')
         and not a.attisdropped) <> 6 then
    raise exception 'invoices.parent_invoice_id, deleted_at, amount, amount_rsd, amount_eur or company_id is missing -- rolling back';
  end if;
  if to_regprocedure('public.get_my_role()') is null
     or to_regprocedure('public.has_company_access(uuid)') is null
     or to_regprocedure('public.is_member()') is null
     or to_regprocedure('public.invoice_number_key(text)') is null then
    raise exception 'get_my_role(), has_company_access(uuid), is_member() or invoice_number_key(text) is missing, so a policy or the supplier rule below would not run -- rolling back';
  end if;

  -- The supplier rule this file replaces is the one 20261020100000 wrote.
  if to_regprocedure('public.invoices_one_per_supplier_number()') is null then
    raise exception 'invoices_one_per_supplier_number() is missing, so this file would CREATE rather than replace it; 20261020090000 has not been applied -- rolling back';
  end if;
  select p.prosrc into s from pg_proc p where p.oid = 'public.invoices_one_per_supplier_number()'::regprocedure;
  if s not like '%if new.type <> ''expense'' or new.deleted_at is not null or new.partner_id is null then%'
     or s not like '%Isti dokument se ne knjiži dva puta.%'
     or s like '%payroll%' then
    raise exception 'invoices_one_per_supplier_number() is not the body 20261020100000 wrote; this file re-creates it from that body -- READ IT FIRST -- rolling back';
  end if;
  if s like '%parent_invoice_id%' then
    raise exception 'invoices_one_per_supplier_number() already mentions parent_invoice_id; this file is the one that adds it -- READ IT FIRST -- rolling back';
  end if;

  -- None of what this file makes may already be there.
  select count(*) into n from pg_attribute a
   where a.attrelid = 'public.invoices'::regclass
     and a.attname in ('spread_months', 'spread_start', 'plan_count', 'plan_first_due', 'plan_day', 'spread_muted_tx_ids')
     and not a.attisdropped;
  if n <> 0 then
    raise exception '% of the six columns this file adds to public.invoices already exist(s). This file is their only author, so either it was applied already or something else made them -- READ IT FIRST. Nothing was written -- rolling back', n;
  end if;
  if to_regclass('public.invoice_instalments') is not null then
    raise exception 'public.invoice_instalments already exists. This file is its only author, so either it was applied already or something else made it -- READ IT FIRST. Nothing was written -- rolling back';
  end if;
  if to_regprocedure('public.invoice_instalments_must_balance()') is not null then
    raise exception 'public.invoice_instalments_must_balance() already exists -- READ IT FIRST. Nothing was written -- rolling back';
  end if;
  if to_regclass('public.invoices_spread_muted_tx_idx') is not null
     or to_regclass('public.invoices_parent_live_idx') is not null then
    raise exception 'invoices_spread_muted_tx_idx or invoices_parent_live_idx already exists -- READ IT FIRST. Nothing was written -- rolling back';
  end if;
  select count(*) into n from pg_constraint c
   where c.conrelid = 'public.invoices'::regclass
     and c.conname in ('invoices_spread_months_check', 'invoices_spread_start_check', 'invoices_spread_pair_check',
                       'invoices_plan_count_check', 'invoices_plan_day_check', 'invoices_plan_all_or_none_check');
  if n <> 0 then
    raise exception '% of the six checks this file adds to public.invoices already exist(s) -- READ IT FIRST. Nothing was written -- rolling back', n;
  end if;
  if exists (select 1 from pg_trigger t where t.tgrelid = 'public.invoices'::regclass and t.tgname = 'invoices_plan_balance') then
    raise exception 'public.invoices already carries a trigger named invoices_plan_balance -- READ IT FIRST. Nothing was written -- rolling back';
  end if;
end $$;

-- ── 1. The columns on the bill ─────────────────────────────────────────────

alter table public.invoices
  add column spread_months int,
  add column spread_start date,
  add column plan_count int,
  add column plan_first_due date,
  add column plan_day int,
  add column spread_muted_tx_ids uuid[];

alter table public.invoices
  add constraint invoices_spread_months_check check (spread_months between 2 and 120),
  add constraint invoices_spread_start_check check (spread_start = date_trunc('month', spread_start)::date),
  add constraint invoices_spread_pair_check check ((spread_months is null) = (spread_start is null)),
  add constraint invoices_plan_count_check check (plan_count between 2 and 120),
  add constraint invoices_plan_day_check check (plan_day between 1 and 31),
  add constraint invoices_plan_all_or_none_check check (num_nulls(plan_count, plan_first_due, plan_day) in (0, 3));

comment on column public.invoices.spread_months is
  'A spread parent: the cost is carried by this many monthly children (2..120). Set together with spread_start. 20261212090000.';
comment on column public.invoices.spread_start is
  'A spread parent: the first of the month the first child falls in. Set together with spread_months. 20261212090000.';
comment on column public.invoices.plan_count is
  'An instalment plan: how many instalments (2..120). Set with plan_first_due and plan_day, or none of them. The rows are invoice_instalments. 20261212090000.';
comment on column public.invoices.plan_first_due is
  'An instalment plan: the due date of instalment 1. 20261212090000.';
comment on column public.invoices.plan_day is
  'An instalment plan: the day of the month each later instalment falls due (1..31, clamped to the month). 20261212090000.';
comment on column public.invoices.spread_muted_tx_ids is
  'A spread parent: the payment rows whose own P&L this spread stands in for. 20261212090000.';

create index invoices_spread_muted_tx_idx on public.invoices
  using gin (spread_muted_tx_ids) where spread_muted_tx_ids is not null;

create index invoices_parent_live_idx on public.invoices (parent_invoice_id)
  where deleted_at is null;

-- ── 1b. The plan table ──────────────────────────────────────────────────────

create table public.invoice_instalments (
  id          uuid primary key default gen_random_uuid(),
  invoice_id  uuid not null references public.invoices(id) on delete cascade,
  seq         int not null check (seq >= 1),
  due_date    date not null,
  amount      numeric(18,2) not null,
  amount_rsd  numeric(18,2),
  amount_eur  numeric(18,2),
  unique (invoice_id, seq)
);

comment on table public.invoice_instalments is
  'One row per instalment of an invoice''s payment plan, in invoice currency and in both books (RSD, EUR). The '
  'rows add up to the invoice amount within 0.01 (deferred constraint triggers). Paid, due and upcoming are '
  'derived from the payments linked to the invoice, in order, and never stored. 20261212090000.';

alter table public.invoice_instalments enable row level security;

-- Supabase's default privileges grant `authenticated` and `anon` everything
-- on a new table; stripped first, then given back what the policies govern.
revoke all on table public.invoice_instalments from anon, authenticated;
grant select, insert, update, delete on table public.invoice_instalments to authenticated;
grant all on table public.invoice_instalments to service_role;

create policy members_only on public.invoice_instalments as restrictive
  for all to authenticated
  using (public.is_member()) with check (public.is_member());

create policy invoice_instalments_select on public.invoice_instalments
  for select to authenticated
  using (exists (select 1 from public.invoices i
                  where i.id = invoice_instalments.invoice_id
                    and public.has_company_access(i.company_id)));

create policy invoice_instalments_insert on public.invoice_instalments
  for insert to authenticated
  with check ((select public.get_my_role()) = any (array['administrator', 'owner', 'administrative_assistant'])
              and exists (select 1 from public.invoices i
                           where i.id = invoice_instalments.invoice_id
                             and public.has_company_access(i.company_id)));

create policy invoice_instalments_update on public.invoice_instalments
  for update to authenticated
  using ((select public.get_my_role()) = any (array['administrator', 'owner', 'administrative_assistant'])
         and exists (select 1 from public.invoices i
                      where i.id = invoice_instalments.invoice_id
                        and public.has_company_access(i.company_id)))
  with check ((select public.get_my_role()) = any (array['administrator', 'owner', 'administrative_assistant'])
              and exists (select 1 from public.invoices i
                           where i.id = invoice_instalments.invoice_id
                             and public.has_company_access(i.company_id)));

create policy invoice_instalments_delete on public.invoice_instalments
  for delete to authenticated
  using ((select public.get_my_role()) = any (array['administrator', 'owner']));

-- ── 1c. The sum is a constraint ─────────────────────────────────────────────

create function public.invoice_instalments_must_balance()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_ids    uuid[];
  v_id     uuid;
  v_n      int;
  v_sum    numeric;
  v_amount numeric;
begin
  if tg_table_name = 'invoices' then
    v_ids := array[new.id];
  elsif tg_op = 'INSERT' then
    v_ids := array[new.invoice_id];
  elsif tg_op = 'DELETE' then
    v_ids := array[old.invoice_id];
  elsif new.invoice_id is distinct from old.invoice_id then
    v_ids := array[new.invoice_id, old.invoice_id];
  else
    v_ids := array[new.invoice_id];
  end if;

  foreach v_id in array v_ids loop
    select count(*), coalesce(sum(amount), 0) into v_n, v_sum
      from public.invoice_instalments
     where invoice_id = v_id;
    -- No instalments, no plan to balance: every row removed is a plan undone.
    continue when v_n = 0;

    select amount into v_amount from public.invoices where id = v_id;
    if v_amount is null then
      raise exception using errcode = '23514',
        message = format('PLAN_SUM: %s rata pripada fakturi %s, koje nema.', v_n, v_id);
    end if;

    -- 0.01, the tolerance pl_splits_balance applies. Inside it is a rounding
    -- artefact; outside it is a disagreement.
    if abs(round(v_amount - v_sum, 2)) > 0.01 then
      raise exception using errcode = '23514',
        message = format('PLAN_SUM: %s rata fakture %s iznosi %s, a faktura glasi na %s -- razlika %s; moraju da se slože do na 0,01.',
                         v_n, v_id, round(v_sum, 2), round(v_amount, 2), round(v_amount - v_sum, 2));
    end if;
  end loop;

  return null;
end
$fn$;

revoke all on function public.invoice_instalments_must_balance() from public, anon, authenticated, service_role;

create constraint trigger invoice_instalments_balance
  after insert or update or delete on public.invoice_instalments
  deferrable initially deferred
  for each row execute function public.invoice_instalments_must_balance();

create constraint trigger invoices_plan_balance
  after update of amount on public.invoices
  deferrable initially deferred
  for each row when (new.plan_count is not null)
  execute function public.invoice_instalments_must_balance();

-- ── 1d. A child carries its parent's number ─────────────────────────────────

-- The index follows the rows the rule checks.
drop index if exists public.invoices_supplier_number_idx;
create index invoices_supplier_number_idx
  on public.invoices (partner_id, document_type, public.invoice_number_key(invoice_number))
  where deleted_at is null and type = 'expense' and parent_invoice_id is null;

-- 20261020100000's body, with a child exempt, a child never the earlier
-- booking, and a change of parent_invoice_id re-checked.
create or replace function public.invoices_one_per_supplier_number()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_key text;
  v_other record;
begin
  if new.type <> 'expense' or new.deleted_at is not null or new.partner_id is null then
    return new;
  end if;
  if new.parent_invoice_id is not null then
    return new;
  end if;
  v_key := public.invoice_number_key(new.invoice_number);
  if v_key is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.invoice_number is not distinct from old.invoice_number
     and new.partner_id is not distinct from old.partner_id
     and new.company_id is not distinct from old.company_id
     and new.type = old.type
     and new.document_type = old.document_type
     and new.parent_invoice_id is not distinct from old.parent_invoice_id
     and old.deleted_at is null then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    coalesce(new.company_id::text, '') || '|' || new.partner_id::text || '|' || new.document_type || '|' || v_key, 0));

  select i.invoice_number, i.invoice_date into v_other
    from public.invoices i
   where i.id <> new.id
     and i.deleted_at is null
     and i.type = 'expense'
     and i.document_type = new.document_type
     and i.partner_id = new.partner_id
     and i.company_id is not distinct from new.company_id
     and i.parent_invoice_id is null
     and public.invoice_number_key(i.invoice_number) = v_key
   limit 1;
  if found then
    raise exception '% broj % od ovog dobavljača je već proknjižen (broj „%“, datum %). Isti dokument se ne knjiži dva puta.',
      case new.document_type when 'credit_note' then 'Knjižno odobrenje' when 'debit_note' then 'Knjižno zaduženje' else 'Račun' end,
      new.invoice_number, v_other.invoice_number, to_char(v_other.invoice_date, 'DD.MM.YYYY')
      using errcode = 'unique_violation';
  end if;
  return new;
end $$;

drop trigger if exists invoices_one_per_supplier_number on public.invoices;
create trigger invoices_one_per_supplier_number
  before insert or update of invoice_number, partner_id, company_id, type, deleted_at, document_type, parent_invoice_id on public.invoices
  for each row execute function public.invoices_one_per_supplier_number();

revoke all on function public.invoices_one_per_supplier_number() from public, anon, authenticated;

-- ── 2. The shape, read off the catalogue ──────────────────────────────────
--
-- Nothing here writes. Each check names what it found.
do $$
declare
  s text;
  n int;
  r record;
begin
  -- 2a. The six columns, nullable, with no default.
  select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
                      || case when a.attnotnull then ' not null' else '' end
                      || case when a.atthasdef then ' default' else '' end,
                    ', ' order by a.attname)
    into s
    from pg_attribute a
   where a.attrelid = 'public.invoices'::regclass
     and a.attname in ('spread_months', 'spread_start', 'plan_count', 'plan_first_due', 'plan_day', 'spread_muted_tx_ids')
     and not a.attisdropped;
  if s is distinct from
     'plan_count integer, plan_day integer, plan_first_due date, spread_months integer, spread_muted_tx_ids uuid[], spread_start date' then
    raise exception 'the new invoices columns came out as [%] -- rolling back', s;
  end if;

  select count(*) into n from pg_constraint c
   where c.conrelid = 'public.invoices'::regclass and c.contype = 'c' and c.convalidated
     and c.conname in ('invoices_spread_months_check', 'invoices_spread_start_check', 'invoices_spread_pair_check',
                       'invoices_plan_count_check', 'invoices_plan_day_check', 'invoices_plan_all_or_none_check');
  if n <> 6 then
    raise exception 'public.invoices carries % of the six validated checks this file adds -- rolling back', n;
  end if;

  -- 2b. The indexes.
  select pg_get_expr(i.indpred, i.indrelid) into s
    from pg_index i where i.indexrelid = 'public.invoices_supplier_number_idx'::regclass;
  if s is null or s not like '%parent_invoice_id IS NULL%' or s not like '%deleted_at IS NULL%' then
    raise exception 'invoices_supplier_number_idx has the predicate [%], which no longer follows the rows the supplier rule checks -- rolling back', s;
  end if;
  select pg_get_indexdef(i.indexrelid) into s
    from pg_index i where i.indexrelid = 'public.invoices_spread_muted_tx_idx'::regclass;
  if s not like '%USING gin (spread_muted_tx_ids)%WHERE (spread_muted_tx_ids IS NOT NULL)%' then
    raise exception 'invoices_spread_muted_tx_idx came out as [%] -- rolling back', s;
  end if;
  select pg_get_indexdef(i.indexrelid) into s
    from pg_index i where i.indexrelid = 'public.invoices_parent_live_idx'::regclass;
  if s not like '%(parent_invoice_id) WHERE (deleted_at IS NULL)%' then
    raise exception 'invoices_parent_live_idx came out as [%] -- rolling back', s;
  end if;

  -- 2c. The plan table: its columns, its key, and its parent.
  select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
                      || case when a.attnotnull then ' not null' else '' end,
                    ', ' order by a.attnum)
    into s
    from pg_attribute a
   where a.attrelid = 'public.invoice_instalments'::regclass and a.attnum > 0 and not a.attisdropped;
  if s is distinct from
     'id uuid not null, invoice_id uuid not null, seq integer not null, due_date date not null, '
     'amount numeric(18,2) not null, amount_rsd numeric(18,2), amount_eur numeric(18,2)' then
    raise exception 'invoice_instalments came out as [%] -- rolling back', s;
  end if;
  if not exists (select 1 from pg_constraint c
                  where c.conrelid = 'public.invoice_instalments'::regclass and c.contype = 'u'
                    and (select array_agg(a.attname::text order by k.ord)
                           from unnest(c.conkey) with ordinality as k(att, ord)
                           join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.att)
                        = array['invoice_id', 'seq']) then
    raise exception 'invoice_instalments has no unique key on (invoice_id, seq) -- rolling back';
  end if;
  if not exists (select 1 from pg_constraint c
                  where c.conrelid = 'public.invoice_instalments'::regclass and c.contype = 'f'
                    and c.confrelid = 'public.invoices'::regclass and c.confdeltype = 'c') then
    raise exception 'invoice_instalments has no foreign key to invoices that cascades on delete -- rolling back';
  end if;

  -- 2d. The two constraint triggers exist and are deferred to commit.
  for r in
    select x.rel, x.tg, t.oid is not null as found,
           coalesce(t.tgconstraint <> 0 and t.tgdeferrable and t.tginitdeferred, false) as deferred
      from (values ('public.invoice_instalments', 'invoice_instalments_balance'),
                   ('public.invoices', 'invoices_plan_balance')) as x(rel, tg)
      left join pg_trigger t on t.tgrelid = x.rel::regclass and t.tgname = x.tg
  loop
    if not r.found then
      raise exception 'the trigger % on % is not there, so the instalment sum is checked by nothing -- rolling back', r.tg, r.rel;
    end if;
    if not r.deferred then
      raise exception 'the trigger % on % is not a constraint trigger deferred to commit; a plan rewritten as a whole would be refused halfway -- rolling back', r.tg, r.rel;
    end if;
  end loop;

  -- 2e. RLS is on, and the policies are the five this file wrote.
  if not (select c.relrowsecurity from pg_class c where c.oid = 'public.invoice_instalments'::regclass) then
    raise exception 'row level security is OFF on public.invoice_instalments, so every policy on it is a row in a catalogue nothing consults -- rolling back';
  end if;
  select string_agg(p.policyname || ':' || p.cmd || ':' || p.permissive, ', ' order by p.policyname) into s
    from pg_policies p where p.schemaname = 'public' and p.tablename = 'invoice_instalments';
  if s is distinct from
     'invoice_instalments_delete:DELETE:PERMISSIVE, invoice_instalments_insert:INSERT:PERMISSIVE, '
     'invoice_instalments_select:SELECT:PERMISSIVE, invoice_instalments_update:UPDATE:PERMISSIVE, '
     'members_only:ALL:RESTRICTIVE' then
    raise exception 'public.invoice_instalments carries the policies [%], and this file writes five: members_only, select, insert, update, delete -- rolling back', s;
  end if;
  if has_table_privilege('anon', 'public.invoice_instalments', 'select')
     or has_table_privilege('anon', 'public.invoice_instalments', 'insert') then
    raise exception 'anon may read or write public.invoice_instalments -- rolling back';
  end if;
  if has_function_privilege('authenticated', 'public.invoice_instalments_must_balance()', 'execute') then
    raise exception 'authenticated may execute invoice_instalments_must_balance(), an internal trigger function -- rolling back';
  end if;

  -- 2f. The supplier rule: a child is exempt and is never the earlier booking,
  -- and the trigger fires when parent_invoice_id changes.
  select p.prosrc into s from pg_proc p where p.oid = 'public.invoices_one_per_supplier_number()'::regprocedure;
  if s not like '%new.parent_invoice_id is not null%' or s not like '%i.parent_invoice_id is null%' then
    raise exception 'invoices_one_per_supplier_number() does not exempt a child row -- rolling back';
  end if;
  select string_agg(a.attname::text, ', ' order by a.attname) into s
    from pg_trigger t
    join pg_attribute a on a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])
   where t.tgrelid = 'public.invoices'::regclass and t.tgname = 'invoices_one_per_supplier_number';
  if s is null or s not like '%parent_invoice_id%' then
    raise exception 'the trigger invoices_one_per_supplier_number fires on [%], without parent_invoice_id, so a child turned top-level is never checked -- rolling back', s;
  end if;

  raise notice 'section 2: six columns and checks, the plan table with RLS, members_only and four policies, two deferred sum triggers, and the supplier rule with children exempt -- all as written';
end $$;

commit;
