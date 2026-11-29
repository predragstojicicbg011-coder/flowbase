-- ============================================================================
-- Only the administrator manages users, and nobody promotes themselves
--
-- Ported from Mintflow (20261029090000_a_profile_cannot_promote_itself.sql,
-- reviewed and live) and adapted to FlowBase. The design is
-- docs/superpowers/specs/2026-11-29-pozovi-korisnika-design.md.
--
-- WHAT IS OPEN BEFORE THIS FILE. `public.profiles` holds each user's `role`
-- and the `company_access` array that decides which companies they see. The
-- baseline gives it `GRANT ALL ... TO authenticated` and one UPDATE policy,
--
--     own_profile_update  UPDATE  {authenticated}  using (auth.uid() = id)
--
-- with no WITH CHECK, so Postgres applies the USING predicate to the new row
-- as well: a user cannot change WHOSE row it is, and nothing at all about
-- WHAT IT SAYS. Any signed-in user can run
--
--     update public.profiles set role = 'administrator' where id = auth.uid();
--
-- and be an administrator by the next page load. The same grant lets them
-- INSERT a row for an account that has none (and so pass `is_member()`) and
-- DELETE their own. This file closes all three.
--
-- AND WHAT IS MISSING. "Pozovi korisnika" on the Users screen called
-- `supabase.auth.admin.inviteUserByEmail` from the browser, which holds the
-- anon key, and Supabase refused it for everybody. The server-side path is
-- the edge function `manage-user` (same commit): it checks the caller AS THE
-- CALLER with `public.caller_is_administrator()` below and only then holds
-- the service-role key, with which it invites and writes the profile row.
-- And the administrator could not see the people he manages: the two SELECT
-- policies, `own_profile_only` and `users_read_own_profile` (an exact
-- duplicate), give everybody exactly one row, their own.
--
-- ── 1. Rows: one SELECT policy and one UPDATE policy ───────────────────────
--
-- Both old SELECT policies are dropped BY NAME and replaced by
--
--     auth.uid() = id or public.caller_is_administrator()
--
-- A USER READS THEIR OWN ROW; THE ADMINISTRATOR READS EVERY ROW. Only
-- `administrator`, not `owner` (his ruling, 2026-11-29): the user list is not
-- a company-scoped thing, and only the administrator manages users.
--
-- The UPDATE policy is re-made with an explicit WITH CHECK, so a reader sees
-- what the new row must satisfy instead of having to know the fallback rule.
-- It is still only about WHOSE row it is; WHAT a user may change is section 2.
--
-- `profiles` stays outside `members_only` (20261010090000 skips it on
-- purpose): it is how membership is decided, and a user must always be able
-- to read their own row.
--
-- ── 2. Columns: privileges, not policies ───────────────────────────────────
--
-- A policy cannot say "the role did not change": it would have to read the
-- old row, which no policy sees. Privileges can. After
--
--     revoke all on table public.profiles from authenticated, anon;
--     grant  select             on table public.profiles to authenticated;
--     grant  update (full_name) on table public.profiles to authenticated;
--
-- `role`, `company_access`, `email`, `id` and `created_at` are not columns an
-- `authenticated` caller may write at all, whatever a policy says, and INSERT,
-- DELETE and TRUNCATE are gone. Creating a user and changing a role belong to
-- `manage-user`, which holds the service-role key; `service_role` keeps every
-- grant it has. `anon` loses everything (20261008151000 already took it out
-- of the tables; this keeps a re-created table from inheriting it again).
-- `full_name` is the only thing a user may change about themselves.
--
-- `revoke all` also revokes every column privilege on the table, so a second
-- apply starts from the same place as the first.
--
-- ── 3. The helper, and why it is `security definer` ────────────────────────
--
-- A policy on `profiles` that asks "is the caller an administrator" has to
-- read `profiles`, and that read meets the same policy: Postgres answers
-- `infinite recursion detected in policy for relation "profiles"`. A security
-- definer function runs as its owner, who owns the table and is exempt from
-- its RLS while `relforcerowsecurity` is false (section 9 asserts both).
--
-- So it is a security surface of its own, built as one: it returns a BOOLEAN,
-- never the role; it takes NO argument, so it can be asked about nobody but
-- the caller; it is `stable`; it pins `search_path = public, pg_temp` with
-- `pg_temp` LAST (a definer resolves unqualified names through the CALLER's
-- path, and Postgres searches the temporary schema FIRST unless it is named,
-- so a caller who planted `pg_temp.profiles` would answer the question
-- themselves) and its body is schema-qualified as well; and it is revoked
-- from `public, anon, service_role` BY NAME (a `revoke ... from public` does
-- not remove a grant made to a named role, and Supabase's default privileges
-- grant execute on every new function to the roles by name) and granted to
-- `authenticated` alone. `manage-user` calls it with the caller's own token.
--
-- It is NOT `is_admin()`. `is_admin()` is true for administrator OR owner and
-- answers "may this person lock a period or run payroll"; this one is true
-- for administrator ALONE and answers "may this person see and manage every
-- user". Two deliberately different predicates over one table; neither
-- should be rewritten in terms of the other without deciding that again.
--
-- ── 4. The other definers over this table ──────────────────────────────────
--
-- Five functions from the baseline and 20261010090000 read `public.profiles`
-- for `auth.uid()` with their owner's rights: `is_admin()`, `is_member()`,
-- `can_write_books()`, `get_my_role()` and `has_company_access(uuid)`. Their
-- bodies, volatility and definer-ness stay their files'. Two things change:
--
--   * every one of them pins `search_path = public, pg_temp`. Before this
--     file four pin `public` alone and `has_company_access` pins nothing, and
--     `get_my_role` and `has_company_access` read an UNQUALIFIED `profiles`:
--     exactly the shape section 3 describes, latent only because nothing in
--     the application lets a caller run DDL. The pin removes the dependence
--     on that. It changes no answer for anybody who has not planted a table.
--   * `is_admin()` is revoked from `public, anon` and granted to
--     `authenticated` by name, as Mintflow did: the baseline never revoked
--     PUBLIC's implicit execute, and `anon` is a member of PUBLIC.
--
-- ── 5. What this file does not do ──────────────────────────────────────────
--
-- It changes no rows (section 8 compares the count) and carries no client
-- data (NADOGRADNJA rule 2). It does not touch `profiles_id_fkey`, which
-- references `auth.users(id)` with NO `ON DELETE` clause: an auth user cannot
-- be deleted while their profile row exists, which is why `manage-user`
-- deletes the profile row first when it withdraws a half-made invitation.
-- Section 0 asserts it, so a later file cannot slip a cascade in unnoticed.
--
-- RE-RUNNABLE: every statement is `create or replace`, `drop ... if exists`,
-- a revoke or a grant, and applying it twice leaves the same database.
--
-- ── 6. What no check here proves ───────────────────────────────────────────
--
-- That a manager's escalation UPDATE is refused and their `full_name` UPDATE
-- is not, that the administrator reads every row and an owner one, that
-- `caller_is_administrator()` and `is_admin()` disagree about an owner. Those
-- need a caller with an `auth.uid()`, and a migration has none. They are in
-- supabase/tests/samo_administrator_upravlja_korisnicima_test.sql, run as
-- `authenticated` with different callers. Every check below was watched
-- raising under a mutation aimed at it alone, on a throwaway PostgreSQL 18.6
-- built from an EMPTY database through every FlowBase migration.
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file needs before it changes anything ────────────────────
do $$
declare
  v_actual   text[];
  v_def      text;
  v_words    text[];
  v_type     "char";
  v_rel      text;
  v_fn       text;
  v_col      text;
begin
  if to_regclass('public.profiles') is null then
    raise exception 'public.profiles is not there, and every statement here acts on it. Nothing was changed -- rolling back';
  end if;

  -- The columns the grants and the policies below name, with their types.
  foreach v_col in array array['id|uuid', 'full_name|text', 'email|text', 'role|text',
                               'created_at|timestamp with time zone', 'company_access|text[]'] loop
    if not exists (select 1 from pg_attribute a
                    where a.attrelid = 'public.profiles'::regclass
                      and a.attnum > 0 and not a.attisdropped
                      and a.attname = split_part(v_col, '|', 1)
                      and format_type(a.atttypid, a.atttypmod) = split_part(v_col, '|', 2)) then
      raise exception 'public.profiles has no column % of type %, and this file grants and polices by it. Nothing was changed -- rolling back',
        split_part(v_col, '|', 1), split_part(v_col, '|', 2);
    end if;
  end loop;

  -- The role check, EXACTLY the four words: `caller_is_administrator()` and
  -- `manage-user` both trust that list. `[^']*` and not `[a-z_]+`, so a word
  -- in another spelling ('Admin', 'super-admin') is caught rather than skipped.
  select pg_get_constraintdef(c.oid) into v_def
    from pg_constraint c
   where c.conrelid = 'public.profiles'::regclass and c.contype = 'c' and c.conname = 'profiles_role_check';
  if v_def is null then
    raise exception 'public.profiles has no CHECK constraint named profiles_role_check. Nothing was changed -- rolling back';
  end if;
  select array_agg(m[1] order by m[1]) into v_words
    from regexp_matches(v_def, '''([^'']*)''', 'g') m;
  if v_words is distinct from array['administrative_assistant', 'administrator', 'manager', 'owner'] then
    raise exception 'profiles_role_check allows {%} and this file is written for {administrative_assistant,administrator,manager,owner}. Nothing was changed -- rolling back',
      array_to_string(coalesce(v_words, '{}'::text[]), ',');
  end if;

  -- The foreign key to auth.users, with NO on-delete action (see section 5 of
  -- the header: manage-user's rollback is written for exactly that).
  select c.confdeltype, c.confrelid::regclass::text into v_type, v_rel
    from pg_constraint c
   where c.conrelid = 'public.profiles'::regclass and c.contype = 'f' and c.conname = 'profiles_id_fkey';
  if v_rel is null then
    raise exception 'public.profiles has no FOREIGN KEY named profiles_id_fkey. Nothing was changed -- rolling back';
  end if;
  if v_rel <> 'auth.users' then
    raise exception 'profiles_id_fkey references % and this file is written for auth.users. Nothing was changed -- rolling back', v_rel;
  end if;
  if v_type <> 'a' then
    raise exception 'the foreign key profiles_id_fkey is ON DELETE %; with it, deleting an auth user would start deleting profile rows. Nothing was changed -- rolling back',
      case v_type when 'c' then 'CASCADE' when 'n' then 'SET NULL'
                  when 'd' then 'SET DEFAULT' when 'r' then 'RESTRICT' else v_type::text end;
  end if;

  if to_regrole('authenticated') is null or to_regrole('anon') is null or to_regrole('service_role') is null then
    raise exception 'one of the roles anon, authenticated and service_role is not there, and every grant here names them. Nothing was changed -- rolling back';
  end if;
  if to_regprocedure('auth.uid()') is null then
    raise exception 'auth.uid() is not there, and every policy here asks it. Nothing was changed -- rolling back';
  end if;

  -- The five definers section 4 pins. Asked here, by name, so a missing one
  -- is said in a sentence rather than by the first `alter function`.
  foreach v_fn in array array['public.is_admin()', 'public.is_member()', 'public.can_write_books()',
                              'public.get_my_role()', 'public.has_company_access(uuid)'] loop
    if to_regprocedure(v_fn) is null then
      raise exception '% is not there, and this file pins it. Nothing was changed -- rolling back', v_fn;
    end if;
  end loop;

  -- How many rows there are, so section 8 can say none changed.
  perform set_config('samo_admin.profiles_before', (select count(*) from public.profiles)::text, true);
end $$;

-- ── 1. Row level security ─────────────────────────────────────────────────
-- Already on since the baseline; said again so the file stands on its own.
-- Not FORCED: section 9 asserts that, because a forced RLS would make the
-- definer helper meet the policy it is used in.
alter table public.profiles enable row level security;

-- ── 2. The helper the administrator clause needs ──────────────────────────
create or replace function public.caller_is_administrator()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1
      from public.profiles p
     where p.id = auth.uid()
       and p.role = 'administrator'
  )
$fn$;

comment on function public.caller_is_administrator() is
  'True when the signed-in caller''s profile row says `administrator` (not '
  '`owner`: only the administrator sees and manages every user). Security '
  'definer because the policy that uses it guards `public.profiles` itself, '
  'and asked with the caller''s rights it would recurse. No argument, so it '
  'answers about the caller and nobody else; a boolean, never the role. '
  'Executable by `authenticated` alone. 20261129090000.';

revoke all on function public.caller_is_administrator() from public, anon, service_role;
grant execute on function public.caller_is_administrator() to authenticated;

-- ── 3. One SELECT policy: your own row, or every row for the administrator ─
drop policy if exists own_profile_only on public.profiles;
drop policy if exists users_read_own_profile on public.profiles;
drop policy if exists profiles_select_own_or_administrator on public.profiles;

create policy profiles_select_own_or_administrator on public.profiles
  for select to authenticated
  using (auth.uid() = id or public.caller_is_administrator());

-- ── 4. One UPDATE policy, with its own WITH CHECK ─────────────────────────
drop policy if exists own_profile_update on public.profiles;
drop policy if exists profiles_update_own_row on public.profiles;

create policy profiles_update_own_row on public.profiles
  for update to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- ── 5. Which columns: SELECT, and UPDATE of full_name alone ───────────────
revoke all on table public.profiles from authenticated;
revoke all on table public.profiles from anon;

grant select on table public.profiles to authenticated;
grant update (full_name) on table public.profiles to authenticated;

-- ── 6. is_admin(): by name, not through PUBLIC ────────────────────────────
revoke execute on function public.is_admin() from public, anon;
grant  execute on function public.is_admin() to authenticated;

-- ── 7. Every definer over this table pins pg_temp LAST ────────────────────
alter function public.is_admin()                 set search_path = public, pg_temp;
alter function public.is_member()                set search_path = public, pg_temp;
alter function public.can_write_books()          set search_path = public, pg_temp;
alter function public.get_my_role()              set search_path = public, pg_temp;
alter function public.has_company_access(uuid)   set search_path = public, pg_temp;

-- ── 8. Nothing was inserted or deleted ────────────────────────────────────
do $$
declare v_before bigint := current_setting('samo_admin.profiles_before')::bigint; v_now bigint;
begin
  select count(*) into v_now from public.profiles;
  if v_before <> v_now then
    raise exception 'public.profiles had % rows before this file and has % now; this file changes no rows -- rolling back', v_before, v_now;
  end if;
end $$;

-- ── 9. What the database now refuses, asked of the database ───────────────
--
-- Every claim is read out of pg_class, pg_proc, pg_policies or an aclexplode
-- of the real ACL -- the same ACL the executor consults. Where checks overlap
-- the NARROWEST is asked first, so that each one can be the one that speaks.
do $$
declare
  v_bool    boolean;
  v_text    text;
  v_text2   text;
  v_count   int;
  v_names   text[];
  v_owner   oid;
  v_relown  oid;
  v_fn      text;
  v_elems   text[];
begin
  -- RLS on, and not forced.
  select c.relrowsecurity, c.relforcerowsecurity, c.relowner into v_bool, v_text, v_relown
    from pg_class c where c.oid = 'public.profiles'::regclass;
  if not v_bool then
    raise exception 'row level security is not enabled on public.profiles; every policy here is then decoration -- rolling back';
  end if;
  if v_text::boolean then
    raise exception 'public.profiles has FORCE ROW LEVEL SECURITY; the security definer helper would then meet the policy it is used in and recurse -- rolling back';
  end if;

  -- The search_path pins, on all six definers, as a POSITION: the LAST element
  -- must be pg_temp (naming it first is the same as not naming it), and
  -- public must be in the list (pg_temp alone puts the temporary schema
  -- first by being the only thing there).
  foreach v_fn in array array['public.caller_is_administrator()', 'public.is_admin()', 'public.is_member()',
                              'public.can_write_books()', 'public.get_my_role()',
                              'public.has_company_access(uuid)'] loop
    select coalesce((select cfg from pg_proc p, unnest(coalesce(p.proconfig, '{}'::text[])) cfg
                      where p.oid = v_fn::regprocedure and cfg like 'search\_path=%'), '') into v_text;
    if v_text = '' then
      raise exception '% does not pin its search_path at all; a security definer function resolves unqualified names through the CALLER''s -- rolling back', v_fn;
    end if;
    select array_agg(btrim(btrim(e), '"') order by ord) into v_elems
      from unnest(string_to_array(substring(v_text from 'search_path=(.*)$'), ',')) with ordinality as t(e, ord);
    if v_elems[array_length(v_elems, 1)] <> 'pg_temp' then
      raise exception '% pins "%" and does not name pg_temp LAST, so Postgres searches the temporary schema before it and a caller may plant pg_temp.profiles in front of the real one -- rolling back', v_fn, v_text;
    end if;
    if not ('public' = any (v_elems)) then
      raise exception '% pins "%", which names pg_temp but not public -- rolling back', v_fn, v_text;
    end if;
    -- Still a definer: the pin is only worth asking about on one.
    select p.prosecdef into v_bool from pg_proc p where p.oid = v_fn::regprocedure;
    if not v_bool then
      raise exception '% is not security definer; % -- rolling back', v_fn,
        case when v_fn = 'public.caller_is_administrator()'
             then 'it would meet the policy it is used in and recurse'
             else 'this file hardens it on the assumption that it is' end;
    end if;
  end loop;

  -- ── The helper ──
  -- No "does it exist" check: without section 2 the comment, the grant and
  -- the policy all fail first, with Postgres's own message.
  select p.provolatile::text, p.proowner into v_text, v_owner
    from pg_proc p where p.oid = 'public.caller_is_administrator()'::regprocedure;
  if v_text <> 's' then
    raise exception 'public.caller_is_administrator() is % and must be stable -- rolling back',
      case v_text when 'v' then 'volatile' when 'i' then 'immutable' else v_text end;
  end if;
  if v_owner <> v_relown then
    select r.rolbypassrls into v_bool from pg_roles r where r.oid = v_owner;
    if not coalesce(v_bool, false) then
      raise exception 'public.caller_is_administrator() is owned by %, which neither owns public.profiles nor has bypassrls; the administrator clause would recurse -- rolling back',
        v_owner::regrole::text;
    end if;
  end if;

  -- Who may execute it: authenticated, and nobody else. A null proacl means
  -- PUBLIC holds execute implicitly.
  select p.proacl is null into v_bool from pg_proc p where p.oid = 'public.caller_is_administrator()'::regprocedure;
  if v_bool then
    raise exception 'public.caller_is_administrator() has no ACL at all, so PUBLIC may execute it implicitly -- rolling back';
  end if;
  select coalesce(array_agg(distinct acl.grantee::regrole::text), '{}'::text[]) into v_names
    from pg_proc p, aclexplode(p.proacl) acl
   where p.oid = 'public.caller_is_administrator()'::regprocedure
     and acl.privilege_type = 'EXECUTE' and acl.grantee <> p.proowner;
  if not ('authenticated' = any (v_names)) then
    raise exception 'authenticated may not execute public.caller_is_administrator(); the policy that uses it would refuse every read and manage-user every call -- rolling back';
  end if;
  -- aclexplode reports PUBLIC as grantee 0, which renders as `-`.
  if '-' = any (v_names) then
    raise exception 'public may execute public.caller_is_administrator(); a security definer function must be granted by name -- rolling back';
  end if;
  foreach v_text in array v_names loop
    if v_text <> 'authenticated' then
      raise exception '% may execute public.caller_is_administrator(), and authenticated alone should -- rolling back', v_text;
    end if;
  end loop;

  -- ── is_admin(): authenticated by name, never PUBLIC or anon ──
  select coalesce(array_agg(distinct acl.grantee::regrole::text), '{}'::text[]) into v_names
    from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
   where p.oid = 'public.is_admin()'::regprocedure
     and acl.privilege_type = 'EXECUTE' and acl.grantee <> p.proowner;
  if not ('authenticated' = any (v_names)) then
    raise exception 'authenticated may not execute public.is_admin(); every policy built on it would refuse -- rolling back';
  end if;
  if '-' = any (v_names) then
    raise exception 'public may execute public.is_admin(); it is a security definer reading public.profiles and must be granted by name -- rolling back';
  end if;
  if 'anon' = any (v_names) then
    raise exception 'anon may execute public.is_admin() -- rolling back';
  end if;

  -- ── The policies ──
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'profiles'
                and policyname = 'own_profile_only') then
    raise exception 'the old SELECT policy own_profile_only is still on public.profiles -- rolling back';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'profiles'
                and policyname = 'users_read_own_profile') then
    raise exception 'the old SELECT policy users_read_own_profile, the exact duplicate, is still on public.profiles -- rolling back';
  end if;
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'profiles'
                and policyname = 'own_profile_update') then
    raise exception 'the old UPDATE policy own_profile_update, the one with no WITH CHECK, is still on public.profiles -- rolling back';
  end if;

  -- Nothing for INSERT or DELETE, by policy either. Before the count, which
  -- a third policy would also break.
  for v_text in
    select policyname || ' for ' || cmd from pg_policies
     where schemaname = 'public' and tablename = 'profiles' and cmd not in ('SELECT', 'UPDATE')
     order by policyname
  loop
    raise exception 'public.profiles has a policy %; only SELECT and UPDATE belong to authenticated, and INSERT and DELETE to manage-user -- rolling back', v_text;
  end loop;

  select count(*) into v_count from pg_policies where schemaname = 'public' and tablename = 'profiles';
  if v_count <> 2 then
    select coalesce(string_agg(policyname || ' ' || cmd, ', ' order by policyname), '(none)') into v_text
      from pg_policies where schemaname = 'public' and tablename = 'profiles';
    raise exception 'public.profiles has % policies and this file leaves exactly 2: % -- rolling back', v_count, v_text;
  end if;

  select qual, roles::text, permissive into v_text, v_text2, v_fn from pg_policies
   where schemaname = 'public' and tablename = 'profiles'
     and policyname = 'profiles_select_own_or_administrator' and cmd = 'SELECT';
  if v_text is null then
    raise exception 'public.profiles has no SELECT policy named profiles_select_own_or_administrator -- rolling back';
  end if;
  if v_text2 <> '{authenticated}' then
    raise exception 'the SELECT policy on public.profiles is for % and must be for {authenticated} -- rolling back', v_text2;
  end if;
  if v_fn <> 'PERMISSIVE' then
    raise exception 'the SELECT policy on public.profiles is %, and as the only SELECT policy it must be PERMISSIVE or nobody reads anything -- rolling back', v_fn;
  end if;
  if position('uid() = id' in v_text) = 0 then
    raise exception 'the SELECT policy on public.profiles does not let a user read their own row -- rolling back';
  end if;
  if position('caller_is_administrator()' in v_text) = 0 then
    raise exception 'the SELECT policy on public.profiles does not let the administrator read every row, which is the Users screen -- rolling back';
  end if;

  select qual, with_check into v_text, v_text2 from pg_policies
   where schemaname = 'public' and tablename = 'profiles'
     and policyname = 'profiles_update_own_row' and cmd = 'UPDATE';
  if v_text is null then
    raise exception 'public.profiles has no UPDATE policy named profiles_update_own_row -- rolling back';
  end if;
  if v_text2 is null then
    raise exception 'the UPDATE policy profiles_update_own_row has no WITH CHECK of its own, which is the shape that hid the escalation -- rolling back';
  end if;
  if position('uid() = id' in v_text) = 0 or position('uid() = id' in v_text2) = 0
     or position('caller_is_administrator' in v_text || v_text2) > 0 then
    raise exception 'the UPDATE policy profiles_update_own_row does not confine a user to their own row in both USING and WITH CHECK -- rolling back';
  end if;

  -- ── The grants, which are what refuse the escalation ──
  -- 1. INSERT, DELETE, TRUNCATE.
  if has_table_privilege('authenticated', 'public.profiles', 'INSERT') then
    raise exception 'authenticated holds INSERT on public.profiles; creating a user belongs to manage-user, which checks the caller is the administrator -- rolling back';
  end if;
  if has_table_privilege('authenticated', 'public.profiles', 'DELETE') then
    raise exception 'authenticated holds DELETE on public.profiles; removing a user belongs to the server, not the browser -- rolling back';
  end if;
  if has_table_privilege('authenticated', 'public.profiles', 'TRUNCATE') then
    raise exception 'authenticated holds TRUNCATE on public.profiles -- rolling back';
  end if;

  -- 2. The columns, one by one, through the function the executor uses.
  if has_column_privilege('authenticated', 'public.profiles', 'role', 'UPDATE') then
    raise exception 'authenticated may update column role of public.profiles; that is the escalation this file exists to close -- rolling back';
  end if;
  if has_column_privilege('authenticated', 'public.profiles', 'company_access', 'UPDATE') then
    raise exception 'authenticated may update column company_access of public.profiles; a user could grant themselves every company -- rolling back';
  end if;
  if has_column_privilege('authenticated', 'public.profiles', 'id', 'UPDATE') then
    raise exception 'authenticated may update column id of public.profiles -- rolling back';
  end if;
  if has_column_privilege('authenticated', 'public.profiles', 'email', 'UPDATE') then
    raise exception 'authenticated may update column email of public.profiles -- rolling back';
  end if;
  if has_column_privilege('authenticated', 'public.profiles', 'created_at', 'UPDATE') then
    raise exception 'authenticated may update column created_at of public.profiles -- rolling back';
  end if;
  if not has_column_privilege('authenticated', 'public.profiles', 'full_name', 'UPDATE') then
    raise exception 'authenticated may not update full_name, which is the one column a user changes about themselves -- rolling back';
  end if;

  -- 3. At table level: SELECT, and nothing else.
  select coalesce(array_agg(distinct acl.privilege_type order by acl.privilege_type), '{}'::text[]) into v_names
    from pg_class c, aclexplode(c.relacl) acl
   where c.oid = 'public.profiles'::regclass and acl.grantee = 'authenticated'::regrole;
  if not ('SELECT' = any (v_names)) then
    raise exception 'authenticated holds no SELECT on public.profiles; nobody could read their own role and every screen would go blank -- rolling back';
  end if;
  foreach v_text in array v_names loop
    if v_text <> 'SELECT' then
      raise exception 'authenticated holds % on public.profiles; this file leaves it SELECT at table level and UPDATE on full_name alone -- rolling back', v_text;
    end if;
  end loop;

  -- 4. At column level: full_name UPDATE, and nothing else.
  select coalesce(array_agg(a.attname || ' ' || acl.privilege_type order by a.attname), '{}'::text[]) into v_names
    from pg_attribute a, aclexplode(a.attacl) acl
   where a.attrelid = 'public.profiles'::regclass and a.attnum > 0 and not a.attisdropped
     and acl.grantee = 'authenticated'::regrole;
  foreach v_text in array v_names loop
    if v_text <> 'full_name UPDATE' then
      raise exception 'authenticated may % of public.profiles, and this file grants it full_name UPDATE and nothing else -- rolling back',
        lower(split_part(v_text, ' ', 2)) || ' column ' || split_part(v_text, ' ', 1);
    end if;
  end loop;

  -- And anon holds nothing, on the table or on any column of it.
  select coalesce(array_agg(distinct acl.privilege_type), '{}'::text[]) into v_names
    from pg_class c, aclexplode(c.relacl) acl
   where c.oid = 'public.profiles'::regclass and acl.grantee = 'anon'::regrole;
  if array_length(v_names, 1) > 0 then
    raise exception 'anon holds % on public.profiles; a signed-out request carries the publishable key and nothing else -- rolling back',
      array_to_string(v_names, ', ');
  end if;
  select coalesce(array_agg(distinct acl.privilege_type), '{}'::text[]) into v_names
    from pg_attribute a, aclexplode(a.attacl) acl
   where a.attrelid = 'public.profiles'::regclass and a.attnum > 0 and not a.attisdropped
     and acl.grantee = 'anon'::regrole;
  if array_length(v_names, 1) > 0 then
    raise exception 'anon holds % on a column of public.profiles -- rolling back', array_to_string(v_names, ', ');
  end if;

  -- service_role keeps what manage-user needs: it reads, inserts (upsert),
  -- updates and deletes (the rollback) profile rows.
  foreach v_text in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
    if not has_table_privilege('service_role', 'public.profiles', v_text) then
      raise exception 'service_role may not % public.profiles, and manage-user writes the row with that key -- rolling back', v_text;
    end if;
  end loop;
end $$;

commit;
