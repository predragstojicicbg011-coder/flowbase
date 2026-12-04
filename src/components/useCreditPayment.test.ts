import { closeCreditInstallments } from './useCreditPayment'

/**
 * `closeCreditInstallments` used to carry its own "nothing outstanding, so
 * close the credit", which closed a revolving line the moment its last
 * interest instalment was paid. It now asks the one rule, which leaves a
 * revolving line open (revolving port, Mintflow 851caef / a486e4a).
 */

const mockCalls: { table: string; op: string; payload?: any }[] = []

jest.mock('../supabase', () => ({
  supabase: {
    from: (table: string) => {
      const b: any = {}
      b.update = (payload: any) => { mockCalls.push({ table, op: 'update', payload }); return b }
      b.in = () => Promise.resolve({ data: null, error: null })
      return b
    },
  },
}))

const mockClose = jest.fn()
jest.mock('../services/closeCreditIfSettled', () => ({
  closeCreditIfSettled: (...args: unknown[]) => mockClose(...args),
}))

beforeEach(() => {
  mockCalls.length = 0
  mockClose.mockReset()
  mockClose.mockResolvedValue({ error: null })
})

it('marks the instalments paid and asks the one rule whether the credit is finished', async () => {
  await closeCreditInstallments('tx-1', '2026-11-12', ['inst-1'], 'cr-1')
  expect(mockCalls).toEqual([{ table: 'credit_installments', op: 'update', payload: expect.objectContaining({ status: 'paid', transaction_id: 'tx-1' }) }])
  expect(mockClose).toHaveBeenCalledWith('cr-1')
  // Nothing of its own is written to `credits`: closing is the rule's to decide.
  expect(mockCalls.some(c => c.table === 'credits')).toBe(false)
})

it('does nothing when no instalment was selected', async () => {
  await closeCreditInstallments('tx-1', '2026-11-12', [], 'cr-1')
  expect(mockCalls).toEqual([])
  expect(mockClose).not.toHaveBeenCalled()
})
