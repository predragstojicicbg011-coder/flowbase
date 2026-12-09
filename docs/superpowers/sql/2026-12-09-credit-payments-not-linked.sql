-- ============================================================================
-- Nepovezane otplate kredita. Pokrenuti POSLE `db push`.
--
-- ŠTA POKAZUJE. Svaki neobrisani red glavnice ili kamate otplate kredita koji
-- dopuna
-- (supabase/migrations/20261209110000_stare_otplate_kredita_dobijaju_veze.sql)
-- nije povezala sa otplatom, i svaki red glavnice ili kamate rate koji ne zna
-- svoju ratu. Brisanje takvog reda radi kao i ranije: po poslednjem platiocu
-- upisanom na rati, a ne po iznosu same otplate. Red je ovde iz jednog od
-- ovih razloga (spisak ne kaže kog):
--
--   * nijedna otplata mu sigurno ne odgovara: više stavki izvoda njegovog
--     dana (neobrisanih ili obrisanih) moglo bi da bude njegova, jedina je
--     upisana minutima od njega, stavka izvoda njegovog uvoza ne postoji, ili
--     bi drugo čuvanje u istom minutu moglo da bude njegovo;
--   * jedna otplata odgovara, ali red te otplate navodi ratu sa kojom ne može
--     da se poveže (kredit preimenovan u međuvremenu, dva kredita istog
--     imena, red u drugoj valuti od kredita, redovi koji zajedno prelaze ono
--     što je rata primila, rata označena kao neplaćena koju navode dve
--     otplate), ili drugi red koji može da bude njen nije povezan sa njom;
--   * jedna otplata odgovara, ali je njena stavka izvoda, ili jedan od
--     njenih redova, poslednji platilac rate koja drži novac, a nijedan njen
--     red tu ratu ne navodi (uvoz čiji redovi za tu ratu nisu upisani, ili
--     napomena ručno izmenjena). Ne zna se koliko je tu platila, pa bi
--     skidanje otplate sa njenih rata ostavilo tu ratu plaćenom novcem kog
--     više nema; njeno brisanje vraća tu ratu po poslednjem platiocu, kao
--     ranije;
--   * proknjižen je posle dopune, iz kartice aplikacije otvorene pre
--     objavljivanja i neosvežene.
--
-- Po jedan red, po firmi i datumu:
--
--   firma, datum, banka, broj izvoda,
--   vrsta    Glavnica ili Kamata, kako napomena kaže (Principal ili Interest
--            u napomenama pre 08.10.2026; credit_payment kad napomena ne
--            kaže ni jedno),
--   iznos, valuta, napomena.
--
-- NIŠTA NE MENJA. Jedan SELECT.
-- ============================================================================

select co.name                                                   as firma,
       t.transaction_date                                        as datum,
       b.name                                                    as banka,
       t.statement_number                                        as broj_izvoda,
       coalesce(substring(split_part(split_part(coalesce(t.note, ''), ' | stavka izvoda: ', 1), ' | bank line: ', 1)
                          from '^(Glavnica|Kamata|Principal|Interest) — '), t.type) as vrsta,
       t.amount                                                  as iznos,
       t.currency                                                as valuta,
       t.note                                                    as napomena
  from public.transactions t
  left join public.companies co on co.id = t.company_id
  left join public.banks b on b.id = t.bank_id
 where t.type = 'credit_payment'
   and t.pl_impact is true
   and t.deleted_at is null
   and (t.credit_payment_id is null
        -- red rate bez svoje rate: provera iz pravila P2
        or public.credit_payment_instalment_unknown(t.id, array[t.id]))
 order by co.name, t.transaction_date, b.name, t.statement_number, t.created_at, t.id;
