<script setup lang="ts">
const animateRows=()=>!window.matchMedia('(prefers-reduced-motion: reduce)').matches
import { computed, ref, watch, type Component } from 'vue'
import { ElButton, ElDrawer } from 'element-plus'
import { ArrowDown, ArrowUp, Check, Plus, Search, X } from '@lucide/vue'
import { appGroups, favoriteLimit, selectShortcuts, shortcutsFor } from './desk-apps'
import type { User } from './office'

type Service = { key: string; label: string; group: string; icon: Component; tone: string }
const props = defineProps<{
  user: User
  apps: Service[]
  selected: Service[]
  save: (keys: string[] | null) => Promise<string>
}>()
const emit = defineEmits<{ close: [] }>()
const open = ref(true)
const query = ref('')
const error = ref('')
const catalog = computed(() => props.apps.filter(app => app.key !== 'home'))
const groups = computed(() => appGroups(catalog.value, query.value))
// null previews the default order. An empty selection remains empty until the user adds a service.
const draft = ref<string[] | null>(props.selected.map(app => app.key))
const chosen = computed(() => draft.value === null
  ? shortcutsFor(props.user, catalog.value) : selectShortcuts(catalog.value, draft.value))
const keys = computed(() => chosen.value.map(app => app.key))
const full = computed(() => keys.value.length >= favoriteLimit)
watch(catalog, () => {
  if (draft.value && draft.value.length !== chosen.value.length) {
    draft.value = keys.value
    error.value = '已移除当前不可用的服务，请核对后保存。'
  }
})

function change(next: string[] | null) {
  draft.value = next
  error.value = ''
}
function toggle(key: string) {
  if (keys.value.includes(key)) change(keys.value.filter(k => k !== key))
  else if (!full.value) change([...keys.value, key])
}
const moving=ref(''), targetKey=ref('')
function cancelMove(){ moving.value=targetKey.value='' }
function grab(event:PointerEvent,key:string) {
  if(!event.isPrimary || event.button!==0 || moving.value) return
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  moving.value=targetKey.value=key
}
function track(event:PointerEvent) {
  if(!event.isPrimary || !moving.value) return
  const row=document.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLElement>('[data-pin]')
  targetKey.value=row?.dataset.pin??''
}
function drop(event:PointerEvent) {
  if(!event.isPrimary || !moving.value) return
  track(event)
  const start=keys.value.indexOf(moving.value)
  const target=keys.value.indexOf(targetKey.value)
  if(start>=0 && target>=0 && target!==start) move(start,target-start)
  cancelMove()
}
function move(index: number, step: number) {
  const next = [...keys.value]
  const target = index + step
  if (target < 0 || target >= next.length) return
  next.splice(target, 0, ...next.splice(index, 1))
  change(next)
}
const saving=ref(false)
async function commit() {
  if(saving.value)return
  saving.value=true
  error.value = await props.save(draft.value === null ? null : keys.value)
  saving.value=false
  if (!error.value) open.value = false
}
</script>

<template>
  <ElDrawer v-model="open" title="自定义常用服务" size="min(826px, 100%)" @closed="emit('close')">
    <div class="favorite-editor">
      <section aria-label="已选服务">
        <h3>首页顺序 <span>{{ chosen.length }} / {{ favoriteLimit }}</span></h3>
        <p role="status">{{ !chosen.length ? '请至少选择一项服务。' : full ? '位置已满，先移除一项即可添加。' : '拖动图标或用上下箭头排序。' }}</p>
        <TransitionGroup name="queue" :css="animateRows()" tag="ol">
          <li v-for="(app, index) in chosen" :key="app.key" :data-pin="app.key" :class="{target:targetKey===app.key, moving:moving===app.key}">
            <span class="app-tile grip" aria-hidden="true" title="拖动调整位置" @pointerdown="grab($event,app.key)"
              @pointermove="track" @pointerup="drop" @pointercancel="cancelMove" @lostpointercapture="cancelMove" :class="app.tone"><component :is="app.icon" :size="17" /></span>
            <span class="name">{{ app.label }}</span>
            <button class="icon-link" :id="'favorite-up-' + app.key" :aria-label="'上移' + app.label"
              :disabled="index === 0" @click="move(index, -1)"><ArrowUp /></button>
            <button class="icon-link" :id="'favorite-down-' + app.key" :aria-label="'下移' + app.label"
              :disabled="index === chosen.length - 1" @click="move(index, 1)"><ArrowDown /></button>
            <button class="icon-link" :id="'favorite-remove-' + app.key" :aria-label="'移除' + app.label"
              @click="toggle(app.key)"><X /></button>
          </li>
        </TransitionGroup>
      </section>
      <section class="desk-results" aria-label="选择服务">
        <label><Search :size="17" /><input id="favorite-search" v-model="query" type="search" maxlength="100"
          aria-label="搜索可用服务" placeholder="搜索服务名称或分类" /></label>
        <template v-for="group in groups" :key="group.title">
          <h3>{{ group.title }}</h3>
          <div class="app-grid">
            <button v-for="app in group.entries" :key="app.key" :id="'favorite-' + app.key"
              :aria-pressed="keys.includes(app.key)" :disabled="full && !keys.includes(app.key)" @click="toggle(app.key)">
              <span class="app-tile" :class="app.tone"><component :is="app.icon" :size="17" /></span>
              {{ app.label }}
              <Check v-if="keys.includes(app.key)" :size="16" /><Plus v-else :size="16" />
            </button>
          </div>
        </template>
        <p v-if="!groups.length" role="status">没有匹配的服务，请试试其他关键词。</p>
      </section>
    </div>
    <template #footer>
      <p v-if="error" class="failure" role="alert">{{ error }}</p>
      <p v-else class="note">{{ draft === null ? '保存后将按岗位恢复默认顺序。' : '同步到当前账号，其他设备只显示该端可用的服务。' }}</p>
      <div class="actions">
        <ElButton id="favorite-defaults" text @click="change(null); query = ''">恢复默认</ElButton>
        <ElButton id="favorite-cancel" @click="open = false">取消</ElButton>
        <ElButton id="favorite-save" type="primary" :disabled="!chosen.length" :loading="saving" @click="commit">保存</ElButton>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped>
.favorite-editor { display:grid; grid-template-columns: 280px minmax(0,1fr); align-items:start; gap:26px; }
.favorite-editor section:first-child { position:sticky; top:0; }
h3 span { color:var(--teal); font-variant-numeric:tabular-nums; margin-left:6px; }
p { font-size:13px; margin:6px 0 12px; }
ol { list-style:none; }
.grip{cursor:grab;touch-action:none;user-select:none}
.moving .grip{cursor:grabbing}
li.target{background:#ecf8f4;box-shadow:inset 0 -2px var(--teal)}
li, .actions { display:flex; align-items:center; }
li { min-height:49px; border-bottom:1px solid var(--line); }
.app-tile { width:30px; height:30px; border-radius:9px; }
.name { flex:1; margin-inline:8px 2px; overflow-wrap:anywhere; }
.icon-link:disabled { opacity:.32; }
.icon-link svg { width:16px; height:16px; }
.desk-results .app-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; }
.app-grid button { min-height:50px; padding:8px 10px; }
.app-grid button[aria-pressed=true] { color:var(--teal); background:var(--el-color-primary-light-9); border-color:var(--el-color-primary-light-5); }
.app-grid button[aria-pressed=true] > svg { color:var(--teal); }
.app-grid button:disabled { background:transparent; color:inherit; }
.actions { justify-content:flex-end; gap:10px; }
.actions .el-button { margin:0; min-height:36px; }
#favorite-defaults { margin-right:auto; color:var(--teal); padding-inline:4px; }
.failure, .note { margin:0 0 8px; }
.failure { color:var(--el-color-danger-dark-2); }
@media (max-width:720px) {
  .favorite-editor { grid-template-columns:minmax(0,1fr); gap:20px; }
  .favorite-editor section:first-child { position:static; }
  .icon-link { padding:11px; }
  .app-grid button { gap:5px; padding:7px; }
  .actions .el-button { min-height:40px; }
}
@media (max-height:690px) {
  .favorite-editor section:first-child { position:static; }
}
@media (max-width:365px) {
  .desk-results .app-grid { grid-template-columns:1fr; }
  .actions .el-button { padding-inline:10px; }
}
</style>
