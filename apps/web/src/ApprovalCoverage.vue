<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, Route } from '@lucide/vue'
import { categories, formatAmount } from './reimbursement'
import { checks, coverageCsv, type Department } from './coverage'

const props=defineProps<{selected:Department;units:Department[];funded:boolean;stages:number[]}>()
defineEmits<{configure:[]}>()
const owner=ref(0),category=ref(''),onlyProblems=ref(false),shown=ref(20)
const c=computed(()=>props.selected.coverage)
const enrolled=computed(()=>props.units.filter(u=>u.applicants.length))
const passed=computed(()=>enrolled.value.filter(u=>u.coverage.complete).length)
const rows=computed(()=>checks(props.selected,props.funded,owner.value)
  .filter(r=>(!category.value||category.value===r.category)&&(!onlyProblems.value||r.issues.length)))
watch([owner,category,onlyProblems,c],()=>{shown.value=20})
function names(ids:number[]){
  return props.selected.applicants.filter(a=>ids.includes(a.id)).map(a=>a.name+'（'+a.username+'）').join('、')
}
function download(){
  const blob=new Blob([coverageCsv(props.units,props.funded,categories,props.stages)],{type:'text/csv;charset=utf-8'})
  const a=document.createElement('a')
  a.download='全校报账审批检查.csv'
  a.href=URL.createObjectURL(blob)
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),10000)
}
</script>

<template>
  <section class="panel rehearsal" id="coverage">
    <header>
      <h2><Route :size="19"/>全员审批检查</h2>
      <button class="text-link" @click="$emit('configure')">调整审批规则</button>
      <button id="coverage-export" class="text-link" @click="download"><Download :size="16"/>导出全校检查表</button>
    </header>
    <div class="metrics">
      <div>制度与四级审批均通过的部门<strong>{{passed}} / {{enrolled.length}} 个经办部门</strong></div>
      <div>{{selected.name}} · 人员与分段组合<strong>{{c.passed}} / {{c.total}} 组可流转</strong></div>
      <div>有已核定档位可试办<strong>{{c.eligible}} / {{selected.applicants.length}} 人</strong></div>
    </div>
    <p>逐人匹配五类材料分档及审批金额边界。四审通过要求制度全核定、四岗锁定且每条路线可办理。经费及收付条件另列。{{units.length-enrolled.length}} 个无经办人部门未计入，请核对名册。</p>
    <p v-if="stages.join(',')!=='1,2,3,4'" class="warn">当前必经岗位未锁定四级，请在审批配置中心核对。</p>
    <p v-if="c.conflicts.length" class="warn">缺少四级主审的启用规则 · {{c.conflicts.join('、')}}</p>
    <template v-if="selected.applicants.length">
      <details v-if="c.warnings.length" class="notices">
        <summary>收付及验收岗位 · {{c.warnings.length}} 项待核对</summary>
        <p v-for="(w,i) in c.warnings" :key="i"><b>{{w.area}}</b> · {{w.message}}<br/>涉及 {{names(w.owners)}}</p>
      </details>
      <div class="filters">
        <select id="coverage-owner" v-model.number="owner" aria-label="经办教师">
          <option :value="0">全部经办教师</option>
          <option v-for="a in selected.applicants" :key="a.id" :value="a.id">{{a.name}} · {{a.username}}</option>
        </select>
        <select id="coverage-category" v-model="category" aria-label="报账类别">
          <option value="">全部报账类别</option>
          <option v-for="(v,k) in categories" :key="k" :value="k">{{v}}</option>
        </select>
        <label><input type="checkbox" v-model="onlyProblems"/> 只看需处理</label>
        <span>相同路线合并显示 · {{rows.length}} 行</span>
      </div>
      <div class="scroll" v-if="rows.length">
        <table class="office-table">
          <thead><tr><th>类别及金额范围（含两端）</th><th>经办人和实际审批路线</th><th>核对结果</th></tr></thead>
          <tbody><tr v-for="(r,i) in rows.slice(0,shown)" :key="i">
            <td>{{categories[r.category]}} · {{r.ruleName}}<small>{{formatAmount(r.fromCents)}} 至 {{formatAmount(r.toCents)}} 元</small></td>
            <td>{{r.people}}<small v-if="r.current">{{r.current}}</small><small v-if="r.original!==r.current">代理到期后 · {{r.original}}</small></td>
            <td><strong :class="{warn:r.issues.length}">{{r.issues.join('、')||'路线通过'}}</strong><small v-if="!r.issues.includes(r.budget)">{{r.budget}}</small></td>
          </tr></tbody>
        </table>
        <button v-if="shown<rows.length" class="text-link" @click="shown+=40">继续查看</button>
      </div>
      <p v-else>当前筛选没有匹配的路线。</p>
    </template>
  </section>
</template>
<style scoped>
.rehearsal{padding:22px 24px;min-width:0;overflow-wrap:anywhere}
header,h2,.filters,.text-link{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
h2{margin-right:auto}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px;margin-top:16px}
.metrics div{background:#eff8f6;border-radius:10px;padding:14px;color:var(--muted);font-size:13px}
strong{display:block;color:var(--teal)}
.metrics strong{margin-top:5px;font-size:18px}
p,small,.filters span{font-size:13px;color:var(--muted);line-height:1.65}
p{margin:12px 0}
.notices{padding:12px 16px;background:#fff7e9;border-radius:8px}
.warn,summary{color:#93501a}
summary{cursor:pointer}
.filters{margin:16px 0 10px}
.filters span{margin-left:auto}
.filters label{display:inline-flex;align-items:center;gap:6px;font-size:14px}
.filters input[type="checkbox"]{height:15px;width:15px;margin:0;accent-color:var(--teal)}
select{font:inherit;border:1px solid var(--line);border-radius:8px;background:white;padding:8px;max-width:100%;color:inherit}
.scroll{max-height:440px;overflow:auto}
.office-table{table-layout:fixed;min-width:620px}
.office-table th{position:sticky;top:0;background:#f2f7f7}
th:first-child{width:30%}th:last-child{width:24%}
.office-table td{vertical-align:top;white-space:normal;line-height:1.6}
small{display:block;margin-top:5px}
</style>
