import fs from 'fs'
import path from 'path'

/**
 * Instalment invoices and a spread cost, held by the text of the three
 * migrations that build them (FlowBase's port of Mintflow's
 * instalmentInvoices.migration.test.ts, plan 2026-12-12).
 *
 * Each file is RUN on a throwaway PostgreSQL 18.6 with the whole chain, and
 * its `supabase/tests/fakture_na_rate_*` script ends with ALL TESTS PASSED.
 * Nothing here can run SQL; this pins that the text keeps saying what was
 * run, and that no later file has quietly re-created a function or the view
 * without the spread rules.
 *
 * FlowBase keeps two books (`amount_rsd`, `amount_eur`) where Mintflow keeps
 * `amount_usd`, so every cut and every check is pinned in both.
 */
const DIR = path.join(__dirname, '../../supabase/migrations')

const A_FILE = '20261212090000_trosak_se_rasporedjuje_a_racun_placa_na_rate.sql'
const B_FILE = '20261212100000_raspored_i_plan_se_pisu_na_jednom_mestu.sql'
const C_FILE = '20261212110000_sta_je_dospelo_sada.sql'
/** The last to re-create v_invoice_status: invoices indexed to a currency. */
const INDEXED_FILE = '20261212120000_faktura_vezana_za_valutu.sql'

const read = (file: string): string => fs.readFileSync(path.join(DIR, file), 'utf8')

/** Whole-line comments dropped. */
const code = (raw: string) => raw.split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n')

const count = (text: string, needle: string) => text.split(needle).length - 1

/** The body of `create [or replace] function public.<name>(` up to its closing `$$;`. */
const definition = (sql: string, name: string): string => {
  const start = Math.max(
    sql.indexOf(`create or replace function public.${name}(`),
    sql.indexOf(`create function public.${name}(`),
  )
  if (start < 0) return ''
  const open = sql.indexOf('$$', start)
  const close = sql.indexOf('$$;', open + 2)
  return sql.slice(start, close < 0 ? undefined : close)
}

const chain = () => fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()

/** The last definition of `public.<name>(` in the whole chain, and its file. */
const lastDefinition = (name: string): { file: string; text: string } => {
  let found = { file: '', text: '' }
  for (const f of chain()) {
    const sql = code(read(f))
    const start = Math.max(
      sql.lastIndexOf(`create or replace function public.${name}(`),
      sql.lastIndexOf(`create function public.${name}(`),
    )
    if (start < 0) continue
    const open = sql.indexOf('$$', start)
    const close = sql.indexOf('$$;', open + 2)
    found = { file: f, text: sql.slice(start, close < 0 ? undefined : close) }
  }
  return found
}

/** The last `create [or replace] view public.<name>` in the chain, its file, and its text to the next `;`. */
const lastView = (name: string): { file: string; text: string } => {
  let found = { file: '', text: '' }
  for (const f of chain()) {
    const sql = code(read(f))
    const start = Math.max(
      sql.lastIndexOf(`create or replace view public.${name} `),
      sql.lastIndexOf(`create view public.${name} `),
    )
    if (start < 0) continue
    const end = sql.indexOf(';', start)
    found = { file: f, text: sql.slice(start, end < 0 ? undefined : end) }
  }
  return found
}

describe('the three files', () => {
  for (const file of [A_FILE, B_FILE, C_FILE]) {
    it(`${file} is there, and is LF only`, () => {
      expect(fs.existsSync(path.join(DIR, file))).toBe(true)
      expect(read(file).includes('\r')).toBe(false)
    })
  }
})

describe('migration A: the columns, the plan table and its sum, children exempt', () => {
  const sql = code(read(A_FILE))

  it('creates the plan table', () => {
    expect(sql).toContain('create table public.invoice_instalments')
  })

  it('checks the sum in two deferred constraint triggers', () => {
    expect(count(sql, 'deferrable initially deferred')).toBe(2)
  })

  it('lets a child row through the supplier-number rule', () => {
    const body = definition(sql, 'invoices_one_per_supplier_number')
    expect(body).not.toBe('')
    expect(body).toContain('parent_invoice_id is not null')
  })

  it('indexes the first list of muted payments', () => {
    expect(sql).toMatch(/create index invoices_spread_muted_tx_idx on public\.invoices\s+using gin \(spread_muted_tx_ids\) where spread_muted_tx_ids is not null;/)
  })
})

describe('migration B: the spread and the plan are written in one place', () => {
  const sql = code(read(B_FILE))

  for (const name of ['set_invoice_spread', 'set_invoice_plan']) {
    it(`${name} is definer, with pg_temp last, and asks the role and the company itself`, () => {
      const body = definition(sql, name)
      expect(body).not.toBe('')
      expect(body).toMatch(/security definer\s+set search_path = public, pg_temp/)
      expect(body).toContain('get_my_role()')
      expect(body).toContain('has_company_access(')
      expect(body).toContain("set_config('flowbase.spread_writer', 'on', true)")
    })
  }

  it('lets only the two calls write the settings', () => {
    const guard = definition(sql, 'invoices_spread_writer_only')
    expect(guard).toContain("current_setting('flowbase.spread_writer', true)")
    expect(guard).toContain('SPREAD_WRITER:')
    for (const col of ['spread_months', 'spread_start', 'spread_muted_tx_ids', 'spread_lifted_bills',
      'spread_prior_pl', 'spread_later_muted_tx_ids', 'plan_count', 'plan_first_due', 'plan_day']) {
      expect(guard).toContain(`new.${col}`)
    }
    expect(sql).toMatch(/create trigger invoices_spread_writer_only\s+before insert or update on public\.invoices/)
  })

  it('locks the type and the document type of a spread or planned bill, ahead of the writer flag', () => {
    const guard = definition(sql, 'invoices_spread_writer_only')
    expect(guard).toContain('old.spread_months is not null or old.plan_count is not null')
    expect(guard).toContain('(new.type, new.document_type) is distinct from (old.type, old.document_type)')
    expect(guard).toContain('SPREAD_TYPE_LOCKED: Faktura %s ima raspoređen trošak ili plaćanje na rate')
    expect(guard.indexOf('SPREAD_TYPE_LOCKED')).toBeLessThan(guard.indexOf("current_setting('flowbase.spread_writer'"))
  })

  it('records the bills a spread switches on, and gives them back only with the payment', () => {
    expect(sql).toContain('alter table public.invoices add column spread_lifted_bills uuid[];')
    expect(definition(sql, 'spread_restore_direct')).toContain('o.id = any (v_lifted)')
    expect(sql).toMatch(/create trigger invoice_links_lift_for_spread\s+after insert on public\.invoice_transaction_links/)
  })

  it('mutes a Direct payment linked later to a spread bill, in the link itself', () => {
    expect(definition(sql, 'invoice_links_lift_for_spread')).toContain('perform public.spread_mute_direct(new.invoice_id, true);')
  })

  it('keeps the later list of muted payments, indexed as the first one is', () => {
    expect(sql).toContain('alter table public.invoices add column spread_later_muted_tx_ids uuid[];')
    expect(sql).toMatch(/create index invoices_spread_later_muted_tx_idx on public\.invoices\s+using gin \(spread_later_muted_tx_ids\) where spread_later_muted_tx_ids is not null;/)
  })

  it('cuts no last share that turns the cost round, in the invoice currency and in both books', () => {
    const spread = definition(sql, 'spread_regenerate')
    const plan = definition(sql, 'plan_regenerate')
    for (const col of ['amount_rsd', 'amount_eur']) {
      expect(spread).toContain(`(public.spread_split(p.${col}, p.spread_months))[p.spread_months] * p.${col} < 0`)
      expect(plan).toContain(`(public.spread_split(p.${col}, p.plan_count))[p.plan_count] * p.${col} < 0`)
    }
    expect(spread).toContain('(public.spread_split(p.amount, p.spread_months))[p.spread_months] * p.amount < 0')
  })

  it('says a count without a word that would have to agree with it', () => {
    expect(sql).not.toMatch(/na %s mesečnih delova|na %s rata|u %s rata/)
    expect(sql).toContain('ne može da se podeli na mesečne delove (broj delova: %s)')
    expect(sql).toContain('ne može da se podeli na rate (broj rata: %s)')
  })

  it('leaves soft_delete_row defined last by this file, definer, with the spread rules', () => {
    const { file, text } = lastDefinition('soft_delete_row')
    expect(file).toBe(B_FILE)
    expect(text).toMatch(/\nsecurity definer\n/)
    expect(text).toContain('set search_path = public, pg_temp')
    expect(text).toContain('SPREAD_CHILD:')
    expect(text).toContain('perform public.spread_restore_direct(p_id, true);')
  })

  it('leaves delete_invoice_cascade defined last by this file, with the spread rules and its count of months', () => {
    const { file, text } = lastDefinition('delete_invoice_cascade')
    expect(file).toBe(B_FILE)
    expect(text).toMatch(/\nsecurity definer\n/)
    expect(text).toContain('set search_path = public, pg_temp')
    expect(text).toContain('SPREAD_CHILD:')
    expect(text).toContain('perform public.spread_restore_direct(p_invoice, true);')
    expect(text).toContain("'spread_months_deleted', v_months")
  })
})

describe('migration C: what is due now, and a parent never carries P&L beside its rows', () => {
  const sql = code(read(C_FILE))

  it('leaves v_invoice_status defined last by this file or by the indexed-invoice file after it, security invoker, with the new columns in order', () => {
    const { file, text } = lastView('v_invoice_status')
    // 20261212120000 (invoices indexed to a currency) re-creates the view
    // once more and only appends three columns after plan_instalments, so
    // what is pinned here holds of it too.
    expect(file).toBe(INDEXED_FILE)
    expect(text).toMatch(/^create or replace view public\.v_invoice_status with \(security_invoker = 'on'\) as/)
    expect(sql).toContain('alter view public.v_invoice_status set (security_invoker = on);')
    // `create or replace view` refuses to move or drop a column: the new ones
    // follow the last old one, in this order.
    const at = ['    direct.used_directly,\n', ' as due_now,\n', ' as due_now_rsd,\n', ' as due_now_eur,\n',
      ' as next_due_date,\n', '    plan.has_plan,\n', '    i.spread_months,\n', '    i.plan_count,\n',
      ' as plan_paid_count,\n', '    plan.plan_instalments,\n'].map(t => text.indexOf(t))
    expect(at.every(i => i > 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('cuts credits from the last instalment and settles cash in order', () => {
    expect(sql).toContain('sum(ii.amount) over (order by ii.seq desc)')
    expect(sql).toContain('sum(o.owed) over (order by o.seq)')
  })

  it('counts as due only instalments due by the end of the month with more than a cent open, in all three figures', () => {
    expect(count(sql, 'filter (where k.due_date <= dn.eom and k.open > 0.01)')).toBeGreaterThanOrEqual(3)
    for (const col of ['due_now', 'due_now_rsd', 'due_now_eur']) expect(sql).toContain(` as ${col},`)
  })

  it('refuses P&L on a parent with live children, as definer', () => {
    const body = definition(sql, 'invoices_parent_pl_stays_off')
    expect(body).toMatch(/security definer\s+set search_path = public, pg_temp/)
    expect(body).toContain('PARENT_PL: Faktura %s ima redove koji nose njen trošak u P&L-u (broj redova: %s)')
    expect(sql).toMatch(/create trigger invoices_parent_pl_stays_off\s+before insert or update of pl_impact on public\.invoices/)
  })
})
