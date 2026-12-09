import {
  tableForType, isCrossTableMove, moveRefusal, planSave,
  typeChangeReleaseNotice, typeChangePairNotice,
} from './transactionMove'
import { NOT_LINKED } from './creditPaymentRemoval'

// The refusals, word for word. The brief fixes these sentences exactly, so
// the tests hold them exactly rather than by fragment.
const LEG = 'Ova stavka je jedan od P&L redova koje otplata kredita upisuje — glavnica ili kamata — a ne stavka izvoda iz koje su nastali. Otvorite stavku izvoda u Glavnoj knjizi i ispravite je tamo.'
const MOVEMENT = (dest: string) =>
  `Ova transakcija je upisala kretanje na revolving liniji, a promena u tip „${dest}“ ostavila bi to kretanje za sobom. Umesto toga je obrišite i unesite ponovo.`
const SPLIT = 'Ova transakcija je podeljena na više troškova, a otplata kredita nema sopstvenu klasifikaciju. Prvo uklonite podelu, pa je promenite u otplatu kredita.'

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
      settledInstallmentCount: 0,
    })).toBeNull()
  })

  it('lets a row that pays invoices go; the dialog releases them', () => {
    expect(moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'invoice_payment', nextType: 'passthrough',
    })).toBeNull()
  })

  it('refuses a row that settled credit instalments', () => {
    const reason = moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'passthrough',
      settledInstallmentCount: 1,
    })
    expect(reason).toContain('1 ratu kredita')
  })

  it('refuses an unlinked credit payment as not linked', () => {
    const reason = moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'passthrough',
    })
    expect(reason).toBe(NOT_LINKED)
  })

  it('lets a linked credit payment go: moveRefusal has nothing to say about it', () => {
    expect(moveRefusal({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'passthrough',
      creditPaymentLinked: true,
    })).toBeNull()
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
      settledInstallmentCount: 0,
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

  it('a row that pays invoices may move', () => {
    expect(planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'invoice_payment', nextType: 'passthrough',
    })).toEqual({ kind: 'move', from: 'transactions', to: 'passthrough' })
  })

  it('a row with invoice links may still be updated inside its own table', () => {
    expect(planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'invoice_payment', nextType: 'direct',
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

  it('an unlinked credit payment may not move', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'passthrough',
    })
    expect(plan).toEqual({ kind: 'refuse', reason: NOT_LINKED })
  })

  it('an unlinked credit payment may not be turned into a direct transaction either', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'direct',
    })
    expect(plan).toEqual({ kind: 'refuse', reason: NOT_LINKED })
  })

  it('a saved direct row is converted into a credit payment', () => {
    expect(planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'credit_payment',
    })).toEqual({ kind: 'convert', from: 'transactions' })
  })

  it('a saved pass-through is converted, from the pass-through table', () => {
    expect(planSave({ rowId: 'pt-1', sourceTable: 'passthrough', currentType: 'passthrough', nextType: 'credit_payment' }))
      .toEqual({ kind: 'convert', from: 'passthrough' })
  })

  it('an unlinked saved credit payment is not re-posted by saving it again', () => {
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'credit_payment',
    })
    expect(plan).toEqual({ kind: 'refuse', reason: NOT_LINKED })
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

  it('a direct row repaying a revolving line is converted too', () => {
    // The conversion turns the row itself into the bank line and clears its
    // own P&L classification, so the principal leg is the only expense left.
    expect(planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct',
      nextType: 'credit_payment', paysRevolvingPrincipal: true,
    })).toEqual({ kind: 'convert', from: 'transactions' })
  })

  it('the revolving door does not open for an unlinked leg: planSave refuses a leg first', () => {
    // Every row in that family carries `type = 'credit_payment'` — the bank
    // line AND each principal and interest leg — so `currentType` alone would
    // open the credit-payment-to-credit-payment door to every leg ever
    // written. A leg is what a repayment PRODUCES: re-marking a principal leg
    // writes a second movement for money already off the balance, and the
    // duplicate check cannot stop it, because the leg's own amount and date
    // match the movement that wrote it. So `planSave` refuses a leg before any
    // credit-payment branch is reached, whatever it is being changed to.
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment',
      nextType: 'credit_payment', paysRevolvingPrincipal: true, rowIsCreditLeg: true,
    })
    expect(plan).toEqual({ kind: 'refuse', reason: LEG })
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

  it('an unlinked saved credit payment that pays an INSTALMENT is still refused', () => {
    // The flag is the whole of the exception.
    const plan = planSave({
      rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment',
      nextType: 'credit_payment', paysRevolvingPrincipal: false,
    })
    expect(plan).toEqual({ kind: 'refuse', reason: NOT_LINKED })
  })

  it('never plans an update against a table the row is not in', () => {
    const cases: Array<[('transactions' | 'passthrough'), ('direct' | 'invoice_payment' | 'passthrough' | 'credit_payment')]> = [
      ['transactions', 'direct'], ['transactions', 'invoice_payment'], ['transactions', 'passthrough'],
      ['transactions', 'credit_payment'],
      ['passthrough', 'direct'], ['passthrough', 'invoice_payment'], ['passthrough', 'passthrough'],
      ['passthrough', 'credit_payment'],
    ]
    for (const [sourceTable, nextType] of cases) {
      const plan = planSave({ rowId: 'row-1', sourceTable, currentType: null, nextType })
      if (plan.kind === 'update') expect(plan.table).toBe(sourceTable)
      if (plan.kind === 'move') expect(plan.from).toBe(sourceTable)
      if (plan.kind === 'convert') expect(plan.from).toBe(sourceTable)
    }
  })

  it('an unlinked leg is refused as not linked, whatever it is changed to', () => {
    for (const nextType of ['direct', 'passthrough', 'credit_payment'] as const) {
      const plan = planSave({ rowId: 'tx-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType, rowIsCreditLeg: true })
      expect(plan).toEqual({ kind: 'refuse', reason: NOT_LINKED })
    }
  })

  it('a linked leg is never refused as a leg: its whole payment is what changes', () => {
    expect(planSave({
      rowId: 'leg-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'direct',
      rowIsCreditLeg: true, creditPaymentLinked: true,
    })).toEqual({ kind: 'fromCredit', to: 'transactions' })
    expect(planSave({
      rowId: 'leg-1', sourceTable: 'transactions', currentType: 'credit_payment', nextType: 'credit_payment',
      rowIsCreditLeg: true, creditPaymentLinked: true, creditPaymentHasBankLine: true,
    })).toEqual({ kind: 'recredit', keepBankLine: true })
  })

  it('a row split over several costs is not converted', () => {
    const plan = planSave({ rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'credit_payment', splitLineCount: 2 })
    expect(plan).toEqual({ kind: 'refuse', reason: SPLIT })
  })

  it('a row that recorded a revolving movement neither moves nor converts', () => {
    for (const nextType of ['passthrough', 'credit_payment'] as const) {
      const plan = planSave({ rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType, movementCount: 1 })
      expect(plan).toEqual({ kind: 'refuse', reason: MOVEMENT(nextType === 'passthrough' ? 'Prolazna stavka' : 'Otplata kredita') })
    }
  })

  it('a non-credit row that settled instalments is not converted', () => {
    const plan = planSave({ rowId: 'tx-1', sourceTable: 'transactions', currentType: 'direct', nextType: 'credit_payment', settledInstallmentCount: 1 })
    if (plan.kind === 'refuse') expect(plan.reason).toContain('1 ratu kredita'); else throw new Error(plan.kind)
  })
})

describe('planSave, a linked credit payment', () => {
  const linked = { rowId: 'bank-1', sourceTable: 'transactions' as const, currentType: 'credit_payment' as const, creditPaymentLinked: true }

  it('a linked bank line changed to an expense is fromCredit into transactions', () => {
    expect(planSave({ ...linked, nextType: 'direct', creditPaymentHasBankLine: true }))
      .toEqual({ kind: 'fromCredit', to: 'transactions' })
    expect(planSave({ ...linked, nextType: 'invoice_payment' })).toEqual({ kind: 'fromCredit', to: 'transactions' })
  })

  it('a linked payment changed to pass-through is fromCredit into passthrough', () => {
    expect(planSave({ ...linked, nextType: 'passthrough' })).toEqual({ kind: 'fromCredit', to: 'passthrough' })
  })

  it('a linked payment kept a credit payment is recredit, keeping its bank line', () => {
    expect(planSave({ ...linked, nextType: 'credit_payment', creditPaymentHasBankLine: true }))
      .toEqual({ kind: 'recredit', keepBankLine: true })
  })

  it('a linked dialog payment kept a credit payment is recredit without a bank line', () => {
    expect(planSave({ ...linked, nextType: 'credit_payment', creditPaymentHasBankLine: false }))
      .toEqual({ kind: 'recredit', keepBankLine: false })
    expect(planSave({ ...linked, nextType: 'credit_payment' })).toEqual({ kind: 'recredit', keepBankLine: false })
  })

  it('an unlinked credit payment is refused as not linked', () => {
    for (const nextType of ['direct', 'passthrough', 'credit_payment'] as const) {
      expect(planSave({ ...linked, creditPaymentLinked: false, nextType }))
        .toEqual({ kind: 'refuse', reason: NOT_LINKED })
    }
  })

  it('the revolving door still updates an unlinked bank line that paid nothing', () => {
    expect(planSave({ ...linked, creditPaymentLinked: false, nextType: 'credit_payment', paysRevolvingPrincipal: true }))
      .toEqual({ kind: 'update', table: 'transactions' })
    expect(planSave({ ...linked, creditPaymentLinked: undefined, nextType: 'credit_payment', paysRevolvingPrincipal: true }))
      .toEqual({ kind: 'update', table: 'transactions' })
  })

  it('the revolving door still refuses an unlinked bank line that settled an instalment', () => {
    const plan = planSave({ ...linked, creditPaymentLinked: false, nextType: 'credit_payment', paysRevolvingPrincipal: true, settledInstallmentCount: 2 })
    expect(plan.kind === 'refuse' && plan.reason).toContain('već je zatvorila 2 rate kredita')
  })

  it('a linked bank line with a revolving form and nothing settled is recredit, not the door (T7a)', () => {
    expect(planSave({ ...linked, nextType: 'credit_payment', paysRevolvingPrincipal: true, creditPaymentHasBankLine: true }))
      .toEqual({ kind: 'recredit', keepBankLine: true })
  })

  it('a linked leg with a revolving form is recredit', () => {
    expect(planSave({ ...linked, rowId: 'leg-1', rowIsCreditLeg: true, nextType: 'credit_payment', paysRevolvingPrincipal: true, creditPaymentHasBankLine: true }))
      .toEqual({ kind: 'recredit', keepBankLine: true })
  })

  it('a linked instalment payment that is not the door is recredit', () => {
    expect(planSave({ ...linked, nextType: 'credit_payment', paysRevolvingPrincipal: false, settledInstallmentCount: 2 }))
      .toEqual({ kind: 'recredit', keepBankLine: false })
  })

  it('a linked payment changed away is fromCredit even if the form said revolving', () => {
    expect(planSave({ ...linked, nextType: 'direct', paysRevolvingPrincipal: true, settledInstallmentCount: 1 }))
      .toEqual({ kind: 'fromCredit', to: 'transactions' })
  })
})

describe('planSave, an empty credit-payment bank line (ruling T8a)', () => {
  // A bank line a stopped re-post left: no leg, no movement, no instalment
  // naming it. Nothing to remove, so it is no dead end.
  const empty = {
    rowId: 'bank-1', sourceTable: 'transactions' as const, currentType: 'credit_payment' as const,
    creditPaymentLinked: false, creditPaymentEmpty: true,
  }

  it('kept a credit payment, it is posted on as it stands, with nothing to remove', () => {
    expect(planSave({ ...empty, nextType: 'credit_payment' }))
      .toEqual({ kind: 'recredit', keepBankLine: true, nothingToRemove: true })
  })

  it('made an expense, it is updated as any row of its table', () => {
    expect(planSave({ ...empty, nextType: 'direct' })).toEqual({ kind: 'update', table: 'transactions' })
    expect(planSave({ ...empty, nextType: 'invoice_payment' })).toEqual({ kind: 'update', table: 'transactions' })
  })

  it('made a pass-through, it is moved as any row of its table', () => {
    expect(planSave({ ...empty, nextType: 'passthrough' }))
      .toEqual({ kind: 'move', from: 'transactions', to: 'passthrough' })
  })

  it('the revolving door still comes first, exactly as before', () => {
    expect(planSave({ ...empty, nextType: 'credit_payment', paysRevolvingPrincipal: true }))
      .toEqual({ kind: 'update', table: 'transactions' })
    const plan = planSave({ ...empty, nextType: 'credit_payment', paysRevolvingPrincipal: true, settledInstallmentCount: 1 })
    expect(plan.kind).toBe('refuse')
  })

  it('a line that is not empty is still refused as not linked', () => {
    expect(planSave({ ...empty, creditPaymentEmpty: false, nextType: 'credit_payment' }))
      .toEqual({ kind: 'refuse', reason: NOT_LINKED })
  })
})

describe('typeChangeReleaseNotice', () => {
  it('names the invoices and says they go back to unpaid', () => {
    expect(typeChangeReleaseNotice('direct', ['INV-1', 'INV-2'])).toBe(
      'Čuvanjem u tipu „Direktna transakcija“ od ovog plaćanja se odvajaju 2 fakture — INV-1, INV-2. Vraćaju se u neplaćene, osim ako ih pokriva neko drugo plaćanje. '
      + 'Kursna razlika proknjižena uz ovo plaćanje se ne uklanja: u Glavnoj knjizi potražite „Kursna razlika po fakturi INV-1“ ili „Kursna razlika po fakturi INV-2“.')
    expect(typeChangeReleaseNotice('passthrough', ['INV-7'])).toBe(
      'Čuvanjem u tipu „Prolazna stavka“ od ovog plaćanja se odvaja 1 faktura — INV-7. Vraća se u neplaćene, osim ako je pokriva neko drugo plaćanje. '
      + 'Kursna razlika proknjižena uz ovo plaćanje se ne uklanja: u Glavnoj knjizi potražite „Kursna razlika po fakturi INV-7“.')
  })
  it('uses the Serbian plural for five invoices', () => {
    expect(typeChangeReleaseNotice('direct', ['A', 'B', 'C', 'D', 'E'])).toContain('od ovog plaćanja se odvaja 5 faktura — A, B, C, D, E. Vraćaju se')
  })
  it('says nothing when the row stays an invoice payment or paid nothing', () => {
    expect(typeChangeReleaseNotice('invoice_payment', ['INV-1'])).toBeNull()
    expect(typeChangeReleaseNotice('direct', [])).toBeNull()
  })
})

describe('typeChangePairNotice', () => {
  it('says the pair is released when a paired pass-through becomes another type', () => {
    expect(typeChangePairNotice('direct', true)).toBe('Čuvanjem u tipu „Direktna transakcija“ ova stavka se odvaja od svog para: druga stavka ponovo postaje neuparena.')
    expect(typeChangePairNotice('passthrough', true)).toBeNull()
    expect(typeChangePairNotice('direct', false)).toBeNull()
  })
})
