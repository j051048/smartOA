import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'
import * as office from '../src/office.ts'
import * as workbench from '../src/workbench.ts'
import * as travel from '../src/travel.ts'
import * as shared from '../../shared/travel.ts'
import * as domain from '../src/domain.ts'
import {isInProgress} from '../../shared/desk-progress.ts'
import {preset} from '../../shared/school-modules.ts'
import {deskCatalog,searchServices} from '../src/desk-services.ts'
import {sources} from '../src/pages/tasks/search.ts'

const policy={version:3,lodgingCents:45000,mealCents:6000,localCents:2500,maxDays:7,advancePercent:80,note:'校内标准'}
const dates={start:'2026-05-31',end:'2026-06-01'}
const plan={...dates,origin:'成都',destination:'重庆',reason:'参加研讨会',amount:'1000.01',advance:'800'}
const item={...plan,id:31,no:'CL-91',version:6,amountCents:100001,advanceCents:80000,paidCents:80000,
  policy,mine:true,todo:true,state:'active',expense:null,task:'办理差旅报销'}
const legForm=()=>{
  const f=travel.expenseForm(item,null)
  for(const l of f.legs)Object.assign(l,{mode:'高铁',fare:'125.25'})
  f.lodging='450'
  f.meal='80'
  f.local='20'
  return f
}
const rules={category:'travel',ruleVersion:5,amountCents:80050,formal:true,confirmed:true,
  canSubmit:false,requirements:[{code:'invoice',label:'票据',min:1,max:8}]}
const invoice={id:9,name:'数电票.pdf',size:500,code:'invoice'}

test('差旅申请使用校方版本与服务器日期，最高预借额按分向下取整',()=>{
  assert.equal(travel.advanceLimit(policy,item.amountCents),80000)
  assert.equal(travel.planIssue(plan,policy,plan.start),'')
  assert.match(travel.planIssue(plan,{...policy,version:0},plan.start),/尚未发布/)
  assert.match(travel.planIssue(plan,policy,plan.end),/日期/)
  assert.match(travel.planIssue({...plan,end:'2026-06-07'},policy,plan.start),/7 天/)
  assert.match(travel.planIssue({...plan,advance:'800.01'},policy,plan.start),/800.00/)
  for(const amount of ['-1','000.000','0.001','1.2.3','4e8'])assert.equal(travel.optionalAmount(amount),null)
  for(const amount of ['','0','0.00'])assert.equal(travel.optionalAmount(amount),0)
})

test('差旅行程核验检查连续、到访与日期，往返费用按整数分合计',()=>{
  const f=legForm()
  assert.equal(travel.expenseIssue(item,f,plan.end),'')
  assert.equal(shared.travelTotal(travel.expenseData(f)),80050)
  assert.match(travel.expenseIssue(item,f,plan.start),/返程/)
  f.legs[1].from='绵阳'
  assert.match(travel.expenseIssue(item,f,plan.end),/重庆/)
  f.legs[0].to='绵阳'
  assert.match(travel.expenseIssue(item,f,plan.end),/目的地/)
  f.legs.splice(1,0,{date:plan.end,from:'绵阳',to:'重庆',mode:'公务车',fare:'0'})
  f.legs[2].from='重庆'
  assert.equal(travel.expenseIssue(item,f,plan.end),'')
  f.legs[1].date='2026-05-30'
  assert.match(travel.expenseIssue(item,f,plan.end),/日期/)
  assert.match(travel.expenseIssue(item,{...f,legs:new Array(21).fill(f.legs[0])},plan.end),/20/)
})

test('出差标准约束按晚及按天计算，限制分项和总额，重提恢复上次费用',()=>{
  assert.deepEqual(travel.limits(item,policy),{days:2,lodging:45000,meal:12000,local:5000})
  assert.equal(travel.limits({...item,start:item.end},policy).lodging,0)
  for(const [name,val,re] of [['lodging','450.01',/住宿/],['meal','120.01',/伙食/],['local','50.01',/交通/]]){
    assert.match(travel.expenseIssue(item,{...legForm(),[name]:val},plan.end),re)
  }
  const f=legForm()
  f.legs[1].fare='10125.25'
  assert.match(travel.expenseIssue(item,f,plan.end),/超过/)
  assert.deepEqual(travel.expenseData(travel.expenseForm(item,travel.expenseData(f))),travel.expenseData(f))
})

test('补付、抵扣和余款分别显示，核对全额归还流水与回单',()=>{
  assert.deepEqual(travel.projectedOffset(80050,80000),{offset:80000,supplement:50,refund:0})
  assert.deepEqual(travel.projectedOffset(80000,80000),{offset:80000,supplement:0,refund:0})
  assert.deepEqual(travel.projectedOffset(79990,80000),{offset:79990,supplement:0,refund:10})
  assert.deepEqual(travel.projectedOffset(0,80000),{offset:0,supplement:0,refund:80000})
  assert.equal(travel.refundIssue(plan.start,plan.end,'AB-1/32_7',[invoice]),'')
  assert.match(travel.refundIssue(plan.end,plan.start,'AB-1/32_7',[invoice]),/日期/)
  assert.match(travel.refundIssue(plan.start,plan.end,'AB*ss',[invoice]),/流水号/)
  assert.match(travel.refundIssue(plan.start,plan.end,'AB-1/32_7',[]),/回单/)
})

test('差旅按报销全额读取当前材料制度，旧金额、缺件、重复和未核定制度均拦截',()=>{
  assert.equal(travel.proofIssue(80050,rules,[invoice]),'')
  assert.match(travel.proofIssue(80051,rules,[invoice]),/刷新/)
  assert.match(travel.proofIssue(80050,{...rules,confirmed:false},[invoice]),/核定/)
  assert.match(travel.proofIssue(80050,rules,[]),/缺/)
  assert.match(travel.proofIssue(80050,rules,[invoice,invoice]),/不同/)
})

test('小程序的差旅入口、待办、跨域搜索和申请进度遵循岗位及经费开关',async()=>{
  const entries=(role,enabled=true)=>searchServices(deskCatalog({roles:[role]},preset(1,enabled)).sections,'借款')
    .flatMap(s=>s.entries.map(e=>e.key))
  assert.deepEqual(entries('teacher'),['travels'])
  for(const r of ['vendor','super_admin','repairer','administrator'])assert.deepEqual(entries(r),[])
  assert.deepEqual(entries('teacher',false),[])
  const jobs=sources({roles:['teacher']},preset(1,true),plan.start,{getTravels:async()=>({rows:[item]})})
  const [result]=await jobs.find(j=>j.label==='差旅').read()
  assert.equal(workbench.matches(result,'重庆 CL-91'),true)
  const desk={travels:[item,{...item,id:4,mine:false,todo:false}],pending:[],mine:[],tasks:[],today:plan.end}
  assert.equal(workbench.priorityTasks(desk)[0].kind,'travel')
  assert.equal(workbench.mine(desk).length,1)
  assert.equal(isInProgress('travel',{state:'reviewing'}),false)
  assert.equal(isInProgress('travel',{state:'refund'}),true)
})

test('实跑小程序差旅补件表单，沿用原凭证和退回意见，连续点击只提交一次',async()=>{
  const code=readFileSync(new URL('../src/components/TravelClaimForm.vue',import.meta.url),'utf8')
    .split('<script setup lang="ts">')[1].split('</script>')[0]
  const {outputText}=ts.transpileModule(code+'\nexport { refresh,submit,opinion,note,error }',{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}})
  const returned={...item,state:'returned',expense:travel.expenseData(legForm()),claimId:18}
  const p={},posted=[]
  const api={errorText:e=>e.message,travelAction:async(id,body)=>posted.push([id,JSON.parse(JSON.stringify(body))]),
    getClaim:async id=>({id,revision:2,state:'rejected',attachments:[invoice],records:[{revision:2,decision:'rejected',opinion:'说明住宿事由'}]}),
    precheck:async(category,cents)=>{assert.equal(category,'travel');assert.equal(cents,80050);return rules}}
  const modules={vue:{...vue,onMounted:f=>{p.mount=f},onUnmounted:f=>{p.unmount=f}},'@/travel':travel,'@/api':api,
    '@/domain':domain,'@/workbench':{chinaDay:()=>plan.end},'@/office':office,'@/routing':{confirmAction:async()=>true},
    '../../../shared/travel':shared}
  runInNewContext(outputText,{exports:p,defineProps:()=>({item:returned}),defineEmits:()=>()=>{},
    require:k=>modules[k],setTimeout,clearTimeout})
  await p.mount()
  await p.refresh()
  assert.equal(p.opinion.value,'说明住宿事由')
  await p.submit()
  assert.match(p.error.value,/补正说明/)
  p.note.value='补充会议住宿说明'
  await Promise.all([p.submit(),p.submit()])
  assert.deepEqual(posted,[[31,{version:6,action:'claim',note:'补充会议住宿说明',...returned.expense,
    ruleVersion:5,attachmentIds:[9],materialCodes:['invoice']}]])
  p.unmount()
})
