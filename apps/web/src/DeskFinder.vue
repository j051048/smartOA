<script setup lang="ts">
import { computed, onMounted, ref, watch, type Component } from 'vue'
import { Search, X } from '@lucide/vue'
import { appGroups } from './desk-apps'
import DeskSearchResults from './DeskSearchResults.vue'
import type { Modules } from '../../shared/school-modules'
import type { DeskRow, Workbench } from './desk'
import type { User } from './office'

type App = { key:string; label:string; icon:Component; tone:string; group:string }
const props = defineProps<{
  appsOnly:boolean; apps:App[]; favorites:App[]; user:User; data?:Workbench; modules:Modules
  loading:boolean; failure:string
}>()
const emit = defineEmits<{ service:[key:string]; open:[row:DeskRow]; refresh:[] }>()
const input = ref<HTMLInputElement>()
const records = ref<InstanceType<typeof DeskSearchResults>>()
const query = ref('')
const chosen = ref('')
const groups = computed(() => {
  if (props.appsOnly) return appGroups(props.apps.filter(app => app.key !== 'home'), query.value)
  if (records.value?.type) return []
  if (query.value.trim()) return appGroups(props.apps, query.value)
  return props.favorites.length ? [{ title:'常用服务', entries:props.favorites }] : []
})
// Keep a stable identity while history and archive results arrive in separate batches.
const options = computed(() => [
  ...groups.value.flatMap(group => group.entries.map(app => 'app-' + app.key)),
  ...(records.value?.shown ?? []).map(row => 'found-' + row.key)
])
const current = computed(() => {
  if (chosen.value) return options.value.includes(chosen.value) ? chosen.value : undefined
  return query.value.trim() ? options.value[0] : undefined
})
watch([query, () => records.value?.type, () => records.value?.page], () => { chosen.value = '' })

function select(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  const list = options.value
  if (event.key === 'Enter') {
    event.preventDefault()
    if (!event.repeat && current.value) document.getElementById(current.value)?.click()
    return
  }
  if (!list.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
  event.preventDefault()
  const index = list.indexOf(current.value ?? '')
  const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? list.length - 1 : index - 1
  chosen.value = list[(next + list.length) % list.length]
  document.getElementById(chosen.value)?.scrollIntoView({ block:'nearest' })
}
function focus() { input.value?.focus({preventScroll:true}) }
onMounted(focus)
defineExpose({focus})
</script>

<template>
  <div class="desk-results" :class="{ finder: !appsOnly }">
    <div class="find-field">
      <label>
        <Search :size="18" />
        <input id="desk-query" v-model="query" ref="input" maxlength="100" autocomplete="off"
          role="combobox" aria-autocomplete="list" :aria-expanded="true"
          :aria-controls="appsOnly ? 'desk-app-options' : 'desk-app-options desk-record-options'"
          :aria-activedescendant="current" :aria-label="appsOnly ? '搜索全部应用' : '搜索应用和业务记录'"
          :placeholder="appsOnly ? '搜索应用名称或分类' : '搜索应用、单号、人员或待办地点'" @keydown="select" />
      </label>
      <button v-if="query" class="clear-query" aria-label="清空搜索内容" @click="query = ''; focus()"><X :size="16" /></button>
    </div>
    <div id="desk-app-options" role="listbox" aria-label="匹配应用">
      <div v-for="group in groups" :key="group.title" role="group" :aria-label="group.title">
        <h3>{{ group.title }}</h3>
        <div class="app-grid">
          <button v-for="entry in group.entries" :key="entry.key" :id="'app-' + entry.key"
            role="option" :aria-selected="current === 'app-' + entry.key" @click="emit('service',entry.key)">
            <span class="app-tile" :class="entry.tone"><component :is="entry.icon" :size="18" /></span>{{ entry.label }}
          </button>
        </div>
      </div>
    </div>
    <DeskSearchResults v-if="!appsOnly" ref="records" :query="query" :data="data" :user="user" :modules="modules"
      :current="current" :failure="failure" :loading="loading" @open="emit('open',$event)" @refresh="emit('refresh')" />
    <p v-else-if="!groups.length" role="status">没有匹配的应用</p>
  </div>
</template>

<style>
.find-field { position:sticky; top:0; background:#fff; z-index:1; }
.desk-results .find-field label { padding-right:36px; }
.desk-results button.clear-query { position:absolute; top:50%; right:4px; transform:translateY(-50%); width:auto; padding:8px; }
.desk-results [role=option] { scroll-margin-block:58px 8px; }
.desk-results button[role=option][aria-selected=true] { background:#edf9f7; box-shadow:inset 0 0 0 1px var(--teal); color:var(--teal); }
.desk-results.finder h3 { margin:16px 0 8px; }
@media (min-width:721px) {
  .finder-layer .el-drawer.rtl { position:absolute; inset:min(9vh,90px) 0 auto; margin-inline:auto;
    height:auto; max-height:82vh; border-radius:16px; }
  .finder-layer .el-drawer__body { padding:0 22px 16px; scrollbar-gutter:stable; }
  .finder-layer .find-field { padding-block:14px 10px; }
  .finder-layer .finder .app-grid { grid-template-columns:repeat(4,minmax(0,1fr)); }
  .finder-layer .el-drawer__footer { display:flex; gap:18px; color:var(--muted); font-size:12px; padding:12px 22px; }
  .finder-layer kbd { font:inherit; font-weight:600; padding:2px 5px; margin-right:4px; border:1px solid var(--line); border-radius:5px; color:var(--ink); }
  .finder-layer.el-overlay:is(.el-drawer-fade-enter-from,.el-drawer-fade-leave-to) .el-drawer.rtl { transform:translateY(-10px); }
}
@media(max-width:720px) {
  .finder-layer .el-drawer__footer { display:none; }
}
</style>
