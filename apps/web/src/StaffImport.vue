<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import { ElButton, ElMessageBox } from 'element-plus'
import { Download, FileSpreadsheet } from '@lucide/vue'
import { ApiError, downloadStaffTemplate, errorText, request } from './api'
import { canImport, fileIssue, type ImportPreview } from './approval-center'
import { passwordHint, roles, type Unit } from './office'

defineProps<{ units: Unit[] }>()
const emit = defineEmits<{ imported: []; configure: [] }>()
const file = shallowRef<File>()
const preview = shallowRef<ImportPreview>()
const busy = ref(false)
const error = ref('')
const created = ref(0)
const errorsOnly = ref(false)
defineExpose({ busy })

async function template() {
  busy.value = true
  error.value = ''
  try { await downloadStaffTemplate() }
  catch (err) { error.value = errorText(err) }
  finally { busy.value = false }
}
function clear() {
  file.value = preview.value = undefined
  created.value = 0
  error.value = ''
}
function choose(event: Event) {
  const input = event.target as HTMLInputElement
  const selected = input.files?.[0]
  input.value = ''
  if (!selected || busy.value) return
  clear()
  error.value = fileIssue(selected)
  if (error.value) return
  file.value = selected
  void validate()
}
async function validate() {
  if (busy.value || !file.value) return
  busy.value = true
  preview.value = undefined
  error.value = ''
  try {
    const body = new FormData()
    body.set('file', file.value)
    preview.value = await request<ImportPreview>('admin/staff-import/preview', body)
    errorsOnly.value = preview.value.invalid > 0
  } catch (err) { error.value = errorText(err) }
  finally { busy.value = false }
}
async function commit() {
  const batch = preview.value
  if (busy.value || !file.value || !batch || !canImport(batch)) return
  busy.value = true
  try {
    const enabled = batch.rows.filter(row => row.enabled).length
    if (!await ElMessageBox.confirm('将新增 ' + batch.total + ' 个账号，其中 ' + enabled + ' 个立即启用。请核对部门和角色。',
      '确认导入教职工', { confirmButtonText: '确认导入', cancelButtonText: '取消' }).catch(() => false)) return
    error.value = ''
    const body = new FormData()
    body.set('file', file.value)
    body.set('digest', batch.digest)
    const result = await request<{ created: number }>('admin/staff-import/confirm', body)
    clear()
    created.value = result.created
    emit('imported')
  } catch (err) {
    if (err instanceof ApiError && err.disconnected) error.value = '尚未确认导入结果。可重试本批次或前往「用户与权限」核对。'
    else {
      preview.value = undefined
      error.value = errorText(err)
    }
  } finally { busy.value = false }
}
</script>

<template>
  <section>
    <div class="form-body guide">
      <h2><FileSpreadsheet :size="19" />批量新增教职工</h2>
      <p>按模板填写工号、姓名、部门编码、角色、初始密码和启用状态。限 .xlsx，每次最多 100 人、5 MB，已有账号不会被覆盖。</p>
      <p>角色可填经办教师、部门负责人、财务人员、分管领导、校领导，多项用顿号分隔。启用填「是」或「否」。{{ passwordHint }}不能使用工号、纯数字或重复单一字符。</p>
      <details>
        <summary>查看部门编码（{{ units.length }}）</summary>
        <div class="codes"><span v-for="unit in units" :key="unit.id">{{ unit.name }}　<strong>{{ unit.code }}</strong></span></div>
      </details>
      <div class="row-actions">
        <ElButton id="staff-template" :disabled="busy" @click="template"><Download :size="15" />下载 Excel 模板</ElButton>
        <label class="upload">选择 Excel 并预检<input id="staff-file" type="file" accept=".xlsx" :disabled="busy" @change="choose" /></label>
      </div>
      <p v-if="file" class="row-actions">{{ file.name }}
        <button class="action-link" :disabled="busy" @click="validate">重新预检</button>
        <button class="action-link" :disabled="busy" @click="clear">清除</button>
      </p>
      <p v-if="busy" role="status">正在处理，请稍候…</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="created" id="staff-result" role="status" class="row-actions">
        <strong>已新增 {{ created }} 个教职工账号</strong>
        <button class="action-link" @click="emit('configure')">去配置审批人 →</button>
      </p>
      <div v-if="preview" class="row-actions" role="status">
        <span class="tag">通过 {{ preview.valid }} / {{ preview.total }} 人</span>
        <template v-if="preview.invalid">
          <span class="tag rejected">{{ preview.invalid }} 行有误，请修正后重新选择文件</span>
          <label><input v-model="errorsOnly" type="checkbox" />仅看错误行</label>
        </template>
        <p v-else>请在预检后 10 分钟内确认导入。</p>
        <ElButton id="staff-confirm" type="primary" :disabled="busy || !canImport(preview)" @click="commit">确认导入</ElButton>
      </div>
    </div>
    <div v-if="preview" class="grid-scroll">
      <table class="office-table">
        <thead><tr><th>行号</th><th>工号 / 姓名</th><th>部门</th><th>角色</th><th>启用</th><th>预检结果</th></tr></thead>
        <tbody>
          <tr v-for="row in preview.rows.filter(r => !errorsOnly || r.errors.length)" :key="row.row" :data-import-row="row.row">
            <td>{{ row.row }}</td>
            <td>{{ row.username }}<small>{{ row.name }}</small></td>
            <td>{{ row.unitName || '—' }}<small>{{ row.unitCode }}</small></td>
            <td>{{ row.roles.map(role => roles[role]).join('、') }}</td>
            <td>{{ row.enabled ? '是' : '否' }}</td>
            <td :class="{ error: row.errors.length }">{{ row.errors.join('；') || '通过' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.guide { display: grid; gap: 12px; font-size: 13px; overflow-wrap: anywhere; }
.guide h2 svg, .guide strong, summary { color: var(--teal); }
summary { cursor: pointer; }
.row-actions { flex-wrap: wrap; }
.codes { display: flex; flex-wrap: wrap; gap: 9px 22px; padding: 12px; background: #f6faf9; margin-top: 10px; }
input { accent-color: var(--teal); }
.upload { position: relative; padding: 8px 12px; border-radius: 8px; background: var(--teal); color: white; }
.upload:focus-within { outline: 3px solid #239b9280; outline-offset: 2px; }
.upload:has(:disabled) { opacity: .5; }
input[type=file] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
td:first-child { min-width: 0; }
td.error { white-space: normal; min-width: 220px; }
</style>
