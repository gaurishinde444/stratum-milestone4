/**
 * Single entry point for data access. With VITE_API_BASE_URL set, calls the backend
 * (contract in docs/ARCHITECTURE.md); otherwise runs fully in the browser in demo mode.
 * Pages only ever import `api`, so switching to the real backend needs no UI changes.
 * All data belongs to the signed-in user.
 */
import { assessSkills } from '../lib/skills'
import { runProjectAnalysis } from '../agents/engine'
import { load, newId, remove, save } from '../lib/storage'
import type { DoubtSession, DoubtSessionNotification, FacultyInsight, FacultyMember, FacultyNote, FacultyProfile, FacultyProjectView, GalleryImage, MentorMessage, MentorSummary, MilestoneProgress, MilestoneStatus, NewProjectIdea, PipelineRun, Proficiency, ProjectIdea, ProjectReport, StudentProfile, WorkspaceResult, YouTubeVideo } from '../types/models'
import type { QuizQuestion } from '../lib/questionBank'
import { completeDemoRun, deleteDemoRuns, getDemoRun, storeDemoRun, triggerDemoRun } from './demoPipeline'
import { buildLocalMentorReply } from '../lib/mentor'
import { adjustPlanForProgress } from '../lib/progress'
import { makeProjectReport, type ReportKind } from '../lib/reportGeneration'
import { ApiError, http, isDemoMode } from './http'
import { getSession } from './session'
import { notifyDataChanged } from '../lib/dataEvents'
import { auth, checkFacultyProfile, demoFacultyAccounts, demoStudentAccounts, saveDemoFacultyProfile } from './auth'
import { pickMentor, DOMAIN_ACCESS_MESSAGE, facultyDomainEligible } from '../lib/mentorAssignment'
import { projectHealth } from '../lib/health'
import { buildLocalMentorSummary, parseCheckIn } from '../lib/mentorSummary'

export { ApiError, isDemoMode }

export type ProfileInput = Omit<StudentProfile, 'id' | 'userId' | 'assessment' | 'createdAt' | 'updatedAt'>
export type { MilestoneProgress, MilestoneStatus } from '../types/models'
export type MilestoneUpdateResult = { progress: MilestoneProgress; adjustmentRun?: PipelineRun; adjustmentUnavailable?: string }

const userId = () => {
  const id = getSession()?.user.id
  if (!id) throw new ApiError('Please sign in to continue.', 401)
  return id
}
// In live mode the backend is authoritative. A cached profile may belong to an
// earlier project copy/database and make student-scoped routes return 404.
const currentStudentProfile = async () => isDemoMode ? api.getProfile() : api.loadProfile()
// Local cache keys are per user, so accounts on a shared device never see each other's data.
const profileKey = (uid: string) => `profile:${uid}`
const projectsKey = (uid: string) => `projects:${uid}`
const milestoneKey = (uid: string, projectId: string) => `milestone-progress:${uid}:${projectId}`
const readProjects = (uid: string) => load<ProjectIdea[]>(projectsKey(uid), [])
const cacheProject = (uid: string, project: ProjectIdea) => save(projectsKey(uid), [project, ...readProjects(uid).filter(p => p.id !== project.id)])
const summaryKey = (projectId: string) => `mentor-summary:${projectId}`
const notesKey = (projectId: string) => `faculty-notes:${projectId}`
const readNotes = (projectId: string) => load<FacultyNote[]>(notesKey(projectId), [])

async function triggerBuiltInServerRun(projectId: string): Promise<PipelineRun> {
  const project = await api.getProject(projectId)
  const profile = await currentStudentProfile()
  if (!project || !profile) throw new ApiError('Could not load your project and profile for the built-in analysis.', 404)
  const results = runProjectAnalysis(project, profile)
  const run = await http<PipelineRun>(`/projects/${encodeURIComponent(projectId)}/pipeline-runs/demo`, {
    method: 'POST',
    body: JSON.stringify({ results }),
  })
  notifyDataChanged()
  return run
}

const requireFaculty = () => {
  const session = getSession()
  if (!session) throw new ApiError('Please sign in to continue.', 401)
  if (session.user.role !== 'faculty') throw new ApiError('Only faculty accounts can open the faculty dashboard.', 403)
  return session.user
}

// ── Demo faculty mentors: same rules as the server, kept in this browser. ──
type Assignment = { facultyId: string; method: 'auto' | 'manual'; assignedAt: string }
const ASSIGNMENTS_KEY = 'mentor-assignments'
const DEMO_DOUBT_SESSIONS = 'shared-doubt-sessions'
const DEMO_DOUBT_NOTIFICATIONS = 'shared-doubt-session-notifications'
function saveDemoDoubtNotifications(session: DoubtSession, actorName: string, event: DoubtSessionNotification['event'], message: string) {
  const studentAccount = demoStudentAccounts().find(account => readProjects(account.id).some(project => project.id === session.projectId))
  const recipients = [...new Set([session.facultyId, studentAccount?.id].filter((id): id is string => Boolean(id)))]
  const stamp = new Date().toISOString()
  const actorId = getSession()?.user.id
  const notices: DoubtSessionNotification[] = recipients.map(recipientId => ({
    id: newId('dnotice'), recipientId, actorId, sessionId: session.id, projectId: session.projectId, projectTitle: session.projectTitle,
    studentId: session.studentId, studentName: session.studentName, scheduledAt: session.scheduledAt ?? stamp,
    requestedScheduledAt: session.requestedScheduledAt, changeRequestStatus: session.changeRequestStatus ?? 'none',
    topic: session.topic, studentDecision: session.studentDecision, facultyDecision: session.facultyDecision,
    actorName, event, message, createdAt: stamp, readAt: null,
  }))
  save(DEMO_DOUBT_NOTIFICATIONS, [...notices, ...load<DoubtSessionNotification[]>(DEMO_DOUBT_NOTIFICATIONS, [])])
}

function demoMembers(assignments: Record<string, Assignment>): FacultyMember[] {
  const counts = new Map<string, number>()
  for (const item of Object.values(assignments)) counts.set(item.facultyId, (counts.get(item.facultyId) ?? 0) + 1)
  return demoFacultyAccounts().map(member => ({ ...member, load: counts.get(member.id) ?? 0 }))
}

/** Gives every demo project without a mentor to the best faculty member, oldest project first. */
function demoAssignments(): Record<string, Assignment> {
  const saved = load<Record<string, Assignment>>(ASSIGNMENTS_KEY, {})
  const facultyIds = new Set(demoFacultyAccounts().map(member => member.id))
  // The student's branch (or older "course" text) decides the department match.
  const projects = demoStudentAccounts().flatMap(account => {
    const profile = load<StudentProfile | null>(profileKey(account.id), null)
    return readProjects(account.id).map(project => ({ ...project, department: profile?.branch || profile?.course || '' }))
  }).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  const assignments: Record<string, Assignment> = {}
  for (const project of projects) if (saved[project.id] && facultyIds.has(saved[project.id].facultyId)) assignments[project.id] = saved[project.id]
  for (const project of projects) {
    if (assignments[project.id]) continue
    const mentor = pickMentor(demoMembers(assignments), project.domain, project.department)
    if (mentor) assignments[project.id] = { facultyId: mentor.id, method: 'auto', assignedAt: new Date().toISOString() }
  }
  if (JSON.stringify(assignments) !== JSON.stringify(saved)) save(ASSIGNMENTS_KEY, assignments)
  return assignments
}

const demoMentorOf = (projectId: string, assignments = demoAssignments()) => {
  const facultyId = assignments[projectId]?.facultyId
  const member = facultyId ? demoFacultyAccounts().find(item => item.id === facultyId) : undefined
  return member ? { id: member.id, name: member.name } : null
}

/** Every demo student's projects in this browser, shaped like the server's faculty view. */
function allDemoFacultyProjects(withDetail: boolean): FacultyProjectView[] {
  const assignments = demoAssignments()
  return demoStudentAccounts().flatMap(account => {
    const profile = load<StudentProfile | null>(profileKey(account.id), null)
    return readProjects(account.id).map(project => {
      const messages = load<MentorMessage[]>(`mentor:${project.id}`, [])
      const studentMessages = messages.filter(message => message.role === 'student')
      const checkIns = studentMessages.filter(message => parseCheckIn(message)).reverse()
      const view: FacultyProjectView = {
        project,
        student: { id: profile?.id ?? account.id, name: account.name, email: account.email, rollNumber: profile?.rollNumber ?? null, course: profile?.course, year: profile?.year, weeklyHours: profile?.weeklyHours },
        run: project.latestRunId ? getDemoRun(project.latestRunId) : null,
        progress: load<MilestoneProgress[]>(milestoneKey(account.id, project.id), []),
        lastMessageAt: studentMessages.at(-1)?.createdAt ?? null,
        lastCheckInAt: checkIns[0]?.createdAt ?? null,
        summary: load<MentorSummary | null>(summaryKey(project.id), null),
        mentor: demoMentorOf(project.id, assignments),
      }
      return withDetail ? { ...view, checkIns: checkIns.slice(0, 8), recentMessages: messages.slice(-12), notes: readNotes(project.id) } : view
    })
  }).sort((a, b) => Date.parse(b.project.createdAt) - Date.parse(a.project.createdAt))
}

/** The signed-in faculty member's currently saved areas (demo store); no areas means no access. */
const demoCurrentSpecializations = () => {
  const user = getSession()?.user
  return user ? demoFacultyAccounts().find(member => member.id === user.id)?.specializations ?? [] : []
}
const demoDomainEligible = (domain: unknown) => facultyDomainEligible(demoCurrentSpecializations(), domain)
/** Demo projects restricted to the signed-in faculty member's specialization domains. */
function demoFacultyProjects(withDetail: boolean): FacultyProjectView[] {
  const specializations = demoCurrentSpecializations()
  return allDemoFacultyProjects(withDetail).filter(view => facultyDomainEligible(specializations, view.project.domain))
}
const demoProjectDomain = (projectId: string) => allDemoFacultyProjects(false).find(view => view.project.id === projectId)?.project.domain
function assertDemoFacultyProject(projectId: string): FacultyProjectView {
  const view = allDemoFacultyProjects(false).find(item => item.project.id === projectId)
  if (!view) throw new ApiError('Project not found.', 404)
  if (!demoDomainEligible(view.project.domain)) throw new ApiError(DOMAIN_ACCESS_MESSAGE, 403)
  return view
}
function assertDemoFacultySessionDomain(projectId: string) {
  if (!demoDomainEligible(demoProjectDomain(projectId))) throw new ApiError(DOMAIN_ACCESS_MESSAGE, 403)
}

export const api = {
  // ── Faculty monitoring (read-only) ──

  async listDoubtSessions(): Promise<DoubtSession[]> {
    const session = getSession()
    if (!session) throw new ApiError('Please sign in to continue.', 401)
    if (!isDemoMode) {
      if (session.user.role === 'faculty') return http<DoubtSession[]>('/faculty/doubt-sessions')
      const profile = await currentStudentProfile()
      if (!profile) throw new ApiError('Create your student profile before viewing doubt sessions.', 404)
      return http<DoubtSession[]>(`/students/${profile.id}/doubt-sessions`)
    }
    const stored = load<DoubtSession[]>(DEMO_DOUBT_SESSIONS, [])
    const all = stored.map(item => item.facultyDecision === 'pending' ? { ...item, facultyDecision: 'accepted' as const, status: item.studentDecision === 'accepted' ? 'accepted' as const : item.studentDecision === 'rejected' ? 'rejected' as const : item.status === 'completed' ? 'completed' as const : 'pending' as const } : item)
    if (all.some((item, index) => item !== stored[index])) save(DEMO_DOUBT_SESSIONS, all)
    if (session.user.role === 'faculty') {
      const domains = new Map(allDemoFacultyProjects(false).map(view => [view.project.id, view.project.domain]))
      const specializations = demoCurrentSpecializations()
      return all.filter(item => item.facultyId === session.user.id && facultyDomainEligible(specializations, domains.get(item.projectId)))
    }
    const profile = api.getProfile()
    return all.filter(item => item.studentId === profile?.id)
  },

  async listDoubtSessionNotifications(): Promise<DoubtSessionNotification[]> {
    const session = getSession()
    if (!session) throw new ApiError('Please sign in to continue.', 401)
    if (!isDemoMode) {
      if (session.user.role === 'faculty') return http<DoubtSessionNotification[]>('/faculty/doubt-notifications')
      const profile = await currentStudentProfile()
      if (!profile) throw new ApiError('Create your student profile before viewing notifications.', 404)
      return http<DoubtSessionNotification[]>(`/students/${profile.id}/doubt-notifications`)
    }
    const domains = new Map(allDemoFacultyProjects(false).map(view => [view.project.id, view.project.domain]))
    const specializations = demoCurrentSpecializations()
    return load<DoubtSessionNotification[]>(DEMO_DOUBT_NOTIFICATIONS, []).filter(item => item.recipientId === session.user.id && (session.user.role !== 'faculty' || facultyDomainEligible(specializations, domains.get(item.projectId))))
  },

  async markDoubtSessionNotificationRead(id: string): Promise<void> {
    const session = getSession()
    if (!session) throw new ApiError('Please sign in to continue.', 401)
    if (!isDemoMode) {
      if (session.user.role === 'faculty') return http<void>(`/faculty/doubt-notifications/${encodeURIComponent(id)}/read`, { method: 'PUT' })
      const profile = await currentStudentProfile()
      if (!profile) throw new ApiError('Create your student profile before viewing notifications.', 404)
      return http<void>(`/students/${profile.id}/doubt-notifications/${encodeURIComponent(id)}/read`, { method: 'PUT' })
    }
    const items = load<DoubtSessionNotification[]>(DEMO_DOUBT_NOTIFICATIONS, [])
    if (session.user.role === 'faculty') {
      const notice = items.find(item => item.id === id && item.recipientId === session.user.id)
      if (notice && !demoDomainEligible(demoProjectDomain(notice.projectId))) throw new ApiError('Notification not found.', 404)
    }
    save(DEMO_DOUBT_NOTIFICATIONS, items.map(item => item.id === id && item.recipientId === session.user.id ? { ...item, readAt: new Date().toISOString() } : item))
    notifyDataChanged()
  },

  async markAllDoubtSessionNotificationsRead(): Promise<void> {
    const session = getSession()
    if (!session) throw new ApiError('Please sign in to continue.', 401)
    if (!isDemoMode) {
      if (session.user.role === 'faculty') return http<void>('/faculty/doubt-notifications/read-all', { method: 'POST' })
      const profile = await currentStudentProfile()
      if (!profile) throw new ApiError('Create your student profile before viewing notifications.', 404)
      return http<void>(`/students/${profile.id}/doubt-notifications/read-all`, { method: 'POST' })
    }
    const now = new Date().toISOString()
    const items = load<DoubtSessionNotification[]>(DEMO_DOUBT_NOTIFICATIONS, [])
    save(DEMO_DOUBT_NOTIFICATIONS, items.map(item => item.recipientId === session.user.id && (session.user.role !== 'faculty' || demoDomainEligible(demoProjectDomain(item.projectId))) ? { ...item, readAt: item.readAt ?? now } : item))
    notifyDataChanged()
  },

  async createDoubtSession(projectId: string, topic: string, scheduledAt: string): Promise<DoubtSession> {
    const faculty = requireFaculty()
    if (!isDemoMode) return http<DoubtSession>('/faculty/doubt-sessions', { method: 'POST', body: JSON.stringify({ projectId, topic, scheduledAt }) })
    const row = allDemoFacultyProjects(false).find(item => item.project.id === projectId)
    if (!row) throw new ApiError('Project not found for this faculty account.', 404)
    if (!demoDomainEligible(row.project.domain)) throw new ApiError(DOMAIN_ACCESS_MESSAGE, 403)
    if (row.mentor && row.mentor.id !== faculty.id) throw new ApiError('Only the assigned faculty member can schedule a doubt session.', 403)
    const stamp = new Date().toISOString()
    if (!row.mentor) save(ASSIGNMENTS_KEY, { ...demoAssignments(), [projectId]: { facultyId: faculty.id, method: 'manual', assignedAt: stamp } })
    const item: DoubtSession = { id: newId('doubt'), projectId, studentId: row.student.id, studentName: row.student.name, projectTitle: row.project.title, topic, scheduledAt, requestedAt: stamp, status: 'pending', studentDecision: 'pending', facultyDecision: 'accepted', facultyId: faculty.id, facultyName: faculty.name, updatedAt: stamp, changeRequestStatus: 'none' }
    save(DEMO_DOUBT_SESSIONS, [item, ...load<DoubtSession[]>(DEMO_DOUBT_SESSIONS, [])])
    saveDemoDoubtNotifications(item, faculty.name, 'scheduled', `${faculty.name} scheduled a doubt session for ${row.project.title}: ${topic}.`)
    notifyDataChanged()
    return item
  },

  async decideDoubtSession(id: string, decision: 'accepted' | 'rejected'): Promise<DoubtSession> {
    const session = getSession()
    if (!session) throw new ApiError('Please sign in to continue.', 401)
    if (!isDemoMode) {
      if (session.user.role === 'faculty') return http<DoubtSession>(`/faculty/doubt-sessions/${encodeURIComponent(id)}/decision`, { method: 'PUT', body: JSON.stringify({ decision }) })
      const profile = await currentStudentProfile()
      if (!profile) throw new ApiError('Create your student profile before responding to doubt sessions.', 404)
      return http<DoubtSession>(`/students/${profile.id}/doubt-sessions/${encodeURIComponent(id)}/decision`, { method: 'PUT', body: JSON.stringify({ decision }) })
    }
    const all = load<DoubtSession[]>(DEMO_DOUBT_SESSIONS, [])
    const current = all.find(item => item.id === id)
    if (!current) throw new ApiError('Doubt session not found.', 404)
    const studentSide = session.user.role === 'student' && current.studentId === api.getProfile()?.id
    const facultySide = session.user.role === 'faculty' && current.facultyId === session.user.id
    if (!studentSide && !facultySide) throw new ApiError('You cannot respond to this doubt session.', 403)
    if (facultySide) assertDemoFacultySessionDomain(current.projectId)
    const field = studentSide ? 'studentDecision' : 'facultyDecision'
    if (current[field] !== 'pending') throw new ApiError('Your response has already been recorded.', 409)
    const updated = { ...current, [field]: decision, updatedAt: new Date().toISOString(), ...(decision === 'rejected' ? { requestedScheduledAt: undefined, changeRequestStatus: 'none' as const } : {}) }
    updated.status = updated.studentDecision === 'rejected' || updated.facultyDecision === 'rejected' ? 'rejected' : updated.studentDecision === 'accepted' && updated.facultyDecision === 'accepted' ? 'accepted' : 'pending'
    save(DEMO_DOUBT_SESSIONS, all.map(item => item.id === id ? updated : item))
    saveDemoDoubtNotifications(updated, session.user.name, decision, `${session.user.name} ${decision} the doubt session for ${updated.projectTitle}: ${updated.topic}.`)
    notifyDataChanged()
    return updated
  },

  async completeDoubtSession(id: string): Promise<DoubtSession> {
    const faculty = requireFaculty()
    if (!isDemoMode) return http<DoubtSession>(`/faculty/doubt-sessions/${encodeURIComponent(id)}/complete`, { method: 'POST' })
    const all = load<DoubtSession[]>(DEMO_DOUBT_SESSIONS, [])
    const current = all.find(item => item.id === id)
    if (!current || current.facultyId !== faculty.id) throw new ApiError('Doubt session not found.', 404)
    assertDemoFacultySessionDomain(current.projectId)
    if (current.studentDecision !== 'accepted' || current.facultyDecision !== 'accepted') throw new ApiError('Both participants must accept before completing the session.', 409)
    if (current.changeRequestStatus === 'pending') throw new ApiError('Resolve the pending time change request before completing this session.', 409)
    const updated = { ...current, status: 'completed' as const, updatedAt: new Date().toISOString() }
    save(DEMO_DOUBT_SESSIONS, all.map(item => item.id === id ? updated : item))
    saveDemoDoubtNotifications(updated, faculty.name, 'completed', `${faculty.name} marked the doubt session for ${updated.projectTitle} as completed: ${updated.topic}.`)
    notifyDataChanged()
    return updated
  },

  async requestDoubtSessionTimeChange(id: string, requestedScheduledAt: string): Promise<DoubtSession> {
    const session = getSession()
    if (!session || session.user.role !== 'student') throw new ApiError('Only a signed-in student can request a new time.', 403)
    if (!isDemoMode) {
      const profile = await currentStudentProfile()
      if (!profile) throw new ApiError('Create your student profile before requesting a time change.', 404)
      return http<DoubtSession>(`/students/${profile.id}/doubt-sessions/${encodeURIComponent(id)}/change-request`, { method: 'POST', body: JSON.stringify({ requestedScheduledAt }) })
    }
    const all = load<DoubtSession[]>(DEMO_DOUBT_SESSIONS, [])
    const current = all.find(item => item.id === id)
    if (!current || current.studentId !== api.getProfile()?.id) throw new ApiError('Doubt session not found.', 404)
    if (current.status === 'completed' || current.status === 'rejected') throw new ApiError('This session is no longer available to change.', 409)
    if (current.changeRequestStatus === 'pending') throw new ApiError('A time change request is already waiting for faculty.', 409)
    const updated = { ...current, requestedScheduledAt, changeRequestStatus: 'pending' as const, updatedAt: new Date().toISOString() }
    save(DEMO_DOUBT_SESSIONS, all.map(item => item.id === id ? updated : item))
    saveDemoDoubtNotifications(updated, session.user.name, 'change_requested', `${session.user.name} requested a new time for the doubt session on ${updated.projectTitle}: ${new Date(requestedScheduledAt).toLocaleString()}.`)
    notifyDataChanged()
    return updated
  },

  async respondToDoubtSessionTimeChange(id: string, decision: 'accepted' | 'rejected'): Promise<DoubtSession> {
    const faculty = requireFaculty()
    if (!isDemoMode) return http<DoubtSession>(`/faculty/doubt-sessions/${encodeURIComponent(id)}/change-request`, { method: 'PUT', body: JSON.stringify({ decision }) })
    const all = load<DoubtSession[]>(DEMO_DOUBT_SESSIONS, [])
    const current = all.find(item => item.id === id)
    if (!current || current.facultyId !== faculty.id) throw new ApiError('Doubt session not found.', 404)
    assertDemoFacultySessionDomain(current.projectId)
    if (current.changeRequestStatus !== 'pending' || !current.requestedScheduledAt) throw new ApiError('There is no pending time change request.', 409)
    const updated: DoubtSession = { ...current, scheduledAt: decision === 'accepted' ? current.requestedScheduledAt : current.scheduledAt, requestedScheduledAt: undefined, changeRequestStatus: 'none', updatedAt: new Date().toISOString() }
    save(DEMO_DOUBT_SESSIONS, all.map(item => item.id === id ? updated : item))
    saveDemoDoubtNotifications(updated, faculty.name, decision === 'accepted' ? 'change_accepted' : 'change_rejected', decision === 'accepted' ? `${faculty.name} accepted the requested time for ${updated.projectTitle}.` : `${faculty.name} declined the requested time change for ${updated.projectTitle}; the original slot remains scheduled.`)
    notifyDataChanged()
    return updated
  },

  /** Every student project with its blueprint, progress and latest activity. Faculty only. */
  async listFacultyProjects(): Promise<FacultyProjectView[]> {
    requireFaculty()
    if (isDemoMode) return demoFacultyProjects(false)
    return http<FacultyProjectView[]>('/faculty/projects')
  },

  async askFacultyInsight(question: string, projects: {
    id: string
    health: {
      score: number
      status: 'on-track' | 'needs-attention' | 'at-risk'
      currentWeek: number
      overdueWeeks: number
      daysSinceActivity: number | null
      reasons: string[]
      milestonePercent: number
      milestonesDone: number
      milestonesTotal: number
    }
  }[]): Promise<FacultyInsight> {
    requireFaculty()
    if (isDemoMode) throw new ApiError('Live AI insights need the authenticated backend and an LLM_API_KEY.')
    return http<FacultyInsight>('/faculty/insights', { method: 'POST', body: JSON.stringify({ question, projects }) })
  },

  async getFacultyProject(projectId: string): Promise<FacultyProjectView | null> {
    requireFaculty()
    if (isDemoMode) {
      const view = allDemoFacultyProjects(true).find(item => item.project.id === projectId)
      if (!view) return null
      if (!demoDomainEligible(view.project.domain)) throw new ApiError(DOMAIN_ACCESS_MESSAGE, 403)
      return view
    }
    return http<FacultyProjectView>(`/faculty/projects/${encodeURIComponent(projectId)}`).catch(e => { if (e instanceof ApiError && e.status === 404) return null; throw e })
  },

  /**
   * Writes a fresh mentor summary. The server asks the summary agent; demo mode, or a server
   * without an AI key, builds one from the check-ins and progress instead.
   */
  async generateMentorSummary(view: FacultyProjectView): Promise<MentorSummary> {
    requireFaculty()
    const local = () => buildLocalMentorSummary(view.project.id, projectHealth({ project: view.project, run: view.run, progress: view.progress, lastMessageAt: view.lastMessageAt }), view.recentMessages ?? view.checkIns ?? [])
    if (isDemoMode) {
      if (!demoDomainEligible(view.project.domain)) throw new ApiError(DOMAIN_ACCESS_MESSAGE, 403)
      const summary = local()
      const saved = load<MentorSummary | null>(summaryKey(view.project.id), null)
      const content = (item: MentorSummary) => JSON.stringify([item.summary, item.completed, item.blockers, item.nextSteps, item.attention, item.attentionReason])
      // The rules give the same summary for the same data; keep the saved one and its time.
      if (saved && content(saved) === content(summary)) return { ...saved, unchanged: true }
      save(summaryKey(view.project.id), summary)
      return summary
    }
    try {
      return await http<MentorSummary>(`/faculty/projects/${encodeURIComponent(view.project.id)}/summary`, { method: 'POST' })
    } catch (error) {
      if (error instanceof ApiError && error.status === 503) return local()
      throw error
    }
  },

  /** Faculty: your areas, your student limit and how many projects you mentor now. */
  async getFacultyMe(): Promise<FacultyMember | null> {
    const faculty = requireFaculty()
    if (!isDemoMode) return http<FacultyMember | null>('/faculty/me')
    return demoMembers(demoAssignments()).find(member => member.id === faculty.id) ?? null
  },

  /** Faculty: change your areas and limit. Projects without a mentor are assigned again. */
  async updateFacultyMe(profile: FacultyProfile & { name?: string }): Promise<FacultyMember> {
    const faculty = requireFaculty()
    const sent = (profile.department ?? '').trim()
    const name = (profile.name ?? '').trim()
    if (!isDemoMode) {
      // The server checks the department (it may already be locked); here only the areas and the limit are checked.
      const checked = checkFacultyProfile({ specializations: profile.specializations, capacity: profile.capacity, department: sent || 'Unchanged' })
      const saved = await http<FacultyMember>('/faculty/me', { method: 'PUT', body: JSON.stringify({ ...checked, department: sent, ...(name ? { name } : {}) }) })
      if (name) await auth.updateAccount(faculty.id, { name: saved.name }).catch(() => undefined)
      return saved
    }
    // The department is set once (at sign-up) and then locked. Older accounts without one may set it now.
    const locked = (demoFacultyAccounts().find(member => member.id === faculty.id)?.department ?? '').trim()
    if (locked && sent && sent.toLowerCase() !== locked.toLowerCase()) throw new ApiError('The department is set at sign-up and cannot be changed.', 409)
    const checked = checkFacultyProfile({ specializations: profile.specializations, capacity: profile.capacity, department: locked || sent })
    saveDemoFacultyProfile(faculty.id, { ...checked, ...(name ? { name } : {}) })
    if (name) await auth.updateAccount(faculty.id, { name }).catch(() => undefined)
    return demoMembers(demoAssignments()).find(member => member.id === faculty.id)!
  },

  /** Faculty: every faculty member, for handing a student over. */
  async listFacultyMembers(): Promise<FacultyMember[]> {
    requireFaculty()
    if (!isDemoMode) return http<FacultyMember[]>('/faculty/members')
    return demoMembers(demoAssignments())
  },

  /** Faculty: hand your student over to another faculty member, or take an unassigned student yourself. */
  async setProjectMentor(projectId: string, facultyId: string): Promise<{ id: string; name: string }> {
    const faculty = requireFaculty()
    if (!isDemoMode) return http<{ id: string; name: string }>(`/faculty/projects/${encodeURIComponent(projectId)}/mentor`, { method: 'PUT', body: JSON.stringify({ facultyId }) })
    const assignments = demoAssignments()
    const view = allDemoFacultyProjects(false).find(item => item.project.id === projectId)
    if (!view) throw new ApiError('Project not found.', 404)
    const current = assignments[projectId]?.facultyId
    if (current && current !== faculty.id) throw new ApiError('Only the current mentor can hand over this student.', 403)
    if (!current && facultyId !== faculty.id) throw new ApiError('Take the student yourself first, then hand them over.', 403)
    if (!current && !demoDomainEligible(view.project.domain)) throw new ApiError(DOMAIN_ACCESS_MESSAGE, 403)
    const target = demoFacultyAccounts().find(member => member.id === facultyId)
    if (!target) throw new ApiError('Faculty member not found.', 404)
    save(ASSIGNMENTS_KEY, { ...assignments, [projectId]: { facultyId, method: 'manual', assignedAt: new Date().toISOString() } })
    return { id: target.id, name: target.name }
  },

  /** Faculty: send a short feedback note on a student project. */
  async addFacultyNote(projectId: string, text: string): Promise<FacultyNote> {
    const faculty = requireFaculty()
    const clean = text.trim()
    if (!clean) throw new ApiError('Write some feedback first.', 400)
    if (clean.length > 1000) throw new ApiError('Feedback can be at most 1000 characters.', 400)
    if (!isDemoMode) return http<FacultyNote>(`/faculty/projects/${encodeURIComponent(projectId)}/notes`, { method: 'POST', body: JSON.stringify({ text: clean }) })
    assertDemoFacultyProject(projectId)
    const note: FacultyNote = { id: newId('note'), projectId, authorId: faculty.id, authorName: faculty.name, text: clean, createdAt: new Date().toISOString() }
    save(notesKey(projectId), [note, ...readNotes(projectId)])
    return note
  },

  /** Faculty: delete one of your own feedback notes. */
  async deleteFacultyNote(projectId: string, noteId: string): Promise<void> {
    const faculty = requireFaculty()
    if (!isDemoMode) { await http<void>(`/faculty/projects/${encodeURIComponent(projectId)}/notes/${encodeURIComponent(noteId)}`, { method: 'DELETE' }); return }
    const view = allDemoFacultyProjects(false).find(item => item.project.id === projectId)
    if (view && !demoDomainEligible(view.project.domain)) throw new ApiError(DOMAIN_ACCESS_MESSAGE, 403)
    const notes = readNotes(projectId)
    if (!notes.some(note => note.id === noteId && note.authorId === faculty.id)) throw new ApiError('Note not found.', 404)
    save(notesKey(projectId), notes.filter(note => note.id !== noteId))
  },

  /** Faculty: reply to a student's project conversation. */
  async sendFacultyMessage(projectId: string, text: string): Promise<MentorMessage> {
    const faculty = requireFaculty()
    const clean = text.trim()
    if (!clean) throw new ApiError('Write a reply first.', 400)
    if (!isDemoMode) {
      return http<MentorMessage>(`/faculty/projects/${encodeURIComponent(projectId)}/messages`, { method: 'POST', body: JSON.stringify({ text: clean }) })
    }
    assertDemoFacultyProject(projectId)
    const message: MentorMessage = { id: newId('msg'), projectId, role: 'mentor', text: clean, createdAt: new Date().toISOString() }
    save(`mentor:${projectId}`, [...load<MentorMessage[]>(`mentor:${projectId}`, []), message])
    notifyDataChanged()
    void faculty
    return message
  },

  /** Faculty: read the reports submitted for a project. */
  async listFacultyReports(projectId: string): Promise<ProjectReport[]> {
    requireFaculty()
    if (isDemoMode) { assertDemoFacultyProject(projectId); return load<ProjectReport[]>(`reports:${projectId}`, []) }
    return http<ProjectReport[]>(`/faculty/projects/${encodeURIComponent(projectId)}/reports`)
  },

  /** Student: feedback notes faculty wrote on one of your projects, newest first. */
  async getProjectNotes(projectId: string): Promise<FacultyNote[]> {
    if (!isDemoMode) return http<FacultyNote[]>(`/projects/${encodeURIComponent(projectId)}/notes`)
    const uid = userId()
    if (!readProjects(uid).some(project => project.id === projectId)) throw new ApiError('Project not found.', 404)
    return readNotes(projectId)
  },

  /** Get mentor chat messages for a project */
  async getMentorMessages(projectId: string): Promise<MentorMessage[]> {
    if (isDemoMode) return load<MentorMessage[]>(`mentor:${projectId}`, [])
    return http<MentorMessage[]>(`/projects/${projectId}/mentor/messages`)
  },

  /** Send a mentor message */
  async sendMentorMessage(projectId: string, text: string): Promise<{ studentMessage: MentorMessage; mentorReply: MentorMessage }> {
    if (isDemoMode) {
      const messages = load<MentorMessage[]>(`mentor:${projectId}`, [])
      const studentMessage: MentorMessage = { id: newId('msg'), projectId, role: 'student', text, createdAt: new Date().toISOString() }
      const project = readProjects(userId()).find(item => item.id === projectId)
      if (!project) throw new ApiError('Project not found.', 404)
      const run = project.latestRunId ? await api.getPipelineRun(project.latestRunId) : null
      // Use the student's saved milestone progress, so "what is next" matches what the dashboard shows.
      const saved = load<MilestoneProgress[]>(milestoneKey(userId(), projectId), [])
      const results = run?.results ? { ...run.results, plan: { ...run.results.plan, milestones: adjustPlanForProgress(run.results.plan, saved).milestones } } : undefined
      const mentorReply: MentorMessage = { id: newId('msg'), projectId, role: 'mentor', text: buildLocalMentorReply(text, project, results, { history: messages, profile: api.getProfile() }), createdAt: new Date().toISOString() }
      save(`mentor:${projectId}`, [...messages, studentMessage, mentorReply])
      return { studentMessage, mentorReply }
    }
    return http<{ studentMessage: MentorMessage; mentorReply: MentorMessage }>(`/projects/${projectId}/mentor/messages`, { method: 'POST', body: JSON.stringify({ text }) })
  },

  /** Clears one project's conversation. Only the demo store supports this; the backend keeps the record. */
  async clearMentorMessages(projectId: string): Promise<void> {
    if (!isDemoMode) throw new ApiError('Clearing the conversation is not available with the server backend.')
    remove(`mentor:${projectId}`)
  },

  /**
   * Three questions written by the AI service for a skill the built-in bank does not cover.
   * Returns null in demo mode, or if the service cannot provide them.
   */
  async getQuizQuestions(skill: string): Promise<QuizQuestion[] | null> {
    if (isDemoMode) return null
    try {
      const { questions } = await http<{ questions: Omit<QuizQuestion, 'id' | 'skill'>[] }>('/students/quiz-questions', { method: 'POST', body: JSON.stringify({ skill }) })
      const slug = skill.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      return [...questions].sort((a, b) => a.difficulty - b.difficulty).map((question, index) => ({ ...question, difficulty: (index + 1) as Proficiency, id: `ai-${slug}-${index + 1}`, skill }))
    } catch {
      return null
    }
  },

  /** List reports for a project */
  async listReports(projectId: string): Promise<ProjectReport[]> {
    if (isDemoMode) return load<ProjectReport[]>(`reports:${projectId}`, [])
    return http<ProjectReport[]>(`/projects/${projectId}/reports`)
  },

  /** Generate a report for a project */
  async generateReport(projectId: string, kind: ReportKind): Promise<ProjectReport> {
    if (isDemoMode) {
      const reports = load<ProjectReport[]>(`reports:${projectId}`, [])
      const project = readProjects(userId()).find(item => item.id === projectId)
      if (!project) throw new ApiError('Project not found.', 404)
      const run = project.latestRunId ? await api.getPipelineRun(project.latestRunId) : null
      const progress = await api.getMilestoneProgress(projectId)
      if (kind !== 'synopsis' && !run?.results) throw new ApiError('Complete the project analysis before generating this report.', 409)
      const report: ProjectReport = {
        id: newId('rep'),
        projectId,
        kind,
        content: makeProjectReport(kind, project, run?.results ?? null, progress),
        createdAt: new Date().toISOString()
      }
      save(`reports:${projectId}`, [...reports, report])
      return report
    }
    return http<ProjectReport>(`/projects/${projectId}/reports`, { method: 'POST', body: JSON.stringify({ kind }) })
  },

  /** The signed-in student's profile, cached locally so the UI can render instantly. */
  getProfile(): StudentProfile | null {
    const uid = getSession()?.user.id
    return uid ? load<StudentProfile | null>(profileKey(uid), null) : null
  },

  async loadProfile(): Promise<StudentProfile | null> {
    const uid = getSession()?.user.id
    if (!uid) return null
    if (isDemoMode) return api.getProfile()
    try {
      const profile = await http<StudentProfile>('/students/me')
      save(profileKey(uid), profile)
      await auth.updateAccount(uid, { name: profile.name }).catch(() => undefined)
      return profile
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null
      throw error
    }
  },

  /** Creates or updates the profile; the skill assessment is (re)computed on every save. */
  async saveProfile(input: ProfileInput): Promise<StudentProfile> {
    const uid = userId()
    const existing = api.getProfile()
    const now = new Date().toISOString()
    let profile: StudentProfile = {
      ...input,
      id: existing?.id ?? newId('stu'),
      userId: uid,
      assessment: assessSkills(input.skills, input.priorProjects, input.weeklyHours),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    if (!isDemoMode) {
      // The client-side assessment is sent along; the backend may store it or replace it with its own.
      const body = JSON.stringify({ ...input, assessment: profile.assessment })
      profile = existing
        ? await http<StudentProfile>(`/students/${existing.id}`, { method: 'PUT', body })
        : await http<StudentProfile>('/students', { method: 'POST', body })
    }
    save(profileKey(uid), profile)
    // The name at the top of the app and in Settings follows the profile.
    await auth.updateAccount(uid, { name: profile.name }).catch(() => undefined)
    return profile
  },

  async listProjects(): Promise<ProjectIdea[]> {
    const uid = userId()
    const profile = await currentStudentProfile()
    if (isDemoMode || !profile) return readProjects(uid)
    return http<ProjectIdea[]>(`/students/${profile.id}/projects`)
  },

  async getProject(id: string): Promise<ProjectIdea | null> {
    if (isDemoMode) {
      const project = readProjects(userId()).find(p => p.id === id)
      return project ? { ...project, mentorName: demoMentorOf(project.id)?.name ?? null } : null
    }
    return http<ProjectIdea>(`/projects/${id}`).catch(e => { if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return null; throw e })
  },

  async getMilestoneProgress(projectId: string): Promise<MilestoneProgress[]> {
    const uid = userId()
    if (isDemoMode) return load<MilestoneProgress[]>(milestoneKey(uid, projectId), [])
    return http<MilestoneProgress[]>(`/projects/${encodeURIComponent(projectId)}/milestones`)
  },

  async setMilestoneProgress(projectId: string, week: number, status: MilestoneStatus): Promise<MilestoneUpdateResult> {
    const uid = userId()
    if (!isDemoMode) {
      const result = await http<MilestoneUpdateResult>(`/projects/${encodeURIComponent(projectId)}/milestones/${week}`, { method: 'PUT', body: JSON.stringify({ status }) })
      if (result.adjustmentUnavailable && /LLM_API_KEY/i.test(result.adjustmentUnavailable)) {
        const project = await api.getProject(projectId)
        const currentRun = project?.latestRunId ? await api.getPipelineRun(project.latestRunId) : null
        if (currentRun?.results) {
          const progress = await api.getMilestoneProgress(projectId)
          const results = { ...currentRun.results, plan: adjustPlanForProgress(currentRun.results.plan, progress) }
          const adjustmentRun = await http<PipelineRun>(`/projects/${encodeURIComponent(projectId)}/pipeline-runs/demo`, {
            method: 'POST',
            body: JSON.stringify({ results }),
          })
          notifyDataChanged()
          return { progress: result.progress, adjustmentRun }
        }
      }
      notifyDataChanged()
      return result
    }
    const current = load<MilestoneProgress[]>(milestoneKey(uid, projectId), [])
    const previous = current.find(item => item.week === week)
    if (previous?.status === status) return { progress: previous }
    const progress = { week, status, updatedAt: new Date().toISOString() }
    const updatedProgress = [...current.filter(item => item.week !== week), progress].sort((a, b) => a.week - b.week)
    save(milestoneKey(uid, projectId), updatedProgress)
    const project = readProjects(uid).find(item => item.id === projectId)
    if (!project?.latestRunId) return { progress, adjustmentUnavailable: 'Complete an initial project analysis before the planner can adjust your plan.' }
    const run = getDemoRun(project.latestRunId)
    if (!run?.results) return { progress, adjustmentUnavailable: 'Complete an initial project analysis before the planner can adjust your plan.' }
    const adjustedRun: PipelineRun = {
      ...run,
      id: newId('run'),
      status: 'completed',
      createdAt: progress.updatedAt!,
      finishedAt: progress.updatedAt,
      steps: run.steps.map(step => ({
        ...step,
        status: 'completed',
        summary: step.agentId === 'planner' ? 'Plan adjusted to reflect the latest milestone progress.' : step.summary,
      })),
      results: { ...run.results, plan: adjustPlanForProgress(run.results.plan, updatedProgress) },
    }
    storeDemoRun(adjustedRun)
    cacheProject(uid, { ...project, latestRunId: adjustedRun.id })
    notifyDataChanged()
    return { progress, adjustmentRun: adjustedRun }
  },

  /** Submits an idea and starts a local LLM/demo analysis or a configured API pipeline. */
  async submitIdea(idea: NewProjectIdea): Promise<{ project: ProjectIdea; run: PipelineRun }> {
    const uid = userId()
    const profile = api.getProfile()
    if (!profile) throw new ApiError('Please create your profile before submitting an idea.')

    if (!isDemoMode) {
      const project = await http<ProjectIdea>('/projects', { method: 'POST', body: JSON.stringify({ ...idea, studentId: profile.id }) })
      const run = await api.triggerPipeline(project.id)
      const stored = { ...project, latestRunId: run.id }
      cacheProject(uid, stored)
      return { project: stored, run }
    }

    const project: ProjectIdea = { ...idea, id: newId('prj'), studentId: profile.id, createdAt: new Date().toISOString() }
    const run = triggerDemoRun(project)
    const stored = { ...project, latestRunId: run.id }
    cacheProject(uid, stored)
    void completeDemoRun(project, profile, run.id)
    return { project: stored, run }
  },

  /** Deletes a project and its pipeline runs. */
  async deleteProject(id: string): Promise<void> {
    const uid = userId()
    if (!isDemoMode) await http<void>(`/projects/${id}`, { method: 'DELETE' })
    else { deleteDemoRuns(id); remove(summaryKey(id)); remove(notesKey(id)) }
    save(projectsKey(uid), readProjects(uid).filter(p => p.id !== id))
    notifyDataChanged()
  },

  /** Triggers a new agent pipeline run for an existing project. */
  async triggerPipeline(projectId: string): Promise<PipelineRun> {
    if (!isDemoMode) {
      const health = await http<{ providerConfigured: boolean }>('/health')
      if (!health.providerConfigured) return triggerBuiltInServerRun(projectId)
      try {
        return await http<PipelineRun>(`/projects/${projectId}/pipeline-runs`, { method: 'POST' })
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 503 || !/LLM_API_KEY/i.test(error.message)) throw error
        return triggerBuiltInServerRun(projectId)
      }
    }
    const uid = userId()
    const profile = api.getProfile()
    if (!profile) throw new ApiError('Please create your profile before submitting an idea.')
    const project = readProjects(uid).find(p => p.id === projectId)
    if (!project) throw new ApiError('Project not found.', 404)
    const run = triggerDemoRun(project)
    cacheProject(uid, { ...project, latestRunId: run.id })
    void completeDemoRun(project, profile, run.id)
    return run
  },

  async triggerDemoPipeline(projectId: string): Promise<PipelineRun> {
    if (isDemoMode) throw new ApiError('The server-backed demo engine is unavailable in browser-only mode.')
    return triggerBuiltInServerRun(projectId)
  },

  async getPipelineRun(runId: string): Promise<PipelineRun | null> {
    if (isDemoMode) {
      const run = getDemoRun(runId)
      if (run && (run.status === 'queued' || run.status === 'running')) {
        const project = readProjects(userId()).find(item => item.id === run.projectId)
        const profile = api.getProfile()
        if (project && profile) void completeDemoRun(project, profile, run.id)
      }
      return run
    }
    return http<PipelineRun>(`/pipeline-runs/${runId}`).catch(e => { if (e instanceof ApiError && e.status === 404) return null; throw e })
  },

  async generateWorkspace(projectId: string): Promise<WorkspaceResult> {
    if (isDemoMode) throw new ApiError('Workspace AI generation requires the configured backend. Project-specific demo diagrams remain available.', 503)
    return http<WorkspaceResult>(`/projects/${encodeURIComponent(projectId)}/workspace`, { method: 'POST' })
  },

  async searchProjectVideos(projectId: string, query: string): Promise<YouTubeVideo[]> {
    if (isDemoMode) throw new ApiError('YouTube API configuration is available only with the backend.', 503)
    return http<{ videos: YouTubeVideo[] }>(`/projects/${encodeURIComponent(projectId)}/youtube?q=${encodeURIComponent(query)}`)
      .then(result => result.videos)
  },

  async searchProjectGallery(projectId: string, query: string): Promise<GalleryImage[]> {
    if (isDemoMode) throw new ApiError('Visual search configuration is available only with the backend.', 503)
    return http<{ images: GalleryImage[] }>(`/projects/${encodeURIComponent(projectId)}/gallery?q=${encodeURIComponent(query)}`)
      .then(result => result.images)
  },

  async cancelPipeline(runId: string): Promise<void> {
    if (isDemoMode) throw new ApiError('Cancellation is available when the server backend is enabled.')
    await http<void>(`/pipeline-runs/${runId}/cancel`, { method: 'POST' })
  },
}
