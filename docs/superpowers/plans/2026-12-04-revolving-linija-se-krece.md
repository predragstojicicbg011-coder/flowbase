# Revolving linija se kreće — plan implementacije

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** U FlowBase preneti Mintflow-ov model revolving linije: dnevnik kretanja, dnevnu kamatu, izvod, transakciju, početnu stranu, Bulk import i limit. Sav UI je na srpskom. Posle toga se FlowBase spaja u MCFlow.

**Architecture:** Port, ne prepisivanje. Mintflow (`C:\Users\Predrag PC\mintflow`, grana main, HEAD 75ddd70) je referenca ponašanja. Svaki zadatak navodi Mintflow commitove i datoteke koje prenosi. FlowBase verzija iste datoteke se menja ručno, tako da zadrži svoje izmene (srpski tekst, SEF, Halcom, namenski račun, stanje po računima). Kod ne sme da se kopira preko FlowBase datoteke.

**Tech Stack:** CRA, React 19 i TypeScript; Supabase Postgres (migracije u `supabase/migrations`, SQL testovi u `supabase/tests`); jest preko react-scripts.

**Spec:** `docs/superpowers/specs/2026-12-04-revolving-linija-se-krece-design.md`. Referentni specovi:
- `C:\Users\Predrag PC\mintflow\docs\superpowers\specs\2026-11-05-a-revolving-line-moves-design.md`
- `C:\Users\Predrag PC\mintflow\docs\superpowers\specs\2026-12-04-revolving-from-bulk-import-design.md`

## Global Constraints

### Repo i git
- Radi se u `C:\Users\Predrag PC\flowbase` na grani `main`, osim u zadatku 8 (MCFlow).
- Commit samo eksplicitnim putanjama. Zabranjeno: `git add -A`, `git add .`, stash, reset, amend, `checkout --`.
- Nikad push.
- Poruka commita ide u fajl i commituje se sa `git commit -F <fajl>`. Završava se linijom `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Mintflow repo se samo čita. Čitanje ide preko `git -C "C:/Users/Predrag PC/mintflow" show <sha>[:<putanja>]`, `log` i `diff`. U Mintflow se nikad ne piše.

### Baza
- Nikad ne dirati živu bazu i nikad ne zvati žive funkcije ili spoljne servise.
- Ne čitati `.env`, `.supabase-cli.env`, `scripts/_credentials.sh` vrednosti ni `supabase/client/seed.sql`.
- SQL se proverava samo na privremenom lokalnom PG 18 klasteru, u scratchpad direktorijumu koji ti kontroler da.
- Fajlovi u `supabase/` moraju biti LF, sa 0 CR bajtova. Proveri sa `tr -cd '\r' < f | wc -c`, jer `grep -c $'\r'` laže na ovoj mašini.
- Primenjena migracija se nikad ne menja.
- Nove migracije, tačno ovi nazivi:
  - `20261204090000_revolving_linija_se_krece.sql`
  - `20261204100000_brisanje_brise_kretanje.sql`
  - `20261204110000_revolving_linija_ima_limit.sql`
- Bez imena kupaca, zaposlenih, klijenata i dobavljača i bez stvarnih iznosa u fixture-ima, komentarima i commitovima.

### Tekst i format
- UI tekst je srpski, latinica. Ključne reči su tabela „Ključne reči“ iz speca, doslovno:
  - `Povlačenje sa revolving linije`
  - `+ Nova revolving linija`
  - `Limit`
  - `Raspoloživo`
  - `Povučeno`
  - `bez limita`
  - `Preostala glavnica`
- Rečenica odbijanja, doslovno, i u aplikaciji i u bazi: `Povlačenje od X VAL dovelo bi liniju <naziv> na Y VAL na dan dd.mm.gggg, preko limita od Z VAL (raspoloživo: W VAL).`
  - U aplikaciji iznosi idu kroz FlowBase-ov postojeći formatter kredita.
  - U bazi iznosi idu kroz `translate(to_char(v,'FM999G999G999G990D00'),',.','.,')` tek ako `to_char` daje `1,234.56`. Proveri na klasteru, ne pretpostavljaj.
- Iznosi su u formatu `1.234,56`, datumi `dd.mm.gggg`. Koristi postojeće FlowBase formattere i ne pravi nove.
- Komentari u kodu: zadrži Mintflow-ov stil objašnjenja. Engleski ili srpski, kako je već u datoteci koju menjaš.

### FlowBase razlike
- Nema page gate-ova (`can_see_page`).
- RLS za `credit_movements` je kopija politike `credit_rate_resets` iz baseline-a: select `to authenticated using (true)`; insert, update i delete za `get_my_role() in ('administrator','owner','administrative_assistant')`.
- Početna strana čita tabele direktno, bez RPC-a.

### Testovi
- Komanda: `CI=true npx react-scripts test --watchAll=false --no-cache --maxWorkers=3 <obrazac>`.
- Testovi koji se prenose iz Mintflow-a prevode očekivane rečenice na srpski. Ne slabe se.
- `npx tsc --noEmit -p .` mora biti čist.

## Review Focus

1. **Seed je no-op.** Posle migracije, za svaku postojeću revolving liniju važi `principal_amount` = neto kretanja. Raspored kamate se ne menja dok se ne upiše prvo kretanje. Test: SQL test sa dve postojeće linije, jedna sa `disbursement_date` i jedna bez.
2. **Kretanje u valuti linije.** Povlačenje ili povraćaj sa računa u drugoj valuti mora da se konvertuje kao u Mintflow-u (`creditPaymentCurrency`). Iznos u valuti računa nikad ne sme da se upiše kao iznos linije. Test pripada zadatku 4 (izvod) i zadatku 7 (Bulk import).
3. **Isti uvoz plaća ratu i pomera liniju.** Rata koju je red označio ne sme da bude obrisana prepisivanjem rasporeda, i plaćena rata nikad ne zatvara revolving liniju (Mintflow a21da84, bb08b4d). Test pripada zadatku 7.
4. **Brisanje izvoda ili transakcije** briše kretanje, i okidač vraća `principal_amount`. Test pripada zadatku 1, kao SQL test.
5. **Srpski tekst svuda.** Engleska rečenica iz Mintflow-a ne sme da procuri u UI, uključujući poruke grešaka iz servisa. Test: svaki preneti render test proverava srpsku rečenicu.

---

### Task 1: Baza — kretanja, ogledalo, seed, brisanje, limit

**Files:**
- Create:
  - `supabase/migrations/20261204090000_revolving_linija_se_krece.sql`
  - `supabase/migrations/20261204100000_brisanje_brise_kretanje.sql`
  - `supabase/migrations/20261204110000_revolving_linija_ima_limit.sql`
- Test:
  - `supabase/tests/revolving_kretanja_test.sql`
  - `supabase/tests/credit_limit_test.sql`

**Reference (Mintflow):**
- `supabase/migrations/20261210090000_a_revolving_line_moves.sql`
- `20261212090000_a_deleted_bank_line_takes_its_movement.sql`
- deo o `credit_movements` u `20270111090000_a_delete_gets_past_the_rows_it_hides.sql` i `20270113100000_…`
- `20270118090000_a_revolving_line_has_a_limit.sql`
- `supabase/tests/credit_limit_test.sql`
- Kako su se SQL testovi pokretali na privremenom klasteru: `mintflow/.superpowers/sdd/2026-12-04-revolving-from-bulk-import/task-1-report.md`
- U FlowBase-u: `supabase/tests/namenski_racun_test.sql` i njegov način pokretanja.

**Interfaces — Produces:**
- `credit_movements(id, credit_id, moved_on date, kind 'draw'|'repay', amount numeric > 0, transaction_id, note, created_at)`
- Okidač `credit_movements_mirror` ogleda neto u `credits.principal_amount` za revolving liniju.
- Okidač koji odbija kretanje na anuitetu.
- `credits.credit_limit numeric(18,2)` sa ograničenjem `credit_limit is null or credit_limit > 0`.
- Okidač `credit_movements_within_limit` je BEFORE INSERT i SECURITY DEFINER. Odbija sa `check_violation` i rečenicom odbijanja.
- `delete_statement_cascade` i `delete_transaction_cascade` brišu kretanja svojih transakcija.

- [ ] Prvo napiši oba SQL testa. Šta proveravaju:
  - seed je no-op (Review Focus 1);
  - ogledalo radi kod insert, update i delete;
  - kretanje na anuitetu se odbija;
  - brisanje izvoda i transakcije briše kretanje i vraća glavnicu (Review Focus 4);
  - limit, sa 10 slučajeva kao Mintflow-ov `credit_limit_test.sql`;
  - rečenica odbijanja je srpska, sa iznosima `1.234,56` i datumom `dd.mm.gggg`.
- [ ] Pokreni testove na privremenom klasteru sa baseline-om i svim dosadašnjim FlowBase migracijama. Očekuje se FAIL.
- [ ] Napiši tri migracije. Funkcije za brisanje polaze od FlowBase tela iz `20261125090000`, ne od Mintflow-ovih.
- [ ] Ponovo pokreni testove na svežem klasteru. Očekuje se PASS. Proveri i 0 CR.
- [ ] Commit.

### Task 2: Servisi — dug na dan, dnevna kamata, upis kretanja

**Files:**
- Create:
  - `src/services/creditMovements.ts` + test
  - `src/services/recordCreditMovement.ts` + test
  - `src/services/closeCreditIfSettled.ts`, ako FlowBase nema ekvivalent. Ako ga ima, menja se postojeći.
- Modify:
  - `src/services/revolvingCredit.ts` + test (dnevna kamata na stanje)
  - `src/services/creditClassification.ts`, po potrebi.

**Reference:** Mintflow commitovi 1be4a69, 7a727f4, aec5426, 8416620, 0ed805b, 92269d0, 2524023, 6b19b1c, 22b50e1, i današnji d05fdb0 i 3901898 za limit. Polazi od Mintflow HEAD verzije ovih datoteka.

**Interfaces — Produces:** isti potpisi kao u Mintflow HEAD-u.
- `creditMovements.ts`:
  - `balanceOn`
  - `balanceSeries`
  - `refuseMovement(movements, proposed, bounds{limit?,name?,currency?})`
  - `identicalMovements`
  - `availableOn(movements, limit, onDate)`
  - `revolvingLineLabel(c, movements, onDate)`, koji daje `<naziv> — <banka> · raspoloživo X VAL` ili `· bez limita`
- `recordCreditMovement.ts`:
  - `recordCreditMovement(...)` sa `{ok, recorded, reason, message}`
- `closeCreditIfSettled(creditId)` ostavlja revolving liniju otvorenom.

- [ ] Prenesi testove i prevedi očekivane rečenice. Pokreni ih; očekuje se FAIL.
- [ ] Prenesi kod i prevedi sve rečenice koje stižu do korisnika.
- [ ] Pokreni testove i `tsc`; očekuje se PASS.
- [ ] Commit.

### Task 3: Krediti — tranša pokazuje kretanja, dijalog kredita, limit

**Files:**
- Create: `src/components/CreditDialog.tsx`, izmešten iz `src/pages/Credits.tsx`, koji ga ponovo izvozi.
- Modify:
  - `src/components/RevolvingCredits.tsx`
  - `src/pages/Credits.tsx`
  - `src/components/CreditInstallmentSelector.tsx`, po potrebi.
- Test: preneti Mintflow testovi. Dodaj `src/pageTables.test.ts` samo ako FlowBase ima takvu kapiju; ako nema, preskoči.
  - `RevolvingCredits.movements.render.test.tsx`
  - `RevolvingCredits.generate.render.test.tsx`
  - `CreditDialog.render.test.tsx`
  - `Credits.limit.render.test.tsx`
  - `Credits.zeroBalance.render.test.tsx`
  - `Credits.dayCount.render.test.tsx`

**Reference:** Mintflow de8300f, 825e71a, 7f0eebd, a118ce2, i današnji d89a6d2 i 0af8918.

**Interfaces — Produces:**
- `CreditDialog` sa `fromStatement?: {date, bank?, currency?}`. U tom režimu nema početnog povlačenja i dijalog vraća napravljeni red kroz `onSaved(created)`.
- Polje `Limit` postoji samo za revolving liniju.
- Glavnica je samo za čitanje na revolving liniji koja ima kretanja.
- Tranša prikazuje `Preostala glavnica`, `Limit`, `Povučeno` i `Raspoloživo`.

- [ ] Testovi → FAIL → kod → PASS → commit.

### Task 4: Izvod — povlačenje i povraćaj glavnice

**Files:**
- Modify:
  - `src/components/BankStatementDialog.tsx`
  - `src/components/useCreditPayment.ts`
- Test:
  - `src/components/BankStatementDialog.movements.render.test.tsx`, novi
  - proširen `BankStatementDialog.creditPayment.render.test.tsx`
  - `src/services/creditPaymentCurrency.callers.test.ts`, ako FlowBase ima `creditPaymentCurrency`

**Reference:** Mintflow a486e4a, ac263ba, ec3d6f3, 9220c79, 02794ee, i današnji delovi d89a6d2 i 3901898 za izvod. Tačka 2 iz Review Focus važi.

- [ ] Testovi → FAIL → kod → PASS → commit.

### Task 5: Transakcija — proknjižen povraćaj postaje kretanje

**Files:**
- Modify:
  - `src/components/TransactionDialog.tsx`
  - `src/services/ledgerFilters.ts`
  - `src/services/transactionMove.ts`
  - `src/services/writeOrder.ts`
  - `src/services/statementDelete.ts`
  - pripadajući testovi
- Test: `src/components/TransactionDialog.movements.render.test.tsx`

**Reference:** Mintflow 3cba289, d521bb0, a98af79, 2a5d69c, c6e125c (samo deo koji nije page gate), d3eca04, 16e8c2e.

- [ ] Testovi → FAIL → kod → PASS → commit.

### Task 6: Početna strana — dug po mesecima iz kretanja

**Files:**
- Modify:
  - `src/services/homeDebt.ts` + test
  - `src/pages/Dashboard.tsx`
- Test: `src/pages/Dashboard.debt.render.test.tsx`, novi

**Reference:** Mintflow aed394f i f1d6cb6, plus ponašanje iz e25f7cd koje se tiče kretanja. FlowBase čita tabele direktno: `credit_movements` se čita kao `credit_rate_resets` u `Dashboard.tsx`, straničeno ako može da pređe 1000 redova. Ne prenosi Mintflow-ov RPC ni NBS/višedevizne izmene.

- [ ] Testovi → FAIL → kod → PASS → commit.

### Task 7: Bulk import — povlačenje, nova linija, povraćaj glavnice, limit

**Files:**
- Modify: `src/components/BulkImport.tsx`
- Test:
  - `src/components/BulkImport.drawdown.render.test.tsx`, novi
  - proširen `BulkImport.creditPayment.render.test.tsx`

**Reference:** Mintflow 7db6c39, 75605b0, 3901898, a21da84, bb08b4d, i spec `2026-12-04-revolving-from-bulk-import-design.md`, tačke 3–5.

**Interfaces — Consumes:**
- `CreditDialog` `fromStatement` iz zadatka 3.
- `recordCreditMovement`, `refuseMovement`, `revolvingLineLabel` i `closeCreditIfSettled` iz zadatka 2.

Šta se gradi:
- Red priliva dobija izbor `Povlačenje sa revolving linije` i dugme `+ Nova revolving linija`.
- Otplata kredita na revolving liniji bez označene rate je povraćaj glavnice. Anuitet bez rate se i dalje odbija.
- Pre knjiženja se sva kretanja proveravaju po datumu, sa svežim čitanjem kredita. Jedno odbijanje znači da se ne knjiži ništa, a poruka imenuje red.
- Redosled knjiženja: redovi koji plaćaju rate linije koja se pomera idu pre njenih kretanja.
- Kretanje koje je upisano uvek završava svoj red.
- Zatvaranje ide kroz `closeCreditIfSettled`.
- Review Focus 2 i 3 važe.

- [ ] Testovi → FAIL → kod → PASS → commit.

### Task 8: MCFlow — spajanje iz FlowBase-a

Radi se posle završnog pregleda FlowBase grane i posle čistog celog suite-a.

**Files:** `C:\Users\Predrag PC\mcflow`, merge commit `flowbase/main` → `mcflow/main`.

- [ ] U MCFlow-u: `git fetch flowbase` (remote `flowbase` pokazuje na lokalni FlowBase repo), pa `git merge flowbase/main` sa porukom `Merge flowbase/main: revolving linija se kreće`, kao prethodna spajanja. Ne dirati FlowBase ni MCFlow GitHub remote. Konflikte rešiti tako da MCFlow zadrži svoje izmene. Nikad ne stage-ovati autocrlf šum u `supabase/`.
- [ ] Proveri 0 CR u novim migracijama. Pokreni ceo suite i `tsc`.
- [ ] Na svežem klasteru primeni MCFlow migracije i pokreni nove SQL testove.
