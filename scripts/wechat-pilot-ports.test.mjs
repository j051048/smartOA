import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import test from 'node:test'
import { listenLocal, startedWxPilot } from './wechat-pilot-ports.mjs'

test('隔离验收碰到已有端口时不请求、不接管，只在释放后继续', async t => {
  const owner=createServer(), probe=createServer()
  let contacts=0
  owner.on('connection',()=>{contacts++})
  t.after(()=>{owner.close();probe.close()})
  await listenLocal(owner,0)
  const port=owner.address().port
  await assert.rejects(listenLocal(probe,port,0),new RegExp('127.0.0.1:'+port+' .*Accounts'))
  assert.equal(owner.listening,true)
  assert.equal(contacts,0)
  const retry=listenLocal(probe,port,2)
  await new Promise(resolve=>setTimeout(resolve,30))
  await new Promise(resolve=>owner.close(resolve))
  await retry
  assert.equal(probe.address().address,'127.0.0.1')
  assert.equal(probe.address().port,port)
})

test('只有本次 Java 子进程启动完成后才能向隔离接口发送就绪请求',()=>{
  const begin='Starting WxPilot using Java 25 with PID 321 (release)'
  const success=begin+'\nStarted WxPilot in 4.3 seconds'
  assert.equal(startedWxPilot(begin+'\nPort already in use',321),false)
  assert.equal(startedWxPilot(success,32),false)
  assert.equal(startedWxPilot(success,321),true)
})
