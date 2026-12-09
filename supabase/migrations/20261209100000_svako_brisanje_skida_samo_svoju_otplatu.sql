-- ============================================================================
-- Every delete takes off only its own payment
-- (svako brisanje skida samo svoju otplatu)
--
-- WHAT THIS FILE CHANGES. Two new internal functions, and three existing
-- functions re-created with the same signatures, return types and grants. No
-- table, no column, no view, no policy, no trigger.
--
--   `public.credit_payment_of(uuid)`                          -- new, internal
--   `public.credit_payment_instalment_unknown(uuid, uuid[])`  -- new, internal
--   `public.remove_credit_payment(uuid, boolean, text, uuid)` -- last 20261209090000
--   `public.delete_transaction_cascade(uuid, uuid)`           -- last 20261204100000
--   `public.delete_statement_cascade(text, uuid)`             -- last 20261204100000
--
-- FlowBase's port of Mintflow's 20270122100000 (delivery 2, migration B).
-- 20261209090000 linked a credit payment's rows to it and to the instalments
-- they paid, and made `remove_credit_payment`. This file makes the two delete
-- cascades use the same links. Both cascades are re-created from FlowBase's
-- OWN latest bodies (20261204100000), every step in its order, every key they
-- returned, every gate and Serbian sentence they had -- the statement lines
-- and the bank cover of 20261130150000, the movement step and the annuity
-- rule of 20261204100000 -- and gain what Mintflow's gained.
--
-- ── WHY ──────────────────────────────────────────────────────────────────
--
-- Both cascades put back an instalment by its last-payer stamp: paid 0,
-- outstanding, no payer. An instalment paid by two payments went wholly
-- unpaid when the stamped one was deleted, and kept the other's money when
-- the other one was. And deleting one principal or interest row from Glavna
-- knjiga left the rest of its payment standing.
--
-- ── A ROW OF A LINKED PAYMENT, DELETED ALONE ─────────────────────────────
--
-- `delete_transaction_cascade` called on any row of a linked payment (its
-- bank line or one of its legs) removes the WHOLE payment, the way
-- `remove_credit_payment` does: the payment is found once
-- (`credit_payment_of`), its live rows are locked once (the query of
-- 20261209090000's header), `credit_payment_unsettle` takes THAT payment's
-- own amount off each instalment it paid, then every row is soft-deleted
-- (`deleted_by` the caller, fingerprint kept, as for one row) and their
-- invoice allocations go. It keeps its four keys and adds `reprice`,
-- `payment_id`, `removed_ids`, `instalments` and `restamped`. A row of no
-- linked payment is deleted exactly as before -- `soft_delete_row`, then the
-- reset by stamp -- and now also says which revolving line to reprice when it
-- recorded a movement.
--
-- WHO MAY, IN FLOWBASE. Until now the single delete's only check was its
-- first step, `soft_delete_row` (administrator or owner, the row's company).
-- A linked payment is removed WITHOUT that function (it deletes one row; a
-- payment is several, and they must be taken off their instalments while
-- still live), so the bar is asked at the top, before any row is read, for
-- every call: administrator or owner and a member (`is_member()`, the bar of
-- `delete_statement_cascade`, 20261125090000), then company access of the
-- row asked for. In Serbian: "Samo administrator ili vlasnik može da obriše
-- transakciju." and "Nemate pristup toj firmi.". On the unlinked path
-- `soft_delete_row` still runs first among the writes and still asks its own
-- questions; its "No transaction with id ..." for a row already deleted is
-- kept as it was.
--
-- ── A STATEMENT ──────────────────────────────────────────────────────────
--
-- `delete_statement_cascade` finds every linked payment with a live row in
-- the batch and locks its rows. Each one in turn is taken off its
-- instalments (`credit_payment_unsettle`) while its rows are live, and then
-- ALL its rows go at once -- a leg linked to it that carries no batch (an
-- older leg linked later) too, with its fingerprint kept as a single delete
-- keeps it. At once, because a payment taken off later must not find an
-- earlier one's leg still live and name it the payer that remains on an
-- instalment both paid. The closed-month check before any write, the company
-- check, and the invoices restated cover those rows as well. Instalments
-- stamped by the batch's OTHER rows keep today's reset by stamp. Statement
-- lines and the bank cover are handled exactly as 20261130150000 handles
-- them: a linked row of this payment outside the batch is not a "live
-- booking of another statement" once it is deleted, and a line of another
-- batch that such a row used is not touched. The result keeps every key and
-- adds `reprice:[{credit_id, from_month}]` -- every revolving line whose
-- movements went, linked or not, from the month of its earliest -- and
-- `payments_removed`. The return type was jsonb already, so the function is
-- replaced, not dropped.
--
-- The instalments of the linked payments are locked once, in id order,
-- before the first take-back: each take-back locks only its own payment's,
-- and two deletes sharing two instalments must not take them in opposite
-- orders.
--
-- ── WHAT IS COUNTED (RULING T2e) ─────────────────────────────────────────
--
-- `installments_reopened` (statement) and `installments_unlinked` (one row)
-- count, once each, the instalments this call took from `paid` to
-- `outstanding` -- on every path, linked or not. One left paid by what
-- remains, one only restamped, and one that was outstanding already are not
-- counted.
--
-- ── A DELETED ROW LETS GO OF ITS INSTALMENT ──────────────────────────────
--
-- Every soft delete of a transactions row here -- and in
-- `remove_credit_payment` -- sets `credit_installment_id` to null in the
-- same write. The one exception is the unlinked path of the single delete,
-- whose soft delete is `soft_delete_row` (a shared function for three tables
-- that knows no credit column): there the link is cleared in the very next
-- statement, on the row just deleted, in the same database transaction; only
-- a linked row of a payment treated as unlinked (ruling C3) carries one.
-- Nothing reads the link on a deleted row, and nothing in the app brings a
-- deleted row back. Kept, the link would be written again by `on delete set
-- null` when its instalment is deleted (a revolving schedule rewritten, a
-- credit deleted), and the period lock refuses that write in a month closed
-- since. `credit_payment_id` stays: it names a row of the same table, not a
-- schedule row.
--
-- ── RULING C3: A PAYMENT WITH AN INSTALMENT ROW NOT LINKED ───────────────
--
-- `remove_credit_payment` refuses a payment one of whose rows names an
-- instalment `#n` but carries no instalment link (ruling P2): taking it off
-- its instalments would skip one. Both cascades treat such a payment as
-- UNLINKED instead -- today's delete, by stamp, of the rows asked for (the
-- row, or the batch's rows), never a partial take-back. The test is ONE
-- function, `credit_payment_instalment_unknown`, moved out of
-- `remove_credit_payment` unchanged (FlowBase's note shape, 20261209090000's
-- header), so all three read "instalment row" the same way.
-- `remove_credit_payment` is re-created to call it, and to find its payment
-- through `credit_payment_of`; nothing else in it changes, and `create or
-- replace` keeps its owner, grants and comment.
--
-- Both helpers are SECURITY DEFINER and executable by nobody but their owner:
-- they ask nobody anything, and are reached only through the definer
-- functions that do.
--
-- ── REPRICING ────────────────────────────────────────────────────────────
--
-- Still application code (`recordCreditMovement` -> `revolvingSchedule` ->
-- `rewriteSchedule`): the cascades return what to reprice and the app does it.
--
-- ── NO PROBE ROWS LEFT ───────────────────────────────────────────────────
--
-- Section F calls the three callable functions as every person in
-- `profiles`, and as nobody, on an id that names no row, and both helpers as
-- `authenticated` and as `service_role`: every call raises and is rolled
-- back; nothing is written.
--
-- Tests: supabase/tests/credit_payment_removal_test.sql (the second half),
-- supabase/tests/credit_payment_removal_cascade_two_sessions.sh, and the
-- unchanged supabase/tests/delete_statement_cascade_test.sql and
-- supabase/tests/revolving_kretanja_test.sql.
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file stands on ────────────────────────────────────────────
do $$
begin
  if to_regprocedure('public.credit_payment_unsettle(uuid, uuid[])') is null
     or to_regprocedure('public.remove_credit_payment(uuid, boolean, text, uuid)') is null then
    raise exception 'credit_payment_unsettle(uuid, uuid[]) or remove_credit_payment(uuid, boolean, text, uuid) is missing; 20261209090000 has not been applied -- rolling back';
  end if;
  if to_regprocedure('public.delete_transaction_cascade(uuid, uuid)') is null
     or to_regprocedure('public.delete_statement_cascade(text, uuid)') is null then
    raise exception 'a delete cascade is missing, so this file would CREATE rather than replace it; 20261204100000 has not been applied -- rolling back';
  end if;
  if (select format_type(p.prorettype, null) from pg_proc p where p.oid = 'public.delete_transaction_cascade(uuid, uuid)'::regprocedure) <> 'jsonb'
     or (select format_type(p.prorettype, null) from pg_proc p where p.oid = 'public.delete_statement_cascade(text, uuid)'::regprocedure) <> 'jsonb' then
    raise exception 'a delete cascade no longer returns jsonb; this file replaces both with `create or replace` and would fail -- READ IT FIRST -- rolling back';
  end if;
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.transactions'::regclass
         and a.attname in ('credit_payment_id', 'credit_installment_id', 'import_batch_id', 'statement_line_id') and not a.attisdropped) <> 4 then
    raise exception 'transactions.credit_payment_id, credit_installment_id, import_batch_id or statement_line_id is missing -- rolling back';
  end if;
  if to_regclass('public.statement_lines') is null or to_regclass('public.statement_bank_balances') is null
     or to_regclass('public.credit_movements') is null then
    raise exception 'statement_lines, statement_bank_balances or credit_movements is missing; the statement delete below is 20261204100000''s body and needs all three -- rolling back';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname in ('credit_payment_of', 'credit_payment_instalment_unknown')) then
    raise exception 'credit_payment_of or credit_payment_instalment_unknown already exists; this file makes them -- rolling back';
  end if;
  if to_regprocedure('public.get_my_role()') is null
     or to_regprocedure('public.is_member()') is null
     or to_regprocedure('public.has_company_access(uuid)') is null
     or to_regprocedure('public.soft_delete_row(text, uuid, uuid)') is null then
    raise exception 'get_my_role(), is_member(), has_company_access(uuid) or soft_delete_row(text, uuid, uuid) is missing, so a check below would not run -- rolling back';
  end if;
end $$;

-- ── A. Two internal helpers ────────────────────────────────────────────────

-- The payment a row belongs to: a leg names it; a bank line, or a dialog
-- payment's first leg, is named by a live leg. Null for a row of no linked
-- payment, and for a row that is not there or deleted.
create function public.credit_payment_of(p_row uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(t.credit_payment_id,
                  case when exists (select 1 from public.transactions l
                                     where l.credit_payment_id = t.id and l.deleted_at is null)
                       then t.id end)
    from public.transactions t
   where t.id = p_row
     and t.deleted_at is null
$$;

revoke all on function public.credit_payment_of(uuid) from public;
revoke all on function public.credit_payment_of(uuid) from anon;
revoke all on function public.credit_payment_of(uuid) from authenticated;
revoke all on function public.credit_payment_of(uuid) from service_role;

comment on function public.credit_payment_of(uuid) is
  'The credit payment a live transactions row belongs to: its credit_payment_id, '
  'or its own id when a live row points at it (a bank line, or the first leg of '
  'a payment typed without one); null otherwise. Shared by remove_credit_payment '
  'and both delete cascades. Internal: SECURITY DEFINER, executable by no API '
  'role. 20261209100000.';

-- Ruling P2, moved out of remove_credit_payment (20261209090000) unchanged: a
-- row of the payment, other than its bank line, whose note reads as an
-- instalment row and that carries no instalment link. The note is cut at the
-- first ` | stavka izvoda: ` and then at the first ` | bank line: ` (the
-- bank's own wording, typed after the creditNote part; ` | bank line: ` and
-- the labels Principal/Interest were written before b1401cb, 2026-10-08),
-- and what is left reads `{Glavnica|Kamata|Principal|Interest} — ... #n`,
-- `#n` followed by a space, a bar or the end. A revolving line's principal
-- row prints no `#n` (since 7f2df80); when the line's own name holds one
-- (`Glavnica — Linija #3 (…)`) it is recognised by the name of a revolving
-- line of the company and is not read as an instalment row.
create function public.credit_payment_instalment_unknown(p_payment uuid, p_rows uuid[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.transactions l
     where l.id = any (p_rows)
       and not (l.id = p_payment and l.pl_impact is not true)
       and l.credit_installment_id is null
       and split_part(split_part(coalesce(l.note, ''), ' | stavka izvoda: ', 1), ' | bank line: ', 1)
           ~ '^(Glavnica|Kamata|Principal|Interest) — .*#[0-9]+(\s|\||$)'
       and not exists (select 1 from public.credits c
                        where c.company_id = l.company_id
                          and c.kind = 'revolving'
                          and starts_with(split_part(split_part(coalesce(l.note, ''), ' | stavka izvoda: ', 1), ' | bank line: ', 1),
                                          'Glavnica — ' || c.name || ' ('))
  )
$$;

revoke all on function public.credit_payment_instalment_unknown(uuid, uuid[]) from public;
revoke all on function public.credit_payment_instalment_unknown(uuid, uuid[]) from anon;
revoke all on function public.credit_payment_instalment_unknown(uuid, uuid[]) from authenticated;
revoke all on function public.credit_payment_instalment_unknown(uuid, uuid[]) from service_role;

comment on function public.credit_payment_instalment_unknown(uuid, uuid[]) is
  'Ruling P2: true when a row in p_rows other than payment p_payment''s bank line '
  'reads as a principal or interest row of an instalment (#n in the creditNote '
  'shape -- Glavnica/Kamata, or Principal/Interest before 2026-10-08 -- cut at '
  '" | stavka izvoda: " and " | bank line: ", a revolving line''s own name '
  'excepted) but has no credit_installment_id. remove_credit_payment refuses such '
  'a payment; both delete cascades treat it as unlinked (ruling C3). Internal: '
  'SECURITY DEFINER, executable by no API role. 20261209100000.';

-- ── B. remove_credit_payment, on the shared helpers ────────────────────────
--
-- 20261209090000's body with two changes: the payment is found by
-- `credit_payment_of`, and ruling P2 is asked of
-- `credit_payment_instalment_unknown`. Same text otherwise, same refusals,
-- same result; `create or replace` keeps its owner, grants and comment.
create or replace function public.remove_credit_payment(
  p_row            uuid,
  p_keep_bank_line boolean default false,
  p_hash_to_table  text    default null,
  p_hash_to_id     uuid    default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role     text;
  v_tx       record;
  v_payment  uuid;
  v_company  uuid;
  v_bank     uuid;
  v_hash     text;
  v_keep     boolean := coalesce(p_keep_bank_line, false);
  v_hand     boolean := p_hash_to_table is not null or p_hash_to_id is not null;
  v_rows     uuid[];
  v_removed  uuid[];
  v_un       jsonb;
  n_links    int;
  n_target   int;
begin
  -- 0. Who may: administrator or owner, and a member -- the bar of
  --    `delete_statement_cascade` (20261125090000), because removing a
  --    payment IS a delete. `security definer` has thrown the policies away,
  --    so what they decided is decided here, before any read of a row.
  v_role := public.get_my_role();
  if v_role is null or v_role not in ('administrator', 'owner') or not public.is_member() then
    raise exception 'Samo administrator ili vlasnik može da obriše transakciju.'
      using errcode = 'insufficient_privilege';
  end if;

  --    A row outside the caller's companies is a row that is not there.
  select t.id, t.company_id, t.credit_payment_id into v_tx
    from public.transactions t
   where t.id = p_row
     and t.deleted_at is null;
  if not found or not public.has_company_access(v_tx.company_id) then
    raise exception 'Taj red ne postoji, već je obrisan ili vam nije vidljiv. Ništa nije uklonjeno.'
      using errcode = 'no_data_found';
  end if;

  -- 1. The payment. A leg names it; a bank line is named by its legs
  --    (credit_payment_of, which both delete cascades ask too, 20261209100000).
  v_payment := public.credit_payment_of(v_tx.id);
  if v_payment is null then
    raise exception 'CREDIT_PAYMENT_NOT_LINKED: Ovaj red ne pripada nijednoj otplati kredita čiji su redovi glavnice i kamate povezani sa njom, pa ne može da se ukloni kao jedna otplata. Ništa nije uklonjeno.'
      using errcode = 'invalid_parameter_value';
  end if;

  --    Its live rows, locked, all in the caller's companies. Everything below
  --    works on exactly this set. Another session may have deleted or moved
  --    the row while this one waited for the lock; then it is not there.
  select array_agg(t.id order by t.id) into v_rows
    from (select t.id from public.transactions t
           where (t.id = v_payment or t.credit_payment_id = v_payment)
             and t.deleted_at is null
           order by t.id
             for update) t;
  if v_rows is null or not (p_row = any (v_rows)) then
    raise exception 'Taj red ne postoji, već je obrisan ili vam nije vidljiv. Ništa nije uklonjeno.'
      using errcode = 'no_data_found';
  end if;
  if exists (select 1 from public.transactions t
              where t.id = any (v_rows) and not public.has_company_access(t.company_id)) then
    raise exception 'Taj red ne postoji, već je obrisan ili vam nije vidljiv. Ništa nije uklonjeno.'
      using errcode = 'no_data_found';
  end if;
  v_company := v_tx.company_id;

  --    Its bank line, when it has one.
  select t.id, t.import_hash into v_bank, v_hash
    from public.transactions t
   where t.id = v_payment
     and t.id = any (v_rows)
     and t.pl_impact is not true;

  if v_keep and v_bank is null then
    raise exception 'CREDIT_PAYMENT_HAS_NO_BANK_LINE: Ova otplata kredita je uneta bez stavke izvoda, pa nema stavke izvoda koja bi ostala. Ništa nije uklonjeno.'
      using errcode = 'invalid_parameter_value';
  end if;

  -- 2. The fingerprint's new home, asked before any write.
  if v_hand then
    if v_keep then
      raise exception 'CREDIT_PAYMENT_HASH_TARGET: Stavka izvoda ne može i da ostane i da preda svoj otisak uvoza drugom redu. Ništa nije uklonjeno.'
        using errcode = 'invalid_parameter_value';
    end if;
    if p_hash_to_table is null or p_hash_to_id is null
       or p_hash_to_table not in ('transactions', 'passthrough') then
      raise exception 'CREDIT_PAYMENT_HASH_TARGET: Red koji preuzima otisak uvoza mora da bude transakcija ili prolazna stavka. Ništa nije uklonjeno.'
        using errcode = 'invalid_parameter_value';
    end if;
    if p_hash_to_table = 'transactions' and p_hash_to_id = any (v_rows) then
      raise exception 'CREDIT_PAYMENT_HASH_TARGET: Red koji preuzima otisak uvoza je red otplate koja se uklanja. Ništa nije uklonjeno.'
        using errcode = 'invalid_parameter_value';
    end if;
    if p_hash_to_table = 'transactions' then
      select t.company_id, t.deleted_at, t.import_hash into v_tx
        from public.transactions t where t.id = p_hash_to_id for update;
    else
      select p.company_id, p.deleted_at, p.import_hash into v_tx
        from public.passthrough p where p.id = p_hash_to_id for update;
    end if;
    if not found then
      raise exception 'CREDIT_PAYMENT_HASH_TARGET: Red koji preuzima otisak uvoza ne postoji. Ništa nije uklonjeno.'
        using errcode = 'invalid_parameter_value';
    end if;
    if v_tx.deleted_at is not null then
      raise exception 'CREDIT_PAYMENT_HASH_TARGET: Red koji preuzima otisak uvoza je obrisan. Ništa nije uklonjeno.'
        using errcode = 'invalid_parameter_value';
    end if;
    if v_tx.company_id is distinct from v_company then
      raise exception 'CREDIT_PAYMENT_HASH_TARGET: Red koji preuzima otisak uvoza pripada drugoj firmi. Ništa nije uklonjeno.'
        using errcode = 'invalid_parameter_value';
    end if;
    if v_tx.import_hash is not null then
      raise exception 'CREDIT_PAYMENT_HASH_TARGET: Red koji preuzima otisak uvoza već ima svoj otisak. Ništa nije uklonjeno.'
        using errcode = 'invalid_parameter_value';
    end if;
  end if;

  -- 3. Ruling P2: an instalment leg with no instalment link would be skipped
  --    by the take-back below, leaving its instalment paid by a deleted row.
  --    What reads as an instalment row is decided by one function,
  --    credit_payment_instalment_unknown (20261209100000), which the delete
  --    cascades ask too; its comment holds the note shape it reads.
  if public.credit_payment_instalment_unknown(v_payment, v_rows) then
    raise exception 'CREDIT_PAYMENT_INSTALMENT_UNKNOWN: Red glavnice ili kamate ove otplate navodi ratu sa kojom nije povezan, pa bi njeno uklanjanje moglo da ostavi tu ratu plaćenom. Ništa nije uklonjeno.'
      using errcode = 'invalid_parameter_value';
  end if;

  -- 4. Off its instalments, and its movements gone.
  v_un := public.credit_payment_unsettle(v_payment, v_rows);

  -- 5. Soft delete: every row, or every row but the kept bank line. A row in
  --    a closed month is refused here by the period-lock trigger, in its own
  --    sentence, and the whole call is undone. A deleted row lets go of its
  --    instalment in the same write (credit_installment_id null), so deleting
  --    that instalment later never writes it again; credit_payment_id stays.
  with gone as (
    update public.transactions t
       set deleted_at = now(),
           deleted_by = auth.uid(),
           credit_installment_id = null
     where t.id = any (v_rows)
       and t.deleted_at is null
       and (not v_keep or t.id is distinct from v_bank)
    returning t.id
  )
  select coalesce(array_agg(id order by id), '{}') into v_removed from gone;

  delete from public.invoice_transaction_links
   where transaction_id = any (v_removed);
  get diagnostics n_links = row_count;

  -- 6. The fingerprint handed over: cleared on the bank line first, so the
  --    unique index never holds it twice, then set on the replacement.
  if v_hand and v_hash is not null then
    update public.transactions set import_hash = null where id = v_bank;
    if p_hash_to_table = 'transactions' then
      update public.transactions set import_hash = v_hash
       where id = p_hash_to_id and deleted_at is null and import_hash is null;
    else
      update public.passthrough set import_hash = v_hash
       where id = p_hash_to_id and deleted_at is null and import_hash is null;
    end if;
    get diagnostics n_target = row_count;
    if n_target <> 1 then
      raise exception 'CREDIT_PAYMENT_HASH_TARGET: Otisak uvoza nije mogao da se preda redu koji zamenjuje stavku izvoda. Ništa nije uklonjeno.'
        using errcode = 'invalid_parameter_value';
    end if;
  end if;

  return jsonb_build_object(
    'payment_id',            v_payment,
    'removed_ids',           to_jsonb(v_removed),
    'kept_bank_line',        case when v_keep then v_bank end,
    'instalments',           v_un -> 'instalments',
    'restamped',             v_un -> 'restamped',
    'reprice',               v_un -> 'reprice',
    'credits_reopened',      v_un -> 'credits_reopened',
    'movements_deleted',     v_un -> 'movements_deleted',
    'invoice_links_removed', n_links
  );
end;
$$;

-- ── C. One transaction ─────────────────────────────────────────────────────
--
-- 20261204100000's body, every step in its order with its messages and
-- errcodes. New: step 0 asks who may before any row is read, step 0b takes a
-- row of a linked payment with its whole payment, the reset by stamp counts
-- only what it reopened (ruling T2e), and the movement step says which
-- revolving line to reprice.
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
  v_reprice jsonb;
  v_role    text;
  v_payment uuid;
  v_rows    uuid[];
  v_removed uuid[];
  v_un      jsonb;
  v_paid_before uuid[];
begin
  -- 0. Who may, before any row is read (20261209100000). Until now
  --    soft_delete_row asked this as the first write; a linked payment is
  --    removed without it, so it is asked here for every call: administrator
  --    or owner and a member (the bar of delete_statement_cascade), then the
  --    company of the row asked for.
  v_role := public.get_my_role();
  if v_role is null or v_role not in ('administrator', 'owner') or not public.is_member() then
    raise exception 'Samo administrator ili vlasnik može da obriše transakciju.'
      using errcode = 'insufficient_privilege';
  end if;

  if exists (select 1 from public.transactions t
              where t.id = p_transaction_id
                and t.deleted_at is null
                and not public.has_company_access(t.company_id)) then
    raise exception 'Nemate pristup toj firmi.'
      using errcode = 'insufficient_privilege';
  end if;

  -- 0b. A row of a linked credit payment takes its whole payment with it
  --    (20261209100000): found once, its live rows locked once, each of them
  --    in the caller's companies. Another session may have deleted or moved
  --    the row while this one waited for the lock; then it is not there.
  v_payment := public.credit_payment_of(p_transaction_id);
  if v_payment is not null then
    select array_agg(t.id order by t.id) into v_rows
      from (select t.id from public.transactions t
             where (t.id = v_payment or t.credit_payment_id = v_payment)
               and t.deleted_at is null
             order by t.id
               for update) t;
    if v_rows is null or not (p_transaction_id = any (v_rows)) then
      raise exception
        'Nijedna transakcija sa id % nije obrisana — ne postoji, već je obrisana ili nije vidljiva ovom korisniku.',
        p_transaction_id
        using errcode = 'no_data_found';
    end if;
    if exists (select 1 from public.transactions t
                where t.id = any (v_rows) and not public.has_company_access(t.company_id)) then
      raise exception 'Nemate pristup toj firmi.'
        using errcode = 'insufficient_privilege';
    end if;
    --  Ruling C3: a payment with an instalment row that is not linked is
    --  deleted as an unlinked one, by steps 1-4 below; never taken off its
    --  instalments in part.
    if public.credit_payment_instalment_unknown(v_payment, v_rows) then
      v_payment := null;
    else
      --  The instalments its legs paid or its rows are the stamp of, locked
      --  in id order before any write, and which of them read paid: only
      --  those that go from paid to outstanding are counted (ruling T2e).
      select coalesce(array_agg(i.id order by i.id) filter (where i.status = 'paid'), '{}')
        into v_paid_before
        from (select i.id, i.status from public.credit_installments i
               where i.id in (select l.credit_installment_id from public.transactions l
                               where l.id = any (v_rows))
                  or i.transaction_id = any (v_rows)
               order by i.id
                 for update) i;
    end if;
  end if;

  if v_payment is not null then
    --  Off its instalments and its movements gone, while its rows are live
    --  (credit_payment_unsettle reads their legs); then every row, soft, by
    --  the caller, the fingerprint kept as for one row, its instalment link
    --  let go (credit_payment_id stays). A closed month is refused here by
    --  the period-lock trigger and the whole call is undone.
    v_un := public.credit_payment_unsettle(v_payment, v_rows);

    with gone as (
      update public.transactions t
         set deleted_at = now(),
             deleted_by = auth.uid(),
             credit_installment_id = null
       where t.id = any (v_rows)
         and t.deleted_at is null
      returning t.id
    )
    select coalesce(array_agg(id order by id), '{}') into v_removed from gone;

    delete from public.invoice_transaction_links
     where transaction_id = any (v_removed);
    get diagnostics v_links = row_count;

    return jsonb_build_object(
      'invoice_links_removed', v_links,
      'installments_unlinked', (select count(*)
                                  from public.credit_installments i
                                 where i.id = any (v_paid_before)
                                   and i.status = 'outstanding'),
      'credits_reopened',      (v_un ->> 'credits_reopened')::int,
      'movements_deleted',     (v_un ->> 'movements_deleted')::int,
      'reprice',               v_un -> 'reprice',
      'payment_id',            v_payment,
      'removed_ids',           to_jsonb(v_removed),
      'instalments',           v_un -> 'instalments',
      'restamped',             v_un -> 'restamped'
    );
  end if;

  -- 1. The first write, as before: soft_delete_row refuses anybody but an
  --    administrator or an owner with access to the row's company.
  if not public.soft_delete_row('transactions', p_transaction_id, auth.uid()) then
    raise exception 'No transaction with id % — nothing was deleted.', p_transaction_id
      using errcode = 'no_data_found';
  end if;

  --    A linked row of a payment treated as unlinked (ruling C3) lets go of
  --    its instalment (20261209100000). soft_delete_row writes only
  --    deleted_at and deleted_by, so the link is cleared in the next
  --    statement, on the row it has just deleted.
  update public.transactions
     set credit_installment_id = null
   where id = p_transaction_id
     and deleted_at is not null
     and credit_installment_id is not null;

  delete from public.invoice_transaction_links where transaction_id = p_transaction_id;
  get diagnostics v_links = row_count;

  --    Counted are those that read paid before (ruling T2e, 20261209100000):
  --    `was` is the row as this statement found it.
  with reopened as (
    update public.credit_installments ci
       set transaction_id = null, status = 'outstanding', paid_date = null, paid_amount = 0
      from public.credit_installments was
     where ci.transaction_id = p_transaction_id
       and was.id = ci.id
    returning ci.credit_id, was.status as was_status
  )
  select count(*) filter (where was_status = 'paid'), array_agg(distinct credit_id)
    into v_insts, v_credits from reopened;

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
  -- re-derives the column by itself; nothing here writes it. The line is
  -- returned with the month to reprice from (20261209100000).
  with gone as (
    delete from public.credit_movements
     where transaction_id = p_transaction_id
    returning credit_id, moved_on
  ), per_line as (
    select credit_id, min(moved_on) as from_day from gone group by credit_id
  )
  select (select count(*) from gone),
         coalesce((select jsonb_agg(jsonb_build_object('credit_id', credit_id,
                                                       'from_month', to_char(from_day, 'YYYY-MM'))
                                    order by credit_id)
                     from per_line), '[]'::jsonb)
    into v_moves, v_reprice;

  return jsonb_build_object('invoice_links_removed', v_links,
                           'installments_unlinked', v_insts,
                           'credits_reopened', v_reopen,
                           'movements_deleted', v_moves,
                           'reprice', v_reprice);
end $$;

revoke all on function public.delete_transaction_cascade(uuid, uuid) from public;
revoke all on function public.delete_transaction_cascade(uuid, uuid) from anon;
grant execute on function public.delete_transaction_cascade(uuid, uuid) to authenticated, service_role;

comment on function public.delete_transaction_cascade(uuid, uuid) is
  'Soft-deletes one transaction (through soft_delete_row) and what references '
  'it: its invoice allocations and the credit instalments it closed, reopens an '
  'annuity credit those instalments had closed (a revolving line stays as its '
  'owner left it), and deletes the credit movement it recorded on a revolving '
  'line, whose mirror puts the line''s principal back. A row of a linked credit '
  'payment removes the whole payment instead, taking only that payment''s own '
  'amount off each instalment (credit_payment_unsettle); a payment with an '
  'instalment row that is not linked is deleted as an unlinked one (ruling C3). '
  'Asks administrator or owner, is_member() and has_company_access first. '
  'deleted_by is the caller. The transaction keeps its import_hash. Returns '
  '{invoice_links_removed, installments_unlinked, credits_reopened, '
  'movements_deleted, reprice:[{credit_id, from_month}], ...}; the application '
  'reprices each revolving line in reprice. SECURITY DEFINER. 20261125090000, '
  '20261204100000, 20261209100000.';

-- ── D. A whole statement ───────────────────────────────────────────────────
--
-- 20261204100000's body, every step in its order with its messages and
-- errcodes. New: step 0a finds and locks the linked payments with a row in
-- the batch, every check before the first write covers their rows too, step
-- 0d takes each off its instalments and deletes all its rows, step 1 deletes
-- the batch's other rows, step 3 resets only the stamps of those, and the
-- result says which revolving lines to reprice.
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
  n_more     int;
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
  v_pid      uuid;
  v_rows     uuid[];
  v_pays     uuid[] := '{}';
  v_linked   uuid[] := '{}';
  v_un       jsonb;
  v_taken    uuid[] := '{}';
  v_reset    uuid[];
  v_reprice  jsonb := '[]'::jsonb;
  v_more     jsonb;
  n_lmoves   int := 0;
  n_lcredits int := 0;
  v_named       uuid[];
  v_paid_before uuid[];
  v_reset_paid  uuid[];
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

  -- 0a. The linked credit payments with a live row in the batch
  --    (20261209100000), each found once and its live rows locked once --
  --    the query of 20261209090000's header. A payment with an instalment row
  --    that is not linked stays out (ruling C3): its rows in the batch are
  --    deleted as unlinked ones, by stamp, as before.
  for v_pid in
    select distinct public.credit_payment_of(t.id)
      from public.transactions t
     where t.import_batch_id = v_batch
       and t.deleted_at is null
     order by 1
  loop
    continue when v_pid is null;
    select array_agg(t.id order by t.id) into v_rows
      from (select t.id from public.transactions t
             where (t.id = v_pid or t.credit_payment_id = v_pid)
               and t.deleted_at is null
             order by t.id
               for update) t;
    continue when v_rows is null;
    if public.credit_payment_instalment_unknown(v_pid, v_rows) then
      continue;
    end if;
    v_pays   := v_pays || v_pid;
    v_linked := v_linked || v_rows;
  end loop;

  --    Every instalment their legs paid or their rows are the stamp of,
  --    locked once, in id order, before any take-back: each take-back locks
  --    only its own payment's, so without this two deletes sharing two
  --    instalments could take them in opposite orders. Which of them read
  --    paid is kept for the count (ruling T2e).
  select coalesce(array_agg(i.id order by i.id), '{}'),
         coalesce(array_agg(i.id order by i.id) filter (where i.status = 'paid'), '{}')
    into v_named, v_paid_before
    from (select i.id, i.status from public.credit_installments i
           where i.id in (select l.credit_installment_id from public.transactions l
                           where l.id = any (v_linked))
              or i.transaction_id = any (v_linked)
           order by i.id
             for update) i;

  --    Their rows outside the batch, in the caller's companies too.
  if exists (select 1 from public.transactions t
              where t.id = any (v_linked)
                and not public.has_company_access(t.company_id)) then
    raise exception 'Nemate pristup toj firmi.'
      using errcode = 'insufficient_privilege';
  end if;

  -- Which invoices this batch was paying, captured BEFORE the allocations go,
  -- because afterwards there is nothing left to say so. Its linked payments'
  -- rows outside the batch too (20261209100000).
  drop table if exists pg_temp._touched_invoices;
  create temporary table _touched_invoices on commit drop as
  select distinct l.invoice_id
    from public.invoice_transaction_links l
    join public.transactions t on t.id = l.transaction_id
   where t.import_batch_id = v_batch
      or t.id = any (v_linked);

  -- 0b. The statement's own rows in a locked month (20261125090000). The
  --    period-lock trigger would refuse step 1 in English; the same test is
  --    asked here, before any write, of every live row of the batch -- and of
  --    its lines and covers (20261130150000), which step 1b deletes, and of
  --    the rows of its linked payments (20261209100000), which step 0d
  --    deletes.
  select string_agg(distinct to_char(d.dt, 'YYYY-MM'), ', ' order by to_char(d.dt, 'YYYY-MM'))
    into v_months
    from (select t.company_id, t.transaction_date as dt from public.transactions t
           where (t.import_batch_id = v_batch or t.id = any (v_linked)) and t.deleted_at is null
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

  -- 0d. Each linked payment off its instalments, its movements gone
  --    (credit_payment_unsettle, 20261209090000), while its rows are still
  --    live: the take-back reads their legs. Exactly the rows locked above.
  --    Then its rows go at once, by the caller -- the fingerprint cleared on
  --    a row of this statement, kept on one outside it, as a single delete
  --    keeps it -- so that the next payment's take-back cannot name one of
  --    them as the payer that remains on an instalment both paid. Each row
  --    lets go of its instalment in the same write. The closed-period trigger
  --    would refuse any of this; it was asked above, and if it refuses all
  --    the same the whole call is undone.
  n_tx := 0;
  foreach v_pid in array v_pays loop
    v_rows := array(select t.id from public.transactions t
                     where t.id = any (v_linked)
                       and (t.id = v_pid or t.credit_payment_id = v_pid)
                     order by t.id);
    v_un := public.credit_payment_unsettle(v_pid, v_rows);
    v_taken    := v_taken || array(select (x ->> 'id')::uuid from jsonb_array_elements(v_un -> 'instalments') x);
    v_reprice  := v_reprice || (v_un -> 'reprice');
    n_lcredits := n_lcredits + (v_un ->> 'credits_reopened')::int;
    n_lmoves   := n_lmoves + (v_un ->> 'movements_deleted')::int;

    update public.transactions
       set deleted_at = now(), deleted_by = auth.uid(),
           import_hash = case when import_batch_id = v_batch then null else import_hash end,
           credit_installment_id = null
     where id = any (v_rows)
       and deleted_at is null;
    get diagnostics n_more = row_count;
    n_tx := n_tx + n_more;
  end loop;

  -- 1. Soft delete the batch's other transactions. First among the
  --    statement's own writes, because the closed-period trigger is the only
  --    thing that refuses any of this, and it must refuse before an
  --    allocation has been removed.
  --
  --    `import_hash` is cleared in the same write (20261125090000): the
  --    unique indexes on it count soft-deleted rows, and a statement that was
  --    deleted must import again rather than read as "already imported". A
  --    linked row of a payment treated as unlinked (ruling C3) lets go of its
  --    instalment in the same write (20261209100000).
  update public.transactions
     set deleted_at = now(), deleted_by = auth.uid(), import_hash = null,
         credit_installment_id = null
   where import_batch_id = v_batch
     and deleted_at is null;
  get diagnostics n_more = row_count;
  n_tx := n_tx + n_more;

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
  --    invoice -- the linked payments' rows outside the batch included.
  delete from public.invoice_transaction_links l
   using public.transactions t
   where l.transaction_id = t.id
     and (t.import_batch_id = v_batch or t.id = any (v_linked));
  get diagnostics n_links = row_count;

  -- 3. Credit instalments the OTHER rows were paying, back to outstanding by
  --    their stamp, as before. A linked payment's stamps were moved in 0d.
  --    `was` is the row as this statement found it.
  with reopened as (
    update public.credit_installments ci
       set transaction_id = null, paid_amount = 0, status = 'outstanding',
           paid_date = null, updated_at = now()
      from public.transactions t, public.credit_installments was
     where ci.transaction_id = t.id
       and t.import_batch_id = v_batch
       and not (t.id = any (v_linked))
       and was.id = ci.id
    returning ci.id, ci.credit_id, was.status as was_status
  )
  select count(*), array_agg(distinct credit_id), array_agg(id), array_agg(id) filter (where was_status = 'paid')
    into n_inst, v_credits, v_reset, v_reset_paid from reopened;

  --    Counted once each: the instalments this call took from paid to
  --    outstanding (ruling T2e). One a linked payment touched is judged by
  --    how it read before any take-back; one only the reset touched, by how
  --    the reset found it. Still paid, or only restamped, is not counted.
  select count(distinct x) into n_inst
    from unnest(v_taken || coalesce(v_reset, '{}')) x
    join public.credit_installments i on i.id = x
   where i.status = 'outstanding'
     and case when x = any (v_named) then x = any (v_paid_before)
              else x = any (coalesce(v_reset_paid, '{}')) end;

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
  n_credits := n_credits + n_lcredits;

  -- 3c. And the movements the other rows recorded on revolving lines
  --    (20261204100000). Undoing an import withdraws the rows it created; a
  --    movement is one of them. Joined on the transaction, because a
  --    movement carries no batch: its bank line is what says which import it
  --    belongs to. Deleting it fires `credit_movements_mirror`, which
  --    re-derives credits.principal_amount; nothing here writes that column.
  with gone as (
    delete from public.credit_movements m
     using public.transactions t
     where m.transaction_id = t.id
       and t.import_batch_id = v_batch
    returning m.credit_id, m.moved_on
  )
  select count(*),
         coalesce(jsonb_agg(jsonb_build_object('credit_id', credit_id,
                                               'from_month', to_char(moved_on, 'YYYY-MM'))), '[]'::jsonb)
    into n_moves, v_more
    from gone;
  n_moves := n_moves + n_lmoves;

  --    Every revolving line a movement went from, once, from the month of
  --    its earliest: the schedule is priced in the application, which
  --    reprices from there (20261209100000).
  select coalesce(jsonb_agg(jsonb_build_object('credit_id', r.credit_id, 'from_month', r.from_month)
                            order by r.credit_id), '[]'::jsonb)
    into v_reprice
    from (select (x ->> 'credit_id')::uuid as credit_id, min(x ->> 'from_month') as from_month
            from jsonb_array_elements(v_reprice || v_more) x
           group by 1) r;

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
    'bank_balances_removed', n_covers,
    'payments_removed',     cardinality(v_pays),
    'reprice',              v_reprice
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
  'paid (and the annuity credits those had closed), the credit movements they '
  'recorded on revolving lines (the mirror puts each line''s principal back), '
  'its statement lines (a line a live booking of another statement uses passes '
  'to that statement), its bank cover, and the statement record. A linked credit '
  'payment with a row in the statement goes whole -- its rows outside the batch '
  'too -- and takes only its own amount off each instalment '
  '(credit_payment_unsettle); the other rows put back the instalments they are '
  'the stamp of, as before, and so does a payment with an instalment row that '
  'is not linked (ruling C3). Restates every invoice it touched. All or nothing: '
  'a closed month of any row it deletes or of an invoice it paid is refused '
  'before any write. Returns the counts plus payments_removed and '
  'reprice:[{credit_id, from_month}]; the application reprices each revolving '
  'line in reprice. SECURITY DEFINER; re-imposes administrator or owner, '
  'is_member() and has_company_access of every live row and line itself. The '
  'batch is compared as a uuid. 20261125090000, 20261130150000, '
  '20261204100000, 20261209100000.';

-- ── E. The catalogue ───────────────────────────────────────────────────────
--
-- 20261204100000 section C pinned both cascades' bodies by regex, and
-- 20261209090000 section D pinned remove_credit_payment's. Every one of those
-- checks is asked again here of the new bodies: carried word for word where
-- the text it pins is unchanged, and rewritten on purpose where this file
-- changed that text (marked REWRITTEN, with what it pinned before).
do $$
declare
  v_fn  text;
  v_src text;
  v_cfg text[];
  v_def boolean;
  v_ret text;
  r     record;
begin
  -- All six functions: one each, the signature, jsonb or the helper's type,
  -- definer, the path, and who may call them.
  for r in select * from (values
      ('credit_payment_of',                 'public.credit_payment_of(uuid)',                              'uuid',    false),
      ('credit_payment_instalment_unknown', 'public.credit_payment_instalment_unknown(uuid, uuid[])',      'boolean', false),
      ('credit_payment_unsettle',           'public.credit_payment_unsettle(uuid, uuid[])',                'jsonb',   false),
      ('remove_credit_payment',             'public.remove_credit_payment(uuid, boolean, text, uuid)',     'jsonb',   true),
      ('delete_transaction_cascade',        'public.delete_transaction_cascade(uuid, uuid)',               'jsonb',   true),
      ('delete_statement_cascade',          'public.delete_statement_cascade(text, uuid)',                 'jsonb',   true)
    ) v(fn, sig, ret, callable)
  loop
    if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = r.fn) <> 1 then
      raise exception 'public.% is not exactly one function -- an overload beside it would be called by a client that guessed the other signature -- rolling back', r.fn;
    end if;
    if to_regprocedure(r.sig) is null then
      raise exception '% is not there by that signature -- rolling back', r.sig;
    end if;
    select p.prosecdef, p.proconfig, format_type(p.prorettype, null)
      into v_def, v_cfg, v_ret
      from pg_proc p where p.oid = r.sig::regprocedure;
    if v_ret <> r.ret then
      raise exception '% returns %, not % -- rolling back', r.sig, v_ret, r.ret;
    end if;
    if not v_def then
      raise exception '% is not security definer, so its reads and writes meet the restrictive _hide_deleted and members_only policies -- rolling back', r.sig;
    end if;
    if not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'))) then
      raise exception '% has settings %, not search_path=public, pg_temp -- rolling back', r.sig, v_cfg;
    end if;
    if has_function_privilege('anon', r.sig, 'execute') then
      raise exception 'anon can call % -- rolling back', r.sig;
    end if;
    if exists (select 1 from pg_proc p,
                      aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = r.sig::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception 'PUBLIC holds EXECUTE on % -- rolling back', r.sig;
    end if;
    if r.callable then
      if not has_function_privilege('authenticated', r.sig, 'execute') then
        raise exception 'authenticated cannot call % -- the page would fail -- rolling back', r.sig;
      end if;
    elsif has_function_privilege('authenticated', r.sig, 'execute')
       or has_function_privilege('service_role', r.sig, 'execute') then
      raise exception '% is executable by authenticated or service_role; it asks nobody anything and must be reached only through the definer functions that do -- rolling back', r.sig;
    end if;
  end loop;

  if (select pg_get_function_arguments('public.remove_credit_payment(uuid, boolean, text, uuid)'::regprocedure))
     <> 'p_row uuid, p_keep_bank_line boolean DEFAULT false, p_hash_to_table text DEFAULT NULL::text, p_hash_to_id uuid DEFAULT NULL::uuid' then
    raise exception 'remove_credit_payment does not take (p_row, p_keep_bank_line default false, p_hash_to_table default null, p_hash_to_id default null) -- rolling back';
  end if;

  -- A definer function bypasses RLS only if its OWNER does.
  for v_fn in
    select p.proname || ' (owner ' || ro.rolname || ')'
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      join pg_roles ro on ro.oid = p.proowner
     where n.nspname = 'public'
       and p.proname in ('credit_payment_of', 'credit_payment_instalment_unknown', 'remove_credit_payment',
                         'delete_transaction_cascade', 'delete_statement_cascade')
       and not (ro.rolsuper or ro.rolbypassrls)
  loop
    raise exception 'public.% neither is a superuser nor carries BYPASSRLS, so as definer it still meets the restrictive _hide_deleted policies -- rolling back', v_fn;
  end loop;

  -- ── The helpers ──
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.credit_payment_of(uuid)'::regprocedure;
  if v_src !~ 'coalesce\(t\.credit_payment_id,\s+case when exists \(select 1 from public\.transactions l\s+where l\.credit_payment_id = t\.id and l\.deleted_at is null\)\s+then t\.id end\)'
     or v_src !~ 'where t\.id = p_row\s+and t\.deleted_at is null' then
    raise exception 'public.credit_payment_of does not find a live row''s payment as its credit_payment_id, or itself when a live row points at it -- rolling back';
  end if;
  -- REWRITTEN (20261209090000 D asked these strings of remove_credit_payment,
  -- where the test lived until this file).
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.credit_payment_instalment_unknown(uuid, uuid[])'::regprocedure;
  if strpos(v_src, 'split_part(split_part(coalesce(l.note, ''''), '' | stavka izvoda: '', 1), '' | bank line: '', 1)') = 0
     or strpos(v_src, '~ ''^(Glavnica|Kamata|Principal|Interest) — .*#[0-9]+(\s|\||$)''') = 0
     or strpos(v_src, '''Glavnica — '' || c.name || '' (''') = 0
     or v_src !~ 'and l\.credit_installment_id is null'
     or v_src !~ 'and not \(l\.id = p_payment and l\.pl_impact is not true\)' then
    raise exception 'public.credit_payment_instalment_unknown does not read an unlinked instalment row from FlowBase''s creditNote shape, outside the bank line -- rolling back';
  end if;

  -- ── remove_credit_payment (20261209090000 D, asked again) ──
  select p.prosrc into v_src from pg_proc p
   where p.oid = 'public.remove_credit_payment(uuid, boolean, text, uuid)'::regprocedure;
  if v_src not like '%public.get_my_role()%'
     or v_src not like '%v_role not in (''administrator'', ''owner'') or not public.is_member() then%'
     or v_src not like '%public.has_company_access(%'
     or strpos(v_src, 'not public.is_member()') > strpos(v_src, 'from public.transactions') then
    raise exception 'public.remove_credit_payment does not ask the role, membership and company access before it reads a row -- rolling back';
  end if;
  if v_src ~ 'deleted_by = p_' or v_src !~ 'deleted_by = auth\.uid\(\)' then
    raise exception 'public.remove_credit_payment does not write deleted_by as the caller -- rolling back';
  end if;
  if strpos(v_src, 'public.credit_payment_unsettle(v_payment, v_rows)') = 0
     or strpos(v_src, 'public.credit_payment_unsettle(v_payment, v_rows)') > strpos(v_src, 'set deleted_at = now()') then
    raise exception 'public.remove_credit_payment does not take the payment off its instalments before it deletes the legs those amounts are read from -- rolling back';
  end if;
  if v_src !~ 'if v_rows is null or not \(p_row = any \(v_rows\)\) then\s+raise exception ''Taj red ne postoji'
     or strpos(v_src, 'if v_rows is null or not (p_row = any (v_rows)) then') > strpos(v_src, 'public.credit_payment_unsettle(') then
    raise exception 'public.remove_credit_payment does not refuse, before any write, a row that left the payment while it waited for the lock -- rolling back';
  end if;
  -- REWRITTEN: was the creditNote regex and the revolving-name text inside
  -- this body; now the call to the one test, before the take-back, raising
  -- its code; and the payment found by the shared helper.
  if v_src !~ 'if public\.credit_payment_instalment_unknown\(v_payment, v_rows\) then\s+raise exception ''CREDIT_PAYMENT_INSTALMENT_UNKNOWN: '
     or strpos(v_src, 'public.credit_payment_instalment_unknown(') > strpos(v_src, 'public.credit_payment_unsettle(')
     or v_src ~ '#\[0-9\]' then
    raise exception 'public.remove_credit_payment does not refuse, before the take-back, through credit_payment_instalment_unknown alone (ruling P2) -- rolling back';
  end if;
  if strpos(v_src, 'v_payment := public.credit_payment_of(v_tx.id);') = 0 then
    raise exception 'public.remove_credit_payment does not find its payment through credit_payment_of -- rolling back';
  end if;
  if v_src !~ 'update public\.transactions set import_hash = null where id = v_bank;\s+if p_hash_to_table' then
    raise exception 'public.remove_credit_payment does not clear the bank line''s fingerprint before setting it on the replacement -- rolling back';
  end if;
  foreach v_fn in array array['CREDIT_PAYMENT_NOT_LINKED: ', 'CREDIT_PAYMENT_HAS_NO_BANK_LINE: ',
                              'CREDIT_PAYMENT_HASH_TARGET: ', 'CREDIT_PAYMENT_INSTALMENT_UNKNOWN: '] loop
    if strpos(v_src, '''' || v_fn) = 0 then
      raise exception 'public.remove_credit_payment does not raise %', v_fn;
    end if;
  end loop;

  -- ── The two cascades (20261204100000 C, asked again) ──
  foreach v_fn in array array['delete_transaction_cascade', 'delete_statement_cascade'] loop
    select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_fn;
    if v_src not like '%v_role := public.get_my_role();%'
       or v_src not like '%v_role not in (''administrator'', ''owner'') or not public.is_member() then%' then
      raise exception 'public.% does not ask get_my_role() for administrator or owner, and is_member(), so as definer it would let anybody signed in delete -- rolling back', v_fn;
    end if;
    if v_src not like '%public.has_company_access(%' then
      raise exception 'public.% does not ask has_company_access, so as definer it would reach rows of companies the caller cannot see -- rolling back', v_fn;
    end if;
    if strpos(v_src, 'not public.is_member()') > strpos(v_src, 'public.credit_payment_of(') then
      raise exception 'public.% reads a payment before it asks who may -- rolling back', v_fn;
    end if;
    if v_src !~ 'delete from public\.credit_movements\M' then
      raise exception 'public.% does not delete from credit_movements, so a withdrawn bank line would leave its movement standing and the line''s principal moved -- rolling back', v_fn;
    end if;
    -- REWRITTEN for both: the reset now also returns what the instalment
    -- read before (`was.status`) and the statement's the instalment ids,
    -- where 20261204100000 pinned `returning (ci.)?credit_id ) select
    -- count(*), array_agg(distinct credit_id) into` for both.
    if v_src !~ (case v_fn when 'delete_transaction_cascade'
                   then 'returning ci\.credit_id, was\.status as was_status\s+\)\s+select count\(\*\) filter \(where was_status = ''paid''\), array_agg\(distinct credit_id\)\s+into v_insts, v_credits from reopened;'
                   else 'returning ci\.id, ci\.credit_id, was\.status as was_status\s+\)\s+select count\(\*\), array_agg\(distinct credit_id\), array_agg\(id\), array_agg\(id\) filter \(where was_status = ''paid''\)\s+into n_inst, v_credits, v_reset, v_reset_paid from reopened;' end)
       or v_src !~ 'update public\.credits\s+set status = ''active'', updated_at = now\(\)\s+where id = any \(coalesce\(v_credits, ''\{\}''\)\)\s+and status = ''closed''\s+and kind = ''annuity'';' then
      raise exception 'public.% does not set an ANNUITY credit it reopened an instalment of back to active (and only an annuity one: a revolving line is closed by the owner) -- rolling back', v_fn;
    end if;
    if v_src ~ 'deleted_by = p_deleted_by' then
      raise exception 'public.% writes deleted_by from its parameter, not auth.uid() -- rolling back', v_fn;
    end if;
    -- New (20261209100000): a linked payment is found by the shared helper,
    -- a payment with an unlinked instalment row is left to the old steps
    -- (ruling C3), and the take-back comes before the first soft delete.
    if v_src !~ 'public\.credit_payment_of\('
       or v_src !~ 'if public\.credit_payment_instalment_unknown\((v_payment|v_pid), v_rows\) then\s+(v_payment := null;|continue;)'
       or strpos(v_src, 'public.credit_payment_unsettle(') = 0
       or strpos(v_src, 'public.credit_payment_unsettle(') > strpos(v_src, 'update public.transactions')
       or (v_fn = 'delete_transaction_cascade'
           and strpos(v_src, 'public.credit_payment_unsettle(') > strpos(v_src, 'public.soft_delete_row(')) then
      raise exception 'public.% does not take a linked payment off its instalments through credit_payment_unsettle, before its first soft delete, leaving a payment with an unlinked instalment row to the old steps -- rolling back', v_fn;
    end if;
    if v_src !~ 'from \(select t\.id from public\.transactions t\s+where \(t\.id = (v_payment|v_pid) or t\.credit_payment_id = (v_payment|v_pid)\)\s+and t\.deleted_at is null\s+order by t\.id\s+for update\) t;' then
      raise exception 'public.% does not lock a linked payment''s live rows with the query of 20261209090000''s header -- rolling back', v_fn;
    end if;
    if strpos(v_src, '''reprice''') = 0 then
      raise exception 'public.% does not return reprice -- rolling back', v_fn;
    end if;
    -- The instalments of the linked payment(s) locked in id order before the
    -- first take-back, and the count asks paid before and outstanding after
    -- (ruling T2e).
    if v_src !~ 'where i\.id in \(select l\.credit_installment_id from public\.transactions l\s+where l\.id = any \((v_rows|v_linked)\)\)\s+or i\.transaction_id = any \((v_rows|v_linked)\)\s+order by i\.id\s+for update\) i;'
       or strpos(v_src, 'order by i.id') > strpos(v_src, 'public.credit_payment_unsettle(')
       or v_src !~ 'filter \(where i\.status = ''paid''\)' then
      raise exception 'public.% does not lock its linked payments'' instalments in id order before the take-back, or does not note which read paid -- rolling back', v_fn;
    end if;
  end loop;

  select p.prosrc into v_src from pg_proc p where p.oid = 'public.delete_transaction_cascade(uuid, uuid)'::regprocedure;
  -- What 20261204100000 C pinned of the single delete, still standing on its
  -- unlinked path: soft_delete_row as the caller is its first write, before
  -- the movement step.
  if strpos(v_src, 'if not public.soft_delete_row(''transactions'', p_transaction_id, auth.uid()) then') = 0
     or strpos(v_src, 'if not public.soft_delete_row(''transactions''') > strpos(v_src, 'delete from public.credit_movements')
     or strpos(v_src, 'if not public.soft_delete_row(''transactions''') > strpos(v_src, 'delete from public.invoice_transaction_links where transaction_id = p_transaction_id') then
    raise exception 'public.delete_transaction_cascade does not delete an unlinked row through soft_delete_row as the caller, before its links and its movement -- rolling back';
  end if;
  foreach v_fn in array array['''invoice_links_removed'',', '''installments_unlinked'',', '''credits_reopened'',', '''movements_deleted'','] loop
    if (select count(*) from regexp_matches(v_src, v_fn, 'g')) <> 2 then
      raise exception 'public.delete_transaction_cascade does not return % on both of its paths, and the Transactions page reads it -- rolling back', v_fn;
    end if;
  end loop;
  if v_src !~ 'if v_rows is null or not \(p_transaction_id = any \(v_rows\)\) then\s+raise exception\s+''Nijedna transakcija'
     or v_src !~ 'where t\.id = any \(v_rows\) and not public\.has_company_access\(t\.company_id\)\) then\s+raise exception ''Nemate pristup toj firmi\.''' then
    raise exception 'public.delete_transaction_cascade does not refuse a row that left its payment while it waited for the lock, or a payment with a row in another company -- rolling back';
  end if;
  if v_src !~ 'update public\.transactions\s+set credit_installment_id = null\s+where id = p_transaction_id\s+and deleted_at is not null\s+and credit_installment_id is not null;'
     or strpos(v_src, 'set credit_installment_id = null') < strpos(v_src, 'if not public.soft_delete_row(') then
    raise exception 'public.delete_transaction_cascade does not let a linked row deleted alone (ruling C3) go of its instalment right after soft_delete_row -- rolling back';
  end if;

  select p.prosrc into v_src from pg_proc p where p.oid = 'public.delete_statement_cascade(text, uuid)'::regprocedure;
  -- What 20261204100000 C pinned of the statement delete, still standing.
  if v_src not like '%or not public.is_member() then%'
     or v_src !~ 'not public\.has_company_access\(l\.company_id\)'
     or v_src ~ 'import_batch_id\s*=\s*p_batch_id'
     or v_src !~ 'delete from public\.statement_lines where import_batch_id = v_batch'
     or v_src !~ 'delete from public\.statement_bank_balances where import_batch_id = v_batch' then
    raise exception 'public.delete_statement_cascade lost a step or a gate of 20261125090000 / 20261130150000 -- rolling back';
  end if;
  if strpos(v_src, 'delete from public.credit_movements') < strpos(v_src, 'update public.transactions')
     or strpos(v_src, 'delete from public.credit_movements') > strpos(v_src, 'update public.invoices i') then
    raise exception 'public.delete_statement_cascade deletes movements outside steps 1..4 -- rolling back';
  end if;
  if (select count(*) from regexp_matches(v_src,
        'set deleted_at = now\(\), deleted_by = auth\.uid\(\), import_hash = null', 'g')) <> 2 then
    raise exception 'public.delete_statement_cascade does not clear import_hash in both of its batch soft deletes, so the same statement cannot be imported again -- rolling back';
  end if;
  if v_src !~ 'cp\.company_id = i\.company_id\s+and cp\.period = date_trunc\(''month'', i\.invoice_date\)::date'
     or v_src !~ 'if v_inv is not null then\s+raise exception\s+''Ništa nije obrisano: ovaj izvod je platio fakturu'
     or strpos(v_src, 'if v_inv is not null then') > strpos(v_src, 'update public.transactions')
     or strpos(v_src, 'if v_inv is not null then') > strpos(v_src, 'public.credit_payment_unsettle(') then
    raise exception 'public.delete_statement_cascade does not ask closed_periods for the invoices it restates before its first write -- rolling back';
  end if;
  -- REWRITTEN: 20261130150000 asked `where t.import_batch_id = v_batch and
  -- t.deleted_at is null union all ...`; the rows of the linked payments are
  -- asked too, and the check must also come before the take-back.
  if v_src !~ 'from public\.transactions t\s+where \(t\.import_batch_id = v_batch or t\.id = any \(v_linked\)\) and t\.deleted_at is null\s+union all\s+select p\.company_id, p\.transaction_date from public\.passthrough p'
     or v_src !~ 'select l\.company_id, l\.statement_date from public\.statement_lines l'
     or v_src !~ 'select c\.company_id, c\.statement_date from public\.statement_bank_balances c'
     or v_src !~ 'cp\.company_id = d\.company_id\s+and cp\.period = date_trunc\(''month'', d\.dt\)::date'
     or v_src !~ 'if v_months is not null then\s+raise exception\s+''Ništa nije obrisano: izvod ima stavke u zaključanom periodu'
     or strpos(v_src, 'if v_months is not null then') > strpos(v_src, 'update public.transactions')
     or strpos(v_src, 'if v_months is not null then') > strpos(v_src, 'public.credit_payment_unsettle(') then
    raise exception 'public.delete_statement_cascade does not ask closed_periods for its own rows, lines, cover and its linked payments'' rows before its first write -- rolling back';
  end if;
  if v_src ~ 'from public\.invoices i\s+join public\.closed_periods[^;]*i\.deleted_at is null' then
    raise exception 'public.delete_statement_cascade skips soft-deleted invoices in its closed-month check, but step 4 restates them and period_lock_invoices refuses them after the writes -- rolling back';
  end if;
  if strpos(v_src, 'drop table if exists pg_temp._touched_invoices;') = 0
     or strpos(v_src, 'drop table if exists pg_temp._touched_invoices;') > strpos(v_src, 'create temporary table _touched_invoices') then
    raise exception 'public.delete_statement_cascade does not drop pg_temp._touched_invoices before making it, so a second statement delete in one transaction fails with 42P07 -- rolling back';
  end if;
  -- New (20261209100000): its linked payments' rows are in the caller's
  -- companies, their invoices are restated, their rows outside the batch go,
  -- and the old reset leaves their stamps alone.
  if v_src !~ 'where t\.id = any \(v_linked\)\s+and not public\.has_company_access\(t\.company_id\)\) then\s+raise exception ''Nemate pristup toj firmi\.'''
     or strpos(v_src, 'where t.id = any (v_linked)') > strpos(v_src, 'create temporary table _touched_invoices') then
    raise exception 'public.delete_statement_cascade does not ask company access of its linked payments'' rows before any write -- rolling back';
  end if;
  if v_src !~ 'join public\.transactions t on t\.id = l\.transaction_id\s+where t\.import_batch_id = v_batch\s+or t\.id = any \(v_linked\);'
     or v_src !~ 'v_un := public\.credit_payment_unsettle\(v_pid, v_rows\);.*update public\.transactions\s+set deleted_at = now\(\), deleted_by = auth\.uid\(\),\s+import_hash = case when import_batch_id = v_batch then null else import_hash end,\s+credit_installment_id = null\s+where id = any \(v_rows\)\s+and deleted_at is null;\s+get diagnostics n_more = row_count;\s+n_tx := n_tx \+ n_more;\s+end loop;'
     or v_src !~ 'and \(t\.import_batch_id = v_batch or t\.id = any \(v_linked\)\);'
     or v_src !~ 'and t\.import_batch_id = v_batch\s+and not \(t\.id = any \(v_linked\)\)\s+and was\.id = ci\.id\s+returning ci\.id' then
    raise exception 'public.delete_statement_cascade does not restate, delete and unlink the rows of its linked payments, or resets their stamps by the old rule -- rolling back';
  end if;
  if v_src !~ 'where i\.status = ''outstanding''\s+and case when x = any \(v_named\) then x = any \(v_paid_before\)\s+else x = any \(coalesce\(v_reset_paid, ''\{\}''\)\) end;' then
    raise exception 'public.delete_statement_cascade does not count only the instalments it took from paid to outstanding (ruling T2e) -- rolling back';
  end if;
  foreach v_fn in array array['''payments_removed''', '''statement_lines_removed''', '''statement_lines_kept''', '''bank_balances_removed'''] loop
    if strpos(v_src, v_fn) = 0 then
      raise exception 'public.delete_statement_cascade does not return % -- rolling back', v_fn;
    end if;
  end loop;

  -- Every soft delete of a transactions row in the three callable functions
  -- clears credit_installment_id in the same write -- soft_delete_row's on
  -- the single delete's unlinked path excepted, pinned above -- so deleting
  -- an instalment later (a revolving schedule rewritten, a credit deleted)
  -- never writes a deleted row through `on delete set null`, which the
  -- period lock refuses in a month closed since.
  foreach v_fn in array array['remove_credit_payment', 'delete_transaction_cascade', 'delete_statement_cascade'] loop
    select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = v_fn;
    if (select count(*) from regexp_matches(v_src, 'update public\.transactions(?: t)?\s+set deleted_at = now\(\)[^;]*;', 'g'))
       <> (case v_fn when 'delete_statement_cascade' then 2 else 1 end)
       or exists (select 1 from regexp_matches(v_src, 'update public\.transactions(?: t)?\s+set deleted_at = now\(\)[^;]*;', 'g') m(x)
                   where x[1] !~ ',\s+credit_installment_id = null\s+where ') then
      raise exception 'public.% has a soft delete of transactions rows that does not clear credit_installment_id in the same write -- rolling back', v_fn;
    end if;
  end loop;

  -- What the definer does NOT step past: the closed-period triggers.
  foreach v_fn in array array['transactions', 'passthrough', 'invoices'] loop
    if not exists (select 1 from pg_trigger t
                    where t.tgrelid = format('public.%I', v_fn)::regclass
                      and t.tgname = 'period_lock_' || v_fn
                      and t.tgenabled <> 'D') then
      raise exception 'period_lock_% is not an enabled trigger on public.% -- rolling back', v_fn, v_fn;
    end if;
  end loop;

  foreach v_fn in array array['public.delete_transaction_cascade(uuid, uuid)', 'public.delete_statement_cascade(text, uuid)'] loop
    if not has_function_privilege('service_role', v_fn, 'execute') then
      raise exception '%: service_role could call it before this file and must still -- rolling back', v_fn;
    end if;
  end loop;
end $$;

-- ── F. As every person, on a row that is not there ─────────────────────────
--
-- Each call names an id no row carries, so each one raises and is rolled back;
-- nothing is written. An administrator or an owner must reach each function's
-- own "nothing is there" refusal; everybody else, and nobody, the role
-- refusal. Both helpers are refused to `authenticated` and to `service_role`
-- by their grants.
do $$
declare
  back      text := current_user;
  r         record;
  v_state   text;
  v_msg     text;
  v_fn      text;
  n_admins  int := 0;
  n_others  int := 0;
begin
  for r in
    select p.id, p.role from public.profiles p
    union all
    select null::uuid, null::text
    order by 1 nulls last
  loop
    perform set_config('request.jwt.claim.sub', coalesce(r.id::text, ''), true);
    perform set_config('request.jwt.claims',
                       case when r.id is null then ''
                            else jsonb_build_object('sub', r.id, 'role', 'authenticated')::text end,
                       true);
    foreach v_fn in array array['delete_transaction_cascade', 'delete_statement_cascade', 'remove_credit_payment',
                                'credit_payment_of', 'credit_payment_instalment_unknown'] loop
      v_state := null; v_msg := null;
      execute 'set local role authenticated';
      begin
        case v_fn
          when 'delete_transaction_cascade' then perform public.delete_transaction_cascade(gen_random_uuid(), null);
          when 'delete_statement_cascade'   then perform public.delete_statement_cascade(gen_random_uuid()::text, null);
          when 'remove_credit_payment'      then perform public.remove_credit_payment(gen_random_uuid());
          when 'credit_payment_of'          then perform public.credit_payment_of(gen_random_uuid());
          else perform public.credit_payment_instalment_unknown(gen_random_uuid(), array[gen_random_uuid()]);
        end case;
        v_state := 'none';
      exception when others then
        get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
      end;
      execute format('set local role %I', back);

      if v_fn in ('credit_payment_of', 'credit_payment_instalment_unknown') then
        if v_state is distinct from '42501' then
          raise exception 'as % (id %), public.% answered [%] %, not permission denied -- rolling back',
            coalesce(r.role, 'a caller with no profile'), coalesce(r.id::text, 'none'), v_fn,
            coalesce(v_state, 'no error'), coalesce(v_msg, '');
        end if;
      elsif r.role in ('administrator', 'owner') then
        if v_state is distinct from 'P0002' or v_msg not like (case v_fn
              when 'delete_transaction_cascade' then 'No transactions with id %'
              when 'delete_statement_cascade' then 'Izvod % nema nijednu stavku%'
              else 'Taj red ne postoji%' end) then
          raise exception
            'as the % whose id is %, public.%(<an id no row carries>) answered [%] %, not its own "nothing is there" refusal -- rolling back',
            r.role, r.id, v_fn, coalesce(v_state, 'no error'), coalesce(v_msg, '');
        end if;
      else
        if v_state is distinct from '42501' or v_msg is distinct from (case v_fn
              when 'delete_statement_cascade' then 'Samo administrator ili vlasnik može da obriše izvod.'
              else 'Samo administrator ili vlasnik može da obriše transakciju.' end) then
          raise exception 'as % (id %), public.% answered [%] %, not the role refusal -- rolling back',
            coalesce(r.role, 'a caller with no profile'), coalesce(r.id::text, 'none'), v_fn,
            coalesce(v_state, 'no error'), coalesce(v_msg, '');
        end if;
      end if;
    end loop;
    if r.role in ('administrator', 'owner') then n_admins := n_admins + 1; else n_others := n_others + 1; end if;
  end loop;

  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);

  --    And as service_role, which Supabase grants every new function by
  --    default.
  foreach v_fn in array array['credit_payment_of', 'credit_payment_instalment_unknown'] loop
    v_state := null; v_msg := null;
    execute 'set local role service_role';
    begin
      if v_fn = 'credit_payment_of' then
        perform public.credit_payment_of(gen_random_uuid());
      else
        perform public.credit_payment_instalment_unknown(gen_random_uuid(), array[gen_random_uuid()]);
      end if;
      v_state := 'none';
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    end;
    execute format('set local role %I', back);
    if v_state is distinct from '42501' then
      raise exception 'as service_role, public.% answered [%] %, not permission denied -- rolling back',
        v_fn, coalesce(v_state, 'no error'), coalesce(v_msg, '');
    end if;
  end loop;

  if n_admins = 0 then
    raise notice 'section F, NOT EXERCISED for the bar: public.profiles holds no administrator or owner. Section E asks the bodies instead. % other caller(s) were refused.', n_others;
  else
    raise notice 'section F: % administrator(s)/owner(s) reached every function''s own "nothing is there" refusal; % other caller(s), nobody included, were refused; both helpers were refused to every one and to service_role; nothing was written',
      n_admins, n_others;
  end if;
end $$;

commit;
