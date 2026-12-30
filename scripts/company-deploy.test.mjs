import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,createHash} from 'node:crypto'
import {mkdtempSync,readFileSync,mkdirSync,rmSync,readdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {checkSite,checkTemplates} from '../deploy/company/check.mjs'
import {snapshot} from '../deploy/company/backup.mjs'
import {createCompany} from './company-core.mjs'

function temp(t){
  const path=mkdtempSync(join(tmpdir(),'company-deploy-'))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}
const config=fileURLToPath(new URL('../deploy/company/',import.meta.url))
const template=name=>readFileSync(join(config,name),'utf8')

test('独立部署模板核对 HTTPS、主机名、保留原始来源和备份隔离',t=>{
  assert.equal(checkTemplates(),'https://ops.example.edu')
  const dir=temp(t)
  const write=(file,content=template(file))=>writeFileSync(join(dir,file),content.replaceAll('ops.example.edu','console.sample.test'))
  for(const file of readdirSync(config).filter(f=>/\.(conf|service|timer)$/.test(f)))write(file)
  assert.equal(checkTemplates(dir),'https://console.sample.test')
  const proxy=template('nginx.conf')
  write('nginx.conf',proxy.replace('$host;','$http_host;'))
  assert.throws(()=>checkTemplates(dir))
  write('nginx.conf',proxy.replace('location / {','location / {\nproxy_set_header Origin https://ops.example.edu;'))
  assert.throws(()=>checkTemplates(dir))
  write('nginx.conf')
  const unit='smartoa-company.service'
  const withCatalog=template(unit).replace('--origin https://ops.example.edu',
    '--origin https://ops.example.edu --release-root /srv/smartoa-releases --release-public /etc/smartoa-trust/release.pub')
  write(unit,withCatalog)
  assert.equal(checkTemplates(dir),'https://console.sample.test')
  write(unit,withCatalog.replaceAll('/etc/smartoa-trust','/srv/smartoa-releases'))
  assert.throws(()=>checkTemplates(dir))
  write(unit,withCatalog.replaceAll(' --release-public /etc/smartoa-trust/release.pub',''))
  assert.throws(()=>checkTemplates(dir))
  for(const invalid of [template(unit).replace('${CREDENTIALS_DIRECTORY}','%d'),template(unit).replace('${CREDENTIALS_DIRECTORY}',m=>'$'+m),
    template(unit).replace('PATH=/usr/bin','PATH=/tmp'),template(unit)+'\nEnvironmentFile=/tmp/env\n']){
    write(unit,invalid)
    assert.throws(()=>checkTemplates(dir))
  }
  write(unit)
  const task='smartoa-company-backup.service'
  write(task,template(task)+'\nEnvironment=PASSWORD=sample\n')
  assert.throws(()=>checkTemplates(dir))
  write(task,template(task).replace('PrivateNetwork=true','PrivateNetwork=false'))
  assert.throws(()=>checkTemplates(dir))
})

test('站点核验仅对确认的 HTTPS 根域发只读请求，模拟登录页与匿名权限失败',async()=>{
  const site='https://console.sample.test'
  const paths=[]
  let schema=7,anonymous=401
  const request=async(url,options)=>{
    assert.equal(options.credentials,'omit')
    assert.equal(options.method,'GET')
    assert.equal(options.redirect,'error')
    const path=url.slice(site.length)
    paths.push(path)
    if(path==='/ops/health')return Response.json({status:'ok',mode:'company',schema},
      {headers:{'Strict-Transport-Security':'max-age=31536000'}})
    if(path==='/ops/view')return new Response('',{status:anonymous,headers:{'Cache-Control':'no-store'}})
    return new Response('<title>知行校园 · 公司运营中心</title>')
  }
  for(const bad of ['https://ops.example.edu','http://console.sample.test',site+'/ops/view',site+'?q=foo'])
    await assert.rejects(checkSite(bad,request))
  assert.equal(paths.length,0)
  await checkSite(site,request)
  assert.deepEqual(paths,['/ops/health','/ops/view','/'])
  schema=6
  await assert.rejects(checkSite(site,request))
  schema=7
  anonymous=200
  await assert.rejects(checkSite(site,request))
})

test('定时任务调用真实 SQLite 备份，同一时段重复执行不覆盖，备份无签发密钥，拒绝嵌套路径',async t=>{
  const root=temp(t),data=join(root,'registry'),backups=join(root,'snapshots')
  for(const name of [data,backups])mkdirSync(name,{mode:0o700})
  const path=join(data,'operations.sqlite')
  writeFileSync(path,'',{mode:0o600})
  const app=createCompany({path,key:generateKeyPairSync('ed25519').privateKey})
  try{
    await assert.rejects(snapshot(data,data))
    await assert.rejects(snapshot(data,join(data,'snapshots')))
    const first=await snapshot(data,backups),again=await snapshot(data,backups)
    assert.notEqual(first.file,again.file)
    for(const item of [first,again]){
      const bytes=readFileSync(join(backups,item.file))
      assert.equal(bytes.subarray(0,15).toString(),'SQLite format 3')
      assert.equal(item.sha256,createHash('sha256').update(bytes).digest('hex'))
      assert.deepEqual(item,JSON.parse(readFileSync(join(backups,item.file.replace(/\.sqlite$/,'.json')),'utf8')))
      assert.equal(item.schools,0)
      assert.equal(item.grants,0)
      assert.equal(item.statements,0)
    }
    assert.equal(readdirSync(backups).length,4)
  }finally{app.close()}
})
