<script setup lang="ts">
import FieldGuide from '@/components/FieldGuide.vue'
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import Attachments from '@/components/Attachments.vue'
import { createFood, errorText, getFoodBoard, requireUser } from '@/api'
import { requestId, type Attachment } from '@/office'
import { confirmAction } from '@/routing'
import { getModules } from '@/school-modules'
import { inspectionHalls } from '@/food'
import { foodCategories, foodKinds, type FoodHall, type FoodKind } from '../../../../shared/food'

const kind = ref<FoodKind>('feedback')
const inspecting = computed(() => kind.value === 'inspection')
const halls = ref<FoodHall[]>([])
const hallId = ref(0)
const categories = computed(() => foodCategories[kind.value])
const category = ref('')
const abnormal = ref<boolean | null>(null)
const description = ref('')
const files = ref<Attachment[]>([])
const busy = ref(false)
const uploading = ref(false)
const locked = computed(() => busy.value || uploading.value)
const error = ref('')
const loadError = ref('')
let request = ''
let identity = ''

async function load() {
  if (!requireUser() || busy.value) return
  busy.value = true
  loadError.value = ''
  try {
    const config = await getModules()
    if(!config.version) throw new Error('未能读取学校服务，请重试。')
    if(!config.food) throw new Error('学校已关闭新增食安事项，已有记录可继续处理。')
    const board = await getFoodBoard()
    halls.value = inspecting.value ? inspectionHalls(board.halls) : board.halls
    if (!halls.value.length) throw new Error(inspecting.value ? '当前账号没有负责自查的食堂。' : '暂无开放反馈的食堂。')
    if (!halls.value.some(h => h.id === hallId.value)) hallId.value = halls.value[0].id
  } catch (e) {
    loadError.value = errorText(e)
  } finally { busy.value = false }
}
onLoad(query => {
  kind.value = query?.kind === 'inspection' ? 'inspection' : 'feedback'
  hallId.value = Number(query?.hall)
  category.value = categories.value[0]
  uni.setNavigationBarTitle({ title: foodKinds[kind.value] })
  void load()
})

async function submit() {
  if (locked.value || loadError.value) return
  const hall = halls.value.find(h => h.id === hallId.value)
  if (!hall) { error.value = '请选择食堂。'; return }
  if (inspecting.value && abnormal.value === null) { error.value = '请选择本次自查结果。'; return }
  const note = description.value.trim()
  if (!note || note.length > 500) { error.value = '请填写具体情况，最多 500 字。'; return }
  const data = { hallId: hall.id, kind: kind.value, category: category.value, description: note,
    attachmentIds: files.value.map(file => file.id),
    ...(inspecting.value ? { abnormal: abnormal.value === true } : {}) }
  const key = JSON.stringify(data)
  if (key !== identity) {
    identity = key
    request = requestId()
  }
  busy.value = true
  error.value = ''
  try {
    const hint = !inspecting.value ? '提交后由食品安全员核实。' : abnormal.value ? '发现问题，将转入整改。' : '未发现异常，将保存自查记录。'
    if (!await confirmAction(foodKinds[kind.value], hall.name + ' · ' + category.value + '。' + hint, '提交')) return
    const result = await createFood({ ...data, requestId: request })
    uni.redirectTo({ url: '/pages/food-item/index?id=' + result.id })
  } catch (e) { error.value = errorText(e) }
  finally { busy.value = false }
}
</script>

<template>
  <view class="sheet">
    <view v-if="loadError" class="card">
      <view class="error">{{ loadError }}</view>
      <button class="link actions" @tap="load">重新读取</button>
    </view>
    <view v-else-if="!halls.length" class="hint empty">正在读取食堂信息…</view>
    <template v-else>
      <view class="card">
        <view class="row title">
          <image src="/static/desk-he.png" mode="aspectFit" />
          <view class="heading">众小合 · {{ inspecting ? '日常自查' : '就餐反馈' }}</view>
        </view>
        <view class="field">所在食堂</view>
        <view class="row choices">
          <button v-for="hall in halls" :key="hall.id" :id="'food-hall-' + hall.id" :class="{ chosen: hallId === hall.id }"
            :disabled="locked" @tap="hallId = hall.id">{{ hall.name }}</button>
        </view>
        <view class="field">{{ inspecting ? '自查项目' : '反馈类别' }}</view>
        <view class="row choices">
          <button v-for="(name, i) in categories" :key="name" :id="'food-category-' + i" :class="{ chosen: category === name }"
            :disabled="locked" @tap="category = name">{{ name }}</button>
        </view>
        <template v-if="inspecting">
          <view class="field">自查结果</view>
          <view class="row choices">
            <button id="food-normal" :class="{ chosen: abnormal === false }" :disabled="locked" @tap="abnormal = false">未发现异常</button>
            <button id="food-abnormal" :class="{ chosen: abnormal === true }" :disabled="locked" @tap="abnormal = true">发现问题，转整改</button>
          </view>
        </template>
        <FieldGuide :fields="[['food-description','现场情况',description]]" />
        <label id="food-description" class="field">
          <view class="between">{{ inspecting ? '现场记录' : '问题描述' }}<text class="hint">{{ description.length }} / 500</text></view>
          <textarea v-model="description" :disabled="locked" maxlength="500" :placeholder="inspecting ? '请记录检查时间、位置与现场情况' : '例如，午餐时一楼洗手区的洗手液分配器无法使用'" />
        </label>
      </view>
      <view class="card">
        <Attachments heading="现场照片" :files="files" editable photos-only optional-photos :disabled="locked"
          @change="files = $event" @busy="uploading = $event" />
      </view>
      <view class="hint caption">{{ inspecting ? '发现问题将转交本食堂负责人整改。' : '可在「我的申请」查看处理进度。反馈原文和照片不会登上公示栏。' }}</view>
      <view v-if="error" class="error">{{ error }}</view>
      <button id="food-submit" class="primary" :disabled="locked" hover-class="pressed" @tap="submit">
        {{ uploading ? '上传中…' : busy ? '请稍候…' : inspecting ? '提交自查' : '提交反馈' }}
      </button>
    </template>
  </view>
</template>

<style scoped>
.title { color: #14533e; border-bottom: 1px solid var(--line); padding-bottom: 16rpx; }
.title image { width: 80rpx; height: 80rpx; margin-right: 16rpx; }
.choices { margin-top: 12rpx; gap: 14rpx; flex-wrap: wrap; }
.choices button { padding: 15rpx 23rpx; font-size: 26rpx; background: #f5f8f6; border-radius: 16rpx; border: 1px solid var(--line); }
.choices .chosen { color: #0a6048; background: #e4f6ed; border-color: #197b5e; font-weight: 650; }
.caption { margin: 20rpx 6rpx; }
.primary { margin-top: 22rpx; color: white; background: var(--brand); border-radius: 18rpx; padding: 23rpx 0; text-align: center; font-weight: 650; }
.primary[disabled] { opacity: .65; }
</style>
