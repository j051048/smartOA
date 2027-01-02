export const operations={configure:'配置路由与计价',issue:'签发学校密钥',rotate:'轮换学校密钥',disable:'停用学校密钥'}
export type GatewayAction=keyof typeof operations
export const sceneLabels:Record<string,string>={guide:'报账引导',contract:'合同审核',voucher:'票据核验',supplement:'材料补正'}
export const failureLabels:Record<string,string>={
  INVALID_RESPONSE:'响应格式异常',INVALID_ADVICE:'建议未通过核验',TIMEOUT:'响应超时',
  THROTTLED:'请求受限',UNAVAILABLE:'服务不可用',INTERRUPTED:'服务中断',INVALID_CONFIG:'配置异常'
}
export const checks={open:'账期进行中',matched:'校方与网关已对平',mismatch:'校方与网关有差异',pending:'待核对校方月结'}
export const states={running:'已预扣',success:'已结算',released:'已退还'}
export function duration(ms:number|null){
  if(ms==null)return '—'
  return ms>=1000?(ms/1000).toLocaleString('zh-CN',{maximumFractionDigits:2})+' 秒':ms+' 毫秒'
}
type Usage={
  inputTokens:number;outputTokens:number;settled:string;released:string;revenue:string;cost:string;profit:string
}
export type Call=Usage & {
  requestId:string;scene:string;route:string;state:keyof typeof states;reason:string;hold:string;createdAt:string;elapsedMs:number|null
  model:string;version:number;unitPriceCents:number;inputPrice:number;outputPrice:number;inputCostCents:number;outputCostCents:number
  cacheHitTokens:number|null;cacheMissTokens:number|null
}
export type GatewayBoard=Usage & {
  schoolCode:string;month:string;routes:string[];route:string;enabled:boolean;unitPriceCents:number
  inputCostCents:number;outputCostCents:number;version:number;keyHint:string;keyActive:boolean;keyAt:string
  configured:boolean;serial:string;quota:string;available:string;reserved:string;calls:number;success:number
  failed:number;running:number;unpriced:number;reconciliation:keyof typeof checks;differences:string[]
  events:Call[];page:number;size:number;total:number;state:keyof typeof states|''
}
// Keep the ledger's original decimal precision, even for calls costing less than a fen.
export function amount(value:string,yuan=false){
  if(!value||!/^[-]?\d+(\.\d+)?$/.test(value))return '—'
  const negative=value.startsWith('-')
  const [units,fraction='']=value.replace(/^-/,'').split('.')
  const decimal=fraction.replace(/0+$/,'').padEnd(yuan?2:0,'0')
  return (negative?'−':'')+(yuan?'¥':'')+units.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(decimal?'.'+decimal:'')
}
export function price(text:string,unit=false){
  if(!/^(0|[1-9]\d{0,7})(\.\d{1,2})?$/.test(text))throw Error('请填写非负金额，最多保留两位小数。')
  const [whole,fraction='']=text.split('.')
  const value=Number(whole)*100+Number(fraction.padEnd(2,'0'))
  if(unit&&(value<1||value>1000000))throw Error('每积分折算单价应在 0.01 至 10,000 元之间。')
  if(!unit&&value>1000000000)throw Error('每百万 Token 采购成本不能超过 10,000,000 元。')
  return value
}
