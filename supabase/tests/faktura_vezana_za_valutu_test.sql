-- Tests for 20261212120000_faktura_vezana_za_valutu.sql
-- (FlowBase's port of Mintflow's indexed_invoices_test.sql, sections 0-4,
-- with both books -- amount_rsd and amount_eur -- where Mintflow keeps
-- amount_usd, and one case more: an advance deducted on the bill itself).
--
-- Run against a database that has the migration applied:
--   psql -X -v ON_ERROR_STOP=1 -d <kit> -f supabase/tests/faktura_vezana_za_valutu_test.sql
-- The script opens ONE transaction and rolls it back. Fixtures only, all
-- invented (company "Test indeks (TEST-IDX)", partners "Probni partner
-- indeksa NN", one administrator, round made-up figures). Every view read
-- switches to `authenticated` with the administrator's claims, so
-- v_invoice_status is read under the policies as the browser reads it. Every
-- figure is asserted with `=`, never with a tolerance. Ends with ALL TESTS
-- PASSED.
--
-- Money: unless a case says otherwise, RSD bills at 120 dinars a euro.
--
-- What it holds:
--   1. the constraint: index_currency and index_amount null together; when
--      set, a three-letter upper-case code other than the invoice's currency,
--      an amount of the invoice's sign (never 0) and is_indexed true; a legacy
--      is_indexed row with neither is allowed;
--   2. remaining_index = round(index_amount * the own-currency remainder /
--      amount, 2): no payment, partial payments, a credit note, paid in full,
--      within the closing tolerance, overpaid, a customer invoice, a planned
--      bill (the whole remainder, not what is due this month), a cross pair,
--      an advance invoice (not owed), an advance deducted on the bill;
--   3. every old column of an indexed bill reads as its plain twin's, and a
--      plain or legacy row reads the three new columns as null;
--   4. a currency-difference entry goes with its payment-invoice pair: the
--      link deleted (i), the payment soft-deleted (ii) -- also through
--      soft_delete_row --, the payment no longer an invoice payment (iii);
--      its own link deleted with it; an entry deleted by itself, an
--      ordinary edit, a link's figure changed and another pair touch
--      nothing; the two columns are null together.
--   5. the three interactions the migration's header promises: a closed
--      period refuses the release (and the link delete with it);
--      delete_statement_cascade releases the entries of the statement's
--      payments; a paired gain linked to a spread bill is never muted, while
--      the bill's own cost linked the same way is.

\set ON_ERROR_STOP on

begin;

create or replace function pg_temp.idx_as(p_who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_who::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_who is null then '' else jsonb_build_object('sub', p_who, 'role', 'authenticated')::text end, true);
end $$;

-- A top-level invoice with both books, P&L on (off for an advance invoice or a proforma). p_icur/p_iamt null make a
-- plain one; p_flag is is_indexed.
create or replace function pg_temp.idx_bill(p_co uuid, p_pt uuid, p_no text, p_cur text, p_amt numeric, p_rsd numeric,
                                            p_eur numeric, p_icur text, p_iamt numeric, p_flag boolean,
                                            p_type text default 'expense', p_date date default '2026-10-05',
                                            p_doc text default 'invoice')
returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category,
                               pl_subcategory, department, expense_description, cf_type, note, is_indexed,
                               index_currency, index_amount, document_type)
  values (p_co, p_pt, p_no, p_date, p_date, p_type, p_cur, p_amt,
          case when p_amt = 0 then null else round(p_rsd / p_amt, 6) end, p_rsd,
          case when p_eur = 0 then null else round(p_rsd / p_eur, 6) end, p_eur,
          p_doc not in ('advance_invoice', 'proforma'), 'Kategorija A', 'A1', 'Razvoj', 'Probna licenca', 'one_time',
          'probna napomena', p_flag, p_icur, p_iamt, p_doc)
  returning id into v;
  return v;
end $$;

-- A payment of p_amt in the invoice's currency (P&L off), linked in full; its dinars and euros at the invoice's ratios.
create or replace function pg_temp.idx_pay(p_inv uuid, p_amt numeric) returns void language plpgsql as $$
declare v_tx uuid; b record; v_rsd numeric; v_eur numeric;
begin
  select * into b from public.invoices where id = p_inv;
  v_rsd := round(p_amt * b.amount_rsd / b.amount, 2);
  v_eur := round(p_amt * b.amount_eur / b.amount, 2);
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category)
  values (b.company_id, b.partner_id, '2026-11-02', 'direct', case when b.type = 'revenue' then 'revenue' else 'expense' end,
          b.currency, p_amt, b.exchange_rate, v_rsd, b.eur_rate, v_eur, false, 'Kategorija A')
  returning id into v_tx;
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
  values (p_inv, v_tx, p_amt, v_rsd, v_eur);
end $$;

-- A credit note of p_amt (negative) against the invoice; p_iamt its own index amount (null: plain).
create or replace function pg_temp.idx_credit(p_inv uuid, p_no text, p_amt numeric, p_iamt numeric) returns uuid language plpgsql as $$
declare v uuid; b record;
begin
  select * into b from public.invoices where id = p_inv;
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, due_date, type, currency,
                               amount, exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, document_type,
                               adjusts_invoice_id, is_indexed, index_currency, index_amount)
  values (b.company_id, b.partner_id, p_no, '2026-10-20', '2026-10-20', b.type, b.currency, p_amt, b.exchange_rate,
          round(p_amt * b.amount_rsd / b.amount, 2), b.eur_rate, round(p_amt * b.amount_eur / b.amount, 2),
          true, 'credit_note', p_inv, p_iamt is not null, case when p_iamt is not null then b.index_currency end, p_iamt)
  returning id into v;
  return v;
end $$;

-- The invoice's row of v_invoice_status, read as `authenticated`.
create or replace function pg_temp.idx_row(p_inv uuid) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  select to_jsonb(v) into r from public.v_invoice_status v where v.id = p_inv;
  execute 'reset role';
  return r;
end $$;

-- An indexed row and its plain twin read every old column alike.
create or replace function pg_temp.idx_same(p_a uuid, p_b uuid) returns boolean language sql as $$
  select (pg_temp.idx_row(p_a) - array['id', 'invoice_number', 'index_currency', 'index_amount', 'remaining_index'])
       = (pg_temp.idx_row(p_b) - array['id', 'invoice_number', 'index_currency', 'index_amount', 'remaining_index'])
$$;

-- Runs one statement as the owner; 'none', or the sqlstate and the constraint it broke.
create or replace function pg_temp.idx_try(p_sql text) returns text language plpgsql as $$
declare v_state text; v_con text;
begin
  begin
    execute p_sql;
    return 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_con = constraint_name;
    return v_state || ' ' || coalesce(v_con, '');
  end;
end $$;

create or replace function pg_temp.idx_plan(p_inv uuid, p_n int, p_first date, p_day int) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  r := public.set_invoice_plan(p_inv, p_n, p_first, p_day);
  execute 'reset role';
  return r;
end $$;

-- A payment (invoice_payment, P&L off) of the invoice's currency, linked for p_amt; returns its id.
create or replace function pg_temp.idx_payment(p_inv uuid, p_amt numeric) returns uuid language plpgsql as $$
declare v_tx uuid; b record;
begin
  select * into b from public.invoices where id = p_inv;
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact)
  values (b.company_id, b.partner_id, '2026-11-02', 'invoice_payment', 'expense', b.currency, p_amt,
          1, p_amt, 120, round(p_amt / 120, 2), false)
  returning id into v_tx;
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
  values (p_inv, v_tx, p_amt, round(p_amt * b.amount_rsd / b.amount, 2), round(p_amt * b.amount_eur / b.amount, 2));
  return v_tx;
end $$;

-- A currency-difference entry of p_amt booked with (p_tx, p_inv), as the client writes it; linked to the invoice
-- (a gain on a bill, an accrual) when p_linked. Returns its id.
create or replace function pg_temp.idx_diff(p_tx uuid, p_inv uuid, p_amt numeric, p_linked boolean) returns uuid language plpgsql as $$
declare v uuid; b record;
begin
  select * into b from public.invoices where id = p_inv;
  insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                   exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category, cf_type,
                                   status, note, index_difference_of_tx, index_difference_of_invoice)
  values (b.company_id, b.partner_id, '2026-11-02', 'direct', case when p_linked then 'revenue' else 'expense' end,
          b.currency, p_amt, 1, p_amt, 120, round(p_amt / 120, 2), true, 'Finansije', 'accrual', 'posted',
          'probna razlika', p_tx, p_inv)
  returning id into v;
  if p_linked then
    insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
    values (p_inv, v, p_amt, round(p_amt * b.amount_rsd / b.amount, 2), round(p_amt * b.amount_eur / b.amount, 2));
  end if;
  return v;
end $$;

-- Whether a transaction is live, and how many links it holds.
create or replace function pg_temp.idx_live(p_tx uuid) returns boolean language sql as $$
  select t.deleted_at is null from public.transactions t where t.id = p_tx
$$;
create or replace function pg_temp.idx_links(p_tx uuid) returns bigint language sql as $$
  select count(*) from public.invoice_transaction_links l where l.transaction_id = p_tx
$$;

create or replace function pg_temp.idx_commit_checks() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end $$;

do $$
declare
  v_co    uuid := 'c0000000-0000-4000-8000-0000000006d1';
  v_admin uuid := 'a0000000-0000-4000-8000-0000000006d1';
  v_pt    uuid[];
  v_old   text[] := array['id', 'invoice_number', 'invoice_date', 'due_date', 'type', 'currency', 'amount',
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
  v_cols  text[];
  v_inv   uuid;
  v_twin  uuid;
  v_cn    uuid;
  v_prj   uuid;
  v_r     jsonb;
  v_got   text;
  v_res   text;
  v_n     bigint;
  i       int;
begin
  -- ── 0. the columns are there, typed as the spec says ──
  perform v.index_currency, v.index_amount, v.remaining_index from public.v_invoice_status v limit 1;
  assert (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = 'public.invoices'::regclass and a.attname = 'index_currency' and not a.attisdropped) = 'text',
    '0: invoices.index_currency is not text';
  assert (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
           where a.attrelid = 'public.invoices'::regclass and a.attname = 'index_amount' and not a.attisdropped) = 'numeric(14,2)',
    '0: invoices.index_amount is not numeric(14,2)';
  select array_agg(a.attname::text order by a.attnum) into v_cols
    from pg_attribute a where a.attrelid = 'public.v_invoice_status'::regclass and a.attnum > 0 and not a.attisdropped;
  assert v_cols = v_old || array['index_currency', 'index_amount', 'remaining_index'],
    format('0: v_invoice_status columns %s', v_cols);
  assert coalesce((select option_value::boolean from pg_class c join pg_namespace n on n.oid = c.relnamespace,
                     pg_options_to_table(c.reloptions) where n.nspname = 'public' and c.relname = 'v_invoice_status'
                     and option_name = 'security_invoker'), false), '0: v_invoice_status is not security_invoker';
  assert has_table_privilege('authenticated', 'public.v_invoice_status', 'select'), '0: authenticated cannot read the view';
  assert not has_table_privilege('anon', 'public.v_invoice_status', 'select'), '0: anon can read the view';
  raise notice '0 ok';

  insert into public.companies (id, name, country, currency) values (v_co, 'Test indeks (TEST-IDX)', 'Srbija', 'RSD');
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  values (v_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'idx-admin@example.invalid', now(), now());
  insert into public.profiles (id, full_name, email, role, company_access) values
    (v_admin, 'Test administrator', 'idx-admin@example.invalid', 'administrator', '{}');
  for i in 1..30 loop
    insert into public.partners (name) values (format('Probni partner indeksa %s', lpad(i::text, 2, '0'))) returning id into v_inv;
    v_pt := v_pt || v_inv;
  end loop;
  perform pg_temp.idx_as(v_admin);

  -- ── 1. the constraint ──
  -- 1a. plain, and a legacy is_indexed row with neither: allowed.
  v_inv := pg_temp.idx_bill(v_co, v_pt[1], 'IDX-1A', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  v_inv := pg_temp.idx_bill(v_co, v_pt[1], 'IDX-1A-L', 'RSD', 120000.00, 120000.00, 1000.00, null, null, true);
  v_inv := pg_temp.idx_bill(v_co, v_pt[1], 'IDX-1A-N', 'RSD', 120000.00, 120000.00, 1000.00, null, null, null);
  -- 1b. indexed: allowed.
  v_inv := pg_temp.idx_bill(v_co, v_pt[1], 'IDX-1B', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  -- 1c. one without the other, the same currency, the wrong sign, zero, a bad code, the flag off or null.
  for v_got, v_r in
    select * from (values
      ('IDX-1C-1', jsonb_build_object('icur', 'EUR', 'iamt', null, 'flag', true)),
      ('IDX-1C-2', jsonb_build_object('icur', null, 'iamt', 1000.00, 'flag', true)),
      ('IDX-1C-3', jsonb_build_object('icur', 'RSD', 'iamt', 1000.00, 'flag', true)),
      ('IDX-1C-4', jsonb_build_object('icur', 'EUR', 'iamt', -1000.00, 'flag', true)),
      ('IDX-1C-5', jsonb_build_object('icur', 'EUR', 'iamt', 0, 'flag', true)),
      ('IDX-1C-6', jsonb_build_object('icur', 'eur', 'iamt', 1000.00, 'flag', true)),
      ('IDX-1C-7', jsonb_build_object('icur', 'EURO', 'iamt', 1000.00, 'flag', true)),
      ('IDX-1C-8', jsonb_build_object('icur', 'EUR', 'iamt', 1000.00, 'flag', false)),
      ('IDX-1C-9', jsonb_build_object('icur', 'EUR', 'iamt', 1000.00, 'flag', null))) t(no, a)
  loop
    v_res := pg_temp.idx_try(format(
               'select pg_temp.idx_bill(%L, %L, %L, %L, 120000.00, 120000.00, 1000.00, %L, %L::numeric, %L::boolean)',
               v_co, v_pt[1], v_got, 'RSD', v_r ->> 'icur', v_r ->> 'iamt', v_r ->> 'flag'));
    assert v_res = '23514 invoices_index_check', format('1c %s %s: %s', v_got, v_r, v_res);
  end loop;
  -- 1c. a document of 0 indexed at 0: refused (no amount to scale by).
  v_res := pg_temp.idx_try(format('select pg_temp.idx_bill(%L, %L, %L, %L, 0, 0, 0, %L, 0, true)', v_co, v_pt[1], 'IDX-1C-10', 'RSD', 'EUR'));
  assert v_res = '23514 invoices_index_check', format('1c zero: %s', v_res);
  -- 1d. a credit note: negative and negative, allowed; negative and positive, refused.
  v_inv := pg_temp.idx_bill(v_co, v_pt[2], 'IDX-1D', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  v_cn := pg_temp.idx_credit(v_inv, 'IDX-1D-CN', -12000.00, -100.00);
  assert pg_temp.idx_try(format('select pg_temp.idx_credit(%L, %L, -12000.00, 100.00)', v_inv, 'IDX-1D-CN2'))
         = '23514 invoices_index_check', '1d: a credit note with a positive index amount went in';
  -- 1e. writes that break a set row are refused; clearing both with the flag is allowed.
  v_inv := pg_temp.idx_bill(v_co, v_pt[3], 'IDX-1E', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  assert pg_temp.idx_try(format('update public.invoices set is_indexed = false where id = %L', v_inv)) = '23514 invoices_index_check', '1e: flag off alone';
  assert pg_temp.idx_try(format('update public.invoices set index_currency = null where id = %L', v_inv)) = '23514 invoices_index_check', '1e: currency off alone';
  assert pg_temp.idx_try(format('update public.invoices set index_amount = null where id = %L', v_inv)) = '23514 invoices_index_check', '1e: amount off alone';
  assert pg_temp.idx_try(format('update public.invoices set currency = %L where id = %L', 'EUR', v_inv)) = '23514 invoices_index_check', '1e: currency onto the index currency';
  assert pg_temp.idx_try(format('update public.invoices set amount = -120000.00 where id = %L', v_inv)) = '23514 invoices_index_check', '1e: amount turned negative';
  assert pg_temp.idx_try(format('update public.invoices set index_currency = null, index_amount = null, is_indexed = false where id = %L', v_inv)) = 'none', '1e: clearing all three';
  assert pg_temp.idx_try(format('update public.invoices set index_currency = %L, index_amount = 990.00, is_indexed = true where id = %L', 'USD', v_inv)) = 'none', '1e: setting all three';
  raise notice '1 ok';

  -- ── 2. remaining_index, and 3. every old column as the plain twin's ──
  -- 2a. nothing paid: the whole index amount.
  v_inv := pg_temp.idx_bill(v_co, v_pt[4], 'IDX-2A', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[4], 'IDX-2A-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  v_r := pg_temp.idx_row(v_inv);
  assert v_r ->> 'index_currency' = 'EUR' and (v_r ->> 'index_amount')::numeric = 1000.00
     and (v_r ->> 'remaining_index')::numeric = 1000.00 and v_r ->> 'calculated_status' = 'unpaid',
    format('2a: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), format('2a twin: %s against %s', v_r, pg_temp.idx_row(v_twin));
  v_r := pg_temp.idx_row(v_twin);
  assert v_r ? 'remaining_index' and v_r -> 'index_currency' = 'null'::jsonb and v_r -> 'index_amount' = 'null'::jsonb
     and v_r -> 'remaining_index' = 'null'::jsonb, format('2a plain: %s', v_r);

  -- 2b. partial payments: 40,000 of 120,000 leaves 80,000 -> 666.67; 50,000 more leaves 30,000 -> 250.00.
  v_inv := pg_temp.idx_bill(v_co, v_pt[5], 'IDX-2B', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[5], 'IDX-2B-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  perform pg_temp.idx_pay(v_inv, 40000.00);
  perform pg_temp.idx_pay(v_twin, 40000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 666.67 and v_r ->> 'calculated_status' = 'partial', format('2b first: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), format('2b first twin: %s against %s', v_r, pg_temp.idx_row(v_twin));
  perform pg_temp.idx_pay(v_inv, 50000.00);
  perform pg_temp.idx_pay(v_twin, 50000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 250.00 and v_r ->> 'calculated_status' = 'partial', format('2b second: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2b second twin';

  -- 2c. a credit note of 12,000 (100.00 EUR) leaves 108,000 -> 900.00; a payment of 54,000 then leaves 450.00.
  --     The linked credit note itself is not owed: 0.00.
  v_inv := pg_temp.idx_bill(v_co, v_pt[6], 'IDX-2C', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[6], 'IDX-2C-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  v_cn := pg_temp.idx_credit(v_inv, 'IDX-2C-CN', -12000.00, -100.00);
  perform pg_temp.idx_credit(v_twin, 'IDX-2C-T-CN', -12000.00, null);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 900.00 and (v_r ->> 'adjustments')::numeric = -12000.00, format('2c credit: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), format('2c credit twin: %s against %s', v_r, pg_temp.idx_row(v_twin));
  v_r := pg_temp.idx_row(v_cn);
  assert (v_r ->> 'remaining_index')::numeric = 0.00 and (v_r ->> 'index_amount')::numeric = -100.00, format('2c the note: %s', v_r);
  perform pg_temp.idx_pay(v_inv, 54000.00);
  perform pg_temp.idx_pay(v_twin, 54000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 450.00 and v_r ->> 'calculated_status' = 'partial', format('2c paid: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2c paid twin';

  -- 2d. paid in full: 0.00, paid.
  v_inv := pg_temp.idx_bill(v_co, v_pt[7], 'IDX-2D', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[7], 'IDX-2D-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  perform pg_temp.idx_pay(v_inv, 120000.00);
  perform pg_temp.idx_pay(v_twin, 120000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 0.00 and v_r ->> 'calculated_status' = 'paid', format('2d: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2d twin';

  -- 2e. 0.80 short, within the bill's closing tolerance (one dinar on an RSD bill): paid, 0.00 --
  --     not the 0.01 the bare ratio would leave (1000 * 0.80 / 120000 = 0.0067).
  v_inv := pg_temp.idx_bill(v_co, v_pt[8], 'IDX-2E', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[8], 'IDX-2E-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  perform pg_temp.idx_pay(v_inv, 119999.20);
  perform pg_temp.idx_pay(v_twin, 119999.20);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 0.00 and v_r ->> 'calculated_status' = 'paid', format('2e: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2e twin';

  -- 2f. overpaid by 1,000: 0.00, never negative.
  v_inv := pg_temp.idx_bill(v_co, v_pt[9], 'IDX-2F', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[9], 'IDX-2F-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  perform pg_temp.idx_pay(v_inv, 121000.00);
  perform pg_temp.idx_pay(v_twin, 121000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 0.00, format('2f: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2f twin';

  -- 2g. a customer invoice: 60,000 at 500.00 EUR, 15,000 received -> 375.00.
  v_inv := pg_temp.idx_bill(v_co, v_pt[10], 'IDX-2G', 'RSD', 60000.00, 60000.00, 500.00, 'EUR', 500.00, true, 'revenue');
  v_twin := pg_temp.idx_bill(v_co, v_pt[10], 'IDX-2G-T', 'RSD', 60000.00, 60000.00, 500.00, null, null, false, 'revenue');
  perform pg_temp.idx_pay(v_inv, 15000.00);
  perform pg_temp.idx_pay(v_twin, 15000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 375.00 and v_r ->> 'type' = 'revenue', format('2g: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2g twin';

  -- 2h. a cross pair and a cent to round: 1,000.00 EUR indexed at 1,100.00 USD, 333.33 paid ->
  --     1100 * 666.67 / 1000 = 733.337 -> 733.34.
  v_inv := pg_temp.idx_bill(v_co, v_pt[11], 'IDX-2H', 'EUR', 1000.00, 117000.00, 1000.00, 'USD', 1100.00, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[11], 'IDX-2H-T', 'EUR', 1000.00, 117000.00, 1000.00, null, null, false);
  perform pg_temp.idx_pay(v_inv, 333.33);
  perform pg_temp.idx_pay(v_twin, 333.33);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 733.34, format('2h: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2h twin';

  -- 2i. a planned bill: four instalments, the first two months on, so nothing is due now --
  --     remaining_index is the whole remainder (90,000 -> 750.00), not what is due this month.
  v_inv := pg_temp.idx_bill(v_co, v_pt[12], 'IDX-2I', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[12], 'IDX-2I-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  perform pg_temp.idx_plan(v_inv, 4, (date_trunc('month', current_date) + interval '2 months')::date + 14, 15);
  perform pg_temp.idx_plan(v_twin, 4, (date_trunc('month', current_date) + interval '2 months')::date + 14, 15);
  perform pg_temp.idx_commit_checks();
  perform pg_temp.idx_pay(v_inv, 30000.00);
  perform pg_temp.idx_pay(v_twin, 30000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'has_plan')::boolean and (v_r ->> 'due_now')::numeric = 0
     and (v_r ->> 'remaining_index')::numeric = 750.00, format('2i: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), format('2i twin: %s against %s', v_r, pg_temp.idx_row(v_twin));

  -- 2k. an advance invoice is not owed (it records an advance already paid): 0.00.
  v_inv := pg_temp.idx_bill(v_co, v_pt[14], 'IDX-2K', 'RSD', 60000.00, 60000.00, 500.00, 'EUR', 500.00, true, 'expense', '2026-10-05', 'advance_invoice');
  v_twin := pg_temp.idx_bill(v_co, v_pt[14], 'IDX-2K-T', 'RSD', 60000.00, 60000.00, 500.00, null, null, false, 'expense', '2026-10-05', 'advance_invoice');
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 0.00 and v_r ->> 'document_type' = 'advance_invoice', format('2k: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2k twin';

  -- 2l. an advance deducted on a revenue invoice itself (FlowBase): 120,000 less 24,000 deducted leaves 96,000
  --     -> 800.00; 48,000 received then leaves 400.00.
  insert into public.projects (company_id, name) values (v_co, 'Probni projekat indeksa') returning id into v_prj;
  v_inv := pg_temp.idx_bill(v_co, v_pt[15], 'IDX-2L', 'RSD', 120000.00, 120000.00, 1000.00, 'EUR', 1000.00, true, 'revenue');
  v_twin := pg_temp.idx_bill(v_co, v_pt[15], 'IDX-2L-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false, 'revenue');
  update public.invoices set project_id = v_prj, advance_deducted = 24000.00, advance_deducted_rsd = 24000.00,
                             advance_deducted_eur = 200.00
   where id in (v_inv, v_twin);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 800.00 and (v_r ->> 'advance_deducted')::numeric = 24000.00, format('2l: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), format('2l twin: %s against %s', v_r, pg_temp.idx_row(v_twin));
  perform pg_temp.idx_pay(v_inv, 48000.00);
  perform pg_temp.idx_pay(v_twin, 48000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert (v_r ->> 'remaining_index')::numeric = 400.00 and v_r ->> 'calculated_status' = 'partial', format('2l paid: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2l paid twin';

  -- 2j. a legacy is_indexed row with no index amount reads as plain: the three new columns null.
  v_inv := pg_temp.idx_bill(v_co, v_pt[13], 'IDX-2J', 'RSD', 120000.00, 120000.00, 1000.00, null, null, true);
  v_twin := pg_temp.idx_bill(v_co, v_pt[13], 'IDX-2J-T', 'RSD', 120000.00, 120000.00, 1000.00, null, null, false);
  perform pg_temp.idx_pay(v_inv, 40000.00);
  perform pg_temp.idx_pay(v_twin, 40000.00);
  v_r := pg_temp.idx_row(v_inv);
  assert v_r -> 'index_currency' = 'null'::jsonb and v_r -> 'index_amount' = 'null'::jsonb
     and v_r -> 'remaining_index' = 'null'::jsonb, format('2j: %s', v_r);
  assert pg_temp.idx_same(v_inv, v_twin), '2j twin';

  -- 3. over the whole view: a row reads an index only when its invoice carries one.
  execute 'set local role authenticated';
  select count(*) into v_n from public.v_invoice_status v join public.invoices i on i.id = v.id
   where (v.index_currency, v.index_amount) is distinct from (i.index_currency, i.index_amount)
      or (v.remaining_index is null) <> (i.index_amount is null)
      or v.remaining_index < 0 and i.index_amount > 0
      or v.remaining_index > 0 and i.index_amount < 0;
  execute 'reset role';
  assert v_n = 0, format('3: %s row(s) read an index their invoice does not carry', v_n);
  raise notice '2 ok';
  raise notice '3 ok';

  -- ── 4. a difference entry goes with its payment-invoice pair ──
  declare
    v_b1 uuid; v_b2 uuid; v_p uuid; v_q uuid; v_d1 uuid; v_d2 uuid; v_d3 uuid; v_d4 uuid; v_who uuid;
  begin
    -- 4a. (i) the link deleted: the cash loss of that pair goes, deleted_by the one who deleted the link;
    --     the same payment's entry for another invoice stays.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[20], 'IDX-4A-1', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_b2 := pg_temp.idx_bill(v_co, v_pt[20], 'IDX-4A-2', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11700.00);
    update public.transactions set amount = 16700.00, amount_rsd = 16700.00, amount_eur = 139.17 where id = v_p;
    insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
    values (v_b2, v_p, 5000.00, 5000.00, 41.67);
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, false);
    v_d2 := pg_temp.idx_diff(v_p, v_b2, 40.00, false);
    delete from public.invoice_transaction_links where transaction_id = v_p and invoice_id = v_b1;
    select t.deleted_by into v_who from public.transactions t where t.id = v_d1;
    assert not pg_temp.idx_live(v_d1) and v_who = v_admin, format('4a: the entry of the released pair %s, by %s', pg_temp.idx_live(v_d1), v_who);
    assert pg_temp.idx_live(v_d2) and pg_temp.idx_live(v_p) and pg_temp.idx_links(v_p) = 1, '4a: the other pair, or the payment, was touched';

    -- 4b. (i) a linked gain: the entry and its own link to the bill go; the bill reads it no more.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[21], 'IDX-4B', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11600.00);
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, true);
    assert (pg_temp.idx_row(v_b1) ->> 'calculated_status') = 'paid', format('4b before: %s', pg_temp.idx_row(v_b1));
    delete from public.invoice_transaction_links where transaction_id = v_p and invoice_id = v_b1;
    assert not pg_temp.idx_live(v_d1) and pg_temp.idx_links(v_d1) = 0, '4b: the gain or its link stayed';
    assert (pg_temp.idx_row(v_b1) ->> 'paid_amount')::numeric = 0 and (pg_temp.idx_row(v_b1) ->> 'calculated_status') = 'unpaid',
      format('4b after: %s', pg_temp.idx_row(v_b1));

    -- 4c. (i) the link deleted as `authenticated`, under the policies: the same.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[22], 'IDX-4C', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11600.00);
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, true);
    execute 'set local role authenticated';
    delete from public.invoice_transaction_links where transaction_id = v_p and invoice_id = v_b1;
    execute 'reset role';
    assert not pg_temp.idx_live(v_d1) and pg_temp.idx_links(v_d1) = 0 and pg_temp.idx_links(v_p) = 0,
      format('4c: as authenticated, live %s, links %s/%s', pg_temp.idx_live(v_d1), pg_temp.idx_links(v_d1), pg_temp.idx_links(v_p));

    -- 4d. (ii) the payment soft-deleted: every entry of it goes, by the payment's deleted_by; its links stay
    --     for the caller (writeOrder deletes them), and deleting them then changes nothing more.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[23], 'IDX-4D-1', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_b2 := pg_temp.idx_bill(v_co, v_pt[23], 'IDX-4D-2', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11800.00);
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, false);
    v_d2 := pg_temp.idx_diff(v_p, v_b2, 100.00, true);
    v_q := pg_temp.idx_payment(v_b2, 11700.00);
    v_d3 := pg_temp.idx_diff(v_q, v_b2, 50.00, false);
    update public.transactions set deleted_at = now(), deleted_by = v_pt[23] where id = v_p;
    select t.deleted_by into v_who from public.transactions t where t.id = v_d1;
    assert not pg_temp.idx_live(v_d1) and not pg_temp.idx_live(v_d2) and pg_temp.idx_links(v_d2) = 0 and v_who = v_pt[23],
      format('4d: %s %s %s %s', pg_temp.idx_live(v_d1), pg_temp.idx_live(v_d2), pg_temp.idx_links(v_d2), v_who);
    assert pg_temp.idx_live(v_d3) and pg_temp.idx_live(v_q), '4d: another payment''s entry went';
    delete from public.invoice_transaction_links where transaction_id = v_p;
    assert pg_temp.idx_live(v_d3), '4d: the caller''s link delete reached another pair';

    -- 4e. (ii) through soft_delete_row, as the administrator calls it.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[24], 'IDX-4E', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11800.00);
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, false);
    execute 'set local role authenticated';
    assert public.soft_delete_row('transactions', v_p, v_admin), '4e: soft_delete_row did not delete';
    execute 'reset role';
    select t.deleted_by into v_who from public.transactions t where t.id = v_d1;
    assert not pg_temp.idx_live(v_d1) and v_who = v_admin, format('4e: %s by %s', pg_temp.idx_live(v_d1), v_who);

    -- 4f. (iii) the payment retyped to direct: its entries go. A row that was never an invoice payment
    --     retyped (direct back to invoice payment), and an ordinary edit, touch nothing.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[25], 'IDX-4F', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11800.00);
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, false);
    v_q := pg_temp.idx_payment(v_b1, 0.01);
    update public.transactions set type = 'direct' where id = v_q;
    v_d2 := pg_temp.idx_diff(v_q, v_b1, 1.00, false);
    update public.transactions set type = 'invoice_payment' where id = v_q;
    update public.transactions set type = 'invoice_payment', note = 'vraćen tip' where id = v_q;
    update public.transactions set note = 'obična izmena', pl_impact = false where id = v_p;
    assert pg_temp.idx_live(v_d1) and pg_temp.idx_live(v_d2), '4f: an edit, or a retype from direct, released an entry';
    update public.transactions set type = 'direct' where id = v_p;
    assert not pg_temp.idx_live(v_d1) and pg_temp.idx_live(v_p) and pg_temp.idx_links(v_p) = 1,
      '4f: retyped to direct, the entry stayed, or the payment was touched';

    -- 4g. an entry deleted by itself (its link, then the row) touches neither the pair nor its other entry;
    --     a link's figure changed releases nothing.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[26], 'IDX-4G', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11600.00);
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, true);
    v_d4 := pg_temp.idx_diff(v_p, v_b1, 5.00, false);
    delete from public.invoice_transaction_links where transaction_id = v_d1;
    update public.transactions set deleted_at = now() where id = v_d1;
    assert pg_temp.idx_live(v_p) and pg_temp.idx_links(v_p) = 1 and pg_temp.idx_live(v_d4),
      '4g: deleting an entry reached its pair';
    update public.invoice_transaction_links set allocated_amount = 11500.00, allocated_amount_rsd = 11500.00,
                                                allocated_amount_eur = 95.83
     where transaction_id = v_p;
    assert pg_temp.idx_live(v_d4), '4g: a link''s figure released its entry';

    -- 4h. an ordinary payment's link deleted: nothing else goes.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[27], 'IDX-4H', 'RSD', 5000.00, 5000.00, 41.67, null, null, false);
    v_p := pg_temp.idx_payment(v_b1, 5000.00);
    select count(*) into v_n from public.transactions where deleted_at is null;
    delete from public.invoice_transaction_links where transaction_id = v_p;
    assert (select count(*) from public.transactions where deleted_at is null) = v_n, '4h: a plain link delete removed a row';

    -- 4i. the two columns are null together.
    assert pg_temp.idx_try(format('update public.transactions set index_difference_of_invoice = null where id = %L', v_d4))
           = '23514 transactions_index_difference_check', '4i: invoice without payment';
    assert pg_temp.idx_try(format('update public.transactions set index_difference_of_tx = %L where id = %L', v_p, v_p))
           = '23514 transactions_index_difference_check', '4i: payment without invoice';

    -- 4j. no client may call the functions.
    assert not has_function_privilege('authenticated', 'public.index_differences_release(uuid, uuid, uuid)', 'execute'),
      '4j: authenticated may call the release';
    assert not has_function_privilege('anon', 'public.index_differences_release(uuid, uuid, uuid)', 'execute'),
      '4j: anon may call the release';
  end;
  raise notice '4 ok';

  -- ── 5. the three interactions the migration's header promises ──
  declare
    v_b1 uuid; v_p uuid; v_q uuid; v_d1 uuid; v_d2 uuid; v_batch uuid := 'b0000000-0000-4000-8000-0000000006d1'; v_res jsonb;
  begin
    -- 5a. a closed period refuses the release, and with it the link delete that asked for it: the entry is
    --     dated in a closed month (the payment and the bill are not), so only the release can be what refuses.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[28], 'IDX-5A', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11800.00);
    update public.transactions set transaction_date = '2026-10-30' where id = v_p;
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, false);
    insert into public.feature_flags (name, enabled) values ('period_lock', true)
      on conflict (name) do update set enabled = true;
    insert into public.closed_periods (company_id, period) values (v_co, '2026-11-01');
    v_got := pg_temp.idx_try(format('delete from public.invoice_transaction_links where transaction_id = %L and invoice_id = %L', v_p, v_b1));
    assert v_got = '23514 ', format('5a: the link delete in a closed month answered %s', v_got);
    assert pg_temp.idx_live(v_d1) and pg_temp.idx_links(v_p) = 1, '5a: the link or the entry went past the lock';
    delete from public.closed_periods where company_id = v_co;
    delete from public.invoice_transaction_links where transaction_id = v_p and invoice_id = v_b1;
    assert not pg_temp.idx_live(v_d1), '5a: unlocked, the entry stayed';

    -- 5b. delete_statement_cascade, as the administrator calls it: the statement's payment goes, and with it
    --     both its entries -- the cash loss and the linked gain with its own link; a payment outside the
    --     statement keeps its entry.
    v_b1 := pg_temp.idx_bill(v_co, v_pt[29], 'IDX-5B', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    v_p := pg_temp.idx_payment(v_b1, 11600.00);
    update public.transactions set import_batch_id = v_batch, status = 'posted' where id = v_p;
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, true);
    v_d2 := pg_temp.idx_diff(v_p, v_b1, 3.00, false);
    v_q := pg_temp.idx_payment(pg_temp.idx_bill(v_co, v_pt[29], 'IDX-5B-2', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true), 11800.00);
    v_n := (select count(*) from public.transactions t where t.index_difference_of_tx = v_q);
    perform pg_temp.idx_diff(v_q, (select l.invoice_id from public.invoice_transaction_links l where l.transaction_id = v_q), 100.00, false);
    execute 'set local role authenticated';
    v_res := public.delete_statement_cascade(v_batch::text, null);
    execute 'reset role';
    assert not pg_temp.idx_live(v_p), format('5b: the statement''s payment stayed: %s', v_res);
    assert not pg_temp.idx_live(v_d1) and not pg_temp.idx_live(v_d2) and pg_temp.idx_links(v_d1) = 0,
      format('5b: an entry of the statement''s payment stayed: %s %s %s', pg_temp.idx_live(v_d1), pg_temp.idx_live(v_d2), pg_temp.idx_links(v_d1));
    assert (select count(*) from public.transactions t where t.index_difference_of_tx = v_q and t.deleted_at is null) = v_n + 1
       and pg_temp.idx_live(v_q), '5b: a payment outside the statement, or its entry, went';
    assert (pg_temp.idx_row(v_b1) ->> 'paid_amount')::numeric = 0, format('5b after: %s', pg_temp.idx_row(v_b1));

    -- 5c. a paired gain linked to a spread bill keeps its P&L and is listed on no spread: it is its own
    --     P&L, not the bill's cost. The bill's own cost linked the same way is muted there (the rule is live).
    v_b1 := pg_temp.idx_bill(v_co, v_pt[30], 'IDX-5C', 'RSD', 11700.00, 11700.00, 97.50, 'EUR', 100.00, true);
    perform pg_temp.idx_as(v_admin);
    execute 'set local role authenticated';
    perform public.set_invoice_spread(v_b1, 3, '2026-10-01');
    execute 'reset role';
    v_p := pg_temp.idx_payment(v_b1, 11600.00);
    v_d1 := pg_temp.idx_diff(v_p, v_b1, 100.00, true);
    assert (select t.pl_impact from public.transactions t where t.id = v_d1),
      '5c: the gain linked to a spread bill lost its P&L';
    assert (select not (v_d1 = any (coalesce(i.spread_muted_tx_ids, '{}') || coalesce(i.spread_later_muted_tx_ids, '{}')))
              from public.invoices i where i.id = v_b1), '5c: the gain is listed as muted';
    insert into public.transactions (company_id, partner_id, transaction_date, type, tx_subtype, currency, amount,
                                     exchange_rate, amount_rsd, eur_rate, amount_eur, pl_impact, pl_category, cf_type, status)
    values (v_co, v_pt[30], '2026-11-02', 'direct', 'expense', 'RSD', 100.00, 1, 100.00, 120, 0.83, true, 'Finansije', 'one_time', 'posted')
    returning id into v_q;
    insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount, allocated_amount_rsd, allocated_amount_eur)
    values (v_b1, v_q, 100.00, 100.00, 0.83);
    assert (select not t.pl_impact from public.transactions t where t.id = v_q)
       and (select v_q = any (i.spread_later_muted_tx_ids) from public.invoices i where i.id = v_b1),
      '5c: the bill''s own cost linked to the spread was not muted -- the check above proves nothing';
    assert (select t.pl_impact from public.transactions t where t.id = v_d1), '5c: muting the cost reached the gain';
  end;
  raise notice '5 ok';

  perform pg_temp.idx_commit_checks();
  perform pg_temp.idx_as(null);
  raise notice 'ALL TESTS PASSED';
end $$;

rollback;
