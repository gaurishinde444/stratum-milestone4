/**
 * Account registration, sign-in and sign-out.
 *
 * Demo mode keeps accounts in this browser's localStorage with salted SHA-256 password hashes.
 * That is NOT real security — anyone with access to the device can read the data — so it exists
 * only to demo the flow. With VITE_API_BASE_URL set, the backend owns accounts and issues tokens.
 */
import { load, newId, save } from '../lib/storage'
import type { AuthSession, FacultyMember, FacultyProfile, ProjectDomain, User, UserRole } from '../types/models'
import { DEFAULT_CAPACITY, MAX_SPECIALIZATIONS } from '../lib/mentorAssignment'
import { ApiError, http, isDemoMode } from './http'
import { getSession, setSession } from './session'

export interface RegisterInput { name: string; email: string; password: string; role?: UserRole; facultyCode?: string; specializations?: ProjectDomain[]; capacity?: number; department?: string }

/**
 * Faculty sign-up code for demo mode (this browser only). With the server backend the code is
 * FACULTY_ACCESS_CODE in the backend .env instead, and this value is not used.
 */
export const DEMO_FACULTY_CODE = 'STRATUM-FACULTY'
export interface SignInInput { email: string; password: string }

interface DemoAccount extends User { salt: string; passwordHash: string; specializations?: ProjectDomain[]; capacity?: number; department?: string }

const ACCOUNTS_KEY = 'demo-accounts'
const readAccounts = () => load<DemoAccount[]>(ACCOUNTS_KEY, [])
const normaliseEmail = (email: string) => email.trim().toLowerCase()
const toUser = ({ id, name, email, createdAt, role }: DemoAccount): User => ({ id, name, email, createdAt, role: role ?? 'student' })
/** Demo accounts of students only, for the faculty dashboard. */
export const demoStudentAccounts = (): User[] => readAccounts().filter(account => (account.role ?? 'student') === 'student').map(toUser)
/** Demo faculty accounts with their areas and limit (load is counted by the caller). */
export const demoFacultyAccounts = (): Omit<FacultyMember, 'load'>[] => readAccounts().filter(account => account.role === 'faculty')
  .map(account => ({ id: account.id, name: account.name, createdAt: account.createdAt, specializations: account.specializations ?? [], capacity: account.capacity ?? DEFAULT_CAPACITY, department: account.department ?? '' }))
export function saveDemoFacultyProfile(userId: string, profile: FacultyProfile & { name?: string }) {
  save(ACCOUNTS_KEY, readAccounts().map(account => account.id === userId ? { ...account, ...profile } : account))
}

/** Same checks as the server: 1–3 areas, a limit of 1–60 students and a department. */
export function checkFacultyProfile(profile: Partial<FacultyProfile>): FacultyProfile {
  const specializations = [...new Set(profile.specializations ?? [])]
  if (!specializations.length) throw new ApiError('Choose at least one specialization.', 422)
  if (specializations.length > MAX_SPECIALIZATIONS) throw new ApiError(`Choose at most ${MAX_SPECIALIZATIONS} specializations.`, 422)
  const capacity = profile.capacity ?? DEFAULT_CAPACITY
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 60) throw new ApiError('The student limit must be between 1 and 60.', 422)
  const department = (profile.department ?? '').trim()
  if (department.length < 2) throw new ApiError('Enter your department.', 422)
  if (department.length > 80) throw new ApiError('Keep the department under 80 characters.', 422)
  return { specializations, capacity, department }
}

async function hashPassword(password: string, salt: string) {
  const data = new TextEncoder().encode(`${salt}:${password}`)
  if (!globalThis.crypto?.subtle) throw new ApiError('Secure sign-in needs HTTPS or localhost. Open the app via http://localhost.')
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

export const auth = {
  async register(input: RegisterInput): Promise<User> {
    const email = normaliseEmail(input.email)
    const role: UserRole = input.role ?? 'student'
    if (!isDemoMode) {
      const session = await http<AuthSession>('/auth/register', { method: 'POST', body: JSON.stringify({ name: input.name, email, password: input.password, role, ...(role === 'faculty' ? { facultyCode: input.facultyCode ?? '', specializations: input.specializations ?? [], capacity: input.capacity ?? DEFAULT_CAPACITY, department: input.department ?? '' } : {}) }) })
      setSession(session)
      return session.user
    }
    const accounts = readAccounts()
    if (accounts.some(a => a.email === email)) throw new ApiError('An account with this email already exists.', 409)
    if (role === 'faculty' && input.facultyCode?.trim() !== DEMO_FACULTY_CODE) throw new ApiError('The faculty access code is not correct.', 403)
    const profile = role === 'faculty' ? checkFacultyProfile(input) : {}
    const salt = newId('salt')
    const account: DemoAccount = { id: newId('usr'), name: input.name.trim(), email, createdAt: new Date().toISOString(), role, ...profile, salt, passwordHash: await hashPassword(input.password, salt) }
    save(ACCOUNTS_KEY, [...accounts, account])
    setSession({ user: toUser(account), token: newId('demo') })
    return toUser(account)
  },

  async signIn(input: SignInInput): Promise<User> {
    const email = normaliseEmail(input.email)
    if (!isDemoMode) {
      const session = await http<AuthSession>('/auth/login', { method: 'POST', body: JSON.stringify({ email, password: input.password }) })
      setSession(session)
      return session.user
    }
    const account = readAccounts().find(a => a.email === email)
    // Same message for unknown email and wrong password, so the form doesn't reveal which accounts exist.
    if (!account || account.passwordHash !== await hashPassword(input.password, account.salt)) throw new ApiError('Email or password is incorrect.', 401)
    setSession({ user: toUser(account), token: newId('demo') })
    return toUser(account)
  },

  /** Ask the authenticated backend to email a one-time reset link. */
  async requestPasswordReset(rawEmail: string): Promise<{ message: string }> {
    if (isDemoMode) throw new ApiError('Email password recovery needs the authenticated backend and SMTP settings. Demo accounts are stored only in this browser.',503)
    return http<{message:string}>('/auth/forgot-password',{method:'POST',body:JSON.stringify({email:normaliseEmail(rawEmail)})})
  },

  /** Complete password recovery using the token from the email link. */
  async resetPasswordWithToken(token: string,password: string): Promise<{ message: string }> {
    if (isDemoMode) throw new ApiError('Email password recovery is unavailable in demo mode.',503)
    return http<{message:string}>('/auth/reset-password',{method:'POST',body:JSON.stringify({token,password})})
  },

  /** Keeps the signed-in account's name in step with the profile (the email never changes after sign-up). */
  async updateAccount(userId: string, changes: { name: string }): Promise<User> {
    const session = getSession()
    if (!session || session.user.id !== userId) throw new ApiError('Please sign in again.', 401)
    const name = changes.name.trim()
    if (isDemoMode) save(ACCOUNTS_KEY, readAccounts().map(a => a.id === userId ? { ...a, name } : a))
    const user = { ...session.user, name }
    if (name !== session.user.name) setSession({ ...session, user })
    return user
  },

  /** Changes the password of a signed-in demo account, after checking the current one. */
  async changePassword(userId: string, current: string, next: string): Promise<void> {
    if (!isDemoMode) throw new ApiError('Changing your password is not available yet.', 501)
    const accounts = readAccounts()
    const account = accounts.find(a => a.id === userId)
    if (!account || account.passwordHash !== await hashPassword(current, account.salt)) throw new ApiError('That is not your current password.', 401)
    const salt = newId('salt')
    const passwordHash = await hashPassword(next, salt)
    save(ACCOUNTS_KEY, accounts.map(a => a.id === userId ? { ...a, salt, passwordHash } : a))
  },

  async signOut(): Promise<void> {
    if (!isDemoMode) await http<void>('/auth/logout', { method: 'POST' }).catch(() => undefined)
    setSession(null)
  },
}
