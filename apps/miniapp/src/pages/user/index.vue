<script setup lang="ts">
import CampusButton from '@/components/CampusButton.vue'
import { useService } from '@/useService'
import { onShow } from '@dcloudio/uni-app'
import { computed, ref } from 'vue'
import { readDraft, discardDraft } from '@/draft'
import { changePassword, currentUser, errorText, logout, requireUser } from '@/api'
import { roleNames, validatePassword } from '@/office'
import { confirmAction } from '@/routing'
import { agentAccess } from '@/desk-services'

const { status, busy, summary, error, refresh } = useService()
const user = ref(currentUser())
const roles = computed(() => user.value?.roles.map(r => roleNames[r] || r).join(' · '))
const hasDraft = ref(false)
const changing = ref(false)
const saving = ref(false)
const current = ref('')
const next = ref('')
const repeat = ref('')
const issue = ref('')

onShow(() => {
  user.value = requireUser()
  hasDraft.value = Boolean(readDraft())
})
async function clearDraft() {
  if (await confirmAction('删除本机草稿', '删除后无法恢复，确定删除吗？', '删除', true)) {
    if (discardDraft()) hasDraft.value = false
  }
}

function resetForm() {
  current.value = next.value = repeat.value = issue.value = ''
  changing.value = !changing.value
}

async function updatePassword() {
  if (saving.value) return
  issue.value = ''
  if (!current.value || !validatePassword(next.value)) {
    issue.value = '请填写原密码，新密码为 10 至 64 位，最多 72 字节。'
    return
  }
  if (repeat.value !== next.value || next.value === current.value) {
    issue.value = repeat.value !== next.value ? '两次输入的新密码不一致。' : '新密码不能与原密码相同。'
    return
  }
  saving.value = true
  try {
    await changePassword(current.value, next.value)
    resetForm()
    uni.reLaunch({ url: '/pages/login/index?changed=1' })
  } catch (e) {
    issue.value = errorText(e)
  } finally {
    saving.value = false
  }
}

async function exit() {
  if (saving.value || !await confirmAction('退出登录', '本机草稿会留在设备上，云草稿可登录同一账号后继续填写。', '退出')) return
  saving.value = true
  try {
    await logout()
    if (!currentUser()) uni.reLaunch({ url: '/pages/login/index' })
  } catch {
    if (!currentUser()) uni.reLaunch({ url: '/pages/login/index?offline=1' })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <view v-if="user" class="sheet">
    <view class="card row">
      <view class="avatar"><image src="/static/user-selected.png" /></view>
      <view class="wrap">
        <view class="heading">{{ user.name }}</view>
        <view class="hint">{{ user.unitName }} · {{ user.username }}</view>
        <view class="link">{{ roles }}</view>
      </view>
    </view>
    <view class="card">
      <navigator id="user-messages" class="between" hover-class="pressed" url="/pages/messages/index">
        <view class="heading">业务消息</view><view class="chevron" />
      </navigator>
      <navigator id="user-wechat" class="between settings" hover-class="pressed" url="/pages/wechat/index">
        <view class="heading">微信绑定与订阅</view><view class="chevron" />
      </navigator>
      <navigator v-if="agentAccess(user)" id="user-agents" class="between settings" hover-class="pressed" url="/pages/agents/index">
        <view class="heading">智能体中心</view><view class="chevron" />
      </navigator>
    </view>
    <view v-if="user.roles.includes('teacher')" class="card">
      <navigator id="user-drafts" url="/pages/drafts/index" class="between" hover-class="pressed">
        <view class="heading">报账草稿箱</view><view class="chevron" />
      </navigator>
      <view class="hint privacy">与电脑端同步，可继续填写或补件。</view>
    </view>
    <view v-if="user.roles.includes('teacher') && hasDraft" class="card">
      <view class="between">
        <view class="heading">本机草稿</view>
        <button v-if="hasDraft" class="remove" hover-class="pressed" @tap="clearDraft">删除</button>
      </view>
      <navigator v-if="hasDraft" url="/pages/precheck/index?draft=1" class="between info link" hover-class="pressed">
        继续填写报账单 <view class="chevron" />
      </navigator>
      <view class="hint privacy">{{ hasDraft ? '本机保存一份草稿，提交前请核对凭证。' : '此账号在本机暂无草稿。' }}</view>
    </view>
    <view class="card">
      <view class="between">
        <view class="heading">账号安全</view>
        <button class="link" :disabled="saving" hover-class="pressed" @tap="resetForm">{{ changing ? '取消' : '修改密码' }}</button>
      </view>
      <template v-if="changing">
        <label class="field">原密码<input v-model="current" password maxlength="64" :disabled="saving" placeholder="请输入原密码" /></label>
        <label class="field">新密码<input v-model="next" password maxlength="64" :disabled="saving" placeholder="10 至 64 位，最多 72 字节" /></label>
        <label class="field">确认新密码<input v-model="repeat" password maxlength="64" :disabled="saving" placeholder="请再次输入新密码" /></label>
        <view v-if="issue" class="error">{{ issue }}</view>
        <view class="actions"><CampusButton block type="primary" :loading="saving" @click="updatePassword">更新密码并重新登录</CampusButton></view>
      </template>
    </view>
    <view v-if="error || !user.roles.includes('teacher')" class="card">
      <view class="between">
        <view class="heading">服务连接</view>
        <button class="link" :disabled="busy" @tap="refresh" hover-class="pressed">{{ busy ? '检测中' : '重新检测' }}</button>
      </view>
      <view class="row info">
        <view class="dot" :class="{ online: status }" />
        {{ summary }}
      </view>
      <view v-if="status && user.roles.includes('teacher')" class="hint">{{ status.rulesReady ? '正式材料规则已全部核定' : '正式材料规则尚未全部核定，请查看报账时对应金额档的提示。' }}</view>
      <view v-if="error" class="error">{{ error }}</view>
    </view>
    <button class="card exit" :disabled="saving" hover-class="pressed" @tap="exit">退出登录</button>
  </view>
</template>

<style scoped>
.avatar { width: 94rpx; height: 94rpx; margin-right: 26rpx; background: var(--mist); border-radius: 50%; display: flex; flex-shrink: 0; align-items: center; justify-content: center; }
.avatar image { width: 56rpx; height: 56rpx; }
.info { margin: 24rpx 0 6rpx; }
.settings { margin-top: 26rpx; padding-top: 26rpx; border-top: 1px solid var(--line); }
.remove, .exit { color: #ad412a; }
.exit { width: 100%; text-align: center; padding: 26rpx; }
.privacy { margin-top: 20rpx; }
</style>
