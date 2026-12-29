<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { onLoad, onShow, onPullDownRefresh } from '@dcloudio/uni-app'
import { errorText, getMeals, requireUser } from '@/api'
import { getModules } from '@/school-modules'
import { preset } from '../../../../shared/school-modules'
import { openMeal } from '@/routing'
import { dayLabel } from '@/workbench'
import { matchShift, selectShifts, type MealRange, type MealFilter } from '@/meals'
import { mealNames, mealPeriods, shiftStates, type MealBoard } from '../../../../shared/meals'
import { foodStates } from '../../../../shared/food'

const board = shallowRef<MealBoard>()
const modules = ref(preset(0, false))
const busy = ref(false)
const error = ref('')
const hallId = ref(0)
const personal = ref(false)
const range = ref<MealRange>('today')
const status = ref<MealFilter>('all')
const tabs = { today: '今日陪餐', future: '后续排班', history: '历史记录' } as const
const canSeeOthers = computed(() => board.value?.halls.some(h => h.canSupervise || h.canPlan) ?? false)
const rows = computed(() => board.value
  ? selectShifts(board.value.shifts, board.value.today, range.value, hallId.value, personal.value || !canSeeOthers.value)
  : [])
const visible = computed(() => rows.value.filter(r => matchShift(r, status.value)))
function caseText(state: string) {
  return foodStates[state as keyof typeof foodStates] || '已转整改'
}
const filters = computed(() => {
  const items: {key: MealFilter; name: string}[] = [{ key:'all', name:'全部' }]
  if (range.value === 'history') items.push({ key:'missed', name:'未填报' })
  else items.push({ key:'pending', name: range.value === 'today' ? '待填报' : '已排班' })
  if (range.value !== 'future') items.push({ key:'done', name:'已填报' }, { key:'abnormal', name:'有异常' })
  return items.map(t => ({ ...t, count: rows.value.filter(r => matchShift(r,t.key)).length }))
})
function changeRange(next: MealRange) {
  range.value = next
  status.value = 'all'
}
let sequence = 0
async function refresh() {
  if (!requireUser()) return
  const id = ++sequence
  busy.value = true
  error.value = ''
  try {
    const [data, config] = await Promise.all([getMeals(), getModules()])
    if (sequence !== id) return
    modules.value = config
    board.value = data
    if (!data.halls.some(h => h.id === hallId.value)) hallId.value = 0
  } catch (e) {
    if (sequence === id) {
      board.value = undefined
      error.value = errorText(e)
    }
  } finally { if (sequence === id) busy.value = false }
}
onLoad(query => { hallId.value = Number(query?.hall) || 0 })
onShow(refresh)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="refresh">重新读取</button>
    </view>
    <view v-else-if="!board" class="empty hint">正在读取陪餐安排…</view>
    <template v-else>
      <view class="header row">
        <image src="/static/desk-he.png" mode="aspectFit" />
        <view class="summary">
          <view class="heading">众小合 · {{ canSeeOthers ? '陪餐督办' : '我的陪餐' }}</view>
          <view v-if="!modules.meals" class="address">{{ modules.version ? '学校已暂停新增陪餐排班。' : '暂时无法读取学校设置，请下拉刷新。' }}已有排班仍可查看和办理。</view>
          <view v-else class="address">{{ canSeeOthers ? '按食堂查看履职情况，提醒当日未填报的老师。' : '请在陪餐当天记录现场情况，发现问题可转交食品安全员核实。' }}</view>
        </view>
      </view>
      <view class="modes">
        <button v-for="(text, key) in tabs" :id="'meals-' + key" :key="key" :class="{ active: range === key }" @tap="changeRange(key)">{{ text }}</button>
      </view>
      <view class="card overview">
        <view class="between">
          <view class="heading">{{ range === 'today' ? board.today + ' 周' + dayLabel(board.today) : tabs[range] }}</view>
          <button v-if="canSeeOthers" id="meals-mine" class="link" @tap="personal = !personal">{{ personal ? '查看全部' : '只看我的' }}</button>
          <button v-else class="link" :disabled="busy" @tap="refresh">{{ busy ? '更新中…' : '刷新' }}</button>
        </view>
        <view v-if="board.halls.length > 1" class="halls row">
          <button :class="{ chosen: !hallId }" @tap="hallId = 0">全部食堂</button>
          <button v-for="h in board.halls" :id="'meals-hall-' + h.id" :key="h.id" :class="{ chosen: hallId === h.id }" @tap="hallId = h.id">{{ h.name }}</button>
        </view>
        <view class="row stats">
          <button v-for="s in filters" :key="s.key" :id="'meals-filter-' + s.key" :class="{ chosen: status === s.key }" @tap="status = s.key">
            <view>{{ s.count }}</view>{{ s.name }}
          </button>
        </view>
      </view>
      <view v-if="!visible.length" class="empty card">
        <view class="heading">{{ rows.length ? '暂无匹配的排班' : range === 'today' ? '今日暂无陪餐安排' : '暂无陪餐记录' }}</view>
        <button v-if="rows.length" class="link actions" @tap="status = 'all'">查看全部状态</button>
        <view v-else-if="modules.meals" class="hint">如需调整排班，请联系食品安全员。</view>
      </view>
      <button v-for="r in visible" :key="r.id" :data-meal-id="r.id" class="card ticket" hover-class="pressed" @tap="openMeal(r.id)">
        <view class="row">
          <view class="summary">
            <view class="heading wrap">{{ r.hall }} · {{ mealNames[r.meal] }}</view>
            <view class="address">{{ r.date }}　{{ mealPeriods[r.meal] }}</view>
          </view>
          <text class="state" :class="{ rejected: r.overdue || r.state === 'missed' || (r.state === 'abnormal' && r.caseState !== 'done'), archived: r.state === 'submitted' || r.caseState === 'done' }">
            {{ r.state === 'abnormal' ? caseText(r.caseState) : r.overdue && r.state === 'scheduled' ? '超时待补录' : shiftStates[r.state] }}
          </text>
          <view class="chevron" />
        </view>
        <view class="between foot">
          <text class="address">{{ r.mine ? '我的陪餐' : r.person || '陪餐安排' }}{{ r.state === 'abnormal' ? ' · 有异常' : '' }}{{ r.reminders ? ' · 已提醒 ' + r.reminders + ' 次' : '' }}</text>
          <text class="link">{{ r.canSubmit ? '填写记录' : r.canRemind ? '查看并催办' : '查看详情' }}</text>
        </view>
      </button>
    </template>
  </view>
</template>
<style scoped>
@import '../../components/request-list.css';
.header { background: linear-gradient(115deg,#d9f4e5,#eef9de); padding: 24rpx 20rpx; }
.header image { width: 115rpx; height: 115rpx; margin-right: 20rpx; }
.header .address { color: #416d58; }
.modes { background: #e4eeeb; margin: 18rpx 0; padding: 7rpx; border-radius: 18rpx; }
.halls { margin-top: 18rpx; gap: 10rpx; flex-wrap: wrap; }
.halls button { padding: 11rpx 20rpx; border-radius: 30rpx; background: #f2f6f4; color: #506860; font-size: 25rpx; }
.halls .chosen { background: var(--brand); color: white; }
.stats { margin-top: 22rpx; gap: 8rpx; }
.stats button { flex: 1; text-align: center; padding: 10rpx 0; color: var(--muted); font-size: 25rpx; border-radius: 16rpx; }
.stats button view { font-weight: 650; font-size: 36rpx; color: #14533e; }
.stats .chosen { background: var(--mist); color: var(--brand); font-weight: 650; }
.ticket .row { margin-top: 0; }
.ticket .chevron { margin-left: 12rpx; }
</style>
