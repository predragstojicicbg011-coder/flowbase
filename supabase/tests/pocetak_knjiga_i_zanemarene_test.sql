-- Tests for 20261130090000_pocetak_knjiga_i_zanemarene.sql.
--
-- Run in ONE transaction that is rolled back, with the migration (begin/commit
-- stripped) in front when the database lacks it:
--   begin; \i <migration>; \i supabase/tests/pocetak_knjiga_i_zanemarene_test.sql; rollback;
-- Fixtures only (company "Test firma (TEST-PK)", users 5a7f...e1-e5, invented
-- PIBs, numbers and figures, e-mails @primer.rs), always rolled back. Run as
-- the database owner. Ends with ALL TESTS PASSED.
--
-- Actors: e1 administrator, e2 owner, e3 manager, e4 administrative assistant,
-- e5 a signed-in account with no profile.
--
-- Invoices: I1, I2, I3 live expense invoices, X1 a deleted one.
-- Inbox rows (books start 01.11.2026 once set):
--   A  purchase, pending, UBL turnover 15.10.2026 (overview says 03.11.2026)
--   B  purchase, pending, overview delivery 01.11.2026 (= books start)
--   C  purchase, dismissed, delivery 01.10.2026
--   N  purchase, pending, no date at all
--   S  sales,    pending, delivery 20.10.2026
--   T  purchase, pending, sent 31.10.2026 23:30 UTC (= 01.11.2026 in Belgrade)
--   U  purchase, pending, sent 31.10.2026 22:30 UTC (= 31.10.2026 in Belgrade)
--   M  purchase, imported to I3, delivery 01.10.2026
-- Section 2b closes December 2025 (I1's month) for the period-lock exemption
-- (ruling R2); section 3b drives the two pull upserts (-9130, -9131).

\set ON_ERROR_STOP on

do $$
declare
  v_co uuid; v_pa uuid; v_cr uuid; v_inst uuid;
  v_i1 uuid; v_i2 uuid; v_i3 uuid; v_x1 uuid;
  v_a uuid; v_b uuid; v_c uuid; v_n uuid; v_s uuid; v_t uuid; v_u uuid; v_m uuid;
begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values
      ('5a7f0000-0000-4000-8000-0000000000e1', 'pk-test-e1@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000e2', 'pk-test-e2@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000e3', 'pk-test-e3@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000e4', 'pk-test-e4@primer.rs'),
      ('5a7f0000-0000-4000-8000-0000000000e5', 'pk-test-e5@primer.rs')) as x(id, email);
  insert into public.profiles (id, full_name, email, role) values
    ('5a7f0000-0000-4000-8000-0000000000e1', 'Test Administrator', 'pk-test-e1@primer.rs', 'administrator'),
    ('5a7f0000-0000-4000-8000-0000000000e2', 'Test Vlasnik',       'pk-test-e2@primer.rs', 'owner'),
    ('5a7f0000-0000-4000-8000-0000000000e3', 'Test Menadžer',      'pk-test-e3@primer.rs', 'manager'),
    ('5a7f0000-0000-4000-8000-0000000000e4', 'Test Asistent',      'pk-test-e4@primer.rs', 'administrative_assistant');

  insert into public.companies (name, country, currency) values ('Test firma (TEST-PK)', 'Srbija', 'RSD') returning id into v_co;
  insert into public.partners (name, tax_id, type) values ('Test dobavljač (TEST-PK)', '900000105', 'supplier') returning id into v_pa;

  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount)
  values (v_co, v_pa, 'PK-TEST-1', '2025-12-10', 'expense', 'RSD', 12000) returning id into v_i1;
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount)
  values (v_co, v_pa, 'PK-TEST-2', '2026-04-02', 'expense', 'RSD', 3400.50) returning id into v_i2;
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount)
  values (v_co, v_pa, 'PK-TEST-3', '2026-11-04', 'expense', 'RSD', 990) returning id into v_i3;
  insert into public.invoices (company_id, partner_id, invoice_number, invoice_date, type, currency, amount, deleted_at)
  values (v_co, v_pa, 'PK-TEST-X', '2026-03-01', 'expense', 'RSD', 50, now()) returning id into v_x1;

  insert into public.credits (company_id, name, bank, principal_amount, currency, status)
  values (v_co, 'Test kredit (TEST-PK)', 'Test banka', 100000, 'RSD', 'active') returning id into v_cr;
  insert into public.credit_installments (credit_id, installment_no, due_date, principal_amount, interest_amount, total_amount, status, paid_amount)
  values (v_cr, 1, '2026-12-31', 1000, 100, 1100, 'outstanding', 0) returning id into v_inst;

  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_name, supplier_vat_number, currency, amount, document_number,
                                delivery_date, sent_date, ubl_xml)
  values (v_co, 'purchase', -9101, '{}', 'Test dobavljač', '900000105', 'RSD', 100, 'PK-SEF-A', '2026-11-03', '2026-11-03T08:00:00Z',
          '<Invoice xmlns:cbc="urn:x" xmlns:cac="urn:y"><cbc:IssueDate>2026-11-03</cbc:IssueDate><cac:Delivery>'
          || '<cbc:ActualDeliveryDate>2026-10-15</cbc:ActualDeliveryDate></cac:Delivery></Invoice>')
  returning id into v_a;
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_name, currency, amount, document_number, delivery_date, sent_date)
  values (v_co, 'purchase', -9102, '{}', 'Test dobavljač', 'RSD', 200, 'PK-SEF-B', '2026-11-01', '2026-10-20T08:00:00Z') returning id into v_b;
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_name, currency, amount, document_number, delivery_date,
                                state, dismiss_reason, dismissed_at)
  values (v_co, 'purchase', -9103, '{}', 'Test dobavljač', 'RSD', 300, 'PK-SEF-C', '2026-10-01', 'dismissed', 'Test razlog', now()) returning id into v_c;
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_name, currency, amount, document_number)
  values (v_co, 'purchase', -9104, '{}', 'Test dobavljač', 'RSD', 400, 'PK-SEF-N') returning id into v_n;
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, customer_name, currency, amount, document_number, delivery_date, issue_date)
  values (v_co, 'sales', -9105, '{}', 'Test kupac', 'RSD', 500, 'PK-IZL-S', '2026-10-20', '2026-10-21') returning id into v_s;
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_name, currency, amount, document_number, sent_date)
  values (v_co, 'purchase', -9106, '{}', 'Test dobavljač', 'RSD', 600, 'PK-SEF-T', '2026-10-31T23:30:00Z') returning id into v_t;
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_name, currency, amount, document_number, sent_date)
  values (v_co, 'purchase', -9107, '{}', 'Test dobavljač', 'RSD', 700, 'PK-SEF-U', '2026-10-31T22:30:00Z') returning id into v_u;
  insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_name, currency, amount, document_number, delivery_date)
  values (v_co, 'purchase', -9108, '{}', 'Test dobavljač', 'RSD', 990, 'PK-SEF-M', '2026-10-01') returning id into v_m;
  update public.sef_inbox set state = 'imported', imported_invoice_id = v_i3, imported_at = now() where id = v_m;

  -- Whatever this database says about books start, the test starts unset.
  delete from public.job_config where key = 'books_start';

  perform set_config('pk.co', v_co::text, true);
  perform set_config('pk.inst', v_inst::text, true);
  perform set_config('pk.i1', v_i1::text, true);
  perform set_config('pk.i2', v_i2::text, true);
  perform set_config('pk.i3', v_i3::text, true);
  perform set_config('pk.x1', v_x1::text, true);
  perform set_config('pk.a', v_a::text, true);
  perform set_config('pk.b', v_b::text, true);
  perform set_config('pk.c', v_c::text, true);
  perform set_config('pk.n', v_n::text, true);
  perform set_config('pk.s', v_s::text, true);
  perform set_config('pk.t', v_t::text, true);
  perform set_config('pk.u', v_u::text, true);
  perform set_config('pk.m', v_m::text, true);
end $$;

-- One statement as one of the actors, under RLS, answered "sqlstate|message|result".
-- p_role 'authenticated' (p_user null = no signed-in user) or 'service_role'.
create function pg_temp.pk_as(p_user text, p_sql text, p_role text default 'authenticated') returns text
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

create function pg_temp.pk_row(p_row text) returns text
language sql as $$
  select concat_ws('/', state, coalesce(ignored_reason, 'null'),
                   case when ignored_at is null then 'no-at' else 'at' end)
    from public.sef_inbox where id = p_row::uuid
$$;

create function pg_temp.pk_ids(variadic p text[]) returns text
language sql as $$
  select format('array[%s]::uuid[]', string_agg(format('%L', current_setting('pk.' || x)), ', '))
    from unnest(p) x
$$;

-- ══ 1. Books start: read by members, written by the administrator ══════════

do $$
declare a text; who text;
begin
  assert not has_function_privilege('anon', 'public.books_start()', 'execute'), 'anon may read books start';
  assert not has_function_privilege('anon', 'public.set_books_start(date)', 'execute'), 'anon may set books start';

  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e3', 'select coalesce(public.books_start()::text, ''null'')');
  assert a = '00000||null', 'unset, manager: ' || a;

  foreach who in array array['5a7f0000-0000-4000-8000-0000000000e2',   -- owner
                             '5a7f0000-0000-4000-8000-0000000000e3',   -- manager
                             '5a7f0000-0000-4000-8000-0000000000e4',   -- assistant
                             '5a7f0000-0000-4000-8000-0000000000e5']   -- no profile
  loop
    a := pg_temp.pk_as(who, 'select public.set_books_start(''2026-11-01'')::text');
    assert a = '42501|Samo administrator može da podesi početak knjiga. Ništa nije promenjeno.|', who || ': ' || a;
  end loop;
  a := pg_temp.pk_as(null, 'select public.set_books_start(''2026-11-01'')::text');
  assert a = '42501|Samo administrator može da podesi početak knjiga. Ništa nije promenjeno.|', 'nobody: ' || a;
  assert not exists (select 1 from public.job_config where key = 'books_start'), 'a refused caller wrote books start';

  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', 'select public.set_books_start(''2026-11-01'')::text');
  assert split_part(a, '|', 1) = '00000', 'administrator set: ' || a;
  assert (select value from public.job_config where key = 'books_start') = '2026-11-01', 'stored value';

  -- Every member reads it; nobody else does.
  foreach who in array array['5a7f0000-0000-4000-8000-0000000000e1', '5a7f0000-0000-4000-8000-0000000000e2',
                             '5a7f0000-0000-4000-8000-0000000000e3', '5a7f0000-0000-4000-8000-0000000000e4']
  loop
    a := pg_temp.pk_as(who, 'select coalesce(public.books_start()::text, ''null'')');
    assert a = '00000||2026-11-01', 'member ' || who || ': ' || a;
  end loop;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e5', 'select coalesce(public.books_start()::text, ''null'')');
  assert a = '00000||null', 'no profile: ' || a;
  a := pg_temp.pk_as(null, 'select coalesce(public.books_start()::text, ''null'')');
  assert a = '00000||null', 'nobody: ' || a;
  -- The edge functions read it as the service role.
  a := pg_temp.pk_as(null, 'select coalesce(public.books_start()::text, ''null'')', 'service_role');
  assert a = '00000||2026-11-01', 'service role: ' || a;
  -- job_config itself stays unreadable to a member.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', 'select count(*)::text from public.job_config');
  assert a like '42501|%' or a = '00000||0', 'job_config readable: ' || a;

  -- Unparsable is unset.
  update public.job_config set value = 'od novembra' where key = 'books_start';
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', 'select coalesce(public.books_start()::text, ''null'')');
  assert a = '00000||null', 'unparsable: ' || a;
  update public.job_config set value = '2026-02-30' where key = 'books_start';
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', 'select coalesce(public.books_start()::text, ''null'')');
  assert a = '00000||null', 'impossible day: ' || a;

  -- Null clears.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', 'select public.set_books_start(null)::text');
  assert split_part(a, '|', 1) = '00000', 'administrator clear: ' || a;
  assert not exists (select 1 from public.job_config where key = 'books_start'), 'null did not clear';
  raise notice '1 ok';
end $$;

-- ══ 2. The opening-balance mark ═════════════════════════════════════════════

do $$
declare a text; who text;
begin
  assert (select count(*) from public.invoices where company_id = current_setting('pk.co')::uuid and opening_balance) = 0, 'default is not false';
  assert not has_function_privilege('anon', 'public.set_opening_balance(uuid[], boolean)', 'execute'), 'anon may mark';

  -- Not by hand, not even the administrator, not on insert either.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1',
    format('update public.invoices set opening_balance = true where id = %L returning id::text', current_setting('pk.i1')));
  assert a = '42501|Oznaka početnog stanja se menja samo preko podešavanja početnog stanja. Ništa nije promenjeno.|', 'by hand: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1',
    format('insert into public.invoices (company_id, invoice_number, invoice_date, type, currency, amount, opening_balance) values (%L, ''PK-TEST-9'', ''2026-11-05'', ''expense'', ''RSD'', 1, true) returning id::text', current_setting('pk.co')));
  assert a = '42501|Oznaka početnog stanja se menja samo preko podešavanja početnog stanja. Ništa nije promenjeno.|', 'insert marked: ' || a;
  -- An ordinary edit of the same invoice still goes through, and so does an
  -- edit that repeats the mark unchanged.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1',
    format('update public.invoices set note = ''PK izmena'', opening_balance = false where id = %L returning note', current_setting('pk.i1')));
  assert a = '00000||PK izmena', 'ordinary edit: ' || a;

  foreach who in array array['5a7f0000-0000-4000-8000-0000000000e2', '5a7f0000-0000-4000-8000-0000000000e3',
                             '5a7f0000-0000-4000-8000-0000000000e4', '5a7f0000-0000-4000-8000-0000000000e5']
  loop
    a := pg_temp.pk_as(who, format('select public.set_opening_balance(%s, true)::text', pg_temp.pk_ids('i1', 'i2')));
    assert a = '42501|Samo administrator može da označi fakture početnog stanja. Ništa nije promenjeno.|', who || ': ' || a;
  end loop;
  assert (select count(*) from public.invoices where company_id = current_setting('pk.co')::uuid and opening_balance) = 0, 'a refused caller marked';

  -- The administrator marks; the count is what changed; a deleted invoice is not touched.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', format('select public.set_opening_balance(%s, true)::text', pg_temp.pk_ids('i1', 'i2', 'x1')));
  assert a = '00000||2', 'mark: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', format('select public.set_opening_balance(%s, true)::text', pg_temp.pk_ids('i1', 'i2')));
  assert a = '00000||0', 'mark again: ' || a;
  assert (select opening_balance from public.invoices where id = current_setting('pk.x1')::uuid) = false, 'deleted invoice marked';
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', format('select public.set_opening_balance(%s, false)::text', pg_temp.pk_ids('i2')));
  assert a = '00000||1', 'unmark: ' || a;
  assert (select string_agg(invoice_number, ',' order by invoice_number) from public.invoices
           where company_id = current_setting('pk.co')::uuid and opening_balance) = 'PK-TEST-1', 'marks after unmark';
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', format('select public.set_opening_balance(%s, null)::text', pg_temp.pk_ids('i2')));
  assert a = '22004|Oznaka početnog stanja je da ili ne. Ništa nije promenjeno.|', 'null value: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', 'select public.set_opening_balance(null, true)::text');
  assert a = '00000||0', 'null ids: ' || a;
  -- Audited with the caller.
  assert exists (select 1 from public.audit_log where table_name = 'invoices' and record_id = current_setting('pk.i1')::uuid
                    and user_id = '5a7f0000-0000-4000-8000-0000000000e1' and (new_data ->> 'opening_balance')::boolean), 'mark not audited';
  raise notice '2 ok';
end $$;

-- ══ 2b. Who else may write the mark; the period lock lets the mark through ══

do $$
declare a text; v_state text; v_msg text;
begin
  -- The service role (an edge function) and the owner write it directly.
  a := pg_temp.pk_as(null,
    format('update public.invoices set opening_balance = true where id = %L returning opening_balance::text', current_setting('pk.i2')),
    'service_role');
  assert a = '00000||true', 'service role: ' || a;
  update public.invoices set opening_balance = false where id = current_setting('pk.i2')::uuid;
  assert (select opening_balance from public.invoices where id = current_setting('pk.i2')::uuid) = false, 'owner write';

  -- December 2025 is closed; I1 (10.12.2025) carries the mark from section 2.
  insert into public.closed_periods (company_id, period) values (current_setting('pk.co')::uuid, '2025-12-01');

  -- The mark alone passes the lock, both ways.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', format('select public.set_opening_balance(%s, false)::text', pg_temp.pk_ids('i1')));
  assert a = '00000||1', 'unmark in a closed month: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', format('select public.set_opening_balance(%s, true)::text', pg_temp.pk_ids('i1')));
  assert a = '00000||1', 'mark in a closed month: ' || a;

  -- A figure of the same invoice is still locked.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1',
    format('update public.invoices set amount = 12500 where id = %L returning id::text', current_setting('pk.i1')));
  assert a = '23514|Period 2025-12 is locked for this company — changes are not allowed. Unlock it in Settings and try again.|',
    'figure in a closed month: ' || a;
  -- And so is a figure changed together with the mark, by those who may write the mark.
  begin
    update public.invoices set opening_balance = false, amount = 12500 where id = current_setting('pk.i1')::uuid;
    v_state := '00000';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  assert v_state = '23514' and v_msg like 'Period 2025-12 is locked%', 'owner, mark + figure: ' || v_state || ' ' || coalesce(v_msg, '');
  a := pg_temp.pk_as(null,
    format('update public.invoices set opening_balance = false, note = ''PK druga izmena'' where id = %L returning id::text', current_setting('pk.i1')),
    'service_role');
  assert a like '23514|Period 2025-12 is locked%', 'service role, mark + note: ' || a;
  assert (select amount = 12000 and opening_balance and note = 'PK izmena' from public.invoices where id = current_setting('pk.i1')::uuid),
    'a refused change landed';

  delete from public.closed_periods where company_id = current_setting('pk.co')::uuid;
  raise notice '2b ok';
end $$;

-- ══ 3. One turnover date, kept by the database ═════════════════════════════

do $$
declare a text;
begin
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.a')::uuid) = '2026-10-15', 'A: UBL first';
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.b')::uuid) = '2026-11-01', 'B: delivery_date';
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.n')::uuid) is null, 'N: nothing';
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.s')::uuid) = '2026-10-20', 'S: sales delivery_date';
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.t')::uuid) = '2026-11-01', 'T: Belgrade, not UTC';
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.u')::uuid) = '2026-10-31', 'U: Belgrade';

  -- Follows the columns it is made of.
  update public.sef_inbox set delivery_date = '2026-10-29' where id = current_setting('pk.u')::uuid;
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.u')::uuid) = '2026-10-29', 'U: delivery wins over sent';
  update public.sef_inbox set ubl_xml = '<Invoice><Delivery><ActualDeliveryDate>2026-10-02</ActualDeliveryDate></Delivery></Invoice>'
   where id = current_setting('pk.u')::uuid;
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.u')::uuid) = '2026-10-02', 'U: unprefixed UBL';
  -- An impossible date in the UBL is no date; a line's delivery is not the invoice's.
  update public.sef_inbox set ubl_xml = '<Invoice><cac:Delivery><cbc:ActualDeliveryDate>2026-13-40</cbc:ActualDeliveryDate></cac:Delivery></Invoice>'
   where id = current_setting('pk.u')::uuid;
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.u')::uuid) = '2026-10-29', 'U: impossible UBL date';
  update public.sef_inbox set ubl_xml = '<Invoice><cbc:IssueDate>2026-10-30</cbc:IssueDate><cac:InvoiceLine><cac:Delivery>'
                                        || '<cbc:ActualDeliveryDate>2026-09-01</cbc:ActualDeliveryDate></cac:Delivery></cac:InvoiceLine></Invoice>'
   where id = current_setting('pk.u')::uuid;
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.u')::uuid) = '2026-10-29', 'U: line delivery taken';
  update public.sef_inbox set ubl_xml = null, delivery_date = null where id = current_setting('pk.u')::uuid;
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.u')::uuid) = '2026-10-31', 'U: back to sent';

  -- Nobody writes it: a hand write is recomputed, and authenticated may not try.
  update public.sef_inbox set turnover_date = '2020-01-01' where id = current_setting('pk.b')::uuid;
  assert (select turnover_date from public.sef_inbox where id = current_setting('pk.b')::uuid) = '2026-11-01', 'hand write kept';
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1',
    format('update public.sef_inbox set turnover_date = ''2020-01-01'' where id = %L returning id::text', current_setting('pk.b')));
  assert a like '42501|permission denied for table sef_inbox|%', 'turnover written by authenticated: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e3',
    format('select turnover_date::text from public.sef_inbox where id = %L', current_setting('pk.a')));
  assert a = '00000||2026-10-15', 'a member does not read it: ' || a;
  raise notice '3 ok';
end $$;

-- ══ 3b. The pulls keep it too: upserts, and the document arriving ══════════

do $$
declare a text; v_p uuid; v_s uuid;
begin
  -- The purchase pull, first sight and a re-read with another delivery date.
  perform public.sef_inbox_upsert(current_setting('pk.co')::uuid,
    '[{"invoiceId": -9130, "documentNumber": "PK-SEF-P", "deliveryDate": "2026-10-10", "sentDate": "2026-10-11T08:00:00Z", "status": "New"}]'::jsonb);
  select id into v_p from public.sef_inbox where company_id = current_setting('pk.co')::uuid and direction = 'purchase' and sef_invoice_id = -9130;
  assert (select turnover_date from public.sef_inbox where id = v_p) = '2026-10-10', 'purchase upsert insert';
  perform public.sef_inbox_upsert(current_setting('pk.co')::uuid,
    '[{"invoiceId": -9130, "documentNumber": "PK-SEF-P", "deliveryDate": "2026-10-12", "sentDate": "2026-10-11T08:00:00Z", "status": "New"}]'::jsonb);
  assert (select turnover_date from public.sef_inbox where id = v_p) = '2026-10-12', 'purchase upsert on conflict: delivery_date';
  perform public.sef_inbox_upsert(current_setting('pk.co')::uuid,
    '[{"invoiceId": -9130, "documentNumber": "PK-SEF-P", "sentDate": "2026-10-11T08:00:00Z", "status": "New"}]'::jsonb);
  assert (select turnover_date from public.sef_inbox where id = v_p) = '2026-10-11', 'purchase upsert on conflict: delivery gone';

  -- The document arrives the way sef-fetch-invoice and sef-pull-sales store
  -- it: a service-role update of ubl_xml. Then the UBL wins over a re-read.
  a := pg_temp.pk_as(null,
    format('update public.sef_inbox set ubl_xml = %L, ubl_fetched_at = now() where id = %L returning turnover_date::text',
           '<Invoice><cac:Delivery><cbc:ActualDeliveryDate>2026-09-30</cbc:ActualDeliveryDate></cac:Delivery></Invoice>', v_p),
    'service_role');
  assert a = '00000||2026-09-30', 'ubl arrived: ' || a;
  perform public.sef_inbox_upsert(current_setting('pk.co')::uuid,
    '[{"invoiceId": -9130, "documentNumber": "PK-SEF-P", "deliveryDate": "2026-10-20", "sentDate": "2026-10-11T08:00:00Z", "status": "Seen"}]'::jsonb);
  assert (select delivery_date from public.sef_inbox where id = v_p) = '2026-10-20', 'the re-read did not land';
  assert (select turnover_date from public.sef_inbox where id = v_p) = '2026-09-30', 'a re-read beat the UBL';

  -- The sales pull: delivery date, then without it the issue date (its sent_date).
  perform public.sef_sales_upsert(current_setting('pk.co')::uuid,
    '[{"sefInvoiceId": -9131, "documentNumber": "PK-IZL-P", "issueDate": "2026-10-05", "deliveryDate": "2026-10-04", "status": "Sent"}]'::jsonb);
  select id into v_s from public.sef_inbox where company_id = current_setting('pk.co')::uuid and direction = 'sales' and sef_invoice_id = -9131;
  assert (select turnover_date from public.sef_inbox where id = v_s) = '2026-10-04', 'sales upsert insert';
  perform public.sef_sales_upsert(current_setting('pk.co')::uuid,
    '[{"sefInvoiceId": -9131, "documentNumber": "PK-IZL-P", "issueDate": "2026-10-05", "status": "Sent"}]'::jsonb);
  assert (select turnover_date from public.sef_inbox where id = v_s) = '2026-10-05', 'sales upsert on conflict: delivery gone';
  raise notice '3b ok';
end $$;

-- ══ 4. Ignoring: who, when, which rows ══════════════════════════════════════

do $$
declare a text; who text;
begin
  assert not has_function_privilege('anon', 'public.sef_inbox_ignore(uuid[])', 'execute'), 'anon may ignore';
  assert not has_function_privilege('anon', 'public.sef_inbox_unignore(uuid[])', 'execute'), 'anon may unignore';

  -- Books start not set: nothing can be ignored.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4', format('select public.sef_inbox_ignore(%s)::text', pg_temp.pk_ids('a')));
  assert a = 'SEFIG|Početak knjiga nije podešen, pa nijedna faktura ne može da se zanemari. Ništa nije promenjeno.|', 'unset: ' || a;
  assert pg_temp.pk_row(current_setting('pk.a')) = 'pending/null/no-at', 'unset changed A';

  perform set_config('request.jwt.claims', jsonb_build_object('sub', '5a7f0000-0000-4000-8000-0000000000e1', 'role', 'authenticated')::text, true);
  insert into public.job_config (key, value) values ('books_start', '2026-11-01');
  perform set_config('request.jwt.claims', '', true);

  foreach who in array array['5a7f0000-0000-4000-8000-0000000000e3',   -- manager
                             '5a7f0000-0000-4000-8000-0000000000e5']   -- no profile
  loop
    a := pg_temp.pk_as(who, format('select public.sef_inbox_ignore(%s)::text', pg_temp.pk_ids('a')));
    assert a = '42501|Samo finansijski tim može da zanemari fakturu iz SEF sandučeta. Ništa nije promenjeno.|', who || ': ' || a;
  end loop;
  a := pg_temp.pk_as(null, format('select public.sef_inbox_ignore(%s)::text', pg_temp.pk_ids('a')));
  assert a = '42501|Samo finansijski tim može da zanemari fakturu iz SEF sandučeta. Ništa nije promenjeno.|', 'nobody: ' || a;
  assert pg_temp.pk_row(current_setting('pk.a')) = 'pending/null/no-at', 'a refused caller changed A';

  -- The assistant: only A of these qualifies. B's turnover is books start
  -- itself, C is dismissed, N has no date, T is 01.11 in Belgrade, M is booked.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4',
    format('select public.sef_inbox_ignore(%s)::text', pg_temp.pk_ids('a', 'b', 'c', 'n', 't', 'm')));
  assert a = '00000||1', 'assistant ignore: ' || a;
  assert pg_temp.pk_row(current_setting('pk.a')) = 'ignored/Promet pre početka knjiga/at', 'A: ' || pg_temp.pk_row(current_setting('pk.a'));
  assert pg_temp.pk_row(current_setting('pk.b')) = 'pending/null/no-at', 'B moved';
  assert pg_temp.pk_row(current_setting('pk.c')) = 'dismissed/null/no-at', 'C moved';
  assert pg_temp.pk_row(current_setting('pk.n')) = 'pending/null/no-at', 'N moved';
  assert pg_temp.pk_row(current_setting('pk.t')) = 'pending/null/no-at', 'T moved';
  assert pg_temp.pk_row(current_setting('pk.m')) = 'imported/null/no-at', 'M moved';
  -- Again: already ignored, nothing changes.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4', format('select public.sef_inbox_ignore(%s)::text', pg_temp.pk_ids('a')));
  assert a = '00000||0', 'ignore twice: ' || a;
  -- A sales row is ignored the same way, here by the owner.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e2', format('select public.sef_inbox_ignore(%s)::text', pg_temp.pk_ids('s')));
  assert a = '00000||1', 'owner, sales: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1', 'select public.sef_inbox_ignore(null)::text');
  assert a = '00000||0', 'null ids: ' || a;
  raise notice '4 ok';
end $$;

-- ══ 5. An ignored row is out of every path until it is restored ════════════

do $$
declare a text;
begin
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1',
    format('select public.sef_inbox_mark_imported(%L, %L)::text', current_setting('pk.a'), current_setting('pk.i2')));
  assert a like 'P0001|That row is not waiting to be booked%', 'ignored imported: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1',
    format('select public.sef_inbox_link_installment(%L, %L)::text', current_setting('pk.a'), current_setting('pk.inst')));
  assert a = 'SEFLK|Faktura ne čeka u redu: već je proknjižena, odbijena ili povezana. Ništa nije povezano.|', 'ignored linked: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4',
    format('update public.sef_inbox set state = ''dismissed'', dismiss_reason = ''x'', dismissed_at = now() where id = %L returning id::text', current_setting('pk.a')));
  assert a = 'SEFIG|Ova faktura je zanemarena. Prvo je vratite u red. Ništa nije promenjeno.|', 'ignored dismissed by hand: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4',
    format('update public.sef_inbox set state = ''imported'' where id = %L returning id::text', current_setting('pk.a')));
  assert a = 'SEFIG|Ova faktura je zanemarena. Prvo je vratite u red. Ništa nije promenjeno.|', 'ignored imported by hand: ' || a;
  assert pg_temp.pk_row(current_setting('pk.a')) = 'ignored/Promet pre početka knjiga/at', 'A moved: ' || pg_temp.pk_row(current_setting('pk.a'));

  -- Into ignored by hand: from a decided row the guard refuses, from a
  -- waiting one the check does (no ignored_at, which nobody writes by hand).
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4',
    format('update public.sef_inbox set state = ''ignored'' where id = %L returning id::text', current_setting('pk.c')));
  assert a = 'SEFIG|Zanemaruje se samo faktura koja čeka u redu. Ništa nije promenjeno.|', 'dismissed to ignored: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4',
    format('update public.sef_inbox set state = ''ignored'' where id = %L returning id::text', current_setting('pk.b')));
  assert a like '23514|%sef_inbox_ignored_says_when%', 'pending to ignored by hand: ' || a;
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4',
    format('update public.sef_inbox set ignored_at = now() where id = %L returning id::text', current_setting('pk.b')));
  assert a like '42501|permission denied for table sef_inbox|%', 'ignored_at by hand: ' || a;
  raise notice '5 ok';
end $$;

-- ══ 6. Restoring ════════════════════════════════════════════════════════════

do $$
declare a text;
begin
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e3', format('select public.sef_inbox_unignore(%s)::text', pg_temp.pk_ids('a')));
  assert a = '42501|Samo finansijski tim može da vrati zanemarenu fakturu u red. Ništa nije promenjeno.|', 'manager unignore: ' || a;
  assert pg_temp.pk_row(current_setting('pk.a')) = 'ignored/Promet pre početka knjiga/at', 'refused unignore moved A';

  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4', format('select public.sef_inbox_unignore(%s)::text', pg_temp.pk_ids('a', 'b', 'c')));
  assert a = '00000||1', 'assistant unignore: ' || a;
  assert pg_temp.pk_row(current_setting('pk.a')) = 'pending/null/no-at', 'A not restored: ' || pg_temp.pk_row(current_setting('pk.a'));
  assert (select restored_at is not null from public.sef_inbox where id = current_setting('pk.a')::uuid), 'restored_at not set';
  assert pg_temp.pk_row(current_setting('pk.c')) = 'dismissed/null/no-at', 'C moved by unignore';

  -- Restored, it is bookable again.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e1',
    format('select public.sef_inbox_mark_imported(%L, %L)::text', current_setting('pk.a'), current_setting('pk.i2')));
  assert split_part(a, '|', 1) = '00000', 'restored not importable: ' || a;

  -- The inbox's own "Vrati" (a direct update back to pending) clears it too.
  a := pg_temp.pk_as('5a7f0000-0000-4000-8000-0000000000e4',
    format('update public.sef_inbox set state = ''pending'', restored_at = now() where id = %L returning state', current_setting('pk.s')));
  assert a = '00000||pending', 'direct restore: ' || a;
  assert pg_temp.pk_row(current_setting('pk.s')) = 'pending/null/no-at', 'S: ' || pg_temp.pk_row(current_setting('pk.s'));
  raise notice '6 ok';
end $$;

-- ══ 7. The check itself ═════════════════════════════════════════════════════

do $$
declare v_state text;
begin
  begin
    insert into public.sef_inbox (company_id, sef_invoice_id, overview_json, state)
    values (current_setting('pk.co')::uuid, -9190, '{}', 'ignored');
    v_state := '00000';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
  end;
  assert v_state = '23514', 'ignored without ignored_at: ' || v_state;
  begin
    insert into public.sef_inbox (company_id, sef_invoice_id, overview_json, state, ignored_at)
    values (current_setting('pk.co')::uuid, -9191, '{}', 'pending', now());
    v_state := '00000';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
  end;
  assert v_state = '23514', 'pending with ignored_at: ' || v_state;
  begin
    insert into public.sef_inbox (company_id, sef_invoice_id, overview_json, state)
    values (current_setting('pk.co')::uuid, -9192, '{}', 'arhiva');
    v_state := '00000';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
  end;
  assert v_state = '23514', 'unknown state: ' || v_state;
  assert (select count(*) from pg_constraint where conrelid = 'public.sef_inbox'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) like '%''imported''%') = 1, 'more than one state list';
  raise notice '7 ok';
end $$;

do $$ begin raise notice 'ALL TESTS PASSED'; end $$;
