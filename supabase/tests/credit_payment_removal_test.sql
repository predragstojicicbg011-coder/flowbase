-- Tests for 20261209090000_otplata_kredita_zna_svoje_redove.sql and
-- 20261209100000_svako_brisanje_skida_samo_svoju_otplatu.sql
--
-- FlowBase's port of Mintflow's credit_payment_removal_test.sql. The legs'
-- notes are FlowBase's creditNote shape (`Glavnica|Kamata — {kredit} #n
-- (iznos)`, the bank's wording after ` | stavka izvoda: `), with one row in
-- the shape written before 2026-10-08 (`Interest — ... | bank line: ...`).
-- The refusals are FlowBase's Serbian sentences; the codes are Mintflow's.
-- The last cases are FlowBase's own: the role bar on the single delete, and
-- a statement delete that also removes its statement lines.
--
-- Run in ONE transaction that is rolled back, with the migration (its
-- `begin;` and `commit;` lines stripped) in front when the database lacks it:
--   begin; \i <migration>; \i supabase/tests/credit_payment_removal_test.sql; rollback;
-- Fixtures only, all invented (company "Company Example", three people with
-- sign-in accounts, two loans named Credit Example and a revolving line named
-- Line Example, round numbers), always rolled back. Run as the database owner:
-- the calls switch to `authenticated` with a person's claims, so the function
-- is called as it is from the browser. Ends with ALL TESTS PASSED.

\set ON_ERROR_STOP on

create or replace function pg_temp.cpr_as(p_who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_who::text, ''), true);
  perform set_config('request.jwt.claims',
    case when p_who is null then '' else jsonb_build_object('sub', p_who, 'role', 'authenticated')::text end, true);
end $$;

-- An instalment of a credit, with what has been paid against it.
create or replace function pg_temp.cpr_inst(p_credit uuid, p_no int, p_total numeric, p_paid numeric,
                                            p_status text, p_paid_date date, p_tx uuid)
returns uuid language sql as $$
  insert into public.credit_installments (credit_id, installment_no, due_date, principal_amount, interest_amount,
                                          total_amount, paid_amount, status, paid_date, transaction_id)
  values (p_credit, p_no, current_date, p_total * 0.9, p_total * 0.1, p_total, p_paid, p_status, p_paid_date, p_tx)
  returning id
$$;

-- A bank line: the money that left the account, no P&L.
create or replace function pg_temp.cpr_line(p_co uuid, p_bank uuid, p_date date, p_amount numeric, p_hash text default null)
returns uuid language sql as $$
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, pl_impact, note, import_hash)
  values (p_co, p_bank, p_date, 'credit_payment', 'EUR', p_amount, false, 'Bank wording', p_hash)
  returning id
$$;

-- A principal or interest row of a payment, with a fingerprint when given.
create or replace function pg_temp.cpr_leg(p_co uuid, p_bank uuid, p_date date, p_amount numeric,
                                           p_payment uuid, p_inst uuid, p_note text, p_hash text default null)
returns uuid language sql as $$
  insert into public.transactions (company_id, bank_id, transaction_date, type, tx_subtype, currency, amount, pl_impact,
                                   note, credit_payment_id, credit_installment_id, import_hash)
  values (p_co, p_bank, p_date, 'credit_payment', 'expense', 'EUR', p_amount, true, p_note, p_payment, p_inst, p_hash)
  returning id
$$;

do $$
declare
  v_co    uuid := 'c0000000-0000-4000-8000-00000000d201';
  v_co2   uuid := 'c0000000-0000-4000-8000-00000000d202';
  v_admin uuid := 'a0000000-0000-4000-8000-00000000d201';
  v_asst  uuid := 'a0000000-0000-4000-8000-00000000d202';
  v_mgr   uuid := 'a0000000-0000-4000-8000-00000000d203';
  v_bank  uuid;
  v_cr    uuid;  -- Credit Example, annuity
  v_cr2   uuid;  -- Credit Example B, annuity, closed by its last payment
  v_ln    uuid;  -- Line Example, revolving
  v_ln2   uuid;  -- Line Example #3, revolving
  v_i     uuid;  v_i2 uuid;  v_i3 uuid;
  v_p1 uuid; v_p2 uuid; v_l1 uuid; v_l2 uuid; v_l3 uuid; v_l4 uuid;
  v_r   uuid;  v_r2 uuid;  v_r3 uuid;
  v_inv uuid;
  v_res jsonb;
  v_msg text;
  v_was text;
  v_now text;
  v_open   date := current_date;
  v_closed date := (date_trunc('month', current_date) - interval '3 months')::date;
  v_paid_on date := current_date - 1;
begin
  insert into public.companies (id, name) values (v_co, 'Company Example'), (v_co2, 'Company Example B');
  insert into auth.users (id, email) values
    (v_admin, 'cpr-admin@example.invalid'), (v_asst, 'cpr-asst@example.invalid'), (v_mgr, 'cpr-mgr@example.invalid');
  insert into public.profiles (id, full_name, email, role, company_access) values
    (v_admin, 'Admin Example', 'cpr-admin@example.invalid', 'administrator', '{}'),
    (v_asst, 'Assistant Example', 'cpr-asst@example.invalid', 'administrative_assistant', array[v_co::text]),
    (v_mgr, 'Manager Example', 'cpr-mgr@example.invalid', 'manager', array[v_co::text]);
  insert into public.banks (name) values ('Bank Example') returning id into v_bank;

  -- Every write below is audited as the administrator, who can sign in.
  perform pg_temp.cpr_as(v_admin);

  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example', 'Bank Example', 10000, 'EUR', 'active', 'annuity') returning id into v_cr;
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example B', 'Bank Example', 500, 'EUR', 'active', 'annuity') returning id into v_cr2;
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Line Example', 'Bank Example', 0, 'EUR', 'active', 'revolving') returning id into v_ln;

  -- ── two payers, one removed, the other's amount stands ──
  v_i  := pg_temp.cpr_inst(v_cr, 1, 1000, 1000, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open - 2, 600);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 600, v_p1, v_i, 'Glavnica — Credit Example #1 (600,00 EUR)');
  v_p2 := pg_temp.cpr_line(v_co, v_bank, v_open, 400);
  v_l2 := pg_temp.cpr_leg(v_co, v_bank, v_open, 300, v_p2, v_i, 'Glavnica — Credit Example #1 (300,00 EUR)');
  v_l3 := pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_p2, v_i, 'Kamata — Credit Example #1 (100,00 EUR)');
  update public.credit_installments set transaction_id = v_p2 where id = v_i;
  insert into public.invoices (company_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, status)
  values (v_co, 'INV-1', v_open, 'expense', 'EUR', 400, 400, 'paid') returning id into v_inv;
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount) values (v_inv, v_p2, 400);

  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('two payers, one removed, the other''s amount stands: the removal raised: %s', v_msg);
  assert (select paid_amount = 600 and status = 'outstanding' and paid_date is null and transaction_id = v_p1
            from public.credit_installments where id = v_i),
    format('two payers, one removed, the other''s amount stands: %s',
           (select row_to_json(i) from public.credit_installments i where i.id = v_i));
  assert (v_res ->> 'payment_id')::uuid = v_p2 and (v_res ->> 'kept_bank_line') is null,
    format('two payers, one removed, the other''s amount stands: result %s', v_res);
  assert (v_res -> 'instalments') = jsonb_build_array(jsonb_build_object(
            'id', v_i, 'credit_id', v_cr, 'installment_no', 1, 'paid_before', 1000.00, 'paid_after', 600.00)),
    format('two payers, one removed, the other''s amount stands: instalments %s', v_res -> 'instalments');
  assert (v_res -> 'reprice') = '[]'::jsonb, format('two payers, one removed, the other''s amount stands: reprice %s', v_res);
  raise notice 'ok: two payers, one removed, the other''s amount stands';

  -- ── the whole payment goes: bank line and legs ──
  assert (select count(*) from public.transactions
           where id in (v_p2, v_l2, v_l3) and deleted_at is not null and deleted_by = v_admin) = 3,
    'the whole payment goes: bank line and legs: not every row of the payment is deleted by the caller';
  assert (select count(*) from public.transactions where company_id = v_co and deleted_at is not null) = 3,
    'the whole payment goes: bank line and legs: a row outside the payment was deleted';
  assert (select array_agg(x order by x) from jsonb_array_elements_text(v_res -> 'removed_ids') x)
         = (select array_agg(x::text order by x::text) from unnest(array[v_p2, v_l2, v_l3]) x),
    format('the whole payment goes: bank line and legs: removed_ids %s', v_res -> 'removed_ids');
  assert not exists (select 1 from public.invoice_transaction_links where transaction_id = v_p2),
    'the whole payment goes: bank line and legs: its invoice link stayed';
  assert (select deleted_at is null from public.transactions where id = v_p1)
     and (select deleted_at is null from public.transactions where id = v_l1),
    'the whole payment goes: bank line and legs: the other payer was touched';
  raise notice 'ok: the whole payment goes: bank line and legs';

  -- ── a removed payment's rows let go of their instalment and keep their payment ──
  assert (select count(*) from public.transactions
           where id in (v_l2, v_l3) and credit_installment_id is null and credit_payment_id = v_p2) = 2,
    format('a removed payment''s rows let go of their instalment and keep their payment: %s',
           (select string_agg(concat_ws(',', id, credit_payment_id, credit_installment_id), ';')
              from public.transactions where id in (v_l2, v_l3)));
  assert (select credit_installment_id = v_i and credit_payment_id = v_p1 from public.transactions where id = v_l1),
    'a removed payment''s rows let go of their instalment and keep their payment: the other payer''s leg lost its link';
  raise notice 'ok: a removed payment''s rows let go of their instalment and keep their payment';

  -- ── a marked-unpaid instalment stays at zero ──
  v_i  := pg_temp.cpr_inst(v_cr, 2, 1000, 0, 'outstanding', null, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 1000);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 900, v_p1, v_i, 'Glavnica — Credit Example #2 (900,00 EUR)');
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_p1, v_i, 'Kamata — Credit Example #2 (100,00 EUR)');
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p1);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('a marked-unpaid instalment stays at zero: the removal raised: %s', v_msg);
  assert (select paid_amount = 0 and status = 'outstanding' and paid_date is null and transaction_id is null
            from public.credit_installments where id = v_i),
    format('a marked-unpaid instalment stays at zero: %s',
           (select row_to_json(i) from public.credit_installments i where i.id = v_i));
  raise notice 'ok: a marked-unpaid instalment stays at zero';

  -- ── a covered instalment stays paid when the rest still covers it ──
  -- Its credit is closed and stays closed: the instalment is still paid.
  v_i  := pg_temp.cpr_inst(v_cr, 3, 1000, 1200, 'paid', v_paid_on, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open - 2, 1000);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 900, v_p1, v_i, 'Glavnica — Credit Example #3 (900,00 EUR)');
  perform pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 100, v_p1, v_i, 'Kamata — Credit Example #3 (100,00 EUR)');
  v_p2 := pg_temp.cpr_line(v_co, v_bank, v_open, 200);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 200, v_p2, v_i, 'Glavnica — Credit Example #3 (200,00 EUR)');
  update public.credit_installments set transaction_id = v_p2 where id = v_i;
  update public.credits set status = 'closed' where id = v_cr;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('a covered instalment stays paid when the rest still covers it: the removal raised: %s', v_msg);
  assert (select paid_amount = 1000 and status = 'paid' and paid_date = v_paid_on and transaction_id = v_p1
            from public.credit_installments where id = v_i),
    format('a covered instalment stays paid when the rest still covers it: %s',
           (select row_to_json(i) from public.credit_installments i where i.id = v_i));
  assert (select status from public.credits where id = v_cr) = 'closed',
    'a covered instalment stays paid when the rest still covers it: its closed credit was reopened';
  update public.credits set status = 'active' where id = v_cr;
  raise notice 'ok: a covered instalment stays paid when the rest still covers it';

  -- ── a leg opens the same payment as its bank line ──
  v_i  := pg_temp.cpr_inst(v_cr, 4, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 450, v_p1, v_i, 'Glavnica — Credit Example #4 (450,00 EUR)');
  v_l2 := pg_temp.cpr_leg(v_co, v_bank, v_open, 50, v_p1, v_i, 'Kamata — Credit Example #4 (50,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_l2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('a leg opens the same payment as its bank line: the removal raised: %s', v_msg);
  assert (v_res ->> 'payment_id')::uuid = v_p1, format('a leg opens the same payment as its bank line: %s', v_res);
  assert (select count(*) from public.transactions where id in (v_p1, v_l1, v_l2) and deleted_at is not null) = 3,
    'a leg opens the same payment as its bank line: not every row went';
  assert (select paid_amount = 0 and status = 'outstanding' and paid_date is null and transaction_id is null
            from public.credit_installments where id = v_i),
    'a leg opens the same payment as its bank line: the instalment was not taken back';
  raise notice 'ok: a leg opens the same payment as its bank line';

  -- ── a dialog payment is found by any of its legs ──
  -- No bank line: the first leg is the payment and points at itself.
  v_i  := pg_temp.cpr_inst(v_cr, 5, 500, 500, 'paid', v_open, null);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 450, null, v_i, 'Glavnica — Credit Example #5 (450,00 EUR)');
  update public.transactions set credit_payment_id = v_l1 where id = v_l1;
  v_l2 := pg_temp.cpr_leg(v_co, v_bank, v_open, 50, v_l1, v_i, 'Kamata — Credit Example #5 (50,00 EUR)');
  update public.credit_installments set transaction_id = v_l1 where id = v_i;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_l2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('a dialog payment is found by any of its legs: the removal raised: %s', v_msg);
  assert (v_res ->> 'payment_id')::uuid = v_l1 and (v_res ->> 'kept_bank_line') is null,
    format('a dialog payment is found by any of its legs: %s', v_res);
  assert (select count(*) from public.transactions where id in (v_l1, v_l2) and deleted_at is not null) = 2,
    'a dialog payment is found by any of its legs: not both legs went';
  assert (select paid_amount = 0 and status = 'outstanding' and transaction_id is null
            from public.credit_installments where id = v_i),
    'a dialog payment is found by any of its legs: the instalment was not taken back';
  raise notice 'ok: a dialog payment is found by any of its legs';

  -- ── keep holds the bank line live ──
  v_i  := pg_temp.cpr_inst(v_cr, 6, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500, 'hash-example-keep');
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 450, v_p1, v_i, 'Glavnica — Credit Example #6 (450,00 EUR)');
  v_l2 := pg_temp.cpr_leg(v_co, v_bank, v_open, 50, v_p1, v_i, 'Kamata — Credit Example #6 (50,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_l1, true);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('keep holds the bank line live: the removal raised: %s', v_msg);
  assert (v_res ->> 'kept_bank_line')::uuid = v_p1 and not ((v_res -> 'removed_ids') ? v_p1::text)
         and jsonb_array_length(v_res -> 'removed_ids') = 2,
    format('keep holds the bank line live: %s', v_res);
  assert (select deleted_at is null and import_hash = 'hash-example-keep' from public.transactions where id = v_p1),
    'keep holds the bank line live: the bank line was deleted or lost its fingerprint';
  assert (select count(*) from public.transactions where id in (v_l1, v_l2) and deleted_at is not null) = 2,
    'keep holds the bank line live: its legs stayed';
  assert (select paid_amount = 0 and status = 'outstanding' and paid_date is null and transaction_id is null
            from public.credit_installments where id = v_i),
    'keep holds the bank line live: its instalment was not reduced';
  raise notice 'ok: keep holds the bank line live';

  -- ── keep on a payment with no bank line is refused ──
  v_i  := pg_temp.cpr_inst(v_cr, 7, 500, 500, 'paid', v_open, null);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 500, null, v_i, 'Glavnica — Credit Example #7 (500,00 EUR)');
  update public.transactions set credit_payment_id = v_l1 where id = v_l1;
  update public.credit_installments set transaction_id = v_l1 where id = v_i;
  v_msg := null;
  execute 'set local role authenticated';
  begin
    perform public.remove_credit_payment(v_l1, true);
  exception when others then
    get stacked diagnostics v_msg = message_text;
  end;
  execute 'reset role';
  assert v_msg like 'CREDIT_PAYMENT_HAS_NO_BANK_LINE: %', format('keep on a payment with no bank line is refused: %s', v_msg);
  assert (select deleted_at is null from public.transactions where id = v_l1)
     and (select paid_amount = 500 and status = 'paid' from public.credit_installments where id = v_i),
    'keep on a payment with no bank line is refused: something changed';
  raise notice 'ok: keep on a payment with no bank line is refused';

  -- ── the fingerprint is handed to the replacement ──
  v_i  := pg_temp.cpr_inst(v_cr, 8, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500, 'hash-example-hand');
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_p1, v_i, 'Glavnica — Credit Example #8 (500,00 EUR)');
  insert into public.transactions (company_id, bank_id, transaction_date, type, tx_subtype, currency, amount, pl_impact, note)
  values (v_co, v_bank, v_open, 'direct', 'expense', 'EUR', 500, true, 'Bank wording') returning id into v_r;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p1, false, 'transactions', v_r);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('the fingerprint is handed to the replacement: the removal raised: %s', v_msg);
  assert (select import_hash is null and deleted_at is not null from public.transactions where id = v_p1),
    'the fingerprint is handed to the replacement: the deleted bank line kept its fingerprint';
  assert (select import_hash from public.transactions where id = v_r) = 'hash-example-hand',
    'the fingerprint is handed to the replacement: the replacement did not get it';
  -- And to a pass-through row.
  v_i  := pg_temp.cpr_inst(v_cr, 9, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500, 'hash-example-pass');
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_p1, v_i, 'Glavnica — Credit Example #9 (500,00 EUR)');
  insert into public.passthrough (company_id, bank_id, direction, period_month, currency, amount, transaction_date, note)
  values (v_co, v_bank, 'out', to_char(v_open, 'YYYY-MM'), 'EUR', 500, v_open, 'Bank wording') returning id into v_r2;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p1, false, 'passthrough', v_r2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('the fingerprint is handed to the replacement (pass-through): the removal raised: %s', v_msg);
  assert (select import_hash is null from public.transactions where id = v_p1)
     and (select import_hash from public.passthrough where id = v_r2) = 'hash-example-pass',
    'the fingerprint is handed to the replacement (pass-through): not handed over';
  raise notice 'ok: the fingerprint is handed to the replacement';

  -- ── a bad hand-over target is refused ──
  v_i  := pg_temp.cpr_inst(v_cr, 10, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500, 'hash-example-bad');
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_p1, v_i, 'Glavnica — Credit Example #10 (500,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  -- v_r already holds a fingerprint; v_r2 (another company), v_l2 (deleted) and
  -- v_r3 (a good target, asked together with keep) below.
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, pl_impact)
  values (v_co2, v_bank, v_open, 'direct', 'EUR', 500, false) returning id into v_r2;
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, pl_impact, deleted_at)
  values (v_co, v_bank, v_open, 'direct', 'EUR', 500, false, now()) returning id into v_l2;
  insert into public.transactions (company_id, bank_id, transaction_date, type, currency, amount, pl_impact)
  values (v_co, v_bank, v_open, 'direct', 'EUR', 500, false) returning id into v_r3;
  select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, import_hash), ';' order by id)
                           from public.transactions where id in (v_p1, v_l1)),
                   (select concat_ws(',', paid_amount, status, transaction_id) from public.credit_installments where id = v_i))
    into v_was;
  declare
    v_case record;
  begin
    for v_case in
      select * from (values
        ('a target that is not there',      'transactions', gen_random_uuid(), false),
        ('a target already deleted',        'transactions', v_l2,              false),
        ('a target of another company',     'transactions', v_r2,              false),
        ('a target already fingerprinted',  'transactions', v_r,               false),
        ('a target that is a row of the payment', 'transactions', v_l1,        false),
        ('a target in an unknown table',    'invoices',     v_r,               false),
        ('a target asked with keep',        'transactions', v_r3,              true)
      ) t(label, tbl, id, keep)
    loop
      v_msg := null;
      execute 'set local role authenticated';
      begin
        perform public.remove_credit_payment(v_p1, v_case.keep, v_case.tbl, v_case.id);
      exception when others then
        get stacked diagnostics v_msg = message_text;
      end;
      execute 'reset role';
      assert v_msg like 'CREDIT_PAYMENT_HASH_TARGET: %',
        format('a bad hand-over target is refused: %s answered %s', v_case.label, coalesce(v_msg, 'no error'));
    end loop;
  end;
  select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, import_hash), ';' order by id)
                           from public.transactions where id in (v_p1, v_l1)),
                   (select concat_ws(',', paid_amount, status, transaction_id) from public.credit_installments where id = v_i))
    into v_now;
  assert v_now = v_was, format('a bad hand-over target is refused: something changed: %s -> %s', v_was, v_now);
  raise notice 'ok: a bad hand-over target is refused';

  -- ── an unlinked credit payment is refused by name ──
  v_i  := pg_temp.cpr_inst(v_cr, 11, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 500, null, null, 'Glavnica — Credit Example #11 (500,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  foreach v_r in array array[v_p1, v_l1] loop
    v_msg := null;
    execute 'set local role authenticated';
    begin
      perform public.remove_credit_payment(v_r);
    exception when others then
      get stacked diagnostics v_msg = message_text;
    end;
    execute 'reset role';
    assert v_msg like 'CREDIT_PAYMENT_NOT_LINKED: %', format('an unlinked credit payment is refused by name: %s', v_msg);
  end loop;
  assert (select count(*) from public.transactions where id in (v_p1, v_l1) and deleted_at is null) = 2
     and (select paid_amount = 500 from public.credit_installments where id = v_i),
    'an unlinked credit payment is refused by name: something changed';
  raise notice 'ok: an unlinked credit payment is refused by name';

  -- ── an instalment leg with no instalment link refuses the removal ──
  v_i  := pg_temp.cpr_inst(v_cr, 12, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 450, v_p1, v_i, 'Glavnica — Credit Example #12 (450,00 EUR)');
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 50, v_p1, null, 'Interest — Credit Example #12 (€50.00) | bank line: Bank wording');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  v_msg := null;
  execute 'set local role authenticated';
  begin
    perform public.remove_credit_payment(v_p1);
  exception when others then
    get stacked diagnostics v_msg = message_text;
  end;
  execute 'reset role';
  assert v_msg like 'CREDIT_PAYMENT_INSTALMENT_UNKNOWN: %',
    format('an instalment leg with no instalment link refuses the removal: %s', v_msg);
  assert (select count(*) from public.transactions where (id = v_p1 or credit_payment_id = v_p1) and deleted_at is null) = 3
     and (select paid_amount = 500 and status = 'paid' and transaction_id = v_p1 from public.credit_installments where id = v_i),
    'an instalment leg with no instalment link refuses the removal: something changed';
  raise notice 'ok: an instalment leg with no instalment link refuses the removal';

  -- ── a closed month refuses the whole payment ──
  v_i  := pg_temp.cpr_inst(v_cr, 13, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 450, v_p1, v_i, 'Glavnica — Credit Example #13 (450,00 EUR)');
  perform pg_temp.cpr_leg(v_co, v_bank, v_closed, 50, v_p1, v_i, 'Kamata — Credit Example #13 (50,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  insert into public.feature_flags (name, enabled) values ('period_lock', true)
    on conflict (name) do update set enabled = true;
  insert into public.closed_periods (company_id, period) values (v_co, v_closed);
  select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, deleted_by, import_hash), ';' order by id)
                           from public.transactions where id = v_p1 or credit_payment_id = v_p1),
                   (select concat_ws(',', paid_amount, status, paid_date, transaction_id) from public.credit_installments where id = v_i))
    into v_was;
  v_msg := null;
  execute 'set local role authenticated';
  begin
    perform public.remove_credit_payment(v_p1);
  exception when others then
    get stacked diagnostics v_msg = message_text;
  end;
  execute 'reset role';
  assert v_msg = format('Period %s is locked for this company — changes are not allowed. Unlock it in Settings and try again.',
                        to_char(v_closed, 'YYYY-MM')),
    format('a closed month refuses the whole payment: %s', coalesce(v_msg, 'no error'));
  select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, deleted_by, import_hash), ';' order by id)
                           from public.transactions where id = v_p1 or credit_payment_id = v_p1),
                   (select concat_ws(',', paid_amount, status, paid_date, transaction_id) from public.credit_installments where id = v_i))
    into v_now;
  assert v_now = v_was, format('a closed month refuses the whole payment: something changed: %s -> %s', v_was, v_now);
  delete from public.closed_periods where company_id = v_co;
  raise notice 'ok: a closed month refuses the whole payment';

  -- ── a revolving repayment deletes its movement and asks for a reprice from its month ──
  -- Its principal row names no instalment; the bank wording typed after it
  -- carries a '#', which is not an instalment number.
  insert into public.credit_movements (credit_id, moved_on, kind, amount, note)
  values (v_ln, v_open - 90, 'draw', 1000, 'Drawdown example');
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 400);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 400, v_p1, null, 'Glavnica — Line Example (400,00 EUR) | stavka izvoda: Transfer #77');
  insert into public.credit_movements (credit_id, moved_on, kind, amount, transaction_id, note)
  values (v_ln, v_open, 'repay', 400, v_p1, 'Repayment example');
  assert (select principal_amount from public.credits where id = v_ln) = 600,
    'a revolving repayment deletes its movement and asks for a reprice from its month: fixture balance';
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_l1);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null,
    format('a revolving repayment deletes its movement and asks for a reprice from its month: the removal raised: %s', v_msg);
  assert not exists (select 1 from public.credit_movements where transaction_id = v_p1),
    'a revolving repayment deletes its movement and asks for a reprice from its month: the movement stayed';
  assert (select principal_amount from public.credits where id = v_ln) = 1000,
    'a revolving repayment deletes its movement and asks for a reprice from its month: the balance was not re-derived';
  assert (v_res -> 'reprice') = jsonb_build_array(jsonb_build_object('credit_id', v_ln, 'from_month', to_char(v_open, 'YYYY-MM'))),
    format('a revolving repayment deletes its movement and asks for a reprice from its month: %s', v_res);
  assert (select count(*) from public.transactions where id in (v_p1, v_l1) and deleted_at is not null) = 2,
    'a revolving repayment deletes its movement and asks for a reprice from its month: its rows stayed';
  raise notice 'ok: a revolving repayment deletes its movement and asks for a reprice from its month';

  -- ── an annuity closed by this payment is reopened ──
  v_i  := pg_temp.cpr_inst(v_cr2, 1, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 450, v_p1, v_i, 'Glavnica — Credit Example B #1 (450,00 EUR)');
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 50, v_p1, v_i, 'Kamata — Credit Example B #1 (50,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  update public.credits set status = 'closed' where id = v_cr2;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p1);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('an annuity closed by this payment is reopened: the removal raised: %s', v_msg);
  assert (select status from public.credits where id = v_cr2) = 'active',
    'an annuity closed by this payment is reopened: the credit stayed closed';
  raise notice 'ok: an annuity closed by this payment is reopened';

  -- ── the latest remaining payer is the newest leg, a same-day tie broken by created_at ──
  -- Three payers remain: one on an older day, and two on the same newer day
  -- saved an hour apart. The stamp goes to the one saved last on the newest day.
  v_i  := pg_temp.cpr_inst(v_cr, 15, 1000, 800, 'outstanding', null, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open - 5, 200);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open - 5, 200, v_p1, v_i, 'Glavnica — Credit Example #15 (200,00 EUR)');
  v_r  := pg_temp.cpr_line(v_co, v_bank, v_open - 2, 200);
  v_l2 := pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 200, v_r, v_i, 'Glavnica — Credit Example #15 (200,00 EUR)');
  v_p2 := pg_temp.cpr_line(v_co, v_bank, v_open - 2, 200);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 200, v_p2, v_i, 'Glavnica — Credit Example #15 (200,00 EUR)');
  update public.transactions set created_at = now() - interval '1 hour' where id = v_l2;
  update public.transactions set created_at = now() where id = v_l1;
  v_r2 := pg_temp.cpr_line(v_co, v_bank, v_open, 200);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 200, v_r2, v_i, 'Glavnica — Credit Example #15 (200,00 EUR)');
  update public.credit_installments set transaction_id = v_r2 where id = v_i;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_r2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null,
    format('the latest remaining payer is the newest leg, a same-day tie broken by created_at: the removal raised: %s', v_msg);
  assert (select paid_amount = 600 and status = 'outstanding' from public.credit_installments where id = v_i),
    'the latest remaining payer is the newest leg, a same-day tie broken by created_at: amount';
  assert (select transaction_id from public.credit_installments where id = v_i) = v_p2,
    format('the latest remaining payer is the newest leg, a same-day tie broken by created_at: stamped %s, expected %s (older day %s, same day saved earlier %s)',
           (select transaction_id from public.credit_installments where id = v_i), v_p2, v_p1, v_r);
  raise notice 'ok: the latest remaining payer is the newest leg, a same-day tie broken by created_at';

  -- ── a stamp that names another payment is not moved ──
  v_i  := pg_temp.cpr_inst(v_cr, 16, 1000, 1000, 'paid', v_paid_on, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open - 2, 600);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 600, v_p1, v_i, 'Glavnica — Credit Example #16 (600,00 EUR)');
  v_p2 := pg_temp.cpr_line(v_co, v_bank, v_open, 400);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 400, v_p2, v_i, 'Glavnica — Credit Example #16 (400,00 EUR)');
  v_r  := pg_temp.cpr_line(v_co, v_bank, v_open - 10, 1000);
  update public.credit_installments set transaction_id = v_r where id = v_i;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('a stamp that names another payment is not moved: the removal raised: %s', v_msg);
  assert (select paid_amount = 600 and status = 'outstanding' and paid_date is null and transaction_id = v_r
            from public.credit_installments where id = v_i),
    format('a stamp that names another payment is not moved: %s',
           (select row_to_json(i) from public.credit_installments i where i.id = v_i));
  assert (v_res -> 'restamped') = '[]'::jsonb, format('a stamp that names another payment is not moved: restamped %s', v_res);
  raise notice 'ok: a stamp that names another payment is not moved';

  -- ── keep leaves the bank line's invoice link and takes the legs' ──
  v_i  := pg_temp.cpr_inst(v_cr, 17, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 450, v_p1, v_i, 'Glavnica — Credit Example #17 (450,00 EUR)');
  v_l2 := pg_temp.cpr_leg(v_co, v_bank, v_open, 50, v_p1, v_i, 'Kamata — Credit Example #17 (50,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  insert into public.invoices (company_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, status)
  values (v_co, 'INV-2', v_open, 'expense', 'EUR', 500, 500, 'paid') returning id into v_inv;
  insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount)
  values (v_inv, v_p1, 500), (v_inv, v_l1, 450);
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p1, true);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('keep leaves the bank line''s invoice link and takes the legs'': the removal raised: %s', v_msg);
  assert exists (select 1 from public.invoice_transaction_links where transaction_id = v_p1),
    'keep leaves the bank line''s invoice link and takes the legs'': the kept bank line lost its link';
  assert not exists (select 1 from public.invoice_transaction_links where transaction_id = v_l1)
     and (v_res ->> 'invoice_links_removed')::int = 1,
    format('keep leaves the bank line''s invoice link and takes the legs'': %s', v_res);
  assert (select count(*) from public.transactions where id in (v_l1, v_l2) and deleted_at is not null) = 2
     and (select deleted_at is null from public.transactions where id = v_p1),
    'keep leaves the bank line''s invoice link and takes the legs'': rows';
  raise notice 'ok: keep leaves the bank line''s invoice link and takes the legs''';

  -- ── nothing left paid has no payer, even with another payer's leg left ──
  -- Marked unpaid while P1's legs stood, then P2 paid 400. Removing P2 leaves
  -- 0: no payer, although P1's leg is still there (ruling R1).
  v_i  := pg_temp.cpr_inst(v_cr, 18, 1000, 400, 'outstanding', null, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open - 2, 600);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 600, v_p1, v_i, 'Glavnica — Credit Example #18 (600,00 EUR)');
  v_p2 := pg_temp.cpr_line(v_co, v_bank, v_open, 400);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 400, v_p2, v_i, 'Glavnica — Credit Example #18 (400,00 EUR)');
  update public.credit_installments set transaction_id = v_p2 where id = v_i;
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('nothing left paid has no payer, even with another payer''s leg left: the removal raised: %s', v_msg);
  assert (select paid_amount = 0 and status = 'outstanding' and transaction_id is null
            from public.credit_installments where id = v_i),
    format('nothing left paid has no payer, even with another payer''s leg left: %s',
           (select row_to_json(i) from public.credit_installments i where i.id = v_i));
  raise notice 'ok: nothing left paid has no payer, even with another payer''s leg left';

  -- ── a stamp no leg of the payment paid is moved, and nothing is taken off it ──
  -- P paid #21 with its legs, and is also the stamp on #19 (paid, with
  -- another payer's leg on it) and #20 (nothing paid): a stamp written without
  -- its legs.
  v_i  := pg_temp.cpr_inst(v_cr, 19, 500, 500, 'paid', v_paid_on, null);
  v_i2 := pg_temp.cpr_inst(v_cr, 20, 500, 0, 'outstanding', null, null);
  v_i3 := pg_temp.cpr_inst(v_cr, 21, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open - 3, 300);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open - 3, 300, v_p1, v_i, 'Glavnica — Credit Example #19 (300,00 EUR)');
  v_p2 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_p2, v_i3, 'Glavnica — Credit Example #21 (500,00 EUR)');
  update public.credit_installments set transaction_id = v_p2 where id in (v_i, v_i2, v_i3);
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_p2);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('a stamp no leg of the payment paid is moved, and nothing is taken off it: the removal raised: %s', v_msg);
  assert (select paid_amount = 500 and status = 'paid' and paid_date = v_paid_on and transaction_id = v_p1
            from public.credit_installments where id = v_i),
    format('a stamp no leg of the payment paid is moved, and nothing is taken off it: #19 %s',
           (select row_to_json(i) from public.credit_installments i where i.id = v_i));
  assert (select paid_amount = 0 and status = 'outstanding' and transaction_id is null
            from public.credit_installments where id = v_i2),
    'a stamp no leg of the payment paid is moved, and nothing is taken off it: #20 keeps a stamp at 0';
  assert (select paid_amount = 0 and status = 'outstanding' and transaction_id is null
            from public.credit_installments where id = v_i3),
    'a stamp no leg of the payment paid is moved, and nothing is taken off it: #21 was not taken back';
  assert (select array_agg(x ->> 'id' order by x ->> 'id') from jsonb_array_elements(v_res -> 'restamped') x)
         = (select array_agg(y::text order by y::text) from unnest(array[v_i, v_i2]) y)
     and jsonb_array_length(v_res -> 'instalments') = 1,
    format('a stamp no leg of the payment paid is moved, and nothing is taken off it: result %s', v_res);
  raise notice 'ok: a stamp no leg of the payment paid is moved, and nothing is taken off it';

  -- ── the take-back step works only on the rows it is given ──
  -- Called directly, as the database owner: a set that is null, empty, or
  -- holds a row that is not a live row of the payment is refused, and nothing
  -- changes.
  v_i  := pg_temp.cpr_inst(v_cr, 22, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_p1, v_i, 'Glavnica — Credit Example #22 (500,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  declare
    v_set uuid[];
    k int;
  begin
    for k in 1 .. 4 loop
      v_set := case k when 1 then null
                      when 2 then '{}'::uuid[]
                      when 3 then array[v_p1, v_l1, gen_random_uuid()]
                      else array[v_p1, v_l1, v_r] end;
      v_msg := null;
      begin
        perform public.credit_payment_unsettle(v_p1, v_set);
      exception when others then
        get stacked diagnostics v_msg = message_text;
      end;
      assert v_msg like 'credit_payment_unsettle % red%',
        format('the take-back step works only on the rows it is given: set %s answered %s', k, coalesce(v_msg, 'no error'));
    end loop;
  end;
  assert (select paid_amount = 500 and status = 'paid' and transaction_id = v_p1 from public.credit_installments where id = v_i),
    'the take-back step works only on the rows it is given: something changed';
  raise notice 'ok: the take-back step works only on the rows it is given';

  -- ── a revolving line whose name holds #3 is not refused ──
  -- Its principal row reads `Glavnica — Line Example #3 (…)`: the `#3` is the
  -- line's name, not an instalment. An interest row of the same line that
  -- names its month `#2` with no link is still refused.
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Line Example #3', 'Bank Example', 0, 'EUR', 'active', 'revolving') returning id into v_ln2;
  insert into public.credit_movements (credit_id, moved_on, kind, amount, note)
  values (v_ln2, v_open - 90, 'draw', 1000, 'Drawdown example');
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 300);
  v_l1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 300, v_p1, null, 'Glavnica — Line Example #3 (300,00 EUR)');
  insert into public.credit_movements (credit_id, moved_on, kind, amount, transaction_id, note)
  values (v_ln2, v_open, 'repay', 300, v_p1, 'Repayment example');
  execute 'set local role authenticated';
  begin
    v_res := public.remove_credit_payment(v_l1);
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v_res := null;
  end;
  execute 'reset role';
  assert v_res is not null, format('a revolving line whose name holds #3 is not refused: %s', v_msg);
  assert (v_res -> 'reprice') = jsonb_build_array(jsonb_build_object('credit_id', v_ln2, 'from_month', to_char(v_open, 'YYYY-MM'))),
    format('a revolving line whose name holds #3 is not refused: %s', v_res);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 5);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 5, v_p1, null, 'Kamata — Line Example #3 #2 (5,00 EUR)');
  v_msg := null;
  execute 'set local role authenticated';
  begin
    perform public.remove_credit_payment(v_p1);
  exception when others then
    get stacked diagnostics v_msg = message_text;
  end;
  execute 'reset role';
  assert v_msg like 'CREDIT_PAYMENT_INSTALMENT_UNKNOWN: %',
    format('a revolving line whose name holds #3 is not refused: its unlinked interest row was not refused: %s', coalesce(v_msg, 'no error'));
  raise notice 'ok: a revolving line whose name holds #3 is not refused';

  -- ── the role gate refuses an assistant and a manager ──
  -- An assistant and a manager are both refused on role (FlowBase has no
  -- page gate; the bar is administrator or owner, and a member).
  v_i  := pg_temp.cpr_inst(v_cr, 14, 500, 500, 'paid', v_open, null);
  v_p1 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
  perform pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_p1, v_i, 'Glavnica — Credit Example #14 (500,00 EUR)');
  update public.credit_installments set transaction_id = v_p1 where id = v_i;
  foreach v_r in array array[v_asst, v_mgr] loop
    perform pg_temp.cpr_as(v_r);
    v_msg := null;
    execute 'set local role authenticated';
    begin
      perform public.remove_credit_payment(v_p1);
    exception when others then
      get stacked diagnostics v_msg = message_text;
    end;
    execute 'reset role';
    assert v_msg = 'Samo administrator ili vlasnik može da obriše transakciju.',
      format('the role gate refuses an assistant and a manager: %s', coalesce(v_msg, 'no error'));
  end loop;
  perform pg_temp.cpr_as(v_admin);
  assert (select count(*) from public.transactions where (id = v_p1 or credit_payment_id = v_p1) and deleted_at is null) = 2
     and (select paid_amount = 500 from public.credit_installments where id = v_i),
    'the role gate refuses an assistant and a manager: something changed';
  raise notice 'ok: the role gate refuses an assistant and a manager';

  -- ── the take-back step is not callable from the browser ──
  assert has_function_privilege('authenticated', 'public.remove_credit_payment(uuid, boolean, text, uuid)', 'execute')
     and not has_function_privilege('anon', 'public.remove_credit_payment(uuid, boolean, text, uuid)', 'execute'),
    'the take-back step is not callable from the browser: remove_credit_payment grants';
  assert not has_function_privilege('authenticated', 'public.credit_payment_unsettle(uuid, uuid[])', 'execute')
     and not has_function_privilege('anon', 'public.credit_payment_unsettle(uuid, uuid[])', 'execute')
     and not has_function_privilege('service_role', 'public.credit_payment_unsettle(uuid, uuid[])', 'execute'),
    'the take-back step is not callable from the browser: credit_payment_unsettle is executable';
  v_msg := null;
  execute 'set local role authenticated';
  begin
    perform public.credit_payment_unsettle(v_p1, array[v_p1]);
  exception when others then
    get stacked diagnostics v_msg = message_text;
  end;
  execute 'reset role';
  assert v_msg like 'permission denied for function credit_payment_unsettle%',
    format('the take-back step is not callable from the browser: %s', coalesce(v_msg, 'no error'));
  raise notice 'ok: the take-back step is not callable from the browser';

  -- ── a row that is not there is refused ──
  v_msg := null;
  execute 'set local role authenticated';
  begin
    perform public.remove_credit_payment(gen_random_uuid());
  exception when others then
    get stacked diagnostics v_msg = message_text;
  end;
  execute 'reset role';
  assert v_msg like 'Taj red ne postoji%', format('a row that is not there is refused: %s', coalesce(v_msg, 'no error'));
  raise notice 'ok: a row that is not there is refused';

  -- ════ 20261209100000: the two delete cascades take off only their own payments ════
  -- Each case below is its own block with its own names, so it can be run
  -- alone after the fixtures above.

  -- ── deleting a leg from General Ledger removes its whole payment ──
  declare
    v_cp uuid; v_cl1 uuid; v_cl2 uuid; v_ci uuid; v_cinv uuid;
  begin
    v_ci  := pg_temp.cpr_inst(v_cr, 30, 1000, 1000, 'paid', v_open, null);
    v_cp  := pg_temp.cpr_line(v_co, v_bank, v_open, 1000, 'hash-example-30');
    v_cl1 := pg_temp.cpr_leg(v_co, v_bank, v_open, 900, v_cp, v_ci, 'Glavnica — Credit Example #30 (900,00 EUR)', 'hash-example-30a');
    v_cl2 := pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_cp, v_ci, 'Kamata — Credit Example #30 (100,00 EUR)');
    update public.credit_installments set transaction_id = v_cp where id = v_ci;
    insert into public.invoices (company_id, invoice_number, invoice_date, type, currency, amount, amount_rsd, status)
    values (v_co, 'INV-30', v_open, 'expense', 'EUR', 100, 100, 'paid') returning id into v_cinv;
    insert into public.invoice_transaction_links (invoice_id, transaction_id, allocated_amount) values (v_cinv, v_cl2, 100);
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_transaction_cascade(v_cl2, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('deleting a leg from General Ledger removes its whole payment: the delete raised: %s', v_msg);
    assert (select count(*) from public.transactions
             where id in (v_cp, v_cl1, v_cl2) and deleted_at is not null and deleted_by = v_admin) = 3,
      format('deleting a leg from General Ledger removes its whole payment: rows %s',
             (select string_agg(concat_ws(',', id, deleted_at is not null), ';') from public.transactions where id in (v_cp, v_cl1, v_cl2)));
    assert (select paid_amount = 0 and status = 'outstanding' and paid_date is null and transaction_id is null
              from public.credit_installments where id = v_ci),
      format('deleting a leg from General Ledger removes its whole payment: instalment %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci));
    assert not exists (select 1 from public.invoice_transaction_links where transaction_id = v_cl2),
      'deleting a leg from General Ledger removes its whole payment: the leg''s invoice link stayed';
    -- Today's keys, then the new ones.
    assert (v_res ?& array['invoice_links_removed', 'installments_unlinked', 'credits_reopened', 'movements_deleted', 'reprice'])
       and (v_res ->> 'invoice_links_removed')::int = 1
       and (v_res ->> 'installments_unlinked')::int = 1
       and (v_res ->> 'credits_reopened')::int = 0
       and (v_res ->> 'movements_deleted')::int = 0
       and (v_res -> 'reprice') = '[]'::jsonb
       and (v_res ->> 'payment_id')::uuid = v_cp,
      format('deleting a leg from General Ledger removes its whole payment: result %s', v_res);
    -- A single delete keeps the fingerprint of every row it deletes.
    assert (select import_hash from public.transactions where id = v_cp) = 'hash-example-30'
       and (select import_hash from public.transactions where id = v_cl1) = 'hash-example-30a',
      'deleting a leg from General Ledger removes its whole payment: a single delete cleared a fingerprint';
    -- Its deleted legs let go of the instalment and keep the payment.
    assert (select count(*) from public.transactions
             where id in (v_cl1, v_cl2) and credit_installment_id is null and credit_payment_id = v_cp) = 2,
      'deleting a leg from General Ledger removes its whole payment: a deleted leg kept its instalment link or lost its payment';
    raise notice 'ok: deleting a leg from General Ledger removes its whole payment';
  end;

  -- ── deleting one of two payers through the cascade keeps the other's amount ──
  declare
    v_ca uuid; v_cb uuid; v_ci uuid;
  begin
    v_ci := pg_temp.cpr_inst(v_cr, 31, 1000, 1000, 'paid', v_open, null);
    v_ca := pg_temp.cpr_line(v_co, v_bank, v_open - 2, 600, 'hash-example-31');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 600, v_ca, v_ci, 'Glavnica — Credit Example #31 (600,00 EUR)', 'hash-example-31a');
    v_cb := pg_temp.cpr_line(v_co, v_bank, v_open, 400);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 300, v_cb, v_ci, 'Glavnica — Credit Example #31 (300,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_cb, v_ci, 'Kamata — Credit Example #31 (100,00 EUR)');
    update public.credit_installments set transaction_id = v_cb where id = v_ci;
    update public.credits set status = 'closed' where id = v_cr;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_transaction_cascade(v_cb, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('deleting one of two payers through the cascade keeps the other''s amount: the delete raised: %s', v_msg);
    assert (select paid_amount = 600 and status = 'outstanding' and paid_date is null and transaction_id = v_ca
              from public.credit_installments where id = v_ci),
      format('deleting one of two payers through the cascade keeps the other''s amount: %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci));
    assert (select count(*) from public.transactions where (id = v_cb or credit_payment_id = v_cb) and deleted_at is null) = 0
       and (select count(*) from public.transactions where (id = v_ca or credit_payment_id = v_ca) and deleted_at is null) = 2,
      'deleting one of two payers through the cascade keeps the other''s amount: rows';
    assert (select status from public.credits where id = v_cr) = 'active' and (v_res ->> 'credits_reopened')::int = 1,
      format('deleting one of two payers through the cascade keeps the other''s amount: the closed credit was not reopened: %s', v_res);
    assert (select count(*) from public.transactions
             where (id = v_ca or credit_payment_id = v_ca) and import_hash in ('hash-example-31', 'hash-example-31a')) = 2,
      'deleting one of two payers through the cascade keeps the other''s amount: the payer that stays lost a fingerprint';
    raise notice 'ok: deleting one of two payers through the cascade keeps the other''s amount';
  end;

  -- ── a statement delete takes only its own payments off a shared instalment ──
  -- P1 paid 600 by hand-typed rows (no batch); P2 paid 400 from the
  -- statement. P2's interest row carries no batch (an old leg linked later):
  -- it goes with its payment all the same.
  declare
    v_sb uuid := gen_random_uuid();
    v_s1 uuid; v_s2 uuid; v_s2a uuid; v_s2b uuid; v_ci uuid;
  begin
    v_ci  := pg_temp.cpr_inst(v_cr, 32, 1000, 1000, 'paid', v_open, null);
    v_s1  := pg_temp.cpr_line(v_co, v_bank, v_open - 2, 600, 'hash-example-32-other');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open - 2, 600, v_s1, v_ci, 'Glavnica — Credit Example #32 (600,00 EUR)');
    v_s2  := pg_temp.cpr_line(v_co, v_bank, v_open, 400, 'hash-example-stmt-32');
    v_s2a := pg_temp.cpr_leg(v_co, v_bank, v_open, 300, v_s2, v_ci, 'Glavnica — Credit Example #32 (300,00 EUR)', 'hash-example-32a');
    v_s2b := pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_s2, v_ci, 'Kamata — Credit Example #32 (100,00 EUR)', 'hash-example-32b');
    update public.transactions set import_batch_id = v_sb where id in (v_s2, v_s2a);
    update public.credit_installments set transaction_id = v_s2 where id = v_ci;
    insert into public.import_logs (filing_ref, file_name) values (v_sb::text, 'statement-example-32.xml');
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('a statement delete takes only its own payments off a shared instalment: the delete raised: %s', v_msg);
    assert (select paid_amount = 600 and status = 'outstanding' and paid_date is null and transaction_id = v_s1
              from public.credit_installments where id = v_ci),
      format('a statement delete takes only its own payments off a shared instalment: %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci));
    assert (select count(*) from public.transactions
             where id in (v_s2, v_s2a, v_s2b) and deleted_at is not null and deleted_by = v_admin) = 3,
      'a statement delete takes only its own payments off a shared instalment: not every row of its payment went (the one outside the batch included)';
    assert (select import_hash is null from public.transactions where id = v_s2)
       and (select import_hash is null from public.transactions where id = v_s2a),
      'a statement delete takes only its own payments off a shared instalment: a row of the statement kept its fingerprint';
    assert (select import_hash from public.transactions where id = v_s2b) = 'hash-example-32b',
      'a statement delete takes only its own payments off a shared instalment: the linked row outside the statement lost its fingerprint';
    assert (select import_hash from public.transactions where id = v_s1) = 'hash-example-32-other',
      'a statement delete takes only its own payments off a shared instalment: the other payer lost its fingerprint';
    assert (select count(*) from public.transactions where (id = v_s1 or credit_payment_id = v_s1) and deleted_at is null) = 2,
      'a statement delete takes only its own payments off a shared instalment: the other payment was touched';
    -- Its deleted legs, in the batch and outside it, let go of the instalment
    -- and keep the payment; the other payer's leg keeps both.
    assert (select count(*) from public.transactions
             where id in (v_s2a, v_s2b) and credit_installment_id is null and credit_payment_id = v_s2) = 2
       and (select count(*) from public.transactions where credit_payment_id = v_s1 and credit_installment_id = v_ci) = 1,
      'a statement delete takes only its own payments off a shared instalment: a deleted leg kept its instalment link, or a live one lost it';
    assert (v_res ->> 'transactions_deleted')::int = 3
       and (v_res ->> 'installments_reopened')::int = 1
       and (v_res ->> 'payments_removed')::int = 1
       and (v_res ->> 'statement_records_removed')::int = 1
       and (v_res -> 'reprice') = '[]'::jsonb,
      format('a statement delete takes only its own payments off a shared instalment: result %s', v_res);
    raise notice 'ok: a statement delete takes only its own payments off a shared instalment';
  end;

  -- ── two payments of one statement on one instalment leave the payer outside it ──
  -- #39 was paid by three payments: P3 (outside the statement, the oldest) and
  -- P1 and P2 (both in it; P1 the stamp). Whichever of P1 and P2 is taken off
  -- first, the payer left must be P3 -- never the other one of the statement,
  -- which is deleted too -- and #39 counts once.
  declare
    v_sb uuid := gen_random_uuid();
    v_q1 uuid := 'ffffffff-0000-4000-8000-00000000d2b1';
    v_q2 uuid := '00000000-0000-4000-8000-00000000d2b1';
    v_q3 uuid; v_ci uuid;
  begin
    v_ci := pg_temp.cpr_inst(v_cr, 39, 1000, 1000, 'paid', v_open, null);
    v_q3 := pg_temp.cpr_line(v_co, v_bank, v_open - 10, 200);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open - 10, 200, v_q3, v_ci, 'Glavnica — Credit Example #39 (200,00 EUR)');
    insert into public.transactions (id, company_id, bank_id, transaction_date, type, currency, amount, pl_impact, note, import_batch_id)
    values (v_q1, v_co, v_bank, v_open, 'credit_payment', 'EUR', 500, false, 'Bank wording', v_sb),
           (v_q2, v_co, v_bank, v_open, 'credit_payment', 'EUR', 300, false, 'Bank wording', v_sb);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_q1, v_ci, 'Glavnica — Credit Example #39 (500,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 300, v_q2, v_ci, 'Glavnica — Credit Example #39 (300,00 EUR)');
    update public.transactions set import_batch_id = v_sb where credit_payment_id in (v_q1, v_q2);
    update public.credit_installments set transaction_id = v_q1 where id = v_ci;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('two payments of one statement on one instalment leave the payer outside it: the delete raised: %s', v_msg);
    assert (select paid_amount = 200 and status = 'outstanding' and paid_date is null and transaction_id = v_q3
              from public.credit_installments where id = v_ci),
      format('two payments of one statement on one instalment leave the payer outside it: %s (P1 %s, P2 %s, P3 %s)',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci), v_q1, v_q2, v_q3);
    assert (v_res ->> 'payments_removed')::int = 2
       and (v_res ->> 'installments_reopened')::int = 1
       and (v_res ->> 'transactions_deleted')::int = 4,
      format('two payments of one statement on one instalment leave the payer outside it: result %s', v_res);
    raise notice 'ok: two payments of one statement on one instalment leave the payer outside it';
  end;

  -- ── a statement delete still resets an unlinked payment's instalment as before ──
  -- One statement: an unlinked payment (bank line and legs with no link, the
  -- shape before 20261209090000) that paid #33, and a linked one that paid
  -- #34. #33 goes back to unpaid by its stamp, as before; #34 loses its
  -- payment's own amount.
  declare
    v_sb uuid := gen_random_uuid();
    v_u uuid; v_k uuid; v_ci uuid; v_ci2 uuid;
  begin
    v_ci  := pg_temp.cpr_inst(v_cr, 33, 1000, 1000, 'paid', v_open, null);
    v_ci2 := pg_temp.cpr_inst(v_cr, 34, 500, 700, 'paid', v_open, null);
    v_u := pg_temp.cpr_line(v_co, v_bank, v_open, 1000);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 900, null, null, 'Glavnica — Credit Example #33 (900,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 100, null, null, 'Kamata — Credit Example #33 (100,00 EUR)');
    v_k := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_k, v_ci2, 'Glavnica — Credit Example #34 (500,00 EUR)');
    update public.transactions set import_batch_id = v_sb
     where id in (v_u, v_k) or credit_payment_id = v_k
        or (company_id = v_co and note like '% — Credit Example #33 %' and deleted_at is null);
    update public.credit_installments set transaction_id = v_u where id = v_ci;
    update public.credit_installments set transaction_id = v_k where id = v_ci2;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('a statement delete still resets an unlinked payment''s instalment as before: the delete raised: %s', v_msg);
    assert (select paid_amount = 0 and status = 'outstanding' and paid_date is null and transaction_id is null
              from public.credit_installments where id = v_ci),
      format('a statement delete still resets an unlinked payment''s instalment as before: #33 %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci));
    assert (select paid_amount = 200 and status = 'outstanding' and paid_date is null and transaction_id is null
              from public.credit_installments where id = v_ci2),
      format('a statement delete still resets an unlinked payment''s instalment as before: #34 %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci2));
    assert (v_res ->> 'transactions_deleted')::int = 5
       and (v_res ->> 'installments_reopened')::int = 2
       and (v_res ->> 'payments_removed')::int = 1,
      format('a statement delete still resets an unlinked payment''s instalment as before: result %s', v_res);
    raise notice 'ok: a statement delete still resets an unlinked payment''s instalment as before';
  end;

  -- ── a statement delete treats a payment with an unlinked instalment row as unlinked ──
  -- Ruling C3: its interest row names #35 with no link, so taking the payment
  -- off its instalments could skip one. Nothing is taken off partly: #35 goes
  -- back to unpaid by its stamp, as before, and the payment's row outside the
  -- batch (on #36) is left alone, as before.
  declare
    v_sb uuid := gen_random_uuid();
    v_p uuid; v_out uuid; v_ci uuid; v_ci2 uuid; v_other uuid; v_pl uuid;
  begin
    v_ci  := pg_temp.cpr_inst(v_cr, 35, 1000, 1000, 'paid', v_open, null);
    v_ci2 := pg_temp.cpr_inst(v_cr, 36, 1000, 200, 'outstanding', null, null);
    v_p   := pg_temp.cpr_line(v_co, v_bank, v_open, 1200);
    v_pl  := pg_temp.cpr_leg(v_co, v_bank, v_open, 900, v_p, v_ci, 'Glavnica — Credit Example #35 (900,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_p, null, 'Kamata — Credit Example #35 (100,00 EUR)');
    update public.transactions set import_batch_id = v_sb where id = v_p or credit_payment_id = v_p;
    v_out := pg_temp.cpr_leg(v_co, v_bank, v_open, 200, v_p, v_ci2, 'Glavnica — Credit Example #36 (200,00 EUR)');
    v_other := pg_temp.cpr_line(v_co, v_bank, v_open - 5, 50);
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    update public.credit_installments set transaction_id = v_other where id = v_ci2;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('a statement delete treats a payment with an unlinked instalment row as unlinked: the delete raised: %s', v_msg);
    assert (select paid_amount = 0 and status = 'outstanding' and transaction_id is null
              from public.credit_installments where id = v_ci),
      format('a statement delete treats a payment with an unlinked instalment row as unlinked: #35 %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci));
    assert (select paid_amount = 200 and status = 'outstanding' and transaction_id = v_other
              from public.credit_installments where id = v_ci2),
      format('a statement delete treats a payment with an unlinked instalment row as unlinked: #36 %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci2));
    assert (select deleted_at is null from public.transactions where id = v_out)
       and (select count(*) from public.transactions where import_batch_id = v_sb and deleted_at is null) = 0,
      'a statement delete treats a payment with an unlinked instalment row as unlinked: rows';
    assert (v_res ->> 'transactions_deleted')::int = 3
       and (v_res ->> 'installments_reopened')::int = 1
       and (v_res ->> 'payments_removed')::int = 0,
      format('a statement delete treats a payment with an unlinked instalment row as unlinked: result %s', v_res);
    -- Its linked principal row, deleted with the batch, let go of #35 and
    -- kept its payment; the row outside the batch, still live, kept both.
    assert (select credit_installment_id is null and credit_payment_id = v_p from public.transactions where id = v_pl)
       and (select credit_installment_id = v_ci2 and credit_payment_id = v_p from public.transactions where id = v_out),
      'a statement delete treats a payment with an unlinked instalment row as unlinked: the deleted linked row kept its instalment link, or the live one lost it';
    raise notice 'ok: a statement delete treats a payment with an unlinked instalment row as unlinked';
  end;

  -- ── a statement delete returns the revolving lines to reprice ──
  -- Line C: a linked repayment this month and an unlinked one a month back
  -- (both in the statement) -> from the earlier month. Line D: an unlinked
  -- repayment two months back.
  declare
    v_sb uuid := gen_random_uuid();
    v_lc uuid; v_ld uuid; v_k uuid; v_u1 uuid; v_u2 uuid;
    v_m1 date := v_open - 35;
    v_m2 date := v_open - 65;
    v_want jsonb;
  begin
    insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
    values (v_co, 'Line Example C', 'Bank Example', 0, 'EUR', 'active', 'revolving') returning id into v_lc;
    insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
    values (v_co, 'Line Example D', 'Bank Example', 0, 'EUR', 'active', 'revolving') returning id into v_ld;
    insert into public.credit_movements (credit_id, moved_on, kind, amount, note)
    values (v_lc, v_open - 120, 'draw', 1000, 'Drawdown example'), (v_ld, v_open - 120, 'draw', 1000, 'Drawdown example');
    v_k  := pg_temp.cpr_line(v_co, v_bank, v_open, 100);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_k, null, 'Glavnica — Line Example C (100,00 EUR)');
    v_u1 := pg_temp.cpr_line(v_co, v_bank, v_m1, 100);
    v_u2 := pg_temp.cpr_line(v_co, v_bank, v_m2, 200);
    update public.transactions set import_batch_id = v_sb where id in (v_k, v_u1, v_u2) or credit_payment_id = v_k;
    insert into public.credit_movements (credit_id, moved_on, kind, amount, transaction_id, note) values
      (v_lc, v_open, 'repay', 100, v_k,  'Repayment example'),
      (v_lc, v_m1,   'repay', 100, v_u1, 'Repayment example'),
      (v_ld, v_m2,   'repay', 200, v_u2, 'Repayment example');
    assert (select principal_amount from public.credits where id = v_lc) = 800
       and (select principal_amount from public.credits where id = v_ld) = 800,
      'a statement delete returns the revolving lines to reprice: fixture balances';
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('a statement delete returns the revolving lines to reprice: the delete raised: %s', v_msg);
    select jsonb_agg(x order by x ->> 'credit_id') into v_want from (values
      (jsonb_build_object('credit_id', v_lc, 'from_month', to_char(v_m1, 'YYYY-MM'))),
      (jsonb_build_object('credit_id', v_ld, 'from_month', to_char(v_m2, 'YYYY-MM')))) t(x);
    assert (v_res -> 'reprice') = v_want,
      format('a statement delete returns the revolving lines to reprice: %s, expected %s', v_res -> 'reprice', v_want);
    assert (v_res ->> 'movements_deleted')::int = 3
       and not exists (select 1 from public.credit_movements where transaction_id in (v_k, v_u1, v_u2))
       and (select principal_amount from public.credits where id = v_lc) = 1000
       and (select principal_amount from public.credits where id = v_ld) = 1000,
      format('a statement delete returns the revolving lines to reprice: movements or balances, result %s', v_res);
    raise notice 'ok: a statement delete returns the revolving lines to reprice';
  end;

  -- ── deleting a row of a payment with an unlinked instalment row deletes that row alone, as before ──
  -- Ruling C3 applied to the single delete: the payment is treated as
  -- unlinked, so only the row asked for goes and only the instalments it is
  -- the stamp of go back to unpaid -- never a partial take-back.
  declare
    v_p uuid; v_l uuid; v_ci uuid;
  begin
    v_ci := pg_temp.cpr_inst(v_cr, 37, 1000, 1000, 'paid', v_open, null);
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 1000);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 900, v_p, v_ci, 'Glavnica — Credit Example #37 (900,00 EUR)');
    v_l  := pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_p, null, 'Kamata — Credit Example #37 (100,00 EUR)');
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_transaction_cascade(v_p, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('deleting a row of a payment with an unlinked instalment row deletes that row alone, as before: the delete raised: %s', v_msg);
    assert (select deleted_at is not null from public.transactions where id = v_p)
       and (select count(*) from public.transactions where credit_payment_id = v_p and deleted_at is null) = 2,
      'deleting a row of a payment with an unlinked instalment row deletes that row alone, as before: rows';
    assert (select paid_amount = 0 and status = 'outstanding' and paid_date is null and transaction_id is null
              from public.credit_installments where id = v_ci)
       and (v_res ->> 'installments_unlinked')::int = 1 and (v_res ->> 'payment_id') is null,
      format('deleting a row of a payment with an unlinked instalment row deletes that row alone, as before: %s / %s', v_res,
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci));
    -- Its unlinked interest row, deleted next, goes alone too.
    execute 'set local role authenticated';
    v_res := public.delete_transaction_cascade(v_l, null);
    execute 'reset role';
    assert (select count(*) from public.transactions where credit_payment_id = v_p and deleted_at is null) = 1
       and (v_res ->> 'installments_unlinked')::int = 0,
      format('deleting a row of a payment with an unlinked instalment row deletes that row alone, as before: interest row %s', v_res);
    raise notice 'ok: deleting a row of a payment with an unlinked instalment row deletes that row alone, as before';
  end;

  -- ── a linked row of a payment treated as unlinked, deleted alone, lets go of its instalment ──
  -- Ruling C3: the interest row names #60 with no link, so deleting the
  -- linked principal row takes the old path (that row alone). Its
  -- instalment link goes with it; its payment link stays.
  declare
    v_p uuid; v_pl uuid; v_ci uuid;
  begin
    v_ci := pg_temp.cpr_inst(v_cr, 60, 1000, 1000, 'paid', v_open, null);
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 1000);
    v_pl := pg_temp.cpr_leg(v_co, v_bank, v_open, 900, v_p, v_ci, 'Glavnica — Credit Example #60 (900,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_p, null, 'Kamata — Credit Example #60 (100,00 EUR)');
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_transaction_cascade(v_pl, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('a linked row of a payment treated as unlinked, deleted alone, lets go of its instalment: the delete raised: %s', v_msg);
    assert (v_res ->> 'payment_id') is null
       and (select deleted_at is not null and credit_installment_id is null and credit_payment_id = v_p
              from public.transactions where id = v_pl)
       and (select count(*) from public.transactions where (id = v_p or credit_payment_id = v_p) and deleted_at is null) = 2,
      format('a linked row of a payment treated as unlinked, deleted alone, lets go of its instalment: %s / %s', v_res,
             (select row_to_json(t) from (select id, deleted_at, credit_payment_id, credit_installment_id
                                             from public.transactions where id = v_pl) t));
    raise notice 'ok: a linked row of a payment treated as unlinked, deleted alone, lets go of its instalment';
  end;

  -- ── the instalment of a removed payment can be deleted after its month is closed ──
  -- What a revolving schedule rewritten, or a credit deleted, does: delete
  -- an instalment a removed payment's rows had named. The rows let go of it
  -- when they were deleted, so no deleted row in the closed month is written.
  declare
    v_m  date := (date_trunc('month', current_date) - interval '7 months')::date + 2;
    v_p  uuid; v_l uuid; v_ci uuid;
  begin
    v_ci := pg_temp.cpr_inst(v_cr, 61, 1000, 1000, 'paid', v_m, null);
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_m, 1000);
    v_l  := pg_temp.cpr_leg(v_co, v_bank, v_m, 1000, v_p, v_ci, 'Glavnica — Credit Example #61 (1.000,00 EUR)');
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.remove_credit_payment(v_p);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('the instalment of a removed payment can be deleted after its month is closed: the removal raised: %s', v_msg);
    insert into public.closed_periods (company_id, period) values (v_co, date_trunc('month', v_m)::date);
    assert coalesce((select enabled from public.feature_flags where name = 'period_lock'), true),
      'the instalment of a removed payment can be deleted after its month is closed: the period lock is off in this database';
    v_msg := null;
    begin
      delete from public.credit_installments where id = v_ci;
    exception when others then
      get stacked diagnostics v_msg = message_text;
    end;
    assert v_msg is null and not exists (select 1 from public.credit_installments where id = v_ci),
      format('the instalment of a removed payment can be deleted after its month is closed: the delete was refused: %s', v_msg);
    assert (select deleted_at is not null and credit_payment_id = v_p from public.transactions where id = v_l),
      'the instalment of a removed payment can be deleted after its month is closed: the removed row lost its payment';
    delete from public.closed_periods where company_id = v_co and period = date_trunc('month', v_m)::date;
    raise notice 'ok: the instalment of a removed payment can be deleted after its month is closed';
  end;

  -- ── a statement whose payment has a row in a closed month outside the batch is refused by name ──
  declare
    v_sb uuid := gen_random_uuid();
    v_p uuid; v_ci uuid;
  begin
    v_ci := pg_temp.cpr_inst(v_cr, 38, 1000, 1000, 'paid', v_open, null);
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 1000);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 900, v_p, v_ci, 'Glavnica — Credit Example #38 (900,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_closed, 100, v_p, v_ci, 'Kamata — Credit Example #38 (100,00 EUR)');
    update public.transactions set import_batch_id = v_sb where id = v_p or (credit_payment_id = v_p and transaction_date = v_open);
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    insert into public.closed_periods (company_id, period) values (v_co, v_closed);
    select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, import_hash), ';' order by id)
                             from public.transactions where id = v_p or credit_payment_id = v_p),
                     (select concat_ws(',', paid_amount, status, paid_date, transaction_id) from public.credit_installments where id = v_ci))
      into v_was;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      perform public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
    end;
    execute 'reset role';
    assert v_msg = format('Ništa nije obrisano: izvod ima stavke u zaključanom periodu %s — otključajte %s u Podešavanjima → Zaključani periodi, pa ponovo obrišite izvod.',
                          to_char(v_closed, 'YYYY-MM'), to_char(v_closed, 'YYYY-MM')),
      format('a statement whose payment has a row in a closed month outside the batch is refused by name: %s', coalesce(v_msg, 'no error'));
    select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, import_hash), ';' order by id)
                             from public.transactions where id = v_p or credit_payment_id = v_p),
                     (select concat_ws(',', paid_amount, status, paid_date, transaction_id) from public.credit_installments where id = v_ci))
      into v_now;
    assert v_now = v_was, format('a statement whose payment has a row in a closed month outside the batch is refused by name: something changed: %s -> %s', v_was, v_now);
    delete from public.closed_periods where company_id = v_co;
    raise notice 'ok: a statement whose payment has a row in a closed month outside the batch is refused by name';
  end;

  -- ── a linked and a C3 payment of one statement on one instalment: the C3 reset leaves it at 0 (ruling C3) ──
  -- Ruling T2d. #40 was paid by PL (linked, 600) and PC (300 linked + an
  -- interest row naming #40 with no link), both in one statement; PL is the
  -- stamp. PL's take-back leaves 400 and names PC the payer that remains;
  -- PC is treated as unlinked, so its stamp is reset by today's rule and #40
  -- ends at 0. Accepted under C3: pinned, not a fix.
  declare
    v_sb uuid := gen_random_uuid();
    v_pl uuid; v_pc uuid; v_ci uuid;
  begin
    v_ci := pg_temp.cpr_inst(v_cr, 40, 1000, 1000, 'paid', v_open, null);
    v_pl := pg_temp.cpr_line(v_co, v_bank, v_open, 600);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 600, v_pl, v_ci, 'Glavnica — Credit Example #40 (600,00 EUR)');
    v_pc := pg_temp.cpr_line(v_co, v_bank, v_open, 400);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 300, v_pc, v_ci, 'Glavnica — Credit Example #40 (300,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 100, v_pc, null, 'Kamata — Credit Example #40 (100,00 EUR)');
    update public.transactions set import_batch_id = v_sb
     where id in (v_pl, v_pc) or credit_payment_id in (v_pl, v_pc);
    update public.credit_installments set transaction_id = v_pl where id = v_ci;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('a linked and a C3 payment of one statement on one instalment: the delete raised: %s', v_msg);
    assert (select paid_amount = 0 and status = 'outstanding' and paid_date is null and transaction_id is null
              from public.credit_installments where id = v_ci),
      format('a linked and a C3 payment of one statement on one instalment: the C3 reset did not leave #40 at 0: %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci));
    assert (v_res ->> 'payments_removed')::int = 1
       and (v_res ->> 'transactions_deleted')::int = 5
       and (v_res ->> 'installments_reopened')::int = 1,
      format('a linked and a C3 payment of one statement on one instalment: result %s', v_res);
    raise notice 'ok: a linked and a C3 payment of one statement on one instalment: the C3 reset leaves it at 0 (ruling C3)';
  end;

  -- ── a single delete counts only instalments it took from paid to outstanding ──
  -- Ruling T2e. P paid 200 of #45 (still covered by Q's 1000 after), is the
  -- stamp of #46 which another payer paid (only restamped), and paid all of
  -- #47 (paid -> outstanding). Only #47 counts. An unlinked line that is the
  -- stamp of #48, outstanding at 300, resets it and counts nothing.
  declare
    v_p uuid; v_q uuid; v_q2 uuid; v_u uuid;
    v_i45 uuid; v_i46 uuid; v_i47 uuid; v_i48 uuid;
  begin
    v_i45 := pg_temp.cpr_inst(v_cr, 45, 1000, 1200, 'paid', v_open, null);
    v_i46 := pg_temp.cpr_inst(v_cr, 46, 500, 500, 'paid', v_open, null);
    v_i47 := pg_temp.cpr_inst(v_cr, 47, 500, 500, 'paid', v_open, null);
    v_i48 := pg_temp.cpr_inst(v_cr, 48, 500, 300, 'outstanding', null, null);
    v_q  := pg_temp.cpr_line(v_co, v_bank, v_open - 5, 1000);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open - 5, 1000, v_q, v_i45, 'Glavnica — Credit Example #45 (1.000,00 EUR)');
    v_q2 := pg_temp.cpr_line(v_co, v_bank, v_open - 5, 500);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open - 5, 500, v_q2, v_i46, 'Glavnica — Credit Example #46 (500,00 EUR)');
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 700);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 200, v_p, v_i45, 'Glavnica — Credit Example #45 (200,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_p, v_i47, 'Glavnica — Credit Example #47 (500,00 EUR)');
    update public.credit_installments set transaction_id = v_p where id in (v_i45, v_i46, v_i47);
    v_u  := pg_temp.cpr_line(v_co, v_bank, v_open, 300);
    update public.credit_installments set transaction_id = v_u where id = v_i48;
    execute 'set local role authenticated';
    v_res := public.delete_transaction_cascade(v_p, null);
    execute 'reset role';
    assert (select status = 'paid' and paid_amount = 1000 and transaction_id = v_q from public.credit_installments where id = v_i45)
       and (select status = 'paid' and transaction_id = v_q2 from public.credit_installments where id = v_i46)
       and (select status = 'outstanding' and paid_amount = 0 from public.credit_installments where id = v_i47),
      'a single delete counts only instalments it took from paid to outstanding: fixture outcome';
    assert (v_res ->> 'installments_unlinked')::int = 1,
      format('a single delete counts only instalments it took from paid to outstanding: linked %s', v_res);
    execute 'set local role authenticated';
    v_res := public.delete_transaction_cascade(v_u, null);
    execute 'reset role';
    assert (select status = 'outstanding' and paid_amount = 0 and transaction_id is null from public.credit_installments where id = v_i48)
       and (v_res ->> 'installments_unlinked')::int = 0,
      format('a single delete counts only instalments it took from paid to outstanding: unlinked %s', v_res);
    raise notice 'ok: a single delete counts only instalments it took from paid to outstanding';
  end;

  -- ── a statement delete counts only instalments it took from paid to outstanding ──
  -- Ruling T2e, the statement: P (linked) paid 200 of #50 (still covered by
  -- Q) and is the stamp of #51 (only restamped); U1 (unlinked) is the stamp of
  -- #52, outstanding at 300; U2 (unlinked) is the stamp of #53, paid. Only
  -- #53 counts.
  declare
    v_sb uuid := gen_random_uuid();
    v_p uuid; v_q uuid; v_q2 uuid; v_u1 uuid; v_u2 uuid;
    v_i50 uuid; v_i51 uuid; v_i52 uuid; v_i53 uuid;
  begin
    v_i50 := pg_temp.cpr_inst(v_cr, 50, 1000, 1200, 'paid', v_open, null);
    v_i51 := pg_temp.cpr_inst(v_cr, 51, 500, 500, 'paid', v_open, null);
    v_i52 := pg_temp.cpr_inst(v_cr, 52, 500, 300, 'outstanding', null, null);
    v_i53 := pg_temp.cpr_inst(v_cr, 53, 500, 500, 'paid', v_open, null);
    v_q  := pg_temp.cpr_line(v_co, v_bank, v_open - 5, 1000);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open - 5, 1000, v_q, v_i50, 'Glavnica — Credit Example #50 (1.000,00 EUR)');
    v_q2 := pg_temp.cpr_line(v_co, v_bank, v_open - 5, 500);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open - 5, 500, v_q2, v_i51, 'Glavnica — Credit Example #51 (500,00 EUR)');
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 200);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 200, v_p, v_i50, 'Glavnica — Credit Example #50 (200,00 EUR)');
    v_u1 := pg_temp.cpr_line(v_co, v_bank, v_open, 300);
    v_u2 := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
    update public.transactions set import_batch_id = v_sb where id in (v_p, v_u1, v_u2) or credit_payment_id = v_p;
    update public.credit_installments set transaction_id = v_p  where id in (v_i50, v_i51);
    update public.credit_installments set transaction_id = v_u1 where id = v_i52;
    update public.credit_installments set transaction_id = v_u2 where id = v_i53;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('a statement delete counts only instalments it took from paid to outstanding: the delete raised: %s', v_msg);
    assert (select status = 'paid' and paid_amount = 1000 and transaction_id = v_q from public.credit_installments where id = v_i50)
       and (select status = 'paid' and transaction_id = v_q2 from public.credit_installments where id = v_i51)
       and (select status = 'outstanding' and paid_amount = 0 from public.credit_installments where id = v_i52)
       and (select status = 'outstanding' and paid_amount = 0 from public.credit_installments where id = v_i53),
      'a statement delete counts only instalments it took from paid to outstanding: fixture outcome';
    assert (v_res ->> 'installments_reopened')::int = 1 and (v_res ->> 'payments_removed')::int = 1,
      format('a statement delete counts only instalments it took from paid to outstanding: %s', v_res);
    raise notice 'ok: a statement delete counts only instalments it took from paid to outstanding';
  end;

  -- ── a single delete is refused when its payment has a row in a company out of reach ──
  -- The real has_company_access lets every administrator and owner through,
  -- so the gate cannot be reached with real people. For this case only it is
  -- replaced by one that also refuses Company Example B, and put back after.
  declare
    v_def text; v_p uuid; v_ci uuid; v_state text;
  begin
    v_def := pg_get_functiondef('public.has_company_access(uuid)'::regprocedure);
    v_ci := pg_temp.cpr_inst(v_cr, 54, 500, 500, 'paid', v_open, null);
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
    perform pg_temp.cpr_leg(v_co2, v_bank, v_open, 500, v_p, v_ci, 'Glavnica — Credit Example #54 (500,00 EUR)');
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    execute $f$
      create or replace function public.has_company_access(p_company_id uuid)
      returns boolean language sql stable security definer set search_path = public, pg_temp as $b$
        select p_company_id is distinct from 'c0000000-0000-4000-8000-00000000d202'::uuid
           and exists (select 1 from public.profiles where id = auth.uid()
                        and (role in ('administrator','owner') or p_company_id::text = any(company_access)))
      $b$ $f$;
    select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, import_hash), ';' order by id)
                             from public.transactions where id = v_p or credit_payment_id = v_p),
                     (select concat_ws(',', paid_amount, status, paid_date, transaction_id) from public.credit_installments where id = v_ci))
      into v_was;
    v_msg := null; v_state := null;
    execute 'set local role authenticated';
    begin
      perform public.delete_transaction_cascade(v_p, null);
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    end;
    execute 'reset role';
    execute v_def;
    assert v_state = '42501' and v_msg = 'Nemate pristup toj firmi.',
      format('a single delete is refused when its payment has a row in a company out of reach: [%s] %s', coalesce(v_state, 'no error'), v_msg);
    select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, import_hash), ';' order by id)
                             from public.transactions where id = v_p or credit_payment_id = v_p),
                     (select concat_ws(',', paid_amount, status, paid_date, transaction_id) from public.credit_installments where id = v_ci))
      into v_now;
    assert v_now = v_was, format('a single delete is refused when its payment has a row in a company out of reach: something changed: %s -> %s', v_was, v_now);
    raise notice 'ok: a single delete is refused when its payment has a row in a company out of reach';
  end;

  -- ── a statement delete is refused when a payment of it has a row in a company out of reach ──
  -- The same stand-in. The statement holds the bank line; the leg, outside
  -- it, is in Company Example B.
  declare
    v_def text; v_sb uuid := gen_random_uuid(); v_p uuid; v_ci uuid; v_state text;
  begin
    v_def := pg_get_functiondef('public.has_company_access(uuid)'::regprocedure);
    v_ci := pg_temp.cpr_inst(v_cr, 55, 500, 500, 'paid', v_open, null);
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 500, 'hash-example-55');
    perform pg_temp.cpr_leg(v_co2, v_bank, v_open, 500, v_p, v_ci, 'Glavnica — Credit Example #55 (500,00 EUR)');
    update public.transactions set import_batch_id = v_sb where id = v_p;
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    execute $f$
      create or replace function public.has_company_access(p_company_id uuid)
      returns boolean language sql stable security definer set search_path = public, pg_temp as $b$
        select p_company_id is distinct from 'c0000000-0000-4000-8000-00000000d202'::uuid
           and exists (select 1 from public.profiles where id = auth.uid()
                        and (role in ('administrator','owner') or p_company_id::text = any(company_access)))
      $b$ $f$;
    select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, import_hash), ';' order by id)
                             from public.transactions where id = v_p or credit_payment_id = v_p),
                     (select concat_ws(',', paid_amount, status, paid_date, transaction_id) from public.credit_installments where id = v_ci))
      into v_was;
    v_msg := null; v_state := null;
    execute 'set local role authenticated';
    begin
      perform public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    end;
    execute 'reset role';
    execute v_def;
    assert v_state = '42501' and v_msg = 'Nemate pristup toj firmi.',
      format('a statement delete is refused when a payment of it has a row in a company out of reach: [%s] %s', coalesce(v_state, 'no error'), v_msg);
    select concat_ws('|', (select string_agg(concat_ws(',', id, deleted_at, import_hash), ';' order by id)
                             from public.transactions where id = v_p or credit_payment_id = v_p),
                     (select concat_ws(',', paid_amount, status, paid_date, transaction_id) from public.credit_installments where id = v_ci))
      into v_now;
    assert v_now = v_was, format('a statement delete is refused when a payment of it has a row in a company out of reach: something changed: %s -> %s', v_was, v_now);
    raise notice 'ok: a statement delete is refused when a payment of it has a row in a company out of reach';
  end;

  -- ── FlowBase: the single delete asks the role bar before any row is read ──
  -- An assistant and a manager meet the Serbian role refusal on a linked
  -- payment and on an unlinked row alike; nothing changes.
  declare
    v_p uuid; v_u uuid; v_ci uuid; v_who uuid; v_row uuid; v_state text;
  begin
    v_ci := pg_temp.cpr_inst(v_cr, 56, 500, 500, 'paid', v_open, null);
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 500);
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 500, v_p, v_ci, 'Glavnica — Credit Example #56 (500,00 EUR)');
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    v_u  := pg_temp.cpr_line(v_co, v_bank, v_open, 70);
    foreach v_who in array array[v_asst, v_mgr] loop
      foreach v_row in array array[v_p, v_u] loop
        perform pg_temp.cpr_as(v_who);
        v_msg := null; v_state := null;
        execute 'set local role authenticated';
        begin
          perform public.delete_transaction_cascade(v_row, null);
        exception when others then
          get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
        end;
        execute 'reset role';
        assert v_state = '42501' and v_msg = 'Samo administrator ili vlasnik može da obriše transakciju.',
          format('FlowBase: the single delete asks the role bar before any row is read: [%s] %s', coalesce(v_state, 'no error'), v_msg);
      end loop;
    end loop;
    perform pg_temp.cpr_as(v_admin);
    assert (select count(*) from public.transactions where id in (v_p, v_u) or credit_payment_id = v_p) = 3
       and not exists (select 1 from public.transactions where (id in (v_p, v_u) or credit_payment_id = v_p) and deleted_at is not null)
       and (select paid_amount = 500 and status = 'paid' from public.credit_installments where id = v_ci),
      'FlowBase: the single delete asks the role bar before any row is read: something changed';
    raise notice 'ok: FlowBase: the single delete asks the role bar before any row is read';
  end;

  -- ── FlowBase: a statement delete takes its linked payment and its statement lines ──
  -- The statement holds a linked payment (its bank line booked from a
  -- statement line) and the line itself: the payment goes whole, the line
  -- goes, and every key of 20261130150000 is still returned.
  declare
    v_sb uuid := gen_random_uuid();
    v_acc uuid; v_sl uuid; v_p uuid; v_ci uuid;
  begin
    insert into public.company_bank_accounts (company_id, bank_id, bank_name, account_number, currency)
    values (v_co, v_bank, 'Bank Example', '105-0000000000057-57', 'EUR') returning id into v_acc;
    insert into public.statement_lines (company_id, company_account_id, import_batch_id, statement_date, amount, dedup_key)
    values (v_co, v_acc, v_sb, v_open, -500, 'cpr-57') returning id into v_sl;
    v_ci := pg_temp.cpr_inst(v_cr, 57, 500, 500, 'paid', v_open, null);
    v_p  := pg_temp.cpr_line(v_co, v_bank, v_open, 500, 'hash-example-57');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 450, v_p, v_ci, 'Glavnica — Credit Example #57 (450,00 EUR)');
    perform pg_temp.cpr_leg(v_co, v_bank, v_open, 50, v_p, v_ci, 'Kamata — Credit Example #57 (50,00 EUR) | stavka izvoda: Rata #57');
    update public.transactions set import_batch_id = v_sb where id = v_p or credit_payment_id = v_p;
    update public.transactions set statement_line_id = v_sl where id = v_p;
    update public.credit_installments set transaction_id = v_p where id = v_ci;
    v_msg := null;
    execute 'set local role authenticated';
    begin
      v_res := public.delete_statement_cascade(v_sb::text, null);
    exception when others then
      get stacked diagnostics v_msg = message_text;
      v_res := null;
    end;
    execute 'reset role';
    assert v_res is not null, format('FlowBase: a statement delete takes its linked payment and its statement lines: the delete raised: %s', v_msg);
    assert (select paid_amount = 0 and status = 'outstanding' and paid_date is null and transaction_id is null
              from public.credit_installments where id = v_ci),
      format('FlowBase: a statement delete takes its linked payment and its statement lines: %s',
             (select row_to_json(i) from public.credit_installments i where i.id = v_ci));
    assert not exists (select 1 from public.statement_lines where id = v_sl)
       and (select count(*) from public.transactions where (id = v_p or credit_payment_id = v_p) and deleted_at is null) = 0,
      'FlowBase: a statement delete takes its linked payment and its statement lines: a row or the line stayed';
    assert (v_res ->> 'payments_removed')::int = 1
       and (v_res ->> 'transactions_deleted')::int = 3
       and (v_res ->> 'installments_reopened')::int = 1
       and (v_res ->> 'statement_lines_removed')::int = 1
       and (v_res ->> 'statement_lines_kept')::int = 0
       and (v_res ->> 'bank_balances_removed')::int = 0
       and (v_res -> 'reprice') = '[]'::jsonb,
      format('FlowBase: a statement delete takes its linked payment and its statement lines: result %s', v_res);
    raise notice 'ok: FlowBase: a statement delete takes its linked payment and its statement lines';
  end;

  perform pg_temp.cpr_as(null);
  raise notice 'ALL TESTS PASSED';
end $$;
