-- Tests for 20261209110000_stare_otplate_kredita_dobijaju_veze.sql (the
-- backfill) and its dry run,
-- docs/superpowers/sql/2026-12-09-credit-payment-links-dry-run.sql.
--
-- FlowBase's port of Mintflow's credit_payment_backfill_test.sql, same seed
-- and same expected counts. The legs' notes are FlowBase's creditNote shape
-- (`Glavnica|Kamata — {kredit} #n (iznos)`, the bank's wording after
-- ` | stavka izvoda: `); four rows keep the shape written before 2026-10-08
-- (`Principal|Interest — ...`, ` | bank line: `), one of them the second
-- save of a duplicated pair whose first save reads `Glavnica`. One credit's
-- currency is written ' eur' (free text: a leg in EUR is in its currency),
-- and one credit's name carries a Serbian letter. The period_lock flag row
-- is absent on the first run, false on the second and true on the third.
--
-- The backfill must run AFTER the old rows are seeded, so this file seeds,
-- runs the dry run, then the backfill, then asserts. Run it from the
-- repository root, on a database with 20261209090000 and 20261209100000, in
-- ONE transaction that is rolled back, with `backfill` naming a copy of the
-- migration whose `begin;` and `commit;` lines are stripped (a path without
-- spaces):
--   sed '/^begin;$/d; /^commit;$/d' supabase/migrations/20261209110000_*.sql > /tmp/backfill.sql
--   printf 'begin;\n\i supabase/tests/credit_payment_backfill_test.sql\nrollback;\n' > /tmp/run.sql
--   psql -v ON_ERROR_STOP=1 -v backfill=/tmp/backfill.sql -f /tmp/run.sql
-- Fixtures only, all invented (companies "Company Example" and "Company
-- Example B", "Bank Example", "Partner Example", credits named Credit
-- Example..., revolving lines named Line Example..., round numbers), always
-- rolled back. Ends with ALL TESTS PASSED.

\set ON_ERROR_STOP on

create temporary table _cpbt_id (key text primary key, id uuid not null);

create or replace function pg_temp.cpbt(p_key text) returns uuid language sql stable as $$
  select id from _cpbt_id where key = p_key
$$;

-- A bank line: the money that left the account, no P&L.
create or replace function pg_temp.cpbt_line(p_key text, p_co uuid, p_bank uuid, p_partner uuid, p_date date,
                                             p_stmt text, p_batch uuid, p_amount numeric, p_created timestamptz)
returns uuid language sql as $$
  with t as (
    insert into public.transactions (company_id, bank_id, partner_id, transaction_date, statement_number,
                                     import_batch_id, type, currency, amount, pl_impact, note, created_at)
    values (p_co, p_bank, p_partner, p_date, p_stmt, p_batch, 'credit_payment', 'EUR', p_amount, false,
            'Bank wording', p_created)
    returning id)
  insert into _cpbt_id select p_key, t.id from t returning id
$$;

-- A principal or interest row written before the links existed.
create or replace function pg_temp.cpbt_leg(p_key text, p_co uuid, p_bank uuid, p_partner uuid, p_date date,
                                            p_stmt text, p_batch uuid, p_amount numeric, p_note text,
                                            p_created timestamptz)
returns uuid language sql as $$
  with t as (
    insert into public.transactions (company_id, bank_id, partner_id, transaction_date, statement_number,
                                     import_batch_id, type, tx_subtype, currency, amount, pl_impact, note, created_at)
    values (p_co, p_bank, p_partner, p_date, p_stmt, p_batch, 'credit_payment', 'expense', 'EUR', p_amount, true,
            p_note, p_created)
    returning id)
  insert into _cpbt_id select p_key, t.id from t returning id
$$;

-- An instalment, with what it received and its last-payer stamp.
create or replace function pg_temp.cpbt_inst(p_key text, p_credit uuid, p_no int, p_total numeric, p_paid numeric,
                                             p_status text, p_stamp uuid)
returns uuid language sql as $$
  with i as (
    insert into public.credit_installments (credit_id, installment_no, due_date, principal_amount, interest_amount,
                                            total_amount, paid_amount, status, transaction_id)
    values (p_credit, p_no, date '2026-01-01', p_total * 0.9, p_total * 0.1, p_total, p_paid, p_status, p_stamp)
    returning id)
  insert into _cpbt_id select p_key, i.id from i returning id
$$;

-- ==== SEED BEGIN
do $$
declare
  v_co   uuid := 'c0000000-0000-4000-8000-00000000d401';
  v_co2  uuid := 'c0000000-0000-4000-8000-00000000d402';
  v_bk   uuid;
  v_pt   uuid;
  v_pt2  uuid;
  v_ce   uuid;  v_ce2 uuid;  v_ceb uuid;  v_ced1 uuid;  v_ced2 uuid;  v_cer uuid;  v_cb uuid;  v_ceu uuid;
  v_t    timestamptz := timestamptz '2026-06-01 08:00:00+00';
  v_k    uuid;
  v_x    timestamptz;
begin
  -- FlowBase: the period_lock flag row may be absent (absent reads as ON);
  -- the first run meets it absent and must leave it absent.
  delete from public.feature_flags where name = 'period_lock';
  insert into public.companies (id, name) values (v_co, 'Company Example'), (v_co2, 'Company Example B');
  insert into public.banks (name) values ('Bank Example') returning id into v_bk;
  insert into public.partners (name) values ('Partner Example') returning id into v_pt;
  insert into public.partners (name) values ('Partner Example B') returning id into v_pt2;
  insert into _cpbt_id values ('bank', v_bk);

  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example', 'Bank Example', 10000, 'EUR', 'active', 'annuity') returning id into v_ce;
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example 2', 'Bank Example', 1000, ' eur', 'active', 'annuity') returning id into v_ce2;
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example (Č)', 'Bank Example', 1000, 'EUR', 'active', 'annuity') returning id into v_ceb;
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example D', 'Bank Example', 1000, 'EUR', 'active', 'annuity') returning id into v_ced1;
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example D', 'Bank Example', 1000, 'EUR', 'active', 'annuity') returning id into v_ced2;
  -- Renamed after its payments were posted as "Credit Example Old".
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example R', 'Bank Example', 1000, 'EUR', 'active', 'annuity') returning id into v_cer;
  -- A credit in dollars.
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Credit Example U', 'Bank Example', 1000, 'USD', 'active', 'annuity') returning id into v_ceu;
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Line Example', 'Bank Example', 0, 'EUR', 'active', 'revolving');
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co, 'Line Example #3', 'Bank Example', 0, 'EUR', 'active', 'revolving');
  -- The other company has a credit of the same name.
  insert into public.credits (company_id, name, bank, principal_amount, currency, status, kind)
  values (v_co2, 'Credit Example', 'Bank Example', 1000, 'EUR', 'active', 'annuity') returning id into v_cb;

  -- ── shape 1, statement since batches: bank line + legs with its batch; a
  --    closed month; one batch with two lines on one day; a deleted leg ──
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B1', v_co, v_bk, v_pt, date '2026-03-10', 'S-1', v_k, 1000, v_t);
  perform pg_temp.cpbt_leg('L1p', v_co, v_bk, v_pt, date '2026-03-10', 'S-1', v_k, 900,
                           'Principal — Credit Example #1 (€900.00) | bank line: Bank wording', v_t + interval '1 second');
  perform pg_temp.cpbt_leg('L1i', v_co, v_bk, v_pt, date '2026-03-10', 'S-1', v_k, 100,
                           'Kamata — Credit Example #1 (100,00 EUR)', v_t + interval '2 seconds');
  perform pg_temp.cpbt_leg('Z1', v_co, v_bk, v_pt, date '2026-03-10', 'S-1', v_k, 100,
                           'Kamata — Credit Example #1 (100,00 EUR)', v_t + interval '3 seconds');
  update public.transactions set deleted_at = v_t where id = pg_temp.cpbt('Z1');
  perform pg_temp.cpbt_inst('CE1', v_ce, 1, 1000, 1000, 'paid', pg_temp.cpbt('B1'));

  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B1b1', v_co, v_bk, v_pt, date '2026-03-20', 'S-1b', v_k, 500, v_t + interval '1 hour');
  perform pg_temp.cpbt_line('B1b2', v_co, v_bk, v_pt, date '2026-03-20', 'S-1b', v_k, 500, v_t + interval '1 hour 1 second');
  perform pg_temp.cpbt_leg('L1b', v_co, v_bk, v_pt, date '2026-03-20', 'S-1b', v_k, 500,
                           'Glavnica — Credit Example #14 (500,00 EUR)', v_t + interval '1 hour 2 seconds');
  perform pg_temp.cpbt_inst('CE14', v_ce, 14, 500, 500, 'paid', pg_temp.cpbt('B1b1'));
  -- The same, but the instalment's stamp names a line of another payment
  -- (B4a, never linked: two candidates). Not B1: B1's legs pay #1, so a
  -- stamp of B1 on #18, which holds money, would keep B1 out (ruling I1).
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B1c1', v_co, v_bk, v_pt, date '2026-03-21', 'S-1c', v_k, 500, v_t + interval '1 hour 30 minutes');
  perform pg_temp.cpbt_line('B1c2', v_co, v_bk, v_pt, date '2026-03-21', 'S-1c', v_k, 500, v_t + interval '1 hour 30 minutes 1 second');
  perform pg_temp.cpbt_leg('L1c', v_co, v_bk, v_pt, date '2026-03-21', 'S-1c', v_k, 500,
                           'Glavnica — Credit Example #18 (500,00 EUR)', v_t + interval '1 hour 30 minutes 2 seconds');
  perform pg_temp.cpbt_inst('CE18', v_ce, 18, 500, 500, 'paid', null);

  -- ── shape 7, a revolving repayment from Bulk import: bank line + one
  --    principal leg with its batch, no #n ──
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B7', v_co, v_bk, v_pt, date '2026-03-25', 'S-7', v_k, 500, v_t + interval '2 hours');
  perform pg_temp.cpbt_leg('L7', v_co, v_bk, v_pt, date '2026-03-25', 'S-7', v_k, 500,
                           'Glavnica — Line Example (500,00 EUR)', v_t + interval '2 hours 1 second');
  -- FlowBase: the same from a statement, of a line renamed since, with the
  -- bank's wording after ' | stavka izvoda: ' carrying a '#': the note is
  -- cut before the wording, so it reads as no instalment row.
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B7b', v_co, v_bk, v_pt, date '2026-03-26', 'S-7b', v_k, 250, v_t + interval '2 hours 30 minutes');
  perform pg_temp.cpbt_leg('L7b', v_co, v_bk, v_pt, date '2026-03-26', 'S-7b', v_k, 250,
                           'Glavnica — Line Example Old (250,00 EUR) | stavka izvoda: Nalog #12', v_t + interval '2 hours 30 minutes 1 second');

  -- ── a payment the new code wrote (already linked), and an old leg of the
  --    same batch ──
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B16', v_co, v_bk, v_pt, date '2026-05-28', 'S-16', v_k, 1000, v_t + interval '3 hours');
  perform pg_temp.cpbt_inst('CE16', v_ce, 16, 1000, 1000, 'paid', pg_temp.cpbt('B16'));
  perform pg_temp.cpbt_leg('Q1', v_co, v_bk, v_pt, date '2026-05-28', 'S-16', v_k, 900,
                           'Glavnica — Credit Example #16 (900,00 EUR)', v_t + interval '3 hours 1 second');
  update public.transactions set credit_payment_id = pg_temp.cpbt('B16'), credit_installment_id = pg_temp.cpbt('CE16')
   where id = pg_temp.cpbt('Q1');
  perform pg_temp.cpbt_leg('Q2', v_co, v_bk, v_pt, date '2026-05-28', 'S-16', v_k, 100,
                           'Kamata — Credit Example #16 (100,00 EUR)', v_t + interval '3 hours 2 seconds');

  -- ── shape 2, statement before batches: legs without a batch; one line ──
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B2', v_co, v_bk, v_pt, date '2026-04-05', 'S-2', v_k, 1000, v_t + interval '4 hours');
  perform pg_temp.cpbt_leg('L2p', v_co, v_bk, v_pt, date '2026-04-05', 'S-2', null, 900,
                           'Glavnica — Credit Example #2 (900,00 EUR)', v_t + interval '4 hours 1 second');
  perform pg_temp.cpbt_leg('L2i', v_co, v_bk, v_pt, date '2026-04-05', 'S-2', null, 100,
                           'Kamata — Credit Example #2 (100,00 EUR)', v_t + interval '4 hours 2 seconds');
  perform pg_temp.cpbt_inst('CE2', v_ce, 2, 1000, 1000, 'paid', null);
  -- A statement line with no partner: two empty partners are the same.
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B2n', v_co, v_bk, null, date '2026-04-06', 'S-2n', v_k, 900, v_t + interval '4 hours 30 minutes');
  perform pg_temp.cpbt_leg('L2n', v_co, v_bk, null, date '2026-04-06', 'S-2n', null, 900,
                           'Glavnica — Credit Example #17 (900,00 EUR)', v_t + interval '4 hours 30 minutes 1 second');
  perform pg_temp.cpbt_inst('CE17', v_ce, 17, 900, 900, 'paid', null);
  -- Two more bank lines on B2's day: another statement, and another partner.
  perform pg_temp.cpbt_line('B2x', v_co, v_bk, v_pt, date '2026-04-05', 'S-2x', v_k, 1000, v_t + interval '4 hours 3 seconds');
  perform pg_temp.cpbt_line('B2y', v_co, v_bk, v_pt2, date '2026-04-05', 'S-2', v_k, 1000, v_t + interval '4 hours 4 seconds');

  -- ── shape 5, the dialog "door" on a posted row: the row + one leg ──
  perform pg_temp.cpbt_line('B5', v_co, v_bk, v_pt, date '2026-04-08', 'S-5', null, 300, v_t + interval '5 hours');
  perform pg_temp.cpbt_leg('L5', v_co, v_bk, v_pt, date '2026-04-08', 'S-5', null, 300,
                           'Glavnica — Line Example (300,00 EUR)', v_t + interval '5 hours 1 second');

  -- ── shape 3, statement before 2026-09-16: full-instalment legs, the
  --    instalment paid by status with no paid_amount ──
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B3', v_co, v_bk, v_pt, date '2026-04-10', 'S-3', v_k, 1000, v_t + interval '6 hours');
  perform pg_temp.cpbt_leg('L3p', v_co, v_bk, v_pt, date '2026-04-10', 'S-3', null, 900,
                           'Principal — Credit Example #3 | bank line: Bank wording', v_t + interval '6 hours 1 second');
  perform pg_temp.cpbt_leg('L3i', v_co, v_bk, v_pt, date '2026-04-10', 'S-3', null, 100,
                           'Interest — Credit Example #3 | bank line: Bank wording', v_t + interval '6 hours 2 seconds');
  perform pg_temp.cpbt_inst('CE3', v_ce, 3, 1000, null, 'paid', null);

  -- ── shape 2, two bank lines fit: the stamp decides, or nothing does ──
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B4a', v_co, v_bk, v_pt, date '2026-04-15', 'S-4', v_k, 1000, v_t + interval '7 hours');
  perform pg_temp.cpbt_line('B4b', v_co, v_bk, v_pt, date '2026-04-15', 'S-4', v_k, 1000, v_t + interval '7 hours 1 second');
  perform pg_temp.cpbt_leg('L4p', v_co, v_bk, v_pt, date '2026-04-15', 'S-4', null, 900,
                           'Glavnica — Credit Example #4 (900,00 EUR)', v_t + interval '7 hours 2 seconds');
  perform pg_temp.cpbt_leg('L4i', v_co, v_bk, v_pt, date '2026-04-15', 'S-4', null, 100,
                           'Kamata — Credit Example #4 (100,00 EUR)', v_t + interval '7 hours 3 seconds');
  perform pg_temp.cpbt_inst('CE4', v_ce, 4, 1000, 1000, 'paid', pg_temp.cpbt('B4a'));
  update public.credit_installments set transaction_id = pg_temp.cpbt('B4a') where id = pg_temp.cpbt('CE18');
  perform pg_temp.cpbt_leg('L4q', v_co, v_bk, v_pt, date '2026-04-15', 'S-4', null, 900,
                           'Glavnica — Credit Example #15 (900,00 EUR)', v_t + interval '7 hours 4 seconds');
  perform pg_temp.cpbt_leg('L4qi', v_co, v_bk, v_pt, date '2026-04-15', 'S-4', null, 100,
                           'Kamata — Credit Example #15 (100,00 EUR)', v_t + interval '7 hours 5 seconds');
  perform pg_temp.cpbt_inst('CE15', v_ce, 15, 1000, 1000, 'paid', null);

  -- ── R4: a name that is a prefix of another's, a name with brackets, a
  --    name two credits share, and a renamed credit ──
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B9', v_co, v_bk, v_pt, date '2026-05-05', 'S-9', v_k, 700, v_t + interval '8 hours');
  perform pg_temp.cpbt_leg('G1', v_co, v_bk, v_pt, date '2026-05-05', 'S-9', v_k, 700,
                           'Glavnica — Credit Example 2 #1 (700,00 EUR)', v_t + interval '8 hours 1 second');
  perform pg_temp.cpbt_inst('CE2_1', v_ce2, 1, 700, 700, 'paid', pg_temp.cpbt('B9'));
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B10', v_co, v_bk, v_pt, date '2026-05-06', 'S-10', v_k, 50, v_t + interval '9 hours');
  perform pg_temp.cpbt_leg('H1', v_co, v_bk, v_pt, date '2026-05-06', 'S-10', v_k, 50,
                           'Kamata — Credit Example (Č) #1 (50,00 EUR)', v_t + interval '9 hours 1 second');
  perform pg_temp.cpbt_inst('CEB1', v_ceb, 1, 50, 50, 'paid', pg_temp.cpbt('B10'));
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B11', v_co, v_bk, v_pt, date '2026-05-07', 'S-11', v_k, 100, v_t + interval '10 hours');
  perform pg_temp.cpbt_leg('J1', v_co, v_bk, v_pt, date '2026-05-07', 'S-11', v_k, 100,
                           'Glavnica — Credit Example D #1 (100,00 EUR)', v_t + interval '10 hours 1 second');
  perform pg_temp.cpbt_inst('CED1', v_ced1, 1, 100, 100, 'paid', null);
  perform pg_temp.cpbt_inst('CED2', v_ced2, 1, 100, 100, 'paid', null);
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B12', v_co, v_bk, v_pt, date '2026-05-12', 'S-12', v_k, 1000, v_t + interval '11 hours');
  perform pg_temp.cpbt_leg('K1p', v_co, v_bk, v_pt, date '2026-05-12', 'S-12', v_k, 800,
                           'Glavnica — Credit Example Old #1 (800,00 EUR)', v_t + interval '11 hours 1 second');
  perform pg_temp.cpbt_leg('K1i', v_co, v_bk, v_pt, date '2026-05-12', 'S-12', v_k, 200,
                           'Kamata — Credit Example Old #1 (200,00 EUR)', v_t + interval '11 hours 2 seconds');
  perform pg_temp.cpbt_inst('CER1', v_cer, 1, 1000, 1000, 'paid', pg_temp.cpbt('B12'));

  -- ── P3: two payments name one instalment for more than it received;
  --    two that add up to what it received; one marked unpaid by hand ──
  perform pg_temp.cpbt_inst('CE11', v_ce, 11, 1000, 600, 'outstanding', null);
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B13a', v_co, v_bk, v_pt, date '2026-05-15', 'S-13a', v_k, 600, v_t + interval '12 hours');
  perform pg_temp.cpbt_leg('M1', v_co, v_bk, v_pt, date '2026-05-15', 'S-13a', v_k, 600,
                           'Glavnica — Credit Example #11 (600,00 EUR)', v_t + interval '12 hours 1 second');
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B13b', v_co, v_bk, v_pt, date '2026-05-16', 'S-13b', v_k, 600, v_t + interval '13 hours');
  perform pg_temp.cpbt_leg('M2', v_co, v_bk, v_pt, date '2026-05-16', 'S-13b', v_k, 600,
                           'Glavnica — Credit Example #11 (600,00 EUR)', v_t + interval '13 hours 1 second');
  perform pg_temp.cpbt_inst('CE13', v_ce, 13, 1000, 1000, 'paid', null);
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B14a', v_co, v_bk, v_pt, date '2026-05-20', 'S-14a', v_k, 600, v_t + interval '14 hours');
  perform pg_temp.cpbt_leg('N1', v_co, v_bk, v_pt, date '2026-05-20', 'S-14a', v_k, 600,
                           'Glavnica — Credit Example #13 (600,00 EUR)', v_t + interval '14 hours 1 second');
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B14b', v_co, v_bk, v_pt, date '2026-05-21', 'S-14b', v_k, 400, v_t + interval '15 hours');
  perform pg_temp.cpbt_leg('N2', v_co, v_bk, v_pt, date '2026-05-21', 'S-14b', v_k, 400,
                           'Glavnica — Credit Example #13 (400,00 EUR)', v_t + interval '15 hours 1 second');
  perform pg_temp.cpbt_inst('CE12', v_ce, 12, 1000, 0, 'outstanding', null);
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('B15', v_co, v_bk, v_pt, date '2026-05-25', 'S-15', v_k, 1000, v_t + interval '16 hours');
  perform pg_temp.cpbt_leg('O1', v_co, v_bk, v_pt, date '2026-05-25', 'S-15', v_k, 900,
                           'Glavnica — Credit Example #12 (900,00 EUR)', v_t + interval '16 hours 1 second');
  perform pg_temp.cpbt_leg('O2', v_co, v_bk, v_pt, date '2026-05-25', 'S-15', v_k, 100,
                           'Kamata — Credit Example #12 (100,00 EUR)', v_t + interval '16 hours 2 seconds');

  -- ── shape 4, dialog payments: legs only, no bank line, no batch ──
  -- Two saves 90 s apart, one day. The interest row of the first save is
  -- inserted first but written later, so the anchor is chosen by created_at.
  v_x := v_t + interval '20 hours';
  perform pg_temp.cpbt_leg('D1i', v_co, v_bk, v_pt, date '2026-06-20', null, null, 100,
                           'Kamata — Credit Example #6 (100,00 EUR)', v_x + interval '300 milliseconds');
  perform pg_temp.cpbt_leg('D1p', v_co, v_bk, v_pt, date '2026-06-20', null, null, 900,
                           'Glavnica — Credit Example #6 (900,00 EUR)', v_x);
  perform pg_temp.cpbt_inst('CE6', v_ce, 6, 1000, 1000, 'paid', pg_temp.cpbt('D1p'));
  perform pg_temp.cpbt_leg('D2p', v_co, v_bk, v_pt, date '2026-06-20', null, null, 900,
                           'Glavnica — Credit Example #7 (900,00 EUR)', v_x + interval '90 seconds');
  perform pg_temp.cpbt_leg('D2i', v_co, v_bk, v_pt, date '2026-06-20', null, null, 100,
                           'Kamata — Credit Example #7 (100,00 EUR)', v_x + interval '90.3 seconds');
  perform pg_temp.cpbt_inst('CE7', v_ce, 7, 1000, 1000, 'paid', pg_temp.cpbt('D2p'));
  -- The other company saves 10 s after the first save: not a neighbour.
  perform pg_temp.cpbt_leg('DB', v_co2, v_bk, v_pt, date '2026-06-20', null, null, 400,
                           'Glavnica — Credit Example #1 (400,00 EUR)', v_x + interval '10 seconds');
  perform pg_temp.cpbt_inst('CB1', v_cb, 1, 400, 400, 'paid', pg_temp.cpbt('DB'));
  -- Revolving repayments typed in the dialog: one leg each, no #n.
  perform pg_temp.cpbt_leg('DR', v_co, v_bk, v_pt, date '2026-06-22', null, null, 200,
                           'Glavnica — Line Example (200,00 EUR)', v_x + interval '10 minutes');
  perform pg_temp.cpbt_leg('DR3', v_co, v_bk, v_pt, date '2026-06-23', null, null, 100,
                           'Glavnica — Line Example #3 (100,00 EUR)', v_x + interval '20 minutes');

  -- Two saves 2 s apart, on two days.
  v_x := v_t + interval '22 hours';
  perform pg_temp.cpbt_leg('E1', v_co, v_bk, v_pt, date '2026-06-25', null, null, 900,
                           'Glavnica — Credit Example #8 (900,00 EUR)', v_x);
  perform pg_temp.cpbt_leg('E2', v_co, v_bk, v_pt, date '2026-06-26', null, null, 900,
                           'Glavnica — Credit Example #9 (900,00 EUR)', v_x + interval '2 seconds');
  perform pg_temp.cpbt_inst('CE8', v_ce, 8, 900, 900, 'paid', pg_temp.cpbt('E1'));
  perform pg_temp.cpbt_inst('CE9', v_ce, 9, 900, 900, 'paid', pg_temp.cpbt('E2'));

  -- The same save twice, 2 s apart: one day, one instalment.
  v_x := v_t + interval '24 hours';
  perform pg_temp.cpbt_leg('F1', v_co, v_bk, v_pt, date '2026-06-28', null, null, 500,
                           'Glavnica — Credit Example #10 (500,00 EUR)', v_x);
  perform pg_temp.cpbt_leg('F2', v_co, v_bk, v_pt, date '2026-06-28', null, null, 500,
                           'Principal — Credit Example #10 (€500.00)', v_x + interval '2 seconds');
  perform pg_temp.cpbt_inst('CE10', v_ce, 10, 1000, 1000, 'paid', pg_temp.cpbt('F2'));

  -- ── review seed (a): two lines of one batch; the first line's legs are
  --    an instalment stamped with it and a row of a renamed credit; the
  --    second line's leg an instalment stamped with it ──
  v_x := v_t + interval '30 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Ba1', v_co, v_bk, v_pt, date '2026-07-01', 'S-a', v_k, 1000, v_x);
  perform pg_temp.cpbt_line('Ba2', v_co, v_bk, v_pt, date '2026-07-01', 'S-a', v_k, 500, v_x + interval '1 second');
  perform pg_temp.cpbt_leg('Aa1', v_co, v_bk, v_pt, date '2026-07-01', 'S-a', v_k, 900,
                           'Glavnica — Credit Example #24 (900,00 EUR)', v_x + interval '2 seconds');
  perform pg_temp.cpbt_leg('Aa2', v_co, v_bk, v_pt, date '2026-07-01', 'S-a', v_k, 100,
                           'Glavnica — Credit Example Old #2 (100,00 EUR)', v_x + interval '3 seconds');
  perform pg_temp.cpbt_leg('Aa3', v_co, v_bk, v_pt, date '2026-07-01', 'S-a', v_k, 500,
                           'Glavnica — Credit Example #25 (500,00 EUR)', v_x + interval '4 seconds');
  perform pg_temp.cpbt_inst('CE24', v_ce, 24, 900, 900, 'paid', pg_temp.cpbt('Ba1'));
  perform pg_temp.cpbt_inst('CE25', v_ce, 25, 500, 500, 'paid', pg_temp.cpbt('Ba2'));

  -- ── review seed (b): two lines of one batch both paid one instalment,
  --    stamped with the last payer ──
  v_x := v_t + interval '31 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bb1', v_co, v_bk, v_pt, date '2026-07-02', 'S-b', v_k, 600, v_x);
  perform pg_temp.cpbt_line('Bb2', v_co, v_bk, v_pt, date '2026-07-02', 'S-b', v_k, 400, v_x + interval '1 second');
  perform pg_temp.cpbt_leg('Ab1', v_co, v_bk, v_pt, date '2026-07-02', 'S-b', v_k, 600,
                           'Glavnica — Credit Example #26 (600,00 EUR)', v_x + interval '2 seconds');
  perform pg_temp.cpbt_leg('Ab2', v_co, v_bk, v_pt, date '2026-07-02', 'S-b', v_k, 400,
                           'Glavnica — Credit Example #26 (400,00 EUR)', v_x + interval '3 seconds');
  perform pg_temp.cpbt_inst('CE26', v_ce, 26, 1000, 1000, 'paid', pg_temp.cpbt('Bb2'));

  -- ── a leg in euro on a credit in dollars ──
  v_x := v_t + interval '32 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bc', v_co, v_bk, v_pt, date '2026-07-03', 'S-c', v_k, 700, v_x);
  perform pg_temp.cpbt_leg('Ac', v_co, v_bk, v_pt, date '2026-07-03', 'S-c', v_k, 700,
                           'Glavnica — Credit Example U #1 (700,00 USD)', v_x + interval '1 second');
  perform pg_temp.cpbt_inst('CEU1', v_ceu, 1, 700, 700, 'paid', pg_temp.cpbt('Bc'));

  -- ── an orphan: the sibling line deleted, its leg left standing ──
  v_x := v_t + interval '33 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bo1', v_co, v_bk, v_pt, date '2026-07-04', 'S-o', v_k, 900, v_x);
  perform pg_temp.cpbt_line('Bo2', v_co, v_bk, v_pt, date '2026-07-04', 'S-o', v_k, 900, v_x + interval '1 second');
  perform pg_temp.cpbt_leg('Ao1', v_co, v_bk, v_pt, date '2026-07-04', 'S-o', null, 900,
                           'Glavnica — Credit Example #27 (900,00 EUR)', v_x + interval '2 seconds');
  perform pg_temp.cpbt_leg('Ao2', v_co, v_bk, v_pt, date '2026-07-04', 'S-o', null, 900,
                           'Glavnica — Credit Example #28 (900,00 EUR)', v_x + interval '3 seconds');
  update public.transactions set deleted_at = v_x + interval '1 day' where id = pg_temp.cpbt('Bo2');
  perform pg_temp.cpbt_inst('CE27', v_ce, 27, 900, 900, 'paid', pg_temp.cpbt('Bo1'));
  perform pg_temp.cpbt_inst('CE28', v_ce, 28, 900, 900, 'paid', null);

  -- ── a statement line and its leg; a dialog payment with the same key,
  --    saved three hours later ──
  v_x := v_t + interval '34 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bd', v_co, v_bk, v_pt, date '2026-07-05', 'S-d', v_k, 900, v_x);
  perform pg_temp.cpbt_leg('Ad1', v_co, v_bk, v_pt, date '2026-07-05', 'S-d', null, 900,
                           'Glavnica — Credit Example #29 (900,00 EUR)', v_x + interval '1 second');
  perform pg_temp.cpbt_leg('Ad2', v_co, v_bk, v_pt, date '2026-07-05', 'S-d', null, 900,
                           'Glavnica — Credit Example #30 (900,00 EUR)', v_x + interval '3 hours');
  perform pg_temp.cpbt_inst('CE29', v_ce, 29, 900, 900, 'paid', pg_temp.cpbt('Bd'));
  perform pg_temp.cpbt_inst('CE30', v_ce, 30, 900, 900, 'paid', pg_temp.cpbt('Ad2'));

  -- ── a leg beside a deleted bank line and no live one; the deleted line
  --    has its key, so it is the leg's only candidate ──
  v_x := v_t + interval '38 hours';
  perform pg_temp.cpbt_line('Bx', v_co, v_bk, v_pt, date '2026-07-06', 'S-x', gen_random_uuid(), 900, v_x);
  update public.transactions set deleted_at = v_x + interval '1 day' where id = pg_temp.cpbt('Bx');
  perform pg_temp.cpbt_leg('Ax', v_co, v_bk, v_pt, date '2026-07-06', 'S-x', null, 900,
                           'Glavnica — Credit Example #31 (900,00 EUR)', v_x + interval '1 second');
  perform pg_temp.cpbt_inst('CE31', v_ce, 31, 900, 900, 'paid', pg_temp.cpbt('Ax'));

  -- ── a leg with a batch and no bank line at all ──
  v_x := v_t + interval '39 hours';
  perform pg_temp.cpbt_leg('Ay', v_co, v_bk, v_pt, date '2026-07-07', null, gen_random_uuid(), 900,
                           'Glavnica — Credit Example #32 (900,00 EUR)', v_x);
  perform pg_temp.cpbt_inst('CE32', v_ce, 32, 900, 900, 'paid', pg_temp.cpbt('Ay'));

  -- ── an unpaid instalment named by two payments ──
  perform pg_temp.cpbt_inst('CE33', v_ce, 33, 1000, 0, 'outstanding', null);
  v_x := v_t + interval '40 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bp1', v_co, v_bk, v_pt, date '2026-07-08', 'S-p1', v_k, 500, v_x);
  perform pg_temp.cpbt_leg('Ap1', v_co, v_bk, v_pt, date '2026-07-08', 'S-p1', v_k, 500,
                           'Glavnica — Credit Example #33 (500,00 EUR)', v_x + interval '1 second');
  v_x := v_t + interval '41 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bp2', v_co, v_bk, v_pt, date '2026-07-09', 'S-p2', v_k, 500, v_x);
  perform pg_temp.cpbt_leg('Ap2', v_co, v_bk, v_pt, date '2026-07-09', 'S-p2', v_k, 500,
                           'Glavnica — Credit Example #33 (500,00 EUR)', v_x + interval '1 second');

  -- ── two lines with one key 200 s apart: Aw1 fits only the first, Aw2
  --    (100 s after it) fits both ──
  v_x := v_t + interval '42 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bw1', v_co, v_bk, v_pt, date '2026-07-10', 'S-w', v_k, 900, v_x);
  perform pg_temp.cpbt_line('Bw2', v_co, v_bk, v_pt, date '2026-07-10', 'S-w', v_k, 900, v_x + interval '200 seconds');
  perform pg_temp.cpbt_leg('Aw1', v_co, v_bk, v_pt, date '2026-07-10', 'S-w', null, 900,
                           'Glavnica — Credit Example #34 (900,00 EUR)', v_x + interval '1 second');
  perform pg_temp.cpbt_leg('Aw2', v_co, v_bk, v_pt, date '2026-07-10', 'S-w', null, 900,
                           'Glavnica — Credit Example #35 (900,00 EUR)', v_x + interval '100 seconds');
  perform pg_temp.cpbt_inst('CE34', v_ce, 34, 900, 900, 'paid', pg_temp.cpbt('Bw1'));
  perform pg_temp.cpbt_inst('CE35', v_ce, 35, 900, 900, 'paid', null);

  -- ── one key, two lines: Bf1 beside its leg, Bf2 written five hours later ──
  v_x := v_t + interval '43 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bf1', v_co, v_bk, v_pt, date '2026-07-11', 'S-f', v_k, 900, v_x);
  perform pg_temp.cpbt_line('Bf2', v_co, v_bk, v_pt, date '2026-07-11', 'S-f', v_k, 900, v_x + interval '5 hours');
  perform pg_temp.cpbt_leg('Af', v_co, v_bk, v_pt, date '2026-07-11', 'S-f', null, 900,
                           'Glavnica — Credit Example #36 (900,00 EUR)', v_x + interval '1 second');
  perform pg_temp.cpbt_inst('CE36', v_ce, 36, 900, 900, 'paid', pg_temp.cpbt('Bf1'));

  -- ── batch K: a live line Bk1 with its leg, and a deleted line Bk2 whose
  --    leg was left standing ──
  v_x := v_t + interval '44 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bk1', v_co, v_bk, v_pt, date '2026-07-12', 'S-k', v_k, 900, v_x);
  perform pg_temp.cpbt_line('Bk2', v_co, v_bk, v_pt, date '2026-07-12', 'S-k', v_k, 900, v_x + interval '1 second');
  perform pg_temp.cpbt_leg('Ak1', v_co, v_bk, v_pt, date '2026-07-12', 'S-k', v_k, 900,
                           'Glavnica — Credit Example #37 (900,00 EUR)', v_x + interval '2 seconds');
  perform pg_temp.cpbt_leg('Ak2', v_co, v_bk, v_pt, date '2026-07-12', 'S-k', v_k, 900,
                           'Glavnica — Credit Example #38 (900,00 EUR)', v_x + interval '3 seconds');
  update public.transactions set deleted_at = v_x + interval '1 day' where id = pg_temp.cpbt('Bk2');
  perform pg_temp.cpbt_inst('CE37', v_ce, 37, 900, 900, 'paid', pg_temp.cpbt('Bk1'));
  perform pg_temp.cpbt_inst('CE38', v_ce, 38, 900, 900, 'paid', null);

  -- ── ruling I1: a bank line whose legs paid #40 is also the stamp of #41,
  --    which holds 500 and which none of its rows names (an import whose
  --    rows for #41 failed) ──
  v_x := v_t + interval '45 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bs', v_co, v_bk, v_pt, date '2026-07-13', 'S-s', v_k, 1500, v_x);
  perform pg_temp.cpbt_leg('As1', v_co, v_bk, v_pt, date '2026-07-13', 'S-s', v_k, 900,
                           'Glavnica — Credit Example #40 (900,00 EUR)', v_x + interval '1 second');
  perform pg_temp.cpbt_leg('As2', v_co, v_bk, v_pt, date '2026-07-13', 'S-s', v_k, 100,
                           'Kamata — Credit Example #40 (100,00 EUR)', v_x + interval '2 seconds');
  perform pg_temp.cpbt_inst('CE40', v_ce, 40, 1000, 1000, 'paid', pg_temp.cpbt('Bs'));
  perform pg_temp.cpbt_inst('CE41', v_ce, 41, 1000, 500, 'outstanding', pg_temp.cpbt('Bs'));

  -- ── ruling I1: the same, but the instalment the line stamps holds
  --    nothing, so the stamp keeps no payment out ──
  v_x := v_t + interval '46 hours';
  v_k := gen_random_uuid();
  perform pg_temp.cpbt_line('Bt', v_co, v_bk, v_pt, date '2026-07-14', 'S-t', v_k, 900, v_x);
  perform pg_temp.cpbt_leg('At1', v_co, v_bk, v_pt, date '2026-07-14', 'S-t', v_k, 900,
                           'Glavnica — Credit Example #42 (900,00 EUR)', v_x + interval '1 second');
  perform pg_temp.cpbt_inst('CE42', v_ce, 42, 900, 900, 'paid', pg_temp.cpbt('Bt'));
  perform pg_temp.cpbt_inst('CE43', v_ce, 43, 1000, 0, 'outstanding', pg_temp.cpbt('Bt'));

  -- ── ruling I1, a dialog payment: its legs paid #44, and its interest row
  --    (not its anchor) is the stamp of #45, which holds 300 ──
  v_x := v_t + interval '47 hours';
  perform pg_temp.cpbt_leg('Ds1', v_co, v_bk, v_pt, date '2026-07-15', null, null, 900,
                           'Glavnica — Credit Example #44 (900,00 EUR)', v_x);
  perform pg_temp.cpbt_leg('Ds2', v_co, v_bk, v_pt, date '2026-07-15', null, null, 100,
                           'Kamata — Credit Example #44 (100,00 EUR)', v_x + interval '300 milliseconds');
  perform pg_temp.cpbt_inst('CE44', v_ce, 44, 1000, 1000, 'paid', pg_temp.cpbt('Ds1'));
  perform pg_temp.cpbt_inst('CE45', v_ce, 45, 1000, 300, 'outstanding', pg_temp.cpbt('Ds2'));

  -- March is closed: B1 and its legs are in a closed month.
  insert into public.closed_periods (company_id, period) values (v_co, date '2026-03-01');
end $$;
-- ==== SEED END

-- ── The dry run, before the backfill ──
\i docs/superpowers/sql/2026-12-09-credit-payment-links-dry-run.sql
create temporary table _cpbt_dry as select * from _cpb_summary;

-- ── The backfill ──
\i :backfill

do $$
declare
  v_res text;
  v_msg text;
begin
  -- ── R1 links a batch payment ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('L1p'), pg_temp.cpbt('L1i'))
             and credit_payment_id = pg_temp.cpbt('B1') and credit_installment_id = pg_temp.cpbt('CE1')) = 2,
    'R1 links a batch payment: the legs of B1 are not linked to it and to instalment #1';
  assert (select credit_payment_id is null and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('B1')),
    'R1 links a batch payment: the bank line itself got a link';
  assert (select credit_payment_id = pg_temp.cpbt('B7') and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('L7')),
    'R1 links a batch payment: the revolving principal row is not linked to B7 alone';
  assert (select credit_payment_id = pg_temp.cpbt('B7b') and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('L7b')),
    'R1 links a batch payment: a revolving principal row whose bank wording holds a # is not linked to B7b alone';
  assert (select credit_payment_id is null from public.transactions where id = pg_temp.cpbt('Z1')),
    'R1 links a batch payment: a deleted leg was linked';
  assert (select credit_payment_id = pg_temp.cpbt('B16') and credit_installment_id = pg_temp.cpbt('CE16')
            from public.transactions where id = pg_temp.cpbt('Q1')),
    'R1 links a batch payment: a row the new code linked was changed';
  assert (select credit_payment_id is null from public.transactions where id = pg_temp.cpbt('Q2')),
    'R1 links a batch payment: an old leg joined a payment the new code had already linked';
  raise notice 'ok: R1 links a batch payment';

  -- ── R1 leaves two bank lines of one batch unlinked, whatever the stamp ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('L1b'), pg_temp.cpbt('L1c'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'R1 leaves two bank lines of one batch unlinked, whatever the stamp: a leg was linked';
  assert not exists (select 1 from public.transactions
                      where credit_payment_id in (pg_temp.cpbt('B1b1'), pg_temp.cpbt('B1b2'),
                                                  pg_temp.cpbt('B1c1'), pg_temp.cpbt('B1c2'))),
    'R1 leaves two bank lines of one batch unlinked, whatever the stamp: a line got a leg';
  raise notice 'ok: R1 leaves two bank lines of one batch unlinked, whatever the stamp';

  -- ── review seed (a): a sibling row the stamp cannot place keeps its line unlinked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('Aa1'), pg_temp.cpbt('Aa2'), pg_temp.cpbt('Aa3'))
             and credit_payment_id is null and credit_installment_id is null) = 3,
    'review seed (a): a sibling row the stamp cannot place keeps its line unlinked: a leg was linked';
  assert not exists (select 1 from public.transactions
                      where credit_payment_id in (pg_temp.cpbt('Ba1'), pg_temp.cpbt('Ba2'))),
    'review seed (a): a sibling row the stamp cannot place keeps its line unlinked: a line got a leg';
  assert (select count(*) from public.transactions t
           where t.id in (pg_temp.cpbt('Aa1'), pg_temp.cpbt('Aa2'), pg_temp.cpbt('Aa3'))
             -- the not-linked list's own condition
             and t.type = 'credit_payment' and t.pl_impact is true and t.deleted_at is null
             and (t.credit_payment_id is null
                  or public.credit_payment_instalment_unknown(t.id, array[t.id]))) = 3,
    'review seed (a): a sibling row the stamp cannot place keeps its line unlinked: a leg is not on the list';
  raise notice 'ok: review seed (a): a sibling row the stamp cannot place keeps its line unlinked';

  -- ── review seed (b): two lines of one batch that paid one instalment stay unlinked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('Ab1'), pg_temp.cpbt('Ab2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'review seed (b): two lines of one batch that paid one instalment stay unlinked: a leg was linked';
  assert not exists (select 1 from public.transactions
                      where credit_payment_id in (pg_temp.cpbt('Bb1'), pg_temp.cpbt('Bb2'))),
    'review seed (b): two lines of one batch that paid one instalment stay unlinked: a line got a leg';
  assert (select count(*) from public.transactions t
           where t.id in (pg_temp.cpbt('Ab1'), pg_temp.cpbt('Ab2'))
             -- the not-linked list's own condition
             and t.type = 'credit_payment' and t.pl_impact is true and t.deleted_at is null
             and (t.credit_payment_id is null
                  or public.credit_payment_instalment_unknown(t.id, array[t.id]))) = 2,
    'review seed (b): two lines of one batch that paid one instalment stay unlinked: a leg is not on the list';
  raise notice 'ok: review seed (b): two lines of one batch that paid one instalment stay unlinked';

  -- ── R2 links a pre-batch payment with one candidate ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('L2p'), pg_temp.cpbt('L2i'))
             and credit_payment_id = pg_temp.cpbt('B2') and credit_installment_id = pg_temp.cpbt('CE2')) = 2,
    'R2 links a pre-batch payment with one candidate: the legs of B2 are not linked';
  assert (select credit_payment_id = pg_temp.cpbt('B5') and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('L5')),
    'R2 links a pre-batch payment with one candidate: the door''s leg is not linked to its row';
  assert (select credit_payment_id = pg_temp.cpbt('B2n') and credit_installment_id = pg_temp.cpbt('CE17')
            from public.transactions where id = pg_temp.cpbt('L2n')),
    'R2 links a pre-batch payment with one candidate: a leg and a line with no partner are not linked';
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('L3p'), pg_temp.cpbt('L3i'))
             and credit_payment_id = pg_temp.cpbt('B3') and credit_installment_id = pg_temp.cpbt('CE3')) = 2,
    'R2 links a pre-batch payment with one candidate: the full-instalment legs of B3 are not linked';
  raise notice 'ok: R2 links a pre-batch payment with one candidate';

  -- ── R2 leaves two candidates unlinked, whatever the stamp ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('L4p'), pg_temp.cpbt('L4i'), pg_temp.cpbt('L4q'), pg_temp.cpbt('L4qi'))
             and credit_payment_id is null and credit_installment_id is null) = 4,
    'R2 leaves two candidates unlinked, whatever the stamp: a leg was linked';
  assert not exists (select 1 from public.transactions
                      where credit_payment_id in (pg_temp.cpbt('B4a'), pg_temp.cpbt('B4b'))),
    'R2 leaves two candidates unlinked, whatever the stamp: a line got a leg';
  raise notice 'ok: R2 leaves two candidates unlinked, whatever the stamp';

  -- ── an orphan leg next to a soft-deleted sibling line stays unlinked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('Ao1'), pg_temp.cpbt('Ao2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'an orphan leg next to a soft-deleted sibling line stays unlinked: a leg was linked';
  assert not exists (select 1 from public.transactions where credit_payment_id = pg_temp.cpbt('Bo1')),
    'an orphan leg next to a soft-deleted sibling line stays unlinked: the live line got a leg';
  raise notice 'ok: an orphan leg next to a soft-deleted sibling line stays unlinked';

  -- ── a dialog payment sharing an R2 key with a statement line, saved hours
  --    later, stays out of R2, and the line it might belong to takes nothing ──
  assert (select credit_payment_id is null and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('Ad2')),
    'a dialog payment sharing an R2 key with a statement line, saved hours later, stays out of R2: it was linked';
  assert (select credit_payment_id is null and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('Ad1')),
    'a dialog payment sharing an R2 key with a statement line, saved hours later, stays out of R2: the line was linked while a leg it may own stays null';
  raise notice 'ok: a dialog payment sharing an R2 key with a statement line, saved hours later, stays out of R2';

  -- ── R2: a second line with the key, written hours away, keeps the leg null ──
  assert (select credit_payment_id is null and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('Af')),
    'R2: a second line with the key, written hours away, keeps the leg null: it was linked';
  assert not exists (select 1 from public.transactions
                      where credit_payment_id in (pg_temp.cpbt('Bf1'), pg_temp.cpbt('Bf2'))),
    'R2: a second line with the key, written hours away, keeps the leg null: a line got a leg';
  raise notice 'ok: R2: a second line with the key, written hours away, keeps the leg null';

  -- ── R1: a deleted line of the batch keeps the live line's batch legs null ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('Ak1'), pg_temp.cpbt('Ak2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'R1: a deleted line of the batch keeps the live line''s batch legs null: a leg was linked';
  assert not exists (select 1 from public.transactions where credit_payment_id = pg_temp.cpbt('Bk1')),
    'R1: a deleted line of the batch keeps the live line''s batch legs null: the live line got a leg';
  -- Both are on the not-linked list (its WHERE, 2026-12-09-credit-payments-not-linked.sql).
  assert (select count(*) from public.transactions t
           where t.id in (pg_temp.cpbt('Ak1'), pg_temp.cpbt('Ak2'))
             and t.type = 'credit_payment'
             and t.pl_impact is true
             and t.deleted_at is null
             and (t.credit_payment_id is null
                  or public.credit_payment_instalment_unknown(t.id, array[t.id]))) = 2,
    'R1: a deleted line of the batch keeps the live line''s batch legs null: a leg is not on the not-linked list';
  raise notice 'ok: R1: a deleted line of the batch keeps the live line''s batch legs null';

  -- ── P1: a line is not linked while an instalment row that fits it stays unlinked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('Aw1'), pg_temp.cpbt('Aw2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'P1: a line is not linked while an instalment row that fits it stays unlinked: a leg was linked';
  raise notice 'ok: P1: a line is not linked while an instalment row that fits it stays unlinked';

  -- ── R3 groups one dialog save and points the anchor at itself ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('D1p'), pg_temp.cpbt('D1i'))
             and credit_payment_id = pg_temp.cpbt('D1p') and credit_installment_id = pg_temp.cpbt('CE6')) = 2,
    format('R3 groups one dialog save and points the anchor at itself: the first save is %s',
           (select json_agg(json_build_object('id', id, 'p', credit_payment_id, 'i', credit_installment_id))
              from public.transactions where id in (pg_temp.cpbt('D1p'), pg_temp.cpbt('D1i'))));
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('D2p'), pg_temp.cpbt('D2i'))
             and credit_payment_id = pg_temp.cpbt('D2p') and credit_installment_id = pg_temp.cpbt('CE7')) = 2,
    'R3 groups one dialog save and points the anchor at itself: the save 90 s later is not its own payment';
  assert (select credit_payment_id = id and credit_installment_id = pg_temp.cpbt('CB1')
            from public.transactions where id = pg_temp.cpbt('DB')),
    'R3 groups one dialog save and points the anchor at itself: the other company''s save 10 s later is not linked';
  assert (select credit_payment_id = id and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('DR')),
    'R3 groups one dialog save and points the anchor at itself: the revolving repayment is not its own payment';
  assert (select credit_payment_id = id and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('DR3')),
    'R3 groups one dialog save and points the anchor at itself: a line named with #n was read as an instalment';
  raise notice 'ok: R3 groups one dialog save and points the anchor at itself';

  -- ── R3 leaves two saves within a minute unlinked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('E1'), pg_temp.cpbt('E2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'R3 leaves two saves within a minute unlinked: two saves 2 s apart on two days were linked';
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('F1'), pg_temp.cpbt('F2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'R3 leaves two saves within a minute unlinked: the same save twice was linked as one payment';
  raise notice 'ok: R3 leaves two saves within a minute unlinked';

  -- ── R4 matches #n by the exact credit name, not a prefix of another ──
  assert (select credit_payment_id = pg_temp.cpbt('B9') and credit_installment_id = pg_temp.cpbt('CE2_1')
            from public.transactions where id = pg_temp.cpbt('G1')),
    'R4 matches #n by the exact credit name, not a prefix of another: "Credit Example 2 #1" is not on its instalment';
  assert (select credit_payment_id = pg_temp.cpbt('B10') and credit_installment_id = pg_temp.cpbt('CEB1')
            from public.transactions where id = pg_temp.cpbt('H1')),
    'R4 matches #n by the exact credit name, not a prefix of another: a name with brackets is not matched';
  assert (select credit_payment_id is null and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('J1')),
    'R4 matches #n by the exact credit name, not a prefix of another: a note two instalments match was linked';
  assert (select credit_installment_id = pg_temp.cpbt('CE1') from public.transactions where id = pg_temp.cpbt('L1p')),
    'R4 matches #n by the exact credit name, not a prefix of another: the other company''s namesake took a leg';
  raise notice 'ok: R4 matches #n by the exact credit name, not a prefix of another';

  -- ── a renamed credit's legs are left for the list ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('K1p'), pg_temp.cpbt('K1i'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'a renamed credit''s legs are left for the list: they were linked';
  assert not exists (select 1 from public.transactions where credit_payment_id = pg_temp.cpbt('B12')),
    'a renamed credit''s legs are left for the list: B12 got a leg';
  raise notice 'ok: a renamed credit''s legs are left for the list';

  -- ── P3: legs naming more than the instalment received stay unlinked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('M1'), pg_temp.cpbt('M2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'P3: legs naming more than the instalment received stay unlinked: they were linked';
  assert (select count(*) from public.transactions
           where (id = pg_temp.cpbt('N1') and credit_payment_id = pg_temp.cpbt('B14a'))
              or (id = pg_temp.cpbt('N2') and credit_payment_id = pg_temp.cpbt('B14b'))) = 2
     and (select count(*) from public.transactions where credit_installment_id = pg_temp.cpbt('CE13')) = 2,
    'P3: legs naming more than the instalment received stay unlinked: two payers adding up to what it received were left out';
  raise notice 'ok: P3: legs naming more than the instalment received stay unlinked';

  -- ── P3: a hand-marked unpaid instalment's legs are linked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('O1'), pg_temp.cpbt('O2'))
             and credit_payment_id = pg_temp.cpbt('B15') and credit_installment_id = pg_temp.cpbt('CE12')) = 2,
    'P3: a hand-marked unpaid instalment''s legs are linked: they were not';
  raise notice 'ok: P3: a hand-marked unpaid instalment''s legs are linked';

  -- ── P3: an unpaid instalment named by two payments is not linked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('Ap1'), pg_temp.cpbt('Ap2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'P3: an unpaid instalment named by two payments is not linked: a leg was linked';
  raise notice 'ok: P3: an unpaid instalment named by two payments is not linked';

  -- ── a leg in another currency than its credit leaves its payment unlinked ──
  assert (select credit_payment_id is null and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('Ac')),
    'a leg in another currency than its credit leaves its payment unlinked: it was linked';
  assert not exists (select 1 from public.transactions where credit_payment_id = pg_temp.cpbt('Bc')),
    'a leg in another currency than its credit leaves its payment unlinked: its line got a leg';
  raise notice 'ok: a leg in another currency than its credit leaves its payment unlinked';

  -- ── R3 does not take a leg next to a soft-deleted bank line ──
  assert (select credit_payment_id is null and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('Ax')),
    'R3 does not take a leg next to a soft-deleted bank line: it was linked (to a group of its own, or to the deleted line)';
  raise notice 'ok: R3 does not take a leg next to a soft-deleted bank line';

  -- ── R3 does not take a leg that carries a batch ──
  assert (select credit_payment_id is null and credit_installment_id is null
            from public.transactions where id = pg_temp.cpbt('Ay')),
    'R3 does not take a leg that carries a batch: it was linked';
  raise notice 'ok: R3 does not take a leg that carries a batch';

  -- ── I1: a line that is the stamp of an instalment holding money that none of its rows names stays unlinked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('As1'), pg_temp.cpbt('As2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'I1: a line that is the stamp of an instalment holding money that none of its rows names stays unlinked: a leg was linked';
  assert not exists (select 1 from public.transactions where credit_payment_id = pg_temp.cpbt('Bs')),
    'I1: a line that is the stamp of an instalment holding money that none of its rows names stays unlinked: the line got a leg';
  assert (select count(*) from public.transactions t
           where t.id in (pg_temp.cpbt('As1'), pg_temp.cpbt('As2'))
             -- the not-linked list's own condition
             and t.type = 'credit_payment' and t.pl_impact is true and t.deleted_at is null
             and (t.credit_payment_id is null
                  or public.credit_payment_instalment_unknown(t.id, array[t.id]))) = 2,
    'I1: a line that is the stamp of an instalment holding money that none of its rows names stays unlinked: a leg is not on the list';
  assert (select paid_amount = 500 and status = 'outstanding' and transaction_id = pg_temp.cpbt('Bs')
            from public.credit_installments where id = pg_temp.cpbt('CE41')),
    'I1: a line that is the stamp of an instalment holding money that none of its rows names stays unlinked: #41 was changed';
  raise notice 'ok: I1: a line that is the stamp of an instalment holding money that none of its rows names stays unlinked';

  -- ── I1: a stamp on an instalment that holds nothing keeps no payment out ──
  assert (select credit_payment_id = pg_temp.cpbt('Bt') and credit_installment_id = pg_temp.cpbt('CE42')
            from public.transactions where id = pg_temp.cpbt('At1')),
    'I1: a stamp on an instalment that holds nothing keeps no payment out: the leg of Bt is not linked';
  raise notice 'ok: I1: a stamp on an instalment that holds nothing keeps no payment out';

  -- ── I1: a dialog payment one of whose rows is the stamp of such an instalment stays unlinked ──
  assert (select count(*) from public.transactions
           where id in (pg_temp.cpbt('Ds1'), pg_temp.cpbt('Ds2'))
             and credit_payment_id is null and credit_installment_id is null) = 2,
    'I1: a dialog payment one of whose rows is the stamp of such an instalment stays unlinked: a leg was linked';
  assert (select count(*) from public.transactions t
           where t.id in (pg_temp.cpbt('Ds1'), pg_temp.cpbt('Ds2'))
             -- the not-linked list's own condition
             and t.type = 'credit_payment' and t.pl_impact is true and t.deleted_at is null
             and (t.credit_payment_id is null
                  or public.credit_payment_instalment_unknown(t.id, array[t.id]))) = 2,
    'I1: a dialog payment one of whose rows is the stamp of such an instalment stays unlinked: a leg is not on the list';
  raise notice 'ok: I1: a dialog payment one of whose rows is the stamp of such an instalment stays unlinked';

  -- ── the period lock is restored as found (its row absent, so on, with a closed month) ──
  assert not exists (select 1 from public.feature_flags where name = 'period_lock'),
    'the period lock is restored as found: its row was absent and is not now';
  begin
    update public.transactions set note = note where id = pg_temp.cpbt('L1p');
    v_res := 'written';
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    v_res := 'refused';
  end;
  assert v_res = 'refused',
    'the period lock is restored as found: a row in a closed month can be written after the backfill';
end $$;

-- ── the dry run's counts equal what the backfill linked ──
do $$
declare
  v_dry    text;
  v_actual text;
  v_want   text := 'R1:11/9/20 R2:6/4/12 R3:7/5/7 R4:19/13/39';
begin
  select string_agg(format('%s:%s/%s/%s', rule, legs_linked, payments, left_unlinked), ' ' order by rule)
    into v_dry from _cpbt_dry;

  -- What is on the rows now, read from the columns alone. The legs the
  -- backfill saw: live, not linked before it (Q1 was).
  with legs as (
    select t.*, (t.id = pg_temp.cpbt('Q1')) as was_linked,
           exists (select 1 from public.transactions b
                    where b.type = 'credit_payment' and b.pl_impact is not true
                      and b.import_batch_id = t.import_batch_id and b.transaction_date = t.transaction_date
                      and b.company_id = t.company_id and b.bank_id = t.bank_id) as has_r1,
           exists (select 1 from public.transactions b
                    where b.type = 'credit_payment' and b.pl_impact is not true
                      and b.transaction_date = t.transaction_date and b.company_id = t.company_id
                      and b.bank_id is not distinct from t.bank_id) as near
      from public.transactions t
     where t.type = 'credit_payment' and t.pl_impact is true and t.deleted_at is null
  ), ruled as (
    select l.*, case when l.has_r1 then 'R1' when l.near then 'R2' else 'R3' end as rule,
           (select p.pl_impact is true from public.transactions p where p.id = l.credit_payment_id) as by_anchor
      from legs l where not l.was_linked
  )
  select string_agg(x, ' ' order by x) into v_actual from (
    select format('%s:%s/%s/%s', r.rule,
                  count(*) filter (where r.credit_payment_id is not null),
                  count(distinct r.credit_payment_id),
                  count(*) filter (where r.credit_payment_id is null)) as x
      from ruled r group by r.rule
    union all
    select format('R4:%s/%s/%s',
                  count(*) filter (where r.credit_installment_id is not null),
                  count(distinct r.credit_payment_id) filter (where r.credit_installment_id is not null),
                  count(*) filter (where public.credit_payment_instalment_unknown(r.id, array[r.id])))
      from ruled r
  ) s;

  -- A dialog payment's legs are R3's and point at a leg; a statement
  -- payment's legs point at a bank line.
  assert not exists (select 1 from public.transactions t
                      where t.credit_payment_id is not null and t.pl_impact is true and t.deleted_at is null
                        and t.id <> pg_temp.cpbt('Q1')
                        and ((select p.pl_impact is true from public.transactions p where p.id = t.credit_payment_id)
                             <> (not exists (select 1 from public.transactions b
                                              where b.type = 'credit_payment' and b.pl_impact is not true
                                                and b.transaction_date = t.transaction_date
                                                and b.company_id = t.company_id
                                                and b.bank_id is not distinct from t.bank_id)))),
    'the dry run''s counts equal what the backfill linked: a leg is linked across the rules';
  assert v_dry = v_want,
    format('the dry run''s counts equal what the backfill linked: the dry run says %s, the seed wants %s', v_dry, v_want);
  assert v_actual = v_dry,
    format('the dry run''s counts equal what the backfill linked: the dry run says %s, the rows say %s', v_dry, v_actual);
  raise notice 'ok: the dry run''s counts equal what the backfill linked (%)', v_dry;
end $$;


-- ── the period lock is restored as found (off), even when nothing matches ──
create temporary table _cpbt_before as
  select id, credit_payment_id, credit_installment_id from public.transactions where type = 'credit_payment';
insert into public.feature_flags (name, enabled) values ('period_lock', false)
on conflict (name) do update set enabled = false;

\i :backfill

do $$
begin
  assert (select enabled from public.feature_flags where name = 'period_lock') is false,
    'the period lock is restored as found: it was off and is not now';
  assert not exists (select 1 from public.transactions t
                       join _cpbt_before b on b.id = t.id
                      where t.credit_payment_id is distinct from b.credit_payment_id
                         or t.credit_installment_id is distinct from b.credit_installment_id),
    'the period lock is restored as found: a second run changed a link';
  raise notice 'ok: the period lock is restored as found (off)';
end $$;

-- ── FlowBase: the period lock is restored as found (its row on) ──
update public.feature_flags set enabled = true where name = 'period_lock';

\i :backfill

do $$
begin
  assert (select count(*) from public.feature_flags where name = 'period_lock') = 1
     and (select enabled from public.feature_flags where name = 'period_lock') is true,
    'the period lock is restored as found: its row was on and is not now';
  assert not exists (select 1 from public.transactions t
                       join _cpbt_before b on b.id = t.id
                      where t.credit_payment_id is distinct from b.credit_payment_id
                         or t.credit_installment_id is distinct from b.credit_installment_id),
    'the period lock is restored as found: a third run changed a link';
  raise notice 'ok: the period lock is restored as found (its row on)';
end $$;

do $$ begin raise notice 'ALL TESTS PASSED'; end $$;
