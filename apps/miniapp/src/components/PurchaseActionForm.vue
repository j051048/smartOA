<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { errorText, precheck, purchaseAction } from '@/api'
import { confirmAction } from '@/routing'
import { formatCents, parseCents, type PrecheckResult } from '@/domain'
import { matchMaterials, materialIssue, materialProgress, type Attachment } from '@/office'
import { chinaDay, validDay } from '@/workbench'
import { actionLabels, billable, extraRules, fileSpace, invoiceIssue } from '@/purchases'
import type { PurchaseAction, PurchaseDetail, PurchaseInput } from '../../../shared/purchases'
import Attachments from './Attachments.vue'

const props = defineProps<{ detail:PurchaseDetail; action:PurchaseAction; target:number }>()
const emit = defineEmits<{ done:[item:PurchaseDetail]; back:[] }>()
const note = ref(''), amount = ref(''), batchNo = ref(''), items = ref(''), invoiceNo = ref('')
const date = ref(chinaDay()), batchIds = ref<number[]>([])
const files = ref<Attachment[]>([])
const replacements = ref<Attachment[]>([]), replacementNo=ref('')
const amounts=ref<Record<number,string>>({})
const busy = ref(false), uploading = ref(false), replacing=ref(false), loading = ref(false), error = ref('')
const locked = computed(() => busy.value || uploading.value || replacing.value || loading.value)
const checkingRed = computed(() => props.action==='redApprove' || props.action==='redDeny')
const selected = computed(() => props.detail.invoices.find(i=>checkingRed.value
  ? i.credits.some(c=>c.id===props.target) : i.id===props.target))
const credit = computed(() => checkingRed.value ? selected.value?.credits.find(c=>c.id===props.target) : undefined)
const original = computed(() => props.action==='red' ? selected.value : undefined)
const exchange = computed(() => original.value?.state==='settled')
const batch = computed(() => props.detail.batches.find(b=>b.id===props.target))
const eligible = computed(() => billable(props.detail.batches,original.value))
const sum = computed(() => batchIds.value.reduce((n,id)=>n+(parseCents(amounts.value[id] || '') ?? 0),0))
const hasFile = computed(() => ['contract','deliver','invoice','red'].includes(props.action))
const fileLabel = computed(() => props.action==='contract' ? '采购合同' : props.action==='deliver' ? '到货签收单'
  : props.action==='red' ? '红字发票原件' : '发票原件')
const title = computed(() => props.action==='claim' && selected.value?.state==='rejected' ? '补正重提' : actionLabels[props.action])
const rules = ref<PrecheckResult>()
const extras = computed(() => rules.value && selected.value ? extraRules(rules.value.requirements,selected.value) : [])
const slots = computed(() => rules.value && selected.value ? fileSpace(rules.value.requirements,selected.value) : 0)
const checklist = computed(() => materialProgress(files.value,extras.value))
const warn = computed(() => ['reject','refuse','deny','return','cancel','close','red','redApprove','redDeny'].includes(props.action))
const prompt = computed(() => {
  switch (props.action) {
    case 'close': return '将释放尚未使用的预占额度，结清后不能继续登记到货。'
    case 'cancel': return '将撤销采购申请并释放预占额度。'
    case 'pass': return '请对照合同原件核实签约主体、金额和风险条款后确认。'
    case 'accept': return '请核对实收货物、数量与签收单，验收通过后本批次可关联发票。'
    case 'verify': return '请核对发票、供应商和实收批次。核对通过后由申请人转报账。'
    case 'contract': return '提交后自动识别条款，交由财务审核。'
    case 'claim': return '原发票和制度适用的合同、签收单将自动带入，转报账不重复占用预算。'
    case 'red': return exchange.value ? '原票已核销。请同时提交红票和等额换开的蓝票，原归档和入账金额保持不变。' : '填写需冲减的金额，财务确认后恢复对应批次的可开票余额。'
    case 'redApprove': return credit.value?.replacementNo ? '请核实红票与换开蓝票等额、供应商与原票一致。' : '请核对红字发票、批次分摊和原票关联，确认后按分摊金额冲销。'
    case 'redDeny': return '请说明需要补正的原因，退回后原票金额保持不变。'
    default: return ''
  }
})
async function getRules() {
  const invoice = selected.value
  if (loading.value || !invoice) return
  loading.value = true
  error.value = ''
  try {
    rules.value = await precheck('procurement',invoice.netCents ?? invoice.amountCents)
    files.value = matchMaterials(files.value,extras.value)
  } catch (e) {
    rules.value = undefined
    error.value = errorText(e)
  } finally { loading.value = false }
}
onMounted(() => { if (props.action==='claim') void getRules() })
function select(id:number) {
  if (locked.value) return
  const ids = batchIds.value
  error.value = ''
  if (ids.includes(id)) batchIds.value = ids.filter(n=>n!==id)
  else if (ids.length<6) {
    const b=eligible.value.find(b=>b.id===id)
    if (!b) return
    amounts.value[id]=formatCents(b.limit).replace(/,/g,'')
    batchIds.value = [...ids,id]
  }
  else error.value = '一张发票最多对应 6 个批次。'
}
function useSum() {
  if (!locked.value) amount.value=formatCents(sum.value).replace(/,/g,'')
}
function build():PurchaseInput {
  const body:PurchaseInput = { action:props.action, version:props.detail.version, note:note.value.trim() }
  if (!body.note) throw Error('请填写办理说明。')
  if (hasFile.value) {
    if (files.value.length !== 1) throw Error('请上传一份'+fileLabel.value+'。')
    body.uploadId = files.value[0].id
  }
  if (props.action==='deliver' || props.action==='invoice' || props.action==='red') {
    const cents = parseCents(amount.value)
    if (!cents) throw Error('请填写准确金额，最多两位小数。')
    body.amountCents = cents
    if (props.action==='deliver') {
      if (!batchNo.value.trim() || !items.value.trim()) throw Error('请补全批次号和到货明细。')
      if (!validDay(date.value) || date.value>chinaDay()) throw Error('到货日期不能晚于今天。')
      Object.assign(body,{batchNo:batchNo.value.trim(),items:items.value.trim(),date:date.value})
    } else {
      if (props.action==='red' && !original.value?.canRed) throw Error('请刷新并核对原发票状态。')
      const issue=invoiceIssue(invoiceNo.value,cents,batchIds.value,props.detail.batches,amounts.value,original.value)
      if (issue) throw Error(issue)
      body.invoiceNo = invoiceNo.value.trim()
      body.allocations=batchIds.value.map(batchId=>({batchId,amountCents:parseCents(amounts.value[batchId])!}))
      if (exchange.value) {
        const blue=replacementNo.value.trim()
        if (!/^(?:\d{8}|\d{20})$/.test(blue) || [body.invoiceNo, original.value?.invoiceNo].includes(blue))
          throw Error('请填写与原票、红票不同的 8 位或 20 位换开蓝票号码。')
        if (replacements.value.length!==1 || replacements.value[0].id===body.uploadId) throw Error('请单独上传等额换开的蓝字发票。')
        body.replacementNo=blue
        body.replacementUploadId=replacements.value[0].id
      }
    }
  }
  if (['accept','refuse'].includes(props.action)) body.batchId = props.target
  if (['verify','deny','claim','red'].includes(props.action)) body.invoiceId = props.target
  if (checkingRed.value) body.creditId=props.target
  if (props.action==='claim') {
    if (!rules.value) throw Error('请重新读取材料清单。')
    if (rules.value.formal && !rules.value.confirmed) throw Error('当前分档尚未确认，请联系财务。')
    if (files.value.length>slots.value) throw Error('所有凭证合计不得超过 8 份，请核对补充材料。')
    const issue=materialIssue(files.value,extras.value)
    if (issue) throw Error(issue)
    body.ruleVersion=rules.value.ruleVersion
    body.attachmentIds=files.value.map(f=>f.id)
    body.materialCodes=files.value.map(f=>f.code!)
  }
  return body
}
async function submit() {
  if (locked.value) return
  busy.value = true
  error.value = ''
  try {
    const input=build()
    const cents=input.amountCents ?? credit.value?.amountCents
    const subject=[props.detail.no, input.invoiceNo ?? credit.value?.invoiceNo, cents ? '¥'+formatCents(cents) : ''].filter(Boolean).join(' · ')
    if (!await confirmAction(title.value,subject+'\n'+(prompt.value || '确认本次办理信息无误后提交。'),'确认提交',warn.value)) return
    emit('done',await purchaseAction(props.detail.id,input))
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}
</script>

<template>
  <view class="card">
    <view class="between">
      <view class="heading">{{ title }}</view>
      <button :disabled="locked" class="link" @tap="emit('back')">返回详情</button>
    </view>
    <view class="address">{{ detail.no }} · {{ detail.hall || detail.unit }} · {{ detail.supplier }}</view>
    <view v-if="batch && (action==='accept'||action==='refuse')" class="notice wrap">
      {{ batch.batchNo }} · ¥{{ formatCents(batch.amountCents) }}<view>{{ batch.items }}</view>
    </view>
    <view v-if="selected && (action==='verify'||action==='deny'||action==='claim'||action==='red'||checkingRed)" class="notice wrap">
      {{ action==='red'||checkingRed ? '原票' : '发票' }} {{ selected.invoiceNo }} · ¥{{ formatCents(selected.amountCents) }}
      <view v-if="selected.netCents!==selected.amountCents">净额 ¥{{formatCents(selected.netCents)}}</view>
      <view v-if="credit">红票 {{ credit.invoiceNo }} · −¥{{formatCents(credit.amountCents)}}</view>
      <view v-if="credit?.replacementNo">换开蓝票 {{credit.replacementNo}}</view>
    </view>
    <view v-if="prompt" class="hint tip">{{ prompt }}</view>
    <template v-if="action==='deliver'">
      <label id="purchase-batch-no" class="field">到货批次号<input v-model="batchNo" maxlength="40" :disabled="locked" placeholder="填写送货单编号或批次号" /></label>
      <view class="field">到货日期</view>
      <picker id="purchase-date" mode="date" :disabled="locked" :value="date" :end="chinaDay()" @change="date=$event.detail.value">
        <view class="between pick">{{ date }}<view class="chevron"/></view>
      </picker>
      <label id="purchase-items" class="field">到货明细<textarea v-model="items" maxlength="300" :disabled="locked" placeholder="按品名填写规格、数量、单价及验收要求" /></label>
    </template>
    <template v-if="action==='invoice'||action==='red'">
      <view class="field">{{ action==='red' ? '选择冲减批次' : '选择开票批次' }}</view>
      <view class="hint">可合并多个批次。每批默认填入剩余金额，分次办理时可修改。</view>
      <view v-for="b in eligible" :key="b.id">
      <button :id="'purchase-select-'+b.id" class="pick"
        :class="{chosen:batchIds.includes(b.id)}" :disabled="locked" @tap="select(b.id)">
        <view class="between"><text class="wrap">{{ batchIds.includes(b.id)?'✓ ':'' }}{{ b.batchNo }}</text> <text>可{{ action==='red' ? '冲' : '开' }} ¥{{ formatCents(b.limit) }}</text></view>
        <view class="address">{{ b.date }} · {{ b.items }}</view>
      </button>
      <label v-if="batchIds.includes(b.id)" :id="'purchase-allocate-'+b.id" class="field">
        本批{{ action==='red' ? '冲减' : '分摊' }}（元）
        <input type="digit" v-model="amounts[b.id]" maxlength="12" :disabled="locked" placeholder="0.00" />
        <view class="error" v-if="(parseCents(amounts[b.id]) || 0)>b.limit">已超过本批剩余金额</view>
      </label>
      </view>
      <view v-if="!eligible.length" class="notice warning">暂无可以对账的已验收批次。</view>
      <view class="between tip link"><text>已选 {{batchIds.length}} 批</text>合计 ¥{{ formatCents(sum) }}</view>
      <label id="purchase-invoice-no" class="field">{{action==='red' ? '红字发票号码' : '发票号码'}}<input v-model="invoiceNo" maxlength="20" :disabled="locked" placeholder="填写 8 位或 20 位数字" /></label>
    </template>
    <label v-if="action==='invoice'||action==='deliver'||action==='red'" id="purchase-action-amount" class="field">
      {{ action==='invoice' ? '发票价税合计' : action==='red' ? '红冲金额，填正数' : '本批金额' }}（元）
      <input v-model="amount" type="digit" maxlength="12" :disabled="locked" placeholder="0.00" />
    </label>
    <button v-if="sum" class="link tip" :disabled="locked" @tap="useSum">填入分摊合计 ¥{{formatCents(sum)}}</button>
    <view v-if="hasFile" class="section">
      <Attachments single editable :heading="fileLabel" :disabled="busy||replacing" :files="files" @change="files=$event" @busy="uploading=$event" />
    </view>
    <view v-if="exchange && files.length===1" class="section">
      <label id="purchase-replacement-no" class="field">换开蓝字发票号码<input v-model="replacementNo" maxlength="20" :disabled="locked" placeholder="填写 8 位或 20 位数字" /></label>
      <Attachments single editable heading="等额换开的蓝票" :disabled="busy||uploading" :files="replacements" @change="replacements=$event" @busy="replacing=$event" />
    </view>
    <view v-if="action==='claim'" class="section">
      <view class="between">
        <text class="heading">材料清单</text>
        <button class="link" :disabled="locked" @tap="getRules">{{ loading ? '读取中…' : '刷新' }}</button>
      </view>
      <template v-if="rules">
        <view class="hint">{{ rules.policyName }} · 第 {{ rules.ruleVersion }} 版</view>
        <view v-if="rules.formal && !rules.confirmed" class="notice warning">当前分档尚未确认，请联系财务。</view>
        <view v-for="r in checklist" :key="r.code" class="between tip">
          <text>{{ r.label }} · {{r.quantity}}</text><text class="hint">{{ r.issue || '已附 '+r.count+' 份' }}</text>
        </view>
        <view class="hint tip">系统带入 {{ 8-slots }} 份凭证，最多可再附 {{ slots }} 份。</view>
        <view v-if="(extras.length && slots > 0) || files.length" class="section">
          <Attachments heading="补充材料" editable :capacity="slots" :rules="extras" :disabled="busy||loading" :files="files"
            @change="files=matchMaterials($event,extras)" @busy="uploading=$event" />
        </view>
      </template>
    </view>
    <label id="purchase-action-note" class="field">
      {{action==='claim' && selected?.state==='rejected'?'补正说明':'办理说明'}}
      <textarea v-model="note" :disabled="locked" maxlength="500" :placeholder="warn?'请说明原因':'请填写本次办理或核对情况'" />
    </label>
    <view v-if="error" class="error">{{ error }}</view>
    <view class="row buttons">
      <button class="button secondary" :disabled="locked" @tap="emit('back')">取消办理</button>
      <button id="purchase-action-save" class="button" :disabled="locked" @tap="submit">{{ busy?'请稍候…':'确认提交' }}</button>
    </view>
  </view>
</template>

<style scoped>
@import './request-detail.css';
.tip { margin-top: 16rpx; }
.section { margin-top: 26rpx; border-top: 1px solid var(--line); padding-top: 24rpx; }
.pick { display: block; width: 100%; border-radius: 14rpx; padding: 18rpx 22rpx; background: #f5f8f8; margin-top: 12rpx; border: 1px solid var(--line); }
.between.pick { display: flex; }
.chosen { background: var(--mist); color: var(--brand); border-color: var(--brand); }
.field textarea { height: 140rpx; }
</style>
