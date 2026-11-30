-- Nova vrsta prihoda: 'Građevinske situacije - Faktoring'.
--
-- Situacije naplaćene preko faktoringa: faktoring agencija uplaćuje iznos
-- fakture umanjen za naknadu, kupac po dospeću plaća nama, a mi taj iznos
-- vraćamo agenciji.
--
-- Spisak vrsta prihoda je u src/services/revenueStreams.ts (REVENUE_STREAMS) i
-- baza dozvoljava tačno njega: CHECK na transactions i invoices iz
-- 20261008170000_projects.sql. Ovde se oba CHECK-a menjaju istim spiskom plus
-- nova vrednost. Postojeći redovi se ne diraju.

begin;

alter table public.transactions drop constraint if exists transactions_revenue_stream_check;
alter table public.transactions add constraint transactions_revenue_stream_check
  check (revenue_stream is null or revenue_stream = any (array['Građevinske situacije'::text, 'Građevinske situacije - Faktoring'::text, 'Zakup'::text, 'Povraćaj PDV-a'::text, 'Prihod od kamata'::text, 'Krediti'::text, 'Ostalo'::text]));

alter table public.invoices drop constraint if exists invoices_revenue_stream_check;
alter table public.invoices add constraint invoices_revenue_stream_check
  check (revenue_stream is null or revenue_stream = any (array['Građevinske situacije'::text, 'Građevinske situacije - Faktoring'::text, 'Zakup'::text, 'Povraćaj PDV-a'::text, 'Prihod od kamata'::text, 'Krediti'::text, 'Ostalo'::text]));

do $$
declare
  v_t text;
begin
  foreach v_t in array array['transactions', 'invoices'] loop
    if not exists (select 1 from pg_constraint
                    where conrelid = format('public.%I', v_t)::regclass
                      and conname = v_t || '_revenue_stream_check'
                      and pg_get_constraintdef(oid) like '%Građevinske situacije - Faktoring%'
                      and pg_get_constraintdef(oid) like '%Krediti%') then
      raise exception '%_revenue_stream_check does not allow the factoring stream -- rolling back', v_t;
    end if;
  end loop;
end $$;

commit;
