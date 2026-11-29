-- ============================================================================
-- The archive of SEF invoices from before books start, and the matcher that
-- recognizes opening-balance invoices
--
-- docs/superpowers/specs/2026-11-29-sef-arhiva-design.md, approach A. Stands
-- on 20261130090000 (books_start(), invoices.opening_balance,
-- sef_turnover_date_from, sef_inbox.turnover_date, the state 'ignored').
--
-- 1. `sef_archive` holds SEF invoices, purchase and sales, dated from 1 January
--    of the books-start year up to the day before books start. NO EXISTING
--    FLOW READS IT: not the inbox, not booking, not the cron pulls, not a
--    report. Only the partner card and the linking screen will. So an archive
--    invoice can never be booked by accident, which is the whole reason it is
--    a table of its own and not a state of `sef_inbox` (spec, approach B).
--    An invoice already in `sef_inbox` never enters it: it is in the books or
--    in the queue already. Members with access to the company read it; only
--    the service role (the `sef-archive` edge function) writes it.
--
-- 2. `sef_archive_runs` is the pull's cursor, one row per company and
--    direction: the window it is reading, the last month read to the end and,
--    for sales (SEF lists issued invoices only as ids), the ids of the next
--    month still to fetch. A table of its own rather than rows in
--    `processor_sync_runs`: that table is keyed by day and keeps counts, and
--    has nowhere to keep a list of ids.
--
-- 3. ONE MATCHER, `opening_match(...)`, says "this SEF invoice is that opening
--    invoice". It is used by the archive pull (`sef_archive_link`) and by the
--    regular inbox pulls (`sef_inbox_link_opening`), so the two never
--    disagree. Candidates: live invoices of the company marked
--    `opening_balance`, of the direction's type (purchase -> expense, sales ->
--    revenue), whose partner's PIB is the SEF invoice's (digits only, so
--    'RS100000001' is '100000001'), in the same currency (none is dinars,
--    ruling R4), of the same KIND (a
--    credit note only ever with a credit note), and with no SEF invoice linked
--    to them yet. Of those:
--
--      SURE      same number key (`invoice_number_key`: letters and digits,
--                lower case), |amount| equal within 0.01 (credit notes are
--                negative in the books and positive on SEF), and NO OTHER
--                candidate with that number key;
--      PROPOSAL  the same number key with another amount (an opening invoice
--                that is the remainder after earlier payments), or two
--                candidates with that number key (duplicate partners);
--                the same amount and one number containing the other; an
--                opening invoice without a number and the same amount.
--
--    A sure match is written as an `imported` row of `sef_inbox` naming the
--    invoice, exactly like the 108 linked by hand before, so the PDF, the
--    document viewer and the voided warning work with no change to the
--    invoice. In the archive the row is then gone: it IS the opening invoice.
--    A proposal waits for the administrator (`sef_archive_decide`); a
--    rejection is remembered and never proposed again. NO GUESSING ON THE SEF
--    SIDE EITHER: when two live SEF invoices are each the sure match of the
--    same opening invoice, neither is linked: two archive rows both carry it
--    as a proposal; two waiting inbox rows both stay waiting. A voided SEF
--    invoice does not compete, since it is never linked automatically.
--
-- 4. AUTOMATIC STEPS NEVER LINK A VOIDED INVOICE. A SEF status of Cancelled,
--    Storno or Rejected (the list `sef_inbox_mark_imported` uses) turns a sure
--    match into a proposal; the administrator decides.
--
-- ── WHO WRITES WHAT ──────────────────────────────────────────────────────
--
-- `authenticated` reads both tables (members with access to the company) and
-- writes neither. `anon` gets nothing. The service role writes them, through
-- `sef_archive_upsert` and `sef_archive_link` or directly (the cursor).
-- `sef_archive_decide` is the administrator's. Every new definer function
-- pins `search_path = public, pg_temp`, is revoked from public and anon, and
-- asks its caller first. The matcher and the unmatched-partner list are
-- INVOKER: they run under the caller's own row security.
-- ============================================================================

begin;

-- ── 1. The archive ───────────────────────────────────────────────────────

create table if not exists public.sef_archive (
  id                          uuid primary key default gen_random_uuid(),
  company_id                  uuid not null references public.companies (id) on delete cascade,
  direction                   text not null check (direction in ('purchase', 'sales')),
  sef_invoice_id              bigint not null,

  -- The header, in one shape for both directions: the partner is the supplier
  -- of a purchase invoice and the customer of a sales invoice.
  document_number             text,
  document_type               text,
  partner_name                text,
  partner_vat_number          text,
  partner_registration_number text,
  issue_date                  date,
  -- Kept by the trigger below, by the inbox's rule (20261130090000, R1), from
  -- `ubl_xml`, `delivery_date` and `sent_date`. A written value is recomputed.
  turnover_date               date,
  delivery_date               date,
  sent_date                   timestamptz,
  due_date                    date,
  amount                      numeric(18,2),
  currency                    text,

  -- What SEF says now, and when it last said it. Every pull refreshes both.
  sef_status                  text,
  status_checked_at           timestamptz not null default now(),

  -- Not written by anything in this file (a linked invoice leaves the archive
  -- for `sef_inbox`); kept so a later step can record a link without a column.
  opening_invoice_id          uuid references public.invoices (id) on delete set null,
  -- Opening invoices proposed for this one, and those the administrator said
  -- are not it. A rejected id is never proposed again.
  proposal_invoice_ids        uuid[] not null default '{}',
  proposal_rejected_ids       uuid[] not null default '{}',

  overview_json               jsonb,
  -- The document, when the pull read it (always for sales; for purchase only
  -- on a click, since reading it turns a New invoice Seen).
  ubl_xml                     text,
  ubl_fetched_at              timestamptz,
  -- The PDF, in the inbox's own shape (bucket `sef-pdf`, 20261018120000 and
  -- 20261019100000), so a moved row keeps its label and its repair note.
  pdf_path                    text,
  pdf_sha256                  text,
  pdf_bytes                   integer,
  pdf_kind                    text,
  pdf_saved_at                timestamptz,
  pdf_note                    text,

  pulled_at                   timestamptz not null default now(),

  constraint sef_archive_one_row_per_invoice unique (company_id, direction, sef_invoice_id),
  constraint sef_archive_pdf_kind_known
    check (pdf_kind is null or pdf_kind in ('supplier_attachment', 'sef_rendering'))
);

create index if not exists sef_archive_company_idx
  on public.sef_archive (company_id, direction, issue_date);

-- The turnover date, by the same rule as the inbox and with the same helper.
create or replace function public.sef_archive_keep_turnover_date()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.turnover_date := public.sef_turnover_date_from(new.ubl_xml, new.delivery_date, new.sent_date);
  return new;
end $$;

revoke all on function public.sef_archive_keep_turnover_date() from public, anon;

drop trigger if exists sef_archive_keep_turnover_date on public.sef_archive;
create trigger sef_archive_keep_turnover_date
  before insert or update of ubl_xml, delivery_date, sent_date, turnover_date on public.sef_archive
  for each row execute function public.sef_archive_keep_turnover_date();

alter table public.sef_archive enable row level security;

revoke all on table public.sef_archive from anon, authenticated;
grant select on table public.sef_archive to authenticated;
grant select, insert, update, delete on table public.sef_archive to service_role;

drop policy if exists members_only on public.sef_archive;
create policy members_only on public.sef_archive as restrictive
  for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists sef_archive_read on public.sef_archive;
create policy sef_archive_read
  on public.sef_archive for select to authenticated
  using (public.has_company_access(company_id));

create index if not exists sef_archive_pdf_path_idx
  on public.sef_archive (pdf_path) where pdf_path is not null;

-- The archive's PDFs live in the inbox's bucket and are signed from the
-- browser the same way. A third permissive SELECT policy beside `sef_pdf_read`
-- and `sef_pdf_attachment_read`, the same shape: a member, and the object must
-- be the PDF an archive row of a company he may see names. No insert, update
-- or delete policy: the edge function stores them as the service role.
drop policy if exists sef_archive_pdf_read on storage.objects;
create policy sef_archive_pdf_read
  on storage.objects for select to authenticated
  using (
    bucket_id = 'sef-pdf'
    and public.is_member()
    and exists (
      select 1 from public.sef_archive a
       where a.pdf_path = storage.objects.name
         and public.has_company_access(a.company_id)
    )
  );

-- ── 2. The pull's cursor ─────────────────────────────────────────────────

create table if not exists public.sef_archive_runs (
  company_id       uuid not null references public.companies (id) on delete cascade,
  direction        text not null check (direction in ('purchase', 'sales')),
  -- The window being read: 1 January of the books-start year to the day
  -- before books start. A different window (books start moved) is a new run.
  period_from      date not null,
  period_to        date not null,
  -- The first day of the last month read to the end; null before the first.
  month_done       date,
  -- Sales: the ids SEF listed for the month after `month_done` that are still
  -- to fetch. Empty when that month is not listed yet, and for purchase.
  pending_ids      bigint[] not null default '{}',
  -- Totals of the run so far, for the progress line.
  inserted         int not null default 0,
  refreshed        int not null default 0,
  skipped_in_inbox int not null default 0,
  started_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  -- Set when the window has been read to the end.
  finished_at      timestamptz,
  -- A pass holds the run until this moment, so a second click does not read
  -- the same month twice in parallel.
  running_until    timestamptz,
  last_error       text,
  primary key (company_id, direction),
  constraint sef_archive_runs_window check (period_from <= period_to),
  constraint sef_archive_runs_month_is_first check (month_done is null or extract(day from month_done) = 1)
);

alter table public.sef_archive_runs enable row level security;

revoke all on table public.sef_archive_runs from anon, authenticated;
grant select on table public.sef_archive_runs to authenticated;
grant select, insert, update, delete on table public.sef_archive_runs to service_role;

drop policy if exists members_only on public.sef_archive_runs;
create policy members_only on public.sef_archive_runs as restrictive
  for all to authenticated
  using (public.is_member()) with check (public.is_member());

drop policy if exists sef_archive_runs_read on public.sef_archive_runs;
create policy sef_archive_runs_read
  on public.sef_archive_runs for select to authenticated
  using (public.has_company_access(company_id));

-- ── 3. Writing the archive ───────────────────────────────────────────────
--
-- One date or timestamp from a pull, read exactly as the inbox upserts read
-- them (`::timestamptz`, then `at time zone 'Europe/Belgrade'` for a date),
-- but per value: anything that is not a real date or time -- '2026-02-30',
-- free text -- is null, and the row still lands. Invoker and executable by
-- nobody: only the upsert below (its owner) calls it.

create or replace function public.sef_archive_parse_time(p_value text)
returns timestamptz
language plpgsql
stable
set search_path = public, pg_temp
as $$
begin
  if p_value is null
     or p_value !~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?([+-]\d{2}(:?\d{2})?|Z)?)?$' then
    return null;
  end if;
  return p_value::timestamptz;
exception when others then
  return null;
end $$;

revoke all on function public.sef_archive_parse_time(text) from public, anon, authenticated, service_role;
--
-- `p_rows` is an array of objects keyed by the archive's own column names:
-- sef_invoice_id (required), document_number, document_type, partner_name,
-- partner_vat_number, partner_registration_number, issue_date, delivery_date,
-- due_date (dates: a date or a timestamp, the date in Belgrade), sent_date
-- (a timestamp), amount, currency, sef_status, overview_json, ubl_xml. A value
-- that is not a real date or time is null and the row still lands. A key
-- that is absent or null leaves the stored value alone, so a status-only
-- refresh sends just sef_invoice_id and sef_status. `turnover_date` is not
-- read: the trigger computes it.

create or replace function public.sef_archive_upsert(p_company uuid, p_direction text, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_unreadable int := 0;
  v_skipped    int := 0;
  v_inserted   int := 0;
  v_refreshed  int := 0;
  v_removed    int := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Arhivu SEF faktura upisuje samo povlačenje arhive. Ništa nije promenjeno.';
  end if;
  if p_direction is null or p_direction not in ('purchase', 'sales') then
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Smer mora biti purchase ili sales. Ništa nije promenjeno.';
  end if;
  if p_rows is not null and jsonb_typeof(p_rows) <> 'array' then
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Fakture za arhivu se šalju kao niz. Ništa nije promenjeno.';
  end if;

  with parsed as (
    select e.r, e.pos,
           jsonb_typeof(e.r) = 'object' and coalesce(e.r ->> 'sef_invoice_id', '') ~ '^-?[0-9]{1,18}$' as keyed
      from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) with ordinality as e(r, pos)
  ),
  incoming as (
    -- One array may carry an invoice twice; the later one wins, and
    -- `on conflict do update` never sees a row twice in one statement.
    select distinct on (q.sef_invoice_id) q.*
      from (
      select
        (r ->> 'sef_invoice_id')::bigint                                    as sef_invoice_id,
        nullif(btrim(r ->> 'document_number'), '')                          as document_number,
        nullif(btrim(r ->> 'document_type'), '')                            as document_type,
        nullif(btrim(r ->> 'partner_name'), '')                             as partner_name,
        nullif(btrim(r ->> 'partner_vat_number'), '')                       as partner_vat_number,
        nullif(btrim(r ->> 'partner_registration_number'), '')              as partner_registration_number,
        (public.sef_archive_parse_time(r ->> 'issue_date') at time zone 'Europe/Belgrade')::date    as issue_date,
        (public.sef_archive_parse_time(r ->> 'delivery_date') at time zone 'Europe/Belgrade')::date as delivery_date,
        (public.sef_archive_parse_time(r ->> 'due_date') at time zone 'Europe/Belgrade')::date      as due_date,
        public.sef_archive_parse_time(r ->> 'sent_date')                                          as sent_date,
        case when btrim(r ->> 'amount') ~ '^[-+]?([0-9]+(\.[0-9]*)?|\.[0-9]+)$'
             then btrim(r ->> 'amount')::numeric end                        as amount,
        nullif(btrim(r ->> 'currency'), '')                                 as currency,
        nullif(btrim(r ->> 'sef_status'), '')                               as sef_status,
        nullif(r -> 'overview_json', 'null'::jsonb)                         as overview_json,
        nullif(r ->> 'ubl_xml', '')                                         as ubl_xml,
        pos
        from parsed
       where keyed
    ) q
    order by q.sef_invoice_id, q.pos desc
  ),
  fresh as (
    -- Already in the inbox: in the books or in the queue. Not archive.
    select i.*
      from incoming i
     where not exists (select 1 from public.sef_inbox s
                        where s.company_id = p_company and s.direction = p_direction
                          and s.sef_invoice_id = i.sef_invoice_id)
  ),
  merged as (
    insert into public.sef_archive as t (
      company_id, direction, sef_invoice_id, document_number, document_type,
      partner_name, partner_vat_number, partner_registration_number,
      issue_date, delivery_date, due_date, sent_date, amount, currency,
      sef_status, status_checked_at, overview_json, ubl_xml, ubl_fetched_at)
    select p_company, p_direction, f.sef_invoice_id, f.document_number, f.document_type,
           f.partner_name, f.partner_vat_number, f.partner_registration_number,
           f.issue_date, f.delivery_date, f.due_date, f.sent_date, f.amount, f.currency,
           f.sef_status, now(), f.overview_json, f.ubl_xml,
           case when f.ubl_xml is not null then now() end
      from fresh f
    on conflict (company_id, direction, sef_invoice_id) do update set
      document_number             = coalesce(excluded.document_number, t.document_number),
      document_type               = coalesce(excluded.document_type, t.document_type),
      partner_name                = coalesce(excluded.partner_name, t.partner_name),
      partner_vat_number          = coalesce(excluded.partner_vat_number, t.partner_vat_number),
      partner_registration_number = coalesce(excluded.partner_registration_number, t.partner_registration_number),
      issue_date                  = coalesce(excluded.issue_date, t.issue_date),
      delivery_date               = coalesce(excluded.delivery_date, t.delivery_date),
      due_date                    = coalesce(excluded.due_date, t.due_date),
      sent_date                   = coalesce(excluded.sent_date, t.sent_date),
      amount                      = coalesce(excluded.amount, t.amount),
      currency                    = coalesce(excluded.currency, t.currency),
      overview_json               = coalesce(excluded.overview_json, t.overview_json),
      ubl_xml                     = coalesce(excluded.ubl_xml, t.ubl_xml),
      ubl_fetched_at              = case when excluded.ubl_xml is not null then now() else t.ubl_fetched_at end,
      -- ALWAYS: the status is what SEF says now, checked now. The links,
      -- proposals and rejections are not this function's to touch.
      sef_status                  = coalesce(excluded.sef_status, t.sef_status),
      status_checked_at           = now()
    returning (xmax = 0) as was_insert
  )
  select (select count(*)::int from parsed where not keyed),
         (select count(*)::int from incoming) - (select count(*)::int from fresh),
         count(*) filter (where was_insert)::int,
         count(*) filter (where not was_insert)::int
    into v_unreadable, v_skipped, v_inserted, v_refreshed
    from merged;

  -- An invoice that reached the inbox after it was archived (a regular pull
  -- read it later) leaves the archive: the inbox has it, and the partner card
  -- must not show it twice.
  delete from public.sef_archive a
   where a.company_id = p_company and a.direction = p_direction
     and exists (select 1 from public.sef_inbox s
                  where s.company_id = a.company_id and s.direction = a.direction
                    and s.sef_invoice_id = a.sef_invoice_id);
  get diagnostics v_removed = row_count;

  return jsonb_build_object('inserted', v_inserted, 'refreshed', v_refreshed,
                            'skipped_in_inbox', v_skipped, 'unreadable', v_unreadable,
                            'removed_now_in_inbox', v_removed);
end $$;

revoke all on function public.sef_archive_upsert(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.sef_archive_upsert(uuid, text, jsonb) to service_role;

-- ── 4. The matcher ───────────────────────────────────────────────────────
--
-- INVOKER: from a definer function it sees every row; called from the browser
-- it sees what the caller's row security lets him see, and nothing more.

create or replace function public.opening_match(
  p_company   uuid,
  p_direction text,
  p_vat       text,
  p_number    text,
  p_doc_type  text,
  p_amount    numeric,
  p_currency  text)
returns table (invoice_id uuid, sure boolean)
language sql
stable
set search_path = public, pg_temp
as $$
  with sef as (
    select nullif(regexp_replace(coalesce(p_vat, ''), '\D', '', 'g'), '')       as vat,
           public.invoice_number_key(p_number)                                   as num_key,
           -- SEF writes the kind as a word ('CreditNote') or as the UBL code.
           (coalesce(p_doc_type, '') ~* 'credit' or btrim(coalesce(p_doc_type, '')) = '381') as is_credit,
           -- No currency is dinars, as everywhere else in the app (ruling R4).
           coalesce(nullif(upper(btrim(coalesce(p_currency, ''))), ''), 'RSD')    as currency,
           case p_direction when 'purchase' then 'expense'
                            when 'sales'    then 'revenue' end                   as inv_type
  ),
  candidates as (
    select i.id,
           public.invoice_number_key(i.invoice_number) as inv_key,
           s.num_key,
           (p_amount is not null and abs(abs(i.amount) - abs(p_amount)) <= 0.01) as amount_equal
      from sef s
      join public.invoices i
        on i.company_id = p_company
       and i.type = s.inv_type
       and i.opening_balance
       and i.deleted_at is null
      join public.partners pa on pa.id = i.partner_id
     where s.vat is not null
       and regexp_replace(coalesce(pa.tax_id, ''), '\D', '', 'g') = s.vat
       and coalesce(nullif(upper(btrim(coalesce(i.currency, ''))), ''), 'RSD') = s.currency
       -- The same kind: a credit note only with a credit note.
       and (i.document_type = 'credit_note') = s.is_credit
       -- An invoice that already has its SEF invoice is taken.
       and not exists (select 1 from public.sef_inbox x where x.imported_invoice_id = i.id)
  ),
  counted as (
    select c.*,
           coalesce(c.inv_key = c.num_key, false)                                as same_key,
           count(*) filter (where c.inv_key = c.num_key) over ()                 as same_key_count
      from candidates c
  )
  select c.id, (c.same_key and c.amount_equal and c.same_key_count = 1)
    from counted c
   where c.same_key
      or (c.amount_equal and c.inv_key is not null and c.num_key is not null
          and (strpos(c.inv_key, c.num_key) > 0 or strpos(c.num_key, c.inv_key) > 0))
      or (c.amount_equal and c.inv_key is null)
   order by 2 desc, 1
$$;

revoke all on function public.opening_match(uuid, text, text, text, text, numeric, text) from public, anon;
grant execute on function public.opening_match(uuid, text, text, text, text, numeric, text) to authenticated, service_role;

-- ── 5. Moving a linked archive invoice into the inbox ────────────────────
--
-- INVOKER and executable by nobody: only the definer functions below (whose
-- owner runs it) call it. The row lands as `imported`, naming the invoice,
-- with the archive's header; the archive row is deleted.

create or replace function public.sef_archive_move_to_inbox(p_archive_id uuid, p_invoice_id uuid)
returns uuid
language plpgsql
set search_path = public, pg_temp
as $$
declare
  a    public.sef_archive%rowtype;
  v_id uuid;
begin
  select * into a from public.sef_archive where id = p_archive_id for update;
  if not found then
    raise exception using errcode = 'no_data_found',
      message = 'Ova faktura više nije u arhivi. Ništa nije promenjeno.';
  end if;
  if exists (select 1 from public.sef_inbox s
              where s.company_id = a.company_id and s.direction = a.direction
                and s.sef_invoice_id = a.sef_invoice_id) then
    raise exception using errcode = 'SEFAR',
      message = 'Ova faktura je u međuvremenu stigla u SEF sanduče. Ništa nije promenjeno.';
  end if;

  insert into public.sef_inbox (
    company_id, direction, sef_invoice_id, document_number, document_type,
    supplier_name, supplier_vat_number, supplier_registration_number,
    customer_name, customer_vat_number, customer_registration_number,
    issue_date, delivery_date, due_date, sent_date, amount, currency, sef_status,
    overview_json, ubl_xml, ubl_fetched_at,
    pdf_path, pdf_sha256, pdf_bytes, pdf_kind, pdf_saved_at, pdf_note,
    state, imported_invoice_id, imported_at, pulled_at, last_seen_at)
  values (
    a.company_id, a.direction, a.sef_invoice_id, a.document_number, a.document_type,
    case when a.direction = 'purchase' then a.partner_name end,
    case when a.direction = 'purchase' then a.partner_vat_number end,
    case when a.direction = 'purchase' then a.partner_registration_number end,
    case when a.direction = 'sales' then a.partner_name end,
    case when a.direction = 'sales' then a.partner_vat_number end,
    case when a.direction = 'sales' then a.partner_registration_number end,
    a.issue_date, a.delivery_date, a.due_date, a.sent_date, a.amount, a.currency, a.sef_status,
    coalesce(a.overview_json, '{}'::jsonb), a.ubl_xml, a.ubl_fetched_at,
    a.pdf_path, a.pdf_sha256, a.pdf_bytes, a.pdf_kind, a.pdf_saved_at, a.pdf_note,
    'imported', p_invoice_id, now(), a.pulled_at, a.status_checked_at)
  returning id into v_id;

  delete from public.sef_archive where id = p_archive_id;
  return v_id;
end $$;

revoke all on function public.sef_archive_move_to_inbox(uuid, uuid) from public, anon, authenticated, service_role;

-- ── 6. Linking the archive ───────────────────────────────────────────────

create or replace function public.sef_archive_link(p_company uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r          record;
  v_linked   int := 0;
  v_proposed int := 0;
  v_none     int := 0;
  v_in_inbox int := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Arhivu SEF faktura povezuje samo povlačenje arhive. Ništa nije promenjeno.';
  end if;

  perform 1 from public.sef_archive a where a.company_id = p_company for update;

  -- An invoice the inbox has meanwhile is not archive any more.
  delete from public.sef_archive a
   where a.company_id = p_company and a.opening_invoice_id is null
     and exists (select 1 from public.sef_inbox s
                  where s.company_id = a.company_id and s.direction = a.direction
                    and s.sef_invoice_id = a.sef_invoice_id);
  get diagnostics v_in_inbox = row_count;

  for r in
    -- Every candidate of every row first. Rejected invoices are out before
    -- "sure" is counted, so a rejection is never undone by a re-link.
    with m as materialized (
      select a.id as archive_id, x.invoice_id, x.sure,
             lower(coalesce(a.sef_status, '')) in ('cancelled', 'storno', 'rejected') as voided
        from public.sef_archive a
        cross join lateral public.opening_match(a.company_id, a.direction, a.partner_vat_number,
                                                a.document_number, a.document_type, a.amount, a.currency) x
       where a.company_id = p_company and a.opening_invoice_id is null
         and not (x.invoice_id = any (a.proposal_rejected_ids))
    ),
    -- No guessing on the SEF side either: an opening invoice that is the sure
    -- match of two live SEF invoices is nobody's sure match. (A voided one
    -- does not compete: it is never moved.)
    tied as (
      select m.invoice_id from m where m.sure and not m.voided
       group by m.invoice_id having count(*) > 1
    )
    select a.id, a.sef_status, a.proposal_invoice_ids,
           coalesce((select array_agg(m.invoice_id order by m.invoice_id) from m
                      where m.archive_id = a.id and m.sure
                        and not exists (select 1 from tied t where t.invoice_id = m.invoice_id)), '{}') as sure_ids,
           coalesce((select array_agg(m.invoice_id order by m.sure desc, m.invoice_id) from m
                      where m.archive_id = a.id), '{}') as all_ids
      from public.sef_archive a
     where a.company_id = p_company and a.opening_invoice_id is null
     order by a.issue_date nulls last, a.sef_invoice_id
  loop
    if cardinality(r.sure_ids) = 1
       and lower(coalesce(r.sef_status, '')) not in ('cancelled', 'storno', 'rejected') then
      perform public.sef_archive_move_to_inbox(r.id, r.sure_ids[1]);
      v_linked := v_linked + 1;
    else
      if r.proposal_invoice_ids is distinct from r.all_ids then
        update public.sef_archive set proposal_invoice_ids = r.all_ids where id = r.id;
      end if;
      if cardinality(r.all_ids) > 0 then
        v_proposed := v_proposed + 1;
      else
        v_none := v_none + 1;
      end if;
    end if;
  end loop;

  return jsonb_build_object('linked', v_linked, 'proposed', v_proposed,
                            'unmatched', v_none, 'already_in_inbox', v_in_inbox);
end $$;

revoke all on function public.sef_archive_link(uuid) from public, anon, authenticated;
grant execute on function public.sef_archive_link(uuid) to service_role;

-- ── 7. The administrator's decision on a proposal ────────────────────────

create or replace function public.sef_archive_decide(p_archive_id uuid, p_invoice_id uuid, p_accept boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  a public.sef_archive%rowtype;
begin
  if not coalesce(public.caller_is_administrator(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo administrator može da poveže fakturu iz arhive sa početnim stanjem. Ništa nije promenjeno.';
  end if;
  if p_invoice_id is null or p_accept is null then
    raise exception using errcode = 'null_value_not_allowed',
      message = 'Nije rečeno koja faktura i da li se predlog prihvata. Ništa nije promenjeno.';
  end if;

  select * into a from public.sef_archive where id = p_archive_id for update;
  if not found then
    raise exception using errcode = 'no_data_found',
      message = 'Ova faktura više nije u arhivi. Ništa nije promenjeno.';
  end if;
  if not (p_invoice_id = any (a.proposal_invoice_ids)) then
    raise exception using errcode = 'SEFAR',
      message = 'Ta faktura nije predložena za ovu fakturu sa SEF-a. Ništa nije promenjeno.';
  end if;

  if p_accept then
    -- The proposal was stored by an earlier pass; the invoice must still be
    -- a candidate now (live, marked, not taken by another SEF invoice).
    if not exists (select 1
                     from public.opening_match(a.company_id, a.direction, a.partner_vat_number, a.document_number,
                                               a.document_type, a.amount, a.currency) m
                    where m.invoice_id = p_invoice_id) then
      raise exception using errcode = 'SEFAR',
        message = 'Ta faktura više ne odgovara ovoj fakturi sa SEF-a: izmenjena je, obrisana ili je već povezana. Ništa nije promenjeno.';
    end if;
    perform public.sef_archive_move_to_inbox(p_archive_id, p_invoice_id);
  else
    update public.sef_archive
       set proposal_rejected_ids = case when p_invoice_id = any (proposal_rejected_ids)
                                        then proposal_rejected_ids
                                        else proposal_rejected_ids || p_invoice_id end,
           proposal_invoice_ids  = array_remove(proposal_invoice_ids, p_invoice_id)
     where id = p_archive_id;
  end if;
end $$;

revoke all on function public.sef_archive_decide(uuid, uuid, boolean) from public, anon;
grant execute on function public.sef_archive_decide(uuid, uuid, boolean) to authenticated;

-- ── 8. The inbox: waiting invoices from before books start ───────────────
--
-- Run by the regular pulls right after they store new rows. A waiting row
-- whose turnover is before books start and that has exactly one sure opening
-- invoice is booked against it as the bookkeeper's "already in the books"
-- does (`sef_inbox_mark_imported`: state `imported`, `imported_invoice_id`,
-- `imported_at`), and leaves the queue. Nothing else moves. No books start,
-- nothing at all.

create or replace function public.sef_inbox_link_opening(p_company uuid)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_start  date;
  r        record;
  v_linked int := 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception using errcode = 'insufficient_privilege',
      message = 'SEF sanduče sa početnim stanjem povezuje samo povlačenje. Ništa nije promenjeno.';
  end if;

  v_start := public.books_start();
  if v_start is null then
    return 0;
  end if;

  for r in
    with q as materialized (
      select s.id, x.invoice_id
        from public.sef_inbox s
        cross join lateral public.opening_match(
               p_company, s.direction,
               case when s.direction = 'sales' then s.customer_vat_number else s.supplier_vat_number end,
               s.document_number, s.document_type, s.amount, s.currency) x
       where s.company_id = p_company
         and s.state = 'pending'
         and s.imported_invoice_id is null
         and s.turnover_date < v_start
         and lower(coalesce(s.sef_status, '')) not in ('cancelled', 'storno', 'rejected')
         and x.sure
    )
    -- Two waiting rows sure of the same opening invoice: neither is linked.
    select q.id, q.invoice_id
      from q
     where (select count(*) from q q2 where q2.invoice_id = q.invoice_id) = 1
  loop
    update public.sef_inbox
       set state = 'imported', imported_invoice_id = r.invoice_id, imported_at = now()
     where id = r.id and state = 'pending' and imported_invoice_id is null;
    if found then
      v_linked := v_linked + 1;
    end if;
  end loop;

  return v_linked;
end $$;

revoke all on function public.sef_inbox_link_opening(uuid) from public, anon, authenticated;
grant execute on function public.sef_inbox_link_opening(uuid) to service_role;

-- ── 9. Archive invoices whose PIB names no partner ───────────────────────
--
-- INVOKER: a member sees the rows of the companies he may see. A row without
-- any PIB is listed too (under an empty PIB): nothing is dropped silently.

create or replace function public.sef_archive_unmatched_partners()
returns table (direction text, partner_vat_number text, partner_name text, invoices int)
language sql
stable
set search_path = public, pg_temp
as $$
  select a.direction,
         nullif(regexp_replace(coalesce(a.partner_vat_number, ''), '\D', '', 'g'), ''),
         (array_agg(a.partner_name order by a.issue_date desc nulls last, a.sef_invoice_id desc))[1],
         count(*)::int
    from public.sef_archive a
   where not exists (
           select 1 from public.partners p
            where regexp_replace(coalesce(p.tax_id, ''), '\D', '', 'g')
                  = nullif(regexp_replace(coalesce(a.partner_vat_number, ''), '\D', '', 'g'), ''))
   group by 1, 2
   order by 1, 4 desc, 2
$$;

revoke all on function public.sef_archive_unmatched_partners() from public, anon;
grant execute on function public.sef_archive_unmatched_partners() to authenticated, service_role;

-- ── 10. Checks ───────────────────────────────────────────────────────────

do $$
declare
  v_sig  text;
  v_tab  text;
  v_priv text;
  v_def  boolean;
  v_conf text[];
begin
  foreach v_tab in array array['public.sef_archive', 'public.sef_archive_runs'] loop
    if not (select relrowsecurity from pg_class where oid = v_tab::regclass) then
      raise exception '% has no row level security -- rolling back', v_tab;
    end if;
    foreach v_priv in array array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'] loop
      if has_table_privilege('authenticated', v_tab, v_priv) then
        raise exception 'authenticated holds % on % -- rolling back', v_priv, v_tab;
      end if;
    end loop;
    if has_table_privilege('anon', v_tab, 'SELECT') then
      raise exception 'anon can read % -- rolling back', v_tab;
    end if;
    if not exists (select 1 from pg_policy where polrelid = v_tab::regclass
                     and polname = 'members_only' and not polpermissive) then
      raise exception '% has no restrictive members_only policy -- rolling back', v_tab;
    end if;
    if exists (select 1 from pg_policy where polrelid = v_tab::regclass and polpermissive and polcmd <> 'r') then
      raise exception '% has a permissive policy other than reading -- rolling back', v_tab;
    end if;
  end loop;

  -- Definer functions: definer, pinned, closed to public and anon.
  foreach v_sig in array array['public.sef_archive_upsert(uuid, text, jsonb)', 'public.sef_archive_link(uuid)',
                               'public.sef_archive_decide(uuid, uuid, boolean)', 'public.sef_inbox_link_opening(uuid)'] loop
    select p.prosecdef, p.proconfig into v_def, v_conf from pg_proc p where p.oid = v_sig::regprocedure;
    if not v_def or not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
      raise exception '% is not security definer with search_path public, pg_temp -- rolling back', v_sig;
    end if;
    if has_function_privilege('anon', v_sig, 'execute') then
      raise exception 'anon may execute % -- rolling back', v_sig;
    end if;
  end loop;
  -- The service role's own steps are not the browser's.
  foreach v_sig in array array['public.sef_archive_upsert(uuid, text, jsonb)', 'public.sef_archive_link(uuid)',
                               'public.sef_inbox_link_opening(uuid)', 'public.sef_archive_move_to_inbox(uuid, uuid)'] loop
    if has_function_privilege('authenticated', v_sig, 'execute') then
      raise exception 'authenticated may execute % -- rolling back', v_sig;
    end if;
  end loop;
  foreach v_sig in array array['public.sef_archive_move_to_inbox(uuid, uuid)', 'public.sef_archive_parse_time(text)'] loop
    if has_function_privilege('service_role', v_sig, 'execute') or has_function_privilege('authenticated', v_sig, 'execute') then
      raise exception '% is executable from outside -- rolling back', v_sig;
    end if;
  end loop;
  -- The archive's PDFs: read by a member of the company, nothing else.
  if not exists (select 1 from pg_policies
                  where schemaname = 'storage' and tablename = 'objects' and policyname = 'sef_archive_pdf_read'
                    and cmd = 'SELECT' and roles = '{authenticated}'
                    and qual like '%sef-pdf%' and qual like '%sef_archive%' and qual like '%has_company_access%') then
    raise exception 'sef_archive_pdf_read is missing, or is not a company-bound read -- rolling back';
  end if;
  if exists (select 1 from pg_policies
              where schemaname = 'storage' and tablename = 'objects'
                and (qual like '%sef-pdf%' or with_check like '%sef-pdf%')
                and (cmd <> 'SELECT' or 'anon' = any (roles) or 'public' = any (roles))) then
    raise exception 'something other than a signed-in read is allowed on sef-pdf -- rolling back';
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.sef_archive'::regclass and conname = 'sef_archive_pdf_kind_known') then
    raise exception 'sef_archive_pdf_kind_known is missing -- rolling back';
  end if;
  -- The invoker ones stay invoker: they lean on the caller's row security.
  foreach v_sig in array array['public.opening_match(uuid, text, text, text, text, numeric, text)',
                               'public.sef_archive_unmatched_partners()', 'public.sef_archive_move_to_inbox(uuid, uuid)',
                               'public.sef_archive_keep_turnover_date()', 'public.sef_archive_parse_time(text)'] loop
    select p.prosecdef into v_def from pg_proc p where p.oid = v_sig::regprocedure;
    if v_def then
      raise exception '% is security definer and must not be -- rolling back', v_sig;
    end if;
    if has_function_privilege('anon', v_sig, 'execute') then
      raise exception 'anon may execute % -- rolling back', v_sig;
    end if;
  end loop;
  if not exists (select 1 from pg_trigger
                  where tgrelid = 'public.sef_archive'::regclass and tgname = 'sef_archive_keep_turnover_date'
                    and not tgisinternal and tgenabled <> 'D'
                    and pg_get_triggerdef(oid) like '%BEFORE INSERT OR UPDATE OF ubl_xml, delivery_date, sent_date, turnover_date ON public.sef_archive FOR EACH ROW%') then
    raise exception 'sef_archive_keep_turnover_date does not fire on insert and on ubl_xml, delivery_date, sent_date, turnover_date -- rolling back';
  end if;
end $$;

commit;
