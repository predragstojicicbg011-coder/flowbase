-- Tests for 20261130140000_racuni_firme_i_pocetno_stanje.sql.
--
-- Run in ONE transaction that is rolled back, with the migration (begin/commit
-- stripped) in front when the database lacks it:
--   begin; \i <migration>; \i supabase/tests/racuni_firme_i_pocetno_stanje_test.sql; rollback;
-- Fixtures only (companies "Test firma (TEST-RP)" and "Druga firma (TEST-RP)",
-- users 5a7f...f1-f5, invented account numbers and figures, e-mails
-- @primer.rs), always rolled back. Run as the database owner. Ends with
-- ALL TESTS PASSED.
--
-- Actors: f1 administrator, f2 owner, f3 manager with access to co only,
-- f4 administrative assistant with access to no company, f5 a signed-in
-- account with no profile.
--
-- Banks: b1 (co), b2 (co2).
-- Accounts: A1 (co, b1, 105-0000000000001-11, RSD), A2 (co2, no bank,
-- 105-0000000000002-22, EUR).

\set ON_ERROR_STOP on

do $$
declare
  v_co uuid; v_co2 uuid; v_b1 uuid; v_b2 uuid; v_a1 uuid; v_a2 uuid;
begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values
      ('5a7f0000-0000-4000-8000-0000000000f1', 'rp-test-f1@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000f2', 'rp-test-f2@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000f3', 'rp-test-f3@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000f4', 'rp-test-f4@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000f5', 'rp-test-f5@primer.rs')) as x(id, email);

  insert into public.companies (name, country, currency) values ('Test firma (TEST-RP)', 'Srbija', 'RSD') returning id into v_co;
  insert into public.companies (name, country, currency) values ('Druga firma (TEST-RP)', 'Srbija', 'RSD') returning id into v_co2;

  insert into public.profiles (id, full_name, email, role, company_access) values
    ('5a7f0000-0000-4000-8000-0000000000f1', 'Test Administrator', 'rp-test-f1@primer.rs', 'administrator', '{}'),
    ('5a7f0000-0000-4000-8000-0000000000f2', 'Test Vlasnik',       'rp-test-f2@primer.rs', 'owner', '{}'),
    ('5a7f0000-0000-4000-8000-0000000000f3', 'Test Menadžer',      'rp-test-f3@primer.rs', 'manager', array[v_co::text]),
    ('5a7f0000-0000-4000-8000-0000000000f4', 'Test Asistent',      'rp-test-f4@primer.rs', 'administrative_assistant', '{}');

  insert into public.banks (company_id, name) values (v_co, 'Test banka (TEST-RP)') returning id into v_b1;
  insert into public.banks (company_id, name) values (v_co2, 'Druga banka (TEST-RP)') returning id into v_b2;

  insert into public.company_bank_accounts (company_id, bank_id, bank_name, account_number, currency)
  values (v_co, v_b1, 'Test banka (TEST-RP)', '105-0000000000001-11', 'RSD') returning id into v_a1;
  insert into public.company_bank_accounts (company_id, bank_name, account_number, currency)
  values (v_co2, 'Druga banka (TEST-RP)', '105-0000000000002-22', 'EUR') returning id into v_a2;

  -- The counts below are of this test's accounts alone.
  assert (select count(*) from public.company_bank_accounts) = 2, 'the database already holds company accounts';

  perform set_config('rp.co', v_co::text, true);
  perform set_config('rp.co2', v_co2::text, true);
  perform set_config('rp.b1', v_b1::text, true);
  perform set_config('rp.b2', v_b2::text, true);
  perform set_config('rp.a1', v_a1::text, true);
  perform set_config('rp.a2', v_a2::text, true);
end $$;

-- One statement as one of the actors, under RLS, answered "sqlstate|message|result".
-- p_role 'authenticated' (p_user null = no signed-in user) or 'service_role'.
create function pg_temp.rp_as(p_user text, p_sql text, p_role text default 'authenticated') returns text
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

-- ══ 1. Reading by company (Reports' query shape included) ══════════════════

do $$
declare
  F1 constant text := '5a7f0000-0000-4000-8000-0000000000f1';
  F3 constant text := '5a7f0000-0000-4000-8000-0000000000f3';
  F4 constant text := '5a7f0000-0000-4000-8000-0000000000f4';
  F5 constant text := '5a7f0000-0000-4000-8000-0000000000f5';
  CO  uuid := current_setting('rp.co')::uuid;
begin
  assert split_part(pg_temp.rp_as(F1, 'select count(*)::text from public.company_bank_accounts'), '|', 3) = '2',
    'the administrator does not see both accounts';
  assert split_part(pg_temp.rp_as(F3, 'select count(*)::text from public.company_bank_accounts'), '|', 3) = '1',
    'the manager does not see exactly the account of his company';
  assert split_part(pg_temp.rp_as(F3, format('select count(*)::text from public.company_bank_accounts where company_id = %L and currency = ''RSD''', CO)), '|', 3) = '1',
    'the Reports query no longer finds the RSD account';
  assert split_part(pg_temp.rp_as(F4, 'select count(*)::text from public.company_bank_accounts'), '|', 3) = '0',
    'the assistant without companies sees accounts';
  assert split_part(pg_temp.rp_as(F5, 'select count(*)::text from public.company_bank_accounts'), '|', 3) = '0',
    'an account without a profile sees accounts';
  raise notice '1 ok';
end $$;

-- ══ 2. No hand on the opening columns; the bank link stays writable ════════

do $$
declare
  F1 constant text := '5a7f0000-0000-4000-8000-0000000000f1';
  F2 constant text := '5a7f0000-0000-4000-8000-0000000000f2';
  CO uuid := current_setting('rp.co')::uuid;
  B1 uuid := current_setting('rp.b1')::uuid;
  A1 uuid := current_setting('rp.a1')::uuid;
  a  text;
begin
  a := pg_temp.rp_as(F2, format('update public.company_bank_accounts set opening_balance = 5, opening_balance_set = true where id = %L returning 1', A1));
  assert a = '42501|Početno stanje računa se menja samo u Podešavanjima → Profili firmi → Tekući računi. Ništa nije promenjeno.|',
    'the owner wrote the opening balance by hand: ' || a;
  a := pg_temp.rp_as(F2, format('update public.company_bank_accounts set bank_id = %L where id = %L returning bank_id::text', B1, A1));
  assert split_part(a, '|', 1) = '00000', 'the owner cannot link the account to its bank: ' || a;
  a := pg_temp.rp_as(F1, format('insert into public.company_bank_accounts (company_id, bank_name, account_number, opening_balance_set) values (%L, ''X'', ''105-0000000000003-33'', true) returning 1', CO));
  assert split_part(a, '|', 1) = '42501', 'an account was inserted with its opening balance set: ' || a;
  raise notice '2 ok';
end $$;

-- ══ 3. The setter ═════════════════════════════════════════════════════════

do $$
declare
  F1 constant text := '5a7f0000-0000-4000-8000-0000000000f1';
  F2 constant text := '5a7f0000-0000-4000-8000-0000000000f2';
  A1 uuid := current_setting('rp.a1')::uuid;
  a  text;
begin
  a := pg_temp.rp_as(F2, format('select public.set_account_opening_balance(%L, 100)::text', A1));
  assert a = '42501|Samo administrator može da unese početno stanje računa. Ništa nije promenjeno.|',
    'the owner set an opening balance: ' || a;
  a := pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 125000.505)::text', A1));
  assert split_part(a, '|', 1) = '00000', 'the administrator cannot set an opening balance: ' || a;
  assert (select opening_balance_set::text || '/' || opening_balance from public.company_bank_accounts where id = A1) = 'true/125000.51',
    'the opening balance is not set to the amount rounded to two decimals';
  assert (select count(*) from public.company_account_opening_changes where company_account_id = A1) = 1,
    'the change is not written once';
  assert (select old_set::text || '/' || old_amount || '/' || new_set || '/' || new_amount || '/' || changed_by_email
            from public.company_account_opening_changes where company_account_id = A1) = 'false/0.00/true/125000.51/rp-test-f1@primer.rs',
    'the change does not say old, new and who';
  perform pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 125000.51)::text', A1));   -- same value
  assert (select count(*) from public.company_account_opening_changes where company_account_id = A1) = 1,
    'the same value was written as a change';
  perform pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 125000.505)::text', A1));  -- same once rounded
  assert (select count(*) from public.company_account_opening_changes where company_account_id = A1) = 1,
    'an amount equal to the stored one once rounded was written as a change';
  perform pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 0)::text', A1));           -- zero is a real balance
  assert (select opening_balance_set::text || '/' || opening_balance from public.company_bank_accounts where id = A1) = 'true/0.00',
    'zero is not kept as an entered balance';
  perform pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, null)::text', A1));        -- cleared
  assert (select opening_balance_set::text || '/' || opening_balance from public.company_bank_accounts where id = A1) = 'false/0.00',
    'null does not clear the opening balance';
  assert (select count(*) from public.company_account_opening_changes where company_account_id = A1) = 3,
    'zero and clearing are not written as two changes';
  a := pg_temp.rp_as(F1, 'select public.set_account_opening_balance(''00000000-0000-4000-8000-000000000999'', 1)::text');
  assert a = 'P0002|Račun firme nije pronađen. Ništa nije promenjeno.|', 'an unknown account: ' || a;
  raise notice '3 ok';
end $$;

-- ══ 3b. The setter's lookup is scoped by company ═════════════════════════
-- Every administrator has every company, so no caller who passes the first
-- check can reach an account outside his scope; the source is read instead.

do $$
declare v_src text;
begin
  select prosrc into v_src from pg_proc where oid = 'public.set_account_opening_balance(uuid, numeric)'::regprocedure;
  assert v_src like '%public.has_company_access(%', 'the setter does not ask has_company_access';
  raise notice '3b ok';
end $$;

-- ══ 4. A closed month does not lock the opening balance ════════════════════

do $$
declare
  F1 constant text := '5a7f0000-0000-4000-8000-0000000000f1';
  CO uuid := current_setting('rp.co')::uuid;
  A1 uuid := current_setting('rp.a1')::uuid;
  a  text;
begin
  insert into public.closed_periods (company_id, period) values (CO, '2026-10-01');
  a := pg_temp.rp_as(F1, format('select public.set_account_opening_balance(%L, 10)::text', A1));
  assert split_part(a, '|', 1) = '00000', 'a closed month locked the opening balance: ' || a;
  raise notice '4 ok';
end $$;

-- ══ 5. The audit is the administrator's to read ═══════════════════════════

do $$
declare
  F1 constant text := '5a7f0000-0000-4000-8000-0000000000f1';
  F2 constant text := '5a7f0000-0000-4000-8000-0000000000f2';
  A1 uuid := current_setting('rp.a1')::uuid;
  a  text;
begin
  assert split_part(pg_temp.rp_as(F2, 'select count(*)::text from public.company_account_opening_changes'), '|', 3) = '0',
    'the owner reads the opening-balance changes';
  assert split_part(pg_temp.rp_as(F1, 'select count(*)::text from public.company_account_opening_changes'), '|', 3) = '4',
    'the administrator does not read all four changes';
  a := pg_temp.rp_as(F1, format('insert into public.company_account_opening_changes (company_account_id, old_set, old_amount, new_set, new_amount) values (%L, false, 0, true, 1) returning 1', A1));
  assert split_part(a, '|', 1) = '42501', 'a change was written by hand: ' || a;
  raise notice '5 ok';
end $$;

-- ══ 6. Unset is zero; deleting the bank unlinks the account ════════════════

do $$
declare
  B1 uuid := current_setting('rp.b1')::uuid;
  A1 uuid := current_setting('rp.a1')::uuid;
  v_state text;
begin
  -- As the owner of the database: the trigger lets it through, the check does not.
  begin
    update public.company_bank_accounts set opening_balance_set = false, opening_balance = 5 where id = A1;
    v_state := '00000';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
  end;
  assert v_state = '23514', 'an unset opening balance carried an amount: ' || v_state;

  delete from public.banks where id = B1;
  assert (select bank_id from public.company_bank_accounts where id = A1) is null,
    'deleting the bank did not unlink the account';
  assert exists (select 1 from public.company_bank_accounts where id = A1),
    'deleting the bank deleted the account';
  raise notice '6 ok';
end $$;

do $$ begin raise notice 'ALL TESTS PASSED'; end $$;
