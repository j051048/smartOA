<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft, ArrowRight, Plus, Search } from '@lucide/vue'
import type { AgentAdmin, AgentChange, AgentQuota } from '../../shared/agents'
import { actionLabel, changeIssue, quotaChoices, scopeLabel } from './agents'
import { localTime, roles, type Role } from './office'
import { createReadGuard } from './scoped-read'
import { ApiError, errorText, request } from './api'

defineProps<{ members:boolean }>()
const emit = defineEmits<{changed:[]}>()
const data=shallowRef<AgentAdmin>()
const guard=createReadGuard()
const loading=ref(false),failure=ref('')
const query=ref(''),unit=ref(''),page=ref(1)
const limit=20
const users=computed(()=>data.value?.people.filter(p=>(!unit.value || String(p.unitId)===unit.value) &&
  [p.name,p.username,p.unit].some(s=>s.toLowerCase().includes(query.value.trim().toLowerCase()))) || [])
const pages=computed(()=>Math.max(1,Math.ceil(users.value.length/limit)))
const visible=computed(()=>users.value.slice((page.value-1)*limit,page.value*limit))
watch([query,unit],()=>page.value=1)
watch(pages,n=>page.value=Math.min(page.value,n))

const edit=ref<AgentChange>()
const title=ref(''),error=ref(''),saving=ref(false),editing=ref(false)
const scope=computed(()=>edit.value?.scope)
const choices=computed(()=>data.value && scope.value?quotaChoices(data.value,scope.value):[])
const current=computed(()=>data.value?.quotas.find(q=>q.scope===scope.value && q.key===edit.value?.key))
const before=ref('')
const diff=computed(()=>JSON.stringify(edit.value)!==before.value)
const newQuota=computed(()=>edit.value?.action==='quota' && !title.value)

async function refresh() {
  if (loading.value || editing.value) return
  const ticket=guard.begin()
  loading.value=true
  failure.value=''
  try {
    const latest=await request<AgentAdmin>('admin/agents',undefined,undefined,ticket.signal)
    if (guard.accepts(ticket)) data.value=latest
  } catch(e) { if (guard.accepts(ticket)) failure.value=errorText(e) }
  finally { if (guard.accepts(ticket)) loading.value=false }
}
function start(name:string, action:Omit<AgentChange,'version'|'reason'>) {
  if (!data.value || editing.value || saving.value) return
  guard.cancel()
  loading.value=false
  edit.value={...action,version:data.value.version,reason:''}
  title.value=name
  error.value=''
  before.value=JSON.stringify(edit.value)
  editing.value=true
}
function adjust(q:AgentQuota, remove=false) {
  start(scopeLabel[q.scope]+' · '+q.label,
    { action:remove?'remove':'quota',scope:q.scope,key:q.key,...(remove?{}:{points:q.points}) })
}
async function save() {
  if (!edit.value || saving.value) return
  const body={...edit.value,reason:edit.value.reason.trim()}
  error.value=changeIssue(body)
  if (error.value) return
  saving.value=true
  try {
    const result=await request<AgentAdmin>('admin/agents',body)
    data.value=result
    editing.value=false
    failure.value=''
    ElMessage.success(body.action==='bonus'?'已补发当月积分':'已保存积分配置')
    emit('changed')
  } catch(e) {
    error.value=e instanceof ApiError && e.disconnected ? '保存结果尚未确认。可用原配置版本重试，或关闭后刷新查阅变更记录。' : errorText(e)
  } finally { saving.value=false }
}
async function canLeave() {
  if (saving.value) return false
  return !editing.value || !diff.value || !!await ElMessageBox.confirm('未保存的积分配置将丢失。','放弃修改？',
    {confirmButtonText:'放弃修改',cancelButtonText:'继续编辑'}).catch(()=>false)
}
async function close(done:()=>void) { if (await canLeave()) done() }
defineExpose({canLeave,editing,refresh})
void refresh()
onScopeDispose(guard.cancel)
</script>

<template>
  <p v-if="failure" class="error" role="alert">{{ failure }}</p>
  <p v-else-if="!data" role="status">正在读取积分配置…</p>
  <template v-if="data">
    <section v-if="members" class="panel data-panel">
      <div class="panel-title"><h2>成员积分 <small>{{ data.today.slice(0,7) }} · {{ users.length }} 人</small></h2></div>
      <div class="tools">
        <label><Search :size="16"/><input id="agent-member-search" type="search" v-model="query" placeholder="搜索姓名、账号或部门" /></label>
        <select v-model="unit" aria-label="筛选部门">
          <option value="">全部部门</option>
          <option v-for="u in quotaChoices(data,'unit')" :key="u.key" :value="u.key">{{ u.label }}</option>
        </select>
        <small>单独额度每月生效，补发积分仅限当月使用。</small>
      </div>
      <div class="scroll">
        <table class="office-table">
          <thead><tr><th>姓名 / 部门</th><th>月额度</th><th>补发</th><th>扣减</th><th>退还</th><th>可用积分</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="p in visible" :key="p.id" :data-agent-member="p.id" :data-balance="p.wallet.balance">
              <td><strong>{{ p.name }} · {{ p.username }}</strong><small>{{ p.unit }} · {{ p.roles.map(r=>roles[r as Role]).join('、') }}</small></td>
              <td>{{ p.wallet.quota }}</td><td>{{ p.wallet.bonus }}</td><td>{{ p.wallet.charged }}</td><td>{{ p.wallet.refunded }}</td><td><b>{{ p.wallet.balance }}</b></td>
              <td><div class="row-actions">
                <button :id="'agent-quota-'+p.id" class="text-link" @click="start(p.name+' · '+p.username,{ action:'quota',scope:'user',key:String(p.id),points:p.wallet.quota })">设额度</button>
                <button :id="'agent-bonus-'+p.id" class="text-link" @click="start(p.name+' · '+p.username,{ action:'bonus',userId:p.id })">补发</button>
              </div></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!users.length" class="empty">没有符合条件的教职工</p>
      <div class="table-footer" v-if="pages>1">
        <button :disabled="page<=1" @click="page--"><ArrowLeft :size="14"/>上一页</button>{{ page }} / {{ pages }}
        <button :disabled="page>=pages" @click="page++">下一页<ArrowRight :size="14"/></button>
      </div>
    </section>
    <template v-else>
      <section class="panel data-panel">
        <div class="panel-title">
          <h2>月度额度</h2>
          <ElButton type="primary" id="agent-quota-new" @click="start('',{action:'quota',scope:'role',key:''})"><Plus :size="15"/>新增额度</ElButton>
        </div>
        <p class="hint">按个人、部门、岗位、全校默认的顺序确定额度。多岗取最高岗位额度。调低后须覆盖本月已使用和待结算的积分。</p>
        <div class="scroll">
          <table class="office-table">
            <thead><tr><th>适用对象</th><th>范围</th><th>积分 / 人 / 月</th><th>操作</th></tr></thead>
            <tbody>
              <tr><td>全校默认</td><td>未单独设置的人员</td><td><b>{{ data.defaultQuota }}</b></td>
                <td><button id="agent-default-edit" class="text-link" @click="start('全校默认',{action:'default',points:data.defaultQuota})">修改</button></td>
              </tr>
              <tr v-for="q in data.quotas" :key="q.scope+q.key">
                <td>{{ q.label }}</td><td>{{ scopeLabel[q.scope] }}</td><td><b>{{ q.points }}</b></td>
                <td><div class="row-actions"><button class="text-link" @click="adjust(q)">修改</button>
                  <button class="text-link" :id="'agent-remove-'+q.scope+'-'+q.key" @click="adjust(q,true)">移除</button></div></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <section class="panel data-panel">
        <div class="panel-title"><h2>智能体定价</h2><small>变更仅对后续调用生效</small></div>
        <div class="scroll">
          <table class="office-table">
            <thead><tr><th>智能体</th><th>服务状态</th><th>积分 / 次</th><th>操作</th></tr></thead>
            <tbody>
              <tr v-for="a in data.agents" :key="a.code">
                <td><strong>{{ a.name }}</strong></td><td><span class="tag" :class="{amber:!a.enabled}">{{ a.enabled?'已启用':'已暂停' }}</span></td>
                <td><b>{{ a.price }}</b></td>
                <td><button :id="'agent-price-'+a.code" class="text-link" @click="start(a.name,{action:'price',agent:a.code,points:a.price,enabled:a.enabled})">调整</button></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
    <section class="panel data-panel">
      <div class="panel-title"><h2>变更记录</h2><small>最近 100 条 · 配置版本 {{ data.version }}</small></div>
      <div v-for="(event,index) in data.history" :key="index" class="event">
        <div><b>{{ event.summary }}</b><p>{{ event.reason }}</p></div>
        <small>{{ event.actor }} · {{ localTime(event.createdAt) }}</small>
      </div>
      <p class="empty" v-if="!data.history.length">暂无变更记录</p>
    </section>
  </template>
  <ElDrawer v-model="editing" destroy-on-close :before-close="close" :title="edit ? actionLabel[edit.action]:''" size="min(460px,100%)">
    <form id="agent-edit" v-if="edit" @submit.prevent="save">
      <fieldset :disabled="saving">
        <h3 v-if="title">{{ title }}</h3>
        <template v-if="newQuota">
          <label>额度范围
            <select id="agent-scope" v-model="edit.scope" @change="edit.key=''">
              <option v-for="(label,s) in scopeLabel" :key="s" :value="s">{{ label }}</option>
            </select>
          </label>
          <label>适用对象
            <select id="agent-target" v-model="edit.key">
              <option value="">请选择</option>
              <option v-for="item in choices" :key="item.key" :value="item.key">{{ item.label }}</option>
            </select>
          </label>
        </template>
        <p v-if="current">当前单独额度 {{ current.points }} 分 / 月</p>
        <p v-if="edit.action==='remove'">移除后，系统将按其他适用规则重新计算本月额度。</p>
        <label v-else>{{ edit.action==='price'?'每次扣减积分':edit.action==='bonus'?'补发积分':'每月积分额度' }}
          <input id="agent-points" type="number" inputmode="numeric" v-model.number="edit.points"
           :min="edit.action==='price'||edit.action==='bonus'?1:0" :max="edit.action==='price'?10000:1000000" step="1" required />
        </label>
        <label class="enabled" v-if="edit.action==='price'"><input id="agent-enabled" type="checkbox" v-model="edit.enabled" /> 启用智能体</label>
        <p v-if="edit.action==='bonus'">本次补发仅当月有效，保存后立即到账。</p>
        <label>调整原因<textarea id="agent-reason" v-model="edit.reason" rows="4" maxlength="200" required /></label>
        <p v-if="error" class="error" role="alert">{{ error }}</p>
      </fieldset>
    </form>
    <template #footer>
      <ElButton :disabled="saving" @click="close(()=>editing=false)">取消</ElButton>
      <ElButton id="agent-save" type="primary" :loading="saving" @click="save">{{ edit?.action==='bonus'?'确认补发':edit?.action==='remove'?'确认移除':'保存配置' }}</ElButton>
    </template>
  </ElDrawer>
</template>

<style scoped src="./agent.css"></style>
<style scoped>
.hint { font-size:13px; padding:14px 22px; }
.event { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap; padding:15px 22px; overflow-wrap:anywhere; }
.event + .event { border-top:1px solid var(--line); }
.event p { margin-top:5px; font-size:13px; }
fieldset { display:grid; gap:18px; }
fieldset h3 { background:#ebf7f2; color:var(--teal); padding:14px; border-radius:9px; overflow-wrap:anywhere; }
fieldset label { display:grid; gap:8px; }
.enabled { display:flex; gap:10px; align-items:center; }
input[type=checkbox] { width:17px; height:17px; accent-color:var(--teal); }
</style>
