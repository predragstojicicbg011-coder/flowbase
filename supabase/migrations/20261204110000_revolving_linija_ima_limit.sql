-- ============================================================================
-- A revolving line has a limit (revolving linija ima limit)
--
-- Ported from Mintflow's 20270118090000_a_revolving_line_has_a_limit.sql,
-- with the refusal in Serbian. A revolving credit is issued up to a LIMIT,
-- and until now nothing in this database knew it: any amount could be drawn.
-- The owner, 2026-12-04:
--
--   "Svaka revolving linija ima svoj limit na koji je izdata, pa bi bilo
--    poželjno da imam to kao ograničenje."
--
-- RULES
--   * `credits.credit_limit` is the limit, in the line's own currency. Null
--     means no limit (bez limita), so every line that exists today behaves
--     exactly as it does now. A limit, when set, is positive.
--   * A DRAW is refused when, with it added, the line's balance on its own
--     date, or on ANY LATER date, would exceed the limit. The later dates
--     matter: a backdated draw can fit on its own day and still push a
--     movement already recorded after it over the limit.
--   * A REPAY is never refused by the limit.
--   * LOWERING the limit is never refused, even below what is owed: a bank can
--     cut a line, and the rule then only stops new draws.
--
-- THE SENTENCE, the same one the application shows (global constraints):
--
--   Povlačenje od X VAL dovelo bi liniju <naziv> na Y VAL na dan dd.mm.gggg,
--   preko limita od Z VAL (raspoloživo: W VAL).
--
-- Amounts as 1.234,56: `to_char(v, 'FM999G999G999G990D00')` gives 1,234.56
-- under lc_numeric C (measured on PG 18.6, 2026-12-04), and `translate(…,
-- ',.', '.,')` swaps the two separators. G and D follow lc_numeric, so the
-- function pins `lc_numeric = 'C'` itself: the sentence must not change with
-- the server's locale. W can be negative on a line whose limit was lowered
-- below what it owes ("-400,00").
--
-- HOW
--   A BEFORE INSERT trigger on `credit_movements`. Its name sorts after
--   `credit_movements_revolving_only`, so an annuity credit is refused as
--   "not a revolving line" first. It takes the line's row lock before it
--   reads the ledger, so two concurrent draws are judged one after the other
--   and not both against the same snapshot.
--
--   It is SECURITY DEFINER, like `credit_movements_mirror_balance` beside it.
--   Recording a movement is open to roles that may not update `credits`. Run
--   as the caller, `select ... for update` would either raise permission
--   denied, or return no row, the limit would read as null, and the draw
--   would pass unchecked, silently. The limit must be judged on what the line
--   is, never on who is looking. The body reads only the one line named by
--   the row the caller was already allowed to insert, and writes nothing.
--   `search_path` is pinned with `pg_temp` last.
--
-- NOT TOUCHED: `credit_movements_mirror_balance`, the grants and the policies.
--
-- Safe to run twice.
-- Tests: supabase/tests/credit_limit_test.sql.
-- ============================================================================

begin;

do $$
begin
  if to_regclass('public.credit_movements') is null then
    raise exception
      'public.credit_movements is not there, so the limit has no ledger to guard. 20261204090000 has not been applied -- rolling back';
  end if;
  if to_regclass('public.credits') is null then
    raise exception
      'public.credits is not there, so there is nothing to give a limit to -- rolling back';
  end if;
end $$;

alter table public.credits
  add column if not exists credit_limit numeric(18,2);

alter table public.credits
  drop constraint if exists credits_credit_limit_positive;
alter table public.credits
  add constraint credits_credit_limit_positive
  check (credit_limit is null or credit_limit > 0);

comment on column public.credits.credit_limit is
  'The limit a revolving line was issued up to, in the line''s own currency. Null means no limit (bez limita). A draw that would take the balance over it, on its own date or any later one, is refused by credit_movements_within_limit. Lowering it is never refused. 20261204110000.';

create or replace function public.credit_movements_within_limit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
set lc_numeric = 'C'
as $fn$
declare
  v_limit    numeric(18,2);
  v_name     text;
  v_currency text;
  v_date     date;
  v_before   numeric;
  v_fmt      constant text := 'FM999G999G999G990D00';
begin
  if new.kind is distinct from 'draw' then
    return new;
  end if;

  -- The line is locked BEFORE the ledger is read, so a second draw waits for
  -- the first to commit and then re-reads, instead of judging itself against
  -- a snapshot that does not contain it.
  select c.credit_limit, c.name, c.currency
    into v_limit, v_name, v_currency
    from public.credits c
   where c.id = new.credit_id
     for update;

  if not found or v_limit is null then
    return new;
  end if;

  -- The balance on NEW's date and on every later date a movement exists,
  -- before NEW is added. The first date where it plus NEW breaks the limit is
  -- the one named.
  select b.d, b.bal
    into v_date, v_before
    from (
      select d.d,
             coalesce((select sum(case when m.kind = 'repay' then -m.amount else m.amount end)
                         from public.credit_movements m
                        where m.credit_id = new.credit_id and m.moved_on <= d.d), 0) as bal
        from (select new.moved_on as d
              union
              select m.moved_on from public.credit_movements m
               where m.credit_id = new.credit_id and m.moved_on > new.moved_on) d
    ) b
   where b.bal + new.amount > v_limit
   order by b.d
   limit 1;

  if v_date is not null then
    raise exception
      'Povlačenje od % % dovelo bi liniju % na % % na dan %, preko limita od % % (raspoloživo: % %).',
      translate(to_char(new.amount, v_fmt), ',.', '.,'), v_currency,
      v_name,
      translate(to_char(v_before + new.amount, v_fmt), ',.', '.,'), v_currency,
      to_char(v_date, 'DD.MM.YYYY'),
      translate(to_char(v_limit, v_fmt), ',.', '.,'), v_currency,
      translate(to_char(v_limit - v_before, v_fmt), ',.', '.,'), v_currency
      using errcode = 'check_violation';
  end if;

  return new;
end
$fn$;

comment on function public.credit_movements_within_limit() is
  'Refuses a DRAW that would take a revolving line over its credit_limit on its own date or any later one, with the Serbian sentence the application shows. Repayments are never refused. Locks the line first so concurrent draws are judged in turn. Security definer, so the limit is read whatever the writer may see; lc_numeric pinned to C so the amounts read 1.234,56 on any server. 20261204110000.';

revoke all on function public.credit_movements_within_limit() from public, anon;

drop trigger if exists credit_movements_within_limit on public.credit_movements;
create trigger credit_movements_within_limit
  before insert on public.credit_movements
  for each row execute function public.credit_movements_within_limit();

-- The trigger stands, enabled, definer, and fires after the revolving-only
-- check (triggers of one timing fire in name order).
do $$
begin
  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = 'public.credit_movements'::regclass
                    and t.tgname = 'credit_movements_within_limit'
                    and not t.tgisinternal and t.tgenabled <> 'D') then
    raise exception 'credit_movements_within_limit is missing or disabled -- rolling back';
  end if;
  if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'credit_movements_within_limit'
                    and p.prosecdef) then
    raise exception 'credit_movements_within_limit() is not security definer, so a writer who cannot update credits would draw past the limit unchecked -- rolling back';
  end if;
  if 'credit_movements_within_limit' collate "C" <= 'credit_movements_revolving_only' collate "C" then
    raise exception 'the limit trigger would fire before the revolving-only check -- rolling back';
  end if;
end $$;

commit;
