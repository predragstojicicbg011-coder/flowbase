import { homeDebt, type HomeCredit, type HomeInstalment, type HomeMovement } from './homeDebt'

// Invented credits and banks. Display currency RSD; one euro is 117 dinars
// (a round stand-in for today's NBS rate); USD has no rate, so a dollar
// credit cannot be converted.

const TODAY = '2026-11-05'
const toShown = (amount: number, currency: string): number | null =>
  currency === 'RSD' ? amount : currency === 'EUR' ? amount * 117 : null

const credit = (o: Partial<HomeCredit>): HomeCredit => ({
  id: 'k1', company_id: 'comp-a', name: 'Kredit Banka Primer', kind: 'annuity', currency: 'RSD',
  principal_amount: 1200000, disbursement_date: '2026-01-15', maturity_date: null,
  rate_margin: null, status: 'active', ...o,
})

/** Twelve monthly instalments of 100.000 principal and 5.000 interest, Feb 2026 – Jan 2027. */
const schedule = (creditId: string, paidThrough: string): HomeInstalment[] =>
  Array.from({ length: 12 }, (_, i) => {
    const total = 2026 * 12 + 1 + i
    const due = `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-15`
    return {
      credit_id: creditId, due_date: due, principal_amount: 100000, interest_amount: 5000,
      status: due <= paidThrough ? 'paid' : 'outstanding', paid_date: due <= paidThrough ? due : null,
    }
  })

const run = (o: {
  credits: HomeCredit[]; instalments?: HomeInstalment[]; months?: string[]
  companyId?: string | null; resets?: Record<string, { effective_from: string; reference_rate: number }[]>
  movements?: HomeMovement[]
}) => homeDebt({
  credits: o.credits, instalments: o.instalments || [], resets: o.resets || {},
  months: o.months || ['2026-01', '2026-02', '2026-03'], today: TODAY,
  companyId: o.companyId ?? null, toShown, currency: 'RSD',
  ...(o.movements ? { movements: o.movements } : {}),
})

const move = (credit_id: string, moved_on: string, kind: 'draw' | 'repay', amount: number | string): HomeMovement =>
  ({ credit_id, moved_on, kind, amount })

describe('an annuity credit', () => {
  it('is drawn in the month it was disbursed and owed from then on', () => {
    const d = run({ credits: [credit({})], instalments: schedule('k1', '2026-02-15'), months: ['2025-12', '2026-01', '2026-02'] })
    expect(d.months.map(m => m.drawn)).toEqual([0, 1200000, 0])
    expect(d.months.map(m => m.balance)).toEqual([0, 1200000, 1100000])
    expect(d.drawn).toBe(1200000)
  })

  it('splits what fell due into principal and interest, and what of it was paid', () => {
    const d = run({ credits: [credit({})], instalments: schedule('k1', '2026-02-15') })
    expect(d.months[1]).toMatchObject({ principalDue: 100000, interestDue: 5000, principalPaid: 100000, interestPaid: 5000 })
    expect(d.months[2]).toMatchObject({ principalDue: 100000, interestDue: 5000, principalPaid: 0, interestPaid: 0 })
    expect(d.principalDue).toBe(200000)
    expect(d.interestDue).toBe(10000)
  })

  it('keeps an unpaid instalment in the balance after it falls due', () => {
    const d = run({ credits: [credit({})], instalments: schedule('k1', '2026-02-15') })
    // March fell due and was not paid: still owed at the end of March.
    expect(d.months[2].balance).toBe(1100000)
    expect(d.owedAtEnd).toBe(1100000)
  })

  it('reduces the balance in the month the money left, not the month it was due', () => {
    const late = schedule('k1', '2026-02-15').map(i =>
      i.due_date === '2026-02-15' ? { ...i, paid_date: '2026-03-02' } : i)
    const d = run({ credits: [credit({})], instalments: late })
    expect(d.months[1].balance).toBe(1200000)
    expect(d.months[2].balance).toBe(1100000)
  })

  it('measures the current month as of today, not as of its last day', () => {
    const ins = schedule('k1', '2026-10-15').map(i =>
      i.due_date === '2026-11-15' ? { ...i, status: 'paid', paid_date: '2026-11-20' } : i)
    const d = run({ credits: [credit({})], instalments: ins, months: ['2026-10', '2026-11'] })
    expect(d.months.map(m => m.balance)).toEqual([300000, 300000])
  })

  it('carries a credit with no schedule at its principal and says so', () => {
    const d = run({ credits: [credit({ name: 'Kredit bez plana' })] })
    expect(d.months[2].balance).toBe(1200000)
    expect(d.notes.join(' ')).toContain('Kredit bez plana nema unet plan otplate')
  })
})

describe('a revolving line', () => {
  const line = (o: Partial<HomeCredit> = {}) => credit({
    id: 'r1', name: 'Revolving Primer', kind: 'revolving', principal_amount: 600000,
    disbursement_date: '2026-01-10', maturity_date: '2026-03-10', rate_margin: 3, ...o,
  })
  const resets = { r1: [{ effective_from: '2025-12-01', reference_rate: 3 }] }

  it('owes its whole principal until it is repaid at maturity and nothing after', () => {
    const repaid: HomeInstalment[] = [{
      credit_id: 'r1', due_date: '2026-03-10', principal_amount: 600000, interest_amount: 3000,
      status: 'paid', paid_date: '2026-03-10',
    }]
    const d = run({ credits: [line({ status: 'closed' })], instalments: repaid, resets, months: ['2026-01', '2026-02', '2026-03', '2026-04'] })
    expect(d.months.map(m => m.balance)).toEqual([600000, 600000, 0, 0])
  })

  it('has interest every month at the margin plus the benchmark, and the principal at maturity', () => {
    const d = run({ credits: [line()], resets })
    // Interest is accrued day by day on 365 (revolvingCredit.accruedInterest),
    // not a twelfth a month: 600.000 at 6% is 3.057,53 for the 31 days from
    // Jan 10 to Feb 10 and 2.761,64 for the 28 days from Feb 10 to Mar 10.
    expect(d.months.map(m => m.interestDue)).toEqual([0, 3057.53, 2761.64])
    expect(d.months.map(m => m.principalDue)).toEqual([0, 0, 600000])
  })

  it('says when there is no rate, and still shows the principal at maturity', () => {
    const d = run({ credits: [line()] })
    expect(d.months.map(m => m.interestDue)).toEqual([0, 0, 0])
    expect(d.months[2].principalDue).toBe(600000)
    expect(d.notes.join(' ')).toContain('Kamata za Revolving Primer nije u grafikonu')
  })

  it('carries a line with no maturity in every month, and says so', () => {
    const d = run({ credits: [line({ maturity_date: null })], resets })
    expect(d.months.map(m => m.balance)).toEqual([600000, 600000, 600000])
    expect(d.notes.join(' ')).toContain('Revolving Primer nema datum dospeća')
  })

  it('still owes a line past its maturity that is active, and says so', () => {
    const d = run({ credits: [line({ status: 'active' })], resets, months: ['2026-03', '2026-04'] })
    expect(d.months.map(m => m.balance)).toEqual([600000, 600000])
    expect(d.notes.join(' ')).toContain('Revolving Primer je prošao rok dospeća, a i dalje je aktivan')
  })

  it('stops owing once its principal instalment is paid', () => {
    const paid: HomeInstalment[] = [{
      credit_id: 'r1', due_date: '2026-03-10', principal_amount: 600000, interest_amount: 3000,
      status: 'paid', paid_date: '2026-03-10',
    }]
    const d = run({ credits: [line({ status: 'active' })], instalments: paid, resets, months: ['2026-03', '2026-04'] })
    expect(d.months.map(m => m.balance)).toEqual([0, 0])
    expect(d.months[0]).toMatchObject({ principalPaid: 600000, interestPaid: 3000 })
    expect(d.notes.join(' ')).not.toContain('rok dospeća')
  })
})

describe('currencies and companies', () => {
  it('converts a euro credit at the rate given, and says so', () => {
    const d = run({ credits: [credit({ currency: 'EUR', principal_amount: 10000 })] })
    expect(d.months[0].drawn).toBe(1170000)
    expect(d.notes.join(' ')).toContain('po današnjem kursu NBS')
  })

  it('leaves out a credit it cannot convert and names it', () => {
    const d = run({ credits: [credit({}), credit({ id: 'k2', name: 'Dolarski kredit', currency: 'USD' })] })
    expect(d.months[0].drawn).toBe(1200000)
    expect(d.notes.join(' ')).toContain('Dolarski kredit nije uračunat')
  })

  it('reads only the chosen company', () => {
    const d = run({
      credits: [credit({}), credit({ id: 'k2', company_id: 'comp-b', principal_amount: 999 })],
      companyId: 'comp-a',
    })
    expect(d.drawn).toBe(1200000)
  })

  it('reports an empty book as no book, not as zero debt', () => {
    const d = run({ credits: [] })
    expect(d.hasBook).toBe(false)
    expect(run({ credits: [credit({})] }).hasBook).toBe(true)
  })
})

describe('the window', () => {
  it('draws no month after the current one', () => {
    const d = run({ credits: [credit({})], months: ['2026-11', '2026-12'] })
    expect(d.months.map(m => m.month)).toEqual(['2026-11'])
  })
})

describe('a credit that is no longer active', () => {
  it('owes nothing after its last recorded payment, so a restructured loan is not counted twice', () => {
    const old = credit({ id: 'old', name: 'Stari kredit', status: 'restructured' })
    const fresh = credit({ id: 'new', name: 'Novi kredit', disbursement_date: '2026-05-20', principal_amount: 500000 })
    // The old loan paid February to April, then was replaced; its later instalments stay outstanding.
    const d = run({
      credits: [old, fresh], instalments: schedule('old', '2026-04-15'),
      months: ['2026-03', '2026-04', '2026-05'],
    })
    expect(d.months.map(m => m.balance)).toEqual([1000000, 0, 500000])
    expect(d.notes.join(' ')).toContain('Stari kredit je restrukturisan; ne računa se u dug.')
  })

  it('leaves out what falls due after it was settled', () => {
    const old = credit({ id: 'old', name: 'Stari kredit', status: 'restructured' })
    const d = run({ credits: [old], instalments: schedule('old', '2026-04-15'), months: ['2026-04', '2026-05'] })
    expect(d.months.map(m => m.principalDue)).toEqual([100000, 0])
  })

  it('owes nothing at any point when no payment was ever recorded, yet still counts as drawn', () => {
    const d = run({ credits: [credit({ name: 'Zatvoren bez plana', status: 'closed' })] })
    expect(d.months.map(m => m.balance)).toEqual([0, 0, 0])
    expect(d.months[0].drawn).toBe(1200000)
    expect(d.notes.join(' ')).toContain('Zatvoren bez plana je zatvoren; ne računa se u dug.')
    expect(d.notes.join(' ')).not.toContain('nema unet plan otplate')
  })

  it('ends a revolving line closed early on its last payment, not at maturity', () => {
    const early: HomeInstalment[] = [{
      credit_id: 'r1', due_date: '2026-02-10', principal_amount: 0, interest_amount: 3000,
      status: 'paid', paid_date: '2026-02-10',
    }]
    const d = run({
      credits: [credit({ id: 'r1', name: 'Revolving Primer', kind: 'revolving', principal_amount: 600000,
        disbursement_date: '2026-01-10', maturity_date: '2026-12-10', rate_margin: 3, status: 'closed' })],
      instalments: early, months: ['2026-01', '2026-02', '2026-03'],
    })
    expect(d.months.map(m => m.balance)).toEqual([600000, 0, 0])
  })

  it('says nothing about a closed loan that was paid off in full', () => {
    const d = run({ credits: [credit({ status: 'closed' })], instalments: schedule('k1', '2027-01-15'), months: ['2026-03'] })
    expect(d.notes.join(' ')).not.toContain('ne računa se u dug')
  })
})

describe('principal repaid in the period, by the day the money left', () => {
  it('counts an instalment due in September and paid in October in October', () => {
    const ins = schedule('k1', '2026-08-15').map(i =>
      i.due_date === '2026-09-15' ? { ...i, status: 'paid', paid_date: '2026-10-03' } : i)
    const october = run({ credits: [credit({})], instalments: ins, months: ['2026-10'] })
    expect(october.principalRepaidInPeriod).toBe(100000)
    const september = run({ credits: [credit({})], instalments: ins, months: ['2026-09'] })
    expect(september.principalRepaidInPeriod).toBe(0)
    // The chart still splits what fell due in September by whether it is paid.
    expect(september.months[0].principalPaid).toBe(100000)
  })

  it('agrees with the balance: drawn less repaid is the change in what is owed', () => {
    const ins = schedule('k1', '2026-06-15').map(i =>
      i.due_date === '2026-06-15' ? { ...i, paid_date: '2026-07-02' } : i)
    const d = run({ credits: [credit({})], instalments: ins, months: ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07'] })
    expect(d.drawn - d.principalRepaidInPeriod).toBe(d.owedAtEnd)
  })
})

describe('a book that cannot be converted', () => {
  it('is still a book, and says why there is no figure', () => {
    const d = run({ credits: [credit({ currency: 'USD', name: 'Dolarski kredit' })] })
    expect(d.hasBook).toBe(true)
    expect(d.notConverted).toBe('Krediti nisu preračunati: nema kursa NBS za danas (USD).')
  })

  it('has no such reason when something could be converted', () => {
    expect(run({ credits: [credit({})] }).notConverted).toBeNull()
  })
})

// ─── A revolving line that moved ────────────────────────────────────────────
//
// `principal_amount` of a revolving line is kept equal to the net of its
// movements by a trigger (20261204090000): it is TODAY's figure. The chart
// draws history, so each month's balance comes from the movements on or
// before that month's measuring point, and the column is not read for it.
describe('a revolving line that moved', () => {
  // Today's net: 600.000 + 200.000 − 400.000.
  const line = (o: Partial<HomeCredit> = {}) => credit({
    id: 'r1', name: 'Revolving Primer', kind: 'revolving', principal_amount: 400000,
    disbursement_date: '2026-01-10', maturity_date: '2026-12-10', rate_margin: 3, ...o,
  })
  const resets = { r1: [{ effective_from: '2025-12-01', reference_rate: 3 }] }
  /** Drawn in January, drawn again in February, part repaid in March. */
  const moved = [
    move('r1', '2026-01-10', 'draw', 600000),
    move('r1', '2026-02-20', 'draw', '200000.00'),
    move('r1', '2026-03-15', 'repay', 400000),
  ]
  const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04']

  it('steps up on a draw and down on a repayment, month by month', () => {
    const d = run({ credits: [line()], movements: moved, resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 800000, 400000, 400000])
    expect(d.owedAtEnd).toBe(400000)
  })

  it('draws each draw in the month it was made, not the column in the month it opened', () => {
    const d = run({ credits: [line()], movements: moved, resets, months: MONTHS })
    expect(d.months.map(m => m.drawn)).toEqual([600000, 200000, 0, 0])
    expect(d.drawn).toBe(800000)
  })

  it('counts a repayment as principal repaid in the period, so drawn less repaid is the change in what is owed', () => {
    const d = run({ credits: [line()], movements: moved, resets, months: MONTHS })
    expect(d.principalRepaidInPeriod).toBe(400000)
    expect(d.drawn - d.principalRepaidInPeriod).toBe(d.owedAtEnd)
    // A window that begins after the draws: only what moved inside it.
    const april = run({ credits: [line()], movements: moved, resets, months: ['2026-03', '2026-04'] })
    expect(april.drawn).toBe(0)
    expect(april.principalRepaidInPeriod).toBe(400000)
  })

  it('measures a closed month at its last day: a repayment on the 31st is in that month', () => {
    const lateRepay = [move('r1', '2026-01-10', 'draw', 600000), move('r1', '2026-03-31', 'repay', 600000)]
    const d = run({ credits: [line({ principal_amount: 0 })], movements: lateRepay, resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 600000, 0, 0])
  })

  it('reads a line repaid in full from its movements, although its column is zero today', () => {
    const repaid = [move('r1', '2026-01-10', 'draw', 600000), move('r1', '2026-02-05', 'repay', 600000)]
    const d = run({ credits: [line({ principal_amount: 0 })], movements: repaid, resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 0, 0, 0])
    expect(d.months[0].drawn).toBe(600000)
  })

  it('accrues the interest on the balance of each day, not on the column', () => {
    const d = run({ credits: [line()], movements: moved, resets, months: MONTHS })
    // 6% a year on 365, billed on the 10th (revolvingCredit.accruedInterest):
    //   Feb 10: 31 days at 600.000                              = 3.057,53
    //   Mar 10: 9 days at 600.000, 19 days at 800.000           = 3.386,30
    //   Apr 10: 4 days at 800.000, 27 days at 400.000           = 2.301,37
    expect(d.months.map(m => m.interestDue)).toEqual([0, 3057.53, 3386.3, 2301.37])
  })

  it('falls due at maturity with what the movements say is owed then', () => {
    const short = line({ maturity_date: '2026-04-10' })
    const d = run({ credits: [short], movements: moved, resets, months: MONTHS })
    expect(d.months.map(m => m.principalDue)).toEqual([0, 0, 0, 400000])
  })

  it('never lets one line owe less than nothing, which would cancel another line', () => {
    const over = [move('r1', '2026-01-10', 'draw', 100000), move('r1', '2026-02-05', 'repay', 150000)]
    const other = credit({ id: 'k2', name: 'Drugi kredit', principal_amount: 500000, disbursement_date: '2025-12-01' })
    const d = run({ credits: [line({ principal_amount: -50000 }), other], movements: over, resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 500000, 500000, 500000])
  })

  it('a seeded line draws exactly what it drew before the movements existed', () => {
    // The migration gave every existing line one opening draw: its principal,
    // on its disbursement date. Nothing on the page may move for it.
    const seeded = line({ principal_amount: 600000, maturity_date: '2026-03-10' })
    const opening = [move('r1', '2026-01-10', 'draw', 600000)]
    const before = run({ credits: [seeded], resets })
    const after = run({ credits: [seeded], movements: opening, resets })
    expect(after.months).toEqual(before.months)
    expect(after.notes).toEqual(before.notes)
    expect(after.principalRepaidInPeriod).toBe(before.principalRepaidInPeriod)
  })

  it('a seeded line that is closed still owes nothing, as before', () => {
    const closed = line({ principal_amount: 600000, status: 'closed' })
    const opening = [move('r1', '2026-01-10', 'draw', 600000)]
    const before = run({ credits: [closed], resets })
    const after = run({ credits: [closed], movements: opening, resets })
    expect(after.months.map(m => m.balance)).toEqual([0, 0, 0])
    expect(after.months).toEqual(before.months)
    expect(after.notes).toEqual(before.notes)
  })

  it('a closed line owes what its movements say until its last one', () => {
    const d = run({ credits: [line({ principal_amount: 0, status: 'closed' })], movements: moved.concat(move('r1', '2026-03-20', 'repay', 400000)), resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 800000, 0, 0])
    expect(d.notes.join(' ')).not.toContain('ne računa se u dug')
  })

  it('carries a line past its maturity while the movements say money is still drawn, and says what would end it', () => {
    const d = run({ credits: [line({ maturity_date: '2026-03-10' })], movements: moved, resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 800000, 400000, 400000])
    const notes = d.notes.join(' ')
    expect(notes).toContain('Revolving Primer je prošao rok dospeća, a i dalje je aktivan')
    expect(notes).toContain('povraćaj nedostaje u kretanjima')
  })

  it('says nothing about maturity for a line its movements repaid before it', () => {
    const repaid = [move('r1', '2026-01-10', 'draw', 600000), move('r1', '2026-03-01', 'repay', 600000)]
    const d = run({ credits: [line({ principal_amount: 0, maturity_date: '2026-03-10' })], movements: repaid, resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 600000, 0, 0])
    expect(d.notes.join(' ')).not.toContain('rok dospeća')
  })

  it('no longer says a line with no maturity is carried in every month, because it falls on a repayment', () => {
    const d = run({ credits: [line({ maturity_date: null })], movements: moved, resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 800000, 400000, 400000])
    const notes = d.notes.join(' ')
    expect(notes).toContain('Revolving Primer nema datum dospeća, pa dug ne pada sam od sebe, nego samo kad se zabeleži povraćaj glavnice')
    expect(notes).not.toContain('vodi kao dug u svakom mesecu')
  })

  it('carries the opening balance of a line with no draw date back to the start, and says it is an assumption', () => {
    // The seed dated its opening draw by a guess: the day the row was typed in.
    const guessed = [move('r1', '2026-02-15', 'draw', 600000), move('r1', '2026-03-15', 'repay', 200000)]
    const d = run({
      credits: [line({ disbursement_date: null, principal_amount: 400000 })], movements: guessed, resets, months: MONTHS,
    })
    expect(d.months.map(m => m.balance)).toEqual([600000, 600000, 400000, 400000])
    // The opening balance is not a draw in the window; it was there before it.
    expect(d.months.map(m => m.drawn)).toEqual([0, 0, 0, 0])
    expect(d.principalRepaidInPeriod).toBe(200000)
    expect(d.notes.join(' ')).toContain('Revolving Primer nema datum povlačenja, pa se početno stanje vodi od početka perioda')
  })

  it('does not step down for a paid principal instalment the movements do not show, and says so', () => {
    const opening = [move('r1', '2026-01-10', 'draw', 600000)]
    const paid: HomeInstalment[] = [{
      credit_id: 'r1', due_date: '2026-03-10', principal_amount: 600000, interest_amount: 3000,
      status: 'paid', paid_date: '2026-03-10',
    }]
    const d = run({
      credits: [line({ principal_amount: 600000, maturity_date: '2026-12-10' })],
      movements: opening, instalments: paid, resets, months: MONTHS,
    })
    expect(d.months.map(m => m.balance)).toEqual([600000, 600000, 600000, 600000])
    expect(d.months[2]).toMatchObject({ principalPaid: 600000, interestPaid: 3000 })
    expect(d.notes.join(' ')).toContain(
      'Revolving Primer: glavnica plaćena po planu otplate nije zabeležena kao povraćaj u kretanjima linije, pa dug ne pada za nju.')
  })

  it('keeps the column for a line whose movements were never recorded', () => {
    const d = run({ credits: [line({ principal_amount: 600000 })], movements: [], resets, months: MONTHS })
    expect(d.months.map(m => m.balance)).toEqual([600000, 600000, 600000, 600000])
    expect(d.months[0].drawn).toBe(600000)
  })

  it('reads each line from its own movements only', () => {
    const two = [
      line(),
      line({ id: 'r2', name: 'Revolving Drugi', principal_amount: 100000 }),
    ]
    const d = run({
      credits: two, resets: { ...resets, r2: resets.r1 }, months: MONTHS,
      movements: [...moved, move('r2', '2026-02-01', 'draw', 100000)],
    })
    expect(d.months.map(m => m.balance)).toEqual([600000, 900000, 500000, 500000])
  })

  it('converts a moved euro line at the rate given', () => {
    const d = run({
      credits: [line({ currency: 'EUR', principal_amount: 4000 })], resets, months: MONTHS,
      movements: [move('r1', '2026-01-10', 'draw', 6000), move('r1', '2026-03-15', 'repay', 2000)],
    })
    expect(d.months.map(m => m.balance)).toEqual([702000, 702000, 468000, 468000])
  })
})
