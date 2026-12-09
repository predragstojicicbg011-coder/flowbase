import {
  deletionWarning, deletionSummary, gatherDeletion, UNLINKED_WARNING, UNLINKED_UNKNOWN, MOVEMENTS_UNKNOWN,
  MOVEMENTS_REPRICED, OUTSIDE_UNKNOWN, otherLinesLeft, deleteStatementBatch, linkedPaymentsInBatch,
  movedLinesAfterTakeBack,
  type DeletionCounts,
} from './statementDelete'
import { fakeDb } from './fakeDb.testkit'

const counts = (over: Partial<DeletionCounts> = {}): DeletionCounts => ({
  transactions: 12, passthroughs: 0, invoiceIds: [], closing: [], ...over,
})

describe('what the owner is asked before a statement is deleted', () => {
  it('names the statement and what it posted', () => {
    const w = deletionWarning('150-00000000445_140_22.txt', counts())
    expect(w).toMatch(/150-00000000445_140_22\.txt/)
    expect(w).toMatch(/transakcija: 12/)
    expect(w).toMatch(/ne može poništiti/i)
  })

  it('says "this statement" where the log has no name', () => {
    expect(deletionWarning(null, counts())).toMatch(/ovaj izvod/)
    expect(deletionWarning('', counts())).toMatch(/ovaj izvod/)
  })

  it('names each count plainly', () => {
    const w = deletionWarning('f.txt', counts({ transactions: 1, passthroughs: 1, invoiceIds: ['i1'] }))
    expect(w).toMatch(/transakcija: 1/)
    expect(w).toMatch(/prolaznih stavki: 1/)
    expect(w).toMatch(/raspodela na fakture: 1/)
  })

  it('leaves out pass-through rows and allocations where there are none', () => {
    const w = deletionWarning('f.txt', counts())
    expect(w).not.toMatch(/prolaznih stavki/)
    expect(w).not.toMatch(/raspodela/)
  })

  /** THE POINT OF THE WARNING. Deleting removes the allocations, so invoices
   *  that read `paid` go back to owing money. "3 invoice allocations" does
   *  not tell anybody which supplier is about to be owed again. */
  it('names the invoices that will stop reading as paid', () => {
    const w = deletionWarning('f.txt', counts({
      invoiceIds: ['i1', 'i2'], closing: ['2026-0412', '2026-0511'],
    }))
    expect(w).toMatch(/vode kao plaćene i ponovo će imati dug \(2/)
    expect(w).toMatch(/2026-0412, 2026-0511/)
  })

  it('lists eight of them and counts the rest', () => {
    const many = Array.from({ length: 11 }, (_, i) => `INV-${i + 1}`)
    const w = deletionWarning('f.txt', counts({ invoiceIds: many, closing: many }))
    expect(w).toMatch(/INV-8/)
    expect(w).not.toMatch(/INV-9\b/)
    expect(w).toMatch(/i još 3/)
  })

  it('says nothing about paid invoices when none of them are', () => {
    const w = deletionWarning('f.txt', counts({ invoiceIds: ['i1'], closing: [] }))
    expect(w).toMatch(/raspodela na fakture: 1/)
    expect(w).not.toMatch(/ponovo će imati dug/)
  })
})

describe('what it reports afterwards', () => {
  it('reports in the same terms the warning used', () => {
    expect(deletionSummary({
      transactions_deleted: 12, passthroughs_deleted: 2, allocations_removed: 3,
      installments_reopened: 1, invoices_restated: 2,
    })).toBe('Obrisano transakcija: 12, prolaznih stavki: 2, uklonjeno raspodela: 3, '
      + 'ponovo otvoreno rata kredita: 1, faktura kojima se promenio status: 2.')
  })

  it('leaves out what did not happen', () => {
    const t = deletionSummary({ transactions_deleted: 4, allocations_removed: 0 })
    expect(t).toBe('Obrisano transakcija: 4, uklonjeno raspodela: 0.')
  })

  it('survives a result that says nothing at all', () => {
    expect(deletionSummary(null)).toBe('Obrisano transakcija: 0, uklonjeno raspodela: 0.')
  })
})

// ── A credit payment is one line, not three ───────────────────────────────
//
// Since 20261125090000 the principal and interest legs a credit payment posts
// carry the statement's batch, so the delete takes them. Counted with the
// lines, one credit payment read "transakcija: 3".

/** A client that answers each read by table; the leg count is the
 *  `transactions` read narrowed to `pl_impact = true` (`transactions:legs`),
 *  the credit bank lines the one narrowed to `pl_impact` not true
 *  (`transactions:lines`). The batch's credit rows, read for its linked
 *  payments, are `transactions:batch`; the rows naming a payment
 *  `transactions:named`, and a payment's own row outside the batch
 *  `transactions:own`. */
const client = (answers: Record<string, any>) => ({
  from: (table: string) => {
    const chain: any = {}
    let key = table
    for (const m of ['select', 'is']) chain[m] = () => chain
    chain.in = (col: string) => {
      if (table === 'transactions' && col === 'credit_payment_id') key = `${table}:named`
      if (table === 'transactions' && col === 'id') key = `${table}:own`
      return chain
    }
    chain.eq = (col: string, v: unknown) => {
      if (col === 'type' && key === table) key = `${table}:batch`
      if (col === 'pl_impact' && v === true) key = `${table}:legs`
      return chain
    }
    chain.not = (col: string, op: string, v: unknown) => {
      if (col === 'pl_impact' && op === 'is' && v === true) key = `${table}:lines`
      return chain
    }
    chain.then = (ok: any, bad: any) =>
      Promise.resolve(answers[key] ?? { data: [], count: 0, error: null }).then(ok, bad)
    return chain
  },
})

describe('the credit legs, counted apart from the lines', () => {
  const base = {
    passthrough: { count: 0, error: null },
    invoice_transaction_links: { data: [], error: null },
  }

  it('counts one credit payment as one transaction and two legs', async () => {
    const c = await gatherDeletion(client({
      ...base,
      transactions: { count: 3, error: null },
      'transactions:legs': { count: 2, error: null },
    }), 'batch-1')
    expect(c.transactions).toBe(1)
    expect(c.creditLegs).toBe(2)
  })

  it('counts every row a line when the leg count cannot be read', async () => {
    const c = await gatherDeletion(client({
      ...base,
      transactions: { count: 3, error: null },
      'transactions:legs': { count: null, error: { message: 'Failed to fetch' } },
    }), 'batch-1')
    expect(c.transactions).toBe(3)
    expect(c.creditLegs).toBe(0)
  })

  it('names the legs in the warning, apart from the transactions', () => {
    const w = deletionWarning('izvod.txt', counts({ transactions: 1, creditLegs: 2 }))
    expect(w).toContain('· transakcija: 1\n· redova glavnice i kamate iz otplata kredita: 2')
  })

  it('says nothing about legs when there are none', () => {
    expect(deletionWarning('izvod.txt', counts({ creditLegs: 0 }))).not.toMatch(/glavnice/)
  })

  it('splits what the database deleted back into lines and legs', () => {
    // `transactions_deleted` counts every row of the batch, legs included.
    expect(deletionSummary({ transactions_deleted: 3, allocations_removed: 0, installments_reopened: 1 },
      { creditLegs: 2 }))
      .toBe('Obrisano transakcija: 1, redova glavnice i kamate iz otplata kredita: 2, '
        + 'uklonjeno raspodela: 0, ponovo otvoreno rata kredita: 1.')
  })

  it('reads as before without the counts', () => {
    expect(deletionSummary({ transactions_deleted: 3, allocations_removed: 0 }))
      .toBe('Obrisano transakcija: 3, uklonjeno raspodela: 0.')
  })
})

// ── A credit payment posted before its legs carried the batch ─────────────
//
// In MCFlow (and any FlowBase client) every statement posted before
// 20261125090000 has credit bank lines whose legs carry no batch and whose
// instalment was never stamped. Deleting such a statement cannot find them:
// the legs stay in the P&L and the instalment stays paid, and a re-import of
// the same file (its fingerprints are freed) pays the NEXT instalment. The
// warning has to say so before the owner agrees.

describe('a credit payment the delete cannot reach', () => {
  const base = {
    transactions: { count: 3, error: null },
    'transactions:legs': { count: 0, error: null },
    passthrough: { count: 0, error: null },
    invoice_transaction_links: { data: [], error: null },
  }

  it('counts the credit bank lines no instalment points to', async () => {
    const c = await gatherDeletion(client({
      ...base,
      'transactions:lines': { data: [{ id: 'old-line' }, { id: 'new-line' }], error: null },
      credit_installments: { data: [{ transaction_id: 'new-line' }], error: null },
    }), 'batch-1')
    expect(c.unlinkedCreditLines).toBe(1)
  })

  it('does not count a new line whose instalment remembers only the second of two new lines', async () => {
    // One instalment paid by two lines of this statement: the instalment
    // points at the second, but both wrote stamped legs beside themselves.
    const c = await gatherDeletion(client({
      ...base,
      'transactions:legs': {
        count: 2,
        data: [
          { transaction_date: '2026-10-13', bank_id: 'b1', partner_id: 'p1' },
          { transaction_date: '2026-10-14', bank_id: 'b1', partner_id: 'p1' },
        ],
        error: null,
      },
      'transactions:lines': {
        data: [
          { id: 'first', transaction_date: '2026-10-13', bank_id: 'b1', partner_id: 'p1' },
          { id: 'second', transaction_date: '2026-10-14', bank_id: 'b1', partner_id: 'p1' },
        ],
        error: null,
      },
      credit_installments: { data: [{ transaction_id: 'second' }], error: null },
    }), 'batch-1')
    expect(c.unlinkedCreditLines).toBe(0)
    expect(deletionWarning('izvod.txt', c)).not.toMatch(/nisu vezane|proveriti/)
  })

  it('still counts an old line beside a new one on another day', async () => {
    const c = await gatherDeletion(client({
      ...base,
      'transactions:legs': { count: 1, data: [{ transaction_date: '2026-10-14', bank_id: 'b1', partner_id: 'p1' }], error: null },
      'transactions:lines': {
        data: [
          { id: 'old', transaction_date: '2026-10-13', bank_id: 'b1', partner_id: 'p1' },
          { id: 'new', transaction_date: '2026-10-14', bank_id: 'b1', partner_id: 'p1' },
        ],
        error: null,
      },
      credit_installments: { data: [{ transaction_id: 'new' }], error: null },
    }), 'batch-1')
    expect(c.unlinkedCreditLines).toBe(1)
  })

  it('cannot tell when the leg read fails', async () => {
    const c = await gatherDeletion(client({
      ...base,
      'transactions:legs': { count: null, data: null, error: { message: 'Failed to fetch' } },
      'transactions:lines': { data: [{ id: 'old', transaction_date: '2026-10-13', bank_id: 'b1', partner_id: 'p1' }], error: null },
      credit_installments: { data: [], error: null },
    }), 'batch-1')
    expect(c.unlinkedCreditLines).toBeNull()
  })

  it('counts none when the statement has no credit bank line', async () => {
    const c = await gatherDeletion(client(base), 'batch-1')
    expect(c.unlinkedCreditLines).toBe(0)
  })

  it('cannot tell when a read fails', async () => {
    const c1 = await gatherDeletion(client({
      ...base, 'transactions:lines': { data: null, error: { message: 'Failed to fetch' } },
    }), 'batch-1')
    expect(c1.unlinkedCreditLines).toBeNull()
    const c2 = await gatherDeletion(client({
      ...base,
      'transactions:lines': { data: [{ id: 'old-line' }], error: null },
      credit_installments: { data: null, error: { message: 'Failed to fetch' } },
    }), 'batch-1')
    expect(c2.unlinkedCreditLines).toBeNull()
  })

  it('warns, in Serbian, what the delete leaves behind and what to do before re-importing', () => {
    const w = deletionWarning('izvod.txt', counts({ transactions: 3, unlinkedCreditLines: 2 }))
    expect(w).toContain('Stavki otplate kredita koje nisu vezane za svoju ratu: 2.\n' + UNLINKED_WARNING)
    expect(UNLINKED_WARNING).toBe(
      'Proknjižene su pre nego što je izvod pamtio svoje redove glavnice i kamate, pa ih ovo brisanje '
      + 'NE uklanja i NE vraća njihove rate na neplaćene. Pre nego što isti izvod ponovo uvezete, ručno '
      + 'obrišite te redove glavnice i kamate (strana Transakcije), a njihove rate vratite na neplaćene '
      + 'dugmetom „Vrati na neplaćeno“ na strani Krediti — inače će otplata biti proknjižena dvaput, a kao '
      + 'plaćena biće označena sledeća rata.')
    // Still the last word.
    expect(w.endsWith('Ovo se ne može poništiti odavde.')).toBe(true)
  })

  it('says it could not check when the count is unknown', () => {
    expect(deletionWarning('izvod.txt', counts({ unlinkedCreditLines: null }))).toContain(UNLINKED_UNKNOWN)
    // And names the button that does by hand what the delete cannot.
    expect(UNLINKED_UNKNOWN.endsWith('Rata se vraća dugmetom „Vrati na neplaćeno“ na strani Krediti.')).toBe(true)
  })

  it('says nothing when every credit line is linked, or the count predates the check', () => {
    expect(deletionWarning('izvod.txt', counts({ unlinkedCreditLines: 0 }))).not.toMatch(/nisu vezane|proveriti/)
    expect(deletionWarning('izvod.txt', counts())).not.toMatch(/nisu vezane|proveriti/)
  })

  it('reports a credit reopened', () => {
    expect(deletionSummary({ transactions_deleted: 3, allocations_removed: 0, installments_reopened: 1, credits_reopened: 1 },
      { creditLegs: 2 }))
      .toBe('Obrisano transakcija: 1, redova glavnice i kamate iz otplata kredita: 2, '
        + 'uklonjeno raspodela: 0, ponovo otvoreno rata kredita: 1, ponovo otvoreno kredita: 1.')
  })
})

// ── The statement's lines (the account balances) ──────────────────────────
//
// Deleting a statement takes its lines off the account, so the balance moves.
// The warning says how many before anything is touched.

describe('the statement lines a delete takes off the account', () => {
  it('names the statement lines in the warning and the summary', () => {
    expect(deletionWarning('izvod.txt', counts({ transactions: 0, statementLines: 3 }))).toContain('· redova izvoda (stanje računa): 3')
    expect(deletionWarning('izvod.txt', counts({ statementLines: null }))).toContain('Nije bilo moguće proveriti redove izvoda; brisanje ih svejedno uklanja.')
    expect(deletionSummary({ transactions_deleted: 0, allocations_removed: 0, statement_lines_removed: 3 }))
      .toBe('Obrisano transakcija: 0, uklonjeno raspodela: 0, uklonjeno redova izvoda: 3.')
  })

  it('says nothing of lines when there are none, or when the count predates them', () => {
    expect(deletionWarning('izvod.txt', counts({ statementLines: 0 }))).not.toMatch(/redova izvoda/)
    expect(deletionWarning('izvod.txt', counts())).not.toMatch(/redova izvoda/)
    expect(deletionSummary({ transactions_deleted: 1, allocations_removed: 0, statement_lines_removed: 0 }))
      .toBe('Obrisano transakcija: 1, uklonjeno raspodela: 0.')
  })

  const base = {
    transactions: { count: 0, error: null },
    'transactions:legs': { count: 0, error: null },
    passthrough: { count: 0, error: null },
    invoice_transaction_links: { data: [], error: null },
  }
  it('counts the lines of the batch', async () =>
    expect((await gatherDeletion(client({ ...base, statement_lines: { count: 3, error: null } }), 'batch-1')).statementLines).toBe(3))
  it('reads a failed count as unknown', async () =>
    expect((await gatherDeletion(client({ ...base, statement_lines: { count: null, error: { message: 'Failed to fetch' } } }), 'batch-1')).statementLines).toBeNull())
})

// ── The movements (Mintflow 2a5d69c) ──────────────────────────────────────
//
// The only rows in a statement delete that MOVED A BALANCE, and the only ones
// no screen in this application can put back or take away by hand. The
// cascade deletes them in the database (20261204100000); the summary says so.

describe('the drawdowns and repayments a delete takes off a revolving line', () => {
  it('names how many it removed', () => {
    const t = deletionSummary({ transactions_deleted: 12, allocations_removed: 3, movements_deleted: 2 })
    expect(t).toContain('uklonjeno povlačenja i povraćaja glavnice sa revolving linija: 2')
  })

  it('says the interest schedules of those lines do not know it yet, and where to fix it', () => {
    // A database before 20261209100000 answers no `reprice`: nothing was
    // repriced, and the sentence says so as it always did.
    const t = deletionSummary({ transactions_deleted: 1, movements_deleted: 1 })
    expect(t).toContain('duguju koliko su dugovale pre ovog izvoda')
    // Priced in the application, so no delete can rebuild them. The sentence
    // names the page and the button that do.
    expect(t).toContain('Krediti')
    expect(t).toContain('„Napravi plan otplate“')
  })

  it('says nothing about movements when none were removed', () => {
    const t = deletionSummary({
      transactions_deleted: 12, allocations_removed: 3, installments_reopened: 1, movements_deleted: 0,
    })
    expect(t).not.toMatch(/revolving/)
    expect(t).not.toMatch(/plan otplate/)
    expect(t).toBe('Obrisano transakcija: 12, uklonjeno raspodela: 3, ponovo otvoreno rata kredita: 1.')
  })
})

// ── Before the delete: which lines, and which way (Mintflow 3122e03 + 555e321)
//
// The summary tells the truth afterwards; the warning has to tell it before
// confirm. Each line is named with what goes back on it, and a read that
// failed is said rather than read as "nothing else happens".

describe('the revolving lines the warning names before confirm', () => {
  const repay = { kind: 'repay' as const, amount: 1000, name: 'Linija Primer', currency: 'RSD' }
  const draw = { kind: 'draw' as const, amount: 250.5, name: 'Linija Druga', currency: 'EUR' }

  it('names each line with what goes back on it, before the last line', () => {
    const w = deletionWarning('izvod.txt', counts({ movements: [repay, { ...repay, amount: 500 }, draw] }))
    expect(w).toContain('Revolving linije čiji se dug menja ovim brisanjem (2):')
    expect(w).toContain('· „Linija Primer“: povraćaj glavnice 1.500,00 RSD se poništava — linija ponovo duguje taj iznos')
    expect(w).toContain('· „Linija Druga“: povlačenje 250,50 EUR se poništava — linija više ne duguje taj iznos')
    // Since delivery 2 the app reprices every line the delete moved
    // (`deleteStatementBatch`), so the warning no longer sends him to
    // „Napravi plan otplate“: a reprice that fails says so afterwards.
    expect(w).toContain(`taj iznos\n${MOVEMENTS_REPRICED}`)
    expect(MOVEMENTS_REPRICED).toBe('Plan otplate kamate tih linija ponovo se obračunava od meseca najranijeg '
      + 'kretanja. Ako za neku liniju ne može, biće vam rečeno posle brisanja.')
    expect(w).not.toContain('Napravi plan otplate')
    expect(w.indexOf('Linija Primer')).toBeLessThan(w.indexOf('Ovo se ne može poništiti odavde.'))
  })

  it('says it could not be checked when the read failed', () => {
    const w = deletionWarning('izvod.txt', counts({ movements: null }))
    expect(w).toContain(MOVEMENTS_UNKNOWN)
    expect(w).not.toContain('Revolving linije čiji se dug menja')
  })

  it('says nothing when there are none, or when the count predates them', () => {
    expect(deletionWarning('izvod.txt', counts({ movements: [] }))).not.toMatch(/revolving/i)
    expect(deletionWarning('izvod.txt', counts())).not.toMatch(/revolving/i)
  })

  const base = {
    transactions: { count: 1, error: null },
    'transactions:legs': { count: 0, error: null },
    passthrough: { count: 0, error: null },
    invoice_transaction_links: { data: [], error: null },
  }

  it('reads the batch movements with their line', async () => {
    const c = await gatherDeletion(client({ ...base, credit_movements: {
      data: [{ kind: 'repay', amount: '1000', credits: { name: 'Linija Primer', currency: 'RSD' } }], error: null,
    } }), 'batch-1')
    expect(c.movements).toEqual([{ kind: 'repay', amount: 1000, name: 'Linija Primer', currency: 'RSD' }])
  })

  it('reads a failed movement read as unknown, not as none', async () => {
    const c = await gatherDeletion(client({ ...base, credit_movements: { data: null, error: { message: 'Failed to fetch' } } }), 'batch-1')
    expect(c.movements).toBeNull()
  })
})

// ── Delivery 2: a linked credit payment goes whole ─────────────────────────
//
// Since 20261209100000 the statement delete removes every linked credit
// payment with a row in the batch as one -- its rows outside the batch too
// (an older leg linked later carries no batch) -- and answers
// `payments_removed` and `reprice`. The app reprices each line it names.

const CO = 'co-1'
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, company_id: CO, type: 'credit_payment', pl_impact: false, import_batch_id: 'batch-1',
  statement_line_id: null, note: 'Opis banke', credit_payment_id: null, credit_installment_id: null,
  deleted_at: null, ...over,
})
const legOf = (id: string, payment: string, inst: string | null, note: string, over: Record<string, unknown> = {}) =>
  row(id, { pl_impact: true, credit_payment_id: payment, credit_installment_id: inst, note, ...over })

const revolving = [
  {
    id: 'cr-r', company_id: CO, name: 'Linija Primer', kind: 'revolving', currency: 'RSD',
    disbursement_date: '2027-01-15', maturity_date: '2028-01-15', rate_margin: 3,
    principal_amount: 1000, day_count: 365, credit_limit: null,
  },
  {
    id: 'cr-s', company_id: CO, name: 'Linija Druga', kind: 'revolving', currency: 'RSD',
    disbursement_date: '2027-01-15', maturity_date: '2028-01-15', rate_margin: 3,
    principal_amount: 1000, day_count: 365, credit_limit: null,
  },
  { id: 'cr-a', company_id: CO, name: 'Kredit Primer', kind: 'annuity', currency: 'RSD' },
]

const linkedSeed = (transactions: any[]) => fakeDb({
  transactions,
  credits: revolving,
  credit_installments: [
    { id: 'old-r', credit_id: 'cr-r', installment_no: 1, due_date: '2027-04-15', status: 'outstanding', paid_amount: 0, principal_amount: 0, interest_amount: 999, total_amount: 999 },
    { id: 'old-s', credit_id: 'cr-s', installment_no: 1, due_date: '2027-06-15', status: 'outstanding', paid_amount: 0, principal_amount: 0, interest_amount: 999, total_amount: 999 },
  ],
  credit_movements: [
    { id: 'm0', credit_id: 'cr-r', moved_on: '2027-01-15', kind: 'draw', amount: 1000, transaction_id: null },
    { id: 'm2', credit_id: 'cr-s', moved_on: '2027-01-15', kind: 'draw', amount: 1000, transaction_id: null },
  ],
  credit_rate_resets: [
    { id: 'rr', credit_id: 'cr-r', effective_from: '2027-01-01', reference_rate: 2 },
    { id: 'rs', credit_id: 'cr-s', effective_from: '2027-01-01', reference_rate: 2 },
  ],
})

describe('a statement delete and the revolving lines it moved', () => {
  const answer = {
    transactions_deleted: 2, passthroughs_deleted: 0, allocations_removed: 0, installments_reopened: 0,
    credits_reopened: 0, movements_deleted: 2, invoices_restated: 0, statement_lines_removed: 0,
    payments_removed: 1,
    reprice: [{ credit_id: 'cr-r', from_month: '2027-03' }, { credit_id: 'cr-s', from_month: '2027-05' }],
  }

  it('reprices the lines it moved, in the order named, and says a failed reprice', async () => {
    const db = linkedSeed([])
    db.rpc('delete_statement_cascade', () => ({ data: answer }))
    db.fail('credit_installments', 'insert', 'disk full', r => r.credit_id === 'cr-r')

    const r = await deleteStatementBatch(db.client, 'batch-1')

    // The delete first, then each line in the order the database named it.
    expect(db.writes[0].payload).toEqual({ name: 'delete_statement_cascade', p_batch_id: 'batch-1', p_deleted_by: null })
    expect(db.writes.slice(1).map(w => (w.rows ?? [])[0]?.credit_id ?? (w.payload as any)?.credit_id ?? '')
      .filter(Boolean)[0]).toBe('cr-r')
    expect(db.rows.credit_installments.some(i => i.credit_id === 'cr-s' && i.due_date === '2027-05-15')).toBe(true)

    // The failure, in the removal's own sentence -- not a copy of it --
    // opened with what happened here: a statement deleted.
    const failed = 'Izvod je obrisan, ali plan otplate kamate za Linija Primer nije mogao ponovo da se obračuna '
      + 'od 03.2027: Upis novog plana otplate nije uspeo: disk full. Stari plan od 03.2027 nadalje je već '
      + 'obrisan. Otvorite liniju na stranici Krediti i pritisnite „Napravi plan otplate“.'
    expect(r.repriceNotes).toEqual([failed])
    expect(deletionSummary(r, { creditLegs: 1 })).toBe('Obrisano transakcija: 1, '
      + 'redova glavnice i kamate iz otplata kredita: 1, otplata kredita uklonjenih u celosti: 1, '
      + 'uklonjeno raspodela: 0, uklonjeno povlačenja i povraćaja glavnice sa revolving linija: 2. '
      + 'Te linije duguju koliko su dugovale pre ovog izvoda. ' + failed)
  })

  it('says the schedules were repriced when every line was', async () => {
    const db = linkedSeed([])
    db.rpc('delete_statement_cascade', () => ({ data: answer }))
    const r = await deleteStatementBatch(db.client, 'batch-1')
    expect(r.repriceNotes).toEqual([])
    const said = deletionSummary(r)
    expect(said).toContain('Te linije duguju koliko su dugovale pre ovog izvoda, a njihov plan otplate kamate '
      + 'ponovo je obračunat.')
    expect(said).not.toMatch(/Napravi plan otplate/)
  })

  it('reprices nothing, and says what it always said, for a database that names no line', async () => {
    const db = linkedSeed([])
    const old = { ...answer } as any
    delete old.reprice
    delete old.payments_removed
    db.rpc('delete_statement_cascade', () => ({ data: old }))
    const r = await deleteStatementBatch(db.client, 'batch-1')
    expect(db.writes).toHaveLength(1)
    expect(r).toEqual(old)
    expect(deletionSummary(r)).toContain('ali njihov plan otplate kamate to još ne zna — otvorite svaku na '
      + 'stranici Krediti i pritisnite „Napravi plan otplate“.')
  })

  it('still throws the database refusal, and reprices nothing', async () => {
    const db = linkedSeed([])
    db.rpc('delete_statement_cascade', () => ({ error: { code: '23514', message: 'Ništa nije obrisano: zaključano' } }))
    await expect(deleteStatementBatch(db.client, 'batch-1')).rejects.toMatchObject({ message: 'Ništa nije obrisano: zaključano' })
    expect(db.writes).toHaveLength(1)
  })

  it('says nothing about payments when none was removed as one', () => {
    expect(deletionSummary({ transactions_deleted: 1, allocations_removed: 0, payments_removed: 0 }))
      .toBe('Obrisano transakcija: 1, uklonjeno raspodela: 0.')
  })
})

describe('a linked payment’s rows outside the statement', () => {
  const rows = () => [
    // A line of the statement whose legs were posted before they carried the
    // batch, and linked to it later.
    row('bank-1'),
    legOf('leg-p', 'bank-1', 'inst-1', 'Glavnica — Kredit Primer #1 (800,00 RSD)', { import_batch_id: null }),
    legOf('leg-i', 'bank-1', 'inst-1', 'Kamata — Kredit Primer #1 (200,00 RSD)', { import_batch_id: null }),
    // A line whose legs carry the batch.
    row('bank-2'),
    legOf('leg-q', 'bank-2', 'inst-2', 'Glavnica — Kredit Primer #2 (800,00 RSD) | stavka izvoda: Opis banke'),
    // A line one of whose instalment rows carries no instalment link: deleted
    // as an unlinked one (ruling C3), so its leg outside stays.
    row('bank-3'),
    legOf('leg-x', 'bank-3', null, 'Kamata — Kredit Primer #3 (200,00 RSD)', { import_batch_id: null }),
    // A deleted leg outside, which is no row of anything.
    legOf('leg-gone', 'bank-1', 'inst-1', 'Kamata — Kredit Primer #1 (5,00 RSD)', { import_batch_id: null, deleted_at: 'tada' }),
    // Another statement's row.
    row('bank-9', { import_batch_id: 'batch-9' }),
  ]

  it('finds the linked payments of the batch and counts their rows outside it', async () => {
    const db = linkedSeed(rows())
    expect(await linkedPaymentsInBatch(db.client, 'batch-1')).toEqual({
      payments: ['bank-1', 'bank-2'], outsideLegs: 2, outsideOther: 0, outsideOnLines: 0,
    })
  })

  it('counts the rows outside that were booked from a line of another statement', async () => {
    const db = linkedSeed([
      row('bank-1'),
      legOf('leg-p', 'bank-1', 'inst-1', 'Glavnica — Kredit Primer #1 (800,00 RSD)', { import_batch_id: 'batch-9', statement_line_id: 'line-9' }),
      legOf('leg-i', 'bank-1', 'inst-1', 'Kamata — Kredit Primer #1 (200,00 RSD)', { import_batch_id: null }),
    ])
    expect(await linkedPaymentsInBatch(db.client, 'batch-1')).toEqual({
      payments: ['bank-1'], outsideLegs: 2, outsideOther: 0, outsideOnLines: 1,
    })
  })

  it('says the rows outside the statement could not be checked, never a quiet zero', () => {
    const w = deletionWarning('izvod.txt', counts({ transactions: 2, creditLegs: 1, creditLegsOutside: null }))
    expect(w).toContain(`\n${OUTSIDE_UNKNOWN}\n`)
    expect(OUTSIDE_UNKNOWN).toBe('Nije bilo moguće proveriti da li otplate kredita ovog izvoda imaju redove '
      + 'glavnice ili kamate van ovog izvoda. Ako imaju, ovo brisanje uklanja i te redove.')
    expect(w).not.toMatch(/van ovog izvoda: 0/)
    // Read and none: nothing is said.
    expect(deletionWarning('izvod.txt', counts({ creditLegs: 1, creditLegsOutside: 0 }))).not.toContain(OUTSIDE_UNKNOWN)
    expect(w.trimEnd()).toMatch(/Ovo se ne može poništiti odavde\.$/)
  })

  it('is unknown when a read fails', async () => {
    const db = linkedSeed(rows())
    const real = db.client.from
    db.client.from = (t: string) => {
      if (t === 'credits') throw new Error('Failed to fetch')
      return real(t)
    }
    expect(await linkedPaymentsInBatch(db.client, 'batch-1')).toBeNull()
  })

  it('names them in the warning and in the summary', () => {
    const w = deletionWarning('izvod.txt', counts({ transactions: 2, creditLegs: 3, creditLegsOutside: 2 }))
    expect(w).toContain('· redova glavnice i kamate iz otplata kredita: 3 (od toga van ovog izvoda: 2)')
    expect(deletionSummary({ transactions_deleted: 5, allocations_removed: 0, payments_removed: 2 },
      { creditLegs: 3, creditLegsOutside: 2 }))
      .toBe('Obrisano transakcija: 2, redova glavnice i kamate iz otplata kredita: 3 (od toga van ovog izvoda: 2), '
        + 'otplata kredita uklonjenih u celosti: 2, uklonjeno raspodela: 0.')
  })

  it('says a line of another statement is left with nothing booked from it', () => {
    const one = deletionWarning('izvod.txt', counts({ creditLegs: 2, creditLegsOutside: 2, outsideOnOtherLines: 1 }))
    expect(one).toContain(`\n\n${otherLinesLeft(1)}\n`)
    expect(otherLinesLeft(1)).toBe('Jedan od tih redova van ovog izvoda proknjižen je iz reda drugog izvoda. '
      + 'Brisanje ga uklanja sa njegovom otplatom, a taj red drugog izvoda ostaje, ali bez knjiženja.')
    expect(otherLinesLeft(3)).toBe('Od tih redova van ovog izvoda, 3 je proknjiženo iz redova drugih izvoda. '
      + 'Brisanje ih uklanja sa njihovom otplatom, a ti redovi drugih izvoda ostaju, ali bez knjiženja.')
    expect(deletionWarning('izvod.txt', counts({ creditLegs: 2, creditLegsOutside: 2, outsideOnOtherLines: 0 })))
      .not.toMatch(/drugog izvoda|drugih izvoda/)
  })

  it('does not count a linked line as one the delete cannot undo, and counts its legs outside', async () => {
    // `bank-1` reads as old -- no instalment points to it, no stamped leg of
    // the batch beside it -- but its legs name it, so the delete takes them.
    const c = await gatherDeletion(client({
      transactions: { count: 1, error: null },
      'transactions:legs': { count: 0, data: [], error: null },
      'transactions:lines': { data: [{ id: 'bank-1', transaction_date: '2027-03-10', bank_id: 'b1', partner_id: 'p1' }], error: null },
      credit_installments: { data: [], error: null },
      'transactions:batch': { data: [row('bank-1')], error: null },
      'transactions:named': {
        data: [
          legOf('leg-p', 'bank-1', 'inst-1', 'Glavnica — Kredit Primer #1 (800,00 RSD)', { import_batch_id: null, statement_line_id: 'line-9' }),
          legOf('leg-i', 'bank-1', 'inst-1', 'Kamata — Kredit Primer #1 (200,00 RSD)', { import_batch_id: null }),
        ],
        error: null,
      },
      credits: { data: [], error: null },
    }), 'batch-1')
    expect(c.unlinkedCreditLines).toBe(0)
    expect(c.transactions).toBe(1)
    expect(c.creditLegs).toBe(2)
    expect(c.creditLegsOutside).toBe(2)
    expect(c.outsideOnOtherLines).toBe(1)
  })

  it('still counts a line whose payment is unlinked, and is unknown when the payments cannot be read', async () => {
    const lines = { data: [{ id: 'bank-3', transaction_date: '2027-03-10', bank_id: 'b1', partner_id: 'p1' }], error: null }
    const c = await gatherDeletion(client({
      transactions: { count: 1, error: null },
      'transactions:legs': { count: 0, data: [], error: null },
      'transactions:lines': lines,
      credit_installments: { data: [], error: null },
      'transactions:batch': { data: [row('bank-3')], error: null },
      'transactions:named': { data: [legOf('leg-x', 'bank-3', null, 'Kamata — Kredit Primer #3 (200,00 RSD)', { import_batch_id: null })], error: null },
      credits: { data: [], error: null },
    }), 'batch-1')
    expect(c.unlinkedCreditLines).toBe(1)
    expect(c.creditLegsOutside).toBe(0)

    const u = await gatherDeletion(client({
      transactions: { count: 1, error: null },
      'transactions:legs': { count: 0, data: [], error: null },
      'transactions:lines': lines,
      credit_installments: { data: [], error: null },
      'transactions:batch': { data: null, error: { message: 'denied' } },
    }), 'batch-1')
    expect(u.unlinkedCreditLines).toBeNull()
    expect(u.creditLegsOutside).toBeNull()
    expect(deletionWarning('izvod.txt', u)).toContain(OUTSIDE_UNKNOWN)
  })
})

// ── A stopped post, taken back by the statement delete ────────────────────

describe('what a stopped post says about the lines it had moved', () => {
  it('says the schedule was repriced when the delete named the line and it was', () => {
    expect(movedLinesAfterTakeBack(['Linija A', 'Linija A'], { reprice: [{ credit_id: 'cr-a', from_month: '2027-03' }], repriceNotes: [] }))
      .toBe(' Kretanje na liniji Linija A uklonjeno je sa ostatkom izvoda, a plan otplate kamate ponovo je obračunat.')
  })

  it('says what could not be repriced, in the reprice note', () => {
    expect(movedLinesAfterTakeBack(['Linija A'], { reprice: [{ credit_id: 'cr-a', from_month: '2027-03' }], repriceNotes: ['Beleška.'] }))
      .toBe(' Kretanje na liniji Linija A uklonjeno je sa ostatkom izvoda. Beleška.')
  })

  it('sends him to the button when the database repriced nothing', () => {
    const before = ' Kretanje na liniji Linija A, liniji Linija B uklonjeno je sa ostatkom izvoda, ali plan otplate kamate '
      + 'je već bio prepisan sa njim — napravite ga ponovo na stranici Krediti, dugmetom „Napravi plan otplate“.'
    expect(movedLinesAfterTakeBack(['Linija A', 'Linija B'], null)).toBe(before)
    expect(movedLinesAfterTakeBack(['Linija A', 'Linija B'], { transactions_deleted: 1 })).toBe(before)
    expect(movedLinesAfterTakeBack(['Linija A', 'Linija B'], { reprice: [], repriceNotes: [] })).toBe(before)
  })
})
