import { DatabaseSync } from 'node:sqlite'
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scrypt = promisify(scryptCb)
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const configuredDbPath = process.env.DB_PATH ?? 'server/data/projectmentor.sqlite'
export const databasePath = isAbsolute(configuredDbPath) ? configuredDbPath : resolve(projectRoot, configuredDbPath)
mkdirSync(dirname(databasePath), { recursive: true })
export const db = new DatabaseSync(databasePath)

db.exec(`PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('student','faculty')));
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS password_reset_tokens(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL, used_at INTEGER);
CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, status TEXT NOT NULL, data TEXT NOT NULL, cancel_requested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS milestone_progress(project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, week INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('planned','in-progress','half-done','done')), updated_at TEXT NOT NULL, PRIMARY KEY(project_id,week));
CREATE TABLE IF NOT EXISTS mentor_messages(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, role TEXT NOT NULL CHECK(role IN ('student','mentor')), text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('synopsis','methodology','progress','final')), content TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mentor_summaries(project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS faculty_profiles(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, specializations TEXT NOT NULL DEFAULT '[]', capacity INTEGER NOT NULL DEFAULT 15);
CREATE TABLE IF NOT EXISTS project_mentors(project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, faculty_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, method TEXT NOT NULL CHECK(method IN ('auto','manual')), assigned_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS faculty_notes(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, faculty_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, text TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS doubt_sessions(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, faculty_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, topic TEXT NOT NULL, scheduled_at TEXT NOT NULL, student_decision TEXT NOT NULL DEFAULT 'pending' CHECK(student_decision IN ('pending','accepted','rejected')), faculty_decision TEXT NOT NULL DEFAULT 'pending' CHECK(faculty_decision IN ('pending','accepted','rejected')), completed_at TEXT, requested_scheduled_at TEXT, change_request_status TEXT NOT NULL DEFAULT 'none' CHECK(change_request_status IN ('none','pending')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS doubt_session_notifications(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES doubt_sessions(id) ON DELETE CASCADE, recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, event TEXT NOT NULL CHECK(event IN ('scheduled','accepted','rejected','completed','change_requested','change_accepted','change_rejected')), message TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT);
CREATE INDEX IF NOT EXISTS ix_projects_student ON projects(student_id);
CREATE INDEX IF NOT EXISTS ix_runs_project ON runs(project_id);
CREATE INDEX IF NOT EXISTS ix_mentor_messages_project ON mentor_messages(project_id, created_at);
CREATE INDEX IF NOT EXISTS ix_reports_project ON reports(project_id, created_at);`)

const doubtNotificationSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='doubt_session_notifications'").get()?.sql ?? ''
if (!doubtNotificationSchema.includes("'change_requested'")) {
  db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE doubt_session_notifications RENAME TO doubt_session_notifications_old;
    CREATE TABLE doubt_session_notifications(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES doubt_sessions(id) ON DELETE CASCADE, recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, event TEXT NOT NULL CHECK(event IN ('scheduled','accepted','rejected','completed','change_requested','change_accepted','change_rejected')), message TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT);
    INSERT INTO doubt_session_notifications(id,session_id,recipient_id,actor_id,event,message,created_at,read_at)
      SELECT id,session_id,recipient_id,actor_id,event,message,created_at,read_at FROM doubt_session_notifications_old;
    DROP TABLE doubt_session_notifications_old;
    COMMIT;`)
}

const reportsSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='reports'").get()?.sql ?? ''
if (!reportsSchema.includes("'methodology'")) {
  db.exec(`PRAGMA foreign_keys=OFF;
    BEGIN IMMEDIATE;
    CREATE TABLE reports_v2(
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('synopsis','methodology','progress','final')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO reports_v2(id,project_id,kind,content,created_at)
      SELECT id,project_id,kind,content,created_at FROM reports;
    DROP TABLE reports;
    ALTER TABLE reports_v2 RENAME TO reports;
    CREATE INDEX IF NOT EXISTS ix_reports_project ON reports(project_id, created_at);
    COMMIT;
    PRAGMA foreign_keys=ON;`)
}

// Databases created before faculty accounts existed get the role column; every old account is a student.
const userColumns = db.prepare('PRAGMA table_info(users)').all().map((column) => column.name)
if (!userColumns.includes('role')) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('student','faculty'))")

const doubtSessionColumns = db.prepare('PRAGMA table_info(doubt_sessions)').all().map((column) => column.name)
if (!doubtSessionColumns.includes('requested_scheduled_at')) db.exec('ALTER TABLE doubt_sessions ADD COLUMN requested_scheduled_at TEXT')
if (!doubtSessionColumns.includes('change_request_status')) db.exec("ALTER TABLE doubt_sessions ADD COLUMN change_request_status TEXT NOT NULL DEFAULT 'none'")
// Faculty-created slots are already confirmed by the scheduler; only students
// need to accept or reject the proposed time.
db.exec("UPDATE doubt_sessions SET faculty_decision='accepted' WHERE faculty_decision='pending'")

// Databases from before departments existed get the column; old faculty ask to set it on their dashboard.
const facultyColumns = db.prepare('PRAGMA table_info(faculty_profiles)').all().map((column) => column.name)
if (!facultyColumns.includes('department')) db.exec("ALTER TABLE faculty_profiles ADD COLUMN department TEXT NOT NULL DEFAULT ''")

const now = () => new Date().toISOString()
const id = (prefix) => `${prefix}_${randomBytes(16).toString('hex')}`
const tokenSecret = process.env.JWT_SECRET
if (!tokenSecret) throw new Error('Set JWT_SECRET in the backend .env before starting the server.')
const secret = tokenSecret
const b64 = (value) => Buffer.from(value).toString('base64url')

async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const derived = await scrypt(password, salt, 64)
  return `${salt}:${Buffer.from(derived).toString('hex')}`
}
async function verifyPassword(password, stored) {
  const [salt, digest] = stored.split(':')
  const candidate = Buffer.from((await hashPassword(password, salt)).split(':')[1], 'hex')
  const expected = Buffer.from(digest, 'hex')
  return candidate.length === expected.length && timingSafeEqual(candidate, expected)
}

export async function register({ name, email, password, role = 'student' }) {
  const normalized = email.trim().toLowerCase()
  const user = { id: id('usr'), name: name.trim(), email: normalized, createdAt: now(), role }
  try { db.prepare('INSERT INTO users(id, name, email, password_hash, created_at, role) VALUES (?, ?, ?, ?, ?, ?)').run(user.id, user.name, user.email, await hashPassword(password), user.createdAt, user.role) }
  catch (error) { if (String(error).includes('UNIQUE')) throw Object.assign(new Error('An account with this email already exists.'), { status: 409 }); throw error }
  return createSession(user)
}

export async function login({ email, password }) {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase())
  if (!row || !(await verifyPassword(password, row.password_hash))) throw Object.assign(new Error('Email or password is incorrect.'), { status: 401 })
  return createSession({ id: row.id, name: row.name, email: row.email, createdAt: row.created_at, role: row.role })
}

/** Save only a hash of a random, short-lived reset token. Unknown email returns null. */
export function createPasswordResetToken(email, tokenHash, expiresAt) {
  const normalized=email.trim().toLowerCase()
  const user=db.prepare('SELECT id,name,email FROM users WHERE email=?').get(normalized)
  if(!user) return null
  db.prepare('DELETE FROM password_reset_tokens WHERE user_id=?').run(user.id)
  db.prepare('INSERT INTO password_reset_tokens(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)')
    .run(id('prt'),user.id,tokenHash,expiresAt,now())
  return user
}

export function discardPasswordResetToken(tokenHash) {
  db.prepare('DELETE FROM password_reset_tokens WHERE token_hash=? AND used_at IS NULL').run(tokenHash)
}

/** Consume a valid token once, update the scrypt password hash, and revoke sessions and reset links. */
export async function resetPasswordWithToken(tokenHash,password) {
  const candidate=db.prepare('SELECT id,user_id AS userId FROM password_reset_tokens WHERE token_hash=? AND used_at IS NULL AND expires_at>?').get(tokenHash,Date.now())
  if(!candidate) throw Object.assign(new Error('This reset link is invalid or has expired. Request a new one.'),{status:400})
  const passwordHash=await hashPassword(password)
  const usedAt=Date.now()
  db.exec('BEGIN IMMEDIATE')
  try {
    const consumed=db.prepare('UPDATE password_reset_tokens SET used_at=? WHERE id=? AND used_at IS NULL AND expires_at>?').run(usedAt,candidate.id,usedAt).changes
    if(consumed!==1) throw Object.assign(new Error('This reset link is invalid or has expired. Request a new one.'),{status:400})
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(passwordHash,candidate.userId)
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(candidate.userId)
    db.prepare('DELETE FROM password_reset_tokens WHERE user_id=?').run(candidate.userId)
    db.exec('COMMIT')
  } catch(error) {
    try { db.exec('ROLLBACK') } catch {}
    throw error
  }
}

function createSession(user) {
  const sessionId = id('ses')
  const exp = Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sessionId, user.id, exp)
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const payload = b64(JSON.stringify({ sub: user.id, sid: sessionId, exp }))
  const unsigned = `${header}.${payload}`
  const signature = createHmac('sha256', secret).update(unsigned).digest('base64url')
  return { user, token: `${unsigned}.${signature}` }
}

export function authenticate(request) {
  const token = request.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]
  if (!token) throw Object.assign(new Error('Please sign in to continue.'), { status: 401 })
  try {
    const [header, payload, signature] = token.split('.')
    const unsigned = `${header}.${payload}`
    const expected = createHmac('sha256', secret).update(unsigned).digest()
    const actual = Buffer.from(signature, 'base64url')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('signature')
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
    const session = db.prepare('SELECT * FROM sessions WHERE id=? AND user_id=?').get(claims.sid, claims.sub)
    const user = db.prepare('SELECT id,name,email,created_at AS createdAt,role FROM users WHERE id=?').get(claims.sub)
    if (!session || !user || session.expires_at < Date.now() / 1000 || claims.exp < Date.now() / 1000) throw new Error('expired')
    return user
  } catch { throw Object.assign(new Error('Your session is invalid or expired. Please sign in again.'), { status: 401 }) }
}

export function logout(request) {
  const token = request.headers.authorization?.match(/^Bearer (.+)$/i)?.[1]
  if (token) { try { const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()); db.prepare('DELETE FROM sessions WHERE id=?').run(claims.sid) } catch {} }
}

export function saveProfile(user, data) {
  const prior = db.prepare('SELECT id,data FROM profiles WHERE user_id=?').get(user.id)
  const profile = { ...data, id: prior?.id ?? id('stu'), userId: user.id, createdAt: prior ? JSON.parse(prior.data).createdAt : now(), updatedAt: now() }
  db.prepare('INSERT INTO profiles(id,user_id,data) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data').run(profile.id, user.id, JSON.stringify(profile))
  return profile
}
export function getProfile(user) { const row = db.prepare('SELECT data FROM profiles WHERE user_id=?').get(user.id); return row ? JSON.parse(row.data) : null }
export function ownsProfile(user, studentId) { return db.prepare('SELECT id FROM profiles WHERE id=? AND user_id=?').get(studentId, user.id) }
export function createProject(data) { const project = { ...data, id: id('prj'), createdAt: now() }; db.prepare('INSERT INTO projects VALUES(?,?,?,?)').run(project.id, project.studentId, JSON.stringify(project), project.createdAt); return project }
export function getProject(user, projectId) { const row = db.prepare('SELECT p.data FROM projects p JOIN profiles s ON s.id=p.student_id WHERE p.id=? AND s.user_id=?').get(projectId,user.id); return row ? JSON.parse(row.data) : null }
/** The student's own project with the name of its faculty mentor, for the project page. */
export function getProjectWithMentor(user, projectId) { const project = getProject(user, projectId); return project ? { ...project, mentorName: getMentor(projectId)?.name ?? null } : null }
export function getMilestoneProgress(user, projectId) {
  return db.prepare('SELECT mp.week,mp.status,mp.updated_at AS updatedAt FROM milestone_progress mp JOIN projects p ON p.id=mp.project_id JOIN profiles s ON s.id=p.student_id WHERE mp.project_id=? AND s.user_id=? ORDER BY mp.week').all(projectId,user.id)
}
export function setMilestoneProgress(user, projectId, week, status) {
  db.prepare(`INSERT INTO milestone_progress(project_id,week,status,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(project_id,week) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at`).run(projectId,week,status,now())
  return { week, status, updatedAt: now() }
}
export function setLatestRun(projectId, runId) { const row=db.prepare('SELECT data FROM projects WHERE id=?').get(projectId); if(row){const project=JSON.parse(row.data);project.latestRunId=runId;db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify(project),projectId)} }
/** Point at a new blueprint only after it completed, and never let an older concurrent run replace a newer result. */
export function setLatestRunIfNewest(projectId, runId) {
  const projectRow = db.prepare('SELECT data FROM projects WHERE id=?').get(projectId)
  const candidate = db.prepare('SELECT created_at AS createdAt,status,data FROM runs WHERE id=? AND project_id=?').get(runId, projectId)
  if (!projectRow || !candidate || candidate.status !== 'completed' || !JSON.parse(candidate.data).results) return false
  const project = JSON.parse(projectRow.data)
  const current = project.latestRunId ? db.prepare('SELECT created_at AS createdAt FROM runs WHERE id=? AND project_id=?').get(project.latestRunId, projectId) : null
  if (current && current.createdAt > candidate.createdAt) return false
  project.latestRunId = runId
  db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify(project), projectId)
  return true
}
export function listProjects(user, studentId) { return db.prepare('SELECT p.data FROM projects p JOIN profiles s ON s.id=p.student_id WHERE s.user_id=? AND s.id=? ORDER BY p.created_at DESC').all(user.id,studentId).map(row=>JSON.parse(row.data)) }
export function saveRun(run) { db.prepare('INSERT INTO runs(id,project_id,status,data,created_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,data=excluded.data').run(run.id,run.projectId,run.status,JSON.stringify(run),run.createdAt); }
export function getRun(user, runId) { const row=db.prepare('SELECT r.data FROM runs r JOIN projects p ON p.id=r.project_id JOIN profiles s ON s.id=p.student_id WHERE r.id=? AND s.user_id=?').get(runId,user.id); return row?JSON.parse(row.data):null }
export function requestCancel(user, runId) { return db.prepare('UPDATE runs SET cancel_requested=1 WHERE id=? AND project_id IN (SELECT p.id FROM projects p JOIN profiles s ON s.id=p.student_id WHERE s.user_id=?) AND status IN (\'queued\',\'running\')').run(runId,user.id).changes>0 }
export function isCancelled(runId) { return Boolean(db.prepare('SELECT cancel_requested FROM runs WHERE id=?').get(runId)?.cancel_requested) }
export function deleteProject(user, projectId) { return db.prepare('DELETE FROM projects WHERE id=? AND student_id IN (SELECT id FROM profiles WHERE user_id=?)').run(projectId,user.id).changes>0 }

export function saveMentorMessage(user, projectId, role, text) {
  const project = getProject(user, projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  const message = { id: id('msg'), projectId, role, text, createdAt: now() }
  db.prepare('INSERT INTO mentor_messages(id, project_id, role, text, created_at) VALUES(?, ?, ?, ?, ?)')
    .run(message.id, message.projectId, message.role, message.text, message.createdAt)
  return message
}

export function saveFacultyMentorMessage(projectId, text, facultyId) {
  if (facultyId) assertFacultyProjectAccess(facultyId, projectId)
  else if (!db.prepare('SELECT id FROM projects WHERE id=?').get(projectId)) throw Object.assign(new Error('Project not found.'), { status: 404 })
  const message = { id: id('msg'), projectId, role: 'mentor', text, createdAt: now() }
  db.prepare('INSERT INTO mentor_messages(id, project_id, role, text, created_at) VALUES(?, ?, ?, ?, ?)')
    .run(message.id, message.projectId, message.role, message.text, message.createdAt)
  return message
}

export function getMentorMessages(user, projectId) {
  const project = getProject(user, projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  return db.prepare('SELECT id, project_id AS projectId, role, text, created_at AS createdAt FROM mentor_messages WHERE project_id = ? ORDER BY created_at ASC')
    .all(projectId)
}

export function saveReport(user, projectId, kind, content) {
  const project = getProject(user, projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  const report = { id: id('rep'), projectId, kind, content, createdAt: now() }
  db.prepare('INSERT INTO reports(id, project_id, kind, content, created_at) VALUES(?, ?, ?, ?, ?)')
    .run(report.id, report.projectId, report.kind, report.content, report.createdAt)
  return report
}

export function listReports(user, projectId) {
  const project = getProject(user, projectId)
  if (!project) throw Object.assign(new Error('Project not found.'), { status: 404 })
  return db.prepare('SELECT id, project_id AS projectId, kind, content, created_at AS createdAt FROM reports WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId)
}

export function listFacultyReports(projectId, facultyId) {
  if (facultyId) assertFacultyProjectAccess(facultyId, projectId)
  else if (!db.prepare('SELECT id FROM projects WHERE id=?').get(projectId)) throw Object.assign(new Error('Project not found.'), { status: 404 })
  return db.prepare('SELECT id, project_id AS projectId, kind, content, created_at AS createdAt FROM reports WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId)
}

export function getReport(user, reportId) {
  const row = db.prepare(`SELECT r.id, r.project_id AS projectId, r.kind, r.content, r.created_at AS createdAt
    FROM reports r
    JOIN projects p ON p.id = r.project_id
    JOIN profiles s ON s.id = p.student_id
    WHERE r.id = ? AND s.user_id = ?`).get(reportId, user.id)
  return row ?? null
}

// ── Domain authorization: a faculty member may only access students whose project
// domain matches at least one of their registered specializations. The faculty
// identity and specializations always come from the database (the authenticated
// user id), never from client-supplied values. No specializations means no access. ──
export const PROJECT_DOMAINS = ['ai_ml', 'web', 'mobile', 'iot', 'data', 'other']
export const DOMAIN_ACCESS_MESSAGE = 'This student belongs to a domain outside your registered specialization. You can only conduct sessions for students within your assigned domains.'
const DOMAIN_ALIASES = {
  ai_ml: 'ai_ml', aiml: 'ai_ml', ai: 'ai_ml', ml: 'ai_ml',
  artificial_intelligence: 'ai_ml', machine_learning: 'ai_ml', deep_learning: 'ai_ml',
  web: 'web', web_application: 'web', web_applications: 'web', web_app: 'web', web_apps: 'web',
  full_stack: 'web', fullstack: 'web', frontend: 'web', front_end: 'web', backend: 'web', back_end: 'web',
  mobile: 'mobile', mobile_application: 'mobile', mobile_applications: 'mobile', mobile_app: 'mobile', android: 'mobile', ios: 'mobile',
  iot: 'iot', internet_of_things: 'iot',
  data: 'data', data_science: 'data', datascience: 'data', data_analytics: 'data', analytics: 'data',
  other: 'other',
}
/** Canonical domain code for a stored/free-text domain value; '' for missing or non-text values. */
export function normalizeDomain(value) {
  if (typeof value !== 'string') return ''
  const cleaned = value.trim().toLowerCase().replace(/[\s/-]+/g, '_')
  return DOMAIN_ALIASES[cleaned] ?? cleaned
}
/** Canonical, de-duplicated specializations; invalid entries are dropped, never widened. */
export function normalizeSpecializations(values) {
  if (!Array.isArray(values)) return []
  return [...new Set(values.map(normalizeDomain).filter(domain => PROJECT_DOMAINS.includes(domain)))]
}
function parseSpecializations(raw) {
  try { return normalizeSpecializations(JSON.parse(raw ?? '[]')) }
  catch { return [] }
}
/** The faculty member's currently saved specializations, read fresh from the database. */
export function facultySpecializationSet(facultyId) {
  const row = db.prepare('SELECT specializations FROM faculty_profiles WHERE user_id=?').get(facultyId)
  return new Set(row ? parseSpecializations(row.specializations) : [])
}
export function canFacultyAccessDomain(facultyId, domain) {
  const specializations = facultySpecializationSet(facultyId)
  return specializations.size > 0 && specializations.has(normalizeDomain(domain))
}
export function assertFacultyDomainAccess(facultyId, domain) {
  if (!canFacultyAccessDomain(facultyId, domain)) throw Object.assign(new Error(DOMAIN_ACCESS_MESSAGE), { status: 403 })
}
/** Loads a project detail only when it exists and its domain is within the faculty member's specializations. */
export function assertFacultyProjectAccess(facultyId, projectId) {
  const detail = getAnyProject(projectId)
  if (!detail) throw Object.assign(new Error('Project not found.'), { status: 404 })
  assertFacultyDomainAccess(facultyId, detail.project.domain)
  return detail
}
function domainMatchesSpecs(specializations, domain) {
  return specializations.size > 0 && specializations.has(normalizeDomain(domain))
}

// ── Faculty monitoring: read-only views across every student. Callers must check the faculty role first. ──
const parse = (row) => (row ? JSON.parse(row.data) : null)

function facultyProjectRow(row) {
  const project = JSON.parse(row.data)
  const run = project.latestRunId ? parse(db.prepare('SELECT data FROM runs WHERE id=?').get(project.latestRunId)) : null
  const progress = db.prepare('SELECT week,status,updated_at AS updatedAt FROM milestone_progress WHERE project_id=? ORDER BY week').all(project.id)
  const lastMessage = db.prepare("SELECT created_at AS createdAt FROM mentor_messages WHERE project_id=? AND role='student' ORDER BY created_at DESC LIMIT 1").get(project.id)
  const lastCheckIn = db.prepare("SELECT created_at AS createdAt FROM mentor_messages WHERE project_id=? AND role='student' AND text LIKE 'Weekly check-in%' ORDER BY created_at DESC LIMIT 1").get(project.id)
  const profile = JSON.parse(row.profile)
  return {
    project,
    student: { id: profile.id, name: row.name || profile.name, email: row.email, rollNumber: profile.rollNumber ?? null, course: profile.course, year: profile.year, weeklyHours: profile.weeklyHours },
    run,
    progress,
    lastMessageAt: lastMessage?.createdAt ?? null,
    lastCheckInAt: lastCheckIn?.createdAt ?? null,
    summary: getMentorSummary(project.id),
    mentor: getMentor(project.id),
  }
}

const FACULTY_PROJECTS = `SELECT p.data, s.data AS profile, u.name, u.email FROM projects p
  JOIN profiles s ON s.id = p.student_id JOIN users u ON u.id = s.user_id`

export function listAllProjects() {
  return db.prepare(`${FACULTY_PROJECTS} ORDER BY p.created_at DESC`).all().map(facultyProjectRow)
}

/** Every project whose domain matches one of this faculty member's saved specializations (any one match is enough). */
export function listProjectsForFaculty(facultyId) {
  const specializations = facultySpecializationSet(facultyId)
  if (!specializations.size) return []
  return db.prepare(`${FACULTY_PROJECTS} ORDER BY p.created_at DESC`).all()
    .filter(row => domainMatchesSpecs(specializations, JSON.parse(row.data).domain))
    .map(facultyProjectRow)
}

export function getAnyProject(projectId) {
  const row = db.prepare(`${FACULTY_PROJECTS} WHERE p.id = ?`).get(projectId)
  if (!row) return null
  const detail = facultyProjectRow(row)
  detail.checkIns = db.prepare("SELECT id, project_id AS projectId, role, text, created_at AS createdAt FROM mentor_messages WHERE project_id=? AND role='student' AND text LIKE 'Weekly check-in%' ORDER BY created_at DESC LIMIT 8").all(projectId)
  detail.notes = listFacultyNotes(projectId)
  detail.recentMessages = db.prepare('SELECT id, project_id AS projectId, role, text, created_at AS createdAt FROM mentor_messages WHERE project_id=? ORDER BY created_at DESC LIMIT 12').all(projectId).reverse()
  return detail
}

export function getMentorSummary(projectId) {
  return parse(db.prepare('SELECT data FROM mentor_summaries WHERE project_id=?').get(projectId))
}

export function saveMentorSummary(projectId, summary) {
  const stored = { ...summary, projectId, createdAt: now() }
  db.prepare('INSERT INTO mentor_summaries(project_id,data,created_at) VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET data=excluded.data,created_at=excluded.created_at')
    .run(projectId, JSON.stringify(stored), stored.createdAt)
  return stored
}

// ── Faculty feedback: short notes a faculty member writes on a project; the student reads them. ──
export function listFacultyNotes(projectId) {
  return db.prepare('SELECT n.id, n.project_id AS projectId, n.faculty_id AS authorId, u.name AS authorName, n.text, n.created_at AS createdAt FROM faculty_notes n JOIN users u ON u.id = n.faculty_id WHERE n.project_id=? ORDER BY n.created_at DESC, n.rowid DESC').all(projectId)
}

export function addFacultyNote(projectId, faculty, text) {
  const note = { id: id('note'), projectId, authorId: faculty.id, authorName: faculty.name, text, createdAt: now() }
  db.prepare('INSERT INTO faculty_notes(id,project_id,faculty_id,text,created_at) VALUES(?,?,?,?,?)').run(note.id, projectId, faculty.id, text, note.createdAt)
  return note
}

/** Only the faculty member who wrote a note can delete it. */
export function deleteFacultyNote(projectId, noteId, facultyId) {
  return db.prepare('DELETE FROM faculty_notes WHERE id=? AND project_id=? AND faculty_id=?').run(noteId, projectId, facultyId).changes > 0
}

// ── Faculty mentors: each project gets one faculty mentor, matched by specialization with an equal load. ──
// The same rules as pickMentor() in src/lib/mentorAssignment.ts.
export const DEFAULT_CAPACITY = 15

export function facultyMembers() {
  return db.prepare(`SELECT u.id, u.name, u.created_at AS createdAt, COALESCE(f.specializations,'[]') AS specializations, COALESCE(f.capacity,${DEFAULT_CAPACITY}) AS capacity, COALESCE(f.department,'') AS department,
    (SELECT COUNT(*) FROM project_mentors m WHERE m.faculty_id=u.id) AS load
    FROM users u LEFT JOIN faculty_profiles f ON f.user_id=u.id WHERE u.role='faculty' ORDER BY u.created_at`).all()
    .map(row => ({ id: row.id, name: row.name, createdAt: row.createdAt, specializations: parseSpecializations(row.specializations), capacity: Number(row.capacity), department: row.department, load: Number(row.load) }))
}

export function getFacultyProfile(userId) {
  return facultyMembers().find(member => member.id === userId) ?? null
}

export function saveFacultyProfile(userId, { specializations, capacity = DEFAULT_CAPACITY, department = '', name }) {
  const saved = normalizeSpecializations(specializations)
  db.prepare('INSERT INTO faculty_profiles(user_id,specializations,capacity,department) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET specializations=excluded.specializations,capacity=excluded.capacity,department=excluded.department')
    .run(userId, JSON.stringify(saved), capacity, department)
  const cleanName = typeof name === 'string' ? name.trim() : ''
  if (cleanName) db.prepare('UPDATE users SET name=? WHERE id=?').run(cleanName, userId)
  return getFacultyProfile(userId)
}

const normalDepartment = (value) => String(value ?? '').trim().toLowerCase()
const sameDepartment = (a, b) => normalDepartment(a) !== '' && normalDepartment(a) === normalDepartment(b)

/** Same rule as pickMentor() in the frontend: same department + area, then same department. Nobody fits: null. */
export function pickMentor(faculty, domain, department) {
  const open = faculty.filter(item => item.load < item.capacity)
  const area = (item) => item.specializations.includes(domain)
  const home = open.filter(item => sameDepartment(item.department, department))
  const pool = [home.filter(area), home].find(group => group.length) ?? []
  if (!pool.length) return null
  return pool.reduce((best, item) => item.load < best.load || (item.load === best.load && item.createdAt < best.createdAt) ? item : best)
}

export function getMentor(projectId) {
  return db.prepare('SELECT u.id, u.name FROM project_mentors m JOIN users u ON u.id=m.faculty_id WHERE m.project_id=?').get(projectId) ?? null
}

// Shared doubt sessions: each participant can record only their own decision.
const doubtSessionRow = (row) => {
  const project = JSON.parse(row.projectData)
  const student = JSON.parse(row.profileData)
  const status = row.completedAt ? 'completed' : row.studentDecision === 'rejected' || row.facultyDecision === 'rejected' ? 'rejected' : row.studentDecision === 'accepted' && row.facultyDecision === 'accepted' ? 'accepted' : 'pending'
  return { id: row.id, projectId: row.projectId, studentId: row.studentId, studentName: student.name || row.studentName, projectTitle: project.title, topic: row.topic, requestedAt: row.createdAt, scheduledAt: row.scheduledAt, status, studentDecision: row.studentDecision, facultyDecision: row.facultyDecision, facultyId: row.facultyId, facultyName: row.facultyName, updatedAt: row.updatedAt, requestedScheduledAt: row.requestedScheduledAt ?? undefined, changeRequestStatus: row.changeRequestStatus ?? 'none' }
}
const DOUBT_SESSION_QUERY = `SELECT d.id,d.project_id AS projectId,d.faculty_id AS facultyId,d.topic,d.scheduled_at AS scheduledAt,d.student_decision AS studentDecision,d.faculty_decision AS facultyDecision,d.completed_at AS completedAt,d.requested_scheduled_at AS requestedScheduledAt,d.change_request_status AS changeRequestStatus,d.created_at AS createdAt,d.updated_at AS updatedAt,p.student_id AS studentId,p.data AS projectData,s.data AS profileData,u.name AS studentName,fu.name AS facultyName FROM doubt_sessions d JOIN projects p ON p.id=d.project_id JOIN profiles s ON s.id=p.student_id JOIN users u ON u.id=s.user_id JOIN users fu ON fu.id=d.faculty_id`
export function listDoubtSessions(user) {
  const where = user.role === 'faculty' ? 'WHERE d.faculty_id=?' : 'WHERE s.user_id=?'
  const rows = db.prepare(`${DOUBT_SESSION_QUERY} ${where} ORDER BY d.scheduled_at DESC`).all(user.id)
  if (user.role !== 'faculty') return rows.map(doubtSessionRow)
  const specializations = facultySpecializationSet(user.id)
  return rows.filter(row => domainMatchesSpecs(specializations, JSON.parse(row.projectData).domain)).map(doubtSessionRow)
}
export function createDoubtSession(faculty, projectId, topic, scheduledAt) {
  const row = db.prepare('SELECT p.id,p.student_id FROM projects p WHERE p.id=?').get(projectId)
  if (!row) throw Object.assign(new Error('Project not found.'), { status: 404 })
  const project = JSON.parse(db.prepare('SELECT data FROM projects WHERE id=?').get(projectId).data)
  assertFacultyDomainAccess(faculty.id, project.domain)
  const mentor = getMentor(projectId)
  if (mentor && mentor.id !== faculty.id) throw Object.assign(new Error('Only the assigned faculty member can schedule a doubt session.'), { status: 403 })
  if (!mentor) setMentor(projectId, faculty.id, 'manual')
  const stamp = now(), sessionId = id('doubt')
  db.prepare("INSERT INTO doubt_sessions(id,project_id,faculty_id,topic,scheduled_at,faculty_decision,created_at,updated_at) VALUES(?,?,?,?,?,'accepted',?,?)").run(sessionId, projectId, faculty.id, topic, scheduledAt, stamp, stamp)
  addDoubtSessionNotification(sessionId, faculty, 'scheduled', `${faculty.name} scheduled a doubt session for ${project.title}: ${topic}.`, stamp)
  return listDoubtSessions(faculty).find(item => item.id === sessionId)
}

function addDoubtSessionNotification(sessionId, actor, event, message, createdAt = now()) {
  const row = db.prepare('SELECT d.faculty_id AS facultyId,p.student_id AS studentId,s.user_id AS studentUserId FROM doubt_sessions d JOIN projects p ON p.id=d.project_id JOIN profiles s ON s.id=p.student_id WHERE d.id=?').get(sessionId)
  if (!row) return
  const recipients = [...new Set([row.facultyId, row.studentUserId])]
  const insert = db.prepare('INSERT INTO doubt_session_notifications(id,session_id,recipient_id,actor_id,event,message,created_at) VALUES(?,?,?,?,?,?,?)')
  for (const recipientId of recipients) insert.run(id('dnotice'), sessionId, recipientId, actor.id, event, message, createdAt)
}

const DOUBT_NOTIFICATION_QUERY = `SELECT n.id,n.session_id AS sessionId,n.actor_id AS actorId,n.event,n.message,n.created_at AS createdAt,n.read_at AS readAt,d.project_id AS projectId,d.scheduled_at AS scheduledAt,d.requested_scheduled_at AS requestedScheduledAt,d.change_request_status AS changeRequestStatus,d.topic,d.student_decision AS studentDecision,d.faculty_decision AS facultyDecision,p.student_id AS studentId,p.data AS projectData,s.data AS profileData,u.name AS actorName FROM doubt_session_notifications n JOIN doubt_sessions d ON d.id=n.session_id JOIN projects p ON p.id=d.project_id JOIN profiles s ON s.id=p.student_id JOIN users u ON u.id=n.actor_id`
export function listDoubtSessionNotifications(user) {
  const rows = db.prepare(`${DOUBT_NOTIFICATION_QUERY} WHERE n.recipient_id=? ORDER BY n.created_at DESC`).all(user.id)
  const specializations = user.role === 'faculty' ? facultySpecializationSet(user.id) : null
  const visible = specializations
    ? rows.filter(row => domainMatchesSpecs(specializations, JSON.parse(row.projectData).domain))
    : rows
  return visible.map(row => ({ id: row.id, recipientId: user.id, actorId: row.actorId, sessionId: row.sessionId, projectId: row.projectId, projectTitle: JSON.parse(row.projectData).title, studentId: row.studentId, studentName: JSON.parse(row.profileData).name, scheduledAt: row.scheduledAt, requestedScheduledAt: row.requestedScheduledAt, changeRequestStatus: row.changeRequestStatus, topic: row.topic, studentDecision: row.studentDecision, facultyDecision: row.facultyDecision, actorName: row.actorName, event: row.event, message: row.message, createdAt: row.createdAt, readAt: row.readAt }))
}
export function markDoubtSessionNotificationRead(user, notificationId) {
  const notice = db.prepare('SELECT n.recipient_id AS recipientId, p.data AS projectData FROM doubt_session_notifications n JOIN doubt_sessions d ON d.id=n.session_id JOIN projects p ON p.id=d.project_id WHERE n.id=?').get(notificationId)
  if (!notice || notice.recipientId !== user.id) return false
  if (user.role === 'faculty' && !canFacultyAccessDomain(user.id, JSON.parse(notice.projectData).domain)) return false
  const changed = db.prepare('UPDATE doubt_session_notifications SET read_at=? WHERE id=? AND recipient_id=? AND read_at IS NULL').run(now(), notificationId, user.id).changes
  return changed > 0 || Boolean(db.prepare('SELECT id FROM doubt_session_notifications WHERE id=? AND recipient_id=?').get(notificationId, user.id))
}
export function markAllDoubtSessionNotificationsRead(user) {
  if (user.role !== 'faculty') return db.prepare('UPDATE doubt_session_notifications SET read_at=? WHERE recipient_id=? AND read_at IS NULL').run(now(), user.id).changes
  const specializations = facultySpecializationSet(user.id)
  const ids = db.prepare(`${DOUBT_NOTIFICATION_QUERY} WHERE n.recipient_id=?`).all(user.id)
    .filter(row => domainMatchesSpecs(specializations, JSON.parse(row.projectData).domain))
    .map(row => row.id)
  let changed = 0
  for (const noticeId of ids) changed += db.prepare('UPDATE doubt_session_notifications SET read_at=? WHERE id=? AND recipient_id=? AND read_at IS NULL').run(now(), noticeId, user.id).changes
  return changed
}

export function requestDoubtSessionTimeChange(user, sessionId, requestedScheduledAt) {
  if (!Number.isFinite(Date.parse(requestedScheduledAt)) || Date.parse(requestedScheduledAt) <= Date.now()) throw Object.assign(new Error('Choose a new time in the future.'), { status: 422 })
  const row = db.prepare(`${DOUBT_SESSION_QUERY} WHERE d.id=?`).get(sessionId)
  if (!row) throw Object.assign(new Error('Doubt session not found.'), { status: 404 })
  const owner = db.prepare('SELECT user_id FROM profiles WHERE id=?').get(row.studentId)?.user_id
  if (user.role !== 'student' || owner !== user.id) throw Object.assign(new Error('Only the student assigned to this session can request a time change.'), { status: 403 })
  if (row.completedAt || row.studentDecision === 'rejected' || row.facultyDecision === 'rejected') throw Object.assign(new Error('This session is no longer available to change.'), { status: 409 })
  if (row.changeRequestStatus === 'pending') throw Object.assign(new Error('A time change request is already waiting for faculty.'), { status: 409 })
  db.prepare("UPDATE doubt_sessions SET requested_scheduled_at=?,change_request_status='pending',updated_at=? WHERE id=?").run(requestedScheduledAt, now(), sessionId)
  const message = `${row.studentName} requested a new time for the doubt session on ${JSON.parse(row.projectData).title}: ${new Date(requestedScheduledAt).toLocaleString()}.`
  addDoubtSessionNotification(sessionId, user, 'change_requested', message)
  return listDoubtSessions({ id: row.facultyId, role: 'faculty' }).find(item => item.id === sessionId)
}

export function respondToDoubtSessionTimeChange(user, sessionId, decision) {
  const row = db.prepare(`${DOUBT_SESSION_QUERY} WHERE d.id=?`).get(sessionId)
  if (!row) throw Object.assign(new Error('Doubt session not found.'), { status: 404 })
  if (user.role !== 'faculty' || user.id !== row.facultyId) throw Object.assign(new Error('Only the assigned faculty member can respond to this time change.'), { status: 403 })
  assertFacultyDomainAccess(user.id, JSON.parse(row.projectData).domain)
  if (row.changeRequestStatus !== 'pending' || !row.requestedScheduledAt) throw Object.assign(new Error('There is no pending time change request.'), { status: 409 })
  const accepted = decision === 'accepted'
  db.prepare("UPDATE doubt_sessions SET scheduled_at=CASE WHEN ? THEN requested_scheduled_at ELSE scheduled_at END,requested_scheduled_at=NULL,change_request_status='none',updated_at=? WHERE id=?").run(accepted ? 1 : 0, now(), sessionId)
  const projectTitle = JSON.parse(row.projectData).title
  const message = accepted
    ? `${user.name} accepted the requested doubt-session time for ${projectTitle}.`
    : `${user.name} declined the requested time change for ${projectTitle}; the original slot remains scheduled.`
  addDoubtSessionNotification(sessionId, user, accepted ? 'change_accepted' : 'change_rejected', message)
  return listDoubtSessions(user).find(item => item.id === sessionId)
}

export function decideDoubtSession(user, sessionId, decision) {
  const row = db.prepare(`${DOUBT_SESSION_QUERY} WHERE d.id=?`).get(sessionId)
  if (!row) throw Object.assign(new Error('Doubt session not found.'), { status: 404 })
  const actor = user.role === 'faculty' ? row.facultyId === user.id ? 'faculty' : null : row.studentId && db.prepare('SELECT user_id FROM profiles WHERE id=?').get(row.studentId)?.user_id === user.id ? 'student' : null
  if (!actor) throw Object.assign(new Error('You cannot respond to this doubt session.'), { status: 403 })
  if (actor === 'faculty') assertFacultyDomainAccess(user.id, JSON.parse(row.projectData).domain)
  const column = actor === 'faculty' ? 'faculty_decision' : 'student_decision'
  if (row[actor === 'faculty' ? 'facultyDecision' : 'studentDecision'] !== 'pending') throw Object.assign(new Error('Your response has already been recorded.'), { status: 409 })
  db.prepare(`UPDATE doubt_sessions SET ${column}=?,updated_at=?,requested_scheduled_at=CASE WHEN ?='rejected' THEN NULL ELSE requested_scheduled_at END,change_request_status=CASE WHEN ?='rejected' THEN 'none' ELSE change_request_status END WHERE id=?`).run(decision, now(), decision, decision, sessionId)
  const actorName = actor === 'faculty' ? row.facultyName : row.studentName
  const projectTitle = JSON.parse(row.projectData).title
  addDoubtSessionNotification(sessionId, user, decision, `${actorName} ${decision} the doubt session for ${projectTitle}: ${row.topic}.`)
  const latest = db.prepare(`${DOUBT_SESSION_QUERY} WHERE d.id=?`).get(sessionId)
  const owner = actor === 'faculty' ? { id: user.id, role: 'faculty' } : { id: row.facultyId, role: 'faculty' }
  return listDoubtSessions(owner).find(item => item.id === sessionId) ?? doubtSessionRow(latest)
}
export function completeDoubtSession(user, sessionId) {
  const row = db.prepare(`${DOUBT_SESSION_QUERY} WHERE d.id=?`).get(sessionId)
  if (!row) throw Object.assign(new Error('Doubt session not found.'), { status: 404 })
  if (user.role !== 'faculty' || row.facultyId !== user.id) throw Object.assign(new Error('Only the assigned faculty member can complete this session.'), { status: 403 })
  assertFacultyDomainAccess(user.id, JSON.parse(row.projectData).domain)
  if (row.studentDecision !== 'accepted' || row.facultyDecision !== 'accepted') throw Object.assign(new Error('Both participants must accept before completing the session.'), { status: 409 })
  if (row.changeRequestStatus === 'pending') throw Object.assign(new Error('Resolve the pending time change request before completing this session.'), { status: 409 })
  db.prepare('UPDATE doubt_sessions SET completed_at=?,updated_at=? WHERE id=?').run(now(), now(), sessionId)
  addDoubtSessionNotification(sessionId, user, 'completed', `${user.name} marked the doubt session for ${JSON.parse(row.projectData).title} as completed: ${row.topic}.`)
  return listDoubtSessions(user).find(item => item.id === sessionId)
}

export function setMentor(projectId, facultyId, method = 'manual') {
  db.prepare('INSERT INTO project_mentors(project_id,faculty_id,method,assigned_at) VALUES(?,?,?,?) ON CONFLICT(project_id) DO UPDATE SET faculty_id=excluded.faculty_id,method=excluded.method,assigned_at=excluded.assigned_at')
    .run(projectId, facultyId, method, now())
  return getMentor(projectId)
}

/** Gives a project without a mentor to the best faculty member. Returns the mentor, or null when there is no faculty. */
export function assignMentor(project) {
  const current = getMentor(project.id)
  if (current) return current
  const row = db.prepare('SELECT data FROM profiles WHERE id=?').get(project.studentId)
  const profile = row ? JSON.parse(row.data) : null
  const mentor = pickMentor(facultyMembers(), project.domain, profile?.branch || profile?.course)
  return mentor ? setMentor(project.id, mentor.id, 'auto') : null
}

/** Assigns every project that has no mentor yet, oldest first (for example after a faculty member signs up). */
export function assignUnassigned() {
  const rows = db.prepare('SELECT p.data FROM projects p LEFT JOIN project_mentors m ON m.project_id=p.id WHERE m.project_id IS NULL ORDER BY p.created_at').all()
  let assigned = 0
  for (const row of rows) if (assignMentor(JSON.parse(row.data))) assigned += 1
  return assigned
}

export function close() {
  db.close()
}
