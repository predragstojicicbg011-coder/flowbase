// ─── An in-memory Supabase, for service tests ───────────────────────────────
//
// NOT A TEST FILE AND NEVER IMPORTED BY APP CODE. It is a stand-in for the
// PostgREST client that the services under `src/services` are handed, so a
// service that writes several tables in order can be tested on what it leaves
// behind and on the order it wrote in, without a component around it.
//
// What it does, and no more:
//   - from(table): select / insert / update / delete, narrowed by eq, neq, in,
//     is and gte, and by or() in the shapes the code under test writes
//     (`col.is.null`, `col.eq.N`, `col.in.(a,b)` and `col.like."*text*"`,
//     comma-separated); any other or() throws when it is built, rather than be
//     guessed at. `.select()` after a write answers the rows it touched (after
//     an update, as they now are); without it a write answers `data: null`.
//   - order(col) sorts a read ascending on each key in turn (nulls last, as
//     PostgREST does), and range(from, to) slices it after sorting, inclusive.
//     order() given an options argument throws: it would not be honoured.
//   - single() is an error unless exactly one row answers; maybeSingle() is an
//     error only when more than one does. Both, and the builder itself, are
//     awaitable.
//   - insert ids are `${table}-${n}`, n counted per table from 1. An id in the
//     payload wins, as a client-chosen id would.
//   - rpc('soft_delete_row', { p_table, p_id }) sets `deleted_at` and answers
//     `{ data: true }`, or `{ data: false }` when the row is gone or already
//     deleted. Any other rpc is refused by name, so a test cannot pass on a
//     call this fake does not understand -- unless the test registered it:
//   - rpc(name, handler) registers a stand-in for one database function. The
//     call is recorded in `writes` as soft_delete_row's is (once fail() has
//     let it through, and before the handler runs: it is the CALL that is
//     recorded, whatever the handler answers), then the handler is given the
//     args and the live `rows` to change, and answers `{ data?, error? }`. A
//     handler that throws is a call that threw. soft_delete_row cannot be
//     registered: the fake already answers it, and a test may not change that.
//   - fail(table, op, message, when?) makes that op refuse from now on, for
//     every row or only for the rows `when` picks: the row being inserted, the
//     row an update or delete matched, `{ name, ...args }` for an rpc. A
//     refused op writes nothing and is not in `writes`.
//
// Order and range are read on selects only; a write ignores them.

export interface FakeWrite {
  table: string
  op: 'insert' | 'update' | 'delete' | 'rpc'
  rows?: any[]
  payload?: any
  filters: [string, string, unknown][]
}

type Op = FakeWrite['op']

interface Failure { table: string; op: Op; message: string; when?: (row: any) => boolean }

/** A registered rpc: given the call's args and the live tables. */
export type FakeRpc = (args: Record<string, any>, rows: Record<string, any[]>) =>
  { data?: any; error?: any } | Promise<{ data?: any; error?: any }>

type OrClause = [string, 'is' | 'eq' | 'in' | 'like', unknown]

/** Split at the commas that are not inside brackets or a double-quoted value. */
const splitTop = (expr: string): string[] => {
  const parts: string[] = []
  let depth = 0
  let quoted = false
  let cur = ''
  for (const ch of expr) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === '(') depth += 1
    else if (!quoted && ch === ')') depth -= 1
    if (ch === ',' && !quoted && depth === 0) {
      parts.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  parts.push(cur)
  return parts
}

/** A PostgREST `like` pattern, `*` or `%` any run and `_` any one character, as an anchored RegExp. */
const likeToRegExp = (pattern: string) => new RegExp(`^${pattern.split('').map(ch => (
  ch === '*' || ch === '%' ? '[\\s\\S]*'
    : ch === '_' ? '[\\s\\S]'
      : ch.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`)

/**
 * `col.is.null`, `col.eq.N`, `col.in.(a,b)` and `col.like."*text*"` (or
 * unquoted), comma-separated: the or() shapes the code under test writes
 * (the schedule rewrite, and `readBookedLegs`). Anything else throws, so a
 * test cannot pass on a filter the fake did not read.
 */
const parseOr = (expr: string): OrClause[] =>
  splitTop(expr).map(part => {
    const cannot = () => new Error(`fakeDb: cannot read or(${expr})`)
    const m = /^([a-z_][a-z0-9_]*)\.(is|eq|in|like)\.([\s\S]+)$/.exec(part.trim())
    if (!m) throw cannot()
    const [, col, op, raw] = m
    if (op === 'is') {
      if (raw !== 'null') throw cannot()
      return [col, 'is', null]
    }
    if (op === 'eq') {
      if (!Number.isFinite(Number(raw))) throw cannot()
      return [col, 'eq', Number(raw)]
    }
    if (op === 'in') {
      const list = /^\(([^()"]*)\)$/.exec(raw)
      if (!list) throw cannot()
      return [col, 'in', list[1].split(',')]
    }
    const quoted = /^"([^"\\]*)"$/.exec(raw)
    if (!quoted && /[",()\\]/.test(raw)) throw cannot()
    return [col, 'like', likeToRegExp(quoted ? quoted[1] : raw)]
  })

/** Ascending, nulls last, as PostgREST orders by default. */
const compare = (a: unknown, b: unknown) => {
  const na = a === null || a === undefined
  const nb = b === null || b === undefined
  if (na || nb) return na === nb ? 0 : na ? 1 : -1
  return (a as any) < (b as any) ? -1 : (a as any) > (b as any) ? 1 : 0
}

export function fakeDb(seed: Record<string, any[]>) {
  const rows: Record<string, any[]> = {}
  for (const [table, list] of Object.entries(seed)) rows[table] = list.map(r => ({ ...r }))
  const writes: FakeWrite[] = []
  const failures: Failure[] = []
  const counters: Record<string, number> = {}
  const handlers: Record<string, FakeRpc> = {}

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
    if (op === 'gte') return v !== null && v !== undefined && (v as any) >= (value as any)
    if (op === 'or') {
      return (value as OrClause[]).some(([c, o, x]) => {
        const w = r[c]
        if (o === 'is') return w === null || w === undefined
        if (o === 'in') return w !== null && w !== undefined && (x as string[]).includes(String(w))
        if (o === 'like') return typeof w === 'string' && (x as RegExp).test(w)
        return w !== null && w !== undefined && Number(w) === x
      })
    }
    throw new Error(`fakeDb: no filter ${op}`)
  }

  const from = (table: string) => {
    const st = {
      op: 'select' as 'select' | Op,
      payload: undefined as any,
      filters: [] as [string, string, unknown][],
      returning: false,
      one: null as null | 'single' | 'maybe',
      sorts: [] as string[],
      span: null as null | [number, number],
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
        if (st.sorts.length > 0) {
          data.sort((a, b) => {
            for (const k of st.sorts) {
              const c = compare(a[k], b[k])
              if (c !== 0) return c
            }
            return 0
          })
        }
        if (st.span) data = data.slice(st.span[0], st.span[1] + 1)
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
    b.gte = (col: string, v: unknown) => { st.filters.push([col, 'gte', v]); return b }
    b.or = (expr: string) => { st.filters.push(['', 'or', parseOr(expr)]); return b }
    b.order = (col: string, opts?: unknown) => {
      // Ascending, nulls last, and nothing else: an option would be ignored, so
      // it is refused, as an or() this fake cannot read is.
      if (opts !== undefined) throw new Error(`fakeDb: cannot honour order(${col}, ${JSON.stringify(opts)})`)
      st.sorts.push(col)
      return b
    }
    b.range = (lo: number, hi: number) => { st.span = [lo, hi]; return b }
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
    const handler = handlers[name]
    if (handler) {
      writes.push({ table: 'rpc', op: 'rpc', payload: { name, ...args }, filters: [] })
      return Promise.resolve()
        .then(() => handler(args, rows))
        .then(out => ({ data: out?.error ? null : out?.data ?? null, error: out?.error ?? null }))
    }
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
    rpc(name: string, handler: FakeRpc) {
      if (name === 'soft_delete_row') {
        throw new Error('fakeDb: soft_delete_row is answered by the fake itself and cannot be registered')
      }
      handlers[name] = handler
    },
  }
}
