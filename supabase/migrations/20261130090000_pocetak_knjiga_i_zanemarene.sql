-- ============================================================================
-- Books start, the opening-balance mark, one turnover date, and the
-- "ignored" state of the SEF inbox
--
-- The groundwork for the archive of SEF invoices from before the books start
-- (docs/superpowers/specs/2026-11-29-sef-arhiva-design.md). Nothing here pulls,
-- matches or shows anything; it gives the later steps four facts to stand on.
--
-- 1. BOOKS START is a setting, not a comment: `job_config.key = 'books_start'`,
--    'YYYY-MM-DD'. `job_config` is unreadable from the browser (it holds the
--    service key), so it is read through `books_start()` -- every member, and
--    the service role for the edge functions -- and written through
--    `set_books_start(date)` by the administrator alone. Unset, or anything
--    that is not a real date, reads as null, and null switches the archive
--    and the inbox mark off.
--
-- 2. THE OPENING-BALANCE MARK is a column, `invoices.opening_balance`, never a
--    rule by date: one opening invoice is dated after books start and several
--    have no number. It is set by `set_opening_balance(uuid[], boolean)`, by
--    the administrator alone.
--
--    WHY A TRIGGER AND NOT A COLUMN REVOKE. `authenticated` holds a TABLE-level
--    UPDATE on `invoices` (and INSERT). A column-level `revoke update
--    (opening_balance)` is a no-op beside a table-level grant: Postgres checks
--    the table privilege first and never looks at the column. Closing it by
--    grants would mean revoking the table UPDATE and granting every other
--    column by name, and every later migration that adds a column to
--    `invoices` would then have to remember a grant or leave the screens
--    unable to write it. So an INVOKER trigger refuses a change of the mark
--    whenever the role doing it is `authenticated` or `anon`. Inside the
--    definer function the role is the function's owner, so the function
--    passes; a direct write from the browser does not. Repeating the value it
--    already has (a screen saving the whole row) is not a change.
--
--    THE PERIOD LOCK LETS THE MARK THROUGH (ruling R2). The mark is not a
--    figure: it changes no amount, date, partner or account, and opening
--    invoices may well sit in a closed month. So `enforce_period_lock` is
--    replaced with its body word for word and ONE narrow exemption in front of
--    the lock test: table `invoices`, operation UPDATE, and the row identical
--    to the old one apart from `opening_balance`
--    (`to_jsonb(new) - 'opening_balance' = to_jsonb(old) - 'opening_balance'`).
--    A change of any other column in a locked month -- alone, or together with
--    the mark -- is refused exactly as before. The function also pins
--    `search_path = public, pg_temp` (it was `public`), as 20261129090000 did
--    for the other definers.
--
-- 3. ONE TURNOVER DATE (controller's ruling R1): `sef_inbox.turnover_date`,
--    kept by the database on insert and on every change of `ubl_xml`,
--    `delivery_date` or `sent_date`, and backfilled here:
--
--      the UBL's invoice-level `ActualDeliveryDate`  when the document is
--                                                    known and carries a real
--                                                    date,
--      else `delivery_date` (the overview's DeliveryDate),
--      else `sent_date` as a date in Belgrade.
--
--    "Invoice-level": the UBL is cut at its first `InvoiceLine` /
--    `CreditNoteLine` / `DebitNoteLine`, so a line's own delivery is never
--    taken for the invoice's, which is what the parser in
--    `src/services/sef/ublInvoice.ts` reads (`root > Delivery >
--    ActualDeliveryDate`). Any namespace prefix, or none. A hand write of the
--    column is recomputed; `authenticated` has no grant on it. The later
--    matcher, the ignore below and the screens read this column and nothing
--    else.
--
-- 4. "IGNORED" is a fifth state of `sef_inbox`, beside pending, imported,
--    dismissed and linked. It is not "dismissed": a dismissal is one person's
--    decision with its own reason; an ignored row is one that arrived with a
--    turnover before books start, and the reason is written by the database
--    ("Promet pre početka knjiga"). `sef_inbox_ignore(uuid[])` takes only
--    WAITING rows whose turnover is before books start; `sef_inbox_unignore`
--    puts them back. The bar is `can_write_books()`, who may decline a row
--    today. `ignored_at` says when; `ignored` <=> `ignored_at is not null`,
--    and since nobody holds a grant on `ignored_at`, the state cannot be
--    entered by hand.
--
--    The guard learns three things: a row becomes ignored only from pending
--    (and not booked); an ignored row goes only back to pending; back in the
--    queue, `ignored_at` and `ignored_reason` are cleared. An ignored row is
--    not bookable (`sef_inbox_mark_imported` takes only pending rows) and not
--    linkable (`sef_inbox_link_installment` likewise) until it is restored.
--    The pulls keep refreshing its SEF status and, as for every decided row,
--    leave its header figures alone.
--
-- ── WHO WRITES WHAT ──────────────────────────────────────────────────────
--
-- `authenticated` keeps exactly the column grant on `sef_inbox` it had --
-- `state, dismiss_reason, dismissed_at, restored_at` -- and gets none on the
-- three new columns. No policy on any table moves. Every new definer function
-- pins `search_path = public, pg_temp`, is revoked from public and anon, and
-- asks its caller first.
-- ============================================================================

begin;

-- ── 1. Books start ────────────────────────────────────────────────────────

create or replace function public.books_start()
returns date
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_text text;
  v_m    text[];
begin
  -- A member, or the service role (the edge functions). Anybody else: null,
  -- as if unset, so the setting says nothing to an account outside the firm.
  if not (coalesce(public.is_member(), false) or coalesce(auth.role(), '') = 'service_role') then
    return null;
  end if;

  select btrim(value) into v_text from public.job_config where key = 'books_start';
  v_m := regexp_match(coalesce(v_text, ''), '^(\d{4})-(\d{2})-(\d{2})$');
  if v_m is null then
    return null;
  end if;
  -- `make_date` refuses 30 February; that, too, is unset rather than an error
  -- on every screen that asks.
  begin
    return make_date(v_m[1]::int, v_m[2]::int, v_m[3]::int);
  exception when others then
    return null;
  end;
end $fn$;

comment on function public.books_start() is
  'The day the books start (job_config books_start), or null when unset or not a real date. Members and the service role only; anybody else reads null. 20261130090000.';

revoke all on function public.books_start() from public, anon;
grant execute on function public.books_start() to authenticated, service_role;

create or replace function public.set_books_start(p_date date)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not coalesce(public.caller_is_administrator(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo administrator može da podesi početak knjiga. Ništa nije promenjeno.';
  end if;

  if p_date is null then
    delete from public.job_config where key = 'books_start';
    return;
  end if;

  insert into public.job_config (key, value, note)
  values ('books_start', to_char(p_date, 'YYYY-MM-DD'),
          'Početak knjiga (Podešavanja → SEF). Upisuje ga set_books_start; čita books_start().')
  on conflict (key) do update set value = excluded.value, note = excluded.note;
end $fn$;

comment on function public.set_books_start(date) is
  'Sets the books start (null clears it). Administrator only. 20261130090000.';

revoke all on function public.set_books_start(date) from public, anon;
grant execute on function public.set_books_start(date) to authenticated;

-- ── 2. The opening-balance mark ───────────────────────────────────────────

alter table public.invoices
  add column if not exists opening_balance boolean not null default false;

comment on column public.invoices.opening_balance is
  'This invoice is part of the opening balance (books start). Written only by set_opening_balance; a direct change by authenticated or anon is refused by invoices_opening_balance_by_function.';

-- INVOKER on purpose: `current_user` must be the role doing the write. A
-- definer trigger would always see its own owner and refuse nothing.
create or replace function public.invoices_opening_balance_by_function()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  if current_user in ('authenticated', 'anon')
     and ((tg_op = 'INSERT' and new.opening_balance)
          or (tg_op = 'UPDATE' and new.opening_balance is distinct from old.opening_balance)) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Oznaka početnog stanja se menja samo preko podešavanja početnog stanja. Ništa nije promenjeno.';
  end if;
  return new;
end $fn$;

revoke all on function public.invoices_opening_balance_by_function() from public, anon;

drop trigger if exists invoices_opening_balance_by_function on public.invoices;
create trigger invoices_opening_balance_by_function
  before insert or update of opening_balance on public.invoices
  for each row execute function public.invoices_opening_balance_by_function();

create or replace function public.set_opening_balance(p_invoice_ids uuid[], p_value boolean)
returns int
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_n int;
begin
  if not coalesce(public.caller_is_administrator(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo administrator može da označi fakture početnog stanja. Ništa nije promenjeno.';
  end if;
  if p_value is null then
    raise exception using errcode = 'null_value_not_allowed',
      message = 'Oznaka početnog stanja je da ili ne. Ništa nije promenjeno.';
  end if;

  -- Live invoices only, and only those that change: the count is what moved.
  update public.invoices
     set opening_balance = p_value
   where id = any (coalesce(p_invoice_ids, '{}'::uuid[]))
     and deleted_at is null
     and opening_balance is distinct from p_value;
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

comment on function public.set_opening_balance(uuid[], boolean) is
  'Marks (true) or unmarks (false) live invoices as part of the opening balance; returns how many changed. Administrator only. 20261130090000.';

revoke all on function public.set_opening_balance(uuid[], boolean) from public, anon;
grant execute on function public.set_opening_balance(uuid[], boolean) to authenticated;

-- The baseline's body (20261008120000) word for word, with the R2 exemption
-- after the global switch. `create or replace` keeps the owner, the grants and
-- the four triggers that call it (invoices, passthrough, payroll_records,
-- transactions); the exemption names `invoices` and touches no other table.
create or replace function public.enforce_period_lock()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  date_col text := tg_argv[0];
  rec_new  jsonb;
  rec_old  jsonb;
  d_new    date;
  d_old    date;
  cid_new  uuid;
  cid_old  uuid;
  blocked  date;
begin
  -- Global switch. Checked first because it is the cheapest exit: when it is
  -- off the trigger does no further work.
  if not coalesce((select f.enabled from public.feature_flags f
                    where f.name = 'period_lock'), true) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- 20261130090000 (ruling R2): an invoice whose ONLY change is the
  -- opening-balance mark passes. The mark is not a figure.
  if tg_op = 'UPDATE' and tg_table_schema = 'public' and tg_table_name = 'invoices'
     and (to_jsonb(new) - 'opening_balance') = (to_jsonb(old) - 'opening_balance') then
    return new;
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    rec_new := to_jsonb(new);
    d_new   := nullif(rec_new ->> date_col, '')::date;
    cid_new := nullif(rec_new ->> 'company_id', '')::uuid;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    rec_old := to_jsonb(old);
    d_old   := nullif(rec_old ->> date_col, '')::date;
    cid_old := nullif(rec_old ->> 'company_id', '')::uuid;
  end if;

  -- Both old and new state are checked: this blocks writing INTO a locked
  -- period as well as moving a row OUT of one.
  if d_old is not null and cid_old is not null
     and exists (select 1 from public.closed_periods cp
                  where cp.company_id = cid_old
                    and cp.period = date_trunc('month', d_old)::date)
  then
    blocked := d_old;
  elsif d_new is not null and cid_new is not null
     and exists (select 1 from public.closed_periods cp
                  where cp.company_id = cid_new
                    and cp.period = date_trunc('month', d_new)::date)
  then
    blocked := d_new;
  end if;

  if blocked is not null then
    raise exception
      'Period % is locked for this company — changes are not allowed. Unlock it in Settings and try again.',
      to_char(blocked, 'YYYY-MM')
      using errcode = 'check_violation';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$function$;

-- ── 3. One turnover date ──────────────────────────────────────────────────

-- Pure: the same three inputs always give the same date (Belgrade's rules are
-- data Postgres holds, and `timezone(text, timestamptz)` is immutable).
create or replace function public.sef_turnover_date_from(
  p_ubl_xml text, p_delivery_date date, p_sent_date timestamptz)
returns date
language plpgsql
immutable
set search_path = public, pg_temp
as $fn$
declare
  v_head text;
  v_m    text[];
begin
  if p_ubl_xml is not null then
    -- The invoice-level part only: everything before the first line.
    v_head := regexp_replace(p_ubl_xml,
      '<(?:[A-Za-z_][A-Za-z0-9_.-]*:)?(?:InvoiceLine|CreditNoteLine|DebitNoteLine)[\s/>].*$', '');
    v_m := regexp_match(v_head,
      '<(?:[A-Za-z_][A-Za-z0-9_.-]*:)?ActualDeliveryDate(?:\s[^>]*)?>\s*(\d{4})-(\d{2})-(\d{2})');
    if v_m is not null then
      begin
        return make_date(v_m[1]::int, v_m[2]::int, v_m[3]::int);
      exception when others then
        null;  -- not a real date: fall through to the overview's dates
      end;
    end if;
  end if;
  return coalesce(p_delivery_date, (timezone('Europe/Belgrade', p_sent_date))::date);
end $fn$;

comment on function public.sef_turnover_date_from(text, date, timestamptz) is
  'The turnover date rule (R1): UBL invoice-level ActualDeliveryDate, else delivery_date, else sent_date in Belgrade. Used by the trigger that keeps sef_inbox.turnover_date. 20261130090000.';

revoke all on function public.sef_turnover_date_from(text, date, timestamptz) from public, anon;
grant execute on function public.sef_turnover_date_from(text, date, timestamptz) to authenticated, service_role;

alter table public.sef_inbox add column if not exists turnover_date date;

comment on column public.sef_inbox.turnover_date is
  'Turnover date, kept by the database (sef_inbox_keep_turnover_date): UBL ActualDeliveryDate, else delivery_date, else sent_date in Belgrade. The one date the matcher, the ignore rule and the screens read.';

create or replace function public.sef_inbox_keep_turnover_date()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  new.turnover_date := public.sef_turnover_date_from(new.ubl_xml, new.delivery_date, new.sent_date);
  return new;
end $fn$;

revoke all on function public.sef_inbox_keep_turnover_date() from public, anon;

drop trigger if exists sef_inbox_keep_turnover_date on public.sef_inbox;
create trigger sef_inbox_keep_turnover_date
  before insert or update of ubl_xml, delivery_date, sent_date, turnover_date on public.sef_inbox
  for each row execute function public.sef_inbox_keep_turnover_date();

-- The backfill. Touches only `turnover_date` (no state trigger fires), and only
-- rows where it differs, so a second apply writes nothing.
update public.sef_inbox
   set turnover_date = public.sef_turnover_date_from(ubl_xml, delivery_date, sent_date)
 where turnover_date is distinct from public.sef_turnover_date_from(ubl_xml, delivery_date, sent_date);

-- ── 4. The state "ignored" ────────────────────────────────────────────────

alter table public.sef_inbox
  add column if not exists ignored_at timestamptz,
  add column if not exists ignored_reason text;

comment on column public.sef_inbox.ignored_at is
  'When the row was ignored (state ignored). Written only by sef_inbox_ignore; cleared when the row goes back to the queue.';
comment on column public.sef_inbox.ignored_reason is
  'Why the row was ignored, written by sef_inbox_ignore (''Promet pre početka knjiga'').';

-- The state list is found by what it says, as 20261125110000 did: the one
-- check on the table that names 'imported'. Exactly one, or nothing is dropped.
do $$
declare
  r   record;
  v_n int;
begin
  select count(*) into v_n
    from pg_constraint
   where conrelid = 'public.sef_inbox'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) like '%''imported''%';
  if v_n <> 1 then
    raise exception 'sef_inbox carries % checks that name imported, and this file replaces exactly one state list. Read them before anything is dropped -- rolling back', v_n;
  end if;

  for r in select conname
             from pg_constraint
            where conrelid = 'public.sef_inbox'::regclass
              and contype = 'c'
              and pg_get_constraintdef(oid) like '%''imported''%'
  loop
    execute format('alter table public.sef_inbox drop constraint %I', r.conname);
  end loop;
end $$;

alter table public.sef_inbox
  add constraint sef_inbox_state_known check (state in ('pending', 'imported', 'dismissed', 'linked', 'ignored'));

alter table public.sef_inbox drop constraint if exists sef_inbox_ignored_says_when;
alter table public.sef_inbox
  add constraint sef_inbox_ignored_says_when check ((state = 'ignored') = (ignored_at is not null));

-- The guard: 20261125110000's body word for word, with the ignored rules
-- between the linked rules and the imported half.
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
    new.restored_at := now();
    return new;
  end if;

  -- Only `sef_inbox_link_installment` names the instalment, and a row is
  -- linked only with one.
  if new.state = 'linked' and old.state is distinct from 'linked'
     and new.credit_installment_id is null then
    raise exception using errcode = 'SEFLK',
      message = 'Faktura se povezuje sa ratom kredita samo izborom rate. Ništa nije promenjeno.';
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
  end if;

  return new;
end $fn$;

-- Same columns as 20261125110000: the state is what the ignored rules read.
drop trigger if exists sef_inbox_guard_state on public.sef_inbox;
create trigger sef_inbox_guard_state
  before update of state, credit_installment_id on public.sef_inbox
  for each row execute function public.sef_inbox_guard_state();

-- ── 5. Ignore and restore ─────────────────────────────────────────────────

create or replace function public.sef_inbox_ignore(p_ids uuid[])
returns int
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_start date;
  v_n     int;
begin
  -- The bar of declining a row today (`sef_inbox_decide`).
  if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da zanemari fakturu iz SEF sandučeta. Ništa nije promenjeno.';
  end if;

  v_start := public.books_start();
  if v_start is null then
    raise exception using errcode = 'SEFIG',
      message = 'Početak knjiga nije podešen, pa nijedna faktura ne može da se zanemari. Ništa nije promenjeno.';
  end if;

  -- Waiting, not booked, and a turnover strictly before books start. Any
  -- other id is left alone and not counted: "ignore all" sends the screen's
  -- whole list, and the answer is how many moved.
  update public.sef_inbox
     set state = 'ignored',
         ignored_at = now(),
         ignored_reason = 'Promet pre početka knjiga'
   where id = any (coalesce(p_ids, '{}'::uuid[]))
     and state = 'pending'
     and imported_invoice_id is null
     and turnover_date < v_start;
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

comment on function public.sef_inbox_ignore(uuid[]) is
  'Ignores waiting SEF inbox rows whose turnover_date is before books_start(); returns how many moved. can_write_books(). 20261130090000.';

revoke all on function public.sef_inbox_ignore(uuid[]) from public, anon;
grant execute on function public.sef_inbox_ignore(uuid[]) to authenticated;

create or replace function public.sef_inbox_unignore(p_ids uuid[])
returns int
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_n int;
begin
  if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da vrati zanemarenu fakturu u red. Ništa nije promenjeno.';
  end if;

  -- The guard clears ignored_at and ignored_reason and stamps restored_at;
  -- said here too, so the function reads whole.
  update public.sef_inbox
     set state = 'pending',
         ignored_at = null,
         ignored_reason = null,
         restored_at = now()
   where id = any (coalesce(p_ids, '{}'::uuid[]))
     and state = 'ignored';
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

comment on function public.sef_inbox_unignore(uuid[]) is
  'Puts ignored SEF inbox rows back in the queue; returns how many moved. can_write_books(). 20261130090000.';

revoke all on function public.sef_inbox_unignore(uuid[]) from public, anon;
grant execute on function public.sef_inbox_unignore(uuid[]) to authenticated;

-- ── 6. Checks ─────────────────────────────────────────────────────────────

do $$
declare
  v_sig  text;
  v_col  text;
  v_def  boolean;
  v_conf text[];
  v_src  text;
  v_n    int;
  v_name text;
  v_cdef text;
begin
  -- The columns, and nobody's hand on them.
  foreach v_col in array array['turnover_date', 'ignored_at', 'ignored_reason'] loop
    if not exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'sef_inbox' and column_name = v_col) then
      raise exception 'sef_inbox has no column %, which this file adds -- rolling back', v_col;
    end if;
    if has_column_privilege('authenticated', 'public.sef_inbox', v_col, 'UPDATE')
       or has_column_privilege('authenticated', 'public.sef_inbox', v_col, 'INSERT') then
      raise exception 'authenticated can write sef_inbox.% by hand -- rolling back', v_col;
    end if;
  end loop;
  if not has_column_privilege('authenticated', 'public.sef_inbox', 'state', 'UPDATE') then
    raise exception 'authenticated cannot record a decision on sef_inbox any more -- rolling back';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'invoices' and column_name = 'opening_balance'
                    and is_nullable = 'NO' and column_default = 'false') then
    raise exception 'invoices.opening_balance is missing, nullable, or not false by default -- rolling back';
  end if;

  -- One state list, house style (20261125110000).
  select count(*), min(conname) into v_n, v_name
    from pg_constraint
   where conrelid = 'public.sef_inbox'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) like '%''imported''%';
  if v_n <> 1 or v_name <> 'sef_inbox_state_known' then
    raise exception 'sef_inbox carries % state lists (first: %), and must carry exactly one, sef_inbox_state_known -- rolling back', v_n, v_name;
  end if;
  v_cdef := pg_get_constraintdef((select oid from pg_constraint
                                   where conrelid = 'public.sef_inbox'::regclass and conname = 'sef_inbox_state_known'));
  foreach v_col in array array['pending', 'imported', 'dismissed', 'linked', 'ignored'] loop
    if v_cdef not like '%''' || v_col || '''%' then
      raise exception 'sef_inbox_state_known does not admit % -- rolling back', v_col;
    end if;
  end loop;
  select pg_get_constraintdef(oid) into v_cdef
    from pg_constraint where conrelid = 'public.sef_inbox'::regclass and conname = 'sef_inbox_ignored_says_when';
  if v_cdef is null or replace(v_cdef, ' ', '') <> 'CHECK(((state=''ignored''::text)=(ignored_atISNOTNULL)))' then
    raise exception 'sef_inbox_ignored_says_when is missing or no longer says ignored <=> ignored_at (it says %) -- rolling back', v_cdef;
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.sef_inbox'::regclass and conname = 'sef_inbox_linked_says_when') then
    raise exception 'sef_inbox_linked_says_when is missing -- rolling back';
  end if;

  -- The triggers.
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sef_inbox'::regclass and tgname = 'sef_inbox_guard_state'
                    and not tgisinternal and tgenabled <> 'D'
                    and pg_get_triggerdef(oid) like '%BEFORE UPDATE OF state, credit_installment_id ON public.sef_inbox%') then
    raise exception 'sef_inbox_guard_state does not fire on state and credit_installment_id -- rolling back';
  end if;
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sef_inbox'::regclass and tgname = 'sef_inbox_keep_turnover_date'
                    and not tgisinternal and tgenabled <> 'D'
                    and pg_get_triggerdef(oid) like '%BEFORE INSERT OR UPDATE OF ubl_xml, delivery_date, sent_date, turnover_date ON public.sef_inbox FOR EACH ROW%') then
    raise exception 'sef_inbox_keep_turnover_date does not fire on insert and on ubl_xml, delivery_date, sent_date, turnover_date -- rolling back';
  end if;
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.invoices'::regclass and tgname = 'invoices_opening_balance_by_function'
                    and not tgisinternal and tgenabled <> 'D'
                    and pg_get_triggerdef(oid) like '%BEFORE INSERT OR UPDATE OF opening_balance ON public.invoices FOR EACH ROW%') then
    raise exception 'invoices_opening_balance_by_function does not fire on insert and on opening_balance -- rolling back';
  end if;
  -- The two trigger functions are INVOKER: the mark's needs current_user to be
  -- the writer.
  foreach v_sig in array array['public.invoices_opening_balance_by_function()', 'public.sef_inbox_keep_turnover_date()'] loop
    select p.prosecdef into v_def from pg_proc p where p.oid = v_sig::regprocedure;
    if v_def then
      raise exception '% is security definer and must not be -- rolling back', v_sig;
    end if;
  end loop;

  -- The period lock: still definer and pinned, still locking, the exemption
  -- exactly R2's, and still called by its four triggers.
  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_conf, v_src
    from pg_proc p where p.oid = 'public.enforce_period_lock()'::regprocedure;
  if not v_def or not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
    raise exception 'public.enforce_period_lock() is not security definer pinned to public, pg_temp -- rolling back';
  end if;
  if v_src not like '%if tg_op = ''UPDATE'' and tg_table_schema = ''public'' and tg_table_name = ''invoices''
     and (to_jsonb(new) - ''opening_balance'') = (to_jsonb(old) - ''opening_balance'') then
    return new;
  end if;%' then
    raise exception 'public.enforce_period_lock() does not carry the R2 exemption (invoices, UPDATE, only opening_balance changed) -- rolling back';
  end if;
  if v_src not like '%''Period % is locked for this company — changes are not allowed. Unlock it in Settings and try again.''%'
     or v_src not like '%from public.feature_flags f%' then
    raise exception 'public.enforce_period_lock() no longer locks as the baseline did -- rolling back';
  end if;
  select count(*) into v_n from pg_trigger
   where tgfoid = 'public.enforce_period_lock()'::regprocedure and not tgisinternal and tgenabled <> 'D';
  if v_n <> 4 then
    raise exception 'public.enforce_period_lock() is called by % triggers, and must be by the four it was (invoices, passthrough, payroll_records, transactions) -- rolling back', v_n;
  end if;

  -- The definer functions: definer, pinned, not public, not anon, asked first.
  foreach v_sig in array array['public.books_start()', 'public.set_books_start(date)',
                               'public.set_opening_balance(uuid[], boolean)',
                               'public.sef_inbox_ignore(uuid[])', 'public.sef_inbox_unignore(uuid[])',
                               'public.sef_inbox_guard_state()'] loop
    select p.prosecdef, p.proconfig into v_def, v_conf from pg_proc p where p.oid = v_sig::regprocedure;
    if not v_def then
      raise exception '% is not security definer -- rolling back', v_sig;
    end if;
    if not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
      raise exception '% does not pin search_path to public, pg_temp -- rolling back', v_sig;
    end if;
    if v_sig <> 'public.sef_inbox_guard_state()' then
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
    end if;
  end loop;
  if not has_function_privilege('service_role', 'public.books_start()', 'EXECUTE') then
    raise exception 'service_role may not execute public.books_start(); the edge functions read books start through it -- rolling back';
  end if;

  -- The caller checks, in the bodies.
  foreach v_sig in array array['public.set_books_start(date)', 'public.set_opening_balance(uuid[], boolean)'] loop
    select prosrc into v_src from pg_proc where oid = v_sig::regprocedure;
    if v_src not like '%if not coalesce(public.caller_is_administrator(), false) then%' then
      raise exception '% does not ask caller_is_administrator() first -- rolling back', v_sig;
    end if;
  end loop;
  foreach v_sig in array array['public.sef_inbox_ignore(uuid[])', 'public.sef_inbox_unignore(uuid[])'] loop
    select prosrc into v_src from pg_proc where oid = v_sig::regprocedure;
    if v_src not like '%if not coalesce(public.can_write_books(), false) then%' then
      raise exception '% does not ask can_write_books() first -- rolling back', v_sig;
    end if;
  end loop;
  select prosrc into v_src from pg_proc where oid = 'public.books_start()'::regprocedure;
  if v_src not like '%coalesce(public.is_member(), false)%' then
    raise exception 'public.books_start() does not ask is_member() -- rolling back';
  end if;
  select prosrc into v_src from pg_proc where oid = 'public.sef_inbox_ignore(uuid[])'::regprocedure;
  if v_src not like '%and state = ''pending''%' or v_src not like '%and turnover_date < v_start;%' then
    raise exception 'sef_inbox_ignore no longer takes only waiting rows with a turnover before books start -- rolling back';
  end if;
  -- The paths into imported and linked still take only waiting rows, so an
  -- ignored row is out of both.
  select prosrc into v_src from pg_proc where oid = 'public.sef_inbox_mark_imported(uuid, uuid)'::regprocedure;
  if v_src not like '%and state = ''pending''%' then
    raise exception 'sef_inbox_mark_imported no longer takes only waiting rows; an ignored row could be booked -- rolling back';
  end if;
  select prosrc into v_src from pg_proc where oid = 'public.sef_inbox_link_installment(uuid, uuid)'::regprocedure;
  if v_src not like '%if v_row.state <> ''pending'' or v_row.imported_invoice_id is not null then%' then
    raise exception 'sef_inbox_link_installment no longer takes only waiting rows; an ignored row could be linked -- rolling back';
  end if;

  -- The rule itself, on the cases it was written for.
  if public.sef_turnover_date_from('<a:Invoice><cac:Delivery><cbc:ActualDeliveryDate>2026-10-15</cbc:ActualDeliveryDate></cac:Delivery></a:Invoice>', date '2026-11-03', timestamptz '2026-11-03 08:00Z') <> date '2026-10-15'
     or public.sef_turnover_date_from('<Invoice><cbc:ActualDeliveryDate>2026-02-30</cbc:ActualDeliveryDate></Invoice>', date '2026-11-03', null) <> date '2026-11-03'
     or public.sef_turnover_date_from('<Invoice><cac:InvoiceLine><cbc:ActualDeliveryDate>2026-09-01</cbc:ActualDeliveryDate></cac:InvoiceLine></Invoice>', null, timestamptz '2026-10-31 23:30Z') <> date '2026-11-01'
     or public.sef_turnover_date_from(null, null, timestamptz '2026-10-31 22:30Z') <> date '2026-10-31'
     or public.sef_turnover_date_from(null, null, null) is not null then
    raise exception 'sef_turnover_date_from does not follow the rule UBL, then delivery_date, then sent date in Belgrade -- rolling back';
  end if;

  -- The backfill is whole.
  select count(*) into v_n from public.sef_inbox
   where turnover_date is distinct from public.sef_turnover_date_from(ubl_xml, delivery_date, sent_date);
  if v_n <> 0 then
    raise exception '% sef_inbox rows carry a turnover_date the rule does not give -- rolling back', v_n;
  end if;

  -- Still no permissive delete: an ignored row stays in the trace.
  select count(*) into v_n from pg_policies
   where schemaname = 'public' and tablename = 'sef_inbox' and cmd in ('DELETE', 'ALL') and permissive = 'PERMISSIVE';
  if v_n <> 0 then
    raise exception 'sef_inbox has a permissive delete policy; the trace must not be erasable -- rolling back';
  end if;
end $$;

commit;
