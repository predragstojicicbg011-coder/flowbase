import fs from 'fs'
import path from 'path'

/**
 * Invoices indexed to a foreign currency, held by the text of the migration
 * that stores them (FlowBase's port of Mintflow's
 * indexedInvoices.migration.test.ts, plan 2026-12-12).
 *
 * The file is RUN on a throwaway PostgreSQL 18.6 with the whole chain, and
 * `supabase/tests/faktura_vezana_za_valutu_test.sql` ends with ALL TESTS
 * PASSED. Nothing here can run SQL; this pins that the text keeps saying what
 * was run, and that it is the last word on `v_invoice_status`.
 */
const DIR = path.join(__dirname, '../../supabase/migrations')
const FILES = fs.readdirSync(DIR).filter(f => f.endsWith('.sql')).sort()
const THE_FILE = '20261212120000_faktura_vezana_za_valutu.sql'
/** The view this file re-creates. */
const DUE_NOW_FILE = '20261212110000_sta_je_dospelo_sada.sql'

const raw = fs.readFileSync(path.join(DIR, THE_FILE), 'utf8')

/** Whole-line comments dropped. */
const code = (text: string) => text.split('\n').filter(l => !l.trimStart().startsWith('--')).join('\n')

/** The text of the last `create or replace view public.v_invoice_status` in one file, up to its `;`. */
const viewIn = (file: string): string => {
  const sql = code(fs.readFileSync(path.join(DIR, file), 'utf8'))
  const start = sql.lastIndexOf('create or replace view public.v_invoice_status ')
  return start < 0 ? '' : sql.slice(start, sql.indexOf(';', start))
}

describe('the migration', () => {
  it('comes right after 20261212110000, is LF only, waits at most 3 s for a lock, in one transaction', () => {
    expect(FILES.indexOf(THE_FILE)).toBe(FILES.indexOf(DUE_NOW_FILE) + 1)
    expect(raw.includes('\r')).toBe(false)
    const sql = code(raw)
    expect(sql).toContain("set local lock_timeout = '3s';")
    expect(sql.trimStart().startsWith('begin;')).toBe(true)
    expect(sql.trimEnd().endsWith('commit;')).toBe(true)
  })

  it('adds the two columns and the rule', () => {
    const sql = code(raw)
    expect(sql).toMatch(/add column index_currency text,\s+add column index_amount numeric\(14,2\);/)
    expect(sql).toContain('add constraint invoices_index_check check (')
    expect(sql).toContain('(index_currency is null and index_amount is null)')
    for (const rule of ["index_currency ~ '^[A-Z]{3}$'", 'index_currency <> currency', 'index_amount <> 0',
      'sign(index_amount) = sign(amount)', 'is_indexed is true']) {
      expect(sql).toContain(rule)
    }
  })

  it('proves in section 0 that the view it replaces is the one 20261212110000 wrote', () => {
    const sql = code(raw)
    const zero = sql.slice(0, sql.indexOf('alter table public.invoices'))
    expect(zero).toContain("'plan_count', 'plan_paid_count', 'plan_instalments'];")
    expect(zero).toContain('if v_cols is distinct from v_c then')
    expect(zero).toContain("not like '%sum(ii.amount) over (order by ii.seq desc)%'")
    expect(zero).toContain('create temporary table indexed_status_before on commit drop as')
  })

  it('ties a difference entry to its pair, and releases it with the link, the payment and its type', () => {
    const sql = code(raw)
    expect(sql).toMatch(/add column index_difference_of_tx uuid,\s+add column index_difference_of_invoice uuid;/)
    expect(sql).toContain('(index_difference_of_tx is null) = (index_difference_of_invoice is null)')
    expect(sql).toMatch(/create trigger index_difference_follows_its_link\s+after delete on public\.invoice_transaction_links/)
    expect(sql).toMatch(/create trigger index_differences_go_with_their_payment\s+after update of deleted_at on public\.transactions/)
    expect(sql).toMatch(/create trigger index_differences_go_when_not_a_payment\s+after update of type on public\.transactions/)
    expect(sql).toContain("when (old.type = 'invoice_payment' and new.type is distinct from 'invoice_payment'")
    for (const fn of ['index_differences_release(uuid, uuid, uuid)', 'index_difference_follows_its_link()',
      'index_differences_follow_their_payment()']) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon, authenticated, service_role;`)
    }
  })
})

describe('v_invoice_status', () => {
  const view = viewIn(THE_FILE)

  it('is defined last by this file, security invoker, and anon may not read it', () => {
    let last = ''
    for (const f of FILES) if (viewIn(f) !== '') last = f
    expect(last).toBe(THE_FILE)
    expect(view.startsWith("create or replace view public.v_invoice_status with (security_invoker = 'on') as")).toBe(true)
    expect(code(raw)).toContain('alter view public.v_invoice_status set (security_invoker = on);')
    expect(code(raw)).toContain('revoke all on public.v_invoice_status from anon;')
  })

  it("is 20261212110000's view word for word, with three columns after plan_instalments", () => {
    const before = viewIn(DUE_NOW_FILE)
    const tail = '    plan.plan_instalments\n   from public.invoices i'
    expect(before).toContain(tail)
    const added = '    plan.plan_instalments,\n'
      + '    i.index_currency,\n'
      + '    i.index_amount,\n'
      + '    case\n'
      + '      when i.index_amount is null then null::numeric\n'
      + '      when linked.not_owed then 0::numeric\n'
      + '      when s.closed then 0::numeric\n'
      + '      else round(i.index_amount * greatest(0::numeric, coalesce(i.amount, 0) + adj.total - i.advance_deducted - pay.paid - used.used)\n'
      + '                 / nullif(i.amount, 0), 2)\n'
      + '    end as remaining_index\n'
      + '   from public.invoices i'
    expect(view).toBe(before.replace(tail, added))
  })

  it('reads the index remainder over the same figure as due_now without a plan', () => {
    expect(view).toContain('else greatest(0::numeric, coalesce(i.amount, 0) + adj.total - i.advance_deducted - pay.paid - used.used)\n    end as due_now,')
  })

  it('checks after the swap that every old column reads as before, and the grants', () => {
    const sql = code(raw)
    const three = sql.slice(sql.lastIndexOf('do $$'))
    expect(three).toContain("v_new     text[] := array['index_currency', 'index_amount', 'remaining_index'];")
    expect(three).toContain('(to_jsonb(a) - v_new) is distinct from b0.row')
    expect(three).toContain('if v_cols is distinct from b.cols || v_new then')
    expect(three).toContain('is distinct from b.view_acl then')
  })
})
