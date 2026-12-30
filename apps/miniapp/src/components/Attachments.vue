<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { currentUser, downloadAttachment, errorText, uploadAttachment } from '@/api'
import { requestId, sizeText, type Attachment } from '@/office'
import type { Requirement } from '@/domain'

declare const wx: { env: { USER_DATA_PATH: string }; chooseMedia?: typeof uni.chooseMedia }

const props = defineProps<{ files: Attachment[]; previousFiles?: Attachment[]; editable?: boolean; disabled?: boolean; rules?: Requirement[]; contractVisible?: boolean; heading?: string; fileHint?: string; photosOnly?: boolean; optionalPhotos?: boolean; invoiceScan?: boolean; single?: boolean; capacity?: number }>()
const limit = computed(() => props.single ? 1 : props.photosOnly ? 4 : Math.min(8,props.capacity ?? 8))
const emit = defineEmits<{ change: [files: Attachment[]]; busy: [value: boolean] }>()
const uploading = ref(false)
let disposed = false
const opening = ref(0)
const error = ref('')
const previewUrl = ref('')
// 工单图片提交前只在当前页面预览本地副本。已关联照片下载仍走服务端授权。
const pendingPhotos = new Map<number, File | string>()
const previewName = ref('')
const previewContract = ref(false)
const selecting = ref(0)
const contractRule = computed(() => props.rules?.find(rule => rule.code === 'contract'))
const contractFull = computed(() => props.files.filter(file => file.code === 'contract').length >= (contractRule.value?.max ?? 0))

watch(() => props.rules, () => { selecting.value = 0 })

function obsolete(file: Attachment) {
  return file.code && !props.rules?.some(r => r.code === file.code)
}

function assign(id: number, rule: Requirement) {
  if (props.disabled || uploading.value) return
  const updated = props.files.map(f => f.id === id ? { ...f, code: rule.code, label: rule.label } : f)
  emit('change', updated)
  selecting.value = 0
}

function closePreview() {
  // #ifdef H5
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value)
  previewUrl.value = ''
  previewName.value = ''
  previewContract.value = false
  // #endif
}
onUnmounted(() => {
  disposed = true
  opening.value = 0
  closePreview()
})
watch(() => props.contractVisible, allowed => {
  if (!allowed && previewContract.value) closePreview()
})

function restricted(file: Attachment) {
  return file.code === 'contract' && !props.editable && !props.contractVisible
}

async function preview(file: Attachment, previous = false) {
  if (opening.value || restricted(file)) return
  error.value = ''
  opening.value = file.id
  try {
    const local = pendingPhotos.get(file.id)
    let path = typeof local === 'string' ? local : ''
    // #ifdef H5
    if (local && typeof local !== 'string') path = URL.createObjectURL(local)
    // #endif
    if (!path) path = await downloadAttachment(file.id)
    const allowed = previous ? props.previousFiles : props.files
    if (opening.value !== file.id || !allowed?.some(f => f.id === file.id) || restricted(file)) {
      // #ifdef H5
      URL.revokeObjectURL(path)
      // #endif
      return
    }
    // #ifdef H5
    closePreview()
    previewUrl.value = path
    previewName.value = file.name
    previewContract.value = file.code === 'contract'
    // #endif
    // #ifdef MP-WEIXIN
    const fail = () => { error.value = '无法在当前设备打开此文件。' }
    if (/\.pdf$/i.test(file.name)) uni.openDocument({ filePath: path, fileType: 'pdf', showMenu: false, fail })
    else uni.previewImage({ urls: [path], fail })
    // #endif
  } catch (e) {
    error.value = errorText(e)
  } finally {
    opening.value = 0
  }
}

type Picked = { path: string; size: number; name?: string; browserFile?: File }
const progress = ref('')
async function send({ path, size, name = '', browserFile }: Picked, active: () => boolean) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 5 * 1024 * 1024) {
    throw new Error('文件不能为空，每份最多 5 MB。')
  }
  if (name && !/\.(pdf|png|jpe?g)$/i.test(name)) {
    throw new Error('请选用 PDF、JPG 或 PNG 文件。')
  }
  if (props.photosOnly && name && !/\.(png|jpe?g)$/i.test(name)) {
    throw new Error('请上传 JPG 或 PNG 照片。')
  }
  let staged = ''
  try {
    // #ifdef MP-WEIXIN
    // 部分微信临时路径没有原扩展名。仅在需要时准备带后缀的副本，供服务端按文件名和实际内容双重核验。
    if (!/\.(pdf|png|jpe?g)$/i.test(path)) {
      const suffix = name ? 'pdf' : await new Promise<string>((resolve, reject) => {
        uni.getImageInfo({
          src: path,
          success: info => {
            const kind = info.type?.toLowerCase()
            if (kind === 'jpeg' || kind === 'jpg' || kind === 'png') resolve(kind)
            else reject(new Error('图片格式不支持，请选择 JPG 或 PNG。'))
          },
          fail: () => reject(new Error('读取图片失败，请更换图片。')),
        })
      })
      const destination = wx.env.USER_DATA_PATH + '/' + requestId() + '.' + suffix
      await new Promise<void>((resolve, reject) => uni.getFileSystemManager().copyFile({
        srcPath: path, destPath: destination, success: () => resolve(),
        fail: () => reject(new Error('无法准备文件，请检查本机存储。')),
      }))
      staged = destination
    }
    // #endif
    if (!active()) throw new Error('页面或账号已切换。')
    const file = await uploadAttachment(staged || path, browserFile)
    if (props.photosOnly) pendingPhotos.set(file.id, browserFile || path)
    return file
  } finally {
    // #ifdef MP-WEIXIN
    if (staged) uni.getFileSystemManager().unlink({ filePath: staged, fail: () => {
      error.value = '本机临时副本未能清除，请检查设备存储。'
    } })
    // #endif
  }
}

function capacity(material?: Requirement, replace?: number) {
  if (replace || props.single || props.photosOnly) return 1
  const free = limit.value - props.files.length
  return material ? Math.min(free, material.max - props.files.filter(f => f.code === material.code).length) : free
}

// 一批只更新一次草稿，避免第一个文件抢先触发单票填单或后续文件覆盖前一个。
async function add(picks: Picked[], material?: Requirement, replace?: number) {
  if (!picks.length || uploading.value || props.disabled) return
  const free = capacity(material, replace)
  if (picks.length > free || (!replace && props.files.length + picks.length > limit.value)) {
    error.value = '本次最多可选 ' + Math.max(0, free) + ' 份，请重新选择。'
    return
  }
  uploading.value = true
  const owner = currentUser()?.id
  const active = () => !disposed && owner != null && currentUser()?.id === owner
  emit('busy', true)
  const completed: Attachment[] = []
  const failures: string[] = []
  try {
    for (let i = 0; i < picks.length; i++) {
      progress.value = (i + 1) + ' / ' + picks.length
      const pick = picks[i]
      try {
        const file = await send(pick, active)
        completed.push(material ? { ...file, code: material.code, label: material.label } : file)
      } catch (e) {
        failures.push((pick.name || '第 ' + (i + 1) + ' 份') + ' · ' + errorText(e))
      }
      if (!active()) return
    }
    if (completed.length && replace) {
      closePreview()
      selecting.value = 0
      emit('change', props.files.map(old => old.id === replace ? { ...completed[0], code: old.code, label: old.label } : old))
    } else if (completed.length) emit('change', [...props.files, ...completed])
    if (failures.length) error.value = (completed.length ? '已上传 ' + completed.length + ' 份。' : '') + '未上传 ' + failures.join('、')
  } finally {
    progress.value = ''
    uploading.value = false
    emit('busy', false)
  }
}

function choose(source: 'message' | 'image' | 'camera', material?: Requirement, replace?: number) {
  if (props.disabled || uploading.value) return
  const count = source === 'camera' ? 1 : capacity(material, replace)
  if (count < 1) return
  error.value = ''
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'
  input.multiple = count > 1
  input.accept = material || replace ? '.pdf,.jpg,.jpeg,.png' : source === 'message' ? '.pdf' : '.jpg,.jpeg,.png'
  input.onchange = async () => {
    const picks = Array.from(input.files || [], browserFile => ({ browserFile, size: browserFile.size,
      name: browserFile.name, path: URL.createObjectURL(browserFile) }))
    try { await add(picks, material, replace) } finally { picks.forEach(p => URL.revokeObjectURL(p.path)) }
  }
  input.click()
  // #endif
  // #ifdef MP-WEIXIN
  const fail = (e?: { errMsg?: string }) => {
    if (!/cancel/i.test(e?.errMsg || '')) error.value = '暂时无法选择文件，请检查微信授权后重试。'
  }
  if (source === 'message') {
    if (typeof uni.chooseMessageFile !== 'function') {
      error.value = '当前微信暂不支持选择聊天文件，请更新微信或改用 Web 端。'
      return
    }
    uni.chooseMessageFile({
      count, type: 'file', extension: ['pdf', 'PDF'],
      success: ({ tempFiles }) => {
        if (!tempFiles?.length || tempFiles.some(selected => !selected?.path || !/\.pdf$/i.test(selected.name))) {
          error.value = '请从聊天中选择 PDF 文件。'
          return
        }
        void add(tempFiles.map(({ path, size, name }) => ({ path, size, name })), material, replace)
      },
      fail,
    })
  } else {
    const sourceType: ('camera' | 'album')[] = source === 'camera' ? ['camera']
      : material || replace || props.photosOnly ? ['camera', 'album'] : ['album']
    if (typeof wx.chooseMedia === 'function') {
      wx.chooseMedia({
        count, mediaType: ['image'], sizeType: ['compressed'], sourceType,
        success: ({ tempFiles }) => {
          if (tempFiles?.length && tempFiles.every(f => f.tempFilePath))
            void add(tempFiles.map(f => ({ path: f.tempFilePath, size: f.size })), material, replace)
          else fail()
        },
        fail,
      })
      return
    }
    uni.chooseImage({
      count, sizeType: ['compressed'], sourceType,
      success: ({ tempFiles, tempFilePaths }) => {
        const selected = Array.isArray(tempFiles) ? tempFiles : [tempFiles]
        const paths = Array.isArray(tempFilePaths) ? tempFilePaths : [tempFilePaths]
        if (selected.length && selected.every((f,i) => f && paths[i]))
          void add(selected.map((f,i) => ({ path: paths[i], size: f.size })), material, replace)
        else fail()
      },
      fail,
    })
  }
  // #endif
}

function chooseDocument(replace?: number, required?: Requirement) {
  const material = replace ? undefined : required ?? contractRule.value
  if ((!replace && (!material || props.files.filter(f => f.code === material.code).length >= material.max))
    || uploading.value || props.disabled) return
  // #ifdef H5
  choose('message', material, replace)
  // #endif
  // #ifdef MP-WEIXIN
  uni.showActionSheet({
    itemList: ['从聊天选 PDF', '拍照或从相册选图'],
    success: ({ tapIndex }) => choose(tapIndex === 0 ? 'message' : 'image', material, replace),
  })
  // #endif
}

// 底栏直接补指定材料，仍走原上传校验和同一个类别选择器。
function completeMaterial(code?: string, id?: number) {
  if (!props.editable || uploading.value || props.disabled) return
  if (id && props.files.some(f => f.id === id)) {
    selecting.value = id
    return
  }
  const required = props.rules?.find(r => r.code === code)
  if (required && props.files.length < limit.value) chooseDocument(undefined, required)
}
function previewPrevious(id: number) {
  const file = props.previousFiles?.find(item => item.id === id)
  if (file && props.editable && !props.disabled) void preview(file, true)
}
function replaceMaterial(id: number) {
  if (props.editable && props.files.some(item => item.id === id)) chooseDocument(id)
}
defineExpose({ completeMaterial, previewPrevious, replaceMaterial })

function remove(id: number) {
  if (props.disabled || uploading.value) return
  pendingPhotos.delete(id)
  emit('change', props.files.filter(file => file.id !== id))
}
</script>

<template>
  <view>
    <view class="between">
      <view class="heading">{{ heading || '报账凭证' }}</view>
      <text class="hint">{{ files.length }}{{ editable ? ' / ' + limit : '' }} {{ photosOnly ? '张' : '份' }}</text>
    </view>
    <view v-if="editable && photosOnly" class="hint tip">{{ optionalPhotos ? '可附最多 4 张' : '上传 1 至 4 张' }} JPG 或 PNG 照片，每张最多 5 MB。</view>
    <view v-else-if="editable" class="hint tip">{{ fileHint || (single ? '上传不扣分。' : '支持多选，每张发票单独一个文件。') }}支持 PDF、JPG、PNG，每份最多 5 MB。</view>
    <view v-for="file in files" :key="file.id" class="file">
      <view class="row">
        <button :id="'attachment-' + file.id" class="row info" :disabled="restricted(file)" @tap="preview(file)" hover-class="pressed">
          <view class="ext">{{ file.name.toLowerCase().endsWith('.pdf') ? 'PDF' : '图' }}</view>
          <view class="name">
            <view class="file-name">{{ file.name }}</view>
            <view class="hint">{{ sizeText(file.size) }} · {{ restricted(file) ? '原件受限' : opening === file.id ? '下载中' : '查看' }}</view>
          </view>
        </button>
        <button v-if="editable && !photosOnly" :id="'replace-' + file.id" class="replace" :disabled="disabled || uploading" hover-class="pressed" @tap="chooseDocument(file.id)">换件</button>
        <button v-if="editable" :id="'remove-' + file.id" class="remove" :disabled="disabled || uploading" hover-class="pressed" @tap="remove(file.id)">移除</button>
      </view>
      <template v-if="editable && rules && rules.length && (rules.length > 1 || obsolete(file))">
        <button :id="'material-' + file.id" class="material-select between" :disabled="disabled || uploading" hover-class="pressed"
          :aria-label="file.name + ' 的材料类别'" @tap="selecting = selecting === file.id ? 0 : file.id">
          <text v-if="obsolete(file)" class="wrap stale">原类别「{{ file.label || file.code }}」不适用，请重选</text>
          <text v-else class="wrap">{{ file.label || '选择材料类别' }}</text>
          <text class="chevron" />
        </button>
        <view v-if="selecting === file.id" class="options">
          <button v-for="rule in rules" :key="rule.code" class="material-option wrap"
            :class="{ selected: file.code === rule.code }" :disabled="disabled || uploading"
            hover-class="pressed" @tap="assign(file.id, rule)">{{ rule.label }}</button>
        </view>
      </template>
      <view v-else-if="file.label" class="material-label wrap">材料类别 · {{ file.label }}</view>
    </view>
    <view v-if="editable && files.length < limit" class="choices" :class="{ scanning: invoiceScan }">
      <!-- #ifdef MP-WEIXIN -->
      <button v-if="!photosOnly" id="attachment-camera" :disabled="disabled || uploading" @tap="choose('camera')" hover-class="pressed">{{ invoiceScan ? '拍照扫描' : '拍照上传' }}</button>
      <button id="attachment-image" :disabled="disabled || uploading" @tap="choose('image')" hover-class="pressed">{{ photosOnly ? '拍照或相册' : '从相册选' }}</button>
      <button v-if="!photosOnly" id="attachment-pdf" :disabled="disabled || uploading" @tap="choose('message')" hover-class="pressed">聊天 PDF</button>
      <!-- #endif -->
      <!-- #ifdef H5 -->
      <button id="attachment-image" :disabled="disabled || uploading" @tap="choose('image')" hover-class="pressed">选择图片</button>
      <button v-if="!photosOnly" id="attachment-pdf" :disabled="disabled || uploading" @tap="choose('message')" hover-class="pressed">选择 PDF</button>
      <!-- #endif -->
    </view>
    <view v-if="editable && contractRule && !invoiceScan" class="contract-choice">
      <button class="contract-upload" :disabled="disabled || uploading || contractFull || files.length >= limit"
        hover-class="pressed" @tap="chooseDocument()">{{ contractFull ? '合同已达上限' : '上传合同' }}</button>
      <view class="hint">上传后自动预审合同。请使用完整清晰的原件。</view>
    </view>
    <view v-if="uploading" class="hint tip">正在上传 {{ progress }}，请稍候…</view>
    <view v-if="error" class="error">{{ error }}</view>
    <!-- #ifdef H5 -->
    <view v-if="previewUrl" class="preview">
      <view class="between tools">
        <button @tap="closePreview">关闭预览</button>
        <a :href="previewUrl" :download="previewName">{{ heading ? '下载附件' : '下载凭证' }}</a>
      </view>
      <iframe v-if="previewName.toLowerCase().endsWith('.pdf')" :title="(heading || '报账凭证') + '预览'" :src="previewUrl" />
      <img v-else :src="previewUrl" :alt="previewName" />
    </view>
    <!-- #endif -->
  </view>
</template>

<style scoped>
.tip { margin-top: 14rpx; }
.file { border-bottom: 1px solid var(--line); padding: 22rpx 0; }
.info { flex: 1; min-width: 0; text-align: left; }
.ext { color: var(--brand); background: var(--mist); width: 76rpx; height: 76rpx; line-height: 76rpx; text-align: center; font-size: 24rpx; border-radius: 15rpx; font-weight: 650; }
.name { margin-left: 20rpx; min-width: 0; flex: 1; }
.file-name { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.remove, .replace { color: #a54321; margin-left: 16rpx; padding: 20rpx 0 20rpx 12rpx; font-size: 26rpx; }
.replace { color: var(--brand); }
.material-label { color: var(--brand); margin-top: 12rpx; font-size: 26rpx; }
.material-select { color: var(--brand); background: #f4f7f7; margin-top: 14rpx; padding: 18rpx 24rpx; border-radius: 14rpx; width: 100%; text-align: left; }
.material-select .chevron { flex-shrink: 0; transform: rotate(135deg); margin-left: 16rpx; }
.stale { color: #954521; }
.options { display: flex; flex-wrap: wrap; gap: 12rpx; margin-top: 16rpx; }
.material-option { padding: 15rpx 20rpx; max-width: 100%; border-radius: 14rpx; border: 1px solid var(--line); font-size: 26rpx; }
.material-option.selected { color: var(--brand); background: var(--mist); border-color: var(--brand); }
.choices { display: flex; gap: 20rpx; margin-top: 28rpx; }
.choices.scanning button:first-child { background: var(--brand); color: #fff; }
.choices button { flex: 1; background: var(--mist); color: var(--brand); font-size: 27rpx; padding: 20rpx 0; text-align: center; border-radius: 16rpx; }
.contract-choice { margin-top: 20rpx; }
.contract-upload { width: 100%; margin-bottom: 12rpx; padding: 18rpx; text-align: center; color: var(--brand); font-weight: 600; border: 1px solid currentColor; border-radius: 16rpx; }
.contract-upload[disabled] { color: var(--muted); }
/* #ifdef H5 */
.preview { position: fixed; z-index: 2000; inset: 0; display: flex; flex-direction: column; background: #123744; padding-top: 48px; }
.preview .tools { margin: 0 auto; width: min(95%, 620px); gap: 16px; }
.preview button, .preview a { padding: 14px; font-size: 16px; color: white; }
.preview iframe, .preview img { width: 100%; flex: 1; min-height: 0; object-fit: contain; border: 0; }
/* #endif */
</style>
