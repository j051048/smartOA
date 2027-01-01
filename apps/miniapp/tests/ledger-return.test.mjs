import test from 'node:test'
import assert from 'node:assert/strict'
import { ledgerPage } from '../../shared/claim-navigation.ts'
import { archivePath } from '../../shared/archive-query.ts'

const initial={page:405,size:20,snapshot:15004,total:8200,items:[{id:6902}]}
test('手机从已办详情返回按原页码、关键词和快照重新读取，连续向后翻页使用上一条定位',async()=>{
  const urls=[]
  const row=await ledgerPage(initial.page,20,initial.snapshot,initial.total,async(page,stamp)=>{
    urls.push('/'+archivePath(page,20,{keyword:'合同'},stamp,false,true))
    return initial
  },()=>true)
  assert.equal(urls[0],'/claims/archive/page?page=405&size=20&scope=processed&keyword='+encodeURIComponent('合同')+'&snapshot=15004')
  const url=page=>archivePath(page,20,{keyword:'合同'},row.snapshot,false,true,row)
  assert.match(url(406),/afterId=6902$/)
  assert.doesNotMatch(url(407),/afterId/)
})
test('新查询或切换账号后丢弃迟到响应，不用旧参数二次补读',async()=>{
  let live=true,reads=0
  const data=await ledgerPage(405,20,0,8200,async()=>{
    reads++
    live=false
    return {...initial,total:5}
  },()=>live)
  assert.equal(data,undefined)
  assert.equal(reads,1)
})
test('原快照下数量或位置变化时中断恢复，提示刷新',async()=>{
  for(const change of [{snapshot:15005},{total:8100}]) {
    await assert.rejects(ledgerPage(405,20,15004,8200,async()=>({...initial,...change}),()=>true),/请刷新/)
  }
})
