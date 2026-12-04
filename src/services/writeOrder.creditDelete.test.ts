import {
  deleteConfirmText, confirmDeleteText, deletedMovementsNotice, ROW_MOVEMENTS_UNKNOWN, type SupabaseLike,
} from './writeOrder'

// ── The question before one transaction is deleted ─────────────────────────
//
// Since 20261125090000 a statement stamps the instalment it paid with the
// bank line, so deleting that line alone reopens the instalment, while the
// principal and interest legs it posted stay in the P&L. The question says so,
// in Serbian that agrees with how many instalments and legs there are.

const bankLine = { id: 't-line', type: 'credit_payment', pl_impact: false }
const leg = { id: 't-leg', type: 'credit_payment', pl_impact: true }
const expense = { id: 't-x', type: 'direct', pl_impact: true }

describe('deleteConfirmText', () => {
  it('one instalment, two legs', () => {
    expect(deleteConfirmText(bankLine, 1, 2)).toBe([
      'Obrisati ovu transakciju?',
      '',
      'To je stavka izvoda kojom je plaćen kredit; platila je 1 ratu kredita.',
      'Brisanje ponovo otvara ratu, ali redovi glavnice i kamate koje je proknjižila (2 reda) ostaju u P&L-u. '
        + 'Obrišite i te redove, ili umesto toga obrišite ceo izvod — inače će rata biti proknjižena '
        + 'dvaput kada se ponovo plati.',
    ].join('\n'))
  })

  it('an interest-only instalment: one leg', () => {
    expect(deleteConfirmText(bankLine, 1, 1).split('\n')[3]).toBe(
      'Brisanje ponovo otvara ratu, ali red glavnice ili kamate koji je proknjižila ostaje u P&L-u. '
      + 'Obrišite i taj red, ili umesto toga obrišite ceo izvod — inače će rata biti proknjižena '
      + 'dvaput kada se ponovo plati.')
  })

  it('three instalments, five legs', () => {
    const t = deleteConfirmText(bankLine, 3, 5)
    expect(t).toContain('platila je 3 rate kredita.')
    expect(t).toContain('Brisanje ponovo otvara te rate, ali redovi glavnice i kamate koje je proknjižila (5 redova) ostaju u P&L-u.')
    expect(t).toContain('inače će rate biti proknjižene dvaput kada se ponovo plate.')
  })

  it('five instalments read "5 rata kredita"', () => {
    expect(deleteConfirmText(bankLine, 5, 10)).toContain('platila je 5 rata kredita.')
  })

  it('legs that cannot be counted are named without a number', () => {
    expect(deleteConfirmText(bankLine, 1, null)).toContain(
      'ali redovi glavnice i kamate koje je proknjižila ostaju u P&L-u. Obrišite i njih,')
  })

  it('no legs left: only the reopening is said', () => {
    expect(deleteConfirmText(bankLine, 1, 0).split('\n')[3]).toBe('Brisanje ponovo otvara ratu.')
  })

  it('warns anyway when the instalment count could not be read', () => {
    expect(deleteConfirmText(bankLine, null, 2))
      .toContain('To je stavka izvoda kojom je plaćen kredit i možda je platila ratu kredita.')
  })

  it('asks the plain question for a leg, an ordinary row, and a bank line that settled nothing', () => {
    expect(deleteConfirmText(leg, 1, 2)).toBe('Obrisati ovu transakciju?')
    expect(deleteConfirmText(expense, 1, 2)).toBe('Obrisati ovu transakciju?')
    expect(deleteConfirmText(bankLine, 0, 2)).toBe('Obrisati ovu transakciju?')
  })
})

// ── Asking the database ─────────────────────────────────────────────────────

interface Answers {
  instalments: { count: number | null; error: any } | 'throws'
  line?: { data: any; error: any }
  family?: { data: any; error: any }
  movements?: { data: any; error: any } | 'throws'
}

/** A client that answers the three reads and records every filter. */
const fake = (a: Answers) => {
  const asked: string[] = []
  const client: SupabaseLike = {
    rpc: async () => ({ data: null, error: null }),
    from: (table: string) => {
      const filters: string[] = []
      const c: any = {}
      c.select = () => c
      c.eq = (col: string, v: unknown) => { filters.push(`${col}=${v}`); return c }
      c.is = (col: string, v: unknown) => { filters.push(`${col} is ${v}`); return c }
      c.single = () => { asked.push(`${table} one ${filters.join(',')}`); return Promise.resolve(a.line ?? { data: null, error: null }) }
      c.then = (ok: any, bad: any) => {
        asked.push(`${table} ${filters.join(',')}`)
        if (table === 'credit_movements') {
          return a.movements === 'throws'
            ? Promise.reject(new Error('Failed to fetch')).then(ok, bad)
            : Promise.resolve(a.movements ?? { data: [], error: null }).then(ok, bad)
        }
        if (table === 'credit_installments') {
          return a.instalments === 'throws'
            ? Promise.reject(new Error('Failed to fetch')).then(ok, bad)
            : Promise.resolve(a.instalments).then(ok, bad)
        }
        return Promise.resolve(a.family ?? { data: [], error: null }).then(ok, bad)
      }
      return c
    },
  }
  return { client, asked }
}

const LINE = { import_batch_id: 'b-1', transaction_date: '2026-10-13', bank_id: 'bank-1', partner_id: null }

describe('confirmDeleteText', () => {
  it('counts the instalments and the legs beside the bank line', async () => {
    const { client, asked } = fake({
      instalments: { count: 1, error: null },
      line: { data: LINE, error: null },
      family: { data: [{ id: 't-line', pl_impact: false }, { id: 'p', pl_impact: true }, { id: 'i', pl_impact: true }], error: null },
    })
    const t = await confirmDeleteText(client, bankLine)
    expect(t).toContain('platila je 1 ratu kredita.')
    expect(t).toContain('(2 reda) ostaju u P&L-u')
    expect(asked).toEqual([
      'credit_movements transaction_id=t-line',
      'credit_installments transaction_id=t-line',
      'transactions one id=t-line',
      'transactions import_batch_id=b-1,transaction_date=2026-10-13,type=credit_payment,deleted_at is null,bank_id=bank-1,partner_id is null',
    ])
  })

  it('leaves the number out when two bank lines share the batch, day, bank and partner', async () => {
    const { client } = fake({
      instalments: { count: 1, error: null },
      line: { data: LINE, error: null },
      family: { data: [{ pl_impact: false }, { pl_impact: false }, { pl_impact: true }, { pl_impact: true }], error: null },
    })
    expect(await confirmDeleteText(client, bankLine)).toContain('Obrišite i njih,')
  })

  it('leaves the number out for a line with no batch', async () => {
    const { client } = fake({ instalments: { count: 1, error: null }, line: { data: { ...LINE, import_batch_id: null }, error: null } })
    expect(await confirmDeleteText(client, bankLine)).toContain('Obrišite i njih,')
  })

  it('asks only for movements on a leg or any other row, and no legs when nothing was settled', async () => {
    // A leg is asked too (Ruling R15): a repayment typed in fresh points at it.
    const other = fake({ instalments: { count: 2, error: null } })
    expect(await confirmDeleteText(other.client, leg)).toBe('Obrisati ovu transakciju?')
    expect(other.asked).toEqual(['credit_movements transaction_id=t-leg'])
    expect(await confirmDeleteText(other.client, expense)).toBe('Obrisati ovu transakciju?')
    expect(other.asked).toEqual(['credit_movements transaction_id=t-leg', 'credit_movements transaction_id=t-x'])
    const none = fake({ instalments: { count: 0, error: null } })
    expect(await confirmDeleteText(none.client, bankLine)).toBe('Obrisati ovu transakciju?')
    expect(none.asked).toEqual(['credit_movements transaction_id=t-line', 'credit_installments transaction_id=t-line'])
  })

  it('warns when the instalment read fails or throws', async () => {
    expect(await confirmDeleteText(fake({ instalments: { count: null, error: { message: 'x' } } }).client, bankLine))
      .toContain('možda je platila ratu kredita')
    expect(await confirmDeleteText(fake({ instalments: 'throws' }).client, bankLine))
      .toContain('možda je platila ratu kredita')
  })
})

// ── A movement on a revolving line (Mintflow 3122e03 + 555e321) ────────────
//
// `delete_transaction_cascade` deletes the movement the row carries, and the
// line's balance moves back by its amount. The question names the line and
// which way, before anything is touched; a read that failed is said.

const LINE_NAME = 'Linija Primer'
const repayOn = (amount: number) => ({ kind: 'repay', amount, credits: { name: LINE_NAME, currency: 'RSD' } })

describe('the question names the revolving line a delete moves', () => {
  it('a repayment: the line owes it again, and the principal row stays in the P&L', async () => {
    const { client } = fake({ instalments: { count: 0, error: null }, movements: { data: [repayOn(1500000)], error: null } })
    const t = await confirmDeleteText(client, bankLine)
    expect(t.split('\n')[0]).toBe('Obrisati ovu transakciju?')
    expect(t).toContain(`Ova stavka je upisala povraćaj glavnice od 1.500.000,00 RSD na liniji „${LINE_NAME}“.`)
    expect(t).toContain('dug linije raste za 1.500.000,00 RSD — linija ponovo duguje taj iznos.')
    expect(t).toContain('Red glavnice koji je proknjižen uz povraćaj ostaje u P&L-u')
    expect(t).toContain('„Napravi plan otplate“')
  })

  it('a principal leg that carries a repayment typed in fresh: the line owes it again, and nothing else stays', async () => {
    // Final review I3 / Ruling R15: the movement points at this leg, so the
    // delete removes it. Telling him the principal row "stays in the P&L" and
    // to delete it too would be about the row he is deleting.
    const { client } = fake({ instalments: { count: 0, error: null }, movements: { data: [repayOn(1500000)], error: null } })
    const t = await confirmDeleteText(client, leg)
    expect(t.split('\n')[0]).toBe('Obrisati ovu transakciju?')
    expect(t).toContain(`Ova stavka je red glavnice povraćaja od 1.500.000,00 RSD na liniji „${LINE_NAME}“, `
      + 'i povraćaj je upisan uz nju. Brisanje uklanja i to kretanje, pa dug linije raste za 1.500.000,00 RSD '
      + '— linija ponovo duguje taj iznos.')
    expect(t).not.toContain('ostaje u P&L-u')
    expect(t).toContain('„Napravi plan otplate“')
  })

  it('a drawdown on its revenue row: the line no longer owes it', async () => {
    const { client } = fake({ instalments: { count: 0, error: null },
      movements: { data: [{ kind: 'draw', amount: 2000, credits: { name: LINE_NAME, currency: 'EUR' } }], error: null } })
    const t = await confirmDeleteText(client, expense)
    expect(t).toContain(`Ova stavka je upisala povlačenje od 2.000,00 EUR sa linije „${LINE_NAME}“.`)
    expect(t).toContain('dug linije pada za 2.000,00 EUR — linija više ne duguje taj iznos.')
    expect(t).not.toContain('Red glavnice')
  })

  it('beside a settled instalment, both are said', async () => {
    const { client } = fake({
      instalments: { count: 1, error: null },
      line: { data: LINE, error: null },
      family: { data: [{ id: 't-line', pl_impact: false }, { id: 'i', pl_impact: true }], error: null },
      movements: { data: [repayOn(1000)], error: null },
    })
    const t = await confirmDeleteText(client, bankLine)
    expect(t).toContain('platila je 1 ratu kredita.')
    expect(t).toContain(`na liniji „${LINE_NAME}“`)
  })

  it('an unreadable answer is said, never a plain question', async () => {
    for (const movements of [{ data: null, error: { message: 'x' } }, 'throws' as const]) {
      const t = await confirmDeleteText(fake({ instalments: { count: 0, error: null }, movements }).client, expense)
      expect(t).not.toBe('Obrisati ovu transakciju?')
      expect(t).toContain(ROW_MOVEMENTS_UNKNOWN)
    }
  })

  it('says the movements a delete removed afterwards, and nothing when there were none', () => {
    expect(deletedMovementsNotice(0)).toBeNull()
    const n = deletedMovementsNotice(1) as string
    expect(n).toContain('Uklonjeno povlačenja i povraćaja glavnice sa revolving linija: 1.')
    expect(n).toContain('„Napravi plan otplate“')
  })
})
