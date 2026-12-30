<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, ChevronRight, ListChecks, RefreshCw, Search } from '@lucide/vue'
import { taskStates, type MeetingTask } from '../../shared/meeting-tasks'
import { taskMatches } from './meeting-tasks'
import { useCaseList } from './use-case-list'
import MeetingTaskDrawer from './MeetingTaskDrawer.vue'

const props = defineProps<{admin:boolean; focusId?:number}>()
const emit = defineEmits<{opened:[]; changed:[]; meeting:[id?:number]}>()
const editor = ref<InstanceType<typeof MeetingTaskDrawer>>()
const { loading, failure, keyword, state, filter, page, scope, visible, pages, rows, read } =
  useCaseList<MeetingTask>('meetings/tasks',()=>false,taskMatches)
const tabs = { all:props.admin ? '我分派的' : '我负责的',todo:'待我办理',overdue:'已逾期' }
const counts = computed(() => ({all:scope.value.length,todo:scope.value.filter(r=>r.todo).length,
  overdue:scope.value.filter(r=>r.overdue).length}))
function refresh() { void read(); emit('changed') }
function focus(id?: number) {
  if (id && editor.value) { void editor.value.show(id); emit('opened') }
}
watch(() => props.focusId, focus)
onMounted(() => focus(props.focusId))
defineExpose({
  canLeave: () => editor.value?.canLeave() ?? true,
  sync: () => { if (!loading.value) void read(true) },
})
</script>

<template>
  <section class="panel data-panel">
    <div class="panel-title">
      <div class="case-tabs" role="group" aria-label="会议督办筛选">
        <button v-for="(label,key) in tabs" :key="key" :data-task-filter="key" :aria-pressed="filter===key"
          @click="filter=key; state=''">{{ label }}<span>{{ counts[key] }}</span></button>
      </div>
      <button v-if="admin" class="text-link" @click="emit('meeting')">从会议纪要分派<ChevronRight :size="16"/></button>
    </div>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input id="meeting-task-search" v-model="keyword" type="search"
        maxlength="200" placeholder="搜索事项、会议、人员或部门" /></label>
      <select id="meeting-task-status" v-model="state" aria-label="办理状态">
        <option value="">全部状态</option>
        <option v-for="(label,key) in taskStates" :key="key" :value="key">{{ label }}</option>
      </select>
      <button class="text-link" id="meeting-task-refresh" :disabled="loading" @click="refresh">
        <RefreshCw :size="15" :class="{spin: loading}"/>刷新
      </button>
    </div>
    <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
    <p v-else-if="loading" class="result-placeholder">正在读取会议事项…</p>
    <div v-else-if="!rows.length" class="empty">
      <span class="tool"><ListChecks :size="26"/></span>
      <h3>{{ scope.length ? '没有匹配的事项' : '暂无会议待办' }}</h3>
      <p v-if="scope.length">请切换筛选条件或修改关键词。</p>
      <p v-else>{{ admin ? '会议开始后，在会议详情发布纪要并分派待办。' : '收到会议待办后，在这里反馈落实情况。' }}</p>
    </div>
    <div v-else>
      <button v-for="row in rows" :key="row.id" class="case-row" :data-meeting-task-id="row.id" @click="editor?.show(row.id)">
        <span class="tool"><ListChecks :size="19"/></span>
        <span class="summary">
          <strong>{{ row.title }}</strong>
          <small>{{ row.meetingTitle }} · {{ row.meetingNo }}</small>
        </span>
        <span class="names">{{ admin ? row.assignee+' · '+row.unitName : row.publisher+' 分派' }}
          <small v-if="!row.available && row.state!=='accepted'" class="late">责任人已离岗</small>
          <small v-else-if="row.remindCount">已催办 {{ row.remindCount }} 次</small>
        </span>
        <span class="state">
          <span class="tag" :class="{rejected:row.overdue || row.state==='returned',in_review:row.state==='submitted'}">{{ taskStates[row.state] }}</span>
          <small :class="{late:row.overdue}">{{ row.due }} {{ row.overdue ? '已逾期' : '截止' }}</small>
        </span>
        <ChevronRight class="next" :size="17"/>
      </button>
      <div class="table-footer">
        <span>共 {{ visible.length }} 项</span>
        <div class="row-actions">
          <button class="icon-link" :disabled="page===1" aria-label="上一页" @click="page--"><ArrowLeft /></button>
          {{ page }} / {{ pages }}
          <button class="icon-link" :disabled="page===pages" aria-label="下一页" @click="page++"><ArrowRight /></button>
        </div>
      </div>
    </div>
  </section>
  <MeetingTaskDrawer ref="editor" :admin="admin" @meeting="emit('meeting',$event)" @changed="refresh"/>
</template>

<style scoped src="./case-list.css"></style>
<style scoped>
.tool { color:#7359cc; background:#f0ecff; }
@media(min-width:811px) { .case-row { grid-template-columns:auto minmax(0,1.5fr) minmax(0,1fr) auto auto; } }
@media(max-width:810px) { .names { grid-column:1 / -1; } }
@media(max-width:510px) { .case-row { grid-template-columns:1fr; } .state { grid-column:1; grid-row:auto; text-align:left; } }
</style>
