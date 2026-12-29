<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { ExternalLink, History, MessageSquareText } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { localTime, notificationScope, type Claim, type Scope, type User } from './office'
import { createReadGuard } from './scoped-read'
import {
  currentReviewError, feedback, feedbackBody, kinds, levels, reviewFailureNotice, statuses, validateDetail,
  type Action, type Detail, type RiskRow,
} from './risk-center'

const props = defineProps<{ row: RiskRow; user: User }>()
const emit = defineEmits<{ close: []; saved: []; open: [scope: Scope, claim: Claim] }>()
const visible = ref(true)
const guard = createReadGuard()
const path = 'risk/records/' + props.row.key
const detail = ref<Detail>()
const record = computed(() => detail.value?.record)
const failure = ref('')
const notice = ref<ReturnType<typeof reviewFailureNotice>>()
const target = computed(() => ({ key: props.row.key, revisionId: props.row.revisionId, baseId: detail.value?.history[0]?.id ?? 0 }))
const warning = computed(() => currentReviewError(notice.value, target.value))
const busy = ref(false)
const saving = ref(false)
const stale = ref(false)
const action = ref<Action | ''>('')
const note = ref('')
const payload = computed(() => detail.value && feedbackBody(detail.value, action.value, note.value))
const choices = computed(() => (Object.keys(feedback) as Action[]).filter(a =>
  detail.value && feedbackBody(detail.value, a, '可用')))
const hints = {
  correct: '说明识别哪里有误，并写出正确内容或风险等级',
  dismiss: '说明排除这条提示的依据', confirm: '填写确认依据及核对结果',
  withdraw: '说明撤回当前反馈的原因',
}
async function load() {
  const ticket = guard.begin()
  failure.value = ''
  detail.value = notice.value = undefined
  busy.value = true
  try {
    const data = await request<Detail>(path, undefined, undefined, ticket.signal)
    if (guard.accepts(ticket)) {
      detail.value = validateDetail(data, props.row)
      stale.value = false
      action.value = ''
    }
  } catch (err) { if (guard.accepts(ticket)) failure.value = errorText(err) }
  finally { if (guard.accepts(ticket)) busy.value = false }
}

async function canLeave() {
  if (saving.value) return false
  if (!note.value.trim()) return true
  return !!await ElMessageBox.confirm('关闭后未提交的反馈将丢失。', '放弃反馈？', {
    confirmButtonText: '放弃反馈', cancelButtonText: '继续填写', type: 'warning',
  }).catch(() => false)
}
defineExpose({ canLeave })
async function close(done: () => void) {
  if (await canLeave()) {
    guard.cancel()
    note.value = ''
    done()
  }
}

async function original() {
  if (busy.value || !await canLeave() || guard.released()) return
  const ticket = guard.begin()
  busy.value = true
  try {
    const claim = await request<Claim>('claims/' + props.row.revisionId, undefined, undefined, ticket.signal)
    if (!guard.accepts(ticket)) return
    const scope = notificationScope(props.user, claim)
    if (!scope || claim.id !== props.row.revisionId || claim.revision !== props.row.revision
      || claim.claimNo !== props.row.claimNo) throw new ApiError('报账版本发生变化，请刷新后重试。')
    note.value = ''
    emit('open', scope, claim)
  } catch (err) { if (guard.accepts(ticket)) ElMessage.error(errorText(err)) }
  finally { if (guard.accepts(ticket)) busy.value = false }
}

async function submit() {
  const body = payload.value
  if (!body || stale.value || busy.value || saving.value) return
  const ok = await ElMessageBox.confirm('将保留原始识别和全部反馈记录，不改变单据审批及合同复核结论。', '提交「' + feedback[body.action] + '」反馈？', {
    confirmButtonText: '确认提交', cancelButtonText: '继续核对', type: 'warning',
  }).catch(() => false)
  if (!ok || guard.released() || saving.value || busy.value || payload.value !== body) return
  const ticket = guard.begin()
  const submitted = target.value
  saving.value = true
  notice.value = undefined
  try {
    const data = validateDetail(await request<Detail>(path + '/feedback', body, 'POST', ticket.signal), props.row)
    if (!guard.accepts(ticket)) return
    if (!data.history[0] || data.history[0].id <= submitted.baseId || data.history[0].action !== body.action)
      throw new ApiError('未能核实反馈状态。', false, 409)
    detail.value = data
    action.value = note.value = ''
    emit('saved')
    ElMessage.success(body.action === 'withdraw' ? '反馈已撤回，历史已保留' : '已记录本次反馈')
  } catch (err) {
    if (!guard.accepts(ticket)) return
    stale.value = err instanceof ApiError && (err.status === 409 || err.disconnected)
    notice.value = reviewFailureNotice(errorText(err), submitted)
  } finally { if (guard.accepts(ticket)) saving.value = false }
}
onMounted(load)
onScopeDispose(() => guard.cancel())
</script>
<template>
  <ElDrawer v-model="visible" class="risk-detail" title="风险记录详情" size="min(580px, 100%)"
    :before-close="close" @closed="emit('close')">
    <p v-if="failure" class="error" role="alert">{{ failure }} <button class="action-link" @click="load">重新读取</button></p>
    <p v-else-if="!detail || !record" role="status">正在核对记录与权限…</p>
    <div v-else class="record-body">
      <div class="bar">
        <h2>{{ record.label }}</h2>
        <span class="tag" :class="record.level">{{ levels[record.level] }}</span>
        <span class="tag neutral">{{ statuses[record.status] }}</span>
      </div>
      <p>{{ kinds[record.kind] }} · 风控规则 V{{ record.policyVersion }}
        <template v-if="record.page"> · 第 {{ record.page }} 页</template>
      </p>
      <p class="multiline prompt">{{ record.message }}</p>
      <p v-if="record.historical" class="warn">历史提示已不再命中。保留原记录供追溯，可撤回有效反馈。</p>
      <div class="bar">
        <div class="source"><h3>{{ record.title }}</h3><p>{{ record.unitName }} · {{ localTime(record.createdAt) }}</p>
          <p>{{ record.claimNo }} · 第 {{ record.revision }} 版</p>
        </div>
        <button id="risk-original" class="action-link" @click="original" :disabled="busy || saving">查看原单 <ExternalLink :size="14" /></button>
      </div>
      <p v-if="detail.reviewNote" class="multiline review">原单复核意见　{{ detail.reviewNote }}</p>
      <form v-if="choices.length" @submit.prevent="submit">
        <h2><MessageSquareText :size="18" />人工反馈</h2>
        <p>意见仅用于跟踪纠错，原始识别、合同复核和审批记录不变。</p>
        <fieldset :disabled="busy || saving || stale">
          <div class="choices" aria-label="反馈类型">
            <button v-for="key in choices" :key="key" :aria-pressed="action === key" :data-feedback="key"
              type="button" @click="action = key">{{ feedback[key] }}</button>
          </div>
          <textarea v-model="note" id="feedback-note" aria-label="反馈依据" rows="3" maxlength="500"
            :placeholder="action ? hints[action] : '选择反馈类型，填写具体依据（必填）'"></textarea>
          <div class="bar">
            <small>{{ note.length }} / 500</small>
            <ElButton type="primary" id="feedback-submit" native-type="submit" :loading="saving"
              :disabled="!payload || stale || busy">提交反馈</ElButton>
          </div>
        </fieldset>
        <p v-if="warning" class="error" role="alert">{{ warning }}
          <button v-if="stale" class="action-link" type="button" @click="load">刷新核对</button>
        </p>
      </form>
      <section class="history">
        <h2><History :size="18" />反馈记录 <small>{{ detail.history.length }} 条</small></h2>
        <p v-if="!detail.history.length">暂无人工反馈。</p>
        <div v-for="(item,i) in detail.history" :key="item.id" class="history-line">
          <div class="bar"><b>{{ feedback[item.action] }}{{ !i ? ' · 最新' : '' }}</b>
            <small>{{ item.actor }} · {{ localTime(item.createdAt) }}</small>
          </div>
          <p class="multiline">{{ item.note }}</p>
        </div>
      </section>
    </div>
  </ElDrawer>
</template>
<style scoped>
.record-body { overflow-wrap: anywhere; }
h2 { margin: 0 auto 0 0; }
p, small { font-size: 13px; margin-top: 5px; }
small { color: var(--muted); }
.bar, .action-link, .choices { display: flex; align-items: center; gap: 8px; }
.bar { justify-content: space-between; flex-wrap: wrap; }
.prompt, .review { margin: 15px 0; padding: 13px 15px; border-radius: 8px; background: #f1f7f7; font-size: 14px; }
.warn { margin-bottom: 12px; }
.source { flex: 1 1 200px; }
.source p { margin: 2px 0; }
form, .history { border-top: 1px solid var(--line); margin-top: 20px; padding-top: 20px; }
.choices { margin: 14px 0 10px; }
.choices button { padding: 9px; flex: 1; border: 1px solid #d4e1e3; border-radius: 8px; }
.choices button[aria-pressed=true] { color: var(--teal); background: #ebf8f6; border-color: var(--teal); font-weight: 600; }
textarea { width: 100%; resize: vertical; min-height: 75px; border: 1px solid #d4e1e3; border-radius: 8px; padding: 10px; margin-bottom: 8px; line-height: 1.6; }
textarea:focus { outline: 2px solid #85c4bb; }
.history-line { border-left: 2px solid #d8e4e4; padding: 0 0 14px 14px; margin-top: 8px; }
.history-line:first-of-type { margin-top: 16px; border-color: var(--teal); }
</style>
