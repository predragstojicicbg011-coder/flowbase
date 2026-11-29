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
  failArchive?: string
}, seen: { table: string; filters: [string, string, any][] }[] = []) {
  return {
    rpc: async (fn: string) => (fn === 'books_start' ? { data: opts.booksStart, error: null } : { data: null, error: null }),
    from: (table: string) => {
      const filters: [string, string, any][] = []
      const q: any = {}
      for (const m of ['select', 'order', 'range', 'is']) q[m] = () => q
      q.eq = (c: string, v: any) => { filters.push(['eq', c, v]); return q }
      q.in = (c: string, v: any) => { filters.push(['in', c, v]); return q }
      q.ilike = (c: string, v: any) => { filters.push(['ilike', c, v]); return q }
      const rows = () => {
        if (table === 'partners') return opts.partners
        if (table === 'sef_archive') return opts.archive
        return []
      }
      const keep = (r: any) => filters.every(([op, c, v]) =>
        op === 'eq' ? r[c] === v
          : op === 'ilike' ? new RegExp('^' + String(v).replace(/%/g, '.*') + '$', 'i').test(String(r[c] ?? ''))
            : true)
      const result = () => {
        seen.push({ table, filters })
        if (table === 'sef_archive' && opts.failArchive) return { data: null, error: { message: opts.failArchive } }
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
      { id: 'a1', direction: 'purchase', date: '2026-02-01', number: 'F-1/26', amount: 1000, currency: 'RSD', status: 'Storno', hasPdf: true, isNew: false },
      { id: 'a3', direction: 'sales', date: '2026-04-04', number: '17/2026', amount: 1000, currency: 'RSD', status: 'Sent', hasPdf: false, isNew: false },
      { id: 'a2', direction: 'purchase', date: '2026-05-02', number: 'IF-2/26', amount: 2500.5, currency: 'EUR', status: 'New', hasPdf: false, isNew: true },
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

  it('a failed archive read leaves the card standing and says why', async () => {
    const d = await loadPartnerCard(archiveClient({ booksStart: '2026-11-01', partners, archive, failArchive: 'permission denied' }), 'p1', 'co')
    expect(d.archive).toEqual([])
    expect(d.archiveError).toBe('Fakture sa SEF-a pre početka knjiga nisu mogle da se učitaju: permission denied')
  })
})
