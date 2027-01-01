<script setup lang="ts">
import FieldGuide from './FieldGuide.vue'
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { ArrowRight, X } from '@lucide/vue'
import { mealNames, mealPeriods, mealPostNames, type MealBoard, type MealDetail, type MealPlan, type MealSubmit, type Meal, type MealPost } from '../../shared/meals'
import { caseLabel, eligible, planIssue, reasonIssue, scheduledLabel } from './meal-ui'
import { ApiError, errorText, request } from './api'
import { localTime } from './office'
import { shiftDay } from './schedule'
import { createReadGuard } from './scoped-read'
import { useCasePhotos } from './case-photos'
import RepairFiles from './RepairFiles.vue'
import MealPersonSelect from './MealPersonSelect.vue'

const props = defineProps<{ board?:MealBoard;root:boolean }>()
const emit = defineEmits<{ changed:[created:boolean]; food:[id:number] }>()
const guard = createReadGuard()
const open = ref(false)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const stale = ref(false)
const progress = ref('')
const labels = { plan:'新增排班', change:'调整人员', cancel:'取消排班', remind:'发送催办', submit:'填写陪餐记录' }
const mode = ref<keyof typeof labels>()
const detail = shallowRef<MealDetail>()
const note = ref('')
const result = ref<'normal'|'abnormal'>()
const reason = ref('')
const { photos, addPhotos, uploadPhotos } = useCasePhotos()
const plan = ref<MealPlan>()
const candidates = computed(()=> (props.board?.people ?? []).filter(p=>eligible(p,plan.value?.post)))
const halls = computed(() => props.board?.halls.filter(h=>h.canPlan) ?? [])
const dirty = computed(() => !!(reason.value || note.value || result.value || photos.value.length || plan.value?.userId))
const issue = computed(() => {
  if (!props.board || !mode.value) return ''
  if (mode.value === 'plan' || mode.value === 'change') {
    if (!plan.value) return '请填写排班信息。'
    const err = planIssue(props.board,plan.value,detail.value)
    if (err) return err
  }
  if (mode.value === 'change' || mode.value === 'cancel') return reasonIssue(reason.value)
  if (mode.value === 'submit') {
    if (!result.value) return '请选择陪餐评价。'
    if (!note.value.trim()) return '请填写陪餐记录。'
  }
  return ''
})
async function canLeave() {
  if (saving.value) return false
  if (!open.value || !dirty.value || stale.value) return true
  return !!await ElMessageBox.confirm('尚有内容没有提交，是否放弃编辑？','离开陪餐安排',
    { confirmButtonText:'放弃修改',cancelButtonText:'继续编辑' }).catch(() => false)
}
function reset() {
  guard.cancel()
  loading.value = stale.value = false
  note.value = reason.value = error.value = progress.value = ''
  detail.value = mode.value = result.value = plan.value = undefined
  photos.value = []
}
async function close(done?:()=>void) {
  if (!await canLeave()) return
  guard.cancel()
  if (done) done()
  else open.value = false
}
function closed() {
  if (open.value) return
  const refresh = stale.value
  reset()
  if (refresh) emit('changed',false)
}
function create(hall:number,date:string,meal:Meal='lunch',post?:MealPost) {
  if (!props.board || !halls.value.length || open.value) return
  reset()
  const today = props.board.today
  plan.value = { requestId:crypto.randomUUID(),hallId:halls.value.find(h=>h.id === hall)?.id || halls.value[0].id,
    meal,post,date:date >= today && date <= shiftDay(today,365) ? date : today,userId:0 }
  mode.value = 'plan'
  open.value = true
}
async function show(id:number,write=false) {
  if (!await canLeave()) return
  reset()
  const ticket = guard.begin()
  open.value = loading.value = true
  try {
    const data = await request<MealDetail>('meals/'+id,undefined,undefined,ticket.signal)
    if (!guard.accepts(ticket) || data.id !== id) return
    detail.value = data
    if (write && data.canSubmit) act('submit')
  } catch (e) {
    if (guard.accepts(ticket)) { error.value = errorText(e); stale.value = true }
  } finally { if (guard.accepts(ticket)) loading.value = false }
}
function act(action:keyof typeof labels) {
  if (!detail.value || saving.value) return
  const item = detail.value
  mode.value = action
  if (action === 'change') plan.value = { hallId:item.hallId,date:item.date,meal:item.meal,post:item.post,userId:0,requestId:'' }
}
async function save() {
  const item = detail.value, action = mode.value
  if (!action || !props.board || issue.value || saving.value || stale.value) return
  saving.value = true
  error.value = ''
  try {
    let updated:MealDetail
    if (action === 'plan' && plan.value) {
      updated = await request<MealDetail>('meals',plan.value)
    } else if (item) {
      const base = { version:item.version }
      let body:object
      if (action === 'submit') {
        const uploaded = await uploadPhotos(s => {progress.value = s})
        body = { ...base,abnormal:result.value === 'abnormal',note:note.value.trim(),attachmentIds:uploaded.map(f=>f.id) } satisfies MealSubmit
        progress.value = '正在提交记录'
      } else if (action === 'remind') body = base
      else if (action === 'change') body = { ...base,userId:plan.value?.userId,reason:reason.value.trim() }
      else body = { ...base,reason:reason.value.trim() }
      updated = await request<MealDetail>('meals/'+item.id+'/'+action,body)
    } else return
    if (!open.value) return
    ElMessage.success(action === 'submit' ? updated.caseId ? '已提交并转入食安核实' : '陪餐记录已提交'
      : action === 'remind' ? '已发送催办提醒' : '陪餐安排已更新')
    reset()
    if (action === 'submit') detail.value = updated
    else open.value = false
    emit('changed',action === 'plan')
  } catch (e) {
    error.value = errorText(e)
    stale.value = e instanceof ApiError && [403,404,409].includes(e.status)
    if (e instanceof ApiError && e.status === 403) detail.value = undefined
  } finally { saving.value = false; progress.value = '' }
}
defineExpose({ show,create,canLeave,busy:computed(() => open.value || saving.value) })
onBeforeUnmount(() => { open.value = false; guard.cancel() })
</script>

<template>
  <ElDrawer v-model="open" size="min(530px,100%)" :title="mode ? labels[mode] : '陪餐详情'" destroy-on-close
    :before-close="close" :close-on-click-modal="false" :show-close="!saving" @closed="closed">
    <div class="meal-body">
      <p v-if="loading" role="status">正在读取陪餐安排…</p>
      <section v-if="detail" class="facts">
        <h3>{{ detail.hall }} · {{ mealNames[detail.meal] }}　<span class="tag">{{ scheduledLabel(detail) }}</span></h3>
        <p>{{ detail.date }}　{{ mealPeriods[detail.meal] }}　班次 #{{ detail.id }}</p>
        <p>{{ mealPostNames[detail.post] }}　{{ detail.person }}<span v-if="detail.changes"> · 换班 {{ detail.changes }} 次</span></p>
        <p v-if="detail.conflict" class="error">请假或出差与此餐次冲突，请联系排班员换班。</p>
        <p v-if="detail.reminders">已催办 {{ detail.reminders }} 次</p>
        <p v-if="detail.submittedAt">提交时间　{{ localTime(detail.submittedAt) }}</p>
      </section>
      <section v-if="detail && !mode">
        <template v-if="detail.mine && detail.note">
          <h3>我的陪餐记录</h3>
          <p class="multiline">{{ detail.note }}</p>
          <RepairFiles v-if="detail.files.length" :files="detail.files" photo-title="陪餐现场照片" />
        </template>
        <p v-else-if="detail.mine && detail.state === 'scheduled'" class="muted">请由本人在陪餐当天填写记录。</p>
        <p v-else-if="!detail.mine" class="muted">当前视图仅展示履职进度，原始陪餐记录及现场照片由陪餐人本人查看。</p>
        <button v-if="!root && detail.caseId" class="case-link" id="meal-case" @click="emit('food',detail.caseId)">
          <span>食安工单　{{ detail.caseNo }}</span><span>{{ caseLabel(detail) }}</span><ArrowRight :size="17"/>
        </button>
      </section>
      <fieldset v-if="mode && board" class="editor" :disabled="saving || stale">
        <template v-if="mode === 'plan' && plan">
          <FieldGuide :fields="[['meal-hall','食堂',plan.hallId], ['meal-date','陪餐日期',plan.date], ['meal-kind','餐次',plan.meal]]"
            hint="核对岗位和陪餐人，避免同一人重复排班。" />
          <label>食堂<select id="meal-hall" v-model="plan.hallId">
            <option v-for="h in halls" :key="h.id" :value="h.id">{{ h.name }}</option>
          </select></label>
          <label>陪餐日期<input id="meal-date" v-model="plan.date" type="date" :min="board.today" :max="shiftDay(board.today,365)" /></label>
          <label>餐次<select id="meal-kind" v-model="plan.meal">
            <option v-for="(label,k) in mealNames" :value="k" :key="k">{{ label }}　{{ mealPeriods[k] }}</option>
          </select></label>
          <label>陪餐岗位<select id="meal-post" v-model="plan.post" @change="plan.userId=0">
            <option :value="undefined">按资格自动匹配（教师优先）</option>
            <option v-for="(label,k) in mealPostNames" :value="k" :key="k">{{ label }}</option>
          </select></label>
        </template>
        <MealPersonSelect v-if="plan" id="meal-person" v-model="plan.userId" :people="candidates" :except="detail?.userId"
          :label="mode === 'change' ? '新陪餐人' : '陪餐人'" />
        <p v-if="mode === 'plan'" class="facts">陪餐当天，任务会进入本人的工作台待办。同一人同日同餐次仅可排班一次。</p>
        <p v-if="mode === 'remind'" class="facts">将提醒当前陪餐人提交本餐记录。每个班次仅可手动催办一次。</p>
        <template v-if="mode === 'change' || mode === 'cancel'">
          <label>{{ mode === 'change' ? '调整' : '取消' }}原因<textarea v-model="reason" id="meal-reason" maxlength="200" placeholder="请说明原因，最多 200 字" /></label>
          <p class="muted">确认后，原陪餐人的待办随即移除。{{ mode==='change' ? '换班保留原岗位。' : '取消后请检查是否需要补排。' }}</p>
        </template>
        <template v-if="mode === 'submit'">
          <FieldGuide :fields="[['meal-note','陪餐记录',note]]"
            hint="记录餐品、环境及用餐情况，异常会转入整改。" />
          <div class="pair" id="meal-result" role="group" aria-label="陪餐评价">
            <button :aria-pressed="result==='normal'" @click="result='normal'">总体满意</button>
            <button :aria-pressed="result==='abnormal'" @click="result='abnormal'">发现问题</button>
          </div>
          <label>陪餐记录<textarea id="meal-note" rows="4" v-model="note" maxlength="500" placeholder="请记录餐品、环境和学生用餐情况，最多 500 字" /></label>
          <div v-if="result==='normal'" class="quick">
            <button v-for="item in ['餐具清洁','秩序良好','菜品供应充足']" :key="item" :disabled="note.includes(item) || note.length+item.length+1>500"
              @click="note=note.trim() ? note.trim()+'，'+item : item">＋ {{ item }}</button>
          </div>
          <label>现场照片（选填）
            <input id="meal-photos" type="file" multiple accept=".png,.jpg,.jpeg" @change="error = addPhotos($event)" />
          </label>
          <small class="muted">最多 4 张 JPG 或 PNG，每张不超过 5 MB。请避开学生面部，提交后记录锁定。</small>
          <div class="photo" v-for="(file,i) in photos" :key="i">
            <span>{{ file.name }}</span><button :aria-label="'移除'+file.name" @click="photos=photos.filter((_,n)=>n!==i)"><X :size="16"/></button>
          </div>
          <p v-if="result === 'abnormal'" class="facts">本次记录和佐证将随食安工单交给有权人员核实。请勿上传无关的个人信息。</p>
        </template>
      </fieldset>
    </div>
    <template #footer>
      <p v-if="issue || error" role="status" class="error-box" :class="error ? 'error':'muted'">{{ error || issue }}</p>
      <div class="operations">
        <ElButton :disabled="saving" @click="close()">{{ stale ? '关闭并刷新' : '关闭' }}</ElButton>
        <ElButton v-if="mode && !stale" id="meal-save" :type="mode === 'cancel' ? 'danger' : 'primary'" :disabled="!!issue" :loading="saving" @click="save">
          {{ progress || (mode === 'submit' ? result==='abnormal' ? '提交并转食安工单' : '提交陪餐记录' : '确认' + labels[mode]) }}
        </ElButton>
        <template v-else-if="detail && !stale">
          <ElButton v-if="detail.canCancel" id="meal-cancel" type="danger" plain @click="act('cancel')">取消排班</ElButton>
          <ElButton v-if="detail.canCancel" id="meal-change" @click="act('change')">换班</ElButton>
          <ElButton v-if="detail.canRemind" id="meal-remind" type="primary" @click="act('remind')">催交记录</ElButton>
          <ElButton v-if="detail.canSubmit" id="meal-submit" type="primary" @click="act('submit')">填写陪餐记录</ElButton>
        </template>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped src="./case-history.css"></style>
<style scoped src="./meal-editor.css"></style>
<style scoped>
.case-link,.photo { display:flex; align-items:center; text-align:left; width:100%; gap:8px; background:#f1f9f6; padding:13px; border-radius:10px; color:var(--teal); }
.case-link,.multiline { margin-top:13px; }
.case-link span:first-child,.photo span { flex:1; overflow-wrap:anywhere; }
#meal-photos { padding:8px; }
#meal-result button,.quick button { border:1px solid var(--line); border-radius:9px; padding:12px; }
#meal-result [aria-pressed=true] { color:var(--teal); background:#ebfaf4; border-color:var(--teal); font-weight:600 }
#meal-result [aria-pressed=true]:last-child { color:#a54127; background:#fff1e8; border-color:#d88b57 }
.quick { display:flex; flex-wrap:wrap; gap:8px; margin-top:-9px; }
.quick button { padding:6px 9px; font-size:12px; color:var(--teal); }
.quick button:disabled { opacity:.5; }
</style>
