-- ============================================================================
-- The spread and the plan are written in one place (raspored i plan se pišu
-- na jednom mestu)
--
-- FlowBase's port of Mintflow's 20270123100000 at c098704, its fix wave
-- included, re-derived from FlowBase's own latest bodies. Design: Mintflow
-- docs/superpowers/specs/2026-12-11-instalment-invoices-design.md,
-- "Behaviour" 9 and 10; rulings: Mintflow
-- docs/superpowers/notes/2026-12-11-instalment-invoices-rulings.md.
--
-- WHAT THIS FILE CHANGES. Three columns, one index, functions and triggers:
-- no table, no view, no policy.
--
--   `public.invoices.spread_lifted_bills uuid[]`        new column
--   `public.invoices.spread_prior_pl boolean`           new column
--   `public.invoices.spread_later_muted_tx_ids uuid[]`  new column
--   index `invoices_spread_later_muted_tx_idx`        new, gin, beside A's invoices_spread_muted_tx_idx
--   `public.spread_split(numeric, int)`              new, internal, immutable
--   `public.spread_matrix(numeric[], numeric[], numeric)`  new, internal, immutable
--   `public.spread_bill_can_carry(uuid)`             new, internal
--   `public.spread_regenerate(uuid)`                 new, internal
--   `public.plan_regenerate(uuid)`                   new, internal
--   `public.spread_mute_direct(uuid, boolean)`       new, internal
--   `public.spread_restore_direct(uuid, boolean)`    new, internal
--   `public.set_invoice_spread(uuid, int, date)`     new, granted to authenticated
--   `public.set_invoice_plan(uuid, int, date, int)`  new, granted to authenticated
--   `public.invoices_spread_follow()`                new, trigger only, on invoices
--   `public.invoices_plan_follow()`                  new, trigger only, on invoices
--   `public.pl_splits_spread_follow()`               new, trigger only, on pl_splits
--   `public.transactions_muted_by_spread()`          new, trigger only, on transactions
--   `public.invoices_spread_writer_only()`           new, trigger only, on invoices
--   `public.invoice_links_lift_for_spread()`         new, trigger only, on invoice_transaction_links
--   trigger `audit_invoice_instalments`              audit_trigger() on invoice_instalments
--   `public.soft_delete_row(text, uuid, uuid)`       last 20261008120000; re-created
--   `public.delete_invoice_cascade(uuid, boolean)`   last 20261104100000; re-created
--
-- ── WHAT IS FLOWBASE'S OWN ───────────────────────────────────────────────
--
--   BOOKS. Mintflow keeps one book column, `amount_usd`. FlowBase keeps two,
--   `amount_rsd` and `amount_eur` (20261008150000). Wherever Mintflow cuts or
--   checks `amount_usd`, this file cuts and checks BOTH, each separately, so
--   each adds up to the cent: the children, their split lines, the
--   instalments, the "under a cent" and "last share turns round" refusals.
--   A bill missing either book is refused: SPREAD_NO_BOOK / PLAN_NO_BOOK
--   (Mintflow's SPREAD_NO_USD / PLAN_NO_USD).
--
--   PAYROLL. FlowBase has no `payroll_posting_id`. A row is payroll when a
--   posting lists it: `payroll_postings.created_invoice_ids`
--   (src/services/payroll/post.ts writes every invoice it creates there). The
--   payroll parent (the tax-and-contributions payable) is also a parent of
--   live children with no spread, which SPREAD_PAYROLL refuses on its own.
--
--   COLUMNS. FlowBase invoices have no revenue-allocation pair and no
--   `opex_amount`/`performance_amount`, and its split lines no
--   `rev_alloc_type`/`opex_type`; Mintflow's pair arithmetic has nothing to
--   cut here. A child
--   carries FlowBase's `project_id`, `revenue_stream` and `eur_rate` instead.
--
--   DELETE. FlowBase deletes an invoice two ways: `soft_delete_row` (the
--   ledger row's delete) and `delete_invoice_cascade` (the invoice dialog's
--   delete, with its notes and links). Mintflow has only the first. Both get
--   the same spread rules here.
--
--   THE FLAG is `flowbase.spread_writer` (Mintflow: `mintflow.spread_writer`).
--
--   MESSAGES the person sees are Serbian, each beginning with its code.
--
-- ── THE SHARES ───────────────────────────────────────────────────────────
--
-- `spread_split(total, n)`: share = round(total / n, 2), half away from zero
-- as numeric `round` is; shares 1..n-1 are that share and share n is what is
-- left. 1000.00/12 -> 83.33 x11, 83.37; 1404.71/12 -> 117.06 x11, 117.05;
-- -1000.00/12 -> -83.33 x11, -83.37. A spread's children and a plan's
-- instalments are cut this way in invoice currency and, separately, in RSD
-- and in EUR, so all three add up to the cent.
--
-- ── A SPREAD ─────────────────────────────────────────────────────────────
--
-- `set_invoice_spread(id, months, start)` turns a bill into a parent with
-- `pl_impact = false` and one child per month, each an ordinary P&L row:
--
--   ON   write spread_months and spread_start; the first time, keep the
--        bill's own pl_impact in spread_prior_pl; pl_impact := false;
--        spread_regenerate; spread_mute_direct (the first ON onto
--        spread_muted_tx_ids, a later set onto spread_later_muted_tx_ids).
--   OFF  (months null) hard-delete the children and their split lines;
--        v := spread_restore_direct; clear the three columns; pl_impact :=
--        spread_prior_pl when v (the muted payments really came back: the
--        bill is as it was), else true (the bill carries its own cost).
--        The children go BEFORE the parent's P&L returns: 20261212110000
--        refuses pl_impact = true on a row with live children. OFF on a bill
--        that has no spread changes nothing.
--
-- `spread_regenerate(parent)` deletes every child and its `pl_splits` lines
-- (the lines first) and inserts them again from the parent: same company,
-- partner, number, currency, both rates, indexation, classification,
-- department split type, project, revenue stream and note; `type 'expense'`,
-- `document_type 'invoice'`, `pl_impact true`, `status 'unpaid'`, `cf_type
-- 'recurring'`, `cf_frequency 'monthly'`; dated the parent's day clamped into
-- its month, due the same day; amount, amount_rsd and amount_eur its share.
-- The parent's split lines are copied onto each child scaled by the child's
-- share; on each child the last line takes what its lines leave of the
-- child, and on the last child each line takes what the other children leave
-- of it, so the lines add up both ways (`spread_matrix`), in each of the
-- three columns where every line has a figure. Their `cf_type` is null, so
-- the child's `recurring` applies through `COALESCE(s.cf_type, i.cf_type)` in
-- `v_pl_entries`.
--
-- It refuses what `set_invoice_spread` refuses (not a bill, a child, payroll,
-- a missing book, less than 0.01 a month) and a parent that carries P&L
-- itself: it deletes and writes rows as their owner, so it never trusts what
-- steers it.
--
-- The children follow the parent without being asked: a change of amount,
-- either book, currency, either rate, classification, partner, number, date,
-- project or note on a live spread parent (`invoices_spread_follow`), and any
-- write of its split lines (`pl_splits_spread_follow`), regenerates them. A
-- child's own lines never name a spread parent, so the follow does not
-- recurse.
--
-- ── A DIRECT PAYMENT STEPS ASIDE ─────────────────────────────────────────
--
-- An invoice whose P&L sits on a Direct transaction (the transaction linked
-- with `pl_impact = true`, the invoice off) would count twice once its
-- children carry the cost. Only a payment that IS the bill's cost is such a
-- transaction: `tx_subtype 'expense'`, `cf_type` not 'accrual', and the sign
-- of the bill's amount. A currency gain (posted by BulkImport,
-- BankStatementDialog and TransactionDialog as a direct revenue row with
-- P&L, accrual) or a refund linked to the bill is its own P&L and is never
-- muted. `spread_mute_direct` switches such a transaction's P&L off and
-- records it in `spread_muted_tx_ids`, so turning the spread off restores
-- exactly what was there. A transaction another spread has already muted is
-- recorded on this one too, so neither spread hands it back while the other
-- stands.
--
-- A muted payment that also pays another bill with no spread and no P&L of
-- its own would take that bill's cost with it. So that bill is switched ON,
-- to carry its own cost by its own date, and recorded in this parent's
-- `spread_lifted_bills` -- when the spread mutes the payment, and when the
-- bill is linked to an already muted payment later
-- (`invoice_links_lift_for_spread`). A bill that cannot carry a cost of its
-- own (a payroll row, a proforma, an advance, a note, a parent of other rows)
-- refuses the spread instead (`SPREAD_TX_SHARED`), and refuses the link to a
-- muted payment. A Direct payment that carries its P&L, is the bill's own
-- cost, and is linked later to a live spread bill is muted there and then,
-- by the same rules and with the same refusals (`invoice_links_lift_for_spread`
-- calls `spread_mute_direct`), so it is never counted beside the months.
-- A payment muted after the first ON -- by such a link, or by a later
-- set_invoice_spread -- goes on its own list, `spread_later_muted_tx_ids`.
-- At OFF a bill that comes back ON keeps it off, as a payment reconciled to
-- a bill is (a 400.00 first instalment of a 1000.00 bill leaves 1000.00, not
-- 400.00); a bill that comes back OFF gives it back with the first ones,
-- since its payments carry its cost. A delete gives back both lists.
--
-- `spread_restore_direct(parent, deleting)` clears the three lists FIRST (the
-- transactions guard reads the muted ones). A payment can come back when it is
-- still live and nothing else counts it: no other live invoice linked to it is
-- spread or carries P&L other than what this spread lent it, and no other live
-- spread lists it (on either list). Turned OFF, the spread hands the
-- first-ON payments back only all together, and the later ones only when the
-- bill comes back off (spread_prior_pl false): then every live, unspread bill
-- this spread switched on is switched back off -- still linked to the
-- payments or not, since a payment back on counts in full whatever it is
-- allocated to -- except one still paid by a later payment that stays off
-- (returns true). If any first-ON one cannot come back (deleted since, or
-- counted elsewhere), or the bill would come back off while a later one
-- cannot, nothing else changes and the parent carries its WHOLE cost
-- (returns false), the survivors staying off and the lifted bills keeping
-- theirs. DELETED, the parent carries nothing, so every payment on either
-- list that can come back does, even when others cannot, and the lifted
-- bills go back off as above except one still paid only by payments that
-- stay off. Never lost, never counted twice.
--
-- `transactions_muted_by_spread` keeps a muted payment off when it is saved
-- again from TransactionDialog: it coerces `pl_impact` back to false rather
-- than refusing, as `invoices_advance_shape` coerces a proforma's, so the
-- payment can still be edited.
--
-- ── A PLAN ───────────────────────────────────────────────────────────────
--
-- `set_invoice_plan(id, count, first_due, day)` writes the three plan columns
-- and `plan_regenerate` writes one `invoice_instalments` row per instalment:
-- seq 1 is due on first_due, seq k on `day` of the (k-1)th month after,
-- clamped to the month's end; amounts are the shares, in invoice currency and
-- in both books. Count null removes the plan and its rows in the same call.
-- `invoices_plan_follow` regenerates the rows when a planned bill's amount or
-- either book changes (refusing `PLAN_NO_BOOK` for a book gone, `PLAN_AMOUNT`
-- for 0 or less, under 0.01 an instalment, or a last instalment that turns
-- the amount round in any of the three), AND deletes them whenever the plan
-- columns are cleared: `invoices_plan_balance` (20261212090000) fires only
-- while `plan_count` is set, so rows left behind a cleared plan would never be
-- checked again.
--
-- ── THE SETTINGS ARE NOT A CLIENT'S TO WRITE ─────────────────────────────
--
-- `invoices_spread_writer_only` refuses any insert or update that sets or
-- changes `spread_months`, `spread_start`, `spread_muted_tx_ids`,
-- `spread_later_muted_tx_ids`, `spread_lifted_bills`, `spread_prior_pl` or a
-- plan column (`SPREAD_WRITER`), unless the transaction-local flag
-- `flowbase.spread_writer` is 'on'. Only the two calls and the internal
-- functions that keep the lists raise it, around their own writes, and put it
-- back. A save that sends them unchanged passes. A client therefore inserts
-- or updates the bill and then calls set_invoice_spread / set_invoice_plan.
--
-- ── WHO ──────────────────────────────────────────────────────────────────
--
-- Both callable functions are SECURITY DEFINER and ask, before any write:
-- `get_my_role()` in administrator, owner or administrative assistant (the
-- bar of `invoices_update`, `can_write_books()`), else
-- `insufficient_privilege`; the row there, else `no_data_found`;
-- `has_company_access(company_id)`, else `insufficient_privilege`; the row
-- live, else `no_data_found`. Each takes the parent `for update` first. Both
-- may hard-delete an assistant's derived rows -- the children and their
-- lines, the instalments -- which the delete policies refuse that role: they
-- are derived rows of a row she may update, and deleting them is how the row
-- she may update is rewritten.
--
-- The seven internal functions and the six trigger functions are executable
-- by no API role.
--
-- ── REFUSALS ─────────────────────────────────────────────────────────────
--
-- Each message begins with its code. SPREAD_NOT_A_BILL (not a supplier
-- invoice: revenue, a note, a proforma, an advance), SPREAD_IS_A_CHILD,
-- SPREAD_PAYROLL (a payroll row, or a parent of children with no spread),
-- SPREAD_RANGE (months outside 2..120, start not the 1st of a month),
-- SPREAD_NO_BOOK, SPREAD_ZERO, SPREAD_TOO_SMALL (under 0.01 a month, or a
-- last month that turns the cost round, in any of the three columns: 0.30
-- over 12 is 0.03 x 11 and -0.03), SPREAD_NO_COST (P&L off and no payment to
-- mute), SPREAD_TX_SHARED, SPREAD_PARENT_PL (regeneration of a parent that
-- carries P&L); PLAN_NOT_A_BILL, PLAN_IS_A_CHILD, PLAN_PAYROLL, PLAN_RANGE
-- (count outside 2..120, day outside 1..31, no first due date),
-- PLAN_NO_BOOK, PLAN_NOT_POSITIVE, PLAN_TOO_SMALL (under 0.01 an
-- instalment, or a last instalment that turns the amount round, in any of the
-- three), PLAN_AMOUNT (a planned bill's amount edited to what
-- PLAN_NOT_POSITIVE or PLAN_TOO_SMALL refuses); SPREAD_WRITER;
-- SPREAD_TYPE_LOCKED (the type or document type of a bill with a spread or a
-- plan); SPREAD_CHILD from `soft_delete_row` and `delete_invoice_cascade`.
-- A count is never followed by a word that would have to agree with it
-- ("broj rata: %s"), as the database does not decline Serbian.
--
-- ── DELETE ───────────────────────────────────────────────────────────────
--
-- `soft_delete_row` keeps its signature, checks and messages, gains pg_temp
-- on its path, and for invoices:
--   · a child of a spread is refused: "SPREAD_CHILD: Ovaj red je mesec k od n
--     fakture <broj>, ..." (k by date, then id, among the live children);
--   · a spread parent takes its live children with it (same deleted_by) and
--     hands back every muted payment that is live and counted nowhere else,
--     even when another was deleted since (spread_restore_direct(id, true)),
--     before it goes.
-- `delete_invoice_cascade` keeps its signature, checks, messages and order,
-- gains pg_temp on its path, refuses a spread child the same way (dry run
-- too), and for a spread parent soft-deletes its live children and hands its
-- payments back as above, after the links and notes go and before the
-- invoice does; its answer gains `spread_months_deleted`, the number of live
-- months that go (or would go) with it.
-- Payroll parents and children are deleted exactly as before.
--
-- ── NOT RE-RUNNABLE ──────────────────────────────────────────────────────
--
-- Section 0 refuses if any function or trigger this file makes is there
-- already, or if `soft_delete_row` / `delete_invoice_cascade` is not the body
-- FlowBase last wrote.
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
         and a.attname in ('spread_months', 'spread_start', 'plan_count', 'plan_first_due', 'plan_day', 'spread_muted_tx_ids',
                           'parent_invoice_id', 'document_type', 'deleted_at', 'deleted_by', 'amount_rsd', 'amount_eur',
                           'eur_rate', 'project_id')
         and not a.attisdropped) <> 14 then
    raise exception 'public.invoices lacks a column this file writes; 20261212090000 has not been applied -- rolling back';
  end if;
  if to_regclass('public.invoice_instalments') is null
     or to_regclass('public.pl_splits') is null
     or to_regclass('public.invoice_transaction_links') is null
     or to_regclass('public.v_pl_entries') is null
     or to_regclass('public.payroll_postings') is null then
    raise exception 'invoice_instalments, pl_splits, invoice_transaction_links, v_pl_entries or payroll_postings is missing -- rolling back';
  end if;
  if not exists (select 1 from pg_attribute a where a.attrelid = 'public.payroll_postings'::regclass
                  and a.attname = 'created_invoice_ids' and a.atttypid = 'uuid[]'::regtype and not a.attisdropped) then
    raise exception 'payroll_postings.created_invoice_ids uuid[] is missing, and it is how this file knows a payroll row -- rolling back';
  end if;
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.pl_splits'::regclass
         and a.attname in ('amount', 'amount_rsd', 'amount_eur', 'project_id', 'sort_order', 'created_by')
         and not a.attisdropped) <> 6 then
    raise exception 'pl_splits lacks amount, amount_rsd, amount_eur, project_id, sort_order or created_by -- rolling back';
  end if;
  if to_regprocedure('public.get_my_role()') is null
     or to_regprocedure('public.has_company_access(uuid)') is null
     or to_regprocedure('public.audit_trigger()') is null then
    raise exception 'get_my_role(), has_company_access(uuid) or audit_trigger() is missing, so a check below would not run -- rolling back';
  end if;
  if exists (select 1 from pg_attribute a where a.attrelid = 'public.invoices'::regclass
              and a.attname in ('spread_lifted_bills', 'spread_prior_pl', 'spread_later_muted_tx_ids') and not a.attisdropped) then
    raise exception 'public.invoices.spread_lifted_bills, spread_prior_pl or spread_later_muted_tx_ids already exists; this file is their only author -- READ IT FIRST -- rolling back';
  end if;
  if to_regclass('public.invoices_spread_later_muted_tx_idx') is not null then
    raise exception 'invoices_spread_later_muted_tx_idx already exists; this file is its only author -- READ IT FIRST -- rolling back';
  end if;

  -- The delete this file replaces is the one 20261008120000 wrote.
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'soft_delete_row';
  if n <> 1 or to_regprocedure('public.soft_delete_row(text, uuid, uuid)') is null then
    raise exception 'public.soft_delete_row is not exactly one function (text, uuid, uuid) (% found) -- READ IT FIRST -- rolling back', n;
  end if;
  select p.prosrc into s from pg_proc p where p.oid = 'public.soft_delete_row(text, uuid, uuid)'::regprocedure;
  if s not like '%soft_delete_row does not handle%'
     or s not like '%Only an administrator or an owner can delete a record.%'
     or s like '%spread_months%' then
    raise exception 'public.soft_delete_row is not the body 20261008120000 wrote; this file re-creates it from that body -- READ IT FIRST -- rolling back';
  end if;

  -- And the invoice dialog's delete is the one 20261104100000 wrote.
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'delete_invoice_cascade';
  if n <> 1 or to_regprocedure('public.delete_invoice_cascade(uuid, boolean)') is null then
    raise exception 'public.delete_invoice_cascade is not exactly one function (uuid, boolean) (% found) -- READ IT FIRST -- rolling back', n;
  end if;
  select p.prosrc into s from pg_proc p where p.oid = 'public.delete_invoice_cascade(uuid, boolean)'::regprocedure;
  if s not like '%Samo finansijski tim može da obriše fakturu.%'
     or s not like '%-- Notes first: the invoice is not deleted while live notes point to it.%'
     or s not like '%''sef_row'', to_jsonb(v_sef)%'
     or s like '%spread%' then
    raise exception 'public.delete_invoice_cascade is not the body 20261104100000 wrote; this file re-creates it from that body -- READ IT FIRST -- rolling back';
  end if;

  -- None of what this file makes may already be there.
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public'
     and p.proname in ('spread_split', 'spread_regenerate', 'plan_regenerate', 'spread_mute_direct', 'spread_restore_direct',
                       'set_invoice_spread', 'set_invoice_plan', 'invoices_spread_follow', 'invoices_plan_follow',
                       'pl_splits_spread_follow', 'transactions_muted_by_spread', 'spread_matrix',
                       'spread_bill_can_carry', 'invoices_spread_writer_only', 'invoice_links_lift_for_spread');
  if n <> 0 then
    raise exception '% of the fifteen functions this file makes already exist(s). This file is their only author -- READ IT FIRST. Nothing was written -- rolling back', n;
  end if;
  select count(*) into n from pg_trigger t
   where t.tgname in ('invoices_spread_follow', 'invoices_plan_follow', 'pl_splits_spread_follow', 'transactions_muted_by_spread',
                      'invoices_spread_writer_only', 'invoice_links_lift_for_spread', 'audit_invoice_instalments');
  if n <> 0 then
    raise exception '% of the seven triggers this file makes already exist(s) -- READ IT FIRST. Nothing was written -- rolling back', n;
  end if;
end $$;

-- ── 1a. The bills a spread switched on, the bill's own P&L, the later list ──

alter table public.invoices add column spread_lifted_bills uuid[];
alter table public.invoices add column spread_prior_pl boolean;
alter table public.invoices add column spread_later_muted_tx_ids uuid[];

comment on column public.invoices.spread_lifted_bills is
  'A spread parent: the other bills, paid by a payment this spread muted, that were switched on to carry their '
  'own cost; switched back off when the payment is restored. Written by spread_mute_direct and '
  'invoice_links_lift_for_spread only. 20261212100000.';

comment on column public.invoices.spread_prior_pl is
  'A spread parent: the bill''s own pl_impact before it was first spread. Turned off, the spread gives it back '
  'when its first-ON muted payments really came back, and true otherwise. Written by set_invoice_spread and '
  'spread_mute_direct only. 20261212100000.';

comment on column public.invoices.spread_later_muted_tx_ids is
  'A spread parent: the payments muted after the first ON (a link, or a later set_invoice_spread). At OFF they '
  'stay off when the bill comes back on, and come back with the first ones when it comes back off; a delete '
  'gives them back. Written by spread_mute_direct only. 20261212100000.';

-- A payment is looked up on both lists (`@> array[id]`) each time it is
-- written, linked or restored; the later list is indexed as the first one is
-- (invoices_spread_muted_tx_idx, 20261212090000).
create index invoices_spread_later_muted_tx_idx on public.invoices
  using gin (spread_later_muted_tx_ids) where spread_later_muted_tx_ids is not null;

-- ── 1. The shares ──────────────────────────────────────────────────────────

create function public.spread_split(p_total numeric, p_n int)
returns numeric[]
language plpgsql
immutable
security definer
set search_path = public, pg_temp
as $$
declare
  v_share numeric;
begin
  if p_n is null or p_n < 1 then
    raise exception 'spread_split: % is not a number of shares', p_n using errcode = 'invalid_parameter_value';
  end if;
  if p_total is null then
    return null;
  end if;
  v_share := round(p_total / p_n, 2);
  return array_fill(v_share, array[p_n - 1]) || (p_total - (p_n - 1) * v_share);
end $$;

comment on function public.spread_split(numeric, int) is
  'N shares of a total: round(total / n, 2) each, the last one what is left. Null total, null shares. '
  'Internal. 20261212100000.';

-- ── 2. The children ────────────────────────────────────────────────────────

-- The scaling of this file's header, as a matrix: x[i][j] is line j of child
-- i. Each child's lines add up to the child (the last line takes the
-- remainder), each line adds up across the children (the last child takes
-- the remainder), and the last line of the last child takes both. One line:
-- every child's line is the child.
create function public.spread_matrix(p_lines numeric[], p_shares numeric[], p_total numeric)
returns numeric[]
language plpgsql
immutable
security definer
set search_path = public, pg_temp
as $$
declare
  n     int := coalesce(cardinality(p_shares), 0);
  m     int := coalesce(cardinality(p_lines), 0);
  x     numeric[];
  v_col numeric[];
  v_row numeric;
  v     numeric;
  i     int;
  j     int;
begin
  if n = 0 or m = 0 then
    return '{}';
  end if;
  x := array_fill(0::numeric, array[n, m]);
  v_col := array_fill(0::numeric, array[m]);
  for i in 1..n loop
    v_row := 0;
    for j in 1..m loop
      if j < m then
        if i < n then
          v := coalesce(round(p_lines[j] * p_shares[i] / nullif(p_total, 0), 2), 0);
          v_col[j] := v_col[j] + v;
        else
          v := p_lines[j] - v_col[j];
        end if;
        v_row := v_row + v;
      else
        v := p_shares[i] - v_row;
      end if;
      x[i][j] := v;
    end loop;
  end loop;
  return x;
end $$;

comment on function public.spread_matrix(numeric[], numeric[], numeric) is
  'Lines of a total cut by the shares of spread_split, as an n x m matrix whose rows add up to the shares and '
  'whose columns add up to the lines; the last cell takes both remainders. Internal. 20261212100000.';

-- Whether an invoice can carry its own cost in the P&L when a payment it
-- shares with a spread is switched off: a live, top-level supplier invoice
-- with no spread, no payroll posting and no rows of its own.
create function public.spread_bill_can_carry(p_invoice uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.invoices b
     where b.id = p_invoice
       and b.deleted_at is null
       and b.type = 'expense' and b.document_type = 'invoice'
       and b.parent_invoice_id is null
       and b.spread_months is null
       and not exists (select 1 from public.payroll_postings pp where b.id = any (pp.created_invoice_ids))
       and not exists (select 1 from public.invoices c where c.parent_invoice_id = b.id and c.deleted_at is null))
$$;

comment on function public.spread_bill_can_carry(uuid) is
  'True for a live, top-level supplier invoice with no spread, no payroll posting (payroll_postings.created_invoice_ids) '
  'and no live rows of its own: one that can carry its own cost when a payment it shares with a spread is switched '
  'off. Internal. 20261212100000.';

create function public.spread_regenerate(p_parent uuid)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  p        public.invoices%rowtype;
  v_n      int;
  v_c      numeric[];      -- the children's amounts
  v_cr     numeric[];      -- the children's amount_rsd
  v_ce     numeric[];      -- the children's amount_eur
  v_lines  public.pl_splits[];
  v_la     numeric[];      -- the parent's line amounts, in order
  v_lar    numeric[];      -- and their amount_rsd
  v_lae    numeric[];      -- and their amount_eur
  v_m      int;
  v_x      numeric[];      -- the lines, n x m, invoice currency
  v_xr     numeric[];      -- the same in RSD, when every line has dinars
  v_xe     numeric[];      -- the same in EUR, when every line has euros
  v_rsd_ok boolean;
  v_eur_ok boolean;
  v_month  date;
  v_day    date;
  v_kid    uuid;
  i        int;
  j        int;
begin
  select * into p from public.invoices where id = p_parent;
  if not found or p.deleted_at is not null or p.spread_months is null then
    return 0;
  end if;

  -- What set_invoice_spread refuses, refused here too: this function deletes
  -- and writes rows as their owner, whoever asked.
  if p.type <> 'expense' or p.document_type <> 'invoice' then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_NOT_A_BILL: Trošak se raspoređuje samo za račun dobavljača; %s nije račun dobavljača. Ništa nije sačuvano.',
                       coalesce(p.invoice_number, 'ovaj dokument'));
  end if;
  if p.parent_invoice_id is not null then
    raise exception using errcode = 'check_violation',
      message = 'SPREAD_IS_A_CHILD: Ovaj red je jedan mesec raspoređenog troška ili red zarada druge fakture. Menja se ta faktura. Ništa nije sačuvano.';
  end if;
  if exists (select 1 from public.payroll_postings pp
              where p.id = any (pp.created_invoice_ids)
                 or exists (select 1 from public.invoices c
                             where c.parent_invoice_id = p.id and c.id = any (pp.created_invoice_ids))) then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_PAYROLL: Faktura %s je knjiženje zarada ili ima redove zarada, pa se njen trošak ne raspoređuje. Ništa nije sačuvano.',
                       coalesce(p.invoice_number, 'bez broja'));
  end if;
  if coalesce(p.pl_impact, false) then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_PARENT_PL: Faktura %s sama nosi svoj trošak u P&L-u, pa bi ga njeni meseci računali dvaput. Ništa nije sačuvano.',
                       coalesce(p.invoice_number, 'bez broja'));
  end if;
  if p.amount_rsd is null or p.amount_eur is null then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_NO_BOOK: Faktura %s nema iznos u dinarima ili u evrima, pa se mesečni delovi ne bi sabrali u knjigama. Prvo joj upišite kurs. Ništa nije sačuvano.',
                       coalesce(p.invoice_number, 'bez broja'));
  end if;
  if abs(p.amount) < 0.01 * p.spread_months or abs(p.amount_rsd) < 0.01 * p.spread_months
     or abs(p.amount_eur) < 0.01 * p.spread_months
     or (public.spread_split(p.amount, p.spread_months))[p.spread_months] * p.amount < 0
     or (public.spread_split(p.amount_rsd, p.spread_months))[p.spread_months] * p.amount_rsd < 0
     or (public.spread_split(p.amount_eur, p.spread_months))[p.spread_months] * p.amount_eur < 0 then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_TOO_SMALL: Faktura %s (%s, RSD %s, EUR %s) ne može da se podeli na mesečne delove (broj delova: %s): deo bi bio manji od 0,01 ili bi poslednji mesec okrenuo znak troška. Ništa nije sačuvano.',
                       coalesce(p.invoice_number, 'bez broja'), p.amount, p.amount_rsd, p.amount_eur, p.spread_months);
  end if;

  -- The children go, their lines first.
  delete from public.pl_splits s
   using public.invoices c
   where s.source = 'invoice' and s.source_id = c.id and c.parent_invoice_id = p_parent;
  delete from public.invoices where parent_invoice_id = p_parent;

  v_n  := p.spread_months;
  v_c  := public.spread_split(p.amount, v_n);
  v_cr := public.spread_split(p.amount_rsd, v_n);
  v_ce := public.spread_split(p.amount_eur, v_n);

  select coalesce(array_agg(s order by s.sort_order, s.id), '{}'),
         array_agg(s.amount order by s.sort_order, s.id),
         array_agg(s.amount_rsd order by s.sort_order, s.id),
         array_agg(s.amount_eur order by s.sort_order, s.id)
    into v_lines, v_la, v_lar, v_lae
    from public.pl_splits s where s.source = 'invoice' and s.source_id = p_parent;
  v_m := coalesce(array_length(v_lines, 1), 0);
  v_rsd_ok := array_position(v_lar, null) is null;
  v_eur_ok := array_position(v_lae, null) is null;
  if v_m > 0 then
    v_x := public.spread_matrix(v_la, v_c, p.amount);
    if v_rsd_ok then
      v_xr := public.spread_matrix(v_lar, v_cr, p.amount_rsd);
    end if;
    if v_eur_ok then
      v_xe := public.spread_matrix(v_lae, v_ce, p.amount_eur);
    end if;
  end if;

  for i in 1..v_n loop
    v_month := (p.spread_start + make_interval(months => i - 1))::date;
    v_day := v_month + (least(extract(day from p.invoice_date)::int,
                              extract(day from (v_month + interval '1 month - 1 day'))::int) - 1);

    insert into public.invoices (
      company_id, partner_id, invoice_number, invoice_date, due_date, type, document_type,
      currency, amount, exchange_rate, amount_rsd, eur_rate, amount_eur, is_indexed,
      pl_category, pl_subcategory, department, dept_subcategory, expense_description, revenue_stream,
      dept_split_type, project_id,
      cf_type, cf_frequency, pl_impact, status, note, parent_invoice_id)
    values (
      p.company_id, p.partner_id, p.invoice_number, v_day, v_day, 'expense', 'invoice',
      p.currency, v_c[i], p.exchange_rate, v_cr[i], p.eur_rate, v_ce[i], p.is_indexed,
      p.pl_category, p.pl_subcategory, p.department, p.dept_subcategory, p.expense_description, p.revenue_stream,
      p.dept_split_type, p.project_id,
      'recurring', 'monthly', true, 'unpaid', p.note, p_parent)
    returning id into v_kid;

    -- The lines, scaled by the matrix: in a book too when every line has that
    -- book; otherwise scaled where there is a figure and null where there is not.
    for j in 1..v_m loop
      insert into public.pl_splits (
        source, source_id, amount, amount_rsd, amount_eur, pl_category, pl_subcategory, department, dept_subcategory,
        expense_description, project_id, cf_type, note, sort_order, created_at, created_by)
      values (
        'invoice', v_kid, v_x[i][j],
        case when v_rsd_ok then v_xr[i][j]
             else round((v_lines[j]).amount_rsd * v_cr[i] / nullif(p.amount_rsd, 0), 2) end,
        case when v_eur_ok then v_xe[i][j]
             else round((v_lines[j]).amount_eur * v_ce[i] / nullif(p.amount_eur, 0), 2) end,
        (v_lines[j]).pl_category, (v_lines[j]).pl_subcategory, (v_lines[j]).department,
        (v_lines[j]).dept_subcategory, (v_lines[j]).expense_description, (v_lines[j]).project_id,
        null, (v_lines[j]).note, (v_lines[j]).sort_order, (v_lines[j]).created_at, (v_lines[j]).created_by);
    end loop;
  end loop;

  return v_n;
end $$;

comment on function public.spread_regenerate(uuid) is
  'Deletes a live spread parent''s children and their split lines, and inserts them again from the parent, cut '
  'in invoice currency, RSD and EUR. Refuses what set_invoice_spread refuses, and a parent that carries P&L '
  'itself. Returns the number of children; 0, and nothing done, for a deleted parent or one with no spread. '
  'Internal. 20261212100000.';

-- ── 3. The instalments ─────────────────────────────────────────────────────

create function public.plan_regenerate(p_parent uuid)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  p     public.invoices%rowtype;
  v_a   numeric[];
  v_ar  numeric[];
  v_ae  numeric[];
  v_mon date;
  k     int;
begin
  select * into p from public.invoices where id = p_parent;
  if not found then
    return 0;
  end if;

  -- No plan: no rows, deleted bill or not.
  if p.plan_count is null then
    delete from public.invoice_instalments where invoice_id = p_parent;
    return 0;
  end if;
  if p.deleted_at is not null then
    return 0;
  end if;

  if p.amount_rsd is null or p.amount_eur is null then
    raise exception using errcode = 'check_violation',
      message = format('PLAN_NO_BOOK: Faktura %s nema iznos u dinarima ili u evrima, pa se rate ne bi sabrale u knjigama. Prvo joj upišite kurs. Ništa nije sačuvano.',
                       coalesce(p.invoice_number, 'bez broja'));
  end if;
  if p.amount <= 0 or p.amount < 0.01 * p.plan_count
     or abs(p.amount_rsd) < 0.01 * p.plan_count or abs(p.amount_eur) < 0.01 * p.plan_count
     or (public.spread_split(p.amount, p.plan_count))[p.plan_count] < 0
     or (public.spread_split(p.amount_rsd, p.plan_count))[p.plan_count] * p.amount_rsd < 0
     or (public.spread_split(p.amount_eur, p.plan_count))[p.plan_count] * p.amount_eur < 0 then
    raise exception using errcode = 'check_violation',
      message = format('PLAN_AMOUNT: Faktura %s se plaća na rate (broj rata: %s), pa njen iznos ostaje veći od 0, najmanje 0,01 po rati, a poslednja rata ne okreće znak ni u jednoj valuti; %s (RSD %s, EUR %s) to nije. Prvo uklonite plan. Ništa nije sačuvano.',
                       coalesce(p.invoice_number, 'bez broja'), p.plan_count, p.amount,
                       coalesce(p.amount_rsd::text, 'nema'), coalesce(p.amount_eur::text, 'nema'));
  end if;

  delete from public.invoice_instalments where invoice_id = p_parent;
  v_a  := public.spread_split(p.amount, p.plan_count);
  v_ar := public.spread_split(p.amount_rsd, p.plan_count);
  v_ae := public.spread_split(p.amount_eur, p.plan_count);
  for k in 1..p.plan_count loop
    v_mon := (date_trunc('month', p.plan_first_due) + make_interval(months => k - 1))::date;
    insert into public.invoice_instalments (invoice_id, seq, due_date, amount, amount_rsd, amount_eur)
    values (p_parent, k,
            case when k = 1 then p.plan_first_due
                 else v_mon + (least(p.plan_day, extract(day from (v_mon + interval '1 month - 1 day'))::int) - 1) end,
            v_a[k], v_ar[k], v_ae[k]);
  end loop;
  return p.plan_count;
end $$;

comment on function public.plan_regenerate(uuid) is
  'Deletes an invoice''s instalments and, while it has a plan and is live, inserts them again from plan_count, '
  'plan_first_due, plan_day, amount, amount_rsd and amount_eur; refuses PLAN_NO_BOOK and PLAN_AMOUNT. Returns '
  'the number written. Internal. 20261212100000.';

-- ── 4. The Direct payment ──────────────────────────────────────────────────

create function public.spread_mute_direct(p_parent uuid, p_later boolean)
returns uuid[]
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_was    text := current_setting('flowbase.spread_writer', true);
  v_list   uuid[];
  v_later  uuid[];
  v_lifted uuid[];
  v_new    uuid[] := '{}';
  v_up     uuid[] := '{}';
  v_amt    numeric;
  r        record;
  o        record;
begin
  select coalesce(spread_muted_tx_ids, '{}'), coalesce(spread_later_muted_tx_ids, '{}'),
         coalesce(spread_lifted_bills, '{}'), amount
    into v_list, v_later, v_lifted, v_amt
    from public.invoices where id = p_parent;

  for r in
    select t.id, t.transaction_date, t.pl_impact
      from public.invoice_transaction_links l
      join public.transactions t on t.id = l.transaction_id
     where l.invoice_id = p_parent
       and t.deleted_at is null
       and not (t.id = any (v_list || v_later))
       -- The bill's own cost only: never a currency gain or a refund.
       and t.tx_subtype = 'expense' and coalesce(t.cf_type, '') <> 'accrual'
       and sign(t.amount) = sign(v_amt)
       and (t.pl_impact
            or exists (select 1 from public.invoices x
                        where x.id <> p_parent and x.deleted_at is null
                          and (x.spread_muted_tx_ids @> array[t.id] or x.spread_later_muted_tx_ids @> array[t.id])))
     order by t.transaction_date, t.id
     for update of t
  loop
    -- Every other bill this payment pays that books no cost of its own takes
    -- it from now on; one that cannot carry a cost refuses the spread.
    for o in
      select b.id, b.invoice_number, b.document_type
        from public.invoice_transaction_links l2
        join public.invoices b on b.id = l2.invoice_id
       where l2.transaction_id = r.id
         and b.id <> p_parent
         and b.deleted_at is null
         and b.spread_months is null
         and not coalesce(b.pl_impact, false)
       order by b.invoice_date, b.id
       for update of b
    loop
      if not public.spread_bill_can_carry(o.id) then
        raise exception using errcode = 'check_violation',
          message = format('SPREAD_TX_SHARED: Plaćanje od %s plaća i %s %s, koji ne može sam da nosi svoj trošak u P&L-u (red zarada, predračun, avansni račun, knjižno odobrenje ili zaduženje, ili faktura sa sopstvenim redovima), pa P&L plaćanja ne može da se isključi. Ništa nije sačuvano.',
                           to_char(r.transaction_date, 'DD.MM.YYYY'),
                           case o.document_type
                             when 'invoice' then 'račun'
                             when 'proforma' then 'predračun'
                             when 'advance_invoice' then 'avansni račun'
                             when 'credit_note' then 'knjižno odobrenje'
                             when 'debit_note' then 'knjižno zaduženje'
                             else o.document_type end,
                           coalesce(o.invoice_number, 'bez broja'));
      end if;
      update public.invoices set pl_impact = true where id = o.id;
      if not (o.id = any (v_lifted || v_up)) then
        v_up := v_up || o.id;
      end if;
    end loop;

    if r.pl_impact then
      update public.transactions set pl_impact = false where id = r.id;
    end if;
    v_new := v_new || r.id;
  end loop;

  if cardinality(v_new) > 0 or cardinality(v_up) > 0 then
    -- The first ON onto the first list; a link or a later set onto the later one.
    if coalesce(p_later, false) then
      v_later := v_later || v_new;
    else
      v_list := v_list || v_new;
    end if;
    v_lifted := v_lifted || v_up;
    perform set_config('flowbase.spread_writer', 'on', true);
    update public.invoices
       set spread_muted_tx_ids = case when cardinality(v_list) = 0 then null else v_list end,
           spread_later_muted_tx_ids = case when cardinality(v_later) = 0 then null else v_later end,
           spread_lifted_bills = case when cardinality(v_lifted) = 0 then null else v_lifted end
     where id = p_parent;
    perform set_config('flowbase.spread_writer', coalesce(v_was, ''), true);
  end if;
  return v_list || v_later;
end $$;

comment on function public.spread_mute_direct(uuid, boolean) is
  'Switches off the P&L of every live payment linked to a spread parent that is the bill''s own cost '
  '(tx_subtype expense, cf_type not accrual, the sign of the bill) and carries it (or that another '
  'spread has muted), and records it in spread_muted_tx_ids (p_later false: the first ON) or '
  'spread_later_muted_tx_ids (p_later true: a link, or a later set). Every other unspread bill such a payment pays '
  'with its P&L off is switched on and recorded in spread_lifted_bills; one that cannot carry its own cost '
  'refuses SPREAD_TX_SHARED. Returns both muted lists, first then later. Internal. 20261212100000.';

create function public.spread_restore_direct(p_parent uuid, p_deleting boolean)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_was    text := current_setting('flowbase.spread_writer', true);
  v_list   uuid[];
  v_later  uuid[];
  v_all    uuid[];
  v_lifted uuid[];
  v_prior  boolean;
  v_free   uuid[];
  v_back   boolean;
begin
  select coalesce(spread_muted_tx_ids, '{}'), coalesce(spread_later_muted_tx_ids, '{}'),
         coalesce(spread_lifted_bills, '{}'), coalesce(spread_prior_pl, false)
    into v_list, v_later, v_lifted, v_prior
    from public.invoices where id = p_parent;
  v_all := v_list || v_later;

  -- First: the transactions guard reads the lists.
  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices set spread_muted_tx_ids = null, spread_later_muted_tx_ids = null, spread_lifted_bills = null
   where id = p_parent
     and (spread_muted_tx_ids is not null or spread_later_muted_tx_ids is not null or spread_lifted_bills is not null);
  perform set_config('flowbase.spread_writer', coalesce(v_was, ''), true);

  -- The payments that can come back: live, and counted by nothing else -- no
  -- other live invoice linked to it is spread or carries P&L not lent to it by
  -- this spread, and no other live spread lists it, on either list.
  v_free := array(
    select x.id
      from unnest(v_all) with ordinality as x(id, o)
     where exists (select 1 from public.transactions t where t.id = x.id and t.deleted_at is null)
       and not exists (select 1
                         from public.invoice_transaction_links l
                         join public.invoices o on o.id = l.invoice_id
                        where l.transaction_id = x.id and o.id <> p_parent and o.deleted_at is null
                          and (o.spread_months is not null or (o.pl_impact and not (o.id = any (v_lifted)))))
       and not exists (select 1 from public.invoices o
                        where (o.spread_muted_tx_ids @> array[x.id] or o.spread_later_muted_tx_ids @> array[x.id])
                          and o.id <> p_parent and o.deleted_at is null)
     order by x.o);

  -- Turned off, the first-ON payments all or none: one that cannot come back
  -- and the parent carries the whole cost, the rest staying off. A bill that
  -- would come back off (prior false) also needs every later payment back,
  -- or a later payment held elsewhere would take its share with it: then the
  -- bill comes back on and every payment stays off.
  v_back := cardinality(v_list) > 0
            and not exists (select 1 from unnest(v_list) as x(id) where not (x.id = any (v_free)))
            and (v_prior or not exists (select 1 from unnest(v_later) as x(id) where not (x.id = any (v_free))));
  if coalesce(p_deleting, false) then
    -- Deleted, the parent carries nothing: every payment on either list that can come back does.
    if cardinality(v_free) = 0 then
      return false;
    end if;
  elsif not v_back then
    return false;
  elsif v_prior then
    -- The bill comes back on and carries its cost: a later payment stays off,
    -- as a payment reconciled to a bill is.
    v_free := array(select x.id from unnest(v_free) with ordinality as x(id, o) where x.id = any (v_list) order by x.o);
  end if;
  -- (The bill comes back off: its later payments carry their share again, with the first ones.)

  update public.transactions set pl_impact = true where id = any (v_free);
  -- A payment back on counts in full, whatever it is allocated to, so the
  -- bills this spread switched on give their cost back, linked to it or not,
  -- except a bill still paid only by payments that stay off.
  update public.invoices o set pl_impact = false
   where o.id = any (v_lifted) and o.deleted_at is null and o.spread_months is null
     and (exists (select 1 from public.invoice_transaction_links l
                   where l.invoice_id = o.id and l.transaction_id = any (v_free))
          or not exists (select 1 from public.invoice_transaction_links l
                          where l.invoice_id = o.id and l.transaction_id = any (v_all)));
  return v_back;
end $$;

comment on function public.spread_restore_direct(uuid, boolean) is
  'Clears a spread parent''s three lists. A listed payment can come back when it is live and nothing else '
  'counts it (no other live invoice linked to it is spread or carries P&L not lent by this spread, no other live '
  'spread lists it on either list). p_deleting false (the spread turned off): only when every first-ON one can, '
  'switches them back on -- and the later ones too when spread_prior_pl is false, since the bill comes back off -- '
  'switches the lifted bills back off except one paid only by payments that stay off, and returns true; '
  'otherwise changes nothing else and returns false, the parent then carrying its own cost. p_deleting true '
  '(the parent deleted): switches back on every one on either list that can, the lifted bills likewise. '
  'Internal. 20261212100000.';

-- ── 5. The two calls ───────────────────────────────────────────────────────

create function public.set_invoice_spread(p_invoice uuid, p_months int, p_start date)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_was   text := current_setting('flowbase.spread_writer', true);
  v_role  text;
  r       public.invoices%rowtype;
  v_n     int;
  v_muted uuid[];
  v_back  boolean;
begin
  v_role := public.get_my_role();
  if v_role is null or v_role not in ('administrator', 'owner', 'administrative_assistant') then
    raise exception 'Samo finansijski tim (administrator, vlasnik ili administrativni asistent) može da menja fakturu. Ništa nije promenjeno.'
      using errcode = 'insufficient_privilege';
  end if;

  select * into r from public.invoices where id = p_invoice for update;
  if not found then
    raise exception 'Faktura % ne postoji ili je obrisana. Ništa nije promenjeno.', p_invoice using errcode = 'no_data_found';
  end if;
  if not public.has_company_access(r.company_id) then
    raise exception 'Nemate pristup toj firmi.' using errcode = 'insufficient_privilege';
  end if;
  if r.deleted_at is not null then
    raise exception 'Faktura % ne postoji ili je obrisana. Ništa nije promenjeno.', p_invoice using errcode = 'no_data_found';
  end if;

  if r.type <> 'expense' or r.document_type <> 'invoice' then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_NOT_A_BILL: Trošak se raspoređuje samo za račun dobavljača; %s nije račun dobavljača. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'ovaj dokument'));
  end if;
  if r.parent_invoice_id is not null then
    raise exception using errcode = 'check_violation',
      message = 'SPREAD_IS_A_CHILD: Ovaj red je jedan mesec raspoređenog troška ili red zarada druge fakture. Menja se ta faktura. Ništa nije sačuvano.';
  end if;
  if exists (select 1 from public.payroll_postings pp where r.id = any (pp.created_invoice_ids))
     or (r.spread_months is null
         and exists (select 1 from public.invoices c where c.parent_invoice_id = r.id and c.deleted_at is null)) then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_PAYROLL: Faktura %s je knjiženje zarada ili već nosi svoj trošak kroz sopstvene redove, pa se njen trošak ne raspoređuje. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'bez broja'));
  end if;

  -- ── Off ──
  if p_months is null then
    if r.spread_months is null then
      return jsonb_build_object('children', 0, 'muted', '[]'::jsonb, 'restored', false);
    end if;
    delete from public.pl_splits s
     using public.invoices c
     where s.source = 'invoice' and s.source_id = c.id and c.parent_invoice_id = r.id;
    delete from public.invoices where parent_invoice_id = r.id;
    v_back := public.spread_restore_direct(r.id, false);
    perform set_config('flowbase.spread_writer', 'on', true);
    update public.invoices
       set spread_months = null, spread_start = null, spread_prior_pl = null,
           pl_impact = case when v_back then coalesce(spread_prior_pl, false) else true end
     where id = r.id;
    perform set_config('flowbase.spread_writer', coalesce(v_was, ''), true);
    return jsonb_build_object('children', 0, 'muted', '[]'::jsonb, 'restored', v_back);
  end if;

  -- ── On ──
  if p_months < 2 or p_months > 120 or p_start is null or p_start <> date_trunc('month', p_start)::date then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_RANGE: Trošak se raspoređuje na 2 do 120 meseci, od prvog dana u mesecu; %s mes. od %s to nije. Ništa nije sačuvano.',
                       p_months, coalesce(to_char(p_start, 'DD.MM.YYYY'), 'bez datuma'));
  end if;
  if r.amount_rsd is null or r.amount_eur is null then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_NO_BOOK: Faktura %s nema iznos u dinarima ili u evrima, pa se mesečni delovi ne bi sabrali u knjigama. Prvo joj upišite kurs. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'bez broja'));
  end if;
  if r.amount = 0 then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_ZERO: Faktura %s glasi na 0, pa nema troška za raspoređivanje. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'bez broja'));
  end if;
  if abs(r.amount) < 0.01 * p_months or abs(r.amount_rsd) < 0.01 * p_months or abs(r.amount_eur) < 0.01 * p_months
     or (public.spread_split(r.amount, p_months))[p_months] * r.amount < 0
     or (public.spread_split(r.amount_rsd, p_months))[p_months] * r.amount_rsd < 0
     or (public.spread_split(r.amount_eur, p_months))[p_months] * r.amount_eur < 0 then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_TOO_SMALL: Faktura %s (%s, RSD %s, EUR %s) ne može da se podeli na mesečne delove (broj delova: %s): deo bi bio manji od 0,01 ili bi poslednji mesec okrenuo znak troška. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'bez broja'), r.amount, r.amount_rsd, r.amount_eur, p_months);
  end if;

  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices
     set spread_months = p_months, spread_start = p_start, pl_impact = false,
         spread_prior_pl = case when r.spread_months is null then coalesce(r.pl_impact, false) else spread_prior_pl end
   where id = r.id;
  perform set_config('flowbase.spread_writer', coalesce(v_was, ''), true);
  v_n := public.spread_regenerate(r.id);
  -- The first ON mutes onto the first list; a later set onto the later one.
  v_muted := coalesce(public.spread_mute_direct(r.id, r.spread_months is not null), '{}');

  -- A bill that booked no cost and stood on no payment has nothing to spread.
  if r.spread_months is null and not coalesce(r.pl_impact, false) and cardinality(v_muted) = 0 then
    raise exception using errcode = 'check_violation',
      message = 'SPREAD_NO_COST: Ova faktura ne nosi sopstveni trošak (P&L je isključen), pa nema šta da se rasporedi. Ništa nije sačuvano.';
  end if;
  return jsonb_build_object('children', v_n, 'muted', to_jsonb(v_muted), 'restored', false);
end $$;

comment on function public.set_invoice_spread(uuid, int, date) is
  'Spreads a supplier invoice''s cost over p_months monthly children from p_start (the first of a month), '
  'switching off the P&L of a Direct payment it sits on; p_months null turns the spread off and restores it. '
  'Returns {children, muted, restored}. Administrator, owner or administrative assistant with access to the '
  'company. 20261212100000.';

create function public.set_invoice_plan(p_invoice uuid, p_count int, p_first_due date, p_day int)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_was  text := current_setting('flowbase.spread_writer', true);
  v_role text;
  r      public.invoices%rowtype;
  v_n    int;
begin
  v_role := public.get_my_role();
  if v_role is null or v_role not in ('administrator', 'owner', 'administrative_assistant') then
    raise exception 'Samo finansijski tim (administrator, vlasnik ili administrativni asistent) može da menja fakturu. Ništa nije promenjeno.'
      using errcode = 'insufficient_privilege';
  end if;

  select * into r from public.invoices where id = p_invoice for update;
  if not found then
    raise exception 'Faktura % ne postoji ili je obrisana. Ništa nije promenjeno.', p_invoice using errcode = 'no_data_found';
  end if;
  if not public.has_company_access(r.company_id) then
    raise exception 'Nemate pristup toj firmi.' using errcode = 'insufficient_privilege';
  end if;
  if r.deleted_at is not null then
    raise exception 'Faktura % ne postoji ili je obrisana. Ništa nije promenjeno.', p_invoice using errcode = 'no_data_found';
  end if;

  if r.type <> 'expense' or r.document_type <> 'invoice' then
    raise exception using errcode = 'check_violation',
      message = format('PLAN_NOT_A_BILL: Na rate se plaća samo račun dobavljača; %s nije račun dobavljača. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'ovaj dokument'));
  end if;
  if r.parent_invoice_id is not null then
    raise exception using errcode = 'check_violation',
      message = 'PLAN_IS_A_CHILD: Ovaj red je jedan mesec raspoređenog troška ili red zarada druge fakture. Menja se ta faktura. Ništa nije sačuvano.';
  end if;
  if exists (select 1 from public.payroll_postings pp where r.id = any (pp.created_invoice_ids))
     or (r.spread_months is null
         and exists (select 1 from public.invoices c where c.parent_invoice_id = r.id and c.deleted_at is null)) then
    raise exception using errcode = 'check_violation',
      message = format('PLAN_PAYROLL: Faktura %s je knjiženje zarada ili svoj trošak nosi kroz sopstvene redove, pa se ovde ne plaća na rate. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'bez broja'));
  end if;

  -- ── Off: the rows and the columns go together ──
  if p_count is null then
    delete from public.invoice_instalments where invoice_id = r.id;
    perform set_config('flowbase.spread_writer', 'on', true);
    update public.invoices
       set plan_count = null, plan_first_due = null, plan_day = null
     where id = r.id and (plan_count is not null or plan_first_due is not null or plan_day is not null);
    perform set_config('flowbase.spread_writer', coalesce(v_was, ''), true);
    return jsonb_build_object('instalments', 0);
  end if;

  -- ── On ──
  if p_count < 2 or p_count > 120 or p_day is null or p_day < 1 or p_day > 31 or p_first_due is null then
    raise exception using errcode = 'check_violation',
      message = format('PLAN_RANGE: Plan ima 2 do 120 rata, od datuma dospeća prve, na dan 1 do 31; broj rata %s, prva %s, dan %s to nije. Ništa nije sačuvano.',
                       p_count, coalesce(to_char(p_first_due, 'DD.MM.YYYY'), 'bez datuma'), coalesce(p_day::text, 'bez dana'));
  end if;
  if r.amount_rsd is null or r.amount_eur is null then
    raise exception using errcode = 'check_violation',
      message = format('PLAN_NO_BOOK: Faktura %s nema iznos u dinarima ili u evrima, pa se rate ne bi sabrale u knjigama. Prvo joj upišite kurs. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'bez broja'));
  end if;
  if r.amount <= 0 then
    raise exception using errcode = 'check_violation',
      message = format('PLAN_NOT_POSITIVE: Faktura %s glasi na %s; na rate se plaća samo iznos veći od 0. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'bez broja'), r.amount);
  end if;
  if r.amount < 0.01 * p_count or abs(r.amount_rsd) < 0.01 * p_count or abs(r.amount_eur) < 0.01 * p_count
     or (public.spread_split(r.amount, p_count))[p_count] < 0
     or (public.spread_split(r.amount_rsd, p_count))[p_count] * r.amount_rsd < 0
     or (public.spread_split(r.amount_eur, p_count))[p_count] * r.amount_eur < 0 then
    raise exception using errcode = 'check_violation',
      message = format('PLAN_TOO_SMALL: Faktura %s (%s, RSD %s, EUR %s) ne može da se podeli na rate (broj rata: %s): rata bi bila manja od 0,01 ili bi poslednja okrenula znak iznosa. Ništa nije sačuvano.',
                       coalesce(r.invoice_number, 'bez broja'), r.amount, r.amount_rsd, r.amount_eur, p_count);
  end if;

  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices
     set plan_count = p_count, plan_first_due = p_first_due, plan_day = p_day
   where id = r.id;
  perform set_config('flowbase.spread_writer', coalesce(v_was, ''), true);
  v_n := public.plan_regenerate(r.id);
  return jsonb_build_object('instalments', v_n);
end $$;

comment on function public.set_invoice_plan(uuid, int, date, int) is
  'Gives a supplier invoice a plan of p_count monthly instalments, the first due p_first_due and each later '
  'one on p_day (clamped to the month), and writes them in invoice currency, RSD and EUR; p_count null removes '
  'the plan and its rows. Returns {instalments}. Administrator, owner or administrative assistant with access '
  'to the company. 20261212100000.';

-- ── 6. What follows the parent ─────────────────────────────────────────────

create function public.invoices_spread_follow()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.spread_regenerate(new.id);
  return null;
end $$;

create trigger invoices_spread_follow
  after update on public.invoices
  for each row
  when (new.spread_months is not null and new.deleted_at is null and (
        (new.amount, new.amount_rsd, new.amount_eur, new.currency, new.exchange_rate, new.eur_rate, new.is_indexed,
         new.company_id, new.partner_id, new.invoice_number, new.invoice_date, new.note, new.pl_category,
         new.pl_subcategory, new.department, new.dept_subcategory, new.expense_description, new.revenue_stream,
         new.dept_split_type, new.project_id)
        is distinct from
        (old.amount, old.amount_rsd, old.amount_eur, old.currency, old.exchange_rate, old.eur_rate, old.is_indexed,
         old.company_id, old.partner_id, old.invoice_number, old.invoice_date, old.note, old.pl_category,
         old.pl_subcategory, old.department, old.dept_subcategory, old.expense_description, old.revenue_stream,
         old.dept_split_type, old.project_id)))
  execute function public.invoices_spread_follow();

-- The amount or a book of a planned bill moved: the instalments are cut
-- again. The plan cleared by any write: its rows go with it (the sum check of
-- 20261212090000 would never look at them again).
create function public.invoices_plan_follow()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform public.plan_regenerate(new.id);
  return null;
end $$;

create trigger invoices_plan_follow
  after update on public.invoices
  for each row
  when ((new.plan_count is not null and (new.amount, new.amount_rsd, new.amount_eur) is distinct from (old.amount, old.amount_rsd, old.amount_eur))
        or (old.plan_count is not null and new.plan_count is null))
  execute function public.invoices_plan_follow();

create function public.pl_splits_spread_follow()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  foreach v_id in array array_remove(array[
      case when tg_op <> 'INSERT' and old.source = 'invoice' then old.source_id end,
      case when tg_op <> 'DELETE' and new.source = 'invoice'
                and (tg_op = 'INSERT' or new.source_id is distinct from old.source_id or old.source <> 'invoice')
           then new.source_id end], null)
  loop
    if exists (select 1 from public.invoices i
                where i.id = v_id and i.deleted_at is null and i.spread_months is not null) then
      perform public.spread_regenerate(v_id);
    end if;
  end loop;
  return null;
end $$;

create trigger pl_splits_spread_follow
  after insert or update or delete on public.pl_splits
  for each row execute function public.pl_splits_spread_follow();

create function public.transactions_muted_by_spread()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.pl_impact and exists (select 1 from public.invoices i
                                where i.deleted_at is null
                                  and (i.spread_muted_tx_ids @> array[new.id] or i.spread_later_muted_tx_ids @> array[new.id])) then
    new.pl_impact := false;
  end if;
  return new;
end $$;

create trigger transactions_muted_by_spread
  before insert or update of pl_impact on public.transactions
  for each row execute function public.transactions_muted_by_spread();

-- ── 6b. The settings are written by the two calls only ─────────────────────
--
-- A definer regeneration deletes and writes rows as their owner, so what
-- steers it -- the spread, the plan, the lists, the bill's own P&L before
-- the spread -- is not a client's to write: a plain insert or update that
-- sets or changes any of them is refused. The two calls, and the internal
-- functions that keep the lists, raise the transaction-local flag
-- `flowbase.spread_writer` around their own writes and put it back after. A
-- save that sends the settings unchanged passes.
--
-- A bill with a spread or a plan also keeps its type and document type
-- (SPREAD_TYPE_LOCKED): its months and instalments are a supplier bill's,
-- and both calls refuse to turn off what a bill that is no longer a supplier
-- bill carries (SPREAD_NOT_A_BILL), so a changed type would strand them. The
-- flag does not open this -- no function of this file changes a type -- and
-- turned off, the type changes again.
create function public.invoices_spread_writer_only()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' and (old.spread_months is not null or old.plan_count is not null)
     and (new.type, new.document_type) is distinct from (old.type, old.document_type) then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_TYPE_LOCKED: Faktura %s ima raspoređen trošak ili plaćanje na rate, pa joj se ne menja ni smer ni vrsta dokumenta. Prvo isključite „Rasporedi trošak“ i „Plaćanje na rate“. Ništa nije sačuvano.',
                       coalesce(old.invoice_number, old.id::text));
  end if;
  if coalesce(current_setting('flowbase.spread_writer', true), '') = 'on' then
    return new;
  end if;
  if (tg_op = 'INSERT'
      and num_nonnulls(new.spread_months, new.spread_start, new.spread_muted_tx_ids, new.spread_later_muted_tx_ids, new.spread_lifted_bills, new.spread_prior_pl,
                       new.plan_count, new.plan_first_due, new.plan_day) > 0)
     or (tg_op = 'UPDATE'
         and (new.spread_months, new.spread_start, new.spread_muted_tx_ids, new.spread_later_muted_tx_ids, new.spread_lifted_bills, new.spread_prior_pl,
              new.plan_count, new.plan_first_due, new.plan_day)
             is distinct from
             (old.spread_months, old.spread_start, old.spread_muted_tx_ids, old.spread_later_muted_tx_ids, old.spread_lifted_bills, old.spread_prior_pl,
              old.plan_count, old.plan_first_due, old.plan_day)) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'SPREAD_WRITER: Raspoređeni trošak i plaćanje na rate fakture menjaju se samo preko „Rasporedi trošak“ i „Plaćanje na rate“ (set_invoice_spread, set_invoice_plan). Ništa nije sačuvano.';
  end if;
  return new;
end $$;

create trigger invoices_spread_writer_only
  before insert or update on public.invoices
  for each row execute function public.invoices_spread_writer_only();

-- ── 6c. A bill linked later to a muted payment takes its own cost ─────────
--
-- The link is the moment a muted payment starts paying another bill. If that
-- bill can carry its own cost and books none, it is switched on and recorded
-- on the spread that muted the payment, which gives it back to the payment
-- when the payment is restored. A document that books none and cannot carry
-- it (a payroll row, a proforma, an advance, a note, an invoice with rows of
-- its own) is refused, as the spread itself refuses it (SPREAD_TX_SHARED):
-- its share of the payment would be counted nowhere. A document that carries
-- its own P&L links as before.
--
-- The link is also the moment a Direct payment that carries its P&L and is
-- the bill's own cost (expense, not accrual, the bill's sign) starts paying a
-- live spread bill: it is muted there and then by `spread_mute_direct`,
-- which lifts the other bills it pays and refuses (SPREAD_TX_SHARED) when one
-- of them cannot carry its own cost -- so it is not counted beside the months
-- until the next set_invoice_spread.
create function public.invoice_links_lift_for_spread()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_was text := current_setting('flowbase.spread_writer', true);
  v_par uuid;
  v_num text;
  b     record;
begin
  select i.deleted_at, i.spread_months, coalesce(i.pl_impact, false) as pl, i.amount into b
    from public.invoices i where i.id = new.invoice_id;

  -- Linked to a live spread: a payment that is the bill's own cost and
  -- carries its P&L is muted here, onto the later list; a currency gain or a
  -- refund never.
  if b.deleted_at is null and b.spread_months is not null then
    if exists (select 1 from public.transactions t
                where t.id = new.transaction_id and t.deleted_at is null and t.pl_impact
                  and t.tx_subtype = 'expense' and coalesce(t.cf_type, '') <> 'accrual'
                  and sign(t.amount) = sign(b.amount)) then
      perform public.spread_mute_direct(new.invoice_id, true);
    end if;
    return null;
  end if;

  select o.id, coalesce(o.invoice_number, 'bez broja') into v_par, v_num
    from public.invoices o
   where o.deleted_at is null
     and (o.spread_muted_tx_ids @> array[new.transaction_id] or o.spread_later_muted_tx_ids @> array[new.transaction_id])
     and o.id <> new.invoice_id
   order by o.id
   limit 1
     for update;
  if v_par is null
     or not exists (select 1 from public.transactions t where t.id = new.transaction_id and t.deleted_at is null) then
    return null;
  end if;
  if b.deleted_at is not null or b.spread_months is not null or b.pl then
    return null;
  end if;
  if not public.spread_bill_can_carry(new.invoice_id) then
    raise exception using errcode = 'check_violation',
      message = format('SPREAD_TX_SHARED: P&L ovog plaćanja je isključen zbog raspoređenog troška fakture %s. Isključite to raspoređivanje pre nego što povežete ovaj dokument.', v_num);
  end if;

  update public.invoices set pl_impact = true where id = new.invoice_id;
  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices
     set spread_lifted_bills = coalesce(spread_lifted_bills, '{}') || new.invoice_id
   where id = v_par and not (new.invoice_id = any (coalesce(spread_lifted_bills, '{}')));
  perform set_config('flowbase.spread_writer', coalesce(v_was, ''), true);
  return null;
end $$;

create trigger invoice_links_lift_for_spread
  after insert on public.invoice_transaction_links
  for each row execute function public.invoice_links_lift_for_spread();

-- ── 6d. The instalments are audited, as their invoice is ───────────────────
create trigger audit_invoice_instalments
  after insert or update or delete on public.invoice_instalments
  for each row execute function public.audit_trigger();

-- ── 7. The ledger row's delete ─────────────────────────────────────────────
--
-- 20261008120000's body: the same checks and messages, pg_temp on the path,
-- and the spread rules for invoices between the checks and the write.

create or replace function public.soft_delete_row(
  p_table      text,
  p_id         uuid,
  p_deleted_by uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid;
  v_role    text;
  v_rows    int;
  v_row     record;
  v_par     record;
  v_k       int;
  v_n       int;
begin
  if p_table not in ('transactions', 'invoices', 'passthrough') then
    raise exception 'soft_delete_row does not handle %', p_table
      using errcode = 'invalid_parameter_value';
  end if;

  -- The caller's rights, not the owner's. `security definer` has already
  -- thrown the policies away, so everything they enforced is enforced here.
  v_role := public.get_my_role();
  if v_role is null or v_role not in ('administrator', 'owner') then
    raise exception 'Only an administrator or an owner can delete a record.'
      using errcode = 'insufficient_privilege';
  end if;

  execute format('select company_id from public.%I where id = $1', p_table)
    into v_company using p_id;

  if v_company is null then
    raise exception 'No % with id % — nothing was deleted.', p_table, p_id
      using errcode = 'no_data_found';
  end if;

  if not public.has_company_access(v_company) then
    raise exception 'You do not have access to that company.'
      using errcode = 'insufficient_privilege';
  end if;

  if p_table = 'invoices' then
    select i.id, i.parent_invoice_id, i.spread_months, i.deleted_at into v_row
      from public.invoices i where i.id = p_id for update;

    -- A month of a spread goes only with its invoice.
    if v_row.parent_invoice_id is not null and v_row.deleted_at is null then
      select p.invoice_number, p.spread_months into v_par from public.invoices p where p.id = v_row.parent_invoice_id;
      if v_par.spread_months is not null then
        select q.k, q.n into v_k, v_n from (
          select c.id, row_number() over (order by c.invoice_date, c.id) as k, count(*) over () as n
            from public.invoices c
           where c.parent_invoice_id = v_row.parent_invoice_id and c.deleted_at is null) q
         where q.id = p_id;
        raise exception using errcode = 'check_violation',
          message = format('SPREAD_CHILD: Ovaj red je mesec %s od %s fakture %s, čiji je trošak raspoređen. Obrišite ili izmenite samu fakturu.',
                           v_k, v_n, coalesce(v_par.invoice_number, 'bez broja'));
      end if;
    end if;

    -- A spread takes its months with it, and hands its Direct payments back.
    if v_row.spread_months is not null and v_row.deleted_at is null then
      update public.invoices set deleted_at = now(), deleted_by = p_deleted_by
       where parent_invoice_id = p_id and deleted_at is null;
      perform public.spread_restore_direct(p_id, true);
    end if;
  end if;

  -- No RETURNING. The row is invisible the instant deleted_at is set, so
  -- asking for it back would fail for a reason that has nothing to do with
  -- whether the write landed.
  execute format(
    'update public.%I set deleted_at = now(), deleted_by = $2 '
    'where id = $1 and deleted_at is null', p_table)
    using p_id, p_deleted_by;

  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

-- ── 7b. The invoice dialog's delete ────────────────────────────────────────
--
-- 20261104100000's body: the same checks, messages, order and answer, pg_temp
-- on the path; a spread child refused before anything (dry run too); a spread
-- parent's live months soft-deleted and its payments handed back after the
-- links and notes go and before the invoice does; `spread_months_deleted` in
-- the answer.

create or replace function public.delete_invoice_cascade(p_invoice uuid, p_dry_run boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_inv record;
  v_ids uuid[];
  v_note_ids uuid[];
  v_payments int;
  v_adv int;
  v_finals text[];
  v_notes text[];
  v_debits text[];
  v_uploads int;
  v_sef text;
  v_par record;
  v_k int;
  v_n int;
  v_months int;
begin
  if not public.can_write_books() then
    raise exception 'Samo finansijski tim može da obriše fakturu.'
      using errcode = 'insufficient_privilege';
  end if;

  select id, company_id, invoice_number, type, parent_invoice_id, spread_months into v_inv
    from public.invoices where id = p_invoice and deleted_at is null for update;
  if v_inv.id is null then
    raise exception 'Faktura % ne postoji ili je već obrisana.', p_invoice using errcode = 'no_data_found';
  end if;
  if not public.has_company_access(v_inv.company_id) then
    raise exception 'Nemate pristup toj firmi.' using errcode = 'insufficient_privilege';
  end if;

  -- A month of a spread goes only with its invoice.
  if v_inv.parent_invoice_id is not null then
    select p.invoice_number, p.spread_months into v_par from public.invoices p where p.id = v_inv.parent_invoice_id;
    if v_par.spread_months is not null then
      select q.k, q.n into v_k, v_n from (
        select c.id, row_number() over (order by c.invoice_date, c.id) as k, count(*) over () as n
          from public.invoices c
         where c.parent_invoice_id = v_inv.parent_invoice_id and c.deleted_at is null) q
       where q.id = p_invoice;
      raise exception using errcode = 'check_violation',
        message = format('SPREAD_CHILD: Ovaj red je mesec %s od %s fakture %s, čiji je trošak raspoređen. Obrišite ili izmenite samu fakturu.',
                         v_k, v_n, coalesce(v_par.invoice_number, 'bez broja'));
    end if;
  end if;
  select count(*) into v_months from public.invoices c
   where v_inv.spread_months is not null and c.parent_invoice_id = p_invoice and c.deleted_at is null;

  select coalesce(array_agg(a.id order by a.invoice_date, a.invoice_number), '{}'),
         coalesce(array_agg(coalesce(a.invoice_number, a.id::text) order by a.invoice_date, a.invoice_number), '{}'),
         coalesce(array_agg(coalesce(a.invoice_number, a.id::text) order by a.invoice_date, a.invoice_number)
                    filter (where a.document_type = 'debit_note'), '{}')
    into v_note_ids, v_notes, v_debits
    from public.invoices a
   where a.adjusts_invoice_id = p_invoice and a.deleted_at is null
     and a.document_type in ('credit_note', 'debit_note');
  v_ids := array[p_invoice] || v_note_ids;

  select count(*) into v_payments from public.invoice_transaction_links where invoice_id = any (v_ids);

  select (select count(*) from public.advance_usage u
           where u.final_invoice_id = p_invoice or u.advance_invoice_id = p_invoice)
       + (select count(*) from public.advance_coverage c
           where c.advance_invoice_id = p_invoice or c.proforma_id = p_invoice)
    into v_adv;

  select coalesce(array_agg(coalesce(f.invoice_number, f.id::text) order by f.invoice_number), '{}')
    into v_finals
    from public.advance_usage u
    join public.invoices f on f.id = u.final_invoice_id and f.deleted_at is null
   where u.advance_invoice_id = p_invoice and f.id <> p_invoice;

  select count(*) into v_uploads from public.invoice_documents
   where invoice_id = any (v_ids) and removed_at is null;

  -- What happens to the inbox rows: a cancelled sales row stays declined, the
  -- rest go back to the queue.
  select case
           when bool_or(s.direction = 'sales' and lower(coalesce(s.sef_status, '')) in ('cancelled', 'storno', 'rejected')) then 'dismissed'
           when count(*) > 0 then 'pending'
         end
    into v_sef
    from public.sef_inbox s where s.imported_invoice_id = any (v_ids);

  if not p_dry_run then
    delete from public.advance_usage
     where final_invoice_id = p_invoice or advance_invoice_id = p_invoice;
    delete from public.advance_coverage
     where advance_invoice_id = p_invoice or proforma_id = p_invoice;
    delete from public.invoice_transaction_links where invoice_id = any (v_ids);

    -- Notes first: the invoice is not deleted while live notes point to it.
    update public.invoices set deleted_at = now(), deleted_by = auth.uid()
     where id = any (v_note_ids) and deleted_at is null;

    -- A spread takes its months with it, and hands its Direct payments back.
    if v_inv.spread_months is not null then
      update public.invoices set deleted_at = now(), deleted_by = auth.uid()
       where parent_invoice_id = p_invoice and deleted_at is null;
      perform public.spread_restore_direct(p_invoice, true);
    end if;

    update public.invoices set deleted_at = now(), deleted_by = auth.uid()
     where id = p_invoice and deleted_at is null;

    update public.invoice_documents set removed_at = now(), removed_by = auth.uid()
     where invoice_id = any (v_ids) and removed_at is null;

    -- The guard trigger clears the link of a row going back to pending (the
    -- invoice is deleted by now); a declined row is cleared here.
    update public.sef_inbox
       set state = 'dismissed',
           dismiss_reason = 'Stornirana, otkazana ili odbijena na SEF-u (' || sef_status || '); proknjižena faktura obrisana.',
           dismissed_at = now(),
           imported_invoice_id = null,
           imported_at = null
     where imported_invoice_id = any (v_ids)
       and direction = 'sales' and lower(coalesce(sef_status, '')) in ('cancelled', 'storno', 'rejected');
    update public.sef_inbox set state = 'pending'
     where imported_invoice_id = any (v_ids);
  end if;

  return jsonb_build_object(
    'invoice_number', v_inv.invoice_number,
    'type', v_inv.type,
    'payments_unlinked', v_payments,
    'advance_links_removed', v_adv,
    'finals_reopened', to_jsonb(v_finals),
    'notes_deleted', to_jsonb(v_notes),
    'debit_notes_deleted', to_jsonb(v_debits),
    'uploads_removed', v_uploads,
    'sef_row', to_jsonb(v_sef),
    'spread_months_deleted', v_months);
end $$;

-- ── 8. Who may call what ───────────────────────────────────────────────────

revoke all on function public.spread_split(numeric, int) from public, anon, authenticated, service_role;
revoke all on function public.spread_regenerate(uuid) from public, anon, authenticated, service_role;
revoke all on function public.plan_regenerate(uuid) from public, anon, authenticated, service_role;
revoke all on function public.spread_mute_direct(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.spread_restore_direct(uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function public.invoices_spread_follow() from public, anon, authenticated, service_role;
revoke all on function public.invoices_plan_follow() from public, anon, authenticated, service_role;
revoke all on function public.pl_splits_spread_follow() from public, anon, authenticated, service_role;
revoke all on function public.transactions_muted_by_spread() from public, anon, authenticated, service_role;
revoke all on function public.spread_matrix(numeric[], numeric[], numeric) from public, anon, authenticated, service_role;
revoke all on function public.spread_bill_can_carry(uuid) from public, anon, authenticated, service_role;
revoke all on function public.invoices_spread_writer_only() from public, anon, authenticated, service_role;
revoke all on function public.invoice_links_lift_for_spread() from public, anon, authenticated, service_role;

revoke all on function public.set_invoice_spread(uuid, int, date) from public, anon;
grant execute on function public.set_invoice_spread(uuid, int, date) to authenticated, service_role;
revoke all on function public.set_invoice_plan(uuid, int, date, int) from public, anon;
grant execute on function public.set_invoice_plan(uuid, int, date, int) to authenticated, service_role;

revoke all on function public.soft_delete_row(text, uuid, uuid) from public, anon;
grant execute on function public.soft_delete_row(text, uuid, uuid) to authenticated, service_role;
revoke all on function public.delete_invoice_cascade(uuid, boolean) from public, anon;
grant execute on function public.delete_invoice_cascade(uuid, boolean) to authenticated, service_role;

-- ── 9. The shape, read off the catalogue ──────────────────────────────────
--
-- Nothing here writes. Each check names what it found.
do $$
declare
  r record;
  n int;
  s text;
begin
  -- 9a. Every function this file makes or replaces is definer, pg_temp last.
  for r in
    select x.sig, p.oid is not null as found, coalesce(p.prosecdef, false) as definer, p.proconfig
      from (values ('public.spread_split(numeric, integer)'), ('public.spread_regenerate(uuid)'),
                   ('public.plan_regenerate(uuid)'), ('public.spread_mute_direct(uuid, boolean)'),
                   ('public.spread_restore_direct(uuid, boolean)'), ('public.set_invoice_spread(uuid, integer, date)'),
                   ('public.set_invoice_plan(uuid, integer, date, integer)'), ('public.invoices_spread_follow()'),
                   ('public.invoices_plan_follow()'), ('public.pl_splits_spread_follow()'),
                   ('public.transactions_muted_by_spread()'), ('public.soft_delete_row(text, uuid, uuid)'),
                   ('public.delete_invoice_cascade(uuid, boolean)'),
                   ('public.spread_matrix(numeric[], numeric[], numeric)'), ('public.spread_bill_can_carry(uuid)'),
                   ('public.invoices_spread_writer_only()'), ('public.invoice_links_lift_for_spread()')) as x(sig)
      left join pg_proc p on p.oid = to_regprocedure(x.sig)
  loop
    if not r.found then
      raise exception '% is not there -- rolling back', r.sig;
    end if;
    if not r.definer then
      raise exception '% is not security definer -- rolling back', r.sig;
    end if;
    if r.proconfig is distinct from array['search_path=public, pg_temp'] then
      raise exception '% runs with % and not search_path=public, pg_temp -- rolling back', r.sig, r.proconfig;
    end if;
  end loop;

  -- 9b. The internal functions answer no API role; the calls answer authenticated only.
  for r in
    select x.sig from (values ('public.spread_split(numeric, integer)'), ('public.spread_regenerate(uuid)'),
                              ('public.plan_regenerate(uuid)'), ('public.spread_mute_direct(uuid, boolean)'),
                              ('public.spread_restore_direct(uuid, boolean)'), ('public.invoices_spread_follow()'),
                              ('public.invoices_plan_follow()'), ('public.pl_splits_spread_follow()'),
                              ('public.transactions_muted_by_spread()'),
                              ('public.spread_matrix(numeric[], numeric[], numeric)'), ('public.spread_bill_can_carry(uuid)'),
                              ('public.invoices_spread_writer_only()'), ('public.invoice_links_lift_for_spread()')) as x(sig)
  loop
    if has_function_privilege('authenticated', r.sig, 'execute') or has_function_privilege('anon', r.sig, 'execute') then
      raise exception 'an API role may execute %, an internal function -- rolling back', r.sig;
    end if;
  end loop;
  for r in
    select x.sig from (values ('public.set_invoice_spread(uuid, integer, date)'),
                              ('public.set_invoice_plan(uuid, integer, date, integer)'),
                              ('public.soft_delete_row(text, uuid, uuid)'),
                              ('public.delete_invoice_cascade(uuid, boolean)')) as x(sig)
  loop
    if not has_function_privilege('authenticated', r.sig, 'execute') then
      raise exception 'authenticated may not execute % -- rolling back', r.sig;
    end if;
    if has_function_privilege('anon', r.sig, 'execute') then
      raise exception 'anon may execute % -- rolling back', r.sig;
    end if;
  end loop;

  -- 9c. The seven triggers, enabled, on their tables.
  for r in
    select x.rel, x.tg, t.oid is not null as found, coalesce(t.tgenabled <> 'D', false) as enabled
      from (values ('public.invoices', 'invoices_spread_follow'), ('public.invoices', 'invoices_plan_follow'),
                   ('public.pl_splits', 'pl_splits_spread_follow'),
                   ('public.transactions', 'transactions_muted_by_spread'),
                   ('public.invoices', 'invoices_spread_writer_only'),
                   ('public.invoice_transaction_links', 'invoice_links_lift_for_spread'),
                   ('public.invoice_instalments', 'audit_invoice_instalments')) as x(rel, tg)
      left join pg_trigger t on t.tgrelid = x.rel::regclass and t.tgname = x.tg
  loop
    if not r.found or not r.enabled then
      raise exception 'the trigger % on % is not there, or not enabled -- rolling back', r.tg, r.rel;
    end if;
  end loop;

  -- 9d. One delete of each kind, and each knows a spread.
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname in ('soft_delete_row', 'delete_invoice_cascade');
  if n <> 2 then
    raise exception 'public.soft_delete_row and public.delete_invoice_cascade are % functions, not two -- rolling back', n;
  end if;
  select p.prosrc into s from pg_proc p where p.oid = 'public.soft_delete_row(text, uuid, uuid)'::regprocedure;
  if s not like '%SPREAD_CHILD:%' or s not like '%spread_restore_direct(p_id, true)%'
     or s not like '%Only an administrator or an owner can delete a record.%' then
    raise exception 'public.soft_delete_row does not carry the spread rules and the old checks -- rolling back';
  end if;
  select p.prosrc into s from pg_proc p where p.oid = 'public.delete_invoice_cascade(uuid, boolean)'::regprocedure;
  if s not like '%SPREAD_CHILD:%' or s not like '%spread_restore_direct(p_invoice, true)%'
     or s not like '%Samo finansijski tim može da obriše fakturu.%' or s not like '%''spread_months_deleted'', v_months%' then
    raise exception 'public.delete_invoice_cascade does not carry the spread rules and the old checks -- rolling back';
  end if;

  -- 9e. The shares, worked.
  if public.spread_split(1000.00, 12) <> array_fill(83.33::numeric, array[11]) || 83.37::numeric
     or public.spread_split(1404.71, 12) <> array_fill(117.06::numeric, array[11]) || 117.05::numeric
     or public.spread_split(-1000.00, 12) <> array_fill(-83.33::numeric, array[11]) || -83.37::numeric
     or public.spread_split(0.05, 2) <> array[0.03, 0.02]::numeric[]
     or public.spread_split(100.00, 3) <> array[33.33, 33.33, 33.34]::numeric[] then
    raise exception 'spread_split does not cut the five worked examples as written -- rolling back';
  end if;

  -- 9f. The three columns this file adds, and the guard over all nine settings.
  select count(*) into n from pg_attribute a
   where a.attrelid = 'public.invoices'::regclass and not a.attisdropped
     and ((a.attname = 'spread_lifted_bills' and a.atttypid = 'uuid[]'::regtype)
          or (a.attname = 'spread_later_muted_tx_ids' and a.atttypid = 'uuid[]'::regtype)
          or (a.attname = 'spread_prior_pl' and a.atttypid = 'boolean'::regtype));
  if n <> 3 then
    raise exception 'public.invoices has % of spread_lifted_bills uuid[], spread_later_muted_tx_ids uuid[] and spread_prior_pl boolean, not all three -- rolling back', n;
  end if;
  select p.prosrc into s from pg_proc p where p.oid = 'public.invoices_spread_writer_only()'::regprocedure;
  if s not like '%new.spread_prior_pl%' or s not like '%old.spread_prior_pl%' or s not like '%new.spread_lifted_bills%'
     or s not like '%new.spread_later_muted_tx_ids%' or s not like '%old.spread_later_muted_tx_ids%'
     or s not like '%new.spread_muted_tx_ids%' or s not like '%new.plan_day%' then
    raise exception 'invoices_spread_writer_only does not guard every setting -- rolling back';
  end if;
  if s not like '%SPREAD_TYPE_LOCKED:%' or position('SPREAD_TYPE_LOCKED' in s) > position('flowbase.spread_writer' in s) then
    raise exception 'invoices_spread_writer_only does not lock the type ahead of the writer flag -- rolling back';
  end if;
  select pg_get_indexdef(i.indexrelid) into s
    from pg_index i where i.indexrelid = to_regclass('public.invoices_spread_later_muted_tx_idx');
  if s is null or s not like '%USING gin (spread_later_muted_tx_ids)%WHERE (spread_later_muted_tx_ids IS NOT NULL)%' then
    raise exception 'invoices_spread_later_muted_tx_idx came out as [%] -- rolling back', s;
  end if;

  raise notice 'section 9: seventeen functions definer with pg_temp last, the internal ones closed to every API role, seven triggers, both deletes knowing a spread, the shares as written, and the three columns under the writer guard, the type locked ahead of the flag, the later list indexed';
end $$;

commit;
