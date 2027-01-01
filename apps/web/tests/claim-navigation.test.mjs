import test from 'node:test'
import assert from 'node:assert/strict'
import { afterApproval, claimPage, ledgerPage } from '../../shared/claim-navigation.ts'

test('指定页只接受范围内的整数，十万笔的末页按本端每页大小计算',()=>{
  assert.equal(claimPage(' 8334 ',100000,12),8334)
  assert.equal(claimPage('5000',100000,20),5000)
  for (const invalid of ['0','1e1','-1','8335','1.0','3页','','9007199254740993'])
    assert.equal(claimPage(invalid,100000,12),undefined)
})
test('筛选未变，刷新后旧末页超界时仅补读最新快照的最后一页',async()=>{
  const calls=[]
  const response=await ledgerPage(5,12,0,53,async(page,snapshot)=>{
    calls.push([page,snapshot])
    return {page,snapshot:81,total:36,items:page===3?[{id:1}]:[]}
  },()=>true)
  assert.deepEqual(calls,[[5,0],[3,81]])
  assert.equal(response.page,3)
  assert.deepEqual(response.items,[{id:1}])
  const none=await ledgerPage(3,12,0,22,async()=>({page:3,total:0,snapshot:0,items:[]}),()=>true)
  assert.equal(none.page,1)
})
test('继续审批优先选择刚办单据之后仍有权办理的下一笔，跳过失效行和同号补正版本',()=>{
  const [a,b,c,d,e]=[1,2,3,4,5].map(id=>({id,claimNo:'BX-'+id}))
  const order=[1,2,3,4]
  const revised={id:6,claimNo:b.claimNo}
  assert.equal(afterApproval(order,b,[a,c,d]),c)
  assert.equal(afterApproval(order,b,[a,d,revised]),d)
  assert.equal(afterApproval(order,d,[a,e]),e)
  assert.equal(afterApproval(order,b,[a,b,revised]),a)
  assert.equal(afterApproval(order,b,[b,revised]),undefined)
})
