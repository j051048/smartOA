<script setup lang="ts">
import { computed, ref } from 'vue'
import Attachments from './Attachments.vue'
import { errorText, listProviders, repairAction } from '@/api'
import { formatCents, parseCents } from '@/domain'
import type { Attachment } from '@/office'
import { actionIssue, actionLabel, reasonRequired, type Provider, type Repair, type RepairAction, type RepairInput } from '@/repairs'
import { confirmAction } from '@/routing'

const props = defineProps<{ item: Repair }>()
const emit = defineEmits<{ changed: [item: Repair, action: RepairAction]; invalid: [message: string] }>()
const action = ref<RepairAction>()
const providers = ref<Provider[]>([])
const picked = ref(0)
const amount = ref('')
const basis = ref('')
const note = ref('')
const files = ref<Attachment[]>([])
const error = ref('')
const busy = ref(false)
const uploading = ref(false)
const locked = computed(() => busy.value || uploading.value)
const selected = computed(() => providers.value.find(p => p.id === picked.value))
const reason = computed(() => !!action.value && reasonRequired.includes(action.value))
const noteLabel = computed(() => action.value === 'progress' ? '当前进度' : action.value === 'quote' ? '费用明细' : action.value === 'finish' ? '维修记录'
  : reason.value && action.value ? actionLabel(action.value, props.item) + '原因' : '处理说明（选填）')
const placeholder = computed(() => action.value === 'progress' ? '已完成的工作、待处理事项及预计完工时间'
  : action.value === 'quote' ? '例如，替换配件 320 元，人工费 100 元'
  : action.value === 'finish' ? '说明故障原因、维修内容和测试结果' : reason.value ? '请说明原因，方便后续处理' : '可补充办理意见或注意事项')
const hints: Partial<Record<RepairAction, string>> = {
  progress: '反馈将记入工单，不改变当前报价、办理环节和截止时间。',
  assign: '改派后原维修员将失去访问权，费用需重新申报。', free: '本次维修不收费，后续增项须先报批。',
  quote: '提交后待使用部门负责人批准。变价期间暂停施工，获批后才可继续。',
  approve: '批准后可以施工。正式报账提交时才占用经费。', finish: '请确认实际费用与批复一致。如需变价，请先申报费用。',
  confirm: '请核对维修效果和完工照片。收费工单验收后可转报账。',
  convert: '批复金额和完工凭据会自动带入报账草稿，正式提交时再占用经费。',
  reject: '驳回将终止本次工单。', terminate: '终止后无法继续维修。',
  decline: '拒接后将交回行政重新派单，你将无法再查看此工单。',
}

async function begin(next?: RepairAction) {
  if (locked.value) return
  if (action.value && (note.value || amount.value || basis.value || files.value.length || picked.value)
    && !await confirmAction('放弃本次填写', '清除本次尚未提交的内容和附件选择？', '放弃', true)) return
  action.value = next
  amount.value = basis.value = note.value = error.value = ''
  files.value = []
  picked.value = 0
  providers.value = []
  if (next !== 'assign') return
  busy.value = true
  try {
    providers.value = (await listProviders()).filter(p => p.available && (p.id !== props.item.providerId || props.item.followup?.needsReassign))
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

async function commit() {
  if (!action.value || locked.value) return
  const step = action.value
  const item = props.item
  const payload: RepairInput = { version: item.version, action: step, note: note.value.trim() }
  if (step === 'assign') payload.providerId = picked.value
  if (step === 'quote') {
    payload.amountCents = parseCents(amount.value) ?? 0
    payload.basis = basis.value.trim()
  }
  if (step === 'finish' || step === 'quote' || step === 'progress') payload.attachmentIds = files.value.map(f => f.id)
  error.value = actionIssue(item, payload, providers.value)
  if (error.value) return
  busy.value = true
  try {
    const label = actionLabel(step, item)
    const amountDue = step === 'quote' ? payload.amountCents : ['approve', 'confirm', 'finish', 'convert'].includes(step) ? item.amountCents : 0
    const extra = amountDue ? ' · ¥' + formatCents(amountDue) : selected.value ? ' · ' + selected.value.name : ''
    if (!await confirmAction(label, item.no + extra + '。' + (hints[step] || '确认提交本次处理结果？'), '确认', reason.value)) return
    const result = await repairAction(item.id, payload)
    emit('changed', result, step)
  } catch (e) {
    const status = (e as { status?: number })?.status
    if (status === 403 || status === 409) emit('invalid', errorText(e))
    else error.value = errorText(e)
  } finally { busy.value = false }
}
defineExpose({ editing: () => !!action.value })
</script>

<template>
  <view class="card">
    <view v-if="!action">
      <view class="heading">处理工单</view>
      <view v-if="item.actions.includes('free')" class="hint caption">先检查现场，收费维修须在开工前获得批准。</view>
      <view class="steps">
        <button v-for="(step,i) in item.actions" :key="step" :id="'repair-act-' + step"
          :class="{ primary: i === 0, danger: reasonRequired.includes(step) }" hover-class="pressed" @tap="begin(step)">
          {{ actionLabel(step, item) }}
        </button>
      </view>
    </view>
    <template v-else>
      <view class="between">
        <view class="heading">{{ actionLabel(action, item) }}</view>
        <button class="link" :disabled="locked" @tap="begin()">取消</button>
      </view>
      <view v-if="hints[action]" class="notice" :class="{ warning: reason }">{{ hints[action] }}</view>
      <template v-if="action === 'assign'">
        <view v-if="!providers.length" class="hint caption">{{ busy ? '正在读取维保名册…' : '暂无可用人员，请在 Web 端核对名册、合同有效期及账号。' }}</view>
        <button v-for="p in providers" :key="p.id" :data-provider-id="p.id" class="person between"
          :class="{ picked: picked === p.id }" :disabled="locked" hover-class="pressed" @tap="picked = p.id">
          <view class="info">
            <view>{{ p.name }} · {{ p.kind === 'internal' ? '校内维修员' : p.company }}</view>
            <view class="hint">{{ p.contact }} {{ p.phone }}</view>
            <view v-if="p.expiresOn" class="hint">有效期至 {{ p.expiresOn }}</view>
          </view>
          <text class="radio">{{ picked === p.id ? '✓' : '' }}</text>
        </button>
      </template>
      <label v-if="action === 'quote'" class="field" id="repair-amount">
        报价总额（元）
        <input v-model="amount" type="digit" :disabled="locked" placeholder="0.00" maxlength="12" />
      </label>
      <label class="field" id="repair-note">
        <view class="between">{{ noteLabel }}<text class="hint">{{ note.length }} / 500</text></view>
        <textarea v-model="note" :disabled="locked" :placeholder="placeholder" maxlength="500" />
      </label>
      <label v-if="action === 'quote'" class="field" id="repair-basis">
        费用依据
        <textarea v-model="basis" :disabled="locked" placeholder="说明维保合同条款、询价记录或材料单价来源" maxlength="500" />
      </label>
      <view v-if="action === 'quote' || action === 'finish' || action === 'progress'" class="caption">
        <Attachments :heading="action === 'progress' ? '进度照片（选填）' : action === 'quote' ? '现场照片' : '完工照片'" :files="files" editable photos-only :optional-photos="action === 'progress'" :disabled="locked"
          @change="files = $event" @busy="uploading = $event" />
      </view>
      <view v-if="error" class="error">{{ error }}</view>
      <button id="repair-confirm" class="primary actions" :disabled="locked" hover-class="pressed" @tap="commit">
        {{ busy ? '请稍候…' : '确认并提交' }}
      </button>
    </template>
  </view>
</template>

<style scoped>
.steps { display: flex; gap: 14rpx; flex-wrap: wrap; margin-top: 24rpx; }
.steps button, .primary { padding: 22rpx 12rpx; text-align: center; border-radius: 16rpx; font-weight: 600; }
.steps button { flex: 1; min-width: 168rpx; color: var(--brand); background: var(--mist); }
.steps .primary, .primary { background: var(--brand); color: white; }
.steps .danger { color: #99452a; background: #fff0e1; }
.caption, .person { margin-top: 22rpx; }
.person { width: 100%; text-align: left; padding: 18rpx 22rpx; border: 1px solid var(--line); border-radius: 16rpx; }
.person.picked { border-color: var(--brand); background: var(--mist); }
.radio { border-radius: 50%; width: 38rpx; height: 38rpx; border: 1px solid #b5c8bf; text-align: center; line-height: 36rpx; }
.picked .radio { background: var(--brand); color: white; border-color: var(--brand); }
.info { flex: 1; min-width: 0; overflow-wrap: anywhere; margin-right: 16rpx; }
button[disabled] { opacity: .6; }
</style>
