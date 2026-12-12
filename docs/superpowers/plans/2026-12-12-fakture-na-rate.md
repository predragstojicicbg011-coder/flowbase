# Fakture na rate i raspoređen trošak — port iz Mintflow-a u FlowBase

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** FlowBase gets the same instalment invoices and spread cost that Mintflow shipped on 2026-12-12. This is a port of the behaviour, not of the files.

**Source of truth.** Everything below is in `C:/Users/Predrag PC/mintflow`. Read it, never modify it.
- The design: `docs/superpowers/specs/2026-12-11-instalment-invoices-design.md`.
- The rulings made while building, which are binding: `docs/superpowers/notes/2026-12-11-instalment-invoices-rulings.md`.
- The shipped end state: `git -C "C:/Users/Predrag PC/mintflow" diff 5770e83 c098704 -- src supabase`. Port the END state. The migrations at `c098704` already contain every fix-wave rule:
  - only the bill's own-cost payments are muted (`tx_subtype` expense, `cf_type` not accrual, same sign);
  - `spread_prior_pl` keeps the first-ON value and is never flipped later;
  - `spread_later_muted_tx_ids`;
  - the `v_back` rule, including the later-payment-not-free case;
  - `PLAN_NO_USD`, on set and on a plain edit.
- The three Mintflow migrations: `supabase/migrations/20270123090000_*`, `20270123100000_*`, `20270123110000_*`. Their tests are `supabase/tests/instalment_invoices_{schema,spread,due_now}_test.sql`.

**Target:** `C:/Users/Predrag PC/flowbase`, local `main`. Read `docs/NADOGRADNJA.md` first.

## Global Constraints

- FlowBase shares no history with Mintflow. Never copy Mintflow's migration files or their version numbers. The new migrations are `20261212090000_*`, `20261212100000_*` and `20261212110000_*`, with Serbian snake_case names in FlowBase's style.
- Schema changes are made only in FlowBase. Migrations carry no client data. No file in `src/`, `public/` or `supabase/` may name a client, a customer, a supplier or an employee, or use a real figure.
- **Books.** FlowBase keeps its books in RSD, with EUR at the NBS rate (`amount_rsd`, `amount_eur`). Wherever Mintflow splits or sums `amount_usd`, FlowBase does the same for BOTH `amount_rsd` and `amount_eur`:
  - an even split in cents, with the remainder on the last row;
  - the same sign rule;
  - a refusal when either book amount is null: `SPREAD_NO_BOOK` / `PLAN_NO_BOOK`, worded like Mintflow's `*_NO_USD`, in Serbian.
  - The view's `*_usd` outputs become `*_rsd` and `*_eur` (`due_now_rsd`, `due_now_eur`, and an `open_rsd` / `open_eur` per instalment). The client reads whichever book FlowBase's existing code reads at that place.
- **Payroll.** FlowBase has no `payroll_posting_id`. Find how FlowBase recognises a payroll parent and its children (`parent_invoice_id` plus FlowBase's own payroll marker; read `20261008131000_payroll_without_research_and_transport.sql` and FlowBase's payroll service). Use that in `SPREAD_PAYROLL`, in the `PARENT_PL` guard and in their tests.
- FlowBase's supplier-number trigger has no payroll exemption, so the child exemption is the first exemption there.
- Port only what FlowBase has. FlowBase has no `atlas_base` / Home Atlas: skip that section and say so in the report.
- The UI is in Serbian Latin and follows FlowBase's existing voice:
  - toggles `Rasporedi trošak` and `Plaćanje na rate`;
  - badges `12 mes.` and `3/12 plaćeno`;
  - `Dospelo sada:`.
  - Every other new sentence is translated in the same register and listed in the report.
- Every new table or column follows FlowBase's RLS rules. Migrations use `lock_timeout` like Mintflow's.
- Files under `supabase/` are LF with 0 CR, counted in bytes: `git show HEAD:<f> | tr -cd '\r' | wc -c`.
- Commits are made by explicit pathspec with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - Never use `git add -A`, stash, reset, amend, rebase or `checkout --`. Never push.
  - Never touch a live database, and never run `npx supabase` against a linked project.
- Jest: `CI=true npx react-scripts test --watchAll=false --no-cache "<pattern>"`.
- The database proof is a throwaway PG 18 cluster (on PATH) on a free port, under the session scratchpad. Copy and adapt the Mintflow kit at `C:/Users/Predrag PC/AppData/Local/Temp/claude/ee22d7af6f698026/f13dddee-36d1-447a-ada1-5c451ebe3c83/scratchpad/inst-pg/` if it still exists, or the reviewer's `final-review-pg/`. Delete the kit at the end.

## Review Focus

1. A cost is never lost or doubled through OFF, delete, a shared payment, an FX gain or a refund. Port all the Mintflow spread-test cases, including section 22.
2. Both book columns sum exactly to the bill's amounts in every split.
3. Payroll parents are untouched, and the `PARENT_PL` guard sees FlowBase's payroll correctly.
4. The migrations apply on MCFlow's chain too. MCFlow has its own migrations on top of FlowBase's, among them `20261104120000_mcflow_sales_and_payorders.sql` and the payorders and odobri files. Prove the three new files on a second throwaway cluster built from a COPY of MCFlow's `supabase/migrations`. MCFlow is read-only here.
5. A bill without a spread or a plan behaves exactly as before. The existing FlowBase SQL and Jest tests stay green.

---

### Task 1: Baza — tri migracije i SQL testovi

**Files:** `supabase/migrations/20261212090000_*.sql`, `20261212100000_*.sql`, `20261212110000_*.sql`; `supabase/tests/fakture_na_rate_{sema,raspored,dospelo}_test.sql`. Also repair the expectations of existing FlowBase SQL tests if the new triggers change them, as Mintflow did for `credit_and_debit_notes` and `supplier_advances`.

- [ ] Read Mintflow's A, B and C at `c098704`, and FlowBase's current definitions of everything they replace: `v_invoice_status`, `soft_delete_row`, the supplier-number rule, the invoice-link triggers, and the transactions P&L columns. Each Section 0 matches FlowBase's CURRENT body, not Mintflow's.
- [ ] Write the three SQL tests first, ported case by case from Mintflow's three, with book columns and payroll adapted. Run them and see them fail.
- [ ] Write the three migrations.
- [ ] Run all FlowBase SQL tests on a fresh kit (54 + 3 migrations). Every test passes.
- [ ] Run the MCFlow-chain proof (Review Focus 4): the three tests pass there too.
- [ ] Check 0 CR, delete the kits, commit.

**Produces for Task 2/3:**
- the RPC names and parameters, and the error codes;
- the view columns (`due_now_rsd`, `due_now_eur`, `next_due_date`, `has_plan`, `spread_months`, `plan_count`, `plan_paid_count`, `plan_instalments`, and whatever else);
- the writer flag.

List them all in the report.

### Task 2: Unos — servisi, dijalog fakture, usklađivanje, uvoz, dupliranje

**Files:** FlowBase's own versions of:
- the services `spreadPlan.ts` and `dueNow.ts` (new);
- `duplicateInvoice.ts`;
- `InvoiceDialog.tsx` (the `Raspored i rate` section, both toggles, the preview, the save order: links first, then the RPCs);
- `ReconcilePanel.tsx`;
- `BulkImport.tsx`;
- the `PayableBill` prefill, if FlowBase has one;
- their tests.

- [ ] Port the behaviour of Mintflow Tasks 4, 5, 6 and 11, and the dialog parts of 7 and 8, test first. The source is the Mintflow diff for those files.
- [ ] FlowBase's InvoiceDialog differs from Mintflow's (leases, projects, Serbian). Fit the section into FlowBase's layout. Payloads never write the spread or plan columns.
- [ ] Run the Jest pattern for the touched files, commit.

### Task 3: Prikaz — liste, oznake, kartica partnera, tok novca, budžet

**Files:** FlowBase's own:
- badges, instalment table, spread position (`3/12`);
- Transactions, EntriesModal, the unpaid panel, Dashboard, Reports, ledger filters;
- partner card;
- `loadCashTimeline.ts`;
- the budget pins.

- [ ] Port the behaviour of Mintflow Tasks 7–10 and 12, test first, for every place FlowBase has. List the places FlowBase lacks.
- [ ] Run the full suite and `CI=true npm run build` (`Compiled successfully`), commit.
