// ─── An in-memory Supabase, for service tests ───────────────────────────────
//
// NOT A TEST FILE AND NEVER IMPORTED BY APP CODE. It is a stand-in for the
// PostgREST client that the services under `src/services` are handed, so a
// service that writes several tables in order can be tested on what it leaves
// behind and on the order it wrote in, without a component around it.
//
// What it does, and no more:
//   - from(table): select / insert / update / delete, narrowed by eq, neq, in
//     and is. `.select()` after a write answers the rows it touched (after an
//     update, as they now are); without it a write answers `data: null`.
//   - single() is an error unless exactly one row answers; maybeSingle() is an
//     error only when more than one does. Both, and the builder itself, are
//     awaitable.
//   - insert ids are `${table}-${n}`, n counted per table from 1. An id in the
//     payload wins, as a client-chosen id would.
//   - rpc('soft_delete_row', { p_table, p_id }) sets `deleted_at` and answers
//     `{ data: true }`, or `{ data: false }` when the row is gone or already
//     deleted. Any other rpc is refused by name, so a test cannot pass on a
//     call this fake does not understand.
//   - fail(table, op, message, when?) makes that op refuse from now on, for
//     every row or only for the rows `when` picks: the row being inserted, the
//     row an update or delete matched, `{ name, ...args }` for an rpc. A
//     refused op writes nothing and is not in `writes`.
//
// Order and range are not filters here; nothing that uses this needs them yet.

export interface FakeWrite {
  table: string
  op: 'insert' | 'update' | 'delete' | 'rpc'
  rows?: any[]
  payload?: any
  filters: [string, string, unknown][]
}

type Op = FakeWrite['op']

interface Failure { table: string; op: Op; message: string; when?: (row: any) => boolean }

export function fakeDb(seed: Record<string, any[]>) {
  const rows: Record<string, any[]> = {}
  for (const [table, list] of Object.entries(seed)) rows[table] = list.map(r => ({ ...r }))
  const writes: FakeWrite[] = []
  const failures: Failure[] = []
  const counters: Record<string, number> = {}

  const refusal = (table: string, op: Op, affected: any[]) => {
    const f = failures.find(x => x.table === table && x.op === op
      && (!x.when || affected.some(r => x.when!(r))))
    return f ? { message: f.message } : null
  }

  const test = (r: any, [col, op, value]: [string, string, unknown]) => {
    const v = r[col]
    if (op === 'eq') return v === value
    if (op === 'neq') return v !== value
    if (op === 'in') return (value as unknown[]).includes(v)
    if (op === 'is') return value === null ? v === null || v === undefined : v === value
    throw new Error(`fakeDb: no filter ${op}`)
  }

  const from = (table: string) => {
    const st = {
      op: 'select' as 'select' | Op,
      payload: undefined as any,
      filters: [] as [string, string, unknown][],
      returning: false,
      one: null as null | 'single' | 'maybe',
    }
    const matches = (r: any) => st.filters.every(f => test(r, f))
    const table$ = () => (rows[table] = rows[table] || [])

    const settle = (): { data: any; error: any } => {
      let data: any[] | null = null

      if (st.op === 'insert') {
        const list = (Array.isArray(st.payload) ? st.payload : [st.payload]) as any[]
        const made = list.map(p => {
          counters[table] = (counters[table] || 0) + 1
          return { id: `${table}-${counters[table]}`, ...p }
        })
        const no = refusal(table, 'insert', made)
        if (no) {
          counters[table] -= made.length
          return { data: null, error: no }
        }
        rows[table] = [...table$(), ...made]
        writes.push({ table, op: 'insert', rows: made, filters: [] })
        data = st.returning ? made.map(r => ({ ...r })) : null
      } else if (st.op === 'update') {
        const hit = table$().filter(matches)
        const no = refusal(table, 'update', hit)
        if (no) return { data: null, error: no }
        rows[table] = table$().map(r => (matches(r) ? { ...r, ...st.payload } : r))
        writes.push({ table, op: 'update', payload: st.payload, filters: st.filters })
        data = st.returning ? rows[table].filter(matches).map(r => ({ ...r })) : null
      } else if (st.op === 'delete') {
        const hit = table$().filter(matches)
        const no = refusal(table, 'delete', hit)
        if (no) return { data: null, error: no }
        rows[table] = table$().filter(r => !matches(r))
        writes.push({ table, op: 'delete', rows: hit, filters: st.filters })
        data = st.returning ? hit.map(r => ({ ...r })) : null
      } else {
        data = table$().filter(matches).map(r => ({ ...r }))
      }

      if (st.one && data) {
        if (data.length > 1 || (st.one === 'single' && data.length === 0)) {
          return {
            data: null,
            error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' },
          }
        }
        return { data: data[0] ?? null, error: null }
      }
      return { data, error: null }
    }

    const b: any = {}
    b.select = () => { if (st.op !== 'select') st.returning = true; return b }
    b.insert = (payload: any) => { st.op = 'insert'; st.payload = payload; return b }
    b.update = (payload: any) => { st.op = 'update'; st.payload = payload; return b }
    b.delete = () => { st.op = 'delete'; return b }
    b.eq = (col: string, v: unknown) => { st.filters.push([col, 'eq', v]); return b }
    b.neq = (col: string, v: unknown) => { st.filters.push([col, 'neq', v]); return b }
    b.in = (col: string, v: unknown[]) => { st.filters.push([col, 'in', v]); return b }
    b.is = (col: string, v: unknown) => { st.filters.push([col, 'is', v]); return b }
    b.single = () => { st.one = 'single'; return b }
    b.maybeSingle = () => { st.one = 'maybe'; return b }
    b.then = (ok: any, err: any) => {
      let out
      try { out = settle() } catch (e) { return Promise.reject(e).then(ok, err) }
      return Promise.resolve(out).then(ok, err)
    }
    return b
  }

  const rpc = (name: string, args: Record<string, any> = {}) => {
    const no = refusal('rpc', 'rpc', [{ name, ...args }])
    if (no) return Promise.resolve({ data: null, error: no })
    if (name !== 'soft_delete_row') {
      return Promise.resolve({ data: null, error: { message: `fakeDb: no rpc ${name}` } })
    }
    writes.push({ table: 'rpc', op: 'rpc', payload: { name, ...args }, filters: [] })
    const list = rows[args.p_table] || []
    const row = list.find(r => r.id === args.p_id)
    if (!row || row.deleted_at) return Promise.resolve({ data: false, error: null })
    rows[args.p_table] = list.map(r => (r.id === args.p_id
      ? { ...r, deleted_at: new Date().toISOString() }
      : r))
    return Promise.resolve({ data: true, error: null })
  }

  return {
    client: { from, rpc } as any,
    rows,
    writes,
    fail(table: string, op: Op, message: string, when?: (row: any) => boolean) {
      failures.push({ table, op, message, when })
    },
  }
}
