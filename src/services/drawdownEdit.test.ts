import {
  isDrawdownShape, drawdownAmount, planDrawdown, refuseTakingOff, removalQuestion,
  removedNote, MANY_DRAWS, NOT_AN_ACTIVE_LINE, DRAWDOWN_ON_A_MOVE, savedBeforeTheRow,
  notRecordedAfterRemoval, notRemoved, keptAsOpened, LINE_NOT_FOUND, carriedUnread, type CarriedDraw,
} from './drawdownEdit'
import { REVENUE_STREAM } from './revenueStreams'
import type { CreditMovement } from './creditMovements'

// Ported from Mintflow (c3245e1, a624fd7), in Serbian. Invented lines, banks
// and figures.

const carried = (over: Partial<CarriedDraw> = {}): CarriedDraw => ({
  id: 'mv-1', credit_id: 'line-a', moved_on: '2026-05-04', kind: 'draw', amount: '250000.00', ...over,
})

describe('which row is a drawdown', () => {
  it('is a direct revenue row on the loan stream, as Bulk import books one, and nothing else', () => {
    expect(isDrawdownShape('direct', 'revenue', REVENUE_STREAM.loans)).toBe(true)
    expect(isDrawdownShape('direct', 'expense', REVENUE_STREAM.loans)).toBe(false)
    expect(isDrawdownShape('direct', 'revenue', REVENUE_STREAM.other)).toBe(false)
    expect(isDrawdownShape('direct', 'revenue', '')).toBe(false)
    expect(isDrawdownShape('invoice_payment', 'revenue', REVENUE_STREAM.loans)).toBe(false)
    expect(isDrawdownShape('credit_payment', 'revenue', REVENUE_STREAM.loans)).toBe(false)
    expect(isDrawdownShape('passthrough', 'revenue', REVENUE_STREAM.loans)).toBe(false)
  })
})

describe('what a drawdown moves the line by', () => {
  const book = { eur_rate: 117.2, amount_rsd: 1172000, amount_eur: 10000 }

  it('is the row’s dinar figure on a dinar line, and its euro figure on a euro line', () => {
    expect(drawdownAmount({ currency: 'RSD', name: 'Linija A' }, book)).toBe(1172000)
    expect(drawdownAmount({ currency: 'eur', name: 'Linija B' }, book)).toBe(10000)
  })

  it('reads a line with no currency as dinars, and rounds to the cent', () => {
    expect(drawdownAmount({ currency: null, name: 'Linija A' }, { ...book, amount_rsd: 12.345 })).toBe(12.35)
  })

  it('refuses a currency the books cannot price', () => {
    expect(() => drawdownAmount({ currency: 'USD', name: 'Linija C' }, book)).toThrow(/Linija C/)
  })
})

describe('what the save does to the drawdown a row carries', () => {
  const wanted = { credit_id: 'line-a', moved_on: '2026-05-04', amount: 250000 }

  it('does nothing for a row that is not and was not a drawdown', () => {
    expect(planDrawdown([], null)).toEqual({ kind: 'none' })
  })

  it('records a drawdown on a row that carries none', () => {
    expect(planDrawdown([], wanted)).toEqual({ kind: 'record', wanted })
  })

  it('keeps the one it carries when nothing about it changed, to the cent', () => {
    expect(planDrawdown([carried()], wanted)).toEqual({ kind: 'keep', carried: carried() })
    expect(planDrawdown([carried({ amount: 250000 })], { ...wanted, amount: 250000.001 }).kind).toBe('keep')
  })

  it('replaces it when the amount, the date or the line changed', () => {
    expect(planDrawdown([carried()], { ...wanted, amount: 250000.01 }))
      .toEqual({ kind: 'replace', carried: carried(), wanted: { ...wanted, amount: 250000.01 } })
    expect(planDrawdown([carried()], { ...wanted, moved_on: '2026-05-05' }).kind).toBe('replace')
    expect(planDrawdown([carried()], { ...wanted, credit_id: 'line-b' }).kind).toBe('replace')
  })

  it('removes it when the row is no longer a drawdown', () => {
    expect(planDrawdown([carried()], null)).toEqual({ kind: 'remove', carried: carried() })
  })

  it('refuses a row that carries more than one, whatever is asked', () => {
    const two = [carried(), carried({ id: 'mv-2' })]
    expect(planDrawdown(two, null)).toEqual({ kind: 'refuse', reason: MANY_DRAWS })
    expect(planDrawdown(two, wanted)).toEqual({ kind: 'refuse', reason: MANY_DRAWS })
    expect(MANY_DRAWS).toBe('Ova transakcija nosi više od jednog povlačenja sa revolving linije, '
      + 'pa se njeno povlačenje ovde ne može menjati. Pogledajte kretanja linije na stranici Krediti.')
  })
})

describe('a drawdown taken off a line that a later repayment needs', () => {
  const m = (moved_on: string, kind: 'draw' | 'repay', amount: number): CreditMovement => ({ moved_on, kind, amount })
  const line = { name: 'Linija Sever', currency: 'RSD' }
  const taken = { moved_on: '2026-03-01', amount: 100000 }

  it('is allowed while the line never owes less than nothing', () => {
    expect(refuseTakingOff([m('2026-01-01', 'draw', 500000), m('2026-04-01', 'repay', 200000)], taken, line, 'removed'))
      .toBeNull()
    expect(refuseTakingOff([], taken, line, 'removed')).toBeNull()
  })

  it('is refused at the first date the line would owe less than nothing', () => {
    const after = [m('2026-01-01', 'draw', 50000), m('2026-04-01', 'repay', 80000), m('2026-05-01', 'repay', 10000)]
    expect(refuseTakingOff(after, taken, line, 'removed')).toBe(
      'Linija Sever: stanje duga linije bi na dan 01.04.2026. bilo -30.000,00 RSD kada se ukloni povlačenje od '
      + '100.000,00 RSD od 01.03.2026. Povraćaj upisan posle njega troši novac koji je ono povuklo. Ništa nije sačuvano.')
  })

  it('says changed for a drawdown that is replaced', () => {
    expect(refuseTakingOff([m('2026-04-01', 'repay', 1)], taken, line, 'changed')).toBe(
      'Linija Sever: stanje duga linije bi na dan 01.04.2026. bilo -1,00 RSD kada se izmeni povlačenje od '
      + '100.000,00 RSD od 01.03.2026. Povraćaj upisan posle njega troši novac koji je ono povuklo. Ništa nije sačuvano.')
  })

  it('does not hold a date before the drawdown against it', () => {
    // Below zero before the drawdown's date: not this drawdown's doing.
    expect(refuseTakingOff([m('2026-02-01', 'repay', 5), m('2026-02-15', 'draw', 5)], taken, line, 'removed'))
      .toBeNull()
  })

  it('holds the drawdown’s own date against it', () => {
    expect(refuseTakingOff([m('2026-02-01', 'draw', 10), m('2026-03-01', 'repay', 15)], taken, line, 'removed'))
      .toBe('Linija Sever: stanje duga linije bi na dan 01.03.2026. bilo -5,00 RSD kada se ukloni povlačenje od '
        + '100.000,00 RSD od 01.03.2026. Povraćaj upisan posle njega troši novac koji je ono povuklo. Ništa nije sačuvano.')
  })
})

describe('a line that already owed less than nothing', () => {
  const line = { name: 'Linija Sever', currency: 'RSD' }
  const m = (moved_on: string, kind: 'draw' | 'repay', amount: number): CreditMovement => ({ moved_on, kind, amount })
  const taken = { moved_on: '2026-03-01', amount: 100000 }
  // From older data: -50.000 on 1 April before anything is changed here.
  const before = [m('2026-01-01', 'draw', 50000), m('2026-03-01', 'draw', 100000), m('2026-04-01', 'repay', 200000)]

  it('may still be changed when the change does not lower it further', () => {
    const raised = [m('2026-01-01', 'draw', 50000), m('2026-03-01', 'draw', 120000), m('2026-04-01', 'repay', 200000)]
    expect(refuseTakingOff(raised, taken, line, 'changed', before)).toBeNull()
  })

  it('is refused a change that lowers it further, naming the date', () => {
    const lowered = [m('2026-01-01', 'draw', 50000), m('2026-03-01', 'draw', 90000), m('2026-04-01', 'repay', 200000)]
    expect(refuseTakingOff(lowered, taken, line, 'changed', before)).toBe(
      'Linija Sever: stanje duga linije bi na dan 01.04.2026. bilo -60.000,00 RSD kada se izmeni povlačenje od '
      + '100.000,00 RSD od 01.03.2026. Povraćaj upisan posle njega troši novac koji je ono povuklo. Ništa nije sačuvano.')
  })
})

describe('the question asked before a drawdown is taken off', () => {
  it('names the line, the amount and the date, and how to go on', () => {
    expect(removalQuestion('Linija Sever', carried(), 'RSD')).toBe(
      'Linija Sever: ova transakcija nosi povlačenje od 250.000,00 RSD na dan 04.05.2026., a kako sada glasi '
      + 'više nije povlačenje. Čuvanjem se to povlačenje uklanja sa linije i plan otplate kamate linije se '
      + 'ponovo obračunava. Ništa nije sačuvano — pritisnite „Sačuvaj izmene“ ponovo da ga uklonite.')
  })

  it('says what was removed, for the success screen', () => {
    expect(removedNote('Linija Sever', carried(), 'EUR'))
      .toBe('Linija Sever: povlačenje od 250.000,00 EUR na dan 04.05.2026. je uklonjeno.')
  })
})

describe('what is said when a save stops around its drawdown', () => {
  it('refuses a line that is not an active revolving one', () => {
    expect(NOT_AN_ACTIVE_LINE).toBe('Linija sa koje ova stavka povlači nije aktivna revolving linija. Ništa nije sačuvano.')
  })

  it('refuses a drawdown in a save that moves the row or replaces a credit payment', () => {
    expect(DRAWDOWN_ON_A_MOVE).toBe('Ovo čuvanje premešta stavku u drugu tabelu, ili otplatu kredita ili njen '
      + 'red izvoda pretvara u drugi tip, pa se povlačenje ne može upisati u istom čuvanju. Prvo je sačuvajte '
      + 'sa „Nije povlačenje“, pa je otvorite ponovo i izaberite liniju. Ništa nije sačuvano.')
  })

  it('says a line asked for from Krediti was not found', () => {
    expect(LINE_NOT_FOUND).toBe('Ta revolving linija nije pronađena.')
  })

  it('says a row whose drawdown could not be read is not saved until it is opened again', () => {
    expect(carriedUnread('mreža ne odgovara.')).toBe('Povlačenje ove stavke nije moglo da se pročita '
      + '(mreža ne odgovara), pa se ona ovde ne može sačuvati: zatvorite dijalog i ponovo otvorite stavku.')
  })

  it('says the movement was written when the row then was not', () => {
    expect(savedBeforeTheRow('Linija Sever', 'recorded', { moved_on: '2026-05-04', amount: 1500 }, 'RSD')).toBe(
      'Linija Sever: povlačenje od 1.500,00 RSD na dan 04.05.2026. JE upisano pre nego što je stavka mogla da se '
      + 'sačuva — pritisnite „Sačuvaj izmene“ ponovo da se sačuva stavka; povlačenje se neće upisati dvaput.')
    expect(savedBeforeTheRow('Linija Sever', 'removed', { moved_on: '2026-05-04', amount: '1500.00' }, 'RSD')).toBe(
      'Linija Sever: povlačenje od 1.500,00 RSD na dan 04.05.2026. JE uklonjeno pre nego što je stavka mogla da se '
      + 'sačuva — pritisnite „Sačuvaj izmene“ ponovo da se sačuva stavka.')
    expect(savedBeforeTheRow('Linija Jug', 'changed', { moved_on: '2026-05-05', amount: 12.5 }, 'EUR')).toBe(
      'Linija Jug: povlačenje JE izmenjeno na 12,50 EUR na dan 05.05.2026. pre nego što je stavka mogla da se '
      + 'sačuva — pritisnite „Sačuvaj izmene“ ponovo da se sačuva stavka; povlačenje se neće upisati dvaput.')
  })

  it('says a drawdown that could not be taken off, with nothing saved', () => {
    expect(notRemoved('Linija Sever', carried(), 'RSD', 'nije dozvoljeno.')).toBe('Linija Sever: povlačenje od '
      + '250.000,00 RSD na dan 04.05.2026. nije moglo da se ukloni (nije dozvoljeno). Ništa nije sačuvano.')
  })

  it('says the old drawdown is gone when the new one stopped', () => {
    expect(notRecordedAfterRemoval('Linija Sever', carried(), 'RSD', 'Linija Jug', 'Upis kretanja nije uspeo: greška.'))
      .toBe('Linija Sever: povlačenje od 250.000,00 RSD na dan 04.05.2026. je uklonjeno, a novo povlačenje '
        + '(Linija Jug) nije upisano: Upis kretanja nije uspeo: greška. Ništa drugo nije sačuvano — pritisnite '
        + '„Sačuvaj izmene“ ponovo da ga upišete; od starog povlačenja nije ostalo ništa što bi trebalo poništiti.')
  })

  it('does not say the new one is not on file when nobody knows', () => {
    const why = 'Upis kretanja nije uspeo: veza je prekinuta — ne zna se da li je kretanje upisano. '
      + 'Pogledajte kretanja na liniji pre nego što ga unesete ponovo.'
    expect(notRecordedAfterRemoval('Linija Sever', carried(), 'RSD', 'Linija Jug', why))
      .toBe('Linija Sever: povlačenje od 250.000,00 RSD na dan 04.05.2026. je uklonjeno, a za novo povlačenje '
        + '(Linija Jug): Upis kretanja nije uspeo: veza je prekinuta — ne zna se da li je kretanje upisano. '
        + 'Pogledajte kretanja na liniji pre nego što ga unesete ponovo. Ništa drugo nije sačuvano — '
        + 'pritisnite „Sačuvaj izmene“ ponovo: čuvanje ponovo čita povlačenje ove stavke, pa ga neće upisati dvaput.')
  })
})

describe('a drawdown nothing about which changed since the dialog opened', () => {
  const held: CarriedDraw = { id: 'mv-1', credit_id: 'line-a', moved_on: '2026-03-01', kind: 'draw', amount: '116000.00' }
  const opened = { transaction_date: '2026-03-01', amount: 1000, currency: 'EUR', exchange_rate: 117.2, eur_rate: 117.2 }
  const now = { creditId: 'line-a', date: '2026-03-01', amount: '1000', currency: 'EUR', exchangeRate: '117.2', eurRate: '117.2' }

  it('is kept exactly as it is on file', () => {
    expect(keptAsOpened(held, opened, now)).toEqual({ credit_id: 'line-a', moved_on: '2026-03-01', amount: 116000 })
    expect(keptAsOpened(held, opened, { ...now, amount: '1000.00', exchangeRate: '117.20' }))
      .toEqual({ credit_id: 'line-a', moved_on: '2026-03-01', amount: 116000 })
  })

  it('is weighed again once the line, the date, the amount or the currency changed', () => {
    expect(keptAsOpened(held, opened, { ...now, creditId: 'line-b' })).toBeNull()
    expect(keptAsOpened(held, opened, { ...now, date: '2026-03-02' })).toBeNull()
    expect(keptAsOpened(held, opened, { ...now, amount: '1000.01' })).toBeNull()
    expect(keptAsOpened(held, opened, { ...now, currency: 'RSD' })).toBeNull()
  })

  it('is weighed again once a rate the row is booked at changed, because the line moves by the booked figure', () => {
    expect(keptAsOpened(held, opened, { ...now, exchangeRate: '117.3', eurRate: '117.3' })).toBeNull()
    expect(keptAsOpened(held, { ...opened, currency: 'RSD', exchange_rate: 1 },
      { ...now, currency: 'RSD', exchangeRate: '1', eurRate: '117.5' })).toBeNull()
  })

  it('reads a rate left empty as the one the row was opened without', () => {
    expect(keptAsOpened(held, { ...opened, currency: 'RSD', exchange_rate: null },
      { ...now, currency: 'RSD', exchangeRate: '' })).not.toBeNull()
  })

  it('is nothing to keep on a row that opened without one', () => {
    expect(keptAsOpened(null, opened, now)).toBeNull()
    expect(keptAsOpened(held, null, now)).toBeNull()
  })
})
