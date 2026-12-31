import {test} from 'node:test'
import assert from 'node:assert/strict'
import {appendFileSync,cpSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {challenge,importSnapshot,loadImages,options,parseRequest,seal,signed,stage,unseal,validateReceipt} from './lab-dr.mjs'
import {deliveryFixture,digest} from './school-delivery-fixture.mjs'
import {labContext} from './lab-context.mjs'

const {school,project,restorePort}=labContext()
const sourceEngine=digest('lab'),targetEngine=digest('dr'),volume=project+'-recovery-'+'c'.repeat(24)

test('跨机演练仅允许四个动作、指定校和独立校验摘要，不接受主机、明文凭据或任意端口',()=>{
  const args=['--dir',resolve('private-test-transfer'),'--confirm','schooltest']
  for(const op of ['prepare','verify'])assert.equal(options([op,...args]).action,op)
  for(const [op,opt] of [['export','--request'],['restore','--package']]){
    assert.equal(options([op,...args,opt,sourceEngine]).expected,sourceEngine)
    for(const more of [[],[opt,'bad'],[opt,sourceEngine,'--host','remote'],[opt,sourceEngine,opt,sourceEngine]])
      assert.throws(()=>options([op,...args,...more]))
  }
  for(const extra of [['--key','secret'],['--port','80'],['--package',targetEngine],['--site','/root']])
    assert.throws(()=>options(['prepare',...args,...extra]))
  for(const dir of ['','relative','/srv/smartoa-dr','/srv/smartoa-dr/../other'])
    assert.throws(()=>options(['prepare','--dir',dir,'--confirm','schooltest']))
})

test('密封包绑定独立指纹、目标机与本轮请求，篡改和跨轮复用均拒绝',()=>{
  const a=challenge(targetEngine),b=challenge(targetEngine),id=digest(a.request)
  const q=parseRequest(a.request,id)
  assert.equal(q.school,school)
  assert.throws(()=>parseRequest(b.request,id))
  const payload={note:'private-synthetic-accounts',key:digest('one-use')}
  const bytes=seal(payload,id,q.recipient),pin=digest(bytes)
  for(const text of [payload.note,payload.key,'PRIVATE KEY'])assert.ok(!bytes.toString().includes(text))
  assert.deepEqual(unseal(bytes,pin,id,a.recipient),payload)
  assert.throws(()=>unseal(bytes,pin,digest(b.request),a.recipient))
  assert.throws(()=>unseal(bytes,pin,id,b.recipient))
  assert.throws(()=>unseal(bytes,sourceEngine,id,a.recipient))
  const x=JSON.parse(bytes)
  x.tag=Buffer.alloc(16).toString('base64')
  const tampered=Buffer.from(JSON.stringify(x))
  assert.throws(()=>unseal(tampered,digest(tampered),id,a.recipient))
  const ref={school,sourceEngine,targetEngine,packageSha256:pin,id:q.id}
  const evidence={...ref,volume,elapsedMs:20,temporaryServicesRemoved:true,port:restorePort}
  const receipt=signed(evidence,a.signer)
  assert.deepEqual(validateReceipt(receipt,ref,q.signer),evidence)
  assert.throws(()=>validateReceipt(receipt,{...ref,id:'another'},q.signer))
  assert.throws(()=>validateReceipt(signed(evidence,b.signer),ref,q.signer))
  const sameHost={...ref,sourceEngine:targetEngine}
  assert.throws(()=>validateReceipt(signed({...evidence,...sameHost},a.signer),sameHost,q.signer))
  for(const change of [{port:80},{volume:'existing'},{temporaryServicesRemoved:false},{digest:'bad'}]){
    assert.throws(()=>validateReceipt(signed({...evidence,...change},a.signer),ref,q.signer))
  }
})

test('目标从零导入首批及升级包，核验真实签名和迁移历史，不覆盖同标签镜像',async t=>{
  const f=await deliveryFixture(school,t)
  for(const n of [1,2]){
    const media=(...p)=>join(f.dir,'media'+n,...p)
    mkdirSync(media())
    const source=n===1?f.bundle:await f.pack(n)
    cpSync(source,media('bundle'),{recursive:true})
    const releaseId=digest(readFileSync(media('bundle','manifest.json')))
    const handoff='fixture\n',dispatch=digest(handoff)
    const fixture={plan:{format:1,mode:'compose',school,admin:'school_admin',network:school+'-private',port:18080,
      dbHost:'mysql.school.lan',dbPort:3306,sha256:n===1?dispatch:digest('initial')},handoff,proof:{},dispatch,
      expected:{},accounts:{admin:'example',staff:'example'},release:readFileSync(f.pub,'utf8'),license:'fixture'}
    const install=name=>{
      const path=(...p)=>join(f.dir,'temp'+n+name,...p)
      mkdirSync(path())
      return stage(media,path,{ref:{releaseId,sequence:n},fixture})
    }
    const build=await install('valid')
    assert.equal(build.target.sequence,n)
    const calls=[]
    loadImages(a=>{
      if(a[1]==='ls')return ''
      if(a[1]==='load')calls.push(a.at(-1))
      return f.run(a)
    },build)
    assert.deepEqual(calls.map(f=>f.split(/[\\/]/).at(-1)),['backup.tar','api.tar','web.tar'])
    assert.throws(()=>loadImages(()=>digest('foreign'),build),/拒绝覆盖/)
    appendFileSync(media('bundle','api.tar'),'tamper')
    await assert.rejects(install('changed'))
    writeFileSync(media('bundle','runtime.env'),'forbidden')
    await assert.rejects(install('extra'),/完整签名/)
  }
})

test('禁网导入仅允许独立新卷、只读快照及临时凭据，清单和恢复点必须一致',()=>{
  const b={code:school,id:'20261201T100000Z-'+'c'.repeat(32),hash:digest('sql'),protectedBytes:90,counts:{uploads:3}}
  const opts={b,volume,root:'/var/tmp/backups',envFile:'/var/tmp/dr.env',image:'sha256:'+digest('test')}
  const v={Name:volume,Driver:'local',Labels:{'com.docker.compose.project':project,'com.docker.compose.volume':'recovery'}}
  function run(changes={}){
    return a=>{
      if(a[0]==='ps')return changes.busy?'owner':''
      if(a[0]==='volume'){
        if(a[1]==='ls')return changes.duplicate?volume:''
        if(a[1]==='create')return a.at(-1)
        assert.equal(a[1],'inspect')
        return JSON.stringify({...v,...changes.volume})
      }
      assert.equal(a[0],'run')
      assert.equal(a[a.indexOf('--network')+1],'none')
      assert.equal(a[a.indexOf('--pull')+1],'never')
      assert.ok(a.includes('type=bind,src='+opts.root+',dst=/backups,readonly'))
      assert.ok(a.includes('type=volume,src='+volume+',dst=/recovery'))
      assert.ok(!/DB_|BACKUP_PASSWORD|BACKUP_USER|--publish/.test(a.join(' ')))
      assert.deepEqual(a.slice(-3),[opts.image,'restore',b.id])
      return JSON.stringify({...b,...changes.result})
    }
  }
  importSnapshot(run(),opts)
  for(const changes of [{duplicate:true},{busy:true},{volume:{Options:{device:'/root'}}},{volume:{Driver:'other'}},
    {result:{id:'wrong'}},{result:{hash:digest('wrong')}},{result:{counts:{uploads:0}}},{result:{protectedBytes:1}}])
    assert.throws(()=>importSnapshot(run(changes),opts))
})
