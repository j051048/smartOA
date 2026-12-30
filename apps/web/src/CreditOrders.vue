<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { Download, RefreshCw } from '@lucide/vue'
import { request, errorText } from './api'
import { approvalPath, approvalInput, orderLabels, saveOrder, type Order } from './commercial'
import { localTime } from './office'
import { formatAmount } from './reimbursement'
import { points } from './school-billing'

const props=defineProps<{orders?:Order[];schoolCode?:string;approver?:boolean;currentMonth?:string}>()
const controller=new AbortController()
const loaded=shallowRef<Order[]>([])
const busy=ref(false),failure=ref(''),selected=ref(''),opinion=ref('')
const rows=computed(()=>props.approver ? loaded.value : props.orders ?? [])
const today=new Date(Date.now()+8*3600000).toISOString().slice(0,7)
const expired=(r:Order)=>r.month<(props.currentMonth??today) && (r.state==='pending'||r.state==='approved')
const pending=computed(()=>rows.value.filter(r=>r.state==='pending'&&!expired(r)).length)
async function canLeave(){
  if(busy.value&&selected.value)return false
  if(!opinion.value.trim())return true
  return !!await ElMessageBox.confirm('审批意见还未提交，离开后将丢失。','放弃本次填写？',{confirmButtonText:'放弃',cancelButtonText:'继续填写'}).catch(()=>false)
}
defineExpose({canLeave})
function select(id:string){
  selected.value=id
  opinion.value=''
  failure.value=''
}
async function update(item?:Order,action?:'approve'|'reject'){
  if(!props.approver || busy.value)return
  let body
  if(item&&action) {
    try{body=approvalInput(item,action,opinion.value)}catch(e){failure.value=(e as Error).message;return}
  }
  busy.value=true
  failure.value=''
  try {
    const signal=controller.signal
    if(body){
      const saved=await request<Order>(approvalPath,body,undefined,signal)
      if(signal.aborted)return
      loaded.value=loaded.value.map(r=>r.orderNo===saved.orderNo?saved:r)
      select('')
      ElMessage.success(action==='approve'?'已批准，请通知管理员办理线下签发。':'已驳回申请。')
    }else{
      const list=await request<Order[]>(approvalPath,undefined,undefined,signal)
      if(!signal.aborted)loaded.value=list
    }
  }catch(e){failure.value=errorText(e)+' 请核对订单状态。'}
  finally{busy.value=false}
}
if(props.approver)void update()
onScopeDispose(()=>controller.abort())
</script>

<template>
  <section class="panel credit-orders" id="credit-orders">
    <div class="line">
      <h2>充值订单 <small v-if="pending">{{ pending }} 笔待审批</small></h2>
      <button v-if="approver" class="text-link" :disabled="busy || !!selected" @click="update()"><RefreshCw :size="15"/>刷新</button>
    </div>
    <p v-if="approver">展示最近 100 笔，待审批优先。审批仅确认申请，完成线下收款与签发后，由学校管理员导入发放。</p>
    <p v-else>批准后下载订单，交签发方核对线下收款。收到签名文件后在本页导入，才能增加积分。</p>
    <p v-if="failure&&!selected" role="alert" class="error">{{ failure }}</p>
    <p v-else-if="!rows.length" class="empty">{{ busy?'正在读取订单…':'暂无充值订单' }}</p>
    <article v-for="r in rows" :key="r.orderNo" :data-order-no="r.orderNo">
      <div class="line">
        <b>{{ points(r.amount) }} 积分 · ¥{{ formatAmount(r.amountCents) }}</b>
        <span class="tag" :class="{pending:r.state==='pending'&&!expired(r)}">{{ expired(r)?(r.state==='pending'?'未审批 · 已过期':'未发放 · 已过期'):orderLabels[r.state] }}</span>
      </div>
      <p>{{ r.creator }} · {{ localTime(r.createdAt) }} · {{ r.month }} 账期</p>
      <p>订单号 {{ r.orderNo }}　套餐授权码 {{ r.serial }}</p>
      <div>{{ r.reason }}</div>
      <p v-if="r.reviewer">审批人 {{ r.reviewer }} · {{ localTime(r.reviewedAt) }}　{{ r.note }}</p>
      <p v-if="r.paymentRef">收款参考号 {{ r.paymentRef }}</p>
      <button v-if="schoolCode && r.state==='approved' && !expired(r)" class="text-link order-export" @click="saveOrder(schoolCode,r)"><Download :size="15"/>下载签发用订单</button>
      <template v-if="approver && r.state==='pending' && !expired(r)">
        <form v-if="selected===r.orderNo" @submit.prevent>
          <label>审批意见<textarea id="approval-note" v-model="opinion" :disabled="busy" rows="2" maxlength="200" placeholder="请说明审批依据或驳回原因"></textarea></label>
          <p v-if="failure" role="alert" class="error">{{ failure }}</p>
          <div class="line">
            <button type="button" :disabled="busy" @click="select('')">取消</button>
            <div><ElButton id="approval-reject" :disabled="busy" @click="update(r,'reject')">驳回</ElButton>
            <ElButton id="approval-agree" :disabled="busy" type="primary" @click="update(r,'approve')">批准追加</ElButton></div>
          </div>
        </form>
        <ElButton v-else class="order-review" :disabled="busy || !!selected" type="primary" @click="select(r.orderNo)">办理审批</ElButton>
      </template>
    </article>
  </section>
</template>

<style scoped>
.credit-orders{padding:20px 24px;min-width:0;overflow-wrap:anywhere;line-height:1.65}
.line{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
h2{font-size:16px}
small,.pending{color:#975410;background:#fff2dc;padding:2px 7px;font-size:12px;border-radius:6px}
p{margin:5px 0;color:var(--muted);font-size:13px}
article{padding:16px 0;border-top:1px solid var(--line);margin-top:12px}
article:last-child{padding-bottom:0}
.order-review,.order-export,form{margin-top:10px}
textarea{display:block;height:auto;padding:10px;border:1px solid var(--line);border-radius:8px;width:100%;margin:5px 0 12px;font-size:14px;resize:vertical}
p.error{color:#ab3e21}
@media(max-width:600px){.credit-orders{padding:15px}}
</style>
