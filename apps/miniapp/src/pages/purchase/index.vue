<script setup lang="ts">
import ProcessingResult from '@/components/ProcessingResult.vue'
import { purchaseReceipt } from '@/processing-result'
import { computed, ref, shallowRef } from 'vue'
import { onLoad, onShow, onHide, onPullDownRefresh, onUnload } from '@dcloudio/uni-app'
import { errorText, requireUser, getPurchase } from '@/api'
import { formatCents } from '@/domain'
import { localTime } from '@/office'
import { openDetail } from '@/routing'
import { refreshBadge } from '@/deskBadge'
import { actionLabels, primaryActions, remaining } from '@/purchases'
import { purchaseStates, batchStates, invoiceStates, type PurchaseAction, type PurchaseDetail, type PurchaseAllocation, type StockRow } from '../../../../shared/purchases'
import StockLedger from '@/components/StockLedger.vue'
import StockForm from '@/components/StockForm.vue'
import Attachments from '@/components/Attachments.vue'
import PurchaseActionForm from '@/components/PurchaseActionForm.vue'
import PurchaseReviewPanel from '@/components/PurchaseReviewPanel.vue'

let id = 0, generation = 0, visible = false
let timer:ReturnType<typeof setTimeout> | undefined
const item = shallowRef<PurchaseDetail>()
const receiptVersion = ref<number>()
const form = ref<{action:PurchaseAction; target:number}>()
const stockAction=computed(()=>{
  const action=form.value?.action
  return action==='stockIn' || action==='count' || action==='issue' ? action : undefined
})
const stock=computed(()=>item.value?.stocks?.find(s=>s.id===form.value?.target))
const batch=computed(()=>item.value?.batches.find(b=>b.id===form.value?.target))
const redStates={pending:'待财务核对',approved:'已确认',denied:'已退回'}
const error = ref('')
const options = computed(() => primaryActions.filter(action => item.value?.actions.includes(action)))
const pendingReview = computed(() => item.value?.contractReview?.state==='running'
  || item.value?.batches.some(b => b.state==='pending' && b.review?.state==='running')
  || item.value?.invoices.some(i => i.review?.state==='running' ||
    i.credits?.some(c=>c.state==='pending' && (c.review?.state==='running' || c.replacementReview?.state==='running'))))
const available = computed(() => {
  const r = item.value
  if (!r || r.state !== 'active') return 0
  return r.amountCents-r.acceptedCents-r.batches.filter(b=>b.state==='pending').reduce((n,b)=>n+b.amountCents,0)
})
function batches(parts:PurchaseAllocation[]) {
  return parts.map(p=>(item.value?.batches.find(b=>b.id===p.batchId)?.batchNo || '#'+p.batchId)+' ¥'+formatCents(p.amountCents)).join('、')
}
function manage(action:'issue'|'count',row:StockRow) {
  if(row.canManage) start(action,row.id)
}
function poll() {
  clearTimeout(timer)
  if (visible && !form.value && pendingReview.value) timer=setTimeout(() => void refresh(),2500)
}
async function refresh() {
  if (!requireUser() || form.value) return
  if (!Number.isSafeInteger(id) || id<=0) { error.value='采购单编号无效。'; return }
  clearTimeout(timer)
  const seq = ++generation
  error.value=''
  try {
    const next=await getPurchase(id)
    if (seq===generation) { item.value=next; poll() }
  } catch (e) {
    if (seq===generation) { item.value=undefined; error.value=errorText(e) }
  }
}
function hide() {
  visible=false
  generation++
  clearTimeout(timer)
}
onLoad(query => { id=Number(query?.id) })
onShow(() => { visible=true; void refresh() })
onHide(hide)
onUnload(hide)
onPullDownRefresh(() => { void refresh().finally(() => uni.stopPullDownRefresh()) })

function start(action:PurchaseAction,target=0) {
  if (!item.value?.actions.includes(action) || form.value) return
  generation++
  clearTimeout(timer)
  form.value={action,target}
  uni.pageScrollTo({scrollTop:0,duration:0})
}
function done(next?:PurchaseDetail) {
  form.value=undefined
  uni.pageScrollTo({scrollTop:0,duration:0})
  if (!next) { void refresh(); return }
  item.value=next
  receiptVersion.value = next.version
  void refreshBadge()
  poll()
  uni.showToast({title:'办理成功',icon:'success'})
}
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card error">{{ error }} <button class="link" @tap="refresh">重新读取</button></view>
    <view v-else-if="!item" class="hint empty">正在读取采购详情…</view>
    <StockForm v-else-if="stockAction" :action="stockAction" :detail="item" :batch="batch" :stock="stock" @done="done" @back="done()" />
    <PurchaseActionForm v-else-if="form" :detail="item" :action="form.action" :target="form.target" @done="done" @back="done()" />
    <template v-else>
      <ProcessingResult v-if="receiptVersion===item.version" :result="purchaseReceipt(item)" :number="item.no" />
      <view id="purchase-summary" class="card summary" :data-purchase-id="item.id">
        <view class="between">
          <view class="row info"><image :src="item.hallId?'/static/desk-he.png':'/static/desk-todo.png'" mode="aspectFit" />
            <view class="heading">{{ item.title }}</view></view>
          <text class="state">{{purchaseStates[item.state]}}</text>
        </view>
        <view class="address">{{item.no}} · {{ item.hall || '普通采购' }}</view>
        <view class="address">{{item.unit}} · {{item.person}} · {{localTime(item.createdAt)}}</view>
        <view class="period">¥{{ formatCents(item.amountCents) }}</view>
        <view class="wrap">{{item.supplier}}</view>
        <view class="hint wrap">{{item.reason}}</view>
        <view v-if="item.todo && item.task" class="bottom link">待我处理 · {{item.task}}</view>
        <view v-if="options.length" class="row buttons">
          <button v-for="action in options" :key="action" :id="'purchase-'+action" class="button"
            :class="{secondary:['cancel','return','reject','close'].includes(action)}"
            :disabled="action==='pass' && item.contractReview?.state==='running'" @tap="start(action)">{{ actionLabels[action] }}</button>
        </view>
      </view>
      <view class="card">
        <view class="heading">预算与执行</view>
        <view class="address">{{item.budgetYear}} 年度 · {{item.projectName}} · {{item.projectCode}}</view>
        <view class="budget">
          <view>预占余额<view>¥{{formatCents(item.heldCents)}}</view></view>
          <view>验收合计<view>¥{{formatCents(item.acceptedCents)}}</view></view>
          <view>报账在审<view>¥{{formatCents(item.claimingCents)}}</view></view>
          <view>已核销<view>¥{{formatCents(item.spentCents)}}</view></view>
        </view>
        <view v-if="item.state==='active'" class="hint">尚可登记到货 ¥{{formatCents(available)}}</view>
        <view v-if="item.warning" class="notice warning">项目使用率已达预算预警线。</view>
      </view>
      <view v-if="item.contract || item.contractReview" class="card">
        <Attachments v-if="item.contract" heading="采购合同" :files="[item.contract]" contract-visible />
        <PurchaseReviewPanel v-if="item.contractReview" :review="item.contractReview" />
      </view>
      <view v-if="item.batches.length" class="card">
        <view class="heading">到货验收 · {{item.batches.length}} 批</view>
        <view v-for="b in item.batches" :key="b.id" :id="'purchase-batch-'+b.id" class="bottom">
          <view class="between"><text class="link wrap">{{ b.batchNo }}</text><text class="state" :class="{rejected:b.state==='returned'}">{{batchStates[b.state]}}</text></view>
          <view class="address">{{b.date}} · ¥{{formatCents(b.amountCents)}}</view>
          <view class="body wrap">{{b.items}}</view>
          <view v-if="b.state!=='pending' && b.state!=='returned'" class="hint">
            可开票 ¥{{formatCents(remaining(b))}} · 已核销 ¥{{formatCents(b.settledCents)}}
          </view>
          <Attachments v-if="b.receipt" heading="签收单" :files="[b.receipt]" />
          <PurchaseReviewPanel v-if="b.review" :review="b.review" />
          <view v-if="b.canAccept" class="row buttons">
            <button :id="'purchase-refuse-'+b.id" class="button secondary" @tap="start('refuse',b.id)">退回到货</button>
            <button :id="'purchase-accept-'+b.id" class="button" :disabled="b.review?.state==='running'" @tap="start('accept',b.id)">确认验收</button>
          </view>
          <view v-if="b.canStockIn" class="row buttons">
            <button :id="'purchase-stockIn-'+b.id" class="button secondary" @tap="start('stockIn',b.id)">物资入库</button>
          </view>
        </view>
      </view>
      <view class="card" v-if="item.stocks?.length">
        <StockLedger :stocks="item.stocks" :movements="item.movements" @act="manage" />
      </view>
      <view v-if="item.invoices.length" class="card">
        <view class="heading">发票核销 · {{item.invoices.length}} 张</view>
        <view v-for="i in item.invoices" :key="i.id" :id="'purchase-invoice-'+i.id" class="bottom">
          <view class="between"><text class="link wrap">{{i.invoiceNo}}</text><text class="state"
            :class="{rejected:i.state==='returned'||i.state==='rejected'}">{{ invoiceStates[i.state] }}</text></view>
          <view class="address">票面 ¥{{formatCents(i.amountCents)}} · 净额 ¥{{formatCents(i.netCents)}}</view>
          <view v-if="i.allocations?.length" class="address wrap">{{i.state==='settled' ? '尚可换票' : '批次分摊'}} {{batches(i.allocations)}}</view>
          <view v-if="i.file" class="body"><Attachments heading="发票原件" :files="[i.file]" /></view>
          <PurchaseReviewPanel v-if="i.review" :review="i.review" />
          <view v-for="c in i.credits" :key="c.id" class="credit wrap" :id="'purchase-credit-'+c.id">
            <view class="between"><text class="red">红冲 −¥{{formatCents(c.amountCents)}}</text><text class="state">{{redStates[c.state]}}</text></view>
            <view class="address">红票 {{c.invoiceNo}} · {{localTime(c.createdAt)}}</view>
            <view class="hint">冲减批次 {{batches(c.allocations)}}</view>
            <view v-if="c.note" class="body">{{c.note}}</view>
            <Attachments v-if="c.file" heading="红字发票" :files="[c.file]" />
            <PurchaseReviewPanel v-if="c.review" :review="c.review" />
            <view v-if="c.replacementNo" :id="'purchase-replacement-'+c.id" class="bottom">
              <view class="link">等额换开蓝票 {{c.replacementNo}}</view>
              <Attachments v-if="c.replacementFile" heading="换开蓝票" :files="[c.replacementFile]" />
              <PurchaseReviewPanel v-if="c.replacementReview" :review="c.replacementReview" />
            </view>
            <view v-if="c.opinion" class="body">财务意见 · {{c.opinion}}</view>
            <view v-if="c.canVerify" class="row buttons">
              <button :id="'purchase-redDeny-'+c.id" class="button secondary" @tap="start('redDeny',c.id)">退回红冲</button>
              <button :id="'purchase-redApprove-'+c.id" class="button" :disabled="c.review?.state==='running'||c.replacementReview?.state==='running'" @tap="start('redApprove',c.id)">确认红冲</button>
            </view>
          </view>
          <view v-if="i.canVerify" class="row buttons">
            <button :id="'purchase-deny-'+i.id" class="button secondary" @tap="start('deny',i.id)">退回发票</button>
            <button :id="'purchase-verify-'+i.id" class="button" :disabled="i.review?.state==='running'" @tap="start('verify',i.id)">核对通过</button>
          </view>
          <view v-if="i.canClaim || i.canRed" class="row buttons">
            <button v-if="i.canRed" :id="'purchase-red-'+i.id" class="button secondary" @tap="start('red',i.id)">{{i.state==='settled'?'红冲换票':'登记红冲'}}</button>
            <button v-if="i.canClaim" :id="'purchase-claim-'+i.id" class="button" @tap="start('claim',i.id)">{{ i.state==='rejected'?'补正重提':'转报账' }}</button>
          </view>
          <button v-if="i.claimId && item.mine" :id="'purchase-claim-detail-'+i.id" class="link bottom" @tap="openDetail(i.claimId)">查看报账 {{i.claimNo}} ›</button>
          <view v-else-if="i.claimNo" class="address">报账单 {{ i.claimNo }}</view>
          <view v-if="i.archiveNo" class="notice">已归档 · {{i.archiveNo}}</view>
        </view>
      </view>
      <view v-if="item.history.length" class="card">
        <view class="heading">办理记录</view>
        <view v-for="(e,n) in item.history" :key="n" class="event">
          <view class="link wrap">{{e.action}} · {{e.actor}}</view>
          <view class="hint">{{localTime(e.createdAt)}}</view>
          <view v-if="e.note" class="wrap">{{e.note}}</view>
        </view>
      </view>
    </template>
  </view>
</template>
<style scoped>
@import '../../components/request-detail.css';
.info { flex: 1; min-width: 0; margin-right: 16rpx; }
.summary image { width: 68rpx; height: 68rpx; flex-shrink: 0; }
.period { font-size: 43rpx; font-weight: 700; color: var(--brand); }
.buttons { flex-wrap: wrap; }
.buttons .button { min-width: 164rpx; }
.credit { background:#fff8f4; border-radius:16rpx; padding:20rpx; margin-top:20rpx; }
.red { color:#9e3c1d; font-weight:650; }
.budget { display: grid; grid-template-columns: 1fr 1fr; gap: 14rpx; margin: 20rpx 0; font-size: 25rpx; color: var(--muted); }
.budget > view { background:#f4f8f7; border-radius: 14rpx; padding: 16rpx; min-width: 0; }
.budget view view { color: var(--ink); font-weight: 600; font-size: 29rpx; overflow-wrap: anywhere; }
</style>
