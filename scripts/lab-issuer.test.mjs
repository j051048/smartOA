import test from 'node:test'
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {copyFileSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {labIssuer} from './lab-issuer.mjs'
import {baseline,deliveryFixture} from './school-delivery-fixture.mjs'
import {issue} from './school-issue.mjs'
import {receive} from './school-intake.mjs'
import {digest,encode,parseDispatch} from './delivery-format.mjs'
import {trust} from './school-release.mjs'

const school='schooltest'
test('演练发行库独立签发、安装、回执、升级及失败取消，保持同一份月度授权',async t=>{
  const f=await deliveryFixture(school,t)
  const dir=join(f.dir,'lab'),file=name=>join(dir,name)
  const run=(cmd,...args)=>labIssuer([cmd,'--dir',dir,...args])
  await assert.rejects(labIssuer(['init','--dir',resolve('.')]),/工程之外/)
  const state=await run('init')
  assert.notEqual(state.keys.license,state.keys.release)
  await assert.rejects(run('init'),/空目录/)
  const publicKey=trust(file('license.pub'))
  const site={p:{school},path:(...parts)=>join(f.dir,school,...parts)}
  mkdirSync(site.path('trust'),{recursive:true})
  for(const pub of ['release.pub','license.pub'])copyFileSync(file(pub),site.path('trust',pub))
  const verify=file('verify.json'),base=JSON.parse(baseline)
  async function pack(n){
    const version=()=>({clean:true,commit:String(n).padStart(40,'a'),release:base.release,
      baseline:digest(baseline.replaceAll('\r\n','\n')),schema:base.database.version})
    const target=await issue(['--root',file('catalog'),'--school',school,'--private',file('release.pem'),
      '--public',file('release.pub'),'--sequence',String(n),...(n===1?['--with-mysql']:[])],{run:f.run,version})
    const dispatch=()=>run(n===1?'install':'upgrade','--verify',verify)
    writeFileSync(verify,encode({...target,sequence:n+1}))
    await assert.rejects(dispatch(),/签发结果不符/)
    writeFileSync(verify,encode(target))
    const row=await dispatch()
    assert.equal(statSync(file(n+'.tar')).size,row.size)
    await assert.rejects(dispatch(),/勿覆盖/)
    const bytes=readFileSync(file(n+'.handoff.json'))
    const sha256=readFileSync(file(n+'.sha256'),'utf8').trim()
    const d=parseDispatch(bytes,{school,sha256,publicKey})
    assert.equal(d.mode,'docker')
    const received=await receive(site,{action:d.action,archive:file(n+'.tar'),sha256,apply:false})
    assert.deepEqual(received.target,d.target)
    assert.equal(!!received.mysql,n===1)
    assert.equal(d.license,readFileSync(file(n+'.license.json'),'utf8'))
    assert.equal(d.schoolName,'隔离验收学校')
    return {d,sha256}
  }
  async function accept({d,sha256},backup=''){
    const time=new Date().toISOString(),receipt=file(d.target.sequence+'.acceptance.json')
    const raw=encode({format:'campus-acceptance-v1',schoolCode:school,month:d.month,serial:d.serial,
      acceptedAt:time,licenseImported:true,onboardingReady:true,versionVerified:true,
      deployment:{format:'campus-deployment-v1',dispatchId:d.id,sha256,action:d.action,
        target:d.target,mode:d.mode,backup,deployedAt:time}})
    writeFileSync(receipt,raw)
    const register=hash=>run('accept','--receipt',receipt,'--sha256',hash)
    await assert.rejects(register('0'.repeat(64)),/摘要/)
    assert.equal((await register(digest(raw))).state,'accepted')
  }
  const install=await pack(1)
  await assert.rejects(run('cancel','--sequence','1'),/升级单/)
  await accept(install)
  const upgrade=await pack(2)
  assert.equal(upgrade.d.serial,install.d.serial)
  await accept(upgrade,f.okBackup.id)
  await pack(3)
  assert.equal((await run('cancel','--sequence','3')).state,'cancelled')
  const status=await run('status')
  assert.equal(status.acceptedSequence,2)
  assert.equal(status.dispatches[1].backup,f.okBackup.id)
  assert.deepEqual(status.dispatches.map(d=>d.state),['cancelled','accepted','accepted'])
})
