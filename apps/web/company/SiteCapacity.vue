<script setup lang="ts">
import {computed,reactive} from 'vue'
import {capacity} from './capacity'
const inputs=reactive({staff:1000,monthly:2000,sizeMiB:2,existingGiB:0,months:36})
const plan=computed(()=>capacity(inputs))
</script>
<template>
  <details class="capacity" id="remote-capacity">
    <summary>评估学校服务器容量</summary>
    <small>初值为试算示例。只在当前页面计算，切换学校后清空输入。</small>
    <div class="form">
      <label>教职工人数<input type="number" v-model.number="inputs.staff" min="1" max="1000000"/></label>
      <label>每月报账笔数<input type="number" v-model.number="inputs.monthly" min="0" max="10000000"/></label>
      <label>每笔原件（MiB）<input type="number" v-model.number="inputs.sizeMiB" min="0.01" max="40" step="any"/></label>
      <label>已有占用（GiB）<input type="number" v-model.number="inputs.existingGiB" min="0" max="10000000" step="any"/></label>
      <label>规划月数<input type="number" v-model.number="inputs.months" min="1" max="600"/></label>
    </div>
    <p v-if="!plan" role="alert">请检查各项数值。人数与月数须为正整数，每月笔数可为零，每笔原件应大于 0 且不超过 40 MiB。</p>
    <template v-else>
      <p role="status">建议压测起点 · {{plan.cores}} 核 CPU，{{plan.memory}} GiB 内存，{{plan.diskGiB}} GiB 系统及业务盘。每月预计增长 {{plan.growthGiB.toFixed(2)}} GiB。</p>
      <small>按原件和证据两份、系统 40 GiB、预留 20% 空间估算，另备异机备份盘。方案按 1,000 人或月 2,000 笔、5,000 人或月 10,000 笔分档，超过任一上限升档。采购前按实际并发和 OCR 样本复测。</small>
    </template>
  </details>
</template>
<style scoped>
.capacity{border-top:1px solid var(--line);padding-top:12px;margin:14px 0}
summary{color:var(--teal);cursor:pointer;font-weight:600;font-size:14px}
.form{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;margin:14px 0}
label{display:grid;gap:6px;font-size:13px;min-width:0}
input{width:100%;min-width:0}
p{font-size:14px;margin:10px 0}
small{display:block;margin-top:8px;line-height:1.65}
</style>
