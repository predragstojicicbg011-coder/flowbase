import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'
import { User } from '@supabase/supabase-js'
import { arrival, cleanAddress } from '../arrival'
import { judgeLink } from '../linkCheck'
import type { LinkVerdict } from '../linkCheck'
import { readSetPasswordFlag, writeSetPasswordFlag, clearSetPasswordFlag, setPasswordKeyIsSet } from '../setPasswordFlag'
import type { SetPasswordFlag, SetPasswordReason } from '../setPasswordFlag'

export type UserRole = 'administrator' | 'owner' | 'manager' | 'administrative_assistant'

export interface UserProfile {
  id: string
  full_name: string | null
  email: string | null
  role: UserRole
  company_access: string[]
}

interface AuthContextType {
  user: User | null
  profile: UserProfile | null
  role: UserRole | null
  loading: boolean
  signOut: () => Promise<void>
  // Permission helpers
  canEdit: boolean       // administrator, owner, administrative_assistant
  canDelete: boolean     // administrator, owner
  canViewReports: boolean // all roles
  canManageSettings: boolean // administrator only
  canManageUsers: boolean    // administrator only
  hasCompanyAccess: (companyId: string) => boolean
  refreshProfile: () => Promise<void>
  // Set while a person whose invitation or password-reset link supabase-js
  // turned into this session still has to set a password (remembered across a
  // reload). While it is set no profile is read: the person is shown
  // "Postavite lozinku", not the app. NEVER armed from the address alone.
  mustSetPassword: SetPasswordReason | null
  // The password is set, or the person turned back to the sign-in screen: the
  // flag is forgotten and, with a session, the profile is read as after an
  // ordinary sign-in.
  setPasswordFinished: () => void
  // What became of a mail link in the address: null when there is none, or it
  // has been dealt with. `checking` while supabase-js is still at it.
  linkProblem: LinkProblemState | null
  // The person leaves the link-problem screen. With a session the flag is
  // kept (Dalje); without one it is forgotten (Nazad na prijavu).
  leaveLinkProblem: () => void
  // Odjavi se on "Postavite lozinku": this browser only (`scope: 'local'`).
  // True once the session is really gone, and only then is the flag forgotten.
  signOutHere: () => Promise<boolean>
}

export type LinkProblemState =
  | { kind: 'checking' }
  | { kind: 'unchecked' }
  | { kind: 'refused'; code: string | null; description: string | null }

/** Invitation and reset links are checked; any other link goes on as before. */
const linkToCheck = arrival.kind === 'link' && arrival.type !== 'other' ? arrival.type : null

function initialLinkProblem(): LinkProblemState | null {
  if (arrival.kind === 'error') return { kind: 'refused', code: arrival.code, description: arrival.description }
  return linkToCheck ? { kind: 'checking' } : null
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  profile: null,
  role: null,
  loading: true,
  signOut: async () => {},
  canEdit: false,
  canDelete: false,
  canViewReports: true,
  canManageSettings: false,
  canManageUsers: false,
  hasCompanyAccess: () => false,
  refreshProfile: async () => {},
  mustSetPassword: null,
  setPasswordFinished: () => {},
  linkProblem: null,
  leaveLinkProblem: () => {},
  signOutHere: async () => false,
})

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState(true)

  // The flag, with the id of the person it was armed for. Read in the auth
  // callbacks, which are subscribed once: a ref beside the state. Anything
  // under the key that does not read as a flag is forgotten at once.
  const [mustFlag, setMustFlag] = useState<SetPasswordFlag | null>(() => {
    const flag = readSetPasswordFlag()
    if (!flag && setPasswordKeyIsSet()) clearSetPasswordFlag()
    return flag
  })
  const mustSetPasswordRef = useRef(mustFlag)
  const mustSetPassword = mustFlag?.reason ?? null
  const [linkProblem, setLinkProblem] = useState<LinkProblemState | null>(initialLinkProblem)
  // While a link is being checked no profile is read: whose session this is
  // is not known yet.
  const checkingLink = useRef(linkToCheck !== null)
  // Set while "Link nije mogao da se proveri" is shown: no profile is read under it.
  const linkProblemIsUnchecked = useRef(false)
  const setMust = (flag: SetPasswordFlag | null) => {
    if (flag) writeSetPasswordFlag(flag); else clearSetPasswordFlag()
    mustSetPasswordRef.current = flag
    setMustFlag(flag)
  }
  // A flag armed for somebody else is no flag: forgotten the moment the
  // session is known to be another person's. With no session it is kept --
  // the link-problem screen says what that means.
  const dropFlagNotFor = (u: User | null) => {
    const flag = mustSetPasswordRef.current
    if (flag && u && flag.userId !== u.id) setMust(null)
  }

  const fetchProfile = async (userId: string) => {
    const { data } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .single()

    if (data) {
      setProfile({
        id: data.id,
        full_name: data.full_name,
        email: data.email,
        role: data.role || 'administrative_assistant',
        company_access: data.company_access || [],
      })
    }
  }

  const refreshProfile = async () => {
    if (user) await fetchProfile(user.id)
  }

  /**
   * An invitation or reset link in the address: did supabase-js turn it into
   * this session? (src/linkCheck.ts.) Confirmed, the flag is armed; refused,
   * the application removes the link from the address itself; unanswered, the
   * link is LEFT in the address, for Pokušaj ponovo, and nothing else.
   */
  const checkLink = async (reason: SetPasswordReason) => {
    let verdict: LinkVerdict
    let linkUser: User | null = null
    try {
      const resolved = await supabase.auth.initialize()
      const { data } = await supabase.auth.getSession()
      linkUser = data.session?.user ?? null
      verdict = judgeLink({ resolved }, !!data.session, window.location.hash)
    } catch (threw) {
      verdict = judgeLink({ threw }, false, window.location.hash)
    }
    if (verdict === 'confirmed' && linkUser) {
      setMust({ reason, userId: linkUser.id })
      cleanAddress()           // supabase-js left `#`; an ordinary route goes there
      setLinkProblem(null)
    } else if (verdict === 'refused') {
      cleanAddress()
      setLinkProblem({ kind: 'refused', code: null, description: null })
    } else {
      linkProblemIsUnchecked.current = true
      setLinkProblem({ kind: 'unchecked' })
    }
    checkingLink.current = false
  }

  useEffect(() => {
    const settle = linkToCheck ? checkLink(linkToCheck) : Promise.resolve()
    settle.then(() => supabase.auth.getSession()).then(({ data: { session } }) => {
      const u = session?.user ?? null
      dropFlagNotFor(u)
      setUser(u)
      // An unchecked link is dealt with first: nobody's data is read under it.
      const hold = mustSetPasswordRef.current || linkProblemIsUnchecked.current
      if (u && !hold) fetchProfile(u.id).finally(() => setLoading(false))
      else setLoading(false)
    })

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      const u = session?.user ?? null
      // The session is gone: the flag goes with it, in this same callback, so
      // no screen is ever drawn with the flag and without the session.
      if (event === 'SIGNED_OUT') setMust(null)
      // auth-js says this only once a recovery link has become the session.
      else if (event === 'PASSWORD_RECOVERY' && u) setMust({ reason: 'recovery', userId: u.id })
      // Another tab may have signed somebody else in: their session is not
      // this flag's person.
      else dropFlagNotFor(u)
      setUser(u)
      if (checkingLink.current) return
      if (u && !mustSetPasswordRef.current && !linkProblemIsUnchecked.current) fetchProfile(u.id)
      else setProfile(null)
    })

    return () => subscription.unsubscribe()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const signOut = async () => {
    await supabase.auth.signOut()
    setProfile(null)
  }

  const signOutHere = async (): Promise<boolean> => {
    try {
      const { error } = await supabase.auth.signOut({ scope: 'local' })
      if (error) return false
      const { data } = await supabase.auth.getSession()
      if (data.session) return false
    } catch {
      return false
    }
    setUser(null)
    setProfile(null)
    setMust(null)
    return true
  }

  const leaveLinkProblem = () => {
    if (!user && mustSetPasswordRef.current) setMust(null)
    const wasUnchecked = linkProblemIsUnchecked.current
    linkProblemIsUnchecked.current = false
    setLinkProblem(null)
    // A session held under an unchecked link was not read: read it now.
    if (wasUnchecked && user && !mustSetPasswordRef.current) fetchProfile(user.id)
  }

  const setPasswordFinished = () => {
    setMust(null)
    if (user) fetchProfile(user.id)
  }

  const role = profile?.role ?? null

  // ── Permission helpers ──────────────────────────────────
  const canEdit = role !== null && role !== 'manager'
  const canDelete = role === 'administrator' || role === 'owner'
  const canViewReports = true
  const canManageSettings = role === 'administrator'
  const canManageUsers = role === 'administrator'

  const hasCompanyAccess = (companyId: string): boolean => {
    if (!profile) return false
    if (role === 'administrator' || role === 'owner') return true
    return profile.company_access.includes(companyId)
  }

  return (
    <AuthContext.Provider value={{
      user, profile, role, loading, signOut,
      canEdit, canDelete, canViewReports,
      canManageSettings, canManageUsers,
      hasCompanyAccess, refreshProfile,
      mustSetPassword, setPasswordFinished, linkProblem, leaveLinkProblem, signOutHere,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)