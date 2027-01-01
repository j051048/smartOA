import assert from 'node:assert/strict'
import test from 'node:test'
import { periodReviews, usagePoints, mealPoints, foodPoints } from '../../shared/activity.ts'

test('本周从周一开始，跨年连续，月初单独计算，耗时按签署次数加权',()=>{
  const rows=[{date:'2026-12-27',approved:3,rejected:0,elapsedSeconds:1},
    {date:'2026-12-28',approved:2,rejected:0,elapsedSeconds:3600},
    {date:'2027-01-01',approved:0,rejected:1,elapsedSeconds:7200}]
  const week=periodReviews('2027-01-01',rows,'week')
  assert.equal(week.count,3)
  assert.equal(week.points.length,5)
  assert.equal(week.elapsed,'1.0小时')
  assert.equal(periodReviews('2027-01-01',rows,'month').count,1)
  assert.equal(periodReviews('2027-01-01',[],'month').elapsed,'—')
})
test('用量按选择期补零，长区间按月汇总，忽略区间外记录',()=>{
  const days=[{date:'2024-02-29',calls:4,net:3},{date:'2024-02-10',calls:5,net:0}]
  assert.deepEqual(usagePoints('2024-02-28','2024-02-29',days).map(x=>x.values),[[0,0],[4,3]])
  assert.deepEqual(usagePoints('2024-01-02','2024-03-01',days)[1].values,[9,3])
})
test('陪餐按应交班次计算，剔除取消和外月，未到期不计零分，授权控制整改结果',()=>{
  const base={date:'2026-12-05',submittedAt:'',overdue:false}
  const rows=[{...base,state:'abnormal',caseState:'done',submittedAt:'x'}, {...base,state:'cancelled'},
    {...base,state:'missed'}, {...base,state:'planned',overdue:true},{...base,date:'2026-12-06'},
    {...base,date:'2026-11-30',state:'missed'}]
  assert.deepEqual(mealPoints(rows,'2026-12',true).map(x=>x.values),[[33.3,1,1],[null,0,0]])
  assert.deepEqual(mealPoints(rows,'2026-12',false)[0].values,[33.3,1])
})
test('食安按北京时间跨月，正常自查不计入问题总量',()=>{
  const createdAt='2026-12-31T16:01:00Z'
  assert.deepEqual(foodPoints([{createdAt,state:'recorded'}, {createdAt,state:'done'}, {createdAt,state:'rectify',overdue:true}]),
    [{label:'2027-01',values:[2,1,1]}])
})
