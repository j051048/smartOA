<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import { ChevronRight, RefreshCw } from '@lucide/vue'
import { errorText, request } from './api'
import type { Claim } from './office'
import { approvalPath } from './reimbursement'
import { signLabel } from '../../shared/claim-flow'
import { basisLabel, lastOpinion, lineAlert, money, rowTitle, signals, quickEligible, voucherBanner, type Brief, type Light } from '../../shared/approval-brief'
import AnnotatedPage from './AnnotatedPage.vue'

const props = defineProps<{ claim:Claim; finance:boolean; contract:boolean }>()
const emit = defineEmits<{ jump:[Light['key']]; update:[Light[],boolean,boolean?] }>()
const data = shallowRef<Brief>()
const lights = computed(() => data.value ? signals(data.value) : [])
const attention = computed(()=>lights.value.filter(item=>item.tone==='red'||item.tone==='amber'))
const firstCheck = computed(()=>attention.value.find(canJump))
const issue = ref('')
const last = computed(() => lastOpinion(props.claim))
const picked = ref(0)
const active = ref('')
const viewer = ref<InstanceType<typeof AnnotatedPage>>()
const file = computed(() => data.value?.receiptPages.find(r => r.id === picked.value))
const marks = computed(() => file.value?.lines.map((l,i) => ({
  key:String(i), e:{page:l.page,line:l.line,box:l.box,text:l.name,confidence:0},
  finding:{ code:'receipt-'+i, title:rowTitle(l,data.value!), level:lineAlert(l,data.value!) ? 'high' as const : 'low' as const },
})) || [])
const locations = computed(() => marks.value.filter(m => m.e.page > 0))
const banner = computed(() => file.value && data.value ? {text:voucherBanner(file.value.lines,data.value),
  tone:marks.value.some(m => m.finding.level === 'high') ? 'high' : 'manual'} : undefined)
function select(k:string) {
  if (k && !marks.value[Number(k)]?.e.page) return
  active.value = k
  if (k) viewer.value?.locate(marks.value[Number(k)].e.page)
}
function canJump(l:Light) {
  if (l.key === 'contract') return props.contract
  return props.finance || (l.key === 'voucher' && !!data.value?.receiptPages.length)
}
function jump(l:Light) {
  if (!props.finance && l.key === 'voucher') picked.value = data.value?.receiptPages[0]?.id || 0
  else emit('jump',l.key)
}
let timer:ReturnType<typeof setTimeout> | undefined
let seq = 0
async function reload() {
  const n = ++seq
  clearTimeout(timer)
  issue.value = ''
  try {
    const next = await request<Brief>('claims/' + props.claim.id + '/brief')
    if (seq !== n) return
    if (next.id !== props.claim.id || next.revision !== props.claim.revision) throw new Error()
    if (JSON.stringify(next.receiptPages) !== JSON.stringify(data.value?.receiptPages)) picked.value = 0
    data.value = next
    emit('update',lights.value,quickEligible(next),next.late)
    if (next.waiting) timer = setTimeout(reload,4000)
  } catch (e) {
    if (seq === n) { issue.value = errorText(e); data.value = undefined; picked.value = 0; emit('update',[],false) }
  }
}
defineExpose({reload})
onMounted(reload)
onUnmounted(() => { seq++; clearTimeout(timer) })
</script>

<template>
  <section id="approval-brief" aria-label="审批摘要">
    <header><b>审批摘要</b>
      <span v-if="claim.budget">{{ claim.budget.projectName }} · 本笔处理后余额 {{ money(claim.budget.availableAfterCents) }}
        <b v-if="claim.budget.warning" class="warn">预算预警</b></span>
      <button class="action-link" @click="reload"><RefreshCw :size="14" /> 刷新摘要</button>
    </header>
    <p v-if="issue" role="alert" class="error">{{ issue }}</p>
    <p v-else-if="!data">正在核对本版材料…</p>
    <template v-else>
      <div v-if="attention.length" role="status" class="attention">
        {{attention.length}} 项需关注 · {{attention.map(item=>item.title).join('、')}}
        <button type="button" class="action-link" v-if="firstCheck" @click="jump(firstCheck)">定位到{{firstCheck.title}}</button>
      </div>
      <div class="signals">
        <button v-for="l in lights" :key="l.key" :data-section="l.key" :class="l.tone" :disabled="!canJump(l)" @click="jump(l)">
          <span><i />{{ l.title }}<ChevronRight v-if="canJump(l)" :size="14" /></span>
          <b>{{ l.text }}</b>
        </button>
      </div>
      <div v-if="last" class="prior">{{ signLabel(approvalPath[last.stage-1], last.kind) }} · {{ last.actorName }}　{{ last.opinion || '未填写意见' }}</div>
      <div v-if="data.receipts" class="receipts">签收预警依据　{{ basisLabel(data) }} ≥ {{ money(data.thresholdCents) }}
        <template v-if="!finance">
          <button v-for="r in data.receiptPages" :key="r.id" class="action-link" @click="active=''; picked = picked === r.id ? 0 : r.id">
            {{ picked === r.id ? '收起' : '查验' }} · {{ r.name }}</button>
        </template>
      </div>
      <div v-if="file" class="inspect">
        <div class="rows">
          <b>{{ file.name }}</b>
          <div v-if="!marks.length">未识别出明细，请核对原件。</div>
          <button v-for="(mark,i) in marks" :key="mark.key" :disabled="!mark.e.page" :class="{red:mark.finding.level==='high', chosen:mark.key===active}" @click="select(mark.key)">
            {{ mark.finding.level === 'high' ? '预警 · ' : '' }}{{ mark.finding.title }}
            <small>数量 {{ file.lines[i].quantity || '待核' }} · 行合计 {{ money(file.lines[i].amountCents) }} · {{ mark.e.page ? '第 ' + mark.e.page + ' 页' : '人工补录' }}</small>
          </button>
        </div>
        <AnnotatedPage :key="file.id" ref="viewer" :claim-id="claim.id" :file-id="file.id" :pages="file.pages" :banner="banner" :active="active" :items="locations" voucher receipt @select="select" />
      </div>
    </template>
  </section>
</template>

<style scoped>
.attention{font-size:13px;color:#805016;padding:8px 0;display:flex;gap:12px;flex-wrap:wrap}
#approval-brief { container-type:inline-size; margin:14px 0; border-block:1px solid var(--line); padding:14px 0; color:#213e49; }
header,.receipts,.signals span { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
header span,.receipts { font-size:13px; color:#546779; }
header button,.signals svg { margin-left:auto; }
.receipts,.prior { margin-top:10px; }
.prior { font-size:14px; white-space:pre-line; line-height:1.55; }
.signals { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; margin-top:12px; }
@container (max-width:780px) { .signals { grid-template-columns:repeat(2,minmax(0,1fr)); } }
.signals button,.rows button { color:#425873; background:#f0f4f8; border-radius:8px; padding:12px; text-align:left; line-height:1.45; min-width:0; }
.signals button:disabled { opacity:1; cursor:default; }
.signals span { margin-bottom:5px; font-size:12px; }
.signals i { width:8px; height:8px; border-radius:50%; background:currentColor; }
.signals .red,.rows .red { color:#ac2939; background:#fff0f1; }
.signals .amber { color:#8a4b10; background:#fff4df; }
.signals .green { color:#00634e; background:#e6f6f0; }
.signals button:enabled:hover,.rows button:hover,.rows .chosen { box-shadow:inset 0 0 0 1px currentColor; }
.inspect { margin-top:14px; display:grid; gap:12px; grid-template-columns:minmax(165px,32%) minmax(0,1fr); }
.rows button { display:block; margin-top:5px; width:100%; }
.rows small { display:block; margin-top:4px; }
@media(max-width:650px) { .inspect {display:block} .rows{max-height:180px;overflow:auto} }
</style>
