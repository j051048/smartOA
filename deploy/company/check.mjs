// Static by default. Only --site opts in to HTTP reads on an approved HTTPS origin.
import {readFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'

const self=fileURLToPath(import.meta.url)
const base=dirname(self)
function requireCheck(valid,hint){
  if(!valid)throw Error(hint)
}
function origin(site){
  const url=new URL(site)
  requireCheck(url.protocol==='https:'&&site===url.origin&&!url.port&&
    /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(url.hostname),'Expected the canonical HTTPS origin without path or port')
  return url.hostname
}
export function checkTemplates(dir=base){
  const read=name=>readFileSync(join(dir,name),'utf8').replace(/\r/g,'').replace(/^\s*#.*$/gm,'')
  const unit=read('smartoa-company.service'),job=read('smartoa-company-backup.service')
  const timer=read('smartoa-company-backup.timer'),nginx=read('nginx.conf')
  for(const source of [unit,job]){
    for(const line of ['User=smartoa-company','UMask=0077','NoNewPrivileges=true','ProtectSystem=strict','ProtectHome=true']){
      requireCheck(source.split('\n').includes(line),'Missing process protection '+line)
    }
    const env=source.split('\n').map(line=>line.trim()).filter(line=>/^Environment(File)?\s*=/.test(line))
    requireCheck(env.length===1&&env[0]==='Environment=PATH=/usr/bin:/usr/local/bin','Only a fixed Node search path is permitted')
  }
  const server=unit.match(/^ExecStart=\/usr\/bin\/env node scripts\/company-server\.mjs serve --data (\S+) --key \$\{CREDENTIALS_DIRECTORY\}\/issuer\.pem --pass-file \$\{CREDENTIALS_DIRECTORY\}\/sign-pass --mfa-key \$\{CREDENTIALS_DIRECTORY\}\/mfa-key --port (\d+) --origin (\S+)(?: --release-root (\/[\w./-]+) --release-public (\/[\w./-]+))?$/m)
  requireCheck(server&&unit.includes('LoadCredential=issuer.pem:')&&unit.includes('LoadCredential=sign-pass:')&&unit.includes('LoadCredential=mfa-key:'),
    'Check the company service startup and systemd credentials')
  const [,data,port,site,catalog,trust]=server,host=origin(site)
  if(catalog){
    const paths=[data,catalog,trust]
    requireCheck(paths.every(p=>!p.split('/').some(t=>t==='..'||t==='.')&&!p.endsWith('/')&&!p.includes('//'))&&
      paths.every((p,i)=>!paths.some((q,j)=>i!==j&&(p===q||p.startsWith(q+'/')))),
      'Keep releases, trusted public key and company data separate')
  }
  const backup=job.match(/^ExecStart=\/usr\/bin\/env node deploy\/company\/backup\.mjs --data (\S+) --out-dir (\S+)$/m)
  requireCheck(backup&&data===backup[1]&&data!==backup[2]&&job.includes('ReadOnlyPaths='+data)&&
    job.includes('ReadWritePaths='+backup[2])&&job.includes('PrivateNetwork=true')&&!/LoadCredential|--key|--pass-file/.test(job),
    'Expected a separate, offline backup job with read-only source')
  requireCheck(timer.includes('Unit=smartoa-company-backup.service')&&timer.includes('Persistent=true')&&
    timer.includes('OnCalendar='),'Backup timer is incomplete')
  const lines=nginx.split('\n').map(line=>line.trim())
  for(const line of ['listen 443 ssl;','server_name '+host+';','if ($host != '+host+') { return 421; }',
    'proxy_pass http://127.0.0.1:'+port+';','proxy_set_header Host $host;','proxy_set_header X-Forwarded-Proto https;',
    'client_max_body_size 32m;','access_log off;','proxy_cache off;']){
    requireCheck(lines.includes(line),'Check HTTPS reverse proxy directive '+line)
  }
  requireCheck(!/proxy_set_header\s+(?:Origin|Sec-Fetch-Site)\b/i.test(nginx)&&
    nginx.includes('ssl_certificate_key ')&&nginx.includes('Strict-Transport-Security'),
    'Preserve the client origin and require the HTTPS certificate and HSTS')
  return site
}
export async function checkSite(site,request=fetch){
  const host=origin(site)
  requireCheck(host!=='ops.example.edu'&&process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0',
    'Use the approved company name with TLS verification enabled')
  const get=path=>request(site+path,{method:'GET',redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(10000)})
  const health=await get('/ops/health')
  requireCheck(health.status===200&&/^max-age=[1-9]/i.test(health.headers.get('strict-transport-security')??''),
    'Company HTTPS health or HSTS failed')
  const result=await health.json()
  requireCheck(result.status==='ok'&&result.mode==='company'&&result.schema===7,'Company mode or schema mismatch')
  const view=await get('/ops/view')
  await view.body?.cancel()
  requireCheck(view.status===401&&/no-store/.test(view.headers.get('cache-control')??''),'Anonymous view must be rejected and uncached')
  const page=await get('/')
  requireCheck(page.status===200&&(await page.text()).includes('公司运营中心'),'Unexpected page at the company origin')
}
if(process.argv[1]&&resolve(process.argv[1])===self){
  try{
    const {values:v}=parseArgs({options:{site:{type:'string'},'config-dir':{type:'string'}}})
    const expected=checkTemplates(v['config-dir'])
    if(v.site!==undefined){
      requireCheck(v.site===expected,'The site must match the reviewed deployment templates')
      await checkSite(v.site)
      console.log('PASS HTTPS, health, company schema, anonymous isolation and login page')
    }else console.log('PASS static company service, backup timer and proxy templates. No network checks.')
  }catch{
    console.error('Company check failed. Verify the reviewed templates, TLS trust, origin and service state.')
    process.exitCode=1
  }
}
