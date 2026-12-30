<script setup lang="ts">
import { localTime } from '@/office'
import type { MeetingExtra } from '../../../shared/meeting-tasks'
import Attachments from './Attachments.vue'
import DeskEntry from './DeskEntry.vue'

defineProps<{ item: MeetingExtra }>()
</script>

<template>
  <view v-if="item.files?.length" class="card">
    <Attachments :files="item.files" heading="会议材料" />
  </view>
  <view v-if="item.minutes" class="card">
    <view class="between">
      <text class="heading">会议纪要</text>
      <text class="hint">{{ localTime(item.minutes.publishedAt) }} 发布</text>
    </view>
    <view class="body"><text id="meeting-minutes" class="wrap" user-select>{{ item.minutes.body }}</text></view>
    <Attachments v-if="item.minutes.files.length" :files="item.minutes.files" heading="纪要附件" />
  </view>
  <view v-if="item.tasks?.length" class="card">
    <view class="between summary"><text class="heading">纪要任务</text><text class="hint">{{ item.tasks.length }} 项</text></view>
    <DeskEntry v-for="task in item.tasks" :key="task.id" :row="{ kind: 'followup', item: task }" />
  </view>
</template>

<style scoped>
.body { margin-top: 24rpx; line-height: 1.8; white-space: pre-wrap; word-break: break-word; }
.body:not(:last-child) { margin-bottom: 24rpx; }
.summary { margin-bottom: 16rpx; }
</style>
