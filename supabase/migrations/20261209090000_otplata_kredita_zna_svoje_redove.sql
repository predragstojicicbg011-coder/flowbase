-- ============================================================================
-- A credit payment knows its rows, and one function removes it exactly
-- (otplata kredita zna svoje redove)
--
-- WHAT THIS FILE CHANGES. Two columns and two indexes on `transactions`, and
-- two new functions. No other table, no view, no policy, no trigger, and no
-- existing function.
--
--   `transactions.credit_payment_id`       -- new, uuid, -> transactions(id)
--   `transactions.credit_installment_id`   -- new, uuid, -> credit_installments(id)
--   `public.credit_payment_unsettle(uuid, uuid[])` -- new, internal
--   `public.remove_credit_payment(uuid, boolean, text, uuid)` -- new, callable
--
-- FlowBase's port of Mintflow's 20270122090000 (delivery 2 of "edit a
-- transaction as it is entered", migration A), re-derived from FlowBase's
-- own roles, gates and note shape. The delete cascades (20261209100000) and
-- the backfill (20261209110000) follow. What differs from Mintflow:
--
--   * FlowBase has no `can_see_page`: the gate is administrator or owner,
--     `is_member()` and `has_company_access`, as `delete_statement_cascade`
--     (20261125090000) asks it;
--   * the refusals are Serbian; their CODES are Mintflow's, because the
--     application reads the code, never the sentence;
--   * a leg's note reads `Glavnica — {kredit} #n (iznos)` (and, written on
--     2026-10-08 before FlowBase spoke Serbian, `Principal|Interest — ...`),
--     with the bank's own wording after ` | stavka izvoda: ` (before that
--     day: ` | bank line: `). See ruling P2 below.
--
-- ── WHY ──────────────────────────────────────────────────────────────────
--
-- A credit payment is a bank line (the money that left, no P&L) and its
-- principal and interest rows (the legs, in the P&L). Until now nothing in
-- the database tied a leg to its payment or to the instalment it paid: the
-- note text named the credit and `#n`, and the instalment carried a running
-- `paid_amount` and the LAST payer in `transaction_id`. Deleting a payment
-- therefore set its instalment to 0 if it was the last payer, and left it
-- untouched if it was not -- wrong both ways when two payments paid one
-- instalment.
--
-- ── THE TWO COLUMNS ──────────────────────────────────────────────────────
--
--   credit_payment_id      the payment a row belongs to. A payment's id is
--                          its bank line's id; a payment typed in the
--                          dialog has no bank line, so its id is its first
--                          leg's id, and that leg points at itself. Set on
--                          every row of a linked payment EXCEPT a bank line.
--   credit_installment_id  the instalment an instalment leg paid. Null on a
--                          bank line and on a revolving principal row,
--                          which pays no scheduled instalment.
--
-- The rows of payment P are the live rows with `id = P or credit_payment_id
-- = P`. Its bank line is the one with `id = P and pl_impact` not true.
--
-- Legs carry `statement_line_id` NOT (20261130150000): the bank line does.
-- A removal hands over the bank line's `import_hash` only; a row that
-- replaces the bank line is written with the statement line by the client.
--
-- Both are `on delete set null`: two client paths HARD-delete transactions
-- rows (the undo of a failed posting, and a failed conversion), and a link
-- must never stop them.
--
-- A row soft-deleted with its payment lets go of its instalment: the same
-- UPDATE that sets `deleted_at` sets `credit_installment_id` to null (here
-- and in both delete cascades, 20261209100000). Nothing reads the link on a
-- deleted row, and a deleted row that kept it would be written again by
-- `on delete set null` when its instalment is deleted -- a revolving
-- schedule rewritten, a credit deleted -- which the period lock refuses in a
-- month closed since. `credit_payment_id` stays: it names a row, not a
-- schedule.
--
-- ── TAKING A PAYMENT OFF ITS INSTALMENTS (credit_payment_unsettle) ───────
--
-- His rule (2026-12-09): removing a payment subtracts THAT payment's own
-- amount -- its legs on the instalment, in the credit's currency, which is
-- the legs' own `amount` -- from `paid_amount`, never below zero. In
-- FlowBase a leg also carries the book columns (`amount_rsd`, `amount_eur`,
-- `eur_rate`, 20261008150000); `paid_amount` is kept in the credit's
-- currency (creditPosting.ts: `already + paidHere`, each leg booked by
-- `creditLegBooker` with `amount` in the credit's currency), so the leg's
-- `amount` is the figure that comes off, never a book column. Hand
-- corrections stand: an instalment marked unpaid (paid 0 while its legs
-- stand) stays at 0. The status is paid only while what is left is above
-- zero and covers `total_amount` to the cent (the tolerance of the posting:
-- `totalPaid >= total - 0.01`), and `paid_date` is kept only while paid.
-- Where the instalment names a row of the payment as its payer, it is moved
-- to the latest payer that remains -- the payment id of the newest live leg
-- on the instalment outside this payment, by transaction_date then
-- created_at -- or to null when none remains or nothing is left paid
-- (paid_amount 0 has no payer, as after "Označi kao neplaćeno").
--
-- An instalment that names a row of the payment as its payer but that none
-- of its legs paid -- a stamp written without its legs, as an unchecked
-- import could leave -- has its stamp moved by the same rule with nothing
-- taken off: its `paid_amount`, status and `paid_date` stay as they are,
-- because what that payment paid there is not known. It is returned under
-- `restamped`, not `instalments`.
--
-- Movements a row of the payment recorded on a revolving line are deleted
-- (the mirror trigger re-derives the balance, 20261204090000), and each line
-- is returned with the month of its earliest removed movement, because
-- repricing the schedule is application code (`recordCreditMovement` ->
-- `revolvingSchedule` -> `rewriteSchedule`); the app reprices them at once.
--
-- An ANNUITY credit reading `closed` is set back to `active` when one of the
-- instalments this took money off is now outstanding -- the rule of
-- `delete_transaction_cascade` (20261204100000), which reopens the credit of
-- every instalment it puts back to outstanding. An instalment that is still
-- covered keeps its credit closed. A revolving line and a `restructured`
-- credit are left alone, as there.
--
-- It is SECURITY DEFINER and granted to nobody -- not `authenticated`, and
-- not `service_role` either: it asks nobody anything and is called only from
-- the definer functions that do (this file's `remove_credit_payment`, and the
-- delete cascades in 20261209100000).
--
-- THE CALLER LOCKS THE ROWS AND PASSES THEM. Its second argument is the set
-- of the payment's live rows the caller has already locked, read with
--
--   select array_agg(t.id order by t.id) from (
--     select t.id from public.transactions t
--      where (t.id = P or t.credit_payment_id = P) and t.deleted_at is null
--      order by t.id for update) t;
--
-- and it works on exactly those: the legs whose amounts it subtracts, the
-- stamps it moves and the movements it deletes are those of these rows and
-- of no row committed after the lock. Every id given must still be a live
-- row of P; a null or empty set, or one that is not, is refused. The caller
-- then soft-deletes the same set -- `delete_statement_cascade`
-- (20261209100000) locks and passes each linked payment's set the same way.
--
-- ── REMOVING A PAYMENT (remove_credit_payment) ───────────────────────────
--
-- Called with any row of the payment. In one database transaction it:
--   * asks who may: administrator or owner, and a member (`is_member()`),
--     before any row is read; a row outside the caller's companies
--     (`has_company_access`) is a row that is not there;
--   * finds the payment and locks its rows; when the row it was called with
--     is no longer among them (deleted or moved by another session while it
--     waited for the lock), it is refused as not there;
--   * refuses, by code, a row that belongs to no linked payment, a keep with
--     no bank line, a bad fingerprint target, and a payment one of whose
--     instalment legs names `#n` but carries no instalment link (a removal
--     must never skip an instalment it paid -- ruling P2);
--   * takes the payment off its instalments (above);
--   * soft-deletes its rows (`deleted_by` the caller, the instalment link
--     cleared), or all but the bank line when asked to keep it (a credit
--     payment re-posted on the same bank line), and deletes their invoice
--     allocations;
--   * hands the bank line's import fingerprint to the row that replaces it,
--     when asked: the bank line's hash is cleared first, then set on the
--     target, so the unique index never sees it twice and the statement line
--     imports exactly once.
-- A closed month is refused by the period-lock trigger in its own sentence,
-- and the whole call is undone.
--
-- Each refusal is `<CODE>: <rečenica>`; the app strips the code. The codes
-- are Mintflow's: CREDIT_PAYMENT_NOT_LINKED, CREDIT_PAYMENT_HAS_NO_BANK_LINE,
-- CREDIT_PAYMENT_HASH_TARGET, CREDIT_PAYMENT_INSTALMENT_UNKNOWN; "not there"
-- is errcode P0002 (no_data_found).
--
-- ── RULING P2: WHAT READS AS AN INSTALMENT ROW ───────────────────────────
--
-- `creditNote` (src/services/creditClassification.ts) writes a leg's note as
--
--   {Glavnica|Kamata} — {credit name}[ #n] ({fmtMoney(amount, currency)})
--                                   [ | stavka izvoda: {bank's wording}]
--
-- and, before b1401cb (2026-10-08, the day FlowBase began), with the labels
-- `Principal|Interest` and the separator ` | bank line: `. Before 7f2df80
-- (2026-12-04) `#n` was printed always; since, a revolving principal row
-- (no scheduled instalment) prints none: `Glavnica — {line} (…)`. So the
-- note is cut at the first ` | stavka izvoda: ` and then at the first
-- ` | bank line: `, and the part before reads as an instalment row when it
-- matches `^(Glavnica|Kamata|Principal|Interest) — .*#[0-9]+(\s|\||$)` --
-- unless it begins `Glavnica — {name of a revolving line of the company} (`,
-- a revolving principal row whose line's own name holds a `#n`.
--
-- ── NO PROBE ROWS LEFT ───────────────────────────────────────────────────
--
-- Section E calls `remove_credit_payment` as every person in `profiles`, and
-- as nobody, on an id that names no row, and `credit_payment_unsettle` as
-- `authenticated` and as `service_role`: every call raises and is rolled
-- back; nothing is written.
--
-- Tests: supabase/tests/credit_payment_removal_test.sql,
-- supabase/tests/credit_payment_removal_two_sessions.sh.
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file stands on ────────────────────────────────────────────
do $$
begin
  if to_regclass('public.transactions') is null
     or to_regclass('public.credit_installments') is null
     or to_regclass('public.credit_movements') is null
     or to_regclass('public.invoice_transaction_links') is null
     or to_regclass('public.credits') is null then
    raise exception 'transactions, credit_installments, credit_movements, invoice_transaction_links or credits is missing -- rolling back';
  end if;
  if to_regclass('public.passthrough') is null then
    raise exception 'public.passthrough is missing, and a fingerprint may be handed to one of its rows -- rolling back';
  end if;
  if to_regprocedure('public.get_my_role()') is null
     or to_regprocedure('public.is_member()') is null
     or to_regprocedure('public.has_company_access(uuid)') is null then
    raise exception 'get_my_role(), is_member() or has_company_access(uuid) is missing, so a check below would not run -- rolling back';
  end if;
  if to_regprocedure('public.delete_transaction_cascade(uuid, uuid)') is null then
    raise exception 'public.delete_transaction_cascade(uuid, uuid) is missing; 20261204100000, whose annuity rule this file copies, has not been applied -- rolling back';
  end if;
  if exists (select 1 from pg_attribute a
              where a.attrelid = 'public.transactions'::regclass
                and a.attname in ('credit_payment_id', 'credit_installment_id') and not a.attisdropped) then
    raise exception 'transactions.credit_payment_id or credit_installment_id already exists; this file adds them and would not know what is in them -- READ IT FIRST -- rolling back';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'credit_payment_unsettle')
     or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname = 'public' and p.proname = 'remove_credit_payment') then
    raise exception 'credit_payment_unsettle or remove_credit_payment already exists; this file makes them -- rolling back';
  end if;
  if (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
       where a.attrelid = 'public.credit_installments'::regclass and a.attname = 'paid_amount' and not a.attisdropped)
     is distinct from 'numeric(14,2)'
     or (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
       where a.attrelid = 'public.transactions'::regclass and a.attname = 'amount' and not a.attisdropped)
     is distinct from 'numeric(18,2)' then
    raise exception 'credit_installments.paid_amount is no longer numeric(14,2) or transactions.amount no longer numeric(18,2); the subtraction below assumes both -- rolling back';
  end if;
end $$;

-- ── A. The two link columns ────────────────────────────────────────────────
alter table public.transactions
  add column credit_payment_id uuid null
    references public.transactions(id) on delete set null,
  add column credit_installment_id uuid null
    references public.credit_installments(id) on delete set null;

create index transactions_credit_payment_idx
  on public.transactions (credit_payment_id) where credit_payment_id is not null;
create index transactions_credit_installment_idx
  on public.transactions (credit_installment_id) where credit_installment_id is not null;

comment on column public.transactions.credit_payment_id is
  'The credit payment this row belongs to: the bank line''s id, or for a payment '
  'typed without a bank line its first leg''s id (that leg points at itself). Set '
  'on every row of a linked payment except a bank line. The rows of payment P are '
  'the live rows with id = P or credit_payment_id = P. 20261209090000.';
comment on column public.transactions.credit_installment_id is
  'The credit instalment this principal or interest row paid. Null on a bank line '
  'and on a revolving principal row. remove_credit_payment takes exactly the sum '
  'of these rows'' amount (the credit''s currency, not a book column) off the '
  'instalment''s paid_amount. 20261209090000.';

-- ── B. A payment taken off its instalments (internal) ──────────────────────
create function public.credit_payment_unsettle(p_payment uuid, p_rows uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows      uuid[];
  r           record;
  v_i         record;
  v_before    numeric;
  v_after     numeric;
  v_paid      boolean;
  v_payer     uuid;
  v_inst      jsonb := '[]'::jsonb;
  v_restamped jsonb := '[]'::jsonb;
  v_seen      uuid[] := '{}';
  v_open      uuid[] := '{}';
  v_reprice   jsonb;
  n_moves     int;
  n_credits   int;
begin
  -- The rows the caller locked: every one still a live row of the payment.
  if p_payment is null or p_rows is null or cardinality(p_rows) = 0 then
    raise exception 'credit_payment_unsettle nije dobio nijedan red otplate %; pozivalac ih zaključava i predaje. Ništa nije promenjeno.', p_payment
      using errcode = 'invalid_parameter_value';
  end if;
  select array_agg(t.id order by t.id) into v_rows
    from public.transactions t
   where t.id = any (p_rows)
     and (t.id = p_payment or t.credit_payment_id = p_payment)
     and t.deleted_at is null;
  if coalesce(cardinality(v_rows), 0) <> cardinality(array(select distinct x from unnest(p_rows) x)) then
    raise exception 'credit_payment_unsettle je dobio red koji nije neobrisan red otplate %. Ništa nije promenjeno.', p_payment
      using errcode = 'invalid_parameter_value';
  end if;

  -- 1. Each instalment loses this payment's own amount: the sum of its live
  --    legs on it, in the credit's currency (the legs' own `amount`, never a
  --    book column). Never below zero, so an instalment marked unpaid stays
  --    at 0.
  for r in
    select l.credit_installment_id as inst_id, sum(l.amount) as own
      from public.transactions l
     where l.id = any (v_rows)
       and l.credit_installment_id is not null
     group by l.credit_installment_id
     order by l.credit_installment_id
  loop
    select i.id, i.credit_id, i.installment_no, i.total_amount, i.paid_amount, i.paid_date, i.transaction_id
      into v_i
      from public.credit_installments i
     where i.id = r.inst_id
       for update;
    if not found then
      continue;
    end if;
    v_seen := v_seen || v_i.id;

    v_before := coalesce(v_i.paid_amount, 0);
    v_after  := greatest(v_before - r.own, 0);
    --    Paid only when something is left and it covers the instalment to the
    --    cent, the tolerance of the posting.
    v_paid   := v_after > 0 and v_after >= v_i.total_amount - 0.01;

    --    The payer: moved off this payment to the latest one that remains.
    v_payer := v_i.transaction_id;
    if v_payer = any (v_rows) then
      v_payer := null;
      if v_after > 0 then
        select coalesce(l.credit_payment_id, l.id) into v_payer
          from public.transactions l
         where l.credit_installment_id = r.inst_id
           and l.deleted_at is null
           and not (l.id = any (v_rows))
         order by l.transaction_date desc, l.created_at desc
         limit 1;
      end if;
    end if;

    update public.credit_installments
       set paid_amount    = v_after,
           status         = case when v_paid then 'paid' else 'outstanding' end,
           paid_date      = case when v_paid then v_i.paid_date else null end,
           transaction_id = v_payer,
           updated_at     = now()
     where id = v_i.id;

    if not v_paid then
      v_open := v_open || v_i.credit_id;
    end if;

    v_inst := v_inst || jsonb_build_object(
      'id', v_i.id, 'credit_id', v_i.credit_id, 'installment_no', v_i.installment_no,
      'paid_before', v_before, 'paid_after', v_after);
  end loop;

  -- 1b. An instalment that names a row of the payment as its payer but that
  --    none of its legs paid: the stamp moves by the same rule, with nothing
  --    taken off -- paid_amount, status and paid_date stay. Nothing paid has
  --    no payer.
  for v_i in
    select i.id, i.credit_id, i.installment_no, i.paid_amount
      from public.credit_installments i
     where i.transaction_id = any (v_rows)
       and not (i.id = any (v_seen))
     order by i.id
       for update
  loop
    v_payer := null;
    if coalesce(v_i.paid_amount, 0) > 0 then
      select coalesce(l.credit_payment_id, l.id) into v_payer
        from public.transactions l
       where l.credit_installment_id = v_i.id
         and l.deleted_at is null
         and not (l.id = any (v_rows))
       order by l.transaction_date desc, l.created_at desc
       limit 1;
    end if;

    update public.credit_installments
       set transaction_id = v_payer,
           updated_at     = now()
     where id = v_i.id;

    v_restamped := v_restamped || jsonb_build_object(
      'id', v_i.id, 'credit_id', v_i.credit_id, 'installment_no', v_i.installment_no,
      'transaction_id', v_payer);
  end loop;

  -- 2. An annuity credit one of those instalments had closed, open again
  --    (the rule of delete_transaction_cascade, 20261204100000). Only where
  --    an instalment is now outstanding. `restructured` is a decision and is
  --    left alone, and so is a revolving line: the owner closes those.
  update public.credits
     set status = 'active', updated_at = now()
   where id = any (v_open)
     and status = 'closed'
     and kind = 'annuity';
  get diagnostics n_credits = row_count;

  -- 3. The movements its rows recorded on revolving lines. Deleting them fires
  --    `credit_movements_mirror`, which re-derives the balance. Each line is
  --    returned with the month of its earliest removed movement: the schedule
  --    is priced in the application, which reprices from there.
  with gone as (
    delete from public.credit_movements m
     where m.transaction_id = any (v_rows)
    returning m.credit_id, m.moved_on
  ), per_line as (
    select credit_id, min(moved_on) as from_day from gone group by credit_id
  )
  select (select count(*) from gone),
         coalesce((select jsonb_agg(jsonb_build_object('credit_id', credit_id,
                                                       'from_month', to_char(from_day, 'YYYY-MM'))
                                    order by credit_id)
                     from per_line), '[]'::jsonb)
    into n_moves, v_reprice;

  return jsonb_build_object(
    'instalments',       v_inst,
    'restamped',         v_restamped,
    'reprice',           v_reprice,
    'credits_reopened',  n_credits,
    'movements_deleted', n_moves
  );
end;
$$;

revoke all on function public.credit_payment_unsettle(uuid, uuid[]) from public;
revoke all on function public.credit_payment_unsettle(uuid, uuid[]) from anon;
revoke all on function public.credit_payment_unsettle(uuid, uuid[]) from authenticated;
revoke all on function public.credit_payment_unsettle(uuid, uuid[]) from service_role;

comment on function public.credit_payment_unsettle(uuid, uuid[]) is
  'Takes one credit payment off its instalments, working on exactly p_rows: the '
  'live rows of p_payment its caller has locked (refused if null, empty, or not '
  'all live rows of the payment). Subtracts the sum of their legs'' amount (the '
  'credit''s currency) on each instalment (credit_installment_id) from '
  'paid_amount, never below zero; paid only while what is left covers the total; '
  'paid_date kept only while paid; a last-payer stamp on one of these rows moved '
  'to the latest remaining payer, or null when nothing is left paid -- also on an '
  'instalment none of the legs paid (restamped). Reopens an annuity credit where '
  'an instalment is now outstanding. Deletes the movements these rows recorded '
  'and returns {instalments, restamped, reprice:[{credit_id, from_month}], '
  'credits_reopened, movements_deleted}. Writes no transactions row. Internal: '
  'SECURITY DEFINER, asks nobody anything, executable by no API role. '
  '20261209090000.';

-- ── C. A whole payment removed (callable) ──────────────────────────────────
create function public.remove_credit_payment(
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

  -- 1. The payment. A leg names it; a bank line is named by its legs.
  v_payment := v_tx.credit_payment_id;
  if v_payment is null
     and exists (select 1 from public.transactions l
                  where l.credit_payment_id = v_tx.id and l.deleted_at is null) then
    v_payment := v_tx.id;
  end if;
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
  --    An instalment leg is read from the creditNote shape (this file's
  --    header): the note before ` | stavka izvoda: ` and then before
  --    ` | bank line: ` reads `{Glavnica|Kamata|Principal|Interest} — ... #n`,
  --    `#n` followed by a space, a bar or the end. A revolving line's
  --    principal row prints no `#n` (`Glavnica — {line} ({amount})`), so when
  --    the line's own name holds one -- `Glavnica — Linija #3 (…)` -- that
  --    row is recognised by the name of a revolving line of the company and
  --    is not read as an instalment.
  if exists (select 1 from public.transactions l
              where l.id = any (v_rows)
                and l.id is distinct from v_bank
                and l.credit_installment_id is null
                and split_part(split_part(coalesce(l.note, ''), ' | stavka izvoda: ', 1), ' | bank line: ', 1)
                    ~ '^(Glavnica|Kamata|Principal|Interest) — .*#[0-9]+(\s|\||$)'
                and not exists (select 1 from public.credits c
                                 where c.company_id = l.company_id
                                   and c.kind = 'revolving'
                                   and starts_with(split_part(split_part(coalesce(l.note, ''), ' | stavka izvoda: ', 1), ' | bank line: ', 1),
                                                   'Glavnica — ' || c.name || ' ('))) then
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

revoke all on function public.remove_credit_payment(uuid, boolean, text, uuid) from public;
revoke all on function public.remove_credit_payment(uuid, boolean, text, uuid) from anon;
grant execute on function public.remove_credit_payment(uuid, boolean, text, uuid) to authenticated;

comment on function public.remove_credit_payment(uuid, boolean, text, uuid) is
  'Removes a whole linked credit payment, found from any of its rows: takes it '
  'off its instalments (credit_payment_unsettle), deletes its movements, '
  'soft-deletes its bank line and legs (deleted_by the caller) or all but the '
  'bank line when p_keep_bank_line, deletes their invoice allocations, and hands '
  'the bank line''s import fingerprint to p_hash_to_table/p_hash_to_id when '
  'named. All in one transaction; a closed month refuses all of it. Refusals: '
  'CREDIT_PAYMENT_NOT_LINKED, CREDIT_PAYMENT_HAS_NO_BANK_LINE, '
  'CREDIT_PAYMENT_HASH_TARGET, CREDIT_PAYMENT_INSTALMENT_UNKNOWN, and P0002 for '
  'a row that is not there. Returns {payment_id, removed_ids, kept_bank_line, '
  'instalments, restamped, reprice, ...}; the application reprices each revolving '
  'line in reprice. SECURITY DEFINER; asks administrator or owner, is_member() '
  'and has_company_access itself. 20261209090000.';

-- ── D. The catalogue ───────────────────────────────────────────────────────
do $$
declare
  v_fn  text;
  v_sig text;
  v_src text;
  v_cfg text[];
  v_def boolean;
  v_ret text;
  r     record;
begin
  -- The columns: uuid, nullable, each with its foreign key on delete set null,
  -- and each with its partial index.
  for r in select * from (values
      ('credit_payment_id',     'public.transactions'::regclass,        'transactions_credit_payment_idx'),
      ('credit_installment_id', 'public.credit_installments'::regclass, 'transactions_credit_installment_idx')
    ) v(col, target, idx)
  loop
    if (select format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull from pg_attribute a
         where a.attrelid = 'public.transactions'::regclass and a.attname = r.col and not a.attisdropped)
       is distinct from 'uuid false' then
      raise exception 'transactions.% is not a nullable uuid -- rolling back', r.col;
    end if;
    if (select count(*) from pg_constraint c
         where c.conrelid = 'public.transactions'::regclass and c.contype = 'f'
           and c.confrelid = r.target and c.confdeltype = 'n'
           and c.conkey = array[(select a.attnum from pg_attribute a
                                  where a.attrelid = 'public.transactions'::regclass and a.attname = r.col)]) <> 1 then
      raise exception 'transactions.% has no single foreign key to % that sets null on delete; a hard delete of the row it names would be blocked -- rolling back', r.col, r.target;
    end if;
    if not exists (select 1 from pg_indexes
                    where schemaname = 'public' and tablename = 'transactions' and indexname = r.idx
                      and indexdef like format('%%(%s)%%WHERE (%s IS NOT NULL)', r.col, r.col)) then
      raise exception 'the partial index % on transactions(%) is not there -- rolling back', r.idx, r.col;
    end if;
  end loop;

  -- The two functions: one each, the signature, the grants, definer, path.
  foreach v_fn in array array['credit_payment_unsettle', 'remove_credit_payment'] loop
    if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = v_fn) <> 1 then
      raise exception 'public.% is not exactly one function -- rolling back', v_fn;
    end if;
    v_sig := case v_fn when 'credit_payment_unsettle' then 'public.credit_payment_unsettle(uuid, uuid[])'
                       else 'public.remove_credit_payment(uuid, boolean, text, uuid)' end;
    if to_regprocedure(v_sig) is null then
      raise exception '% is not there by that signature -- rolling back', v_sig;
    end if;
    select p.prosecdef, p.proconfig, p.prosrc, format_type(p.prorettype, null)
      into v_def, v_cfg, v_src, v_ret
      from pg_proc p where p.oid = v_sig::regprocedure;
    if v_ret <> 'jsonb' then
      raise exception '% returns %, not jsonb -- rolling back', v_sig, v_ret;
    end if;
    if not v_def then
      raise exception '% is not security definer, so its writes meet the restrictive _hide_deleted and members_only policies -- rolling back', v_sig;
    end if;
    if not ('search_path=public, pg_temp' = any (coalesce(v_cfg, '{}'))) then
      raise exception '% has settings %, not search_path=public, pg_temp -- rolling back', v_sig, v_cfg;
    end if;
    if has_function_privilege('anon', v_sig, 'execute') then
      raise exception 'anon can call % -- rolling back', v_sig;
    end if;
    if exists (select 1 from pg_proc p,
                      aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                where p.oid = v_sig::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
      raise exception 'PUBLIC holds EXECUTE on % -- rolling back', v_sig;
    end if;
    if v_fn = 'credit_payment_unsettle' then
      if has_function_privilege('authenticated', v_sig, 'execute')
         or has_function_privilege('service_role', v_sig, 'execute') then
        raise exception '% is executable by authenticated or service_role; it asks nobody anything and must be reached only through the definer functions that do -- rolling back', v_sig;
      end if;
    elsif not has_function_privilege('authenticated', v_sig, 'execute') then
      raise exception 'authenticated cannot call % -- the dialog would fail -- rolling back', v_sig;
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
       and p.proname in ('credit_payment_unsettle', 'remove_credit_payment')
       and not (ro.rolsuper or ro.rolbypassrls)
  loop
    raise exception 'public.% neither is a superuser nor carries BYPASSRLS, so as definer it still meets the restrictive _hide_deleted policies -- rolling back', v_fn;
  end loop;

  -- The callable one: the role, membership and company access, before any row
  -- is read.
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
  if v_src !~ 'set deleted_at = now\(\),\s+deleted_by = auth\.uid\(\),\s+credit_installment_id = null\s+where t\.id = any \(v_rows\)' then
    raise exception 'public.remove_credit_payment does not clear credit_installment_id in the write that soft-deletes the rows, so deleting their instalment later would write a deleted row, in a month that may be closed since -- rolling back';
  end if;
  if v_src !~ 'if v_rows is null or not \(p_row = any \(v_rows\)\) then\s+raise exception ''Taj red ne postoji'
     or strpos(v_src, 'if v_rows is null or not (p_row = any (v_rows)) then') > strpos(v_src, 'public.credit_payment_unsettle(') then
    raise exception 'public.remove_credit_payment does not refuse, before any write, a row that left the payment while it waited for the lock -- rolling back';
  end if;
  if strpos(v_src, 'split_part(split_part(coalesce(l.note, ''''), '' | stavka izvoda: '', 1), '' | bank line: '', 1)') = 0
     or strpos(v_src, '~ ''^(Glavnica|Kamata|Principal|Interest) — .*#[0-9]+(\s|\||$)''') = 0
     or strpos(v_src, '''Glavnica — '' || c.name || '' (''') = 0 then
    raise exception 'public.remove_credit_payment does not read an instalment leg from FlowBase''s creditNote shape -- rolling back';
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

  -- The internal one: never below zero, paid only when covered, annuity only.
  select p.prosrc into v_src from pg_proc p where p.oid = 'public.credit_payment_unsettle(uuid, uuid[])'::regprocedure;
  if v_src !~ 'where t\.id = any \(p_rows\)' or v_src ~ 'where \(t\.id = p_payment or t\.credit_payment_id = p_payment\)\s+and t\.deleted_at is null;' then
    raise exception 'public.credit_payment_unsettle does not work on the rows its caller locked -- rolling back';
  end if;
  if (select count(*) from regexp_matches(v_src, 'order by l\.transaction_date desc, l\.created_at desc', 'g')) <> 2 then
    raise exception 'public.credit_payment_unsettle does not take the newest remaining leg as payer in both places it moves a stamp -- rolling back';
  end if;
  if v_src !~ 'where i\.transaction_id = any \(v_rows\)\s+and not \(i\.id = any \(v_seen\)\)' then
    raise exception 'public.credit_payment_unsettle leaves a stamp on a row of the payment where none of its legs paid -- rolling back';
  end if;
  if v_src !~ 'sum\(l\.amount\) as own' or v_src ~ 'amount_rsd|amount_eur|eur_rate' then
    raise exception 'public.credit_payment_unsettle does not take the legs'' own amount (the credit''s currency) off paid_amount, or reads a book column -- rolling back';
  end if;
  if v_src !~ 'greatest\(v_before - r\.own, 0\)' then
    raise exception 'public.credit_payment_unsettle can take an instalment below zero -- rolling back';
  end if;
  if v_src !~ 'v_after > 0 and v_after >= v_i\.total_amount - 0\.01' then
    raise exception 'public.credit_payment_unsettle does not ask that something is left and covers the total to the cent -- rolling back';
  end if;
  if v_src !~ 'update public\.credits\s+set status = ''active'', updated_at = now\(\)\s+where id = any \(v_open\)\s+and status = ''closed''\s+and kind = ''annuity'';' then
    raise exception 'public.credit_payment_unsettle does not reopen only a closed ANNUITY credit -- rolling back';
  end if;
  if v_src !~ 'delete\s+from\s+public\.credit_movements\M' then
    raise exception 'public.credit_payment_unsettle does not delete the movements of the payment -- rolling back';
  end if;
  if v_src ~ 'update public\.transactions' then
    raise exception 'public.credit_payment_unsettle writes transactions; it must leave the rows to its caller -- rolling back';
  end if;

  -- What the definer does NOT step past: the closed-period trigger.
  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = 'public.transactions'::regclass
                    and t.tgname = 'period_lock_transactions' and t.tgenabled <> 'D') then
    raise exception 'period_lock_transactions is not an enabled trigger on public.transactions -- rolling back';
  end if;
end $$;

-- ── E. As every person, on a row that is not there ─────────────────────────
--
-- Each call names an id no row carries, so each one raises and is rolled back;
-- nothing is written. An administrator or an owner must reach the "not there"
-- refusal; everybody else, and nobody, the role refusal. The internal function
-- is refused to `authenticated` by its grant.
do $$
declare
  back      text := current_user;
  r         record;
  v_state   text;
  v_msg     text;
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
    execute 'set local role authenticated';

    v_state := null; v_msg := null;
    begin
      perform public.remove_credit_payment(gen_random_uuid());
      v_state := 'none';
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    end;
    if r.role in ('administrator', 'owner') then
      if v_state is distinct from 'P0002' or v_msg not like 'Taj red ne postoji%' then
        execute format('set local role %I', back);
        raise exception 'as the % whose id is %, remove_credit_payment(<an id no row carries>) answered [%] %, not its "not there" refusal -- rolling back',
          r.role, r.id, coalesce(v_state, 'no error'), coalesce(v_msg, '');
      end if;
      n_admins := n_admins + 1;
    else
      if v_state is distinct from '42501' or v_msg is distinct from 'Samo administrator ili vlasnik može da obriše transakciju.' then
        execute format('set local role %I', back);
        raise exception 'as % (id %), remove_credit_payment answered [%] %, not the role refusal -- rolling back',
          coalesce(r.role, 'a caller with no profile'), coalesce(r.id::text, 'none'),
          coalesce(v_state, 'no error'), coalesce(v_msg, '');
      end if;
      n_others := n_others + 1;
    end if;

    v_state := null; v_msg := null;
    begin
      perform public.credit_payment_unsettle(gen_random_uuid(), array[gen_random_uuid()]);
      v_state := 'none';
    exception when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    end;
    execute format('set local role %I', back);
    if v_state is distinct from '42501' then
      raise exception 'as % (id %), credit_payment_unsettle answered [%] %, not permission denied -- rolling back',
        coalesce(r.role, 'a caller with no profile'), coalesce(r.id::text, 'none'),
        coalesce(v_state, 'no error'), coalesce(v_msg, '');
    end if;
  end loop;

  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);

  --    And as service_role, which Supabase grants every new function by
  --    default.
  v_state := null; v_msg := null;
  execute 'set local role service_role';
  begin
    perform public.credit_payment_unsettle(gen_random_uuid(), array[gen_random_uuid()]);
    v_state := 'none';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  execute format('set local role %I', back);
  if v_state is distinct from '42501' then
    raise exception 'as service_role, credit_payment_unsettle answered [%] %, not permission denied -- rolling back',
      coalesce(v_state, 'no error'), coalesce(v_msg, '');
  end if;

  if n_admins = 0 then
    raise notice 'section E, NOT EXERCISED for the bar: public.profiles holds no administrator or owner. Section D asks the body instead. % other caller(s) were refused.', n_others;
  else
    raise notice 'section E: % administrator(s)/owner(s) reached the "not there" refusal; % other caller(s), nobody included, were refused; the internal function was refused to every one and to service_role; nothing was written',
      n_admins, n_others;
  end if;
end $$;

commit;
