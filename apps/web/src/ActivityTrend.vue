<script setup lang="ts">
import { computed,ref,watch } from 'vue'
import type { Point } from '../../shared/activity'

const props=defineProps<{title:string; labels:string[]; points:Point[]; note?:string}>()
const metric=ref(0)
const selected=ref(-1)
watch(()=>props.points,()=>{selected.value=-1;if(metric.value>=props.labels.length)metric.value=0})
const bars=computed(()=>props.points.map(p=>p.values[metric.value]??null))
const max=computed(()=>props.labels[metric.value]?.includes('%')?100:Math.max(1,...bars.value.map(n=>n??0)))
const index=computed(()=>selected.value>=0?selected.value:props.points.length-1)
function desc(i:number) {
  const item=props.points[i]
  return item ? item.label+'　'+props.labels.map((label,k)=>label+' '+(item.values[k]?.toLocaleString('zh-CN',{maximumFractionDigits:2})??'—')).join(' · ') : ''
}
</script>
<template>
  <section v-if="points.length" class="activity" :aria-label="title">
    <header><strong>{{title}}</strong>
      <div><button v-for="(label,k) in labels" type="button" :key="label" :aria-pressed="metric===k" @click="metric=k">{{label}}</button></div>
    </header>
    <div class="plot">
      <button v-for="(point,i) in points" :key="point.label" type="button" :aria-label="desc(i)" :aria-pressed="i===index"
        @focus="selected=i" @mouseenter="selected=i" @click="selected=i">
        <span><i :style="{height:bars[i]===null?'0':Math.max(bars[i]?4:1,(bars[i]||0)*100/max)+'%'}" /></span>
        <small>{{point.label}}</small>
      </button>
    </div>
    <p>{{desc(index)}}</p>
    <small v-if="note">{{note}}</small>
  </section>
</template>
<style scoped>
.activity{background:white;min-width:0;border:1px solid var(--line);border-radius:12px;padding:14px 18px;color:#405f59;font-size:13px}
header,header div{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
strong{font-size:15px;color:var(--ink,#1b3236)}
button{font-size:inherit;color:inherit;border-radius:6px;padding:6px 10px;background:none;border:0;cursor:pointer}
button[aria-pressed=true],button:hover{background:#e6f5ef;color:#005e54}
.plot{display:flex;overflow-x:auto;padding:6px 3px;gap:2px}
.plot button{flex:1 0 42px;padding:4px;min-height:78px}
span{height:55px;display:flex;align-items:end;justify-content:center;border-bottom:1px solid #e3ebe8}
i{width:min(60%,22px);background:#298577;border-radius:3px 3px 0 0;transition:height .16s ease-out}
button[aria-pressed=true] i{background:#005e54}
p{margin:4px 0;font-variant-numeric:tabular-nums;line-height:1.7}
small{font-size:12px;line-height:1.6}
@media(prefers-reduced-motion:reduce){i{transition:none}}
</style>
