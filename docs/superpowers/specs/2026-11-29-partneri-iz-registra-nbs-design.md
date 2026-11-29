# Partneri iz registra NBS — dizajn (kratak)

Datum: 2026-11-29. Vlasnik: Predrag. Odobreno u razgovoru („Za sve ostalo se slažem, ali bih voleo da imam
bulk opciju za sve partnere“). Gradi se u FlowBase-u, prelazi u MCFlow spajanjem. Nezavisno od SEF arhive.

## Zašto
1. U otvorenom izvodu nema dodavanja partnera: pri čuvanju se pravi partner samo sa imenom (bez PIB-a i
   računa). U Uvozu izvoda dugme postoji samo kad naziv ne liči ni na jednog partnera.
2. Većina partnera ima jedan račun, pa prepoznavanje uplata po računu promašuje. Javni Jedinstveni registar
   računa NBS ima sve dinarske račune; funkcija `lookup-pib` ga već čita za jedan matični broj.

## Odluke
- **Dodaj novog partnera** uvek postoji u izboru partnera na redu otvorenog izvoda i u Uvozu izvoda. Otvara
  postojeći `PartnerDialog`, popunjen nazivom i brojem računa iz transakcije. Ako registar dozvoljava pretragu po
  broju računa (ili PIB-u), odmah se popunjavaju naziv, PIB, MB, adresa i svi računi; inače radi kao danas, po MB.
  Novi partner se vezuje za taj red.
- **Preuzmi račune iz registra NBS** — jedno dugme za SVE partnere (bulk), samo administrator, na stranici
  Partneri. Za svakog partnera sa MB (ili PIB-om, ako registar to podržava) čita registar, dodaje samo račune
  koji nedostaju (poređenje u obliku 3-13-2), ne briše, ne menja postojeće i ne dira glavni račun. Radi u
  delovima dok je ekran otvoren, sa napretkom, može da se zaustavi i ponovo pokrene. Na kraju: koliko je računa
  dodato i kod koliko partnera; spisak partnera bez MB/PIB-a i onih koje registar ne poznaje.
- Bez migracije: računi se upisuju pravima prijavljenog korisnika, kao i danas iz Uvoza izvoda. Registar
  daje samo dinarske račune.

## Pristupi
- **Pregledač vodi petlju, funkcija `lookup-pib` čita registar (izabrano):** nema nove tabele ni migracije, pa
  nema sudara sa migracijama SEF arhive; ponovno pokretanje samo ponovo proveri i doda ono što fali.
- Nova funkcija koja sama prolazi kroz sve partnere i piše service ključem: odbačeno, traži stanje prolaza u
  bazi (migracija) i daje funkciji pravo pisanja koje joj ne treba.

## Prepušteno izvođaču
Tačne rečenice (srpski, latinica, „vi“, `docs/recnik.md`), razmak između upita registru (ne brže od jednog u
sekundi), veličina dela, raspored testova. Redosled za vlasnika: (ako se `lookup-pib` menja) functions deploy
`lookup-pib` → git push.
