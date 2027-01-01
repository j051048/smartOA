import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import * as drafts from '../src/claim-drafts.ts'
import * as sync from '../src/draft-sync.ts'
import * as invoice from '../src/invoice-fill.ts'
import * as money from '../src/reimbursement.ts'
import * as api from '../src/api.ts'
import * as guards from '../src/scoped-read.ts'
import * as replies from '../../shared/correction-replies.ts'
import * as teacherEntry from '../../shared/teacher-entry.ts'
import * as resume from '../../shared/draft-resume.ts'
import * as materials from '../../shared/material-upload.ts'

const initial = { title:'采购耗材', amountCents:12800, category:'procurement', description:'教学耗材',
  ruleVersion:7, attachments:[{ id:3, name:'测试票据.jpg', size:6, code:'voucher' }] }
const stored = { ...initial, id:25, version:4 }
const tick = () => new Promise(resolve => setImmediate(resolve))
function ack(body) {
  const { attachmentIds, materialCodes, version=0, requestId, ...fields } = body
  return { ...fields, id:25, version:version+1,
    attachments:attachmentIds.map((id,i) => ({ id, name:'测试票据.jpg', size:6, code:materialCodes[i] })) }
}
function fixture(write, current) {
  const adopts=[]
  const requests=[]
  let active=true
  const writer = sync.createDraftWriter({
    active:()=>active, current:()=>current,
    write:(path,body)=>{ requests.push({path,body}); return write(body,requests.length) },
    adopt:(value,stamp)=>{ current=value; adopts.push({value,stamp}) },
  })
  return { writer, requests, adopts, leave:() => { active=false } }
}

test('输入时自动保存串行发送，新键入内容不会被迟到的保存响应覆盖，同一内容不重复写入',async()=>{
  const gate=Promise.withResolvers()
  const {writer,requests,adopts}=fixture(async (body,n)=>{ if(n===1)await gate.promise; return ack(body) })
  const form=structuredClone(initial)
  const a=writer.save(form,'a')
  form.attachments[0].id=5
  form.title='采购教学耗材'
  const b=writer.save(form,'b')
  await tick()
  assert.equal(requests.length,1)
  assert.deepEqual(requests[0].body.attachmentIds,[3])
  gate.resolve()
  await Promise.all([a,b])
  assert.deepEqual(requests.map(r=>r.path),['claim-drafts','claim-drafts/25'])
  assert.deepEqual(requests[1].body.attachmentIds,[5])
  assert.equal(requests[1].body.version,1)
  assert.equal(adopts[1].value.title,form.title)
  await writer.save(form,'c')
  assert.equal(requests.length,2)
  assert.equal(adopts.at(-1).stamp,'c')
})

test('新建草稿已写入但响应丢失，先按原请求恢复编号，再同步编辑，绝不另建一份',async()=>{
  const {writer,requests,adopts}=fixture(async (body,n)=>{
    if(n===1) throw new api.ApiError('断网',true)
    return ack(body)
  })
  await assert.rejects(writer.save(initial,'a'),/断网/)
  assert.ok(writer.uncertain())
  await writer.save({...initial,title:'核对后的标题'},'b')
  assert.deepEqual(requests[0],requests[1])
  assert.equal(requests[2].path,'claim-drafts/25')
  assert.equal(requests[2].body.version,1)
  assert.equal(adopts.at(-1).value.title,'核对后的标题')
  assert.equal(writer.uncertain(),false)
})

test('另一设备更新、删除或提交，或返回错误草稿时，阻断后续自动保存且不重建',async()=>{
  for(const respond of [
    ()=>{ throw new api.ApiError('草稿已提交或删除',false,409) },
    ()=>{ throw new api.ApiError('无权操作',false,403) },
    body=>({...ack(body),id:7}), body=>({...ack(body),version:9}), body=>({...ack(body),title:'其他草稿'}),
  ]){
    const {writer,requests,adopts}=fixture(respond,stored)
    await assert.rejects(writer.save({...initial,title:'有修改'},'a'))
    await assert.rejects(writer.save({...initial,title:'继续修改'},'b'))
    assert.equal(requests.length,1)
    assert.equal(adopts.length,0)
  }
})

test('切换账号或退出编辑器后停止队列，迟到的成功响应无效',async()=>{
  for(const how of ['switch','close']){
    const gate=Promise.withResolvers()
    const {writer,requests,adopts,leave}=fixture(async body=>{await gate.promise; return ack(body)})
    const a=writer.save(initial,'a'), b=writer.save({...initial,title:'另一次修改'},'b')
    await tick()
    if(how==='switch')leave()
    else writer.stop()
    gate.resolve()
    assert.deepEqual((await Promise.allSettled([a,b])).map(r=>r.status),['rejected','rejected'])
    assert.equal(requests.length,1)
    assert.equal(adopts.length,0)
  }
})

test('唯一项目自动带入，补件、已有选择、旧项目和多项目不做替换',()=>{
  const funds={required:true,projects:[{code:'A'}]}
  assert.equal(sync.defaultProject(funds,initial,''),'A')
  for(const args of [
    [funds,{...initial,previousId:1},''],[funds,initial,'chosen'],[funds,{...initial,projectCode:'old'},''],
    [{...funds,required:false},initial,''],[{...funds,projects:[{code:'A'},{code:'B'}]},initial,''],
  ])assert.equal(sync.defaultProject(...args),undefined)
})

test('按已识别的原件匹配清单，不覆盖人工类型、修正记录或同名替换件',()=>{
  const file={id:9,code:''}
  const row={...file,state:'ready',history:[],voucher:{kind:'receipt'}}
  const infer=(changes={},code)=>sync.inferredType(file,{items:[{...row,...changes}]},code&&{requirements:[{code}]})
  assert.equal(infer(),'receipt')
  assert.equal(infer({},'acceptance'),'acceptance')
  assert.equal(infer({},'voucher'),'voucher')
  assert.equal(infer({},'invoice'),undefined)
  assert.equal(infer({voucher:{kind:'invoice'}}),'invoice')
  assert.equal(infer({contract:{}}),'contract')
  for(const changes of [{id:1},{code:'invoice'},{state:'failed'},{state:'running'},{history:[{}]},{voucher:{kind:'unknown'}}])
    assert.equal(infer(changes),undefined)
  file.code='invoice'
  assert.equal(infer(),undefined)
})

// Run the real setup logic, substituting only network, view components and browser events.
const script=readFileSync(new URL('../src/DraftEditor.vue',import.meta.url),'utf8')
  .split('<script setup lang="ts">')[1].split('</script>')[0]
const {outputText}=ts.transpileModule(script+'\nexport { form, budget, amount, result, dirty, step, save, load, saved, syncState, retrying, syncFailure, continueForm, canLeave, previews, chooseType, project, upload, fillTitle, fill, failure, compareCloud, applyMerge, differences, primaryLabel, transfer, failedTransfers, reconnect, top }',
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}})
async function editor(request,target={category:'procurement',amountCents:0},confirm=async()=>true){
  const state={},events=[],timers=new Map()
  let generation=1
  const rule={ruleVersion:7,requirements:[{code:'voucher',label:'凭证',min:1,max:8}]}
  const modules={
    vue:{...vue,onMounted:()=>{},onBeforeUnmount:cb=>{state.unmount=cb}},
    'element-plus':{ ElMessage:{success:()=>{}},ElMessageBox:{confirm} },
    './api':{...api,request,sessionGeneration:()=>generation},
    './scoped-read':guards,'./claim-drafts':drafts,'./draft-sync':sync,'./invoice-fill':invoice,
    '../../shared/correction-replies':replies,'../../shared/teacher-entry':teacherEntry,
    '../../shared/draft-resume':resume,'../../shared/material-upload':materials,
    './reimbursement':{...money,precheck:async input=>({...rule,...input})},
    './DraftConfirmation.vue':{default:{}},
  }
  const props=vue.reactive({user:{id:7},target})
  runInNewContext(outputText,{
    exports:state,defineProps:()=>props,defineEmits:()=>((...args)=>events.push(args)),defineExpose:()=>{},require:k=>modules[k],
    setTimeout:(fn,delay)=>{timers.set(fn,delay);return fn}, clearTimeout:fn=>timers.delete(fn),
    FormData,window:{removeEventListener:()=>{}},document:{removeEventListener:()=>{}},
  })
  state.events=events
  state.switchUser=()=>generation++
  state.advance=async delay=>{
    await tick()
    for(const [fn,ms] of [...timers]) if(ms===delay){timers.delete(fn);fn()}
    await tick()
  }
  await state.load()
  state.budget.value={data:{required:false}}
  await tick()
  return state
}

test('手填事由带出标题，修改事由同步更新，手动清空后不再覆盖',async()=>{
  const state=await editor(async(path,body)=>ack(body))
  state.continueForm()
  state.form.value.description='设备安装。已验收'
  state.fillTitle()
  assert.equal(state.form.value.title,'设备安装')
  state.form.value.description='教室设备安装'
  state.fillTitle()
  assert.equal(state.form.value.title,'教室设备安装')
  state.fill.touch('title')
  state.form.value.title=''
  state.fillTitle()
  assert.equal(state.form.value.title,'')
  state.unmount()
})

test('首页入口直读最新版本，标题不被改写，过期或错号草稿不产生新单',async()=>{
  const state=await editor(async path=>{assert.equal(path,'claim-drafts/25');return stored},{id:25})
  assert.equal(state.step.value,2)
  assert.equal(state.saved.value.version,stored.version)
  state.form.value.description='新用途'
  state.fillTitle()
  assert.equal(state.form.value.title,stored.title)
  state.unmount()
  for (const item of [null,{...stored,id:26},{...stored,version:0}]) {
    let calls=0
    const failed=await editor(async()=>{calls++;return item},{id:25})
    await failed.advance(950)
    assert.equal(calls,1)
    assert.match(failed.failure.value,/草稿信息有变化/)
    assert.ok(!failed.form.value)
    failed.unmount()
  }
})

test('三步报账自动预检、连续修改、停顿保存，不修改则不建空草稿，关闭前同步最后一次修改',async()=>{
  const writes=[]
  const state=await editor(async(path,body)=>{writes.push({path,body}); return ack(body)})
  assert.equal(state.step.value,1)
  state.budget.value={data:{required:true,year:2026,version:4,projects:[{code:'A'}]}}
  await state.advance(950)
  assert.equal(state.project.value,'A')
  assert.equal(writes.length,0)
  state.continueForm()
  assert.equal(state.step.value,2)
  state.form.value.title='购置'
  state.form.value.title='购置办公耗材'
  state.amount.value='128.00'
  await state.advance(360)
  assert.equal(state.result.value.amountCents,12800)
  await state.advance(950)
  assert.equal(writes.length,1)
  assert.equal(writes[0].body.projectCode,'A')
  assert.equal(state.syncState.value,'saved')
  state.form.value.description='周三教研使用'
  assert.equal(await state.canLeave(),true)
  assert.equal(writes[1].body.description,'周三教研使用')
  assert.equal(writes[1].body.version,1)
  state.unmount()
})

test('编辑器保存过程中再编辑，保留后续输入，冲突保留现场，明确重新载入后解除阻断',async()=>{
  const gate=Promise.withResolvers()
  let writes=0
  const state=await editor(async(path,body)=>{
    if(!body)return stored
    if(++writes===1){await gate.promise; return ack(body)}
    throw new api.ApiError('草稿过期',false,409)
  },{id:25})
  state.form.value.title='先输入'
  await state.advance(950)
  state.form.value.title='后输入'
  gate.resolve()
  await tick()
  assert.equal(state.form.value.title,'后输入')
  assert.equal(state.saved.value.title,'先输入')
  assert.ok(state.dirty.value)
  await state.advance(950)
  assert.equal(state.syncState.value,'conflict')
  assert.equal(state.form.value.title,'后输入')
  state.form.value.title='冲突中继续编辑'
  await state.advance(950)
  await state.save(true)
  assert.equal(writes,2)
  await state.load()
  assert.equal(state.form.value.title,stored.title)
  assert.equal(state.syncState.value,'saved')
  state.unmount()
})

test('确认页可退回指定字段或指定附件，弹窗关闭后才聚焦，再次确认前不得提交',async()=>{
  let target='amount', cancellations=0, afterClose
  const calls=[],focused=[]
  const state=await editor(async(path,body)=>{
    if(!body)return stored
    calls.push(path)
    return path.endsWith('/submit')?{claimNo:'TEST',revision:1}:ack(body)
  },{id:25},async render=>{
    if(!target)return true
    const card=render({cancel(){cancellations++}})
    afterClose=card.props.onVnodeUnmounted
    card.props.onEdit(target)
    // Even a spurious positive result must never send the previous snapshot.
    return true
  })
  state.top.value={querySelector(selector){return {scrollIntoView(){},focus(){focused.push(selector)}}}}
  await state.save(true)
  assert.equal(state.step.value,2)
  assert.equal(focused.length,0)
  await afterClose()
  assert.deepEqual(focused,['#draft-amount'])
  target=3
  state.form.value.description='核对后用途'
  await state.save(true)
  await afterClose()
  assert.equal(focused.at(-1),'[data-draft-code="3"]')
  assert.equal(state.saved.value.description,'核对后用途')
  assert.deepEqual(calls,['claim-drafts/25'])
  assert.equal(cancellations,2)
  target=undefined
  await state.save(true)
  assert.equal(calls.at(-1),'claim-drafts/25/submit')
  assert.equal(state.events.length,1)
  state.unmount()
})

test('确认页关闭期间更换账号或换件，放弃旧定位，维修工单不允许改金额',async()=>{
  assert.equal(teacherEntry.confirmationAnchor('amount',[],true),undefined)
  assert.equal(teacherEntry.confirmationAnchor(3,[{id:4}],false),undefined)
  let close
  const state=await editor(async()=>stored,{id:25},async render=>{
    const card=render({cancel(){}})
    close=card.props.onVnodeUnmounted
    card.props.onEdit('description')
    throw Error('cancel')
  })
  state.top.value={querySelector(){assert.fail('旧账号的返回定位已失效')}}
  await state.save(true)
  state.switchUser()
  await close()
  assert.deepEqual(state.events,[])
  state.unmount()
})

test('确认提交时同步最后修改，断网仅重试本次提交，成功后不再保存或复活草稿',async()=>{
  const writes=[]
  const state=await editor(async(path,body)=>{
    if(!body)return stored
    writes.push({path,body})
    if(!path.endsWith('/submit'))return ack(body)
    if(writes.length===2)throw new api.ApiError('响应丢失',true)
    return {claimNo:'TEST',revision:1}
  },{id:25})
  state.form.value.title='最终标题'
  await state.save(true)
  assert.ok(state.retrying.value)
  assert.equal(state.step.value,3)
  await state.advance(950)
  await state.save(true)
  await state.advance(950)
  assert.deepEqual(writes.map(w=>w.path),['claim-drafts/25','claim-drafts/25/submit','claim-drafts/25/submit'])
  assert.equal(writes[0].body.title,'最终标题')
  assert.equal(writes[1].body.version,5)
  assert.deepEqual(writes[2],writes[1])
  assert.equal(state.events[0][0],'submitted')
  state.unmount()
})

test('自动保存定时器到期前切换身份，不会将原账号草稿写入新账号',async()=>{
  let writes=0
  const state=await editor(async()=>{writes++})
  state.form.value.description='仅当前账户可见'
  await tick()
  state.switchUser()
  await state.advance(950)
  await state.save()
  assert.equal(writes,0)
  state.unmount()
})

test('跨端不同字段自动合并，以云端最新版本重做制度预检并继续保存',async()=>{
  const writes=[]
  let current=stored
  const state=await editor(async(path,body)=>{
    if(!body)return current
    writes.push(body)
    if(body.version!==current.version)throw new api.ApiError('已更新',false,409)
    return ack(body)
  },{id:25})
  state.form.value.description='本端填用途'
  current={...stored,version:5,title:'另一端填标题'}
  await state.save()
  await state.compareCloud()
  assert.equal(state.form.value.title,current.title)
  assert.equal(state.form.value.description,'本端填用途')
  assert.equal(state.differences.value.length,0)
  await state.advance(950)
  assert.deepEqual(writes.map(w=>w.version),[4,5])
  assert.equal(writes[1].ruleVersion,7)
  assert.equal(state.syncState.value,'saved')
  state.unmount()
})

test('同字段冲突须选择后才能恢复自动保存，拒绝无权限或已提交的草稿',async()=>{
  let latest=stored,denied=false
  const state=await editor(async(path,body)=>{
    if(body)throw new api.ApiError('版本过期',false,409)
    if(denied)throw new api.ApiError('已提交',false,409)
    return latest
  },{id:25})
  state.form.value.title='本端标题'
  await state.save()
  denied=true
  await state.compareCloud()
  assert.equal(state.syncState.value,'conflict')
  assert.equal(state.form.value.title,'本端标题')
  denied=false
  latest={...stored,version:6,title:'云端标题'}
  await state.compareCloud()
  await state.applyMerge()
  assert.equal(state.syncState.value,'conflict')
  assert.equal(state.differences.value[0].before,stored.title)
  state.differences.value[0].choice='cloud'
  await state.applyMerge()
  assert.equal(state.form.value.title,'云端标题')
  assert.equal(state.syncState.value,'saved')
  state.unmount()
})

test('上传局部失败禁止提交，重试只传失败文件并保留选择顺序',async()=>{
  const uploads=[],writes=[]
  const state=await editor(async(path,body)=>{
    if(path!=='attachments'){writes.push(path);return ack(body)}
    const name=body.get('file').name
    uploads.push(name)
    if(name==='2.pdf' && uploads.length<4)throw new api.ApiError('断网',true)
    return {name,id:Number(name[0]),size:3}
  })
  state.continueForm()
  await state.upload({target:{files:[1,2,3].map(n=>new File(['abc'],n+'.pdf'))}})
  await tick()
  assert.equal(state.failedTransfers.value,1)
  assert.match(state.primaryLabel.value,/处理上传失败/)
  await state.save(true)
  assert.ok(!writes.some(p=>p.endsWith('/submit')))
  await state.transfer(1)
  await tick()
  assert.equal(state.failedTransfers.value,0)
  assert.deepEqual(uploads,['1.pdf','2.pdf','3.pdf','2.pdf'])
  assert.deepEqual(Array.from(state.form.value.attachments,a=>a.id),[1,2,3])
  state.unmount()
})

test('网络恢复只自动重放未确认的云草稿写入，不重放已成功请求',async()=>{
  const keys=[]
  const state=await editor(async(path,body)=>{
    keys.push(body.requestId)
    if(keys.length===1)throw new api.ApiError('断网',true)
    return ack(body)
  })
  state.form.value.title='本端'
  await state.save()
  state.reconnect()
  await tick()
  state.reconnect()
  await tick()
  assert.equal(keys.length,2)
  assert.equal(keys[0],keys[1])
  assert.equal(state.syncState.value,'saved')
  state.unmount()
})
