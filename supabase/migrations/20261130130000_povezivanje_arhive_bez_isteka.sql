-- ============================================================================
-- Linking the SEF archive with the opening balance within the statement
-- timeout
--
-- Stands on 20261130100000 (opening_match, sef_archive_link,
-- sef_inbox_link_opening). Changes no answer: the matcher's rule and every
-- function's result are what they were; only the time it takes changes.
--
-- WHAT WENT WRONG. Once the opening-balance invoices were marked,
-- `sef_archive_link` stopped within the API's statement timeout. It asks
-- `opening_match` about EVERY archive row (a lateral call per row), and one
-- call cost about a millisecond whatever the row: the matcher found the
-- partner by `regexp_replace(tax_id, '\D', '', 'g') = PIB`, which no index
-- serves, so every call ran the regular expression over EVERY partner; and
-- "already has its SEF invoice" (`sef_inbox.imported_invoice_id`) had no
-- index either, so a PIB that did find invoices read the whole inbox. Then
-- every archive row scanned all the matches twice more (one subquery for the
-- sure ids, one for all ids). Several thousand rows times that is the timeout.
--
-- THE FIX, in two parts, neither of which touches the rule:
--
-- 1. Indexes the matcher's own expressions can use, so one call is a seek:
--    the partners' PIB digits (the very expression `opening_match` compares),
--    the live opening invoices by partner, and the inbox's link to an
--    invoice. `opening_match` itself is not replaced; the browser's calls and
--    `sef_archive_decide`, `sef_inbox_link_opening` and
--    `sef_inbox_link_opening_row` get faster with no change to them.
--
-- 2. `sef_archive_link` asks `opening_match` only about the archive rows
--    whose PIB (digits only) belongs to a partner of one of the company's
--    live opening invoices. `opening_match` finds a candidate only through
--    exactly such a partner (same company, `opening_balance`, not deleted,
--    `regexp_replace(tax_id) = PIB digits`), so for every other row it answers
--    nothing, and nothing is what that row gets: an empty proposal list, as
--    before. Each row's sure and proposed ids are then gathered once, grouped
--    by row, instead of a scan of all matches per row. The same ids in the
--    same order: `array_agg(... order by invoice_id)` for the sure ones (less
--    those two live SEF invoices are both sure of), `array_agg(... order by
--    sure desc, invoice_id)` for all of them. Every archive row is still
--    visited, in the same order, with the same decision.
--
-- Grants are unchanged: `sef_archive_link` and `sef_inbox_link_opening` the
-- service role's only, `opening_match` authenticated and service_role.
-- ============================================================================

begin;

-- ── 1. Indexes ──────────────────────────────────────────────────────────────

-- The expression is opening_match's, character for character (checked below),
-- so the planner can seek the partner instead of running it over all of them.
create index if not exists partners_tax_id_digits_idx
  on public.partners ((regexp_replace(coalesce(tax_id, ''), '\D', '', 'g')));

-- The live opening invoices of a partner: the matcher's candidates.
create index if not exists invoices_opening_by_partner_idx
  on public.invoices (partner_id)
  where opening_balance and deleted_at is null;

-- "This invoice already has its SEF invoice."
create index if not exists sef_inbox_imported_invoice_idx
  on public.sef_inbox (imported_invoice_id);

-- The expression index has statistics only after an analyze.
analyze public.partners;

-- ── 2. Linking the archive ──────────────────────────────────────────────────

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
    -- The PIBs (digits only) of the partners of the company's live opening
    -- invoices. opening_match finds a candidate only through such a partner,
    -- so a row whose PIB is not here gets nothing from it and is not asked.
    with opening_vat as materialized (
      select distinct regexp_replace(coalesce(pa.tax_id, ''), '\D', '', 'g') as vat
        from public.invoices i
        join public.partners pa on pa.id = i.partner_id
       where i.company_id = p_company and i.opening_balance and i.deleted_at is null
    ),
    asked as materialized (
      select a.id, a.company_id, a.direction, a.partner_vat_number, a.document_number,
             a.document_type, a.amount, a.currency, a.sef_status, a.proposal_rejected_ids
        from public.sef_archive a
       where a.company_id = p_company and a.opening_invoice_id is null
         and nullif(regexp_replace(coalesce(a.partner_vat_number, ''), '\D', '', 'g'), '')
             in (select o.vat from opening_vat o)
    ),
    -- Every candidate of every row first. Rejected invoices are out before
    -- "sure" is counted, so a rejection is never undone by a re-link.
    m as materialized (
      select a.id as archive_id, x.invoice_id, x.sure,
             lower(coalesce(a.sef_status, '')) in ('cancelled', 'storno', 'rejected') as voided
        from asked a
        cross join lateral public.opening_match(a.company_id, a.direction, a.partner_vat_number,
                                                a.document_number, a.document_type, a.amount, a.currency) x
       where not (x.invoice_id = any (a.proposal_rejected_ids))
    ),
    -- No guessing on the SEF side either: an opening invoice that is the sure
    -- match of two live SEF invoices is nobody's sure match. (A voided one
    -- does not compete: it is never moved.)
    tied as (
      select m.invoice_id from m where m.sure and not m.voided
       group by m.invoice_id having count(*) > 1
    ),
    -- Each row's ids, gathered once.
    per_row as (
      select m.archive_id,
             array_agg(m.invoice_id order by m.invoice_id)
               filter (where m.sure and t.invoice_id is null)            as sure_ids,
             array_agg(m.invoice_id order by m.sure desc, m.invoice_id)   as all_ids
        from m
        left join tied t on t.invoice_id = m.invoice_id
       group by m.archive_id
    )
    select a.id, a.sef_status, a.proposal_invoice_ids,
           coalesce(p.sure_ids, '{}') as sure_ids,
           coalesce(p.all_ids, '{}')  as all_ids
      from public.sef_archive a
      left join per_row p on p.archive_id = a.id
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

-- ── 3. Checks ───────────────────────────────────────────────────────────────

do $$
declare
  v_link  text := 'public.sef_archive_link(uuid)';
  v_inbox text := 'public.sef_inbox_link_opening(uuid)';
  v_match text := 'public.opening_match(uuid, text, text, text, text, numeric, text)';
  v_sig   text;
  v_def   boolean;
  v_conf  text[];
  v_src   text;
begin
  -- The service role's steps: definer, pinned, the service role's alone.
  foreach v_sig in array array[v_link, v_inbox] loop
    select p.prosecdef, p.proconfig into v_def, v_conf from pg_proc p where p.oid = v_sig::regprocedure;
    if not v_def or not ('search_path=public, pg_temp' = any (coalesce(v_conf, '{}'::text[]))) then
      raise exception '% is not security definer with search_path public, pg_temp -- rolling back', v_sig;
    end if;
    if has_function_privilege('anon', v_sig, 'execute') or has_function_privilege('authenticated', v_sig, 'execute')
       or not has_function_privilege('service_role', v_sig, 'execute') then
      raise exception '% must be executable by service_role only -- rolling back', v_sig;
    end if;
  end loop;

  -- The one matcher: invoker, authenticated and service_role, not anon.
  select p.prosecdef, p.prosrc into v_def, v_src from pg_proc p where p.oid = v_match::regprocedure;
  if v_def then
    raise exception '% is security definer and must not be -- rolling back', v_match;
  end if;
  if has_function_privilege('anon', v_match, 'execute')
     or not has_function_privilege('authenticated', v_match, 'execute')
     or not has_function_privilege('service_role', v_match, 'execute') then
    raise exception '% must be executable by authenticated and service_role and not by anon -- rolling back', v_match;
  end if;
  -- The index serves the matcher only while both say the same expression.
  -- (A backslash escapes in LIKE, so the pattern spells \D as \\D.)
  if v_src not like '%and regexp_replace(coalesce(pa.tax_id, ''''), ''\\D'', '''', ''g'') = s.vat%'
     or v_src not like '%from public.sef_inbox x where x.imported_invoice_id = i.id%'
     or v_src not like '%and i.opening_balance%and i.deleted_at is null%' then
    raise exception '% no longer compares what the new indexes serve -- rolling back', v_match;
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'partners' and indexname = 'partners_tax_id_digits_idx'
                    and indexdef like '%(regexp_replace(COALESCE(tax_id, ''''::text), ''\\D''::text, ''''::text, ''g''::text))') then
    raise exception 'partners_tax_id_digits_idx is missing or indexes another expression -- rolling back';
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'invoices' and indexname = 'invoices_opening_by_partner_idx'
                    and indexdef like '%(partner_id) WHERE (opening_balance AND (deleted_at IS NULL))') then
    raise exception 'invoices_opening_by_partner_idx is missing or has another predicate -- rolling back';
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'sef_inbox' and indexname = 'sef_inbox_imported_invoice_idx'
                    and indexdef like '%(imported_invoice_id)') then
    raise exception 'sef_inbox_imported_invoice_idx is missing -- rolling back';
  end if;

  -- The archive still asks the one matcher, only about rows of an opening
  -- partner's PIB, and still drops rejected ids and SEF-side ties.
  select p.prosrc into v_src from pg_proc p where p.oid = v_link::regprocedure;
  if v_src not like '%cross join lateral public.opening_match(a.company_id, a.direction, a.partner_vat_number,%'
     or v_src not like '%where i.company_id = p_company and i.opening_balance and i.deleted_at is null%'
     or v_src not like '%where not (x.invoice_id = any (a.proposal_rejected_ids))%'
     or v_src not like '%filter (where m.sure and t.invoice_id is null)%'
     or v_src not like '%group by m.invoice_id having count(*) > 1%'
     or v_src not like '%if coalesce(auth.role(), '''') <> ''service_role'' then%' then
    raise exception '% no longer asks opening_match as 20261130100000 did -- rolling back', v_link;
  end if;
end $$;

commit;
