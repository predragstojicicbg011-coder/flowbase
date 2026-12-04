import {
  availableOn, balanceOn, balanceSeries, refuseMovement, identicalMovements, revolvingLineLabel,
  refuseUnopenedLine,
  type CreditMovement,
} from './creditMovements'

const draw = (moved_on: string, amount: number | string): CreditMovement =>
  ({ moved_on, kind: 'draw', amount })
const repay = (moved_on: string, amount: number | string): CreditMovement =>
  ({ moved_on, kind: 'repay', amount })

describe('what a line owes on a day', () => {
  it('counts a draw up and a repayment down', () => {
    const m = [draw('2026-01-10', 1000), repay('2026-02-10', 300)]
    expect(balanceOn(m, '2026-01-10')).toBe(1000)
    expect(balanceOn(m, '2026-02-10')).toBe(700)
  })

  it('counts every draw and every repayment, not just the first of each', () => {
    const m = [
      draw('2026-01-01', 1000), draw('2026-01-02', 200), draw('2026-01-03', 30),
      repay('2026-01-04', 4), repay('2026-01-05', 50), repay('2026-01-06', 600),
    ]
    // 1230 - 654. A repayment counted once, or a draw counted once, misses this.
    expect(balanceOn(m, '2026-01-31')).toBe(576)
  })

  it('counts a movement dated on the day itself', () => {
    expect(balanceOn([draw('2026-03-01', 500)], '2026-03-01')).toBe(500)
    expect(balanceOn([draw('2026-01-01', 500), repay('2026-03-01', 200)], '2026-03-01')).toBe(300)
  })

  it('ignores a movement dated after the day', () => {
    const m = [draw('2026-01-01', 500), draw('2026-03-02', 70), repay('2026-03-02', 10)]
    expect(balanceOn(m, '2026-03-01')).toBe(500)
  })

  it('counts two movements on one day whichever order they arrive in', () => {
    const a = [draw('2026-04-01', 900), repay('2026-04-01', 400)]
    const b = [repay('2026-04-01', 400), draw('2026-04-01', 900)]
    expect(balanceOn(a, '2026-04-01')).toBe(500)
    expect(balanceOn(b, '2026-04-01')).toBe(500)
  })

  it('does not depend on the order the rows arrive in', () => {
    const m = [repay('2026-03-01', 200), draw('2026-02-01', 800), draw('2026-01-01', 100)]
    expect(balanceOn(m, '2026-02-15')).toBe(900)
    expect(balanceOn(m, '2026-03-01')).toBe(700)
  })

  it('reads a numeric that arrived as a string', () => {
    const m = [draw('2026-01-01', '6400000'), repay('2026-02-01', '1050.50')]
    expect(balanceOn(m, '2026-01-01')).toBe(6400000)
    expect(balanceOn(m, '2026-02-01')).toBe(6398949.5)
  })

  it('does not let a draw read as a string be glued onto the total as text', () => {
    // '100' + '200' is '100200' if anything adds before it parses.
    expect(balanceOn([draw('2026-01-01', '100'), draw('2026-01-02', '200')], '2026-01-31')).toBe(300)
  })

  it('does not accumulate float dust across fractional movements', () => {
    const m = [draw('2026-01-01', 0.1), draw('2026-01-02', 0.2), draw('2026-01-03', 0.7)]
    expect(balanceOn(m, '2026-01-31')).toBe(1)
    const k = [draw('2026-01-01', 1000.1), repay('2026-01-02', 0.2), repay('2026-01-03', 0.3)]
    expect(balanceOn(k, '2026-01-31')).toBe(999.6)
  })

  it('rounds cents to the nearest, not down: 0.29 and 1.15 are not 28 and 114 cents', () => {
    // 0.29 * 100 is 28.999999999999996 and 1.15 * 100 is 114.99999999999999.
    expect(balanceOn([draw('2026-01-01', 0.29)], '2026-01-01')).toBe(0.29)
    expect(balanceOn([draw('2026-01-01', 1.15), repay('2026-01-02', '0.57')], '2026-01-02')).toBe(0.58)
  })

  it('does not hide a negative balance that is already in the data', () => {
    // Why it is not clamped is written beside `balanceOn`.
    expect(balanceOn([repay('2026-01-01', 40)], '2026-01-02')).toBe(-40)
  })

  it('applies a negative stored amount as written, which is outside the contract', () => {
    // The column is numeric(18,2) check (amount > 0), so this cannot come from
    // the database; it states what happens if one ever does. No abs() and no
    // skipping: the amount's own sign is applied on top of the kind's, so a
    // negative draw lowers the balance and a negative repayment raises it. A
    // row like that is a fault to be seen, not repaired by guessing its sign.
    expect(balanceOn([draw('2026-01-01', 100), draw('2026-01-02', -30)], '2026-01-03')).toBe(70)
    expect(balanceOn([draw('2026-01-01', 100), repay('2026-01-02', -30)], '2026-01-03')).toBe(130)
    expect(balanceOn([draw('2026-01-01', '-0.50')], '2026-01-03')).toBe(-0.5)
  })

  it('returns zero for a line with no movements', () => {
    expect(balanceOn([], '2026-06-01')).toBe(0)
  })

  it('returns zero, not a negative, for an empty day before the first draw', () => {
    const m = [draw('2026-05-01', 1000), repay('2026-06-01', 400)]
    expect(balanceOn(m, '2026-04-30')).toBe(0)
  })

  it('returns zero when everything drawn has been repaid', () => {
    const m = [draw('2026-01-01', 250.25), repay('2026-02-01', 250.25)]
    expect(balanceOn(m, '2026-03-01')).toBe(0)
  })

  it('does not let one unreadable amount turn the whole balance into NaN', () => {
    const m = [draw('2026-01-01', 100), draw('2026-01-02', 'abc'), repay('2026-01-03', 30)]
    expect(balanceOn(m, '2026-01-31')).toBe(70)
  })

  it('does not change the list it was given', () => {
    const m = [repay('2026-03-01', 200), draw('2026-01-01', 800)]
    const copy = JSON.parse(JSON.stringify(m))
    balanceOn(m, '2026-12-31')
    balanceSeries(m, ['2026-12-31', '2026-01-01'])
    expect(m).toEqual(copy)
  })
})

describe('a series of balances', () => {
  const m = [
    draw('2026-01-10', 1000), draw('2026-02-10', 500.5),
    repay('2026-03-10', 300.25), repay('2026-03-10', 0.25),
  ]

  it('answers each date independently of the others', () => {
    expect(balanceSeries(m, ['2026-01-09', '2026-01-10', '2026-02-10', '2026-03-10', '2026-04-01']))
      .toEqual([0, 1000, 1500.5, 1200, 1200])
  })

  it('answers dates given out of order, in the order given', () => {
    expect(balanceSeries(m, ['2026-04-01', '2026-01-09', '2026-03-10', '2026-01-10']))
      .toEqual([1200, 0, 1200, 1000])
  })

  it('answers a date given twice twice', () => {
    expect(balanceSeries(m, ['2026-02-10', '2026-02-10'])).toEqual([1500.5, 1500.5])
  })

  it('is the same answer balanceOn gives, date by date', () => {
    const shuffled = [m[3], m[1], m[0], draw('2026-02-10', '99.99'), m[2]]
    const dates = ['2026-12-31', '2026-01-10', '2025-12-31', '2026-02-10', '2026-03-09', '2026-03-10', '2026-02-11']
    expect(balanceSeries(shuffled, dates)).toEqual(dates.map(d => balanceOn(shuffled, d)))
  })

  it('answers an empty list of dates with an empty list', () => {
    expect(balanceSeries(m, [])).toEqual([])
  })

  it('answers every date with zero when there are no movements', () => {
    expect(balanceSeries([], ['2026-01-01', '2026-02-01'])).toEqual([0, 0])
  })
})

describe('why a movement is refused', () => {
  const none = {}
  const owing = [draw('2026-01-01', 1000), repay('2026-02-01', 250.5)] // 749.50 from 02-01

  it('refuses a repayment larger than the balance on its own date', () => {
    expect(refuseMovement(repay('2026-02-01', 749.51), owing, none)).not.toBeNull()
    expect(refuseMovement(repay('2026-02-01', '800'), owing, none)).not.toBeNull()
  })

  it('does not round a repayment that is a cent over down into the balance', () => {
    expect(refuseMovement(repay('2026-02-01', 749.51), owing, none)).not.toBeNull()
    expect(refuseMovement(repay('2026-02-01', 749.5), owing, none)).toBeNull()
  })

  it('allows a repayment that exactly equals the balance', () => {
    expect(refuseMovement(repay('2026-02-01', 749.5), owing, none)).toBeNull()
    expect(refuseMovement(repay('2026-02-01', '749.50'), owing, none)).toBeNull()
  })

  it('allows an exact repayment of a balance built from fractions', () => {
    const e = [draw('2026-01-01', 0.1), draw('2026-01-02', 0.2)]
    expect(refuseMovement(repay('2026-01-03', 0.3), e, none)).toBeNull()
  })

  it('judges the balance net of repayments already made, not of draws alone', () => {
    const e = [draw('2026-01-01', 1000), repay('2026-01-05', 400), repay('2026-01-06', 100)]
    expect(refuseMovement(repay('2026-01-07', 500), e, none)).toBeNull()
    expect(refuseMovement(repay('2026-01-07', 500.01), e, none)).not.toBeNull()
  })

  it('judges the balance ON THE MOVEMENT DATE, not today', () => {
    const e = [draw('2026-01-01', 100), draw('2026-06-01', 5000)]
    expect(refuseMovement(repay('2026-03-01', 150), e, none)).not.toBeNull()
    expect(refuseMovement(repay('2026-06-01', 150), e, none)).toBeNull()
  })

  it('lets a draw on the same day fund a repayment', () => {
    expect(refuseMovement(repay('2026-03-01', 500), [draw('2026-03-01', 500)], none)).toBeNull()
  })

  it('refuses any repayment against a line with nothing drawn', () => {
    expect(refuseMovement(repay('2026-03-01', 1), [], none)).not.toBeNull()
  })

  it('never refuses a draw for being larger than the balance', () => {
    expect(refuseMovement(draw('2026-03-01', 9_999_999), owing, none)).toBeNull()
    expect(refuseMovement(draw('2026-03-01', 5), [], none)).toBeNull()
  })

  // A backdated repayment is judged on its own date AND on every later date a
  // movement already sits on, because it lowers all of them. Bank statements
  // are imported out of order, so this is the ordinary case, not a corner.
  describe('a repayment dated before movements that already exist', () => {
    const later = [draw('2026-01-01', 100), repay('2026-03-01', 80)] // 100 until Mar 1, then 20

    it('refuses a backdated repayment that leaves a LATER date negative', () => {
      // Feb 1 holds 100, so 50 passes there; Mar 1 would be 100 - 50 - 80 = -30.
      expect(refuseMovement(repay('2026-02-01', 50), later, none)).not.toBeNull()
    })

    it('names the later date it refused on, and the figure, not the movement\'s own date alone', () => {
      const msg = refuseMovement(repay('2026-02-01', 50), later, none)!
      expect(msg).toContain('01.03.2026')
      expect(msg).toContain('-30,00')
      expect(msg).toContain('50,00')
      expect(msg).toContain('01.02.2026')
      expect(msg).toContain('doveo bi liniju na')
      expect(msg).not.toContain('već na')
    })

    it('judges a later date that only a draw sits on, because a stored draw can be wrong', () => {
      // A negative draw is outside the contract (the column forbids it) but the
      // balance applies it as written, so it lowers the line on a draw-only
      // date. This is the case where only checking repayment dates goes blind.
      const e = [draw('2026-01-01', 100), draw('2026-03-01', -60)]
      const msg = refuseMovement(repay('2026-02-01', 50), e, none)!
      expect(msg).toContain('01.03.2026')
      expect(msg).toContain('-10,00')
      expect(refuseMovement(repay('2026-02-01', 40), e, none)).toBeNull()
    })

    // Deliberate, and fail closed: tasks that delete or re-point a movement can
    // leave a later date already below zero. A backdated repayment is not put
    // on top of that, and the message sends the owner to the stored row, not to
    // the repayment he is typing.
    describe('when a later date is ALREADY negative in what is stored', () => {
      const broken = [draw('2026-01-01', 100), repay('2026-03-01', 150)] // Mar 1: -50

      it('refuses, and says the line was already there without this repayment', () => {
        const msg = refuseMovement(repay('2026-02-01', 20), broken, none)!
        expect(msg).not.toBeNull()
        expect(msg).toContain('već na -50,00')
        expect(msg).toContain('01.03.2026')
        expect(msg).toContain('20,00')
        expect(msg).not.toContain('-70,00')
        expect(msg).not.toContain('doveo bi')
      })

      it('blames the new repayment only when it is what takes a date negative', () => {
        // Mar 1 is 20 without it and -30 with it; Apr 1 is already -480.
        const e = [draw('2026-01-01', 100), repay('2026-03-01', 80), repay('2026-04-01', 500)]
        const msg = refuseMovement(repay('2026-02-01', 50), e, none)!
        expect(msg).toContain('doveo bi liniju na -30,00 na dan 01.03.2026')
        expect(msg).not.toContain('već na')
      })

      it('blames the new repayment when it takes a date from exactly zero to negative', () => {
        const atZero = [draw('2026-01-01', 100), repay('2026-03-01', 100)]
        const msg = refuseMovement(repay('2026-02-01', 20), atZero, none)!
        expect(msg).toContain('doveo bi liniju na -20,00 na dan 01.03.2026')
        expect(msg).not.toContain('već na')
      })

      it('looks for the stored fault on the date that broke, not on the first later date', () => {
        // Feb 10 is fine (70). Mar 10 is already -60 before this repayment, and
        // an Apr 10 draw sits after it so the broken date is neither first nor last.
        const e = [draw('2026-01-01', 100), repay('2026-02-10', 10), repay('2026-03-10', 150), draw('2026-04-10', 500)]
        const msg = refuseMovement(repay('2026-02-01', 20), e, none)!
        expect(msg).toContain('već na -60,00 na dan 10.03.2026')
        expect(msg).not.toContain('10.02.2026')
        expect(msg).not.toContain('doveo bi')
      })

      it('refuses a repayment dated after the bad date too', () => {
        expect(refuseMovement(repay('2026-04-01', 1), broken, none)).not.toBeNull()
      })

      it('still allows a draw', () => {
        expect(refuseMovement(draw('2026-02-01', 20), broken, none)).toBeNull()
      })
    })

    it('judges small and fractional repayments the same way', () => {
      const small = [draw('2026-01-01', 1), repay('2026-03-01', 0.8)]
      expect(refuseMovement(repay('2026-02-01', 0.3), small, none)).toContain('-0,10')
      expect(refuseMovement(repay('2026-02-01', 0.2), small, none)).toBeNull()
      expect(refuseMovement(repay('2026-02-01', 0.01), small, none)).toBeNull()
    })

    it('allows a backdated repayment that leaves every later date at or above zero', () => {
      expect(refuseMovement(repay('2026-02-01', 20), later, none)).toBeNull()
      expect(refuseMovement(repay('2026-02-01', 10.5), later, none)).toBeNull()
    })

    it('allows one that takes a later date to exactly zero', () => {
      expect(refuseMovement(repay('2026-02-01', 20), later, none)).toBeNull()
    })

    it('refuses one cent past exactly zero on a later date', () => {
      expect(refuseMovement(repay('2026-02-01', 20.01), later, none)).not.toBeNull()
    })

    it('checks every later date, not only the first', () => {
      // Feb 1: 50, Feb 10: 30, Mar 10: -10. Only the second later date fails.
      const e = [draw('2026-01-01', 100), repay('2026-02-10', 20), repay('2026-03-10', 40)]
      const msg = refuseMovement(repay('2026-02-01', 50), e, none)!
      expect(msg).not.toBeNull()
      expect(msg).toContain('10.03.2026')
      expect(msg).toContain('-10,00')
    })

    it('reports the earliest later date that breaks however the rows arrive', () => {
      const e = [repay('2026-03-10', 30), repay('2026-02-10', 60), draw('2026-01-01', 100)]
      const msg = refuseMovement(repay('2026-02-01', 50), e, none)!
      expect(msg).toContain('10.02.2026')
      expect(msg).not.toContain('10.03.2026')
    })

    it('reports the first later date that goes negative, not a later one', () => {
      const e = [draw('2026-01-01', 100), repay('2026-02-10', 60), repay('2026-03-10', 30)]
      // Feb 10: 100 - 50 - 60 = -10, Mar 10: -40.
      const msg = refuseMovement(repay('2026-02-01', 50), e, none)!
      expect(msg).toContain('10.02.2026')
      expect(msg).toContain('-10,00')
      expect(msg).not.toContain('10.03.2026')
    })

    it('does not forgive a negative date because a later draw lifts the line again', () => {
      const e = [...later, draw('2026-04-01', 500)]
      expect(refuseMovement(repay('2026-02-01', 50), e, none)).not.toBeNull()
    })

    it('judges the end of a later day, where its draw and repayment net out', () => {
      // Mar 1: 100 - 50 - 80 + 30 = 0, whichever order the day arrives in.
      const a = [draw('2026-01-01', 100), repay('2026-03-01', 80), draw('2026-03-01', 30)]
      const b = [draw('2026-03-01', 30), repay('2026-03-01', 80), draw('2026-01-01', 100)]
      expect(refuseMovement(repay('2026-02-01', 50), a, none)).toBeNull()
      expect(refuseMovement(repay('2026-02-01', 50), b, none)).toBeNull()
      expect(refuseMovement(repay('2026-02-01', 50.01), a, none)).not.toBeNull()
    })

    it('reads later movements that came back as strings', () => {
      const e = [draw('2026-01-01', '100.00'), repay('2026-03-01', '80.00')]
      expect(refuseMovement(repay('2026-02-01', 20), e, none)).toBeNull()
      expect(refuseMovement(repay('2026-02-01', 20.01), e, none)).not.toBeNull()
    })

    it('is not blocked by a fault that sits before it, which it cannot make worse', () => {
      // A stored repayment with no draw behind it leaves Jan 1 at -10. A new
      // repayment on Feb 1 changes nothing on Jan 1, so Jan 1 is not its to judge.
      const e = [repay('2026-01-01', 10), draw('2026-01-05', 100)]
      expect(refuseMovement(repay('2026-02-01', 20), e, none)).toBeNull()
    })

    it('still judges its own date first and says so in the old words', () => {
      const msg = refuseMovement(repay('2026-02-01', 120), later, none)!
      expect(msg).toContain('120,00')
      expect(msg).toContain('100,00')
      expect(msg).toContain('01.02.2026')
      expect(msg).not.toContain('01.03.2026')
    })

    it('always allows a draw, backdated or not, whatever follows it', () => {
      expect(refuseMovement(draw('2026-02-01', 50), later, none)).toBeNull()
      expect(refuseMovement(draw('2025-12-01', 1_000_000), later, none)).toBeNull()
      expect(refuseMovement(draw('2026-06-01', 50), later, none)).toBeNull()
    })

    it('judges a repayment dated after everything exactly as before', () => {
      expect(refuseMovement(repay('2026-06-01', 20), later, none)).toBeNull()
      expect(refuseMovement(repay('2026-06-01', 20.01), later, none)).not.toBeNull()
    })

    it('does not change the list it was given', () => {
      const copy = JSON.parse(JSON.stringify(later))
      refuseMovement(repay('2026-02-01', 50), later, none)
      expect(later).toEqual(copy)
    })
  })

  it('refuses a movement before the line was drawn', () => {
    expect(refuseMovement(draw('2026-01-09', 10), [], { drawnOn: '2026-01-10' })).not.toBeNull()
    expect(refuseMovement(draw('2026-01-10', 10), [], { drawnOn: '2026-01-10' })).toBeNull()
  })

  it('refuses a movement after it matures', () => {
    expect(refuseMovement(draw('2027-10-27', 10), [], { maturity: '2027-10-26' })).not.toBeNull()
  })

  it('allows a movement on the maturity date itself', () => {
    expect(refuseMovement(draw('2027-10-26', 10), [], { maturity: '2027-10-26' })).toBeNull()
    expect(refuseMovement(draw('2027-10-25', 10), [], { maturity: '2027-10-26' })).toBeNull()
  })

  it('refuses a movement dated after today, and allows one dated today', () => {
    // The mirror column is the net of ALL movements, so a future-dated one
    // would make `principal_amount` disagree with `balanceOn(today)`.
    expect(refuseMovement(draw('2026-11-06', 10), [], { today: '2026-11-05' })).not.toBeNull()
    expect(refuseMovement(draw('2026-11-05', 10), [], { today: '2026-11-05' })).toBeNull()
    expect(refuseMovement(draw('2026-11-04', 10), [], { today: '2026-11-05' })).toBeNull()
  })

  it('refuses a future repayment before it asks what the line owes', () => {
    const owing = [draw('2026-01-01', 100)]
    const why = refuseMovement(repay('2027-01-01', 10), owing, { today: '2026-11-05' })!
    expect(why).toContain('01.01.2027')
    expect(why).toContain('05.11.2026')
    // Read at 00:30 in Belgrade, "2026-11-05 is after today, 2026-11-04" looks
    // like a bug unless it says whose clock it is.
    expect(why).toContain('UTC')
  })

  it('applies the today bound on its own, and constrains nothing when it is absent', () => {
    expect(refuseMovement(draw('2030-01-01', 10), [], { today: null })).toBeNull()
    expect(refuseMovement(draw('2030-01-01', 10), [], {})).toBeNull()
    expect(refuseMovement(draw('2026-06-01', 10), [], { drawnOn: '2026-01-01', maturity: '2027-01-01', today: '2026-11-05' })).toBeNull()
  })

  it('applies each bound on its own, when only that one is recorded', () => {
    expect(refuseMovement(draw('2026-01-01', 10), [], { drawnOn: '2026-06-01', maturity: null })).not.toBeNull()
    expect(refuseMovement(draw('2030-01-01', 10), [], { drawnOn: null, maturity: '2027-01-01' })).not.toBeNull()
    expect(refuseMovement(draw('2026-06-01', 10), [], { drawnOn: '2026-01-01', maturity: '2027-01-01' })).toBeNull()
  })

  it('refuses an amount of zero, a negative amount and a NaN', () => {
    expect(refuseMovement(draw('2026-03-01', 0), owing, none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01', -5), owing, none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01', NaN), owing, none)).not.toBeNull()
    expect(refuseMovement(repay('2026-03-01', -5), owing, none)).not.toBeNull()
    expect(refuseMovement(repay('2026-03-01', 0), owing, none)).not.toBeNull()
  })

  it('refuses an infinite amount, and text that is not a number', () => {
    expect(refuseMovement(draw('2026-03-01', Infinity), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01', 'abc'), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01', ''), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01', '  '), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01', '-5'), [], none)).not.toBeNull()
  })

  it('accepts a positive amount that arrived as a string', () => {
    expect(refuseMovement(draw('2026-03-01', '1050.50'), [], none)).toBeNull()
  })

  it('refuses an amount that rounds to nothing', () => {
    expect(refuseMovement(draw('2026-03-01', 0.004), [], none)).not.toBeNull()
  })

  it('refuses a date that is not a date', () => {
    expect(refuseMovement(draw('', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('01/03/2026', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-3-1', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-3-01', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-1', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('x2026-03-01', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01x', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01T10:00:00Z', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw(' 2026-03-01', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01 ', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01\n', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('202-03-01', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('26-03-01', 10), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01', 10), [], none)).toBeNull()
  })

  it('shows the date it could not read', () => {
    expect(refuseMovement(draw('01/03/2026', 10), [], none)).toContain('01/03/2026')
  })

  it('allows the smallest amount there is, one cent', () => {
    expect(refuseMovement(draw('2026-03-01', 0.01), [], none)).toBeNull()
    expect(refuseMovement(draw('2026-03-01', '0.01'), [], none)).toBeNull()
  })

  it('judges a repayment to the cent, the way the balance is counted', () => {
    // 749.504 is 749.50 once rounded to cents, exactly what the line owes.
    expect(refuseMovement(repay('2026-02-01', 749.504), owing, none)).toBeNull()
    // 749.506 is 749.51: the balance would count it as 74951 cents and read
    // -0.01. Rounding it DOWN here lets it through and prints a negative debt.
    expect(refuseMovement(repay('2026-02-01', 749.506), owing, none)).not.toBeNull()
    expect(refuseMovement(repay('2026-02-01', '749.505'), owing, none)).not.toBeNull()
    expect(balanceOn([...owing, repay('2026-02-01', 749.506)], '2026-02-01')).toBe(-0.01)
    // 0.1 + 0.2 is 0.30000000000000004; it must not read as over 0.3.
    const e = [draw('2026-01-01', 0.3)]
    expect(refuseMovement(repay('2026-01-02', 0.1 + 0.2), e, none)).toBeNull()
  })

  it('judges a repayment against existing movements that came back as strings, as they do from Postgres', () => {
    const fromDb = [draw('2026-01-01', '1000.00'), repay('2026-01-05', '400.00'), draw('2026-01-06', '50.25')]
    expect(refuseMovement(repay('2026-01-07', 650.25), fromDb, none)).toBeNull()
    expect(refuseMovement(repay('2026-01-07', 650.26), fromDb, none)).not.toBeNull()
  })

  it('applies the date bounds to a line that already has movements', () => {
    const e = [draw('2026-01-10', 100), repay('2026-01-20', 10)]
    expect(refuseMovement(draw('2026-01-09', 5), e, { drawnOn: '2026-01-10' })).not.toBeNull()
    expect(refuseMovement(draw('2026-01-10', 5), e, { drawnOn: '2026-01-10' })).toBeNull()
    expect(refuseMovement(draw('2026-02-01', 5), e, { maturity: '2026-01-31' })).not.toBeNull()
    expect(refuseMovement(draw('2026-01-31', 5), e, { maturity: '2026-01-31' })).toBeNull()
  })

  it('refuses text that only starts with a number, or is written with separators', () => {
    expect(refuseMovement(draw('2026-03-01', '12abc'), [], none)).not.toBeNull()
    expect(refuseMovement(draw('2026-03-01', '1,050.50'), [], none)).not.toBeNull()
  })

  it('refuses blank text as an amount', () => {
    expect(refuseMovement(draw('2026-03-01', ''), [], none)).not.toBeNull()
    expect(refuseMovement(repay('2026-03-01', ' '), [draw('2026-01-01', 5)], none)).not.toBeNull()
  })

  it('allows a movement on a line with no dates recorded at all', () => {
    expect(refuseMovement(draw('1999-01-01', 10), [], { drawnOn: null, maturity: null })).toBeNull()
    expect(refuseMovement(draw('2099-01-01', 10), [], { drawnOn: undefined, maturity: undefined })).toBeNull()
    expect(refuseMovement(draw('2099-01-01', 10), [], {})).toBeNull()
    expect(refuseMovement(draw('2099-01-01', 10), [], { drawnOn: '', maturity: '' })).toBeNull()
  })

  it('allows a valid movement and says nothing', () => {
    expect(refuseMovement(repay('2026-02-15', 100), owing, { drawnOn: '2026-01-01', maturity: '2027-01-01' })).toBeNull()
  })

  it('names the figure it refused, so the message can be read', () => {
    const over = refuseMovement(repay('2026-02-01', 800), owing, none)!
    expect(over).toContain('800,00')
    expect(over).toContain('749,50')
    expect(over).toContain('01.02.2026')

    const early = refuseMovement(draw('2026-01-09', 10), [], { drawnOn: '2026-01-10' })!
    expect(early).toContain('09.01.2026')
    expect(early).toContain('10.01.2026')

    const late = refuseMovement(draw('2027-10-27', 10), [], { maturity: '2027-10-26' })!
    expect(late).toContain('27.10.2027')
    expect(late).toContain('26.10.2027')

    expect(refuseMovement(draw('2026-03-01', -5), [], none)).toContain('-5')
    expect(refuseMovement(draw('2026-03-01', 'abc'), [], none)).toContain('abc')
  })
})

describe('a movement that is already on file', () => {
  const on = [
    { id: 'a', moved_on: '2026-03-01', kind: 'repay', amount: '250.00' } as CreditMovement,
    { id: 'b', moved_on: '2026-03-01', kind: 'draw', amount: 250 } as CreditMovement,
    { id: 'c', moved_on: '2026-03-02', kind: 'repay', amount: 250 } as CreditMovement,
    { id: 'd', moved_on: '2026-03-01', kind: 'repay', amount: 251 } as CreditMovement,
  ]

  it('is the same date, kind and amount', () => {
    expect(identicalMovements(repay('2026-03-01', 250), on).map(m => m.id)).toEqual(['a'])
  })

  it('matches an amount held as text against one typed as a number', () => {
    expect(identicalMovements(repay('2026-03-01', '250'), on).map(m => m.id)).toEqual(['a'])
  })

  it('compares to the cent, as the balance does', () => {
    expect(identicalMovements(repay('2026-03-01', 250.004), on).map(m => m.id)).toEqual(['a'])
    expect(identicalMovements(repay('2026-03-01', 250.01), on)).toEqual([])
  })

  it('is not another kind, another day or another amount', () => {
    expect(identicalMovements(draw('2026-03-01', 251), on)).toEqual([])
    expect(identicalMovements(repay('2026-03-03', 250), on)).toEqual([])
  })

  it('reports every twin, so the owner can see it is already twice', () => {
    const twice = [...on, { id: 'e', moved_on: '2026-03-01', kind: 'repay', amount: 250 } as CreditMovement]
    expect(identicalMovements(repay('2026-03-01', 250), twice).map(m => m.id)).toEqual(['a', 'e'])
  })

  it('finds nothing in an empty ledger', () => {
    expect(identicalMovements(repay('2026-03-01', 250), [])).toEqual([])
  })
})

describe('a revolving line under its limit', () => {
  const bounds = { limit: 1000, name: 'Revolving A', currency: 'EUR' }
  const drawn = [draw('2026-01-01', 600)]

  // The sentence is the database's, word for word (20261204110000): the same
  // refusal whichever of the two says it first.
  it('accepts a draw up to the limit and refuses a cent over, naming what is available', () => {
    expect(refuseMovement(draw('2026-02-01', 400), drawn, bounds)).toBeNull()
    expect(refuseMovement(draw('2026-02-01', 400.01), drawn, bounds)).toBe(
      'Povlačenje od 400,01 EUR dovelo bi liniju Revolving A na 1.000,01 EUR na dan 01.02.2026, '
      + 'preko limita od 1.000,00 EUR (raspoloživo: 400,00 EUR).')
  })

  it('leaves the currency out when it is not given, and names no line when there is no name', () => {
    expect(refuseMovement(draw('2026-02-01', 500), drawn, { limit: 1000 })).toBe(
      'Povlačenje od 500,00 dovelo bi liniju na 1.100,00 na dan 01.02.2026, '
      + 'preko limita od 1.000,00 (raspoloživo: 400,00).')
  })

  it('names the later date a backdated draw pushes over the limit', () => {
    // Fits on its own date (600 + 300), breaks 03-01 where 500 more is drawn.
    const existing = [draw('2026-01-01', 600), draw('2026-03-01', 100)]
    expect(refuseMovement(draw('2026-02-01', 300), existing, { ...bounds, limit: 1000 }))
      .toBeNull()
    const tight = [draw('2026-01-01', 600), draw('2026-03-01', 200)]
    expect(refuseMovement(draw('2026-02-01', 300), tight, bounds)).toBe(
      'Povlačenje od 300,00 EUR dovelo bi liniju Revolving A na 1.100,00 EUR na dan 01.03.2026, '
      + 'preko limita od 1.000,00 EUR (raspoloživo: 200,00 EUR).')
  })

  it('prints a negative available on a line whose limit was lowered below what it owes', () => {
    const over = [draw('2026-01-01', 1400)]
    expect(refuseMovement(draw('2026-02-01', 10), over, bounds)).toBe(
      'Povlačenje od 10,00 EUR dovelo bi liniju Revolving A na 1.410,00 EUR na dan 01.02.2026, '
      + 'preko limita od 1.000,00 EUR (raspoloživo: -400,00 EUR).')
  })

  it('constrains nothing without a limit', () => {
    expect(refuseMovement(draw('2026-02-01', 1e9), drawn, { limit: null })).toBeNull()
    expect(refuseMovement(draw('2026-02-01', 1e9), drawn, {})).toBeNull()
  })

  it('lets a repayment through on a line that is over its limit', () => {
    const over = [draw('2026-01-01', 1200)]
    expect(refuseMovement(repay('2026-02-01', 100), over, bounds)).toBeNull()
  })

  it('says what is available, and goes negative when over', () => {
    expect(availableOn(drawn, null, '2026-02-01')).toBeNull()
    expect(availableOn(drawn, undefined, '2026-02-01')).toBeNull()
    expect(availableOn(drawn, 1000, '2026-02-01')).toBe(400)
    expect(availableOn([draw('2026-01-01', 1050)], 1000, '2026-02-01')).toBe(-50)
  })
})

describe('a revolving line as a list shows it', () => {
  const line = { name: 'Revolving A', bank: 'Banka Primer', currency: 'EUR', credit_limit: 1000 as number | string | null }
  const m = [draw('2026-01-01', 600), repay('2026-03-01', 100)]

  it('says what can still be drawn on the day asked about', () => {
    expect(revolvingLineLabel(line, m, '2026-02-01')).toBe('Revolving A — Banka Primer · raspoloživo 400,00 EUR')
    expect(revolvingLineLabel(line, m, '2026-03-01')).toBe('Revolving A — Banka Primer · raspoloživo 500,00 EUR')
  })

  it('says there is no limit when there is none', () => {
    expect(revolvingLineLabel({ ...line, credit_limit: null }, m, '2026-02-01'))
      .toBe('Revolving A — Banka Primer · bez limita')
    expect(revolvingLineLabel({ ...line, credit_limit: undefined }, m, '2026-02-01'))
      .toBe('Revolving A — Banka Primer · bez limita')
  })

  it('reads a limit that arrived as a string, in the line\'s own currency', () => {
    expect(revolvingLineLabel({ ...line, credit_limit: '2500.00', currency: 'RSD' }, m, '2026-02-01'))
      .toBe('Revolving A — Banka Primer · raspoloživo 1.900,00 RSD')
  })

  it('prints a negative for a line already over its limit, and zero as a figure', () => {
    expect(revolvingLineLabel({ ...line, credit_limit: 500 }, m, '2026-02-01'))
      .toBe('Revolving A — Banka Primer · raspoloživo -100,00 EUR')
    expect(revolvingLineLabel({ ...line, credit_limit: 600 }, m, '2026-02-01'))
      .toBe('Revolving A — Banka Primer · raspoloživo 0,00 EUR')
  })
})

// ── Every refusal reaches the owner, so every refusal is Serbian ────────────
//
// One of each, against the words Mintflow used. A sentence that slipped
// through untranslated would carry one of these.
describe('the refusals speak Serbian', () => {
  const english = /\b(the|is|would|before|after|repayment|drawdown|amount|date|line|owes|limit|available)\b/i
  const owing = [draw('2026-01-01', 100), repay('2026-03-01', 80)]
  const broken = [draw('2026-01-01', 100), repay('2026-03-01', 150)]

  it.each([
    ['an amount that is not a number', () => refuseMovement(draw('2026-03-01', 'abc'), [], {})],
    ['a date that is not a date', () => refuseMovement(draw('01/03/2026', 10), [], {})],
    ['a date before the draw', () => refuseMovement(draw('2026-01-09', 10), [], { drawnOn: '2026-01-10' })],
    ['a date after maturity', () => refuseMovement(draw('2027-10-27', 10), [], { maturity: '2027-10-26' })],
    ['a date after today', () => refuseMovement(draw('2026-11-06', 10), [], { today: '2026-11-05' })],
    ['a repayment over the balance', () => refuseMovement(repay('2026-02-01', 120), owing, {})],
    ['a backdated repayment', () => refuseMovement(repay('2026-02-01', 50), owing, {})],
    ['a line already below zero', () => refuseMovement(repay('2026-02-01', 20), broken, {})],
    ['a draw over the limit', () => refuseMovement(draw('2026-02-01', 50), owing, { limit: 100, name: 'Revolving A', currency: 'EUR' })],
  ])('%s', (_label, refuse) => {
    const why = refuse()
    expect(why).not.toBeNull()
    expect(why).not.toMatch(english)
  })
})

// ── A line that owes a principal and has no movement (final review I2) ──────
describe('a line whose principal has no movement behind it', () => {
  it('is refused by name, with the principal in its own currency', () => {
    expect(refuseUnopenedLine({ name: 'Revolving A', currency: 'EUR', principal_amount: '7777.00' }, []))
      .toBe('Linija Revolving A ima glavnicu od 7.777,00 EUR, a nijedno kretanje. '
        + 'Otvorite je u Kreditima i sačuvajte, pa će početno povlačenje biti upisano.')
  })

  it('is not refused once the ledger holds anything', () => {
    expect(refuseUnopenedLine({ name: 'Revolving A', currency: 'RSD', principal_amount: 100 },
      [draw('2026-01-01', 100)])).toBeNull()
  })

  it('is not refused at a principal of nothing, which is a line opened from a statement', () => {
    expect(refuseUnopenedLine({ name: 'Revolving A', currency: 'RSD', principal_amount: 0 }, [])).toBeNull()
    expect(refuseUnopenedLine({ name: 'Revolving A', currency: 'RSD', principal_amount: null }, [])).toBeNull()
    expect(refuseUnopenedLine({ name: 'Revolving A', currency: 'RSD', principal_amount: '0.004' }, [])).toBeNull()
  })
})
