// Use the isolated -WechatTest database and local WeChat simulator. --ui drives both built clients.
import assert from 'node:assert/strict'
import {randomUUID as key} from 'node:crypto'
import {setTimeout as pause} from 'node:timers/promises'
import {runWechatPilot} from './wechat-check.mjs'
import {validate} from './validate-samples.mjs'
import {samplePdf} from '../apps/miniapp/scripts/sample-pdf.mjs'

let step='start'
const file=name=>({name:name+'.pdf',mimeType:'application/pdf',buffer:samplePdf(name)})
const taskPath=id=>'meetings/tasks/'+id
const eventActions=row=>Array.from(row.events,e=>e.action)
const taskButton=id=>'[data-meeting-task-id="'+id+'"]'
const downloadButton=id=>'.oa-download[data-file-id="'+id+'"]'
const capture=async(p,id)=>p.locator(id).evaluate(el=>el.scrollIntoView({block:'center'}))
const minutes='本次会议决定按年级汇编公开课资料，教务处验收，补充材料随反馈提交。'
const first='已完成第一批教案汇编，附整理清单。'
const correction='请补充听课记录和教研组核对意见。'
const revised='已补齐听课记录，教研组长已核对。'

async function verify({call,compiledClient,origin,people,sessions,passes,seed,issue,subscribe,login}){
  assert.equal(origin,'http://127.0.0.1:18080/api/v1/')
  const client=()=>{
    // The WeChat build keeps search-only list methods on the namespace used by the tasks page.
    const {api}=compiledClient(name=>samplePdf(name.replace(/\.pdf$/,'')))
    return api.api??api
  }
  const phone=client(),admin=client()
  assert.equal(typeof phone.decideMeetingTask,'function','Rebuild the WeChat bundle before running the meeting pilot.')
  for(const role of ['admin','root','other','vendor'])await login(role)
  await seed('teacher')
  await phone.login('teacher',passes.get('teacher'))
  await admin.login('admin',passes.get('admin'))
  const {now}=await call('admin','meetings/audience')
  const time=n=>new Date(Date.parse(now+'Z')+n*60000).toISOString().slice(0,16)
  const due=time(2*1440).slice(0,10)
  const roster={userIds:[people.teacher],unitIds:[],recipientIds:[people.teacher]}
  const notice={title:'教研资料报送通知',body:'请按附件要求整理教学资料，收到后请回执。',due}
  const meeting={title:'公开课教研例会',place:'线上教研室',note:'请阅读会前资料，准备本周教案。',
    start:time(-10),end:time(60),opens:time(-20),closes:time(40)}
  const assignment={title:'汇编公开课教案与听课记录',assigneeId:people.teacher,due}
  const samples=[]
  const sample=(path,body,result)=>{
    samples.push([path.replace(/\/\d+(?=\/|$)/,'/{id}'),body,result])
    return result
  }
  async function download(role,id,status,expected){
    const response=await fetch(origin+'attachments/'+id,{redirect:'error',headers:{Authorization:'Bearer '+sessions[role]},
      signal:AbortSignal.timeout(10000)})
    const bytes=Buffer.from(await response.arrayBuffer())
    assert.equal(response.status,status,role+' attachment access')
    if(status===200)assert.deepEqual(bytes,file(expected).buffer)
  }
  async function checkBoard(role,task,todo){
    const board=sample('workbench',null,await call(role,'workbench'))
    const row=board.meetingTasks.find(t=>t.id===task.id)
    assert.equal(!!row,todo,role+' todo in '+task.state)
    if(row){
      assert.ok(row.todo && !('events' in row))
      assert.deepEqual([row.state,row.version,row.title],[task.state,task.version,task.title])
    }
  }
  const decide=async(role,row,action,extra={})=>{
    const path=taskPath(row.id)+'/actions',body={requestId:key(),version:row.version,action,...extra}
    return sample(path,body,await call(role,path,body))
  }
  async function workflow(ui){
    // Preserve the actual JSON sent by each form, including the generated request ID, for replay and schema validation.
    async function send(p,path,body,action,teacherTask){
      const role=teacherTask?'teacher':'admin'
      let input=body
      const result=p ? await ui.post(p,new RegExp('/'+path+'$'),action,x=>input=x)
        : teacherTask ? await phone.decideMeetingTask(teacherTask.id,body)
        : await call(role,path,input)
      sample(path,input,result)
      const replay=await call(role,path,input)
      assert.equal(replay.id,result.id)
      assert.equal(replay.version,result.version)
      if(input.action)await call(role,path,{...input,note:'不同的办理意见'},409)
      return result
    }
    const upload=async(p,name)=>{
      if(!p)return admin.uploadAttachment(name+'.pdf')
      const f=await ui.post(p,/\/attachments$/,()=>p.setInputFiles('#'+name+'-files',file(name)))
      await p.waitForSelector(downloadButton(f.id))
      return f
    }
    async function publish(section,draft){
      const p=ui && await ui.page(false,'admin')
      if(p){
        await p.click('#nav-'+section+'s')
        await p.click('#'+section+'-create')
        for(const [k,v] of Object.entries(draft))await p.fill('#'+section+'-'+k,v)
        const prefix=section==='meeting'?'meeting':'announce'
        await p.check('[data-'+prefix+'-user="'+people.teacher+'"]')
      }
      const f=await upload(p,section)
      await download('admin',f.id,200,section)
      await download('teacher',f.id,403)
      if(p)await p.click('#'+section+'-preview')
      const input={requestId:key(),...draft,...roster,attachmentIds:[f.id]}
      const row=await send(p,section+'s',input,()=>p.click('#'+section+'-publish'))
      assert.equal(row.files[0].id,f.id)
      return {p,row}
    }
    async function todo(kind,id){
      const mobile=await ui.page(true)
      await mobile.tap('#desk-stat-todo')
      await mobile.tap('.todo-list .desk-entry[data-'+kind+'-id="'+id+'"]')
      return mobile
    }
    step='notice, attachment and receipt'
    const {p:sender,row:a}=await publish('announcement',notice)
    const noticeFile=a.files[0].id
    if(sender)await sender.close()
    await download('teacher',noticeFile,403)
    await download('other',noticeFile,403)
    if(ui){
      const mobile=await todo('announcement',a.id)
      await mobile.waitForSelector('#attachment-'+noticeFile)
      await ui.photo(mobile,'notice-attachment')
      await mobile.tap('#announcement-ack')
      await mobile.tap('.uni-modal__btn_primary')
      await mobile.waitForSelector('#announcement-receipt')
      await mobile.close()
    }
    const opened=sample('announcements/{id}/open',{},await phone.openAnnouncement(a.id))
    assert.equal(opened.files[0].id,noticeFile)
    await download('teacher',noticeFile,200,'announcement')
    const ack=sample('announcements/{id}/ack',{},await phone.ackAnnouncement(a.id))
    assert.ok(ack.ackAt && ack.files[0].id===noticeFile)
    assert.equal((await call('admin','announcements/'+a.id)).ackCount,1)
    await call('admin','meetings',{...meeting,...roster,attachmentIds:[noticeFile],requestId:key()},409)
    console.log('PASS notice attachment gated by receipt scope and first read, explicit acknowledgement, cross-record reuse blocked')

    step='meeting and minutes'
    const {p:host,row:m}=await publish('meeting',meeting)
    const path='meetings/'+m.id
    assert.equal(m.minutes,null)
    assert.equal(m.tasks.length,0)
    await download('teacher',m.files[0].id,200,'meeting')
    await download('other',m.files[0].id,403)
    const form={requestId:key(),body:minutes,tasks:[assignment]}
    await call('root',path+'/minutes',form,403)
    await call('admin',path+'/tasks',{requestId:key(),tasks:[assignment]},409)
    for(const tasks of [
      [assignment,assignment],[{...assignment,due:time(-1440).slice(0,10)}],
      [{...assignment,assigneeId:people.vendor}],
    ])await call('admin',path+'/minutes',{...form,requestId:key(),tasks},400)
    for(const attachmentIds of [[1,2,3,4,5,6],[m.files[0].id,m.files[0].id]]){
      await call('admin',path+'/minutes',{...form,requestId:key(),attachmentIds},400)
    }
    await call('admin',path+'/minutes',{...form,attachmentIds:[m.files[0].id]},409)
    assert.equal((await phone.getMeeting(m.id)).minutes,null)
    await phone.bindWechat(issue('teacher'),passes.get('teacher'))
    await subscribe('teacher')
    if(host){
      await host.click('#minutes-edit')
      await host.fill('#minutes-body',minutes)
    }
    const record=await upload(host,'minutes')
    if(host){
      await host.click('#minutes-add')
      await host.fill('#minutes-title-0',assignment.title)
      await host.selectOption('#minutes-owner-0',String(people.teacher))
      await host.fill('#minutes-due-0',due)
      await capture(host,'#minutes-add')
      await ui.photo(host,'meeting-minutes-assign')
    }
    const published=await send(host,path+'/minutes',{...form,requestId:key(),attachmentIds:[record.id]},()=>host.click('#minutes-publish'))
    const task=published.tasks[0]
    assert.equal(published.tasks.length,1)
    assert.deepEqual([task.state,task.title,task.assigneeId,task.due,task.overdue],['pending',assignment.title,people.teacher,due,false])
    if(host){
      await host.waitForSelector(taskButton(task.id))
      await host.close()
    }
    const attendee=sample(path,null,await phone.getMeeting(m.id))
    assert.equal(attendee.minutes.body,minutes)
    assert.equal(attendee.tasks[0].id,task.id)
    assert.equal(attendee.minutes.files[0].id,record.id)
    await download('teacher',record.id,200,'minutes')
    await call('admin',path+'/minutes',{...form,requestId:key()},409)
    await checkBoard('teacher',task,true)
    const target=taskPath(task.id)
    for(const role of ['root','other','vendor'])await call(role,target,null,403)
    const message=async()=> (await phone.listMessages()).items.find(x=>x.module==='followup'&&x.objectId===task.id)
    let sent=await message()
    for(let i=0;i<40 && sent?.delivery!=='sent';i++){await pause(250);sent=await message()}
    assert.ok(sent?.openable && sent.kind==='todo' && sent.delivery==='sent')
    sample('messages',null,await phone.listMessages())
    await phone.unbindWechat(passes.get('teacher'))
    await login('teacher')
    await phone.login('teacher',passes.get('teacher'))
    if(ui){
      const mobile=await todo('meeting',m.id)
      await mobile.waitForSelector('#attachment-'+record.id)
      await mobile.waitForSelector('#attachment-'+m.files[0].id)
      await mobile.waitForSelector(taskButton(task.id))
      await capture(mobile,'#meeting-minutes')
      await ui.photo(mobile,'meeting-mobile-minutes')
      await mobile.close()
    }
    console.log('PASS meeting files, atomic minutes, assignment, workbench, simulated WeChat delivery and attendee visibility',m.no)

    async function supervise(row,action,note,{proof,assigneeId}={}){
      const p=ui && await ui.page(false,'admin')
      if(p){
        await p.click('#nav-meetingTasks')
        await p.fill('#meeting-task-search',m.no)
        await p.click(taskButton(row.id))
        if(proof){
          const [dl]=await Promise.all([p.waitForEvent('download'),p.click(downloadButton(proof))])
          const chunks=[]
          for await(const chunk of await dl.createReadStream())chunks.push(chunk)
          assert.deepEqual(Buffer.concat(chunks),file('feedback').buffer)
        }
        await p.click('#task-act-'+action)
        if(assigneeId){
          await p.selectOption('#task-owner',String(assigneeId))
          await p.fill('#task-due',due)
        }
        await p.fill('#task-note',note)
      }
      const input={requestId:key(),version:row.version,action,note,...(assigneeId?{assigneeId,due}:{})}
      const changed=await send(p,taskPath(row.id)+'/actions',input,()=>p.click('#task-confirm'))
      if(p){
        await p.waitForSelector('[data-task-state="'+changed.state+'"]')
        await p.locator('.task-event').filter({hasText:note}).first().waitFor()
        await ui.photo(p,'meeting-web-'+action)
        await p.close()
      }
      return changed
    }
    async function feedback(row,note,name){
      const p=ui && await todo('meeting-task',row.id)
      let f
      if(p){
        await p.waitForSelector('#task-state')
        if(row.state==='returned')await p.locator('.task-event').filter({hasText:correction}).first().waitFor()
        await p.fill('#task-note textarea, textarea#task-note',note)
        const [picker]=await Promise.all([p.waitForEvent('filechooser'),p.tap('#attachment-pdf')])
        f=await ui.post(p,/\/attachments$/,()=>picker.setFiles(file(name)))
        await p.waitForSelector('#remove-'+f.id)
        await capture(p,'#task-feedback')
        await ui.photo(p,'meeting-mobile-'+name)
      }else f=await phone.uploadAttachment(name+'.pdf')
      const decision={requestId:key(),action:'feedback',version:row.version,note,attachmentIds:[f.id]}
      const changed=await send(p,target+'/actions',decision,()=>p.tap('#task-feedback'),row)
      assert.equal(changed.events.at(-1).files[0].id,f.id)
      assert.equal(changed.state,'submitted')
      if(p){
        await p.locator('#task-state').filter({hasText:'待验收'}).waitFor()
        await p.close()
      }
      await checkBoard('admin',changed,true)
      await checkBoard('teacher',changed,false)
      return changed
    }
    step='manual reminder and stale version'
    const author=(await call('root','admin/directory')).users.find(u=>u.id===people.admin)
    const edit=await fetch(origin+'admin/users/'+author.id,{method:'PUT',redirect:'error',
      headers:{Authorization:'Bearer '+sessions.root,'Content-Type':'application/json'},
      body:JSON.stringify({name:author.name,unitId:author.unitId,roles:author.roles,enabled:false})})
    assert.equal(edit.status,409,'an open follow-up requires an active publisher')
    await edit.arrayBuffer()
    const nudged=await supervise(task,'remind','请按计划提交本周材料。')
    assert.equal(nudged.remindCount,1)
    assert.equal(nudged.version,task.version+1)
    const reminder=await message()
    assert.ok(reminder.openable && reminder.id!==sent.id)
    assert.equal((await phone.readMessage(sent.id)).openable,false)
    await call('admin',target+'/actions',{requestId:key(),action:'remind',version:nudged.version},409)
    await call('admin',target+'/actions',{requestId:key(),action:'feedback',version:nudged.version,note:first},403)
    await call('teacher',target+'/actions',{requestId:key(),action:'feedback',version:task.version,note:first},409)
    await call('teacher',target+'/actions',{requestId:key(),action:'feedback',version:nudged.version,note:' '},400)
    step='feedback, return and acceptance'
    const submitted=await feedback(nudged,first,'feedback')
    assert.equal((await phone.readMessage(reminder.id)).openable,false)
    const proof=submitted.events.at(-1).files[0].id
    await download('admin',proof,200,'feedback')
    await download('other',proof,403)
    await call('teacher',target+'/actions',{requestId:key(),action:'accept',version:submitted.version},403)
    const returned=await supervise(submitted,'return',correction,{proof})
    assert.equal(returned.state,'returned')
    await checkBoard('teacher',returned,true)
    const reopened=await message()
    assert.ok(reopened.openable && reopened.id!==reminder.id)
    // A new turn of feedback must not revive an older reminder for the same assignee.
    assert.equal((await phone.readMessage(reminder.id)).openable,false)
    const resubmitted=await feedback(returned,revised,'revision')
    assert.equal((await phone.readMessage(reopened.id)).openable,false)
    const accepted=await supervise(resubmitted,'accept','教案与听课记录已核对，验收通过。')
    assert.equal(accepted.state,'accepted')
    await checkBoard('teacher',accepted,false)
    await checkBoard('admin',accepted,false)
    const saved=sample(target,null,await phone.getMeetingTask(task.id))
    assert.deepEqual(eventActions(saved),['assign','remind','feedback','return','feedback','accept'])
    assert.equal(saved.actions.length,0)
    assert.equal(saved.events[2].files[0].id,proof)
    console.log('PASS daily reminder limit, stale version, mobile feedback, independent review, return, correction and acceptance')

    step='additional assignment and handover'
    const extra={requestId:key(),tasks:[{...assignment,title:'核对材料登记表'}]}
    const extended=await send(null,path+'/tasks',extra)
    const second=extended.tasks.find(t=>t.id!==task.id)
    assert.equal(extended.tasks.length,2)
    const old=await phone.uploadAttachment('prior.pdf')
    const retry={requestId:key(),note:'首任责任人的反馈',attachmentIds:[old.id]}
    const [previous,replayed]=await Promise.all([0,1].map(()=>decide('teacher',second,'feedback',retry)))
    assert.deepEqual(previous,replayed)
    assert.equal(previous.version,second.version+1)
    assert.deepEqual(eventActions(previous),['assign','feedback'])
    assert.deepEqual(previous.events.at(-1).files.map(f=>f.id),[old.id])
    const reviewMessages=(await call('admin','messages')).items.filter(x=>x.module==='followup'&&x.objectId===second.id)
    assert.equal(reviewMessages.length,1)
    assert.ok(reviewMessages[0].openable)
    const back=await decide('admin',previous,'return',{note:'需由接任教师重新核对'})
    assert.equal((await call('admin','messages/'+reviewMessages[0].id+'/read',{})).openable,false)
    console.log('PASS simultaneous feedback retries create one version, attachment, event and notification. Stale messages stay closed.')
    const moved=await supervise(back,'reassign','教研安排调整',{assigneeId:people.other})
    await checkBoard('other',moved,true)
    await checkBoard('teacher',moved,false)
    await call('teacher',taskPath(second.id),null,403)
    await call('other',path,null,403)
    await download('teacher',old.id,403)
    await download('other',old.id,403)
    await download('admin',old.id,200,'prior')
    await download('other',record.id,403)
    const current=sample(taskPath(second.id),null,await call('other',taskPath(second.id)))
    assert.ok(!JSON.stringify(current).includes('首任责任人的反馈'))
    const list=sample('meetings/tasks',null,await phone.listMeetingTasks())
    assert.ok(list.some(t=>t.id===task.id) && !list.some(t=>t.id===second.id))
    const done=await decide('other',moved,'feedback',{note:'登记表已重新核对'})
    await decide('admin',done,'accept')
    const final=sample(path+'/attendance',null,await call('admin',path+'/attendance'))
    assert.ok(final.tasks.length===2 && final.tasks.every(t=>t.state==='accepted'))
    assert.equal(final.minutes.body,minutes)
    console.log('PASS append, reassignment, revoked access to former feedback, non-attendee isolation and all tasks accepted')
  }
  if(process.argv.includes('--ui')){
    const {verifyDesk}=await import('./desk-upgrade-ui.mjs')
    await verifyDesk({port:18080,raw:call,tokens:sessions,meetingPilot:workflow})
  }else await workflow()
  if(process.env.CAMPUS_SCHEMA_CHECK==='1'){
    step='OpenAPI'
    validate(samples)
    console.log('PASS',samples.length,'notice, meeting, task, message and workbench samples match OpenAPI')
  }
}
runWechatPilot({verify}).catch(e=>{
  console.error('Meeting pilot:',step,e.message,e.stack?.split('\n').filter(s=>s.includes('meeting-tasks-check')).slice(0,4))
  process.exitCode=1
})
