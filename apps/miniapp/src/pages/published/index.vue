<script setup lang="ts">
import { computed, ref } from 'vue'
import { onHide, onLoad, onPullDownRefresh, onShow, onUnload } from '@dcloudio/uni-app'
import { errorText } from '@/api'
import { hosted, manager, sent } from '@/admin-api'
import { nextPhase, phases, type Kind, type SentRow, type Hosted } from '@/admin-publishing'
import { period } from '@/meetings'

const kind = ref<Kind>('notice')
const rows = ref<Array<SentRow | Hosted>>([])
const query = ref(''), error = ref('')
const busy = ref(false), allowed = ref(false)
const meeting = computed(() => kind.value === 'meeting')
const filtered = computed(() => {
  const value = query.value.trim().toLowerCase()
  return rows.value.filter(r => (r.title + ' ' + r.no + ('place' in r ? ' ' + r.place + ' ' + r.start : ' ' + r.due)).toLowerCase().includes(value))
    .map(row => 'phase' in row ? {
      ...row, active: row.phase === 'open', state: phases[row.phase],
      line: period(row.start, row.end), sub: row.place,
      summary: '已签到 ' + (row.present + row.late) + ' / ' + row.total,
    } : {
      ...row, active: row.total === row.ackCount,
      state: row.total === row.ackCount ? '已收齐' : row.overdue ? '已逾期' : '待回执 ' + (row.total - row.ackCount),
      line: '回执截止 ' + row.due, sub: '已读 ' + row.readCount + ' · 未读 ' + (row.total - row.readCount),
      summary: '已回执 ' + row.ackCount + ' / ' + row.total,
    })
})
let revision = 0
let timer: ReturnType<typeof setTimeout>
function stop() { ++revision; clearTimeout(timer) }
async function refresh() {
  stop()
  allowed.value = !!manager()
  if (!allowed.value) { rows.value = []; error.value = '当前账号没有发布权限。'; return }
  const ticket = revision
  busy.value = true
  error.value = ''
  try {
    const list = meeting.value ? await hosted() : await sent()
    if (ticket !== revision) return
    rows.value = list
    let delay = Infinity
    for (const row of list) if ('phase' in row) delay = Math.min(delay, nextPhase(row))
    if (Number.isFinite(delay)) timer = setTimeout(refresh, delay)
  } catch (e) {
    if (ticket === revision) { rows.value = []; error.value = errorText(e) }
  } finally { if (ticket === revision) busy.value = false }
}
function open(id?: number) {
  if (!manager()) return
  uni.navigateTo({ url: '/pages/' + (id ? 'publication' : 'publish') + '/index?kind=' + kind.value + (id ? '&id=' + id : '') })
}
onLoad(q => {
  kind.value = q?.kind === 'meeting' ? 'meeting' : 'notice'
  uni.setNavigationBarTitle({ title: meeting.value ? '会议管理' : '通知发布' })
})
onShow(refresh)
onPullDownRefresh(async () => { try { await refresh() } finally { uni.stopPullDownRefresh() } })
onHide(stop)
onUnload(stop)
</script>
<template>
  <view class="sheet">
    <view class="between">
      <view class="heading">{{ meeting ? '我发起的会议' : '我发布的通知' }}</view>
      <button v-if="allowed" id="admin-create" class="new" hover-class="pressed" @tap="open()">{{ meeting ? '＋ 发起会议' : '＋ 发布通知' }}</button>
    </view>
    <view class="row search">
      <image src="/static/desk-search.png" />
      <input v-model="query" maxlength="100" :placeholder="meeting ? '搜索会议、地点、编号或日期' : '搜索通知、编号或截止日期'" />
    </view>
    <view class="between tools">
      <text class="hint">{{ busy ? '更新中…' : '共 ' + filtered.length + ' 条 · 北京时间' }}</text>
      <button class="link" :disabled="busy" @tap="refresh">刷新</button>
    </view>
    <view v-if="error" class="card error">{{ error }}</view>
    <view v-else-if="!filtered.length && !busy" class="card empty hint">{{ query ? '没有匹配的记录' : meeting ? '发起会议后可在这里出示动态签到码。' : '发布通知后可在这里查回执和催办。' }}</view>
    <button v-for="row in filtered" :key="row.id" class="card ticket" hover-class="pressed" :data-publication="row.id" @tap="open(row.id)">
      <view class="between"><text class="address">{{ row.no }}</text><text class="state" :class="{ archived: row.active }">{{ row.state }}</text></view>
      <view class="heading wrap subject">{{ row.title }}</view>
      <view class="hint">{{ row.line }}</view>
      <view class="hint wrap">{{ row.sub }}</view>
      <view class="between foot"><text>{{ row.summary }}</text><text class="link">{{ meeting ? (row.active ? '现场签到' : '查看名单') : '回执详情' }} ›</text></view>
    </button>
  </view>
</template>
<style scoped>
.new { color: white; background: var(--brand); border-radius: 18rpx; padding: 18rpx 24rpx; font-weight: 600; }
.search { margin-top: 24rpx; border-radius: 18rpx; padding: 0 22rpx; background: white; }
.search image { width: 36rpx; height: 36rpx; margin-right: 12rpx; }
.search input { flex: 1; min-width: 0; height: 86rpx; }
.tools { padding: 0 8rpx; }
.tools button { padding: 20rpx 0 20rpx 24rpx; }
.ticket { width: 100%; }
.subject { margin: 12rpx 0; }
.foot { border-top: 1px solid var(--line); padding-top: 18rpx; margin-top: 18rpx; font-size: 27rpx; }
</style>
