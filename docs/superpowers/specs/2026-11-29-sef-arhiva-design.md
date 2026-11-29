# SEF arhiva pre početka knjiga — dizajn

Datum: 2026-11-29. Vlasnik: Predrag. Gradi se u FlowBase-u, prelazi u MCFlow spajanjem.

## Zašto
MCFlow knjige počinju 01.11.2026. Ko gleda karticu partnera treba da vidi i sve fakture sa SEF-a iz
ove godine pre tog datuma, iako one nisu u početnom stanju. Fakture koje JESU u početnom stanju treba da
dobiju svoj PDF sa SEF-a. A SEF sanduče ubuduće ne sme da nudi za knjiženje stare fakture, ali ni da sakrije
staru fakturu koja je stvarna obaveza, a nije u knjigama.

## Odluke vlasnika (2026-11-29)
1. Arhiva obuhvata **i ulazne i izlazne** fakture.
2. Pravilo za sanduče: **ništa ne nestaje samo od sebe** ako nije povezano sa početnim stanjem. Faktura sa
   prometom pre početka knjiga dobija oznaku i može da se **zanemari** (pojedinačno ili sve odjednom iz
   zaglavlja). Zanemarena faktura ne utiče ni na šta i može da se vrati.
3. PDF fakture iz arhive koja nije u početnom stanju preuzima se **tek na klik**. Fakture povezane sa
   početnim stanjem dobijaju PDF odmah.
4. U početno stanje ulaze i **kupci** (nenaplaćene izlazne fakture). Prepoznavanje i PDF važe i za njih.
   Unos tih faktura je zaseban korak (vlasnik šalje spisak, kao za dobavljače); ovaj dizajn radi i bez njih.
Iz ranijeg razgovora: fakture iz prethodnih godina ostaju bez PDF-a; arhiva prikazuje SEF status (odobrena,
odbijena, stornirana, otkazana…).

## Ciljevi, ne-ciljevi, anti-ciljevi
- Cilj: na kartici partnera, ispod salda, odeljak „Fakture sa SEF-a pre 01.11.2026 (ne ulaze u saldo)“.
- Cilj: početno stanje povezano sa SEF-om, sa PDF-om, bez pogađanja.
- Cilj: sanduče označava fakture sa prometom pre početka knjiga i nudi „Zanemari“.
- Ne-cilj: knjiženje arhivskih faktura; PDV; izveštaji; IOS (arhiva ne ide u IOS).
- Anti-cilj: arhivska faktura koja promeni saldo, izveštaj, tok novca ili se pojavi kao „za knjiženje“.
- Anti-cilj: faktura koja nije u knjigama, a nestane iz sandučeta bez nečije odluke.

## Pristupi
- **A. Posebna tabela arhive (izabrano).** Arhivske fakture žive u svojoj tabeli, koju čitaju samo kartica
  partnera i ekran za povezivanje. Nijedan postojeći tok (sanduče, knjiženje, cron povlačenja, izveštaji) je
  ne vidi, pa ne može slučajno da je proknjiži.
- B. Redovi u `sef_inbox` sa novim stanjem „arhiva“. Odbačeno: svaki upit sandučeta, povezivanje, knjiženje i
  upis iz cron-a morao bi da ih isključi; jedan propust i stara faktura postaje „za knjiženje“.
- C. Knjižiti ih kao fakture koje ne ulaze u saldo. Odbačeno: fakture hrane izveštaje, PDV i tok novca;
  rizik dvostrukog računanja.

## Kako radi
1. **Početak knjiga** postaje podešavanje (`job_config`, ključ npr. `books_start`), ne komentar. Upisuje ga
   administrator u Podešavanjima → SEF (u MCFlow-u `2026-11-01`); čita se preko funkcije u bazi, jer
   `job_config` nije čitljiv iz pregledača. Dok je prazno, arhiva i oznaka u sandučetu su isključene.
   **Fakture početnog stanja** dobijaju izričitu oznaku (kolona na `invoices`), a ne pravilo po datumu: u
   MCFlow-u jedna faktura početnog stanja nosi datum 04.11.2026, a nekoliko nema broj. Oznaka se u MCFlow-u
   postavlja po postojećem tagu „Početno stanje 01.11.2026“; buduće početno stanje kupaca dobija istu oznaku.
2. **Povlačenje arhive** — nova edge funkcija (npr. `sef-arhiva`), poziva je samo administrator iz
   Podešavanja → SEF, dugmetom „Povuci fakture od 01.01. do 31.10.2026“ (period = od 1. januara godine
   početka knjiga do dana pre početka). Pozivalac se proverava kao on sam, pre service-role klijenta (kao
   `manage-user`). Radi u prolazima (vremenski budžet, pauza između poziva kao `sef-pull-sales`), pamti dokle je
   stigao i nastavlja na sledeći klik ili sam, uz prikaz napretka. Ulazne: pregled po mesecima. Izlazne: SVI
   statusi, uključujući storno, otkazane i odbijene. Faktura koja već postoji u `sef_inbox` ne ulazi u arhivu
   (već je u knjigama ili u sandučetu). Status se pamti sa datumom provere; ponovni klik ga osvežava.
   „Nastavlja sam“ znači: dok su Podešavanja otvorena, pregledač poziva sledeći prolaz; bez cron-a. Izlazne
   fakture SEF ne daje u pregledu, pa se za svaku traži status i XML (2+ poziva, ≥400 ms razmaka, do 40
   faktura po prolazu); arhiva izlaznih može da traje.
   **SEF „viđeno“:** preuzimanje dokumenta ulazne fakture menja status „Nova“ u „Viđena“ na SEF-u. Automatski
   koraci (PDF za povezane, za 108 već povezanih) preskaču fakture koje su na SEF-u još „Nove“, kao i danas.
   Klik na PDF arhivske fakture koja je „Nova“ najpre kaže da će je SEF označiti kao viđenu, pa tek onda
   preuzima.
3. **Povezivanje sa početnim stanjem.** Arhivska faktura istog partnera (PIB), istog ključa broja
   (`invoice_number_key`: samo slova i cifre, mala slova), iste valute i istog iznosa (±0,01; knjižna
   odobrenja po apsolutnoj vrednosti) povezuje se sama. Predlog koji administrator potvrđuje ili odbija na
   ekranu „Povezivanje sa početnim stanjem“: isti broj a drugi iznos (npr. faktura u početnom stanju sa
   ostatkom posle ranijih uplata); isti PIB i iznos, a jedan broj sadrži drugi; faktura početnog stanja bez
   broja sa istim PIB-om i iznosom. Povezana faktura prelazi u `sef_inbox` kao red „proknjižen“ vezan za tu
   fakturu, isto kao već povezanih 108, pa PDF, pregled dokumenta i upozorenje o storniranju rade bez izmena
   na fakturi. U arhivskom odeljku se ne prikazuje (ona JE faktura iz početnog stanja). Fakture početnog
   stanja iz 2023–2025. ostaju bez PDF-a, jer arhiva počinje 01.01.2026.
4. **Kartica partnera.** Novi odeljak ispod postojećih „ne ulaze u saldo“, nezavisno od izabranog perioda
   „Od/Do“, iznos u valuti fakture: datum, broj, ulazna/izlazna, iznos,
   SEF status rečima, PDF na klik. Veza sa partnerom po PIB-u pri čitanju, pa i kasnije dodat partner dobija
   svoje fakture. Arhivske fakture čiji PIB nema partnera u aplikaciji navode se brojem i spiskom u
   Podešavanjima → SEF. Štampa kartice uključuje odeljak; IOS ne.
5. **Sanduče ubuduće** (ulazno i izlazno, samo kad je početak knjiga podešen): red koji čeka, a čiji je
   datum prometa pre početka knjiga, ima oznaku „Promet pre 01.11.2026“. Ako odgovara fakturi iz početnog
   stanja po pravilu iz tačke 3, povezuje se sa njom sam i nestaje iz liste čekanja; predlog ide na potvrdu.
   Samo povezivanje radi povlačenje (server), odmah posle upisa novih redova; red prelazi u stanje
   „povezan“, kao kad ga danas poveže knjigovođa, i niko ne mora da ga knjiži. Ostali ostaju vidljivi, sa
   „Zanemari“ po redu i „Zanemari sve sa prometom pre 01.11.2026“ u zaglavlju. Zanemarena faktura ide u karticu
   „Zanemarene“ sa „Vrati“. To je novo stanje, odvojeno od „Odbijene“: tamo su redovi koje je neko odbio jedan
   po jedan sa svojim razlogom, a ovde one koje su stigle pre početka knjiga, pa liste ostaju čiste; razlog se
   upisuje sam („Promet pre početka knjiga“). Zanemarivanje sme ko danas sme da odbije red u sandučetu
   (administrator, vlasnik, administrativni asistent).

## Ograničenja
RLS na svemu; tabela arhive se čita kao članstvo, upisuje samo funkcija. Nijedan ključ u pregledaču. Dokaz od
prazne baze, testovi pod `supabase/tests`. Srpski, latinica, formalno „vi“, `docs/recnik.md`. Bez imena
klijenta u `src/`. Redosled za vlasnika: functions deploy → db push → git push (dugme stiže tek sa git
push-om, pa funkcija sama ništa ne menja).

## Datumi ulaznih faktura (provereno na živim podacima MCFlow-a, 2026-11-29)
Pregled ulaznih faktura nema datum izdavanja; ima `DeliveryDate` i `SentDate`. Na 547 redova (509 sa XML-om):
`DeliveryDate` je jednak datumu prometa iz XML-a (`ActualDeliveryDate`) u 460 od 468 slučajeva gde XML ima
promet; prazan je u 49 redova. Datum slanja (Beograd) jednak je datumu izdavanja iz XML-a u svih 509.
Pravilo: datum prometa = `ActualDeliveryDate` iz XML-a kad je poznat, inače `delivery_date` iz pregleda,
inače datum slanja. Datum izdavanja = iz XML-a kad je poznat, inače datum slanja.

## Prepušteno izvođaču
Imena tabele, kolona, funkcije i ekrana; raspored prolaza; tačne rečenice; oblik testova.

## Dopuna 2026-11-29: plaćanje fakture iz perioda pre početka knjiga (njegovo)
Početkom novembra može biti plaćena faktura koja nije u početnom stanju (u arhivi) ili je zanemarena u
sandučetu. Vlasnik: „Da, ne ide u troškove za Novembar. Uradi kao što si napisao.“
- Pri izboru fakture koju transakcija iz izvoda zatvara (otvoren izvod i Uvoz izvoda) nude se i arhivske i
  zanemarene fakture tog partnera i smera, **drugom bojom i sa oznakom „pre 01.11.2026“, posle redovnih**, da ne
  smetaju pri traženju.
- „Review and recognition“ ih prepoznaje po broju i iznosu (partner po PIB-u) i nudi zatvaranje, kao redovne.
- Važi za oba smera (plaćanje dobavljaču, uplata kupca).
- Zatvaranje knjiži tu fakturu kao **naknadno dodato početno stanje**: bez uticaja na rezultat (`pl_impact`
  false), sa oznakom početnog stanja, na kartici partnera faktura i plaćanje (saldo posle plaćanja nula). SEF
  red se vezuje za nju i nestaje iz arhive, odnosno iz „Zanemarenih“.
