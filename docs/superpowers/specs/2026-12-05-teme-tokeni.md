# Teme: FlowBase-ov dodatak mapi tokena

Datum: 2026-12-05. Plan: `docs/superpowers/plans/2026-12-05-teme.md`. Tokeni: `src/theme.css`.
Popis: `src/themeCensus.test.ts`.

Mapa tokena je Mintflow-ova, `mintflow/docs/superpowers/specs/2026-12-04-themes-token-map.md`
(Mintflow e4a556d). Batch tamo traži token za svaki literal. Ovde stoji samo ono po čemu se FlowBase
razlikuje:
- ime koje FlowBase već ima, a čija se tamna vrednost razlikuje od Mintflow-ove;
- token koji dodaje FlowBase, za literal koji Mintflow-ova mapa nema.

## Spajanje `theme.css` (Task 1)

FlowBase-ov `theme.css` pre tema (065fb66) deklarisao je **54 imena** (55 deklaracija; `--num-font`
dvaput, istom vrednošću):
- 40 boja: površine, ivice, tekst, navigacija, semantičke boje i 14 `--pill-*`;
- 14 koja nisu boje: fontovi, raspored, radijusi, prelazi.

`index.css` je još jednom deklarisao `--display-font`, `--num-font` i svih 14 `--pill-*`, istim
vrednostima.

Mintflow-ov `theme.css` ima **345 imena**: 15 u zajedničkom `:root` (nisu boje, uz `--mf-len`) i
330 u tamnom i svetlom bloku. Svetle vrednosti su Mintflow-ove, iz njegovog bloka
`[data-theme="light"]`.

**Sukobi imena: nijedan.** Svih 54 FlowBase imena postoje u Mintflow-u, istom vrednošću, čak i
istim zapisom. Proverava se skriptom: svako ime iz `theme.css` i `index.css` u 065fb66 razrešeno je
kaskadom, pa upoređeno s novim tamnim blokom i `:root`-om. Rezultat: 54 od 54 nepromenjeno.
`src/themeTokens.test.ts` drži svih 54 vrednosti.

Novi `theme.css` je zato Mintflow-ov, reč po reč, s FlowBase zaglavljem.

Iz `index.css` je uklonjeno 14 `--pill-*` deklaracija. U `:root`-u posle `theme.css` one bi
pregazile svetli blok, jer imaju istu specifičnost i dolaze kasnije u kaskadi. Njihove tamne vrednosti
se nisu promenile. Test u `themeTokens.test.ts` drži `index.css` bez ijedne deklarisane boje.

## `index.css` (Task 1)

38 redova s literalima prešlo je na Mintflow-ove tokene, isto kao u Mintflow-u. Svaki je
proveren skriptom: posle zamene svakog `var(--x)` njegovom tamnom vrednošću iz novog
`theme.css`, red daje iste boje kao literal koji je zamenio (38 od 38).

Mintflow-ov `.mf-snapshot-refresh` nije prenet. To je dugme Revenue ekrana, a FlowBase ga nema.

## Tokeni koje dodaje FlowBase

Batch koji naiđe na literal bez reda u Mintflow-ovoj mapi dodaje red ovde i token u oba bloka
`theme.css`:
- tamna vrednost je sam literal;
- svetla vrednost mora proći AA.

Kontrast je računat skriptom (WCAG 2.x), na svetlim površinama `--surface` `#FFFFFF`, `--surface-2`
`#EEF2F7` i `--surface-deep` `#E8EDF3`. Za tekst na sopstvenoj nijansi nijansa je prvo položena na
površinu. Navedeni su najbolji i najlošiji par.

| literal | token | tamna | svetla | kontrast (svetla) | za šta |
|---|---|---|---|---|---|
| `rgba(155,109,255,0.14)` | `--advance-bg` | `rgba(155,109,255,0.14)` | `rgba(98,54,184,0.14)` | nijansa (podloga za `--advance-fg`) | podloga bedža „Avans” (`advanceReceipt.ts`, `ADVANCE_BADGE_STYLE`), Task 2 |
| `#7C4DDB` | `--advance-fg` | `#7C4DDB` | `#6236B8` | 6,12 na nijansi preko `--surface`, 5,25 preko `--surface-deep` | tekst bedža „Avans”, Task 2. Mintflow-ov `#7C4DDB` bi dao 4,34 i 3,73, zato je svetla tamnija |
| `rgba(245,166,35,0.14)` | `--amber-a14` | `rgba(245,166,35,0.14)` | `rgba(140,83,0,0.14)` | `--amber` na njoj: 5,11 (`--surface`), 4,39 (`--surface-deep`), kao Mintflow-ov `--amber-a15` | bedž „treba proveriti” (`SystemCategoriesTab` `badgeWarn`), Task 2 |
| `rgba(78,168,255,0.25)` | `--blue-a25` | `rgba(78,168,255,0.25)` | `rgba(20,95,181,0.25)` | ivica, 1,47 (ukras; tekst nosi `--blue-pale`) | ivica plavog obaveštenja u `SystemCategoriesTab`, Task 2 |
| `rgba(78,168,255,0.5)` | `--blue-line-a50` | `rgba(78,168,255,0.5)` | `rgba(20,95,181,0.75)` | 3,73 (`--surface`), 3,36 (`--surface-deep`): WCAG 1.4.11 | ivica pritisnute kartice potraživanja (`revenue/ReceivablesCards`, `aria-pressed`). To je jedini znak stanja, pa svetla ne zadržava alfu 0,5 (2,28) nego ide na 0,75. Ime je ulogno, kao `--ink-line-*`, da je neko ne uzme za običnu nijansu |
| `#9CC7F2` | `--blue-pale` | `#9CC7F2` | `#1A5388` | 7,08 na `--blue-a08` preko `--surface`, 6,05 preko `--surface-deep` | tekst plavog obaveštenja u `SystemCategoriesTab`, Task 2. Mintflow-ov `--blue-soft` je `#9BC4EC`, nije isti literal |
| `#0D1B2A` | `--chart-tip-bg` | `#0D1B2A` | `#FFFFFF` | podloga (tekst na njoj: `--mint`, `--chart-tip-in`, `--chart-tip-out`) | podloga tooltip-a grafikona prihoda i troškova na Kontrolnoj tabli (`Dashboard` `AreaChart`, `opacity` 0,88), Task 3. U svetloj je bela, kao `chartChrome`-ov tip (`--page-bg-a97`) |
| `#9FE1CB` | `--chart-tip-in` | `#9FE1CB` | `#0F6E56` | 6,20 na `--chart-tip-bg` preko `--surface`; 5,27 i na `--surface-deep` | red „Prihodi” u tom tooltip-u, Task 3. Ulogni token: `--chip-green-border` je fiksan, a `--logo-dot` drži samo 3:1, nijedan nije tekst |
| `#F5A9A9` | `--chart-tip-out` | `#F5A9A9` | `#AD2323` | 6,90 na `--chart-tip-bg` preko `--surface`; 5,87 i na `--surface-deep` | red „Troškovi” u tom tooltip-u, Task 3. `--red-pale` (`#E39A9A` u svetloj) je ivica, kao tekst ne prolazi |
| `#E8C98F` | `--chip-amber-border` | `#E8C98F` | `#E8C98F` | fiksna, kao ostali `--chip-*`: ivica na `--chip-amber-bg` | ivica napomene o sistemskoj kategoriji (`SystemCategoryNotice`), Task 2 |
| `rgba(255,255,255,0.36)` | `--ink-a36` | `rgba(255,255,255,0.36)` | `rgba(13,27,44,0.71)` | 6,68 (`--surface`), 6,16 (`--surface-deep`) | tekst objašnjenja ispod naslova kartica „Prihodi i troškovi” i „Zaduženost” na Kontrolnoj tabli (`Dashboard`), Task 3. Svetla je između `--ink-a35` (0,7) i `--ink-a40` (0,72) |
| `rgba(255,255,255,0.42)` | `--ink-a42` | `rgba(255,255,255,0.42)` | `rgba(13,27,44,0.73)` | 7,17 (`--surface`), 6,58 (`--surface-deep`) | tekst napomena ispod kartice (`MetricCard` `notes`), Task 2. Svetla je između `--ink-a40` (0,72) i `--ink-a44` (0,74) |
| `rgba(255,255,255,0.18)` | `--ink-line-a18` | `rgba(255,255,255,0.18)` | `rgba(13,27,44,0.23)` | linija, 1,64 (1,3 × alfa u teget, pravilo za `--ink-line-*`) | nulta linija grafikona dugova (`DebtFlowsChart`), Task 2 |
| `#FF8A4C` | `--orange` | `#FF8A4C` | `#A8460F` | 5,92 (`--surface`), 5,03 (`--surface-deep`) | kofa „61–90 dana” u `revenue/ReceivablesAgingPanel` (tekst i ivica izabrane kartice), Task 2 |

## Ime čija se tamna vrednost razlikuje od Mintflow-ove

Za sada nijedno (vidi gore). Ako se pojavi, ostaje FlowBase-ova vrednost i upisuje se ovde.

| token | FlowBase (tamna) | Mintflow (tamna) | gde se koristi |
|---|---|---|---|
| | | | |
