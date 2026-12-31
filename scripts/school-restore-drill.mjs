import {randomBytes} from 'node:crypto'
import {writeFileSync,unlinkSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {join} from 'node:path'
import {read,guard,release,local,imageId,docker} from './school-release.mjs'

export function sameCounts(school,backup,restored){
  // Older schooltest images only reported the single upload's digest after restoration.
  // This one legacy field is supplemental. The encrypted snapshot's SQL hash must still match.
  if(school==='schooltest'&&backup?.uploads===1&&!Object.hasOwn(backup,'original')&&
    typeof restored?.original==='string'&&/^[a-f0-9]{64}$/.test(restored.original)){
    const {original,...counts}=restored
    return isDeepStrictEqual(backup,counts)
  }
  return isDeepStrictEqual(backup,restored)
}

export async function currentBuild(o){
  const school=o.p.school
  const state=JSON.parse(read(o.path('live','state.json'),16384))
  guard(state.mode==='docker'&&school===state.school&&!state.pending&&/^[a-f0-9]{64}$/.test(state.current),'请先完成本校安装或处理未完成的升级')
  const dir=o.path('live',state.current)
  const target=await release(['verify','--school',school,'--bundle',dir,'--public',o.path('trust','release.pub')])
  guard(target.id===state.current,'当前版本与发行签名不符')
  return {dir,target,images:JSON.parse(read(join(dir,'manifest.json'))).images}
}

// Always use a separate, networkless recovery volume. No host target or plaintext DB credentials.
export async function drill(o,{run=docker,apply=false}={}){
  const {dir,target,images}=await currentBuild(o)
  const {school,revision}=target
  const project='school-'+school
  const runtime=o.path('config','runtime.env')
  const env=read(runtime,65536).toString().split(/\r?\n/)
  guard(env.filter(l=>l.startsWith('CAMPUS_SCHOOL_CODE=')).length===1&&env.includes('CAMPUS_SCHOOL_CODE='+school)&&
    !env.some(l=>/^CAMPUS_SCHOOL_RESTORE_ADMIN_PASSWORD=/.test(l)),'请核对备份环境的学校身份')
  if(!apply)return {result:'plan_only',school,revision}
  local(run)
  guard(imageId(run,project+'-backup:'+revision)===images.backup,'当前备份镜像身份不一致')
  const base=['compose','-p',project,'--env-file',runtime]
  const job=(...args)=>JSON.parse(run([...base,'-f',join(dir,'compose.school.yml'),'-f',join(dir,'compose.ca.yml'),
    '--profile','ops','run','--rm','--no-deps','--pull','never','-T','backup',...args],revision))
  const started=Date.now()
  const b=job('backup')
  guard(b.code===school&&/^\d{8}T\d{6}Z-[a-f0-9]{32}$/.test(b.id)&&/^[a-f0-9]{64}$/.test(b.hash)&&
    b.counts&&Object.keys(b.counts).length,'备份摘要或对象清单无效')
  function compare(result,restored=true){
    guard(result.code===school&&result.id===b.id&&result.hash===b.hash&&(!restored||sameCounts(school,b.counts,result.counts)),
      '恢复点、原件或数据清单不一致，禁止切换')
  }
  compare(job('verify',b.id),false)
  const id=randomBytes(12).toString('hex')
  const config=o.path('.recovery-'+id)
  writeFileSync(config,'CAMPUS_RESTORE_ID='+id+'\n',{flag:'wx',mode:0o600})
  try{
    const restore=(...args)=>run([...base,'--env-file',config,'-f',fileURLToPath(new URL('../deploy/compose.restore.yml',import.meta.url)),...args],revision)
    const cfg=JSON.parse(restore('config','--format','json'))
    const service=cfg.services.restore
    guard(service.image===project+'-backup:'+revision&&service.network_mode==='none'&&
      service.environment.CAMPUS_SCHOOL_CODE===school&&service.environment.CAMPUS_SCHOOL_BACKUP_KEY&&
      !Object.keys(service.environment).some(k=>/^CAMPUS_SCHOOL_(DB_|BACKUP_(USER|PASSWORD))/.test(k))&&
      cfg.volumes.snapshots.name===project+'-snapshots'&&cfg.volumes.recovery.name===project+'-recovery-'+id&&
      service.volumes.some(v=>v.source==='snapshots'&&v.target==='/backups'&&v.read_only)&&
      service.volumes.some(v=>v.source==='recovery'&&v.target==='/recovery'),'隔离恢复模板或卷配置不符')
    compare(JSON.parse(restore('run','--rm','--no-deps','--pull','never','-T','restore','restore',b.id)))
    const evidence={result:'isolated_restore_verified',school,revision,backup:b.id,hash:b.hash,
      recoveryVolume:cfg.volumes.recovery.name,elapsedMs:Date.now()-started}
    writeFileSync(o.path('receipts','drill-'+id+'.json'),JSON.stringify(evidence)+'\n',{mode:0o600,flag:'wx'})
    return evidence
  }finally{unlinkSync(config)}
}
