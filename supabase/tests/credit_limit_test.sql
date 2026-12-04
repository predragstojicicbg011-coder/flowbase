-- Tests for 20261204110000_revolving_linija_ima_limit.sql (a draw over a
-- revolving line's limit is refused; repays and lowering the limit never are).
-- Ported from Mintflow's supabase/tests/credit_limit_test.sql, case for case,
-- with the refusal in Serbian.
--
-- Run in ONE transaction that is rolled back, with the three migrations
-- (begin/commit stripped) in front when the database lacks them:
--   begin;
--   \i 20261204090000 / 20261204100000 / 20261204110000 (begin/commit stripped)
--   \i supabase/tests/credit_limit_test.sql
--   rollback;
-- Fixtures only (credits "Linija primer ... (TEST-LIM)", user 7e57...b1),
-- always rolled back. Run as the database owner. Ends with ALL TESTS PASSED.

\set ON_ERROR_STOP on

do $$
declare
  v_a uuid; v_b uuid; v_c uuid; v_d uuid; v_e uuid; v_f uuid;
  v_msg text;
begin
  insert into public.credits (name, bank, kind, currency, principal_amount, credit_limit)
  values ('Linija primer A (TEST-LIM)', 'Test banka', 'revolving', 'EUR', 0, 1000) returning id into v_a;

  -- 1. 600 then 400: both ok, balance 1000.
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_a, '2026-01-05', 'draw', 600);
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_a, '2026-01-05', 'draw', 400);
  assert (select principal_amount from public.credits where id = v_a) = 1000, 'balance 1000';
  raise notice '1 ok';

  -- 2. A further 0.01 is refused, with the whole sentence and nothing available.
  begin
    insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_a, '2026-01-05', 'draw', 0.01);
    assert false, 'draw over the limit must be refused';
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    assert v_msg = 'Povlačenje od 0,01 EUR dovelo bi liniju Linija primer A (TEST-LIM) na 1.000,01 EUR na dan 05.01.2026, preko limita od 1.000,00 EUR (raspoloživo: 0,00 EUR).',
           'sentence: ' || v_msg;
  end;
  assert (select count(*) from public.credit_movements where credit_id = v_a) = 2, 'refused draw not written';
  raise notice '2 ok';

  -- 3. A repay of 300 is ok, then a draw of 300 is ok.
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_a, '2026-01-06', 'repay', 300);
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_a, '2026-01-07', 'draw', 300);
  assert (select principal_amount from public.credits where id = v_a) = 1000, 'balance 1000 again';
  raise notice '3 ok';

  -- 4. A backdated draw fits on its own date but breaks a later one.
  insert into public.credits (name, bank, kind, currency, principal_amount, credit_limit)
  values ('Linija primer B (TEST-LIM)', 'Test banka', 'revolving', 'EUR', 0, 1000) returning id into v_b;
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_b, '2026-01-10', 'draw', 500);
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_b, '2026-03-01', 'draw', 400);
  begin
    insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_b, '2026-02-01', 'draw', 200);
    assert false, 'backdated draw must be refused';
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    assert v_msg like '%na dan 01.03.2026,%', 'names the later date: ' || v_msg;
    assert v_msg like '%na 1.100,00 EUR na dan%', 'names the balance: ' || v_msg;
    assert v_msg like '%(raspoloživo: 100,00 EUR).', 'names what was available: ' || v_msg;
    assert v_msg = 'Povlačenje od 200,00 EUR dovelo bi liniju Linija primer B (TEST-LIM) na 1.100,00 EUR na dan 01.03.2026, preko limita od 1.000,00 EUR (raspoloživo: 100,00 EUR).',
           'sentence: ' || v_msg;
  end;
  raise notice '4 ok';

  -- 5. No limit: a draw of 1,000,000 is accepted.
  insert into public.credits (name, bank, kind, currency, principal_amount)
  values ('Linija primer C (TEST-LIM)', 'Test banka', 'revolving', 'EUR', 0) returning id into v_c;
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_c, '2026-01-05', 'draw', 1000000);
  assert (select principal_amount from public.credits where id = v_c) = 1000000, 'unlimited draw';
  raise notice '5 ok';

  -- 6. Lowering the limit below the balance is allowed.
  update public.credits set credit_limit = 500 where id = v_a;
  assert (select credit_limit from public.credits where id = v_a) = 500, 'limit lowered';
  raise notice '6 ok';

  -- 7. A limit of zero violates the check.
  insert into public.credits (name, bank, kind, currency, principal_amount)
  values ('Linija primer D (TEST-LIM)', 'Test banka', 'revolving', 'EUR', 0) returning id into v_d;
  begin
    update public.credits set credit_limit = 0 where id = v_d;
    assert false, 'zero limit must be refused';
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    assert v_msg like '%credits_credit_limit_positive%', 'names the constraint: ' || v_msg;
  end;
  raise notice '7 ok';

  -- 8. A repay is never refused, even on a line already over its limit; a
  --    draw on it still is, and "available" is then negative.
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_a, '2026-01-08', 'repay', 100);
  assert (select principal_amount from public.credits where id = v_a) = 900, 'repay on an over-limit line';
  begin
    insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_a, '2026-01-09', 'draw', 1);
    assert false, 'draw on an over-limit line must be refused';
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    assert v_msg like '%preko limita od 500,00 EUR (raspoloživo: -400,00 EUR).', 'over-limit line: ' || v_msg;
  end;
  raise notice '8 ok';

  -- 9. A writer who may INSERT a movement (the administrative assistant,
  --    through authenticated and the policies) is held to the limit: an
  --    over-limit draw is refused with the sentence, an in-limit draw succeeds.
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  values ('7e570000-0000-4000-8000-0000000000b1', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'lim-test-b1@example.invalid', now(), now());
  insert into public.profiles (id, full_name, email, role)
  values ('7e570000-0000-4000-8000-0000000000b1', 'Test Asistent', 'lim-test-b1@example.invalid', 'administrative_assistant');
  insert into public.credits (name, bank, kind, currency, principal_amount, credit_limit)
  values ('Linija primer E (TEST-LIM)', 'Test banka', 'revolving', 'EUR', 0, 1000) returning id into v_e;
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', '7e570000-0000-4000-8000-0000000000b1', 'role', 'authenticated')::text, true);
  set local role authenticated;
  -- In FlowBase every role that may record a movement may also update
  -- credits, so the behaviour below would pass under invoker too; that the
  -- function is definer is asked of the catalogue as well.
  assert (select prosecdef from pg_proc where oid = 'public.credit_movements_within_limit()'::regprocedure),
         'the limit trigger function is security definer';
  if has_table_privilege('authenticated', 'public.credits', 'update') then
    raise notice '9: authenticated CAN update credits here, so this case proves less';
  end if;
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_e, '2026-01-05', 'draw', 900);
  begin
    insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_e, '2026-01-05', 'draw', 200);
    assert false, 'over-limit draw by a restricted writer must be refused';
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    assert v_msg like '%preko limita od 1.000,00 EUR (raspoloživo: 100,00 EUR).', 'sentence for restricted writer: ' || v_msg;
  end;
  insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_e, '2026-01-05', 'draw', 100);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  assert (select principal_amount from public.credits where id = v_e) = 1000, 'restricted writer balance';
  raise notice '9 ok';

  -- 10. A draw on an annuity credit is refused by the revolving-only trigger,
  --     not by the limit: the amount is over the limit, yet the message is the
  --     revolving-only one.
  insert into public.credits (name, bank, kind, currency, principal_amount, credit_limit)
  values ('Anuitet primer F (TEST-LIM)', 'Test banka', 'annuity', 'EUR', 0, 100) returning id into v_f;
  begin
    insert into public.credit_movements (credit_id, moved_on, kind, amount) values (v_f, '2026-01-05', 'draw', 500);
    assert false, 'draw on an annuity must be refused';
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    assert v_msg like '%„Anuitet primer F (TEST-LIM)“ je anuitetni kredit.%', 'revolving-only message: ' || v_msg;
    assert v_msg not like '%preko limita%', 'not the limit message: ' || v_msg;
  end;
  raise notice '10 ok';

  raise notice 'ALL TESTS PASSED';
end $$;
