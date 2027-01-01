<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Search, Users } from '@lucide/vue'
import type { Audience } from './announcements'

const props = defineProps<{ audience: Audience; meeting?: boolean }>()
const unitIds = defineModel<number[]>('unitIds', { required: true })
const userIds = defineModel<number[]>('userIds', { required: true })
const query = ref('')
const users = computed(() => props.audience.users)
const counts = computed(() => {
  const sizes = new Map<number, number>()
  for (const u of users.value) sizes.set(u.unitId, (sizes.get(u.unitId) ?? 0) + 1)
  return sizes
})
const keyword = computed(() => query.value.trim().toLowerCase())
const units = computed(() => props.audience.units.filter(u => u.name.toLowerCase().includes(keyword.value)))
const people = computed(() => users.value.filter(u => (u.name + ' ' + u.unitName).toLowerCase().includes(keyword.value)))

// Render a small overscanned window only for large rosters. Check state lives in
// userIds, independent of rows entering/leaving the DOM or a keyword filter.
const list = ref<HTMLDivElement>()
const offset = ref(0)
const rowHeight = 58
const windowed = computed(() => people.value.length > 100)
const first = computed(() => windowed.value ? Math.max(0,Math.min(people.value.length-12,Math.floor(offset.value/rowHeight)-4)) : 0)
const shown = computed(() => windowed.value ? people.value.slice(first.value,first.value+14) : people.value)
const cursor = ref(0)
watch(people, () => {
  offset.value=0
  cursor.value=0
  if (list.value) list.value.scrollTop=0
}, {flush:'sync'})
function scrollList(){
  if(!list.value || !windowed.value) return
  offset.value = list.value.scrollTop
  const top = Math.ceil(offset.value/rowHeight)
  if(cursor.value<top || cursor.value>=top+Math.floor(list.value.clientHeight/rowHeight)){
    cursor.value = Math.min(top,people.value.length-1)
  }
}
async function move(event:KeyboardEvent, index:number){
  const box=list.value
  if(!windowed.value || !box) return
  let target=index
  switch(event.key){
    case 'ArrowUp': target--; break
    case 'ArrowDown': target++; break
    case 'Home': target=0; break
    case 'End': target=people.value.length-1; break
    default: return
  }
  event.preventDefault()
  target=Math.max(0,Math.min(people.value.length-1,target))
  const y=target*rowHeight
  if(y<box.scrollTop) box.scrollTop=y
  if(y+rowHeight>box.scrollTop+box.clientHeight) box.scrollTop=y+rowHeight-box.clientHeight
  offset.value=box.scrollTop
  cursor.value=target
  await nextTick()
  box.querySelector<HTMLInputElement>('[data-person-index="'+target+'"]')?.focus({preventScroll:true})
}
</script>

<template>
  <div>
    <header><h3 class="row-actions"><Users :size="17" />{{ meeting ? '参会人员' : '收件人' }}</h3>
      <button type="button" class="text-link" @click="unitIds = []; userIds = []">清空选择</button>
    </header>
    <p class="hint">按部门只选直属人员，可另选个人。仅限已启用的校内业务账号。</p>
  </div>
  <label class="search-box"><Search :size="16"/><input v-model="query" type="search" maxlength="100"
    :id="(meeting ? 'meeting' : 'announcement') + '-audience-search'" placeholder="搜索部门或姓名" /></label>
  <div class="choices">
    <section>
      <h3>按部门 · 已选 {{ unitIds.length }}</h3>
      <div class="role-options">
        <label v-for="u in units" :key="u.id">
          <input v-model="unitIds" type="checkbox" :value="u.id" :data-announce-unit="meeting ? undefined : u.id"
            :data-meeting-unit="meeting ? u.id : undefined" :disabled="!counts.get(u.id)" />
          <span>{{ u.name }} <small>{{ counts.get(u.id) ?? 0 }} 人</small></span>
        </label>
        <p v-if="!units.length">暂无匹配部门</p>
      </div>
    </section>
    <section>
      <h3>指定人员 · 已选 {{ userIds.length }}</h3>
      <div ref="list" class="role-options" :class="{windowed}" @scroll="scrollList"
        role="group" :aria-label="'指定人员，共 '+people.length+' 人'+(windowed?'，方向键切换，空格选择':'')">
        <div v-if="windowed" aria-hidden="true" :style="{height:first*rowHeight+'px'}"></div>
        <label v-for="(u,i) in shown" :key="u.id" :title="u.name+' · '+u.unitName">
          <input v-model="userIds" type="checkbox" :value="u.id" :data-announce-user="meeting ? undefined : u.id"
            :data-person-index="first+i" :tabindex="!windowed || cursor===first+i ? 0 : -1"
            @keydown="move($event, first+i)" @focus="cursor=first+i"
            :data-meeting-user="meeting ? u.id : undefined" />
          <span>{{ u.name }} <small>{{ u.unitName }}{{ unitIds.includes(u.unitId) ? ' · 部门已包含' : '' }}</small></span>
        </label>
        <div v-if="windowed" aria-hidden="true" :style="{height:(people.length-first-shown.length)*rowHeight+'px'}"></div>
        <p v-if="!people.length">暂无匹配人员</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
header { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
small { color:var(--muted); font-size:12px; }
label.search-box { display:flex; }
.editor .search-box input { padding-left:35px; }
.choices { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
.choices h3 { margin-bottom:10px; font-size:14px; }
.role-options { grid-template-columns:minmax(0,1fr); gap:6px; max-height:248px; overflow:auto; }
.role-options input { flex:none; }
.role-options.windowed { display:block; overflow-anchor:none; }
.windowed label { height:52px; box-sizing:border-box; margin-bottom:6px; }
.windowed label span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.windowed label small { display:block; overflow:hidden; text-overflow:ellipsis; }
@media(max-width:540px) {
  .choices { grid-template-columns:minmax(0,1fr); }
  .role-options { max-height:168px; }
}
</style>
