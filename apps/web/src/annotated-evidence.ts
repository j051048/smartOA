import { ApiError, request, documentPage } from './api'
import type { Claim } from './office'
import { validEvidence, type ContractDoc, type Evidence, type Finding } from './contract-review'
import { validate, type Result } from './finance-review'
import { layout } from './voucher'
import { evidencePdf } from './archival'

type Mark = { e: Evidence; finding: Pick<Finding, 'title'|'level'> }
type File = { id: number; name: string; pages: number; marks: Mark[]; voucher: boolean }
const colors = { high:'#be2834', medium:'#b46a07', manual:'#b46a07', low:'#1263a0' }
const W = 1654, H = 2340
const ink = '#132f45'

async function paint(page: Blob, archive: string, file: File, index: number, omitted: number) {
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
  text(archive,860,91,32,710)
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
  text('按归档单据关联的原文和识别坐标生成。人工修正、风险结论以系统复核记录为准。',68,2276,26,1130)
  if(omitted) text('另有 '+omitted+' 份无可用预览',1240,2276,26,350,colors.medium)
  const jpg = await new Promise<Blob>((resolve,reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new ApiError('凭证图像生成失败。')), 'image/jpeg',0.94))
  canvas.width = canvas.height = 0
  return jpg
}

export async function annotated(claim: Claim, signal: AbortSignal, progress: (value:string)=>void) {
  const base = 'claims/' + claim.id
  const review = validate(await request<Result>(base+'/review',undefined,undefined,signal),claim)
  const contracts = claim.attachments.some(f=>f.code==='contract')
    ? await request<{scope:string; documents:ContractDoc[]}>(base+'/contracts',undefined,undefined,signal) : null
  if (contracts && contracts.scope!=='full') throw new ApiError('无权查看合同原文。')
  const files: File[] = [], missing: string[] = []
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
  const pages = files.reduce((n,f)=>n+f.pages,0)
  if (!pages) throw new ApiError('暂无可用的发票、签收单或合同识别页，请下载原件。')
  const images: Blob[] = []
  let bytes = 0
  for (const file of files) for (let i=1;i<=file.pages;i++) {
    signal.throwIfAborted()
    progress('正在生成 ' + (images.length+1) + ' / ' + pages)
    const src = await documentPage(claim.id,file.id,i,signal,file.voucher)
    const image = await paint(src,claim.archiveNo!,file,i,missing.length)
    bytes += image.size
    if (bytes>96*1024*1024) throw new ApiError('标注副本超过 96 MB，请分份下载原件。')
    images.push(image)
  }
  return { blob:evidencePdf(images,W,H), missing }
}
