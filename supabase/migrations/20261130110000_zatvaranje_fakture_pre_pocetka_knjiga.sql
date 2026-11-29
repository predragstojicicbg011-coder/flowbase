-- ============================================================================
-- Closing a SEF invoice from before books start from a bank statement: it is
-- booked as a late opening-balance invoice
--
-- docs/superpowers/specs/2026-11-29-sef-arhiva-design.md, „Dopuna 2026-11-29:
-- plaćanje fakture iz perioda pre početka knjiga“. Stands on 20261130090000
-- (books_start(), invoices.opening_balance, the state 'ignored') and
-- 20261130100000 (sef_archive, sef_archive_move_to_inbox).
--
-- In early November a payment may close an invoice that is not in the opening
-- balance: it sits in the archive (pulled, never linked) or was ignored in the
-- inbox. The owner's ruling: it does NOT go into November's costs or revenue.
-- So it is booked as an opening-balance invoice added afterwards:
--
--   pl_impact        false   (an opening liability or claim, not a result)
--   opening_balance  true    (the mark the opening invoices carry)
--   tags             {'Početno stanje — dodato iz izvoda'}
--
-- and the statement code that called it then links the payment exactly as it
-- links any other (unchanged), so on the partner card the invoice and the
-- payment net to zero. The SEF row becomes that invoice's document: an archive
-- row moves into `sef_inbox` as `imported` (the same move as an accepted
-- proposal) and leaves the archive; an ignored inbox row becomes `imported`.
--
-- 1. `pre_books_candidates(company, partner, direction)`: what a statement
--    line of that company, partner and direction may close besides its regular
--    open invoices. Archive rows OF THAT COMPANY whose PIB is the partner's
--    (digits only, as the matcher compares) whose turnover is before books
--    start (ruling R14: an archive invoice with its turnover on or after books
--    start belongs to the books, not to the opening balance; without books
--    start, none), and ignored inbox rows of that
--    company, PIB and direction (ruling R10: two companies may share a
--    supplier, and one company's statement never sees the other's invoices).
--    Only for a member with access to the company. Not offered: a voided SEF
--    invoice (Cancelled, Storno, Rejected: the list `sef_inbox_mark_imported`
--    uses), since nobody owes it, and a credit note (ruling R11), since a
--    payment never closes one. `has_proposal` says an archive row carries a
--    proposal to link it with an opening invoice, so the screen can warn
--    before closing it. INVOKER, so the caller's row security applies too.
--
-- 2. `book_pre_books_invoice(company, source, id, partner, rsd, eur, rate,
--    eur rate)`: the booking. DEFINER, for the bookkeepers
--    (`can_write_books()`) with access to the statement's company; a SEF row
--    of another company is refused (R10). The invoice:
--      type          expense for a purchase invoice, revenue for a sales one
--      number, partner, company  the SEF row's (the partner must carry the
--                    row's PIB)
--      invoice_date  the issue date; failing it the sent date in Belgrade
--      due_date      SEF's; failing it the invoice date (as the opening
--                    import did for bills with no due date)
--      amount        SEF's, in its currency (none is dinars); a credit note
--                    is negative and keeps its type (`credit_note`), any
--                    other document is an `invoice`
--      book figures  the four columns the caller computed at the NBS rates of
--                    the invoice date (`makeBooker`), checked here against
--                    the amount; their sign follows the document
--      status        unpaid
--    The book figures come with their two rates (`exchange_rate`, `eur_rate`):
--    every stored money row carries them, and the payment link books its
--    allocation at the invoice's STORED rates (`partBookAmounts`), which
--    refuses a row without `eur_rate`.
--
--    A source already booked is refused (the archive row is gone, the inbox
--    row is no longer ignored); so is a voided one, a partner without the
--    row's PIB, a row with no amount, date or supported currency, and figures
--    that do not fit the amount. The duplicate-number guards of 20261020090000
--    and 20261104090000 still apply: the same bill twice is refused with
--    their own sentence.
--
--    THE PERIOD LOCK. The opening import (supabase/client of the client app)
--    inserted its bills under the lock like any insert; nothing bypassed it.
--    So does this: an invoice whose date falls in a closed month is refused,
--    first here with a Serbian sentence that names the month (and only while
--    the lock is switched on, as the lock itself decides), and in any case by
--    the lock's own trigger.
--
--    AN IGNORED ROW goes back to the queue and on to `imported` in one call:
--    the guard of 20261130090000 lets an ignored row leave only for 'pending'
--    (and clears its ignored columns there); the row's earlier `restored_at`
--    is put back, since it never waited in the queue.
--
-- 3. `sef_inbox_link_opening_row(row, invoice)`: the inboxes' „Poveži sa
--    početnim stanjem“ on a proposal (ruling R15). The proposal was computed
--    in the browser (`opening_match`) and may be stale by the click: another
--    row may have taken the invoice since, the invoice may have been edited,
--    unmarked or deleted. `sef_inbox_mark_imported` checks none of that, so
--    this DEFINER function asks it all again, under a lock on both rows:
--    `can_write_books()`, access to the row's company, the row still waiting
--    (pending, not linked) and not voided on SEF (the automatic link's rule),
--    the invoice live, an opening-balance invoice, of the row's company, with
--    no SEF row imported to it, and still among `opening_match`'s candidates
--    for the row. Then it marks the row exactly as `sef_inbox_mark_imported`
--    does (state `imported`, `imported_invoice_id`, `imported_at`). Every
--    refusal is a Serbian sentence and changes nothing.
--
-- Every can_write_books() refusal in 20261130090000..110000 says „Samo
-- finansijski tim može da …“, the house wording of `sef_inbox_ignore`.
--
-- Every function pins `search_path = public, pg_temp` and is revoked from
-- public and anon. The archive move helper stays executable by nobody; the
-- definer function (its owner) calls it.
-- ============================================================================

begin;

-- ── 1. What a statement line may close from before books start ─────────────

create or replace function public.pre_books_candidates(p_company_id uuid, p_partner_id uuid, p_direction text)
returns table (
  source          text,
  source_id       uuid,
  document_number text,
  document_type   text,
  issue_date      date,
  amount          numeric,
  currency        text,
  sef_status      text,
  has_proposal    boolean)
language sql
stable
set search_path = public, pg_temp
as $$
  with pa as (
    select nullif(regexp_replace(coalesce(p.tax_id, ''), '\D', '', 'g'), '') as vat
      from public.partners p
     where p.id = p_partner_id
  )
  select 'archive'::text, a.id, a.document_number, a.document_type,
         -- The date the invoice will carry (book_pre_books_invoice).
         coalesce(a.issue_date, (a.sent_date at time zone 'Europe/Belgrade')::date),
         a.amount,
         coalesce(nullif(upper(btrim(coalesce(a.currency, ''))), ''), 'RSD'),
         a.sef_status,
         cardinality(a.proposal_invoice_ids) > 0
    from public.sef_archive a
    join pa on pa.vat is not null
   where public.is_member() and public.has_company_access(p_company_id)
     and a.company_id = p_company_id
     and a.direction = p_direction
     -- R14: only what is before books start; no books start, nothing.
     and a.turnover_date < public.books_start()
     and regexp_replace(coalesce(a.partner_vat_number, ''), '\D', '', 'g') = pa.vat
     and lower(coalesce(a.sef_status, '')) not in ('cancelled', 'storno', 'rejected')
     -- A payment never closes a credit note (R11); the matcher's rule.
     and not (coalesce(a.document_type, '') ~* 'credit' or btrim(coalesce(a.document_type, '')) = '381')
  union all
  select 'ignored'::text, s.id, s.document_number, s.document_type,
         coalesce(s.issue_date, (s.sent_date at time zone 'Europe/Belgrade')::date),
         s.amount,
         coalesce(nullif(upper(btrim(coalesce(s.currency, ''))), ''), 'RSD'),
         s.sef_status,
         false
    from public.sef_inbox s
    join pa on pa.vat is not null
   where public.is_member() and public.has_company_access(p_company_id)
     and s.company_id = p_company_id
     and s.direction = p_direction
     and s.state = 'ignored'
     and s.imported_invoice_id is null
     and regexp_replace(coalesce(case when s.direction = 'sales' then s.customer_vat_number
                                      else s.supplier_vat_number end, ''), '\D', '', 'g') = pa.vat
     and lower(coalesce(s.sef_status, '')) not in ('cancelled', 'storno', 'rejected')
     and not (coalesce(s.document_type, '') ~* 'credit' or btrim(coalesce(s.document_type, '')) = '381')
   order by 5 desc nulls last, 3 nulls last, 2
$$;

revoke all on function public.pre_books_candidates(uuid, uuid, text) from public, anon;
grant execute on function public.pre_books_candidates(uuid, uuid, text) to authenticated;

-- ── 2. Booking it as a late opening-balance invoice ───────────────────────

create or replace function public.book_pre_books_invoice(
  p_company_id    uuid,
  p_source        text,
  p_source_id     uuid,
  p_partner_id    uuid,
  p_amount_rsd    numeric,
  p_amount_eur    numeric,
  p_exchange_rate numeric,
  p_eur_rate      numeric)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_company   uuid;
  v_direction text;
  v_number    text;
  v_doc_type  text;
  v_issue     date;
  v_sent      timestamptz;
  v_due       date;
  v_amount    numeric;
  v_currency  text;
  v_status    text;
  v_vat       text;
  v_restored  timestamptz;
  v_credit    boolean;
  v_sign      int;
  v_date      date;
  v_rsd       numeric;
  v_eur       numeric;
  v_invoice   uuid;
begin
  if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da proknjiži fakturu sa SEF-a iz perioda pre početka knjiga. Ništa nije promenjeno.';
  end if;
  if p_company_id is null or p_source is null or p_source_id is null or p_partner_id is null
     or p_amount_rsd is null or p_amount_eur is null or p_exchange_rate is null or p_eur_rate is null then
    raise exception using errcode = 'null_value_not_allowed',
      message = 'Nije rečeno za koju firmu, koja faktura sa SEF-a, za kog partnera ili sa kojim iznosima i kursom. Ništa nije promenjeno.';
  end if;
  if not coalesce(public.has_company_access(p_company_id), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Nemate pristup firmi za koju se faktura knjiži. Ništa nije promenjeno.';
  end if;

  if p_source = 'archive' then
    select a.company_id, a.direction, a.document_number, a.document_type, a.issue_date, a.sent_date, a.due_date,
           a.amount, a.currency, a.sef_status, a.partner_vat_number
      into v_company, v_direction, v_number, v_doc_type, v_issue, v_sent, v_due,
           v_amount, v_currency, v_status, v_vat
      from public.sef_archive a
     where a.id = p_source_id
       for update;
    if not found then
      raise exception using errcode = 'no_data_found',
        message = 'Ova faktura više nije u arhivi: već je proknjižena ili povezana sa početnim stanjem. Ništa nije promenjeno.';
    end if;
  elsif p_source = 'ignored' then
    select s.company_id, s.direction, s.document_number, s.document_type, s.issue_date, s.sent_date, s.due_date,
           s.amount, s.currency, s.sef_status,
           case when s.direction = 'sales' then s.customer_vat_number else s.supplier_vat_number end,
           s.restored_at
      into v_company, v_direction, v_number, v_doc_type, v_issue, v_sent, v_due,
           v_amount, v_currency, v_status, v_vat, v_restored
      from public.sef_inbox s
     where s.id = p_source_id
       and s.state = 'ignored'
       and s.imported_invoice_id is null
       for update;
    if not found then
      raise exception using errcode = 'SEFPB',
        message = 'Ova faktura više nije među zanemarenim: već je proknjižena, povezana ili vraćena u red. Ništa nije promenjeno.';
    end if;
  else
    raise exception using errcode = 'invalid_parameter_value',
      message = 'Izvor mora biti archive ili ignored. Ništa nije promenjeno.';
  end if;

  -- R10: only the statement's own company's SEF invoices.
  if v_company is distinct from p_company_id then
    raise exception using errcode = 'SEFPB',
      message = 'Ova faktura sa SEF-a pripada drugoj firmi, a ne firmi ovog izvoda. Ništa nije promenjeno.';
  end if;

  if lower(coalesce(v_status, '')) in ('cancelled', 'storno', 'rejected') then
    raise exception using errcode = 'SEFPB',
      message = 'Faktura je stornirana, otkazana ili odbijena na SEF-u i ne knjiži se. Ništa nije promenjeno.';
  end if;

  if not exists (
       select 1 from public.partners p
        where p.id = p_partner_id
          and nullif(regexp_replace(coalesce(p.tax_id, ''), '\D', '', 'g'), '')
              = nullif(regexp_replace(coalesce(v_vat, ''), '\D', '', 'g'), '')) then
    raise exception using errcode = 'SEFPB',
      message = 'Izabrani partner nema PIB ove fakture sa SEF-a. Ništa nije promenjeno.';
  end if;

  if v_amount is null or v_amount = 0 then
    raise exception using errcode = 'SEFPB',
      message = 'Faktura sa SEF-a nema iznos, pa ne može da se proknjiži. Ništa nije promenjeno.';
  end if;

  -- No currency is dinars, as everywhere else in the app (ruling R4).
  v_currency := coalesce(nullif(upper(btrim(coalesce(v_currency, ''))), ''), 'RSD');
  if v_currency not in ('RSD', 'EUR', 'USD') then
    raise exception using errcode = 'SEFPB',
      message = format('Faktura sa SEF-a je u valuti %s, a knjiže se samo RSD, EUR i USD. Ništa nije promenjeno.', v_currency);
  end if;

  v_date := coalesce(v_issue, (v_sent at time zone 'Europe/Belgrade')::date);
  if v_date is null then
    raise exception using errcode = 'SEFPB',
      message = 'Faktura sa SEF-a nema datum izdavanja, pa ne može da se proknjiži. Ništa nije promenjeno.';
  end if;

  -- SEF writes the kind as a word ('CreditNote') or as the UBL code, the
  -- matcher's rule (20261130100000). A credit note is negative in the books.
  v_credit := coalesce(v_doc_type, '') ~* 'credit' or btrim(coalesce(v_doc_type, '')) = '381';
  v_sign   := case when v_credit then -1 else 1 end;
  v_amount := v_sign * abs(v_amount);
  v_rsd    := v_sign * abs(p_amount_rsd);
  v_eur    := v_sign * abs(p_amount_eur);

  -- The figures must be the amount at the rates given (src/services/bookAmounts.ts):
  -- RSD at 1; EUR at its own euro rate and exactly its amount in euros; the
  -- dinars the amount at the rate, the euros the dinars at the euro rate.
  if p_exchange_rate <= 0 or p_eur_rate <= 0
     or (v_currency = 'RSD' and p_exchange_rate <> 1)
     or (v_currency = 'EUR' and (p_exchange_rate <> p_eur_rate or v_eur <> v_amount))
     or abs(v_rsd - round(v_amount * p_exchange_rate, 2)) > 0.01
     or (v_currency <> 'EUR' and abs(v_eur - round(v_rsd / p_eur_rate, 2)) > 0.01) then
    raise exception using errcode = 'SEFPB',
      message = 'Iznosi u dinarima i evrima ne odgovaraju iznosu fakture po datom kursu. Ništa nije promenjeno.';
  end if;

  -- The opening import was subject to the period lock; so is this. Said here
  -- in Serbian, naming the month, while the lock is on (as the lock decides).
  if coalesce((select f.enabled from public.feature_flags f where f.name = 'period_lock'), true)
     and exists (select 1 from public.closed_periods cp
                  where cp.company_id = v_company
                    and cp.period = date_trunc('month', v_date)::date) then
    raise exception using errcode = 'check_violation',
      message = format('Period %s je zaključan za ovu firmu, a faktura je izdata %s — ništa nije promenjeno. Otključajte ga u Podešavanjima i pokušajte ponovo.',
                       to_char(v_date, 'YYYY-MM'), to_char(v_date, 'DD.MM.YYYY'));
  end if;

  insert into public.invoices (
    company_id, partner_id, invoice_number, invoice_date, due_date, type, document_type,
    currency, amount, exchange_rate, eur_rate, amount_rsd, amount_eur,
    status, pl_impact, opening_balance, tags, note)
  values (
    v_company, p_partner_id, v_number, v_date, coalesce(v_due, v_date),
    case when v_direction = 'sales' then 'revenue' else 'expense' end,
    case when v_credit then 'credit_note' else 'invoice' end,
    v_currency, v_amount, p_exchange_rate, p_eur_rate, v_rsd, v_eur,
    'unpaid', false, true, array['Početno stanje — dodato iz izvoda'],
    'Faktura sa SEF-a iz perioda pre početka knjiga, dodata u početno stanje pri zatvaranju iz izvoda.')
  returning id into v_invoice;

  if p_source = 'archive' then
    perform public.sef_archive_move_to_inbox(p_source_id, v_invoice);
  else
    -- Out of 'ignored' only into the queue (the guard clears the ignored
    -- columns there), then straight on to the invoice.
    update public.sef_inbox set state = 'pending' where id = p_source_id and state = 'ignored';
    update public.sef_inbox
       set state = 'imported', imported_invoice_id = v_invoice, imported_at = now(), restored_at = v_restored
     where id = p_source_id and state = 'pending' and imported_invoice_id is null;
    if not found then
      raise exception using errcode = 'SEFPB',
        message = 'Ova faktura više nije među zanemarenim: već je proknjižena, povezana ili vraćena u red. Ništa nije promenjeno.';
    end if;
  end if;

  return v_invoice;
end $$;

revoke all on function public.book_pre_books_invoice(uuid, text, uuid, uuid, numeric, numeric, numeric, numeric) from public, anon;
grant execute on function public.book_pre_books_invoice(uuid, text, uuid, uuid, numeric, numeric, numeric, numeric) to authenticated;

-- ── 3. Linking a waiting inbox row with an opening invoice it was proposed ─

create or replace function public.sef_inbox_link_opening_row(p_id uuid, p_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  s public.sef_inbox%rowtype;
  i record;
begin
  if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Samo finansijski tim može da poveže fakturu sa SEF-a sa početnim stanjem. Ništa nije promenjeno.';
  end if;
  if p_id is null or p_invoice_id is null then
    raise exception using errcode = 'null_value_not_allowed',
      message = 'Nije rečeno koja faktura sa SEF-a se povezuje i sa kojom fakturom iz početnog stanja. Ništa nije promenjeno.';
  end if;

  select * into s from public.sef_inbox where id = p_id for update;
  if not found then
    raise exception using errcode = 'SEFOL',
      message = 'Ova faktura sa SEF-a više ne čeka u sandučetu: proknjižena je, povezana, odbijena ili zanemarena. Ništa nije promenjeno.';
  end if;
  if not coalesce(public.has_company_access(s.company_id), false) then
    raise exception using errcode = 'insufficient_privilege',
      message = 'Nemate pristup firmi ove fakture sa SEF-a. Ništa nije promenjeno.';
  end if;
  if s.state <> 'pending' or s.imported_invoice_id is not null then
    raise exception using errcode = 'SEFOL',
      message = 'Ova faktura sa SEF-a više ne čeka u sandučetu: proknjižena je, povezana, odbijena ili zanemarena. Ništa nije promenjeno.';
  end if;
  -- The automatic link's rule (sef_inbox_link_opening): a voided invoice is nobody's.
  if lower(coalesce(s.sef_status, '')) in ('cancelled', 'storno', 'rejected') then
    raise exception using errcode = 'SEFOL',
      message = 'Faktura je stornirana, otkazana ili odbijena na SEF-u i ne povezuje se sa početnim stanjem. Ništa nije promenjeno.';
  end if;

  -- Locked, so two rows linking one invoice at once are taken one after the other.
  select inv.id, inv.company_id, inv.opening_balance, inv.deleted_at into i
    from public.invoices inv where inv.id = p_invoice_id for update;
  if not found or i.deleted_at is not null or not coalesce(i.opening_balance, false) then
    raise exception using errcode = 'SEFOL',
      message = 'Ta faktura nije u početnom stanju: obrisana je ili nema oznaku početnog stanja. Ništa nije promenjeno.';
  end if;
  if i.company_id is distinct from s.company_id then
    raise exception using errcode = 'SEFOL',
      message = 'Ta faktura iz početnog stanja pripada drugoj firmi, a ne firmi ove fakture sa SEF-a. Ništa nije promenjeno.';
  end if;
  if exists (select 1 from public.sef_inbox x where x.imported_invoice_id = p_invoice_id) then
    raise exception using errcode = 'SEFOL',
      message = 'Ta faktura iz početnog stanja već ima svoju fakturu sa SEF-a. Ništa nije promenjeno.';
  end if;
  if not exists (
       select 1
         from public.opening_match(s.company_id, s.direction,
                                   case when s.direction = 'sales' then s.customer_vat_number else s.supplier_vat_number end,
                                   s.document_number, s.document_type, s.amount, s.currency) m
        where m.invoice_id = p_invoice_id) then
    raise exception using errcode = 'SEFOL',
      message = 'Ta faktura iz početnog stanja više ne odgovara ovoj fakturi sa SEF-a po PIB-u, broju, iznosu, valuti ili vrsti. Ništa nije promenjeno.';
  end if;

  -- Exactly as sef_inbox_mark_imported marks a row.
  update public.sef_inbox
     set state = 'imported', imported_invoice_id = p_invoice_id, imported_at = now()
   where id = p_id and state = 'pending' and imported_invoice_id is null;
  if not found then
    raise exception using errcode = 'SEFOL',
      message = 'Ova faktura sa SEF-a više ne čeka u sandučetu: proknjižena je, povezana, odbijena ili zanemarena. Ništa nije promenjeno.';
  end if;
end $$;

comment on function public.sef_inbox_link_opening_row(uuid, uuid) is
  'Links a waiting SEF inbox row with an opening-balance invoice it was proposed for, re-checking the proposal (R15). can_write_books(). 20261130110000.';

revoke all on function public.sef_inbox_link_opening_row(uuid, uuid) from public, anon;
grant execute on function public.sef_inbox_link_opening_row(uuid, uuid) to authenticated;

-- ── 4. Checks ───────────────────────────────────────────────────────────────

do $$
declare
  v_book text := 'public.book_pre_books_invoice(uuid, text, uuid, uuid, numeric, numeric, numeric, numeric)';
  v_cand text := 'public.pre_books_candidates(uuid, uuid, text)';
  v_link text := 'public.sef_inbox_link_opening_row(uuid, uuid)';
  v_def  boolean;
  v_conf text[];
  v_src  text;
begin
  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_conf, v_src from pg_proc p where p.oid = v_book::regprocedure;
  if not v_def or not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
    raise exception '% is not security definer with search_path public, pg_temp -- rolling back', v_book;
  end if;
  if v_src not like '%if not coalesce(public.can_write_books(), false) then%'
     or v_src not like '%if not coalesce(public.has_company_access(p_company_id), false) then%'
     or v_src not like '%if v_company is distinct from p_company_id then%' then
    raise exception '% does not ask can_write_books(), has_company_access() and the company of the source -- rolling back', v_book;
  end if;
  if v_src not like '%''unpaid'', false, true, array[''Početno stanje — dodato iz izvoda'']%' then
    raise exception '% does not book unpaid, without P&L, as opening balance, with the tag -- rolling back', v_book;
  end if;
  if v_src not like '%from public.closed_periods cp%' then
    raise exception '% does not ask the period lock -- rolling back', v_book;
  end if;

  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_conf, v_src from pg_proc p where p.oid = v_cand::regprocedure;
  if v_def or not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
    raise exception '% must be invoker with search_path public, pg_temp -- rolling back', v_cand;
  end if;
  if (length(v_src) - length(replace(v_src, 'where public.is_member() and public.has_company_access(p_company_id)', '')))
     / length('where public.is_member() and public.has_company_access(p_company_id)') <> 2
     or (length(v_src) - length(replace(v_src, '_id = p_company_id', ''))) / length('_id = p_company_id') <> 2 then
    raise exception '% does not ask is_member(), company access and the company in both branches -- rolling back', v_cand;
  end if;
  if (length(v_src) - length(replace(v_src, '_type, '''') ~* ''credit'' or btrim(coalesce(', '')))
     / length('_type, '''') ~* ''credit'' or btrim(coalesce(') <> 2 then
    raise exception '% does not leave credit notes out of both branches -- rolling back', v_cand;
  end if;
  if v_src not like '%and a.turnover_date < public.books_start()%' then
    raise exception '% offers archive invoices whose turnover is not before books start (R14) -- rolling back', v_cand;
  end if;

  select p.prosecdef, p.proconfig, p.prosrc into v_def, v_conf, v_src from pg_proc p where p.oid = v_link::regprocedure;
  if not v_def or not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
    raise exception '% is not security definer with search_path public, pg_temp -- rolling back', v_link;
  end if;
  if v_src not like '%if not coalesce(public.can_write_books(), false) then%'
     or v_src not like '%if not coalesce(public.has_company_access(s.company_id), false) then%'
     or v_src not like '%if s.state <> ''pending'' or s.imported_invoice_id is not null then%'
     or v_src not like '%not coalesce(i.opening_balance, false)%'
     or v_src not like '%if i.company_id is distinct from s.company_id then%'
     or v_src not like '%if exists (select 1 from public.sef_inbox x where x.imported_invoice_id = p_invoice_id) then%'
     or v_src not like '%from public.opening_match(s.company_id, s.direction,%' then
    raise exception '% does not ask everything R15 asks before linking -- rolling back', v_link;
  end if;
  if has_function_privilege('anon', v_link, 'execute') or not has_function_privilege('authenticated', v_link, 'execute') then
    raise exception '% must be executable by authenticated and not by anon -- rolling back', v_link;
  end if;

  -- One wording for every can_write_books() refusal of 20261130090000..110000.
  if exists (select 1 from pg_proc p
              where p.oid in ('public.sef_inbox_ignore(uuid[])'::regprocedure, 'public.sef_inbox_unignore(uuid[])'::regprocedure,
                              v_book::regprocedure, v_link::regprocedure)
                and p.prosrc not like '%if not coalesce(public.can_write_books(), false) then
    raise exception using errcode = ''insufficient_privilege'',
      message = ''Samo finansijski tim može da %') then
    raise exception 'a can_write_books() refusal of the SEF archive functions is not worded „Samo finansijski tim može da …“ -- rolling back';
  end if;

  if has_function_privilege('anon', v_book, 'execute') or has_function_privilege('anon', v_cand, 'execute') then
    raise exception 'anon may execute the pre-books functions -- rolling back';
  end if;
  if not has_function_privilege('authenticated', v_book, 'execute')
     or not has_function_privilege('authenticated', v_cand, 'execute') then
    raise exception 'authenticated may not execute the pre-books functions -- rolling back';
  end if;
  -- The move stays the owner's alone.
  if has_function_privilege('authenticated', 'public.sef_archive_move_to_inbox(uuid, uuid)', 'execute')
     or has_function_privilege('service_role', 'public.sef_archive_move_to_inbox(uuid, uuid)', 'execute') then
    raise exception 'sef_archive_move_to_inbox is executable from outside -- rolling back';
  end if;
end $$;

commit;
