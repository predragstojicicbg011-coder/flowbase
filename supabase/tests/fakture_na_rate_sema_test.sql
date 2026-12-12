-- Tests for 20261212090000_trosak_se_rasporedjuje_a_racun_placa_na_rate.sql
-- (FlowBase's port of Mintflow's instalment_invoices_schema_test.sql).
--
-- Run in ONE transaction that is rolled back, on a database that has the
-- migration applied:
--   begin; \i supabase/tests/fakture_na_rate_sema_test.sql; rollback;
-- Safe on a live database: fixtures only, all invented (companies "Test rate
-- (TEST-RATE)" and "Test rate druga (TEST-RATE)", partner "Probni dobavljač
-- licenci", an administrator, an assistant, and a manager of the other
-- company), always rolled back. Run as the database owner: the RLS probes
-- switch to `authenticated` with a person's claims, so the policies apply as
-- they do from the browser. Ends with ALL TESTS PASSED.
--
-- Money: EUR invoices at 100 dinars a euro, so amount_eur = amount and
-- amount_rsd = 100 x amount.

\set ON_ERROR_STOP on

create or replace function pg_temp.ins_as(p_who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_who::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_who is null then '' else jsonb_build_object('sub', p_who, 'role', 'authenticated')::text end, true);
end $$;

do $$
declare
  v_co    uuid := 'c0000000-0000-4000-8000-0000000071a1';
  v_co2   uuid := 'c0000000-0000-4000-8000-0000000071a2';
  v_admin uuid := 'a0000000-0000-4000-8000-0000000071a1';
  v_asst  uuid := 'a0000000-0000-4000-8000-0000000071a2';
  v_mgr   uuid := 'a0000000-0000-4000-8000-0000000071a3';
  v_pt    uuid;
  v_par   uuid;
  v_kid   uuid;
  v_plan  uuid;
  v_plan2 uuid;
  v_chk   uuid;
  v_s2    uuid;
  v_n     bigint;
  v_state text;
  v_msg   text;
  v_day   date := date_trunc('month', current_date)::date + 4;
begin
  insert into public.companies (id, name, country, currency) values
    (v_co, 'Test rate (TEST-RATE)', 'Srbija', 'RSD'), (v_co2, 'Test rate druga (TEST-RATE)', 'Srbija', 'RSD');
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values (v_admin, 'rate-admin@example.invalid'), (v_asst, 'rate-asst@example.invalid'),
                 (v_mgr, 'rate-mgr@example.invalid')) as x(id, email);
  insert into public.profiles (id, full_name, email, role, company_access) values
    (v_admin, 'Test administrator', 'rate-admin@example.invalid', 'administrator', '{}'),
    (v_asst, 'Test asistent', 'rate-asst@example.invalid', 'administrative_assistant', array[v_co::text]),
    (v_mgr, 'Test menadžer', 'rate-mgr@example.invalid', 'manager', array[v_co2::text]);
  insert into public.partners (name) values ('Probni dobavljač licenci') returning id into v_pt;

  -- Every write below is audited as the administrator.
  perform pg_temp.ins_as(v_admin);
  -- From 20261212100000 on, the spread and plan columns are written only
  -- with this transaction-local flag on (invoices_spread_writer_only); this
  -- test writes them by hand to probe 20261212090000's checks, so it raises it.
  perform set_config('flowbase.spread_writer', 'on', true);

  -- ── 1. children share the parent's number ──
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, spread_months, spread_start)
  values (v_co, v_pt, 'RATE-2027-0001', v_day, v_day, 'expense', 'EUR', 1200.00, 100, 120000.00, 100, 1200.00, false,
          2, date_trunc('month', v_day)::date)
  returning id into v_par;
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, cf_type, cf_frequency, parent_invoice_id)
  values (v_co, v_pt, 'RATE-2027-0001', v_day, v_day, 'expense', 'EUR', 600.00, 100, 60000.00, 100, 600.00, true,
          'recurring', 'monthly', v_par),
         (v_co, v_pt, 'RATE-2027-0001', (v_day + interval '1 month')::date, (v_day + interval '1 month')::date,
          'expense', 'EUR', 600.00, 100, 60000.00, 100, 600.00, true, 'recurring', 'monthly', v_par);
  assert (select count(*) from public.invoices where parent_invoice_id = v_par and deleted_at is null) = 2,
    '1: both children booked under the parent''s number';
  select id into v_kid from public.invoices where parent_invoice_id = v_par order by invoice_date limit 1;

  v_state := null; v_msg := null;
  begin
    insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, amount_eur)
    values (v_co, v_pt, 'RATE-2027-0001', v_day, 'expense', 'EUR', 10.00, 1000.00, 10.00);
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23505', format('1: a second top-level bill with that number [%s] %s', v_state, v_msg);
  assert v_msg like '%Isti dokument se ne knjiži dva puta.%', format('1: the supplier rule''s own message: %s', v_msg);

  -- A child that stops being a child is checked like any top-level bill.
  v_state := null; v_msg := null;
  begin
    update public.invoices set parent_invoice_id = null where id = v_kid;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23505', format('1: a child turned top-level [%s] %s', v_state, v_msg);

  -- The payroll payable's children (FlowBase's own parents) were never refused
  -- by number: they carry no number. A child with a number of another
  -- supplier's bill is not compared either.
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, amount_eur)
  values (v_co, v_pt, 'RATE-2027-0099', v_day, 'expense', 'EUR', 10.00, 1000.00, 10.00);
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, amount_eur,
                               parent_invoice_id)
  values (v_co, v_pt, 'RATE-2027-0099', v_day, 'expense', 'EUR', 10.00, 1000.00, 10.00, v_par);
  raise notice '1 ok';

  -- ── 2. instalments must add up ──
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, plan_count, plan_first_due, plan_day)
  values (v_co, v_pt, 'RATE-2027-0002', v_day, v_day, 'expense', 'EUR', 1000.00, 100, 100000.00, 100, 1000.00,
          2, v_day, extract(day from v_day)::int)
  returning id into v_plan;
  insert into public.invoice_instalments (invoice_id, seq, due_date, amount, amount_rsd, amount_eur) values
    (v_plan, 1, v_day, 500.00, 50000.00, 500.00),
    (v_plan, 2, (v_day + interval '1 month')::date, 500.00, 50000.00, 500.00);
  select id into v_s2 from public.invoice_instalments where invoice_id = v_plan and seq = 2;
  set constraints all immediate;
  set constraints all deferred;

  v_state := null; v_msg := null;
  begin
    update public.invoice_instalments set amount = 499.98 where id = v_s2;
    set constraints all immediate;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  set constraints all deferred;
  assert v_msg like 'PLAN_SUM:%', format('2: 500.00 / 499.98 [%s] %s', v_state, v_msg);
  assert v_state = '23514', format('2: PLAN_SUM is a check violation [%s]', v_state);
  assert v_msg like '%999.98%' and v_msg like '%1000.00%', format('2: the message names both figures: %s', v_msg);

  update public.invoice_instalments set amount = 499.99 where id = v_s2;
  set constraints all immediate;   -- within a cent: passes
  set constraints all deferred;

  -- Taking one instalment away leaves the plan short; taking both away leaves no plan.
  v_state := null; v_msg := null;
  begin
    delete from public.invoice_instalments where id = v_s2;
    set constraints all immediate;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  set constraints all deferred;
  assert v_msg like 'PLAN_SUM:%', format('2: one instalment deleted [%s] %s', v_state, v_msg);
  raise notice '2 ok';

  -- ── 3. amount change re-checks the plan ──
  -- From 20261212100000 on, `invoices_plan_follow` cuts the instalments again
  -- whenever a planned bill's amount changes, so the sum can only disagree if
  -- that trigger does not run. It is switched off here, inside this
  -- rolled-back transaction, so this still proves the backstop A wrote.
  if exists (select 1 from pg_trigger where tgrelid = 'public.invoices'::regclass and tgname = 'invoices_plan_follow') then
    execute 'alter table public.invoices disable trigger invoices_plan_follow';
  end if;
  v_state := null; v_msg := null;
  begin
    update public.invoices set amount = 1100.00 where id = v_plan;
    set constraints all immediate;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  set constraints all deferred;
  if exists (select 1 from pg_trigger where tgrelid = 'public.invoices'::regclass and tgname = 'invoices_plan_follow') then
    execute 'alter table public.invoices enable trigger invoices_plan_follow';
  end if;
  assert v_msg like 'PLAN_SUM:%', format('3: amount 1100.00 over a 999.99 plan [%s] %s', v_state, v_msg);
  assert (select amount from public.invoices where id = v_plan) = 1000.00, '3: the amount change was undone';
  raise notice '3 ok';

  -- ── 4. column checks ──
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, amount_eur)
  values (v_co, v_pt, 'RATE-2027-0003', v_day, 'expense', 'EUR', 240.00, 24000.00, 240.00)
  returning id into v_chk;

  v_state := null; v_msg := null;
  begin
    update public.invoices set spread_months = 1, spread_start = date_trunc('month', v_day)::date where id = v_chk;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514', format('4: spread_months = 1 [%s] %s', v_state, v_msg);

  v_state := null; v_msg := null;
  begin
    update public.invoices set spread_months = 12, spread_start = '2027-01-15' where id = v_chk;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514', format('4: spread_start mid-month [%s] %s', v_state, v_msg);

  v_state := null; v_msg := null;
  begin
    update public.invoices set spread_months = 12, spread_start = null where id = v_chk;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514', format('4: spread_months without spread_start [%s] %s', v_state, v_msg);

  v_state := null; v_msg := null;
  begin
    update public.invoices set spread_months = 121, spread_start = '2027-01-01' where id = v_chk;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514', format('4: spread_months = 121 [%s] %s', v_state, v_msg);

  v_state := null; v_msg := null;
  begin
    update public.invoices set plan_count = 12, plan_first_due = v_day, plan_day = 32 where id = v_chk;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514', format('4: plan_day = 32 [%s] %s', v_state, v_msg);

  v_state := null; v_msg := null;
  begin
    update public.invoices set plan_count = 1, plan_first_due = v_day, plan_day = 1 where id = v_chk;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514', format('4: plan_count = 1 [%s] %s', v_state, v_msg);

  v_state := null; v_msg := null;
  begin
    update public.invoices set plan_count = 12, plan_first_due = v_day, plan_day = null where id = v_chk;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514', format('4: two of the three plan columns [%s] %s', v_state, v_msg);

  -- An instalment's seq starts at 1.
  v_state := null; v_msg := null;
  begin
    insert into public.invoice_instalments (invoice_id, seq, due_date, amount) values (v_chk, 0, v_day, 1.00);
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514', format('4: seq 0 [%s] %s', v_state, v_msg);

  -- And the widest legal settings are accepted.
  update public.invoices
     set spread_months = 120, spread_start = '2027-01-01', plan_count = 120, plan_first_due = '2027-01-31', plan_day = 31
   where id = v_chk;
  raise notice '4 ok';

  -- ── 5. rls ──
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, plan_count, plan_first_due, plan_day)
  values (v_co, v_pt, 'RATE-2027-0004', v_day, v_day, 'expense', 'EUR', 300.00, 100, 30000.00, 100, 300.00,
          3, v_day, extract(day from v_day)::int)
  returning id into v_plan2;
  insert into public.invoice_instalments (invoice_id, seq, due_date, amount, amount_rsd, amount_eur) values
    (v_plan2, 1, v_day, 100.00, 10000.00, 100.00),
    (v_plan2, 2, (v_day + interval '1 month')::date, 100.00, 10000.00, 100.00),
    (v_plan2, 3, (v_day + interval '2 months')::date, 100.00, 10000.00, 100.00);
  set constraints all immediate;
  set constraints all deferred;

  -- The manager of another company sees none of them; the assistant of this one sees all five.
  perform pg_temp.ins_as(v_mgr);
  execute 'set local role authenticated';
  select count(*) into v_n from public.invoice_instalments where invoice_id in (v_plan, v_plan2);
  execute 'reset role';
  assert v_n = 0, format('5: the manager of another company sees %s instalments', v_n);

  perform pg_temp.ins_as(v_asst);
  execute 'set local role authenticated';
  select count(*) into v_n from public.invoice_instalments where invoice_id in (v_plan, v_plan2);
  execute 'reset role';
  assert v_n = 5, format('5: the assistant sees %s instalments, not 5', v_n);

  -- Nobody signed in, and anon, see nothing.
  perform pg_temp.ins_as(null);
  execute 'set local role authenticated';
  select count(*) into v_n from public.invoice_instalments where invoice_id in (v_plan, v_plan2);
  execute 'reset role';
  assert v_n = 0, format('5: a caller who is no member sees %s instalments', v_n);
  v_state := null; v_msg := null;
  execute 'set local role anon';
  begin
    select count(*) into v_n from public.invoice_instalments;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  execute 'reset role';
  assert v_state = '42501', format('5: anon reading [%s] %s', v_state, v_msg);

  -- The manager may not add one, even to an invoice he cannot see.
  perform pg_temp.ins_as(v_mgr);
  v_state := null; v_msg := null;
  execute 'set local role authenticated';
  begin
    insert into public.invoice_instalments (invoice_id, seq, due_date, amount) values (v_plan2, 9, v_day, 0.00);
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  execute 'reset role';
  assert v_state = '42501', format('5: a manager inserting [%s] %s', v_state, v_msg);

  -- The assistant may insert; the sum is deferred, and it is checked at commit.
  perform pg_temp.ins_as(v_asst);
  v_state := null; v_msg := null;
  execute 'set local role authenticated';
  begin
    insert into public.invoice_instalments (invoice_id, seq, due_date, amount, amount_rsd, amount_eur)
    values (v_plan2, 4, (v_day + interval '3 months')::date, 50.00, 5000.00, 50.00);
    get diagnostics v_n = row_count;
    assert v_n = 1, format('5: the assistant inserted %s rows', v_n);
    set constraints all immediate;
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  set constraints all deferred;
  execute 'reset role';
  assert v_msg like 'PLAN_SUM:%', format('5: the assistant''s unbalanced insert at commit [%s] %s', v_state, v_msg);

  -- The assistant may move a date, and may not delete.
  execute 'set local role authenticated';
  update public.invoice_instalments set due_date = due_date + 1 where invoice_id = v_plan2;
  get diagnostics v_n = row_count;
  execute 'reset role';
  assert v_n = 3, format('5: the assistant updated %s rows, not 3', v_n);

  execute 'set local role authenticated';
  delete from public.invoice_instalments where invoice_id = v_plan2;
  get diagnostics v_n = row_count;
  execute 'reset role';
  assert v_n = 0, format('5: the assistant deleted %s rows', v_n);

  -- The administrator may delete the whole plan, and no plan has nothing to balance.
  perform pg_temp.ins_as(v_admin);
  execute 'set local role authenticated';
  delete from public.invoice_instalments where invoice_id = v_plan2;
  get diagnostics v_n = row_count;
  execute 'reset role';
  assert v_n = 3, format('5: the administrator deleted %s rows, not 3', v_n);
  set constraints all immediate;
  set constraints all deferred;

  -- Deleting the invoice for good takes its instalments with it.
  delete from public.invoices where id = v_plan;
  assert not exists (select 1 from public.invoice_instalments where invoice_id = v_plan), '5: instalments outlived their invoice';
  set constraints all immediate;
  set constraints all deferred;
  raise notice '5 ok';

  -- ── 6. both lists of muted payments are indexed (a payment is looked up on each) ──
  assert (select pg_get_indexdef(i.indexrelid) like '%USING gin (spread_muted_tx_ids)%WHERE (spread_muted_tx_ids IS NOT NULL)%'
            from pg_index i where i.indexrelid = to_regclass('public.invoices_spread_muted_tx_idx')),
    '6: invoices_spread_muted_tx_idx is not a partial gin index on spread_muted_tx_ids';
  assert (select pg_get_indexdef(i.indexrelid) like '%USING gin (spread_later_muted_tx_ids)%WHERE (spread_later_muted_tx_ids IS NOT NULL)%'
            from pg_index i where i.indexrelid = to_regclass('public.invoices_spread_later_muted_tx_idx')),
    '6: invoices_spread_later_muted_tx_idx is not a partial gin index on spread_later_muted_tx_ids';
  raise notice '6 ok';

  perform pg_temp.ins_as(null);
  perform set_config('flowbase.spread_writer', '', true);
  raise notice 'ALL TESTS PASSED';
end $$;
