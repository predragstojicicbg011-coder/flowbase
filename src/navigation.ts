import { useCallback, useContext } from 'react'
import {
  useLocation, useNavigate,
  UNSAFE_LocationContext as LocationContext, UNSAFE_NavigationContext as NavigationContext,
} from 'react-router-dom'

export type Page =
  | 'dashboard' | 'transactions' | 'revenue' | 'cashflow'
  | 'budgeting' | 'reports' | 'expenses' | 'projects' | 'partners' | 'credits'
  | 'hr' | 'payroll' | 'settings'

// Redoslijed odgovara redoslijedu u sidebar-u.
export const PAGES: Page[] = [
  'dashboard', 'transactions', 'expenses', 'projects', 'revenue', 'cashflow',
  'budgeting', 'reports', 'credits', 'hr', 'payroll', 'partners', 'settings',
]

export const pathFor = (p: Page): string => `/${p}`

export function pageFromPath(pathname: string): Page {
  const seg = pathname.replace(/^\/+/, '').split('/')[0] as Page
  return PAGES.includes(seg) ? seg : 'dashboard'
}

/**
 * Zamjena za nekadasnji NavContext. Isti oblik API-ja ({ page, setPage }),
 * ali stanje sada zivi u URL-u — pa rade deep linkovi, Back dugme i refresh.
 */
export function useNav(): { page: Page; setPage: (p: Page) => void } {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const page = pageFromPath(pathname)
  const setPage = useCallback((p: Page) => navigate(pathFor(p)), [navigate])
  return { page, setPage }
}

/**
 * The query of the address, as `?a=b`, or '' -- also outside a router.
 *
 * A page's render tests mount it bare, with no router around it, where
 * `useLocation` throws. Read through the router's own context, which is
 * simply empty there (Mintflow 33f1e73).
 */
export function useAddressSearch(): string {
  const ctx = useContext(LocationContext) as { location?: { search?: string } } | null
  return ctx?.location?.search ?? ''
}

/**
 * Going to an address from a page, query and all -- or null outside a router,
 * where there is nowhere to go and a page offers no such button.
 * `{ replace: true }` changes the address without adding a step to Back.
 */
export function useAddressGo(): ((href: string, opts?: { replace?: boolean }) => void) | null {
  const ctx = useContext(NavigationContext) as {
    navigator?: { push: (to: string) => void; replace: (to: string) => void }
  } | null
  const navigator = ctx?.navigator
  const go = useCallback((href: string, opts?: { replace?: boolean }) => {
    if (!navigator) return
    if (opts?.replace) navigator.replace(href)
    else navigator.push(href)
  }, [navigator])
  return navigator ? go : null
}
