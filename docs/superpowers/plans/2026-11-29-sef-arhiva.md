# SEF arhiva pre početka knjiga — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** SEF invoices (purchase and sales) dated from 1 January of the books-start year up to the day before books start are pulled into an archive, shown on partner cards below the balance without touching it, linked to opening-balance invoices (with their PDF), and the SEF inboxes mark and let people ignore invoices whose turnover predates books start.

**Architecture:** A separate table `sef_archive` that no existing flow reads (approach A of the spec). One SQL matcher decides "this SEF invoice is that opening invoice"; it is used by the archive pull and by the regular inbox pulls. A linked archive invoice is written into `sef_inbox` as an `imported` row so the existing PDF/viewer/voided paths work unchanged. A new edge function `sef-archive` does the pull in resumable passes and serves PDFs on click. UI: Settings → SEF, partner card, both SEF inbox dialogs.

**Tech Stack:** CRA + React 19 + TypeScript (inline styles), Supabase Postgres (RLS, definer functions), Deno edge functions, Jest (`react-scripts test`), SQL tests under `supabase/tests`.

**Spec:** `docs/superpowers/specs/2026-11-29-sef-arhiva-design.md` (FlowBase repo). Read it before every task.

## Global Constraints

- Repo: FlowBase `C:\Users\Predrag PC\flowbase`, branch main; MCFlow `C:\Users\Predrag PC\mcflow` takes it only by merge (Task 9).
- UI copy: Serbian, Latin script, formal "vi", vocabulary from `docs/recnik.md` (add new terms there). Tests pin every sentence.
- No client name in `src/`/`public/`; no real names, PIBs, amounts or numbers in fixtures (invent; e-mails `@primer.rs`).
- RLS on every new table. Archive rows: read = `is_member()` + company access as other SEF tables; write = service role (edge function) only.
- Every definer function: `set search_path = public, pg_temp`, `revoke all … from public, anon`, a caller check inside.
- Administrator-only actions use `caller_is_administrator()` (migration 20261129090000). Ignoring a row uses `can_write_books()`.
- Edge functions check the caller AS the caller (anon client with the caller's token) BEFORE creating a service-role client (model: `supabase/functions/manage-user/index.ts`).
- The SEF key never reaches the browser. Automatic steps never fetch the document of a purchase invoice whose SEF status is `New` (it would turn Seen) — same rule as `src/services/sef/documentPrefetch.ts`.
- Migration file names: `supabase/migrations/20261130090000_…sql`, `20261130100000_…sql` (one per task that needs SQL), LF only, 0 CR bytes (`tr -cd '\r' < f | wc -c`). Never edit an applied migration (everything up to 20261129090000 is live).
- Proof per task: SQL tasks — throwaway PostgreSQL 18.6 from EMPTY with all migrations (preamble approach of the 20261129 work: `C:\Users\PREDRA~1\AppData\Local\Temp\claude\ee22d7af6f698026\f13dddee-36d1-447a-ada1-5c451ebe3c83\scratchpad\pozovi-pg`), new migration applied twice, its SQL test passing, mutation-checked. TS tasks — `npx tsc --noEmit`, the touched tests, and at the end of each task the full suite `CI=true npx react-scripts test --watchAll=false --no-cache --maxWorkers=3`. Edge functions — `npx --yes deno@2 check` on a scratchpad copy.
- Never: `git push`, any supabase command against a remote, a live database, reading `.env`/`.supabase-cli.env`, querying FlowBase/MCFlow GitHub remotes. No `add -A`, stash, reset, `checkout --`, amend, force. Commit by pathspec; trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Live facts the spec established (MCFlow): purchase overview `DeliveryDate` = turnover date (460/468); sent date (Belgrade) = issue date (509/509); 49 rows have no `DeliveryDate`. Turnover = UBL `ActualDeliveryDate` if known, else `delivery_date`, else sent date (Belgrade). Issue = UBL `IssueDate` if known, else sent date.

## Review Focus

1. A credit note: opening ledger amount negative, SEF amount positive → must match by absolute value, and never match a credit note to an invoice (document type must agree). Test in Task 2.
2. Two opening invoices of the same partner with the same number key (or the same amount and no number) → never auto-link; both become proposals. Test in Task 2.
3. Books start not set → no archive button, no inbox mark, no auto-link, the function refuses the pull with a Serbian sentence. Tests in Tasks 1, 3, 7, 8.
4. Re-running the archive pull (or a pass that stopped for time) → no duplicate archive rows, status refreshed with a new checked date, links kept. Test in Task 3/4.
5. An archive invoice whose PIB matches two partners (duplicate partners) → shown on both cards; a PIB with no partner → listed in Settings, never dropped silently. Tests in Tasks 6 and 7.

---

### Task 1: Books start, the opening-balance mark, and the "ignored" inbox state (SQL)

**Files:**
- Create: `supabase/migrations/20261130090000_pocetak_knjiga_i_zanemarene.sql`
- Create: `supabase/tests/pocetak_knjiga_i_zanemarene_test.sql`

**Interfaces:**
- Produces:
  - `public.books_start() returns date` (definer, `is_member()` required; reads `job_config.key = 'books_start'`; null when unset or unparsable).
  - `public.set_books_start(p_date date) returns void` (definer, `caller_is_administrator()` required; null clears).
  - `invoices.opening_balance boolean not null default false` — updatable only through `public.set_opening_balance(p_invoice_ids uuid[], p_value boolean) returns int` (definer, administrator only). Check whether `invoices` has column grants; if authenticated may update all columns, revoke update on this column (column-level) so only the function sets it.
  - `sef_inbox.state` gains `'ignored'` (replace the one `sef_inbox_state_known` constraint; keep its in-file self-check style from 20261125110000:435-440); columns `ignored_at timestamptz`, `ignored_reason text`; constraint: state 'ignored' ⇔ ignored_at not null.
  - `public.sef_inbox_ignore(p_ids uuid[]) returns int` — `can_write_books()` required; only rows `state='pending'` whose turnover date (rule in Global Constraints, using `delivery_date`, `sent_date`, and UBL dates if columns exist — else `delivery_date`/`sent_date`) is `< books_start()`; sets reason `'Promet pre početka knjiga'`; returns count changed.
  - `public.sef_inbox_unignore(p_ids uuid[]) returns int` — `can_write_books()`; ignored → pending.
  - `public.sef_turnover_date(r public.sef_inbox) returns date` (immutable helper used by Task 2 and the UI's select via a view or rpc; name may be a SQL function taking the columns instead).
  - Check `sef_inbox_guard_state()` and `sef_inbox_mark_imported`/link paths: an `ignored` row must not be importable or linkable until restored; existing transitions unchanged.

- [ ] **Step 1: Write the SQL test** covering: books_start null for non-member and when unset; set by administrator, refused for owner/manager; `opening_balance` not writable by a direct update from authenticated, writable via function by administrator only; ignore refuses non-book roles, refuses a row with turnover ≥ books start, refuses non-pending; unignore restores; an ignored row cannot be marked imported; constraint self-check.
- [ ] **Step 2: Run it on the throwaway cluster** → FAIL (functions missing).
- [ ] **Step 3: Write the migration** (in-file checks at the end, house style).
- [ ] **Step 4: Apply from empty + twice; run the test** → ALL PASSED; run every other SQL test → unchanged; mutation-check the role checks and the date comparison.
- [ ] **Step 5: Commit** `feat(sef): početak knjiga, oznaka početnog stanja i zanemarene fakture u sandučetu (baza)`.

### Task 2: The archive table and the opening matcher (SQL)

**Files:**
- Create: `supabase/migrations/20261130100000_sef_arhiva.sql`
- Create: `supabase/tests/sef_arhiva_test.sql`

**Interfaces:**
- Consumes: Task 1 (`books_start()`, `invoices.opening_balance`, `sef_turnover_date`).
- Produces:
  - Table `public.sef_archive`: `id uuid pk`, `company_id uuid not null`, `direction text check in ('purchase','sales')`, `sef_invoice_id bigint not null`, unique `(company_id, direction, sef_invoice_id)`, `document_number`, `document_type`, `partner_name`, `partner_vat_number`, `partner_registration_number`, `issue_date date`, `turnover_date date`, `sent_date timestamptz`, `due_date date`, `amount numeric`, `currency text`, `sef_status text`, `status_checked_at timestamptz not null`, `opening_invoice_id uuid null references invoices`, `proposal_invoice_ids uuid[] not null default '{}'`, `proposal_rejected_ids uuid[] not null default '{}'`, `overview_json jsonb`, `pdf_path text`, `pdf_saved_at timestamptz`. RLS: select for members with company access; no insert/update/delete for authenticated.
  - Table `public.sef_archive_runs` (or rows in `processor_sync_runs` via `claim_processor_sync` with providers `sef_archive_purchase` / `sef_archive_sales`): cursor per company+direction = last completed month and, for sales, the ids still to fetch. Pick one; record the choice in the report.
  - `public.sef_archive_upsert(p_company uuid, p_direction text, p_rows jsonb) returns jsonb` (service role only): insert/refresh by the unique key, refresh status + `status_checked_at`, never touch `opening_invoice_id`/rejections; SKIP any `sef_invoice_id` already in `sef_inbox` for that company+direction; returns `{inserted, refreshed, skipped_in_inbox}`.
  - `public.opening_match(p_company uuid, p_direction text, p_vat text, p_number text, p_doc_type text, p_amount numeric, p_currency text) returns table(invoice_id uuid, sure boolean)` — candidates among `invoices` with `opening_balance` true, `company_id = p_company`, type `expense` for purchase / `revenue` for sales, partner whose `pib` = p_vat, same currency. Rules (spec §3): sure ⇔ same `invoice_number_key`, |amount| equal within 0.01, same document kind (invoice vs credit note) AND exactly one such candidate; proposals (sure=false): same number key with another amount; same amount and one key contains the other; opening invoice without number and same amount. Two sure candidates → both returned as proposals.
  - `public.sef_archive_link(p_company uuid) returns jsonb` (service role): for every unlinked archive row, run `opening_match`; a single sure match → create a `sef_inbox` row (`state='imported'`, `imported_invoice_id`, copy of the archive's header columns and overview_json, `direction`) and delete the archive row (it is no longer archive); otherwise store proposals (minus rejected). Returns counts.
  - `public.sef_archive_decide(p_archive_id uuid, p_invoice_id uuid, p_accept boolean) returns void` (administrator): accept → same move into `sef_inbox` as above; reject → append to `proposal_rejected_ids`, remove from proposals.
  - `public.sef_inbox_link_opening(p_company uuid) returns int` (service role): pending inbox rows with turnover < `books_start()` and a single sure `opening_match` → `state='linked'` to that invoice the same way the existing manual link does (find the existing link function/columns: `linked_at`, `imported_invoice_id` or the link column used by `linkInvoiceToSef` in `src/services/sef/invoiceDocuments.ts:178`). No-op when books start is null.
  - `public.sef_archive_unmatched_partners() returns table(direction text, partner_vat_number text, partner_name text, invoices int)` (members): archive rows whose VAT number matches no partner.
- [ ] **Step 1: SQL test** with invented data: a sure match moves the row into `sef_inbox` as imported and out of the archive; credit note vs invoice never matches; negative ledger credit note matches a positive SEF credit note; two same-key opening invoices → proposals only; remainder amount → proposal; no-number opening invoice → proposal; rejected proposal not re-proposed after a re-link; upsert twice → no duplicates, status refreshed; a `sef_invoice_id` already in the inbox is skipped; non-admin cannot decide; authenticated cannot write the archive; `sef_inbox_link_opening` no-op without books start, links a single sure match, leaves ambiguous ones pending.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: From empty + twice; test ALL PASSED; other SQL tests unchanged; mutants** (drop the doc-kind check, drop "exactly one", flip abs) each caught.
- [ ] **Step 5: Commit** `feat(sef): arhiva faktura pre početka knjiga i prepoznavanje početnog stanja (baza)`.

### Task 3: Edge function `sef-archive` — purchase pass, PDFs

**Files:**
- Create: `supabase/functions/sef-archive/index.ts` (thin), `supabase/functions/sef-archive/archive.ts` (pure logic, no imports)
- Test: `src/services/sefArchive.function.test.ts` (loader pattern of `src/services/manageUser.function.test.ts`)

**Interfaces:**
- Consumes: Task 2 SQL; the SEF key/base-URL reading and `purchase-invoice/overview` call shape from `supabase/functions/sef-pull/index.ts`; PDF fetch and storage from `supabase/functions/sef-fetch-invoice/index.ts` and `src/services/sef/sefPdf.ts` (bucket `sef-pdf`).
- Produces: POST body `{ action: 'pull', direction: 'purchase' | 'sales' }` → `{ done: boolean, month: 'YYYY-MM' | null, inserted, refreshed, skipped_in_inbox, linked, proposals, message }`; `{ action: 'pdf', archiveId }` → `{ path }` (signed-URL use is the UI's); `{ action: 'opening-pdfs' }` → `{ saved, skipped_new, failed }`. Pure helpers in `archive.ts`: `archivePeriod(booksStart: string): { from: string; to: string }` (1 Jan of the books-start year … day before books start), `nextMonth(cursor: string | null, period) : { from: string; to: string } | null`, `turnoverDate(row)`, `issueDate(row)`, and the Serbian refusal sentences.
- Rules: `pull` and `opening-pdfs` require `caller_is_administrator()`; `pdf` requires `is_member()`. Books start null → refuse `'Početak knjiga nije podešen. Upišite ga u Podešavanjima → SEF.'` One month per call for purchase (overview `dateFrom/dateTo` = that month), then `sef_archive_upsert`, then `sef_archive_link`. `pdf` on a purchase row whose `sef_status` is `New` requires `confirmSeen: true` in the body, else answers `{ needsConfirm: true }`. `opening-pdfs`: `sef_inbox` rows imported to an `opening_balance` invoice with no `pdf_path`, status not `New`, at most N per call within a time budget.
- [ ] **Step 1: Function test** (pure helpers + handler with a fake fetch/clients): period for books start 2026-11-01 = 2026-01-01..2026-10-31; refuses a non-admin pull before any service client exists (assert the service factory was never called); refuses with books start null; a month pass calls overview with that month and then upsert then link; `pdf` on a New purchase row without confirm → needsConfirm and no SEF document call; `opening-pdfs` skips New.
- [ ] **Step 2: Run** `CI=true npx react-scripts test --watchAll=false --no-cache src/services/sefArchive.function.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Tests pass; deno check; full suite.**
- [ ] **Step 5: Commit** `feat(sef): funkcija sef-archive, ulazne fakture i PDF na klik`.

### Task 4: `sef-archive` — sales pass

**Files:** Modify `supabase/functions/sef-archive/index.ts`, `archive.ts`; test `src/services/sefArchive.function.test.ts`.

**Interfaces:**
- Consumes: from `supabase/functions/sef-pull-sales/salesInvoice.ts` the calls and readers (`idsUrl`, `readIds`, `readStatus`, `headerFromUbl`, `choosePdf`, `salesPdfPath`, `MIN_GAP_MS`, retry/pace helpers) — import or copy into `archive.ts` per how the functions share code today (check whether a `_shared` dir exists; if not, copy only what is needed and say so).
- Rules: ALL statuses (`PULLED_STATUSES` plus `VOIDED_STATUSES`). Per month: list ids per status, skip ids already in `sef_inbox` (sales) or archive (unless refreshing status), then per id status + XML (header, amount, partner VAT); PDF is NOT fetched in the pull (on click only — spec decision 3), except for rows that `sef_archive_link` moves to the inbox (those get their PDF via `opening-pdfs`). Time budget per call like `sef-pull-sales` (110 s), `MIN_GAP_MS` between SEF calls, ≤ 40 new invoices per call; `done:false` while ids remain; cursor survives between calls.
- [ ] Steps 1–5 as Task 3: test that voided statuses are listed, the 40-per-call cap and `done:false`, the cursor resumes without re-fetching finished ids, refresh updates status. Commit `feat(sef): arhiva izlaznih faktura sa svim statusima`.

### Task 5: The regular pulls link opening invoices by themselves

**Files:** Modify `supabase/functions/sef-pull/index.ts`, `supabase/functions/sef-pull-sales/index.ts`; tests in their existing function tests (`src/services/sefSales.function.test.ts` and the purchase pull's test if one exists; else add `src/services/sefPull.function.test.ts`).

**Interfaces:** Consumes `sef_inbox_link_opening(p_company)` (Task 2). After a successful upsert in each pass, call it once per company; its count goes into the pass result as `linked_opening`. A failure of this call is reported in the result and does not fail the pass.
- [ ] Steps: test the call happens after upsert and its failure is non-fatal → fail → implement → pass + deno check → commit `feat(sef): povlačenje samo povezuje fakture iz početnog stanja`.

### Task 6: Settings → SEF: books start, archive pull, unmatched partners, proposals

**Files:**
- Modify: `src/components/SefSettingsTab.tsx`
- Create: `src/components/SefArchivePanel.tsx`, `src/components/OpeningProposals.tsx`, `src/services/sef/archiveClient.ts`
- Test: `src/components/SefArchivePanel.render.test.tsx`, `src/components/OpeningProposals.render.test.tsx`

**Interfaces:**
- Consumes: `books_start()`, `set_books_start`, `sef_archive_unmatched_partners()`, `sef_archive_decide`, table `sef_archive` (proposals = rows with non-empty `proposal_invoice_ids`), function `sef-archive` actions `pull` / `opening-pdfs`.
- Produces: `archiveClient.ts` — `loadBooksStart(client): Promise<string | null>`, `saveBooksStart(client, date: string | null)`, `runArchivePass(client, direction): Promise<PassResult>`, `loadProposals(client)`, `decideProposal(client, archiveId, invoiceId, accept)`, `loadUnmatched(client)`.
- Behaviour: administrator only (others see the date read-only and nothing else). Button label `Povuci fakture od 01.01. do 31.10.2026` built from books start (`archivePeriod`). While Settings is open the panel keeps calling `pull` (purchase until done, then sales until done), shows progress per month and counts, can be stopped; then calls `opening-pdfs` until nothing is left. A refusal is shown as the function's sentence. Proposals list: SEF invoice (date, number, partner, amount) beside each candidate opening invoice, buttons `Poveži` / `Nije ista`. Unmatched list: PIB, name, count.
- [ ] Steps: render tests (non-admin sees no button; admin with no books start sees the date field and no pull button; a pass loop that stops on `done`; stop button; a proposal accept calls decide with accept=true; Serbian sentences pinned) → fail → implement → pass + full suite → commit `feat(sef): podešavanje početka knjiga, povlačenje arhive i potvrda povezivanja`.

### Task 7: Partner card section

**Files:** Modify `src/services/loadPartnerCard.ts`, `src/components/PartnerCardDialog.tsx`, `src/services/partnerCardPrint.ts`; tests `src/services/loadPartnerCard.test.ts`, `src/components/PartnerCardDialog.render.test.tsx`, `src/services/partnerCardPrint.test.ts`.

**Interfaces:** `PartnerCardData.archive: ArchiveCardRow[]` where `ArchiveCardRow = { id: string; direction: 'purchase' | 'sales'; date: string | null; number: string | null; amount: number | null; currency: string | null; status: string | null; hasPdf: boolean; isNew: boolean }`. Read from `sef_archive` where `partner_vat_number` = the partner's `pib` (and company), independent of the card's Od/Do and of the card currency; empty when the partner has no PIB or books start is null. The balance (`buildPartnerCard`) is NOT given these rows.
- Section title: `Fakture sa SEF-a pre {dd.mm.yyyy} (ne ulaze u saldo)`; columns date, broj, ulazna/izlazna, iznos u valuti fakture, SEF status via `sefStatusWord`; PDF button calls `sef-archive` `pdf`; for `isNew` purchase rows it first asks `SEF će ovu fakturu označiti kao viđenu. Nastaviti?`. Print of the card includes the section; IOS (`iosStatement.ts`) does not.
- [ ] Steps: tests (balance unchanged with archive rows present; section shown regardless of Od/Do; two partners with the same PIB both get the rows; New confirm path; print contains section, IOS does not) → fail → implement → pass + full suite → commit `feat(kartica): fakture sa SEF-a pre početka knjiga ispod salda`.

### Task 8: Both SEF inboxes — mark, Zanemari, Zanemarene

**Files:** Modify `src/components/SefInboxDialog.tsx`, `src/components/SefSalesInboxDialog.tsx`; create `src/services/sef/beforeBooks.ts`; tests `src/services/sef/beforeBooks.test.ts`, `src/components/SefInboxDialog.ignore.render.test.tsx`, `src/components/SefSalesInboxDialog.ignore.render.test.tsx`.

**Interfaces:** `beforeBooks.ts` — `turnoverOf(row): string | null` (rule in Global Constraints), `isBeforeBooks(row, booksStart: string | null): boolean`. Uses `books_start()`, `sef_inbox_ignore`, `sef_inbox_unignore`.
- Behaviour (only when books start is set): pending rows with turnover before it show the mark `Promet pre {dd.mm.yyyy}`; row action `Zanemari`; header action `Zanemari sve sa prometom pre {dd.mm.yyyy}` (count in the confirmation); new tab `Zanemarene` with `Vrati`; ignored rows never appear among pending and never in counts of waiting invoices (check every count/badge that reads pending rows, incl. the SEF status badge and any dashboard counter). Only `can_write_books` roles see the actions.
- [ ] Steps: tests (no mark without books start; mark and actions with it; bulk ignores only marked rows; restore; manager sees no action; counts exclude ignored) → fail → implement → pass + full suite → commit `feat(sef): sanduče označava fakture sa prometom pre početka knjiga i nudi Zanemari`.

### Task 9: Into MCFlow

**Files:** MCFlow merge; create `C:\Users\Predrag PC\mcflow\supabase\client\pocetno_stanje_oznaka_2026-11-01.sql`.

- [ ] **Step 1:** `git -C "C:\Users\Predrag PC\mcflow" fetch flowbase main`; `git -C "C:\Users\Predrag PC\mcflow" merge --no-ff flowbase/main -m "Merge flowbase: SEF arhiva pre početka knjiga"`. Never stage the autocrlf `supabase/` noise; new supabase files LF in the working copy.
- [ ] **Step 2:** Client SQL (he runs it in the SQL Editor after db push): `select public.set_books_start('2026-11-01')` is administrator-only and the SQL Editor runs as postgres — so write `job_config` directly, idempotent; set `opening_balance = true` on invoices whose `tags` contain `'Početno stanje 01.11.2026'`; end with read-only counts (marked invoices by type; must equal the opening script's totals: 537 bills + 6 credit notes for expense). Prove it on the throwaway cluster against a synthetic copy.
- [ ] **Step 3:** MCFlow tsc, full suite, build; SQL tests from empty with MCFlow's migration list (it has the extra `20261125120000`).
- [ ] **Step 4:** Commit the client SQL in MCFlow `chore(mcflow): početak knjiga 01.11.2026 i oznaka početnog stanja`.

### Task 10: Closing a pre-books invoice from a statement (SQL + service)

**Execution order:** Tasks 1–8, then 10, 11, then 9 (the merge stays last).

**Files:** Create `supabase/migrations/20261130110000_zatvaranje_fakture_pre_pocetka_knjiga.sql`, `supabase/tests/zatvaranje_pre_pocetka_test.sql`, `src/services/sef/preBooks.ts` (+ `preBooks.test.ts`).

**Interfaces:**
- Consumes: Tasks 1–2 (`sef_archive`, `sef_inbox.state='ignored'`, `turnover_date`, `opening_balance`, `books_start()`).
- Produces:
  - `public.pre_books_candidates(p_partner_id uuid, p_direction text) returns table(source text, source_id uuid, document_number text, document_type text, issue_date date, amount numeric, currency text, sef_status text)` — `is_member()`; archive rows whose VAT = the partner's `pib`, plus `ignored` inbox rows of that partner (PIB) and direction; `source` in ('archive','ignored').
  - `public.book_pre_books_invoice(p_source text, p_source_id uuid, p_partner_id uuid, p_amount_rsd numeric, p_amount_eur numeric) returns uuid` — `can_write_books()`; creates the invoice from the SEF row: type expense (purchase) / revenue (sales), number, partner, invoice_date = issue date, due date, amount + currency + the given book amounts, document type (invoice / credit note), `pl_impact = false`, `opening_balance = true`, tag `'Početno stanje — dodato iz izvoda'`; an archive row moves into `sef_inbox` as `imported` to that invoice (same move as `sef_archive_decide` accept) and leaves the archive; an ignored inbox row becomes `imported` to it. Refuses a source already booked. Returns the invoice id. The payment link is then made by the existing statement code, unchanged.
  - `preBooks.ts`: `loadPreBooksCandidates(client, partnerId, isExpense): Promise<PreBooksCandidate[]>`, `bookPreBooks(client, candidate, partnerId, bookDate): Promise<string>` (computes RSD/EUR book amounts with the same rate helper the statement uses — `makeBooker` / NBS rate — for the invoice's date and currency), `matchPreBooks(row: RecognitionRow, candidates): PreBooksCandidate | null` (same number-key rule as `invoice_number_key` and |amount| within 0.01; exactly one, else null).
- [ ] Steps: SQL test (books an archive row and an ignored row; refuses non-book roles; refuses twice; credit note keeps its type; the booked invoice is in `v_invoice_status` unpaid, `pl_impact` false, opening true; the archive row is gone and the inbox row imported) → fail → migration → pass, from empty + twice, mutants → jest for `preBooks.ts` (number key incl. Serbian letters, two candidates → null) → commit `feat(sef): faktura pre početka knjiga se zatvara iz izvoda kao naknadno početno stanje`.

### Task 11: Statement screens offer and recognize pre-books invoices

**Files:** Modify `src/components/BankStatementDialog.tsx`, `src/components/BulkImport.tsx`, `src/services/statementRecognition.ts` (only if recognition's result type needs a new kind); tests `src/components/BankStatementDialog.preBooks.render.test.tsx`, `src/components/BulkImport.preBooks.render.test.tsx`.

**Interfaces:** Consumes Task 10 (`loadPreBooksCandidates`, `bookPreBooks`, `matchPreBooks`).
- Behaviour (only when books start is set): wherever a line picks the invoice it closes, after the regular open invoices a group of pre-books candidates of the line's partner and direction, in another colour (amber/neutral token from the dialog palette, not red/green), each labelled `pre {dd.mm.yyyy}` (books start) — never mixed into the regular list or its search ranking. Choosing one: on save, `bookPreBooks` first, then the existing link code with the new invoice id. Recognition (`recognize` in BulkImport): a row with no regular open-bill match gets `matchPreBooks`; a match is proposed, never auto-accepted, with the sentence `Faktura {broj} iz perioda pre {dd.mm.yyyy} — zatvaranjem se dodaje u početno stanje.` Credit notes follow the existing credit-note rules.
- [ ] Steps: render tests (group shown after regular ones with its label; not shown without books start; choosing one books then links; recognition proposes it with the sentence and does not accept it by itself; regular match still wins over a pre-books one) → fail → implement → full suite → commit `feat(izvodi): izvod nudi i prepoznaje fakture iz perioda pre početka knjiga`.

## Deploy order for the owner (both repos, FlowBase first)
functions deploy `sef-archive`, `sef-pull`, `sef-pull-sales` → db push (three migrations: 20261130090000, 20261130100000, 20261130110000) → (MCFlow only) client SQL in the SQL Editor → git push. Before db push, read-only: `select state, count(*) from public.sef_inbox group by state;`.
