<script setup lang="ts">
import ActivityTrend from './ActivityTrend.vue'
import { mealPoints } from '../../shared/activity'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { Download, RefreshCw } from '@lucide/vue'
import { mealNames, mealPostNames, type MealBoard,type MealLedger,type MealRequirement } from '../../shared/meals'
import { caseLabel } from './meal-ui'
import { coverageNote,ledgerCSV,ledgerMetrics,mealLabel,submittedTime } from './meal-ledger'
import { createReadGuard } from './scoped-read'
import { errorText,request } from './api'
import { validDate } from './schedule'
import type { MealGap } from './wechat'

const props=defineProps<{board:MealBoard;manage:boolean;root:boolean;enabled:boolean;gap?:MealGap}>()
const emit=defineEmits<{ view:[id:number];fill:[r:MealRequirement,post:'leader'|'teacher'];changed:[] }>()
const halls=computed(()=>props.board.halls.filter(h=>h.canPlan||h.canSupervise))
const selected=ref(props.gap?.hallId || halls.value[0]?.id || 0)
const hall=computed(()=>halls.value.find(h=>h.id===selected.value))
const day=ref(props.gap?.date||props.board.today)
const month=ref(day.value.slice(0,7))
const page=ref(1),all=ref(false)
const data=shallowRef<MealLedger>()
const note=computed(()=>data.value?coverageNote(data.value):'')
const guard=createReadGuard()
const saving=ref(false),failure=ref(''),loading=ref(false)
const scope=computed(()=>hall.value?.name||'我的陪餐')
const path=computed(()=>'meals/ledger?month='+month.value+(selected.value?'&hallId='+selected.value:''))
const available=computed(()=>hall.value || (!selected.value && !props.manage && !props.root))
const services=computed(()=>data.value?.requirements.filter(r=>!props.manage||all.value||r.date===day.value)??[])
const visible=computed(()=>services.value.filter(r=>r.missingLeaders||r.missingTeachers))
const gap=(r:MealRequirement)=>[r.missingLeaders?'负责人 '+r.missingLeaders:'',r.missingTeachers?'教师 '+r.missingTeachers:''].filter(Boolean).join('、')
const pages=computed(()=>Math.max(1,Math.ceil((data.value?.shifts.length??0)/15)))
watch(pages,n=>page.value=Math.min(page.value,n))
watch(day,d=>{month.value=d.slice(0,7);all.value=false})
async function read(silent=false){
  if(silent && saving.value)return
  const ticket=guard.begin()
  failure.value=''
  loading.value=true
  if(!silent)data.value=undefined
  try{
    if(!validDate(month.value+'-01')) {failure.value='请选择有效月份。';return}
    if(!available.value) {failure.value='当前食堂授权已变更，请重新选择。';return}
    const result=await request<MealLedger>(path.value,undefined,undefined,ticket.signal)
    if(!guard.accepts(ticket))return
    if(result.month!==month.value || (result.hallId??0)!==selected.value)throw Error('台账范围不符')
    data.value=result
  }catch(e){
    if(guard.accepts(ticket)){failure.value=errorText(e);data.value=undefined}
  }finally{if(guard.accepts(ticket))loading.value=false}
}
watch([path,()=>!!available.value],()=>{page.value=1;void read()},{immediate:true})
onBeforeUnmount(()=>guard.cancel())
async function act(r:MealRequirement,action:'notify'|'close'){
  if(saving.value)return
  const title=r.date+' '+scope.value+' · '+mealNames[r.meal]
  saving.value=true
  try{
    const body:{version:number;reason?:string}={version:r.version}
    if(action==='notify'){
      const ok=await ElMessageBox.confirm('通知食品安全员补排缺少的岗位。提醒后仍须完成实际排班。',title,
        {confirmButtonText:'通知补排',cancelButtonText:'取消'}).catch(()=>null)
      if(!ok)return
    }else{
      const response=await ElMessageBox.prompt('停餐后本餐不再计入应排餐次。请填写停餐原因。',title,
        {inputValidator:(s:string)=>!!s?.trim() && s.trim().length<=200 || '请填写原因，最多 200 字。',confirmButtonText:'确认停餐',cancelButtonText:'返回'}).catch(()=>null)
      if(!response)return
      body.reason=response.value.trim()
    }
    await request('meals/requirements/'+r.id+'/'+action,body)
    ElMessage.success(action==='notify'?'已通知食品安全员补排':'本餐已停餐')
    emit('changed')
  }catch(e){ElMessage.error(errorText(e))}
  finally{saving.value=false}
}
async function download(){
  if(saving.value || !data.value)return
  saving.value=true
  try{
    // Recheck current scope and permissions before exporting the complete month.
    await read()
    if(!data.value || failure.value)return
    const link=document.createElement('a')
    link.href=URL.createObjectURL(new Blob([ledgerCSV(data.value,scope.value)],{type:'text/csv;charset=utf-8'}))
    link.download='陪餐履职台账-'+month.value+'-'+scope.value.replace(/[\\/:*?"<>|]/g,'_')+'.csv'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),30000)
  } finally {saving.value=false}
}
function jump(id:number,date:string){
  selected.value=id
  day.value=date
  all.value=false
}
defineExpose({jump,sync:()=>read(true),busy:saving})
</script>

<template>
  <section id="meal-ledger" class="panel data-panel">
    <div class="panel-title">
      <h2>{{manage?'缺岗检查':'月度履职台账'}}</h2>
      <div class="filters">
        <select v-if="halls.length" v-model="selected" id="meal-scope" aria-label="台账范围" :disabled="saving">
          <option v-if="!manage && !root" :value="0">我的陪餐</option>
          <option v-for="h in halls" :value="h.id" :key="h.id">{{h.name}}</option>
        </select>
        <input v-if="manage" type="date" id="meal-day" v-model="day" aria-label="检查日期" :disabled="saving"/>
        <input v-else type="month" id="meal-month" aria-label="履职月份" v-model="month" :disabled="saving"/>
        <button v-if="manage" class="text-link" @click="all=!all">{{all?'仅看当日':'查看整月'}}</button>
        <ElButton v-else id="meal-export" type="primary" plain :disabled="saving||loading||!data" @click="download"><Download :size="15"/>导出 CSV</ElButton>
      </div>
    </div>
    <p v-if="failure" class="failure error" role="alert">{{failure}}<button class="text-link" @click="read()"><RefreshCw :size="15"/>重试</button></p>
    <template v-else-if="data">
      <template v-if="!manage">
        <div class="metrics">
          <div v-for="m in ledgerMetrics(data)" :key="m.key"><small>{{m.label}}</small>
            <strong :class="{late:m.count && ['vacancies','overdue','missed'].includes(m.key)}">{{m.count}}</strong></div>
        </div>
        <p v-if="note" class="hint late">{{note}}</p>
        <p class="month-rates">全月履职率 {{data.summary.due? (100*data.summary.submitted/data.summary.due).toFixed(1)+'%':'—'}}　异常办结率 {{data.summary.abnormal?(100*data.summary.closed/data.summary.abnormal).toFixed(1)+'%':'—'}}</p>
        <ActivityTrend v-if="data.shifts.some(row=>row.state!=='cancelled')" title="陪餐履职与整改"
          :labels="root?['履职率 %','异常']:['履职率 %','异常','已整改']" :points="mealPoints(data.shifts,data.month,!root)"
          note="按陪餐日统计，履职率为已提交除以应提交，包含补录。尚无应交记录显示横线。整改按当前结案状态计算。" />
        <details v-if="hall && services.length" class="detail"><summary>开餐与岗位明细 · {{visible.length}} 餐存在缺岗</summary>
          <p v-for="r in services" :key="r.id">{{r.date}} {{mealNames[r.meal]}}　负责人 {{r.assignedLeaders}} / {{r.leaders}}　
            教师 {{r.assignedTeachers}} / {{r.teachers}}　<span :class="{late:gap(r)}">{{gap(r)?'缺 '+gap(r):'已排齐'}}</span></p>
        </details>
        <p class="hint">已交记录含异常，整改办结单独统计。缺岗只统计已发布的开餐要求，取消的班次不计入应交。导出不含记录原文和照片。</p>
        <div class="grid-scroll">
          <table class="office-table"><thead><tr><th>日期 / 餐次</th><th>食堂</th><th>岗位 / 陪餐人</th><th>状态</th><th>换班 / 催办</th><th>整改进度</th><th>操作</th></tr></thead>
            <tbody><tr v-for="s in data.shifts.slice((page-1)*15,page*15)" :key="s.id">
              <td>{{s.date}} · {{mealNames[s.meal]}}</td><td>{{s.hall}}</td><td>{{mealPostNames[s.post]}} {{s.person}}</td>
              <td>{{mealLabel(s,data.today)}} {{s.lateSubmitted?' · 逾时交':''}}<small v-if="s.submittedAt"> · {{submittedTime(s).slice(11,16)}}</small></td><td>{{s.changes}} / {{s.reminders}}</td>
              <td>{{caseLabel(s)||'—'}}</td><td><button class="text-link" @click="emit('view',s.id)">查看</button></td></tr>
            </tbody>
          </table>
        </div>
        <div class="table-footer">共 {{data.shifts.length}} 班
          <div class="row-actions"><button :disabled="page<=1" @click="page--">上页</button>{{page}} / {{pages}}
            <button :disabled="page>=pages" @click="page++">下页</button></div>
        </div>
      </template>
      <template v-else>
        <p v-if="!services.length" class="hint">所选时段没有已发布的开餐要求。{{enabled && hall?.canPlan?'请用「轮值排班」发布开餐日和每餐岗位。':''}}零排班不代表已排齐。</p>
        <template v-else>
          <p class="hint">已排齐 {{services.length-visible.length}} / {{services.length}} 餐 · 有效在岗数 / 应排人数。已取消及存在请假、出差冲突的班次不抵岗。</p>
          <div class="service" v-for="r in services" :key="r.id" :data-requirement="r.id">
            <b>{{r.date.slice(5)}} · {{mealNames[r.meal]}}</b>
            <span>负责人 {{r.assignedLeaders}} / {{r.leaders}}　教师 {{r.assignedTeachers}} / {{r.teachers}}</span>
            <strong :class="{late:gap(r)}">{{gap(r)?'缺 '+gap(r):'已排齐'}}</strong>
            <div class="operations">
              <template v-if="enabled && hall?.canPlan && r.date>=data.today">
                <button v-if="r.missingLeaders" class="text-link" @click="emit('fill',r,'leader')">补负责人</button>
                <button v-if="r.missingTeachers" class="text-link" @click="emit('fill',r,'teacher')">补教师</button>
              </template>
              <button v-if="r.canNotify && enabled" class="text-link" :disabled="saving" @click="act(r,'notify')">通知补排</button>
              <small v-else-if="r.notified && gap(r)">已通知补排</small>
              <button v-if="r.canClose" class="text-link" :disabled="saving" @click="act(r,'close')">停餐</button>
            </div>
          </div>
        </template>
      </template>
    </template>
    <p v-else class="hint" role="status">正在读取开餐与履职数据…</p>
  </section>
</template>

<style scoped>
.panel-title,.filters,.service,.operations,.failure{display:flex;align-items:center;flex-wrap:wrap;gap:12px}
.panel-title{padding-block:12px}
.filters{padding:0}
.filters select,.filters input{height:33px}
.month-rates{margin:0 20px 12px;color:var(--teal);font-size:14px}
.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:12px;padding:20px}
.metrics div{padding:12px;border-radius:10px;background:#f4faf7}
.metrics small{font-size:13px;color:var(--muted)}
.metrics strong{display:block;font-size:23px;margin-top:5px}
strong,.text-link{color:var(--teal)}
.late{color:#b84a29}
.hint,.failure,.detail{padding:14px 22px;font-size:13px;background:#f2f9f6}
.detail{background:white}
summary{cursor:pointer;color:var(--teal);font-weight:600}
.service{padding:12px 22px;border-top:1px solid var(--line);font-size:13px;gap:22px}
.service .operations{margin-left:auto}
button:disabled{opacity:.6}
@media(max-width:700px){.metrics{padding:12px;grid-template-columns:repeat(3,1fr);gap:7px}.metrics div{padding:8px}.service,.hint{padding:12px;gap:10px}.filters{gap:7px}}
</style>
