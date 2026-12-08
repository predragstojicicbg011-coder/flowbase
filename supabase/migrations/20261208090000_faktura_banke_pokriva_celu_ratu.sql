-- ============================================================================
-- A bank's invoice that bills the whole instalment (faktura banke pokriva
-- celu ratu)
--
-- docs/superpowers/specs/2026-12-08-faktura-pokriva-celu-ratu-design.md.
-- Written for all three apps; this is FlowBase's port, re-derived from
-- FlowBase's own 20261125110000 (the link) and 20261130090000 (the latest
-- guard). The owner, 2026-12-08: some banks send ONE SEF invoice that bills
-- the interest AND the principal of an instalment. Repaying principal is not
-- a supply under Article 3 of the VAT Act, and the interest is already an
-- expense the day the instalment is paid, so such an invoice is linked, not
-- booked, exactly like an interest invoice.
--
-- WHAT CHANGES
--
--   * `sef_inbox.linked_as` says what a linked invoice covers: 'interest' or
--     'instalment' (principal + interest). It is set exactly while the row is
--     linked (`sef_inbox_linked_says_what`), and every row linked today is
--     backfilled to 'interest', which is all there was.
--   * `sef_inbox_link_installment` takes a third argument,
--     `p_linked_as text default 'interest'`. The two-argument function is
--     DROPPED first: beside it, a two-argument call would be ambiguous. With
--     the default, the screens of before this file still call it correctly.
--     A value other than the two is refused with the function's own sentence.
--     Every other check is kept word for word: the caller (signed in,
--     `can_write_books()`), the instalment, the row lock, purchase only,
--     waiting only, the same company, the PIB remembered on the first link.
--   * The guard (`sef_inbox_guard_state`, 20261130090000's body) clears
--     `linked_as` wherever it clears the other link columns -- unlinked, or
--     the instalment gone under the link -- and now also fires on
--     `linked_as`: a row enters `linked` only with what it covers, and what a
--     linked row covers changes only by unlinking and linking again.
--
-- NOT HERE
--
--   * No `credit_sef_links()`: FlowBase never had it (20261125110000). Every
--     member reads `sef_inbox` (`grant select on table`), so the new column
--     is readable by the Krediti page and the inbox without a grant.
--   * No currency check: FlowBase never had one.
--   * Nothing is booked, P&L does not move, SEF is not touched.
--
-- ── WHO WRITES WHAT ──────────────────────────────────────────────────────
--
-- `authenticated` keeps exactly the column grant on `sef_inbox` it had --
-- `state, dismiss_reason, dismissed_at, restored_at` -- and gets none on
-- `linked_as`. NO POLICY OR GRANT ON A TABLE MOVES IN THIS FILE.
--
-- ── ORDER ────────────────────────────────────────────────────────────────
--
-- db push BEFORE git push: the screens of this change read `linked_as`.
--
-- ── CHECKS ───────────────────────────────────────────────────────────────
--
-- The catalogue first, then one probe on a sentinel row (sef_invoice_id -904)
-- inside a subtransaction that is always unwound by `SEFLA-PROBE-DONE`. The
-- parts that need a company, a bookkeeper or an instalment WARN and skip on a
-- database that has none. The probe acts only as a profile JOINED to
-- `auth.users`, because linking writes `credits.lender_pib`, which is audited
-- with auth.uid() into `audit_log.user_id`, a reference to `auth.users`.
-- ============================================================================

begin;

-- ── 1. The column, its two checks, the backfill ───────────────────────────

alter table public.sef_inbox add column if not exists linked_as text;

comment on column public.sef_inbox.linked_as is
  'What a linked bank invoice covers: interest, or instalment (principal + interest). Set exactly while state is linked; written only by sef_inbox_link_installment, cleared by the guard. 20261208090000.';

alter table public.sef_inbox drop constraint if exists sef_inbox_linked_as_known;
alter table public.sef_inbox
  add constraint sef_inbox_linked_as_known check (linked_as in ('interest', 'instalment'));

-- Every row linked so far was linked as interest. The guard does not fire on
-- this update (it did not yet watch linked_as when the line runs).
update public.sef_inbox
   set linked_as = 'interest'
 where state = 'linked' and linked_as is null;

update public.sef_inbox
   set linked_as = null
 where state <> 'linked' and linked_as is not null;

-- In the style of sef_inbox_linked_says_when, and both ways, as
-- sef_inbox_ignored_says_when is.
alter table public.sef_inbox drop constraint if exists sef_inbox_linked_says_what;
alter table public.sef_inbox
  add constraint sef_inbox_linked_says_what check ((state = 'linked') = (linked_as is not null));

-- ── 2. The guard ──────────────────────────────────────────────────────────
--
-- 20261130090000's body word for word, with `linked_as` cleared beside the
-- other link columns, required on the way in, and fixed while linked.

create or replace function public.sef_inbox_guard_state()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  booked   text;
  v_credit uuid;
  v_digits text;
begin
  -- The instalment is gone (the foreign key nulled the link): back to the queue.
  if old.state = 'linked' and new.state = 'linked'
     and old.credit_installment_id is not null and new.credit_installment_id is null then
    new.state := 'pending';
    new.linked_at := null;
    new.linked_by := null;
    new.linked_as := null;
    new.restored_at := now();
    return new;
  end if;

  -- Only `sef_inbox_link_installment` names the instalment and what the
  -- invoice covers, and a row is linked only with both.
  if new.state = 'linked' and old.state is distinct from 'linked'
     and (new.credit_installment_id is null or new.linked_as is null) then
    raise exception using errcode = 'SEFLK',
      message = 'Faktura se povezuje sa ratom kredita samo izborom rate. Ništa nije promenjeno.';
  end if;

  -- What a linked invoice covers changes only by unlinking and linking again
  -- (20261208090000).
  if old.state = 'linked' and new.state = 'linked'
     and new.linked_as is distinct from old.linked_as then
    raise exception using errcode = 'SEFLK',
      message = 'Šta povezana faktura pokriva menja se samo tako što se odveže i ponovo poveže. Ništa nije promenjeno.';
  end if;

  if old.state = 'linked' and new.state not in ('linked', 'pending') then
    raise exception using errcode = 'SEFLK',
      message = 'Ova faktura je povezana sa ratom kredita. Prvo je odvežite, čime se vraća u red.';
  end if;

  -- Ignored (20261130090000): entered only from the queue, left only back to it.
  if new.state = 'ignored' and old.state is distinct from 'ignored'
     and (old.state is distinct from 'pending' or old.imported_invoice_id is not null) then
    raise exception using errcode = 'SEFIG',
      message = 'Zanemaruje se samo faktura koja čeka u redu. Ništa nije promenjeno.';
  end if;

  if old.state = 'ignored' and new.state not in ('ignored', 'pending') then
    raise exception using errcode = 'SEFIG',
      message = 'Ova faktura je zanemarena. Prvo je vratite u red. Ništa nije promenjeno.';
  end if;

  if old.state = 'ignored' and new.state = 'pending' then
    new.ignored_at := null;
    new.ignored_reason := null;
    new.restored_at := now();
  end if;

  -- 20261015100000's half, word for word: guarded on WHERE THE ROW IS GOING.
  if new.state = 'pending' and old.imported_invoice_id is not null then
    select coalesce(invoice_number, old.imported_invoice_id::text)
      into booked
      from public.invoices
     where id = old.imported_invoice_id
       and deleted_at is null;

    if found then
      raise exception
        'This invoice is already booked as %. Remove it from the ledger first, then put this row back in the queue.',
        booked;
    end if;

    new.imported_invoice_id := null;
    new.imported_at := null;
  end if;

  -- Unlinked: back in the queue with nothing pointing anywhere.
  if new.state = 'pending' and old.state = 'linked' then
    -- The PIB on the credit was LEARNED from links. When this was the last
    -- linked invoice from that PIB on that credit, a mistaken link must not
    -- leave a lasting proposal behind, so the credit forgets it. An instalment
    -- regenerated away (above) says nothing about the bank, and keeps it.
    select i.credit_id into v_credit
      from public.credit_installments i where i.id = old.credit_installment_id;
    v_digits := regexp_replace(coalesce(old.supplier_vat_number, ''), '\D', '', 'g');
    if v_credit is not null and v_digits <> ''
       and not exists (
         select 1
           from public.sef_inbox s
           join public.credit_installments i on i.id = s.credit_installment_id
          where s.state = 'linked' and s.id <> old.id and i.credit_id = v_credit
            and regexp_replace(coalesce(s.supplier_vat_number, ''), '\D', '', 'g') = v_digits) then
      update public.credits
         set lender_pib = null
       where id = v_credit
         and regexp_replace(coalesce(lender_pib, ''), '\D', '', 'g') = v_digits;
    end if;

    new.credit_installment_id := null;
    new.linked_at := null;
    new.linked_by := null;
    new.linked_as := null;
  end if;

  return new;
end $fn$;

-- The columns of 20261125110000, and linked_as.
drop trigger if exists sef_inbox_guard_state on public.sef_inbox;
create trigger sef_inbox_guard_state
  before update of state, credit_installment_id, linked_as on public.sef_inbox
  for each row execute function public.sef_inbox_guard_state();

-- ── 3. The one way into `linked`, saying what the invoice covers ──────────

drop function if exists public.sef_inbox_link_installment(uuid, uuid);

create or replace function public.sef_inbox_link_installment(
  p_id uuid, p_installment_id uuid, p_linked_as text default 'interest')
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_row     record;
  v_credit  uuid;
  v_company uuid;
  v_pib     text;
begin
  if auth.uid() is null then
    raise exception using errcode = 'SEFLK',
      message = 'Prijavite se: zahtev nije nosio prijavljenog korisnika. Ništa nije povezano.';
  end if;
  -- The bar of `sef_inbox_decide` and `sef_inbox_mark_imported`.
  if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da poveže SEF fakturu sa ratom kredita. Ništa nije povezano.';
  end if;
  -- What the invoice covers: the interest, or the whole instalment.
  if p_linked_as is null or p_linked_as not in ('interest', 'instalment') then
    raise exception using errcode = 'SEFLK',
      message = 'Faktura pokriva ili samo kamatu rate ili celu ratu (glavnicu + kamatu); drugo nije moguće. Ništa nije povezano.';
  end if;

  select c.id, c.company_id
    into v_credit, v_company
    from public.credit_installments i
    join public.credits c on c.id = i.credit_id
   where i.id = p_installment_id
     for share of i;
  if not found then
    raise exception using errcode = 'SEFLK',
      message = 'Ta rata kredita ne postoji. Ništa nije povezano.';
  end if;

  -- Locked, so two clicks cannot both find it pending.
  select s.state, s.imported_invoice_id, s.company_id, s.direction, s.supplier_vat_number
    into v_row
    from public.sef_inbox s
   where s.id = p_id
     for update;
  if not found then
    raise exception using errcode = 'SEFLK',
      message = 'Taj red SEF sandučeta ne postoji. Ništa nije povezano.';
  end if;
  if v_row.direction is distinct from 'purchase' then
    raise exception using errcode = 'SEFLK',
      message = 'Sa ratom kredita se povezuje samo ulazna faktura, a ova je izlazna. Ništa nije povezano.';
  end if;
  if v_row.state <> 'pending' or v_row.imported_invoice_id is not null then
    raise exception using errcode = 'SEFLK',
      message = 'Faktura ne čeka u redu: već je proknjižena, odbijena ili povezana. Ništa nije povezano.';
  end if;
  if v_row.company_id is distinct from v_company then
    raise exception using errcode = 'SEFLK',
      message = 'Faktura je upućena drugoj firmi, a ne onoj čiji je kredit. Ništa nije povezano.';
  end if;
  -- The currency is NOT compared: an interest invoice in dinars on a EUR
  -- credit is the ordinary case (owner, 2026-11-25).

  update public.sef_inbox
     set state = 'linked',
         credit_installment_id = p_installment_id,
         linked_at = now(),
         linked_by = auth.uid(),
         linked_as = p_linked_as
   where id = p_id;

  -- The bank is remembered on the first link and never overwritten.
  v_pib := nullif(regexp_replace(coalesce(v_row.supplier_vat_number, ''), '\D', '', 'g'), '');
  if v_pib is not null then
    update public.credits
       set lender_pib = v_pib
     where id = v_credit
       and lender_pib is null;
  end if;
end $fn$;

comment on function public.sef_inbox_link_installment(uuid, uuid, text) is
  'Links a waiting purchase row of the SEF inbox to a credit instalment, as interest (default) or as the whole instalment. Books nothing. can_write_books(). 20261208090000.';

revoke all on function public.sef_inbox_link_installment(uuid, uuid, text) from public, anon;
grant execute on function public.sef_inbox_link_installment(uuid, uuid, text) to authenticated;

-- ── 4. Checks ─────────────────────────────────────────────────────────────

do $$
declare
  v_sig    text := 'public.sef_inbox_link_installment(uuid, uuid, text)';
  v_def    boolean;
  v_conf   text[];
  v_src    text;
  v_args   text;
  v_cdef   text;
  v_n      int;
  v_company uuid;
  v_seer   uuid;
  v_inst   uuid;
  v_owner  uuid;
  v_probe  uuid;
  v_state  text;
  v_as     text;
  v_link   uuid;
begin
  -- ── The catalogue ──
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'sef_inbox' and column_name = 'linked_as') then
    raise exception 'sef_inbox has no column linked_as, which this file adds -- rolling back';
  end if;
  if has_column_privilege('authenticated', 'public.sef_inbox', 'linked_as', 'UPDATE')
     or has_column_privilege('authenticated', 'public.sef_inbox', 'linked_as', 'INSERT') then
    raise exception 'authenticated can write sef_inbox.linked_as by hand; it is written by sef_inbox_link_installment alone -- rolling back';
  end if;
  if not has_column_privilege('authenticated', 'public.sef_inbox', 'linked_as', 'SELECT') then
    raise exception 'authenticated cannot read sef_inbox.linked_as, and the screens read it -- rolling back';
  end if;
  if not has_column_privilege('authenticated', 'public.sef_inbox', 'state', 'UPDATE') then
    raise exception 'authenticated cannot record a decision on sef_inbox any more -- rolling back';
  end if;

  select pg_get_constraintdef(oid) into v_cdef
    from pg_constraint where conrelid = 'public.sef_inbox'::regclass and conname = 'sef_inbox_linked_as_known';
  if v_cdef is null or v_cdef not like '%''interest''%' or v_cdef not like '%''instalment''%' then
    raise exception 'sef_inbox_linked_as_known is missing or does not name interest and instalment (it says %) -- rolling back', v_cdef;
  end if;
  select pg_get_constraintdef(oid) into v_cdef
    from pg_constraint where conrelid = 'public.sef_inbox'::regclass and conname = 'sef_inbox_linked_says_what';
  if v_cdef is null or replace(v_cdef, ' ', '') <> 'CHECK(((state=''linked''::text)=(linked_asISNOTNULL)))' then
    raise exception 'sef_inbox_linked_says_what is missing or no longer says linked <=> linked_as (it says %) -- rolling back', v_cdef;
  end if;
  -- The checks this file keeps.
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.sef_inbox'::regclass and conname = 'sef_inbox_linked_says_when')
     or not exists (select 1 from pg_constraint
                  where conrelid = 'public.sef_inbox'::regclass and conname = 'sef_inbox_ignored_says_when')
     or not exists (select 1 from pg_constraint
                  where conrelid = 'public.sef_inbox'::regclass and conname = 'sef_inbox_state_known') then
    raise exception 'one of sef_inbox_linked_says_when, sef_inbox_ignored_says_when, sef_inbox_state_known is missing -- rolling back';
  end if;
  select count(*) into v_n from public.sef_inbox where (state = 'linked') <> (linked_as is not null);
  if v_n <> 0 then
    raise exception '% sef_inbox rows say linked without what they cover, or the reverse -- rolling back', v_n;
  end if;

  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sef_inbox'::regclass and tgname = 'sef_inbox_guard_state'
                    and not tgisinternal and tgenabled <> 'D'
                    and pg_get_triggerdef(oid) like '%BEFORE UPDATE OF state, credit_installment_id, linked_as ON public.sef_inbox FOR EACH ROW%') then
    raise exception 'sef_inbox_guard_state does not fire on state, credit_installment_id and linked_as -- rolling back';
  end if;

  -- One link function, three arguments, the third defaulting to interest.
  if to_regprocedure('public.sef_inbox_link_installment(uuid, uuid)') is not null then
    raise exception 'the two-argument sef_inbox_link_installment still exists; a two-argument call would be ambiguous -- rolling back';
  end if;
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'sef_inbox_link_installment';
  if v_n <> 1 then
    raise exception 'there are % functions named sef_inbox_link_installment, and must be one -- rolling back', v_n;
  end if;
  select pg_get_function_arguments(v_sig::regprocedure) into v_args;
  if v_args <> 'p_id uuid, p_installment_id uuid, p_linked_as text DEFAULT ''interest''::text' then
    raise exception 'sef_inbox_link_installment takes (%), not (p_id uuid, p_installment_id uuid, p_linked_as text default interest) -- rolling back', v_args;
  end if;

  foreach v_args in array array[v_sig, 'public.sef_inbox_guard_state()'] loop
    select p.prosecdef, p.proconfig into v_def, v_conf from pg_proc p where p.oid = v_args::regprocedure;
    if not v_def then
      raise exception '% is not security definer -- rolling back', v_args;
    end if;
    if not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
      raise exception '% does not pin search_path to public, pg_temp -- rolling back', v_args;
    end if;
  end loop;
  if (select p.proacl is null from pg_proc p where p.oid = v_sig::regprocedure)
     or has_function_privilege('public', v_sig, 'EXECUTE') then
    raise exception 'public may execute % -- rolling back', v_sig;
  end if;
  if has_function_privilege('anon', v_sig, 'EXECUTE') then
    raise exception 'anon may execute % -- rolling back', v_sig;
  end if;
  if not has_function_privilege('authenticated', v_sig, 'EXECUTE') then
    raise exception 'authenticated may not execute %, and the screens call it as that role -- rolling back', v_sig;
  end if;

  -- The bodies, for a database where the probe below has nothing to act on.
  select prosrc into v_src from pg_proc where oid = v_sig::regprocedure;
  if v_src not like '%if auth.uid() is null then%'
     or v_src not like '%if not coalesce(public.can_write_books(), false) then%' then
    raise exception 'sef_inbox_link_installment does not ask for a signed-in bookkeeper first -- rolling back';
  end if;
  if v_src not like '%v_row.direction is distinct from ''purchase''%' then
    raise exception 'sef_inbox_link_installment does not refuse a sales row -- rolling back';
  end if;
  if v_src not like '%if v_row.state <> ''pending'' or v_row.imported_invoice_id is not null then%' then
    raise exception 'sef_inbox_link_installment no longer takes only waiting rows -- rolling back';
  end if;
  if v_src not like '%if v_row.company_id is distinct from v_company then%'
     or v_src not like '%for share of i;%' or v_src not like '%for update;%' then
    raise exception 'sef_inbox_link_installment lost its company check or one of its locks -- rolling back';
  end if;
  if v_src not like '%if p_linked_as is null or p_linked_as not in (''interest'', ''instalment'') then%'
     or v_src not like '%linked_as = p_linked_as%' then
    raise exception 'sef_inbox_link_installment does not check and write what the invoice covers -- rolling back';
  end if;
  if v_src not like '%set lender_pib = v_pib%' then
    raise exception 'sef_inbox_link_installment no longer remembers the bank''s PIB -- rolling back';
  end if;
  select prosrc into v_src from pg_proc where oid = 'public.sef_inbox_guard_state()'::regprocedure;
  if (length(v_src) - length(replace(v_src, 'new.linked_as := null;', ''))) / length('new.linked_as := null;') <> 2 then
    raise exception 'sef_inbox_guard_state does not clear linked_as on both ways out of linked -- rolling back';
  end if;
  if v_src not like '%new.ignored_at := null;%' or v_src not like '%This invoice is already booked as %' then
    raise exception 'sef_inbox_guard_state lost its ignored or imported half -- rolling back';
  end if;

  select count(*) into v_n from pg_policies
   where schemaname = 'public' and tablename = 'sef_inbox' and cmd in ('DELETE', 'ALL') and permissive = 'PERMISSIVE';
  if v_n <> 0 then
    raise exception 'sef_inbox has a permissive delete policy; the trace must not be erasable -- rolling back';
  end if;

  -- ── The behaviour, on a sentinel row, always unwound ──
  select c.id into v_company from public.companies c order by c.id limit 1;
  if v_company is null then
    raise warning 'no company in public.companies, so the link with what it covers is not probed here; the catalogue checks above stand';
    raise notice 'sef_inbox linked_as ready';
    return;
  end if;

  begin
    insert into public.sef_inbox (company_id, direction, sef_invoice_id, overview_json, supplier_vat_number,
                                  currency, amount, document_number)
    values (v_company, 'purchase', -904, '{}'::jsonb, '900000904', 'XXX', 1.00, 'SEFLA-PROBE')
    returning id into v_probe;

    -- A bookkeeper whose sign-in account still exists (see the header).
    select p.id into v_seer
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.role in ('administrator', 'owner', 'administrative_assistant')
     order by p.id limit 1;
    if v_seer is null then
      raise warning 'no administrator, owner or assistant with a sign-in account, so the link with what it covers is not probed here';
      raise exception 'SEFLA-PROBE-DONE';
    end if;
    perform set_config('request.jwt.claim.sub', v_seer::text, true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_seer::text)::text, true);

    select i.id, c.company_id into v_inst, v_owner
      from public.credit_installments i
      join public.credits c on c.id = i.credit_id
     where c.company_id is not null
     order by i.id limit 1;
    if v_inst is null then
      raise warning 'no credit instalment in public.credit_installments, so the link with what it covers is not probed here';
      raise exception 'SEFLA-PROBE-DONE';
    end if;
    update public.sef_inbox set company_id = v_owner where id = v_probe;

    -- (1) Linked by hand with the instalment but without what it covers: refused.
    begin
      update public.sef_inbox set state = 'linked', credit_installment_id = v_inst, linked_at = now() where id = v_probe;
      raise exception 'GUARD FAILED: a row was marked linked without what it covers';
    exception when others then
      if sqlerrm <> 'Faktura se povezuje sa ratom kredita samo izborom rate. Ništa nije promenjeno.' then raise; end if;
    end;

    -- (2) A value that is neither: refused in the function's words.
    begin
      perform public.sef_inbox_link_installment(v_probe, v_inst, 'principal');
      raise exception 'GUARD FAILED: an invoice was linked as principal';
    exception when others then
      if sqlerrm <> 'Faktura pokriva ili samo kamatu rate ili celu ratu (glavnicu + kamatu); drugo nije moguće. Ništa nije povezano.' then raise; end if;
    end;

    -- (3) The two-argument call of the screens before this file: interest.
    perform public.sef_inbox_link_installment(p_id => v_probe, p_installment_id => v_inst);
    select state, linked_as, credit_installment_id into v_state, v_as, v_link from public.sef_inbox where id = v_probe;
    if v_state <> 'linked' or v_as is distinct from 'interest' or v_link is distinct from v_inst then
      raise exception 'a two-argument link left state %, linked_as %, instalment % -- rolling back', v_state, v_as, v_link;
    end if;

    -- (4) What it covers does not change while linked.
    begin
      update public.sef_inbox set linked_as = 'instalment' where id = v_probe;
      raise exception 'GUARD FAILED: what a linked invoice covers was changed in place';
    exception when others then
      if sqlerrm <> 'Šta povezana faktura pokriva menja se samo tako što se odveže i ponovo poveže. Ništa nije promenjeno.' then raise; end if;
    end;

    -- (5) Unlinked: linked_as goes with the rest of the link.
    update public.sef_inbox set state = 'pending', restored_at = now() where id = v_probe;
    select state, linked_as into v_state, v_as from public.sef_inbox where id = v_probe;
    if v_state <> 'pending' or v_as is not null then
      raise exception 'unlinking left state %, linked_as % -- rolling back', v_state, v_as;
    end if;

    -- (6) Linked as the whole instalment.
    perform public.sef_inbox_link_installment(v_probe, v_inst, 'instalment');
    select state, linked_as into v_state, v_as from public.sef_inbox where id = v_probe;
    if v_state <> 'linked' or v_as is distinct from 'instalment' then
      raise exception 'linking as the whole instalment left state %, linked_as % -- rolling back', v_state, v_as;
    end if;

    -- (7) The instalment gone under the link: back in the queue, linked_as cleared.
    update public.sef_inbox set credit_installment_id = null where id = v_probe;
    select state, linked_as into v_state, v_as from public.sef_inbox where id = v_probe;
    if v_state <> 'pending' or v_as is not null then
      raise exception 'a link whose instalment went left state %, linked_as % -- rolling back', v_state, v_as;
    end if;

    raise exception 'SEFLA-PROBE-DONE';
  exception when others then
    if sqlerrm <> 'SEFLA-PROBE-DONE' then raise; end if;
  end;

  if exists (select 1 from public.sef_inbox where sef_invoice_id = -904) then
    raise exception 'the probe row -904 survived its probe -- rolling back';
  end if;

  raise notice 'sef_inbox linked_as ready';
end $$;

commit;
