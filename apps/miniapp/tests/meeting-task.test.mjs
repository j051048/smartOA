import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import * as office from '../src/office.ts'
import * as publishing from '../src/admin-publishing.ts'
import * as tasks from '../../shared/meeting-tasks.ts'

// 复用实际页面逻辑，隔离网络、弹窗和微信页面生命周期。
function page(name, names, api) {
  const source = readFileSync(new URL('../src/pages/' + name + '/index.vue', import.meta.url),'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const { outputText } = ts.transpileModule(source + '\nexport { ' + names + ' }', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  })
  const app = { user:{ id:3 }, confirm:true, badges:0 }
  const currentUser = () => app.user
  const modules = {
    vue, '@/office':office, '../../../../shared/meeting-tasks':tasks, '@/admin-publishing':publishing,
    '@dcloudio/uni-app': { onLoad(f){app.load=f}, onShow(f){app.show=f}, onUnload(f){app.unload=f}, onPullDownRefresh(f){app.pull=f}, onHide(){} },
    '@/api': { ...api, requireUser:currentUser, currentUser, errorText:e=>e.message },
    '@/admin-api': { ...api, manager:currentUser },
    '@/deskBadge': { refreshBadge(){ app.badges++ } },
    '@/routing': { confirmAction:async()=>app.confirm },
  }
  runInNewContext(outputText, {exports:app, require:k=>modules[k],
    uni:{ pageScrollTo(){}, showToast(){}, stopPullDownRefresh(){}, redirectTo({url}){app.redirect=url} }})
  return app
}

const task = {id:9, title:'统计缺件', assignee:'林老师', version:1, state:'pending', actions:['feedback'], events:[]}
const file = {id:65,name:'汇总表.pdf',size:138}
async function detail(api) {
  const p=page('meeting-task','task, note, error, act, uploading, files, highlighted, rest, conflict', {
    getMeetingTask:async()=>task, ...api,
  })
  p.load({id:'9'})
  await p.show()
  return p
}

test('责任人反馈阻止空白、上传中及越权操作，超时重试沿用请求号并只关联文件编号',async()=>{
  const sent=[]
  const p=await detail({async decideMeetingTask(id,input){
    assert.equal(id,9)
    sent.push(input)
    if(sent.length===1) throw new Error('超时')
    return {...task,version:2,state:'submitted',actions:[],events:[{action:'feedback',files:[file],version:2}]}
  }})
  await p.act('feedback')
  assert.match(p.error.value,/填写落实/)
  p.note.value='  已完成  '
  p.files.value=[file]
  p.uploading.value=true
  await p.act('feedback')
  p.uploading.value=false
  await p.act('accept')
  assert.equal(sent.length,0)
  await p.act('feedback')
  assert.equal(p.files.value.length,1)
  await Promise.all([p.act('feedback'),p.act('feedback')])
  assert.equal(sent.length,2)
  assert.equal(sent[0].requestId,sent[1].requestId)
  assert.deepEqual(JSON.parse(JSON.stringify(sent[1])),{requestId:sent[0].requestId,version:1,action:'feedback',note:'已完成',attachmentIds:[65]})
  assert.equal(p.highlighted.value.files[0].id,65)
  assert.equal(p.files.value.length,0)
  assert.equal(p.badges,1)
})

test('催办导致版本冲突时先刷新，保留补充内容；被改派失权后清除历史和编辑状态',async()=>{
  let row=task,calls=0
  const p=await detail({ async getMeetingTask(){
    if(!row) throw Object.assign(new Error('不可见'),{status:403})
    return row
  },async decideMeetingTask(){
    calls++
    throw Object.assign(new Error('版本变化'),{status:409})
  }})
  p.note.value='二次补充'
  p.files.value=[file]
  await p.act('feedback')
  await p.act('feedback')
  assert.equal(calls,1)
  assert.ok(p.conflict.value)
  row={...task,version:5,state:'returned',events:[
    {action:'return',note:'旧要求',version:2},{action:'return',note:'补凭证',version:4},{action:'auto',version:5},
  ]}
  await p.show()
  assert.equal(p.highlighted.value.note,'补凭证')
  assert.deepEqual(p.rest.value.map(r=>r.version),[5,2])
  assert.equal(p.note.value,'二次补充')
  assert.equal(p.files.value.length,1)
  assert.equal(p.conflict.value,false)
  row=undefined
  await p.show()
  assert.ok(p.task.value, '微信选文件返回时保持反馈编辑状态')
  await p.pull()
  assert.equal(p.task.value,undefined)
  assert.equal(p.note.value,'')
  assert.equal(p.files.value.length,0)
})

test('管理端仅按服务端授权操作，退回须写明原因，催办与验收须先确认',async()=>{
  for(const action of ['remind','return','accept']) {
    const sent=[]
    const row={...task,actions:action==='remind'?['remind','reassign']:['return','accept']}
    const p=await detail({async getMeetingTask(){return row},async decideMeetingTask(id,input){
      sent.push(input)
      return {...row,actions:[],version:2}
    }})
    if (action==='return') {
      await p.act('return')
      assert.match(p.error.value,/请说明/)
      p.note.value='补充凭证'
    }
    p.confirm=false
    await p.act(action)
    assert.equal(sent.length,0)
    p.confirm=true
    await p.act(action)
    assert.equal(sent.length,1)
    assert.equal(sent[0].action,action)
    assert.equal('attachmentIds' in sent[0],false)
  }
})

test('通知和会议共用附件发布校验，换件后生成新的请求号', async()=>{
  for(const kind of ['notice','meeting']){
    const calls=[]
    const send=async input=>{calls.push(input);throw new Error('网络暂不可用')}
    const p=page('publish','kind, preview, send, uploading, files', { publishMeeting:send, publishNotice:send })
    p.kind.value=kind
    p.preview.value=true
    p.files.value=[file]
    p.uploading.value=true
    await p.send()
    assert.equal(calls.length,0)
    p.uploading.value=false
    await p.send()
    await p.send()
    p.files.value=[{...file,id:66}]
    await p.send()
    assert.equal(calls.length,3)
    assert.deepEqual(calls.map(i=>i.attachmentIds[0]),[65,65,66])
    assert.equal(calls[0].requestId,calls[1].requestId)
    assert.notEqual(calls[1].requestId,calls[2].requestId)
  }
})
