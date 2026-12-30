// Shared only by isolated rehearsals. No customer data or Docker daemon.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,mkdirSync,mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {release} from './school-release.mjs'

export const baseline=readFileSync(new URL('../version-baseline.json',import.meta.url),'utf8')
export const digest=s=>createHash('sha256').update(s).digest('hex')
const sha=seq=>String(seq).padStart(40,'a')
const tag=seq=>sha(seq)
const imageId=ref=>'sha256:'+digest(ref)
const version=seq=>({clean:true,commit:sha(seq),release:JSON.parse(baseline).release,
  schema:JSON.parse(baseline).database.version,baseline:digest(baseline.replaceAll('\r\n','\n'))})

export async function deliveryFixture(school,t){
  const okBackup={code:school,id:'20261201T100000Z-'+'c'.repeat(32),hash:'f'.repeat(64)}
  const dir=mkdtempSync(join(tmpdir(),'campus-delivery-'))
  t?.after(()=>rmSync(dir,{recursive:true,force:true}))
  const priv=join(dir,'sign.pem'),pub=join(dir,'trusted.pem'),root=join(dir,'school')
  const config=join(dir,'secure'),ca=join(dir,'ca.pem')
  mkdirSync(config)
  writeFileSync(join(config,'runtime.env'),'CAMPUS_SCHOOL_CODE='+school+'\n')
  writeFileSync(join(config,'jobs.env'),'CAMPUS_SCHOOL_MIGRATION_USER=test\n')
  writeFileSync(ca,'fixture-cert')
  await release(['keys','--private',priv,'--public',pub])
  const calls=[]
  const mock={fail:'',wrong:false,badBackup:false,revision:tag(1)}
  // No subprocess or daemon. Simulate the four image exports and Compose replies, never the signature or pointer operations.
  const run=(a,rev)=>{
    const cmd=a.join(' ')
    calls.push(cmd)
    if(mock.fail&&cmd.endsWith(mock.fail))throw Error('fixture failure')
    if(a[0]==='context')return 'unix:///var/run/docker.sock'
    if(a[0]==='network')return '{}'
    if(a[0]==='image'){
      if(a[1]==='inspect')return 'linux/amd64 '+imageId(a.at(-1))
      if(a[1]==='save')writeFileSync(a[3],'fixture:'+a[4])
      else if(a[1]==='load')assert.ok(readFileSync(a[3],'utf8').startsWith('fixture:school-'))
      else assert.fail(cmd)
      return ''
    }
    if(a[0]==='inspect')return 'sha256:'+a.at(-1)
    assert.equal(a[0],'compose')
    if(cmd.includes(' ps -q '))return digest('school-'+school+'-'+a.at(-1)+':'+rev)
    if(cmd.endsWith('config --format json')){
      const env={CAMPUS_SCHOOL_DB_TLS:'VERIFY_IDENTITY',CAMPUS_SCHOOL_CODE:mock.wrong?'another':school}
      for(const field of ['DB_ADMIN_USER','DB_ADMIN_PASSWORD','DB_HOST','DB_USER','DB_PASSWORD','MIGRATION_USER',
        'MIGRATION_PASSWORD','NAME','ADMIN','ADMIN_NAME','INITIAL_PASSWORD','BACKUP_USER','BACKUP_PASSWORD','BACKUP_KEY'])
        env['CAMPUS_SCHOOL_'+field]='fixture'
      if(mock.name)env.CAMPUS_SCHOOL_NAME=mock.name
      const service=role=>({environment:env,image:'school-'+school+'-'+role+':'+rev})
      if(cmd.includes('compose.license.yml'))env.CAMPUS_LICENSE_PUBLIC_KEY_FILE='/run/secrets/campus-license-public'
      return JSON.stringify({services:{api:service('api'),migrate:service('migrate'),backup:service('backup'),
        web:{...service('web'),ports:[{host_ip:'127.0.0.1',published:'18080'}]},grants:service('migrate'),initialize:service('api')},
        networks:{database:{name:'campus-private'}},volumes:{snapshots:{name:'vol'}},
        secrets:{'school-db-ca':{file:ca},'campus-license-public':{file:mock.license}}})
    }
    if(cmd.endsWith('backup backup'))return JSON.stringify(okBackup)
    if(cmd.includes('backup verify'))return JSON.stringify(mock.badBackup?{...okBackup,hash:'bad'}:okBackup)
    if(cmd.includes(' up '))mock.revision=rev
    return ''
  }
  const health=async()=>({version:JSON.parse(baseline).release,revision:mock.badHealth?'other':mock.revision})
  const pack=async n=>{
    const bundle=join(dir,'bundle'+n)
    await release(['pack','--school',school,'--sequence',String(n),'--private',priv,'--bundle',bundle],{run,version:()=>version(n)})
    return bundle
  }
  const bundle=await pack(1)
  const flags=['--public',pub,'--school',school]
  const execute=['--apply','--confirm',school]
  const apply=(action,b,extra=[],files=true)=>release([action,...flags,'--root',root,...(b?['--bundle',b]:[]),
    ...(files?['--files-only']:['--config',config]),...extra],{run,health})
  const state=()=>JSON.parse(readFileSync(join(root,'state.json')))
  return {dir,root,priv,pub,flags,apply,execute,bundle,pack,state,calls,mock,config,run,health,okBackup}
}
