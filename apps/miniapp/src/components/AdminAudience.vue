<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { recipients, type Audience, type Selection } from '@/admin-publishing'
const props = defineProps<{ roster: Audience; modelValue: Selection; frozen: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [selection: Selection] }>()
const query = ref(''), selected = ref(false), limit = ref(40)
const chosen = computed(() => recipients(props.roster.users, props.modelValue))
const people = computed(() => {
  const term = query.value.trim().toLowerCase()
  const source = props.frozen || selected.value ? chosen.value : props.roster.users
  return source.filter(u => (u.name + ' ' + u.unitName).toLowerCase().includes(term))
})
const units = computed(() => {
  const counts = new Map<number,number>()
  for (const p of props.roster.users) counts.set(p.unitId, (counts.get(p.unitId) || 0) + 1)
  return props.roster.units.filter(u => counts.has(u.id)).map(u => ({ ...u, count: counts.get(u.id), active: props.modelValue.unitIds.includes(u.id) }))
})
const visible = computed(() => {
  const units = new Set(props.modelValue.unitIds), ids = new Set(props.modelValue.userIds)
  return people.value.slice(0,limit.value).map(p => ({ ...p, byUnit: units.has(p.unitId), direct: ids.has(p.id) }))
})
function toggle(key: keyof Selection, id: number) {
  if (props.frozen) return
  const prior = props.modelValue[key]
  emit('update:modelValue', { ...props.modelValue, [key]: prior.includes(id) ? prior.filter(n => n !== id) : [...prior, id] })
}
watch([selected,query], () => { limit.value = 40 })
watch(() => props.frozen, () => { query.value = ''; selected.value = false; limit.value = 40 })
</script>
<template>
  <view class="card">
    <view class="between">
      <view class="heading">{{ frozen ? '最终名单' : '选择人员' }} · {{ chosen.length }} 人</view>
      <button v-if="!frozen" class="link" @tap="selected = !selected">{{ selected ? '显示全部' : '只看已选' }}</button>
    </view>
    <template v-if="!frozen">
      <view class="hint">选部门包含直属人员，也可单独点选，重合人员只计一次。</view>
      <view class="units">
        <button v-for="u in units" :key="u.id" :class="{ active: u.active }" :data-unit="u.id" @tap="toggle('unitIds',u.id)">{{ u.name }} {{ u.count }}</button>
      </view>
    </template>
    <input v-model="query" class="search" placeholder="搜索姓名或部门" maxlength="60"/>
    <scroll-view scroll-y class="people">
      <view v-if="!visible.length" class="hint empty">暂未找到人员</view>
      <button v-for="p in visible" :key="p.id" class="person between" :data-person="p.id" :disabled="frozen || p.byUnit" @tap="toggle('userIds',p.id)">
        <view><text>{{ p.name }}</text><text class="hint">{{ p.unitName }}</text></view>
        <text v-if="!frozen" :class="p.byUnit || p.direct ? 'link' : 'hint'">{{ p.byUnit ? (p.direct ? '部门及个人 ✓' : '随部门 ✓') : p.direct ? '已选 ✓' : '选入' }}</text>
      </button>
      <button v-if="people.length > visible.length" class="link more" @tap="limit += 40">继续显示 {{ people.length - visible.length }} 人</button>
    </scroll-view>
  </view>
</template>
<style scoped>
.units { display: flex; flex-wrap: wrap; gap: 12rpx; margin-top: 20rpx; }
.units button { padding: 14rpx 18rpx; background: #f3f6f6; border-radius: 16rpx; font-size: 26rpx; }
.units .active { background: var(--brand); color: white; }
.search { background: #f5f8f8; margin: 20rpx 0 8rpx; height: 78rpx; padding: 0 20rpx; border-radius: 14rpx; }
.people { max-height: 406rpx; }
.person { width: 100%; line-height: 1.5; padding: 20rpx 0; border-bottom: 1px solid var(--line); }
.person[disabled] { color: var(--ink); }
.person .hint { margin-left: 12rpx; }
.more { padding: 20rpx 0; }
</style>
