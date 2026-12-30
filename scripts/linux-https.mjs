// Certbot webroot mode for a dedicated Ubuntu school host. No account files in the delivery kit.
import {spawnSync} from 'node:child_process'
import {existsSync,lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {randomUUID} from 'node:crypto'
import {guard} from './school-release.mjs'

function command(name,args){
  const result=spawnSync(name,args,{timeout:300000,stdio:'ignore',windowsHide:true})
  guard(!result.error&&result.status===0,name+' 操作失败，请核对本机服务状态及受限日志')
}
function update(path,content,mode){
  const file=path+'.'+randomUUID()
  writeFileSync(file,content,{flag:'wx',mode})
  renameSync(file,path)
}
function current(path){
  const s=lstatSync(path,{throwIfNoEntry:false})
  if(!s)return ''
  guard(s.isFile()&&s.nlink===1&&s.size>0&&s.size<=65536,'请先核对已有站点或钩子文件')
  return readFileSync(path,'utf8')
}
export function siteConfig({school,domain,email,port}){
  guard(/^[a-z][a-z0-9_]{2,31}$/.test(school)&&Number.isInteger(port)&&port>=1024&&port<=65535,'校码或端口错误')
  const valid=s=>typeof s==='string'&&s.length<=253&&/\.[a-z]{2,63}$/.test(s)&&
    s.split('.').every(v=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(v))
  guard(valid(domain)&&typeof email==='string'&&/^[\w.+-]{1,64}@[^@]+$/.test(email)&&valid(email.split('@')[1]),'请核对小写域名与续期联系邮箱')
  const name='smartoa-'+school,webroot='/var/lib/smartoa-acme/'+school
  const live='/etc/letsencrypt/live/'+name
  const prefix='# Managed school '+school+' '+domain+'\n'
  const http=prefix+`server {
    listen 80;
    listen [::]:80;
    server_name ${domain};
    location ^~ /.well-known/acme-challenge/ { root ${webroot}; try_files $uri =404; }
    location / { return 301 https://${domain}$request_uri; }
}
`
  const https=http+`server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name ${domain};
    ssl_certificate ${live}/fullchain.pem;
    ssl_certificate_key ${live}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    server_tokens off;
    client_max_body_size 8m;
    location / {
        proxy_pass http://127.0.0.1:${port};
        proxy_http_version 1.1;
        proxy_set_header Host ${domain};
        proxy_set_header X-Forwarded-Host ${domain};
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 330s;
        proxy_send_timeout 330s;
    }
}
`
  const hook='#!/bin/sh\nset -eu\n[ "$'+ '{RENEWED_LINEAGE:-}" = "'+live+'" ] || exit 0\n/usr/sbin/nginx -t\n/usr/bin/systemctl reload nginx\n'
  return {http,https,hook,name,webroot,live}
}
export function configureHTTPS(params,{exec=command,system='/'}={}){
  const {domain,email,terms,apply,renewTest,offline}=params
  const {http,https,hook,name,webroot,live}=siteConfig(params)
  guard(!offline,'离线模式不能申请或续期公网证书')
  if(!apply)return {result:'plan_only',domain}
  guard(terms,'申请公网证书须明确同意 ACME 服务条款')
  const conf=join(system,'etc/nginx/conf.d',name+'.conf')
  const script=join(system,'etc/letsencrypt/renewal-hooks/deploy',name)
  const before=current(conf),prior=current(script)
  guard((!before||before===http||before===https)&&(!prior||prior===hook),'已有不同的站点或续期钩子，请人工核对，不会覆盖')
  guard(before||!existsSync(join(system,live)),'已有同名证书，请人工核对')
  mkdirSync(join(system,webroot),{recursive:true,mode:0o755})
  mkdirSync(dirname(script),{recursive:true,mode:0o755})
  const reload=()=>{exec('nginx',['-t']);exec('systemctl',['reload','nginx'])}
  if(!before){
    update(conf,http,0o644)
    try{exec('nginx',['-t']);exec('systemctl',['enable','--now','nginx']);reload()}
    catch(e){unlinkSync(conf);throw e}
  }
  // If ACME fails keep just the challenge location so the exact command can be retried.
  exec('certbot',['certonly','--non-interactive','--agree-tos','--keep-until-expiring','--webroot','-w',
    webroot,'--cert-name',name,'--email',email,'-d',domain])
  update(conf,https,0o644)
  try{reload()}catch(e){update(conf,before||http,0o644);reload();throw e}
  update(script,hook,0o755)
  exec('systemctl',['enable','--now','certbot.timer'])
  exec('systemctl',['is-active','--quiet','certbot.timer'])
  if(renewTest)exec('certbot',['renew','--cert-name',name,'--dry-run','--non-interactive'])
  return {result:'timer_active',domain,renewTest:!!renewTest}
}
