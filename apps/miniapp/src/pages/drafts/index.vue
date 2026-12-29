<script setup lang="ts">
import { ref } from 'vue'
import { onLoad, onPullDownRefresh, onShow } from '@dcloudio/uni-app'
import { deleteClaimDraft, errorText, listClaimDrafts, requireUser } from '@/api'
import { localTime } from '@/office'
import { categories, formatCents, type Category } from '@/domain'
import { readDraft, type CloudDraft } from '@/draft'
import { confirmAction } from '@/routing'

const drafts = ref<CloudDraft[]>([])
const scan = ref('')
onLoad(query => {
  if (query?.scan === 'invoice') {
    scan.value = '&scan=invoice'
    uni.setNavigationBarTitle({ title: '选择要添加发票的草稿' })
  }
})
const local = ref(false)
const busy = ref(false)
const issue = ref('')
function label(category: Category) {
  return categories.find(item => item.code === category)?.label
}

async function refresh() {
  if (busy.value) return
  const user = requireUser()
  if (!user) return
  busy.value = true
  issue.value = ''
  try {
    if (!user.roles.includes('teacher')) throw new Error('仅经办教师可查看报账草稿。')
    local.value = !!readDraft()
    drafts.value = await listClaimDrafts()
  } catch (error) {
    drafts.value = []
    issue.value = errorText(error)
  } finally {
    busy.value = false
  }
}

async function remove(item: CloudDraft) {
  if (busy.value) return
  busy.value = true
  issue.value = ''
  try {
    if (!await confirmAction('删除云草稿', '所有设备将同步删除这份草稿。已提交的单据和原凭证不受影响。', '删除', true)) return
    await deleteClaimDraft(item.id, { version: item.version })
    drafts.value = drafts.value.filter(row => row.id !== item.id)
    uni.showToast({ title: '已删除云草稿', icon: 'none' })
  } catch (error) {
    issue.value = errorText(error) + ' 请刷新草稿箱后重试。'
  } finally {
    busy.value = false
  }
}
onShow(refresh)
onPullDownRefresh(async () => {
  try { await refresh() } finally { uni.stopPullDownRefresh() }
})
</script>

<template>
  <view class="sheet">
    <view class="between top">
      <navigator class="new" :url="scan ? '/pages/precheck/index?scan=invoice' : '/pages/precheck/index'" :open-type="scan ? 'redirect' : 'navigate'" hover-class="pressed">＋ 发起报账</navigator>
      <button id="draft-refresh" class="link" :disabled="busy" @tap="refresh">{{ busy ? '请稍候…' : '刷新' }}</button>
    </view>
    <view class="hint intro">云草稿与电脑端同步，仅本人可见。正式提交后才占用经费、进入审批。</view>
    <navigator v-if="local" class="card between link" :url="'/pages/precheck/index?draft=1' + scan" :open-type="scan ? 'redirect' : 'navigate'" hover-class="pressed">
      继续填写本机草稿 <view class="chevron" />
    </navigator>
    <view v-if="issue" class="card error">{{ issue }}</view>
    <view v-if="!drafts.length && !busy && !issue" class="card empty">
      <view class="heading">暂无云草稿</view>
      <view class="hint">发起报账后可先上传凭证，点击「保存云草稿」，再到电脑上续填。</view>
    </view>
    <view v-for="item in drafts" :key="item.id" class="card entry">
      <navigator :id="'draft-' + item.id" :url="'/pages/precheck/index?cloudId=' + item.id + scan" :open-type="scan ? 'redirect' : 'navigate'" hover-class="pressed">
        <view class="between">
          <text class="state" :class="{ rejected: !!item.previousId }">{{ item.previousId ? '退回补件' : item.repairId ? '工单报账' : label(item.category) }}</text>
          <text class="sum">{{ item.amountCents ? '¥' + formatCents(item.amountCents) : '待填金额' }}</text>
        </view>
        <view class="heading wrap subject">{{ item.title || '未填写事由' }}</view>
        <view class="between">
          <text class="hint">{{ item.attachments.length }} 份凭证 · V{{ item.version }} · {{ localTime(item.updatedAt) }}</text>
          <view class="chevron" />
        </view>
      </navigator>
      <view class="between controls">
        <button v-if="!scan" :id="'draft-delete-' + item.id" :disabled="busy" class="remove" @tap="remove(item)">删除</button>
        <navigator class="link" :url="'/pages/precheck/index?cloudId=' + item.id + scan" :open-type="scan ? 'redirect' : 'navigate'" hover-class="pressed">{{ scan ? '扫描发票' : '继续填写' }}</navigator>
      </view>
    </view>
  </view>
</template>

<style scoped>
.top { padding-top: 4rpx; }
.new { padding: 18rpx 26rpx; color: white; background: var(--brand); border-radius: 17rpx; font-size: 28rpx; font-weight: 600; }
.intro { margin: 20rpx 0 26rpx; }
.entry { padding-bottom: 8rpx; }
.sum { font-size: 30rpx; font-weight: 650; }
.subject { margin: 21rpx 0 12rpx; }
.controls { border-top: 1px solid var(--line); margin-top: 20rpx; }
.controls > * { padding: 20rpx 0; }
.remove { color: #a54321; font-size: 26rpx; }
</style>
