<script setup lang="ts">
import { computed, ref, shallowRef, onScopeDispose } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { BadgeCheck, FileUp, ShieldCheck, Wallet } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { type Grant, type LicenseView, type Order, creditInput, grantFile, licensePath, orderDraft, orderPath } from './commercial'
import { points } from './school-billing'
import { beijingMonth, licenseStatus } from './school-readiness.mjs'
import { formatAmount } from './reimbursement'
import { localTime } from './office'
import CreditOrders from './CreditOrders.vue'
import DeliveryAcceptance from './DeliveryAcceptance.vue'

const props=defineProps<{month:string}>()
const emit=defineEmits<{refresh:[]; delivered:[]}>()
const controller=new AbortController(),signal=controller.signal
const view=shallowRef<LicenseView>(),preview=shallowRef<Grant>(),picker=ref<HTMLInputElement>()
const selected=computed(()=>view.value?.grants.find(g=>g.kind==='plan'))
const validity=computed(()=>{
  const v=view.value
  if(!v||v.month!==v.currentMonth||!v.configured)return
  const now=new Date()
  if(beijingMonth(now)!==v.currentMonth)return {issue:true,text:'账期与本机时间不一致，请核对时间并刷新。'}
  const {valid,through,daysLeft,status,firstMissing,laterPlan}=licenseStatus(v,v.schoolCode,now)
  const end=valid?'已导入套餐连续有效至 '+through+(daysLeft===0?'，今天到期。':'，剩余 '+daysLeft+' 天。'):
    status==='expired'?'本月授权已中断。':status==='future'?'已导入未来套餐，本月尚未生效。':'本月尚未导入正式套餐。'
  const follow=laterPlan?'后续已有套餐，请补齐 '+firstMissing+' 授权。':
    valid&&daysLeft<=7?'请及时导入 '+firstMissing+' 套餐。':!valid?'请向签发方核对本月套餐。':''
  return {issue:!!follow,text:end+follow}
})
const draft=ref(orderDraft()),requestId=ref(crypto.randomUUID())
const busy=ref(false),failure=ref(''),orderFailure=ref(''),uncertain=ref(false)
const deliveryBusy=ref(false)
const dirty=computed(()=>Object.values(draft.value).some(v=>v.trim()))
let file=''
function clear(){
  preview.value=undefined
  file=''
  if(picker.value)picker.value.value=''
}
async function canLeave(){
  if(deliveryBusy.value||(busy.value&&view.value))return false
  if(!dirty.value)return true
  return !!await ElMessageBox.confirm(uncertain.value?'提交结果暂未确认，请刷新后先检查订单列表。':'未提交的充值申请将丢失。','离开授权与充值？',{confirmButtonText:'离开',cancelButtonText:'留在此页'}).catch(()=>false)
}
defineExpose({canLeave})
async function load(){
  busy.value=true
  try{
    const result=await request<LicenseView>(licensePath+'?month='+props.month,undefined,undefined,signal)
    if(!signal.aborted)view.value=result
  }catch(e){failure.value=errorText(e)}
  finally{busy.value=false}
}
async function verify(event:Event){
  const chosen=(event.target as HTMLInputElement).files?.[0]
  if(!chosen||busy.value||deliveryBusy.value)return
  busy.value=true
  failure.value=''
  clear()
  try {
    file=await grantFile(chosen)
    if(signal.aborted)return
    const info=await request<Grant>(licensePath+'/preview',{file},undefined,signal)
    if(signal.aborted)return
    if(info.schoolCode!==view.value?.schoolCode)throw Error('授权文件与当前学校不匹配。')
    preview.value=info
  }catch(e){clear();failure.value=e instanceof Error?e.message:errorText(e)}
  finally{busy.value=false}
}
async function apply(){
  if(!preview.value || preview.value.importedAt || busy.value || deliveryBusy.value || !file || dirty.value)return
  busy.value=true
  failure.value=''
  try{
    const record=await request<Grant>(licensePath+'/import',{file},undefined,signal)
    if(signal.aborted)return
    clear()
    ElMessage.success(record.month+' · '+(record.kind==='plan'?'套餐已导入':'充值已入账')+'，授权码 '+record.serial)
    emit('refresh')
  }catch(e){
    if(e instanceof ApiError && e.status===409)clear()
    failure.value=errorText(e)+' 请刷新核对授权记录后再操作。'
  }finally{busy.value=false}
}
async function submit(){
  if(busy.value || deliveryBusy.value || !view.value?.active || !!preview.value)return
  orderFailure.value=''
  let payload
  try{payload=creditInput(props.month,draft.value,requestId.value)}
  catch(e){orderFailure.value=(e as Error).message;return}
  busy.value=true
  try{
    const item=await request<Order>(orderPath,payload,undefined,signal)
    if(signal.aborted)return
    view.value={...view.value,orders:[item,...view.value.orders.filter(x=>x.orderNo!==item.orderNo)]}
    ElMessage.success('充值申请已提交，请校领导在「积分追加审批」办理。')
    draft.value=orderDraft()
    requestId.value=crypto.randomUUID()
    uncertain.value=false
  }catch(e){
    if(e instanceof ApiError && e.disconnected)uncertain.value=true
    orderFailure.value=errorText(e)+(uncertain.value?' 提交结果待确认，可重试原申请或刷新后核对订单。':'')
  }finally{busy.value=false}
}
void load()
onScopeDispose(()=>controller.abort())
</script>

<template>
  <p class="error" v-if="!view && failure" role="alert">{{ failure }}</p>
  <p v-else-if="!view" role="status">读取学校授权信息…</p>
  <template v-else>
    <section class="panel school-license" id="school-license">
      <div class="line"><h2><ShieldCheck :size="19"/>{{ view.schoolName }}</h2>
        <span class="tag" :class="{muted:!view.configured}">{{ view.configured?'验签已配置':'待配置验签公钥' }}</span>
      </div>
      <div class="school">
        <div>学校代码<strong id="license-code">{{ view.schoolCode }}</strong></div>
        <div>{{ month }} 套餐<strong>{{ selected?.plan || '未授权' }}</strong></div>
        <div>套餐授权码<strong>{{ selected?.serial || '—' }}</strong></div>
        <div>价格版本<strong>{{ selected?.priceVersion || '—' }}</strong></div>
      </div>
      <p v-if="validity" id="license-validity" :class="{error:validity.issue}" role="status">{{ validity.text }}</p>
      <details v-if="view.plans.length"><summary>套餐授权记录 · 最近 {{ view.plans.length }} 份</summary>
        <p v-for="g in view.plans" :key="g.serial">{{ g.month }} · {{ g.plan }} · {{ points(g.amount) }} 分 · {{ g.serial }} · 合同 {{ g.contract }} · 价格版本 {{ g.priceVersion }} · {{ localTime(g.importedAt) }} 导入</p>
      </details>
    </section>
    <DeliveryAcceptance v-if="view.configured&&month===view.currentMonth" :school="view.schoolCode"
      :blocked="busy||!!preview||dirty||uncertain" @pending="deliveryBusy=$event" @completed="load();emit('delivered')"/>
    <div class="tasks" :inert="deliveryBusy">
      <section class="panel">
        <h2><FileUp :size="19"/>导入离线授权</h2>
        <p v-if="view.configured">选择签发方提供的套餐或充值文件。系统先核验签名与学校代码，确认后才会发放。</p>
        <p v-else>请联系部署人员配置签发方公钥，再导入授权文件。签发私钥应保留在签发端。</p>
        <label class="file" :class="{muted:busy||!view.configured||dirty}">
          <FileUp :size="16"/>选择授权文件 · JSON ≤ 16 KiB
          <input id="license-file" ref="picker" type="file" accept=".json,application/json" :disabled="busy||!view.configured||dirty" @change="verify"/>
        </label>
        <p v-if="failure" role="alert" class="error">{{failure}}</p>
        <p v-if="dirty">请先提交或清空充值申请，再导入文件。</p>
        <div v-if="preview" id="license-preview">
          <b><BadgeCheck :size="16"/>已验签 · {{ preview.kind==='plan'?'基础套餐':'充值发放' }} · {{ preview.month }}</b>
          <dl>
            <dt>套餐</dt><dd>{{ preview.plan }} · {{ points(preview.amount) }} 分</dd>
            <dt>授权码</dt><dd>{{ preview.serial }}</dd>
            <dt>学校代码</dt><dd>{{ preview.schoolCode }}</dd>
            <dt>合同</dt><dd>{{ preview.contract }}</dd>
            <dt>价格版本</dt><dd>{{ preview.priceVersion }}</dd>
            <template v-if="preview.kind==='credit'">
              <dt>订单号</dt><dd>{{ preview.orderNo }}</dd>
              <dt>收款参考号</dt><dd>{{ preview.paymentRef }} · ¥{{ formatAmount(preview.amountCents) }}</dd>
            </template>
            <template v-else>
              <dt>每次积分</dt><dd>引导 {{ preview.guide }} · 发票 {{ preview.invoice }} · 签收 {{ preview.receipt }} · 合同 {{ preview.contractPrice }}</dd>
              <dt>模型单价</dt><dd>输入 {{ preview.inputPrice }} · 输出 {{ preview.outputPrice }} 分 / 百万 Token</dd>
            </template>
          </dl>
          <p v-if="preview.importedAt" id="license-duplicate" role="status">此授权已于 {{ localTime(preview.importedAt) }} 发放，不会重复增加积分。</p>
          <p v-else-if="!view.managed">首次导入将关闭手动试算调整。授权月按学校余额控制付费服务，普通办公不受影响。</p>
          <div class="line"><button :disabled="busy" @click="clear">取消</button>
            <ElButton v-if="!preview.importedAt" type="primary" id="license-import" :loading="busy" @click="apply">确认导入</ElButton></div>
        </div>
        <p v-else>每月限一份基础套餐。已有试算的月份不可混用，可提前导入未来 12 个月的套餐。</p>
      </section>
      <section class="panel">
        <h2><Wallet :size="19"/>充值申请</h2>
        <p v-if="!view.active">{{ month===view.currentMonth?'导入当月正式套餐后可申请追加积分。':'仅当月授权套餐可充值。' }}</p>
        <p v-else>按线下报价填写积分和金额。提交后由校领导审批，页面不会发起扣款。</p>
        <form v-if="view.active" @submit.prevent="submit">
          <fieldset :disabled="busy||!!preview||uncertain">
            <label>追加积分<input id="order-points" v-model.trim="draft.amount" inputmode="numeric" maxlength="9" placeholder="整数积分"/></label>
            <label>金额（元）<input id="order-yuan" v-model.trim="draft.yuan" inputmode="decimal" maxlength="10" placeholder="按报价填写"/></label>
            <label>申请原因<textarea v-model="draft.reason" id="order-reason" maxlength="200" rows="2" placeholder="说明用途和追加依据"></textarea></label>
          </fieldset>
          <p v-if="orderFailure" class="error" role="alert">{{ orderFailure }}</p>
          <div class="line">
            <button type="button" :disabled="busy||uncertain" @click="draft=orderDraft();orderFailure=''">清空</button>
            <ElButton id="order-submit" type="primary" native-type="submit" :disabled="busy||!!preview">{{ uncertain?'重试原申请':'提交审批' }}</ElButton>
          </div>
        </form>
      </section>
    </div>
    <CreditOrders :school-code="view.schoolCode" :orders="view.orders" :current-month="view.currentMonth" />
    <section class="panel" v-if="view.grants.length">
      <h2>{{ month }} 发放记录</h2>
      <p v-for="g in view.grants" :key="g.serial">V{{ g.version }} · {{ g.kind==='plan'?'基础套餐':'充值 '+g.orderNo }} · {{ points(g.amount) }} 分 · 授权码 {{ g.serial }} · {{ localTime(g.importedAt) }}</p>
    </section>
  </template>
</template>

<style scoped>
.panel{padding:20px 24px;min-width:0;overflow-wrap:anywhere}
.school-license{background:linear-gradient(105deg,#e1f5ec,#f9fdfc)}
.school,.tasks,fieldset{display:grid;gap:16px;grid-template-columns:repeat(2,minmax(0,1fr))}
.school{grid-template-columns:1fr 1fr 1.35fr 1fr;margin:18px 0 5px;color:#4a7169;font-size:13px}
.school strong{display:block;margin-top:5px;color:#15443c;font-size:16px}
.line,h2,b,.file{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.line{justify-content:space-between}
h2{font-size:16px}
h2 svg,b,summary,.file{color:var(--teal)}
p,details,.file,dl{font-size:13px;line-height:1.65;margin:12px 0;color:var(--muted)}
summary{cursor:pointer}
.file{position:relative;border:1px dashed #63ab9e;border-radius:9px;padding:16px;justify-content:center;background:#f1faf6;color:var(--teal)}
.file:focus-within{outline:2px solid var(--teal)}
.file input{position:absolute;inset:0;width:100%;height:100%;cursor:pointer;opacity:0}
.error{color:#a24027}.muted{color:#677570;background:#edf2f2}
fieldset{margin:12px 0;padding:0;border:none;min-width:0;gap:12px}
fieldset label:last-child{grid-column:1/-1}
fieldset input,textarea{display:block;border:1px solid #c3d6d1;resize:vertical;border-radius:8px;width:100%;margin-top:6px;padding:9px 10px;font-size:14px;min-width:0;background:white}
fieldset:disabled{opacity:.6}
#license-preview{padding:15px;border-radius:9px;background:#f4f8f7}
dl{display:grid;gap:8px;grid-template-columns:max-content minmax(0,1fr)}
dd{margin:0;color:#163e37}
@media(max-width:900px){.tasks{grid-template-columns:minmax(0,1fr)}.school{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){.panel{padding:15px}}
</style>
