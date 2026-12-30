import test from 'node:test'
import assert from 'node:assert/strict'
import { approvedRecords, clearanceStatus, frozenPages, readEvidence, readFrozenPage, validateEvidence, validateSheet } from '../src/archive-evidence.ts'
import { annotated } from '../src/annotated-evidence.ts'
import { downloadFrozenOriginal, downloadPackage, frozenPage, setToken } from '../src/api.ts'

const sha256 = 'ad'.repeat(32)
const claim = {
  id: 12, claimNo: 'BX-1', archiveNo: 'DA-1', revision: 2, state: 'archived', ruleVersion: 3, amountCents: 1500,
  attachments: [{id: 4, code:'invoice', name:'发票.pdf'}, {id:9, code:'receipt', name:'发票.pdf'}],
  records: [
    {revision:1, stage:1, decision:'approved'},
    {revision:2, stage:2, decision:'approved', kind:'co'},
    {revision:2, stage:1, decision:'approved', kind:'primary'},
    {revision:2, stage:2, decision:'approved', kind:'added'},
    {revision:2, stage:3, decision:'rejected'},
  ],
}
const sheet = {claim, school:'原学校', evidenceVersion:1, sha256}
const signal = new AbortController().signal
const piece = (no,kind,attachmentId=0,page=0)=>({no,kind,attachmentId,page,size:3,sha256})
function snapshot() {
  return {
    state:'sealed', format:1, claim:structuredClone(claim), school:'原学校', sha256, archiveNo:claim.archiveNo, revisionId:claim.id,
    parts:[piece(1,'original',4),piece(2,'page',4,2),piece(3,'original',9),piece(4,'reviews'),piece(5,'reviews')],
    reviews:{
      review:{claimAmountCents:claim.amountCents}, policy:{version:3}, contracts:{documents:[]},
      marks:[{
        id:4, pages:2, name:'发票.pdf', voucher:true,
        marks:[{e:{page:2,line:1,text:'原文',confidence:1,box:[.1,.2,.4,.7]}, finding:{title:'旧版高亮',level:'high'}}],
      }],
    },
    payments:[], followups:0, followupDetails:[],
  }
}

test('审批重印仅显示本版已通过的记录，保留会签、加签，旧档必须明确声明',()=>{
  assert.deepEqual(approvedRecords(claim).map(r=>r.kind),['primary','co','added'])
  assert.equal(validateSheet(sheet,claim),sheet)
  assert.equal(validateSheet({...sheet,evidenceVersion:0,sha256:''},claim).evidenceVersion,0)
  for (const invalid of [{evidenceVersion:0},{evidenceVersion:2},{sha256:''},{claim:{...claim,revision:1}}])
    assert.throws(()=>validateSheet({...sheet,...invalid},claim))
})

test('自动通过的辅助提示不显示为人工处置，正式记录须匹配本次复核结果',()=>{
  const info={key:'reference',level:'info'}, receipt={key:'receipt-1',level:'receipt'}
  const reviews={clearedKeys:['reference','receipt-1'],clearance:{history:[],formal:false}}
  assert.equal(clearanceStatus(info,reviews),'仅供参考')
  assert.equal(clearanceStatus(receipt,reviews),'未记录处置')
  reviews.clearance.history.push({item:receipt})
  assert.equal(clearanceStatus(receipt,reviews),'已处置')
  reviews.clearance.formal=true
  reviews.clearedKeys=['reference']
  assert.equal(clearanceStatus(receipt,reviews),'未处置')
})

test('同名附件按冻结编号区分，审核正文允许分片，缺页保留原页码',()=>{
  const data = snapshot()
  const latest = {...claim, attachments:[], ruleVersion:5}
  const {pages,missing} = frozenPages(validateEvidence(data,latest))
  assert.deepEqual(pages.map(p=>[p.file.id,p.index,p.part.no]),[[4,2,2]])
  assert.deepEqual(missing,['发票.pdf 第 1 页','发票.pdf'])
  assert.equal(pages[0].file.marks[0].finding.title,'旧版高亮')
})

test('拒绝串单、跨版本及损坏清单，不把失败降级成历史资料',()=>{
  const invalid = [
    d=>d.archiveNo='DA-2',d=>d.revisionId++,d=>d.format++,d=>d.claim.amountCents++,
    d=>d.reviews.policy.version++,d=>d.parts[1].no=3,d=>d.parts[0].sha256='bad',
    d=>d.parts[1].attachmentId=2,d=>d.parts.pop() && d.parts.pop(),
    d=>d.reviews.marks.push(d.reviews.marks[0]),d=>d.parts.push(piece(6,'page',4,2)),
    d=>d.state='damaged',d=>d.state='legacy',
  ]
  for(const change of invalid) {
    const data=snapshot()
    change(data)
    assert.throws(()=>validateEvidence(data,claim))
  }
  for(const state of ['damaged','legacy']) {
    const data={...snapshot(),state,format:0,sha256:'',reviews:null,parts:[],claim:null}
    assert.equal(validateEvidence(data,claim).state,state)
  }
})

function mockSession(t,fetch) {
  const saved = {fetch:globalThis.fetch, document:globalThis.document, createImageBitmap:globalThis.createImageBitmap}
  setToken('test')
  globalThis.fetch=fetch
  t.after(()=>{setToken();Object.assign(globalThis,saved)})
}

test('归档标注 PDF 仅读取冻结图片，按旧坐标绘制红框并标明摘要，不访问实时复核',async t=>{
  const paths=[], labels=[], boxes=[]
  mockSession(t,async (path,options)=>{
    paths.push(path)
    assert.equal(options.cache,'no-store')
    return path.endsWith('/archive-evidence') ? Response.json(snapshot())
      : new Response('jpg',{headers:{'content-type':'image/jpeg'}})
  })
  const ctx={fillText(value){labels.push(value)},strokeRect(...args){boxes.push([this.strokeStyle,...args])},drawImage(){},fillRect(){}}
  globalThis.document={createElement:()=>({getContext:()=>ctx,toBlob:cb=>cb(new Blob(['jpg'],{type:'image/jpeg'}))})}
  globalThis.createImageBitmap=async()=>({width:1000,height:1000,close(){}})
  const data=await readEvidence(claim,signal)
  const {blob,missing}=await annotated(sheet,data,signal,()=>{})
  assert.equal(blob.type,'application/pdf')
  assert.equal(missing.length,2)
  assert.equal(boxes.length,1)
  assert.equal(boxes[0][0],'#be2834')
  assert.ok(labels.includes('旧版高亮'))
  assert.ok(labels.some(v=>v.includes(sha256.slice(0,16))))
  assert.deepEqual(paths,['/api/v1/claims/12/archive-evidence','/api/v1/claims/12/archive-evidence/parts/2'])
})

test('新档缺页、摘要不符或者快照缺失时不回退请求实时资料',async t=>{
  let requests=0
  mockSession(t,async()=>{requests++;throw new Error('unexpected request')})
  const data=snapshot()
  await assert.rejects(readFrozenPage(data,4,1,signal),/未生成预览/)
  await assert.rejects(readFrozenPage(data,9,2,signal),/未生成预览/)
  data.parts=data.parts.filter(p=>p.kind!=='page')
  await assert.rejects(annotated(sheet,data,signal,()=>{}),/未保存/)
  await assert.rejects(annotated(sheet,null,signal,()=>{}),/不符/)
  await assert.rejects(annotated({...sheet,sha256:'f'.repeat(64)},data,signal,()=>{}),/不符/)
  assert.equal(requests,0)
})

test('高亮原文查看按附件编号和原页号定位冻结部件，不使用重排页号',async t=>{
  const urls=[]
  mockSession(t,async path=>{
    urls.push(path)
    return new Response('jpg',{headers:{'content-type':'image/jpeg'}})
  })
  const image=await readFrozenPage(snapshot(),4,2,signal)
  assert.equal(image.size,3)
  assert.deepEqual(urls,['/api/v1/claims/12/archive-evidence/parts/2'])
})

test('冻结页响应校验类型和长度，拦截原件及整包下载的错误响应和切换账号',async t=>{
  mockSession(t,async()=>new Response('invalid',{headers:{'content-type':'text/html'}}))
  await assert.rejects(frozenPage(12,2,7,signal))
  await assert.rejects(downloadPackage(12,'DA-1',signal))
  await assert.rejects(downloadFrozenOriginal(12,1,'票据.pdf',signal))
  globalThis.fetch=async()=>new Response('jpg',{headers:{'content-type':'image/jpeg'}})
  await assert.rejects(frozenPage(12,2,10,signal))
  globalThis.fetch=async()=>{setToken('other');return new Response('zip',{headers:{'content-type':'application/zip'}})}
  await assert.rejects(downloadPackage(12,'DA-1',signal),/登录状态/)
})
