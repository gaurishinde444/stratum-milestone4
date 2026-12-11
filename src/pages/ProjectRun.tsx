import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Check, ChevronDown, CircleAlert, CircleCheck, Clock3, FileText, LoaderCircle, MessageCircle, RotateCcw, Send, ShieldAlert, Square, Target, TriangleAlert, UsersRound } from 'lucide-react'
import { AGENTS, INTERACTIVE_MODULES } from '../agents/registry'
import { errorMessage } from '../components/ui'
import { StudentFeedbackCard } from '../components/FacultyFeedback'
import { ProjectDoubtSessions } from '../components/ProjectDoubtSessions'
import { usePipelineRun } from '../hooks/usePipelineRun'
import { MILESTONE_WEIGHT } from '../hooks/useProjectSummaries'
import { api } from '../services/api'
import { projectTypeLabel } from '../lib/skills'
import type { MilestonePlanResult, PipelineRun, ProjectIdea, RunStatus, StepStatus } from '../types/models'
import type { MilestoneProgress, MilestoneStatus } from '../services/api'

const RUN_LABELS: Record<RunStatus, string> = { queued: 'Queued', running: 'In progress', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled' }
const STEP_LABELS: Record<StepStatus, string> = { queued: 'Pending', running: 'Running', completed: 'Done', failed: 'Failed', cancelled: 'Cancelled' }
const STATUS_LABELS: Record<MilestoneStatus, string> = { planned: 'Not started', 'in-progress': 'In progress', 'half-done': 'Half done', done: 'Completed' }
const formatDate = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

type TabId = 'overview' | 'scope' | 'technology' | 'milestones' | 'risks'
const TAB_IDS: TabId[] = ['overview', 'scope', 'technology', 'milestones', 'risks']

export default function ProjectRun() {
  const { projectId = '' } = useParams()
  const [params] = useSearchParams()
  const linkedTab = TAB_IDS.find(id => id === params.get('tab'))
  const [project, setProject] = useState<ProjectIdea | null | undefined>(undefined)
  const [actionError, setActionError] = useState<string | null>(null)
  const [triggering, setTriggering] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  // The open tab and the save notice live here so they survive the blueprint reloading after a progress update.
  const [tab, setTab] = useState<TabId>(linkedTab ?? 'overview')
  const [notice, setNotice] = useState<string | null>(null)
  const { run: loadedRun, error: runError, loading } = usePipelineRun(project?.latestRunId)
  // While the hook swaps to another project's run, never show the previous project's blueprint.
  const run = loadedRun && project && loadedRun.projectId === project.id ? loadedRun : null

  useEffect(() => {
    let cancelled = false
    setProject(undefined)
    setTab(linkedTab ?? 'overview')
    api.getProject(projectId).then(p => { if (!cancelled) setProject(p) }).catch(e => { if (!cancelled) { setActionError(errorMessage(e)); setProject(null) } })
    return () => { cancelled = true }
  }, [projectId])
  // A link can point at a tab of the project that is already open.
  useEffect(() => { if (linkedTab) setTab(linkedTab) }, [linkedTab])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

  /** Starts a first run or retries a failed run. */
  const trigger = async () => {
    if (!project) return
    setTriggering(true)
    setActionError(null)
    try {
      const next = await api.triggerPipeline(project.id)
      setProject({ ...project, latestRunId: next.id })
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setTriggering(false)
    }
  }

  const triggerDemo = async () => {
    if (!project) return
    setTriggering(true)
    setActionError(null)
    try {
      const next = await api.triggerDemoPipeline(project.id)
      setProject({ ...project, latestRunId: next.id })
    } catch (e) {
      setActionError(errorMessage(e))
    } finally {
      setTriggering(false)
    }
  }

  const cancel = async () => {
    if (!run) return
    setCancelling(true)
    try { await api.cancelPipeline(run.id) }
    catch (e) { setActionError(errorMessage(e)) }
    finally { setCancelling(false) }
  }

  if (project === undefined) return <p className="page-loading"><LoaderCircle className="spin" size={18} /> Loading your project…</p>
  if (project === null) return (
    <div className="empty-state">
      <h1>We couldn't find that project.</h1>
      <p>{actionError ?? 'It may have been created in a different browser. Projects in demo mode are saved only on the device you used.'}</p>
      <div className="summary-actions"><Link className="button button-ghost" to="/projects">See my projects</Link></div>
    </div>
  )

  return (
    <>
      <Link className="back-link" to="/projects"><ArrowLeft size={15} /> My projects</Link>
      <header className="run-header">
        <div>
          <h1>{project.title}</h1>
          <ul className="run-meta" aria-label="Project details">
            <li className="run-meta-type">{projectTypeLabel(project)}</li>
            <li><Clock3 size={14} /> {project.durationWeeks} weeks</li>
            <li>Submitted {formatDate(project.createdAt)}</li>
            {project.mentorName !== undefined && <li><UsersRound size={14} /> Faculty mentor: {project.mentorName ?? 'not assigned yet'}</li>}
          </ul>
          <p>{project.description}</p>
        </div>
        {run?.results && <div className="run-actions">
          <Link className="button button-ghost" to={`/mentor?project=${project.id}`}><MessageCircle size={16} /> Ask mentor</Link>
          <Link className="button button-ghost" to={`/documentation?project=${project.id}`}><FileText size={16} /> Reports</Link>
        </div>}
      </header>

      <StudentFeedbackCard key={project.id} projectId={project.id} />
      <ProjectDoubtSessions key={`doubt-${project.id}`} projectId={project.id} />

      {actionError && <p className="form-error" role="alert"><CircleAlert size={15} /> {actionError}</p>}
      {runError && <p className="form-error" role="alert"><CircleAlert size={15} /> {runError}</p>}

      {loading && !run ? <p className="page-loading"><LoaderCircle className="spin" size={18} /> Loading analysis…</p>
        : run ? <>
            <PipelinePanel run={run} onRetry={trigger} onDemo={triggerDemo} retrying={triggering} onCancel={cancel} cancelling={cancelling} />
            {run.results && <Blueprint key={run.id} run={run} project={project} tab={tab} onTab={setTab} onNotice={setNotice} onRunCreated={next => setProject(current => current ? { ...current, latestRunId: next.id } : current)} />}
          </>
          : (
            <div className="callout">
              <div><strong>Not submitted for analysis yet</strong><span>Send this idea to the agent pipeline.</span></div>
              <button type="button" className="button button-primary" onClick={trigger} disabled={triggering}>{triggering ? <><LoaderCircle size={16} className="spin" /> Submitting…</> : <><Send size={16} /> Submit for analysis</>}</button>
            </div>
          )}
      {notice && <div className="toast" role="status"><Check size={16} /> {notice}</div>}
    </>
  )
}

/** Saved milestone statuses for a plan, with the save action. */
function useMilestoneProgress(projectId: string, plan: MilestonePlanResult, onRunCreated: (run: PipelineRun) => void, onNotice: (text: string) => void) {
  const [statuses, setStatuses] = useState<Record<number, MilestoneStatus>>(() => Object.fromEntries(plan.milestones.map(item => [item.week, item.status])))
  const [savingWeek, setSavingWeek] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let cancelled = false
    api.getMilestoneProgress(projectId).then((items: MilestoneProgress[]) => {
      if (cancelled) return
      setStatuses(previous => ({ ...previous, ...Object.fromEntries(items.map(item => [item.week, item.status])) }))
      setLoaded(true)
    }).catch(e => { if (!cancelled) { setError(errorMessage(e)); setLoaded(true) } })
    return () => { cancelled = true }
  }, [projectId])

  const statusOf = (week: number) => statuses[week] ?? 'planned'
  const done = plan.milestones.filter(item => statusOf(item.week) === 'done').length
  const percent = plan.milestones.length ? Math.round(plan.milestones.reduce((sum, item) => sum + MILESTONE_WEIGHT[statusOf(item.week)], 0) / plan.milestones.length) : 0
  const next = plan.milestones.find(item => statusOf(item.week) !== 'done')

  const setStatus = async (week: number, value: MilestoneStatus) => {
    const prior = statuses[week]
    setStatuses(current => ({ ...current, [week]: value }))
    setSavingWeek(week)
    setError('')
    try {
      const result = await api.setMilestoneProgress(projectId, week, value)
      onNotice(result.adjustmentRun ? 'Progress saved. The plan has been updated.' : result.adjustmentUnavailable ?? 'Progress saved.')
      if (result.adjustmentRun) onRunCreated(result.adjustmentRun)
    }
    catch (e) { setStatuses(current => ({ ...current, [week]: prior })); setError(errorMessage(e)) }
    finally { setSavingWeek(null) }
  }

  return { statusOf, done, percent, next, loaded, savingWeek, error, setStatus }
}

function Blueprint({ run, project, tab, onTab, onRunCreated, onNotice }: { run: PipelineRun; project: ProjectIdea; tab: TabId; onTab: (tab: TabId) => void; onRunCreated: (run: PipelineRun) => void; onNotice: (text: string) => void }) {
  const { feasibility, scopeAndStack: scope, plan, risk } = run.results!
  const progress = useMilestoneProgress(project.id, plan, onRunCreated, onNotice)
  const topRisk = risk.risks[0]
  const highRisks = risk.risks.filter(item => item.severity === 'high').length
  const tabs: { id: TabId; label: string; count?: number }[] = [
    // The id stays "overview" so older ?tab=overview links keep working.
    { id: 'overview', label: 'Feasibility' },
    { id: 'scope', label: 'Scope' },
    { id: 'technology', label: 'Technology', count: scope.techStack.length },
    { id: 'milestones', label: 'Milestones', count: plan.milestones.length },
    { id: 'risks', label: 'Risks', count: risk.risks.length },
  ]
  const factors = [
    { label: 'Technical viability', value: feasibility.technicalFeasibility },
    { label: 'Skills match', value: feasibility.skillFeasibility },
    { label: 'Time fit', value: feasibility.timeFeasibility },
    { label: 'Resource availability', value: feasibility.resourceFeasibility },
  ]
  const tone = (score: number) => score >= 70 ? 'good' : score >= 45 ? 'fair' : 'low'
  // Arrow keys move between tabs, as screen-reader and keyboard users expect of a tab list.
  const onTabKey = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const index = tabs.findIndex(item => item.id === tab)
    const target = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
    onTab(target.id)
    document.getElementById(`tab-${target.id}`)?.focus()
  }

  return (
    <section className="blueprint" aria-labelledby="blueprint-title">
      <div className="report-toolbar"><h2 id="blueprint-title">Project blueprint</h2><span className="report-updated">Updated {formatDate(run.finishedAt ?? run.createdAt)}</span></div>

      <ul className="kpi-row blueprint-kpis" aria-label="Blueprint summary">
        <li>
          <span className="kpi-label">Feasibility</span>
          <strong>{feasibility.score}<small> / 100</small></strong>
          <span className={`kpi-help tone-${tone(feasibility.score)}`}>{feasibility.verdict}</span>
        </li>
        <li>
          <span className="kpi-label">Timeline</span>
          <strong>{plan.projectDurationWeeks}<small> weeks</small></strong>
          <span className="kpi-help">{feasibility.implementationComplexity} complexity</span>
        </li>
        <li>
          <span className="kpi-label">Progress</span>
          <strong>{progress.done}<small> / {plan.milestones.length} milestones</small></strong>
          <span className="mini-progress" role="progressbar" aria-label="Milestone progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}><span style={{ width: `${progress.percent}%` }} /></span>
        </li>
        <li>
          <span className="kpi-label">Top risk</span>
          <strong className="kpi-text">{topRisk?.title ?? 'None recorded'}</strong>
          <span className={`kpi-help tone-${highRisks ? 'low' : 'fair'}`}>{highRisks ? `${highRisks} high-severity risk${highRisks === 1 ? '' : 's'}` : 'No high-severity risks'}</span>
        </li>
      </ul>

      <div className="report-tabs" role="tablist" aria-label="Blueprint sections" onKeyDown={onTabKey}>
        {tabs.map(item => <button key={item.id} id={`tab-${item.id}`} type="button" role="tab" aria-selected={tab === item.id} aria-controls={`panel-${item.id}`} tabIndex={tab === item.id ? 0 : -1} className={tab === item.id ? 'selected' : undefined} onClick={() => onTab(item.id)}>{item.label}{item.count !== undefined && <span className="tab-count">{item.count}</span>}</button>)}
      </div>

      <div className="blueprint-panel" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'overview' && <>
          <section className="report-section">
            <div className="report-section-heading"><div><h3>Score and verdict</h3><p>How achievable this is with your skills and the time you have.</p></div><span className={`feasibility-verdict tone-${tone(feasibility.score)}`}>{feasibility.verdict}</span></div>
            <div className="feasibility-content">
              <div className="score-panel"><div className="score-ring" style={{ '--score': `${feasibility.score}%` } as React.CSSProperties}><span><strong>{feasibility.score}</strong><small>OUT OF 100</small></span></div><strong>Feasibility score</strong></div>
              <div className="feasibility-factors">{factors.map(factor => (
                <div className={`factor-row tone-${tone(factor.value.score)}`} key={factor.label}>
                  <div><strong>{factor.label}</strong><b>{factor.value.score}%</b></div>
                  <span className="factor-track"><span style={{ width: `${factor.value.score}%` }} /></span>
                  <p>{factor.value.summary}</p>
                </div>
              ))}</div>
            </div>
          </section>

          <div className="two-col">
            <section className="report-section">
              <h3 className="list-heading good"><CircleCheck size={17} /> Working in your favour</h3>
              <ul className="check-points good">{feasibility.strengths.map(text => <li key={text}>{text}</li>)}</ul>
            </section>
            <section className="report-section">
              <h3 className="list-heading warn"><TriangleAlert size={17} /> Watch out for</h3>
              <ul className="check-points warn">{feasibility.weaknesses.map(text => <li key={text}>{text}</li>)}</ul>
            </section>
          </div>

          <div className="two-col">
            <section className="report-section">
              <div className="report-section-heading"><div><h3>Recommended next steps</h3><p>In order of importance.</p></div></div>
              <ol className="numbered-list">{feasibility.recommendations.map(text => <li key={text}>{text}</li>)}</ol>
            </section>
            <section className="report-section">
              <div className="report-section-heading"><div><h3>Before you start</h3><p>Have these ready in week 1.</p></div></div>
              <ul className="plain-points">{feasibility.requiredPrerequisites.map(text => <li key={text}>{text}</li>)}</ul>
            </section>
          </div>
        </>}

        {tab === 'scope' && <>
          <section className="report-section">
            <div className="report-section-heading"><div><h3>What you are building</h3></div></div>
            <p className="lead-text">{scope.problemStatement}</p>
            <dl className="fact-grid">
              <div><dt><UsersRound size={15} /> Who it is for</dt><dd>{scope.targetUsers}</dd></div>
              <div><dt><Target size={15} /> The solution</dt><dd>{scope.proposedSolution}</dd></div>
            </dl>
            <h4 className="sub-heading">Objectives</h4>
            <ol className="numbered-list">{scope.projectObjectives.map(text => <li key={text}>{text}</li>)}</ol>
          </section>

          <section className="report-section">
            <div className="report-section-heading"><div><h3>Scope</h3><p>What goes into the first version, and what waits.</p></div></div>
            <div className="scope-columns">
              <div><h4><Check size={16} /> In the first version</h4><ul>{(scope.inScope.length ? scope.inScope : scope.mvp).map(text => <li key={text}>{text}</li>)}</ul></div>
              <div><h4><Clock3 size={16} /> Later</h4><ul className="future-list">{(scope.outOfScope.length ? scope.outOfScope : scope.optionalAdvancedFeatures).map(text => <li key={text}>{text}</li>)}</ul></div>
            </div>
          </section>

          <div className="two-col">
            <section className="report-section">
              <div className="report-section-heading"><div><h3>Success criteria</h3><p>The project is done when all of these are true.</p></div></div>
              <ul className="check-points good">{scope.successCriteria.map(text => <li key={text}>{text}</li>)}</ul>
            </section>
            <section className="report-section">
              <div className="report-section-heading"><div><h3>Deliverables</h3><p>What you hand in or show.</p></div></div>
              <ul className="plain-points">{scope.expectedDeliverables.map(text => <li key={text}>{text}</li>)}</ul>
              {scope.dependenciesAndAssumptions.length > 0 && <>
                <h4 className="sub-heading">Assumptions</h4>
                <ul className="plain-points muted">{scope.dependenciesAndAssumptions.map(text => <li key={text}>{text}</li>)}</ul>
              </>}
            </section>
          </div>
        </>}

        {tab === 'technology' && <>
          <p className="tab-intro">{scope.summary}</p>
          <div className="stack-grid">{scope.techStack.map(item => (
            <article className="stack-card" key={item.layer}>
              <header><span className="stack-layer">{item.layer}</span><span className={`difficulty difficulty-${item.learningDifficulty.toLowerCase()}`}>{item.learningDifficulty} to learn</span></header>
              <h3>{item.choice}</h3>
              <p>{item.reason}</p>
              {item.advantages.length > 0 && <ul className="check-points good compact">{item.advantages.map(text => <li key={text}>{text}</li>)}</ul>}
              {item.limitations.length > 0 && <ul className="check-points warn compact">{item.limitations.map(text => <li key={text}>{text}</li>)}</ul>}
              {item.alternatives.length > 0 && <p className="stack-alternatives"><span>Alternatives</span>{item.alternatives.map(text => <i key={text}>{text}</i>)}</p>}
            </article>
          ))}</div>
        </>}

        {tab === 'milestones' && <>
          <p className="tab-intro">{plan.summary}</p>
          <section className="report-section">
            <div className="milestone-tracker-summary">
              <div className="milestone-progress-copy"><strong>{progress.done} of {plan.milestones.length} milestones complete</strong><span>{progress.loaded ? `${progress.percent}% overall` : 'Loading your progress…'}</span></div>
              <div className="milestone-progress-bar" role="progressbar" aria-label="Project milestone progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}><span style={{ width: `${progress.percent}%` }} /></div>
            </div>
            {progress.error && <p className="milestone-error" role="alert">{progress.error}</p>}
            <MilestoneList plan={plan} progress={progress} />
          </section>
        </>}

        {tab === 'risks' && <>
          <p className="tab-intro">{risk.summary}</p>
          <section className="report-section">
            <div className="report-section-heading"><div><h3>Risks and how to reduce them</h3><p>Most serious first.</p></div></div>
            <ul className="risk-list">{risk.risks.map(item => (
              <li key={item.title} className={`risk-${item.severity}`}>
                <span className="risk-icon"><ShieldAlert size={17} /></span>
                <div><strong>{item.title}</strong><p>{item.mitigation}</p></div>
                <span className="risk-severity">{item.severity}</span>
              </li>
            ))}</ul>
          </section>
          {feasibility.technicalChallenges.length > 0 && (
            <section className="report-section">
              <div className="report-section-heading"><div><h3>Technical challenges</h3><p>The parts of the build most likely to take longer than planned.</p></div></div>
              <ul className="plain-points">{feasibility.technicalChallenges.map(text => <li key={text}>{text}</li>)}</ul>
            </section>
          )}
        </>}
      </div>

      <p className="blueprint-note">This blueprint is a starting point. Review it with your mentor or supervisor and adjust it as you learn.</p>
    </section>
  )
}

function MilestoneList({ plan, progress }: { plan: MilestonePlanResult; progress: ReturnType<typeof useMilestoneProgress> }) {
  // The milestone to work on next starts open; the rest stay collapsed so the whole plan fits on screen.
  const [open, setOpen] = useState<Set<number>>(() => new Set(progress.next ? [progress.next.week] : []))
  const toggle = (week: number) => setOpen(current => { const next = new Set(current); if (next.has(week)) next.delete(week); else next.add(week); return next })
  const allOpen = open.size === plan.milestones.length

  return <>
    <div className="milestone-list-tools"><button type="button" className="link-button" onClick={() => setOpen(allOpen ? new Set() : new Set(plan.milestones.map(item => item.week)))}>{allOpen ? 'Collapse all' : 'Expand all'}</button></div>
    <ol className="milestone-list">{plan.milestones.map(item => {
      const status = progress.statusOf(item.week)
      const isOpen = open.has(item.week)
      const isNext = progress.next?.week === item.week
      return (
        <li key={item.week} className={`milestone-item status-${status}${isOpen ? ' open' : ''}${isNext ? ' next' : ''}`}>
          <div className="milestone-row">
            <button type="button" className="milestone-toggle" aria-expanded={isOpen} aria-controls={`milestone-${item.week}`} onClick={() => toggle(item.week)}>
              <span className="milestone-dot">{status === 'done' ? <Check size={14} /> : item.week}</span>
              <span className="milestone-copy"><span className="milestone-week">Week {item.week}{isNext && <i>Up next</i>}</span><strong>{item.title}</strong></span>
              <span className="milestone-hours">{item.estimatedHours} h</span>
              <ChevronDown size={16} className="chevron" />
            </button>
            <MilestoneStatusPicker week={item.week} status={status} saving={progress.savingWeek === item.week} onSelect={next => void progress.setStatus(item.week, next)} />
          </div>
          {isOpen && (
            <div className="milestone-detail" id={`milestone-${item.week}`}>
              <div><h4>Tasks</h4><ul className="plain-points">{item.tasks.map(task => <li key={task}>{task}</li>)}</ul></div>
              <div>
                <h4>Deliverable{item.deliverables.length === 1 ? '' : 's'}</h4><ul className="plain-points">{item.deliverables.map(text => <li key={text}>{text}</li>)}</ul>
                {item.testingCheckpoint && <><h4>Done when</h4><p>{item.testingCheckpoint}</p></>}
                {item.riskMitigation && <><h4>Tip</h4><p>{item.riskMitigation}</p></>}
              </div>
            </div>
          )}
        </li>
      )
    })}</ol>
  </>
}

function MilestoneStatusPicker({ week, status, saving, onSelect }: { week: number; status: MilestoneStatus; saving: boolean; onSelect: (status: MilestoneStatus) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const options: MilestoneStatus[] = ['planned', 'in-progress', 'half-done', 'done']

  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape) }
  }, [open])

  return <div className={`milestone-status-picker status-${status}`} ref={ref}>
    <button type="button" className="milestone-status-trigger" aria-label={`Week ${week} status: ${STATUS_LABELS[status]}. Change progress.`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)} disabled={saving}>
      {saving ? <><LoaderCircle size={13} className="spin" /> Saving…</> : <>{STATUS_LABELS[status]}<ChevronDown size={14} /></>}
    </button>
    {open && <div className="milestone-status-menu" role="menu" aria-label={`Set progress for week ${week}`}>
      {options.map(option => <button key={option} type="button" role="menuitemradio" aria-checked={option === status} className={option === status ? 'selected' : undefined} onClick={() => { setOpen(false); if (option !== status) onSelect(option) }}>
        <span>{STATUS_LABELS[option]}</span>{option === status && <Check size={14} />}
      </button>)}
    </div>}
  </div>
}

function PipelinePanel({ run, onRetry, onDemo, retrying, onCancel, cancelling }: { run: PipelineRun; onRetry: () => void; onDemo: () => void; retrying: boolean; onCancel: () => void; cancelling: boolean }) {
  const steps = new Map(run.steps.map(s => [s.agentId, s]))
  const quotaFailure = run.status === 'failed' && run.steps.some(step => step.status === 'failed' &&
    /no credits|insufficient[_\s-]?quota|credit[_\s-]?balance|billing|quota exceeded|spending limit/i.test(step.error ?? ''))
  const [expanded, setExpanded] = useState<string | null>(() => run.steps.find(s => s.status === 'failed' || s.status === 'running')?.agentId ?? null)
  const doneCount = run.steps.filter(step => step.status === 'completed').length
  const progress = run.status === 'completed' ? 100 : Math.round(doneCount / run.steps.length * 100)
  // A finished analysis collapses to one line so the blueprint is the first thing on the page.
  const [detailsOpen, setDetailsOpen] = useState(run.status !== 'completed')
  if (run.status === 'completed' && !detailsOpen) return (
    <section className="pipeline-summary" aria-labelledby="pipeline-title"style={{ marginTop: '20px' }}>
      <span className="pipeline-summary-icon"><Check size={18} /></span>
      <div>
        <h2 id="pipeline-title">Analysis complete</h2>
        <p>All {run.steps.length} specialist agents finished{run.finishedAt ? ` on ${formatDate(run.finishedAt)}` : ''}{run.analysisMode ? ` · ${run.analysisMode === 'live' ? 'Live AI analysis' : 'Demo engine'}` : ''}</p>
      </div>
      <button type="button" className="link-button" aria-expanded={false} onClick={() => setDetailsOpen(true)}>Show details <ChevronDown size={15} /></button>
    </section>
  )
  return (
    <section className="pipeline-card" aria-labelledby="pipeline-title">
      <div className="pipeline-head">
        <h2 id="pipeline-title">Analysis pipeline</h2>
        <span className="pipeline-head-end"><span className={`run-status ${run.status}`}>{RUN_LABELS[run.status]}</span>{run.status === 'completed' && <button type="button" className="link-button" aria-expanded onClick={() => setDetailsOpen(false)}>Hide details</button>}</span>
      </div>
      <p className="pipeline-note" aria-live="polite">
        {run.status === 'queued'
          ? <>Your idea was submitted on {formatDate(run.createdAt)} and is waiting for analysis to start.</>
          : run.status === 'completed' ? 'All four specialist agents completed and their outputs passed validation.' : run.status === 'failed' ? quotaFailure ? 'The live AI provider rejected this run because its API quota or billing limit is exhausted.' : 'An agent failed. Review its message and retry the analysis.' : run.status === 'cancelled' ? 'Analysis was cancelled.' : 'The specialist agents are working through the project plan.'}
      </p>
      {run.status === 'completed' && run.analysisMode && (
        <p className="pipeline-note" role="status">
          Generated by: <strong>{run.analysisMode === 'live' ? 'Live AI analysis' : 'Demo engine'}</strong>
        </p>
      )}
      {run.status === 'completed' && (
        <div className="pipeline-rerun">
          <p>Changed your profile or want a fresh plan? Run the analysis again. Your milestone progress is kept.</p>
          <button type="button" className="button button-ghost button-small" onClick={onRetry} disabled={retrying}>
            {retrying ? <><LoaderCircle size={15} className="spin" /> Starting…</> : <><RotateCcw size={14} /> Run analysis again</>}
          </button>
        </div>
      )}
      {run.status === 'failed' && (
        <div className="pipeline-retry">
          <p>{quotaFailure ? 'Add API credits or resolve the billing limit and retry live analysis. Or use the clearly labelled built-in demo engine now.' : 'Review the error shown for the failed agents, then retry the analysis.'}</p>
          <button type="button" className="button button-primary" onClick={onRetry} disabled={retrying}>
            {retrying ? <><LoaderCircle size={16} className="spin" /> Retrying…</> : <><RotateCcw size={15} /> {quotaFailure ? 'Retry live analysis' : 'Retry analysis'}</>}
          </button>
          {quotaFailure && <button type="button" className="button button-ghost" onClick={onDemo} disabled={retrying}>Use demo engine</button>}
        </div>
      )}
      {(run.status === 'queued' || run.status === 'running') && run.analysisMode === 'live' && (
        <div className="pipeline-retry"><button type="button" className="button button-ghost" onClick={onCancel} disabled={cancelling}>{cancelling ? <><LoaderCircle size={15} className="spin" /> Cancelling…</> : <><Square size={14} /> Cancel analysis</>}</button></div>
      )}

      <div className="analysis-progress" aria-label={`${doneCount} of ${run.steps.length} agents completed`}>
        <div className="analysis-progress-top"><strong>{run.status === 'completed' ? 'Your project plan is ready' : `${doneCount} of ${run.steps.length} steps complete`}</strong><span>{progress}%</span></div>
        <div className="analysis-progress-track"><span style={{ width: `${progress}%` }} /></div>
        <p>Follow each specialist’s progress. Select a step to see its update.</p>
      </div>
      <ol className="analysis-timeline">
        {AGENTS.map((agent, i) => {
          const step = steps.get(agent.id)
          const status = step?.status ?? 'queued'
          const isOpen = expanded === agent.id
          return (
            <li key={agent.id} className={`analysis-timeline-item ${status} ${isOpen ? 'open' : ''}`}>
              <button type="button" className="analysis-step-button" aria-expanded={isOpen} onClick={() => setExpanded(isOpen ? null : agent.id)}>
                <span className="analysis-step-marker" aria-hidden="true">{status === 'completed' ? <Check size={15} /> : status === 'running' ? <LoaderCircle size={15} className="spin" /> : <agent.icon size={15} />}</span>
                <span className="analysis-step-copy"><span className="analysis-step-kicker">STEP {i + 1}</span><strong>{agent.name}</strong></span>
                <span className={`analysis-step-status ${status}`}>{STEP_LABELS[status]}</span>
                <span className="analysis-step-chevron" aria-hidden="true">{isOpen ? '−' : '+'}</span>
              </button>
              {isOpen && <div className="analysis-step-detail"><p>{step?.error ?? step?.summary ?? agent.role}</p></div>}
            </li>
          )
        })}
      </ol>

      {run.status !== 'completed' && <div className="pipeline-later">
        <span className="muted-label">AVAILABLE AFTER ANALYSIS</span>
        <ul>{INTERACTIVE_MODULES.map(m => <li key={m.module}><m.icon size={15} /> <strong>{m.name}</strong> — {m.role}</li>)}</ul>
      </div>}
    </section>
  )
}
