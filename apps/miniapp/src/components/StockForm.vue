<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { PurchaseDetail, PurchaseBatch, PurchaseInput, StockRow, StockBoard } from '../../../shared/purchases'
import { errorText, getPurchaseStock, purchaseAction } from '@/api'
import { confirmAction } from '@/routing'
import { formatCents, parseCents } from '@/domain'
import { actionLabels } from '@/purchases'
import { inbound, milli, newLine, quantity, stockChange, type StockAction } from '@/stock'

const props=defineProps<{
  action:StockAction; batch?:PurchaseBatch; detail?:PurchaseDetail; stock?:StockRow
  recipients?:StockBoard['recipients']
}>()
const emit=defineEmits<{ done:[row:PurchaseDetail]; back:[] }>()
const busy=ref(false), loading=ref(false), error=ref(''), note=ref(''), entered=ref('')
const lines=ref([newLine(props.batch?.amountCents)])
const amount=computed(()=>lines.value.reduce((sum,r)=>sum+(parseCents(r.amount)||0),0))
const recipients=ref<StockBoard['recipients']>(props.recipients ?? [])
const query=ref(''), recipientId=ref(0)
const names=computed(()=>recipients.value.filter(r=>(r.name+' '+r.unitName).includes(query.value.trim())))
const options=computed(()=>names.value.map(r=>r.name+' · '+r.unitName))
const selected=computed(()=>recipients.value.find(r=>r.id===recipientId.value))
const delta=computed(()=>{
  const n=milli(entered.value,true)
  return props.stock && n!==null ? n-props.stock.balanceMilli : null
})
const title=computed(()=>actionLabels[props.action])
const locked=computed(()=>busy.value || loading.value)

async function load() {
  if(locked.value) return
  error.value=''
  loading.value=true
  try { recipients.value=(await getPurchaseStock()).recipients }
  catch(e) { error.value=errorText(e) }
  finally { loading.value=false }
}
onMounted(()=>{ if(props.action==='issue' && !props.recipients) void load() })
function append() {
  if(busy.value || lines.value.length>=30) return
  lines.value.push(newLine(Math.max(0,(props.batch?.amountCents ?? 0)-amount.value)))
}
async function submit() {
  if(locked.value) return
  error.value=''
  busy.value=true
  try {
    if(!note.value.trim()) throw Error('请填写本次办理说明。')
    const {stock,batch,detail,action}=props
    let id:number, input:PurchaseInput, message:string
    if(action==='stockIn') {
      if(!batch?.canStockIn || !detail) throw Error('请重新核对批次状态。')
      id=detail.id
      input={action,version:detail.version,batchId:batch.id,stockLines:inbound(lines.value,batch.amountCents),note:note.value.trim()}
      message=batch.batchNo+' · '+lines.value.length+' 行，共 ¥'+formatCents(batch.amountCents)+'。整批只能入库一次，请核对明细。'
    } else {
      if(!stock) throw Error('请重新核对库存。')
      id=stock.purchaseId
      input=stockChange(stock,action,entered.value,selected.value?.id || 0,note.value)
      const actual=quantity(input.quantityMilli!)+stock.unit
      message=stock.name+' · '+stock.batchNo+'\n'+(action==='issue' ? selected.value!.name+' 领用 '+actual :
        '按实盘数 '+actual+' 更新库存，差异 '+quantity(delta.value!,true)+stock.unit+'。')
    }
    if(!await confirmAction(title.value,message,'确认提交',action==='count' && delta.value!==0)) return
    emit('done',await purchaseAction(id,input))
  } catch(e) {
    error.value=errorText(e)
    if((e as {status?:number})?.status===409) error.value+=' 请返回刷新，核对最新库存后重试。'
  } finally { busy.value=false }
}
</script>

<template>
  <view class="card">
    <view class="between">
      <text class="heading">{{title}}</text>
      <button :disabled="busy" class="link" @tap="emit('back')">返回</button>
    </view>
    <template v-if="action==='stockIn' && batch">
      <view class="notice wrap">{{batch.batchNo}} · 验收 ¥{{formatCents(batch.amountCents)}}<view>{{batch.items}}</view></view>
      <view class="hint">按实收物资逐行填写。单批一次入库，金额含税。</view>
      <view v-for="(r,i) in lines" :key="i" class="bottom">
        <view class="between"><text class="link">物资 {{i+1}}</text>
          <button v-if="lines.length>1" class="link" :disabled="busy" @tap="lines.splice(i,1)">删除</button>
        </view>
        <label :id="'stock-name-'+i" class="field">物资名称<input v-model="r.name" maxlength="80" :disabled="busy" placeholder="例如 A4 打印纸" /></label>
        <label :id="'stock-spec-'+i" class="field">规格（选填）<input v-model="r.spec" maxlength="80" :disabled="busy" placeholder="例如 500 张 / 包" /></label>
        <view class="pair">
          <label :id="'stock-quantity-'+i" class="field">入库数量<input v-model="r.quantity" type="digit" maxlength="11" :disabled="busy" placeholder="最多三位小数" /></label>
          <label :id="'stock-unit-'+i" class="field">单位<input v-model="r.unit" maxlength="16" :disabled="busy" placeholder="例如 包" /></label>
        </view>
        <label :id="'stock-amount-'+i" class="field">本行金额（元）<input v-model="r.amount" type="digit" maxlength="12" :disabled="busy" placeholder="0.00" /></label>
      </view>
      <view class="between bottom">
        <button id="stock-add" class="link" :disabled="busy || lines.length>=30" @tap="append">＋ 增加物资</button>
        <text>已分配 ¥{{formatCents(amount)}}</text>
      </view>
      <view v-if="amount!==batch.amountCents" class="notice warning">
        {{amount>batch.amountCents ? '超出' : '尚差'}} ¥{{formatCents(Math.abs(amount-batch.amountCents))}}
      </view>
    </template>
    <template v-else-if="stock">
      <view class="notice wrap">
        <view>{{stock.name}} {{stock.spec}} · {{stock.batchNo}}</view>
        <view>当前库存 {{quantity(stock.balanceMilli)}} {{stock.unit}}</view>
      </view>
      <template v-if="action==='issue'">
        <label class="field">领用人<input id="stock-recipient-search" v-model="query" :disabled="locked" @input="recipientId=0" placeholder="搜索姓名或部门" maxlength="80" /></label>
        <picker v-if="names.length" :disabled="locked" :range="options"
            id="stock-recipient" @change="recipientId=names[Number($event.detail.value)]?.id || 0">
          <view class="between choice"><text class="wrap">{{selected ? selected.name+' · '+selected.unitName : '请选择领用人'}}</text><view class="chevron" /></view>
        </picker>
        <button v-else class="link" :disabled="locked" @tap="load">{{loading ? '正在读取名册…' : '未找到人员，刷新名册'}}</button>
      </template>
      <label id="stock-quantity" class="field">
        {{action==='count' ? '实盘数量' : '领用数量'}}（{{stock.unit}}）
        <input v-model="entered" :disabled="busy" type="digit" maxlength="11" placeholder="最多三位小数" />
      </label>
      <view v-if="action==='count'" class="hint">
        {{delta===null ? '填写现场实数，允许为 0' : delta===0 ? '账实相符' : (delta>0 ? '盘盈 ' : '盘亏 ')+quantity(Math.abs(delta))+' '+stock.unit}}。盘点只调整库存数量。
      </view>
    </template>
    <label id="purchase-action-note" class="field">
      {{action==='issue' ? '领用用途' : action==='count' ? '盘点说明' : '入库说明'}}
      <textarea v-model="note" :disabled="busy" maxlength="500" placeholder="请填写本次办理情况" />
    </label>
    <view v-if="error" class="error">{{error}}</view>
    <view class="buttons row">
      <button class="button secondary" :disabled="busy" @tap="emit('back')">取消办理</button>
      <button id="purchase-action-save" class="button" :disabled="locked" @tap="submit">{{busy?'请稍候…':'确认提交'}}</button>
    </view>
  </view>
</template>
<style scoped>
@import './request-detail.css';
.pair { display:grid; grid-template-columns:minmax(0,3fr) minmax(0,2fr); gap:18rpx; }
.choice { padding:20rpx 28rpx; border:1px solid var(--line); border-radius:16rpx; color:var(--brand); margin:12rpx 0; }
.field textarea { height:140rpx; }
</style>
