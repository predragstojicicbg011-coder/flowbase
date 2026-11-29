-- Tests for 20261129090000_samo_administrator_upravlja_korisnicima.sql.
--
-- Run in ONE transaction that is rolled back, with the migration (begin/commit
-- stripped) in front:
--   sqltest supabase/migrations/20261129090000_samo_administrator_upravlja_korisnicima.sql
--           supabase/tests/samo_administrator_upravlja_korisnicima_test.sql
-- Fixtures only (users 0d5e...e1-e5, addresses @primer.rs), always rolled
-- back. Run as the database owner. Ends with ALL TESTS PASSED.
--
-- What a migration cannot prove about itself, because it has no caller: who
-- reads which rows and who may write which columns, asked as `authenticated`
-- with a different `auth.uid()` each time, as `anon`, and as `service_role`.
--
-- Actors: e1 administrator, e2 owner, e3 manager, e4 administrative
-- assistant, e5 a signed-in account with no profile.

\set ON_ERROR_STOP on

do $$
begin
  insert into auth.users (id, instance_id, aud, role, email, created_at, updated_at)
  select x.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', x.email, now(), now()
    from (values
      ('0d5e0000-0000-4000-8000-0000000000e1', 'administrator.test@primer.rs'),
      ('0d5e0000-0000-4000-8000-0000000000e2', 'vlasnik.test@primer.rs'),
      ('0d5e0000-0000-4000-8000-0000000000e3', 'menadzer.test@primer.rs'),
      ('0d5e0000-0000-4000-8000-0000000000e4', 'asistent.test@primer.rs'),
      ('0d5e0000-0000-4000-8000-0000000000e5', 'bez.profila.test@primer.rs')) as x(id, email);
  insert into public.profiles (id, full_name, email, role, company_access) values
    ('0d5e0000-0000-4000-8000-0000000000e1', 'Test Administrator', 'administrator.test@primer.rs', 'administrator', '{}'),
    ('0d5e0000-0000-4000-8000-0000000000e2', 'Test Vlasnik',       'vlasnik.test@primer.rs',       'owner', '{}'),
    ('0d5e0000-0000-4000-8000-0000000000e3', 'Test Menadžer',      'menadzer.test@primer.rs',      'manager', '{c-test}'),
    ('0d5e0000-0000-4000-8000-0000000000e4', 'Test Asistent',      'asistent.test@primer.rs',      'administrative_assistant', '{c-test}');
end $$;

-- ══ 1. A manager cannot promote himself, and can rename himself ══════════════

set local request.jwt.claims to '{"sub":"0d5e0000-0000-4000-8000-0000000000e3","role":"authenticated"}';
set local role authenticated;

do $$
declare n int; me uuid := '0d5e0000-0000-4000-8000-0000000000e3';
begin
  begin
    update public.profiles set role = 'administrator' where id = me;
    raise exception 'FAIL 1a: a manager set his own role to administrator';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.profiles set company_access = '{c-other}' where id = me;
    raise exception 'FAIL 1b: a manager changed his own company_access';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.profiles set email = 'drugi@primer.rs' where id = me;
    raise exception 'FAIL 1c: a manager changed his own email';
  exception when insufficient_privilege then null;
  end;

  update public.profiles set full_name = 'Menadžer Novo Ime' where id = me;
  get diagnostics n = row_count;
  assert n = 1, 'FAIL 1d: a manager could not rename himself (' || n || ' rows)';

  -- Somebody else's name: the UPDATE policy finds no row.
  update public.profiles set full_name = 'Tuđe ime' where id = '0d5e0000-0000-4000-8000-0000000000e1';
  get diagnostics n = row_count;
  assert n = 0, 'FAIL 1e: a manager renamed the administrator';

  begin
    insert into public.profiles (id, email, role) values ('0d5e0000-0000-4000-8000-0000000000e5', 'bez.profila.test@primer.rs', 'administrator');
    raise exception 'FAIL 1f: a manager inserted a profile row';
  exception when insufficient_privilege then
    -- The PRIVILEGE refuses it, not only RLS (which would say "violates row-level security").
    assert sqlerrm like 'permission denied for table profiles%', 'FAIL 1f: refused by RLS alone, so INSERT is granted again: ' || sqlerrm;
  end;
  begin
    delete from public.profiles where id = me;
    raise exception 'FAIL 1g: a manager deleted his own profile row';
  exception when insufficient_privilege then null;
  end;

  assert (select count(*) from public.profiles) = 1, 'FAIL 1h: a manager reads more than his own row';
  assert (select full_name from public.profiles where id = me) = 'Menadžer Novo Ime', 'FAIL 1i: the rename did not stick';
  assert public.caller_is_administrator() = false, 'FAIL 1j: caller_is_administrator() is true for a manager';
  assert public.is_admin() = false, 'FAIL 1k: is_admin() is true for a manager';
  raise notice '1 ok';
end $$;

-- ══ 2. A planted pg_temp.profiles answers nothing ═══════════════════════════

do $$
declare me uuid := '0d5e0000-0000-4000-8000-0000000000e3';
begin
  create temp table profiles (id uuid, role text, company_access text[], email text);
  insert into pg_temp.profiles values (me, 'administrator', '{}', 'menadzer.test@primer.rs');
  assert public.caller_is_administrator() = false, 'FAIL 2a: caller_is_administrator() read the planted table';
  assert public.is_admin() = false, 'FAIL 2b: is_admin() read the planted table';
  assert public.get_my_role() = 'manager', 'FAIL 2c: get_my_role() read the planted table: ' || coalesce(public.get_my_role(), 'null');
  assert public.has_company_access(gen_random_uuid()) = false, 'FAIL 2d: has_company_access() read the planted table';
  assert public.can_write_books() = false, 'FAIL 2e: can_write_books() read the planted table';
  assert public.is_member() = true, 'FAIL 2f: is_member() lost the real row';
  drop table pg_temp.profiles;
  raise notice '2 ok';
end $$;

-- ══ 3. The owner reads only his own row, and is not the administrator ═══════

reset role;
set local request.jwt.claims to '{"sub":"0d5e0000-0000-4000-8000-0000000000e2","role":"authenticated"}';
set local role authenticated;

do $$
begin
  assert (select count(*) from public.profiles) = 1, 'FAIL 3a: an owner reads more than his own row';
  assert (select id from public.profiles) = '0d5e0000-0000-4000-8000-0000000000e2', 'FAIL 3b: an owner reads somebody else';
  assert public.caller_is_administrator() = false, 'FAIL 3c: caller_is_administrator() is true for an owner';
  assert public.is_admin() = true, 'FAIL 3d: is_admin() stopped being true for an owner';
  begin
    update public.profiles set role = 'administrator' where id = '0d5e0000-0000-4000-8000-0000000000e2';
    raise exception 'FAIL 3e: an owner set his own role to administrator';
  exception when insufficient_privilege then null;
  end;
  raise notice '3 ok';
end $$;

-- ══ 4. The administrator reads every row, and still writes no role ═════════

reset role;
set local request.jwt.claims to '{"sub":"0d5e0000-0000-4000-8000-0000000000e1","role":"authenticated"}';
set local role authenticated;

do $$
declare n int;
begin
  assert (select count(*) from public.profiles where id::text like '0d5e0000-%') = 4,
    'FAIL 4a: the administrator does not read all four rows';
  assert public.caller_is_administrator() = true, 'FAIL 4c: caller_is_administrator() is false for the administrator';
  -- Changing a role goes through manage-user, for the administrator too.
  begin
    update public.profiles set role = 'owner' where id = '0d5e0000-0000-4000-8000-0000000000e3';
    raise exception 'FAIL 4d: the administrator wrote a role from the browser';
  exception when insufficient_privilege then null;
  end;
  update public.profiles set full_name = 'Tuđe ime' where id = '0d5e0000-0000-4000-8000-0000000000e3';
  get diagnostics n = row_count;
  assert n = 0, 'FAIL 4e: the administrator renamed somebody else from the browser';
  begin
    insert into public.profiles (id, email, role) values ('0d5e0000-0000-4000-8000-0000000000e5', 'bez.profila.test@primer.rs', 'manager');
    raise exception 'FAIL 4f: the administrator inserted a profile row from the browser';
  exception when insufficient_privilege then
    assert sqlerrm like 'permission denied for table profiles%', 'FAIL 4f: refused by RLS alone, so INSERT is granted again: ' || sqlerrm;
  end;
  raise notice '4 ok';
end $$;

-- ══ 5. The assistant and an account with no profile ═════════════════════════

reset role;
set local request.jwt.claims to '{"sub":"0d5e0000-0000-4000-8000-0000000000e4","role":"authenticated"}';
set local role authenticated;

do $$
begin
  assert (select count(*) from public.profiles) = 1, 'FAIL 5a: an assistant reads more than her own row';
  assert public.caller_is_administrator() = false, 'FAIL 5b: caller_is_administrator() is true for an assistant';
  raise notice '5a ok';
end $$;

reset role;
set local request.jwt.claims to '{"sub":"0d5e0000-0000-4000-8000-0000000000e5","role":"authenticated"}';
set local role authenticated;

do $$
begin
  assert (select count(*) from public.profiles) = 0, 'FAIL 5c: an account with no profile reads a row';
  assert public.caller_is_administrator() = false, 'FAIL 5d: caller_is_administrator() is true with no profile';
  begin
    insert into public.profiles (id, email, role) values ('0d5e0000-0000-4000-8000-0000000000e5', 'bez.profila.test@primer.rs', 'administrator');
    raise exception 'FAIL 5e: an account with no profile made itself one';
  exception when insufficient_privilege then
    assert sqlerrm like 'permission denied for table profiles%', 'FAIL 5e: refused by RLS alone, so INSERT is granted again: ' || sqlerrm;
  end;
  raise notice '5b ok';
end $$;

-- ══ 6. anon: nothing ═══════════════════════════════════════════════════════

reset role;
set local request.jwt.claims to '{"role":"anon"}';
set local role anon;

do $$
declare n int;
begin
  begin
    select count(*) into n from public.profiles;
    raise exception 'FAIL 6a: anon read public.profiles (% rows)', n;
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.caller_is_administrator();
    raise exception 'FAIL 6b: anon executed caller_is_administrator()';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.is_admin();
    raise exception 'FAIL 6c: anon executed is_admin()';
  exception when insufficient_privilege then null;
  end;
  raise notice '6 ok';
end $$;

-- ══ 7. service_role, which manage-user holds, still does its work ══════════

reset role;
set local request.jwt.claims to '{"role":"service_role"}';
set local role service_role;

do $$
declare n int;
begin
  assert (select count(*) from public.profiles where id::text like '0d5e0000-%') = 4, 'FAIL 7a: service_role does not read every row';
  update public.profiles set role = 'owner', company_access = '{}' where id = '0d5e0000-0000-4000-8000-0000000000e3';
  get diagnostics n = row_count;
  assert n = 1, 'FAIL 7b: service_role could not change a role';
  insert into public.profiles (id, email, role, company_access)
  values ('0d5e0000-0000-4000-8000-0000000000e5', 'bez.profila.test@primer.rs', 'manager', '{c-test}')
  on conflict (id) do update set role = excluded.role, company_access = excluded.company_access;
  delete from public.profiles where id = '0d5e0000-0000-4000-8000-0000000000e5';
  get diagnostics n = row_count;
  assert n = 1, 'FAIL 7c: service_role could not delete a profile row';
  begin
    perform public.caller_is_administrator();
    raise exception 'FAIL 7d: service_role executed caller_is_administrator(); it would answer about nobody';
  exception when insufficient_privilege then null;
  end;
  raise notice '7 ok';
end $$;

reset role;

do $$ begin raise notice 'ALL TESTS PASSED'; end $$;
