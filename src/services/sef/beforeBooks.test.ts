import {
  turnoverOf, isBeforeBooks, markLabel, ignoreAllLabel, confirmIgnoreAll, ignoredLine, ignoredFlag,
  proposalLine, linkedLine, linkFailedLine, ignoreRows, unignoreRows, loadOpeningProposals, linkOpeningRow, BEFORE_BOOKS_TEXT,
} from './beforeBooks'

// The rule the inboxes mark rows by, its words, and the calls behind
// "Zanemari", "Vrati" and the opening-balance proposals. Invented data only.

describe('turnoverOf', () => {
  it('reads the column the database keeps', () => {
    expect(turnoverOf({ turnover_date: '2026-10-15' })).toBe('2026-10-15')
  })
  it('reads a timestamp-shaped value by its date', () => {
    expect(turnoverOf({ turnover_date: '2026-10-15T00:00:00' })).toBe('2026-10-15')
  })
  it('is null without the column, for a null and for something that is not a date', () => {
    expect(turnoverOf({})).toBeNull()
    expect(turnoverOf({ turnover_date: null })).toBeNull()
    expect(turnoverOf({ turnover_date: '2026-02-30' })).toBeNull()
    expect(turnoverOf({ turnover_date: 'nije datum' })).toBeNull()
    expect(turnoverOf(null)).toBeNull()
  })
  it('never computes its own date from the delivery or the sent date (R1)', () => {
    const row = { turnover_date: null, delivery_date: '2026-10-01', sent_date: '2026-10-02T10:00:00Z' } as any
    expect(turnoverOf(row)).toBeNull()
    expect(isBeforeBooks(row, '2026-11-01')).toBe(false)
  })
})

describe('isBeforeBooks', () => {
  it('is false while books start is not set', () => {
    expect(isBeforeBooks({ turnover_date: '2020-01-01' }, null)).toBe(false)
    expect(isBeforeBooks({ turnover_date: '2020-01-01' }, '')).toBe(false)
    expect(isBeforeBooks({ turnover_date: '2020-01-01' }, 'nije datum')).toBe(false)
  })
  it('is true strictly before books start', () => {
    expect(isBeforeBooks({ turnover_date: '2026-10-31' }, '2026-11-01')).toBe(true)
    expect(isBeforeBooks({ turnover_date: '2026-11-01' }, '2026-11-01')).toBe(false)
    expect(isBeforeBooks({ turnover_date: '2026-11-02' }, '2026-11-01')).toBe(false)
  })
  it('is false for a row without a turnover date', () => {
    expect(isBeforeBooks({ turnover_date: null }, '2026-11-01')).toBe(false)
  })
})

describe('the words', () => {
  it('says the mark and the header action with the date', () => {
    expect(markLabel('2026-11-01')).toBe('Promet pre 01.11.2026')
    expect(ignoreAllLabel('2026-11-01')).toBe('Zanemari sve sa prometom pre 01.11.2026')
  })
  it('asks with the count before ignoring all', () => {
    expect(confirmIgnoreAll(1, '2026-11-01')).toBe(
      'Zanemariti 1 fakturu sa prometom pre 01.11.2026?\n\nZanemarene fakture prelaze u karticu „Zanemarene“, ne utiču ni na šta i mogu da se vrate.')
    expect(confirmIgnoreAll(3, '2026-11-01')).toMatch(/^Zanemariti 3 fakture sa prometom pre 01\.11\.2026\?/)
    expect(confirmIgnoreAll(5, '2026-11-01')).toMatch(/^Zanemariti 5 faktura /)
  })
  it('says how many were ignored', () => {
    expect(ignoredLine(1)).toBe('Zanemareno: 1 faktura. Nalaze se u kartici „Zanemarene“.')
    expect(ignoredLine(2)).toBe('Zanemareno: 2 fakture. Nalaze se u kartici „Zanemarene“.')
    expect(ignoredLine(0)).toBe('Nijedna faktura nije zanemarena. Spisak je osvežen.')
  })
  it('flags an ignored row with its day and reason', () => {
    expect(ignoredFlag('2026-11-29', 'Promet pre početka knjiga')).toBe('Zanemarena 29.11.2026: Promet pre početka knjiga')
    expect(ignoredFlag('', null)).toBe('Zanemarena')
  })
  it('says a proposal and a link, with or without a number', () => {
    expect(proposalLine('F-1')).toBe('Predlog: faktura F-1 iz početnog stanja')
    expect(proposalLine(null)).toBe('Predlog: faktura bez broja iz početnog stanja')
    expect(linkedLine('F-1')).toBe('Povezano: faktura sa SEF-a je sada dokument fakture F-1 iz početnog stanja.')
    expect(linkedLine('  ')).toBe('Povezano: faktura sa SEF-a je sada dokument fakture bez broja iz početnog stanja.')
    expect(linkFailedLine('nije dozvoljeno')).toBe('Povezivanje nije uspelo: nije dozvoljeno')
  })
  it('keeps the fixed words', () => {
    expect(BEFORE_BOOKS_TEXT).toMatchObject({
      ignore: 'Zanemari', ignoredTab: 'Zanemarene', restore: 'Vrati',
      ignoredEmpty: 'Nijedna faktura nije zanemarena.', link: 'Poveži sa početnim stanjem',
    })
  })
})

describe('ignoreRows / unignoreRows', () => {
  const client = (answer: any) => {
    const calls: any[] = []
    return {
      calls,
      c: { rpc: async (fn: string, args: any) => { calls.push([fn, args]); if (answer instanceof Error) throw answer; return answer }, from: () => null },
    }
  }
  it('sends the ids to sef_inbox_ignore and returns the count it moved', async () => {
    const f = client({ data: 2, error: null })
    expect(await ignoreRows(f.c, ['a', 'b', 'c'])).toEqual({ ok: true, n: 2 })
    expect(f.calls).toEqual([['sef_inbox_ignore', { p_ids: ['a', 'b', 'c'] }]])
  })
  it('sends the ids to sef_inbox_unignore', async () => {
    const f = client({ data: 1, error: null })
    expect(await unignoreRows(f.c, ['a'])).toEqual({ ok: true, n: 1 })
    expect(f.calls).toEqual([['sef_inbox_unignore', { p_ids: ['a'] }]])
  })
  it('passes the database refusal through as it came', async () => {
    const f = client({ data: null, error: { message: 'Početak knjiga nije podešen, pa nijedna faktura ne može da se zanemari. Ništa nije promenjeno.' } })
    expect(await ignoreRows(f.c, ['a'])).toEqual({ ok: false, message: 'Početak knjiga nije podešen, pa nijedna faktura ne može da se zanemari. Ništa nije promenjeno.' })
  })
  it('says the server did not answer when the call throws', async () => {
    expect(await ignoreRows(client(new Error('network')).c, ['a'])).toEqual({ ok: false, message: 'Server nije odgovorio. Pokušajte ponovo.' })
  })
})

describe('linkOpeningRow (R15)', () => {
  const client = (answer: any) => {
    const calls: any[] = []
    return {
      calls,
      c: { rpc: async (fn: string, args: any) => { calls.push([fn, args]); if (answer instanceof Error) throw answer; return answer }, from: () => null },
    }
  }
  it('links through the function that checks the proposal again, never the unchecked manual link', async () => {
    const f = client({ data: null, error: null })
    await expect(linkOpeningRow(f.c, 'r1', 'o1')).resolves.toBeUndefined()
    expect(f.calls).toEqual([['sef_inbox_link_opening_row', { p_id: 'r1', p_invoice_id: 'o1' }]])
  })
  it('throws the database refusal as it came', async () => {
    const f = client({ data: null, error: { message: 'Ta faktura iz početnog stanja već ima svoju fakturu sa SEF-a. Ništa nije promenjeno.' } })
    await expect(linkOpeningRow(f.c, 'r1', 'o1')).rejects.toThrow('Ta faktura iz početnog stanja već ima svoju fakturu sa SEF-a. Ništa nije promenjeno.')
  })
  it('says the server did not answer when the call throws or the refusal has no words', async () => {
    await expect(linkOpeningRow(client(new Error('Failed to fetch')).c, 'r1', 'o1')).rejects.toThrow('Server nije odgovorio. Pokušajte ponovo.')
    await expect(linkOpeningRow(client({ data: null, error: {} }).c, 'r1', 'o1')).rejects.toThrow('Server nije odgovorio. Pokušajte ponovo.')
  })
})

describe('loadOpeningProposals', () => {
  const q = (over: Record<string, unknown> = {}) => ({
    rowId: 'r1', companyId: 'co1', direction: 'purchase' as const, vatNumber: '100000001',
    number: 'F-1', documentType: 'Invoice', amount: 1200, currency: 'RSD', ...over,
  })
  function fake(matches: Record<string, any>, invoices: any[], invoiceError: any = null) {
    const rpcs: any[] = []
    const ins: any[] = []
    return {
      rpcs, ins,
      c: {
        rpc: async (fn: string, args: any) => {
          rpcs.push([fn, args])
          const a = matches[args.p_number]
          if (a instanceof Error) throw a
          return a ?? { data: [], error: null }
        },
        from: (t: string) => ({
          select: () => ({
            in: async (col: string, ids: string[]) => { ins.push([t, col, ids]); return { data: invoices.filter(i => ids.includes(i.id)), error: invoiceError } },
          }),
        }),
      },
    }
  }

  it('asks opening_match with the row and names each candidate by its number', async () => {
    const f = fake({ 'F-1': { data: [{ invoice_id: 'o1', sure: true }, { invoice_id: 'o2', sure: false }], error: null } },
      [{ id: 'o1', invoice_number: 'F-1', invoice_date: '2026-10-10', amount: -1200, currency: 'RSD' },
       { id: 'o2', invoice_number: null, invoice_date: '2026-09-01', amount: 1200, currency: null }])
    const a = await loadOpeningProposals(f.c, [q()])
    expect(f.rpcs).toEqual([['opening_match', {
      p_company: 'co1', p_direction: 'purchase', p_vat: '100000001', p_number: 'F-1',
      p_doc_type: 'Invoice', p_amount: 1200, p_currency: 'RSD',
    }]])
    expect(f.ins).toEqual([['invoices', 'id', ['o1', 'o2']]])
    expect(a.problem).toBeNull()
    expect(a.byRow.get('r1')).toEqual([
      { invoiceId: 'o1', sure: true, number: 'F-1', date: '2026-10-10', amount: -1200, currency: 'RSD' },
      { invoiceId: 'o2', sure: false, number: null, date: '2026-09-01', amount: 1200, currency: null },
    ])
  })

  it('does not ask for a row without a company or without a PIB, and reads no invoices when nothing matched', async () => {
    const f = fake({}, [])
    const a = await loadOpeningProposals(f.c, [q({ companyId: null }), q({ rowId: 'r2', vatNumber: ' ' }), q({ rowId: 'r3', number: 'X' })])
    expect(f.rpcs.map(r => r[1].p_number)).toEqual(['X'])
    expect(f.ins).toEqual([])
    expect(a.byRow.size).toBe(0)
  })

  it('leaves out a candidate the caller cannot read', async () => {
    const f = fake({ 'F-1': { data: [{ invoice_id: 'hidden', sure: true }], error: null } }, [])
    const a = await loadOpeningProposals(f.c, [q()])
    expect(a.byRow.size).toBe(0)
  })

  it('reports one failed question and keeps the answers of the rest', async () => {
    const f = fake({
      'F-1': { data: null, error: { message: 'nije dozvoljeno' } },
      'F-2': { data: [{ invoice_id: 'o2', sure: false }], error: null },
      'F-3': new Error('mreža'),
    }, [{ id: 'o2', invoice_number: 'F-2', invoice_date: null, amount: 5, currency: 'EUR' }])
    const a = await loadOpeningProposals(f.c, [q(), q({ rowId: 'r2', number: 'F-2' }), q({ rowId: 'r3', number: 'F-3' })])
    expect(Array.from(a.byRow.keys())).toEqual(['r2'])
    expect(a.problem).toMatch(/^Predlozi iz početnog stanja nisu mogli da se pročitaju: /)
  })

  it('reads the candidates in chunks of 200 ids', async () => {
    const n = 201
    const matches: Record<string, any> = {}
    const invoices: any[] = []
    for (let i = 0; i < n; i++) {
      matches[`N${i}`] = { data: [{ invoice_id: `o${i}`, sure: true }], error: null }
      invoices.push({ id: `o${i}`, invoice_number: `P-${i}`, invoice_date: null, amount: 1, currency: 'RSD' })
    }
    const f = fake(matches, invoices)
    const a = await loadOpeningProposals(f.c, Array.from({ length: n }, (_, i) => q({ rowId: `r${i}`, number: `N${i}` })))
    expect(f.ins.map(x => x[2].length)).toEqual([200, 1])
    expect(a.byRow.size).toBe(n)
    expect(a.problem).toBeNull()
  })

  it('reports an unreadable invoices list', async () => {
    const f = fake({ 'F-1': { data: [{ invoice_id: 'o1', sure: true }], error: null } }, [], { message: 'odbijeno' })
    const a = await loadOpeningProposals(f.c, [q()])
    expect(a.byRow.size).toBe(0)
    expect(a.problem).toBe('Predlozi iz početnog stanja nisu mogli da se pročitaju: odbijeno')
  })
})
