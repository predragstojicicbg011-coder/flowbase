import { pairStatus, planPairWrites } from './passthroughPairing'

describe('pairStatus', () => {
  it('no partner is unpaired', () => expect(pairStatus(null, 100)).toBe('unpaired'))
  it('amounts within a cent are balanced', () => expect(pairStatus(100.005, 100)).toBe('balanced'))
  it('amounts further apart are paired', () => expect(pairStatus(100.02, 100)).toBe('paired'))
  it('a cent apart exactly is not balanced: the rule is strict', () =>
    expect(pairStatus(100.01, 100)).toBe('paired'))
})

describe('planPairWrites', () => {
  it('a new pair writes both sides', () => {
    expect(planPairWrites({ rowId: 'pt-1', previousPairId: null, next: { id: 'pt-2', amount_rsd: 1000 }, ownRsd: 1000 })).toEqual({
      own: { pair_id: 'pt-2', status: 'balanced' }, partner: { id: 'pt-2', pair_id: 'pt-1', status: 'balanced' }, release: null })
  })
  it('a plain edit keeps the pair and re-weighs it', () => {
    expect(planPairWrites({ rowId: 'pt-1', previousPairId: 'pt-2', next: { id: 'pt-2', amount_rsd: 2500 }, ownRsd: 1000 })).toEqual({
      own: { pair_id: 'pt-2', status: 'paired' }, partner: { id: 'pt-2', pair_id: 'pt-1', status: 'paired' }, release: null })
  })
  it('changing the pair releases the old partner', () => {
    expect(planPairWrites({ rowId: 'pt-1', previousPairId: 'pt-2', next: { id: 'pt-3', amount_rsd: 1000 }, ownRsd: 1000 }).release).toBe('pt-2')
  })
  it('a pair whose partner no longer exists is dropped, not kept dangling', () => {
    expect(planPairWrites({ rowId: 'pt-1', previousPairId: 'pt-2', next: null, ownRsd: 1000 })).toEqual({
      own: { pair_id: null, status: 'unpaired' }, partner: null, release: 'pt-2' })
  })
  it('no pair before and none now writes nothing beside the row', () => {
    expect(planPairWrites({ rowId: 'pt-1', previousPairId: null, next: null, ownRsd: 1000 })).toEqual({
      own: { pair_id: null, status: 'unpaired' }, partner: null, release: null })
  })
  it('a partner with no book amount is weighed as zero, as the pass-through dialog did', () => {
    expect(planPairWrites({ rowId: 'pt-1', previousPairId: null, next: { id: 'pt-2', amount_rsd: null }, ownRsd: 1000 }).own)
      .toEqual({ pair_id: 'pt-2', status: 'paired' })
  })
})
