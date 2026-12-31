#!/usr/bin/env node
// Disposable school only. All issuer communication is through the standard handoff and receipt.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {schoolGateway} from './container-journey.mjs'
import {verifySchoolJourney} from './school-journey.mjs'
import {checkSettings,installationOptions} from './school-install.mjs'
import {currentBuild} from './school-restore-drill.mjs'
import {external,read,trust} from './school-release.mjs'
import {acceptSchool} from './school-acceptance.mjs'
import {checkDeployment,encode,parseDispatch} from './delivery-format.mjs'
import {compareVersions} from './version-check.mjs'

import {labContext} from './lab-context.mjs'
const {school}=labContext()
const name='隔离验收学校',license='admin/commercial/license'
const fresh={mode:0o600,flag:'wx'}
const usage='node scripts/lab-journey.mjs start|upgrade|verify --site /srv/smartoa/schooltest --confirm schooltest [--ui]\n'+
  '仅隔离验收学校。start 和 upgrade 须加 --out 新回执路径。verify 可加 --port 本机同版本恢复站点端口。'

async function json(call,path){
  const res=await call(path)
  assert.equal(res.status,200)
  assert.ok(res.headers['content-type']?.includes('application/json'))
  return JSON.parse(res.body)
}

// Never issue a grant to repair lost data on upgrade or restore. Require the imported serial first.
export function deliveryFixture({action,call,delivery,dispatch,saveReceipt}){
  const start=action==='start'
  return {
    async checkIdentity(api){
      const profile=await api('root',license)
      assert.ok(profile.configured&&profile.schoolName===name&&profile.schoolCode===school)
      assert.equal(profile.currentMonth,dispatch.month)
      assert.equal(profile.grants.length,start?0:1)
      if(!start)assert.ok(profile.active&&profile.grants[0].serial===dispatch.serial&&profile.grants[0].importedAt)
    },
    async verifyDelivery({api,finishTransfer,step}){
      step('school license and delivery receipt')
      if(start)await finishTransfer()
      let imports=0
      const result=await acceptSchool({...delivery,school,confirm:school,apply:true,api:async(path,data)=>{
        if(path==='version.json')return json(call,'/version.json')
        if(path===license+'/import')assert.ok(start&&++imports===1)
        return api(path==='status'?null:'root',path,data)
      }})
      assert.equal(imports,start?1:0)
      assert.equal(result.result,'accepted')
      const {month,grants}=await api('root',license)
      const account=await api('root','admin/commercial')
      assert.equal(grants.length,1)
      assert.ok(account.licensed&&account.managed&&account.version===1)
      assert.equal(account.totals.available,String(grants[0].amount))
      if(action!=='verify')saveReceipt(result.receipt)
      return {month,points:[month,account.version,account.history,account.totals,grants]}
    }
  }
}

export async function labJourney([action,...args],step=()=>{}){
  const {values:v,tokens}=parseArgs({args,tokens:true,options:{site:{type:'string'},confirm:{type:'string'},
    port:{type:'string'},ui:{type:'boolean'},out:{type:'string'}}})
  assert.ok(['start','upgrade','verify'].includes(action)&&v.confirm==='schooltest'&&tokens.length===Object.keys(v).length)
  const start=action==='start',verify=action==='verify'
  assert.ok(verify?v.out===undefined&&(!v.port||/^[1-9]\d{3,4}$/.test(v.port)):v.out&&v.port===undefined)
  const out=verify?null:external(v.out)
  if(out)assert.ok(!existsSync(out)&&lstatSync(dirname(out)).isDirectory())
  const o=installationOptions(['check','--plan',join(v.site,'site.json')])
  assert.ok(o.p.school===school&&o.p.admin==='school_admin'&&o.p.mode==='compose')
  const path=o.path,lab=path('lab'),baseline=path('lab','baseline.json'),secrets=path('lab','accounts.json')
  if(start)assert.ok(!existsSync(lab))
  else if(process.platform!=='win32')assert.equal((lstatSync(lab).mode|lstatSync(secrets).mode)&0o077,0)
  step('verify release and deployment')
  const {target}=await currentBuild(o)
  const state=JSON.parse(read(path('live','state.json'),16384))
  const sha256=state.dispatch??o.p.sha256,install=sha256===o.p.sha256
  assert.match(sha256,/^[a-f0-9]{64}$/)
  assert.ok(verify||install===start&&state.dispatch===sha256)
  const delivery={sha256,publicKey:trust(path('trust','license.pub')),
    handoff:read(path(install?'incoming':'update-'+sha256,'handoff.json'),32768),
    proof:JSON.parse(read(path('receipts',install?'deployment.json':'upgrade-'+sha256+'.json'),16384))}
  const dispatch=parseDispatch(delivery.handoff,{school,...delivery})
  checkDeployment(delivery.proof,dispatch,sha256)
  assert.ok(dispatch.schoolName===name&&dispatch.mode==='docker'&&dispatch.action===(install?'install':'upgrade'))
  assert.ok(Object.entries(dispatch.target).every(([k,value])=>target[k]===value))
  step('verify local school gateway')
  const gateway=await schoolGateway(Number(v.port??o.p.port),step,v.ui)
  const status=await json(gateway.call,'/api/v1/status')
  assert.ok(status.mode==='school'&&status.status==='ok'&&status.rulesReady===!start)
  assert.deepEqual(compareVersions(status,await json(gateway.call,'/version.json')),
    {version:target.release,revision:target.revision})
  let receipt
  const fixture=deliveryFixture({action,call:gateway.call,delivery,dispatch,saveReceipt:bytes=>{receipt=bytes}})
  if(start){
    step('check private install configuration and spreadsheet dependency')
    checkSettings(o)
    const jobs=read(path('config','jobs.env'),65536).toString()
    assert.ok(jobs.split(/\r?\n/).includes("CAMPUS_SCHOOL_NAME='"+name+"'"))
    fixture.initialPassword=jobs.match(/^CAMPUS_SCHOOL_INITIAL_PASSWORD=(Ax7![0-9a-f]{36})$/m)?.[1]
    assert.ok(fixture.initialPassword)
    execFileSync(process.platform==='win32'?'python':'python3',['-B','-c','import openpyxl'],{stdio:'ignore',timeout:15000})
    mkdirSync(lab,{mode:0o700})
    writeFileSync(secrets,encode({admin:randomBytes(24).toString('hex'),staff:randomBytes(32).toString('hex')}),fresh)
  }
  const {admin,staff}=JSON.parse(read(secrets,1024))
  assert.match(admin,/^[a-f0-9]{48}$/)
  assert.match(staff,/^[a-f0-9]{64}$/)
  const expected=start?undefined:JSON.parse(read(baseline,16384))
  if(!start)assert.ok(expected?.id&&expected.previous&&expected.pointsMonth===dispatch.month&&expected.digest&&expected.archive)
  const result=await verifySchoolJourney({...gateway,admin,staff,expected,fixture})
  if(start)writeFileSync(baseline,encode(result),fresh)
  else assert.deepEqual(result,expected)
  if(out)writeFileSync(out,receipt,fresh)
  return {action,school,sequence:target.sequence,revision:target.revision,digest:result.digest,manifest:result.archive.manifest,
    bytes:result.bytes,accepted:!!out,browser:!!v.ui}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  let phase='arguments'
  if(process.argv.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(await labJourney(process.argv.slice(2),stage=>{phase=stage})))}
  catch(error){
    const line=error.stack?.match(/[\w-]+\.mjs:\d+/)?.[0]??''
    console.error('隔离学校演练未通过',phase,line)
    process.exitCode=1
  }
}
