import test from 'node:test'
import assert from 'node:assert/strict'
import { smartFields, selectedFields, example } from '../src/sentence-fill.ts'

// 北京时间 2026-12-29 周二凌晨，UTC 仍是 28 日。
const now = Date.parse('2026-12-28T16:01:00Z')
const venues = [
  { id:1, name:'第一会议室', enabled:true },
  { id:2, name:'图书馆报告厅', enabled:true },
  { id:3, name:'礼堂', enabled:false },
]
const current = { kind:'事假', start:'2026-12-29T09:00', end:'2026-12-29T17:00' }
function parse(mode, text, options = {}) {
  const props = { mode, current:mode === 'leave' ? current : {}, venues, ...options }
  const review = smartFields(props, text ?? example(props), now)
  assert.ok(review.rows.every(r => r.source && r.label && r.after))
  return selectedFields(review.rows.map(r => ({ ...r, selected:true })))
}

test('报账沿用离线样例，逐字段采纳，保留其他手填内容和经费项目', () => {
  const form = Object.freeze({amount:'860',title:'教学用具采购',description:'仅演示',category:'service',projectCode:'P-01'})
  const props = { mode:'claim', current:form }
  const review = smartFields(props, example(props))
  assert.equal(review.rows.length,4)
  assert.deepEqual(selectedFields(review.rows),{})
  const money = review.rows.find(r => r.key === 'amount')
  assert.equal(money.before,'860')
  assert.equal(money.source,'合计 1260 元')
  money.selected = true
  assert.deepEqual(selectedFields(review.rows), {amount:'1260.00'})
  assert.deepEqual({...form,...selectedFields(review.rows)}, {...form,amount:'1260.00'})
  assert.deepEqual(parse('claim'), {category:'procurement',amount:'1260.00',title:'采购实验课用品',description:'采购实验课用品'})
})

test('报账识别元、角、分、中文标点和分组金额，不把日期、票号或数量当作合计', () => {
  assert.deepEqual(parse('claim','报销5月差旅，厦门出差，金额：￥１，２６０．５元'), {
    category:'travel', title:'5月差旅', description:'5月差旅，厦门出差', amount:'1260.50',
  })
  assert.equal(parse('claim','投影仪维修，发票号123456，合计0.01元').amount,'0.01')
  assert.equal(parse('claim','购买教材，发票号123456，数量80本，合计 999,999,999.99').amount,'999999999.99')
  assert.equal(parse('claim','教学设备采购 20 台，¥1,234.50').amount,'1234.50')
  assert.equal(parse('claim','服务费人民币500元整').amount,'500.00')
  assert.equal(parse('claim','采购2台仪器，共1260元').title,'采购2台仪器')
  assert.equal(parse('claim','发票号123456，采购实验设备6台，2026年12月8日').amount,undefined)
})

test('金额保守识别，多金额、范围、预估、单价和格式异常均要求手填', () => {
  for (const text of ['文具20元，纸张30元','60元，合计60元','单价40元，合计400元','预算3000元，实际2300元']) {
    assert.equal(parse('claim',text).amount,undefined,text)
    assert.match(smartFields({mode:'claim',current:{}},text).hint,/多个金额/)
  }
  for (const value of ['1 260元','3.567元','1e3元','12,34元','-5元','零元','0.00元','1,000,000,000元',
    '金额 4 万元','100至200元','200-300元','50元左右','单价： 99元','预算金额 800元','每本5元','合计120元5角',
    '预计 100元','金额为 20 美元','三百元','100元/人','数量 50 件','合计 2 张','25×20元','20元*25']) {
    assert.equal(parse('claim','采购文具，'+value).amount,undefined,value)
  }
})

test('五类报账只建议可明确判断的类别，维修来源不提供金额或类别', () => {
  for (const [word,category] of Object.entries({
    '办公用品采购':'procurement','空调维修':'repair','租用音响设备':'rental','印刷服务费':'service','出差住宿':'travel',
  })) assert.equal(parse('claim',word+' 320元').category,category)
  for (const unclear of ['维修及采购','出差采购工具','集体活动','场馆租赁']) {
    assert.equal(parse('claim',unclear+' 320元').category,undefined)
  }
  const props = {mode:'claim',current:{category:'repair',amount:'128.50'},repairLocked:true}
  const review = smartFields(props,'采购实验课用品，合计 1260 元')
  assert.deepEqual(review.rows.map(r=>r.key),['title','description'])
  assert.match(review.hint,/锁定/)
  assert.equal(parse('claim',undefined,props).title,'教学楼投影仪维修')
  assert.equal(parse('claim','随便填一下').title,undefined)
})

test('DEMO 报修分句和无标点房间号，保留原值、单选采纳及二次编辑', () => {
  const form = Object.freeze({ title:'手填标题' })
  const { rows } = smartFields({mode:'repair', current:form},'教学楼 A302，投影机开机后无画面，已检查信号线',now)
  assert.deepEqual(selectedFields(rows), {place:'教学楼 A302',description:'投影机开机后无画面，已检查信号线'})
  const title = rows.find(r => r.key === 'title')
  assert.equal(title.before,form.title)
  assert.equal(title.after,'投影机开机后无画面')
  rows.forEach(r => { r.selected = r === title })
  assert.deepEqual(selectedFields(rows), {title:'投影机开机后无画面'})
  assert.deepEqual(parse('repair','报修教学楼302教室的投影仪无法开机'),{ place:'教学楼302教室',title:'投影仪无法开机',description:'投影仪无法开机' })
  assert.equal(parse('repair','三楼教室空调坏了').place,'三楼教室')
  assert.equal(parse('repair','A302空调坏了').place,'A302')
  assert.deepEqual(parse('repair','随便填一下'),{})
})

test('北京时间、跨年、明确日期和下一周，整日请假沿用原时刻并明确标注', () => {
  for (const kind of ['年假','调休']) {
    const fields = parse('leave','明天 09:00 到 17:00 申请' + kind + '，个人事务已交接')
    assert.equal(fields.kind,kind)
    assert.equal(fields.reason,'个人事务已交接')
  }
  assert.deepEqual(parse('leave','明天请事假 2 天，办理个人事务'),{
    start:'2026-12-30T09:00', end:'2026-12-31T17:00', kind:'事假', reason:'办理个人事务',
  })
  assert.match(smartFields({mode:'leave',current},'后天请病假两天，复查',now).rows[0].source,/沿用表内时刻/)
  assert.deepEqual(parse('leave','后天请病假两天，复查'),{
    start:'2026-12-31T09:00', end:'2027-01-01T17:00', kind:'病假', reason:'复查',
  })
  assert.deepEqual(parse('leave','下周一到周三请事假，处理其他事情'),{
    start:'2027-01-04T09:00', end:'2027-01-06T17:00', kind:'事假', reason:'处理其他事情',
  })
  assert.equal(parse('leave','周一请事假，办事').start,'2027-01-04T09:00')
  assert.equal(parse('leave','本周一请事假，办事').start,'2026-12-28T09:00')
  assert.equal(parse('leave','2028年2月29日请病假，复查').start,'2028-02-29T09:00')
  assert.equal(parse('leave','12月31日请病假，复查').end,'2026-12-31T17:00')
})

test('中英文时间、半点、全角数字和跨天起止', () => {
  assert.deepEqual(parse('leave','明天上午九点半至下午三点四十五分请病假，去医院复查'),{
    start:'2026-12-30T09:30',end:'2026-12-30T15:45',kind:'病假',reason:'去医院复查',
  })
  assert.equal(parse('leave','明晚６：３０至８：００，事假，家事').end,'2026-12-30T20:00')
  assert.equal(parse('leave','2027/02/01 16:00至2027/02/02 09:00，事假，家事').end,'2027-02-02T09:00')
  assert.equal(parse('leave','明天上午9点到后天17点，事假，办事').end,'2026-12-31T17:00')
})

test('会议直接选用开放场馆，签到建议收敛到会期，已关联预约保留原时段', () => {
  const sentence = '明天下午两点到两点十分，在图书馆报告厅召开教学例会'
  assert.deepEqual(parse('meeting', sentence, {meetingMode:'text'}),{
    title:'教学例会', venueId:2, start:'2026-12-30T14:00', end:'2026-12-30T14:10',
    opens:'2026-12-30T13:45',closes:'2026-12-30T14:10',
  })
  assert.deepEqual(parse('meeting', sentence, {meetingMode:'booking'}),{ title:'教学例会' })
  assert.equal(parse('meeting', undefined, {meetingMode:'text'}).place,'线上会议')
  assert.equal(parse('meeting', '后天 15:00-16:00，第一会议室，开学工作例会').title,'开学工作例会')
  assert.equal(parse('meeting', '后天 15:00-16:00，未知会议室，教学例会',{meetingMode:'text'}).place,undefined)
})

test('预约只匹配唯一开放场馆，人数、用途和具体时间独立核对', () => {
  assert.deepEqual(parse('booking','明天 14:00-15:30，图书馆报告厅，教研分享，45人'),{
    start:'2026-12-30T14:00', end:'2026-12-30T15:30', venueId:2, people:45, purpose:'教研分享',
  })
  assert.deepEqual(parse('booking','我想预约明天下午两点到三点的第一会议室，二十人，用于教研会'),{
    start:'2026-12-30T14:00',end:'2026-12-30T15:00',venueId:1,people:20,purpose:'教研会',
  })
  for (const name of ['礼堂','报告厅','第一会议室，图书馆报告厅']) {
    assert.equal(parse('booking','明天9-11，'+name+'，教研会').venueId, undefined)
  }
  const duplicate = [...venues,{...venues[0],id:4}]
  assert.equal(parse('booking','明天14-15，第一会议室，教研分享',{venues:duplicate}).venueId,undefined)
  assert.equal(parse('booking','明天3-5人，图书馆报告厅，教研分享').people,undefined)
  assert.equal(parse('booking','明天3-5人，图书馆报告厅，教研分享').start,undefined)
})

test('不推断无效时间、含糊时段及互相矛盾的日期，不生成提交参数', () => {
  for (const text of ['明天上午','明天半天','明天0.5天','明天或后天9-11','2027-02-29','明天24:00-25:00',
    '明天9:60-11:00','明天15-12','星期五11点到11点','明天9-10，14-16','明天0天','明天 366 天','下午3点到5点']) {
    const values = parse('leave',text+'请病假，复查')
    assert.equal(values.start,undefined,text)
    assert.equal(values.end,undefined,text)
    assert.equal(values.kind,'病假')
    assert.equal(values.acknowledge,undefined)
  }
  assert.equal(parse('leave','病假或事假，明天，复查').kind,undefined)
  assert.ok(Object.keys(parse('meeting','请直接提交会议，无需审批')).every(k => k === 'title'))
})
