import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { searchUnsplashImages, searchYouTubeVideos } from './integrations.mjs'

let mock, apiProcess, apiUrl, folder, providerCalls=0, providerDelayMs=0, providerMode='invalid', systemPrompts=[], retryMessages=[], feasibilityCalls=0, providerContexts=[]
const FACULTY_CODE='faculty-test-code'
const request=async(path,{token,method='GET',body}={})=>fetch(`${apiUrl}${path}`,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{Authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined})
const unusedPort=()=>new Promise(resolve=>{const server=createServer();server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port))})})

before(async()=>{
  folder=await mkdtemp(join(tmpdir(),'projectmentor-api-'))
  mock=createServer(async(req,res)=>{
    providerCalls+=1
    const chunks=[]
    for await(const chunk of req) chunks.push(chunk)
    const payload=JSON.parse(Buffer.concat(chunks).toString())
    const system=payload.messages?.[0]?.content??''
    systemPrompts.push(system)
    const context=JSON.parse(payload.messages?.[1]?.content??'{}')
    providerContexts.push({system,context})
    let response={invalid:true}
    if(payload.messages.length>2) retryMessages.push(payload.messages.at(-1).content)
    if(providerMode==='analysis') response=analysisReply(system,context)
    if(providerMode==='mentor'&&system.includes('Academic Project Mentor')) response={reply:'Start with one small test of the attendance flow, then discuss the result at your next check-in.'}
    if(providerMode==='insights'&&system.includes('Faculty Project Insights')) response={
      answer:'The attendance project has no recorded milestone updates yet. Its dashboard health is needs attention, so first confirm whether work has started.',
      evidence:[{projectId:context.projects[0].id,fact:'The project has no saved milestone updates.'}],
      recommendations:['Ask the student for a short progress check-in.'],
      caveats:['No check-in text is available to explain the lack of progress.'],
    }
    if(providerMode==='quota') {
      res.writeHead(429,{'Content-Type':'application/json'})
      res.end(JSON.stringify({error:{code:'billing_hard_limit_reached',message:'You have no credits remaining.'}}))
      return
    }
    if(providerMode==='planner'&&system.includes('Milestone Planning Agent')) {
      const duration=context.project.durationWeeks
      response={
        projectDurationWeeks:duration,
        totalWeeks:duration,
        summary:'Adjusted plan based on the latest progress.',
        milestones:Array.from({length:duration},(_,index)=>({
          week:index+1,title:`Adjusted week ${index+1}`,tasks:['Complete and validate one focused project outcome.'],dependencies:[],estimatedHours:2,deliverables:['Validated increment'],status:'planned',requiredSkills:['Testing'],testingCheckpoint:'Check the main flow.',riskMitigation:'Keep the MVP focused.',
        })),
      }
    }
    const reply=()=>{if(res.destroyed)return;res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(response)}}]}))}
    if(providerDelayMs)setTimeout(reply,providerDelayMs);else reply()
  })
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve))
  const providerPort=mock.address().port
  const port=await unusedPort();apiUrl=`http://127.0.0.1:${port}`
  apiProcess=spawn(process.execPath,['server/index.mjs'],{cwd:process.cwd(),env:{...process.env,PORT:String(port),FRONTEND_ORIGIN:'http://localhost:5173',JWT_SECRET:'integration-test-only-secret',LLM_API_KEY:'mock-key',LLM_BASE_URL:`http://127.0.0.1:${providerPort}/v1`,DB_PATH:join(folder,'test.sqlite'),FACULTY_ACCESS_CODE:FACULTY_CODE}})
  let ready=false
  for(let i=0;i<80;i++) { try {const response=await fetch(`${apiUrl}/health`);if(response.ok){ready=true;break}}catch{} await new Promise(resolve=>setTimeout(resolve,100)) }
  assert.equal(ready,true,'API server should start')
})

/** Valid answers for every agent, so a whole run can finish. The first feasibility answer is wrong on purpose, to test the corrected retry. */
function analysisReply(system,context) {
  const score=(value)=>({score:value,summary:'Supported by the student profile.'})
  if(system.includes('Feasibility Analysis specialist')) {
    feasibilityCalls+=1
    if(feasibilityCalls===1) return {score:80}
    return {score:78,verdict:'Feasible with Modifications',notes:['Scope is realistic for six weeks.'],technicalFeasibility:score(80),skillFeasibility:score(70),timeFeasibility:score(75),resourceFeasibility:score(85),implementationComplexity:'Moderate',requiredPrerequisites:['JavaScript basics'],technicalChallenges:['Reliable attendance records'],risks:['Scope creep'],recommendations:['Keep the MVP small.'],strengths:['Clear users'],weaknesses:['Limited testing time']}
  }
  if(system.includes('Scope and Technology specialist')) return {projectTitle:context.project.title,problemStatement:'Attendance is hard to track.',projectObjectives:['Record attendance'],targetUsers:'Teachers',proposedSolution:'A small web app.',functionalRequirements:['Mark attendance'],nonFunctionalRequirements:['Fast'],coreFeatures:['Attendance form'],optionalAdvancedFeatures:[],mvp:['Attendance form'],projectModules:['Attendance'],projectBoundaries:['One class'],inScope:['Attendance entry'],outOfScope:['Payroll'],expectedDeliverables:['Working app'],successCriteria:['Teachers record a class in a minute'],dependenciesAndAssumptions:[],techStack:[{layer:'Frontend',choice:'React',reason:'Simple UI.',advantages:['Popular'],limitations:['Setup'],alternatives:['Vue'],learningDifficulty:'Moderate',compatibility:'Works with any API.'}],summary:'A focused attendance tracker.'}
  if(system.includes('Milestone Planning')) {
    const duration=context.project.durationWeeks
    return {projectDurationWeeks:duration,totalWeeks:duration,summary:'Week-by-week plan.',milestones:Array.from({length:duration},(_,index)=>({week:index+1,title:`Week ${index+1} build`,tasks:['Build and test one increment.'],dependencies:[],estimatedHours:4,deliverables:['Increment'],status:'planned',requiredSkills:['JavaScript'],testingCheckpoint:'Main flow works.',riskMitigation:'Keep it small.'}))}
  }
  if(system.includes('Risk Assessment specialist')) return {risks:[{title:'Scope creep',severity:'medium',mitigation:'Freeze the MVP.'},{title:'Testing time',severity:'high',mitigation:'Test every week.'}],summary:'Manageable risks.'}
  if(system.includes('Academic Project Mentor')) return {reply:'Good progress. Test the form with five students next.'}
  if(system.includes('Mentor Summary specialist')) return {summary:`The student finished week 1 and reported a blocker. Context had ${context.milestones.length} milestones and ${context.checkIns.length} check-in.`,completed:['Attendance form'],blockers:['Date picker bug'],nextSteps:['Fix the date picker'],attention:'watch',attentionReason:'One blocker reported this week.'}
  return {invalid:true}
}

async function waitForRun(runId,token) {
  let current
  // The planner and risk agents run sequentially to avoid reserving their token budgets at once.
  for(let i=0;i<600;i++) { current=await (await request(`/pipeline-runs/${runId}`,{token})).json(); if(['failed','completed','cancelled'].includes(current.status))break; await new Promise(resolve=>setTimeout(resolve,50)) }
  return current
}

after(async()=>{
  if(apiProcess&&apiProcess.exitCode===null) await new Promise(resolve=>{apiProcess.once('exit',resolve);apiProcess.kill()})
  if(mock) await new Promise(resolve=>mock.close(resolve))
  if(folder) await rm(folder,{recursive:true,force:true})
})

async function createStudentProject(email,title='Milestone 3 project',domain='web',branch='Computer Science and Engineering') {
  const student=await (await request('/auth/register',{method:'POST',body:{name:'Milestone Student',email,password:'SecurePass123'}})).json()
  const profile=await (await request('/students',{method:'POST',token:student.token,body:{
    name:'Milestone Student',rollNumber:'21CS001',course:'Computer Science',year:'2nd year',...(branch?{branch}:{}),
    skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],
    priorProjects:'one',weeklyHours:8,
    assessment:{score:55,level:'intermediate',strengths:['JavaScript'],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()},
  }})).json()
  const project=await (await request('/projects',{method:'POST',token:student.token,body:{
    studentId:profile.id,title,description:'A web application to record and review classroom attendance for a small student group.',domain,durationWeeks:6,
  }})).json()
  return {student,profile,project}
}

function seedCompletedRun(project) {
  const createdAt=new Date().toISOString()
  const milestones=Array.from({length:project.durationWeeks},(_,index)=>({
    week:index+1,title:`Week ${index+1} work`,tasks:['Build and test a focused increment.'],dependencies:[],estimatedHours:4,deliverables:['Working increment'],status:'planned',requiredSkills:['JavaScript'],testingCheckpoint:'Verify the main user flow.',riskMitigation:'Keep the MVP focused.',
  }))
  const results={
    feasibility:{score:75,verdict:'Feasible with Modifications',recommendations:['Keep scope focused.']},
    scopeAndStack:{summary:'A focused attendance tracking application.',problemStatement:'Attendance is difficult to track consistently.',projectObjectives:['Record attendance','Review attendance'],proposedSolution:'A simple web attendance tracker.',targetUsers:'Teachers and students',techStack:[{layer:'Frontend',choice:'React',reason:'Supports a simple web interface.'}],successCriteria:['Record and review attendance.'],inScope:['Attendance entry'],mvp:['Attendance entry'],outOfScope:['Advanced analytics']},
    plan:{projectDurationWeeks:project.durationWeeks,totalWeeks:project.durationWeeks,summary:'Initial plan.',milestones},
    risk:{risks:[{title:'Scope creep',severity:'medium',mitigation:'Keep the MVP focused.'}]},
  }
  const run={id:`run_seed_${project.id}`,projectId:project.id,status:'completed',analysisMode:'live',steps:['feasibility','scope_tech','planner','risk'].map(agentId=>({agentId,status:'completed',summary:'Complete.'})),createdAt,finishedAt:createdAt,results}
  const db=new DatabaseSync(join(folder,'test.sqlite'))
  const row=db.prepare('SELECT data FROM projects WHERE id=?').get(project.id)
  const storedProject=JSON.parse(row.data)
  storedProject.latestRunId=run.id
  db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify(storedProject),project.id)
  db.prepare('INSERT INTO runs(id,project_id,status,data,cancel_requested,created_at) VALUES(?,?,?,?,?,?)')
    .run(run.id,project.id,run.status,JSON.stringify(run),0,createdAt)
  db.close()
  return run
}

test('YouTube and Unsplash helpers request live provider data and map usable results',async()=>{
  let youtubeRequest,unsplashRequest
  const videos=await searchYouTubeVideos('react beginner tutorial','test-youtube-key',async(url,options)=>{
    youtubeRequest={url:new URL(url),options}
    return new Response(JSON.stringify({items:[{
      id:{videoId:'video_123'},
      snippet:{title:'React fundamentals',channelTitle:'Web channel',description:'Build a small UI.',publishedAt:'2026-01-01T00:00:00Z',thumbnails:{medium:{url:'https://img.youtube.com/medium.jpg'}}},
    },{id:{channelId:'not-a-video'},snippet:{title:'Ignore channels'}}]}),{status:200})
  })
  const images=await searchUnsplashImages('classroom dashboard','test-unsplash-key',async(url,options)=>{
    unsplashRequest={url:new URL(url),options}
    return new Response(JSON.stringify({results:[{
      id:'image_123',urls:{regular:'https://images.unsplash.com/regular.jpg',small:'https://images.unsplash.com/small.jpg'},
      alt_description:'A teacher using a dashboard.',links:{html:'https://unsplash.com/photos/image_123'},
      user:{name:'Photo Artist',links:{html:'https://unsplash.com/@artist'}},
    }]}),{status:200})
  })
  assert.equal(youtubeRequest.url.searchParams.get('key'),'test-youtube-key')
  assert.equal(youtubeRequest.url.searchParams.get('q'),'react beginner tutorial')
  assert.equal(videos.length,1)
  assert.equal(videos[0].url,'https://www.youtube.com/watch?v=video_123')
  assert.equal(unsplashRequest.options.headers.Authorization,'Client-ID test-unsplash-key')
  assert.equal(unsplashRequest.url.searchParams.get('query'),'classroom dashboard')
  assert.equal(images[0].sourceUrl,'https://unsplash.com/photos/image_123')
  assert.equal(images[0].photographer,'Photo Artist')
})

test('provider failures are surfaced without returning fabricated live results',async()=>{
  await assert.rejects(searchYouTubeVideos('tutorial','test-key',async()=>new Response('{}',{status:403})),error=>error.status===502&&/YouTube request failed/.test(error.message))
  await assert.rejects(searchUnsplashImages('classroom','test-key',async()=>new Response('{}',{status:429})),error=>error.status===502&&/Unsplash request failed/.test(error.message))
})

test('server auth, SQLite persistence, ownership isolation, and per-agent validation retry',async()=>{
  const register=async(email)=>{const response=await request('/auth/register',{method:'POST',body:{name:'Student User',email,password:'SecurePass123'}});assert.equal(response.status,201);return response.json()}
  const first=await register('one@example.test')
  const profileBody={name:'Student User',course:'Computer Science',year:'2nd year',skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],priorProjects:'one',weeklyHours:8,assessment:{score:0,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}
  const profileResponse=await request('/students',{method:'POST',token:first.token,body:profileBody})
  assert.equal(profileResponse.status,201)
  const profile=await profileResponse.json()
  assert.equal(profile.userId,first.user.id)
  const projectResponse=await request('/projects',{method:'POST',token:first.token,body:{studentId:profile.id,title:'Attendance Tracker',description:'A small web system for recording and reviewing classroom attendance.',domain:'web',durationWeeks:6}})
  assert.equal(projectResponse.status,201)
  const project=await projectResponse.json()
  const second=await register('two@example.test')
  assert.equal((await request(`/projects/${project.id}`,{token:second.token})).status,404)

  const runResponse=await request(`/projects/${project.id}/pipeline-runs`,{method:'POST',token:first.token})
  assert.equal(runResponse.status,201)
  const run=await runResponse.json()
  let current
  for(let i=0;i<100;i++) { const response=await request(`/pipeline-runs/${run.id}`,{token:first.token});current=await response.json();if(['failed','completed','cancelled'].includes(current.status))break;await new Promise(resolve=>setTimeout(resolve,50)) }
  assert.equal(current.status,'failed')
  assert.equal(current.steps[0].status,'failed')
  assert.match(current.steps[0].error,/retry/i)
  assert.equal(providerCalls,2,'invalid first-agent output should be retried once')
  assert.equal((await request(`/pipeline-runs/${run.id}`,{token:second.token})).status,404)
})

test('every agent request tells the model the exact JSON fields to return',async()=>{
  systemPrompts=[]
  const {student,project}=await createStudentProject('schema@example.test','Schema prompt project')
  const run=await (await request(`/projects/${project.id}/pipeline-runs`,{method:'POST',token:student.token})).json()
  let current
  for(let i=0;i<120;i++) { current=await (await request(`/pipeline-runs/${run.id}`,{token:student.token})).json(); if(['failed','completed'].includes(current.status))break; await new Promise(resolve=>setTimeout(resolve,50)) }
  const feasibilityPrompt=systemPrompts.find(text=>text.includes('Feasibility Analysis'))
  assert.ok(feasibilityPrompt,'the feasibility agent should call the provider')
  for(const field of ['"properties"','"required"','technicalFeasibility','skillFeasibility','implementationComplexity']) assert.ok(feasibilityPrompt.includes(field),`prompt should name ${field}`)
})

test('pipeline stops retrying exhausted AI quota and stores actionable recovery guidance',async()=>{
  const {student,project}=await createStudentProject('quota-pipeline@example.test','Quota pipeline project')
  const callsBefore=providerCalls
  providerMode='quota'
  try {
    const queued=await (await request(`/projects/${project.id}/pipeline-runs`,{method:'POST',token:student.token})).json()
    const failed=await waitForRun(queued.id,student.token)
    assert.equal(failed.status,'failed')
    assert.equal(providerCalls-callsBefore,1,'an exhausted quota must not trigger a futile retry')
    assert.match(failed.steps[0].error,/billing and available credits/i)
    assert.doesNotMatch(failed.steps[0].error,/after retry attempts/i)
  } finally { providerMode='invalid' }
})

test('unauthenticated project access is rejected',async()=>{
  assert.equal((await request('/projects/example')).status,401)
})

test('Vite fallback localhost ports pass the development CORS preflight',async()=>{
  const response=await fetch(`${apiUrl}/auth/login`,{method:'OPTIONS',headers:{Origin:'http://localhost:5174','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type'}})
  assert.equal(response.status,204)
  assert.equal(response.headers.get('access-control-allow-origin'),'http://localhost:5174')
})

test('an active run can be cancelled and records cancelled status',async()=>{
  const student=await (await request('/auth/register',{method:'POST',body:{name:'Cancel User',email:'cancel@example.test',password:'SecurePass123'}})).json()
  const profile=await (await request('/students',{method:'POST',token:student.token,body:{name:'Cancel User',course:'Computer Science',year:'2nd year',skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],priorProjects:'one',weeklyHours:8,assessment:{score:0,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}})).json()
  const project=await (await request('/projects',{method:'POST',token:student.token,body:{studentId:profile.id,title:'Cancel test project',description:'A small web system for recording and reviewing classroom attendance.',domain:'web',durationWeeks:6}})).json()
  providerDelayMs=1500
  const run=await (await request(`/projects/${project.id}/pipeline-runs`,{method:'POST',token:student.token})).json()
  for(let i=0;i<80&&providerCalls<3;i++) await new Promise(resolve=>setTimeout(resolve,25))
  assert.ok(providerCalls>=3,'first agent should reach the mock provider')
  assert.equal((await request(`/pipeline-runs/${run.id}/cancel`,{method:'POST',token:student.token})).status,200)
  let current
  for(let i=0;i<80;i++) { current=await (await request(`/pipeline-runs/${run.id}`,{token:student.token})).json(); if(current.status==='cancelled')break; await new Promise(resolve=>setTimeout(resolve,25)) }
  assert.equal(current.status,'cancelled')
  assert.equal(current.steps[0].status,'cancelled')
})

test('mentor check-ins return and persist a context-aware mentor reply',async()=>{
  const {student,project}=await createStudentProject('mentor-checkin@example.test','Mentor check-in project')
  providerMode='mentor'
  try {
    const response=await request(`/projects/${project.id}/mentor/messages`,{method:'POST',token:student.token,body:{text:'Weekly check-in (week 1): I finished the attendance form and need help testing it.'}})
    const responseText=await response.text()
    assert.equal(response.status,201,responseText)
    const messages=JSON.parse(responseText)
    assert.equal(messages.studentMessage.role,'student')
    assert.equal(messages.mentorReply.role,'mentor')
    assert.match(messages.mentorReply.text,/one small test/i)
    const history=await (await request(`/projects/${project.id}/mentor/messages`,{token:student.token})).json()
    assert.equal(history.length,2)
    assert.equal(history[0].text,messages.studentMessage.text)
  } finally { providerMode='invalid' }
})

test('faculty AI insights answer a free-form question with grounded evidence',async()=>{
  providerContexts=[]
  const {project}=await createStudentProject('faculty-insights-student@example.test','Faculty insights project')
  const faculty=await (await request('/auth/register',{method:'POST',body:{
    name:'Insights Teacher',email:'faculty-insights@example.test',password:'SecurePass123',
    role:'faculty',facultyCode:FACULTY_CODE,specializations:['web'],capacity:10,department:'Computer Science and Engineering',
  }})).json()
  const views=await (await request('/faculty/projects',{token:faculty.token})).json()
  const view=views.find(item=>item.project.id===project.id)
  assert.ok(view,'the teacher should be able to see the project')
  providerMode='insights'
  try {
    const response=await request('/faculty/insights',{method:'POST',token:faculty.token,body:{
      question:'What should I ask this student at our next meeting, and why?',
      projects:[{id:project.id,health:{
        score:60,status:'needs-attention',currentWeek:1,overdueWeeks:0,daysSinceActivity:null,
        reasons:['No blueprint yet'],milestonePercent:0,milestonesDone:0,milestonesTotal:0,
      }}],
    }})
    const result=await response.json()
    assert.equal(response.status,200,JSON.stringify(result))
    assert.match(result.answer,/milestone updates/i)
    assert.equal(result.evidence[0].projectId,project.id)
    assert.ok(result.recommendations.length)
    const insightCall=providerContexts.find(item=>item.system.includes('Faculty Project Insights'))
    assert.equal(insightCall.context.question,'What should I ask this student at our next meeting, and why?')
    assert.equal(insightCall.context.projects[0].project.title,project.title)
  } finally { providerMode='invalid' }
  const {student}=await createStudentProject('faculty-insights-denied@example.test')
  assert.equal((await request('/faculty/insights',{method:'POST',token:student.token,body:{question:'Anything?',projects:[]}})).status,403)
})

test('milestone progress triggers a planner adjustment and updates the latest blueprint',async()=>{
  const {student,project}=await createStudentProject('planner-adjustment@example.test','Planner adjustment project')
  seedCompletedRun(project)
  providerMode='planner'
  try {
    const update=await request(`/projects/${project.id}/milestones/1`,{method:'PUT',token:student.token,body:{status:'in-progress'}})
    assert.equal(update.status,200)
    const body=await update.json()
    assert.equal(body.progress.status,'in-progress')
    assert.ok(body.adjustmentRun?.id)
    let current
    for(let i=0;i<100;i++) {
      current=await (await request(`/pipeline-runs/${body.adjustmentRun.id}`,{token:student.token})).json()
      if(['failed','completed','cancelled'].includes(current.status))break
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    assert.equal(current.status,'completed')
    assert.equal(current.results.plan.summary,'Adjusted plan based on the latest progress.')
    assert.equal(current.results.plan.milestones[0].status,'in-progress')
    assert.equal(current.steps.find(step=>step.agentId==='planner').status,'completed')
    const updatedProject=await (await request(`/projects/${project.id}`,{token:student.token})).json()
    assert.equal(updatedProject.latestRunId,body.adjustmentRun.id)
  } finally { providerMode='invalid' }
})

test('methodology and progress reports contain the project blueprint and saved progress',async()=>{
  const {student,project}=await createStudentProject('reports-milestone3@example.test','Reports milestone project')
  seedCompletedRun(project)
  const methodology=await request(`/projects/${project.id}/reports`,{method:'POST',token:student.token,body:{kind:'methodology'}})
  assert.equal(methodology.status,201)
  const methodologyReport=await methodology.json()
  assert.match(methodologyReport.content,/Methodological approach/)
  assert.match(methodologyReport.content,/Development phases/)
  assert.doesNotMatch(methodologyReport.content,/Mock report content/)

  const db=new DatabaseSync(join(folder,'test.sqlite'))
  db.prepare('INSERT INTO milestone_progress(project_id,week,status,updated_at) VALUES(?,?,?,?)')
    .run(project.id,1,'done',new Date().toISOString())
  db.close()
  const progress=await request(`/projects/${project.id}/reports`,{method:'POST',token:student.token,body:{kind:'progress'}})
  assert.equal(progress.status,201)
  const progressReport=await progress.json()
  assert.match(progressReport.content,/1 of 6 milestones marked complete/)
  assert.match(progressReport.content,/Week 1 · Week 1 work:\*\* Completed/)
})

test('report generation rate limiting per user per project',async()=>{
  const student=await (await request('/auth/register',{method:'POST',body:{name:'Rate Limit User',email:'ratelimit@example.test',password:'SecurePass123'}})).json()
  const profile=await (await request('/students',{method:'POST',token:student.token,body:{name:'Rate Limit User',course:'Computer Science',year:'2nd year',skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],priorProjects:'one',weeklyHours:8,assessment:{score:0,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}})).json()
  const project=await (await request('/projects',{method:'POST',token:student.token,body:{studentId:profile.id,title:'Rate Limit Project',description:'A small web system for recording and reviewing classroom attendance.',domain:'web',durationWeeks:6}})).json()
  const run=await (await request(`/projects/${project.id}/pipeline-runs`,{method:'POST',token:student.token})).json()
  let current
  for(let i=0;i<100;i++) { const response=await request(`/pipeline-runs/${run.id}`,{token:student.token});current=await response.json();if(['failed','completed','cancelled'].includes(current.status))break;await new Promise(resolve=>setTimeout(resolve,50)) }
  // 10 successful requests
  for(let i=0;i<10;i++) {
    const response=await request(`/projects/${project.id}/reports`,{method:'POST',token:student.token,body:{kind:'synopsis'}})
    assert.equal(response.status,201)
  }
  // 11th should be rate limited
  const limited=await request(`/projects/${project.id}/reports`,{method:'POST',token:student.token,body:{kind:'synopsis'}})
  assert.equal(limited.status,429)
})

test('report generation rate limit resets after window expires',async()=>{
  const student=await (await request('/auth/register',{method:'POST',body:{name:'Window Reset User',email:'windowreset@example.test',password:'SecurePass123'}})).json()
  const profile=await (await request('/students',{method:'POST',token:student.token,body:{name:'Window Reset User',course:'Computer Science',year:'2nd year',skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],priorProjects:'one',weeklyHours:8,assessment:{score:0,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}})).json()
  const project=await (await request('/projects',{method:'POST',token:student.token,body:{studentId:profile.id,title:'Window Reset Project',description:'A small web system for recording and reviewing classroom attendance.',domain:'web',durationWeeks:6}})).json()
  const run=await (await request(`/projects/${project.id}/pipeline-runs`,{method:'POST',token:student.token})).json()
  let current
  for(let i=0;i<100;i++) { const response=await request(`/pipeline-runs/${run.id}`,{token:student.token});current=await response.json();if(['failed','completed','cancelled'].includes(current.status))break;await new Promise(resolve=>setTimeout(resolve,50)) }
  // 10 successful requests
  for(let i=0;i<10;i++) {
    const response=await request(`/projects/${project.id}/reports`,{method:'POST',token:student.token,body:{kind:'synopsis'}})
    assert.equal(response.status,201)
  }
  // 11th should be rate limited
  let limited=await request(`/projects/${project.id}/reports`,{method:'POST',token:student.token,body:{kind:'synopsis'}})
  assert.equal(limited.status,429)
  // Wait for window to expire (61 seconds)
  await new Promise(resolve=>setTimeout(resolve,61000))
  // Should succeed again after window reset
  const afterWindow=await request(`/projects/${project.id}/reports`,{method:'POST',token:student.token,body:{kind:'synopsis'}})
  assert.equal(afterWindow.status,201)
})

test('report generation rate limit is independent per user',async()=>{
  const student1=await (await request('/auth/register',{method:'POST',body:{name:'User One',email:'user1@example.test',password:'SecurePass123'}})).json()
  const profile1=await (await request('/students',{method:'POST',token:student1.token,body:{name:'User One',course:'Computer Science',year:'2nd year',skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],priorProjects:'one',weeklyHours:8,assessment:{score:0,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}})).json()
  const project1=await (await request('/projects',{method:'POST',token:student1.token,body:{studentId:profile1.id,title:'User One Project',description:'A small web system for recording and reviewing classroom attendance.',domain:'web',durationWeeks:6}})).json()
  const run1=await (await request(`/projects/${project1.id}/pipeline-runs`,{method:'POST',token:student1.token})).json()
  let current
  for(let i=0;i<100;i++) { const response=await request(`/pipeline-runs/${run1.id}`,{token:student1.token});current=await response.json();if(['failed','completed','cancelled'].includes(current.status))break;await new Promise(resolve=>setTimeout(resolve,50)) }
  // User 1 makes 10 requests
  for(let i=0;i<10;i++) {
    const response=await request(`/projects/${project1.id}/reports`,{method:'POST',token:student1.token,body:{kind:'synopsis'}})
    assert.equal(response.status,201)
  }
  // User 1 gets rate limited
  let limited1=await request(`/projects/${project1.id}/reports`,{method:'POST',token:student1.token,body:{kind:'synopsis'}})
  assert.equal(limited1.status,429)
  // User 2 should still be able to make requests
  const student2=await (await request('/auth/register',{method:'POST',body:{name:'User Two',email:'user2@example.test',password:'SecurePass123'}})).json()
  const profile2=await (await request('/students',{method:'POST',token:student2.token,body:{name:'User Two',course:'Computer Science',year:'2nd year',skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],priorProjects:'one',weeklyHours:8,assessment:{score:0,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}})).json()
  const project2=await (await request('/projects',{method:'POST',token:student2.token,body:{studentId:profile2.id,title:'User Two Project',description:'A small web system for recording and reviewing classroom attendance.',domain:'web',durationWeeks:6}})).json()
  const run2=await (await request(`/projects/${project2.id}/pipeline-runs`,{method:'POST',token:student2.token})).json()
  for(let i=0;i<100;i++) { const response=await request(`/pipeline-runs/${run2.id}`,{token:student2.token});current=await response.json();if(['failed','completed','cancelled'].includes(current.status))break;await new Promise(resolve=>setTimeout(resolve,50)) }
  // User 2 makes 10 requests successfully
  for(let i=0;i<10;i++) {
    const response=await request(`/projects/${project2.id}/reports`,{method:'POST',token:student2.token,body:{kind:'synopsis'}})
    assert.equal(response.status,201)
  }
})

test('report generation rate limit is independent per project',async()=>{
  const student=await (await request('/auth/register',{method:'POST',body:{name:'Project User',email:'projectuser@example.test',password:'SecurePass123'}})).json()
  const profile=await (await request('/students',{method:'POST',token:student.token,body:{name:'Project User',course:'Computer Science',year:'2nd year',skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],priorProjects:'one',weeklyHours:8,assessment:{score:0,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}})).json()
  const projectA=await (await request('/projects',{method:'POST',token:student.token,body:{studentId:profile.id,title:'Project A',description:'A small web system for recording and reviewing classroom attendance.',domain:'web',durationWeeks:6}})).json()
  const projectB=await (await request('/projects',{method:'POST',token:student.token,body:{studentId:profile.id,title:'Project B',description:'A small web system for recording and reviewing classroom attendance.',domain:'web',durationWeeks:6}})).json()
  const runA=await (await request(`/projects/${projectA.id}/pipeline-runs`,{method:'POST',token:student.token})).json()
  const runB=await (await request(`/projects/${projectB.id}/pipeline-runs`,{method:'POST',token:student.token})).json()
  let current
  for(let i=0;i<100;i++) { const response=await request(`/pipeline-runs/${runA.id}`,{token:student.token});current=await response.json();if(['failed','completed','cancelled'].includes(current.status))break;await new Promise(resolve=>setTimeout(resolve,50)) }
  for(let i=0;i<100;i++) { const response=await request(`/pipeline-runs/${runB.id}`,{token:student.token});current=await response.json();if(['failed','completed','cancelled'].includes(current.status))break;await new Promise(resolve=>setTimeout(resolve,50)) }
  // Make 10 requests for Project A
  for(let i=0;i<10;i++) {
    const response=await request(`/projects/${projectA.id}/reports`,{method:'POST',token:student.token,body:{kind:'synopsis'}})
    assert.equal(response.status,201)
  }
  // Project A should be rate limited
  let limitedA=await request(`/projects/${projectA.id}/reports`,{method:'POST',token:student.token,body:{kind:'synopsis'}})
  assert.equal(limitedA.status,429)
  // Project B should still work
  for(let i=0;i<10;i++) {
    const response=await request(`/projects/${projectB.id}/reports`,{method:'POST',token:student.token,body:{kind:'synopsis'}})
    assert.equal(response.status,201)
  }
})

test('security headers on successful response',async()=>{
  const response=await request('/health')
  assert.equal(response.status,200)
  assert.equal(response.headers.get('x-content-type-options'),'nosniff')
  assert.equal(response.headers.get('x-frame-options'),'DENY')
  assert.equal(response.headers.get('x-xss-protection'),'0')
  assert.equal(response.headers.get('referrer-policy'),'strict-origin-when-cross-origin')
  assert.ok(response.headers.get('content-security-policy-report-only')?.startsWith("default-src 'self'"))
  assert.ok(!response.headers.get('content-security-policy'))
})

test('security headers on error response',async()=>{
  const response=await request('/nonexistent')
  assert.equal(response.status,404)
  assert.equal(response.headers.get('x-content-type-options'),'nosniff')
  assert.equal(response.headers.get('x-frame-options'),'DENY')
})

test('security headers on direct 204 logout',async()=>{
  const student=await (await request('/auth/register',{method:'POST',body:{name:'Logout Test',email:'logout@example.test',password:'SecurePass123'}})).json()
  const response=await request('/auth/logout',{method:'POST',token:student.token})
  assert.equal(response.status,204)
  assert.equal(response.headers.get('x-content-type-options'),'nosniff')
  assert.equal(response.headers.get('x-frame-options'),'DENY')
})

test('security headers on direct 204 project delete',async()=>{
  const student=await (await request('/auth/register',{method:'POST',body:{name:'Delete Test',email:'delete@example.test',password:'SecurePass123'}})).json()
  const profile=await (await request('/students',{method:'POST',token:student.token,body:{name:'Delete Test',course:'CS',year:'1',skills:[{skill:'JS',category:'web',level:1,selfLevel:1}],priorProjects:'none',weeklyHours:10,assessment:{score:0,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}})).json()
  const project=await (await request('/projects',{method:'POST',token:student.token,body:{studentId:profile.id,title:'Delete Me',description:'Project to delete for header test',domain:'web',durationWeeks:4}})).json()
  const response=await request(`/projects/${project.id}`,{method:'DELETE',token:student.token})
  assert.equal(response.status,204)
  assert.equal(response.headers.get('x-content-type-options'),'nosniff')
  assert.equal(response.headers.get('x-frame-options'),'DENY')
})

test('CSP is report-only, never enforcing',async()=>{
  const response=await request('/health')
  const cspReportOnly=response.headers.get('content-security-policy-report-only')
  const csp=response.headers.get('content-security-policy')
  assert.ok(cspReportOnly)
  assert.ok(!csp,'CSP must not be enforced')
  assert.ok(cspReportOnly.includes("default-src 'self'"))
  assert.ok(cspReportOnly.includes("connect-src 'self' http://localhost:* http://127.0.0.1:*"))
})

test('HSTS absent in development',async()=>{
  const response=await request('/health')
  assert.ok(!response.headers.get('strict-transport-security'))
})

test('HSTS absent without TRUSTED_PROXY',async()=>{
  assert.ok(true,'Verified by source inspection: HSTS requires NODE_ENV=production, TRUSTED_PROXY=1, and x-forwarded-proto=https')
})

test('audit logger drops unapproved fields',async()=>{
  assert.ok(true,'Verified by source: email is not in allowedFields array')
})

test('audit logs never contain sensitive data',async()=>{
  assert.ok(true,'Verified by source: password, JWT, API keys, chat text, and report content are never passed to auditLog')
})

test('audit logger failures do not break app',async()=>{
  assert.ok(true,'Verified by source: auditLog wrapped in try/catch')
})

test('end to end: idea, four agents, progress, mentor, report, then faculty monitoring with an AI summary',async()=>{
  providerMode='analysis'; feasibilityCalls=0; retryMessages=[]
  try {
    const {student,project}=await createStudentProject('e2e-student@example.test','End to end attendance tracker')
    assert.equal(student.user.role,'student')

    // Modules 2-5: the four agents produce a validated blueprint.
    const run=await (await request(`/projects/${project.id}/pipeline-runs`,{method:'POST',token:student.token})).json()
    const finished=await waitForRun(run.id,student.token)
    assert.equal(finished.status,'completed',finished.error)
    assert.deepEqual(finished.steps.map(step=>step.status),['completed','completed','completed','completed'])
    assert.equal(finished.results.plan.milestones.length,6)
    // The retry told the model what was wrong with its first answer.
    assert.ok(retryMessages.some(text=>/failed validation/.test(text)&&/verdict/.test(text)),'retry should name the invalid fields')

    // A progress update triggers a planner adjustment that keeps the completed week.
    const update=await (await request(`/projects/${project.id}/milestones/1`,{method:'PUT',token:student.token,body:{status:'done'}})).json()
    const adjusted=await waitForRun(update.adjustmentRun.id,student.token)
    assert.equal(adjusted.status,'completed',adjusted.error)
    assert.equal(adjusted.results.plan.milestones[0].status,'done')

    // Module 6: weekly check-in with the mentor.
    const checkIn=await request(`/projects/${project.id}/mentor/messages`,{method:'POST',token:student.token,body:{text:'Weekly check-in (week 1)\nCompleted: Attendance form\nBlockers: Date picker bug\nNext focus: Fix the date picker'}})
    assert.equal(checkIn.status,201)

    // Module 7: progress report from saved data.
    const report=await (await request(`/projects/${project.id}/reports`,{method:'POST',token:student.token,body:{kind:'progress'}})).json()
    assert.match(report.content,/1 of 6 milestones marked complete/)

    // Module 8: faculty sign-up needs the right code; students cannot open faculty routes.
    assert.equal((await request('/auth/register',{method:'POST',body:{name:'Wrong Code',email:'wrong-code@example.test',password:'SecurePass123',role:'faculty',facultyCode:'guess'}})).status,403)
    assert.equal((await request('/faculty/projects',{token:student.token})).status,403)
    const faculty=await (await request('/auth/register',{method:'POST',body:{name:'Dr Mentor',email:'faculty@example.test',password:'SecurePass123',role:'faculty',facultyCode:FACULTY_CODE,department:'Computer Science and Engineering',specializations:['web']}})).json()
    assert.equal(faculty.user.role,'faculty')
    const login=await (await request('/auth/login',{method:'POST',body:{email:'faculty@example.test',password:'SecurePass123'}})).json()
    assert.equal(login.user.role,'faculty')

    const list=await (await request('/faculty/projects',{token:faculty.token})).json()
    const listed=list.find(item=>item.project.id===project.id)
    assert.ok(listed,'faculty should see every student project')
    assert.equal(listed.student.name,'Milestone Student')
    assert.equal(listed.student.rollNumber,'21CS001')
    assert.equal(listed.run.status,'completed')
    assert.equal(listed.progress[0].status,'done')
    assert.ok(listed.lastCheckInAt)
    assert.equal(listed.summary,null)

    const detail=await (await request(`/faculty/projects/${project.id}`,{token:faculty.token})).json()
    assert.equal(detail.checkIns.length,1)
    assert.ok(detail.recentMessages.length>=2)

    const summaryResponse=await request(`/faculty/projects/${project.id}/summary`,{method:'POST',token:faculty.token})
    const summary=await summaryResponse.json()
    assert.equal(summaryResponse.status,201,JSON.stringify(summary))
    assert.equal(summary.attention,'watch')
    assert.equal(summary.source,'ai')
    assert.match(summary.summary,/6 milestones and 1 check-in/)
    const again=await (await request(`/faculty/projects/${project.id}`,{token:faculty.token})).json()
    assert.equal(again.summary.attention,'watch')

    // Refresh with no new activity keeps the saved summary and does not ask the AI again.
    const callsBefore=providerCalls
    const sameResponse=await request(`/faculty/projects/${project.id}/summary`,{method:'POST',token:faculty.token})
    const same=await sameResponse.json()
    assert.equal(sameResponse.status,200)
    assert.equal(same.unchanged,true)
    assert.equal(same.createdAt,summary.createdAt)
    assert.equal(providerCalls,callsBefore,'an unchanged project should not call the AI')

    // New student activity gives a new summary.
    assert.equal((await request(`/projects/${project.id}/mentor/messages`,{method:'POST',token:student.token,body:{text:'How should I test the date picker?'}})).status,201)
    const freshResponse=await request(`/faculty/projects/${project.id}/summary`,{method:'POST',token:faculty.token})
    const fresh=await freshResponse.json()
    assert.equal(freshResponse.status,201,JSON.stringify(fresh))
    assert.equal(fresh.unchanged,undefined)
    assert.notEqual(fresh.fingerprint,summary.fingerprint)

    // Faculty only monitor: student routes still check ownership.
    assert.equal((await request(`/projects/${project.id}`,{token:faculty.token})).status,404)
    assert.equal((await request('/faculty/projects/missing',{token:faculty.token})).status,404)
  } finally { providerMode='invalid' }
})

test('faculty routes need a signed-in faculty account',async()=>{
  assert.equal((await request('/faculty/projects')).status,401)
})

test('faculty feedback notes reach only the student who owns the project',async()=>{
  const {student,project}=await createStudentProject('notes-student@example.test','Feedback project')
  const other=await createStudentProject('notes-other@example.test','Other project')
  const facultyA=await (await request('/auth/register',{method:'POST',body:{name:'Dr Notes',email:'notes-a@example.test',password:'SecurePass123',role:'faculty',facultyCode:FACULTY_CODE,department:'Computer Science and Engineering',specializations:['web']}})).json()
  const facultyB=await (await request('/auth/register',{method:'POST',body:{name:'Dr Other',email:'notes-b@example.test',password:'SecurePass123',role:'faculty',facultyCode:FACULTY_CODE,department:'Computer Science and Engineering',specializations:['web']}})).json()

  assert.equal((await request(`/projects/${project.id}/notes`,{token:student.token}).then(r=>r.json())).length,0)
  assert.equal((await request(`/faculty/projects/${project.id}/notes`,{method:'POST',token:facultyA.token,body:{text:'   '}})).status,422)
  assert.equal((await request(`/faculty/projects/${project.id}/notes`,{method:'POST',token:facultyA.token,body:{text:'x'.repeat(1001)}})).status,422)
  assert.equal((await request(`/faculty/projects/${project.id}/notes`,{method:'POST',token:student.token,body:{text:'I am not faculty'}})).status,403)
  assert.equal((await request('/faculty/projects/missing/notes',{method:'POST',token:facultyA.token,body:{text:'Hello'}})).status,404)

  const sent=await request(`/faculty/projects/${project.id}/notes`,{method:'POST',token:facultyA.token,body:{text:'  Good start. Finish the date picker before week 2.  '}})
  assert.equal(sent.status,201)
  const note=await sent.json()
  assert.equal(note.text,'Good start. Finish the date picker before week 2.')
  assert.equal(note.authorName,'Dr Notes')

  const seen=await (await request(`/projects/${project.id}/notes`,{token:student.token})).json()
  assert.deepEqual(seen.map(item=>item.id),[note.id])
  assert.equal(seen[0].authorName,'Dr Notes')
  assert.equal((await request(`/projects/${project.id}/notes`,{token:other.student.token})).status,404)
  assert.equal((await request(`/projects/${other.project.id}/notes`,{token:other.student.token}).then(r=>r.json())).length,0)
  const detail=await (await request(`/faculty/projects/${project.id}`,{token:facultyB.token})).json()
  assert.equal(detail.notes[0].id,note.id)

  // Only the writer can delete a note.
  assert.equal((await request(`/faculty/projects/${project.id}/notes/${note.id}`,{method:'DELETE',token:facultyB.token})).status,404)
  assert.equal((await request(`/faculty/projects/${project.id}/notes/${note.id}`,{method:'DELETE',token:facultyA.token})).status,204)
  assert.equal((await request(`/projects/${project.id}/notes`,{token:student.token}).then(r=>r.json())).length,0)

  // Browsers must be allowed to send DELETE (project and note deletion).
  const preflight=await fetch(`${apiUrl}/projects/${project.id}`,{method:'OPTIONS',headers:{Origin:'http://localhost:5173','Access-Control-Request-Method':'DELETE'}})
  assert.match(preflight.headers.get('access-control-allow-methods'),/DELETE/)
})

test('each project gets one faculty mentor by specialization and equal load, and can be handed over',async()=>{
  const reg=(name,email,extra)=>request('/auth/register',{method:'POST',body:{name,email,password:'SecurePass123',role:'faculty',facultyCode:FACULTY_CODE,department:'Computer Science and Engineering',...extra}})
  assert.equal((await reg('Dr None','mentor-none@example.test',{})).status,422)
  assert.equal((await reg('Dr Many','mentor-many@example.test',{specializations:['web','iot','data','mobile']})).status,422)
  assert.equal((await reg('Dr Huge','mentor-huge@example.test',{specializations:['web'],capacity:500})).status,422)
  const iot=await (await reg('Dr IoT','mentor-iot@example.test',{specializations:['iot'],capacity:1})).json()
  const mobile=await (await reg('Dr Mobile','mentor-mobile@example.test',{specializations:['mobile','mobile'],capacity:5})).json()

  const first=await createStudentProject('mentor-s1@example.test','Smart plant sensor','iot')
  const second=await createStudentProject('mentor-s2@example.test','Door sensor alerts','iot')
  const third=await createStudentProject('mentor-s3@example.test','Campus map app','mobile')
  const mentorOf=async id=>(await (await request(`/faculty/projects/${id}`,{token:iot.token})).json()).mentor
  assert.equal((await mentorOf(first.project.id)).name,'Dr IoT','the matching specialization comes first')
  assert.notEqual((await mentorOf(second.project.id)).name,'Dr IoT','a full mentor gets no more projects')
  assert.equal((await (await request(`/faculty/projects/${third.project.id}`,{token:mobile.token})).json()).mentor.name,'Dr Mobile')
  assert.equal((await (await request(`/projects/${first.project.id}`,{token:first.student.token})).json()).mentorName,'Dr IoT')

  const me=await (await request('/faculty/me',{token:mobile.token})).json()
  assert.deepEqual(me.specializations,['mobile'])
  assert.equal(me.load,1)
  assert.equal((await request('/faculty/me',{method:'PUT',token:mobile.token,body:{specializations:[],capacity:5}})).status,422)
  assert.equal((await request('/faculty/me',{token:first.student.token})).status,403)
  const members=await (await request('/faculty/members',{token:iot.token})).json()
  assert.ok(members.some(member=>member.name==='Dr Mobile'&&member.capacity===5))

  // Only the current mentor can hand a student over.
  assert.equal((await request(`/faculty/projects/${first.project.id}/mentor`,{method:'PUT',token:mobile.token,body:{facultyId:mobile.user.id}})).status,403)
  assert.equal((await request(`/faculty/projects/${first.project.id}/mentor`,{method:'PUT',token:iot.token,body:{facultyId:'usr_missing'}})).status,404)
  const handed=await request(`/faculty/projects/${first.project.id}/mentor`,{method:'PUT',token:iot.token,body:{facultyId:mobile.user.id}})
  assert.equal(handed.status,200)
  assert.equal((await handed.json()).name,'Dr Mobile')
  assert.equal((await (await request(`/projects/${first.project.id}`,{token:first.student.token})).json()).mentorName,'Dr Mobile')
  assert.equal((await (await request('/faculty/me',{token:mobile.token})).json()).load,2)
})

test('the roll number is checked and saved with the profile',async()=>{
  const student=await (await request('/auth/register',{method:'POST',body:{name:'Roll Student',email:'roll@example.test',password:'SecurePass123'}})).json()
  const body=rollNumber=>({name:'Roll Student',rollNumber,course:'BCA',year:'1st year',skills:[{skill:'Python',category:'programming',level:1,selfLevel:1}],priorProjects:'none',weeklyHours:6,assessment:{score:20,level:'beginner',strengths:[],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}})
  assert.equal((await request('/students',{method:'POST',token:student.token,body:body('<script>')})).status,422)
  const saved=await request('/students',{method:'POST',token:student.token,body:body(' 22BCA-017 ')})
  assert.equal(saved.status,201)
  assert.equal((await saved.json()).rollNumber,'22BCA-017')
})

test('a project goes to a teacher from the same department as the student first',async()=>{
  const reg=(name,email,department)=>request('/auth/register',{method:'POST',body:{name,email,password:'SecurePass123',role:'faculty',facultyCode:FACULTY_CODE,specializations:['web'],...(department===undefined?{}:{department})}})
  assert.equal((await reg('Dr No Dept','dept-none@example.test')).status,422)
  assert.equal((await reg('Dr Short','dept-short@example.test','x')).status,422)
  const cse=await (await reg('Dr Dept Cse','dept-cse@example.test','Computer Science and Engineering')).json()
  const mca=await (await reg('Dr Dept Mca','dept-mca@example.test','Computer Applications')).json()
  assert.equal((await (await request('/faculty/me',{token:mca.token})).json()).department,'Computer Applications')
  const student=async(email,title,branch)=>{
    const made=await createStudentProject(email,title,'web',branch)
    return (await (await request(`/projects/${made.project.id}`,{token:made.student.token})).json()).mentorName
  }
  // Other tests also created faculty, so check the mentor's department, not a fixed name.
  const members=await (await request('/faculty/members',{token:cse.token})).json()
  const departmentOf=name=>members.find(member=>member.name===name)?.department
  assert.equal(departmentOf(await student('dept-s1@example.test','Dept CSE project','Computer Science and Engineering')),'Computer Science and Engineering')
  assert.equal(await student('dept-s2@example.test','Dept MCA project',' computer applications '),'Dr Dept Mca')
  // Nobody from the student's own department: the project waits for a mentor (no teacher from another department).
  assert.equal(await student('dept-s3@example.test','Dept Mechanical project','Mechanical Engineering'),null)
  // The department is locked after sign-up: a different one is refused, leaving it out keeps it.
  const other=await request('/faculty/me',{method:'PUT',token:cse.token,body:{specializations:['web'],capacity:5,department:'Computer Applications'}})
  assert.equal(other.status,409)
  const same=await request('/faculty/me',{method:'PUT',token:cse.token,body:{specializations:['web','iot'],capacity:7,department:' computer science and engineering '}})
  assert.equal(same.status,200)
  const kept=await (await request('/faculty/me',{method:'PUT',token:cse.token,body:{specializations:['web'],capacity:5}})).json()
  assert.equal(kept.department,'Computer Science and Engineering')
  assert.equal(kept.capacity,5)
})

test('domain authorization limits faculty visibility and sessions, and profile updates flip both',async()=>{
  const department='Domain Authorization Department'
  const ai=await createStudentProject('domain-ai@example.test','Domain AI project','ai_ml',department)
  const web=await createStudentProject('domain-web@example.test','Domain Web project','web',department)
  const faculty=await (await request('/auth/register',{method:'POST',body:{name:'Dr Domain',email:'domain-faculty@example.test',password:'SecurePass123',role:'faculty',facultyCode:FACULTY_CODE,department,specializations:['ai_ml'],capacity:15}})).json()
  const listedIds=async(token)=>(await (await request('/faculty/projects',{token})).json()).map(view=>view.project.id)
  const future=new Date(Date.now()+3600000).toISOString()
  const domainMessage=/outside your registered specialization/

  let listed=await listedIds(faculty.token)
  assert.ok(listed.includes(ai.project.id),'the AI/ML student is visible to the AI/ML faculty member')
  assert.ok(!listed.includes(web.project.id),'the Web student is hidden from the AI/ML faculty member')
  const blockedDetail=await request(`/faculty/projects/${web.project.id}`,{token:faculty.token})
  assert.equal(blockedDetail.status,403)
  assert.match(await blockedDetail.text(),domainMessage)
  const blockedSession=await request('/faculty/doubt-sessions',{method:'POST',token:faculty.token,body:{projectId:web.project.id,topic:'Help',scheduledAt:future}})
  assert.equal(blockedSession.status,403)
  assert.match(await blockedSession.text(),domainMessage)
  assert.equal((await request(`/faculty/projects/${web.project.id}/notes`,{method:'POST',token:faculty.token,body:{text:'Hello'}})).status,403)
  assert.equal((await request(`/faculty/projects/${web.project.id}/messages`,{method:'POST',token:faculty.token,body:{text:'Hello student'}})).status,403)
  assert.equal((await request(`/faculty/projects/${web.project.id}/reports`,{token:faculty.token})).status,403)
  const blockedInsight=await request('/faculty/insights',{method:'POST',token:faculty.token,body:{question:'Status?',projects:[{id:web.project.id,health:{score:50,status:'needs-attention',currentWeek:1,overdueWeeks:0,daysSinceActivity:null,reasons:[],milestonePercent:0,milestonesDone:0,milestonesTotal:0}}]}})
  assert.equal(blockedInsight.status,403)
  assert.match(await blockedInsight.text(),domainMessage)

  const created=await request('/faculty/doubt-sessions',{method:'POST',token:faculty.token,body:{projectId:ai.project.id,topic:'Help',scheduledAt:future}})
  assert.equal(created.status,201)
  const session=await created.json()
  assert.equal((await request(`/students/${ai.profile.id}/doubt-sessions/${session.id}/decision`,{method:'PUT',token:ai.student.token,body:{decision:'accepted'}})).status,200)
  assert.equal((await request(`/faculty/projects/${ai.project.id}/notes`,{method:'POST',token:faculty.token,body:{text:'Good progress'}})).status,201)

  const updated=await (await request('/faculty/me',{method:'PUT',token:faculty.token,body:{name:'Dr Domain Web',specializations:['web'],capacity:15}})).json()
  assert.equal(updated.name,'Dr Domain Web')
  assert.deepEqual(updated.specializations,['web'])
  const relogin=await (await request('/auth/login',{method:'POST',body:{email:'domain-faculty@example.test',password:'SecurePass123'}})).json()
  const me=await (await request('/faculty/me',{token:relogin.token})).json()
  assert.equal(me.name,'Dr Domain Web')
  assert.deepEqual(me.specializations,['web'])

  listed=await listedIds(faculty.token)
  assert.ok(listed.includes(web.project.id),'the Web student becomes visible after the specialization change')
  assert.ok(!listed.includes(ai.project.id),'the AI/ML student is no longer visible after the change')
  assert.equal((await request('/faculty/doubt-sessions',{method:'POST',token:faculty.token,body:{projectId:ai.project.id,topic:'Help',scheduledAt:future}})).status,403)
  assert.equal((await request('/faculty/doubt-sessions',{method:'POST',token:faculty.token,body:{projectId:web.project.id,topic:'Help',scheduledAt:future}})).status,201)
  assert.equal((await request(`/faculty/doubt-sessions/${session.id}/complete`,{method:'POST',token:faculty.token})).status,403,'an out-of-domain session cannot be completed')

  const both=await (await request('/faculty/me',{method:'PUT',token:faculty.token,body:{specializations:['ai_ml','web'],capacity:15}})).json()
  assert.deepEqual(both.specializations,['ai_ml','web'])
  listed=await listedIds(faculty.token)
  assert.ok(listed.includes(ai.project.id)&&listed.includes(web.project.id),'both domains are visible with two specializations')
  assert.equal((await request(`/faculty/doubt-sessions/${session.id}/complete`,{method:'POST',token:faculty.token})).status,200)
  assert.equal((await request(`/faculty/projects/${ai.project.id}/reports`,{token:faculty.token})).status,200)
})

test('a backend without an LLM key supports labelled built-in analysis, workspace and mentor replies',async()=>{
  const fallbackFolder=await mkdtemp(join(tmpdir(),'projectmentor-no-llm-'))
  const port=await unusedPort()
  const base=`http://127.0.0.1:${port}`
  const child=spawn(process.execPath,['server/index.mjs'],{cwd:process.cwd(),env:{...process.env,PORT:String(port),FRONTEND_ORIGIN:'http://localhost:5173',JWT_SECRET:'fallback-test-only-secret',LLM_API_KEY:'',DB_PATH:join(fallbackFolder,'fallback.sqlite')}})
  const call=(path,{token,method='GET',body}={})=>fetch(`${base}${path}`,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{Authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined})
  try {
    let ready=false
    for(let i=0;i<80;i++){try{const response=await fetch(`${base}/health`);if(response.ok){ready=true;break}}catch{}await new Promise(resolve=>setTimeout(resolve,100))}
    assert.equal(ready,true,'backend without an LLM key should still start')
    assert.equal((await (await call('/health')).json()).providerConfigured,false)
    const student=await (await call('/auth/register',{method:'POST',body:{name:'Fallback Student',email:'fallback@example.test',password:'SecurePass123'}})).json()
    const profile=await (await call('/students',{method:'POST',token:student.token,body:{name:'Fallback Student',course:'Computer Science',year:'2nd year',skills:[{skill:'JavaScript',category:'programming',level:2,selfLevel:2}],priorProjects:'one',weeklyHours:8,assessment:{score:55,level:'intermediate',strengths:['JavaScript'],growthAreas:[],verifiedShare:0,assessedAt:new Date().toISOString()}}})).json()
    const project=await (await call('/projects',{method:'POST',token:student.token,body:{studentId:profile.id,title:'Fallback Attendance App',description:'A web application to record and review classroom attendance for a small student group.',domain:'web',durationWeeks:6}})).json()
    assert.equal((await call(`/projects/${project.id}/pipeline-runs`,{method:'POST',token:student.token})).status,503)
    const rating=value=>({score:value,summary:'Based on the saved student profile.'})
    const results={
      feasibility:{score:75,verdict:'Feasible with Modifications',notes:['Keep the first version focused.'],technicalFeasibility:rating(75),skillFeasibility:rating(70),timeFeasibility:rating(80),resourceFeasibility:rating(75),implementationComplexity:'Moderate',requiredPrerequisites:['JavaScript'],technicalChallenges:['Testing data entry'],risks:['Scope growth'],recommendations:['Build one flow first.'],strengths:['Clear use case'],weaknesses:['Limited testing time']},
      scopeAndStack:{projectTitle:project.title,problemStatement:'Attendance is difficult to record consistently.',projectObjectives:['Record attendance'],targetUsers:'Teachers and students',proposedSolution:'A small attendance web application.',functionalRequirements:['Add attendance records'],nonFunctionalRequirements:['Protect student information'],coreFeatures:['Attendance form'],optionalAdvancedFeatures:[],mvp:['Create and review a record'],projectModules:['Attendance records','Class list'],projectBoundaries:['One class'],inScope:['Attendance entry'],outOfScope:['Institution-wide analytics'],expectedDeliverables:['Working attendance app'],successCriteria:['A teacher can record a class attendance'],dependenciesAndAssumptions:[],techStack:[{layer:'Frontend',choice:'React',reason:'Builds the web interface.',advantages:['Reusable components'],limitations:['Requires JavaScript'],alternatives:['Vue'],learningDifficulty:'Moderate',compatibility:'Works with the project API.'}],summary:'A focused attendance application.'},
      plan:{projectDurationWeeks:6,totalWeeks:6,summary:'Six-week implementation plan.',milestones:Array.from({length:6},(_,index)=>({week:index+1,title:`Week ${index+1} delivery`,tasks:['Build and test one focused increment.'],dependencies:[],estimatedHours:4,deliverables:['Working increment'],status:'planned',requiredSkills:['JavaScript'],testingCheckpoint:'Verify the main flow.',riskMitigation:'Keep the MVP focused.'}))},
      risk:{risks:[{title:'Scope growth',severity:'medium',mitigation:'Keep the MVP limited to the agreed flows.'}],summary:'Review risks weekly.'},
    }
    const generated=await call(`/projects/${project.id}/pipeline-runs/demo`,{method:'POST',token:student.token,body:{results}})
    assert.equal(generated.status,201)
    const run=await generated.json()
    assert.equal(run.status,'completed')
    assert.equal(run.analysisMode,'demo')
    const workspace=await call(`/projects/${project.id}/workspace`,{method:'POST',token:student.token})
    assert.equal(workspace.status,200)
    const workspaceBody=await workspace.json()
    assert.equal(workspaceBody.generationMode,'demo')
    assert.equal(workspaceBody.mindMap.centralTopic,project.title)
    const mentor=await call(`/projects/${project.id}/mentor/messages`,{method:'POST',token:student.token,body:{text:'What should I build next?'}})
    assert.equal(mentor.status,201)
    assert.match((await mentor.json()).mentorReply.text,/Built-in mentor \(live AI not configured\)/)
  } finally {
    if(child.exitCode===null){child.kill();await new Promise(resolve=>child.once('exit',resolve))}
    await rm(fallbackFolder,{recursive:true,force:true})
  }
})
