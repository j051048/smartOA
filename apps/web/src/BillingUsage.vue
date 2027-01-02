<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { ArrowLeft, ArrowRight, Download, Search } from '@lucide/vue'
import { ElButton } from 'element-plus'
import { errorText, request } from './api'
import { localTime } from './office'
import { createReadGuard } from './scoped-read'
import { groups, points, saveCsv, serviceName, states, usageCsv, usagePath, type Group, type Report, type Selection } from './school-billing'

const props=defineProps<{ month:string; licensed:boolean }>()
const guard=createReadGuard()
const group=ref<Report['group']>('user')
const query=ref(''), applied=ref(''), issue=ref(''), busy=ref(false)
const focus=ref<Selection>(), origin=ref<{group:Report['group'];page:number}>()
const data=shallowRef<Report>()
const pages=computed(()=>Math.max(1,Math.ceil((data.value?.total||0)/(data.value?.size||20))))

async function read(page=1) {
  const ticket=guard.begin()
  busy.value=true
  issue.value=''
  data.value=undefined
  try {
    const path=usagePath(props.month,group.value,page,applied.value,focus.value)
    const report=await request<Report>(path,undefined,undefined,ticket.signal)
    if(guard.accepts(ticket)) data.value=report
  } catch(e) {
    if(guard.accepts(ticket))issue.value=errorText(e)
  } finally {
    if(guard.accepts(ticket))busy.value=false
  }
}
function select(next:Report['group']) {
  focus.value=origin.value=undefined
  query.value=applied.value=''
  group.value=next
  void read()
}
function search() {
  applied.value=query.value.trim()
  void read()
}
function drill(row:Group) {
  if(!data.value)return
  origin.value={group:group.value,page:data.value.page}
  focus.value=group.value==='user' ? {userId:row.id,label:row.label} : {unitId:row.id,label:row.label}
  query.value=applied.value
  group.value='event'
  void read()
}
function back() {
  if(!origin.value)return
  const {group:previous,page}=origin.value
  group.value=previous
  focus.value=origin.value=undefined
  void read(page)
}
function download() {
  const r=data.value
  if(r?.total && !busy.value)saveCsv(groups[r.group]+'-'+r.month+'-第'+r.page+'页',usageCsv(r,props.licensed),props.licensed)
}
void read()
onScopeDispose(guard.cancel)
</script>

<template>
  <section class="panel data-panel" id="billing-report" :aria-busy="busy">
    <div class="panel-title">
      <h2>{{ month }} · {{ licensed?'授权用量':'试算用量' }}</h2>
      <button class="text-link" id="billing-export-usage" :disabled="busy || !data?.total" @click="download"><Download :size="15"/>导出本页 CSV</button>
    </div>
    <div class="tools">
      <div class="choices" v-if="!focus">
        <button v-for="(label,key) in groups" :key="key" :id="'billing-group-'+key"
          :aria-pressed="group===key" @click="select(key)">{{ label }}</button>
      </div>
      <div class="selection" v-if="focus">
        <button class="text-link" @click="back"><ArrowLeft :size="15"/>返回分组</button>
        <strong>{{ focus.label }} · 调用明细</strong>
      </div>
      <form class="filters" v-else @submit.prevent="search">
        <label class="search-box"><Search :size="15"/><input type="search" maxlength="64" v-model="query"
          id="billing-search" placeholder="搜索姓名或部门" aria-label="搜索姓名或部门" /></label>
        <ElButton native-type="submit" type="primary" :disabled="busy">查询</ElButton>
      </form>
    </div>
    <p v-if="applied" class="applied">已筛选「{{ applied }}」<button class="action-link" @click="select(origin?.group??group)">清除筛选</button></p>
    <p v-if="issue" role="alert" class="empty error">{{ issue }} <button class="action-link" @click="read()">重新读取</button></p>
    <p v-else-if="busy" class="empty" role="status">正在读取用量记录…</p>
    <p v-else-if="!data?.total" class="empty">{{ applied ? '未找到匹配的用量记录。' : '暂无用量记录。仅统计启用后受理的业务。' }}</p>
    <template v-else-if="data">
      <div class="grid-scroll">
        <table v-if="data.group!=='event'" class="office-table">
          <thead><tr><th>{{ groups[data.group] }}</th><th>调用 / 成功</th><th>处理中 / 释放</th><th>输入 / 输出 Token</th>
            <th class="money">已结算（积分）</th><th class="money">预留（积分）</th><th>明细</th></tr></thead>
          <tbody>
            <tr v-for="row in data.groups" :key="row.id">
              <td><strong>{{ row.label }}</strong><small>编号 {{ row.id }}</small></td>
              <td data-field="调用 / 成功">{{ row.calls }} / {{ row.success }}</td>
              <td data-field="处理中 / 释放">{{ row.running }} / {{ row.released }}</td>
              <td data-field="输入 / 输出 Token">{{ points(row.inputTokens) }} / {{ points(row.outputTokens) }}</td>
              <td data-field="已结算（积分）" class="money">{{ points(row.settled) }}</td>
              <td data-field="预留（积分）" class="money">{{ points(row.reserved) }}</td>
              <td><button class="action-link" @click="drill(row)">查看明细</button></td>
            </tr>
          </tbody>
        </table>
        <table v-else class="office-table">
          <thead><tr><th>业务与价格版本</th><th>账号 / 部门</th><th>受理时间</th><th>输入 / 输出 Token</th><th>状态</th>
            <th class="money">已结算 / 预留（积分）</th></tr></thead>
          <tbody>
            <tr v-for="event in data.events" :key="event.source+event.id">
              <td><strong>{{ serviceName(event) }}</strong><small>{{ event.source==='model'?'模型请求号':'智能体' }} #{{ event.id }} · V{{ event.version }}</small><small v-if="event.model">{{ event.model==='company'?'中合众 AI 服务':event.model }}</small></td>
              <td data-field="账号 / 部门">{{ event.person }} · {{ event.userId }}<small>{{ event.unit }}</small></td>
              <td data-field="受理时间">{{ localTime(event.createdAt) }}</td>
              <td data-field="输入 / 输出 Token">{{ event.source==='model'? points(event.inputTokens)+' / '+points(event.outputTokens) : '按次' }}</td>
              <td data-field="状态"><span class="tag" :class="{in_review:event.state==='running'}">{{ states[event.state] }}</span></td>
              <td data-field="已结算 / 预留（积分）" class="money">{{ points(event.settled) }} / {{ points(event.reserved) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <footer class="table-footer">
        <span>共 {{ data.total }} 条 · 第 {{ data.page }} / {{ pages }} 页</span>
        <div class="row-actions">
          <button class="text-link" :disabled="data.page<=1" @click="read(data.page-1)"><ArrowLeft :size="15"/>上一页</button>
          <button class="text-link" :disabled="data.page>=pages" @click="read(data.page+1)">下一页<ArrowRight :size="15"/></button>
        </div>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.panel-title,.tools,.selection,.table-footer{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 20px;overflow-wrap:anywhere}
.tools{justify-content:space-between}
.choices{display:flex;flex-wrap:wrap;gap:2px;background:#eef5f3;border-radius:9px;padding:4px}
.choices button{padding:8px 12px;font-size:13px;border-radius:7px}
.choices button[aria-pressed=true]{background:white;color:var(--teal);font-weight:650;box-shadow:0 1px 3px #04383415}
.filters{padding:0;flex:1 0 255px;max-width:330px}
.search-box{flex:1;min-width:115px}
.empty{padding:26px 20px;text-align:center}
.applied{font-size:13px;padding:0 20px 8px;overflow-wrap:anywhere}
.selection{padding:0}
button:disabled{opacity:.55}
@media(max-width:760px){
  .panel-title,.tools,.table-footer{padding:12px 14px}
  .filters{flex-basis:100%;max-width:none}
  .office-table thead{display:none}
  .office-table,.office-table tbody,.office-table tr{display:block}
  .office-table tr{padding:14px;border-top:1px solid var(--line)}
  .office-table tbody tr td{display:block;min-width:0;max-width:none;white-space:normal;padding:4px 0;border:0;overflow-wrap:anywhere}
  .office-table td[data-field]{text-align:right}
  .office-table td[data-field]::before{content:attr(data-field);float:left;color:var(--muted);font-weight:400;margin-right:10px}
  .office-table td[data-field]::after{content:"";display:block;clear:both}
}
</style>
