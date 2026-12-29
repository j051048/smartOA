<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { Users, Search, ArrowLeft, RefreshCw } from '@lucide/vue'
import { request, errorText } from './api'
import { providerIssue, providerPayload, type Provider } from './repairs'
import { beijingToday } from './schedule'

defineEmits<{ back: [] }>()
const rows = ref<Provider[]>([])
const loading = ref(false)
const failure = ref('')
const query = ref('')
const open = ref(false)
const edit = ref<Provider>()
const saving = ref(false)
const error = ref('')
const match = computed(() => rows.value.filter(p => [p.name,p.contact,p.phone,p.company].some(x => x?.includes(query.value.trim()))))
async function read() {
  if (loading.value) return
  failure.value = ''
  loading.value = true
  try { rows.value = await request<Provider[]>('repairs/providers') }
  catch (e) { failure.value = errorText(e) }
  finally { loading.value = false }
}
function select(row: Provider) {
  error.value = ''
  edit.value = { ...row }
  open.value = true
}
async function canLeave() {
  if (saving.value) return false
  const row = edit.value
  if (!open.value || !row || JSON.stringify(row) === JSON.stringify(rows.value.find(x => x.id === row.id))) return true
  return !!await ElMessageBox.confirm('联系人或授权状态尚未保存。要放弃修改吗？', '离开维保名册', {
    confirmButtonText:'放弃修改', cancelButtonText:'继续编辑',
  }).catch(() => false)
}
async function close(done: () => void) { if (await canLeave()) done() }
async function save() {
  const row = edit.value
  if (!row || saving.value) return
  error.value = providerIssue(row, beijingToday())
  if (error.value) return
  const prior = rows.value.find(p => p.id === row.id)
  const revoke = prior?.enabled && (!row.enabled || !prior.available || (row.kind === 'external' && row.company.trim() !== prior.company))
  if (revoke && !await ElMessageBox.confirm(
    '修改后，该账号将失去原工单访问权限。请检查并改派未完结工单。', '确认更新 ' + row.name,
    { confirmButtonText:'确认更新', cancelButtonText:'取消', type:'warning' }).catch(() => false)) return
  saving.value = true
  try {
    const saved = await request<Provider>('repairs/providers/' + row.id, providerPayload(row))
    rows.value = rows.value.map(r => r.id === saved.id ? saved : r)
    open.value = false
    ElMessage.success('维保名册已更新')
  } catch (e) { error.value = errorText(e) }
  finally { saving.value = false }
}
onMounted(read)
defineExpose({ canLeave })
</script>

<template>
  <section class="panel data-panel">
    <div class="panel-title">
      <h2><Users :size="19"/>维保名册</h2>
      <button class="text-link" @click="$emit('back')"><ArrowLeft :size="16"/>返回工单</button>
    </div>
    <p class="hint">先由超级管理员分配校内维修员或外协维保账号，再填写联系人和合约信息。仅显示为「可派单」的人员可接收新工单。</p>
    <div class="filters">
      <label class="search-box"><Search :size="16"/><input v-model="query" type="search" maxlength="100" placeholder="搜索姓名、公司或电话" /></label>
      <button class="text-link" :disabled="loading" @click="read"><RefreshCw :size="16"/>刷新</button>
    </div>
    <p v-if="failure" class="error result-placeholder">{{ failure }}</p>
    <p v-else-if="loading || !match.length" class="result-placeholder">{{ loading ? '正在读取…' : '暂无匹配的维修账号' }}</p>
    <div v-else class="grid-scroll">
      <table class="office-table">
        <thead><tr><th>维修账号</th><th>单位</th><th>联系人</th><th>合约到期</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="row in match" :key="row.id" :data-provider-id="row.id">
            <td><strong>{{ row.name }}</strong><small>{{ row.kind === 'internal' ? '校内维修员' : '外协维保' }} · ID {{ row.id }}</small></td>
            <td>{{ row.company || '—' }}</td>
            <td>{{ row.contact || '—' }}<small>{{ row.phone }}</small></td>
            <td>{{ row.expiresOn || '—' }}</td>
            <td><span class="tag" :class="{neutral: !row.available}">{{ row.available ? '可派单' : row.enabled ? '暂不可派单' : '未启用' }}</span></td>
            <td><button class="action-link" @click="select(row)">编辑</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
  <ElDrawer v-model="open" size="min(475px,100%)" title="编辑维保信息" :before-close="close" :close-on-click-modal="false" destroy-on-close>
    <form v-if="edit" id="provider-form" class="editor" @submit.prevent="save">
      <h3>{{ edit.name }}　{{ edit.kind === 'internal' ? '校内维修员' : '外协维保' }}</h3>
      <label class="check"><input id="provider-enabled" v-model="edit.enabled" type="checkbox" />启用派单</label>
      <label>{{ edit.kind === 'external' ? '签约公司' : '所属单位（选填）' }}
        <input id="provider-company" v-model.trim="edit.company" maxlength="100" :required="edit.enabled && edit.kind === 'external'" />
      </label>
      <label>联系人<input id="provider-contact" v-model.trim="edit.contact" maxlength="60" :required="edit.enabled" /></label>
      <label>联系电话<input id="provider-phone" v-model.trim="edit.phone" type="tel" maxlength="32" :required="edit.enabled" /></label>
      <label v-if="edit.kind === 'external'">合约到期日<input id="provider-expires" v-model="edit.expiresOn" type="date" :required="edit.enabled" /></label>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
    </form>
    <template #footer>
      <ElButton :disabled="saving" @click="close(() => open = false)">取消</ElButton>
      <ElButton id="provider-save" :loading="saving" type="primary" native-type="submit" form="provider-form">保存</ElButton>
    </template>
  </ElDrawer>
</template>

<style scoped>
h2,.text-link { display:flex; gap:8px; align-items:center; }
.hint { padding:18px 24px 0; font-size:13px; }
.office-table td { white-space:normal; min-width:90px; max-width:200px; overflow-wrap:anywhere; }
</style>
