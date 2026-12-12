-- ============================================================================
-- An invoice can be indexed to a currency (faktura vezana za valutu)
--
-- FlowBase's port of Mintflow's 20270124100000 at dded006, re-derived from
-- FlowBase's own latest view (20261212110000, section 1).
--
-- WHAT THIS FILE CHANGES. Two columns and one constraint on invoices, two
-- columns, one constraint and one index on transactions, one view, three
-- functions (one definer, two trigger functions) and three triggers. No
-- policy, no gate, no existing function.
--
--   `public.invoices.index_currency`   new, text (ISO code)
--   `public.invoices.index_amount`     new, numeric(14,2)
--   `invoices_index_check`             new, check
--   `public.v_invoice_status`          last 20261212110000; re-created with
--                                      three columns more at the end
--   `public.transactions.index_difference_of_tx`       new, uuid
--   `public.transactions.index_difference_of_invoice`  new, uuid
--   `transactions_index_difference_check`               new, check
--   `transactions_index_difference_idx`                 new, partial index
--   `public.index_differences_release(uuid, uuid, uuid)`  new, definer
--   `public.index_difference_follows_its_link()`          new, trigger fn
--   `public.index_differences_follow_their_payment()`     new, trigger fn
--   trigger `index_difference_follows_its_link`           new, on links
--   trigger `index_differences_go_with_their_payment`     new, on transactions
--   trigger `index_differences_go_when_not_a_payment`     new, on transactions
--
-- ── WHY ──────────────────────────────────────────────────────────────────
--
-- A bill written in one currency (usually RSD) can be indexed to another
-- (usually EUR): what is owed is the stated EUR amount at the rate on the day
-- of payment (valutna klauzula). `invoices.is_indexed` has said so since the
-- baseline, and nothing reads it. This file stores what the bill is worth in
-- the index currency, and lets the view say how much of it is still owed.
-- The rate itself is not stored: the client fetches NBS rates and works out
-- the value today and the settlement.
--
-- ── THE COLUMNS AND THE RULE ─────────────────────────────────────────────
--
--   index_currency   the currency the bill is indexed to, an upper-case
--                    three-letter code
--   index_amount     what the bill is worth in it, with the bill's own sign
--
-- `invoices_index_check`: the two are null together. When set, the code is
-- three upper-case letters and is not the invoice's own currency,
-- index_amount has the sign of amount and is not 0 (a 0 would leave
-- remaining_index nothing to scale by), and is_indexed is true. A row with
-- is_indexed true and neither column -- every indexed row before this file --
-- is allowed, and reads as a plain bill until someone enters an amount: no
-- amount is guessed here.
--
-- Every existing row has both columns null, so the check holds on the rows
-- already there and is validated as it is added.
--
-- ── THE VIEW ─────────────────────────────────────────────────────────────
--
-- `v_invoice_status` keeps every column of 20261212110000, by name, order and
-- expression, and every join, and adds at the end:
--
--   index_currency    the invoice's own column
--   index_amount      the invoice's own column
--   remaining_index   null when index_amount is null; otherwise
--                     round(index_amount * outstanding / amount, 2)
--
-- `outstanding` is the remainder in the invoice's own currency that the
-- view's settled/partial rule already works with: 0 for a document that is
-- not owed (a linked credit note, an advance invoice) or a bill closed within
-- its tolerance (`s.closed`, the rule `calculated_status` reads 'paid' by),
-- otherwise greatest(0, amount + adjustments - advance_deducted - paid_amount
-- - advance_used). It is the expression of `due_now` for a bill without a
-- plan, the own-currency twin of `remaining_rsd` and `remaining_eur`. It is
-- NOT `due_now` itself: for a bill with an instalment plan `due_now` is only
-- what falls due this month, and the index owed is the whole remainder.
--
-- (Mintflow's remainder has no `advance_deducted`; FlowBase deducts the
-- advance on the bill itself, and the remainder here deducts it as
-- `remaining_rsd` does.)
--
-- So a credit note reduces the index at the invoice-date ratio (a note of 10%
-- of the amount takes 10% of the index), a payment reduces it in proportion
-- to the booked share it covered, and a bill that reads 'paid' owes 0.
--
-- ── A DIFFERENCE GOES WITH ITS PAIR ───────────────────────────────────────
--
-- A payment settled against an indexed invoice books the currency difference
-- as a transaction of its own: a loss carried by the payment in cash, or a
-- gain linked to the invoice for the rest of it. That entry belongs to ONE
-- payment and ONE invoice, and the client writes both on it:
--
--   index_difference_of_tx        the payment (transactions.id)
--   index_difference_of_invoice   the invoice (invoices.id)
--
-- Null together (`transactions_index_difference_check`), and null on every
-- other row: a manual currency difference, and every row before this file,
-- carries neither. No foreign key: transactions are soft-deleted, and the
-- payment and the invoice outlive the entry either way.
--
-- When the pair is released, the entry is released with it, so a payment
-- linked again books its difference once, never twice. Three triggers, each
-- calling `index_differences_release`:
--
--   (i)   AFTER DELETE on invoice_transaction_links of (P, I), P not itself
--         a difference entry: the live entries of (P, I) go. This is detach
--         in the transaction dialog, a retype that lets the invoices go, a
--         row removed from a reopened statement, and every other path that
--         deletes the link.
--   (ii)  AFTER UPDATE OF deleted_at on transactions, a payment P becoming
--         deleted (soft_delete_row, delete_statement_cascade, the row move):
--         every live entry of P goes.
--   (iii) AFTER UPDATE OF type on transactions, a live payment P that stops
--         being `invoice_payment`: every live entry of P goes.
--
-- "Goes" is what deleting a payment has always done (soft_delete_row,
-- writeOrder.ts): the entry's links are deleted, and the entry itself is
-- soft-deleted (deleted_at = now(), deleted_by = who released the pair: the
-- payment's deleted_by in (ii), auth.uid() otherwise). A difference entry
-- deleted on its own touches nothing else: its link going fires (i) with P
-- the entry itself, which is skipped, and its own soft delete fires (ii) on
-- a row that is an entry, which is skipped by the trigger's WHEN.
--
-- The triggers write no invoice, so neither the spread's writer flag
-- (`flowbase.spread_writer`, 20261212100000) nor `soft_delete_row` is
-- touched; a spread bill's own rules see an ordinary link delete and an
-- ordinary soft delete. A closed period refuses the release exactly as it
-- refuses deleting the payment itself, and the whole statement with it. The
-- function is definer, so the release does not depend on the policies of
-- whoever deleted the link; it is callable by no client.
--
-- ── NOT RE-RUNNABLE ──────────────────────────────────────────────────────
--
-- Section 0 refuses if any column, constraint, index, function or trigger of
-- this file is there already: this file is their only author. The view is
-- create or replace.
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file stands on ────────────────────────────────────────────
do $$
declare
  v_cols text[];
  v_c    text[] := array['id', 'invoice_number', 'invoice_date', 'due_date', 'type', 'currency', 'amount',
                         'amount_rsd', 'amount_eur', 'status', 'partner_id', 'company_id', 'pl_category',
                         'pl_subcategory', 'department', 'dept_subcategory', 'expense_description',
                         'revenue_stream', 'project_id', 'project_name', 'cf_type', 'cf_frequency',
                         'cf_next_month_est', 'note', 'pl_impact', 'exchange_rate', 'eur_rate', 'parent_invoice_id',
                         'partner_name', 'company_name', 'paid_amount_rsd', 'paid_amount_eur', 'remaining_rsd',
                         'remaining_eur', 'calculated_status', 'paid_amount', 'reference_number', 'account_number',
                         'advance_deducted', 'advance_deducted_rsd', 'advance_deducted_eur', 'amount_due',
                         'amount_due_rsd', 'amount_due_eur', 'lease_id', 'service_month', 'document_type',
                         'adjusts_invoice_id', 'adjustments', 'adjustments_rsd', 'adjustments_eur', 'unlinked',
                         'prior_period', 'advance_used', 'advance_used_rsd', 'advance_used_eur', 'advance_open',
                         'covered', 'used_directly', 'due_now', 'due_now_rsd', 'due_now_eur', 'next_due_date',
                         'has_plan', 'spread_months', 'plan_count', 'plan_paid_count', 'plan_instalments'];
begin
  if to_regclass('public.v_invoice_status') is null or to_regclass('public.invoice_instalments') is null then
    raise exception 'public.v_invoice_status or public.invoice_instalments is missing; 20261212110000 has not been applied -- rolling back';
  end if;
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.invoices'::regclass
         and a.attname in ('is_indexed', 'currency', 'amount', 'advance_deducted', 'plan_count', 'parent_invoice_id')
         and not a.attisdropped) <> 6 then
    raise exception 'invoices.is_indexed, currency, amount, advance_deducted, plan_count or parent_invoice_id is missing -- rolling back';
  end if;
  if exists (select 1 from pg_attribute a
              where a.attrelid = 'public.invoices'::regclass
                and a.attname in ('index_currency', 'index_amount') and not a.attisdropped)
     or exists (select 1 from pg_constraint k
                 where k.conrelid = 'public.invoices'::regclass and k.conname = 'invoices_index_check') then
    raise exception 'invoices.index_currency, index_amount or invoices_index_check is there already; this file is their only author -- READ IT FIRST -- rolling back';
  end if;
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.transactions'::regclass
         and a.attname in ('type', 'deleted_at', 'deleted_by') and not a.attisdropped) <> 3
     or to_regclass('public.invoice_transaction_links') is null then
    raise exception 'transactions.type, deleted_at or deleted_by, or invoice_transaction_links, is missing -- rolling back';
  end if;
  if exists (select 1 from pg_attribute a
              where a.attrelid = 'public.transactions'::regclass
                and a.attname in ('index_difference_of_tx', 'index_difference_of_invoice') and not a.attisdropped)
     or exists (select 1 from pg_constraint k
                 where k.conrelid = 'public.transactions'::regclass and k.conname = 'transactions_index_difference_check')
     or to_regclass('public.transactions_index_difference_idx') is not null
     or to_regprocedure('public.index_differences_release(uuid, uuid, uuid)') is not null
     or to_regprocedure('public.index_difference_follows_its_link()') is not null
     or to_regprocedure('public.index_differences_follow_their_payment()') is not null
     or exists (select 1 from pg_trigger t
                 where not t.tgisinternal
                   and t.tgname in ('index_difference_follows_its_link', 'index_differences_go_with_their_payment',
                                    'index_differences_go_when_not_a_payment')) then
    raise exception 'a column, constraint, index, function or trigger of this file is there already; this file is their only author -- READ IT FIRST -- rolling back';
  end if;

  -- The view is 20261212110000's: exactly its columns, in its order, and its
  -- instalment settlement (credits cut the last instalment first).
  select array_agg(a.attname::text order by a.attnum) into v_cols
    from pg_attribute a where a.attrelid = 'public.v_invoice_status'::regclass and a.attnum > 0 and not a.attisdropped;
  if v_cols is distinct from v_c then
    raise exception 'public.v_invoice_status has the columns %, not the ones 20261212110000 wrote; this file re-creates it from that definition -- READ IT FIRST -- rolling back',
      v_cols;
  end if;
  if regexp_replace(lower(pg_get_viewdef('public.v_invoice_status'::regclass)), '\s+', ' ', 'g')
       not like '%sum(ii.amount) over (order by ii.seq desc)%' then
    raise exception 'public.v_invoice_status does not settle instalments as 20261212110000 wrote it -- READ IT FIRST -- rolling back';
  end if;
end $$;

-- What every document read before, its columns and its grants.
create temporary table indexed_status_before on commit drop as
  select v.id, to_jsonb(v) as row from public.v_invoice_status v;
create temporary table indexed_shape_before on commit drop as
  select (select array_agg(a.attname::text order by a.attnum) from pg_attribute a
           where a.attrelid = 'public.v_invoice_status'::regclass and a.attnum > 0 and not a.attisdropped) as cols,
         (select c.relacl::text from pg_class c where c.oid = 'public.v_invoice_status'::regclass) as view_acl;

-- ── 1. The columns and the rule ────────────────────────────────────────────
alter table public.invoices
  add column index_currency text,
  add column index_amount numeric(14,2);

alter table public.invoices
  add constraint invoices_index_check check (
    (index_currency is null and index_amount is null)
    or (index_currency is not null and index_amount is not null
        and index_currency ~ '^[A-Z]{3}$'
        and index_currency <> currency
        and index_amount <> 0
        and sign(index_amount) = sign(amount)
        and is_indexed is true));

comment on column public.invoices.index_currency is
  'An indexed invoice (valutna klauzula): the currency it is indexed to, an upper-case ISO code other than currency. '
  'Set together with index_amount, and only with is_indexed true. 20261212120000.';
comment on column public.invoices.index_amount is
  'An indexed invoice: what it is worth in index_currency, with the sign of amount, never 0. Set together with '
  'index_currency. Null on a legacy is_indexed row, which reads as a plain bill. 20261212120000.';

-- ── 1b. A difference entry names its payment and its invoice ──────────────
alter table public.transactions
  add column index_difference_of_tx uuid,
  add column index_difference_of_invoice uuid;

alter table public.transactions
  add constraint transactions_index_difference_check check (
    (index_difference_of_tx is null) = (index_difference_of_invoice is null));

create index transactions_index_difference_idx
  on public.transactions (index_difference_of_tx, index_difference_of_invoice)
  where index_difference_of_tx is not null;

comment on column public.transactions.index_difference_of_tx is
  'On the currency difference of an indexed invoice''s settlement only: the payment (transactions.id) it was booked '
  'with. Set together with index_difference_of_invoice; the entry is released with the pair. 20261212120000.';
comment on column public.transactions.index_difference_of_invoice is
  'On the currency difference of an indexed invoice''s settlement only: the invoice it was booked for. Set together '
  'with index_difference_of_tx. 20261212120000.';

-- ── 1c. The difference is released with its pair ───────────────────────────
--
-- The live difference entries of payment p_tx (of invoice p_invoice; null:
-- of every invoice): their links deleted, they soft-deleted by p_by. Returns
-- how many went.
create function public.index_differences_release(p_tx uuid, p_invoice uuid, p_by uuid)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ids uuid[];
begin
  select array_agg(t.id order by t.id) into v_ids
    from public.transactions t
   where t.index_difference_of_tx = p_tx
     and (p_invoice is null or t.index_difference_of_invoice = p_invoice)
     and t.deleted_at is null;
  if v_ids is null then
    return 0;
  end if;
  delete from public.invoice_transaction_links where transaction_id = any (v_ids);
  update public.transactions set deleted_at = now(), deleted_by = p_by
   where id = any (v_ids) and deleted_at is null;
  return cardinality(v_ids);
end $$;

comment on function public.index_differences_release(uuid, uuid, uuid) is
  'Releases the live currency-difference entries booked with payment p_tx (for invoice p_invoice; null: every '
  'invoice): deletes their links and soft-deletes them by p_by. Called by the triggers of 20261212120000 only.';

-- (i) A link deleted: its pair's entries go. A link of an entry itself is skipped.
create function public.index_difference_follows_its_link()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.transactions t
              where t.id = old.transaction_id and t.index_difference_of_tx is not null) then
    return null;
  end if;
  perform public.index_differences_release(old.transaction_id, old.invoice_id, auth.uid());
  return null;
end $$;

create trigger index_difference_follows_its_link
  after delete on public.invoice_transaction_links
  for each row execute function public.index_difference_follows_its_link();

-- (ii) and (iii) A payment deleted, or no longer an invoice payment: all its entries go.
create function public.index_differences_follow_their_payment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.index_differences_release(
    new.id, null, case when tg_name = 'index_differences_go_with_their_payment' then coalesce(new.deleted_by, auth.uid())
                       else auth.uid() end);
  return null;
end $$;

create trigger index_differences_go_with_their_payment
  after update of deleted_at on public.transactions
  for each row
  when (old.deleted_at is null and new.deleted_at is not null and new.index_difference_of_tx is null)
  execute function public.index_differences_follow_their_payment();

create trigger index_differences_go_when_not_a_payment
  after update of type on public.transactions
  for each row
  when (old.type = 'invoice_payment' and new.type is distinct from 'invoice_payment'
        and new.deleted_at is null and new.index_difference_of_tx is null)
  execute function public.index_differences_follow_their_payment();

revoke all on function public.index_differences_release(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.index_difference_follows_its_link() from public, anon, authenticated, service_role;
revoke all on function public.index_differences_follow_their_payment() from public, anon, authenticated, service_role;

-- ── 2. v_invoice_status: 20261212110000's columns, and the index ───────────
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
    plan.plan_instalments,
    i.index_currency,
    i.index_amount,
    case
      when i.index_amount is null then null::numeric
      when linked.not_owed then 0::numeric
      when s.closed then 0::numeric
      else round(i.index_amount * greatest(0::numeric, coalesce(i.amount, 0) + adj.total - i.advance_deducted - pay.paid - used.used)
                 / nullif(i.amount, 0), 2)
    end as remaining_index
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

-- ── 3. The catalogue and the rows say what this file means ─────────────────
--
-- Nothing here writes. Each check names what it found.
do $$
declare
  v_changed text;
  v_n       int;
  v_cols    text[];
  v_new     text[] := array['index_currency', 'index_amount', 'remaining_index'];
  b         record;
begin
  -- 3a. Every document reads exactly as before, every old column.
  select string_agg(b0.id::text, ', '), count(*) into v_changed, v_n
    from indexed_status_before b0
    left join public.v_invoice_status a on a.id = b0.id
   where a.id is null or (to_jsonb(a) - v_new) is distinct from b0.row;
  if v_changed is not null then
    raise exception '% document(s) would read differently in v_invoice_status: % -- rolling back', v_n, v_changed;
  end if;
  if (select count(*) from public.v_invoice_status) <> (select count(*) from indexed_status_before) then
    raise exception 'v_invoice_status would hold a different number of rows -- rolling back';
  end if;

  -- 3b. The view: invoker, its grants, every old column in place, the three new ones last.
  if not coalesce((select option_value::boolean from pg_class c join pg_namespace n on n.oid = c.relnamespace,
                     pg_options_to_table(c.reloptions) where n.nspname = 'public' and c.relname = 'v_invoice_status'
                     and option_name = 'security_invoker'), false) then
    raise exception 'public.v_invoice_status lost security_invoker -- rolling back';
  end if;
  select * into b from indexed_shape_before;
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

  -- 3c. No invoice carries an index yet, so no row reads one.
  select count(*) into v_n from public.v_invoice_status v
   where v.index_currency is not null or v.index_amount is not null or v.remaining_index is not null;
  if v_n > 0 then
    raise exception '% document(s) read an index no invoice was given -- rolling back', v_n;
  end if;

  -- 3d. The rule is there, a check, validated.
  if not exists (select 1 from pg_constraint k
                  where k.conrelid = 'public.invoices'::regclass and k.conname = 'invoices_index_check'
                    and k.contype = 'c' and k.convalidated) then
    raise exception 'invoices_index_check is not a validated check on public.invoices -- rolling back';
  end if;

  -- 3e. No transaction is a difference entry yet; the pair rule is a validated check.
  select count(*) into v_n from public.transactions t
   where t.index_difference_of_tx is not null or t.index_difference_of_invoice is not null;
  if v_n > 0 then
    raise exception '% transaction(s) name a pair no client has written -- rolling back', v_n;
  end if;
  if not exists (select 1 from pg_constraint k
                  where k.conrelid = 'public.transactions'::regclass and k.conname = 'transactions_index_difference_check'
                    and k.contype = 'c' and k.convalidated) then
    raise exception 'transactions_index_difference_check is not a validated check on public.transactions -- rolling back';
  end if;

  -- 3f. The three triggers, enabled, on their tables; the functions definer and callable by no client.
  select count(*) into v_n from pg_trigger t
   where not t.tgisinternal and t.tgenabled = 'O'
     and ((t.tgname = 'index_difference_follows_its_link' and t.tgrelid = 'public.invoice_transaction_links'::regclass)
       or (t.tgname in ('index_differences_go_with_their_payment', 'index_differences_go_when_not_a_payment')
           and t.tgrelid = 'public.transactions'::regclass));
  if v_n <> 3 then
    raise exception '% of the three difference triggers are in place -- rolling back', v_n;
  end if;
  if exists (select 1 from pg_proc f
              where f.oid in ('public.index_differences_release(uuid, uuid, uuid)'::regprocedure,
                              'public.index_difference_follows_its_link()'::regprocedure,
                              'public.index_differences_follow_their_payment()'::regprocedure)
                and (not f.prosecdef
                     or has_function_privilege('authenticated', f.oid, 'execute')
                     or has_function_privilege('anon', f.oid, 'execute'))) then
    raise exception 'a difference function is not definer, or a client may call it -- rolling back';
  end if;

  raise notice 'section 3: every old column of every document as before, three columns last, grants and invoker kept, the rule and the three difference triggers in place';
end $$;

commit;
