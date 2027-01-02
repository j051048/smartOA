#!/usr/bin/env node
// Offline source inventory. Never resolve external project references, follow symlinks or read .local.
import {execFileSync} from 'node:child_process'
import {existsSync,readFileSync,readdirSync,writeFileSync,lstatSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {posix,resolve} from 'node:path'
import {checkBaseline} from './release-baseline.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const read=f=>readFileSync(resolve(root,f),'utf8').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
const index='DOCUMENTS.md'
const ignore=/^(?:\.git|\.local|\.secrets|\.venv|\.idea|\.vscode|node_modules|dist|target|__pycache__|\.pytest_cache|\.vite|\.test-artifacts)$/
function* files(dir=''){
  for(const f of readdirSync(resolve(root,dir),{withFileTypes:true})){
    if(ignore.test(f.name)||f.isSymbolicLink())continue
    const path=posix.join(dir,f.name)
    if(f.isDirectory())yield* files(path)
    if(f.isFile())yield path
  }
}
function checkout(){
  if(!existsSync(resolve(root,'.git')))return [...files()]
  const names=execFileSync('git',['ls-files','-co','--exclude-standard','-z'],{cwd:root,maxBuffer:16*1024*1024}).toString().split('\0')
  return names.filter(f=>f&&!f.split('/').some(x=>ignore.test(x))&&lstatSync(resolve(root,f),{throwIfNoEntry:false})?.isFile())
}
const sections=[
  ['接手源码与操作教程',/^(README|source-handoff|guide-.*|customer-demo|正式生产环境部署说明指南)$/],
  ['首校交付与升级',/^(linux-.*|company-school-package|commercial-delivery|school-install|school-host-check|school-release|school-onboarding|school-deployment|container-deployment|coolify|schema-migrations|pilot-deployment)$/],
  ['维护、备份和访问控制',/^(school-operations|school-remote|runtime-health|maintenance|backup|account-security|archive-storage|device-rehearsal|mini-device)$/],
  ['公司运营、授权和计费',/^(company-.*|commercial|statement|admin-console)$/],
  ['财务、采购与审批',/^(staff-import|approval-center|archive-evidence|budgets|claim-drafts|finance-.*|joint-review|material-previews|payments|purchases|travel|voucher-review|web-review)$/],
  ['智能审核、模型和积分',/^(agents|ai-gateway|model-.*|sentence-fill|contract-review|risk-center)$/],
  ['校园日常业务与双端接口',/.*/]
]
const names=new Set(checkout())
const baseline=JSON.parse(read('version-baseline.json'))
const existing=[...names].filter(f=>/\.md$/i.test(f)&&f!==index).sort()
const firstParty=existing.filter(f=>!f.startsWith('vendor/'))
const pilotGuide='output/公司网关Coolify/个人Coolify服务器-AI全场景试跑与Tailscale教程.md'
const currentRc=baseline.release.match(/-rc\.(\d+(?:\.\d+)*)$/)?.[1]
const releaseGuide=currentRc ? `contracts/rc${currentRc}-delivery.md` : null
const history=f=>f!==pilotGuide&&f!==releaseGuide&&/^(output[s]?\/|contracts\/(?:rc\d+(?:\.\d+)*-delivery|performance)\.md$)/.test(f)
function group(f){
  if(f===releaseGuide)return '首校交付与升级'
  if(f===pilotGuide)return '公司运营、授权和计费'
  if(f.startsWith('vendor/'))return '上游与参考代码'
  if(history(f))return /验收记录\.md$/.test(f)?'历次验收证据':'阶段评审、历史基线与参考资料'
  if(/^(apps|services|qa|infra)\//.test(f))return '开发和测试工具'
  return sections.find(([,pattern])=>pattern.test(posix.basename(f,'.md')))[0]
}
const groups=new Map([...sections.map(([name])=>name),'开发和测试工具','历次验收证据','阶段评审、历史基线与参考资料','上游与参考代码'].map(k=>[k,[]]))
for(const f of existing)groups.get(group(f)).push(f)
const slug=s=>s.trim().toLowerCase().replace(/<[^>]*>/g,'').replace(/[^\p{L}\p{M}\p{N}_ -]/gu,'').replaceAll(' ','-')
const unfence=s=>s.replace(/^(?:```|~~~)[\s\S]*?^(?:```|~~~).*$/gm,s=>s.replace(/[^\n]/g,''))
function inspect(){
  const failures=[],archive=new Map(),dirs=new Set(['.']),texts=new Map()
  for(const f of names)for(let d=posix.dirname(f);d!=='.';d=posix.dirname(d))dirs.add(d)
  let links=0
  for(const f of firstParty)texts.set(f,unfence(read(f)))
  for(const [file,doc] of texts){
    function problem(n,target,reason){
      if(history(file)){archive.set(file,(archive.get(file)??0)+1);return}
      failures.push(file+':'+n+' '+reason+' '+target)
    }
    for(const [i,line] of doc.split('\n').entries()){
      for(const [,url] of line.matchAll(/(?:\]\(|^\s*\[[^\]]+\]:\s*)(<?[^\s)>]+>?)/g)){
        if(/^(?:https?:|mailto:|tel:)/i.test(url))continue
        links++
        let plain
        try{plain=decodeURIComponent(url.replace(/^<|>$/g,''))}
        catch{problem(i+1,url,'invalid URL encoding');continue}
        const [name,anchor]=plain.split('#'), path=name.split('?')[0]
        const dest=path?posix.join(posix.dirname(file),path).replace(/\/$/,''):file
        if(dest===index)continue
        if(!names.has(dest)&&!dirs.has(dest)){problem(i+1,url,'missing source link (case-sensitive)');continue}
        if(anchor&&texts.has(dest)){
          const anchors=[...texts.get(dest).matchAll(/^#{1,6}\s+(.+)$/gm)].map(m=>slug(m[1]))
          if(!anchors.includes(anchor)&&!texts.get(dest).includes('id="'+anchor+'"'))problem(i+1,url,'missing heading')
        }
      }
    }
  }
  const db=baseline.database
  try{checkBaseline(baseline)}catch{failures.push('Version, build input, OpenAPI or migration drift. Inspect scripts/release-baseline.mjs.')}
  const expected=[baseline.release,baseline.api.version,baseline.api.paths+' 条路径',String(db.version).padStart(3,'0'),
    db.tables+' 张业务表',db.views+' 个视图',db.columns+' 个业务列']
  for(const f of ['contracts/source-handoff.md','contracts/linux-delivery.md','contracts/company-school-package.md'])if(!names.has(f))failures.push('Index link missing: '+f)
  for(const f of ['README.md','infra/README.md']){
    const missing=expected.slice(f.startsWith('infra/')?3:0).filter(e=>!texts.get(f)?.includes(e))
    if(missing.length)failures.push(f+' missing baseline values '+missing.join(', '))
  }
  return {texts,failures,archive,links}
}
function render({texts,archive}){
  const db=baseline.database
  const lines=['# 知行校园源码文档总览','',
    '新成员先读[源码交接与首次启动](contracts/source-handoff.md)。新校安装看[Linux 交付](contracts/linux-delivery.md)，公司端签约与出包看[学校专属交付包](contracts/company-school-package.md)。','',
    '私人服务器联调从[四场景 SSH 试跑](contracts/company-coolify.md)开始。公司员工登录、设备审批和切换回退见[正式生产环境部署说明指南](正式生产环境部署说明指南.md)。本机验证与现场待验项见[联调包验收记录](output/公司网关Coolify/验收记录.md)。','',
    '应用 '+baseline.release+'，接口 '+baseline.api.version+'（'+baseline.api.paths+' 条路径），学校数据库 '+String(db.version).padStart(3,'0')+'（'+db.tables+' 张业务表、'+db.views+' 个视图、'+db.columns+' 个业务列）。[版本基线](version-baseline.json)与[接口定义](contracts/campus-api.openapi.json)可直接比对。','',
    '收录 '+firstParty.filter(f=>!history(f)).length+' 份现行项目文档、'+firstParty.filter(history).length+' 份历史与参考资料、'+(existing.length-firstParty.length)+' 份上游说明，另含本索引。路线与命令以现行文档为准。历史报告中的路径、旧版本号与当次测试数量按原样留存。','',
    '在源码根目录运行 `node scripts/markdown-audit.mjs` 复核。增删文档或修改标题后先用 `node scripts/markdown-audit.mjs --write` 更新本页，再检查差异。工具核对仓库本地链接、标题、迁移清单、锁文件及版本摘要，外链和第三方文档正文不参与。','']
  for(const [name,list] of groups){
    if(!list.length)continue
    lines.push('## '+name,'')
    if(name==='阶段评审、历史基线与参考资料')lines.push('早期规划标出的功能状态、个人电脑附件路径和外部项目链接仅供追溯。Nexus 复用来源见[本仓库说明](vendor/nexus/README.md)，当前业务按上方对应模块核实。','')
    if(name==='上游与参考代码')lines.push('上游文件保持原版，开发和部署使用本项目脚本。','')
    if(name==='历次验收证据')lines.push('仅代表各次验证所用的版本和环境。缺少本地日志或构建目录时按源码交接手册重新验收。','')
    for(const f of list){
      const title=(texts.get(f)?.match(/^#\s+(.+)$/m)?.[1]??posix.basename(f)).replace(/[\[\]]/g,'')
      const label=f.startsWith('vendor/')?f:history(f)?(f.endsWith('/验收记录.md')?posix.basename(posix.dirname(f)):posix.basename(f,'.md')):title
      lines.push('- ['+label+']('+f.replaceAll(' ','%20').replaceAll('(','%28').replaceAll(')','%29')+')'+(archive.has(f)?'　含 '+archive.get(f)+' 处交接包外的原始引用':''))
    }
    lines.push('')
  }
  return lines.join('\n')
}
if(process.argv.slice(2).some(a=>a!=='--write'))throw new Error('node scripts/markdown-audit.mjs [--write]')
const result=inspect(),output=render(result)
if(process.argv.includes('--write'))writeFileSync(resolve(root,index),output)
if(!existsSync(resolve(root,index))||read(index)!==output)result.failures.push('DOCUMENTS.md needs regeneration (--write)')
console.log('Project Markdown:',firstParty.length+1,'including index. Vendor:',existing.length-firstParty.length,'Local links:',result.links,'Historical files with external references:',result.archive.size)
for(const error of result.failures)console.error(error)
if(result.failures.length)process.exitCode=1
