import test from 'node:test'
import assert from 'node:assert/strict'
import {beijing,draftFor,serviceCommand,windowStart} from '../src/school-service.ts'
import {appGroups} from '../src/desk-apps.ts'
const id='32ac69dc-e816-439c-b3ee-40c8cb595f8b'
const now=Date.parse('2027-03-20T16:00:00Z')

test('service search and commands never include school, staff or machine configuration',()=>{
  const target={action:'create'}
  assert.equal(appGroups([{key:'service',group:'管理控制台',label:'客户服务'}],'售后工单')[0].entries[0].key,'service')
  assert.equal(appGroups([],'售后工单').length,0)
  assert.throws(()=>serviceCommand(target,draftFor(target),id))
  const fields={...draftFor(target),title:' 申请协助 ',text:' 说明 ',schoolCode:'no',token:'no',name:'no',points:'no'}
  assert.deepEqual(serviceCommand(target,fields,id),{action:'create',requestId:id,priority:'normal',title:'申请协助',text:'说明'})
})
test('rating closes only resolved tickets, unresolved reports can be returned to the company',()=>{
  const target={action:'rate',issue:{id:8,version:4,state:'resolved'}}
  const draft=draftFor(target)
  for(const rating of [0,1.1,6,'5'])assert.throws(()=>serviceCommand(target,{...draft,rating},id))
  draft.rating=5
  assert.deepEqual(serviceCommand(target,draft,id),{requestId:id,action:'rate',id:8,version:4,rating:5,comment:''})
  target.issue.state='working'
  assert.throws(()=>serviceCommand(target,draft,id))
  target.issue.state='resolved'
  target.action='reply'
  draft.text='需要补查'
  assert.deepEqual(serviceCommand(target,draft,id),{requestId:id,action:'reply',id:8,version:4,text:draft.text})
  target.issue.state='closed'
  assert.throws(()=>serviceCommand(target,draft,id))
})
test('appointments use Beijing time, reject invalid calendar dates, past and >7 days',()=>{
  assert.equal(beijing('2027-03-20T16:05:00Z'),'2027-03-21 00:05')
  assert.equal(windowStart('2027-03-28T00:00',now),'2027-03-27T16:00:00.000Z')
  for(const input of ['','2027-03-21T00:00','2027-03-28T00:01','2027-03-26T24:00','2027-03-21T10:00Z'])
    assert.throws(()=>windowStart(input,now))
})
test('explicit consent binds the grant and requested window, never lets the client modify scope',()=>{
  const target={action:'approve',grant:{id:12,scope:'upgrade',state:'pending'}}
  const draft={...draftFor(target),text:'下课后',scope:'inspect',minutes:99}
  assert.ok(draft.scheduled)
  draft.start='2027-03-21T12:30'
  assert.throws(()=>serviceCommand(target,draft,id,now))
  draft.accepted=true
  assert.deepEqual(serviceCommand(target,draft,id,now),{action:'approve',requestId:id,id:12,note:draft.text,startsAt:'2027-03-21T04:30:00.000Z'})
  assert.equal(serviceCommand({...target,action:'deny'},draft,id).startsAt,undefined)
  target.action='revoke'
  assert.throws(()=>serviceCommand(target,draft,id))
  target.grant.state='approved'
  assert.deepEqual(serviceCommand(target,draft,id),{action:'revoke',requestId:id,id:12,note:draft.text})
})
