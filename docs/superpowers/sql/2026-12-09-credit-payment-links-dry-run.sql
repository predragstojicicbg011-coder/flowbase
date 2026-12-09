-- ============================================================================
-- Veze otplata kredita: probno izvršavanje. Pokrenuti PRE `db push`.
--
-- ŠTA POKAZUJE. Koliko starih redova otplate kredita bi dopuna
-- (supabase/migrations/20261209110000_stare_otplate_kredita_dobijaju_veze.sql)
-- povezala, jedan red po pravilu:
--
--   rule           R1 redovi sa uvozom čija stavka izvoda ima isti uvoz
--                  (otplate iz izvoda i iz grupnog uvoza), R2 ostali redovi
--                  sa stavkom izvoda istog dana (stariji izvodi, otplata
--                  uneta na proknjiženu stavku), R3 redovi bez stavke izvoda
--                  (otplate unete u dijalogu), R4 rata koju je svaki red
--                  glavnice ili kamate platio
--   legs_linked    redovi glavnice i kamate koji bi bili povezani
--                  (R4: redovi koji bi dobili svoju ratu)
--   payments       otplate kojima ti redovi pripadaju
--   left_unlinked  redovi tog pravila koji ostaju nepovezani; posle push-a
--                  su na spisku iz
--                  docs/superpowers/sql/2026-12-09-credit-payments-not-linked.sql
--                  (R4: redovi glavnice i kamate rate koji ostaju bez nje)
--
-- NIŠTA NE MENJA. Samo čita; ono što izračuna upisuje u privremene tabele
-- (`_cpb_*`) ove sesije, koje nestaju kad se sesija završi. Njegovi redovi
-- `drop table` i `create table` brišu i prave samo te privremene tabele
-- `_cpb_*`; podatke ne menja.
-- Sve između dve linije SHARED FRAGMENT je bajt po bajt isto kao u dopuni,
-- pa su ovo brojevi same dopune. Radi i pre push-a (kad kolone veza još ne
-- postoje) i posle njega (kad se već povezani redovi preskaču).
-- ============================================================================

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

select s.rule, s.legs_linked, s.payments, s.left_unlinked
  from _cpb_summary s
 order by s.rule;
