<script setup lang="ts">
import type { Modules } from '../../../shared/school-modules'
import { computed } from 'vue'
import { canReview, repairRole, type User } from '@/office'
import { openCalendar, openClaims, openSchedule } from '@/routing'
import { searchServices, serviceCatalog, type Destination } from '@/desk-services'
import { chinaDay } from '@/workbench'

const props = defineProps<{ user: User; modules:Modules; all?: boolean; query?: string }>()
const catalog = computed(() => serviceCatalog(props.user, canReview(props.user), repairRole(props.user),props.modules))
const groups = computed(() => props.all
  ? searchServices(catalog.value.sections, props.query || '')
  : [{ name: '常用服务', entries: catalog.value.favorites }])

function launch(target: Destination) {
  if ('url' in target) uni.navigateTo({ url: target.url })
  else if ('filter' in target) openClaims(target.filter)
  else if (target.action === 'today') openCalendar(chinaDay())
  else if (target.action === 'schedule') openSchedule(chinaDay())
  else uni.switchTab({ url: '/pages/user/index' })
}
</script>

<template>
  <view>
    <view v-for="group in groups" :key="group.name" :class="{ card: all }">
      <view v-if="all" class="heading">{{ group.name }}</view>
      <view class="services">
        <button v-for="entry in group.entries" :key="entry.key" :id="(all ? 'app-' : 'desk-') + entry.key"
          class="tile" hover-class="pressed" @tap="launch(entry.target)">
          <view :class="['icon', entry.tone]"><image :src="entry.icon" mode="aspectFit" /></view>
          <view>{{ entry.name }}</view>
        </button>
      </view>
    </view>
    <view v-if="!groups.length" class="empty hint">没有找到应用，试试其他关键词</view>
  </view>
</template>

<style scoped>
.services { display: flex; flex-wrap: wrap; row-gap: 24rpx; margin: 22rpx -12rpx 0; }
.tile { display: flex; flex-direction: column; align-items: center; width: 25%; font-size: 25rpx; border-radius: 0; line-height: 1.45; }
.icon { display: flex; align-items: center; justify-content: center; width: 76rpx; height: 76rpx; border-radius: 22rpx; margin-bottom: 9rpx; background: #e1f5ed; }
.icon image { width: 43rpx; height: 43rpx; }
.food { background: #ecf8dd; }
.agent { background: #e3f1ff; }
.food image, .agent image { width: 64rpx; height: 64rpx; }
.scan { background: linear-gradient(140deg, #0a9183, #006d60); }
.blue { background: #e8f1ff; }
.orange { background: #fff0da; }
.red { background: #ffede8; }
.purple { background: #f0ecff; }
.cyan { background: #ddf5f4; }
</style>
