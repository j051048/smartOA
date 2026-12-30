#!/usr/bin/env node
// Run only on a trusted, clean build worker. No tenant credentials are used during a build.
import {parseArgs} from 'node:util'
import {createPublicKey} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,renameSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join,resolve,isAbsolute} from 'node:path'
import {docker,local,external,guard,inside,release,Refusal,trust} from './school-release.mjs'
import {packMysql,verifyMysql} from './school-mysql-image.mjs'
import {sourceVersion} from './release-baseline.mjs'

const usage='node scripts/school-issue.mjs --root /release/library --school zx01 --sequence 1 --private /vault/release.pem --public /vault/release.pub [--build] [--with-mysql]'
export async function issue(argv,{run=docker,version=sourceVersion}={}){
  const {values:o,tokens}=parseArgs({args:argv,tokens:true,options:{...Object.fromEntries(
    ['root','school','sequence','private','public'].map(k=>[k,{type:'string'}])),build:{type:'boolean'},'with-mysql':{type:'boolean'}}})
  guard(tokens.length===Object.keys(o).length&&o.root&&isAbsolute(o.root)&&
    /^[a-z][a-z0-9_]{2,31}$/.test(o.school||'')&&!['office','pilot','campus_pilot'].includes(o.school)&&
    /^[1-9][0-9]*$/.test(o.sequence)&&Number.isSafeInteger(+o.sequence),'请核对签发参数')
  const base=external(o.root)
  guard(!inside(base,external(o.private))&&!inside(base,external(o.public)),'签名密钥必须与发行库分开')
  const pub=trust(o.public)
  guard(createPublicKey(trust(o.private,true)).equals(pub),'公私钥不匹配')
  const src=await version()
  guard(src.clean&&/^[a-f0-9]{40}$/.test(src.commit),'必须在干净的已提交版本制作镜像')
  local(run)
  const dir=external(join(base,o.school))
  mkdirSync(base,{recursive:true,mode:0o700})
  const stage=mkdtempSync(join(base,'.issue-'))
  if(o.build){
    // Compose evaluates required placeholders even for build. Never use the actual school env.
    const env=join(stage,'build.env')
    writeFileSync(env,['CAMPUS_SCHOOL_CODE='+o.school,'CAMPUS_SCHOOL_DB_HOST=build.invalid',
      'CAMPUS_SCHOOL_DB_USER=build_only','CAMPUS_SCHOOL_DB_PASSWORD=build_only','CAMPUS_DB_NETWORK=build-only'].join('\n')+'\n',{mode:0o600,flag:'wx'})
    try{
      run(['compose','-p','school-'+o.school,'--env-file',env,'-f',
        fileURLToPath(new URL('../deploy/compose.school.yml',import.meta.url)),'--profile','*',
        'build','api','web','migrate','backup'],src.commit)
    }finally{unlinkSync(env)}
  }
  const mysql=external(join(base,'mysql'))
  if(o['with-mysql']){
    if(!existsSync(join(mysql,'mysql.json'))){
      if(o.build)run(['image','pull','--platform','linux/amd64','mysql:8.4'])
      const tmp=join(stage,'mysql')
      await packMysql(tmp,o.private,{run})
      await verifyMysql(tmp,o.public)
      guard(!existsSync(mysql),'已有同名目录，请更换发行库或单独核实')
      renameSync(tmp,mysql)
    }
    await verifyMysql(mysql,o.public)
  }
  mkdirSync(dir,{recursive:true,mode:0o700})
  const bundle=join(stage,'bundle')
  const flags=['--school',o.school,'--bundle',bundle]
  const signed=await release(['pack',...flags,'--private',o.private,'--sequence',o.sequence],{run,version})
  const target=await release(['verify',...flags,'--public',o.public])
  guard(target.id===signed.id&&target.revision===src.commit,'版本或镜像在签发期间发生变化')
  const dest=external(join(dir,target.id))
  guard(!existsSync(dest),'该交付已入库，请勿重复签发')
  // Company can only see a complete, re-verified release, never a partially copied one.
  renameSync(bundle,dest)
  rmdirSync(stage)
  return target
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2)
  if(!args.length||args.includes('--help'))console.log(usage)
  else try{console.log(JSON.stringify(await issue(args)))}
  catch(e){console.error(e instanceof Refusal?e.message:'制作失败，请核对构建环境、独立密钥和发行目录。');process.exitCode=1}
}
