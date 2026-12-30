import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareRouting } from '../src/routing.ts'

const user=(id,unitId,...roles)=>({id,unitId,roles,enabled:true})

test('大名册按部门预览不遗漏第 100 个部门的教师，指定审批覆盖候选前五名',()=>{
  const staff=Array.from({length:10000},(_,i)=>user(i+1000,i%100,'teacher'))
  for(let i=0;i<100;i++) staff.push(user(100+i,i,'department_head'),user(300+i,i,'supervising_leader'))
  staff.push(...Array.from({length:6},(_,i)=>user(500+i,0,'finance')),user(600,0,'school_leader'))
  const check=prepareRouting(staff.reverse())
  let total=0
  for(let i=0;i<100;i++){
    const routes=check(i)
    assert.equal(routes.length,100)
    assert.ok(routes.every(r=>!r.issue && r.reviewers.map(u=>u.id).join('/')===[100+i,500,300+i,600].join('/')))
    total+=routes.length
  }
  assert.equal(total,10000)
  assert.deepEqual(check(99,[199,505,301])[0].reviewers.map(u=>u.id),[199,505,301,600])
  assert.match(check(99,[101])[0].issue,/第 1 级/)
})

test('停用、兼岗回避与指定本人均适用于大名单索引',()=>{
  const check=prepareRouting([user(1,2,'teacher','department_head'),user(2,2,'department_head','finance'),
    user(3,2,'supervising_leader'),user(4,2,'school_leader'),{...user(5,2,'finance'),enabled:false},user(6,1,'finance')])
  assert.deepEqual(check(2)[0].reviewers.map(u=>u.id),[2,6,3,4])
  assert.match(check(2,[1])[0].issue,/自审/)
  assert.match(check(2,[2,5])[0].issue,/第 2 级/)
  assert.deepEqual(check(1),[])
})
