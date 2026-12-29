<script setup lang="ts">
import { ref } from 'vue'
import { onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { requireUser } from '@/api'
import { chinaDay } from '@/workbench'
import { refreshBadge } from '@/deskBadge'
import { selectedDay } from '@/routing'
import SchedulePanel from '@/components/SchedulePanel.vue'

const panel = ref<InstanceType<typeof SchedulePanel>>()
const day = ref('')
onShow(() => {
  if (!requireUser()) return
  void refreshBadge()
  const requested = selectedDay()
  if (!day.value) day.value = requested || chinaDay()
  else if (requested) void panel.value?.jump(requested)
  else void panel.value?.refresh()
})
onPullDownRefresh(async () => {
  try { await panel.value?.refresh() } finally { uni.stopPullDownRefresh() }
})
</script>
<template>
  <view class="sheet">
    <SchedulePanel v-if="day" ref="panel" :day="day" />
    <view class="hint notes">按北京时间显示，仅自己可见。点击月份选择日期。勾选「加入待办」后，未完成日程会出现在工作台与待办中心。</view>
  </view>
</template>
<style scoped>
.notes { margin: 30rpx 14rpx; }
</style>
