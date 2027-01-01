<script setup lang="ts">
import { computed,ref } from 'vue'
import { onHide, onLoad, onShow } from '@dcloudio/uni-app'
import { loadServices, syncServices } from '../../../../shared/desk-sync'
import { request, baseURL, currentUser, errorText, getMe, requireUser } from '@/api'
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
const saving=ref(false)
let revision:number|undefined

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
    let saved=prefs.favorites(view.value)
    revision=undefined
    if(editing.value) {
      try {
        const cloud=await loadServices(request,view.value,true)
        if(id!==sequence)return
        revision=cloud.revision
        if(revision)saved=cloud.keys
      } catch {
        if(id!==sequence)return
        error.value='常用服务未同步，重新连接后请刷新再保存。'
      }
    }
    user.value = me
    if (editing.value && catalog.value) {
      selected.value = withFavorites(catalog.value, saved).favorites.map(item => item.key)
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
type Spot={clientX:number;clientY:number}
type TouchInput={touches:ArrayLike<Spot>;changedTouches:ArrayLike<Spot>}
type Rect={top:number;bottom:number;left:number;right:number}
const dragging=ref(''),over=ref(-1)
let boxes:Rect[]=[]
function startSort(key:string) {
  dragging.value=key
  boxes=[]
  uni.createSelectorQuery().selectAll('.pin').boundingClientRect(rects=>{
    if(dragging.value===key && Array.isArray(rects)) boxes=rects as Rect[]
  }).exec()
}
function locate(event:TouchInput) {
  const point=event.touches[0]||event.changedTouches[0]
  over.value=point?boxes.findIndex(b=>point.clientX>=b.left&&point.clientX<=b.right&&point.clientY>=b.top&&point.clientY<=b.bottom):-1
}
function cancelSort(){dragging.value='';over.value=-1;boxes=[]}
function finishSort(event:TouchInput) {
  locate(event)
  if(over.value>=0 && selected.value.includes(dragging.value)) move(dragging.value,over.value)
  cancelSort()
}
function move(key: string, target = 0) {
  const next = selected.value.filter(value => value !== key)
  next.splice(target, 0, key)
  selected.value = next
  reset.value = false
}
function restore() {
  if (!catalog.value) return
  selected.value = catalog.value.favorites.map(item => item.key)
  reset.value = true
}
function back() { uni.navigateBack() }
async function save() {
  if(saving.value || !user.value || !catalog.value || currentUser()?.id!==user.value.id || !pins.value.length)return
  if(revision===undefined) { await refresh(); return }
  const id=sequence, keys=pins.value.map(p=>p.key), clear=reset.value
  saving.value=true
  try {
    const result=await syncServices(request,revision,clear?[]:keys,view.value,true)
    if(id!==sequence)return
    revision=result.revision
    try { deskPreferences(baseURL,user.value).save(view.value,catalog.value,keys,clear) } catch { /* 云端已保存 */ }
    back()
  } catch(e) {
    if(id===sequence){ revision=undefined; error.value=errorText(e); uni.showToast({title:'同步未成功，请刷新核对',icon:'none'}) }
  } finally { saving.value=false }
}
</script>

<template>
  <view class="sheet directory" :class="{ editing }">
    <view v-if="user && editing" class="card selected">
      <view class="between">
        <view class="heading">{{ roleNames[view] || '全部岗位' }} · {{ pins.length }}/{{ favoriteLimit }}</view>
        <button id="favorites-reset" class="link" @tap="restore">恢复推荐</button>
      </view>
      <view class="hint">拖动序号排序，点名称置顶，↑ 前移，− 移除。同步到当前账号的这个视图，其他设备只显示可用服务。</view>
      <view v-if="pins.length" class="pins">
        <view v-for="(entry,i) in pins" :key="entry.key" class="row pin" :class="{target:over===i,dragging:dragging===entry.key}">
          <text aria-hidden="true" class="handle" @touchstart="startSort(entry.key)" @touchmove.stop.prevent="locate" @touchend="finishSort" @touchcancel="cancelSort">{{ i + 1 }}</text>
          <button :id="'top-' + entry.key" class="label" :aria-label="'置顶' + entry.name" hover-class="pressed" @tap="move(entry.key)">{{ entry.name }}</button>
          <button v-if="i" :id="'earlier-' + entry.key" :aria-label="'前移' + entry.name" class="step" hover-class="pressed" @tap="move(entry.key, i - 1)">↑</button>
          <button :id="'remove-' + entry.key" :aria-label="'移除' + entry.name" class="step" hover-class="pressed" @tap="toggle(entry.key)">−</button>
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
        <button id="favorites-save" :disabled="saving || !pins.length" hover-class="pressed" @tap="save">{{ saving ? '正在保存…' : error ? '刷新云端设置' : '保存到工作台' }}</button>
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
.pin.target{box-shadow:inset 0 0 0 2px var(--brand)}
.handle{font-weight:700;padding:18rpx 12rpx;touch-action:none;color:var(--brand)}
.dragging .handle{background:#d7eaff}
.label { padding:15rpx 0;min-width:0; font-size:24rpx; flex:1; }
.step { font-size:34rpx; text-align:center; width:62rpx; line-height:72rpx; flex-shrink:0; }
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
