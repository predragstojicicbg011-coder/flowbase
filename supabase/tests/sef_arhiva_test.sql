-- Tests for 20261130100000_sef_arhiva.sql.
--
-- Run in ONE transaction that is rolled back, with the migration (begin/commit
-- stripped) in front when the database lacks it:
--   begin; \i <migration>; \i supabase/tests/sef_arhiva_test.sql; rollback;
-- Fixtures only (company "Test firma (TEST-AR)", users 5a7f...f1-f5, invented
-- PIBs, numbers and figures, e-mails @primer.rs), always rolled back. Run as
-- the database owner. Ends with ALL TESTS PASSED.
--
-- Actors: f1 administrator, f2 owner, f3 manager WITHOUT access to the test
-- company, f4 administrative assistant, f5 a signed-in account with no profile.
--
-- Partners (PIB): P1 and P2 900000201 (duplicates), P3 900000203 (customer),
-- P4 and P5 900000204 (duplicates).
--
-- Opening invoices (opening_balance true unless said), RSD unless said:
--   O1  P1 expense 'AR-2026-1'   1200      sure for A1 ('AR/2026/1')
--   O2  P1 credit  'AR-ODB-2'    -300      sure for A2 (SEF credit note 300)
--   O3  P1 expense 'AR-2026-3'    500      never for A3 (SEF credit note)
--   O4a P1, O4b P2 'AR-2026-4'    800      both proposals for A4
--   O5  P1 expense 'AR-2026-5'    250      proposal for A5 (SEF 1000: remainder)
--   O6  P1 expense  no number     640      proposal for A6
--   O7  P1 expense 'AR-7'         410      proposal for A7 ('XAR-7-2026')
--   N8  P1 expense 'AR-2026-8'    900      NOT opening: nothing for A8
--   O9  P1 expense 'AR-2026-9'    100 EUR  nothing for A9 (RSD)
--   O10 P3 revenue 'IZL-2026-10' 2000      sure for A10 (sales); nothing for A11 (purchase)
--   O12 P1 expense 'AR-2026-12'   120      deleted: nothing for A12
--   O13 P1 expense 'AR-2026-13'   130      already has a SEF row: nothing for A13
--   O14 P1 expense 'AR-2026-14'   140      sure for A14, but A14 is Storno: proposal
--   O18a P4 'AR-18' 100, O18b P5 'AR-18' 70: same key, so A18 (100) gets proposals only
--   O15 P4 'IN-15' 150, O16a P4 / O16b P5 'IN-16' 160, O17 P4 'IN-17' 170,
--   O19 P4 'IN-19' 190, O20 P4 'IN-20' 200, O21 P4 'IN-21' 210: for the inbox rows Q1-Q7.
--   O22 P1 'AR-2026-22' 220: the sure match of BOTH A22 and A23 (a SEF-side tie).
--   O24 P1 'AR-2026-24' 240: sure for A24 (Storno) and A25; the voided one does
--                            not compete, so A25 is linked.
-- Section 9 grants storage.objects SELECT to authenticated when the stand-in
-- lacks it (Supabase has it), inside the rolled-back transaction.
-- The session runs in UTC, as Supabase's do, so "a timestamp is a Belgrade
-- date" is tested against a zone that is not Belgrade.

\set ON_ERROR_STOP on
set local timezone = 'UTC';

do $$
declare
  v_co uuid; v_p1 uuid; v_p2 uuid; v_p3 uuid; v_p4 uuid; v_p5 uuid;
begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values
      ('5a7f0000-0000-4000-8000-0000000000f1', 'ar-test-f1@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000f2', 'ar-test-f2@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000f3', 'ar-test-f3@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000f4', 'ar-test-f4@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000f5', 'ar-test-f5@primer.rs')) as x(id, email);
  insert into public.profiles (id, full_name, email, role) values
    ('5a7f0000-0000-4000-8000-0000000000f1', 'Test Administrator', 'ar-test-f1@primer.rs', 'administrator'),
    ('5a7f0000-0000-4000-8000-0000000000f2', 'Test Vlasnik',       'ar-test-f2@primer.rs', 'owner'),
    ('5a7f0000-0000-4000-8000-0000000000f3', 'Test Menadžer',      'ar-test-f3@primer.rs', 'manager'),
    ('5a7f0000-0000-4000-8000-0000000000f4', 'Test Asistent',      'ar-test-f4@primer.rs', 'administrative_assistant');

  insert into public.companies (name, country, currency) values ('Test firma (TEST-AR)', 'Srbija', 'RSD') returning id into v_co;
  update public.profiles set company_access = array[v_co::text] where id = '5a7f0000-0000-4000-8000-0000000000f4';
  insert into public.partners (name, tax_id, type) values ('Test dobavljač 1 (TEST-AR)', '900000201', 'supplier') returning id into v_p1;
  insert into public.partners (name, tax_id, type) values ('Test dobavljač 2 (TEST-AR)', '900000201', 'supplier') returning id into v_p2;
  insert into public.partners (name, tax_id, type) values ('Test kupac (TEST-AR)', '900000203', 'customer') returning id into v_p3;
  insert into public.partners (name, tax_id, type) values ('Test dobavljač 4 (TEST-AR)', '900000204', 'supplier') returning id into v_p4;
  insert into public.partners (name, tax_id, type) values ('Test dobavljač 5 (TEST-AR)', ' 900-000-204 ', 'supplier') returning id into v_p5;

  -- The owner may write the mark directly (20261130090000).
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, document_type, opening_balance, deleted_at)
  select v_co, x.partner, x.num, '2026-10-31', x.typ, x.cur, x.amt, x.kind, x.opening, case when x.deleted then now() end
    from (values
      ('o1',   v_p1, 'AR-2026-1',   'expense', 'RSD', 1200.00, 'invoice',     true,  false),
      ('o2',   v_p1, 'AR-ODB-2',    'expense', 'RSD', -300.00, 'credit_note', true,  false),
      ('o3',   v_p1, 'AR-2026-3',   'expense', 'RSD',  500.00, 'invoice',     true,  false),
      ('o4a',  v_p1, 'AR-2026-4',   'expense', 'RSD',  800.00, 'invoice',     true,  false),
      ('o4b',  v_p2, 'AR-2026-4',   'expense', 'RSD',  800.00, 'invoice',     true,  false),
      ('o5',   v_p1, 'AR-2026-5',   'expense', 'RSD',  250.00, 'invoice',     true,  false),
      ('o6',   v_p1, null,          'expense', 'RSD',  640.00, 'invoice',     true,  false),
      ('o7',   v_p1, 'AR-7',        'expense', 'RSD',  410.00, 'invoice',     true,  false),
      ('n8',   v_p1, 'AR-2026-8',   'expense', 'RSD',  900.00, 'invoice',     false, false),
      ('o9',   v_p1, 'AR-2026-9',   'expense', 'EUR',  100.00, 'invoice',     true,  false),
      ('o10',  v_p3, 'IZL-2026-10', 'revenue', 'RSD', 2000.00, 'invoice',     true,  false),
      ('o12',  v_p1, 'AR-2026-12',  'expense', 'RSD',  120.00, 'invoice',     true,  true),
      ('o13',  v_p1, 'AR-2026-13',  'expense', 'RSD',  130.00, 'invoice',     true,  false),
      ('o14',  v_p1, 'AR-2026-14',  'expense', 'RSD',  140.00, 'invoice',     true,  false),
      ('o18a', v_p4, 'AR-18',       'expense', 'RSD',  100.00, 'invoice',     true,  false),
      ('o18b', v_p5, 'AR-18',       'expense', 'RSD',   70.00, 'invoice',     true,  false),
      ('o15',  v_p4, 'IN-15',       'expense', 'RSD',  150.00, 'invoice',     true,  false),
      ('o16a', v_p4, 'IN-16',       'expense', 'RSD',  160.00, 'invoice',     true,  false),
      ('o16b', v_p5, 'IN-16',       'expense', 'RSD',  160.00, 'invoice',     true,  false),
      ('o17',  v_p4, 'IN-17',       'expense', 'RSD',  170.00, 'invoice',     true,  false),
      ('o19',  v_p4, 'IN-19',       'expense', 'RSD',  190.00, 'invoice',     true,  false),
      ('o20',  v_p4, 'IN-20',       'expense', 'RSD',  200.00, 'invoice',     true,  false),
      ('o21',  v_p4, 'IN-21',       'expense', 'RSD',  210.00, 'invoice',     true,  false),
      ('o22',  v_p1, 'AR-2026-22',  'expense', 'RSD',  220.00, 'invoice',     true,  false),
      ('o24',  v_p1, 'AR-2026-24',  'expense', 'RSD',  240.00, 'invoice',     true,  false))
      as x(tag, partner, num, typ, cur, amt, kind, opening, deleted);

  perform set_config('ar.co', v_co::text, true);
  perform set_config('ar.' || x.tag, i.id::text, true)
     from (values ('o1','AR-2026-1',v_p1),('o2','AR-ODB-2',v_p1),('o3','AR-2026-3',v_p1),('o4a','AR-2026-4',v_p1),
                  ('o4b','AR-2026-4',v_p2),('o5','AR-2026-5',v_p1),('o7','AR-7',v_p1),('n8','AR-2026-8',v_p1),
                  ('o9','AR-2026-9',v_p1),('o10','IZL-2026-10',v_p3),('o12','AR-2026-12',v_p1),('o13','AR-2026-13',v_p1),
                  ('o14','AR-2026-14',v_p1),('o18a','AR-18',v_p4),('o18b','AR-18',v_p5),('o15','IN-15',v_p4),
                  ('o16a','IN-16',v_p4),('o16b','IN-16',v_p5),('o17','IN-17',v_p4),('o19','IN-19',v_p4),
                  ('o20','IN-20',v_p4),('o21','IN-21',v_p4),('o22','AR-2026-22',v_p1),
                  ('o24','AR-2026-24',v_p1)) as x(tag, num, partner)
     join public.invoices i on i.company_id = v_co and i.invoice_number = x.num and i.partner_id = x.partner;
  perform set_config('ar.o6', (select id::text from public.invoices where company_id = v_co and invoice_number is null), true);

  -- O13 already has its SEF invoice.
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_vat_number, document_number,
                                amount, currency, state, imported_invoice_id, imported_at)
  values (v_co, 'purchase', -9313, '{}', '900000201', 'AR-2026-13', 130, 'RSD', 'imported', current_setting('ar.o13')::uuid, now());
  -- A purchase invoice already waiting in the inbox: never archived.
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_vat_number, document_number, amount, currency)
  values (v_co, 'purchase', -9250, '{}', '900000201', 'AR-2026-50', 50, 'RSD');

  -- The inbox rows for section 7 (books start will be 01.11.2026).
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_vat_number, document_number,
                                document_type, amount, currency, delivery_date, sef_status)
  values (v_co, 'purchase', -9301, '{}', 'RS900000204', 'IN 15', 'Invoice', 150, 'RSD', '2026-10-10', 'New'),
         (v_co, 'purchase', -9302, '{}', '900000204',   'IN-16', 'Invoice', 160, 'RSD', '2026-10-11', 'New'),
         (v_co, 'purchase', -9303, '{}', '900000204',   'IN-17', 'Invoice', 170, 'RSD', '2026-11-05', 'New'),
         (v_co, 'purchase', -9304, '{}', '900000204',   'IN-19', 'Invoice', 190, 'RSD', '2026-10-12', 'Cancelled');
  -- Q5: declined by a person; only a WAITING row is linked.
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_vat_number, document_number,
                                document_type, amount, currency, delivery_date, sef_status, state, dismiss_reason, dismissed_at)
  values (v_co, 'purchase', -9305, '{}', '900000204', 'IN-20', 'Invoice', 200, 'RSD', '2026-10-13', 'Seen', 'dismissed', 'Test razlog', now());
  -- Q6, Q7: two waiting SEF invoices, each the sure match of O21.
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_vat_number, document_number,
                                document_type, amount, currency, delivery_date, sef_status)
  values (v_co, 'purchase', -9306, '{}', '900000204', 'IN-21', 'Invoice', 210, 'RSD', '2026-10-14', 'Seen'),
         (v_co, 'purchase', -9307, '{}', '900000204', 'IN/21', 'Invoice', 210, 'RSD', '2026-10-15', 'Seen');

  delete from public.job_config where key = 'books_start';
end $$;

-- One statement as one of the actors, under RLS, answered "sqlstate|message|result".
-- p_role 'authenticated' (p_user null = no signed-in user) or 'service_role'.
create function pg_temp.ar_as(p_user text, p_sql text, p_role text default 'authenticated') returns text
language plpgsql as $$
declare
  back text := current_user;
  r text; v_state text; v_msg text;
begin
  perform set_config('request.jwt.claims',
    case when p_role = 'service_role' then jsonb_build_object('role', 'service_role')::text
         when p_user is null then ''
         else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into r;
    v_state := '00000';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  execute format('set local role %I', back);
  perform set_config('request.jwt.claims', '', true);
  return v_state || '|' || coalesce(v_msg, '') || '|' || coalesce(r, '');
end $$;

-- The archive row of a SEF id, or null.
create function pg_temp.ar_row(p_sef bigint) returns uuid
language sql as $$
  select id from public.sef_archive where company_id = current_setting('ar.co')::uuid and sef_invoice_id = p_sef
$$;

-- The tags of the invoice ids given (o1, o4a, ...), sorted, comma-joined.
create function pg_temp.ar_tags(p uuid[]) returns text
language sql as $$
  select coalesce(string_agg(t, ',' order by t), '')
    from unnest(array['o1','o2','o3','o4a','o4b','o5','o6','o7','n8','o9','o10','o12','o13','o14',
                      'o18a','o18b','o15','o16a','o16b','o17','o19','o20','o21','o22','o24']) t
   where current_setting('ar.' || t)::uuid = any (coalesce(p, '{}'))
$$;

-- What the matcher says, as "tag:sure" sorted.
create function pg_temp.ar_match(p_direction text, p_vat text, p_number text, p_doc text, p_amount numeric, p_cur text) returns text
language sql as $$
  select coalesce(string_agg(pg_temp.ar_tags(array[m.invoice_id]) || ':' || m.sure::text, ',' order by pg_temp.ar_tags(array[m.invoice_id])), '')
    from public.opening_match(current_setting('ar.co')::uuid, p_direction, p_vat, p_number, p_doc, p_amount, p_cur) m
$$;

-- ══ 1. Nobody but the service role writes the archive ══════════════════════

do $$
declare a text; who text;
begin
  assert not has_table_privilege('anon', 'public.sef_archive', 'select'), 'anon reads the archive';
  assert not has_function_privilege('anon', 'public.opening_match(uuid, text, text, text, text, numeric, text)', 'execute'), 'anon may match';
  assert not has_function_privilege('authenticated', 'public.sef_archive_upsert(uuid, text, jsonb)', 'execute'), 'authenticated may upsert';

  foreach who in array array['5a7f0000-0000-4000-8000-0000000000f1', '5a7f0000-0000-4000-8000-0000000000f4'] loop
    a := pg_temp.ar_as(who, format(
      'insert into public.sef_archive (company_id, direction, sef_invoice_id) values (%L, ''purchase'', -1) returning id::text',
      current_setting('ar.co')));
    assert split_part(a, '|', 1) = '42501', who || ' insert: ' || a;
    a := pg_temp.ar_as(who, 'with d as (update public.sef_archive set sef_status = ''x'' returning 1) select count(*)::text from d');
    assert split_part(a, '|', 1) = '42501', who || ' update: ' || a;
    a := pg_temp.ar_as(who, 'with d as (delete from public.sef_archive returning 1) select count(*)::text from d');
    assert split_part(a, '|', 1) = '42501', who || ' delete: ' || a;
    a := pg_temp.ar_as(who, format(
      'insert into public.sef_archive_runs (company_id, direction, period_from, period_to) values (%L, ''sales'', ''2026-01-01'', ''2026-10-31'') returning 1::text',
      current_setting('ar.co')));
    assert split_part(a, '|', 1) = '42501', who || ' cursor insert: ' || a;
    -- The functions the service role runs refuse a person, the administrator too.
    a := pg_temp.ar_as(who, format('select public.sef_archive_upsert(%L, ''purchase'', ''[]'')::text', current_setting('ar.co')));
    assert split_part(a, '|', 1) = '42501', who || ' upsert: ' || a;
    a := pg_temp.ar_as(who, format('select public.sef_archive_link(%L)::text', current_setting('ar.co')));
    assert split_part(a, '|', 1) = '42501', who || ' link: ' || a;
    a := pg_temp.ar_as(who, format('select public.sef_inbox_link_opening(%L)::text', current_setting('ar.co')));
    assert split_part(a, '|', 1) = '42501', who || ' inbox link: ' || a;
  end loop;

  -- Even granted, the function asks who is calling: the owner without a
  -- service-role claim is refused too.
  foreach who in array array[format('select public.sef_archive_upsert(%L, ''purchase'', ''[]'')::text', current_setting('ar.co')),
                             format('select public.sef_archive_link(%L)::text', current_setting('ar.co')),
                             format('select public.sef_inbox_link_opening(%L)::text', current_setting('ar.co'))] loop
    begin
      execute who into a;
      a := '00000';
    exception when others then
      get stacked diagnostics a = returned_sqlstate;
    end;
    assert a = '42501', 'owner without a claim: ' || who || ' -> ' || a;
  end loop;
  a := pg_temp.ar_as(null, format('select public.sef_archive_link(%L)::text', current_setting('ar.co')));
  assert split_part(a, '|', 1) = '42501', 'nobody link: ' || a;
  -- The service role writes the cursor directly.
  a := pg_temp.ar_as(null, format(
    'insert into public.sef_archive_runs (company_id, direction, period_from, period_to, pending_ids) values (%L, ''sales'', ''2026-01-01'', ''2026-10-31'', ''{-1,-2}'') returning cardinality(pending_ids)::text',
    current_setting('ar.co')), 'service_role');
  assert a = '00000||2', 'service role cursor: ' || a;
  a := pg_temp.ar_as(null, format(
    'update public.sef_archive_runs set month_done = ''2026-03-02'' where company_id = %L returning 1::text', current_setting('ar.co')), 'service_role');
  assert split_part(a, '|', 1) = '23514', 'month_done not a first day: ' || a;
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f4', 'select count(*)::text from public.sef_archive_runs');
  assert a = '00000||1', 'assistant reads the cursor: ' || a;
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f3', 'select count(*)::text from public.sef_archive_runs');
  assert a = '00000||0', 'manager without access reads the cursor: ' || a;
  raise notice '1 ok';
end $$;

-- ══ 2. The upsert: insert, refresh, skip what the inbox has ════════════════

do $$
declare a text; v_rows text; v_j jsonb;
begin
  v_rows := $j$[
    {"sef_invoice_id": -9201, "document_number": "AR/2026/1", "document_type": "Invoice", "partner_name": "Test dobavljač 1",
     "partner_vat_number": "RS900000201", "amount": "1", "currency": "RSD", "sef_status": "New"},
    {"sef_invoice_id": "-9201", "document_number": "AR/2026/1", "document_type": "Invoice", "partner_name": "Test dobavljač 1",
     "partner_vat_number": "RS900000201", "amount": "1200.00", "currency": "RSD", "sef_status": "Approved",
     "issue_date": "2026-03-05", "delivery_date": "2026-03-04T00:00:00", "sent_date": "2026-03-05T08:00:00Z",
     "turnover_date": "1999-01-01"},
    {"sef_invoice_id": -9202, "document_number": "AR ODB 2", "document_type": "CreditNote", "partner_vat_number": "900000201",
     "amount": 300, "currency": "RSD", "sef_status": "Approved", "sent_date": "2026-04-30T22:30:00Z"},
    {"sef_invoice_id": -9203, "document_number": "AR-2026-3", "document_type": "CreditNote", "partner_vat_number": "900000201", "amount": 500, "currency": "RSD"},
    {"sef_invoice_id": -9204, "document_number": "AR-2026-4", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 800, "currency": "RSD"},
    {"sef_invoice_id": -9205, "document_number": "AR-2026-5", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 1000, "currency": "RSD"},
    {"sef_invoice_id": -9206, "document_number": "AR-2026-6", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 640, "currency": "RSD"},
    {"sef_invoice_id": -9207, "document_number": "XAR-7-2026", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 410, "currency": "RSD"},
    {"sef_invoice_id": -9208, "document_number": "AR-2026-8", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 900, "currency": "RSD"},
    {"sef_invoice_id": -9209, "document_number": "AR-2026-9", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 100, "currency": "RSD"},
    {"sef_invoice_id": -9211, "document_number": "IZL-2026-10", "document_type": "Invoice", "partner_vat_number": "900000203", "amount": 2000, "currency": "RSD"},
    {"sef_invoice_id": -9212, "document_number": "AR-2026-12", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 120, "currency": "RSD"},
    {"sef_invoice_id": -9213, "document_number": "AR-2026-13", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 130, "currency": "RSD"},
    {"sef_invoice_id": -9214, "document_number": "AR-2026-14", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 140, "currency": "RSD", "sef_status": "Storno"},
    {"sef_invoice_id": -9218, "document_number": "AR-18", "document_type": "Invoice", "partner_vat_number": "900000204", "amount": 100, "currency": "rsd"},
    {"sef_invoice_id": -9220, "document_number": "AR-2026-20", "document_type": "Invoice", "partner_name": "Test bez partnera", "partner_vat_number": "900000299", "amount": 20, "currency": "RSD"},
    {"sef_invoice_id": -9221, "document_number": "AR-2026-21", "document_type": "Invoice", "partner_name": "Test bez PIB-a", "amount": 21, "currency": "RSD"},
    {"sef_invoice_id": -9222, "document_number": "AR-2026-22", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 220, "currency": "RSD"},
    {"sef_invoice_id": -9223, "document_number": "AR 2026 22", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 220, "currency": "RSD"},
    {"sef_invoice_id": -9224, "document_number": "AR-2026-24", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 240, "currency": "RSD", "sef_status": "Storno"},
    {"sef_invoice_id": -9225, "document_number": "AR/2026/24", "document_type": "Invoice", "partner_vat_number": "900000201", "amount": 240, "currency": "RSD", "sef_status": "Approved"},
    {"sef_invoice_id": -9250, "document_number": "AR-2026-50", "amount": 50, "currency": "RSD"},
    {"sef_invoice_id": "nije broj", "amount": 1},
    7
  ]$j$;

  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''purchase'', %L)::text', current_setting('ar.co'), v_rows), 'service_role');
  assert split_part(a, '|', 1) = '00000', 'first upsert: ' || a;
  v_j := split_part(a, '|', 3)::jsonb;
  assert v_j = '{"inserted": 20, "refreshed": 0, "skipped_in_inbox": 1, "unreadable": 2, "removed_now_in_inbox": 0}'::jsonb, 'first counts: ' || v_j::text;
  assert pg_temp.ar_row(-9250) is null, 'an invoice in the inbox was archived';

  -- The later copy of -9201 won; the turnover is the rule's, not the one sent.
  assert (select concat_ws('/', amount, sef_status, issue_date, delivery_date, turnover_date, partner_name)
            from public.sef_archive where id = pg_temp.ar_row(-9201))
         = '1200.00/Approved/2026-03-05/2026-03-04/2026-03-04/Test dobavljač 1', 'A1 header';
  assert (select turnover_date from public.sef_archive where id = pg_temp.ar_row(-9202)) = '2026-05-01', 'A2 turnover from the sent date in Belgrade';

  -- The sales one.
  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''sales'', %L)::text', current_setting('ar.co'),
    '[{"sef_invoice_id": -9210, "document_number": "IZL-2026-10", "document_type": "Invoice", "partner_name": "Test kupac",'
    ' "partner_vat_number": "900000203", "amount": 2000, "currency": "RSD", "sef_status": "Sent", "issue_date": "2026-06-01",'
    ' "overview_json": {"izvor": "test"}, "ubl_xml": "<Invoice/>"}]'), 'service_role');
  assert split_part(a, '|', 3)::jsonb ->> 'inserted' = '1', 'sales upsert: ' || a;
  assert (select ubl_fetched_at is not null from public.sef_archive where id = pg_temp.ar_row(-9210)), 'document time not kept';

  -- A bad direction.
  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''ulazne'', ''[]'')::text', current_setting('ar.co')), 'service_role');
  assert a = '22023|Smer mora biti purchase ili sales. Ništa nije promenjeno.|', 'bad direction: ' || a;

  -- Dates as the inbox reads them (a timestamp is a Belgrade date), and per
  -- value: an impossible one is null and the row still lands.
  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''purchase'', %L)::text', current_setting('ar.co'),
    '[{"sef_invoice_id": -9230, "document_number": "AR-2026-30", "amount": 30, "currency": "RSD",'
    ' "delivery_date": "2026-10-31T23:30:00Z", "issue_date": "2026-02-30", "due_date": "nije datum",'
    ' "sent_date": "2026-02-30T10:00:00Z"},'
    ' {"sef_invoice_id": -9231, "document_number": "AR-2026-31", "amount": 31, "currency": "RSD",'
    ' "issue_date": "2026-10-31", "due_date": "2026-11-15T00:00:00+01:00", "sent_date": "2026-10-31T22:30:00Z"}]'), 'service_role');
  assert split_part(a, '|', 3)::jsonb ->> 'inserted' = '2', 'dates upsert: ' || a;
  assert (select concat_ws('/', delivery_date, coalesce(issue_date::text, '-'), coalesce(due_date::text, '-'),
                           coalesce(sent_date::text, '-'), turnover_date)
            from public.sef_archive where id = pg_temp.ar_row(-9230)) = '2026-11-01/-/-/-/2026-11-01', 'impossible dates';
  assert (select concat_ws('/', issue_date, due_date, turnover_date)
            from public.sef_archive where id = pg_temp.ar_row(-9231)) = '2026-10-31/2026-11-15/2026-10-31', 'plain dates';
  delete from public.sef_archive where sef_invoice_id in (-9230, -9231) and company_id = current_setting('ar.co')::uuid;

  -- Twice: no duplicates, the status refreshed with a new checked date, the
  -- header kept where the second call says nothing.
  update public.sef_archive set status_checked_at = '2026-01-01T00:00:00Z' where company_id = current_setting('ar.co')::uuid;
  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''purchase'', %L)::text', current_setting('ar.co'), v_rows), 'service_role');
  v_j := split_part(a, '|', 3)::jsonb;
  assert v_j = '{"inserted": 0, "refreshed": 20, "skipped_in_inbox": 1, "unreadable": 2, "removed_now_in_inbox": 0}'::jsonb, 'second counts: ' || a;
  assert (select count(*) from public.sef_archive where company_id = current_setting('ar.co')::uuid) = 21, 'duplicates after a second upsert';
  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''purchase'', %L)::text', current_setting('ar.co'),
    '[{"sef_invoice_id": -9201, "sef_status": "Seen"}]'), 'service_role');
  assert split_part(a, '|', 3)::jsonb ->> 'refreshed' = '1', 'status-only refresh: ' || a;
  assert (select concat_ws('/', amount, sef_status, document_number, status_checked_at = now())
            from public.sef_archive where id = pg_temp.ar_row(-9201)) = '1200.00/Seen/AR/2026/1/t', 'status-only refresh kept the header';
  -- And a refresh without a status keeps the status.
  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''purchase'', %L)::text', current_setting('ar.co'),
    '[{"sef_invoice_id": -9201, "partner_name": "Test dobavljač 1"}]'), 'service_role');
  assert (select sef_status from public.sef_archive where id = pg_temp.ar_row(-9201)) = 'Seen', 'a refresh without a status blanked it';
  assert (select count(*) from public.sef_archive where company_id = current_setting('ar.co')::uuid
            and direction = 'purchase' and status_checked_at <> now()) = 0, 'a refreshed row kept its old checked date';

  -- Members of the company read it; a member without access and a stranger do not.
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f4', 'select count(*)::text from public.sef_archive');
  assert a = '00000||21', 'assistant reads: ' || a;
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f3', 'select count(*)::text from public.sef_archive');
  assert a = '00000||0', 'manager without access: ' || a;
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f5', 'select count(*)::text from public.sef_archive');
  assert a = '00000||0', 'no profile: ' || a;
  raise notice '2 ok';
end $$;

-- ══ 3. The matcher ══════════════════════════════════════════════════════════

do $$
declare m text;
begin
  m := pg_temp.ar_match('purchase', 'RS900000201', 'AR/2026/1', 'Invoice', 1200, 'RSD');
  assert m = 'o1:true', 'sure: ' || m;
  m := pg_temp.ar_match('purchase', 'RS900000201', 'AR/2026/1', 'Invoice', 1200.009, 'RSD');
  assert m = 'o1:true', 'within 0.01: ' || m;
  m := pg_temp.ar_match('purchase', 'RS900000201', 'AR/2026/1', 'Invoice', 1200.02, 'RSD');
  assert m = 'o1:false', 'off by 0.02 is a proposal: ' || m;
  -- A credit note: negative in the books, positive on SEF; by word or by code.
  m := pg_temp.ar_match('purchase', '900000201', 'AR ODB 2', 'CreditNote', 300, 'RSD');
  assert m = 'o2:true', 'credit note: ' || m;
  m := pg_temp.ar_match('purchase', '900000201', 'AR-ODB-2', '381', 300, 'RSD');
  assert m = 'o2:true', 'credit note by code: ' || m;
  -- Never a credit note with an invoice, either way.
  m := pg_temp.ar_match('purchase', '900000201', 'AR-ODB-2', 'Invoice', 300, 'RSD');
  assert m = '', 'invoice matched a credit note: ' || m;
  m := pg_temp.ar_match('purchase', '900000201', 'AR-2026-3', 'CreditNote', 500, 'RSD');
  assert m = '', 'credit note matched an invoice: ' || m;
  -- Two opening invoices with the same key (duplicate partners): proposals only.
  m := pg_temp.ar_match('purchase', '900000201', 'AR-2026-4', 'Invoice', 800, 'RSD');
  assert m = 'o4a:false,o4b:false', 'two of the same key: ' || m;
  -- One with the amount, one without, same key: still not sure.
  m := pg_temp.ar_match('purchase', '900000204', 'AR-18', 'Invoice', 100, 'rsd');
  assert m = 'o18a:false,o18b:false', 'same key, other amount beside a sure one: ' || m;
  -- The remainder, the number contained, no number.
  m := pg_temp.ar_match('purchase', '900000201', 'AR-2026-5', 'Invoice', 1000, 'RSD');
  assert m = 'o5:false', 'remainder: ' || m;
  m := pg_temp.ar_match('purchase', '900000201', 'XAR-7-2026', 'Invoice', 410, 'RSD');
  assert m = 'o7:false', 'contained number: ' || m;
  m := pg_temp.ar_match('purchase', '900000201', 'AR-7', 'Invoice', 411, 'RSD');
  assert m = 'o7:false', 'same number, other amount: ' || m;
  m := pg_temp.ar_match('purchase', '900000201', 'AR-2026-6', 'Invoice', 640, 'RSD');
  assert m = 'o6:false', 'no number: ' || m;
  m := pg_temp.ar_match('purchase', '900000201', 'ZZ-1', 'Invoice', 410, 'RSD');
  assert m = '', 'same amount, unrelated number: ' || m;
  -- Not opening, other currency, other direction, deleted, already linked.
  assert pg_temp.ar_match('purchase', '900000201', 'AR-2026-8', 'Invoice', 900, 'RSD') = '', 'not an opening invoice';
  assert pg_temp.ar_match('purchase', '900000201', 'AR-2026-9', 'Invoice', 100, 'RSD') = '', 'another currency';
  assert pg_temp.ar_match('purchase', '900000201', 'AR-2026-9', 'Invoice', 100, null) = '', 'no currency is dinars, not euros';
  -- No currency is dinars (ruling R4).
  assert pg_temp.ar_match('purchase', 'RS900000201', 'AR/2026/1', 'Invoice', 1200, null) = 'o1:true', 'null currency is RSD';
  assert pg_temp.ar_match('purchase', 'RS900000201', 'AR/2026/1', 'Invoice', 1200, ' ') = 'o1:true', 'blank currency is RSD';
  assert pg_temp.ar_match('purchase', '900000203', 'IZL-2026-10', 'Invoice', 2000, 'RSD') = '', 'a purchase matched a revenue invoice';
  assert pg_temp.ar_match('sales', '900000203', 'IZL-2026-10', 'Invoice', 2000, 'RSD') = 'o10:true', 'sales';
  assert pg_temp.ar_match('purchase', '900000201', 'AR-2026-12', 'Invoice', 120, 'RSD') = '', 'a deleted invoice';
  assert pg_temp.ar_match('purchase', '900000201', 'AR-2026-13', 'Invoice', 130, 'RSD') = '', 'an invoice that has its SEF row';
  -- Another PIB, or none.
  assert pg_temp.ar_match('purchase', '900000209', 'AR/2026/1', 'Invoice', 1200, 'RSD') = '', 'another PIB';
  assert pg_temp.ar_match('purchase', null, 'AR/2026/1', 'Invoice', 1200, 'RSD') = '', 'no PIB';
  -- From the browser it sees only what the caller may see.
  assert pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f3', format(
    'select count(*)::text from public.opening_match(%L, ''purchase'', ''900000201'', ''AR-2026-1'', ''Invoice'', 1200, ''RSD'')',
    current_setting('ar.co'))) = '00000||0', 'a member without access sees a match';
  assert pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f4', format(
    'select count(*)::text from public.opening_match(%L, ''purchase'', ''900000201'', ''AR-2026-1'', ''Invoice'', 1200, ''RSD'')',
    current_setting('ar.co'))) = '00000||1', 'the assistant does not see the match';
  raise notice '3 ok';
end $$;

-- ══ 4. Linking the archive ══════════════════════════════════════════════════

do $$
declare a text; v_j jsonb;
begin
  a := pg_temp.ar_as(null, format('select public.sef_archive_link(%L)::text', current_setting('ar.co')), 'service_role');
  assert split_part(a, '|', 1) = '00000', 'link: ' || a;
  v_j := split_part(a, '|', 3)::jsonb;
  -- linked A1, A2, A10, A25; proposed A4, A5, A6, A7, A14, A18, A22, A23, A24;
  -- the rest nothing.
  assert v_j = '{"linked": 4, "proposed": 9, "unmatched": 8, "already_in_inbox": 0}'::jsonb, 'link counts: ' || v_j::text;

  -- A sure match left the archive and is an imported inbox row naming the invoice.
  assert pg_temp.ar_row(-9201) is null and pg_temp.ar_row(-9202) is null and pg_temp.ar_row(-9210) is null, 'linked rows still archived';
  assert (select concat_ws('/', state, pg_temp.ar_tags(array[imported_invoice_id]), imported_at is not null, direction,
                           supplier_name, supplier_vat_number, coalesce(customer_name, '-'), document_number, amount,
                           sef_status, delivery_date, turnover_date, issue_date, overview_json::text)
            from public.sef_inbox where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9201)
         = 'imported/o1/t/purchase/Test dobavljač 1/RS900000201/-/AR/2026/1/1200.00/Seen/2026-03-04/2026-03-04/2026-03-05/{}',
         'A1 in the inbox';
  assert (select concat_ws('/', state, pg_temp.ar_tags(array[imported_invoice_id]), direction, coalesce(supplier_name, '-'),
                           customer_name, customer_vat_number, overview_json ->> 'izvor', ubl_xml)
            from public.sef_inbox where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9210)
         = 'imported/o10/sales/-/Test kupac/900000203/test/<Invoice/>', 'A10 in the inbox';
  assert (select pg_temp.ar_tags(array[imported_invoice_id]) from public.sef_inbox
           where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9202) = 'o2', 'A2 linked to the credit note';

  -- Proposals.
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9204))) = 'o4a,o4b', 'A4 proposals';
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9205))) = 'o5', 'A5 proposals';
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9206))) = 'o6', 'A6 proposals';
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9207))) = 'o7', 'A7 proposals';
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9214))) = 'o14', 'A14 (Storno) is a proposal';
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9218))) = 'o18a,o18b', 'A18 proposals';
  -- The SEF-side tie: O22 is the sure match of both A22 and A23, so neither moves.
  assert pg_temp.ar_match('purchase', '900000201', 'AR-2026-22', 'Invoice', 220, 'RSD') = 'o22:true', 'O22 alone is sure';
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9222))) = 'o22', 'A22 proposals';
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9223))) = 'o22', 'A23 proposals';
  assert not exists (select 1 from public.sef_inbox where imported_invoice_id = current_setting('ar.o22')::uuid), 'a tie was linked';
  -- A voided SEF invoice does not compete: A25 is linked, A24 (Storno) is not.
  assert (select pg_temp.ar_tags(array[imported_invoice_id]) from public.sef_inbox
           where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9225) = 'o24', 'A25 not linked';
  assert pg_temp.ar_row(-9224) is not null, 'the Storno A24 moved';
  assert (select count(*) from public.sef_archive where company_id = current_setting('ar.co')::uuid
            and sef_invoice_id in (-9203, -9208, -9209, -9211, -9212, -9213, -9220, -9221)
            and proposal_invoice_ids = '{}') = 8, 'a row with no candidate got a proposal';
  assert not exists (select 1 from public.sef_archive where company_id = current_setting('ar.co')::uuid
                       and opening_invoice_id is not null), 'opening_invoice_id written';

  -- Again: nothing moves twice (A24 loses its proposal: O24 is taken).
  a := pg_temp.ar_as(null, format('select public.sef_archive_link(%L)::text', current_setting('ar.co')), 'service_role');
  assert split_part(a, '|', 3)::jsonb = '{"linked": 0, "proposed": 8, "unmatched": 9, "already_in_inbox": 0}'::jsonb, 'second link: ' || a;
  assert (select count(*) from public.sef_inbox where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9201) = 1, 'A1 twice in the inbox';
  raise notice '4 ok';
end $$;

-- ══ 5. The administrator decides ═══════════════════════════════════════════

do $$
declare a text; who text;
begin
  foreach who in array array['5a7f0000-0000-4000-8000-0000000000f2', '5a7f0000-0000-4000-8000-0000000000f3',
                             '5a7f0000-0000-4000-8000-0000000000f4', '5a7f0000-0000-4000-8000-0000000000f5'] loop
    a := pg_temp.ar_as(who, format('select public.sef_archive_decide(%L, %L, true)::text',
                                   pg_temp.ar_row(-9204), current_setting('ar.o4a')));
    assert a = '42501|Samo administrator može da poveže fakturu iz arhive sa početnim stanjem. Ništa nije promenjeno.|', who || ': ' || a;
  end loop;
  assert pg_temp.ar_row(-9204) is not null, 'a refused decision moved the row';

  -- Only a proposed invoice.
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f1', format('select public.sef_archive_decide(%L, %L, true)::text',
                     pg_temp.ar_row(-9204), current_setting('ar.o5')));
  assert a = 'SEFAR|Ta faktura nije predložena za ovu fakturu sa SEF-a. Ništa nije promenjeno.|', 'not proposed: ' || a;
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f1', format('select public.sef_archive_decide(%L, %L, true)::text',
                     gen_random_uuid(), current_setting('ar.o5')));
  assert a = 'P0002|Ova faktura više nije u arhivi. Ništa nije promenjeno.|', 'no such row: ' || a;

  -- Accept: the same move as a sure match, carrying the PDF with its label.
  update public.sef_archive
     set pdf_path = 'arhiva/test/a4.pdf', pdf_sha256 = 'ab12', pdf_bytes = 1234, pdf_kind = 'sef_rendering',
         pdf_saved_at = '2026-11-02T10:00:00Z', pdf_note = 'Test napomena'
   where id = pg_temp.ar_row(-9204);
  begin
    update public.sef_archive set pdf_kind = 'skenirano' where id = pg_temp.ar_row(-9204);
    a := '00000';
  exception when others then
    get stacked diagnostics a = returned_sqlstate;
  end;
  assert a = '23514', 'unknown pdf_kind: ' || a;
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f1', format('select public.sef_archive_decide(%L, %L, true)::text',
                     pg_temp.ar_row(-9204), current_setting('ar.o4a')));
  assert split_part(a, '|', 1) = '00000', 'accept: ' || a;
  assert pg_temp.ar_row(-9204) is null, 'accepted row still archived';
  assert (select state || '/' || pg_temp.ar_tags(array[imported_invoice_id]) from public.sef_inbox
           where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9204) = 'imported/o4a', 'A4 in the inbox';
  assert (select concat_ws('/', pdf_path, pdf_sha256, pdf_bytes, pdf_kind, pdf_saved_at = '2026-11-02T10:00:00Z', pdf_note)
            from public.sef_inbox where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9204)
         = 'arhiva/test/a4.pdf/ab12/1234/sef_rendering/t/Test napomena', 'A4 PDF columns';
  -- One side of the tie, by hand.
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f1', format('select public.sef_archive_decide(%L, %L, true)::text',
                     pg_temp.ar_row(-9222), current_setting('ar.o22')));
  assert split_part(a, '|', 1) = '00000', 'accept A22: ' || a;
  -- A voided one may be accepted by the administrator.
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f1', format('select public.sef_archive_decide(%L, %L, true)::text',
                     pg_temp.ar_row(-9214), current_setting('ar.o14')));
  assert split_part(a, '|', 1) = '00000', 'accept Storno: ' || a;
  assert (select state || '/' || sef_status from public.sef_inbox
           where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9214) = 'imported/Storno', 'A14 in the inbox';

  -- Reject.
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f1', format('select public.sef_archive_decide(%L, %L, false)::text',
                     pg_temp.ar_row(-9205), current_setting('ar.o5')));
  assert split_part(a, '|', 1) = '00000', 'reject: ' || a;
  assert (select pg_temp.ar_tags(proposal_invoice_ids) || '|' || pg_temp.ar_tags(proposal_rejected_ids)
            from public.sef_archive where id = pg_temp.ar_row(-9205)) = '|o5', 'A5 after reject';

  -- A stale proposal: the invoice was deleted since.
  update public.invoices set deleted_at = now() where id = current_setting('ar.o6')::uuid;
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f1', format('select public.sef_archive_decide(%L, %L, true)::text',
                     pg_temp.ar_row(-9206), current_setting('ar.o6')));
  assert a = 'SEFAR|Ta faktura više ne odgovara ovoj fakturi sa SEF-a: izmenjena je, obrisana ili je već povezana. Ništa nije promenjeno.|', 'stale: ' || a;
  assert pg_temp.ar_row(-9206) is not null, 'a stale accept moved the row';
  update public.invoices set deleted_at = null where id = current_setting('ar.o6')::uuid;
  raise notice '5 ok';
end $$;

-- ══ 6. Re-pull and re-link keep the decisions ══════════════════════════════

do $$
declare a text;
begin
  -- The status refresh does not touch proposals or rejections.
  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''purchase'', %L)::text', current_setting('ar.co'),
    '[{"sef_invoice_id": -9205, "document_number": "AR-2026-5", "document_type": "Invoice", "partner_vat_number": "900000201",'
    ' "amount": 1000, "currency": "RSD", "sef_status": "Approved"},'
    ' {"sef_invoice_id": -9218, "sef_status": "Approved"}]'), 'service_role');
  assert split_part(a, '|', 3)::jsonb ->> 'refreshed' = '2', 're-upsert: ' || a;
  assert (select pg_temp.ar_tags(proposal_rejected_ids) || '|' || sef_status from public.sef_archive where id = pg_temp.ar_row(-9205)) = 'o5|Approved',
    'the upsert touched a rejection';
  assert pg_temp.ar_tags((select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9218))) = 'o18a,o18b',
    'the upsert touched proposals';

  -- An archived invoice that reached the inbox meanwhile leaves the archive:
  -- by the link (A7) and by the next upsert (A8).
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, document_number, amount, currency)
  values (current_setting('ar.co')::uuid, 'purchase', -9207, '{}', 'XAR-7-2026', 410, 'RSD');

  a := pg_temp.ar_as(null, format('select public.sef_archive_link(%L)::text', current_setting('ar.co')), 'service_role');
  -- proposed now: A6, A18 (A5 rejected, so nothing; O22 taken by A22, so A23
  -- nothing); unmatched: 8 + A24 + A5 + A23.
  assert split_part(a, '|', 3)::jsonb = '{"linked": 0, "proposed": 2, "unmatched": 11, "already_in_inbox": 1}'::jsonb, 're-link: ' || a;
  assert (select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9223)) = '{}', 'A23 still proposes a taken invoice';
  assert pg_temp.ar_row(-9207) is null, 'A7 still archived beside its inbox row';
  assert (select proposal_invoice_ids from public.sef_archive where id = pg_temp.ar_row(-9205)) = '{}', 'a rejected invoice was proposed again';

  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, document_number, amount, currency)
  values (current_setting('ar.co')::uuid, 'purchase', -9208, '{}', 'AR-2026-8', 900, 'RSD');
  a := pg_temp.ar_as(null, format('select public.sef_archive_upsert(%L, ''purchase'', ''[]'')::text', current_setting('ar.co')), 'service_role');
  assert split_part(a, '|', 3)::jsonb ->> 'removed_now_in_inbox' = '1', 'upsert removal: ' || a;
  assert pg_temp.ar_row(-9208) is null, 'A8 still archived beside its inbox row';
  raise notice '6 ok';
end $$;

-- ══ 7. The inbox: waiting rows from before books start ═════════════════════

do $$
declare a text;
begin
  -- No books start: nothing.
  a := pg_temp.ar_as(null, format('select public.sef_inbox_link_opening(%L)::text', current_setting('ar.co')), 'service_role');
  assert a = '00000||0', 'without books start: ' || a;
  assert (select count(*) from public.sef_inbox where company_id = current_setting('ar.co')::uuid
            and sef_invoice_id in (-9301, -9302, -9303, -9304) and state = 'pending') = 4, 'moved without books start';

  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f1', 'select public.set_books_start(''2026-11-01'')::text');
  assert split_part(a, '|', 1) = '00000', 'set books start: ' || a;

  a := pg_temp.ar_as(null, format('select public.sef_inbox_link_opening(%L)::text', current_setting('ar.co')), 'service_role');
  assert a = '00000||1', 'link opening: ' || a;
  assert (select concat_ws('/', state, pg_temp.ar_tags(array[imported_invoice_id]), imported_at is not null)
            from public.sef_inbox where company_id = current_setting('ar.co')::uuid and sef_invoice_id = -9301) = 'imported/o15/t', 'Q1';
  -- Ambiguous, after books start, voided: still waiting.
  assert (select string_agg(sef_invoice_id::text || ':' || state || ':' || coalesce(imported_invoice_id::text, '-'), ',' order by sef_invoice_id desc)
            from public.sef_inbox where company_id = current_setting('ar.co')::uuid and sef_invoice_id in (-9302, -9303, -9304, -9305, -9306, -9307))
         = '-9302:pending:-,-9303:pending:-,-9304:pending:-,-9305:dismissed:-,-9306:pending:-,-9307:pending:-', 'Q2-Q7 moved';
  assert pg_temp.ar_match('purchase', '900000204', 'IN-21', 'Invoice', 210, 'RSD') = 'o21:true', 'O21 alone is sure';

  a := pg_temp.ar_as(null, format('select public.sef_inbox_link_opening(%L)::text', current_setting('ar.co')), 'service_role');
  assert a = '00000||0', 'second run: ' || a;
  raise notice '7 ok';
end $$;

-- ══ 8. Archive invoices whose PIB names no partner ═════════════════════════

do $$
declare a text;
begin
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f4',
    'select string_agg(concat_ws(''/'', direction, coalesce(partner_vat_number, ''-''), partner_name, invoices), '','' order by partner_vat_number nulls last) from public.sef_archive_unmatched_partners()');
  assert a = '00000||purchase/900000299/Test bez partnera/1,purchase/-/Test bez PIB-a/1', 'unmatched: ' || a;
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f3', 'select count(*)::text from public.sef_archive_unmatched_partners()');
  assert a = '00000||0', 'a member without access sees unmatched rows: ' || a;
  a := pg_temp.ar_as(null, 'select count(*)::text from public.sef_archive_unmatched_partners()');
  assert split_part(a, '|', 1) = '42501' or a = '00000||0', 'nobody: ' || a;
  raise notice '8 ok';
end $$;

-- ══ 9. The archive's PDFs are signed from the browser ══════════════════════

do $$
declare a text; who text;
begin
  -- Supabase grants authenticated SELECT on storage.objects; the test
  -- stand-in may not. Rolled back with everything else.
  if not has_table_privilege('authenticated', 'storage.objects', 'select') then
    grant select on storage.objects to authenticated;
  end if;
  update public.sef_archive set pdf_path = 'arhiva/test/a6.pdf' where id = pg_temp.ar_row(-9206);
  insert into storage.objects (bucket_id, name) values
    ('sef-pdf', 'arhiva/test/a6.pdf'),      -- named by an archive row
    ('sef-pdf', 'arhiva/test/stray.pdf');   -- named by nothing
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f4',
    'select string_agg(name, '','' order by name) from storage.objects where name like ''arhiva/test/%''');
  assert a = '00000||arhiva/test/a6.pdf', 'assistant: ' || a;
  foreach who in array array['5a7f0000-0000-4000-8000-0000000000f3', '5a7f0000-0000-4000-8000-0000000000f5'] loop
    a := pg_temp.ar_as(who, 'select count(*)::text from storage.objects where name like ''arhiva/test/%''');
    assert a = '00000||0', who || ': ' || a;
  end loop;
  -- The moved row's PDF is the inbox's now, read through sef_pdf_read.
  insert into storage.objects (bucket_id, name) values ('sef-pdf', 'arhiva/test/a4.pdf');
  a := pg_temp.ar_as('5a7f0000-0000-4000-8000-0000000000f4',
    'select count(*)::text from storage.objects where name = ''arhiva/test/a4.pdf''');
  assert a = '00000||1', 'moved PDF: ' || a;
  raise notice '9 ok';
end $$;

do $$ begin raise notice 'ALL TESTS PASSED'; end $$;
