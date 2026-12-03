# Namenski račun nikad glavni: plan izvršenja

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Račun partnera dobija oznaku namenski. Takav račun nikad nije glavni i nikad se ne nudi kao podrazumevani.

**Architecture:**
- Baza čuva pravilo: kolona `is_dedicated`, ograničenje i jedan trigger.
- Aplikacija bira podrazumevani račun kroz `partnerAccountChoice.ts`.
- Pravila za nov račun i za registar žive u `registerAccounts.ts`.
- `lookup-pib` vraća `dedicated` po računu, iz NBS kolone „Подлеже/не подлеже блокади“.

**Tech Stack:** CRA + React 19 + TS; Supabase Postgres; Deno edge funkcija `lookup-pib`.

**Spec:** `docs/superpowers/specs/2026-12-03-namenski-racun-nikad-glavni-design.md`

Posle Task 5 kontroler spaja FlowBase u MCFlow. Mintflow port ima svoj plan:
`C:\Users\Predrag PC\mintflow\docs\superpowers\plans\2026-12-03-dedicated-account-never-primary.md`.

## Global Constraints

**Repo i jezik**
- Repo: FlowBase `C:\Users\Predrag PC\flowbase`, grana `main`. MCFlow dobija izmenu samo spajanjem, koje radi kontroler.
- UI tekst je srpski, latinica. Tačan tekst (testovi ga zakucavaju):
  - oznaka `Namenski`
  - dugmad `Označi kao namenski` / `Nije namenski`
  - objašnjenje `Namenski račun (ne podleže blokadi) ne nudi se za plaćanje i ne može biti glavni.`
  - sufiks u listama ` · namenski`
  - greška baze `Namenski račun ne može biti glavni.`
  - sažetak registra `Označeno kao namenski: N`

**Podaci u kodu**
- Nikakva imena klijenata, partnera ni banaka iz stvarnih podataka. Nikakvi stvarni brojevi računa.
- Izmišljeni primeri: firme „… Primer“, računi poput `105-0000000000001-11`.

**Migracija**
- Fajl: `supabase/migrations/20261203090000_namenski_racun_nikad_glavni.sql`.
- Sve do `20261130160000` je primenjeno. To se nikad ne menja.
- Svaki fajl pod `supabase/` je LF, 0 CR bajtova: `tr -cd '\r' < FILE | wc -c` ispisuje `0`.

**Dokaz za SQL**
- Probni klaster od nule. Kopiraj `preamble.sql`, `build-base.sh`, `run.sh` i `noop.sql` iz `C:\Users\PREDRA~1\AppData\Local\Temp\claude\ee22d7af6f698026\f13dddee-36d1-447a-ada1-5c451ebe3c83\scratchpad\stanje-pg\` u `…\scratchpad\namenski-pg\`. U obe skripte postavi `S=` na novi folder.
- Zatim pokreni `bash "$S/build-base.sh" "C:/Users/Predrag PC/flowbase/supabase/migrations" 55495 fb 20261203090000`.
- Pa `bash "$S/run.sh" 55495 t1 <migracija> twice <test>`. Očekuje se `apply 1: ok`, `apply 2: ok` i `ALL TESTS PASSED`.
- Posle toga ugasi klaster i obriši data folder.

**Dokaz za TS**
- `npx tsc --noEmit` i testovi koje je zadatak dirao.
- Na kraju: `CI=true npx react-scripts test --watchAll=false --no-cache --maxWorkers=3`. Neuspeo run sa nula palih testova je jest keš. Pravi broj daje `--no-cache`.

**Zabranjeno**
- `git push`, bilo koja supabase komanda prema udaljenoj bazi, živa baza, čitanje `.env` i `.supabase-cli.env`.
- `git add -A`, stash, reset, `checkout --`, amend, force.
- Commit se radi navođenjem putanja. Svaka poruka se završava sa `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Glavni račun postane namenski.** Glavni prelazi na najstariji običan račun. Partner sa samo namenskim računima nema glavni i nema predlog. Testovi: Task 1 (SQL), Task 2 (`defaultAccount`).
2. **NBS vrati namenski račun prvi** (najnoviji), za novog partnera. Glavni postaje prvi običan račun iz istog koraka, ne namenski. Testovi: Task 2 (`accountRows`), Task 4 (snimanje novog partnera).
3. **Faktura koja navodi namenski račun.** Pri otvaranju zadržava taj račun. Samo nov dokument bez računa ga ne dobija. Test: Task 2 (`chooseAccount` sa prenetim računom).
4. **Ponovna provera u registru ne briše ručnu oznaku.** Ni kad registar za taj račun kaže „Подлеже блокади“, ni kad ga uopšte ne zna. Testovi: Task 2 (`accountsToMarkDedicated`), Task 5.
5. **„Postavi kao glavni“ iz zastarelog prikaza na namenskom računu.** Baza odbija. Partnerov dosadašnji glavni ostaje glavni, jer se ciljni račun postavlja PRE skidanja oznake sa ostalih. Na ekranu se prikaže greška. Test: Task 4.

---

### Task 1: Kolona, ograničenje i trigger

**Files:**
- Create: `supabase/migrations/20261203090000_namenski_racun_nikad_glavni.sql`
- Test: `supabase/tests/namenski_racun_test.sql` (zaglavlje i stil kao `supabase/tests/supplier_advances_test.sql`, završava se `ALL TESTS PASSED`)

**Interfaces:**
- Produces:
  - kolona `public.partner_accounts.is_dedicated boolean not null default false`;
  - ograničenje `partner_accounts_namenski_nije_glavni check (not (is_dedicated and coalesce(is_primary, false)))`;
  - trigger `partner_accounts_namenski` (BEFORE INSERT OR UPDATE OF `is_primary`, `is_dedicated`), funkcija `public.partner_accounts_namenski()`. Funkcija je `security invoker`, sa `set search_path = public, pg_temp`.

**Ponašanje triggera** (algoritam koji potpis ne određuje):
- **Izričit pokušaj.** UPDATE, gde je `OLD.is_dedicated` i `NEW.is_dedicated`, a `NEW.is_primary` je true dok `OLD.is_primary` nije: `raise exception 'Namenski račun ne može biti glavni.'`.
- **Inače, kad je `NEW.is_dedicated` i `NEW.is_primary`:**
  - postavi `NEW.is_primary := false`;
  - ako partner nema drugi glavni račun (`id <> NEW.id`), postavi `is_primary = true` na njegov najstariji običan račun (`id <> NEW.id`, `created_at`, pa `id`), ako postoji.
- Migracija se ponavlja bez greške: `add column if not exists`, ograničenje se briše pa ponovo dodaje, `create or replace` za funkciju, `drop trigger if exists` za trigger.

- [ ] **Step 1: Napiši test.** Svaki slučaj sa `raise notice 'N ok'`:
  1. Nov račun ima `is_dedicated = false`.
  2. Insert namenskog sa `is_primary = true`, kod partnera bez drugih računa: sačuvan je sa `is_primary = false`, i partner nema glavni.
  3. Partner A ima račune a1 (glavni, stariji) i a2 (običan). `update a1 set is_dedicated = true`: a1 više nije glavni, a2 jeste.
  4. Partner B ima b1 (glavni) i namenski b2. `update b2 set is_primary = true` diže grešku `Namenski račun ne može biti glavni.` (uhvati je u `begin … exception`). b1 ostaje glavni.
  5. Direktan `update` koji zaobilazi trigger (`alter table … disable trigger partner_accounts_namenski`, unutar testa) i postavlja oba polja na true pada na ograničenju `partner_accounts_namenski_nije_glavni`. Trigger ponovo uključi.
  6. Partner C ima samo c1 (glavni). `update c1 set is_dedicated = true`: c1 nije glavni, partner nema glavni, nema greške.
- [ ] **Step 2: Pokreni na probnom klasteru bez migracije.** Test mora da padne, jer kolona ne postoji.
- [ ] **Step 3: Napiši migraciju.** Uz migraciju ide komentar sa razlogom (bolovanje, ne podleže blokadi) i datumom 2026-12-03.
- [ ] **Step 4: `run.sh … twice`.** Očekuje se `apply 1: ok`, `apply 2: ok`, `ALL TESTS PASSED`. Provera mutacija: bez promocije (slučaj 3) i bez `raise` (slučaj 4) test pada. LF provera oba fajla.
- [ ] **Step 5: Commit.** `feat(partneri): namenski račun nikad nije glavni (baza)`

### Task 2: Pravila u servisima i NBS

**Files:**
- Modify: `src/services/partnerAccountChoice.ts`, `src/services/registerAccounts.ts`, `supabase/functions/lookup-pib/nbsRegister.ts`
- Test: `src/services/partnerAccountChoice.test.ts`, `src/services/registerAccounts.test.ts`, `src/services/nbsRegister.function.test.ts`

**Interfaces:**
- Produces, u `partnerAccountChoice.ts`:
  - `PartnerAccountLite.is_dedicated?: boolean | null`
  - `isDedicated(a: { is_dedicated?: boolean | null }): boolean`
  - `defaultAccount(accounts)`: glavni običan račun, inače prvi običan, inače `null`.
  - `DEDICATED_SUFFIX = ' · namenski'`
  - `accountSuffix(a): string`: `DEDICATED_SUFFIX` ili `''`.
  - `becomesPrimary(ordinaryAlready: number, dedicated: boolean): boolean`: true samo kad nije namenski i `ordinaryAlready === 0`.
- Produces, u `nbsRegister.ts`:
  - `RegisterCompany.accounts[i].dedicated: boolean`, `true` kad `/не\s*подлеже/i.test(row.blockable)`.
  - `isDedicatedRow(r: RegisterRow): boolean`
- Produces, u `registerAccounts.ts`:
  - `RegisterAccount` dobija `dedicated?: boolean`.
  - `AccountInsert` dobija `is_dedicated: boolean`.
  - Potpis `accountRows` se menja u `accountRows(partnerId, ordinaryCount: number, toAdd)`. `is_primary` = `becomesPrimary(ordinaryCount + običnih već dodatih u ovom pozivu, dedicated)`.
  - `accountsToMarkDedicated(existing: { id: string; account_number: string | null; is_dedicated?: boolean | null }[], fromRegister: RegisterAccount[]): string[]`. Vraća id-jeve postojećih računa koje registar vodi kao namenske, a još nisu označeni. Brojevi se porede preko `canonicalAccount`. Funkcija nikad ne vraća račun da mu se oznaka skine.

- [ ] **Step 1: Testovi.**
  - `defaultAccount`:
    - `[{glavni namenski}, {običan}]` vraća običan;
    - `[{namenski}]` vraća `null`;
    - `[{namenski}, {običan b}, {običan c}]` bez glavnog vraća b.
  - `chooseAccount`: prenet račun koji je namenski ostaje izabran (`accountId` tog računa). Bez prenetog računa, a sa samo namenskim, vraća `null`.
  - `accountSuffix`: vraća `' · namenski'` i `''`.
  - `accountRows('p', 0, [namenski, običan, običan])`: `is_primary` po redu je `[false, true, false]`, a `is_dedicated` je `[true, false, false]`.
  - `accountRows('p', 1, [običan])`: glavni nije.
  - `accountsToMarkDedicated`:
    - `[{id:'x','105-1-11', false}]` sa registrom `[{account:'105-0000000000001-11', dedicated:true}]` vraća `['x']`;
    - već označen vraća `[]`;
    - registar kaže `dedicated:false` za ručno označen račun: vraća `[]`, oznaka se ne skida.
  - `companyFromRows`: red sa `blockable: 'Не подлеже блокади'` daje `dedicated: true`, a `'Подлеже блокади'` daje `false`. Postojeći `toEqual` nad `accounts` dopuni poljem `dedicated`.
- [ ] **Step 2: Testovi padaju.**
- [ ] **Step 3: Implementacija.**
  - Ažuriraj zaglavni komentar u `registerAccounts.ts`: pravilo glavnog više nije `accounts.length === 0`.
  - U `lookup-pib/index.ts` nema izmene, jer `...company` već prenosi `accounts`. Proveri to.
- [ ] **Step 4: `npx tsc --noEmit` i ova tri test fajla prolaze.** Ako promena potpisa `accountRows` sruši `tsc` na mestima poziva (`RegisterAccountsPanel`), privremeno prosledi broj svih računa. Task 5 to ispravlja.
- [ ] **Step 5: Commit.** `feat(partneri): pravila namenskog računa i oznaka iz registra NBS`

### Task 3: Liste računa i podrazumevani izbor u dijalozima

**Files:**
- Modify:
  - `src/components/TransactionDialog.tsx` (oko 553–575, 1874)
  - `src/components/BulkImport.tsx` (717, 1067, 2868–2872, 3720)
  - `src/components/BankStatementDialog.tsx` (501, 3539, 3750)
  - `src/components/InvoiceDialog.tsx` (882, 935, 1974)
  - `src/pages/Reports.tsx` (204, 712)
- Test: proširi postojeće render testove ovih komponenti. `InvoiceDialog.partnerAccount.render.test.tsx` i druge pronađi sa `ls src/components/*.render.test.tsx`.

**Interfaces:**
- Consumes: `defaultAccount`, `accountSuffix`, `becomesPrimary`, `isDedicated` iz Task 2.

**Izmene:**
- Svaki `select` nad `partner_accounts` koji ima nabrojane kolone dobija i `is_dedicated`.
- Svaki inline izbor `find(a => a.is_primary) || accounts[0]` ide kroz `defaultAccount`. To su `TransactionDialog` 569 i `defaultValue` u `BulkImport` 2868. Račun sa stavke izvoda i dalje prvi pobeđuje.
- Svaka `<option>` računa partnera dobija `accountSuffix(acc)` posle broja i banke.
- `InvoiceDialog` 935: `is_primary` je `becomesPrimary(broj običnih među partnerAccounts, false)`.
- `BulkImport` 955 i dalje upisuje `is_primary: false`.
- `company_bank_accounts` se ne dira.

- [ ] **Step 1: Render testovi.**
  - `TransactionDialog`: nova transakcija za partnera čiji je glavni račun namenski (fixture: glavni namenski i običan) predlaže običan račun.
  - `InvoiceDialog`: opcija namenskog računa sadrži ` · namenski`. Nova faktura partnera sa samo namenskim računom ostavlja broj računa prazan.
  - `BulkImport` review: stavka bez računa u izvodu, kod partnera [namenski glavni, običan], predlaže običan.
- [ ] **Step 2: Testovi padaju.**
- [ ] **Step 3: Implementacija.**
- [ ] **Step 4: `tsc` i dirani testovi prolaze.**
- [ ] **Step 5: Commit.** `feat(partneri): namenski račun se ne predlaže i označen je u listama`

### Task 4: Kartica partnera

**Files:**
- Modify: `src/components/PartnerDialog.tsx`
- Test: `src/components/PartnerDialog.accountLookup.render.test.tsx`, plus novi `src/components/PartnerDialog.dedicated.render.test.tsx`

**Interfaces:**
- Consumes: `isDedicated`, `becomesPrimary`, `accountsToMarkDedicated` iz Task 2. Odgovor `lookup-pib` sada nosi `accounts[i].dedicated`.

**Izmene:**
- **Red računa.** Uz namenski račun stoji oznaka `Namenski`, sa `title` jednakim tekstu objašnjenja. Objašnjenje se ispisuje jednom ispod liste, kad partner ima bar jedan namenski račun.
- **Dugme za oznaku.** Pored svakog računa je `Označi kao namenski`, a za namenski `Nije namenski`. Dugme radi `update is_dedicated` i ponovo učitava listu.
- **`★ Postavi kao glavni`** se ne prikazuje uz namenski račun.
- **`setPrimary(id)`.** Prvo `update is_primary = true where id = id`. Ako to vrati grešku, prikaže se poruka iz baze i ništa drugo se ne menja. Tek posle toga `update is_primary = false where partner_id = pid and id <> id`.
- **Svaki insert računa** (`applyNbsAccount`, `addAccount`, NBS merge i snimanje novog partnera):
  - nosi `is_dedicated` iz registra (ručni unos: `false`);
  - nosi `is_primary = becomesPrimary(broj običnih računa partnera + običnih već dodatih u istom koraku, dedicated)`.
  - Kod novog partnera: kad je `initialAccountNumber` u registru namenski, ni on ne postaje glavni.
- **NBS provera u kartici.** Posle dodavanja novih računa, `accountsToMarkDedicated(postojeći, nbsResult.accounts)` i `update is_dedicated = true` za vraćene id-jeve. U merge dijalogu novi račun koji je namenski ima oznaku `namenski` pored broja.

- [ ] **Step 1: Render testovi.**
  - Oznaka i objašnjenje se prikazuju.
  - Namenski red nema „Postavi kao glavni“.
  - Klik na `Označi kao namenski` šalje `update` sa `{ is_dedicated: true }`.
  - `setPrimary` koji baza odbije (mock vrati `{ error: { message: 'Namenski račun ne može biti glavni.' } }`) prikazuje poruku i NE šalje drugi `update`.
  - NBS za novog partnera vraća `[{namenski}, {običan}]`: insert redovi imaju `is_primary` `[false, true]`.
  - NBS za postojećeg partnera, čiji račun registar vodi kao namenski: šalje se `update is_dedicated true` za njegov id.
- [ ] **Step 2: Testovi padaju.**
- [ ] **Step 3: Implementacija.**
- [ ] **Step 4: `tsc` i dirani testovi prolaze.**
- [ ] **Step 5: Commit.** `feat(partneri): oznaka namenskog računa u kartici partnera`

### Task 5: Masovno preuzimanje iz registra

**Files:**
- Modify: `src/services/registerAccounts.ts` (`runRegisterAccounts`, `RegisterRunSummary`, `recordOutcome`), `src/components/RegisterAccountsPanel.tsx`
- Test: `src/services/registerAccounts.test.ts`, `src/components/RegisterAccountsPanel.render.test.tsx`

**Interfaces:**
- Consumes: `accountsToMarkDedicated`, `accountRows(partnerId, ordinaryCount, toAdd)` iz Task 2.
- Produces:
  - `RegisterRunSummary.markedDedicated: number`;
  - `loadAccounts` u panelu vraća `{ id, account_number, is_dedicated }[]`;
  - nova zavisnost `markDedicated(ids: string[]): Promise<void>`, prosleđuje se u `runRegisterAccounts` kao i `insertAccounts`.

**Izmene:**
- Za svakog partnera: `accountRows` sa brojem njegovih običnih računa, pa `accountsToMarkDedicated`, pa `markDedicated`.
- Sažetak ispisuje `Označeno kao namenski: N` (ostali redovi sažetka ostaju isti).
- Partner kod koga nema šta da se doda, ali ima račun za obeležavanje, ne računa se kao „bez promene“.

- [ ] **Step 1: Testovi.**
  - Run sa partnerom koji ima `105-0000000000001-11` (neoznačen), a registar ga vodi kao namenski, zove `markDedicated(['id'])`, i `markedDedicated` je 1.
  - Ponovni run ne zove ništa.
  - Panel prikazuje `Označeno kao namenski: 1`.
- [ ] **Step 2: Testovi padaju.**
- [ ] **Step 3: Implementacija.**
- [ ] **Step 4: Ceo suite** (komanda iz Global Constraints): 0 palih.
- [ ] **Step 5: Commit.** `feat(partneri): registar NBS obeležava namenske račune kod svih partnera`
