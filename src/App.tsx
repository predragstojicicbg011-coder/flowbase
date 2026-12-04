import React from 'react'
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { DataRefreshProvider } from './contexts/DataRefreshContext'
import { CompaniesProvider } from './contexts/CompaniesContext'
import { ProjectsProvider } from './contexts/ProjectsContext'
import { SystemCategoriesProvider } from './contexts/SystemCategoriesContext'
import { DisplayCurrencyProvider } from './contexts/DisplayCurrencyContext'
import { brand } from './config/brand'
import OpeningLogo from './components/OpeningLogo'
import { ThemeProvider } from './components/ThemeProvider'
import ThemeToggle, { TOGGLE_STRIP } from './components/ThemeToggle'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import Transactions from './pages/Transactions'
import Revenue from './pages/Revenue'
import CashFlow from './pages/CashFlow'
import Budgeting from './pages/Budgeting'
import Reports from './pages/Reports'
import ExpenseAnalysis from './pages/ExpenseAnalysis'
import Partners from './pages/Partners'
import Projects from './pages/Projects'
import Settings from './pages/Settings'
import Credits from './pages/Credits'
import HR from './pages/HR'
import Payroll from './pages/Payroll'
import SetPassword from './pages/SetPassword'
import LinkProblem, { LinkUnchecked } from './pages/LinkProblem'
import AuthFrame, { authStyles } from './components/AuthFrame'
import Sidebar from './components/Sidebar'
import NewVersionNotice from './components/NewVersionNotice'
import { cleanAddress, reloadPage } from './arrival'
import { requestSignInFocus } from './signInFocus'

// Navigacija je preseljena u ./navigation (URL je izvor istine).
// Re-export da postojeci importi `import type { Page } from '../App'` i dalje rade.
export type { Page } from './navigation'

// The theme toggle, and the strip above the pages it sits in, stay out of
// production until every page is converted and Light has been looked at
// (docs/superpowers/plans/2026-12-05-teme.md, Task 6, removes this). Until
// then a push of main ships Dark only, unchanged, to the pixel: no toggle,
// and no 24px strip moving every page down. REACT_APP_THEMES=1 shows both
// anyway. Development and the tests always see them, so the batches work
// against the final layout.
const SHOW_THEME_TOGGLE =
  process.env.NODE_ENV !== 'production' || process.env.REACT_APP_THEMES === '1'

function AppContent() {
  const { user, loading } = useAuth()

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', fontFamily: "'Inter', system-ui, sans-serif", color: 'var(--neutral-500)' }}>
      Učitavanje {brand.appName}…
    </div>
  )

  if (!user) return <Login />

  return (
    <div style={{ display: 'flex', height: '100vh', overflow: 'hidden', background: 'var(--page-bg)' }}>
      <Sidebar />
      {SHOW_THEME_TOGGLE && <ThemeToggle />}
      {/* The top strip holds the theme toggle (ThemeToggle.tsx). <main>
          paints the page surface too, so the strip is the same surface as
          the page below it; the pages fill it with min-height: 100%. */}
      <main className="app-surface" style={{ flex: 1, overflow: 'auto', paddingTop: SHOW_THEME_TOGGLE ? TOGGLE_STRIP : undefined }}>
        <Routes>
          <Route path="/dashboard"    element={<Dashboard />} />
          <Route path="/transactions" element={<Transactions />} />
          <Route path="/revenue"      element={<Revenue />} />
          <Route path="/cashflow"     element={<CashFlow />} />
          <Route path="/budgeting"    element={<Budgeting />} />
          <Route path="/reports"      element={<Reports />} />
          <Route path="/expenses"     element={<ExpenseAnalysis />} />
          {/* The P&L page's two analyses live on /expenses now, and the page
              itself is gone. Anyone holding a link or a bookmark to it lands
              on the report that replaced it rather than on the dashboard. */}
          <Route path="/pl"           element={<Navigate to="/expenses" replace />} />
          <Route path="/projects"     element={<Projects />} />
          <Route path="/partners"     element={<Partners />} />
          <Route path="/credits"      element={<Credits />} />
          <Route path="/hr"           element={<HR />} />
          <Route path="/payroll"      element={<Payroll />} />
          <Route path="/settings"     element={<Settings />} />
          <Route path="*"             element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </main>
    </div>
  )
}

/**
 * A person who arrived by a mail link (src/arrival.ts), or whose earlier link
 * still asks for a password, is shown that INSTEAD of the application:
 *
 *   a link supabase-js is still checking        Otvaranje linka…
 *   a link it turned into this session          Postavite lozinku
 *   a link it did not answer for                Link nije mogao da se proveri
 *   a link it refused, or an `#error=` arrival  Ovaj link ne može da se koristi
 *   a remembered flag and no session any more   Ovaj link ne može da se koristi
 *
 * The address only claims a link: whether it became the session is
 * supabase-js's to say (src/linkCheck.ts), and only then is a password asked.
 *
 * The gate sits OUTSIDE the HashRouter, and that is the point of it. The
 * redirect from a mail link puts the session in the fragment, where the router
 * keeps its route: mounted, the router would hold `/access_token=…` as its
 * route. So while the gate is closed there is no router at all, and none of
 * the data providers under it is mounted either. Every way out of the gate
 * makes the address an ordinary route first (`cleanAddress`) -- including out
 * of "Link nije mogao da se proveri", the one screen that leaves the link in
 * the address on purpose, for Pokušaj ponovo. Everyone else -- no arrival, or a
 * link of another type -- goes straight through, as before.
 */
function ArrivalGate({ children }: { children: React.ReactNode }) {
  const { user, loading, mustSetPassword, setPasswordFinished, linkProblem, leaveLinkProblem, signOutHere } = useAuth()

  const opening = (
    <AuthFrame>
      <div role="status" style={authStyles.formSub}>Otvaranje linka…</div>
    </AuthFrame>
  )
  // To the sign-in screen, which then takes focus to its heading.
  const toSignIn = (leave: () => void) => () => { cleanAddress(); requestSignInFocus(); leave() }

  if (linkProblem?.kind === 'checking') return opening

  if (linkProblem?.kind === 'unchecked') return (
    <LinkUnchecked
      onRetry={() => reloadPage()}
      // As on "Ovaj link ne može da se koristi": Dalje into a session kept
      // from before, Nazad na prijavu without one. Either way the link leaves
      // the address first.
      leave={user ? 'continue' : 'back'}
      onLeave={user ? () => { cleanAddress(); leaveLinkProblem() } : toSignIn(leaveLinkProblem)}
    />
  )

  if (linkProblem?.kind === 'refused') {
    if (loading) return opening
    return (
      <LinkProblem
        description={linkProblem.code ? linkProblem.description : null}
        leave={user ? 'continue' : 'back'}
        onLeave={user ? () => { cleanAddress(); leaveLinkProblem() } : toSignIn(leaveLinkProblem)}
      />
    )
  }

  if (mustSetPassword) {
    if (loading) return opening
    if (!user) return (
      <LinkProblem description={null} leave="back" onLeave={toSignIn(setPasswordFinished)} />
    )
    return (
      <SetPassword
        reason={mustSetPassword}
        email={user.email || null}
        onDone={() => { cleanAddress(); setPasswordFinished() }}
        onSignOut={async () => {
          cleanAddress()
          requestSignInFocus()
          const gone = await signOutHere()
          if (!gone) requestSignInFocus(false)
          return gone
        }}
      />
    )
  }

  return <>{children}</>
}

/** The opening logo, once per page load, until auth and the first data are in. */
function Opening() {
  const { loading } = useAuth()
  return <OpeningLogo authLoading={loading} />
}

function App() {
  // HashRouter: URL-ovi su oblika /#/transactions. Rade bez ikakve konfiguracije
  // servera — refresh i deep link nikad ne daju 404, i na statickom hostingu.
  // The router sits inside ArrivalGate: see there why.
  return (
    <ThemeProvider>
      <NewVersionNotice />
    <AuthProvider>
      <Opening />
      <ArrivalGate>
        <HashRouter>
          <CompaniesProvider>
            <ProjectsProvider>
              <SystemCategoriesProvider>
                <DataRefreshProvider>
                  <DisplayCurrencyProvider>
                    <AppContent />
                  </DisplayCurrencyProvider>
                </DataRefreshProvider>
              </SystemCategoriesProvider>
            </ProjectsProvider>
          </CompaniesProvider>
        </HashRouter>
      </ArrivalGate>
    </AuthProvider>
    </ThemeProvider>
  )
}

export default App
