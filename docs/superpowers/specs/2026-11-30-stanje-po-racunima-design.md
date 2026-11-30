# Stanje po računima na Novčanom toku — dizajn

Datum: 2026-11-30. Gradi se u FlowBase-u (srpski), spaja u MCFlow. Odobren pristup A („Da, idemo sa A“).

## Namera i zašto

Vlasnik želi da na stranici **Novčani tok** svakog dana vidi tačno stanje novca **po računu firme**.
Početno stanje je stanje svakog računa na kraju 31.10.2026 (njegova tabela, po računu). Kako se
izvodi knjiže, stanje svakog računa se pomera za prilive i odlive sa tog računa. Cilj je dnevno
praćenje priliva i odliva i ažurno stanje na bilo koji dan.

U MCFlow-u još nijedan izvod nije proknjižen (0 stavki, 0 uvoza, provereno 2026-11-30), pa se veza
stavke sa računom uvodi pre prvog knjiženja i ne treba popravljati stare stavke MCFlow-a. FlowBase demo
ima stare stavke (vidi „Stavke bez računa“).

## Ciljevi

- Početno stanje po računu firme, na dan pre početka knjiga (`books_start()`, MCFlow 01.11.2026 →
  stanje na kraju 31.10.2026).
- Svaka stavka izvoda vezana je za tačno jedan račun firme.
- Stanje računa na dan D = početno stanje + svi prilivi − svi odlivi sa tog računa od početka knjiga
  do D (uključivo).
- Tabela „Stanje po računima“ na vrhu Novčanog toka, sa izborom dana i dnevnim pregledom računa.
- Gde izvod nosi bankino stanje (Halcom), provera našeg stanja prema bankinom: „slaže se“ ili razlika.

## Nije cilj

- Prognoza i linija za 12 meseci se ne menjaju (ručno „stanje gotovine“ ostaje). Napajanje te linije
  iz stanja po računima je mogući sledeći korak, ne ovaj.
- Nema automatskog preuzimanja izvoda iz banke.
- Nema preračuna u drugu valutu za stanje računa: račun u evrima ima stanje u evrima.

## Anti-ciljevi (neuspeh i kad tehnički radi)

- **Stanje izvedeno iz knjigovodstvene klasifikacije.** Smer novca na računu je ono što piše na izvodu
  (isplata/uplata), a ne tip stavke (`type`, `tx_subtype`, `cashDirection` u cashTimeline.ts) koji
  korisnik može da promeni prilikom razvrstavanja. Prekvalifikacija stavke ne sme da pomeri stanje.
- **Tiho pogrešno stanje.** Stavka bez računa, račun bez početnog stanja, izvod koji se ne slaže sa
  bankom — svaki se vidi na ekranu, nikad se ne preskače bez reči.
- **Duplo brojanje.** Jedan red izvoda koji je u knjigama razbijen na više stavki (npr. plaćanje više
  faktura) mora pomeriti stanje tačno jednom, za iznos reda izvoda.

## Pristupi (izbor vlasnika)

- **A — po računu (izabran).** Stavka se veže za račun firme; početno stanje po računu; provera sa
  bankinim stanjem gde ga format nosi. Jedini koji razdvaja dva računa u istoj banci (AIK redovni i
  namenski) i račune u različitim valutama.
- B — po banci (`banks`, koja se već bira pri uvozu). Odbačeno: dva računa iste banke dele stanje.
- Ručni dnevni unos stanja. Odbačeno: upravo to vlasnik hoće da izbegne.

## Ponašanje

### 1. Računi firme i početno stanje

- Postojeća tabela `company_bank_accounts` (Podešavanja → tekući računi: banka kao tekst, broj računa,
  valuta, glavni) dobija: vezu na `banks` (koja banka iz izbora pri uvozu), **početno stanje** (iznos u
  valuti računa) i oznaku da je početno stanje uneto (nula je stvarno stanje, „nije uneto“ je
  nešto drugo).
- Datum početnog stanja nije posebno polje: to je kraj dana pre `books_start()`. Bez početka knjiga
  stanja se ne računaju i ekran to kaže.
- Početno stanje unosi i menja samo administrator (isti obrazac kao `set_books_start`), na ekranu
  tekućih računa u Podešavanjima. Promena početnog stanja se beleži (ko, kada, staro → novo) jer
  pomera sva stanja.
- Vlasnik sam unosi brojeve računa i stanja iz svoje tabele; ništa od njegovih iznosa ne ide u kod,
  fixture ni commit.

### 2. Red izvoda je zaseban zapis, nezavisan od knjiženja

(Odluka posle provere graditelja; vidi „Otvoreno pitanje“ za odbijene redove.)

- Svaki red izvoda koji se knjiži zapisuje se i kao **red izvoda** u posebnoj tabeli: račun firme,
  broj izvoda, datum, **bankin iznos sa predznakom u valuti računa** (+ uplata, − isplata, kako piše na
  izvodu), i veza na stavke knjiženja (`transactions`/`passthrough`) koje su iz njega nastale.
  Stanje se računa SAMO iz redova izvoda. Time:
  - prekvalifikacija stavke ne pomera stanje;
  - red podeljen na više stavki (plaćanje više faktura, kredit, prolazne) pomera stanje jednom;
  - stavka unesena ručno van izvoda (TransactionDialog, PassthroughDialog, zarade) ne pomera stanje
    banke — novac se na računu vidi tek kad stigne izvod. (Poziv kontrolora.)
- Redovi izvoda nastaju iz BulkImport-a i BankStatementDialog-a (uvoz i ručno kucan izvod, uključujući
  red dopisan u postojeći izvod). Brisanje izvoda briše i njegove redove; izmena iznosa reda menja red.
- Period lock važi i za redove izvoda kao za stavke (zatvoren mesec se ne menja). Početno stanje računa
  nije u periodu i ne podleže zaključavanju.
- Stare stavke pre ove promene (FlowBase demo) nemaju redove izvoda i ne ulaze u stanja; nema
  naknadnog dodeljivanja ni zaključivanja smera iz klasifikacije. Ekran „Stavke bez računa“ se ne
  gradi. (Poziv kontrolora.)
- **Halcom:** naš račun je u svakom redu ([72:90]) i u zaglavlju ([2:20]) — stavka se veže sama za
  račun firme sa tim brojem. Ako takav račun ne postoji u Podešavanjima, uvoz se ne knjiži i kaže
  koji broj računa treba dodati.
- Halcom parser danas čita dinarske izvode (`currency: 'RSD'`). Halcom fajl čiji je naš račun u
  Podešavanjima račun u drugoj valuti se odbija sa porukom. (Poziv kontrolora.)
- **Ostali formati** (Raiffeisen CSV i ostali u BulkImport-u, ručni unos u BankStatementDialog):
  korisnik bira račun pored izbora banke; ako izabrana banka ima tačno jedan račun u valuti izvoda,
  izabran je unapred. Ako izabrana banka ima bar jedan račun u Podešavanjima, knjiženje bez računa nije
  moguće. Ako nema nijedan (strani formati nasleđeni iz Mintflow-a: Truist, BoA, Amex, Wio, PayPal),
  izvod se knjiži kao danas i ne ulazi ni u jedno stanje; ekran ispod tabele kaže „Banke sa
  proknjiženim izvodima bez računa u Podešavanjima: …“. (Poziv kontrolora.)
- Halcom uvoz bez zaglavlja (`describeWithoutCover`) se i dalje knjiži; za taj izvod „Banka kaže“ je „—“.
- Izmena stavke (statementEdit, statementLineEdit) ne menja bankin iznos osim kad korisnik ispravlja
  sam iznos ili smer reda; brisanje izvoda (statementDelete) uklanja i njegov uticaj na stanje.

### 3. Bankino stanje i provera

- Pri Halcom uvozu pamti se zaglavlje izvoda: račun, broj izvoda, datum, početno i završno stanje
  banke, zbir isplata i uplata (već se čita u `parseHalcomCover`).
- Za svaki takav izvod ekran poredi naše stanje na kraju tog datuma sa bankinim završnim stanjem:
  „slaže se“ ili „razlika X“. Prvi izvod posle početka knjiga poredi i bankino početno stanje sa
  našim početnim stanjem — tako se odmah vidi pogrešno uneto početno stanje.
- Izvod obrisan iz knjiga briše i svoje zapamćeno zaglavlje.

### 4. Ekran: Novčani tok → „Stanje po računima“

Na vrhu stranice, iznad postojećeg sadržaja:

```
Stanje po računima            Stanje na dan: [30.11.2026]
Banka        Račun                 Val.  Početno 31.10   Prilivi    Odlivi    Stanje     Poslednji izvod   Banka kaže
AIK Banka    105-…-88              RSD     xxx.xxx,xx    xx.xxx,xx  xx.xxx,xx xxx.xxx,xx 12 · 28.11.2026   ✓ slaže se
AIK Banka    105-…-74 (namenski)   RSD           0,30         …          …     …          —                 —
…
Ukupno RSD                                 …           …          …         …
Ukupno EUR                                 …
```

- Prilivi i odlivi su od početka knjiga do izabranog dana; stanje je na kraju izabranog dana.
  Podrazumevani dan: danas.
- „Poslednji izvod“: broj i datum poslednjeg izvoda tog računa do izabranog dana — kaže dokle je stanje
  ažurno.
- „Banka kaže“: rezultat provere za poslednji izvod sa bankinim stanjem; „—“ kad format to ne nosi.
- Račun bez unetog početnog stanja: red pokazuje „početno stanje nije uneto“ i ne ulazi u zbir.
- Zbir po valuti; ne sabiraju se različite valute.
- Klik na račun otvara dnevni pregled tog računa od početka knjiga do izabranog dana: dan, broj izvoda,
  prilivi, odlivi, stanje na kraju dana (samo dani sa prometom), sa početnim stanjem kao prvim redom.
- Ispod tabele, ako ih ima: banke sa proknjiženim izvodima a bez računa u Podešavanjima (vidi 2).

### 5. Prava

- Ko vidi Novčani tok vidi i stanja svojih firmi (isti obim kao postojeće stavke, RLS po firmi).
- Početno stanje: administrator.
- `company_bank_accounts` danas čita svaki prijavljen korisnik (`using (true)`, baseline); upis je
  samo `is_admin()` (20261010090000). Čitanje se sužava na firme korisnika, a `Reports.tsx` (koji čita
  ovu tabelu) mora da radi i dalje. (Nalaz graditelja, poziv kontrolora.)

## Ograničenja

- Supabase/Postgres, RLS po firmi; definer funkcije pinuju `search_path` i proveravaju pozivaoca.
- Nikad ne menjati primenjenu migraciju; nova migracija posle najnovije.
- Srpski tekst na ekranu; fajlovi u `supabase/` LF bez CR.
- Bez imena klijenata, partnera i stvarnih iznosa u fixture-ima, komentarima i commit-ovima.
- Postojeći Novčani tok, prognoza i izveštaji daju iste brojeve kao pre.

## Odbijeni redovi pomeraju stanje (odluka vlasnika)

„Da, slažem se, svaki red izvoda pomera stanje“ (2026-11-30). Red izvoda koji se pri uvozu odbije
(`status: 'rejected'` u BulkImport-u, ne knjiži se) — npr. prenos između sopstvenih računa ili
kupoprodaja deviza — ipak se zapisuje kao red izvoda (bez veze na stavke) i pomera stanje svog računa.
„Odbij“ znači samo „ne knjiži u troškove/prihode“. Isto važi za red koji uvoz preskoči kao već uvezen:
on je već zapisan, ne zapisuje se dvaput (isti ključ kao `import_hash`/natural key).

## Ostavljeno graditelju

- Tačan oblik zapisa bankinog iznosa i reda izvoda (videti 2), uz uslov „jedan red izvoda pomera stanje
  jednom“.
- Gde se stanje računa (SQL funkcija/pogled ili klijent) — uz uslov da ekran ne učitava celu istoriju
  stavki pri svakom otvaranju bez potrebe (stranice su ranije pucale na 8 s).
- Raspored i izgled tabele u skladu sa postojećim stilom Novčanog toka.
