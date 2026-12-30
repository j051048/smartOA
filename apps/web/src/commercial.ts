import { commercialPath } from './school-billing.ts'
export const licensePath = commercialPath+'/license'
export const orderPath = commercialPath+'/orders'
export const approvalPath = 'commercial/approvals'
export const orderLabels = { pending:'待校领导审批', approved:'已通过 · 待发放', rejected:'已驳回', granted:'已发放' }

export type Grant = {
  kind:'plan'|'credit'; serial:string; schoolCode:string; contract:string; plan:string; month:string
  amount:number; priceVersion:string; orderNo:string; paymentRef:string; amountCents:number
  inputPrice:number; outputPrice:number; guide:number; invoice:number; receipt:number; contractPrice:number
  version:number; importedAt:string
}
export type Order = {
  orderNo:string; month:string; serial:string; amount:number; amountCents:number; reason:string
  creator:string; createdAt:string; state:keyof typeof orderLabels
  reviewer:string; note:string; reviewedAt:string; paymentRef:string
}
export type LicenseView = {
  schoolCode:string; schoolName:string; configured:boolean; managed:boolean; month:string; currentMonth:string
  active:boolean; plans:Grant[]; grants:Grant[]; orders:Order[]; nextMonth:string
}
export const orderDraft = ()=>({amount:'',yuan:'',reason:''})

export function creditInput(month:string, draft:ReturnType<typeof orderDraft>, requestId:string) {
  const amount=Number(draft.amount)
  if(!/^[1-9]\d{0,8}$/.test(draft.amount) || amount>100_000_000)
    throw Error('请填写 1 至 100,000,000 的整数积分。')
  if(!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(draft.yuan))
    throw Error('请用元填写金额，最多两位小数。')
  const [whole,fraction='']=draft.yuan.split('.')
  const amountCents=Number(whole)*100+Number(fraction.padEnd(2,'0'))
  if(amountCents<1||amountCents>100_000_000)throw Error('金额范围为 0.01 至 1,000,000 元。')
  const reason=draft.reason.trim()
  if(!reason||[...reason].length>200)throw Error('请填写 1 至 200 字的充值原因。')
  return {requestId,month,amount,amountCents,reason}
}

export function approvalInput(item:Order, action:'approve'|'reject', text:string){
  if(item.state!=='pending')throw Error('订单状态已改变，请刷新后核对。')
  const note=text.trim()
  if(!note||[...note].length>200)throw Error('请填写 1 至 200 字的审批意见。')
  return {orderNo:item.orderNo,action,note}
}

export function orderReceipt(schoolCode:string, item:Order) {
  if(item.state!=='approved'||!schoolCode)throw Error('请下载本校已通过且未发放的订单。')
  const {serial,month,orderNo,amount,amountCents}=item
  return {schoolCode,serial,month,orderNo,amount,amountCents}
}

export function saveOrder(schoolCode:string, item:Order){
  const order=orderReceipt(schoolCode,item)
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([JSON.stringify(order,null,2)],{type:'application/json'}))
  a.download=('充值订单-'+order.orderNo+'.json').replace(/[\\/:*?"<>|]/g,'_')
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),2000)
}

// Read only the signed envelope. Never send a signing key or an unrelated selected file.
export async function grantFile(file:Blob) {
  if(!file.size||file.size>16*1024)throw Error('请选择不超过 16 KiB 的授权文件。')
  let raw:string
  try {
    raw=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
    const input=JSON.parse(raw)
    if(Object.keys(input).sort().join(',')!=='payload,signature'||!['payload','signature'].every(key=>
      typeof input[key]==='string' && /^[a-zA-Z0-9_-]+$/.test(input[key])))throw Error()
    // Only forward the two allowed values after checking the envelope.
    return JSON.stringify({payload:input.payload,signature:input.signature})
  } catch {
    throw Error('文件格式有误，请选择签发方提供的完整 JSON 授权文件。')
  }
}
