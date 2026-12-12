-- Tests for 20261212110000_sta_je_dospelo_sada.sql
-- (FlowBase's port of Mintflow's instalment_invoices_due_now_test.sql,
-- sections 0-13; Mintflow's section 11 and the Home parts of 13 test
-- atlas_base, which FlowBase does not have, and are not ported).
--
-- Run in ONE transaction that is rolled back, on a database that has the
-- migrations applied:
--   begin; \i supabase/tests/fakture_na_rate_dospelo_test.sql; rollback;
-- Safe on a live database: fixtures only, all invented (company "Test
-- dospelo (TEST-DOS)", partners "Probni dobavljač dospeća NN", one
-- administrator), always rolled back. Run as the database owner: every read
-- of v_invoice_status, and every call of set_invoice_plan /
-- set_invoice_spread, switches to `authenticated` with the administrator's
-- claims, so the view is read under the policies as the browser reads it.
-- The dates follow current_date: M0 is the first of this month, and every
-- plan has 12 instalments due on the 15th, the first in M0 - 2 months. Every
-- sum is asserted with `=`, never with a tolerance. Ends with ALL TESTS PASSED.
--
-- Money: unless a case says otherwise, EUR bills at 100 dinars a euro.

\set ON_ERROR_STOP on

create or replace function pg_temp.due_as(p_who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_who::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_who is null then '' else jsonb_build_object('sub', p_who, 'role', 'authenticated')::text end, true);
end $$;

-- A top-level supplier bill with both books, dated and due on p_date.
create or replace function pg_temp.due_bill_b(p_co uuid, p_pt uuid, p_no text, p_date date, p_cur text,
                                              p_amt numeric, p_rsd numeric, p_eur numeric, p_pl boolean default true)
returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category,
                               pl_subcategory, department, expense_description, cf_type, note)
  values (p_co, p_pt, p_no, p_date, p_date, 'expense', p_cur, p_amt,
          case when p_amt = 0 then null else round(p_rsd / p_amt, 6) end, p_rsd,
          case when p_eur = 0 then null else round(p_rsd / p_eur, 6) end, p_eur,
          p_pl, 'Kategorija A', 'A1', 'Razvoj', 'Probna licenca', 'one_time', 'probna napomena')
  returning id into v;
  return v;
end $$;

-- An EUR bill at 100 dinars a euro.
create or replace function pg_temp.due_bill(p_co uuid, p_pt uuid, p_no text, p_date date, p_amt numeric,
                                            p_pl boolean default true)
returns uuid language sql as $$
  select pg_temp.due_bill_b(p_co, p_pt, p_no, p_date, 'EUR', p_amt, p_amt * 100, p_amt, p_pl);
$$;

-- A payment of p_amt in the bill's currency (P&L off), linked to the bill in
-- full; its dinars and euros at the bill's own ratios.
create or replace function pg_temp.due_pay(p_inv uuid, p_amt numeric, p_date date) returns void language plpgsql as $$
declare v_tx uuid; b record; v_rsd numeric; v_eur numeric;
begin
  select * into b from public.invoices where id = p_inv;
  v_rsd := round(p_amt * b.amount_rsd / b.amount, 2);
  v_eur := round(p_amt * b.amount_eur / b.amount, 2);
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category)
  values (b.company_id, b.partner_id, p_date, 'direct', 'expense', b.currency, p_amt, b.exchange_rate, v_rsd, b.eur_rate,
          v_eur, false, 'Kategorija A')
  returning id into v_tx;
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
  values (p_inv, v_tx, p_amt, v_rsd, v_eur);
end $$;

-- A credit note of p_amt (negative) against the bill.
create or replace function pg_temp.due_credit(p_inv uuid, p_no text, p_amt numeric) returns uuid language plpgsql as $$
declare v uuid; b record;
begin
  select * into b from public.invoices where id = p_inv;
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, document_type, adjusts_invoice_id)
  values (b.company_id, b.partner_id, p_no, current_date, current_date, 'expense', b.currency, p_amt, b.exchange_rate,
          round(p_amt * b.amount_rsd / b.amount, 2), b.eur_rate, round(p_amt * b.amount_eur / b.amount, 2),
          true, 'credit_note', p_inv)
  returning id into v;
  return v;
end $$;

-- The two callable functions, as the person whose claims are set, through `authenticated`.
create or replace function pg_temp.due_plan(p_inv uuid, p_n int, p_first date, p_day int) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  r := public.set_invoice_plan(p_inv, p_n, p_first, p_day);
  execute 'reset role';
  return r;
end $$;

create or replace function pg_temp.due_spread(p_inv uuid, p_m int, p_start date) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  r := public.set_invoice_spread(p_inv, p_m, p_start);
  execute 'reset role';
  return r;
end $$;

-- The bill's row of v_invoice_status, read as `authenticated`.
create or replace function pg_temp.due_row(p_inv uuid) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  select to_jsonb(v) into r from public.v_invoice_status v where v.id = p_inv;
  execute 'reset role';
  return r;
end $$;

-- Instalment p_seq of that row's plan_instalments.
create or replace function pg_temp.due_inst(p_inv uuid, p_seq int) returns jsonb language sql as $$
  select e from jsonb_array_elements(pg_temp.due_row(p_inv) -> 'plan_instalments') e where (e ->> 'seq')::int = p_seq;
$$;

-- Runs one statement as `authenticated`; returns 'none', or the sqlstate and message it raised.
create or replace function pg_temp.due_try(p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text;
begin
  begin
    execute 'set local role authenticated';
    execute p_sql;
    execute 'reset role';
    return 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    return '[' || v_state || '] ' || v_msg;
  end;
end $$;

-- The deferred sums (invoice_instalments_balance, pl_splits_balance) run now.
create or replace function pg_temp.due_commit_checks() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end $$;

do $$
declare
  v_co    uuid := 'c0000000-0000-4000-8000-0000000073c1';
  v_admin uuid := 'a0000000-0000-4000-8000-0000000073c1';
  v_pt    uuid[];
  v_m0    date := date_trunc('month', current_date)::date;
  v_first date := (date_trunc('month', current_date) - interval '2 months')::date + 14;
  v_eom   date := (date_trunc('month', current_date) + interval '1 month - 1 day')::date;
  v_d     date[];
  v_inv   uuid;
  v_kid   uuid;
  v_r     jsonb;
  v_msg   text;
  v_txt   text;
  v_n     bigint;
  v_num   numeric;
  rec     record;
  i       int;
begin
  -- ── 0. the columns are there ──
  perform v.due_now, v.due_now_rsd, v.due_now_eur, v.next_due_date, v.has_plan, v.spread_months, v.plan_count,
          v.plan_paid_count, v.plan_instalments
     from public.v_invoice_status v limit 1;

  insert into public.companies (id, name, country, currency) values (v_co, 'Test dospelo (TEST-DOS)', 'Srbija', 'RSD');
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  values (v_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dos-admin@example.invalid', now(), now());
  insert into public.profiles (id, full_name, email, role, company_access) values
    (v_admin, 'Test administrator', 'dos-admin@example.invalid', 'administrator', '{}');
  for i in 1..20 loop
    insert into public.partners (name) values (format('Probni dobavljač dospeća %s', lpad(i::text, 2, '0'))) returning id into v_inv;
    v_pt := v_pt || v_inv;
  end loop;
  -- The twelve due dates: the 15th of M0-2 .. M0+9.
  select array_agg((v_m0 + make_interval(months => g - 3))::date + 14 order by g) into v_d from generate_series(1, 12) g;
  assert v_d[1] = v_first and v_d[3] = v_m0 + 14 and v_d[4] = (v_m0 + interval '1 month')::date + 14,
    format('0: dates %s', v_d);

  perform pg_temp.due_as(v_admin);

  -- ── 1. nothing paid ──
  v_inv := pg_temp.due_bill(v_co, v_pt[1], 'DOS-0001', v_first, 1200.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_commit_checks();
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 300.00 and (v_r ->> 'due_now_eur')::numeric = 300.00
     and (v_r ->> 'due_now_rsd')::numeric = 30000.00,
    format('1: due_now %s / %s / %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur');
  assert (v_r ->> 'next_due_date')::date = v_d[1] and (v_r ->> 'next_due_date')::date < current_date,
    format('1: next_due_date %s', v_r ->> 'next_due_date');
  assert (v_r ->> 'has_plan')::boolean and (v_r ->> 'plan_paid_count')::int = 0 and (v_r ->> 'plan_count')::int = 12,
    format('1: has_plan %s, paid %s, count %s', v_r ->> 'has_plan', v_r ->> 'plan_paid_count', v_r ->> 'plan_count');
  assert v_r ->> 'spread_months' is null, format('1: spread_months %s', v_r ->> 'spread_months');
  assert jsonb_array_length(v_r -> 'plan_instalments') = 12, '1: not 12 instalments';
  select array_agg((e ->> 'seq')::int order by o) as seqs, sum((e ->> 'amount')::numeric) as amt,
         sum((e ->> 'amount_rsd')::numeric) as rsd, sum((e ->> 'amount_eur')::numeric) as eur,
         sum((e ->> 'open')::numeric) as open, sum((e ->> 'open_rsd')::numeric) as open_rsd,
         sum((e ->> 'open_eur')::numeric) as open_eur
    into rec
    from jsonb_array_elements(v_r -> 'plan_instalments') with ordinality as x(e, o);
  assert rec.seqs = array[1,2,3,4,5,6,7,8,9,10,11,12] and rec.amt = 1200.00 and rec.rsd = 120000.00 and rec.eur = 1200.00
     and rec.open = 1200.00 and rec.open_rsd = 120000.00 and rec.open_eur = 1200.00,
    format('1: instalments %s', rec);
  assert (select array_agg((e ->> 'due_date')::date order by (e ->> 'seq')::int)
            from jsonb_array_elements(v_r -> 'plan_instalments') e) = v_d, '1: instalment dates';
  assert (select bool_and(e ?& array['seq', 'due_date', 'amount', 'amount_rsd', 'amount_eur', 'owed', 'covered', 'open',
                                     'open_rsd', 'open_eur', 'status'])
            from jsonb_array_elements(v_r -> 'plan_instalments') e), '1: an instalment lacks a key';
  assert pg_temp.due_inst(v_inv, 1) ->> 'status' = 'overdue', format('1: #1 %s', pg_temp.due_inst(v_inv, 1));
  assert pg_temp.due_inst(v_inv, 3) ->> 'status' in ('due', 'overdue'), format('1: #3 %s', pg_temp.due_inst(v_inv, 3));
  assert pg_temp.due_inst(v_inv, 4) ->> 'status' = 'upcoming', format('1: #4 %s', pg_temp.due_inst(v_inv, 4));
  assert (pg_temp.due_inst(v_inv, 12) ->> 'owed')::numeric = 100.00
     and (pg_temp.due_inst(v_inv, 12) ->> 'covered')::numeric = 0
     and (pg_temp.due_inst(v_inv, 12) ->> 'open_rsd')::numeric = 10000.00
     and (pg_temp.due_inst(v_inv, 12) ->> 'open_eur')::numeric = 100.00, format('1: #12 %s', pg_temp.due_inst(v_inv, 12));
  assert v_r ->> 'calculated_status' = 'unpaid' and (v_r ->> 'remaining_rsd')::numeric = 120000.00
     and (v_r ->> 'remaining_eur')::numeric = 1200.00,
    format('1: whole invoice %s / %s / %s', v_r ->> 'calculated_status', v_r ->> 'remaining_rsd', v_r ->> 'remaining_eur');
  raise notice '1 ok';

  -- ── 2. part paid ──
  v_inv := pg_temp.due_bill(v_co, v_pt[2], 'DOS-0002', v_first, 1200.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_pay(v_inv, 150.00, v_first);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 150.00 and (v_r ->> 'due_now_eur')::numeric = 150.00
     and (v_r ->> 'due_now_rsd')::numeric = 15000.00,
    format('2: due_now %s / %s / %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur');
  assert (v_r ->> 'next_due_date')::date = v_d[2], format('2: next_due_date %s', v_r ->> 'next_due_date');
  assert pg_temp.due_inst(v_inv, 1) ->> 'status' = 'paid', format('2: #1 %s', pg_temp.due_inst(v_inv, 1));
  assert (pg_temp.due_inst(v_inv, 2) ->> 'covered')::numeric = 50.00
     and (pg_temp.due_inst(v_inv, 2) ->> 'open')::numeric = 50.00
     and (pg_temp.due_inst(v_inv, 2) ->> 'open_rsd')::numeric = 5000.00
     and pg_temp.due_inst(v_inv, 2) ->> 'status' = 'overdue', format('2: #2 %s', pg_temp.due_inst(v_inv, 2));
  assert (v_r ->> 'plan_paid_count')::int = 1 and v_r ->> 'calculated_status' = 'partial',
    format('2: paid %s, %s', v_r ->> 'plan_paid_count', v_r ->> 'calculated_status');
  raise notice '2 ok';

  -- ── 3. paid to date ──
  v_inv := pg_temp.due_bill(v_co, v_pt[3], 'DOS-0003', v_first, 1200.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_pay(v_inv, 120.00, v_first);
  perform pg_temp.due_pay(v_inv, 180.00, v_first + 31);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 0 and (v_r ->> 'due_now_rsd')::numeric = 0 and (v_r ->> 'due_now_eur')::numeric = 0,
    format('3: due_now %s / %s / %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur');
  assert (v_r ->> 'next_due_date')::date = v_d[4] and (v_r ->> 'next_due_date')::date > current_date,
    format('3: next_due_date %s', v_r ->> 'next_due_date');
  assert (v_r ->> 'plan_paid_count')::int = 3, format('3: paid %s', v_r ->> 'plan_paid_count');
  assert pg_temp.due_inst(v_inv, 3) ->> 'status' = 'paid' and pg_temp.due_inst(v_inv, 4) ->> 'status' = 'upcoming',
    format('3: #3 %s #4 %s', pg_temp.due_inst(v_inv, 3), pg_temp.due_inst(v_inv, 4));
  assert (v_r ->> 'remaining_rsd')::numeric = 90000.00 and (v_r ->> 'remaining_eur')::numeric = 900.00,
    format('3: remaining %s / %s', v_r ->> 'remaining_rsd', v_r ->> 'remaining_eur');
  raise notice '3 ok';

  -- ── 3b. a cent or less left on an instalment is not due ──
  -- 299.99 over instalments of 100: #3 is left 0.01, which reads `paid`, so it
  -- is in neither due_now nor next_due_date.
  v_inv := pg_temp.due_bill(v_co, v_pt[17], 'DOS-0017', v_first, 1200.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_pay(v_inv, 299.99, v_first);
  v_r := pg_temp.due_row(v_inv);
  assert (pg_temp.due_inst(v_inv, 3) ->> 'open')::numeric = 0.01 and pg_temp.due_inst(v_inv, 3) ->> 'status' = 'paid',
    format('3b: #3 %s', pg_temp.due_inst(v_inv, 3));
  assert (v_r ->> 'due_now')::numeric = 0 and (v_r ->> 'due_now_rsd')::numeric = 0 and (v_r ->> 'due_now_eur')::numeric = 0
     and (v_r ->> 'next_due_date')::date = v_d[4] and (v_r ->> 'plan_paid_count')::int = 3,
    format('3b: due_now %s / %s / %s next %s paid %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur',
           v_r ->> 'next_due_date', v_r ->> 'plan_paid_count');
  raise notice '3b ok';

  -- ── 4. paid ahead ──
  v_inv := pg_temp.due_bill(v_co, v_pt[4], 'DOS-0004', v_first, 1200.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_pay(v_inv, 450.00, v_first);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 0, format('4: due_now %s', v_r ->> 'due_now');
  assert (v_r ->> 'next_due_date')::date = v_d[5], format('4: next_due_date %s', v_r ->> 'next_due_date');
  assert pg_temp.due_inst(v_inv, 5) ->> 'status' = 'partly_paid'
     and (pg_temp.due_inst(v_inv, 5) ->> 'covered')::numeric = 50.00
     and (pg_temp.due_inst(v_inv, 5) ->> 'open')::numeric = 50.00, format('4: #5 %s', pg_temp.due_inst(v_inv, 5));
  assert pg_temp.due_inst(v_inv, 4) ->> 'status' = 'paid' and pg_temp.due_inst(v_inv, 6) ->> 'status' = 'upcoming'
     and (v_r ->> 'plan_paid_count')::int = 4, format('4: #4 %s #6 %s', pg_temp.due_inst(v_inv, 4), pg_temp.due_inst(v_inv, 6));
  raise notice '4 ok';

  -- ── 5. a credit cuts the last instalments ──
  v_inv := pg_temp.due_bill(v_co, v_pt[5], 'DOS-0005', v_first, 1200.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_credit(v_inv, 'DOS-0005-KO', -250.00);
  v_r := pg_temp.due_row(v_inv);
  assert pg_temp.due_inst(v_inv, 12) ->> 'status' = 'credited' and (pg_temp.due_inst(v_inv, 12) ->> 'owed')::numeric = 0
     and (pg_temp.due_inst(v_inv, 12) ->> 'open')::numeric = 0, format('5: #12 %s', pg_temp.due_inst(v_inv, 12));
  assert pg_temp.due_inst(v_inv, 11) ->> 'status' = 'credited' and (pg_temp.due_inst(v_inv, 11) ->> 'owed')::numeric = 0,
    format('5: #11 %s', pg_temp.due_inst(v_inv, 11));
  assert (pg_temp.due_inst(v_inv, 10) ->> 'owed')::numeric = 50.00 and pg_temp.due_inst(v_inv, 10) ->> 'status' = 'upcoming'
     and (pg_temp.due_inst(v_inv, 9) ->> 'owed')::numeric = 100.00, format('5: #10 %s', pg_temp.due_inst(v_inv, 10));
  assert (pg_temp.due_inst(v_inv, 1) ->> 'owed')::numeric = 100.00 and pg_temp.due_inst(v_inv, 1) ->> 'status' = 'overdue',
    format('5: #1 %s', pg_temp.due_inst(v_inv, 1));
  assert (v_r ->> 'due_now')::numeric = 300.00 and (v_r ->> 'due_now_eur')::numeric = 300.00
     and (v_r ->> 'due_now_rsd')::numeric = 30000.00,
    format('5: due_now %s / %s / %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur');
  assert (v_r ->> 'next_due_date')::date = v_d[1], format('5: next_due_date %s', v_r ->> 'next_due_date');
  select sum((e ->> 'owed')::numeric) into v_num from jsonb_array_elements(v_r -> 'plan_instalments') e;
  assert v_num = 950.00, format('5: owed sum %s', v_num);
  select sum((e ->> 'open_rsd')::numeric) into v_num from jsonb_array_elements(v_r -> 'plan_instalments') e;
  assert v_num = 95000.00, format('5: open_rsd sum %s', v_num);
  -- `calculated_status` is about the whole invoice and keeps its expression:
  -- a credit note counts as settled there, so the bill reads `partial`, as it
  -- does today without a plan.
  assert v_r ->> 'calculated_status' = 'partial', format('5: calculated_status %s', v_r ->> 'calculated_status');
  assert (v_r ->> 'remaining_rsd')::numeric = 95000.00 and (v_r ->> 'remaining_eur')::numeric = 950.00,
    format('5: remaining %s / %s', v_r ->> 'remaining_rsd', v_r ->> 'remaining_eur');
  raise notice '5 ok';

  -- ── 6. closed ──
  v_inv := pg_temp.due_bill(v_co, v_pt[6], 'DOS-0006', v_first, 1200.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_credit(v_inv, 'DOS-0006-KO', -250.00);
  perform pg_temp.due_pay(v_inv, 500.00, v_first);
  perform pg_temp.due_pay(v_inv, 450.00, v_first + 1);
  v_r := pg_temp.due_row(v_inv);
  assert v_r ->> 'calculated_status' = 'paid', format('6: calculated_status %s', v_r ->> 'calculated_status');
  assert (v_r ->> 'due_now')::numeric = 0 and (v_r ->> 'due_now_rsd')::numeric = 0 and (v_r ->> 'due_now_eur')::numeric = 0
     and v_r ->> 'next_due_date' is null,
    format('6: due_now %s / %s / %s, next %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur', v_r ->> 'next_due_date');
  assert (select bool_and(e ->> 'status' in ('paid', 'credited')) and count(*) filter (where e ->> 'status' = 'credited') = 2
            from jsonb_array_elements(v_r -> 'plan_instalments') e), format('6: statuses %s', v_r -> 'plan_instalments');
  assert (v_r ->> 'plan_paid_count')::int = 12, format('6: paid %s', v_r ->> 'plan_paid_count');
  raise notice '6 ok';

  -- ── 6b. closed within the tolerance reads every instalment covered ──
  -- An RSD bill of 12000.00 (EUR 120.00) closes within one dinar.
  -- 11999.50 paid leaves 0.50 on instalment 12 by the plain rule; a closed
  -- bill reads it covered (cash 1e15).
  v_inv := pg_temp.due_bill_b(v_co, v_pt[7], 'DOS-0007', v_first, 'RSD', 12000.00, 12000.00, 120.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_pay(v_inv, 11999.50, v_first);
  v_r := pg_temp.due_row(v_inv);
  assert v_r ->> 'calculated_status' = 'paid' and (v_r ->> 'due_now')::numeric = 0 and v_r ->> 'next_due_date' is null
     and (v_r ->> 'due_now_rsd')::numeric = 0 and (v_r ->> 'due_now_eur')::numeric = 0
     and (v_r ->> 'plan_paid_count')::int = 12 and pg_temp.due_inst(v_inv, 12) ->> 'status' = 'paid'
     and (pg_temp.due_inst(v_inv, 12) ->> 'open')::numeric = 0,
    format('6b: %s due_now %s next %s paid %s #12 %s', v_r ->> 'calculated_status', v_r ->> 'due_now', v_r ->> 'next_due_date',
           v_r ->> 'plan_paid_count', pg_temp.due_inst(v_inv, 12));
  raise notice '6b ok';

  -- ── 6c. an advance used counts as cash, as the existing columns count it ──
  -- A paid proforma of 250.00, used directly by the bill (20261125100000).
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency, amount,
                               exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, document_type)
  values (v_co, v_pt[7], 'DOS-0007PF', v_first, v_first, 'expense', 'EUR', 250.00, 100, 25000.00, 100, 250.00, false, 'proforma')
  returning id into v_kid;
  perform pg_temp.due_pay(v_kid, 250.00, v_first);
  v_inv := pg_temp.due_bill(v_co, v_pt[7], 'DOS-0007B', v_first, 1200.00);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  insert into public.advance_usage (final_invoice_id, advance_invoice_id, amount) values (v_inv, v_kid, 250.00);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'advance_used')::numeric = 250.00, format('6c: advance_used %s', v_r ->> 'advance_used');
  assert (v_r ->> 'due_now')::numeric = 50.00 and (v_r ->> 'due_now_rsd')::numeric = 5000.00
     and (v_r ->> 'next_due_date')::date = v_d[3]
     and (pg_temp.due_inst(v_inv, 3) ->> 'covered')::numeric = 50.00 and (v_r ->> 'plan_paid_count')::int = 2,
    format('6c: due_now %s next %s #3 %s', v_r ->> 'due_now', v_r ->> 'next_due_date', pg_temp.due_inst(v_inv, 3));
  raise notice '6c ok';

  -- ── 7. both books from a USD plan ──
  v_inv := pg_temp.due_bill_b(v_co, v_pt[8], 'DOS-0008', v_first, 'USD', 1200.00, 140471.13, 1404.71);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_commit_checks();
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 300.00 and (v_r ->> 'due_now_eur')::numeric = 351.18
     and (v_r ->> 'due_now_rsd')::numeric = 35117.79,
    format('7: due_now %s / %s / %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur');
  assert (pg_temp.due_inst(v_inv, 1) ->> 'amount_eur')::numeric = 117.06
     and (pg_temp.due_inst(v_inv, 12) ->> 'amount_eur')::numeric = 117.05
     and (pg_temp.due_inst(v_inv, 12) ->> 'open_eur')::numeric = 117.05
     and (pg_temp.due_inst(v_inv, 1) ->> 'amount_rsd')::numeric = 11705.93
     and (pg_temp.due_inst(v_inv, 12) ->> 'open_rsd')::numeric = 11705.90, format('7: #12 %s', pg_temp.due_inst(v_inv, 12));
  select sum((e ->> 'open_eur')::numeric) into v_num from jsonb_array_elements(v_r -> 'plan_instalments') e;
  assert v_num = 1404.71, format('7: open_eur sum %s', v_num);
  select sum((e ->> 'open_rsd')::numeric) into v_num from jsonb_array_elements(v_r -> 'plan_instalments') e;
  assert v_num = 140471.13, format('7: open_rsd sum %s', v_num);
  raise notice '7 ok';

  -- ── 8. no plan is today's meaning ──
  v_inv := pg_temp.due_bill(v_co, v_pt[9], 'DOS-0009', v_first, 500.00);
  perform pg_temp.due_pay(v_inv, 200.00, v_first);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 300.00 and (v_r ->> 'due_now_eur')::numeric = 300.00
     and (v_r ->> 'due_now_rsd')::numeric = 30000.00
     and (v_r ->> 'next_due_date')::date = v_first and not (v_r ->> 'has_plan')::boolean,
    format('8: %s', v_r);
  assert v_r ->> 'plan_instalments' is null and v_r ->> 'plan_count' is null and v_r ->> 'plan_paid_count' is null,
    format('8: plan columns %s / %s / %s', v_r ->> 'plan_instalments', v_r ->> 'plan_count', v_r ->> 'plan_paid_count');
  -- A credit note (not owed) and a paid bill: due_now 0.
  v_kid := pg_temp.due_credit(v_inv, 'DOS-0009-KO', -100.00);
  assert (pg_temp.due_row(v_inv) ->> 'due_now')::numeric = 200.00, format('8: after credit %s', pg_temp.due_row(v_inv) ->> 'due_now');
  assert (pg_temp.due_row(v_kid) ->> 'due_now')::numeric = 0 and (pg_temp.due_row(v_kid) ->> 'due_now_rsd')::numeric = 0
     and (pg_temp.due_row(v_kid) ->> 'due_now_eur')::numeric = 0,
    format('8: credit note %s', pg_temp.due_row(v_kid));
  perform pg_temp.due_pay(v_inv, 200.00, v_first);
  assert (pg_temp.due_row(v_inv) ->> 'due_now')::numeric = 0, format('8: paid %s', pg_temp.due_row(v_inv) ->> 'due_now');
  -- In invoice currency and in both books: USD 1000.00 / RSD 117050.00 / EUR 997.87, USD 400.00 paid.
  v_inv := pg_temp.due_bill_b(v_co, v_pt[9], 'DOS-0009U', v_first, 'USD', 1000.00, 117050.00, 997.87);
  perform pg_temp.due_pay(v_inv, 400.00, v_first);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 600.00 and (v_r ->> 'due_now_rsd')::numeric = 70230.00
     and (v_r ->> 'due_now_eur')::numeric = 598.72
     and (v_r ->> 'due_now_rsd')::numeric = (v_r ->> 'remaining_rsd')::numeric
     and (v_r ->> 'due_now_eur')::numeric = (v_r ->> 'remaining_eur')::numeric,
    format('8 USD: %s / %s / %s / %s / %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur',
           v_r ->> 'remaining_rsd', v_r ->> 'remaining_eur');
  -- Closed within the tolerance: nothing is due, though 0.50 dinar is left by the plain sum.
  v_inv := pg_temp.due_bill_b(v_co, v_pt[9], 'DOS-0009R', v_first, 'RSD', 12000.00, 12000.00, 120.00);
  perform pg_temp.due_pay(v_inv, 11999.50, v_first);
  v_r := pg_temp.due_row(v_inv);
  assert v_r ->> 'calculated_status' = 'paid' and (v_r ->> 'due_now')::numeric = 0 and (v_r ->> 'due_now_rsd')::numeric = 0
     and (v_r ->> 'due_now_eur')::numeric = 0,
    format('8 closed: %s / %s / %s', v_r ->> 'calculated_status', v_r ->> 'due_now', v_r ->> 'due_now_rsd');
  execute 'set local role authenticated';
  select count(*) into v_n from public.v_invoice_status v
   where not v.has_plan and (v.next_due_date is distinct from v.due_date or v.due_now_rsd is distinct from v.remaining_rsd
                             or v.due_now_eur is distinct from v.remaining_eur);
  execute 'reset role';
  assert v_n = 0, format('8: %s rows without a plan read differently', v_n);
  select count(*) into v_n from public.v_invoice_status v
   where not v.has_plan and (v.next_due_date is distinct from v.due_date or v.due_now_rsd is distinct from v.remaining_rsd
                             or v.due_now_eur is distinct from v.remaining_eur or v.due_now is null or v.due_now < 0);
  assert v_n = 0, format('8: %s rows without a plan read differently (owner)', v_n);
  raise notice '8 ok';

  -- ── 9. badge columns ──
  v_inv := pg_temp.due_bill(v_co, v_pt[10], 'DOS-0010', v_first, 1200.00);
  v_r := pg_temp.due_spread(v_inv, 12, date_trunc('month', v_first)::date);
  assert (v_r ->> 'children')::int = 12, format('9: spread %s', v_r);
  perform pg_temp.due_plan(v_inv, 12, v_first, 15);
  perform pg_temp.due_commit_checks();
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'spread_months')::int = 12 and (v_r ->> 'plan_count')::int = 12 and (v_r ->> 'has_plan')::boolean,
    format('9: spread_months %s plan_count %s', v_r ->> 'spread_months', v_r ->> 'plan_count');
  -- A spread without a plan: spread_months, no plan.
  v_kid := pg_temp.due_bill(v_co, v_pt[11], 'DOS-0011', v_first, 600.00);
  perform pg_temp.due_spread(v_kid, 6, date_trunc('month', v_first)::date);
  v_r := pg_temp.due_row(v_kid);
  assert (v_r ->> 'spread_months')::int = 6 and v_r ->> 'plan_count' is null and not (v_r ->> 'has_plan')::boolean
     and (v_r ->> 'due_now')::numeric = 600.00 and (v_r ->> 'due_now_rsd')::numeric = 60000.00, format('9: spread only %s', v_r);
  -- The children are not rows of the view.
  assert not exists (select 1 from public.v_invoice_status v join public.invoices c on c.id = v.id
                      where c.parent_invoice_id in (v_inv, v_kid)), '9: a child is in the view';
  raise notice '9 ok';

  -- ── 10. a parent never carries P&L beside its rows ──
  v_msg := pg_temp.due_try(format('update public.invoices set pl_impact = true where id = %L', v_inv));
  assert v_msg like '[23514] PARENT_PL: Faktura DOS-0010 ima redove koji nose njen trošak u P&L-u (broj redova: 12), pa ne može i sama da ga nosi. Ništa nije sačuvano.',
    format('10 spread: %s', v_msg);
  assert (select not pl_impact from public.invoices where id = v_inv), '10 spread: pl_impact changed';
  -- An unchanged false in the SET list is fine.
  v_msg := pg_temp.due_try(format('update public.invoices set pl_impact = false, note = %L where id = %L', 'izmenjeno', v_inv));
  assert v_msg = 'none', format('10 spread false: %s', v_msg);
  -- FlowBase's payroll payable: children by parent_invoice_id, no spread,
  -- all listed by their posting.
  v_kid := pg_temp.due_bill(v_co, v_pt[12], 'DOS-0012', v_first, 80.00, false);
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, pl_impact, parent_invoice_id)
  values (v_co, v_pt[12], 'DOS-0012', v_first, 'expense', 'EUR', 50.00, 100, 5000.00, 100, 50.00, true, v_kid),
         (v_co, v_pt[12], 'DOS-0012', v_first, 'expense', 'EUR', 30.00, 100, 3000.00, 100, 30.00, true, v_kid);
  insert into public.payroll_postings (company_id, period_month, run_key, total_cost, created_invoice_ids)
  select v_co, v_m0, 'dos-proba-10', 80.00, array[v_kid] || array_agg(c.id)
    from public.invoices c where c.parent_invoice_id = v_kid;
  v_msg := pg_temp.due_try(format('update public.invoices set pl_impact = true where id = %L', v_kid));
  assert v_msg like '[23514] PARENT_PL: Faktura DOS-0012 ima redove koji nose njen trošak u P&L-u (broj redova: 2), pa ne može i sama da ga nosi. Ništa nije sačuvano.',
    format('10 payroll: %s', v_msg);
  -- As the owner too (the trigger is not a policy).
  begin
    update public.invoices set pl_impact = true where id = v_kid;
    v_msg := 'none';
  exception when others then
    v_msg := sqlerrm;
  end;
  assert v_msg like 'PARENT_PL:%', format('10 payroll owner: %s', v_msg);
  -- A parent inserted with P&L on has no children yet: allowed.
  -- A deleted child does not count: one live row left, "1 redova".
  update public.invoices set deleted_at = now() where parent_invoice_id = v_kid and amount = 30.00;
  v_msg := pg_temp.due_try(format('update public.invoices set pl_impact = true where id = %L', v_kid));
  assert v_msg like '[23514] PARENT_PL: Faktura DOS-0012 ima redove koji nose njen trošak u P&L-u (broj redova: 1)%', format('10 one live: %s', v_msg);
  -- Every child deleted: the parent may carry its cost again.
  update public.invoices set deleted_at = now() where parent_invoice_id = v_kid;
  v_msg := pg_temp.due_try(format('update public.invoices set pl_impact = true where id = %L', v_kid));
  assert v_msg = 'none', format('10 no live children: %s', v_msg);
  -- A row without children may go true.
  v_kid := pg_temp.due_bill(v_co, v_pt[13], 'DOS-0013', v_first, 80.00, false);
  v_msg := pg_temp.due_try(format('update public.invoices set pl_impact = true where id = %L', v_kid));
  assert v_msg = 'none' and (select pl_impact from public.invoices where id = v_kid), format('10 no children: %s', v_msg);
  -- The writer's own path: turning the spread off brings the parent's P&L back after the children are gone.
  v_r := pg_temp.due_spread(v_inv, null, null);
  assert (select pl_impact from public.invoices where id = v_inv)
     and not exists (select 1 from public.invoices where parent_invoice_id = v_inv and deleted_at is null),
    format('10: spread off %s', v_r);
  -- And on again: pl_impact goes false with the children back.
  perform pg_temp.due_spread(v_inv, 12, date_trunc('month', v_first)::date);
  assert (select not pl_impact from public.invoices where id = v_inv), '10: spread on again';
  perform pg_temp.due_commit_checks();
  raise notice '10 ok';

  -- (Mintflow's 11 tests atlas_base, which FlowBase does not have.)

  -- ── 12. the plan lateral reads the (invoice_id, seq) index ──
  v_inv := (select id from public.invoices where invoice_number = 'DOS-0001' and parent_invoice_id is null);
  perform set_config('enable_seqscan', 'off', true);
  v_txt := '';
  for rec in execute format('explain (format text) select * from public.v_invoice_status where id = %L', v_inv) loop
    v_txt := v_txt || rec."QUERY PLAN" || E'\n';
  end loop;
  perform set_config('enable_seqscan', 'on', true);
  assert v_txt like '%invoice_instalments_invoice_id_seq_key%', format('12: plan %s', v_txt);
  raise notice '12 ok';

  -- ── 12b. instalment rows are read only for an invoice with a plan ──
  -- Rows the writers never leave behind (they clear them with the plan), put
  -- here by hand: without plan_count they are not read.
  v_inv := (select id from public.invoices where invoice_number = 'DOS-0013' and parent_invoice_id is null);
  insert into public.invoice_instalments (invoice_id, seq, due_date, amount, amount_rsd, amount_eur)
  values (v_inv, 1, v_first, 40.00, 4000.00, 40.00), (v_inv, 2, v_eom + 40, 40.00, 4000.00, 40.00);
  v_r := pg_temp.due_row(v_inv);
  assert not (v_r ->> 'has_plan')::boolean and v_r ->> 'plan_instalments' is null and (v_r ->> 'due_now')::numeric = 80.00
     and (v_r ->> 'next_due_date')::date = v_first, format('12b: %s', v_r);
  delete from public.invoice_instalments where invoice_id = v_inv;
  raise notice '12b ok';

  -- ── 13. the month-end and today boundaries, from current_date ──
  -- Instalment 1 due on the last day of this month: in due_now, `due`.
  v_inv := pg_temp.due_bill(v_co, v_pt[18], 'DOS-0018', v_eom, 100.00);
  perform pg_temp.due_plan(v_inv, 2, v_eom, extract(day from v_eom)::int);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 50.00 and (v_r ->> 'due_now_eur')::numeric = 50.00
     and (v_r ->> 'due_now_rsd')::numeric = 5000.00
     and (v_r ->> 'next_due_date')::date = v_eom and pg_temp.due_inst(v_inv, 1) ->> 'status' = 'due'
     and pg_temp.due_inst(v_inv, 2) ->> 'status' = 'upcoming',
    format('13 eom: %s', v_r);
  -- Instalment 1 due the day after: nothing due now, `upcoming`.
  v_inv := pg_temp.due_bill(v_co, v_pt[19], 'DOS-0019', v_eom + 1, 100.00);
  perform pg_temp.due_plan(v_inv, 2, v_eom + 1, 1);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 0 and (v_r ->> 'due_now_eur')::numeric = 0 and (v_r ->> 'due_now_rsd')::numeric = 0
     and (v_r ->> 'next_due_date')::date = v_eom + 1 and pg_temp.due_inst(v_inv, 1) ->> 'status' = 'upcoming',
    format('13 eom+1: %s', v_r);
  -- Instalment 1 due today: `due`, in due_now.
  v_inv := pg_temp.due_bill(v_co, v_pt[20], 'DOS-0020', current_date, 100.00);
  perform pg_temp.due_plan(v_inv, 2, current_date, extract(day from current_date)::int);
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 50.00 and (v_r ->> 'due_now_eur')::numeric = 50.00
     and (v_r ->> 'due_now_rsd')::numeric = 5000.00 and (v_r ->> 'next_due_date')::date = current_date
     and pg_temp.due_inst(v_inv, 1) ->> 'status' = 'due', format('13 today: %s', v_r);
  -- Three instalments of 100.00 due two months ago, a month ago and today,
  -- 99.99 paid: #1 is left 0.01 (paid), #2 is overdue, #3 is due today.
  v_inv := pg_temp.due_bill(v_co, v_pt[20], 'DOS-0020B', (current_date - interval '2 months')::date, 300.00);
  perform pg_temp.due_plan(v_inv, 3, (current_date - interval '2 months')::date, extract(day from current_date)::int);
  perform pg_temp.due_pay(v_inv, 99.99, current_date);
  assert (pg_temp.due_inst(v_inv, 3) ->> 'due_date')::date = current_date
     and (pg_temp.due_inst(v_inv, 1) ->> 'open')::numeric = 0.01 and pg_temp.due_inst(v_inv, 1) ->> 'status' = 'paid'
     and pg_temp.due_inst(v_inv, 2) ->> 'status' = 'overdue' and pg_temp.due_inst(v_inv, 3) ->> 'status' = 'due',
    format('13 past due: %s', pg_temp.due_row(v_inv) -> 'plan_instalments');
  v_r := pg_temp.due_row(v_inv);
  assert (v_r ->> 'due_now')::numeric = 200.00 and (v_r ->> 'due_now_eur')::numeric = 200.00
     and (v_r ->> 'due_now_rsd')::numeric = 20000.00
     and (v_r ->> 'next_due_date')::date = (pg_temp.due_inst(v_inv, 2) ->> 'due_date')::date,
    format('13 past due: %s / %s / %s next %s', v_r ->> 'due_now', v_r ->> 'due_now_rsd', v_r ->> 'due_now_eur',
           v_r ->> 'next_due_date');
  perform pg_temp.due_commit_checks();
  raise notice '13 ok';

  perform pg_temp.due_commit_checks();
  perform pg_temp.due_as(null);
  raise notice 'ALL TESTS PASSED';
end $$;
