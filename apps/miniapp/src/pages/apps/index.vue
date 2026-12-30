<script setup lang="ts">
import { computed,ref } from 'vue'
import { onHide, onLoad, onShow } from '@dcloudio/uni-app'
import { baseURL, currentUser, errorText, getMe, requireUser } from '@/api'
import { roleNames, type User } from '@/office'
import { getModules } from '@/school-modules'
import { preset } from '../../../../shared/school-modules'
import DeskServices from '@/components/DeskServices.vue'
import { deskCatalog, favoriteLimit, selectServices, withFavorites } from '@/desk-services'
import { deskPreferences } from '@/desk-preferences'

const modules=ref(preset(0,false))
const user = ref<User>()
const search = ref('')
const error = ref('')
const editing = ref(false)
const view = ref('all')
const selected = ref<string[]>([])
const reset = ref(false)
const catalog = computed(() => user.value && deskCatalog(user.value,modules.value,editing.value ? view.value : 'all'))
const pins = computed(() => catalog.value ? selectServices(catalog.value.sections, selected.value) : [])
let sequence = 0

onLoad(options => {
  editing.value = options?.edit === '1'
  if (editing.value) uni.setNavigationBarTitle({ title: '自定义常用服务' })
})

async function refresh() {
  const id = ++sequence
  if (!requireUser()) return
  user.value = undefined
  error.value = ''
  try {
    const [me,config] = await Promise.all([getMe(),getModules()])
    if (id !== sequence) return
    modules.value = config
    const prefs = deskPreferences(baseURL, me)
    view.value = prefs.view()
    user.value = me
    if (editing.value && catalog.value) {
      selected.value = withFavorites(catalog.value, prefs.favorites(view.value)).favorites.map(item => item.key)
      reset.value = false
    }
  } catch (e) {
    if (id === sequence) error.value = errorText(e)
  }
}
onShow(refresh)
onHide(() => { sequence++ })

function toggle(key: string) {
  if (selected.value.includes(key)) selected.value = selected.value.filter(value => value !== key)
  else if (selected.value.length < favoriteLimit) selected.value.push(key)
  else {
    uni.showToast({ title: '已选满，请先移除一项', icon: 'none' })
    return
  }
  reset.value = false
}
function first(key: string) {
  selected.value = [key,...selected.value.filter(value => value !== key)]
  reset.value = false
}
function restore() {
  if (!catalog.value) return
  selected.value = catalog.value.favorites.map(item => item.key)
  reset.value = true
}
function back() { uni.navigateBack() }
function save() {
  if (!user.value || !catalog.value || currentUser()?.id !== user.value.id || !pins.value.length) return
  try {
    deskPreferences(baseURL, user.value).save(view.value, catalog.value, selected.value, reset.value)
    back()
  } catch {
    uni.showToast({title:'本机未能保存，请清理存储空间后重试',icon:'none'})
  }
}
</script>

<template>
  <view class="sheet directory" :class="{ editing }">
    <view v-if="user && editing" class="card selected">
      <view class="between">
        <view class="heading">{{ roleNames[view] || '全部岗位' }} · {{ pins.length }}/{{ favoriteLimit }}</view>
        <button id="favorites-reset" class="link" @tap="restore">恢复推荐</button>
      </view>
      <view class="hint">点名称置顶，点减号移除。仅保存到本机当前账号的这个视图。</view>
      <view v-if="pins.length" class="pins">
        <view v-for="(entry,i) in pins" :key="entry.key" class="row pin">
          <button :id="'top-' + entry.key" class="label" hover-class="pressed" @tap="first(entry.key)">{{ i + 1 }}　{{ entry.name }}</button>
          <button :id="'remove-' + entry.key" :aria-label="'移除' + entry.name" class="remove" @tap="toggle(entry.key)">−</button>
        </view>
      </view>
      <view v-else class="hint">从下方选择至少一项常用服务</view>
    </view>
    <view class="search row">
      <image src="/static/desk-search.png" />
      <input id="app-search" v-model="search" placeholder="搜索应用或服务" confirm-type="search" maxlength="60" />
      <button v-if="search" class="link" hover-class="pressed" @tap="search = ''">清空</button>
    </view>
    <template v-if="user && catalog">
      <view v-if="!editing" class="between identity">
        <view class="person">{{ user.unitName }}<text v-for="role in user.roles" :key="role"> · {{ roleNames[role] || role }}</text></view>
        <navigator url="/pages/apps/index?edit=1" class="link" hover-class="pressed">自定义常用 ›</navigator>
      </view>
      <DeskServices :catalog="catalog" :query="search" :selected="editing ? selected : undefined" all @toggle="toggle" />
      <view v-if="editing" class="dock row">
        <button id="favorites-cancel" @tap="back">取消</button>
        <button id="favorites-save" :disabled="!pins.length" hover-class="pressed" @tap="save">保存到工作台</button>
      </view>
    </template>
    <view v-else-if="error" class="card error">{{ error }}<button class="link" @tap="refresh">重新加载</button></view>
    <view v-else class="empty hint">正在加载应用…</view>
  </view>
</template>
<style scoped>
.directory { --brand: #086aba; --ink:#15354c; --muted:#546c7e; --line:#e2ebf3; color:var(--ink); background:#f3f7fb; min-height:100vh; }
.editing { padding-bottom: calc(168rpx + env(safe-area-inset-bottom)); }
.editing .search { margin: 20rpx 0; }
.selected .hint { font-size:24rpx; margin-top:12rpx; }
.pins { display:flex; flex-wrap:wrap; margin:6rpx -6rpx 0; }
.pin { box-sizing:border-box; width:calc(50% - 12rpx); margin:12rpx 6rpx 0; border-radius:16rpx; background:#edf6ff; color:#104c80; }
.label { padding:15rpx 0 15rpx 16rpx; font-size:26rpx; flex:1; }
.remove { font-size:38rpx; text-align:center; width:68rpx; line-height:70rpx; }
.dock { position:fixed; z-index:2; left:0; right:0; bottom:0; max-width:440px; margin:auto; padding:16rpx 24rpx calc(16rpx + env(safe-area-inset-bottom)); background:#fff; border-top:1px solid var(--line); }
.dock button { text-align:center; height:88rpx; line-height:88rpx; color:var(--brand); border:1px solid #c4dbf0; width:32%; font-weight:600; font-size:28rpx; border-radius:18rpx; }
#favorites-save { flex:1; margin-left:18rpx; color:white; background:var(--brand); border:0; }
#favorites-save[disabled] { opacity:.45; }
.person { min-width:0; margin-right: 14rpx; }
.identity .link { font-size:25rpx; flex-shrink:0; }
.identity { padding: 20rpx 8rpx; font-size: 24rpx; color: var(--muted); overflow-wrap: anywhere; }
.search { background: white; border: 1px solid var(--line); border-radius: 22rpx; padding: 0 24rpx; }
.search image { width: 36rpx; height: 36rpx; margin-right: 14rpx; }
.search input { flex: 1; min-width: 0; height: 88rpx; }
</style>
