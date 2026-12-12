import { canDuplicate, draftFromInvoice } from './duplicateInvoice';

// A duplicate is the original as a new draft, dated today. Every firm is invented.

const original: Record<string, any> = {
  id: 'inv-1',
  company_id: 'c-1',
  partner_id: 'p-1',
  partners: { id: 'p-1', name: 'Lipa Primer d.o.o.' },
  type: 'revenue',
  pl_category: 'Prihodi',
  pl_subcategory: 'Usluge',
  department: 'Prodaja',
  revenue_stream: 'Usluge',
  project_id: 'pr-1',
  lease_id: 'l-1',
  dept_split_type: 'none',
  currency: 'EUR',
  amount: 250,
  cf_type: 'recurring',
  cf_frequency: 'monthly',
  note: 'Mesečni paket',
  tags: ['a', 'b'],
  pl_impact: true,
  account_number: '160-0000000000001-11',
  model: '97',
  reference_number: '2026-0042',
  invoice_number: '2026-0042',
  invoice_date: '2026-11-03',
  due_date: '2026-11-18',
  exchange_rate: 117.2,
  eur_rate: 117.2,
  amount_rsd: 29300,
  amount_eur: 250,
  adjusts_invoice_id: 'x1',
  parent_invoice_id: 'x2',
  advance_refs: ['r'],
  advance_used: 5,
  advance_deducted: 40,
  advance_deducted_rsd: 4688,
  advance_deducted_eur: 40,
  service_month: '2026-11-01',
  deleted_at: '2026-11-30',
  status: 'paid',
  prior_period: true,
  document_type: 'invoice',
};

describe('draftFromInvoice, an indexed invoice (plan 2026-12-12)', () => {
  it('copies the index currency and the index amount', () => {
    const d = draftFromInvoice({ ...original, currency: 'RSD', is_indexed: true, index_currency: 'EUR', index_amount: 250 }, '2026-12-11')
    expect(d.is_indexed).toBe(true)
    expect(d.index_currency).toBe('EUR')
    expect(d.index_amount).toBe(250)
  })

  it('copies a plain invoice as plain, both present and null', () => {
    const d = draftFromInvoice(original, '2026-12-11')
    expect(d.index_currency).toBeNull()
    expect(d.index_amount).toBeNull()
  })
})

describe('draftFromInvoice', () => {
  it('copies classification, money and cash-flow fields', () => {
    const d = draftFromInvoice(original, '2026-12-11');
    for (const k of [
      'company_id', 'partner_id', 'partners', 'type', 'pl_category', 'pl_subcategory', 'department',
      'revenue_stream', 'project_id', 'lease_id', 'dept_split_type', 'currency', 'amount', 'cf_type',
      'cf_frequency', 'note', 'tags', 'pl_impact', 'account_number', 'model', 'document_type',
    ]) {
      expect(d[k]).toEqual(original[k]);
    }
  });

  it('has no id and a new date', () => {
    const d = draftFromInvoice(original, '2026-12-11');
    expect(d.id).toBeUndefined();
    expect(d.invoice_date).toBe('2026-12-11');
  });

  it('moves the due date by the original gap', () => {
    expect(draftFromInvoice(original, '2026-12-11').due_date).toBe('2026-12-26');
    expect(draftFromInvoice({ ...original, due_date: null }, '2026-12-11').due_date).toBeNull();
  });

  it('clears what belongs to the original only', () => {
    const d = draftFromInvoice(original, '2026-12-11');
    expect(d.invoice_number).toBe('');
    expect(d.reference_number).toBe('');
    for (const k of [
      // The rates and the book columns are the original date's: today's are fetched.
      'exchange_rate', 'eur_rate', 'amount_rsd', 'amount_eur',
      'adjusts_invoice_id', 'parent_invoice_id', 'advance_refs', 'advance_used',
      // A project advance is deducted by one billing, against the balance of its day.
      'advance_deducted', 'advance_deducted_rsd', 'advance_deducted_eur',
      // A lease is billed once per month: the month is chosen again.
      'service_month',
      'deleted_at', 'status',
    ]) {
      expect(d[k] == null).toBe(true);
    }
    expect(d.prior_period).toBe(false);
  });

  it('keeps a payment reference of its own, and drops one that is the original number', () => {
    expect(draftFromInvoice({ ...original, reference_number: '11-22-33' }, '2026-12-11').reference_number).toBe('11-22-33');
    expect(draftFromInvoice({ ...original, reference_number: '2026-0042' }, '2026-12-11').reference_number).toBe('');
  });

  it('does not change the original', () => {
    const copy = JSON.parse(JSON.stringify(original));
    draftFromInvoice(original, '2026-12-11');
    expect(original).toEqual(copy);
  });
});

describe('draftFromInvoice, a spread and a plan', () => {
  const spread = {
    ...original,
    spread_months: 12,
    spread_start: '2026-11-01',
    spread_muted_tx_ids: ['t-1', 't-2'],
    spread_later_muted_tx_ids: ['t-3'],
    spread_lifted_bills: ['b-1'],
    spread_prior_pl: true,
  };

  it('moves the spread to the new month', () => {
    const d = draftFromInvoice(spread, '2026-12-11');
    expect(d.spread_start).toBe('2026-12-01');
    expect(d.spread_months).toBe(12);
  });

  it('keeps a spread that starts later than the invoice month the same distance later', () => {
    const d = draftFromInvoice({ ...spread, spread_start: '2027-01-01' }, '2026-12-11');
    expect(d.spread_start).toBe('2027-02-01');
  });

  it('keeps a spread that starts before the invoice month the same distance before', () => {
    const d = draftFromInvoice({ ...spread, spread_start: '2026-09-01' }, '2027-01-05');
    expect(d.spread_start).toBe('2026-11-01');
  });

  it('moves the plan', () => {
    const d = draftFromInvoice(
      { ...original, plan_first_due: '2026-12-31', plan_day: 31, plan_count: 6 },
      '2027-01-05',
    );
    expect(d.plan_first_due).toBe('2027-02-28');
    expect(d.plan_day).toBe(31);
    expect(d.plan_count).toBe(6);
  });

  it('puts the first instalment on the plan day when the month is long enough', () => {
    const d = draftFromInvoice(
      { ...original, plan_first_due: '2026-11-15', plan_day: 15, plan_count: 4 },
      '2026-12-11',
    );
    expect(d.plan_first_due).toBe('2026-12-15');
  });

  it('clears the muted and lifted lists, and the bill\'s own P&L before the spread', () => {
    const d = draftFromInvoice(spread, '2026-12-11');
    expect(d.spread_muted_tx_ids).toBeNull();
    expect(d.spread_later_muted_tx_ids).toBeNull();
    expect(d.spread_lifted_bills).toBeNull();
    expect(d.spread_prior_pl).toBeNull();
  });

  it('gives a bill with no spread and no plan none', () => {
    const d = draftFromInvoice(original, '2026-12-11');
    for (const k of [
      'spread_months', 'spread_start', 'spread_muted_tx_ids', 'spread_later_muted_tx_ids',
      'spread_lifted_bills', 'spread_prior_pl', 'plan_count', 'plan_first_due', 'plan_day',
    ]) {
      expect(d[k] == null).toBe(true);
    }
  });

  it('does not change the original', () => {
    const copy = JSON.parse(JSON.stringify(spread));
    draftFromInvoice(spread, '2026-12-11');
    expect(spread).toEqual(copy);
  });
});

describe('canDuplicate', () => {
  it('offers plain invoices only', () => {
    expect(canDuplicate({ document_type: 'invoice' })).toBe(true);
    for (const t of ['credit_note', 'debit_note', 'proforma', 'advance_invoice']) {
      expect(canDuplicate({ document_type: t })).toBe(false);
    }
  });

  it('does not offer an invoice a payroll posting wrote, in either spelling of its tag', () => {
    expect(canDuplicate({ document_type: 'invoice', note: 'Zarade 2026-11 — Neto zarada — Ana Primer [knjiženje pp1]' })).toBe(false);
    expect(canDuplicate({ document_type: 'invoice', note: 'Payroll 2026-09 — Net salary — Ana Primer [posting pp1]' })).toBe(false);
    expect(canDuplicate({ document_type: 'invoice', note: 'Knjiženje hostinga za novembar' })).toBe(true);
  });
});
