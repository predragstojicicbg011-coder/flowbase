-- ============================================================================
-- Deleting a statement or a transaction deletes its movement
-- (brisanje briše kretanje)
--
-- WHAT THIS FILE CHANGES. Two functions, and nothing else.
--
--   `public.delete_transaction_cascade(uuid, uuid)`  -- last: 20261125090000
--   `public.delete_statement_cascade(text, uuid)`    -- last: 20261130150000
--
-- Both are re-created from THOSE bodies, FlowBase's own, word for word, every
-- step in its order, every key it returns, the same definer, search_path and
-- grants. Ported in behaviour from Mintflow's 20261212090000 (the movement
-- step) and 20270113100000 (a deleted payment reopens only an annuity
-- credit), not from Mintflow's bodies: FlowBase's deletes have their own
-- checks, Serbian refusals, statement lines and covers. What is added:
--
--   * a step that deletes the credit movements the deleted rows recorded on
--     revolving lines, and a `movements_deleted` key in the result;
--   * `and kind = 'annuity'` on the step that reopens a closed credit.
--
-- ── THE HOLE ───────────────────────────────────────────────────────────────
--
-- 20261204090000 gives a revolving line a dated ledger, `credit_movements`,
-- and a trigger that keeps `credits.principal_amount` equal to its net. A
-- repayment or a drawdown recorded from a bank line carries that line's
-- `transaction_id`. Both deletes are SOFT, so `on delete set null` never
-- fires: without this file, undoing a mis-imported statement would leave the
-- movement standing, the line's principal moved by a payment the books no
-- longer contain, and the bank line that justified it gone from every screen.
--
-- These two functions are the UNDO of a booking: the rows are withdrawn as
-- never having been booked, and a movement written from the same bank line is
-- one of those rows. Deleting it fires `credit_movements_mirror`, which
-- re-derives the principal by itself: one writer, as designed.
--
-- The interest schedule is priced in the application (revolvingCredit.ts) and
-- is NOT rebuilt here.
--
-- ── ONLY AN ANNUITY CREDIT IS REOPENED ─────────────────────────────────────
--
-- A revolving line has instalments too -- its interest months -- but it is
-- closed by the owner, never by a balance (closeCreditIfSettled leaves every
-- one open). Reopening one because a deleted line paid one of its interest
-- months would undo his decision silently. So both reopen steps ask
-- `kind = 'annuity'`; a closed revolving line stays closed.
--
-- Tests: supabase/tests/revolving_kretanja_test.sql (sections 4-6) and
-- supabase/tests/delete_statement_cascade_test.sql (unchanged behaviour).
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file stands on ──────────────────────────────────────────────
do $$
begin
  if to_regclass('public.credit_movements') is null then
    raise exception
      'public.credit_movements is not there, so both functions below would name a table that does not exist and every delete would fail at CALL time. 20261204090000 has not been applied -- rolling back';
  end if;
  if to_regprocedure('public.delete_transaction_cascade(uuid, uuid)') is null
     or to_regprocedure('public.delete_statement_cascade(text, uuid)') is null then
    raise exception
      'delete_transaction_cascade(uuid, uuid) or delete_statement_cascade(text, uuid) is not there, so this file would CREATE rather than replace -- rolling back';
  end if;
  if to_regclass('public.statement_lines') is null or to_regclass('public.statement_bank_balances') is null then
    raise exception
      'statement_lines or statement_bank_balances is not there; the statement delete below is 20261130150000''s body and needs both -- rolling back';
  end if;
  if not exists (select 1 from pg_constraint
                  where conrelid = 'public.credits'::regclass and conname = 'credits_kind_check') then
    raise exception 'public.credits has no credits_kind_check, so `kind = ''annuity''` would not tell the two kinds apart -- rolling back';
  end if;
end $$;

-- ── A. One transaction ───────────────────────────────────────────────────────
--
-- 20261125090000's body, with the reopen asked of an annuity credit only and
-- the movement step added last.
create or replace function public.delete_transaction_cascade(
  p_transaction_id uuid,
  p_deleted_by     uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_links   int;
  v_insts   int;
  v_credits uuid[];
  v_reopen  int;
  v_moves   int;
begin
  -- First, and the only check: soft_delete_row refuses anybody but an
  -- administrator or an owner with access to the row's company.
  if not public.soft_delete_row('transactions', p_transaction_id, auth.uid()) then
    raise exception 'No transaction with id % — nothing was deleted.', p_transaction_id
      using errcode = 'no_data_found';
  end if;

  delete from public.invoice_transaction_links where transaction_id = p_transaction_id;
  get diagnostics v_links = row_count;

  with reopened as (
    update public.credit_installments
       set transaction_id = null, status = 'outstanding', paid_date = null, paid_amount = 0
     where transaction_id = p_transaction_id
    returning credit_id
  )
  select count(*), array_agg(distinct credit_id) into v_insts, v_credits from reopened;

  -- A credit closed by the payment this was is open again (20261125090000)
  -- -- when it is an annuity credit. A revolving line is closed by the owner,
  -- never by a balance (closeCreditIfSettled leaves it open), so a deleted
  -- payment of one of its interest months does not undo his decision
  -- (20261204100000, after Mintflow 20270113100000).
  update public.credits
     set status = 'active', updated_at = now()
   where id = any (coalesce(v_credits, '{}'))
     and status = 'closed'
     and kind = 'annuity';
  get diagnostics v_reopen = row_count;

  -- And the movement it recorded on a revolving line (20261204100000). The
  -- soft delete above fires no `on delete set null`, so without this the
  -- movement would stay and credits.principal_amount would keep the figure
  -- it moved to. Deleting the row fires `credit_movements_mirror`, which
  -- re-derives the column by itself; nothing here writes it.
  delete from public.credit_movements
   where transaction_id = p_transaction_id;
  get diagnostics v_moves = row_count;

  return jsonb_build_object('invoice_links_removed', v_links,
                           'installments_unlinked', v_insts,
                           'credits_reopened', v_reopen,
                           'movements_deleted', v_moves);
end $$;

revoke all on function public.delete_transaction_cascade(uuid, uuid) from public;
revoke all on function public.delete_transaction_cascade(uuid, uuid) from anon;
grant execute on function public.delete_transaction_cascade(uuid, uuid) to authenticated, service_role;

comment on function public.delete_transaction_cascade(uuid, uuid) is
  'Soft-deletes one transaction (through soft_delete_row, which checks the '
  'caller) and what references it: its invoice allocations and the credit '
  'instalments it closed, reopens an annuity credit those instalments had '
  'closed (a revolving line stays as its owner left it), and deletes the '
  'credit movement it recorded on a revolving line, whose mirror puts the '
  'line''s principal back. deleted_by is the caller. The transaction keeps '
  'its import_hash. SECURITY DEFINER. 20261125090000, 20261204100000.';

-- ── B. A whole statement ─────────────────────────────────────────────────────
--
-- 20261130150000's body, with step 3b asked of an annuity credit only and
-- step 3c added before the invoices are restated.
create or replace function public.delete_statement_cascade(
  p_batch_id   text,
  p_deleted_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n_tx       int;
  n_pt       int;
  n_links    int;
  n_inst     int;
  n_credits  int;
  v_credits  uuid[];
  n_invoices int;
  n_logs     int;
  n_lines    int;
  n_kept     int;
  n_covers   int;
  n_moves    int;
  v_role     text;
  v_batch    uuid;
  v_inv      text;
  v_months   text;
begin
  if p_batch_id is null or btrim(p_batch_id) = '' then
    raise exception 'Nije naveden nijedan izvod.' using errcode = 'invalid_parameter_value';
  end if;

  -- 0. Who may (20261125090000). `security definer` has thrown the policies
  --    away, so what they decided is decided here, before any write.
  v_role := public.get_my_role();
  if v_role is null or v_role not in ('administrator', 'owner') or not public.is_member() then
    raise exception 'Samo administrator ili vlasnik može da obriše izvod.'
      using errcode = 'insufficient_privilege';
  end if;

  --    The columns hold a uuid and the name arrives as text. Read once; a
  --    name that is not a uuid matches nothing and ends in the "nema
  --    nijednu stavku" refusal below.
  begin
    v_batch := btrim(p_batch_id)::uuid;
  exception when invalid_text_representation then
    v_batch := null;
  end;

  --    And every line of the batch (20261130150000).
  if exists (select 1 from public.transactions t
              where t.import_batch_id = v_batch and t.deleted_at is null
                and not public.has_company_access(t.company_id))
     or exists (select 1 from public.passthrough p
              where p.import_batch_id = v_batch and p.deleted_at is null
                and not public.has_company_access(p.company_id))
     or exists (select 1 from public.statement_lines l
              where l.import_batch_id = v_batch
                and not public.has_company_access(l.company_id)) then
    raise exception 'Nemate pristup toj firmi.'
      using errcode = 'insufficient_privilege';
  end if;

  -- Which invoices this batch was paying, captured BEFORE the allocations go,
  -- because afterwards there is nothing left to say so.
  drop table if exists pg_temp._touched_invoices;
  create temporary table _touched_invoices on commit drop as
  select distinct l.invoice_id
    from public.invoice_transaction_links l
    join public.transactions t on t.id = l.transaction_id
   where t.import_batch_id = v_batch;

  -- 0b. The statement's own rows in a locked month (20261125090000). The
  --    period-lock trigger would refuse step 1 in English; the same test is
  --    asked here, before any write, of every live row of the batch -- and of
  --    its lines and covers (20261130150000), which step 1b deletes.
  select string_agg(distinct to_char(d.dt, 'YYYY-MM'), ', ' order by to_char(d.dt, 'YYYY-MM'))
    into v_months
    from (select t.company_id, t.transaction_date as dt from public.transactions t
           where t.import_batch_id = v_batch and t.deleted_at is null
          union all
          select p.company_id, p.transaction_date from public.passthrough p
           where p.import_batch_id = v_batch and p.deleted_at is null
          union all
          select l.company_id, l.statement_date from public.statement_lines l
           where l.import_batch_id = v_batch
          union all
          select c.company_id, c.statement_date from public.statement_bank_balances c
           where c.import_batch_id = v_batch) d
    join public.closed_periods cp
      on cp.company_id = d.company_id
     and cp.period = date_trunc('month', d.dt)::date
   where coalesce((select f.enabled from public.feature_flags f
                    where f.name = 'period_lock'), true);
  if v_months is not null then
    raise exception
      'Ništa nije obrisano: izvod ima stavke u zaključanom periodu % — otključajte % u Podešavanjima → Zaključani periodi, pa ponovo obrišite izvod.',
      v_months, v_months
      using errcode = 'check_violation';
  end if;

  --    An invoice this batch paid that is dated in a locked month
  --    (20261125090000). Step 4 would rewrite its status and
  --    `period_lock_invoices` would refuse it after the writes, naming a month
  --    the statement is not in. The refusal stands; it is asked here, before
  --    any write, with the `enforce_period_lock` test (the switch, then
  --    `closed_periods` by the invoice's company and the month of
  --    `invoice_date`), and said plainly.
  select string_agg(distinct coalesce(i.invoice_number, '(bez broja)'), ', '),
         string_agg(distinct to_char(i.invoice_date, 'YYYY-MM'), ', ')
    into v_inv, v_months
    from public.invoices i
    join public.closed_periods cp
      on cp.company_id = i.company_id
     and cp.period = date_trunc('month', i.invoice_date)::date
   where i.id in (select invoice_id from pg_temp._touched_invoices)
     and coalesce((select f.enabled from public.feature_flags f
                    where f.name = 'period_lock'), true);
  if v_inv is not null then
    raise exception
      'Ništa nije obrisano: ovaj izvod je platio fakturu(e) % datiranu(e) u zaključanom periodu %, pa bi njegovo brisanje promenilo dug po njima u zaključanom mesecu — otključajte % u Podešavanjima → Zaključani periodi, pa ponovo obrišite izvod.',
      v_inv, v_months, v_months
      using errcode = 'check_violation';
  end if;

  -- 1. Soft delete the transactions. First, because the closed-period trigger
  --    is the only thing that refuses any of this, and it must refuse before
  --    an allocation has been removed.
  --
  --    `import_hash` is cleared in the same write (20261125090000): the
  --    unique indexes on it count soft-deleted rows, and a statement that was
  --    deleted must import again rather than read as "already imported".
  update public.transactions
     set deleted_at = now(), deleted_by = auth.uid(), import_hash = null
   where import_batch_id = v_batch
     and deleted_at is null;
  get diagnostics n_tx = row_count;

  update public.passthrough
     set deleted_at = now(), deleted_by = auth.uid(), import_hash = null
   where import_batch_id = v_batch
     and deleted_at is null;
  get diagnostics n_pt = row_count;

  -- 1b. The statement's lines and cover (20261130150000). A line of this
  --    batch that a live booking of ANOTHER batch uses (rejected here, booked
  --    there) passes to that batch and stays; the batch of the earliest such
  --    booking takes it. Every other line of the batch goes, and its cover.
  --    A line of another batch that a booking of this one used is not
  --    touched. A booking with no batch is not "another statement": the line
  --    it uses goes with this one (and the booking's link is cleared by the
  --    foreign key), and neither is a booking of another company: its link
  --    cannot be checked by RLS (a foreign key reads past it), so it never
  --    takes a line across companies.
  with passing as (
    select distinct on (l.id) l.id, k.batch
      from public.statement_lines l
      join lateral (
        select t.import_batch_id as batch, t.created_at
          from public.transactions t
         where t.statement_line_id = l.id
           and t.company_id = l.company_id
           and t.deleted_at is null
           and t.import_batch_id is not null
           and t.import_batch_id is distinct from v_batch
        union all
        select p.import_batch_id, p.created_at
          from public.passthrough p
         where p.statement_line_id = l.id
           and p.company_id = l.company_id
           and p.deleted_at is null
           and p.import_batch_id is not null
           and p.import_batch_id is distinct from v_batch
      ) k on true
     where l.import_batch_id = v_batch
     order by l.id, k.created_at, k.batch
  )
  update public.statement_lines l
     set import_batch_id = passing.batch
    from passing
   where l.id = passing.id;
  get diagnostics n_kept = row_count;

  delete from public.statement_lines where import_batch_id = v_batch;
  get diagnostics n_lines = row_count;

  delete from public.statement_bank_balances where import_batch_id = v_batch;
  get diagnostics n_covers = row_count;

  if n_tx = 0 and n_pt = 0 and n_lines = 0 and n_kept = 0 and n_covers = 0 then
    raise exception
      'Izvod % nema nijednu stavku — možda je već obrisan, ili njegove stavke nikad nisu označene njime.',
      p_batch_id using errcode = 'no_data_found';
  end if;

  -- 2. The allocations. A deleted transaction must not go on closing an
  --    invoice.
  delete from public.invoice_transaction_links l
   using public.transactions t
   where l.transaction_id = t.id
     and t.import_batch_id = v_batch;
  get diagnostics n_links = row_count;

  -- 3. Credit instalments these rows were paying, back to outstanding.
  with reopened as (
    update public.credit_installments ci
       set transaction_id = null, paid_amount = 0, status = 'outstanding',
           paid_date = null, updated_at = now()
      from public.transactions t
     where ci.transaction_id = t.id
       and t.import_batch_id = v_batch
    returning ci.credit_id
  )
  select count(*), array_agg(distinct credit_id) into n_inst, v_credits from reopened;

  -- 3b. And a credit those instalments had closed, open again
  --    (20261125090000) -- when it is an annuity credit. A revolving line is
  --    closed by the owner, never by a balance (20261204100000, after
  --    Mintflow 20270113100000).
  update public.credits
     set status = 'active', updated_at = now()
   where id = any (coalesce(v_credits, '{}'))
     and status = 'closed'
     and kind = 'annuity';
  get diagnostics n_credits = row_count;

  -- 3c. And the movements these rows recorded on revolving lines
  --    (20261204100000). Undoing an import withdraws the rows it created; a
  --    movement is one of them. Joined on the transaction, because a
  --    movement carries no batch: its bank line is what says which import it
  --    belongs to. Deleting it fires `credit_movements_mirror`, which
  --    re-derives credits.principal_amount; nothing here writes that column.
  delete from public.credit_movements m
   using public.transactions t
   where m.transaction_id = t.id
     and t.import_batch_id = v_batch;
  get diagnostics n_moves = row_count;

  -- 4. The invoices, back to what they are now actually owed. Without this a
  --    fully paid invoice keeps saying `paid` while the payment that closed it
  --    is gone.
  update public.invoices i
     set status = v.calculated_status, updated_at = now()
    from public.v_invoice_status v
   where v.id = i.id
     and i.id in (select invoice_id from pg_temp._touched_invoices)
     and i.status is distinct from v.calculated_status;
  get diagnostics n_invoices = row_count;

  -- 5. And the statement record itself.
  delete from public.import_logs where filing_ref = p_batch_id;
  get diagnostics n_logs = row_count;

  return jsonb_build_object(
    'transactions_deleted', n_tx,
    'passthroughs_deleted', n_pt,
    'allocations_removed',  n_links,
    'installments_reopened', n_inst,
    'credits_reopened',     n_credits,
    'movements_deleted',    n_moves,
    'invoices_restated',    n_invoices,
    'statement_records_removed', n_logs,
    'statement_lines_removed', n_lines,
    'statement_lines_kept', n_kept,
    'bank_balances_removed', n_covers
  );
end;
$$;

revoke all on function public.delete_statement_cascade(text, uuid) from public;
revoke all on function public.delete_statement_cascade(text, uuid) from anon;
grant execute on function public.delete_statement_cascade(text, uuid) to authenticated, service_role;

comment on function public.delete_statement_cascade(text, uuid) is
  'Removes a posted statement and everything it created: its transactions and '
  'pass-throughs (soft, deleted_by the caller, their import_hash cleared so the '
  'file imports again), their invoice allocations, the credit instalments they '
  'closed (and the annuity credits those had closed), the credit movements '
  'they recorded on revolving lines (the mirror puts each line''s principal '
  'back), its statement lines (a line a live '
  'booking of another statement uses passes to that statement), its bank cover, '
  'and the statement record. Restates every invoice it touched. All or nothing: a '
  'closed month of its own rows or of an invoice it paid is refused before any '
  'write. SECURITY DEFINER, because the restrictive '
  '_hide_deleted policies refuse the soft delete under invoker and then hide '
  'the deleted rows from the steps keyed on them; it re-imposes administrator '
  'or owner, is_member() and has_company_access of every live row and line itself. '
  'The batch is compared as a uuid. 20261125090000, 20261130150000, '
  '20261204100000.';

-- ── C. The catalogue ─────────────────────────────────────────────────────────
--
-- No probe rows: what this file changes is one DELETE and one condition in
-- each function, and the source says whether they are there. The behaviour is
-- proved by supabase/tests/revolving_kretanja_test.sql.
do $$
declare
  v_fn  text;
  v_src text;
  v_cfg text[];
begin
  foreach v_fn in array array['delete_transaction_cascade', 'delete_statement_cascade'] loop
    if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = v_fn) <> 1 then
      raise exception 'public.% is not exactly one function -- rolling back', v_fn;
    end if;

    select p.prosrc, p.proconfig into v_src, v_cfg
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_fn and p.prosecdef;
    if v_src is null or not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'))) then
      raise exception 'public.% is not security definer with search_path=public, pg_temp, as 20261125090000 made it -- rolling back', v_fn;
    end if;

    if v_src !~ 'delete from public\.credit_movements\M' then
      raise exception 'public.% does not delete from credit_movements, so a withdrawn bank line would leave its movement standing and the line''s principal moved -- rolling back', v_fn;
    end if;
    if v_src !~ 'returning (ci\.)?credit_id\s+\)\s+select count\(\*\), array_agg\(distinct credit_id\) into'
       or v_src !~ 'update public\.credits\s+set status = ''active'', updated_at = now\(\)\s+where id = any \(coalesce\(v_credits, ''\{\}''\)\)\s+and status = ''closed''\s+and kind = ''annuity'';' then
      raise exception 'public.% does not reopen an ANNUITY credit (and only an annuity one) it reopened an instalment of -- rolling back', v_fn;
    end if;
    if v_src ~ 'deleted_by = p_deleted_by' then
      raise exception 'public.% writes deleted_by from its parameter, not auth.uid() -- rolling back', v_fn;
    end if;
  end loop;

  -- What 20261125090000 and 20261130150000 established, still standing.
  select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'delete_statement_cascade';
  if v_src not like '%v_role := public.get_my_role();%'
     or v_src not like '%v_role not in (''administrator'', ''owner'')%'
     or v_src not like '%or not public.is_member() then%'
     or v_src !~ 'not public\.has_company_access\(l\.company_id\)'
     or v_src ~ 'import_batch_id\s*=\s*p_batch_id'
     or v_src !~ 'delete from public\.statement_lines where import_batch_id = v_batch'
     or v_src !~ 'delete from public\.statement_bank_balances where import_batch_id = v_batch' then
    raise exception 'public.delete_statement_cascade lost a step or a gate of 20261125090000 / 20261130150000 -- rolling back';
  end if;
  -- The movements go after the soft delete (the transactions they join to are
  -- still there, soft-deleted) and before the invoices are restated.
  if strpos(v_src, 'delete from public.credit_movements') < strpos(v_src, 'update public.transactions')
     or strpos(v_src, 'delete from public.credit_movements') > strpos(v_src, 'update public.invoices i') then
    raise exception 'public.delete_statement_cascade deletes movements outside steps 1..4 -- rolling back';
  end if;

  select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'delete_transaction_cascade';
  if strpos(v_src, 'if not public.soft_delete_row(''transactions'', p_transaction_id, auth.uid()) then') = 0
     or strpos(v_src, 'if not public.soft_delete_row(''transactions''') > strpos(v_src, 'delete from public.credit_movements') then
    raise exception 'public.delete_transaction_cascade does not start with soft_delete_row as the caller, the one step that checks who may delete -- rolling back';
  end if;

  foreach v_fn in array array['public.delete_transaction_cascade(uuid, uuid)', 'public.delete_statement_cascade(text, uuid)'] loop
    if not has_function_privilege('authenticated', v_fn, 'execute')
       or has_function_privilege('anon', v_fn, 'execute')
       or exists (select 1 from pg_proc p,
                         aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   where p.oid = v_fn::regprocedure
                     and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception '%: authenticated must call it, anon and PUBLIC must not -- rolling back', v_fn;
    end if;
  end loop;

  raise notice 'both deletes now take the credit movements their bank lines recorded, and reopen only an annuity credit';
end $$;

commit;
