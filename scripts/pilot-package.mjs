import {readFileSync,writeFileSync,mkdirSync,copyFileSync,readdirSync,lstatSync,existsSync} from 'node:fs'
import {join,resolve,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

export const root=fileURLToPath(new URL('..',import.meta.url))
export const work=join(root,'.local/verification/release')
export const pilot=join(work,'pilot')
export const runtime={
  java:join(root,'.local/jdk-25.0.5.1+2/bin/java.exe'),
  python:join(root,'.local/venv/Scripts/python.exe'),
  ocr:join(root,'.local/ocr-venv/Scripts/python.exe'),
  models:join(root,'.local/ocr-runtime/official_models'),
}
export function location(name) {
  assert.match(name??'',/^[0-9A-Za-z][0-9A-Za-z_-]{0,39}$/,'Specify a unique local release ID')
  return join(work,'bundles',name)
}
function walk(dir,prefix=''){
  const paths=[]
  for(const name of readdirSync(dir).sort()){
    const key=prefix+name
    const file=join(dir,name),stat=lstatSync(file)
    assert.ok(!stat.isSymbolicLink(),'Unexpected link in release tree')
    if(stat.isDirectory())paths.push(...walk(file,key+'/'))
    else if(stat.isFile())paths.push(key)
    else throw Error('Unsupported release file')
  }
  return paths
}
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex')
const manifest=dir=>Object.fromEntries(walk(dir).filter(n=>n!=='manifest.json').map(n=>[n,sha(join(dir,n))]))
const runtimeHash=()=>Object.fromEntries(['java','python','ocr'].map(k=>[k,sha(runtime[k])]))
export function pack(name){
  const dir=location(name)
  mkdirSync(dirname(dir),{recursive:true})
  mkdirSync(dir) // a release is never overwritten
  function copy(file,dest) {
    assert.ok(!lstatSync(file).isSymbolicLink())
    mkdirSync(dirname(join(dir,dest)),{recursive:true})
    copyFileSync(file,join(dir,dest))
  }
  copy(join(work,'target/campus-api.jar'),'api.jar')
  for(const [source,prefix] of [['apps/web/dist','web'],['apps/miniapp/dist/build/h5','mobile']]){
    const base=join(root,source)
    for(const path of walk(base)){
      if(/(^|\/)\.|\.(?:map|key|pem|sql|ps1|env|bat)$/i.test(path))throw Error('Unexpected client artifact: '+path)
      copy(join(base,path),prefix+'/'+path)
    }
  }
  for(const service of ['risk','paddle_ocr']){
    const folder=join(root,'services',service)
    for(const file of readdirSync(folder))if(file.endsWith('.py')||file==='model_manifest.json')
      copy(join(folder,file),'services/'+service+'/'+file)
  }
  copy(join(root,'contracts/campus-api.openapi.json'),'openapi.json')
  const index={name,created:new Date().toISOString(),platform:process.platform,tools:runtimeHash(),files:manifest(dir)}
  writeFileSync(join(dir,'manifest.json'),JSON.stringify(index,null,2),{flag:'wx'})
  return verify(name)
}
export function verify(name){
  const dir=location(name)
  assert.ok(!lstatSync(dir).isSymbolicLink())
  const index=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'))
  const files=manifest(dir)
  assert.equal(index.name,name)
  assert.equal(index.platform,process.platform)
  assert.deepEqual(index.tools,runtimeHash(),'Runtime changed. Rebuild the release.')
  assert.deepEqual(index.files,files,'Release manifest mismatch. Start aborted.')
  for(const key of ['api.jar','web/index.html','mobile/index.html','services/risk/app.py','services/risk/contract_worker.py',
    'services/paddle_ocr/engine.py','openapi.json'])assert.ok(files[key],'Missing component '+key)
  assert.ok(existsSync(runtime.models),'OCR models missing')
  console.log('PASS local bundle',name,Object.keys(files).length,'files. Manifest SHA-256',sha(join(dir,'manifest.json')))
  return {dir,files:Object.keys(files)}
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [action,name]=process.argv.slice(2)
  assert.ok(['pack','verify'].includes(action))
  if(action==='pack')pack(name)
  else verify(name)
}
