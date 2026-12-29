<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Trash2 } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { allDays, validateVenue, weekdays, type Venue, type VenueInput } from './venues'

const emit = defineEmits<{ saved: []; refresh: [] }>()
const open = ref(false), busy = ref(false), error = ref(''), conflict = ref(false)
const initial = (): VenueInput => ({ name:'', location:'', capacity:30, note:'', enabled:true,
  hours:[{days:[...allDays],start:'08:00',end:'22:00'}] })
const draft = ref(initial())
let source: Venue | undefined, snapshot = '', requestId = '', active = true
function show(row?: Venue) {
  source = row
  draft.value = row ? { name:row.name, location:row.location, note:row.note, capacity:row.capacity, enabled:row.enabled,
    hours:row.hours.map(h => ({...h,days:[...h.days]})) } : initial()
  snapshot = JSON.stringify(draft.value)
  error.value = ''
  conflict.value = false
  requestId = crypto.randomUUID()
  open.value = true
}
async function canLeave() {
  if (busy.value) return false
  if (!open.value || snapshot === JSON.stringify(draft.value)) return true
  return !!await ElMessageBox.confirm('未保存的场馆信息和开放时段将丢失。','放弃修改？',{
    confirmButtonText:'放弃修改',cancelButtonText:'继续填写',
  }).catch(()=>false)
}
async function close(done:()=>void) { if (await canLeave()) done() }
async function save() {
  if (busy.value || !open.value) return
  const form = draft.value
  error.value = validateVenue(form)
  if (error.value) return
  busy.value = true
  try {
    await request<Venue>(source ? 'venues/'+source.id : 'venues', {
      ...form,name:form.name.trim(), location:form.location.trim(), note:form.note.trim(),
      hours:form.hours.map(h => ({...h,days:[...h.days].sort()})), ...(source?{version:source.version}:{requestId})
    })
    if (!active) return
    open.value = false
    ElMessage.success(source?'场馆已更新':'已新增场馆')
    emit('saved')
  } catch (e) {
    if (active) {
      error.value = errorText(e)
      if (e instanceof ApiError && e.status===409) { conflict.value = true; emit('refresh') }
    }
  } finally { busy.value = false }
}
onBeforeUnmount(()=>{ active=false })
defineExpose({ show,canLeave })
</script>
<template>
  <ElDrawer v-model="open" :title="source?'编辑场馆':'新增场馆'" size="min(650px,100%)" destroy-on-close
    :before-close="close" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy">
    <form class="editor" id="venue-form" @submit.prevent="save">
      <label>场馆名称<input id="venue-name" v-model="draft.name" maxlength="60" placeholder="例如 多功能报告厅" required /></label>
      <label>具体地点<input id="venue-location" v-model="draft.location" maxlength="100" placeholder="楼栋、楼层与房间号" required /></label>
      <div class="pair">
        <label>容纳人数<input id="venue-capacity" v-model.number="draft.capacity" type="number" min="1" max="10000" required /></label>
        <label class="check"><input id="venue-enabled" type="checkbox" v-model="draft.enabled" />开放预约</label>
      </div>
      <label>使用说明（选填）<textarea v-model="draft.note" id="venue-note" maxlength="500" rows="2" placeholder="设备、入场须知或使用要求"></textarea></label>
      <header><h3>每周开放时间</h3>
        <button type="button" class="text-link" id="venue-hours-add" :disabled="draft.hours.length>=28"
          @click="draft.hours.push({days:[],start:'08:00',end:'18:00'})"><Plus :size="16"/>添加时段</button>
      </header>
      <p class="hint">按北京时间设置。可分段开放，跨午夜请将当天结束填为 24:00，另加次日从 00:00 开始的时段。</p>
      <section v-for="(h,i) in draft.hours" :key="i" class="block">
        <header><strong>时段 {{ i+1 }}</strong>
          <button type="button" class="text-link" @click="h.days=allDays.slice(0,5)">周一至周五</button>
          <button type="button" class="text-link" @click="h.days=[...allDays]">每天</button>
          <button type="button" class="text-link" :disabled="draft.hours.length===1" :aria-label="'移除时段'+(i+1)" @click="draft.hours.splice(i,1)"><Trash2 :size="16"/></button>
        </header>
        <div class="days">
          <label v-for="d in allDays" :key="d" :class="{on:h.days.includes(d)}">
            <input type="checkbox" :data-hours-day="i+'-'+d" :value="d" v-model="h.days" />周{{ weekdays[d-1] }}
          </label>
        </div>
        <div class="pair">
          <label>开放<input :id="'venue-hours-start-'+i" v-model.trim="h.start" required maxlength="5" placeholder="08:00" /></label>
          <label>结束<input :id="'venue-hours-end-'+i" v-model.trim="h.end" required maxlength="5" placeholder="18:00" /></label>
        </div>
      </section>
    </form>
    <template #footer>
      <p v-if="error" class="error" role="alert">{{ error }}{{ conflict ? ' 若记录已更新，请关闭后重新编辑。' : '' }}</p>
      <ElButton :disabled="busy" @click="close(()=>open=false)">取消</ElButton>
      <ElButton type="primary" id="venue-save" native-type="submit" form="venue-form" :loading="busy">保存场馆</ElButton>
    </template>
  </ElDrawer>
</template>
<style scoped>
.pair,header,.text-link,.days,.days label { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.pair label { display:grid; gap:7px; font-weight:600; flex:1; min-width:105px; }
.pair .check { display:flex; margin-top:22px; }
header { justify-content:space-between; }
header strong { margin-right:auto; }
header button { font-size:13px; }
.block { background:#f2f8f7; padding:16px; border-radius:12px; display:grid; gap:13px; }
.days { gap:5px; }
.days label { padding:8px; border-radius:8px; gap:4px; color:var(--muted); font-size:13px; cursor:pointer; background:white; }
.days label.on { background:#dbf3ec; color:#076551; }
.error { text-align:left; margin-bottom:10px; }
textarea { width:100%; font:inherit; font-weight:400; line-height:1.6; border-radius:8px; resize:vertical; border:1px solid var(--line); padding:9px; }
</style>
