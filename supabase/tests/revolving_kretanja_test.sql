-- Tests for 20261204090000_revolving_linija_se_krece.sql (the ledger, the
-- mirror, the opening-draw seed, the annuity refusal, the policies) and
-- 20261204100000_brisanje_brise_kretanje.sql (a deleted statement or
-- transaction takes its movements, and the mirror puts the principal back).
--
-- Run in ONE transaction that is rolled back. The part above the marker line
-- writes the lines that "already exist" before the seed; the migrations
-- (begin/commit stripped) go AT the marker, so the seed meets them:
--   begin;
--   <this file up to the marker>
--   \i 20261204090000 / 20261204100000 / 20261204110000 (begin/commit stripped)
--   <this file after the marker>
--   rollback;
-- The migrations are safe to run twice, so this also works on a database that
-- already has them: the seed then writes the opening draws of these fixtures
-- only. Fixtures only (company "Test revolving (TEST-RK)", credits
-- "... (TEST-RK)", users 7e57...a1-a3), always rolled back. Run as the
-- database owner. Ends with ALL TESTS PASSED.
--
-- Lines that exist before the seed (all invented):
--   L1  revolving, 1000.00, disbursement_date 2026-01-15, one interest
--       instalment written by the old schedule;
--   L2  revolving, 2500.50, no disbursement_date, created 2026-04-01, first
--       payment 2026-03-01 -> the earliest date it knows is 2026-03-01;
--   L3  revolving, 0.00 -> nothing to seed;
--   A1  annuity, 5000.00 -> never seeded, never mirrored.

\set ON_ERROR_STOP on

do $$
declare
  v_co uuid; v_bank uuid; v_l1 uuid; v_l2 uuid; v_l3 uuid; v_a1 uuid;
begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values
      ('7e570000-0000-4000-8000-0000000000a1', 'rk-test-a1@example.invalid'),
      ('7e570000-0000-4000-8000-0000000000a2', 'rk-test-a2@example.invalid'),
      ('7e570000-0000-4000-8000-0000000000a3', 'rk-test-a3@example.invalid')) as x(id, email);
  insert into public.profiles (id, full_name, email, role) values
    ('7e570000-0000-4000-8000-0000000000a1', 'Test Administrator', 'rk-test-a1@example.invalid', 'administrator'),
    ('7e570000-0000-4000-8000-0000000000a2', 'Test Asistent',      'rk-test-a2@example.invalid', 'administrative_assistant'),
    ('7e570000-0000-4000-8000-0000000000a3', 'Test Menadžer',      'rk-test-a3@example.invalid', 'manager');

  insert into public.companies (name, country, currency)
  values ('Test revolving (TEST-RK)', 'Srbija', 'RSD') returning id into v_co;
  insert into public.banks (company_id, name, currencies)
  values (v_co, 'Test banka (TEST-RK)', array['RSD']) returning id into v_bank;

  insert into public.credits (company_id, name, bank, kind, currency, principal_amount, interest_rate,
                              disbursement_date, maturity_date, created_at)
  values (v_co, 'Test revolving L1 (TEST-RK)', 'Test banka', 'revolving', 'RSD', 1000.00, 6,
          '2026-01-15', '2027-01-15', '2026-01-20')
  returning id into v_l1;
  insert into public.credits (company_id, name, bank, kind, currency, principal_amount, interest_rate,
                              first_payment_date, maturity_date, created_at)
  values (v_co, 'Test revolving L2 (TEST-RK)', 'Test banka', 'revolving', 'RSD', 2500.50, 6,
          '2026-03-01', '2027-03-01', '2026-04-01')
  returning id into v_l2;
  insert into public.credits (company_id, name, bank, kind, currency, principal_amount, created_at)
  values (v_co, 'Test revolving L3 (TEST-RK)', 'Test banka', 'revolving', 'RSD', 0, '2026-05-01')
  returning id into v_l3;
  insert into public.credits (company_id, name, bank, kind, currency, principal_amount, disbursement_date)
  values (v_co, 'Test anuitet A1 (TEST-RK)', 'Test banka', 'annuity', 'RSD', 5000.00, '2026-01-10')
  returning id into v_a1;

  -- The old schedule's interest month on L1: the seed must leave it alone.
  insert into public.credit_installments (credit_id, installment_no, due_date, principal_amount, interest_amount, total_amount)
  values (v_l1, 1, '2026-02-15', 0, 5.00, 5.00);

  perform set_config('rk.co', v_co::text, true);
  perform set_config('rk.bank', v_bank::text, true);
  perform set_config('rk.l1', v_l1::text, true);
  perform set_config('rk.l2', v_l2::text, true);
  perform set_config('rk.l3', v_l3::text, true);
  perform set_config('rk.a1', v_a1::text, true);
  perform set_config('rk.inst_before',
    (select string_agg(concat_ws('|', installment_no, due_date, principal_amount, interest_amount, total_amount, status), ';'
                       order by installment_no)
       from public.credit_installments where credit_id = v_l1), true);
end $$;

-- @@ MIGRACIJE @@

-- What a line owes, as the column says it.
create function pg_temp.rk_owed(p_id text) returns numeric
language sql as $$ select principal_amount from public.credits where id = current_setting(p_id)::uuid $$;

-- What a line owes, as its movements say it.
create function pg_temp.rk_net(p_id text) returns numeric
language sql as $$
  select coalesce(sum(case when kind = 'repay' then -amount else amount end), 0)
    from public.credit_movements where credit_id = current_setting(p_id)::uuid
$$;

-- A statement run as one of the actors, answered as "sqlstate|message|result".
create function pg_temp.rk_as(p_user text, p_sql text) returns text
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

-- ══ 1. The seed is a no-op ═════════════════════════════════════════════════

do $$
begin
  -- L1: one opening draw on its disbursement date, for what it owed.
  assert (select count(*) from public.credit_movements where credit_id = current_setting('rk.l1')::uuid) = 1, 'L1 has one movement';
  assert (select kind || '|' || moved_on || '|' || amount from public.credit_movements
           where credit_id = current_setting('rk.l1')::uuid) = 'draw|2026-01-15|1000.00', 'L1 opening draw';
  assert (select note from public.credit_movements where credit_id = current_setting('rk.l1')::uuid)
         like 'Početno stanje linije%', 'L1 note is Serbian';
  assert (select transaction_id from public.credit_movements where credit_id = current_setting('rk.l1')::uuid) is null, 'L1 draw names no bank line';
  assert pg_temp.rk_owed('rk.l1') = 1000.00, 'L1 principal unchanged';
  assert pg_temp.rk_net('rk.l1') = 1000.00, 'L1 net = principal';

  -- L2: no disbursement date, so the earliest date the row knows.
  assert (select kind || '|' || moved_on || '|' || amount from public.credit_movements
           where credit_id = current_setting('rk.l2')::uuid) = 'draw|2026-03-01|2500.50', 'L2 opening draw on the earliest date';
  assert pg_temp.rk_owed('rk.l2') = 2500.50, 'L2 principal unchanged';
  assert pg_temp.rk_net('rk.l2') = 2500.50, 'L2 net = principal';

  -- L3 owed nothing: nothing seeded, still zero.
  assert (select count(*) from public.credit_movements where credit_id = current_setting('rk.l3')::uuid) = 0, 'L3 not seeded';
  assert pg_temp.rk_owed('rk.l3') = 0, 'L3 still zero';

  -- The annuity is not a line.
  assert (select count(*) from public.credit_movements where credit_id = current_setting('rk.a1')::uuid) = 0, 'A1 not seeded';
  assert pg_temp.rk_owed('rk.a1') = 5000.00, 'A1 untouched';

  -- The interest schedule is not touched until the first movement.
  assert (select string_agg(concat_ws('|', installment_no, due_date, principal_amount, interest_amount, total_amount, status), ';'
                            order by installment_no)
            from public.credit_installments where credit_id = current_setting('rk.l1')::uuid)
         = current_setting('rk.inst_before'), 'L1 schedule unchanged';

  -- Every revolving line in the database, not only these: net = column.
  assert not exists (
    select 1 from public.credits c
     where c.kind = 'revolving'
       and c.principal_amount is distinct from
           (select coalesce(sum(case when m.kind = 'repay' then -m.amount else m.amount end), 0)
              from public.credit_movements m where m.credit_id = c.id)), 'every revolving line: net = principal';

  -- The day count arrived with the ledger.
  assert (select day_count from public.credits where id = current_setting('rk.l1')::uuid) = 365, 'day_count defaults to 365';
  raise notice '1 ok';
end $$;

-- ══ 2. The mirror: insert, update, delete ══════════════════════════════════
--
-- As the database owner: no signed-in role may UPDATE a movement (section 7),
-- but the owner and service_role can, and the mirror must follow them too.

do $$
declare v_m uuid;
begin
  insert into public.credit_movements (credit_id, moved_on, kind, amount)
  values (current_setting('rk.l1')::uuid, '2026-02-01', 'repay', 250.50) returning id into v_m;
  assert pg_temp.rk_owed('rk.l1') = 749.50, 'insert: repay moves it down';

  update public.credit_movements set amount = 300 where id = v_m;
  assert pg_temp.rk_owed('rk.l1') = 700.00, 'update: amount';

  update public.credit_movements set kind = 'draw' where id = v_m;
  assert pg_temp.rk_owed('rk.l1') = 1300.00, 'update: kind';

  -- Moved to another line: both are right.
  update public.credit_movements set credit_id = current_setting('rk.l3')::uuid where id = v_m;
  assert pg_temp.rk_owed('rk.l1') = 1000.00, 'update: the line it left';
  assert pg_temp.rk_owed('rk.l3') = 300.00, 'update: the line it joined';

  delete from public.credit_movements where id = v_m;
  assert pg_temp.rk_owed('rk.l3') = 0, 'delete: back to zero';
  assert pg_temp.rk_owed('rk.l1') = 1000.00, 'delete: L1 untouched';

  -- An amount is positive; the kind carries the sign.
  begin
    insert into public.credit_movements (credit_id, moved_on, kind, amount)
    values (current_setting('rk.l1')::uuid, '2026-02-01', 'repay', -5);
    assert false, 'a negative amount must be refused';
  exception when check_violation then null;
  end;
  begin
    insert into public.credit_movements (credit_id, moved_on, kind, amount)
    values (current_setting('rk.l1')::uuid, '2026-02-01', 'interest', 5);
    assert false, 'a third kind must be refused';
  exception when check_violation then null;
  end;
  assert pg_temp.rk_owed('rk.l1') = 1000.00, 'refused rows moved nothing';

  -- A line is deleted with its movements.
  insert into public.credit_movements (credit_id, moved_on, kind, amount)
  values (current_setting('rk.l3')::uuid, '2026-05-02', 'draw', 10);
  delete from public.credits where id = current_setting('rk.l3')::uuid;
  assert not exists (select 1 from public.credit_movements where credit_id = current_setting('rk.l3')::uuid), 'cascade to movements';

  -- And the trail exists.
  assert (select count(*) from public.audit_log where table_name = 'credit_movements' and record_id = v_m) = 5,
         'audit: insert, 3 updates, delete = ' || (select count(*) from public.audit_log where table_name = 'credit_movements' and record_id = v_m);
  raise notice '2 ok';
end $$;

-- ══ 3. A movement on an annuity is refused ══════════════════════════════════

do $$
declare v_msg text; v_m uuid;
begin
  begin
    insert into public.credit_movements (credit_id, moved_on, kind, amount)
    values (current_setting('rk.a1')::uuid, '2026-02-01', 'repay', 100);
    assert false, 'a movement on an annuity must be refused';
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    assert v_msg = 'Kretanje se upisuje samo na revolving liniju, a „Test anuitet A1 (TEST-RK)“ je anuitetni kredit. Glavnica anuitetnog kredita je iznos koji je banka pozajmila i koji rate već otplaćuju, pa ovo kretanje (povraćaj glavnice od 100,00 RSD) ne bi promenilo nijedan iznos na ekranu. Upišite ga na revolving liniju kojoj pripada ili ispravite ratu koju je stvarno platilo.',
           'annuity sentence: ' || v_msg;
  end;

  -- Re-pointing an existing movement at the annuity is the same mistake.
  select id into v_m from public.credit_movements where credit_id = current_setting('rk.l2')::uuid;
  begin
    update public.credit_movements set credit_id = current_setting('rk.a1')::uuid where id = v_m;
    assert false, 're-pointing at an annuity must be refused';
  exception when check_violation then null;
  end;

  assert pg_temp.rk_owed('rk.a1') = 5000.00, 'annuity principal unchanged';
  assert pg_temp.rk_owed('rk.l2') = 2500.50, 'L2 unchanged';
  assert (select count(*) from public.credit_movements where credit_id = current_setting('rk.a1')::uuid) = 0, 'nothing written on the annuity';
  raise notice '3 ok';
end $$;

-- ══ 4. Deleting a statement takes its movements ════════════════════════════

do $$
declare
  v_s uuid := '7e570000-0000-4000-8000-0000000005b1';
  v_t1 uuid; v_t2 uuid; a text;
begin
  insert into public.transactions (company_id, bank_id, transaction_date, type, tx_subtype, currency, amount, amount_rsd, pl_impact, status, import_batch_id, import_hash, note)
  values (current_setting('rk.co')::uuid, current_setting('rk.bank')::uuid, '2026-06-10', 'credit_payment', 'expense', 'RSD', 400, 400, false, 'posted', v_s, 'TEST-RK-h1', 'RK REPAY LINE')
  returning id into v_t1;
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, amount_rsd, pl_impact, status, import_batch_id, import_hash, note)
  values (current_setting('rk.co')::uuid, current_setting('rk.bank')::uuid, '2026-06-11', 'direct', 'RSD', 100, 100, false, 'posted', v_s, 'TEST-RK-h2', 'RK DRAW LINE')
  returning id into v_t2;
  insert into public.import_logs (company_id, bank_id, import_type, file_name, row_count, filing_ref)
  values (current_setting('rk.co')::uuid, current_setting('rk.bank')::uuid, 'manual_statement', 'test-izvod-rk.txt', 2, v_s::text);

  insert into public.credit_movements (credit_id, moved_on, kind, amount, transaction_id)
  values (current_setting('rk.l1')::uuid, '2026-06-10', 'repay', 400, v_t1);
  insert into public.credit_movements (credit_id, moved_on, kind, amount, transaction_id)
  values (current_setting('rk.l2')::uuid, '2026-06-11', 'draw', 100, v_t2);
  assert pg_temp.rk_owed('rk.l1') = 600.00, 'L1 after the statement repay';
  assert pg_temp.rk_owed('rk.l2') = 2600.50, 'L2 after the statement draw';

  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a1',
         format('select public.delete_statement_cascade(%L, null)::text', v_s));
  assert a like '00000||%', 'statement delete: ' || a;
  assert (split_part(a, '|', 3))::jsonb ->> 'movements_deleted' = '2', 'movements_deleted: ' || a;
  assert (split_part(a, '|', 3))::jsonb ->> 'transactions_deleted' = '2', 'transactions_deleted: ' || a;

  assert not exists (select 1 from public.credit_movements where transaction_id in (v_t1, v_t2)), 'movements gone';
  assert pg_temp.rk_owed('rk.l1') = 1000.00, 'L1 principal back';
  assert pg_temp.rk_owed('rk.l2') = 2500.50, 'L2 principal back';
  assert pg_temp.rk_net('rk.l1') = 1000.00 and pg_temp.rk_net('rk.l2') = 2500.50, 'nets back';
  -- The opening draws (no bank line) are not the statement's.
  assert (select count(*) from public.credit_movements where credit_id in (current_setting('rk.l1')::uuid, current_setting('rk.l2')::uuid)) = 2,
         'opening draws stay';
  raise notice '4 ok';
end $$;

-- ══ 5. Deleting one transaction takes its movement ═════════════════════════

do $$
declare v_t uuid; v_other uuid; a text;
begin
  insert into public.transactions (company_id, bank_id, transaction_date, type, tx_subtype, currency, amount, amount_rsd, pl_impact, status, note)
  values (current_setting('rk.co')::uuid, current_setting('rk.bank')::uuid, '2026-07-01', 'credit_payment', 'expense', 'RSD', 200, 200, false, 'posted', 'RK SINGLE REPAY')
  returning id into v_t;
  insert into public.transactions (company_id, bank_id, transaction_date, type, tx_subtype, currency, amount, amount_rsd, pl_impact, status, note)
  values (current_setting('rk.co')::uuid, current_setting('rk.bank')::uuid, '2026-07-02', 'credit_payment', 'expense', 'RSD', 50, 50, false, 'posted', 'RK OTHER REPAY')
  returning id into v_other;
  insert into public.credit_movements (credit_id, moved_on, kind, amount, transaction_id)
  values (current_setting('rk.l1')::uuid, '2026-07-01', 'repay', 200, v_t);
  insert into public.credit_movements (credit_id, moved_on, kind, amount, transaction_id)
  values (current_setting('rk.l1')::uuid, '2026-07-02', 'repay', 50, v_other);
  assert pg_temp.rk_owed('rk.l1') = 750.00, 'L1 after two repays';

  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a1',
         format('select public.delete_transaction_cascade(%L, null)::text', v_t));
  assert a like '00000||%', 'transaction delete: ' || a;
  assert (split_part(a, '|', 3))::jsonb ->> 'movements_deleted' = '1', 'movements_deleted: ' || a;
  assert pg_temp.rk_owed('rk.l1') = 950.00, 'L1 principal back by 200 only';
  assert exists (select 1 from public.credit_movements where transaction_id = v_other), 'the other movement stays';
  raise notice '5 ok';
end $$;

-- ══ 6. A deleted payment reopens an annuity, never a revolving line ════════

do $$
declare v_t1 uuid; v_t2 uuid; a text;
begin
  insert into public.transactions (company_id, bank_id, transaction_date, type, tx_subtype, currency, amount, amount_rsd, pl_impact, status, note)
  values (current_setting('rk.co')::uuid, current_setting('rk.bank')::uuid, '2026-08-15', 'credit_payment', 'expense', 'RSD', 5, 5, false, 'posted', 'RK INTEREST L1')
  returning id into v_t1;
  update public.credit_installments
     set status = 'paid', transaction_id = v_t1, paid_date = '2026-08-15', paid_amount = 5
   where credit_id = current_setting('rk.l1')::uuid and installment_no = 1;
  update public.credits set status = 'closed' where id = current_setting('rk.l1')::uuid;

  insert into public.transactions (company_id, bank_id, transaction_date, type, tx_subtype, currency, amount, amount_rsd, pl_impact, status, note)
  values (current_setting('rk.co')::uuid, current_setting('rk.bank')::uuid, '2026-08-16', 'credit_payment', 'expense', 'RSD', 500, 500, false, 'posted', 'RK LAST ANNUITY')
  returning id into v_t2;
  insert into public.credit_installments (credit_id, installment_no, due_date, principal_amount, interest_amount, total_amount,
                                          status, transaction_id, paid_date, paid_amount)
  values (current_setting('rk.a1')::uuid, 10, '2026-08-16', 450, 50, 500, 'paid', v_t2, '2026-08-16', 500);
  update public.credits set status = 'closed' where id = current_setting('rk.a1')::uuid;

  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a1',
         format('select public.delete_transaction_cascade(%L, null)::text', v_t1));
  assert a like '00000||%', 'revolving interest delete: ' || a;
  assert (split_part(a, '|', 3))::jsonb ->> 'credits_reopened' = '0', 'revolving not reopened: ' || a;
  assert (select status from public.credits where id = current_setting('rk.l1')::uuid) = 'closed', 'L1 stays closed';
  assert (select status from public.credit_installments where credit_id = current_setting('rk.l1')::uuid and installment_no = 1) = 'outstanding',
         'L1 instalment outstanding';

  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a1',
         format('select public.delete_transaction_cascade(%L, null)::text', v_t2));
  assert (split_part(a, '|', 3))::jsonb ->> 'credits_reopened' = '1', 'annuity reopened: ' || a;
  assert (select status from public.credits where id = current_setting('rk.a1')::uuid) = 'active', 'A1 active';
  raise notice '6 ok';
end $$;

-- ══ 7. Who may write a movement ════════════════════════════════════════════

do $$
declare a text;
begin
  assert (select relrowsecurity from pg_class where oid = 'public.credit_movements'::regclass), 'RLS on';
  assert exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'credit_movements'
                  and policyname = 'members_only' and permissive = 'RESTRICTIVE'), 'members_only';
  assert not has_table_privilege('anon', 'public.credit_movements', 'select')
     and not has_table_privilege('anon', 'public.credit_movements', 'insert')
     and not has_table_privilege('anon', 'public.credit_movements', 'update')
     and not has_table_privilege('anon', 'public.credit_movements', 'delete'), 'anon has nothing';

  -- The assistant records a movement and the mirror still writes the column.
  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a2', format(
         'with i as (insert into public.credit_movements (credit_id, moved_on, kind, amount) values (%L, %L, %L, 50) returning id) select count(*)::text from i',
         current_setting('rk.l2'), '2026-09-01', 'repay'));
  assert a = '00000||1', 'assistant inserts: ' || a;
  assert pg_temp.rk_owed('rk.l2') = 2450.50, 'mirror under the assistant';
  assert (select created_by from public.credit_movements where credit_id = current_setting('rk.l2')::uuid and moved_on = '2026-09-01')
         = '7e570000-0000-4000-8000-0000000000a2', 'created_by is the caller';

  -- The manager reads but may not write.
  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a3', format(
         'select count(*)::text from public.credit_movements where credit_id = %L', current_setting('rk.l2')));
  assert a = '00000||2', 'manager reads: ' || a;
  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a3', format(
         'with i as (insert into public.credit_movements (credit_id, moved_on, kind, amount) values (%L, %L, %L, 50) returning id) select count(*)::text from i',
         current_setting('rk.l2'), '2026-09-02', 'repay'));
  assert a like '42501|%', 'manager insert refused: ' || a;
  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a3', format(
         'with d as (delete from public.credit_movements where credit_id = %L returning id) select count(*)::text from d', current_setting('rk.l2')));
  assert a = '00000||0', 'manager deletes nothing: ' || a;

  -- Nobody signed in to a profile sees nothing.
  a := pg_temp.rk_as(null, 'select count(*)::text from public.credit_movements');
  assert a = '00000||0', 'no profile sees nothing: ' || a;

  -- But may not change one: a movement is append-only for every signed-in
  -- role (no UPDATE privilege at all), because the limit judges an INSERT.
  -- A correction is a delete and a new movement.
  assert not has_table_privilege('authenticated', 'public.credit_movements', 'update'), 'authenticated holds UPDATE';
  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a2', format(
         'with u as (update public.credit_movements set amount = 5000 where credit_id = %L and moved_on = %L returning id) select count(*)::text from u',
         current_setting('rk.l2'), '2026-09-01'));
  assert a = '42501|permission denied for table credit_movements|', 'assistant update refused: ' || a;
  assert (select amount from public.credit_movements where credit_id = current_setting('rk.l2')::uuid and moved_on = '2026-09-01') = 50,
         'the refused update changed nothing';
  assert pg_temp.rk_owed('rk.l2') = 2450.50, 'principal unchanged by the refused update';

  -- And may remove one (credit_rate_resets' roles).
  a := pg_temp.rk_as('7e570000-0000-4000-8000-0000000000a2', format(
         'with d as (delete from public.credit_movements where credit_id = %L and moved_on = %L returning id) select count(*)::text from d',
         current_setting('rk.l2'), '2026-09-01'));
  assert a = '00000||1', 'assistant deletes: ' || a;
  assert pg_temp.rk_owed('rk.l2') = 2500.50, 'mirror after the assistant''s delete';
  raise notice '7 ok';
end $$;

do $$ begin raise notice 'ALL TESTS PASSED'; end $$;
