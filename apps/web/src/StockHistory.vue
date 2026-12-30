<script setup lang="ts">
import { computed } from 'vue'
import type { StockMovement } from '../../shared/purchases'
import { titles, quantityText as qty } from './purchases'
import { localTime } from './office'
const props=defineProps<{ movements:StockMovement[]; unit:string }>()
const history=computed(()=>[...props.movements].sort((a,b)=>b.id-a.id))
</script>

<template>
  <details v-if="history.length" class="stock-history">
    <summary>查看收发与盘点流水（{{history.length}}）</summary>
    <div v-for="m in history" :key="m.id">
      <p><b>{{titles[m.action]}}</b>　{{localTime(m.createdAt)}} · {{m.actor}}<span v-if="m.recipient">　领用人 {{m.recipient}}</span></p>
      <p>{{qty(m.beforeMilli)}} → {{qty(m.afterMilli)}} {{unit}} （{{m.deltaMilli>0?'+':''}}{{qty(m.deltaMilli)}}）</p>
      <p>{{m.note}}</p>
    </div>
  </details>
</template>

<style scoped>
.stock-history { margin-top:9px; font-size:13px; line-height:1.7; }
summary { cursor:pointer; color:var(--teal); }
.stock-history div { padding:9px 13px; margin-top:6px; border-radius:8px; background:#f5f8f7; white-space:pre-wrap; }
</style>
