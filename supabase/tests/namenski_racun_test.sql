-- Tests for 20261203090000_namenski_racun_nikad_glavni.sql (a dedicated account
-- is never the partner's primary account).
--
-- Run in ONE transaction that is rolled back, with the migration (begin/commit
-- stripped) in front when the database lacks it:
--   begin; \i <migration>; \i supabase/tests/namenski_racun_test.sql; rollback;
-- Safe on a live database: fixtures only (partners "Test namenski A/B/C
-- (TEST-NM)"), always rolled back. Run as the database owner. Ends with
-- ALL TESTS PASSED.

\set ON_ERROR_STOP on

do $$
declare
  v_a uuid; v_b uuid; v_c uuid; v_d uuid;
  a1 uuid; a2 uuid; b1 uuid; b2 uuid; c1 uuid; d1 uuid;
  v_e uuid; v_f uuid; e1 uuid; e2 uuid; e3 uuid; f1 uuid; f2 uuid; g1 uuid;
  v_msg text; v_state text;
begin
  insert into public.partners (name) values ('Test namenski A (TEST-NM)') returning id into v_a;
  insert into public.partners (name) values ('Test namenski B (TEST-NM)') returning id into v_b;
  insert into public.partners (name) values ('Test namenski C (TEST-NM)') returning id into v_c;
  insert into public.partners (name) values ('Test namenski D (TEST-NM)') returning id into v_d;
  insert into public.partners (name) values ('Test namenski E (TEST-NM)') returning id into v_e;
  insert into public.partners (name) values ('Test namenski F (TEST-NM)') returning id into v_f;

  -- 1. A new account is not dedicated.
  insert into public.partner_accounts (partner_id, account_number) values (v_d, '105-0000000000009-11') returning id into d1;
  assert (select is_dedicated from public.partner_accounts where id = d1) = false, 'default is not dedicated';
  raise notice '1 ok';

  -- 2. A dedicated insert marked primary is stored not primary; no primary left.
  delete from public.partner_accounts where partner_id = v_d;
  insert into public.partner_accounts (partner_id, account_number, is_primary, is_dedicated)
  values (v_d, '105-0000000000008-11', true, true) returning id into d1;
  assert (select is_primary from public.partner_accounts where id = d1) = false, 'dedicated insert not primary';
  assert (select is_dedicated from public.partner_accounts where id = d1), 'dedicated insert stays dedicated';
  assert not exists (select 1 from public.partner_accounts where partner_id = v_d and is_primary), 'partner has no primary';
  raise notice '2 ok';

  -- 3. Primary turned dedicated: primary moves to the oldest ordinary account.
  insert into public.partner_accounts (partner_id, account_number, is_primary, created_at)
  values (v_a, '105-0000000000001-11', true, now() - interval '2 days') returning id into a1;
  insert into public.partner_accounts (partner_id, account_number, is_primary, created_at)
  values (v_a, '105-0000000000002-11', false, now() - interval '1 day') returning id into a2;
  update public.partner_accounts set is_dedicated = true where id = a1;
  assert (select is_primary from public.partner_accounts where id = a1) = false, 'a1 no longer primary';
  assert (select is_primary from public.partner_accounts where id = a2), 'a2 is primary now';
  assert (select count(*) from public.partner_accounts where partner_id = v_a and is_primary) = 1, 'exactly one primary';
  raise notice '3 ok';

  -- 4. An explicit attempt to make a dedicated account primary is refused.
  insert into public.partner_accounts (partner_id, account_number, is_primary)
  values (v_b, '105-0000000000003-11', true) returning id into b1;
  insert into public.partner_accounts (partner_id, account_number, is_dedicated)
  values (v_b, '105-0000000000004-11', true) returning id into b2;
  begin
    update public.partner_accounts set is_primary = true where id = b2;
    raise exception 'update was not refused';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    assert v_msg = 'Namenski račun ne može biti glavni.', format('wrong message: %s', v_msg);
  end;
  assert (select is_primary from public.partner_accounts where id = b1), 'b1 stays primary';
  assert (select is_primary from public.partner_accounts where id = b2) = false, 'b2 not primary';
  raise notice '4 ok';

  -- 5. Without the trigger the check constraint still stops both flags.
  alter table public.partner_accounts disable trigger partner_accounts_namenski;
  begin
    update public.partner_accounts set is_primary = true, is_dedicated = true where id = b1;
    raise exception 'update was not refused';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = constraint_name;
    assert v_state = '23514' and v_msg = 'partner_accounts_namenski_nije_glavni', format('wrong error: %s %s', v_state, v_msg);
  end;
  alter table public.partner_accounts enable trigger partner_accounts_namenski;
  raise notice '5 ok';

  -- 6. Only account is primary and becomes dedicated: no primary, no error.
  insert into public.partner_accounts (partner_id, account_number, is_primary)
  values (v_c, '105-0000000000005-11', true) returning id into c1;
  update public.partner_accounts set is_dedicated = true where id = c1;
  assert (select is_primary from public.partner_accounts where id = c1) = false, 'c1 not primary';
  assert not exists (select 1 from public.partner_accounts where partner_id = v_c and is_primary), 'partner C has no primary';
  raise notice '6 ok';

  -- 7. One statement marks the primary and the next account together.
  insert into public.partner_accounts (partner_id, account_number, is_primary, created_at)
  values (v_e, '105-0000000000011-11', true, now() - interval '3 days') returning id into e1;
  insert into public.partner_accounts (partner_id, account_number, is_primary, created_at)
  values (v_e, '105-0000000000012-11', false, now() - interval '2 days') returning id into e2;
  insert into public.partner_accounts (partner_id, account_number, is_primary, created_at)
  values (v_e, '105-0000000000013-11', false, now() - interval '1 day') returning id into e3;
  update public.partner_accounts set is_dedicated = true where id in (e1, e2);
  assert (select is_primary from public.partner_accounts where id = e3), 'e3 is primary';
  assert (select count(*) from public.partner_accounts where partner_id = v_e and is_primary) = 1, 'E has exactly one primary';
  assert (select count(*) from public.partner_accounts where partner_id = v_e and is_dedicated) = 2, 'e1 and e2 are dedicated';
  insert into public.partner_accounts (partner_id, account_number, is_primary, created_at)
  values (v_f, '105-0000000000014-11', true, now() - interval '2 days') returning id into f1;
  insert into public.partner_accounts (partner_id, account_number, is_primary, created_at)
  values (v_f, '105-0000000000015-11', false, now() - interval '1 day') returning id into f2;
  update public.partner_accounts set is_dedicated = true where id in (f1, f2);
  assert not exists (select 1 from public.partner_accounts where partner_id = v_f and is_primary), 'F has no primary';
  raise notice '7 ok';

  -- 8. The only account is dedicated; removing the mark makes it primary.
  delete from public.partner_accounts where partner_id = v_c;
  insert into public.partner_accounts (partner_id, account_number, is_dedicated)
  values (v_c, '105-0000000000016-11', true) returning id into g1;
  assert not exists (select 1 from public.partner_accounts where partner_id = v_c and is_primary), 'C has no primary yet';
  update public.partner_accounts set is_dedicated = false where id = g1;
  assert (select is_primary from public.partner_accounts where id = g1), 'g1 became primary';
  raise notice '8 ok';

  raise notice 'ALL TESTS PASSED';
end $$;
