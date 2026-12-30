<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { CalendarDays, FileCheck, RotateCcw } from '@lucide/vue'
import { attendanceKinds, workingTime, type Attendance, type AttendanceEntry, type AttendanceKind, type LeavePolicy, type LeaveRule, type LeaveDay } from '../../shared/leave-attendance'
import { maxMinutes, optionalMinutes, prettyLimit, ruleIssue } from './leave-attendance'
import { createReadGuard } from './scoped-read'
import { errorText, request } from './api'
import { validDate, weekday, weekdays } from './schedule'

const emit = defineEmits<{ saved:[] }>()
const visible = ref(false), loading = ref(false), saving = ref(false), failure = ref('')
const year = ref(0), version = ref(0)
const policy = shallowRef<LeavePolicy>()
const person = shallowRef<AttendanceEntry>()
const quotaMinutes = ref<number | ''>('')
const kind = ref<AttendanceKind>('事假')
const rule = ref<LeaveRule>()
const date = ref(''), dayType = ref('rest'), name = ref('')
const fields = [
  ['limitMinutes','年度额度','limit','留空不限，0 表示无额度'],
  ['proofMinutes','需证明材料','proof','留空不要求'],
  ['leaderMinutes','分管领导审批','leader','留空无需分管审批'],
  ['principalMinutes','校领导审批','principal','留空无需校领导审批'],
] as const
const submitted = computed(() => {
  if (!rule.value) return
  const result = {...rule.value}
  for (const [key] of fields) result[key] = optionalMinutes(result[key])
  return result
})
const issue = computed(() => submitted.value ? ruleIssue(submitted.value) : '')
const ruleChanged = computed(() => {
  const prior = policy.value?.rules.find(r => r.kind === kind.value)
  return prior && fields.some(([key]) => prior[key] !== submitted.value?.[key])
})
const dayChanged = computed(() => {
  if (!date.value && !name.value) return false
  const prior = policy.value?.days.find(day => day.date === date.value)
  return !prior || prior.name !== name.value.trim() || prior.working !== (dayType.value === 'work')
})
const guard = createReadGuard()
let active = true
function selectKind() {
  const existing = policy.value?.rules.find(r => r.kind === kind.value)
  rule.value = existing ? {...existing} : undefined
}
async function discard() {
  return !!await ElMessageBox.confirm('尚有未保存的设置。','放弃修改？',
    {confirmButtonText:'放弃修改',cancelButtonText:'继续编辑',type:'warning'}).catch(()=>false)
}
async function close(done:()=>void) {
  if (saving.value) return
  const dirty = person.value
    ? optionalMinutes(quotaMinutes.value) !== person.value.limitMinutes
    : ruleChanged.value || dayChanged.value
  if (!dirty || await discard()) done()
}
async function chooseKind(event: Event) {
  const select = event.target as HTMLSelectElement
  const next = select.value as AttendanceKind
  if (ruleChanged.value && !await discard()) { select.value = kind.value; return }
  kind.value = next
  selectKind()
}
function editDay(day?:LeaveDay) {
  date.value = day?.date ?? ''
  name.value = day?.name ?? ''
  dayType.value = day?.working ? 'work' : 'rest'
}
function chooseDay() {
  const day = policy.value?.days.find(item=>item.date===date.value)
  if (day) editDay(day)
}
function start(value:number) {
  guard.cancel()
  version.value = 0
  year.value = value
  failure.value = ''
  policy.value = person.value = undefined
  editDay()
  visible.value = true
}
async function open(value:number) {
  start(value)
  const ticket = guard.begin()
  loading.value = true
  try {
    const result = await request<LeavePolicy>('leaves/policy?year='+value,undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket)) return
    version.value = result.version
    policy.value = result
    selectKind()
  } catch (e) { if (guard.accepts(ticket)) failure.value = errorText(e) }
  finally { if (guard.accepts(ticket)) loading.value = false }
}
function quota(data:Attendance,row:AttendanceEntry) {
  start(data.year)
  version.value = data.version
  person.value = row
  quotaMinutes.value = row.limitMinutes ?? ''
}
async function change(input:object,message:string) {
  if (saving.value || loading.value) return
  saving.value = true
  failure.value = ''
  try {
    const result = await request<LeavePolicy>('leaves/policy',{year:year.value, version:version.value, ...input})
    if (!active) return
    policy.value = result
    version.value = result.version
    if ('rule' in input) selectKind()
    if ('day' in input || ('removeDate' in input && input.removeDate === date.value)) editDay()
    if ('quota' in input) visible.value = false
    ElMessage.success(message)
    emit('saved')
  } catch (e) { if (active) failure.value = errorText(e) }
  finally { saving.value = false }
}
function saveRule() {
  if (issue.value || !submitted.value) return
  void change({rule:submitted.value},'已保存 '+year.value+' 年'+kind.value+'规则')
}
function saveDay() {
  if (!validDate(date.value) || !name.value.trim() || date.value.slice(0,4) !== String(year.value)) return
  void change({day:{date:date.value,working:dayType.value==='work',name:name.value.trim()}},'校历已更新')
}
async function remove(day:LeaveDay) {
  const accepted = await ElMessageBox.confirm(day.date+' 将恢复为'+(weekday(day.date)<5?'工作日':'休息日')+'。','恢复默认校历？',
    {confirmButtonText:'恢复',cancelButtonText:'取消'}).catch(()=>false)
  if (active && accepted) await change({removeDate:day.date},'已恢复默认校历')
}
function setQuota(limitMinutes:number|null) {
  const row = person.value
  if (!row) return
  void change({quota:{userId:row.userId,kind:row.kind,limitMinutes}},limitMinutes === null ? '已恢复学校额度' : '已更新个人额度')
}
function cancel() {
  guard.cancel()
  loading.value = false
}
onBeforeUnmount(()=>{ active = false; cancel() })
defineExpose({open,quota})
</script>

<template>
  <ElDrawer v-model="visible" :title="year + (person ? ' 年 · 个人额度' : ' 年 · 假期额度与校历')" size="min(590px, 100%)"
    :before-close="close" :show-close="!saving" :close-on-press-escape="!saving" :close-on-click-modal="false" destroy-on-close @close="cancel">
    <div class="settings">
      <p v-if="loading" role="status">正在加载年度规则…</p>
      <form v-if="person" class="editor" @submit.prevent="setQuota(Number(quotaMinutes))">
        <h2>{{ person.name }} · {{ person.kind }} <small>{{ person.unitName }} · #{{ person.userId }}</small></h2>
        <p class="hint">现行{{ person.custom ? '个人' : '学校' }}额度 {{ prettyLimit(person.limitMinutes) }}。全年已用 {{ workingTime(person.annualUsedMinutes) }}，预占 {{ workingTime(person.annualHeldMinutes) }}。</p>
        <label>年度总额度（分钟）
          <input type="number" id="quota-limit" v-model.number="quotaMinutes" required min="0" :max="maxMinutes" step="1" :disabled="saving" />
        </label>
        <p>0 表示无额度。单独设置后，该人员本年度此假别优先使用个人额度。</p>
        <div class="row-actions">
          <ElButton native-type="submit" type="primary" id="quota-save" :loading="saving">保存个人额度</ElButton>
          <button v-if="person.custom" type="button" class="text-link" :disabled="saving" @click="setQuota(null)">恢复学校额度</button>
        </div>
      </form>
      <template v-else-if="policy">
        <form id="leave-policy" class="editor" @submit.prevent="saveRule">
          <h2><FileCheck :size="19"/>假别规则 <small>版本 {{ version }}</small></h2>
          <p class="hint">按计假工时填分钟数，1 个工作日为 480 分钟。每笔均由部门负责人先审，达到下列门槛时需提供证明或继续送审。</p>
          <label>选择假别
            <select id="rule-kind" :value="kind" @change="chooseKind" :disabled="saving">
              <option v-for="k in attendanceKinds" :key="k" :value="k">{{ k }}</option>
            </select>
          </label>
          <div class="pairs" v-if="rule">
            <label v-for="[key,title,id,prompt] in fields" :key="key">{{ title }}（分钟）
              <input type="number" :id="'rule-'+id" v-model.number="rule[key]" :placeholder="prompt"
                :min="key==='limitMinutes'?0:1" :max="maxMinutes" step="1" :disabled="saving"/>
              <small>{{ submitted?.[key] == null ? prompt : (key==='limitMinutes'?'全年 ':'达到 ') + workingTime(Number(submitted[key])) }}</small>
            </label>
          </div>
          <p v-if="issue" class="error" role="alert">{{ issue }}</p>
          <div><ElButton id="rule-save" type="primary" native-type="submit" :disabled="!rule || !!issue" :loading="saving">保存{{ kind }}规则</ElButton></div>
        </form>
        <form class="editor" id="leave-days" @submit.prevent="saveDay">
          <h2><CalendarDays :size="19"/>节假日与调休 <small>{{ policy.days.length }} 天</small></h2>
          <p class="hint">默认周一至周五 08:00–12:00、14:00–18:00 计假，周末休息。请按学校通知录入放假和补班日期。已有假单按提交时的安排核算。</p>
          <div class="pairs">
            <label>日期
              <input type="date" id="day-date" v-model="date" :min="year+'-01-01'" :max="year+'-12-31'" required @change="chooseDay" :disabled="saving"/>
            </label>
            <label>当日安排
              <select id="day-type" v-model="dayType" :disabled="saving">
                <option value="rest">放假休息</option><option value="work">调休上班</option>
              </select>
            </label>
          </div>
          <label>说明
            <input id="day-name" v-model="name" required maxlength="60" placeholder="如教职工调休、元旦放假" :disabled="saving" />
          </label>
          <div><ElButton id="day-save" type="primary" native-type="submit" :loading="saving" :disabled="!name.trim()">保存日期</ElButton></div>
          <div class="days">
            <div class="day" v-for="item in policy.days" :key="item.date" :data-leave-day="item.date">
              <button type="button" @click="editDay(item)" :disabled="saving">
                <b>{{ item.date }} 周{{ weekdays[weekday(item.date)] }} · {{ item.working ? '上班' : '休息' }}</b>
                <p>{{ item.name }}</p>
              </button>
              <button type="button" class="text-link" :disabled="saving" @click="remove(item)"><RotateCcw :size="14"/>恢复默认</button>
            </div>
          </div>
        </form>
      </template>
      <div v-if="failure" class="error" role="alert">{{ failure }}
        <button v-if="!person" class="text-link" :disabled="saving" @click="open(year)">重读当前年度规则</button>
        <p v-else>若额度已变化，请关闭后重新查询。</p>
      </div>
    </div>
  </ElDrawer>
</template>

<style scoped>
.settings,.pairs label { display:grid; gap:20px; grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere; }
.editor { gap:14px; }
#leave-days { padding-top:20px; border-top:1px solid var(--line); }
small,p { font-size:13px; color:var(--muted); font-weight:400; line-height:1.6; }
h2 svg { color:var(--teal); }
small { margin-left:auto; }
.pairs { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(210px,100%),1fr)); gap:14px; }
.pairs label { font-weight:600; gap:6px; }
.pairs small { margin:0; }
.hint { background:#f0f8f6; color:#2b645e; padding:11px 14px; border-radius:9px; }
.day { display:flex; justify-content:space-between; gap:12px; padding-block:12px; border-top:1px solid var(--line); }
.day button:first-child { text-align:left; min-width:0; overflow-wrap:anywhere; }
.day .text-link { white-space:nowrap; }
.settings > .error { position:sticky; bottom:0; background:#fff6f0; border-radius:8px; padding:10px; }
.row-actions { flex-wrap:wrap; }
</style>
