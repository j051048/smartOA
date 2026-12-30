import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFileSync} from 'node:child_process'
import {configureHTTPS,siteConfig} from './linux-https.mjs'

const p={school:'zx01',domain:'oa.school.example',email:'ops@school.example',port:18080,apply:true,terms:true}
function temp(t){
  const folder=mkdtempSync(join(tmpdir(),'oa-https-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  mkdirSync(join(folder,'etc/nginx/conf.d'),{recursive:true})
  return folder
}
test('ACME 续期只对本校证书生效，重载前先验证代理配置',t=>{
  const system=temp(t),calls=[]
  const conf=join(system,'etc/nginx/conf.d/smartoa-zx01.conf')
  const exec=(tool,args)=>calls.push([tool,...args].join(' '))
  assert.equal(configureHTTPS({...p,renewTest:true},{system,exec}).result,'timer_active')
  assert.ok(calls.some(s=>s.includes('certbot certonly')&&s.includes('--webroot')&&s.includes('--keep-until-expiring')))
  assert.ok(calls.includes('systemctl is-active --quiet certbot.timer'))
  assert.ok(calls.at(-1).includes('renew --cert-name smartoa-zx01 --dry-run'))
  const {https,hook}=siteConfig(p)
  assert.equal(readFileSync(conf,'utf8'),https)
  assert.match(https,/127\.0\.0\.1:18080/)
  assert.match(hook,/RENEWED_LINEAGE.*\/live\/smartoa-zx01/)
  assert.ok(hook.indexOf('nginx -t')<hook.indexOf('reload nginx'))
  assert.throws(()=>configureHTTPS({...p,port:19090},{system,exec}))
  assert.equal(readFileSync(conf,'utf8'),https)
  for(const patch of [{offline:true},{terms:false},{domain:'a;foo.conf'},{email:' --abc'},{school:'../xx'}])
    assert.throws(()=>configureHTTPS({...p,...patch},{system,exec}))
})
test('签发失败保留验证入口，配置语法失败恢复前一配置，可再次签发',t=>{
  const system=temp(t),conf=join(system,'etc/nginx/conf.d/smartoa-zx01.conf')
  assert.throws(()=>configureHTTPS(p,{system,exec:cmd=>{if(cmd==='certbot')throw Error()}}))
  assert.equal(readFileSync(conf,'utf8'),siteConfig(p).http)
  let failed=false
  assert.throws(()=>configureHTTPS(p,{system,exec:cmd=>{if(cmd==='nginx'&&!failed){failed=true;throw Error()}}}))
  assert.equal(readFileSync(conf,'utf8'),siteConfig(p).http)
  configureHTTPS(p,{system,exec:()=>{}})
  assert.equal(readFileSync(conf,'utf8'),siteConfig(p).https)
})
if(process.env.SMARTOA_TEST_NGINX)test('Linux Nginx 配置解析及测试证书加载，禁止监听',t=>{
  const system=temp(t),c=siteConfig(p)
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN='+p.domain,
    '-addext','subjectAltName=DNS:'+p.domain,'-keyout','privkey.pem','-out','fullchain.pem'],{cwd:system,stdio:'ignore'})
  execFileSync('bash',['-n'],{input:c.hook})
  for(const server of [c.http,c.https]){
    const config=join(system,'nginx.conf')
    writeFileSync(config,'pid nginx.pid;\nerror_log stderr;\nevents {}\nhttp {\naccess_log off;\n'+
      ['client_body','proxy','fastcgi','scgi','uwsgi'].map(d=>d+'_temp_path '+d+';').join('\n')+
      '\n'+server.replaceAll(c.live,system).replace(/listen (\[::\]:)?(80|443)\b/g,(_,ipv6,port)=>
        'listen unix:'+system+'/'+(ipv6?'ipv6':'ipv4')+'-'+port+'.sock')+'\n}\n')
    execFileSync(process.env.SMARTOA_TEST_NGINX,['-p',system+'/','-c',config,'-t'],{cwd:system})
  }
})
