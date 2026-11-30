import { signedBankAmount, coverFromHalcom, recordStatement } from './statementLines'

it('signs the bank amount from the two boxes', () => {
  expect(signedBankAmount(1500, null)).toBe(-1500); expect(signedBankAmount(null, 9000)).toBe(9000)
  expect(signedBankAmount(0.1, 0.3)).toBe(0.2)
  expect(signedBankAmount(undefined, undefined)).toBe(0)
})

it('turns a Halcom cover into dinars at the booked number', () =>
  expect(coverFromHalcom({ ownAccount: '170-0000000123456-11', date: '10.10.2026', statementNumber: '41', openingParas: 5000000,
    debitCount: 2, debitParas: 150000, creditCount: 1, creditParas: 900000, closingParas: 5750000 }, '1041'))
    .toEqual({ statementNumber: '1041', date: '2026-10-10', opening: 50000, closing: 57500, debitTotal: 1500, creditTotal: 9000, debitCount: 2, creditCount: 1 }))

it('sends the lines and the cover in the function\'s keys', async () => {
  const rpc = jest.fn(async () => ({ data: { ids: ['l1'], inserted: 1 }, error: null }))
  await recordStatement({ rpc }, 'a1', 'batch', [{ key: 'h', statementNumber: '12', date: '2026-11-03', amount: -1500 }], null)
  expect(rpc).toHaveBeenCalledWith('record_statement', { p_company_account_id: 'a1', p_import_batch_id: 'batch',
    p_lines: [{ key: 'h', statement_number: '12', date: '2026-11-03', amount: -1500 }], p_cover: null })
})

it('sends a cover in the function\'s keys and answers the ids and the count', async () => {
  const rpc = jest.fn(async () => ({ data: { ids: ['l1', 'l2'], inserted: 1 }, error: null }))
  const out = await recordStatement({ rpc }, 'a1', 'batch', [
    { key: 'h1', statementNumber: null, date: '2026-10-10', amount: -1 },
    { key: 'h2', statementNumber: null, date: '2026-10-10', amount: 2 },
  ], { statementNumber: '41', date: '2026-10-10', opening: 50000, closing: 57500, debitTotal: 1500, creditTotal: 9000, debitCount: 2, creditCount: 1 })
  expect(out).toEqual({ ids: ['l1', 'l2'], inserted: 1 })
  expect((rpc.mock.calls[0] as any)[1].p_cover).toEqual({
    statement_number: '41', date: '2026-10-10', opening: 50000, closing: 57500,
    debit_total: 1500, credit_total: 9000, debit_count: 2, credit_count: 1,
  })
})

it('throws the server\'s message', async () =>
  await expect(recordStatement({ rpc: async () => ({ data: null, error: { message: 'neki razlog' } }) }, 'a1', 'b', []))
    .rejects.toThrow('neki razlog'))

it('throws when the database hands back fewer ids than lines', async () =>
  await expect(recordStatement({ rpc: async () => ({ data: { ids: [], inserted: 0 }, error: null }) }, 'a1', 'b', [{ key: null, statementNumber: null, date: '2026-11-03', amount: 1 }]))
    .rejects.toThrow('baza nije vratila redove izvoda'))

it('throws when the database hands back no ids at all', async () =>
  await expect(recordStatement({ rpc: async () => ({ data: null, error: null }) }, 'a1', 'b', []))
    .rejects.toThrow('baza nije vratila redove izvoda'))
