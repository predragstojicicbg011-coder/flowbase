-- ============================================================================
-- What is due now (šta je dospelo sada)
--
-- FlowBase's port of Mintflow's 20270123110000 at c098704, re-derived from
-- FlowBase's own latest view (20261125100000, section F).
--
-- WHAT THIS FILE CHANGES. One view and one new trigger. No table, no column,
-- no policy.
--
--   `public.v_invoice_status`                 last 20261125100000; re-created
--                                             with nine columns more at the end
--   `public.invoices_parent_pl_stays_off()`   new, trigger only, on invoices
--
-- Migration 20261212090000 made the plan table, 20261212100000 writes it;
-- this file reads it.
--
-- ── WHAT IS DUE NOW ──────────────────────────────────────────────────────
--
-- `v_invoice_status` keeps every column of 20261125100000, by name, order
-- and expression, and adds at the end:
--
--   due_now           in invoice currency: what is due up to the end of this
--                     month and not yet paid (an instalment left a cent or
--                     less reads paid and is not in it)
--   due_now_rsd       the same in RSD
--   due_now_eur       the same in EUR
--   next_due_date     the due date of the first instalment not covered
--   has_plan          the invoice has instalment rows
--   spread_months     the invoice's own column (the list badge)
--   plan_count        the invoice's own column (the list badge)
--   plan_paid_count   instalments covered (null without a plan)
--   plan_instalments  jsonb, ordered by seq: {seq, due_date, amount,
--                     amount_rsd, amount_eur, owed, covered, open, open_rsd,
--                     open_eur, status}; null without a plan
--
-- (Mintflow keeps one book and adds eight; FlowBase keeps two, so due_now
-- has an RSD and an EUR twin, and each instalment an open_rsd and open_eur.)
--
-- WITHOUT A PLAN these are today's meaning: due_now is the remaining amount
-- in invoice currency (0 for a document that is not owed or is closed),
-- due_now_rsd is remaining_rsd, due_now_eur is remaining_eur, next_due_date
-- is due_date. Section 3 holds every such row to that.
--
-- WITH A PLAN the instalments are settled in order:
--
--   owed     what a credit note leaves of the instalment. Credits cut the
--            LAST instalments first, working backwards, so the next payment
--            due stays as it was.
--   covered  the cash paid against the invoice -- links, the advance
--            deducted on the bill, and advances used, as `remaining_*`
--            counts them -- laid over the owed amounts from instalment 1 on.
--            A document that is not owed, or a bill closed within its
--            tolerance, reads 1e15: every instalment covered.
--   open     owed - covered; open_rsd and open_eur at the instalment's own
--            share of each book.
--   status   credited (owed 0 of a non-zero amount), paid (open within a
--            cent), overdue (due before today), partly_paid (some covered),
--            due (due by the end of this month), upcoming.
--
-- due_now sums `open` of the instalments due by the end of this month, so a
-- plan whose next instalment is next month shows nothing due, and an unpaid
-- instalment of an earlier month is in it. `calculated_status` stays about
-- the whole invoice.
--
-- The instalments are read by the (invoice_id, seq) unique index, only for an
-- invoice whose `plan_count` is set (section 3 holds `has_plan` to
-- `plan_count`), so a bill without a plan costs no probe. The view stays
-- `security_invoker`, so a reader sees a plan through `invoice_instalments`'
-- own policies, which ask what `invoices` asks.
--
-- ── A PARENT NEVER CARRIES P&L BESIDE ITS ROWS ───────────────────────────
--
-- A row with live children -- a spread parent, or FlowBase's payroll payable
-- (taxes and contributions), whose children carry the cost per employee --
-- has its cost carried by them in `v_pl_entries`.
-- `invoices_parent_pl_stays_off`, before insert or update of `pl_impact`,
-- refuses `pl_impact = true` on such a row:
--
--   PARENT_PL: Faktura <broj> ima redove koji nose njen trošak u P&L-u
--   (broj redova: <n>), pa ne može i sama da ga nosi. Ništa nije sačuvano.
--
-- Payroll needs no marker here: FlowBase's payroll parent is a parent of live
-- rows, which is what the rule asks. Migration 20261212100000 never sets
-- `pl_impact = true` on a row while it has children: turned off, a spread
-- deletes them first. Section 0 counts the live rows already in that state
-- and says so; it neither refuses nor corrects them.
--
-- ── NOT IN THIS PORT ─────────────────────────────────────────────────────
--
-- Mintflow's section 3 re-creates `atlas_base`, its home page's overdue
-- count. FlowBase has no `atlas_base`, so there is nothing to re-create.
--
-- ── RE-RUNNABLE IN PART ──────────────────────────────────────────────────
--
-- Section 0 refuses if the trigger function is there already, or if the view
-- is not the one 20261125100000 wrote: this file is the trigger's only
-- author, and the view's next.
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file stands on ────────────────────────────────────────────
do $$
declare
  v_cols text[];
  v_n    int;
  v_list text;
begin
  if to_regclass('public.invoice_instalments') is null
     or to_regclass('public.v_invoice_status') is null
     or to_regclass('public.invoice_instalments_invoice_id_seq_key') is null then
    raise exception 'public.invoice_instalments, its (invoice_id, seq) index or public.v_invoice_status is missing; 20261212090000 has not been applied -- rolling back';
  end if;
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.invoices'::regclass
         and a.attname in ('spread_months', 'plan_count', 'parent_invoice_id', 'pl_impact', 'deleted_at',
                           'advance_deducted', 'advance_deducted_rsd', 'advance_deducted_eur')
         and not a.attisdropped) <> 8 then
    raise exception 'invoices.spread_months, plan_count, parent_invoice_id, pl_impact, deleted_at or an advance_deducted column is missing -- rolling back';
  end if;
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.invoice_instalments'::regclass
         and a.attname in ('amount', 'amount_rsd', 'amount_eur') and not a.attisdropped) <> 3 then
    raise exception 'invoice_instalments.amount, amount_rsd or amount_eur is missing -- rolling back';
  end if;
  if to_regprocedure('public.set_invoice_spread(uuid, integer, date)') is null
     or to_regprocedure('public.set_invoice_plan(uuid, integer, date, integer)') is null then
    raise exception 'set_invoice_spread or set_invoice_plan is missing; 20261212100000 has not been applied -- rolling back';
  end if;
  if to_regprocedure('public.invoices_parent_pl_stays_off()') is not null
     or exists (select 1 from pg_trigger t where t.tgrelid = 'public.invoices'::regclass and t.tgname = 'invoices_parent_pl_stays_off') then
    raise exception 'public.invoices_parent_pl_stays_off() or its trigger is there already; this file is its only author -- READ IT FIRST -- rolling back';
  end if;

  -- The view is 20261125100000's: used_directly last, nothing after it.
  select array_agg(a.attname::text order by a.attnum) into v_cols
    from pg_attribute a where a.attrelid = 'public.v_invoice_status'::regclass and a.attnum > 0 and not a.attisdropped;
  if v_cols[array_length(v_cols, 1)] <> 'used_directly' or 'due_now' = any (v_cols)
     or not ('remaining_rsd' = any (v_cols)) or not ('remaining_eur' = any (v_cols)) then
    raise exception 'public.v_invoice_status ends in %, not used_directly, already has due_now, or lacks remaining_rsd/remaining_eur; it is not the view 20261125100000 wrote -- READ IT FIRST -- rolling back',
      v_cols[array_length(v_cols, 1)];
  end if;

  -- Live rows that already carry P&L beside live children: said, not refused, not corrected.
  select count(*), string_agg(coalesce(p.invoice_number, p.id::text), ', ' order by p.invoice_date, p.id)
    into v_n, v_list
    from public.invoices p
   where p.deleted_at is null
     and p.pl_impact
     and exists (select 1 from public.invoices c where c.parent_invoice_id = p.id and c.deleted_at is null);
  if v_n > 0 then
    raise notice 'PARENT_PL: % live invoice(s) carry P&L beside live rows of their own and are left as they are: %', v_n, v_list;
  else
    raise notice 'PARENT_PL: no live invoice carries P&L beside live rows of its own';
  end if;
end $$;

-- What every document read before, its columns and its grants.
create temporary table due_now_status_before on commit drop as
  select v.id, to_jsonb(v) as row from public.v_invoice_status v;
create temporary table due_now_shape_before on commit drop as
  select (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
           where a.attrelid = 'public.v_invoice_status'::regclass and a.attnum > 0 and not a.attisdropped) as cols,
         (select c.relacl::text from pg_class c where c.oid = 'public.v_invoice_status'::regclass) as view_acl;

-- ── 1. v_invoice_status: 20261125100000's columns, and what is due now ──────
create or replace view public.v_invoice_status with (security_invoker = 'on') as
 select i.id,
    i.invoice_number,
    i.invoice_date,
    i.due_date,
    i.type,
    i.currency,
    i.amount,
    i.amount_rsd,
    i.amount_eur,
    i.status,
    i.partner_id,
    i.company_id,
    i.pl_category,
    i.pl_subcategory,
    i.department,
    i.dept_subcategory,
    i.expense_description,
    i.revenue_stream,
    i.project_id,
    pr.name as project_name,
    i.cf_type,
    i.cf_frequency,
    i.cf_next_month_est,
    i.note,
    i.pl_impact,
    i.exchange_rate,
    i.eur_rate,
    i.parent_invoice_id,
    p.name as partner_name,
    c.name as company_name,
    pay.paid_rsd as paid_amount_rsd,
    pay.paid_eur as paid_amount_eur,
    case
      when linked.not_owed then 0::numeric
      when s.closed then 0::numeric
      else greatest(0::numeric, coalesce(i.amount_rsd, 0) + adj.total_rsd - i.advance_deducted_rsd - pay.paid_rsd - used.used_rsd)
    end as remaining_rsd,
    case
      when linked.not_owed then 0::numeric
      when s.closed then 0::numeric
      else greatest(0::numeric, coalesce(i.amount_eur, 0) + adj.total_eur - i.advance_deducted_eur - pay.paid_eur - used.used_eur)
    end as remaining_eur,
    case
      when linked.not_owed then 'paid'
      when s.settled <= 0 then 'unpaid'
      when s.closed then 'paid'
      when pay.paid <= 0 and adj.credits = 0 and used.used = 0 then 'unpaid'
      else 'partial'
    end as calculated_status,
    pay.paid as paid_amount,
    i.reference_number,
    i.account_number,
    i.advance_deducted,
    i.advance_deducted_rsd,
    i.advance_deducted_eur,
    (coalesce(i.amount, 0) + adj.total - i.advance_deducted - used.used) as amount_due,
    (coalesce(i.amount_rsd, 0) + adj.total_rsd - i.advance_deducted_rsd - used.used_rsd) as amount_due_rsd,
    (coalesce(i.amount_eur, 0) + adj.total_eur - i.advance_deducted_eur - used.used_eur) as amount_due_eur,
    i.lease_id,
    i.service_month,
    i.document_type,
    i.adjusts_invoice_id,
    adj.total as adjustments,
    adj.total_rsd as adjustments_rsd,
    adj.total_eur as adjustments_eur,
    ((i.document_type in ('credit_note', 'debit_note') and i.adjusts_invoice_id is null)
      or (i.document_type = 'advance_invoice' and not i.prior_period and cov.covered = 0)) as unlinked,
    i.prior_period,
    used.used as advance_used,
    used.used_rsd as advance_used_rsd,
    used.used_eur as advance_used_eur,
    case when i.document_type = 'advance_invoice' then coalesce(i.amount, 0) - spent.spent end as advance_open,
    cov.covered,
    direct.used_directly,
    case
      when plan.has_plan then plan.due_now
      when linked.not_owed then 0::numeric
      when s.closed then 0::numeric
      else greatest(0::numeric, coalesce(i.amount, 0) + adj.total - i.advance_deducted - pay.paid - used.used)
    end as due_now,
    case
      when plan.has_plan then plan.due_now_rsd
      when linked.not_owed then 0::numeric
      when s.closed then 0::numeric
      else greatest(0::numeric, coalesce(i.amount_rsd, 0) + adj.total_rsd - i.advance_deducted_rsd - pay.paid_rsd - used.used_rsd)
    end as due_now_rsd,
    case
      when plan.has_plan then plan.due_now_eur
      when linked.not_owed then 0::numeric
      when s.closed then 0::numeric
      else greatest(0::numeric, coalesce(i.amount_eur, 0) + adj.total_eur - i.advance_deducted_eur - pay.paid_eur - used.used_eur)
    end as due_now_eur,
    case when plan.has_plan then plan.next_due_date else i.due_date end as next_due_date,
    plan.has_plan,
    i.spread_months,
    i.plan_count,
    case when plan.has_plan then plan.paid_count::int end as plan_paid_count,
    plan.plan_instalments
   from public.invoices i
     left join public.partners p on p.id = i.partner_id
     left join public.companies c on c.id = i.company_id
     left join public.projects pr on pr.id = i.project_id
     cross join lateral (
       select coalesce(sum(itl.allocated_amount), 0::numeric) as paid,
              coalesce(sum(itl.allocated_amount_rsd), 0::numeric) as paid_rsd,
              coalesce(sum(itl.allocated_amount_eur), 0::numeric) as paid_eur
         from public.invoice_transaction_links itl
        where itl.invoice_id = i.id) pay
     cross join lateral (
       select coalesce(sum(a.amount), 0::numeric) as total,
              coalesce(sum(a.amount_rsd), 0::numeric) as total_rsd,
              coalesce(sum(a.amount_eur), 0::numeric) as total_eur,
              coalesce(-sum(a.amount) filter (where a.document_type = 'credit_note'), 0::numeric) as credits
         from public.invoices a
        where a.adjusts_invoice_id = i.id
          and a.deleted_at is null
          and a.document_type = 'credit_note'
          and i.document_type = 'invoice') adj
     cross join lateral (
       select coalesce(sum(u.amount), 0::numeric) as used,
              coalesce(sum(u.amount_rsd), 0::numeric) as used_rsd,
              coalesce(sum(u.amount_eur), 0::numeric) as used_eur
         from public.advance_usage u
        where u.final_invoice_id = i.id
          and i.document_type = 'invoice') used
     cross join lateral (
       select coalesce(sum(u.amount), 0::numeric) as spent
         from public.advance_usage u
         join public.invoices f on f.id = u.final_invoice_id and f.deleted_at is null
        where u.advance_invoice_id = i.id
          and i.document_type = 'advance_invoice') spent
     cross join lateral (
       select coalesce(sum(cv.amount), 0::numeric) as covered
         from public.advance_coverage cv
         join public.invoices av on av.id = cv.advance_invoice_id and av.deleted_at is null
        where (i.document_type = 'advance_invoice' and cv.advance_invoice_id = i.id)
           or (i.document_type = 'proforma' and cv.proforma_id = i.id)) cov
     cross join lateral (
       select coalesce(sum(u.amount), 0::numeric) as used_directly
         from public.advance_usage u
         join public.invoices f on f.id = u.final_invoice_id and f.deleted_at is null
        where u.advance_invoice_id = i.id
          and i.document_type = 'proforma') direct
     cross join lateral (
       select (i.document_type = 'credit_note' and i.adjusts_invoice_id is not null)
              or i.document_type = 'advance_invoice' as not_owed) linked
     cross join lateral (
       select pay.paid + i.advance_deducted + adj.credits + used.used as settled) s0
     cross join lateral (
       select s0.settled,
              s0.settled > 0
              and round(coalesce(i.amount, 0) + adj.total + adj.credits - s0.settled, 2)
                  <= greatest(0.01, round(1.00 * coalesce(i.amount, 0) / nullif(i.amount_rsd, 0), 2)) as closed) s
     cross join lateral (
       select case when linked.not_owed or s.closed then 1e15::numeric
                   else pay.paid + i.advance_deducted + used.used end as cash,
              adj.credits,
              (date_trunc('month', current_date) + interval '1 month - 1 day')::date as eom) dn
     left join lateral (
       select count(*) > 0 as has_plan,
              coalesce(sum(k.open) filter (where k.due_date <= dn.eom and k.open > 0.01), 0::numeric) as due_now,
              coalesce(sum(k.open_rsd) filter (where k.due_date <= dn.eom and k.open > 0.01), 0::numeric) as due_now_rsd,
              coalesce(sum(k.open_eur) filter (where k.due_date <= dn.eom and k.open > 0.01), 0::numeric) as due_now_eur,
              min(k.due_date) filter (where k.open > 0.01) as next_due_date,
              count(*) filter (where k.open <= 0.01) as paid_count,
              jsonb_agg(jsonb_build_object(
                'seq', k.seq,
                'due_date', k.due_date,
                'amount', k.amount,
                'amount_rsd', k.amount_rsd,
                'amount_eur', k.amount_eur,
                'owed', k.owed,
                'covered', k.covered,
                'open', k.open,
                'open_rsd', k.open_rsd,
                'open_eur', k.open_eur,
                'status', case
                            when k.owed = 0 and k.amount <> 0 then 'credited'
                            when k.open <= 0.01 then 'paid'
                            when k.due_date < current_date then 'overdue'
                            when k.covered > 0 then 'partly_paid'
                            when k.due_date <= dn.eom then 'due'
                            else 'upcoming'
                          end) order by k.seq) as plan_instalments
         from (
           select c.seq, c.due_date, c.amount, c.amount_rsd, c.amount_eur, c.owed, c.covered,
                  c.owed - c.covered as open,
                  round((c.owed - c.covered) * c.amount_rsd / nullif(c.amount, 0), 2) as open_rsd,
                  round((c.owed - c.covered) * c.amount_eur / nullif(c.amount, 0), 2) as open_eur
             from (
               select o.*, greatest(0::numeric, least(o.owed, dn.cash - (sum(o.owed) over (order by o.seq) - o.owed))) as covered
                 from (
                   select ii.seq, ii.due_date, ii.amount, ii.amount_rsd, ii.amount_eur,
                          greatest(0::numeric, least(ii.amount, sum(ii.amount) over (order by ii.seq desc) - dn.credits)) as owed
                     from public.invoice_instalments ii
                    where ii.invoice_id = i.id
                      and i.plan_count is not null
                 ) o
             ) c
         ) k
     ) plan on true
  where i.parent_invoice_id is null;

-- `create or replace view` replaces the options with the ones it names; said
-- again, so it cannot depend on that.
alter view public.v_invoice_status set (security_invoker = on);
revoke all on public.v_invoice_status from anon;
grant all on public.v_invoice_status to authenticated, service_role;

-- ── 2. A parent never carries P&L beside its rows ──────────────────────────
create function public.invoices_parent_pl_stays_off()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n int;
begin
  if not coalesce(new.pl_impact, false) then
    return new;
  end if;
  -- Definer: the rows are counted whatever the person saving may see of them.
  select count(*) into v_n
    from public.invoices c
   where c.parent_invoice_id = new.id
     and c.deleted_at is null;
  if v_n > 0 then
    raise exception using errcode = 'check_violation',
      message = format('PARENT_PL: Faktura %s ima redove koji nose njen trošak u P&L-u (broj redova: %s), pa ne može i sama da ga nosi. Ništa nije sačuvano.',
                       coalesce(new.invoice_number, 'bez broja'), v_n);
  end if;
  return new;
end $$;

revoke all on function public.invoices_parent_pl_stays_off() from public, anon, authenticated, service_role;

create trigger invoices_parent_pl_stays_off
  before insert or update of pl_impact on public.invoices
  for each row execute function public.invoices_parent_pl_stays_off();

-- ── 3. The catalogue and the rows say what this file means ─────────────────
--
-- Nothing here writes. Each check names what it found.
do $$
declare
  v_changed text;
  v_n       int;
  v_cols    text[];
  v_new     text[] := array['due_now', 'due_now_rsd', 'due_now_eur', 'next_due_date', 'has_plan', 'spread_months',
                            'plan_count', 'plan_paid_count', 'plan_instalments'];
  b         record;
  r         record;
begin
  -- 3a. Every document reads exactly as before, every old column.
  select string_agg(b0.id::text, ', '), count(*) into v_changed, v_n
    from due_now_status_before b0
    left join public.v_invoice_status a on a.id = b0.id
   where a.id is null or (to_jsonb(a) - v_new) is distinct from b0.row;
  if v_changed is not null then
    raise exception '% document(s) would read differently in v_invoice_status: % -- rolling back', v_n, v_changed;
  end if;
  if (select count(*) from public.v_invoice_status) <> (select count(*) from due_now_status_before) then
    raise exception 'v_invoice_status would hold a different number of rows -- rolling back';
  end if;

  -- 3b. Without a plan the new columns are today's meaning.
  select count(*) into v_n from public.v_invoice_status v
   where not v.has_plan
     and (v.next_due_date is distinct from v.due_date
          or v.due_now_rsd is distinct from v.remaining_rsd or v.due_now_eur is distinct from v.remaining_eur
          or v.due_now is null or v.due_now < 0 or v.plan_instalments is not null or v.plan_paid_count is not null);
  if v_n > 0 then
    raise exception '% document(s) without a plan read a due_now, due_now_rsd, due_now_eur or next_due_date that is not today''s -- rolling back', v_n;
  end if;
  select count(*) into v_n from public.v_invoice_status v
   where v.has_plan is null or v.has_plan <> (v.plan_count is not null)
      or (v.has_plan and (v.due_now is null or v.due_now_rsd is null or v.due_now_eur is null or v.plan_paid_count is null
                          or jsonb_array_length(v.plan_instalments) <> v.plan_count));
  if v_n > 0 then
    raise exception '% document(s) with a plan read has_plan, plan_count or plan_instalments that disagree -- rolling back', v_n;
  end if;

  -- 3c. The view: invoker, its grants, every old column in place, the nine new ones last.
  if not coalesce((select option_value::boolean from pg_class c join pg_namespace n on n.oid = c.relnamespace,
                     pg_options_to_table(c.reloptions) where n.nspname = 'public' and c.relname = 'v_invoice_status'
                     and option_name = 'security_invoker'), false) then
    raise exception 'public.v_invoice_status lost security_invoker -- rolling back';
  end if;
  select * into b from due_now_shape_before;
  select array_agg(a.attname::text order by a.attnum) into v_cols
    from pg_attribute a where a.attrelid = 'public.v_invoice_status'::regclass and a.attnum > 0 and not a.attisdropped;
  if v_cols is distinct from b.cols || v_new then
    raise exception 'public.v_invoice_status has the columns % -- rolling back', v_cols;
  end if;
  if (select c.relacl::text from pg_class c where c.oid = 'public.v_invoice_status'::regclass) is distinct from b.view_acl then
    raise exception 'public.v_invoice_status changed its grants -- rolling back';
  end if;
  if has_table_privilege('anon', 'public.v_invoice_status', 'select') then
    raise exception 'anon may read public.v_invoice_status -- rolling back';
  end if;

  -- 3d. The guard: a before row trigger on insert and on update of pl_impact, definer, no API role may call it.
  select t.tgenabled, t.tgtype, p.prosecdef, p.proconfig,
         (select array_agg(a.attname::text) from pg_attribute a
           where a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])) as cols
    into r
    from pg_trigger t join pg_proc p on p.oid = t.tgfoid
   where t.tgrelid = 'public.invoices'::regclass and t.tgname = 'invoices_parent_pl_stays_off'
     and p.oid = 'public.invoices_parent_pl_stays_off()'::regprocedure;
  if not found then
    raise exception 'the trigger invoices_parent_pl_stays_off on public.invoices is not there -- rolling back';
  end if;
  -- tgtype: ROW 1, BEFORE 2, INSERT 4, UPDATE 16.
  if r.tgenabled <> 'O' or r.tgtype <> (1 | 2 | 4 | 16) or r.cols is distinct from array['pl_impact'] then
    raise exception 'invoices_parent_pl_stays_off is not an enabled BEFORE INSERT OR UPDATE OF pl_impact row trigger (enabled %, type %, columns %) -- rolling back',
      r.tgenabled, r.tgtype, r.cols;
  end if;
  if not r.prosecdef or r.proconfig is null or not ('search_path=public, pg_temp' = any (r.proconfig)) then
    raise exception 'invoices_parent_pl_stays_off() is not security definer with search_path public, pg_temp -- rolling back';
  end if;
  if has_function_privilege('anon', 'public.invoices_parent_pl_stays_off()', 'execute')
     or has_function_privilege('authenticated', 'public.invoices_parent_pl_stays_off()', 'execute') then
    raise exception 'an API role may execute invoices_parent_pl_stays_off() -- rolling back';
  end if;

  raise notice 'section 3: every old column of every document as before, without a plan today''s meaning, nine columns last, grants and invoker kept, and the PARENT_PL guard in place';
end $$;

commit;
