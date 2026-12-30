import { ApiError, request, documentPage, frozenPage } from './api.ts'
import type { Claim } from './office'
import { validEvidence, type ContractDoc } from './contract-review.ts'
import { validate, type Result } from './finance-review.ts'
import { layout } from './voucher.ts'
import { evidencePdf } from './archival.ts'
import { frozenPages, type MarkedFile, type Sealed, type Sheet } from './archive-evidence.ts'

const colors = { high:'#be2834', medium:'#b46a07', manual:'#b46a07', low:'#1263a0' }
const W = 1654, H = 2340
const ink = '#132f45'

async function paint(page: Blob, sheet: Sheet, file: MarkedFile, index: number, omitted: number) {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new ApiError('当前浏览器无法生成凭证。')
  function text(content: string,x: number,y: number,size: number,max: number,color=ink,bold=false) {
    ctx!.font = (bold ? 'bold ' : '') + size + 'px "Microsoft YaHei",sans-serif'
    ctx!.fillStyle = color
    ctx!.fillText(content,x,y,max)
  }
  ctx.fillStyle = 'white'
  ctx.fillRect(0,0,W,H)
  text('财务复核  /  标注凭证',68,91,42,580,ink,true)
  text(sheet.claim.archiveNo!,860,91,32,710)
  text(file.name,68,158,31,1250)
  text('原件第 ' + index + ' / ' + file.pages + ' 页',1320,158,28,280)
  const bmp = await createImageBitmap(page)
  const scale = Math.min((W-144)/bmp.width,1770/bmp.height)
  const w = bmp.width*scale, h = bmp.height*scale, x=(W-w)/2, y=200+(1770-h)/2
  try { ctx.drawImage(bmp,x,y,w,h) } finally { bmp.close() }
  const marks = file.marks.filter(m => m.e.page===index && validEvidence(m.e,file.pages))
  for (const {e,finding} of marks) {
    const [l,t,r,b] = e.box
    ctx.strokeStyle = colors[finding.level]
    ctx.lineWidth = 3
    ctx.fillStyle = ctx.strokeStyle + '16'
    ctx.fillRect(x+w*l,y+h*t,w*(r-l),h*(b-t))
    ctx.strokeRect(x+w*l,y+h*t,w*(r-l),h*(b-t))
  }
  ctx.fillStyle = '#eff5f8'
  ctx.fillRect(60,2010,W-120,200)
  text(marks.length ? '原文定位  ·  ' + marks.length + ' 处' : '本页没有可定位的坐标，请核对原件',90,2064,30,690,ink,true)
  text('蓝框  定位',840,2064,28,200,colors.low)
  text('橙框  关注',1080,2064,28,200,colors.medium)
  text('红框  预警',1320,2064,28,200,colors.high)
  const unique = [...new Set(marks.map(m => m.finding.title))]
  for (let i=0;i<Math.min(8,unique.length);i++) {
    const item = i===7 && unique.length>8 ? '另有 ' + (unique.length-7) + ' 类，详见系统复核记录' : unique[i]
    text(item,90+(i%4)*365,2130+Math.floor(i/4)*53,26,338)
  }
  text(sheet.evidenceVersion === 1
    ? '归档快照  ·  SHA-256 前 16 位 ' + sheet.sha256.slice(0,16) + '  ·  复核结论见电子档案'
    : '历史单据未保存快照。本凭证依据现存材料生成，可能与归档时不同。',68,2276,26,1130)
  if(omitted) text('另有 '+omitted+' 项无可用预览',1240,2276,26,350,colors.medium)
  const jpg = await new Promise<Blob>((resolve,reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new ApiError('凭证图像生成失败。')), 'image/jpeg',0.94))
  canvas.width = canvas.height = 0
  return jpg
}

async function legacyPages(claim: Claim, signal: AbortSignal) {
  const base = 'claims/' + claim.id
  const review = validate(await request<Result>(base+'/review',undefined,undefined,signal),claim)
  const contracts = claim.attachments.some(f=>f.code==='contract')
    ? await request<{scope:string; documents:ContractDoc[]}>(base+'/contracts',undefined,undefined,signal) : null
  if (contracts && contracts.scope!=='full') throw new ApiError('无权查看合同原文。')
  const files: MarkedFile[] = [], missing: string[] = []
  for (const file of claim.attachments) {
    const v = review.documents.find(d=>d.id===file.id)
    const c = contracts?.documents.find(d=>d.id===file.id)
    if (c?.state==='ready' && c.analysis && c.pages) {
      files.push({...file,pages:c.pages,voucher:false,
        marks:c.analysis.findings.flatMap(finding=>finding.evidence.map(e=>({e,finding})))})
    } else if (v?.state==='ready' && v.kind!=='unknown' && v.pages) {
      files.push({...file,pages:v.pages,voucher:true,marks:layout(v,review).marks})
    } else if (c || ['invoice','receipt','contract','voucher','acceptance'].includes(file.code)) missing.push(file.name)
  }
  const pages = files.flatMap(file => Array.from({length:file.pages}, (_,i) => ({ file, index:i+1, part:null })))
  return { pages, missing }
}

export async function annotated(sheet: Sheet, snapshot: Sealed | null, signal: AbortSignal, progress: (value:string)=>void) {
  const { claim } = sheet
  if (!snapshot && sheet.evidenceVersion !== 0 || snapshot && (sheet.evidenceVersion !== 1 ||
    snapshot.sha256 !== sheet.sha256 || snapshot.archiveNo !== claim.archiveNo))
    throw new ApiError('归档快照与审批单不符，请重新校验。')
  const { pages, missing } = snapshot ? frozenPages(snapshot) : await legacyPages(claim, signal)
  if (!pages.length) throw new ApiError(snapshot ? '归档时未保存可标注的识别页，请在电子档案中下载原件。'
    : '暂无可用的发票、签收单或合同识别页，请下载原件。')
  const images: Blob[] = []
  let bytes = 0
  for (const {file, index, part} of pages) {
    signal.throwIfAborted()
    progress('正在生成 ' + (images.length+1) + ' / ' + pages.length)
    const src = part ? await frozenPage(claim.id,part.no,part.size,signal)
      : await documentPage(claim.id,file.id,index,signal,file.voucher)
    const image = await paint(src,sheet,file,index,missing.length)
    bytes += image.size
    if (bytes>96*1024*1024) throw new ApiError('标注副本超过 96 MB，请分份下载原件。')
    images.push(image)
  }
  return { blob:evidencePdf(images,W,H), missing }
}
