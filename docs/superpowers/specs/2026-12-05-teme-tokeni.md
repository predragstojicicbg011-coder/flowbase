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

Za sada nijedan. Batch koji naiđe na literal bez reda u Mintflow-ovoj mapi dodaje red ovde i token
u oba bloka `theme.css`:
- tamna vrednost je sam literal;
- svetla vrednost mora proći AA.

| literal | token | tamna | svetla | kontrast (svetla) | za šta |
|---|---|---|---|---|---|
| | | | | | |

## Ime čija se tamna vrednost razlikuje od Mintflow-ove

Za sada nijedno (vidi gore). Ako se pojavi, ostaje FlowBase-ova vrednost i upisuje se ovde.

| token | FlowBase (tamna) | Mintflow (tamna) | gde se koristi |
|---|---|---|---|
| | | | |
