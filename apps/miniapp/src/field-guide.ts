import { getCurrentInstance } from 'vue'
import { lightweight } from './motion'

export function useFieldGuide() {
  // The fields belong to the containing page or form, outside this hint component.
  const owner=getCurrentInstance()?.parent?.proxy
  const duration=lightweight()?0:160
  return (id:string)=>{
    const query=uni.createSelectorQuery()
    if(owner) query.in(owner)
    query.select('#'+id).boundingClientRect()
    query.selectViewport().scrollOffset(()=>{})
    query.exec(([rect,scroll])=>{
      if(rect && scroll) uni.pageScrollTo({scrollTop:Math.max(0,scroll.scrollTop+rect.top-56),duration})
    })
  }
}
