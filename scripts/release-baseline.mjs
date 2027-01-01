// Version metadata for source checkouts, CI and the immutable Windows pilot archive.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {VERSION} from './version-check.mjs'
import {scripts,expected,columns} from './school-migrate.mjs'

const root=fileURLToPath(new URL('..',import.meta.url))
const file='version-baseline.json'
const read=name=>readFileSync(join(root,name),'utf8').replaceAll('\r\n','\n')
const json=name=>JSON.parse(read(name))
const sha=text=>createHash('sha256').update(text).digest('hex')
export function assemble(){
  const release=json('apps/web/package.json').version
  assert.match(release,VERSION)
  for(const app of ['web','miniapp']){
    const lock=json('apps/'+app+'/package-lock.json')
    for(const v of [lock.version,lock.packages[''].version,json('apps/'+app+'/package.json').version])
      assert.equal(v,release,'Client version drift in '+app)
  }
  const mini=json('apps/miniapp/src/manifest.json')
  assert.equal(mini.versionName,release.split('-')[0])
  const pom=read('apps/api/pom.xml')
  assert.equal(pom.match(/<artifactId>campus-api<\/artifactId>\s*<version>([^<]+)/)?.[1],release)
  const openapi='contracts/campus-api.openapi.json',spec=json(openapi)
  const sql=scripts(),version=sql.length,objects=Array.from(expected(sql,version).values())
  const locks=['apps/api/pom.xml','apps/web/package-lock.json','apps/miniapp/package-lock.json',
    'services/paddle_ocr/requirements.lock','services/risk/requirements-ocr-win.lock',
    'services/paddle_ocr/model_manifest.json','deploy/Dockerfile.api','deploy/Dockerfile.web',
    'deploy/Dockerfile.migrate','deploy/Dockerfile.backup']
  return {release,miniVersionCode:mini.versionCode,api:{version:spec.info.version,paths:Object.keys(spec.paths).length,
    sha256:sha(read(openapi))},
    database:{version,tables:objects.filter(t=>t==='InnoDB').length,views:objects.filter(t=>t==='VIEW').length,
      columns:columns(sql,version).size,historyTable:'campus_schema_history',
      migrations:Object.fromEntries(sql.map(({name,sha})=>[name,sha]))},
    inputs:Object.fromEntries(locks.map(path=>[path,sha(read(path))]))}
}
export function checkBaseline(saved=json(file)){
  const current=assemble()
  assert.deepEqual(current,saved,'RC version, API, SQL or build inputs changed. Review before recording a new baseline.')
  return {release:current.release,schema:current.database.version,api:current.api.version,baseline:sha(read(file))}
}
export function sourceVersion(){
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true}).trim()
  const clean=!git('status','--porcelain','--untracked-files=all')
  return {...checkBaseline(),commit:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}'),clean}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const flag=process.argv[2]
  assert.ok([undefined,'--record','--clean'].includes(flag) && process.argv.length<=3)
  if(flag==='--record')writeFileSync(join(root,file),JSON.stringify(assemble(),null,2)+'\n')
  const proof=sourceVersion()
  if(flag==='--clean')assert.ok(proof.clean,'Use a clean checkout to issue a release candidate')
  console.log(JSON.stringify(proof))
}
