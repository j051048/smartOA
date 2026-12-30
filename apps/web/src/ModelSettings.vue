<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { History, Network, Plus, Server, Wallet } from '@lucide/vue'
import { errorText, request, sessionGeneration } from './api'
import { localTime } from './office'
import { countSamples, qualityPath, sceneText, upgrades, type Center, type Run } from './quality'
import { budgetState, configuration, initialDraft, money, sceneConfiguration, sceneNames, slotLabels, statuses, yuan,
  type Code, type Config, type DraftProvider, type Probe, type Slot } from './model-center'

const props = defineProps<{ config: Config; loading: boolean }>()
const emit = defineEmits<{ saved: [config: Config]; reload: []; evaluation: [id:number] }>()
const draft = ref(initialDraft(props.config)), reason = ref(''), error = ref('')
const saving = ref(false), testing = ref<Code>(), probe = ref<Probe & {slot: Code}>()
const busy = computed(() => saving.value || !!testing.value)
const changed = computed(() => JSON.stringify(draft.value) !== JSON.stringify(initialDraft(props.config)))
const dirty = computed(() => changed.value || !!reason.value.trim())
const unused = computed(() => props.config.slots.filter(s => !provider(s.code)))
const signal = new AbortController()
const session = sessionGeneration()
const current = () => !signal.signal.aborted && sessionGeneration() === session
const slot = (code: Code) => props.config.slots.find(s => s.code === code)
const provider = (code: Code) => draft.value.providers.find(p => p.slot === code)
const ready = (p: DraftProvider) => !!slot(p.slot)?.configured && slot(p.slot)?.models.includes(p.model)
const linked = (code: Code) => draft.value.routes.filter(r => r.slot === code)
const permitted = (scene: string) => props.config.routes.find(r => r.scene === scene)?.permitted
function add(s: Slot) {
  if (provider(s.code) || !s.configured || !s.models.length) return
  draft.value.providers.push({ slot: s.code, name: '供应商 ' + slotLabels[s.code], model: s.models[0],
    enabled: false, inputPrice: '0.00', outputPrice: '0.00' })
}
function canTest(p: DraftProvider) {
  return !busy.value && !props.loading && !changed.value && p.enabled && ready(p) &&
    props.config.enabled && !budgetState(props.config).stopped
}
async function test(p: DraftProvider) {
  if (!canTest(p)) return
  const confirmed = await ElMessageBox.confirm('将向“' + p.name + '”发送固定测试内容，不含学校材料。测试计入本月用量及费用，模型响应最长等待 8 秒。',
    '测试已发布的模型连接？', { confirmButtonText:'开始测试', cancelButtonText:'取消' }).catch(() => false)
  if (!confirmed || !current() || !canTest(p)) return
  testing.value = p.slot
  error.value = ''
  probe.value = undefined
  try {
    const result = await request<Probe>('admin/models/probe', { version: props.config.version, slot: p.slot }, 'POST', signal.signal)
    if (current()) probe.value = { ...result, slot: p.slot }
  } catch (e) {
    if (current()) error.value = errorText(e) + ' 请先查阅调用日志，再决定是否重试。'
  } finally {
    testing.value = undefined
    if (current()) emit('reload')
  }
}
async function publish(body: ReturnType<typeof sceneConfiguration> | ReturnType<typeof configuration>) {
  const response = await request<Config>('admin/models', body, 'POST', signal.signal)
  if (!current()) return
  draft.value = initialDraft(response)
  reason.value = ''
  emit('saved',response)
  ElMessage.success('当前配置 V' + response.version)
}
async function save() {
  if (busy.value || props.loading || !changed.value) return
  error.value = ''
  if (props.config.companyManaged) {
    saving.value = true
    try {
      const body = sceneConfiguration(props.config, draft.value, reason.value)
      const confirmed = await ElMessageBox.confirm('新设置对全校后续审核生效。启用的场景将通过中合众 AI 服务处理并按用量结算积分。', '发布场景开关？',
        { confirmButtonText:'确认发布', cancelButtonText:'继续修改' }).catch(() => false)
      if (confirmed && current()) await publish(body)
    } catch (e) { if (current()) error.value = errorText(e) }
    finally { saving.value = false }
    return
  }
  let body
  try { body = configuration(props.config, draft.value, reason.value) }
  catch (e) { error.value = (e as Error).message; return }
  const quota = body.monthlyCents === null ? '不限额' : !body.monthlyCents ? '暂停调用' : money(yuan(body.monthlyCents))
  saving.value = true
  try {
    const center = await request<Center>(qualityPath, undefined, undefined, signal.signal)
    if (!current()) return
    const scenes = upgrades(center.references,body)
    const regression = scenes.length > 0
    const notice = regression
      ? sceneText(scenes)+'的供应商或模型将变更。先用 '+countSamples(center.dataset.samples,scenes)+' 份标准样本分别评测基线和候选模型，计入当前月预算。通过后仍需确认发布，发布前继续使用原配置。'
      : '全校月预算调整后为“' + quota + '”。新配置将用于后续模型请求，已发送的请求无法撤回。'
    const confirmed = await ElMessageBox.confirm(notice, regression ? '升级前回归评测' : '发布模型配置？',
      { confirmButtonText:regression?'开始评测':'确认发布', cancelButtonText:'继续修改' }).catch(() => false)
    if (!confirmed || !current()) return
    if (regression) {
      const run = await request<Run>(qualityPath+'/run', {dataset:center.dataset.digest,config:body}, 'POST', signal.signal)
      if (current()) emit('evaluation',run.id)
      return
    }
    await publish(body)
  } catch (e) {
    if (current()) error.value = errorText(e)
  } finally { saving.value = false }
}
async function canLeave() {
  return !busy.value && (!dirty.value || !!await ElMessageBox.confirm('本次调整尚未发布。','放弃修改？',
    { confirmButtonText:'放弃修改', cancelButtonText:'继续编辑' }).catch(()=>false))
}
async function discard() {
  if (!await canLeave() || !current()) return
  draft.value = initialDraft(props.config)
  reason.value = error.value = ''
  emit('reload')
}
function protect(e: BeforeUnloadEvent) {
  if (busy.value || dirty.value) { e.preventDefault(); e.returnValue = true }
}
window.addEventListener('beforeunload',protect)
onScopeDispose(() => { signal.abort(); window.removeEventListener('beforeunload',protect) })
defineExpose({ busy, dirty, canLeave })
</script>

<template>
  <fieldset :disabled="busy || loading" id="model-settings">
    <section v-if="!config.companyManaged" class="panel quota">
      <h2><Wallet :size="19"/>月预算</h2>
      <label><input type="radio" v-model="draft.limited" :value="false" id="model-unlimited"/>不限额</label>
      <label><input type="radio" v-model="draft.limited" :value="true" id="model-limited"/>设置上限</label>
      <label v-if="draft.limited"><input id="model-budget" v-model="draft.budget" aria-label="月预算上限（元）"
        placeholder="0.00" inputmode="decimal"/> 元</label>
      <small>全校按自然月共用。填 0 暂停新调用，最高 100 万元。</small>
      <small>每次调用按输入 16,384、输出 512 Token 的上限预留费用，按可核验的实际用量结算。单价填 0 时，该项按免费计。</small>
    </section>
    <section v-if="!config.companyManaged" class="panel">
      <div class="panel-title">
        <h2><Server/>模型供应商</h2><small>服务端管理地址和密钥。单价单位为元 / 百万 Token。</small>
      </div>
      <article v-for="(p,i) in draft.providers" :key="p.slot" :data-provider="p.slot">
        <div class="row">
          <b>{{ slotLabels[p.slot] }} · {{ slot(p.slot)?.host || '未配置主机' }}</b>
          <span v-if="!ready(p)" class="warn">连接或模型未获授权</span>
          <small v-else>绑定 {{ linked(p.slot).length }} 个场景</small>
          <button role="switch" :id="'model-enabled-'+p.slot" :aria-checked="p.enabled"
            :disabled="!p.enabled && !ready(p) && !config.providers.some(saved=>saved.slot===p.slot && saved.enabled)"
            @click="p.enabled=!p.enabled">{{ p.enabled?'已启用':'已停用' }}</button>
          <button class="action-link" :id="'model-probe-'+p.slot" :disabled="!canTest(p)" @click="test(p)">
            {{ testing===p.slot ? '测试中…':'测试连接' }}
          </button>
          <button class="action-link danger" :id="'model-remove-'+p.slot" :disabled="draft.providers.length===1 || !!linked(p.slot).length"
            :title="linked(p.slot).length?'请先在场景路由中更换供应商':'移除此供应商'" @click="draft.providers.splice(i,1)">移除</button>
        </div>
        <div class="fields">
          <label>供应商名称<input :id="'model-name-'+p.slot" v-model="p.name" maxlength="40"/></label>
          <label>允许的模型<select :id="'model-choice-'+p.slot" v-model="p.model" :disabled="!slot(p.slot)?.configured">
            <option v-if="!ready(p)" :value="p.model" disabled>{{ p.model || '暂无可用模型' }}</option>
            <option v-for="model in slot(p.slot)?.models" :value="model" :key="model">{{ model }}</option>
          </select></label>
          <label>输入单价<input :id="'model-input-'+p.slot" v-model="p.inputPrice" inputmode="decimal"/></label>
          <label>输出单价<input :id="'model-output-'+p.slot" v-model="p.outputPrice" inputmode="decimal"/></label>
        </div>
        <p v-if="probe?.slot===p.slot && !changed" id="model-probe-result" role="status" :class="{warn:probe.status!=='OK'}">
          {{ statuses[probe.status] || probe.status }} · {{ probe.model }} · {{ probe.latencyMs }} ms · 输入 {{ probe.inputTokens }} / 输出 {{ probe.outputTokens }} Token · {{ money(probe.cost) }}
        </p>
      </article>
      <div class="row add">
        <button v-for="s in unused" :key="s.code" :id="'model-add-'+s.code" class="action-link"
          :disabled="!s.configured || !s.models.length" @click="add(s)">
          <Plus :size="15"/>{{ slotLabels[s.code] }} · {{ s.configured?s.host:'未配置' }}
        </button>
        <small>发布后可测试已启用的连接。移除前请先改绑全部场景。</small>
      </div>
    </section>
    <section class="panel">
      <div class="panel-title" v-if="config.companyManaged"><h2><Network/>场景开关</h2><small>仅已授权且积分充足的学校可使用。关闭后仍可使用本地规则。</small></div>
      <div class="panel-title" v-else><h2><Network/>场景路由</h2><small>部署权限、供应商和场景同时开启后，按预算调用模型。</small></div>
      <div class="routes">
        <div class="route" v-for="r in draft.routes" :key="r.scene">
          <label :for="'model-route-'+r.scene">{{ sceneNames[r.scene] }}</label>
          <span v-if="config.companyManaged"></span>
          <select v-else :id="'model-route-'+r.scene" v-model="r.slot">
            <option v-for="p in draft.providers" :key="p.slot" :value="p.slot">{{ p.name || slotLabels[p.slot] }} · {{ p.model || '待配置' }}</option>
          </select>
          <button role="switch" :aria-label="sceneNames[r.scene]" :aria-checked="r.enabled" :id="'model-route-enabled-'+r.scene"
            :disabled="config.companyManaged && !r.enabled && (!permitted(r.scene) || !slot(r.slot)?.configured)" @click="r.enabled=!r.enabled">
            {{ r.enabled?'已启用':'已停用' }}
          </button>
          <small v-if="!permitted(r.scene)">部署未开启</small>
          <small v-else-if="!provider(r.slot)?.enabled || !slot(r.slot)?.configured">{{ config.companyManaged?'服务未就绪':'供应商未就绪' }}</small>
        </div>
      </div>
    </section>
    <footer class="panel">
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <div class="row">
        <label>调整原因<input id="model-reason" v-model="reason" maxlength="160" placeholder="请填写原因，最多 160 字"/></label>
        <small>{{ dirty ? '尚未发布' : '已同步' }}</small>
        <ElButton id="model-discard" :disabled="busy || !dirty" @click="discard">放弃修改</ElButton>
        <ElButton id="model-publish" type="primary" :loading="saving" :disabled="busy || loading || !changed || !reason.trim()" @click="save">发布配置</ElButton>
      </div>
    </footer>
    <details class="panel">
      <summary><History :size="17"/> 最近配置变更 · {{ config.history.length }} 条</summary>
      <p v-for="h in config.history" :key="h.version">V{{ h.version }} · {{ localTime(h.createdAt) }} · {{ h.actor }}　{{ h.reason }}</p>
    </details>
  </fieldset>
</template>

<style scoped>
@import './agent.css';
fieldset { display:grid; gap:16px; grid-template-columns:minmax(0,1fr) }
.quota,.row,footer label,.quota label,summary,.add button { display:flex; align-items:center; gap:12px; flex-wrap:wrap }
.quota { gap:12px 22px }
.quota label { gap:6px }
.quota,article,footer,.routes,details { padding:16px 22px }
.quota h2,article b,summary { color:#164844 }
input[type=radio] { accent-color:var(--teal); margin:0 }
#model-budget { width:115px }
input,select { font:inherit; color:#1d4447; height:38px }
input:disabled,select:disabled { background:#f3f7f6 }
article { border-bottom:1px solid var(--line) }
article b { overflow-wrap:anywhere }
article p { margin-top:12px; color:var(--teal) }
.fields { display:grid; grid-template-columns:1.25fr 1.6fr 1fr 1fr; gap:14px; margin-top:8px }
.fields label { display:grid; gap:7px; color:#506971; font-size:13px; min-width:0 }
.add { padding:10px 22px; gap:6px 22px }
.add button { gap:3px; overflow-wrap:anywhere }
.row button[role=switch] { margin-left:auto }
button[role=switch] { border-radius:20px; display:flex; gap:6px; align-items:center; font-size:13px; color:#506971; padding:5px 11px; background:#f1f5f5 }
button[role=switch]::before { content:""; width:7px; height:7px; border-radius:50%; background:currentColor }
button[aria-checked=true] { color:var(--teal); background:#e0f3ed }
button:not(.el-button):disabled { opacity:.5 }
.routes { display:grid; grid-template-columns:1fr 1fr; gap:16px 25px }
.route { display:grid; grid-template-columns:115px minmax(0,1fr) auto; gap:6px 10px; align-items:center }
.route small { grid-column:2/-1; color:#97501e }
.warn,.error { color:#a84a20 }
footer { position:sticky; bottom:8px; z-index:1; box-shadow:0 4px 16px #144a4314 }
footer .error { margin-bottom:8px }
footer label { flex:auto }
footer input { flex:1 }
footer .el-button { margin:0 }
summary { cursor:pointer; font-weight:600 }
details p { margin-top:12px; overflow-wrap:anywhere }
@media(max-width:1050px) { .routes { grid-template-columns:1fr } }
@media(max-width:720px) {
  .quota,article,footer,.routes,details,.add { padding:14px }
  .fields { grid-template-columns:repeat(2,minmax(0,1fr)) }
  article b,footer label { width:100% }
  .route { grid-template-columns:minmax(0,1fr) auto }
  .route label { grid-column:1/-1 }
  .route small { grid-column:1/-1 }
  .row { gap:8px }
  footer { position:static }
}
</style>
