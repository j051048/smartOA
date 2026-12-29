import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request, setToken, hasSession } from '../src/api.ts'

test('Web 切换账号后，旧请求延迟读完的业务正文不会交给新会话',async t=>{
  const reading=Promise.withResolvers(),body=Promise.withResolvers()
  setToken('prior')
  t.after(()=>setToken())
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:()=>{reading.resolve();return body.promise}}))
  const pending=request('workbench')
  await reading.promise
  setToken('current')
  body.resolve({mine:[{title:'上一位教师的申请'}]})
  await assert.rejects(pending,/登录状态已改变/)
  assert.ok(hasSession())
})

test('Web 旧会话迟到的 401 不得使新账号下线',async t=>{
  const result=Promise.withResolvers()
  setToken('prior')
  t.after(()=>setToken())
  t.mock.method(globalThis,'fetch',()=>result.promise)
  const pending=request('workbench')
  setToken('current')
  result.resolve(new Response('{}',{status:401}))
  await assert.rejects(pending,/登录状态已改变/)
  assert.ok(hasSession())
})
