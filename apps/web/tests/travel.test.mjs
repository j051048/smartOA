import test from 'node:test'
import { strict as assert } from 'node:assert'
import { travelTotal } from '../../shared/travel.ts'
import { application, checkApplication, checkMoney, dueAmount, expenses, itinerary, materialCheck, maxAdvance,
  policyInput, policyValues, settlement, caps } from '../src/travel.ts'
import { findRows, ongoing, priorityQueues } from '../src/desk.ts'

const day='2028-02-28'
const policy={version:3,lodgingCents:35000,mealCents:10000,localCents:8000,maxDays:3,advancePercent:75,note:'校内核准'}
const d={origin:'厦门',destination:'福州',start:day,end:'2028-03-01',policy,amountCents:120000,paidCents:90000}
const trip=()=>{
  const x=itinerary(d)
  x.legs.forEach(l=>{l.mode='高铁';l.fare='100.00'})
  return x
}

test('差旅制度允许单项停报，按分截取可借款额度，提交不超过核定天数',()=>{
  const p={...policyInput(policy),meal:'0',note:'  调整  '}
  assert.deepEqual(policyValues(p,3),{...policy,note:'调整',mealCents:0})
  for(const change of [{percent:'101'},{maxDays:'1.5'},{maxDays:'366'},{local:'-1'},{note:' '}]){
    assert.equal(typeof policyValues({...p,...change},3),'string')
  }
  assert.equal(maxAdvance(10001,policy),7500)
  const a={...application(day),...d,reason:'教研活动',total:'100.01',advance:'75'}
  assert.equal(checkApplication(a,policy,day),'')
  assert.match(checkApplication({...a,end:'2028-03-02'},policy,day),/3 天/)
  assert.match(checkApplication({...a,advance:'75.01'},policy,day),/借款/)
  assert.match(checkApplication(a,{...policy,version:0},day),/未发布/)
})

test('往返行程逐段核对起终点、日期顺序和金额，支持经停',()=>{
  const f=trip()
  f.legs[0].to='泉州'
  f.legs.splice(1,0,{from:'泉州',to:'福州',date:'2028-02-29',mode:'公车',fare:'0'})
  assert.equal(travelTotal(expenses(f,d)),20000)
  f.legs[1].from='厦门'
  assert.match(expenses(f,d),/上段/)
  f.legs[1].from='泉州'
  f.legs[1].date='2028-03-02'
  assert.match(expenses(f,d),/日期/)
  f.legs[1].date='2028-02-29'
  f.legs[2].to='莆田'
  assert.match(expenses(f,d),/末段/)
  f.legs[2].to='厦门'
  f.legs[2].fare='0.001'
  assert.match(expenses(f,d),/交通费/)
})

test('跨闰日按自然日和住宿晚数分开核算，保留退回单行程和费用',()=>{
  assert.deepEqual(caps(d),{lodging:70000,meal:30000,local:24000})
  const f={...trip(),lodging:'700.00',meal:'300.00'}
  assert.equal(travelTotal(expenses(f,d)),d.amountCents)
  assert.deepEqual(itinerary({...d,expense:expenses(f,d)}),f)
  assert.match(expenses({...f,local:'0.01'},d),/批准额度/)
  assert.match(expenses({...f,lodging:'700.01'},d),/住宿费/)
  const same={...d,end:d.start}
  assert.equal(caps(same).lodging,0)
  assert.equal(caps(same).meal,10000)
})

test('借款抵扣及补退差额互斥，退回和无借款分别核算',()=>{
  assert.deepEqual(settlement(10000,7000),{offset:7000,supplement:3000,refund:0})
  assert.deepEqual(settlement(10000,10000),{offset:10000,supplement:0,refund:0})
  assert.deepEqual(settlement(9999,10000),{offset:9999,supplement:0,refund:1})
  assert.deepEqual(settlement(0,10000),{offset:0,supplement:0,refund:10000})
  assert.deepEqual(settlement(9500,0),{offset:0,supplement:9500,refund:0})
  assert.equal(dueAmount({refundCents:1500},'returnMoney'),1500)
  assert.equal(dueAmount({advanceCents:1300},'payAdvance'),1300)
  assert.equal(dueAmount({supplementCents:200},'payBalance'),200)
})

test('转报销按照当前金额清单校验材料及核定状态，兼容试点规则',()=>{
  const p={category:'travel',amountCents:100,canSubmit:false,requirements:[{code:'invoice',label:'车票',min:1,max:1}]}
  assert.equal(materialCheck(100,p,['invoice']),'')
  assert.match(materialCheck(100,{...p,formal:true,confirmed:false},['invoice']),/核定/)
  assert.match(materialCheck(101,p,['invoice']),/更新/)
  assert.match(materialCheck(100,p,['voucher']),/变化/)
  assert.match(materialCheck(100,p,[]),/车票/)
  assert.match(materialCheck(100,p,['invoice','invoice']),/最多/)
})

test('收付登记核实金额、日期、流水号及精度',()=>{
  const f={date:day,sum:'12.33',reference:'QB.23-456'}
  assert.equal(checkMoney(f,1233,day),'')
  for(const patch of [{sum:'12.34'},{date:'2028-03-01'},{sum:'12.331'},{reference:'QB'}])
    assert.ok(checkMoney({...f,...patch},1233,day))
})

test('工作台差旅待办和申请进度不重复统计关联报销',()=>{
  const item={...d,id:77,no:'CL001',person:'教师',unit:'教务处',projectName:'培训',task:'',createdAt:day,todo:true,mine:true,state:'active'}
  const data={today:day,mine:[],pending:[],tasks:[],travels:[item]}
  const lists=priorityQueues(data)
  assert.equal(findRows(lists.todo,'福州 培训')[0].key,'travel-77')
  assert.equal(ongoing(lists.mine).length,1)
  for(const state of ['reviewing','closed','cancelled','rejected']){
    item.state=state
    assert.equal(ongoing(priorityQueues(data).mine).length,0)
  }
})
