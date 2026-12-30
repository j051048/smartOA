<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElButton } from 'element-plus'
import { Search } from '@lucide/vue'
import { approvers, roles, type Unit, type User } from './office'
import { identity, modules, recipients, sameGroup, signerKinds, stages, type Center, type Commit, type Task } from './approval-center'

const props = defineProps<{ unit: Unit; users: User[]; center: Center; person: (id: number) => string; commit: Commit }>()
const query = ref('')
const stage = ref(0)
const current = ref(false)
const toId = ref(0)
const reason = ref('')
const keys = ref<string[]>([])
const rows = computed(() => {
  const text = query.value.trim().toLowerCase()
  return props.center.tasks.filter(row => row.unitId === props.unit.id
    && (!stage.value || row.stage === stage.value) && (!current.value || row.current)
    && [row.no, modules[row.module], signerKinds[row.kind] ?? '', props.person(row.userId), props.person(row.effectiveId), props.person(row.ownerId)]
      .some(value => value.toLowerCase().includes(text)))
})
const selected = computed(() => rows.value.filter(row => keys.value.includes(row.key)))
const choices = computed(() => recipients(props.users, props.center.tasks, selected.value))
const agent = computed(() => {
  const row = selected.value[0]
  if (!row) return
  return props.center.delegates.find(item => item.unitId === row.unitId && item.stage === row.stage
    && item.userId === toId.value && item.status === 'active')
})
const dirty = computed(() => !!keys.value.length || !!reason.value)
defineExpose({ dirty })

function blocked(row: Task) {
  const first = selected.value[0]
  return first && !keys.value.includes(row.key) && (selected.value.length >= 100 || !sameGroup(first, row))
}
function selectGroup() {
  if (selected.value.length) keys.value = rows.value.filter(row => sameGroup(selected.value[0], row)).slice(0, 100).map(row => row.key)
}
watch([query, stage, current], () => { keys.value = [] })
// 版本随在途节点变化。刷新时不能将旧勾选自动移至新版本。
watch(rows, list => { keys.value = list.filter(row => keys.value.includes(row.key)).map(row => row.key) })
watch(choices, list => { if (!list.some(person => person.id === toId.value)) toId.value = 0 })

async function save() {
  const first = selected.value[0]
  if (!first || !reason.value.trim() || !choices.value.some(user => user.id === toId.value)) return
  const count = selected.value.length
  const note = agent.value ? '当前由' + props.person(agent.value.agentId) + '代理。' : ''
  const message = props.unit.name + ' · ' + roles[approvers[first.stage - 1]] + '，将' + props.person(first.userId)
    + '的 ' + count + ' 项审批移交给' + props.person(toId.value) + '。' + note
    + selected.value.slice(0, 3).map(row => row.no + (row.module === 'claim' ? ' · ' + signerKinds[row.kind] : '')).join('、') + (count > 3 ? ' 等' : '')
  if (await props.commit('handover', { keys: selected.value.map(row => row.key), toId: toId.value,
    reason: reason.value.trim() }, '确认交接', message)) {
    keys.value = []
    reason.value = ''
  }
}
</script>

<template>
  <section>
    <div class="filters">
      <label class="search-box"><Search :size="16" /><input v-model="query" type="search" placeholder="单号、业务、姓名或工号" aria-label="查询在途审批" /></label>
      <select v-model="stage" aria-label="筛选审批岗位">
        <option :value="0">所有岗位</option>
        <option v-for="s in stages" :key="s" :value="s">{{ roles[approvers[s - 1]] }}</option>
      </select>
      <label class="row-actions"><input v-model="current" type="checkbox" />仅当前待办</label>
    </div>
    <p class="hint">先勾选一项，再选同部门、同岗位、同原审批人的其他单据，最多 100 项。可调整当前和后续节点，已办记录保持不变。更改筛选会清空勾选。</p>
    <div v-if="rows.length" class="grid-scroll">
      <table class="office-table">
        <thead><tr><th>选择</th><th>业务单号</th><th>申请人</th><th>审批岗位</th><th>原审批人</th><th>当前办理人</th><th>进度</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.key" :class="{ selected: keys.includes(row.key) }">
            <td><input v-model="keys" class="transfer-check" type="checkbox" :value="row.key" :disabled="blocked(row)"
              :data-no="row.no" :data-stage="row.stage" :data-kind="row.kind" :data-user="row.userId"
              :aria-label="[row.no, roles[approvers[row.stage - 1]], signerKinds[row.kind], person(row.userId)].join(' ')" /></td>
            <td><strong>{{ row.no }}</strong><small>{{ modules[row.module] }}</small></td>
            <td>{{ person(row.ownerId) }}</td><td>{{ roles[approvers[row.stage - 1]] }}<small v-if="row.module === 'claim'">{{ signerKinds[row.kind] }}</small></td>
            <td>{{ person(row.userId) }}</td><td>{{ person(row.effectiveId) }}<small v-if="row.effectiveId !== row.userId">临时代理</small></td>
            <td><span class="tag" :class="{ neutral: !row.current }">{{ row.current ? '当前待办' : '后续节点' }}</span></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="result-placeholder">当前部门和筛选条件下暂无在途审批。</p>
    <div v-if="rows.length" class="table-footer">
      <span>已选 <strong>{{ selected.length }}</strong> / {{ rows.length }} 项</span>
      <div class="row-actions">
        <button class="action-link" :disabled="!selected.length" @click="selectGroup">选中同组前 100 项</button>
        <button class="text-link" :disabled="!selected.length" @click="keys = []">清空勾选</button>
      </div>
    </div>
    <div v-if="rows.length" class="editor form-body">
      <label>接手审批人
        <select id="transfer-to" v-model="toId" :disabled="!choices.length">
          <option :value="0">{{ selected.length ? '请选择接手人' : '请先勾选单据' }}</option>
          <option v-for="user in choices" :key="user.id" :value="user.id">{{ identity(user) }} · {{ user.unitName }}</option>
        </select>
      </label>
      <label>交接原因<input id="transfer-reason" v-model="reason" maxlength="200" placeholder="请填写原因，最多 200 字" /></label>
      <ElButton id="transfer-save" type="primary" :disabled="!selected.length || !toId || !reason.trim()" @click="save">确认交接</ElButton>
      <p v-if="selected.length && !choices.length" class="error">排除申请人和原审批链人员后暂无可选接手人，请核对该岗位授权或减少勾选项。</p>
      <p v-if="agent">接手人当前由{{ person(agent.agentId) }}代理，交接后仍按代理规则办理。</p>
    </div>
  </section>
</template>

<style scoped>
.hint { font-size: 13px; padding: 0 24px 14px; }
.grid-scroll { max-height: 430px; }
th { position: sticky; top: 0; }
.office-table td:first-child { min-width: 65px; }
.office-table .selected { background: #edf9f7; }
input[type=checkbox] { width: 16px; height: 16px; accent-color: var(--teal); margin: 0; padding: 0; }
.editor { grid-template-columns: minmax(0,1fr) minmax(0,1.5fr) auto; align-items: end; border-top: 1px solid var(--line); }
.editor p { grid-column: 1 / -1; }
.editor .el-button { height: 42px; }
button:disabled { opacity: .55; }
@media (max-width: 767px) {
  .hint { padding: 0 14px 14px; }
  .editor { grid-template-columns: 1fr; }
}
</style>
