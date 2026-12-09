-- ============================================================================
-- Old credit payments learn their rows
-- (stare otplate kredita dobijaju veze)
--
-- WHAT THIS FILE CHANGES. Data only: `transactions.credit_payment_id` and
-- `transactions.credit_installment_id` (20261209090000) are filled in on old
-- credit-payment rows where exactly one payment fits. No table, column,
-- function, view, policy, trigger or gate is created or changed.
--
-- FlowBase's port of Mintflow's 20270122110000 (delivery 2, migration C, the
-- backfill). Migration A (20261209090000) made the two columns and
-- `remove_credit_payment`; migration B (20261209100000) made the delete
-- cascades use them, and the helpers `credit_payment_of` and
-- `credit_payment_instalment_unknown` (ruling P2). The app writes both links
-- on every new payment. This file links the payments written before that.
-- What differs from Mintflow:
--
--   * the note shape: a leg's note is `{Glavnica|Kamata} — {kredit} #n
--     (iznos)`, `Principal|Interest` before 2026-10-08, with the bank's
--     wording after ` | stavka izvoda: ` (before that day ` | bank line: `);
--     the fragment cuts and reads it exactly as
--     `credit_payment_instalment_unknown` does, and reads `Principal` as
--     `Glavnica` and `Interest` as `Kamata` when it compares two legs' labels;
--   * the currency: `credits.currency` is free text (default 'RSD'), and a
--     leg's currency is the credit's upper-cased and trimmed
--     (`checkCreditCurrency`, src/services/creditPayment.ts), so a leg is in
--     its credit's currency when `l.currency = upper(btrim(c.currency))`;
--   * the period-lock flag: in FlowBase the `period_lock` row of
--     `feature_flags` may be absent (the baseline carries no data, and
--     `enforce_period_lock` reads an absent row as ON). So it is not refused
--     up front: it is written as `false` for the one UPDATE, and put back as
--     FOUND -- deleted again when there was none.
--
-- ── WHAT A LINK IS ───────────────────────────────────────────────────────
--
-- A payment's id is its bank line's id. A payment typed in the dialog has no
-- bank line; its id is its first leg's id, and that leg points at itself. A
-- bank line never carries `credit_payment_id`; only its legs point at it.
-- `credit_installment_id` names the instalment a principal or interest row
-- paid; a revolving principal row pays none and stays null.
--
-- A row this file leaves null is removed by today's rule (the reset by stamp
-- of the delete cascades), exactly as before delivery 2. A wrong link would
-- remove the wrong rows, so a leg is linked only when exactly one payment
-- fits it, and everything else is left for the owner's list
-- (docs/superpowers/sql/2026-12-09-credit-payments-not-linked.sql).
--
-- ── THE RULES ────────────────────────────────────────────────────────────
--
-- A leg is a live row with type 'credit_payment' and pl_impact true; a bank
-- line is a row, live or deleted, with type 'credit_payment' and pl_impact
-- not true, and only a live one is ever linked to. Rows already linked (by
-- the new code, or by an earlier run of this file) are never touched and
-- never linked to: a linked leg is not read as one to link, and a linked
-- bank line stays among a leg's candidate lines but is never picked. Each
-- leg falls under exactly one of R1-R3:
--
--   R1  the leg has a batch, and a bank line, live or deleted, has its
--       batch, date, company and bank. Linked when that bank line is the
--       only one and it is live. A deleted line counts as a candidate, so
--       the orphan legs of a deleted line beside a live one stay null.
--   R2  any other leg with a bank line, live or deleted, of its company, bank
--       and date. A leg without a batch is linked to the bank line with its
--       date, company, bank, partner and statement number (two empty
--       partners or statement numbers are the same, as in statementDelete.ts),
--       when that is the only one, it is live, and it was written within 120
--       seconds of the leg. A deleted line with the key counts as a
--       candidate, as does a line written hours away, so neither can leave
--       one candidate standing. Two or more candidates leave the leg null in
--       R1 and R2 (ruling T4c: the instalment's stamp names only its LAST
--       payer, so it cannot say which payment a leg belongs to).
--   R3  a leg with no bank line, live or deleted, of its company, bank and
--       date, and no batch (a dialog payment). Legs group by company, bank
--       and date, a leg joining the group of the earlier leg when it was
--       written within 5 seconds of that group's first leg. A group is a
--       payment only when no other leg left unlinked by R1 and R2, of the
--       same company, was written within 60 seconds of it, and no two of its
--       legs are the same label (Glavnica, Kamata) on the same instalment
--       (two saves). Its anchor is its earliest leg (by created_at, then id)
--       and points at itself.
--   R4  instalment: a leg that reads as an instalment row -- the shape test
--       of `credit_payment_instalment_unknown`, copied, not paraphrased --
--       names the instalment of a credit of its company whose name, regex-
--       escaped, follows `Glavnica — ` or `Kamata — ` (or `Principal — `,
--       `Interest — `) and is followed immediately by ` #<installment_no>`
--       and a space, a bar, an opening bracket or the end. Exactly one such
--       instalment, or none is taken. A revolving principal row reads as no
--       instalment row and stays null.
--
-- Ruling P3 decides which instalments may take links: one where the amounts
-- of ALL live legs naming it, from any payment and linked or not, add up to
-- at most paid_amount + 0.01; or one whose paid_amount is 0 or null (marked
-- unpaid by hand -- a removal floors at 0, so it takes nothing off) when
-- every live leg naming it belongs to one candidate payment. An old
-- half-written payment must never be subtracted from money it never added.
--
-- An instalment link is set only on a leg in its credit's currency: a
-- removal subtracts the leg's own `amount` from paid_amount, which is kept
-- in the credit's currency -- never a book column (`amount_rsd`,
-- `amount_eur`).
--
-- Ruling P1 decides which payments are linked: one every one of whose
-- instalment-shaped legs got an instalment under R4, the currency rule and
-- P3, and that took every instalment-shaped leg whose candidate lines
-- include it. Otherwise none of its legs is linked (credit_payment_id stays
-- null too), because a removal must never skip an instalment it paid.
--
-- Ruling I1 keeps out one more: a payment whose bank line, or one of whose
-- rows, is the last-payer stamp of an instalment that holds money and that
-- none of its rows names. The stamp is the record that it paid that
-- instalment, without the amount; a removal would only move the stamp and
-- leave the instalment paid by nothing. Such a payment stays unlinked and
-- listed, and is removed by today's reset by stamp. A stamp on an instalment
-- that holds nothing (paid_amount 0 or null) keeps no payment out.
--
-- Order: instalment candidates (R4, P3's sums), then payments (R1-R3), then
-- P3's unpaid clause (it asks which payments name the instalment), P1 and
-- I1, and only then the one write.
--
-- ── THE SHARED FRAGMENT ──────────────────────────────────────────────────
--
-- Everything between the two SHARED FRAGMENT lines below is byte-identical
-- in the owner's dry run, docs/superpowers/sql/2026-12-09-credit-payment-
-- links-dry-run.sql, which he runs BEFORE the push: that is how the dry run's
-- counts are this file's counts. It reads the database and writes only
-- temporary tables (`_cpb_*`). Before migration A the two columns do not
-- exist; the fragment then reads nothing as linked.
--
-- ── THE PERIOD LOCK ──────────────────────────────────────────────────────
--
-- `period_lock_transactions` refuses any write to a row in a closed month,
-- whatever the column. Linking an old row changes no amount, date or
-- account, so the lock is switched off around the one UPDATE and put back as
-- it was FOUND: its row and value saved in a temporary table, restored from
-- it even when nothing matched -- the row deleted again when there was none
-- -- and checked before the commit.
--
-- ── SELF-CHECKS ──────────────────────────────────────────────────────────
--
-- Before the write: the copied shape test agrees with
-- `credit_payment_instalment_unknown` on every leg the fragment read. After
-- it: every decided link was written; no bank line has a credit_payment_id;
-- every leg linked here names a live payment, and every dialog anchor points
-- at itself; every row with an instalment link has a payment link; no
-- payment linked here fails `credit_payment_instalment_unknown` (P1), and
-- every instalment-shaped leg whose candidates include such a payment was
-- linked to it with its instalment (P1); no payment linked here is the
-- stamp of an instalment holding money that none of its rows is linked to
-- (I1); no link crosses companies; every instalment link set here is in the
-- credit's currency; every instalment linked here holds P3 on the linked
-- legs; the period-lock flag is as it was found.
-- ============================================================================

begin;

set local lock_timeout = '3s';

-- ── 0. What this file stands on ────────────────────────────────────────────
do $$
begin
  if (select count(*) from pg_attribute a
       where a.attrelid = 'public.transactions'::regclass
         and a.attname in ('credit_payment_id', 'credit_installment_id', 'import_batch_id') and not a.attisdropped) <> 3 then
    raise exception 'transactions.credit_payment_id, credit_installment_id or import_batch_id is missing; 20261209090000 has not been applied -- rolling back';
  end if;
  if to_regprocedure('public.credit_payment_instalment_unknown(uuid, uuid[])') is null then
    raise exception 'public.credit_payment_instalment_unknown(uuid, uuid[]) is missing; 20261209100000 has not been applied -- rolling back';
  end if;
  -- The fragment copies the function's shape test; the function must still
  -- read the same pattern, cut the note the same way, and skip the same
  -- revolving principal row.
  if position('''^(Glavnica|Kamata|Principal|Interest) — .*#[0-9]+(\s|\||$)''' in
              (select p.prosrc from pg_proc p
                where p.oid = 'public.credit_payment_instalment_unknown(uuid, uuid[])'::regprocedure)) = 0
     or position('split_part(split_part(coalesce(l.note, ''''), '' | stavka izvoda: '', 1), '' | bank line: '', 1)' in
              (select p.prosrc from pg_proc p
                where p.oid = 'public.credit_payment_instalment_unknown(uuid, uuid[])'::regprocedure)) = 0
     or position('''Glavnica — '' || c.name || '' (''' in
              (select p.prosrc from pg_proc p
                where p.oid = 'public.credit_payment_instalment_unknown(uuid, uuid[])'::regprocedure)) = 0 then
    raise exception 'credit_payment_instalment_unknown no longer reads the instalment-row pattern this file copies -- READ IT FIRST -- rolling back';
  end if;
  if (select count(*) from public.feature_flags where name = 'period_lock') > 1 then
    raise exception 'more than one period_lock feature flag row, so this migration cannot tell what to put back -- rolling back';
  end if;
end $$;

-- Nothing may write a payment, an instalment or a credit name between the
-- reading below and the write.
lock table public.transactions, public.credit_installments, public.credits in share mode;

-- >>> SHARED FRAGMENT BEGIN -- byte-identical in
--     supabase/migrations/20261209110000_stare_otplate_kredita_dobijaju_veze.sql
--     docs/superpowers/sql/2026-12-09-credit-payment-links-dry-run.sql
--     It reads the database and writes only temporary tables (_cpb_*).

-- F0. Rows already linked -- by the new code, or by an earlier run. Never
--     touched and never linked to: a linked leg is not read as a leg to
--     link, and a linked bank line stays among a leg's candidate lines (so
--     it can still make them ambiguous) but is never picked. Before
--     migration A (20261209090000) the two columns do not exist and nothing
--     is linked.
drop table if exists _cpb_linked;
create temporary table _cpb_linked (id uuid primary key, installment_id uuid);
do $cpb$
begin
  if exists (select 1 from pg_attribute a
              where a.attrelid = 'public.transactions'::regclass
                and a.attname = 'credit_payment_id' and not a.attisdropped) then
    execute 'insert into _cpb_linked (id, installment_id)
             select t.id, t.credit_installment_id
               from public.transactions t
              where t.deleted_at is null
                and (t.credit_payment_id is not null
                     or t.credit_installment_id is not null
                     or exists (select 1 from public.transactions l
                                 where l.credit_payment_id = t.id and l.deleted_at is null))';
  end if;
end $cpb$;

-- F1. Every live leg. `credit_note` is the note cut at the first
--     ' | stavka izvoda: ' and then at the first ' | bank line: ' (the
--     bank's own wording, typed after the creditNote part).
--     `instalment_shaped` is the shape test of ruling P2, copied from
--     credit_payment_instalment_unknown (20261209100000): the credit note
--     reads `Glavnica|Kamata|Principal|Interest — ... #n`, and is not a
--     revolving line's own principal row. `label` reads Principal as
--     Glavnica and Interest as Kamata (the labels before 2026-10-08).
drop table if exists _cpb_all_legs;
create temporary table _cpb_all_legs as
select l.id, l.company_id, l.bank_id, l.partner_id, l.transaction_date, l.statement_number,
       l.import_batch_id, l.created_at, l.amount, l.currency,
       n.credit_note,
       case substring(n.credit_note from '^(Glavnica|Kamata|Principal|Interest) — ')
            when 'Principal' then 'Glavnica'
            when 'Interest'  then 'Kamata'
            else substring(n.credit_note from '^(Glavnica|Kamata|Principal|Interest) — ') end as label,
       (split_part(split_part(coalesce(l.note, ''), ' | stavka izvoda: ', 1), ' | bank line: ', 1)
           ~ '^(Glavnica|Kamata|Principal|Interest) — .*#[0-9]+(\s|\||$)'
       and not exists (select 1 from public.credits c
                        where c.company_id = l.company_id
                          and c.kind = 'revolving'
                          and starts_with(split_part(split_part(coalesce(l.note, ''), ' | stavka izvoda: ', 1), ' | bank line: ', 1),
                                          'Glavnica — ' || c.name || ' ('))) as instalment_shaped,
       exists (select 1 from _cpb_linked k where k.id = l.id) as linked
  from public.transactions l
  cross join lateral (
    select split_part(split_part(coalesce(l.note, ''), ' | stavka izvoda: ', 1), ' | bank line: ', 1) as credit_note) n
 where l.type = 'credit_payment'
   and l.pl_impact is true
   and l.deleted_at is null;

-- F2. R4: every instalment a leg's note names -- a credit of the leg's
--     company, its name regex-escaped, then ` #n` and a boundary -- and
--     whether the leg is in the credit's currency (a removal subtracts the
--     leg's amount from paid_amount, which is in the credit's currency;
--     `credits.currency` is free text, a leg's is it upper-cased and
--     trimmed).
drop table if exists _cpb_named;
create temporary table _cpb_named as
select l.id as leg_id, i.id as installment_id,
       coalesce(l.currency = upper(btrim(c.currency)), false) as same_currency
  from _cpb_all_legs l
  join public.credits c on c.company_id = l.company_id
  join public.credit_installments i on i.credit_id = c.id
 where l.instalment_shaped
   and position(' #' || i.installment_no::text in l.credit_note) > 0
   and l.credit_note ~ ('^(Glavnica|Kamata|Principal|Interest) — '
                        || regexp_replace(c.name, '([^[:alnum:]])', '\\\1', 'g')
                        || ' #' || i.installment_no::text || '(\s|\||\(|$)');
create index on _cpb_named (leg_id);
create index on _cpb_named (installment_id);

-- F3. Ruling P3, per instalment some leg names. `sum_ok`: ALL live legs
--     naming it (by note, or already linked to it) add up to at most
--     paid_amount + 0.01. `unpaid`: paid_amount is 0 or null -- it holds P3
--     only when every leg naming it belongs to one payment, decided in F9.
drop table if exists _cpb_inst;
create temporary table _cpb_inst as
select i.id as installment_id,
       coalesce(i.paid_amount, 0) = 0 as unpaid,
       coalesce((select coalesce(sum(t.amount), 0)
                   from public.transactions t
                  where t.deleted_at is null
                    and t.id in (select n.leg_id from _cpb_named n where n.installment_id = i.id
                                 union
                                 select k.id from _cpb_linked k where k.installment_id = i.id))
                <= i.paid_amount + 0.01, false) as sum_ok
  from public.credit_installments i
 where exists (select 1 from _cpb_named n where n.installment_id = i.id);

-- F4. Every credit bank line, live or deleted. A deleted one, or one already
--     linked, is never linked to, but it still makes a leg's candidates
--     ambiguous (R1 and R2), and a deleted one keeps a leg beside it out of
--     R3: an orphan of a deleted line looks like this.
drop table if exists _cpb_lines;
create temporary table _cpb_lines as
select b.id, b.company_id, b.bank_id, b.partner_id, b.transaction_date, b.statement_number,
       b.import_batch_id, b.created_at,
       b.deleted_at is null as live,
       exists (select 1 from _cpb_linked k where k.id = b.id) as linked
  from public.transactions b
 where b.type = 'credit_payment'
   and b.pl_impact is not true;
create index on _cpb_lines (company_id, transaction_date);

-- F5. Every leg not yet linked, with its R4 instalment (exactly one, or
--     null), whether it is in that credit's currency, and its candidate bank
--     lines, live or deleted: R1 the lines of its batch, day, company and
--     bank; R2 the lines of its day, company, bank, partner and statement
--     number, written at any time (the 120 seconds are checked in F6, on
--     the only candidate, so a far line still makes the leg ambiguous).
drop table if exists _cpb_legs;
create temporary table _cpb_legs as
select l.*,
       (select count(*) from _cpb_named n where n.leg_id = l.id) as r4_matches,
       (select min(n.installment_id::text)::uuid from _cpb_named n where n.leg_id = l.id
        having count(*) = 1) as r4_installment,
       coalesce((select bool_and(n.same_currency) from _cpb_named n where n.leg_id = l.id
                 having count(*) = 1), false) as r4_same_currency,
       array(select b.id from _cpb_lines b
              where b.import_batch_id = l.import_batch_id
                and b.transaction_date = l.transaction_date
                and b.company_id = l.company_id
                and b.bank_id = l.bank_id
              order by b.id) as r1_lines,
       array(select b.id from _cpb_lines b
              where l.import_batch_id is null
                and b.transaction_date = l.transaction_date
                and b.company_id = l.company_id
                and b.bank_id = l.bank_id
                and b.partner_id is not distinct from l.partner_id
                and b.statement_number is not distinct from l.statement_number
              order by b.id) as r2_lines,
       exists (select 1 from _cpb_lines b
                where b.company_id = l.company_id
                  and b.transaction_date = l.transaction_date
                  and b.bank_id is not distinct from l.bank_id) as near_line
  from _cpb_all_legs l
 where not l.linked;
create index on _cpb_legs (id);
create index on _cpb_legs (company_id, created_at);

-- F6. R1 and R2: the rule each leg falls under, its candidate lines, and its
--     bank line: the only candidate, when that one is live and, in R2, was
--     written within 120 seconds of the leg (a null created_at fails). Two
--     or more candidates leave it null (ruling T4c: the instalment's stamp
--     names only the last payer and cannot decide). A bank line that is
--     already a linked payment takes no old leg.
drop table if exists _cpb_pick;
create temporary table _cpb_pick as
select l.id as leg_id,
       case when cardinality(l.r1_lines) > 0 then 'R1'
            when l.near_line then 'R2'
            else 'R3' end as rule,
       c.lines,
       case when cardinality(c.lines) = 1
             and (select b.live from _cpb_lines b where b.id = c.lines[1])
             and (cardinality(l.r1_lines) > 0
                  or (select coalesce(abs(extract(epoch from l.created_at - b.created_at)) <= 120, false)
                        from _cpb_lines b where b.id = c.lines[1]))
            then c.lines[1]
       end as line_id
  from _cpb_legs l
  cross join lateral (
    select case when cardinality(l.r1_lines) > 0 then l.r1_lines else l.r2_lines end as lines) c;
create index on _cpb_pick (leg_id);

update _cpb_pick p
   set line_id = null
 where exists (select 1 from _cpb_lines b where b.id = p.line_id and b.linked);

-- F7. R3: dialog legs grouped by company, bank and date, a leg joining its
--     predecessor's group when written within 5 seconds of that group's
--     first leg. The group's id is its first leg (by created_at, then id).
--     A leg that carries a batch came from an import, and is never taken.
drop table if exists _cpb_r3;
create temporary table _cpb_r3 as
with recursive pool as (
  select l.id, l.company_id, l.bank_id, l.transaction_date, l.created_at,
         row_number() over (partition by l.company_id, l.bank_id, l.transaction_date
                            order by l.created_at, l.id) as rn
    from _cpb_legs l
    join _cpb_pick p on p.leg_id = l.id
   where p.rule = 'R3'
     and l.import_batch_id is null
), grp as (
  select p.company_id, p.bank_id, p.transaction_date, p.rn, p.id,
         p.created_at as first_at, p.id as group_id
    from pool p
   where p.rn = 1
  union all
  select p.company_id, p.bank_id, p.transaction_date, p.rn, p.id,
         case when p.created_at <= g.first_at + interval '5 seconds' then g.first_at else p.created_at end,
         case when p.created_at <= g.first_at + interval '5 seconds' then g.group_id else p.id end
    from grp g
    join pool p on p.company_id is not distinct from g.company_id
               and p.bank_id is not distinct from g.bank_id
               and p.transaction_date = g.transaction_date
               and p.rn = g.rn + 1
)
select g.id as leg_id, g.group_id from grp g;
create index on _cpb_r3 (group_id);
create index on _cpb_r3 (leg_id);

-- F8. A group is a payment only when no other leg left unlinked by R1 and
--     R2, of its company, was written within 60 seconds of it, and no two of
--     its legs are the same label on the same instalment.
drop table if exists _cpb_r3_ok;
create temporary table _cpb_r3_ok as
select gr.group_id
  from (select g.group_id, l.company_id, min(l.created_at) as first_at, max(l.created_at) as last_at
          from _cpb_r3 g
          join _cpb_legs l on l.id = g.leg_id
         group by g.group_id, l.company_id) gr
 where not exists (select 1
                     from _cpb_legs o
                     join _cpb_pick p on p.leg_id = o.id
                    where o.company_id = gr.company_id
                      and p.line_id is null
                      and not exists (select 1 from _cpb_r3 m where m.leg_id = o.id and m.group_id = gr.group_id)
                      and o.created_at between gr.first_at - interval '60 seconds'
                                           and gr.last_at + interval '60 seconds')
   and not exists (select 1
                     from _cpb_r3 a
                     join _cpb_legs la on la.id = a.leg_id
                     join _cpb_r3 b on b.group_id = a.group_id and b.leg_id <> a.leg_id
                     join _cpb_legs lb on lb.id = b.leg_id
                    where a.group_id = gr.group_id
                      and la.r4_installment = lb.r4_installment
                      and la.label = lb.label);

-- F9. Ruling P3's unpaid clause, then ruling P1. An instalment holds P3
--     when its legs add up to no more than it received, or when it is
--     unpaid and every live leg naming it belongs to one candidate payment.
--     A payment is linked only when
--       * every one of its instalment-shaped legs has an R4 instalment, in
--         that credit's currency, that holds P3;
--       * every instalment-shaped leg whose candidate lines include it was
--         taken by it -- a leg that might be its own and stays unlinked
--         keeps it unlinked too; and
--       * it is not the last-payer stamp -- by its bank line, or by one of
--         its own rows -- of an instalment that holds money (paid_amount
--         above 0) and that none of its rows names (ruling I1). Such a stamp
--         says the payment paid that instalment, but not how much: an import
--         whose rows for it failed, or a row whose note was edited out of
--         the creditNote shape. Removing the payment would take nothing off
--         it and leave it paid by money that is gone, so the payment stays
--         unlinked, is removed by today's reset by stamp, and is on the
--         owner's list. A stamp on an instalment that holds nothing keeps no
--         payment out.
--     The decided links, one row per leg.
drop table if exists _cpb_link;
create temporary table _cpb_link as
with pre as (
  select p.leg_id, p.rule, p.line_id as payment_id
    from _cpb_pick p
   where p.line_id is not null
  union all
  select g.leg_id, 'R3', g.group_id
    from _cpb_r3 g
    join _cpb_r3_ok k on k.group_id = g.group_id
), naming as (
  select n.leg_id, n.installment_id from _cpb_named n
  union
  select k.id, k.installment_id from _cpb_linked k where k.installment_id is not null
), p3 as (
  select s.installment_id
    from _cpb_inst s
   where s.sum_ok
      or (s.unpaid
          and (select count(*) = count(q.payment_id) and count(distinct q.payment_id) = 1
                 from naming n
                 left join pre q on q.leg_id = n.leg_id
                where n.installment_id = s.installment_id))
), stamp_only as (
  select distinct q.payment_id
    from pre q
    join public.credit_installments si
      on si.transaction_id = q.payment_id
      or si.transaction_id = q.leg_id
   where coalesce(si.paid_amount, 0) > 0
     and not exists (select 1
                       from pre q2
                       join _cpb_legs l2 on l2.id = q2.leg_id
                      where q2.payment_id = q.payment_id
                        and l2.r4_installment = si.id)
)
select pr.leg_id as id, pr.payment_id,
       case when l.instalment_shaped then l.r4_installment end as installment_id,
       pr.rule
  from pre pr
  join _cpb_legs l on l.id = pr.leg_id
 where not exists (select 1
                     from pre q
                     join _cpb_legs ql on ql.id = q.leg_id
                    where q.payment_id = pr.payment_id
                      and ql.instalment_shaped
                      and (ql.r4_installment is null
                           or not ql.r4_same_currency
                           or ql.r4_installment not in (select p3.installment_id from p3)))
   and not exists (select 1
                     from _cpb_pick pk
                     join _cpb_legs kl on kl.id = pk.leg_id
                    where kl.instalment_shaped
                      and pr.payment_id = any (pk.lines)
                      and not exists (select 1 from pre q
                                       where q.leg_id = pk.leg_id and q.payment_id = pr.payment_id))
   and not exists (select 1 from stamp_only so where so.payment_id = pr.payment_id);

-- F10. One row per rule. R1-R3: legs linked, payments, legs of that rule
--      left unlinked. R4: legs given an instalment, the payments they belong
--      to, instalment-shaped legs left without one.
drop table if exists _cpb_summary;
create temporary table _cpb_summary as
select r.rule,
       (select count(*) from _cpb_link k where k.rule = r.rule)::int as legs_linked,
       (select count(distinct k.payment_id) from _cpb_link k where k.rule = r.rule)::int as payments,
       ((select count(*) from _cpb_pick p where p.rule = r.rule)
        - (select count(*) from _cpb_link k where k.rule = r.rule))::int as left_unlinked
  from (values ('R1'), ('R2'), ('R3')) r(rule)
union all
select 'R4',
       (select count(*) from _cpb_link k where k.installment_id is not null)::int,
       (select count(distinct k.payment_id) from _cpb_link k where k.installment_id is not null)::int,
       ((select count(*) from _cpb_legs l where l.instalment_shaped)
        - (select count(*) from _cpb_link k where k.installment_id is not null))::int;

-- <<< SHARED FRAGMENT END

-- ── A. The copied shape test reads every leg as the P2 function does ──────
do $$
declare
  n int;
begin
  -- Every leg the fragment read as unlinked has no instalment link, so the
  -- function answers exactly its shape test for it.
  select count(*) into n
    from _cpb_legs l
   where l.instalment_shaped is distinct from public.credit_payment_instalment_unknown(l.id, array[l.id]);
  if n > 0 then
    raise exception '% leg(s) read differently by this file''s copy of the instalment-row test and by credit_payment_instalment_unknown -- rolling back', n;
  end if;
end $$;

-- ── B. The write, with the period lock off for it alone ────────────────────
--
-- The flag row as found: absent (enforce_period_lock reads that as ON), or
-- its value. Written as false for the one UPDATE, then put back as found.
drop table if exists _cpb_period_lock_before;
create temporary table _cpb_period_lock_before as
  select exists (select 1 from public.feature_flags where name = 'period_lock') as had_row,
         (select enabled from public.feature_flags where name = 'period_lock') as enabled;

insert into public.feature_flags (name, enabled) values ('period_lock', false)
on conflict (name) do update set enabled = false;

do $$
declare
  n_written int;
  n_decided int;
begin
  update public.transactions t
     set credit_payment_id     = k.payment_id,
         credit_installment_id = k.installment_id
    from _cpb_link k
   where t.id = k.id
     and t.deleted_at is null
     and t.credit_payment_id is null
     and t.credit_installment_id is null;
  get diagnostics n_written = row_count;
  select count(*) into n_decided from _cpb_link;
  if n_written <> n_decided then
    raise exception 'decided % link(s) and wrote % -- rolling back', n_decided, n_written;
  end if;
  if (select f.enabled from public.feature_flags f where f.name = 'period_lock') is distinct from false then
    raise exception 'the period_lock flag changed while this backfill ran -- rolling back';
  end if;
end $$;

update public.feature_flags
   set enabled = (select b.enabled from _cpb_period_lock_before b)
 where name = 'period_lock'
   and (select b.had_row from _cpb_period_lock_before b);
delete from public.feature_flags
 where name = 'period_lock'
   and not (select b.had_row from _cpb_period_lock_before b);

do $$
declare
  r record;
begin
  for r in select s.rule, s.legs_linked, s.payments, s.left_unlinked from _cpb_summary s order by s.rule loop
    raise notice '%: % leg(s) linked, % payment(s), % left unlinked', r.rule, r.legs_linked, r.payments, r.left_unlinked;
  end loop;
end $$;

-- ── C. Self-checks ─────────────────────────────────────────────────────────
do $$
declare
  n int;
  r record;
begin
  -- Every decided link is on its row.
  select count(*) into n
    from _cpb_link k
    left join public.transactions t
      on t.id = k.id
     and t.credit_payment_id = k.payment_id
     and t.credit_installment_id is not distinct from k.installment_id
   where t.id is null;
  if n > 0 then
    raise exception '% decided link(s) are not on their row -- rolling back', n;
  end if;

  -- No bank line has a credit_payment_id.
  select count(*) into n
    from public.transactions t
   where t.credit_payment_id is not null
     and t.pl_impact is not true;
  if n > 0 then
    raise exception '% bank line(s) carry a credit_payment_id -- rolling back', n;
  end if;

  -- Every leg linked here names a live payment: a live bank line, or a
  -- dialog anchor that points at itself.
  select count(*) into n
    from _cpb_link k
   where not exists (select 1 from public.transactions p
                      where p.id = k.payment_id
                        and p.deleted_at is null
                        and (p.pl_impact is not true or p.credit_payment_id = p.id));
  if n > 0 then
    raise exception '% leg(s) linked to a payment that is not a live bank line or a self-pointing anchor -- rolling back', n;
  end if;

  -- Every row with an instalment link has a payment link.
  select count(*) into n
    from public.transactions t
   where t.credit_installment_id is not null
     and t.credit_payment_id is null;
  if n > 0 then
    raise exception '% row(s) carry an instalment link without a payment link -- rolling back', n;
  end if;

  -- Ruling P1: no payment linked here has an instalment row without its
  -- instalment link.
  for r in select distinct k.payment_id from _cpb_link k loop
    if public.credit_payment_instalment_unknown(
         r.payment_id,
         array(select t.id from public.transactions t
                where (t.id = r.payment_id or t.credit_payment_id = r.payment_id)
                  and t.deleted_at is null)) then
      raise exception 'payment % was linked with an instalment row that has no instalment link (ruling P1) -- rolling back', r.payment_id;
    end if;
  end loop;

  -- Ruling P1, on every leg that might have been a linked payment's own:
  -- each instalment-shaped leg whose candidate lines include a payment
  -- linked here is linked to that payment, with its instalment.
  select count(*) into n
    from _cpb_pick pk
    join _cpb_legs kl on kl.id = pk.leg_id
    join (select distinct k.payment_id from _cpb_link k) lp on lp.payment_id = any (pk.lines)
    join public.transactions t on t.id = pk.leg_id
   where kl.instalment_shaped
     and (t.credit_payment_id is distinct from lp.payment_id or t.credit_installment_id is null);
  if n > 0 then
    raise exception '% instalment row(s) that fit a payment linked here were left out of it (ruling P1) -- rolling back', n;
  end if;

  -- Ruling I1, on what is now linked: no payment linked here is the
  -- last-payer stamp, by its bank line or by one of its rows, of an
  -- instalment that holds money and that none of its rows is linked to.
  select count(*) into n
    from (select distinct k.payment_id from _cpb_link k) lp
    join public.credit_installments i
      on coalesce(i.paid_amount, 0) > 0
     and i.transaction_id in (select t.id from public.transactions t
                               where (t.id = lp.payment_id or t.credit_payment_id = lp.payment_id)
                                 and t.deleted_at is null)
   where not exists (select 1 from public.transactions t
                      where (t.id = lp.payment_id or t.credit_payment_id = lp.payment_id)
                        and t.deleted_at is null
                        and t.credit_installment_id = i.id);
  if n > 0 then
    raise exception '% instalment(s) holding money name a payment linked here as their payer, but none of its rows is linked to them (ruling I1): removing it would leave them paid by nothing -- rolling back', n;
  end if;

  -- No link crosses companies: a leg's payment row and its instalment's
  -- credit are in the leg's company.
  select count(*) into n
    from public.transactions t
   where (t.credit_payment_id is not null
          and (select p.company_id from public.transactions p where p.id = t.credit_payment_id)
              is distinct from t.company_id)
      or (t.credit_installment_id is not null
          and (select c.company_id from public.credit_installments i
                 join public.credits c on c.id = i.credit_id
                where i.id = t.credit_installment_id)
              is distinct from t.company_id);
  if n > 0 then
    raise exception '% row(s) linked to a payment or an instalment of another company -- rolling back', n;
  end if;

  -- An instalment link set here is in the credit's currency (the credit's
  -- free-text currency upper-cased and trimmed, as the app writes the leg's).
  select count(*) into n
    from _cpb_link k
    join public.transactions t on t.id = k.id
    join public.credit_installments i on i.id = k.installment_id
    join public.credits c on c.id = i.credit_id
   where t.currency is distinct from upper(btrim(c.currency));
  if n > 0 then
    raise exception '% leg(s) linked to an instalment of a credit in another currency -- rolling back', n;
  end if;

  -- Ruling P3's unpaid clause, on what is now linked: an unpaid instalment
  -- that got a link here is paid by the legs of one payment only.
  select count(*) into n
    from public.credit_installments i
   where i.id in (select k.installment_id from _cpb_link k where k.installment_id is not null)
     and coalesce(i.paid_amount, 0) = 0
     and (select count(distinct t.credit_payment_id) from public.transactions t
           where t.credit_installment_id = i.id and t.deleted_at is null) > 1;
  if n > 0 then
    raise exception '% unpaid instalment(s) were linked to legs of more than one payment (ruling P3) -- rolling back', n;
  end if;

  -- Ruling P3, on what is now linked: every instalment that got a link here
  -- was unpaid, or its linked legs add up to at most what it received.
  select count(*) into n
    from public.credit_installments i
   where i.id in (select k.installment_id from _cpb_link k where k.installment_id is not null)
     and coalesce(i.paid_amount, 0) <> 0
     and (select coalesce(sum(t.amount), 0) from public.transactions t
           where t.credit_installment_id = i.id and t.deleted_at is null) > i.paid_amount + 0.01;
  if n > 0 then
    raise exception '% instalment(s) were linked to legs adding up to more than they received (ruling P3) -- rolling back', n;
  end if;

  -- The period lock is as it was found: its row there or not, and its value.
  if exists (select 1 from public.feature_flags f where f.name = 'period_lock')
     is distinct from (select b.had_row from _cpb_period_lock_before b)
     or (select f.enabled from public.feature_flags f where f.name = 'period_lock')
     is distinct from (select b.enabled from _cpb_period_lock_before b) then
    raise exception 'period_lock was not restored to the way it was found -- rolling back';
  end if;
end $$;

drop table _cpb_linked, _cpb_all_legs, _cpb_named, _cpb_inst, _cpb_lines, _cpb_legs, _cpb_pick,
           _cpb_r3, _cpb_r3_ok, _cpb_link, _cpb_summary, _cpb_period_lock_before;

commit;
