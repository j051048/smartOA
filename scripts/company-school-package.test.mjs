import {test} from 'node:test'
import assert from 'node:assert/strict'
import {appendFileSync,cpSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {buffer} from 'node:stream/consumers'
import {rehearsal} from './company-package-fixture.mjs'
import {phone} from './company-factor-fixture.mjs'
import {packageSettings,preparePackage} from './company-school-package.mjs'
import {release} from './school-release.mjs'

function unpack(raw){
  const out=new Map()
  let at=0
  while(raw[at]){
    const header=Buffer.from(raw.subarray(at,at+512))
    assert.equal(header.toString('ascii',257,262),'ustar')
    assert.equal(header[156],48)
    const sum=parseInt(header.toString('ascii',148,154),8)
    header.fill(32,148,156)
    assert.equal(header.reduce((s,b)=>s+b,0),sum)
    const size=parseInt(header.toString('ascii',124,135),8)
    const name=header.toString('ascii',0,header.indexOf(0))
    assert.ok(!out.has(name))
    at+=512
    out.set(name,raw.subarray(at,at+size))
    at+=Math.ceil(size/512)*512
  }
  assert.deepEqual(raw.subarray(at),Buffer.alloc(1024))
  return out
}
async function login(f){
  let cookie='',csrf=''
  const req=(path,payload,headers={})=>fetch(f.origin+'/ops/'+path,{method:payload?'POST':'GET',
    headers:{origin:f.origin,'content-type':'application/json',cookie,'x-csrf-token':csrf,...headers},
    body:payload?JSON.stringify(payload):undefined})
  const first=await (await req('login',{username:'ops',password:f.passwords.ops})).json()
  const pair=await (await req('factor',{challenge:first.challenge,code:f.activation})).json()
  const logged=await req('factor',{challenge:pair.challenge,code:phone(pair.secret,f.clock())})
  const view=await logged.json()
  cookie=logged.headers.get('set-cookie').split(';')[0]
  csrf=view.csrf
  assert.equal(view.packages,true)
  const {id}=f.order
  return {get:()=>req('package?id='+id),post:(payload={id},headers)=>req('package',payload,headers)}
}

test('正式交付包经 MFA、同源及岗位核验。真实签名、单次流式下载、只发白名单内容',async t=>{
  const f=await rehearsal()
  t.after(f.close)
  const api=await login(f)
  assert.equal((await api.get()).status,409)
  assert.equal((await api.post(undefined,{'x-csrf-token':'wrong'})).status,403)
  assert.equal((await api.post({id:f.order.id,path:'private'})).status,400)
  assert.equal((await api.post({id:'wrong'})).status,404)
  const drill=f.ops('dispatch',{...f.data,mode:'files_only'})
  assert.equal((await api.post({id:drill.id})).status,409)
  for(const role of ['finance','admin','support','reviewer'])assert.throws(()=>f.app.dispatch(f.order.id,role,'requestPackage'),{status:403})
  const plan=await api.post()
  assert.equal(plan.status,200)
  const summary=await plan.json()
  const res=await api.get()
  assert.equal(res.status,200)
  assert.ok(res.headers.get('content-disposition').includes(summary.filename))
  assert.equal(res.headers.get('content-type'),'application/x-tar')
  assert.equal(res.headers.get('cache-control'),'no-store')
  const raw=Buffer.from(await res.arrayBuffer())
  assert.equal(summary.size,raw.length)
  assert.equal(+res.headers.get('content-length'),raw.length)
  const files=unpack(raw)
  assert.equal(files.size,14)
  for(const [name,bytes] of files){
    if(name==='handoff.json')assert.equal(createHash('sha256').update(bytes).digest('hex'),f.order.sha256)
    else{
      assert.match(name,/^(?:mysql|bundle)\/[a-z.-]+$/)
      assert.deepEqual(bytes,readFileSync(join(name.startsWith('mysql/')?f.mysql:f.dir,name.split('/')[1])))
    }
  }
  assert.ok(files.has('mysql/mysql.tar')&&files.has('handoff.json')&&files.has('bundle/api.tar'))
  assert.equal((await api.get()).status,409)
  const events=f.app.view('ops').audit.filter(e=>e.detail===f.order.id)
  for(const event of ['requestPackage','readyPackage','startPackage','sentPackage'])
    assert.ok(events.some(e=>e.action===event&&e.schoolCode===f.schoolCode&&e.username==='ops'))
  assert.equal((await api.post()).status,200)
  f.advance(121000)
  assert.equal((await api.get()).status,409)
  assert.equal((await api.post()).status,200)
  f.ops('cancelDispatch',{id:f.order.id,note:'重新确认签发'})
  assert.equal((await api.get()).status,409)
  // A standalone DB image can be absent or unusable on older catalogs. Never send it on an upgrade.
  appendFileSync(join(f.mysql,'mysql.tar'),'invalid')
  const adopt=f.ops('dispatch',{...f.data,action:'adopt'})
  const catalogFiles=async order=>unpack(await buffer((await preparePackage(f.settings,f.app.dispatch(order.id,'ops'))).stream()))
  assert.equal((await catalogFiles(adopt)).size,11)
  f.ops('cancelDispatch',{id:adopt.id,note:'按历史验收记录登记'})
  f.ops('delivery',{...f.data.target,action:'install'})
  const bundle=await f.f.pack(2)
  const target=await release(['verify',...f.f.flags,'--bundle',bundle])
  const upgrade=f.ops('dispatch',{mode:'docker',action:'upgrade',target})
  await assert.rejects(catalogFiles(upgrade),/签名发行包/)
  cpSync(bundle,join(f.settings.root,f.schoolCode,target.id),{recursive:true})
  const changed=await catalogFiles(upgrade)
  assert.equal(changed.size,11)
  assert.equal(changed.has('mysql/mysql.tar'),false)
  assert.ok(changed.get('handoff.json').equals(f.app.dispatch(upgrade.id,'ops')))
})

test('未配置、同一密钥、学校范围撤销、验签后变更、缺失或错误镜像均不能形成完整包',async t=>{
  const f=await rehearsal()
  t.after(f.close)
  const api=await login(f)
  const {root,publicFile,key}=f.settings
  const original=f.app.dispatch(f.order.id,'ops')
  await assert.rejects(preparePackage(null,original),/尚未配置/)
  assert.throws(()=>packageSettings(root),/同时指定/)
  assert.throws(()=>packageSettings(root,publicFile,key),/授权公钥/)
  assert.throws(()=>packageSettings(root,publicFile,null,f.dir),/独立/)
  const pkg=await preparePackage(f.settings,original)
  assert.equal((await api.post()).status,200)
  const mysql=join(f.mysql,'mysql.tar')
  const before=readFileSync(mysql)
  appendFileSync(mysql,'invalid')
  await assert.rejects(buffer(pkg.stream()),/变化/)
  assert.equal((await api.get()).status,409)
  const err=await api.post()
  assert.equal(err.status,409)
  const message=(await err.json()).error
  assert.ok(message.includes('MySQL')&&!message.includes(root))
  writeFileSync(mysql,before)
  assert.equal((await api.post()).status,200)
  const user=f.app.view('ops').me
  f.app.perform('admin','staff',{...user,schoolCodes:[],allSchools:false})
  assert.equal((await api.get()).status,401)
  assert.throws(()=>f.app.dispatch(f.order.id,'ops','requestPackage'),{status:404})
  appendFileSync(join(f.dir,'api.tar'),'changed')
  await assert.rejects(preparePackage(f.settings,original),/签名发行包/)
})
