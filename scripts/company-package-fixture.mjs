// Isolated HTTP/UI rehearsal, no real school or Docker daemon. Actual keys are generated per run.
import {cpSync,mkdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {randomBytes,generateKeyPairSync} from 'node:crypto'
import {once} from 'node:events'
import {deliveryFixture} from './school-delivery-fixture.mjs'
import {release} from './school-release.mjs'
import {packMysql} from './school-mysql-image.mjs'
import {demoStaff,approvedExample} from './company-sample.mjs'
import {createCompany} from './company-core.mjs'
import {companyServer} from './company-http.mjs'
import {packageSettings} from './company-school-package.mjs'

export async function rehearsal(){
  const schoolCode='north9',month='2027-04'
  let now=Date.parse('2027-04-05T06:00:00Z')
  const {privateKey:key,publicKey}=generateKeyPairSync('ed25519')
  const app=createCompany({path:':memory:',key,clock:()=>new Date(now)})
  const f=await deliveryFixture(schoolCode)
  let server
  function close(){
    if(server)server.close()
    app.close()
    rmSync(f.dir,{recursive:true,force:true,maxRetries:3})
  }
  try{
    const passwords=demoStaff(app)
    const ops=(action,d)=>app.perform('ops',action,{schoolCode,...d})
    ops('school',{name:'知行演示学校'})
    ops('contract',{fromMonth:month,toMonth:'2027-06',contract:'TEST-09',amount:100,inputPrice:1,
      outputPrice:1,amountCents:10000,plan:'演示套餐',priceVersion:'v1',guide:1,invoice:1,receipt:1,contractPrice:2})
    approvedExample(app,'plan',{schoolCode,month})
    const target=await release(['verify',...f.flags,'--bundle',f.bundle])
    const data={mode:'docker',action:'install',target}
    const order=ops('dispatch',data)
    const root=join(f.dir,'catalog'),mysql=join(root,'mysql')
    const dir=join(root,schoolCode,target.id)
    mkdirSync(join(root,schoolCode),{recursive:true})
    cpSync(f.bundle,dir,{recursive:true})
    await packMysql(mysql,f.priv,{run:f.run})
    const settings=packageSettings(root,f.pub,publicKey)
    const activation=app.issueFactor('ops')
    server=companyServer(app,{packages:settings,clock:()=>now,mfaKey:randomBytes(32)})
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const origin='http://127.0.0.1:'+server.address().port
    return {app,f,ops,origin,publicKey,schoolCode,order,data,dir,mysql,settings,activation,passwords,close,
      clock:()=>now,advance:ms=>now+=ms}
  }catch(e){close();throw e}
}
