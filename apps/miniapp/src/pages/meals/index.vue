<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { onLoad, onShow, onPullDownRefresh } from '@dcloudio/uni-app'
import { errorText, getMeals, requireUser } from '@/api'
import { getModules } from '@/school-modules'
import { preset } from '../../../../shared/school-modules'
import { openMeal } from '@/routing'
import { dayLabel } from '@/workbench'
import MealTicket from '@/components/MealTicket.vue'
import MealLedgerPanel from '@/components/MealLedgerPanel.vue'
import { mealStatus, personalHighlight, matchShift, selectShifts, type MealRange, type MealFilter } from '@/meals'
import { mealNames, mealPeriods, mealPostNames, type MealBoard } from '../../../../shared/meals'

const board = shallowRef<MealBoard>()
const modules = ref(preset(0, false))
const busy = ref(false)
const error = ref('')
const hallId = ref(0)
const leadHall = ref(0)
const initialMonth = ref('')
const gapId = ref(0)
const revision = ref(0)
const page = ref<'mine'|'lead'|'ledger'>('mine')
const range = ref<MealRange>('today')
const status = ref<MealFilter>('all')
const limit = ref(10)
const tabs = { today: '今日陪餐', future: '后续轮值', history: '历史记录' } as const
const halls = computed(() => board.value?.halls.filter(h => h.canSupervise || h.canPlan) ?? [])
const selected = computed(() => halls.value.find(h => h.id === leadHall.value))
const rows = computed(() => board.value ? selectShifts(board.value.shifts, board.value.today, range.value, hallId.value) : [])
const featured = computed(() => board.value && range.value === 'today' && status.value === 'all'
  ? personalHighlight(board.value.shifts,board.value.today,hallId.value) : undefined)
const visible = computed(() => rows.value.filter(r => r.id !== featured.value?.id && matchShift(r,status.value)))
const filters = computed(() => {
  const items: {key: MealFilter; name: string}[] = [{ key:'all', name:'全部' }]
  if (range.value === 'history') items.push({ key:'missed', name:'未填报' })
  else items.push({ key:'pending', name:range.value === 'today' ? '待填报' : '已排班' })
  if (range.value !== 'future') items.push({ key:'done', name:'已填报' }, { key:'abnormal', name:'有异常' })
  return items.map(t => ({ ...t, count: rows.value.filter(r => matchShift(r,t.key)).length }))
})
function changeRange(next: MealRange) {
  range.value = next
  status.value = 'all'
  limit.value = 10
}
function switchHall(id: number) {
  if (page.value === 'lead') {
    leadHall.value = id
    gapId.value = 0
  } else {
    hallId.value = id
    changeRange(range.value)
  }
}

let generation = 0
async function load() {
  if (!requireUser()) return
  const nonce = ++generation
  busy.value = true
  error.value = ''
  try {
    const [data, settings] = await Promise.all([getMeals(true),getModules()])
    if (generation !== nonce) return
    modules.value = settings
    board.value = data
    revision.value++
    if (!data.halls.some(h => h.id === hallId.value)) hallId.value = 0
    if (!selected.value) {
      if (page.value === 'lead' && gapId.value) {
        gapId.value = 0
        page.value = 'mine'
        uni.showToast({title:'此食堂已不在督办范围', icon:'none'})
      }
      leadHall.value = halls.value[0]?.id ?? 0
      if (!leadHall.value) page.value = 'mine'
    }
  } catch (e) {
    if (generation === nonce) {
      board.value = undefined
      error.value = errorText(e)
    }
  } finally {
    if (generation === nonce) busy.value = false
  }
}
onLoad(options => {
  hallId.value = Number(options?.hall) || 0
  leadHall.value = hallId.value
  if (hallId.value > 0 && /^20\d{2}-(0[1-9]|1[0-2])$/.test(options?.month || '') && Number(options?.gap)>0) {
    gapId.value = Number(options?.gap)
    initialMonth.value = String(options?.month)
    page.value = 'lead'
    hallId.value = 0
  }
})
onShow(load)
onPullDownRefresh(async () => { try { await load() } finally { uni.stopPullDownRefresh() } })
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card">
      <view class="error">{{ error }}</view>
      <button class="link actions" @tap="load">重新读取</button>
    </view>
    <view v-else-if="!board" class="empty hint">正在读取陪餐安排…</view>
    <template v-else>
      <view class="row nav">
        <button id="meals-mine" :class="{ active:page==='mine' }" @tap="page='mine'">我的陪餐</button>
        <button v-if="selected" id="meals-lead" :class="{ active:page==='lead' }" @tap="page='lead'">陪餐督办</button>
        <button id="meals-ledger" :class="{ active:page==='ledger' }" @tap="page='ledger'">我的台账</button>
      </view>
      <view v-if="!modules.meals" class="notice paused">{{ modules.version ? '学校已暂停新增陪餐排班。' : '无法读取学校设置，请下拉刷新。' }}已有排班仍可查看和办理。</view>
      <template v-if="page==='lead' && selected">
        <view class="halls row">
          <button v-for="h in halls" :id="'meals-lead-'+h.id" :key="h.id" :class="{chosen:selected.id===h.id}" @tap="switchHall(h.id)">{{ h.name }}</button>
        </view>
        <MealLedgerPanel :today="board.today" :hall="selected" :revision="revision" :initial-month="initialMonth" :focus="gapId" />
      </template>
      <MealLedgerPanel v-else-if="page==='ledger'" :today="board.today" :revision="revision" />
      <template v-else>
        <button v-if="featured" class="hero" :data-meal-id="featured.id" hover-class="pressed" @tap="openMeal(featured.id)">
          <image class="campus" src="/static/desk-campus.png" mode="widthFix" />
          <image class="he" src="/static/desk-he.png" mode="aspectFit" />
          <view class="intro">
            <view class="kicker">众小合 · {{ featured.date === board.today ? '今日陪餐' : '下次轮值' }}</view>
            <view class="place wrap">{{ featured.hall }} · {{ mealNames[featured.meal] }}</view>
            <view class="address">{{ featured.date.slice(5) }} 周{{ dayLabel(featured.date) }}　{{ mealPeriods[featured.meal] }}</view>
            <view class="address">{{ mealPostNames[featured.post] || '陪餐' }} · {{ mealStatus(featured) }}</view>
            <view class="launch">{{ featured.canSubmit ? '填写陪餐记录' : featured.caseId ? '跟踪异常进度' : featured.submittedAt ? '查看陪餐记录' : '查看安排' }} ›</view>
          </view>
        </button>
        <view class="modes">
          <button v-for="(text,key) in tabs" :id="'meals-'+key" :key="key" :class="{active:range===key}" @tap="changeRange(key)">{{ text }}</button>
        </view>
        <view class="card overview">
          <view class="between">
            <view class="heading">{{ range==='today' ? board.today+' 周'+dayLabel(board.today) : tabs[range] }}</view>
            <button class="link" :disabled="busy" @tap="load">{{ busy ? '更新中…' : '刷新' }}</button>
          </view>
          <view v-if="board.halls.length>1" class="halls row">
            <button :class="{chosen:!hallId}" @tap="switchHall(0)">全部食堂</button>
            <button v-for="h in board.halls" :id="'meals-hall-'+h.id" :key="h.id" :class="{chosen:hallId===h.id}" @tap="switchHall(h.id)">{{ h.name }}</button>
          </view>
          <view class="row stats">
            <button v-for="s in filters" :id="'meals-filter-'+s.key" :key="s.key" :class="{chosen:status===s.key}" @tap="status=s.key; limit=10"><view>{{ s.count }}</view>{{ s.name }}</button>
          </view>
        </view>
        <view v-if="!visible.length && featured?.date !== board.today" class="empty card">
          <view class="heading">{{ rows.length ? '暂无匹配的排班' : range==='today' ? '今日暂无陪餐安排' : '暂无陪餐记录' }}</view>
          <button v-if="rows.length" class="link actions" @tap="status='all'">查看全部状态</button>
          <view v-else-if="modules.meals" class="hint">如需调整排班，请联系食品安全员。</view>
        </view>
        <MealTicket v-for="r in visible.slice(0,limit)" :key="r.id" :row="r" />
        <button v-if="visible.length>limit" class="link more" @tap="limit+=10">查看更多</button>
        <navigator class="between card food" url="/pages/food/index" open-type="redirect">
          <text class="link">校园食安 · 问题跟踪与公示</text><view class="chevron" />
        </navigator>
      </template>
    </template>
  </view>
</template>

<style scoped>
@import "../../components/request-list.css";
.nav{gap:38rpx;margin-bottom:22rpx;border-bottom:1px solid #deebe5}
.nav button{color:var(--muted);padding-bottom:16rpx;border-radius:0;border-bottom:5rpx solid transparent}
.nav .active{font-weight:650;color:var(--brand);border-color:var(--brand)}
.paused{margin-bottom:20rpx}
.hero{position:relative;width:100%;color:#115246;background:linear-gradient(120deg,#e2f7ef,#d6efe7);border-radius:28rpx;border:1px solid #cbe7da;overflow:hidden}
.intro{position:relative;padding:28rpx 0 30rpx 30rpx;width:68%}
.kicker{color:var(--brand);font-weight:650;font-size:25rpx}
.place{margin:10rpx 0 4rpx;font-size:38rpx;font-weight:650}
.hero .address{color:#3c695e}
.launch{display:inline-block;margin-top:20rpx;font-size:27rpx}
.campus{position:absolute;width:82%;right:-24%;bottom:0;opacity:.62}
.he{position:absolute;width:31%;height:77%;right:4%;bottom:9%}
.modes{background:#e4eeeb;margin:18rpx 0;padding:7rpx;border-radius:18rpx}
.halls{margin-top:18rpx;gap:10rpx;flex-wrap:wrap}
.halls button{padding:11rpx 20rpx;border-radius:30rpx;background:#f2f6f4;color:#506860;font-size:25rpx;white-space:normal;overflow-wrap:anywhere}
.halls .chosen{background:var(--brand);color:#fff}
.stats{margin-top:22rpx;gap:8rpx}
.stats button{flex:1;text-align:center;padding:10rpx 0;color:var(--muted);font-size:25rpx;border-radius:16rpx}
.stats button view{font-weight:650;font-size:36rpx;color:#14533e}
.stats .chosen{background:var(--mist);color:var(--brand);font-weight:650}
.more{padding:18rpx;width:100%;text-align:center}
.food{margin-top:22rpx}
</style>
