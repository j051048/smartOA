import {randomBytes,scryptSync,timingSafeEqual} from 'node:crypto'

const derive=(pass,salt)=>scryptSync(pass,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024})
const usernameOK=u=>typeof u==='string'&&/^[a-z][a-z0-9_.-]{2,31}$/.test(u)
const passwordOK=p=>typeof p==='string'&&p.length>=16&&p.length<=128&&p.trim()===p
const safe=row=>row&&({username:row.username,name:row.name,enabled:!!row.enabled,role:row.role,
  version:row.version,allSchools:!!row.allSchools,schoolCodes:JSON.parse(row.schoolCodes),mustChange:!!row.mustChange})
export const canSee=(staff,school)=>staff.allSchools||staff.schoolCodes.includes(school)

export function staffDirectory(db,ensure,roles){
  db.exec(`
    CREATE TABLE IF NOT EXISTS employees(
      username TEXT PRIMARY KEY,name TEXT NOT NULL,role TEXT NOT NULL,
      allSchools INTEGER NOT NULL,schoolCodes TEXT NOT NULL,
      enabled INTEGER NOT NULL,version INTEGER NOT NULL,mustChange INTEGER NOT NULL,
      salt TEXT NOT NULL,hash TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS identity_audit(
      event INTEGER PRIMARY KEY REFERENCES company_audit(id),username TEXT NOT NULL,name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS payment_actors(
      orderNo TEXT PRIMARY KEY REFERENCES issuer_payment(orderNo),username TEXT NOT NULL REFERENCES employees(username)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS legacy_confirmations(
      orderNo TEXT PRIMARY KEY REFERENCES payment_actors(orderNo),note TEXT NOT NULL,confirmedAt TEXT NOT NULL
    ) STRICT;
  `)
  const byName=u=>usernameOK(u)?db.prepare('SELECT * FROM employees WHERE username=?').get(u):null
  function identify(ref,limited=false){
    const row=byName(typeof ref==='string'?ref:ref?.username)
    ensure(row?.enabled && (typeof ref==='string'||ref.version===row.version),'账号或权限已变更，请重新登录',401)
    ensure(limited||!row.mustChange,'请先修改初始密码',403)
    return safe(row)
  }
  function set(d,initial=false,reset=true){
    const {username,name,role,allSchools,schoolCodes,enabled,version,password}=d
    ensure(usernameOK(username)&&roles.includes(role)&&typeof name==='string'&&name.trim().length>0&&
      name.trim().length<=60&&!/\p{C}/u.test(name),'员工登录名、姓名或岗位无效')
    ensure(typeof enabled==='boolean'&&typeof allSchools==='boolean'&&Array.isArray(schoolCodes)&&
      new Set(schoolCodes).size===schoolCodes.length && (allSchools?schoolCodes.length===0:role!=='admin') &&
      schoolCodes.every(s=>typeof s==='string'&&db.prepare('SELECT 1 FROM customers WHERE schoolCode=?').get(s)),
      '客户范围无效，请核对所选学校')
    const prior=byName(username)
    ensure(initial||version===(prior?.version??0),'登录名已占用或员工权限已变化，请刷新',409)
    let salt=prior?.salt,hash=prior?.hash,mustChange=prior?.mustChange
    if(!prior||password!==undefined&&password!==''){
      ensure(passwordOK(password),'初始密码须为 16 到 128 字符，首尾不能有空白')
      if(prior)ensure(!matches(prior,password),'重置口令不能与当前密码相同')
      salt=randomBytes(32).toString('hex')
      hash=derive(password,salt).toString('hex')
      mustChange=+reset
    }
    db.prepare(`INSERT INTO employees VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(username) DO UPDATE SET name=excluded.name,role=excluded.role,
      allSchools=excluded.allSchools,schoolCodes=excluded.schoolCodes,enabled=excluded.enabled,
      version=excluded.version,mustChange=excluded.mustChange,salt=excluded.salt,hash=excluded.hash`)
      .run(username,name.trim(),role,+allSchools,JSON.stringify(schoolCodes),+enabled,(prior?.version??0)+1,mustChange,salt,hash)
    return safe(byName(username))
  }
  function provision(entries,reset=true){
    ensure(Array.isArray(entries)&&entries.length>0&&entries.length<=200&&entries.every(e=>e&&passwordOK(e.password))&&
      new Set(entries.map(e=>e.username)).size===entries.length&&new Set(entries.map(e=>e.password)).size===entries.length&&
      entries.some(e=>e.role==='admin'),'请提供实名员工数组，含一位管理员，登录名和初始口令各不相同')
    db.exec('UPDATE employees SET enabled=0,version=version+1')
    for(const row of entries)set({...row,enabled:true},true,reset)
  }
  function matches(row,password){
    const value=derive(password,row?.salt??'0'.repeat(64))
    return row&&timingSafeEqual(value,Buffer.from(row.hash,'hex'))
  }
  function login(username,password){
    const row=byName(username)
    return typeof password==='string'&&password.length<=128&&matches(row,password)&&row.enabled?safe(row):null
  }
  function change(me,old,next){
    ensure(passwordOK(next)&&old!==next,'请选择不同的新密码，长度为 16 至 128 个字符')
    ensure(login(me.username,old),'原密码有误')
    return set({...me,password:next},false,false)
  }
  function grantNew(me,school){
    if(!me.allSchools)db.prepare('UPDATE employees SET schoolCodes=? WHERE username=?').run(
      JSON.stringify([...me.schoolCodes,school]),me.username)
  }
  return {identify,provision,login,change,set,grantNew,all:()=>db.prepare('SELECT * FROM employees ORDER BY rowid DESC').all().map(safe)}
}
