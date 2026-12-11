import type { ProjectDomain } from '../types/models'

/** The areas a faculty member can choose; the same list as the project areas. */
export const SPECIALIZATIONS: { id: ProjectDomain; label: string }[] = [
  { id: 'ai_ml', label: 'AI / ML' },
  { id: 'web', label: 'Web / Full stack' },
  { id: 'mobile', label: 'Mobile' },
  { id: 'iot', label: 'IoT' },
  { id: 'data', label: 'Data' },
  { id: 'other', label: 'Other' },
]
export const DEFAULT_CAPACITY = 15
export const MAX_SPECIALIZATIONS = 3
export const specializationLabel = (id: ProjectDomain) => SPECIALIZATIONS.find(item => item.id === id)?.label ?? id

export const DOMAIN_ACCESS_MESSAGE = 'This student belongs to a domain outside your registered specialization. You can only conduct sessions for students within your assigned domains.'

const DOMAIN_ALIASES: Record<string, string> = {
  ai_ml: 'ai_ml', aiml: 'ai_ml', ai: 'ai_ml', ml: 'ai_ml',
  artificial_intelligence: 'ai_ml', machine_learning: 'ai_ml', deep_learning: 'ai_ml',
  web: 'web', web_application: 'web', web_applications: 'web', web_app: 'web', web_apps: 'web',
  full_stack: 'web', fullstack: 'web', frontend: 'web', front_end: 'web', backend: 'web', back_end: 'web',
  mobile: 'mobile', mobile_application: 'mobile', mobile_applications: 'mobile', mobile_app: 'mobile', android: 'mobile', ios: 'mobile',
  iot: 'iot', internet_of_things: 'iot',
  data: 'data', data_science: 'data', datascience: 'data', data_analytics: 'data', analytics: 'data',
  other: 'other',
}

/** Canonical domain code for a stored or free-text domain value; '' when missing. Mirrors server/store.mjs. */
export function normalizeDomain(value: unknown): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.trim().toLowerCase().replace(/[\s/-]+/g, '_')
  return DOMAIN_ALIASES[cleaned] ?? cleaned
}

/** True when the project domain matches any one of the faculty member's specializations. No areas means no access. */
export function facultyDomainEligible(specializations: readonly string[] | undefined | null, domain: unknown): boolean {
  if (!specializations?.length) return false
  const target = normalizeDomain(domain)
  return target !== '' && specializations.some(specialization => normalizeDomain(specialization) === target)
}

export interface MentorCandidate { id: string; createdAt: string; specializations: ProjectDomain[]; capacity: number; load: number; department?: string }

/** Department names are compared without case or extra spaces. Empty names never match. */
const normal = (value?: string) => (value ?? '').trim().toLowerCase()
export const sameDepartment = (a?: string, b?: string) => normal(a) !== '' && normal(a) === normal(b)

/**
 * Picks the faculty mentor for a new project. The server (server/store.mjs) uses the same rules.
 * Only faculty from the student's own department can be chosen, and only while they are under their limit.
 * The first group that is not empty wins, and inside it the faculty member with the fewest projects:
 * 1. Same department and same specialization.
 * 2. Same department, any specialization.
 * Ties go to the faculty member who signed up first. When nobody fits (no department, no one from that
 * department, or all of them full) the result is null and the project waits for a mentor.
 * `department` is the student's branch.
 */
export function pickMentor<T extends MentorCandidate>(faculty: T[], domain: ProjectDomain, department?: string): T | null {
  const open = faculty.filter(item => item.load < item.capacity)
  const area = (item: T) => item.specializations.includes(domain)
  const home = open.filter(item => sameDepartment(item.department, department))
  const pool = [home.filter(area), home].find(group => group.length) ?? []
  if (!pool.length) return null
  return pool.reduce((best, item) => item.load < best.load || (item.load === best.load && item.createdAt < best.createdAt) ? item : best)
}
