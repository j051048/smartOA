<script setup lang="ts">
import { computed,ref } from 'vue'
import { ArrowDownToLine, CalendarRange, ReceiptText } from '@lucide/vue'
import { money,nextMonth,type Income,type View } from './company'
const p=defineProps<{v:View}>()
const selected=ref(p.v.currentMonth)
const periods=computed(()=>Array.from({length:12},(_,i)=>nextMonth(p.v.currentMonth,-i)))
const schools=computed(()=>new Map(p.v.schools.map(s=>[s.schoolCode,s.name])))
function sum(rows:Income[]){
  const t={contractCents:0,receivedCents:0,pendingCents:0,unissuedCents:0,receivedCount:0}
  for(const row of rows){
    t.contractCents+=row.contractCents
    t.receivedCents+=row.receivedCents
    t.pendingCents+=row.pendingCents
    t.unissuedCents+=row.unissuedCents
    t.receivedCount+=row.receivedCount
  }
  return t
}
const rows=computed(()=>p.v.income.filter(r=>r.month===selected.value).sort((a,b)=>b.receivedCents-a.receivedCents))
const totals=computed(()=>sum(rows.value))
const trend=computed(()=>periods.value.map(month=>({month,...sum(p.v.income.filter(r=>r.month===month))})).reverse())
const cap=computed(()=>Math.max(1,...trend.value.map(r=>r.receivedCents)))
const titles=['客户学校','合同登记金额','充值实收','核收笔数','待收款','已收未签发']
function exportCsv(){
  const cell=(s:string|number)=>'"'+String(s).replace(/^[=+@\-\t\r\n]/,"'$&").replaceAll('"','""')+'"'
  const data=[['统计月','校码',...titles],...rows.value.map(r=>[r.month,r.schoolCode,schools.value.get(r.schoolCode)||r.schoolCode,
    (r.contractCents/100).toFixed(2),(r.receivedCents/100).toFixed(2),r.receivedCount,(r.pendingCents/100).toFixed(2),(r.unissuedCents/100).toFixed(2)])]
  const url=URL.createObjectURL(new Blob(['\uFEFF',data.map(line=>line.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}))
  const link=document.createElement('a')
  link.href=url
  link.download='运营收入统计-'+selected.value+'.csv'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),3000)
}
</script>
<template>
  <section class="panel padded">
    <div class="head">
      <div><h2>月度收款概览</h2><small>合同按登记月统计，充值实收按财务核收月统计。两项金额分开列示。</small></div>
      <label class="row"><CalendarRange/>统计月份
        <select id="income-month" name="month" v-model="selected"><option v-for="m in periods" :key="m">{{m}}</option></select>
      </label>
    </div>
    <div class="cards">
      <div class="featured"><b class="row"><ReceiptText/>充值实收</b><strong>{{money(totals.receivedCents)}}</strong><small>财务核收 {{totals.receivedCount}} 笔</small></div>
      <div><b>合同登记金额</b><strong>{{money(totals.contractCents)}}</strong><small>包含当月续签合同</small></div>
      <div><b>待收款</b><strong>{{money(totals.pendingCents)}}</strong><small>所选账期尚未核收</small></div>
      <div><b>已收未签发</b><strong>{{money(totals.unissuedCents)}}</strong><small>所选账期尚未签发</small></div>
    </div>
    <div class="head"><h3>近 12 个月充值实收</h3><small>选择月份可查看学校明细</small></div>
    <div class="trend">
      <button v-for="r in trend" :key="r.month" :aria-pressed="r.month===selected" :title="r.month+' · '+money(r.receivedCents)"
        :aria-label="r.month+' · '+money(r.receivedCents)" @click="selected=r.month">
        <span :style="{height:(r.receivedCents/cap*80+3)+'px'}"></span><small>{{r.month.slice(5)}}月</small>
      </button>
    </div>
  </section>
  <section class="panel padded">
    <div class="head"><h2>{{selected}} · 学校明细</h2>
      <button class="btn" @click="exportCsv" :disabled="!rows.length"><ArrowDownToLine/>导出明细</button></div>
    <table v-if="rows.length">
      <thead><tr><th v-for="name in titles" :key="name">{{name}}</th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r.schoolCode">
          <td :data-label="titles[0]">{{schools.get(r.schoolCode)}}<small>{{r.schoolCode}}</small></td>
          <td :data-label="titles[1]">{{money(r.contractCents)}}</td>
          <td :data-label="titles[2]"><b>{{money(r.receivedCents)}}</b></td>
          <td :data-label="titles[3]">{{r.receivedCount}}</td>
          <td :data-label="titles[4]">{{money(r.pendingCents)}}</td>
          <td :data-label="titles[5]">{{money(r.unissuedCents)}}</td>
        </tr>
      </tbody>
    </table>
    <p class="empty" v-else>该月份暂无记录</p>
  </section>
</template>
<style scoped>
.head label{white-space:nowrap}
.head label select{width:auto}
.cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:22px 0}
.cards>div{background:#f4f8f7;padding:15px 16px;border-radius:10px}
.cards .featured{color:#fff;background:var(--teal)}
.featured small{color:#e2f8eb}
.cards strong{display:block;font-size:clamp(18px,1.7vw,25px);padding-block:7px}
.trend{margin-top:13px;display:grid;grid-template-columns:repeat(12,minmax(0,1fr))}
.trend button{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:6px;padding-block:6px;border-radius:6px}
.trend span{width:54%;max-width:42px;background:#93c7ba;border-radius:4px}
.trend button:hover,.trend button[aria-pressed=true]{background:var(--tint)}
.trend button[aria-pressed=true] span{background:var(--teal)}
table{width:100%;border-collapse:collapse;text-align:right;font-size:13px;margin-top:14px}
th,td{padding:13px 9px}
td{border-bottom:1px solid var(--line)}
th{background:#f5f8f7;color:var(--muted)}
td:first-child,th:first-child{text-align:left}
td b{color:var(--teal)}
.empty{text-align:center;padding-block:30px}
@media(max-width:900px){
  .cards{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.cards>div{padding:11px}
  table,tbody,tr,td{display:block}thead{display:none}tr{padding-block:10px;border-top:1px solid var(--line)}
  td,td:first-child{text-align:left;padding:4px 0 4px 110px;border:0;position:relative}
  td:before{position:absolute;content:attr(data-label);left:0;color:var(--muted)}
}
@media(max-width:580px){
  .trend small{font-size:11px;white-space:nowrap}.cards strong{font-size:16px}.trend button{letter-spacing:-.06em}
}
</style>
