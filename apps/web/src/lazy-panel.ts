import { defineAsyncComponent, h, type Component } from 'vue'

// Display retry guidance even if a school client still holds an older cached entrypoint.
export function lazyPanel<T extends Component>(loader:()=>Promise<{default:T}>) {
  return defineAsyncComponent<T>({
    loader, delay:150,
    loadingComponent:()=>h('p',{role:'status',class:'result-placeholder'},'正在加载工作区…'),
    errorComponent:()=>h('p',{role:'alert',class:'result-placeholder error'},'页面加载失败，请检查连接并保存其他工作后刷新。'),
    onError(_error,retry,fail,attempts){ if(attempts===1) retry(); else fail() }
  })
}