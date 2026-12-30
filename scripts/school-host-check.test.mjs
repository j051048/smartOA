import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {X509Certificate} from 'node:crypto'
import {rootCertificates} from 'node:tls'
import {fileURLToPath} from 'node:url'
import {inspectHost} from './school-host-check.mjs'

const cert=rootCertificates.find(pem=>{
  const ca=new X509Certificate(pem)
  return ca.ca&&Date.parse(ca.validFrom)<Date.now()&&Date.parse(ca.validTo)>Date.now()+366*86400000
})
const options={root:'/private/hidden',network:'hidden-network',dbHost:'hidden-db.test',caFile:'/private/hidden-ca'}
const status=(report,id)=>report.checks.find(c=>c.id===id)?.status
const endpoint='unix:///var/run/docker.sock'
function fake(overrides={}){
  const calls=[]
  return {
    platform:'linux',arch:'x64',node:'22.0',calls,
    resources:()=>({cpus:4,total:8*1024**3,free:4*1024**3}),ca:()=>cert,
    target:()=>options.root,diskMiB:()=>4096,readTable:()=>'sl local_address rem_address st\n',
    async run(file,args,socket){
      calls.push([file,args,socket])
      assert.equal(file,'docker')
      if(args[0]==='context')return endpoint
      assert.equal(socket,endpoint)
      return {version:'linux/amd64',compose:'v2.32.0',network:options.network}[args[0]]
    },
    ...overrides
  }
}
test('本机 Linux 引擎完整初检仅允许四条只读指令，不返回标识与路径',async()=>{
  const host=fake()
  const report=await inspectHost(options,host)
  assert.equal(report.ok,true)
  assert.equal(report.summary.warn,0)
  assert.equal(report.summary.pass,report.checks.length)
  assert.deepEqual(host.calls.map(([,args])=>args.slice(0,2)),[['context','inspect'],['version','--format'],['compose','version'],['network','inspect']])
  assert.deepEqual(host.calls.map(([,args,socket])=>socket),[undefined,endpoint,endpoint,endpoint])
  assert.doesNotMatch(JSON.stringify(report),/hidden|BEGIN CERTIFICATE|docker\.sock/)
})
test('SSH、TCP、远端命名管道或不可读取的上下文不查询引擎',async()=>{
  for(const entry of ['ssh://hidden','tcp://hidden','npipe:////hidden/pipe/docker_engine','','unix://hidden']){
    let count=0
    const report=await inspectHost(options,fake({run:async()=>{count++;return entry}}))
    assert.equal(count,1)
    assert.equal(status(report,'docker-context'),'fail')
    assert.equal(status(report,'network'),'warn')
    assert.equal(report.ok,false)
    assert.doesNotMatch(JSON.stringify(report),/hidden/)
  }
})
test('Linux 回环与 IPv4 通配监听阻断安装，其他地址和非监听状态不误判',async()=>{
  for(const [addr,state,expected] of [['0100007F','0A','fail'],['00000000','0A','fail'],['0100007F','01','pass'],['0200007F','0A','pass'],['0'.repeat(32),'0A','warn']]){
    const report=await inspectHost(options,fake({readTable:()=>'sl local_address rem_address st\n 0: '+addr+':46A0 00000000:0000 '+state}))
    assert.equal(status(report,'port'),expected)
  }
  const report=await inspectHost(options,fake({readTable:()=>''}))
  assert.equal(status(report,'port'),'warn')
})
test('Windows 只读取数字地址的 TCP 监听表，并接受本机命名管道',async()=>{
  const socket='npipe:////./pipe/docker_engine'
  const host=fake({platform:'win32',run:async(file,args,pinned)=>{
    if(file.endsWith('netstat.exe')){
      assert.deepEqual(args,['-ano','-p','tcp'])
      return '  TCP   127.0.0.1:18080  0.0.0.0:0   LISTENING   101\n'
    }
    if(args[0]==='context')return socket
    assert.equal(pinned,socket)
    return {version:'linux/amd64',compose:'5.0.1',network:options.network}[args[0]]
  }})
  const report=await inspectHost(options,host)
  assert.equal(status(report,'port'),'fail')
  assert.equal(status(report,'os'),'warn')
  assert.equal(status(report,'docker'),'pass')
  assert.equal(status(report,'compose'),'pass')
})
test('Coolify 仅提示面板和目标核验，不以宿主机端口推断代理可用',async()=>{
  let reads=0
  const report=await inspectHost({...options,mode:'coolify',port:0},fake({readTable:()=>{reads++}}))
  assert.equal(reads,0)
  assert.equal(status(report,'proxy'),'warn')
  assert.equal(status(report,'destination'),'warn')
  assert.equal(status(report,'port'),undefined)
})
test('参数无效时拒绝使用网络名执行命令，日志中无输入、异常堆栈或证书内容',async()=>{
  for(const network of ['bridge','none','--help','bad\nhidden',';hidden']){
    const host=fake({target:()=>{throw Error('hidden')},ca:()=>cert+'\n-----BEGIN PRIVATE KEY-----\nhidden'})
    const report=await inspectHost({...options,port:'01',dbHost:'hidden@example.test',network},host)
    for(const id of ['network','port','db','root','ca'])assert.equal(status(report,id),'fail')
    assert.ok(!host.calls.some(([,args])=>args[0]==='network'))
    assert.doesNotMatch(JSON.stringify(report),/hidden|PRIVATE KEY/)
  }
})
test('端口越界、回环及 URL 不能作为数据库目标',async()=>{
  for(const db of [{dbPort:65536},{dbHost:'localhost'},{dbHost:'127.0.0.1'},{dbHost:'::1'},{dbHost:'https://hidden'}]){
    assert.equal(status(await inspectHost({...options,...db},fake()),'db'),'fail')
  }
})
test('镜像架构、插件或网络检查失败会阻断，低空间有独立提示',async()=>{
  const report=await inspectHost(options,fake({diskMiB:()=>1024,run:async(file,args)=>{
    if(args[0]==='network')throw Error('hidden')
    return {context:endpoint,version:'linux/arm64',compose:'1.29.0'}[args[0]]
  }}))
  assert.equal(status(report,'disk'),'warn')
  for(const id of ['docker','compose','network'])assert.equal(status(report,id),'fail')
  assert.equal(report.summary.fail,3)
  assert.doesNotMatch(JSON.stringify(report),/hidden/)
})
test('缺省参数提示待补，CLI 输入错误只返回脱敏信息',async()=>{
  const report=await inspectHost({},fake())
  for(const id of ['root','network','db','ca'])assert.equal(status(report,id),'warn')
  const script=fileURLToPath(new URL('school-host-check.mjs',import.meta.url))
  for(const [flag,code] of [['--mode',1],['--unknown',2]]){
    const run=spawnSync(process.execPath,[script,flag,'hidden','--json'],{windowsHide:true,encoding:'utf8'})
    assert.equal(run.status,code)
    assert.equal(JSON.parse(run.stdout).ok,false)
    assert.doesNotMatch(run.stdout+run.stderr,/hidden/)
  }
})
