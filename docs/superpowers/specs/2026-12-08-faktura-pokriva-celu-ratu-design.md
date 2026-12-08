# Faktura banke koja naplaćuje celu ratu (kratak dizajn)

Datum: 2026-12-08. Napisan za sve tri aplikacije (Mintflow, FlowBase, MCFlow);
ovo je kopija za FlowBase, sa istim odlukama. Izvor:
`mintflow/docs/superpowers/specs/2026-12-08-sef-invoice-covers-the-whole-instalment-design.md`.
FlowBase prvi, MCFlow spajanjem iz FlowBase-a. Srpski UI.

## Zašto

Neke banke šalju jednu SEF fakturu koja naplaćuje kamatu *i* glavnicu rate.
Deo za glavnicu je greška banke: otplata glavnice nije promet u smislu člana 3
Zakona o PDV-u. Kamata je već rashod onog dana kada se rata plati, a glavnica
uopšte nije rashod. Zato se takva faktura, kao i faktura za kamatu,
**povezuje, a ne knjiži**.

Danas birač rate poredi iznos fakture samo sa **kamatom** rate, pa se faktura
za glavnicu + kamatu nikad ne poklopi. Vlasnik je 2026-12-08 tražio da može da
se poveže, u Mintflow-u, FlowBase-u i MCFlow-u.

Ovaj dizajn proširuje Mintflow-ov
`2026-11-24-sef-interest-links-to-a-credit-instalment-design.md` i njegov
dodatak za drugu valutu od 2026-12-08. FlowBase ima svoj port od 2026-11-25
(`supabase/migrations/20261125110000_an_interest_invoice_is_linked_to_its_instalment.sql`).

## Razmotreni pristupi

- **A. Birač poredi sa oba iznosa, a veza pamti šta faktura pokriva. Izabrano.**
  Ne treba čitati stavke fakture.
- **B. Pročitati stavke fakture iz sačuvanog UBL-a i razdvojiti glavnicu od
  kamate.** Tačnije, ali svaka banka drugačije slaže stavke, pa bi bilo
  krhko. Odloženo dok se ne pokaže stvarna potreba.
- **C. Samo ručna oznaka „ova faktura uključuje glavnicu“.** Odbijeno: isti
  posao kao A, bez poklapanja.

## Šta se pravi

### Baza

Jedna nova migracija po repou.

- **`sef_inbox.linked_as`**, `text`. Provera dozvoljava `'interest'` ili
  `'instalment'`.
  - Null je dok red nije povezan, a nije null kada jeste. Piše se kao provera
    u stilu postojeće `sef_inbox_linked_says_when`.
  - Postojeći povezani redovi se popunjavaju sa `'interest'`.
  - Kao i ostale kolone veze, pišu je samo funkcije za povezivanje i
    odvezivanje. `authenticated` ne dobija pravo upisa u kolonu.
  - Postojeći guard trigger i njegove samoprovere moraju da je pokriju.
- **`sef_inbox_link_installment(p_id uuid, p_installment_id uuid, p_linked_as text default 'interest')`.**
  - Zamenjuje funkciju sa dva argumenta: prvo se stara briše, pa se pravi ova.
    Dva overload-a bi poziv sa dva argumenta učinila dvosmislenim.
  - Sa podrazumevanom vrednošću aplikacija i dalje ispravno poziva funkciju,
    bez obzira na to da li prvo ide db push ili git push.
  - Vrednost koja nije jedna od dve dozvoljene odbija se rečenicom same
    funkcije.
  - Sve postojeće provere ostaju: pravo pristupa (u FlowBase-u
    `can_write_books()`), firma, stanje „čeka“, zaključavanja i pamćenje PIB-a.
    Ostaju i `security definer`, fiksiran `search_path` i prava (grants).
  - U Mintflow-u provera valute je već uklonjena (20270120090000). U
    FlowBase-u/MCFlow-u nikad nije postojala.
- **Odvezivanje briše `linked_as`** zajedno sa ostalim kolonama veze.
- **`credit_sef_links()` vraća i `linked_as`.** Mora da se obriše i napravi
  ponovo ako se menja tip povratne vrednosti, sa istim pravima.
  - *FlowBase:* ta funkcija ovde ne postoji (20261125110000, „No
    `credit_sef_links()`“): stranica Krediti čita `sef_inbox` direktno, pa
    samo dodaje `linked_as` u kolone koje čita.

### Birač rate

- Svaka rata se poredi sa dva iznosa:
  - njenom **kamatom** (`interest_amount`);
  - **celom ratom** (`total_amount`, glavnica plus kamata).
- Poređenje se radi u valuti kredita posle preračuna kada se valute
  razlikuju, tačno kao danas. Tolerancija je nepromenjena:
  - ista valuta: 0,01;
  - različite valute: 0,5% iznosa sa kojim se poredi, nikad manje od
    jednog centa.
- Red kaže sa kojim se iznosom poklapa: „poklapa se sa kamatom“ ili „poklapa
  se sa glavnicom + kamatom“.
- **Redosled.** Poklapanje sa bilo kojim od dva iznosa ide prvo. Kada se
  poklapaju oba, što traži nultu glavnicu, pobeđuje kamata.
- **Izbor osnova.** Stoji ispod liste, sa dve opcije: samo kamata, ili
  glavnica + kamata.
  - Unapred je izabran prema poklapanju izabranog reda, a kamata kada se taj
    red ne poklapa ni sa jednim.
  - Rečenica o razlici i potvrda za razliku obe koriste izabrani osnov.
- **Predlog iz PIB-a.** Zapamćen PIB banke predlaže ratu na poklapanje sa bilo
  kojim od dva iznosa, i nosi osnov koji se poklopio. I dalje predlaže samo na
  poklapanje.
- **Napomena.** Kada je osnov glavnica + kamata, birač i povezani red
  prikazuju jednu tihu rečenicu. Na engleskom (Mintflow): „Principal is not a
  supply under Article 3 of the VAT Act: this invoice is linked, not booked.“
  Na srpskom (FlowBase/MCFlow): „Glavnica nije promet u smislu člana 3 Zakona
  o PDV-u: faktura je povezana, ne proknjižena.“

### Povezani red i stranica Krediti

- Povezani red SEF sandučeta kaže šta faktura pokriva.
- Njegova razlika se meri prema tom istom iznosu.
- Na stranici Krediti, SEF faktura rate nosi oznaku „glavnica + kamata“ kada
  je to ono što pokriva.

### Bez promene

Ništa se ne knjiži. P&L je nepromenjen, a SEF se ne dira. Odvezivanje vraća
red u red čekanja, kao danas.

## Po repou

- **Mintflow.** Engleski UI. Verzija migracije ide posle `20270120090000`.
- **FlowBase.** Srpski UI. Prati `docs/NADOGRADNJA.md`. Verzija migracije je
  `202612xx` i ide posle njegove poslednje migracije; nikad Mintflow-ova
  `2027…` verzija. Bez imena klijenata.
  - Migracija: `supabase/migrations/20261208090000_faktura_banke_pokriva_celu_ratu.sql`.
  - Redosled: db push pre git push (aplikacija čita kolonu `linked_as`).
- **MCFlow.** Preuzima izmenu spajanjem FlowBase-a. Nema svoj kod.
