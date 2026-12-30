<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElButton, ElInput } from 'element-plus'
import {
  BriefcaseBusiness, Building2, CircleAlert, ClipboardCheck, FileSearch, Landmark, Monitor,
  Plane, RotateCcw, Save, ShoppingCart, TriangleAlert, Wrench, type LucideIcon,
} from '@lucide/vue'
import {
  ApiError, approvalPath, bands, categories, formatAmount, precheck, quantityText, toCents,
  type Category, type Draft, type Expense, type Precheck,
} from './reimbursement'

import BudgetTrial from './BudgetTrial.vue'
import AiAdvice from './AiAdvice.vue'
import { guideInput } from '../../shared/ai-advice'
import { selection, type StartDraft } from './claim-drafts'

const props = defineProps<{ draft: Draft | null; offline: boolean; rulesReady: boolean; allowDrafts: boolean; teacher: boolean }>()
const emit = defineEmits<{
  save: [item: Expense]
  continue: [item: StartDraft]
  reset: []
  offline: []
  online: []
  retry: []
}>()

const icons: Record<Category, LucideIcon> = {
  procurement: ShoppingCart, repair: Wrench, rental: Monitor, service: BriefcaseBusiness, travel: Plane,
}
const duties = ['初审业务真实性', '复核票据、合同及佐证材料', '按制度审核分管部门经费事项', '按制度终审报账单据']
const category = ref<Category>(props.draft?.category ?? 'procurement')
const amount = ref(props.draft ? (props.draft.amountCents / 100).toFixed(2) : '')
const cents = computed(() => toCents(amount.value))
const trial = ref<InstanceType<typeof BudgetTrial>>()
function continueDraft() {
  if (amount.value.trim() && !cents.value) { touched.value = true; return }
  const data = trial.value?.data
  emit('continue', {
    category: category.value, amountCents: cents.value ?? 0,
    ...(data && selection(data, trial.value?.project?.code || '')),
  })
}
const touched = ref(false)
const busy = ref(false)
const failure = ref('')
const result = ref<Precheck | null>(null)
const approvalSteps = computed(() => result.value?.approvalSteps ?? approvalPath)
const invalid = computed(() => touched.value && cents.value === null)

watch([amount, category], () => {
  result.value = null
  failure.value = ''
})

function reset() {
  emit('reset')
  amount.value = ''
  category.value = 'procurement'
  touched.value = false
  failure.value = ''
  result.value = null
}

function submitDraft() {
  touched.value = true
  if (cents.value) emit('save', { category: category.value, amountCents: cents.value })
}

async function runCheck() {
  touched.value = true
  if (!cents.value || busy.value) return
  busy.value = true
  result.value = null
  failure.value = ''
  try {
    result.value = await precheck({ category: category.value, amountCents: cents.value })
    emit('online')
  } catch (err) {
    failure.value = err instanceof ApiError ? err.message : '预检服务异常，请重试。'
    if (err instanceof ApiError && err.disconnected) emit('offline')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="offline" class="offline-notice" role="alert">
    <CircleAlert :size="17" /><span>暂时无法连接，材料预检不可用。{{ allowDrafts && !teacher ? '仍可保存本地草稿。' : '' }}</span>
    <button @click="emit('retry')">重新连接</button>
  </div>
  <div class="columns">
    <section>
      <form class="panel" @submit.prevent="runCheck">
        <div class="panel-title">
          <h2><Building2 />{{ draft ? '编辑草稿' : '报账信息' }}</h2>
          <button type="button" class="text-link" :disabled="busy" @click="reset">
            <RotateCcw :size="14" />{{ draft ? '新建报账' : '重置' }}
          </button>
        </div>
        <div class="form-body">
          <fieldset :disabled="busy">
            <legend>报账类型</legend>
            <div class="categories">
              <label v-for="(name, key) in categories" :key="key" :class="{ selected: category === key }">
                <input v-model="category" type="radio" name="category" :value="key" />
                <component :is="icons[key]" :size="23" />{{ name }}
              </label>
            </div>
          </fieldset>
          <label for="amount" class="amount-label">报账金额</label>
          <ElInput id="amount" v-model="amount" :class="{ invalid }" :disabled="busy"
            placeholder="0.00" inputmode="decimal" :aria-invalid="invalid"
            autocomplete="off" @blur="touched = !!amount">
            <template #prefix>¥</template>
            <template #suffix>元</template>
          </ElInput>
          <p v-if="invalid" role="alert" class="hint error">请输入 0.01 至 999,999,999.99 元的金额，最多两位小数。</p>
          <p v-else class="hint">{{ cents ? '报账合计　¥ ' + formatAmount(cents) : '以人民币元为单位，最多保留两位小数。' }}</p>
          <BudgetTrial v-if="teacher" ref="trial" :amount="cents" />
          <div class="actions">
            <ElButton native-type="submit" type="primary" :loading="busy" :disabled="offline">
              <ClipboardCheck v-if="!busy" :size="17" />{{ busy ? '预检中' : '材料预检' }}
            </ElButton>
            <ElButton v-if="teacher" id="draft-continue" :disabled="busy || offline" @click="continueDraft">
              {{ draft ? '继续填写报账' : '填写报账' }}
            </ElButton>
            <ElButton v-if="allowDrafts && !teacher" :disabled="busy" @click="submitDraft"><Save :size="16" />保存本地草稿</ElButton>
          </div>
        </div>
      </form>
      <section class="panel results" aria-live="polite">
        <div class="panel-title">
          <h2><FileSearch />预检结果</h2>
          <span class="tag" :class="result?.reviewRequired || failure ? 'amber' : 'neutral'">
            {{ busy ? '正在预检' : failure ? '预检失败' : result ? result.reviewRequired ? '需人工复核' : '已预检' : '待预检' }}
          </span>
        </div>
        <div v-if="result" class="result-body">
          <h3>{{ categories[result.category] }} · ¥ {{ formatAmount(result.amountCents) }}</h3>
          <div class="policy-summary">
            <strong>材料规则 V{{ result.ruleVersion }} · {{ result.policyName }}</strong>
            <div v-for="item in result.requirements" :key="item.code" class="requirement">
              <span>{{ item.label }}</span>
              <span class="tag" :class="{ neutral: !item.min }">{{ quantityText(item) }}</span>
            </div>
            <p>每份附件仅归入一种材料，整单最多 8 份。</p>
          </div>
          <p v-if="!result.formal">金额区间　{{ bands[result.band] }}</p>
          <ul><li v-for="(text, i) in result.notices" :key="i">{{ text }}</li></ul>
          <AiAdvice v-if="teacher && !offline && result.amountCents === cents && result.category === category"
            :input="guideInput(category, result.amountCents, [])" :stamp="result.ruleVersion" />
          <p v-if="!result.formal" class="warn">正式制度待确认，试点报账可由经办教师从报账草稿或小程序提交。</p>
        </div>
        <p v-else-if="failure" class="result-placeholder error" role="alert">{{ failure }}</p>
        <p v-else class="result-placeholder">
          {{ busy ? '正在核对金额区间…' : '预检后将在此显示金额区间与材料提示。' }}
        </p>
      </section>
    </section>
    <aside class="panel approval">
      <div class="panel-title"><h2><Landmark />默认审批路径</h2><span class="tag">{{ approvalSteps.length }} 级审批</span></div>
      <p class="hint">正式提交时按部门、类别和金额匹配审批层级及会签人，实际进度可在报账详情查看。</p>
      <ol>
        <li v-for="(step, i) in approvalSteps" :key="i">
          <span>{{ i + 1 }}</span>
          <div><h3>{{ step }}</h3><p>{{ duties[i] }}</p></div>
        </li>
      </ol>
      <div v-if="!rulesReady && !result?.formal" class="policy">
        <h3><TriangleAlert :size="16" />正式制度待确认</h3>
        <p>请预检具体金额，核对当前档位能否提交。提交和退回重提时将核对最新版本。</p>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.actions { flex-wrap:wrap; gap:10px; }
.actions .el-button + .el-button { margin-left:0; }
</style>
