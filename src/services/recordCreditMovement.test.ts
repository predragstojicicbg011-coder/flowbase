import {
  recordCreditMovement, replaceableFrom, ledgerRows, rewriteSchedule,
  sayWhatTheScheduleDid, sayWhatTheScheduleWrote, repriceRevolving,
} from './recordCreditMovement'
import { closeCreditIfSettled } from './closeCreditIfSettled'

// ── A client that answers like PostgREST, and remembers what it was asked ───
//
// Tables are plain arrays and filters are really applied, so an assertion about
// "what the delete took" is about rows and not about a call that was made. Every
// write is logged in order, which is what the ordering tests read.

type Row = Record<string, any>
type Op = { table: string, op: 'insert' | 'delete', payload?: any, filters: [string, any][] }

function makeClient(
  tables: Record<string, Row[]>, fail: Record<string, string> = {}, thrown: Record<string, string> = {},
) {
  const log: Op[] = []
  /** Every read of the ledger: the range it asked for and how it sorted. */
  const reads: { span: [number, number] | null, sorts: string[] }[] = []
  const from = (table: string) => {
    const filters: [string, any][] = []
    let op: 'select' | 'insert' | 'delete' = 'select'
    let payload: any
    let single = false
    let span: [number, number] | null = null
    const sorts: string[] = []
    const apply = (rows: Row[]) => rows.filter(r => filters.every(([k, v]) => {
      if (k === 'eq') return r[v[0]] === v[1]
      if (k === 'in') return v[1].includes(r[v[0]])
      if (k === 'gte') return String(r[v[0]]) >= v[1]
      if (k === 'or') {
        // The one money test this code writes; anything else is a stub gap.
        if (v !== 'paid_amount.is.null,paid_amount.eq.0') throw new Error(`stub cannot read or(${v})`)
        return r.paid_amount === null || r.paid_amount === undefined || Number(r.paid_amount) === 0
      }
      throw new Error(`stub cannot read ${k}`)
    }))
    const settle = () => {
      const key = `${table}.${op}`
      // A thrown error is what a network failure looks like when the client
      // does not convert it, and the case a try/catch exists for.
      if (thrown[key]) throw new Error(thrown[key])
      if (fail[key]) return { data: null, error: { message: fail[key] } }
      if (op === 'insert') {
        log.push({ table, op, payload, filters })
        ;(tables[table] ||= []).push(...[].concat(payload))
        return { data: null, error: null }
      }
      if (op === 'delete') {
        log.push({ table, op, filters })
        const doomed = new Set(apply(tables[table] || []))
        tables[table] = (tables[table] || []).filter(r => !doomed.has(r))
        return { data: null, error: null }
      }
      const all = apply(tables[table] || [])
      // PostgREST answers at most 1000 rows to any request and says nothing
      // about the rest, so a read that does not page is cut off here too.
      const [lo, hi] = span || [0, 999]
      const rows = all.slice(lo, Math.min(hi + 1, lo + 1000))
      if (table === 'credit_movements') reads.push({ span, sorts: [...sorts] })
      return single
        ? { data: rows[0] ?? null, error: rows[0] ? null : { message: 'no row' } }
        : { data: rows, error: null }
    }
    const chain: any = {
      select: () => chain,
      insert: (p: any) => { op = 'insert'; payload = p; return chain },
      delete: () => { op = 'delete'; return chain },
      eq: (c: string, v: any) => { filters.push(['eq', [c, v]]); return chain },
      in: (c: string, v: any[]) => { filters.push(['in', [c, v]]); return chain },
      gte: (c: string, v: string) => { filters.push(['gte', [c, v]]); return chain },
      or: (v: string) => { filters.push(['or', v]); return chain },
      order: (c: string) => { sorts.push(c); return chain },
      range: (a: number, b: number) => { span = [a, b]; return chain },
      single: () => { single = true; return Promise.resolve(settle()) },
      then: (ok: any, bad: any) => Promise.resolve(settle()).then(ok, bad),
    }
    return chain
  }
  return { client: { from }, tables, log, reads }
}

const writes = (log: Op[], table: string, op: Op['op']) =>
  log.filter(l => l.table === table && l.op === op)

// A line drawn 2026-01-15 for 1,000 at 3% + 2.95%, maturing a year on.
const credit = (over: Row = {}) => ({
  id: 'c1', kind: 'revolving',
  disbursement_date: '2026-01-15', maturity_date: '2027-01-15',
  rate_margin: 2.95, principal_amount: 1000, day_count: 365,
  ...over,
})
const reset = { credit_id: 'c1', effective_from: '2026-01-01', reference_rate: 3 }
const opening = { id: 'm0', credit_id: 'c1', moved_on: '2026-01-15', kind: 'draw', amount: 1000 }

const inst = (due_date: string, over: Row = {}) => ({
  credit_id: 'c1', installment_no: 1, due_date, status: 'outstanding', paid_amount: 0,
  principal_amount: 0, interest_amount: 5, total_amount: 5, ...over,
})

const repay = (moved_on: string, amount: number | string, over: Row = {}) =>
  ({ credit_id: 'c1', kind: 'repay' as const, moved_on, amount, ...over })

describe('reading a line with more than a thousand movements', () => {
  // The balance a repayment is weighed against is the net of EVERY movement.
  // An unpaged read sees the first thousand and judges on those.
  const crowd = Array.from({ length: 1500 }, (_, i) => ({
    id: `m${String(i).padStart(4, '0')}`, credit_id: 'c1', moved_on: '2026-01-15', kind: 'draw', amount: 1,
  }))

  it('accepts a repayment that only the rows past the first thousand make affordable', async () => {
    const { client, tables } = makeClient({
      credits: [credit({ principal_amount: 1500 })], credit_movements: [...crowd], credit_rate_resets: [reset],
    })
    // 1,500 owed in all, 1,000 in the first page: 1,400 fits only the former.
    const res = await recordCreditMovement(client, repay('2026-09-10', 1400))
    expect(res.ok).toBe(true)
    expect(tables.credit_movements.filter((m: Row) => m.kind === 'repay')).toHaveLength(1)
  })

  it('refuses a repayment larger than the whole balance, not just the first page of it', async () => {
    const { client, log } = makeClient({
      credits: [credit({ principal_amount: 1500 })], credit_movements: [...crowd], credit_rate_resets: [reset],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 1600))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('1.500,00')
    expect(log).toEqual([])
  })

  it('pages the ledger on a unique sort', async () => {
    const { client, reads } = makeClient({
      credits: [credit({ principal_amount: 1500 })], credit_movements: [...crowd], credit_rate_resets: [reset],
    })
    await recordCreditMovement(client, repay('2026-09-10', 10))
    expect(reads.length).toBeGreaterThan(2)
    expect(reads.every(r => r.sorts.join() === 'moved_on,id')).toBe(true)
    expect(reads[0].span).toEqual([0, 999])
    expect(reads[1].span).toEqual([1000, 1999])
  })
})

describe('recording a movement', () => {
  it('refuses before it writes anything, when the movement is refused', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    })
    // 5,000 back against a line that owes 1,000.
    const res = await recordCreditMovement(client, repay('2026-09-10', 5000))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('5.000,00')
    expect(log).toEqual([])
  })

  it('refuses a movement dated after today, which the mirror column could not carry', async () => {
    const { client, log } = makeClient({
      credits: [credit({ maturity_date: '2999-01-15' })],
      credit_movements: [opening], credit_rate_resets: [reset],
    })
    const res = await recordCreditMovement(client, repay('2998-01-10', 10))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('posle današnjeg dana')
    expect(log).toEqual([])
  })

  it('refuses a movement against an annuity, even one that would be fine on a line', async () => {
    // A draw: nothing about it is wrong except where it is going.
    const { client, log } = makeClient({ credits: [credit({ kind: 'annuity' })], credit_movements: [] })
    const res = await recordCreditMovement(client, { credit_id: 'c1', kind: 'draw', moved_on: '2026-09-10', amount: 10 })
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('revolving')
    expect(log).toEqual([])
  })

  it('refuses a movement before the line was drawn', async () => {
    // Opened at nothing: a line that owed a principal with an empty ledger
    // would be refused for that first (see the next test).
    const { client, log } = makeClient({ credits: [credit({ principal_amount: 0 })], credit_movements: [], credit_rate_resets: [reset] })
    const res = await recordCreditMovement(client, { credit_id: 'c1', kind: 'draw', moved_on: '2026-01-14', amount: 10 })
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('15.01.2026')
    expect(log).toEqual([])
  })

  it('refuses any movement on a line whose principal has no movement behind it, and writes nothing', async () => {
    // Final review I2 / Ruling R14: the mirror would set the column to this
    // draw alone, and the 1.000,00 the line owes would vanish without a word.
    const { client, log } = makeClient({
      credits: [credit({ name: 'Linija Primer', currency: 'RSD' })], credit_movements: [], credit_rate_resets: [reset],
    })
    const res = await recordCreditMovement(client, { credit_id: 'c1', kind: 'draw', moved_on: '2026-09-10', amount: 100 })
    expect(res.ok).toBe(false)
    expect((res as any).message).toBe('Linija Linija Primer ima glavnicu od 1.000,00 RSD, a nijedno kretanje. '
      + 'Otvorite je u Kreditima i sačuvajte, pa će početno povlačenje biti upisano. Kretanje nije upisano.')
    expect((res as any).recorded).toBeUndefined()
    expect(log).toEqual([])
  })

  it('still records on a line opened at nothing, whose first movement is its first draw', async () => {
    const { client, tables } = makeClient({
      credits: [credit({ principal_amount: 0 })], credit_movements: [], credit_rate_resets: [reset],
    })
    const res = await recordCreditMovement(client, { credit_id: 'c1', kind: 'draw', moved_on: '2026-09-10', amount: 100 })
    expect(res.ok).toBe(true)
    expect(tables.credit_movements).toHaveLength(1)
  })

  it('reports a credit that cannot be read, and writes nothing', async () => {
    const { client, log } = makeClient({ credits: [], credit_movements: [] })
    const res = await recordCreditMovement(client, repay('2026-09-10', 10))
    expect(res.ok).toBe(false)
    expect(log).toEqual([])
  })

  it('bills on the day the line was drawn, and on its own day count', async () => {
    // Drawn on the 20th: the rows fall on the 20th, and 360 is not 365.
    const { client, log } = makeClient({
      credits: [credit({ disbursement_date: '2026-01-20', day_count: 360 })],
      credit_movements: [{ ...opening, moved_on: '2026-01-20' }], credit_rate_resets: [reset],
    })
    await recordCreditMovement(client, repay('2026-09-10', 400))
    const rows = writes(log, 'credit_installments', 'insert')[0].payload as Row[]
    expect(rows[0].due_date).toBe('2026-09-20')
    // 20 days of 1,000 and 11 of 600 at 5.95% over 360: 3.3056 + 1.0908. Over
    // 365 it would be 4.34.
    expect(rows[0].interest_amount).toBe(4.4)
  })

  // ── The divisor a credit row did not carry ───────────────────────────────
  //
  // `day_count` is `not null default 365` in the database, so a row without one
  // cannot arise from this application today. The pin is not about reachability
  // — it is about the SHAPE this plan has now met seven times: `null` turning
  // into `0` where the default was dropped, with every test still green.
  //
  // `Number(null)` is 0 and `Number(undefined)` is NaN. `accruedInterest`
  // returns null for any divisor that is neither 360 nor 365, so `buildSchedule`
  // returns null, `revolvingSchedule` returns [], `rewriteSchedule` reports
  // `rewritten: false` — and the owner is told THE LINE HAS NO BENCHMARK OR NO
  // MATURITY DATE, which is a false diagnosis pointing at a field that is fine,
  // while the stale schedule rows stand.
  //
  // The one unpriced test in this file reaches unpricedness through
  // `resets: []`, an earlier and separately guarded branch, so without these
  // two the branch that matters would never be exercised.

  it('prices a credit whose day_count is null at 365, rather than treating it as unpriced', async () => {
    const { client, log } = makeClient({
      credits: [credit({ disbursement_date: '2026-01-20', day_count: null })],
      credit_movements: [{ ...opening, moved_on: '2026-01-20' }], credit_rate_resets: [reset],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 400))

    expect(res.ok).toBe(true)
    // Not "the line cannot be priced": the schedule WAS rewritten.
    expect((res as any).scheduleRewritten).toBe(true)
    const rows = writes(log, 'credit_installments', 'insert')[0].payload as Row[]
    // The same 20 days of 1,000 and 11 of 600 at 5.95% as the test above, over
    // 365 instead of 360: 3.2603 + 1.0759. Over 360 it would be 4.40, and at a
    // divisor of 0 there would be no row at all.
    expect(rows[0].interest_amount).toBe(4.34)
  })

  it('prices a credit row that carries no day_count column at all at 365', async () => {
    const bare = credit({ disbursement_date: '2026-01-20' }) as Row
    delete bare.day_count
    const { client, log } = makeClient({
      credits: [bare],
      credit_movements: [{ ...opening, moved_on: '2026-01-20' }], credit_rate_resets: [reset],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 400))

    expect(res.ok).toBe(true)
    expect((res as any).scheduleRewritten).toBe(true)
    const rows = writes(log, 'credit_installments', 'insert')[0].payload as Row[]
    expect(rows[0].interest_amount).toBe(4.34)
  })

  it('writes the movement, then rewrites the schedule from its own month', async () => {
    const { client, log, tables } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [
        inst('2026-08-15', { installment_no: 8 }),                       // before the movement's month
        inst('2026-09-15', { installment_no: 9 }),                       // replaced
        inst('2026-10-15', { installment_no: 10, paid_amount: '2.50' }), // money recorded: kept
        inst('2026-11-15', { installment_no: 11 }),                      // replaced
      ],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 400, { transaction_id: 't1' }))
    // October is held by the partly paid row, and the owner is told.
    expect(res).toEqual({ ok: true, scheduleRewritten: true, written: expect.any(Number), monthsHeld: ['2026-10'] })

    // The order: the movement, then the old rows out, then the new rows in.
    expect(log.map(l => `${l.table}.${l.op}`)).toEqual([
      'credit_movements.insert', 'credit_installments.delete', 'credit_installments.insert',
    ])

    const del = log[1]
    expect(del.filters).toContainEqual(['in', ['due_date', ['2026-09-15', '2026-11-15']]])
    expect(del.filters).toContainEqual(['gte', ['due_date', '2026-09-01']])
    expect(del.filters).toContainEqual(['eq', ['status', 'outstanding']])

    const inserted = log[2].payload as Row[]
    // The partly paid October row stands for October, and is not given a twin.
    expect(inserted.map(r => r.due_date)).toEqual(['2026-09-15', '2026-11-15', '2026-12-15', '2027-01-15'])
    // 25 days of 1,000 and 6 of 600 at 5.95% — the repayment is in force from
    // its own day: 4.0753 + 0.5868.
    expect(inserted[0].interest_amount).toBe(4.66)
    expect(inserted[inserted.length - 1].principal_amount).toBe(600)
    // Numbering continues from the highest row that stays.
    expect(inserted.map(r => r.installment_no)).toEqual([11, 12, 13, 14])

    // And what is left standing is what should be.
    expect(tables.credit_installments.map(r => r.due_date).sort()).toEqual([
      '2026-08-15', '2026-09-15', '2026-10-15', '2026-11-15', '2026-12-15', '2027-01-15',
    ])
    expect(tables.credit_installments.find(r => r.due_date === '2026-10-15')!.paid_amount).toBe('2.50')
  })

  it('reprices a month from the movement, not from today: a backdated repayment reaches last quarter', async () => {
    // Rows on both sides of any plausible "today". The movement is in March.
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-02-15'), inst('2026-03-15'), inst('2026-04-15')],
    })
    await recordCreditMovement(client, repay('2026-03-02', 100))
    const del = writes(log, 'credit_installments', 'delete')[0]
    expect(del.filters).toContainEqual(['in', ['due_date', ['2026-03-15', '2026-04-15']]])
  })

  it('writes nothing to the schedule when the movement itself failed', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    }, { 'credit_movements.insert': 'permission denied' })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('permission denied')
    expect(log).toEqual([])
  })

  it('carries the transaction it came from onto the movement', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
    })
    await recordCreditMovement(client, repay('2026-09-10', 100, { transaction_id: 'tx-77' }))
    expect(writes(log, 'credit_movements', 'insert')[0].payload).toMatchObject({
      credit_id: 'c1', kind: 'repay', moved_on: '2026-09-10', amount: 100, transaction_id: 'tx-77',
    })
  })

  it('records no transaction when there was none, as null and not as a missing key', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
    })
    await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(writes(log, 'credit_movements', 'insert')[0].payload.transaction_id).toBeNull()
  })

  it('says the movement was recorded when only the schedule failed, so it is not entered twice', async () => {
    const { client } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    }, { 'credit_installments.insert': 'timeout' })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('JE upisano')
    expect((res as any).message).toContain('timeout')
    // Said as a flag too, so a caller that books a leg beside the movement
    // books it rather than stopping with half the money in.
    expect(res).toMatchObject({ recorded: true })
    expect((res as any).reason).toContain('timeout')
  })

  it('leaves the schedule alone when the line is unpriced, because unknown is not free', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [],
      credit_installments: [inst('2026-09-15')],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    // Recorded, and NOT rewritten: the rows standing may be a forecast of a
    // balance the line no longer has, and the caller has to be able to say so.
    expect(res).toEqual({ ok: true, scheduleRewritten: false, written: 0, monthsHeld: [] })
    expect(writes(log, 'credit_movements', 'insert')).toHaveLength(1)
    expect(writes(log, 'credit_installments', 'delete')).toEqual([])
    expect(writes(log, 'credit_installments', 'insert')).toEqual([])
  })

  it('does not price a line whose margin is unknown at a margin of zero', async () => {
    // `credits.rate_margin` is nullable, and Number(null) is 0: a benchmark
    // alone would price an unpriced line as "EURIBOR + 0" and write a full
    // schedule for it. The resets are there; the margin is not.
    const { client, log } = makeClient({
      credits: [credit({ rate_margin: null })],
      credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(res).toEqual({ ok: true, scheduleRewritten: false, written: 0, monthsHeld: [] })
    expect(writes(log, 'credit_installments', 'delete')).toEqual([])
    expect(writes(log, 'credit_installments', 'insert')).toEqual([])
  })

  it('says the movement was recorded when the schedule step THROWS, not only when it returns an error', async () => {
    const { client, tables } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    }, {}, { 'credit_installments.delete': 'Failed to fetch' })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('JE upisano')
    expect((res as any).message).toContain('ne unosite ga ponovo')
    expect((res as any).message).toContain('Failed to fetch')
    // And it was: the movement is on file.
    expect(tables.credit_movements).toHaveLength(2)
  })

  it('does not claim the movement was recorded when a read before it throws', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening],
    }, {}, { 'credit_movements.select': 'Failed to fetch' })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(res).toEqual({ ok: false, message: 'Failed to fetch' })
    expect(log).toEqual([])
  })

  it('says it cannot tell, when the insert itself throws', async () => {
    // The request may have landed. Neither "it failed" nor "it worked" is true.
    const { client } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
    }, {}, { 'credit_movements.insert': 'Failed to fetch' })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('ne zna se da li')
    expect((res as any).message).not.toContain('JE upisano')
    // Not known to be stored is not stored: the caller stops.
    expect((res as any).recorded).toBeUndefined()
  })

  it('names the dates in UTC when it refuses a future movement', async () => {
    const { client } = makeClient({
      credits: [credit({ maturity_date: '2999-01-15' })],
      credit_movements: [opening], credit_rate_resets: [reset],
    })
    const res = await recordCreditMovement(client, repay('2998-01-10', 10))
    expect((res as any).message).toContain('UTC')
  })

  it('reports the month a partly paid row holds at its old price, and no other', async () => {
    const { client } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [
        inst('2026-09-15', { paid_amount: '1.00' }),
        inst('2026-10-15'),
      ],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(res).toEqual({ ok: true, scheduleRewritten: true, written: expect.any(Number), monthsHeld: ['2026-09'] })
  })

  it('does not name a month that is fully paid, which is history, and still gives it no twin', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [
        inst('2026-09-15', { status: 'paid', paid_amount: '5.00' }),    // settled
        inst('2026-10-15', { paid_amount: '1.00' }),                    // still owes
        inst('2026-11-15'),
      ],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    // October only: the partly paid month is the gap, September is closed.
    expect(res).toEqual({ ok: true, scheduleRewritten: true, written: expect.any(Number), monthsHeld: ['2026-10'] })
    const months = (writes(log, 'credit_installments', 'insert')[0].payload as Row[]).map(r => r.due_date.slice(0, 7))
    expect(months).not.toContain('2026-09')
    expect(months).not.toContain('2026-10')
  })

  it('reads a line whose numbers arrive as strings as priced', async () => {
    // numeric reaches the client as text; `rateOn` drops a string rate and
    // would price the whole line as unknown.
    const { client, log } = makeClient({
      credits: [credit({ rate_margin: '2.95', principal_amount: '1000.00', day_count: '365' })],
      credit_movements: [{ ...opening, amount: '1000.00' }],
      credit_rate_resets: [{ ...reset, reference_rate: '3.0000' }],
      credit_installments: [inst('2026-09-15', { paid_amount: '0.00' })],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', '400.00'))
    expect(res).toEqual({ ok: true, scheduleRewritten: true, written: expect.any(Number), monthsHeld: [] })
    expect(writes(log, 'credit_installments', 'insert')[0].payload[0].interest_amount).toBe(4.66)
    expect(writes(log, 'credit_installments', 'delete')).toHaveLength(1)
  })
})

describe('which scheduled rows a regeneration may replace', () => {
  const rows = [
    { due_date: '2026-08-15', status: 'outstanding', paid_amount: 0 },
    { due_date: '2026-09-15', status: 'outstanding', paid_amount: 0 },
    { due_date: '2026-10-15', status: 'paid', paid_amount: 5 },
    { due_date: '2026-11-15', status: 'outstanding', paid_amount: null },
  ]

  it('replaces an untouched outstanding row at or after the cutoff', () => {
    expect(replaceableFrom(rows, '2026-09')).toEqual(['2026-09-15', '2026-11-15'])
  })

  it('keeps a paid row', () => {
    expect(replaceableFrom([{ due_date: '2026-10-15', status: 'paid', paid_amount: 5 }], '2026-01'))
      .toEqual([])
    // Even one whose paid amount was never set: status says it is settled.
    expect(replaceableFrom([{ due_date: '2026-10-15', status: 'paid', paid_amount: null }], '2026-01'))
      .toEqual([])
  })

  it('keeps a PARTIALLY PAID row, because money is recorded against it', () => {
    // Outstanding, because the remainder is — and the old rule deleted it,
    // throwing away the payment with the forecast.
    expect(replaceableFrom([{ due_date: '2026-10-15', status: 'outstanding', paid_amount: 2.5 }], '2026-01'))
      .toEqual([])
  })

  it('keeps every row before the cutoff month', () => {
    expect(replaceableFrom(rows, '2026-12')).toEqual([])
    // The cutoff month itself is in, and the last day before it is out.
    expect(replaceableFrom([{ due_date: '2026-08-31', status: 'outstanding', paid_amount: 0 }], '2026-09'))
      .toEqual([])
    expect(replaceableFrom([{ due_date: '2026-09-01', status: 'outstanding', paid_amount: 0 }], '2026-09'))
      .toEqual(['2026-09-01'])
  })

  it('takes the cutoff from the movement, not from today', () => {
    // The same rows, two cutoffs: a repayment backdated to August reaches the
    // August row that "this month" would have left alone.
    expect(replaceableFrom(rows, '2026-08')).toContain('2026-08-15')
    expect(replaceableFrom(rows, '2026-11')).not.toContain('2026-08-15')
  })

  it('keeps a row whose paid_amount arrived as a string', () => {
    // numeric is text on the wire, and '250.00' is not the number zero.
    expect(replaceableFrom([{ due_date: '2026-10-15', status: 'outstanding', paid_amount: '250.00' }], '2026-01'))
      .toEqual([])
    expect(replaceableFrom([{ due_date: '2026-10-15', status: 'outstanding', paid_amount: '0.00' }], '2026-01'))
      .toEqual(['2026-10-15'])
  })

  it('keeps a row whose paid amount cannot be read, rather than guess it is nothing', () => {
    expect(replaceableFrom([{ due_date: '2026-10-15', status: 'outstanding', paid_amount: 'n/a' }], '2026-01'))
      .toEqual([])
  })

  it('keeps a row whose paid amount is below zero, as the delete filter does', () => {
    // `paid_amount.eq.0` is what the delete takes. A rule that called this row
    // replaceable would see it survive the delete and be given a twin.
    expect(replaceableFrom([{ due_date: '2026-10-15', status: 'outstanding', paid_amount: -5 }], '2026-01'))
      .toEqual([])
  })

  it('reads a full date as its month', () => {
    expect(replaceableFrom(rows, '2026-09-01')).toEqual(replaceableFrom(rows, '2026-09'))
  })
})

describe('what is written to the ledger', () => {
  const sched = (due_date: string, interest: number, principal = 0) => ({
    installment_no: 1, due_date, principal_amount: principal,
    interest_amount: interest, total_amount: Math.round((principal + interest) * 100) / 100,
  })

  it('skips a row worth nothing, because a repaid line still prices to zeros', () => {
    const out = ledgerRows('c1', [sched('2026-09-15', 4.73), sched('2026-10-15', 0), sched('2026-11-15', 0)], [])
    expect(out.map(r => r.due_date)).toEqual(['2026-09-15'])
  })

  it('keeps a row that is only interest, or only principal', () => {
    const out = ledgerRows('c1', [sched('2026-09-15', 0.01), sched('2027-01-15', 0, 600)], [])
    expect(out).toHaveLength(2)
  })

  it('writes no row for a month a kept row already stands for', () => {
    const out = ledgerRows('c1',
      [sched('2026-09-15', 4), sched('2026-10-15', 4)],
      [{ due_date: '2026-10-20', installment_no: 7 }])
    expect(out.map(r => r.due_date)).toEqual(['2026-09-15'])
    expect(out[0].installment_no).toBe(8)
  })

  it('numbers from 1 when nothing stays, and reads a string number', () => {
    expect(ledgerRows('c1', [sched('2026-09-15', 4)], []).map(r => r.installment_no)).toEqual([1])
    expect(ledgerRows('c1', [sched('2026-09-15', 4)], [{ due_date: '2026-08-15', installment_no: '3' }])
      .map(r => r.installment_no)).toEqual([4])
  })

  it('does not write a line repaid to nothing as months of 0.00', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-10-15'), inst('2026-11-15')],
    })
    const res = await recordCreditMovement(client, repay('2026-09-10', 1000))
    expect(res).toEqual({ ok: true, scheduleRewritten: true, written: expect.any(Number), monthsHeld: [] })
    const inserted = writes(log, 'credit_installments', 'insert')[0].payload as Row[]
    // September still carries 25 days at 1,000. Everything after is nothing.
    expect(inserted.map(r => r.due_date)).toEqual(['2026-09-15'])
    // The old forecast on a balance that no longer exists goes.
    expect(writes(log, 'credit_installments', 'delete')).toHaveLength(1)
  })

  it('writes no insert at all when every row of the schedule is nothing', async () => {
    // Repaid the day it was drawn: every month prices to zero.
    const { client, log, tables } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-02-15')],
    })
    const res = await recordCreditMovement(client, repay('2026-01-15', 1000))
    // Rewritten: the old rows went, and nothing replaced them.
    expect(res).toEqual({ ok: true, scheduleRewritten: true, written: 0, monthsHeld: [] })
    expect(writes(log, 'credit_installments', 'insert')).toEqual([])
    expect(tables.credit_installments).toEqual([])
  })

  it('gives a row the delete will not take no twin', async () => {
    const { client, log, tables } = makeClient({
      credit_installments: [inst('2026-10-15', { paid_amount: -5 })],
    })
    const res = await rewriteSchedule(client, 'c1', [sched('2026-10-15', 4)], '2026-10')
    expect(res).toEqual({ ok: true, written: 0, rewritten: true, monthsHeld: ['2026-10'] })
    expect(writes(log, 'credit_installments', 'delete')).toEqual([])
    expect(tables.credit_installments).toHaveLength(1)
  })

  it('sends no delete when nothing is replaceable', async () => {
    const { client, log } = makeClient({
      credit_installments: [inst('2026-10-15', { paid_amount: '1.00' }), inst('2026-02-15')],
    })
    await rewriteSchedule(client, 'c1', [sched('2026-12-15', 4)], '2026-10')
    expect(writes(log, 'credit_installments', 'delete')).toEqual([])
  })

  it.each([
    ['reading the schedule', { 'credit_installments.select': 'no read' }, 'no read'],
    ['clearing the old rows', { 'credit_installments.delete': 'no delete' }, 'no delete'],
  ])('reports a failure %s, and says the movement stands', async (_label, fail, text) => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    }, fail as any)
    const res = await recordCreditMovement(client, repay('2026-09-10', 100))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain(text)
    expect((res as any).message).toContain('JE upisano')
    // A failed delete is not followed by an insert that would double the schedule.
    expect(writes(log, 'credit_installments', 'insert')).toEqual([])
  })

  it('leaves the old rows when asked to write an empty schedule', async () => {
    const { client, log } = makeClient({ credit_installments: [inst('2026-10-15')] })
    expect(await rewriteSchedule(client, 'c1', [], '2026-09'))
      .toEqual({ ok: true, written: 0, rewritten: false, monthsHeld: [] })
    expect(log).toEqual([])
  })

  it('does not delete a partly paid row that shares a date with an untouched one', async () => {
    const { client, tables } = makeClient({
      credit_installments: [
        inst('2026-10-15', { installment_no: 1, paid_amount: 0 }),
        inst('2026-10-15', { installment_no: 2, paid_amount: '3.00' }),
      ],
    })
    await rewriteSchedule(client, 'c1', [sched('2026-12-15', 4)], '2026-10')
    // #1 went, #2 stays, and the new row continues from it.
    expect(tables.credit_installments.map(r => r.installment_no).sort()).toEqual([2, 3])
  })
})

// ── closeCreditIfSettled, against the real module and a stubbed database ────

jest.mock('../supabase', () => {
  const state: {
    kind: string | null, remaining: number, updates: any[],
    kindError: string | null,
    /** RLS filtering the credit row away: no error, no row. */
    kindFiltered: boolean,
    /** `data: null` with no error, which is not an array at all. */
    kindNull: boolean,
  } = {
    kind: 'annuity', remaining: 0, updates: [],
    kindError: null, kindFiltered: false, kindNull: false,
  }
  const from = (table: string) => {
    let isUpdate = false
    let patch: any
    const chain: any = {
      select: () => chain,
      update: (p: any) => { isUpdate = true; patch = p; return chain },
      eq: () => chain,
      then: (ok: any, bad: any) => {
        if (isUpdate) state.updates.push({ table, patch })
        if (table === 'credits' && !isUpdate && state.kindError) {
          return Promise.resolve({ data: null, error: { message: state.kindError } }).then(ok, bad)
        }
        const data = table === 'credit_installments'
          ? Array.from({ length: state.remaining }, (_, i) => ({ id: `i${i}` }))
          : table === 'credits' && !isUpdate
            ? (state.kindNull ? null : state.kindFiltered ? [] : [{ kind: state.kind }])
            : null
        return Promise.resolve({ data, error: null }).then(ok, bad)
      },
    }
    return chain
  }
  return { supabase: { from }, __state: state }
})
// eslint-disable-next-line @typescript-eslint/no-var-requires
const closeState = require('../supabase').__state

describe('closing, when the kind cannot be read', () => {
  it('returns the error and closes nothing', async () => {
    closeState.kind = 'annuity'; closeState.updates = []; closeState.kindError = 'no kind'
    const res = await closeCreditIfSettled('c1')
    closeState.kindError = null
    expect(res.error?.message).toBe('no kind')
    expect(closeState.updates).toEqual([])
  })

  // ── An empty read is not an error, and used to be guessed past ───────────
  //
  // RLS filters, it does not raise. A caller the policy on `credits` does not
  // let see the row gets `[]` and no error — and in Mintflow the function then
  // read `credit[0]?.kind` as `undefined`, decided that was not 'revolving',
  // and closed the revolving line it had been changed to protect. FlowBase has
  // no page gates, but the rule does not depend on them: an unanswered
  // question closes nothing.

  it('leaves the credit open when the row came back filtered away', async () => {
    closeState.kind = 'revolving'; closeState.remaining = 0
    closeState.updates = []; closeState.kindFiltered = true
    const res = await closeCreditIfSettled('c1')
    closeState.kindFiltered = false

    expect(closeState.updates).toEqual([])
    expect(res.error?.message).toContain('Nije moglo da se pročita')
    expect(res.error?.message).toContain('ostavljen otvoren')
  })

  it('leaves the credit open when the answer is not a list at all', async () => {
    // `data: null` with no error. Not the same shape as `[]` and not covered
    // by a length test: `null.length` is not false, it throws — or, written as
    // `credit != null && credit.length === 0`, it is simply skipped and the
    // credit is closed on an answer that was never given.
    closeState.kind = 'revolving'; closeState.remaining = 0
    closeState.updates = []; closeState.kindNull = true
    const res = await closeCreditIfSettled('c1')
    closeState.kindNull = false

    expect(closeState.updates).toEqual([])
    expect(res.error?.message).toContain('Nije moglo da se pročita')
  })

  it('does not close an ANNUITY either, when the kind could not be read', async () => {
    // Fail closed both ways: the point is not that the line is revolving, it
    // is that nobody knows, and an unanswered question may not close anything.
    closeState.kind = 'annuity'; closeState.remaining = 0
    closeState.updates = []; closeState.kindFiltered = true
    const res = await closeCreditIfSettled('c1')
    closeState.kindFiltered = false

    expect(closeState.updates).toEqual([])
    expect(res.error).not.toBeNull()
  })
})

describe('a line repaid to nothing', () => {
  beforeEach(() => { closeState.kind = 'annuity'; closeState.remaining = 0; closeState.updates = [] })

  it('is left open, because a revolving facility may be drawn again', async () => {
    closeState.kind = 'revolving'
    expect(await closeCreditIfSettled('c1')).toEqual({ error: null })
    expect(closeState.updates).toEqual([])
  })

  it('still closes an annuity whose instalments are all paid', async () => {
    expect(await closeCreditIfSettled('c1')).toEqual({ error: null })
    expect(closeState.updates).toHaveLength(1)
    expect(closeState.updates[0]).toMatchObject({ table: 'credits', patch: { status: 'closed' } })
  })

  it('does not close an annuity that still has something outstanding', async () => {
    closeState.remaining = 2
    await closeCreditIfSettled('c1')
    expect(closeState.updates).toEqual([])
  })
})

describe('a revolving line under its limit, written', () => {
  const drawOf = (amount: number) =>
    ({ credit_id: 'c1', kind: 'draw' as const, moved_on: '2026-09-10', amount })

  it('refuses a draw over the limit before any insert', async () => {
    const { client, log } = makeClient({
      credits: [credit({ credit_limit: 1000, name: 'Revolving A', currency: 'EUR' })],
      credit_movements: [opening], credit_rate_resets: [reset],
    })
    const res = await recordCreditMovement(client, drawOf(0.01))
    expect(res.ok).toBe(false)
    expect((res as any).message).toContain('preko limita od 1.000,00 EUR (raspoloživo: 0,00 EUR)')
    expect(writes(log, 'credit_movements', 'insert')).toEqual([])
    expect(log).toEqual([])
  })

  it('hands the database refusal back as the message, as not stored', async () => {
    // The trigger's own sentence (20261204110000), which carries no SQLSTATE
    // here: it is recognised by its words as well as by its code.
    const sentence = 'Povlačenje od 5,00 EUR dovelo bi liniju Revolving A na 1.005,00 EUR na dan 10.09.2026, preko limita od 1.000,00 EUR (raspoloživo: 0,00 EUR).'
    const { client } = makeClient({
      credits: [credit({ credit_limit: 5000 })],
      credit_movements: [opening], credit_rate_resets: [reset],
    }, { 'credit_movements.insert': sentence })
    const res = await recordCreditMovement(client, drawOf(5))
    expect(res).toEqual({ ok: false, message: sentence })
  })

  it('maps a check_violation code to its message too, not to "Upis kretanja nije uspeo"', async () => {
    const { client } = makeClient({
      credits: [credit({ credit_limit: 5000 })], credit_movements: [opening],
    })
    const real = client.from
    client.from = (t: string) => {
      const c = real(t)
      if (t !== 'credit_movements') return c
      const insert = c.insert
      c.insert = (p: any) => {
        insert(p)
        c.then = (ok: any) => Promise.resolve({ data: null, error: { code: '23514', message: 'linija je odbila povlačenje' } }).then(ok)
        return c
      }
      return c
    }
    const res = await recordCreditMovement(client, drawOf(5))
    expect(res).toEqual({ ok: false, message: 'linija je odbila povlačenje' })
  })
})

// ── What the owner reads, in Serbian ────────────────────────────────────────
//
// Every sentence below reaches a dialog. Mintflow's English must not.

describe('what a recorded movement says', () => {
  const english = /\b(the|was|were|not|recorded|schedule|movement|failed|reading|writing|clearing|credit|line|instalments?)\b/i

  it('names the schedule rows it writes the way the generate button does', () => {
    const out = ledgerRows('c1', [
      { installment_no: 1, due_date: '2026-09-15', principal_amount: 0, interest_amount: 4, total_amount: 4 },
      { installment_no: 2, due_date: '2027-01-15', principal_amount: 600, interest_amount: 4, total_amount: 604 },
    ], [])
    expect(out.map(r => r.notes)).toEqual([
      'Revolving — mesečna kamata',
      'Revolving — otplata glavnice o dospeću',
    ])
  })

  it('sends the owner to Krediti when the schedule could not be rewritten', async () => {
    const { client } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    }, { 'credit_installments.insert': 'timeout' })
    const res = await recordCreditMovement(client, repay('2026-09-10', 100)) as any
    expect(res.message).toContain('Krediti')
    expect(res.message).toContain('Napravi plan otplate')
    // The failure's own text is the database's; the rest is ours.
    expect(res.message.replace('timeout', '')).not.toMatch(english)
  })

  it.each([
    ['the credit row cannot be read', { credits: [] }, {}, {}],
    ['the credit is an annuity', { credits: [credit({ kind: 'annuity' })], credit_movements: [] }, {}, {}],
    ['the insert fails', { credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset] }, { 'credit_movements.insert': 'x' }, {}],
    ['the insert throws', { credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset] }, {}, { 'credit_movements.insert': 'x' }],
    ['the schedule read fails', { credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset], credit_installments: [] }, { 'credit_installments.select': 'x' }, {}],
    ['the schedule delete fails', { credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset], credit_installments: [inst('2026-09-15')] }, { 'credit_installments.delete': 'x' }, {}],
    ['the schedule insert fails', { credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset], credit_installments: [inst('2026-09-15')] }, { 'credit_installments.insert': 'x' }, {}],
    ['the rate resets cannot be read', { credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset] }, { 'credit_rate_resets.select': 'x' }, {}],
  ])('says it in Serbian when %s', async (_label, tables, fail, thrown) => {
    const { client } = makeClient(tables as any, fail as any, thrown as any)
    const res = await recordCreditMovement(client, repay('2026-09-10', 100)) as any
    expect(res.ok).toBe(false)
    expect(res.message.replace(/\bx\b/g, '').replace('no row', '')).not.toMatch(english)
  })

  it('says what the rewrite left standing, naming the months as the owner writes them', () => {
    expect(sayWhatTheScheduleDid([], 'Revolving A', { scheduleRewritten: true, monthsHeld: [] })).toEqual([])
    const unpriced = sayWhatTheScheduleDid([], 'Revolving A', { scheduleRewritten: false, monthsHeld: [] })
    expect(unpriced).toHaveLength(1)
    expect(unpriced[0]).toContain('Revolving A')
    expect(unpriced[0]).toContain('Krediti')
    expect(unpriced[0]).toContain('Budžet i prognoza')
    expect(unpriced[0]).toContain('Novčani tok')
    expect(unpriced[0]).not.toMatch(english)

    const held = sayWhatTheScheduleDid([], 'Revolving A', { scheduleRewritten: true, monthsHeld: ['2026-10', '2026-11'] })
    expect(held).toHaveLength(1)
    expect(held[0]).toContain('10.2026, 11.2026')
    expect(held[0]).not.toContain('2026-10')
    expect(held[0]).not.toMatch(english)
  })

  it('says how many rows it wrote, and nothing when it wrote none', () => {
    expect(sayWhatTheScheduleWrote([], 'Revolving A', { written: 0 })).toEqual([])
    expect(sayWhatTheScheduleWrote([], 'Revolving A', { written: 1 })[0]).toContain('1 rata')
    expect(sayWhatTheScheduleWrote([], 'Revolving A', { written: 3 })[0]).toContain('3 rate')
    const many = sayWhatTheScheduleWrote([], 'Revolving A', { written: 18 })[0]
    expect(many).toContain('18 rata')
    expect(many).toContain('Budžet i prognoza')
    expect(many).not.toMatch(english)
  })
})

describe('repricing a line on its own', () => {
  // `repriceRevolving` is the tail of `recordCreditMovement`, taken out so a
  // removed payment can reprice the line it moved (Mintflow delivery 2,
  // Task 5). The movement path must not have changed by it, and the two must
  // price the same line the same way.
  const schedule = () => [
    inst('2026-08-15', { installment_no: 8 }),
    inst('2026-09-15', { installment_no: 9 }),
    inst('2026-10-15', { installment_no: 10, paid_amount: '2.50' }),
    inst('2026-11-15', { installment_no: 11 }),
  ]

  it("recordCreditMovement still rewrites from the movement's month", async () => {
    const moved = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: schedule(),
    })
    const viaMovement = await recordCreditMovement(moved.client, repay('2026-09-10', 400))

    // The same line with the same movement already on file, repriced alone
    // from the movement's month, writes the same rows.
    const alone = makeClient({
      credits: [credit()],
      credit_movements: [opening, { id: 'm1', ...repay('2026-09-10', 400) }],
      credit_rate_resets: [reset],
      credit_installments: schedule(),
    })
    const viaReprice = await repriceRevolving(alone.client, 'c1', '2026-09')

    expect(viaMovement).toEqual({ ok: true, scheduleRewritten: true, written: 4, monthsHeld: ['2026-10'] })
    expect(viaReprice).toEqual({ ok: true, rewritten: true, written: 4, monthsHeld: ['2026-10'] })
    expect(writes(alone.log, 'credit_installments', 'insert')[0].payload)
      .toEqual(writes(moved.log, 'credit_installments', 'insert')[0].payload)
    expect(writes(alone.log, 'credit_installments', 'delete')[0].filters)
      .toEqual(writes(moved.log, 'credit_installments', 'delete')[0].filters)
    // And it records no movement of its own.
    expect(writes(alone.log, 'credit_movements', 'insert')).toEqual([])
  })

  it('says rewritten: false for a line it cannot price, and touches nothing', async () => {
    const { client, log } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [],
      credit_installments: [inst('2026-09-15')],
    })
    expect(await repriceRevolving(client, 'c1', '2026-09'))
      .toEqual({ ok: true, rewritten: false, written: 0, monthsHeld: [] })
    expect(log).toEqual([])
  })

  it('refuses an annuity, whose schedule is the bank\'s, and writes nothing', async () => {
    const { client, log } = makeClient({
      credits: [credit({ kind: 'annuity' })], credit_movements: [], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    })
    expect(await repriceRevolving(client, 'c1', '2026-09')).toEqual({
      ok: false,
      message: 'Aplikacija obračunava plan otplate samo revolving linije; plan anuitetnog kredita je bankin.',
    })
    expect(log).toEqual([])
  })

  it('reports a credit that cannot be read', async () => {
    const { client } = makeClient({ credits: [], credit_movements: [], credit_rate_resets: [] })
    expect(await repriceRevolving(client, 'c1', '2026-09'))
      .toEqual({ ok: false, message: 'Kredit nije mogao da se pročita: no row.' })
  })

  it('reports a failed write in the words of rewriteSchedule', async () => {
    const { client } = makeClient({
      credits: [credit()], credit_movements: [opening], credit_rate_resets: [reset],
      credit_installments: [inst('2026-09-15')],
    }, { 'credit_installments.insert': 'timeout' })
    expect(await repriceRevolving(client, 'c1', '2026-09')).toEqual({
      ok: false,
      message: 'Upis novog plana otplate nije uspeo: timeout. Stari plan od 09.2026 nadalje je već obrisan.',
    })
  })
})

describe('the two silences, said for a movement and for a removal', () => {
  // Ruling T5a reuses these sentences for a removed payment, a deleted
  // statement, a deleted row and a changed payment. The movement's wording is
  // what the dialogs show today and must not move.
  const silent = { scheduleRewritten: false, monthsHeld: ['2026-10', '2026-11'] }
  const UNPRICED = ', ali plan otplate kamate nije mogao da se prepiše — linija nema referentnu stopu ili datum '
    + 'dospeća, pa kamata ne može da se obračuna. Rate koje su ranije napravljene i dalje stoje, i Budžet i '
    + 'prognoza i Novčani tok ih i dalje čitaju. Ispravite liniju na stranici Krediti i ponovo napravite plan otplate.'

  it('says a movement exactly as before', () => {
    expect(sayWhatTheScheduleDid([], 'Linija Primer', silent)).toEqual([
      `Linija Primer: kretanje je upisano${UNPRICED}`,
      'Linija Primer: za 10.2026, 11.2026 ostaje kamata od pre ovog kretanja, jer tu stoji delimično plaćena rata, '
      + 'koja nije prepisana.',
    ])
  })

  it.each([
    ['removal', 'otplata je uklonjena', 'uklanjanja ove otplate'],
    ['statement', 'izvod je obrisan', 'brisanja izvoda'],
    ['row', 'red je obrisan', 'brisanja reda'],
    ['edit', 'otplata je izmenjena', 'izmene ove otplate'],
    ['drawdown', 'povlačenje je izmenjeno', 'izmene ovog povlačenja'],
    ['drawdownRemoved', 'povlačenje je uklonjeno', 'uklanjanja ovog povlačenja'],
  ] as const)('says a %s in the same sentences, with what happened in place of the movement', (by, happened, since) => {
    expect(sayWhatTheScheduleDid([], 'Linija Primer', silent, by)).toEqual([
      `Linija Primer: ${happened}${UNPRICED}`,
      `Linija Primer: za 10.2026, 11.2026 ostaje kamata od pre ${since}, jer tu stoji delimično plaćena rata, `
      + 'koja nije prepisana.',
    ])
  })
})
