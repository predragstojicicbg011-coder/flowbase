# Namenski račun nikad nije glavni račun partnera

Datum: 2026-12-03. Važi za FlowBase, MCFlow (spajanjem iz FlowBase-a) i Mintflow (port, engleski UI).

## Zašto

Firme imaju namenski račun za refundaciju bolovanja, koji ne podleže blokadi. Na njega se
dobavljaču ne plaća. Danas aplikacija za glavni račun proglašava prvi sačuvani račun, a kad
nijedan nije označen, nudi prvi po redu. Tako namenski račun može da postane glavni i da se
ponudi na fakturi, transakciji, u importu i na nalogu za plaćanje. Nijedna firma nema samo
namenski račun, pa je glavni uvek jedan od običnih.

Vlasnikov zahtev (2026-12-03): račun dobija oznaku namenski, takav račun se nikad ne nudi kao
glavni i ne može biti označen kao glavni. Izabran je pristup A: oznaka dolazi iz NBS registra
i može se postaviti ručno.

## Pristupi

- **A, izabran.** Oznaka se upisuje iz NBS registra (kolona „Подлеже/не подлеже блокади“) i
  postoji ručni prekidač. FlowBase/MCFlow „Preuzmi račune iz registra NBS“ obeležava i
  postojeće račune. Mintflow dobija `lookup-pib` iz FlowBase-a.
- **B.** Samo ručno. Manje posla, ali postojeće namenske račune vlasnik nalazi sam.

## Pravila

1. **Kolona.** `partner_accounts.is_dedicated boolean not null default false`.
2. **Baza čuva pravilo**, nezavisno od toga ko upisuje: aplikacija, import, SEF ili stari
   klijent.
   - Ograničenje: namenski račun nikad nije `is_primary`.
   - Kad se upiše namenski račun sa `is_primary = true`, baza tiho skine oznaku glavnog.
     Primeri: nov namenski račun, ili glavni račun koji upravo postaje namenski.
   - Ako partner time ostane bez glavnog, glavni postaje njegov najstariji običan račun, ako
     postoji (`created_at`, pa `id`).
   - Izričit pokušaj da se postojeći namenski račun označi kao glavni odbija se greškom
     „Namenski račun ne može biti glavni.“
3. **Podrazumevani račun** je glavni običan račun, inače prvi običan, inače nijedan. Namenski
   se nikad ne nudi sam. Partner koji ima samo namenske račune ostaje bez predloga.
4. **Račun koji dokument sam navodi i dalje pobeđuje**, i kad je namenski. Faktura, transakcija
   ili stavka izvoda koja ga navodi zadržava ga. Aplikacija ga samo ne predlaže.
5. **Nov račun postaje glavni** samo ako nije namenski i partner još nema nijedan običan račun.
   Računaju se i računi koji se upisuju u istom koraku. Ovo važi za karticu partnera, unos
   fakture, NBS i masovno preuzimanje iz registra.
6. **Kartica partnera.**
   - Uz namenski račun stoji oznaka „Namenski“, a u Mintflow-u „Dedicated“.
   - Prekidač glasi „Označi kao namenski“ / „Nije namenski“, a u Mintflow-u „Mark as dedicated“
     / „Not dedicated“.
   - Dugme „Postavi kao glavni“ se ne prikazuje uz namenski račun.
   - Kratko objašnjenje: „Namenski račun (ne podleže blokadi) ne nudi se za plaćanje i ne može
     biti glavni.“
7. **Padajuće liste računa** (faktura, transakcija, import, izvod, nalozi za plaćanje) uz
   namenski račun ispisuju „ · namenski“, a u Mintflow-u „ · dedicated“. Namenski račun ostaje
   izbor koji korisnik može ručno da napravi.
8. **NBS.**
   - `lookup-pib` uz svaki račun vraća `dedicated: boolean`. Vrednost je `true` kad registar
     kaže „Не подлеже блокади“.
   - Registar oznaku samo postavlja, nikad je ne skida. Ručno postavljena oznaka ostaje.
   - Provera u kartici partnera upisuje nove račune sa oznakom i obeležava postojeće račune
     koje registar vodi kao namenske.
   - Masovno preuzimanje radi isto za sve partnere. Sažetak broji i obeležene račune.
9. **Mintflow.**
   - `lookup-pib` se prenosi iz FlowBase-a, jer izvor nije u repozitorijumu, a funkcija je
     aktivna. Zadržava isti oblik odgovora.
   - Provera pozivaoca je Mintflow-ova: prijavljen korisnik koji vidi neku stranicu sa koje se
     otvara kartica partnera.
   - Panel za masovno preuzimanje iz registra prenosi se na engleskom, samo za administratora.

## Van obima

Računi firme (`company_bank_accounts`) se ne menjaju. Import ne pogađa namenski račun iz
izvoda. Vlasnik o tome nije ništa rekao, a stavka izvoda ne nosi tu informaciju.

## Odluke koje sam doneo sam (vlasnik ih nije video)

- Glavni prelazi na najstariji običan račun. Bez toga bi partner čiji je glavni postao namenski
  ostao bez glavnog, a kod plaćanja bi se nudio prvi po redu.
- Registar oznaku samo postavlja. Ručna oznaka na računu koji registar ne zna ne sme da nestane
  pri sledećoj proveri.
- Namenski račun ostaje u padajućim listama. Retko, ali dokument može da ga navede, i onda mora
  da se vidi.
- Mintflow dobija i panel za masovno preuzimanje. Bez njega postojeći namenski računi u
  Mintflow-u ostaju neobeleženi, a zbog njih je izmena i rađena.
