import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {readOnlyGate,browserRead,browserLogout} from './school-recheck.mjs'

test('只接受原校读取与各一次登录退出，拒绝写操作、站外请求和付费调用',()=>{
  const base='https://office.example.test'
  const accepts=readOnlyGate(base)
  assert.equal(accepts(base+'/api/v1/budgets?year=2027','GET'),true)
  assert.equal(accepts('https://another.example.test/','GET'),false)
  assert.equal(accepts(base+'/api/v1/auth/login?other','POST'),false)
  for(const path of ['auth/login','auth/logout']){
    const url=base+'/api/v1/'+path
    assert.equal(accepts(url,'POST'),true)
    assert.equal(accepts(url,'POST'),false)
  }
  for(const route of ['payments','claims','admin/users/4','attachments','ai/advice']){
    for(const method of ['POST','PATCH','PUT','DELETE'])assert.equal(accepts(base+'/api/v1/'+route,method),false)
  }
})
for(const status of [200,403,'offline','timeout']){
  test('浏览器 Fetch 预算读取及注销确认 '+status,async()=>{
    const calls=[]
    let cleared=false
    const ctx={sessionStorage:{getItem:()=> 'fixture',removeItem:()=>{cleared=true}},AbortSignal,fetch:async(path,opt)=>{
      assert.equal(opt.redirect,'error')
      calls.push([path,opt.method||'GET'])
      if(typeof status==='string')throw new Error(status)
      return Response.json({year:2027},{status})
    }}
    const read=runInNewContext('('+browserRead.toString()+')',ctx)
    const logout=runInNewContext('('+browserLogout.toString()+')',ctx)
    if(typeof status==='string'){
      await assert.rejects(read('budgets'))
      await assert.rejects(logout())
    }else{
      assert.deepEqual(await read('budgets'),status===200?{year:2027}:null)
      assert.equal(await logout(),status===200)
    }
    assert.ok(cleared)
    assert.deepEqual(calls,[['/api/v1/budgets','GET'],['/api/v1/auth/logout','POST']])
  })
}
