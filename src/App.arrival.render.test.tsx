/**
 * Arriving from a mail link, through the real `App`, `AuthProvider`, HashRouter
 * and gate, over a mocked Supabase client.
 *
 * The arrival is read from the address ONCE, when `src/arrival.ts` is first
 * imported. So every test sets the address first and then loads the app from a
 * fresh module registry (`jest.resetModules` + `require`), exactly as a browser
 * loads the page at that address. React and Testing Library are loaded from
 * that same registry, which is why nothing is imported at the top of this file.
 *
 * THE URL IS A CLAIM; SUPABASE-JS IS THE WITNESS. The mocked `initialize()`
 * does what the installed auth-js does with a token fragment:
 *   ok        the link becomes the session, and the fragment is emptied
 *             (`location.hash = ''`);
 *   refused   an error with an HTTP status, the fragment left where it was, and
 *             an EARLIER session, if there was one, KEPT;
 *   noanswer  a retryable fetch error (status 0), likewise.
 * Only `ok` may ever lead to Postavite lozinku.
 *
 * THE TRAP: the fragment is also where the HashRouter keeps its route. A probe
 * inside the real HashRouter records every route the router ever held: never a
 * token, and no router at all while a link is being dealt with.
 */

export {}

// Testing Library is required inside each test; its automatic cleanup would
// register a hook from inside a test. Cleanup is done by hand below.
process.env.RTL_SKIP_AUTO_CLEANUP = 'true'
;(global as any).IS_REACT_ACT_ENVIRONMENT = true

jest.mock('./supabase', () => {
  // As the real `src/supabase.ts` does: the arrival is read before the client.
  require('./arrival')
  const db: any = {
    session: null, linkSession: null, urlLogin: 'ok', hold: null, row: null, emit: null,
    profileReads: 0, reads: [], updates: [], signOuts: [], signOutFails: false, paths: [], initialized: null,
  }
  const loc = () => (globalThis as any).location
  const initialize = () => {
    if (!db.initialized) db.initialized = (async () => {
      if (db.hold) await db.hold
      await Promise.resolve()
      if (!loc().hash.includes('access_token')) return { error: null }
      if (db.urlLogin === 'ok') {
        db.session = db.linkSession
        loc().hash = ''
        return { error: null }
      }
      if (db.urlLogin === 'noanswer') {
        return { error: { __isAuthError: true, name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 } }
      }
      return { error: { __isAuthError: true, name: 'AuthApiError', message: 'invalid JWT', status: 403, code: 'bad_jwt' } }
    })()
    return db.initialized
  }
  return {
    supabase: {
      auth: {
        initialize,
        getSession: async () => {
          await initialize()
          return { data: { session: db.session }, error: null }
        },
        onAuthStateChange: (cb: any) => {
          db.emit = cb
          return { data: { subscription: { unsubscribe: () => {} } } }
        },
        updateUser: (attrs: any) => { db.updates.push(attrs); return Promise.resolve({ data: { user: db.session?.user }, error: null }) },
        signOut: (options?: any) => {
          db.signOuts.push(options ?? null)
          if (db.signOutFails) return Promise.resolve({ error: { message: 'Failed to fetch' } })
          db.session = null
          db.emit?.('SIGNED_OUT', null)
          return Promise.resolve({ error: null })
        },
      },
      // Every table read is recorded, so that a test can say no data was read
      // while a link was being dealt with. The builder answers any chain
      // (.select().eq().order()…), as in App.test.tsx; the profile read gets the
      // row, every other table an empty list.
      from: (table: string) => {
        db.reads.push(table)
        if (table === 'profiles') db.profileReads += 1
        const result = table === 'profiles' ? { data: db.row, error: null } : { data: [], error: null, count: 0 }
        const make = (): any => new Proxy({
          then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject),
          catch: (reject: any) => Promise.resolve(result).catch(reject),
          finally: (cb: any) => Promise.resolve(result).finally(cb),
        }, {
          get(obj: any, prop) {
            if (prop in obj) return obj[prop]
            return () => make()
          },
        })
        return make()
      },
    },
    __db: db,
  }
})

// The real HashRouter, with a probe as its first child: every route the router
// holds, from the moment it is mounted, whether or not anything is drawn yet.
// Required while the app is being loaded, so from the same registry as the app.
jest.mock('react-router-dom', () => {
  const actual = jest.requireActual('react-router-dom')
  const React = require('react')
  const db = require('./supabase').__db
  function Probe() {
    db.paths.push(actual.useLocation().pathname)
    return null
  }
  return {
    ...actual,
    HashRouter: ({ children }: any) => React.createElement(actual.HashRouter, null, React.createElement(Probe), children),
  }
})

jest.mock('./components/Sidebar', () => () => null)
jest.mock('./pages/Login', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'login'))
jest.mock('./pages/Dashboard', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'dashboard'))
jest.mock('./pages/Transactions', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'transactions'))
jest.mock('./pages/Revenue', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'revenue'))
jest.mock('./pages/CashFlow', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'cashflow'))
jest.mock('./pages/Budgeting', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'budgeting'))
jest.mock('./pages/Reports', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'reports'))
jest.mock('./pages/ExpenseAnalysis', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'expenses'))
jest.mock('./pages/Partners', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'partners'))
jest.mock('./pages/Projects', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'projects'))
jest.mock('./pages/Settings', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'settings'))
jest.mock('./pages/Credits', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'credits'))
jest.mock('./pages/HR', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'hr'))
jest.mock('./pages/Payroll', () => () => require('react').createElement('div', { 'data-testid': 'page' }, 'payroll'))

const AT = 'eyJhbGciOiJIUzI1NiJ9.AT-SECRET-VALUE'
const RT = 'RT-SECRET-VALUE'
const tokenFragment = (type: string) =>
  `#access_token=${AT}&expires_at=4102444800&expires_in=3600&refresh_token=${RT}&token_type=bearer&type=${type}`

const EMAIL = 'invited.person@example.test'
const NEW_USER = { id: 'u-new', email: EMAIL }
const EARLIER_USER = { id: 'u-earlier', email: 'already.here@example.test' }
const ROW = { id: 'u-new', full_name: 'Someone', email: EMAIL, role: 'administrator', company_access: [] }
const FLAG = 'flowbase.setPassword'
const NEW_SCREENS = /Postavite lozinku|Ovaj link ne može da se koristi|Link nije mogao da se proveri|Otvaranje linka/

let env: any = null

/** Load the page at `address`, as a browser would, and render the app. */
function boot(address: string, setup: (db: any) => void = () => {}) {
  window.history.replaceState(null, '', address)
  jest.resetModules()
  const rtl = require('@testing-library/react')
  const React = require('react')
  const db = require('./supabase').__db
  db.row = ROW
  setup(db)
  const App = require('./App').default
  rtl.render(React.createElement(App))
  env = { rtl, db, screen: rtl.screen }
  return env
}

/** What is stored under the flag's key: parsed when it is JSON, as it is otherwise. */
const stored = (): any => {
  const v = window.sessionStorage.getItem(FLAG)
  if (v === null) return null
  try { return JSON.parse(v) } catch { return v }
}
/** The reason the flag was armed for, or null. */
const flag = () => { const s = stored(); return s && typeof s === 'object' ? s.reason ?? null : s }
/** Arm the flag as an earlier page in this tab would have, for one person. */
const arm = (reason: 'invite' | 'recovery', userId: string) =>
  window.sessionStorage.setItem(FLAG, JSON.stringify({ reason, userId }))
const shownPage = () => env.screen.queryByTestId('page')?.textContent ?? null
const noTokenInAddress = () => {
  expect(window.location.href).not.toContain('access_token')
  expect(window.location.href).not.toContain('refresh_token')
}

afterEach(() => {
  env?.rtl.cleanup()
  env = null
  window.sessionStorage.clear()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

async function setPassword(pw = 'a-fine-password') {
  const { screen, rtl } = env
  rtl.fireEvent.change(screen.getByLabelText('Nova lozinka'), { target: { value: pw } })
  rtl.fireEvent.change(screen.getByLabelText('Ponovite novu lozinku'), { target: { value: pw } })
  rtl.fireEvent.click(screen.getByRole('button', { name: 'Postavi lozinku' }))
}

describe('an invitation link that supabase-js turns into the session', () => {
  it('opens the link, asks for a password, and never lets the router hold the token', async () => {
    let release: () => void = () => {}
    const { screen, rtl, db } = boot(`/${tokenFragment('invite')}`, d => {
      d.linkSession = { user: NEW_USER }
      d.hold = new Promise<void>(r => { release = r })
    })

    // The session from the link is still being established, and nothing is armed yet.
    expect(screen.getByRole('status')).toHaveTextContent('Otvaranje linka…')
    expect(flag()).toBeNull()
    expect(shownPage()).toBeNull()

    await rtl.act(async () => { release() })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument())
    expect(screen.getByText(`Pozvani ste kao ${EMAIL}. Izaberite lozinku da biste završili: od sada se prijavljujete ovom email adresom i tom lozinkom.`)).toBeInTheDocument()
    expect(stored()).toEqual({ reason: 'invite', userId: NEW_USER.id })

    // Not a signed-in screen of the application: no router, no page, no data read.
    expect(shownPage()).toBeNull()
    expect(db.paths).toEqual([])
    expect(db.profileReads).toBe(0)
    expect(db.reads).toEqual([])
    expect(window.location.href).toBe('http://localhost/#/')

    await setPassword()
    await rtl.waitFor(() => expect(shownPage()).toBe('dashboard'))
    expect(db.updates).toEqual([{ password: 'a-fine-password' }])
    expect(flag()).toBeNull()
    expect(db.profileReads).toBe(1)
    expect(window.location.hash).toBe('#/dashboard')
    expect(db.paths.length).toBeGreaterThan(0)
    for (const p of db.paths) expect(p).toMatch(/^\/[a-z]*$/)
  })

  it('keeps no token anywhere: not on screen, not in storage, not in a log, not in the address', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => jest.spyOn(console, m))
    const { screen, rtl } = boot(`/${tokenFragment('invite')}`, d => { d.linkSession = { user: NEW_USER } })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument())
    const look = () => {
      const seen = [
        document.body.innerHTML, document.title, window.location.href,
        JSON.stringify({ ...window.sessionStorage }), JSON.stringify({ ...window.localStorage }),
        ...spies.map(s => JSON.stringify(s.mock.calls)),
      ].join('\n')
      for (const secret of [AT, RT, 'access_token', 'refresh_token', 'AT-SECRET', 'RT-SECRET']) expect(seen).not.toContain(secret)
    }
    look()
    await setPassword('secret-pass-42')
    await rtl.waitFor(() => expect(shownPage()).toBe('dashboard'))
    look()
    expect(document.body.innerHTML).not.toContain('secret-pass-42')
    for (const s of spies) s.mockRestore()
  })

  it('a password-reset link asks for a new password for the address', async () => {
    const { screen, rtl } = boot(`/${tokenFragment('recovery')}`, d => { d.linkSession = { user: NEW_USER } })
    await rtl.waitFor(() => expect(screen.getByText(`Izaberite novu lozinku za ${EMAIL}.`)).toBeInTheDocument())
    expect(flag()).toBe('recovery')
    noTokenInAddress()
  })

  it('names no address when the session has none', async () => {
    const { screen, rtl } = boot(`/${tokenFragment('invite')}`, d => { d.linkSession = { user: { id: 'u-new' } } })
    await rtl.waitFor(() => expect(screen.getByText('Pozvani ste u ovu aplikaciju. Izaberite lozinku da biste završili: od sada se prijavljujete svojom email adresom i tom lozinkom.')).toBeInTheDocument())
  })
})

describe('a link supabase-js did NOT turn into the session, with an earlier session kept', () => {
  it('refused: never Postavite lozinku for the person signed in; the link-problem screen, then Continue into the app', async () => {
    const { screen, rtl, db } = boot(`/${tokenFragment('recovery')}`, d => {
      d.session = { user: EARLIER_USER }
      d.urlLogin = 'refused'
    })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Ovaj link ne može da se koristi' })).toBeInTheDocument())
    expect(screen.queryByText('Postavite lozinku')).toBeNull()
    expect(flag()).toBeNull()
    noTokenInAddress()
    expect(db.paths).toEqual([])
    expect(screen.queryByRole('button', { name: 'Nazad na prijavu' })).toBeNull()
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Dalje' }))
    await rtl.waitFor(() => expect(shownPage()).toBe('dashboard'))
    expect(screen.queryByText('Postavite lozinku')).toBeNull()
    expect(db.updates).toEqual([])
    for (const p of db.paths) expect(p).toMatch(/^\/[a-z]*$/)
    noTokenInAddress()
  })

  it('a PASSWORD_RECOVERY event that never came is not invented from a type=recovery address', async () => {
    const { screen, rtl } = boot('/#access_token=1&type=recovery', d => {
      d.session = { user: EARLIER_USER }
      d.urlLogin = 'refused'
    })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Ovaj link ne može da se koristi' })).toBeInTheDocument())
    expect(screen.queryByText(/Izaberite novu lozinku/)).toBeNull()
    expect(flag()).toBeNull()
    noTokenInAddress()
  })

  it('no answer: Link nije mogao da se proveri, the fragment left for Try again, the router never mounted on it', async () => {
    const { screen, rtl, db } = boot(`/${tokenFragment('invite')}`, d => {
      d.session = { user: EARLIER_USER }
      d.urlLogin = 'noanswer'
    })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Link nije mogao da se proveri' })).toBeInTheDocument())
    expect(screen.getByText('Odgovor nije stigao dok se link proveravao, pa se ne zna da li može da se koristi.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pokušaj ponovo' })).toBeInTheDocument()
    expect(screen.queryByText('Postavite lozinku')).toBeNull()
    expect(flag()).toBeNull()
    // Left on purpose, so that Try again (a reload) can check it again...
    expect(window.location.hash).toContain('access_token')
    // ...and the router never saw it.
    expect(db.paths).toEqual([])
    expect(db.profileReads).toBe(0)
    expect(db.reads).toEqual([])
    // A session exists, so leaving goes on into it: Continue, not Nazad na prijavu.
    expect(screen.queryByRole('button', { name: 'Nazad na prijavu' })).toBeNull()
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Dalje' }))
    noTokenInAddress()
    await rtl.waitFor(() => expect(shownPage()).toBe('dashboard'))
    for (const p of db.paths) expect(p).toMatch(/^\/[a-z]*$/)
  })
})

describe('a link supabase-js did NOT turn into a session, signed out', () => {
  it('refused: Ovaj link ne može da se koristi, Nazad na prijavu', async () => {
    const { screen, rtl } = boot(`/${tokenFragment('invite')}`, d => { d.urlLogin = 'refused' })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Ovaj link ne može da se koristi' })).toBeInTheDocument())
    expect(screen.queryByText(/Supabase je odgovorio:/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Dalje' })).toBeNull()
    noTokenInAddress()
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Nazad na prijavu' }))
    expect(shownPage()).toBe('login')
    expect(flag()).toBeNull()
    noTokenInAddress()
  })

  it('no answer: Nazad na prijavu removes the fragment first', async () => {
    const { screen, rtl, db } = boot(`/${tokenFragment('recovery')}`, d => { d.urlLogin = 'noanswer' })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Link nije mogao da se proveri' })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'Dalje' })).toBeNull()
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Nazad na prijavu' }))
    noTokenInAddress()
    await rtl.waitFor(() => expect(shownPage()).toBe('login'))
    expect(window.location.href).toBe('http://localhost/#/')
    for (const p of db.paths) expect(p).toMatch(/^\/[a-z]*$/)
  })
})

describe('Sign out on Postavite lozinku', () => {
  it('signs out here only, to the sign-in screen, and forgets the flag once the session is gone', async () => {
    const { screen, rtl, db } = boot(`/${tokenFragment('invite')}`, d => { d.linkSession = { user: NEW_USER } })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument())
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Odjavi se' }))
    await rtl.waitFor(() => expect(shownPage()).toBe('login'))
    expect(db.signOuts).toEqual([{ scope: 'local' }])
    expect(flag()).toBeNull()
    expect(db.updates).toEqual([])
    expect(window.location.href).toBe('http://localhost/#/')
  })

  it('stays, and says so, when signing out did not finish; the flag is kept', async () => {
    const { screen, rtl, db } = boot(`/${tokenFragment('invite')}`, d => {
      d.linkSession = { user: NEW_USER }
      d.signOutFails = true
    })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument())
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Odjavi se' }))
    await rtl.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Odjava nije završena. Pokušajte ponovo.'))
    expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument()
    expect(flag()).toBe('invite')
    expect(db.signOuts).toEqual([{ scope: 'local' }])
  })
})

describe('the PASSWORD_RECOVERY event', () => {
  it('arms recovery: supabase-js says it only after a recovery login succeeded', async () => {
    const { screen, rtl, db } = boot('/#/revenue', d => { d.session = { user: NEW_USER } })
    await rtl.waitFor(() => expect(shownPage()).toBe('revenue'))
    await rtl.act(async () => { db.emit('PASSWORD_RECOVERY', { user: NEW_USER }) })
    expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument()
    expect(screen.getByText(`Izaberite novu lozinku za ${EMAIL}.`)).toBeInTheDocument()
    expect(shownPage()).toBeNull()
    expect(flag()).toBe('recovery')
  })
})

describe('a reload before the password is set', () => {
  it('shows Postavite lozinku again, from the remembered flag', async () => {
    arm('invite', NEW_USER.id)
    const { screen, rtl, db } = boot('/#/revenue', d => { d.session = { user: NEW_USER } })
    expect(screen.getByText('Otvaranje linka…')).toBeInTheDocument()
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument())
    expect(screen.getByText(/Pozvani ste kao/)).toBeInTheDocument()
    expect(db.paths).toEqual([])
    expect(db.profileReads).toBe(0)
    expect(db.reads).toEqual([])
  })

  it('with no session any more, says the link cannot be used; Nazad na prijavu forgets the flag', async () => {
    arm('recovery', NEW_USER.id)
    const { screen, rtl } = boot('/#/', d => { d.session = null })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Ovaj link ne može da se koristi' })).toBeInTheDocument())
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Nazad na prijavu' }))
    expect(shownPage()).toBe('login')
    expect(flag()).toBeNull()
  })

  it('a new link that fails, with the flag armed and a session: Continue goes to Postavite lozinku, flag kept', async () => {
    arm('invite', NEW_USER.id)
    const { screen, rtl } = boot(`/${tokenFragment('invite')}`, d => {
      d.session = { user: NEW_USER }
      d.urlLogin = 'refused'
    })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Ovaj link ne može da se koristi' })).toBeInTheDocument())
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Dalje' }))
    expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument()
    expect(flag()).toBe('invite')
    noTokenInAddress()
  })
})

describe('an error arrival', () => {
  it('says so with what came back when a code came with it, and the application itself cleans the address', async () => {
    const { screen, rtl } = boot('/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired')
    expect(await screen.findByRole('heading', { name: 'Ovaj link ne može da se koristi' })).toBeInTheDocument()
    expect(screen.getByText('Supabase je odgovorio: Email link is invalid or has expired')).toBeInTheDocument()
    expect(window.location.href).toBe('http://localhost/#/')
    expect(flag()).toBeNull()
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Nazad na prijavu' }))
    await rtl.waitFor(() => expect(shownPage()).toBe('login'))
  })

  it('shows no description that came without a code', async () => {
    const { screen } = boot('/#error=access_denied&error_description=Something+else')
    expect(await screen.findByRole('heading', { name: 'Ovaj link ne može da se koristi' })).toBeInTheDocument()
    expect(screen.queryByText(/Supabase je odgovorio:/)).toBeNull()
    noTokenInAddress()
  })
})

describe('everything else goes on as before', () => {
  it('a router path is never an arrival: a signed-in person lands on it', async () => {
    const { rtl, db } = boot('/#/revenue', d => { d.session = { user: NEW_USER } })
    await rtl.waitFor(() => expect(shownPage()).toBe('revenue'))
    expect(window.location.hash).toBe('#/revenue')
    expect(flag()).toBeNull()
    expect(db.profileReads).toBe(1)
    expect(document.body.textContent).not.toMatch(NEW_SCREENS)
  })

  it('a signed-out person sees the sign-in screen and nothing new', async () => {
    const { rtl } = boot('/#/revenue', d => { d.session = null })
    await rtl.waitFor(() => expect(shownPage()).toBe('login'))
    expect(document.body.textContent).not.toMatch(NEW_SCREENS)
  })

  it('a magic link (type other) opens the application as it does today', async () => {
    const { rtl, db } = boot(`/${tokenFragment('magiclink')}`, d => { d.linkSession = { user: NEW_USER } })
    await rtl.waitFor(() => expect(shownPage()).toBe('dashboard'))
    expect(flag()).toBeNull()
    expect(db.profileReads).toBe(1)
    expect(document.body.textContent).not.toMatch(NEW_SCREENS)
    noTokenInAddress()
  })
})

describe('the flag belongs to one person and ends with their session', () => {
  const OTHER = { id: 'u-other', email: 'other.person@example.test' }
  const OTHER_ROW = { ...ROW, id: OTHER.id, email: OTHER.email }

  it('another tab signs Y out and X in: this tab never asks X to finish Y\'s invitation', async () => {
    const { screen, rtl, db } = boot(`/${tokenFragment('invite')}`, d => { d.linkSession = { user: NEW_USER } })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument())
    const seen: string[] = []
    const watch = new MutationObserver(() => seen.push(document.body.textContent || ''))
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    db.row = OTHER_ROW
    // auth-js broadcasts the other tab's session changes to this one.
    await rtl.act(async () => { db.session = null; db.emit('SIGNED_OUT', null) })
    expect(flag()).toBeNull()
    await rtl.act(async () => { db.session = { user: OTHER }; db.emit('SIGNED_IN', { user: OTHER }) })
    await rtl.waitFor(() => expect(shownPage()).toBe('dashboard'))
    watch.disconnect()
    expect(seen.join('\n')).not.toContain(OTHER.email)
    expect(seen.join('\n')).not.toMatch(/Ovaj link ne može da se koristi|Postavite lozinku/)
    expect(flag()).toBeNull()
  })

  it('a session that becomes someone else\'s without a sign-out drops the flag too', async () => {
    const { screen, rtl, db } = boot(`/${tokenFragment('invite')}`, d => { d.linkSession = { user: NEW_USER } })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument())
    db.row = OTHER_ROW
    await rtl.act(async () => { db.session = { user: OTHER }; db.emit('SIGNED_IN', { user: OTHER }) })
    expect(screen.queryByText(new RegExp(OTHER.email.replace(/\./g, '\.')))).toBeNull()
    expect(flag()).toBeNull()
    await rtl.waitFor(() => expect(shownPage()).toBe('dashboard'))
  })

  it('a flag left for another person is treated as absent, and forgotten', async () => {
    arm('invite', OTHER.id)
    const { screen, rtl } = boot('/#/revenue', d => { d.session = { user: NEW_USER } })
    await rtl.waitFor(() => expect(shownPage()).toBe('revenue'))
    expect(screen.queryByText('Postavite lozinku')).toBeNull()
    expect(flag()).toBeNull()
  })

  it('a flag stored without a person is treated as absent, and forgotten', async () => {
    window.sessionStorage.setItem(FLAG, 'invite')
    const { screen, rtl } = boot('/#/revenue', d => { d.session = { user: NEW_USER } })
    await rtl.waitFor(() => expect(shownPage()).toBe('revenue'))
    expect(screen.queryByText('Postavite lozinku')).toBeNull()
    expect(window.sessionStorage.getItem(FLAG)).toBeNull()
  })

  it('Sign out goes to the sign-in screen with nothing in between', async () => {
    const { screen, rtl } = boot(`/${tokenFragment('invite')}`, d => { d.linkSession = { user: NEW_USER } })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Postavite lozinku' })).toBeInTheDocument())
    const seen: string[] = []
    const watch = new MutationObserver(() => seen.push(document.body.textContent || ''))
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Odjavi se' }))
    await rtl.waitFor(() => expect(shownPage()).toBe('login'))
    watch.disconnect()
    expect(seen.join('\n')).not.toMatch(/Ovaj link ne može da se koristi|Link nije mogao da se proveri|Otvaranje linka/)
    expect(flag()).toBeNull()
  })
})

describe('Try again on Link nije mogao da se proveri', () => {
  it('reloads the page with the link still in the address', async () => {
    const { screen, rtl } = boot(`/${tokenFragment('invite')}`, d => { d.urlLogin = 'noanswer' })
    await rtl.waitFor(() => expect(screen.getByRole('heading', { name: 'Link nije mogao da se proveri' })).toBeInTheDocument())
    // jsdom cannot reload; the one call the app makes to do it is watched instead.
    const page = require('./arrival')
    const hashes: string[] = []
    const reload = jest.spyOn(page, 'reloadPage').mockImplementation(() => { hashes.push(window.location.hash) })
    rtl.fireEvent.click(screen.getByRole('button', { name: 'Pokušaj ponovo' }))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(hashes[0]).toContain('access_token')
    expect(hashes[0]).toContain('type=invite')
    reload.mockRestore()
  })
})
