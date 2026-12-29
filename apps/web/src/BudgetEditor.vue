<script setup lang="ts">
import { computed, onScopeDispose, reactive, ref } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Trash2 } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { editBudget, newProject, newUnit, unassigned, validatePlan, type Balance, type Overview } from './budgets'
import { formatAmount } from './reimbursement'
import { currentReviewError, reviewFailureNotice } from './risk-center'

const props = defineProps<{ data: Overview }>()
const emit = defineEmits<{ close: []; saved: [result: Overview]; reload: [] }>()
const draft = reactive(editBudget(props.data))
const initial = JSON.stringify(draft)
const saving = ref(false)
const stale = ref(false)
const notice = ref<ReturnType<typeof reviewFailureNotice>>()
const target = computed(() => ({ key: 'budget', revisionId: props.data.year, baseId: props.data.version }))
const failure = computed(() => currentReviewError(notice.value, target.value))
const checked = computed(() => validatePlan(props.data, draft))
const selected = computed(() => new Set(draft.units.map(unit => unit.unitId)))
let alive = true
onScopeDispose(() => { alive = false })

function usage(balance?: Balance) {
  return balance ? '已扣减和占用 ¥ ' + formatAmount(balance.spentCents + balance.heldCents) : ''
}
function allocation(limit: string, children: { limit: string }[]) {
  const rest = unassigned(limit, children)
  return rest === null ? '' : rest < 0 ? '超额 ¥ ' + formatAmount(-rest) : '未分配 ¥ ' + formatAmount(rest)
}
async function canLeave() {
  if (saving.value) return false
  if (initial === JSON.stringify(draft)) return true
  return !!await ElMessageBox.confirm('本次未发布的预算修改将丢失。', '放弃修改？', {
    confirmButtonText: '放弃修改', cancelButtonText: '继续编辑', type: 'warning',
  }).catch(() => false)
}
defineExpose({ canLeave })
async function close(reload = false) {
  if (!await canLeave()) return
  if (reload) emit('reload')
  else emit('close')
}

async function publish() {
  if (saving.value || stale.value || !alive) return
  const { error, plan } = checked.value
  if (!plan) return ElMessage.warning(error)
  const summary = plan.year + ' 年预算 ¥ ' + formatAmount(plan.limitCents) + '，共 ' + plan.units.length + ' 个部门、'
    + plan.units.reduce((total, unit) => total + unit.projects.length, 0) + ' 个项目，预警线 ' + plan.warningPercent + '%。'
    + (plan.year === props.data.currentYear ? '发布后立即生效。' : '将在该年度生效。')
    + (plan.baseVersion ? '现有占用与支出保留。' : '启用后，当年及以后年度的新提交和退回重提须选择项目。未分配经费的部门将无法提交。')
  const ok = await ElMessageBox.confirm(summary, plan.baseVersion ? '确认调整年度预算？' : '首次启用该年度预算？', {
    type: 'warning', confirmButtonText: '确认发布', cancelButtonText: '继续编辑',
  }).catch(() => false)
  if (!ok || !alive || saving.value || checked.value.plan !== plan) return
  saving.value = true
  notice.value = undefined
  try {
    const saved = await request<Overview>('budgets', plan)
    if (!alive) return
    if (saved.year !== plan.year || saved.version !== plan.baseVersion + 1) throw new ApiError('未能确认发布结果。', true)
    ElMessage.success(saved.year + ' 年度预算 V' + saved.version + ' 已发布')
    emit('saved', saved)
  } catch (err) {
    stale.value = err instanceof ApiError && (err.status === 409 || err.disconnected)
    notice.value = reviewFailureNotice(errorText(err), target.value)
  } finally { saving.value = false }
}
</script>

<template>
  <ElDrawer :model-value="true" :title="data.year + ' 年度 · ' + (data.version ? '调整预算 V' + data.version : '编制预算')"
    size="min(840px, 100%)" :close-on-click-modal="false" :before-close="() => close()" :show-close="!saving">
    <fieldset class="editor" :disabled="saving || stale" @input="notice = undefined">
      <div class="fields">
        <label>年度预算（元）<input id="budget-limit" v-model="draft.limit" inputmode="decimal" placeholder="例如 500000" /></label>
        <label>使用率预警线（%）<input id="budget-percent" v-model="draft.warningPercent" inputmode="numeric" maxlength="3" /></label>
      </div>
      <p>项目编码按年度全校唯一，自动转为大写。已发布部门和编码须保留。可将无占用、无支出的额度调至 0。</p>
      <section v-for="(unit, i) in draft.units" :key="i" class="budget-unit">
        <div class="fields">
          <label>部门 {{ i + 1 }}
            <select class="unit-id" v-model="unit.unitId" :disabled="!!data.units[i]">
              <option disabled :value="0">请选择部门</option>
              <option v-if="data.units[i]" :value="unit.unitId">{{ data.units[i].unitName }}</option>
              <template v-else>
                <option v-for="item in data.directory" :key="item.unitId" :value="item.unitId"
                  :disabled="item.unitId !== unit.unitId && selected.has(item.unitId)">{{ item.unitName }}</option>
              </template>
            </select>
          </label>
          <label>部门额度（元）<input v-model="unit.limit" class="unit-limit" inputmode="decimal" /></label>
          <button v-if="!data.units[i] && draft.units.length > 1" class="action-link danger" @click="draft.units.splice(i, 1)">删除部门</button>
        </div>
        <p>{{ usage(data.units[i]?.balance) }}　{{ allocation(unit.limit, unit.projects) }}</p>
        <div v-for="(project, j) in unit.projects" :key="j" class="project">
          <div class="fields">
            <label>项目编码<input v-model="project.code" class="project-code" placeholder="例如 JS-01" maxlength="32" :disabled="!!data.units[i]?.projects[j]" /></label>
            <label>项目名称<input v-model="project.name" class="project-name" maxlength="64" /></label>
            <label>项目额度（元）<input v-model="project.limit" class="project-limit" inputmode="decimal" /></label>
            <button v-if="!data.units[i]?.projects[j] && unit.projects.length > 1" class="icon-link" aria-label="删除项目"
              @click="unit.projects.splice(j, 1)"><Trash2 :size="16" /></button>
          </div>
          <p v-if="data.units[i]?.projects[j]">{{ usage(data.units[i].projects[j].balance) }}</p>
        </div>
        <button class="action-link row-actions add-project" :disabled="unit.projects.length >= 100" @click="unit.projects.push(newProject())">
          <Plus :size="15" />添加项目
        </button>
      </section>
      <button id="budget-add-unit" class="action-link row-actions" :disabled="draft.units.length >= Math.min(data.directory.length, 200)"
        @click="draft.units.push(newUnit())"><Plus :size="16" />添加部门</button>
      <label>发布说明<input id="budget-reason" v-model="draft.reason" maxlength="500" placeholder="请填写预算依据或调整原因" /></label>
    </fieldset>
    <template #footer>
      <p>{{ usage(data.balance) }}　{{ allocation(draft.limit, draft.units) }}</p>
      <p v-if="failure || checked.error" :class="failure ? 'error' : 'warn'" aria-live="polite">{{ failure || checked.error }}</p>
      <div class="actions">
        <ElButton :disabled="saving" @click="close()">取消</ElButton>
        <ElButton v-if="stale" type="primary" @click="close(true)">刷新并核对最新预算</ElButton>
        <ElButton v-else id="budget-publish" type="primary" :loading="saving" :disabled="!!checked.error" @click="publish">发布预算</ElButton>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped>
.budget-unit { border: 1px solid var(--line); border-radius: 10px; background: #f6fafb; display: grid; gap: 9px; padding: 16px; min-width: 0; }
.fields { display: flex; gap: 14px; align-items: end; flex-wrap: wrap; }
.fields label { flex: 1 1 145px; min-width: 0; font-size: 13px; font-weight: 600; display: grid; gap: 7px; }
.fields button { height: 42px; }
.project { border-top: 1px solid var(--line); padding-top: 12px; }
.project p { margin-top: 6px; }
.project-code { text-transform: uppercase; }
.actions { justify-content: flex-end; margin-top: 10px; }
p { font-size: 13px; overflow-wrap: anywhere; }
</style>
