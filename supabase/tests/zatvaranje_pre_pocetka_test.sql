-- Tests for 20261130110000_zatvaranje_fakture_pre_pocetka_knjiga.sql.
--
-- Run in ONE transaction that is rolled back, with the migration (begin/commit
-- stripped) in front when the database lacks it:
--   begin; \i <migration>; \i supabase/tests/zatvaranje_pre_pocetka_test.sql; rollback;
-- Fixtures only (companies "Test firma (TEST-PB)" A and "Test firma B (TEST-PB)",
-- users 5a7f1000...10f1-10f6,
-- invented PIBs, numbers and figures, e-mails @primer.rs), always rolled back.
-- Run as the database owner. Ends with ALL TESTS PASSED.
--
-- Actors: f1 administrator, f2 owner, f3 manager WITHOUT access to the test
-- company, f4 administrative assistant with access, f5 a signed-in account
-- with no profile, f6 administrative assistant WITHOUT access.
--
-- Partners (PIB): P1 supplier 900000301, P2 customer 900000302, P3 supplier
-- 900000303, P0 supplier without a PIB. Books start 01.11.2026.
--
-- Archive (sef_archive):
--   A1 purchase P1 'PB-2026-1'  Invoice     1200 RSD  issued 15.10.2026, due 14.11.2026
--   A2 purchase P1 'PB-ODB-2'   CreditNote   300 RSD  issued 16.10.2026
--   A3 sales    P2 'IZL-PB-3'   Invoice      500 EUR  issued 17.10.2026
--   A4 purchase P1 'PB-2026-4'  Storno       400 RSD  (voided: never offered, never booked)
--   A5 purchase P1 'PB-2026-5'  no issue date, sent 20.10.2026 23:30 UTC (21.10 in Belgrade), no currency, 100
--   A6 purchase P1 'PB-2026-6'  issued 10.09.2026, 60 RSD (the locked month)
--   A7 purchase P3 'PB-2026-7'  another PIB: never P1's
--   A8 purchase P1 'PB-2026-8'  no amount
--   A9 purchase P1 'PB 2026 1'  1200 RSD: the same bill number as A1
--   A10 purchase P1 'PB-2026-10' 70 CHF
--   A11 purchase, no PIB at all 'PB-2026-16' 30 RSD: nobody's, P0's neither
--   A12 purchase P1 'PB-2026-18' issued 31.10.2026, delivered 01.11.2026: its
--       turnover is books start itself, so it is never offered (R14)
--   A9 carries a proposal (proposal_invoice_ids non-empty): has_proposal.
--   A2 is a credit note: booked when asked directly, never offered (R11).
-- Inbox (sef_inbox):
--   Q1 purchase P1 'PB-2026-11' ignored, 450 RSD, issued 05.10.2026, restored once before
--   Q2 purchase P1 'PB-2026-12' WAITING (pending): not a candidate
--   Q3 sales    P2 'IZL-PB-13'  ignored, 700 RSD, issued 06.10.2026
--   Q4 purchase P1 'PB-2026-14' ignored but Cancelled: not offered
--   Q5 purchase P1 'PB-ODB-17'  ignored credit note: not offered (R11)
-- Company B (R10), the same supplier PIB as P1; f4 has no access to B:
--   B1 archive purchase 'PB-2026-1' 1200 RSD (A1's number), B2 archive 'PB-B-2' 200 RSD,
--   QB inbox purchase 'PB-2026-11' ignored 450 RSD (Q1's number).

\set ON_ERROR_STOP on
set local timezone = 'UTC';

do $$
declare
  v_co uuid; v_co2 uuid; v_p1 uuid; v_p2 uuid; v_p3 uuid; v_p0 uuid;
begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values
      ('5a7f1000-0000-4000-8000-0000000010f1', 'pb-test-f1@primer.rs'),
      ('5a7f1000-0000-4000-8000-0000000010f2', 'pb-test-f2@primer.rs'),
      ('5a7f1000-0000-4000-8000-0000000010f3', 'pb-test-f3@primer.rs'),
      ('5a7f1000-0000-4000-8000-0000000010f4', 'pb-test-f4@primer.rs'),
      ('5a7f1000-0000-4000-8000-0000000010f5', 'pb-test-f5@primer.rs'),
      ('5a7f1000-0000-4000-8000-0000000010f6', 'pb-test-f6@primer.rs')) as x(id, email);
  insert into public.profiles (id, full_name, email, role) values
    ('5a7f1000-0000-4000-8000-0000000010f1', 'Test Administrator', 'pb-test-f1@primer.rs', 'administrator'),
    ('5a7f1000-0000-4000-8000-0000000010f2', 'Test Vlasnik',       'pb-test-f2@primer.rs', 'owner'),
    ('5a7f1000-0000-4000-8000-0000000010f3', 'Test Menadžer',      'pb-test-f3@primer.rs', 'manager'),
    ('5a7f1000-0000-4000-8000-0000000010f4', 'Test Asistent',      'pb-test-f4@primer.rs', 'administrative_assistant'),
    ('5a7f1000-0000-4000-8000-0000000010f6', 'Test Asistent 2',    'pb-test-f6@primer.rs', 'administrative_assistant');

  insert into public.companies (name, country, currency) values ('Test firma (TEST-PB)', 'Srbija', 'RSD') returning id into v_co;
  insert into public.companies (name, country, currency) values ('Test firma B (TEST-PB)', 'Srbija', 'RSD') returning id into v_co2;
  update public.profiles set company_access = array[v_co::text] where id = '5a7f1000-0000-4000-8000-0000000010f4';
  update public.profiles set company_access = '{}' where id = '5a7f1000-0000-4000-8000-0000000010f6';
  insert into public.partners (name, tax_id, type) values ('Test dobavljač 1 (TEST-PB)', 'RS900000301', 'supplier') returning id into v_p1;
  insert into public.partners (name, tax_id, type) values ('Test kupac 2 (TEST-PB)', '900000302', 'customer') returning id into v_p2;
  insert into public.partners (name, tax_id, type) values ('Test dobavljač 3 (TEST-PB)', '900000303', 'supplier') returning id into v_p3;
  insert into public.partners (name, tax_id, type) values ('Test dobavljač bez PIB-a (TEST-PB)', null, 'supplier') returning id into v_p0;

  perform set_config('pb.co', v_co::text, true);
  perform set_config('pb.co2', v_co2::text, true);
  perform set_config('pb.p1', v_p1::text, true);
  perform set_config('pb.p2', v_p2::text, true);
  perform set_config('pb.p3', v_p3::text, true);
  perform set_config('pb.p0', v_p0::text, true);

  insert into public.sef_archive (company_id, direction, sef_invoice_id, document_number, document_type,
                                  partner_name, partner_vat_number, issue_date, sent_date, due_date, amount, currency, sef_status)
  values
    (v_co, 'purchase', -9401, 'PB-2026-1',  'Invoice',    'Test dobavljač 1', '900000301',   '2026-10-15', '2026-10-15 08:00+00', '2026-11-14', 1200, 'RSD', 'Approved'),
    (v_co, 'purchase', -9402, 'PB-ODB-2',   'CreditNote', 'Test dobavljač 1', '900000301',   '2026-10-16', '2026-10-16 08:00+00', null,          300, 'RSD', 'Approved'),
    (v_co, 'sales',    -9403, 'IZL-PB-3',   'Invoice',    'Test kupac 2',     'RS900000302', '2026-10-17', '2026-10-17 08:00+00', '2026-11-16',  500, 'EUR', 'Sent'),
    (v_co, 'purchase', -9404, 'PB-2026-4',  'Invoice',    'Test dobavljač 1', '900000301',   '2026-10-18', '2026-10-18 08:00+00', null,          400, 'RSD', 'Storno'),
    (v_co, 'purchase', -9405, 'PB-2026-5',  'Invoice',    'Test dobavljač 1', '900000301',   null,         '2026-10-20 23:30+00', null,          100, null,  'Seen'),
    (v_co, 'purchase', -9406, 'PB-2026-6',  'Invoice',    'Test dobavljač 1', '900000301',   '2026-09-10', '2026-09-10 08:00+00', null,           60, 'RSD', 'Approved'),
    (v_co, 'purchase', -9407, 'PB-2026-7',  'Invoice',    'Test dobavljač 3', '900000303',   '2026-10-19', '2026-10-19 08:00+00', null,           70, 'RSD', 'Approved'),
    (v_co, 'purchase', -9408, 'PB-2026-8',  'Invoice',    'Test dobavljač 1', '900000301',   '2026-10-21', '2026-10-21 08:00+00', null,         null, 'RSD', 'Approved'),
    (v_co, 'purchase', -9409, 'PB 2026 1',  'Invoice',    'Test dobavljač 1', '900000301',   '2026-10-22', '2026-10-22 08:00+00', null,         1200, 'RSD', 'Approved'),
    (v_co, 'purchase', -9410, 'PB-2026-10', 'Invoice',    'Test dobavljač 1', '900000301',   '2026-10-23', '2026-10-23 08:00+00', null,           70, 'CHF', 'Approved'),
    (v_co, 'purchase', -9415, 'PB-2026-16', 'Invoice',    'Bez PIB-a',        null,          '2026-10-24', '2026-10-24 08:00+00', null,           30, 'RSD', 'Approved'),
    (v_co2, 'purchase', -9501, 'PB-2026-1', 'Invoice',    'Test dobavljač 1', '900000301',   '2026-10-15', '2026-10-15 08:00+00', null,         1200, 'RSD', 'Approved'),
    (v_co2, 'purchase', -9502, 'PB-B-2',    'Invoice',    'Test dobavljač 1', '900000301',   '2026-10-20', '2026-10-20 08:00+00', null,          200, 'RSD', 'Approved');
  update public.sef_archive set proposal_invoice_ids = array[gen_random_uuid()] where company_id = v_co and sef_invoice_id = -9409;
  -- A12: issued before books start, turnover on it (R14).
  insert into public.sef_archive (company_id, direction, sef_invoice_id, document_number, document_type,
                                  partner_name, partner_vat_number, issue_date, sent_date, delivery_date, due_date, amount, currency, sef_status)
  values (v_co, 'purchase', -9417, 'PB-2026-18', 'Invoice', 'Test dobavljač 1', '900000301', '2026-10-31', '2026-10-31 08:00+00', '2026-11-01', null, 80, 'RSD', 'Approved');

  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_vat_number, customer_vat_number,
                                document_number, document_type, issue_date, sent_date, delivery_date, due_date, amount, currency,
                                sef_status, state, ignored_at, ignored_reason, restored_at)
  values
    (v_co, 'purchase', -9411, '{}', '900000301', null,        'PB-2026-11', 'Invoice', '2026-10-05', '2026-10-05 08:00+00', '2026-10-05', '2026-11-04', 450, 'RSD', 'Seen',      'ignored', now(), 'Promet pre početka knjiga', '2026-11-20 10:00+00'),
    (v_co, 'purchase', -9412, '{}', '900000301', null,        'PB-2026-12', 'Invoice', '2026-10-07', '2026-10-07 08:00+00', '2026-10-07', null,         80, 'RSD', 'Seen',      'pending', null, null, null),
    (v_co, 'sales',    -9413, '{}', null,        '900000302', 'IZL-PB-13',  'Invoice', '2026-10-06', '2026-10-06 08:00+00', '2026-10-06', null,        700, 'RSD', 'Sent',      'ignored', now(), 'Promet pre početka knjiga', null),
    (v_co, 'purchase', -9414, '{}', '900000301', null,        'PB-2026-14', 'Invoice', '2026-10-08', '2026-10-08 08:00+00', '2026-10-08', null,         90, 'RSD', 'Cancelled', 'ignored', now(), 'Promet pre početka knjiga', null),
    (v_co, 'purchase', -9416, '{}', '900000301', null,        'PB-ODB-17',  'CreditNote', '2026-10-09', '2026-10-09 08:00+00', '2026-10-09', null,      50, 'RSD', 'Seen',      'ignored', now(), 'Promet pre početka knjiga', null),
    (v_co2, 'purchase', -9511, '{}', '900000301', null,       'PB-2026-11', 'Invoice', '2026-10-05', '2026-10-05 08:00+00', '2026-10-05', null,        450, 'RSD', 'Seen',      'ignored', now(), 'Promet pre početka knjiga', null);

  insert into public.job_config (key, value, note) values ('books_start', '2026-11-01', 'test')
    on conflict (key) do update set value = excluded.value;
end $$;

-- One statement as one of the actors, under RLS, answered "sqlstate|message|result".
create function pg_temp.pb_as(p_user text, p_sql text) returns text
language plpgsql as $$
declare
  back text := current_user;
  r text; v_state text; v_msg text;
begin
  perform set_config('request.jwt.claims',
    case when p_user is null then '' else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
  execute 'set local role authenticated';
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

create function pg_temp.pb_arch(p_sef bigint) returns uuid
language sql as $$
  select id from public.sef_archive where company_id = current_setting('pb.co')::uuid and sef_invoice_id = p_sef
$$;

create function pg_temp.pb_inbox(p_sef bigint) returns uuid
language sql as $$
  select id from public.sef_inbox where company_id = current_setting('pb.co')::uuid and sef_invoice_id = p_sef
$$;

-- The archive row of a SEF id in company B.
create function pg_temp.pb_arch2(p_sef bigint) returns uuid
language sql as $$
  select id from public.sef_archive where company_id = current_setting('pb.co2')::uuid and sef_invoice_id = p_sef
$$;

create function pg_temp.pb_inbox2(p_sef bigint) returns uuid
language sql as $$
  select id from public.sef_inbox where company_id = current_setting('pb.co2')::uuid and sef_invoice_id = p_sef
$$;

-- The booking call, as text, for the statement of company p_co ('co' = A, 'co2' = B).
create function pg_temp.pb_book_in(p_co text, p_source text, p_id uuid, p_partner text, p_rsd numeric, p_eur numeric, p_rate numeric, p_eur_rate numeric) returns text
language sql as $$
  select format('select public.book_pre_books_invoice(%L, %L, %L, %L, %s, %s, %s, %s)::text',
                current_setting('pb.' || p_co), p_source, p_id, current_setting('pb.' || p_partner), p_rsd, p_eur, p_rate, p_eur_rate)
$$;

-- The same for company A's statement.
create function pg_temp.pb_book(p_source text, p_id uuid, p_partner text, p_rsd numeric, p_eur numeric, p_rate numeric, p_eur_rate numeric) returns text
language sql as $$
  select pg_temp.pb_book_in('co', p_source, p_id, p_partner, p_rsd, p_eur, p_rate, p_eur_rate)
$$;

-- What the candidates are for company p_co, as "source:number" in the function's order.
create function pg_temp.pb_cands_in(p_co text, p_user text, p_partner text, p_direction text) returns text
language sql as $$
  select pg_temp.pb_as(p_user, format(
    'select coalesce(string_agg(source || '':'' || coalesce(document_number, ''-''), '','' order by ord), '''') from public.pre_books_candidates(%L, %L, %L) with ordinality as c(source, source_id, document_number, document_type, issue_date, amount, currency, sef_status, has_proposal, ord)',
    current_setting('pb.' || p_co), current_setting('pb.' || p_partner), p_direction))
$$;

create function pg_temp.pb_cands(p_user text, p_partner text, p_direction text) returns text
language sql as $$
  select pg_temp.pb_cands_in('co', p_user, p_partner, p_direction)
$$;

-- One candidate row of company A, as the assistant (f4) sees it.
create type pg_temp.pb_cand as (source text, source_id uuid, document_number text, document_type text,
                                issue_date date, amount numeric, currency text, sef_status text, has_proposal boolean);
create function pg_temp.pb_cand_row(p_partner text, p_direction text, p_number text) returns pg_temp.pb_cand
language plpgsql as $$
declare a text;
begin
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', format(
    'select row(c.*)::text from public.pre_books_candidates(%L, %L, %L) c where c.document_number = %L',
    current_setting('pb.co'), current_setting('pb.' || p_partner), p_direction, p_number));
  assert split_part(a, '|', 1) = '00000', 'candidate row: ' || a;
  return nullif(substr(a, 8), '')::pg_temp.pb_cand;
end $$;

-- ══ 1. Who may call ═════════════════════════════════════════════════════════

do $$
declare a text; who text;
begin
  assert not has_function_privilege('anon', 'public.book_pre_books_invoice(uuid, text, uuid, uuid, numeric, numeric, numeric, numeric)', 'execute'), 'anon may book';
  assert not has_function_privilege('anon', 'public.pre_books_candidates(uuid, uuid, text)', 'execute'), 'anon may list';
  assert has_function_privilege('authenticated', 'public.book_pre_books_invoice(uuid, text, uuid, uuid, numeric, numeric, numeric, numeric)', 'execute'), 'authenticated may not book';

  -- Not the bookkeepers: the manager, an account with no profile, nobody signed in.
  foreach who in array array['5a7f1000-0000-4000-8000-0000000010f3', '5a7f1000-0000-4000-8000-0000000010f5'] loop
    a := pg_temp.pb_as(who, pg_temp.pb_book('archive', pg_temp.pb_arch(-9401), 'p1', 1200, 10.24, 1, 117.2));
    assert a = '42501|Samo finansijski tim može da proknjiži fakturu sa SEF-a iz perioda pre početka knjiga. Ništa nije promenjeno.|', who || ': ' || a;
  end loop;
  a := pg_temp.pb_as(null, pg_temp.pb_book('archive', pg_temp.pb_arch(-9401), 'p1', 1200, 10.24, 1, 117.2));
  assert split_part(a, '|', 1) = '42501', 'nobody: ' || a;
  -- The owner of the database, with no signed-in user, is asked too.
  begin
    execute pg_temp.pb_book('archive', pg_temp.pb_arch(-9401), 'p1', 1200, 10.24, 1, 117.2) into a;
    a := '00000';
  exception when others then
    get stacked diagnostics a = returned_sqlstate;
  end;
  assert a = '42501', 'owner without a user: ' || a;
  -- A bookkeeper without access to the statement's company.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f6', pg_temp.pb_book('archive', pg_temp.pb_arch(-9401), 'p1', 1200, 10.24, 1, 117.2));
  assert a = '42501|Nemate pristup firmi za koju se faktura knjiži. Ništa nije promenjeno.|', 'assistant without access: ' || a;
  -- R10: company A's assistant names company B: no access; names A for B's row: another company's invoice.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book_in('co2', 'archive', pg_temp.pb_arch2(-9501), 'p1', 1200, 10.24, 1, 117.2));
  assert a = '42501|Nemate pristup firmi za koju se faktura knjiži. Ništa nije promenjeno.|', 'A assistant, company B: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch2(-9501), 'p1', 1200, 10.24, 1, 117.2));
  assert a = 'SEFPB|Ova faktura sa SEF-a pripada drugoj firmi, a ne firmi ovog izvoda. Ništa nije promenjeno.|', 'B1 on A statement: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('ignored', pg_temp.pb_inbox2(-9511), 'p1', 450, 3.84, 1, 117.2));
  assert a = 'SEFPB|Ova faktura sa SEF-a pripada drugoj firmi, a ne firmi ovog izvoda. Ništa nije promenjeno.|', 'QB on A statement: ' || a;
  -- Even the administrator, who sees every company, cannot book B's row on A's statement.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f1', pg_temp.pb_book('archive', pg_temp.pb_arch2(-9501), 'p1', 1200, 10.24, 1, 117.2));
  assert a = 'SEFPB|Ova faktura sa SEF-a pripada drugoj firmi, a ne firmi ovog izvoda. Ništa nije promenjeno.|', 'admin, B1 on A statement: ' || a;
  assert pg_temp.pb_arch2(-9501) is not null and (select state from public.sef_inbox where id = pg_temp.pb_inbox2(-9511)) = 'ignored', 'B rows changed';

  assert pg_temp.pb_arch(-9401) is not null, 'A1 left the archive on a refusal';
  assert not exists (select 1 from public.invoices where company_id = current_setting('pb.co')::uuid), 'a refusal booked something';
  raise notice '1 ok';
end $$;

-- ══ 2. The candidates ══════════════════════════════════════════════════════

do $$
declare a text; r pg_temp.pb_cand;
begin
  -- Newest issue date first: archive and ignored rows of P1's PIB, purchase.
  -- Not A2 and Q5 (credit notes, R11), A4 (Storno), A7 (another PIB), Q2 (waiting),
  -- Q4 (Cancelled), A12 (turnover on books start, R14), nor company B's B1, B2
  -- and QB (R10) of the same PIB.
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p1', 'purchase');
  assert a = '00000||archive:PB-2026-10,archive:PB 2026 1,archive:PB-2026-5,archive:PB-2026-8,archive:PB-2026-1,ignored:PB-2026-11,archive:PB-2026-6', 'P1 purchase: ' || a;
  -- R14: A12 is offered once books start moves past its turnover, and the
  -- archive offers nothing at all without books start (the ignored row stays).
  update public.job_config set value = '2026-11-02' where key = 'books_start';
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p1', 'purchase');
  assert a = '00000||archive:PB-2026-18,archive:PB-2026-10,archive:PB 2026 1,archive:PB-2026-5,archive:PB-2026-8,archive:PB-2026-1,ignored:PB-2026-11,archive:PB-2026-6', 'P1 purchase, books start 02.11: ' || a;
  delete from public.job_config where key = 'books_start';
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p1', 'purchase');
  assert a = '00000||ignored:PB-2026-11', 'P1 purchase without books start: ' || a;
  insert into public.job_config (key, value, note) values ('books_start', '2026-11-01', 'test');
  -- Company B's statement: B's rows only, for someone with access to B; nothing for A's assistant.
  a := pg_temp.pb_cands_in('co2', '5a7f1000-0000-4000-8000-0000000010f1', 'p1', 'purchase');
  assert a = '00000||archive:PB-B-2,archive:PB-2026-1,ignored:PB-2026-11', 'B for the administrator: ' || a;
  a := pg_temp.pb_cands_in('co2', '5a7f1000-0000-4000-8000-0000000010f4', 'p1', 'purchase');
  assert a = '00000||', 'B for A assistant: ' || a;
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p2', 'sales');
  assert a = '00000||archive:IZL-PB-3,ignored:IZL-PB-13', 'P2 sales: ' || a;
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p1', 'sales');
  assert a = '00000||', 'P1 sales: ' || a;
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p2', 'purchase');
  assert a = '00000||', 'P2 purchase: ' || a;
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p0', 'purchase');
  assert a = '00000||', 'partner without PIB: ' || a;
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p1', 'nešto');
  assert a = '00000||', 'unknown direction: ' || a;
  -- Not a member, or a member without access to the company: nothing at all.
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f5', 'p1', 'purchase');
  assert a = '00000||', 'no profile: ' || a;
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f3', 'p1', 'purchase');
  assert a = '00000||', 'manager without access: ' || a;
  a := pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f6', 'p1', 'purchase');
  assert a = '00000||', 'assistant without access: ' || a;

  -- The columns: the date the invoice will carry, the currency (none is RSD), SEF's own amount and type.
  r := pg_temp.pb_cand_row('p1', 'purchase', 'PB-2026-5');
  assert r.source = 'archive' and r.source_id = pg_temp.pb_arch(-9405) and r.issue_date = '2026-10-21'
     and r.currency = 'RSD' and r.amount = 100 and r.document_type = 'Invoice' and r.sef_status = 'Seen'
     and r.has_proposal = false, 'A5 columns: ' || row_to_json(r)::text;
  r := pg_temp.pb_cand_row('p1', 'purchase', 'PB 2026 1');
  assert r.source_id = pg_temp.pb_arch(-9409) and r.has_proposal = true, 'A9 has a proposal: ' || row_to_json(r)::text;
  r := pg_temp.pb_cand_row('p1', 'purchase', 'PB-2026-11');
  assert r.source = 'ignored' and r.source_id = pg_temp.pb_inbox(-9411) and r.issue_date = '2026-10-05'
     and r.has_proposal = false, 'Q1 columns: ' || row_to_json(r)::text;
  raise notice '2 ok';
end $$;

-- ══ 3. Booking archive rows ════════════════════════════════════════════════

do $$
declare a text; v_inv uuid; i record; s record; v record;
begin
  -- A1 by the assistant: the invoice, the inbox row, and the archive row gone.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9401), 'p1', 1200, 10.24, 1, 117.2));
  assert split_part(a, '|', 1) = '00000', 'A1 booked: ' || a;
  v_inv := split_part(a, '|', 3)::uuid;
  perform set_config('pb.i1', v_inv::text, true);
  select * into i from public.invoices where id = v_inv;
  assert i.company_id = current_setting('pb.co')::uuid and i.partner_id = current_setting('pb.p1')::uuid
     and i.type = 'expense' and i.document_type = 'invoice' and i.invoice_number = 'PB-2026-1'
     and i.invoice_date = '2026-10-15' and i.due_date = '2026-11-14'
     and i.currency = 'RSD' and i.amount = 1200 and i.exchange_rate = 1 and i.eur_rate = 117.2
     and i.amount_rsd = 1200 and i.amount_eur = 10.24
     and i.status = 'unpaid' and i.pl_impact = false and i.opening_balance = true
     and i.tags = array['Početno stanje — dodato iz izvoda'] and i.deleted_at is null
     and i.note = 'Faktura sa SEF-a iz perioda pre početka knjiga, dodata u početno stanje pri zatvaranju iz izvoda.',
     'A1 invoice: ' || row_to_json(i)::text;
  assert pg_temp.pb_arch(-9401) is null, 'A1 is still in the archive';
  select * into s from public.sef_inbox where company_id = current_setting('pb.co')::uuid and sef_invoice_id = -9401;
  assert s.state = 'imported' and s.imported_invoice_id = v_inv and s.imported_at is not null
     and s.direction = 'purchase' and s.supplier_vat_number = '900000301' and s.document_number = 'PB-2026-1', 'A1 inbox row: ' || row_to_json(s)::text;
  -- Unpaid in v_invoice_status, as an opening invoice without a P&L.
  select * into v from public.v_invoice_status where id = v_inv;
  assert found and v.status = 'unpaid' and v.pl_impact = false and coalesce(v.paid_amount, 0) = 0
     and v.remaining_rsd = 1200 and v.calculated_status = 'unpaid', 'A1 status: ' || row_to_json(v)::text;
  -- The assistant reads it through the view (RLS).
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', format('select calculated_status from public.v_invoice_status where id = %L', v_inv));
  assert a = '00000||unpaid', 'assistant reads A1: ' || a;

  -- Twice: the source is gone.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', v_inv, 'p1', 1200, 10.24, 1, 117.2));
  assert a = 'P0002|Ova faktura više nije u arhivi: već je proknjižena ili povezana sa početnim stanjem. Ništa nije promenjeno.|', 'A1 twice: ' || a;
  assert (select count(*) from public.invoices where company_id = current_setting('pb.co')::uuid) = 1, 'A1 booked twice';

  -- A2, a credit note: negative, its type kept, the figures' sign following it
  -- whatever sign the caller sent. No due date: the invoice date.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9402), 'p1', 300, 2.56, 1, 117.2));
  assert split_part(a, '|', 1) = '00000', 'A2 booked: ' || a;
  select * into i from public.invoices where id = split_part(a, '|', 3)::uuid;
  assert i.document_type = 'credit_note' and i.amount = -300 and i.amount_rsd = -300 and i.amount_eur = -2.56
     and i.type = 'expense' and i.due_date = '2026-10-16' and i.opening_balance and not i.pl_impact, 'A2 invoice: ' || row_to_json(i)::text;
  select * into v from public.v_invoice_status where id = i.id;
  assert found and v.document_type = 'credit_note', 'A2 in the view';
  assert pg_temp.pb_arch(-9402) is null, 'A2 is still in the archive';

  -- A3's figures must be its amount in euros at one rate.
  foreach a in array array[
      pg_temp.pb_book('archive', pg_temp.pb_arch(-9403), 'p2', 58650, 499, 117.3, 117.3),   -- EUR not its amount
      pg_temp.pb_book('archive', pg_temp.pb_arch(-9403), 'p2', 58650, 500, 117.3, 117.2),   -- EUR at two rates
      pg_temp.pb_book('archive', pg_temp.pb_arch(-9403), 'p2', 58600, 500, 117.3, 117.3)]   -- dinars not at the rate
  loop
    a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f1', a);
    assert a = 'SEFPB|Iznosi u dinarima i evrima ne odgovaraju iznosu fakture po datom kursu. Ništa nije promenjeno.|', 'A3 figures: ' || a;
  end loop;
  -- A3, a sales invoice in euros, by the administrator: revenue, the customer columns.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f1', pg_temp.pb_book('archive', pg_temp.pb_arch(-9403), 'p2', 58650, 500, 117.3, 117.3));
  assert split_part(a, '|', 1) = '00000', 'A3 booked: ' || a;
  select * into i from public.invoices where id = split_part(a, '|', 3)::uuid;
  assert i.type = 'revenue' and i.document_type = 'invoice' and i.currency = 'EUR' and i.amount = 500
     and i.exchange_rate = 117.3 and i.eur_rate = 117.3 and i.amount_rsd = 58650 and i.amount_eur = 500
     and i.invoice_number = 'IZL-PB-3' and i.partner_id = current_setting('pb.p2')::uuid and i.due_date = '2026-11-16', 'A3 invoice: ' || row_to_json(i)::text;
  select * into s from public.sef_inbox where company_id = current_setting('pb.co')::uuid and sef_invoice_id = -9403;
  assert s.state = 'imported' and s.imported_invoice_id = i.id and s.direction = 'sales'
     and s.customer_vat_number = 'RS900000302' and s.supplier_vat_number is null, 'A3 inbox row: ' || row_to_json(s)::text;

  -- A5: no issue date (the sent date in Belgrade), no currency (dinars); by the owner.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f2', pg_temp.pb_book('archive', pg_temp.pb_arch(-9405), 'p1', 100, 0.85, 1, 117.25));
  assert split_part(a, '|', 1) = '00000', 'A5 booked: ' || a;
  select * into i from public.invoices where id = split_part(a, '|', 3)::uuid;
  assert i.invoice_date = '2026-10-21' and i.currency = 'RSD' and i.amount = 100 and i.amount_eur = 0.85, 'A5 invoice: ' || row_to_json(i)::text;

  -- A9: the same bill number as A1 from the same supplier: the existing guard refuses it.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9409), 'p1', 1200, 10.24, 1, 117.2));
  assert split_part(a, '|', 1) = '23505' and split_part(a, '|', 2) like 'Račun broj PB 2026 1 od ovog dobavljača je već proknjižen%', 'A9 duplicate: ' || a;
  assert pg_temp.pb_arch(-9409) is not null, 'A9 left the archive';
  raise notice '3 ok';
end $$;

-- ══ 4. Refusals ════════════════════════════════════════════════════════════

do $$
declare a text; n_before int;
begin
  n_before := (select count(*) from public.invoices where company_id = current_setting('pb.co')::uuid);
  -- Voided on SEF.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9404), 'p1', 400, 3.41, 1, 117.2));
  assert a = 'SEFPB|Faktura je stornirana, otkazana ili odbijena na SEF-u i ne knjiži se. Ništa nije promenjeno.|', 'A4 Storno: ' || a;
  -- Another partner's PIB, a partner with no PIB.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9406), 'p3', 60, 0.51, 1, 117.2));
  assert a = 'SEFPB|Izabrani partner nema PIB ove fakture sa SEF-a. Ništa nije promenjeno.|', 'A6 for P3: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9406), 'p0', 60, 0.51, 1, 117.2));
  assert a = 'SEFPB|Izabrani partner nema PIB ove fakture sa SEF-a. Ništa nije promenjeno.|', 'A6 for P0: ' || a;
  -- No PIB on either side is not the same PIB.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9415), 'p0', 30, 0.26, 1, 117.2));
  assert a = 'SEFPB|Izabrani partner nema PIB ove fakture sa SEF-a. Ništa nije promenjeno.|', 'A11 for P0: ' || a;
  -- No amount; a currency the books do not keep.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9408), 'p1', 1, 0.01, 1, 117.2));
  assert a = 'SEFPB|Faktura sa SEF-a nema iznos, pa ne može da se proknjiži. Ništa nije promenjeno.|', 'A8 no amount: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9410), 'p1', 70, 0.6, 1, 117.2));
  assert a = 'SEFPB|Faktura sa SEF-a je u valuti CHF, a knjiže se samo RSD, EUR i USD. Ništa nije promenjeno.|', 'A10 CHF: ' || a;
  -- Figures that do not fit the amount and the rate.
  foreach a in array array[
      pg_temp.pb_book('archive', pg_temp.pb_arch(-9406), 'p1', 61, 0.51, 1, 117.2),       -- dinars off
      pg_temp.pb_book('archive', pg_temp.pb_arch(-9406), 'p1', 60, 0.53, 1, 117.2),       -- euros off by more than a cent
      pg_temp.pb_book('archive', pg_temp.pb_arch(-9406), 'p1', 90, 0.77, 1.5, 117.2),     -- RSD not at 1 (the figures fit that rate)
      pg_temp.pb_book('archive', pg_temp.pb_arch(-9406), 'p1', 60, 0.51, 1, 0)]           -- no euro rate
  loop
    a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', a);
    assert a = 'SEFPB|Iznosi u dinarima i evrima ne odgovaraju iznosu fakture po datom kursu. Ništa nije promenjeno.|', 'figures: ' || a;
  end loop;
  -- A source that is neither, nothing said, a waiting row, an archive id as an inbox row.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('inbox', pg_temp.pb_inbox(-9412), 'p1', 80, 0.68, 1, 117.2));
  assert a = '22023|Izvor mora biti archive ili ignored. Ništa nije promenjeno.|', 'bad source: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', format(
    'select public.book_pre_books_invoice(%L, ''archive'', %L, %L, 60, 0.51, 1, null)::text', current_setting('pb.co'), pg_temp.pb_arch(-9406), current_setting('pb.p1')));
  assert a = '22004|Nije rečeno za koju firmu, koja faktura sa SEF-a, za kog partnera ili sa kojim iznosima i kursom. Ništa nije promenjeno.|', 'null: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', format(
    'select public.book_pre_books_invoice(null, ''archive'', %L, %L, 60, 0.51, 1, 117.2)::text', pg_temp.pb_arch(-9406), current_setting('pb.p1')));
  assert split_part(a, '|', 1) = '22004', 'no company: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('ignored', pg_temp.pb_inbox(-9412), 'p1', 80, 0.68, 1, 117.2));
  assert a = 'SEFPB|Ova faktura više nije među zanemarenim: već je proknjižena, povezana ili vraćena u red. Ništa nije promenjeno.|', 'waiting row: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('ignored', pg_temp.pb_arch(-9406), 'p1', 60, 0.51, 1, 117.2));
  assert split_part(a, '|', 1) = 'SEFPB', 'archive id as ignored: ' || a;
  -- An ignored row voided on SEF.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('ignored', pg_temp.pb_inbox(-9414), 'p1', 90, 0.77, 1, 117.2));
  assert a = 'SEFPB|Faktura je stornirana, otkazana ili odbijena na SEF-u i ne knjiži se. Ništa nije promenjeno.|', 'Q4 Cancelled: ' || a;

  assert (select count(*) from public.invoices where company_id = current_setting('pb.co')::uuid) = n_before, 'a refusal booked something';
  assert pg_temp.pb_arch(-9404) is not null and pg_temp.pb_arch(-9406) is not null and pg_temp.pb_arch(-9408) is not null
     and pg_temp.pb_arch(-9410) is not null and pg_temp.pb_arch(-9415) is not null, 'a refused row left the archive';
  assert (select state from public.sef_inbox where id = pg_temp.pb_inbox(-9412)) = 'pending', 'Q2 changed';
  assert (select state from public.sef_inbox where id = pg_temp.pb_inbox(-9414)) = 'ignored', 'Q4 changed';
  raise notice '4 ok';
end $$;

-- ══ 5. A closed month ══════════════════════════════════════════════════════

do $$
declare a text;
begin
  insert into public.closed_periods (company_id, period) values (current_setting('pb.co')::uuid, '2026-09-01');
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9406), 'p1', 60, 0.51, 1, 117.2));
  assert a = '23514|Period 2026-09 je zaključan za ovu firmu, a faktura je izdata 10.09.2026 — ništa nije promenjeno. Otključajte ga u Podešavanjima i pokušajte ponovo.|', 'A6 locked: ' || a;
  assert pg_temp.pb_arch(-9406) is not null, 'A6 left the archive';
  assert not exists (select 1 from public.invoices where company_id = current_setting('pb.co')::uuid and invoice_number = 'PB-2026-6'), 'A6 booked in a locked month';

  -- With the lock switched off the month is open, for this as for everything.
  insert into public.feature_flags (name, enabled) values ('period_lock', false)
    on conflict (name) do update set enabled = false;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('archive', pg_temp.pb_arch(-9406), 'p1', 60, 0.51, 1, 117.2));
  assert split_part(a, '|', 1) = '00000', 'A6 with the lock off: ' || a;
  assert pg_temp.pb_arch(-9406) is null, 'A6 still in the archive';
  update public.feature_flags set enabled = true where name = 'period_lock';
  raise notice '5 ok';
end $$;

-- ══ 6. Booking ignored rows ════════════════════════════════════════════════

do $$
declare a text; i record; s record;
begin
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('ignored', pg_temp.pb_inbox(-9411), 'p1', 450, 3.84, 1, 117.2));
  assert split_part(a, '|', 1) = '00000', 'Q1 booked: ' || a;
  select * into i from public.invoices where id = split_part(a, '|', 3)::uuid;
  assert i.type = 'expense' and i.document_type = 'invoice' and i.invoice_number = 'PB-2026-11' and i.invoice_date = '2026-10-05'
     and i.due_date = '2026-11-04' and i.amount = 450 and i.amount_rsd = 450 and i.amount_eur = 3.84
     and i.opening_balance and not i.pl_impact and i.status = 'unpaid'
     and i.tags = array['Početno stanje — dodato iz izvoda'], 'Q1 invoice: ' || row_to_json(i)::text;
  select * into s from public.sef_inbox where id = pg_temp.pb_inbox(-9411);
  assert s.state = 'imported' and s.imported_invoice_id = i.id and s.imported_at is not null
     and s.ignored_at is null and s.ignored_reason is null
     and s.restored_at = '2026-11-20 10:00+00', 'Q1 inbox row: ' || row_to_json(s)::text;
  assert (select calculated_status from public.v_invoice_status where id = i.id) = 'unpaid', 'Q1 status';
  -- Twice.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_book('ignored', pg_temp.pb_inbox(-9411), 'p1', 450, 3.84, 1, 117.2));
  assert a = 'SEFPB|Ova faktura više nije među zanemarenim: već je proknjižena, povezana ili vraćena u red. Ništa nije promenjeno.|', 'Q1 twice: ' || a;
  assert (select count(*) from public.invoices where invoice_number = 'PB-2026-11') = 1, 'Q1 booked twice';
  -- No longer a candidate, nor is anything booked.
  assert pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p1', 'purchase')
       = '00000||archive:PB-2026-10,archive:PB 2026 1,archive:PB-2026-8', 'P1 after booking: ' || pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p1', 'purchase');

  -- Q3, a sales row, by the owner; a restored_at of null stays null.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f2', pg_temp.pb_book('ignored', pg_temp.pb_inbox(-9413), 'p2', 700, 5.97, 1, 117.2));
  assert split_part(a, '|', 1) = '00000', 'Q3 booked: ' || a;
  select * into i from public.invoices where id = split_part(a, '|', 3)::uuid;
  assert i.type = 'revenue' and i.invoice_number = 'IZL-PB-13' and i.partner_id = current_setting('pb.p2')::uuid
     and i.due_date = '2026-10-06', 'Q3 invoice: ' || row_to_json(i)::text;
  select * into s from public.sef_inbox where id = pg_temp.pb_inbox(-9413);
  assert s.state = 'imported' and s.imported_invoice_id = i.id and s.restored_at is null and s.ignored_at is null, 'Q3 inbox row: ' || row_to_json(s)::text;
  assert pg_temp.pb_cands('5a7f1000-0000-4000-8000-0000000010f4', 'p2', 'sales') = '00000||', 'P2 after booking';
  raise notice '6 ok';
end $$;

-- ══ 7. What is in the books now ═══════════════════════════════════════════

do $$
declare n int; a text;
begin
  -- Every booked invoice is an opening invoice with no P&L, unpaid, tagged.
  select count(*) into n from public.invoices
   where company_id = current_setting('pb.co')::uuid
     and opening_balance and not pl_impact and status = 'unpaid'
     and tags = array['Početno stanje — dodato iz izvoda'];
  assert n = 7, 'booked invoices: ' || n;
  assert n = (select count(*) from public.invoices where company_id = current_setting('pb.co')::uuid), 'something else was booked';
  -- Each has exactly one SEF row, imported to it.
  assert (select count(*) from public.sef_inbox s join public.invoices i on i.id = s.imported_invoice_id
           where i.company_id = current_setting('pb.co')::uuid and s.state = 'imported') = 7, 'SEF rows linked';
  -- Left in the archive: A4 (Storno), A7 (another PIB), A8 (no amount), A9 (duplicate), A10 (CHF), A11 (no PIB),
  -- A12 (turnover on books start, never offered).
  assert (select string_agg(sef_invoice_id::text, ',' order by sef_invoice_id desc) from public.sef_archive
           where company_id = current_setting('pb.co')::uuid) = '-9404,-9407,-9408,-9409,-9410,-9415,-9417', 'archive left';
  -- Company B's statement books B's row in company B (R10), beside A's own PB-2026-1.
  assert pg_temp.pb_arch2(-9501) is not null and pg_temp.pb_arch2(-9502) is not null, 'B archive touched by A';
  assert (select state from public.sef_inbox where id = pg_temp.pb_inbox2(-9511)) = 'ignored', 'QB touched by A';
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f1', pg_temp.pb_book_in('co2', 'archive', pg_temp.pb_arch2(-9501), 'p1', 1200, 10.24, 1, 117.2));
  assert split_part(a, '|', 1) = '00000', 'B1 on B statement: ' || a;
  assert (select company_id from public.invoices where id = split_part(a, '|', 3)::uuid) = current_setting('pb.co2')::uuid, 'B1 not in B';
  assert (select count(*) from public.invoices where company_id = current_setting('pb.co')::uuid) = 7, 'A count changed';
  raise notice '7 ok';
end $$;

-- ══ 8. Linking a waiting inbox row with a proposed opening invoice (R15) ══
--
-- Opening invoices (company A unless said, RSD, 31.10.2026):
--   O1 P1 'PB-OS-1' 300   O2 P1 'PB-OS-2' 400 (edited after the proposal)
--   O3 P1 'PB-OS-3' 500 NOT an opening invoice   O4 P1 'PB-OS-4' 600 in company B
--   O5 P1 'PB-OS-5' 700 deleted   O7 P1 'PB-OS-7' 800   O8 P2 'IZL-OS-8' 900 revenue
--   O9 P1 'PB-OS-9' 950   O10 P2 'IZL-OS-10' 1000 revenue
-- Waiting rows (company A, turnover in October), each named by its number:
--   R1 and R2 both 'PB-OS-1' 300 (two SEF invoices proposing O1), R3 'PB-OS-2',
--   R4 'PB-OS-3', R5 'PB-OS-4', R6 'PB-OS-5', R7 'PB-OS-7' IGNORED,
--   R8 sales 'IZL-OS-8' Storno, R9 'PB-OS-9', R10 sales 'IZL-OS-10'.

do $$
declare v_co uuid := current_setting('pb.co')::uuid; v_co2 uuid := current_setting('pb.co2')::uuid;
        v_p1 uuid := current_setting('pb.p1')::uuid; v_p2 uuid := current_setting('pb.p2')::uuid;
begin
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, document_type, opening_balance, deleted_at)
  values
    (v_co,  v_p1, 'PB-OS-1',   '2026-10-31', 'expense', 'RSD',  300, 'invoice', true,  null),
    (v_co,  v_p1, 'PB-OS-2',   '2026-10-31', 'expense', 'RSD',  400, 'invoice', true,  null),
    (v_co,  v_p1, 'PB-OS-3',   '2026-10-31', 'expense', 'RSD',  500, 'invoice', false, null),
    (v_co2, v_p1, 'PB-OS-4',   '2026-10-31', 'expense', 'RSD',  600, 'invoice', true,  null),
    (v_co,  v_p1, 'PB-OS-5',   '2026-10-31', 'expense', 'RSD',  700, 'invoice', true,  now()),
    (v_co,  v_p1, 'PB-OS-7',   '2026-10-31', 'expense', 'RSD',  800, 'invoice', true,  null),
    (v_co,  v_p2, 'IZL-OS-8',  '2026-10-31', 'revenue', 'RSD',  900, 'invoice', true,  null),
    (v_co,  v_p1, 'PB-OS-9',   '2026-10-31', 'expense', 'RSD',  950, 'invoice', true,  null),
    (v_co,  v_p2, 'IZL-OS-10', '2026-10-31', 'revenue', 'RSD', 1000, 'invoice', true,  null);

  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_vat_number, customer_vat_number,
                                document_number, document_type, issue_date, sent_date, delivery_date, amount, currency,
                                sef_status, state, ignored_at, ignored_reason)
  values
    (v_co, 'purchase', -9601, '{}', '900000301', null, 'PB-OS-1',   'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20',  300, 'RSD', 'Seen',  'pending', null, null),
    (v_co, 'purchase', -9602, '{}', '900000301', null, 'PB-OS-1',   'Invoice', '2026-10-21', '2026-10-21 08:00+00', '2026-10-21',  300, 'RSD', 'Seen',  'pending', null, null),
    (v_co, 'purchase', -9603, '{}', '900000301', null, 'PB-OS-2',   'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20',  400, 'RSD', 'Seen',  'pending', null, null),
    (v_co, 'purchase', -9604, '{}', '900000301', null, 'PB-OS-3',   'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20',  500, 'RSD', 'Seen',  'pending', null, null),
    (v_co, 'purchase', -9605, '{}', '900000301', null, 'PB-OS-4',   'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20',  600, 'RSD', 'Seen',  'pending', null, null),
    (v_co, 'purchase', -9606, '{}', '900000301', null, 'PB-OS-5',   'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20',  700, 'RSD', 'Seen',  'pending', null, null),
    (v_co, 'purchase', -9607, '{}', '900000301', null, 'PB-OS-7',   'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20',  800, 'RSD', 'Seen',  'ignored', now(), 'Promet pre početka knjiga'),
    (v_co, 'sales',    -9608, '{}', null, '900000302', 'IZL-OS-8',  'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20',  900, 'RSD', 'Storno', 'pending', null, null),
    (v_co, 'purchase', -9609, '{}', '900000301', null, 'PB-OS-9',   'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20',  950, 'RSD', 'Seen',  'pending', null, null),
    (v_co, 'sales',    -9610, '{}', null, '900000302', 'IZL-OS-10', 'Invoice', '2026-10-20', '2026-10-20 08:00+00', '2026-10-20', 1000, 'RSD', 'Sent',  'pending', null, null);
end $$;

-- The opening invoice of a number (any company), and the link call as text.
create function pg_temp.pb_os(p_number text) returns uuid
language sql as $$ select id from public.invoices where invoice_number = p_number $$;

create function pg_temp.pb_link(p_row bigint, p_number text) returns text
language sql as $$
  select format('select public.sef_inbox_link_opening_row(%L, %L)::text', pg_temp.pb_inbox(p_row), pg_temp.pb_os(p_number))
$$;

-- What opening_match proposes for a waiting row, as the assistant sees it: the numbers.
create function pg_temp.pb_proposed(p_row bigint) returns text
language sql as $$
  select pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', format(
    'select coalesce(string_agg(i.invoice_number, '','' order by i.invoice_number), '''')
       from public.sef_inbox s
       cross join lateral public.opening_match(s.company_id, s.direction,
              case when s.direction = ''sales'' then s.customer_vat_number else s.supplier_vat_number end,
              s.document_number, s.document_type, s.amount, s.currency) m
       join public.invoices i on i.id = m.invoice_id
      where s.id = %L', pg_temp.pb_inbox(p_row)))
$$;

do $$
declare a text; who text; s record;
begin
  assert not has_function_privilege('anon', 'public.sef_inbox_link_opening_row(uuid, uuid)', 'execute'), 'anon may link';
  assert not has_function_privilege('public', 'public.sef_inbox_link_opening_row(uuid, uuid)', 'execute'), 'public may link';
  assert has_function_privilege('authenticated', 'public.sef_inbox_link_opening_row(uuid, uuid)', 'execute'), 'authenticated may not link';

  -- Not the bookkeepers: the manager, an account with no profile, nobody signed in, the owner of the database.
  foreach who in array array['5a7f1000-0000-4000-8000-0000000010f3', '5a7f1000-0000-4000-8000-0000000010f5'] loop
    a := pg_temp.pb_as(who, pg_temp.pb_link(-9601, 'PB-OS-1'));
    assert a = '42501|Samo finansijski tim može da poveže fakturu sa SEF-a sa početnim stanjem. Ništa nije promenjeno.|', who || ': ' || a;
  end loop;
  a := pg_temp.pb_as(null, pg_temp.pb_link(-9601, 'PB-OS-1'));
  assert split_part(a, '|', 1) = '42501', 'nobody: ' || a;
  begin
    execute pg_temp.pb_link(-9601, 'PB-OS-1') into a;
    a := '00000';
  exception when others then
    get stacked diagnostics a = returned_sqlstate;
  end;
  assert a = '42501', 'owner without a user: ' || a;
  -- A bookkeeper without access to the row's company.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f6', pg_temp.pb_link(-9601, 'PB-OS-1'));
  assert a = '42501|Nemate pristup firmi ove fakture sa SEF-a. Ništa nije promenjeno.|', 'assistant without access: ' || a;
  -- Nothing said.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', format('select public.sef_inbox_link_opening_row(%L, null)::text', pg_temp.pb_inbox(-9601)));
  assert a = '22004|Nije rečeno koja faktura sa SEF-a se povezuje i sa kojom fakturom iz početnog stanja. Ništa nije promenjeno.|', 'null: ' || a;
  assert (select state from public.sef_inbox where id = pg_temp.pb_inbox(-9601)) = 'pending', 'R1 moved on a refusal';

  -- Both R1 and R2 are proposed O1 (a proposal each screen may hold).
  assert pg_temp.pb_proposed(-9601) = '00000||PB-OS-1', 'R1 proposals: ' || pg_temp.pb_proposed(-9601);
  assert pg_temp.pb_proposed(-9602) = '00000||PB-OS-1', 'R2 proposals: ' || pg_temp.pb_proposed(-9602);

  -- R1 takes O1, as sef_inbox_mark_imported would mark it.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_link(-9601, 'PB-OS-1'));
  assert a = '00000||', 'R1 linked: ' || a;
  select * into s from public.sef_inbox where id = pg_temp.pb_inbox(-9601);
  assert s.state = 'imported' and s.imported_invoice_id = pg_temp.pb_os('PB-OS-1') and s.imported_at is not null
     and s.dismissed_at is null and s.ignored_at is null, 'R1 row: ' || row_to_json(s)::text;
  -- The stale proposal: R2 linking the invoice R1 already took is refused.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_link(-9602, 'PB-OS-1'));
  assert a = 'SEFOL|Ta faktura iz početnog stanja već ima svoju fakturu sa SEF-a. Ništa nije promenjeno.|', 'R2 stale: ' || a;
  assert (select state from public.sef_inbox where id = pg_temp.pb_inbox(-9602)) = 'pending', 'R2 moved';
  assert (select count(*) from public.sef_inbox where imported_invoice_id = pg_temp.pb_os('PB-OS-1')) = 1, 'O1 has two SEF rows';
  -- R1 again: no longer waiting.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_link(-9601, 'PB-OS-9'));
  assert a = 'SEFOL|Ova faktura sa SEF-a više ne čeka u sandučetu: proknjižena je, povezana, odbijena ili zanemarena. Ništa nije promenjeno.|', 'R1 twice: ' || a;

  -- R3 was proposed O2; O2 is edited (another number and amount) before the click.
  assert pg_temp.pb_proposed(-9603) = '00000||PB-OS-2', 'R3 proposals: ' || pg_temp.pb_proposed(-9603);
  update public.invoices set invoice_number = 'DRUGI-2', amount = 410 where id = pg_temp.pb_os('PB-OS-2');
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4',
    format('select public.sef_inbox_link_opening_row(%L, %L)::text', pg_temp.pb_inbox(-9603), pg_temp.pb_os('DRUGI-2')));
  assert a = 'SEFOL|Ta faktura iz početnog stanja više ne odgovara ovoj fakturi sa SEF-a po PIB-u, broju, iznosu, valuti ili vrsti. Ništa nije promenjeno.|', 'R3 stale: ' || a;
  -- An invoice of the right number but another kind (a sales row on an expense) is not a candidate either.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_link(-9610, 'PB-OS-9'));
  assert split_part(a, '|', 1) = 'SEFOL' and split_part(a, '|', 2) like 'Ta faktura iz početnog stanja više ne odgovara%', 'R10 on O9: ' || a;

  -- Not an opening invoice, deleted, or no invoice at all.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_link(-9604, 'PB-OS-3'));
  assert a = 'SEFOL|Ta faktura nije u početnom stanju: obrisana je ili nema oznaku početnog stanja. Ništa nije promenjeno.|', 'R4 on O3: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_link(-9606, 'PB-OS-5'));
  assert a = 'SEFOL|Ta faktura nije u početnom stanju: obrisana je ili nema oznaku početnog stanja. Ništa nije promenjeno.|', 'R6 on deleted O5: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4',
    format('select public.sef_inbox_link_opening_row(%L, %L)::text', pg_temp.pb_inbox(-9606), gen_random_uuid()));
  assert split_part(a, '|', 2) = 'Ta faktura nije u početnom stanju: obrisana je ili nema oznaku početnog stanja. Ništa nije promenjeno.', 'R6 on nothing: ' || a;
  -- Another company's opening invoice (the administrator sees both companies).
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f1', pg_temp.pb_link(-9605, 'PB-OS-4'));
  assert a = 'SEFOL|Ta faktura iz početnog stanja pripada drugoj firmi, a ne firmi ove fakture sa SEF-a. Ništa nije promenjeno.|', 'R5 on B: ' || a;
  -- An ignored row is not waiting.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_link(-9607, 'PB-OS-7'));
  assert a = 'SEFOL|Ova faktura sa SEF-a više ne čeka u sandučetu: proknjižena je, povezana, odbijena ili zanemarena. Ništa nije promenjeno.|', 'R7 ignored: ' || a;
  -- A voided invoice is nobody's.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f4', pg_temp.pb_link(-9608, 'IZL-OS-8'));
  assert a = 'SEFOL|Faktura je stornirana, otkazana ili odbijena na SEF-u i ne povezuje se sa početnim stanjem. Ništa nije promenjeno.|', 'R8 Storno: ' || a;

  assert (select string_agg(sef_invoice_id::text, ',' order by sef_invoice_id desc) from public.sef_inbox
           where company_id = current_setting('pb.co')::uuid and sef_invoice_id between -9610 and -9602 and state = 'pending')
       = '-9602,-9603,-9604,-9605,-9606,-9608,-9609,-9610', 'a refusal moved a row';

  -- A sales row by the owner, a purchase row by the administrator.
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f2', pg_temp.pb_link(-9610, 'IZL-OS-10'));
  assert a = '00000||', 'R10 linked: ' || a;
  a := pg_temp.pb_as('5a7f1000-0000-4000-8000-0000000010f1', pg_temp.pb_link(-9609, 'PB-OS-9'));
  assert a = '00000||', 'R9 linked: ' || a;
  assert (select imported_invoice_id from public.sef_inbox where id = pg_temp.pb_inbox(-9610)) = pg_temp.pb_os('IZL-OS-10')
     and (select state from public.sef_inbox where id = pg_temp.pb_inbox(-9609)) = 'imported', 'R9/R10 rows';
  -- Linking books nothing: no invoice was added or changed by it.
  assert (select count(*) from public.invoices where invoice_number in ('PB-OS-1', 'PB-OS-9', 'IZL-OS-10') and opening_balance and deleted_at is null) = 3, 'invoices changed';
  raise notice '8 ok';
end $$;

do $$ begin raise notice 'ALL TESTS PASSED'; end $$;
