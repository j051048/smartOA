<script setup lang="ts">
import FieldGuide from './FieldGuide.vue'
import { computed, nextTick, onScopeDispose, reactive, ref, shallowRef } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { travelDays, type TravelAction, type TravelApply, type TravelBoard, type TravelDetail, type TravelPolicy } from '../../shared/travel'
import { actionLabel, amount, application, checkApplication, checkMoney, dangerActions, dueAmount, maxAdvance, policyInput, policyValues, yuan } from './travel'
import { checkUpload } from './claim-drafts'
import { ApiError, errorText, request } from './api'
import { createReadGuard } from './scoped-read'
import BudgetTrial from './BudgetTrial.vue'
import TravelExpenseEditor from './TravelExpenseEditor.vue'
import TravelSummary from './TravelSummary.vue'

const props=defineProps<{board?:TravelBoard}>()
const emit=defineEmits<{claim:[id:number];changed:[]}>()
const guard=createReadGuard()
const open=ref(false),busy=ref(false),saving=ref(false),dirty=ref(false),stale=ref(false)
const error=ref(''),progress=ref(''),requestId=ref(''),currentId=ref(0)
const section=ref<HTMLElement>()
const policy=shallowRef<TravelPolicy>({version:0,lodgingCents:0,mealCents:0,localCents:0,maxDays:0,advancePercent:0,note:''})
const p=reactive(policyInput(policy.value))
const a=reactive(application(''))
const budget=ref<InstanceType<typeof BudgetTrial>>()
const editor=ref<InstanceType<typeof TravelExpenseEditor>>()
const item=shallowRef<TravelDetail>()
const mode=ref<'apply'|'policy'|TravelAction>()
const today=computed(()=>props.board?.today??'')
const actionFields=()=>({cashierId:0,date:today.value,reference:'',sum:'',note:'',expenseAccount:'',advanceAccount:'',bankAccount:''})
const f=reactive(actionFields())
const file=shallowRef<File>(), fileError=ref('')
const uploads=new Map<File,number>()
const money=computed(()=>item.value && mode.value && mode.value!=='apply' && mode.value!=='policy'?dueAmount(item.value,mode.value):0)
const chooseCashier=computed(()=>mode.value==='approve'&&item.value?.state==='finance')
const negative=computed(()=>mode.value&&mode.value!=='apply'&&mode.value!=='policy'&&dangerActions.includes(mode.value))
const actions=computed(()=>(item.value?.actions??[]).slice().sort((a,b)=>Number(dangerActions.includes(a))-Number(dangerActions.includes(b))))
const label=computed(()=>mode.value==='policy'?'出差标准配置':mode.value==='apply'?'新建差旅申请':
  mode.value==='claim'&&item.value?.state==='returned'?'补正差旅报销':mode.value?actionLabel[mode.value]:'差旅详情')
const hints:Partial<Record<TravelAction,string>>={
  cancel:'请确认借款尚未支付。撤销后释放预占，不能继续报销。',
  cancelTrip:'取消出差后需全额归还已付借款，请确认不再提交此行程的报销。',
  reject:'退回后释放预占经费，申请人如仍需出行须重新申请。',
  confirmRefund:'请对照学校银行入账流水核实金额和回单，确认后转会计入账。',
  denyRefund:'请说明还款流水或原件需要补正的地方，由申请人重新登记。',
  post:'请核对银行收支、借款抵扣及报销额，按学校实际科目填写。确认后生成会计分录。',
}
const newPolicy=computed(()=>policyValues(p,policy.value.version))
const validation=computed(()=>{
  if(!mode.value)return ''
  if(stale.value)return '记录已更新，请退出本次填写并刷新后重试。'
  if(mode.value==='policy')return typeof newPolicy.value==='string'?newPolicy.value:''
  if(mode.value==='apply'){
    const issue=checkApplication(a,policy.value,today.value)
    if(issue)return issue
    if(!budget.value?.data?.version||!budget.value.project||budget.value.busy)return '请选择已发布的年度经费项目。'
    return amount(a.total)!>budget.value.project.balance.availableCents?'该项目余额不足。':''
  }
  if(!item.value)return '请重新读取差旅单。'
  if(chooseCashier.value&&!f.cashierId)return '请指定另一名财务担任出纳。'
  if(mode.value==='claim'&&(!editor.value||editor.value.validation))return editor.value?.validation||'请填写实际行程。'
  if(money.value){
    const issue=checkMoney(f,money.value,today.value)
    if(issue)return issue
    if(!file.value)return fileError.value||'请上传该笔交易的银行回单。'
  }
  if(mode.value==='post'){
    if(!f.date||f.date>today.value||item.value.money.some(m=>m.date>f.date))return '入账日期不得早于收付款日期或晚于今天。'
    const accounts=[f.expenseAccount,f.bankAccount,f.advanceAccount].map(s=>s.trim())
    if(!accounts.every(Boolean)||new Set(accounts.map(code=>code.toLowerCase())).size!==3)return '请填写三个不同的会计科目。'
  }
  return f.note.trim()?'':'请填写办理说明。'
})
function clear(){
  mode.value=undefined;dirty.value=stale.value=false
  error.value=fileError.value=progress.value=''
  uploads.clear();file.value=undefined
  Object.assign(f,actionFields())
}
async function canLeave(){
  if(saving.value)return false
  if(!open.value||!mode.value||!dirty.value)return true
  return !!await ElMessageBox.confirm('已填写的内容尚未提交，确认放弃吗？','离开当前操作',{
    confirmButtonText:'放弃修改',cancelButtonText:'继续填写',
  }).catch(()=>false)
}
function scroll(){void nextTick(()=>section.value?.scrollIntoView({block:'start'}))}
async function close(done?:()=>void){
  if(!await canLeave())return
  guard.cancel()
  if(done)done()
  else open.value=false
}
function closed(){
  if(open.value)return
  clear();item.value=undefined;busy.value=false
}
async function read(id:number){
  const ticket=guard.begin()
  currentId.value=id
  busy.value=true;error.value=''
  try{
    const data=await request<TravelDetail>('travels/'+id,undefined,undefined,ticket.signal)
    if(guard.accepts(ticket)&&data.id===id)item.value=data
  }catch(e){
    if(guard.accepts(ticket)){item.value=undefined;error.value=errorText(e)}
  }finally{if(guard.accepts(ticket))busy.value=false}
}
async function show(target:number|'policy'|'apply'){
  clear();item.value=undefined;currentId.value=0;open.value=true
  if(typeof target==='number')return read(target)
  if(!props.board){error.value='请刷新差旅列表。';return}
  policy.value=props.board.policy
  mode.value=target
  Object.assign(p,policyInput(policy.value))
  Object.assign(a,application(today.value))
  requestId.value=crypto.randomUUID()
}
defineExpose({open,canLeave,show})
onScopeDispose(guard.cancel)
function act(action:TravelAction){
  if(!item.value?.actions.includes(action)||busy.value||saving.value)return
  clear();mode.value=action
  scroll()
}
async function back(){
  if(!await canLeave())return
  const reload=stale.value
  clear()
  if(!item.value){open.value=false;return}
  if(reload)await read(item.value.id)
  scroll()
}
function pick(event:Event){
  const input=event.target as HTMLInputElement
  file.value=input.files?.[0]
  fileError.value=file.value?checkUpload([file.value],0):''
  if(fileError.value){file.value=undefined;input.value=''}
}
async function upload(file:File){
  if(!uploads.has(file)){
    progress.value='上传 '+file.name
    const data=new FormData()
    data.append('file',file)
    const result=await request<{id:number}>('attachments',data)
    if(!result.id)throw Error()
    uploads.set(file,result.id)
  }
  return uploads.get(file)!
}
async function save(){
  const action=mode.value
  if(!action||saving.value||validation.value)return
  error.value='';saving.value=true
  try{
    if(action==='policy'){
      const values=newPolicy.value
      if(typeof values==='string')return
      await request<TravelPolicy>('travels/policy',values)
      ElMessage.success('新标准已发布，已提交行程沿用原标准。')
      emit('changed');open.value=false;return
    }
    let result:TravelDetail
    if(action==='apply'){
      const data=budget.value!.data!
      const body:TravelApply={requestId:requestId.value,policyVersion:policy.value.version,
        budgetYear:data.year,budgetVersion:data.version,projectCode:a.projectCode,origin:a.origin.trim(),
        destination:a.destination.trim(),start:a.start,end:a.end,reason:a.reason.trim(),amountCents:amount(a.total)!,advanceCents:amount(a.advance)!}
      result=await request<TravelDetail>('travels',body)
    }else{
      const travel=item.value!
      const body:Record<string,unknown>={action,version:travel.version,note:f.note.trim()}
      if(chooseCashier.value)body.cashierId=f.cashierId
      if(action==='claim')Object.assign(body,await editor.value!.payload(upload))
      if(money.value)Object.assign(body,{amountCents:amount(f.sum),date:f.date,reference:f.reference.trim(),uploadId:await upload(file.value!)})
      if(action==='post')Object.assign(body,{date:f.date,expenseAccount:f.expenseAccount.trim(),advanceAccount:f.advanceAccount.trim(),bankAccount:f.bankAccount.trim()})
      progress.value='正在提交'
      result=await request<TravelDetail>('travels/'+travel.id+'/actions',body)
      if(result.id!==travel.id)throw Error()
    }
    ElMessage.success(action==='apply'?'差旅申请已提交并预占经费':action==='claim'?'已进入报账审批':'办理成功')
    clear();item.value=result;currentId.value=result.id
    emit('changed');scroll()
  }catch(e){
    error.value=errorText(e)
    if(e instanceof ApiError&&[403,404,409].includes(e.status)){
      stale.value=e.status!==409||/标准|版本|刷新|更新|变更/.test(e.message)
      if(e.status!==409)item.value=undefined
      emit('changed')
    }
  }finally{saving.value=false;progress.value=''}
}
</script>

<template>
  <ElDrawer v-model="open" :title="label" size="min(740px,100%)" :close-on-click-modal="false" destroy-on-close
    :before-close="close" :show-close="!saving" @closed="closed">
    <div class="travel-body" ref="section">
      <p class="hint" v-if="busy">正在读取差旅单…</p>
      <TravelSummary v-if="item" :item="item" :editing="!!mode" :today="today" @refresh="read(item.id)" @claim="emit('claim',$event)"/>
      <form v-if="mode" :id="mode==='policy'?'travel-policy-form':'travel-form'" @submit.prevent="save" @input="dirty=true" @change="dirty=true">
        <fieldset :disabled="saving||stale">
          <template v-if="mode==='policy'">
            <h3>{{policy.version?'当前第 '+policy.version+' 版':'首次发布'}} · 单人费用上限</h3>
            <p class="hint">新申请采用新标准，已提交的行程继续使用原版。按自然日计算，住宿按晚计算。填 0 表示该项不予报销。</p>
            <div class="triple">
              <label>住宿（元 / 晚）<input id="travel-policy-lodging" v-model="p.lodging" inputmode="decimal"/></label>
              <label>伙食（元 / 天）<input id="travel-policy-meal" v-model="p.meal" inputmode="decimal"/></label>
              <label>市内交通（元 / 天）<input id="travel-policy-local" v-model="p.local" inputmode="decimal"/></label>
            </div>
            <div class="pair">
              <label>最长出差天数<input id="travel-policy-days" v-model="p.maxDays" inputmode="numeric" placeholder="1 至 365"/></label>
              <label>最高预借比例（%）<input id="travel-policy-percent" v-model="p.percent" inputmode="numeric" placeholder="0 至 100"/></label>
            </div>
            <label>发布说明<textarea id="travel-policy-note" v-model="p.note" rows="3" maxlength="500" placeholder="注明标准依据和调整原因"/></label>
            <p class="hint" v-if="policy.version">上次说明 · {{policy.note}}</p>
          </template>
          <template v-else-if="mode==='apply'">
          <FieldGuide :fields="[['travel-origin','出发地',a.origin], ['travel-destination','目的地',a.destination], ['travel-start','出发日期',a.start], ['travel-end','返程日期',a.end], ['travel-reason','事由',a.reason], ['travel-total','预计总额',a.total]]"
            hint="先填行程，再核对预计总额和预借金额。" />
            <div class="pair">
              <label>出发地<input id="travel-origin" v-model="a.origin" maxlength="80" placeholder="如 厦门"/></label>
              <label>目的地<input id="travel-destination" v-model="a.destination" maxlength="80" placeholder="如 福州"/></label>
              <label>出发日期<input id="travel-start" type="date" :min="today" v-model="a.start" @change="a.start>a.end&&(a.end=a.start)"/></label>
              <label>返程日期<input id="travel-end" type="date" :min="a.start" v-model="a.end"/></label>
            </div>
            <p class="hint">第 {{policy.version}} 版 · 最长 {{policy.maxDays}} 天
              <template v-if="a.start&&a.end&&a.end>=a.start"> · 本次 {{travelDays(a.start,a.end)}} 天 {{travelDays(a.start,a.end)-1}} 晚</template>
            </p>
            <label>出差事由<textarea id="travel-reason" v-model="a.reason" rows="3" maxlength="500" placeholder="说明公务安排及出差目的"/></label>
            <div class="pair">
              <label>预计费用总额（元）<input id="travel-total" inputmode="decimal" v-model="a.total" placeholder="含交通、住宿和伙食"/></label>
              <label>预借款（元）<input id="travel-advance" inputmode="decimal" v-model="a.advance" placeholder="无借款填 0"/></label>
            </div>
            <p class="hint">借款比例上限 {{policy.advancePercent}}% · 最多可借 {{yuan(maxAdvance(amount(a.total)??0,policy))}}</p>
            <BudgetTrial ref="budget" v-model="a.projectCode" :amount="amount(a.total)" :disabled="saving" travel/>
          </template>
          <template v-else-if="item">
            <p class="hint" v-if="hints[mode]">{{hints[mode]}}</p>
            <template v-if="chooseCashier">
              <label>指定出纳<select id="travel-cashier" v-model="f.cashierId">
                <option :value="0">请选择出纳</option><option v-for="c in item.cashiers" :key="c.id" :value="c.id">{{c.name}}</option>
              </select></label>
              <p class="warn" v-if="!item.cashiers.length">暂无符合条件的独立出纳，请联系管理员配置其他财务人员。</p>
              <p v-else class="hint">{{item.advanceCents?'通过后提交校领导审批借款。':'本次无借款，返程后可直接报销。'}}</p>
            </template>
            <TravelExpenseEditor ref="editor" v-if="mode==='claim'" :item="item"/>
            <template v-if="money">
          <FieldGuide :fields="[['travel-money-date','交易日期',f.date], ['travel-money-amount','实付金额',f.sum]]"
            hint="请与银行回单逐笔核对，不会自动转账。" />
              <div class="notice">{{mode==='returnMoney'?'应归还':'待支付'}} {{yuan(money)}} · 请先完成线下交易，系统仅登记实付结果。</div>
              <div class="pair">
                <label>实际交易日期<input v-model="f.date" id="travel-money-date" type="date" :max="today"/></label>
                <label>实际交易金额（元）<input v-model="f.sum" id="travel-money-amount" inputmode="decimal" placeholder="请按银行回单独立录入"/></label>
              </div>
              <label>银行流水号<input id="travel-reference" v-model="f.reference" maxlength="64"/></label>
              <label>银行回单 · 单份最多 5 MB<input id="travel-receipt" type="file" accept=".pdf,.jpg,.jpeg,.png" @change="pick"/></label>
              <p class="error" v-if="fileError">{{fileError}}</p>
            </template>
            <template v-if="mode==='post'">
              <div class="pair">
                <label>入账日期<input id="travel-post-date" v-model="f.date" type="date" :max="today"/></label>
                <label>费用科目<input id="travel-expense-account" v-model="f.expenseAccount" maxlength="40" placeholder="如 差旅费"/></label>
                <label>银行科目<input id="travel-bank-account" v-model="f.bankAccount" maxlength="40" placeholder="如 银行存款"/></label>
                <label>借款往来科目<input id="travel-advance-account" v-model="f.advanceAccount" maxlength="40" placeholder="如 其他应收款"/></label>
              </div>
            </template>
            <label>{{mode==='claim'?'报销或补正说明':'办理说明'}}<textarea id="travel-note" v-model="f.note" rows="3" maxlength="500" placeholder="填写办理依据或需要说明的事项"/></label>
          </template>
        </fieldset>
      </form>
    </div>
    <template #footer>
      <div class="footer">
        <p v-if="error" role="alert" class="error">{{error}}</p>
        <p v-if="!error&&validation" class="hint" aria-live="polite">{{validation}}</p>
        <p class="hint" v-if="saving">{{progress||'正在提交…'}}</p>
        <div class="buttons" v-if="mode">
          <ElButton :disabled="saving" @click="back">{{item?'返回详情':'取消'}}</ElButton>
          <ElButton id="travel-submit" :disabled="!!validation" :type="negative?'danger':'primary'" :loading="saving" @click="save">
            {{mode==='policy'?'发布标准':mode==='apply'?'提交申请':label}}
          </ElButton>
        </div>
        <div class="buttons" v-else>
          <ElButton v-if="!item&&currentId" :disabled="busy" @click="read(currentId)">重新读取</ElButton>
          <ElButton v-if="!actions.length" @click="close()">关闭</ElButton>
          <ElButton v-for="action in actions" :key="action" :id="'travel-'+action" :disabled="busy"
            :type="dangerActions.includes(action)?'default':'primary'" @click="act(action)">
            {{action==='claim'&&item?.state==='returned'?'补正重提':actionLabel[action]}}
          </ElButton>
        </div>
      </div>
    </template>
  </ElDrawer>
</template>

<style scoped>
.travel-body,fieldset{display:grid;gap:16px;min-width:0;overflow-wrap:anywhere;color:var(--ink)}
fieldset{padding:0;margin:0;border:0}
.travel-body :deep(.inline),.buttons{display:flex;flex-wrap:wrap;align-items:center;gap:12px}
.buttons{justify-content:flex-end}.buttons :deep(.el-button){margin:0}
.travel-body :deep(.pair),.travel-body :deep(.triple),.travel-body :deep(.figures){display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.travel-body :deep(.triple),.travel-body :deep(.figures){grid-template-columns:repeat(3,minmax(0,1fr))}
.travel-body :deep(.figures div),.notice{padding:12px;background:#f4faf8;border-radius:10px;font-size:13px;color:#466e68}
.travel-body :deep(.figures b){display:block;color:#0e4942;margin-top:6px;font-size:17px;font-variant-numeric:tabular-nums}
.travel-body :deep(label){display:grid;gap:7px;font-size:13px;min-width:0;font-weight:600}
.travel-body :deep(input),.travel-body :deep(select),.travel-body :deep(textarea){min-width:0;width:100%;padding:9px 10px;border:1px solid #c9dbda;border-radius:8px;color:var(--ink);background:white;font:inherit;font-weight:400;resize:vertical;outline-offset:2px}
.travel-body :deep(input[readonly]){background:#edf3f4}
.travel-body :deep(.text-link){display:inline-flex;align-items:center;gap:6px}
.travel-body :deep(h3){font-size:16px}
.travel-body :deep(.hint),.travel-body :deep(small),.footer p{color:#5d7475;font-size:13px;line-height:1.6;font-weight:400}
.travel-body :deep(.warn){color:#a65508;font-size:13px}
.footer{display:grid;gap:10px}
.footer p{text-align:left;overflow-wrap:anywhere}
.footer .error{color:#b82e1b}
@media(max-width:560px){.travel-body :deep(.pair),.travel-body :deep(.triple){grid-template-columns:1fr}.travel-body :deep(.figures){gap:5px}.travel-body :deep(.figures div){padding:8px;font-size:12px}.travel-body :deep(.figures b){font-size:14px}}
</style>
