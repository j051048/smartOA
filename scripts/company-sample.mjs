// Synthetic schools for the UI rehearsal and the separate, temporary demonstration process.
import {createHash,randomBytes} from 'node:crypto'
const roles={admin:'林川',ops:'陈宁',reviewer:'许安',finance:'方悦',support:'方达'}
export function demoStaff(app){
  const rows=Object.entries(roles).map(([role,name])=>({role,name,username:role,allSchools:true,schoolCodes:[],
    password:randomBytes(16).toString('base64url')}))
  app.provision(rows,false)
  return Object.fromEntries(rows.map(e=>[e.role,e.password]))
}
export function approvedExample(app,kind,data){
  const {schoolCode,id}=app.perform('ops',kind,data)
  const signed=app.perform('reviewer','review',{schoolCode,id,decision:'approve',note:'已独立核对合同及凭据'})
  return app.view('ops').licenses.find(l=>l.serial===signed.serial)
}
export const sha=b=>createHash('sha256').update(b).digest('hex')
export const month=new Date(Date.now()+28800000).toISOString().slice(0,7)
export function offset(n){
  const d=new Date(month+'-01T00:00:00Z')
  d.setUTCMonth(d.getUTCMonth()+n)
  return d.toISOString().slice(0,7)
}
export const prior=offset(-1)
const names=['云桥实验学校','星河路小学','澄湖第一中学','春山外国语学校','青禾职业学院','明川中学','知远附属小学']
const people=['林老师','周老师','韩老师','方老师','郭老师','赵老师','徐老师']

// Synthesize complete prior-month statements, signed with the same per-run issuer as all current orders.
function statement(app,grant,count,credit){
  const {schoolCode,month,amount,guide,invoice,receipt,inputPrice,outputPrice,contractPrice,serial}=grant
  const plans=[{version:1,action:'plan',base:amount,amount,extra:0,guide,invoice,receipt,inputPrice,outputPrice,
    contract:contractPrice,serial,signedFile:app.license(serial,'ops')}]
  if(credit)plans.push({...plans[0],version:2,action:'add',amount:credit.amount,extra:credit.amount,
    serial:credit.serial,signedFile:app.license(credit.serial,'ops')})
  const events=Array.from({length:count},(_,i)=>({source:'agent',service:'invoice',version:1,state:'success',
    inputTokens:0,outputTokens:0,id:String(i+1),settled:String(invoice)}))
  const settled=String(count*invoice)
  const totals={calls:count,success:count,running:0,released:0,inputTokens:0,outputTokens:0,settled,reserved:'0',
    available:String(amount+(credit?.amount||0)-count*invoice),overage:'0',agentPoints:settled,modelPoints:'0'}
  const bytes=Buffer.from(JSON.stringify({format:1,schoolCode,month,version:plans.length,licensed:true,plans,events,totals,
    frozenAt:new Date().toISOString()}))
  return {schoolCode,month,bytes,sha256:sha(bytes)}
}
export function seed(app,clock){
  const ops=(a,data)=>['plan','credit'].includes(a)?approvedExample(app,a,data):app.perform('ops',a,data)
  const finance=(a,data)=>app.perform('finance',a,data)
  const grants=[],archive=[]
  clock.earlier=new Date(offset(-11)+'-01T02:00:00Z')
  for(const [i,name] of names.entries()){
    const schoolCode=['yunqiao','xinghe','chenghu','chunshan','qinghe','mingchuan','zhiyuan'][i]
    ops('school',{schoolCode,name,contact:people[i],owner:i%2?'陈宁':'林然',phone:'',note:'校园办公系统'})
    ops('contract',{schoolCode,contract:'XY-'+(701+i),fromMonth:offset(-11),toMonth:offset([-1,0,4,6,0,8,11][i]),
      amountCents:(3+i)*360000,plan:['校园基础版','智慧校园版','校园标准版'][i%3],priceVersion:'P1',amount:(i+1)*10000,
      inputPrice:5,outputPrice:15,guide:2,invoice:3,receipt:3,contractPrice:5})
    if(i===0){
      for(const [index,yuan] of [350,560,450,830,720,1050,810,950,1320,1090,1430].entries()){
        const m=offset(index-11)
        clock.earlier=new Date(m+'-06T02:00:00Z')
        const base=ops('plan',{schoolCode,month:m}),ref={schoolCode,month:m,orderNo:'DEMO-'+m}
        ops('order',{schoolCode,month:m,order:{...ref,amount:yuan*10,amountCents:yuan*100,serial:base.serial}})
        finance('receive',{...ref,amountCents:yuan*100,paymentRef:'PAY-'+m,note:'已核对演示回执'})
        const credit=ops('credit',ref)
        if(m===prior)grants.push(base)
        archive.push({base,credit})
      }
      clock.earlier=new Date(offset(-11)+'-01T02:00:00Z')
    }else grants.push(ops('plan',{schoolCode,month:prior}))
    const deployment={schoolCode,action:'install',release:'1.0.0-rc.3',revision:sha(schoolCode).slice(0,40),schema:47,sequence:1}
    ops('delivery',deployment)
  }
  clock.earlier=undefined
  for(const {base,credit} of archive)finance('statement',statement(app,base,641,credit))
  let pending
  for(const [i,g] of grants.entries()){
    const {schoolCode}=g
    const doc=statement(app,g,1359+i*627)
    if(i===1)pending=doc
    else if(i!==0&&i!==2)finance('statement',doc)
    if(i===1||i===4)ops('follow',{schoolCode,contract:g.contract,note:i===1?'已提交下一学年服务方案':'本周与总务处核实续约范围'})
    const title=['','预约开学前巡检','财务签收单补录培训','核实消息订阅配置','新学期职工名单导入','电子档案下载协助','核对采购审批路径'][i]
    if(title){
      const {id}=ops('ticket',{schoolCode,title,owner:i%2?'陈宁':'林然',priority:i===4?'high':'normal',note:'已登记校方服务需求'})
      if(i%2===0)ops('progress',{schoolCode,id,state:i===2?'closed':'working',note:'已与校方联系人确认需求'})
    }
    if(i===0||i===6)continue
    const period={schoolCode,month}
    const plan=ops('plan',period)
    const ref={...period,orderNo:'CZ-'+(280010+i)},amountCents=20000+i*5000
    ops('order',{...period,order:{...ref,amount:2000+i*500,amountCents,serial:plan.serial}})
    if(i===3)continue
    finance('receive',{...ref,amountCents,paymentRef:'BANK-'+(30123+i),note:'已核实校方审批回执并确认到账'})
    if(i!==4)ops('credit',ref)
  }
  return pending
}
