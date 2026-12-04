# Revolving linija se kreće: povlačenja, povraćaji i limit

Datum: 2026-12-04. FlowBase prvi, zatim MCFlow spajanjem iz FlowBase-a. Port iz Mintflow-a, srpski UI.

## Zašto

Vlasnik, 2026-12-04: „nemam mogućnost da uradim zaduženje … Svaka revolving linija ima svoj limit …
bilo poželjno da imam to kao ograničenje“, „Ovo bi bilo idealno da se radi iz knjiženja izvoda …
opciju da napravim novu kreditnu liniju direktno iz izvoda“, „sve knjižim preko Bulk import... to
mora biti tamo“, „Želeo bih da to imam u sve tri aplikacije“. Za port u FlowBase i MCFlow:
„Da, odobravam, uradi sve sam“.

U Mintflow-u je to isporučeno u dva koraka:
- **2026-11-05**, „A revolving line moves“: spec `mintflow/docs/superpowers/specs/2026-11-05-a-revolving-line-moves-design.md`,
  commitovi 1be4a69..02794ee;
- **2026-12-04**, „Revolving from Bulk import, under its limit“: spec
  `mintflow/docs/superpowers/specs/2026-12-04-revolving-from-bulk-import-design.md`, commitovi
  5041af2..75ddd70.

FlowBase je kloniran iz Mintflow-a 2026-10-08 i nema nijedan od ta dva koraka. Revolving linija je
ovde jedan red u `credits`, sa jednom glavnicom. Kamata se računa na pun iznos do dospeća bez obzira
na to šta je vraćeno, a povlačenje ne postoji nigde.

## Ciljevi

- Revolving linija ima dnevnik povlačenja i povraćaja (`credit_movements`). Dug na dan je njihova
  neto suma, a `credits.principal_amount` revolving linije ogleda tu sumu (okidač).
- Kamata se računa dnevno, na stvarni dug: `stopa/365` po danu, kao u Mintflow-u.
- **Izvod (BankStatementDialog)** knjiži povlačenje i povraćaj glavnice.
- **Transakcija (TransactionDialog)**: već proknjiženi povraćaj može da se pretvori u kretanje na liniji.
- **Bulk import** knjiži povlačenje („Povlačenje sa revolving linije“), otvara novu liniju iz reda
  („+ Nova revolving linija“) i knjiži povraćaj glavnice.
- **Limit**: `credits.credit_limit`, kad je null nema limita. Povlačenje preko limita se odbija na
  svoj datum i na svaki kasniji, i u aplikaciji i u bazi. Smanjenje limita se nikad ne odbija.
- **Krediti** prikazuju kretanja, limit, povučeno i raspoloživo. **Početna strana** crta dug po
  mesecima iz kretanja.
- Brisanje izvoda ili transakcije briše i kretanje koje je ta stavka napravila.

## Van obima

- Bilo kakva promena anuitetnih kredita.
- Spajanje postojećih tranši u jednu liniju.
- Bulk import koji sam pogađa povlačenje ili povraćaj.
- Izmena ili brisanje kretanja iz Bulk importa.

## Anti-ciljevi

- Dva izvora istine za dug: posle migracije dug svake postojeće linije mora biti tačno njen dosadašnji
  `principal_amount`.
- Prepisivanje prošlosti: kretanje ne sme da menja kamatu koja je već plaćena.
- Mintflow-ov engleski tekst u FlowBase-u.

## Pristup (odabran)

**A. Port oba Mintflow koraka, prilagođen FlowBase-u.** Mintflow kod je referenca ponašanja; svaka
datoteka se prenosi ili ručno spaja u FlowBase verziju, koja je u međuvremenu dobila svoje izmene.
Odbijeno:
- B. Samo današnji deo (povlačenje i limit) bez dnevnika: nema na šta da se osloni, a kamata ne bi
  pratila dug.
- C. Kopiranje Mintflow datoteka preko FlowBase-ovih: briše FlowBase-ove izmene (SEF, Halcom, namenski
  račun, stanje po računima, srpski tekst).

## Razlike FlowBase-a koje port mora da poštuje

- **Nema page gate-ova** (`can_see_page`). RLS za `credit_movements` prati `credit_rate_resets`:
  - select za sve `authenticated`;
  - insert, update i delete za uloge `administrator`, `owner`, `administrative_assistant`.
- Početna strana čita tabele direktno (`Dashboard.tsx`), nema Mintflow-ovog `credits_for_home` RPC-a.
  Kretanja se čitaju na isti način.
- `delete_statement_cascade` i `delete_transaction_cascade` su FlowBase-ove verzije
  (20261125090000). Nova migracija ih proširuje brisanjem kretanja, kao Mintflow
  20261212090000 / 20270111090000.
- Sav tekst u UI-ju je srpski (latinica), sa FlowBase-ovim terminima: „Glavnica“, „Kamata“,
  „Preostala glavnica“, „Otplata kredita“. Iznosi u formatu `1.234,56`, datumi `dd.mm.gggg`.
- Migracije su LF, bez CR. Novi brojevi su posle 20261203090000.

## Ključne reči (fiksirane)

| Mintflow | FlowBase/MCFlow |
|---|---|
| Drawdown on a revolving line | Povlačenje sa revolving linije |
| + New revolving line | + Nova revolving linija |
| Limit | Limit |
| Available | Raspoloživo |
| Drawn | Povučeno |
| no limit | bez limita |
| Outstanding (revolving tranša) | Preostala glavnica |
| draw / repay | povlačenje / povraćaj glavnice |
| movements | kretanja |

**Rečenica odbijanja** (u aplikaciji i u bazi):
`Povlačenje od X VAL dovelo bi liniju <naziv> na Y VAL na dan dd.mm.gggg, preko limita od Z VAL (raspoloživo: W VAL).`

Ostale rečenice se prevode verno, istim tonom, i ostaju u stilu postojećih FlowBase poruka.

## Postojeći podaci

Migracija za svaku postojeću revolving liniju upisuje jedno povlačenje: iznos je `principal_amount`,
datum je `disbursement_date` ili, ako ga nema, najraniji datum koji red zna. Zato se posle deploy-a
nijedan iznos na ekranu ne menja dok se ne proknjiži prvo kretanje.

Postojeće linije nemaju limit dok ga vlasnik ne unese u Kreditima. Kad u MCFlow-u već postoje
povraćaji knjiženi posle otvaranja linije, vlasnik ih posle deploy-a upisuje iz izvoda ili
pretvara iz transakcije.

## Deploy

Funkcije se ne menjaju.

1. FlowBase: `scripts/db-push.sh`, pa `git push`.
2. MCFlow: spajanje `flowbase/main`, `scripts/db-push.sh`, pa `git push`.
