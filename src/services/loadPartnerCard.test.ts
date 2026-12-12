import { loadPartnerCard } from './loadPartnerCard'

// The loader against a fake PostgREST: what it keeps, what it leaves out, and
// that a partner with hundreds of documents is asked about in chunks.

function fakeClient(tables: Record<string, any[]>, calls: { table: string; inSize: number }[]) {
  return {
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => {
      const q: any = {}
      let inSize = 0
      for (const m of ['select', 'eq', 'is', 'order', 'range']) q[m] = () => q
      q.in = (_c: string, ids: string[]) => { inSize = ids.length; return q }
      q.then = (ok: any, bad: any) => {
        calls.push({ table, inSize })
        return Promise.resolve({ data: tables[table] || [], error: null }).then(ok, bad)
      }
      return q
    },
  }
}

const docs = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: `i${i}`, invoice_number: `F-${i}`, invoice_date: '2026-10-01', type: 'expense', document_type: 'invoice',
  currency: 'RSD', amount: 100, amount_rsd: 100, adjusts_invoice_id: null, prior_period: false, advance_open: null, advance_deducted_rsd: 0,
}))

describe('loading a partner card', () => {
  it('keeps a direct transaction linked to a bill out of "direct payments", and names a currency difference', async () => {
    const calls: any[] = []
    const client = fakeClient({
      v_invoice_status: docs(1),
      invoice_transaction_links: [
        { invoice_id: 'i0', transaction_id: 'fx', allocated_amount_rsd: 3, transactions: { transaction_date: '2026-10-02', deleted_at: null, type: 'direct', tx_subtype: 'revenue', note: 'Kursna razlika po fakturi F-0 — plaćeno manje nego što je fakturisano', banks: null } },
        { invoice_id: 'i0', transaction_id: 'rec', allocated_amount_rsd: 97, transactions: { transaction_date: '2026-10-02', deleted_at: null, type: 'direct', tx_subtype: 'expense', note: null, banks: { name: 'OTP banka' } } },
      ],
      transactions: [
        { id: 'fx', transaction_date: '2026-10-02', amount_rsd: 3, tx_subtype: 'revenue', note: 'Kursna razlika', banks: null },
        { id: 'rec', transaction_date: '2026-10-02', amount_rsd: 97, tx_subtype: 'expense', note: null, banks: { name: 'OTP banka' } },
        { id: 'free', transaction_date: '2026-10-03', amount_rsd: 50, tx_subtype: 'expense', note: 'prevoz', banks: { name: 'OTP banka' } },
      ],
    }, calls)
    const d = await loadPartnerCard(client, 'p1', 'co')
    expect(d.direct.map(t => t.id)).toEqual(['free'])
    expect(d.payments.map(p => [p.transaction_id, p.kind, p.direction])).toEqual([['fx', 'fx', 'in'], ['rec', 'payment', 'out']])
  })

  it('asks which documents have a PDF in chunks', async () => {
    const calls: { table: string; inSize: number }[] = []
    await loadPartnerCard(fakeClient({ v_invoice_status: docs(450) }, calls), 'p1', 'co')
    const sef = calls.filter(c => c.table === 'sef_inbox')
    expect(sef.length).toBeGreaterThan(1)
    expect(Math.max(...sef.map(c => c.inSize))).toBeLessThanOrEqual(200)
  })

  it('in euros, reads every amount from the euro columns', async () => {
    const calls: any[] = []
    const client = fakeClient({
      v_invoice_status: [{ ...docs(1)[0], amount_rsd: 11720, amount_eur: 100, advance_deducted_eur: 0 }],
      invoice_transaction_links: [
        { invoice_id: 'i0', transaction_id: 't1', allocated_amount_rsd: 5860, allocated_amount_eur: 50, transactions: { transaction_date: '2026-10-02', deleted_at: null, type: 'bank', tx_subtype: 'expense', note: null, banks: null } },
      ],
      transactions: [{ id: 'free', transaction_date: '2026-10-03', amount_rsd: -2344, amount_eur: -20, tx_subtype: 'expense', note: null, banks: null }],
    }, calls)
    const d = await loadPartnerCard(client, 'p1', 'co', 'EUR')
    expect(d.documents[0].amount_rsd).toBe(100)
    expect(d.payments[0].amount_rsd).toBe(50)
    expect(d.direct[0].amount_rsd).toBe(20)
    expect(d.direct[0].direction).toBe('in')
  })

  it('lists an unlinked refund as money in, a plain expense as out, a revenue as in', async () => {
    const d = await loadPartnerCard(fakeClient({
      v_invoice_status: docs(1),
      transactions: [
        { id: 'r', transaction_date: '2026-10-03', amount_rsd: -140544, amount_eur: -1199.22, tx_subtype: 'expense', note: 'refund', banks: null },
        { id: 'e', transaction_date: '2026-10-04', amount_rsd: 209000, amount_eur: 1784.4, tx_subtype: 'expense', note: null, banks: null },
        { id: 'v', transaction_date: '2026-10-05', amount_rsd: 2344, amount_eur: 20, tx_subtype: 'revenue', note: null, banks: null },
      ],
    }, []), 'p1', 'co')
    expect(d.direct.map(x => [x.id, x.direction, x.amount_rsd]))
      .toEqual([['r', 'in', 140544], ['e', 'out', 209000], ['v', 'in', 2344]])
  })

  it('marks our invoice that SEF holds as stornoed, and nothing else', async () => {
    const client = fakeClient({
      v_invoice_status: [
        { ...docs(1)[0], id: 'r1', invoice_number: 'IF-1', type: 'revenue' },
        { ...docs(1)[0], id: 'r2', invoice_number: 'IF-2', type: 'revenue' },
      ],
      sef_inbox: [
        { imported_invoice_id: 'r1', sef_status: 'Storno' },
        { imported_invoice_id: 'r2', sef_status: 'Approved' },
      ],
    }, [])
    const d = await loadPartnerCard(client, 'p1', 'co')
    expect(d.documents.map(x => [x.id, x.voided ?? null])).toEqual([['r1', 'Stornirana na SEF-u'], ['r2', null]])
  })
})

// ── SEF invoices from before books start (sef_archive) ──────────────────────
// A fake that honours what the archive read filters on: the partner by id,
// the company, and the PIB pattern; books start through the rpc.

function archiveClient(opts: {
  booksStart: string | null
  partners: { id: string; tax_id: string | null }[]
  archive: any[]
  inbox?: any[]
  failArchive?: string
  failInbox?: string
}, seen: { table: string; filters: [string, string, any][] }[] = []) {
  return {
    rpc: async (fn: string) => (fn === 'books_start' ? { data: opts.booksStart, error: null } : { data: null, error: null }),
    from: (table: string) => {
      const filters: [string, string, any][] = []
      const q: any = {}
      for (const m of ['select', 'order', 'range']) q[m] = () => q
      q.eq = (c: string, v: any) => { filters.push(['eq', c, v]); return q }
      q.in = (c: string, v: any) => { filters.push(['in', c, v]); return q }
      q.is = (c: string, v: any) => { filters.push(['is', c, v]); return q }
      q.lt = (c: string, v: any) => { filters.push(['lt', c, v]); return q }
      q.ilike = (c: string, v: any) => { filters.push(['ilike', c, v]); return q }
      const rows = () => {
        if (table === 'partners') return opts.partners
        if (table === 'sef_archive') return opts.archive
        // The loader's other read of sef_inbox (our voided invoices) asks by
        // imported_invoice_id; this fake answers only the R13 read.
        if (table === 'sef_inbox' && filters.some(([op, c]) => op === 'in' && c === 'state')) return opts.inbox ?? []
        return []
      }
      // As PostgREST: `lt` on a null is not true, `is null` only on a null.
      const keep = (r: any) => filters.every(([op, c, v]) =>
        op === 'eq' ? r[c] === v
          : op === 'ilike' ? new RegExp('^' + String(v).replace(/%/g, '.*') + '$', 'i').test(String(r[c] ?? ''))
            : op === 'in' ? (v as any[]).includes(r[c])
              : op === 'is' ? (r[c] ?? null) === v
                : op === 'lt' ? r[c] != null && String(r[c]) < String(v)
                  : true)
      const result = () => {
        seen.push({ table, filters })
        if (table === 'sef_archive' && opts.failArchive) return { data: null, error: { message: opts.failArchive } }
        if (table === 'sef_inbox' && opts.failInbox && filters.some(([op, c]) => op === 'in' && c === 'state')) return { data: null, error: { message: opts.failInbox } }
        return { data: rows().filter(keep), error: null }
      }
      q.maybeSingle = async () => { const r = result(); return { data: r.data?.[0] ?? null, error: r.error } }
      q.then = (ok: any, bad: any) => Promise.resolve(result()).then(ok, bad)
      return q
    },
  }
}

const arch = (over: any) => ({
  id: 'a', company_id: 'co', direction: 'purchase', sef_invoice_id: 1, document_number: null, partner_vat_number: 'RS100000004',
  issue_date: '2026-03-10', turnover_date: '2026-03-10', amount: 1000, currency: 'RSD', sef_status: 'Approved', pdf_path: null, ...over,
})

describe('the card’s SEF invoices from before books start', () => {
  const partners = [{ id: 'p1', tax_id: '100000004' }, { id: 'p2', tax_id: ' 100-000-004 ' }, { id: 'p3', tax_id: '100000005' }, { id: 'p4', tax_id: null }]
  const archive = [
    arch({ id: 'a2', document_number: 'IF-2/26', issue_date: '2026-05-02', amount: 2500.5, currency: 'EUR', sef_status: 'New', direction: 'purchase' }),
    arch({ id: 'a1', document_number: 'F-1/26', issue_date: '2026-02-01', sef_status: 'Storno', pdf_path: 'co/1.pdf' }),
    arch({ id: 'a3', document_number: '17/2026', direction: 'sales', partner_vat_number: '100000004', issue_date: null, turnover_date: '2026-04-04', sef_status: 'Sent' }),
    // Another partner's, a longer PIB that only contains this one, another company's.
    arch({ id: 'x1', partner_vat_number: 'RS100000005' }),
    arch({ id: 'x2', partner_vat_number: '1100000004' }),
    arch({ id: 'x3', company_id: 'other' }),
  ]

  it('reads the partner’s PIB in any spelling, in date order, kept apart from the balance', async () => {
    const d = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive }), 'p1', 'co')
    expect(d.booksStart).toBe('2026-11-01')
    expect(d.archiveError).toBeNull()
    expect(d.archive).toEqual([
      { id: 'a1', source: 'archive', direction: 'purchase', date: '2026-02-01', number: 'F-1/26', amount: 1000, currency: 'RSD', status: 'Storno', hasPdf: true, pdfPath: 'co/1.pdf', pdfKind: null, isNew: false },
      { id: 'a3', source: 'archive', direction: 'sales', date: '2026-04-04', number: '17/2026', amount: 1000, currency: 'RSD', status: 'Sent', hasPdf: false, pdfPath: null, pdfKind: null, isNew: false },
      { id: 'a2', source: 'archive', direction: 'purchase', date: '2026-05-02', number: 'IF-2/26', amount: 2500.5, currency: 'EUR', status: 'New', hasPdf: false, pdfPath: null, pdfKind: null, isNew: true },
    ])
    // Nothing of the archive is a document, a payment or a direct payment.
    expect(d.documents).toEqual([])
    expect(d.payments).toEqual([])
    expect(d.direct).toEqual([])
  })

  it('gives the same invoices to two partners with the same PIB (duplicate partners)', async () => {
    const one = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive }), 'p1', 'co')
    const two = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive }), 'p2', 'co')
    expect(two.archive.map(a => a.id)).toEqual(one.archive.map(a => a.id))
    expect(two.archive).toHaveLength(3)
    const other = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive }), 'p3', 'co')
    expect(other.archive.map(a => a.id)).toEqual(['x1'])
  })

  it('is the same in euros: amounts stay in the invoice’s currency', async () => {
    const d = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive }), 'p1', 'co', 'EUR')
    expect(d.archive.map(a => [a.amount, a.currency])).toEqual([[1000, 'RSD'], [1000, 'RSD'], [2500.5, 'EUR']])
  })

  it('reads nothing without books start, and nothing for a partner without a PIB', async () => {
    const seen: any[] = []
    const none = await loadPartnerCard(archiveClient({ booksStart: null, partners, archive }, seen), 'p1', 'co')
    expect(none.booksStart).toBeNull()
    expect(none.archive).toEqual([])
    expect(seen.some(s => s.table === 'sef_archive')).toBe(false)
    const seen2: any[] = []
    const noPib = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive }, seen2), 'p4', 'co')
    expect(noPib.booksStart).toBe('2026-11-01')
    expect(noPib.archive).toEqual([])
    expect(seen2.some(s => s.table === 'sef_archive')).toBe(false)
  })

  it('marks as New only a received invoice: an issued one is read from SEF without marking it', async () => {
    const d = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive: [
      arch({ id: 'n1', direction: 'purchase', sef_status: ' new ' }),
      arch({ id: 'n2', direction: 'sales', sef_status: 'New' }),
    ] }), 'p1', 'co')
    expect(d.archive.map(a => [a.id, a.isNew])).toEqual([['n1', true], ['n2', false]])
  })

  it('lists only what is before books start (R14): a turnover on books start belongs to the books', async () => {
    const seen: { table: string; filters: [string, string, any][] }[] = []
    const d = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive: [
      arch({ id: 'b1', turnover_date: '2026-10-31' }),
      arch({ id: 'b2', issue_date: '2026-10-31', turnover_date: '2026-11-01' }),
      arch({ id: 'b3', turnover_date: '2026-11-15' }),
      arch({ id: 'b4', turnover_date: null }),
    ] }, seen), 'p1', 'co')
    expect(d.archive.map(a => a.id)).toEqual(['b1'])
    expect(seen.find(s => s.table === 'sef_archive')!.filters).toContainEqual(['lt', 'turnover_date', '2026-11-01'])
  })

  it('a failed archive read leaves the card standing and says why', async () => {
    const d = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive, failArchive: 'permission denied' }), 'p1', 'co')
    expect(d.archive).toEqual([])
    expect(d.archiveError).toBe('Fakture sa SEF-a pre početka knjiga nisu mogle da se učitaju: permission denied')
  })
})

// ── The inbox's invoices from before books start that nobody booked (R13) ──

const inb = (over: any) => ({
  id: 'q', company_id: 'co', direction: 'purchase', document_number: null, supplier_vat_number: 'RS100000004', customer_vat_number: null,
  issue_date: '2026-10-05', turnover_date: '2026-10-05', amount: 450, currency: 'RSD', sef_status: 'Seen',
  pdf_path: null, pdf_kind: null, state: 'pending', imported_invoice_id: null, ...over,
})

describe('the card’s SEF invoices from before books start still in the inbox (R13)', () => {
  const partners = [{ id: 'p1', tax_id: '100000004' }, { id: 'p4', tax_id: null }]
  const archive = [arch({ id: 'a1', document_number: 'F-1/26', issue_date: '2026-02-01' })]
  const inbox = [
    inb({ id: 'q1', document_number: 'UF-11', state: 'pending', pdf_path: 'co/q1.pdf', pdf_kind: 'sef_rendering' }),
    inb({ id: 'q2', document_number: 'UF-12', state: 'ignored', issue_date: '2026-09-01', turnover_date: '2026-09-01' }),
    inb({ id: 'q3', document_number: 'UF-13', state: 'dismissed', issue_date: null, turnover_date: '2026-08-01', pdf_path: 'co/q3.pdf', pdf_kind: 'supplier_attachment' }),
    inb({ id: 'q4', document_number: 'IF-14', direction: 'sales', supplier_vat_number: null, customer_vat_number: '100000004', sef_status: 'Sent' }),
    // Not listed: booked or linked, on/after books start, another PIB (or the
    // partner's PIB on the wrong side), another company, linked to an invoice.
    inb({ id: 'x1', state: 'imported', imported_invoice_id: 'i1' }),
    inb({ id: 'x2', state: 'linked' }),
    inb({ id: 'x3', turnover_date: '2026-11-01' }),
    inb({ id: 'x4', supplier_vat_number: '100000005' }),
    inb({ id: 'x5', direction: 'sales', supplier_vat_number: '100000004', customer_vat_number: '100000009' }),
    inb({ id: 'x6', company_id: 'other' }),
    inb({ id: 'x7', state: 'pending', imported_invoice_id: 'i2' }),
    inb({ id: 'x8', supplier_vat_number: '1100000004' }),
  ]

  it('lists them beside the archive rows, in date order, each marked as from the inbox', async () => {
    const d = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive, inbox }), 'p1', 'co')
    expect(d.archive.map(a => [a.id, a.source, a.date])).toEqual([
      ['a1', 'archive', '2026-02-01'],
      ['q3', 'inbox', '2026-08-01'],
      ['q2', 'inbox', '2026-09-01'],
      // The same day: by number.
      ['q4', 'inbox', '2026-10-05'],
      ['q1', 'inbox', '2026-10-05'],
    ])
    expect(d.archive.find(a => a.id === 'q1')).toEqual({
      id: 'q1', source: 'inbox', direction: 'purchase', date: '2026-10-05', number: 'UF-11', amount: 450, currency: 'RSD',
      status: 'Seen', hasPdf: true, pdfPath: 'co/q1.pdf', pdfKind: 'sef_rendering', isNew: false,
    })
    expect(d.archive.find(a => a.id === 'q3')!.pdfKind).toBe('supplier_attachment')
    expect(d.archive.find(a => a.id === 'q4')!.direction).toBe('sales')
    // An inbox row is never "New" to the card: the card fetches nothing from SEF for it.
    expect(d.archive.filter(a => a.source === 'inbox').every(a => !a.isNew)).toBe(true)
    // Not in the balance.
    expect(d.documents).toEqual([])
    expect(d.payments).toEqual([])
    expect(d.direct).toEqual([])
  })

  it('asks the database for exactly that: per direction, the PIB on its side, unbooked states, before books start, the company', async () => {
    const seen: { table: string; filters: [string, string, any][] }[] = []
    await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive, inbox }, seen), 'p1', 'co')
    const reads = seen.filter(s => s.table === 'sef_inbox' && s.filters.some(([op, c]) => op === 'in' && c === 'state'))
    expect(reads.map(r => r.filters)).toEqual([
      [['eq', 'direction', 'purchase'], ['ilike', 'supplier_vat_number', '%100000004%'], ['in', 'state', ['pending', 'ignored', 'dismissed']],
        ['is', 'imported_invoice_id', null], ['lt', 'turnover_date', '2026-11-01'], ['eq', 'company_id', 'co']],
      [['eq', 'direction', 'sales'], ['ilike', 'customer_vat_number', '%100000004%'], ['in', 'state', ['pending', 'ignored', 'dismissed']],
        ['is', 'imported_invoice_id', null], ['lt', 'turnover_date', '2026-11-01'], ['eq', 'company_id', 'co']],
    ])
  })

  it('reads no inbox without books start or without a PIB', async () => {
    const seen: { table: string; filters: [string, string, any][] }[] = []
    await loadPartnerCard(archiveClient({ booksStart: null, partners, archive, inbox }, seen), 'p1', 'co')
    await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive, inbox }, seen), 'p4', 'co')
    expect(seen.some(s => s.table === 'sef_inbox' && s.filters.some(([op, c]) => op === 'in' && c === 'state'))).toBe(false)
  })

  it('a failed inbox read leaves the card standing and says why', async () => {
    const d = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive, inbox, failInbox: 'permission denied' }), 'p1', 'co')
    expect(d.archive).toEqual([])
    expect(d.archiveError).toBe('Fakture sa SEF-a pre početka knjiga nisu mogle da se učitaju: permission denied')
  })
})

/** The "part paid" plan of 120.000,00 RSD in 12 instalments of 10.000,00 (v_invoice_status, 20261212110000): #1 paid, #2 half paid. */
const partPaidPlan = () => Array.from({ length: 12 }, (_, i) => {
  const seq = i + 1
  const open = seq === 1 ? 0 : seq === 2 ? 5000 : 10000
  return {
    seq, due_date: `2027-${String(seq).padStart(2, '0')}-15`, amount: 10000, amount_rsd: 10000, amount_eur: 85.47,
    owed: 10000, covered: 10000 - open, open, open_rsd: open, open_eur: round2(open / 117), status: seq === 1 ? 'paid' : 'upcoming',
  }
})
function round2(n: number) { return Math.round(n * 100) / 100 }
const planned = (over: any) => ({ ...docs(1)[0], id: 'i9', invoice_number: 'F-77', has_plan: true, plan_count: 12, plan_paid_count: 1, ...over })

describe('the instalment plans on a partner card', () => {
  it('reads each plan\'s next instalment and what remains, in dinars', async () => {
    const selects: Record<string, string> = {}
    const base = fakeClient({ v_invoice_status: [...docs(1), planned({ plan_instalments: partPaidPlan() })] }, [])
    const client = {
      ...base,
      from: (t: string) => {
        const q = base.from(t)
        const select = q.select
        q.select = (cols: string) => { selects[t] = cols; return select(cols) }
        return q
      },
    }
    const d = await loadPartnerCard(client, 'p1', 'co')
    expect(selects.v_invoice_status).toContain('plan_instalments')
    expect(d.plans).toEqual([{
      invoice_id: 'i9', invoice_number: 'F-77', count: 12, paid_count: 1, next_due_date: '2027-02-15', next_amount: 5000, remaining: 105000,
    }])
  })

  it('reads them from the euro book in a euro card', async () => {
    const d = await loadPartnerCard(fakeClient({ v_invoice_status: [planned({ plan_instalments: partPaidPlan() })] }, []), 'p1', 'co', 'EUR')
    expect(d.plans[0]).toMatchObject({ count: 12, paid_count: 1, next_due_date: '2027-02-15', next_amount: 42.74, remaining: 897.44 })
  })

  it('has no next instalment for a plan with nothing open', async () => {
    const paid = partPaidPlan().map(r => ({ ...r, open: 0, open_rsd: 0, open_eur: 0 }))
    const d = await loadPartnerCard(fakeClient({ v_invoice_status: [planned({ plan_instalments: paid, plan_paid_count: 12 })] }, []), 'p1', 'co')
    expect(d.plans[0]).toMatchObject({ next_due_date: null, next_amount: 0, remaining: 0 })
  })

  it('lists no plan for a bill without one', async () => {
    const d = await loadPartnerCard(fakeClient({ v_invoice_status: docs(2) }, []), 'p1', 'co')
    expect(d.plans).toEqual([])
  })
})
