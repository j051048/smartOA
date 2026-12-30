<script setup lang="ts">
import { computed, ref } from 'vue'
import { errorText, listSigners } from '@/api'
import { stages, type Claim } from '@/office'
import { flowGroups, signRequest, type Signer, type SignRequest } from '../../../shared/claim-flow'

const props = defineProps<{ claim: Claim; disabled: boolean; open: boolean; error: string }>()
const emit = defineEmits<{ add: [body: SignRequest, person: Signer]; editing: [active: boolean] }>()
const groups = computed(() => flowGroups(props.claim, stages))
const loading = ref(false)
const issue = ref('')
const selected = ref(-1)
const candidates = ref<Signer[]>([])
const options = computed(() => candidates.value.map(p => p.name + ' · ' + p.unitName + '（' + p.id + '）'))
const reason = ref('')
const body = computed(() => signRequest(props.claim, candidates.value[selected.value]?.id, reason.value))

async function start() {
  if (!props.claim.canDecide || props.disabled || props.open || loading.value) return
  emit('editing', true)
  issue.value = reason.value = ''
  selected.value = -1
  candidates.value = []
  loading.value = true
  try {
    const result = await listSigners(props.claim.id)
    candidates.value = result.items
  } catch (e) { issue.value = errorText(e) }
  finally { loading.value = false }
}
function submit() {
  const person = candidates.value[selected.value]
  if (person && body.value && props.open && !props.disabled) emit('add', body.value, person)
}
</script>

<template>
  <view v-if="groups.length" id="claim-flow" class="card">
    <view class="between">
      <text class="heading">审批进度</text>
      <button v-if="claim.canDecide && !open" id="claim-add-signer" class="link add" :disabled="disabled" @tap="start">＋ 加签</button>
    </view>
    <view class="hint wrap">{{ claim.flow?.ruleName }}<text v-if="claim.flow?.ruleVersion"> · V{{ claim.flow.ruleVersion }}</text></view>
    <view v-for="group in groups" :key="group.stage" class="stage" :class="group.state">
      <view class="between">
        <text class="label">{{ group.name }}</text><text class="hint">{{ group.progress }}</text>
      </view>
      <view v-for="(member, index) in group.members" :key="index" class="member">
        <view class="between">
          <view class="wrap">{{ member.name }} <text v-if="group.members.length > 1" class="hint">· {{ member.role }}</text></view>
          <text class="status" :class="member.state">{{ member.status }}</text>
        </view>
        <view v-if="member.reason" class="hint wrap">加签原因　{{ member.reason }}</view>
      </view>
    </view>
    <view v-if="open && claim.canDecide" class="form">
      <view class="label">加签 · {{ stages[claim.stage - 1] }}</view>
      <view class="hint">你仍需审批。本环节所有人同意后才能流转。如有临时代理，实际办理人见审批进度。</view>
      <view v-if="loading" class="notice">正在读取同岗位人员…</view>
      <view v-else-if="issue" class="error wrap">{{ issue }}</view>
      <view v-else-if="!options.length" class="notice">当前环节暂无符合条件的加签人。</view>
      <template v-else>
        <picker id="claim-signer" mode="selector" :disabled="disabled" :range="options" :value="selected < 0 ? 0 : selected"
          @change="selected = Number($event.detail.value)">
          <view class="between choice">
            <text class="wrap">{{ selected < 0 ? '请选择同岗位人员' : options[selected] }}</text><view class="chevron" />
          </view>
        </picker>
        <label class="field">加签原因
          <textarea id="claim-sign-reason" v-model="reason" maxlength="200" :disabled="disabled"
            placeholder="请说明需要共同核对的事项，最多 200 字" />
        </label>
      </template>
      <view v-if="error" class="error wrap">{{ error }}</view>
      <view class="between buttons">
        <button class="link" :disabled="disabled || loading" @tap="emit('editing', false)">取消</button>
        <button v-if="options.length" id="claim-sign-submit" class="send" :disabled="disabled || !body" @tap="submit">发起加签</button>
      </view>
    </view>
  </view>
</template>

<style scoped>
#claim-flow { margin: 22rpx 0; }
.add { padding: 14rpx 2rpx 14rpx 26rpx; }
.stage { padding: 8rpx 0 8rpx 20rpx; margin-top: 22rpx; border-left: 5rpx solid var(--line); }
.stage.approved { border-color: var(--brand); }
.stage.pending { border-color: #377dc6; }
.stage.rejected { border-color: #c56037; }
.label { font-weight: 650; }
.member { margin-top: 6rpx; }
.status { flex-shrink: 0; color: var(--muted); font-size: 25rpx; margin-left: 14rpx; }
.status.approved { color: var(--brand); }
.status.pending { color: #245995; }
.status.rejected { color: #a2421e; }
.form { border-top: 1px solid var(--line); margin-top: 22rpx; padding-top: 24rpx; }
.choice { background: #f5f8f8; padding: 20rpx 26rpx; border-radius: 12rpx; margin-top: 20rpx; }
.choice .chevron { flex-shrink: 0; }
.buttons { margin-top: 24rpx; }
.buttons button { text-align: center; flex: 1; padding: 18rpx; }
.send { background: var(--brand); color: white; border-radius: 12rpx; }
.send[disabled] { opacity: .5; }
</style>
