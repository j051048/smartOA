<script setup lang="ts">
import { computed, nextTick, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { RefreshCw, ArrowRight, X } from '@lucide/vue'
import { request, ApiError, errorText } from './api'
import { createReadGuard } from './scoped-read'
import { localTime, permissions, type User } from './office'
import { formatAmount, toCents, precheck, quantityText, type Precheck } from './reimbursement'
import { checkUpload } from './claim-drafts'
import { titles, negative, amountFor, fields, validate, materials, payload, batchRefs, purchaseStates, batchStates, invoiceStates } from './purchases'
import type { PurchaseAction, PurchaseBoard, PurchaseDetail, PurchaseApply, PurchaseFile } from '../../shared/purchases'
import BudgetTrial from './BudgetTrial.vue'
import PurchaseReview from './PurchaseReview.vue'

const props=defineProps<{user:User;board?:PurchaseBoard}>()
const emit=defineEmits<{changed:[];claim:[id:number]}>()
const access=permissions(props.user)
const guard=createReadGuard(), rules=createReadGuard()
const open=ref(false), saving=ref(false), busy=ref(false), stale=ref(false)
const issue=ref(''), progress=ref(''), loadingRules=ref(false)
const currentId=ref(0),target=ref(0),requestId=ref('')
const item=shallowRef<PurchaseDetail>(), policy=shallowRef<Precheck>()
const mode=ref<PurchaseAction|'apply'>()
const f=reactive(fields())
const budget=ref<InstanceType<typeof BudgetTrial>>()
const heading=ref<HTMLElement>()
const activeBill=computed(()=>item.value?.invoices.find(i=>i.id===target.value))
const activeBatch=computed(()=>item.value?.batches.find(b=>b.id===target.value))
const available=computed(()=>item.value?.batches.filter(b=>b.state==='accepted'&&!b.invoiceId) ?? [])
const total=computed(()=>amountFor(available.value,f.batchIds))
const rulesRows=computed(()=>policy.value && activeBill.value ? materials(policy.value,activeBill.value.batchIds.length):[])
const reviewPending=computed(()=>item.value?.contractReview?.state==='running'
  || item.value?.batches.some(b=>b.state==='pending' && b.review?.state==='running')
  || item.value?.invoices.some(i=>i.state==='pending' && i.review?.state==='running'))
const headerActions=computed(()=>item.value?.actions.filter(a=>!['accept','refuse','verify','deny','claim'].includes(a)) ?? [])
const label=computed(()=>mode.value==='apply'?'新建采购申请':mode.value==='claim'&&activeBill.value?.state==='rejected'?'补件重提':mode.value?titles[mode.value]:'采购详情')
const fileLabel=computed(()=>mode.value==='contract'?'采购合同':mode.value==='deliver'?'签收单':mode.value==='invoice'?'发票原件':'')
const tips:Partial<Record<PurchaseAction,string>>={
  approve:'批准后由经办人上传采购合同。',reject:'退回采购将释放预占额度。',cancel:'撤销后释放预占额度，此采购单不能继续办理。',
  contract:'上传后自动初筛合同，由财务核对原件和风险提示。',pass:'请核对合同主体、金额、履约条款和风险后确认。',
  return:'请说明需要修改的条款或补正材料。',deliver:'请按实际送货明细登记，签收单应和本批次一致。',
  accept:'请核对品名、数量、规格和送货凭证。通过后此批次可用于发票对账。',
  refuse:'请说明数量、质量或签收凭证的问题。',verify:'请核对发票号码、交易主体、签收批次与原件总额。',
  deny:'请说明差异。退回后原批次可重新登记发票。',close:'确认不再到货或报账后结清，释放剩余额度。',
}
const validation=computed(()=>{
  if(!mode.value) return ''
  if(stale.value) return '记录已变化，请返回后刷新。'
  if(mode.value==='apply'){
    if(!f.title.trim()||!f.supplier.trim()||!f.reason.trim()) return '请填写采购事项、供应商和事由。'
    const cents=toCents(f.amount)
    if (!cents) return '请输入有效采购金额，最多两位小数。'
    if (!budget.value?.data?.version || !budget.value.project || budget.value.busy) return '请先选择已配置的年度经费项目。'
    return cents>budget.value.project.balance.availableCents?'该项目可用余额不足。':''
  }
  return item.value ? validate(item.value,mode.value,f,props.board?.today??'',target.value,policy.value) : '请重新读取采购记录。'
})
const dirty=computed(()=>f.note.trim()||f.file||f.extras.length||f.title||f.supplier||f.reason||f.batchNo||f.batchIds.length||f.invoiceNo||f.items||f.amount)
let timer:number|undefined
const uploads=new Map<File,number>()
async function canLeave() {
  if(saving.value) return false
  if(!open.value || !mode.value || !dirty.value) return true
  return !!await ElMessageBox.confirm('已填写的内容尚未提交，确认放弃吗？','离开当前操作',{
    confirmButtonText:'放弃修改',cancelButtonText:'继续填写',
  }).catch(()=>false)
}
function reset(){
  rules.cancel()
  mode.value=undefined
  Object.assign(f,fields())
  uploads.clear()
  target.value=0
  policy.value=undefined
  loadingRules.value=stale.value=false
  issue.value=progress.value=''
}
function stop() { clearTimeout(timer);guard.cancel();rules.cancel() }
function closed(){stop();reset();item.value=undefined}
async function close(done?:()=>void){
  if(!await canLeave())return
  stop()
  if(done) done()
  else open.value=false
}
function poll(){
  clearTimeout(timer)
  if(open.value && !mode.value && reviewPending.value) timer=window.setTimeout(()=>read(true),1800)
}
async function read(silent=false){
  if(!open.value || !currentId.value || mode.value || saving.value) return
  const ticket=guard.begin()
  clearTimeout(timer)
  busy.value=!silent
  issue.value=''
  try {
    const data=await request<PurchaseDetail>('purchases/'+currentId.value,undefined,undefined,ticket.signal)
    if(!guard.accepts(ticket))return
    if(data.id!==currentId.value)throw new Error('采购编号已变化，请重新打开。')
    item.value=data; poll()
  } catch(e) {
    if (guard.accepts(ticket)){item.value=undefined;issue.value=errorText(e)}
  } finally {if(guard.accepts(ticket))busy.value=false}
}
function scroll(){void nextTick(()=>heading.value?.scrollIntoView({block:'start'}))}
async function show(id?:number,hall=0){
  if(!await canLeave())return
  stop();reset()
  open.value=true;busy.value=false
  item.value=undefined
  currentId.value=id??0
  if(id)await read()
  else if(props.board?.canApply){mode.value='apply';requestId.value=crypto.randomUUID();f.hallId=hall}
}
onScopeDispose(stop)
defineExpose({open,show,canLeave})
async function act(action:PurchaseAction,id=0){
  if(busy.value||saving.value||mode.value||!item.value?.actions.includes(action))return
  stop();reset()
  mode.value=action;target.value=id;f.date=props.board?.today??''
  scroll()
  if(action==='claim' && activeBill.value) {
    const ticket=rules.begin()
    loadingRules.value=true
    try{
      const result=await precheck({category:'procurement',amountCents:activeBill.value.amountCents})
      if(rules.accepts(ticket))policy.value=result
    } catch(e) {if(rules.accepts(ticket))issue.value=errorText(e)}
    finally{if(rules.accepts(ticket))loadingRules.value=false}
  }
}
async function back(){
  if(!await canLeave())return
  reset();await read()
}
watch(total,cents=>{
  if(mode.value==='invoice') f.amount=cents?(cents/100).toFixed(2):''
})
function choose(event:Event,code?:string){
  const input=event.target as HTMLInputElement
  const files=Array.from(input.files??[])
  input.value=''
  if (!files.length) return
  if(!code) f.file=undefined
  issue.value=checkUpload(files,code?f.extras.length:0)
  if(issue.value)return
  if(code)f.extras.push(...files.map(file=>({code,file})))
  else f.file=files[0]
}
async function upload(list:File[]){
  const ids:number[]=[]
  for(const file of list) {
    if(!uploads.has(file)){
      progress.value='上传材料 '+(ids.length+1)+' / '+list.length
      const data=new FormData()
      data.append('file',file)
      const stored=await request<PurchaseFile>('attachments',data)
      if(!stored.id)throw new Error('未获取材料编号，请重试。')
      uploads.set(file,stored.id)
    }
    ids.push(uploads.get(file)!)
  }
  return ids
}
async function save() {
  const action=mode.value
  if(!action || validation.value || saving.value || loadingRules.value)return
  saving.value=true;issue.value=''
  try {
    let result:PurchaseDetail
    if(action==='apply'){
      const data=budget.value!.data!
      const body:PurchaseApply={requestId:requestId.value,title:f.title.trim(),reason:f.reason.trim(),supplier:f.supplier.trim(),
        amountCents:toCents(f.amount)!,...(f.hallId?{hallId:f.hallId}:{}),budgetYear:data.year,budgetVersion:data.version,projectCode:f.project}
      result=await request<PurchaseDetail>('purchases',body)
    } else {
      const ids=await upload(f.file?[f.file]:f.extras.map(e=>e.file))
      const body=payload(action,item.value!.version,f,target.value,ids,policy.value?.ruleVersion)
      progress.value='正在提交'
      result=await request<PurchaseDetail>('purchases/'+item.value!.id+'/actions',body)
      if(result.id!==item.value!.id)throw new Error('采购单号不符，请刷新核对。')
    }
    ElMessage.success(action==='apply'?'已提交申请并预占项目额度':action==='claim'?'已转入报账审批':'采购进度已更新')
    reset()
    currentId.value=result.id;item.value=result
    emit('changed');scroll();poll()
  } catch(e) {
    issue.value=e instanceof ApiError ? errorText(e) : '操作失败，请刷新后核对。'
    if(e instanceof ApiError && [403,404,409].includes(e.status)){
      stale.value=e.status!==409 || /版本|刷新|已变化|已更新/.test(e.message)
      if(e.status===403||e.status===404)item.value=undefined
      emit('changed')
    }
  } finally{saving.value=false; progress.value=''}
}
</script>

<template>
  <ElDrawer v-model="open" size="min(760px,100%)" :title="label" destroy-on-close :before-close="close"
    :close-on-click-modal="false" :show-close="!saving" @closed="closed">
    <div class="purchase-body" ref="heading">
      <section v-if="item" id="purchase-detail" class="brief">
        <div class="inline">
          <strong>{{item.no}} · {{item.hall||'普通采购'}}</strong>
          <span class="tag" :class="{ amber:item.todo }">{{item.task||purchaseStates[item.state]}}</span>
          <button v-if="!mode" id="purchase-reload" class="text-link" :disabled="busy" @click="read()"><RefreshCw :size="14"/>刷新</button>
        </div>
        <h2>{{item.title}}</h2>
        <p>{{item.unit}} · {{item.person}}　{{localTime(item.createdAt)}}</p>
        <p>供应商　{{item.supplier}}</p>
        <p>{{item.budgetYear}} 年度 · {{item.projectName}}（{{item.projectCode}}）</p>
        <p v-if="item.warning" class="warn">提交时项目使用率已达预警线。</p>
        <div class="figures">
          <div>申请金额<b>{{formatAmount(item.amountCents)}}</b></div>
          <div>已验收<b>{{formatAmount(item.acceptedCents)}}</b></div>
          <div>采购预占<b>{{formatAmount(item.heldCents)}}</b></div>
          <div>报账中<b>{{formatAmount(item.claimingCents)}}</b></div>
          <div>已核销<b>{{formatAmount(item.spentCents)}}</b></div>
        </div>
      </section>
      <div v-if="busy" class="muted">正在读取采购单…</div>
      <form id="purchase-form" v-if="mode" @submit.prevent="save">
        <fieldset class="editor" :disabled="saving||stale">
          <template v-if="mode==='apply'">
            <label>采购事项<input id="purchase-title" maxlength="100" v-model="f.title" placeholder="如 第一食堂蔬菜配送" /></label>
            <label>供应商名称<input id="purchase-supplier" maxlength="120" v-model="f.supplier" placeholder="填写合同和发票上的单位全称" /></label>
            <div class="pair">
              <label>采购用途
                <select id="purchase-hall" v-model="f.hallId">
                  <option :value="0">普通采购</option>
                  <option v-for="h in board?.halls" :key="h.id" :value="h.id">{{ h.name }}</option>
                </select>
              </label>
              <label>申请金额（元）<input id="purchase-amount" v-model="f.amount" inputmode="decimal" placeholder="0.00"/></label>
            </div>
            <label>采购事由及计划<textarea id="purchase-reason" v-model="f.reason" rows="3" maxlength="500" placeholder="说明采购依据、明细与计划到货时间"/></label>
            <BudgetTrial purchase ref="budget" v-model="f.project" :amount="toCents(f.amount)" :disabled="saving"/>
            <p v-if="budget?.data && !budget.data.required" class="warn">本年度未发布预算，请联系财务配置经费项目。</p>
            <p class="muted">{{f.hallId?'由对应食堂负责人验收到货。':'由部门负责人验收到货。'}}</p>
          </template>
          <template v-else>
            <p v-if="tips[mode]" class="muted">{{tips[mode]}}</p>
            <p v-if="activeBatch && ['accept','refuse'].includes(mode)" class="context">
              批次 {{activeBatch.batchNo}} · {{activeBatch.date}} · ¥ {{formatAmount(activeBatch.amountCents)}}<br/>{{activeBatch.items}}
            </p>
            <p v-if="activeBill && ['verify','deny','claim'].includes(mode)" class="context">
              发票 {{activeBill.invoiceNo}} · ¥ {{formatAmount(activeBill.amountCents)}}<br/>
              关联批次　{{item && batchRefs(item,activeBill)}}
            </p>
            <template v-if="mode==='deliver'">
              <div class="pair">
                <label>到货批次号<input id="purchase-batch-no" maxlength="40" v-model="f.batchNo" placeholder="填写供货批次编号" /></label>
                <label>到货日期<input id="purchase-date" type="date" v-model="f.date" :max="board?.today"/></label>
              </div>
              <label>到货明细<textarea id="purchase-items" v-model="f.items" maxlength="300" placeholder="品名、规格、数量及单价"/></label>
            </template>
            <template v-if="mode==='invoice'">
              <div class="batch-checks">
                <strong>选择对账批次 · {{f.batchIds.length}} / 6</strong>
                <label v-for="b in available" :key="b.id" class="pick">
                  <input type="checkbox" :id="'purchase-check-'+b.id" :value="b.id" v-model="f.batchIds"
                    :disabled="f.batchIds.length>=6 && !f.batchIds.includes(b.id)"/>
                  <span>{{b.batchNo}} · {{b.date}}<small>{{b.items}}</small></span>
                  <strong>¥ {{formatAmount(b.amountCents)}}</strong>
                </label>
                <p v-if="!available.length">暂无可用批次，请先完成验收。</p>
                <p v-else>已选合计　¥ {{formatAmount(total)}}</p>
              </div>
              <label>发票号码<input id="purchase-invoice-no" v-model="f.invoiceNo" maxlength="20" inputmode="numeric" placeholder="8 位或 20 位数字"/></label>
            </template>
            <label v-if="mode==='deliver'||mode==='invoice'">{{mode==='deliver'?'本批金额':'发票价税合计'}}（元）
              <input id="purchase-amount" v-model="f.amount" inputmode="decimal" placeholder="0.00"/>
            </label>
            <div v-if="fileLabel" class="attachments">
              <label>上传{{fileLabel}}
                <input type="file" id="purchase-file" accept=".pdf,.jpg,.jpeg,.png" @change="choose($event)"/>
              </label>
              <small>{{f.file?.name || '请选一份 JPG、PNG 或 PDF，最多 5 MB。'}}</small>
            </div>
            <template v-if="mode==='claim'">
              <div v-if="loadingRules" class="muted">正在核对当前材料制度…</div>
              <div v-else-if="policy" id="purchase-materials" class="attachments">
                <strong>{{policy.policyName}} · 版本 {{policy.ruleVersion}}</strong>
                <p>发票及符合制度的原件自动带入。请另行上传本次需要补充的材料，整单最多 8 份。</p>
                <div v-for="r in rulesRows" :key="r.code" class="extra">
                  <b>{{r.label}}</b> · {{quantityText(r)}} · 自动带入 {{r.carried}} 份
                  <template v-if="r.code!=='invoice' && r.carried<r.max">
                    <input :id="'purchase-extra-'+r.code" :aria-label="'补充'+r.label" type="file"
                      accept=".pdf,.jpg,.jpeg,.png" multiple @change="choose($event,r.code)"/>
                  </template>
                </div>
                <button type="button" class="text-link" v-for="(x,i) in f.extras" :key="i" @click="f.extras.splice(i,1)">
                  {{x.file.name}}　移除<X :size="15"/>
                </button>
              </div>
            </template>
            <label>{{mode==='claim'&&activeBill?.state==='rejected'?'补正说明':negative(mode)?'原因':'办理说明'}}
              <textarea id="purchase-note" v-model="f.note" maxlength="500" rows="3" :placeholder="negative(mode)?'写明原因及需要补正的内容':'填写本次办理依据或核对结果'"/>
            </label>
          </template>
        </fieldset>
      </form>
      <div role="status" v-if="issue || validation" :class="issue?'error':'muted'">{{issue||validation}}</div>
      <div class="operations" v-if="mode">
        <ElButton :disabled="saving" @click="mode==='apply'?close():back()">{{mode==='apply'?'取消':'返回详情'}}</ElButton>
        <ElButton id="purchase-save" :type="mode!=='apply' && negative(mode)?'danger':'primary'" :loading="saving"
          :disabled="!!validation||loadingRules" @click="save">
          {{ progress || (mode==='apply'?'提交并预占预算':'确认'+label) }}
        </ElButton>
      </div>
      <button v-else-if="!item && issue" class="text-link" @click="read()">重新读取</button>
      <template v-if="item">
        <p class="multiline reason"><strong>采购事由　</strong>{{item.reason}}</p>
        <div v-if="!mode && headerActions.length" class="operations">
          <ElButton v-for="action in headerActions" :key="action" :id="'purchase-'+action"
            :type="negative(action)?'danger':'primary'" :plain="negative(action)"
            :disabled="busy || (action==='pass' && item.contractReview?.state==='running')" @click="act(action)">{{titles[action]}}</ElButton>
        </div>
        <section v-if="item.contract" id="purchase-contract-review" class="box">
          <h3>采购合同</h3>
          <PurchaseReview :file="item.contract" :review="item.contractReview"/>
        </section>
        <section v-if="item.batches.length" class="box">
          <h3>到货验收 · {{item.batches.length}} 批</h3>
          <article v-for="b in item.batches" :key="b.id" :data-batch-id="b.id">
            <div class="inline"><b>{{b.batchNo}}</b><span class="tag">{{batchStates[b.state]}}</span><strong>¥ {{formatAmount(b.amountCents)}}</strong></div>
            <p class="multiline">{{b.date}}　{{b.items}}</p>
            <PurchaseReview :file="b.receipt" :review="b.review"/>
            <div v-if="!mode && b.canAccept" class="operations">
              <ElButton :id="'purchase-refuse-'+b.id" @click="act('refuse',b.id)" :disabled="busy" plain type="danger">验收退回</ElButton>
              <ElButton :id="'purchase-accept-'+b.id" @click="act('accept',b.id)" :disabled="busy || b.review?.state==='running'" type="primary">验收通过</ElButton>
            </div>
          </article>
        </section>
        <section v-if="item.invoices.length" class="box">
          <h3>发票对账与核销 · {{item.invoices.length}} 笔</h3>
          <article v-for="i in item.invoices" :key="i.id" :data-invoice-id="i.id">
            <div class="inline"><b>{{i.invoiceNo || '发票'}}</b><span class="tag">{{invoiceStates[i.state]}}</span><strong>¥ {{formatAmount(i.amountCents)}}</strong></div>
            <p>批次　{{batchRefs(item,i)}}</p>
            <PurchaseReview v-if="i.file" :file="i.file" :review="i.review"/>
            <p v-if="i.claimNo">
              <button class="text-link" :id="'purchase-claim-link-'+i.id" v-if="!mode && i.claimId && (item.mine || access.reviewer)"
                @click="emit('claim',i.claimId)">报账单 {{i.claimNo}}<ArrowRight :size="14"/></button>
              <span v-else>报账单 {{i.claimNo}}</span>
              <b v-if="i.archiveNo">　归档号 {{i.archiveNo}}</b>
            </p>
            <div class="operations" v-if="!mode && i.canVerify">
              <ElButton :id="'purchase-deny-'+i.id" @click="act('deny',i.id)" :disabled="busy" type="danger" plain>退回发票</ElButton>
              <ElButton :id="'purchase-verify-'+i.id" @click="act('verify',i.id)" :disabled="busy || i.review?.state==='running'" type="primary">财务核对通过</ElButton>
            </div>
            <div v-if="!mode && i.canClaim" class="operations">
              <ElButton :id="'purchase-claim-'+i.id" @click="act('claim',i.id)" :disabled="busy" type="primary">{{i.state==='rejected'?'补件重提':'转报账'}}</ElButton>
            </div>
          </article>
        </section>
        <section class="history">
          <h3>办理记录</h3>
          <ol>
            <li v-for="(event,idx) in [...item.history].reverse()" :key="idx">
              <div><b>{{event.action}}</b>{{event.actor}}<time>{{localTime(event.createdAt)}}</time></div>
              <p>{{event.note}}</p>
            </li>
          </ol>
        </section>
      </template>
    </div>
    <template #footer><ElButton id="purchase-dismiss" @click="close()" :disabled="saving">关闭</ElButton></template>
  </ElDrawer>
</template>

<style scoped src="./case-history.css"></style>
<style scoped src="./meal-editor.css"></style>
<style scoped>
.purchase-body { display:grid; grid-template-columns:minmax(0,1fr); gap:18px; min-width:0; overflow-wrap:anywhere; }
.brief { background:linear-gradient(120deg,#e5f5ee,#f1f8fa); color:#195547; border-radius:14px; padding:18px; }
.brief h2 { margin:14px 0 6px; font-size:19px; }
.brief p,.box p,.attachments p,.batch-checks p { margin-top:6px; font-size:13px; line-height:1.65; }
.inline { display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
.inline>:last-child { margin-left:auto; }
.figures { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); margin-top:16px; gap:10px; font-size:12px; }
.figures b,.pick small { display:block; margin-top:5px; }
.figures b { font-size:15px; font-variant-numeric:tabular-nums; }
.box { border:1px solid #dae7e2; padding:16px; border-radius:14px; }
.box article { padding-top:15px; }
.box article+article { margin-top:15px; border-top:1px solid #e6edeb; }
.box .operations { margin-top:12px; }
.context,.attachments,.batch-checks { background:#f4f8f8; padding:14px; border-radius:12px; line-height:1.65; }
.attachments input[type=file] { display:block; padding:6px; width:100%; color:var(--muted); }
.extra { font-size:13px; margin-top:10px; }
.batch-checks .pick { display:flex; align-items:center; padding-top:10px; font-size:13px; }
.pick input { width:18px; height:18px; flex-shrink:0; accent-color:var(--teal); }
.pick strong { margin-left:auto; white-space:nowrap; }
.pick small,.attachments small { font-size:12px; color:var(--muted); font-weight:400; }
.warn { color:#935714; }
@media(max-width:520px) {
  .figures { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
</style>
