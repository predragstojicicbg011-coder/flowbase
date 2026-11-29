import fs from 'fs'
import path from 'path'
import { linkOpening } from '../../supabase/functions/sef-pull/linkOpening'

// The regular SEF pulls (purchase and issued) ask the database to link the rows
// that are an opening-balance invoice, once per company, after a successful
// upsert. The helper is run against a fake client; the order and the place of
// the call inside each index.ts are pinned on the source text.

const FN = path.join(__dirname, '../../supabase/functions')
const read = (p: string) => fs.readFileSync(path.join(FN, p), 'utf8')

type Answer = { data: unknown; error: { message: string } | null }
function fakeClient(answer: Answer | Error) {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  return {
    calls,
    client: {
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args })
        if (answer instanceof Error) throw answer
        return answer
      },
    },
  }
}

describe('linkOpening', () => {
  it('calls sef_inbox_link_opening once for the company and returns its count', async () => {
    const f = fakeClient({ data: 3, error: null })
    expect(await linkOpening(f.client, 'c-1')).toEqual({ linked_opening: 3 })
    expect(f.calls).toEqual([{ name: 'sef_inbox_link_opening', args: { p_company: 'c-1' } }])
  })

  it('reads a null answer as none linked', async () => {
    expect(await linkOpening(fakeClient({ data: null, error: null }).client, 'c-1')).toEqual({ linked_opening: 0 })
  })

  it('reports a refusal and does not throw', async () => {
    const f = fakeClient({ data: null, error: { message: 'nije dozvoljeno' } })
    expect(await linkOpening(f.client, 'c-1')).toEqual({ linked_opening_error: 'nije dozvoljeno' })
  })

  it('reports a thrown error and does not throw', async () => {
    expect(await linkOpening(fakeClient(new Error('mreža')).client, 'c-1')).toEqual({ linked_opening_error: 'mreža' })
  })
})

describe('the two copies of the helper', () => {
  it('are the same text', () => {
    expect(read('sef-pull-sales/linkOpening.ts')).toBe(read('sef-pull/linkOpening.ts'))
  })
})

describe('sef-pull (purchase)', () => {
  const src = read('sef-pull/index.ts')
  it('links after the upsert succeeded and before the run is closed', () => {
    const upsert = src.indexOf("rpc('sef_inbox_upsert'")
    const upFail = src.indexOf('The inbox refused the merge')
    const link = src.indexOf('linkOpening(supabase, extra.company_id)')
    const close = src.indexOf("status: 'complete',\n      transactions: seen")
    expect(upsert).toBeGreaterThan(0)
    expect(link).toBeGreaterThan(upFail)
    expect(link).toBeGreaterThan(upsert)
    expect(link).toBeLessThan(close)
  })
  it('is called once, never in the failure path, and its answer goes into the result', () => {
    expect(src.split('linkOpening(').length - 1).toBe(1)
    expect(src).toMatch(/seen, inserted, skipped,\n\s+\.\.\.linked,/)
  })
  it('does not fail the pass on the link answer', () => {
    expect(src).not.toMatch(/linked_opening_error/)
    expect(src).not.toMatch(/fail\([^)]*linked/)
  })
})

describe('sef-pull-sales (issued)', () => {
  const src = read('sef-pull-sales/index.ts')
  it('links only when a row was stored, after the loop, before the run is closed', () => {
    const loop = src.indexOf('for (const id of toFetch)')
    const count = src.indexOf('upserted++')
    const link = src.indexOf('upserted > 0 ? await linkOpening(supabase, companyId) : {}')
    const close = src.indexOf("status: 'complete',\n      transactions: listed.size")
    expect(count).toBeGreaterThan(src.indexOf("rpc('sef_sales_upsert'"))
    expect(count).toBeGreaterThan(src.indexOf('the inbox refused the row'))
    expect(link).toBeGreaterThan(loop)
    expect(link).toBeLessThan(close)
  })
  it('is called once and its answer goes into the result', () => {
    expect(src.split('linkOpening(').length - 1).toBe(1)
    expect(src).toMatch(/listed: listed\.size, inserted, refreshed, more,\n\s+\.\.\.linked,/)
  })
})
