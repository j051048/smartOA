import test from 'node:test'
import { strict as assert } from 'node:assert'
import { billingDraft, billingInput, estimatePoints, points, poolStatus, serviceName, statementCsv, usageCsv, usagePath } from '../src/school-billing.ts'

const month='2026-12'
const board={month,currentMonth:month,enabled:true,version:3,base:80_000,extra:20_000,
  guide:4,invoice:5,receipt:6,contract:10,inputPrice:15,outputPrice:60,
  totals:{calls:5,success:2,running:2,released:1,inputTokens:67,outputTokens:12,settled:'82400.000001',
    reserved:'1200',available:'16399.999999',overage:'0',agentPoints:'82400',modelPoints:'0.000001'}}

test('试算按百万 Token 换算，不舍去最小积分单位或把输入输出合并定价',()=>{
  assert.equal(estimatePoints('1000000','250000','5','15'),'8.75')
  assert.equal(estimatePoints('0','1','5','1'),'0.000001')
  assert.equal(estimatePoints('999999999','999999999','1000000','1000000'),'1,999,999,998')
  for(const invalid of ['','-1','12.5','1e3','1000001'])assert.equal(estimatePoints('4','1',invalid,'1'),'—')
  assert.equal(points('9007199254740993.000001'),'9,007,199,254,740,993.000001')
  assert.equal(points('82400.120000'),'82,400.12')
})
test('80% 提醒计入预留，超额不把进度条撑出范围，未启用与用完可区分',()=>{
  function check(settled,reserved) {return poolStatus({...board,totals:{settled,reserved}})}
  assert.equal(check('79999.999999','0').alert,'')
  assert.match(check('79999.999999','0.000001').alert,/80%/)
  assert.equal(check('99800','200').alert,'模拟额度用完')
  assert.deepEqual(check('99800','200.000001'),{total:'100000',percent:100,alert:'超过模拟额度'})
  assert.equal(poolStatus({...board,enabled:false,base:0,extra:0}).alert,'未启用')
  assert.throws(()=>check('1.00000001','2'))
})

test('调整本月额度锁定版本，校验原因和原价，追加只允许写入金额和原因',()=>{
  const draft=billingDraft(board,'plan')
  draft.reason=' 价格换算演练 '
  assert.equal(draft.guide,'4')
  const id=crypto.randomUUID()
  const body=billingInput(board,{...draft,total:10,contract:'0',actor:'any',version:4},id)
  assert.deepEqual(body,{month,requestId:id,version:3,action:'plan',reason:'价格换算演练',amount:80000,
    guide:4,invoice:5,receipt:6,contract:0,inputPrice:15,outputPrice:60})
  const add={...draft,action:'add',amount:'25'}
  assert.deepEqual(billingInput(board,add,id),{month,requestId:id,version:3,action:'add',reason:'价格换算演练',amount:25})
  assert.throws(()=>billingInput({...board,enabled:false},add,id),/先设置/)
  assert.throws(()=>billingInput({...board,currentMonth:'2027-01'},add,id),/历史/)
  assert.throws(()=>billingInput({...board,extra:999999999},add,id),/累计/)
  for(const invalid of [{amount:'0'},{amount:'100000001'},{reason:' '},{reason:'测'.repeat(201)},{invoice:'1e3'},{inputPrice:'1000001'}])
    assert.throws(()=>billingInput(board,{...draft,...invalid},id))
})

test('分页查询状态隔离，仅下钻传递选定编号，不透传任意权限字段',()=>{
  const selection={userId:102,actor:32,label:'甲'}
  const path=usagePath(month,'event',2,' 甲&unitId=3',selection)
  assert.equal(path,'admin/commercial/usage?month=2026-12&group=event&page=2&keyword=%E7%94%B2%26unitId%3D3&userId=102')
  assert.ok(!usagePath(month,'unit',1,'',selection).includes('userId'))
  assert.match(usagePath(month,'event',1,'',{unitId:25}),/&unitId=25$/)
})
test('区分同名场景，试算表不包含业务原文，转义分隔符、引号和公式',()=>{
  assert.equal(serviceName({source:'agent',service:'contract'}),'合同风险初筛')
  assert.equal(serviceName({source:'model',service:'contract'}),'合同风险语义分析')
  const file=usageCsv({month,group:'event',events:[{source:'agent',service:'guide',id:7,userId:8,
    person:'  =1+2',unitId:5,unit:'经费,"中心"',createdAt:'2026-12-03',version:2,model:'',state:'released',
    inputTokens:0,outputTokens:0,settled:'0',reserved:'0',prompt:'业务原文'}]})
  assert.ok(file.startsWith('\ufeff"试算月份"'))
  assert.match(file,/模型请求号或智能体运行编号.*模拟结算（积分）.*模拟预留（积分）/)
  assert.ok(file.includes('"\'  =1+2"'))
  assert.ok(file.includes('"经费,""中心"""'))
  assert.ok(!file.includes('业务原文'))
  assert.match(file,/已释放/)
  const statement=statementCsv({...board,history:[{reason:'不应导出'}]})
  assert.doesNotMatch(statement,/不应导出/)
  assert.match(statement,/不产生应收/)
  assert.match(statement,/"预计可用","16399.999999"/)
})
