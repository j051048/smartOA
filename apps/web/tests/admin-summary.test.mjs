import test from 'node:test'
import assert from 'node:assert/strict'
import { priorities } from '../src/admin-summary.ts'
import { appGroups,shortcutOrder } from '../src/desk-apps.ts'

const ready={teachers:21,standard:true,confirmed:5,bands:5,formal:true,budgetOn:true,budgetPublished:true,affected:0}
test('dashboard distinguishes unconfigured simulation, stale access and real operational issues',()=>{
  assert.deepEqual(priorities(ready,'ok','未启用'),[])
  assert.deepEqual(priorities(undefined,undefined).map(t=>t.key),['maintenance','onboarding','billing'])
  const tasks=priorities({...ready,affected:3,firstUnit:77,firstName:'文科组',issue:'未配置审批人',confirmed:3,budgetPublished:false,year:2026},'degraded','超过模拟额度')
  assert.deepEqual(tasks.map(t=>t.key),['maintenance','approvals','policies','onboarding','billing'])
  assert.equal(tasks[1].unit,77)
  assert.match(tasks[1].detail,/文科组/)
  assert.match(tasks[3].detail,/财务负责人/)
  assert.ok(!tasks.some(t=>t.key==='budgets'))
})
test('setup, everyday work and admin search respect the authorized service list',()=>{
  assert.equal(priorities({...ready,teachers:0},'ok','')[0].key,'import')
  const items=['billing','maintenance'].map(key=>({key,label:key,group:'管理控制台'}))
  assert.equal(appGroups(items,'统一积分池')[0].entries[0].key,'billing')
  assert.equal(appGroups(items,'后台维护')[0].entries[0].key,'maintenance')
  for(const role of ['teacher','administrator','finance','department_head']){
    const granted=shortcutOrder({roles:[role]})
    assert.ok(!granted.includes('billing')&&!granted.includes('console'))
  }
})
