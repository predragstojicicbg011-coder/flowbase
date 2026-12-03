import {
  registerKeyFor, isSerbia, classifyPartner, registerMismatch, missingAccounts, accountRows, accountsToMarkDedicated, startRun, recordOutcome, runRegisterAccounts,
  functionErrorMessage, REGISTER_DELAY_MS, type RunDeps, type RegisterRunSummary, type AccountInsert,
  type LookupResult, type RegisterKey,
} from './registerAccounts'

// Made-up partners, matični brojevi, PIB-ovi and accounts (the accounts carry
// a valid control number and belong to nobody).
const A1 = '160-0000000123401-25'
const A2 = '265-0000000456702-26'
const A3 = '205-0000000789003-73'

describe('what a partner is looked up by', () => {
  it('its matični broj first', () => {
    expect(registerKeyFor({ registration_number: '1234 5678', tax_id: '100000001' })).toEqual({ mb: '12345678' })
  })
  it('else its PIB, with or without RS', () => {
    expect(registerKeyFor({ registration_number: '', tax_id: 'RS100000001' })).toEqual({ pib: '100000001' })
    expect(registerKeyFor({ registration_number: '123', tax_id: '100000001' })).toEqual({ pib: '100000001' })
  })
  it('nothing when it has neither in full', () => {
    expect(registerKeyFor({ registration_number: null, tax_id: null })).toBeNull()
    expect(registerKeyFor({ registration_number: '0101990710001', tax_id: '1234' })).toBeNull()
  })
  it('a PIB is 9 digits with at most RS before them: another prefix is no key', () => {
    expect(registerKeyFor({ tax_id: 'DE123456789' })).toBeNull()
    expect(registerKeyFor({ tax_id: 'RS 100 000 001' })).toEqual({ pib: '100000001' })
    expect(registerKeyFor({ tax_id: 'x100000001' })).toBeNull()
  })
  it('a partner from another country is not asked, whatever its numbers', () => {
    expect(registerKeyFor({ registration_number: '12345678', tax_id: '100000001', country: 'Nemačka' })).toBeNull()
  })
})

describe('which partners are foreign', () => {
  it.each(['', null, undefined, 'Srbija', 'srbija ', 'Serbia', 'RS', 'Republika Srbija', 'Србија'])('%s is Serbia', country => {
    expect(isSerbia(country as any)).toBe(true)
  })
  it.each(['Nemačka', 'Germany', 'DE', 'Hrvatska', 'Bosna i Hercegovina'])('%s is not', country => {
    expect(isSerbia(country)).toBe(false)
  })
  it('another country, or another country prefix on the tax number, is foreign; no numbers at all is not', () => {
    expect(classifyPartner({ country: 'Austrija', registration_number: '12345678' })).toEqual({ kind: 'foreign' })
    expect(classifyPartner({ country: '', tax_id: 'DE123456789' })).toEqual({ kind: 'foreign' })
    expect(classifyPartner({ country: 'Srbija', tax_id: '' })).toEqual({ kind: 'noKey' })
    expect(classifyPartner({ country: 'Srbija', registration_number: '12345678', tax_id: 'RS100000001' }))
      .toEqual({ kind: 'key', key: { mb: '12345678' }, mb: '12345678', pib: '100000001' })
  })
})

describe('the register against the partner', () => {
  it('agrees when the numbers are the same or one side does not say', () => {
    expect(registerMismatch({ mb: '12345678', pib: '100000001' }, { mb: '12345678', pib: '100000001' })).toBeNull()
    expect(registerMismatch({ mb: '12345678', pib: null }, { mb: '12345678', pib: '100000001' })).toBeNull()
    expect(registerMismatch({ mb: '12345678', pib: '100000001' }, {})).toBeNull()
  })
  it('names a different PIB, and a different MB', () => {
    expect(registerMismatch({ mb: '12345678', pib: '100000001' }, { mb: '12345678', pib: '100000002' }))
      .toBe('PIB kod partnera 100000001, u registru 100000002')
    expect(registerMismatch({ mb: '12345678', pib: '100000001' }, { mb: '87654321', pib: '100000001' }))
      .toBe('MB kod partnera 12345678, u registru 87654321')
  })
})

describe('which accounts are missing', () => {
  it('compares in the 3-13-2 form, whatever way the saved one is written', () => {
    const add = missingAccounts(['160-123401-25', null, ''], [{ account: A1, bankName: 'Banka A' }, { account: A2, bankName: 'Banka B' }])
    expect(add).toEqual([{ account: A2, bankName: 'Banka B' }])
  })
  it('a number the register lists twice is added once', () => {
    expect(missingAccounts([], [{ account: A1 }, { account: '160000000012340125' }])).toEqual([{ account: A1 }])
  })
  it('nothing when the partner has them all', () => {
    expect(missingAccounts(['160000000012340125', A2], [{ account: A1 }, { account: A2 }])).toEqual([])
  })
})

describe('the rows to insert', () => {
  it('a partner with no account: the first added becomes the primary, the rest do not', () => {
    expect(accountRows('p1', 0, [{ account: A1, bankName: 'Banka A' }, { account: A2 }])).toEqual([
      { partner_id: 'p1', account_number: A1, bank_name: 'Banka A', currency: 'RSD', is_primary: true, is_dedicated: false },
      { partner_id: 'p1', account_number: A2, bank_name: null, currency: 'RSD', is_primary: false, is_dedicated: false },
    ])
  })
  it('a dedicated account first: the first ordinary one becomes the primary', () => {
    const rows = accountRows('p', 0, [{ account: A1, dedicated: true }, { account: A2 }, { account: A3 }])
    expect(rows.map(r => r.is_primary)).toEqual([false, true, false])
    expect(rows.map(r => r.is_dedicated)).toEqual([true, false, false])
  })
  it('a partner with a dedicated account only still gets a primary from the first ordinary one', () => {
    expect(accountRows('p', 0, [{ account: A2 }]).map(r => r.is_primary)).toEqual([true])
  })
  it('a partner with an account keeps its primary', () => {
    expect(accountRows('p1', 1, [{ account: A2 }]).map(r => r.is_primary)).toEqual([false])
  })
})

describe('which saved accounts the register calls dedicated', () => {
  const reg = (dedicated: boolean) => [{ account: '105-0000000000001-11', dedicated }]
  it('marks a saved account the register keeps as dedicated, compared canonically', () => {
    expect(accountsToMarkDedicated([{ id: 'x', account_number: '105-1-11', is_dedicated: false }], reg(true))).toEqual(['x'])
  })
  it('an account already marked is not returned', () => {
    expect(accountsToMarkDedicated([{ id: 'x', account_number: '105-1-11', is_dedicated: true }], reg(true))).toEqual([])
  })
  it('never removes a mark: the register saying it is not dedicated returns nothing', () => {
    expect(accountsToMarkDedicated([{ id: 'x', account_number: '105-1-11', is_dedicated: true }], reg(false))).toEqual([])
    expect(accountsToMarkDedicated([{ id: 'x', account_number: '105-1-11', is_dedicated: null }], reg(false))).toEqual([])
  })
  it('an account the register does not know is left alone', () => {
    expect(accountsToMarkDedicated([{ id: 'x', account_number: '160-5-25', is_dedicated: true }], reg(true))).toEqual([])
  })
})

describe('the summary', () => {
  it('starts with who has no matični broj or PIB, and asks the others in order', () => {
    const { queue, summary } = startRun([
      { id: 'p1', name: 'Prvi doo', registration_number: '12345678' },
      { id: 'p2', name: 'Drugi doo' },
      { id: 'p3', name: 'Treći doo', tax_id: '100000001' },
    ])
    expect(queue.map(q => [q.id, q.key])).toEqual([['p1', { mb: '12345678' }], ['p3', { pib: '100000001' }]])
    expect(summary).toMatchObject({ total: 2, done: 0, withoutKey: [{ id: 'p2', name: 'Drugi doo' }], finished: false, stopped: false })
  })

  it('counts each outcome where it belongs', () => {
    let s = startRun([]).summary
    s = recordOutcome(s, { id: 'p1', name: 'Prvi' }, { kind: 'added', count: 2 })
    s = recordOutcome(s, { id: 'p2', name: 'Drugi' }, { kind: 'added', count: 0 })
    s = recordOutcome(s, { id: 'p3', name: 'Treći' }, { kind: 'notFound' })
    s = recordOutcome(s, { id: 'p4', name: 'Četvrti' }, { kind: 'error', message: 'Registar NBS je odgovorio 503.' })
    expect(s).toMatchObject({
      done: 4, accountsAdded: 2,
      partnersChanged: [{ id: 'p1', name: 'Prvi', added: 2 }],
      notFound: [{ id: 'p3', name: 'Treći' }],
      errors: [{ id: 'p4', name: 'Četvrti', message: 'Registar NBS je odgovorio 503.' }],
    })
  })
})

// ── The run, over fakes ─────────────────────────────────────────────────────

const partners = [
  { id: 'p1', name: 'Prvi doo', registration_number: '12345678' },
  { id: 'p2', name: 'Drugi doo', registration_number: null, tax_id: null },
  { id: 'p3', name: 'Treći doo', tax_id: '100000001' },
  { id: 'p4', name: 'Četvrti doo', registration_number: '87654321' },
]

function fakes(over: Partial<RunDeps> = {}, register: Record<string, LookupResult | Error> = {}, saved: Record<string, (string | { id: string; account_number: string; is_dedicated: boolean })[]> = {}) {
  const log: string[] = []
  const inserted: AccountInsert[][] = []
  const marked: string[][] = []
  const progress: RegisterRunSummary[] = []
  const deps: RunDeps = {
    lookup: async (key: RegisterKey) => {
      const k = 'mb' in key ? key.mb : key.pib
      log.push(`lookup ${k}`)
      const r = register[k] ?? { found: false }
      if (r instanceof Error) throw r
      return r
    },
    loadAccounts: async id => { log.push(`load ${id}`); return (saved[id] ?? []).map((a, i) => typeof a === 'string' ? { id: `${id}-a${i}`, account_number: a, is_dedicated: false } : a) },
    insertAccounts: async rows => { log.push(`insert ${rows[0].partner_id}`); inserted.push(rows) },
    markDedicated: async ids => { log.push(`mark ${ids.join(',')}`); marked.push(ids) },
    sleep: async ms => { log.push(`sleep ${ms}`) },
    shouldStop: () => false,
    onProgress: s => { progress.push(s) },
    ...over,
  }
  return { deps, log, inserted, marked, progress }
}

describe('the run', () => {
  it('asks one partner at a time, a second apart, adds only what is missing, and sums it up', async () => {
    const f = fakes({}, {
      '12345678': { found: true, accounts: [{ account: A1, bankName: 'Banka A' }, { account: A2, bankName: 'Banka B' }] },
      '100000001': { found: false },
      '87654321': new Error('Registar NBS je odgovorio 503.'),
    }, { p1: ['160-123401-25'] })
    const s = await runRegisterAccounts(partners, f.deps)
    expect(f.log).toEqual([
      'lookup 12345678', 'load p1', 'insert p1',
      `sleep ${REGISTER_DELAY_MS}`, 'lookup 100000001',
      `sleep ${REGISTER_DELAY_MS}`, 'lookup 87654321',
    ])
    expect(REGISTER_DELAY_MS).toBeGreaterThanOrEqual(1000)
    expect(f.inserted).toEqual([[{ partner_id: 'p1', account_number: A2, bank_name: 'Banka B', currency: 'RSD', is_primary: false, is_dedicated: false }]])
    expect(s).toMatchObject({
      total: 3, done: 3, accountsAdded: 1, finished: true, stopped: false, current: null,
      partnersChanged: [{ id: 'p1', name: 'Prvi doo', added: 1 }],
      withoutKey: [{ id: 'p2', name: 'Drugi doo' }],
      notFound: [{ id: 'p3', name: 'Treći doo' }],
      errors: [{ id: 'p4', name: 'Četvrti doo', message: 'Registar NBS je odgovorio 503.' }],
    })
  })

  it('skips a foreign partner and a DE tax number, asks by an RS-prefixed PIB', async () => {
    const f = fakes({}, { '100000003': { found: true, accounts: [{ account: A3 }], pib: '100000003' } })
    const s = await runRegisterAccounts([
      { id: 'f1', name: 'Primer GmbH', registration_number: '12345678', tax_id: '100000001', country: 'Nemačka' },
      { id: 'f2', name: 'Primer Handel GmbH', tax_id: 'DE123456789', country: '' },
      { id: 'r1', name: 'Primer Srbija doo', tax_id: 'RS100000003', country: 'Srbija' },
    ], f.deps)
    expect(f.log).toEqual(['lookup 100000003', 'load r1', 'insert r1'])
    expect(s).toMatchObject({
      total: 1, accountsAdded: 1, withoutKey: [],
      foreign: [{ id: 'f1', name: 'Primer GmbH' }, { id: 'f2', name: 'Primer Handel GmbH' }],
    })
  })

  it('a register PIB other than the partner one adds nothing and lists the partner with both', async () => {
    const f = fakes({}, { '12345678': { found: true, accounts: [{ account: A1 }], mb: '12345678', pib: '100000002' } })
    const s = await runRegisterAccounts([{ id: 'p1', name: 'Prvi doo', registration_number: '12345678', tax_id: '100000001' }], f.deps)
    expect(f.inserted).toEqual([])
    expect(f.log).toEqual(['lookup 12345678'])
    expect(s).toMatchObject({
      accountsAdded: 0, partnersChanged: [],
      mismatched: [{ id: 'p1', name: 'Prvi doo', detail: 'PIB kod partnera 100000001, u registru 100000002' }],
    })
  })

  it('searching by PIB, an MB the partner does not have in full is not compared', async () => {
    // A partner with a full MB is searched by MB (and its PIB compared, above); a
    // 7-digit MB is no MB, so the PIB is asked and the register's MB stands.
    const f = fakes({}, { '100000001': { found: true, accounts: [{ account: A1 }], mb: '87654321', pib: '100000001' } })
    const s = await runRegisterAccounts([{ id: 'p1', name: 'Prvi doo', registration_number: '1234567', tax_id: '100000001' }], f.deps)
    expect(s.mismatched).toEqual([])
    expect(s.accountsAdded).toBe(1)
  })

  it('says whom it is asking while it asks', async () => {
    const f = fakes()
    await runRegisterAccounts(partners, f.deps)
    const asking = f.progress.filter(p => p.current).map(p => [p.done, p.current?.name])
    expect(asking).toEqual([[0, 'Prvi doo'], [1, 'Treći doo'], [2, 'Četvrti doo']])
  })

  it('a partner with no account gets its first one as the primary', async () => {
    const f = fakes({}, { '12345678': { found: true, accounts: [{ account: A1 }, { account: A3 }] } })
    await runRegisterAccounts([partners[0]], f.deps)
    expect(f.inserted[0].map(r => [r.account_number, r.is_primary])).toEqual([[A1, true], [A3, false]])
  })

  it('a partner with every account changes nothing and is not counted as changed', async () => {
    const f = fakes({}, { '12345678': { found: true, accounts: [{ account: A1 }] } }, { p1: [A1] })
    const s = await runRegisterAccounts([partners[0]], f.deps)
    expect(f.inserted).toEqual([])
    expect(s.partnersChanged).toEqual([])
    expect(s.done).toBe(1)
  })

  it('marks a saved account the register keeps as dedicated, and counts it', async () => {
    const f = fakes({}, { '12345678': { found: true, accounts: [{ account: A1 }, { account: '105-0000000000001-11', dedicated: true }] } },
      { p1: [A1, { id: 'acc-1', account_number: '105-0000000000001-11', is_dedicated: false }] })
    const s = await runRegisterAccounts([partners[0]], f.deps)
    expect(f.marked).toEqual([['acc-1']])
    expect(f.inserted).toEqual([])
    expect(s.markedDedicated).toBe(1)
    expect(s.partnersChanged).toEqual([])
  })

  it('a second run, with the account already marked, calls nothing', async () => {
    const f = fakes({}, { '12345678': { found: true, accounts: [{ account: '105-0000000000001-11', dedicated: true }] } },
      { p1: [{ id: 'acc-1', account_number: '105-0000000000001-11', is_dedicated: true }] })
    const s = await runRegisterAccounts([partners[0]], f.deps)
    expect(f.marked).toEqual([])
    expect(f.inserted).toEqual([])
    expect(s.markedDedicated).toBe(0)
  })

  it('a new primary counts ordinary accounts only: a saved dedicated one does not make the new ordinary account secondary', async () => {
    const f = fakes({}, { '12345678': { found: true, accounts: [{ account: A1 }] } },
      { p1: [{ id: 'acc-1', account_number: '105-0000000000001-11', is_dedicated: true }] })
    await runRegisterAccounts([partners[0]], f.deps)
    expect(f.inserted[0].map(r => [r.account_number, r.is_primary])).toEqual([[A1, true]])
  })

  it('a refused mark is an error of that partner', async () => {
    const f = fakes({ markDedicated: async () => { throw new Error('denied') } },
      { '12345678': { found: true, accounts: [{ account: '105-0000000000001-11', dedicated: true }] } },
      { p1: [{ id: 'acc-1', account_number: '105-0000000000001-11', is_dedicated: false }] })
    const s = await runRegisterAccounts([partners[0]], f.deps)
    expect(s.errors).toEqual([{ id: 'p1', name: 'Prvi doo', message: 'denied' }])
    expect(s.markedDedicated).toBe(0)
  })

  it('a refused insert is an error of that partner, and the run goes on', async () => {
    const f = fakes({ insertAccounts: async () => { throw new Error('permission denied') } }, {
      '12345678': { found: true, accounts: [{ account: A1 }] },
      '87654321': { found: true, accounts: [{ account: A2 }] },
    })
    const s = await runRegisterAccounts(partners, f.deps)
    expect(s.errors.map(e => [e.name, e.message])).toEqual([['Prvi doo', 'permission denied'], ['Četvrti doo', 'permission denied']])
    expect(s.accountsAdded).toBe(0)
    expect(s.finished).toBe(true)
  })

  it('stops between partners when asked, and says so', async () => {
    let stop = false
    const f = fakes({ shouldStop: () => stop, sleep: async () => { stop = true } }, {})
    const s = await runRegisterAccounts(partners, f.deps)
    expect(f.log).toEqual(['lookup 12345678'])
    expect(s).toMatchObject({ done: 1, total: 3, stopped: true, finished: false, current: null })
  })

  it('no partner with a matični broj or PIB asks nothing and is finished', async () => {
    const f = fakes()
    const s = await runRegisterAccounts([partners[1]], f.deps)
    expect(f.log).toEqual([])
    expect(s).toMatchObject({ total: 0, finished: true, withoutKey: [{ id: 'p2', name: 'Drugi doo' }] })
  })
})

describe('a failed function call', () => {
  it('reads the function own message from the response', async () => {
    const err = { message: 'Edge Function returned a non-2xx status code', context: { json: async () => ({ success: false, error: 'PIB ima 9 cifara.' }) } }
    expect(await functionErrorMessage(err)).toBe('PIB ima 9 cifara.')
  })
  it('falls back to the client message', async () => {
    expect(await functionErrorMessage({ message: 'Failed to fetch' })).toBe('Failed to fetch')
    expect(await functionErrorMessage({ message: 'x', context: { json: async () => { throw new Error('not json') } } })).toBe('x')
  })
})
