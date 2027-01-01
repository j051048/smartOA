// Canonical keys are the Web names. Always rebind against the current role's catalog.
export type DeskPreference = { revision:number; keys:string[] }
export type DeskRequest = <T>(path:string, data?:object)=>Promise<T>
const aliases:Record<string,string> = {
  submit:'claim', applications:'mine', tasks:'todo', schedule:'calendar',
}
const reverse = new Map(Object.entries(aliases).map(([a,b])=>[b,a]))
const path='workbench/preferences'

export async function loadServices(request:DeskRequest, view='all', mini=false) {
  const value=await request<DeskPreference>((mini?'/':'')+path+'?view='+encodeURIComponent(view))
  if (!Number.isSafeInteger(value.revision) || value.revision<0 || !Array.isArray(value.keys)
    || value.keys.length>8 || !value.keys.every(key=>typeof key==='string')) throw Error('常用服务同步失败')
  return {revision:value.revision,keys:mini ? value.keys.map(k=>reverse.get(k)??k) : value.keys}
}
export function syncServices(request:DeskRequest, revision:number, keys:string[], view='all', mini=false) {
  return request<DeskPreference>((mini?'/':'')+path,{revision,view,keys:mini?keys.map(k=>aliases[k]??k):keys})
}

export type TodoOrder='smart'|'time'
export const timeGuide='按截止、日程或报账提交时间从早到晚排列，缺少时间的事项放在末尾。逾期和签到标识保留。'
const orderView='todo_order'
function readOrder(data:DeskPreference):TodoOrder {
  if(data.revision===0 && !data.keys.length)return 'smart'
  if(data.keys.length!==1 || !['smart','time'].includes(data.keys[0]))throw Error('待办排序无效')
  return data.keys[0] as TodoOrder
}
// Separate revision from favorites so changing priority never overwrites shortcuts on another device.
export function todoOrderSync(request:DeskRequest,mini:boolean,actor:()=>number|undefined,target:{value:TodoOrder}){
  let owner:number|undefined,revision:number|undefined,epoch=0,saving=false
  async function refresh(){
    const id=actor()
    if(owner!==id){owner=id;revision=undefined;target.value='smart';saving=false;epoch++}
    if(!id || saving)return
    const token=++epoch
    try{
      const current=await loadServices(request,orderView,mini)
      if(token!==epoch || actor()!==id)return
      target.value=readOrder(current)
      revision=current.revision
    }catch{ /* Offline and pre-upgrade servers keep the current sort. */ }
  }
  async function change(){
    const id=actor()
    if(!id || saving || owner!==id || revision===undefined)return '请先刷新待办，再设置排序。'
    const token=++epoch
    saving=true
    const next=target.value==='smart'?'time':'smart'
    try{
      const saved=await syncServices(request,revision,[next],orderView,mini)
      if(token!==epoch || actor()!==id)return ''
      if(saved.revision!==revision+1 || readOrder(saved)!==next)throw Error()
      revision=saved.revision
      target.value=next
      return ''
    }catch(error){
      if(token!==epoch || actor()!==id)return ''
      saving=false
      await refresh()
      return (error as {status?:number})?.status===409?'其他设备已修改待办排序，请核对后再试。':'排序尚未确认，请刷新待办。'
    }finally{if(token===epoch)saving=false}
  }
  return {refresh,change}
}
