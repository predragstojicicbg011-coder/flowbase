import {
  tableForType, isCrossTableMove, moveRefusal, planSave,
} from './transactionMove'

describe('tableForType', () => {
  it('puts pass-through in its own table', () => {
    expect(tableForType('passthrough')).toBe('passthrough')
  })
  it('puts every other type in transactions', () => {
    expect(tableForType('direct')).toBe('transactions')
    expect(tableForType('invoice_payment')).toBe('transactions')
    expect(tableForType('credit_payment')).toBe('transactions')
  })
})

describe('isCrossTableMove', () => {
  it('direct → pass-through crosses tables', () => {
    expect(isCrossTableMove({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'passthrough',
    })).toBe(true)
  })

  it('pass-through → direct crosses tables', () => {
    expect(isCrossTableMove({
      rowId: 'pt-1', sourceTable: 'passthrough', currentType: 'passthrough', nextType: 'direct',
    })).toBe(true)
  })

  it('direct → invoice payment stays in one table', () => {
    expect(isCrossTableMove({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'invoice_payment',
    })).toBe(false)
  })

  it('a brand-new row is never a move, whatever its type', () => {
    expect(isCrossTableMove({ nextType: 'passthrough' })).toBe(false)
    expect(isCrossTableMove({ rowId: null, sourceTable: null, nextType: 'direct' })).toBe(false)
  })
})

describe('moveRefusal', () => {
  it('lets an unencumbered transaction go', () => {
    expect(moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'passthrough',
      invoiceLinkCount: 0, settledInstallmentCount: 0,
    })).toBeNull()
  })

  it('refuses a row that pays an invoice, and says which invoice count', () => {
    const reason = moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'invoice_payment', nextType: 'passthrough',
      invoiceLinkCount: 2,
    })
    expect(reason).toContain('2 fakture')
    expect(reason).toContain('Prolazna stavka')
  })

  it('refuses a row that settled credit instalments', () => {
    const reason = moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'passthrough',
      settledInstallmentCount: 1,
    })
    expect(reason).toContain('1 ratu kredita')
  })

  it('refuses a credit payment outright', () => {
    const reason = moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'passthrough',
    })
    expect(reason).toContain('otplata kredita')
    expect(reason).toContain('Kreditima')
  })

  it('counts missing from the context are treated as none, not as unknown', () => {
    expect(moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'passthrough',
    })).toBeNull()
  })
})

describe('planSave', () => {
  it('a brand-new row is an insert into the table its type belongs to', () => {
    expect(planSave({ nextType: 'direct' })).toEqual({ kind: 'insert', table: 'transactions' })
    expect(planSave({ nextType: 'passthrough' })).toEqual({ kind: 'insert', table: 'passthrough' })
    expect(planSave({ nextType: 'credit_payment' })).toEqual({ kind: 'insert', table: 'transactions' })
  })

  it('direct → pass-through is a move out of transactions', () => {
    expect(planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'passthrough',
      invoiceLinkCount: 0, settledInstallmentCount: 0,
    })).toEqual({ kind: 'move', from: 'transactions', to: 'passthrough' })
  })

  it('pass-through → direct is a move out of passthrough', () => {
    expect(planSave({
      rowId: 'pt-1', sourceTable: 'passthrough', currentType: 'passthrough', nextType: 'direct',
    })).toEqual({ kind: 'move', from: 'passthrough', to: 'transactions' })
  })

  it('pass-through → invoice payment is also a move', () => {
    expect(planSave({
      rowId: 'pt-1', sourceTable: 'passthrough', currentType: 'passthrough', nextType: 'invoice_payment',
    })).toEqual({ kind: 'move', from: 'passthrough', to: 'transactions' })
  })

  it('direct → invoice payment is an update, not a move', () => {
    expect(planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'invoice_payment',
    })).toEqual({ kind: 'update', table: 'transactions' })
  })

  it('a pass-through saved as a pass-through is an update of the pass-through table', () => {
    expect(planSave({
      rowId: 'pt-1', sourceTable: 'passthrough', currentType: 'passthrough', nextType: 'passthrough',
    })).toEqual({ kind: 'update', table: 'passthrough' })
  })

  it('a row with invoice links may not move', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'invoice_payment', nextType: 'passthrough',
      invoiceLinkCount: 1,
    })
    expect(plan.kind).toBe('refuse')
    if (plan.kind === 'refuse') expect(plan.reason).toContain('1 fakturu')
  })

  it('a row with invoice links may still be updated inside its own table', () => {
    expect(planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'invoice_payment', nextType: 'direct',
      invoiceLinkCount: 1,
    })).toEqual({ kind: 'update', table: 'transactions' })
  })

  it('a row that settled instalments may not move', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'passthrough',
      settledInstallmentCount: 3,
    })
    expect(plan.kind).toBe('refuse')
    if (plan.kind === 'refuse') expect(plan.reason).toContain('3 rate kredita')
  })

  it('a credit payment may not move', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'passthrough',
    })
    expect(plan.kind).toBe('refuse')
    if (plan.kind === 'refuse') expect(plan.reason).toContain('otplata kredita')
  })

  it('a credit payment may not be turned into a direct transaction either', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'direct',
    })
    expect(plan.kind).toBe('refuse')
  })

  it('a saved row may not be turned into a credit payment', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'credit_payment',
    })
    expect(plan.kind).toBe('refuse')
    if (plan.kind === 'refuse') expect(plan.reason).toContain('novu transakciju')
  })

  it('a saved credit payment is not re-posted by saving it again', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'credit_payment',
    })
    expect(plan.kind).toBe('refuse')
  })

  // ── The one door: a principal repayment on a revolving line ─────────────
  //
  // Ported from Mintflow 3cba289 and d521bb0. A credit payment posted earlier
  // that paid nothing on its credit is corrected here, not by importing the
  // statement again; a principal repayment settles no instalment and its
  // movement carries the row's id, so saving it twice is found, not doubled.

  it('a saved credit payment MAY be saved as a principal repayment on a revolving line', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment',
      nextType: 'credit_payment', paysRevolvingPrincipal: true,
    })
    expect(plan).toEqual({ kind: 'update', table: 'transactions' })
  })

  it('and only from a row that is already a credit payment', () => {
    // A direct expense turned into one would keep its own P&L classification
    // beside the principal leg, and the same money would be counted twice.
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct',
      nextType: 'credit_payment', paysRevolvingPrincipal: true,
    })
    expect(plan.kind).toBe('refuse')
    if (plan.kind === 'refuse') expect(plan.reason).toContain('novu transakciju')
  })

  it('and not from a row that is itself one of the legs a credit payment writes', () => {
    // Every row in that family carries `type = 'credit_payment'` — the bank
    // line AND each principal and interest leg. A leg is what a repayment
    // PRODUCES: re-marking a principal leg writes a second movement for money
    // already off the balance.
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment',
      nextType: 'credit_payment', paysRevolvingPrincipal: true, rowIsCreditLeg: true,
    })
    expect(plan.kind).toBe('refuse')
    if (plan.kind === 'refuse') {
      expect(plan.reason).toContain('jedan od P&L redova koje otplata kredita upisuje')
      expect(plan.reason).toContain('Glavnoj knjizi')
    }
  })

  it('and not from a bank line that has already settled an instalment', () => {
    // The same money would pay the line's interest AND come off its balance.
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment',
      nextType: 'credit_payment', paysRevolvingPrincipal: true,
      settledInstallmentCount: 1,
    })
    expect(plan.kind).toBe('refuse')
    if (plan.kind === 'refuse') {
      expect(plan.reason).toContain('već je zatvorila 1 ratu kredita')
      expect(plan.reason).toContain('Krediti')
    }
  })

  it('names two settled instalments in the plural', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment',
      nextType: 'credit_payment', paysRevolvingPrincipal: true,
      settledInstallmentCount: 2,
    })
    expect(plan.kind === 'refuse' && plan.reason).toContain('već je zatvorila 2 rate kredita')
  })

  it('a saved credit payment that pays an INSTALMENT is still refused', () => {
    // The flag is the whole of the exception.
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment',
      nextType: 'credit_payment', paysRevolvingPrincipal: false,
    })
    expect(plan.kind).toBe('refuse')
  })

  it('never plans an update against a table the row is not in', () => {
    const cases: Array<[('transactions' | 'passthrough'), ('direct' | 'invoice_payment' | 'passthrough')]> = [
      ['transactions', 'direct'], ['transactions', 'invoice_payment'], ['transactions', 'passthrough'],
      ['passthrough', 'direct'], ['passthrough', 'invoice_payment'], ['passthrough', 'passthrough'],
    ]
    for (const [sourceTable, nextType] of cases) {
      const plan = planSave({ rowId: 'row-1', sourceTable, currentType: null, nextType })
      if (plan.kind === 'update') expect(plan.table).toBe(sourceTable)
      if (plan.kind === 'move') expect(plan.from).toBe(sourceTable)
    }
  })
})
