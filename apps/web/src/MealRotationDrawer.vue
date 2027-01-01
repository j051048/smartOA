<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElButton,ElDrawer,ElMessage,ElMessageBox } from 'element-plus'
import { ArrowUp, X } from '@lucide/vue'
import { mealNames, mealPostNames, type MealBoard,type MealRotation,type MealRotationResult } from '../../shared/meals'
import { ApiError, errorText,request } from './api'
import { eligible } from './meal-ui'
import { rotationDates,rotationIssue } from './meal-ledger'
import { shiftDay, weekdays } from './schedule'
import MealPersonSelect from './MealPersonSelect.vue'

const props=defineProps<{board:MealBoard}>()
const emit=defineEmits<{ changed:[hall:number,day:string] }>()
const form=ref<MealRotation>()
const open=ref(false),saving=ref(false),error=ref('')
const halls=computed(()=>props.board.halls.filter(h=>h.canPlan))
const selected=ref({leader:0,teacher:0})
const posts=['leader','teacher'] as const
type Post=typeof posts[number]
const people=computed(()=>new Map(props.board.people.map(p=>[p.id,p])))
const available=computed(()=>{
  const used=new Set([...form.value?.leaderIds??[],...form.value?.teacherIds??[]])
  const free=props.board.people.filter(p=>!used.has(p.id))
  return {leader:free.filter(p=>eligible(p,'leader')),teacher:free.filter(p=>eligible(p,'teacher'))}
})
const issue=computed(()=>form.value && rotationIssue(props.board,form.value))
const dates=computed(()=>form.value?rotationDates(form.value):[])
const expected=computed(()=>dates.value.length*(form.value?.meals.length??0))
const maxDay=computed(()=>shiftDay(props.board.today,365))
const maxEnd=computed(()=>{
  const start=form.value?.start
  return start && start<=shiftDay(maxDay.value,-30) ? shiftDay(start,30) : maxDay.value
})
function create(hall:number,day:string) {
  const start=day>=props.board.today && day<=maxDay.value ? day : props.board.today
  form.value={requestId:crypto.randomUUID(),hallId:halls.value.find(h=>h.id===hall)?.id ?? halls.value[0]?.id,
    start,end:shiftDay(start,6)>maxDay.value?maxDay.value:shiftDay(start,6),weekdays:[1,2,3,4,5],meals:['lunch'],
    leaders:1,teachers:1,leaderIds:[],teacherIds:[]}
  error.value=''
  selected.value={leader:0,teacher:0}
  open.value=true
}
function list(post:Post){return (post==='leader'?form.value?.leaderIds:form.value?.teacherIds)??[]}
function add(post:Post){
  const id=selected.value[post]
  if(available.value[post].some(p=>p.id===id))list(post).push(id)
  selected.value={leader:0,teacher:0}
}
function move(post:Post,i:number) {
  const ids=list(post)
  if(i>0)ids.splice(i-1,2,ids[i],ids[i-1])
}
async function canLeave(){
  if(saving.value)return false
  if(!open.value)return true
  return !!await ElMessageBox.confirm('尚未发布本次轮值，是否放弃编辑？','退出轮值排班',
    {confirmButtonText:'放弃修改',cancelButtonText:'继续编辑'}).catch(()=>false)
}
async function close(){if(await canLeave())open.value=false}
async function save(){
  const plan=form.value
  if(!plan || issue.value || saving.value)return
  saving.value=true
  error.value=''
  const vacancies=plan.leaderIds.length<plan.leaders || plan.teacherIds.length<plan.teachers
  const confirmed=await ElMessageBox.confirm('本次选中 '+expected.value+' 个餐次。若与已发布餐次重叠，整批不生效。'+
    (vacancies?'名单人数不足，未排齐的岗位会列入缺岗检查。':'')+'已排人员将收到通知。','确认发布轮值',
    {confirmButtonText:'确认发布',cancelButtonText:'返回检查'}).catch(()=>false)
  try{
    if(!confirmed)return
    const saved=await request<MealRotationResult>('meals/rotation',plan)
    ElMessage.success('已发布 '+saved.services+' 餐，新增 '+saved.created+' 班，尚缺 '+saved.vacancies+' 人次')
    open.value=false
    emit('changed',plan.hallId,dates.value[0])
  }catch(e){
    error.value=errorText(e)
    if(e instanceof ApiError && [400,409].includes(e.status)) plan.requestId=crypto.randomUUID()
  }finally{saving.value=false}
}
defineExpose({create,canLeave,busy:computed(()=>open.value || saving.value)})
</script>

<template>
  <ElDrawer v-model="open" size="min(580px,100%)" title="发布开餐与轮值" destroy-on-close
    :before-close="close" :show-close="!saving" :close-on-press-escape="!saving" :close-on-click-modal="false">
    <div v-if="form" class="meal-body">
      <p class="facts">先确定实际开餐日和每餐所需岗位。可只发布开餐安排，之后在「缺岗检查」中逐班补排。</p>
      <fieldset class="editor" :disabled="saving" @input="error=''">
        <label>食堂<select id="rotation-hall" v-model="form.hallId">
          <option v-for="h in halls" :value="h.id" :key="h.id">{{h.name}}</option>
        </select></label>
        <div class="pair">
          <label>开始日期<input id="rotation-start" type="date" v-model="form.start" :min="board.today" :max="maxDay"/></label>
          <label>结束日期<input id="rotation-end" type="date" v-model="form.end" :min="form.start" :max="maxEnd"/></label>
        </div>
        <div class="choices">开餐日
          <label v-for="(w,i) in weekdays" :key="w"><input type="checkbox" v-model="form.weekdays" :value="i+1"/>周{{w}}</label>
        </div>
        <div class="choices">餐次
          <label v-for="(title,key) in mealNames" :key="key"><input type="checkbox" v-model="form.meals" :value="key"/>{{title}}</label>
        </div>
        <div class="pair">
          <label>每餐学校负责人（人）<input id="rotation-leaders" type="number" v-model.number="form.leaders" min="1" max="5"/></label>
          <label>每餐轮值教师（人）<input id="rotation-teachers" type="number" v-model.number="form.teachers" min="0" max="5"/></label>
        </div>
        <p class="muted">依名单顺序循环安排，自动跳过同餐已有班次、已批请假或出差冲突。每人仅加入一份名单。开餐要求只对新发布的餐次生效。</p>
        <section class="candidates" v-for="post in posts" :key="post">
          <div class="choose">
            <MealPersonSelect :id="'rotation-'+post" v-model="selected[post]" :label="mealPostNames[post]+'名单'" :people="available[post]"/>
            <ElButton :id="'add-'+post" :disabled="saving || !selected[post] || list(post).length>=100" @click="add(post)">加入轮值</ElButton>
          </div>
          <p v-if="!list(post).length" class="muted">{{available[post].length?'暂无候选人，缺岗可稍后补排':'暂无符合资格的可选人员'}}</p>
          <div class="candidate" v-for="(id,i) in list(post)" :key="id">
            <span>{{i+1}}. {{people.get(id)?.name}} · {{people.get(id)?.unit}}</span>
            <button v-if="i" :aria-label="'上移'+people.get(id)?.name" @click="move(post,i)"><ArrowUp :size="16"/></button>
            <button :aria-label="'移除'+people.get(id)?.name" @click="list(post).splice(i,1)"><X :size="16"/></button>
          </div>
        </section>
      </fieldset>
    </div>
    <template #footer>
      <p class="error-box" role="status" :class="{error:!!error}">{{error || issue || '已选 '+dates.length+' 个开餐日，共 '+expected+' 餐。'}}</p>
      <div class="operations"><ElButton :disabled="saving" @click="close">取消</ElButton>
        <ElButton type="primary" id="rotation-save" :loading="saving" :disabled="!!issue" @click="save">发布轮值</ElButton></div>
    </template>
  </ElDrawer>
</template>

<style scoped src="./case-history.css"></style>
<style scoped src="./meal-editor.css"></style>
<style scoped>
.choices,.choices label,.candidate,.choose { display:flex; align-items:center; gap:8px; }
.choices { flex-wrap:wrap; gap:10px; }
.choices label { display:flex; font-weight:400; gap:3px; }
.choices input { margin:0; accent-color:var(--teal); }
.candidates { display:grid; gap:10px; padding:15px; border-radius:12px; border:1px solid var(--line); min-width:0; }
.choose { align-items:flex-end; min-width:0; }
.choose :deep(.person),.candidate span { flex:1; min-width:0; }
.choose button { height:38px; }
.candidate { padding:7px 10px; border-radius:7px; background:#f0f7f5; }
.candidate button { display:flex; padding:4px; color:var(--teal); }
</style>
