import {
  parseRegisterPage, companyFromRows, registerSearchUrl, registerAccount, queryFromBody, readRegister,
  lookupCompany, notFoundMessage, RegisterHttpError, REGISTER_REQUEST_GAP_MS,
} from '../../supabase/functions/lookup-pib/nbsRegister'

// The NBS account register (Jedinstveni registar računa), read by the
// lookup-pib function: one row per account, the company repeated on each.
// The page below has the register's markup with a made-up company.

const row = (o: { name: string; address: string; bank: string; account: string; status: string; opened: string; blockable?: string }) => `
  <tr>
    <td data-title="Назив корисника рачуна"><div><a href="/x"><b>${o.name}</b></a></div></td>
    <td data-title="Матични број"><div><b> <a href="/y">12345678</a></b></div></td>
    <td data-title="Порески број">100000001    </td>
    <td data-title="Адреса">${o.address}</td>
    <td data-title="Место">NOVI SAD</td>
    <td data-title="Општина">Novi Sad-grad</td>
    <td data-title="Делатност">Trgovina na veliko</td>
    <td data-title="Банка">${o.bank}</td>
    <td></td>
    <td data-title="Рачун"><div><b>${o.account}</b></div></td>
    <td></td>
    <td data-title="Статус"><div style="color:darkgreen"><b> ${o.status}</b></div></td>
    <td data-title="Подлеже/не подлеже блокади"><div> ${o.blockable ?? 'Подлеже блокади'} </div></td>
    <td data-title="Датум отварања"><div> ${o.opened} </div></td>
  </tr>`

const page = (rows: string[], total: number) => `<html><body><main>
  <table><thead><tr><th>Назив корисника рачуна</th></tr></thead><tbody>${rows.join('')}</tbody></table>
  <div>Укупан број резултата: ${total}</div></main></body></html>`

const OLD = { name: 'PRIMER DOO ZA TRGOVINU NOVI SAD', address: 'BULEVAR 1', bank: 'OTP Banka Srbija a.d. Novi Sad', account: '325-9500600000001-11', status: 'Укључен', opened: '29.7.2003.' }
const NEW = { name: 'PRIMER DOO NOVI SAD', address: 'BULEVAR OSLOBOĐENJA 1', bank: 'Banca Intesa A.D.- Beograd', account: '160-0000000000002-22', status: 'Укључен', opened: '3.2.2026.' }
const SHUT = { name: 'PRIMER DOO NOVI SAD', address: 'BULEVAR 1', bank: 'Addiko Bank AD Beograd', account: '165-0000000000003-33', status: 'Угашен', opened: '1.1.2010.' }

describe('a page of the NBS account register', () => {
  it('reads each account row and the total', () => {
    const r = parseRegisterPage(page([row(OLD), row(NEW)], 2))
    expect(r.total).toBe(2)
    expect(r.rows[0]).toEqual({
      name: 'PRIMER DOO ZA TRGOVINU NOVI SAD', mb: '12345678', pib: '100000001', address: 'BULEVAR 1', city: 'NOVI SAD',
      municipality: 'Novi Sad-grad', activity: 'Trgovina na veliko', bankName: 'OTP Banka Srbija a.d. Novi Sad',
      account: '325-9500600000001-11', status: 'Укључен', blockable: 'Подлеже блокади', opened: '2003-07-29',
    })
  })

  it('reads the column names the register writes as character references', () => {
    const encoded = page([row(OLD)], 1).replace(/data-title="([^"]*)"/g, (_m, t: string) =>
      `data-title="${[...t].map(c => (c.charCodeAt(0) > 127 ? `&#x${c.charCodeAt(0).toString(16).toUpperCase()};` : c)).join('')}"`)
    expect(encoded).toContain('&#x41C;')
    expect(parseRegisterPage(encoded).rows[0]).toMatchObject({ mb: '12345678', account: '325-9500600000001-11', opened: '2003-07-29' })
  })

  it('a page with no results gives none', () => {
    expect(parseRegisterPage('<html><main>Нема резултата</main></html>')).toEqual({ rows: [], total: 0 })
  })
})

describe('the company the rows describe', () => {
  it('is named as on its newest account, with every open account and its bank', () => {
    const c = companyFromRows(parseRegisterPage(page([row(OLD), row(NEW), row(SHUT)], 3)).rows)
    expect(c).toMatchObject({ name: 'PRIMER DOO NOVI SAD', mb: '12345678', pib: '100000001', address: 'BULEVAR OSLOBOĐENJA 1', city: 'NOVI SAD' })
    expect(c?.accounts).toEqual([
      { account: '160-0000000000002-22', bankName: 'Banca Intesa A.D.- Beograd', opened: '2026-02-03', dedicated: false },
      { account: '325-9500600000001-11', bankName: 'OTP Banka Srbija a.d. Novi Sad', opened: '2003-07-29', dedicated: false },
    ])
  })

  it('marks an account that is not subject to blocking as dedicated', () => {
    const ded = { ...OLD, account: '105-0000000000001-11', blockable: 'Не подлеже блокади' }
    const c = companyFromRows(parseRegisterPage(page([row(NEW), row(ded)], 2)).rows)
    expect(c?.accounts.map(a => [a.account, a.dedicated])).toEqual([
      ['160-0000000000002-22', false], ['105-0000000000001-11', true],
    ])
  })

  it('no rows is no company', () => {
    expect(companyFromRows([])).toBeNull()
  })
})

describe('the search address', () => {
  it('asks for the dinar accounts of one registration number, a page at a time', () => {
    const u = new URL(registerSearchUrl({ mb: '12345678' }, 2))
    expect(u.origin + u.pathname).toBe('https://webappcenter.nbs.rs/PnWebApp/CompanyAccount/CompanyAccountResident')
    expect(u.searchParams.get('CompanyNationalCode')).toBe('12345678')
    expect(u.searchParams.get('isSearchExecuted')).toBe('true')
    expect(u.searchParams.get('TypeID')).toBe('1')
    expect(u.searchParams.get('Pagging.CurrentPage')).toBe('2')
    expect(u.searchParams.has('CompanyTaxCode')).toBe(false)
    expect(u.searchParams.has('BankCode')).toBe(false)
  })

  it('asks by PIB in the form field the register names for it', () => {
    const u = new URL(registerSearchUrl({ pib: '100000001' }))
    expect(u.searchParams.get('CompanyTaxCode')).toBe('100000001')
    expect(u.searchParams.has('CompanyNationalCode')).toBe(false)
    expect(u.searchParams.get('Pagging.CurrentPage')).toBe('1')
  })

  it('asks by account in its three parts, the middle one with its zeros', () => {
    const u = new URL(registerSearchUrl({ account: '160-0000000123401-25' }))
    expect(u.searchParams.get('BankCode')).toBe('160')
    expect(u.searchParams.get('AccountNumber')).toBe('0000000123401')
    expect(u.searchParams.get('ControlNumber')).toBe('25')
    expect(u.searchParams.has('CompanyNationalCode')).toBe(false)
    expect(u.searchParams.get('TypeID')).toBe('1')
  })
})

describe('an account as the register writes it', () => {
  it.each([
    ['160-0000000123401-25', '160-0000000123401-25'],
    ['160-123401-25', '160-0000000123401-25'],
    ['160000000012340125', '160-0000000123401-25'],
    ['16012340125', '160-0000000123401-25'],
    [' 160 0000000123401 25 ', '160-0000000123401-25'],
    ['RS35160000000012340125', '160-0000000123401-25'],
  ])('%s', (written, expected) => {
    expect(registerAccount(written)).toBe(expected)
  })

  it.each(['', '123', 'DE89370400440532013000', '1600-123401-25', '160-0000000123401-251'])('%s is not a Serbian account', written => {
    expect(registerAccount(written)).toBeNull()
  })
})

describe('what a request asks for', () => {
  it('a registration number, as before', () => {
    expect(queryFromBody({ mb: '1234 5678' })).toEqual({ query: { mb: '12345678' } })
    expect(queryFromBody({ mb: '1234' })).toEqual({ error: 'Matični broj ima 8 cifara.' })
    expect(queryFromBody({})).toEqual({ error: 'Matični broj ima 8 cifara.' })
    expect(queryFromBody(null)).toEqual({ error: 'Matični broj ima 8 cifara.' })
  })

  it('a PIB', () => {
    expect(queryFromBody({ pib: '100000001' })).toEqual({ query: { pib: '100000001' } })
    expect(queryFromBody({ pib: '10000' })).toEqual({ error: 'PIB ima 9 cifara.' })
  })

  it('an account, in any written form, and it wins over the others', () => {
    expect(queryFromBody({ account: '160-123401-25', mb: '12345678' })).toEqual({ query: { account: '160-0000000123401-25' } })
    expect(queryFromBody({ account: '12-34' })).toEqual({ error: 'Broj računa nije ispravan: potrebno je 18 cifara (banka-broj-kontrolni broj).' })
  })

  it('an empty account or PIB is not asked', () => {
    expect(queryFromBody({ account: '', pib: ' ', mb: '12345678' })).toEqual({ query: { mb: '12345678' } })
  })
})

describe('a company found in the register', () => {
  const ACC = { name: 'PRIMER DOO NOVI SAD', address: 'BULEVAR 1', bank: 'Banca Intesa A.D.- Beograd', account: '160-0000000123401-25', status: 'Укључен', opened: '3.2.2026.' }
  const OTHER = { name: 'PRIMER DOO NOVI SAD', address: 'BULEVAR 1', bank: 'Raiffeisen banka a.d. Beograd', account: '265-0000000456702-26', status: 'Укључен', opened: '1.3.2020.' }

  it('by account: the account names the company, its matični broj brings all its accounts', async () => {
    const asked: URL[] = []
    const fetchPage = async (u: string) => {
      const url = new URL(u); asked.push(url)
      return url.searchParams.has('BankCode') ? page([row(ACC)], 1) : page([row(ACC), row(OTHER)], 2)
    }
    const c = await lookupCompany({ account: '160-0000000123401-25' }, fetchPage, 10)
    expect(asked.map(u => [u.searchParams.get('BankCode'), u.searchParams.get('CompanyNationalCode')])).toEqual([['160', null], [null, '12345678']])
    expect(c?.mb).toBe('12345678')
    expect(c?.accounts.map(a => a.account)).toEqual(['160-0000000123401-25', '265-0000000456702-26'])
  })

  it('by account, when the matični broj brings nothing, the account alone', async () => {
    const fetchPage = async (u: string) => new URL(u).searchParams.has('BankCode') ? page([row(ACC)], 1) : page([], 0)
    const c = await lookupCompany({ account: '160-0000000123401-25' }, fetchPage, 10)
    expect(c?.accounts.map(a => a.account)).toEqual(['160-0000000123401-25'])
  })

  it('by PIB: one search, every account', async () => {
    const asked: string[] = []
    const c = await lookupCompany({ pib: '100000001' }, async u => { asked.push(u); return page([row(ACC), row(OTHER)], 2) }, 10)
    expect(asked).toHaveLength(1)
    expect(c?.accounts).toHaveLength(2)
  })

  it('nobody for the account is no company, and no second search', async () => {
    const asked: string[] = []
    const c = await lookupCompany({ account: '160-0000000123401-25' }, async u => { asked.push(u); return page([], 0) }, 10)
    expect(c).toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('reads page after page up to the total, and no further than the limit', async () => {
    const pages: number[] = []
    const fetchPage = async (u: string) => {
      const n = Number(new URL(u).searchParams.get('Pagging.CurrentPage')); pages.push(n)
      return page([row({ ...ACC, account: `160-000000012340${n}-25` })], 99)
    }
    const rows = await readRegister({ mb: '12345678' }, fetchPage, 3)
    expect(pages).toEqual([1, 2, 3])
    expect(rows).toHaveLength(3)
  })

  it('waits before every request after the first: the second search by account, and each next page', async () => {
    const log: string[] = []
    const wait = async () => { log.push('wait') }
    const fetchPage = async (u: string) => {
      const q = new URL(u).searchParams
      const n = Number(q.get('Pagging.CurrentPage'))
      log.push(q.has('BankCode') ? 'account' : `mb page ${n}`)
      return q.has('BankCode')
        ? page([row(ACC)], 1)
        : page([row({ ...ACC, account: `160-000000012340${n}-25` })], 2)
    }
    await lookupCompany({ account: '160-0000000123401-25' }, fetchPage, 10, wait)
    expect(log).toEqual(['account', 'wait', 'mb page 1', 'wait', 'mb page 2'])
    expect(REGISTER_REQUEST_GAP_MS).toBeGreaterThanOrEqual(1000)
  })

  it('one page asks once and never waits', async () => {
    let waited = 0
    await lookupCompany({ mb: '12345678' }, async () => page([row(ACC)], 1), 10, async () => { waited++ })
    expect(waited).toBe(0)
  })

  it('a refusal of the register reaches the caller', async () => {
    await expect(lookupCompany({ mb: '12345678' }, async () => { throw new RegisterHttpError(503) }, 10))
      .rejects.toThrow('Registar NBS je odgovorio 503.')
  })

  it('says what it did not find in the words of the query', () => {
    expect(notFoundMessage({ mb: '12345678' })).toBe('U registru NBS nema firme sa tim matičnim brojem.')
    expect(notFoundMessage({ pib: '100000001' })).toBe('U registru NBS nema firme sa tim PIB-om.')
    expect(notFoundMessage({ account: '160-0000000123401-25' })).toBe('U registru NBS nema dinarskog računa sa tim brojem.')
  })
})
