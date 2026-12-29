<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Check, ChevronRight, History, RefreshCw, RotateCcw, Settings2 } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { localTime } from './office'
import { basisLabel, formatAmount } from './reimbursement'
import { editPolicy, labels, levels, policyPayload, type Policy } from './risk-center'
import { createReadGuard } from './scoped-read'

const emit = defineEmits<{ published: [] }>()
const path = 'admin/risk-policies'
const guard = createReadGuard()
const history = ref<Policy[]>([])
const active = computed(() => history.value[0])
const selected = ref<Policy>()
const draft = ref<ReturnType<typeof editPolicy>>()
const dirty = computed(() => !!draft.value && JSON.stringify(draft.value) !== JSON.stringify(editPolicy(active.value)))
const loading = ref(false)
const saving = ref(false)
const stale = ref(false)
const failure = ref('')
const error = ref('')
const drawer = ref(false)

async function canLeave() {
  if (saving.value) return false
  if (!dirty.value) return true
  return !!await ElMessageBox.confirm('尚未发布的风控规则修改将丢失。', '放弃修改？', {
    confirmButtonText: '放弃修改', cancelButtonText: '继续编辑', type: 'warning',
  }).catch(() => false)
}
defineExpose({ canLeave })

async function refresh() {
  if (loading.value || !await canLeave() || guard.released()) return
  const ticket = guard.begin()
  loading.value = true
  failure.value = error.value = ''
  try {
    const data = await request<Policy[]>(path, undefined, undefined, ticket.signal)
    if (!guard.accepts(ticket)) return
    if (!Array.isArray(data) || !data.length) throw new ApiError('未找到生效的风控规则。')
    const current = editPolicy(data[0])
    history.value = data
    draft.value = current
    stale.value = false
  } catch (err) {
    if (guard.accepts(ticket)) {
      failure.value = errorText(err)
      stale.value = true
    }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}

async function restore() {
  const prior = selected.value
  if (!prior || stale.value || saving.value || !await canLeave() || guard.released()) return
  draft.value = { ...editPolicy(prior), reason: '恢复 V' + prior.version + ' 的风控参数' }
  error.value = ''
  drawer.value = false
  ElMessage.info('已载入 V' + prior.version + '，核对后发布即可生效。')
}

async function publish() {
  if (stale.value || saving.value || loading.value || !draft.value) return
  error.value = ''
  let body
  try { body = policyPayload(draft.value, active.value) }
  catch (err) { error.value = errorText(err); return }
  const count = body.checks.filter(c => c.enabled).length
  const ok = await ElMessageBox.confirm(basisLabel(body.thresholdBasis) + '达到 ' + formatAmount(body.thresholdCents) + ' 元预警，启用 ' + count +
    ' 项合同检查。发布后，新提交及退回重提使用此版，既有单据保留原规则。', '发布风控规则 V' + (body.baseVersion + 1) + '？',
    { confirmButtonText: '确认发布', cancelButtonText: '继续核对', type: 'warning' }).catch(() => false)
  if (!ok || guard.released() || saving.value || loading.value || active.value.version !== body.baseVersion) return
  const ticket = guard.begin()
  saving.value = true
  try {
    const saved = await request<Policy>(path, body, 'POST', ticket.signal)
    if (!guard.accepts(ticket)) return
    if (saved.version <= body.baseVersion) throw new ApiError('发布结果不明确。', false, 409)
    draft.value = editPolicy(saved)
    history.value.unshift(saved)
    emit('published')
    ElMessage.success('风控规则 V' + saved.version + ' 已生效')
  } catch (err) {
    if (!guard.accepts(ticket)) return
    stale.value = err instanceof ApiError && (err.status === 409 || err.disconnected)
    error.value = errorText(err) + (stale.value ? ' 请刷新核对最新版本后再编辑。' : '')
  } finally { if (guard.accepts(ticket)) saving.value = false }
}

onMounted(refresh)
onScopeDispose(() => guard.cancel())
</script>

<template>
  <div class="columns risk-settings">
    <section class="panel">
      <div class="panel-title">
        <h2><Settings2 />风控规则<span v-if="active" id="risk-version" class="tag">V{{ active.version }} 生效中</span></h2>
        <button type="button" class="text-link" :disabled="loading || saving" id="risk-policy-refresh" @click="refresh">
          <RefreshCw :size="15" :class="{ spin: loading }" />刷新
        </button>
      </div>
      <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
      <p v-if="loading" class="result-placeholder">正在读取风控规则…</p>
      <form v-else-if="draft" @submit.prevent="publish">
        <fieldset class="form-body" :disabled="saving">
          <h3>预警口径与阈值</h3>
          <label class="basis">发票和签收单
            <select id="risk-basis" v-model="draft.thresholdBasis">
              <option value="unit_price">按单价预警</option>
              <option value="line_amount">按行合计预警</option>
            </select>
          </label>
          <p class="hint">例如 2 件各 600 元，按{{ basisLabel(draft.thresholdBasis) }}比较
            {{ draft.thresholdBasis === 'line_amount' ? '1,200' : '600' }} 元。所选金额缺失时提示人工核对。</p>
          <div class="limits">
            <label>{{ basisLabel(draft.thresholdBasis) }}阈值
              <span><input id="risk-threshold" v-model="draft.threshold" inputmode="decimal" maxlength="12" />元</span>
              <small>达到或超过时预警</small>
            </label>
            <label>付款期限
              <span><input id="risk-days" v-model="draft.days" inputmode="numeric" maxlength="2" />天</span>
              <small>不超过此天数时提醒</small>
            </label>
            <label>质保期限
              <span><input id="risk-months" v-model="draft.months" inputmode="numeric" maxlength="3" />个月</span>
              <small>短于此期限时提醒</small>
            </label>
          </div>
          <h3>合同检查</h3>
          <p class="hint">补充词逐行填写，每项最多 20 个，每个 2 至 32 字。等级仅用于补充词。关闭检查后，该项转人工核对。</p>
          <div v-for="check in draft.checks" :key="check.code" class="check-row">
            <label class="switch">
              <input :id="'risk-enabled-' + check.code" type="checkbox" v-model="check.enabled" />
              <span>{{ labels[check.code] }}<small v-if="!check.enabled">人工核对</small></span>
            </label>
            <textarea :id="'risk-keywords-' + check.code" v-model="check.words" :disabled="!check.enabled"
              :aria-label="labels[check.code] + '补充词'" rows="2" placeholder="可选，每行一个补充词"></textarea>
            <select :id="'risk-level-' + check.code" v-model="check.level" :disabled="!check.enabled"
              :aria-label="labels[check.code] + '补充词风险等级'">
              <option value="medium">中风险</option><option value="high">高风险</option>
            </select>
          </div>
          <label class="reason">变更原因
            <textarea id="risk-reason" rows="2" maxlength="200" placeholder="填写本次调整的原因，发布后保留记录" v-model="draft.reason"></textarea>
          </label>
          <p v-if="error" class="error hint" role="alert">{{ error }}</p>
          <div class="actions">
            <p class="hint">{{ dirty ? '有未发布的修改' : '新规则仅影响新提交和退回重提' }}</p>
            <ElButton id="risk-publish" native-type="submit" type="primary" :loading="saving" :disabled="stale || !dirty">
              <Check v-if="!saving" :size="16" />发布规则
            </ElButton>
          </div>
        </fieldset>
      </form>
    </section>
    <section class="panel risk-history">
      <div class="panel-title"><h2><History />版本历史 <small>{{ history.length }} 版</small></h2></div>
      <button v-for="item in history" :key="item.version" :data-policy-version="item.version" class="history-item"
        :disabled="loading || saving" @click="selected = item; drawer = true">
        <span><b>V{{ item.version }}</b> <span v-if="item === active" class="tag">生效中</span><ChevronRight :size="16" /></span>
        <span class="multiline">{{ item.reason }}</span>
        <small>{{ basisLabel(item.thresholdBasis) }}阈值 ¥ {{ formatAmount(item.thresholdCents) }}</small>
        <small>{{ item.publishedBy }} · {{ localTime(item.publishedAt) }}</small>
      </button>
    </section>
    <ElDrawer v-model="drawer" title="风控规则详情" size="min(530px, 100%)" class="risk-policy-drawer">
      <div v-if="selected">
        <h2>V{{ selected.version }} <span v-if="selected === active" class="tag">生效中</span></h2>
        <p>{{ selected.publishedBy }} · {{ localTime(selected.publishedAt) }}</p>
        <p class="multiline">{{ selected.reason }}</p>
        <div class="threshold-summary">
          <p>{{ basisLabel(selected.thresholdBasis) }}达到 {{ formatAmount(selected.thresholdCents) }} 元</p>
          <p>付款期限不超过 {{ selected.paymentDays }} 天</p>
          <p>质保期限短于 {{ selected.warrantyMonths }} 个月</p>
        </div>
        <section v-for="item in selected.checks" :key="item.code" class="prior">
          <h3>{{ labels[item.code] }}
            <span class="tag" :class="{ neutral: !item.enabled }">{{ item.enabled ? '启用' : '人工核对' }}</span>
          </h3>
          <p>补充词 · {{ levels[item.level] }}</p>
          <p class="multiline">{{ item.keywords.join('\n') || '未设置' }}</p>
        </section>
      </div>
      <template #footer v-if="selected !== active">
        <ElButton id="risk-restore" type="primary" :disabled="saving || stale" @click="restore"><RotateCcw :size="16" />载入此版参数</ElButton>
      </template>
    </ElDrawer>
  </div>
</template>

<style scoped>
.risk-settings { grid-template-columns: minmax(0, 1fr) minmax(255px, 26%); }
.basis { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 14px 0 8px; font-weight: 600; }
.basis select { width: 165px; }
.limits { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 15px; margin: 16px 0 26px; }
.limits label, .reason { display: grid; gap: 8px; font-weight: 600; }
.limits span { display: flex; align-items: center; gap: 8px; padding-right: 12px; white-space: nowrap; color: var(--muted); font-weight: 400; }
.limits span, select, textarea { border: 1px solid #d6e1e5; border-radius: 8px; }
.limits span:focus-within, select:focus, textarea:focus { outline: 2px solid #85c4bb; }
.limits input { border: none; width: 100%; min-width: 0; height: 41px; outline: none; padding: 0 12px; font-weight: 600; font-size: 16px; color: #143c48; background: transparent; }
small { display: block; color: var(--muted); font-size: 12px; font-weight: 400; }
.check-row { display: grid; grid-template-columns: minmax(140px, 27%) minmax(0, 1fr) 95px; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
.switch { display: flex; gap: 9px; align-items: center; cursor: pointer; }
.switch input { width: 17px; height: 17px; accent-color: var(--teal); flex-shrink: 0; margin: 0; }
select, textarea { padding: 8px 10px; max-width: 100%; width: 100%; line-height: 1.5; font-weight: 400; font-size: 13px; background: white; }
textarea { resize: vertical; min-height: 45px; }
textarea:disabled, select:disabled { background: #f4f8f9; color: #6d8088; }
.reason { margin-top: 20px; }
.actions, .prior h3, .history-item > span:first-child { display: flex; align-items: center; gap: 10px; justify-content: space-between; }
.actions .hint { margin: 0; }
.history-item { padding: 18px 22px; text-align: left; width: 100%; display: grid; gap: 7px; overflow-wrap: anywhere; }
.history-item + .history-item { border-top: 1px solid var(--line); }
.history-item svg { margin-left: auto; color: var(--muted); }
.history-item:hover, .threshold-summary { background: #f1f8f8; }
.threshold-summary { margin-top: 16px; border-radius: 10px; padding: 14px; }
.prior { padding: 14px 0; border-bottom: 1px solid var(--line); }
.prior p, .risk-policy-drawer p { margin-top: 6px; overflow-wrap: anywhere; }
@media(max-width:1050px) { .risk-settings { grid-template-columns: 1fr; } }
@media(max-width:650px) {
  .limits { grid-template-columns: 1fr; }
  .check-row { grid-template-columns: 1fr 96px; gap: 7px; }
  .check-row textarea { grid-column: 1 / -1; grid-row: 2; }
}
</style>
