-- Tests for 20261130150000_redovi_izvoda_i_stanje_racuna.sql.
--
-- Run in ONE transaction that is rolled back, with the migration (begin/commit
-- stripped) in front when the database lacks it:
--   begin; \i <migration>; \i supabase/tests/redovi_izvoda_i_stanje_racuna_test.sql; rollback;
-- Fixtures only (companies "Firma Primer (TEST-RS)" and "Druga firma Primer
-- (TEST-RS)", users 5a7f...2a1-2a5, invented account numbers and figures,
-- e-mails @primer.rs), always rolled back. Run as the database owner. Ends with
-- ALL TESTS PASSED.
--
-- Actors: G1 administrator, G2 owner, G3 manager (company_access {co}),
-- G4 administrative assistant (company_access {co}), G5 a signed-in account
-- with no profile.
--
-- Books start 2026-11-01. Banks: b1 "Banka Primer", b2 "Strana banka Primer"
-- (co), b3 "Druga banka Primer" (co2).
-- Accounts: R1 (b1, 105-0000000000001-11, RSD, opening 100000.00),
--           R2 (b1, 105-0000000000002-22, RSD, opening not set),
--           E1 (b1, 105-0000000000003-33, EUR, opening 1000.00),
--           X1 (co2, b3, 105-0000000000009-99, RSD, opening 0.00).
-- Batches: B0 a line before books start; B1 statement 12 (k1, k2, k3 and its
-- cover); B2 and B3 later bookings of k1; B4 two lines, nothing booked; B5
-- two lines, November later closed; B6 one line on R2; B7 two covers without
-- lines; B8 two days on E1; B9 refused in a closed month; BE k1 on E1 (the
-- key is unique per account); c1-c6 batches given up or refused by
-- abandon_statement_batch; d1-da taken over or not; e1 a statement on no
-- account; e2-e5 batches of co2 and an orphan of co (section 13); f1-f5 the
-- statements of R3 (b1, 105-0000000000004-44, RSD, opening 100000.00,
-- section 12).

\set ON_ERROR_STOP on

do $$
declare
  v_co uuid; v_co2 uuid; v_b1 uuid; v_b2 uuid; v_b3 uuid;
  v_r1 uuid; v_r2 uuid; v_e1 uuid; v_x1 uuid;
begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values
      ('5a7f0000-0000-4000-8000-0000000002a1', 'rs-test-g1@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000002a2', 'rs-test-g2@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000002a3', 'rs-test-g3@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000002a4', 'rs-test-g4@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000002a5', 'rs-test-g5@primer.rs')) as x(id, email);

  insert into public.companies (name, country, currency) values ('Firma Primer (TEST-RS)', 'Srbija', 'RSD') returning id into v_co;
  insert into public.companies (name, country, currency) values ('Druga firma Primer (TEST-RS)', 'Srbija', 'RSD') returning id into v_co2;

  insert into public.profiles (id, full_name, email, role, company_access) values
    ('5a7f0000-0000-4000-8000-0000000002a1', 'Test Administrator', 'rs-test-g1@primer.rs', 'administrator', '{}'),
    ('5a7f0000-0000-4000-8000-0000000002a2', 'Test Vlasnik',       'rs-test-g2@primer.rs', 'owner', '{}'),
    ('5a7f0000-0000-4000-8000-0000000002a3', 'Test Menadžer',      'rs-test-g3@primer.rs', 'manager', array[v_co::text]),
    ('5a7f0000-0000-4000-8000-0000000002a4', 'Test Asistent',      'rs-test-g4@primer.rs', 'administrative_assistant', array[v_co::text]);

  -- Written directly, as the owner of the database.
  insert into public.job_config (key, value) values ('books_start', '2026-11-01')
    on conflict (key) do update set value = excluded.value;

  insert into public.banks (company_id, name) values (v_co, 'Banka Primer') returning id into v_b1;
  insert into public.banks (company_id, name) values (v_co, 'Strana banka Primer') returning id into v_b2;
  insert into public.banks (company_id, name) values (v_co2, 'Druga banka Primer') returning id into v_b3;

  -- As the owner of the database the opening-balance trigger lets these through.
  insert into public.company_bank_accounts (company_id, bank_id, bank_name, account_number, currency, opening_balance, opening_balance_set)
  values (v_co, v_b1, 'Banka Primer', '105-0000000000001-11', 'RSD', 100000.00, true) returning id into v_r1;
  insert into public.company_bank_accounts (company_id, bank_id, bank_name, account_number, currency)
  values (v_co, v_b1, 'Banka Primer', '105-0000000000002-22', 'RSD') returning id into v_r2;
  insert into public.company_bank_accounts (company_id, bank_id, bank_name, account_number, currency, opening_balance, opening_balance_set)
  values (v_co, v_b1, 'Banka Primer', '105-0000000000003-33', 'EUR', 1000.00, true) returning id into v_e1;
  insert into public.company_bank_accounts (company_id, bank_id, bank_name, account_number, currency, opening_balance, opening_balance_set)
  values (v_co2, v_b3, 'Druga banka Primer', '105-0000000000009-99', 'RSD', 0, true) returning id into v_x1;

  -- Statement records. B1 and B4 are at b1, on R1; b2 has no account: one
  -- statement in the books, one before books start, one payroll record (not
  -- a statement). co2's b3 has an account now, but its statement was posted
  -- on none (it carries no line).
  insert into public.import_logs (company_id, bank_id, import_type, file_name, date_from, date_to, row_count, filing_ref, company_account_id) values
    (v_co,  v_b1, 'bank_statement',   'izvod-12.txt',      '2026-11-03', '2026-11-03', 3, '5a7f0000-0000-4000-8000-0000000002b1', v_r1),
    (v_co,  v_b1, 'manual_statement', 'izvod-b4.txt',      '2026-11-08', '2026-11-08', 2, '5a7f0000-0000-4000-8000-0000000002b4', v_r1),
    (v_co,  v_b2, 'bank_statement',   'strani-11.csv',     '2026-11-01', '2026-11-10', 4, null, null),
    (v_co,  v_b2, 'manual_statement', 'strani-09.csv',     '2026-09-01', '2026-09-30', 2, null, null),
    (v_co,  v_b2, 'payroll',          'zarade-11.csv',     '2026-11-01', '2026-11-10', 1, null, null),
    (v_co2, v_b3, 'bank_statement',   'druga-11.txt',      '2026-11-01', '2026-11-10', 1, null, null);

  assert (select count(*) from public.company_bank_accounts) = 4, 'the database already holds company accounts';
  assert (select count(*) from public.statement_lines) = 0, 'the database already holds statement lines';

  perform set_config('rs.co', v_co::text, true);
  perform set_config('rs.co2', v_co2::text, true);
  perform set_config('rs.b1', v_b1::text, true);
  perform set_config('rs.b2', v_b2::text, true);
  perform set_config('rs.b3', v_b3::text, true);
  perform set_config('rs.r1', v_r1::text, true);
  perform set_config('rs.r2', v_r2::text, true);
  perform set_config('rs.e1', v_e1::text, true);
  perform set_config('rs.x1', v_x1::text, true);
end $$;

-- One statement as one of the actors, under RLS, answered "sqlstate|message|result"
-- (a copy of pk_as). p_role 'authenticated' (p_user null = no signed-in user)
-- or 'service_role'.
create function pg_temp.rs_as(p_user text, p_sql text, p_role text default 'authenticated') returns text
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

-- The owner of the database reads as the administrator would: books_start()
-- answers members only, so the claims name G1 while the role stays the owner.
create function pg_temp.rs_claims(p_user text) returns void
language sql as $$
  select set_config('request.jwt.claims',
    case when p_user is null then '' else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;

-- A batch's lines and cover as written an hour ago (a fixture, as the owner of
-- the database): the test runs in one transaction, so every row is "now", and
-- a row of the last 15 minutes is never taken over (final fix wave).
create function pg_temp.rs_age(p_batch uuid) returns void
language sql as $$
  update public.statement_lines set created_at = now() - interval '1 hour' where import_batch_id = p_batch;
  update public.statement_bank_balances set created_at = now() - interval '1 hour' where import_batch_id = p_batch;
$$;

-- ══ 1. record_statement ════════════════════════════════════════════════════

do $$
declare
  G3 constant text := '5a7f0000-0000-4000-8000-0000000002a3';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  G5 constant text := '5a7f0000-0000-4000-8000-0000000002a5';
  B1 constant text := '5a7f0000-0000-4000-8000-0000000002b1';
  CO uuid := current_setting('rs.co')::uuid;
  R1 uuid := current_setting('rs.r1')::uuid;
  E1 uuid := current_setting('rs.e1')::uuid;
  X1 uuid := current_setting('rs.x1')::uuid;
  q  text;
  a  text;
  r  jsonb;
  r2 jsonb;
begin
  -- B1 on R1: three lines and the cover of statement 12.
  q := format($q$select public.record_statement(%L, %L,
         '[{"key":"k1","statement_number":"12","date":"2026-11-03","amount":-1500},
           {"key":"k2","statement_number":"12","date":"2026-11-03","amount":9000},
           {"key":"k3","statement_number":"12","date":"2026-11-03","amount":-250}]',
         '{"statement_number":"12","date":"2026-11-03","opening":100000,"closing":107250,"debit_total":1750,"credit_total":9000,"debit_count":2,"credit_count":1}')::text$q$, R1, B1);
  a := pg_temp.rs_as(G4, q);
  assert split_part(a, '|', 1) = '00000', 'B1 was not recorded: ' || a;
  r := split_part(a, '|', 3)::jsonb;
  assert (r ->> 'inserted')::int = 3 and jsonb_array_length(r -> 'ids') = 3, 'B1 did not write three lines: ' || r::text;

  -- The same call again writes nothing and answers the same ids, in order.
  r2 := split_part(pg_temp.rs_as(G4, q), '|', 3)::jsonb;
  assert (r2 ->> 'inserted')::int = 0 and r2 -> 'ids' = r -> 'ids', 'B1 again wrote lines or other ids: ' || coalesce(r2::text, 'null');
  assert (select count(*) from public.statement_bank_balances where company_account_id = R1) = 1, 'the cover was written twice';
  assert (select count(*) from public.statement_lines) = 3, 'B1 again wrote lines';

  -- What each line holds.
  assert (select string_agg(l.dedup_key || '/' || l.amount || '/' || l.statement_number || '/' || l.statement_date, ';' order by l.dedup_key)
            from public.statement_lines l
           where l.company_id = CO and l.company_account_id = R1 and l.import_batch_id = B1::uuid
             and l.created_by = G4::uuid) = 'k1/-1500.00/12/2026-11-03;k2/9000.00/12/2026-11-03;k3/-250.00/12/2026-11-03',
    'the lines of B1 are not what was sent';
  assert (select dedup_key from public.statement_lines where id = (r -> 'ids' ->> 1)::uuid) = 'k2', 'the ids are not in the order of the lines';
  assert (select opening_balance || '/' || closing_balance || '/' || debit_total || '/' || credit_total || '/' || debit_count || '/' || credit_count
                 || '/' || statement_number || '/' || statement_date || '/' || import_batch_id || '/' || (company_id = CO)
            from public.statement_bank_balances where company_account_id = R1)
         = '100000.00/107250.00/1750.00/9000.00/2/1/12/2026-11-03/' || B1 || '/true',
    'the cover is not what was sent';

  -- Who may not, and what is refused.
  assert pg_temp.rs_as(G3, format('select public.record_statement(%L, %L, ''[]'')::text', R1, B1))
       = '42501|Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.|', 'the manager recorded a statement';
  assert pg_temp.rs_as(G5, format('select public.record_statement(%L, %L, ''[]'')::text', R1, B1))
       = '42501|Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.|', 'an account without a profile recorded a statement';
  assert pg_temp.rs_as(G4, format('select public.record_statement(%L, null, ''[]'')::text', R1))
       = '22023|Izvod nije naveden. Ništa nije zapisano.|', 'a statement without a batch';
  assert pg_temp.rs_as(G4, format('select public.record_statement(%L, %L, ''[]'')::text', X1, B1))
       = 'P0002|Račun firme nije pronađen ili nemate pristup toj firmi. Ništa nije zapisano.|', 'an account of another company';
  assert pg_temp.rs_as(G4, format('select public.record_statement(%L, %L, ''[]'')::text', gen_random_uuid(), B1))
       = 'P0002|Račun firme nije pronađen ili nemate pristup toj firmi. Ništa nije zapisano.|', 'an account that is not there';
  -- Ruling A: the key is unique per account. The same key on another account
  -- is another line (removed again, as the owner of the database, so the
  -- figures below are R1's alone).
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"k1","date":"2026-11-03","amount":-1500}]')::text$q$,
                                E1, '5a7f0000-0000-4000-8000-0000000002be'));
  assert split_part(a, '|', 1) = '00000', 'k1 on E1 was refused: ' || a;
  r2 := split_part(a, '|', 3)::jsonb;
  assert (r2 ->> 'inserted')::int = 1 and r2 -> 'ids' ->> 0 <> r -> 'ids' ->> 0, 'k1 on E1 answered R1''s line: ' || r2::text;
  delete from public.statement_lines where company_account_id = E1 and dedup_key = 'k1';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":null,"date":"2026-11-03","amount":0}]')::text$q$, R1, B1))
       = '22023|Red izvoda 1 nema datum ili iznos. Ništa nije zapisano.|', 'a line of zero';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"n1","date":"2026-11-03","amount":5},{"key":"n2","amount":5}]')::text$q$, R1, B1))
       = '22023|Red izvoda 2 nema datum ili iznos. Ništa nije zapisano.|', 'a line without a date';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"n3","date":"2026-11-03"}]')::text$q$, R1, B1))
       = '22023|Red izvoda 1 nema datum ili iznos. Ništa nije zapisano.|', 'a line without an amount';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"n4","date":"2026-11-03","amount":5},{"key":"n5","date":"2026-11-03","amount":10000000000000000}]')::text$q$, R1, B1))
       = '22003|Red izvoda 2 ima iznos veći nego što baza može da zapiše. Ništa nije zapisano.|', 'an amount beyond numeric(18,2)';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '{"key":"n6","date":"2026-11-03","amount":5}')::text$q$, R1, B1))
       = '22023|Redovi izvoda nisu poslati kao lista. Ništa nije zapisano.|', 'lines not sent as a list';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[]',
           '{"statement_number":"13","date":"2026-11-04","opening":107250,"debit_total":0,"credit_total":0,"debit_count":0,"credit_count":0}')::text$q$, R1, B1))
       = '22023|Zaglavlje izvoda nema broj, datum, stanja ili zbirove. Ništa nije zapisano.|', 'a cover without its closing balance';
  assert pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[]',
           '{"statement_number":"13","date":"2026-11-04","opening":107250,"closing":10000000000000000,"debit_total":0,"credit_total":0,"debit_count":0,"credit_count":0}')::text$q$, R1, B1))
       = '22003|Zaglavlje izvoda ima iznos veći nego što baza može da zapiše. Ništa nije zapisano.|', 'a cover beyond numeric(18,2)';
  assert (select count(*) from public.statement_lines) = 3, 'a refused call wrote lines';
  assert (select count(*) from public.statement_bank_balances) = 1, 'a refused call wrote a cover';
  raise notice '1 ok';
end $$;

-- ══ 2. Balances ════════════════════════════════════════════════════════════

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G3 constant text := '5a7f0000-0000-4000-8000-0000000002a3';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  G5 constant text := '5a7f0000-0000-4000-8000-0000000002a5';
  B0 constant text := '5a7f0000-0000-4000-8000-0000000002b0';
  B7 constant text := '5a7f0000-0000-4000-8000-0000000002b7';
  CO uuid := current_setting('rs.co')::uuid;
  R1 uuid := current_setting('rs.r1')::uuid;
  R2 uuid := current_setting('rs.r2')::uuid;
  a  text;
begin
  -- A line before books start does not count.
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"k0","date":"2026-10-31","amount":-999}]')::text$q$, R1, B0));
  assert split_part(a, '|', 1) = '00000', 'B0: ' || a;
  -- Two later covers without lines, on one day: 9 and 10 (10 is the last,
  -- by number and not by text).
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[]',
         '{"statement_number":"9","date":"2026-11-07","opening":107250,"closing":107250,"debit_total":0,"credit_total":0,"debit_count":0,"credit_count":0}')::text$q$, R1, B7));
  assert split_part(a, '|', 1) = '00000', 'B7 cover 9: ' || a;
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[]',
         '{"statement_number":"10","date":"2026-11-07","opening":107250,"closing":107250,"debit_total":0,"credit_total":0,"debit_count":0,"credit_count":0}')::text$q$, R1, B7));
  assert split_part(a, '|', 1) = '00000', 'B7 cover 10: ' || a;

  perform pg_temp.rs_claims(G1);
  assert (select inflow || '/' || outflow || '/' || balance || '/' || last_statement_number || '/' || last_statement_date
            from public.account_balances(array[CO], '2026-11-30') where company_account_id = R1) = '9000.00/1750.00/107250.00/12/2026-11-03',
    'R1 on 30.11';
  assert (select last_cover_closing || '/' || ours_at_last_cover || '/' || first_cover_opening || '/' || ours_before_first_cover
            from public.account_balances(array[CO], '2026-11-30') where company_account_id = R1) = '107250.00/107250.00/100000.00/100000.00',
    'R1 against the bank on 30.11';
  assert (select last_cover_number || '/' || last_cover_date || '/' || first_cover_number || '/' || first_cover_date
            from public.account_balances(array[CO], '2026-11-30') where company_account_id = R1) = '10/2026-11-07/12/2026-11-03',
    'R1: the last cover is not the latest date and highest number, or the first not the earliest';
  assert (select last_cover_number || '/' || first_cover_number
            from public.account_balances(array[CO], '2026-11-05') where company_account_id = R1) = '12/12',
    'R1 on 05.11: a cover after the day was taken';
  assert (select inflow || '/' || balance || '/' || coalesce(last_statement_number, 'null') || '/' || coalesce(last_cover_number, 'null')
                 || '/' || coalesce(ours_at_last_cover::text, 'null') || '/' || coalesce(ours_before_first_cover::text, 'null')
            from public.account_balances(array[CO], '2026-11-02') where company_account_id = R1) = '0/100000.00/null/null/null/null',
    'R1 on 02.11';
  assert (select opening_set from public.account_balances(array[CO], '2026-11-30') where company_account_id = R2) = false, 'R2 has an opening balance';
  assert (select count(*) from public.account_balances(array[CO], '2026-11-30')) = 3, 'co does not have three accounts';
  assert (select string_agg(account_number || '/' || bank_name || '/' || currency, ';' order by account_number)
            from public.account_balances(array[CO], '2026-11-30'))
         = '105-0000000000001-11/Banka Primer/RSD;105-0000000000002-22/Banka Primer/RSD;105-0000000000003-33/Banka Primer/EUR',
    'the accounts of co';
  assert (select count(*) from public.account_balances(null, '2026-11-30')) = 4, 'null is not every company';
  assert (select count(*) from public.account_balances(array[CO], null)) = 0, 'no day, and still balances';
  perform pg_temp.rs_claims(null);

  -- Nobody but a member: books_start() is null, so there is nothing.
  assert (select count(*) from public.account_balances(array[CO], '2026-11-30')) = 0, 'balances without books start';

  -- Under RLS: the manager sees his company's figure, an account without a
  -- profile sees nothing.
  assert split_part(pg_temp.rs_as(G3, format('select balance::text from public.account_balances(array[%L]::uuid[], ''2026-11-30'') where company_account_id = %L', CO, R1)), '|', 3) = '107250.00',
    'the manager does not see R1''s balance';
  assert split_part(pg_temp.rs_as(G3, 'select count(*)::text from public.account_balances(null, ''2026-11-30'')'), '|', 3) = '3',
    'the manager sees accounts of another company';
  assert split_part(pg_temp.rs_as(G5, 'select count(*)::text from public.account_balances(null, ''2026-11-30'')'), '|', 3) = '0',
    'an account without a profile sees balances';

  -- Books start unset: nothing is computed.
  update public.job_config set value = 'nije datum' where key = 'books_start';
  perform pg_temp.rs_claims(G1);
  assert (select count(*) from public.account_balances(array[CO], '2026-11-30')) = 0, 'balances without books start';
  assert (select count(*) from public.account_daily(R1, '2026-11-30')) = 0, 'days without books start';
  assert (select count(*) from public.statement_banks_without_accounts(array[CO])) = 0, 'banks without books start';
  perform pg_temp.rs_claims(null);
  update public.job_config set value = '2026-11-01' where key = 'books_start';
  raise notice '2 ok';
end $$;

-- ══ 3. A booking is not the balance ═══════════════════════════════════════

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  B1 constant uuid := '5a7f0000-0000-4000-8000-0000000002b1';
  CO uuid := current_setting('rs.co')::uuid;
  BK uuid := current_setting('rs.b1')::uuid;
  R1 uuid := current_setting('rs.r1')::uuid;
  L1 uuid; L2 uuid; L3 uuid;
  T1 uuid;
begin
  select id into L1 from public.statement_lines where dedup_key = 'k1';
  select id into L2 from public.statement_lines where dedup_key = 'k2';
  select id into L3 from public.statement_lines where dedup_key = 'k3';
  perform set_config('rs.l1', L1::text, true);
  perform set_config('rs.l2', L2::text, true);
  perform set_config('rs.l3', L3::text, true);

  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id, import_hash, statement_line_id)
  values (CO, BK, '2026-11-03', 'invoice_payment', 'RSD', 9000, 9000, false, 'posted', B1, 'k2', L2) returning id into T1;
  perform set_config('rs.t1', T1::text, true);
  -- Reclassified, re-amounted, and split into legs.
  update public.transactions set type = 'direct', tx_subtype = 'expense', amount = -1 where id = T1;
  insert into public.transactions (company_id, bank_id, transaction_date, type, tx_subtype, currency, amount, amount_rsd, pl_impact, status, import_batch_id, statement_line_id)
  values (CO, BK, '2026-11-03', 'credit_payment', 'expense', 'RSD', 7000, 7000, true, 'posted', null, null),
         (CO, BK, '2026-11-03', 'credit_payment', 'expense', 'RSD', 2000, 2000, true, 'posted', null, null);

  perform pg_temp.rs_claims(G1);
  assert (select balance from public.account_balances(array[CO], '2026-11-30') where company_account_id = R1) = 107250.00,
    'a booking moved the balance';
  perform pg_temp.rs_claims(null);
  raise notice '3 ok';
end $$;

-- ══ 4. Days ═══════════════════════════════════════════════════════════════

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G3 constant text := '5a7f0000-0000-4000-8000-0000000002a3';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  B6 constant text := '5a7f0000-0000-4000-8000-0000000002b6';
  B8 constant text := '5a7f0000-0000-4000-8000-0000000002b8';
  R1 uuid := current_setting('rs.r1')::uuid;
  R2 uuid := current_setting('rs.r2')::uuid;
  E1 uuid := current_setting('rs.e1')::uuid;
  X1 uuid := current_setting('rs.x1')::uuid;
  a  text;
begin
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"k6","statement_number":"3","date":"2026-11-04","amount":500}]')::text$q$, R2, B6));
  assert split_part(a, '|', 1) = '00000', 'B6: ' || a;
  -- E1: two days, two statements on the first.
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"e1","statement_number":"8","date":"2026-11-04","amount":200},
           {"key":"e2","statement_number":"10","date":"2026-11-04","amount":-30},
           {"key":"e3","statement_number":"9","date":"2026-11-06","amount":-50},
           {"key":"e4","statement_number":"11","date":"2026-12-02","amount":-5}]')::text$q$, E1, B8));
  assert split_part(a, '|', 1) = '00000', 'B8: ' || a;

  perform pg_temp.rs_claims(G1);
  assert (select string_agg(day || '/' || statements || '/' || inflow || '/' || outflow || '/' || balance, ';')
            from public.account_daily(R1, '2026-11-30')) = '2026-11-03/12/9000.00/1750.00/107250.00',
    'R1 by day: ' || coalesce((select string_agg(day || '/' || statements || '/' || inflow || '/' || outflow || '/' || balance, ';')
                                 from public.account_daily(R1, '2026-11-30')), 'nothing');
  assert (select count(*) from public.account_daily(R2, '2026-11-30')) = 1
     and (select balance from public.account_daily(R2, '2026-11-30')) is null, 'R2 by day';
  assert (select string_agg(day || '/' || statements || '/' || inflow || '/' || outflow || '/' || balance, ';' order by day)
            from public.account_daily(E1, '2026-11-30')) = '2026-11-04/8, 10/200.00/30.00/1170.00;2026-11-06/9/0/50.00/1120.00',
    'E1 by day: ' || coalesce((select string_agg(day || '/' || statements || '/' || inflow || '/' || outflow || '/' || balance, ';')
                                 from public.account_daily(E1, '2026-11-30')), 'nothing');
  assert (select string_agg(day::text, ';') from public.account_daily(E1, '2026-11-05')) = '2026-11-04', 'E1 to 05.11';
  assert (select count(*) from public.account_daily(R1, '2026-11-02')) = 0, 'R1 to 02.11 has days';
  perform pg_temp.rs_claims(null);
  assert split_part(pg_temp.rs_as(G3, format('select count(*)::text from public.account_daily(%L, ''2026-11-30'')', X1)), '|', 3) = '0',
    'the manager sees the days of another company''s account';
  raise notice '4 ok';
end $$;

-- ══ 5. Statements posted on no account (final fix wave: statements, not banks) ══

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G3 constant text := '5a7f0000-0000-4000-8000-0000000002a3';
  B6 constant text := '5a7f0000-0000-4000-8000-0000000002b6';
  NB constant text := '5a7f0000-0000-4000-8000-0000000002e1';   -- on no account, at a bank that has accounts
  CO uuid := current_setting('rs.co')::uuid;
  CO2 uuid := current_setting('rs.co2')::uuid;
  BK uuid := current_setting('rs.b1')::uuid;
  B2 uuid := current_setting('rs.b2')::uuid;
  v_acc uuid;
  v_list text;
begin
  -- b1 has accounts, and still a statement was posted on none: it is in no
  -- balance and is listed. A record on no account whose batch holds lines
  -- (B6's, on R2) is in a balance and is not.
  insert into public.import_logs (company_id, bank_id, import_type, file_name, date_from, date_to, row_count, filing_ref) values
    (CO, BK, 'manual_statement', 'izvod-bez-racuna.txt', '2026-11-20', '2026-11-20', 1, NB),
    (CO, BK, 'manual_statement', 'izvod-b6.txt',         '2026-11-04', '2026-11-04', 1, B6);

  perform pg_temp.rs_claims(G1);
  select string_agg(bank_name || '/' || statements, ';' order by bank_name) into v_list
    from public.statement_banks_without_accounts(array[CO]);
  assert v_list = 'Banka Primer/1;Strana banka Primer/1', 'statements on no account: ' || coalesce(v_list, 'none');
  -- co2's bank has had an account since; its statement still is in no balance.
  select string_agg(bank_name || '/' || statements, ';' order by bank_name) into v_list
    from public.statement_banks_without_accounts(array[CO2]);
  assert v_list = 'Druga banka Primer/1', 'co2, account added after the statement: ' || coalesce(v_list, 'none');

  -- The account added after the statement: the statement is still listed.
  insert into public.company_bank_accounts (company_id, bank_id, bank_name, account_number, currency)
  values (CO, B2, 'Strana banka Primer', '105-0000000000005-55', 'RSD') returning id into v_acc;
  select string_agg(bank_name || '/' || statements, ';' order by bank_name) into v_list
    from public.statement_banks_without_accounts(array[CO]);
  assert v_list = 'Banka Primer/1;Strana banka Primer/1', 'the account added after the statement hid it: ' || coalesce(v_list, 'none');
  delete from public.company_bank_accounts where id = v_acc;
  perform pg_temp.rs_claims(null);

  assert split_part(pg_temp.rs_as(G3, 'select string_agg(bank_name, '';'' order by bank_name) from public.statement_banks_without_accounts(null)'), '|', 3)
       = 'Banka Primer;Strana banka Primer',
    'the manager, every visible company';
  raise notice '5 ok';
end $$;

-- ══ 6. RLS and column grants ═══════════════════════════════════════════════

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  G5 constant text := '5a7f0000-0000-4000-8000-0000000002a5';
  CO uuid := current_setting('rs.co')::uuid;
  R1 uuid := current_setting('rs.r1')::uuid;
  L1 uuid := current_setting('rs.l1')::uuid;
  L3 uuid := current_setting('rs.l3')::uuid;
  a  text;
begin
  assert split_part(pg_temp.rs_as(G5, 'select count(*)::text from public.statement_lines'), '|', 3) = '0', 'no profile reads lines';
  assert split_part(pg_temp.rs_as(G5, 'select count(*)::text from public.statement_bank_balances'), '|', 3) = '0', 'no profile reads covers';
  assert split_part(pg_temp.rs_as(G4, 'select count(*)::text from public.statement_lines'), '|', 3) = '9', 'the assistant does not read the lines of co';
  assert split_part(pg_temp.rs_as(G4, format('update public.statement_lines set dedup_key = ''x'' where id = %L returning 1', L1)), '|', 1) = '42501',
    'the assistant rewrote a key';
  assert split_part(pg_temp.rs_as(G4, format('update public.statement_lines set company_account_id = %L where id = %L returning 1', R1, L1)), '|', 1) = '42501',
    'the assistant moved a line';
  assert split_part(pg_temp.rs_as(G4, format('update public.statement_lines set import_batch_id = gen_random_uuid() where id = %L returning 1', L1)), '|', 1) = '42501',
    'the assistant moved a line to another batch';
  a := pg_temp.rs_as(G4, format('update public.statement_lines set amount = -1600 where id = %L returning 1', L1));
  assert split_part(a, '|', 1) = '00000' and split_part(a, '|', 3) = '1', 'the assistant cannot correct an amount: ' || a;
  assert split_part(pg_temp.rs_as(G4, format('with d as (delete from public.statement_lines where id = %L returning 1) select count(*)::text from d', L3)), '|', 3) = '0',
    'the assistant deleted a line';
  assert split_part(pg_temp.rs_as(G4, format('with d as (delete from public.statement_bank_balances where company_account_id = %L returning 1) select count(*)::text from d', R1)), '|', 1) = '42501',
    'the assistant deleted a cover';
  assert split_part(pg_temp.rs_as(G1, format('update public.statement_bank_balances set closing_balance = 1 where company_account_id = %L returning 1', R1)), '|', 1) = '42501',
    'the administrator rewrote a cover';
  -- The amount correction is audited.
  assert exists (select 1 from public.audit_log where table_name = 'statement_lines' and record_id = L1 and action = 'UPDATE'
                    and user_id = '5a7f0000-0000-4000-8000-0000000002a4'), 'the correction is not audited';
  raise notice '6 ok';
end $$;

-- ══ 7. Period lock: November closed ═══════════════════════════════════════

do $$
declare
  G2 constant text := '5a7f0000-0000-4000-8000-0000000002a2';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  B9 constant text := '5a7f0000-0000-4000-8000-0000000002b9';
  CO uuid := current_setting('rs.co')::uuid;
  R1 uuid := current_setting('rs.r1')::uuid;
  L1 uuid := current_setting('rs.l1')::uuid;
  L3 uuid := current_setting('rs.l3')::uuid;
  a  text;
begin
  insert into public.closed_periods (company_id, period) values (CO, '2026-11-01');
  -- Posting statement 12 again writes nothing, so the closed month does not
  -- refuse it: every key is on R1 and the cover is there.
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"k1","statement_number":"12","date":"2026-11-03","amount":-1500},
           {"key":"k2","statement_number":"12","date":"2026-11-03","amount":9000},
           {"key":"k3","statement_number":"12","date":"2026-11-03","amount":-250}]',
         '{"statement_number":"12","date":"2026-11-03","opening":100000,"closing":107250,"debit_total":1750,"credit_total":9000,"debit_count":2,"credit_count":1}')::text$q$,
         R1, '5a7f0000-0000-4000-8000-0000000002b1'));
  assert split_part(a, '|', 1) = '00000'
     and split_part(a, '|', 3)::jsonb = jsonb_build_object('ids', jsonb_build_array(L1, current_setting('rs.l2'), L3), 'inserted', 0),
    'posting statement 12 again into a closed month: ' || a;
  assert split_part(pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"k9","date":"2026-11-05","amount":5}]')::text$q$, R1, B9)), '|', 1) = '23514',
    'a line was written into a closed month';
  assert split_part(pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[]',
           '{"statement_number":"14","date":"2026-11-09","opening":1,"closing":1,"debit_total":0,"credit_total":0,"debit_count":0,"credit_count":0}')::text$q$, R1, B9)), '|', 1) = '23514',
    'a cover was written into a closed month';
  assert split_part(pg_temp.rs_as(G2, format('update public.statement_lines set amount = 1 where id = %L returning 1', L1)), '|', 1) = '23514',
    'a line of a closed month was corrected';
  assert split_part(pg_temp.rs_as(G2, format('delete from public.statement_lines where id = %L returning 1', L3)), '|', 1) = '23514',
    'a line of a closed month was deleted';
  delete from public.closed_periods where company_id = CO and period = '2026-11-01';
  raise notice '7 ok';
end $$;

-- ══ 8. Deleting a statement (Review Focus 1 and 4) ═════════════════════════

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G2 constant text := '5a7f0000-0000-4000-8000-0000000002a2';
  G3 constant text := '5a7f0000-0000-4000-8000-0000000002a3';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  B1 constant uuid := '5a7f0000-0000-4000-8000-0000000002b1';
  B2 constant uuid := '5a7f0000-0000-4000-8000-0000000002b2';
  B3 constant uuid := '5a7f0000-0000-4000-8000-0000000002b3';
  B4 constant uuid := '5a7f0000-0000-4000-8000-0000000002b4';
  B5 constant uuid := '5a7f0000-0000-4000-8000-0000000002b5';
  CO uuid := current_setting('rs.co')::uuid;
  BK uuid := current_setting('rs.b1')::uuid;
  R1 uuid := current_setting('rs.r1')::uuid;
  L1 uuid := current_setting('rs.l1')::uuid;
  L2 uuid := current_setting('rs.l2')::uuid;
  L3 uuid := current_setting('rs.l3')::uuid;
  T1 uuid := current_setting('rs.t1')::uuid;
  a  text;
  r  jsonb;
begin
  -- k1 rejected at B1, booked later by T2 in batch B2.
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id, import_hash, statement_line_id)
  values (CO, BK, '2026-11-03', 'direct', 'RSD', 1500, 1500, true, 'posted', B2, 'k1', L1);
  a := pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', B2));
  assert split_part(a, '|', 3)::jsonb
         @> '{"transactions_deleted":1,"statement_lines_removed":0,"statement_lines_kept":0,"bank_balances_removed":0}', 'B2: ' || a;
  assert (select import_batch_id from public.statement_lines where id = L1) = B1, 'deleting B2 moved or removed L1';

  -- The same file again (B3): k1 is already written, its id comes back, and
  -- T3 books it.
  r := split_part(pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L, '[{"key":"k1","statement_number":"12","date":"2026-11-03","amount":-1500}]')::text$q$, R1, B3)), '|', 3)::jsonb;
  assert (r ->> 'inserted')::int = 0 and r -> 'ids' ->> 0 = L1::text, 'B3 did not find L1: ' || coalesce(r::text, 'null');
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id, statement_line_id)
  values (CO, BK, '2026-11-03', 'direct', 'RSD', 1500, 1500, true, 'posted', B3, L1);

  -- Deleting B1 removes k2, k3 and the cover, and passes k1 to B3.
  a := pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', B1));
  assert split_part(a, '|', 3)::jsonb
         @> '{"transactions_deleted":1,"statement_lines_removed":2,"statement_lines_kept":1,"bank_balances_removed":1,"statement_records_removed":1}', 'B1: ' || a;
  assert (select import_batch_id from public.statement_lines where id = L1) = B3, 'L1 did not pass to B3';
  assert not exists (select 1 from public.statement_lines where id in (L2, L3)), 'L2 or L3 left';
  assert (select statement_line_id is null and deleted_at is not null from public.transactions where id = T1), 'T1 still points at a deleted line, or is live';
  assert (select count(*) from public.statement_bank_balances where company_account_id = R1) = 2, 'B7''s covers went with B1';

  -- B4: two lines, no booking, one statement record (every row rejected).
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"k41","statement_number":"15","date":"2026-11-08","amount":-70},{"key":"k42","statement_number":"15","date":"2026-11-08","amount":70}]')::text$q$, R1, B4));
  assert split_part(a, '|', 1) = '00000', 'B4: ' || a;
  -- A live booking of ANOTHER company points at k41 (a foreign key reads past
  -- RLS): it never takes the line across companies.
  insert into public.transactions (company_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id, statement_line_id)
  values (current_setting('rs.co2')::uuid, '2026-11-08', 'direct', 'RSD', 70, 70, true, 'posted', '5a7f0000-0000-4000-8000-0000000002bf',
          (select id from public.statement_lines where dedup_key = 'k41'));
  a := pg_temp.rs_as(G2, format('select public.delete_statement_cascade(%L)::text', B4));
  assert split_part(a, '|', 3)::jsonb
         @> '{"transactions_deleted":0,"statement_lines_removed":2,"statement_lines_kept":0,"statement_records_removed":1}', 'B4: ' || a;
  assert pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', B4)) like 'P0002|Izvod % nema nijednu stavku%', 'B4 again';

  -- B5: lines only, written while November was open; then November closed →
  -- refused before any write, in Serbian.
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"k51","date":"2026-11-05","amount":-10},{"key":"k52","date":"2026-11-05","amount":20}]')::text$q$, R1, B5));
  assert split_part(a, '|', 1) = '00000', 'B5: ' || a;
  insert into public.closed_periods (company_id, period) values (CO, '2026-11-01');
  a := pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', B5));
  assert a like '23514|Ništa nije obrisano: izvod ima stavke u zaključanom periodu 2026-11%', 'B5 closed: ' || a;
  assert (select count(*) from public.statement_lines where import_batch_id = B5) = 2, 'B5 lost lines';
  assert pg_temp.rs_as(G3, format('select public.delete_statement_cascade(%L)::text', B5)) = '42501|Samo administrator ili vlasnik može da obriše izvod.|',
    'the manager';
  delete from public.closed_periods where company_id = CO and period = '2026-11-01';
  raise notice '8 ok';
end $$;

-- ══ 9. An account with lines cannot be deleted ═════════════════════════════

do $$
declare
  R1 uuid := current_setting('rs.r1')::uuid;
  v_state text;
begin
  begin
    delete from public.company_bank_accounts where id = R1;
    v_state := '00000';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
  end;
  -- `on delete restrict` answers restrict_violation (23001), not the
  -- 23503 of a `no action` key.
  assert v_state = '23001', 'an account with lines was deleted: ' || v_state;
  raise notice '9 ok';
end $$;

-- ══ 10. Giving up a batch whose bookings failed (ruling B) ══════════════════

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G3 constant text := '5a7f0000-0000-4000-8000-0000000002a3';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  G5 constant text := '5a7f0000-0000-4000-8000-0000000002a5';
  BA constant uuid := '5a7f0000-0000-4000-8000-0000000002c1';   -- orphan: lines and cover only
  BL constant uuid := '5a7f0000-0000-4000-8000-0000000002c2';   -- has its statement record
  BB constant uuid := '5a7f0000-0000-4000-8000-0000000002c3';   -- a live booking of another batch on its line
  BT constant uuid := '5a7f0000-0000-4000-8000-0000000002c4';   -- a live booking of its own, on no line
  BC constant uuid := '5a7f0000-0000-4000-8000-0000000002c5';   -- orphan in a month closed since
  BX constant uuid := '5a7f0000-0000-4000-8000-0000000002c6';   -- orphan of another company
  POSTED constant text := 'Izvod je već proknjižen; briše se preko „Obriši izvod“. Ništa nije obrisano.';
  CO  uuid := current_setting('rs.co')::uuid;
  CO2 uuid := current_setting('rs.co2')::uuid;
  BK  uuid := current_setting('rs.b1')::uuid;
  R2  uuid := current_setting('rs.r2')::uuid;
  X1  uuid := current_setting('rs.x1')::uuid;
  a   text;
  q   text;
begin
  q := $q$select public.record_statement(%L, %L, '[{"key":%s,"statement_number":"20","date":"2026-11-12","amount":-40},{"key":null,"statement_number":"20","date":"2026-11-12","amount":15}]'%s)::text$q$;
  a := pg_temp.rs_as(G4, format(q, R2, BA, '"a1"', $c$, '{"statement_number":"20","date":"2026-11-12","opening":0,"closing":-25,"debit_total":40,"credit_total":15,"debit_count":1,"credit_count":1}'$c$));
  assert split_part(a, '|', 1) = '00000', 'BA: ' || a;
  a := pg_temp.rs_as(G4, format(q, R2, BL, '"l1"', ''));
  assert split_part(a, '|', 1) = '00000', 'BL: ' || a;
  insert into public.import_logs (company_id, bank_id, import_type, file_name, row_count, filing_ref)
  values (CO, BK, 'bank_statement', 'izvod-20.txt', 2, BL::text);
  a := pg_temp.rs_as(G4, format(q, R2, BB, '"b1"', ''));
  assert split_part(a, '|', 1) = '00000', 'BB: ' || a;
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id, statement_line_id)
  values (CO, BK, '2026-11-12', 'direct', 'RSD', 40, 40, true, 'posted', '5a7f0000-0000-4000-8000-0000000002cf',
          (select id from public.statement_lines where dedup_key = 'b1'));
  a := pg_temp.rs_as(G4, format(q, R2, BT, '"t1"', ''));
  assert split_part(a, '|', 1) = '00000', 'BT: ' || a;
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id)
  values (CO, BK, '2026-11-12', 'credit_payment', 'RSD', 40, 40, true, 'posted', BT);
  a := pg_temp.rs_as(G4, format(q, R2, BC, '"c1"', ''));
  assert split_part(a, '|', 1) = '00000', 'BC: ' || a;
  -- co2's line, written as the owner of the database (G4 may not see co2).
  insert into public.statement_lines (company_id, company_account_id, import_batch_id, statement_date, amount, dedup_key)
  values (CO2, X1, BX, '2026-11-12', 5, 'x1');

  -- Who may not.
  assert pg_temp.rs_as(G3, format('select public.abandon_statement_batch(%L)::text', BA))
       = '42501|Samo finansijski tim može da poništi nedovršeno knjiženje izvoda. Ništa nije obrisano.|', 'the manager gave up a batch';
  assert pg_temp.rs_as(G5, format('select public.abandon_statement_batch(%L)::text', BA))
       = '42501|Samo finansijski tim može da poništi nedovršeno knjiženje izvoda. Ništa nije obrisano.|', 'no profile gave up a batch';
  assert pg_temp.rs_as(G4, 'select public.abandon_statement_batch(null)::text')
       = '22023|Izvod nije naveden. Ništa nije obrisano.|', 'no batch';
  assert pg_temp.rs_as(G4, format('select public.abandon_statement_batch(%L)::text', BX))
       = '42501|Nemate pristup toj firmi.|', 'the assistant gave up another company''s batch';
  assert not has_function_privilege('anon', 'public.abandon_statement_batch(uuid)', 'execute'), 'anon may give up a batch';

  -- What is posted is refused, and stays.
  assert pg_temp.rs_as(G4, format('select public.abandon_statement_batch(%L)::text', BL)) = '23514|' || POSTED || '|', 'BL with its record';
  assert pg_temp.rs_as(G4, format('select public.abandon_statement_batch(%L)::text', BB)) = '23514|' || POSTED || '|', 'BB with a booking on its line';
  assert pg_temp.rs_as(G4, format('select public.abandon_statement_batch(%L)::text', BT)) = '23514|' || POSTED || '|', 'BT with a booking of its own';
  assert (select count(*) from public.statement_lines where import_batch_id in (BL, BB, BT)) = 6, 'a refused batch lost lines';

  -- A closed month refuses before any write, in Serbian.
  insert into public.closed_periods (company_id, period) values (CO, '2026-11-01');
  a := pg_temp.rs_as(G4, format('select public.abandon_statement_batch(%L)::text', BC));
  assert a like '23514|Ništa nije obrisano: izvod ima stavke u zaključanom periodu 2026-11%', 'BC closed: ' || a;
  delete from public.closed_periods where company_id = CO and period = '2026-11-01';

  -- The orphan goes, lines and cover, as the assistant who posted it.
  a := pg_temp.rs_as(G4, format('select public.abandon_statement_batch(%L)::text', BA));
  assert a = '00000||2', 'BA: ' || a;
  assert not exists (select 1 from public.statement_lines where import_batch_id = BA)
     and not exists (select 1 from public.statement_bank_balances where import_batch_id = BA), 'BA left lines or its cover';
  assert pg_temp.rs_as(G4, format('select public.abandon_statement_batch(%L)::text', BA)) = '00000||0', 'BA again';
  -- Its key is free again on R2: posting the file once more writes a line.
  a := pg_temp.rs_as(G4, format(q, R2, BA, '"a1"', ''));
  assert (split_part(a, '|', 3)::jsonb ->> 'inserted')::int = 2, 'BA posted again: ' || a;

  -- A booking of ANOTHER company on its line does not make a batch posted.
  a := pg_temp.rs_as(G4, format(q, R2, '5a7f0000-0000-4000-8000-0000000002c7', '"y1"', ''));
  assert split_part(a, '|', 1) = '00000', 'BY: ' || a;
  insert into public.transactions (company_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id, statement_line_id)
  values (CO2, '2026-11-12', 'direct', 'RSD', 40, 40, true, 'posted', '5a7f0000-0000-4000-8000-0000000002cf',
          (select id from public.statement_lines where dedup_key = 'y1'));
  a := pg_temp.rs_as(G4, format('select public.abandon_statement_batch(%L)::text', '5a7f0000-0000-4000-8000-0000000002c7'));
  assert a = '00000||2', 'BY with another company''s booking: ' || a;
  raise notice '10 ok';
end $$;

-- ══ 11. A post again takes over an unfinished post's rows (fix round 2) ════

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  OA constant uuid := '5a7f0000-0000-4000-8000-0000000002d1';   -- unfinished: lines and cover, no record, no booking
  OB constant uuid := '5a7f0000-0000-4000-8000-0000000002d2';   -- the same file posted again
  PA constant uuid := '5a7f0000-0000-4000-8000-0000000002d3';   -- recorded
  PB constant uuid := '5a7f0000-0000-4000-8000-0000000002d4';
  QA constant uuid := '5a7f0000-0000-4000-8000-0000000002d5';   -- no record, but a live booking on its line
  QB constant uuid := '5a7f0000-0000-4000-8000-0000000002d6';
  OC constant uuid := '5a7f0000-0000-4000-8000-0000000002d7';   -- unfinished, in a month closed since
  OD constant uuid := '5a7f0000-0000-4000-8000-0000000002d8';
  OF_ constant uuid := '5a7f0000-0000-4000-8000-0000000002d9';  -- unfinished, but written just now
  OG constant uuid := '5a7f0000-0000-4000-8000-0000000002da';
  CO uuid := current_setting('rs.co')::uuid;
  BK uuid := current_setting('rs.b1')::uuid;
  E1 uuid := current_setting('rs.e1')::uuid;
  q  text;
  a  text;
  r  jsonb;
  r2 jsonb;
  v_before numeric;
begin
  perform pg_temp.rs_claims(G1);
  select balance into v_before from public.account_balances(array[CO], '2026-11-30') where company_account_id = E1;
  perform pg_temp.rs_claims(null);

  q := $q$select public.record_statement(%L, %L,
         '[{"key":"o1","statement_number":"30","date":"2026-11-15","amount":100},
           {"key":"o2","statement_number":"30","date":"2026-11-15","amount":-40}]',
         '{"statement_number":"30","date":"2026-11-15","opening":1120,"closing":1180,"debit_total":40,"credit_total":100,"debit_count":1,"credit_count":1}')::text$q$;
  a := pg_temp.rs_as(G4, format(q, E1, OA));
  assert split_part(a, '|', 1) = '00000', 'OA: ' || a;
  r := split_part(a, '|', 3)::jsonb;
  -- OA's bookings failed and it was never given up; an hour later the file
  -- is posted again. (Written as the owner of the database: a fixture.)
  perform pg_temp.rs_age(OA);
  a := pg_temp.rs_as(G4, format(q, E1, OB));
  r2 := split_part(a, '|', 3)::jsonb;
  assert (r2 ->> 'inserted')::int = 0 and r2 -> 'ids' = r -> 'ids', 'OB did not answer OA''s lines: ' || a;
  assert (select count(*) from public.statement_lines where import_batch_id = OB) = 2
     and (select count(*) from public.statement_bank_balances where import_batch_id = OB) = 1
     and not exists (select 1 from public.statement_lines where import_batch_id = OA)
     and not exists (select 1 from public.statement_bank_balances where import_batch_id = OA),
    'OB did not take over OA''s lines and cover';
  insert into public.import_logs (company_id, bank_id, import_type, file_name, row_count, filing_ref)
  values (CO, BK, 'bank_statement', 'izvod-30.txt', 2, OB::text);
  -- "Obriši izvod" on OB removes them, and the balance is what it was.
  a := pg_temp.rs_as(G1, format('select public.delete_statement_cascade(%L)::text', OB));
  assert split_part(a, '|', 3)::jsonb
         @> '{"statement_lines_removed":2,"bank_balances_removed":1,"statement_records_removed":1}', 'OB: ' || a;
  perform pg_temp.rs_claims(G1);
  assert (select balance from public.account_balances(array[CO], '2026-11-30') where company_account_id = E1) = v_before,
    'the balance of E1 is not what it was before OA';
  perform pg_temp.rs_claims(null);

  -- A recorded batch keeps its line.
  q := $q$select public.record_statement(%L, %L, '[{"key":%s,"statement_number":"31","date":"2026-11-16","amount":7}]')::text$q$;
  a := pg_temp.rs_as(G4, format(q, E1, PA, '"p1"'));
  assert split_part(a, '|', 1) = '00000', 'PA: ' || a;
  insert into public.import_logs (company_id, bank_id, import_type, file_name, row_count, filing_ref)
  values (CO, BK, 'bank_statement', 'izvod-31.txt', 1, PA::text);
  perform pg_temp.rs_age(PA);
  a := pg_temp.rs_as(G4, format(q, E1, PB, '"p1"'));
  assert (split_part(a, '|', 3)::jsonb ->> 'inserted')::int = 0, 'PB: ' || a;
  assert (select import_batch_id from public.statement_lines where dedup_key = 'p1') = PA, 'PB took over a recorded batch''s line';

  -- A batch with a live booking on its line keeps it.
  a := pg_temp.rs_as(G4, format(q, E1, QA, '"q1"'));
  assert split_part(a, '|', 1) = '00000', 'QA: ' || a;
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id, statement_line_id)
  values (CO, BK, '2026-11-16', 'direct', 'EUR', 7, 820, true, 'posted', '5a7f0000-0000-4000-8000-0000000002df',
          (select id from public.statement_lines where dedup_key = 'q1'));
  perform pg_temp.rs_age(QA);
  a := pg_temp.rs_as(G4, format(q, E1, QB, '"q1"'));
  assert (split_part(a, '|', 3)::jsonb ->> 'inserted')::int = 0, 'QB: ' || a;
  assert (select import_batch_id from public.statement_lines where dedup_key = 'q1') = QA, 'QB took over a booked batch''s line';

  -- An unfinished post in a month closed since: refused in Serbian, nothing moves.
  q := $q$select public.record_statement(%L, %L, '[{"key":"c9","statement_number":"32","date":"2026-11-17","amount":3}]')::text$q$;
  a := pg_temp.rs_as(G4, format(q, E1, OC));
  assert split_part(a, '|', 1) = '00000', 'OC: ' || a;
  perform pg_temp.rs_age(OC);
  insert into public.closed_periods (company_id, period) values (CO, '2026-11-01');
  a := pg_temp.rs_as(G4, format(q, E1, OD));
  assert a = '23514|Ništa nije zapisano: izvod ponovo knjiži redove nedovršenog knjiženja iz zaključanog perioda 2026-11 — '
          || 'otključajte 2026-11 u Podešavanjima → Zaključani periodi, pa ponovo proknjižite izvod.|', 'OD closed: ' || a;
  assert (select import_batch_id from public.statement_lines where dedup_key = 'c9') = OC, 'OD moved a line of a closed month';
  delete from public.closed_periods where company_id = CO and period = '2026-11-01';

  -- Called directly: the posting bar.
  assert pg_temp.rs_as('5a7f0000-0000-4000-8000-0000000002a3',
           format('select public.adopt_orphan_statement_row(''line'', %L, %L)::text',
                  (select id from public.statement_lines where dedup_key = 'c9'), OD))
       = '42501|Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.|', 'the manager moved a line';
  assert not has_function_privilege('anon', 'public.adopt_orphan_statement_row(text, uuid, uuid)', 'execute'), 'anon may move a line';

  -- An unfinished post written in the last 15 minutes is never taken over:
  -- its bookings may still be on their way in another session.
  q := $q$select public.record_statement(%L, %L, '[{"key":"f1","statement_number":"33","date":"2026-11-18","amount":4}]')::text$q$;
  a := pg_temp.rs_as(G4, format(q, E1, OF_));
  assert split_part(a, '|', 1) = '00000', 'OF: ' || a;
  a := pg_temp.rs_as(G4, format(q, E1, OG));
  assert split_part(a, '|', 1) = '00000' and (split_part(a, '|', 3)::jsonb ->> 'inserted')::int = 0, 'OG: ' || a;
  assert (select import_batch_id from public.statement_lines where dedup_key = 'f1') = OF_, 'OG took over a post in flight';

  -- A row gone since the caller found it: try again, never "0 moved".
  assert pg_temp.rs_as(G4, format('select public.adopt_orphan_statement_row(''line'', %L, %L)::text', gen_random_uuid(), OG))
       = '40001|Red izvoda je istovremeno obrisan; pokušajte ponovo. Ništa nije zapisano.|', 'a line gone mid-call';
  assert pg_temp.rs_as(G4, format('select public.adopt_orphan_statement_row(''cover'', %L, %L)::text', gen_random_uuid(), OG))
       = '40001|Zaglavlje izvoda je istovremeno obrisano; pokušajte ponovo. Ništa nije zapisano.|', 'a cover gone mid-call';
  raise notice '11 ok';
end $$;

-- ══ 12. The bank's check is made at the statement, not at the date (final fix wave) ══

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  CO uuid := current_setting('rs.co')::uuid;
  BK uuid := current_setting('rs.b1')::uuid;
  R3 uuid;
  a  text;
  v  record;
begin
  -- R3: opening 100000.00. On 25.11 three statements: 1 without a cover
  -- (-100), 2 with its cover (opening 99900, closing 99800; -100), 3 without
  -- a cover (+50). The books are right, so both checks agree.
  insert into public.company_bank_accounts (company_id, bank_id, bank_name, account_number, currency, opening_balance, opening_balance_set)
  values (CO, BK, 'Banka Primer', '105-0000000000004-44', 'RSD', 100000.00, true) returning id into R3;

  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"m1","statement_number":"1","date":"2026-11-25","amount":-100}]')::text$q$, R3, '5a7f0000-0000-4000-8000-0000000002f1'));
  assert split_part(a, '|', 1) = '00000', 'M1a: ' || a;
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"m2","statement_number":"2","date":"2026-11-25","amount":-100}]',
         '{"statement_number":"2","date":"2026-11-25","opening":99900,"closing":99800,"debit_total":100,"credit_total":0,"debit_count":1,"credit_count":0}')::text$q$,
         R3, '5a7f0000-0000-4000-8000-0000000002f2'));
  assert split_part(a, '|', 1) = '00000', 'M1b: ' || a;
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"m3","statement_number":"3","date":"2026-11-25","amount":50}]')::text$q$, R3, '5a7f0000-0000-4000-8000-0000000002f3'));
  assert split_part(a, '|', 1) = '00000', 'M1c: ' || a;

  perform pg_temp.rs_claims(G1);
  select * into v from public.account_balances(array[CO], '2026-11-30') where company_account_id = R3;
  assert v.first_cover_opening = 99900.00 and v.ours_before_first_cover = 99900.00,
    'before the first cover: ours ' || v.ours_before_first_cover || ', the bank''s ' || v.first_cover_opening;
  assert v.last_cover_closing = 99800.00 and v.ours_at_last_cover = 99800.00,
    'at the last cover: ours ' || v.ours_at_last_cover || ', the bank''s ' || v.last_cover_closing;
  assert v.balance = 99850.00 and v.last_statement_number = '3', 'R3 on 30.11: ' || v.balance || ' / ' || v.last_statement_number;
  perform pg_temp.rs_claims(null);

  -- "Poslednji izvod" orders as the covers do: 10 posted before 9 on one
  -- day is still the last (by number, not by when it was posted).
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"m10","statement_number":"10","date":"2026-11-26","amount":7}]')::text$q$, R3, '5a7f0000-0000-4000-8000-0000000002f4'));
  assert split_part(a, '|', 1) = '00000', 'M2 10: ' || a;
  a := pg_temp.rs_as(G4, format($q$select public.record_statement(%L, %L,
         '[{"key":"m9","statement_number":"9","date":"2026-11-26","amount":3}]')::text$q$, R3, '5a7f0000-0000-4000-8000-0000000002f5'));
  assert split_part(a, '|', 1) = '00000', 'M2 9: ' || a;
  update public.statement_lines set created_at = now() - interval '2 hours' where dedup_key = 'm10' and company_account_id = R3;
  update public.statement_lines set created_at = now() - interval '1 hour' where dedup_key = 'm9' and company_account_id = R3;

  perform pg_temp.rs_claims(G1);
  select * into v from public.account_balances(array[CO], '2026-11-30') where company_account_id = R3;
  assert v.last_statement_number || '/' || v.last_statement_date = '10/2026-11-26', 'the last statement: ' || v.last_statement_number;
  assert v.ours_at_last_cover = 99800.00 and v.balance = 99860.00, 'R3 with the 26th: ' || v.ours_at_last_cover || ' / ' || v.balance;
  select * into v from public.account_balances(array[CO], '2026-11-25') where company_account_id = R3;
  assert v.last_statement_number = '3', 'the last statement on 25.11: ' || v.last_statement_number;
  perform pg_temp.rs_claims(null);
  raise notice '12 ok';
end $$;

-- ══ 13. A batch belongs to one company (final fix wave) ════════════════════

do $$
declare
  G1 constant text := '5a7f0000-0000-4000-8000-0000000002a1';
  G4 constant text := '5a7f0000-0000-4000-8000-0000000002a4';
  Z1 constant uuid := '5a7f0000-0000-4000-8000-0000000002e2';   -- co2's statement record
  Z2 constant uuid := '5a7f0000-0000-4000-8000-0000000002e3';   -- co2's line
  Z3 constant uuid := '5a7f0000-0000-4000-8000-0000000002e4';   -- co2's booking
  OZ constant uuid := '5a7f0000-0000-4000-8000-0000000002e5';   -- co's unfinished post
  OTHER constant text := 'Ovaj izvod pripada drugoj firmi. Ništa nije zapisano.';
  CO2 uuid := current_setting('rs.co2')::uuid;
  B3 uuid := current_setting('rs.b3')::uuid;
  R2 uuid := current_setting('rs.r2')::uuid;
  X1 uuid := current_setting('rs.x1')::uuid;
  q  text;
  a  text;
begin
  insert into public.import_logs (company_id, bank_id, import_type, file_name, row_count, filing_ref, company_account_id)
  values (CO2, B3, 'bank_statement', 'druga-z1.txt', 1, Z1, X1);
  insert into public.statement_lines (company_id, company_account_id, import_batch_id, statement_date, amount, dedup_key)
  values (CO2, X1, Z2, '2026-11-20', 5, 'z2');
  insert into public.transactions (company_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id)
  values (CO2, '2026-11-20', 'direct', 'RSD', 5, 5, true, 'posted', Z3);

  q := $q$select public.record_statement(%L, %L, '[{"key":"zz","statement_number":"40","date":"2026-11-20","amount":5}]')::text$q$;
  assert pg_temp.rs_as(G4, format(q, R2, Z1)) = '23514|' || OTHER || '|', 'lines written into another company''s recorded statement';
  assert pg_temp.rs_as(G4, format(q, R2, Z2)) = '23514|' || OTHER || '|', 'lines written into a batch of another company''s lines';
  assert pg_temp.rs_as(G4, format(q, R2, Z3)) = '23514|' || OTHER || '|', 'lines written into a batch of another company''s booking';
  -- The administrator sees both companies, and is refused all the same.
  assert pg_temp.rs_as(G1, format(q, R2, Z1)) = '23514|' || OTHER || '|', 'the administrator wrote into another company''s statement';
  assert not exists (select 1 from public.statement_lines where dedup_key = 'zz'), 'a refused call wrote a line';

  -- Taking over an orphan into another company's batch is refused too, and
  -- the line stays where it was.
  a := pg_temp.rs_as(G4, format(q, R2, OZ));
  assert split_part(a, '|', 1) = '00000', 'OZ: ' || a;
  perform pg_temp.rs_age(OZ);
  assert pg_temp.rs_as(G4, format('select public.adopt_orphan_statement_row(''line'', %L, %L)::text',
           (select id from public.statement_lines where dedup_key = 'zz'), Z2)) = '23514|' || OTHER || '|',
    'an orphan line moved into another company''s batch';
  assert (select import_batch_id from public.statement_lines where dedup_key = 'zz') = OZ, 'the orphan line moved';

  -- Called directly: the posting bar, and no anon.
  assert pg_temp.rs_as('5a7f0000-0000-4000-8000-0000000002a3', format('select public.check_statement_batch_company(%L, %L)::text', Z1, CO2))
       = '42501|Samo finansijski tim može da knjiži izvode. Ništa nije zapisano.|', 'the manager asked the batch check';
  assert not has_function_privilege('anon', 'public.check_statement_batch_company(uuid, uuid)', 'execute'), 'anon may ask the batch check';
  raise notice '13 ok';
end $$;

do $$ begin raise notice 'ALL TESTS PASSED'; end $$;
