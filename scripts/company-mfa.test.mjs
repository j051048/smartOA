import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join,basename,dirname} from 'node:path'
import {mkdtempSync,readFileSync,writeFileSync,realpathSync,rmSync,chmodSync} from 'node:fs'
import {createCompany} from './company-core.mjs'
import {companyServer} from './company-http.mjs'
import {operate} from './company-server.mjs'
import {demoStaff} from './company-sample.mjs'
import {base32,otp} from './company-mfa.mjs'
import {phone} from './company-factor-fixture.mjs'

function fixture(t){
  const dir=realpathSync(tmpdir()),root=mkdtempSync(join(dir,'office-mfa-'))
  if(process.platform!=='win32')chmodSync(root,0o700)
  let time=Date.UTC(2026,3,2,1),app
  const {privateKey:key}=generateKeyPairSync('ed25519')
  const path=join(root,'operations.sqlite'),master=randomBytes(32)
  const restart=()=>{
    app?.close()
    app=createCompany({key,path,clock:()=>new Date(time)})
    return app
  }
  restart()
  if(process.platform!=='win32')chmodSync(path,0o600)
  t.after(()=>{
    app?.close()
    assert.equal(dirname(root),dir)
    assert.match(basename(root),/^office-mfa-[a-zA-Z0-9]+$/)
    rmSync(root,{recursive:true})
  })
  const now=()=>time
  const password=demoStaff(app)
  return {path,root,key,master,app,password,restart,now,advance:ms=>time+=ms,
    engine:()=>app.startFactors(master,now),employee:()=>app.login('ops',password.ops,true)}
}
test('时间口令与 RFC 6238 参考向量低六位一致，验证器可从标准编码还原',()=>{
  const bytes=Buffer.from('12345678901234567890')
  for(const [seconds,expected] of [[59,'287082'],[1111111109,'081804'],[1111111111,'050471'],[1234567890,'005924'],[2000000000,'279037'],[20000000000,'353130']]){
    assert.equal(otp(bytes,Math.floor(seconds/30)),expected)
    assert.equal(phone(base32(bytes),seconds*1000),expected)
  }
})
test('公司库禁止以演示参数绕过验证，绑定、一次性时间步与加密存储跨重启保留',t=>{
  const f=fixture(t)
  assert.throws(()=>companyServer(f.app,{demo:true}))
  assert.throws(()=>companyServer(f.app))
  const m=f.engine()
  assert.throws(()=>m.begin(f.employee()),{status:403})
  const activation=f.app.issueFactor('ops')
  const first=m.begin(f.employee())
  const pair=m.finish({challenge:first.challenge,code:activation})
  assert.throws(()=>m.finish({challenge:first.challenge,code:activation}),{status:401})
  const code=phone(pair.secret,f.now())
  const answer=m.finish({challenge:pair.challenge,code})
  assert.equal(answer.person.role,'ops')
  assert.throws(()=>m.finish({challenge:pair.challenge,code}),{status:401})
  assert.throws(()=>f.app.issueFactor('ops'),{status:409})
  const view=f.app.view('admin')
  assert.equal(view.staff.find(r=>r.username==='ops').factor,'bound')
  for(const secret of [activation,pair.secret,first.challenge,pair.challenge]){
    assert.equal(JSON.stringify(view).includes(secret),false)
    assert.equal(readFileSync(f.path).includes(secret),false)
  }
  const app=f.restart()
  assert.throws(()=>app.startFactors(randomBytes(32),f.now))
  const again=f.engine(),login=again.begin(f.employee())
  assert.equal(login.step,'verify')
  assert.equal('secret' in login,false)
  assert.throws(()=>again.finish({challenge:login.challenge,code}),{status:400})
  f.advance(30000)
  const person=again.finish({challenge:login.challenge,code:phone(pair.secret,f.now())}).person
  assert.equal(person.role,'ops')
  const stale=again.begin(person)
  app.issueFactor('ops',true)
  assert.throws(()=>app.view(person),{status:401})
  assert.throws(()=>again.finish({challenge:stale.challenge,code}),{status:401})
  assert.equal(again.begin(f.employee()).step,'activate')
})
test('激活及动态验证失败跨挑战和重启限速，超时、旧激活码、账号停用均失效',t=>{
  const f=fixture(t),m=f.engine(),activation=f.app.issueFactor('ops')
  const expired=m.begin(f.employee())
  f.advance(180001)
  assert.throws(()=>m.finish({challenge:expired.challenge,code:activation}),{status:401})
  const pending=m.begin(f.employee())
  const fresh=f.app.issueFactor('ops')
  assert.throws(()=>m.finish({challenge:pending.challenge,code:activation}),{status:401})
  for(let i=0;i<5;i++){
    const {challenge}=m.begin(f.employee())
    assert.throws(()=>m.finish({challenge,code:activation}),{status:400})
  }
  const app=f.restart(),e=f.engine()
  assert.throws(()=>e.finish({challenge:e.begin(f.employee()).challenge,code:fresh}),{status:429})
  f.advance(300001)
  const pair=e.finish({challenge:e.begin(f.employee()).challenge,code:fresh})
  app.perform('admin','staff',{...f.employee(),enabled:false})
  assert.throws(()=>e.finish({challenge:pair.challenge,code:phone(pair.secret,f.now())}),{status:401})
  app.issueFactor('finance')
  f.advance(86400001)
  assert.throws(()=>e.begin(app.login('finance',f.password.finance,true)),{status:403})
})
test('运维命令独立签发激活文件，拒绝覆盖，灾备重新开通后全部需重新绑定',async t=>{
  const f=fixture(t),{root,key}=f
  const master=join(root,'mfa.key'),activation=join(root,'first.txt'),pass=join(root,'phrase'),pem=join(root,'key.pem')
  const passphrase=randomUUID()
  writeFileSync(pass,passphrase,{mode:0o600})
  writeFileSync(pem,key.export({type:'pkcs8',format:'pem',cipher:'aes-256-cbc',passphrase}),{mode:0o600})
  await operate(['mfa-key','--out',master])
  assert.equal(readFileSync(master).length,32)
  await assert.rejects(operate(['mfa-key','--out',master]))
  const outside=mkdtempSync(join(realpathSync(tmpdir()),'office-enroll-'))
  const out=join(outside,'account.txt')
  try{
    const args=['enroll','--data',root,'--key',pem,'--pass-file',pass,'--user','ops','--out']
    await assert.rejects(operate([...args,activation]))
    const response=await operate([...args,out])
    const value=readFileSync(out,'utf8')
    assert.equal(JSON.stringify(response).includes(value),false)
    await assert.rejects(operate([...args,out]))
    const m=f.app.startFactors(readFileSync(master),Date.now)
    const pair=m.finish({challenge:m.begin(f.employee()).challenge,code:value})
    m.finish({challenge:pair.challenge,code:phone(pair.secret)})
    f.app.provision([{username:'admin',role:'admin',name:'恢复管理员',allSchools:true,schoolCodes:[],password:randomUUID()}],true,true)
    assert.ok(f.app.view('admin',true).me.mustChange)
    assert.throws(()=>f.employee(),{status:401})
    f.app.startFactors(randomBytes(32),Date.now)
  }finally{
    assert.equal(dirname(outside),realpathSync(tmpdir()))
    assert.match(basename(outside),/^office-enroll-[a-zA-Z0-9]+$/)
    rmSync(outside,{recursive:true})
  }
})
