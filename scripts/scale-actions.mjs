// Stress the actual HTTP handlers, then reconcile using independent SQL and spreadsheet readers.
import assert from 'node:assert/strict'
import {randomUUID,randomBytes} from 'node:crypto'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {samplePdf} from '../apps/miniapp/scripts/sample-pdf.mjs'

const roles=['head','finance','leader','principal']
const peak=process.argv.includes('--peak')
const n=peak?500:32, amountCents=12850
const vote=stage=>({stage,decision:'approved',opinion:'隔离审批验收'})
const page='claims/archive/page?',exportPath='claims/archive/export'
const business='claims/'

// Preserve object offsets by adding PDF comments directly before the cross-reference table.
// A low-compressibility original exercises the multi-block encrypted download on the real DB.
function largeVoucher(revision){
  const doc=samplePdf(revision).toString('ascii')
  const offset=doc.indexOf('xref\n')
  assert.ok(offset>0)
  const padding=randomBytes(1024*1024).toString('base64').replace(/.{1,120}/g,line=>'%'+line+'\n')
  return Buffer.from(doc.slice(0,offset)+padding+doc.slice(offset).replace('startxref\n'+offset,'startxref\n'+(offset+padding.length)))
}
async function approvals({api,measure,sql,report,health,log}) {
  const options=()=>api('teacher','budgets/options')
  let b=await options()
  if(!b.version) {
    const limitCents=500000000
    await api('finance','budgets',{year:b.year,baseVersion:0,limitCents,reason:'隔离并发预算',warningPercent:80,
      units:[{unitId:b.unitId,limitCents,projects:[{code:'LOAD-01',name:'隔离性能样本',limitCents}]}]})
    b=await options()
  }
  const project=b.projects.find(p=>p.code==='LOAD-01')
  assert.ok(project&&project.balance.availableCents>n*amountCents)
  const {ruleVersion}=await api('teacher','reimbursements/precheck',{category:'procurement',amountCents})
  const docs=[],forms=[],run=Date.now()
  await measure('submit',n,8,async i=>{
    const input=new FormData()
    input.append('file',new Blob([i===0?largeVoucher(run):samplePdf(run+i)],{type:'application/pdf'}),'demo-'+i+'.pdf')
    const file=await api('teacher','attachments',input)
    forms[i]={budgetYear:b.year,budgetVersion:b.version,projectCode:project.code,category:'procurement',
      amountCents,ruleVersion,materialCodes:['voucher'],attachmentIds:[file.id],requestId:randomUUID(),
      title:'隔离并发测试 '+run+'-'+i,description:'本机合成验收材料'}
    docs[i]=await api('teacher','claims',forms[i])
    assert.equal(docs[i].budget.state,'held')
  },false)
  assert.equal(new Set(docs.map(x=>x.id)).size,n)
  const path=i=>business+docs[i].id+'/decisions'
  await api('other',path(0),vote(1),403)
  await api('principal',path(0),vote(4),[403,409])
  const replays=await Promise.all(Array.from({length:32},()=>api('teacher','claims',forms[0])))
  assert.ok(replays.every(d=>d.id===docs[0].id))
  const balance=async()=> (await options()).projects.find(p=>p.code===project.code).balance
  const before=project.balance
  assert.equal((await balance()).heldCents,before.heldCents+n*amountCents)
  for(let stage=1;stage<=4;stage++){
    const actor=roles[stage-1]
    if(stage===2){
      const pending='claims?scope=pending&page=1&size=12'
      const getPage=async()=>{
        const data=await api('finance',pending)
        report.queueSize=data.total
        assert.ok(data.total>=n)
        assert.equal(data.items.length,12)
        assert.ok(data.items.every(row=>data.briefs[row.id] && row.canDecide))
      }
      await measure('pendingCold',1,1,getPage,false)
      await measure('pendingWarm',12,2,getPage)
      await api('teacher',pending,null,403)
      if(peak) {
        const read=async i=>{
          switch(i%5){
            case 0: return getPage()
            case 1: assert.equal((await api('finance',page+'keyword=DA-S00000000001')).total,1); break
            case 2: assert.ok((await api('teacher','workbench?view=home')).claimTotals); break
            case 3: {
              const other=await api('other','workbench?view=home')
              assert.deepEqual(other.pending,[])
              assert.ok(other.mine.every(r=>!r.title.includes('隔离并发测试')))
              break
            }
            case 4: assert.ok((await api('teacher','budgets/options')).version); break
          }
        }
        for(const clients of [50,100,200]) await measure('mixed'+clients,clients*2,clients,read,false)
        const minutes=Number(process.argv.find(s=>s.startsWith('--minutes='))?.split('=')[1]||0)
        if(Number.isInteger(minutes)&&minutes>0&&minutes<=60){
          const {sustained}=await import('./scale-stability.mjs')
          await sustained({minutes,measure,read,report,health,log})
        }
      }
    }
    if(stage===4){
      const results=[]
      await measure('sameFinal',64,64,async i=>{
        results[i]=await api(actor,path(0),vote(stage),[200,409])
      },false)
      assert.equal(results.filter(r=>r.status===200).length,1)
      assert.equal(results.filter(r=>r.status===409).length,63)
      const final=results.find(r=>r.status===200).value
      assert.equal(final.records.length,4)
      assert.equal(final.budget.state,'spent')
      console.log('PASS 64 competing final decisions, 1 commit and 63 stale requests refused')
    }
    const count=stage===4?n-1:n
    await measure('stage'+stage,count,Math.min(32,count),async i=>{
      const result=await api(actor,path(stage===4?i+1:i),vote(stage))
      assert.equal(result.records.length,stage)
      assert.equal(result.state,stage===4?'archived':'in_review')
      assert.equal(result.budget.state,stage===4?'spent':'held')
    },false)
  }
  const after=await balance()
  assert.equal(after.heldCents,before.heldCents)
  assert.equal(after.spentCents,before.spentCents+n*amountCents)
  assert.equal(after.availableCents,before.availableCents-n*amountCents)
  const ids=docs.map(d=>d.id)
  assert.ok(ids.every(x=>Number.isSafeInteger(x)&&x>0))
  const counts=sql(['campus_archive','campus_approval_record','campus_budget_entry','campus_archive_evidence'].map(t=>
    'SELECT COUNT(*) FROM '+t+' WHERE school_id=1 AND revision_id IN ('+ids.join(',')+')').join(';\n'))
  assert.deepEqual(counts.split(/\s+/).map(Number),[n,n*4,n*2,n])
  // Conversions do not free funds. Every concurrently inserted terminal entry
  // must preserve the post-reservation balance, including after an HTTP replay.
  const at=sql('SELECT MIN(available_after_cents),MAX(available_after_cents) FROM campus_budget_entry WHERE school_id=1 AND phase=2 AND revision_id IN ('+ids.join(',')+')')
  assert.deepEqual(at.split(/\s+/).map(Number),[after.availableCents,after.availableCents])
  console.log('PASS each archived revision preserved the exact reserved project balance')
  const trial={category:'service',amountCents}
  const {simulation}=await api('teacher','reimbursements/precheck',trial)
  assert.deepEqual(simulation.steps,['部门负责人','财务人员','分管领导','校领导'])
  assert.deepEqual(simulation.preference,{category:'procurement',projectCode:project.code,count:20,sampled:20})
  assert.equal((await api('other','reimbursements/precheck',trial)).simulation.preference,null)
  assert.deepEqual(await balance(),after)
  console.log('PASS private recent project hints and read-only workflow trial')
  const notices=(await api('teacher','notifications')).items
  assert.equal(notices.filter(t=>t.claimNo===docs[0].claimNo&&t.kind==='archived').length,1)
  const record=business+docs[0].id+'/archive-evidence'
  const seal=await api('finance',record)
  await api('other',record+'/package',null,403)
  const zip=await api('finance',record+'/package')
  assert.ok(zip.length>1024*1024)
  const verifyZip=bytes=>execFileSync('python',['-B','-c','import io,runpy,sys;runpy.run_path("scripts/verify-archive.py")["verify"](io.BytesIO(sys.stdin.buffer.read()),sys.argv[1])',seal.sha256],
    {windowsHide:true,input:bytes,stdio:['pipe','inherit','inherit']})
  verifyZip(zip)
  // The two package slots shed excess traffic before starting additional read transactions.
  const responses=[]
  await measure('downloadBurst',8,8,async i=>{
    responses[i]=await api('finance',record+'/package',null,[200,409])
  },false)
  const delivered=responses.filter(r=>r.status===200)
  assert.ok(delivered.length>0)
  for(const response of delivered)verifyZip(response.value)
  for(const response of responses.filter(r=>r.status===409))
    assert.match(JSON.stringify(response.value),/打包繁忙/)
  verifyZip(await api('finance',record+'/package'))
  report.packages={bytes:zip.length,completed:delivered.length,busy:responses.length-delivered.length,retry:true}
  console.log('PASS multi-block ZIP, overload and retry',JSON.stringify(report.packages))
  console.log('PASS 32 replays,',n,'archives,',n*4,'signatures,',n*2,'journal entries, one final notification, verified ZIP')
  if(!peak)return
  // Interleave independent conversions with writes that actually change headroom.
  // Every journal row is independently replayed in insertion order, not just the net sum.
  const mixed=[], count=8
  const create=async i=>{
    const input=new FormData()
    input.append('file',new Blob([samplePdf(run+n+i)],{type:'application/pdf'}),'mixed-'+i+'.pdf')
    const file=await api('teacher','attachments',input)
    mixed[i]=await api('teacher','claims',{...forms[1],attachmentIds:[file.id],amountCents:amountCents+i,
      title:'隔离交错审批 '+run+'-'+i,requestId:randomUUID()})
  }
  const sign=(i,stage,reject=false)=>api(roles[stage-1],business+mixed[i].id+'/decisions',
    reject?{stage,decision:'rejected',opinion:'隔离测试释放预算'}:vote(stage))
  await Promise.all(Array.from({length:2*count},async(_,i)=>{
    await create(i)
    for(let stage=1;stage<4;stage++)await sign(i,stage)
  }))
  await Promise.all(Array.from({length:3*count},async(_,k)=>{
    const index=Math.floor(k/3),kind=k%3
    if(kind===2) return create(2*count+index)
    const d=await sign(index+kind*count,4,kind===1)
    assert.equal(d.budget.state,kind===1?'released':'spent')
  }))
  await Promise.all(mixed.slice(2*count).map((_,i)=>sign(2*count+i,1,true)))
  const keys=mixed.map(d=>d.id)
  assert.equal(new Set(keys).size,3*count)
  assert.ok(keys.every(k=>Number.isSafeInteger(k)&&k>0))
  const entries=sql('SELECT revision_id,kind,available_after_cents FROM campus_budget_entry WHERE school_id=1 AND revision_id IN ('+keys.join(',')+') ORDER BY id')
  let remaining=after.availableCents
  const events=keys.map(()=>[])
  for(const row of entries.split(/\r?\n/)){
    const [key,kind,balance]=row.split('\t'),i=keys.indexOf(Number(key))
    events[i].push(kind)
    remaining+=(kind==='hold'?-1:kind==='release'?1:0)*(amountCents+i)
    assert.equal(Number(balance),remaining,'Every write must see all earlier holds and releases')
  }
  events.forEach((pair,i)=>assert.deepEqual(pair,['hold',i<count?'spend':'release']))
  const end=await balance()
  assert.equal(end.heldCents,after.heldCents)
  assert.equal(end.availableCents,remaining)
  assert.equal(end.spentCents-after.spentCents,after.availableCents-remaining)
  report.interleaved={holds:keys.length,spent:count,released:2*count,entries:keys.length*2}
  console.log('PASS interleaved holds, releases and shared-lock final approvals',JSON.stringify(report.interleaved))
}

function checkSheet(file,first,last){
  const code=`from openpyxl import load_workbook
import sys,io
book=load_workbook(io.BytesIO(sys.stdin.buffer.read()),read_only=True,data_only=True)
from decimal import Decimal
rows=list(book.worksheets[0].values)
ledger=rows[1:-1]
assert rows[-1][0]=='合计' and Decimal(str(rows[-1][6]))==sum(Decimal(str(r[6])) for r in ledger)
assert len(ledger)==2000 and len({r[0] for r in ledger})==2000
assert ledger[0][0]==sys.argv[1] and ledger[-1][0]==sys.argv[2]
assert sum(1 for row in book.worksheets[1].values)==8001`
  execFileSync('python',['-B','-c',code,first,last],{windowsHide:true,input:file,stdio:['pipe','inherit','inherit']})
}
// Launch the actual local image recognizer, using only the synthetic voucher fixture.
// Check that it was active during the export and that the independently parsed total agrees.
async function whileRecognizing(action,report){
  const started=performance.now()
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(SYSTEMROOT|WINDIR|PATH|PATHEXT|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMDATA|HOMEDRIVE|HOMEPATH)$/i.test(key)))
  const child=spawn(resolve('.local/ocr-venv/Scripts/python.exe'),['-B','-m','services.risk.finance_worker','invoice'],
    {env,windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:120000})
  const closed=once(child,'close')
  let data=[]
  child.stdout.on('data',part=>data.push(part))
  try{
    await once(child,'spawn')
    child.stdin.end(readFileSync('output/智能财务复核联调/invoice.png'))
    const before=performance.now()
    await action()
    const elapsed=performance.now()-before
    assert.equal(child.exitCode,null,'OCR worker did not overlap both exports')
    const [code]=await closed
    assert.equal(code,0)
    const invoice=JSON.parse(Buffer.concat(data).toString('utf8'))
    assert.equal(invoice.kind,'invoice')
    assert.equal(invoice.totalCents,200000)
    report.overlap={exportMs:Math.round(elapsed),ocrMs:Math.round(performance.now()-started),rows:4000}
    console.log('PASS image recognition during XLSX export',JSON.stringify(report.overlap))
  }finally{
    if(child.exitCode===null)child.kill()
    await closed.catch(()=>{})
  }
}

async function ledger({api,measure,sql,report}) {
  // Fixed cutoff excludes all approval traffic. There are no user-entered passwords or real documents here.
  const filter={start:'2024-01-01',end:'2024-12-31'}
  const query=new URLSearchParams(filter).toString()
  const fetchPage=(p)=>api('finance',page+query+'&size=50&page='+p)
  const all=await fetchPage(1)
  if(process.argv.includes('--large')) {
    const big=await api('finance',page+'start=2023-01-01&end=2024-12-31&size=50')
    assert.equal(big.total,500000)
    assert.equal(big.items.length,50)
    await measure('extendedLookup',100,20,async()=>{
      const doc=await api('finance',page+'keyword=DA-L00000000001')
      assert.deepEqual(doc.items.map(item=>item.id),[1000001])
    })
  }
  assert.equal(all.total,100000)
  assert.equal(all.totalCents,sql('SELECT SUM(amount_cents) FROM campus_claim_revision WHERE id BETWEEN 100000 AND 199999'))
  assert.equal(all.items[0].id,199999)
  const last=all.items.at(-1)
  const next=await api('finance',page+query+'&size=50&page=2&snapshot='+all.snapshot+'&afterId='+last.id+'&afterTime='+Date.parse(last.archivedAt))
  assert.deepEqual(next.items,(await fetchPage(2)).items)
  assert.equal(next.totalCents,all.totalCents)
  await api('finance',page+query+'&page=2&afterId='+last.id,null,400)
  await api('other',page+'keyword=da-s00000000001').then(r=>assert.equal(r.total,0))
  await measure('firstPage',10,2,async()=>assert.equal((await fetchPage(1)).items.length,50))
  await measure('lastPage',5,1,async()=>assert.equal((await fetchPage(2000)).items.at(-1).id,100000))
  await measure('lookup',5,1,async()=>{
    const exact=await api('finance',page+'keyword=DA-S00000000001')
    assert.equal(exact.total,1)
    assert.equal(exact.items[0].id,100001)
  })
  const zh=await api('finance',page+'keyword='+encodeURIComponent('历史材料采购 BX-S00000000001'))
  assert.deepEqual(zh.items.map(r=>r.id),[100001])
  const terms=encodeURIComponent('已归档 DA-S00000000001')
  const hit=await api('finance',page+'terms='+terms)
  assert.deepEqual(hit.items.map(r=>r.id),[100001])
  assert.equal((await api('other',page+'terms='+terms)).total,0)
  await api('finance',page+'terms='+terms+'&keyword=X',null,400)
  const history=page+query+'&scope=processed&state=archived&size=50'
  await measure('processed',5,1,async()=>{
    const processed=await api('finance',history+'&page=2000')
    assert.equal(processed.total,100000)
    assert.equal(processed.items.at(-1).id,100000)
    assert.equal(processed.totalCents,all.totalCents)
  })
  const done=await api('finance',history)
  const bound=done.items.at(-1)
  const continuation=await api('finance',history+'&page=2&snapshot='+done.snapshot+'&afterId='+bound.id)
  assert.deepEqual(continuation.items,(await api('finance',history+'&page=2')).items)
  assert.equal(continuation.total,done.total)
  assert.equal(continuation.totalCents,done.totalCents)
  const shortPage=await api('finance',page+query+'&scope=processed&size=97&page=1031')
  assert.deepEqual(shortPage.items.map(r=>r.id),Array.from({length:100000%97},(_,i)=>100000+100000%97-1-i))
  assert.equal((await api('finance',history+'&page=2001')).items.length,0)
  assert.deepEqual((await api('finance',history+'&keyword=DA-S00000000001')).items.map(r=>r.id),[100001])
  assert.equal((await api('head',history)).total,0)
  await api('teacher',history,null,403)
  const teacher=await api('other',page+query)
  assert.equal(teacher.total,0)
  await api('finance',page+'size=101',null,400)
  await api('finance',page+'category=bad',null,400)
  assert.equal((await api('finance',page+query+'&category=travel')).total,20000)
  assert.equal((await api('finance',page+query+'&keyword=%25')).total,0)
  await api('finance',exportPath,{filter:{...filter,batch:1,snapshot:all.snapshot,total:99999}},409)
  // Read both ends of the same frozen export in separate requests.
  const before=Number(sql('SELECT COALESCE(MAX(id),0) FROM campus_audit'))
  assert.ok(Number.isSafeInteger(before) && before>=0)
  const exports=[]
  const download=()=>measure('excel2000',2,1,async i=>{
    exports[i]=await api('finance',exportPath,{filter:{...filter,batch:i?50:1,snapshot:all.snapshot,total:all.total}})
  },false)
  if(process.argv.includes('--large'))await whileRecognizing(download,report)
  else await download()
  const code=n=>'DA-S'+String(n).padStart(11,'0')
  checkSheet(exports[0],code(99999),code(98000))
  checkSheet(exports[1],code(1999),code(0))
  const logged=sql(`SELECT object_id FROM campus_audit WHERE school_id=1 AND event_code='archive_export'
    AND id>${before} AND actor_id=(SELECT id FROM campus_user WHERE school_id=1 AND staff_code='finance')
    ORDER BY object_id`).split(/\s+/).map(Number)
  assert.deepEqual(logged,Array.from({length:4000},(_,i)=>i<2000?100000+i:196000+i),'wrong export audit records')
  report.exportAudit={verified:logged.length,distinct:new Set(logged).size}
  console.log('PASS every exported revision has exactly one new finance audit')
  console.log('PASS first and last export batches, 4000 unique claims and 16000 approval rows, no unauthorized archive')
}

export async function verify(ctx) {
  await approvals(ctx)
  await ledger(ctx)
}
