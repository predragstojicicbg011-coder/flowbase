import { archivePeriod, periodLabel, periodIsEmpty, pullButtonLabel, periodMonths, PERIOD_EMPTY_TEXT, requestArchivePdf, CONFIRM_SEEN_TEXT, SERVER_SILENT } from './archiveClient'
import * as fn from '../../../supabase/functions/sef-archive/archive'

// The browser cannot import the edge function (CRA builds only src/), so the
// period helpers are a copy. These pin the copy to the function's own.

describe('the period, as the function computes it', () => {
  it.each(['2026-11-01', '2026-07-15', '2024-03-01', '2027-01-01', '2026-12-31'])('books start %s', start => {
    const mine = archivePeriod(start)!
    expect(mine).toEqual(fn.archivePeriod(start))
    expect(periodIsEmpty(mine)).toBe(fn.periodIsEmpty(fn.archivePeriod(start)))
    if (!periodIsEmpty(mine)) expect(periodLabel(mine)).toBe(fn.periodLabel(fn.archivePeriod(start)))
  })

  it('the button label', () => {
    expect(pullButtonLabel('2026-11-01')).toBe('Povuci fakture od 01.01. do 31.10.2026')
    expect(pullButtonLabel('2024-03-01')).toBe('Povuci fakture od 01.01. do 29.02.2024')
    expect(pullButtonLabel('2027-01-01')).toBeNull()
    expect(pullButtonLabel(null)).toBeNull()
    expect(pullButtonLabel('2026-02-30')).toBeNull()
  })

  it('the months of the period follow the function’s month walk', () => {
    const p = archivePeriod('2026-07-15')!
    const walked: string[] = []
    let cursor: string | null = null
    for (let m = fn.nextMonth(cursor, p); m; m = fn.nextMonth(cursor, p)) { walked.push(`${m.from.slice(0, 7)}-01`); cursor = `${m.from.slice(0, 7)}-01` }
    expect(periodMonths(p)).toEqual(walked)
    expect(periodMonths(p)).toHaveLength(7)
    expect(periodMonths(archivePeriod('2027-01-01')!)).toEqual([])
  })

  it('the empty-period sentence is the function’s', () => {
    expect(PERIOD_EMPTY_TEXT).toBe(fn.PERIOD_EMPTY)
  })
})

describe('an archive invoice’s PDF (pdf action)', () => {
  const clientAnswering = (answer: any, sent: any[] = []) => ({
    rpc: async () => ({ data: null, error: null }),
    from: () => null,
    functions: { invoke: async (_n: string, o: any) => { sent.push(o.body); return typeof answer === 'function' ? answer() : answer } },
  })
  const failing = (status: number, body: any) => ({ data: null, error: { context: { status, json: async () => body } } })

  it('the confirm sentence is the function’s', () => {
    expect(CONFIRM_SEEN_TEXT).toBe(fn.CONFIRM_SEEN)
  })

  it('asks with the id and no confirm, and with confirmSeen only when told', async () => {
    const sent: any[] = []
    await requestArchivePdf(clientAnswering({ data: { path: 'co/1.pdf' }, error: null }, sent), 'a1')
    await requestArchivePdf(clientAnswering({ data: { path: 'co/1.pdf' }, error: null }, sent), 'a1', true)
    expect(sent).toEqual([{ action: 'pdf', archiveId: 'a1' }, { action: 'pdf', archiveId: 'a1', confirmSeen: true }])
  })

  it('a path, a confirm with or without the right to confirm, a refusal word for word', async () => {
    expect(await requestArchivePdf(clientAnswering({ data: { path: 'co/1.pdf', already_had_it: true }, error: null }), 'a1'))
      .toEqual({ kind: 'path', path: 'co/1.pdf' })
    expect(await requestArchivePdf(clientAnswering({ data: { needsConfirm: true, canConfirm: true, message: fn.CONFIRM_SEEN }, error: null }), 'a1'))
      .toEqual({ kind: 'confirm', canConfirm: true, message: fn.CONFIRM_SEEN })
    expect(await requestArchivePdf(clientAnswering({ data: { needsConfirm: true, canConfirm: false, message: fn.ONLY_BOOKKEEPERS_OPEN_NEW }, error: null }), 'a1'))
      .toEqual({ kind: 'confirm', canConfirm: false, message: fn.ONLY_BOOKKEEPERS_OPEN_NEW })
    // SEF's 401 passed through: the function's sentence, not "sign in again".
    expect(await requestArchivePdf(clientAnswering(failing(401, { error: fn.SEF_KEY_REJECTED })), 'a1'))
      .toEqual({ kind: 'error', status: 401, error: fn.SEF_KEY_REJECTED })
    expect(await requestArchivePdf(clientAnswering(failing(404, { error: fn.NOT_IN_ARCHIVE })), 'a1'))
      .toEqual({ kind: 'error', status: 404, error: fn.NOT_IN_ARCHIVE })
  })

  it('no answer of the function’s own is the server sentence', async () => {
    expect(await requestArchivePdf(clientAnswering(failing(502, null)), 'a1')).toEqual({ kind: 'error', status: 502, error: SERVER_SILENT })
    expect(await requestArchivePdf(clientAnswering(() => { throw new Error('Failed to fetch') }), 'a1')).toEqual({ kind: 'error', status: null, error: SERVER_SILENT })
    expect(await requestArchivePdf(clientAnswering({ data: { ok: true }, error: null }), 'a1')).toEqual({ kind: 'error', status: null, error: SERVER_SILENT })
  })
})
