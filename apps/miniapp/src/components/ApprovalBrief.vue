<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { onHide, onShow } from '@dcloudio/uni-app'
import { request, errorText } from '@/api'
import { stages, type Claim } from '@/office'
import { signLabel } from '../../../shared/claim-flow'
import type { ContractDocument } from '@/contracts'
import { basisLabel, lastOpinion, lineAlert, money, phrases, rowTitle, signals, voucherBanner, type Brief, type BriefReceipt } from '../../../shared/approval-brief'
import ContractViewer from './ContractViewer.vue'

const props = defineProps<{ claim: Claim; revisionKey?: number; reviewing?:boolean }>()
const emit = defineEmits<{ phrase: [text:string]; late:[blocked:boolean]; jump:[target:string] }>()
const data = shallowRef<Brief>()
const issue = ref('')
const lights = computed(() => data.value ? signals(data.value) : [])
const last = computed(() => lastOpinion(props.claim))
const expanded = ref(false)
const view = shallowRef<{ doc:ContractDocument; page:number; line:number; code:string; banner:string }>()
let timer: ReturnType<typeof setTimeout> | undefined
let ticket = 0
let hidden = false
function stop() { ticket++; clearTimeout(timer); view.value = undefined }
async function refresh() {
  if (hidden) return
  const key = ++ticket
  clearTimeout(timer)
  issue.value = ''
  try {
    const next = await request<Brief>('/claims/' + props.claim.id + '/brief')
    if (key !== ticket) return
    if (next.id !== props.claim.id || next.revision !== props.claim.revision) throw new Error('单据已变更，请重新打开')
    data.value = next
    emit('late',next.late)
    if (next.waiting) timer = setTimeout(refresh, 4000)
  } catch (error) {
    if (key === ticket) { data.value = undefined; issue.value = errorText(error); view.value = undefined }
  }
}
watch(() => [props.claim.id,props.revisionKey], () => { stop(); data.value = undefined; void refresh() }, { immediate:true })
onHide(() => { hidden = true; stop() })
onShow(() => { if (hidden) { hidden = false; void refresh() } })
onUnmounted(stop)
function locate(file:BriefReceipt, i:number) {
  const b = data.value
  if (!b || !file.lines[i]?.page) return
  const doc:ContractDocument = { id:file.id, name:file.name, pages:file.pages, state:'ready', review:null, error:null,
    analysis:{ partyA:null,partyB:null,schoolRole:'unknown',amountCents:null,notices:[],
      findings:file.lines.map((r,n) => ({
        code:String(n), title:rowTitle(r,b),level:lineAlert(r,b) ? 'high' as const : 'low' as const,
        reason:'数量 ' + (r.quantity || '待核对') + ' · 单价 ' + money(r.unitPriceCents) + ' · 行合计 ' + money(r.amountCents),
        suggestion:'请核对签收原件及本次审批依据。',
        evidence:[{page:r.page,line:r.line,box:r.box,confidence:0,text:r.name}],
      })).filter(f => f.evidence[0].page > 0) } }
  view.value = { doc, page:file.lines[i].page, line:file.lines[i].line, code:String(i), banner:voucherBanner(file.lines,b) }
}
</script>

<template>
  <view id="approval-brief" class="card">
    <view class="between"><text class="heading">审批摘要</text><button class="link refresh" @tap="refresh">刷新</button></view>
    <view v-if="issue" class="error">{{ issue }}</view>
    <view v-else-if="!data" class="hint row">正在核对本版材料…</view>
    <template v-else>
      <view class="lights">
        <view v-for="l in lights" :key="l.key" class="signal" :class="l.tone">
          <view class="label"><text class="dot" />{{ l.title }}</view>
          <view class="wrap">{{ l.text }}</view>
        </view>
      </view>
      <view v-if="claim.budget" class="hint row wrap">{{ claim.budget.projectName }} · 本笔处理后余额 {{ money(claim.budget.availableAfterCents) }}{{ claim.budget.warning ? ' · 预算预警' : '' }}</view>
      <view v-if="data.receipts" class="hint row">预警依据 · {{ basisLabel(data) }} ≥ {{ money(data.thresholdCents) }}</view>
      <button v-if="data.receiptPages.length" class="link receipt-link" @tap="expanded = !expanded">{{ expanded ? '收起签收明细' : '查验签收明细与原文' }}</button>
      <template v-if="expanded">
        <view v-for="file in data.receiptPages" :key="file.id" class="file">
          <view class="wrap">{{ file.name }}</view>
          <view v-if="!file.lines.length" class="hint">无可定位明细，请查看原件。</view>
          <button v-for="(row,i) in file.lines" :key="i" class="between wrap line" :disabled="!row.page" :class="{ danger:lineAlert(row,data) }" @tap="locate(file,i)">
            <text>{{ lineAlert(row,data) ? '预警 · ' : '' }}{{ rowTitle(row,data) }}</text><text>{{ row.page ? '原文 ›' : '人工补录' }}</text>
          </button>
        </view>
      </template>
    </template>
    <view v-if="last" class="prior wrap">{{ signLabel(stages[last.stage-1], last.kind) }} · {{ last.actorName }}　{{ last.opinion || '未填写意见' }}</view>
    <view v-if="reviewing || claim.canDecide" class="between prior">
      <button v-if="reviewing" class="link refresh" @tap="emit('jump','#financial-checks')">前往财务核查 ↓</button>
      <button v-if="claim.canDecide" class="link refresh" @tap="emit('jump','#approval-opinion')">填写审批意见 ↓</button>
    </view>
    <view v-if="claim.canDecide" class="phrases">
      <button v-for="text in phrases" :key="text" @tap="emit('phrase', text)">{{ text }}</button>
    </view>
    <ContractViewer v-if="view" :claim-id="claim.id" :doc="view.doc" :initial="view" :banner="view.banner" brief @close="view = undefined" />
  </view>
</template>

<style scoped>
.lights { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12rpx; margin-top:18rpx; }
.signal { background:#f2f5f8; color:#50647a; padding:16rpx 18rpx; border-radius:14rpx; font-size:26rpx; font-weight:600; }
.red,.danger { color:#ae273b; background:#ffeff0; }
.amber { color:#904810; background:#fff4df; }
.green { color:#056353; background:#e5f7ef; }
.label { display:flex; align-items:center; font-size:23rpx; margin-bottom:5rpx; font-weight:400; }
.dot { background:currentColor; width:12rpx; height:12rpx; border-radius:50%; margin-right:10rpx; }
.row,.file,.prior,.phrases { margin-top:16rpx; }
.prior,.file { border-top:1px solid #e1eae8; padding-top:16rpx; font-size:26rpx; }
.phrases { display:flex; flex-wrap:wrap; gap:12rpx; }
.phrases button { padding:12rpx 14rpx; background:#edf6f5; color:#0e685e; font-size:24rpx; border-radius:10rpx; margin:0; }
.refresh,.receipt-link,.line { font-size:26rpx; padding:12rpx 0; }
.line { width:100%; text-align:left; min-height:76rpx; }
.line text:last-child { flex-shrink:0; }
</style>
