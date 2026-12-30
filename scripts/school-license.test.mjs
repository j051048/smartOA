import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,randomBytes} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {issueLicense,verifyLicense,planGrant,creditGrant} from './school-license.mjs'

const spec={schoolCode:'zz01',month:'2030-03',plan:'校园标准版',amount:1000,contract:'HT-001',
  priceVersion:'P1',inputPrice:5,outputPrice:15,guide:2,invoice:1,receipt:3,contractPrice:4}
const order=g=>({serial:g.serial,schoolCode:g.schoolCode,month:g.month,orderNo:'CZ-123',amount:200,amountCents:13800})
test('school license binds to the order, key and exact fields',()=>{
  const {publicKey,privateKey}=generateKeyPairSync('ed25519'),g=planGrant(spec)
  const valid=issueLicense(g,privateKey)
  assert.deepEqual(verifyLicense(valid,publicKey),g)
  const changed=JSON.stringify({...JSON.parse(valid),payload:JSON.parse(issueLicense({...g,amount:77},privateKey)).payload})
  assert.throws(()=>verifyLicense(changed,publicKey))
  assert.throws(()=>verifyLicense(valid,generateKeyPairSync('ed25519').publicKey))
  assert.throws(()=>verifyLicense(valid,privateKey))
  for(const invalid of [{amount:1.5},{contractPrice:-1},{amount:0},{extra:1},{month:'2030-13'}])
    assert.throws(()=>planGrant({...spec,...invalid}))
  for(const invalid of [{amountCents:0},{schoolCode:'zx02'},{serial:'L-124'},{month:'2030-02'}])
    assert.throws(()=>creditGrant(g,{...order(g),...invalid},'PAY-001'))
})

test('offline encrypted-key CLI signs a plan and paid order and never overwrites the original',t=>{
  const root=mkdtempSync(join(tmpdir(),'school-issuer-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const path=name=>join(root,name)
  const run=(args,code=0)=>{
    const r=spawnSync(process.execPath,[fileURLToPath(new URL('./school-license.mjs',import.meta.url)),...args],
      {encoding:'utf8',windowsHide:true,timeout:15000})
    assert.equal(r.status,code)
    assert.ok(!r.stdout.includes('PRIVATE KEY')&&!r.stderr.includes('PRIVATE KEY'))
  }
  const key=['--key',path('key'),'--pass-file',path('pass')],pub=['--public',path('pub')]
  writeFileSync(path('pass'),randomBytes(30).toString('hex'),{mode:0o600})
  run(['keygen',...key,...pub])
  assert.match(readFileSync(path('key'),'utf8'),/^-----BEGIN ENCRYPTED PRIVATE KEY-----/)
  writeFileSync(path('spec'),JSON.stringify(spec))
  const args=['sign-plan',...key,'--input',path('spec'),'--out',path('plan')]
  run(args)
  run(args,1)
  const open=name=>verifyLicense(readFileSync(path(name)),readFileSync(path('pub')))
  const plan=open('plan')
  writeFileSync(path('order'),JSON.stringify(order(plan)))
  run(['sign-credit',...key,'--order',path('order'),'--payment','PAY-001','--plan',path('plan'),'--out',path('credit')])
  run(['verify',...pub,'--input',path('credit')])
  assert.equal(open('credit').baseSerial,plan.serial)
  assert.equal(open('credit').amountCents,13800)
})
