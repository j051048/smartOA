// Shared pilot-only helpers. Never follow redirects or log a user token.
const fs=require('node:fs'),assert=require('node:assert/strict')
const release=process.env.CAMPUS_RELEASE_QA==='1'
if(release)assert.ok(['18180','18181'].includes(process.env.CAMPUS_PORT),'Release QA must use the isolated API')
const api='http://127.0.0.1:'+(release?process.env.CAMPUS_PORT:8080)+'/api/v1/'
const resultsDir='.local/verification/'+(release?'release/scenarios/':'')
const accountFile=release?'.local/verification/release/pilot/.local/campus-accounts.txt':'.local/campus-accounts.txt'
const clientOrigin=mobile=>'http://127.0.0.1:'+((release?15173:5173)+Number(mobile))+'/'
const session=new Map()
const localUsers=()=>new Map(fs.readFileSync(accountFile,'utf8').trim().split(/\r?\n/).map(v=>v.split('\t')))
async function request(user,route,body,status=200) {
  if(user && !session.has(user)) {
    const {token}=await request(null,'auth/login',{username:user,password:localUsers().get(user)})
    session.set(user,token)
  }
  const headers=user?{Authorization:'Bearer '+session.get(user)}:{}
  const options={headers,signal:AbortSignal.timeout(20000),redirect:'error'}
  if(body) {
    options.method='POST'
    if(body instanceof FormData) options.body=body
    else { options.body=JSON.stringify(body); headers['Content-Type']='application/json' }
  }
  const r=await fetch(api+route,options)
  assert.equal(r.status,status,route+' '+user+' expected '+status+' got '+r.status)
  if(/^(?:image\/|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet)/.test(r.headers.get('content-type'))) {
    assert.match(r.headers.get('cache-control'),/no-store/)
    return Buffer.from(await r.arrayBuffer())
  }
  return r.json()
}
const claim=id=>'claims/'+id
const route=id=>claim(id)+'/contracts'
const decision=(user,c,opinion='',expected=200)=>request(user,claim(c.id)+'/decisions',
  {stage:c.stage,decision:opinion?'rejected':'approved',opinion:opinion||'合成合同联调，已复核材料。'},expected)
async function sampleBudgetFor(amountCents,send=request) {
  const {sampleBudget}=await import('../apps/miniapp/scripts/compiled-client.mjs')
  return sampleBudget({getBudgetOptions:()=>send('teacher','budgets/options')},amountCents)
}
async function signOut() { for(const user of session.keys()) await request(user,'auth/logout',{}); session.clear() }
module.exports={request,claim,route,decision,localUsers,signOut,sampleBudgetFor,api,resultsDir,accountFile,clientOrigin}
