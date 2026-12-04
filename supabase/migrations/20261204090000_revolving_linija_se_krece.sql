-- ============================================================================
-- A revolving line moves (revolving linija se kreće)
--
-- Ported from Mintflow's 20261210090000_a_revolving_line_moves.sql, re-derived
-- for FlowBase: no page gates (FlowBase has no `can_see_page`), the policies
-- of `credit_rate_resets` plus the restrictive `members_only` every FlowBase
-- table carries, and every sentence that can reach a screen in Serbian.
--
-- A revolving credit is a FACILITY, not a loan. Money is drawn and repaid in
-- tranches, and what it owes on any date is the net of those movements. Until
-- now FlowBase could not say that: `credits.principal_amount` was a column
-- nothing ever reduced, interest was billed on the full figure until maturity,
-- and there was nowhere to record a drawdown or a repayment of principal at
-- all. The owner, 2026-12-04: "nemam mogućnost da uradim zaduženje". This file
-- is that place.
--
-- ── Why a ledger and not a second column ────────────────────────────────────
--
-- A column holding "repaid so far" would be a second answer to the one
-- question the page asks, kept in step by whoever remembers. A dated ledger
-- has one answer and it is always derivable: the balance on a date is
--
--     Σ draw(moved_on ≤ d) − Σ repay(moved_on ≤ d)
--
-- which is also what `src/services/creditMovements.ts` computes, and the only
-- thing allowed to. Interest can then be accrued day by day on the balance
-- that was really outstanding.
--
-- ── Why the trigger writes back to `credits.principal_amount` ───────────────
--
-- Every reader that asks "what does this line owe NOW" -- the Krediti card,
-- the revolving section, the headline cards, the home page -- reads
-- `credits.principal_amount`. Teaching each of them about movements is many
-- places to forget. So the trigger below keeps that column equal to the net
-- of the line's movements, and for a revolving line the column means "what is
-- outstanding" (Preostala glavnica).
--
-- This is NOT a second source of truth, because it is not a source: it is a
-- projection with exactly one writer, maintained in the same transaction as
-- the row that moves it. An annuity credit's `principal_amount` keeps meaning
-- "what was originally borrowed" and the trigger never touches it.
--
-- ── Why this file changes nothing the day it applies ────────────────────────
--
-- It seeds ONE opening draw per existing revolving line, for that line's
-- `principal_amount`, dated `disbursement_date` or, where there is none, the
-- earliest date the row knows (the spec's rule). Every line's balance comes
-- out exactly where it already was, and section 2a proves it against a
-- photograph taken before the seed ran -- not against the figure the trigger
-- has just written, which would prove nothing. If that check fails this file
-- does not apply. Nothing on a screen moves until the first real movement is
-- recorded, and no instalment is touched by this file.
--
-- ── The day count is a property of the credit ───────────────────────────────
--
-- Banks do not all use the same divisor: actual/365 is usual on dinar
-- facilities, actual/360 is common on euro ones. `day_count` defaults to 365.
-- Lines in another currency are NAMED at push time (section 1f2) so that the
-- divisor is chosen by somebody reading the agreement, not by a default.
--
-- ── What is NOT ported from Mintflow, and why ───────────────────────────────
--
--   * the page gates (`credit_movements_page_gate`, the widening of
--     `credit_rate_resets_page_gate`) and the `page_gate_now` declaration:
--     FlowBase has no `can_see_page`;
--   * Mintflow's section 2b, which clones three probe credits and writes and
--     deletes probe movements on the live database to prove the mirror alive,
--     leaving about twenty permanent `audit_log` rows. Here the catalogue is
--     asked instead (the triggers exist, are enabled and are definer), and the
--     behaviour is proved by supabase/tests/revolving_kretanja_test.sql on a
--     throwaway database. No probe row is ever written to a real one.
--
-- Safe to run twice: the seed writes only for a line with no movement yet.
-- Tests: supabase/tests/revolving_kretanja_test.sql.
-- ============================================================================

begin;

-- -- 0. What this file is built on, asked before anything is built -----------
do $$
begin
  if to_regproc('public.get_my_role') is null or to_regproc('public.is_member') is null then
    raise exception
      'public.get_my_role() or public.is_member() is not there, so the policies below would be created over functions that answer nothing and every write would be refused -- rolling back';
  end if;

  if to_regclass('public.credits') is null then
    raise exception
      'public.credits is not there. A movement with no line to belong to is not a thing this file can create -- rolling back';
  end if;

  if to_regclass('public.transactions') is null then
    raise exception
      'public.transactions is not there, so a movement could not name the bank line it came from -- rolling back';
  end if;

  -- `created_by uuid default auth.uid()` is resolved when a ROW IS WRITTEN,
  -- not when the table is created; without this check every insert would fail
  -- months from now for a reason nothing here records.
  if to_regproc('auth.uid') is null then
    raise exception
      'auth.uid() is not there, so credit_movements.created_by would have a default that cannot be evaluated -- rolling back';
  end if;

  -- Section 1e3 attaches it; a money table whose only correction is a delete
  -- must leave a trail.
  if to_regproc('public.audit_trigger') is null then
    raise exception
      'public.audit_trigger() is not there, so the new ledger would be the only money table with no audit trail -- rolling back';
  end if;

  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.credits'::regclass and conname = 'credits_kind_check'
  ) then
    raise exception
      'public.credits has no credits_kind_check, so `kind` does not tell an annuity from a revolving line and the triggers below could not leave annuity credits alone -- rolling back';
  end if;

  -- The seed's date rule reads these four; a missing one would refuse the
  -- whole push in the middle of the seed.
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'credits'
         and column_name in ('disbursement_date', 'created_at', 'first_payment_date',
                             'last_payment_date', 'maturity_date')) <> 5 then
    raise exception
      'public.credits lacks one of disbursement_date, created_at, first_payment_date, last_payment_date, maturity_date, which the opening draw is dated from -- rolling back';
  end if;
end $$;

-- -- 0b. The photograph, taken before anything is seeded ----------------------
--
-- Section 2a compares the seeded balances against THIS, and not against
-- `credits.principal_amount` as it stands afterwards: by then the trigger has
-- written that column itself, and an assertion against it would be the seed
-- agreeing with its own consequence.
drop table if exists pg_temp.credit_principal_before;
create temp table credit_principal_before on commit drop as
select id, principal_amount
  from public.credits
 where kind = 'revolving';

-- -- 1. THE TABLE -------------------------------------------------------------
--
-- `credit_rate_resets`' shape: the same `id` default, the same `on delete
-- cascade` to the line, the same `created_at` / `created_by` pair, the same
-- `(credit_id, <date>)` index.
create table if not exists public.credit_movements (
  id             uuid primary key default gen_random_uuid(),
  credit_id      uuid not null references public.credits(id) on delete cascade,
  moved_on       date not null,
  kind           text not null check (kind in ('draw', 'repay')),
  amount         numeric(18,2) not null check (amount > 0),
  transaction_id uuid references public.transactions(id) on delete set null,
  note           text,
  created_at     timestamptz not null default now(),
  created_by     uuid default auth.uid()
);

create index if not exists credit_movements_by_credit
  on public.credit_movements (credit_id, moved_on);

create index if not exists credit_movements_by_transaction
  on public.credit_movements (transaction_id)
  where transaction_id is not null;

comment on table public.credit_movements is
  'The dated ledger a revolving line is made of: one row per drawdown '
  '(povlačenje) or repayment of principal (povraćaj glavnice). What the line '
  'owes on a date is the net of the rows on or before it, which is what '
  'src/services/creditMovements.ts computes and what the trigger '
  'credit_movements_mirror writes into credits.principal_amount. '
  '20261204090000.';

comment on column public.credit_movements.moved_on is
  'The day the money moved, which is NOT the day the row was written: a '
  'repayment is routinely recorded from a statement days later, and the '
  'interest it changes is the interest from this date onward.';
comment on column public.credit_movements.kind is
  'draw: money taken off the line. repay: principal given back. The two are '
  'the only things that move a balance; interest is an instalment and lives in '
  'credit_installments.';
comment on column public.credit_movements.amount is
  'Always positive, in the credit''s own currency -- a line has one. `kind` '
  'carries the sign, so there is exactly one way to write a repayment of 100.';
comment on column public.credit_movements.transaction_id is
  'The bank line this movement came from, where there was one. `on delete set '
  'null`: a hard delete of the transaction keeps the movement with its origin '
  'forgotten. The two application deletes (delete_statement_cascade, '
  'delete_transaction_cascade) are soft and remove the movement themselves '
  '(20261204100000).';
comment on column public.credit_movements.note is
  'Why this row exists, for a reader who was not there. The seeded opening '
  'draws say so.';

-- -- 1b. Row level security ---------------------------------------------------
--
-- `credit_rate_resets`' policies (baseline): every member reads; the
-- administrator, the owner and the administrative assistant record. Unlike
-- the resets, a movement may also be REMOVED by the same roles: a repayment
-- recorded against the wrong line is not superseded by anything, and a
-- compensating draw would read as money the owner never received.
--
-- UPDATE is granted to nobody signed in, as in Mintflow. A movement is three
-- facts -- which line, which day, how much -- and changing any of them is a
-- different movement; deleting and recording again is the same act with a
-- trail, and it passes the limit check (20261204110000), which judges an
-- INSERT. An update could take a line past its limit unchecked. The mirror
-- still fires on UPDATE, because `service_role` and the owner bypass these
-- policies and a mirror that is only right for some writers is not a mirror.
--
-- `authenticated` is named in the revoke as well as `anon` because Supabase's
-- default privileges on the public schema already grant it everything;
-- stripped first, what is granted is exactly what is meant.
alter table public.credit_movements enable row level security;

revoke all on table public.credit_movements from anon, authenticated;
grant select, insert, delete on table public.credit_movements to authenticated;
grant all on table public.credit_movements to service_role;

drop policy if exists members_only on public.credit_movements;
create policy members_only on public.credit_movements as restrictive
  for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists credit_movements_select on public.credit_movements;
create policy credit_movements_select on public.credit_movements
  for select to authenticated using (true);

drop policy if exists credit_movements_insert on public.credit_movements;
create policy credit_movements_insert on public.credit_movements
  for insert to authenticated
  with check (public.get_my_role() = any (array['administrator', 'owner', 'administrative_assistant']));

-- No update policy: see above. Dropped in case an earlier draft made one.
drop policy if exists credit_movements_update on public.credit_movements;

drop policy if exists credit_movements_delete on public.credit_movements;
create policy credit_movements_delete on public.credit_movements
  for delete to authenticated
  using (public.get_my_role() = any (array['administrator', 'owner', 'administrative_assistant']));

-- -- 1d. The day count -------------------------------------------------------
alter table public.credits
  add column if not exists day_count integer not null default 365;

alter table public.credits drop constraint if exists credits_day_count_check;
alter table public.credits
  add constraint credits_day_count_check check (day_count in (360, 365));

comment on column public.credits.day_count is
  'The interest divisor this agreement uses: actual/365, usual on dinar '
  'facilities, or actual/360, common on euro ones. Defaulted to 365; a line in '
  'another currency is named at push time so the divisor is chosen by '
  'somebody reading the agreement. 20261204090000.';

-- -- 1e. The mirror ----------------------------------------------------------
--
-- `security definer`, which is a decision and not a habit. Under invoker this
-- UPDATE would run under the policies on `public.credits`, and a writer who
-- may record a movement but may not update that row would get an update that
-- matched NOTHING -- no error, and a ledger that disagrees with the column
-- every reader draws. The only value this body can write is the sum of rows
-- that already passed `credit_movements`' own policies, for the one line
-- those rows name; it cannot touch an annuity credit. `search_path` is pinned
-- with `pg_temp` LAST so a temp object cannot shadow `public`.
create or replace function public.credit_movements_mirror_balance()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  touched uuid[] := '{}'::uuid[];
  cid     uuid;
begin
  -- An UPDATE may move a row from one line to another, and then two balances
  -- are wrong: the one it left and the one it joined. `old` is referenced
  -- only where it exists.
  if tg_op <> 'INSERT' then touched := touched || old.credit_id; end if;
  if tg_op <> 'DELETE' then touched := touched || new.credit_id; end if;
  select coalesce(array_agg(distinct x), '{}'::uuid[]) into touched
    from unnest(touched) x;

  foreach cid in array touched loop
    -- THE ROW IS LOCKED BEFORE IT IS SUMMED. In READ COMMITTED a second
    -- writer's sub-select would otherwise be evaluated against a snapshot
    -- taken before the first committed, and the column would permanently
    -- lose the first movement.
    perform 1 from public.credits where id = cid for update;

    update public.credits c
       set principal_amount = coalesce((
             select round(sum(case when m.kind = 'repay' then -m.amount else m.amount end), 2)
               from public.credit_movements m
              where m.credit_id = c.id), 0)
     where c.id = cid
       and c.kind = 'revolving';
  end loop;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$fn$;

comment on function public.credit_movements_mirror_balance() is
  'Keeps credits.principal_amount equal to the net of a REVOLVING line''s '
  'movements, so every reader of that column is right about what is '
  'outstanding with no code change. Never touches an annuity credit. '
  '`security definer` so that a writer who may record a movement but may not '
  'update the credit row cannot leave the two disagreeing in silence. '
  '20261204090000.';

revoke all on function public.credit_movements_mirror_balance() from public, anon;

drop trigger if exists credit_movements_mirror on public.credit_movements;
create trigger credit_movements_mirror
  after insert or update or delete on public.credit_movements
  for each row execute function public.credit_movements_mirror_balance();

-- -- 1e2. A movement belongs to a revolving line, and to nothing else ---------
--
-- Without this, a mis-keyed `credit_id` writes a repayment onto an annuity
-- and the mirror IGNORES it: the ledger shows money moving and every card
-- keeps its figure. So the row is REFUSED, before insert and before update
-- (re-pointing an existing movement is the same mistake by another door).
-- `security definer` because this body READS `public.credits`: the refusal
-- must be about what the credit IS, never about who is looking. The sentence
-- reaches the screen, so it is Serbian; amounts in 1.234,56 (to_char under
-- lc_numeric C gives 1,234.56, and translate swaps the two separators).
create or replace function public.credit_movements_line_must_be_revolving()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
set lc_numeric = 'C'
as $fn$
declare
  v_kind     text;
  v_name     text;
  v_currency text;
begin
  select c.kind, c.name, c.currency into v_kind, v_name, v_currency
    from public.credits c
   where c.id = new.credit_id;

  if not found then
    raise exception 'Kretanje navodi kredit % koji ne postoji.', new.credit_id
      using errcode = 'foreign_key_violation';
  end if;

  if v_kind is distinct from 'revolving' then
    raise exception
      'Kretanje se upisuje samo na revolving liniju, a „%“ je anuitetni kredit. Glavnica anuitetnog kredita je iznos koji je banka pozajmila i koji rate već otplaćuju, pa ovo kretanje (% od % %) ne bi promenilo nijedan iznos na ekranu. Upišite ga na revolving liniju kojoj pripada ili ispravite ratu koju je stvarno platilo.',
      coalesce(v_name, new.credit_id::text),
      case when new.kind = 'draw' then 'povlačenje' else 'povraćaj glavnice' end,
      translate(to_char(new.amount, 'FM999G999G999G990D00'), ',.', '.,'),
      coalesce(v_currency, '')
      using errcode = 'check_violation';
  end if;

  return new;
end
$fn$;

comment on function public.credit_movements_line_must_be_revolving() is
  'Refuses a movement against anything but a revolving line, in Serbian. The '
  'mirror would merely IGNORE such a row, which is worse than refusing it. '
  '`security definer` so that the refusal is about what the credit is and '
  'never about whether the writer can see it. 20261204090000.';

revoke all on function public.credit_movements_line_must_be_revolving() from public, anon;

drop trigger if exists credit_movements_revolving_only on public.credit_movements;
create trigger credit_movements_revolving_only
  before insert or update on public.credit_movements
  for each row execute function public.credit_movements_line_must_be_revolving();

-- -- 1e3. The trail ------------------------------------------------------------
--
-- Every other money table carries `audit_trigger` (baseline: credits,
-- credit_installments, transactions, ...). Attached BEFORE the seed, so the
-- opening draws are in the log beside the `credits` UPDATE the mirror writes
-- for each of them.
drop trigger if exists audit_credit_movements on public.credit_movements;
create trigger audit_credit_movements
  after insert or update or delete on public.credit_movements
  for each row execute function public.audit_trigger();

-- -- 1f. The opening draw ----------------------------------------------------
--
-- One `draw` per existing revolving line, for what that line already says it
-- owes. The trigger is in place BEFORE this runs, so each insert writes the
-- same figure straight back into the column it came from; section 2a holds
-- the result against the photograph of section 0b.
--
-- The date: `disbursement_date`, the day the bank paid out, is the only right
-- answer. Where it is missing, the spec's rule: the EARLIEST date the row
-- knows (`least` skips nulls), and today only when the row knows none. Every
-- row dated by the fallback is printed with the date chosen, because interest
-- before that date is not accrued and the debt chart starts the line there.
--
-- `not exists (… m.credit_id = c.id)` so re-running this file adds nothing.
do $seed$
declare
  r        record;
  v_made   int := 0;
  v_guess  int := 0;
begin
  -- The insert and the report are ONE statement, so the row reported is the
  -- row written. It lands in a temp table rather than being looped over
  -- directly, because a loop over a query opens a cursor, and a WITH holding
  -- a data-modifying statement may not be used in one.
  drop table if exists pg_temp.credit_movements_seeded;
  create temp table credit_movements_seeded (
    name     text,
    moved_on date,
    amount   numeric,
    exact    boolean
  ) on commit drop;

  with seeded as (
    insert into public.credit_movements (credit_id, moved_on, kind, amount, note)
    select c.id,
           coalesce(c.disbursement_date,
                    least(c.created_at::date, c.first_payment_date,
                          c.last_payment_date, c.maturity_date),
                    current_date),
           'draw', c.principal_amount,
           'Početno stanje linije, upisano iz glavnice kredita pri uvođenju kretanja (20261204090000).'
      from public.credits c
     where c.kind = 'revolving' and c.principal_amount > 0
       and not exists (select 1 from public.credit_movements m where m.credit_id = c.id)
    returning credit_id, moved_on, amount
  )
  insert into pg_temp.credit_movements_seeded (name, moved_on, amount, exact)
  select coalesce(c.name, s.credit_id::text), s.moved_on, s.amount,
         c.disbursement_date is not null
    from seeded s
    join public.credits c on c.id = s.credit_id;

  for r in select * from pg_temp.credit_movements_seeded order by name
  loop
    v_made := v_made + 1;
    if r.exact then
      raise notice 'opening draw: % of % dated % (disbursement_date)', r.name, r.amount, r.moved_on;
    else
      v_guess := v_guess + 1;
      raise notice 'opening draw: % of % dated % -- NO disbursement_date: the earliest date the row knows', r.name, r.amount, r.moved_on;
    end if;
  end loop;

  raise notice 'opening draws seeded: %', v_made;
  if v_guess > 0 then
    raise notice 'OF THOSE, % have no disbursement_date and were dated by the fallback. Interest before that date is not accrued; correct the date on Krediti if it is wrong.', v_guess;
  end if;
end $seed$;

-- -- 1f2. And the divisor nobody chose ----------------------------------------
do $daycount$
declare
  r   record;
  v_n int := 0;
begin
  for r in
    select c.name, c.currency, c.day_count
      from public.credits c
     where c.kind = 'revolving'
       and upper(coalesce(c.currency, '')) is distinct from 'RSD'
     order by c.name
  loop
    v_n := v_n + 1;
    raise notice 'day count NOT CHOSEN: % is held in % and takes the default divisor of %',
      coalesce(r.name, '(unnamed)'), coalesce(r.currency, '(no currency)'), r.day_count;
  end loop;

  if v_n > 0 then
    raise notice '% revolving line(s) above are not dinar lines and were given actual/365 by default. Actual/360 is the usual euro convention; set the day count on Krediti before believing any interest figure on them.', v_n;
  end if;
end $daycount$;

-- -- 2. THE CHECKS -----------------------------------------------------------
--
-- Each block raises and rolls the whole file back.

-- -- 2a. THE SEED IS A NO-OP ---------------------------------------------------
--
-- After this file every revolving line owes exactly what it owed before it.
-- Both halves are asked -- the net of the movements, and the column the
-- trigger wrote -- against the section 0b photograph.
do $$
declare
  v_bad text;
  v_n   int;
begin
  select count(*),
         string_agg(coalesce(c.name, '(unnamed)') || ' (was ' || coalesce(b.principal_amount, 0)::text ||
                    ', movements net ' || v.net::text ||
                    ', column now ' || coalesce(c.principal_amount, 0)::text || ')',
                    '; ' order by c.name)
    into v_n, v_bad
    from public.credits c
    join pg_temp.credit_principal_before b on b.id = c.id
   cross join lateral (
      select coalesce(round(sum(case when m.kind = 'repay' then -m.amount else m.amount end), 2), 0) as net
        from public.credit_movements m
       where m.credit_id = c.id
   ) v
   where c.kind = 'revolving'
     and (v.net is distinct from coalesce(b.principal_amount, 0)
          or coalesce(c.principal_amount, 0) is distinct from coalesce(b.principal_amount, 0));

  if v_n > 0 then
    raise exception
      '% revolving line(s) do not owe after this file what they owed before it: %. The opening draw is supposed to make this migration a no-op -- a negative principal cannot be seeded as a positive draw -- rolling back',
      v_n, v_bad;
  end if;

  select count(*) into v_n from public.credits where kind = 'revolving';
  raise notice 'revolving lines whose balance is unchanged by this file: %', v_n;
end $$;

-- -- 2b. THE TRIGGERS STAND, ENABLED, AND THE TWO THAT READ OR WRITE credits ARE DEFINER
--
-- Asked of the catalogue rather than with probe rows on a real database (see
-- the header). A disabled mirror would pass 2a -- the seed would leave the
-- column where it was -- so `tgenabled` is asked too.
do $$
declare
  v_missing text;
begin
  select string_agg(x.tg, ', ') into v_missing
    from (values ('credit_movements_mirror'), ('credit_movements_revolving_only'),
                 ('audit_credit_movements')) as x(tg)
   where not exists (select 1 from pg_trigger t
                      where t.tgrelid = 'public.credit_movements'::regclass
                        and t.tgname = x.tg and not t.tgisinternal and t.tgenabled <> 'D');
  if v_missing is not null then
    raise exception 'trigger(s) % are missing or disabled on public.credit_movements -- rolling back', v_missing;
  end if;

  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public'
                and p.proname in ('credit_movements_mirror_balance', 'credit_movements_line_must_be_revolving')
                and not p.prosecdef) then
    raise exception 'the mirror or the revolving-only check is not security definer, so what it reads or writes in credits would depend on who is looking -- rolling back';
  end if;
end $$;

-- -- 2c. ANON HAS NOTHING, RLS IS ON, MEMBERS ONLY -----------------------------
do $$
declare
  v_priv text;
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    select string_agg(p, ', ' order by p) into v_priv
      from unnest(array['select', 'insert', 'update', 'delete']) p
     where has_table_privilege('anon', 'public.credit_movements', p);
    if v_priv is not null then
      raise exception 'anon holds % on public.credit_movements -- rolling back', v_priv;
    end if;
  end if;

  -- Append-only for everybody signed in: no UPDATE privilege, no update
  -- policy (the limit judges an INSERT; section 1b).
  if has_table_privilege('authenticated', 'public.credit_movements', 'update')
     or exists (select 1 from pg_policies
                 where schemaname = 'public' and tablename = 'credit_movements'
                   and cmd in ('UPDATE', 'ALL') and permissive = 'PERMISSIVE') then
    raise exception 'authenticated may UPDATE public.credit_movements, so a movement could be moved past its line''s limit without the limit check -- rolling back';
  end if;

  if not exists (select 1 from pg_class
                  where oid = 'public.credit_movements'::regclass and relrowsecurity) then
    raise exception 'row level security is not enabled on public.credit_movements -- rolling back';
  end if;

  if not exists (select 1 from pg_policies
                  where schemaname = 'public' and tablename = 'credit_movements'
                    and policyname = 'members_only' and permissive = 'RESTRICTIVE') then
    raise exception 'public.credit_movements is missing its members_only policy -- rolling back';
  end if;
end $$;

-- -- 2d. THE DAY COUNT IS THERE AND REFUSES A THIRD VALUE ----------------------
do $$
declare
  v_default text;
  v_notnull boolean;
begin
  select pg_get_expr(d.adbin, d.adrelid), a.attnotnull
    into v_default, v_notnull
    from pg_attribute a
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
   where a.attrelid = 'public.credits'::regclass
     and a.attname = 'day_count'
     and not a.attisdropped;

  if not found or not v_notnull or v_default is null or v_default not like '365%' then
    raise exception 'public.credits.day_count is not `not null default 365` -- rolling back';
  end if;

  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.credits'::regclass and conname = 'credits_day_count_check') then
    raise exception 'public.credits carries no credits_day_count_check -- rolling back';
  end if;

  raise notice 'credit_movements is ready, mirrored into credits.principal_amount, audited, members only';
end $$;

commit;
