<script setup lang="ts">
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import CampusButton from '@/components/CampusButton.vue'
import { errorText, listSchedules, requireUser, saveSchedule, setScheduleState } from '@/api'
import { requestId } from '@/office'
import { confirmAction, openCalendar } from '@/routing'
import { chinaDay, maxDay, minDay, scheduleIssue, suggestedTime, validDay, type Schedule, type ScheduleInput } from '@/workbench'

const prior = ref<Schedule>()
const form = ref<ScheduleInput>({ date: chinaDay(), ...suggestedTime(), title: '', place: '', note: '', inTodo: false })
const error = ref('')
const stale = ref(false)
const loadIssue = ref('')
const busy = ref(false)
const loading = ref(true)
const done = computed(() => prior.value?.state === 'done')
const locked = computed(() => done.value || busy.value || stale.value)
let id = 0
let date = ''
let payload = '', request = ''

async function reload() {
  if (!requireUser()) return
  loading.value = true
  loadIssue.value = error.value = ''
  try {
    if (id) {
      const row = (await listSchedules(date, date)).find(item => item.id === id)
      if (!row) {
        loadIssue.value = '日程可能已取消或调整日期，请返回日程列表查看。'
        return
      }
      prior.value = row
      form.value = { date: row.date, start: row.start, end: row.end, title: row.title, place: row.place, note: row.note, inTodo: row.inTodo }
    } else form.value.date = date
    stale.value = false
  } catch (e) {
    loadIssue.value = errorText(e)
  } finally {
    loading.value = false
  }
}

onLoad(query => {
  id = Number(query?.id || 0)
  date = String(query?.date || chinaDay())
  if (!validDay(date) || !Number.isSafeInteger(id) || id < 0) {
    loadIssue.value = '日程地址有误，请从工作台重新进入。'
    loading.value = false
    return
  }
  void reload()
})

async function change(action: 'save' | 'cancelled' | 'open' | 'done') {
  if (busy.value || stale.value || loading.value || !requireUser()) return
  busy.value = true
  error.value = ''
  try {
    let message = ''
    if (action === 'save') {
      const value = form.value
      const input = { ...value, title: value.title.trim(), place: value.place.trim(), note: value.note.trim() }
      error.value = scheduleIssue(input)
      if (error.value || done.value) return
      const body = JSON.stringify(input)
      if (payload !== body) { request = requestId(); payload = body }
      const saved = await saveSchedule(input, request, prior.value)
      date = saved.date
      message = '已保存日程'
    } else {
      if (!prior.value) return
      if (action === 'cancelled' && !await confirmAction('取消日程', '取消后此日程和关联待办都会移除，无法恢复。', '确认取消', true)) return
      await setScheduleState(prior.value, action)
      message = action === 'cancelled' ? '已取消日程' : action === 'done' ? '已完成' : '已重新打开'
    }
    openCalendar(date)
    uni.showToast({ title: message, icon: 'none' })
  } catch (e) {
    error.value = errorText(e)
    stale.value = (e as { status?: number })?.status === 409
  } finally {
    busy.value = false
  }
}
const dirty = computed(() => {
  const old = prior.value
  return old && (Object.keys(form.value) as (keyof ScheduleInput)[]).some(key => form.value[key] !== old[key])
})
</script>

<template>
  <view class="sheet">
    <view v-if="loading" class="card hint">日程读取中…</view>
    <view v-else-if="loadIssue" class="card">
      <view class="error">{{ loadIssue }}</view>
      <button class="link actions" @tap="openCalendar(chinaDay())">返回日程列表</button>
    </view>
    <template v-else>
      <view class="card">
        <view class="between">
          <view class="heading">{{ !prior ? '新增日程' : done ? '已完成日程' : '编辑日程' }}</view>
          <text class="hint">北京时间</text>
        </view>
        <label id="schedule-title" class="field">标题<input v-model="form.title" :disabled="locked" maxlength="80" placeholder="填写日程标题" /></label>
        <view class="field">日期</view>
        <picker mode="date" id="schedule-date" :disabled="locked" :start="minDay" :end="maxDay" :value="form.date" @change="form.date = $event.detail.value">
          <view class="between input">{{ form.date }}<view v-if="!locked" class="chevron" /></view>
        </picker>
        <view class="row times">
          <view class="field time">开始时间
            <picker mode="time" id="schedule-start" :disabled="locked" :value="form.start" @change="form.start = $event.detail.value">
              <view class="between input">{{ form.start }}<view v-if="!locked" class="chevron" /></view>
            </picker>
          </view>
          <view class="field time">结束时间
            <picker mode="time" id="schedule-end" :disabled="locked" :value="form.end" @change="form.end = $event.detail.value">
              <view class="between input">{{ form.end }}<view v-if="!locked" class="chevron" /></view>
            </picker>
          </view>
        </view>
        <label id="schedule-place" class="field">地点<input v-model="form.place" :disabled="locked" maxlength="100" placeholder="选填" /></label>
        <label id="schedule-note" class="field">备注<textarea v-model="form.note" :disabled="locked" maxlength="500" placeholder="选填，最多 500 字" /></label>
        <view class="between todo-setting">
          <text>加入待办</text>
          <switch id="schedule-todo" color="#006d60" :disabled="locked" :checked="form.inTodo" @change="form.inTodo = !form.inTodo" />
        </view>
        <view class="hint">仅自己可见，与电脑端同步。个人日程不占用场馆。</view>
      </view>
      <view v-if="error" class="error">{{ error }}</view>
      <view v-if="stale" class="notice warning">
        本地修改尚未保存，刷新将载入最新日程。
        <button class="link" @tap="reload">刷新日程</button>
      </view>
      <view v-else>
        <view id="schedule-save" class="actions" v-if="!done && (!prior || dirty)">
          <CampusButton type="primary" block size="large" :loading="busy" @click="change('save')">保存日程</CampusButton>
        </view>
        <view v-if="prior && !dirty" class="actions" id="schedule-toggle">
          <CampusButton type="primary" block size="large" :loading="busy" @click="change(done ? 'open' : 'done')">{{ done ? '重新打开' : '标记完成' }}</CampusButton>
        </view>
        <button v-if="prior" id="schedule-cancel" class="cancel" :disabled="busy" hover-class="pressed" @tap="change('cancelled')">取消日程</button>
      </view>
    </template>
  </view>
</template>
<style scoped>
.times { gap: 24rpx; }
.todo-setting { margin: 28rpx 0 10rpx; font-weight: 600; }
.time { flex: 1; }
.input { padding: 20rpx 25rpx; font-size: 30rpx; font-weight: 400; border: 1px solid var(--line); border-radius: 14rpx; margin-top: 14rpx; background: #f5f8f8; }
.chevron { color: var(--muted); }
.cancel { margin-top: 18rpx; text-align: center; width: 100%; padding: 21rpx; color: #ad412a; }
</style>
