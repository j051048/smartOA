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
