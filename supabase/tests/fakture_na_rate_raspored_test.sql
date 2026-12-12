-- Tests for 20261212100000_raspored_i_plan_se_pisu_na_jednom_mestu.sql
-- (FlowBase's port of Mintflow's instalment_invoices_spread_test.sql, sections
-- 0-22, with section 23 for FlowBase's own delete_invoice_cascade and section
-- 24 for the type lock, SPREAD_TYPE_LOCKED).
--
-- Run in ONE transaction that is rolled back, on a database that has the
-- migrations applied:
--   begin; \i supabase/tests/fakture_na_rate_raspored_test.sql; rollback;
-- Safe on a live database: fixtures only, all invented (companies "Test
-- raspored (TEST-RAS)" and "Test raspored druga (TEST-RAS)", partners
-- "Probni dobavljač NN", an administrator, an assistant, a manager, and an
-- assistant of the other company), always rolled back. Run as the database
-- owner: every call of a function a client calls switches to `authenticated`
-- with a person's claims, so the grants and the function's own checks apply
-- as they do from the browser. Every sum is asserted with `=` on
-- numeric(18,2), never with a tolerance. Ends with ALL TESTS PASSED.
--
-- Money: unless a case says otherwise, EUR invoices and payments at 100
-- dinars a euro, so amount_eur = amount and amount_rsd = 100 x amount, and
-- spr_pl() checks BOTH books of every P&L total it returns: the dinars are
-- exactly 100 x the euros, and the euros exactly the invoice currency.
--
-- Payroll: FlowBase marks a payroll row by listing it in
-- payroll_postings.created_invoice_ids (there is no payroll_posting_id).

\set ON_ERROR_STOP on

create or replace function pg_temp.spr_as(p_who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_who::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_who is null then '' else jsonb_build_object('sub', p_who, 'role', 'authenticated')::text end, true);
end $$;

-- A top-level supplier bill with both books given.
create or replace function pg_temp.spr_bill_b(p_co uuid, p_pt uuid, p_no text, p_date date, p_cur text,
                                              p_amt numeric, p_rsd numeric, p_eur numeric, p_pl boolean default true)
returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category,
                               pl_subcategory, department, expense_description, cf_type, cf_frequency, note)
  values (p_co, p_pt, p_no, p_date, p_date, 'expense', p_cur, p_amt,
          case when p_rsd is null or p_amt = 0 then null else round(p_rsd / p_amt, 6) end, p_rsd,
          case when p_rsd is null or p_eur is null or p_eur = 0 then null else round(p_rsd / p_eur, 6) end, p_eur,
          p_pl, 'Kategorija A', 'A1', 'Razvoj', 'Probna licenca', 'one_time', null, 'probna napomena')
  returning id into v;
  return v;
end $$;

-- A top-level supplier bill in EUR at 100 dinars a euro, P&L on by default.
create or replace function pg_temp.spr_bill(p_co uuid, p_pt uuid, p_no text, p_date date, p_amt numeric,
                                            p_pl boolean default true)
returns uuid language sql as $$
  select pg_temp.spr_bill_b(p_co, p_pt, p_no, p_date, 'EUR', p_amt, p_amt * 100, p_amt, p_pl);
$$;

-- A Direct payment carrying its own P&L, EUR at 100.
create or replace function pg_temp.spr_tx(p_co uuid, p_pt uuid, p_date date, p_amt numeric, p_pl boolean default true)
returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category)
  values (p_co, p_pt, p_date, 'direct', 'expense', 'EUR', p_amt, 100, p_amt * 100, 100, p_amt, p_pl, 'Kategorija A')
  returning id into v;
  return v;
end $$;

create or replace function pg_temp.spr_link(p_inv uuid, p_tx uuid, p_amt numeric) returns void language sql as $$
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
  values (p_inv, p_tx, p_amt, p_amt * 100, p_amt);
$$;

-- The two callable functions, as the person whose claims are set, through `authenticated`.
create or replace function pg_temp.spr_spread(p_inv uuid, p_m int, p_start date) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  r := public.set_invoice_spread(p_inv, p_m, p_start);
  execute 'reset role';
  return r;
end $$;

create or replace function pg_temp.spr_plan(p_inv uuid, p_n int, p_first date, p_day int) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  r := public.set_invoice_plan(p_inv, p_n, p_first, p_day);
  execute 'reset role';
  return r;
end $$;

-- Runs one statement as `authenticated`; returns 'none', or the sqlstate and message it raised.
create or replace function pg_temp.spr_try(p_sql text) returns text language plpgsql as $$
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

create or replace function pg_temp.spr_kids(p_inv uuid) returns bigint language sql as $$
  select count(*) from public.invoices where parent_invoice_id = p_inv and deleted_at is null;
$$;

create or replace function pg_temp.spr_kids_all(p_inv uuid) returns bigint language sql as $$
  select count(*) from public.invoices where parent_invoice_id = p_inv;
$$;

-- A partner's P&L in euros, after checking that the books agree: the dinars
-- are 100 x the euros and the euros are the invoice currency, to the cent.
create or replace function pg_temp.spr_pl(p_pt uuid) returns numeric language plpgsql as $$
declare v_amt numeric; v_rsd numeric; v_eur numeric;
begin
  select coalesce(sum(amount), 0), coalesce(sum(amount_rsd), 0), coalesce(sum(amount_eur), 0)
    into v_amt, v_rsd, v_eur
    from public.v_pl_entries where partner_id = p_pt;
  if v_rsd <> 100 * v_eur or v_amt <> v_eur then
    raise exception 'spr_pl: the books disagree for partner %: amount %, RSD %, EUR %', p_pt, v_amt, v_rsd, v_eur;
  end if;
  return v_eur;
end $$;

-- The deferred sums (pl_splits_balance, invoice_instalments_balance) run now.
create or replace function pg_temp.spr_commit_checks() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end $$;

do $$
declare
  v_co    uuid := 'c0000000-0000-4000-8000-0000000072b1';
  v_co2   uuid := 'c0000000-0000-4000-8000-0000000072b2';
  v_admin uuid := 'a0000000-0000-4000-8000-0000000072b1';
  v_asst  uuid := 'a0000000-0000-4000-8000-0000000072b2';
  v_mgr   uuid := 'a0000000-0000-4000-8000-0000000072b3';
  v_out   uuid := 'a0000000-0000-4000-8000-0000000072b4';
  v_pt    uuid[];
  v_inv   uuid;
  v_inv2  uuid;
  v_a     uuid;
  v_b     uuid;
  v_t     uuid;
  v_t2    uuid;
  v_kid   uuid;
  v_r     jsonb;
  v_msg   text;
  v_n     bigint;
  v_num   numeric;
  v_amts  numeric[];
  v_dates date[];
  v_txt   text[];
  v_gain  uuid;
  v_g     numeric;
  i       int;
begin
  insert into public.companies (id, name, country, currency) values
    (v_co, 'Test raspored (TEST-RAS)', 'Srbija', 'RSD'), (v_co2, 'Test raspored druga (TEST-RAS)', 'Srbija', 'RSD');
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values (v_admin, 'ras-admin@example.invalid'), (v_asst, 'ras-asst@example.invalid'),
                 (v_mgr, 'ras-mgr@example.invalid'), (v_out, 'ras-out@example.invalid')) as x(id, email);
  insert into public.profiles (id, full_name, email, role, company_access) values
    (v_admin, 'Test administrator', 'ras-admin@example.invalid', 'administrator', '{}'),
    (v_asst, 'Test asistent', 'ras-asst@example.invalid', 'administrative_assistant', array[v_co::text]),
    (v_mgr, 'Test menadžer', 'ras-mgr@example.invalid', 'manager', array[v_co::text, v_co2::text]),
    (v_out, 'Test asistent druge firme', 'ras-out@example.invalid', 'administrative_assistant', array[v_co2::text]);
  for i in 1..32 loop
    insert into public.partners (name) values (format('Probni dobavljač %s', lpad(i::text, 2, '0'))) returning id into v_inv;
    v_pt := v_pt || v_inv;
  end loop;

  perform pg_temp.spr_as(v_admin);

  -- ── 0. the shares ──
  assert public.spread_split(1000.00, 12) = array_fill(83.33::numeric, array[11]) || 83.37::numeric,
    format('0: 1000.00/12 = %s', public.spread_split(1000.00, 12));
  assert public.spread_split(100.00, 3) = array[33.33, 33.33, 33.34]::numeric[],
    format('0: 100.00/3 = %s', public.spread_split(100.00, 3));
  assert public.spread_split(-1000.00, 12) = array_fill(-83.33::numeric, array[11]) || -83.37::numeric,
    format('0: -1000.00/12 = %s', public.spread_split(-1000.00, 12));
  assert public.spread_split(0.05, 2) = array[0.03, 0.02]::numeric[],
    format('0: 0.05/2 = %s', public.spread_split(0.05, 2));
  assert public.spread_split(1404.71, 12) = array_fill(117.06::numeric, array[11]) || 117.05::numeric,
    format('0: 1404.71/12 = %s', public.spread_split(1404.71, 12));
  assert public.spread_split(null, 12) is null, '0: a null total has null shares';
  raise notice '0 ok';

  -- ── 1. spread shares to the cent, in all three columns (as the assistant) ──
  perform pg_temp.spr_as(v_asst);
  v_inv := pg_temp.spr_bill(v_co, v_pt[1], 'SPR-0001', '2027-01-31', 1000.00);
  v_r := pg_temp.spr_spread(v_inv, 12, '2027-01-01');
  assert (v_r ->> 'children')::int = 12, format('1: result %s', v_r);
  assert (v_r ->> 'restored')::boolean = false and jsonb_array_length(v_r -> 'muted') = 0, format('1: result %s', v_r);
  assert pg_temp.spr_kids(v_inv) = 12, format('1: %s live children', pg_temp.spr_kids(v_inv));
  select array_agg(amount order by invoice_date), array_agg(invoice_date order by invoice_date)
    into v_amts, v_dates from public.invoices where parent_invoice_id = v_inv and deleted_at is null;
  assert v_amts = array_fill(83.33::numeric, array[11]) || 83.37::numeric, format('1: amounts %s', v_amts);
  select array_agg(amount_rsd order by invoice_date) into v_amts from public.invoices where parent_invoice_id = v_inv;
  assert v_amts = array_fill(8333.33::numeric, array[11]) || 8333.37::numeric, format('1: amount_rsd %s', v_amts);
  select array_agg(amount_eur order by invoice_date) into v_amts from public.invoices where parent_invoice_id = v_inv;
  assert v_amts = array_fill(83.33::numeric, array[11]) || 83.37::numeric, format('1: amount_eur %s', v_amts);
  assert (select sum(amount) from public.invoices where parent_invoice_id = v_inv) = 1000.00, '1: amounts sum';
  assert (select sum(amount_rsd) from public.invoices where parent_invoice_id = v_inv) = 100000.00, '1: amount_rsd sum';
  assert (select sum(amount_eur) from public.invoices where parent_invoice_id = v_inv) = 1000.00, '1: amount_eur sum';
  assert v_dates = array['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30',
                         '2027-07-31', '2027-08-31', '2027-09-30', '2027-10-31', '2027-11-30', '2027-12-31']::date[],
    format('1: dates %s', v_dates);
  assert not exists (select 1 from public.invoices where parent_invoice_id = v_inv
                      and (due_date is distinct from invoice_date or cf_type is distinct from 'recurring'
                           or cf_frequency is distinct from 'monthly' or pl_impact is distinct from true
                           or type <> 'expense' or document_type <> 'invoice' or status <> 'unpaid'
                           or invoice_number is distinct from 'SPR-0001' or company_id <> v_co
                           or partner_id <> v_pt[1] or currency <> 'EUR' or pl_category is distinct from 'Kategorija A'
                           or pl_subcategory is distinct from 'A1' or department is distinct from 'Razvoj'
                           or expense_description is distinct from 'Probna licenca'
                           or exchange_rate is distinct from 100 or eur_rate is distinct from 100
                           or note is distinct from 'probna napomena' or spread_months is not null or plan_count is not null)),
    '1: a child that does not carry the parent''s columns, or is not a recurring monthly P&L row';
  assert (select pl_impact from public.invoices where id = v_inv) = false, '1: the parent still carries P&L';
  select count(*), count(distinct date_trunc('month', pl_date)), sum(amount) into v_n, i, v_num
    from public.v_pl_entries where company_id = v_co and partner_id = v_pt[1];
  assert v_n = 12 and i = 12 and v_num = 1000.00, format('1: v_pl_entries %s rows in %s months, %s', v_n, i, v_num);
  assert pg_temp.spr_pl(v_pt[1]) = 1000.00, '1: both books in v_pl_entries';
  assert not exists (select 1 from public.v_pl_entries where id = v_inv), '1: the parent is in v_pl_entries';
  perform pg_temp.spr_commit_checks();
  raise notice '1 ok';

  perform pg_temp.spr_as(v_admin);

  -- ── 2. leap February ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[2], 'SPR-0002', '2027-12-30', 100.00);
  perform pg_temp.spr_spread(v_inv2, 2, '2028-01-01');
  select array_agg(invoice_date order by invoice_date) into v_dates from public.invoices where parent_invoice_id = v_inv2;
  assert v_dates = array['2028-01-30', '2028-02-29']::date[], format('2: dates %s', v_dates);
  raise notice '2 ok';

  -- ── 3. each book split separately ──
  -- A USD bill: the invoice currency, the dinars and the euros are each cut
  -- on their own, and each adds up.
  v_inv2 := pg_temp.spr_bill_b(v_co, v_pt[3], 'SPR-0003', '2027-01-15', 'USD', 1200.00, 140471.13, 1404.71);
  perform pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  select array_agg(amount_eur order by invoice_date), sum(amount_eur) into v_amts, v_num
    from public.invoices where parent_invoice_id = v_inv2;
  assert v_amts = array_fill(117.06::numeric, array[11]) || 117.05::numeric, format('3: amount_eur %s', v_amts);
  assert v_num = 1404.71, format('3: eur sum %s', v_num);
  select array_agg(amount_rsd order by invoice_date), sum(amount_rsd) into v_amts, v_num
    from public.invoices where parent_invoice_id = v_inv2;
  assert v_amts = array_fill(11705.93::numeric, array[11]) || 11705.90::numeric, format('3: amount_rsd %s', v_amts);
  assert v_num = 140471.13, format('3: rsd sum %s', v_num);
  assert (select bool_and(amount = 100.00 and currency = 'USD') from public.invoices where parent_invoice_id = v_inv2),
    '3: each child is 100.00 USD';
  select array[sum(amount), sum(amount_rsd), sum(amount_eur)] into v_amts
    from public.v_pl_entries where partner_id = v_pt[3];
  assert v_amts = array[1200.00, 140471.13, 1404.71]::numeric[], format('3: v_pl_entries %s', v_amts);
  raise notice '3 ok';

  -- ── 4. refund spreads negative ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[4], 'SPR-0004', '2027-01-10', -1000.00);
  perform pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  select array_agg(amount order by invoice_date), sum(amount) into v_amts, v_num
    from public.invoices where parent_invoice_id = v_inv2;
  assert v_amts = array_fill(-83.33::numeric, array[11]) || -83.37::numeric, format('4: amounts %s', v_amts);
  assert v_num = -1000.00, format('4: sum %s', v_num);
  assert (select sum(amount_rsd) from public.invoices where parent_invoice_id = v_inv2) = -100000.00, '4: rsd sum';
  assert (select sum(amount_eur) from public.invoices where parent_invoice_id = v_inv2) = -1000.00, '4: eur sum';
  assert pg_temp.spr_pl(v_pt[4]) = -1000.00, '4: P&L';
  raise notice '4 ok';

  -- ── 5. split lines scale, in all three columns ──
  v_a := pg_temp.spr_bill(v_co, v_pt[5], 'SPR-0005', '2027-03-05', 1000.00);
  insert into public.pl_splits (source, source_id, amount, amount_rsd, amount_eur, pl_category, pl_subcategory, department,
                                expense_description, cf_type, note, sort_order) values
    ('invoice', v_a, 600.00, 60000.00, 600.00, 'Kategorija A', 'A1', 'Razvoj', 'red A', 'one_time', 'napomena A', 0),
    ('invoice', v_a, 400.00, 40000.00, 400.00, 'Kategorija B', 'B1', 'Prodaja', 'red B', 'one_time', 'napomena B', 1);
  perform pg_temp.spr_spread(v_a, 3, '2027-03-01');
  select array_agg(x order by d) into v_txt from (
    select c.invoice_date as d,
           string_agg(s.amount::text || '/' || s.amount_rsd::text || '/' || s.amount_eur::text, ',' order by s.sort_order) as x
      from public.invoices c join public.pl_splits s on s.source = 'invoice' and s.source_id = c.id
     where c.parent_invoice_id = v_a group by c.id, c.invoice_date) q;
  assert v_txt = array['200.00/20000.00/200.00,133.33/13333.33/133.33',
                       '200.00/20000.00/200.00,133.33/13333.33/133.33',
                       '200.00/20000.00/200.00,133.34/13333.34/133.34'],
    format('5: child lines %s', v_txt);
  select array_agg(c || '=' || s order by c) into v_txt from (
    select pl_category as c, sum(amount)::text || '/' || sum(amount_rsd)::text || '/' || sum(amount_eur)::text as s
      from public.v_pl_entries where partner_id = v_pt[5] group by 1) q;
  assert v_txt = array['Kategorija A=600.00/60000.00/600.00', 'Kategorija B=400.00/40000.00/400.00'], format('5: by category %s', v_txt);
  assert not exists (select 1 from public.pl_splits s join public.invoices c on c.id = s.source_id
                      where c.parent_invoice_id = v_a and s.cf_type is not null), '5: a child line keeps a cf_type';
  assert (select bool_and(cf_type = 'recurring') from public.v_pl_entries where partner_id = v_pt[5]),
    '5: a child line does not read recurring through its child';
  assert not exists (select 1 from public.pl_splits s join public.invoices c on c.id = s.source_id
                      where c.parent_invoice_id = v_a
                        and not exists (select 1 from public.pl_splits p
                                         where p.source = 'invoice' and p.source_id = v_a
                                           and p.sort_order = s.sort_order and p.pl_category = s.pl_category
                                           and p.pl_subcategory = s.pl_subcategory and p.department = s.department
                                           and p.expense_description = s.expense_description and p.note = s.note)),
    '5: a child line that does not copy its parent line';
  perform pg_temp.spr_commit_checks();

  -- 5b. Lines with no figure in a book: each is scaled on its own, and that
  -- book stays null on the child lines (v_pl_entries then reads it as before).
  v_b := pg_temp.spr_bill(v_co, v_pt[26], 'SPR-0005B', '2027-03-05', 1000.00);
  insert into public.pl_splits (source, source_id, amount, amount_rsd, amount_eur, pl_category, sort_order) values
    ('invoice', v_b, 600.00, 60000.00, null, 'Kategorija A', 0),
    ('invoice', v_b, 400.00, 40000.00, null, 'Kategorija B', 1);
  perform pg_temp.spr_spread(v_b, 3, '2027-03-01');
  assert not exists (select 1 from public.pl_splits s join public.invoices c on c.id = s.source_id
                      where c.parent_invoice_id = v_b and s.amount_eur is not null), '5b: a child line got euros from nowhere';
  assert (select sum(s.amount_rsd) from public.pl_splits s join public.invoices c on c.id = s.source_id
           where c.parent_invoice_id = v_b) = 100000.00, '5b: the dinars of the lines';
  assert pg_temp.spr_pl(v_pt[26]) = 1000.00, '5b: P&L';
  perform pg_temp.spr_commit_checks();
  raise notice '5 ok';

  -- ── 6. edit regenerates ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[6], 'SPR-0006', '2027-01-20', 1000.00);
  perform pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  update public.invoices set amount = 1200, amount_rsd = 120000, amount_eur = 1200 where id = v_inv2;
  assert pg_temp.spr_kids_all(v_inv2) = 12, format('6: %s children after the amount edit', pg_temp.spr_kids_all(v_inv2));
  assert (select bool_and(amount = 100.00 and amount_rsd = 10000.00 and amount_eur = 100.00)
            from public.invoices where parent_invoice_id = v_inv2),
    '6: the amount edit did not give 100.00 x 12 in each column';
  -- A rate edit alone (the dinars) moves the children's dinars.
  update public.invoices set amount_rsd = 121200, exchange_rate = 101 where id = v_inv2;
  assert (select bool_and(amount_rsd = 10100.00 and exchange_rate = 101) from public.invoices where parent_invoice_id = v_inv2),
    '6: the dinars did not follow';
  update public.invoices set amount_rsd = 120000, exchange_rate = 100 where id = v_inv2;
  update public.invoices set pl_category = 'Kategorija B' where id = v_inv2;
  assert (select bool_and(pl_category = 'Kategorija B') from public.invoices where parent_invoice_id = v_inv2), '6: the category did not follow';
  -- A column the children do not carry leaves them alone.
  select array_agg(id order by id) into v_txt from (select id::text from public.invoices where parent_invoice_id = v_inv2) q;
  update public.invoices set due_date = '2027-02-20' where id = v_inv2;
  assert v_txt = (select array_agg(id::text order by id::text) from public.invoices where parent_invoice_id = v_inv2),
    '6: the due date regenerated the children';
  -- The split lines of 5, replaced: deleted, then inserted.
  delete from public.pl_splits where source = 'invoice' and source_id = v_a;
  insert into public.pl_splits (source, source_id, amount, amount_rsd, amount_eur, pl_category, sort_order) values
    ('invoice', v_a, 500.00, 50000.00, 500.00, 'Kategorija C', 0),
    ('invoice', v_a, 500.00, 50000.00, 500.00, 'Kategorija D', 1);
  select array_agg(x order by d) into v_txt from (
    select c.invoice_date as d, string_agg(s.pl_category || ':' || s.amount::text, ',' order by s.sort_order) as x
      from public.invoices c join public.pl_splits s on s.source = 'invoice' and s.source_id = c.id
     where c.parent_invoice_id = v_a group by c.id, c.invoice_date) q;
  assert v_txt = array['Kategorija C:166.67,Kategorija D:166.66', 'Kategorija C:166.67,Kategorija D:166.66',
                       'Kategorija C:166.66,Kategorija D:166.68'], format('6: child lines %s', v_txt);
  select array_agg(c || '=' || s order by c) into v_txt from (
    select pl_category as c, sum(amount)::text || '/' || sum(amount_rsd)::text || '/' || sum(amount_eur)::text as s
      from public.v_pl_entries where partner_id = v_pt[5] group by 1) q;
  assert v_txt = array['Kategorija C=500.00/50000.00/500.00', 'Kategorija D=500.00/50000.00/500.00'], format('6: by category %s', v_txt);
  perform pg_temp.spr_commit_checks();
  raise notice '6 ok';

  -- ── 7. off restores (as the assistant, who may not delete an invoice herself) ──
  perform pg_temp.spr_as(v_asst);
  v_r := pg_temp.spr_spread(v_inv, null, null);
  assert (v_r ->> 'children')::int = 0 and (v_r ->> 'restored')::boolean = false, format('7: result %s', v_r);
  assert pg_temp.spr_kids_all(v_inv) = 0, format('7: %s children left, deleted ones counted', pg_temp.spr_kids_all(v_inv));
  assert (select pl_impact and spread_months is null and spread_start is null and spread_muted_tx_ids is null
                 and spread_prior_pl is null
            from public.invoices where id = v_inv), '7: the parent is not back to an ordinary P&L bill';
  assert pg_temp.spr_pl(v_pt[1]) = 1000.00, format('7: v_pl_entries %s', pg_temp.spr_pl(v_pt[1]));
  assert (select array_agg(id) from public.v_pl_entries where partner_id = v_pt[1]) = array[v_inv], '7: not the parent alone';
  -- Off again changes nothing.
  v_r := pg_temp.spr_spread(v_inv, null, null);
  assert (select pl_impact from public.invoices where id = v_inv) and (v_r ->> 'children')::int = 0, format('7: off twice %s', v_r);
  perform pg_temp.spr_commit_checks();
  raise notice '7 ok';
  perform pg_temp.spr_as(v_admin);

  -- ── 8. direct muted and restored ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[8], 'SPR-0008', '2027-01-12', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[8], '2027-01-03', 1000.00);
  perform pg_temp.spr_link(v_inv2, v_t, 1000.00);
  assert pg_temp.spr_pl(v_pt[8]) = 1000.00, '8: before';
  v_r := pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  assert (select pl_impact from public.transactions where id = v_t) = false, '8: T still carries P&L';
  assert (select spread_muted_tx_ids from public.invoices where id = v_inv2) = array[v_t], '8: the muted list';
  assert v_r -> 'muted' = jsonb_build_array(v_t), format('8: result %s', v_r);
  assert pg_temp.spr_pl(v_pt[8]) = 1000.00, format('8: on %s', pg_temp.spr_pl(v_pt[8]));
  v_r := pg_temp.spr_spread(v_inv2, null, null);
  assert (v_r ->> 'restored')::boolean, format('8: result %s', v_r);
  assert (select pl_impact from public.transactions where id = v_t), '8: T not restored';
  assert (select not pl_impact and spread_muted_tx_ids is null from public.invoices where id = v_inv2),
    '8: the parent is not as it was';
  assert pg_temp.spr_pl(v_pt[8]) = 1000.00, format('8: off %s', pg_temp.spr_pl(v_pt[8]));
  perform pg_temp.spr_commit_checks();
  raise notice '8 ok';

  -- ── 9. shared with an unspread bill: that bill takes its own cost ──
  v_a := pg_temp.spr_bill(v_co, v_pt[9], 'SPR-0009A', '2027-01-12', 600.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[9], 'SPR-0009B', '2027-01-12', 400.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[9], '2027-01-04', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 600.00);
  perform pg_temp.spr_link(v_b, v_t, 400.00);
  assert pg_temp.spr_pl(v_pt[9]) = 1000.00, '9: before';
  v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert (select pl_impact from public.transactions where id = v_t) = false, '9: T still on';
  assert (select pl_impact from public.invoices where id = v_b), '9: B does not carry its cost';
  assert (select spread_lifted_bills from public.invoices where id = v_a) = array[v_b], '9: B not recorded on A';
  assert pg_temp.spr_pl(v_pt[9]) = 1000.00, format('9: on %s', pg_temp.spr_pl(v_pt[9]));
  assert (select sum(amount) from public.v_pl_entries where partner_id = v_pt[9] and id = v_b) = 400.00, '9: B in the P&L';
  -- Off: everything as it was.
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean, format('9: off %s', v_r);
  assert (select pl_impact from public.transactions where id = v_t), '9: T not back';
  assert (select not pl_impact and spread_lifted_bills is null and spread_muted_tx_ids is null from public.invoices where id = v_a), '9: A not as it was';
  assert (select not pl_impact from public.invoices where id = v_b), '9: B not back off';
  assert pg_temp.spr_pl(v_pt[9]) = 1000.00, format('9: off %s', pg_temp.spr_pl(v_pt[9]));
  assert (select array_agg(id) from public.v_pl_entries where partner_id = v_pt[9]) = array[v_t], '9: off: not T alone';

  -- A document that cannot carry a cost of its own (here a payroll bill, as
  -- FlowBase marks one: listed by its posting) still refuses.
  v_a := pg_temp.spr_bill(v_co, v_pt[21], 'SPR-0021A', '2027-01-12', 700.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[21], 'SPR-0021P', '2027-01-12', 300.00, false);
  insert into public.payroll_postings (company_id, period_month, run_key, total_cost, created_invoice_ids)
  values (v_co, '2027-01-01', 'spr-proba-9', 300.00, array[v_b]);
  v_t := pg_temp.spr_tx(v_co, v_pt[21], '2027-01-04', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 700.00);
  perform pg_temp.spr_link(v_b, v_t, 300.00);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_TX_SHARED:%' and v_msg like '%SPR-0021P%' and v_msg like '%04.01.2027%', format('9: %s', v_msg);
  assert pg_temp.spr_kids_all(v_a) = 0 and (select pl_impact from public.transactions where id = v_t)
     and (select spread_months is null and spread_muted_tx_ids is null and not pl_impact from public.invoices where id = v_a)
     and (select not pl_impact from public.invoices where id = v_b),
    '9: the refusal changed something';
  raise notice '9 ok';

  -- ── 10. shared by two spreads ──
  v_a := pg_temp.spr_bill(v_co, v_pt[10], 'SPR-0010A', '2027-01-12', 600.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[10], 'SPR-0010B', '2027-01-12', 400.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[10], '2027-01-04', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 600.00);
  perform pg_temp.spr_link(v_b, v_t, 400.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_r := pg_temp.spr_spread(v_b, 12, '2027-01-01');
  assert (select pl_impact from public.transactions where id = v_t) = false, '10: T on';
  assert (select spread_muted_tx_ids from public.invoices where id = v_a) = array[v_t]
     and (select spread_muted_tx_ids from public.invoices where id = v_b) = array[v_t],
    format('10: T not in both lists: %s', v_r);
  assert (select not pl_impact from public.invoices where id = v_b), '10: B spread but carries P&L';
  assert pg_temp.spr_pl(v_pt[10]) = 1000.00, format('10: both on %s', pg_temp.spr_pl(v_pt[10]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean = false, format('10: A off %s', v_r);
  assert (select pl_impact from public.transactions where id = v_t) = false, '10: A off turned T on';
  assert (select pl_impact from public.invoices where id = v_a), '10: A off did not give A its P&L';
  assert (select not pl_impact and spread_months = 12 from public.invoices where id = v_b), '10: A off touched B';
  assert pg_temp.spr_pl(v_pt[10]) = 1000.00, format('10: A off total %s', pg_temp.spr_pl(v_pt[10]));
  v_r := pg_temp.spr_spread(v_b, null, null);
  assert (v_r ->> 'restored')::boolean = false, format('10: B off %s', v_r);
  assert (select pl_impact from public.transactions where id = v_t) = false, '10: B off turned T on';
  assert (select pl_impact from public.invoices where id = v_b), '10: B off did not give B its P&L';
  assert pg_temp.spr_pl(v_pt[10]) = 1000.00, format('10: total %s', pg_temp.spr_pl(v_pt[10]));
  assert not exists (select 1 from public.v_pl_entries where id = v_t), '10: T is in the P&L';

  -- Muted by two spreads and then unlinked from one: the other still lists it,
  -- so turning the first off must not "restore" a payment the guard keeps off.
  v_a := pg_temp.spr_bill(v_co, v_pt[20], 'SPR-0020A', '2027-01-12', 600.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[20], 'SPR-0020B', '2027-01-12', 400.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[20], '2027-01-04', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 600.00);
  perform pg_temp.spr_link(v_b, v_t, 400.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  perform pg_temp.spr_spread(v_b, 12, '2027-01-01');
  delete from public.invoice_transaction_links where invoice_id = v_b and transaction_id = v_t;
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean = false, format('10b: A off %s', v_r);
  assert (select pl_impact from public.invoices where id = v_a), '10b: A off left A''s cost nowhere';
  assert pg_temp.spr_pl(v_pt[20]) = 1000.00, format('10b: total %s', pg_temp.spr_pl(v_pt[20]));

  -- A bill linked later to a muted payment takes its own cost, and gives it
  -- back when the payment is restored.
  v_a := pg_temp.spr_bill(v_co, v_pt[22], 'SPR-0022A', '2027-01-12', 600.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[22], 'SPR-0022B', '2027-01-12', 400.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[22], '2027-01-04', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 600.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert pg_temp.spr_pl(v_pt[22]) = 600.00, format('10c: A alone %s', pg_temp.spr_pl(v_pt[22]));
  -- A document that cannot carry its own cost is not linked to a muted payment.
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, document_type)
  values (v_co, v_pt[22], 'SPR-0022PF', '2027-01-03', 'expense', 'EUR', 100.00, 100, 10000.00, 100, 100.00, 'proforma')
  returning id into v_kid;
  v_msg := pg_temp.spr_try(format(
    'insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur) values (%L, %L, 100, 10000, 100)',
    v_kid, v_t));
  assert v_msg like '[23514] SPREAD_TX_SHARED: P&L ovog plaćanja je isključen zbog raspoređenog troška fakture SPR-0022A. Isključite to raspoređivanje pre nego što povežete ovaj dokument.%',
    format('10c: a proforma linked to a muted T: %s', v_msg);
  assert not exists (select 1 from public.invoice_transaction_links where invoice_id = v_kid)
     and (select spread_lifted_bills is null from public.invoices where id = v_a), '10c: the refused link changed something';
  execute 'set local role authenticated';
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
  values (v_b, v_t, 400.00, 40000.00, 400.00);
  execute 'reset role';
  assert (select pl_impact from public.invoices where id = v_b), '10c: B linked to a muted T does not carry its cost';
  assert (select spread_lifted_bills from public.invoices where id = v_a) = array[v_b], '10c: B not recorded on A';
  assert pg_temp.spr_pl(v_pt[22]) = 1000.00, format('10c: total %s', pg_temp.spr_pl(v_pt[22]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean, format('10c: off %s', v_r);
  assert (select pl_impact from public.transactions where id = v_t) and (select not pl_impact from public.invoices where id = v_b),
    '10c: off did not return T and B';
  assert pg_temp.spr_pl(v_pt[22]) = 1000.00, format('10c: off total %s', pg_temp.spr_pl(v_pt[22]));
  raise notice '10 ok';

  -- ── 11. relinked Direct is muted on the next set ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[11], 'SPR-0011', '2027-01-12', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[11], '2027-01-05', 800.00);
  perform pg_temp.spr_link(v_inv2, v_t, 800.00);
  perform pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  v_t2 := pg_temp.spr_tx(v_co, v_pt[11], '2027-01-06', 200.00);
  perform pg_temp.spr_link(v_inv2, v_t2, 200.00);
  v_r := pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  assert (select pl_impact from public.transactions where id = v_t2) = false, '11: T2 still carries P&L';
  assert (select spread_muted_tx_ids = array[v_t] and spread_later_muted_tx_ids = array[v_t2] from public.invoices where id = v_inv2),
    format('11: the lists %s / %s', (select spread_muted_tx_ids from public.invoices where id = v_inv2),
           (select spread_later_muted_tx_ids from public.invoices where id = v_inv2));
  assert pg_temp.spr_kids(v_inv2) = 12 and pg_temp.spr_kids_all(v_inv2) = 12, '11: not 12 children';
  assert pg_temp.spr_pl(v_pt[11]) = 1000.00, format('11: total %s', pg_temp.spr_pl(v_pt[11]));
  raise notice '11 ok';

  -- ── 12. muted transaction stays off when re-saved (as the assistant) ──
  perform pg_temp.spr_as(v_asst);
  execute 'set local role authenticated';
  update public.transactions set pl_impact = true, note = 'ponovo sačuvano' where id = v_t;
  get diagnostics v_n = row_count;
  execute 'reset role';
  assert v_n = 1, format('12: the assistant updated %s rows', v_n);
  assert (select pl_impact = false and note = 'ponovo sačuvano' from public.transactions where id = v_t), '12: T is back on';
  assert pg_temp.spr_pl(v_pt[11]) = 1000.00, '12: total';
  perform pg_temp.spr_as(v_admin);
  raise notice '12 ok';

  -- ── 13. restore skips a deleted transaction and the parent carries its cost ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[13], 'SPR-0013', '2027-01-12', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[13], '2027-01-05', 1000.00);
  perform pg_temp.spr_link(v_inv2, v_t, 1000.00);
  perform pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  execute 'set local role authenticated';
  perform public.delete_transaction_cascade(v_t, v_admin);
  execute 'reset role';
  assert (select deleted_at is not null from public.transactions where id = v_t), '13: T not deleted';
  v_r := pg_temp.spr_spread(v_inv2, null, null);
  assert (v_r ->> 'restored')::boolean = false, format('13: result %s', v_r);
  assert (select pl_impact and spread_muted_tx_ids is null from public.invoices where id = v_inv2), '13: the parent does not carry its cost';
  assert pg_temp.spr_pl(v_pt[13]) = 1000.00, format('13: total %s', pg_temp.spr_pl(v_pt[13]));

  -- Two payments muted, one deleted, then off: the parent carries the whole
  -- cost and the surviving payment stays off.
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[23], 'SPR-0023', '2027-01-12', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[23], '2027-01-05', 600.00);
  v_t2 := pg_temp.spr_tx(v_co, v_pt[23], '2027-01-06', 400.00);
  perform pg_temp.spr_link(v_inv2, v_t, 600.00);
  perform pg_temp.spr_link(v_inv2, v_t2, 400.00);
  v_r := pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  assert jsonb_array_length(v_r -> 'muted') = 2, format('13b: on %s', v_r);
  execute 'set local role authenticated';
  perform public.delete_transaction_cascade(v_t2, v_admin);
  execute 'reset role';
  v_r := pg_temp.spr_spread(v_inv2, null, null);
  assert (v_r ->> 'restored')::boolean = false, format('13b: off %s', v_r);
  assert (select pl_impact from public.transactions where id = v_t) = false, '13b: T1 came back alone';
  assert (select pl_impact and spread_muted_tx_ids is null from public.invoices where id = v_inv2), '13b: the parent does not carry its cost';
  assert pg_temp.spr_pl(v_pt[23]) = 1000.00, format('13b: total %s', pg_temp.spr_pl(v_pt[23]));
  raise notice '13 ok';

  -- ── 14. plan dates and amounts ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[14], 'SPR-0014', '2027-01-31', 1000.00);
  v_r := pg_temp.spr_plan(v_inv2, 12, '2027-01-31', 31);
  assert (v_r ->> 'instalments')::int = 12, format('14: result %s', v_r);
  select array_agg(due_date order by seq), array_agg(amount order by seq) into v_dates, v_amts
    from public.invoice_instalments where invoice_id = v_inv2;
  assert v_dates = array['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30',
                         '2027-07-31', '2027-08-31', '2027-09-30', '2027-10-31', '2027-11-30', '2027-12-31']::date[],
    format('14: dates %s', v_dates);
  assert v_amts = array_fill(83.33::numeric, array[11]) || 83.37::numeric, format('14: amounts %s', v_amts);
  select array_agg(amount_rsd order by seq) into v_amts from public.invoice_instalments where invoice_id = v_inv2;
  assert v_amts = array_fill(8333.33::numeric, array[11]) || 8333.37::numeric, format('14: amount_rsd %s', v_amts);
  assert (select array_agg(seq order by seq) from public.invoice_instalments where invoice_id = v_inv2)
       = (select array_agg(g) from generate_series(1, 12) g), '14: seq';
  assert (select sum(amount_rsd) from public.invoice_instalments where invoice_id = v_inv2) = 100000.00, '14: rsd sum';
  assert (select sum(amount_eur) from public.invoice_instalments where invoice_id = v_inv2) = 1000.00, '14: eur sum';
  assert (select plan_count = 12 and plan_first_due = '2027-01-31' and plan_day = 31 from public.invoices where id = v_inv2), '14: columns';
  perform pg_temp.spr_commit_checks();

  perform pg_temp.spr_plan(v_inv2, 3, '2027-01-10', 15);
  select array_agg(due_date order by seq), array_agg(amount order by seq) into v_dates, v_amts
    from public.invoice_instalments where invoice_id = v_inv2;
  assert v_dates = array['2027-01-10', '2027-02-15', '2027-03-15']::date[], format('14: dates %s', v_dates);
  assert v_amts = array[333.33, 333.33, 333.34]::numeric[], format('14: amounts %s', v_amts);
  select array_agg(amount_rsd order by seq) into v_amts from public.invoice_instalments where invoice_id = v_inv2;
  assert v_amts = array[33333.33, 33333.33, 33333.34]::numeric[], format('14: amount_rsd %s', v_amts);

  perform pg_temp.spr_plan(v_inv2, 12, '2027-01-31', 31);
  update public.invoices set amount = 1200.00, amount_rsd = 120000.00, amount_eur = 1200.00 where id = v_inv2;
  assert (select count(*) = 12 and bool_and(amount = 100.00 and amount_rsd = 10000.00 and amount_eur = 100.00)
            from public.invoice_instalments where invoice_id = v_inv2), '14: the amount edit did not give 100.00 x 12';
  -- A book alone moving moves the instalments' book.
  update public.invoices set amount_rsd = 121200.00, exchange_rate = 101 where id = v_inv2;
  assert (select bool_and(amount_rsd = 10100.00) from public.invoice_instalments where invoice_id = v_inv2), '14: the dinars did not follow';
  perform pg_temp.spr_commit_checks();

  v_r := pg_temp.spr_plan(v_inv2, null, null, null);
  assert (v_r ->> 'instalments')::int = 0, format('14: result %s', v_r);
  assert (select count(*) from public.invoice_instalments where invoice_id = v_inv2) = 0, '14: rows left';
  assert (select num_nulls(plan_count, plan_first_due, plan_day) = 3 from public.invoices where id = v_inv2), '14: columns left';
  -- Off, then the amount changes: nothing is left to disagree with it.
  update public.invoices set amount = 1300.00, amount_rsd = 130000.00, amount_eur = 1300.00, exchange_rate = 100 where id = v_inv2;
  perform pg_temp.spr_commit_checks();
  assert (select amount from public.invoices where id = v_inv2) = 1300.00, '14: the amount change after off';

  -- The plan columns are not a client's to write: a plain clear is refused.
  perform pg_temp.spr_plan(v_inv2, 4, '2027-02-01', 1);
  assert (select count(*) from public.invoice_instalments where invoice_id = v_inv2) = 4, '14: 4 rows';
  v_msg := pg_temp.spr_try(format('update public.invoices set plan_count = null, plan_first_due = null, plan_day = null where id = %L', v_inv2));
  assert v_msg like '[42501] SPREAD_WRITER:%', format('14: a plain clear %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set plan_count = 6 where id = %L', v_inv2));
  assert v_msg like '[42501] SPREAD_WRITER:%', format('14: a plain plan_count %s', v_msg);
  assert (select count(*) from public.invoice_instalments where invoice_id = v_inv2) = 4
     and (select plan_count = 4 from public.invoices where id = v_inv2), '14: a refused write changed the plan';
  -- A plain amount change to 0 or below on a planned bill is refused.
  v_msg := pg_temp.spr_try(format('update public.invoices set amount = 0, amount_rsd = 0, amount_eur = 0 where id = %L', v_inv2));
  assert v_msg like '[23514] PLAN_AMOUNT:%', format('14: amount 0 %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set amount = -5, amount_rsd = -500, amount_eur = -5 where id = %L', v_inv2));
  assert v_msg like '[23514] PLAN_AMOUNT:%', format('14: amount -5 %s', v_msg);
  -- A deleted bill's plan, cleared by the writer, takes its rows.
  update public.invoices set deleted_at = now() where id = v_inv2;
  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices set plan_count = null, plan_first_due = null, plan_day = null where id = v_inv2;
  perform set_config('flowbase.spread_writer', '', true);
  assert (select count(*) from public.invoice_instalments where invoice_id = v_inv2) = 0, '14: a deleted bill''s cleared plan left rows';
  perform pg_temp.spr_commit_checks();

  -- A bill with no euros: a plan needs both books, as a spread does (PLAN_NO_BOOK).
  v_inv2 := pg_temp.spr_bill_b(v_co, v_pt[14], 'SPR-0014B', '2027-01-31', 'RSD', 999.99, 999.99, null);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 3, %L, 31)', v_inv2, '2027-01-31'));
  assert v_msg like '[23514] PLAN_NO_BOOK:%', format('14: a null amount_eur %s', v_msg);
  assert not exists (select 1 from public.invoice_instalments where invoice_id = v_inv2), '14: a null amount_eur wrote rows';
  perform pg_temp.spr_commit_checks();
  raise notice '14 ok';

  -- ── 15. delete cascades (soft_delete_row) ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[15], 'SPR-0015', '2027-01-12', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[15], '2027-01-05', 1000.00);
  perform pg_temp.spr_link(v_inv2, v_t, 1000.00);
  perform pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  execute 'set local role authenticated';
  assert public.soft_delete_row('invoices', v_inv2, v_admin), '15: soft_delete_row answered false';
  execute 'reset role';
  assert (select deleted_at is not null and deleted_by = v_admin from public.invoices where id = v_inv2), '15: the parent';
  assert (select count(*) = 12 and bool_and(deleted_at is not null and deleted_by = v_admin)
            from public.invoices where parent_invoice_id = v_inv2), '15: the children';
  assert (select pl_impact from public.transactions where id = v_t), '15: T not back on';
  assert pg_temp.spr_pl(v_pt[15]) = 1000.00, format('15: total %s', pg_temp.spr_pl(v_pt[15]));

  -- A spread bill with a credit note on it is not deleted, and nothing is half-deleted.
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[24], 'SPR-0024', '2027-01-12', 1200.00);
  perform pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, document_type, adjusts_invoice_id)
  values (v_co, v_pt[24], 'SPR-0024-KO', '2027-02-10', 'expense', 'EUR', -100.00, 100, -10000.00, 100, -100.00,
          'credit_note', v_inv2);
  v_msg := pg_temp.spr_try(format('select public.soft_delete_row(%L, %L, %L)', 'invoices', v_inv2, v_admin));
  assert v_msg like '[23514]%knjižna odobrenja ili zaduženja%', format('15: a credited spread %s', v_msg);
  assert pg_temp.spr_kids(v_inv2) = 12 and (select deleted_at is null from public.invoices where id = v_inv2), '15: half-deleted';
  -- The credit note stays one P&L row in its own month; the children do not move.
  assert pg_temp.spr_pl(v_pt[24]) = 1100.00, format('15: credited total %s', pg_temp.spr_pl(v_pt[24]));
  raise notice '15 ok';

  -- ── 16. child delete refused ──
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[16], 'SPR-0016', '2027-01-12', 1200.00);
  perform pg_temp.spr_spread(v_inv2, 12, '2027-01-01');
  select id into v_kid from public.invoices where parent_invoice_id = v_inv2 order by invoice_date, id offset 2 limit 1;
  v_msg := pg_temp.spr_try(format('select public.soft_delete_row(%L, %L, %L)', 'invoices', v_kid, v_admin));
  assert v_msg like '[23514] SPREAD_CHILD: Ovaj red je mesec 3 od 12 fakture SPR-0016, čiji je trošak raspoređen. Obrišite ili izmenite samu fakturu.%',
    format('16: %s', v_msg);
  assert pg_temp.spr_kids(v_inv2) = 12, '16: a child went';
  -- A payroll child (its parent no spread) is deleted as before.
  v_a := pg_temp.spr_bill(v_co, v_pt[16], 'SPR-0016P', '2027-01-12', 50.00, false);
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, pl_impact, parent_invoice_id)
  values (v_co, v_pt[16], 'SPR-0016P', '2027-01-12', 'expense', 'EUR', 50.00, 100, 5000.00, 100, 50.00, true, v_a)
  returning id into v_kid;
  insert into public.payroll_postings (company_id, period_month, run_key, total_cost, created_invoice_ids)
  values (v_co, '2027-01-01', 'spr-proba-16', 50.00, array[v_a, v_kid]);
  execute 'set local role authenticated';
  assert public.soft_delete_row('invoices', v_kid, v_admin), '16: a payroll child was not deleted';
  execute 'reset role';
  raise notice '16 ok';

  -- ── 17. refusals ──
  perform pg_temp.spr_as(v_admin);
  -- revenue invoice
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, amount_eur)
  values (v_co, v_pt[17], 'SPR-R1', '2027-01-12', 'revenue', 'EUR', 100.00, 10000.00, 100.00) returning id into v_a;
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_NOT_A_BILL:%', format('17 revenue: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_NOT_A_BILL:%', format('17 revenue plan: %s', v_msg);
  -- credit note
  v_b := pg_temp.spr_bill(v_co, v_pt[17], 'SPR-B1', '2027-01-12', 100.00);
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, document_type, adjusts_invoice_id)
  values (v_co, v_pt[17], 'SPR-KO1', '2027-01-13', 'expense', 'EUR', -10.00, 100, -1000.00, 100, -10.00, 'credit_note', v_b)
  returning id into v_a;
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_NOT_A_BILL:%', format('17 credit note: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_NOT_A_BILL:%', format('17 credit note plan: %s', v_msg);
  -- child
  select id into v_kid from public.invoices where parent_invoice_id = v_inv2 order by invoice_date limit 1;
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_kid, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_IS_A_CHILD:%', format('17 child: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_kid, '2027-01-01'));
  assert v_msg like '[23514] PLAN_IS_A_CHILD:%', format('17 child plan: %s', v_msg);
  -- a payroll bill: listed by its posting
  v_a := pg_temp.spr_bill(v_co, v_pt[17], 'SPR-PAY1', '2027-01-12', 1000.00);
  insert into public.payroll_postings (company_id, period_month, run_key, total_cost, created_invoice_ids)
  values (v_co, '2027-02-01', 'spr-proba-17', 1000.00, array[v_a]);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_PAYROLL:%', format('17 payroll: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_PAYROLL:%', format('17 payroll plan: %s', v_msg);
  -- a parent of children that is not a spread (FlowBase's payroll payable, unlisted)
  v_a := pg_temp.spr_bill(v_co, v_pt[17], 'SPR-PAY2', '2027-01-12', 80.00, false);
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, pl_impact, parent_invoice_id)
  values (v_co, v_pt[17], 'SPR-PAY2', '2027-01-12', 'expense', 'EUR', 80.00, 100, 8000.00, 100, 80.00, true, v_a);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_PAYROLL:%', format('17 children: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, null, null)', v_a));
  assert v_msg like '[23514] SPREAD_PAYROLL:%', format('17 children off: %s', v_msg);
  assert pg_temp.spr_kids(v_a) = 1 and (select not pl_impact from public.invoices where id = v_a), '17 children: changed';
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_PAYROLL:%', format('17 children plan: %s', v_msg);

  -- the setting itself
  v_a := pg_temp.spr_bill(v_co, v_pt[17], 'SPR-RNG', '2027-01-12', 100.00);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 1, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_RANGE:%', format('17 months 1: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 121, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_RANGE:%', format('17 months 121: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-15'));
  assert v_msg like '[23514] SPREAD_RANGE:%', format('17 start mid-month: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, null)', v_a));
  assert v_msg like '[23514] SPREAD_RANGE:%', format('17 no start: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 1, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_RANGE:%', format('17 plan count 1: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 121, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_RANGE:%', format('17 plan count 121: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 32)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_RANGE:%', format('17 plan day 32: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 0)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_RANGE:%', format('17 plan day 0: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, null, 1)', v_a));
  assert v_msg like '[23514] PLAN_RANGE:%', format('17 plan no first due: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, null)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_RANGE:%', format('17 plan no day: %s', v_msg);
  -- the amounts: a missing book, either one
  v_b := pg_temp.spr_bill_b(v_co, v_pt[17], 'SPR-NORSD', '2027-01-12', 'EUR', 100.00, null, 100.00);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_b, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_NO_BOOK: Faktura SPR-NORSD nema iznos u dinarima ili u evrima, pa se mesečni delovi ne bi sabrali u knjigama. Prvo joj upišite kurs. Ništa nije sačuvano.%',
    format('17 no rsd: %s', v_msg);
  v_b := pg_temp.spr_bill_b(v_co, v_pt[17], 'SPR-NOEUR', '2027-01-12', 'RSD', 100.00, 100.00, null);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_b, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_NO_BOOK:%', format('17 no eur: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_b, '2027-01-01'));
  assert v_msg like '[23514] PLAN_NO_BOOK:%', format('17 plan no eur: %s', v_msg);
  v_b := pg_temp.spr_bill(v_co, v_pt[17], 'SPR-ZERO', '2027-01-12', 0.00);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_b, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_ZERO:%', format('17 zero: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_b, '2027-01-01'));
  assert v_msg like '[23514] PLAN_NOT_POSITIVE:%', format('17 plan on 0: %s', v_msg);
  v_b := pg_temp.spr_bill(v_co, v_pt[17], 'SPR-NEG', '2027-01-12', -5.00);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_b, '2027-01-01'));
  assert v_msg like '[23514] PLAN_NOT_POSITIVE:%', format('17 plan on -5: %s', v_msg);

  -- who
  perform pg_temp.spr_as(v_mgr);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[42501] Samo finansijski tim%', format('17 manager: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[42501]%', format('17 manager plan: %s', v_msg);
  perform pg_temp.spr_as(v_out);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[42501] Nemate pristup toj firmi.%', format('17 no company access: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[42501]%', format('17 no company access plan: %s', v_msg);
  perform pg_temp.spr_as(null);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[42501]%', format('17 nobody: %s', v_msg);
  -- anon may not call either.
  v_msg := null;
  begin
    execute 'set local role anon';
    perform public.set_invoice_spread(v_a, 12, '2027-01-01');
    execute 'reset role';
    v_msg := 'none';
  exception when others then
    v_msg := sqlstate;
  end;
  execute 'reset role';
  assert v_msg = '42501', format('17 anon: %s', v_msg);
  perform pg_temp.spr_as(v_admin);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', gen_random_uuid(), '2027-01-01'));
  assert v_msg like '[P0002]%', format('17 not there: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', gen_random_uuid(), '2027-01-01'));
  assert v_msg like '[P0002]%', format('17 not there plan: %s', v_msg);
  update public.invoices set deleted_at = now() where id = v_b;
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_b, '2027-01-01'));
  assert v_msg like '[P0002]%', format('17 deleted: %s', v_msg);

  -- Every refusal left every row of this section as it was.
  assert not exists (select 1 from public.invoices where partner_id = v_pt[17]
                      and (spread_months is not null or plan_count is not null or spread_muted_tx_ids is not null)),
    '17: a refusal wrote a setting';
  assert (select count(*) from public.invoices where partner_id = v_pt[17] and parent_invoice_id is not null) = 1,
    '17: a refusal wrote or deleted a child';
  assert not exists (select 1 from public.invoice_instalments ii join public.invoices i on i.id = ii.invoice_id
                      where i.partner_id = v_pt[17]), '17: a refusal wrote an instalment';
  raise notice '17 ok';

  -- ── 18. rights ──
  perform pg_temp.spr_as(v_asst);
  v_a := pg_temp.spr_bill(v_co, v_pt[18], 'SPR-0018', '2027-01-12', 240.00);
  v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert (v_r ->> 'children')::int = 12, format('18: the assistant spread %s', v_r);
  v_r := pg_temp.spr_plan(v_a, 12, '2027-01-12', 12);
  assert (v_r ->> 'instalments')::int = 12, format('18: the assistant planned %s', v_r);
  v_r := pg_temp.spr_spread(v_a, 6, '2027-01-01');
  assert (v_r ->> 'children')::int = 6 and pg_temp.spr_kids_all(v_a) = 6, format('18: the assistant re-spread %s', v_r);
  perform pg_temp.spr_commit_checks();
  foreach v_msg in array array['public.spread_split(numeric, integer)', 'public.spread_regenerate(uuid)',
                               'public.plan_regenerate(uuid)', 'public.spread_mute_direct(uuid, boolean)',
                               'public.spread_restore_direct(uuid, boolean)', 'public.spread_matrix(numeric[], numeric[], numeric)',
                               'public.spread_bill_can_carry(uuid)', 'public.invoices_spread_follow()',
                               'public.invoices_plan_follow()', 'public.pl_splits_spread_follow()',
                               'public.transactions_muted_by_spread()', 'public.invoices_spread_writer_only()',
                               'public.invoice_links_lift_for_spread()'] loop
    assert not has_function_privilege('authenticated', v_msg, 'execute'), format('18: authenticated may run %s', v_msg);
    assert not has_function_privilege('anon', v_msg, 'execute'), format('18: anon may run %s', v_msg);
  end loop;
  foreach v_msg in array array['public.set_invoice_spread(uuid, integer, date)',
                               'public.set_invoice_plan(uuid, integer, date, integer)',
                               'public.soft_delete_row(text, uuid, uuid)', 'public.delete_invoice_cascade(uuid, boolean)'] loop
    assert has_function_privilege('authenticated', v_msg, 'execute'), format('18: authenticated may not run %s', v_msg);
    assert not has_function_privilege('anon', v_msg, 'execute'), format('18: anon may run %s', v_msg);
  end loop;
  perform pg_temp.spr_as(null);
  raise notice '18 ok';

  -- ── 19. the writer, the small amounts, the audit ──
  perform pg_temp.spr_as(v_admin);

  -- A bill with no P&L of its own and no payment to mute has nothing to spread.
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025', '2027-01-12', 100.00, false);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_NO_COST: Ova faktura ne nosi sopstveni trošak (P&L je isključen), pa nema šta da se rasporedi. Ništa nije sačuvano.%',
    format('19 no cost: %s', v_msg);
  assert pg_temp.spr_kids_all(v_a) = 0 and (select spread_months is null from public.invoices where id = v_a), '19 no cost: changed';

  -- A share under a cent, in any column, is refused (a last share that turns
  -- the cost round is refused too: section 20).
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025B', '2027-01-12', 0.15);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 16, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('19 small spread: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 16, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_TOO_SMALL:%', format('19 small plan: %s', v_msg);
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025C', '2027-01-12', -0.05);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 6, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('19 small negative: %s', v_msg);
  -- Only the euros under a cent a month: refused for a spread and for a plan.
  v_a := pg_temp.spr_bill_b(v_co, v_pt[25], 'SPR-0025M', '2027-01-12', 'RSD', 15.00, 15.00, 0.15);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 16, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('19 small euros spread: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 16, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_TOO_SMALL:%', format('19 small euros plan: %s', v_msg);
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025D', '2027-01-12', 0.16);
  v_r := pg_temp.spr_spread(v_a, 16, '2027-01-01');
  assert (select bool_and(amount = 0.01 and amount_eur = 0.01 and amount_rsd = 1.00) from public.invoices where parent_invoice_id = v_a),
    '19 small: 0.16/16 is 0.01 each';
  -- ... and a plain edit of a spread bill below a cent a month is refused by the regeneration itself.
  v_msg := pg_temp.spr_try(format('update public.invoices set amount = 0.15, amount_rsd = 15, amount_eur = 0.15 where id = %L', v_a));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('19 small plain edit: %s', v_msg);
  assert (select amount from public.invoices where id = v_a) = 0.16 and pg_temp.spr_kids(v_a) = 16, '19 small plain edit: changed';
  -- ... and so is a plain edit that takes a book away.
  v_msg := pg_temp.spr_try(format('update public.invoices set amount_eur = null, eur_rate = null where id = %L', v_a));
  assert v_msg like '[23514] SPREAD_NO_BOOK:%', format('19 spread book removed: %s', v_msg);

  -- The settings are written only by the two functions. A payroll payable
  -- with its child, both listed by their posting.
  v_a := pg_temp.spr_bill(v_co, v_pt[27], 'SPR-0027', '2027-01-12', 90.00, false);
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, pl_impact, parent_invoice_id)
  values (v_co, v_pt[27], 'SPR-0027', '2027-01-12', 'expense', 'EUR', 90.00, 100, 9000.00, 100, 90.00, true, v_a)
  returning id into v_kid;
  insert into public.payroll_postings (company_id, period_month, run_key, total_cost, created_invoice_ids)
  values (v_co, '2027-03-01', 'spr-proba-19', 90.00, array[v_a, v_kid]);
  v_msg := pg_temp.spr_try(format('update public.invoices set spread_months = 2, spread_start = %L where id = %L', '2027-01-01', v_a));
  assert v_msg like '[42501] SPREAD_WRITER: Raspoređeni trošak i plaćanje na rate fakture menjaju se samo preko „Rasporedi trošak“ i „Plaćanje na rate“ (set_invoice_spread, set_invoice_plan). Ništa nije sačuvano.%',
    format('19 writer payroll: %s', v_msg);
  assert pg_temp.spr_kids(v_a) = 1 and exists (select 1 from public.invoices where id = v_kid and deleted_at is null and amount = 90.00),
    '19 writer: the payroll child is not intact';
  v_msg := pg_temp.spr_try(format('update public.invoices set spread_muted_tx_ids = array[%L::uuid] where id = %L', v_t, v_inv));
  assert v_msg like '[42501] SPREAD_WRITER:%', format('19 writer muted list: %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set spread_later_muted_tx_ids = array[%L::uuid] where id = %L', v_t, v_inv));
  assert v_msg like '[42501] SPREAD_WRITER:%', format('19 writer later list: %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set spread_lifted_bills = array[%L::uuid] where id = %L', v_a, v_inv));
  assert v_msg like '[42501] SPREAD_WRITER:%', format('19 writer lifted list: %s', v_msg);
  v_msg := pg_temp.spr_try(format(
    'insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, amount_eur, plan_count, plan_first_due, plan_day) '
    'values (%L, %L, %L, %L, %L, %L, 100, 10000, 100, 2, %L, 1)', v_co, v_pt[27], 'SPR-0027I', '2027-01-12', 'expense', 'EUR', '2027-01-01'));
  assert v_msg like '[42501] SPREAD_WRITER:%', format('19 writer insert: %s', v_msg);
  -- Saving a spread bill with its settings unchanged passes.
  v_a := pg_temp.spr_bill(v_co, v_pt[27], 'SPR-0027S', '2027-01-12', 120.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  perform pg_temp.spr_plan(v_a, 12, '2027-01-12', 12);
  v_msg := pg_temp.spr_try(format('update public.invoices set spread_months = 12, spread_start = %L, plan_count = 12, note = %L where id = %L',
                                  '2027-01-01', 'ponovo sačuvano', v_a));
  assert v_msg = 'none', format('19 writer unchanged settings: %s', v_msg);
  assert (select bool_and(note = 'ponovo sačuvano') from public.invoices where parent_invoice_id = v_a), '19: the note did not follow';

  -- Regeneration itself refuses what set_invoice_spread refuses.
  v_b := (select id from public.invoices where partner_id = v_pt[27] and invoice_number = 'SPR-0027' and parent_invoice_id is null);
  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices set spread_months = 2, spread_start = '2027-01-01' where id = v_b;
  perform set_config('flowbase.spread_writer', '', true);
  v_msg := null;
  begin
    perform public.spread_regenerate(v_b);
  exception when others then
    v_msg := sqlerrm;
  end;
  assert v_msg like 'SPREAD_PAYROLL:%', format('19 regenerate payroll: %s', v_msg);
  assert pg_temp.spr_kids(v_b) = 1, '19: regenerate touched the payroll child';
  v_b := pg_temp.spr_bill(v_co, v_pt[27], 'SPR-0027P', '2027-01-12', 60.00, true);
  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices set spread_months = 2, spread_start = '2027-01-01' where id = v_b;
  perform set_config('flowbase.spread_writer', '', true);
  v_msg := null;
  begin
    perform public.spread_regenerate(v_b);
  exception when others then
    v_msg := sqlerrm;
  end;
  assert v_msg like 'SPREAD_PARENT_PL:%', format('19 regenerate with P&L on: %s', v_msg);
  select id into v_kid from public.invoices where parent_invoice_id = v_inv2 limit 1;
  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices set spread_months = 2, spread_start = '2027-01-01' where id = v_kid;
  perform set_config('flowbase.spread_writer', '', true);
  v_msg := null;
  begin
    perform public.spread_regenerate(v_kid);
  exception when others then
    v_msg := sqlerrm;
  end;
  assert v_msg like 'SPREAD_IS_A_CHILD:%', format('19 regenerate a child: %s', v_msg);
  v_b := pg_temp.spr_bill(v_co, v_pt[27], 'SPR-0027R', '2027-01-12', 60.00, false);
  update public.invoices set type = 'revenue' where id = v_b;
  perform set_config('flowbase.spread_writer', 'on', true);
  update public.invoices set spread_months = 2, spread_start = '2027-01-01' where id = v_b;
  perform set_config('flowbase.spread_writer', '', true);
  v_msg := null;
  begin
    perform public.spread_regenerate(v_b);
  exception when others then
    v_msg := sqlerrm;
  end;
  assert v_msg like 'SPREAD_NOT_A_BILL:%', format('19 regenerate a revenue invoice: %s', v_msg);

  -- The instalments are audited, as their invoice is.
  v_a := pg_temp.spr_bill(v_co, v_pt[28], 'SPR-0028', '2027-01-12', 300.00);
  perform pg_temp.spr_plan(v_a, 3, '2027-01-12', 12);
  assert (select count(*) from public.audit_log a join public.invoice_instalments ii on ii.id = a.record_id
           where a.table_name = 'invoice_instalments' and a.action = 'INSERT' and ii.invoice_id = v_a
             and a.user_id = v_admin) = 3,
    '19: the instalments were not audited';
  perform pg_temp.spr_commit_checks();
  perform pg_temp.spr_as(null);
  raise notice '19 ok';

  -- ── 20. restored exactly, a deleted spread, the last share, a later link ──
  perform pg_temp.spr_as(v_admin);

  -- A lifted bill unlinked from T while the spread stood goes back off when T
  -- is restored: T counts in full again, whatever its allocations.
  v_a := pg_temp.spr_bill(v_co, v_pt[29], 'SPR-0029A', '2027-01-12', 600.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[29], 'SPR-0029B', '2027-01-12', 400.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[29], '2027-01-04', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 600.00);
  perform pg_temp.spr_link(v_b, v_t, 400.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert (select pl_impact from public.invoices where id = v_b), '20 lifted: B not lifted';
  delete from public.invoice_transaction_links where invoice_id = v_b and transaction_id = v_t;
  assert pg_temp.spr_pl(v_pt[29]) = 1000.00, format('20 lifted: unlinked %s', pg_temp.spr_pl(v_pt[29]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean, format('20 lifted: off %s', v_r);
  assert (select pl_impact from public.transactions where id = v_t), '20 lifted: T not back';
  assert (select not pl_impact from public.invoices where id = v_b), '20 lifted: the unlinked B is still on';
  assert pg_temp.spr_pl(v_pt[29]) = 1000.00, format('20 lifted: off total %s', pg_temp.spr_pl(v_pt[29]));

  -- A spread bill deleted after one of its two muted payments was: the
  -- survivor comes back on, since a deleted bill carries nothing, and the
  -- bills it lifted go back off (C still linked to T1, E unlinked meanwhile).
  v_a := pg_temp.spr_bill(v_co, v_pt[30], 'SPR-0030', '2027-01-12', 1000.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[30], 'SPR-0030C', '2027-01-12', 100.00, false);
  v_kid := pg_temp.spr_bill(v_co, v_pt[30], 'SPR-0030E', '2027-01-12', 50.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[30], '2027-01-05', 600.00);
  v_t2 := pg_temp.spr_tx(v_co, v_pt[30], '2027-01-06', 400.00);
  perform pg_temp.spr_link(v_a, v_t, 450.00);
  perform pg_temp.spr_link(v_b, v_t, 100.00);
  perform pg_temp.spr_link(v_kid, v_t, 50.00);
  perform pg_temp.spr_link(v_a, v_t2, 400.00);
  v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert jsonb_array_length(v_r -> 'muted') = 2, format('20 delete: on %s', v_r);
  assert pg_temp.spr_pl(v_pt[30]) = 1150.00, format('20 delete: on total %s', pg_temp.spr_pl(v_pt[30]));
  delete from public.invoice_transaction_links where invoice_id = v_kid and transaction_id = v_t;
  execute 'set local role authenticated';
  perform public.delete_transaction_cascade(v_t2, v_admin);
  assert public.soft_delete_row('invoices', v_a, v_admin), '20 delete: soft_delete_row answered false';
  execute 'reset role';
  assert (select deleted_at is not null from public.invoices where id = v_a), '20 delete: the bill is live';
  assert (select pl_impact from public.transactions where id = v_t), '20 delete: T1 stayed off';
  assert (select not pl_impact from public.invoices where id = v_b), '20 delete: C still on';
  assert (select not pl_impact from public.invoices where id = v_kid), '20 delete: the unlinked E still on';
  assert pg_temp.spr_pl(v_pt[30]) = 600.00, format('20 delete: total %s', pg_temp.spr_pl(v_pt[30]));

  -- The last share may not turn the cost round: 0.30 over 12 is 0.03 x 11
  -- and -0.03; 1.80 over 120 is 0.02 x 119 and -0.58. In any column, for a
  -- spread and a plan, by the call and by a plain edit.
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025E', '2027-01-12', 0.30);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_TOO_SMALL: Faktura SPR-0025E (0.30, RSD 30.00, EUR 0.30) ne može da se podeli na mesečne delove (broj delova: 12): deo bi bio manji od 0,01 ili bi poslednji mesec okrenuo znak troška. Ništa nije sačuvano.%',
    format('20 sign: 0.30/12 spread %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_TOO_SMALL: Faktura SPR-0025E (0.30, RSD 30.00, EUR 0.30) ne može da se podeli na rate (broj rata: 12): rata bi bila manja od 0,01 ili bi poslednja okrenula znak iznosa. Ništa nije sačuvano.%',
    format('20 sign: 0.30/12 plan %s', v_msg);
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025F', '2027-01-12', 1.80);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 120, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('20 sign: 1.80/120 spread %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 120, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_TOO_SMALL:%', format('20 sign: 1.80/120 plan %s', v_msg);
  -- The euros alone turn round.
  v_a := pg_temp.spr_bill_b(v_co, v_pt[25], 'SPR-0025G', '2027-01-12', 'RSD', 180.00, 180.00, 0.30);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('20 sign: EUR 0.30/12 spread %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_TOO_SMALL:%', format('20 sign: EUR 0.30/12 plan %s', v_msg);
  assert pg_temp.spr_kids_all(v_a) = 0 and (select spread_months is null and plan_count is null from public.invoices where id = v_a),
    '20 sign: a refusal changed something';
  -- The dinars alone turn round.
  v_a := pg_temp.spr_bill_b(v_co, v_pt[25], 'SPR-0025J', '2027-01-12', 'EUR', 1.80, 0.30, 1.80);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_spread(%L, 12, %L)', v_a, '2027-01-01'));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('20 sign: RSD 0.30/12 spread %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 12, %L, 1)', v_a, '2027-01-01'));
  assert v_msg like '[23514] PLAN_TOO_SMALL:%', format('20 sign: RSD 0.30/12 plan %s', v_msg);
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025H', '2027-01-12', 1.20);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_msg := pg_temp.spr_try(format('update public.invoices set amount = 0.30 where id = %L', v_a));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('20 sign: spread plain edit %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set amount_eur = 0.30 where id = %L', v_a));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('20 sign: spread plain edit in EUR %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set amount_rsd = 0.30 where id = %L', v_a));
  assert v_msg like '[23514] SPREAD_TOO_SMALL:%', format('20 sign: spread plain edit in RSD %s', v_msg);
  assert (select amount = 1.20 and amount_eur = 1.20 and amount_rsd = 120.00 from public.invoices where id = v_a) and pg_temp.spr_kids(v_a) = 12,
    '20 sign: spread plain edit changed';
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025I', '2027-01-12', 1.20);
  perform pg_temp.spr_plan(v_a, 12, '2027-01-12', 12);
  v_msg := pg_temp.spr_try(format('update public.invoices set amount = 0.30 where id = %L', v_a));
  assert v_msg like '[23514] PLAN_AMOUNT:%', format('20 sign: plan plain edit %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set amount_eur = 0.30 where id = %L', v_a));
  assert v_msg like '[23514] PLAN_AMOUNT:%', format('20 sign: plan plain edit in EUR %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set amount_rsd = 0.30 where id = %L', v_a));
  assert v_msg like '[23514] PLAN_AMOUNT:%', format('20 sign: plan plain edit in RSD %s', v_msg);
  assert (select amount = 1.20 and amount_eur = 1.20 and amount_rsd = 120.00 from public.invoices where id = v_a), '20 sign: plain edit changed';

  -- A Direct payment linked later to a live spread bill is switched off there
  -- and then, and the other bill it pays takes its own cost.
  v_a := pg_temp.spr_bill(v_co, v_pt[31], 'SPR-0031', '2027-01-12', 1000.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[31], 'SPR-0031C', '2027-01-12', 100.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[31], '2027-01-05', 500.00);
  perform pg_temp.spr_link(v_a, v_t, 500.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_t2 := pg_temp.spr_tx(v_co, v_pt[31], '2027-01-06', 500.00);
  perform pg_temp.spr_link(v_b, v_t2, 100.00);
  assert pg_temp.spr_pl(v_pt[31]) = 1500.00, format('20 link: before %s', pg_temp.spr_pl(v_pt[31]));
  execute 'set local role authenticated';
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
  values (v_a, v_t2, 400.00, 40000.00, 400.00);
  execute 'reset role';
  assert (select pl_impact from public.transactions where id = v_t2) = false, '20 link: T2 still on';
  assert (select spread_muted_tx_ids = array[v_t] and spread_later_muted_tx_ids = array[v_t2] from public.invoices where id = v_a), '20 link: the muted lists';
  assert (select pl_impact from public.invoices where id = v_b)
     and (select spread_lifted_bills from public.invoices where id = v_a) = array[v_b], '20 link: C not lifted';
  assert pg_temp.spr_pl(v_pt[31]) = 1100.00, format('20 link: total %s', pg_temp.spr_pl(v_pt[31]));
  -- A payment already muted (by SPR-0031) that is linked to a second spread
  -- bill is left on the first one's list only: it carries no P&L to mute.
  v_inv2 := pg_temp.spr_bill(v_co, v_pt[31], 'SPR-0031S', '2027-01-12', 200.00);
  perform pg_temp.spr_spread(v_inv2, 2, '2027-01-01');
  v_t := pg_temp.spr_tx(v_co, v_pt[31], '2027-01-08', 100.00);
  perform pg_temp.spr_link(v_a, v_t, 50.00);
  assert (select pl_impact from public.transactions where id = v_t) = false, '20 link: T4 still on';
  perform pg_temp.spr_link(v_inv2, v_t, 50.00);
  assert (select (spread_muted_tx_ids || spread_later_muted_tx_ids) is null from public.invoices where id = v_inv2), '20 link: a muted T4 listed again';
  assert (select (spread_muted_tx_ids || spread_later_muted_tx_ids) from public.invoices where id = v_a) = array[(select spread_muted_tx_ids[1] from public.invoices where id = v_a), v_t2, v_t],
    '20 link: the first list';
  assert pg_temp.spr_pl(v_pt[31]) = 1300.00, format('20 link: total with S %s', pg_temp.spr_pl(v_pt[31]));
  -- ... and refused when that payment also pays a document that cannot carry its own cost.
  v_kid := pg_temp.spr_bill(v_co, v_pt[32], 'SPR-0032P', '2027-01-12', 50.00, false);
  insert into public.payroll_postings (company_id, period_month, run_key, total_cost, created_invoice_ids)
  values (v_co, '2027-04-01', 'spr-proba-32', 50.00, array[v_kid]);
  v_inv := pg_temp.spr_tx(v_co, v_pt[32], '2027-01-07', 100.00);
  perform pg_temp.spr_link(v_kid, v_inv, 50.00);
  v_msg := pg_temp.spr_try(format(
    'insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur) values (%L, %L, 50, 5000, 50)',
    v_a, v_inv));
  assert v_msg like '[23514] SPREAD_TX_SHARED:%SPR-0032P%', format('20 link: a payroll bill on the payment %s', v_msg);
  assert not exists (select 1 from public.invoice_transaction_links where invoice_id = v_a and transaction_id = v_inv)
     and (select pl_impact from public.transactions where id = v_inv)
     and cardinality((select (spread_muted_tx_ids || spread_later_muted_tx_ids) from public.invoices where id = v_a)) = 3,
    '20 link: the refused link changed something';
  assert pg_temp.spr_pl(v_pt[31]) = 1300.00 and pg_temp.spr_pl(v_pt[32]) = 100.00,
    format('20 link: totals %s / %s', pg_temp.spr_pl(v_pt[31]), pg_temp.spr_pl(v_pt[32]));
  perform pg_temp.spr_commit_checks();
  perform pg_temp.spr_as(null);
  raise notice '20 ok';

  -- ── 21. budget actual is one share ──
  -- The budget's actuals read v_pl_entries: a 12-month 1000.00 spread shows one
  -- share per month in both books, never the whole cost in one month.
  perform pg_temp.spr_as(v_asst);
  insert into public.partners (name) values ('Probni dobavljač 33') returning id into v_a;
  v_inv := pg_temp.spr_bill(v_co, v_a, 'SPR-0021', '2027-01-31', 1000.00);
  v_r := pg_temp.spr_spread(v_inv, 12, '2027-01-01');
  select array_agg(to_char(pl_date, 'YYYY-MM') order by pl_date), array_agg(s order by pl_date)
    into v_txt, v_amts
    from (select pl_date, sum(amount_eur) as s from public.v_pl_entries
           where company_id = v_co and partner_id = v_a
           group by pl_date) q;
  assert cardinality(v_txt) = 12 and (select count(distinct x) from unnest(v_txt) x) = 12,
    format('21: months %s', v_txt);
  assert v_txt[1] = '2027-01' and v_txt[12] = '2027-12', format('21: months %s', v_txt);
  assert v_amts = array_fill(83.33::numeric, array[11]) || 83.37::numeric, format('21: shares %s', v_amts);
  select array_agg(s order by pl_date) into v_amts
    from (select pl_date, sum(amount_rsd) as s from public.v_pl_entries
           where company_id = v_co and partner_id = v_a group by pl_date) q;
  assert v_amts = array_fill(8333.33::numeric, array[11]) || 8333.37::numeric, format('21: dinar shares %s', v_amts);
  assert not exists (select 1 from unnest(v_amts) a where a = 100000.00), '21: a month holds the whole cost';
  perform pg_temp.spr_commit_checks();
  perform pg_temp.spr_as(null);
  raise notice '21 ok';

  -- ── 22. only the bill's own cost is muted, and OFF gives the bill its own P&L back ──
  perform pg_temp.spr_as(v_admin);
  for i in 34..48 loop
    insert into public.partners (name) values (format('Probni dobavljač %s', i)) returning id into v_inv;
    v_pt := v_pt || v_inv;
  end loop;

  -- An FX gain linked after the spread is set, as BulkImport, BankStatementDialog
  -- and TransactionDialog post it (direct, revenue, P&L on, accrual). The bill
  -- carried its own cost.
  v_a := pg_temp.spr_bill(v_co, v_pt[33], 'SPR-0034', '2027-01-15', 1000.00);
  v_num := pg_temp.spr_pl(v_pt[33]);
  v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert (select spread_prior_pl from public.invoices where id = v_a), '22 gain after: the prior P&L not recorded';
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact)
  values (v_co, v_pt[33], '2027-02-10', 'invoice_payment', 'expense', 'EUR', 990.00, 100, 99000.00, 100, 990.00, false)
  returning id into v_t;
  perform pg_temp.spr_link(v_a, v_t, 990.00);
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category, cf_type)
  values (v_co, v_pt[33], '2027-02-10', 'direct', 'revenue', 'EUR', 10.00, 100, 1000.00, 100, 10.00, true, 'Kursne razlike', 'accrual')
  returning id into v_gain;
  perform pg_temp.spr_link(v_a, v_gain, 10.00);
  v_g := (select sum(amount) from public.v_pl_entries where id = v_gain);
  assert (select pl_impact from public.transactions where id = v_gain) and v_g is not null, '22 gain after: the gain was muted';
  assert (select spread_muted_tx_ids is null from public.invoices where id = v_a), '22 gain after: the gain was listed';
  assert (select sum(e.amount) from public.v_pl_entries e join public.invoices c on c.id = e.id
           where c.parent_invoice_id = v_a) = 1000.00, '22 gain after: the months';
  assert pg_temp.spr_pl(v_pt[33]) = v_num + v_g, format('22 gain after: on %s', pg_temp.spr_pl(v_pt[33]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (select pl_impact and spread_prior_pl is null from public.invoices where id = v_a), format('22 gain after: off, the bill is off %s', v_r);
  assert (select pl_impact from public.transactions where id = v_gain), '22 gain after: off, the gain is off';
  assert exists (select 1 from public.v_pl_entries where id = v_a), '22 gain after: off, the bill is not in the P&L';
  assert pg_temp.spr_pl(v_pt[33]) = v_num + v_g, format('22 gain after: off %s', pg_temp.spr_pl(v_pt[33]));

  -- An FX gain linked before the spread is set.
  v_a := pg_temp.spr_bill(v_co, v_pt[34], 'SPR-0035', '2027-01-15', 1000.00);
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact)
  values (v_co, v_pt[34], '2027-02-10', 'invoice_payment', 'expense', 'EUR', 990.00, 100, 99000.00, 100, 990.00, false)
  returning id into v_t;
  perform pg_temp.spr_link(v_a, v_t, 990.00);
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category, cf_type)
  values (v_co, v_pt[34], '2027-02-10', 'direct', 'revenue', 'EUR', 10.00, 100, 1000.00, 100, 10.00, true, 'Kursne razlike', 'accrual')
  returning id into v_gain;
  perform pg_temp.spr_link(v_a, v_gain, 10.00);
  v_num := pg_temp.spr_pl(v_pt[34]);
  v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert v_r -> 'muted' = '[]'::jsonb, format('22 gain before: on %s', v_r);
  assert (select pl_impact from public.transactions where id = v_gain), '22 gain before: the gain was muted';
  assert (select sum(e.amount) from public.v_pl_entries e join public.invoices c on c.id = e.id
           where c.parent_invoice_id = v_a) = 1000.00, '22 gain before: the months';
  assert pg_temp.spr_pl(v_pt[34]) = v_num, format('22 gain before: on %s, before %s', pg_temp.spr_pl(v_pt[34]), v_num);
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (select pl_impact from public.invoices where id = v_a), format('22 gain before: off, the bill is off %s', v_r);
  assert (select pl_impact from public.transactions where id = v_gain), '22 gain before: off, the gain is off';
  assert pg_temp.spr_pl(v_pt[34]) = v_num, format('22 gain before: off %s, before %s', pg_temp.spr_pl(v_pt[34]), v_num);

  -- A refund linked to a spread bill whose Direct payment carried the cost:
  -- the payment is muted, the refund never.
  v_a := pg_temp.spr_bill(v_co, v_pt[35], 'SPR-0036', '2027-01-15', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[35], '2027-01-16', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 1000.00);
  v_t2 := pg_temp.spr_tx(v_co, v_pt[35], '2027-01-20', -100.00);
  perform pg_temp.spr_link(v_a, v_t2, -100.00);
  v_num := pg_temp.spr_pl(v_pt[35]);
  assert v_num = 900.00, format('22 refund: before %s', v_num);
  v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert v_r -> 'muted' = jsonb_build_array(v_t), format('22 refund: on %s', v_r);
  assert (select not spread_prior_pl from public.invoices where id = v_a), '22 refund: the prior P&L not recorded';
  assert (select pl_impact from public.transactions where id = v_t2), '22 refund: the refund was muted';
  assert (select sum(e.amount) from public.v_pl_entries e join public.invoices c on c.id = e.id
           where c.parent_invoice_id = v_a) = 1000.00, '22 refund: the months';
  assert pg_temp.spr_pl(v_pt[35]) = 900.00, format('22 refund: on %s', pg_temp.spr_pl(v_pt[35]));
  -- The prior P&L is the writer's alone.
  v_msg := pg_temp.spr_try(format('update public.invoices set spread_prior_pl = true where id = %L', v_a));
  assert v_msg like '[42501] SPREAD_WRITER:%', format('22 refund: a client wrote the prior P&L %s', v_msg);
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean, format('22 refund: off %s', v_r);
  assert (select not pl_impact and spread_prior_pl is null from public.invoices where id = v_a), '22 refund: off, the bill is on';
  assert (select pl_impact from public.transactions where id = v_t)
     and (select pl_impact from public.transactions where id = v_t2), '22 refund: off, a payment is off';
  assert pg_temp.spr_pl(v_pt[35]) = 900.00, format('22 refund: off %s', pg_temp.spr_pl(v_pt[35]));

  -- A Direct payment reconciled later to a spread bill that carried its own
  -- cost (link, then the payment's P&L off). It is muted on the later list;
  -- OFF gives the bill its own P&L back and leaves the payment off, as a
  -- payment reconciled to a bill is.
  v_a := pg_temp.spr_bill(v_co, v_pt[36], 'SPR-0037', '2027-01-15', 1000.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_t := pg_temp.spr_tx(v_co, v_pt[36], '2027-02-10', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 1000.00);
  assert (select spread_muted_tx_ids is null and spread_later_muted_tx_ids = array[v_t] and spread_prior_pl
            from public.invoices where id = v_a), '22 reconcile: not on the later list, or the prior changed';
  update public.transactions set pl_impact = false, status = 'reconciled' where id = v_t;
  assert pg_temp.spr_pl(v_pt[36]) = 1000.00, format('22 reconcile: on %s', pg_temp.spr_pl(v_pt[36]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (select pl_impact and spread_later_muted_tx_ids is null from public.invoices where id = v_a)
     and (select not pl_impact from public.transactions where id = v_t), format('22 reconcile: off %s', v_r);
  assert pg_temp.spr_pl(v_pt[36]) = 1000.00, format('22 reconcile: off %s', pg_temp.spr_pl(v_pt[36]));

  -- The same with a plain link, as TransactionDialog or BankStatementDialog
  -- writes it (an annual licence entered by hand, spread, paid by card).
  v_a := pg_temp.spr_bill(v_co, v_pt[39], 'SPR-0040', '2027-01-15', 1000.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_t := pg_temp.spr_tx(v_co, v_pt[39], '2027-02-10', 1000.00);
  execute 'set local role authenticated';
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
  values (v_a, v_t, 1000.00, 100000.00, 1000.00);
  execute 'reset role';
  assert (select pl_impact from public.transactions where id = v_t) = false, '22 card: the payment still on';
  update public.transactions set pl_impact = true, note = 'ponovo sačuvano' where id = v_t;
  assert (select pl_impact from public.transactions where id = v_t) = false, '22 card: a re-save turned the payment on';
  assert (select sum(e.amount) from public.v_pl_entries e join public.invoices c on c.id = e.id
           where c.parent_invoice_id = v_a) = 1000.00, '22 card: the months';
  assert pg_temp.spr_pl(v_pt[39]) = 1000.00, format('22 card: on %s', pg_temp.spr_pl(v_pt[39]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (select pl_impact from public.invoices where id = v_a)
     and (select not pl_impact from public.transactions where id = v_t), format('22 card: off %s', v_r);
  assert pg_temp.spr_pl(v_pt[39]) = 1000.00, format('22 card: off %s', pg_temp.spr_pl(v_pt[39]));

  -- ... and when a later set_invoice_spread mutes it (the payment's P&L came
  -- on after the link).
  v_a := pg_temp.spr_bill(v_co, v_pt[40], 'SPR-0041', '2027-01-15', 1000.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_t := pg_temp.spr_tx(v_co, v_pt[40], '2027-02-10', 1000.00, false);
  perform pg_temp.spr_link(v_a, v_t, 1000.00);
  update public.transactions set pl_impact = true where id = v_t;
  v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert v_r -> 'muted' = jsonb_build_array(v_t)
     and (select spread_muted_tx_ids is null and spread_later_muted_tx_ids = array[v_t] and spread_prior_pl
            from public.invoices where id = v_a), format('22 later set: on %s', v_r);
  assert pg_temp.spr_pl(v_pt[40]) = 1000.00, format('22 later set: on %s', pg_temp.spr_pl(v_pt[40]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (select pl_impact from public.invoices where id = v_a)
     and (select not pl_impact from public.transactions where id = v_t), format('22 later set: off %s', v_r);
  assert pg_temp.spr_pl(v_pt[40]) = 1000.00, format('22 later set: off %s', pg_temp.spr_pl(v_pt[40]));

  -- A first instalment of 400.00 on a 1000.00 bill, reconciled and plainly
  -- linked: 1000.00 throughout, and after OFF the bill on, the payment off.
  for i in 41..42 loop
    v_a := pg_temp.spr_bill(v_co, v_pt[i], format('SPR-00%s', i + 1), '2027-01-15', 1000.00);
    perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
    v_t := pg_temp.spr_tx(v_co, v_pt[i], '2027-02-10', 400.00);
    execute 'set local role authenticated';
    insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
    values (v_a, v_t, 400.00, 40000.00, 400.00);
    if i = 41 then
      update public.transactions set pl_impact = false, status = 'reconciled' where id = v_t;
    end if;
    execute 'reset role';
    assert (select pl_impact from public.transactions where id = v_t) = false, format('22 partial %s: the payment on', i);
    assert pg_temp.spr_pl(v_pt[i]) = 1000.00, format('22 partial %s: on %s', i, pg_temp.spr_pl(v_pt[i]));
    v_r := pg_temp.spr_spread(v_a, null, null);
    assert (select pl_impact from public.invoices where id = v_a)
       and (select not pl_impact from public.transactions where id = v_t), format('22 partial %s: off %s', i, v_r);
    assert pg_temp.spr_pl(v_pt[i]) = 1000.00, format('22 partial %s: off %s', i, pg_temp.spr_pl(v_pt[i]));
  end loop;

  -- Deleted after a later mute: the bill carries nothing, the payment what it paid.
  v_a := pg_temp.spr_bill(v_co, v_pt[43], 'SPR-0044', '2027-01-15', 1000.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_t := pg_temp.spr_tx(v_co, v_pt[43], '2027-02-10', 400.00);
  perform pg_temp.spr_link(v_a, v_t, 400.00);
  assert (select pl_impact from public.transactions where id = v_t) = false, '22 delete later: the payment on';
  execute 'set local role authenticated';
  assert public.soft_delete_row('invoices', v_a, v_admin), '22 delete later: soft_delete_row answered false';
  execute 'reset role';
  assert (select deleted_at is not null from public.invoices where id = v_a)
     and (select pl_impact from public.transactions where id = v_t), '22 delete later: the payment stayed off';
  assert pg_temp.spr_pl(v_pt[43]) = 400.00, format('22 delete later: total %s', pg_temp.spr_pl(v_pt[43]));

  -- A bill whose Direct payment carried the cost, and a second payment linked
  -- after the first ON: the bill comes back off, so both payments come back on.
  v_a := pg_temp.spr_bill(v_co, v_pt[44], 'SPR-0045', '2027-01-15', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[44], '2027-01-16', 800.00);
  perform pg_temp.spr_link(v_a, v_t, 800.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_t2 := pg_temp.spr_tx(v_co, v_pt[44], '2027-02-10', 200.00);
  perform pg_temp.spr_link(v_a, v_t2, 200.00);
  assert (select spread_muted_tx_ids = array[v_t] and spread_later_muted_tx_ids = array[v_t2] from public.invoices where id = v_a),
    '22 off bill later: the lists';
  assert pg_temp.spr_pl(v_pt[44]) = 1000.00, format('22 off bill later: on %s', pg_temp.spr_pl(v_pt[44]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean and (select not pl_impact from public.invoices where id = v_a)
     and (select bool_and(pl_impact) from public.transactions where id in (v_t, v_t2)), format('22 off bill later: off %s', v_r);
  assert pg_temp.spr_pl(v_pt[44]) = 1000.00, format('22 off bill later: off %s', pg_temp.spr_pl(v_pt[44]));

  -- The same, but the later payment (300.00) also pays bill C, which carries
  -- its own cost, so it cannot come back: the bill comes back on and every
  -- payment stays off (1000.00 + C 100.00).
  v_a := pg_temp.spr_bill(v_co, v_pt[45], 'SPR-0046', '2027-01-15', 1000.00, false);
  v_b := pg_temp.spr_bill(v_co, v_pt[46], 'SPR-0046C', '2027-01-15', 100.00);
  v_t := pg_temp.spr_tx(v_co, v_pt[45], '2027-01-20', 800.00);
  perform pg_temp.spr_link(v_a, v_t, 800.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_t2 := pg_temp.spr_tx(v_co, v_pt[45], '2027-03-20', 300.00);
  perform pg_temp.spr_link(v_b, v_t2, 100.00);
  perform pg_temp.spr_link(v_a, v_t2, 200.00);
  assert (select spread_muted_tx_ids = array[v_t] and spread_later_muted_tx_ids = array[v_t2] from public.invoices where id = v_a),
    '22 later shared: the lists';
  assert pg_temp.spr_pl(v_pt[45]) + pg_temp.spr_pl(v_pt[46]) = 1100.00,
    format('22 later shared: on %s', pg_temp.spr_pl(v_pt[45]) + pg_temp.spr_pl(v_pt[46]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean = false and (select pl_impact from public.invoices where id = v_a)
     and (select bool_and(not pl_impact) from public.transactions where id in (v_t, v_t2)), format('22 later shared: off %s', v_r);
  assert pg_temp.spr_pl(v_pt[45]) + pg_temp.spr_pl(v_pt[46]) = 1100.00,
    format('22 later shared: off %s', pg_temp.spr_pl(v_pt[45]) + pg_temp.spr_pl(v_pt[46]));

  -- Only the bill's own cost, at ON and at a later link, on a bill whose
  -- Direct payment carried it: an FX loss (expense, accrual), a rebate
  -- (revenue, not accrual) and a refund (expense, the other sign) keep their
  -- own P&L; the payment alone is muted.
  v_a := pg_temp.spr_bill(v_co, v_pt[37], 'SPR-0038', '2027-01-15', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[37], '2027-01-16', 900.00);
  perform pg_temp.spr_link(v_a, v_t, 900.00);
  v_txt := '{}';
  for i in 1..6 loop
    insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                     exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category, cf_type)
    values (v_co, v_pt[37], '2027-01-17', 'direct',
            case when i in (2, 5) then 'revenue' else 'expense' end, 'EUR',
            case when i in (3, 6) then -10.00 else 10.00 end, 100,
            case when i in (3, 6) then -1000.00 else 1000.00 end, 100,
            case when i in (3, 6) then -10.00 else 10.00 end,
            true, 'Kursne razlike', case when i in (1, 4) then 'accrual' end)
    returning id into v_gain;
    v_txt := v_txt || v_gain::text;
    if i = 4 then
      v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
      assert v_r -> 'muted' = jsonb_build_array(v_t), format('22 own cost: on %s', v_r);
    end if;
    perform pg_temp.spr_link(v_a, v_gain, case when i in (3, 6) then -10.00 else 10.00 end);
  end loop;
  assert (select spread_muted_tx_ids from public.invoices where id = v_a) = array[v_t], '22 own cost: the list';
  assert (select bool_and(pl_impact) and count(*) = 6 from public.transactions where id = any (v_txt::uuid[])),
    '22 own cost: a loss, a rebate or a refund was muted';
  v_g := (select sum(amount) from public.v_pl_entries where id = any (v_txt::uuid[]));
  assert (select count(*) from public.v_pl_entries where id = any (v_txt::uuid[])) = 6, '22 own cost: not all six in the P&L';
  assert pg_temp.spr_pl(v_pt[37]) = 1000.00 + v_g, format('22 own cost: on %s', pg_temp.spr_pl(v_pt[37]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean and (select not pl_impact from public.invoices where id = v_a)
     and (select pl_impact from public.transactions where id = v_t), format('22 own cost: off %s', v_r);
  assert pg_temp.spr_pl(v_pt[37]) = 900.00 + v_g, format('22 own cost: off %s', pg_temp.spr_pl(v_pt[37]));

  -- A bill that carried its own cost AND whose Direct payment carried it too
  -- (counted twice before the spread): ON mutes the payment, a re-spread keeps
  -- the bill's own P&L as it was first, and OFF gives both back as they were.
  v_a := pg_temp.spr_bill(v_co, v_pt[38], 'SPR-0039', '2027-01-15', 1000.00);
  v_t := pg_temp.spr_tx(v_co, v_pt[38], '2027-01-16', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 1000.00);
  v_num := pg_temp.spr_pl(v_pt[38]);
  assert v_num = 2000.00, format('22 both on: before %s', v_num);
  v_r := pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert v_r -> 'muted' = jsonb_build_array(v_t), format('22 both on: on %s', v_r);
  v_r := pg_temp.spr_spread(v_a, 6, '2027-02-01');
  assert (select spread_prior_pl from public.invoices where id = v_a), '22 both on: the re-spread lost the prior P&L';
  assert pg_temp.spr_pl(v_pt[38]) = 1000.00, format('22 both on: on %s', pg_temp.spr_pl(v_pt[38]));
  -- A later payment of 300.00 pays 200.00 of this bill and 100.00 of bill C,
  -- which booked no cost: muted onto the later list, C lifted.
  v_b := pg_temp.spr_bill(v_co, v_pt[38], 'SPR-0039C', '2027-01-15', 100.00, false);
  v_t2 := pg_temp.spr_tx(v_co, v_pt[38], '2027-02-10', 300.00);
  perform pg_temp.spr_link(v_b, v_t2, 100.00);
  perform pg_temp.spr_link(v_a, v_t2, 200.00);
  assert (select spread_later_muted_tx_ids = array[v_t2] and spread_lifted_bills = array[v_b] from public.invoices where id = v_a)
     and (select pl_impact from public.invoices where id = v_b), '22 both on: the later payment';
  assert pg_temp.spr_pl(v_pt[38]) = 1100.00, format('22 both on: with C %s', pg_temp.spr_pl(v_pt[38]));
  v_r := pg_temp.spr_spread(v_a, null, null);
  assert (v_r ->> 'restored')::boolean and (select pl_impact from public.invoices where id = v_a)
     and (select pl_impact from public.transactions where id = v_t), format('22 both on: off %s', v_r);
  -- The bill comes back on: the later payment stays off, and C keeps its cost.
  assert (select not pl_impact from public.transactions where id = v_t2)
     and (select pl_impact from public.invoices where id = v_b), '22 both on: off, the later payment or C';
  assert pg_temp.spr_pl(v_pt[38]) = v_num + 100.00, format('22 both on: off %s', pg_temp.spr_pl(v_pt[38]));
  -- ... and no client inserts the prior P&L either.
  v_msg := pg_temp.spr_try(format(
    'insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, amount_eur, spread_prior_pl) '
    'values (%L, %L, %L, %L, %L, %L, 1, 100, 1, true)', v_co, v_pt[38], 'SPR-0039X', '2027-01-15', 'expense', 'EUR'));
  assert v_msg like '[42501] SPREAD_WRITER:%', format('22 both on: a client inserted the prior P&L %s', v_msg);

  -- A plan needs both books, as a spread does.
  v_a := pg_temp.spr_bill_b(v_co, v_pt[25], 'SPR-0025K', '2027-01-12', 'EUR', 100.00, 10000.00, null);
  v_msg := pg_temp.spr_try(format('select public.set_invoice_plan(%L, 4, %L, 12)', v_a, '2027-01-12'));
  assert v_msg like '[23514] PLAN_NO_BOOK: Faktura SPR-0025K nema iznos u dinarima ili u evrima, pa se rate ne bi sabrale u knjigama. Prvo joj upišite kurs. Ništa nije sačuvano.%',
    format('22 PLAN_NO_BOOK: %s', v_msg);
  assert (select plan_count is null from public.invoices where id = v_a)
     and not exists (select 1 from public.invoice_instalments where invoice_id = v_a), '22 PLAN_NO_BOOK: changed';
  v_a := pg_temp.spr_bill(v_co, v_pt[25], 'SPR-0025L', '2027-01-12', 100.00);
  perform pg_temp.spr_plan(v_a, 4, '2027-01-12', 12);
  v_msg := pg_temp.spr_try(format('update public.invoices set amount_eur = null, eur_rate = null where id = %L', v_a));
  assert v_msg like '[23514] PLAN_NO_BOOK:%', format('22 PLAN_NO_BOOK: a plain edit of the euros %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set amount_rsd = null, exchange_rate = null where id = %L', v_a));
  assert v_msg like '[23514] PLAN_NO_BOOK:%', format('22 PLAN_NO_BOOK: a plain edit of the dinars %s', v_msg);
  assert (select amount_eur = 100.00 and amount_rsd = 10000.00 from public.invoices where id = v_a), '22 PLAN_NO_BOOK: a plain edit changed';
  perform pg_temp.spr_commit_checks();
  perform pg_temp.spr_as(null);
  raise notice '22 ok';

  -- ── 23. FlowBase's invoice dialog delete (delete_invoice_cascade) ──
  perform pg_temp.spr_as(v_admin);

  -- A spread whose Direct payment it muted: the dry run says how many months
  -- would go and changes nothing; the delete takes the months, unlinks the
  -- payment and gives it its P&L back. The cost is the payment's again.
  v_a := pg_temp.spr_bill(v_co, v_pt[47], 'SPR-0047', '2027-01-15', 1000.00, false);
  v_t := pg_temp.spr_tx(v_co, v_pt[47], '2027-01-16', 1000.00);
  perform pg_temp.spr_link(v_a, v_t, 1000.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  assert pg_temp.spr_pl(v_pt[47]) = 1000.00, '23: on';
  execute 'set local role authenticated';
  v_r := public.delete_invoice_cascade(v_a, true);
  execute 'reset role';
  assert (v_r ->> 'spread_months_deleted')::int = 12 and (v_r ->> 'payments_unlinked')::int = 1, format('23 dry: %s', v_r);
  assert pg_temp.spr_kids(v_a) = 12 and (select deleted_at is null from public.invoices where id = v_a)
     and (select not pl_impact from public.transactions where id = v_t), '23 dry: changed something';
  execute 'set local role authenticated';
  v_r := public.delete_invoice_cascade(v_a, false);
  execute 'reset role';
  assert (v_r ->> 'spread_months_deleted')::int = 12, format('23: %s', v_r);
  assert (select deleted_at is not null and deleted_by = v_admin from public.invoices where id = v_a), '23: the parent';
  assert (select count(*) = 12 and bool_and(deleted_at is not null and deleted_by = v_admin)
            from public.invoices where parent_invoice_id = v_a), '23: the months';
  assert not exists (select 1 from public.invoice_transaction_links where invoice_id = v_a), '23: the link';
  assert (select pl_impact from public.transactions where id = v_t), '23: the payment stayed off';
  assert pg_temp.spr_pl(v_pt[47]) = 1000.00, format('23: total %s', pg_temp.spr_pl(v_pt[47]));

  -- A month of a spread is refused, dry run too; the answer of a bill with no
  -- spread says 0.
  v_a := pg_temp.spr_bill(v_co, v_pt[47], 'SPR-0047B', '2027-01-15', 1200.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  select id into v_kid from public.invoices where parent_invoice_id = v_a order by invoice_date, id limit 1;
  v_msg := pg_temp.spr_try(format('select public.delete_invoice_cascade(%L, true)', v_kid));
  assert v_msg like '[23514] SPREAD_CHILD: Ovaj red je mesec 1 od 12 fakture SPR-0047B%', format('23 child dry: %s', v_msg);
  v_msg := pg_temp.spr_try(format('select public.delete_invoice_cascade(%L, false)', v_kid));
  assert v_msg like '[23514] SPREAD_CHILD:%', format('23 child: %s', v_msg);
  assert pg_temp.spr_kids(v_a) = 12, '23 child: a month went';
  -- A credited spread: the note goes first, then the months, then the bill.
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, document_type, adjusts_invoice_id)
  values (v_co, v_pt[47], 'SPR-0047B-KO', '2027-02-10', 'expense', 'EUR', -200.00, 100, -20000.00, 100, -200.00,
          'credit_note', v_a);
  assert pg_temp.spr_pl(v_pt[47]) = 2000.00, format('23 credited: on %s', pg_temp.spr_pl(v_pt[47]));
  execute 'set local role authenticated';
  v_r := public.delete_invoice_cascade(v_a, false);
  execute 'reset role';
  assert (v_r ->> 'spread_months_deleted')::int = 12 and v_r -> 'notes_deleted' = '["SPR-0047B-KO"]'::jsonb,
    format('23 credited: %s', v_r);
  assert pg_temp.spr_kids(v_a) = 0, '23 credited: a month is live';
  assert pg_temp.spr_pl(v_pt[47]) = 1000.00, format('23 credited: total %s', pg_temp.spr_pl(v_pt[47]));
  -- A payroll payable's child (its parent no spread) is deleted as before.
  v_b := pg_temp.spr_bill(v_co, v_pt[47], 'SPR-0047P', '2027-01-12', 50.00, false);
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, exchange_rate,
                               amount_rsd, eur_rate, amount_eur, pl_impact, parent_invoice_id)
  values (v_co, v_pt[47], null, '2027-01-12', 'expense', 'EUR', 50.00, 100, 5000.00, 100, 50.00, true, v_b)
  returning id into v_kid;
  execute 'set local role authenticated';
  v_r := public.delete_invoice_cascade(v_kid, false);
  execute 'reset role';
  assert (v_r ->> 'spread_months_deleted')::int = 0 and (select deleted_at is not null from public.invoices where id = v_kid),
    format('23 payroll child: %s', v_r);
  perform pg_temp.spr_commit_checks();
  perform pg_temp.spr_as(null);
  raise notice '23 ok';

  -- ── 24. a spread or planned bill keeps its type and document type ──
  -- Its months and instalments are a supplier bill's: a bill turned into
  -- revenue or a proforma under them would leave them stranded, and the OFF
  -- of either call refuses a bill that is not a supplier bill any more. So
  -- the type and the document type are locked while either is on, for the
  -- writer flag too; turned off, they can change again.
  perform pg_temp.spr_as(v_admin);
  insert into public.partners (name) values ('Probni dobavljač 49') returning id into v_inv;
  v_pt := v_pt || v_inv;
  v_a := pg_temp.spr_bill(v_co, v_pt[array_length(v_pt, 1)], 'SPR-0049', '2027-01-15', 1200.00);
  perform pg_temp.spr_spread(v_a, 12, '2027-01-01');
  v_msg := pg_temp.spr_try(format('update public.invoices set type = %L where id = %L', 'revenue', v_a));
  assert v_msg like '[23514] SPREAD_TYPE_LOCKED: Faktura SPR-0049 ima raspoređen trošak ili plaćanje na rate, pa joj se ne menja ni smer ni vrsta dokumenta. Prvo isključite „Rasporedi trošak“ i „Plaćanje na rate“. Ništa nije sačuvano.%',
    format('24 spread, type: %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set document_type = %L where id = %L', 'proforma', v_a));
  assert v_msg like '[23514] SPREAD_TYPE_LOCKED:%', format('24 spread, document type: %s', v_msg);
  -- The writer flag does not open it.
  v_msg := null;
  begin
    perform set_config('flowbase.spread_writer', 'on', true);
    update public.invoices set type = 'revenue' where id = v_a;
  exception when others then
    v_msg := sqlerrm;
  end;
  perform set_config('flowbase.spread_writer', '', true);
  assert v_msg like 'SPREAD_TYPE_LOCKED:%', format('24 spread, type under the flag: %s', v_msg);
  assert (select type = 'expense' and document_type = 'invoice' from public.invoices where id = v_a)
     and pg_temp.spr_kids(v_a) = 12, '24 spread: changed';
  -- Anything else is edited as before, the same type written back included.
  v_msg := pg_temp.spr_try(format('update public.invoices set note = %L, type = %L, document_type = %L where id = %L',
                                  'izmenjena napomena', 'expense', 'invoice', v_a));
  assert v_msg = 'none', format('24 spread, a plain edit: %s', v_msg);
  -- Off, the type changes again.
  perform pg_temp.spr_spread(v_a, null, null);
  v_msg := pg_temp.spr_try(format('update public.invoices set document_type = %L where id = %L', 'proforma', v_a));
  assert v_msg = 'none', format('24 spread off, document type: %s', v_msg);

  -- A plan locks it too.
  v_b := pg_temp.spr_bill(v_co, v_pt[array_length(v_pt, 1)], 'SPR-0049P', '2027-01-15', 300.00);
  perform pg_temp.spr_plan(v_b, 3, '2027-01-15', 15);
  v_msg := pg_temp.spr_try(format('update public.invoices set type = %L where id = %L', 'revenue', v_b));
  assert v_msg like '[23514] SPREAD_TYPE_LOCKED: Faktura SPR-0049P %', format('24 plan, type: %s', v_msg);
  v_msg := pg_temp.spr_try(format('update public.invoices set document_type = %L where id = %L', 'proforma', v_b));
  assert v_msg like '[23514] SPREAD_TYPE_LOCKED:%', format('24 plan, document type: %s', v_msg);
  assert (select type = 'expense' and document_type = 'invoice' and plan_count = 3 from public.invoices where id = v_b),
    '24 plan: changed';
  perform pg_temp.spr_plan(v_b, null, null, null);
  v_msg := pg_temp.spr_try(format('update public.invoices set type = %L where id = %L', 'revenue', v_b));
  assert v_msg = 'none', format('24 plan off, type: %s', v_msg);
  perform pg_temp.spr_commit_checks();
  perform pg_temp.spr_as(null);
  raise notice '24 ok';

  raise notice 'ALL TESTS PASSED';
end $$;
