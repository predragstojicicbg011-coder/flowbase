import { drawdownHref, readDrawdownAddress, withoutDrawdown } from './drawdownAddress'

// Ported from Mintflow (33f1e73, bd3da68), where these live in atlasLinks.
// FlowBase has no Atlas, so they have a file of their own.

describe('a drawdown asked for on Krediti', () => {
  it('lands on Transakcije naming the line', () => {
    expect(drawdownHref('line-a')).toBe('/transactions?drawdown=line-a')
    expect(drawdownHref('0b9e8c1a-1111-4222-8333-444455556666'))
      .toBe('/transactions?drawdown=0b9e8c1a-1111-4222-8333-444455556666')
  })

  it('reads the line back, and nothing that is not an id', () => {
    const query = (href: string) => href.slice(href.indexOf('?'))
    expect(readDrawdownAddress(query(drawdownHref('line-a')))).toBe('line-a')
    expect(readDrawdownAddress('?tab=invoices')).toBeNull()
    expect(readDrawdownAddress('')).toBeNull()
    expect(readDrawdownAddress('?drawdown=')).toBeNull()
    expect(readDrawdownAddress('?drawdown=a%20b')).toBeNull()
    expect(readDrawdownAddress(`?drawdown=${'x'.repeat(65)}`)).toBeNull()
  })
})

describe('the Transakcije address once its drawdown is used', () => {
  it('keeps everything else it names, and only that', () => {
    expect(withoutDrawdown('?drawdown=line-a')).toBe('/transactions')
    expect(withoutDrawdown('?drawdown=line-a&tab=passthrough&status=unpaired'))
      .toBe('/transactions?tab=passthrough&status=unpaired')
    expect(withoutDrawdown('?drawdown=a%20b')).toBe('/transactions')
  })

  it('is null when there is nothing to take off', () => {
    expect(withoutDrawdown('')).toBeNull()
    expect(withoutDrawdown('?tab=passthrough')).toBeNull()
  })
})
