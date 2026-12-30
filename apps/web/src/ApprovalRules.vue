<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElButton, ElMessageBox } from 'element-plus'
import { Plus, Route as RouteIcon, X } from '@lucide/vue'
import { errorText, request } from './api'
import { candidates, coCandidates, identity, missingStages, ruleConflict, ruleRange, signerKinds, stages,
  type Center, type Commit, type Route, type Rule, type RulePreview, type Stage } from './approval-center'
import { approvers, roles, type Unit, type User } from './office'
import { categories, formatAmount, toCents, type Category } from './reimbursement'
import { createReadGuard } from './scoped-read'

const props = defineProps<{ unit: Unit; route: Route; users: User[]; person: (id: number) => string; center: Center; commit: Commit }>()
const categoriesWithDefault = { ...categories, '*': '所有类别' }
const role = (stage: Stage) => roles[approvers[stage - 1]]
const required = computed(() => props.center.required.stages)
const rules = computed(() => props.center.rules.filter(r => r.unitId === props.unit.id)
  .sort((a, b) => Number(b.enabled) - Number(a.enabled) || Number(a.category === '*') - Number(b.category === '*')
    || a.category.localeCompare(b.category) || a.minCents - b.minCents))
function describe(rule: Rule) {
  const lower = rule.minCents ? '满 ' + formatAmount(rule.minCents) + ' 元' : ''
  const upper = rule.maxCents === null ? '' : '低于 ' + formatAmount(rule.maxCents) + ' 元'
  return categoriesWithDefault[rule.category] + ' · ' + ([lower, upper].filter(Boolean).join(' 且 ') || '不限金额')
}

function draft(row?: Rule) {
  const rule: Rule = row ? { ...row, stages: [...row.stages], coSigners: [...row.coSigners] }
    : { id: 0, version: 0, unitId: props.unit.id, name: '', category: '*', enabled: true,
        stages: [...stages], minCents: 0, maxCents: null, coSigners: [] }
  return { rule, minimum: String(rule.minCents / 100),
    maximum: rule.maxCents == null ? '' : String(rule.maxCents / 100), reason: '' }
}
const form = ref<ReturnType<typeof draft>>()
const original = ref('')
const dirty = computed(() => !!form.value && original.value !== JSON.stringify(form.value))
defineExpose({ dirty })
function edit(row?: Rule) {
  form.value = draft(row)
  original.value = JSON.stringify(form.value)
}
async function cancel() {
  if (dirty.value && !await ElMessageBox.confirm('尚未保存的规则修改将丢失。', '放弃修改？',
    { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }).catch(() => false)) return
  form.value = undefined
}
const lanes = computed(() => {
  const rule = form.value?.rule
  if (!rule) return []
  return stages.map(stage => ({
    stage, primary: props.route.approvers[stage - 1], active: rule.stages.includes(stage),
    options: coCandidates(props.users, props.route, rule, stage),
    signed: rule.coSigners.filter(co => co.stage === stage),
  }))
})
function add(stage: Stage, event: Event) {
  const select = event.target as HTMLSelectElement
  const userId = Number(select.value)
  select.value = ''
  const rule = form.value?.rule
  if (rule && rule.coSigners.length < 8 && coCandidates(props.users, props.route, rule, stage).some(u => u.id === userId))
    rule.coSigners.push({ stage, userId })
}
const proposal = computed(() => {
  if (!form.value) return
  const { rule, minimum, maximum } = form.value
  const range = ruleRange(minimum, maximum)
  if (!range) return
  return { ...rule, ...range, name: rule.name.trim(), stages: stages.filter(stage => rule.stages.includes(stage)) }
})
const issue = computed(() => {
  const rule = proposal.value
  if (!rule) return '请用元填写金额，保留至多两位小数。上限须高于起点，区间内至少有一笔可报金额。'
  if (rule.id && rules.value.find(r => r.id === rule.id)?.version !== rule.version)
    return '这条规则已被其他人更新。请保留所需内容，取消编辑后重新打开最新版本。'
  const overlap = ruleConflict(rule, rules.value)
  if (overlap) return '与已启用的「' + overlap.name + '」金额区间重叠，请调整区间或先停用一条规则。'
  if (rule.enabled) {
    const missing = missingStages(rule, required.value)
    if (missing.length) return '启用前请补选学校必经岗位（' + missing.map(role).join('、') + '）。'
    for (const co of rule.coSigners) {
      if (rule.stages.some(s => props.route.approvers[s - 1] === co.userId)
        || !candidates(props.users, rule.unitId, co.stage).some(u => u.id === co.userId))
        return props.person(co.userId) + '已是主审或不再符合岗位要求，请移除该会签人。'
    }
  }
  return ''
})
const ready = computed(() => dirty.value && !!proposal.value?.name && !!form.value?.reason.trim() && !issue.value)
async function save() {
  const rule = proposal.value
  if (!form.value || !rule || !ready.value) return
  const title = rule.enabled ? '保存并启用' : '保存为停用'
  const summary = props.unit.name + ' · ' + rule.name + ' · ' + describe(rule) + '。'
    + rule.stages.map(role).join(' → ') + '，另有 ' + rule.coSigners.length + ' 人会签。'
    + (rule.enabled ? '新提交和退回重提按新配置匹配。' : '新提交将跳过此规则。') + '在途单据保持原安排。'
  if (await props.commit('rules', { ...rule, reason: form.value.reason.trim() }, title, summary)) form.value = undefined
}

const teachers = computed(() => props.users.filter(u => u.unitId === props.unit.id && u.enabled && u.roles.includes('teacher')))
const owner = ref(teachers.value[0]?.id ?? 0)
const category = ref<Category>('procurement')
const amount = ref('')
const reads = createReadGuard()
const busy = ref(false)
const problem = ref('')
const preview = ref<RulePreview>()
function reset() {
  reads.cancel()
  busy.value = false
  problem.value = ''
  preview.value = undefined
}
watch([owner, category, amount, () => props.center, () => !!form.value], reset)
watch(teachers, values => { if (!values.some(u => u.id === owner.value)) owner.value = values[0]?.id ?? 0 })
onBeforeUnmount(() => reads.cancel())
async function simulate() {
  const amountCents = toCents(amount.value)
  if (!owner.value || !amountCents || busy.value) return
  reset()
  const ticket = reads.begin()
  busy.value = true
  try {
    const value = await request<RulePreview>('admin/approval-center/preview', {
      ownerId: owner.value, category: category.value, amountCents,
    }, 'POST', ticket.signal)
    if (reads.accepts(ticket)) preview.value = value
  } catch (err) {
    if (reads.accepts(ticket)) problem.value = errorText(err)
  } finally {
    if (reads.accepts(ticket)) busy.value = false
  }
}
</script>

<template>
  <section v-if="form" class="editor form-body">
    <div class="bar">
      <h2>{{ form.rule.id ? '编辑规则' : '新增规则' }}<small v-if="form.rule.id">版本 {{ form.rule.version }}</small></h2>
      <label class="check"><input id="rule-enabled" v-model="form.rule.enabled" type="checkbox" />启用规则</label>
    </div>
    <div class="fields">
      <label>规则名称<input id="rule-name" v-model="form.rule.name" maxlength="40" placeholder="如 小额差旅报账" /></label>
      <label>报账类别<select id="rule-category" v-model="form.rule.category">
        <option v-for="(name, code) in categoriesWithDefault" :key="code" :value="code">{{ name }}</option>
      </select></label>
      <label>起点（元，含）<input id="rule-min" v-model="form.minimum" inputmode="decimal" /></label>
      <label>上限（元，不含）<input id="rule-max" v-model="form.maximum" inputmode="decimal" placeholder="留空不限" /></label>
    </div>
    <div>
      <h3>审批顺序与会签</h3>
      <p class="hint">全校必经岗位为{{ required.map(role).join('、') }}。每个岗位须主审与会签人全部通过，任一人退回即结束本轮。每条规则最多增加 8 人会签。</p>
    </div>
    <div class="lanes">
      <div v-for="lane in lanes" :key="lane.stage" class="lane" :class="{ active: lane.active }">
        <label class="check"><input :id="'rule-stage-' + lane.stage" v-model="form.rule.stages" type="checkbox" :value="lane.stage"
          :disabled="(lane.active && required.includes(lane.stage)) || !!lane.signed.length" />{{ role(lane.stage) }}<small v-if="required.includes(lane.stage)">必经</small></label>
        <template v-if="lane.active">
          <p>主审 · {{ lane.primary ? person(lane.primary) : '自动匹配' }}</p>
          <div v-for="co in lane.signed" :key="co.userId" class="signer">
            会签 · {{ person(co.userId) }}
            <button :aria-label="'移除会签人' + person(co.userId)" @click="form.rule.coSigners = form.rule.coSigners.filter(c => c.userId !== co.userId)"><X :size="15" /></button>
          </div>
          <select :id="'rule-co-' + lane.stage" :aria-label="role(lane.stage) + '添加会签人'"
            :disabled="!lane.options.length || form.rule.coSigners.length >= 8" @change="add(lane.stage, $event)">
            <option value="">{{ form.rule.coSigners.length >= 8 ? '已满 8 人' : lane.options.length ? '＋ 选择同岗会签人' : '暂无其他候选人' }}</option>
            <option v-for="user in lane.options" :key="user.id" :value="user.id">{{ identity(user) }} · {{ user.unitName }}</option>
          </select>
          <small v-if="!required.includes(lane.stage) && lane.signed.length">取消岗位前先移除会签人</small>
        </template>
        <p v-else-if="required.includes(lane.stage)" class="error">请勾选此必经岗位后再启用规则。</p>
        <p v-else>本规则跳过此岗</p>
      </div>
    </div>
    <label>变更原因<input id="rule-reason" v-model="form.reason" maxlength="200" placeholder="填写制度依据或调整原因，最多 200 字" /></label>
    <p v-if="issue" class="error" role="alert">{{ issue }}</p>
    <p v-else-if="proposal">{{ describe(proposal) }} · {{ proposal.stages.map(role).join(' → ') }} · {{ proposal.coSigners.length }} 人会签</p>
    <div class="row-actions">
      <ElButton id="rule-save" type="primary" :disabled="!ready" @click="save">{{ form.rule.enabled ? '保存并启用' : '保存为停用' }}</ElButton>
      <button class="text-link" @click="cancel">取消编辑</button>
    </div>
  </section>
  <section v-else class="editor form-body">
    <div class="bar">
      <h2><RouteIcon :size="19" />部门报账规则<small>{{ rules.filter(r => r.enabled).length }} 条启用</small></h2>
      <ElButton id="rule-new" type="primary" @click="edit()"><Plus :size="16" />新增规则</ElButton>
    </div>
    <p>按本部门和报账金额匹配。优先使用具体类别，其次使用「所有类别」，未命中时按默认四级审批。仅影响新申请和退回重提。</p>
    <div v-if="rules.length" class="rules">
      <div v-for="row in rules" :key="row.id" class="rule" :data-rule="row.id">
        <div><strong>{{ row.name }}</strong><p>{{ describe(row) }}</p></div>
        <div>{{ row.stages.map(role).join(' → ') }}<p>版本 {{ row.version }} · {{ row.coSigners.length }} 人会签</p>
          <p v-if="missingStages(row, required).length" class="error">缺少必经岗位，须补齐或停用后才能提交报账。</p>
        </div>
        <span class="tag" :class="{ neutral: !row.enabled }">{{ row.enabled ? '已启用' : '已停用' }}</span>
        <button class="action-link rule-edit" :aria-label="'编辑' + row.name" @click="edit(row)">编辑</button>
      </div>
    </div>
    <div v-else class="path">本部门尚未配置规则。默认流程为 {{ stages.map(role).join(' → ') }}</div>
    <div>
      <h3>试算审批路径</h3>
      <p class="hint">使用已保存的规则，展示各岗位主审和会签人。临时代理在实际审批时生效。</p>
    </div>
    <div v-if="teachers.length" class="fields">
      <label>经办教师<select id="rule-owner" v-model="owner">
        <option v-for="teacher in teachers" :key="teacher.id" :value="teacher.id">{{ identity(teacher) }}</option>
      </select></label>
      <label>报账类别<select id="rule-preview-category" v-model="category">
        <option v-for="(name, code) in categories" :key="code" :value="code">{{ name }}</option>
      </select></label>
      <label>报账金额（元）<input id="rule-amount" v-model="amount" inputmode="decimal" placeholder="如 5000.00" @keydown.enter="simulate" /></label>
      <ElButton id="rule-preview" type="primary" plain :loading="busy" :disabled="!toCents(amount) || !owner" @click="simulate">试算流程</ElButton>
    </div>
    <p v-else>该部门暂无在岗经办教师。</p>
    <p v-if="amount && !toCents(amount)" class="error">请填写正数金额，最多保留两位小数。</p>
    <p v-if="problem" class="error" role="alert">{{ problem }}</p>
    <div v-if="preview" id="rule-path" class="path" role="status">
      <strong>{{ preview.ruleName }}</strong>
      <ol>
        <li v-for="stage in stages.filter(s => preview?.steps.some(item => item.stage === s))" :key="stage">
          <strong>{{ role(stage) }}</strong>
          <p v-for="step in preview.steps.filter(s => s.stage === stage)" :key="step.userId">{{ signerKinds[step.kind] }} · {{ step.name }}</p>
        </li>
      </ol>
    </div>
  </section>
</template>

<style scoped>
.editor { grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
.bar, .signer { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.bar { flex-wrap: wrap; }
.bar svg, .path { color: var(--teal); }
.bar .el-button svg { color: inherit; margin-right: 5px; }
.fields, .lanes, .path ol { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr)); }
.fields { align-items: end; }
.fields label, .lane { min-width: 0; display: grid; gap: 9px; grid-template-columns: minmax(0, 1fr); }
.fields label, .check { font-weight: 600; }
.fields .el-button { height: 42px; }
.lane { align-content: start; padding: 14px; border: 1px solid var(--line); border-top: 3px solid var(--line); border-radius: 8px; }
.lane.active { border-top-color: var(--teal); }
.lane small { color: var(--muted); font-weight: 400; }
.lane select { padding: 0 6px; font-size: 13px; }
.signer { background: #e7f6f2; font-size: 13px; padding-left: 8px; border-radius: 6px; }
.signer button { padding: 8px; display: flex; }
.rules { max-height: 380px; overflow-y: auto; }
.rule { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr) auto auto; align-items: center; gap: 16px; border-top: 1px solid var(--line); padding-block: 13px; }
.rule:last-child { border-bottom: 1px solid var(--line); }
.rule p { margin-top: 4px; font-variant-numeric: tabular-nums; }
.path { background: #f1f9f7; padding: 15px; border-radius: 9px; line-height: 1.6; }
.path ol { list-style-position: inside; margin-top: 12px; color: #1b3236; }
.path li { border-left: 2px solid #9dcfc7; padding-left: 12px; }
@media (max-width: 767px) {
  .rule { grid-template-columns: minmax(0, 1fr) auto; gap: 7px; }
  .rule > div:nth-child(2) { grid-row: 2; }
}
</style>
