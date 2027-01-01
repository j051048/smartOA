<script setup lang="ts">
import { computed } from 'vue'
import { openCalendar, openClaims, openSchedule, type Filter } from '@/routing'
import { searchServices, type DeskCatalog, type Destination } from '@/desk-services'
import { chinaDay } from '@/workbench'

const props = defineProps<{ catalog: DeskCatalog; pending?: boolean; all?: boolean; query?: string; selected?: string[]; quick?: boolean }>()
const emit = defineEmits<{ toggle: [key: string]; filter: [value: Filter] }>()
const groups = computed(() => props.all
  ? searchServices(props.catalog.sections, props.query || '')
  : [{ name: '常用服务', entries: props.catalog.favorites }])

function launch(target: Destination) {
  if ('url' in target) uni.navigateTo({ url: target.url })
  else if ('filter' in target) {
    if (props.quick) emit('filter', target.filter)
    else openClaims(target.filter)
  }
  else if (target.action === 'today') openCalendar(chinaDay())
  else if (target.action === 'schedule') openSchedule(chinaDay())
  else uni.switchTab({ url: '/pages/user/index' })
}
</script>

<template>
  <view v-if="pending" class="services pending" aria-hidden="true">
    <view v-for="entry in catalog.favorites" :key="entry.key" class="tile">
      <view class="icon" /><view class="placeholder-label" />
    </view>
  </view>
  <view v-else>
    <view v-for="group in groups" :key="group.name" :class="{ card: all }">
      <view v-if="all" class="heading">{{ group.name }}</view>
      <view class="services">
        <button v-for="entry in group.entries" :key="entry.key" :id="(selected ? 'favorite-' : all ? 'app-' : quick ? 'quick-' : 'desk-') + entry.key"
          class="tile" hover-class="pressed" :hover-start-time="0" :hover-stay-time="85"
          @tap="selected ? emit('toggle', entry.key) : launch(entry.target)">
          <view :class="['icon', entry.tone]">
            <image :src="entry.icon" mode="aspectFit" />
            <view v-if="selected" class="tick" :class="{ added: selected.includes(entry.key) }">{{ selected.includes(entry.key) ? '✓' : '+' }}</view>
          </view>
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
.icon { position: relative; display: flex; align-items: center; justify-content: center; width: 80rpx; height: 80rpx; border-radius: 23rpx; margin-bottom: 9rpx; background: #e1f5ed; }
.pending .icon { background: var(--mist); }
.placeholder-label { width: 92rpx; height: 20rpx; margin: 8rpx 0; border-radius: 6rpx; background: var(--line); }
.tick { position: absolute; right: -10rpx; top: -9rpx; width: 36rpx; height: 36rpx; line-height: 31rpx; border-radius: 50%; border: 3rpx solid white; color:#255276; font-size: 26rpx; background: #dfeef9; font-weight: 700; }
.tick.added { background: var(--brand); color:white; font-size:21rpx; }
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
