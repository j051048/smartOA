// Company-only TOTP. Each employee proves a separate enrollment code before seeing a fresh QR.
import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const digest=data=>createHash('sha256').update(data).digest('hex')
const token=()=>randomBytes(32).toString('base64url')
export function base32(bytes){
  let bits=0,n=0,result=''
  for(const b of bytes){
    n=(n<<8)|b
    bits+=8
    while(bits>=5){bits-=5;result+=alphabet[(n>>>bits)&31]}
  }
  return result+(bits?alphabet[(n<<(5-bits))&31]:'')
}
// RFC 6238 / HOTP compatibility with common authenticator apps, 6 digits, 30 seconds.
export function otp(seed,step){
  const counter=Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac=createHmac('sha1',seed).update(counter).digest(),offset=mac[19]&15
  return String((mac.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0')
}
function match(seed,now,previous,code){
  if(!/^\d{6}$/.test(code))return -1
  const step=Math.floor(now/30000)
  for(const t of [step,step-1,step+1]){
    if(t>=0&&timingSafeEqual(Buffer.from(otp(seed,t)),Buffer.from(code)))return t>previous?t:-1
  }
  return -1
}
function protect(key,username,seed){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(Buffer.from('smartoa-company-totp-v1/'+username))
  const value=Buffer.concat([cipher.update(seed),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),value])
}
function open(key,username,bytes){
  const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
  cipher.setAuthTag(bytes.subarray(12,28))
  cipher.setAAD(Buffer.from('smartoa-company-totp-v1/'+username))
  return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()])
}
export function initFactors(db){
  db.exec(`CREATE TABLE IF NOT EXISTS company_factor_key(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS employee_factors(
      username TEXT PRIMARY KEY REFERENCES employees, activation TEXT, expires INTEGER NOT NULL,
      encrypted BLOB, lastStep INTEGER NOT NULL DEFAULT -1, failures INTEGER NOT NULL DEFAULT 0,
      untilMs INTEGER NOT NULL DEFAULT 0, CHECK((activation IS NULL)<>(encrypted IS NULL))
    ) STRICT;`)
}
export function factors({db,ensure,transaction,record,directory,clock,remote,cancel}){
  const row=user=>db.prepare('SELECT * FROM employee_factors WHERE username=?').get(user)
  const run=(sql,...args)=>db.prepare(sql).run(...args)
  const state=(username,now)=>{
    const value=row(username)
    return value?.encrypted?'bound':value?.activation&&value.expires>now?'issued':'pending'
  }
  function reset(){
    db.exec('DELETE FROM employee_factors; DELETE FROM company_factor_key')
  }
  function issue(username,replace=false,deliver){
    return transaction(()=>{
      const person=directory.identify(username,true)
      const at=clock(),now=at.toISOString(),current=row(username)
      ensure(!current?.encrypted||replace,'该员工已绑定，请在实名核验后使用 rebind',409)
      ensure(!replace||current?.encrypted,'该员工尚未绑定，请使用 enroll',409)
      const activation=randomBytes(18).toString('base64url')
      run('DELETE FROM employee_factors WHERE username=?',username)
      run('INSERT INTO employee_factors(username,activation,expires) VALUES(?,?,?)',username,digest(activation),at.getTime()+86400000)
      run('UPDATE employees SET version=version+1 WHERE username=?',username)
      remote.revokePerson(username,now)
      cancel(username,now)
      record({role:'admin',username:'',name:'本机运维'},replace?'factorReset':'factorIssue','',username,now)
      deliver?.(activation)
      return activation
    })
  }
  function start(key,nowMs){
    ensure(Buffer.isBuffer(key)&&key.length===32,'请使用独立的公司动态码保护密钥')
    transaction(()=>{
      const id=digest(key)
      run('INSERT OR IGNORE INTO company_factor_key VALUES(1,?)',id)
      ensure(db.prepare('SELECT fingerprint FROM company_factor_key WHERE id=1').get().fingerprint===id,
        '动态码保护密钥不匹配，不能启动')
    })
    const challenges=new Map()
    function challenge(person,step,now,seed){
      for(const [id,p] of challenges)if(p.expiresAt<=now)challenges.delete(id)
      if(challenges.size>=128)challenges.delete(challenges.keys().next().value)
      const id=token(),expiresAt=now+180000
      challenges.set(id,{person,step,seed,expiresAt})
      return {challenge:id,step,expiresAt,...(seed?{secret:base32(seed)}:{})}
    }
    function begin(person){
      const now=nowMs(),s=state(person.username,now)
      ensure(s!=='pending','请向公司运维领取有效的独立激活码',403)
      return challenge(person,s==='issued'?'activate':'verify',now)
    }
    function finish(input){
      const now=nowMs(),item=challenges.get(input.challenge)
      ensure(item&&item.expiresAt>now,'验证已失效，请重新登录',401)
      ensure(typeof input.code==='string'&&input.code.length<=64&&Object.keys(input).length===2,'请核对验证码')
      const {person,step}=item,u=person.username,iso=new Date(now).toISOString()
      const result=transaction(()=>{
        const me=directory.identify(person,true),f=row(u)
        ensure(f&&(step==='verify'?f.encrypted:f.activation&&f.expires>now),'验证方式已变更，请重新登录',401)
        ensure(f.failures<5||f.untilMs<=now,'验证码尝试过多，请稍后再试',429)
        const fail=()=>{
          const count=f.untilMs>now?f.failures+1:1
          run('UPDATE employee_factors SET failures=?,untilMs=? WHERE username=?',count,f.untilMs>now?f.untilMs:now+300000,u)
          record(me,'factorFailed','',step,iso)
          return {failed:true}
        }
        if(step==='activate'){
          if(!timingSafeEqual(Buffer.from(digest(input.code)),Buffer.from(f.activation)))return fail()
          record(me,'factorPair','',step,iso)
          return {pair:true}
        }
        const seed=step==='pair'?item.seed:open(key,u,f.encrypted)
        const t=match(seed,now,f.lastStep,input.code)
        if(t<0)return fail()
        if(step==='pair'){
          run('UPDATE employee_factors SET encrypted=?,activation=NULL,expires=0 WHERE username=?',protect(key,u,seed),u)
          record(me,'factorBound','','',iso)
        }
        run('UPDATE employee_factors SET lastStep=?,failures=0,untilMs=0 WHERE username=?',t,u)
        record(me,'login','','动态码验证通过',iso)
        return {person:me}
      })
      ensure(!result.failed,'验证码不正确或已用过，请核对后重试',400)
      challenges.delete(input.challenge)
      if(result.pair)return challenge(person,'pair',now,randomBytes(20))
      for(const [id,p] of challenges)if(p.person.username===u)challenges.delete(id)
      return result
    }
    return {begin,finish}
  }
  return {reset,issue,state,start}
}
