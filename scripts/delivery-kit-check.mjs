// Release team only. Check the three freshly built packages against this checkout.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const root=fileURLToPath(new URL('../',import.meta.url))
const runtime=join(process.env.USERPROFILE||'','.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const {chromium}=createRequire(import.meta.url)(existsSync(runtime)?runtime:'playwright')
const verify=String.raw`
import pathlib as p, hashlib, sys, zipfile
folder,tmp=map(p.Path,sys.argv[1:])
docs=p.Path('output/商业交付V9')
manifest=folder.joinpath("SHA256SUMS.txt").read_text(encoding="utf-8").splitlines()
assert len(manifest)==3
for role,title in (("company","公司运营中心"),("school","学校安装与运维工具"),("demo","客户演示数据")):
    f=folder/("知行校园-"+title+"V9.zip")
    assert hashlib.sha256(f.read_bytes()).hexdigest()+"  "+f.name in manifest
    with zipfile.ZipFile(f) as archive:
        names=archive.namelist()
        assert len(names)==len(set(names))
        for name in names:
            path=p.Path(name)
            assert path.as_posix()==name and not path.is_absolute() and not path.drive and ".." not in path.parts
            assert not name.endswith((".env",".key",".pem",".sqlite",".pfx",".pub"))
            if name=="start-demo.cmd" and role=="company": continue
            if len(path.parts)==1 and name.endswith(".html"):
                assert name[:2] in {"school":["01","02","04","06"],"company":["03","07"],"demo":["05"]}[role]
                path=docs/path
            elif role=="demo":
                path=p.Path('output/标准化交付与客户演示')/"客户演示数据"/path
            else:
                assert path.parts[0] in ("scripts","contracts","apps","deploy")
                if role=="school": assert not name.startswith(("scripts/company","apps/web/company"))
                if role=="company": assert not name.startswith("scripts/school-install")
            assert archive.read(name)==path.read_bytes()
            archive.extract(name,tmp/role)
        print(role,len(names),"files OK")
`
function run(cmd,args,cwd){
  const r=spawnSync(cmd,args,{cwd,windowsHide:true,timeout:60000,encoding:'utf8'})
  assert.equal(r.status,0,r.stderr||r.error?.message||'package test failed')
  return r.stdout
}
const dest=resolve(process.argv[2]||join(root,'output/商业交付V9/交付包'))
const tmp=mkdtempSync(join(tmpdir(),'smartoa-kit-'))
try{
  console.log(run('python',['-I','-X','utf8','-c',verify,dest,tmp],root))
  const school=join(tmp,'school')
  for(const name of ['school-linux','linux-host-mysql','school-install','school-host-check','school-acceptance','school-remote','school-delivery']){
    run(process.execPath,['scripts/'+name+'.mjs','--help'],school)
  }
  // Exercise the real inspector without a database, credentials, signed release or certificates.
  const dir=join(tmp,'zx_offline'),plan=join(dir,'site.json')
  mkdirSync(dir,{mode:0o700})
  writeFileSync(plan,JSON.stringify({format:1,school:'zx_offline',mode:'compose',network:'zx_offline_private',
    port:18080,dbHost:'db.school.invalid',dbPort:3306,admin:'school_admin',sha256:'0'.repeat(64)}))
  const cli='scripts/school-install.mjs'
  const args=['--plan',plan,'--confirm','zx_offline']
  run(process.execPath,[cli,'init',...args],school)
  const check=spawnSync(process.execPath,[cli,'check','--plan',plan,'--report'],{cwd:school,encoding:'utf8',timeout:30000})
  assert.equal(check.status,1)
  const r=JSON.parse(check.stdout)
  const report=readFileSync(join(dir,r.report),'utf8')
  assert.ok(!r.ready&&['ca','delivery','settings'].every(id=>r.checks.some(c=>c.id===id&&c.status==='fail'&&c.fix)))
  assert.ok(!['db.school.invalid','zx_offline_private','school_admin'].some(s=>report.includes(s)))
  const denied=spawnSync(process.execPath,[cli,'install',...args],{cwd:school,encoding:'utf8',timeout:30000})
  assert.equal(denied.status,2)
  assert.ok(!existsSync(join(dir,'live'))&&!existsSync(join(dir,'config')))
  console.log('PASS real preflight, redacted report and refusal:',r.checks.filter(c=>c.status==='fail').map(c=>c.id).join(', '))
  run(process.execPath,['scripts/company-demo.mjs','--self-test'],join(tmp,'company'))
  const browser=await chromium.launch({channel:'msedge',headless:true})
  try{
    const page=await browser.newPage({offline:true})
    const requests=[]
    page.on('request',r=>{if(/^https?:/.test(r.url()))requests.push(r.url())})
    const seen=[]
    for(const role of ['company','school','demo']){
      const dir=join(tmp,role)
      for(const name of readdirSync(dir).filter(n=>n.endsWith('.html'))){
        await page.emulateMedia({media:'screen'})
        await page.goto(pathToFileURL(join(dir,name)).href)
        assert.ok(await page.evaluate(()=>[...document.images].every(i=>i.complete&&i.naturalWidth>0)))
        assert.ok(await page.evaluate(()=>[...document.querySelectorAll('nav a')].every(a=>document.getElementById(a.hash.slice(1)))))
        for(const width of [320,390,1280]){
          await page.setViewportSize({width,height:820})
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' overflow '+width)
        }
        await page.emulateMedia({media:'print'})
        assert.ok(await page.locator('nav').isHidden()&&await page.locator('article').isVisible())
        seen.push(name.slice(0,2))
      }
    }
    assert.deepEqual(seen.sort(),['01','02','03','04','05','06','07'])
    assert.deepEqual(requests,[])
    console.log('PASS extracted tools, company demo, 7 offline handbooks, mobile and print styles')
  }finally{await browser.close()}
}finally{rmSync(tmp,{recursive:true,force:true})}
