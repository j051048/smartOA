<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { mealNames, type MealHall, type MealLedger, type MealRequirement } from '../../../shared/meals'
import { getMealLedger, notifyMealGap, errorText } from '@/api'
import { ledgerRows, mealGaps, gapText, type LedgerRange } from '@/meals'
import { confirmAction } from '@/routing'
import MealTicket from './MealTicket.vue'

const props = defineProps<{today:string; revision:number; hall?:MealHall; focus?:number; initialMonth?:string}>()
const month = ref(props.initialMonth || props.today.slice(0,7))
const ledger = shallowRef<MealLedger>()
const busy = ref(false)
const error = ref('')
const notifying = ref(0)
const gapLimit = ref(3)
const rowLimit = ref(10)
const current = computed(() => month.value === props.today.slice(0,7))
const mode = ref<LedgerRange>(props.hall && current.value ? 'today' : 'all')
const summary = computed(() => ledger.value?.summary)
const gaps = computed(() => mealGaps(ledger.value?.requirements ?? [],props.today,props.focus))
const found = computed(() => gaps.value.some(r => r.id === props.focus))
const rows = computed(() => ledgerRows(ledger.value?.shifts ?? [],props.today,mode.value))
const tabs = { today:'今日', all:'整月', attention:'需跟进', abnormal:'异常' } as const

function select(key: LedgerRange) {
  mode.value = key
  rowLimit.value = 10
}
function move(offset: number) {
  const year=Number(month.value.slice(0,4)), num=Number(month.value.slice(-2))
  const next=offset ? new Date(Date.UTC(year,num-1+offset,1)).toISOString().slice(0,7) : props.today.slice(0,7)
  if (/^20\d{2}-\d{2}$/.test(next)) month.value=next
}

let generation = 0
async function load() {
  const nonce = ++generation
  const hall = props.hall
  busy.value = true
  error.value = ''
  ledger.value = undefined
  try {
    const data = await getMealLedger(month.value,hall?.id)
    if (nonce !== generation) return
    if ((data.hallId ?? undefined) !== hall?.id || data.month !== month.value) throw new Error('台账范围已变化，请重新读取。')
    ledger.value = data
  } catch (e) {
    if (nonce === generation) error.value = errorText(e)
  } finally {
    if (nonce === generation) busy.value = false
  }
}
async function remind(row: MealRequirement) {
  const hall = props.hall
  if (!hall || !row.canNotify || row.notified || row.hallId!==hall.id || busy.value || notifying.value) return
  const nonce = generation
  notifying.value = row.id
  try {
    const slot = hall.name + ' · ' + row.date + ' ' + mealNames[row.meal]
    if (!await confirmAction('通知补排',slot+'缺'+gapText(row)+'。通知排班员后仍需实际补齐岗位。','通知') || nonce!==generation) return
    await notifyMealGap(row.id,row.version)
    if (nonce !== generation) return
    uni.showToast({title:'已通知排班员',icon:'success'})
    await load()
  } catch (e) {
    if (nonce !== generation) return
    uni.showToast({title:errorText(e),icon:'none'})
    await load()
  } finally { notifying.value = 0 }
}
watch(() => [props.revision,props.hall?.id,month.value], () => {
  gapLimit.value = 3
  if (!current.value && mode.value==='today') select('all')
  void load()
}, { immediate:true })
onUnmounted(() => { generation++ })
</script>

<template>
  <view id="meal-ledger">
    <view class="card report">
      <view class="between">
        <view class="heading">{{ hall ? '陪餐督办' : '我的月度台账' }}</view>
        <button class="link" :disabled="busy || !!notifying" @tap="load">{{ busy?'更新中…':'刷新' }}</button>
      </view>
      <view class="between months">
        <button :disabled="month==='2000-01' || !!notifying" @tap="move(-1)">‹ 上月</button>
        <button class="link" :disabled="!!notifying" @tap="move(0)">{{ month }}{{ current ? '' : ' · 回本月' }}</button>
        <button :disabled="month==='2099-12' || !!notifying" @tap="move(1)">下月 ›</button>
      </view>
      <view v-if="error" class="error">{{ error }}</view>
      <template v-else-if="summary">
        <view v-if="hall" class="row numbers">
          <view>排齐餐次<text>{{ summary.covered }}/{{ summary.services }}</text></view>
          <view>缺岗人次<text :class="{warn:summary.vacancies>0}">{{ summary.vacancies }}</text></view>
          <view>已交 / 已排<text>{{ summary.submitted }}/{{ summary.planned }}</text></view>
        </view>
        <view v-else class="row numbers">
          <view>已排班<text>{{ summary.planned }}</text></view>
          <view>已交记录<text>{{ summary.submitted }}</text></view>
          <view>按时提交<text>{{ summary.onTime }}</text></view>
        </view>
        <view class="address">到期 {{ summary.due }} 班 · 逾时待交 {{ summary.overdue }} · 跨日未交 {{ summary.missed }}</view>
        <view class="address">换班 {{ summary.changes }} 次 · 异常 {{ summary.abnormal }} 项，已办结 {{ summary.closed }} 项</view>
        <view v-if="hall && !summary.services" class="notice">本月未发布开餐要求，暂无法判断是否缺岗。</view>
        <view v-if="hall && focus && month===initialMonth && !found" class="notice">消息中的缺岗已更新，请以当前台账为准。</view>
      </template>
    </view>
    <view v-if="hall && gaps.length" class="card">
      <view class="heading">缺岗检查 · {{ gaps.length }} 餐</view>
      <view v-for="r in gaps.slice(0,gapLimit)" :key="r.id" class="between gap" :class="{ focused:focus===r.id }">
        <view class="slot">
          <view>{{ r.date.slice(5) }} · {{ mealNames[r.meal] }}</view>
          <view class="address warn">缺{{ gapText(r) }}</view>
        </view>
        <button v-if="r.canNotify && !r.notified" :id="'meal-gap-'+r.id" class="nudge" :disabled="!!notifying" @tap="remind(r)">
          {{ notifying===r.id ? '处理中…' : '通知补排' }}
        </button>
        <text v-else class="address">{{ r.notified ? '已通知' : r.date<today ? '已过期' : '待补排' }}</text>
      </view>
      <button v-if="gaps.length>gapLimit" class="link more" @tap="gapLimit+=6">更多缺岗餐次</button>
      <view v-if="hall.canPlan" class="address">请在 Web 端「校园食安」补排或换班。</view>
    </view>
    <template v-if="ledger">
      <view class="modes">
        <template v-for="(label,key) in tabs" :key="key">
          <button v-if="key!=='today'||current" :id="'meal-ledger-'+key" :class="{active:mode===key}" @tap="select(key)">{{ label }}</button>
        </template>
      </view>
      <view v-if="mode==='attention'" class="address">显示需换班、逾时待交和跨日未交的班次。</view>
      <view v-if="!rows.length" class="card empty hint">暂无匹配班次</view>
      <MealTicket v-for="row in rows.slice(0,rowLimit)" :key="row.id" :row="row" />
      <button v-if="rows.length>rowLimit" class="link more" @tap="rowLimit+=10">查看更多 · 共 {{ rows.length }} 班</button>
    </template>
  </view>
</template>

<style scoped>
@import "./request-list.css";
.report{margin-top:18rpx}
.months,.modes{margin:20rpx 0;padding:6rpx;border-radius:18rpx;background:#e9f2ee}
.months button{font-size:26rpx;padding:13rpx 16rpx}
.numbers{margin:22rpx 0}
.numbers view{text-align:center;flex:1;color:var(--muted);font-size:25rpx}
.numbers view+view{border-left:1px solid var(--line)}
.numbers text{display:block;font-size:36rpx;font-weight:650;color:var(--brand)}
.numbers .warn,.warn{color:#a44619}
.gap{margin:20rpx 0;padding-top:18rpx;border-top:1px solid var(--line);gap:18rpx}
.gap.focused{background:#fff6e8;padding:14rpx;border-radius:12rpx}
.slot{flex:1;min-width:0}
.nudge{font-size:26rpx;font-weight:600;background:var(--mist);color:var(--brand);border-radius:12rpx;padding:13rpx 18rpx}
.more{text-align:center;padding:20rpx 0;width:100%}
</style>
