<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { ElButton } from 'element-plus'
import { Check, RefreshCw, ArrowRight, ListChecks } from '@lucide/vue'
import { request, errorText } from './api'
import ApprovalCoverage from './ApprovalCoverage.vue'
import { approvalPath, categories, formatAmount } from './reimbursement'
import { actions, labels, fullRoute, preflightRows, type SetupTarget, type Report, type Delivery } from './onboarding-preflight'
import type { Modules } from '../../shared/school-modules'

const emit=defineEmits<{open:[target:SetupTarget|'units'|'roles'|'import'|'risk']; published:[value:Modules]}>()
const unitId=defineModel<number>('unitId',{required:true})
const data=shallowRef<Report>()
const selected=computed(()=>data.value?.units.find(u=>u.id===unitId.value))
const delivery=shallowRef<Delivery>(), expanded=ref(false), now=ref(Date.now())
const findings=computed(()=>data.value && selected.value ? preflightRows(data.value,selected.value,delivery.value,now.value) : [])
const pending=computed(()=>findings.value.filter(f=>f.state==='block'||f.state==='review'))
const manual=computed(()=>findings.value.filter(f=>f.state==='verify').length)
const visible=computed(()=>expanded.value?findings.value:pending.value.slice(0,2))
const error=ref(''), loading=ref(false), checked=ref(''), issuesOnly=ref(false)
const step=ref(0)
const funded=computed(()=>data.value?.budgetEnabled || data.value?.budgetRequired)
const trialCount=computed(()=>data.value?.units.filter(u=>u.ready).length ?? 0)
const applicants=computed(()=>selected.value?.applicants.filter(a=>!issuesOnly.value || a.problem) ?? [])
const steps=computed(()=>{
  const d=data.value,u=selected.value
  if(!d || !u) return []
  return [
    {title:'组织与人员', ok:u.teachers>0, note:u.teachers+' 名经办教师'},
    {title:'审批路线', ok:fullRoute(d,u),
      note:u.teachers ? u.coverage.passed+' / '+u.coverage.total+' 组可流转':'待导入教师'},
    {title:'报账制度', ok:findings.value.some(f=>f.key==='policy' && f.state==='ready'), note:d.formal?d.confirmed+' / '+d.bands+' 档已核定':'待发布正式制度'},
    {title:'预算与试办', ok:u.ready,
      note:!funded.value?'未启用预算':!d.budgetPublished?'年度预算未发布':u.fundedProjects+' 个可用项目'},
  ]
})
function focus(){
  issuesOnly.value=false
  const first=steps.value.findIndex(x=>!x.ok)
  step.value=first<0 || selected.value?.ready ? 3 : first
}
watch(unitId,focus)
let inspection:AbortController|undefined
async function inspect(){
  if(loading.value) return
  loading.value=true
  error.value=''
  inspection?.abort()
  const {signal}=inspection=new AbortController()
  delivery.value=undefined
  // A stalled monitoring endpoint cannot hold up staff import or routing checks.
  void request<Delivery>('admin/delivery',undefined,undefined,signal).then(result=>{
    if(!signal.aborted) delivery.value=result
  }).catch(()=>undefined)
  try {
    const d=await request<Report>('admin/onboarding',undefined,undefined,signal)
    now.value=Date.now()
    data.value=d
    if(d.preflight?.modules) emit('published',d.preflight.modules)
    if(!selected.value) unitId.value=(d.units.find(u=>u.teachers) ?? d.units[0])?.id ?? 0
    // v-model changes in the parent are applied to this component on the next render.
    await nextTick()
    checked.value=new Date().toLocaleTimeString('zh-CN',{hour12:false})
    focus()
  } catch(e){ data.value=undefined; error.value=errorText(e) }
  finally{loading.value=false}
}
let timer:number|undefined
onMounted(()=>{
  timer=window.setInterval(()=>{ now.value=Date.now() },30000)
  void inspect()
})
onUnmounted(()=>{
  inspection?.abort()
  window.clearInterval(timer)
})
</script>
<template>
  <div id="onboarding" class="setup">
    <section class="panel">
      <header>
        <h2><ListChecks :size="20"/>{{ data?.school || '开通检查' }}</h2>
        <span v-if="checked && data">上次检查 {{ checked }}</span>
        <ElButton id="inspect-school" :loading="loading" @click="inspect"><RefreshCw :size="15"/>重新检查</ElButton>
      </header>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-else-if="data && !data.units.length">尚未建立部门。<button class="text-link" @click="emit('open','units')">维护部门</button></p>
      <template v-if="data && selected">
        <div class="row pick">
          <label for="setup-unit">试办部门</label>
          <select id="setup-unit" v-model.number="unitId" :disabled="loading">
            <option v-for="u of data.units" :value="u.id" :key="u.id">{{ u.name }} · {{ u.ready?'可试办':u.teachers?'待核对':'无经办人' }}</option>
          </select>
          <strong id="trial-state" role="status" :class="{warn:!selected.ready}">{{ selected.ready?'可试办首单':'暂未满足试办条件' }}</strong>
          <span>全校 {{ trialCount }} / {{ data.units.length }} 个部门可试办</span>
        </div>
        <div class="steps">
          <button v-for="(s,i) in steps" :key="s.title" :id="'setup-step-'+i" :aria-pressed="step===i" @click="step=i">
            <i :class="{done:s.ok}"><Check v-if="s.ok" :size="15"/><template v-else>{{ i+1 }}</template></i>
            <b>{{ s.title }}<small>{{ s.note }}</small></b>
          </button>
        </div>
      </template>
    </section>
    <template v-if="data && selected">
      <section id="setup-preflight" class="panel preflight">
        <header>
          <h2>开校预检</h2>
          <span role="status" :class="{warn:pending.length}">{{ pending.length }} 项需处理 · {{ manual }} 项待核验</span>
          <button class="text-link" @click="emit('open','modules')">学校模块{{ data.preflight ? ' V'+data.preflight.modules.version : '' }}</button>
          <button class="text-link" id="setup-preflight-toggle" :aria-expanded="expanded" aria-controls="setup-findings" @click="expanded=!expanded">
            {{ expanded?'收起清单':'全部 '+findings.length+' 项' }}
          </button>
        </header>
        <small>按{{ selected.name }}与全校已发布配置检查。付款、食安与外部服务单独核验，不影响普通报账试办。</small>
        <ul id="setup-findings">
          <li v-for="item in visible" :key="item.key" :data-preflight="item.key">
            <span class="state" :class="item.state">{{ labels[item.state] }}</span>
            <b>{{ item.title }}</b>
            <span class="owner">{{ item.owner }}</span>
            <span class="guide">{{ item.detail }}</span>
            <button v-if="item.target" class="text-link" @click="emit('open',item.target)">{{ actions[item.target] }} <ArrowRight :size="14"/></button>
          </li>
        </ul>
      </section>
      <section class="panel detail">
        <template v-if="step===0">
          <h2>建立部门，导入教职工</h2>
          <p>{{ selected.name }}有 {{ selected.staff }} 个启用账号，其中 {{ selected.teachers }} 人具备经办资格。先在部门目录中核对编号，再下载模板，填写账号、姓名、部门和岗位。预检通过后确认导入。</p>
          <div class="row">
            <ElButton id="setup-units" @click="emit('open','units')">维护部门</ElButton>
            <ElButton id="setup-import" type="primary" @click="emit('open','import')">Excel 导入教职工</ElButton>
            <button class="text-link" @click="emit('open','users')">调整人员</button>
            <button class="text-link" @click="emit('open','roles')">检查角色</button>
          </div>
        </template>
        <template v-else-if="step===1">
          <header>
            <h2>{{ selected.name }} · 审批模拟</h2>
            <label><input v-model="issuesOnly" type="checkbox"> 仅看异常</label>
            <ElButton id="setup-routes" type="primary" @click="emit('open','approvals')">配置审批人和代理</ElButton>
          </header>
          <p>下表为默认四级人选。下方「全员审批检查」按实际类别和金额匹配规则，包含会签、当前代理和到期后的路线。</p>
          <div v-if="applicants.length" class="grid-scroll">
            <table class="office-table"><thead><tr><th>经办人</th><th v-for="s in approvalPath" :key="s">{{ s }}</th></tr></thead>
              <tbody><tr v-for="a in applicants" :key="a.id">
                <td>{{ a.name }}{{ a.head?' · 负责人':'' }}<small>{{ a.username }}</small></td>
                <td v-if="a.problem" colspan="4" class="warn">{{ a.problem }}</td>
                <template v-else><td v-for="(who,n) in a.current" :key="n">{{ who }}<small v-if="who!==a.path[n]">到期后由 {{ a.path[n] }} 办理</small></td></template>
              </tr></tbody>
            </table>
          </div>
          <p v-else>{{ selected.teachers?'未发现审批人冲突。':'本部门没有经办教师，请先导入人员或调整岗位。' }}</p>
        </template>
        <template v-else-if="step===2">
          <header>
            <h2>材料制度 V{{ data.policyVersion }}</h2>
            <button class="text-link" @click="emit('open','risk')">核对预警规则 V{{ data.riskVersion }}</button>
            <ElButton id="setup-rules" type="primary" @click="emit('open','policies')">核定材料与分档</ElButton>
          </header>
          <p>仅已核定的正式档位可用于试办。请对照校方制度核对金额上下限、事前申请单、会议纪要和附件份数。</p>
          <div class="grid-scroll">
            <table class="office-table"><thead><tr><th>报账类别</th><th>金额范围（元，含起止）</th><th>核定状态</th></tr></thead>
              <tbody><tr v-for="b in data.ranges" :key="b.category+'-'+b.fromCents">
                <td>{{ categories[b.category] }}</td><td>{{ formatAmount(b.fromCents) }} 至 {{ formatAmount(b.toCents) }}</td>
                <td><strong :class="{warn:!b.confirmed}">{{ b.confirmed?'已核定':'待核定' }}</strong></td>
              </tr></tbody>
            </table>
          </div>
        </template>
        <template v-else>
          <h2>{{ data.year }} 年度经费 · {{ selected.name }}</h2>
          <p v-if="!funded">当前未纳入预算管理。需要控制经费时，请先开通预算模块，再请财务发布年度、部门和项目额度。</p>
          <template v-else>
            <p v-if="!data.budgetEnabled" class="warn">预算入口已关闭，已发布的约束仍生效。调整前请先重新开启预算管理。</p>
            <p v-if="!data.budgetPublished" class="warn">请财务人员在「预算管理」发布当年预算，并分配本部门与项目额度。</p>
            <p v-else>已发布年度预算，本部门有 {{ selected.projects }} 个项目，其中 {{ selected.fundedProjects }} 个通过年度、部门及项目余额检查。额度调整由财务人员办理。</p>
          </template>
          <h3>{{ selected.ready?'可以试办一笔报账':'请先补齐以下配置' }}</h3>
          <p v-if="selected.ready">选择审批模拟通过的经办教师，按已核定的金额档上传凭证。退回后从原单补件，终审通过后在归档台账核对单号和预算流水。</p>
          <ul v-else>
            <li v-if="!selected.teachers">导入至少一名经办教师。</li>
            <li v-else-if="!selected.coverage.eligible">请在全员审批检查中核对人员、分档和可用经费。</li>
            <li v-if="!data.confirmed">发布并核定至少一个正式材料档位。</li>
            <li v-if="funded && !selected.fundedProjects">请财务核对当年额度、部门项目及可用余额。</li>
          </ul>
          <p>试办结论只覆盖通过检查的人员和档位。实际金额、附件和最新余额在提交时再次校验，检查不会发起单据或占用预算。</p>
        </template>
        <footer>
          <button v-if="step>0" class="text-link" @click="step--">上一步</button>
          <button v-if="step<3" class="text-link" @click="step++">下一步 · {{ steps[step+1]?.title }} <ArrowRight :size="15"/></button>
          <button v-else class="text-link" @click="step=1">查看可试办人员 <ArrowRight :size="15"/></button>
        </footer>
      </section>
      <ApprovalCoverage :key="checked+'-'+unitId" :units="data.units" :selected="selected" :stages="data.requiredStages"
        :funded="!!funded" @configure="emit('open','approvals')" />
    </template>
  </div>
</template>
<style scoped>
.setup{display:grid;gap:16px;grid-template-columns:minmax(0,1fr)}
.panel{padding:21px 24px}
header,.row,footer,.steps button{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
header h2,.pick strong{margin-right:auto}
span,small,label{color:var(--muted);font-size:13px}
strong{color:var(--teal)}
.warn{color:#985310}
small{display:block;font-weight:400;margin-top:5px}
p,.detail h3{margin:14px 0}
ul{padding-left:22px}
.pick{margin:18px 0;gap:12px}
select{font:inherit;color:inherit;border:1px solid #ccdada;border-radius:8px;padding:8px 11px;max-width:100%;background:white}
.steps{display:grid;gap:10px;grid-template-columns:repeat(4,minmax(0,1fr))}
.steps button{border:1px solid var(--line);border-radius:11px;padding:16px 12px;gap:10px;text-align:left;background:#fafbfb}
.steps button[aria-pressed=true],.steps button:hover{background:#ecf8f5;color:var(--teal);border-color:var(--teal)}
i{display:grid;place-items:center;width:26px;height:26px;border-radius:50%;font-style:normal;background:#faedd6;color:#92521a}
i.done{background:var(--teal);color:white}
footer{border-top:1px solid var(--line);margin-top:20px;padding-top:17px}
footer button:last-child{margin-left:auto}
.grid-scroll{max-height:390px;overflow:auto}
.office-table td{white-space:normal;overflow-wrap:anywhere;line-height:1.55}
.preflight small{line-height:1.6}
.preflight ul{list-style:none;padding:0;margin:0}
.preflight li{display:grid;grid-template-columns:6em 8em 6em 1fr 8em;align-items:center;gap:10px;font-size:14px;padding:10px 0;border-top:1px solid var(--line);overflow-wrap:anywhere}
.preflight li:first-of-type{margin-top:12px}
.preflight li:last-child{padding-bottom:0}
.preflight li button{justify-self:end}
.guide{line-height:1.65;color:inherit}
.state{justify-self:start;padding:4px 9px;background:#f1f4f4;border-radius:6px;font-weight:600}
.state.ready{background:#eaf7f4;color:var(--teal)}
.state.review,.state.verify{background:#fff4df;color:#89500e}
.state.block{background:#fff0ed;color:#a53019}
@media(max-width:1080px){.steps{grid-template-columns:1fr 1fr}.panel{padding:16px}.steps button{padding:10px}}
@media(max-width:940px){
  .preflight li{grid-template-columns:auto 1fr auto;gap:6px 10px}
  .guide{grid-column:1/-1}
  .preflight li button{grid-column:1/-1;justify-self:start}
}
@media(max-width:490px){.steps button{align-content:flex-start}.steps small{font-size:12px}.pick{gap:8px}}
</style>
