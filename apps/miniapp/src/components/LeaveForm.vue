<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { checkLeave, createLeave, errorText, leaveAction } from '@/api'
import { addDays, chinaDay } from '@/workbench'
import { duration, leaveIssue, leaveKinds, periodIssue, rangeLabel, type Leave, type LeaveCheck, type LeaveForm } from '@/leaves'
import { confirmAction } from '@/routing'
import { requestId } from '@/office'
import LeaveStamp from './LeaveStamp.vue'
import SentenceFill from './SentenceFill.vue'

const props = defineProps<{ prior?: Leave }>()
const emit = defineEmits<{ saved: [item: Leave]; cancel: []; reload: [] }>()
const tomorrow = addDays(chinaDay(), 1)
const old = props.prior
const form = ref<LeaveForm>({ kind: old?.kind || '事假', start: old?.start || tomorrow + 'T08:00',
  end: old?.end || tomorrow + 'T17:00', reason: old?.reason || '' })
const checked = ref<LeaveCheck>()
const accepted = ref(false)
const error = ref('')
const stale = ref(false)
const checking = ref(false)
const busy = ref(false)
const locked = computed(() => busy.value || checking.value || stale.value)
const blocked = computed(() => !!checked.value?.conflicts.length || (!!checked.value?.schedules.length && !accepted.value))
const issue = computed(() => periodIssue(form.value))
const tip = computed(() => old?.events[old.events.length - 1]?.note)
let key = '', request = ''
watch(() => [form.value.start, form.value.end], () => {
  checked.value = undefined
  error.value = ''
  accepted.value = false
})

async function inspect() {
  error.value = issue.value
  if (issue.value || checking.value || stale.value) return false
  checking.value = true
  try {
    const { start, end } = form.value
    const result = await checkLeave({ start, end, ...(old ? { id: old.id } : {}) })
    if (form.value.start !== start || form.value.end !== end) return false
    if (JSON.stringify(result.schedules) !== JSON.stringify(checked.value?.schedules)) accepted.value = false
    checked.value = result
    if (blocked.value) uni.pageScrollTo({ selector: '#leave-check', duration: 160 })
    return !blocked.value
  } catch (e) {
    checked.value = undefined
    if (old && (e as { status?: number })?.status === 409) stale.value = true
    error.value = errorText(e)
    return false
  } finally { checking.value = false }
}

async function submit() {
  if (locked.value) return
  error.value = leaveIssue(form.value)
  if (error.value) return
  busy.value = true
  try {
    const data = { ...form.value, reason: form.value.reason.trim(), ...(accepted.value ? { acknowledge: true } : {}) }
    const identity = JSON.stringify(data)
    // A timed-out submission may already have created a leave. Retrying the same key
    // must reach the idempotent create endpoint even when the new leave overlaps itself.
    const retry = !old && key === identity
    if (!retry && !await inspect()) return
    const prompt = data.kind + ' · ' + rangeLabel(data, true) + (accepted.value ? '。原日程将保留。' : '。由本部门负责人审批。')
    if (!await confirmAction(old ? '重新提交' : '提交请假', prompt, '提交')) return
    if (!retry) { key = identity; request = requestId() }
    const result = old
      ? await leaveAction(old.id, { ...data, action: 'resubmit', version: old.version })
      : await createLeave({ ...data, requestId: request })
    emit('saved', result)
  } catch (e) {
    const status = (e as { status?: number })?.status
    if (status) key = ''
    if (status === 409) {
      await inspect()
      stale.value = !!old && !blocked.value
    }
    error.value = errorText(e)
  } finally { busy.value = false }
}
</script>

<template>
  <view>
    <view v-if="old" class="card">
      <view class="heading">修改后重新提交</view>
      <view class="address">{{ old.no }} · 第 {{ old.revision }} 版</view>
      <view class="notice warning wrap">退回原因　{{ tip }}</view>
    </view>
    <SentenceFill mode="leave" :current="form" :disabled="locked" @apply="Object.assign(form,$event)" />
    <view class="card">
      <view class="between"><view class="heading">请假类型</view><text class="hint">北京时间</text></view>
      <view class="row kinds">
        <button v-for="kind in leaveKinds" :key="kind" :id="'leave-kind-' + kind" :class="{ active: form.kind === kind }"
          :disabled="locked" hover-class="pressed" @tap="form.kind = kind">{{ kind }}</button>
      </view>
      <LeaveStamp name="leave-start" label="开始时间" v-model="form.start" :disabled="locked" />
      <LeaveStamp name="leave-end" label="结束时间" v-model="form.end" :disabled="locked" />
      <view class="between check">
        <view class="hint">可跨天，按连续时长计算</view>
        <button id="leave-check" class="link" :disabled="locked" hover-class="pressed" @tap="inspect">{{ checking ? '检查中…' : '检查冲突' }}</button>
      </view>
      <view v-if="issue" class="error">{{ issue }}</view>
      <view v-else-if="checked" id="leave-result" class="notice" :class="{ warning: blocked }">
        <view class="strong">{{ duration(checked.minutes) }} · {{ checked.conflicts.length ? '请假时段重叠' : checked.schedules.length ? '与个人日程重叠' : '时段可用' }}</view>
        <template v-if="checked.conflicts.length">
          <view v-for="item in checked.conflicts" :key="item.id" class="conflict">{{ item.no }} · {{ item.kind }}<view>{{ rangeLabel(item,true) }}</view></view>
          <view class="conflict">请调整起止时间后重新检查。</view>
        </template>
        <template v-else-if="checked.schedules.length">
          <view v-for="s in checked.schedules" :key="s.id" class="conflict wrap">{{ s.title }}<view>{{ s.date }}　{{ s.start }}–{{ s.end }}</view></view>
          <button id="leave-ack" class="row ack" :disabled="locked" hover-class="pressed" @tap="accepted = !accepted">
            <text class="box" :class="{ yes: accepted }">{{ accepted ? '✓' : '' }}</text>我已核对，保留原日程并继续
          </button>
        </template>
      </view>
    </view>
    <view class="card">
      <view class="between"><view class="heading">请假事由</view><text class="hint">{{ form.reason.length }} / 500</text></view>
      <view id="leave-reason" class="field reason">
        <textarea v-model="form.reason" maxlength="500" :disabled="locked" placeholder="简述请假原因和工作交接安排" />
      </view>
      <view class="hint privacy">事由仅在请假详情中显示。批准后，请假时段会自动同步至个人日程。</view>
    </view>
    <view v-if="error && error !== issue" class="error">{{ error }}</view>
    <button v-if="stale" class="link actions" @tap="emit('reload')">刷新申请并核对最新进度</button>
    <view class="row actions">
      <button v-if="old" class="secondary" :disabled="busy || checking" @tap="emit('cancel')">取消修改</button>
      <button id="leave-submit" class="primary" :disabled="locked || blocked || !!issue" hover-class="pressed" @tap="submit">
        {{ busy ? '请稍候…' : old ? '重新提交' : '提交请假' }}
      </button>
    </view>
  </view>
</template>
<style scoped>
.kinds { margin-top: 20rpx; gap: 14rpx; }
.kinds button { flex: 1; border: 1px solid var(--line); border-radius: 16rpx; text-align: center; padding: 15rpx 0; font-weight: 550; }
.kinds .active { color: var(--brand); border-color: var(--brand); background: var(--mist); }
.check { margin-top: 18rpx; }
.check .link { font-size: 26rpx; padding: 8rpx; }
.reason { margin-top: 0; }
.privacy { margin-top: 16rpx; }
.strong { font-weight: 650; }
.conflict { margin-top: 10rpx; }
.ack { font-weight: 600; margin-top: 16rpx; padding: 8rpx 0; }
.box { width: 32rpx; height: 32rpx; line-height: 29rpx; border: 1px solid currentColor; border-radius: 7rpx; text-align: center; margin-right: 12rpx; }
.yes { color: white; background: var(--brand); }
.actions { gap: 18rpx; }
.primary, .secondary { text-align: center; border-radius: 18rpx; padding: 24rpx 30rpx; font-weight: 600; }
.primary { flex: 1; background: var(--brand); color: white; }
.secondary { color: var(--brand); background: var(--mist); }
.primary[disabled] { opacity: .55; }
</style>
