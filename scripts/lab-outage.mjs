#!/usr/bin/env node
// One deliberate outage in the disposable Ubuntu lab. Never accept a site, socket or container from argv.
import {existsSync,lstatSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {isDeepStrictEqual as same} from 'node:util'
import {setTimeout as sleep} from 'node:timers/promises'
import {beijingMonth,checkDeployment,digest,parseAcceptance,parseDispatch} from './delivery-format.mjs'
import {installationOptions} from './school-install.mjs'
import {linux} from './school-linux.mjs'
import {currentBuild} from './school-restore-drill.mjs'
import {docker,external,guard,read,Refusal,schoolHealth,trust} from './school-release.mjs'

import {labContext} from './lab-context.mjs'
const {school,project,site,company,port,network,dbHost}=labContext()
const name='隔离验收学校',plan=site+'/site.json'
const origin='http://127.0.0.1:'+port,hex=/^[0-9a-f]{64}$/
const common=['--plan',plan,'--offline','--apply','--confirm',school]
const load=file=>JSON.parse(read(file,16384))
const usage='仅限 SmartOA-Lab2404 本机隔离演练。node scripts/lab-outage.mjs --confirm schooltest'

function engine(){
  guard(lstatSync('/var/run/docker.sock').isSocket()&&
    docker(['context','inspect','--format','{{.Endpoints.docker.Host}}'])==='unix:///var/run/docker.sock'&&
    docker(['info','--format','{{.DockerRootDir}}'])==='/var/lib/docker','需要演练机本地 Docker 引擎')
}

function evidence(o){
  const file=s=>external(join(company,s))
  const marker=load(file('.lab-issuer.json'))
  guard(marker.format==='campus-lab-issuer-v1'&&marker.schoolCode===school&&marker.name===name&&
    marker.month===beijingMonth(new Date()),'请核实隔离演练标记和账期')
  for(const k of ['license','release']){
    const key=read(file(k+'.pub'),16384)
    guard(digest(key)===marker.keys[k]&&key.equals(read(o.path('trust',k+'.pub'),16384)),'演练公钥不匹配')
  }
  const publicKey=trust(o.path('trust','license.pub'))
  const order=n=>{
    const sha256=read(file(n+'.sha256'),128).toString().trim()
    const d=parseDispatch(read(file(n+'.handoff.json'),32768),{school,publicKey,sha256})
    guard(d.target.sequence===n&&d.schoolName===name&&d.mode==='docker'&&d.action==='upgrade','演练交付单不符')
    return {...d.target,sha256,dispatch:d}
  }
  const old=order(2),next=order(3)
  guard(old.schema===next.schema&&old.revision!==next.revision&&old.dispatch.license===next.dispatch.license,
    '仅允许同结构、同授权且构建标识不同的 2 → 3 演练')
  const initial=read(file('1.sha256'),128).toString().trim()
  guard(same(o.p,{format:1,school,admin:'school_admin',mode:'compose',network,
    dbHost,dbPort:3306,port,sha256:initial}),'演练学校安装参数不符')
  const base=load(o.path('lab','baseline.json'))
  guard(base.id&&base.previous&&base.pointsMonth===marker.month&&hex.test(base.digest)&&hex.test(base.archive?.manifest)&&
    lstatSync(o.path('lab','accounts.json')).isFile(),'缺少学校试办基线')
  const proof=checkDeployment(load(o.path('receipts','upgrade-'+old.sha256+'.json')),old.dispatch,old.sha256)
  const receipt=read(file('2.acceptance.json'),16384)
  const accepted=parseAcceptance(receipt,digest(receipt),old.dispatch,old.sha256,proof.deployedAt,new Date())
  guard(same(accepted.deployment,proof)&&!existsSync(o.path('receipts','upgrade-'+next.sha256+'.json'))&&
    !existsSync(file('3.acceptance.json')),'请核实原部署凭据和待演练状态')
  return {old,next,proof,base,receipt:digest(receipt)}
}

// Only return an immutable full ID. The image digest comes from the verified release manifest.
export function webId(run,target,web){
  const id=run(['ps','--no-trunc','--filter','label=com.docker.compose.project='+project,
    '--filter','label=com.docker.compose.service=web','--format','{{.ID}}'])
  guard(hex.test(id)&&/^sha256:[0-9a-f]{64}$/.test(web)&&/^[0-9a-f]{40}$/.test(target.revision),'找不到唯一演练 Web 容器')
  const ref=project+'-web:'+target.revision
  const format='{{.Id}} {{.State.Running}} {{.State.Health.Status}} {{.Image}} {{.Config.Image}} '+
    '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} '+
    '{{json (index .NetworkSettings.Ports "80/tcp")}}'
  const info=run(['inspect','--type','container','--format',format,id])
  const prefix=[id,'true','healthy',web,ref,project,'web',''].join(' ')
  guard(info.startsWith(prefix)&&same(JSON.parse(info.slice(prefix.length)),[{HostIp:'127.0.0.1',HostPort:String(port)}]),
    '演练 Web 项目、服务、镜像、构建或回环端口不匹配')
  return id
}

function checkpoint(state,before,next){
  const {pending,...active}=state
  guard(same(active,before)&&pending?.action==='upgrade'&&pending.target===next.id&&pending.dispatch===next.sha256&&
    pending.completed==='audit'&&!pending.cancel&&/^\d{8}T\d{6}Z-[a-f0-9]{32}$/.test(pending.backup),
    '原指针、升级检查点或备份证据不符，请在演练机核对状态')
  return pending.backup
}

// Dependencies have no live defaults. Tests pass an isolated command recorder.
export async function exercise({old,next,proof,state,deploy,health,run,image,inspectLab}){
  const before=state()
  guard(before.mode==='docker'&&before.school===school&&!before.pending&&before.highest===2&&
    before.current===old.id&&before.dispatch===old.sha256&&before.at===proof.deployedAt&&before.backup===proof.backup,
    '请先完成序号 2 的学校部署和验收')
  async function online(target){
    const live=await health(origin)
    guard(live.revision===target.revision&&live.version===target.release,'API 和 Web 实际运行版本不符')
    return webId(run,target,image(target))
  }
  const previous=await online(old)
  let attempted=false,stopped=false,unavailable=false,failed=false
  try{
    await deploy(['upgrade',...common,'--archive',company+'/3.tar','--sha256',next.sha256],{health:async url=>{
      guard(url===origin&&!attempted,'演练健康检查入口不符')
      checkpoint(state(),before,next)
      inspectLab()
      const id=await online(next)
      guard(id!==previous,'没有切换到新容器')
      attempted=true
      run(['stop',id])
      stopped=run(['inspect','--type','container','--format','{{.Id}} {{.State.Running}}',id])===id+' false'
      try{await health(origin)}catch{unavailable=true}
      // Never let the deliberately interrupted candidate become current, even if the probe unexpectedly succeeds.
      throw new Refusal('演练终止候选版本健康检查')
    }})
  }catch(error){
    if(!attempted)throw error
    failed=error instanceof Refusal&&error.message.includes('停在 health')
  }
  guard(attempted,'未进入演练故障检查')
  const backup=checkpoint(state(),before,next)
  const restored=await deploy(['rollback',...common,'--cancel-upgrade'])
  guard(restored.result==='verified_running'&&restored.cancel&&restored.target.id===old.id&&
    same(state(),{...before,highest:3}),'回退后原交付凭据或版本记录发生变化')
  inspectLab()
  await online(old)
  guard(failed&&stopped&&unavailable,'已恢复原版，但未证实 Web 停止与健康检查失败')
  return {school,from:2,rejected:3,restored:2,backup,revision:old.revision,healthFailure:true,receiptPreserved:true}
}

// After a WSL restart the HTTP socket can be listening before Docker marks
// the original app healthy. Wait only for startup, never retry a failed upgrade.
export async function waitForOriginal(run,revision,pause=sleep){
  const services=['web','api']
  for(let n=0;n<=60;n++){
    const ready=services.map(service=>{
      const data=run(['inspect','--type','container','--format',
        '{{.Config.Image}} {{.State.Running}} {{.State.Health.Status}}',project+'-'+service+'-1'])
      const prefix=project+'-'+service+':'+revision+' true '
      guard(data===prefix+'healthy'||data===prefix+'starting','原版本、容器运行状态或健康状态不符')
      return data===prefix+'healthy'
    })
    if(ready.every(Boolean))return
    if(n<60)await pause(2000)
  }
  throw new Refusal('等待演练原版本启动超时，尚未发起升级')
}

// Run all evidence checks without issuing any upgrade, stop or rollback command.
export async function inspectOutage(args){
  guard(same(args,['--confirm','schooltest'])&&process.platform==='linux'&&process.arch==='x64'&&process.getuid()===0&&
    process.env.WSL_DISTRO_NAME==='SmartOA-Lab2404'&&/microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease','utf8')),usage)
  engine()
  const o=installationOptions(['check','--plan',plan])
  const original=evidence(o)
  const {target}=await currentBuild(o)
  guard(target.id===original.old.id&&target.sequence===2,'在用签名包不是演练版本 2')
  return {o,original}
}

export async function labOutage(args){
  const {o,original}=await inspectOutage(args)
  await waitForOriginal(docker,original.old.revision)
  const result=await exercise({...original,deploy:linux,health:schoolHealth,run:docker,
    state:()=>load(o.path('live','state.json')),
    image:build=>{
      const manifest=read(o.path('live',build.id,'manifest.json'),16384)
      guard(digest(manifest)===build.id,'演练发行清单发生变化')
      return JSON.parse(manifest).images.web
    },
    inspectLab:()=>{
      engine()
      guard(same(evidence(o),original),'演练材料或原签收记录发生变化')
    }})
  const status=await fetch(origin+'/api/v1/status',{redirect:'error',signal:AbortSignal.timeout(8000)})
  guard(status.ok&&(await status.json()).rulesReady===true,'原版本恢复后报账制度未就绪')
  return result
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(await labOutage(process.argv.slice(2))))}
  catch(e){
    const where=e.stack?.match(/(?:lab-outage|school-[a-z-]+|delivery-format|version-check)\.mjs:\d+/g)?.slice(0,3).join(' → ')
    console.error(e instanceof Refusal?e.message:'隔离演练中止，请核对本机材料与安装状态',where??'')
    process.exitCode=1
  }
}
