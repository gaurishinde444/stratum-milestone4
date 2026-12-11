import { beforeEach, describe, expect, it, vi } from 'vitest'

// Demo mode keeps everything in localStorage; give the test a small in-memory one.
function memoryStorage() {
  const data = new Map<string, string>()
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key), clear: () => data.clear() }
}

async function load() {
  vi.resetModules()
  vi.stubEnv('VITE_API_BASE_URL', '')
  vi.stubGlobal('localStorage', memoryStorage())
  vi.stubGlobal('window', new EventTarget())
  const { auth, DEMO_FACULTY_CODE } = await import('./auth')
  const { api } = await import('./api')
  const { save } = await import('../lib/storage')
  return { auth, api, save, DEMO_FACULTY_CODE }
}

// Each test loads the auth and api modules fresh, which can take a few seconds on a busy machine.
describe('demo faculty accounts', { timeout: 20000 }, () => {
  beforeEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

  it('needs the faculty code, and new accounts are students by default', async () => {
    const { auth, DEMO_FACULTY_CODE } = await load()
    const student = await auth.register({ name: 'Maya Rao', email: 'maya@example.test', password: 'Passw0rd!' })
    expect(student.role).toBe('student')
    await expect(auth.register({ name: 'Dr Wrong', email: 'wrong@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: 'guess', department: 'Computer Science and Engineering', specializations: ['web'] })).rejects.toMatchObject({ status: 403 })
    const faculty = await auth.register({ name: 'Dr Iyer', email: 'iyer@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Science and Engineering', specializations: ['web'] })
    expect(faculty.role).toBe('faculty')
    await auth.signOut()
    expect((await auth.signIn({ email: 'iyer@example.test', password: 'Passw0rd!' })).role).toBe('faculty')
  })

  it('lets faculty see every student project and write a summary, but not students', async () => {
    const { auth, api, save, DEMO_FACULTY_CODE } = await load()
    const student = await auth.register({ name: 'Maya Rao', email: 'maya@example.test', password: 'Passw0rd!' })
    const project = { id: 'prj_demo', studentId: 'stu_demo', title: 'Library app', description: 'Borrow and return books.', domain: 'web', durationWeeks: 4, createdAt: new Date().toISOString() }
    save(`projects:${student.id}`, [project])
    save(`mentor:${project.id}`, [{ id: 'm1', projectId: project.id, role: 'student', text: 'Weekly check-in (week 1)\nCompleted: Book search\nBlockers: none\nNext focus: Loans', createdAt: new Date().toISOString() }])
    await expect(api.listFacultyProjects()).rejects.toMatchObject({ status: 403 })

    await auth.signOut()
    await auth.register({ name: 'Dr Iyer', email: 'iyer@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Science and Engineering', specializations: ['web'] })
    const list = await api.listFacultyProjects()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ project: { id: 'prj_demo' }, student: { name: 'Maya Rao' }, summary: null })
    expect(list[0].lastCheckInAt).toBeTruthy()

    const detail = await api.getFacultyProject('prj_demo')
    expect(detail?.checkIns).toHaveLength(1)
    const summary = await api.generateMentorSummary(detail!)
    expect(summary).toMatchObject({ projectId: 'prj_demo', source: 'rules', completed: ['Book search'] })
    expect((await api.getFacultyProject('prj_demo'))?.summary?.createdAt).toBe(summary.createdAt)
    // Refresh with the same data keeps the saved summary and its time.
    const again = await api.generateMentorSummary((await api.getFacultyProject('prj_demo'))!)
    expect(again).toMatchObject({ unchanged: true, createdAt: summary.createdAt, summary: summary.summary })
  })

  it('gives each project a mentor by specialization, also to projects made before any faculty signed up', async () => {
    const { auth, api, save, DEMO_FACULTY_CODE } = await load()
    await expect(auth.register({ name: 'Dr None', email: 'none@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE })).rejects.toMatchObject({ status: 422 })
    const student = await auth.register({ name: 'Maya Rao', email: 'maya@example.test', password: 'Passw0rd!' })
    const project = (id: string, domain: string, minutes: number) => ({ id, studentId: 'stu_demo', title: id, description: 'A small project.', domain, durationWeeks: 4, createdAt: new Date(Date.now() - minutes * 60000).toISOString() })
    save(`profile:${student.id}`, { id: 'stu_demo', userId: student.id, name: 'Maya Rao', branch: 'Computer Science and Engineering', skills: [], weeklyHours: 6 })
    save(`projects:${student.id}`, [project('prj_ai', 'ai_ml', 3), project('prj_web', 'web', 2), project('prj_web2', 'web', 1)])
    expect((await api.getProject('prj_ai'))?.mentorName).toBeNull()

    await auth.signOut()
    const ai = await auth.register({ name: 'Dr Ai', email: 'ai@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Science and Engineering', specializations: ['ai_ml'] })
    await auth.signOut()
    const web = await auth.register({ name: 'Dr Web', email: 'web@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Science and Engineering', specializations: ['web'], capacity: 1 })
    const mentors = Object.fromEntries((await api.listFacultyProjects()).map(view => [view.project.id, view.mentor?.name]))
    expect(mentors).toEqual({ prj_web: 'Dr Web', prj_web2: 'Dr Ai' })
    await expect(api.getFacultyProject('prj_ai')).rejects.toMatchObject({ status: 403 })
    expect(await api.getFacultyMe()).toMatchObject({ id: web.id, load: 1, capacity: 1 })

    // Dr Ai hands the second web project to Dr Web; Dr Web cannot move a project that is not theirs.
    await auth.signOut()
    await auth.signIn({ email: 'ai@example.test', password: 'Passw0rd!' })
    await api.setProjectMentor('prj_web2', web.id)
    await auth.signOut()
    await auth.signIn({ email: 'web@example.test', password: 'Passw0rd!' })
    await expect(api.setProjectMentor('prj_ai', web.id)).rejects.toMatchObject({ status: 403 })
    expect(await api.getFacultyMe()).toMatchObject({ load: 2 })
    expect(await api.updateFacultyMe({ department: 'Computer Science and Engineering', specializations: ['web', 'data'], capacity: 10 })).toMatchObject({ specializations: ['web', 'data'], capacity: 10, load: 2 })
    await expect(api.updateFacultyMe({ department: 'Computer Science and Engineering', specializations: [], capacity: 10 })).rejects.toMatchObject({ status: 422 })

    await auth.signOut()
    await auth.signIn({ email: 'maya@example.test', password: 'Passw0rd!' })
    expect((await api.getProject('prj_web2'))?.mentorName).toBe('Dr Web')
    expect(ai.role).toBe('faculty')
  })

  it('leaves a project without a mentor when nobody from the student department can take it', async () => {
    const { auth, api, save, DEMO_FACULTY_CODE } = await load()
    const faculty = await auth.register({ name: 'Dr Cse', email: 'cse2@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Science and Engineering', specializations: ['web'] })
    await auth.signOut()
    const student = await auth.register({ name: 'Ravi Mech', email: 'ravi2@example.test', password: 'Passw0rd!' })
    save(`profile:${student.id}`, { id: 'stu_mech', userId: student.id, name: 'Ravi Mech', branch: 'Mechanical Engineering', skills: [], weeklyHours: 6 })
    save(`projects:${student.id}`, [{ id: 'prj_mech', studentId: 'stu_mech', title: 'Gearbox', description: 'A small project.', domain: 'web', durationWeeks: 4, createdAt: new Date().toISOString() }])
    await auth.signOut()
    await auth.signIn({ email: 'cse2@example.test', password: 'Passw0rd!' })
    expect((await api.listFacultyProjects())[0].mentor).toBeNull()
    expect(await api.getFacultyMe()).toMatchObject({ id: faculty.id, load: 0 })
    // Any faculty member can still take the waiting student.
    expect((await api.setProjectMentor('prj_mech', faculty.id)).id).toBe(faculty.id)
  })

  it('prefers a teacher from the same department as the student', async () => {
    const { auth, api, save, DEMO_FACULTY_CODE } = await load()
    const cse = await auth.register({ name: 'Dr Cse', email: 'cse@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Science and Engineering', specializations: ['web'] })
    await auth.signOut()
    const mca = await auth.register({ name: 'Dr Mca', email: 'mca@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Applications', specializations: ['web'] })
    await auth.signOut()
    const make = async (name: string, email: string, branch: string, id: string) => {
      const student = await auth.register({ name, email, password: 'Passw0rd!' })
      save(`profile:${student.id}`, { id: `stu_${id}`, userId: student.id, name, branch, skills: [], weeklyHours: 6 })
      save(`projects:${student.id}`, [{ id: `prj_${id}`, studentId: `stu_${id}`, title: id, description: 'A small project.', domain: 'web', durationWeeks: 4, createdAt: new Date().toISOString() }])
      await auth.signOut()
    }
    await make('Ravi CSE', 'ravi@example.test', 'Computer Science and Engineering', 'cse')
    await make('Meena MCA', 'meena@example.test', ' computer applications ', 'mca')
    await auth.signIn({ email: 'mca@example.test', password: 'Passw0rd!' })
    const mentors = Object.fromEntries((await api.listFacultyProjects()).map(view => [view.project.id, view.mentor?.name]))
    expect(mentors).toEqual({ prj_cse: 'Dr Cse', prj_mca: 'Dr Mca' })
    // The department is locked after sign-up: another one is refused, a blank one keeps it.
    await expect(api.updateFacultyMe({ specializations: ['web'], capacity: 5, department: 'Mechanical Engineering' })).rejects.toMatchObject({ status: 409 })
    expect(await api.updateFacultyMe({ specializations: ['web', 'iot'], capacity: 6, department: ' ' })).toMatchObject({ department: 'Computer Applications', capacity: 6 })
    expect(await api.getFacultyMe()).toMatchObject({ id: mca.id, department: 'Computer Applications' })
    expect(cse.role).toBe('faculty')
  })

  it('lets faculty send feedback that only the project owner reads', async () => {
    const { auth, api, save, DEMO_FACULTY_CODE } = await load()
    const student = await auth.register({ name: 'Maya Rao', email: 'maya@example.test', password: 'Passw0rd!' })
    save(`projects:${student.id}`, [{ id: 'prj_demo', studentId: 'stu_demo', title: 'Library app', description: 'Borrow and return books.', domain: 'web', durationWeeks: 4, createdAt: new Date().toISOString() }])
    expect(await api.getProjectNotes('prj_demo')).toEqual([])
    await expect(api.addFacultyNote('prj_demo', 'Hello')).rejects.toMatchObject({ status: 403 })

    await auth.signOut()
    const faculty = await auth.register({ name: 'Dr Iyer', email: 'iyer@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Science and Engineering', specializations: ['web'] })
    await expect(api.addFacultyNote('prj_demo', '   ')).rejects.toMatchObject({ status: 400 })
    await expect(api.addFacultyNote('prj_missing', 'Hello')).rejects.toMatchObject({ status: 404 })
    const note = await api.addFacultyNote('prj_demo', '  Finish the loans page this week.  ')
    expect(note).toMatchObject({ projectId: 'prj_demo', authorId: faculty.id, authorName: 'Dr Iyer', text: 'Finish the loans page this week.' })
    expect((await api.getFacultyProject('prj_demo'))?.notes).toEqual([note])

    await auth.signOut()
    await auth.signIn({ email: 'maya@example.test', password: 'Passw0rd!' })
    expect(await api.getProjectNotes('prj_demo')).toEqual([note])

    await auth.signOut()
    await auth.register({ name: 'Ravi Kumar', email: 'ravi@example.test', password: 'Passw0rd!' })
    await expect(api.getProjectNotes('prj_demo')).rejects.toMatchObject({ status: 404 })

    await auth.signOut()
    await auth.signIn({ email: 'iyer@example.test', password: 'Passw0rd!' })
    await api.deleteFacultyNote('prj_demo', note.id)
    expect((await api.getFacultyProject('prj_demo'))?.notes).toEqual([])
  })

  it('restricts faculty to their specialization domains and flips visibility after a profile update', async () => {
    const { auth, api, save, DEMO_FACULTY_CODE } = await load()
    const student = await auth.register({ name: 'Maya Rao', email: 'maya@example.test', password: 'Passw0rd!' })
    save(`profile:${student.id}`, { id: 'stu_demo', userId: student.id, name: 'Maya Rao', branch: 'Computer Science and Engineering', skills: [], weeklyHours: 6 })
    save(`projects:${student.id}`, [
      { id: 'prj_ai', studentId: 'stu_demo', title: 'AI tutor', description: 'A small project.', domain: 'ai_ml', durationWeeks: 4, createdAt: new Date(Date.now() - 120000).toISOString() },
      { id: 'prj_web', studentId: 'stu_demo', title: 'Web portal', description: 'A small project.', domain: 'web', durationWeeks: 4, createdAt: new Date(Date.now() - 60000).toISOString() },
    ])
    await auth.signOut()
    await auth.register({ name: 'Dr Ai', email: 'ai@example.test', password: 'Passw0rd!', role: 'faculty', facultyCode: DEMO_FACULTY_CODE, department: 'Computer Science and Engineering', specializations: ['ai_ml'] })
    const ids = (list: Awaited<ReturnType<typeof api.listFacultyProjects>>) => list.map(view => view.project.id)
    const domainError = { status: 403, message: expect.stringContaining('outside your registered specialization') }
    expect(ids(await api.listFacultyProjects())).toEqual(['prj_ai'])
    await expect(api.getFacultyProject('prj_web')).rejects.toMatchObject(domainError)
    await expect(api.addFacultyNote('prj_web', 'Hello')).rejects.toMatchObject(domainError)
    await expect(api.createDoubtSession('prj_web', 'Help', new Date(Date.now() + 3600000).toISOString())).rejects.toMatchObject(domainError)
    const session = await api.createDoubtSession('prj_ai', 'Help', new Date(Date.now() + 3600000).toISOString())
    expect(session.projectId).toBe('prj_ai')

    const updated = await api.updateFacultyMe({ name: 'Dr Web Aims', department: 'Computer Science and Engineering', specializations: ['web'], capacity: 10 })
    expect(updated).toMatchObject({ name: 'Dr Web Aims', specializations: ['web'] })
    expect(ids(await api.listFacultyProjects())).toEqual(['prj_web'])
    expect((await api.listDoubtSessions()).some(item => item.id === session.id)).toBe(false)
    await expect(api.decideDoubtSession(session.id, 'accepted')).rejects.toMatchObject(domainError)
    await expect(api.createDoubtSession('prj_ai', 'Help again', new Date(Date.now() + 7200000).toISOString())).rejects.toMatchObject(domainError)

    await auth.signOut()
    await auth.signIn({ email: 'ai@example.test', password: 'Passw0rd!' })
    expect(await api.getFacultyMe()).toMatchObject({ name: 'Dr Web Aims', specializations: ['web'] })
    expect(ids(await api.listFacultyProjects())).toEqual(['prj_web'])
    expect((await api.createDoubtSession('prj_web', 'Help', new Date(Date.now() + 10800000).toISOString())).projectId).toBe('prj_web')

    await api.updateFacultyMe({ department: 'Computer Science and Engineering', specializations: ['ai_ml', 'web'], capacity: 10 })
    expect(ids(await api.listFacultyProjects())).toEqual(['prj_web', 'prj_ai'])
  })
})
