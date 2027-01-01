<script setup lang="ts">
import { computed } from 'vue'
import { formatCents } from '@/domain'
import { statusText } from '@/office'
import { openDetail, openRepair, openSchedule, openLeave, viewAnnouncement, viewMeeting, viewMeetingTask, openBooking, openFood, openMeal, openPurchase, openTravel } from '@/routing'
import { taskStatus } from '../../../shared/meeting-tasks'
import { purchaseStates } from '../../../shared/purchases'
import { travelStates } from '../../../shared/travel'
import { mealNames, mealPeriods, shiftStates } from '../../../shared/meals'
import { foodStates } from '../../../shared/food'
import { bookingStates } from '@/venues'
import { attendanceLabel } from '@/meetings'
import { receiptStatus } from '@/announcements'
import { leaveLabel, rangeLabel } from '@/leaves'
import { repairStates } from '@/repairs'
import type { Entry, Priority } from '@/workbench'

const props = defineProps<{ row: Entry & { priority?: Priority }; searchResult?: boolean; disabled?:boolean }>()
const content = computed(() => {
  const row = props.row
  if (row.kind === 'travel') return {
    icon: 'calendar', label: row.item.task || travelStates[row.item.state],
    caption: row.item.person + ' · ' + row.item.start + ' · ' + row.item.no,
  }
  if (row.kind === 'purchase') return {
    icon: row.item.hallId ? 'he' : 'todo', label: row.item.task || purchaseStates[row.item.state],
    caption: (row.item.hall || '采购') + ' · ¥' + formatCents(row.item.amountCents) + ' · ' + row.item.no,
  }
  if (row.kind === 'meal') return {
    icon: 'he', label: row.item.conflict ? '需换班' : row.item.state === 'scheduled' && row.item.overdue ? '待补录' : row.item.canSubmit ? '去填报' : shiftStates[row.item.state],
    caption: row.item.date.slice(5) + ' · ' + mealPeriods[row.item.meal],
  }
  if (row.kind === 'food') return {
    icon: 'he', label: (row.item.overdue ? '超时 · ' : '') + foodStates[row.item.state],
    caption: row.item.hall + ' · ' + row.item.no,
  }
  if (row.kind === 'booking') return {
    icon: 'calendar', label: bookingStates[row.item.state], caption: rangeLabel(row.item),
  }
  if (row.kind === 'meeting') return {
    icon: 'meet', label: attendanceLabel(row.item),
    caption: row.item.start.slice(5).replace('T', ' ') + ' · ' + row.item.place,
  }
  if (row.kind === 'followup') return {
    icon: 'meet', label: taskStatus(row.item),
    caption: '纪要 · ' + row.item.due + ' 截止 · ' + (row.item.mine ? row.item.meetingTitle : row.item.assignee),
  }
  if (row.kind === 'announcement') return {
    icon: 'notice', label: receiptStatus(row.item),
    caption: (row.item.remindCount ? '催办 ' + row.item.remindCount + ' 次' : row.item.readAt ? '已读' : '未读') + ' · ' + row.item.due + ' 截止',
  }
  if (row.kind === 'leave') return { icon: 'clock', label: leaveLabel(row.item), caption: rangeLabel(row.item) }
  if (row.kind === 'repair') return {
    icon: 'repair', label: (row.item.overdue ? '超时 · ' : '') + repairStates[row.item.state],
    caption: row.item.no + ' · ' + row.item.place,
  }
  if (row.kind === 'schedule') return {
    icon: 'calendar', label: row.item.state === 'done' ? '已完成' : '个人日程', caption: row.item.date.slice(5) + ' ' + row.item.start + '–' + row.item.end + (row.item.place ? ' · ' + row.item.place : ''),
  }
  return {
    icon: row.kind === 'rejected' ? 'reset' : row.kind === 'pending' ? 'todo' : 'bill',
    label: row.kind === 'pending' ? '待审批' : statusText(row.item),
    caption: (props.searchResult ? (row.item.archiveNo || row.item.claimNo) + ' · 第' + row.item.revision + '版'
      : row.kind === 'pending' ? row.item.submitterName : row.item.claimNo) + ' · ¥' + formatCents(row.item.amountCents),
  }
})
const hint = computed(() => {
  const { kind, priority } = props.row
  if (!priority || content.value.label.includes(priority)) return ''
  if (priority === '已逾期' && content.value.label.includes('超时')) return ''
  if (priority === '今日' && (kind === 'announcement' || kind === 'followup')) return '今日截止'
  return priority
})
function open() {
  if (props.disabled) return
  const row = props.row
  if (row.kind === 'schedule') openSchedule(row.item.date, row.item.id)
  else if (row.kind === 'food') openFood(row.item.id)
  else if (row.kind === 'meal') openMeal(row.item.id)
  else if (row.kind === 'purchase') openPurchase(row.item.id)
  else if (row.kind === 'travel') openTravel(row.item.id)
  else if (row.kind === 'booking') openBooking(row.item.id)
  else if (row.kind === 'announcement') viewAnnouncement(row.item.id)
  else if (row.kind === 'meeting') viewMeeting(row.item.id)
  else if (row.kind === 'followup') viewMeetingTask(row.item.id)
  else if (row.kind === 'leave') openLeave(row.item.id)
  else if (row.kind === 'repair') openRepair(row.item.id)
  else openDetail(row.item.id)
}
</script>

<template>
  <button class="desk-entry row" :disabled="disabled" :class="[row.kind, row.kind === 'meeting' ? row.item.phase : row.kind === 'announcement' || row.kind === 'followup' ? (row.item.overdue ? 'overdue' : '') : row.item.state]"
    :data-meeting-id="row.kind === 'meeting' ? row.item.id : undefined"
    :data-meeting-task-id="row.kind === 'followup' ? row.item.id : undefined"
    :data-booking-id="row.kind === 'booking' ? row.item.id : undefined"
    :data-announcement-id="row.kind === 'announcement' ? row.item.id : undefined"
    :data-claim-id="row.kind === 'pending' || row.kind === 'rejected' || row.kind === 'mine' ? row.item.id : undefined"
    :data-leave-id="row.kind === 'leave' ? row.item.id : undefined"
    :data-repair-id="row.kind === 'repair' ? row.item.id : undefined"
    :data-food-id="row.kind === 'food' ? row.item.id : undefined"
    :data-meal-id="row.kind === 'meal' ? row.item.id : undefined"
    :data-purchase-id="row.kind === 'purchase' ? row.item.id : undefined"
    :data-travel-id="row.kind === 'travel' ? row.item.id : undefined"
    :data-schedule-id="row.kind === 'schedule' ? row.item.id : undefined" hover-class="pressed" @tap="open">
    <view class="symbol"><image mode="aspectFit" :src="row.kind === 'repair' ? '/static/repair.png' : '/static/desk-' + content.icon + '.png'" /></view>
    <view class="info">
      <view v-if="row.kind === 'booking'" class="name">{{ row.item.mine ? '场馆预约' : row.item.applicant }} · {{ row.item.venueName }}</view>
      <view v-else-if="row.kind === 'travel'" class="name">出差 · {{ row.item.origin }} → {{ row.item.destination }}</view>
      <view v-else-if="row.kind === 'meal'" class="name">{{ row.item.hall }} · {{ mealNames[row.item.meal] }}陪餐</view>
      <view v-else class="name">{{ row.kind === 'leave' ? (row.item.mine ? '我的请假' : row.item.applicant) + ' · ' + row.item.kind : row.item.title }}</view>
      <view class="caption"><text v-if="hint" class="due">{{ hint }} · </text>{{ content.caption }}</view>
    </view>
    <view v-if="!searchResult && row.kind === 'mine' && row.item.state === 'archived'" class="payment-link">
      <text class="badge">{{ content.label }}</text>
      <view>查看付款进度</view>
    </view>
    <text v-else class="badge">{{ content.label }}</text>
    <view class="chevron" />
  </button>
</template>
<style scoped>
.desk-entry { text-align: left; width: 100%; padding: 21rpx 0; border-top: 1px solid var(--line); border-radius: 0; }
.symbol { display: flex; align-items: center; justify-content: center; width: 70rpx; height: 70rpx; border-radius: 22rpx; background: var(--mist); flex-shrink: 0; }
.symbol image { width: 39rpx; height: 39rpx; }
.info { margin: 0 14rpx; flex: 1; min-width: 0; }
.name, .caption { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.name { font-size: 27rpx; font-weight: 600; }
.caption { margin-top: 3rpx; font-size: 23rpx; color: var(--muted); }
.due { color: #a44619; font-weight: 600; }
.badge { font-size: 22rpx; font-weight: 500; background: #e8f1ff; color: #265cb5; padding: 4rpx 10rpx; border-radius: 10rpx; }
.payment-link { color: var(--brand); flex-shrink: 0; text-align: right; font-size: 23rpx; }
.payment-link view { margin-top: 6rpx; }
.rejected .badge, .rejected .symbol { background: #fff0df; color: #a44619; }
.announcement .symbol, .announcement.overdue .badge { background: #fff0ea; color: #ad412a; }
.meeting .symbol, .meeting .badge, .followup .symbol, .followup .badge { background: #f0ecff; color: #6548b1; }
.followup.overdue .badge { color: #ad412a; background: #fff0ea; }
.booking .symbol, .booking .badge { background: #ddf5f4; color: #16616b; }
.booking.returned .badge { background: #fff0df; color: #98490d; }
.repair .symbol, .repair .badge { color: #16616b; background: #ddf5f4; }
.food .symbol, .food .badge, .meal .symbol, .meal .badge { color: #2e6b42; background: #e8f7e2; }
.food .symbol image, .meal .symbol image { width: 60rpx; height: 60rpx; }
.leave .symbol { background: #f0ecff; }
.leave.returned .badge { background: #fff0df; color: #98490d; }
.leave.approved .badge, .leave.closed .badge { background: var(--mist); color: var(--brand); }
.schedule .symbol, .schedule .badge, .archived .badge { background: var(--mist); color: var(--brand); }
.chevron { width: 12rpx; height: 12rpx; margin-left: 13rpx; margin-right: 4rpx; border-width: 2rpx 2rpx 0 0; color: #91a29f; }
</style>
