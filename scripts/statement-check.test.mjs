import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash,generateKeyPairSync} from 'node:crypto'
import {mkdtempSync,writeFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {reconcileStatement} from './statement-check.mjs'
import {planGrant,creditGrant,issueLicense} from './school-license.mjs'

const {publicKey,privateKey}=generateKeyPairSync('ed25519')
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const encode=s=>Buffer.from(JSON.stringify(s))
const summary=s=>reconcileStatement(encode(s),{publicKey,sha256:sha(encode(s))})
function month(){
  const schoolCode='school01',month='2026-12'
  const g=planGrant({schoolCode,month,contract:'合同 123',plan:'学校年度套餐',priceVersion:'S2026',amount:100,
    inputPrice:5,outputPrice:15,guide:7,receipt:3,invoice:2,contractPrice:4})
  const order=creditGrant(g,{schoolCode,month,serial:g.serial,orderNo:'T123',amount:15,amountCents:4200},'P123')
  const p={version:1,action:'plan',amount:100,base:100,extra:0,inputPrice:5,outputPrice:15,
    guide:7,invoice:2,receipt:3,contract:4,serial:g.serial,signedFile:issueLicense(g,privateKey)}
  const q={...p,version:2,action:'add',amount:15,extra:15,serial:order.serial,signedFile:issueLicense(order,privateKey)}
  const a={source:'agent',id:'9007199254740997',service:'guide',version:1,state:'success',inputTokens:0,outputTokens:0,settled:'7'}
  const b={...a,source:'model',service:'voucher',version:2,inputTokens:137,outputTokens:11,settled:'0.00085'}
  const c={...a,id:'9007199254740998',state:'released',version:2,settled:'0'}
  const totals={calls:3,success:2,running:0,released:1,inputTokens:137,outputTokens:11,settled:'7.00085',reserved:'0',
    available:'107.99915',overage:'0',agentPoints:'7',modelPoints:'0.00085'}
  return {format:1,schoolCode,month,version:2,licensed:true,frozenAt:'2026-12-31T16:00:00Z',plans:[p,q],events:[a,b,c],totals}
}

test('sealed bytes, trusted school, prior month and external original are all verified',()=>{
  const s=month(),bytes=encode(s)
  const options={school:s.schoolCode,month:s.month,publicKey,reference:bytes}
  assert.deepEqual(reconcileStatement(bytes,options).totals,s.totals)
  assert.throws(()=>reconcileStatement(bytes,{}),/独立留存/)
  assert.throws(()=>reconcileStatement(bytes,{...options,school:'another'}),/学校/)
  assert.throws(()=>reconcileStatement(bytes,{...options,month:'2026-11'}),/账期/)
  assert.throws(()=>reconcileStatement(bytes,{...options,publicKey:null}),/公钥/)
  assert.throws(()=>reconcileStatement(bytes,{...options,publicKey:generateKeyPairSync('ed25519').publicKey}),/签名/)
  assert.throws(()=>reconcileStatement(Buffer.concat([bytes,Buffer.of(10)]),options),/原件/)
  assert.throws(()=>reconcileStatement(bytes,{...options,sha256:'0'.repeat(64)}),/摘要/)
  assert.throws(()=>summary({...s,frozenAt:'2026-12-31T15:59:59Z'}),/日期/)
})

test('recalculates line items, rates, signed orders and totals even when a new local digest is supplied',()=>{
  const s=month()
  assert.ok(summary(s).matched)
  for(const change of [
    x=>x.events.push(x.events[0]),x=>x.events[1].inputTokens++,x=>x.events[1].version=99,
    x=>x.events[0].settled='6',x=>x.events[2].state='running',x=>x.events[2].settled='1',
    x=>x.events[0].person='unexpected',x=>x.totals.calls++,x=>x.totals.available='107.999149',
    x=>x.plans[1].extra++,x=>x.plans[1].serial='OTHER',x=>x.plans[1].guide++,x=>x.plans[1].signedFile='{}',
    x=>x.plans[0].guide++,x=>x.schoolCode='different',x=>x.month='2026-11',x=>x.licensed=false
  ]){
    const altered=structuredClone(s)
    change(altered)
    assert.throws(()=>summary(altered))
  }
})

test('simulation has no grant, revised prices do not reprice historic events',()=>{
  const s=month()
  s.licensed=false
  for(const p of s.plans)p.signedFile=p.serial=''
  Object.assign(s.plans[1],{action:'plan',guide:9,amount:115,base:115,extra:0})
  assert.deepEqual(summary(s).totals,s.totals)
  s.events[0].version=2
  assert.throws(()=>summary(s),/价格/)
})

test('finance workstation reads public verification material only and returns nonzero on digest drift',()=>{
  const dir=mkdtempSync(join(tmpdir(),'oa-statement-'))
  const key=join(dir,'public.pem'),json=join(dir,'bill.json')
  const cli=fileURLToPath(new URL('./statement-check.mjs',import.meta.url))
  const bytes=encode(month())
  try{
    writeFileSync(key,publicKey.export({type:'spki',format:'pem'}))
    writeFileSync(json,bytes)
    const invoke=digest=>spawnSync(process.execPath,[cli,'--public-key',key,'--file',json,
      '--month=2026-12','--school=school01','--sha256',digest],{encoding:'utf8'})
    const ok=invoke(sha(bytes))
    assert.equal(ok.status,0,ok.stderr)
    assert.equal(JSON.parse(ok.stdout).totals.available,'107.99915')
    assert.doesNotMatch(ok.stdout,/signedFile|T123|P123|payload/)
    const bad=invoke('f'.repeat(64))
    assert.equal(bad.status,1)
    assert.match(bad.stderr,/摘要/)
  }finally{
    unlinkSync(json)
    unlinkSync(key)
    rmdirSync(dir)
  }
})
