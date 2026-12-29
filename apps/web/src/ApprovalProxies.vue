<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElButton } from 'element-plus'
import { approvers, roles, type Unit, type User } from './office'
import { candidates, identity, proxyIssue, stages, statuses, time,
  type Center, type Commit, type Delegate, type ProxyForm } from './approval-center'

const props = defineProps<{ unit: Unit; users: User[]; center: Center; person: (id: number) => string; commit: Commit }>()
function initial(): ProxyForm {
  return { unitId: props.unit.id, stage: 1, userId: 0, agentId: 0, start: props.center.now, end: '', reason: '' }
}
const form = ref(initial())
const people = computed(() => candidates(props.users, props.unit.id, form.value.stage))
const rows = computed(() => props.center.delegates.filter(row => row.unitId === props.unit.id))
const issue = computed(() => proxyIssue(form.value, props.center.now, rows.value))
const ready = computed(() => {
  const { userId, agentId, start, end, reason } = form.value
  return !issue.value && !!start && !!end && !!reason.trim()
    && [userId, agentId].every(id => people.value.some(user => user.id === id))
})
const dirty = computed(() => !!(form.value.userId || form.value.agentId || form.value.end || form.value.reason))
defineExpose({ dirty })

async function save() {
  if (!ready.value) return
  const { stage, userId, agentId, start, end, reason } = form.value
  const detail = props.unit.name + ' · ' + roles[approvers[stage - 1]] + '的审批由' + props.person(userId)
    + '临时交由' + props.person(agentId) + '办理。北京时间 ' + time(start) + ' 至 ' + time(end) + '。'
  if (await props.commit('delegates', { ...form.value, reason: reason.trim() }, '设置代理', detail)) form.value = initial()
}
async function revoke(row: Delegate) {
  await props.commit('delegates/' + row.id + '/revoke', {}, '撤销代理',
    '确认撤销' + props.person(row.agentId) + '对' + props.person(row.userId) + '的' + roles[approvers[row.stage - 1]] + '代理？')
}
</script>

<template>
  <section>
    <div class="editor form-body">
      <p>代理仅适用于所选部门和岗位。按北京时间生效，到达结束时间自动失效。代理时段不能重叠或连续转代理。</p>
      <label>审批岗位
        <select id="proxy-stage" v-model="form.stage" @change="form.userId = form.agentId = 0">
          <option v-for="s in stages" :key="s" :value="s">第 {{ s }} 级 · {{ roles[approvers[s - 1]] }}</option>
        </select>
      </label>
      <label>原审批人
        <select id="proxy-user" v-model="form.userId" @change="form.agentId = 0">
          <option :value="0">请选择原审批人</option>
          <option v-for="user in people" :key="user.id" :value="user.id">{{ identity(user) }} · {{ user.unitName }}</option>
        </select>
      </label>
      <label>临时代理人
        <select id="proxy-agent" v-model="form.agentId">
          <option :value="0">请选择同岗位代理人</option>
          <option v-for="user in people" :key="user.id" :value="user.id" :disabled="user.id === form.userId">{{ identity(user) }} · {{ user.unitName }}</option>
        </select>
      </label>
      <label>生效时间<input id="proxy-start" v-model="form.start" type="datetime-local" /></label>
      <label>结束时间<input id="proxy-end" v-model="form.end" type="datetime-local" /></label>
      <label>代理原因<input id="proxy-reason" v-model="form.reason" maxlength="200" placeholder="请填写原因，最多 200 字" /></label>
      <p v-if="people.length < 2" class="error">该岗位不足两名在岗人员，请先到「用户与权限」核对资格。</p>
      <p v-else-if="issue" class="error" role="alert">{{ issue }}</p>
      <div class="row-actions">
        <ElButton id="proxy-save" type="primary" :disabled="!ready" @click="save">设置代理</ElButton>
        <button class="text-link" @click="form = initial()">重置</button>
      </div>
    </div>
    <div class="panel-title"><h2>本部门代理记录<small>{{ rows.length }} 条</small></h2></div>
    <div v-if="rows.length" class="grid-scroll">
      <table class="office-table">
        <thead><tr><th>原审批人 / 岗位</th><th>代理人</th><th>生效时段</th><th>代理原因</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id" :data-delegate="row.id">
            <td>{{ person(row.userId) }}<small>{{ roles[approvers[row.stage - 1]] }}</small></td>
            <td>{{ person(row.agentId) }}</td><td>{{ time(row.start) }}<small>至 {{ time(row.end) }}</small></td>
            <td class="why">{{ row.reason }}</td>
            <td><span class="tag" :class="{ neutral: row.status !== 'active' }">{{ statuses[row.status] }}</span></td>
            <td><button v-if="['active', 'scheduled'].includes(row.status)" class="action-link danger proxy-revoke" @click="revoke(row)">撤销</button></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="result-placeholder">本部门暂无代理记录。</p>
  </section>
</template>

<style scoped>
.editor { grid-template-columns: repeat(3, minmax(0,1fr)); }
.editor p, .row-actions { grid-column: 1 / -1; }
.panel-title { border-top: 1px solid var(--line); }
.why { min-width: 125px; white-space: normal; overflow-wrap: anywhere; }
@media (max-width: 920px) { .editor { grid-template-columns: 1fr; } }
</style>
