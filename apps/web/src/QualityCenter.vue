<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, CircleAlert, FlaskConical, History } from '@lucide/vue'
import { errorText, request, sessionGeneration } from './api'
import { createReadGuard } from './scoped-read'
import { localTime } from './office'
import { budgetState, money, type Code, type Config, type Scene } from './model-center'
import { availableScenes, countSamples, digestText, enabled, pending, publicationBlock, qualityPath,
  runLabels, running, sceneLabels, sceneText, targets, unhandled, type Center, type Run, type SampleChange, type Version } from './quality'
import QualitySamples from './QualitySamples.vue'
import QualityReport from './QualityReport.vue'

const props = defineProps<{ config:Config; loading:boolean; initialId?:number }>()
const emit = defineEmits<{ saved:[config:Config]; reload:[] }>()
const tabs = {comparison:'对比评测',samples:'标准测试集',versions:'版本回退'}
const tab = ref<keyof typeof tabs>(props.config.companyManaged?'samples':'comparison')
const center = shallowRef<Center>(), detail = shallowRef<Run>()
const busy = ref(false), reading = ref(false), error = ref('')
const blocked = computed(()=>busy.value || reading.value || props.loading)
const guard = createReadGuard()
const session = sessionGeneration(), controller = new AbortController()
const current = () => !controller.signal.aborted && session===sessionGeneration()
const alerts = computed(()=>center.value?.runs.filter(unhandled) ?? [])
const activeRun = computed(()=>center.value?.runs.find(running))
const samples = computed(()=>center.value?.dataset.samples ?? [])
const waiting = computed(()=>samples.value.filter(pending).length)
const providers = computed(()=>targets(props.config))
const slot = ref<Code>(providers.value[0]?.slot ?? 'default'), model = ref('')
const models = computed(()=>props.config.slots.find(s=>s.code===slot.value)?.models ?? [])
const chosen = ref<Scene|'all'>('all')
const available = computed(()=>availableScenes(props.config,slot.value,model.value))
const scenes = computed(()=>chosen.value==='all' ? available.value : available.value.filter(s=>s===chosen.value))
const quantity = computed(()=>countSamples(samples.value,scenes.value))
const stopped = computed(()=>budgetState(props.config).stopped)
const start = computed(()=>center.value && !blocked.value && !activeRun.value && props.config.enabled &&
  !stopped.value && providers.value.some(p=>p.slot===slot.value) && models.value.includes(model.value) && quantity.value>0)
watch(providers,list=>{
  if (!list.some(p=>p.slot===slot.value)) slot.value=list[0]?.slot ?? 'default'
})
watch(models,list=>{
  if (!list.includes(model.value)) model.value=list.find(m=>availableScenes(props.config,slot.value,m).length) || list[0] || ''
},{immediate:true})
watch(available,list=>{ if (chosen.value!=='all' && !list.includes(chosen.value)) chosen.value='all' })

let timer:ReturnType<typeof setTimeout> | undefined
function poll() {
  clearTimeout(timer)
  if (current() && (activeRun.value || detail.value && running(detail.value)))
    timer=setTimeout(()=>void refresh(detail.value?.id,true),1600)
}
async function refresh(id=detail.value?.id ?? props.initialId,auto=false) {
  if (!current() || busy.value) return
  clearTimeout(timer)
  const ticket = guard.begin()
  reading.value=!auto
  if (!auto) error.value=''
  try {
    let result:Run|undefined, snapshot=center.value
    // Fetch a single in-flight run. Historical rows contain summaries and never replace detailed results.
    if (auto && id && activeRun.value?.id===id)
      result=await request<Run>(qualityPath+'/run?id='+id,undefined,undefined,ticket.signal)
    if (!result || !running(result)) snapshot=await request<Center>(qualityPath,undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket)) return
    const show=id ?? snapshot?.runs[0]?.id
    if (!result && show) result=await request<Run>(qualityPath+'/run?id='+show,undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket)) return
    const ended=activeRun.value && !snapshot?.runs.some(running)
    center.value=snapshot
    detail.value=result
    if (ended || props.initialId && !auto) emit('reload')
    poll()
  } catch(e) {
    if (guard.accepts(ticket)) error.value=errorText(e)
  } finally {
    if (guard.accepts(ticket)) reading.value=false
  }
}
function openRun(id:number) {
  if (blocked.value) return
  tab.value='comparison'
  void refresh(id)
}
async function confirm(message:string,title:string,ok:string) {
  return await ElMessageBox.confirm(message,title,{confirmButtonText:ok,cancelButtonText:'取消'}).catch(()=>false)
}
async function reason(message:string,title:string,ok:string,max=160) {
  const value=await ElMessageBox.prompt(message,title,{confirmButtonText:ok,cancelButtonText:'取消',
    inputPlaceholder:'请填写原因，最多 '+max+' 字',
    inputValidator:v=>!!v?.trim() && [...v.trim()].length<=max || '请填写 1 至 '+max+' 字的原因',
  }).catch(()=>null)
  return value?.value.trim()
}
async function change(action:()=>Promise<number|undefined|false>) {
  if (!current() || blocked.value) return
  const previous=detail.value?.id
  busy.value=true
  error.value=''
  clearTimeout(timer)
  guard.cancel()
  let selected:number|undefined|false=false
  try { selected=await action() }
  catch(e) { if(current()) error.value=errorText(e) }
  finally {
    busy.value=false
    if (selected!==false) void refresh(selected ?? previous)
    else poll()
  }
}
function compare() {
  if (!start.value || !center.value) return
  const body={dataset:center.value.dataset.digest,version:props.config.version,scene:chosen.value,slot:slot.value,model:model.value}
  void change(async()=>{
    if (!await confirm('对比'+sceneText(scenes.value)+'，共 '+quantity.value+' 份样本。基线和候选分别调用模型，使用当前供应商单价，计入本月预算。评测不会切换线上模型。',
      '开始模型对比？','开始评测') || !current()) return false
    const run=await request<Run>(qualityPath+'/run',body,'POST',controller.signal)
    return run.id
  })
}
function edit(body:SampleChange,summary:string) {
  void change(async()=>{
    if (!await confirm(summary,'更新标准集？','确认更新') || !current()) return false
    center.value=await request<Center>(qualityPath+'/sample',body,'POST',controller.signal)
    if (current()) ElMessage.success('样本已更新')
    return undefined
  })
}
function acknowledge(run:Run) {
  if (!unhandled(run)) return
  void change(async()=>{
    const note=await reason('记录本次预警的处理意见。确认后本次评测仍不可发布。','确认预警 #'+run.id,'记录处理意见')
    if (!note || !current()) return false
    center.value=await request<Center>(qualityPath+'/ack',{id:run.id,reason:note},'POST',controller.signal)
    return run.id
  })
}
function publish(run:Run) {
  if (!center.value || publicationBlock(run,props.config.version,center.value.dataset.digest)) return
  void change(async()=>{
    if (!await confirm('将按评测 #'+run.id+' 保存的草案发布全部更改。'+run.changes.join('。'),
      '确认发布本次升级？','发布配置') || !current()) return false
    const next=await request<Config>(qualityPath+'/publish',{id:run.id,version:run.version},'POST',controller.signal)
    if (current()) { emit('saved',next); ElMessage.success('已发布配置 V'+next.version) }
    return run.id
  })
}
function rollback(v:Version) {
  if (!v.available || v.version>=props.config.version) return
  const body={version:props.config.version,target:v.version}
  void change(async()=>{
    const note=await reason('恢复该版本的供应商、型号和场景开关，保留当前月预算，并生成一个新版本。'+v.models,
      '回退至 V'+v.version+'？','确认回退',160-('回退至 V'+v.version+' · ').length)
    if (!note || !current()) return false
    const next=await request<Config>(qualityPath+'/rollback',{...body,reason:note},'POST',controller.signal)
    if (current()) { emit('saved',next); ElMessage.success('回退完成，当前配置 V'+next.version) }
    return undefined
  })
}
defineExpose({busy,refresh})
void refresh()
onScopeDispose(()=>{clearTimeout(timer); guard.cancel(); controller.abort()})
</script>

<template>
  <div id="quality-center">
    <p v-if="error" role="alert" class="panel notice">{{ error }} <button class="action-link" @click="refresh()">刷新数据</button></p>
    <p v-else-if="!center" role="status">正在读取标准集和评测记录…</p>
    <template v-if="center">
      <header class="panel head">
        <div>
          <h2><FlaskConical :size="20"/>{{ config.companyManaged?'校内纠错样本':'审核质量评测' }}</h2>
          <small>配置 V{{ config.version }}　标准集 {{ digestText(center.dataset.digest) }} · {{ samples.filter(enabled).length }} 份生效</small>
        </div>
        <div v-if="!config.companyManaged" class="switch">
          <button v-for="(title,key) in tabs" :id="'quality-'+key" :key="key" :aria-pressed="key===tab" :disabled="busy"
            @click="tab=key">{{ title }}<b v-if="key==='samples' && waiting">{{ waiting }}</b></button>
        </div>
      </header>
      <div v-if="alerts.length" class="panel notice" role="status" id="quality-warning">
        <CircleAlert :size="18"/><b>{{ alerts.length }} 项质量预警待处理</b>
        <button v-for="row in alerts" :key="row.id" :disabled="blocked" @click="openRun(row.id)">查看 #{{ row.id }}</button>
      </div>
      <QualitySamples v-if="tab==='samples'" :samples="samples" :busy="blocked" @change="edit" />
      <section v-else-if="tab==='versions'" class="panel">
        <div class="panel-title"><h2><History/>已发布版本</h2><small>回退会生成新版本，保留现有月预算。</small></div>
        <article v-for="v in center.versions" :key="v.version" class="version">
          <div><h3>V{{ v.version }} · {{ v.actor }}　<small>{{ localTime(v.createdAt) }}</small></h3>
            <p>{{ v.reason }}</p><small>{{ v.models }}</small></div>
          <b v-if="config.version===v.version">使用中</b>
          <ElButton v-else-if="v.available" :data-rollback="v.version" :disabled="blocked || !!activeRun" @click="rollback(v)">回退至此版</ElButton>
          <small v-else>不可回退</small>
        </article>
        <p v-if="!center.versions.length" class="empty">还没有可回退的配置版本。</p>
      </section>
      <template v-else>
        <section class="panel">
          <form class="tools" @submit.prevent="compare">
            <label>候选供应商<select id="quality-slot" v-model="slot" :disabled="!providers.length">
              <option v-for="p in providers" :key="p.slot" :value="p.slot">{{ p.name }}</option>
            </select></label>
            <label>候选型号<select id="quality-model" v-model="model" :disabled="!providers.length">
              <option v-for="m in models" :key="m" :value="m">{{ m }}</option>
            </select></label>
            <label>评测场景<select id="quality-run-scene" v-model="chosen">
              <option value="all">全部可对比场景</option>
              <option v-for="s in available" :key="s" :value="s">{{ sceneLabels[s] }}</option>
            </select></label>
            <ElButton type="primary" id="quality-start" native-type="submit" :disabled="!start">开始对比</ElButton>
          </form>
          <div class="context">
            <span v-if="activeRun">评测 #{{ activeRun.id }} 正在后台执行。<button class="action-link" @click="openRun(activeRun.id)">查看进度</button></span>
            <span v-else-if="!config.enabled || !providers.length">请先启用服务端模型，并在供应商与路由中配置连接。</span>
            <span v-else-if="stopped">当前预算已停用或用尽，无法发起评测。</span>
            <span v-else-if="!quantity">没有可对比的场景，请选择与已启用场景不同的供应商或型号。</span>
            <span v-else>{{ quantity }} 份样本 · 对比已启用场景的现用模型，跳过相同型号与连接。更换业务模型时自动评测。</span>
            <span>本月已用 {{ money(config.spent) }} · {{ budgetState(config).label }}</span>
          </div>
        </section>
        <section v-if="center.runs.length" class="pick">
          <label>评测记录<select :value="detail?.id" id="quality-history" :disabled="blocked"
            @change="openRun(Number(($event.target as HTMLSelectElement).value))">
            <option v-for="r in center.runs" :key="r.id" :value="r.id" :data-run-id="r.id">
              #{{ r.id }}　{{ r.upgrade?'升级回归':'模型对比' }} · {{ runLabels[r.state] }} · {{ localTime(r.createdAt) }}
            </option>
          </select></label>
          <button v-if="detail && detail.id!==center.runs[0].id" class="text-link" @click="openRun(center.runs[0].id)">查看最新 <ArrowRight :size="14"/></button>
        </section>
        <QualityReport v-if="detail" :key="detail.id" :run="detail" :digest="center.dataset.digest" :version="config.version"
          :superseded="center.runs.some(r=>r.id>detail!.id && r.version===detail!.version)"
          :busy="blocked" @ack="acknowledge(detail)" @publish="publish(detail)"/>
        <div v-else-if="!reading" class="panel empty">
          <h3>暂无评测记录</h3><p>确认标准答案后，在相同样本上比较两款模型的准确率、漏报率、误报率和成本。</p>
          <button class="action-link" @click="tab='samples'">查看标准测试集</button>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
@import './agent.css';
#quality-center { display:grid; grid-template-columns:minmax(0,1fr); gap:14px }
.head,.version,.pick,.notice,.context { display:flex; justify-content:space-between; gap:12px; align-items:center; flex-wrap:wrap }
.head { color:#144840; background:linear-gradient(108deg,#e2f5ef,#fbfefd 80%); padding:18px 22px }
.head small { display:block; margin-top:7px; color:#416960 }
.switch { display:flex; background:#e9f1ef; padding:4px; border-radius:10px }
.switch button { padding:8px 15px; color:#496067; border-radius:7px }
.switch button[aria-pressed=true] { color:var(--teal); font-weight:600; background:white; box-shadow:0 1px 4px #0b544918 }
.switch b { background:#c05c27; color:#fff; font-size:11px; padding:2px 6px; border-radius:10px; margin-left:4px }
.notice { justify-content:flex-start; background:#fff5e9; color:#994515; font-size:13px; padding:13px 20px; border-color:#f7dcc1 }
.notice button { text-decoration:underline; text-underline-offset:3px }
.version { padding:16px 22px }
.version + .version { border-top:1px solid var(--line) }
.version div { min-width:0; flex:1 1 60%; overflow-wrap:anywhere }
.version p { padding:5px 0; color:#30525a }
.version b { color:var(--teal) }
.tools,.context,.pick { font-size:13px; color:#4b656b }
.tools { padding-bottom:10px; gap:12px 18px }
select { font:inherit; color:#1d4447; height:36px; padding:6px 9px }
.tools select { width:174px }
.tools .el-button { margin-left:auto }
.context { padding:0 22px 16px; line-height:1.65 }
.pick label { display:flex; gap:10px; align-items:center; flex-wrap:wrap; min-width:0 }
.empty p { margin:10px auto }
@media(max-width:720px) {
  .head,.tools,.version { padding:14px }
  .switch { flex-wrap:wrap }
  .switch button { padding:7px; font-size:13px }
  .tools label { display:grid; flex:1 1 45%; min-width:0; gap:6px }
  .tools select { width:100% }
  .context { padding:0 14px 14px }
}
</style>
