<script setup lang="ts">
import { computed, ref } from 'vue'

const props=defineProps<{fields:[string,string,unknown][]; hint:string}>()
const root=ref<HTMLElement>()
const missing=computed(()=>props.fields.filter(([, ,value])=>!value || !String(value).trim()))
function go(id:string) {
  const panel=root.value?.closest('.el-drawer__body,form')
  const input=panel?.querySelector<HTMLElement>('#'+id)
  if(!input) return
  input.scrollIntoView({block:'center',behavior:'instant'})
  input.focus({preventScroll:true})
}
</script>
<template>
  <div ref="root" class="field-guide">
    <div class="guide-strip">
      <span aria-live="polite">{{missing.length?'待填写 '+missing.length+' 项':'关键字段已填'}}</span>
      <button v-for="[id,label] in missing" :key="id" type="button" :aria-label="'填写'+label" @click="go(id)">{{label}} ↘</button>
    </div>
    <p>{{hint}}</p>
  </div>
</template>
<style scoped>
.field-guide{grid-column:1/-1;background:#f1f8f6;padding:10px 14px;border-radius:9px;margin-bottom:6px;color:#365c55;font-size:13px}
.guide-strip{display:flex;align-items:center;gap:4px 8px;flex-wrap:wrap}
span{font-weight:600}
button{cursor:pointer;color:#00665a;font:inherit;border:1px solid #bfdad3;background:white;padding:4px 8px;border-radius:6px}
button:hover,button:focus-visible{border-color:#00796b}
p{font-size:13px;color:inherit;line-height:1.55;margin:4px 0 0}
@media(max-width:620px){button{min-height:36px}.field-guide{padding:8px 10px}}
</style>
