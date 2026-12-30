<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { ElButton } from 'element-plus'
import { ArrowLeft, ArrowRight, CalendarClock, CheckCheck, Download, Hourglass, Search, Settings, UserCheck } from '@lucide/vue'
import { attendanceKinds, workingTime, type Attendance } from '../../shared/leave-attendance'
import { attendanceCsv, attendanceTotals, prettyLimit, selectAttendance } from './leave-attendance'
import { permissions, type User } from './office'
import { request, errorText } from './api'
import { createReadGuard } from './scoped-read'
import { beijingToday } from './schedule'
import LeavePolicyEditor from './LeavePolicyEditor.vue'

const props = defineProps<{ user:User }>()
const access = permissions(props.user)
const canSwitch = access.teacher && props.user.roles.some(role => ['department_head','supervising_leader','school_leader'].includes(role))
const today = beijingToday()
const year = ref(Number(today.slice(0,4))), month = ref(Number(today.slice(5,7)))
const mine = ref(false), busy = ref(false), failure = ref('')
const settings = ref<InstanceType<typeof LeavePolicyEditor>>()
const data = shallowRef<Attendance>()
const read = createReadGuard()
const modified = computed(() => !!data.value && (year.value !== data.value.year || month.value !== data.value.month))
const filter = reactive({kind:'', unit:'', query:'', followup:false})
const scopeNames = { school: '全校', unit: '本部门', self: '个人' }
const period = computed(() => data.value ? data.value.year + ' 年' + (data.value.month ? ' ' + data.value.month + ' 月' : '全年') : '')
const units = computed(() => Array.from(new Set(data.value?.entries.map(row=>row.unitName) ?? [])))
const rows = computed(() => selectAttendance(data.value?.entries || [],filter))
const totals = computed(() => attendanceTotals(rows.value))
const page = ref(1), size = 12
const pages = computed(() => Math.max(1, Math.ceil(rows.value.length / size)))
const current = computed(() => rows.value.slice((page.value-1)*size, page.value*size))
watch([filter, data], () => { page.value = 1 })
function reset() { Object.assign(filter,{kind:'',unit:'',query:'',followup:false}) }
async function load(personal=mine.value) {
  if (!Number.isInteger(year.value) || year.value < 2000 || year.value > 2099) return
  if (personal !== mine.value) reset()
  mine.value = personal
  const ticket = read.begin()
  busy.value = true
  failure.value = ''
  data.value = undefined
  try {
    const params = new URLSearchParams({year:String(year.value),month:String(month.value)})
    if (mine.value) params.set('mine','true')
    const result = await request<Attendance>('leaves/attendance?'+params,undefined,undefined,ticket.signal)
    if (!read.accepts(ticket)) return
    data.value = result
    if (filter.unit && !units.value.includes(filter.unit)) filter.unit = ''
  } catch (e) { if (read.accepts(ticket)) failure.value = errorText(e) }
  finally { if (read.accepts(ticket)) busy.value = false }
}
function download() {
  if (!data.value || !rows.value.length || modified.value || busy.value) return
  const href = URL.createObjectURL(new Blob([attendanceCsv(rows.value,period.value)],{type:'text/csv;charset=utf-8'}))
  const link = document.createElement('a')
  link.href = href
  link.download = scopeNames[data.value.scope]+'请假考勤-'+period.value+'.csv'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(href),2000)
}
onBeforeUnmount(read.cancel)
void load()
</script>
<template>
  <section id="attendance" :aria-busy="busy">
    <form class="panel filters" @submit.prevent="load()">
      <label class="date-filter">年度 <input id="attendance-year" type="number" v-model.number="year" min="2000" max="2099" required :disabled="busy"/></label>
      <select id="attendance-month" v-model="month" aria-label="月份" :disabled="busy">
        <option :value="0">全年</option><option v-for="m in 12" :key="m" :value="m">{{ m }} 月</option>
      </select>
      <ElButton id="attendance-apply" type="primary" native-type="submit" :loading="busy">查询</ElButton>
      <button v-if="canSwitch" type="button" :disabled="busy || modified" class="text-link" @click="load(!mine)">{{ mine ? '返回管理范围' : '只看本人' }}</button>
      <div class="row-actions">
        <button v-if="access.admin" type="button" id="leave-settings" class="text-link" :disabled="!data || modified" @click="data && settings?.open(data.year)">
          <Settings :size="16"/>额度与校历
        </button>
        <button type="button" id="attendance-export" class="text-link" :disabled="!rows.length || modified" @click="download"><Download :size="16"/>导出 CSV</button>
      </div>
    </form>
    <p v-if="modified" class="alert">日期已更改，点击查询后更新统计和制度年度。</p>
    <p v-if="failure" class="error" role="alert">{{ failure }}</p>
    <p v-if="busy" role="status">正在核算假期与销假记录…</p>
    <template v-if="data">
      <div class="cards" aria-live="polite">
        <div class="panel"><CalendarClock/>已批工时<b id="att-total">{{ workingTime(totals.usedMinutes) }}</b>共 {{ totals.count }} 笔，含已销假</div>
        <div class="panel"><Hourglass/>待批预占<b>{{ workingTime(totals.heldMinutes) }}</b>退回或撤回后释放</div>
        <div class="panel"><CheckCheck/>已销假<b>{{ workingTime(totals.closedMinutes) }}</b>已按返岗时间核算</div>
        <div class="panel" :class="{warn:totals.overdue}"><UserCheck/>到期未报<b>{{ totals.overdue }} 笔</b>另有 {{ totals.closing }} 笔销假待确认</div>
      </div>
      <section class="panel data-panel">
        <header class="panel-title">
          <h2>{{ scopeNames[data.scope] }}请假考勤 <small>{{ period }}</small></h2>
          <label class="follow"><input type="checkbox" v-model="filter.followup" />仅看销假待跟进</label>
        </header>
        <div class="filters">
          <label v-if="data.scope !== 'self'" class="search-box">
            <Search :size="16"/><input id="attendance-search" type="search" v-model="filter.query" maxlength="80" placeholder="搜索姓名、部门或人员编号" />
          </label>
          <select v-if="data.scope === 'school'" id="attendance-unit" aria-label="部门" v-model="filter.unit">
            <option value="">全部部门</option><option v-for="u in units" :key="u" :value="u">{{ u }}</option>
          </select>
          <select id="attendance-kind" aria-label="假别" v-model="filter.kind">
            <option value="">全部假别</option><option v-for="k in attendanceKinds" :key="k" :value="k">{{ k }}</option>
          </select>
          <button type="button" class="text-link" @click="reset">重置筛选</button>
        </div>
        <div v-if="!rows.length" class="empty">没有符合条件的记录。</div>
        <div v-else class="grid-scroll">
          <table class="office-table">
            <thead><tr>
              <th v-if="data.scope !== 'self'">人员 / 部门</th><th>假别</th><th>已批工时</th><th>待批预占</th>
              <th>已销假</th><th>销假跟进</th><th>年度可用 / 额度</th><th v-if="access.admin">操作</th>
            </tr></thead>
            <tbody>
              <tr v-for="row in current" :key="row.userId+'-'+row.kind" :data-att-user="row.userId" :data-att-kind="row.kind">
                <td v-if="data.scope !== 'self'"><strong>{{ row.name }}</strong><small>{{ row.unitName }} · #{{ row.userId }}</small></td>
                <td>{{ row.kind }}</td>
                <td><b class="att-used">{{ workingTime(row.usedMinutes) }}</b><small>{{ row.count }} 笔</small></td>
                <td class="att-held">{{ workingTime(row.heldMinutes) }}</td>
                <td class="att-closed">{{ workingTime(row.closedMinutes) }}</td>
                <td :class="{alert:row.overdue}">
                  <span v-if="row.overdue">到期未报 {{ row.overdue }}</span><small v-if="row.closing">待确认 {{ row.closing }}</small>
                  <span v-if="!row.overdue && !row.closing">—</span>
                </td>
                <td><b class="att-remaining">{{ prettyLimit(row.remainingMinutes) }}</b>{{ row.limitMinutes === null ? '' : ' / '+prettyLimit(row.limitMinutes) }}
                  <small>{{ row.custom ? '个人额度 · ' : '' }}已用 {{ workingTime(row.annualUsedMinutes) }} · 预占 {{ workingTime(row.annualHeldMinutes) }}</small>
                </td>
                <td v-if="access.admin"><button class="text-link set-quota" :disabled="modified" @click="data && settings?.quota(data,row)">调整额度</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="table-footer">
          <span>共 {{ rows.length }} 项 · 汇总和导出按全部筛选结果计算</span>
          <div class="row-actions" v-if="pages>1">
            <button class="icon-link" :disabled="page===1" aria-label="上一页" @click="page--"><ArrowLeft/></button>
            {{ page }} / {{ pages }}
            <button class="icon-link" :disabled="page===pages" aria-label="下一页" @click="page++"><ArrowRight/></button>
          </div>
        </div>
      </section>
      <p class="caption">只统计请假记录。月份筛选影响当期工时和笔数，年度额度包含全年已批和待批的工时。已销假工时已计入已批工时。</p>
    </template>
    <LeavePolicyEditor v-if="access.admin" ref="settings" @saved="load()" />
  </section>
</template>
<style scoped src="./agent.css"></style>
<style scoped>
#attendance { display:grid; gap:16px; grid-template-columns:minmax(0,1fr); }
.filters > .row-actions { margin-left:auto; flex-wrap:wrap; gap:18px; }
.date-filter,#attendance .follow { display:flex; align-items:center; gap:7px; }
#attendance-year { width:95px; }
#attendance-search { padding-left:36px; }
.search-box svg { pointer-events:none; }
.follow,.caption { color:var(--muted); font-size:13px; line-height:1.7; }
.follow input { accent-color:var(--teal); }
.alert,.warn b { color:#af472d; }
.cards { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px; }
.cards .panel { position:relative; padding:18px; color:var(--muted); font-size:13px; line-height:1.6; }
.cards b { display:block; margin:6px 0; font-size:clamp(18px,1.55vw,25px); color:#173d46; font-variant-numeric:tabular-nums; }
.cards svg { width:19px; height:19px; position:absolute; right:16px; top:18px; color:var(--teal); }
.cards .warn :is(svg,b) { color:#af472d; }
.text-link:disabled { opacity:.5; cursor:not-allowed; }
@media(max-width:1050px){.cards { grid-template-columns:repeat(2,minmax(0,1fr)); gap:9px; }}
@media(max-width:640px){
  .cards .panel { padding:12px; font-size:12px; }
  .cards svg { display:none; }
  .filters > .row-actions { margin-left:0; }
  .office-table th:last-child,.office-table td:last-child { position:static; }
}
</style>
