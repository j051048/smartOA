<script setup lang="ts">
import { ref } from 'vue'
import { onHide, onShow } from '@dcloudio/uni-app'
import { errorText, getMe, requireUser } from '@/api'
import { roleNames, type User } from '@/office'
import DeskServices from '@/components/DeskServices.vue'

const user = ref<User>()
const search = ref('')
const error = ref('')
let sequence = 0

async function refresh() {
  const id = ++sequence
  if (!requireUser()) return
  user.value = undefined
  error.value = ''
  try {
    const me = await getMe()
    if (id === sequence) user.value = me
  } catch (e) {
    if (id === sequence) error.value = errorText(e)
  }
}
onShow(refresh)
onHide(() => { sequence++ })
</script>

<template>
  <view class="sheet">
    <view class="search row">
      <image src="/static/desk-search.png" />
      <input id="app-search" v-model="search" placeholder="搜索应用或服务" confirm-type="search" maxlength="60" />
      <button v-if="search" class="link" hover-class="pressed" @tap="search = ''">清空</button>
    </view>
    <template v-if="user">
      <view class="identity">
        {{ user.unitName }}<text v-for="role in user.roles" :key="role"> · {{ roleNames[role] || role }}</text>
      </view>
      <DeskServices :user="user" :query="search" all />
    </template>
    <view v-else-if="error" class="card error">{{ error }}<button class="link" @tap="refresh">重新加载</button></view>
    <view v-else class="empty hint">正在加载应用…</view>
  </view>
</template>
<style scoped>
.identity { padding: 20rpx 8rpx; font-size: 24rpx; color: var(--muted); overflow-wrap: anywhere; }
.search { background: white; border: 1px solid var(--line); border-radius: 22rpx; padding: 0 24rpx; }
.search image { width: 36rpx; height: 36rpx; margin-right: 14rpx; }
.search input { flex: 1; min-width: 0; height: 88rpx; }
</style>
