// ─── statementPostText ──────────────────────────────────────────────────────
//
// The sentences both posting screens (BulkImport and BankStatementDialog) say
// when a post stops partway or its statement record is refused, from one
// place, so the two never word the same failure differently (final review
// M3). What each screen says on its own stays there: "Ništa nije proknjiženo"
// (BulkImport) and "Ništa nije sačuvano" (the dialog).

/** A message without its closing full stop, to be put inside a sentence. */
export const withoutStop = (m: string): string => m.replace(/[.\s]+$/, '')
/** A message ending in one full stop, to stand as a sentence of its own. */
export const withStop = (m: string): string => `${withoutStop(m)}.`

/** What to do when a posted statement has no record to delete it by. *(plan wording, Task 4)* */
export const NOT_RECORDED_REMEDY = 'Administrator ili vlasnik treba da ukloni već proknjižene stavke, a zatim da se izvod ponovo proknjiži.'

/** The note of a statement recorded after a post that stopped partway. *(plan wording, Task 4)* */
export const partialNote = (bookings: number): string =>
  `Knjiženje prekinuto, izvod je proknjižen samo delimično (stavki: ${bookings})`

/** After a post that stopped partway, when its record was written. *(plan wording, Task 4)* */
export const PARTIAL_RECORDED =
  ' Izvod je zato proknjižen samo delimično i zapisan je među prethodnim uvozima: administrator ili vlasnik treba da ga obriše preko „Obriši izvod“, a zatim da se izvod ponovo proknjiži.'

/** After a post that stopped partway, when its record was refused too. *(plan wording, Task 4)* */
export const partialNotRecorded = (refused: string): string =>
  ` Izvod je zato proknjižen samo delimično, a ni zapis o uvozu nije upisan: ${withStop(refused)} ${NOT_RECORDED_REMEDY}`

/**
 * What a finished post wrote on the account, for the refused-record sentence.
 * `inserted` lines are new; `answered` were already on the account (written
 * by an earlier post, some perhaps taken over from an unfinished one), so a
 * post that only took lines over does not read as "0". *(plan wording)*
 */
export const writtenOnAccount = (booked: string, account: string, inserted: number, answered: number): string =>
  `${booked} i zapisano redova izvoda na računu ${account}: ${inserted}`
  + (answered > 0 ? `, već zapisanih ranije: ${answered}` : '')

/** A finished post whose statement record was refused. *(plan wording, Task 4)* */
export const notRecorded = (written: string, refused: string): string =>
  `${written}, ali zapis o uvozu nije upisan: ${withStop(refused)} Izvod se zato ne vidi među prethodnim uvozima i ne može da se obriše preko „Obriši izvod“. ${NOT_RECORDED_REMEDY}`
