import {readFileSync,writeFileSync,mkdirSync,copyFileSync,readdirSync,lstatSync} from 'node:fs'
import {pilotJava} from './pilot-java.mjs'
import {sourceVersion} from './release-baseline.mjs'
import {join,resolve,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'

export const root=fileURLToPath(new URL('..',import.meta.url))
export const work=join(root,'.local/verification/release')
export const pilot=join(work,'pilot')
export const runtime={
  get java(){return pilotJava(root)},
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
// The API fingerprints these files before claiming OCR work. A partial release must fail at verification.
const components=['api.jar','web/index.html','mobile/index.html','openapi.json',
  'services/paddle_ocr/engine.py','services/paddle_ocr/model_manifest.json','services/risk/requirements-ocr-win.lock',
  ...['app','contract_agent','contract_pages','contract_runtime','contract_worker','finance_fields','finance_pair',
    'finance_worker','joint_fields','joint_worker','recognize','runtime_probe'].map(key=>'services/risk/'+key+'.py')]
function verifyModels(dir) {
  const models=JSON.parse(readFileSync(join(dir,'services/paddle_ocr/model_manifest.json'),'utf8'))
  for(const name of ['PP-OCRv6_small_det','PP-OCRv6_small_rec']){
    for(const file of ['inference.json','inference.pdiparams','inference.yml']){
      const path=join(runtime.models,name,file)
      assert.ok(lstatSync(path).isFile(),'OCR model missing: '+name+'/'+file)
      assert.equal(sha(path),models[name]?.[file],'OCR model checksum mismatch: '+name+'/'+file)
    }
  }
}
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
    for(const file of readdirSync(folder))if(file.endsWith('.py')||file==='model_manifest.json'||file==='requirements-ocr-win.lock')
      copy(join(folder,file),'services/'+service+'/'+file)
  }
  copy(join(root,'contracts/campus-api.openapi.json'),'openapi.json')
  const source=sourceVersion()
  if(process.env.CAMPUS_RC_VERIFY==='1')assert.ok(source.clean,'Candidate requires a clean checkout')
  copy(join(root,'version-baseline.json'),'version-baseline.json')
  const index={name,source,created:new Date().toISOString(),platform:process.platform,tools:runtimeHash(),files:manifest(dir)}
  writeFileSync(join(dir,'manifest.json'),JSON.stringify(index,null,2),{flag:'wx'})
  return verify(name)
}
export function verify(name){
  const dir=location(name)
  assert.ok(!lstatSync(dir).isSymbolicLink())
  const index=JSON.parse(readFileSync(join(dir,'manifest.json'),'utf8'))
  const files=manifest(dir)
  if(files['version-baseline.json'] || index.source){
    const saved=JSON.parse(readFileSync(join(dir,'version-baseline.json'),'utf8'))
    assert.equal(index.source.release,saved.release)
    assert.equal(index.source.baseline,createHash('sha256').update(readFileSync(join(dir,'version-baseline.json'),'utf8').replaceAll('\r\n','\n')).digest('hex'))
    if(process.env.CAMPUS_RC_VERIFY==='1')assert.deepEqual(index.source,sourceVersion())
  }
  assert.equal(index.name,name)
  assert.equal(index.platform,process.platform)
  assert.deepEqual(index.tools,runtimeHash(),'Runtime changed. Rebuild the release.')
  assert.deepEqual(index.files,files,'Release manifest mismatch. Start aborted.')
  for(const key of components)assert.ok(files[key],'Missing component '+key)
  verifyModels(dir)
  console.log('PASS local bundle',name,Object.keys(files).length,'files. Manifest SHA-256',sha(join(dir,'manifest.json')))
  return {dir,files:Object.keys(files)}
}
if(resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [action,name]=process.argv.slice(2)
  assert.ok(['pack','verify'].includes(action))
  if(action==='pack')pack(name)
  else verify(name)
}
