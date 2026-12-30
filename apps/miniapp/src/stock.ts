import { parseCents, formatCents } from './domain.ts'
import type { StockLine, StockRow, StockMovement, PurchaseInput } from '../../shared/purchases'

export type StockAction='stockIn'|'issue'|'count'
export type Inbound = { name:string; spec:string; unit:string; quantity:string; amount:string }
export const newLine=(cents?:number):Inbound=>({
  name:'',spec:'',unit:'',quantity:'',amount:cents ? formatCents(cents).replace(/,/g,'') : '',
})

export function milli(text:string, allowZero=false) {
  const input=text.trim()
  if(!/^\d{1,7}(?:\.\d{1,3})?$/.test(input)) return null
  const [whole,part='']=input.split('.')
  const value=Number(whole)*1000 + Number(part.padEnd(3,'0'))
  return (allowZero || value>0) && value<=1_000_000_000 ? value : null
}
export function quantity(milli:number,showPlus=false) {
  return (showPlus && milli>0 ? '+' : '') + String(milli/1000)
}

export function inbound(rows:Inbound[],total:number):StockLine[] {
  if(!rows.length || rows.length>30) throw Error('每批请登记 1 至 30 行物资。')
  const seen=new Set<string>()
  const lines=rows.map(({name,spec,unit,quantity,amount},i)=>{
    const title='第 '+(i+1)+' 行'
    const quantityMilli=milli(quantity)
    const amountCents=parseCents(amount)
    if(!name.trim() || !unit.trim()) throw Error(title+'请填写物资名称和单位。')
    if(!quantityMilli) throw Error(title+'数量须大于 0，最多三位小数，单次不超过 100 万。')
    if(!amountCents) throw Error(title+'金额须大于 0，最多两位小数。')
    const key=JSON.stringify([name.trim(),spec.trim(),unit.trim()])
    if(seen.has(key)) throw Error(title+'物资、规格、单位相同，请合并录入。')
    seen.add(key)
    return {name:name.trim(),spec:spec.trim(),unit:unit.trim(),quantityMilli,amountCents}
  })
  if(lines.reduce((sum,r)=>sum+r.amountCents,0)!==total) throw Error('物资合计须与本批验收金额一致。')
  return lines
}
export function stockChange(row:StockRow,action:'issue'|'count',text:string,recipientId:number,note:string):PurchaseInput {
  if(!row.canManage) throw Error('当前账号不能办理此批物资。')
  if(!note.trim()) throw Error('请填写用途或盘点说明。')
  const quantityMilli=milli(text,action==='count')
  if(quantityMilli==null) throw Error('请填写有效数量，最多三位小数，单次不超过 100 万。')
  const input:PurchaseInput={action,version:row.purchaseVersion,note:note.trim(),stockId:row.id,quantityMilli}
  if(action==='issue'){
    if(!recipientId) throw Error('请从名册选择领用人。')
    if(quantityMilli>row.balanceMilli) throw Error('领用数量不能超过当前库存。')
    input.recipientId=recipientId
  }
  return input
}

export function stockEntries(stocks:StockRow[],movements:StockMovement[],query:string) {
  const term=query.trim().toLowerCase()
  const byStock=new Map<number,StockMovement[]>()
  for (const m of movements) {
    if(!byStock.has(m.stockId)) byStock.set(m.stockId,[])
    byStock.get(m.stockId)!.push(m)
  }
  return stocks.map(stock=>({stock,events:(byStock.get(stock.id)||[]).sort((a,b)=>b.id-a.id)}))
    .filter(({stock:s,events})=>!term || [s.name,s.spec,s.supplier,s.unitName,s.hall,s.purchaseNo,s.batchNo]
      .some(v=>v?.toLowerCase().includes(term)) || events.some(m=>[m.actor,m.recipient].some(v=>v?.toLowerCase().includes(term))))
}
