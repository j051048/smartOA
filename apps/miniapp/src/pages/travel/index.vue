<script setup lang="ts">
import { computed,ref,shallowRef } from 'vue'
import { onHide,onLoad,onPullDownRefresh,onShow,onUnload } from '@dcloudio/uni-app'
import { errorText,getTravel,requireUser,travelAction } from '@/api'
import { confirmAction,openDetail } from '@/routing'
import { refreshBadge } from '@/deskBadge'
import { formatCents } from '@/domain'
import { chinaDay } from '@/workbench'
import { localTime,type Attachment } from '@/office'
import { projectedOffset,refundIssue,type PhoneAction } from '@/travel'
import { travelStates,travelDays,type TravelDetail } from '../../../../shared/travel'
import ProcessingResult from '@/components/ProcessingResult.vue'
import TravelClaimForm from '@/components/TravelClaimForm.vue'
import TravelStandard from '@/components/TravelStandard.vue'
import Attachments from '@/components/Attachments.vue'

const item=shallowRef<TravelDetail>(),form=ref<PhoneAction>()
const visible=ref(false),busy=ref(false),uploading=ref(false),error=ref(''),actionError=ref('')
const receipt=ref(0),note=ref(''),reference=ref(''),date=ref(''),files=ref<Attachment[]>([])
const locked=computed(()=>busy.value||uploading.value)
const moneyNames={advance:'预借款支付',refund:'归还余款',supplement:'补付差额'}
const actions=computed(()=>item.value?.actions ?? [])
const estimate=computed(()=>item.value?projectedOffset(item.value.claimCents,item.value.paidCents).offset:0)
const labels={claim:'提交差旅报销',returnMoney:'登记还款',cancel:'撤销申请',cancelTrip:'取消行程并还款'}
const cancel=computed(()=>actions.value.includes('cancelTrip')?'cancelTrip':actions.value.includes('cancel')?'cancel':undefined)
const next=computed(()=>{
  const t=item.value
  if(!t)return ''
  if(t.todo&&!t.mine)return '请前往 Web 端「差旅与借款」办理'+t.task+'。'
  switch(t.state){
    case 'pending':return '等待部门负责人 '+t.head+' 审批。'
    case 'finance':return '等待财务 '+t.finance+' 核对预算、出差标准和借款。'
    case 'leader':return '等待校领导 '+t.leader+' 审批借款。'
    case 'advance':return '等待出纳 '+t.cashier+' 登记借款支付。'
    case 'active':return '请于 '+t.end+' 起由申请人从本单提交差旅报销。'
    case 'returned':return '请查看报账退回意见，从此差旅单补正重提。'
    case 'reviewing':return '已提交报销，请查看报账单了解审批进度。'
    case 'supplement':return '等待出纳 '+t.cashier+' 补付差额。'
    case 'refund':return '请先按学校要求线下归还 ¥'+formatCents(t.refundCents)+'，再提交银行回单。'
    case 'verifyRefund':return '回单已提交，等待出纳 '+t.cashier+' 确认收到余款。'
    case 'posting':return '收付款已核对，等待财务 '+t.finance+' 入账。'
    case 'closed':return '差旅已结清。'
    case 'cancelled':return '本次差旅已撤销。'
    case 'rejected':return '申请已退回，请查看办理记录。'
  }
})
let id=0,generation=0
async function refresh(){
  if(!requireUser() || form.value)return
  if(!Number.isSafeInteger(id)||id<1){error.value='差旅单编号无效。';return}
  error.value=''
  const current=++generation
  try{
    const data=await getTravel(id)
    if(current===generation)item.value=data
  }catch(e){if(current===generation){item.value=undefined;error.value=errorText(e)}}
}
function hide(){visible.value=false;generation++}
onLoad(q=>{id=Number(q?.id);if(q?.created==='1')receipt.value=1})
onShow(()=>{visible.value=true;void refresh()})
onHide(hide)
onUnload(hide)
onPullDownRefresh(()=>void refresh().finally(()=>uni.stopPullDownRefresh()))
function start(action:PhoneAction){
  if(!actions.value.includes(action)||form.value)return
  generation++
  receipt.value=0
  note.value=reference.value=actionError.value=''
  files.value=[]
  date.value=chinaDay()
  form.value=action
  uni.pageScrollTo({scrollTop:0,duration:0})
}
function done(t?:TravelDetail){
  form.value=undefined
  uni.pageScrollTo({scrollTop:0,duration:0})
  if(!t){void refresh();return}
  item.value=t
  receipt.value=t.version
  void refreshBadge()
}
async function submit(){
  const action=form.value,t=item.value
  if(!t||!action||action==='claim'||locked.value)return
  const refund=action==='returnMoney'
  const message=note.value.trim()
  actionError.value=refund?refundIssue(date.value,chinaDay(),reference.value,files.value):!message?'请填写取消原因。':''
  if(actionError.value)return
  const summary=refund?'确认已实际归还 ¥'+formatCents(t.refundCents)+'，并已核对流水和回单。'
    : action==='cancelTrip'?'行程取消后须归还全部已借款 ¥'+formatCents(t.paidCents)+'，无法继续报账。':'撤销后释放预算预占，无法继续办理。'
  busy.value=true
  try{
    if(!await confirmAction(labels[action],summary,'确认提交',!refund))return
    const version=t.version
    const data=await travelAction(id,action==='returnMoney'?{action,version,note:message||'已归还差旅借款，请核实到账。',
      date:date.value,amountCents:t.refundCents,reference:reference.value.trim(),uploadId:files.value[0].id}
      :{action,version,note:message})
    done(data)
  }catch(e){actionError.value=errorText(e)}
  finally{busy.value=false}
}
</script>

<template>
  <view class="sheet">
    <view v-if="error" class="card error">{{error}} <button class="link" @tap="refresh">重试</button></view>
    <view v-else-if="!item" class="hint empty">正在读取差旅单…</view>
    <view v-else id="travel-detail">
      <ProcessingResult v-if="receipt===item.version" :number="item.no" :result="{title:item.version===1?'出差申请已提交':'差旅单已更新',next}" />
      <view class="card summary">
        <view class="between"><text class="address">{{item.no}}</text>
          <text class="state" :class="{archived:item.state==='closed',rejected:['returned','refund','rejected'].includes(item.state)}">{{travelStates[item.state]}}</text></view>
        <view class="heading wrap line">{{item.origin}} → {{item.destination}}</view>
        <view class="line">{{item.start}} 至 {{item.end}} · {{travelDays(item.start,item.end)}} 天</view>
        <view class="address wrap line">{{item.person}} · {{item.unit}} · {{item.projectName}}</view>
        <view class="wrap section">{{item.reason}}</view>
        <view class="between section"><text>申请总额</text><text class="money">¥{{formatCents(item.amountCents)}}</text></view>
        <view class="between line"><text>申请借款</text><text>¥{{formatCents(item.advanceCents)}}</text></view>
        <view class="between line" v-if="item.heldCents"><text>差旅预占预算</text><text>¥{{formatCents(item.heldCents)}}</text></view>
        <view v-if="item.warning" class="notice warning">项目预算已达预警线，请核对费用。</view>
        <template v-if="!form">
          <view v-if="receipt!==item.version" class="notice wrap" :class="{warning:['returned','refund','rejected'].includes(item.state)}">{{next}}</view>
          <button v-if="actions.includes('claim')" id="travel-claim" class="button" @tap="start('claim')">{{item.state==='returned'?'补正重提':'填写差旅报销'}}</button>
          <button v-if="actions.includes('returnMoney')" id="travel-refund" class="button" @tap="start('returnMoney')">登记还款 · ¥{{formatCents(item.refundCents)}}</button>
          <button v-if="item.claimId && item.mine" id="travel-linked-claim" class="button secondary wrap" @tap="openDetail(item.claimId)">查看报账单 {{item.claimNo}} ›</button>
        </template>
      </view>
      <TravelClaimForm v-if="form==='claim'" :item="item" :visible="visible" @done="done" @back="done()" />
      <view v-else-if="form" class="card">
        <view class="heading">{{labels[form]}}</view>
        <template v-if="form==='returnMoney'">
          <view class="notice warning">应归还 ¥{{formatCents(item.refundCents)}}，请线下全额归还后上传回单。登记不会发起转账。</view>
          <picker mode="date" :value="date" :end="chinaDay()" :disabled="locked" @change="date=$event.detail.value">
            <view class="field">实际还款日期</view><view class="date">{{date}} ›</view>
          </picker>
          <label class="field" id="travel-reference">银行流水号<input v-model="reference" :disabled="locked" maxlength="64" placeholder="填写银行回单上的流水号" /></label>
          <view class="section"><Attachments single editable heading="还款回单" :files="files" :disabled="busy" @change="files=$event" @busy="uploading=$event" /></view>
        </template>
        <view v-else-if="form==='cancelTrip'" class="notice warning">须全额归还 ¥{{formatCents(item.paidCents)}}。请联系财务核对收款方式。</view>
        <label class="field" id="travel-note">{{form==='returnMoney'?'备注（选填）':'取消原因'}}<textarea v-model="note" :disabled="locked" maxlength="500" placeholder="填写办理说明" /></label>
        <view v-if="actionError" class="error">{{actionError}}</view>
        <view class="buttons">
          <button class="button secondary" :disabled="locked" @tap="done()">返回详情</button>
          <button id="travel-action-submit" class="button" :disabled="locked" @tap="submit">{{busy?'请稍候…':'确认提交'}}</button>
        </view>
      </view>
      <template v-else>
        <view v-if="item.paidCents || item.claimCents" class="card">
          <view class="heading">借款与结算</view>
          <view class="between line"><text>已支付借款</text><text>¥{{formatCents(item.paidCents)}}</text></view>
          <view class="between line"><text>报销总额</text><text>¥{{formatCents(item.claimCents)}}</text></view>
          <template v-if="item.claimCents || item.refundCents && ['refund','verifyRefund','posting','closed','cancelled'].includes(item.state)">
            <view class="between line"><text>{{item.archiveNo?'抵扣借款':'预计抵扣'}}</text><text>¥{{formatCents(item.archiveNo?item.offsetCents:estimate)}}</text></view>
            <view v-if="item.supplementCents" class="between line"><text>补付差额</text><text>¥{{formatCents(item.supplementCents)}}</text></view>
            <view v-if="item.refundCents" class="between line"><text>应归还</text><text>¥{{formatCents(item.refundCents)}}</text></view>
            <view v-if="item.returnedCents" class="between line"><text>已确认归还</text><text>¥{{formatCents(item.returnedCents)}}</text></view>
          </template>
          <view v-if="item.archiveNo" class="address line">{{item.archiveNo}}</view>
          <view v-for="(m,i) in item.money" :key="i" class="record">
            <view class="between line"><text>{{moneyNames[m.kind]}}</text><text>¥{{formatCents(m.amountCents)}}</text></view>
            <view class="address line wrap">{{m.date}} · {{m.actor}} · {{m.confirmed?'已确认':'未确认'}}</view>
            <view v-if="m.reference" class="address line wrap">流水号 {{m.reference}}</view>
            <Attachments v-if="m.file" heading="银行回单" :files="[m.file]" />
          </view>
        </view>
        <view v-if="item.expense" class="card">
          <view class="heading">已报行程与费用</view>
          <view v-for="(leg,i) in item.expense.legs" :key="i" class="between line">
            <view>{{leg.from}} → {{leg.to}}<view class="address">{{leg.date}} · {{leg.mode}}</view></view>
            <text>¥{{formatCents(leg.amountCents)}}</text>
          </view>
          <view class="between line"><text>住宿费</text><text>¥{{formatCents(item.expense.lodgingCents)}}</text></view>
          <view class="between line"><text>伙食费</text><text>¥{{formatCents(item.expense.mealCents)}}</text></view>
          <view class="between line"><text>市内交通费</text><text>¥{{formatCents(item.expense.localCents)}}</text></view>
        </view>
        <view class="card" v-if="item.entries.length">
          <view class="heading">会计入账</view>
          <view class="record wrap" v-for="(e,i) in item.entries" :key="i">
            <view class="address">{{e.no}} · {{e.date}}</view>
            <view class="between line"><text>{{e.summary}}</text><text>¥{{formatCents(e.amountCents)}}</text></view>
            <view class="hint">借 · {{e.debit}}　贷 · {{e.credit}}</view>
          </view>
        </view>
        <view class="section"><TravelStandard :policy="item.policy" /></view>
        <view class="card">
          <view class="heading">办理记录</view>
          <view class="record wrap" v-for="(e,i) in item.history" :key="i">
            <view class="between line"><text>{{e.action}}</text><text class="address">{{localTime(e.createdAt)}}</text></view>
            <view class="hint line">{{e.actor}} · {{e.note}}</view>
          </view>
        </view>
        <button v-if="cancel" class="button secondary" id="travel-cancel" @tap="start(cancel)">{{labels[cancel]}}</button>
      </template>
    </view>
  </view>
</template>
<style scoped>
@import '../../components/travel.css';
.summary{background:linear-gradient(135deg,#effaf5,white 65%)}
.record{border-top:1px solid var(--line);margin-top:22rpx;padding-top:12rpx}
.line text:last-child{flex-shrink:0;max-width:55%}
</style>
